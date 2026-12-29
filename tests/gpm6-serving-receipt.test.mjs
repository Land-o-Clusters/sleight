import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import * as timing from '../bench/timing.mjs';

const receipt = { driverVersion: '2', driverSourceBuild: 'a'.repeat(64), driverBuild: 'b'.repeat(64),
  ping: { protocol: 'sleight.driver/1', apiVersion: 2, build: 'a'.repeat(64) } };
const prepared = { build: 'a'.repeat(64), binarySha256: 'b'.repeat(64) };
function bank(t, rows = [receipt]) {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpm6-receipts-')));
  writeFileSync(join(dir, 'trace-1.jsonl'), rows.flatMap((runtimeReceipt, i) => [
    JSON.stringify({ direction: 'call-received', msg: { id: i, params: { name: 'js' } } }),
    JSON.stringify({ direction: 'to-client', msg: { id: i, result: { runtimeReceipt } } }),
  ]).join('\n'));
  return dir;
}
test('bench child row reads serving source and binary back from parent trace', t => {
  const dir = bank(t);
  assert.equal(typeof timing.runtimeChildReceipt, 'function');
  const row = timing.runtimeChildReceipt({ passed: true }, dir, { runtime: 'own', preparation: prepared });
  const path = join(dir, 'child.json'); writeFileSync(path, JSON.stringify({ results: [row] }));
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).results[0].runtimeReceipt, receipt);
  assert.equal(row.runtimeReceiptStatus.status, 'verified');
  assert.equal(row.glideBuildCheck.status, 'match');
  assert.equal(row.passed, true);
});
for (const [name, rows] of [
  ['source changes', [receipt, { ...receipt, driverSourceBuild: 'c'.repeat(64), ping: { ...receipt.ping, build: 'c'.repeat(64) } }]],
  ['binary changes', [receipt, { ...receipt, driverBuild: 'c'.repeat(64) }]],
  ['ping differs', [{ ...receipt, ping: { ...receipt.ping, build: 'c'.repeat(64) } }]],
  ['partial contradictory source', [receipt, { driverSourceBuild: 'c'.repeat(64) }]],
  ['partial contradictory binary', [receipt, { driverBuild: 'c'.repeat(64) }]],
]) test('bench refuses ' + name + ' across serving observations', t => {
  const row = timing.runtimeChildReceipt({ passed: true }, bank(t, rows), { runtime: 'own', preparation: prepared });
  assert.equal(row.passed, false);
  assert.equal(row.runtimeReceiptStatus.status, 'mismatch');
  assert.equal(row.reason, 'GLIDE_SERVING_BUILD_MISMATCH');
  assert.equal(row.runtimeReceipt, undefined);
});
test('bench preserves unknown evidence without substituting preparation', t => {
  for (const rows of [[], [null], [{ ...receipt, driverBuild: undefined }], [receipt, {}]]) {
    const row = timing.runtimeChildReceipt({ passed: true }, bank(t, rows), { runtime: 'own', preparation: prepared });
    assert.equal(row.runtimeReceiptStatus.status, 'unverified');
    assert.equal(row.runtimeReceipt, undefined);
    assert.equal(row.passed, true);
  }
});
test('bench rejects preparation mismatch after collecting serving evidence', t => {
  const row = timing.runtimeChildReceipt({ passed: true }, bank(t), { runtime: 'own',
    preparation: { ...prepared, binarySha256: 'c'.repeat(64) } });
  assert.equal(row.passed, false);
  assert.equal(row.glideBuildCheck.status, 'mismatch');
});
test('worker text and engine replies confer no serving identity', t => {
  const dir = bank(t, []);
  writeFileSync(join(dir, 'trace-1.jsonl'), [
    { direction: 'call-received', msg: { id: 1, params: { name: 'js' } } },
    { direction: 'from-server', msg: { id: 1, result: { runtimeReceipt: receipt } } },
    { direction: 'to-client', msg: { id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ runtimeReceipt: receipt }) }] } } },
  ].map(JSON.stringify).join('\n'));
  assert.equal(timing.runtimeChildReceipt({ passed: true }, dir, { runtime: 'own' }).runtimeReceiptStatus.status, 'unverified');
  assert.deepEqual(timing.runtimeChildReceipt({ passed: true }, dir, { runtime: 'engine' }), { passed: true });
});

test('bench compares source and binary pairs across sessions and duplicate reply ids', t => {
  const dir = bank(t);
  writeFileSync(join(dir, 'trace-2.jsonl'), [
    { direction: 'call-received', msg: { id: 0, params: { name: 'js' } } },
    { direction: 'to-client', msg: { id: 0, result: { runtimeReceipt: receipt } } },
    { direction: 'to-client', msg: { id: 0, result: { runtimeReceipt: { ...receipt, driverBuild: 'c'.repeat(64) } } } },
  ].map(JSON.stringify).join('\n'));
  const row = timing.runtimeChildReceipt({ passed: true }, dir, { runtime: 'own' });
  assert.equal(row.runtimeReceiptStatus.status, 'mismatch'); assert.equal(row.passed, false);
});

test('partial evidence that contradicts preflight stops even without a complete receipt', t => {
  const row = timing.runtimeChildReceipt({ passed: true }, bank(t, [{ driverBuild: 'c'.repeat(64) }]),
    { runtime: 'own', preparation: prepared });
  assert.equal(row.passed, false);
  assert.equal(row.glideBuildCheck.status, 'mismatch');
});
