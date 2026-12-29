import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lifecycle, readPhases, saveSlot, slotFacts, wrapNative } from '../bench/release-ab/v200/slot.mjs';
import { openFixture } from '../bench/real-fixture.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

// The title and inventory failure come from the gfn1b-live-setupfail bank and the lane brief.
const title = 'Files-b11c1adf-139ad7932c4ddc90';
const failure = 'Finder fixture window inventory unconfirmed [reason=non-window-or-stale count=3 index=0 axCode=0]';

for (const [name, status, stderr, expected] of [
  ['remaining fixture', 'remaining', failure, true],
  ['confirmed closed fixture', 'closed', failure, false],
  ['unrelated setup failure', 'remaining', 'Finder dialog present', false],
]) test(`Finder setup skip names the leftover only for an inventory refusal with a ${name}`, async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'glh3-slot-')));
  const ctx = { dir: join(dir, 'fixture'), ownerAway: true, releaseInput: async () => {} };
  const session = lifecycle(dir);
  const task = {
    async setup() {
      await openFixture(ctx, { app: 'Finder', bundle: 'com.apple.finder', mode: 'folder' }, {
        async run(_command, args, { onStdout }) {
          assert.equal(JSON.parse(args.at(-1)).finderLeftoverSweep, true);
          const events = [{ stage: 'armed' },
            { stage: 'finder-leftovers', finderLeftovers: [{ title, status }, { title: 'Owner files', status: 'remaining' }] },
            { stage: 'setup-failure', cleanup: 'nothing created' }];
          for (const event of events) onStdout(JSON.stringify(event) + '\n');
          return { groupClean: true, exit: { code: 1 }, stdout: events.map(event => JSON.stringify(event)).join('\n'), stderr };
        },
      });
    },
    prompt: () => 'offline',
  };
  const wrapped = wrapNative(task, ctx, { lockHeld: true, drive: () => assert.fail('agent must not run') }, session);
  const result = await executeRealTask(wrapped.task, ctx, wrapped.options);
  session.finish(result);
  const facts = slotFacts({}, readPhases(dir), undefined, false);
  const slot = saveSlot(dir, { id: 'native-haiku-finder-create-folder-G-r1' }, facts, { reason: facts.setupFailed });
  assert.equal(slot.class, 'harness-skip');
  assert.equal(slot.reason.includes('leftover fixture window ' + title), expected);
  assert.deepEqual(result.fixtureDiagnostics[0].finderLeftovers, [{ title, status }]);
});
