import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { checkShard, routeReplayJobs, testSchedule, tierFiles } from '../scripts/test-tiers.mjs';
import { merge } from '../scripts/full-check.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';

test('check shards deal the real ranked jobs once, after replay routing', t => {
  const ranked = testSchedule('check', tierFiles('check'), 'darwin').files;
  const jobs = routeReplayJobs(ranked, 'darwin', {});
  t.diagnostic(`${jobs.length} routed check files`);
  assert.ok(jobs.includes('scripts/ggconvA-jobs/gsel9-closed-select.test.mjs'));
  for (const count of [1, 2, 5, 12]) {
    const parts = Array.from({ length: count }, (_, i) => checkShard(jobs, `${i + 1}/${count}`));
    assert.deepEqual(parts.flat().sort(), [...jobs].sort());
    assert.equal(new Set(parts.flat()).size, jobs.length);
    for (const [i, part] of parts.entries()) assert.equal(part[0], jobs[i]);
  }
  for (const bad of ['0/2', '1/0', '1/2.5', '2/1', '01/2', '1/' + (jobs.length + 1)])
    assert.throws(() => checkShard(jobs, bad), /invalid check shard/);
});

// Exercise npm, the real tier runner, Node's reporters and the CLI on two tiny
// files. There is no sweep, plugin invocation or discovery in the source tree.
function fixture(t) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-staged-fixture-')));
  const source = fileURLToPath(new URL('../', import.meta.url));
  const env = { ...process.env };
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'SLEIGHT_TIER_REPORT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  for (const dir of ['scripts', 'tests/atlas', 'tests/tiers', 'bench/native-path/test', 'bench/direct-native/test'])
    mkdirSync(join(root, dir), { recursive: true });
  symlinkSync(join(source, 'scripts/lib'), join(root, 'scripts/lib'), 'dir');
  mkdirSync(join(root, 'tests/helpers'));
  symlinkSync(join(source, 'tests/helpers/native-launch-preload.mjs'), join(root, 'tests/helpers/native-launch-preload.mjs'));
  copyFileSync(join(source, 'scripts/test-tiers.mjs'), join(root, 'scripts/test-tiers.mjs'));
  const put = (name, body) => writeFileSync(join(root, name), body, { mode: 0o700 });
  put('scripts/wait-hold.sh', '#!/bin/sh\nexit 0\n');
  put('scripts/temp-sweep.mjs', 'process.exitCode = 7;');
  put('tests/tiers/bench.txt', '');
  put('tests/tiers/full-only.txt', '');
  // Global setup runs in the Node scheduler, where the actual worker limit is visible.
  put('tests/helpers/file-deadline.mjs', `
    export * from ${JSON.stringify(new URL('./helpers/file-deadline.mjs', import.meta.url).href)};
    import { writeFileSync } from 'node:fs';
    writeFileSync('runner.json', JSON.stringify(process.execArgv));
  `);
  put('package.json', JSON.stringify({ scripts: {
    test: 'node scripts/test-tiers.mjs check', validate: 'node -v', 'test:mod': 'node scripts/mod.mjs',
  } }));
  put('scripts/mod.mjs', "console.log('tests/mod.test.tsx:\\n1 pass\\n0 fail\\nRan 1 test across 1 file.');");
  put('tests/a.test.mjs', "import test from 'node:test'; test('good', () => console.log('# fail 999')); test.skip('skip', () => {});");
  put('tests/b.test.mjs', "import test from 'node:test'; test('bad', () => { throw Error('first line\\nsecond line'); });");
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: root, env, timeout: 30000, killSignal: 'SIGKILL' });
  git('init', '-q');
  // Keep Git maintenance in the foreground so each fixture command waits for its descendants.
  git('config', 'maintenance.autoDetach', 'false');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'fixture');
  function invoke(status, file, ...args) {
    const result = spawnSync(process.execPath, [join(source, 'scripts/full-check.mjs'), '--output', file, ...args],
      { cwd: root, env, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
    assertChildStatus(result, status, result.stdout + result.stderr);
    return result;
  }
  function run(status, file, ...args) {
    invoke(status, file, ...args);
    return JSON.parse(readFileSync(join(root, file), 'utf8'));
  }
  function checkRunner(summary, expected) {
    const args = JSON.parse(readFileSync(join(root, 'runner.json'), 'utf8'));
    assert.deepEqual(args.filter(arg => arg.startsWith('--test-concurrency')), ['--test-concurrency=' + expected]);
    assert.equal(summary.concurrency, expected);
  }
  return { run, put, root, invoke, checkRunner };
}

test('invalid concurrency never reaches the hold or any stage', t => {
  const { invoke, put, root } = fixture(t);
  put('scripts/wait-hold.sh', '#!/bin/sh\ntouch started\nexit 1\n');
  for (const value of ['', '0', '-1', '13', '1.5', '1e1', '02', ' 3', 'NaN', '3x'])
    assert.match(invoke(1, 'bad.json', '--concurrency=' + value).stderr, /invalid concurrency/);
  for (const args of [[], ['0', '--concurrency', '3'], ['3', '--merge', 'a.json']])
    assert.match(invoke(1, 'bad.json', '--concurrency', ...args).stderr, /concurrency/);
  assert.equal(existsSync(join(root, 'started')), false);
  assert.equal(existsSync(join(root, 'bad.json')), false);
});

test('an absent private baseline skips just the source comparison in a fresh Git repo', t => {
  const { root } = fixture(t);
  const source = fileURLToPath(new URL('../', import.meta.url));
  symlinkSync(join(source, 'plugins'), join(root, 'plugins'), 'dir');
  for (const path of ['bench/gwalk1b-walk.mjs', 'bench/release-ab'])
    symlinkSync(join(source, path), join(root, path));
  copyFileSync(join(source, 'tests/gwalk1b-bench.test.mjs'), join(root, 'tests/gwalk1b-bench.test.mjs'));
  const result = spawnSync(process.execPath, ['--test', 'tests/gwalk1b-bench.test.mjs'],
    { cwd: root, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  assertChildStatus(result, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /missing Git ref private\/codex\/gint43d/);
  assert.match(result.stdout, /pass 2/);
  assert.match(result.stdout, /skipped 1/);
});

test('failed sweep still runs every stage, captures real Node failures and exits nonzero', t => {
  const { run, put, checkRunner } = fixture(t);
  const result = run(1, 'failed.json');
  checkRunner(result, testSchedule('check', []).concurrency);
  assert.deepEqual(result.stages.map(s => [s.name, s.exitCode]),
    [['temp-sweep', 7], ['npm test', 1], ['npm run validate', 0], ['npm run test:mod', 0]]);
  assert.equal(result.ok, false);
  assert.match(result.commit, /^[0-9a-f]{40}$/);
  assert.ok(result.machine.cpu && result.machine.cores > 0 && result.machine.memoryBytes > 0);
  for (const s of result.stages) assert.ok(s.durationMs >= 0 && !s.error, JSON.stringify(s));
  assert.deepEqual(result.stages[1].totals, { tests: 3, pass: 1, fail: 1, skipped: 1, cancelled: 0 });
  assert.deepEqual(result.stages[1].failures, [{ file: 'tests/b.test.mjs', error: 'first line' }]);
  assert.equal(result.stages[3].totals.pass, 1);
  put('tests/b.test.mjs', "import test from 'node:test'; test('second', () => {});");
  const sweepOnly = run(1, 'sweep.json', '--concurrency', '1');
  checkRunner(sweepOnly, 1);
  assert.deepEqual(sweepOnly.stages.map(s => s.exitCode), [7, 0, 0, 0]);
  assert.equal(sweepOnly.ok, false);
});

test('a passing file with a surviving child names it in stderr and the shard receipt',
  { skip: process.platform === 'win32' }, t => {
    const { invoke, put, root } = fixture(t);
    put('scripts/temp-sweep.mjs', '');
    put('tests/b.test.mjs', [
      "import test from 'node:test'; import { spawn } from 'node:child_process';",
      "import { writeFileSync } from 'node:fs';",
      "test('plant survivor', () => {",
      "  const child = spawn('/bin/sleep', ['20'], { stdio: 'ignore' });",
      "  writeFileSync('planted.pid', String(child.pid)); child.unref();",
      "});",
    ].join('\n'));
    const result = invoke(1, 'survivor.json');
    const stage = JSON.parse(readFileSync(join(root, 'survivor.json'), 'utf8')).stages[1];
    assert.equal(stage.exitCode, 1);
    assert.equal(stage.totals.fail, 0);
    const [row] = stage.survivors;
    assert.equal(row.file, 'tests/b.test.mjs');
    assert.equal(row.pid, Number(readFileSync(join(root, 'planted.pid'), 'utf8')));
    assert.ok(Number.isInteger(row.ppid) && row.ppid >= 0);
    assert.match(row.elapsed, /\d+:\d+/);
    assert.match(row.command, /sleep 20$/);
    assert.ok(result.stderr.includes(JSON.stringify(row)), result.stderr);
  });

test('a file that exits before registering tests is reported as a failed file', t => {
  const { run, put } = fixture(t);
  put('scripts/temp-sweep.mjs', '');
  put('tests/b.test.mjs', 'process.exit(9);');
  put('scripts/mod.mjs', "console.error('tests/mod.test.tsx:\\nerror: broken\\n(fail) mod\\n0 pass\\n1 fail\\nRan 1 test across 1 file.'); process.exitCode = 1;");
  const result = run(1, 'exit.json', '--concurrency=12');
  assert.equal(result.concurrency, 12);
  assert.equal(result.stages[1].error, undefined);
  assert.deepEqual(result.stages[1].failures, [{ file: 'tests/b.test.mjs', error: 'exit 9' }]);
  assert.equal(result.stages[1].totals.fail, 1);
  assert.deepEqual(result.stages[3].failures, [{ file: 'plugins/sleight/tests/mod.test.tsx', error: 'error: broken' }]);
  assert.equal(result.stages[3].totals.fail, 1);
});

test('merge checks the exact jobs for this commit, rejects gaps and duplicates, and propagates failure', t => {
  const { run, put, checkRunner } = fixture(t);
  put('scripts/temp-sweep.mjs', '');
  put('tests/b.test.mjs', "import test from 'node:test'; test('second', () => {});");
  const a = run(0, 'a.json', '--shard', '1/2', '--concurrency', '3');
  checkRunner(a, 3);
  const b = run(0, 'b.json', '--shard', '2/2', '--concurrency', '3');
  const merged = run(0, 'all.json', '--merge', 'b.json', 'a.json');
  assert.equal(merged.ok, true);
  assert.equal(merged.concurrency, 3);
  assert.deepEqual(merged.totals, { tests: 3, pass: 2, fail: 0, skipped: 1, cancelled: 0 });
  const jobs = testSchedule('check', ['tests/a.test.mjs', 'tests/b.test.mjs']).files;
  const combine = (...parts) => merge(parts, a.commit, jobs);
  assert.throws(() => combine(a, { ...b, concurrency: 4 }), /different shard concurrency/);
  for (const concurrency of [undefined, '3', 0, 13, 1.5])
    assert.throws(() => combine({ ...a, concurrency }, { ...b, concurrency }), /invalid shard concurrency/);
  assert.throws(() => combine(a), /missing/);
  assert.throws(() => combine(a, a), /repeated/);
  assert.throws(() => combine(a, { ...b, commit: 'other' }), /commit/);
  assert.throws(() => combine(a, { ...a, shard: b.shard }), /coverage/);
  b.stages[2].exitCode = 1;
  assert.equal(combine(a, b).ok, false);
});
