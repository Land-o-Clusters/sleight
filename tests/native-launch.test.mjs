import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const atomicRename = { skip: process.platform === 'win32', timeout: 15000 };
const limiter = new URL('./helpers/native-launch-lock.mjs', import.meta.url).href;
const stub = `
  const { appendFileSync } = require('node:fs');
  const record = kind => appendFileSync(process.argv[1], JSON.stringify({
    kind, id: process.argv[2], at: String(process.hrtime.bigint())
  }) + '\\n');
  record('start');
  setTimeout(() => {
    record('end');
    if (process.argv[2] === 'sync-1') process.kill(process.pid, 'SIGKILL');
  }, 35);
`;

test('two processes serialize six helpers and cool down after a crash', atomicRename, async t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-native-launch-test-')));
  const log = join(root, 'events.jsonl');
  const worker = `
    import cp from 'node:child_process';
    import { once } from 'node:events';
    import assert from 'node:assert/strict';
    import { createLaunchLock } from ${JSON.stringify(limiter)};
    const [mode, lockPath, log, stub] = process.argv.slice(1);
    const lock = createLaunchLock(lockPath);
    process.stdout.write('ready\\n');
    process.stdin.resume();
    await once(process.stdin, 'end');
    for (let i = 0; i < 3; i++) {
      const args = ['-e', stub, log, mode + '-' + i];
      if (mode === 'sync') {
        const result = lock.runSync(() => cp.spawnSync(process.execPath, args, { timeout: 3000, killSignal: 'SIGKILL' }));
        assert.equal(result.status, i === 1 ? null : 0);
        assert.equal(result.signal, i === 1 ? 'SIGKILL' : null);
      } else if (i === 0) {
        const child = lock.runAsync(() => cp.spawn(process.execPath, args));
        assert.deepEqual(await once(child, 'close'), [0, null]);
      } else {
        // execFile returns a ChildProcess with the same callback contract.
        await new Promise((resolve, reject) => {
          lock.runAsync(() => cp.execFile(process.execPath, args, (error, stdout, stderr) => {
            if (error) reject(error); else resolve({ stdout, stderr });
          }));
        });
      }
    }
  `;
  const workers = ['sync', 'async'].map(mode => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', worker, mode, join(root, 'lock'), log, stub]);
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    return { child, ready: once(child.stdout, 'data'), closed: once(child, 'close'), stderr: () => stderr };
  });
  await Promise.race([
    Promise.all(workers.map(w => w.ready)),
    ...workers.map(async w => { await w.closed; assert.fail(w.stderr()); }),
  ]);
  for (const { child } of workers) child.stdin.end();
  for (const w of workers) assert.deepEqual(await w.closed, [0, null], w.stderr());
  const events = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.length, 12);
  for (let i = 0; i < events.length; i += 2) {
    const [start, end] = events.slice(i, i + 2);
    assert.equal(start.kind, 'start');
    assert.equal(end.kind, 'end');
    assert.equal(end.id, start.id);
    if (i > 0) assert.ok(BigInt(start.at) - BigInt(events[i - 1].at) >= 100_000_000n);
  }
});

test('a timed-out helper returns Node status and the next launch completes', atomicRename, async t => {
  const { createLaunchLock } = await import(limiter);
  const { spawnSync } = await import('node:child_process');
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-native-launch-timeout-')));
  const lock = createLaunchLock(join(root, 'lock'));
  const timedOut = lock.runSync(() => spawnSync(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
    { timeout: 150, killSignal: 'SIGKILL' }));
  assert.equal(timedOut.error.code, 'ETIMEDOUT');
  assert.equal(timedOut.signal, 'SIGKILL');
  const child = lock.runAsync(() => spawn(process.execPath, ['-e', '']));
  assert.deepEqual(await once(child, 'close'), [0, null]);
});

test('a contender reclaims a dead owner after the recorded child exits', atomicRename, async t => {
  const { createLaunchLock } = await import(limiter);
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-native-launch-stale-')));
  const lockPath = join(root, 'lock'), log = join(root, 'events.jsonl');
  const owner = spawn(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    import { createLaunchLock } from ${JSON.stringify(limiter)};
    const [path, stub, log] = process.argv.slice(1);
    createLaunchLock(path).runAsync(() => spawn(process.execPath, ['-e', stub, log, 'orphan'], { stdio: 'ignore' }));
    process.exit(0);
  `, lockPath, stub, log], { stdio: 'ignore' });
  assert.deepEqual(await once(owner, 'close'), [0, null]);

  const child = createLaunchLock(lockPath).runAsync(() => spawn(process.execPath, ['-e', stub, log, 'new-owner']));
  assert.deepEqual(await once(child, 'close'), [0, null]);
  const events = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(({ id, kind }) => [id, kind]),
    [['orphan', 'start'], ['orphan', 'end'], ['new-owner', 'start'], ['new-owner', 'end']]);
  assert.ok(BigInt(events[2].at) - BigInt(events[1].at) >= 100_000_000n);
});

test('detects AppKit by load command in thin and universal executables', { skip: process.platform === 'win32' }, async t => {
  const { appKitExecutable } = await import('./helpers/native-launch.mjs');
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-native-launch-mach-o-')));
  function thin(framework) {
    const name = '/System/Library/Frameworks/' + framework + '.framework/Versions/C/' + framework;
    const command = Buffer.alloc(24 + name.length + 8);
    command.writeUInt32LE(0xc, 0);
    command.writeUInt32LE(command.length, 4);
    command.writeUInt32LE(24, 8);
    command.write(name, 24);
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf, 0);
    header.writeUInt32LE(2, 12);
    header.writeUInt32LE(1, 16);
    header.writeUInt32LE(command.length, 20);
    return Buffer.concat([header, command]);
  }
  const ui = thin('AppKit'), plain = thin('Foundation');
  const fat = Buffer.alloc(48);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(2, 4);
  fat.writeUInt32BE(fat.length, 16);
  fat.writeUInt32BE(fat.length + plain.length, 36);
  for (const [name, bytes, linked] of [
    ['plain', plain, false], ['app', ui, true], ['universal', Buffer.concat([fat, plain, ui]), true],
  ]) {
    const path = join(root, name);
    writeFileSync(path, bytes, { mode: 0o700 });
    assert.equal(appKitExecutable(path), linked);
  }
});

test('a long-lived helper holds the lock only through its startup window', atomicRename, async t => {
  // gint24w's full check (2026-11-21) stalled for 76 min: tests that keep one host alive while starting another either threw
  // or waited out the 900 s limit, because the lock lasted the helper's whole life.
  const { createLaunchLock } = await import(limiter);
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-native-launch-window-')));
  const lockPath = join(root, 'lock');
  const lock = createLaunchLock(lockPath);
  const host = lock.runAsync(() => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
  t.after(() => host.kill('SIGKILL'));
  // The owning process may start a second helper while the first is alive.
  const second = lock.runAsync(() => spawn(process.execPath, ['-e', '']));
  assert.deepEqual(await once(second, 'close'), [0, null]);
  const third = lock.runAsync(() => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
  t.after(() => third.kill('SIGKILL'));
  // Another process gets the lock within the startup window while both long-lived helpers still run.
  const began = Date.now();
  const other = spawn(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import { createLaunchLock } from ${JSON.stringify(limiter)};
    const child = createLaunchLock(process.argv[1]).runAsync(() => spawn(process.execPath, ['-e', '']));
    await once(child, 'close');
  `, lockPath], { stdio: 'ignore' });
  assert.deepEqual(await once(other, 'close'), [0, null]);
  assert.ok(Date.now() - began < 5000, 'waited ' + (Date.now() - began) + ' ms');
  assert.equal(host.exitCode, null);
  assert.equal(third.exitCode, null);
});
