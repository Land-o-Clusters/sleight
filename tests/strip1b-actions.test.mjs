import { assertCurrent } from './fixtures/legacy-read.mjs';
import { addresses } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { keyedFixture as fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator';
const tree = header + '\n\t1 button Add\n\t2 text field (settable) Name\n\t3 radio button Description: Neutral, Value: 0';
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.calculator',
  app: 'Calculator', title: 'Calculator', identityVerified: true };
const message = result => result.content.map(row => row.text).join('\n');
const ok = result => assert.ok(!result.isError, message(result));

test('a copied, withheld or older display does not gate a number or a unique label', () => {
  const state = createMacReadState();
  const read = (readId, text) => state.read({ window, readId, text, ...addresses(text), truncated: false });
  const first = read(1, tree);
  state.prepareDisplay([{ type: 'text', text: first.text }], [first], { allowDelivery: false }).commit();
  const use = target => assertCurrent(state, 'click', { ...window, readId: 1, args: [target] }, 'c').targets;
  assert.deepEqual(use(1), [1]);
  state.returnToCell(read(2, tree.replace('Add', 'Added')), 'c');
  assert.deepEqual(use({ label: 'Neutral' }), [3]);
  assert.deepEqual(use(3), [3]);
  assert.throws(() => use(88), { code: 'ELEMENT_NOT_FOUND' });
});

test('the parent sends ordinary input without per-action AX or window checks', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: tree, realPolicy: true, onRequest(method, params, ctx) {
    if (['pressKey', 'typeText', 'setValue', 'click', 'scroll', 'drag'].includes(method))
      return { window: ctx.window, delivery: 'sent-unverified', readId: ctx.readId, requiresRead: true };
  } });
  ok(await f.js('let app = await cua.getApp("Calculator");'));
  f.move();
  f.calls.length = 0;
  ok(await f.js('await app.click(1); await app.pressKey("super+l"); await app.typeText("hello"); await app.fillBatch([[2,"value"],[3]]); await app.scroll(1,"down",1); await app.drag(1,2);'));
  const methods = f.calls.map(row => row.method).filter(name => name !== 'personState');
  assert.deepEqual(methods.slice(0, 7), ['click', 'pressKey', 'typeText', 'setValue', 'click', 'scroll', 'drag'], JSON.stringify(methods));
  assert.ok(!f.calls.some(row => row.params?.noSheet || row.params?.keyboardReadId || row.params?.checkFieldReceiver));
});

test('a busy person pauses the send until quiet, and a different process cannot take the next action', { skip: replWorkerSkip }, async t => {
  let checks = 0, changed = false;
  const f = await fixture(t, { initial: tree, realPolicy: true, onRequest(method, params, ctx) {
    if (method === 'personState') return { token: 'fixture', targetActive: ++checks === 1,
      personTookOver: false, window: changed ? { ...ctx.window, pid: ctx.window.pid + 1 } : ctx.window };
    if (method === 'click') assert.ok(checks >= 2);
  } });
  ok(await f.js('let app = await cua.getApp("Calculator");'));
  ok(await f.js('await app.click(1);'));
  changed = true;
  assert.match(message(await f.js('await app.click(1);')), /IDENTITY_CHANGED/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

test('open and menu input reach the relay without a focus or modal check', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: tree + '\n\t4 menu item Arrange', realPolicy: true, onRequest(method, params, ctx) {
    if (['pressKey', 'typeText', 'click'].includes(method))
      return { window: ctx.window, delivery: 'sent-unverified', readId: ctx.readId };
  } });
  ok(await f.js('let app = await cua.getApp("Calculator");'));
  f.calls.length = 0;
  ok(await f.js('await app.open("https://example.test/", {timeoutMs:0}); await app.click(4);'));
  assert.deepEqual(f.calls.filter(row => !['getAXState', 'personState'].includes(row.method))
    .map(row => [row.method, ...row.params.args]), [['pressKey', 'super+l'], ['typeText', 'https://example.test/'],
      ['pressKey', 'Return'], ['click', 4]]);
});

test('secure and clipboard input still stop before the driver', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: tree.replace('text field (settable) Name', 'secure text field (focused) Password'), realPolicy: true });
  ok(await f.js('let app = await cua.getApp("Calculator");'));
  assert.match(message(await f.js('await app.typeText("abc");')), /SECURE/);
  assert.match(message(await f.js('await app.pressKey("super+c");')), /ACTION_UNSUPPORTED: No qualified direct text operation/);
  assert.ok(!f.calls.some(row => ['typeText', 'pressKey'].includes(row.method)));
});

test('open, fill and choose send each step once and report the destination separately', async () => {
  const calls = [];
  const verbs = createIntentVerbs({ scope: (_, args, fn) => fn(), write() {}, rearm() {},
    act: async (...args) => { calls.push(args); return { delivery: 'sent-unverified' }; },
    resolve: async (_, row) => ({ row }), read: async () => ({ text: tree + '\n\t4 menu item Coast' }) });
  await verbs.open('https://example.test/', { timeoutMs: 0 });
  await verbs.fill(2, 'value');
  await verbs.choose(1, 'Coast');
  assert.deepEqual(calls, [['pressKey', 'super+l'], ['typeText', 'https://example.test/'], ['pressKey', 'Return'],
    ['setValue', 2, 'value'], ['click', 1], ['click', 4]]);
});
