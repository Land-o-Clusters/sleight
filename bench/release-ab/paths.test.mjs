import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { worktreePath } from './paths.mjs';

test('private release workspace is supplied explicitly and never inferred from HOME', t => {
  const previous = process.env.SLEIGHT_RELEASE_WORKTREE_ROOT;
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_RELEASE_WORKTREE_ROOT;
    else process.env.SLEIGHT_RELEASE_WORKTREE_ROOT = previous;
  });
  for (const root of [undefined, '', 'relative', '/private/tmp/../bank']) {
    if (root === undefined) delete process.env.SLEIGHT_RELEASE_WORKTREE_ROOT;
    else process.env.SLEIGHT_RELEASE_WORKTREE_ROOT = root;
    assert.throws(() => worktreePath('b160'), /SLEIGHT_RELEASE_WORKTREE_ROOT_REQUIRED/);
  }
  process.env.SLEIGHT_RELEASE_WORKTREE_ROOT = '/private/tmp/release-fixture';
  assert.equal(worktreePath('race-1017', 'validation-test'), '/private/tmp/release-fixture/race-1017/validation-test');
});

test('bank CLI without workspace or explicit paths refuses before producing a plan', () => {
  const env = { ...process.env }; delete env.SLEIGHT_RELEASE_WORKTREE_ROOT;
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./v200/queue.mjs', import.meta.url)),
    '--bank', 'validation-200missing', '--owner-away-file', '/fixture/away', '--dry-run'],
  { env, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /SLEIGHT_RELEASE_WORKTREE_ROOT_REQUIRED/);
  assert.equal(result.stdout, '');
});
