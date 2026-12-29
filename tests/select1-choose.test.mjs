import { readNumbers } from './fixtures/row-addresses.mjs';
// A web page's select: choose() opens its menu, clicks the option and leaves no menu open, and the payment rule judges the
// option as a click on it (D157), for choose() and by hand. The runtime, relay and card code are real. The card's window and
// the Mac helper are in memory. The open tree follows Chrome's live one (2026-12-25): the menu stands beside the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';
import * as gate from '../plugins/sleight/lib/payment-gate.mjs';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

const options = { skip: replWorkerSkip, timeout: 20000 };
const LABELS = ['Later', 'Pay now', 'Standard shipping', 'Enter password', 'Original', 'Copy'];
const tree = ({ open = false, value = 'Later', memory = '18.5', button = 'Place order', price = '$12.00', name = 'Payment', disabled } = {}) => [
  'Window: "Draft", App: TextEdit.',
  '0 standard window Draft',
  '\t1 web area Checkout, URL: https://shop.test/cart',
  `\t\t2 pop up button (${open ? 'expanded' : 'collapsed'}) ${name}, Value: ${value}`,
  `\t\t\t3 menu item (selected, collapsed) Value: ${value}`,
  '\t\t4 text Red mug, ' + price,
  '\t\t5 button ' + button,
  ...open ? ['\t6 menu (expanded) Secondary Actions: cancel',
    ...LABELS.map((label, i) => `\t\t${7 + i} menu item (${label === disabled ? 'disabled' : label === value ? 'selected' : 'selectable'}, collapsed) ${label}, ID: menuItemSelected:`)] : [],
  `\t${open ? 7 + LABELS.length : 6} tab (selected) Checkout - Memory usage - ${memory} MB`,
].join('\n');
const until = async (ready, what) => {
  for (let i = 0; i < 500; i++) { if (ready()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('never happened: ' + what);
};

async function page(t, { optionFault, closeFault, late = 0, combo } = {}) {
  const cards = [], sent = [], state = { open: false, value: 'Later', memory: '18.5' };
  let reads = 0, hidden = 0;
  const f = await parityRuntime(t, {
    paymentCardFactory: given => createPaymentCard({ ...given, open: async () => ({
      present(id, _data, _choices, deliver) { cards.push({ menuOpen: state.open, answer: choice => deliver({ id, choice, person: true }) }); },
      dismiss() {}, authenticate: event => event.person === true, close() {},
    }) }),
    nativeError(method, params) {
      if (method === 'performSecondaryAction') return closeFault;
      if (method === 'click' && params.args[0] > 6) return optionFault;
    },
    nativeRequest(method, params, window) {
      if (combo && method === 'getAXState') return { window, readId: ++reads, truncated: false, text: combo(state.open && --hidden < 0) };
      if (combo && method === 'performSecondaryAction') sent.push(params.args[0]);
      if (combo && method === 'click' && params.args[0] !== 2) {
        sent.push(params.args[0]); state.open = false; return { window, delivery: 'sent-unverified' };
      }
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false, text: state.own ?? tree({ ...state, open: state.open && --hidden < 0 }) };
      if (method === 'performSecondaryAction') { sent.push('close'); state.open = false; return { window, delivery: 'sent-unverified' }; }
      if (method !== 'click') return;
      const [number] = params.args;
      if (number === 2) { sent.push('open'); state.open = true; hidden = late; Object.assign(state, state.onOpen); }
      else { sent.push(LABELS[number - 7]); state.value = LABELS[number - 7]; state.open = false; Object.assign(state, state.onOther); }
      return { window, delivery: 'sent-unverified' };
    } });
  const js = async code => (await f.call('js', { code, timeout_ms: 8000 })).result;
  assert.equal((await js('var app = await cua.getApp("TextEdit"); ' + readNumbers)).isError, false);
  return { cards, sent, state, js, card: count => until(() => cards.length === count, 'payment card ' + count) };
}
const choose = option => `await app.choose(2, ${JSON.stringify(option)});`;

test('an ordinary option takes two clicks and no card, also past a payment option', options, async t => {
  const f = await page(t), reply = await f.js(choose('Standard shipping'));
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(f.sent, ['open', 'Standard shipping']);
  assert.equal(f.cards.length, 0);
});

test('choose() asks for a payment option once, before the menu opens, and a yes picks it', options, async t => {
  const f = await page(t), reply = f.js(choose('Pay now'));
  await f.card(1);
  assert.equal(f.cards[0].menuOpen, false); assert.deepEqual(f.sent, []);
  f.state.memory = '19.1'; f.cards[0].answer('once');
  assert.equal((await reply).isError, false, plain(await reply));
  assert.deepEqual(f.sent, ['open', 'Pay now']);
  assert.equal(f.cards.length, 1);
});

test('a price that changes as the menu opens asks again before the option', options, async t => {
  const f = await page(t); f.state.onOpen = { price: '$90.00' };
  await f.js(readNumbers);
  const reply = f.js(choose('Pay now'));
  await f.card(1); f.cards[0].answer('once');
  await f.card(2); assert.deepEqual(f.sent, ['open']);
  f.cards[1].answer('cancel'); await reply;
  assert.deepEqual(f.sent, ['open', 'close']);
});

test('a select that names another price as its menu opens asks again', options, async t => {
  const f = await page(t); f.state.name = 'Plan A $12'; f.state.onOpen = { name: 'Plan B $90' };
  await f.js(readNumbers);
  const reply = f.js(choose('Pay now'));
  await f.card(1); f.cards[0].answer('once');
  await f.card(2); assert.deepEqual(f.sent, ['open']);
  f.cards[1].answer('cancel'); await reply;
  assert.deepEqual(f.sent, ['open', 'close']);
});

test('a page button is never the option: missing, disabled, or before the menu shows', options, async t => {
  for (const [label, given, state, sent] of [
    ['Cancel', {}, {}, ['open', 'close']], ['Original', {}, { disabled: 'Original' }, ['open', 'close']],
    ['Original', { late: 2 }, {}, ['open', 'Original']],
  ]) {
    const f = await page(t, given); Object.assign(f.state, { button: label, ...state });
    await f.js(readNumbers);
    const reply = await f.js(choose(label));
    assert.deepEqual(f.sent, sent, label + JSON.stringify(given));
    if (sent[1] === 'close') assert.match(plain(reply), new RegExp(`No enabled option is named "${label}"\\. The menu shows: Later, Pay now`));
  }
});

const cities = (open, popup) => ['Window: "Draft", App: TextEdit.', '0 standard window Draft',
  '\t1 web area Cities, URL: https://shop.test/cities', '\t\t2 combo box (' + (open ? 'expanded' : 'collapsed') + ') City',
  ...open ? popup : [], '\t\t' + (open ? 5 : 3) + ' button Berlin', '\t\t' + (open ? 6 : 4) + ' list History',
  '\t\t\t' + (open ? 7 : 5) + ' button Madrid'].join('\n');

for (const [name, popup] of [
  ['child', ['\t\t\t3 list', '\t\t\t\t4 text Berlin']],
  ['detached', ['\t\t3 list', '\t\t\t4 button Berlin']],
]) test('choose waits for the delayed ' + name + ' combo list past a page button', options, async t => {
  const f = await page(t, { late: 2, combo: open => cities(open, popup) });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open', 4], plain(reply));
  assert.match(plain(reply), /choose 2 -> sent/);
});

for (const cancel of [true, false]) test('a combo miss ' + (cancel ? 'cancels its own list' : 'reports a possibly open list'), options, async t => {
  const f = await page(t, { combo: open => cities(open, ['\t\t\t3 list' + (cancel ? ' Secondary Actions: cancel' : ''), '\t\t\t\t4 text Paris'])
    .replace('list History', 'menu (expanded) History, Secondary Actions: cancel') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, cancel ? ['open', 3, 'close'] : ['open'], plain(reply));
  assert.match(plain(reply), /No enabled option is named "Berlin".*Paris.*Nothing was picked/);
  if (!cancel) assert.match(plain(reply), /may still be open/);
});

for (const kind of ['empty list', 'popover']) test('choose accepts a new option in the ' + kind, options, async t => {
  const f = await page(t, { combo: open => {
    const base = cities(false).replace('collapsed', open ? 'expanded' : 'collapsed');
    if (kind === 'empty list') return base + '\n\t\t6 list Cities' + (open ? '\n\t\t\t7 button Berlin' : '');
    return base + (open ? '\n\t\t6 popover Cities\n\t\t\t7 button Berlin' : '');
  } });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open', 7], plain(reply));
});

for (const role of ['button', 'text', 'row', 'radio button']) test('choose waits for the city list past a new page ' + role, options, async t => {
  let polls = 0;
  const base = cities(false).replace('button Berlin', 'button Paris');
  const f = await page(t, { combo: open => !open ? base : base + '\n\t\t6 ' + role + ' Berlin' +
    (++polls === 1 ? '' : '\n\t\t7 list Cities\n\t\t\t8 button Berlin') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open', 8], plain(reply));
  assert.match(plain(reply), /choose 2 -> sent/);
});

for (const role of ['menu item', 'option']) test('a combo can expose a new ' + role + ' directly in the window beside an old button', options, async t => {
  const f = await page(t, { combo: open => cities(false) + (open ? '\n\t6 ' + role + ' Berlin' : '') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open', 6], plain(reply));
  assert.match(plain(reply), /choose 2 -> sent/);
});

for (const [name, rows, reason] of [
  ['two new matches', '\t6 menu item Berlin\n\t7 option Berlin', /Several rows/],
  ['two nested matches', '\t6 menu item Berlin\n\t\t7 menu item Berlin', /Several rows/],
  ['a button and its text', '\t6 button Berlin\n\t\t7 text Berlin', /No enabled option/],
  ['no new option', '\t6 menu item Paris', /No enabled option/],
  ['excluded branches', '\t6 menu bar\n\t\t7 menu item Berlin\n\t8 combo box Other\n\t\t9 option Berlin' +
    '\n\t10 floating window Other\n\t\t11 menu item Berlin\n\t12 option (disabled) Berlin', /No enabled option/],
  ['one popup', '\t6 list Cities\n\t\t7 text Paris\n\t8 menu item Berlin', /No enabled option/],
  ['two popups', '\t6 list Cities\n\t\t7 text Paris\n\t8 list Places\n\t\t9 text Berlin\n\t10 menu item Berlin', /No enabled option/],
]) test('choose never guesses at a flat option with ' + name, options, async t => {
  const f = await page(t, { combo: open => cities(false) + (open ? '\n' + rows : '') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open'], plain(reply));
  assert.match(plain(reply), reason);
  assert.match(plain(reply), /Nothing was picked/);
});

test('choose leaves a disabled option and its text alone', options, async t => {
  const f = await page(t, { combo: open => cities(false).replace('collapsed', open ? 'expanded' : 'collapsed') +
    (open ? '\n\t\t6 list Cities\n\t\t\t7 row (disabled) Berlin\n\t\t\t\t8 text Berlin' : '') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open'], plain(reply));
  assert.match(plain(reply), /may still be open/);
});

for (const [name, replacement] of [
  ['sibling table', ['\t\t3 table Suggestions, Secondary Actions: cancel', '\t\t\t4 text Other']],
  ['list with different rows', ['\t\t\t3 list Secondary Actions: cancel', '\t\t\t\t4 text Other']],
]) test('a replacement ' + name + ' never receives cancel', async () => {
  let tick = 0;
  const sent = [], lines = [];
  const verbs = createIntentVerbs({
    current: () => ({ text: cities(false) }), resolve: async () => ({ row: 2 }),
    scope: (_, __, work) => work(), write: line => lines.push(line), now: () => tick,
    read: async () => {
      tick += 2000;
      return cities(true, tick === 2000 ? ['\t\t\t3 list Secondary Actions: cancel', '\t\t\t\t4 text Paris']
        : replacement);
    },
    act: async (...args) => { sent.push(args); return { delivery: 'sent-unverified' }; },
  });
  await assert.rejects(verbs.choose(2, 'Missing'), /Nothing was picked/);
  assert.deepEqual(sent, [['click', 2]]);
  assert.match(lines.join('\n'), /may still be open/);
});

test('an open combo uses its child list without toggling the opener', options, async t => {
  const f = await page(t, { combo: () => cities(true, ['\t\t\t3 list', '\t\t\t\t4 text Berlin']) });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, [4], plain(reply));
});

test('a surrounding list cannot lend another combo its new option', options, async t => {
  const f = await page(t, { combo: open => cities(false) + '\n\t\t\t6 combo box Other' +
    (open ? '\n\t\t\t\t7 list\n\t\t\t\t\t8 button Berlin' : '') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open'], plain(reply));
  assert.match(plain(reply), /may still be open/);
});

test('a list appearing under a different combo is neither clicked nor cancelled', options, async t => {
  const f = await page(t, { combo: open => cities(false).replace('3 button Berlin', '3 combo box Other') +
    (open ? '\n\t\t6 combo box (expanded) More\n\t\t\t7 list Secondary Actions: cancel\n\t\t\t\t8 button Berlin' : '') });
  const reply = await f.js(choose('Berlin'));
  assert.deepEqual(f.sent, ['open'], plain(reply));
  assert.match(plain(reply), /may still be open/);
});

test('a menu that could not be closed is reported', options, async t => {
  const f = await page(t, { closeFault: { code: 'AX_UNAVAILABLE', message: 'no', next: 'retry-safe', unhealthy: false, delivery: 'not-sent', retry: 'safe' } });
  assert.match(plain(await f.js(choose('Teleport'))), /the menu may still be open on the screen/);
});

test('a no to choose() sends nothing and opens nothing', options, async t => {
  const f = await page(t), reply = f.js(choose('Pay now'));
  await f.card(1); f.cards[0].answer('cancel');
  assert.match(plain(await reply), /PAYMENT_REQUIRED/);
  assert.deepEqual(f.sent, []);
});

test('by hand, a click on the payment option of an open menu asks, and a yes sends it', options, async t => {
  const f = await page(t);
  await f.js('await app.click(2); ' + readNumbers);
  const reply = f.js('await app.click(nums[8]);');
  await f.card(1); assert.deepEqual(f.sent, ['open']);
  f.state.memory = '19.1'; f.cards[0].answer('once');
  assert.equal((await reply).isError, false, plain(await reply));
  assert.deepEqual(f.sent, ['open', 'Pay now']);
});

test('by hand, a menu that closed under the card gets no click', options, async t => {
  const f = await page(t);
  await f.js('await app.click(2); ' + readNumbers);
  const reply = f.js('await app.click(nums[8]);');
  await f.card(1); f.state.open = false; f.cards[0].answer('once');
  assert.match(plain(await reply), /PAYMENT_REQUIRED/);
  assert.deepEqual(f.sent, ['open']);
});

test('a refused option closes the menu, and the yes for it is spent', options, async t => {
  const f = await page(t, { optionFault: { code: 'AX_UNAVAILABLE', message: 'no', next: 'retry-safe', unhealthy: false, delivery: 'not-sent', retry: 'safe' } });
  const reply = f.js(choose('Pay now'));
  await f.card(1); f.cards[0].answer('once');
  assert.match(plain(await reply), /AX_UNAVAILABLE/);
  assert.deepEqual(f.sent, ['open', 'close']);
  await f.js('await app.click(2); ' + readNumbers);
  const again = f.js('await app.click(nums[8]);');
  await f.card(2); f.cards[1].answer('cancel'); await again;
});

test('an option that may have been clicked is left alone', options, async t => {
  const f = await page(t, { optionFault: { code: 'ACTION_UNCONFIRMED', message: 'no', next: 'read-again', unhealthy: false, delivery: 'unknown', retry: 'read-first' } });
  assert.equal((await f.js(choose('Later'))).isError, true);
  assert.deepEqual(f.sent, ['open']);
});

test('a page button with the option\'s name is not the option', options, async t => {
  const f = await page(t); f.state.button = 'Standard shipping';
  await f.js(readNumbers);
  assert.equal((await f.js(choose('Standard shipping'))).isError, false);
  assert.deepEqual(f.sent, ['open', 'Standard shipping']);
});

test('a menu that is already open is used as it is, and its payment option asks', options, async t => {
  const f = await page(t);
  await f.js('await app.click(2); ' + readNumbers);
  assert.equal((await f.js(choose('Standard shipping'))).isError, false);
  assert.deepEqual(f.sent, ['open', 'Standard shipping']);
  await f.js('await app.click(2); ' + readNumbers);
  const reply = f.js(choose('Pay now'));
  await f.card(1); f.cards[0].answer('cancel'); await reply;
  assert.deepEqual(f.sent, ['open', 'Standard shipping', 'open', 'close']);
});

test('an option named like a password prompt is an ordinary option', options, async t => {
  for (const label of ['Enter password', 'Original']) {
    const f = await page(t), reply = await f.js(choose(label));
    assert.equal(reply.isError, false, plain(reply));
    assert.deepEqual(f.sent, ['open', label]);
  }
});

test('an option named Copy meets the clipboard protection at its own click, and the menu closes', options, async t => {
  const f = await page(t), reply = await f.js(choose('Copy'));
  assert.match(plain(reply), /clipboard/i);
  assert.deepEqual(f.sent, ['open', 'close']);
});

test('a missing option closes the menu and names what it shows', options, async t => {
  const f = await page(t), reply = await f.js(choose('Teleport'));
  assert.equal(reply.isError, true);
  assert.match(plain(reply), /No enabled option is named "Teleport"\. The menu shows: Later, Pay now, Standard shipping, Enter password, Original, Copy\. Nothing was picked\./);
  assert.deepEqual(f.sent, ['open', 'close']);
});

const own = (label, price = '$12.00') => ['Window: "Draft", App: TextEdit.', '0 standard window Draft', '\t1 web area Checkout, URL: https://shop.test/cart',
    '\t\t2 text Red mug, ' + price, '\t\t3 menu (expanded) Secondary Actions: cancel', `\t\t\t4 menu item (collapsed) ${label}`].join('\n') + '\n\t\t5 button Place order';

test('an item of a menu the page draws is judged as the click it is', () => {
  const judged = (label, price) => gate.enginePayment('click', [4], own(label, price), { setting: 'requested', treeFormat: 'driver-escaped-url-v2', readComplete: true });
  assert.equal(judged('Place order')?.payment, true);
  assert.equal(judged('Rename'), undefined);
});

test('a page menu item that says Pay now asks as such a button does, also without a price on the page', options, async t => {
  const f = await page(t), click = async tree => { f.state.own = tree; await f.js(readNumbers); return f.js('await app.click(nums[4]);'); };
  const asked = async (role, answer) => {
    const count = f.cards.length + 1, reply = click(own('Pay now', 'in stock').replace('4 menu item', '4 ' + role));
    await f.card(count); assert.equal(f.sent.length, 0, 'nothing before the answer'); f.cards.at(-1).answer(answer);
    return plain(await reply);
  };
  for (const role of ['menu item', 'button']) {
    assert.match(await asked(role, 'cancel'), /PAYMENT_REQUIRED/, role);
    assert.equal(f.sent.length, 0, role);
  }
  assert.doesNotMatch(await asked('menu item', 'once'), /PAYMENT_REQUIRED|DRIVER_PROTOCOL/);
  assert.equal(f.sent.length, 1);
  assert.equal((await click(own('Rename', 'in stock'))).isError, false);
  assert.deepEqual([f.sent.length, f.cards.length], [2, 3]);
});

// A web app's own menu bar, inside the page, and macOS's beside it. Shop opens the menu below it.
const barTree = ({ shop = true } = {}) => ['Window: "Draft", App: TextEdit.', '0 standard window Draft', '\t1 web area Shop, URL: https://shop.test/app',
  '\t\t2 text Red mug, in stock', '\t\t3 menu bar (collapsed)', '\t\t\t4 menu item (collapsed) Pay now', '\t\t\t5 menu item (collapsed) Shop',
  ...shop ? ['\t\t\t\t6 menu (expanded) Secondary Actions: cancel', '\t\t\t\t\t7 menu item (collapsed) Pay now', '\t\t\t\t\t8 menu item (collapsed) Save'] : [],
  `${shop ? 9 : 6} menu bar (collapsed)`, `\t${shop ? 10 : 7} menu item (collapsed) Pay now`].join('\n');

test('Pay now in a menu bar that the page draws asks: in the bar, in a menu below it, by double click and by choose()', options, async t => {
  const f = await page(t), read = async tree => { f.state.own = tree; await f.js(readNumbers); };
  for (const [number, title] of [[4, 'menu item (collapsed) '], [4, 'menu bar item '], [4, ''], [7, 'menu item (collapsed) ']]) {
    await read(barTree().replace('4 menu item (collapsed) ', '4 ' + title));
    const count = f.cards.length + 1, reply = f.js(`await app.click(nums[${number}]);`);
    await f.card(count); f.cards.at(-1).answer('cancel');
    assert.match(plain(await reply), /PAYMENT_REQUIRED/); assert.equal(f.sent.length, 0, `row ${number} ${title}`);
  }
  await read(barTree());
  assert.match(plain(await f.js('await app.doubleClick(nums[7]);')), /PAYMENT_REQUIRED/, 'a payment takes one press');
  assert.equal(f.sent.length, 0);
  await read(barTree({ shop: false })); f.state.onOther = { own: barTree().replace('4 menu item (collapsed) Pay now', '4 menu item (collapsed) Home').replace('10 menu item (collapsed) Pay now', '10 menu item (collapsed) About') };
  const count = f.cards.length + 1, chosen = f.js('await app.choose(nums[5], "Pay now");');
  await f.card(count); assert.equal(f.sent.length, 1, 'only Shop was clicked'); f.cards.at(-1).answer('once');
  assert.equal((await chosen).isError, false, plain(await chosen)); assert.equal(f.sent.length, 2);
});

test('Save in the page\'s menu bar and any item of macOS\'s own menu bar go out without a card', options, async t => {
  const f = await page(t);
  for (const number of [8, 10]) {
    f.state.own = barTree().replace('in stock', '$12.00'); await f.js(readNumbers);
    const reply = await f.js(`await app.click(nums[${number}]);`);
    assert.equal(reply.isError, false, plain(reply));
  }
  assert.deepEqual([f.sent.length, f.cards.length], [2, 0]);
});

test('only an open select\'s menu counts as the page\'s option', () => {
  const open = tree({ open: true });
  assert.equal(gate.openSelectOption(8, open).label, 'Pay now');
  assert.equal(gate.openSelectOption(5, open), undefined, 'a page button');
  const lost = open.replace('(expanded) Payment', '(collapsed) Payment');
  assert.equal(gate.openSelectOption(9, lost), undefined, 'the browser\'s own menu');
  assert.match(gate.openSelectOption(8, lost).tree, /^\t\t8 button Description: Pay now$/m, 'words that authorize a payment');
  assert.equal(gate.openSelectOption(8, open.replace('6 menu (expanded)', '6 menu bar')), undefined, 'the app\'s own menus');
  // Firefox: the page's opener keeps the focus and stays collapsed, and an expanded copy stands beside the menu.
  assert.equal(gate.openSelectOption(8, open.replace('(expanded) Payment', '(focused, collapsed) Payment')).label, 'Pay now');
});
