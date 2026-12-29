import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { summarizeTap, regenerateResults } from '../scripts/runtime-parity-results.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const tap = '# tests 3\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n';
const commit = 'a'.repeat(40);

test('TAP summaries retain skips and refuse missing, duplicate or contradictory totals', () => {
  assert.deepEqual(summarizeTap(tap), { tests: 3, passed: 2, failed: 0, cancelled: 0, skipped: 1, todo: 0 });
  for (const invalid of ['', tap + '# tests 3\n', tap.replace('# pass 2', '# pass 3'), tap.replace('# fail 0', '# fail -1')]) {
    assert.throws(() => summarizeTap(invalid));
  }
});

test('regeneration binds runs to test bytes and source commit and never promotes partial or live evidence', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-parity-results-')));
  mkdirSync(join(root, 'tests')); mkdirSync(join(root, 'records'));
  writeFileSync(join(root, 'tests/proof.test.mjs'), 'fixture');
  const manifest = { rows: [{ id: 'fixture', testFile: 'tests/proof.test.mjs',
    offlineProof: { testFiles: ['tests/proof.test.mjs'], disposition: 'offline', reason: 'Fixture only.' } }] };
  const record = { schema: 'sleight.runtime-parity-offline-run/1', commit, testFile: 'tests/proof.test.mjs',
    testSha256: hash('fixture'), exitCode: 0, output: 'proof.test.mjs.tap', outputSha256: hash(tap) };
  const complete = tap.replace('# pass 2', '# pass 3').replace('# skipped 1', '# skipped 0');
  record.outputSha256 = hash(complete);
  writeFileSync(join(root, 'records/proof.test.mjs.tap'), complete);
  const save = value => writeFileSync(join(root, 'records/proof.test.mjs.json'), JSON.stringify(value));
  save(record);
  const result = () => regenerateResults(manifest, { root, records: join(root, 'records'), commit }).rows[0].result;
  assert.equal(result().status, 'passed'); assert.equal(result().tests, 3); assert.equal(result().skipped, 0);
  assert.equal(result().scope, 'offline'); assert.equal(result().commit, commit);
  save({ ...record, commit: 'b'.repeat(40) }); assert.equal(result().status, 'missing');
  save(record); writeFileSync(join(root, 'tests/proof.test.mjs'), 'changed'); assert.equal(result().status, 'missing');
  writeFileSync(join(root, 'tests/proof.test.mjs'), 'fixture');
  writeFileSync(join(root, 'records/proof.test.mjs.tap'), 'forged'); assert.equal(result().status, 'missing');
  writeFileSync(join(root, 'records/proof.test.mjs.tap'), complete);
  save({ ...record, dirty: true }); assert.equal(result().status, 'missing');
  save({ ...record, outputSha256: hash(tap) });
  writeFileSync(join(root, 'records/proof.test.mjs.tap'), tap);
  assert.equal(result().status, 'missing', 'skips remain incomplete');
  writeFileSync(join(root, 'records/proof.test.mjs.tap'), complete);
  save({ ...record, exitCode: 1 }); assert.equal(result().status, 'failed');
  save(record); manifest.rows[0].offlineProof.disposition = 'failed'; assert.equal(result().status, 'failed');
  manifest.rows[0].offlineProof.disposition = 'missing'; assert.equal(result().status, 'missing');
  manifest.rows[0].offlineProof.disposition = 'live-only'; assert.equal(result().status, 'live-only');
  manifest.rows[0].offlineProof.disposition = 'offline';
  manifest.rows[0].offlineProof.testFiles.push('tests/missing.test.mjs'); assert.equal(result().status, 'missing');
});

test('real-page suite recordings retain their source and output checks without admitting traversal', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-parity-real-')));
  mkdirSync(join(root, 'tests')); mkdirSync(join(root, 'records'));
  const file = 'tests/browser.real.test.mjs', output = 'browser.real.test.mjs.tap';
  const complete = tap.replace('# pass 2', '# pass 3').replace('# skipped 1', '# skipped 0');
  writeFileSync(join(root, file), 'real-page fixture');
  writeFileSync(join(root, 'records', output), complete);
  writeFileSync(join(root, 'records', 'browser.real.test.mjs.json'), JSON.stringify({
    schema: 'sleight.runtime-parity-offline-run/1', commit, testFile: file, testSha256: hash('real-page fixture'),
    exitCode: 0, output, outputSha256: hash(complete),
  }));
  const manifest = { rows: [{ id: 'real', offlineProof: { testFiles: [file], disposition: 'offline', reason: 'Real page.' } }] };
  const run = () => regenerateResults(manifest, { root, records: join(root, 'records'), commit });
  assert.equal(run().rows[0].result.status, 'passed');
  for (const invalid of ['tests/../browser.real.test.mjs', 'tests/browser.other.test.mjs', '/tests/browser.real.test.mjs']) {
    manifest.rows[0].offlineProof.testFiles = [invalid];
    assert.throws(run, /Invalid test path/, invalid);
  }
});

test('the 46 parity rows name existing offline tests or explicitly retain a missing qualification test', () => {
  const manifest = JSON.parse(readFileSync(new URL('../bench/runtime-parity.json', import.meta.url)));
  assert.equal(manifest.rows.length, 46);
  assert.equal(new Set(manifest.rows.map(row => row.id)).size, 46);
  for (const row of manifest.rows) {
    assert.equal(row.check, `runtime-side/${row.id}`);
    assert.ok(row.offlineProof, row.id);
    assert.ok(['offline', 'missing', 'failed', 'live-only'].includes(row.offlineProof.disposition), row.id);
    assert.ok(row.offlineProof.reason.length > 10, row.id);
    assert.ok(Array.isArray(row.offlineProof.testFiles), row.id);
    for (const file of row.offlineProof.testFiles) {
      assert.match(file, /^tests\/[a-z0-9/-]+(?:\.real)?\.test\.mjs$/i);
      assert.ok(existsSync(new URL('../' + file, import.meta.url)), `${row.id}: ${file}`);
    }
    if (row.offlineProof.testFiles.length) assert.equal(row.testFile, row.offlineProof.testFiles[0]);
    else assert.equal(row.testFile, `tests/runtime-parity/${row.id}.test.mjs`);
    assert.equal(row.qualificationTestFile, `tests/runtime-parity/${row.id}.test.mjs`);
    assert.ok(['passed', 'failed', 'missing', 'live-only'].includes(row.result.status), row.id);
    assert.match(row.result.commit, /^[a-f0-9]{40}$/);
    assert.equal(row.result.scope, 'offline');
    assert.equal(row.result.tests, row.result.passed + row.result.failed + row.result.cancelled + row.result.skipped + row.result.todo);
    if (row.offlineProof.disposition === 'live-only') assert.ok(row.liveCommand, row.id);
    assert.notEqual(row.proofStatus, 'runtime-proof', 'offline recordings cannot qualify the release');
  }
});
