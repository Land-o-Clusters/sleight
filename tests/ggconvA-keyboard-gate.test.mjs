import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('each key pair owns a distinct stroke and the native planner blocks Command+C, X and V',
  { skip: process.platform !== 'darwin' }, t => assert.deepEqual(replay(t, 'ggconvA-edge'), [8, 7, 9]));

import { applyGateRoute } from './helpers/ggconvA-gate-route.mjs';

test('the keyboard replay forwards the planned up and down arrows and typed operands',
  { skip: process.platform !== 'darwin' }, t => {
    assert.deepEqual(replay(t, 'strip1-keys', {}, applyGateRoute), [125, 126, 0, 55, 1]);
  });
