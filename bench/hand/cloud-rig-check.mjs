// Replay the acceptance test on each actual cloud trace, before push or after retrieval.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { rigPack, verifyRig } from './cloud-rig.mjs';

const [, , dir, id] = process.argv;
for (const size of ['medium', 'stage']) test(size + ' native rig load and presentation', () => {
  const take = JSON.parse(readFileSync(join(dir, size + '.json')));
  assert.deepEqual(take.character, rigPack(id).identity);
  assert.equal(take.size, size);
  assert.equal(take.stream.pid, take.layout.pid);
  assert.deepEqual(take.stream.includedFixtures, take.layout.windows.map(w => w.id).sort((a, b) => a - b));
  verifyRig(take);
  assert.ok(take.frames.some(({ observation }) => {
    const sample = take.observations[observation];
    return sample.shown && sample.pose && sample.size === size;
  }));
  assert.equal(take.hidden.capture, 'hidden');
  assert.equal(take.hidden.sharingVerified, true);
  // A check-only result and a decode without a layer install both have to fail.
  assert.throws(() => verifyRig({ ...take, rigProof: { ...take.rigProof, loads: [] } }), /SpriteCharacter.load/);
  assert.throws(() => verifyRig({ ...take, rigProof: { ...take.rigProof, draws: [] } }), /layer/);
});
