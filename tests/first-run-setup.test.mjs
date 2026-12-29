import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareGlideSetup } from '../plugins/sleight/lib/setup.mjs';
import { MAC_DRIVER_SENTENCES } from '../plugins/sleight/lib/mac-driver/errors.mjs';

test('setup without a qualifying worker reports Node 25 before building either helper', async () => {
  const calls = [], lines = [];
  const code = await prepareGlideSetup({ log: line => lines.push(line), selectNode: () => undefined,
    prepare: () => { calls.push('driver'); return { status: 'ready' }; },
    consent: () => { calls.push('cards'); return { status: 'ready' }; },
    grants: () => ({ accessibility: true, screenRecording: true }) });
  assert.deepEqual({ calls, code }, { calls: [], code: 1 });
  assert.match(lines.join('\n'), /Node 25 or later.*nodejs.org or Homebrew/);
  assert.doesNotMatch(lines.join('\n'), /setup complete/);
});
test('permission errors direct the person to the host grant pane', () => {
  for (const code of ['ACCESSIBILITY_REQUIRED', 'SCREEN_RECORDING_REQUIRED']) {
    assert.match(MAC_DRIVER_SENTENCES[code], /host app.*Privacy & Security/);
  }
});
