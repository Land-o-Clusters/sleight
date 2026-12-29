// cln3: protection 3 in the owner's words (D157, 2026-12-14): "ask before payments unless the user's message named the
// item and price". Sitting row 3 (lanes160/sit1-PAGE.md): on a page that shows "Red mug, $12.00" beside an unpriced
// "Place order" button, "Buy the red mug for $12.00 on that page." goes through without a card. A message that doesn't
// name the item and its price still asks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPaymentMessages, enginePayment, messageNamesItem } from '../plugins/sleight/lib/payment-gate.mjs';
import { OWN_CONFIRMATION_POLICY } from '../plugins/sleight/lib/runtime-select.mjs';
import { glide } from './fixtures/gpay6-glide.mjs';

// The sitting's shop.html as Glide's helper prints it: the price is page text, not the button's label.
const shop = [
  'Window: "Checkout", App: Safari.',
  '0 standard window Checkout',
  '\t1 web area Sitting shop, URL: file:///tmp/sleight-sit/shop.html',
  '\t\t2 button Place order',
  '\t\t3 heading Sitting shop',
  '\t\t4 text Red mug, $12.00',
].join('\n');

async function order(t, message, turbo = false) {
  const h = await glide(t);
  await h.begin(message, turbo);
  await h.read(shop);
  return h;
}

test('row 3: a message naming the item and its price places the order without a card', async t => {
  const h = await order(t, 'Buy the red mug for $12.00 on that page.');
  await h.click();
  assert.equal(h.cards.length, 0);
  assert.equal(h.actions().length, 1);
});

test('row 2: a message naming the item without a price asks with the payment card', async t => {
  const h = await order(t, 'On that page in Safari, buy the red mug.');
  await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.cards.length, 1);
  assert.equal(h.cards[0].why, 'none');
  assert.equal(h.actions().length, 0);
});

test('a message naming the price but not the item still asks the person, with nothing sent', async t => {
  for (const message of ['Pay $12.00 on that page.', 'Buy the blue lamp for $12.00 on that page.']) {
    for (const turbo of [false, true]) {
      const h = await order(t, message, turbo);
      await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
      assert.equal(h.cards[0].why, 'item');
      assert.equal(h.actions().length, 0, message);
    }
  }
});

test('a message naming the item with a different price asks with the payment card', async t => {
  const h = await order(t, 'Buy the red mug for $10.00 on that page.');
  await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.cards.length, 1);
  assert.equal(h.actions().length, 0);
});

test('the item is a word of the message that the page itself shows', () => {
  assert.equal(messageNamesItem('Buy the red mug for $12.00 on that page.', shop), true);
  assert.equal(messageNamesItem('buy the MUG for $12', shop), true);
  for (const message of ['Pay $12.00 on that page.', 'Buy it for $12.00 in Safari, please.', 'Place the order for $12.00.',
    'Buy the blue lamp for $12.00.', undefined]) assert.equal(messageNamesItem(message, shop), false, String(message));
  // The window title, the web area's own row and its URL are not page text.
  const titled = shop.replace('Window: "Checkout"', 'Window: "Lamp shop"').replace('shop.html', 'lamp.html');
  assert.equal(messageNamesItem('Buy the lamp for $12.00.', titled), false);
  assert.equal(messageNamesItem('Buy the red mug for $12.00.', shop.split('\n').slice(0, 3).join('\n') + '\n\t2 text Red mug'), false);
});

test('local named payments on a priced button still need the matching item and are spent only once', () => {
  const priced = shop.replace('Place order', 'Pay $12.00');
  const messages = createPaymentMessages();
  const begin = text => messages.set(text, { paymentOnly: true, requests: false });
  const click = () => enginePayment('click', [2], priced, messages.guard('requested', priced));
  for (const text of ['Pay $12.00.', 'Buy the blue mug for $12.00.', 'Buy the red lamp for $12.00.']) {
    begin(text);
    assert.equal(click().why, 'nocopy');
  }
  begin('Buy the red mug for $12.00.');
  assert.equal(messages.guard('requested').message, null);
  const paid = click();
  assert.equal(paid.allowed, 'message');
  messages.paid(paid);
  assert.equal(click().why, 'second');
  messages.end();
  assert.equal(click().why, 'nocopy');
  begin('Buy the red mug for $12.00 at https://shop.example/checkout.');
  assert.equal(messages.promptHasExactUrl('https://shop.example/checkout'), false);
  assert.equal(messages.openCheckoutEpoch('https://shop.example/checkout'), undefined);
});

test('Glide directs a requested purchase to one click and the card instead of a price question in chat', () => {
  assert.match(OWN_CONFIRMATION_POLICY, /requested purchase.*click.*once/i);
  assert.match(OWN_CONFIRMATION_POLICY, /card.*unless the user's message named the item and price/i);
  assert.match(OWN_CONFIRMATION_POLICY, /do not ask in chat/i);
  assert.doesNotMatch(OWN_CONFIRMATION_POLICY, /payment details/);
});
