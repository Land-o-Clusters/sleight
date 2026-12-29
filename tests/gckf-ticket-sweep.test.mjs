// GCK-F (GCK1-fable 2.2, 3.2 S1 and F3 at the helper): the native InputTicket stops every later input post when
// Stop, the screen lock or secure input arrives after post k, for every k. This is the gdp1b sweep harness on the base
// tree: recorded cells replay in the real fixture driver and parent admission (scripts/engine-conformance.mjs), and
// tests/fixtures/engine-conformance/driver.swift fires one event right after the k-th post through the source the
// path reads: Stop through the protocol's latch, the lock through the session dictionary, secure input through the
// session's reading. Releases (a button or key up that ends a held unit) may follow. Person input after post k is
// not swept here: the base's per-post person latch closes on the 10 ms held-state tick, and P1 covers it
// deterministically (scripts/invariants/native.mjs).
// Trees are recorded:
// - tests/fixtures/gckf/safari-signin.tree.txt: copied from gdp1-opus tests/fixtures/gdp1/ (gcl1-live/safari-haiku-handoff-G-r1, transcript line 182).
// - tests/fixtures/engine-conformance/01, 04, 05, 09: see cases.mjs there. gdp1b's chord cell (01's own code) is left out:
//   the flag-off path refuses its first key (KEY_FOCUS_UNAVAILABLE) and posts nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parserSkip, KEYS, PRESSES, firstRefusal, outcome, sweep, violations } from './fixtures/gckf-ticket-sweep.mjs';

test('GCK-F the ticket stops every input post after Stop, the lock or secure input at post k', {
  skip: parserSkip || process.platform !== 'darwin', timeout: 900000,
}, async t => {
  const { clean, result, list } = await sweep();
  // The base's proof path refuses typeText in these trees before any key (KEY_FOCUS_UNAVAILABLE, as gdp1b found with the
  // flag off), so the clean run requires only that every cell posts; the sweep covers the posts it makes.
  const posting = clean.cells.filter(c => c.harnessLog.posts.some(kind => PRESSES.has(kind)));
  assert.ok(posting.length >= 2 && posting.some(c => c.harnessLog.posts.some(kind => KEYS.has(kind))),
    JSON.stringify(clean.cells.map(c => [c.task, c.verdicts.map(outcome)])));
  assert.equal(result.replayed, list.length, JSON.stringify(result.skipped));
  assert.deepEqual(violations(result), []);
  const codes = {};
  for (const c of result.cells) {
    const [task, event] = c.task.split('/');
    (codes[`${task}/${event}`] ??= new Set()).add(firstRefusal(c)?.code ?? 'none');
  }
  t.diagnostic(JSON.stringify({ cells: list.length, clean: Object.fromEntries(clean.cells.map(c => [c.task, c.verdicts.map(outcome)])), posts: Object.fromEntries(clean.cells.map(c => [c.task, c.harnessLog.posts.filter(k => k !== 'call')])),
    codes: Object.fromEntries(Object.entries(codes).map(([k, v]) => [k, [...v]])) }));
});
