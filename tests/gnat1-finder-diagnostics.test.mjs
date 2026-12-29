import assert from 'node:assert/strict';
import test from 'node:test';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';

const parse = row => refusalDiagnostic(JSON.stringify(row));
// trace-28112, before Finder gained a separate proof for the missing window value.
const batch = { event: 'gnat1-compare', version: 1, call: 15, stage: 2, number: 0,
  attribute: 3, status: -25200, expired: false };

test('Finder comparison preserves the numeric decision and discards private data', () => {
  for (const record of [
    batch,
    { ...batch, call: 34, stage: 4, number: 96, attribute: -1, status: 0 },
    { ...batch, stage: 4, number: 101, attribute: 0, status: -25204, expired: true },
    { ...batch, stage: 4, number: 101, attribute: 1, status: -25200 },
    { ...batch, stage: 11, attribute: -1, status: -25202 },
    { ...batch, stage: 13, attribute: 10, status: 0 },
    { ...batch, stage: 14, attribute: 3, status: 0 },
    { ...batch, stage: 15, number: 101, attribute: -1, status: 0 },
    { ...batch, stage: 16, number: 102, attribute: -1, status: 0 },
  ]) {
    assert.deepEqual(parse({ ...record, title: 'PRIVATE', value: 'PRIVATE', actions: ['PRIVATE'], path: 'PRIVATE' }), record);
  }
});

test('Finder comparison rejects slots and provider errors unrelated to the reported stage', () => {
  for (const [stage, attribute, status] of [[3, 10, 0], [4, 2, -25200], [13, -1, 0], [14, 2, 0],
    [15, 0, 0], [16, -1, -25200]]) {
    assert.equal(parse({ ...batch, stage, attribute, status }), undefined);
  }
});

test('Finder comparison rejects malformed, incomplete and out-of-range evidence', () => {
  for (const [key, values] of Object.entries({
    version: [0, 2], call: [0, 1.2, Number.MAX_SAFE_INTEGER + 1], stage: [-1, 17, 3.5],
    number: [-1, 1000001, 0.5], attribute: [-2, 11, 2.5], status: [-30001, -1, 1, 0.1], expired: [0, 1],
  })) {
    for (const value of [...values, undefined, null, 'PRIVATE', {}]) {
      assert.equal(parse({ ...batch, [key]: value }), undefined, key);
    }
  }
});
