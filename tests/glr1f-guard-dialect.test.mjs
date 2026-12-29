import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { guardedCode, windowFromText, elementLines } from '../plugins/sleight/lib/document-scope.mjs';
import { normalizeMacAction } from '../plugins/sleight/lib/repl/arguments.mjs';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { formatMacDriverError, normalizeMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { glideArgumentError } from '../plugins/sleight/lib/native-arguments.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/glr1f-scroll.json', import.meta.url)));
// Tree copied byte-for-byte from gint11c-fresh-e5, size-guide call 18.
// Window metadata uses the recorded gl1 shape in glide-identity-steps.test.mjs.
// Values below identify an inert wire peer, never an AXWindowNumber attribute.
const window = { app: 'Firefox', bundleId: 'org.mozilla.firefox', pid: 24944,
  processStart: '1794009283.716096', windowId: '668622', title: windowFromText(recorded.tree).title,
  bounds: { x: 471, y: 392, width: 656, height: 422 }, identityVerified: true,
  onScreen: true, minimized: false, focusedSecureField: false, secureInput: false };
const text = result => result.content.map(item => item.text ?? '').join('\n');

function facade(t) {
  let policy;
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const relay = createRelay({ clientIn: streams[0], clientOut: streams[1], serverIn: streams[2], serverOut: streams[3],
    nativeMac: true, nativeSession: { setPolicy(value) { policy = value; } },
    ownHostPid: () => false, changeReview: false, warmRepl: false, warmEngine: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); streams.forEach(stream => stream.destroy()); });
  policy.observe({ window, text: recorded.tree });
  return (method, args, options = {}) => policy.beforeAction({ method, args, window,
    text: recorded.tree, before: recorded.tree, readId: 1, cell: Symbol(), ...options });
}

// Retain the original reference's ten inputs for the production guard checks.
const examples = [
  ['click', '4'],
  ['doubleClick', '4'],
  ['rightClick', '4'],
  ['drag', '4, [200, 140]'],
  ['scroll', '4, "down", { pixels: 400 }'],
  ['setValue', '4, "Draft"'],
  ['selectText', '4, "Draft"'],
  ['performSecondaryAction', '4, "<advertised action>"'],
  ['typeText', '"Draft"'],
  ['pressKey', '"super+s"'],
];
const compatibility = [['click', '[120, 80], { mouseButton: "right", clickCount: 1 }'], ['scroll', '4, "up", 1'],
  ['selectText', '4, "Draft", { prefix: "", suffix: "", selectionType: "text" }']];
for (const [method, source] of [...examples, ...compatibility]) test(`input facade ${method}(${source})`, async t => {
  const args = JSON.parse(JSON.stringify(runInNewContext(`[${source}]`)));
  const normalized = normalizeMacAction(method, args);
  const verdict = await facade(t)(normalized.method, normalized.args);
  assert.deepEqual(verdict.args, normalized.args);
});

for (const row of recorded.scrolls) test(`recorded scroll facade ${row.slot} call ${row.call}`, async t => {
  assert.deepEqual((await facade(t)('scroll', row.args)).args, row.args);
});

for (const value of ['café', '日本語 👋']) {
  test(`Glide Unicode typing reaches the parent facade: ${value}`, async t => {
    assert.deepEqual((await facade(t)('typeText', [value])).args, [value]);
  });
  test(`Glide Unicode typing reaches the real runtime client: ${value}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { wireClient: true, realPolicy: true, initial: recorded.tree, windowPatch: window,
      onRequest(method, params, state) {
        if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
          processStart: window.processStart }, windows: [state.window] };
        if (method === 'typeText') return { window: state.window, readId: state.readId,
          delivery: 'sent-verified', retry: 'read-first' };
      } });
    const acquired = await f.js('let app = await cua.getApp("Firefox");');
    assert.equal(acquired.isError, false, text(acquired));
    const result = await f.js(`await app.typeText(${JSON.stringify(value)}); void 0;`);
    assert.equal(result.isError, false, text(result));
    assert.doesNotMatch(text(result), /IDENTITY_CHANGED|guard-refused|garbles non-ASCII/);
    assert.deepEqual(f.calls.filter(call => call.method === 'typeText').map(call => call.params.args), [[value]]);
  });
}

// The real relay, restricted worker, safety layer, and driver client run here.
// Only the native wire peer is inert. All 21 refused requests keep their arguments.
for (const row of recorded.scrolls) test(`recorded scroll through real client ${row.slot} call ${row.call}`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { wireClient: true, realPolicy: true, initial: recorded.tree, windowPatch: window,
    onRequest(method, params, state) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [state.window] };
      if (method === 'scroll') return { window: state.window, readId: state.readId,
        delivery: 'sent-verified', retry: 'read-first' };
    } });
  const acquired = await f.js('let app = await cua.getApp("Firefox");');
  assert.equal(acquired.isError, false, text(acquired).slice(-2000));
  const result = await f.js(`await app.scroll(...${JSON.stringify(row.args)}); void 0;`);
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.calls.filter(call => call.method === 'scroll').map(call => call.params.args), [row.args]);
});

const forms = [
  ...[...examples, ...compatibility].map(([method, source]) => [method, JSON.parse(JSON.stringify(runInNewContext(`[${source}]`)))]),
  ['scroll', [[450, 420], 'down', { pixels: 6000 }]],
  ['scroll', [[450, 420], 'up', 1]],
  ['drag', [[200, 140], 4]], ['drag', [4, 5]], ['drag', [[120, 80], [200, 140]]],
];
for (const [method, args] of forms.filter(([method, args]) => method === 'drag' || method === 'scroll'))
test(`${method} ${JSON.stringify(args)} reaches the real client unchanged`, { skip: replWorkerSkip }, async t => {
  // Coordinate drag sources retain the web-consent refusal. Use the recorded
  // native Calculator tree for the documented non-web coordinate forms.
  const coordinateSource = method === 'drag' && Array.isArray(args[0]);
  const live = coordinateSource ? { ...window, app: 'Calculator', bundleId: 'com.apple.calculator', title: 'Calculator' } : window;
  const initial = coordinateSource ? readFileSync(new URL('./fixtures/glc1-calculator-closed.txt', import.meta.url), 'utf8') : recorded.tree;
  const f = await fixture(t, { wireClient: true, realPolicy: true, initial, windowPatch: live,
    onRequest(operation, params, state) {
      if (operation === 'resolveApp') return { app: { id: live.bundleId, name: live.app, pid: live.pid,
        processStart: live.processStart }, windows: [state.window] };
      if (DRIVER_ACTION_METHODS.includes(operation)) return { window: state.window, readId: state.readId,
        delivery: 'sent-verified', retry: 'read-first' };
    } });
  const acquired = await f.js(`let app = await cua.getApp(${JSON.stringify(live.app)});`);
  assert.equal(acquired.isError, false, text(acquired).slice(-2000));
  const result = await f.js(`await app.${method}(...${JSON.stringify(args)}); void 0;`);
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.calls.filter(call => call.method === method).map(call => call.params.args), [args]);
});

for (const [method, args] of forms)
for (const [field, value] of [['pid', 24945], ['processStart', '1794009284.716096']])
  test(`${method} ${JSON.stringify(args)} refuses changed ${field} through real client`, { skip: replWorkerSkip }, async t => {
  let changed = false;
  const f = await fixture(t, { wireClient: true, realPolicy: true, initial: recorded.tree, windowPatch: window,
    onRequest(operation, params, state) {
      if (operation === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [state.window] };
      if (operation === 'personState' && changed) return { token: 'fixture', personTookOver: false, window: { ...state.window, [field]: value } };
    } });
  const acquired = await f.js('let app = await cua.getApp("Firefox");');
  assert.equal(acquired.isError, false, text(acquired).slice(-2000));
  changed = true;
  const result = await f.js(`await app.${method}(...${JSON.stringify(args)}); void 0;`);
  assert.equal(result.isError, true, text(result));
  assert.match(text(result), field === 'pid' ? /IDENTITY_CHANGED[^\n]*step=pid\b/ : /IDENTITY_CHANGED[^\n]*step=process-start\b/);
  assert.equal(f.calls.filter(call => DRIVER_ACTION_METHODS.includes(call.method)).length, 0);
});

for (const args of [[29, 'down', { pixels: 700 }], [4, [200, 140]], [[200, 140], 4]]) {
  const method = args.length === 3 ? 'scroll' : 'drag';
  test(`the engine guard keeps refusing Glide-only ${method} ${JSON.stringify(args)}`, async () => {
    const raw = { getAXState: async () => recorded.tree, [method]: async () => assert.fail('engine input') };
    await assert.rejects(runInNewContext(`(async () => { ${guardedCode(`await app.${method}(...args);`,
      windowFromText(recorded.tree), undefined, undefined, { seenLines: Object.fromEntries(elementLines(recorded.tree)) })} })()`,
    { app: raw, args, cua: { getApp: async () => raw }, nodeRepl: { write() {} } }), /invalid native arguments/);
  });
}

test('a guard argument error names its step and signature without becoming an identity error', async t => {
  await assert.rejects(facade(t)('drag', [4, 4]), error => {
    const normalized = normalizeMacDriverError(error, { method: 'drag', action: true });
    assert.equal(normalized.code, 'INVALID_PARAMS');
    assert.equal(normalized.delivery, 'not-sent');
    assert.equal(normalized.retry, 'safe');
    const rendered = formatMacDriverError(error, { method: 'drag', action: true });
    assert.match(rendered, /INVALID_PARAMS on drag, field args:/);
    assert.match(rendered, /Glide App\.drag\(from: target, to: target, options\?: \{reorder:true\}\); nothing was sent/);
    assert.match(rendered, /step=guard-arguments;/);
    assert.doesNotMatch(rendered, /IDENTITY_CHANGED|select_window/);
    return true;
  });
});

test('provider text cannot impersonate a parent guard argument detail', () => {
  const rendered = formatMacDriverError({ code: 'INVALID_PARAMS', message: 'PRIVATE argument',
    guardArgument: true, delivery: 'not-sent', retry: 'safe' }, { method: 'drag', action: true });
  assert.doesNotMatch(rendered, /PRIVATE|guard-arguments/);
  assert.equal(glideArgumentError('scroll', [29, 'down', { pixels: 700 }]), undefined);
});
