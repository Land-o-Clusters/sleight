import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// D157: strip1m (fb3b136ad) rewrote tests/gbr3-keys.test.mjs as its secure-value replay, which retired the key
// admission cases. The secure-value oracle (case 8) and the payment-authority oracle (case 26) stay; their named
// mutants went with the strip (gbr3-keys secure-once in fb3b136ad, the checkout-open mutant in 550d7e61d).
// strip2 deleted tests/gbr3-pixels.test.mjs, which only pinned the deleted in-belief pixel and receiver refusals
// (cases 13 to 24 and 28).
const retiredByStrip = new Set([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 27, 28]);
const mutantsRetired = new Set([8, 26]);

test('GBR3 accounts for the 21 rules and 28 cases and retains the security and live merge gates', async () => {
  const matrix = JSON.parse(await readFile(new URL('./fixtures/gbr3-matrix.json', import.meta.url)));
  assert.equal(matrix.rules.length, 21);
  assert.equal(new Set(matrix.rules).size, 21);
  assert.deepEqual(matrix.cases.map(row => row.case), Array.from({ length: 28 }, (_, index) => index + 1));
  assert.deepEqual([...new Set(matrix.cases.flatMap(row => row.rules))].sort(), [...matrix.rules].sort());
  // D112 retired the case-25 parent continuation latch. Case 26's
  // no-input payment and consent oracle is still required below.
  assert.deepEqual(matrix.cases.filter(row => row.retiredBy).map(row => [row.case, row.retiredBy]), [[25, 'c59d75892']]);
  for (const row of matrix.cases.filter(row => !row.retiredBy && !retiredByStrip.has(row.case))) {
    const source = await readFile(new URL('../' + row.test, import.meta.url), 'utf8');
    assert.ok(source.includes(row.anchor ?? row.oracle), 'case ' + row.case + ' oracle');
    if (mutantsRetired.has(row.case)) continue;
    for (const mutant of row.mutants) assert.ok(source.includes(mutant), 'case ' + row.case + ' mutant ' + mutant);
  }
  assert.deepEqual(matrix.mergeGate, ['security review', '27 active offline cases and named mutants',
    'safari-haiku once on gbr3-live', 'firefox-haiku once on gbr3-live']);
});
