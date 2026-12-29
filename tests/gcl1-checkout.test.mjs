import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';
import * as checkout from '../plugins/sleight/lib/glide-checkout.mjs';
import { fixture as helperFixture, productModule } from './fixtures/runtime-helper-inspection.mjs';

const { glideURLField } = checkout;

const cart = (browser = 'safari') => readFileSync(new URL(`fixtures/payment-gate/gcl1-${browser}-cart.txt`, import.meta.url), 'utf8');
const address = 'http://127.0.0.1:5420/t/handoff/shop/checkout/address';
const glide = { treeFormat: 'driver-escaped-url-v2', setting: 'requested', message: {} };
const checkoutRow = tree => tree.split('\n').find(line => /\b\d+ link .*Go to checkout, URL: /.test(line)).trimStart().replace(/^\d+ /, '');

test('C2 parses only a trailing own URL and keeps selected text in payment evidence', () => {
  // E5 Safari T142 row 39 and E5c Firefox T100 row 61.
  for (const browser of ['safari', 'firefox']) {
    const row = checkoutRow(cart(browser));
    assert.equal(glideURLField(row)?.url, address);
    assert.equal(glideURLField(row.replace('URL: ', 'Value: ')), undefined);
    assert.equal(glideURLField(row.replace('Go to checkout', String.raw`Go to checkout, URL\: http://shop.invalid/cart`))?.url, address);
    assert.equal(glideURLField(row.replace('Go to checkout', 'Go to checkout, URL: http://shop.invalid/cart')), undefined);
    assert.equal(glideURLField(row.replace(', Secondary Actions:', ', Help: Pay, Secondary Actions:')), undefined);
    const selected = row.replace(', Secondary Actions:', ', Selected text: `Place order`, Secondary Actions:');
    assert.match(glideURLField(selected)?.words, /Place order/);
    assert.doesNotMatch(glideURLField(selected)?.words, /Secondary Actions/);
    assert.equal(glideURLField(row.replace(address, address + ',variant'))?.url, address + ',variant');
  }
});

test('C2 a backtick escaped by DriverTree cannot terminate Selected text', () => {
  const row = checkoutRow(cart());
  const suffix = ', Secondary Actions:';
  const selection = 'x\\` Place order';
  const valid = row.replace(suffix, ', Selected text: `' + selection + '`' + suffix);
  assert.match(glideURLField(valid)?.words, /Place order/);
  const malformed = row.replace(suffix, ', Selected text: `x\\`, Secondary Actions: Place order, Help:');
  assert.equal(glideURLField(malformed), undefined);
});

test('C2 keeps the engine Value exemption out of the Glide dialect', () => {
  const tree = cart().replace(`URL: ${address}`, `Value: ${address}`);
  assert.equal(enginePayment('click', [39], tree, { ...glide, treeFormat: undefined }), undefined);
  assert.equal(enginePayment('click', [39], tree, glide)?.why, 'none');
  assert.equal(enginePayment('click', [39], tree, glide)?.site, '127.0.0.1:5420');
});

const pageAddress = address.replace('/checkout/address', '/cart');

async function mutant(before, after, module = 'glide-checkout.mjs') {
  return productModule(module, source => {
    assert.equal(source.split(before).length, 2, before);
    return source.replace(before, after);
  });
}

const gatePayment = { ...glide, readComplete: true };
const gateMutant = (before, after) => mutant(before, after, 'payment-gate.mjs');
const follows = (gate, tree, number = 39, payment = gatePayment) => gate('click', [number], tree, payment) === undefined;

test('C4 the one gate scans the full target, descendants and two holder levels for prices and submit language', async () => {
  const tree = cart();
  const cases = [
    ['priced label', '39 link (collapsed) Go to checkout,', '39 link (collapsed) Checkout $14.00,'],
    ['plain decimal', '39 link (collapsed) Go to checkout,', '39 link (collapsed) Checkout 14.00,'],
    ['buy', 'Go to checkout, URL:', 'Buy now, URL:'],
    ['place order', 'Go to checkout, URL:', 'Place order, URL:'],
    ['complete', 'Go to checkout, URL:', 'Complete checkout, URL:'],
    ['descendant', '40 text (collapsed) Go to checkout,', '40 text (collapsed) Place order · $268.00,'],
    ['parent', '38 container (collapsed) Secondary Actions:', '38 container (collapsed) Place order · $268.00, Secondary Actions:'],
    ['grandparent', '16 container (collapsed) Secondary Actions:', '16 container (collapsed) Place order · $268.00, Secondary Actions:'],
    ['help', 'Go to checkout, URL:', 'Go to checkout, Help: Place order · $268.00, URL:'],
    ['value', 'Go to checkout, URL:', 'Go to checkout, Value: Place order · $268.00, URL:'],
    ['selection', `URL: ${address}, Secondary Actions:`, `URL: ${address}, Selected text: \`Place order\`, Secondary Actions:`],
  ];
  const changed = cases.map(([label, before, after]) => {
    assert.ok(tree.includes(before), label);
    return [label, tree.replace(before, after)];
  });
  assert.equal(follows(enginePayment, tree), true);
  for (const [label, variant] of changed) assert.equal(follows(enginePayment, variant), false, label);

  const [ownOnly, labelOnly, nameOnly, priceBlind] = await Promise.all([
    gateMutant('const lines = [row, ...inside, ...row.ancestors.slice(0, 2).filter(at => HOLDER.test(at.body))].map(wordsOf);',
      'const lines = [row].map(wordsOf);'),
    gateMutant("const wordsOf = row => tailor(own(row)?.words ?? row.body);", "const wordsOf = row => tailor(row.body.split(', ')[0]);"),
    gateMutant('if (paymentWords(other) || linkSubmit.test(other) || SUBMIT.test(other) || PAYS.test(other)) return;', ''),
    gateMutant('|| moneyFigures(lines).figures.length) return;', ') return;'),
  ]);
  for (const index of [5, 6, 7]) assert.ok(follows(ownOnly.enginePayment, changed[index][1]), changed[index][0]);
  for (const index of [8, 9, 10]) assert.ok(follows(labelOnly.enginePayment, changed[index][1]), changed[index][0]);
  for (const index of [2, 3, 4]) assert.ok(follows(nameOnly.enginePayment, changed[index][1]), changed[index][0]);
  for (const index of [0, 1]) assert.ok(follows(priceBlind.enginePayment, changed[index][1]), changed[index][0]);
});

test('C5 the one gate requires a complete root web area without a card field, frame or dialog', async () => {
  const tree = cart();
  // Nested area and Card number: firefox-checkout-luna rows 69 and 72. Dialog: firefox-checkout-sol's payment confirmation.
  // Indentation and row numbering come from Safari handoff T142.
  const cases = [
    ['card field', tree.replace('29 text (collapsed) $14.00', '29 text field (settable) Card number, Placeholder: 1234 1234 1234 1234')],
    ['card frame', tree.replace('38 container (collapsed)', '38 web area (collapsed) Description: Secure card payment,')],
    ['dialog', tree.replace('38 container (collapsed)', '38 dialog (collapsed)')],
    ['other dialog', tree.replace('41 toolbar', '41 dialog')],
    ['iframe', tree.replace('38 container (collapsed)', '38 web area (collapsed)')],
  ];
  assert.equal(follows(enginePayment, tree), true);
  for (const [label, variant] of cases) assert.equal(follows(enginePayment, variant), false, label);
  assert.equal(follows(enginePayment, tree, 39, { ...gatePayment, readComplete: false }), false);

  const [noCard, noModal, noArea, noComplete] = await Promise.all([
    gateMutant("CARD_FIELD.test(other.body) && CARD_WORDS.test(wordsOf(other))))) return;", 'false))) return;'),
    gateMutant('allRows.some(other => MODAL.test(other.body)) || ', ''),
    gateMutant('if (areas.length !== 1 || areas[0] !== pageRoot) return;', ''),
    gateMutant(' || payment.readComplete === false) return;', ') return;'),
  ]);
  // The page rule's own card evidence still stops this field; the wider list alone stops one the page rule misses.
  const wide = tree.replace('29 text (collapsed) $14.00', '29 text field (settable) Code, Placeholder: Security code');
  assert.equal(follows(enginePayment, wide), false);
  assert.ok(follows(noCard.enginePayment, wide));
  assert.ok(follows(noModal.enginePayment, cases[3][1]));
  assert.ok(follows(noArea.enginePayment, cases[4][1]));
  assert.ok(follows(noComplete.enginePayment, tree, 39, { ...gatePayment, readComplete: false }));
  // A card frame in another branch of the same page, which the nested-area clause alone doesn't see.
  const sibling = tree.replace('37 container (collapsed)', '37 web area (collapsed) Description: Secure card payment,');
  assert.equal(follows(enginePayment, sibling), false);
});

test('C3 the one gate refuses an address it cannot read as another http(s) document', () => {
  const tree = cart();
  for (const [label, href] of [
    ['same document', pageAddress], ['fragment', pageAddress + '#checkout'], ['non-web scheme', 'ftp://127.0.0.1:5420/checkout'],
    ['javascript', 'javascript:void(0)'], ['ambiguous authority', 'https://shop.invalid@elsewhere.invalid/checkout'],
    ['cut short', address + '...'], ['length limit', address + 'x'.repeat(16_384)], ['dot segments', address + '/../../cart'],
  ]) assert.equal(follows(enginePayment, tree.replace(address, href)), false, label);
  const unknownPage = tree.replace(`URL: ${pageAddress}, Secondary Actions:`, 'Secondary Actions:');
  assert.equal(follows(enginePayment, unknownPage), false, 'unknown page address');
  assert.equal(follows(enginePayment, tree.replace(address, address + ',standard#shipping')), true);
});

function arrived(tree, href = address) {
  return tree.replace(`URL: ${pageAddress}, Secondary Actions:`, `URL: ${href}, Secondary Actions:`)
    .replace(/^\t+\d+ link .*Go to checkout, URL: .*$/m, line => line.replace(/link .*Go to checkout, URL: \S+,/, 'text (collapsed) Sign in,'))
    .replace(/(\d+ text (?:\(collapsed\) )?)Go to checkout,/m, '$1Sign in,');
}

function payTree(price) {
  // Pay now is the button shape in firefox-checkout-sol. Keep the Safari
  // cart's row numbering and put the payment on the observed next document.
  return cart().replace(`URL: ${pageAddress}, Secondary Actions:`, `URL: ${address}, Secondary Actions:`)
    .replace(/39 link .*$/m, `39 button Pay now, Secondary Actions: show menu, AXScrollToVisible`)
    .replaceAll('$14.00', price);
}

async function relayCart(t, { browser = 'safari', tree = cart(browser), post = arrived(tree), complete = true,
  createRelay, createSafety, permissions, setting, paymentChoice } = {}) {
  const trace = [];
  const [, title, app] = /^Window: "([^"]+)", App: ([^.]+)\./.exec(tree);
  let h;
  h = await helperFixture(t, {
    window: { title, app, bundleId: browser === 'safari' ? 'com.apple.Safari' : 'org.mozilla.firefox' },
    completeReads: complete, createRelay, createSafety, permissions, paymentChoice,
    relayOptions: { clientHost: 'Claude Code', confirmPayments: setting ?? 'requested',
      trace: (kind, info) => { if (kind === 'checkout-link') trace.push(info); } },
    request(method, params, { window }) {
      if (method !== 'click' || !params.checkoutURL) return;
      if (typeof post === 'function') return post();
      if (post === '') return { window, delivery: 'sent-unverified', observation: 'unavailable' };
      h.setText(post);
    },
  });
  const read = async value => { h.setText(value); await h.acquire(); };
  await read(tree);
  let frameId = 0, bootstrap;
  async function frame(value) {
    const id = 'checkout-frame-' + ++frameId;
    const output = new Promise(resolve => h.streams[1].once('data', bytes => resolve(JSON.parse(bytes))));
    h.streams[0].write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: {
      name: 'turn_ended', _meta: { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) },
      arguments: { sleight_turbo: value },
    } }) + '\n');
    const reply = await output;
    assert.equal(reply.id, id);
    assert.equal(reply.result?.isError, false, JSON.stringify(reply));
    return reply.result;
  }
  const begin = async (text, turbo = false) => {
    const result = bootstrap ??= await frame({ event: 'bootstrap' });
    const { sleightTurbo } = JSON.parse(result.content[0].text);
    await frame({ ...sleightTurbo, event: 'begin', turn: 'checkout-' + frameId, text, origin: 'composer', turbo });
  };
  const action = (method, args) => h.safety.request(method, h.params(args), h.context());
  return { ...h, action, begin, read, trace };
}

test('C6 both recorded numbered checkout links reach the driver with a URL and force a following read', { timeout: 10000 }, async t => {
  for (const [browser, number] of [['safari', 39], ['firefox', 61]]) {
    const h = await relayCart(t, { browser });
    const result = await h.action('click', [number]);
    assert.equal(h.cards.length, 0);
    assert.equal(h.actions().length, 1);
    assert.equal(h.actions()[0].params.checkoutURL, address);
    assert.equal(h.actions()[0].params.read, 'full');
    assert.match(result.notices.join('\n'), /followed a checkout link, not a payment/i);
    assert.ok(h.trace.length > 0);
    assert.ok(h.trace.every(row => Object.keys(row).sort().join() === 'clause,count' &&
      Number.isInteger(row.clause) && Number.isInteger(row.count)));
  }
});

test('C6 a refused coordinate click names the stable numbered checkout link', { timeout: 10000 }, async t => {
  const tree = cart();
  for (const [browser, number] of [['safari', 42], ['firefox', 64]]) await t.test(browser, async t => {
    const h = await relayCart(t, { browser });
    await assert.rejects(h.action('click', [[200, 200]]), error => {
      assert.equal(error.code, 'PAYMENT_REQUIRED');
      assert.equal(error.delivery, 'not-sent');
      assert.ok(error.message.endsWith('click numbered element ' + number + '.'));
      assert.ok(Buffer.byteLength(error.message) <= 96);
      return true;
    });
    assert.equal(h.actions().length, 0);
  });

  // Reuse the recorded Shop link at row 10 to model a second checkout label.
  const ambiguous = await relayCart(t, { tree: tree.replace('10 link (collapsed) Shop, URL:', '10 link (collapsed) Checkout, URL:') });
  await assert.rejects(ambiguous.action('click', [[200, 200]]), error => {
    assert.equal(error.code, 'PAYMENT_REQUIRED');
    assert.doesNotMatch(error.message, /numbered element/);
    return true;
  });
  assert.equal(ambiguous.actions().length, 0);
});

test('C5 card field IDs stop the recorded Safari checkout link', { timeout: 20000 }, async t => {
  // Row 29 belongs to the Safari T142 cart. Model its field role on
  // firefox-checkout-luna row 72 and add the reviewer's ID variants.
  const withField = id => cart().replace('29 text (collapsed) $14.00', `29 text field (settable) Number, ID: ${id}`);
  for (const id of ['creditCardNumber', 'credit_card_number', 'cc-number', 'checkout_cc-number']) await t.test(id, async t => {
    const h = await relayCart(t, { tree: withField(id) });
    await assert.rejects(h.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
    assert.equal(h.actions().length, 0);
  });
  const ordinary = await relayCart(t, { tree: withField('quantity') });
  await ordinary.action('click', [39]);
  assert.equal(ordinary.actions().length, 1);
});

test('C6 every other checkout action retains the payment gate', { timeout: 20000 }, async t => {
  const tree = cart();
  const focused = tree + '\nThe focused UI element is 39 ' + checkoutRow(tree);
  const cases = [
    ['click', [39, { clickCount: 2 }], tree],
    ['click', [39, { mouseButton: 'right' }], tree],
    ['doubleClick', [39], tree],
    ['performSecondaryAction', [39, 'show menu'], tree],
    ['pressKey', ['Return'], focused],
    ['click', [[200, 200]], tree],
    ['drag', [40, 39], tree],
    ['click', [39], tree.replace('39 link (collapsed) Go to checkout, URL:', '39 button Checkout $14.00, URL:')],
    ['click', [39], tree.replace('Go to checkout, URL:', 'Place order, URL:')],
    ['click', [39], tree.replace('38 container (collapsed)', '38 dialog (collapsed)')],
    ['click', [39], tree.replace(`URL: ${address}`, 'Value: 127.0.0.1/checkout')],
    // gac1b1 (fae185442) admits the engine's Command-click shape, so it reaches the payment gate.
    ['click', [39, { key: 'super' }], tree],
  ];
  for (const [method, args, variant] of cases) {
    const h = await relayCart(t, { tree: variant });
    await assert.rejects(h.action(method, args), { code: 'PAYMENT_REQUIRED' }, JSON.stringify([method, args]));
    assert.equal(h.actions().length, 0);
  }
  const h = await relayCart(t);
  // Keys the click shape doesn't admit fail argument validation before the gate; nothing is sent. gpg1's
  // Command-click case (PAYMENT_REQUIRED) is in the gated list above.
  await assert.rejects(h.action('click', [39, { key: 'shift' }]), { code: 'INVALID_PARAMS' });
  await assert.rejects(h.action('click', [39, { key: 'unsupported' }]), { code: 'INVALID_PARAMS' });
  assert.equal(h.actions().length, 0);
  const point = cart() + '\nThe focused UI element is 39 ' + checkoutRow(cart());
  assert.equal(enginePayment('pressKey', ['Space'], point, glide), undefined);
  // The owner dropped the numbered-only and address-word rules (2026-11-21): one gate decides as on the engine path.
  for (const [method, args, variant] of [
    ['click', [{ focused: true }], focused.replace('39 link (collapsed)', '39 link (focused, collapsed)')],
    ['click', [39], tree.replace(address, address + '/pay')],
  ]) {
    const followed = await relayCart(t, { tree: variant, post: arrived(cart(), variant.includes('/pay,') ? address + '/pay' : address) });
    await followed.action(method, args);
    assert.equal(followed.actions().length, 1, JSON.stringify(args));
    assert.equal(followed.cards.length, 0);
  }
});

test('C7 a followed link neither names nor spends the one payment', { timeout: 20000 }, async t => {
  const unpriced = await relayCart(t);
  await unpriced.begin('Open checkout');
  await unpriced.action('click', [39]);
  unpriced.nextCell(); await unpriced.read(payTree('$268.00'));
  await assert.rejects(unpriced.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
  assert.equal(unpriced.cards.at(-1).why, 'none');

  for (const turbo of [false, true]) {
    const amount = await relayCart(t);
    await amount.begin('Pay $14.00 with the card', turbo);
    await amount.action('click', [39]);
    amount.nextCell(); await amount.read(payTree('$14.00'));
    await assert.rejects(amount.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
    assert.equal(amount.cards.at(-1).why, 'item');
  }

  const priced = await relayCart(t);
  await priced.begin('Pay $14.00 for the Fjord mug with the card');
  await priced.action('click', [39]);
  priced.nextCell(); await priced.read(payTree('$268.00'));
  await assert.rejects(priced.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
  assert.equal(priced.cards.at(-1).why, 'over');
  priced.nextCell(); await priced.read(payTree('$14.00'));
  await priced.action('click', [39]);
  await assert.rejects(priced.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
  assert.equal(priced.cards.at(-1).why, 'second');
  assert.equal(priced.actions().length, 2);
});

test('C8 uncertain checkout outcomes hold the next payment without blocking ordinary input', { timeout: 20000 }, async t => {
  const tree = cart();
  const orderPlaced = arrived(tree).replace('39 text (collapsed) Sign in', '39 text (collapsed) Order placed');
  for (const post of [tree, orderPlaced, '']) {
    const h = await relayCart(t, { post, setting: 'never' });
    await h.begin('Pay $14.00 for the Fjord mug with the card');
    const result = await h.action('click', [39]);
    assert.ok(result.notices.length);
    await h.read(tree);
    await h.action('click', [10]);
    assert.equal(h.actions().length, 2);
    h.nextCell(); await h.read(payTree('$14.00'));
    await assert.rejects(h.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
    assert.equal(h.cards.length, 1);
    h.nextCell();
    await h.begin('Pay $14.00 for the Fjord mug with the card');
    await h.read(payTree('$14.00'));
    await h.action('click', [39]);
    assert.equal(h.actions().length, 3);
  }
});

test('C8 order confirmation wording stops the batch and holds a later priced payment', { timeout: 20000 }, async t => {
  const tree = cart();
  const confirmations = [
    'Payment successful', 'PAYMENT COMPLETE', 'Thanks for your purchase',
    'Thank you for your order', 'Order confirmed', 'Order #123 confirmed',
    'ORDER NUMBER 123', 'Receipt', 'Purchase complete', 'Payment received',
    'Order confirmation', 'Your order is on its way', 'You have paid $14.00',
    'Your purchase is complete', 'Order received', 'Order placed',
  ];
  for (const confirmation of confirmations) await t.test(confirmation, async t => {
    // Put confirmation text in the Safari handoff's existing row 39 text shape.
    const post = arrived(tree).replace('39 text (collapsed) Sign in', () => `39 text (collapsed) ${confirmation}`);
    const h = await relayCart(t, { post });
    await h.begin('Pay $14.00 for the Fjord mug with the card');
    const result = await h.action('click', [39]);
    assert.ok(result.notices.includes(checkout.GLIDE_CHECKOUT_NOTICES.placed));
    h.nextCell(); await h.read(payTree('$14.00'));
    await assert.rejects(h.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
    assert.equal(h.cards.length, 1);
    assert.equal(h.actions().length, 1);
  });
});

test('C8 the old confirmation words miss a changed document with payment success', async () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/glide-checkout.mjs', import.meta.url), 'utf8');
  const oldWords = String.raw`const orderPlaced = /\b(?:order (?:has been |was |is )?(?:placed|confirmed|complete(?:d)?)|thank you for (?:your|the) order|purchase (?:complete|confirmed))\b/i;`;
  const oldList = await mutant(source.match(/^const orderPlaced = .*;$/m)[0], oldWords);
  const text = arrived(cart()).replace('39 text (collapsed) Sign in', '39 text (collapsed) Payment successful');
  const result = { text, truncated: false };
  assert.equal(checkout.glideCheckoutOutcome(result, pageAddress), 'placed');
  assert.equal(oldList.glideCheckoutOutcome(result, pageAddress), 'followed');
});

test('C8 a thrown checkout with possible delivery holds the next priced payment', { timeout: 10000 }, async t => {
  const verify = async createSafety => {
    const h = await relayCart(t, { createSafety, post() {
      throw Object.assign(Error('Fixture checkout read failed'), { code: 'ACTION_UNCONFIRMED', delivery: 'sent-unverified' });
    } });
    await h.begin('Pay $14.00 for the Fjord mug with the card');
    let message;
    await assert.rejects(h.action('click', [39]), error => {
      assert.equal(error.code, 'ACTION_UNCONFIRMED');
      assert.equal(error.delivery, 'sent-unverified');
      message = error.message;
      return true;
    });
    h.nextCell(); await h.read(payTree('$14.00'));
    await assert.rejects(h.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
    assert.ok(message.includes(checkout.GLIDE_CHECKOUT_NOTICES.unknown));
    assert.equal(h.cards.length, 1);
    assert.equal(h.actions().length, 1);
  };
  await verify();
  const skippedCatch = await mutant("if (checkout && error.delivery !== 'not-sent') {", 'if (false) {', 'mac-safety.mjs');
  await assert.rejects(verify(skippedCatch.createMacSafety), { code: 'ERR_ASSERTION', message: /Missing expected rejection/ });
});

test('C8 suspicions from a dispatched click do not cross into a newer message', { timeout: 10000 }, async t => {
  const verify = async createRelay => {
    let h;
    // Begin the priced message while the first message's dispatch is still
    // awaiting its unchanged-document result from the fixture driver.
    h = await relayCart(t, { createRelay, post: () => h.begin('Pay $14.00 for the Fjord mug with the card') });
    await h.begin('Open checkout');
    const result = await h.action('click', [39]);
    assert.ok(result.notices.includes(checkout.GLIDE_CHECKOUT_NOTICES.unchanged));
    h.nextCell(); await h.read(payTree('$14.00'));
    await h.action('click', [39]);
    assert.equal(h.cards.length, 0);
    assert.equal(h.actions().length, 2);
  };
  await verify();
  const currentEpoch = await mutant('paymentMessages.suspiciousCheckout(checkout.epoch);',
    'paymentMessages.suspiciousCheckout(paymentMessages.checkoutEpoch());', 'relay.mjs');
  await assert.rejects(verify(currentEpoch.createRelay), { code: 'PAYMENT_REQUIRED' });
});

test('C7 a mutant that spends the payment on the link rejects the later matching amount', { timeout: 10000 }, async t => {
  const { createRelay } = await productModule('relay.mjs', source => source.replace(
    'if (paid?.allowed) paymentMessages.paid(paid);',
    "if (checkout) paymentMessages.paid({ control: 'link', payment: true });\n          if (paid?.allowed) paymentMessages.paid(paid);"));
  const h = await relayCart(t, { createRelay });
  await h.begin('Pay $14.00 for the Fjord mug with the card');
  await h.action('click', [39]);
  h.nextCell(); await h.read(payTree('$14.00'));
  await assert.rejects(h.action('click', [39]), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.cards.at(-1).why, 'second');
});

test('C8 a mutant that reports every posted link as followed never holds the next payment', { timeout: 10000 }, async t => {
  const { createRelay } = await productModule('relay.mjs', source => source.replace(
    'const outcome = glideCheckoutOutcome(result, checkout.page);', "const outcome = 'followed';"));
  const tree = cart(), placed = arrived(tree).replace('39 text (collapsed) Sign in', '39 text (collapsed) Order placed');
  for (const post of [tree, placed]) {
    const h = await relayCart(t, { createRelay, post });
    await h.begin('Pay $14.00 for the Fjord mug with the card');
    const result = await h.action('click', [39]);
    assert.doesNotMatch(result.notices.join('\n'), /batch stopped/i);
    h.nextCell(); await h.read(payTree('$14.00'));
    await h.action('click', [39]);
    assert.equal(h.cards.length, 0);
  }
});
