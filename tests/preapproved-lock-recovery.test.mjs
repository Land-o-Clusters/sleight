import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import childProcess, { spawn } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

const source = process.env.PA1B_LOCK_MODULE ? pathToFileURL(process.env.PA1B_LOCK_MODULE) : new URL('../plugins/sleight/lib/preapproved.mjs', import.meta.url);
const store = await import(source.href);
const lockAsync = store.withPreapprovedLockAsync ?? (async (...args) => store.withPreapprovedLock(...args));
const addAsync = store.addPreapprovedAsync ?? store.addPreapproved;
function fixture(t) {
  const home = registerTemp(t, trackTemp(fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'sleight-pa1b-')))));
  const file = store.preapprovedFile(home);
  fs.mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ version: 1, apps: [{ app: 'A', riskLevel: 'low' }, { app: 'B', riskLevel: 'low' }] }), { mode: 0o600 });
  return { home, file, lock: file + '.lock' };
}
async function deadPID() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(Error(String(code)))); });
  return child.pid;
}
for (const kind of ['dead', 'reused', 'leftover-reclaim']) {
  for (const operation of ['add', 'remove', 'remove-all']) test(`${operation} recovers ${kind} without restoring a grant`, { skip: !['darwin', 'linux'].includes(process.platform) && kind !== 'dead' }, async t => {
    const f = fixture(t), pid = kind === 'reused' ? process.pid : await deadPID();
    fs.writeFileSync(f.lock, JSON.stringify({ pid, startTime: '1' }), { mode: 0o600 });
    if (kind === 'leftover-reclaim') fs.writeFileSync(f.lock + '.reclaim', '', { mode: 0o600 });
    if (operation === 'add') assert.equal(await addAsync('C', 'low', { home: f.home }), true);
    else if (operation === 'remove') assert.equal(store.removePreapproved('A', { home: f.home }), true);
    else assert.equal(store.removeAllPreapproved({ home: f.home }), 2);
    assert.deepEqual(store.listPreapproved({ home: f.home }).map(app => app.app), operation === 'add' ? ['A', 'B', 'C'] : operation === 'remove' ? ['B'] : []);
    assert.equal(fs.existsSync(f.lock), false);
  });
}
for (const record of ['', '{', '{"pid":0}', '{"pid":2147483648}']) test(`unprovable lock ${JSON.stringify(record)} names its path and one repair command`, async t => {
  const f = fixture(t); fs.writeFileSync(f.lock, record, { mode: 0o600 });
  await assert.rejects(lockAsync(f.file, () => assert.fail('must not enter'), { timeoutMs: 30 }), err => {
    assert.ok(err.message.includes(f.lock));
    assert.ok(err.message.includes(`rm -f -- '${f.lock}' '${f.lock}.reclaim'`));
    return true;
  });
  assert.equal(fs.readFileSync(f.lock, 'utf8'), record);
  assert.deepEqual(store.listPreapproved({ home: f.home }).map(app => app.app), ['A', 'B']);
});
test('a genuine live owner is retained and timeout remains five seconds while timers run', async t => {
  const f = fixture(t); fs.writeFileSync(f.lock, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20), started = Date.now();
  try { await assert.rejects(lockAsync(f.file, () => assert.fail('must not enter')), /writer busy/); }
  finally { clearInterval(timer); }
  assert.ok(Date.now() - started >= 4900);
  assert.ok(ticks >= 2, `event loop advanced ${ticks} times`);
  assert.equal(fs.existsSync(f.lock), true);
});
test('Always allow waits asynchronously and succeeds when the live writer releases', async t => {
  const f = fixture(t); fs.writeFileSync(f.lock, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  let timerFired = false;
  const timer = setTimeout(() => { timerFired = true; fs.unlinkSync(f.lock); }, 100);
  try { assert.equal(await addAsync('C', 'low', { home: f.home }), true); }
  finally { clearTimeout(timer); }
  assert.equal(timerFired, true);
  assert.deepEqual(store.listPreapproved({ home: f.home }).map(app => app.app), ['A', 'B', 'C']);
});
for (const outcome of ['live', 'error', 'invalid']) test(`async process identity lookup yields during contention: ${outcome}`, async t => {
  const f = fixture(t), birth = 'Mon Nov  2 00:00:00 2026', startTime = String(Date.parse(birth + ' GMT') / 1000);
  const record = JSON.stringify({ pid: process.pid, startTime });
  fs.writeFileSync(f.lock, record, { mode: 0o600 });
  const calls = []; let syncCalls = 0, ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  t.after(() => { clearInterval(timer); t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(childProcess, 'execFileSync', () => { syncCalls++; return birth; });
  t.mock.method(childProcess, 'execFile', (command, args, options, callback) => {
    const before = ticks;
    calls.push({ command, args, options });
    setTimeout(() => {
      assert.ok(ticks > before, 'timers must run while ps is pending');
      callback(outcome === 'error' ? Object.assign(new Error('ps timeout'), { code: 'ETIMEDOUT' }) : null,
        outcome === 'invalid' ? 'unreadable birth' : birth);
    }, 40);
  });
  syncBuiltinESMExports();
  const started = Date.now();
  await assert.rejects(lockAsync(f.file, () => assert.fail('must retain live holder'), { timeoutMs: 250 }), /writer busy/);
  assert.equal(syncCalls, 0, 'neither own birth nor holder birth may call synchronous ps');
  assert.ok(calls.length >= 3, `expected own birth and repeated holder polls, got ${calls.length}`);
  for (const { command, args, options } of calls) {
    assert.equal(command, '/bin/ps'); assert.deepEqual(args, ['-o', 'lstart=', '-p', String(process.pid)]);
    assert.ok(options.timeout > 0 && options.timeout <= 1000); assert.equal(options.killSignal, 'SIGKILL');
  }
  assert.ok(Date.now() - started >= 250, 'contention must last until its deadline');
  assert.equal(fs.readFileSync(f.lock, 'utf8'), record);
});
test('unsafe recovery guard refuses with repair command without touching its target', async t => {
  const f = fixture(t), target = join(f.home, 'target');
  fs.writeFileSync(f.lock, JSON.stringify({ pid: await deadPID() }), { mode: 0o600 });
  fs.writeFileSync(target, 'unchanged', { mode: 0o600 }); fs.symlinkSync(target, f.lock + '.reclaim');
  await assert.rejects(lockAsync(f.file, () => assert.fail('unsafe guard')), err => {
    assert.ok(err.message.includes(f.lock)); assert.match(err.message, /rm -f --/); return true;
  });
  assert.equal(fs.readFileSync(target, 'utf8'), 'unchanged');
});

// A contending lstat can resolve the name before unlink and sample the inode
// afterwards. Pin that inode across the actual release to replay the split.
for (const [first, second] of [['A', 'B'], ['B', 'A']]) {
  for (const operation of ['add', 'remove']) {
    test(`writer release during lookup, ${operation} ${first} then ${second}, preserves both edits`, async t => {
      const f = fixture(t);
      if (operation === 'remove') assert.equal(await addAsync('C', 'low', { home: f.home }), true);
      const edit = (app, io) => operation === 'add'
        ? addAsync(app + 'new', 'low', { home: f.home, io })
        : store.removePreapproved(app, { home: f.home, io });
      let release, sampled = false, acquired = false;
      assert.equal(await edit(first, { ...fs, unlinkSync(path) {
        if (path !== f.lock) return fs.unlinkSync(path);
        assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')).pid, process.pid);
        release = () => fs.unlinkSync(path);
      } }), true);
      assert.ok(release, 'first writer published and reached unlink');
      assert.equal(await edit(second, { ...fs,
        lstatSync(path, ...args) {
          if (path !== f.lock || sampled) return fs.lstatSync(path, ...args);
          const fd = fs.openSync(path, 'r');
          try {
            assert.equal(fs.fstatSync(fd).nlink, 1);
            release();
            const stat = fs.fstatSync(fd);
            t.diagnostic(`${operation} at release: nlink=${stat.nlink} mode=${(stat.mode & 0o777).toString(8)}`);
            assert.equal(stat.nlink, 0);
            sampled = true;
            return stat;
          } finally { fs.closeSync(fd); }
        },
        openSync(path, flags, ...args) {
          if (path === f.lock) assert.ok(flags & fs.constants.O_EXCL, 'never read a detached owner');
          const fd = fs.openSync(path, flags, ...args);
          if (path === f.lock) acquired = true;
          return fd;
        },
      }), true);
      assert.ok(sampled && acquired, 'second writer acquired a new exclusive lock');
      assert.equal(fs.existsSync(f.lock), false);
      assert.deepEqual(store.listPreapproved({ home: f.home }).map(a => [a.app, a.riskLevel]).sort(),
        (operation === 'add' ? ['A', 'Anew', 'B', 'Bnew'] : ['C']).map(app => [app, 'low']));
    });
  }
}

test('a live replacement after a zero-link lookup remains the owner', async t => {
  const f = fixture(t), record = JSON.stringify({ pid: process.pid });
  fs.writeFileSync(f.lock, record, { mode: 0o600 });
  let samples = 0;
  const io = { ...fs, lstatSync(path, ...args) {
    const stat = fs.lstatSync(path, ...args);
    if (path === f.lock && ++samples === 1) stat.nlink = 0;
    return stat;
  } };
  await assert.rejects(lockAsync(f.file, () => assert.fail('live replacement'), { io, timeoutMs: 30 }), /writer busy/);
  assert.ok(samples >= 2);
  assert.equal(fs.readFileSync(f.lock, 'utf8'), record);
});

for (const kind of ['zero links', 'hard link', 'symlink', 'directory', 'oversize', 'owner', 'mode']) {
  test(`unsafe writer metadata after release still refuses: ${kind}`, {
    skip: process.platform === 'win32' && ['owner', 'mode'].includes(kind),
  }, async t => {
    const f = fixture(t), record = JSON.stringify({ pid: await deadPID() });
    fs.writeFileSync(f.lock, record, { mode: 0o600 });
    let samples = 0;
    const io = { ...fs, lstatSync(path, ...args) {
      const stat = fs.lstatSync(path, ...args);
      if (path !== f.lock) return stat;
      if (++samples === 1 || kind === 'zero links') stat.nlink = 0;
      else if (kind === 'hard link') stat.nlink = 2;
      else if (kind === 'symlink') stat.isSymbolicLink = () => true;
      else if (kind === 'directory') stat.isFile = () => false;
      else if (kind === 'oversize') stat.size = 1025;
      else if (kind === 'owner') stat.uid++;
      else if (kind === 'mode') stat.mode |= 0o020;
      return stat;
    } };
    await assert.rejects(lockAsync(f.file, () => assert.fail('unsafe lock'), { io, timeoutMs: 100 }),
      /unreadable or unsafe writer lock/);
    assert.equal(samples, 2);
    assert.equal(fs.readFileSync(f.lock, 'utf8'), record);
    assert.equal(fs.existsSync(f.lock + '.reclaim'), false);
  });
}

test('simultaneous stale-lock reclaimers serialize additions and revocations', async t => {
  const f = fixture(t), moduleURL = source.href;
  for (const operation of ['add', 'remove']) {
    fs.writeFileSync(f.lock, JSON.stringify({ pid: await deadPID() }), { mode: 0o600 });
    const code = `import * as fs from 'node:fs'; import { setTimeout as delay } from 'node:timers/promises';
      const store = await import(process.argv[1]), home = process.argv[2], app = process.argv[3], op = process.argv[4];
      fs.writeFileSync(home + '/ready-' + op + app, '');
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(home + '/ready-' + op + (app === 'A' ? 'B' : 'A'))) { if (Date.now() >= deadline) throw Error('rendezvous timeout'); await delay(5); }
      if (op === 'add') await (store.addPreapprovedAsync ?? store.addPreapproved)(app + 'new', 'low', { home });
      else store.removePreapproved(app, { home });`;
    const writers = ['A', 'B'].map(app => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code, moduleURL, f.home, app, operation],
        { stdio: ['ignore', 'ignore', 'pipe'], timeout: 15000, killSignal: 'SIGKILL' });
      let stderr = ''; child.stderr.on('data', data => stderr += data);
      return new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => code === 0 ? resolve() : reject(Error(`${code ?? signal}: ${stderr}`))); });
    });
    await Promise.all(writers);
    assert.deepEqual(store.listPreapproved({ home: f.home }).map(app => app.app).sort(), operation === 'add' ? ['A', 'Anew', 'B', 'Bnew'] : ['Anew', 'Bnew']);
  }
});
for (const startTime of ['', 'garbled', '-1']) test(`a live PID with malformed birth ${JSON.stringify(startTime)} is not evicted`, async t => {
  const f = fixture(t), record = JSON.stringify({ pid: process.pid, startTime });
  fs.writeFileSync(f.lock, record, { mode: 0o600 });
  await assert.rejects(lockAsync(f.file, () => assert.fail('live owner'), { timeoutMs: 30 }), /writer busy/);
  assert.equal(fs.readFileSync(f.lock, 'utf8'), record);
});
test('parked platforms retain legacy dead-owner recovery without a flock dependency', async t => {
  const f = fixture(t);
  fs.writeFileSync(f.lock, JSON.stringify({ pid: await deadPID() }), { mode: 0o600 });
  const code = `Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = await import(process.argv[1]);
    store.withPreapprovedLock(process.argv[2], () => {}, { timeoutMs: 100 });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, source.href, f.file],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 15000, killSignal: 'SIGKILL' });
  let stderr = ''; child.stderr.on('data', data => stderr += data);
  const exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  assert.equal(exit, 0, stderr);
  assert.equal(fs.existsSync(f.lock), false);
  assert.equal(fs.existsSync(f.lock + '.reclaim'), false);
});
test('a pending Always allow for an app without a row cannot undo a later removal, and a removal of another app is no matter', async t => {
  for (const [gone, left] of [['com.example.New', ['B']], ['com.example.Other', ['B', 'com.example.New']]]) {
    const f = fixture(t); fs.writeFileSync(f.file, JSON.stringify({ version: 1, apps: [{ app: 'B', riskLevel: 'low' }] }), { mode: 0o600 });
    fs.writeFileSync(f.lock, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
    const pending = addAsync('com.example.New', 'high', { home: f.home }).catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 30));
    fs.unlinkSync(f.lock); store.removePreapproved(gone, { home: f.home });
    const done = await pending; if (left.length === 1) assert.match(String(done), /approval changed while waiting/); else assert.equal(done, true);
    assert.deepEqual(store.listPreapproved({ home: f.home }).map(app => app.app), left);
  }
});
for (const change of ['remove', 'lower']) test(`a pending Always allow cannot undo a later ${change}`, async t => {
  const f = fixture(t);
  if (change === 'lower') fs.writeFileSync(f.file, JSON.stringify({ version: 1, apps: [{ app: 'A', riskLevel: 'medium' }, { app: 'B', riskLevel: 'low' }] }), { mode: 0o600 });
  fs.writeFileSync(f.lock, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  const pending = addAsync('A', 'high', { home: f.home });
  const refused = assert.rejects(pending, /approval changed while waiting/);
  await new Promise(resolve => setTimeout(resolve, 30));
  fs.unlinkSync(f.lock);
  if (change === 'remove') store.removePreapproved('A', { home: f.home });
  else fs.writeFileSync(f.file, JSON.stringify({ version: 1, apps: [{ app: 'A', riskLevel: 'low' }, { app: 'B', riskLevel: 'low' }] }), { mode: 0o600 });
  await refused;
  const apps = store.listPreapproved({ home: f.home });
  assert.deepEqual(apps.map(app => app.app), change === 'remove' ? ['B'] : ['A', 'B']);
  assert.equal(apps.find(app => app.app === 'A')?.riskLevel, change === 'remove' ? undefined : 'low');
});
