// GCK-F person properties P1 to P4 (GCK1-fable 3.2) through scripts/invariants/native.mjs, which builds the candidate's
// own helper source with fake providers (no hardware, no input, no window). Rows the candidate's person API cannot
// express are reported as absent, never counted as passes. P2 carries one row per gpx2b review BLOCK
// (lanes160/reviews/gpx2b-review.md findings 1 to 3) and must fail on ee955302b, the head that review blocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNativePerson } from '../scripts/invariants/native.mjs';
import { candidateRoot } from './invariants/candidate.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { darwin, table } from './fixtures/gckf-native-person.mjs';

test('GCK-F P1 to P4 hold on the candidate, with each gpx2b BLOCK row present', darwin, async t => {
  const result = await runNativePerson({ candidateRoot });
  assert.deepEqual(result.failing, [], table(result.failing));
  for (const property of ['P1', 'P2', 'P3', 'P4'])
    assert.ok(result.rows.some(row => row.property === property && row.pass === true), property + ' has no passing row');
  for (const block of [1, 2, 3]) assert.ok(result.rows.some(row => row.block === block), 'no row for gpx2b BLOCK ' + block);
  t.diagnostic(JSON.stringify({ api: result.api, rows: result.rows.length, absent: result.absent.map(row => row.name),
    warm: result.warm, buildMs: Math.round(result.buildMs), runMs: Math.round(result.runMs) }));
});

test('GCK-F P2 fails on gpx2b ee955302b with one failing row per review BLOCK', darwin, async t => {
  const commit = 'ee955302b';
  const has = spawnSync('git', ['cat-file', '-e', commit + '^{commit}'], { timeout: 10000, killSignal: 'SIGKILL' });
  if (has.status !== 0) return t.skip(commit + ' is not in this object store');
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gckf-tree-')));
  const archive = spawnSync('/bin/sh', ['-c', `git archive ${commit} plugins/sleight | tar -x -C "$1"`, 'sh', root],
    { timeout: 60000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.equal(archive.status, 0, archive.stderr);
  const result = await runNativePerson({ candidateRoot: root, only: ['P2'] });
  assert.equal(result.api, 'hid-counters');
  for (const block of [1, 2, 3])
    assert.ok(result.failing.some(row => row.block === block), `BLOCK ${block} row did not fail\n` + table(result.rows));
  t.diagnostic(JSON.stringify({ failing: result.failing.map(row => row.name) }));
});
