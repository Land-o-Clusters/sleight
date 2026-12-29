import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('launch binds the approved process, rejects PID reuse and honors Stop without taking focus snapshots',
  { skip: process.platform !== 'darwin' }, t => {
    assert.deepEqual(replay(t, 'gpr6-launch'), ['50', 'IDENTITY_CHANGED', 'USER_STOPPED']);
  });
