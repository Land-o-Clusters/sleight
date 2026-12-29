import { assertCurrent } from './fixtures/legacy-read.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMacReadState, plainWebRevealPress, resolveMacPolicyTargets } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
const tree = readFileSync(new URL('./fixtures/glr1a-safari-tree.txt', import.meta.url), 'utf8');
const title = /^Window: "(.*)", App:/.exec(tree)[1];
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.Safari',
  app: 'Safari', title, identityVerified: true };
const text = value => ({ type: 'text', text: value });
const params = (readId, target) => ({ ...window, readId, args: [target] });
const observe = (state, readId, value = tree, truncated = false) => state.read({ window, readId, text: value, truncated });
const deliver = (state, snapshot) => { const batch = state.prepareDisplay([text(snapshot.text)], [snapshot]); batch.commit(); };
test('shipping-link R2 binds the recorded label to its control once', () => {
  // gint34-glide-r2/safari-haiku-shipping-link-G-r1, transcript lines 19–32.
  const shipping = readFileSync(new URL('./fixtures/gname1-shipping-link.txt', import.meta.url), 'utf8');
  const label = { label: 'Shipping rates' };
  const link = /^\t+20 link .*$/m.exec(shipping)[0];
  const child = /^\t+21 text .*$/m.exec(shipping)[0];
  const twin = shipping.replace(child, link.replace('20 link', '21 link'));
  const sibling = shipping.replace(child, child.slice(1));
  const selectable = shipping.replace(child, child.replace('(collapsed)', '(selectable)'));
  const idTwin = shipping.replace(link, link + ', ID: Shipping').replace(child, child + ', ID: Shipping');
  const named = shipping.replaceAll('Shipping rates', 'Confirm arrival');
  const button = shipping.replace(link, link.replace('20 link', '20 button'));
  const shippingWindow = { ...window, title: /^Window: "(.*)", App:/.exec(shipping)[1] };
  const check = (shown, fresh, selector, returned = false) => {
    const state = createMacReadState();
    const replay = (readId, text) => state.read({ window: shippingWindow, readId, text, truncated: false });
    deliver(state, replay(1, shown));
    const read = replay(2, fresh);
    if (returned) state.returnToCell(read, 'c');
    const request = params(2, selector);
    const action = assertCurrent(state, 'click', request, 'c');
    assert.deepEqual(action.targets, [20]);
    assert.deepEqual(request.args, [20]);
  };
  check(shipping, shipping, label);
  check(button, button, label);
  assert.deepEqual(resolveMacPolicyTargets('click', [label], shipping), [20]);
  assert.throws(() => check(twin, twin, label), { code: 'ELEMENT_NOT_FOUND' });
  assert.throws(() => check(shipping, twin, label), { code: 'ELEMENT_NOT_FOUND' });
  assert.throws(() => check(sibling, sibling, label), { code: 'ELEMENT_NOT_FOUND' });
  assert.throws(() => check(selectable, selectable, label), { code: 'ELEMENT_NOT_FOUND' });
  assert.throws(() => check(idTwin, idTwin, { id: 'Shipping' }), { code: 'ELEMENT_NOT_FOUND' });
  assert.throws(() => check(shipping, shipping, { label: 'shipping rates' }), { code: 'ELEMENT_NOT_FOUND' });
  // Handoff R3, transcript line 14, is the parent read before click(56).
  const handoff = readFileSync(new URL('./fixtures/gname1-handoff.txt', import.meta.url), 'utf8');
  const reveal = (text, truncated = false) => plainWebRevealPress({ text, truncated }, 56);
  assert.equal(reveal(handoff), true);
  assert.equal(reveal(handoff.replace('56 button Add to cart', '56 button Confirm arrival')), false);
  assert.equal(reveal(handoff.replace('56 button Add to cart', '56 secure text field Passcode')), false);
  const paymentChild = handoff.replace(/^(\t+)56 button Add to cart\n\t+57 container$/m,
    (_, depth) => `${depth}56 button Add to cart\n${depth}\t57 text Pay now`);
  assert.notEqual(paymentChild, handoff);
  assert.equal(reveal(paymentChild), false);
  assert.equal(reveal(handoff, true), false);
  assert.equal(reveal(handoff + '\n' + (Number([...handoff.matchAll(/^\t*(\d+) /gm)].at(-1)[1]) + 1) + ' sheet'), false);
});

test('shipping-link sends row 20 and the parent clears only a plain reveal', { skip: replWorkerSkip }, async t => {
  const shop = readFileSync(new URL('./fixtures/gname1-shipping-link.txt', import.meta.url), 'utf8');
  const arrival = shop.replaceAll('Shipping rates', 'Confirm arrival');
  const handoff = readFileSync(new URL('./fixtures/gname1-handoff.txt', import.meta.url), 'utf8');
  for (const [text, name, target, row] of [
    [shop, 'Shipping rates', { label: 'Shipping rates' }, 20],
    [handoff, 'Add to cart', 56, 56],
    [arrival, 'Confirm arrival', { label: 'Confirm arrival' }],
  ]) {
    await t.test(name, async t => {
      let readId = 0;
      const runtime = await parityRuntime(t, {
        nativeRequest(method, _params, window) {
          if (method === 'getAXState') return { window, text, readId: ++readId, truncated: false };
          if (method === 'click') return { window, delivery: 'sent-unverified', retry: 'read-first', settled: false, personTookOver: false };
        },
      });
      const [, title, app] = /^Window: "(.*)", App: (.*)\.$/.exec(text.split('\n')[0]);
      runtime.patch({ title, app, bundleId: app === 'Safari' ? 'com.apple.Safari' : 'org.mozilla.firefox' });
      const shown = (await runtime.call('js', { code: 'let app = await cua.getApp({ windowId: "101" });' })).result;
      assert.equal(shown?.isError, false, plain(shown));
      const clicked = (await runtime.call('js', { code: `await app.click(${JSON.stringify(target)});` })).result;
      assert.equal(clicked?.isError, row === undefined, plain(clicked));
      const inputs = runtime.calls.filter(row => row.method === 'click').map(row => row.params.args);
      assert.deepEqual(inputs, row === undefined ? [] : [[row]]);
      if (row === undefined) assert.match(plain(clicked), /PAYMENT_REQUIRED/);
    });
  }
});
const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator, ID: main';
const rows = ['container ID: keypad', '\tscroll area ID: StandardResultView', '\t\ttext Description: Last Expression, Value: 15 × 49',
  '\tscroll area ID: StandardInputView;value:735', '\t\ttext Description: Edit field, Value: 735',
  '\tbutton Description: Delete, ID: Delete', '\tbutton Description: Clear, ID: Clear',
  ...['Seven', 'One', 'Multiply', 'Four', 'Three', 'Equals'].map(id => '\tbutton Description: ' + id + ', ID: ' + id)];
const calculator = list => header + '\n' + list.map((row, i) => {
  const indent = /^\t*/.exec(row)[0]; return '\t' + indent + (i + 1) + ' ' + row.slice(indent.length);
}).join('\n');
const shownTree = calculator(rows), changedTree = calculator([...rows.slice(0, 7), rows[8], rows[7], ...rows.slice(9)]);
const all = result => result.content.map(item => item.text ?? '').join('\n');
const clicks = (f, from) => f.calls.slice(from).filter(row => row.method === 'click').map(row => row.params.args[0]);
const flagSets = [['defaults', {}], ['experiments on', { SLEIGHT_GLIDE_BIND: '1' }]];
const withFlags = async (flags, work) => {
  const saved = Object.fromEntries(Object.keys(flags).map(key => [key, process.env[key]]));
  Object.assign(process.env, flags);
  try { return await work(); }
  finally { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
};
// M1: each worker tag the cell can produce (emitsText off and on, postRead, the parent-read comment) gives
// the same answer: refused, nothing sent to number 8.
for (const [flagName, flags] of flagSets) {
  test(`GCK-C stack non-vacuity (${flagName}): an unchanged window still sends`, { skip: replWorkerSkip }, async t => {
    await withFlags(flags, async () => {
      const f = await fixture(t, { initial: shownTree });
      await f.js('let app = await cua.getApp("Calculator");');
      const from = f.calls.length, result = await f.js('await app.getAXState({ emit: false }); await app.click(8);');
      assert.equal(result.isError, false, all(result));
      assert.deepEqual(clicks(f, from), [8]);
    });
  });
}
