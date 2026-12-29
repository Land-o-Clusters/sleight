// A click by position on a payment page (D219): no yes fits a bare point, so no card comes up and nothing is sent. Claude is
// told to click by number, and that click is judged as always. The page is the one a bench run stood on when it clicked the
// promo field by position and lost the run to a card (Safari, 2026-12-26). The relay, payment gate, safety layer and, in the
// first test, the runtime are real. The Mac helper is in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { glide, page } from './fixtures/gpay6-glide.mjs';
import { productModule } from './fixtures/runtime-helper-inspection.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const read = name => readFileSync(new URL(`fixtures/payment-gate/${name}.txt`, import.meta.url), 'utf8').trimEnd();
const shop = read('safari-checkout-promo');
const point = [595, 636], promo = 80, payNow = 84;
const said = 'PAYMENT_REQUIRED: This click by position was not sent: the page can take a payment. Click by number, after a new read if needed. If it has no number, ask the user to click it.';
assert.match(shop, /^\t+80 text field .*Promo code/m); assert.match(shop, /^\t+84 button .*Pay now$/m);

test('the run\'s own call: no card, a way on, and the promo field by its number takes the click', { skip: replWorkerSkip, timeout: 20000 }, async t => {
  const text = shop.replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.').replace(/^0 standard window .*$/m, '0 standard window Draft');
  const sent = [];
  let cards = 0, reads = 0;
  const f = await parityRuntime(t, {
    paymentCardFactory: given => createPaymentCard({ ...given, timeoutMs: 1000, open: async () => ({
      present() { cards++; }, dismiss() {}, authenticate: () => true, close() {},
    }) }),
    async nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false, text };
      if (['click', 'typeText'].includes(method)) { sent.push([method, params.args[0]]); return { window, delivery: 'sent-unverified' }; }
    } });
  const call = async code => (await f.call('js', { code, timeout_ms: 5000 })).result;
  await call('var app = await cua.getApp("TextEdit");');
  const stopped = await call(`await app.click(${JSON.stringify(point)}); await app.typeText('WINTER15');`), reply = plain(stopped);
  assert.equal(cards, 0, 'no card');
  assert.deepEqual(sent, [], 'neither the click nor the text goes out');
  assert.equal(stopped.isError, true); assert.ok(reply.includes(said), reply);
  assert.doesNotMatch(reply, /stop-tell-user|[Tt]ell the user|\bunknown\b|Effects may have occurred/, 'Claude can go on');
  const next = await call(`await app.click(${promo});`);
  assert.equal(next.isError, false, plain(next));
  assert.deepEqual(sent, [['click', promo]]); assert.equal(cards, 0);
});

// answers a person gives at the card, always yes. Everything that goes to the helper lands in sent.
async function checkout(t, { text = shop, message = 'Finish the checkout.', ...options } = {}) {
  const asked = [], sent = [];
  const h = await glide(t, { ...options, paymentCard: { async ask(card) { asked.push(card.why); return 'once'; } },
    async request(method, params, state) {
      if (!['click', 'doubleClick', 'rightClick', 'drag'].includes(method)) return;
      sent.push([method, ...params.args]);
      return { window: state.window, delivery: 'sent-unverified' };
    } });
  const named = text.replace(/^Window:.*$/m, 'Window: "Checkout", App: Safari.').replace(/^0 standard window .*$/m, '0 standard window Checkout');
  await h.begin(message); await h.read(named);
  return Object.assign(h, { asked, sent, async next() { h.nextCell(); await h.read(named); }, step: (method, args) => h.safety.request(method, h.params(args), h.context())
    .then(() => undefined, error => { assert.equal(error.code, 'PAYMENT_REQUIRED', error.message); assert.equal(error.delivery, 'not-sent'); return error.message; }) });
}
const clicks = [['click', [point]], ['click', [point, { clickCount: 2 }]], ['click', [point, { mouseButton: 'right' }]],
  ['doubleClick', [point]]];

test('a point never pays: not at once, not after the notice, not after several tries, in any click form, named price or setting', async t => {
  for (const setting of ['requested', 'always', 'never']) for (const message of ['Finish the checkout.', 'Pay the $268.00.']) {
    const h = await checkout(t, { setting, message });
    for (let round = 0; round < 3; round++) {
      for (const [method, args] of clicks) assert.equal(await h.step(method, args), said, JSON.stringify([setting, message, method, args]));
      for (const args of [[point, [600, 640]], [payNow, point], [point, payNow]]) assert.match(await h.step('drag', args), /Drag (?:source|destination) click requires payment confirmation/);
      await assert.rejects(h.safety.request('click', h.params([point, { key: 'super' }]), h.context()), { code: 'INVALID_PARAMS' }, 'a modifier needs a number');
      if (round) await h.next();
    }
    assert.deepEqual([h.asked, h.sent], [[], []], setting + ' ' + message);
  }
});

test('the pay button by its number asks as always after the notice, and a yes there sends that one click only', async t => {
  const h = await checkout(t);
  assert.equal(await h.step('click', [point]), said);
  assert.equal(await h.step('click', [payNow]), undefined);
  assert.deepEqual([h.asked.length, h.sent], [1, [['click', payNow]]]);
  assert.equal(await h.step('click', [point]), said, 'nor does a point after the yes');
  await h.next();
  assert.equal(await h.step('click', [point]), said);
  assert.deepEqual([h.asked.length, h.sent.length], [1, 1]);
});

test('a page without a payment takes a click by position as before', async t => {
  for (const text of [page('button Read more'), page('button Buy'), page('link News', '$49.00')]) for (const [method, args] of clicks) {
    const h = await checkout(t, { text });
    assert.equal(await h.step(method, args), undefined, text); assert.deepEqual([h.asked, h.sent], [[], [[method, ...args]]]);
  }
});

test('one checkout link is still named, and two are not', async t => {
  const cart = read('gcl1-safari-cart'), one = await checkout(t, { text: cart });
  assert.equal(await one.step('click', [point]), 'PAYMENT_REQUIRED: For the checkout link, click numbered element 39.');
  const two = await checkout(t, { text: cart.replace('10 link (collapsed) Shop, URL:', '10 link (collapsed) Checkout, URL:') });
  assert.equal(await two.step('click', [point]), said);
  assert.deepEqual([one.asked, one.sent, two.asked, two.sent], [[], [], [], []]);
});

test('planted faults: without the rule the card is back, and for plain clicks only a double click is told the wrong thing', async t => {
  const rule = "if (paid?.why === 'point' && Array.isArray(args[0])) unsent(";
  const mutant = async after => (await productModule('relay.mjs', source => {
    assert.equal(source.split(rule).length, 2);
    return source.replace(rule, () => after);
  })).createRelay;
  const without = await checkout(t, { createRelay: await mutant('if (false) unsent(') });
  assert.notEqual(await without.step('click', [point]), said); assert.equal(without.asked.length, 1);
  assert.deepEqual(without.sent, [], 'even that yes pays nothing');
  const plainOnly = await checkout(t, { createRelay: await mutant(rule.replace('if (', "if (method === 'click' && ")) });
  assert.match(await plainOnly.step('doubleClick', [point]), /presses more than once/);
});
