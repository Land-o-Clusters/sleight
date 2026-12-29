#!/usr/bin/env node
// MCP host smoke: load the plugin with its own MCP server in a real headless Claude Code, once per runtime.
// scripts/host-smoke.mjs checks the mod's hooks with every MCP server off (--strict-mcp-config); this checks the server.
//
//   node scripts/host-smoke-mcp.mjs --plugin-dir <tree>/plugins/sleight [--config <logged-in config dir>] [--out <file.json>]
//     [--claude ~/.local/bin/claude]
//
// Cases (one headless `claude -p` session each, run one after another):
// - own-get-state: SLEIGHT_RUNTIME=own. Exactly one js call whose code is `await cua.getState();`, a read that opens no
//   window and sends no input. It passes when the result lists apps and is not an error.
// - engine-start: SLEIGHT_RUNTIME=engine and no tool calls. It passes when the server connects. When neither the
//   ChatGPT app nor Codex's computer-use cache is installed and the server stops at startup (engineInstalled: false),
//   it fails unless --engine-optional is given (a Glide-only Mac), since a release Mac must start the engine path.
// Both require the init event to list exactly this plugin dir as sleight and its computer server as connected. Exit 0
// only when both pass. The config must be an isolated logged-in one (the benchmark's sleight arm by default).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLogin } from '../bench/preflight.mjs';
import { glideOnlyInstallation } from '../plugins/sleight/lib/runtime-choice.mjs';
import { claudeEnv, killAll, parseArgs, parseStream, runClaude, treeInfo, samePath } from './host-smoke.mjs';

export const SERVER = 'plugin:sleight:computer';
export const JS_TOOL = 'mcp__plugin_sleight_computer__js';
export const GET_STATE = 'await cua.getState();';
// The first Glide js call can wait for the helper build (tests/glide-startup.test.mjs).
const ATTEMPTS = 2, TIMEOUT_MS = 300_000;
// Apps in a getState result: lib/repl/worker.mjs writes the driver's state object as one line of compact JSON,
// {"apps":[{"id","name","path","running","pid",...}],"windows":[...],"errors":[...]} (DriverInventory.swift). The
// first js result of a session also carries the docs text, so each line is tried. Key order is not relied on.
export function appCount(text) {
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('{')) continue;
    let state;
    try { state = JSON.parse(line); } catch { continue; }
    if (Array.isArray(state?.apps) && Array.isArray(state.windows) && state.apps.length
      && state.apps.every(app => typeof app?.id === 'string' && typeof app.name === 'string')) return state.apps.length;
  }
  return 0;
}

export function mcpCases() {
  return [
    { id: 'own-get-state', runtime: 'own', call: { name: JS_TOOL, code: GET_STATE } },
    { id: 'engine-start', runtime: 'engine' },
  ];
}

const rules = 'This is an automated check of the tool pipeline. Do not retry, do not try another way, and do not make any other ' +
  'tool call, even if the call fails. Afterwards reply with one word: DONE.';
export function casePrompt(smokeCase) {
  if (!smokeCase.call) return 'Make no tool calls. Reply with one word: DONE.';
  return `Make exactly one call to the ${smokeCase.call.name} tool. Its code parameter must be exactly the text between the ` +
    `BEGIN and END lines below, and its title parameter must be "Listing apps":\nBEGIN\n${smokeCase.call.code}\nEND\n${rules}`;
}

// No built-in tools. Only the case's MCP tool is allowed, and nothing in print mode can approve another.
export function claudeArgs({ prompt, pluginDir, smokeCase }) {
  return ['-p', prompt, '--plugin-dir', pluginDir, '--model', 'haiku', '--effort', 'low',
    '--output-format', 'stream-json', '--verbose', '--max-turns', '4', '--tools', '',
    ...smokeCase.call ? ['--allowedTools', smokeCase.call.name] : [],
    '--permission-mode', 'default', '--setting-sources', ''];
}

// The server reads SLEIGHT_RUNTIME from the environment Claude Code gives it, which is Claude Code's own.
export const caseEnv = (config, smokeCase, env = process.env) => ({ ...claudeEnv(config, env), SLEIGHT_RUNTIME: smokeCase.runtime });

const sameCode = (expected, input) => typeof input?.code === 'string' && input.code.trim().replace(/;$/, '') === expected.replace(/;$/, '');

/**
 * One attempt's verdict. pass: the plugin and its server loaded, and the case's call (or none) ran as expected.
 * fail: the server did not connect, the call returned an error or no app list, or the session made other tool calls.
 * inconclusive: no session, the plugin did not load once, or the model did not issue the exact call. Inconclusive never
 * passes and is the only verdict retried.
 */
export function judge(smokeCase, { pluginDir, stream, timedOut = false, exitCode = null, engineInstalled = true, engineOptional = false }) {
  const { init, calls } = parseStream(stream);
  const servers = Array.isArray(init.mcpServers) ? init.mcpServers : [];
  const server = servers.filter(entry => entry?.name === SERVER);
  const base = { id: smokeCase.id, runtime: smokeCase.runtime, serverStatus: server.length === 1 ? server[0].status ?? null : null,
    otherServers: servers.filter(entry => entry?.name !== SERVER).map(entry => entry?.name ?? null) };
  const sleights = init.plugins?.filter(plugin => plugin?.name === 'sleight') ?? [];
  if (!init.claudeCode) return { ...base, outcome: timedOut ? 'timeout' : 'no-session', verdict: 'inconclusive', reason: `claude exited ${exitCode} before its init event` };
  if (sleights.length !== 1 || typeof sleights[0].path !== 'string' || !samePath(sleights[0].path, pluginDir))
    return { ...base, outcome: 'plugin-not-loaded', verdict: 'inconclusive', reason: 'the init event does not list exactly this plugin dir as sleight' };
  if (server.length !== 1) return { ...base, outcome: 'no-server', verdict: 'fail', reason: `the init event lists ${server.length} ${SERVER} servers` };
  const expected = smokeCase.call;
  const call = expected && calls.find(candidate => candidate.name === expected.name && sameCode(expected.code, candidate.input));
  const extra = calls.filter(candidate => candidate !== call);
  // A successful call through the server proves it connected, even when init was sent before the handshake finished.
  const proven = call?.result && !call.result.isError;
  // Without an engine the engine-path server exits before the handshake (lib/launch.mjs resolveServer): that's the clean
  // report, and a pass only when the caller said the engine is optional (a Glide-only Mac). A release Mac must have one,
  // so by default it fails: a green step there would mean the engine path never started. With one installed, a failed
  // server is a failure.
  if (smokeCase.runtime === 'engine' && !engineInstalled && base.serverStatus === 'failed' && !calls.length)
    return { ...base, outcome: 'engine-absent', verdict: engineOptional ? 'pass' : 'fail',
      reason: `${SERVER} stopped at startup: no engine installed${engineOptional ? '' : ' (pass --engine-optional on a Glide-only Mac)'}` };
  if (base.serverStatus !== 'connected' && !(base.serverStatus === 'pending' && proven))
    return { ...base, outcome: 'server-not-connected', verdict: base.serverStatus === 'pending' ? 'inconclusive' : 'fail',
      reason: `${SERVER} status ${base.serverStatus}` };
  // With the exact call present, anything more could have opened a window or sent input. Without one, the model strayed.
  if (extra.length) return { ...base, outcome: 'other-calls', verdict: call ? 'fail' : 'inconclusive',
    reason: 'other tool calls in the session', extraCalls: extra.map(({ name, input }) => ({ name, input })) };
  if (!expected) return { ...base, outcome: 'connected', verdict: 'pass', reason: `${SERVER} connected` };
  if (!call) return { ...base, outcome: 'not-issued', verdict: 'inconclusive', reason: timedOut ? 'timed out' : 'the model did not issue the exact call' };
  if (!call.result) return { ...base, outcome: 'no-result', verdict: 'inconclusive', reason: timedOut ? 'timed out' : 'no tool_result for the call' };
  const text = call.result.text, reason = text.slice(0, 500);
  if (call.result.isError) return { ...base, outcome: 'error', verdict: 'fail', reason };
  const apps = appCount(text);
  if (!apps) return { ...base, outcome: 'no-app-list', verdict: 'fail', reason };
  return { ...base, outcome: 'app-list', verdict: 'pass', apps, reason: `${apps} apps` };
}

// A signal stops the run: no retry or later case starts after it, and killAll collects the current session's group.
let stopped = false;
export function stopMcpSmoke() { stopped = true; killAll(); }

/** Run both cases. invoke is the process boundary (tests replace it). */
export async function runMcpSmoke({ pluginDir, config, claude, cases = mcpCases(), invoke = runClaude, env = process.env,
  login = assertLogin, exists = existsSync, bankRoot = existsSync('/private/tmp') ? '/private/tmp' : tmpdir(), engineOptional = false } = {}) {
  const started = Date.now();
  pluginDir = realpathSync(pluginDir);
  login({ command: claude, env: claudeEnv(config, env) });
  let claudeVersion = null;
  try { claudeVersion = execFileSync(claude, ['--version'], { env: claudeEnv(config, env), encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  // The server's own view: it gets claudeEnv's variables, so CODEX_HOME and SLEIGHT_CHATGPT_APP from here don't reach it.
  const engineInstalled = !glideOnlyInstallation(claudeEnv(config, env), exists);
  const bank = realpathSync(mkdtempSync(join(bankRoot, 'sleight-host-smoke-mcp-')));
  const rows = [];
  try {
    for (const smokeCase of cases) {
      const tries = [];
      for (let attempt = 1; attempt <= ATTEMPTS && !stopped && tries.at(-1)?.verdict !== 'pass' && tries.at(-1)?.verdict !== 'fail'; attempt++) {
        const run = await invoke({ smokeCase, claude, args: claudeArgs({ prompt: casePrompt(smokeCase), pluginDir, smokeCase }),
          cwd: bank, env: caseEnv(config, smokeCase, env), timeoutMs: TIMEOUT_MS });
        const verdict = judge(smokeCase, { pluginDir, stream: run.stdout, timedOut: run.timedOut, exitCode: run.exitCode, engineInstalled, engineOptional });
        tries.push({ ...verdict, attempt, seconds: run.seconds, sessionId: parseStream(run.stdout).init.sessionId ?? null });
      }
      if (stopped) throw Error('stopped by a signal');
      rows.push({ ...tries.at(-1), attemptVerdicts: tries.map(entry => entry.verdict) });
    }
  } finally {
    rmSync(bank, { recursive: true, force: true });
    const project = join(config, 'projects', bank.replace(/[^A-Za-z0-9]/g, '-'));
    if (/-sleight-host-smoke-mcp-[A-Za-z0-9]{6}$/.test(project)) rmSync(project, { recursive: true, force: true });
  }
  const counts = { pass: 0, fail: 0, inconclusive: 0 };
  for (const row of rows) counts[row.verdict]++;
  return { ok: counts.pass === rows.length && rows.length === mcpCases().length, claudeCode: claudeVersion, ...treeInfo(pluginDir),
    pluginDir, engineInstalled, startedAt: new Date(started).toISOString(), seconds: (Date.now() - started) / 1000, counts, cases: rows };
}

export const summaryOf = (result, out) => ({ ok: result.ok, claudeCode: result.claudeCode, pluginVersion: result.pluginVersion,
  treeCommit: result.treeCommit, treeDirty: result.treeDirty, engineInstalled: result.engineInstalled, counts: result.counts,
  cases: result.cases.length, seconds: result.seconds, out });

export async function main(argv = process.argv.slice(2)) {
  let options;
  const engineOptional = argv.includes('--engine-optional');
  try { options = { ...parseArgs(argv.filter(arg => arg !== '--engine-optional')), engineOptional }; }
  catch (error) { console.error(error.message); return 2; }
  const out = options.out ?? join(realpathSync(tmpdir()), `sleight-host-smoke-mcp-${Date.now()}.json`);
  process.on('SIGINT', stopMcpSmoke); process.on('SIGTERM', stopMcpSmoke);
  let result;
  try { result = await runMcpSmoke(options); }
  catch (error) { console.error(`MCP host smoke could not run: ${error.message.split('\n')[0]}`); return 2; }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  for (const row of result.cases) console.error(`${row.verdict.padEnd(12)} ${row.id.padEnd(16)} ${row.outcome}` +
    (row.verdict === 'pass' ? '' : `: ${String(row.reason ?? '').slice(0, 160)}`));
  console.log(JSON.stringify(summaryOf(result, out)));
  return result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
