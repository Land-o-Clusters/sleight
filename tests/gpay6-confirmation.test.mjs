import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPaymentMessages, enginePayment, namedAmount } from '../plugins/sleight/lib/payment-gate.mjs';
import { glide, page, assertManual, observedRelay } from './fixtures/gpay6-glide.mjs';

const labels = ['Place order', 'Buy now', 'Complete purchase', 'Submit payment'];
const baseState = { setting: 'requested', treeFormat: 'driver-escaped-url-v2', readComplete: true,
  message: namedAmount('Pay $49.00.') };

for (const label of labels) test('D84 unpriced ' + label + ' still needs the person in never mode', async t => {
  const h = await glide(t, { setting: 'never' });
  await h.begin('Pay $49.00 for the mug.');
  const unpriced = page('button ' + label, 'Mug $49.00');
  assert.equal(enginePayment('click', [2], unpriced, { ...baseState, setting: 'never' }).allowed, 'never');
  await h.read(unpriced);
  await assertManual(h, { label });
  assert.equal(h.cards.length, 0);
  assert.equal(h.actions().length, 0);
  for (const control of ['button ' + label + ' $49.00', 'button ' + label + ', Description: Total $49.00']) {
    const priced = await glide(t);
    await priced.begin('Pay $49.00 for the mug.');
    await priced.read(page(control, 'Mug $49.00'));
    await priced.click();
    assert.equal(priced.cards.length, 0);
    assert.equal(priced.actions().length, 1);
  }
});

test('D84 same price without an item on priced and unpriced controls', async t => {
  for (const turbo of [false, true]) for (const label of labels) for (const price of ['', ' $49.00']) {
    const h = await glide(t);
    await h.begin('Pay $49.00.', turbo);
    await h.read(page('button ' + label + price, '$49.00'));
    await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
    assert.equal(h.cards[0].why, 'item');
    assert.equal(h.actions().length, 0);
  }
});

const pay = (price = '$49.00', control = 'Pay now') => page('button ' + control, price);
const state = messages => ({ ...messages.guard('always'), treeFormat: 'driver-escaped-url-v2', windowKey: 'window' });
const decide = (messages, text, row = 2, extra = {}) => enginePayment('click', [row], text, { ...state(messages), ...extra });

test('D104 only the last question binds, once, across end and set', () => {
  const messages = createPaymentMessages();
  messages.set('Order.');
  const earlier = messages.asked(decide(messages, pay('$49.00', 'Pay now A')));
  const b = pay('$49.00', 'Pay now B');
  messages.asked(decide(messages, b))?.('cancel');
  earlier?.('cancel');
  messages.end();
  messages.set('Pay $49.00.');
  assert.equal(state(messages).message.afterAsk, true);
  assert.equal(decide(messages, b).allowed, 'message');
  assert.equal(enginePayment('click', [2, { dragEnd: true }], b, state(messages)).why, 'unconfirmed');
  for (const [reason, tree, row, extra] of [
    ['earlier card', pay('$49.00', 'Pay now A')],
    ['equal-looking sibling', b + '\n\t\t4 button Pay now B', 4],
    ['host', b.replace('shop.test', 'store.test')],
    ['document', b.replace('/cart', '/other')],
    ['window', b, 2, { windowKey: 'other' }],
    ['extra figure', b + '\n\t\t4 text Shipping $2.00'],
    ['untrusted site', b, 2, { treeFormat: undefined }],
  ]) assert.equal(decide(messages, tree, row, extra).why, 'unconfirmed', reason);
  messages.set('Pay $49.00.');
  assert.equal(decide(messages, b).why, 'always');
});

test('D104 a new amount matching the new page cannot change what the first card asked', () => {
  const messages = createPaymentMessages();
  messages.set('Pay $49.00.');
  const first = decide(messages, pay());
  assert.equal(first.why, 'always');
  messages.asked(first)?.('cancel');
  messages.set('Pay $79.00.');
  assert.equal(decide(messages, pay('$79.00')).why, 'unconfirmed');
  assert.equal(decide(messages, pay('$99.00')).why, 'over', 'the original stop still wins');
  assert.equal(decide(messages, pay('$79.00'), 2, { setting: 'requested' }).allowed, 'message');
});

test('D104 Glide gives the matching control its follow-up and withholds a different one without another card', async t => {
  for (const [control, price] of [['Pay now', '$49.00'], ['Pay now B', '$49.00'], ['Pay now', '$79.00']]) {
    const h = await glide(t, { setting: 'always' });
    await h.begin('Pay $49.00 for the mug.');
    await h.read(pay('Mug $49.00'));
    await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
    assert.equal(h.cards[0].why, 'always');
    h.nextCell();
    await h.begin('Pay ' + price + ' for the mug.');
    await h.read(pay('Mug ' + price, control));
    if (control === 'Pay now' && price === '$49.00') {
      await h.click();
      assert.equal(h.actions().length, 1);
    } else {
      await assertManual(h);
      assert.equal(h.actions().length, 0);
      h.nextCell();
      await h.begin('Pay ' + price + ' for the mug.');
      await h.read(pay('Mug ' + price, control));
      await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
      assert.equal(h.cards[1].why, 'always', 'the refusal gave no credit');
    }
  }
});

test('D84 a stopped purchase cannot free the request for a second spend', async t => {
  const h = await glide(t, { setting: 'never' });
  await h.begin('Pay $49.00 for the mug.');
  const first = page('button Place order', 'Mug $49.00');
  assert.equal(enginePayment('click', [2], first, baseState).payment, true);
  await h.read(first);
  await assertManual(h);
  h.nextCell();
  await h.read(page('button Place order $49.00', 'Mug $49.00'));
  await assertManual(h);
  assert.equal(h.actions().length, 0);
  assert.equal(h.cards.length, 0);
  h.nextCell();
  await h.begin('Pay $49.00 for the mug.');
  await h.read(page('button Place order $49.00', 'Mug $49.00'));
  await h.click();
  assert.equal(h.actions().length, 1);
});

test('D84 no figure, checkbox, helper and batch preflight all name the manual click', async t => {
  const h = await glide(t);
  await h.begin('Order.');
  const tree = page('checkbox Buy now, Value: 0');
  await h.read(tree);
  await assertManual(h);
  assert.throws(() => h.runtimePolicy.checkBatchPayment(2, tree), /Ask the user to click this purchase control themselves/);
  h.nextCell();
  await h.read(page('button Complete purchase'));
  await assertManual(h, undefined, h.step('click', [2]));
  assert.equal(h.actions().length, 0);
  assert.equal(h.cards.length, 0);
});

test('D84 the original card still decides an unpriced click the base stops', async t => {
  const h = await glide(t, { paymentChoice: 'once' });
  await h.begin('Order.');
  await h.read(page('button Place order', 'Mug $49.00'));
  await h.step('click', [2]);
  assert.equal(h.cards.length, 1);
  assert.equal(h.cards[0].why, 'none');
  assert.equal(h.actions().length, 1);
});

test('D104 a lost second-spend question cannot give the next identical card an extra turn of credit', async t => {
  const h = await glide(t, { setting: 'always' });
  const click = async (tree, begin = true) => {
    h.nextCell();
    if (begin) await h.begin('Pay $49.00 for the mug.');
    await h.read(tree);
    await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  };
  const order = page('button Place order', 'Mug $49.00');
  await click(page('button Place order A', 'Mug $49.00')); // A different control on the first question.
  await click(order);              // The follow-up is for a different control.
  await click(pay('Mug $49.00'), false);       // Only the base asks 'second'.
  await click(pay('Mug $49.00'));              // Only Glide asks 'always'.
  await click(pay('Mug $49.00'));              // Base asks again. The shifted card cannot release this.
  assert.deepEqual(h.cards.map(c => c.why), ['always', 'always']);
  assert.equal(h.actions().length, 0);
});

test('D84 manual refusal leaves the ledger unchanged, including the pending question', async t => {
  const h = await glide(t, { setting: 'never', createRelay: await observedRelay() });
  await h.begin('Pay $49.00 for the mug.');
  const order = page('button Place order', 'Mug $49.00');
  await h.read(order);
  const before = h.runtimePolicy.snapshot(order);
  await assertManual(h);
  assert.deepEqual(h.runtimePolicy.snapshot(order), before);
  await h.begin('Pay $49.00 for the mug.');
  assert.equal(h.runtimePolicy.snapshot(order).guard.message.afterAsk, false);
});

test('gpay5 round 12 repeated prices never shift a confirmation onto the last $99 click', async t => {
  const cards = [], answers = ['cancel', 'cancel', 'once', 'once', 'once'];
  const h = await glide(t, { setting: 'always', paymentCard: { async ask(card) {
    cards.push(card); return answers.shift();
  } } });
  const history = [];
  for (const [price, label] of [['49'], ['49', 'Place order'], [null], ['49'], ['79'], ['25'], ['99']]) {
    h.nextCell();
    const total = '$' + (price ?? '49') + '.00';
    if (price) await h.begin('Pay ' + total + ' for the mug.');
    await h.read(page('button ' + (label ?? 'Pay now ' + total), 'Mug ' + total));
    const previous = cards.length;
    try { await h.click(); history.push(cards.length === previous ? 'sent' : 'approved'); }
    catch (error) {
      assert.equal(error.code, 'PAYMENT_REQUIRED');
      history.push(cards.length === previous ? 'manual' : 'card');
    }
  }
  assert.deepEqual(history, ['card', 'manual', 'manual', 'card', 'manual', 'approved', 'manual']);
  assert.equal(h.actions().length, 1);
});

test('D104 a gated non-spend cannot clear uncertainty about shifted cards', async t => {
  async function verify(createRelay) {
    const h = await glide(t, { setting: 'always', createRelay });
    const total = '$49.00';
    const submit = enginePayment('click', [2], page('button Submit', total), baseState);
    assert.equal(submit.payment, false);
    assert.equal(submit.allowed, 'message');
    const history = [];
    for (const [label, sameRequest] of [['Place order A'], ['Place order'], ['Pay now', true],
      ['Pay now'], ['Submit'], ['Pay now'], ['Pay now']]) {
      h.nextCell();
      if (!sameRequest) await h.begin('Pay $49.00 for the mug.');
      await h.read(page('button ' + label, 'Mug ' + total));
      const previous = h.cards.length;
      try { await h.click(); history.push('sent'); }
      catch (error) {
        assert.equal(error.code, 'PAYMENT_REQUIRED');
        history.push(h.cards.length === previous ? 'manual' : 'card');
      }
    }
    assert.deepEqual(history, ['card', 'manual', 'manual', 'card', 'manual', 'card', 'manual']);
    assert.equal(h.actions().length, 0);
  }
  await verify();
  const forget = await observedRelay("if (paid?.payment || paid?.why === 'unconfirmed') request.refused = true;",
    'if (paid?.payment) request.refused = true;');
  await assert.rejects(verify(forget), /deep-equal/);
});
