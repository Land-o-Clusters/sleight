import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calibratedPacing, timestampDelivery } from '../bench/hand/stage-cost.mjs';
import { passingPacing } from './fixtures/stage-cost-evidence.mjs';

test('MABEL-2 recorder uses sub-tick headroom at both rates', () => {
  const source = readFileSync(new URL('../bench/hand/frame-pacing.swift', import.meta.url), 'utf8');
  assert.ok(source.includes('config.minimumFrameInterval = CMTime(value: 1, timescale: hz == 60 ? 66 : 144)'));
});

for (const hz of [60, 120]) for (const ms of [400, 600]) {
  const trial = () => ({ ...passingPacing(hz, ms, { source: 'character', recorderMode: 'hash' }),
    calibration: passingPacing(hz, ms, { source: 'numbered', recorderMode: 'hash' }) });
  test(`MABEL-2 ${hz} Hz ${ms} ms rejects repeated content despite enough unique frames`, () => {
    const record = trial();
    assert.equal(calibratedPacing(record).verdict, 'pass');
    record.frames[5].hash = record.frames[4].hash;
    const result = calibratedPacing(record);
    assert.equal(result.qualification, 'qualified');
    assert.equal(result.consecutiveDuplicates, 1);
    assert.ok(result.uniqueFraction >= 0.95);
    assert.equal(result.verdict, 'fail');
    const bad = trial();
    bad.calibration.frames[5].hash = bad.calibration.frames[4].hash;
    assert.equal(calibratedPacing(bad).qualification, 'unqualified');
  });
  test(`MABEL-2 ${hz} Hz ${ms} ms rejects oversampling in either arm`, () => {
    const record = trial();
    const frames = Array.from({ length: Math.ceil(hz * ms * 1.06 / 1000) }, (_, i) =>
      ({ tMs: i * 1000 / (hz * 1.06), hash: String(i) }));
    assert.equal(calibratedPacing({ ...record, frames }).verdict, 'fail');
    assert.equal(calibratedPacing({ ...record, calibration: { ...record.calibration, frames } }).qualification, 'unqualified');
    assert.equal(timestampDelivery({ ...record, frames }).verdict, 'fail');
  });
}
