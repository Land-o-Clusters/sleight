// GTF-A1 (lane gwin1): `cua.getApp(app, { window })` selects the window in the same call, through select_window's
// own path and its native matcher.
//
// Recordings: canary bank speed3-verbs, as3-safari-smoke-red-G-r1 and
// as3-firefox-smoke-red-G-r1 (transcript.jsonl calls 1 and 2, observations/tasks/smoke-red/trace-84384.jsonl and
// trace-93737.jsonl). Window fields (pid, processStart, windowId, title, bounds, identityCorroboration,
// windowSubrole, windowIdentifier) come from the toolSurface rows of trace ids 4 (Safari) and 4 and 13 (Firefox).
// The tree lines are the first lines of the reads in those rows. The model's select_window arguments are calls 1:
// Safari matched "Sleight Gate ccd50d0b-..." by its title ending, Firefox by its exact title. Firefox's
// "Tidewell Demo Shop" title is the same window after its page loaded (trace id 13). The second window of each app
// copies the recorded shape with another number and title (no second window was recorded).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { registerHooks } from 'node:module';
import { windowAcquisition, WINDOW_OPTION_FIX } from '../plugins/sleight/lib/window-acquisition.mjs';
import { gatePopupReads } from '../bench/fowl/origin-hook.mjs';
import { nativeToolsSkip } from './fixtures/mac-driver-tools.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// The compiled helper's own select-window.js answers every selection. GWIN1_MUTANT=short lets a title ending under
// 12 code points match, as a looser matcher would. GWIN1_MUTANT=noselect drops the option without selecting.
const MUTANTS = { short: ['if count >= 12 {', 'if count >= 1 {'],
  noselect: ["    const result = await callLocal({ id, params: { name: 'select_window', arguments: args } }, undefined, { current, approval });",
    '    return;'] };
let hook, applied = false;
if (process.env.GWIN1_MUTANT === 'noselect') {
  const [before, after] = MUTANTS.noselect;
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/relay.mjs', import.meta.url).href) return loaded;
    assert.ok(String(loaded.source).includes(before), 'mutation anchor'); applied = true;
    return { ...loaded, source: String(loaded.source).replace(before, after) };
  } });
}
const { createMacDriverClient } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
const { createOwnRuntime, normalizeRuntimeLine } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
hook?.deregister();
if (hook) assert.equal(applied, true, 'requested mutation reached production source');
let runner;
function nativeRunner() {
  if (runner) return runner;
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gwin1-')));
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  let composed = macDriverSource();
  if (process.env.GWIN1_MUTANT === 'short') {
    const [before, after] = MUTANTS.short;
    assert.ok(composed.includes(before), 'mutation anchor'); composed = composed.replace(before, after);
  }
  const at = composed.lastIndexOf('\ndriverMain()');
  const source = join(root, 'tools.swift'), binary = join(root, 'tools');
  writeFileSync(source, composed.slice(0, at) + '\n' + readFileSync(new URL('./fixtures/mac-driver-tools.swift', import.meta.url), 'utf8'));
  const r = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000, maxBuffer: 65536 });
  assert.equal(r.status, 0, r.stderr);
  runner = (args, fixture) => {
    const out = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000,
      input: JSON.stringify({ script: 'select-window.js', args, fixture }) + '\n', maxBuffer: 1048576 });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout.trim().split('\n').at(-1)).result;
  };
  return runner;
}

const recorded = {
  safari: { app: 'Safari', bundleId: 'com.apple.Safari', pid: 84239, processStart: '1795394581.927795', windowId: '41454',
    title: 'sleight benchmark — Sleight Gate ccd50d0b-8808-41e7-a677-e8662728789a', bounds: { x: 20, y: 53, width: 1280, height: 900 },
    identityVerified: true, identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow', layer: 0,
    windowIdentifier: 'SafariWindow?IsSecure=false&UUID=120851C5-E709-4A9B-8DB6-541DD352B442',
    hidden: false, minimized: false, onScreen: true, fullScreen: false },
  firefox: { app: 'Firefox', bundleId: 'org.mozilla.firefox', pid: 93605, processStart: '1795395154.226943', windowId: '41571',
    title: 'Sleight Gate c4759373-98e7-4cfc-b7f8-aae46ae7f9f3', bounds: { x: 4, y: 33, width: 1280, height: 854 },
    identityVerified: true, identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow', layer: 0,
    hidden: false, minimized: false, onScreen: true, fullScreen: false },
};
// What the model passed to select_window in each recording.
const asked = { safari: 'Sleight Gate ccd50d0b-8808-41e7-a677-e8662728789a', firefox: 'Sleight Gate c4759373-98e7-4cfc-b7f8-aae46ae7f9f3' };
const other = (window, title) => ({ ...window, windowId: String(Number(window.windowId) + 7), title,
  bounds: { ...window.bounds, x: window.bounds.x + 40, y: window.bounds.y + 40 } });
const treeText = window => `Window: "${window.title}", App: ${window.app}.\n` + (window.app === 'Safari'
  ? `0 standard window ${window.title}, ID: ${window.windowIdentifier}, Secondary Actions: raise\n\t1 split group`
  : `0 standard window (focused) ${window.title}, Secondary Actions: raise\n\t1 close button`);
const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');

async function fixture(t, browser, { realClient = false, windows: initial, windowReadGate,
  ask = async () => 'accept', stopEngine, actionFault } = {}) {
  const select = nativeRunner();
  let windows = structuredClone(initial ?? [other(recorded[browser], 'Start Page'), recorded[browser]]);
  let readId = 0;
  const calls = [], selectResults = [];
  const app = () => windows[0];
  const nativeApp = () => ({ appId: app().bundleId, name: app().app, path: `/Applications/${app().app}.app`, pid: app().pid, active: false,
    // gshown1: AXMain as the app reports it (the first window), as select-window.js reads it.
    tree: { AXWindows: windows.map((w, key) => ({ key: w.replacement ? 'replacement' : key, AXRole: 'AXWindow', AXTitle: w.title, AXSubrole: w.windowSubrole,
      AXPosition: [w.bounds.x, w.bounds.y], AXSize: [w.bounds.width, w.bounds.height], AXMain: key === 0 })) } });
  const cg = () => windows.map(w => ({ kCGWindowOwnerPID: w.pid, kCGWindowNumber: Number(w.windowId), kCGWindowLayer: 0,
    kCGWindowBounds: { X: w.bounds.x, Y: w.bounds.y, Width: w.bounds.width, Height: w.bounds.height } }));
  const find = id => windows.find(w => w.windowId === id);
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'personState') return { token: 'fixture', personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (method === 'resolveApp') {
      const found = typeof params.selector === 'object' ? windows.filter(w => w.windowId === params.selector.windowId)
        : windows.filter(w => [w.app, w.bundleId].includes(params.selector));
      if (!found.length) throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      const w = found[0];
      return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, running: true },
        windows: found.map(window => ({ ...window, identityVerified: false })) };
    }
    if (method === 'verifyWindowIdentity') {
      const window = find(params.windowId);
      if (!window) throw Object.assign(Error('IDENTITY_UNVERIFIED'), { code: 'IDENTITY_UNVERIFIED', delivery: 'not-sent', retry: 'safe' });
      return { window };
    }
    if (method === 'getAXState') {
      const window = find(params.windowId);
      const text = treeText(window) + (window.page ? '\n\t2 web area URL: ' + window.page : '');
      return { window, text, readId: ++readId, truncated: false };
    }
    if (method === 'localTool' && params.args[0] === 'select-window.js') {
      const args = params.args[1];
      // gshown1: the core's first-root record, which production keeps for every window the helper bound.
      const result = select(args, { frontPID: 2, apps: [nativeApp()], cg: cg(),
        driverIdentities: [{ pid: app().pid, processStart: app().processStart }],
        acquiredRoots: windows.map((w, key) => ({ windowId: w.windowId, processStart: w.processStart, key })) });
      selectResults.push(result);
      return result;
    }
    if (DRIVER_ACTION_METHODS.includes(method)) {
      if (actionFault) throw actionFault;
      const window = find(params.windowId);
      if (method === 'pressKey' && params.args[0] === 'Return' && window.navigate)
        Object.assign(window, { title: 'Tidewell Demo Shop', page: window.navigate });
      return { window, readId, delivery: 'sent-verified', retry: 'read-first' };
    }
    assert.fail(method);
  };
  const build = 'b'.repeat(64);
  const wire = realClient ? createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build,
    spawn() {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const r = JSON.parse(bytes); done();
        Promise.resolve(r.method === 'ping' ? { protocol: r.protocol, apiVersion: 2, build,
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'localTool', 'rendererRestore'] }
          : request(r.method, r.params)).then(result => child.stdout.write(JSON.stringify({ protocol: r.protocol,
            platform: 'darwin', nonce: r.nonce, id: r.id, ok: true, result }) + '\n'), error => child.stdout.write(JSON.stringify({
            protocol: r.protocol, platform: 'darwin', nonce: r.nonce, id: r.id, ok: false,
            error: { ...DRIVER_CODES[error.code], code: error.code, message: error.message, delivery: error.delivery, retry: error.retry } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
    },
  }) }) : { request, ping: async () => ({ build }), close() {}, restart() {} };
  const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} };
  const runtime = createOwnRuntime({ driver: wire, inputRegistrar: await prepareMacInputRegistrar(wire, build), lease,
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false, windowReadGate,
    // As in production, Stop binds select_window to the app's process, so the helper's identity carries its start time.
    stopControl: { async begin() { return () => {}; } },
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    localTools: runtime.localServices.localTools, ask, stopEngine, inspectInput: async () => ({ ok: true }),
    inputLease: { acquire: () => 'fixture', renew() {}, release() {}, releaseChecked() {}, close() {} },
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, openAutoShot: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  let id = 0, buffer = ''; const pending = new Map();
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const m = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
      pending.get(m.id)?.(m.result); pending.delete(m.id);
    }
  });
  const tools = [];
  const preflight = (name, args, id, meta) => normalizeRuntimeLine(
    JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args, _meta: meta } }), runtime.normalizeCode);
  const call = async (name, args, meta) => {
    tools.push(name);
    const requestId = ++id;
    const checked = preflight(name, args, requestId, meta);
    if (checked.reject) return runtime.rejectMisuse(checked.code, checked.id);
    return new Promise(resolve => {
      pending.set(requestId, resolve);
      input.write(checked.line + '\n');
    });
  };
  return { call, js: code => call('js', { code }), preflight, calls, tools, runtime,
    selections: () => calls.filter(([m, p]) => m === 'localTool' && p.args[0] === 'select-window.js').length, selectResults,
    reads: () => calls.filter(([m]) => m === 'getAXState').map(([, p]) => p.windowId),
    sent: () => calls.filter(([m]) => DRIVER_ACTION_METHODS.includes(m)).map(([m, p]) => [m, p.windowId, p.args?.[0]]),
    retitle: (windowId, title, replacement = false) => {
      windows = windows.map(w => w.windowId === windowId ? { ...w, title, replacement } : w);
    } };
}

const skip = replWorkerSkip || nativeToolsSkip;
const acquire = (app, window) => `let app = await cua.getApp(${JSON.stringify(app)}, { window: ${JSON.stringify(window)} });`;

test('gref2b exact-title Finder recovery reads the held selection without raising it', { skip }, async t => {
  const [request, refusal] = readFileSync(new URL('./fixtures/gref2b/trace-55944.jsonl', import.meta.url), 'utf8')
    .trimEnd().split('\n').map(JSON.parse);
  const { app, title } = request.msg.params.arguments;
  assert.match(plain(refusal.msg.result), /No window selected; nothing ran. sleight: READ_FIRST_REQUIRED/);
  const window = { ...recorded.firefox, app, title, bundleId: 'com.apple.finder' };
  const f = await fixture(t, 'finder', { realClient: true, windows: [window] });
  assert.equal((await f.js(acquire(app, title))).isError, false);
  // The explicit native selection is input and leaves the original read fence.
  const selected = await f.call('select_window', { app, title });
  assert.notEqual(selected.isError, true, plain(selected));
  const before = f.selections();
  const result = await f.js(acquire(app, title) + '\nlet st = await app.getAXState({disableDiffing: true});\nst');
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /Window: "Files-/);
  // gshown1 (review round 1, Astra 1): the held-title shortcut is gone. The title goes through select_window, whose
  // native proof reuses the held, acquired main window under the read fence: no raise, so no input.
  assert.equal(f.selections(), before + 1);
  assert.equal(f.selectResults.at(-1).reused, true, JSON.stringify(f.selectResults.at(-1)));
  assert.equal(f.selectResults.at(-1).posted, false);
  assert.deepEqual(f.sent(), []);

  await new Promise(resolve => setImmediate(resolve));
  const selectedAfterRead = await f.call('select_window', { app, title });
  assert.notEqual(selectedAfterRead.isError, true, plain(selectedAfterRead));
  f.retitle(window.windowId, 'Renamed folder');
  const renamed = await f.js(acquire(app, title) + '\nawait app.getAXState();');
  assert.equal(renamed.isError, false, plain(renamed));
  assert.match(plain(renamed), /Selected "Renamed folder"/);
  assert.equal(f.selectResults.at(-1).reused, true);
  const reads = f.reads().length;
  f.retitle(window.windowId, 'A different Finder document', true);
  const retitled = await f.js(acquire(app, title) + '\nawait app.getAXState();');
  assert.equal(retitled.isError, true);
  assert.equal(f.reads().length, reads, 'the old title cannot authorize a read of the replacement');
  assert.deepEqual(f.sent(), []);
});

test('rf7 round 7 handoff repeats the gate title after open on the same window', { skip }, async t => {
  const window = { ...recorded.firefox, windowId: '891825', title: 'Sleight Gate b2308aba-9e77-4094-ad8b-b86c4e5ac80d',
    navigate: 'http://127.0.0.1:5420/t/handoff/shop/' };
  const gate = { apps: [window.app, window.bundleId], title: window.title, pid: window.pid };
  const windowReadGate = gatePopupReads({ FOWL_GATE_WINDOW: JSON.stringify(gate), SLEIGHT_RUNTIME: 'own' });
  const f = await fixture(t, 'firefox', { realClient: true, windows: [window, other(window, 'Start Page')], windowReadGate });
  const select = acquire(window.app, window.title);
  const first = await f.js(select + '\nawait app.open(' + JSON.stringify(window.navigate) + ');');
  assert.equal(first.isError, false, plain(first));
  assert.match(plain(first), /open -> arrived/);
  const second = await f.js(select + '\nawait app.getAXState({disableDiffing:true});');
  assert.equal(second.isError, false, plain(second));
  assert.match(plain(second), /Selected "Tidewell Demo Shop"/);
  assert.equal(f.selectResults.at(-1).reused, true);
  assert.equal(f.selections(), 2);
  assert.ok(f.reads().length >= 2 && f.reads().every(id => id === window.windowId));
  assert.deepEqual(f.sent().map(([method, , arg]) => [method, arg]),
    [['pressKey', 'super+l'], ['typeText', window.navigate], ['pressKey', 'Return']]);
});

test('gref2b2 a duplicate exact title falls back to select_window', { skip }, async t => {
  const title = 'Files-6f477d1c-946347c1fb916a8d';
  const app = 'Finder';
  const held = { ...recorded.firefox, app, title, bundleId: 'com.apple.finder' };
  const twin = other(held, 'Another Finder window');
  const f = await fixture(t, 'finder', { realClient: true, windows: [held, twin] });
  const acquired = await f.js(acquire(app, title) + ' await app.getAXState();');
  assert.equal(acquired.isError, false, plain(acquired));
  const selections = f.selections(), reads = f.reads();
  f.retitle(twin.windowId, title);

  const result = await f.js(acquire(app, title) + ' await app.getAXState();');
  assert.equal(f.selections(), selections + 1, 'duplicate title must use normal selection');
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /Expected exactly one matching window, found 2/);
  assert.deepEqual(f.reads(), reads);
  assert.deepEqual(f.sent(), []);
});

test('GTF15g Finder exact title survives launcher preflight and selects before the cell runs', { skip, timeout: 240000 }, async t => {
  // GTF15f trace, JS receipt id 3, followed by the title-option calls from transcript lines 14 and 21.
  const window = { ...recorded.firefox, app: 'Finder', bundleId: 'com.apple.finder', pid: 735,
    processStart: '1795814162.30710', windowId: '368157', title: 'Files-6f477d1c-946347c1fb916a8d',
    bounds: { x: 259, y: 221, width: 915, height: 436 }, windowIdentifier: 'FinderWindow' };
  const f = await fixture(t, 'finder', { windows: [window] });
  const code = acquire(window.app, window.title);
  const result = await f.js(code + '\nawait app.getAXState();');
  assert.equal(result.isError, false, plain(result));
  assert.ok(plain(result).includes(`Selected "${window.title}" by title.`), plain(result));
  assert.ok(plain(result).includes(`Window: "${window.title}", App: Finder.`), plain(result));
  assert.equal(f.selections(), 1);
  assert.ok(f.reads().length > 0 && f.reads().every(id => id === window.windowId));
  assert.deepEqual(f.sent(), []);

  const reads = f.reads().length;
  const misuse = await f.js(code + '\nawait app.click(null);');
  assert.equal(misuse.isError, true, plain(misuse));
  assert.match(plain(misuse), /Use a current element number/);
  assert.equal(f.selections(), 1, 'a later literal misuse refuses before another selection');
  assert.equal(f.reads().length, reads);
  assert.deepEqual(f.sent(), []);
});

const canary = readFileSync(new URL('./fixtures/gwin2-window-acquisition.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n').map(row => JSON.parse(row).message.content[0]);
for (const [task, browser, index, marker] of [
  ['form-travel', 'safari', 0, 'Sleight Gate c7878799-5fb3-454c-ab3f-5ec0eae09924'],
  ['survey-p09', 'safari', 2, 'Sleight Gate b2078e28-bc97-476a-a0b4-a493dda88fb3'],
  ['handoff', 'firefox', 6, 'Sleight Gate 84709c39-29b3-4133-babe-505b9802693a'],
]) test(`gwin2 recorded ${task} acquisition reaches the selected window through launcher preflight`, { skip, timeout: 240000 }, async t => {
  const original = recorded[browser];
  const window = { ...original, title: browser === 'safari' ? `sleight benchmark — ${marker}` : marker };
  const windowReadGate = gatePopupReads({ FOWL_GATE_WINDOW: JSON.stringify({ apps: [window.app, window.bundleId], title: marker, pid: window.pid }) });
  const f = await fixture(t, browser, { windows: [other(window, 'Start Page'), window], windowReadGate, realClient: true });
  const result = await f.call('js', canary[index].input);
  assert.notEqual(plain(result), canary[index + 1].content);
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /Selected .* by title(?: ending)?\./);
  assert.equal(f.selections(), 1);
  assert.ok(f.reads().length > 0);
  assert.ok(f.reads().every(id => id === window.windowId));
  assert.deepEqual(f.sent(), []);
  assert.deepEqual(f.tools, ['js']);
});

test('gwin2 recorded CC dropdown cell passes preflight without removing its title option', { skip }, async t => {
  const f = await fixture(t, 'safari');
  const { reject, line } = f.preflight('js', canary[10].input, 1);
  assert.equal(reject, undefined);
  assert.equal(JSON.parse(line).params.arguments.code, canary[10].input.code);
});

test('gwin2 recorded survey-p10 single-object title refuses with form-specific recovery', { skip }, async t => {
  const f = await fixture(t, 'firefox');
  const result = await f.call('js', canary[4].input);
  assert.equal(result.isError, true);
  assert.notEqual(plain(result), canary[5].content);
  assert.match(plain(result), /GET_APP_WINDOW_SELECTOR: Use cua\.getApp/);
  assert.match(plain(result), /cua\.getApp\("app", \{window:"title"\}\)/);
  assert.match(plain(result), /Operation not sent\.$/);
  assert.doesNotMatch(plain(result), /e8d1fd21/);
  assert.deepEqual(f.calls.filter(([method]) => method !== 'inputGateState'), []);
});

test('gwin2 a literal or dynamic invalid option and a later literal misuse refuse before selecting', { skip }, async t => {
  const f = await fixture(t, 'safari');
  const base = acquire('Safari', asked.safari);
  for (const source of [
    base.replace('});', ', invalid: true});'),
    base.replace('});', ', ...options});'),
    base.replace('});', ', emit: option});'),
    base + '\nawait app.click(null);',
  ]) {
    const result = await f.js(source);
    assert.equal(result.isError, true, plain(result));
    assert.deepEqual(f.calls.filter(([method]) => method !== 'inputGateState'), [], source);
  }
});

test('gwin2 Stop during selection approval keeps the acquisition and its action from running', { skip, timeout: 30000 }, async t => {
  const shown = Promise.withResolvers(), answer = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const f = await fixture(t, 'safari', {
    ask: async () => { shown.resolve(); return answer.promise; },
    stopEngine: async () => { finished.resolve(); return { collected: true }; },
  });
  const acquisition = f.js(acquire('Safari', asked.safari) + '\nawait app.pressKey("super+r");');
  await shown.promise;
  const stopped = f.call('turn_ended', { sleight_stop: true }, { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) });
  await finished.promise;
  answer.resolve('accept');
  const result = await stopped;
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.selections(), 0);
  assert.deepEqual(f.reads(), []);
  assert.deepEqual(f.sent(), []);
  void acquisition;
});

test('gwin1 planner: the option leaves the cell and becomes select_window arguments', () => {
  assert.equal(windowAcquisition('let app = await cua.getApp("Safari");'), undefined);
  assert.equal(windowAcquisition('let app = await cua.getApp({ windowId: 7 });'), undefined);
  assert.deepEqual(windowAcquisition('let app = await cua.getApp("Safari", { window: "Sleight Gate x" });\nawait app.getAXState();'),
    { code: 'let app = await cua.getApp("Safari");\nawait app.getAXState();', select: { app: 'Safari', title: 'Sleight Gate x' } });
  assert.deepEqual(windowAcquisition('const a = await cua.getApp("TextEdit", { emit: false, window: "file:///tmp/a.txt" })'),
    { code: 'const a = await cua.getApp("TextEdit", { emit: false })', select: { app: 'TextEdit', url: 'file:///tmp/a.txt' } });
  for (const code of [
    'let w = "x"; let b = await cua.getApp("Safari", { window: w });',
    'let b = await cua.getApp("Safari", { window: title });',
    'let b = await cua.getApp(name, { window: "Sleight Gate x" });',
    'let b = await cua.getApp("Safari", { window: "" });',
  ]) assert.deepEqual(windowAcquisition(code), { fix: WINDOW_OPTION_FIX }, code);
  const start = WINDOW_OPTION_FIX + ' Start each js call separately.\n';
  for (const code of [
    'await app.pressKey("a");\nlet b = await cua.getApp("Safari", { window: "Sleight Gate x" });',
    'if (x) { let b = await cua.getApp("Safari", { window: "Sleight Gate x" }); }',
  ]) assert.deepEqual(windowAcquisition(code), { fix: start + 'await cua.getApp("Safari", {window:"Sleight Gate x"})' }, code);
  assert.deepEqual(windowAcquisition('let a = await cua.getApp("Safari", { window: "A title here x" }); let b = await cua.getApp("Firefox", { window: "B title here x" });'),
    { fix: start + 'await cua.getApp("Safari", {window:"A title here x"})\nawait cua.getApp("Firefox", {window:"B title here x"})' });
});

for (const browser of ['safari', 'firefox']) for (const realClient of [false, true]) {
  test(`gwin1 ${browser}: getApp with window reaches the state of select_window then getApp, realClient=${realClient}`, { skip, timeout: 60000 }, async t => {
    const window = recorded[browser];
    // The recorded two-call entry.
    const two = await fixture(t, browser, { realClient });
    const selected = await two.call('select_window', { app: window.app, title: asked[browser] });
    assert.notEqual(selected.isError, true, plain(selected));
    const twoRead = await two.js(`let app = await cua.getApp(${JSON.stringify(window.app)});`);
    assert.equal(twoRead.isError, false, plain(twoRead));
    // The same entry in one call.
    const one = await fixture(t, browser, { realClient });
    const oneRead = await one.js(acquire(window.app, asked[browser]));
    assert.equal(oneRead.isError, false, plain(oneRead));
    const header = `Window: "${window.title}", App: ${window.app}.`;
    for (const result of [twoRead, oneRead]) {
      assert.ok(plain(result).includes(header), plain(result));
      assert.match(plain(result), new RegExp(`Bound to selected window: ${window.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));
    }
    assert.ok(plain(oneRead).includes(`Selected "${window.title}" by ${browser === 'safari' ? 'title ending' : 'title'}.`), plain(oneRead));
    assert.equal(one.selections(), 1);
    assert.deepEqual(one.reads(), two.reads());
    assert.deepEqual(one.reads().at(-1), window.windowId);
    assert.deepEqual(one.tools, ['js']);
    assert.deepEqual(two.tools, ['select_window', 'js']);
    // The next action needs no select_window and goes to the selected window, in both.
    for (const f of [two, one]) {
      const pressed = await f.js('await app.pressKey("super+r");');
      assert.equal(pressed.isError, false, plain(pressed));
      assert.deepEqual(f.sent(), [['pressKey', window.windowId, 'super+r']]);
    }
    assert.deepEqual(one.tools, ['js', 'js']);
  });
}

for (const realClient of [false, true]) {
  test(`gwin1 no match refuses with the window titles, runs nothing and clears the selection, realClient=${realClient}`, { skip, timeout: 60000 }, async t => {
    const f = await fixture(t, 'firefox', { realClient });
    assert.equal((await f.js(acquire('Firefox', asked.firefox))).isError, false);
    const reads = f.reads().length;
    const missed = await f.js(acquire('Firefox', 'Nonexistent window 0123') + '\nawait app.pressKey("super+r");');
    assert.equal(missed.isError, true, plain(missed));
    assert.match(plain(missed), /Expected exactly one matching window, found 0\. Firefox has 2 windows now: "Start Page", "Sleight Gate c4759373-98e7-4cfc-b7f8-aae46ae7f9f3"/);
    assert.equal(f.reads().length, reads);
    assert.deepEqual(f.sent(), []);
    // The earlier selection is gone: getApp alone acquires the app's first window, unbound.
    const plainRead = await f.js('let app = await cua.getApp("Firefox");');
    assert.doesNotMatch(plain(plainRead), /Bound to selected window/);
    assert.ok(plain(plainRead).includes('Window: "Start Page", App: Firefox.'), plain(plainRead));
  });

  test(`gwin1 several matches refuse with their titles and select nothing, realClient=${realClient}`, { skip, timeout: 60000 }, async t => {
    const window = recorded.safari;
    const twin = other(window, `Private — ${asked.safari}`);
    const f = await fixture(t, 'safari', { realClient, windows: [twin, window] });
    const missed = await f.js(acquire('Safari', asked.safari));
    assert.equal(missed.isError, true, plain(missed));
    assert.ok(plain(missed).includes(`Title ending found 2 windows: ${JSON.stringify([twin.title, window.title])}`), plain(missed));
    assert.deepEqual(f.reads(), []);
    const plainRead = await f.js('let app = await cua.getApp("Safari");');
    assert.doesNotMatch(plain(plainRead), /Bound to selected window/);
  });

  test(`gwin1 an ending under 12 code points selects nothing, realClient=${realClient}`, { skip, timeout: 60000 }, async t => {
    // Firefox's window after its page loaded (trace id 13). "Demo Shop" is a 9-character ending after whitespace.
    const window = { ...recorded.firefox, title: 'Tidewell Demo Shop' };
    const f = await fixture(t, 'firefox', { realClient, windows: [other(window, 'Start Page'), window] });
    const missed = await f.js(acquire('Firefox', 'Demo Shop'));
    assert.equal(missed.isError, true, plain(missed));
    assert.match(plain(missed), /found 0\. Firefox has 2 windows now: "Start Page", "Tidewell Demo Shop"/);
    assert.deepEqual(f.reads(), []);
    const exact = await f.js(acquire('Firefox', 'Tidewell Demo Shop'));
    assert.equal(exact.isError, false, plain(exact));
    assert.ok(plain(exact).includes('Selected "Tidewell Demo Shop" by title.'));
  });
}

test('gwin1 a computed title reaches the same native matcher at the call', { skip, timeout: 60000 }, async t => {
  const f = await fixture(t, 'safari');
  const result = await f.js('let name = "Sleight Gate ccd50d0b-8808-41e7-a677-e8662728789a";\nlet app = await cua.getApp("Safari", { window: name });');
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.selections(), 1);
  assert.deepEqual(f.reads(), [recorded.safari.windowId]);
});

test('gwin1 the benchmark window gate refuses another window before the helper selects it', { skip, timeout: 60000 }, async t => {
  const gate = { apps: ['Safari'], title: 'Sleight Gate ccd50d0b-8808-41e7-a677-e8662728789a', pid: recorded.safari.pid };
  const windowReadGate = gatePopupReads({ FOWL_GATE_WINDOW: JSON.stringify(gate), SLEIGHT_RUNTIME: 'own' });
  const f = await fixture(t, 'safari', { windowReadGate });
  const refused = await f.js(acquire('Safari', 'Start Page in Safari'));
  assert.equal(refused.isError, true, plain(refused));
  assert.match(plain(refused), /Benchmark: select_window is allowed only for the gate's own window/);
  assert.equal(f.selections(), 0);
  const admitted = await f.js(acquire('Safari', asked.safari));
  assert.equal(admitted.isError, false, plain(admitted));
  assert.equal(f.selections(), 1);
});


test('gref2e a benchmark deadline keeps unknown delivery and asks for no replacement', { skip, timeout: 60000 }, async t => {
  // R2 Safari travel, transcript 171 and trace-67153 lines 199–204. The
  // provider is inert. Inject the archived deadline after a possible post.
  const original = recorded.safari;
  const windowReadGate = gatePopupReads({ FOWL_GATE_WINDOW: JSON.stringify({
    apps: [original.app, original.bundleId], title: asked.safari, pid: original.pid,
  }), SLEIGHT_RUNTIME: 'own' });
  const actionFault = Object.assign(Error('DEADLINE_EXCEEDED'), {
    code: 'DEADLINE_EXCEEDED', delivery: 'unknown', retry: 'read-first',
  });
  const f = await fixture(t, 'safari', { windowReadGate, realClient: true, windows: [original], actionFault });
  assert.equal((await f.js(acquire('Safari', asked.safari))).isError, false);
  const stopped = await f.js('await app.pressKey("super+r");');
  assert.equal(stopped.isError, true);
  assert.match(plain(stopped), /DEADLINE_EXCEEDED/);
  assert.match(plain(stopped), /delivery=unknown|Input may have arrived\./);
  assert.match(plain(stopped), /BENCHMARK_WINDOW_LOST/);
  assert.doesNotMatch(plain(stopped), /Restart the helper, acquire the app again/);
  assert.deepEqual(f.sent(), [['pressKey', original.windowId, 'super+r']]);
  assert.equal(f.selections(), 1);
});

for (const browser of ['safari', 'firefox']) test(`gwin1 ${browser}: an action in the acquisition's own cell goes to the selected window`, { skip, timeout: 60000 }, async t => {
  const window = recorded[browser];
  const f = await fixture(t, browser);
  const result = await f.js(acquire(window.app, asked[browser]) + '\nawait app.pressKey("super+r");');
  assert.equal(result.isError, false, plain(result));
  assert.ok(plain(result).includes(`Window: "${window.title}", App: ${window.app}.`), plain(result));
  assert.deepEqual(f.sent(), [['pressKey', window.windowId, 'super+r']]);
  assert.deepEqual(f.tools, ['js']);
});
