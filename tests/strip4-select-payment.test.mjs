import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glide } from './fixtures/gpay6-glide.mjs';
import * as gate from '../plugins/sleight/lib/payment-gate.mjs';

// Protection 3 (D157): "ask before payments unless the user's message named the item and price". Choosing a closed
// select's option is judged as a click on that option, through the relay's own payment policy, so it gets the same
// card and the same exemption as any other payment. Before strip4 both the target option (mac-safety admission) and an
// option on the arrow path (driver-client's select-options checkpoint) were refused outright, with no card.
const page = [
  'Window: "Checkout", App: Safari.',
  '0 standard window Checkout',
  '\t1 web area Checkout, URL: https://shop.test/cart',
  '\t\t2 pop up button (collapsed) Payment, Value: Later',
  '\t\t3 text Red mug, $12.00',
  '\t\t4 button Place order',
].join('\n');

// A fake helper: a select's click stops at the select-options checkpoint with the options its arrows land on, as
// DriverClosedSelectKeys does, and posts only after the caller allows them. The fixture's default reply follows.
async function selectHarness(t, { labels, choice, message } = {}) {
  const posted = [], attempts = [];
  const h = await glide(t, { paymentChoice: choice, request: async (method, params, _state, controls) => {
    if (method !== 'click' || params.selectOption === undefined) return;
    attempts.push(params.selectOption);
    try { await controls.beforeInput(undefined, undefined, labels ?? [params.selectOption]); }
    catch (error) { throw Object.assign(error, { delivery: 'not-sent' }); }
    posted.push(params.selectOption);
  } });
  if (message !== undefined) await h.begin(message);
  await h.read(page);
  const choose = option => h.safety.request('click', h.params([2]), { ...h.context(), verb: 'choose', selectOption: option });
  return { ...h, posted, attempts, choose };
}

test('the option tree carries the shared message exemption', () => {
  const { closedSelectOptionTree, enginePayment, namedAmount } = gate;
  const tree = closedSelectOptionTree(2, 'Pay now', page);
  assert.match(tree, /^\t\t2 button Description: Pay now$/m);
  const state = message => ({ setting: 'requested', treeFormat: 'driver-escaped-url-v2', readComplete: true, message });
  assert.equal(enginePayment('click', [2], tree, state(namedAmount('Buy the red mug for $12.00.'))).allowed, 'message');
  assert.equal(enginePayment('click', [2], tree, state({})).why, 'none');
  assert.equal(closedSelectOptionTree(2, 'Standard shipping', page).includes('2 menu item Description: Standard shipping'), true);
  assert.equal(closedSelectOptionTree(9, 'Pay now', page), undefined, 'no pop up button at that number');
});

test('a payment option chosen as the target asks on the payment card, and Cancel sends nothing', async t => {
  const h = await selectHarness(t, { choice: 'cancel' });
  await assert.rejects(h.choose('Pay now'), { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
  assert.equal(h.cards.length, 1, 'the card was shown');
  assert.match(h.cards[0].control, /Pay now/);
  assert.deepEqual(h.posted, []);
});

test('a payment option allowed once on the card is sent', async t => {
  const h = await selectHarness(t, { choice: 'once' });
  await h.choose('Pay now');
  assert.equal(h.cards.length, 1);
  assert.deepEqual(h.posted, ['Pay now']);
});

test("a message naming the item and price chooses the payment option without a card", async t => {
  const h = await selectHarness(t, { message: 'Buy the red mug for $12.00.' });
  await h.choose('Pay now');
  assert.equal(h.cards.length, 0);
  assert.deepEqual(h.posted, ['Pay now']);
});

test('a payment option on the arrow path asks on the card, then the select is sent once', async t => {
  const h = await selectHarness(t, { choice: 'once', labels: ['Later', 'Pay now', 'Standard shipping'] });
  await h.choose('Standard shipping');
  assert.equal(h.cards.length, 1, 'one card, for the option on the path');
  assert.match(h.cards[0].control, /Pay now/);
  assert.deepEqual(h.attempts, ['Standard shipping', 'Standard shipping'], 'nothing was sent before the card');
  assert.deepEqual(h.posted, ['Standard shipping']);
});

test('Cancel on an arrow-path payment option sends nothing', async t => {
  const h = await selectHarness(t, { choice: 'cancel', labels: ['Later', 'Pay now', 'Standard shipping'] });
  await assert.rejects(h.choose('Standard shipping'), { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
  assert.equal(h.cards.length, 1);
  assert.deepEqual(h.posted, []);
});

test('the message exemption covers an arrow-path payment option too', async t => {
  const h = await selectHarness(t, { message: 'Buy the red mug for $12.00.', labels: ['Later', 'Pay now', 'Standard shipping'] });
  await h.choose('Standard shipping');
  assert.equal(h.cards.length, 0);
  assert.deepEqual(h.posted, ['Standard shipping']);
});

test('a path without a payment option goes at once, with no card', async t => {
  const h = await selectHarness(t, { labels: ['Later', 'Pink', 'Delete account', 'Standard shipping'] });
  await h.choose('Standard shipping');
  assert.equal(h.cards.length, 0);
  assert.deepEqual(h.attempts, ['Standard shipping']);
  assert.deepEqual(h.posted, ['Standard shipping']);
});
