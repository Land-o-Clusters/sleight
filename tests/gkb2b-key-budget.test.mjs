import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('a slow preflight does not expire a keyboard activation, and Stop during its guard wins',
  { skip: process.platform !== 'darwin' }, t => {
    const normal = replay(t, 'gkb2b-budget', { witness: 600, activation: 480 });
    assert.equal(normal.keys, 4);
    assert.equal(normal.activations, 1);
    assert.equal(normal.registryConfirmed, true);
    const stop = replay(t, 'gkb2b-budget', { stopDuringGuard: true });
    assert.equal(stop.stopBeforeActivation, true);
    assert.equal(stop.activations, 0);
    assert.equal(stop.keys, 0);
    assert.equal(stop.error, 'USER_STOPPED');
  });
