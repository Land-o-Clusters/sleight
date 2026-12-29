import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('a secure ancestor protects a plain Word text descendant', { skip: process.platform !== 'darwin' }, t => {
  assert.equal(replay(t, 'strip1-keyboard-secure').ancestor, true);
});
