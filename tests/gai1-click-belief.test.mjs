import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('click activation cleans up after one slow post and stops before the pointer body on Stop',
  { skip: process.platform !== 'darwin' }, t => {
    const normal = replay(t, 'gkb2b-budget', { click: true, activation: 510 });
    assert.equal(normal.keys, 4);
    assert.deepEqual(normal.recoveryRecords, ['begin', 'cleared']);
    assert.equal(normal.registryConfirmed, true);
    const stop = replay(t, 'gkb2b-budget', { click: true, stopActivated: true });
    assert.equal(stop.activations, 1);
    assert.equal(stop.error, 'USER_STOPPED');
    assert.equal(stop.keys, 0);
    assert.equal(stop.registryConfirmed, true);
  });
