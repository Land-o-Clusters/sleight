import { consentHostInputs } from '../bench/consent-host-source.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macCommandSkip } from './requirements.mjs';

// Compile only. This test never starts the consent host or any app/window.
// Match the production helper's 300-second budget for a cold AppKit module cache.
test('the consent host with the protected handoff card typechecks', { skip: macCommandSkip('xcrun'), timeout: 360000 }, t => {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-handoff-typecheck-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-typecheck', '-module-cache-path', join(root, 'cache'),
    ...consentHostInputs(root)], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assert.ifError(result.error);
  assertChildStatus(result, 0, result.error?.message ?? result.stderr);
});
