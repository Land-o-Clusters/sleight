import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

// strip2 F1 (D157 protection 5): keys refuse only when the approved app, or a helper inside its own bundle, holds
// secure event input. Another app's secure input refuses nothing. Anything unknown still refuses keys.
test('secure input refuses keys only for the approved app and its bundled helpers', { skip: process.platform !== 'darwin' }, t => {
  assert.deepEqual(replay(t, 'strip2-secure-owner'), {
    off: false, target: true, bundledHelper: true, otherApp: false,
    unknownOwner: true, unknownTarget: true, unreadablePath: true,
  });
});
