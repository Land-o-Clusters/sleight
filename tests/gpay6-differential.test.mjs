import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { basePayment, createPaymentMessages, enginePayment, namedAmount } from '../plugins/sleight/lib/payment-gate.mjs';
import { productModule } from './fixtures/runtime-helper-inspection.mjs';
import { glide, page, assertManual, observedRelay } from './fixtures/gpay6-glide.mjs';

const source = readFileSync(new URL('../plugins/sleight/lib/payment-gate.mjs', import.meta.url), 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
test('gint49 decision, activation readers and ledger differ only by the two function names', () => {
  // git show 17b1570df:plugins/sleight/lib/payment-gate.mjs, lines 39-407, 429-455 and 494-EOF.
  assert.equal(sha('export ' + basePayment.toString().replace('function basePayment(', 'function enginePayment(') + '\n'),
    '1ed3ce030311f731105014d6e783d1bdd8f1cbe4fbe59e078b782d9aadbadf58');
  assert.equal(sha(source.slice(source.indexOf('export function paymentKey'), source.indexOf('// amount the gate can hold'))),
    '9e63a1fa3ec3900a6b1b7c24f90252cd4d181c3f6e3627768e1c53370d2ea560');
  assert.equal(sha('export ' + source.match(/function createPaymentLedger\([^]*?\n\}\n/)[0].replace('createPaymentLedger', 'createPaymentMessages')),
    'fe4b989d255d5b79584ffa8d9d313785bea0266a08bb54ab38f45d1f0d539438');
});

test('every recorded row and activation keeps every gint49 refusal and question', t => {
  const dir = new URL('fixtures/payment-gate/', import.meta.url);
  const trees = readdirSync(dir).filter(file => file.endsWith('.txt')).map(file => new URL(file, dir));
  for (const file of readdirSync(new URL('../', dir)).filter(file => /checkout.*\.txt$/.test(file)))
    trees.push(new URL('../' + file, dir));
  let comparisons = 0, stops = 0, grants = 0, narrowed = 0;
  for (const file of trees) {
    const tree = readFileSync(file, 'utf8');
    const actions = [...tree.matchAll(/^\t*(\d+) /gm)].map(row => ['click', [Number(row[1])]]);
    actions.push(['pressKey', ['Return']], ['pressKey', ['Space']]);
    for (const setting of ['requested', 'always', 'never']) for (const treeFormat of [undefined, 'driver-escaped-url-v2']) {
      for (const prompt of [null, 'Order.', 'Pay $49.00.', 'Pay $268.00.', 'Pay $14.00.']) {
        for (const afterAsk of setting === 'always' && prompt ? [false, true] : [false]) {
          const message = prompt && Object.freeze({ ...namedAmount(prompt), afterAsk });
          const state = Object.freeze({ setting, treeFormat, message, now: 1e6, readComplete: true, allow: null, spent: null });
          for (const [method, args] of actions) {
            const before = basePayment(method, args, tree, state);
            const after = enginePayment(method, args, tree, state);
            comparisons++;
            if (before?.why) {
              stops++;
              assert.equal(after?.allowed, undefined, file.pathname);
              const { binding, ...decision } = after;
              assert.deepEqual(decision, before, file.pathname);
            } else if (before?.allowed) {
              grants++;
              if (after?.why === 'unconfirmed') narrowed++;
              else assert.deepEqual(after, before, file.pathname);
            } else assert.equal(after, undefined);
          }
        }
      }
    }
  }
  assert.ok(comparisons > 10000 && stops > 1000 && grants > narrowed && narrowed > 0);
  t.diagnostic([trees.length, comparisons, stops, grants, narrowed].join(' / ') + ' trees, decisions, stops, grants, narrowed. Zero stops released.');
});

const tree = (control = 'Pay now', price = '$49.00') =>
  'Window: "Shop", App: Safari.\n0 standard window Shop\n\t1 web area Shop, URL: https://shop.test/cart\n\t\t2 button ' + control + '\n\t\t3 text Total ' + price;
const state = messages => ({ ...messages.guard('always'), treeFormat: 'driver-escaped-url-v2' });
const decide = (gate, messages, text) => gate('click', [2], text, state(messages));

async function mutant(from, to) {
  return productModule('payment-gate.mjs', code => {
    assert.equal(code.split(from).length, 2, from);
    return code.replace(from, to);
  });
}

test('D104 mutants remove binding, presentation, and the shifted-question refusal independently', async () => {
  const changed = (gate, make = createPaymentMessages, choice = 'cancel', next = tree('Pay now B'), skip = false) => {
    const messages = make();
    messages.set('Order.');
    if (skip) { messages.admission().refused = true; messages.set('Pay $49.00.'); }
    const card = decide(gate, messages, tree());
    assert.ok(card.why);
    messages.asked(card)(choice);
    messages.set('Pay $49.00.');
    assert.equal(decide(gate, messages, next).why, 'unconfirmed');
  };
  changed(enginePayment);
  const noMatch = await mutant('binding && binding === payment.confirmation', 'true');
  assert.throws(() => changed(noMatch.enginePayment), assert.AssertionError);
  const anyAnswer = await mutant("if (choice === 'cancel')", 'if (true)');
  const anyQuestion = await mutant('uncertain ? undefined : pending?.binding', 'pending?.binding');
  for (const [replacement, choice, skip] of [[anyAnswer, 'once', false], [anyAnswer, null, false], [anyQuestion, 'cancel', true]]) {
    changed(enginePayment, createPaymentMessages, choice, tree(), skip);
    assert.throws(() => changed(enginePayment, replacement.createPaymentMessages, choice, tree(), skip), assert.AssertionError);
  }
});

test('D84 removing any manual check or writing the base ledger breaks the Glide witness', async t => {
  async function check(createRelay) {
    // In never mode a matching amount is allowed as 'never', so D84 still
    // has to stop an unpriced purchase and withhold the later priced input.
    const h = await glide(t, { createRelay, setting: 'never' });
    await h.begin('Pay $49.00 for the mug.');
    const order = page('button Place order', 'Mug $49.00');
    await h.read(order);
    const before = h.runtimePolicy.snapshot(order);
    await assertManual(h);
    assert.deepEqual(h.runtimePolicy.snapshot(order), before);
    assert.throws(() => h.runtimePolicy.checkBatchPayment(2, page('checkbox Buy now, Value: 0')), /Ask the user to click/);
    assert.throws(() => h.runtimePolicy.checkBatchPayment(2, page('checkbox Pay now Mug $49.00, Value: 0')), /PAYMENT_REQUIRED/);
    h.nextCell();
    await h.read(page('button Pay now $49.00', 'Mug $49.00') + '\n\t\t4 checkbox Optional, Value: 0');
    await assert.rejects(h.safety.request('drag', h.params([4, 2]), h.context()), { code: 'PAYMENT_REQUIRED' });
    h.nextCell();
    await h.read(page('button Place order $49.00', 'Mug $49.00'));
    await assertManual(h);
    assert.equal(h.actions().length, 0);
    assert.equal(h.cards.length, 0);
  }
  await check(await observedRelay());
  for (const [anchor, replacement, failure] of [
    ['unpricedPurchase(method, args, text)', 'false', /Missing expected rejection/],
    ["unpricedPurchase('click', [row], text)", 'false', /Missing expected exception/],
    [' && !paymentMessages.admission().refused', '', /Missing expected exception/],
    ['paymentAtPoint?.allowed && request.refused', 'false', /Missing expected rejection/],
    ['paid?.allowed && request.refused', 'false', /Missing expected rejection/],
    ["if (paid?.payment || paid?.why === 'unconfirmed') request.refused = true;", 'paymentMessages.asked();', /deep-equal/],
  ]) {
    const changed = await observedRelay(anchor, replacement);
    await assert.rejects(check(changed), failure, anchor);
  }
});
