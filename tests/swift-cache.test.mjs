import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import * as cache from '../bench/swift-cache.mjs';
import { prepareFirefoxQuit } from '../bench/fowl/firefox-browser.mjs';

function fixture(t) {
  const home = registerTemp(t, mkdtempSync(join(tmpdir(), 'sf6x-swift-')));
  const source = join(home, 'firefox-quit.swift');
  writeFileSync(source, 'first source');
  return { home, source, helpers: join(home, 'Library/Caches/sleight-bench/helpers') };
}

test('shared helper reuses source hashes across callers and rebuilds changed source', async t => {
  assert.equal(typeof cache.compileSwiftHelper, 'function');
  const f = fixture(t), calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    writeFileSync(args.at(-1), readFileSync(f.source));
    return { exit: { code: 0, signal: null }, groupClean: true, stdout: '', stderr: '' };
  };
  const first = await cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run });
  assert.equal(await cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run }), first);
  assert.equal(calls.length, 1);
  assert.match(first, /\/helpers\/firefox-quit-[a-f0-9]{64}$/);
  assert.equal(readFileSync(first, 'utf8'), 'first source');
  assert.equal(calls[0].command, '/usr/bin/xcrun');
  assert.deepEqual(calls[0].args.slice(0, 4), ['swiftc', '-module-cache-path',
    join(f.home, 'Library/Caches/sleight-bench/swift-module-cache'), f.source]);
  assert.equal(calls[0].options.timeoutMs, 310000, 'cold compile gets the Cursor admission allowance');
  assert.notEqual(calls[0].args.at(-1), first, 'publish after successful compilation');
  writeFileSync(f.source, 'second source');
  const second = await cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run });
  assert.notEqual(second, first);
  assert.equal(readFileSync(second, 'utf8'), 'second source');
  assert.equal(calls.length, 2);
  assert.equal(readdirSync(f.helpers).length, 2, 'private build directories removed');
});

test('failed compilation never publishes a partial helper and can retry', async t => {
  assert.equal(typeof cache.compileSwiftHelper, 'function');
  const f = fixture(t);
  let fail = true;
  const run = async (_command, args) => {
    writeFileSync(args.at(-1), fail ? 'partial' : 'complete');
    return { exit: { code: fail ? 1 : 0, signal: null }, groupClean: true, stderr: 'stub compiler' };
  };
  await assert.rejects(cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run }), /stub compiler/);
  assert.deepEqual(readdirSync(f.helpers), []);
  fail = false;
  assert.equal(readFileSync(await cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run }), 'utf8'), 'complete');
});

test('timed out stub compiler collects its resistant frontend process group before returning', async t => {
  assert.equal(typeof cache.compileSwiftHelper, 'function');
  const f = fixture(t), pidFile = join(f.home, 'frontend-pid');
  const compiler = join(f.home, 'compiler.mjs');
  writeFileSync(compiler, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    process.on('SIGTERM', () => {});
    const frontend = spawn(process.execPath, ['-e',
      "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 100);",
      process.argv[2]], { stdio: 'inherit' });
    writeFileSync(process.argv.at(-1), 'partial');
    setInterval(() => {}, 100);
  `);
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    assert.equal(command, '/usr/bin/xcrun');
    assert.equal(options.detached, true, 'compiler must own a process group');
    return spawn(process.execPath, [compiler, pidFile, args.at(-1)], options);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, timeoutMs: 1500 }), /timed out after 1500 ms/);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'frontend is gone');
  assert.deepEqual(readdirSync(f.helpers), [], 'no binary or staging directory survives timeout');
});

test('unconfirmed compiler collection preserves staging and refuses publication', async t => {
  assert.equal(typeof cache.compileSwiftHelper, 'function');
  const f = fixture(t);
  await assert.rejects(cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run: async (_command, args) => {
    writeFileSync(args.at(-1), 'partial');
    return { exit: { code: 0, signal: null }, groupClean: false, stderr: '' };
  } }), error => error.uncollected === true && /cleanup unconfirmed/.test(error.message));
  const entries = readdirSync(f.helpers);
  assert.equal(entries.length, 2);
  assert.equal(entries.filter(name => name.startsWith('.build-')).length, 1);
  assert.equal(entries.filter(name => name.endsWith('.lock')).length, 1, 'uncollected compiler retains exclusive ownership');
});

test('Firefox quit preparation shares the helper across controls and retains exact quit arguments', async t => {
  const f = fixture(t);
  let compiles = 0;
  const run = async (_command, args, options) => {
    compiles++;
    assert.match(args[3], /bench\/fowl\/firefox-quit\.swift$/);
    assert.equal(options.timeoutMs, 310000);
    writeFileSync(args.at(-1), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));\n', { mode: 0o700 });
    return { exit: { code: 0, signal: null }, groupClean: true, stderr: '' };
  };
  const moved = await prepareFirefoxQuit({ compilerVersion: 'fixture swiftc 1', home: f.home, run });
  const unchanged = await prepareFirefoxQuit({ compilerVersion: 'fixture swiftc 1', home: f.home, run });
  assert.equal(compiles, 1);
  for (const quit of [moved, unchanged]) {
    const reply = await quit({ pid: 4000, executable: '/fixture/Firefox', profileRoot: '/fixture/owned profile', startedMs: 1792266481999 });
    assert.deepEqual(JSON.parse(reply.stdout), ['4000', '/fixture/Firefox', '/fixture/owned profile', '1792266481']);
  }
});

test('a source edited during compilation cannot publish under its previous hash', async t => {
  assert.equal(typeof cache.compileSwiftHelper, 'function');
  const f = fixture(t);
  await assert.rejects(cache.compileSwiftHelper(f.source, { compilerVersion: 'fixture swiftc 1', home: f.home, run: async (_command, args) => {
    writeFileSync(f.source, 'changed during compile');
    writeFileSync(args.at(-1), 'different helper');
    return { exit: { code: 0, signal: null }, groupClean: true, stderr: '' };
  } }), /source changed/);
  assert.deepEqual(readdirSync(f.helpers), []);
});


test('helper cache keys compiler flags and version and serializes concurrent callers', async t => {
  const f = fixture(t); let compiles = 0;
  const run = async (_command, args) => {
    compiles++; await new Promise(resolve => setTimeout(resolve, 30));
    writeFileSync(args.at(-1), 'complete');
    return { exit: { code: 0 }, groupClean: true };
  };
  const options = { home: f.home, run, compilerVersion: 'fixture 1', flags: ['-O'] };
  const paths = await Promise.all(Array.from({ length: 6 }, () => cache.compileSwiftHelper(f.source, options)));
  assert.equal(new Set(paths).size, 1); assert.equal(compiles, 1);
  assert.notEqual(await cache.compileSwiftHelper(f.source, { ...options, flags: ['-Onone'] }), paths[0]);
  assert.notEqual(await cache.compileSwiftHelper(f.source, { ...options, compilerVersion: 'fixture 2' }), paths[0]);
  assert.equal(compiles, 3);
});

test('sync cache reuses real source bytes and preserves flags, failures and temporary mutations', t => {
  const f = fixture(t), previous = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
  process.env.NODE_TEST_SWIFT_CACHE_ROOT = join(f.home, 'sync-cache');
  t.after(() => { if (previous === undefined) delete process.env.NODE_TEST_SWIFT_CACHE_ROOT; else process.env.NODE_TEST_SWIFT_CACHE_ROOT = previous; });
  const source = new URL('./fixtures/swift-cache-main.swift', import.meta.url).pathname;
  let compiles = 0;
  const run = (_command, args) => { compiles++; writeFileSync(args.at(-1), 'binary'); return { status: 0 }; };
  const args = ['swiftc', '-O', '-module-cache-path', join(f.home, 'modules'), source, '-o', join(f.home, 'out')];
  const options = { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' };
  const injected = { run, compilerVersion: () => 'fixture 1' };
  assert.equal(cache.cachedSwiftc('/usr/bin/xcrun', args, options, injected).status, 0);
  assert.equal(cache.cachedSwiftc('/usr/bin/xcrun', args, options, injected).status, 0);
  assert.equal(compiles, 1);
  assert.throws(() => cache.cachedSwiftc('/usr/bin/xcrun', args, options, { ...injected, validateInvocation(command, invocation) {
    assert.equal(command, '/usr/bin/xcrun');
    assert.equal(invocation[invocation.indexOf('-module-cache-path') + 1], cache.swiftModuleCache(process.env.NODE_TEST_SWIFT_CACHE_ROOT));
    throw Error('fixture argv refused before cached delivery');
  } }), /fixture argv refused before cached delivery/);
  assert.equal(compiles, 1);
  cache.cachedSwiftc('/usr/bin/xcrun', args.map(arg => arg === '-O' ? '-Onone' : arg), options, injected);
  cache.cachedSwiftc('/usr/bin/xcrun', args, options, { ...injected, compilerVersion: () => 'fixture 2' });
  assert.equal(compiles, 3);
  const temporary = args.map(arg => arg === source ? f.source : arg);
  cache.cachedSwiftc('/usr/bin/xcrun', temporary, options, injected);
  cache.cachedSwiftc('/usr/bin/xcrun', temporary, options, injected);
  assert.equal(compiles, 5, 'temporary and broken sources compile fresh');
  const failed = { ...injected, compilerVersion: () => 'failed', run: () => { compiles++; return { status: 1, stderr: 'failed' }; } };
  assert.equal(cache.cachedSwiftc('/usr/bin/xcrun', args, options, failed).status, 1);
  assert.equal(cache.cachedSwiftc('/usr/bin/xcrun', args, options, failed).status, 1);
  assert.equal(compiles, 7, 'failed compile is never cached');

  // The same conformance control can serve several fresh driver directories.
  // Even the hit has to admit the final fixture argv and staged bytes.
  const first = cache.stageConformanceSource(f.home, 'control', false);
  let validated = 0;
  const hooks = { ...injected, validateInvocation() { validated++; } };
  function build(input, compiler = hooks, flags = ['-D', 'SLEIGHT_DRIVER_FIXTURES']) {
    const dir = mkdtempSync(join(f.home, 'call-'));
    const output = join(dir, 'driver');
    const argv = ['swiftc', ...flags, '-module-cache-path', join(dir, 'modules'), input, '-o', output];
    const result = cache.cachedSwiftc('/usr/bin/xcrun', argv, options, compiler);
    assert.equal(result.status, 0);
    assert.equal(readFileSync(output, 'utf8'), 'binary');
  }
  build(first);
  const second = cache.stageConformanceSource(f.home, 'control', false);
  assert.equal(second, first);
  build(second);
  assert.equal(compiles, 8);
  assert.equal(validated, 2);
  assert.throws(() => build(second, { ...hooks, validateInvocation() { throw Error('refused'); } }), /refused/);
  build(first, { ...hooks, compilerVersion: () => 'fixture 2' });
  build(first, hooks, []);
  build(first, hooks, ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-Onone']);
  assert.equal(compiles, 11);
  const mutant = cache.stageConformanceSource(f.home, 'control', true);
  assert.notEqual(mutant, first);
  build(mutant);
  build(mutant);
  build(cache.stageConformanceSource(f.home, 'changed control', false));
  assert.equal(compiles, 14);
});

test('independent test processes compile one real Swift binary and reuse it', { skip: process.platform !== 'darwin' }, async t => {
  const f = fixture(t), entry = join(f.home, 'compile.mjs');
  const moduleURL = new URL('../bench/swift-cache.mjs', import.meta.url).href;
  const source = new URL('./fixtures/swift-cache-main.swift', import.meta.url).pathname;
  writeFileSync(entry, `import { cachedSwiftc } from ${JSON.stringify(moduleURL)};
    const r = cachedSwiftc('/usr/bin/xcrun', ['swiftc', ${JSON.stringify(source)}, '-o', process.argv[2]],
      { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
    if (r.status !== 0) throw Error(r.stderr);`);
  const env = { ...process.env, NODE_TEST_SWIFT_CACHE_ROOT: join(f.home, 'process-cache'), NODE_TEST_SWIFT_CACHE_METRICS: '1' };
  const outputs = await Promise.all(Array.from({ length: 4 }, (_, i) => new Promise((resolve, reject) => {
    const child = childProcess.spawn(process.execPath, [entry, join(f.home, 'binary-' + i)], { env, stdio: 'pipe' });
    let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve(i) : reject(Error(stderr)));
  })));
  assert.equal(outputs.length, 4);
  const events = readdirSync(env.NODE_TEST_SWIFT_CACHE_ROOT).filter(name => name.startsWith('stats-'))
    .flatMap(name => readFileSync(join(env.NODE_TEST_SWIFT_CACHE_ROOT, name), 'utf8').trim().split('\n').map(JSON.parse));
  assert.equal(events.filter(row => row.event === 'compile').length, 1);
  assert.equal(events.filter(row => row.event === 'hit').length, 3);
  const result = childProcess.spawnSync(join(f.home, 'binary-0'), [], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0); assert.equal(result.stdout.trim(), 'swift-cache fixture');
});


test('a waiting caller refuses an old binary when its source changes after publication', async t => {
  const f = fixture(t); let complete;
  const run = async (_command, args) => {
    await new Promise(resolve => { complete = resolve; });
    writeFileSync(args.at(-1), 'original');
    return { exit: { code: 0 }, groupClean: true };
  };
  const options = { home: f.home, run, compilerVersion: 'fixture 1' };
  const first = cache.compileSwiftHelper(f.source, options);
  const waiting = cache.compileSwiftHelper(f.source, options);
  complete(); await first;
  writeFileSync(f.source, 'changed after owner published');
  await assert.rejects(waiting, /source changed while waiting/);
});


function plantedLock(f, owner, { old = false, sync = false } = {}) {
  // Match the adapter's toolchain key even when the test runner supplies SDKROOT.
  const flags = sync ? ['DEVELOPER_DIR', 'SDKROOT', 'TOOLCHAINS', 'MACOSX_DEPLOYMENT_TARGET']
    .map(key => process.env[key] ?? null) : [];
  const hash = cache.swiftCompileHash([f.source], flags, 'lock fixture');
  const lock = sync ? join(f.home, 'sync-cache', hash + '.lock') : join(f.helpers, 'firefox-quit-' + hash + '.lock');
  mkdirSync(lock, { recursive: true, mode: 0o700 });
  if (owner) writeFileSync(join(lock, 'owner-fixture'), JSON.stringify(owner));
  if (old) { const date = new Date(Date.now() - 3600000); utimesSync(lock, date, date); }
  return lock;
}
function identity(pid = process.pid) {
  return { pid, start: childProcess.execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
    encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  }).trim() };
}
function lockOptions(f, run) {
  return { home: f.home, compilerVersion: 'lock fixture', timeoutMs: 300, run: run ?? (async (_command, args) => {
    writeFileSync(args.at(-1), 'complete'); return { exit: { code: 0 }, groupClean: true };
  }) };
}

test('dead-owner helper lock recovers in under one second', async t => {
  const f = fixture(t);
  plantedLock(f, { pid: 2147483647, start: 'dead' });
  const start = performance.now();
  const binary = await cache.compileSwiftHelper(f.source, lockOptions(f));
  assert.equal(readFileSync(binary, 'utf8'), 'complete');
  assert.ok(performance.now() - start < 1000);
});

for (const sync of [false, true]) {
  for (const failure of ['timeout', 'error', 'dead']) {
    test(`${sync ? 'sync adapter' : 'helper'} checks pid before inspection and waits through ps ${failure}`, async t => {
      const f = fixture(t), pid = 2147483647, events = [];
      if (sync) f.source = new URL('./fixtures/swift-cache-main.swift', import.meta.url).pathname;
      const previous = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
      process.env.NODE_TEST_SWIFT_CACHE_ROOT = join(f.home, 'sync-cache');
      t.after(() => {
        if (previous === undefined) delete process.env.NODE_TEST_SWIFT_CACHE_ROOT;
        else process.env.NODE_TEST_SWIFT_CACHE_ROOT = previous;
        t.mock.restoreAll(); syncBuiltinESMExports();
      });
      const lock = plantedLock(f, { pid, start: 'owner start' }, { sync });
      const kill = process.kill.bind(process), inspect = childProcess.execFileSync;
      let polls = 0, inspections = 0;
      t.mock.method(process, 'kill', (target, signal) => {
        if (target !== pid) return kill(target, signal);
        assert.equal(signal, 0);
        events.push('alive'); polls++;
        if (failure === 'dead' || polls > 2) throw Object.assign(Error('dead pid'), { code: 'ESRCH' });
        return true;
      });
      t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
        if (command !== '/bin/ps' || args[1] !== String(pid))
          return inspect(command, args, { ...options, timeout: 1000, killSignal: 'SIGKILL' });
        events.push('inspect'); inspections++;
        assert.ok(existsSync(lock), 'inspection cannot remove the observed owner');
        throw Object.assign(Error('inspection unavailable'), failure === 'timeout'
          ? { code: 'ETIMEDOUT', status: null } : { status: 2 });
      });
      syncBuiltinESMExports();
      const compiled = (_command, args) => {
        assert.ok(polls > 2 || failure === 'dead', 'only confirmed death permits a compile');
        writeFileSync(args.at(-1), 'complete');
        return { status: 0, exit: { code: 0 }, groupClean: true };
      };
      if (sync) {
        const result = cache.cachedSwiftc('/usr/bin/xcrun', ['swiftc', f.source, '-o', join(f.home, 'out')],
          { timeout: 2000, killSignal: 'SIGKILL' }, { run: compiled, compilerVersion: () => 'lock fixture' });
        assert.equal(result.status, 0);
        assert.equal(readFileSync(join(f.home, 'out'), 'utf8'), 'complete');
      } else {
        assert.equal(readFileSync(await cache.compileSwiftHelper(f.source,
          { ...lockOptions(f, compiled), timeoutMs: 2000 }), 'utf8'), 'complete');
      }
      assert.equal(inspections, failure === 'dead' ? 0 : 2);
      assert.deepEqual(events, failure === 'dead' ? ['alive'] : ['alive', 'inspect', 'alive', 'inspect', 'alive']);
      assert.equal(existsSync(lock), false);
    });
  }
}

test('live helper owner is waited for and its pid and start time are recorded', async t => {
  const f = fixture(t); let finish, calls = 0;
  const options = lockOptions(f, async (_command, args) => {
    calls++; await new Promise(resolve => { finish = resolve; });
    writeFileSync(args.at(-1), 'complete'); return { exit: { code: 0 }, groupClean: true };
  });
  const owner = cache.compileSwiftHelper(f.source, options);
  const lock = readdirSync(f.helpers).find(name => name.endsWith('.lock'));
  const names = readdirSync(join(f.helpers, lock));
  assert.equal(names.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(f.helpers, lock, names[0]))), identity());
  const previousTZ = process.env.TZ;
  t.after(() => { if (previousTZ === undefined) delete process.env.TZ; else process.env.TZ = previousTZ; });
  process.env.TZ = 'Pacific/Honolulu';
  let settled = false;
  const waiter = cache.compileSwiftHelper(f.source, options).then(value => { settled = true; return value; });
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(settled, false); assert.equal(calls, 1);
  finish(); assert.equal(await waiter, await owner); assert.equal(calls, 1);
});

test('recycled pid with a different start time is a dead owner', async t => {
  const f = fixture(t);
  plantedLock(f, { ...identity(), start: 'a different process start' });
  assert.equal(readFileSync(await cache.compileSwiftHelper(f.source, lockOptions(f)), 'utf8'), 'complete');
});

test('expired live and legacy empty locks recover without serving partial staging', async t => {
  for (const owner of [identity(), null]) {
    const f = fixture(t);
    plantedLock(f, owner, { old: true });
    const bank = join(f.helpers, '.build-abandoned'); mkdirSync(bank); writeFileSync(join(bank, 'helper'), 'partial');
    assert.equal(readFileSync(await cache.compileSwiftHelper(f.source, lockOptions(f)), 'utf8'), 'complete');
    assert.equal(readFileSync(join(bank, 'helper'), 'utf8'), 'partial');
  }
});

test('sync adapter recovers dead and recycled owners and waits for a live owner', t => {
  const previous = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
  t.after(() => { if (previous === undefined) delete process.env.NODE_TEST_SWIFT_CACHE_ROOT; else process.env.NODE_TEST_SWIFT_CACHE_ROOT = previous; });
  for (const [owner, live] of [[{ pid: 2147483647, start: 'dead' }, false],
    [{ ...identity(), start: 'recycled' }, false], [identity(), true]]) {
    const f = fixture(t); f.source = new URL('./fixtures/swift-cache-main.swift', import.meta.url).pathname;
    process.env.NODE_TEST_SWIFT_CACHE_ROOT = join(f.home, 'sync-cache');
    const lock = plantedLock(f, owner, { sync: true });
    let calls = 0;
    const run = (_command, args) => { calls++; writeFileSync(args.at(-1), 'complete'); return { status: 0 }; };
    const invoke = () => cache.cachedSwiftc('/usr/bin/xcrun', ['swiftc', f.source, '-o', join(f.home, 'out')],
      { timeout: 150, killSignal: 'SIGKILL' }, { run, compilerVersion: () => 'lock fixture' });
    if (live) { assert.throws(invoke, /lock timed out/); assert.equal(calls, 0); assert.ok(existsSync(lock)); }
    else { const start = performance.now(); assert.equal(invoke().status, 0); assert.equal(calls, 1); assert.ok(performance.now() - start < 1000); }
  }
});

test('two independent stale-lock takeovers have one compile winner', async t => {
  const f = fixture(t), entry = join(f.home, 'takeover.mjs'), start = join(f.home, 'start');
  const lock = plantedLock(f, { pid: 2147483647, start: 'dead' });
  writeFileSync(entry, `import { compileSwiftHelper } from ${JSON.stringify(new URL('../bench/swift-cache.mjs', import.meta.url).href)};
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
    while (!existsSync(process.argv[4])) await new Promise(resolve => setTimeout(resolve, 5));
    const path = await compileSwiftHelper(process.argv[2], { home: process.argv[3], compilerVersion: 'lock fixture', timeoutMs: 2000,
      run: async (_command, args) => {
        appendFileSync(process.argv[4] + '.compiles', process.pid + '\\n');
        writeFileSync(args.at(-1), 'partial'); await new Promise(resolve => setTimeout(resolve, 100));
        writeFileSync(args.at(-1), 'complete'); return { exit: { code: 0 }, groupClean: true };
      } });
    console.log(path);`);
  const children = Array.from({ length: 2 }, () => childProcess.spawn(process.execPath, [entry, f.source, f.home, start], { stdio: 'pipe' }));
  const results = children.map(child => new Promise((resolve, reject) => {
    let stdout = '', stderr = ''; child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.once('error', reject); child.once('close', code => code === 0 ? resolve(stdout.trim()) : reject(Error(stderr)));
  }));
  writeFileSync(start, 'go');
  const paths = await Promise.all(results);
  assert.equal(new Set(paths).size, 1);
  assert.equal(readFileSync(start + '.compiles', 'utf8').trim().split('\n').length, 1);
  assert.equal(readFileSync(paths[0], 'utf8'), 'complete'); assert.equal(existsSync(lock), false);
});


test('an expired compiler release cannot remove its replacement owner', async t => {
  const f = fixture(t), finish = [];
  const options = lockOptions(f, async (_command, args) => {
    await new Promise(resolve => { finish.push(resolve); });
    writeFileSync(args.at(-1), 'complete'); return { exit: { code: 0 }, groupClean: true };
  });
  const original = cache.compileSwiftHelper(f.source, options);
  const lock = join(f.helpers, readdirSync(f.helpers).find(name => name.endsWith('.lock')));
  const date = new Date(Date.now() - 3600000); utimesSync(lock, date, date);
  const replacement = cache.compileSwiftHelper(f.source, options);
  assert.equal(finish.length, 2);
  const owner = readdirSync(lock);
  finish[0](); await original;
  assert.deepEqual(readdirSync(lock), owner);
  finish[1](); await replacement;
  assert.equal(existsSync(lock), false);
});
