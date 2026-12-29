// Placement mutants; see character-stage-native-placement.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mac, placementMutations, placementSequence, assertPlacementDecodes } from './fixtures/character-stage-native.mjs';

for (const variant of Object.keys(placementMutations)) test('in-suite placement mutant rejects ' + variant, { skip: !mac }, t => {
  const rows = placementSequence(false, variant), last = rows.findLast(r => 'decodes' in r);
  const used = [...new Set(rows.filter(r => r.effect === 'stage' && !r.fallback).map(r => r.artSource))];
  assert.equal(last.failed, 0); assert.equal(last.evictions, 0); assert.equal(last.attempts, last.decodes);
  if (variant === 'redecode-strip') assert.ok(last.decodes > used.length, 'mutant must actually re-decode a strip');
  else { assert.equal(used.length, 6); assert.ok(used.includes('stage-wait')); assert.equal(last.decodes, used.length); }
  assert.throws(() => assertPlacementDecodes(rows, false), variant === 'redecode-strip'
    ? /each used strip must decode exactly once/ : /unexpected seat art/);
  t.diagnostic(JSON.stringify({ variant, used, ...last }));
});
