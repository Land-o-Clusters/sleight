// The public, single-task cloud runner. bench/run.mjs is an executable with a
// different CLI pin, local logins and host-only dependencies. Never load it here.
import { execFile } from 'node:child_process';
import { cloudHost } from './cloud-env.mjs';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isMainModule } from '../plugins/sleight/lib/main-module.mjs';
import { benchmarkApprovalServer } from './approval-plan.mjs';
import { PRICES, runCost } from './api-auth.mjs';
import { genericTask } from './generic-task.mjs';
import { runDriver } from './driver.mjs';
import { guardGenericOperation } from './generic-approval.mjs';
import { prepareGlide } from './glide-preflight.mjs';
import { acquireLiveLock, inspectLiveLock, liveLockCommand } from './live-lock.mjs';
import { sleightInitProblems } from './mcp-catalog.mjs';
import { genericSettings } from './plugin-arm.mjs';
import { executeRealTask } from './real-run.mjs';
import { openFixture, processExitConfirmed } from './real-fixture.mjs';
import { sleightPluginLaunch } from './sleight-plugin-launch.mjs';
import { getTasks } from './tasks.mjs';
import { runtimeChildReceipt } from './timing.mjs';
import { worldSettings } from './world/native-world.mjs';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const spec = JSON.parse(readFileSync(join(repo, 'bench/cloudlive-plan.json'), 'utf8'));
const keyName = 'ANTHROPIC_API_KEY';
const expand = (value, run) => value.replaceAll('<checkout>', () => repo).replaceAll('<run>', () => run);

export function cloudPlan(run, claude, host) {
  const paths = Object.fromEntries(['cwd', 'fixture', 'receipt', 'result', 'log', 'preflightTrace'].map(k => [k, join(run, spec[k])]));
  const env = Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [k, expand(v, run)]));
  const mcpConfig = { mcpServers: { [spec.server]: benchmarkApprovalServer({
    repo, suite: spec.suite, taskIds: [spec.task],
    // Bind the route and trace to the actual MCP descriptor too. The server
    // and its helpers have no use for the Claude API credential.
    env: { ...env, PATH: host.PATH, ANTHROPIC_API_KEY: '' },
  }) } };
  const settingsOverrides = worldSettings(genericSettings({ servers: [spec.server] }, repo));
  const args = spec.command.slice(3).map(arg => expand(arg, run));
  const launch = sleightPluginLaunch({ args, mcpConfig, settingsOverrides, env });
  const task = getTasks(spec.suite).find(t => t.id === spec.task);
  if (!task || task.app !== 'TextEdit' || env.SLEIGHT_RUNTIME !== 'own' ||
      args[args.indexOf('--model') + 1] !== spec.model) throw Error('Invalid cloud plan');
  Object.assign(launch.env, cloudHost(host));
  return { ...launch, ...paths, run, claude, task: cloudTextEditTask(task), plugin: join(repo, 'plugins/sleight') };
}

// Retain the bank's prompt, AX end observation and file/window grader. The
// observer has no launch authority (even on failed setup). Only this runner
// owns the cold launch and its signal-only cleanup, after helper collection.
export function cloudTextEditTask(task, { observe = openFixture, execute = promisify(execFile),
  exited = processExitConfirmed } = {}) {
  if (task.id !== 'textedit-edit') throw Error('Unexpected cloud task');
  const open = (ctx, request) => observe(ctx, request, { launch: async beginLaunch => {
    const lease = ctx.windowLeases.at(-1);
    if (lease.running !== false || lease.setupCase !== 'cold-launch') throw Error('TextEdit must be closed before setup');
    beginLaunch(false);
    const started = Date.now();
    ctx.disposeResources = async () => {
      const { pid, processStartedAtMs: birth } = lease;
      if (!Number.isSafeInteger(pid) || pid <= 1 || !Number.isFinite(birth) || birth < started ||
          lease.bundle !== 'com.apple.TextEdit' || lease.running !== false || lease.diagnostics.processHandoff)
        throw Error('Cloud TextEdit ownership unconfirmed');
      await execute('/usr/bin/osascript', ['-l', 'JavaScript', join(repo, 'bench/cloudlive-stop.js'),
        String(pid), String(birth)], { timeout: 5000 });
      const until = Date.now() + 5000;
      while (!await exited(pid, birth)) {
        if (Date.now() >= until) throw Error('TextEdit exit unconfirmed after SIGTERM');
        await delay(100);
      }
      Object.assign(lease.diagnostics, { appQuit: true, windowCleanupConfirmed: true });
    };
    await execute('/usr/bin/open', ['-g', '-a', 'TextEdit', request.target, '--args',
      '-ApplePersistenceIgnoreState', 'YES', '-NSShowAppCentricOpenPanelInsteadOfUntitledFile', 'NO',
      '-NSDocumentSaveNewDocumentsToCloud', 'NO'], { signal: ctx.signal, timeout: 15000 });
  } });
  return { ...task, setup: genericTask(task, { open }).setup, cleanup: undefined };
}

// The local observer relies on a private installed inspector. On the VM
// real-permission.js checks the bundle and reads only authorization titles.
export async function cloudPermission(execute = promisify(execFile)) {
  if (existsSync('/tmp/sleight-hold')) return true;
  const options = { timeout: 10000 };
  let stdout;
  try { ({ stdout } = await execute('/usr/bin/pgrep', ['-x', 'UserNotificationCenter'], options)); }
  catch (error) { if (error.code === 1) return false; throw error; }
  for (const pid of stdout.trim().split(/\s+/)) {
    if (!/^[1-9]\d*$/.test(pid)) throw Error('Invalid authorization PID');
    const reply = await execute('/usr/bin/osascript', ['-l', 'JavaScript',
      join(repo, 'bench/real-permission.js'), pid, 'stop-on-live-hold'], options);
    const { titles } = JSON.parse(reply.stdout);
    if (!Array.isArray(titles)) throw Error('Missing authorization observation');
    if (titles.length) return true;
  }
  return false;
}

// Retain only event metadata. Raw stdout, stderr, prompts, errors and
// credential values never become log fields, even on a refused run.
export function eventAudit(plan, preflight, stop) {
  const decoder = new StringDecoder();
  let pending = '', initialized = false, answered = false, results = 0, refusal;
  const models = new Set(), log = [];
  const reject = reason => { refusal ??= reason; stop(); };
  function line(raw) {
    if (!raw.trim()) return;
    let event;
    try { event = JSON.parse(raw); } catch { return reject('malformed event'); }
    if (typeof event?.type !== 'string') return reject('missing event type');
    const init = event.type === 'system' && event.subtype === 'init';
    if (((init || Object.hasOwn(event, 'apiKeySource')) && event.apiKeySource !== keyName) ||
        (Object.hasOwn(event, 'authMethod') && event.authMethod !== 'api_key'))
      return reject('credential source');
    if (init) {
      if ((plan.requireVersion || event.claude_code_version !== undefined) && event.claude_code_version !== '2.1.352')
        return reject('Claude Code version');
      if (!event.model) return reject('missing model');
      if (initialized || sleightInitProblems([event], plan.mcpConfig).length ||
          !Array.isArray(event.plugins) || !event.plugins.some(p => p?.name === 'sleight' && p.path === plan.plugin) ||
          !Array.isArray(event.tools) || !event.tools.includes('mcp__plugin_sleight_computer__js')) return reject('plugin catalog');
      initialized = true;
    }
    if (event.type === 'assistant') {
      if (!initialized || preflight || !event.message?.model) return reject('unexpected assistant event');
      answered = true;
    }
    if (event.type === 'result') results++;
    const ids = [...new Set([event.model, event.message?.model, event.event?.message?.model,
      ...Object.entries(event.modelUsage ?? {}).flatMap(([id, usage]) => [id, usage?.canonicalModel])]
      .filter(id => id !== undefined))];
    for (const id of ids) {
      if (typeof id !== 'string' || !/^claude-haiku-5-5(?:-\d{8})?(?:\[\d+[km]\])?$/.test(id))
        return reject('unexpected model');
      models.add(id);
    }
    if (init || event.type === 'assistant' || event.type === 'result')
      log.push({ preflight, type: init ? 'init' : event.type, models: ids, ...(init && { apiKeySource: keyName }) });
    if (init && preflight) stop();
  }
  return {
    append(data) {
      const lines = (pending + decoder.write(data)).split('\n');
      pending = lines.pop();
      for (const text of lines) line(text);
    },
    finish() {
      line(pending + decoder.end());
      if (!initialized) refusal ??= 'missing init';
      if (preflight ? results !== 0 : !answered || results !== 1) refusal ??= 'incomplete stream';
      return { refusal, models: [...models], log };
    },
  };
}

export async function driveClaude(plan, key, { prompt, signal, onPermissionRefusal,
  driver = runDriver, permissionCheck = cloudPermission } = {}) {
  const preflight = prompt === undefined;
  const cancel = new AbortController();
  const audit = eventAudit(plan, preflight, () => cancel.abort());
  const response = await guardGenericOperation((guard, stop) =>
    driver(plan.claude, ['-p', prompt ?? 'hi', ...plan.args], {
      cwd: plan.cwd, env: { ...plan.env, [keyName]: key }, format: 'stream-json',
      timeoutMs: preflight ? 60000 : plan.task.timeoutMs,
      signal: AbortSignal.any([guard, cancel.signal]), onStdout: audit.append,
      onPermissionRefusal: () => stop('permission refused'),
    }), { signal, stopFile: plan.env.BENCH_APPROVAL_STOP, permissionCheck: preflight ? permissionCheck : undefined,
    onStop: onPermissionRefusal });
  const auditResult = audit.finish();
  const failed = auditResult.refusal || response.approvalStop || !response.groupClean ||
    response.timedOut || response.spawnError || response.out?.permission_denials?.length ||
    (preflight ? !response.cancelled : response.cancelled || response.out?.is_error || response.out?.subtype !== 'success');
  return { ...response, audit: auditResult, code: failed ? 1 : preflight ? 0 : response.code };
}

function writeJSON(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}

// runCost's generic fallback is the CLI figure. Admit only priced Haiku
// usage here, so absent or malformed metering stays unknown. Keep numeric
// counters and known metadata only, never arbitrary strings from the stream.
export function recordCost(result, out) {
  const reported = out?.total_cost_usd;
  if (Number.isFinite(reported) && reported >= 0) result.reported_cost_usd = reported;
  const tokens = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'];
  const entries = Object.entries(out?.modelUsage ?? {});
  if (!entries.length) return;
  const modelUsage = {};
  for (const [id, usage] of entries) {
    const base = id.replace(/\[\d+[km]\]$/, '');
    if (base !== spec.model || !PRICES[base] || (usage?.canonicalModel !== undefined && usage.canonicalModel !== base) ||
        !tokens.every(k => Number.isSafeInteger(usage?.[k]) && usage[k] >= 0)) return;
    const kept = modelUsage[id] = {};
    for (const name of [...tokens, 'webSearchRequests', 'contextWindow', 'maxOutputTokens', 'thinkingTokens', 'costUSD'])
      if (Number.isFinite(usage[name])) kept[name] = usage[name];
    if (usage.canonicalModel === base) kept.canonicalModel = base;
    if (usage.provider === 'firstParty') kept.provider = usage.provider;
    if (usage.costBasis === 'list') kept.costBasis = usage.costBasis;
  }
  result.modelUsage = modelUsage;
  result.total_cost_usd = result.cost_usd = runCost({ modelUsage });
}

function driverFailure(response) {
  if (response.timedOut) return 'Claude timed out';
  if (response.spawnError) return 'Claude launch failed';
  if (response.approvalStop || response.out?.permission_denials?.length) return 'approval refused';
  if (!response.groupClean) return 'driver cleanup unconfirmed';
  if (response.audit.refusal) return response.audit.refusal;
  if (response.out?.is_error) return 'Claude returned an error';
  if (response.code !== 0) return 'Claude exited unsuccessfully';
}

export async function runCloud(plan, key, { lock = acquireLiveLock, prepare = prepareGlide, execute = executeRealTask,
  drive = driveClaude, permissionCheck = cloudPermission, controller = new AbortController() } = {}) {
  if (!/^sk-ant-[A-Za-z0-9_-]+$/.test(key ?? '')) throw Error('ANTHROPIC_API_KEY required');
  const { signal } = controller;
  const ctx = { dir: plan.fixture, fixtureRoot: plan.run, nonce: randomBytes(4).toString('hex'),
    ownerAway: true, ownerPresent: false, glide: true, stopOnAppDialog: true };
  const result = { task: plan.task.id, runtime: 'own', claudeVersion: '2.1.352', passed: false, seconds: null, turns: null,
    total_cost_usd: null, cost_usd: null, reported_cost_usd: null, modelUsage: null,
    models: [], receipt: plan.receipt, log: plan.log, trace: plan.env.SLEIGHT_TRACE };
  const safe = value => String(value).replaceAll(key, '[redacted]').replace(/sk-ant-[\w-]+/g, '[redacted]').slice(0, 400);
  const log = [];
  let configCreated = false, release, row, preparation, stage = 'configuration';
  try {
    mkdirSync(plan.env.CLAUDE_CONFIG_DIR, { mode: 0o700 });
    configCreated = true;
    for (const dir of [plan.cwd, result.trace]) mkdirSync(dir, { mode: 0o700 });
    writeJSON(join(plan.run, 'mcp.json'), plan.mcpConfig);
    writeJSON(join(plan.run, 'settings.json'), plan.settingsOverrides);
    stage = 'live lock';
    release = await lock('/tmp/sleight-live.lock', { signal });
    stage = 'Glide preparation';
    preparation = await prepare({ signal });
    if (preparation.status !== 'ready') throw Error(preparation.code || 'Glide unavailable');
    stage = 'preflight';
    const probe = await drive(plan, key, { signal, permissionCheck });
    log.push(...probe.audit.log);
    const problem = driverFailure(probe);
    if (problem) throw Error(problem);
    // A discovery reply can never supply the attempt's serving identity.
    renameSync(result.trace, plan.preflightTrace);
    mkdirSync(result.trace, { mode: 0o700 });
    stage = 'fixture';
    row = await execute(plan.task, ctx, {
      signal, lockHeld: true, stop: () => controller.abort(), permissionCheck,
      drive: async (prompt, _ctx, callbacks) => {
        stage = 'driver';
        const response = await drive(plan, key, { signal, prompt, ...callbacks });
        log.push(...response.audit.log);
        result.models = response.audit.models;
        const out = response.out;
        recordCost(result, out);
        if (Number.isSafeInteger(out?.num_turns) && out.num_turns > 0) result.turns = out.num_turns;
        if (!driverFailure(response)) stage = 'grade';
        return response;
      },
    });
    result.seconds = row.seconds ?? null;
    const serving = runtimeChildReceipt({}, result.trace, { runtime: 'own', preparation });
    Object.assign(result, serving);
    result.permissionPrompt = !!row.permissionPrompt;
    result.appDialog = !!row.appDialog;
    if (row.cleanupError) result.cleanupError = safe(row.cleanupError);
    if (row.cleanupError || row.cleanupUnconfirmed || row.liveLockKept) stage = 'cleanup';
    if (!row.passed || !row.groupClean || stage === 'cleanup' || signal.aborted) {
      const reason = row.audit && driverFailure(row);
      throw Error([reason || row.reason, row.cleanupError].filter(Boolean).join(' / ') ||
        (signal.aborted ? 'run interrupted' : 'fixture cleanup unconfirmed'));
    }
    stage = 'metrics';
    if (result.total_cost_usd === null) throw Error('missing or unpriced modelUsage');
    if (result.reported_cost_usd === null) throw Error('missing CLI cost');
    if (!result.turns || !Number.isFinite(result.seconds)) throw Error('missing turns or elapsed time');
    stage = 'Glide receipt';
    if (serving.runtimeReceiptStatus.status !== 'verified' || serving.glideBuildCheck.status !== 'match')
      throw Error('unverified Glide identity or build mismatch');
    result.passed = true;
  } catch (error) {
    result.stage = stage;
    result.error = result.failure = safe(error?.message || 'unknown failure');
  }
  finally {
    // This single-use VM always releases its own lock. Cleanup uncertainty
    // still fails the grade. Shared bench runs retain their usual lock policy.
    try { await release?.(); }
    catch (error) {
      result.passed = false;
      result.stage = 'lock release';
      result.error = result.failure = safe(error.message);
    }
    try { if (configCreated) rmSync(plan.env.CLAUDE_CONFIG_DIR, { recursive: true, force: true }); }
    catch {
      result.passed = false;
      result.stage = 'config cleanup';
      result.error = result.failure = 'Cloud config removal unconfirmed';
    }
    writeFileSync(plan.log, log.map(entry => JSON.stringify(entry) + '\n').join(''), { mode: 0o600, flag: 'wx' });
    writeJSON(plan.receipt, { task: result.task, passed: result.passed, taskPassed: row?.taskPassed,
      documentClosed: row?.endEvidence === 'closed', groupClean: row?.groupClean,
      stage: result.stage, error: result.error, cleanupError: result.cleanupError,
      failure: result.failure, runtimeReceipt: result.runtimeReceipt, glideBuildCheck: result.glideBuildCheck });
    writeJSON(plan.result, result);
  }
  return result;
}

// A hard-killed Node cannot run finally. Only its unique bootstrap executable
// and PID identify its lock. The standard transaction checks death again.
export function reapCloudLock(pid, path = '/tmp/sleight-live.lock') {
  const file = join(path, 'owner.json');
  if (!existsSync(file)) return;
  const owner = JSON.parse(readFileSync(file, 'utf8'));
  if (owner.pid !== pid || owner.command !== liveLockCommand(process.execPath, fileURLToPath(import.meta.url))) return;
  if (inspectLiveLock(path).occupied) throw Error('Cloud live lock still occupied');
}

if (isMainModule(import.meta.url) && process.argv[2] === '--reap') {
  reapCloudLock(Number(process.argv[3]));
} else if (isMainModule(import.meta.url)) {
  const key = process.env[keyName];
  // Isolate all bench helpers as well as the agent. PATH always starts with
  // the checked Node distribution, even from a noninteractive agent shell.
  for (const name of Object.keys(process.env)) if (!spec.host.includes(name)) delete process.env[name];
  process.env.PATH = dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin';
  const controller = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => controller.abort());
  try {
    const [run, claude] = process.argv.slice(2);
    const plan = cloudPlan(run, claude, process.env);
    const result = await runCloud(plan, key, { controller });
    const { passed, total_cost_usd, cost_usd, reported_cost_usd, stage, error } = result;
    console.log(JSON.stringify({ passed, total_cost_usd, cost_usd, reported_cost_usd, result: plan.result, stage, error }));
    process.exitCode = result.passed ? 0 : 1;
  } catch {
    console.error('Cloud benchmark unavailable. Use bash bench/cloudlive.sh --live with ANTHROPIC_API_KEY.');
    process.exitCode = 1;
  }
}
