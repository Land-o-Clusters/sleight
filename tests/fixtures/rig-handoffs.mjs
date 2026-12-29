// The full pose-handoff check takes minutes, so two test files share the characters: every other id each.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BUILTIN_CHARACTER_IDS } from '../../plugins/sleight/lib/hand/character.mjs';

export const handoffHalves = [0, 1].map(half => BUILTIN_CHARACTER_IDS.filter((_, i) => i % 2 === half));
export function checkHandoffs(half) {
  test('every pose handoff paints each prop once at its new hand, with no abandoned layers: ' + handoffHalves[half].join(', '), {
    skip: process.platform !== 'darwin', timeout: 800000,
  }, async t => {
    const { measureRig } = await import('../../bench/hand/character-rig.mjs');
    const rows = await measureRig({ handoff: handoffHalves[half] });
    assert.deepEqual(rows.map(row => row.id), handoffHalves[half]);
    for (const row of rows) {
      t.diagnostic(JSON.stringify(row));
      const { clips } = JSON.parse(readFileSync(new URL(`../../plugins/sleight/characters/rigs/${row.id}.json`, import.meta.url)));
      const columns = Object.values(clips).reduce((n, c) => n + c.frames.length, 0);
      assert.equal(row.changes, columns * (Object.keys(clips).length - 1));
      assert.ok(row.keys >= row.changes, row.id);
    }
    assert.deepEqual(rows.filter(row => row.mismatches), []);
  });
}
