import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { normalizeMacAction } from '../plugins/sleight/lib/repl/arguments.mjs';
async function fixture(t, readReuse, options = {}) {
  const window = { windowId: '42', pid: 42, processStart: '1.0', bundleId: 'test.reuse', app: 'Fixture',
    title: 'Fixture', identityVerified: true, onScreen: true, bounds: { x: 0, y: 0, width: 100, height: 100 }, ...options.window };
  const text = options.text ?? 'Window: "Fixture", App: Fixture.\n0 standard window Fixture\n\t1 button (focused) OK';
  const calls = [], posts = [], reads = createMacReadState(); let readId = 0;
  const driver = { supports: method => method === options.nativeAction,
    markPersonStart() {
      if (options.legacy) return;
      calls.push({ method: 'start' });
      return { id: 1 };
    },
    ping: async () => ({ build: 'b'.repeat(64) }), async request(method, params, controls) {
    calls.push({ method, params: structuredClone(params) });
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: window.bundleId, pid: 42, processStart: '1.0' }, windows: [window] };
    if (method === 'verifyWindowIdentity') return { window: { ...window, ...options.verifiedWindow } };
    if (['getAXState', 'getAXStateAndScreenshot'].includes(method)) {
      const reused = params.reuseIfUnchanged === readId && readId > 0;
      if (!reused || options.readTruncated) readId++;
      return { window, text: options.readText ?? text, readId, reused, truncated: options.readTruncated ?? false,
        ...method === 'getAXStateAndScreenshot' ? { screenshot: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } } : {} };
    }
    if (method === 'personState') return { token: 'fresh-person', personTookOver: false, ...options.person };
    if (['click', 'pressKey', 'typeText', 'setValue'].includes(method)) {
      const folded = options.nativeAction === method && !options.legacy;
      assert.equal(params.personToken, folded ? undefined : 'fresh-person');
      assert.equal(controls.personStart?.id, folded ? 1 : undefined);
      if (options.sendError) throw options.sendError;
      if (options.resumeText) await controls.beforeInput({ window, text: options.resumeText, readId: readId + 1, truncated: false });
      posts.push(method);
      await options.onSend?.();
      if (options.result?.readId > readId) readId = options.result.readId;
      return { window, delivery: method === 'click' ? 'sent-unverified' : 'sent-verified',
        charactersDelivered: method === 'typeText' ? [...params.args[0]].length : undefined, ...options.result };
    }
    assert.fail(method);
  } };
  const safety = createMacSafety({ driver, readReuse, now: () => options.now ?? 1000, inputRegistrar: await prepareMacInputRegistrar(driver, 'b'.repeat(64)),
    lease: { acquire: () => 'lease', renew() { calls.push({ method: 'renew' }); if (options.leaseRefusal) throw Error('lease ended'); }, release() {}, close() {} },
    approve: async () => true, policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/host' }],
    permissions: { app() {}, page() { return options.pageRefusal; }, sitesLimited: () => false } });
  safety.setPolicy({ observe() {}, beforeAction: async action => {
    calls.push({ method: 'policy' }); options.beforeAction?.(action); return { args: action.args };
  },
    checkPause() { calls.push({ method: 'pause' }); }, reset() {} });
  t.after(() => safety.close());
  const first = await safety.request('getApp', { selector: window.app });
  const snapshot = reads.read(first); reads.endCell([{ type: 'text', text }], [snapshot]);
  const context = { cell: 'cell', observe: row => reads.read(row),
    beforeRequest: (method, params) => assertCurrent(reads, method, params, 'cell'), fullTree: params => reads.fullTree(params) };
  return { safety, calls, posts, first, reads, context, driver, window, options, params: () => ({ windowId: '42', processStart: '1.0', readId, args: [1] }) };
}

test('native action carries its own person watch without polling or trusting a supplied token', async t => {
  const h = await fixture(t, true, { nativeAction: 'click' });
  h.calls.length = 0;
  await assert.rejects(h.safety.request('click', { ...h.params(), personToken: 'forged' }, h.context),
    { code: 'INVALID_PARAMS' });
  await h.safety.request('click', h.params(), h.context);
  assert.deepEqual(h.calls.map(row => row.method).filter(method => method !== 'pause'), ['start', 'policy', 'click']);
  assert.deepEqual(h.posts, ['click']);
});

test('a helper without the onset control keeps the pre-policy person poll', async t => {
  const h = await fixture(t, true, { nativeAction: 'click', legacy: true });
  h.calls.length = 0;
  await h.safety.request('click', h.params(), h.context);
  assert.deepEqual(h.calls.map(row => row.method).filter(method => method !== 'pause'), ['personState', 'policy', 'click']);
});

for (const enabled of [false, true]) test(`input reuse=${enabled} checks person, policy and Stop without another walk`, async t => {
  const h = await fixture(t, enabled); h.calls.length = 0;
  await h.safety.request('click', h.params(), h.context);
  assert.deepEqual(h.calls.map(row => row.method).filter(method => method !== 'pause'), ['personState', 'policy', 'click']);
  assert.ok(h.calls.some(row => row.method === 'pause'));
  await assert.rejects(h.safety.request('getAXState', { windowId: '42', processStart: '1.0', reuseIfUnchanged: 1 }), { code: 'INVALID_PARAMS' });
});

test('endTurn clears the parent reuse candidate and old delivered numbers', async t => {
  const h = await fixture(t, true); h.safety.endTurn(); h.reads.endTurn();
  await assert.rejects(h.safety.request('click', h.params(), h.context), { code: 'APP_NOT_ACQUIRED' });
  const next = await h.safety.request('getApp', { selector: 'Fixture' });
  assert.equal(h.calls.filter(row => row.method === 'getAXState').at(-1).params.reuseIfUnchanged, 0);
  assert.ok(next.readId > h.first.readId);
});

test('an immediate same-cell read after acquisition asks native to reuse its exact observation once', async t => {
  const options = { now: 1000 };
  const h = await fixture(t, true, options);
  const binding = { windowId: h.window.windowId, processStart: h.window.processStart };
  const acquired = await h.safety.request('getApp', { selector: 'Fixture' }, h.context);
  const read = await h.safety.request('getAXState', binding, h.context);
  assert.equal(read.readId, acquired.readId);
  assert.equal(read.reused, true);
  assert.equal((await h.safety.request('getAXState', binding, h.context)).reused, false);

  await h.safety.request('getApp', { selector: 'Fixture' }, h.context);
  options.now += 300;
  assert.equal((await h.safety.request('getAXState', binding, h.context)).reused, false);
});

test('combined capture walks and clears the earlier standalone AX reuse candidate', async t => {
  const h = await fixture(t, true);
  const combined = await h.safety.request('getAXStateAndScreenshot', { windowId: '42', processStart: '1.0' });
  assert.equal(h.calls.find(row => row.method === 'getAXStateAndScreenshot').params.reuseIfUnchanged, undefined);
  const snapshot = h.reads.read(combined); h.reads.endCell([{ type: 'text', text: combined.text }], [snapshot]);
  h.calls.length = 0;
  await h.safety.request('click', h.params(), h.context);
  assert.equal(walks(h), 0);
});

const input = (h, method, args, context = h.context) => h.safety.request(method, { ...h.params(), args }, context);
const walks = h => h.calls.filter(row => row.method === 'getAXState').length;

test('typing Space within text checks a focused clipboard button before sending input', async t => {
  const text = 'Window: "Fixture", App: Fixture.\n0 standard window Fixture\n\t1 button (focused) Copy' +
    '\nThe focused UI element is 1 button (focused) Copy';
  const h = await fixture(t, true, { text });
  await input(h, 'pressKey', ['Down']);
  h.calls.length = 0;
  await assert.rejects(input(h, 'typeText', [' fixture']), { code: 'ACTION_UNSUPPORTED', clipboard: 'untouched' });
  assert.equal(walks(h), 0);
  assert.deepEqual(h.posts, ['pressKey']);
});

test('typeText rejects C0 text controls other than submit characters', () => {
  for (const value of ['\t', '\x19', '\x1b'])
    assert.throws(() => normalizeMacAction('typeText', ['a' + value + 'b']), /typeText/);
});

test('an unclassified key cannot use a quiet admission or reach the driver', async t => {
  const h = await fixture(t, true);
  await input(h, 'typeText', ['fixture query']);
  await assert.rejects(input(h, 'pressKey', ['control+UnknownKey']), { code: 'INVALID_PARAMS', delivery: 'not-sent' });
  assert.deepEqual(h.posts, ['typeText']);
});

// Protection 3 (D157, strip4): admission hands the chosen option to the payment policy, which asks on its card or
// applies the message's exemption (strip4-select-payment). A policy refusal sends nothing.
test('a closed-select option goes to the payment policy at parent admission', async t => {
  const window = { bundleId: 'com.apple.Safari', app: 'Safari', title: 'Options' };
  const text = 'Window: "Options", App: Safari.\n0 standard window Options' +
    '\n\t1 HTML content, URL: https://store.example/options\n\t\t2 pop up button (collapsed, focused) Preferences, Value: Standard';
  for (const selectOption of ['Pay now', 'Canada']) await t.test(selectOption, async t => {
    const seen = [];
    const h = await fixture(t, true, { text, window, beforeAction: action => seen.push(action.selectOption) });
    await input(h, 'click', [2], { ...h.context, verb: 'choose', selectOption });
    assert.deepEqual(seen, [selectOption]);
    assert.deepEqual(h.posts, ['click']);
    const select = h.calls.find(row => row.method === 'click').params;
    assert.equal(select.selectOption, selectOption);
    assert.equal(select.selectSequence, true);
  });
  await t.test('a refusal', async t => {
    const h = await fixture(t, true, { text, window, beforeAction: () => {
      throw Object.assign(Error('PAYMENT_REQUIRED'), { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
    } });
    await assert.rejects(input(h, 'click', [2], { ...h.context, verb: 'choose', selectOption: 'Pay now' }),
      { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
    assert.deepEqual(h.posts, []);
  });
});

test('unsupported modifier calls cannot hold keys', async t => {
  const h = await fixture(t, true); await input(h, 'typeText', ['abc']); h.calls.length = 0;
  await assert.rejects(input(h, 'modifiers', [{ keys: ['meta'], state: 'down' }]), { code: 'INVALID_PARAMS' });
  assert.equal(h.calls.length, 0, 'unsupported method reached the driver');
  await input(h, 'typeText', ['def']); assert.equal(walks(h), 0);
});
test('a refused modifier request cannot change a later plain key into a shortcut', async t => {
  const h = await fixture(t, true); h.calls.length = 0;
  await assert.rejects(input(h, 'modifiers', [{ keys: ['meta'], state: 'up' }]), { code: 'INVALID_PARAMS' });
  assert.equal(h.calls.length, 0);
  await input(h, 'pressKey', ['a']); h.calls.length = 0;
  await input(h, 'typeText', ['def']); assert.equal(walks(h), 0);
});
