import test from 'node:test';
import assert from 'node:assert/strict';
import { macCommandSkip } from './requirements.mjs';
import { run } from './fixtures/chv9-host.mjs';

for (const path of ['legacy', 'stage']) {
  for (const mode of ['crop', 'extras', 'flip-shift']) {
    test('CHV9 production install ' + mode + ' via ' + path, { skip: macCommandSkip('xcrun'), timeout: 900000 }, t => {
      const rows = run(t, mode, { path });
      rows.forEach(row => t.diagnostic(JSON.stringify(row)));
      verifyInstall(rows, mode);
    });
  }
}
test('perch reuses layers, resets opacity and only masks a masked plan', { skip: macCommandSkip('xcrun') }, t => {
  const row = run(t, 'repeat', { path: 'stage' });
  t.diagnostic(JSON.stringify(row));
  assert.deepEqual([row.unused, row.reused, row.clean, row.animated, row.cleared], [false, true, true, true, true]);
});
test('one stationary seat keeps its frame across alternating pose ink', { skip: macCommandSkip('xcrun') }, t => {
  const row = run(t, 'repeat', { path: 'stage' });
  assert.equal(row.enclosed, true);
  assert.equal(row.changes, 1);
});
test('four distinct strips use one sandboxed child which retires while idle', { skip: macCommandSkip('xcrun') }, t => {
  const row = run(t, 'strips');
  assert.deepEqual(row, { strips: 4, spawns: 1, live: 0 });
});
function verifyInstall(rows, mode) {
  for (const row of rows) {
    assert.equal(row.changed, 0); assert.ok(row.comparisons > 0);
    assert.equal(row.sameCell, true);
    assert.equal(row.enclosed, true, 'physical panel encloses the host-reported supported ink');
    assert.equal(row.inkLookups, 1, 'identical cell geometry is computed once');
    assert.equal(row.fullPanel, mode === 'extras');
    if (mode === 'flip-shift') assert.ok(row.flipShift > 0);
    if (mode === 'extras') assert.equal(row.offsetPreserved, true);
  }
  assert.equal(rows.length, mode === 'extras' ? 5 : 1);
}
for (const [broken, mode] of [['no-crop', 'crop'], ['extras', 'extras'], ['flip-shift', 'flip-shift']]) {
  test('CHV9 default run rejects broken install ' + broken, { skip: macCommandSkip('xcrun'), timeout: 900000 }, t => {
    for (const path of ['legacy', 'stage']) {
      const rows = run(t, mode, { path, broken });
      assert.throws(() => verifyInstall(rows, mode), assert.AssertionError);
      t.diagnostic(JSON.stringify({ broken, path, expectedFailures: 1, changed: rows.reduce((n, r) => n + r.changed, 0) }));
    }
  });
}
