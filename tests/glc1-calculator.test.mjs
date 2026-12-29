import { assertCurrent } from './fixtures/legacy-read.mjs';
import { keyedRead } from './fixtures/row-addresses.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { assertMenuTree } from './fixtures/menu-tree.mjs';

const { MAC_FIRST_GUIDE } = await import('../plugins/sleight/lib/repl/client.mjs');
const { MAC_REPL_DOCS } = await import('../plugins/sleight/lib/repl/docs.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');

const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'com.apple.calculator',
  app: 'Calculator', title: 'Calculator', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 320, height: 500 } };
const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator, ID: main';
const rows = value => [
  'container ID: keypad',
  ...(value === '735' ? ['\tscroll area ID: StandardResultView', '\t\ttext Description: Last Expression, Value: 15 × 49'] : []),
  `\tscroll area ID: StandardInputView;value:${value}`,
  `\t\ttext Description: Edit field, Value: ${value}`,
  '\tbutton Description: Delete, ID: Delete',
  `\tbutton Description: ${value === '0' ? 'All Clear' : 'Clear'}, ID: ${value === '0' ? 'AllClear' : 'Clear'}`,
  ...['Seven', 'One', 'Multiply', 'Four', 'Three', 'Equals'].map(id => '\tbutton Description: ' + id + ', ID: ' + id),
];
const tree = value => header + '\n' + rows(value).map((row, i) => {
  const indent = /^\t*/.exec(row)[0]; return '\t' + indent + (i + 1) + ' ' + row.slice(indent.length);
}).join('\n');
const binding = { windowId: window.windowId, processStart: window.processStart };
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');

async function fixture(t, { initial = tree('735'), afterClick, menu, partial, missingRead, changedIdentity, readSequence, menuBounds, twoWindows, realPolicy } = {}) {
  let readId = 0, current = initial, id = 0, buffer = '';
  let live = structuredClone(window);
  const calls = [], pending = new Map();
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      const selected = twoWindows && (params?.selector === 'Other' || params?.windowId === '102') ? { ...live, windowId: '102' } : live;
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [structuredClone(selected)] };
      if (method === 'verifyWindowIdentity') return { window: structuredClone(selected) };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'getAXState') return keyedRead({ window: structuredClone(selected), text: readSequence?.[Math.min(readId, readSequence.length - 1)] ?? current, readId: ++readId, truncated: false });
      assert.equal(method, 'click');
      assert.equal(params.readId, readId, 'native input uses the current admission read');
      current = afterClick?.(current, params.args[0]) ?? current;
      if (menu) live = { ...live, ...changedIdentity, bounds: { ...live.bounds, width: 600, ...menuBounds } };
      return { window: structuredClone(live), readId, delivery: 'sent-unverified', retry: 'read-first',
        ...menu ? { semantics: 'menu-accessibility', ...missingRead ? {} : { text: current, readId: ++readId, truncated: !!partial } } : {} };
    } };
  const runtime = createOwnRuntime({ driver, compactReads: false, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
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
  if (!realPolicy) runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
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
  return { js, calls, change: value => { current = value; }, move: () => { live.bounds.x++; } };
}

test('GLA1 initial getApp, getAXState and String(state) print one full tree', { skip: replWorkerSkip }, async t => {
  const large = tree('735') + Array.from({ length: 200 }, (_, i) => `\n\t${rows('735').length + i + 1} button Menu item ${i}, ID: item-${i}`).join('');
  const f = await fixture(t, { initial: large });
  const result = await f.js('let app = await cua.getApp("Calculator"); let state = await app.getAXState(); nodeRepl.write(String(state));');
  assert.equal(result.isError, false, text(result));
  assert.equal(result.content.filter(item => item.text === large).length, 1);
  const rules = MAC_FIRST_GUIDE;
  assert.equal(result.content.filter(item => item.text === rules).length, 1);
  assert.ok(!result.content.some(item => item.text === ''));
  // gturns1: the default arm's curated reference shows once; the size bound covers everything else, as before gabl1c2.
  assert.equal(result.content.filter(item => /^## Computer Use$/m.test(item.text)).length, MAC_REPL_DOCS === null ? 0 : 1);
  assert.ok(Buffer.byteLength(JSON.stringify(result.content.filter(item => item.text !== rules && item.text !== MAC_REPL_DOCS))) <
    Buffer.byteLength(large) + 3200);
  assert.equal((await f.js('await app.click({id:"Seven"}); void 0;')).isError, false, 'one complete copy establishes delivery');
});
test('archived GLA1 first read is complete and below the paired engine result size', { skip: replWorkerSkip }, async t => {
  const captured = readFileSync(new URL('./fixtures/glc1-calculator-closed.txt', import.meta.url), 'utf8');
  assert.equal(Buffer.byteLength(captured), 16559, 'complete archived Calculator tree');
  const f = await fixture(t, { initial: captured });
  const result = await f.js('let app = await cua.getApp("Calculator"); let state = await app.getAXState(); nodeRepl.write(String(state));');
  assert.equal(result.isError, false, text(result));
  const shownBytes = assertMenuTree(result, captured);
  const bytes = Buffer.byteLength(JSON.stringify(result.content));
  assert.ok(bytes < 27875, 'paired GLA1 ChatGPT-engine first result: 27,875 compact JSON bytes');
  t.diagnostic(`firstReadContentBytes=${bytes}; treeBytes=${Buffer.byteLength(captured)}; shownBytes=${shownBytes}; copies=1`);
});
for (const hidden of [false, true]) test(`a return to an earlier tree preserves the final state, hidden middle=${hidden}`, { skip: replWorkerSkip }, async t => {
  const first = tree('7'), middle = tree('71');
  const f = await fixture(t, { readSequence: [first, middle, first] });
  const result = await f.js(`let app = await cua.getApp("Calculator"); await app.getAXState(${hidden ? '{emit:false}' : ''}); await app.getAXState(); void 0;`);
  assert.equal(result.isError, false, text(result));
  const trees = result.content.filter(item => item.text?.startsWith('Window:')).map(item => item.text);
  assert.deepEqual(trees, [first], "GPM1 shows only the final complete read of this window");
});

for (const selector of ['id', 'label']) test(`E2b permits AllClear identity drift after Seven via ${selector}`, { skip: replWorkerSkip }, async t => {
  const initial = tree('0');
  const f = await fixture(t, { initial, afterClick: () => tree('7') });
  await f.js('let app = await cua.getApp("Calculator");');
  const result = await f.js(`await app.click({${selector}:"Seven"}); await app.click({${selector}:"One"}); void 0;`);
  assert.equal(result.isError, false, text(result));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 2);
});

test('recorded AllClear then Seven then One reaches all three unchanged controls', { skip: replWorkerSkip }, async t => {
  const initial = tree('735').replace('button Description: Clear, ID: Clear', 'button Description: All Clear, ID: AllClear');
  const f = await fixture(t, { initial, afterClick: (_current, target) => tree(target.id === 'AllClear' ? '0' : '7') });
  await f.js('let app = await cua.getApp("Calculator");');
  const result = await f.js('for (const id of ["AllClear","Seven","One"]) await app.click({id}); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 3);
});

// D157 deleted the bounds stop after an external move, the partial or missing menu read stops, the STALE_READ
// re-checks of a unique ID, a payment-labelled selector or a numbered target, and the relay's session-menu block
// (Quit, Log Out, Shut Down), with the GLC1_MUTANT variants that pinned them. Payment asks stay in payment-gate.
test('a native menu complete post-read prints the mechanism', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { menu: true });
  await f.js('let app = await cua.getApp("Calculator");');
  const result = await f.js('await app.click({id:"Seven"}); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.match(text(result), /Menu pressed via AX/);
  const read = await f.js('await app.getAXState({disableDiffing:true});');
  assert.equal(read.isError, false, text(read));
});
for (const options of [{ menu: true, changedIdentity: { pid: 121 } }, { menu: true, changedIdentity: { processStart: 'other' } },
  { menu: true, changedIdentity: { windowId: '102' } }]) test('a menu receipt cannot adopt unproved geometry: ' + JSON.stringify(options), { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, options); await f.js('let app = await cua.getApp("Calculator");');
  const result = await f.js('await app.click({id:"Seven"}); void 0;');
  assert.equal(result.isError, true, text(result)); assert.match(text(result), /IDENTITY_CHANGED.*step=/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

function selection(before, after, target) {
  const state = createMacReadState(), snapshot = state.read({ window, text: before, readId: 1 });
  state.endCell([{ type: 'text', text: before }], [snapshot]);
  state.read({ window, text: after, readId: 2 });
  return () => assertCurrent(state, 'click', { ...binding, readId: 2, args: [target] }, 'cell');
}
const closedMenu = '\n12 menu bar\n\t13 Edit\n\t\t14 menu (collapsed) Secondary Actions: cancel\n\t\t\t15 menu item (disabled, selectable, collapsed) Undo, ID: undo';
test('an unrelated closed-menu enabled or label update leaves a unique control usable', () => {
  const before = tree('7') + closedMenu;
  const after = before.replace('Value: 7', 'Value: 71').replace('menu item (disabled, selectable, collapsed) Undo', 'menu item (selectable, collapsed) Undo Typing');
  assert.doesNotThrow(selection(before, after, { id: 'Seven' }));
});
test('identical trees from two distinct windows remain two observations', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { twoWindows: true });
  const result = await f.js('let a = await cua.getApp("Calculator"); let b = await cua.getApp("Other"); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.equal(result.content.filter(item => item.text === tree('735')).length, 2);
});
for (const menuBounds of [{ x: 1 }, { y: 1 }, { x: 1, width: 600 }]) test('a complete exact-identity menu post-read adopts its new bounds ' + JSON.stringify(menuBounds), { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { menu: true, menuBounds });
  await f.js('let app = await cua.getApp("Calculator");');
  const result = await f.js('await app.click({id:"Seven"}); void 0;');
  assert.equal(result.isError, false, text(result)); assert.match(text(result), /Menu pressed via AX/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

test('the relay permits a plain menu title inspection through the native guard', { skip: replWorkerSkip }, async t => {
  const initial = header + '\n1 button Other\n2 menu bar\n\t3 View\n\t\t4 menu (collapsed)\n\t\t\t5 menu item Basic';
  const f = await fixture(t, { initial, realPolicy: true });
  await f.js('let app = await cua.getApp("Calculator");');
  const result = await f.js('await app.click(3); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});
