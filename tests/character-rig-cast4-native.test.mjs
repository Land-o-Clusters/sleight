import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

for (const id of ['kit', 'tab', 'bit']) {
  test(`${id} resolves every exposure through CharacterRig offscreen`,
    { skip: process.platform !== 'darwin', timeout: 800000 }, async () => {
      const fixture = fileURLToPath(new URL(`../plugins/sleight/characters/rigs/${id}.json`, import.meta.url));
      const { clips } = JSON.parse(readFileSync(fixture, 'utf8'));
      const { measureRig } = await import('../bench/hand/character-rig.mjs');
      const [proof] = await measureRig({ fixture });
      assert.deepEqual(proof.clipped, []);
      assert.deepEqual(proof.states, Object.keys(clips).sort());
      for (const [name, clip] of Object.entries(clips)) {
        assert.equal(proof.distinct[name], clip.frames.length, name);
      }
    });
}
