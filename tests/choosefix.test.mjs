import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import * as macSafety from '../plugins/sleight/lib/mac-safety.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { glide } from './fixtures/gpay6-glide.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const window = 'Window: "Draft", App: TextEdit.\n0 standard window Draft';
const web = window + '\n\t1 web area Draft, URL: https://example.test/';
const menu = '\n\t8 menu (expanded) Secondary Actions: cancel\n\t\t9 menu item (selected, collapsed) Coast';
const select = (open, value = 'Choose', base = web) => base + '\n\t\t2 pop up button (' +
  (open ? 'expanded' : 'collapsed') + ') Region, Value: ' + value + (open ? menu : '');

function machine(before, next, onSend = () => {}, readMs = 0) {
  let clock = 0, current = before;
  const calls = [], lines = [], reads = [];
  const send = async (...args) => { calls.push(args); onSend(...args); return { delivery: 'sent-unverified' }; };
  const verbs = createIntentVerbs({
    current: () => ({ text: current }), resolve: async () => ({ row: 2, handle: 'region' }),
    scope: (_, __, run) => run(), rearm() {}, write: line => lines.push(line),
    act: send, openFor: (_, option) => send('open', option),
    selectPayment: number => macSafety.selectPayment(number, current),
    now: () => clock, sleep: async ms => { clock += ms; },
    read: async () => { clock += readMs; current = next(calls, reads.length, clock); reads.push(current); return current; },
  });
  return { calls, lines, reads, choose: option => verbs.choose(2, option), elapsed: () => clock };
}

for (const [kind, base] of [['page', web], ['native', window]]) test('base path: ' + kind + ' menu sends the pick without another read', async () => {
  const f = machine(select(false, 'Choose', base), () => select(true, 'Choose', base));
  assert.deepEqual(await f.choose('Coast'), { verb: 'choose', effect: 'choose 2 -> sent', done: true, rungs: ['choose'] });
  assert.deepEqual(f.calls, [base === web ? ['open', 'Coast'] : ['click', 2], ['click', 9]]);
  assert.deepEqual(f.reads, [select(true, 'Choose', base)]);
  assert.deepEqual(f.lines, ['choose 2 -> sent']);
});

test('base path: a missing option waits for the full menu interval and cancels once', async () => {
  const f = machine(select(false), () => select(true), undefined, 200);
  await assert.rejects(f.choose('3'), { code: 'ELEMENT_NOT_FOUND', message: 'No enabled option is named "3". The menu shows: Coast. Nothing was picked.' });
  assert.deepEqual(f.calls, [['open', '3'], ['performSecondaryAction', 8, 'cancel']]);
  assert.equal(f.reads.length, 6);
});

test('base path: a menu seen once cannot turn into a typing target', async () => {
  const f = machine(select(false), (_, n) => n ? closed('Choose') : select(true), undefined, 200);
  await assert.rejects(f.choose('Cuba'), /The menu shows: nothing/);
  assert.deepEqual(f.calls, [['open', 'Cuba']]);
});

test('base path: an editable combo keeps its text', async () => {
  const combo = web + '\n\t\t2 combo box (focused, expanded, settable) City, Value: Paris\n\t\t3 list (collapsed) Cities\n\t\t\t4 text Berlin';
  const f = machine(combo, () => combo);
  await assert.rejects(f.choose('Berlin'), /The menu shows: nothing/);
  assert.deepEqual(f.calls, [['click', 2]]);
});

const closed = (value, extra = '') => web + '\n\t\t2 pop up button (focused, collapsed) Region, Value: ' + value + extra +
  '\nThe focused UI element is 2 pop up button (focused, collapsed) Region, Value: ' + value;

test('the focused web select lost its menu, so type the whole label and read the exact result', async () => {
  const f = machine(select(false), calls => closed(calls.length > 1 ? 'Harbor workshop' : 'Choose'));
  assert.equal((await f.choose('Harbor workshop')).done, true);
  assert.deepEqual(f.calls, [['open', 'Harbor workshop'], ['typeText', 'Harbor workshop']]);
  assert.equal(f.reads.at(-1), closed('Harbor workshop'));
});

test('a shared prefix is not a match and the prior selection comes back', async () => {
  const f = machine(select(false), calls => closed(calls.length === 2 ? 'Coastal road' : 'Choose'));
  await assert.rejects(f.choose('Coast'), /Coastal road.*restored.*Choose.*same letters/i);
  assert.deepEqual(f.calls, [['open', 'Coast'], ['typeText', 'Coast'], ['typeText', 'Choose']]);
  assert.equal(f.reads.at(-1), closed('Choose'));
});

test('a missing label with no value change needs no more input', async () => {
  const f = machine(select(false), () => closed('Choose'));
  await assert.rejects(f.choose('Zinc'), /could not read the menu.*unchanged/i);
  assert.deepEqual(f.calls, [['open', 'Zinc'], ['typeText', 'Zinc']]);
});

test('a select that exposes its options reports them without type-ahead on a miss', async () => {
  const f = machine(select(false), () => closed('Choose', '\n\t\t\t3 menu item (collapsed) Coast\n\t\t\t4 menu item (collapsed) Forest'));
  await assert.rejects(f.choose('Sea'), /The menu shows: Coast, Forest/);
  assert.deepEqual(f.calls, [['open', 'Sea']]);
});

test('a changed page after typing gets no restore keys or claim of success', async () => {
  const f = machine(select(false), calls => calls.length === 1 ? closed('Choose') : closed('Coast').replace('example.test', 'other.test'));
  await assert.rejects(f.choose('Coast'), /document changed/i);
  assert.match(f.lines.join(' '), /Other options may have been selected for a moment on the way/);
  assert.deepEqual(f.calls, [['open', 'Coast'], ['typeText', 'Coast']]);
});

test('an unrelated partial match reports the actual choice and a failed restoration honestly', async () => {
  const f = machine(select(false), calls => closed(calls.length === 1 ? 'Choose' : 'Music'));
  await assert.rejects(f.choose('Museum'), /Music.*could not restore/i);
  assert.deepEqual(f.calls, [['open', 'Museum'], ['typeText', 'Museum'], ['typeText', 'Choose']]);
});

test('the parent sends the option click and a single type-ahead without Return', { skip: replWorkerSkip }, async t => {
  const calls = [];
  let reads = 0;
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'getAXState') return { window, readId: ++reads, truncated: false,
      text: !calls.length ? select(false) : closed(calls.length === 1 ? 'Choose' : 'Coast') };
    if (!['click', 'pressKey', 'typeText'].includes(method)) return;
    calls.push([method, ...params.args]);
    return { window, delivery: 'sent-unverified' };
  } });
  const js = async code => (await f.call('js', { code, timeout_ms: 8000 })).result;
  const read = await js('var app = await cua.getApp("TextEdit"); await app.getAXState();');
  assert.equal(read.isError, false, plain(read));
  const reply = await js('await app.choose(2, "Coast");');
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(calls, [['click', 2], ['typeText', 'Coast']]);
});

// Firefox: a closed select matches the typed prefix per character, first match after the current one, and fires change.
function typeahead(options, value) {
  const changes = []; let prefix = '';
  return { changes, get value() { return value; }, reset() { prefix = ''; },
    type(text) { for (const c of text) { prefix += c.toLowerCase();
      const at = options.indexOf(value), turn = prefix.length === 1 ? at + 1 : at;
      const hit = [...options.slice(turn), ...options.slice(0, turn)].find(o => o.toLowerCase().startsWith(prefix));
      if (hit && hit !== value) { value = hit; changes.push(hit); } } } };
}

const warning = 'Other options may have been selected for a moment on the way.';
test('the first value is exact even though the page saw two changes', async () => {
  const s = typeahead(['Choose', 'Canada', 'Cuba'], 'Choose');
  const f = machine(select(false), () => closed(s.value), (method, text) => method === 'typeText' && s.type(text), 200);
  assert.equal((await f.choose('Cuba')).done, true);
  assert.deepEqual(s.changes, ['Canada', 'Cuba']);
  assert.equal(f.reads.length, 3, 'two closed reads before typing, then the exact value');
  assert.ok(!f.lines.includes(warning));
});

for (const interim of ['Choose', 'Canada']) test('the value arrives 300 ms after typing, first read shows ' + interim, async () => {
  let at = Infinity;
  const f = machine(select(false), (_, n, clock) => closed(at === Infinity ? 'Choose' : clock >= at ? 'Cuba' : interim),
    method => { if (method === 'typeText') at = f.elapsed() + 300; }, 200);
  assert.equal((await f.choose('Cuba')).done, true);
  assert.deepEqual(f.calls, [['open', 'Cuba'], ['typeText', 'Cuba']]);
  assert.ok(f.lines.join(' ').includes(warning));
});

test('one collapsed read before an open menu does not start type-ahead', async () => {
  const f = machine(select(false), (calls, n) => !n ? closed('Choose') : calls.length === 1 ? select(true) : closed('Coast'), undefined, 200);
  assert.equal((await f.choose('Coast')).done, true);
  assert.deepEqual(f.calls, [['open', 'Coast'], ['click', 9]]);
  assert.equal(f.reads.length, 2);
});

test('count enabled choices with the same name on a collapsed select', async () => {
  const f = machine(select(false), () => closed('Choose', '\n\t\t\t3 menu item (collapsed) Cuba\n\t\t\t4 menu item (collapsed) Cuba'));
  await assert.rejects(f.choose('Cuba'), /2 .*Cuba/);
  assert.deepEqual(f.calls, [['open', 'Cuba']]);
});

test('the restore itself can pass another option', async () => {
  const s = typeahead(['Choose a trip', 'Coastal road', 'Coast'], 'Choose a trip');
  const f = machine(select(false, s.value), () => closed(s.value), (method, text) => {
    if (method === 'typeText') { s.reset(); s.type(text); }
  }, 200);
  await assert.rejects(f.choose('Coast'), /Restored "Choose a trip"/);
  assert.deepEqual(s.changes, ['Coastal road', 'Coast', 'Choose a trip']);
  assert.ok(f.lines.join(' ').includes(warning));
});

for (const other of ['Pay now', 'Buy now']) test('a readable payment option prevents typing past ' + other, async () => {
  const f = machine(select(false), () => closed('Choose', '\n\t\t\t3 option ' + other + '\n\t\t\t4 option Post office'));
  await assert.rejects(f.choose('Post office'), /click.*row/i);
  assert.deepEqual(f.calls, [['open', 'Post office']]);
});

test('the partial match brings up a total and blocks restoration', async () => {
  const s = typeahead(['Choose', 'Coastal road', 'Coast'], 'Choose');
  const f = machine(select(false), () => closed(s.value, s.value === 'Choose' ? '' : '\n\t\t3 text Total $12.00\n\t\t4 button Place order'),
    (method, text) => method === 'typeText' && s.type(text), 200);
  await assert.rejects(f.choose('Coast'), /"Coastal road" is selected.*could not restore/i);
  assert.deepEqual(f.calls, [['open', 'Coast'], ['typeText', 'Coast']]);
});

test('a failed restore names the final selection even if it changed again', async () => {
  const f = machine(select(false), calls => closed(['Choose', 'Coastal road', 'Chocolate'][calls.length - 1]));
  await assert.rejects(f.choose('Coast'), /"Chocolate" is selected.*could not restore/i);
});

for (const code of ['PERSON_TOOK_OVER', 'USER_STOPPED']) test(code + ' after the first letter', async () => {
  const s = typeahead(['Choose', 'Canada', 'Cuba'], 'Choose');
  const stop = Object.assign(Error(code), { code, delivery: 'sent-unverified' });
  const f = machine(select(false), () => closed(s.value), (method, text) => {
    if (method === 'typeText') { s.type(text[0]); throw stop; }
  }, 200);
  await assert.rejects(f.choose('Cuba'), error => error === stop && error.message === code);
  assert.equal(s.value, 'Canada');
  assert.match(f.lines.join(' '), /list may have changed/i);
  assert.equal(f.calls.length, 2);
  assert.equal(f.reads.length, 2);
});

test('the person stops restoration before it sends a letter', async () => {
  const s = typeahead(['Choose', 'Coastal road', 'Coast'], 'Choose');
  const stop = Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent' });
  const f = machine(select(false), () => closed(s.value), (method, text) => {
    if (method !== 'typeText') return;
    if (text === 'Choose') throw stop;
    s.type(text);
  }, 200);
  await assert.rejects(f.choose('Coast'), error => error === stop);
  assert.match(f.lines.join(' '), /"Coastal road" is selected/i);
  assert.equal(f.calls.length, 3);
});

const variants = [
  ['priced cart', '\n\t\t3 text Red mug, $12.00\n\t\t4 button Place order', true],
  ['no price', '\n\t\t3 text Red mug\n\t\t4 button Continue', false],
  ['price only', '\n\t\t3 text Red mug, $12.00\n\t\t4 button Continue', false],
  ['unpriced order', '\n\t\t3 text Red mug\n\t\t4 button Place order', true],
  ['unpriced buy', '\n\t\t3 button Buy now', true],
  ['order link', '\n\t\t3 link Place order', true],
  ['buy link', '\n\t\t3 link Buy now', true],
  ['ordinary link', '\n\t\t3 link Continue', false],
  ['nothing', '', false],
];
for (const [option, url, card, variant, extra = variants[0][1], blocked = true] of [
  ['Pay now', 'https://shop.test/checkout', false], ['Pay now', 'https://example.test/', false],
  ['Pay now', 'https://example.test/', true], ['Post office', 'https://example.test/', true],
  ['Post office', 'https://shop.test/cart', true],
  ...variants.flatMap(page => ['Pay now', 'Post office'].map(name => [name, 'https://shop.test/step', true, ...page])),
]) test('parent payment judgement ' + option + ' ' + url + ' card=' + card + ' ' + (variant || 'Region'), { skip: replWorkerSkip }, async t => {
  const s = typeahead(['Choose', 'Pay now', 'Post office'], 'Choose'), calls = [];
  let reads = 0, cards = 0;
  const f = await parityRuntime(t, { ...card && { paymentCardFactory: () => ({ async ask() { cards++; }, close() {} }) },
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false,
        text: closed(s.value, extra).replace('https://example.test/', url).replaceAll('Region', variant ? 'Payment' : 'Region') };
      if (!['click', 'pressKey', 'typeText'].includes(method)) return;
      calls.push([method, ...params.args]); if (method === 'typeText') s.type(params.args[0]);
      return { window, delivery: 'sent-unverified' };
    } });
  const js = async code => (await f.call('js', { code, timeout_ms: 15000 })).result;
  const first = await js('var app = await cua.getApp("TextEdit"); await app.getAXState();');
  assert.equal(first.isError, false, plain(first));
  const reply = await js(`await app.choose(2, ${JSON.stringify(option)});`);
  if (option === 'Post office' && !blocked) {
    assert.equal(reply.isError, false, plain(reply));
    assert.equal(s.value, option);
    assert.equal(cards, 0);
    return;
  }
  assert.equal(reply.isError, true, plain(reply));
  assert.deepEqual(s.changes, []);
  if (option === 'Post office') {
    assert.match(plain(reply), /could not read the menu.*click.*row/i);
    assert.deepEqual(calls, [['click', 2]]);
    assert.equal(cards, 0);
  } else {
    assert.deepEqual(calls, []);
    if (card) assert.ok(cards);
  }
});
for (const [label, body] of [['select', '2 pop up button (focused, collapsed) Country, Value: Choose'], ['combo', '2 combo box (focused, expanded, settable) Country, Value: Paris']])
  for (const text of ['Cuba', 'United States', 'Pay now']) test(`ordinary ${label} typeText ${text} on a checkout page`, async t => {
    const h = await glide(t, { paymentChoice: 'cancel' });
    await h.read(['Window: "Checkout", App: Safari.', '0 standard window Checkout', '\t1 web area Checkout, URL: https://shop.test/checkout', '\t\t' + body,
      '\t\t3 text Total $12.00', '\t\t4 button Pay $12.00', 'The focused UI element is ' + body].join('\n'));
    await h.safety.request('typeText', h.params([text]), h.context());
    assert.equal(h.cards.length, 0);
  });

// Closed select with a shifted native offset or a fresh number after navigation.
const form = (lead, value, extra = []) => {
  const rows = ['1 web area Draft, URL: https://example.test/', ...lead.map((s, i) => `\t${i + 2} ${s}`)];
  const n = rows.length + 1, body = `${n} pop up button (focused, collapsed) Region, Value: ${value}`;
  rows.push('\t' + body, ...extra.map((s, i) => `\t\t${n + 1 + i} ${s}`));
  return 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n' + rows.map(r => '\t' + r).join('\n') +
    '\nThe focused UI element is ' + body;
};
for (const [name, lead1, lead2, ids, target, extra, option] of [
  ['select did not move', [], [], [1,2,3], 2, [], 'Post office'],
  ['a row came in above the select', [], ['text New'], [1,2,100,3], 2, [], 'Post office'],
  ['new page in the same window, all rows replaced', ['text A','text B'], ['text C','text D'], [1,2,200,201,202], 'fresh', [], 'Post office'],
  ['readable Pay option, select did not move', [], [], [1,2,3,300,301], 2, ['option Pay now','option Post office'], 'Post office'],
  ['readable Pay option, a row came in above', [], ['text New'], [1,2,100,3,300,301], 2, ['option Pay now','option Post office'], 'Post office'],
]) test('choose: ' + name, { skip: replWorkerSkip }, async t => {
  const s = typeahead(['Choose','Pay now','Post office'], 'Choose'), calls = [];
  let reads = 0, second = false, cards = 0;
  const f = await parityRuntime(t, { paymentCardFactory: () => ({ async ask() { cards++; }, close() {} }),
    nativeRequest(method, params, window) {
      if (method === 'getAXState') { const text = form(second ? lead2 : lead1, s.value, second ? extra : []);
        const n = (text.match(/^\t*\d+ /gm) ?? []).length;
        return { window, readId: ++reads, truncated: false, text,
          rowKeys: [second ? ids : Array.from({ length: n }, (_, i) => i + 1)] }; }
      if (!['click','pressKey','typeText','performSecondaryAction'].includes(method)) return;
      calls.push([method, ...params.args]); if (method === 'typeText') s.type(params.args[0]);
      return { window, delivery: 'sent-unverified' };
    } });
  const js = async code => (await f.call('js', { code, timeout_ms: 15000 })).result;
  await js('var app = await cua.getApp("TextEdit"); await app.getAXState();');
  second = true;
  const shown = plain(await js('await app.getAXState({disableDiffing:true});'));
  const n = target === 'fresh' ? Number(/(\d+) pop up button/.exec(shown)[1]) : target;
  const reply = await js(`await app.choose(${n}, ${JSON.stringify(option)});`);
  const native = 2 + lead2.length;
  assert.equal(n, target === 'fresh' ? 7 : 2, shown);
  assert.equal(cards, 0);
  if (extra.length) {
    assert.deepEqual(calls, [['click', native]], plain(reply));
    assert.deepEqual(s.changes, []);
    assert.equal(reply.isError, true, plain(reply));
  } else {
    assert.deepEqual(calls, [['click', native], ['typeText', option]], plain(reply));
    assert.deepEqual(s.changes, ['Pay now', option]);
    assert.match(plain(reply), /selected/i);
  }
});
