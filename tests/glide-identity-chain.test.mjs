import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

// The complete parent policy and worker transport run against an inert driver. D157 deleted the parent's window
// identity, title, bounds and surface (sheet and menu-bar highlight) re-checks between actions, with the GL6B_MUTANT
// variants that pinned them. The helper still binds each action to the acquired process start (last test).
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');

const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 800, height: 600 } };
const tree = 'Window: "Draft", App: Editor.\n0 standard window Draft\n' +
  Array.from({ length: 7 }, (_, i) => `\t${i + 1} button Item ${i + 1}`).join('\n');
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');

async function fixture(t, { postRead = false, resultTitle = false, externalAfterType, corroboration, onAction, onRead } = {}) {
  let live = structuredClone(window);
  if (corroboration) live.identityCorroboration = corroboration;
  let surface = '';
  let readId = 0, current = tree, id = 0, buffer = '';
  const calls = [], pending = new Map();
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [structuredClone(live)] };
      if (method === 'verifyWindowIdentity') {
        if (externalAfterType && calls.some(row => row.method === 'typeText')) Object.assign(live, externalAfterType);
        return { window: structuredClone(live) };
      }
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'getAXState') onRead?.(calls, value => { surface = value; });
      if (method === 'getAXState') return { window: structuredClone(live), text: current.replaceAll('Draft', live.title) + surface, readId: ++readId, truncated: false };
      assert.ok(['typeText', 'pressKey', 'click'].includes(method), method);
      assert.equal(params.readId, readId, 'native action uses the latest admission read');
      const receipt = structuredClone(live);
      if (method === 'typeText') live.title = 'Draft (Edited)';
      const extra = onAction?.(method, params, value => { surface = value; }) ?? {};
      return { window: postRead || resultTitle ? structuredClone(live) : receipt, delivery: 'sent-unverified', retry: 'read-first', ...extra,
        ...postRead ? { text: current.replaceAll('Draft', live.title), readId: ++readId, truncated: false } : {} };
    } };
  const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) },
  });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const js = code => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  const acquired = await js('let app = await cua.getApp("Editor");');
  assert.equal(acquired.isError, false, text(acquired));
  return { js, calls, patch: fields => Object.assign(live, fields), surface: value => { surface = value; } };
}

for (const corroboration of ['window-number', 'pid-bounds-ax-title'])
for (const options of [{ postRead: false }, { resultTitle: true }, { postRead: true }]) {
  test(`edited title then Command+s in one cell: ${corroboration}, ${JSON.stringify(options)}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { ...options, corroboration });
    const result = await f.js('await app.typeText("Sleight GL1 input smoke\\n"); await app.pressKey("Command+s"); void 0;');
    assert.equal(result.isError, false, text(result));
    assert.deepEqual(f.calls.filter(row => ['typeText', 'pressKey'].includes(row.method)).map(row => row.method), ['typeText', 'pressKey']);
  });
}

test('an explicit session read refreshes a resized window before its next key', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  f.patch({ bounds: { ...window.bounds, x: 25 } });
  const result = await f.js('await app.getAXState({ emit: false }); await app.pressKey("Command+s"); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.calls.filter(row => row.method === 'pressKey').length, 1);
});

// GKS1B. The menu bar row and the selected Edit row are the shapes Glide read in
// Safari after Command+A: gint26-run1 safari-haiku-shipping-link-G-r1 transcript,
// line 28 ("27 menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel" and
// "\t31 menu bar item (selected, collapsed) Edit, ID: _NS:1312"), renumbered after this tree.
const menuBar = '\n8 menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel';
const highlighted = (title, states = 'selected, collapsed', after = '') => menuBar + `\n\t9 menu bar item (${states}) ${title}, ID: _NS:1312` + after;
const flashOnKey = (title, ownMenuTitle = 'Edit', states, after) => (method, params, setSurface) => {
  if (method !== 'pressKey') return {};
  setSurface(highlighted(title, states, after));
  return ownMenuTitle ? { ownMenuTitle } : {};
};

test('Glide\'s own Edit highlight after Command+A does not stop text in the same cell', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { onAction: flashOnKey('Edit') });
  f.surface(menuBar);
  assert.equal((await f.js('await app.getAXState({ emit: false }); void 0;')).isError, false);
  const result = await f.js('await app.pressKey("Command+a"); await app.typeText("fixture"); await app.pressKey("Return"); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.calls.filter(row => ['typeText', 'pressKey'].includes(row.method)).map(row => row.method), ['pressKey', 'typeText', 'pressKey']);
  assert.doesNotMatch(text(result), /ownMenuTitle/);
});

// D157 keeps the process check in the helper (strip1a: process start and PID). The parent's next key still names the
// acquired process start after the app's window reports another one, so the helper can refuse it.
test('a key after an external process change still carries the acquired process start', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { postRead: true });
  assert.equal((await f.js('await app.typeText("fixture"); void 0;')).isError, false);
  f.patch({ processStart: '999.5', pid: 999 });
  await f.js('await app.pressKey("Command+s"); void 0;');
  for (const row of f.calls.filter(call => ['typeText', 'pressKey'].includes(call.method)))
    assert.equal(row.params.processStart, window.processStart, JSON.stringify(row.params));
});
