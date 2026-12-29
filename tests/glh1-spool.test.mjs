import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { spawn } from 'node:child_process';
import * as spool from '../bench/live-jobs/spool.mjs';
import { plan } from '../bench/release-ab/v200/plan.mjs';

export const fixture = t => {
  const root = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'glh1-spool-')))), policy = spool.hostPolicy(root);
  mkdirSync(policy.trees, { recursive: true }); mkdirSync(join(policy.trees, 'test-live'));
  mkdirSync(join(policy.trees, 'ledger', 'vc', 'night'), { recursive: true }); writeFileSync(policy.away, 'away');
  const repository = join(root, 'repository'); mkdirSync(join(repository, '.git'), { recursive: true });
  const metadata = join(repository, '.git', 'worktrees', 'test-live'); mkdirSync(metadata, { recursive: true });
  writeFileSync(join(metadata, 'commondir'), '../..'); writeFileSync(join(metadata, 'gitdir'), join(policy.trees, 'test-live', '.git'));
  writeFileSync(join(policy.trees, 'test-live', '.git'), 'gitdir: ' + metadata + '\n'); policy.repository = repository;
  spool.initializeHost(policy);
  return { root, policy, folder: policy.spool, durable: value => value };
};
const read = file => JSON.parse(readFileSync(file, 'utf8'));
test('ten signed jobs drain through one runner with real offline child logs and fresh configs', async t => {
  const f = fixture(t), configs = [];
  for (let i = 0; i < 10; i++) spool.submit(f.folder, { id: `job-${i}`, kind: 'check', tree: 'test-live' }, f);
  await spool.runSpool(f.folder, { ...f, once: true, pollMs: 5, heartbeatMs: 5,
    launch(file, args, options) {
      assert.equal(file, '/usr/bin/nice'); assert.equal(args[3], join(f.policy.root, 'bench/live-jobs/check.sh'));
      configs.push(options.env.CLAUDE_CONFIG_DIR);
      // Run only a headless log child. Never execute the check/live command in a unit test.
      return spawn(process.execPath, ['-e', "console.log('offline-job')"], options);
    } });
  for (let i = 0; i < 10; i++) {
    const done = read(join(f.folder, `job-${i}.done`));
    assert.equal(done.code, 0); assert.equal(done.runnerPid, process.pid);
    assert.match(readFileSync(join(f.folder, `job-${i}.log`), 'utf8'), /offline-job/);
  }
  assert.equal(new Set(configs).size, 10);
  assert.equal(read(join(f.folder, 'runner.alive')).pid, process.pid);
});
test('heartbeat expires after thirty seconds and live banks reject temporary storage', t => {
  const f = fixture(t); mkdirSync(f.folder, { mode: 0o700 });
  assert.equal(spool.runnerStatus(f.folder, 40000).reopen, true);
  writeFileSync(join(f.folder, 'runner.alive'), JSON.stringify({ atMs: 10000, pid: 10 }));
  assert.equal(spool.runnerStatus(f.folder, 40000).reopen, false);
  assert.equal(spool.runnerStatus(f.folder, 40001).reopen, true);
  assert.throws(() => spool.durableBank(f.root), /DURABLE_BANK_REQUIRED/);
});
test('closed commands use the host repo, fixed scripts, validated selections and an away guard for checks too', t => {
  const f = fixture(t);
  const e5 = spool.commandFor({ id: 'e5', kind: 'e5', skips: [{ target: 'native-haiku/word-brief', reason: 'recorded unavailable' }] }, f);
  assert.ok(e5.args.includes(join(f.policy.root, 'bench/release-ab/glide-smoke.mjs')));
  assert.ok(e5.args.includes('--skip')); assert.equal(e5.cwd, f.policy.root);
  const group = spool.commandFor({ id: 'group', kind: 'group', group: 'firefox-haiku' }, f);
  assert.deepEqual(group.args.slice(-2), ['--group', 'firefox-haiku']);
  const task = spool.commandFor({ id: 'task', kind: 'task', target: 'native-haiku/word-brief', rounds: 3 }, f);
  assert.deepEqual(task.args.slice(-4), ['--target', 'native-haiku/word-brief', '--rounds', '3']);
  assert.equal(plan({ smoke: true, smokeTarget: 'native-haiku/word-brief', smokeRounds: 3 }).length, 3);
  assert.ok(plan({ smoke: true, smokeGroup: 'chrome-opus' }).every(row => row.kind === 'chrome-opus'));
});
test('the host creates its key without creating a spool; submit alone creates mode 0700 spool and 0600 jobs', t => {
  const f = fixture(t); assert.equal(existsSync(f.folder), false);
  spool.submit(f.folder, { id: 'e5', kind: 'e5' }, f);
  assert.equal(read(join(f.folder, 'e5.job')).body.kind, 'e5');
  spool.secureFolder(f.folder);
});

test('a directory named live is refused unless its Git metadata reciprocally identifies this repository', t => {
  const f = fixture(t); mkdirSync(join(f.policy.trees, 'other-live'));
  assert.throws(() => spool.commandFor({ id: 'check', kind: 'check', tree: 'other-live' }, f), /ENOENT|INVALID_WORKTREE/);
  writeFileSync(join(f.policy.trees, 'test-live', '.git'), 'gitdir: /outside\n');
  assert.throws(() => spool.commandFor({ id: 'check', kind: 'check', tree: 'test-live' }, f), /ENOENT|INVALID_WORKTREE/);
});
