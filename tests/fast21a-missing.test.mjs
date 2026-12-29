import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

test('AB20 survey p09 r1 #5, 3 is absent and 3 times is not an exact match', async t => {
  const closed = 'Window: "Survey", App: Browser.\n0 standard window Survey\n\t1 web area\n\t\t162 pop up button (collapsed) How many times?, Value: Choose';
  const open = closed.replace('collapsed', 'expanded') + '\n\t171 menu (expanded) Secondary Actions: cancel\n' +
    ['Choose', 'Once', 'Twice', '3 times', '4 or more times'].map((s, i) =>
      '\t\t' + (172 + i) + ' menu item (' + (i ? 'selectable' : 'selected') + ', collapsed) ' + s + ', ID: _popUpItemAction:').join('\n');
  for (const truncated of [false, true]) {
    let now = 0, reads = 0;
    const calls = [];
    const verbs = createIntentVerbs({ current: () => ({ text: closed }), scope: (_, __, fn) => fn(),
      resolve: () => ({ row: 162 }), openFor: () => calls.push('open'), act: (...args) => calls.push(args),
      now: () => now, sleep: ms => { now += ms; }, read() { reads++; return { text: open, truncated }; } });
    await assert.rejects(verbs.choose(162, '3'), e => {
      t.diagnostic(JSON.stringify({ reads, now, message: e.message }));
      return e.code === 'ELEMENT_NOT_FOUND' && e.message.includes('Choose, Once, Twice, 3 times, 4 or more times');
    });
    assert.deepEqual(calls, ['open', ['performSecondaryAction', 171, 'cancel']]);
    assert.equal(now, 1500);
  }
});

test('a selected placeholder and complete AX walk do not rule out a late option', async () => {
  const closed = 'Window: "Trip", App: Browser.\n0 standard window Trip\n\t1 web area\n\t\t36 pop up button (collapsed) City, Value: Choose a city';
  const menu = closed.replace('collapsed', 'expanded') + '\n\t61 menu (expanded) Secondary Actions: cancel\n' +
    '\t\t62 menu item (selected, collapsed) Choose a city, ID: _popUpItemAction:';
  let now = 0, reads = 0;
  const calls = [];
  const verbs = createIntentVerbs({ current: () => ({ text: closed }), scope: (_, __, fn) => fn(),
    rearm() {}, write(line) { assert.equal(line, 'choose 36 -> sent'); },
    resolve: () => ({ row: 36 }), openFor: () => calls.push('open'), act: (...args) => calls.push(args),
    now: () => now, sleep: ms => { now += ms; }, read() { return { text: ++reads < 3 ? menu :
      menu + '\n\t\t63 menu item (selectable, collapsed) Sapporo, ID: _popUpItemAction:' }; } });
  await verbs.choose(36, 'Sapporo');
  assert.deepEqual(calls, ['open', ['click', 63]]);
  assert.equal(reads, 3);
});
