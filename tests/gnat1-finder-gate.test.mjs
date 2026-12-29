import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('Finder locates the editor without a window proof and stops before typing into secure fields or after Stop',
  { skip: process.platform !== 'darwin' }, t => assert.deepEqual(replay(t, 'gnat1-finder-gate'), [
    // nat2: open and the one character, over a name that is selected already. The caller's own Return commits the name.
    { sent: 2 }, { sent: 1, code: 'SECURE_FIELD' }, { sent: 1, code: 'USER_STOPPED' },
  ]));
