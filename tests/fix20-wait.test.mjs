import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { prepareGlideSetup } from '../plugins/sleight/lib/setup.mjs';
import { prepareHandHost } from '../plugins/sleight/lib/direct-browser/host.mjs';

test('setup waits for the first cards build before checking grants', { skip: process.platform !== 'darwin' }, async t => {
  const cacheRoot = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-cards-'))));
  const started = Promise.withResolvers(), release = Promise.withResolvers(), lines = [];
  const options = { cacheRoot, tools: async () => true, scheduleUpgrade() {},
    async compile({ binary }) { started.resolve(); await release.promise; writeFileSync(binary, 'fixture', { mode: 0o700 }); } };
  const first = prepareHandHost(options);
  await Promise.race([started.promise, first.then(result => assert.fail(JSON.stringify(result)))]);
  const code = await prepareGlideSetup({ log: line => lines.push(line), selectNode: () => process,
    prepare: () => ({ status: 'ready' }), consent(args) {
      setTimeout(release.resolve, 150);
      return prepareHandHost({ ...options, ...args, compile: () => assert.fail('duplicate build') });
    }, grants: () => ({ accessibility: true, screenRecording: true }) });
  assert.equal((await first).status, 'ready');
  assert.equal(code, 0, lines.join('\n'));
  assert.ok(lines.includes('Glide setup complete.'));
});
