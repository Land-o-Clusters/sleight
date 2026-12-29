import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('Stop releases a held button exactly once and a real touch pauses further effects until quiet',
  { skip: process.platform !== 'darwin' }, t => assert.deepEqual(replay(t, 'ggate-core'), ['down', 'up']));
