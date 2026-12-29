import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeDoctor } from '../plugins/sleight/lib/runtime-doctor.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';

const none = () => [];
const offline = { ...offlineDoctor, platform: 'darwin', turbo: none, codex: none, cursor: none, grok: none, grokbot: none };

test('Glide doctor needs a cached cards helper or the tools to build one', async () => {
  for (const [recipe, compiler, expected] of [['default', 'not found', 0], ['not built', 'found', 0], ['not built', 'not found', 1]]) {
    const lines = [];
    const code = await doctor({ ...offline, env: { SLEIGHT_RUNTIME: 'own' }, log: line => lines.push(line),
      forbiddenTargets: () => '0', runtime: options => runtimeDoctor({ ...options, selectNode: () => process,
        buildState: () => ({ build: 'a'.repeat(64), status: 'compiled (fixture)' }), compilerState: () => compiler,
        consentRecipe: () => recipe, grantState: () => ({ accessibility: true, screenRecording: true }),
        lastProbe: () => 'none', rendererRecords: () => '0' }) });
    assert.equal(code, expected, lines.join('\n'));
    if (expected) assert.match(lines.join('\n'), /cards helper.*xcode-select --install.*setup/);
  }
});
