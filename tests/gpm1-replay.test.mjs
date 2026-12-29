import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
if (process.env.GPM1_DELIVERY_MUTANT) {
  const variants = {
    'withhold-known': ['removalDiffs: !actionNumbers', 'removalDiffs: true'],
    'grant-hidden': ["if (!selector && entry.belief?.get(target) !== beliefKey(delivered.lines[target])) stale(MAC_READ_REFUSAL_DETAILS['no-row']);", ''],
    'grant-failed-write': ['if (error) { for (const key of [...affected, ...recoveries.keys()]) mark(key); return; }', ''],
    'grant-withheld': ['const canDeliver = snapshot => allowDelivery || allowRecovery.has(snapshot);', 'const canDeliver = () => true;'],
  };
  const pair = variants[process.env.GPM1_DELIVERY_MUTANT]; assert.ok(pair);
  registerHooks({ load(url, ctx, next) {
    const loaded = next(url, ctx); if (!url.endsWith('/mac-driver/diff.mjs')) return loaded;
    assert.ok(String(loaded.source).includes(pair[0]), 'variant anchor');
    return { ...loaded, source: String(loaded.source).replace(pair[0], pair[1]) };
  } });
}
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { recordedReadBanks, auditDisplayedRead, recordedKeys } = await import('../scripts/runtime-read-replay.mjs');
const item = text => ({ type: 'text', text });
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.calculator', app: 'Calculator', title: 'Calculator', identityVerified: true };
const recordings = new WeakMap();
function observe(s, readId, text) {
  if (!recordings.has(s)) recordings.set(s, new Map());
  const keys = recordedKeys(text, recordings.get(s));
  return s.read({ window, readId, text, [Symbol.for('sleight.rowKeys')]: () => [keys], truncated: false });
}
const output = b => b.content.map(i => i.text ?? '').join('\n');
const cells = JSON.parse(readFileSync(new URL('./fixtures/gpm1-calculator-cells.json', import.meta.url), 'utf8'));

const expectedValues = {r1:['0','4','42','42 ×','42 × 4','42 × 42','1764'], r3:['0','7','71','71 × 71','5041']};

for (const run of cells) test('GPM1 GLS4 ' + run.run + ' recorded post-action observations through prepareDisplay', t => {
  let oldTreeBytes = 0, oldActionResultBytes = 0, postTreeBytes = 0, actionCells = 0, fullFallbacks = 0;
  for (const [index, cell] of run.cells.entries()) {
    const s = createMacReadState(), before = observe(s, 1, cell.before);
    s.prepareDisplay([item(before.text)], [before], { compact: true }).commit();
    const after = observe(s, 2, cell.after);
    const batch = s.prepareDisplay([item(after.text)], [after], { compact: true });
    const shown = output(batch); batch.commit();
    const values = [...shown.matchAll(/^(?:\+ )?\t*\d+ .*Edit field, Value: (.*)$/gm)].map(match => match[1]);
    assert.deepEqual(values, [expectedValues[run.run][index]], cell.code + '\n' + shown);
    // GLS2 E8 requires a whole tree when the refreshed diff exceeds 60 percent.
    // Identical lines keep their numbers across Last Expression insertions.
    // New lines take numbers in order of appearance, including the Edit value.
    const objects = new Map();
    recordedKeys(cell.before, objects);
    const numbers = recordedKeys(cell.after, objects).map(k => k - 1);
    const expected = cell.after.replace(/^(\t*)(\d+) /gm, (_, tabs, n) => tabs + numbers[n] + ' ');
    if (shown === expected) fullFallbacks++;
    else assert.equal((shown.match(/^\+ .*Edit field, Value:/gm) ?? []).length, 1, cell.code + '\n' + shown);
    assert.equal(s.displayContext(window).Ok, expected);
    actionCells += cell.actionCells;
    oldTreeBytes += Buffer.byteLength(cell.after); oldActionResultBytes += cell.oldResultBytes;
    postTreeBytes += Buffer.byteLength(shown);
  }
  t.diagnostic(JSON.stringify({ run: run.run, cells: run.cells.length, oldTreeBytes, postTreeBytes, oldActionResultBytes,
    actionCells, fullFallbacks, oldTurns: actionCells + run.cells.length, postTurns: actionCells,
    scope: 'tree text bytes only; action receipts excluded from byte comparison; turns remove verification reads, no model run' }));
});

function policy(actionNumbers) {
  const totals = { displayBytes: 0, recoveryBytes: 0, recoveryTurns: 0, withheldRows: 0, displayTurns: 0 };
  for (const sequence of recordedReadBanks()[0].sequences) {
    const s = createMacReadState();
    let previous;
    for (const [i, tree] of sequence.entries()) {
      const snapshot = observe(s, i + 1, tree);
      const b = s.prepareDisplay([item(snapshot.text)], [snapshot], { compact: true, actionNumbers });
      const shown = output(b); b.commit();
      if (previous) {
        totals.displayBytes += Buffer.byteLength(shown); totals.displayTurns++;
        const audit = shown === snapshot.text ? { refusedRenumberedLines: 0 } : auditDisplayedRead(previous, snapshot.text, shown, s, snapshot);
        totals.withheldRows += audit.refusedRenumberedLines;
        if (audit.refusedRenumberedLines) {
          // One recovery read per affected frame, shared by all its hidden rows.
          const recovery = s.prepareDisplay([item(snapshot.text)], [snapshot], { compact: true, forceFull: new Set([snapshot]) });
          totals.recoveryBytes += Buffer.byteLength(output(recovery)); totals.recoveryTurns++;
          recovery.commit();
        }
      }
      previous = snapshot.text;
    }
  }
  return { ...totals, netBytes: totals.displayBytes + totals.recoveryBytes, netTurns: totals.displayTurns + totals.recoveryTurns };
}

test('GPM1 RRD1 known-number policy costs fewer net bytes and recovery turns on recorded Calculator', t => {
  const withheld = policy(false), known = policy(true);
  t.diagnostic(JSON.stringify({ withheld, known }));
  // gturns1 (gint43d): sequence 1's second read repeats its first exactly, so in both arms its "no change" line ends with
  // UNCHANGED_NUMBERS_CURRENT in place of the final period: 41 more display bytes each (6808 and 10830 before).
  // D157 deleted the withheld renumbered rows, so the compact arm now needs no recovery read either (it withheld 157
  // rows and cost 5 recovery turns, 15131 net bytes, before the strip).
  // With stable numbers, unchanged rows no longer need extra lines after an insertion.
  assert.deepEqual(withheld, { displayBytes: 5822, recoveryBytes: 0, recoveryTurns: 0, withheldRows: 0, displayTurns: 10, netBytes: 5822, netTurns: 10 });
  assert.equal(known.withheldRows, 0);
  assert.equal(known.recoveryTurns, 0);
  assert.equal(known.displayTurns, 10);
});

test('GPM1 failed output callback keeps the earlier display context', () => {
  const s = createMacReadState(), before = cells[0].cells[0].before, after = cells[0].cells[0].after;
  const a = observe(s, 1, before); s.prepareDisplay([item(before)], [a], { compact: true }).commit();
  const b = observe(s, 2, after); s.prepareDisplay([item(after)], [b], { compact: true }).commit(Error('broken stdout'));
  assert.equal(s.displayContext(window).F, before);
  // D157 deleted the STALE_READ refusal of a number from the undelivered tree; it binds the newest read.
});

test('gref2b2 a complete acknowledged tree with delivery disabled is not delivered', () => {
  const s = createMacReadState(), before = cells[0].cells[0].before, after = cells[0].cells[0].after;
  const a = observe(s, 1, before);
  s.prepareDisplay([item(before)], [a], { compact: true }).commit();
  const b = observe(s, 2, after);
  const batch = s.prepareDisplay([item(after)], [b], { compact: true, allowDelivery: false });
  batch.commit();
  assert.equal(s.displayContext(window).F, before);
  assert.equal(batch.deliveredSnapshots.size, 0);
  // D157 deleted the STALE_READ refusal (step=worker-copy) of a number from the withheld tree.
});
