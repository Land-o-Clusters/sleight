import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { childEnv, childFlags } from '../bench/release-ab/v200/runner.mjs';

// Capture from bef7be94d with this same inert driver and combined getApp/open/read cell.
// Compare all displayed blocks, including the first-call reference, in order.
const digest = text => createHash('sha256').update(text).digest('hex');
const before = [
  // The diagnostic description now says “no diff” for disableDiffing.
  'a8092d7dc5272a5b620604d12b0d3e32f2145156f50a829cd33fa3c6438e3ec4', // tool description
  // A requested purchase goes to the card unless the user named both item and price.
  '901bc22c065512d74709f4b4ee391a72140331d7b7722e5f5cdf0efd2a02d652', // confirmation policy
  '9dd0e1ee859c093d21c8a5d017f94e28647f2a66e1658b6619c5f2bce410bc3a', // reference
  // res1 rewrote the skill's state and choices lines; strip1b's open reports the send and the arrival.
  // pipe1 replaced the first-call skill with its short guide (MAC_FIRST_GUIDE); the full skill follows on request.
  // runhalt21 shortened its last line ("Full guide: ...").
  '0c0cf1f67a26c3200a3c7fbe4636d5c34872925fcb7c8d9931933a3298177da0', // skill
  'dae1778154617296f94a261d67ca4de077912c17dfbfc88c5681b2cf62e81753', // handle
  '1c62814aa4bb71e1b23638c557ea456d82f7b24c34d7975b8a3add937e0332bd', // open
  digest('windowId: 101'), // Entry21 labels the unchanged tree separately.
  '29425949906edb11c9f216408748a28e57395ee36137c8c8735ffb7386fab561', // tree
];
const row = { side: 'G', runtimeEnv: 'own' };
test('the diagnostic arm keeps pre-layer presentation with the operation executor on', async t => {
  const host = { SLEIGHT_GLIDE_OPERATIONS: '1', SLEIGHT_GLIDE_DECISIONS: '0' };
  const env = childEnv(row, 'fixture', host);
  // The description and trusted reference are selected once at module load.
  for (const key of Object.keys(host)) {
    const previous = process.env[key];
    const set = value => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
    t.after(() => set(previous));
    set(env[key]);
  }
  const { keyedFixture: runtimeFixture, target, worker } = await import('./fixtures/operation-runtime.mjs');
  if (worker.skip) return t.skip(worker.skip);
  const { MAC_JS_DESCRIPTION } = await import('../plugins/sleight/lib/runtime-api.mjs');
  assert.match(MAC_JS_DESCRIPTION, /^getApp: let app = await cua\.getApp\("Safari"\)\. Do actions needing no tree in this call\.$/m);
  const f = await runtimeFixture(t, { combined: true });
  // D157 (strip1b) removed the runtime's operation grouping, so the executor switch opens no native operation.
  assert.equal(f.groups.length, 0);
  // pipe1: Safari's settable address field (row 2 in the fixture) takes the URL in one AX write.
  assert.deepEqual(f.posts, [['pressKey', 'super+l'], ['setValue', 2, target], ['pressKey', 'Return']]);
  assert.deepEqual([digest(MAC_JS_DESCRIPTION), ...f.acquired.content.map(item => {
    assert.equal(item.type, 'text');
    return digest(item.text);
  })], before);
  for (const [name, value] of Object.entries(host)) assert.equal(childFlags(env)[name], value);
});

test('both independent switches reach the Glide receipt only, with invalid values omitted', () => {
  for (const a of ['0', '1', 'invalid']) for (const b of ['0', '1', 'invalid']) {
    const host = { SLEIGHT_GLIDE_OPERATIONS: b, SLEIGHT_GLIDE_DECISIONS: a };
    for (const side of ['G', 'E']) {
      const flags = childFlags(childEnv({ ...row, side }, 'fixture', host));
      for (const [key, value] of Object.entries(host))
        assert.equal(flags[key], side === 'G' && value !== 'invalid' ? value : undefined, key);
    }
  }
});
