import assert from 'node:assert/strict';
import nodeTest from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { keyedRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { decisions, keyedFixture, runtimeFixture } from './fixtures/operation-runtime.mjs';

const conflict = 'Two options of this group report chosen, look at the picture before you go on';
const unchanged = /Radio button \d+ (?:did not change|was already chosen)/;
const read = 'await app.getAXState()';
const test = (name, body) => nodeTest(name, { skip: replWorkerSkip }, body);
// Keep the original element numbers without copying unrelated fields.
function page(body) {
  const rows = ['0 standard window Draft', '\t1 web area Form, URL: https://example.test/form'];
  for (const row of body.split('\n')) {
    const number = Number(row.trim().split(' ')[0]);
    while (rows.length < number) rows.push(`\t\t${rows.length} text Filler`);
    rows.push(row);
  }
  return 'Window: "Draft", App: TextEdit.\n' + rows.join('\n');
}
const group = (values, start = 35, safari = true) => page([
  `\t\t${start - 1} container ${safari ? '(collapsed) Theme' : 'Description: Theme'}`,
  ...['Light', 'Dark', 'Auto'].map((label, i) => {
    const flags = [!safari && i && values[i] === '1' && 'focused', values[i] === '1' && 'checked', safari && 'collapsed'].filter(Boolean);
    return `\t\t\t${start + i} radio button ${flags.length ? '(' + flags.join(', ') + ') ' : ''}${label}, Value: ${values[i]}`;
  }),
].join('\n'));

async function fixture(t, initial) {
  let current = initial, readId = 0, receipt;
  const f = await keyedRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'click') return { window, delivery: 'sent-unverified' };
    if (method === 'getAXState') return { window, text: current, readId: receipt.reused ? readId : ++readId,
      truncated: false, settled: true, ...receipt };
  } });
  async function run(code, next = current, options = {}) {
    current = next;
    receipt = options;
    const { result } = await f.call('js', { code });
    assert.equal(result.isError, false, plain(result));
    return plain(result);
  }
  await run('var app = await cua.getApp("TextEdit")');
  return run;
}

test('two checked web radios on click or read warn once per state, without refusing', async t => {
  const run = await fixture(t, group('100'));
  const clicked = await run('await app.click(36)', group('110'));
  assert.equal(clicked.split(conflict).length, 2, clicked);
  assert.doesNotMatch(clicked, unchanged);
  assert.ok(!(await run(read)).includes(conflict));
  assert.ok(!(await run(read, group('010'))).includes(conflict));
  assert.equal((await run(read, group('110'))).split(conflict).length, 2);
  assert.equal((await run(read, group('011'))).split(conflict).length, 2);
  for (const tree of [group('110').replace('web area', 'container'), group('110').replaceAll('radio button', 'checkbox'),
    group('110').replaceAll('radio button', 'toggle button'),
    group('101').replace(/\t36 radio.*\n/, '36 container\n')])
    assert.ok(!(await run(read, tree)).includes(conflict));
});

// validation-200-ab20-f62639c0513b/safari-haiku-form-checkout-G-r2, lines 42, 48, 50.
// Project only the shipping rows. The mock supplies freshness and settlement separately.
const shipping = page(`\t\t46 container (collapsed)
\t\t\t47 radio button (collapsed) Standard 5–7 business days · Free, Value: 0
\t\t50 container (collapsed)
\t\t\t51 radio button (collapsed) Express 2–3 business days · $12, Value: 0
\t\t54 container (collapsed)
\t\t\t55 radio button (collapsed) Overnight Next business day · $29, Value: 0
\t\t73 button Continue`);
test('Overnight 55 remained off after a sent click, only say so on a fresh settled read', async t => {
  const run = await fixture(t, shipping);
  const click = 'await app.click(55)';
  for (const flags of [{ settled: false }, { stillChanging: true }, { pageLoading: true }, { reused: true }]) {
    assert.doesNotMatch(await run(click, shipping, flags), unchanged);
    await run(read);
  }
  assert.doesNotMatch(await run(click, shipping.replace('/form', '/other')), unchanged);
  await run(read, shipping);
  const batch = await run(click + '; await app.click(73)');
  assert.doesNotMatch(await run(read), unchanged);
  assert.match(await run(click), /Radio button 55 did not change/);
  assert.match(batch, unchanged);
});

async function decisionPage(t, browser, initial) {
  const firefox = browser === 'firefox';
  const render = tree => tree.replaceAll('Draft', 'Shop').replace('TextEdit', firefox ? 'Firefox' : 'Safari');
  const options = { firefox, title: 'Shop', tree: render(initial),
    result: () => ({ delivery: 'sent-unverified', requiresRead: true }) };
  const f = await keyedFixture(t, options);
  return async (number, next) => {
    options.beforePost = () => { options.tree = render(next); };
    if (!number) options.tree = render(next);
    const reply = await f.js(number ? `await app.click(${number})` : read);
    assert.equal(reply.isError, false, plain(reply));
    const [answer] = decisions(reply);
    if (number) assert.deepEqual(answer.steps, [[1, number, 'sent']]);
    return plain(reply);
  };
}
test('a Safari decision keeps the sent step and separately describes the radio evidence', async t => {
  const choose = await decisionPage(t, 'safari', group('100'));
  assert.equal((await choose(36, group('110'))).split(conflict).length, 2);
  assert.ok(!(await choose(null, group('110'))).includes(conflict));
  const checkout = await decisionPage(t, 'safari', shipping);
  assert.match(await checkout(55, shipping.replace('button Continue', 'button Next')), unchanged);
});

// Object 3 is the target. A quiet read can insert a banner before it, and
// the two controls can trade places without changing the printed labels.
async function radioClick(t, { on = true, inserted = false, after } = {}) {
  const order = [0, 1, 2, 3, 4];
  const initial = group(on ? '100' : '010', 3).replaceAll('Draft', 'Shop').replace('TextEdit', 'Safari')
    .replace('Dark', 'Light').split('\n').slice(0, -1).join('\n');
  const options = { tree: initial, result: () => ({ delivery: 'sent-unverified', requiresRead: true }),
    beforePost() { if (after) order.splice(0, order.length, ...after); } };
  const f = await runtimeFixture(t, options, read => {
    if (!read.text) return read;
    const keys = order.map(i => i + 1);
    return { ...read, [Symbol.for('sleight.rowKeys')]: () => [keys] };
  });
  if (inserted) {
    order.splice(2, 0, 5);
    options.tree = initial.replace(/^(\t+)([234]) /gm, (_, tabs, n) => tabs + (+n + 1) + ' ')
      .replace('\t\t3 container', '\t\t2 text Banner\n\t\t3 container');
  }
  const reply = await f.js((inserted ? 'await app.getAXState({emit:false}); ' : '') + 'await app.click(3)');
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(f.posts, [['click', inserted ? 4 : 3]]);
  assert.deepEqual(decisions(reply).at(-1).steps, [[1, 3, 'sent']]);
  return plain(reply);
}
test('the same radio stays on', async t => {
  const reply = await radioClick(t);
  assert.match(reply, /Radio button 3 was already chosen\./);
  assert.doesNotMatch(reply, /did not change/);
});
test('the clicked radio turns on as its identically named sibling moves into its former slot', async t => {
  assert.doesNotMatch(await radioClick(t, { on: false, after: [0, 1, 2, 4, 3] }), unchanged);
});
test('a row inserted between read and click moves the native target but preserves the public number', async t => {
  assert.match(await radioClick(t, { inserted: true }), /Radio button 3 was already chosen\./);
  assert.match(await radioClick(t, { inserted: true, on: false }), /Radio button 3 did not change/);
});
test('a replacement with the same label, value and public number is not the clicked object', async t => {
  assert.doesNotMatch(await radioClick(t, { after: [5, 6, 7, 8, 9] }), unchanged);
});

// Radio-only projections from validation-200-ab20-{f62639c0513b,rest-99df505dc9d3-chrome-firefox}.
// Browser, settings variant, first radio, clicked row, resulting values and before/click/after transcript lines r1–3.
for (const [browser, variant, start, target, after, lines] of [
  ['safari', '', 35, 36, '010', ['23/30/32', '23/30/32', '16/24/26']],
  ['safari', '-helium', 35, 37, '001', ['16/31/33', '22/30/32', '20/27/29']],
  ['firefox', '', 72, 73, '010', ['13/20/22', '20/27/29', '20/33/35']],
  ['firefox', '-helium', 72, 74, '001', ['13/20/22', '13/21/93', '20/27/29']],
]) test(`${browser}-haiku-form-settings${variant}-G changes stay quiet`, async t => {
  const theme = values => group(values, start, browser === 'safari');
  const run = await decisionPage(t, browser, theme('100'));
  for (const [index, source] of lines.entries()) {
    const reply = await run(null, theme('100')) + await run(target, theme(after));
    assert.ok(!reply.includes(conflict) && !unchanged.test(reply), `r${index + 1} lines ${source}: ${reply}`);
  }
});
