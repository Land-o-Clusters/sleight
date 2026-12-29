// A payment card on Glide while a person takes their time: the call waits, one yes sends one click, and an ended call or an
// unanswered card sends nothing and says so. The runtime, relay, call clock and card code are real. The native card window and
// the Mac helper are in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { initial, tree } from './fixtures/runtime-helper-inspection.mjs';
import { formFixture } from './fixtures/runtime-helpers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const options = { skip: replWorkerSkip, timeout: 20000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(ready, what) {
  for (let i = 0; i < 500; i++) { if (ready()) return; await sleep(10); }
  assert.fail('never happened: ' + what);
}
let number = 0;
const page = readFileSync(new URL('fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8')
  .split('\n').filter(line => !/^\t*(?:89|9[0-7]) /.test(line)).join('\n')
  .replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.').replace(/^0 standard window .*$/m, '0 standard window Draft')
  .replace(/^The focused UI element is .*$/m, '').replace(/^(\t*)\d+ /gm, (_all, tabs) => tabs + number++ + ' ');
const pay = Number(/^\t*(\d+) button Pay now/m.exec(page)[1]);

// cards: what the person sees. answer() is their click, which the native window may deliver after the card has gone.
async function checkout(t, { cardMs = 120000, ...overrides } = {}) {
  const cards = [];
  let paid = 0, reads = 0, shown = page, slow = 0;
  const f = await parityRuntime(t, {
    paymentCardFactory: given => createPaymentCard({ ...given, timeoutMs: cardMs, open: async () => ({
      present(id, _data, _choices, deliver) { cards.push({ id, open: true, answer: choice => deliver({ id, choice, person: true }) }); },
      dismiss(id) { const card = cards.find(row => row.id === id); if (card) card.open = false; },
      authenticate: event => event.person === true,
      close() { for (const card of cards) card.open = false; },
    }) }),
    async nativeRequest(method, _params, window) {
      if (method === 'getAXState' && slow) await sleep(slow);
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false, text: shown };
      if (method === 'click') { paid++; return { window, delivery: 'sent-unverified' }; }
    }, ...overrides });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  return { ...f, cards, paid: () => paid, show(text) { shown = text; }, slow(ms) { slow = ms; },
    click: (timeout_ms = 1000, code = `await app.click(${pay});`) => f.call('js', { code, timeout_ms }).then(reply => reply.result),
    card: count => until(() => cards.length === count, 'payment card ' + count),
    read: async () => (await f.call('js', { code: 'var app = await cua.getApp("TextEdit"); await app.getAXState();', timeout_ms: 4000 })).result };
}
const endTurn = f => f.owner.runtime.safety.endTurn();
const stop = f => f.owner.runtime.safety.cancelPending();
const notUnknown = result => assert.doesNotMatch(plain(result), /\bunknown\b|Effects may have occurred/, plain(result));

test('a yes after the call\'s own limit still sends the one click', options, async t => {
  const f = await checkout(t), result = f.click();
  await f.card(1); await sleep(1700);
  assert.equal(f.cards[0].open, true); assert.equal(f.paid(), 0, 'nothing goes before the yes');
  f.cards[0].answer('once');
  const reply = await result;
  assert.equal(reply.isError, false, plain(reply));
  assert.equal(f.paid(), 1);
  f.cards[0].answer('once'); await sleep(50);
  assert.equal(f.paid(), 1, 'a second press sends nothing');
});

test('the clock runs again after the yes', options, async t => {
  const f = await checkout(t), started = performance.now();
  const result = f.click(1000, `await app.click(${pay}); await new Promise(() => {});`);
  await f.card(1); f.cards[0].answer('once');
  const reply = await result;
  assert.match(plain(reply), /REPL_TIMEOUT/); assert.doesNotMatch(plain(reply), /withdrawn/, 'no question was open');
  assert.equal(f.paid(), 1); assert.ok(performance.now() - started < 6000);
});

test('a no sends nothing', options, async t => {
  const f = await checkout(t), result = f.click();
  await f.card(1); await sleep(1300); f.cards[0].answer('cancel');
  const reply = await result;
  assert.match(plain(reply), /The user declined this\. Stop and tell them/); assert.match(plain(reply), /next=none/);
  assert.doesNotMatch(plain(reply), /No answer came|retry-safe/);
  assert.equal(f.paid(), 0); notUnknown(reply);
});

test('an unanswered card ends as not sent, and Claude is told not to repeat it', options, async t => {
  const f = await checkout(t, { cardMs: 1500 });
  const reply = await f.click();
  const text = plain(reply);
  assert.equal(reply.isError, true); assert.equal(f.paid(), 0);
  assert.match(text, /No answer came on sleight's card, so click\(88\) was not sent: tell the user, and don't send it again by yourself\./);
  assert.doesNotMatch(text, /retry-safe/, 'the ledger may not advise a retry');
  notUnknown(reply);
  f.cards[0].answer('once'); await sleep(50);
  assert.equal(f.paid(), 0, 'a yes after the card\'s end sends nothing');
  assert.equal((await f.read()).isError, false, 'the next call is not held up');
});

for (const [name, end] of [['turn end', endTurn], ['Stop', stop]]) for (const yes of ['before', 'after'])
  test(`a yes in the same moment as ${name}, just ${yes} it, sends nothing`, options, async t => {
    const f = await checkout(t), result = f.click(20000);
    await f.card(1);
    if (yes === 'before') f.cards[0].answer('once');
    const ending = end(f);
    if (yes === 'after') f.cards[0].answer('once');
    await ending;
    notUnknown(await result);
    await sleep(50);
    assert.equal(f.paid(), 0);
    if (yes === 'after') assert.equal(f.cards[0].open, false, 'the card is gone');
    assert.equal((await f.read()).isError, false, 'the next call is not held up');
  });

test('a yes in the same moment as the card\'s own end sends nothing', options, async t => {
  const f = await checkout(t, { cardMs: 1200 }), result = f.click(20000);
  await f.card(1);
  const shown = Date.now();
  while (Date.now() < shown + 1200); // the deadline passes before its timer can run
  f.cards[0].answer('once');
  const reply = await result;
  assert.match(plain(reply), /No answer came/); assert.equal(f.paid(), 0); notUnknown(reply);
});

test('a cancelled call says the waiting click was not sent', options, async t => {
  const f = await checkout(t), result = f.click(20000);
  await f.card(1);
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } }); // after initialize and getApp
  const reply = await result;
  assert.doesNotMatch(plain(reply), /unconfirmed|unknown/i, plain(reply));
  assert.match(plain(reply), /USER_STOPPED.*not sent/);
  assert.equal(f.cards[0].open, false, 'the card is gone');
  f.cards[0].answer('once'); await sleep(50);
  assert.equal(f.paid(), 0);
});

test('a helper step\'s card stops the clock and ends with the call too', options, async t => {
  let questions = 0, over, held = 1500;
  const driver = { async request() { return { window: initial, text: tree(), readId: 1, delivery: 'sent-unverified' }; }, async restart() {}, async close() {} };
  const repl = createMacReplClient({ platform: 'darwin', driver, admit: () => true, environment: () => ({}),
    async inspectHelperCall(_proposal, { awaitPerson, signal }) {
      questions++;
      const answered = awaitPerson({ unsent: true });
      await Promise.race([sleep(held), new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))]);
      over = signal.aborted; answered();
      return true;
    } });
  t.after(() => repl.close());
  const setup = `var app = await cua.getApp('TextEdit', {emit:false}); var h = (${formFixture.toString()})({Name:{}}, app); void 0;`;
  const fill = { code: 'await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"}]);', timeout_ms: 1000 };
  assert.equal((await repl.execute({ code: setup })).isError, false);
  const waited = await repl.execute(fill);
  assert.doesNotMatch(plain(waited), /REPL_TIMEOUT/); assert.ok(questions > 0); assert.equal(over, false);
  held = 60000; questions = 0;
  const ended = repl.execute(fill);
  await until(() => questions > 0, 'the question');
  await repl.reset();
  assert.match(plain(await ended), /withdrawn/); notUnknown(await ended);
  await sleep(20); assert.equal(over, true);
});

// What Claude reads. A payment that can go on may not read as a stop.
for (const [mode, value] of [['default words', '0'], ['decision rows, as with the real helper', '1']]) test('a page that changed under the card, a no, and the person\'s turn after the second change: ' + mode, options, async t => {
  const name = 'SLEIGHT_GLIDE_DECISIONS', before = process.env[name];
  process.env[name] = value;
  t.after(() => { process.env[name] = before ?? '0'; });
  const f = await checkout(t), said = [];
  for (const count of [1, 2]) {
    const result = f.click(4000);
    await f.card(count); f.show(page.replaceAll('$268.00', `$${count}99.00`)); f.cards[count - 1].answer('once');
    said.push(plain(await result)); t.diagnostic(JSON.stringify(said.at(-1)));
    await f.read();
  }
  assert.match(said[0], /The page changed before click\(88\) could go out, so it was not sent: read the window, then send the step again\. sleight may ask the user again\./);
  assert.doesNotMatch(said[0], /tell the user|\bstop\b/i);
  assert.match(said[1], /The page keeps changing, so click\(88\) was not sent\. Ask the user to click it themselves\./);
  assert.match(said[1], /next=stop-tell-user/); assert.doesNotMatch(said[1], /retry-safe/);
  if (mode.startsWith('decision')) for (const text of said) assert.match(text, /^\{"v":1,"op":"click"/, 'the row comes first, the sentence with it');
  const third = await checkout(t), result = third.click(4000);
  await third.card(1); third.cards[0].answer('cancel');
  const no = plain(await result); t.diagnostic(JSON.stringify(no));
  assert.match(no, /The user declined this\. Stop and tell them/);
  assert.equal(f.paid(), 0);
});

test('the read after the yes runs on the call\'s own clock', options, async t => {
  const f = await checkout(t), result = f.click(1000);
  await f.card(1); f.slow(1600); f.cards[0].answer('once');
  const reply = await result;
  assert.match(plain(reply), /REPL_TIMEOUT/); notUnknown(reply);
  assert.doesNotMatch(plain(reply), /waiting for the user to answer/, 'they had answered');
  await sleep(1200);
  assert.equal(f.paid(), 0);
});

test('after a failed read the Stop text no longer speaks of the card', options, async t => {
  let fail = false;
  const f = await checkout(t, { nativeError: method => fail && method === 'getAXState'
    ? { code: 'AX_UNAVAILABLE', message: 'fixture', next: 'Read again.', unhealthy: false } : undefined });
  const result = f.click(20000, `await app.click(${pay}).catch(() => {}); await new Promise(() => {});`);
  await f.card(1); fail = true; f.cards[0].answer('once');
  await sleep(400);
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } });
  const reply = plain(await result);
  assert.match(reply, /USER_STOPPED/); assert.doesNotMatch(reply, /sleight's card waited/);
  assert.equal(f.paid(), 0);
});
