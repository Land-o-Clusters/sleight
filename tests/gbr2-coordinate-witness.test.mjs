import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';

const pixels = { event: 'coordinate-witness', version: 1, call: 7, kind: 1, available: 1, checkIndex: 2, beliefActive: 1,
  expectedPID: 88263, actualPID: 88263, ageMs: 6500, captureMs: 35,
  regionWidth: 96, regionHeight: 96, changedPixels: 1, maxByteDelta: 2,
  minChangedX: 48, minChangedY: 48, maxChangedX: 48, maxChangedY: 48,
  nearestChangedPx: 0, formatEqual: 1 };
const pid = { event: 'coordinate-witness', version: 1, call: 7, kind: 2,
  expectedPID: 88263, actualPID: 19540, axError: 0, beliefActive: 0 };

test('GBR2 coordinate witness admits bounded numeric summaries and strips private content', () => {
  for (const row of [pixels, pid]) {
    assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...row, title: 'PRIVATE', bytes: 'PRIVATE' })), row);
    for (const patch of [{ call: true }, { kind: 3 }, { expectedPID: -1 }, { actualPID: 2147483648 }])
      assert.equal(refusalDiagnostic(JSON.stringify({ ...row, ...patch })), undefined);
  }
  for (const patch of [{ ageMs: -1 }, { captureMs: 'PRIVATE' }, { changedPixels: 9217 },
    { maxByteDelta: 256 }, { regionWidth: 0 }, { nearestChangedPx: Infinity },
    { minChangedX: 96 }, { maxChangedY: 96 }, { formatEqual: true }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...pixels, ...patch })), undefined);
  assert.equal(refusalDiagnostic(JSON.stringify({ ...pid, axError: 'PRIVATE' })), undefined);
});

test('GBR2 diagnostics traverse the real driver client only on the private channel', async () => {
  let child;
  const privateRows = [], publicRows = [];
  const client = createMacDriverClient({ platform: 'darwin', requiredMethods: [],
    diagnostics: row => publicRows.push(row), prepare: async () => ({ status: 'ready', spawn() {
      child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _, done) {
        const r = JSON.parse(bytes); done();
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform: r.platform,
          nonce: r.nonce, id: r.id, ok: true, result: { protocol: r.protocol, apiVersion: 2,
            build: 'b'.repeat(64), methods: ['health'] } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
    } }) });
  client.onPrivateDiagnostic(row => privateRows.push(row));
  try {
    await client.request('health');
    for (const row of [pixels, pid]) child.stderr.write(JSON.stringify({ ...row, value: 'PRIVATE' }) + '\n');
    assert.deepEqual(privateRows, [pixels, pid]);
    assert.deepEqual(publicRows, []);
    assert.doesNotMatch(JSON.stringify(privateRows), /PRIVATE/);
  } finally { await client.close(); }
});

test('GBR3C private map census admits only bounded integers', () => {
  const detail = { ...pixels, mapTruncated: 0, listedToolbars: 1, listedWebAreas: 1 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...detail, title: 'PRIVATE' })), detail);
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...detail, mapTruncated: 1, listedToolbars: 0, listedWebAreas: 10000 })),
    { ...detail, mapTruncated: 1, listedToolbars: 0, listedWebAreas: 10000 });
  for (const patch of [{ mapTruncated: true }, { mapTruncated: 2 }, { listedToolbars: 10001 },
    { listedWebAreas: -1 }, { listedWebAreas: 0.5 }, { listedToolbars: '1' }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...detail, ...patch })), undefined);
  }
});
