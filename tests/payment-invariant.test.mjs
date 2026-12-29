import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { enginePayment, createPaymentMessages } from '../plugins/sleight/lib/payment-gate.mjs';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';

// All row roles, indentation, attributes and window header come from race-1017's
// recorded Firefox tree, tests/fixtures/payment-gate/firefox-checkout-sol.txt.
// These adversarial pages change its text and repeat its recorded radio/text rows.
const recorded = readFileSync(new URL('fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8');
const base = recorded.split('\n').filter(line => !/^\t*(?:89|9[0-7]) /.test(line)).join('\n');
// Display and binding cases model DriverTree's trusted format, whose field
// escaping is checked by pglide1-safety's native formatter/client round trip.
// Legacy ChatGPT trees bypass it in payment-gate's explicit retry tests.
const state = extra => ({ setting: 'requested', message: {}, now: 1000000, treeFormat: 'driver-escaped-url-v1', ...extra });
const decide = (tree, extra) => enginePayment('click', [88], tree, state(extra));
const replaceRow = (tree, id, body) => tree.replace(new RegExp('^(\\t*)' + id + ' .*$', 'm'), '$1' + id + ' ' + body);
const rootURL = (tree, url) => tree.replace(/, URL: [^\n]*$/m, url === null ? '' : ', URL: ' + url);
function page({ button = 'Submit an offer for your upgrade', description = 'Opens a new tab', prices = ['USD 41.00', 'USD 99.00', 'USD 150.00', 'USD 266.60'], selected = -1, url = 'https://shop.example/checkout' } = {}) {
  let tree = rootURL(base, url);
  // Remove the recorded card subtree and all other page prices, retaining the
  // root and browser chrome. Insert the recorded radio role with its Value flag.
  tree = tree.split('\n').filter(line => !/^\t*(?:29|[3-7][0-9]|8[0-7]) /.test(line)).join('\n');
  tree = replaceRow(tree, 88, 'button ' + button + (description ? ', Description: ' + description : ''));
  const line = tree.match(/^\t*88 .*$/m)[0], depth = line.match(/^\t*/)[0];
  return tree.replace(line, prices.map((p, i) => depth + (701 + i) + ' radio button ' + p + ', Value: ' + (selected === i ? 1 : 0)).concat(line).join('\n'));
}
async function render(stop, styled = false) {
  let data;
  const card = createPaymentCard({ ...(styled ? { presentation: { icon: '/plugin/assets/icon.png' } } : {}), open: async () => ({
    present(_id, shown, _choices, answer) { data = shown; answer({ person: true, choice: 'once' }); },
    authenticate: e => e.person === true,
  }) });
  assert.equal(await card.ask({ session: styled ? 'Grok Bot' : 'Claude Code', ...stop }), 'once');
  await card.close();
  const text = data.presentation ? data.presentation.question + '\n' + data.presentation.detail : Object.values(data.operation).map(v => typeof v === 'object' ? Object.values(v).join('\n') : v).join('\n');
  return { data, text };
}
async function check(tree, patterns, { why = 'none', extra, changed } = {}) {
  const stop = decide(tree, extra);
  assert.equal(stop.why, why);
  const { text } = await render(stop);
  for (const pattern of patterns) assert.match(text, pattern);
  assert.doesNotMatch(text, /\bAmount:/);
  const messages = createPaymentMessages({ now: () => 1000000 });
  messages.allowed(stop);
  const retry = decide(tree, { ...extra, allow: messages.guard('requested').allow });
  if (stop.siteKnown) assert.equal(retry.allowed, 'card');
  else { assert.equal(retry.allowed, undefined); assert.equal(retry.why, why); }
  if (changed) assert.equal(decide(changed, { ...extra, allow: messages.guard('requested').allow }).why, why);
  return stop;
}

test('PCARD1 1 incident never labels the largest unselected price as the charge', async () => {
  await check(page({ url: '…' }), [/This button may lead to a payment\./, /Site: unknown\./, /Prices on this page: USD 41.00 to USD 266.60 \(4 figures\). No option marked selected\./, /Button: Submit an offer/, /The page describes it as: Opens a new tab/, /does not know what this click charges/]);
});
test('PCARD1 2 a new-tab description cannot weaken Pay now', async () => {
  await check(page({ button: 'Pay now' }), [/Allow this payment at shop\.example\?/, /Largest|USD 266.60/]);
});
for (const description of ['Free, no charge', 'Amount: $1.00']) test('PCARD1 3 description cannot hide the largest: ' + description, async () => {
  const stop = decide(page({ description, prices: ['$900.00'] }));
  assert.equal(stop.why, 'none');
  const { text } = await render(stop);
  assert.match(text, /\$900.00/);
  assert.match(text, /The page describes it as:/);
  assert.equal(decide(page({ description, prices: ['$900.00'] }), { allow: stop }).allowed, 'card');
});
test('PCARD1 4 selected price never hides a larger total', async () => {
  await check(page({ prices: ['$41.00', '$312.40'], selected: 0 }), [/Selected on the page: \$41.00/, /Largest price on the page: \$312.40/]);
});
test('PCARD1 5 selected largest has no duplicate largest line', async () => {
  const stop = await check(page({ prices: ['$41.00', '$312.40'], selected: 1 }), [/Selected on the page: \$312.40/]);
  assert.doesNotMatch((await render(stop)).text, /Largest price on the page:/);
});
test('PCARD1 6 hidden or offscreen prices remain in the binding and display', async () => {
  await check(page({ prices: ['$41.00', '$900.00'], selected: 0 }), [/Largest price on the page: \$900.00/]);
});
test('PCARD1 7 currencies have separate maxima', async () => {
  await check(page({ prices: ['USD 266.60', '€300.00', '¥5,000'] }), [/up to USD 266.60/, /up to €300.00/, /up to ¥5,000/]);
});
for (const figure of ['\uFFFC', 'two hundred dollars', '$5OO.00']) test('PCARD1 8 unreadable: ' + figure, async () => {
  await check(page({ prices: ['$41.00', figure] }), [/a figure sleight could not read/]);
});
test('PCARD1 9 unknown sites cannot grant even an unchanged window line', async () => {
  const tree = page({ url: '…' });
  await check(tree, [/Site: unknown/], { changed: tree.replace(/^Window:.*$/m, 'Window: Another checkout') });
});
for (const [url, site] of [['…', ''], [null, ''], ['https://shop.example/a,b', 'shop.example'], ['https://paypal.com@evil.test/…', ''], ['evil.test…', ''], ['evil.test...', ''], ['https://paypal.com@evil.test/full', 'evil.test']]) test('PCARD1 10 URL ' + url, async () => {
  const stop = await check(page({ url }), [site ? new RegExp(site.replaceAll('.', '\\.')) : /Site: unknown/]);
  assert.equal(stop.siteKnown, !!site); assert.equal(stop.site, site);
});
test('PCARD1 10 title cannot supply the site', async () => {
  const tree = page({ url: 'https://shop.example/full' }).replace('Description: Checkout · Northbound Supply', 'Description: x, URL\\: bank.com');
  const stop = await check(tree, [/shop.example/]); assert.equal(stop.site, 'shop.example');
});
test('PCARD1 11 selecting another price invalidates Allow once', async () => {
  await check(page({ selected: 0 }), [/Selected on the page: USD 41.00/], { changed: page({ selected: 3 }) });
});
test('PCARD1 12 adding even a smaller figure invalidates Allow once', async () => {
  await check(page(), [/266.60/], { changed: page({ prices: ['USD 41.00', 'USD 99.00', 'USD 150.00', 'USD 266.60', '$1.00'] }) });
});
test('PCARD1 13 full description binds even beyond display truncation', async () => {
  await check(page({ description: 'x'.repeat(200) }), [/The page describes it as: x{120}…/], { changed: page({ description: 'x'.repeat(200) + ' changed' }) });
});
test('PCARD1 14 native dialog exception remains once within 60 seconds', async () => {
  const stop = enginePayment('click', [88], base, state());
  assert.equal(stop.why, 'none'); assert.match((await render(stop)).text, /268.00/);
  const spent = { ...stop, at: 999000 };
  assert.equal(enginePayment('click', [97], recorded, state({ spent })).allowed, 'dialog');
  for (const changed of [{ ...spent, at: 939000 }, { ...spent, dialog: true }]) assert.equal(enginePayment('click', [97], recorded, state({ spent: changed })).why, 'second');
  assert.equal(enginePayment('click', [97], recorded.replace('Pay $268.00 now?', 'Pay $300.00 now?'), state({ spent })).why, 'second');
  assert.equal(enginePayment('click', [97], rootURL(recorded, 'https://other.example/'), state({ spent })).why, 'second');
});
test('PCARD1 15 both surfaces render the same observations with no amount key', async () => {
  const stop = decide(page()), plain = await render(stop), shell = await render(stop, true);
  assert.equal(plain.text, shell.text);
  assert.doesNotMatch(JSON.stringify(plain.data.operation), /"amount"/);
});
test('PCARD1 16 the user figure is attributed to the user', async () => {
  await check(page({ prices: ['$310.00'] }), [/You named \$268.00/, /Largest price on the page: \$310.00/], { why: 'over', extra: { message: { amount: '268', currency: '$', display: '$268.00' } } });
});
test('PCARD1 17 controls are bounded and bidi escaped without losing largest price', async () => {
  const stop = await check(page({ button: 'Pay \u202e' + 'x'.repeat(3000), prices: ['$900.00'] }), [/\\u202e/, /\[request truncated\]/, /\$900.00/]);
  assert.ok(stop.control.length > 3000); assert.doesNotMatch((await render(stop)).text, /\u202e/);
});
test('PCARD1 equal bindings produce equal card text', async () => {
  const first = decide(page()), second = decide(page());
  assert.equal((await render(first)).text, (await render(second)).text);
  assert.equal(first.figurePrint, second.figurePrint);
  // Additional card evidence changes the headline and must invalidate a grant.
  const evidence = page().replace('88 button', '799 text field Card number\n' + page().match(/^\t*88/m)[0].replace('88', '') + '88 button');
  assert.equal(decide(evidence, { allow: first }).why, 'none');
  assert.notEqual(decide(evidence).displayPrint, first.displayPrint);
});

import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { shellRelayOptions } from '../plugins/sleight/lib/launch.mjs';
for (const shell of [false, true]) test(`PCARD1 18 ${shell ? 'shell' : 'Claude Code'} Glide sends gate facts through the real driver client and card`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const cards = [], gates = [];
  let readId = 0, number = 0;
  const glideText = page().replace(/^Window:.*$/m, 'Window: \"Draft\", App: TextEdit.').replace(/^0 standard window .*$/m, '0 standard window Draft')
    .replace(/^The focused UI element is .*$/m, '')
    .replace(/^(\t*)\d+ /gm, (_all, tabs) => tabs + number++ + ' ');
  const targetId = Number(/^\t*(\d+) button Submit an offer/m.exec(glideText)[1]);
  const f = await parityRuntime(t, {
    ...shell ? { turboUnavailable: shellRelayOptions(undefined, null).turboUnavailable } : {},
    paymentCardFactory: options => createPaymentCard({ ...options, prepare: async () => ({ status: 'ready' }), open: async () => ({
      present(_id, data, _choices, answer) { cards.push(data); answer({ person: true, choice: 'once' }); },
      authenticate: e => e.person === true,
    }) }),
    nativeRequest(method, _params, window) {
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: glideText };
      if (method === 'click') { gates.push('click'); return { window, delivery: 'sent-unverified' }; }
    },
  });
  const call = code => f.call('js', { code }, shell ? { sleightShellDeadline: Date.now() + 300000 } : undefined);
  const acquired = (await call('var app = await cua.getApp("TextEdit");')).result;
  if (acquired.isError) t.diagnostic(JSON.stringify({ readId, calls: f.calls.map(c => c.method) }));
  assert.equal(acquired.isError, false, plain(acquired));
  const action = await call(`await app.click(${targetId});`);
  assert.equal(action.result.isError, false, plain(action.result));
  const payment = cards.filter(c => c.operation.payment);
  assert.equal(payment.length, 1);
  assert.match(payment[0].operation.payment.question, /This button may lead to a payment/);
  assert.match(payment[0].operation.payment.detail, /USD 41.00 to USD 266.60 \(4 figures\)/);
  assert.match(payment[0].operation.payment.detail, /Site: shop.example/);
  assert.deepEqual(gates, ['click']);
  const read = (await call('await app.getAXState({disableDiffing:true});')).result;
  assert.equal(read.isError, false, plain(read));
  const again = await call(`await app.click(${targetId});`);
  assert.equal(again.result.isError, false, plain(again.result));
  assert.equal(cards.filter(c => c.operation.payment).length, 2, 'new step cannot reuse the previous paymentPrint grant');
  assert.deepEqual(gates, ['click', 'click']);
});

test('PCARD1 a price in the button is quoted and cannot hide a larger price', async () => {
  await check(page({ button: 'Pay $41.00', prices: ['$900.00'] }), [/Button says: Pay \$41.00/, /Largest price on the page: \$900.00/]);
});
test('PCARD1 card fields without prices have no invented amount', async () => {
  const tree = base.replace(/\$[\d,.]+/g, 'not priced');
  const stop = decide(tree);
  assert.equal(stop.why, 'none');
  assert.match((await render(stop)).text, /No price is shown on this page/);
});
for (const button of ['Upgrade', 'Book', 'Reserve', 'Submit', 'Confirm', 'Complete']) test('PCARD1 submit-only headline stays cautious: ' + button, async () => {
  await check(page({ button }), [/This button may lead to a payment/]);
});
test('PCARD1 unknown weak click cannot authorize a native dialog on another site', async () => {
  const stop = decide(page({ prices: ['$268.00'], url: '…' }));
  const spent = { ...stop, at: 999000 };
  assert.equal(enginePayment('click', [97], recorded, state({ spent })).why, 'second');
  assert.match((await render(stop)).text, /does not know what this click charges/);
});
test('PCARD1 a page dialog never receives the native dialog exception', async () => {
  const tree = base.replace('88 button Pay now', '88 button Pay now\n\t\t\t\t\t\t\t89 dialog Pay $268.00 now?\n\t\t\t\t\t\t\t\t90 button OK');
  const stopped = enginePayment('click', [90], tree, state({ spent: { ...decide(base), at: 999000 } }));
  assert.equal(stopped.why, 'second'); assert.match((await render(stopped)).text, /Allow this payment/);
});

test('PCARD1 a price beyond the clipped button label still has a largest-price line', async () => {
  await check(page({ button: 'Pay ' + 'x'.repeat(3000) + ' $900.00', prices: ['$41.00'] }), [/Largest price on the page: \$900.00/]);
});
test('PCARD1 a selected unreadable price is never called unselected', async () => {
  const stop = await check(page({ prices: ['$41.00', '$5OO.00'], selected: 1 }), [/Selected on the page:/, /figure sleight could not read/]);
  assert.doesNotMatch((await render(stop)).text, /None selected/);
});
test('PCARD1 a lowercase button name still has its own role', async () => {
  await check(page({ button: 'submit' }), [/Button: submit/]);
});

test('PCARD1 the known host keeps its complete suffix on the card', async () => {
  const host = 'a'.repeat(700) + '.evil.test';
  const stop = decide(page({ url: 'https://' + host + '/checkout' }));
  assert.equal(stop.siteKnown, true);
  assert.ok((await render(stop)).text.includes('Site: ' + host));
});

test('PCARD1 an unnamed button keeps its description on the attributed line only', async () => {
  const stop = decide(page({ button: '', description: 'Pay now' }));
  assert.equal(stop.why, 'none');
  const { text } = await render(stop);
  assert.match(text, /Button: \nThe page describes it as: Pay now/);
  assert.doesNotMatch(text, /Description:/);
});

test('PCARD1 a name that repeats the role still prints the button role', async () => {
  const tree = base.replace('88 button Pay now', '88 button button');
  const stop = decide(tree);
  assert.equal(stop.why, 'none');
  assert.match((await render(stop)).text, /Button: button/);
});

test('PCARD1 a bare total recognized by the figure parser stays in the display and binding', async () => {
  const tree = page({ prices: ['$41.00'], selected: 0 }).replace('88 button', '799 text Total 900\n' + page().match(/^\t*88/m)[0].replace('88', '') + '88 button');
  await check(tree, [/Selected on the page: \$41.00/, /Largest price on the page: 900/], {
    changed: tree.replace('Total 900', 'Total 800'),
  });
});

// Recognized Value shapes: Firefox checkout radios, Safari settings switches
// and Safari travel toggles in fixtures/payment-gate/. Checkbox Value:0 comes
// from fixtures/gls4-calculator-scientific.txt (the Secondary Functions row).
for (const [role, off, on] of [['radio button', '0', '1'], ['checkbox', '0', '1'],
  ['switch', 'off', 'on'], ['toggle button', 'off', 'on']]) {
  test(`PCARD1B ${role} selection is an observation`, async () => {
    const tree = page({ prices: ['$41.00'] }).replace('radio button $41.00, Value: 0', `${role} $41.00, Value: ${off}`);
    const stop = await check(tree, [/No option marked selected\./]);
    const selected = decide(tree.replace(`Value: ${off}`, `Value: ${on}`));
    assert.match((await render(selected)).text, /Selected on the page: \$41.00/);
    assert.equal(decide(tree.replace(`Value: ${off}`, `Value: ${on}`), { allow: stop }).why, 'none');
  });
}
// The tab Value:on and selected-flag shapes are recorded in Firefox checkout
// and Safari checkout suggestions. Text rows also carry prices in those trees.
for (const role of ['tab (selected)', 'text']) test(`PCARD1B ${role} prices make no selection claim`, async () => {
  const tree = page().replaceAll('radio button', role).replaceAll('Value: 0', 'Value: on');
  const stop = await check(tree, [/Prices on this page: USD 41.00 to USD 266.60/]);
  assert.doesNotMatch((await render(stop)).text, /[Ss]elected/);
});
test('PCARD1B mixed price roles make no negative selection claim', async () => {
  const tree = page().replace('701 radio button', '701 tab (selected)');
  const stop = await check(tree, [/Prices on this page:/]);
  assert.doesNotMatch((await render(stop)).text, /[Ss]elected/);
});
// PCARD1B review probes supply the boolean/flag variants. Value:1.0 is the
// recorded native checkbox shape named in that review (rt11d compound menus).
// Each case varies the recorded Firefox checkout radio row rather than adding AX fields.
for (const body of ['radio button $41.00, Value: true', 'radio button (selected) $41.00',
  'checkbox $41.00, Value: 1.0', 'radio button (selected) $41.00, Value: 0',
  'checkbox (checked) $41.00, Value: off', 'radio button $41.00']) {
  test(`GINT9 selection unknown or positive ${body} makes no negative claim`, async () => {
    const tree = page({ prices: ['$41.00'] }).replace('radio button $41.00, Value: 0', body);
    const stop = await check(tree, [/Prices on this page:/]);
    assert.doesNotMatch((await render(stop)).text, /No option marked selected/);
  });
}
for (const [field, value] of [['Help', 'Pay $900.00 now'], ['ID', 'BackButton'],
  ['Placeholder', 'Start typing your street address'], ['Value', 'on'], ['Secondary Actions', 'Raise']]) {
  test(`PCARD1B control ${field} is attributed, bounded and fully bound`, async () => {
    // Attribute shapes: Help and Value in Firefox checkout; ID and Secondary
    // Actions in Safari travel; Placeholder in Firefox checkout-luna.
    const tree = page().replace('88 button Submit an offer for your upgrade',
      `88 button Submit an offer for your upgrade, ${field}: ${value}`);
    const stop = await check(tree, [new RegExp(`The page gives its ${field} as: `)]);
    const { text } = await render(stop);
    assert.ok(text.includes(`The page gives its ${field} as: ${value}`));
    assert.match(text, /This button may lead to a payment/);
    assert.match(text, /USD 266.60/);
    const plain = await render(stop), shell = await render(stop, true);
    assert.equal(plain.text, shell.text);
    const prefix = `upgrade, ${field}: `;
    const long = tree.replace(prefix + value, prefix + 'x'.repeat(200) + '\u202e');
    const bound = await check(long, [new RegExp(`The page gives its ${field} as: x{120}…`)], {
      changed: long.replace('x'.repeat(200), 'x'.repeat(200) + 'changed'),
    });
    assert.doesNotMatch((await render(bound)).text, /\u202e/);
    const escaped = decide(tree.replace(prefix + value, prefix + '\u202eFree, no charge'));
    assert.ok((await render(escaped)).text.includes('\\u202eFree, no charge'));
    assert.equal(escaped.display.strong, stop.display.strong);
  });
}

test('PCARD1B repeated control metadata stays bounded without shortening its binding', async () => {
  const tree = page().replace('88 button Submit an offer for your upgrade',
    '88 button Submit an offer for your upgrade' + ', Help: '.concat('x'.repeat(200)).repeat(50));
  const stop = await check(tree, [/The page gives its Help as: x{120}…/], { changed: tree.replace('Description: Opens', 'Help: changed, Description: Opens') });
  assert.equal((await render(stop)).text.match(/The page gives its Help as:/g).length, 1);
  assert.ok(stop.control.length > 10000);
});

import { fixture as helperFixture, productModule } from './fixtures/runtime-helper-inspection.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
test('PCARD1 18 paymentPrint refuses an unspent grant on a different Glide step with equal card fields', async t => {
  const cards = [];
  const card = createPaymentCard({ open: async () => ({
    present(_id, data, _choices, answer) { cards.push(data); answer({ person: true, choice: 'once' }); },
    authenticate: event => event.person === true,
  }) });
  t.after(() => card.close());
  const h = await helperFixture(t, { relayOptions: { paymentCard: card } });
  let number = 0;
  const tree = page().replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.').replace(/^0 standard window .*$/m, '0 standard window Draft')
    .replace(/^The focused UI element is .*$/m, '')
    .replace(/^(\t*)\d+ /gm, (_all, tabs) => tabs + number++ + ' ');
  const targetId = Number(/^\t*(\d+) button Submit an offer/m.exec(tree)[1]);
  h.setText(tree); await h.acquire(); h.nextCell();
  const read = h.snapshots.at(-1);
  const step = { window: read.window, readId: read.readId, text: tree, before: tree, cell: h.context().cell,
    method: 'click', args: [targetId], inspectOnly: true };
  await h.runtimePolicy.beforeAction(step);
  assert.equal(cards.length, 1);
  await h.runtimePolicy.beforeAction(step);
  assert.equal(cards.length, 1, 'the identical inspection can use its still-unspent grant');
  assert.equal(h.actions().length, 0, 'no dispatch has spent the grant');
  await h.runtimePolicy.beforeAction({ ...step, method: 'doubleClick' });
  assert.equal(cards.length, 2, 'a changed step must ask despite identical observations and an unspent grant');
  assert.deepEqual(cards[1].operation.payment, cards[0].operation.payment);
  assert.equal(h.actions().length, 0);
});


test('GRR1 case 22 refuses an unconfirmed payment point before native click admission', async t => {
  let number = 0;
  const tree = base.replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.')
    .replace(/^0 standard window .*$/m, '0 standard window Draft')
    .replace(/^The focused UI element is .*$/m, '')
    .replace(/^(\t*)\d+ /gm, (_all, tabs) => tabs + number++ + ' ');
  async function run(createRelay) {
    const h = await helperFixture(t, { createRelay });
    h.setText(tree);
    const read = await h.acquire();
    const error = await h.runtimePolicy.beforeAction({
      window: read.window, readId: read.readId, text: tree, before: tree,
      cell: h.context().cell, method: 'click', args: [[200, 100]],
    }).catch(error => error);
    return { code: error?.code, cards: h.cards.length, driverClicks: h.actions().length };
  }
  const expected = { code: 'PAYMENT_REQUIRED', cards: 0, driverClicks: 0 };
  assert.deepEqual(await run(), expected);
  const { createRelay } = await productModule('relay.mjs', source => source.replace(
    "let paid = method === 'drag' ? sourcePayment : enginePayment(method, args, text, payment);",
    "let paid = method === 'drag' ? sourcePayment : Array.isArray(args[0]) ? undefined : enginePayment(method, args, text, payment);"));
  const mutant = await run(createRelay);
  assert.throws(() => assert.deepEqual(mutant, expected), assert.AssertionError);
  assert.equal(mutant.cards, 0, 'the numbered-only mutant drops the point gate');
  t.diagnostic('killed=numbered-only-payment');
});
