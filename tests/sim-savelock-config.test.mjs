import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONCURRENCY, DIRECTORIES, testSchedule, tierFiles } from '../scripts/test-tiers.mjs';

test('the rebased package preserves four test workers and both prose lists', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts.test, 'node scripts/test-tiers.mjs check');
  assert.equal(CONCURRENCY, 4);
  const files = tierFiles('check');
  for (const tier of ['fast', 'bench', 'safety'])
    assert.deepEqual(testSchedule(tier, files, 'darwin', 10), { files, concurrency: 4 });
  assert.deepEqual(testSchedule('check', files, 'linux', 10), { files, concurrency: 4 });
  const scheduled = testSchedule('check', files, 'darwin', 10);
  assert.equal(scheduled.concurrency, 12);
  assert.equal(testSchedule('check', files, 'darwin', 32).concurrency, 12);
  assert.equal(testSchedule('check', files, 'darwin', 6).concurrency, 8);
  assert.equal(scheduled.files[0], 'tests/ggconvc-typecheck.test.mjs');
  assert.deepEqual([...scheduled.files].sort(), [...files].sort());
  assert.deepEqual(DIRECTORIES, ['tests', 'tests/atlas', 'bench/native-path/test', 'bench/direct-native/test']);
  for (const path of ['docs/design/windows.md', 'docs/benchmarks/2026-10-09-replay-desktop.md',
    'docs/benchmarks/2026-10-09-replay-desktop-2.md', 'docs/benchmarks/2026-10-10-simulator-focus.md',
    'docs/benchmarks/2026-10-10-save-lock.md', 'docs/benchmarks/2026-10-10-turn-lifecycle.md',
    'docs/benchmarks/2026-10-10-sim-savelock.md']) assert.ok(scripts['lint:prose'].split(' ').includes(path), path);
});
