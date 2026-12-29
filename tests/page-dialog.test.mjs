import { readNumbers } from './fixtures/row-addresses.mjs';
// Chrome's own confirm() and prompt() and the payment question. The tree is the live one of 2026-12-25 11:57Z (night/
// dialog1-probe.sh.log): the dialog stands inside the window's container, after the tabs, prints as a container, and the read
// still calls the page's button focused. The driver gives its number beside the read. The runtime, relay and card code are
// real. The helper and the card's window are in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const options = { skip: replWorkerSkip, timeout: 20000 };
const own = '127.0.0.1:60689 meldet';
// dialog: the words of the open question, or undefined. focus: the page button the read names, or false. bubble: the buttons of one
// of Chrome's own windows, listed before the question.
const tree = ({ dialog, title = own, yes = 'OK', no = 'Cancel', memory = '18.1', button = 'Pay $49.00', focus = 'Pay|Continue', item = 'Red mug', third = 'button (collapsed) Buy as a gift for $49.00', bubble } = {}) => {
  let count = 0;
  const rows = ['standard window Draft', '\tcontainer Draft', '\t\tcontainer', '\t\t\tbutton Reload, Description: Reload', '\t\tweb area (collapsed) Shop, URL: https://shop.test/cart',
    '\t\t\ttext ' + item, `\t\t\tbutton (collapsed) ${button}`, '\t\t\t' + third, '\t\tcontainer', `\t\t\ttab (selected) Shop - Memory usage - ${memory} MB`, '\t\t\t\tbutton Close, Description: Close',
    ...bubble ? ['\t\tcontainer Save password?', '\t\t\ttext shop.test', ...bubble.map(label => '\t\t\tbutton ' + label)] : [],
    ...dialog === undefined ? [] : [`\t\tcontainer ${title}`, '\t\t\tcontainer', '\t\t\t\tcontainer', '\t\t\t\t\tcontainer', `\t\t\t\t\t\theading ${title}, Description: ${title}`, '\t\t\t\t\tcontainer', '\t\t\t\t\t\tscroll area', `\t\t\t\t\t\t\ttext ${dialog}`,
      '\t\t\t\t\t\tcontainer', ...no ? [`\t\t\t\t\t\t\tbutton ${no}, Description: ${no}`] : [], `\t\t\t\t\t\t\tbutton ${yes}, Description: ${yes}`],
    '\tclose button', '\tminimize button'].map(row => row.replace(/^\t*/, tabs => tabs + count++ + ' '))
    .map(row => focus && new RegExp(`^\\t+\\d+ button \\(collapsed\\) (?:${focus})`).test(row) ? row.replace('(collapsed)', '(focused, collapsed)') : row);
  const focused = focus && rows.find(row => row.includes('focused'))?.trim();
  return { text: ['Window: "Draft", App: TextEdit.', ...rows, ...focused ? ['The focused UI element is ' + focused] : []].join('\n'),
    pageDialogs: rows.filter(row => row.endsWith('container ' + title) || row.endsWith('container Save password?')).map(row => Number(/^\t*(\d+)/.exec(row)[1])),
    number: label => Number(/^\t*(\d+)/.exec(rows.findLast(row => /\d+ button/.test(row) && row.includes(label)))[1]) };
};
async function shop(t) {
  const cards = [], sent = [], state = {};
  let reads = 0;
  const f = await parityRuntime(t, {
    paymentCardFactory: given => createPaymentCard({ ...given, open: async () => ({
      present(id, _data, _choices, deliver) { cards.push(choice => deliver({ id, choice, person: true })); },
      dismiss() {}, authenticate: event => event.person === true, close() {},
    }) }),
    nativeRequest(method, params, window) {
      if (method === 'getAXState') { const { text, pageDialogs } = tree(state.shown); return { window, readId: ++reads, truncated: false, text, ...pageDialogs.length ? { pageDialogs } : {} }; }
      if (['click', 'pressKey'].includes(method)) { sent.push(params.args[0]); Object.assign(state, state.after); return { window, delivery: 'sent-unverified' }; }
    } });
  const js = async code => (await f.call('js', { code, timeout_ms: 8000 })).result;
  await js('var app = await cua.getApp("TextEdit");');
  return { cards, sent, state,
    // since: what the window shows by the time the step comes, after Claude's read.
    async act(what, shown, since = shown) { state.shown = shown; await js(readNumbers); state.shown = since; return js(['Return', 'space', 'Escape'].includes(what) ? `await app.pressKey("${what}");` : `await app.click(nums[${tree(shown).number(what)}]);`); },
    async card(count) { for (let i = 0; i < 400 && cards.length < count; i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(cards.length, count, 'cards'); } };
}
const PAY = 'Pay $49.00 now?', calm = { button: 'Continue' };

test('OK, Return and Space on a question about a payment ask first, and a no sends nothing', options, async t => {
  const f = await shop(t);
  for (const [i, what] of ['OK', 'Return', 'space'].entries()) {
    const reply = f.act(what, { ...calm, dialog: PAY }); await f.card(i + 1); f.cards[i]('cancel');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/, what);
  }
  assert.deepEqual(f.sent, []);
});

test('a yes sends the one press while the tab\'s memory figure ticks, and not on a question that changed', options, async t => {
  const f = await shop(t);
  for (const [i, what] of ['OK', 'Return'].entries()) {
    const yes = f.act(what, { ...calm, dialog: PAY }); await f.card(2 * i + 1); f.state.shown = { ...calm, dialog: PAY, memory: '19.4' }; f.cards[2 * i]('once');
    assert.equal((await yes).isError, false, plain(await yes)); assert.equal(f.sent.length, i + 1);
    const no = f.act(what, { ...calm, dialog: PAY }); await f.card(2 * i + 2); f.state.shown = { ...calm, dialog: 'Pay $90.00 now?' }; f.cards[2 * i + 1]('once');
    assert.match(plain(await no), /PAYMENT_REQUIRED/); assert.equal(f.sent.length, i + 1);
  }
});

test('Escape, Cancel, a question without a payment and Chrome\'s own bubbles never ask', options, async t => {
  const f = await shop(t);
  for (const [what, shown] of [['Escape', { dialog: PAY }], ['Cancel', { dialog: PAY }], ['OK', { dialog: 'Keep the draft?' }], ['Return', { ...calm, dialog: 'Keep the draft?' }],
    ['Save', { dialog: 'shop.test', title: 'Save password?', yes: 'Save', no: 'Never' }], ['Save', { dialog: 'Visa 4242', title: 'Save card?', yes: 'Save', no: 'No thanks' }]])
    assert.equal((await f.act(what, shown)).isError, false, what + JSON.stringify(shown));
  assert.equal(f.sent.length, 6); assert.equal(f.cards.length, 0);
});

test('a focused Pay button of the page still asks on Return behind one of Chrome\'s bubbles', options, async t => {
  const f = await shop(t), reply = f.act('Return', { dialog: 'shop.test', title: 'Save password?', yes: 'Save', no: 'Never' });
  await f.card(1); f.cards[0]('cancel'); assert.match(plain(await reply), /PAYMENT_REQUIRED/); assert.deepEqual(f.sent, []);
});

test('the page behind counts too: another item under the card stops a click on OK and a Return on the page', options, async t => {
  const f = await shop(t);
  for (const [i, [what, shown]] of [['OK', { ...calm, dialog: PAY }], ['Return', { dialog: 'shop.test', title: 'Save password?', yes: 'Save', no: 'Never' }]].entries()) {
    const reply = f.act(what, shown); await f.card(i + 1); f.state.shown = { ...shown, item: 'Blue mug, $90.00' }; f.cards[i]('once');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/, what);
  }
  assert.deepEqual(f.sent, []);
});

// Chrome's own window stays open beside the page's focused Pay button, and Return is a press on that button.
const beside = { bubble: ['Never', 'Save'] };
test('a yes for the page\'s Pay button is not a yes for another price or another button', options, async t => {
  const f = await shop(t);
  for (const [i, changed] of [{ button: 'Pay $90.00' }, { focus: 'Buy as a gift' }].entries()) {
    const reply = f.act('Return', beside); await f.card(i + 1); f.state.shown = { ...beside, ...changed }; f.cards[i]('once');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/, JSON.stringify(changed));
  }
  assert.deepEqual(f.sent, []);
});

test('a window that closes by itself under the card doesn\'t spoil the yes, and a new one or a closed question does', options, async t => {
  const asks = { ...calm, dialog: PAY };
  for (const [name, shown, then, sent] of [
    ['the bubble closed, the page pays', beside, {}, 1], ['the bubble closed, the question pays', { ...asks, ...beside }, asks, 1],
    ['a question came up', {}, { dialog: 'Keep the draft?' }, 0], ['the question closed', asks, calm, 0],
  ]) {
    const f = await shop(t), reply = f.act('Return', shown); await f.card(1); f.state.shown = then; f.cards[0]('once');
    await reply; assert.equal(f.sent.length, sent, name);
  }
});

test('a window without a button, or one that ends in No thanks, doesn\'t hide the question behind it', options, async t => {
  const f = await shop(t);
  for (const [i, bubble] of [[], ['Save', 'No thanks']].entries()) {
    const reply = f.act('Return', { ...calm, bubble, dialog: PAY }); await f.card(i + 1); f.cards[i]('cancel');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/, JSON.stringify(bubble));
  }
  assert.deepEqual(f.sent, []);
});

test('Return asks when any of several windows over the page is about a payment', options, async t => {
  const f = await shop(t), reply = f.act('Return', { ...calm, ...beside, dialog: PAY });
  await f.card(1); f.cards[0]('cancel'); assert.match(plain(await reply), /PAYMENT_REQUIRED/); assert.deepEqual(f.sent, []);
});

test('the page\'s own question right after a paid click goes under that one yes, by click, Return or Space', options, async t => {
  for (const what of ['OK', 'Return', 'space']) {
    const f = await shop(t), paid = f.act('Pay $49.00', {});
    await f.card(1); f.cards[0]('once'); assert.equal((await paid).isError, false, plain(await paid));
    const confirmed = await f.act(what, { dialog: PAY });
    assert.equal(confirmed.isError, false, what + plain(confirmed)); assert.equal(f.sent.length, 2); assert.equal(f.cards.length, 1, 'one card for one payment');
  }
});

test('a key for the page\'s own message after a payment goes nowhere once the person has closed it', options, async t => {
  for (const what of ['Return', 'space']) {
    const f = await shop(t), paid = f.act('Pay $49.00', {}), received = { dialog: 'Payment of $49.00 received', no: undefined };
    await f.card(1); f.cards[0]('once'); assert.equal((await paid).isError, false, plain(await paid));
    assert.match(plain(await f.act(what, received, {})), /PAYMENT_REQUIRED: The page changed before .* read the window/, what);
    assert.equal(f.sent.length, 1, 'the page\'s Pay button is not pressed again'); assert.equal(f.cards.length, 1);
    assert.equal((await f.act(what, received)).isError, false); assert.equal(f.sent.length, 2, 'the message that is still open takes the key');
  }
});

test('after a paid click without an amount sleight can read, the page\'s question gets its own card', options, async t => {
  for (const [button, dialog] of [['Pay 490 kr', 'Pay 900 kr now?'], ['Pay 490 kr', 'Pay 490 kr now?'], ['Pay now', 'Pay now?']]) for (const what of ['OK', 'Return', 'space']) {
    const page = { button, third: 'text field Card number' }, f = await shop(t), paid = f.act(button, page);
    await f.card(1); f.cards[0]('once'); assert.equal((await paid).isError, false, plain(await paid)); assert.equal(f.sent.length, 1);
    const reply = f.act(what, { ...page, dialog }); await f.card(2); f.cards[1]('cancel');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/, dialog + what); assert.equal(f.sent.length, 1);
  }
});

test('after a paid click a question with another amount asks', options, async t => {
  for (const what of ['OK', 'Return']) {
    const f = await shop(t), paid = f.act('Pay $49.00', {});
    await f.card(1); f.cards[0]('once'); await paid;
    const reply = f.act(what, { dialog: 'Pay $90.00 now?' }); await f.card(2); f.cards[1]('cancel');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/, what); assert.equal(f.sent.length, 1);
  }
});
