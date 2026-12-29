import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile, unlink, rename, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLiveLock, clearLiveLock } from '../bench/live-lock.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('live runs admit one holder and release the lock after cleanup', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const results = await Promise.allSettled([acquireLiveLock(path), acquireLiveLock(path)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /Another live run/);
  await results.find(r => r.status === 'fulfilled').value();
  await assert.rejects(stat(path), { code: 'ENOENT' });
  const release = await acquireLiveLock(path);
  await release();
});

test('a live run cannot remove another holder or an existing lock file', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const release = await acquireLiveLock(path);
  await rm(path, { recursive: true });
  await writeFile(path, 'another holder');
  await assert.rejects(release(), /ownership changed/);
  await assert.rejects(acquireLiveLock(path), /Another live run/);
  await unlink(path);
});

test('releasing a lock another process removed says so instead of a bare ENOENT', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const release = await acquireLiveLock(path);
  await rm(path, { recursive: true });
  await assert.rejects(release(), { message: /removed by another process during this run/, code: 'LIVE_LOCK_REMOVED' });
});

test('a waiting live run takes the lock only after the holder releases it', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const release = await acquireLiveLock(path);
  let acquired = false;
  const next = acquireLiveLock(path, { wait: true, interval: 5 }).then(releaseNext => { acquired = true; return releaseNext; });
  await sleep(20);
  assert.equal(acquired, false);
  await release();
  const releaseNext = await next;
  assert.equal(acquired, true);
  await releaseNext();
});

test('interrupting a lock wait leaves the other holder intact', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const release = await acquireLiveLock(path);
  const controller = new AbortController();
  const next = acquireLiveLock(path, { wait: true, signal: controller.signal });
  const rejection = assert.rejects(next, { name: 'AbortError' });
  controller.abort(); await rejection;
  assert.ok((await stat(path)).isDirectory());
  await release();
});

test('an old release refuses a replacement directory and a symlink to the original inode', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock'), retained = join(bank, 'retained');
  const oldRelease = await acquireLiveLock(path);
  await rename(path, retained);
  const replacementRelease = await acquireLiveLock(path);
  await assert.rejects(oldRelease(), /ownership changed/);
  assert.ok((await stat(path)).isDirectory());
  await replacementRelease();
  await symlink(retained, path);
  await assert.rejects(oldRelease(), /ownership changed/);
  assert.ok((await stat(retained)).isDirectory());
});

test('a completed release cannot remove a later holder on repeated close', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const oldRelease = await acquireLiveLock(path);
  await oldRelease();
  const release = await acquireLiveLock(path);
  await oldRelease();
  assert.ok((await stat(path)).isDirectory());
  await release();
});

for (let trial = 1; trial <= 3; trial++) {
  test('reclaims a SIGKILLed trial with an owner record in under one second, trial ' + trial, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const path = join(bank, 'lock'), records = [];
    const module = new URL('../bench/live-lock.mjs', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { acquireLiveLock } from ${JSON.stringify(module)};
      await acquireLiveLock(process.argv[1]);
      console.log('ready');
      setInterval(() => {}, 1000);
    `, path], { stdio: ['ignore', 'pipe', 'inherit'] });
    const closed = once(child, 'exit');
    try {
      const ready = await Promise.race([once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }), closed.then(() => assert.fail('trial exited before readiness'))]);
      assert.equal(String(ready[0]).trim(), 'ready');
      const owner = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'));
      assert.equal(owner.pid, child.pid);
      assert.ok(owner.processStart && owner.command && owner.startedAt);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      assert.deepEqual(await closed, [null, 'SIGKILL']);
    }
    const start = performance.now();
    const release = await acquireLiveLock(path, { record: row => records.push(row) });
    const elapsed = performance.now() - start;
    t.diagnostic('Reclaimed in ' + elapsed.toFixed(1) + ' ms');
    assert.ok(elapsed < 1000);
    assert.deepEqual(records.map(({ type, pid }) => ({ type, pid })), [{ type: 'dead-live-lock', pid: child.pid }]);
    assert.equal(JSON.parse(await readFile(join(path, 'owner.json'), 'utf8')).pid, process.pid);
    await release();
    await assert.rejects(stat(path), { code: 'ENOENT' });
  });
}

test('an intentionally kept lock reports its reason and one recovery command', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock');
  const release = await acquireLiveLock(path);
  await release.keep('fixture cleanup unconfirmed');
  await assert.rejects(acquireLiveLock(path, { wait: true }), {
    code: 'LIVE_LOCK_KEPT', message: /fixture cleanup unconfirmed.*clear/s,
  });
});

test('a reused PID with a different start time is reclaimed', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock'), file = join(path, 'owner.json'), records = [];
  const old = await acquireLiveLock(path);
  const owner = JSON.parse(await readFile(file, 'utf8'));
  owner.processStart = '2000-01-01T00:00:00.000Z';
  await writeFile(file, JSON.stringify(owner));
  const release = await acquireLiveLock(path, { record: row => records.push(row) });
  assert.equal(records.length, 1);
  assert.equal(records[0].processStart, owner.processStart);
  await assert.rejects(old(), /ownership changed/);
  await release();
});

test('a child borrows the parent lock without acquiring or removing another directory', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, 'lock'), file = join(path, 'owner.json');
  const release = await acquireLiveLock(path);
  const parent = await stat(path);
  await assert.rejects(acquireLiveLock(path, { delegate: 'wrong' }), { code: 'LIVE_LOCK_DELEGATION_INVALID' });
  const module = new URL('../bench/live-lock.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { once } from 'node:events';
    import { acquireLiveLock } from ${JSON.stringify(module)};
    const input = once(process.stdin, 'data');
    const release = await acquireLiveLock(process.argv[1], { delegate: process.argv[2] });
    console.log('ready');
    await input;
    await release();
  `, path, release.delegation()], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'exit');
  try {
    const ready = await Promise.race([once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }), closed.then(() => assert.fail('delegate exited before readiness'))]);
    assert.equal(String(ready[0]).trim(), 'ready');
    const owner = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(owner.pid, process.pid);
    assert.equal(owner.delegate.pid, child.pid);
    assert.ok(owner.delegate.processStart);
    assert.equal((await stat(path)).ino, parent.ino);
    await assert.rejects(release(), { code: 'LIVE_LOCK_HELD' });
    await assert.rejects(acquireLiveLock(path), { code: 'LIVE_LOCK_HELD' });
  } finally {
    child.stdin.end('release');
    assert.deepEqual(await closed, [0, null]);
  }
  assert.equal((await stat(path)).ino, parent.ino);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).delegate, undefined);
  await release();
});

test('a kept owner record survives exit and its exact recovery command clears it', async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-live-lock-test-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const path = join(bank, "lock with 'quotes'");
  const module = new URL('../bench/live-lock.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireLiveLock } from ${JSON.stringify(module)};
    const release = await acquireLiveLock(process.argv[1]);
    await release.keep('fixture cleanup unconfirmed');
  `, path]);
  assert.deepEqual(await once(child, 'close'), [0, null]);
  const owner = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'));
  await assert.rejects(acquireLiveLock(path), error => error.code === 'LIVE_LOCK_KEPT' &&
    error.message.includes(owner.keptReason) && error.message.includes(owner.clearCommand));
  assert.throws(() => clearLiveLock(path, { id: 'different owner' }), { code: 'LIVE_LOCK_IDENTITY_CHANGED' });
  const clear = spawn('/bin/sh', ['-c', owner.clearCommand], { stdio: 'inherit' });
  assert.deepEqual(await once(clear, 'exit'), [0, null]);
  await assert.rejects(stat(path), { code: 'ENOENT' });
});
