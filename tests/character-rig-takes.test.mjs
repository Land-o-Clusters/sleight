import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BUILTIN_CHARACTER_IDS, STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';

test('H6 recorded host installs keep their selected body and carried props before and after attachment',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async t => {
    const { measureRig } = await import('../bench/hand/character-rig.mjs');
    const { recordedTimes } = await import('./fixtures/rig-take-times.mjs');
    const takes = recordedTimes();
    assert.equal(takes.reduce((sum, take) => sum + take.frames.length, 0), 30856);
    const rows = await measureRig({ takes });
    for (const row of rows) t.diagnostic('H6 ' + JSON.stringify(row));
    assert.equal(rows.length, 26);
    for (const size of ['medium', 'stage']) {
      const group = rows.filter(row => row.size === size);
      assert.deepEqual(group.map(row => row.id).sort(), [...BUILTIN_CHARACTER_IDS].sort());
      for (const row of group) {
        const { clips } = JSON.parse(readFileSync(new URL(`../plugins/sleight/characters/rigs/${row.id}.json`, import.meta.url)));
        assert.equal(row.census, Object.keys(clips).length);
        assert.ok(row.selected >= Object.keys(STAGE_STATES).length);
        assert.deepEqual(row.rejected, ['stage-run']);
        // The separate --strict-openings check requires zero idle misses.
        // Under load every expired request must recover without losing any
        // of the original plan, key, opacity or timestamp checks below.
        assert.equal(row.misses, row.missedStarts.length);
        assert.equal(row.misses, row.recoveryMS.length);
        assert.equal(row.phases.length, row.installs);
        assert.ok(row.phases.every((phase, i) => phase.length === 5 && phase.every(ms => ms >= 0)
          || phase.length === 0 && row.missedStarts.includes(i)));
        assert.ok(row.plantedRecoveryMS > 0);
        assert.equal(row.planted, 2);
        assert.equal(row.delays.length, row.installs);
        assert.ok(row.attached >= row.installs && row.visible > 1000 && row.returns > 0);
        assert.ok(row.controls > 0);
        for (const state of ['stage-run', 'scroll-down', 'stage-point', 'stage-grip-turn']) {
          assert.ok(row.states.includes(state), row.id + ' ' + state);
        }
        if (row.id === 'mo') {
          assert.deepEqual(row.turns, [0, 4, 5, 0]);
          assert.ok(['stage-run', 'scroll-down'].every(state => row.idleStates.includes(state)));
        }
        if (['dennis', 'hal', 'nana'].includes(row.id)) {
          assert.equal(row.carried, 3);
          assert.ok(row.carriedKeys > row.carried);
        }
      }
    }
    const total = key => rows.reduce((n, row) => n + row[key], 0);
    assert.equal(total('installs'), 876);
    assert.equal(total('visible'), 29276);
    assert.deepEqual(rows.filter(row => row.bad.length || row.drops), []);
  });
