import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

// strip2 F5 (D157 protection 5 uses the secure role and subrole): password-like names leave a field ordinary.
test('keyboard treats password-named plain fields as ordinary fields', { skip: process.platform !== 'darwin' }, t => {
  assert.deepEqual(replay(t, 'strip1-keyboard-secure').names, []);
});
