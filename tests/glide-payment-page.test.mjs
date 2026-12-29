// A yes on Glide's payment card lives inside its own call: after Allow the window is read again, and the original step goes
// out at once on the same page, or not at all. The relay, the payment gate, the comparison and the safety layer are real. The
// Mac helper is in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { helperInspection } from '../plugins/sleight/lib/repl/helpers.mjs';
import { samePaymentPage } from '../plugins/sleight/lib/glide-payment-page.mjs';
import { glide, page } from './fixtures/gpay6-glide.mjs';

const plain = (price = '$49.00', more = '') => page('button Pay now', price) + more;
const CHANGED = step => `PAYMENT_REQUIRED: The page changed before ${step} could go out, so it was not sent: read the window, then send the step again. sleight may ask the user again.`;
const MANUAL = step => `PAYMENT_REQUIRED: The page keeps changing, so ${step} was not sent. Ask the user to click it themselves.`;
const refused = (call, message) => assert.rejects(call, error => {
  assert.equal(error.message, message); assert.equal(error.delivery, 'not-sent'); return true;
});

// during: what happens while the card is open. read: changes the helper's reply to the read after the yes. scroll: the page the
// helper shows after it scrolled the control into view.
async function shop(t, { message = 'Order.', text = plain(), answers = [], during, read, scroll, native } = {}) {
  const asked = [], sent = [];
  let looking = false;
  const h = await glide(t, {
    paymentCard: { async ask(card) { asked.push(card.why); await during?.(h); looking = true; return answers.shift() ?? 'once'; } },
    async request(method, params, state, controls) {
      if (method === 'getAXState' && looking) { looking = false; return read?.(h, state); }
      if (!['click', 'pressKey', 'typeText', 'performSecondaryAction'].includes(method)) return;
      if (scroll) await controls.beforeInput({ text: scroll(state.text), readId: state.readId + 1, window: state.window, truncated: false,
        checkpointReason: 'own-reveal' });
      const reply = native?.(method, params);
      if (reply instanceof Error) throw reply;
      sent.push([params.args[0], params.readId]);
      return { window: state.window, delivery: 'sent-unverified', ...reply };
    },
  });
  await h.begin(message);
  await h.read(text);
  return Object.assign(h, { asked, sent, step: (method, args) => h.safety.request(method, h.params(args), h.context()),
    async next(now = text) { h.nextCell(); await h.read(now); } });
}
const counts = h => [h.asked.length, h.sent.length];

test('a yes sends the original step once, on the page read after it', async t => {
  const h = await shop(t), before = h.params().readId;
  await h.click();
  assert.deepEqual(counts(h), [1, 1]);
  assert.ok(h.sent[0][1] > before, 'with the fresh read');
  await h.next(); await h.click();
  assert.deepEqual(counts(h), [2, 2], 'the next payment asks for itself');
});

const groups = (first, second) => ['Window: "Checkout", App: Safari.', '0 standard window Checkout', '\t1 web area Checkout, URL: https://shop.test/cart',
  '\t\t2 container', '\t\t\t3 text ' + first, '\t\t\t4 button Pay now', '\t\t5 container', '\t\t\t6 text ' + second, '\t\t\t7 button Pay now'].join('\n');
const framed = total => ['Window: "Checkout", App: Safari.', '0 standard window Checkout', '\t1 web area Checkout, URL: https://shop.test/cart',
  '\t\t2 text Total ' + total, '\t\t3 container', '\t\t\t4 web area Card payment, URL: https://pay.test/frame', '\t\t\t\t5 text field Card number',
  '\t\t\t\t6 button Pay now'].join('\n');
const inSheet = total => ['Window: "Checkout", App: Safari.', '0 standard window Checkout', '\t1 sheet Order', '\t\t2 text Total ' + total,
  '\t\t3 web area Payment, URL: https://pay.test/frame', '\t\t\t4 text field Card number', '\t\t\t5 button Pay now'].join('\n');
for (const [name, before, after, control = 2] of [
  ['the price', plain(), plain('$79.00')],
  ['the item at the same price', plain('$12.00', '\n\t\t4 text Red mug'), plain('$12.00', '\n\t\t4 text Blue mug')],
  ['the order in the address', plain(), plain().replace('/cart', '/cart?order=456')],
  ['the site', plain(), plain().replace('shop.test', 'other.test')],
  ['a new price', plain(), plain('$49.00', '\n\t\t4 text Tip $5.00')],
  ['a total that is still loading', plain(), page('button Pay now')],
  ['two equal buttons whose groups swap', groups('Red mug $12.00', 'Blue mug $90.00'), groups('Blue mug $90.00', 'Red mug $12.00'), 4],
  ['a total in the sheet around the web page', inSheet('$49.00'), inSheet('$79.00'), 5],
  ['a total outside the payment frame', framed('$49.00'), framed('$79.00'), 6],
  ['the row number', plain(), plain().replace('\t\t2 button Pay now\n\t\t3 text', '\t\t2 text Free returns\n\t\t3 button Pay now\n\t\t4 text')],
  ['a price split over rows', page('button Pay now') + '\n\t\t3 text $\n\t\t4 text 49', page('button Pay now') + '\n\t\t3 text $\n\t\t4 text 79'],
  ['a quantity', plain('$49.00', '\n\t\t4 text Qty 1'), plain('$49.00', '\n\t\t4 text Qty 9')],
  ['a card ending', plain('$49.00', '\n\t\t4 text Visa ending in 4444'), plain('$49.00', '\n\t\t4 text Visa ending in 1111')],
  ['a delivery date', plain('$49.00', '\n\t\t4 text Arrives Dec 24'), plain('$49.00', '\n\t\t4 text Arrives Dec 31')],
  ['the number of guests', plain('$49.00', '\n\t\t4 text 2 adults'), plain('$49.00', '\n\t\t4 text 4 adults')],
  ['a countdown split into bare numbers', plain('$49.00', '\n\t\t4 text 9\n\t\t5 text :\n\t\t6 text 32'), plain('$49.00', '\n\t\t4 text 9\n\t\t5 text :\n\t\t6 text 07')],
  ['a later appointment', plain('$49.00', '\n\t\t4 text Table at 19:00'), plain('$49.00', '\n\t\t4 text Table at 21:00')],
  ['a clock that jumps', plain('$49.00', '\n\t\t4 text Table at 21:00'), plain('$49.00', '\n\t\t4 text Table at 12:00')],
  ['a time in a field', plain('$49.00', '\n\t\t4 text field Pickup, Value: 9:32'), plain('$49.00', '\n\t\t4 text field Pickup, Value: 9:31')],
  ['a clock in a row with a price', plain('$49.00', '\n\t\t4 text $5.00 off for 9:32'), plain('$49.00', '\n\t\t4 text $5.00 off for 9:31')],
  ['how often it is billed', plain('$49.00', '\n\t\t4 text Billed every 2 minutes'), plain('$49.00', '\n\t\t4 text Billed every 30 seconds')],
  ['a length in metres', plain('$49.00', '\n\t\t4 text Cable 5 m'), plain('$49.00', '\n\t\t4 text Cable 3 m')],
  ['a number of shirts in size S', plain('$49.00', '\n\t\t4 text Shirt 2 S'), plain('$49.00', '\n\t\t4 text Shirt 1 S')],
  ['two clocks that cancel each other out', plain('$49.00', '\n\t\t4 text Court 10:00 to 12:00'), plain('$49.00', '\n\t\t4 text Court 9:00 to 13:00')],
  ['a donation slider', plain('$49.00', '\n\t\t4 slider Donation, Value: 5'), plain('$49.00', '\n\t\t4 slider Donation, Value: 9')],
  ['a house number', plain('$49.00', '\n\t\t4 text field Address, Value: 47 Juniper Court'), plain('$49.00', '\n\t\t4 text field Address, Value: 74 Juniper Court')],
  ['a selected option', plain('$49.00', '\n\t\t4 radio button Overnight'), plain('$49.00', '\n\t\t4 radio button (selected) Overnight')],
]) test('changed while the card was open, nothing is sent: ' + name, async t => {
  const h = await shop(t, { text: before, during: h => h.setText(after) });
  await refused(h.click(control), CHANGED(`click(${control})`));
  assert.deepEqual(counts(h), [1, 0]);
});

for (const [name, before, after] of [
  ['a countdown', '\n\t\t4 text Reserved for 9:32', '\n\t\t4 text Reserved for 9:07'],
  ['a countdown that loses a digit', '\n\t\t4 text Reserved for 10:00', '\n\t\t4 text Reserved for 9:59'],
  ['a countdown with hours', '\n\t\t4 text Offer ends in 1:09:32', '\n\t\t4 text Offer ends in 1:08:51'],
  ['a countdown in letters', '\n\t\t4 text Ends in 9m 32s', '\n\t\t4 text Ends in 8m 58s'],
  ['a countdown in spaced letters', '\n\t\t4 text Ends in 9 m 32 s', '\n\t\t4 text Ends in 8 m 58 s'],
  ['a countdown in words', '\n\t\t4 text 9 minutes 3 seconds left', '\n\t\t4 text 8 minutes 58 seconds left'],
  ['a progress bar', '\n\t\t4 progress indicator Loading, Value: 0.41', '\n\t\t4 progress indicator Loading, Value: 0.87'],
  ['the focus', '\n\t\t4 text field (focused, settable) Promo code', '\n\t\t4 text field (settable) Promo code'],
]) test('no reason to stop a purchase: ' + name, async t => {
  const h = await shop(t, { text: plain('$49.00', before), during: h => h.setText(plain('$49.00', after)) });
  await h.click();
  assert.deepEqual(counts(h), [1, 1]);
});

test('an incomplete read after the yes, or another window, sends nothing', async t => {
  for (const change of [{ truncated: true }, { truncated: false, incompleteSubtrees: [{ reason: 'unreadable', count: 1, rows: [] }] }, { window: { windowId: '999' } }]) {
    const h = await shop(t, { read: (h, { window, text, readId }) => ({ text, readId: readId + 1, truncated: false, ...change, window: { ...window, ...change.window } }) });
    await refused(h.click(), CHANGED('click(2)'));
    assert.deepEqual(counts(h), [1, 0]);
  }
});

test('a failed read after the yes counts as not sent', async t => {
  const h = await shop(t, { read() { throw Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE' }); } });
  await assert.rejects(h.click(), { code: 'AX_UNAVAILABLE', delivery: 'not-sent' });
  assert.equal(h.sent.length, 0);
});

for (const [name, end] of [['Stop', h => h.safety.cancelPending()], ['the turn\'s end', h => { h.safety.endTurn(); }]])
  test(name + ' during the read after the yes sends nothing', async t => {
    const h = await shop(t, { read: end });
    await assert.rejects(h.click(), { code: 'REPL_CELL_ENDED' });
    assert.equal(h.sent.length, 0);
  });

test('after the second changed page in one message the person clicks, with no further card', async t => {
  let price = 50;
  const h = await shop(t, { during: h => h.setText(plain('$' + price++ + '.00')) });
  await refused(h.click(), CHANGED('click(2)'));
  await h.next(); await refused(h.click(), MANUAL('click(2)'));
  await h.next(); await refused(h.click(), MANUAL('click(2)'));
  assert.deepEqual(counts(h), [2, 0]);
  await h.begin('Order.'); await h.next();
  await refused(h.click(), CHANGED('click(2)'));
  assert.equal(h.asked.length, 3, 'a new message starts again');
});

test('a pay button below the fold: one card, and none for a named payment', async t => {
  for (const [message, cards] of [['Order.', 1], ['Pay $49.00.', 1], ['Pay $49.00 for the mug.', 0]]) {
    const h = await shop(t, { message, text: plain('Mug $49.00'), scroll: text => text });
    await h.click();
    assert.deepEqual(counts(h), [cards, 1], message);
    const changed = await shop(t, { message, text: plain('Mug $49.00'), scroll: () => plain('Mug $79.00') });
    await refused(changed.click(), CHANGED('click(2)'));
    assert.deepEqual(counts(changed), [cards, 0], message + ' and a new price after the scroll');
  }
});

test('a resumed Return behind one of Chrome\'s own windows goes out on the same page only, also once that window has closed', async t => {
  const focused = '\nThe focused UI element is 2 button Pay now', bubble = '\n\t4 dialog Save password?\n\t\t5 button Never\n\t\t6 button Save';
  for (const [name, then, sent] of [['the same', plain() + bubble + focused, 1], ['closed', plain() + focused, 1], ['another price', plain('$79.00') + bubble + focused, 0]]) {
    const h = await shop(t, { text: plain() + bubble + focused, scroll: () => then });
    if (sent) await h.step('pressKey', ['Return']); else await refused(h.step('pressKey', ['Return']), CHANGED('pressKey("Return")'));
    assert.deepEqual(counts(h), [1, sent], name);
  }
});

test('a purchase sheet in a native app, without a site: one card, one click', async t => {
  const app = 'Window: "Checkout", App: Safari.\n0 standard window Checkout\n\t1 sheet Buy\n\t\t2 button Buy for $12.00\n\t\t3 text Red mug';
  const h = await shop(t, { text: app });
  await h.click();
  assert.deepEqual(counts(h), [1, 1]);
  const moved = await shop(t, { text: app, during: h => h.setText(app.replace('$12.00', '$90.00')) });
  await refused(moved.click(), CHANGED('click(2)'));
});

test('the window behind a sheet or dialog of a native app counts too, with and without a web view, by click and by Return', async t => {
  for (const view of ['', '\n\t6 web area Receipt, URL: https://bank.test/receipt\n\t\t7 text Thank you']) for (const kind of ['sheet', 'dialog', 'alert']) for (const [method, args] of [['click', [5]], ['pressKey', ['Return']]]) {
    const app = to => `Window: "Checkout", App: Safari.\n0 standard window Checkout\n\t1 text Send to ${to}\n\t2 ${kind} Confirm\n\t\t3 text Pay $49.00 now?\n\t\t4 button Cancel\n\t\t5 button Pay${view}\nThe focused UI element is 5 button Pay`;
    const same = await shop(t, { text: app('Anna') });
    await same.step(method, args); assert.deepEqual(counts(same), [1, 1], kind + method + view);
    const other = await shop(t, { text: app('Anna'), during: h => h.setText(app('Bob')) });
    await assert.rejects(other.step(method, args), /PAYMENT_REQUIRED: The page changed/, kind + method + view); assert.deepEqual(counts(other), [1, 0], kind + method + view);
  }
});

test('the page\'s own sheet after a paid click: one card for the same readable amount, its own card without one', async t => {
  for (const [button, question, cards] of [['Pay $49.00', 'Pay $49.00 now?', 1], ['Pay 490 kr', 'Pay 900 kr now?', 2], ['Pay now', 'Pay now?', 2]])
    for (const [method, args] of [['click', [7]], ['pressKey', ['Return']], ['pressKey', ['space']]]) {
      const cart = page('button ' + button) + '\n\t\t3 text field Card number', h = await shop(t, { text: cart, answers: ['once', 'cancel'] });
      await h.click(); assert.deepEqual(counts(h), [1, 1]);
      await h.next(cart + `\n\t4 sheet shop.test\n\t\t5 text ${question}\n\t\t6 button Cancel\n\t\t7 button OK\nThe focused UI element is 7 button OK`);
      if (cards === 1) await h.step(method, args); else await assert.rejects(h.step(method, args), /PAYMENT_REQUIRED/, question + args);
      assert.deepEqual(counts(h), cards === 1 ? [1, 2] : [2, 1], question + args);
    }
});

test('a key for the page\'s own sheet after a payment goes nowhere once the person has closed it', async t => {
  const focus = row => `\nThe focused UI element is ${row}`, sheet = plain() + '\n\t4 sheet shop.test\n\t\t5 text Payment of $49.00 received\n\t\t6 button OK' + focus('6 button OK');
  for (const key of ['Return', 'space']) {
    const h = await shop(t);
    await h.click(); assert.deepEqual(counts(h), [1, 1]);
    await h.next(sheet); h.setText(plain() + focus('2 button Pay now'));
    await refused(h.step('pressKey', [key]), CHANGED(`pressKey("${key}")`)); assert.deepEqual(counts(h), [1, 1], 'the page\'s Pay button is not pressed again');
    await h.next(sheet); await h.step('pressKey', [key]); assert.deepEqual(counts(h), [1, 2], 'the sheet that is still open takes the key');
  }
});

test('a yes at a helper\'s inspection is used by its own step, after a fresh read', async t => {
  const h = await shop(t), step = { ...h.context(), helper: 'pickFromList' };
  const run = async () => {
    await h.inspect(helperInspection('pickFromList', 'click', h.params([2])));
    return h.safety.request('click', h.params([2]), step);
  };
  await run();
  assert.deepEqual(counts(h), [1, 1]);
  const c = await shop(t);
  await c.inspect(helperInspection('pickFromList', 'click', c.params([2])));
  c.setText(plain('$79.00'));
  await refused(c.safety.request('click', c.params([2]), { ...c.context(), helper: 'pickFromList' }), CHANGED('click(2)'));
  assert.deepEqual(counts(c), [1, 0]);
});

test('a payment takes one press, with or without a price in the message', async t => {
  const focused = role => plain('$49.00', '\n\t\t4 text field Card number') + '\nThe focused UI element is ' + role;
  const field = focused('4 text field Card number'), button = focused('2 button Pay now');
  const twice = step => `PAYMENT_REQUIRED: ${step} presses more than once, and a payment takes a single click, so it was not sent.`;
  const typed = 'PAYMENT_REQUIRED: typeText() types and presses in one step, so it was not sent: type the text first, read the window, then press Return.';
  for (const message of ['Order.', 'Pay $49.00.']) for (const [method, args, text, said] of [
    ['doubleClick', [2], plain(), twice('doubleClick(2)')], ['click', [2, { clickCount: 2 }], plain(), twice('click(2)')], ['click', [2, { clickCount: 3 }], plain(), twice('click(2)')],
    ['typeText', ['\r\n'], field, typed], ['typeText', ['123\n'], field, typed], ['typeText', ['John Smith\n'], field, typed],
    ['typeText', [' \n'], button, typed], ['typeText', ['  '], button, typed],
  ]) {
    const h = await shop(t, { message, text });
    await refused(h.step(method, args), said);
    assert.deepEqual(counts(h), [0, 0]);
  }
  for (const [press, text] of [['\n', field], ['\r', field], [' ', button]]) {
    const one = await shop(t, { text });
    await one.step('typeText', [press]);
    assert.deepEqual(counts(one), [1, 1], JSON.stringify(press));
  }
});

test('a page that changes and comes back doesn\'t revive the yes in the same call', async t => {
  const h = await shop(t, { during: h => h.setText(plain('$79.00')) });
  await refused(h.click(), CHANGED('click(2)'));
  h.setText(plain());
  await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  assert.deepEqual(counts(h), [1, 0]);
});

const confirm = plain('Mug $49.00', '\n\t4 dialog\n\t\t5 text Pay $49.00 now?\n\t\t6 button OK');
test('the browser\'s own confirm follows a payment in the same window that went out', async t => {
  const paid = async (options, between = () => {}, pay = h => h.click()) => {
    const h = await shop(t, { message: 'Pay $49.00 for the mug.', text: plain('Mug $49.00'), ...options });
    await pay(h).catch(() => {});
    between(h); await h.next(confirm); await h.click(6).catch(() => {});
    return h.asked;
  };
  assert.deepEqual(await paid(), []);
  assert.deepEqual(await paid({}, h => h.patch({ windowId: '102' })), ['second'], 'another window');
  for (const delivery of ['not-sent', 'unknown']) {
    let failures = 1;
    assert.deepEqual(await paid({ native: () => failures-- > 0 ? Object.assign(Error('X'), { code: 'STALE_ELEMENT', delivery }) : undefined }), ['second'], delivery);
    let replies = 1;
    assert.deepEqual(await paid({ native: () => replies-- > 0 ? { delivery } : undefined }), ['second'], 'a reply that says ' + delivery);
  }
  const field = plain('Mug $49.00', '\n\t\t4 text field Card number') + '\nThe focused UI element is 4 text field Card number';
  const typed = charactersDelivered => paid({ text: field, native: method => method === 'typeText' ? { charactersDelivered } : undefined }, undefined,
    h => h.step('typeText', ['\n']));
  assert.deepEqual(await typed(1), []);
  assert.deepEqual(await typed(0), ['second'], 'a Return that never went out');
});

test('no and no answer: nothing is sent', async t => {
  for (const [answer, message] of [['cancel', /The user declined this\. Stop and tell them/], ['unanswered', /No answer came on sleight's card, so click\(2\) was not sent/]]) {
    const h = await shop(t, { answers: [answer] });
    await assert.rejects(h.click(), message);
    assert.deepEqual(counts(h), [1, 0]);
  }
});

test('rows compare by what they show', () => {
  const base = plain('$49.00', '\n\t\t4 text Only 3 left');
  assert.equal(samePaymentPage(base, base.replace('Only 3', 'Only 2'), [2]), false);
  assert.equal(samePaymentPage(base, base, [2]), true);
  assert.equal(samePaymentPage(base, base.replace('Only 3 left', 'Sold out'), [2]), false);
  assert.equal(samePaymentPage(base, base.replace('Window: "Checkout"', 'Window: "(1) Checkout"').replace('window Checkout', 'window (1) Checkout'), [2]), true, 'outside the page');
  assert.equal(samePaymentPage(base, 'garbage', [2]), false);
  const focus = n => base + `\nThe focused UI element is ${n} x`;
  assert.equal(samePaymentPage(focus(2), focus(2), ['Return']), true);
  assert.equal(samePaymentPage(focus(2), focus(4), ['Return']), false);
});
