// GRS1: the 2.0 runtime per target group (runtime-groups.json), and Glide with no ChatGPT engine (GVP1 E7).
// Fixtures: the target names are the spellings js calls use in bench/release-ab/tripwire.json tasks (cua.getApp("TextEdit"),
// createBrowserTab("safari")); the fake children answer with the MCP shapes the relay's tests use (result.content, _meta).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { RUNTIME_GROUP_IDS, validateRuntimeGroups, runtimeGroups, targetGroup, selectRuntime, runtimePlan,
  runtimeSelectionReason, runtimeGroupLines } from '../plugins/sleight/lib/runtime-choice.mjs';
import { createRuntimeRouter, callTargets } from '../plugins/sleight/lib/runtime-router.mjs';
import { setup } from '../plugins/sleight/lib/setup.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { runtimeDoctorSection } from '../plugins/sleight/lib/runtime-doctor.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { MAC_DRIVER_SENTENCES, GLIDE_STOP_SESSION_NOTICE, GLIDE_STOP_PERSON_NOTICE, GLIDE_INTERRUPT_NOTICE } from '../plugins/sleight/lib/mac-driver/errors.mjs';

const TABLE_FILE = new URL('../plugins/sleight/lib/runtime-groups.json', import.meta.url);
// Pinned: a flip changes this hash, so it lands with a reviewed test change and its scoreboard evidence.
const TABLE_SHA256 = '43b26d9e249aa04bb2d34e8967e01998d80cbf32e9da98d044ca6eec4b3e364f';
const env = { CODEX_HOME: '/fixture/codex', SLEIGHT_CHATGPT_APP: '/fixture/ChatGPT.app' };
const engine = () => true, noEngine = () => false;
const forbidden = () => assert.fail('no desktop, installer, compiler or engine operation allowed');
const evidence = { source: 'bench/results/fixture/scoreboard.md', date: '2026-11-21', passes: { own: 12, engine: 12 }, timeRatio: 0.95 };
const table = groups => ({ version: 1, groups: Object.fromEntries(RUNTIME_GROUP_IDS.map(id =>
  [id, groups[id] === 'own' ? { runtime: 'own', evidence } : { runtime: 'engine' }])) });
const build = 'a'.repeat(64);
const section = options => runtimeDoctorSection({ platform: 'darwin',
  selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }),
  buildState: () => ({ build, status: 'compiled (fixture)' }), compilerState: () => 'found',
  lastProbe: () => 'none', rendererRecords: () => '0 record(s)', consentRecipe: () => 'default',
  grants: { accessibility: true, screenRecording: true, build }, ...options });

test('the shipped table is pinned, valid, covers every bench group and starts every group on Glide', () => {
  const text = readFileSync(TABLE_FILE, 'utf8');
  assert.equal(createHash('sha256').update(text).digest('hex'), TABLE_SHA256);
  const data = JSON.parse(text);
  assert.deepEqual(validateRuntimeGroups(data), Object.fromEntries(RUNTIME_GROUP_IDS.map(id => [id, 'own'])));
  assert.equal(runtimeGroups().problem, undefined);
  const benchGroups = Object.keys(JSON.parse(readFileSync(new URL('../bench/release-ab/tripwire.json', import.meta.url), 'utf8')).groups);
  const named = Object.values(data.groups).flatMap(entry => entry.bench).map(name => name.split(':')[0]);
  for (const group of benchGroups) assert.ok(named.includes(group), `${group} maps to a target group`);
});

test('an own entry needs evidence that meets the 2.0 bar, and a malformed table is refused', () => {
  assert.equal(validateRuntimeGroups(table({ safari: 'own' })).safari, 'own');
  const own = mutate => { const data = table({ safari: 'own' }); mutate(data.groups.safari); return data; };
  for (const bad of [
    own(entry => { delete entry.evidence; }),
    own(entry => { entry.evidence = { ...evidence, passes: { own: 11, engine: 12 } }; }),
    own(entry => { entry.evidence = { ...evidence, timeRatio: 1.01 }; }),
    own(entry => { entry.evidence = { ...evidence, date: 'yesterday' }; }),
    own(entry => { entry.evidence = { ...evidence, source: '' }; }),
    own(entry => { entry.runtime = 'glide'; }),
  ]) assert.throws(() => validateRuntimeGroups(bad), /RUNTIME_GROUPS_(EVIDENCE|INVALID) step=safari/);
  const missing = table({}); delete missing.groups.firefox;
  assert.throws(() => validateRuntimeGroups(missing), /step=groups/);
  assert.throws(() => validateRuntimeGroups({ ...table({}), groups: { ...table({}).groups, chrome: { runtime: 'own', evidence } } }), /step=groups/);
  assert.throws(() => validateRuntimeGroups({ ...table({}), version: 2 }), /RUNTIME_GROUPS_INVALID/);
});

test('targets map to groups by name, bundle id and app path; pids and app-less surfaces map to none', () => {
  const cases = {
    TextEdit: 'native', 'com.apple.TextEdit': 'native', '/System/Applications/TextEdit.app': 'native', Finder: 'native', 'Microsoft Word': 'native',
    Safari: 'safari', 'com.apple.Safari': 'safari', '/Applications/Safari.app': 'safari', safari: 'safari', 'Safari Technology Preview': 'safari',
    Firefox: 'firefox', 'org.mozilla.firefox': 'firefox', firefox: 'firefox', 'Firefox Nightly': 'firefox',
    'Google Chrome': 'turbo-browsers', chrome: 'turbo-browsers', 'net.imput.helium': 'turbo-browsers',
    Arc: 'other-browsers', 'com.microsoft.edgemac': 'other-browsers', edge: 'other-browsers', 'Brave Browser': 'other-browsers',
    // Families: a browser the name lists miss never falls to native.
    'Microsoft Edge Beta': 'other-browsers', 'com.microsoft.edgemac.Canary': 'other-browsers', 'Brave Browser Nightly': 'other-browsers',
    LibreWolf: 'other-browsers', Waterfox: 'other-browsers', 'Tor Browser': 'other-browsers', [['Google Chrome', 'for Testing'].join(' ')]: 'other-browsers',
    'org.mozilla.librewolf': 'firefox', 'Opera GX': 'other-browsers',
    '/Applications/Safari.app/Contents/MacOS/Safari': 'safari', 'Archive Utility': 'native', Operator: 'native',
  };
  for (const [target, group] of Object.entries(cases)) assert.equal(targetGroup(target), group, target);
  for (const target of ['4242', '', '  ', 'iab', 'dot', 'mcpapps', undefined, 7]) assert.equal(targetGroup(target), undefined, String(target));
});

test('per-group routing in both directions, the SLEIGHT_RUNTIME override, and the no-engine case', () => {
  const safariOwn = table({ safari: 'own' }), nativeOwn = table({ native: 'own' });
  assert.equal(selectRuntime(env, engine, 'Safari', safariOwn), 'own');
  assert.equal(selectRuntime(env, engine, 'TextEdit', safariOwn), 'engine');
  assert.equal(selectRuntime(env, engine, 'Safari', nativeOwn), 'engine');
  assert.equal(selectRuntime(env, engine, 'TextEdit', nativeOwn), 'own');
  // An unnamed target, and startup, use the startup runtime: the engine while the table splits the groups.
  assert.equal(selectRuntime(env, engine, '4242', nativeOwn), 'engine');
  assert.equal(selectRuntime(env, engine, undefined, nativeOwn), 'engine');
  assert.equal(selectRuntime(env, engine, undefined, table(Object.fromEntries(RUNTIME_GROUP_IDS.map(id => [id, 'own'])))), 'own');
  for (const SLEIGHT_RUNTIME of ['engine', 'own']) for (const exists of [engine, noEngine]) for (const target of ['Safari', 'TextEdit', undefined]) {
    assert.equal(selectRuntime({ ...env, SLEIGHT_RUNTIME }, exists, target, safariOwn), SLEIGHT_RUNTIME);
    assert.deepEqual(runtimePlan({ ...env, SLEIGHT_RUNTIME }, exists, safariOwn).routed, false);
  }
  assert.throws(() => selectRuntime({ ...env, SLEIGHT_RUNTIME: 'glide' }, engine, 'Safari', safariOwn), /engine or own/);
  for (const target of ['Safari', 'TextEdit', 'Firefox', 'Arc', 'Google Chrome', undefined])
    assert.equal(selectRuntime(env, noEngine, target, table({})), 'own');
  assert.deepEqual(runtimePlan(env, noEngine, table({})), { routed: false, primary: 'own', reason: 'glide-only',
    groups: Object.fromEntries(RUNTIME_GROUP_IDS.map(id => [id, 'own'])) });
  assert.deepEqual(runtimePlan(env, engine, safariOwn), { routed: true, primary: 'engine', reason: 'table',
    groups: { native: 'engine', safari: 'own', firefox: 'engine', 'other-browsers': 'engine', 'turbo-browsers': 'engine' } });
});

test('startup and all five groups use Glide by default and honor the engine override', () => {
  for (const [exists, runtime] of [[engine, 'own'], [noEngine, 'own']]) {
    assert.equal(selectRuntime(env, exists), runtime);
    assert.equal(runtimePlan(env, exists).routed, false);
    assert.equal(runtimePlan(env, exists).primary, runtime);
  }
  const override = { ...env, SLEIGHT_RUNTIME: 'engine' };
  for (const target of [undefined, 'TextEdit', 'Safari', 'Firefox', 'Arc', 'Chrome']) {
    assert.equal(selectRuntime(env, engine, target), 'own');
    assert.equal(selectRuntime(override, engine, target), 'engine');
  }
  assert.deepEqual(runtimePlan(override, engine), { routed: false, primary: 'engine', reason: 'override',
    groups: Object.fromEntries(RUNTIME_GROUP_IDS.map(id => [id, 'engine'])) });
  assert.equal(runtimeSelectionReason(env, engine), 'Glide engine: selected for every target group by runtime-groups.json');
  assert.equal(runtimeSelectionReason(env, noEngine), 'Glide engine: selected because no ChatGPT engine is installed');
  assert.match(runtimeSelectionReason(env, engine, table({ firefox: 'own' })), /routes each target group/);
});

test('doctor lines name each group and the runtime it gets', async () => {
  assert.deepEqual(runtimeGroupLines(env, engine), RUNTIME_GROUP_IDS.map(id => `group     ${id}: Glide engine (runtime-groups.json)`));
  assert.ok(runtimeGroupLines(env, engine, table({ safari: 'own' })).includes('group     safari: Glide engine (runtime-groups.json)'));
  assert.ok(runtimeGroupLines({ ...env, SLEIGHT_RUNTIME: 'own' }, engine).includes('group     native: Glide engine (SLEIGHT_RUNTIME)'));
  // A routed doctor checks Glide too, and a Glide that is not ready is a problem. The exit code here also reflects the
  // fixture's missing engine config, so the PROBLEM line is what proves the Glide check.
  const lines = [], runtimes = [];
  assert.equal(await doctor({ ...offlineDoctor, env, exists: engine, platform: 'darwin', preparedRuntime: () => undefined,
    runtimeGroups: table({ safari: 'own' }), log: line => lines.push(line),
    runtime: options => { runtimes.push(options.env.SLEIGHT_RUNTIME); return options.env.SLEIGHT_RUNTIME === 'own'
      ? { selected: 'own', ok: false, lines: ['Glide fixture not ready'] } : { selected: 'engine', ok: true, lines: [] }; },
    turbo: () => [], codex: () => [], cursor: () => [], grok: () => [], grokbot: async () => [], documentation: () => {} }), 1);
  assert.deepEqual(runtimes, [undefined, 'own']);
  // The real runtime section prints the group lines (the fake here doesn't).
  assert.ok(section({ env, exists: engine, table: table({ safari: 'own' }) }).lines
    .includes('group     safari: Glide engine (runtime-groups.json)'));
  assert.ok(lines.includes('PROBLEM   Glide serves safari but is not ready. Run setup again.'));
});

test('setup builds the Glide helper too when the table routes a group to it', async () => {
  const calls = [];
  assert.equal(await setup({ recordRuntime: () => {}, env, exists: engine, dryRun: true, runtimeGroups: table({ native: 'own' }),
    log: line => calls.push(line), glide: forbidden, readVersion: () => ({ version: '26.0' }) }), 0);
  assert.ok(calls.includes('would build the Glide helper for the groups runtime-groups.json gives it'));
  const unrouted = [];
  assert.equal(await setup({ recordRuntime: () => {}, env, exists: engine, dryRun: true,
    log: line => unrouted.push(line), glide: forbidden, readVersion: () => ({ version: '26.0' }) }), 0);
  assert.match(unrouted.join('\n'), /would build the Glide helper locally/);
  const optOut = [];
  assert.equal(await setup({ recordRuntime: () => {}, env: { ...env, SLEIGHT_RUNTIME: 'engine' }, exists: engine,
    dryRun: true, log: line => optOut.push(line), glide: forbidden, readVersion: () => ({ version: '26.0' }) }), 0);
  assert.doesNotMatch(optOut.join('\n'), /Glide/);
});

test('E7: with ChatGPT at an absent path and an empty CODEX_HOME, Glide serves, setup and doctor need no ChatGPT', async t => {
  const dir = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-grs1-e7-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'codex'));
  const e7 = { CODEX_HOME: join(dir, 'codex'), SLEIGHT_CHATGPT_APP: join(dir, 'absent', 'ChatGPT.app') };
  // The real filesystem check, not a fake exists.
  assert.equal(selectRuntime(e7), 'own');
  assert.deepEqual(runtimePlan(e7).routed, false);
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, env: e7, platform: 'darwin', preparedRuntime: () => undefined,
    // Since gap-2b the Glide doctor reports the host checks too. They read host settings, not ChatGPT, so they answer
    // empty here; the ChatGPT bundle's documentation check stays forbidden.
    log: line => lines.push(line), runtime: options => section(options), turbo: () => [], documentation: forbidden,
    codex: () => [], cursor: () => [], grok: () => [], grokbot: async () => [] }), 0);
  assert.ok(lines.includes('Glide engine: selected because no ChatGPT engine is installed'));
  assert.ok(lines.includes('ChatGPT engine absent (fine for Glide; ChatGPT.app is optional)'));
  for (const id of RUNTIME_GROUP_IDS) assert.ok(lines.includes(`group     ${id}: Glide engine (no ChatGPT engine installed)`), id);
  const setupLines = [], built = [];
  assert.equal(await setup({ recordRuntime: () => {}, env: e7, log: line => setupLines.push(line),
    glide: async () => { built.push('glide'); return 0; }, readVersion: forbidden, execFile: forbidden, open: forbidden,
    resolveServer: forbidden, doctor: forbidden }), 0);
  assert.deepEqual(built, ['glide']);
  assert.doesNotMatch(setupLines.join('\n'), /Install ChatGPT|ChatGPT\.app version|helper installer/);
  // The tool list and model-facing docs are Glide's own, not the ChatGPT bundle's.
  const { OWN_RUNTIME_TOOLS } = await import('../plugins/sleight/lib/runtime-select.mjs');
  const { MAC_JS_DESCRIPTION } = await import('../plugins/sleight/lib/runtime-api.mjs');
  assert.deepEqual(OWN_RUNTIME_TOOLS.map(tool => tool.name), ['js', 'js_reset', 'turn_ended']);
  assert.equal(OWN_RUNTIME_TOOLS[0].description, MAC_JS_DESCRIPTION);
  assert.match(readFileSync(new URL('../plugins/sleight/skills/drive-mac-apps/SKILL.md', import.meta.url), 'utf8'), /^## Glide engine$/m);
});

test('call targets come from getApp literals, browser ids and an app argument only', () => {
  assert.deepEqual(callTargets('js', { code: 'let app = await cua.getApp("TextEdit"); await app.click(3)' }), ['TextEdit']);
  assert.deepEqual(callTargets('js', { code: 'let tab = await cua.createBrowserTab("safari", "https://example.com")' }), ['safari']);
  assert.deepEqual(callTargets('js', { code: 'let tab = await cua.getTab(7, { browser: "firefox" })' }), ['firefox']);
  assert.deepEqual(callTargets('js', { code: 'await app.click(3)' }), []);
  assert.deepEqual(callTargets('drag', { app: 'Finder', from: 1, to: 2 }), ['Finder']);
  assert.deepEqual(callTargets('browser_read', { app: 'Safari' }), []);
});

// A fake sleight child: answers initialize, tools/list and tools/call, records every message it receives.
// stopText: a js call whose code holds STOP fails with that text (the Glide stop sentences from mac-driver/errors.mjs).
// initDelayMs holds the initialize reply; exitOnInit exits instead of answering it.
function fakeChild(runtime, { tools = ['js', 'js_reset', 'turn_ended', 'drag'], stopText, initDelayMs = 0, exitOnInit = false } = {}) {
  const stdin = new PassThrough(), stdout = new PassThrough(), seen = [];
  let exit;
  const exited = new Promise(resolve => { exit = resolve; });
  stdin.on('end', () => { stdout.end(); exit(0); });
  createInterface({ input: stdin }).on('line', line => {
    const message = JSON.parse(line); seen.push(message);
    const reply = result => stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    if (message.method === 'initialize') {
      if (exitOnInit) { stdout.end(); return exit(1); }
      setTimeout(() => reply({ serverInfo: { name: runtime } }), initDelayMs);
    } else if (message.method === 'tools/list') reply({ tools: tools.map(name => ({ name })) });
    else if (message.method === 'tools/call') {
      const args = message.params.arguments ?? {};
      if (args.ask) return stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 'approval-1', method: 'elicitation/create', params: {} }) + '\n');
      if (stopText && String(args.code ?? '').includes('STOP')) return reply({ isError: true, content: [{ type: 'text', text: stopText }] });
      // The relay's answer to the mod's person prompt (relay.mjs): its stop state after the lift.
      if (message.params.name === 'turn_ended' && Object.hasOwn(args, 'sleight_person_prompt'))
        return reply({ content: [], _meta: { 'sleight/stop-state': 'running' } });
      // The relay's turn-end receipt shape (relay.mjs: _meta sleight/receipt and sleight/stop on a sleight_stop end).
      const meta = message.params.name === 'turn_ended'
        ? { _meta: { 'sleight/receipt': { path: `${runtime}.json` }, ...args.sleight_stop ? { 'sleight/stop': { revoked: true } } : {} } } : {};
      reply({ content: [{ type: 'text', text: `${runtime}:${message.params.name}` }], ...meta });
    }
  });
  return { stdin, stdout, exited, seen, runtime };
}
function routed(plan, options = {}) {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), spawned = [], replies = new Map(), requests = [], counts = new Map();
  createInterface({ input: clientOut }).on('line', line => {
    const message = JSON.parse(line);
    if (message.method) requests.push(message);
    else { replies.set(message.id, message); counts.set(message.id, (counts.get(message.id) ?? 0) + 1); }
  });
  const router = createRuntimeRouter({ clientIn, clientOut, plan, turnEndWaitMs: 200,
    spawn: runtime => { const child = fakeChild(runtime, options[runtime]); spawned.push(child); return child; } });
  let id = 0;
  const send = message => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(check()); };
  const call = async (name, args, _meta) => {
    const request = ++id;
    send({ id: request, method: 'tools/call', params: { name, arguments: args, ...(_meta ? { _meta } : {}) } });
    await until(() => replies.has(request));
    return replies.get(request);
  };
  const calls = (child, name) => child.seen.filter(message => message.method === 'tools/call' && message.params.name === name);
  return { router, spawned, send, call, until, requests, replies, counts, clientIn, calls };
}
const safariOwnPlan = runtimePlan(env, engine, table({ safari: 'own' }));
// The mod's call attribution (relay.mjs modToolUseId: toolu_plugin_ plus 32 lowercase hex).
const MOD = { 'claudecode/toolUseId': 'toolu_plugin_' + 'b'.repeat(32) };

test('a routed session sends each target to its group runtime and the receipt names both', async () => {
  const session = routed(safariOwnPlan);
  session.send({ id: 'init', method: 'initialize', params: { clientInfo: { name: 'claude-code' } } });
  session.send({ method: 'notifications/initialized' });
  await session.until(() => session.replies.has('init'));
  assert.deepEqual(session.spawned.map(child => child.runtime), ['engine']);
  const native = await session.call('js', { code: 'let app = await cua.getApp("TextEdit")' });
  assert.equal(native.result.content[0].text, 'engine:js');
  assert.deepEqual(native.result._meta['sleight/runtime'], { group: 'native', runtime: 'engine', target: 'TextEdit' });
  const safari = await session.call('js', { code: 'let tab = await cua.createBrowserTab("safari", "https://example.com")' });
  assert.equal(safari.result.content[0].text, 'own:js');
  assert.deepEqual(safari.result._meta['sleight/runtime'], { group: 'safari', runtime: 'own', target: 'safari' });
  const own = session.spawned[1];
  assert.deepEqual(own.seen.slice(0, 3).map(message => message.method), ['initialize', 'notifications/initialized', 'tools/list']);
  assert.deepEqual(own.seen[0].params, { clientInfo: { name: 'claude-code' } });
  // A call that names no app stays on the runtime of the last call that did, across the mod's mid-turn frames.
  assert.equal((await session.call('js', { code: 'await tab.click(2)' })).result.content[0].text, 'own:js');
  assert.equal((await session.call('drag', { app: 'Finder', from: 1, to: 2 })).result.content[0].text, 'engine:drag');
  for (const frame of [{ sleight_say: 'Clicking the field' }, { sleight_stats_skip: { snapshot: true } }, { sleight_stats_begin: 'turn-1' }])
    assert.equal((await session.call('turn_ended', frame)).result.content[0].text, 'engine:turn_ended');
  assert.equal((await session.call('js', { code: 'await tab.click(2)' })).result.content[0].text, 'own:js');
  // A hook's turn end reaches both runtimes; the client gets one reply, with Glide's receipt beside the engine's.
  const ended = await session.call('turn_ended', { hook_event_name: 'Stop' });
  assert.equal(ended.result.content[0].text, 'engine:turn_ended');
  assert.deepEqual(ended.result._meta['sleight/receipt'], { path: 'engine.json' });
  assert.deepEqual(ended.result._meta['sleight/runtime-own'], { 'sleight/receipt': { path: 'own.json' } });
  assert.equal(session.calls(own, 'turn_ended').length, 4);
  assert.equal((await session.call('js', { code: 'await app.click(2)' })).result.content[0].text, 'engine:js');
  assert.ok([...session.counts.values()].every(count => count === 1));
  session.clientIn.end();
  assert.equal(await session.router.done, 0);
});

test('a routed session refuses a call naming two runtimes and a tool the group runtime lacks, before any child sees it', async () => {
  const session = routed(safariOwnPlan, { own: { tools: ['js', 'js_reset', 'turn_ended'] } });
  const mixed = await session.call('js', { code: 'await cua.getApp("TextEdit"); await cua.getApp("Safari")' });
  assert.equal(mixed.result.isError, true);
  assert.match(mixed.result.content[0].text, /TextEdit on the ChatGPT engine, Safari on the Glide engine.*one call per app/);
  assert.equal(session.spawned.length, 1);
  assert.equal(session.spawned[0].seen.filter(message => message.method === 'tools/call').length, 0);
  const hover = await session.call('hover', { app: 'Safari', at: [1, 1] });
  assert.match(hover.result.content[0].text, /safari targets run on the Glide engine, which has no hover tool/);
  assert.equal(session.spawned[1].seen.filter(message => message.method === 'tools/call').length, 0);
  session.clientIn.end(); await session.router.done;
});

for (const stopText of [MAC_DRIVER_SENTENCES.USER_STOPPED, GLIDE_STOP_SESSION_NOTICE, GLIDE_STOP_PERSON_NOTICE, GLIDE_INTERRUPT_NOTICE]) {
  test(`Glide's stop (${stopText.slice(0, 20)}) stops its peer and refuses calls until every runtime reports running`, async () => {
    const session = routed(safariOwnPlan, { own: { stopText } });
    await session.call('js', { code: 'await cua.getApp("TextEdit")' });
    const stop = await session.call('js', { code: 'await cua.getApp("Safari") // STOP' });
    assert.equal(stop.result.isError, true);
    const [engineChild] = session.spawned;
    await session.until(() => engineChild.seen.filter(message => message.method === 'notifications/sleight/peer-stop').length === 1);
    assert.match((await session.call('js', { code: 'await cua.getApp("TextEdit")' })).result.content[0].text, /Glide engine stopped this turn/);
    // A mid-turn mod frame, a bare end, an unattributed hook end and the mod's own ordinary hook end leave it in force
    // (gap-4b finding 1: the router lifted on any attributed hook end, which the mod sends at every turn end).
    for (const [args, meta] of [[{ sleight_say: 'Next step' }, MOD], [{}], [{ hook_event_name: 'Stop' }],
      [{ hook_event_name: 'Stop' }, { 'claudecode/toolUseId': 'toolu_01' + 'a'.repeat(30) }], [{ hook_event_name: 'Stop' }, MOD],
      [{ hook_event_name: 'Interrupt' }, MOD]]) {
      await session.call('turn_ended', args, meta);
      assert.match((await session.call('js', { code: 'await app.click(1)' })).result.content[0].text, /stopped this turn/);
    }
    assert.equal(session.calls(engineChild, 'js').length, 1);
    // The mod's person prompt lifts it, once both runtimes answer it with their running state.
    await session.call('turn_ended', { sleight_person_prompt: 'composer' }, MOD);
    assert.equal((await session.call('js', { code: 'await cua.getApp("TextEdit")' })).result.content[0].text, 'engine:js');
    session.clientIn.end(); await session.router.done;
  });
}

test("a person's Stop (the hook's sleight_stop end) reaches every running runtime with each receipt", async () => {
  const session = routed(safariOwnPlan);
  await session.call('js', { code: 'await cua.getApp("Safari")' });
  const stop = await session.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true });
  for (const child of session.spawned) assert.equal(session.calls(child, 'turn_ended')[0].params.arguments.sleight_stop, true);
  assert.deepEqual(stop.result._meta['sleight/stop'], { revoked: true });
  assert.deepEqual(stop.result._meta['sleight/runtime-own']['sleight/stop'], { revoked: true });
  session.clientIn.end(); await session.router.done;
});

test('a Glide child that exits during startup answers its waiting call exactly once', async () => {
  const session = routed(safariOwnPlan, { own: { exitOnInit: true } });
  session.send({ id: 'init', method: 'initialize', params: {} });
  await session.until(() => session.replies.has('init'));
  const reply = await session.call('js', { code: 'await cua.getApp("Safari")' });
  assert.equal(reply.result.isError, true);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok([...session.counts.values()].every(count => count === 1));
  // The engine keeps serving its own groups.
  assert.equal((await session.call('js', { code: 'await cua.getApp("TextEdit")' })).result.content[0].text, 'engine:js');
  session.clientIn.end(); await session.router.done;
});

test('a call cancelled while its Glide child starts never reaches that child', async () => {
  const session = routed(safariOwnPlan, { own: { initDelayMs: 100 } });
  session.send({ id: 'init', method: 'initialize', params: {} });
  await session.until(() => session.replies.has('init'));
  session.send({ id: 'early', method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getApp("Safari")' } } });
  session.send({ method: 'notifications/cancelled', params: { requestId: 'early' } });
  await session.until(() => session.spawned[1]?.seen.some(message => message.method === 'tools/list'));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(session.calls(session.spawned[1], 'js').length, 0);
  assert.equal(session.replies.has('early'), false);
  session.clientIn.end(); await session.router.done;
});

test('a child request reaches the client under a router id and its answer returns to that child', async () => {
  const session = routed(safariOwnPlan);
  session.send({ id: 9, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getApp("Safari")', ask: true } } });
  await session.until(() => session.requests.some(message => message.method === 'elicitation/create'));
  const asked = session.requests.find(message => message.method === 'elicitation/create');
  assert.notEqual(asked.id, 'approval-1');
  session.send({ id: asked.id, result: { action: 'decline' } });
  await session.until(() => session.spawned[1].seen.some(message => message.id === 'approval-1' && message.result));
  session.clientIn.end(); await session.router.done;
});

test('Mac answer withdraws the routed phone form under its client ID and drops late replies', async () => {
  const session = routed(safariOwnPlan);
  session.send({ id: 9, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getApp("Safari")', ask: true } } });
  await session.until(() => session.requests.some(message => message.method === 'elicitation/create'));
  const asked = session.requests.find(message => message.method === 'elicitation/create');
  const child = session.spawned[1];
  child.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'approval-1' } }) + '\n');
  await session.until(() => session.requests.some(message => message.method === 'notifications/cancelled'));
  session.send({ id: asked.id, result: { action: 'accept' } });
  session.clientIn.end(); await session.router.done;
  assert.equal(session.requests.find(message => message.method === 'notifications/cancelled').params.requestId, asked.id);
  assert.equal(child.seen.some(message => message.id === 'approval-1' && message.result), false);
});
