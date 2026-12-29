// GSG1-6 (lane gwa1): on Glide the call that opened a window confirms it, and closing the last window succeeds.
//
// Recording: canary bank gint27-run1, native-haiku-textedit-edit-G-r1
// (transcript.jsonl and observations/tasks/textedit-edit/trace-70534.jsonl). Window fields (pid, processStart,
// windowId, title, bounds, identityCorroboration, windowSubrole) come from the toolSurface of trace rows id 2 and 10.
// The tree text is the full read of transcript call 4 (id 7). Calls follow the transcript: open_file, then
// `let app = __sleightOpenedApp0; selectText; typeText; getAXState`, then Cmd+S and Cmd+W, each with a read.
// The closure proof reply is the native shape this branch returns for that recording: the bound window 39530 left AX
// and the window server, and the ordered-out 1512x33 row (39540, transcript call 14) remains, so windowCount is 1.
// The document path is replaced by a private fixture file with the recorded name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// GWA1_MUTANT=base restores the base's refusal; title confirms from the window title instead of open_file's identity;
// closure accepts a proof without the closed-window flag; lease keeps the closed window's lease.
const mutations = {
  base: ['relay.mjs', 'if (nativeMac && selectedWindow && openedSelectionHolds(target, handles, bindings)) {', 'if (false) {'],
  title: ['relay.mjs', 'if (nativeMac && selectedWindow && openedSelectionHolds(target, handles, bindings)) {',
    'if (nativeMac && selectedWindow && selectedWindow.title === target.title) {'],
  closure: ['mac-safety.mjs', 'proof.closedWindow === true && proof.appQuit !== true', 'proof.appQuit !== true'],
  lease: ['mac-safety.mjs', "Promise.resolve().then(() => finishLeases([entry], () => leased('release', [entry.key]))).catch(() => {});", '/* keep lease */'],
};
let hook, applied = false;
if (process.env.GWA1_MUTANT) {
  const [file, before, after] = mutations[process.env.GWA1_MUTANT];
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/' + file, import.meta.url).href) return loaded;
    assert.ok(String(loaded.source).includes(before), 'mutation anchor'); applied = true;
    return { ...loaded, source: String(loaded.source).replace(before, after) };
  } });
}
const { createMacDriverClient } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
hook?.deregister();
if (hook) assert.equal(applied, true, 'requested mutation reached production source');

const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
const recorded = { app: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 70475, processStart: '1795383148.711286',
  windowId: '39530', title: 'd882d3f6-edit.txt', bounds: { x: 152, y: 73, width: 656, height: 422 },
  identityVerified: true, identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow',
  hidden: false, minimized: false, onScreen: true };
const second = { ...recorded, windowId: '39531', title: 'second-edit.txt' };
const treeText = (window, url, value, edited = false) => `Window: "${window.title}", App: ${window.app}.\n` +
  `0 standard window ${window.title}, ID: _NS:31${url ? `, URL: ${url}` : ''}, Secondary Actions: raise\n` +
  '\t1 scroll area ID: _NS:8, Secondary Actions: scroll left by a page, scroll right by a page, scroll up by a page, scroll down by a page\n' +
  `\t\t2 text entry area (focused, settable) Value: ${value.replaceAll('\n', '\\n')}, ID: First Text View\n` +
  '\t3 close button\n' + `\t4 menu button (disabled)${edited ? ' Edited,' : ''} Description: document actions\n` +
  `\t5 text ${window.title}`;

async function fixture(t, { realClient = false, fallbackOpen = false, hideURL = false, closure = 'closed', relayLease = true,
  first = recorded, other = second, filename = first.title, stop = false } = {}) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gwa1-')));
  const path = join(root, filename); writeFileSync(path, 'alpha beta gamma\n');
  const secondPath = join(root, other.title); writeFileSync(secondPath, 'second\n');
  const urls = new Map([[first.windowId, pathToFileURL(path).href], [other.windowId, pathToFileURL(secondPath).href]]);
  let windows = [structuredClone(first), structuredClone(other)], readId = 0, value = 'alpha beta gamma\n', edited = false;
  let blocked, capture;
  const calls = [], releases = [];
  const appLease = { acquire: () => 'fixture', renew() {}, release() {}, releaseChecked() {}, close() {} };
  const selection = window => ({ ok: true, target: { app: window.app, appId: window.bundleId, title: window.title, url: urls.get(window.windowId) },
    identity: { pid: window.pid, windowNumber: Number(window.windowId), processStart: window.processStart } });
  const find = id => windows.find(w => w.windowId === id);
  const gone = () => Object.assign(Error('IDENTITY_UNVERIFIED'), { code: 'IDENTITY_UNVERIFIED', delivery: 'not-sent', retry: 'safe' });
  // The six objects in this TextEdit window survive edits and reselection.
  const keys = realClient ? { rowKeys: [[1,2,3,4,5,6]] } : {};
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'appModals') return { modal: null, windows: windows.length };
    if (method === 'personState') return { token: 'fixture', touchEpoch: 7, personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (method === 'resolveApp') {
      const found = typeof params.selector === 'object' ? windows.filter(w => w.windowId === params.selector.windowId)
        : windows.filter(w => [w.app, w.bundleId].includes(params.selector));
      if (!found.length) throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      const w = found[0];
      return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, running: true },
        // The helper binds each listed window (policyWindows), so a live one reads as verified.
        windows: found.map(window => ({ ...window, identityVerified: true })) };
    }
    if (method === 'verifyWindowIdentity' && params.args) {
      assert.deepEqual(params.ownClose, { token: 'fixture', touchEpoch: 7 });
      const [expected] = params.args;
      if (closure === 'none') throw Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE' });
      // The open control supplies contradictory evidence to ensure the parent
      // still checks the structural verdict alongside the D32 attestation.
      return { windowId: expected.windowId, pid: expected.pid, processStart: expected.processStart, bundleId: expected.bundleId,
        match: 'native-ax+leased-pid', closedLastWindow: false, closedWindow: closure === 'closed', windowCount: 1, ownClose: true };
    }
    if (method === 'verifyWindowIdentity') {
      const window = find(params.windowId);
      if (!window) throw gone();
      return { window };
    }
    if (method === 'getScreenshot' || method === 'getAXStateAndScreenshot') {
      const window = find(params.windowId);
      capture = ++readId;
      return { window, coordinateReadId: capture, screenshot: { data: 'Zml4dHVyZQ==', mimeType: 'image/png' },
        ...method === 'getAXStateAndScreenshot' ? { readId, truncated: false, ...keys, text: treeText(window, urls.get(window.windowId), value) } : {} };
    }
    if (method === 'getAXState') {
      const window = find(params.windowId);
      if (!window) throw gone();
      return { window, ...keys, text: treeText(window, hideURL ? undefined : urls.get(window.windowId),
        window.windowId === first.windowId ? value : 'second', edited),
        readId: ++readId, truncated: false };
    }
    if (method === 'localTool') {
      const [script, args] = params.args;
      if (script === 'open-file-window.js' && fallbackOpen) return { ok: true };
      if (script === 'open-file-window.js' || script === 'select-window.js') {
        const url = args.url ?? (args.path && pathToFileURL(args.path).href);
        // DriverTools.swift matches resolved paths, then returns the window's own AXDocument URL.
        const matches = shown => {
          if (shown === url) return true;
          try { return realpathSync(fileURLToPath(shown)) === realpathSync(fileURLToPath(url)); }
          catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
        };
        const window = windows.find(w => (args.windowNumber === undefined || Number(w.windowId) === args.windowNumber) &&
          (args.title ? w.title === args.title : matches(urls.get(w.windowId))));
        if (!window) throw gone();
        return selection(window);
      }
    }
    if (DRIVER_ACTION_METHODS.includes(method)) {
      if (method === 'click' && Array.isArray(params.args[0]) && (!capture || params.coordinateReadId !== capture))
        throw Object.assign(Error('CAPTURE_GEOMETRY_CHANGED'), { code: 'CAPTURE_GEOMETRY_CHANGED', delivery: 'not-sent', retry: 'safe' });
      const window = find(params.windowId);
      if (!window || window.processStart !== params.processStart) throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED', delivery: 'not-sent', retry: 'safe' });
      if (method === 'setValue') { value = params.args[1]; edited = true; }
      if (method === 'typeText') { value = value.replace('beta', params.args[0]); edited = true; }
      if (method === 'pressKey' && params.args[0] === 'super+s') edited = false;
      if (method === 'pressKey' && params.args[0] === 'super+w') windows = windows.filter(w => w.windowId !== params.windowId);
      return { window, readId, delivery: 'sent-verified', retry: 'read-first',
        ...(method === 'pressKey' ? { keysDelivered: 1 } : {}) };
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
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'localTool', 'rendererRestore'] }
          : request(r.method, r.params)).then(result => child.stdout.write(JSON.stringify({ protocol: r.protocol,
            platform: 'darwin', nonce: r.nonce, id: r.id, ok: true, result }) + '\n'), error => child.stdout.write(JSON.stringify({
            protocol: r.protocol, platform: 'darwin', nonce: r.nonce, id: r.id, ok: false,
            error: { ...DRIVER_CODES[error.code], code: error.code, message: error.message, delivery: error.delivery, retry: error.retry } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
    },
  }) }) : { request, ping: async () => ({ build }), close() {}, restart() {}, helperGeneration: 1 };
  const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {},
    release(keys) { releases.push(keys); }, close() {} };
  const runtime = createOwnRuntime({ driver: wire, inputRegistrar: await prepareMacInputRegistrar(wire, build), lease,
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    localTools: runtime.localServices.localTools, ask: async () => 'accept',
    inputLease: relayLease ? appLease : undefined,
    permissions: { app: () => blocked, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    ...stop ? { stopEngine: () => runtime.stopEngine() } : {},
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
  const call = (name, args, meta) => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args, _meta: meta } }) + '\n');
  });
  const tools = [];
  const counted = async (name, args, meta) => { tools.push(name); return call(name, args, meta); };
  return { call: counted, js: code => counted('js', { code }), path, secondPath, calls, releases, tools,
    urls, lease, appLease, wire, session: bridge.nativeSession, block: () => { blocked = 'Fixture is blocked.'; }, capture: () => capture,
    sent: () => calls.filter(([m]) => DRIVER_ACTION_METHODS.includes(m)).map(([m, p]) => [m, p.windowId, p.args?.[0]]),
    value: () => value.trimEnd(), windows: () => windows,
    // The app relaunched after the open: same window number, a new process.
    relaunch: () => { windows = windows.map(w => ({ ...w, pid: 70999, processStart: '1795383999.000001' })); } };
}
const handleOf = result => /Window handle: `([^`]+)`/.exec(plain(result))?.[1];
const edit = handle => `let app = ${handle};\nawait app.selectText(2, "beta", { prefix: "alpha ", suffix: " gamma", selectionType: "text" });\n` +
  'await app.typeText("delta");\nawait app.getAXState({ disableDiffing: true });';

for (const realClient of [false, true]) {
  test(`gwa1 recorded textedit-edit runs from open_file to a clean close with no select_window, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const f = await fixture(t, { realClient });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    assert.equal(opened.isError, false, plain(opened));
    const handle = handleOf(opened);
    assert.ok(handle, plain(opened));
    // Base: "Input lease: handle app belongs to ...; window unconfirmed. Call select_window ...".
    const edited = await f.js(edit(handle));
    assert.equal(edited.isError, false, plain(edited));
    assert.doesNotMatch(plain(edited), /window unconfirmed|select_window/);
    assert.match(plain(edited), /alpha delta gamma/);
    const saved = await f.js('await app.pressKey("super+s");\nawait app.getAXState({ disableDiffing: true });');
    assert.equal(saved.isError, false, plain(saved));
    // Base: IDENTITY_UNVERIFIED and "call failed (partial input possible)".
    const closed = await f.js('await app.pressKey("super+w");\nawait app.getAXState({ disableDiffing: true });');
    assert.equal(closed.isError, false, plain(closed));
    assert.match(plain(closed), /window closed/);
    assert.doesNotMatch(plain(closed), /IDENTITY_UNVERIFIED|WINDOW_NOT_FOUND|call failed/);
    assert.deepEqual(f.sent(), [['selectText', recorded.windowId, 2], ['typeText', recorded.windowId, 'delta'],
      ['pressKey', recorded.windowId, 'super+s'], ['pressKey', recorded.windowId, 'super+w']]);
    assert.equal(f.value(), 'alpha delta gamma');
    assert.equal(f.tools.filter(name => name === 'select_window').length, 0);
    assert.ok(f.tools.length <= 5, `${f.tools.length} calls`);
    // The lease release after the D32 close proof went with the proof; the window lease ends at its expiry.
    // D157 strip: input goes to the approved app with no per-action window re-check, so a later key through the closed
    // window's handle reaches TextEdit (one more send) and the call then reports the window gone.
    const after = await f.js('await app.pressKey("a");');
    assert.equal(after.isError, true, plain(after));
    assert.deepEqual(f.sent().at(-1), ['pressKey', recorded.windowId, 'a']);
    assert.equal(f.sent().length, 5);
  });

  // strip1b deleted the native closed-window proof (D32), so the case that required it after Cmd+W is gone. The post-read
  // that finds the bound window gone (IDENTITY_UNVERIFIED, as recorded) reports it closed once the app's list has
  // lost it and still has another verified window (runtime-select.mjs).

  test(`gwa1 a window open_file did not confirm keeps the refusal, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    // The fallback read has the expected title and process, but no file URL.
    const f = await fixture(t, { realClient, fallbackOpen: true, hideURL: true });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    assert.equal(handleOf(opened), undefined, plain(opened));
    assert.match(plain(opened), /open unconfirmed/i);
    assert.deepEqual(f.sent(), []);
  });

  test(`gtf15 the open_file read admits immediate fill and save, realClient=${realClient}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { realClient });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = handleOf(opened);
    assert.ok(handle, plain(opened));
    const edited = await f.js(`let app = ${handle}; await app.fill(2, "alpha delta gamma"); await app.pressKey("super+s");`);
    assert.equal(edited.isError, false, plain(edited));
    assert.doesNotMatch(plain(edited), /READ_FIRST_REQUIRED|select_window/);
    assert.match(plain(edited), /fill 2 -> sent/);
    assert.deepEqual(f.sent(), [['setValue', recorded.windowId, 2], ['pressKey', recorded.windowId, 'super+s']]);
    assert.deepEqual(f.tools, ['open_file', 'js']);
    assert.equal(f.value(), 'alpha delta gamma');
  });

  test(`gtf15 opened handles require a relay lease for reads and actions, realClient=${realClient}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { realClient, relayLease: false });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = handleOf(opened);
    assert.ok(handle, plain(opened));
    const reads = f.calls.filter(([method]) => method === 'getAXState').length;
    const read = await f.js(`let app = ${handle}; await app.getAXState();`);
    const edited = await f.js(`let app = ${handle}; await app.fill(2, "alpha delta gamma");`);
    assert.match(plain(read), /Input lease:.*unavailable/i);
    assert.match(plain(edited), /Input lease:.*unavailable/i);
    assert.equal(f.calls.filter(([method]) => method === 'getAXState').length, reads);
    assert.deepEqual(f.sent(), []);
  });

  test(`gwa1 a second window keeps the refusal, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const f = await fixture(t, { realClient });
    const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
    assert.ok(handle);
    const selected = await f.call('select_window', { app: 'TextEdit', title: second.title });
    assert.notEqual(selected.isError, true, plain(selected));
    const edited = await f.js(edit(handle));
    assert.equal(edited.isError, true, plain(edited));
    assert.match(plain(edited), /window unconfirmed/);
    assert.deepEqual(f.sent(), []);
  });

  test(`gwa1 a window of another process refuses before input, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const f = await fixture(t, { realClient });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = handleOf(opened);
    assert.ok(handle, plain(opened));
    f.relaunch();
    const edited = await f.js(edit(handle));
    assert.equal(edited.isError, true, plain(edited));
    assert.match(plain(edited), /IDENTITY_CHANGED/);
    // D157: the parent no longer re-checks the window first; the action names the opened process start, and the
    // helper (this fixture's action branch) refuses the new process before any effect.
    assert.ok(f.calls.filter(([method]) => DRIVER_ACTION_METHODS.includes(method))
      .every(([, params]) => params.processStart === recorded.processStart), JSON.stringify(f.sent()));
    assert.equal(f.value(), 'alpha beta gamma');
  });
}

// select21: the denied cells from race-1017, with private paths replaced by temporary files.
// The driver supplies inert trees and images. The relay, REPL, leases and native client carry the handles.
const selectOptions = { skip: replWorkerSkip, timeout: 30000 };
async function openHandle(f, app = recorded.app, path = f.path) {
  const reply = await f.call('open_file', { app, path });
  assert.ok(handleOf(reply), plain(reply));
  return handleOf(reply);
}
async function reselect(f, window = recorded, options = {}) {
  const reply = await f.call('select_window', { app: window.app, url: f.urls.get(window.windowId), ...options });
  assert.notEqual(reply.isError, true, plain(reply));
  const selected = JSON.parse(reply.content[0].text);
  assert.equal(selected.ok, true);
  assert.equal(selected.identity.windowNumber, Number(window.windowId));
  return selected;
}
function checkFirstInput(f, start, expected) {
  const steps = f.calls.slice(start).filter(([op]) => DRIVER_ACTION_METHODS.includes(op) ||
    ['getApp', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot'].includes(op));
  assert.equal(steps[0]?.[0], expected, 'no extra app read during selection or before input');
  return steps[0][1];
}

for (const [file, windowId, pid, processStart, point, tail] of [
  // 7c5a5e02fd0c word-memo G r1 T46–50 14:53:54Z, trace-64477 R32,160,162
  ['Memo-4eec3feb', '331511', 64435, '1798383205.210035', [300, 167],
    "await app.pressKey('cmd+alt+1'); const r = await app.getAXStateAndScreenshot(); r"],
  // 491114cc56f2 word-brief G r1 T46–50 08:12:41Z, trace-81802 R31,125,127
  ['Brief-0377c276', '303799', 81774, '1798359136.42603', [737, 105],
    'nodeRepl.emitImage(await app.getScreenshot());'],
]) test(`select21 ${file} reselect keeps the opened handle and prior picture`, selectOptions, async t => {
  const first = { ...recorded, windowId, pid, processStart, app: 'Microsoft Word', bundleId: 'com.microsoft.Word',
    title: file + '  -  Compatibility Mode', bounds: { x: 217, y: 163, width: 1120, height: 720 } };
  const f = await fixture(t, { realClient: true, first, filename: file + '.docx' });
  const handle = await openHandle(f, first.app);
  const shot = await f.js(`let app = ${handle}; const shot = await app.getScreenshot(); shot`);
  assert.ok(shot.content.some(item => item.type === 'image'), plain(shot));
  const frame = f.capture(), before = f.calls.length;
  await reselect(f, first);
  const result = await f.js(`let app = ${handle}; await app.click(${JSON.stringify(point)}); ${tail}`);
  assert.equal(result.isError, false, plain(result));
  const click = checkFirstInput(f, before, 'click');
  assert.ok(Number.isSafeInteger(frame));
  assert.equal(click.coordinateReadId, frame);
  assert.equal(click.processStart, processStart);
  assert.deepEqual(f.sent()[0], ['click', windowId, point]);
  assert.equal(f.sent().length, file.startsWith('Memo') ? 2 : 1);
});

// f62639c0513b textedit-two-windows G r3 T6–29 07:11:15–27Z, trace-87882 R31,50,82,84
test('select21 switch from Target back to Source and write on the original Source handle', selectOptions, async t => {
  const first = { ...recorded, windowId: '264676', pid: 87858, processStart: '1798269071.845012', title: 'Source-d89e01e6.txt' };
  const other = { ...first, windowId: '264682', title: 'Target-d89e01e6.txt' };
  const f = await fixture(t, { first, other, realClient: true });
  const source = await openHandle(f), target = await openHandle(f, first.app, f.secondPath);
  const save = (handle, text) => f.js(`let app = ${handle}; await app.setValue(2, "${text} d89e01e6\\n");
    await app.pressKey("super+s"); const st = await app.getAXState(); st;`);
  assert.match(plain(await save(source, 'first')), /window unconfirmed/);
  assert.deepEqual(f.sent(), []);
  const saved = await save(target, 'second');
  assert.equal(saved.isError, false, plain(saved));
  const before = f.calls.length;
  await reselect(f, first);
  const result = await save(source, 'first');
  assert.equal(result.isError, false, plain(result));
  assert.equal(checkFirstInput(f, before, 'setValue').processStart, first.processStart);
  assert.deepEqual(f.sent(), [other, first].flatMap(w => [['setValue', w.windowId, 2], ['pressKey', w.windowId, 'super+s']]));
  assert.equal(f.value(), 'first d89e01e6');
});

async function denied(f, handle, pattern = /window unconfirmed/, extra = '') {
  const calls = f.calls.length;
  const result = await f.js(`let app = ${handle}; await app.setValue(2, "denied"); ${extra}`);
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), pattern);
  assert.equal(f.calls.length, calls, 'refusal must precede driver dispatch');
  assert.deepEqual(f.sent(), []);
}

// Perturb the return of the existing second check, independently of select_window's successful result.
for (const [name, change] of [
  ['missing verification', () => undefined],
  ['unverified window', w => ({ ...w, identityVerified: false })],
  ['missing process start', w => ({ ...w, processStart: undefined })],
  ['different process start', w => ({ ...w, processStart: w.processStart + '1' })],
  ['different PID', w => ({ ...w, pid: w.pid + 1 })],
  ['different number', w => ({ ...w, windowId: second.windowId })],
  ['different bundle', w => ({ ...w, bundleId: 'org.example.Other' })],
  ['different app name', w => ({ ...w, app: 'Other' })],
  ['changed title during verification', w => ({ ...w, title: 'Other' })],
  ['failed verification', () => { throw Error('Selection check failed'); }],
]) test(`select21 ok:true cannot override ${name}`, selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  const verify = f.session.selectWindow.bind(f.session);
  let checked = false;
  f.session.selectWindow = async (...args) => {
    const w = await verify(...args);
    checked = true;
    return change(w);
  };
  const result = await f.call('select_window', { app: recorded.app, url: f.urls.get(recorded.windowId) });
  assert.ok(checked);
  if (name === 'failed verification') assert.match(plain(result), /Selection check failed/);
  else assert.notEqual(result.isError, true, plain(result));
  await denied(f, handle);
});

for (const [what, change] of [
  ['another document in the same window', f => f.urls.set(recorded.windowId, pathToFileURL(f.secondPath).href)],
  ['retitled document', f => { f.windows()[0].title += ' changed'; }],
  ['same number after relaunch', f => f.relaunch()],
  ['same PID after relaunch', f => { f.windows()[0].processStart += '1'; }],
  ['previous helper', f => { f.wire.helperGeneration++; }],
]) test(`select21 matching selection cannot transfer an opening to ${what}`, selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  change(f);
  await reselect(f);
  await denied(f, handle);
});

test('select21 another number for the same document cannot confirm the old handle', selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  const replacement = f.windows()[0];
  replacement.windowId = '49630';
  f.urls.set(replacement.windowId, f.urls.get(recorded.windowId));
  await reselect(f, replacement);
  await denied(f, handle);
});

test('select21 a title alone cannot confirm a file', selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  const result = await f.call('select_window', { app: recorded.app, title: recorded.title });
  assert.notEqual(result.isError, true, plain(result));
  await denied(f, handle);
});

test('select21 inline window choice cannot confirm a previous opening', selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  const result = await f.js(`const fresh = await cua.getApp("TextEdit", {window: "${recorded.title}"});`);
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /Selected .* by title/);
  await denied(f, handle);
});

test('select21 both handles in one cell still need the same target', selectOptions, async t => {
  const f = await fixture(t), source = await openHandle(f), target = await openHandle(f, recorded.app, f.secondPath);
  await reselect(f);
  await denied(f, source, /window unconfirmed/, `await ${target}.setValue(2, "second");`);
});

for (const [name, change, reason] of [
  ['blocked app', f => f.block(), /Fixture is blocked/],
  ['lost app lease', f => { f.appLease.acquire = () => { throw Error('App lease lost'); }; }, /App lease lost/],
  ['lost window lease', f => { f.lease.acquire = () => { throw Error('Window lease lost'); }; }, /Window lease lost|LEASE_REFUSED/],
  ['helper restarted after selection', f => { f.wire.helperGeneration++; }, /window unconfirmed/],
  ['helper retired after selection', f => f.session.helperRestarted(), /window unconfirmed/],
]) test(`select21 a matching reselect still checks for ${name}`, selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  await reselect(f);
  change(f);
  await denied(f, handle, reason);
});

test('select21 reacquiring the same window does not transfer the old handle to a fresh helper', selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  f.wire.helperGeneration++;
  const result = await f.js('let fresh = await cua.getApp("TextEdit");');
  assert.equal(result.isError, false, plain(result));
  await reselect(f);
  await denied(f, handle);
});

test('select21 reselect cannot supply missing screenshot coordinates', selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  await reselect(f);
  const result = await f.js(`let app = ${handle}; await app.click([300,167]);`);
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /CAPTURE_GEOMETRY_CHANGED/);
  const click = f.calls.find(([op]) => op === 'click')?.[1];
  assert.ok(click);
  assert.equal(click.coordinateReadId, undefined);
  assert.equal(f.capture(), undefined);
});

const stopTurn = f => f.call('turn_ended', { sleight_stop: true }, { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) });

test('select21 Stop between native verification and return prevents confirmation', selectOptions, async t => {
  const f = await fixture(t, { stop: true });
  await openHandle(f);
  const verify = f.session.selectWindow.bind(f.session);
  const checked = Promise.withResolvers(), release = Promise.withResolvers();
  f.session.selectWindow = async (...args) => {
    const result = await verify(...args);
    checked.resolve();
    await release.promise;
    return result;
  };
  const pending = f.call('select_window', { app: recorded.app, url: f.urls.get(recorded.windowId) });
  await checked.promise;
  const stop = stopTurn(f);
  release.resolve();
  const result = await pending;
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /stop|closing|interrupt/i);
  assert.ok((await stop)._meta?.['sleight/stop']);
  assert.deepEqual(f.sent(), []);
});

// Mirror the review cases on the same relay and driver as the recordings.
const put = (f, handle) => f.js(`let app = ${handle}; await app.setValue(2, "updated");`);
async function wrote(f, handle) {
  const result = await put(f, handle);
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.value(), 'updated');
}

test('select21 N1 open and reselect through a directory link, with the resolved file in the window', selectOptions, async t => {
  const f = await fixture(t, { realClient: true });
  const link = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gwa1-link-'))), 'tmp');
  symlinkSync(dirname(f.path), link, 'dir');
  const path = join(link, recorded.title), url = pathToFileURL(path).href;
  const shown = pathToFileURL(realpathSync(f.path)).href;
  assert.notEqual(url, shown);
  f.urls.set(recorded.windowId, shown);
  const handle = await openHandle(f, recorded.app, path), before = f.calls.length;
  assert.equal((await reselect(f, recorded, { url })).target.url, shown);
  await wrote(f, handle);
  assert.equal(checkFirstInput(f, before, 'setValue').windowId, recorded.windowId);
  assert.deepEqual(f.sent(), [['setValue', recorded.windowId, 2]]);
});

test('select21 N2 reselecting a file opened twice confirms only the newer handle', selectOptions, async t => {
  const f = await fixture(t, { realClient: true });
  const older = await openHandle(f), newer = await openHandle(f);
  assert.notEqual(older, newer);
  const initial = await put(f, older);
  assert.deepEqual(f.sent(), initial.isError ? [] : [['setValue', recorded.windowId, 2]]);
  const before = f.sent();
  for (let i = 0; i < 2; i++) {
    await reselect(f);
    const result = await put(f, older);
    assert.equal(result.isError, true);
    assert.match(plain(result), /window unconfirmed/);
    assert.deepEqual(f.sent(), before);
  }
  await wrote(f, newer);
  assert.deepEqual(f.sent().slice(before.length), [['setValue', recorded.windowId, 2]]);
});

test('select21 N3 getApp on the same window replaces the acquisition before reselect', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
  const fresh = await f.js(`let fresh = await cua.getApp({ windowId: "${recorded.windowId}" });`);
  assert.equal(fresh.isError, false, plain(fresh));
  await reselect(f);
  await denied(f, handle);
});

test('select21 N4 title selection cannot renew a handle even if the answer names its exact file', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
  const result = await f.call('select_window', { app: recorded.app, title: recorded.title });
  assert.notEqual(result.isError, true, plain(result));
  assert.equal(JSON.parse(result.content[0].text).target.url, f.urls.get(recorded.windowId));
  await denied(f, handle);
});

test('select21 N5 three clicks and fresh pictures before reselect keep the last picture for the next click', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
  const cell = async code => {
    const result = await f.js(`let app = ${handle}; ${code}`);
    assert.equal(result.isError, false, plain(result));
    assert.ok(result.content.some(item => item.type === 'image'));
  };
  await cell('const shot = await app.getScreenshot(); shot');
  const points = [[300, 167], [737, 100], 3];
  for (const point of points)
    await cell(`await app.click(${JSON.stringify(point)}); const r = await app.getAXStateAndScreenshot(); r`);
  const frame = f.capture(), before = f.calls.length;
  await reselect(f);
  await cell("await app.click([300,167]); await app.pressKey('cmd+alt+1'); const r = await app.getAXStateAndScreenshot(); r");
  assert.equal(checkFirstInput(f, before, 'click').coordinateReadId, frame);
  assert.deepEqual(f.sent(), [...points, points[0]].map(p => ['click', recorded.windowId, p])
    .concat([['pressKey', recorded.windowId, 'cmd+alt+1']]));
});

for (const [name, backToTarget] of [['A1 reselect Source, use Target', false], ['A2 reselect Source then Target, use Source', true]])
  test(`select21 ${name}`, selectOptions, async t => {
    const f = await fixture(t, { realClient: true });
    const source = await openHandle(f), target = await openHandle(f, recorded.app, f.secondPath);
    await reselect(f);
    if (backToTarget) await reselect(f, second);
    await denied(f, backToTarget ? source : target);
  });

test('select21 A3 the same file in two windows still needs the selected number', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
  const copy = { ...recorded, windowId: '50001' };
  f.windows().push(copy);
  f.urls.set(copy.windowId, f.urls.get(recorded.windowId));
  await reselect(f, copy, { windowNumber: Number(copy.windowId) });
  await denied(f, handle);
});

for (const [name, title] of [['A4 Save As', 'copy.txt'], ['A5 recovered copy under the original title', recorded.title]])
  test(`select21 ${name} at another address cannot renew the old handle`, selectOptions, async t => {
    const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
    f.windows()[0].title = title;
    f.urls.set(recorded.windowId, 'file:///recovered/' + title);
    await reselect(f);
    await denied(f, handle);
  });

test('select21 A6 reject a second selection and input while the first selection is pending', selectOptions, async t => {
  const f = await fixture(t), source = await openHandle(f), target = await openHandle(f, recorded.app, f.secondPath);
  const verify = f.session.selectWindow.bind(f.session);
  const checked = Promise.withResolvers(), release = Promise.withResolvers();
  f.session.selectWindow = async (...args) => {
    const result = await verify(...args);
    f.session.selectWindow = verify;
    checked.resolve();
    await release.promise;
    return result;
  };
  const first = reselect(f);
  await checked.promise;
  try {
    const other = f.call('select_window', { app: second.app, url: f.urls.get(second.windowId) });
    const early = put(f, source);
    assert.match(plain(await other), /pending/);
    assert.equal((await early).isError, true);
    assert.deepEqual(f.sent(), []);
  } finally { release.resolve(); }
  await first;
  await denied(f, target);
});

test('select21 A7 Stop after reselect prevents input', selectOptions, async t => {
  const f = await fixture(t, { stop: true }), handle = await openHandle(f);
  await reselect(f);
  assert.ok((await stopTurn(f))._meta?.['sleight/stop']);
  assert.equal((await put(f, handle)).isError, true);
  assert.deepEqual(f.sent(), []);
});

test('select21 A8 the helper refuses an app relaunched after reselect before any edit', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
  await reselect(f);
  f.relaunch();
  const result = await put(f, handle);
  assert.equal(result.isError, true);
  assert.match(plain(result), /IDENTITY_CHANGED/);
  assert.deepEqual(f.sent(), [['setValue', recorded.windowId, 2]]);
  assert.equal(f.calls.find(([op]) => op === 'setValue')[1].processStart, recorded.processStart);
  assert.equal(f.value(), 'alpha beta gamma');
});

test('select21 A9 a failed later selection cannot redirect the opened handle', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f);
  await reselect(f);
  const bad = await f.call('select_window', { app: recorded.app, url: 'https://example.org/' });
  assert.equal(bad.isError, true);
  const result = await put(f, handle);
  assert.deepEqual(f.sent(), result.isError ? [] : [['setValue', recorded.windowId, 2]]);
});

test('select21 A10 first input after reselect still asks the helper to verify the opening read', selectOptions, async t => {
  const f = await fixture(t, { realClient: true }), handle = await openHandle(f), before = f.calls.length;
  await reselect(f);
  await wrote(f, handle);
  const calls = f.calls.slice(before), action = calls.findIndex(([op]) => op === 'setValue');
  assert.ok(action > 0);
  const check = calls.slice(0, action).find(([op]) => op === 'personState');
  assert.ok(Number.isSafeInteger(check?.[1].readId));
  assert.equal(check[1].readId, calls[action][1].readId);
});

test('select21 L1 input after reselect takes the app lease then the window lease', selectOptions, async t => {
  const f = await fixture(t), handle = await openHandle(f);
  await reselect(f);
  const taken = [];
  for (const [kind, lease] of [['app', f.appLease], ['window', f.lease]]) {
    const acquire = lease.acquire;
    lease.acquire = (...args) => { taken.push(kind); return acquire(...args); };
  }
  await wrote(f, handle);
  assert.deepEqual(taken.slice(0, 2), ['app', 'window']);
});
