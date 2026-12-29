import test from 'node:test';
import assert from 'node:assert/strict';

// In its own file so character-rig.test.mjs stays well inside the 300 s limit per file.
test('H7 fresh-process rig footprint after loading and playing a recorded take',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async t => {
    const { measureRig } = await import('../bench/hand/character-rig.mjs');
    const { recordedTimes } = await import('./fixtures/rig-take-times.mjs');
    const rows = await measureRig({ takes: recordedTimes(), footprint: true });
    for (const row of rows) t.diagnostic('H7 ' + JSON.stringify(row));
    assert.equal(rows.length, 26);
    assert.equal(rows.reduce((n, row) => n + row.plans, 0), 876);
    assert.ok(rows.every(row => row.loadBytes > 0 && row.endBytes > 0 && row.endRGBA > 0));
    assert.ok(rows.every(row => row.loadRGBA === 192 * 208 * 4), 'only the shared idle sheet at load');
    assert.ok(rows.every(row => row.misses === row.recovered));
  });
