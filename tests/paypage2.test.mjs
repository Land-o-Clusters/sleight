// Protection 3 (D214): while a Chromium window's page is missing from its read, a step that could press something in that page
// first looks for the page again. The payment card asks only if the page still isn't there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/runtime-helper-inspection.mjs';
import { glide } from './fixtures/gpay6-glide.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { paymentCardText } from '../plugins/sleight/lib/payment-card.mjs';

const chrome = { title: 'Shop', app: 'Google Chrome', bundleId: 'com.google.Chrome' };
const controls = 'Window: "Shop", App: Google Chrome.\n0 standard window Shop\n\t1 toolbar\n\t\t2 button Reload\n' +
  '\t\t3 text field (settable) Address and search bar, Value: shop.test';
const inBar = controls.replace('(settable)', '(focused, settable)') + '\nThe focused UI element is 3 text field (focused, settable) Address and search bar, Value: shop.test';
const news = '\n\t4 web area Shop, URL: https://shop.test/news\n\t\t5 text Opening hours\n\t\t6 button Read more';
const checkout = '\n\t4 web area Shop, URL: https://shop.test/pay\n\t\t5 text Total $49.00\n\t\t6 button (focused) Pay now\n' +
  'The focused UI element is 6 button (focused) Pay now';
const missing = (text = controls) => ({ text, truncated: true, receipt: { truncationReason: 'page-missing' } });
const there = (page = news) => ({ text: controls + page, truncated: false });

// views: what the helper's reads say, in order. The last one stays.
async function browser(t, views, { choice = 'cancel', pageWaitMs = 30, resume, onSent, ...options } = {}) {
  let reads = 0;
  const sent = [], held = [], budgets = [], { relayOptions, ...rest } = options;
  const h = await fixture(t, { window: chrome, paymentChoice: choice, pageWaitMs, ...rest,
    relayOptions: { clientHost: 'Claude Code', webBrowser: id => id === 'com.google.Chrome', ...relayOptions },
    async request(method, params, { window }, control) {
      if (method === 'getAXState') { budgets.push(params.budgetMs); const view = views[Math.min(reads++, views.length - 1)]; return { window: structuredClone(window), ...view, readId: reads }; }
      if (!DRIVER_ACTION_METHODS.includes(method)) return;
      if (resume) await control.beforeInput({ window: structuredClone(window), ...resume, readId: ++reads });
      sent.push([method, ...params.args]); onSent?.();
      return { window: structuredClone(window), readId: reads, delivery: 'sent-unverified' };
    } });
  const first = reads;
  return { ...h, sent, held, budgets, reads: () => reads - first,
    // A new call with a fresh read, as Claude's next one has.
    async next() { await h.acquire(); h.nextCell(); },
    async act(method, args, custom = {}) {
      const error = await h.safety.request(method, h.params(args, { readId: reads }), { ...h.context(),
        awaitPerson: held_ => { held.push(held_); return () => {}; }, ...custom }).then(() => undefined, error => error);
      return { code: error?.code, answer: error?.paymentAnswer, cards: h.cards.length, sent: sent.length };
    } };
}
const asked = { code: 'PAYMENT_REQUIRED', answer: 'cancel', cards: 1, sent: 0 };
const free = { code: undefined, answer: undefined, cards: 0, sent: 1 };

const presses = [
  ['Return', 'pressKey', ['Return']],
  ['Return with a modifier', 'pressKey', ['super+Return']],
  ['Space', 'pressKey', ['Space']],
  ['a typed line break', 'typeText', ['\n']],
  ['a typed space', 'typeText', [' ']],
  ['a click at a point', 'click', [[200, 300]]],
  ['a drag between points', 'drag', [[200, 300], [240, 300]]],
  ['a drag from a control to a point', 'drag', [2, [240, 300]]],
  ["a click on the window's own row", 'click', [0]],
];
for (const [name, method, args] of presses) {
  test('the page never comes: ' + name + ' needs the card', async t => {
    const no = await browser(t, [missing()]);
    assert.deepEqual(await no.act(method, args), asked);
    assert.ok(no.reads() >= 1, 'it looked for the page');
    const yes = await browser(t, [missing()], { choice: 'once' });
    assert.deepEqual(await yes.act(method, args), { ...free, cards: 1 });
    assert.deepEqual(yes.sent, [[method, ...args]]);
  });
  test('the page comes: ' + name + ' goes out without a card', async t => {
    const h = await browser(t, [missing(), there()], { pageWaitMs: 5000 });
    assert.deepEqual(await h.act(method, args), free);
    assert.equal(h.reads(), 1);
  });
  test('the page is there: ' + name + ' reads nothing more', async t => {
    const h = await browser(t, [there()]);
    assert.deepEqual(await h.act(method, args), free);
    assert.equal(h.reads(), 0);
  });
}

test('steps that can\'t press anything in the page neither look for it nor ask', async t => {
  for (const [method, args, text] of [['click', [2]], ['click', [3]], ['pressKey', ['Escape']], ['pressKey', ['Down']], ['pressKey', ['super+l']],
    ['typeText', ['word']], ['typeText', ['two words']], ['pressKey', ['Return'], inBar], ['pressKey', ['Space'], inBar], ['typeText', ['\n'], inBar]]) {
    const h = await browser(t, [missing(text)]);
    assert.deepEqual(await h.act(method, args), free, JSON.stringify([method, ...args]));
    assert.equal(h.reads(), 0, JSON.stringify([method, ...args]));
  }
});

test('in an app that is no web browser, or not known to be one yet, nothing looks and nothing asks', async t => {
  for (const known of [false, undefined, null]) for (const [, method, args] of presses) {
    const h = await browser(t, [missing(controls.replace('App: Google Chrome', 'App: Slack'))], { window: { title: 'Shop', app: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' },
      relayOptions: { webBrowser: () => known } });
    assert.deepEqual(await h.act(method, args), free, JSON.stringify([known, method, ...args])); assert.equal(h.reads(), 0);
  }
});

test('the look repeats until the page is there, each time with only the time that is left', async t => {
  const h = await browser(t, [missing(), missing(), missing(), there()], { pageWaitMs: 1500 });
  assert.deepEqual(await h.act('pressKey', ['Return']), free);
  const [first, second, third] = h.budgets.slice(-3);
  assert.equal(h.reads(), 3); assert.ok(first <= 1500 && second <= first - 240 && third <= second - 240 && third > 0, h.budgets.join());
});

test('a page that the look only saw in part still needs the card', async t => {
  for (const receipt of [{ truncationReason: 'budget', truncationCounts: { budget: 1 } },
    { truncationReason: 'repeated-node', truncationCounts: { 'repeated-node': 1, budget: 1 } }]) {
    const h = await browser(t, [missing(), { ...there(), truncated: true, receipt }]);
    assert.deepEqual(await h.act('pressKey', ['Return']), asked, receipt.truncationReason);
    const focused = '\n\t4 web area Shop\n\t\t5 button (focused) Continue\nThe focused UI element is 5 button (focused) Continue';
    const inPage = await browser(t, [missing(), { ...there(focused), truncated: true, receipt }]);
    assert.deepEqual(await inPage.act('pressKey', ['Return']), asked, 'the focus is on a button of the page');
  }
});

test('a look that broke off found nothing, and the next step looks again', async t => {
  const h = await browser(t, [missing(), there(checkout)]);
  assert.equal((await h.act('pressKey', ['Return'], { observe() { throw Error('the call has ended'); } })).sent, 0);
  assert.deepEqual(await h.act('pressKey', ['Return']), asked); assert.equal(h.reads(), 2);
});

test('a call that ends while its input goes out leaves an old focus line behind', async t => {
  let active = true;
  const h = await browser(t, [missing(inBar), there(checkout)], { onSent() { active = false; } });
  assert.equal((await h.act('pressKey', ['super+1'], { isActive: () => active })).code, 'REPL_CELL_ENDED');
  assert.deepEqual(await h.act('pressKey', ['Return']), { ...asked, sent: 1 });
});

test('input since the last read makes its focus line old', async t => {
  for (const [method, args] of [['pressKey', ['super+1']], ['click', [2]]]) {
    const h = await browser(t, [missing(inBar), there(checkout)]);
    await h.act(method, args);
    assert.deepEqual(await h.act('pressKey', ['Return']), { ...asked, sent: 1 });
    assert.match(paymentCardText(h.cards[0]).detail, /\$49\.00/);
  }
  const bar = await browser(t, [missing(inBar)]);
  await bar.act('pressKey', ['super+l']);
  assert.deepEqual(await bar.act('pressKey', ['Return']), { ...free, sent: 2 }, 'the look finds the focus in the bar again');
});

test('a row number that means another row on the page that came presses nothing', async t => {
  const h = await browser(t, [missing(controls + '\n\t4 container'), there()]);
  assert.deepEqual(await h.act('click', [4]), { code: 'READ_FIRST_REQUIRED', answer: undefined, cards: 0, sent: 0 });
});

test('a page that came is judged with its price, and a yes pays there', async t => {
  for (const [choice, result] of [['cancel', asked], ['once', { ...free, cards: 1 }]]) {
    const h = await browser(t, [missing(), there(checkout)], { choice });
    assert.deepEqual(await h.act('pressKey', ['Return']), result);
    assert.match(paymentCardText(h.cards[0]).detail, /\$49\.00/);
  }
});

test('a page that comes while the card is open sends nothing, although the person said yes', async t => {
  let views = [missing()];
  const h = await browser(t, views, { relayOptions: { paymentCard: { async ask() { views[0] = there(checkout); return 'once'; }, close() {} } } });
  assert.deepEqual(await h.act('pressKey', ['Return']), { code: 'PAYMENT_REQUIRED', answer: 'changed', cards: 0, sent: 0 });
});

test('a yes covers one step', async t => {
  const h = await browser(t, [missing()], { choice: 'once' });
  assert.equal((await h.act('click', [[200, 300]])).cards, 1);
  assert.equal((await h.act('click', [[210, 300]])).cards, 2, 'another point in the same call');
  await h.next();
  assert.equal((await h.act('click', [[210, 300]])).cards, 3, 'the same point in the next call');
});

test("the user's message can't stand in for the card", async t => {
  const cards = [];
  let readId = 0;
  const h = await glide(t, { createRelay: options => createRelay({ ...options, webBrowser: () => true }), paymentCard: { ask: async card => { cards.push(card); return 'cancel'; }, close() {} },
    request: (method, _params, { window }) => method === 'getAXState' ? { window: structuredClone(window), readId: ++readId,
      ...missing(controls.replace('"Shop", App: Google Chrome', '"Checkout", App: Safari')) } : undefined });
  await h.begin('Buy the red mug for $12.00.');
  await assert.rejects(h.safety.request('pressKey', h.params(['Return'], { readId }), h.context()), { code: 'PAYMENT_REQUIRED' });
  assert.equal(cards.length, 1);
});

test('a step that presses twice, or types and presses, is refused as on any payment', async t => {
  for (const [method, args, answer] of [['doubleClick', [[200, 300]], 'twice'], ['typeText', ['two\n'], 'typed']]) {
    const h = await browser(t, [missing()], { choice: 'once' });
    assert.deepEqual(await h.act(method, args), { code: 'PAYMENT_REQUIRED', answer, cards: 0, sent: 0 });
  }
});

test("only app.open's own Return is free, right after the address it typed", async t => {
  const open = { verb: 'open', verbId: 7 }, h = await browser(t, [missing()]);
  await h.act('pressKey', ['super+l'], open); await h.act('typeText', ['https://shop.test/'], open);
  assert.deepEqual(await h.act('pressKey', ['Return'], open), { ...free, sent: 3 });
  assert.equal(h.reads(), 1, 'one look, without waiting');
  const moved = await browser(t, [missing(), there(checkout)]);
  await moved.act('typeText', ['https://shop.test/'], open);
  assert.deepEqual(await moved.act('pressKey', ['Return'], open), { ...asked, sent: 1 }, 'the focus is on Pay, not in the bar');
  for (const [method, args] of [['pressKey', ['Return']], ['click', [[200, 300]]]]) {
    const early = await browser(t, [missing()]);
    assert.deepEqual(await early.act(method, args, open), asked, 'no address typed: ' + method);
  }
  const other = await browser(t, [missing()]);
  await other.act('typeText', ['https://shop.test/'], open);
  assert.equal((await other.act('pressKey', ['Return'], { verb: 'open', verbId: 8 })).code, 'PAYMENT_REQUIRED');
});

test('only a read that shows a page ends the missing page', async t => {
  for (const unsure of [{ text: controls, truncated: false }, { text: controls, truncated: true, receipt: { truncationReason: 'budget' } }]) {
    const h = await browser(t, [missing(), unsure]);
    await h.next();
    assert.deepEqual(await h.act('click', [[200, 300]]), asked, unsure.receipt ? 'a cut read' : 'a read with a depth limit');
  }
});

test('the look runs on the call\'s own time, and a call that ends in it sends nothing', async t => {
  const h = await browser(t, [missing()], { pageWaitMs: 5000 });
  let active = true;
  setTimeout(() => { active = false; }, 50);
  const { code, cards, sent } = await h.act('pressKey', ['Return'], { isActive: () => active });
  assert.deepEqual({ code, cards, sent }, { code: 'REPL_CELL_ENDED', cards: 0, sent: 0 });
  assert.deepEqual(h.held, [{ unsent: true, pause: false }]);
});

test('a page that came is not touched when the user limits the sites', async t => {
  // No page, no site to check. The page that came has one, and here every site is refused.
  const h = await browser(t, [missing(), there()], { permissions: { app() {}, page: site => site ? 'blocked' : undefined, sitesLimited: () => true } });
  const { code, sent } = await h.act('pressKey', ['Return']);
  assert.deepEqual({ code, sent }, { code: 'SITE_BLOCKED', sent: 0 });
});

test('a page that goes missing while the person has the Mac stops the step', async t => {
  const h = await browser(t, [there()], { choice: 'once', resume: missing() });
  assert.deepEqual(await h.act('pressKey', ['Return']), { code: 'PAYMENT_REQUIRED', answer: 'changed', cards: 0, sent: 0 });
});

test("the card says that sleight can't read the page", async t => {
  const h = await browser(t, [missing()]);
  await h.act('click', [[200, 300]]);
  const { detail } = paymentCardText(h.cards[0]);
  assert.match(detail, /sleight can't read this page yet\./); assert.doesNotMatch(detail, /No price is shown/);
});

// The real runtime, worker, relay and browser lookup, with only the helper and the card in memory.
async function runtime(t, app, bundleId, view = missing(), afterInput = () => {}) {
  const cards = [], sent = [];
  let readId = 0, reads = 0;
  const f = await parityRuntime(t, {
    paymentCardFactory: () => ({ async ask(card) { cards.push(card); return 'cancel'; }, close() {} }),
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return reads++, { window, readId: ++readId, ...view, text: view.text.replace('App: Google Chrome', 'App: ' + app) };
      if (!DRIVER_ACTION_METHODS.includes(method)) return;
      sent.push([method, ...params.args]); view = afterInput(sent) ?? view;
      return { window, readId, delivery: 'sent-unverified', ...method === 'typeText' ? { charactersDelivered: params.args[0].length } : {} };
    } });
  f.patch({ title: 'Shop', app, bundleId });
  const js = async code => (await f.call('js', { code })).result;
  assert.equal((await js(`var app = await cua.getApp(${JSON.stringify(app)});`)).isError, false);
  return { js, cards, sent, reads: () => reads, show(next) { view = next; } };
}
const real = { skip: replWorkerSkip, timeout: 20000 };
test('through the runtime, app.open goes out without a card and a Return by hand asks', real, async t => {
  const f = await runtime(t, 'Google Chrome', 'com.google.Chrome');
  const opened = await f.js('await app.open("https://shop.test/", { timeoutMs: 100 }); void 0;');
  assert.deepEqual(f.sent, [['pressKey', 'super+l'], ['typeText', 'https://shop.test/'], ['pressKey', 'Return']], plain(opened));
  assert.equal(f.cards.length, 0);
  const pressed = await f.js('await app.pressKey("Return");');
  assert.equal(f.cards.length, 1, plain(pressed)); assert.equal(f.sent.length, 3); assert.match(plain(pressed), /The user declined this/);
});
test('through the runtime, a page that came is judged on the new read, not on the old one', real, async t => {
  const f = await runtime(t, 'Google Chrome', 'com.google.Chrome');
  f.show(there(checkout));
  const pressed = await f.js('await app.pressKey("Return");');
  assert.equal(f.cards.length, 1, plain(pressed)); assert.deepEqual(f.sent, []);
  assert.match(paymentCardText(f.cards[0]).detail, /\$49\.00/);
});
test('through the runtime, a plan that leaves the address bar is looked at before its Return', real, async t => {
  const f = await runtime(t, 'Google Chrome', 'com.google.Chrome', missing(inBar), () => there(checkout));
  const ran = await f.js('await app.run([{ pressKey: "super+1" }, { pressKey: "Return" }]);');
  assert.deepEqual(f.sent, [['pressKey', 'super+1']], plain(ran)); assert.equal(f.cards.length, 1);
  assert.match(paymentCardText(f.cards[0]).detail, /\$49\.00/);
});
test("through the runtime, a plan can press the browser's own button by its name while the page is missing", real, async t => {
  const f = await runtime(t, 'Google Chrome', 'com.google.Chrome');
  const ran = await f.js('await app.run([{ click: { role: "button", label: "Reload" } }]);');
  assert.deepEqual(f.sent, [['click', 2]], plain(ran)); assert.equal(f.cards.length, 0);
});
test('through the runtime, a Return in an Electron app without a page goes out at once', real, async t => {
  const f = await runtime(t, 'Slack', 'com.tinyspeck.slackmacgap'), before = f.reads();
  const pressed = await f.js('await app.pressKey("Return"); await app.click([200, 300]); void 0;');
  assert.deepEqual(f.sent.map(([method]) => method), ['pressKey', 'click'], plain(pressed)); assert.equal(f.cards.length, 0);
  assert.ok(f.reads() - before <= 2, 'only the ordinary reads after a step');
});
