import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import * as gate from '../plugins/sleight/lib/payment-gate.mjs';
import { paymentCardText } from '../plugins/sleight/lib/payment-card.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { fixture as glideFixture } from './fixtures/runtime-helper-inspection.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { glide as checkout, page } from './fixtures/gpay6-glide.mjs';

// Exercise the authenticated turn and real payment guards with in-memory transports.
function framer(write, replies) {
  let sequence = 0, envelope;
  const frame = async value => {
    const id = 'frame-' + ++sequence;
    write({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo: value } } });
    for (let n = 0; n < 400 && !replies.some(row => row.id === id); n++) await new Promise(resolve => setTimeout(resolve, 5));
    const reply = replies.find(row => row.id === id);
    assert.equal(reply?.result?.isError, false, JSON.stringify(reply));
    return reply.result;
  };
  return async (text, options) => {
    envelope ??= JSON.parse((await frame({ event: 'bootstrap' })).content[0].text).sleightTurbo;
    await frame({ ...envelope, event: 'begin', turn: 'turn-' + sequence, text, origin: 'composer', turbo: true, ...options });
  };
}
const read = stream => { const rows = []; let rest = '';
  stream.on('data', bytes => { rest += bytes; const lines = rest.split('\n'); rest = lines.pop(); for (const line of lines) if (line.trim()) rows.push(JSON.parse(line)); }); return rows; };
const HEAD = area => ['Window: "Checkout", App: Safari.', '0 standard window Checkout', '\t1 ' + area];
const shop = (runtime, control, ...rows) => [...HEAD(runtime === 'glide' ? 'web area Checkout, URL: https://shop.test/checkout' : 'HTML content Description: Checkout, URL: shop.test/checkout'),
  '\t\t2 ' + control, ...rows.map((row, i) => `\t\t${i + 3} ${row}`)].join('\n');

async function glide(t, message, options, item = plan, modal) {
  const h = await glideFixture(t, { window: { title: 'Checkout', app: 'Safari', bundleId: 'com.apple.Safari' }, completeReads: true,
    relayOptions: { clientHost: 'Claude Code', modHost: () => true, confirmPayments: 'requested' } });
  const begin = framer(value => h.streams[0].write(JSON.stringify(value) + '\n'), read(h.streams[1]));
  if (message !== undefined) await begin(message, options);
  const tree = modal ? [...HEAD(modal), '\t\t2 button Pay now', '\t\t3 ' + item].join('\n')
    : shop('glide', 'button Pay now', item);
  h.setText(tree);
  await h.acquire();
  return { ...h, tree, click: () => h.safety.request('click', h.params([2]), h.context()) };
}

async function engine(t, tree, message, { calls = 1, begin: options, answer = 'cancel', paymentCardHoldMs } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'amount20-')), streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, replies = read(clientOut), clicked = [], cards = [];
  const written = [], app = { getAXState: async () => tree, click: async target => { clicked.push(target); } };
  const context = vm.createContext({ cua: { getApp: async () => app }, nodeRepl: { write: value => { written.push(String(value)); } }, setTimeout, clearTimeout });
  let pending = '';
  serverIn.on('data', async bytes => {
    pending += bytes; const lines = pending.split('\n'); pending = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const row = JSON.parse(line);
      if (row.id === undefined) continue;
      if (row.params?.name !== 'js') { serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result: { content: [] } }) + '\n'); continue; }
      written.length = 0; let error;
      const code = row.params.arguments.code.replace(/\blet app\b/g, 'globalThis.app');
      try { await vm.runInContext(`(async () => { ${code}\n })()`, context, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }); } catch (caught) { error = caught; }
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result: { isError: !!error,
        content: [{ type: 'text', text: (error ? 'Error: ' + error.message + '\n' : '') + tree + '\n' + written.join('') }],
        _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.Safari' } } } } }) + '\n');
    }
  });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, inputLease: new InputLease({ directory, holder: 'amount20' }), changeReview: false, idleTurnEndMs: 0,
    clientHost: 'Claude Code', modHost: () => true, confirmPayments: 'requested', stderr: { write() {} },
    paymentCardHoldMs, paymentCard: { ask(value) { cards.push(value); return Promise.resolve(answer); }, close() {} } });
  t.after(() => { relay.dispose(); streams.forEach(stream => stream.destroy()); rmSync(directory, { recursive: true, force: true }); });
  const write = value => clientIn.write(JSON.stringify(value) + '\n');
  if (message !== undefined) await framer(write, replies)(message, options);
  const js = async (id, code) => {
    write({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'js', arguments: { code } } });
    for (let n = 0; n < 600 && !replies.some(row => row.id === id); n++) await new Promise(resolve => setTimeout(resolve, 5));
    return replies.find(row => row.id === id)?.result?.content?.map(item => item.text).join('\n') ?? 'no reply';
  };
  await js('read', 'let app = await cua.getApp("Safari");');
  const said = [];
  for (let i = 1; i <= calls; i++) {
    if (i > 1) await js('read-' + i, 'let app = await cua.getApp("com.apple.Safari");');
    said.push(await js('click-' + i, 'await app.click(2);'));
  }
  return { clicked: clicked.length, cards: cards.length, said,
    errors: replies.filter(row => row.id?.startsWith('click-')).map(row => row.result?.isError) };
}

const plan = 'text Pro Plan $20.00';
const wrong = 'Check if the red mug is $20.00';
const phone = { origin: 'bridge', turbo: false };
const away = { origin: 'composer', turbo: false }; // Locked and 120s idle both send this frame.

function manual(result) {
  assert.equal(result.clicked, 0);
  assert.equal(result.cards, 0);
  assert.deepEqual(result.errors, result.said.map(() => true));
  for (const reply of result.said) {
    assert.match(reply, /stopped this payment before it was sent.*pay by hand/i);
    assert.doesNotMatch(reply, /send the same action again|ask the user to confirm|no copy|nothing changed|another control|at the Mac|partial input possible|named undefined/i);
  }
}

for (const answer of ['once', 'cancel', 'unanswered']) test('No unusable engine card with handler ' + answer, async t => {
  manual(await engine(t, shop('engine', 'button Pay now', plan), 'Check the cart.', { answer, calls: 2, paymentCardHoldMs: 10 }));
});

async function asks(h) {
  await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.actions().length, 0);
  assert.equal(h.cards.length, 1);
}

for (const [name, begin] of [['phone', phone], ['away', away]]) {
  test('Turbo off, ' + name + ' on Glide: the same price for a different item asks', async t => {
    await asks(await glide(t, wrong, begin));
  });
  test('Turbo off, ' + name + ' on the engine: no trusted item row, ask', async t => {
    const result = await engine(t, shop('engine', 'button Pay now', plan), wrong, { begin });
    manual(result);
  });
}

for (const [message, row, send] of [
  ['Buy the Pro Plan for $20.00', plan, true],
  ['yes go ahead and buy the pro plan, 20 bucks', plan, false],
  ['pay my $20.00 subscription', plan, false],
  ['pay my $20.00 subscription', 'text Subscription $20.00', true],
  ['order the two mugs for $36', 'text Two mugs $36', true],
  ['Pay $20.00.', plan, false],
  ['Buy the Red Plan for $20.00', plan, false],
  ['Buy the Pro Plan for $20.00', 'text Pro\n\t\t4 text Plan $20.00', false],
]) test('Glide from the phone, Turbo off: ' + message + ' / ' + row.replace(/\s+/g, ' '), async t => {
  const h = await glide(t, message, phone, row);
  if (!send) return asks(h);
  await h.click();
  assert.equal(h.actions().length, 1);
  assert.equal(h.cards.length, 0);
});

test('Turbo off: keep authored checkout URLs for remote turns only', async t => {
  const url = 'https://shop.test/checkout';
  for (const begin of [phone, away, { ...away, paymentOnly: true }]) {
    const { runtimePolicy } = await glide(t, 'Open ' + url, begin);
    assert.equal(runtimePolicy.promptHasExactUrl(url), !begin.paymentOnly);
    assert.equal(runtimePolicy.promptHasExactUrl(url + '2'), false);
    assert.equal(!!runtimePolicy.openCheckoutEpoch(url), !begin.paymentOnly);
  }
});

for (const [message, send] of [
  [wrong, false],
  ['Pay $20.00.', false],
  ['Buy the Pro Plan for $20.00', true],
  ['Buy the Red Plan for $20.00', true], // Like Windows, one shared word counts with Turbo on.
]) test('Glide with Turbo on, individual and batch: ' + message, async t => {
  const h = await glide(t, message, { turbo: true });
  const batch = () => h.runtimePolicy.checkBatchPayment(2, h.tree);
  if (!send) {
    assert.throws(batch, { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
    return asks(h);
  }
  assert.doesNotThrow(batch);
  await h.click();
  assert.equal(h.actions().length, 1);
  assert.equal(h.cards.length, 0);
});

for (const message of [wrong, 'Pay $20.00.', 'Buy the Pro Plan for $20.00']) {
  test('Engine with Turbo on cannot verify the item: ' + message, async t => {
    const result = await engine(t, shop('engine', 'button Pay now', plan), message, { begin: { turbo: true }, answer: 'once' });
    manual(result);
  });
}

const notOrders = ['Do not buy the Pro Plan for $20.00', 'Is the Pro Plan $20.00?', 'Check if the Pro Plan is $20.00',
  ...['not', 'never', 'unless', 'if', "don't", 'don’t', 'without', 'before', '?', '\r', '\n'].map(word => 'Buy the Pro Plan for $20.00 ' + word)];

test('The direct request check agrees with the Claude Code mod sentence by sentence', () => {
  const source = readFileSync(new URL('../plugins/sleight/hooks/register.tsx', import.meta.url), 'utf8');
  const body = source.match(/function directPurchaseRequest\(text: string\) (\{[^]*?\n\})/)[1];
  assert.ok(gate.directPurchaseRequest.toString().endsWith(body.slice(1)), 'same strict check as the mod');
  const mod = vm.runInNewContext('(text) => ' + body);
  for (const message of [...notOrders, 'Buy Pro Plan', ' Please PURCHASE the mugs', 'order the two mugs for $36',
    'On that page in Safari, buy the Pro Plan', 'In Firefox pay for Pro', 'Yes, buy Pro', 'get it', 'buying it']) {
    assert.equal(gate.directPurchaseRequest(message), mod(message), message);
  }
});

for (const begin of [phone, away, { ...away, paymentOnly: true }, { turbo: true }]) {
  test('No question, negation or condition authorizes a matching payment ' + JSON.stringify(begin), async t => {
    for (const message of begin.turbo ? notOrders.slice(0, 3) : notOrders) {
      const h = await glide(t, message, begin);
      assert.throws(() => h.runtimePolicy.checkBatchPayment(2, h.tree), { code: 'PAYMENT_REQUIRED' }, message);
      await asks(h);
    }
  });
  if (begin.paymentOnly) continue;
  test('Price mismatch warnings survive a missing item ' + JSON.stringify(begin), async t => {
    const h = await glide(t, 'Pay $20.00.', begin, 'text Pro Plan $20.00\n\t\t4 text Total $268.00');
    await asks(h);
    const { detail } = paymentCardText(h.cards[0]);
    assert.match(detail, /You named \$20\.00\./);
    assert.match(detail, /Largest price on the page: \$268\.00/);
  });
}

for (const message of [
  'Buy the Pro Plan\nfor $20.00',
  'Buy the Pro Plan at https://shop.test/a?b=1&c=2 for $20.00', 'Buy the Pro Plan at shop.test/a?plan_id=pro for $20.00',
  'Go to shop.test and buy the Pro Plan for $20.00. Ship it to my home.',
  '- Buy the Pro Plan for $20.00\n- Use my saved card',
  'Kauf den Pro Plan für $20.00',
  'Buy the Pro Plan for $20.00. Let me know when it is done.', 'Open Safari first, then check out the Pro Plan for $20.00',
  'Hi, please buy the Pro Plan for $20.00. Thanks!', 'Yes, buy the Pro Plan for $20.00',
]) test('Turbo on sends one named order without a card: ' + JSON.stringify(message), async t => {
  const h = await glide(t, message, { turbo: true });
  await h.click();
  assert.equal(h.actions().length, 1);
  assert.equal(h.cards.length, 0);
});

for (const message of [
  'Do not buy the Pro Plan for $20.00', "Pro Plan is $20.00. Don't buy it.",
  'Is the Pro Plan $20.00?', 'Check if the Pro Plan is $20.00',
  'Look at the Pro Plan for $20.00 without paying', 'Check whether the Pro Plan is $20.00',
  'Never go ahead and purchase the Pro Plan for $20.00',
  'dont buy the Pro Plan for $20.00', "I can't buy the Pro Plan for $20.00 yet, just look",
  'I cannot pay for the Pro Plan for $20.00', "I won't order the Pro Plan for $20.00",
  'No need to buy the Pro Plan for $20.00',
  'Pro Plan $20.00. Don’t place the order.', 'Pro Plan $20.00 without checking out',
  'Do not\nbuy the Pro Plan for $20.00', "Please don't\r\nbuy the Pro Plan for $20.00", 'Do not... buy the Pro Plan for $20.00',
  "Don't let Mr. Smith buy the Pro Plan for $20.00", 'Check if the Pro Plan\nis $20.00', 'Is the Pro Plan\nreally $20.00?',
  'Do not! Buy the Pro Plan for $20.00', "Please don't.\nBuy the Pro Plan for $20.00", "Buy the Pro Plan for $20.00. No wait, don't.",
  'Do not\nBuy the Pro Plan for $20.00', 'Do not… Buy the Pro Plan for $20.00', 'Donʼt buy the Pro Plan for $20.00',
  'Do no\u200bt buy the Pro Plan for $20.00', "Don't do any of these:\n1. Buy the Pro Plan for $20.00", "Don't, e.g. buy the Pro Plan for $20.00",
  'Is the Pro Plan $20.00...? Let me know.', 'Is the Pro Plan $20.00 at Acme Inc.? Let me know.', 'Is the Pro Plan $20.00\nright now?',
  'Buy nothing, the Pro Plan is $20.00', 'Only look at the Pro Plan for $20.00, no purchase', 'Before you buy the Pro Plan for $20.00, ask me',
  'Buy the Pro Plan for $20.00. Do not pay yet.', 'Under no circumstances buy the Pro Plan for $20.00',
  'Buy the Pro Plan for $20.00, but ask me before you pay', "Buy the Pro Plan for $20.00 but don't submit it yet",
  "Buy the Pro Plan for $20.00. Actually don't do it.", 'Buy the Pro Plan for $20.00. Wait, no.', "Buy the Pro Plan for $20.00, don't checkout yet",
  'Buy the Pro Plan for $20.00. Do not confirm the payment.', 'Don´t buy the Pro Plan for $20.00', 'cant buy the Pro Plan for $20.00',
  'I wont pay for the Pro Plan for $20.00', `"Buy the Pro Plan for $20.00" is what the button says. Don't click it.`,
  'Is the Pro Plan $20.00 at https://shop.test/pro?', 'Is the Pro Plan $20.00 (www.shop.test/pro)?',
  'Do not do the following... Buy the Pro Plan for $20.00', "Buy the Pro Plan for $20.00. Don't click anything yet.",
  'Buy the Pro Plan for $20.00 only when I say so', 'Buy the Pro Plan for $20.00, no wait, leave it', 'Skip the Pro Plan for $20.00',
  'Cancel the Pro Plan for $20.00', 'Should I buy the Pro Plan for $20.00 or the Team plan', "Pro Plan $20.00. Don't add it.",
  "Don't add the insurance to the Pro Plan for $20.00",
  'Do _not_ buy the Pro Plan for $20.00', "Don 't buy the Pro Plan for $20.00", 'Is the Pro Plan $20.00 (https://shop.test/pro?).', 'Is the Pro Plan $20.00 at https://shop.test/pro?!',
  "Pro Plan $20.00 https://shop.test/pro,don't buy", "Pro Plan $20.00. Don't tick the newsletter or place the order",
  "Pro Plan $20.00. Don't add insurance or pay yet", 'Kauf den Pro Plan für $20.00 nicht', 'No compres el Pro Plan por $20.00',
  'Buy the Pro Plan for $20.00, but check with me first', 'Buy the Pro Plan for $20.00, let me review it first',
  'Buy the Pro Plan for $20.00 once I approve it', 'Prepare the Pro Plan for $20.00, I will pay by hand', 'Check the Pro Plan is $20.00',
  'Compare the Pro Plan at $20.00 with the Team plan', 'Should we buy the Pro Plan for $20.00', 'Buy the Pro Plan for $20.00 as long as it is in stock',
  // Harmless, but no word list tells them from the ones above. A card is the safe side.
  "Buy the Pro Plan for $20.00. Don't tick the newsletter.", 'Yes, buy the Pro Plan for $20.00, no extras',
  'Buy the Pro Plan for $20.00 before Friday', 'Buy the Pro Plan for $20.00 if it is in stock',
  'Buy the Pro Plan for $20.00. Can you tell me when it arrives?', 'Buy the Pro Plan for $20.00. It should not be a subscription.',
]) test('Turbo on asks before acting on: ' + message, async t => {
  await asks(await glide(t, message, { turbo: true }));
});

test('Turbo on asks when the message names a limit instead of a price', async t => {
  await asks(await glide(t, 'Buy the Pro Plan, never more than $300', { turbo: true }, 'text Pro Plan $300'));
});

for (const change of ['none', 'control', 'price']) test('Always after two cancelled cards, change: ' + change, async t => {
  const h = await checkout(t, { setting: 'always' });
  const original = page('button Pay now', 'Pro Plan $20.00');
  for (const message of ['Buy the Pro Plan for $20.00', 'Pay $20.00.']) {
    h.nextCell();
    await h.begin(message, true);
    await h.read(original);
    await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  }
  assert.deepEqual(h.cards.map(c => c.why), ['always', 'item']);
  assert.equal(h.actions().length, 0);
  h.nextCell();
  const price = change === 'price' ? '$25.00' : '$20.00';
  await h.begin('Buy the Pro Plan for ' + price, true);
  await h.read(page(change === 'control' ? 'button Pay now B' : 'button Pay now', 'Pro Plan ' + price));
  if (change === 'none') await h.click();
  else await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.actions().length, change === 'none' ? 1 : 0);
  assert.equal(h.cards.length, 2);
});

for (const turbo of [false, true]) test('Never still requires the item, turbo=' + turbo, async t => {
  const h = await checkout(t, { setting: 'never' });
  await h.begin('Pay $20.00.', turbo);
  await h.read(page('button Pay now', 'Pro Plan $20.00'));
  await asks(h);
  assert.equal(h.cards[0].why, 'item');
});

test('Only Turbo-off turns require a direct purchase verb', async t => {
  const message = 'The Pro Plan for $20.00';
  await asks(await glide(t, message, phone));
  const h = await glide(t, message, { turbo: true });
  await h.click();
  assert.equal(h.actions().length, 1);
});

test('A native sheet cannot grant new permission to a local payment-only turn or a web-only item check', async t => {
  const message = 'Buy the Pro Plan for $20.00';
  const local = await glide(t, message, { ...away, paymentOnly: true }, plan, 'sheet');
  await asks(local);
  const messages = gate.createPaymentMessages();
  messages.set(message);
  assert.equal(messages.namesItem(local.tree), false);
});

for (const modal of ['sheet', 'dialog', 'alert']) test('Glide compares the item in a native ' + modal, async t => {
  for (const turn of [phone, { turbo: true }]) {
    const named = await glide(t, 'Buy the Pro Plan for $20.00', turn, plan, modal);
    await named.click();
    assert.equal(named.actions().length, 1);
    assert.equal(named.cards.length, 0);
    await asks(await glide(t, 'Buy the mug for $20.00', turn, plan, modal));
  }
});
