import nodeTest from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { fixture, text, RUNTIME, SETTLE } from './fixtures/grf1-runtime.mjs';

const test = (name, body) => nodeTest(name, { skip: replWorkerSkip }, body);

// Match the bank's compact state.text display, also on the inert driver.
nodeTest.before(() => { RUNTIME.decisions = '1'; });
nodeTest.after(() => { delete RUNTIME.decisions; });

// AB20 G. Distinct field, selected item and later value rows, with unrelated chrome removed.
// Dropdown r1 #3/4 and #6/7, travel r1 #11/13 and #14/15, survey p09 r3 #7/8.
// The last survey read followed a second click. Replaying that value does not date its arrival.
const cases = [
  [13, 22, 'Region', 20, ['Choose a region', 'Coast', 'Forest']],
  [16, 24, 'Workshop', 21, ['Choose a workshop', 'Dune workshop', 'Harbor workshop']],
  [32, 65, 'Country', 61, ['Choose a country', 'Canada', 'Chile', 'Japan', 'Kenya', 'Norway', 'Portugal']],
  [36, 65, 'City', 61, ['Choose a city', 'Fukuoka', 'Osaka', 'Sapporo', 'Tokyo']],
  [164, 177, 'How many times?', 173, ['Choose', 'Once', 'Twice', '3 times', '4 or more times']],
];
async function replay(t, [field, item, name, menu, labels], { raw, stays, immediate, replacement, wait, capped, command, first } = {}) {
  const option = labels[item - menu - 1];
  let pressed = false, reads = 0;
  const tree = (open, selected, label = name) => [
    'Window: "Form", App: Safari.', '0 standard window Form', '\t1 web area URL: https://example.test/',
    ...Array.from({ length: field - 2 }, (_, i) => '\t\t' + (i + 2) + ' container'),
    '\t\t' + field + ' pop up button (' + (field > 16 ? 'focused, ' : '') + (open ? 'expanded' : 'collapsed') +
      ') ' + label + ', Value: ' + (open || !selected ? labels[0] : option),
    ...Array.from({ length: menu - field - 1 }, (_, i) => wait && i === 2 ?
      '\t\t16 pop up button (disabled, collapsed) Workshop, Value: Choose a region first' : open && !i && field > 16 ?
      '\t\t\t' + (field + 1) + ' menu (expanded) Secondary Actions: cancel' : '\t\t' + (field + i + 1) + ' container'),
    ...open ? ['\t' + menu + ' menu (expanded) Secondary Actions: cancel',
      ...labels.map((s, i) => '\t\t' + (menu + i + 1) + ' menu item (' + (s === (selected ? option : labels[0]) ? 'selected' : 'selectable') +
        ', collapsed) ' + s + ', ID: ' + (command ? 'showInfo:' : '_popUpItemAction:'))] : [],
  ].join('\n');
  const f = await fixture(t, { app: 'Safari', title: 'Form', bundleId: 'com.apple.Safari', treeText: tree(raw, false),
    act(method, params, view) {
      pressed = params.args[0] === item;
      view.lines.splice(0, view.lines.length, ...tree(true, pressed).split('\n'));
      return { delivery: 'sent-unverified', retry: 'read-first', ...pressed ? { semantics: 'menu-accessibility' } : {} };
    },
    onRead(read) {
      if (pressed && (++reads > 1 || immediate) && !stays) read.text = tree(false, true, replacement);
      if (pressed && reads === 1 && capped) read.settled = false;
      if (pressed && reads === 1) Object.assign(read, first);
      return read;
    } });
  const code = raw ? 'await app.click(' + item + ');' : 'await app.choose(' + field + ', ' + JSON.stringify(option) + ');';
  const result = await f.js(code + (wait ? ' await app.waitFor({ text: "Workshop" });' : '') + ' await app.getAXState();');
  const out = text(result);
  t.diagnostic(JSON.stringify({ field, reads, rows: out.match(/(?:Menu [^.\n]+\.|pop up button \([^)]*\) [^"\n]+)/g) }));
  assert.equal(result.isError, false, out);
  assert.deepEqual(f.inputs(), [...raw ? [] : [['click', field]], ['click', item]]);
  const post = f.calls.filter(c => c.method === 'getAXState' && c.params.settleCapMs);
  assert.equal(post.length, 1, 'no second settle');
  return { out, reads };
}
test('quiet on the expanded tree cannot certify a changed or unmatched retry', async t => {
  for (const replacement of [undefined, 'Other']) {
    const { out, reads } = await replay(t, cases[0], { raw: true, replacement });
    assert.equal(reads, 2);
    assert.match(out, /Value: Coast/);
    assert.match(out, /"settled":false/);
  }
  const fast = await replay(t, cases[0], { raw: true, immediate: true });
  assert.match(fast.out, /"settled":true/);
});
test('a plain read of the committed value cannot upgrade a capped settle', async t => {
  const { out } = await replay(t, cases[0], { raw: true, capped: true });
  assert.match(out, /Value: Coast/);
  assert.match(out, /"settled":false/);
});
test('a pending popup remains unsettled even after a quiet read', async t => {
  const { out } = await replay(t, cases[0], { raw: true, stays: true });
  assert.match(out, /Menu still open/);
  assert.match(out, /"settled":false/);
});
for (const first of [{ newWindows: [{ title: 'Preview', windowId: '39425' }] }, { reason: 'window-changed' },
  { focusChanged: true }, { personTookOver: true }, { personPaused: true }])
  test('preserve the first menu read on ' + Object.keys(first)[0], async t => {
    const { reads, out } = await replay(t, cases[0], { raw: true, first });
    assert.equal(reads, 1);
    if (first.newWindows) assert.match(out, /Preview.*39425/);
    if (!first.personPaused) assert.match(out, /Menu still open/);
  });
test('a command menu next to an expanded field gets no popup retry or warning', async t => {
  const { out, reads } = await replay(t, cases[0], { raw: true, command: true, stays: true });
  assert.equal(reads, 1);
  assert.doesNotMatch(out, /Menu still open/);
});
for (const row of cases) test('AB20 one look after ' + row[2], async t => {
  const { reads, out } = await replay(t, row, { raw: row[0] === 16 });
  assert.ok(out.includes(row[2] + ', Value: ' + row[4][row[1] - row[3] - 1]), out);
  assert.equal(reads, 2);
  assert.doesNotMatch(out, /still open|^\+ .*menu item \(selected/m);
  assert.match(out, /"state":/);
  const fast = await replay(t, row, { raw: true, immediate: true });
  assert.equal(fast.reads, 1);
  assert.doesNotMatch(fast.out, /still open/);
});
test('navigation-ready with a changing page cannot report settled', async t => {
  const reason = SETTLE.reason;
  t.after(() => { SETTLE.reason = reason; delete SETTLE.stillChanging; });
  Object.assign(SETTLE, { reason: 'navigation-ready', stillChanging: true });
  const f = await fixture(t, { app: 'Safari', title: 'News', bundleId: 'com.apple.Safari',
    treeText: 'Window: "News", App: Safari.\n0 standard window News\n\t1 web area URL: https://example.test/\n\t\t2 button Next',
    act(method, params, tree) {
      tree.edit(1, line => line + 'next');
      return { delivery: 'sent-unverified', retry: 'read-first' };
    }, onRead: read => ({ ...read, settled: true }) });
  const out = text(await f.js('await app.click(2); await app.getAXState();'));
  assert.match(out, /still changing/);
  assert.match(out, /"settled":false/);
});
test('AB20 slow dropdown r1 #2 may still be open, even after waitFor', async t => {
  const { reads, out } = await replay(t, cases[0], { stays: true, wait: true });
  assert.match(out, /Menu still open/);
  assert.equal(reads, 3, 'waitFor, display, one check');
  assert.doesNotMatch(out, /Value: Coast/);
  const other = await replay(t, cases[1], { raw: true, replacement: 'Other' });
  assert.doesNotMatch(other.out, /Workshop, Value: Harbor workshop|committed/);
});
