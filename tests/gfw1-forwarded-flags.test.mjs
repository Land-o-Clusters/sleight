// gfw1: a product switch that picks a Glide behavior, set in the caller's environment, reaches the sleight server's mcp.json
// env on native and browser slots. GSG1 found the 2026-11-22 speed3-direct2 and speed3-verify canaries' browser slots ran
// without SLEIGHT_GLIDE_DIRECT and SLEIGHT_GLIDE_VERIFY_AFTER: bench/fowl/rounds.sh starts its runner under `env -i` with a
// list that lacked them. The browser chain here is the real one: the release runner's childEnv, the real rounds.sh text
// with a fake `node` first on PATH, and the real gate's plan (the object real-gate.mjs writes as mcp.json). Nothing live runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FORWARDED_FLAGS } from '../bench/fowl/forwarded-flags.mjs';
import { traceEnv } from '../bench/fowl/real-gate-setup.mjs';
import { ENGINE_GROUPS, plan } from '../bench/release-ab/v200/plan.mjs';
import { childEnv, childFlags, invocation } from '../bench/release-ab/v200/runner.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const SERVER = 'plugin:sleight:computer';
const script = readFileSync(join(root, 'bench/fowl/rounds.sh'), 'utf8');

// The switches the product reads to choose a Glide behavior: every SLEIGHT_GLIDE_ name in plugins/sleight, the direct path's
// switch (gdp1 reads it in mac-safety.mjs and relay.mjs; it lands with gdp1d), and the Glide switches without the prefix.
function productGlideNames(dir = join(root, 'plugins/sleight'), found = new Set()) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.build')) continue;
    if (statSync(path).isDirectory()) productGlideNames(path, found);
    else if (/\.(mjs|js|cjs|tsx|ts|swift)$/.test(name)) for (const [match] of readFileSync(path, 'utf8').matchAll(/SLEIGHT_GLIDE_[A-Z0-9_]+/g)) found.add(match);
  }
  return found;
}
// The two the speed3 canaries lost come first, so a failure names them.
const GLIDE = [...new Set(['SLEIGHT_GLIDE_VERIFY_AFTER', ...[...productGlideNames(),
  'SLEIGHT_LAUNCH_REREAD', 'SLEIGHT_SETTINGS_SELECT_ROUTE'].sort()])];
// The A/B flags the real gate's arm has always taken from the caller.
const AB = ['SLEIGHT_TRACE', 'SLEIGHT_BROWSER_CORE', 'SLEIGHT_RS',
  'SLEIGHT_WORKFLOW_DOCS', 'SLEIGHT_RUNTIME'];
// A value each switch acts on, away from its default where it has one.
const VALUES = { SLEIGHT_RUNTIME: 'own', SLEIGHT_WORKFLOW_DOCS: '0', SLEIGHT_GLIDE_READ_REUSE: '0',
  SLEIGHT_GLIDE_COMPACT_READS: '0', SLEIGHT_GLIDE_DECISIONS: '0', SLEIGHT_GLIDE_OPERATIONS: '0',
  SLEIGHT_SETTINGS_SELECT_ROUTE: 'ax-selected' };
const caller = dir => Object.fromEntries([...AB, ...GLIDE].map(name => [name,
  ['SLEIGHT_TRACE', 'SLEIGHT_GLIDE_RECORD_AX'].includes(name) ? join(dir, name.toLowerCase()) : VALUES[name] ?? '1']));

// realBrowser shapes as the gate's plans carry them; Safari's executable is the one the speed3-direct2 bank recorded
// (as3-safari-smoke-red-G-r1/browser/smoke-red/mcp.json, FOWL_GATE_WINDOW).
const BROWSERS = {
  firefox: { browser: 'firefox', profileRoot: '/tmp/profile', executable: '/Applications/Firefox.app/Contents/MacOS/firefox',
    marker: 'Sleight Gate fixture0001', pid: 1 },
  safari: { browser: 'safari', profileRoot: '/tmp/profile', marker: 'Sleight Gate fixture0002', pid: 2,
    executable: '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari' },
};

// rounds.sh's two runner commands (real browser, FowlBrowser), each up to its runner, with the helper they call.
const helper = /^clean_run\(\) \{\n[\s\S]*?\n\}\n/m.exec(script)?.[0] ?? '';
const commands = [...script.matchAll(/^\s*\(?((?:env -i|clean_run) [\s\S]*?node tools\/rounds\.mjs)/gm)].map(m => m[1]);

// Runs one rounds.sh runner command with `node` faked: the fake records the env it got and, as the real gate does, builds
// the sleight arm's plan for Firefox and Safari from that env.
function throughRounds(t, command, host) {
  const dir = mkdtempSync(join(tmpdir(), 'gfw1-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bin'));
  const probe = join(dir, 'probe.mjs'), out = join(dir, 'out.json');
  writeFileSync(probe, `import { writeFileSync } from 'node:fs';
const { realAgentSetup } = await import(${JSON.stringify(pathToFileURL(join(root, 'bench/fowl/real-gate-setup.mjs')).href)});
const out = { env: { ...process.env }, mcp: {} };
for (const [name, realBrowser] of Object.entries(${JSON.stringify(BROWSERS)})) {
  try {
    const plan = realAgentSetup({ task: { name: 'form-settings', browser: name, prompt: 'Visit {browser}.', result: 'the answer' },
      surface: 'sleight', dir: ${JSON.stringify(join(dir, 'run'))}, realBrowser, dryRun: true });
    out.mcp[name] = plan.mcpConfig.mcpServers[${JSON.stringify(SERVER)}].env;
  } catch (error) { out.mcp[name] = { error: String(error?.stack ?? error) }; }
}
writeFileSync(${JSON.stringify(out)}, JSON.stringify(out));
`);
  writeFileSync(join(dir, 'bin/node'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(probe)}\n`);
  chmodSync(join(dir, 'bin/node'), 0o755);
  const run = spawnSync('/bin/sh', ['-c', `REPO=${JSON.stringify(root)}; MODEL=m; KEY=\n${helper}\n${command}`], {
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
    env: { ...host, PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, HOME: dir, USER: 'fixture', TMPDIR: dir } });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(readFileSync(out, 'utf8'));
}

test('the forwarded list covers every Glide switch the product reads and every A/B flag the real gate takes', () => {
  const listed = FORWARDED_FLAGS.map(flag => flag.name);
  for (const name of [...GLIDE, ...AB]) assert.ok(listed.includes(name), `${name} is missing from bench/fowl/forwarded-flags.txt`);
  for (const name of GLIDE) assert.ok(FORWARDED_FLAGS.find(flag => flag.name === name).scope.startsWith('glide'), name);
  assert.ok(GLIDE.includes('SLEIGHT_GLIDE_VERIFY_AFTER'));
});

test('rounds.sh: both runner commands pass every listed switch that is set, and nothing unlisted', t => {
  assert.equal(commands.length, 2);
  for (const command of commands) {
    const host = { ...caller(tmpdir()), GFW1_UNLISTED: 'must not pass' };
    const { env } = throughRounds(t, command, host);
    for (const name of [...AB, ...GLIDE]) assert.equal(env[name], host[name], `${name} did not reach the runner`);
    assert.equal(env.GFW1_UNLISTED, undefined, 'env -i passes only listed names');
    // An empty value goes only where the list says any value counts (SLEIGHT_RS stays strict on invalid values).
    const empty = throughRounds(t, command, { SLEIGHT_RS: '', SLEIGHT_WORKFLOW_DOCS: '' }).env;
    assert.equal(empty.SLEIGHT_RS, '');
    assert.equal(empty.SLEIGHT_WORKFLOW_DOCS, undefined);
  }
});

test('browser slots: the caller\'s switches reach mcp.json through the release runner, rounds.sh and the real gate', t => {
  const rows = plan({ smoke: true, paired: true, verifyAfter: true, smokeTarget: 'firefox-haiku/form-settings' });
  const host = caller(tmpdir());
  for (const row of rows) {
    // The release runner's own SLEIGHT_TRACE and SLEIGHT_RUNTIME come from its observer and the row, not the caller.
    const env = childEnv(row, join(tmpdir(), 'gfw1-config'), host);
    assert.equal(invocation(row, root, join(tmpdir(), 'gfw1-slot')).args[0], 'bench/fowl/rounds.sh');
    const { mcp } = throughRounds(t, commands[0], env);
    for (const browser of Object.keys(BROWSERS)) {
      assert.equal(mcp[browser].error, undefined, mcp[browser].error);
      for (const name of GLIDE)
        assert.equal(mcp[browser][name], row.side === 'G' ? host[name] : undefined, `${row.side} ${browser}: ${name}`);
      assert.equal(mcp[browser].SLEIGHT_RUNTIME, row.side === 'G' ? 'own' : 'engine');
    }
  }
  // Called directly (no release runner), every listed switch the caller set reaches both browsers' servers.
  const { mcp } = throughRounds(t, commands[0], host);
  for (const browser of Object.keys(BROWSERS))
    for (const name of [...AB, ...GLIDE]) assert.equal(mcp[browser][name], host[name], `${browser}: ${name}`);
});

test('native slots: the caller\'s Glide switches reach bench/run.mjs on the Glide side and its receipt flags', () => {
  const host = caller(tmpdir());
  const rows = plan({ smoke: true, paired: true, verifyAfter: true }).filter(row => ['native-haiku', 'cc-haiku'].includes(row.kind));
  assert.ok(rows.some(row => row.side === 'G') && rows.some(row => row.side === 'E'));
  assert.ok(ENGINE_GROUPS.includes('native-haiku') && ENGINE_GROUPS.includes('cc-haiku'));
  for (const row of rows) {
    assert.equal(invocation(row, root, join(tmpdir(), 'gfw1-slot')).args[0], 'bench/run.mjs');
    const env = childEnv(row, join(tmpdir(), 'gfw1-config'), host), flags = childFlags(env);
    for (const flag of FORWARDED_FLAGS.filter(flag => flag.scope === 'glide')) {
      assert.equal(env[flag.name], row.side === 'G' ? host[flag.name] : undefined, `${row.side} ${row.task}: ${flag.name}`);
      assert.equal(flags[flag.name], row.side === 'G' ? host[flag.name] : undefined, `${row.side} receipt: ${flag.name}`);
    }
    assert.equal(env.SLEIGHT_GLIDE_VERIFY_AFTER, row.side === 'G' ? '1' : undefined);
  }
  // bench/run.mjs (never imported) starts world arms from its own env minus CLAUDE* names, so these reach Claude Code and
  // the sleight server it starts (the speed3-direct2 native slots' verify-after records show they did).
  const run = readFileSync(join(root, 'bench/run.mjs'), 'utf8');
  assert.match(run, /const HOST_SESSION = suite === 'world' \? \/\^CLAUDE\/ :/);
  assert.match(run, /const env = \{ \.\.\.hostFree,/);
});

test('an engine-runtime arm drops the Glide switches and keeps the A/B flags', () => {
  const host = { ...caller(tmpdir()), SLEIGHT_RUNTIME: 'engine' };
  const env = traceEnv(host);
  for (const name of GLIDE) assert.equal(env[name], undefined, name);
  for (const name of AB) assert.equal(env[name], host[name], name);
  // With SLEIGHT_RUNTIME unset the product's runtime table may still serve Glide, so the switches stay.
  const { SLEIGHT_RUNTIME: _, ...unset } = caller(tmpdir());
  for (const name of GLIDE) assert.equal(traceEnv(unset)[name], unset[name], name);
});
