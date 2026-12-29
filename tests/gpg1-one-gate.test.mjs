import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { enginePayment, namedAmount } from '../plugins/sleight/lib/payment-gate.mjs';
import { guardedCode, readCode, windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import { fixture as helperFixture, productModule } from './fixtures/runtime-helper-inspection.mjs';

// GPG1 (owner, 2026-11-21): one payment gate for both runtimes. enginePayment decides the checkout link on the engine path and
// on Glide; treeFormat chooses only how a row is read. Each case below runs through the real engine-path guard (the code the
// relay sends to the engine's REPL, run here against a fake app) and through the real Glide relay and mac-safety (a fake
// driver), on recorded carts:
// - engine Safari row 22: race-1017/validation-150f-rel3 race-safari-B-r3 handoff, the cart read before its click.
// - engine Firefox row 51: race-1017/validation-150f-rel3 race-firefox-B-r2 handoff, the same.
// - Glide Safari row 39: gint23 E5 Safari handoff T142 (gcl1-safari-cart.txt).
// - Glide Firefox row 61: gint23 E5c Firefox handoff T100 (gcl1-firefox-cart.txt).
// - form-checkout's Pay now: firefox-checkout-sol row 88 (engine) and the same button shape on the Glide Safari cart.
const read = name => readFileSync(new URL(`fixtures/payment-gate/${name}.txt`, import.meta.url), 'utf8');
const glideAddress = 'http://127.0.0.1:5420/t/handoff/shop/checkout/address', glidePage = 'http://127.0.0.1:5420/t/handoff/shop/cart';
const engineAddress = '127.0.0.1:5420/t/handoff/shop/checkout/address', enginePage = '127.0.0.1:5420/t/handoff/shop/cart';

// Rows each variant edits, by recording: the link, a row inside it, its holders one and two levels up, a page row that can
// become a field, a native row outside the page, and the page's web area.
const CARTS = {
  'engine safari': { dialect: 'engine', tree: read('gpg1-engine-safari-cart'), link: 22, parent: 11, field: 18, outside: 23, root: 5 },
  'engine firefox': { dialect: 'engine', tree: read('gpg1-engine-firefox-cart'), link: 51, parent: 32, field: 45, outside: 24, root: 26 },
  'glide safari': { dialect: 'glide', tree: read('gcl1-safari-cart'), link: 39, child: 40, parent: 38, grand: 16, field: 29, outside: 41, root: 7 },
  'glide firefox': { dialect: 'glide', tree: read('gcl1-firefox-cart'), link: 61, child: 62, parent: 60, grand: 39, field: 52, outside: 25, root: 29 },
};

const rowRe = n => new RegExp('^(\\t*)' + n + ' (.*)$', 'm');
const body = (tree, n) => rowRe(n).exec(tree)[2];
const setBody = (tree, n, value) => {
  assert.ok(rowRe(n).test(tree), 'row ' + n);
  return tree.replace(rowRe(n), (_, tabs) => tabs + n + ' ' + value);
};
// A row's role and flags, then a new label, keeping a Glide row's trailing fields.
const relabel = (tree, n, label) => setBody(tree, n, body(tree, n).replace(/^([a-z]+)((?: \([^)]*\))*)(.*)$/, (_, role, flags, rest) => {
  const fields = rest === '' || /^ (?:Secondary Actions|URL|Value|Description|ID|Help): /.test(rest) ? rest.replace(/^ /, ', ') : rest.replace(/^ [^,]*/, '');
  return role + flags + ' ' + label + fields;
}));
const address = (cart, value) => cart.dialect === 'glide' ? `URL: ${value}` : `Value: ${value}`;
const setAddress = (cart, tree, value) => setBody(tree, cart.link, body(tree, cart.link)
  .replace(cart.dialect === 'glide' ? glideAddress : engineAddress, value));
// A row inside the link: Glide's recorded child, or a new row under the engine's childless link.
function inside(cart, tree, label) {
  if (cart.child !== undefined) return relabel(tree, cart.child, label);
  return tree.replace(rowRe(cart.link), (line, tabs) => line + '\n' + tabs + '\t900 text ' + label);
}
// A holder two levels up: Glide's recorded grandparent, or the engine parent once a plain container wraps the link.
// The engine guard reads numbers in order, so the wrapper takes the link's number and every later row moves up by one.
function grand(cart, tree, label) {
  if (cart.grand !== undefined) return { tree: relabel(tree, cart.grand, label), link: cart.link };
  const moved = tree.replace(/^(\t*)(\d+) /gm, (all, tabs, n) => Number(n) >= cart.link ? tabs + (Number(n) + 1) + ' ' : all)
    .replace(/^(The focused UI element is )(\d+) /m, (all, head, n) => Number(n) >= cart.link ? head + (Number(n) + 1) + ' ' : all);
  const link = cart.link + 1;
  const wrapped = moved.replace(rowRe(link), (line, tabs) => tabs + cart.link + ' container\n\t' + line);
  return { tree: relabel(wrapped, cart.parent, label), link };
}

const docOf = cart => cart.dialect === 'glide' ? glidePage : enginePage;
// Each case: what it does to a cart and the verdict the one gate gives on both runtimes.
const CASES = [
  // Table row 1: the recorded cart rows, a plain click; the owner dropped the numbered-only rule, so a label follows too.
  ['recorded row, numbered click', 'follows', c => ({ tree: c.tree })],
  ['recorded row, chosen by label', 'follows', c => ({ tree: c.tree, args: [{ label: 'Go to checkout' }] })],
  // Table row 2 (C6).
  ['Enter on the focused link', 'asks', c => ({ tree: c.tree + '\nThe focused UI element is ' + c.link + ' ' + body(c.tree, c.link), method: 'pressKey', args: ['Return'] })],
  ['double click', 'asks', c => ({ tree: c.tree, method: 'doubleClick' })],
  ['click count 2', 'asks', c => ({ tree: c.tree, args: [c.link, { clickCount: 2 }] })],
  ['right click', 'asks', c => ({ tree: c.tree, args: [c.link, { mouseButton: 'right' }] })],
  ['secondary action', 'asks', c => ({ tree: c.tree, method: 'performSecondaryAction', args: [c.link, 'show menu'] })],
  ['a point on the payment page', 'asks', c => ({ tree: c.tree, args: [[200, 200]] })],
  // Table row 3 (C4).
  ['pay word in its label', 'asks', c => ({ tree: relabel(c.tree, c.link, 'Buy now and checkout') })],
  ['figure in its label', 'asks', c => ({ tree: relabel(c.tree, c.link, 'Checkout 14.00') })],
  ['submit word in its label', 'asks', c => ({ tree: relabel(c.tree, c.link, 'Complete checkout') })],
  ['pay words inside the link', 'asks', c => ({ tree: inside(c, c.tree, 'Place order · $268.00') })],
  ['pay words on its holder', 'asks', c => ({ tree: relabel(c.tree, c.parent, 'Place order · $268.00') })],
  ['pay words two levels up', 'asks', c => { const { tree, link } = grand(c, c.tree, 'Confirm · $268.00'); return { tree, args: [link] }; }],
  // Table row 4 (C5).
  ['a card field ID on the page', 'asks', c => ({ tree: setBody(c.tree, c.field, 'text field (settable) Number, ID: checkout_cc-number') })],
  ['card words only in the wide list', 'asks', c => ({ tree: setBody(c.tree, c.field, 'text field (settable) Code, Placeholder: Security code') })],
  ['a dialog open elsewhere', 'asks', c => ({ tree: setBody(c.tree, c.outside, 'dialog Offer') })],
  ['the link in a nested web area', 'asks', c => ({ tree: setBody(c.tree, c.parent, (c.dialect === 'glide' ? 'web area' : 'HTML content') + ' Description: Offers') })],
  // Table row 5 (C3, the different-document half).
  ['the page\'s own document', 'asks', c => ({ tree: setAddress(c, c.tree, docOf(c)) })],
  ['the page\'s own document with a fragment', 'asks', c => ({ tree: setAddress(c, c.tree, docOf(c) + '#checkout') })],
  ['a non-web address', 'asks', c => ({ tree: setAddress(c, c.tree, 'javascript:pay()') })],
  // Table row 6, the owner's answer (2026-11-21 ~18:40Z): address words, query numerals and another site follow.
  ['a listed word in the path', 'follows', c => ({ tree: setAddress(c, c.tree, (c.dialect === 'glide' ? 'http://' : '') + '127.0.0.1:5420/checkout/payment') })],
  ['a query numeral', 'follows', c => ({ tree: setAddress(c, c.tree, (c.dialect === 'glide' ? glideAddress : engineAddress) + '?step=2') })],
  ['another site', 'follows', c => ({ tree: setAddress(c, c.tree, (c.dialect === 'glide' ? 'https://' : '') + 'buy.stripe.com/checkout') })],
];

const NOW = 1_800_000_000_000;
const messageOf = text => ({ ...namedAmount(text), afterAsk: false });

// The engine path: the guard the relay sends, against a fake app that returns the recorded tree.
async function engineVerdict(tree, method, args, text = 'Go to checkout') {
  const sent = [], written = [];
  const record = name => async (...values) => { sent.push([name, ...values]); };
  const raw = { getAXState: async () => tree };
  for (const name of ['click', 'doubleClick', 'pressKey', 'performSecondaryAction', 'typeText']) raw[name] = record(name);
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write(value) { written.push(value); } } };
  const run = source => runInNewContext(`(async () => { ${source} })()`, context);
  const { app } = windowFromText(tree);
  await run(readCode(`await cua.getApp(${JSON.stringify(app)});`));
  const payment = { setting: 'requested', message: messageOf(text), spent: null, allow: null, now: NOW };
  const code = `await app.${method}(${args.map(arg => JSON.stringify(arg)).join(', ')});`;
  let error;
  try { await run(guardedCode(code, windowFromText(tree), 'Stopped.', undefined, { payment })); } catch (caught) { error = caught; }
  if (!error && sent.length === 1 && sent[0][0] === method) return 'follows';
  if (sent.length === 0 && /sleight stopped this (?:payment|click)/.test(error?.message ?? '')) return 'asks';
  throw Error('engine outcome is neither: ' + JSON.stringify({ sent, error: error?.message?.split('\n')[0] }));
}

// Glide: the real relay and mac-safety with a fake driver.
async function glideHarness(t, { browser, tree, complete = true, createRelay, createSafety, paymentChoice, unread = false }) {
  const [, title, app] = /^Window: "([^"]+)", App: ([^.]+)\./.exec(tree);
  let h;
  h = await helperFixture(t, {
    window: { title, app, bundleId: browser === 'safari' ? 'com.apple.Safari' : 'org.mozilla.firefox' },
    completeReads: complete, createRelay, createSafety, paymentChoice,
    relayOptions: { clientHost: 'Claude Code', confirmPayments: 'requested' },
    request(method, params, { window }) {
      if (method !== 'click' || !params.checkoutURL) return;
      // The page the link opens: the recorded cart's root address moved to the checkout address.
      h.setText(tree.replace(/URL: (\S+), Secondary Actions: show menu, AXScrollToVisible\n/, (all, url) =>
        all.replace(url, params.checkoutURL)));
      // A click whose own read came back empty, as the driver reports an unavailable observation.
      if (unread) return { window, delivery: 'sent-unverified', observation: 'unavailable' };
    },
  });
  h.setText(tree);
  await h.acquire();
  return { ...h, action: (method, args) => h.safety.request(method, h.params(args), h.context()) };
}

async function glideVerdict(t, cart, tree, method, args, options = {}) {
  const h = await glideHarness(t, { browser: cart.name.split(' ')[1], tree, ...options });
  try {
    await h.action(method, args);
  } catch (error) {
    // Glide's click takes no modifier keys, so its refusal sends nothing as the engine's ask does.
    if (h.actions().length === 0 && ['PAYMENT_REQUIRED', 'INVALID_PARAMS'].includes(error.code)) return 'asks';
    throw error;
  }
  if (h.actions().length === 1 && h.actions()[0].method === method) return 'follows';
  throw Error('glide outcome is neither: ' + JSON.stringify(h.actions().map(action => action.method)));
}

const shape = (cart, make) => {
  const value = make(cart);
  return { tree: value.tree, method: value.method ?? 'click', args: value.args ?? [cart.link] };
};

for (const [method, key] of [['typeText', ' '], ['typeText', '\n'], ['pressKey', 'Space'], ['pressKey', 'Return']]) {
  test(`D114 ${method} ${JSON.stringify(key)} asks before activating a payment control`, async t => {
    const tree = ['Window: "Checkout", App: Safari.', '0 standard window Checkout',
      '\t1 web area, URL: https://example.test/checkout', '\t\t2 button (focused) Pay now',
      'The focused UI element is 2 button (focused) Pay now'].join('\n');
    const h = await glideHarness(t, { browser: 'safari', tree });
    await assert.rejects(h.action(method, [key]), { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
    assert.equal(h.cards.length, 1);
    assert.equal(h.actions().length, 0);
  });
  test(`D114 ${method} ${JSON.stringify(key)} checks current payment context after an ordinary write`, async t => {
    const form = ['Window: "Checkout", App: Safari.', '0 standard window Checkout',
      '\t1 web area, URL: https://example.test/checkout'];
    const field = '2 text field (focused, settable) Comments';
    const h = await glideHarness(t, { browser: 'safari', tree: [...form, '\t\t' + field, 'The focused UI element is ' + field].join('\n') });
    await h.action('typeText', ['warm']);
    const control = '2 button (focused) Pay now';
    h.setText([...form, '\t\t' + control, 'The focused UI element is ' + control].join('\n'));
    await h.acquire(); // Supply the updated payment context explicitly.
    await assert.rejects(h.action(method, [key]), { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
    assert.equal(h.cards.length, 1);
    assert.deepEqual(h.actions().map(({ method }) => method), ['typeText']);
  });
}

for (const [name, cart] of Object.entries(CARTS)) cart.name = name;

// Glide's selector binder (mac-driver/diff.mjs) takes a label only when one delivered row carries it, and DriverTree prints the
// link's own text as a child row with the same label, so { label: "Go to checkout" } stops ELEMENT_NOT_FOUND before any payment
// policy runs. The gate's verdict on that click, once resolved, is the numbered click's (the gate-only table below).
// The GDP1B case below exercises that refusal.
const binderLimited = (label, cart) => cart.dialect === 'glide' && label === 'recorded row, chosen by label';

test('GPG1 the section 3 table decides identically through both real runtimes', { timeout: 120000 }, async t => {
  const verdicts = [];
  for (const [label, expected, make] of CASES) for (const cart of Object.values(CARTS)) {
    if (binderLimited(label, cart)) continue;
    const { tree, method, args } = shape(cart, make);
    const verdict = await (cart.dialect === 'engine' ? engineVerdict(tree, method, args) : glideVerdict(t, cart, tree, method, args))
      .catch(error => { throw Object.assign(error, { message: label + ' on ' + cart.name + ': ' + error.message }); });
    verdicts.push([label, cart.name, verdict]);
    assert.equal(verdict, expected, label + ' on ' + cart.name);
  }
  assert.equal(verdicts.length, CASES.length * 4 - 2);
});

const glidePayment = { setting: 'requested', message: messageOf('Go to checkout'), spent: null, allow: null, now: NOW,
  treeFormat: 'driver-escaped-url-v2', readComplete: true };
const enginePaymentState = { setting: 'requested', message: messageOf('Go to checkout'), spent: null, allow: null, now: NOW };
const gateVerdict = (gate, cart, tree, method, args) =>
  gate(method, args, tree, cart.dialect === 'glide' ? glidePayment : enginePaymentState) === undefined ? 'follows' : 'asks';

// The table through the gate alone, for mutants. A label selector reaches the gate as a number on both runtimes.
function tableVerdicts(gate) {
  return CASES.flatMap(([label, expected, make]) => Object.values(CARTS).map(cart => {
    const { tree, method, args } = shape(cart, make);
    const resolved = args[0]?.label ? [cart.link, ...args.slice(1)] : args;
    return { label, cart: cart.name, expected, verdict: gateVerdict(gate, cart, tree, method, resolved) };
  }));
}

test('GPG1 the gate alone gives the table its verdicts on both dialects', () => {
  const rows = tableVerdicts(enginePayment);
  assert.deepEqual(rows.filter(row => row.verdict !== row.expected), []);
});

test('GPG1 the link facts name the recorded address and page on both dialects', () => {
  for (const cart of Object.values(CARTS)) {
    const payment = cart.dialect === 'glide' ? glidePayment : enginePaymentState;
    const facts = enginePayment('click', [cart.link], cart.tree, payment, 'link');
    assert.deepEqual(facts, cart.dialect === 'glide' ? { url: glideAddress, page: glidePage } : { url: engineAddress, page: enginePage }, cart.name);
  }
});

test('GPG1 Glide reads only the row\'s own URL field, never a page-set Value', () => {
  const cart = CARTS['glide safari'];
  const tree = cart.tree.replace(`URL: ${glideAddress}`, `Value: ${glideAddress}`);
  assert.equal(gateVerdict(enginePayment, cart, tree, 'click', [cart.link]), 'asks');
  // The engine dialect reads that Value as its address.
  assert.equal(enginePayment('click', [cart.link], tree, enginePaymentState), undefined);
});

test('GPG1 a cut Glide read asks; the engine path has no cut-read signal and follows', async t => {
  const cart = CARTS['glide safari'];
  assert.equal(await glideVerdict(t, cart, cart.tree, 'click', [cart.link], { complete: false }), 'asks');
  assert.equal(enginePayment('click', [cart.link], cart.tree, { ...glidePayment, readComplete: false })?.why, 'none');
  assert.equal(enginePayment('click', [22], CARTS['engine safari'].tree, enginePaymentState), undefined);
});

test('GPG1 an engine address the engine shortened follows only when its known part differs from the page', () => {
  const cart = CARTS['engine safari'];
  const shortened = value => setBody(cart.tree, cart.link, `link Go to checkout, Value: ${value}`);
  assert.equal(gateVerdict(enginePayment, cart, shortened('127.0.0.1:5420/t/handoff/shop/checkou…'), 'click', [cart.link]), 'follows');
  for (const value of ['127.0.0.1:5420/t/handoff/shop/ca…', '127.0.0.1:5420/t/…', '127.0.0.1:5420/t/handoff/shop/cart…'])
    assert.equal(gateVerdict(enginePayment, cart, shortened(value), 'click', [cart.link]), 'asks', value);
  // Review: without a scheme, javascript:1/x and tel:555 would read as host and port. localhost keeps its reading.
  for (const value of ['javascript:1/document.forms[0].submit()', 'tel:5551234', 'intranet/checkout'])
    assert.equal(gateVerdict(enginePayment, cart, shortened(value), 'click', [cart.link]), 'asks', value);
  const local = setBody(cart.tree, 5, body(cart.tree, 5).replace('127.0.0.1:5420', 'localhost:5420'));
  assert.equal(gateVerdict(enginePayment, cart, setBody(local, cart.link, 'link Go to checkout, Value: localhost:5420/checkout'), 'click', [cart.link]), 'follows');
  // Dot segments and percent escapes are read, not resolved by a parser that might disagree with the browser.
  assert.equal(gateVerdict(enginePayment, cart, shortened('127.0.0.1:5420/t/handoff/shop/x/../cart'), 'click', [cart.link]), 'asks');
  assert.equal(gateVerdict(enginePayment, cart, shortened('127.0.0.1:5420/t/handoff/shop/%63art'), 'click', [cart.link]), 'asks');
});

// form-checkout's Pay now with an unpriced prompt asks on both runtimes, chosen by number or by label.
const sol = read('firefox-checkout-sol');
const glidePay = read('gcl1-safari-cart').replace(`URL: ${glidePage}, Secondary Actions:`, `URL: ${glideAddress}, Secondary Actions:`)
  .replace(/39 link .*$/m, '39 button Pay now, Secondary Actions: show menu, AXScrollToVisible')
  .replaceAll('$14.00', '$268.00');

test('GPG1 unpriced Pay now asks on both runtimes, by number and by label', { timeout: 30000 }, async t => {
  for (const args of [[88], [{ label: 'Pay now' }]])
    assert.equal(await engineVerdict(sol, 'click', args, 'Finish the checkout'), 'asks', JSON.stringify(args));
  const cart = CARTS['glide safari'];
  for (const args of [[39], [{ label: 'Pay now' }]])
    assert.equal(await glideVerdict(t, cart, glidePay, 'click', args), 'asks', JSON.stringify(args));
  // Named and priced, the same button goes through on both.
  assert.equal(await engineVerdict(sol, 'click', [{ label: 'Pay now' }], 'Pay the $268.00'), 'follows');
});

test('GPG1 a selector the gate cannot find on a payment page is checked like a point', () => {
  for (const args of [['Pay now'], ['88'], [{ label: 'Pay now' }], [9999]]) {
    const stop = enginePayment('click', args, sol, enginePaymentState);
    assert.equal(stop?.why, 'point', JSON.stringify(args));
    assert.equal(stop.payment, false);
  }
  // A page with no payment evidence stays ungated.
  const free = CARTS['engine safari'].tree.replaceAll('$14.00', 'free');
  assert.equal(enginePayment('click', ['Go to checkout'], free, enginePaymentState), undefined);
});

// GPX1 section 4's payment mutants. Each must change a verdict a test above holds.
const gateMutant = (before, after) => productModule('payment-gate.mjs', source => {
  assert.equal(source.split(before).length, 2, before);
  return source.replace(before, after);
});
const changed = rows => rows.filter(row => row.verdict !== row.expected).map(row => row.label + ' / ' + row.cart);

test('GPG1 every gate mutant from GPX1 section 4 fails the table or its own case', async () => {
  const mutants = {
    // (1) The Glide mapping drops the address.
    'mapping drops the address': ["return { address: tail[1], words: body.slice(0, at.index) + (tail[2] ?? '') };",
      "return { address: undefined, words: body.slice(0, at.index) + (tail[2] ?? '') };"],
    // (3) The rule applies beside a card field or with a dialog open.
    'card and dialog ignored': ['if (roots !== 1 || !pageRoot || allRows.some(other => MODAL.test(other.body)) || cards.length || cardFrame) return;',
      'if (roots !== 1 || !pageRoot) return;'],
    'wide card words ignored': ['CARD_FIELD.test(other.body) && CARD_WORDS.test(wordsOf(other))))) return;', 'false))) return;'],
    // (4) A pay word or a figure in the link's words follows.
    'pay words follow': ['if (paymentWords(other) || linkSubmit.test(other) || SUBMIT.test(other) || PAYS.test(other)) return;', ''],
    'figures follow': ['|| moneyFigures(lines).figures.length) return;', ') return;'],
    'own words only': ['const lines = [row, ...inside, ...row.ancestors.slice(0, 2).filter(at => HOLDER.test(at.body))].map(wordsOf);',
      'const lines = [row].map(wordsOf);'],
    // (5) Enter, a double click or a secondary action follows.
    'any action follows': ["if (!plainClick || !row?.link", 'if (!row?.link'],
    // (7) A treeFormat branch changes a verdict.
    'dialect branch on the dialog check': ['allRows.some(other => MODAL.test(other.body))', '!DRIVER && allRows.some(other => MODAL.test(other.body))'],
    'dialect branch on the page document': ['if (!target || !pageDocument || maybeSame(target, pageDocument)) return;',
      'if (!target || !pageDocument || DRIVER && maybeSame(target, pageDocument)) return;'],
    // (8) The payment page's submit stops without a named amount. Use a
    // submit outside the explicit authorizer rule to isolate this branch.
    'payment-page submit follows': ['paymentPage && (reads(row, submits) ||', 'paymentPage && (false ||'],
    // The open case: an unresolved selector returns ungated.
    'unresolved selector ungated': ['const unresolved = !keyed && !point && !target;', 'const unresolved = false;'],
    // A non-http address or the same document follows.
    'same document follows': ['maybeSame(target, pageDocument)) return;', 'false) return;'],
  };
  for (const [name, [before, after]] of Object.entries(mutants)) {
    const { enginePayment: mutated } = await gateMutant(before, after);
    const table = changed(tableVerdicts(mutated));
    const own = [];
    if (name === 'payment-page submit follows') {
      for (const [runtime, row, text, payment] of [['engine', 88, sol, enginePaymentState], ['glide', 39, glidePay, glidePayment]]) {
        const submit = relabel(text.replaceAll(/card|cvv|cvc/gi, 'reference'), row, 'Submit order');
        assert.equal(enginePayment('click', [row], submit, payment, 'authorization'), undefined, runtime);
        assert.equal(enginePayment('click', [row], submit, payment)?.why, 'none', runtime);
        assert.equal(mutated('click', [row], submit, payment), undefined, runtime);
        own.push(runtime + ' Submit order');
      }
    }
    if (name === 'unresolved selector ungated' && mutated('click', ['Pay now'], sol, enginePaymentState) === undefined) own.push('selector');
    if (name === 'wide card words ignored' || name === 'card and dialog ignored') assert.ok(table.some(row => /card|dialog/.test(row)), name);
    assert.ok(table.length + own.length > 0, name + ' left every case unchanged');
  }
});

test('GPG1 mutant (2): a page-set Value read as the address on Glide follows', async () => {
  const { enginePayment: mutated } = await gateMutant('if (DRIVER || row.root) {', 'if (row.root) {');
  const cart = CARTS['glide safari'];
  const tree = cart.tree.replace(`URL: ${glideAddress}`, `Value: ${glideAddress}`);
  assert.equal(gateVerdict(enginePayment, cart, tree, 'click', [cart.link]), 'asks');
  assert.equal(gateVerdict(mutated, cart, tree, 'click', [cart.link]), 'follows');
});

test('GPG1 mutant (10): a cut read that follows fails the cut-read case', async () => {
  const { enginePayment: mutated } = await gateMutant("|| row.modal || payment.readComplete === false) return;", '|| row.modal) return;');
  const cart = CARTS['glide safari'];
  const cut = { ...glidePayment, readComplete: false };
  assert.equal(enginePayment('click', [cart.link], cart.tree, cut)?.why, 'none');
  assert.equal(mutated('click', [cart.link], cart.tree, cut), undefined);
});

test('GPG1 mutant (1) in the relay mapping refuses the recorded handoff', { timeout: 15000 }, async t => {
  const { createRelay } = await productModule('relay.mjs', source => source.replace(
    'let checkout = link && glideCheckoutTarget(link);', 'let checkout = link && glideCheckoutTarget({ page: link.page });'));
  const cart = CARTS['glide safari'];
  assert.equal(await glideVerdict(t, cart, cart.tree, 'click', [cart.link]), 'follows');
  const h = await glideHarness(t, { browser: 'safari', tree: cart.tree, createRelay });
  await assert.rejects(h.action('click', [cart.link]), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.actions().length, 0);
});

test('GPG1 the followed Glide link carries the gate\'s address to the driver proof', { timeout: 15000 }, async t => {
  for (const cart of [CARTS['glide safari'], CARTS['glide firefox']]) {
    const h = await glideHarness(t, { browser: cart.name.split(' ')[1], tree: cart.tree });
    const result = await h.action('click', [cart.link]);
    assert.equal(h.actions().length, 1);
    assert.equal(h.actions()[0].params.checkoutURL, glideAddress);
    assert.equal(h.actions()[0].params.read, 'full');
    assert.match(result.notices.join('\n'), /followed a checkout link, not a payment/i);
    assert.equal(h.cards.length, 0);
  }
});

test('GPG1 the number notice asks the gate about at most three checkout-worded links', async () => {
  const { glideCheckoutNumberNotice } = await import('../plugins/sleight/lib/glide-checkout.mjs');
  const cart = CARTS['glide safari'];
  const notice = text => glideCheckoutNumberNotice({ text, before: text, complete: true }, glidePayment);
  assert.equal(notice(cart.tree), 'For the checkout link, click numbered element 39.');
  // Two qualifying links: no unique one.
  assert.equal(notice(relabel(cart.tree, 10, 'Checkout')), undefined);
  // Three more checkout-worded links in the recorded nav row (10, 12, 14) that the gate refuses (a pay word): four candidates
  // pass the cap, so no notice, though only row 39 qualifies. Without the cap the notice names 39.
  const many = [10, 12, 14].reduce((tree, n) => relabel(tree, n, 'Buy at checkout'), cart.tree);
  assert.equal(notice(many), undefined);
  const { glideCheckoutNumberNotice: uncapped } = await productModule('glide-checkout.mjs', source => {
    const before = 'if (candidates.length > 3) return;';
    assert.equal(source.split(before).length, 2);
    return source.replace(before, '');
  });
  assert.equal(uncapped({ text: many, before: many, complete: true }, glidePayment), 'For the checkout link, click numbered element 39.');
});

test('GPG1 an unknown checkout reports the uncertainty without a read fence', async t => {
  const cart = CARTS['glide safari'];
  const h = await glideHarness(t, { browser: 'safari', tree: cart.tree, unread: true });
  const result = await h.action('click', [cart.link]);
  assert.equal(h.actions().length, 1);
  assert.match(result.notices.join('\n'), /could not be verified/);
});

test('GDP1B C1 refuses an ambiguous checkout label and the payment gate asks for unpriced Pay now', { timeout: 60000 }, async t => {
  for (const cart of [CARTS['glide safari'], CARTS['glide firefox']]) {
    const h = await glideHarness(t, { browser: cart.name.split(' ')[1], tree: cart.tree });
    // The link and its own child text share this label. C1 requires one exact match.
    await assert.rejects(h.action('click', [{ label: 'Go to checkout' }]), { code: 'ELEMENT_NOT_FOUND' });
    assert.equal(h.actions().length, 0, cart.name);
    assert.equal(h.cards.length, 0);
  }
  for (const args of [[39], [{ label: 'Pay now' }]])
    assert.equal(await glideVerdict(t, CARTS['glide safari'], glidePay, 'click', args), 'asks', JSON.stringify(args));
});
