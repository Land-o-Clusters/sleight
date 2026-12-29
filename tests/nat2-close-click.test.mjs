// nat2: a click that closes the bound window ends the call with "window closed", not WINDOW_NOT_FOUND.
//
// Recording: int3pair-20261215T171254Z round 2 (build int2 19cdea998). native-haiku-textedit-edit-G-r1 sent
// `app.click(5)` (the close button) after Cmd+S, and the read after it threw WINDOW_NOT_FOUND (trace-27108 rows 38-56):
// the call came back `status: "partial", code: "WINDOW_NOT_FOUND"` and "call failed (partial input possible)".
// native-haiku-finder-rename-G-r1 did the same with `info.click(48)` on its Get Info window while the folder window stayed
// open (trace-33651 rows 63-71). The window title never changed in either run. Window fields come from the TextEdit
// toolSurface (trace-27108 row 56). The second window stands for Finder's Info window: another window of the same app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');

const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
const recorded = { app: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 27089, processStart: '1797354782.514076',
  windowId: '756989', title: '54f4fe01-edit.txt', bounds: { x: 152, y: 73, width: 656, height: 422 },
  identityVerified: true, identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow',
  hidden: false, minimized: false, onScreen: true };
const second = { ...recorded, windowId: '756990', title: 'second-edit.txt' };
// The recorded tree after Cmd+S, with the close button at 5.
const treeText = (window, url, value) => `Window: "${window.title}", App: TextEdit.\n` +
  `0 standard window ${window.title}, ID: _NS:31, URL: ${url}, Secondary Actions: raise\n` +
  '\t1 scroll area ID: _NS:8, Secondary Actions: scroll left by a page, scroll right by a page, scroll up by a page, scroll down by a page\n' +
  `\t\t2 text entry area (focused, settable) Value: ${value.replaceAll('\n', '\\n')}, ID: First Text View\n` +
  '\t\t3 scroll bar (disabled, settable, float) Value: 0.1851851791143417, ID: _NS:24\n' +
  '\t\t4 scroll bar (disabled, settable, float) Value: 0.615384578704834, ID: _NS:27\n' +
  '\t5 close button\n' +
  '\t6 full screen button Help: this button also has an action to zoom the window, Secondary Actions: zoom the window\n' +
  '\t7 minimize button\n' +
  '\t8 menu button (disabled) Description: document actions\n' +
  `\t9 image ${window.title}\n` + `\t10 text ${window.title}`;

async function fixture(t, { closes = true, axRace } = {}) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-nat2-')));
  const path = join(root, recorded.title); writeFileSync(path, 'alpha delta gamma\n');
  const secondPath = join(root, second.title); writeFileSync(secondPath, 'second\n');
  const urls = new Map([[recorded.windowId, pathToFileURL(path).href], [second.windowId, pathToFileURL(secondPath).href]]);
  let windows = [structuredClone(recorded), structuredClone(second)], readId = 0;
  const calls = [];
  const find = id => windows.find(w => w.windowId === id);
  // As recorded: the read after the close finds no window with the bound number.
  const gone = () => axRace ? Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE', delivery: 'not-sent',
    retry: 'safe', windowBinding: { windowId: Number(recorded.windowId), bounds: Object.values(recorded.bounds), onScreen: true, axMatch: 'none', step: null } })
    : Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND', delivery: 'not-sent', retry: 'safe' });
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (method === 'getState' && axRace === 'quit') return { apps: [], windows: [], errors: [] };
    if (method === 'getState' && axRace === 'restarted') return { apps: [{ running: true, id: recorded.bundleId,
      pid: recorded.pid, processStart: 'new' }], windows: [], errors: [] };
    if (method === 'getState' && axRace) return { apps: [{ running: true, id: recorded.bundleId,
      pid: recorded.pid, processStart: recorded.processStart }], errors: axRace === 'failed' ? ['incomplete'] : [],
      windows: axRace === 'present' ? [recorded, second] : axRace === 'helpers' ? [...windows,
        { ...second, windowId: '756991', onScreen: false, identityVerified: false, title: '', bounds: { x: 0, y: 0, width: 1280, height: 33 } },
        { ...second, windowId: '756992', onScreen: false, identityVerified: false }] : windows };
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'appModals') return { modal: null, windows: windows.length };
    if (method === 'personState') return { token: 'fixture', touchEpoch: 7, personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (method === 'resolveApp') {
      const found = typeof params.selector === 'object' ? windows.filter(w => w.windowId === params.selector.windowId)
        : windows.filter(w => [w.app, w.bundleId].includes(params.selector));
      if (!found.length) throw gone();
      const w = found[0];
      return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, running: true },
        windows: found.map(window => ({ ...window, identityVerified: false })) };
    }
    if (method === 'verifyWindowIdentity') {
      const window = find(params.windowId);
      if (!window) throw gone();
      return { window };
    }
    if (method === 'getAXState') {
      const window = find(params.windowId);
      if (!window) throw gone();
      return { window, text: treeText(window, urls.get(window.windowId),
        window.windowId === recorded.windowId ? 'alpha delta gamma\n' : 'second\n'), readId: ++readId, truncated: false };
    }
    if (method === 'localTool') {
      const [script, args] = params.args;
      if (script === 'open-file-window.js' || script === 'select-window.js') {
        const window = windows.find(w => args.title ? w.title === args.title : w.title === args.path?.split('/').at(-1));
        return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title, url: urls.get(window.windowId) },
          identity: { pid: window.pid, windowNumber: Number(window.windowId), processStart: window.processStart } };
      }
    }
    if (DRIVER_ACTION_METHODS.includes(method)) {
      const window = find(params.windowId);
      if (!window || window.processStart !== params.processStart) throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED', delivery: 'not-sent', retry: 'safe' });
      if (closes && (['click', 'doubleClick'].includes(method) && params.args[0] === 5 ||
          method === 'pressKey' && params.args[0] === 'Return')) windows = windows.filter(w => w.windowId !== params.windowId);
      return { window, readId, delivery: 'sent-unverified', retry: 'read-first' };
    }
    assert.fail(method);
  };
  const build = 'b'.repeat(64);
  const wire = { request, ping: async () => ({ build }), close() {}, restart() {} };
  const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {},
    release() {}, close() {} };
  const runtime = createOwnRuntime({ driver: wire, inputRegistrar: await prepareMacInputRegistrar(wire, build), lease,
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    localTools: runtime.localServices.localTools, ask: async () => 'accept',
    inputLease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} },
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
  const call = (name, args) => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { call, js: code => call('js', { code }), path, secondPath,
    sent: () => calls.filter(([m]) => DRIVER_ACTION_METHODS.includes(m)).map(([m, p]) => [m, p.windowId, p.args?.[0]]) };
}
const handleOf = result => /Window handle: `([^`]+)`/.exec(plain(result))?.[1];

for (const [method, arg] of [['pressKey', 'Return'], ['doubleClick', 5]]) test('AX loss after sent ' + method, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { axRace: 'gone' });
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const result = await f.js(`await ${handle}.${method}(${JSON.stringify(arg)})`), out = plain(result);
  assert.deepEqual(f.sent(), [[method, recorded.windowId, arg]]);
  assert.equal(result.isError, false, out);
  assert.match(out, /window closed/i, out);
  assert.match(out, /Remaining window IDs: 756990/, out);
  assert.doesNotMatch(out, /AX_UNAVAILABLE/);
});

for (const axRace of ['gone', 'helpers', 'quit', 'restarted', 'present', 'failed']) test('post-click AX loss, inventory ' + axRace, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { axRace });
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const result = await f.js(`await ${handle}.run([{click:5}])`), out = plain(result);
  if (['gone', 'helpers', 'quit'].includes(axRace)) {
    assert.equal(result.isError, false, out);
    assert.match(out, /window closed/i, out);
    const expected = axRace === 'quit' ? 'none' : axRace === 'helpers' ? '756990, 756992' : '756990';
    assert.equal(/Remaining window IDs: (.*)/.exec(out)?.[1], expected, out);
    assert.doesNotMatch(out, /AX_UNAVAILABLE/);
  } else {
    assert.match(out, /AX_UNAVAILABLE/, out);
    assert.doesNotMatch(out, /window closed|Remaining window IDs/i);
  }
  assert.deepEqual(f.sent(), [['click', recorded.windowId, 5]]);
});

test('nat2 the recorded close-button click reports the window closed, not WINDOW_NOT_FOUND', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await fixture(t);
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  assert.ok(handle);
  // The recorded call: click(5), a one-second wait, then a read of the same handle.
  const closed = await f.js(`let app = ${handle};\nawait app.click(5);\nawait new Promise(r => setTimeout(r, 50));\n` +
    'const state = await app.getAXState();\nstate');
  assert.equal(closed.isError, false, plain(closed));
  assert.match(plain(closed), /window closed/);
  assert.doesNotMatch(plain(closed), /WINDOW_NOT_FOUND|call failed|partial|select_window/);
  assert.deepEqual(f.sent(), [['click', recorded.windowId, 5]]);
});

test('nat2 closing another window of the app by its close button leaves the first handle readable', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await fixture(t);
  const first = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const other = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.secondPath }));
  assert.ok(first && other && first !== other);
  // The recorded Finder call: close the Info window, then read the folder window. No read of the closed handle.
  const closed = await f.js(`let app = ${first}, info = ${other};\nawait info.click(5);\n` +
    'const after = await app.getAXState();\nafter');
  assert.equal(closed.isError, false, plain(closed));
  assert.doesNotMatch(plain(closed), /WINDOW_NOT_FOUND|call failed|partial/);
  assert.match(plain(closed), /window closed/);
  assert.match(plain(closed), /54f4fe01-edit\.txt/);
  assert.deepEqual(f.sent(), [['click', second.windowId, 5]]);
});

test('nat2 a read that finds the window after a click still shows the tree', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await fixture(t, { closes: false });
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const result = await f.js(`let app = ${handle};\nawait app.click(5);\nawait app.getAXState();`);
  assert.equal(result.isError, false, plain(result));
  assert.doesNotMatch(plain(result), /window closed/);
});
