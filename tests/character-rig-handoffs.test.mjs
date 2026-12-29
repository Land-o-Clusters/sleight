import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_CHARACTER_IDS } from '../plugins/sleight/lib/hand/character.mjs';
import { checkHandoffs, handoffHalves } from './fixtures/rig-handoffs.mjs';

test('the two handoff files cover every character once', () => {
  assert.deepEqual(handoffHalves.flat().sort(), [...BUILTIN_CHARACTER_IDS].sort());
});
checkHandoffs(0);
