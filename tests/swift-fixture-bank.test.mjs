import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { stageConformanceSource } from '../bench/swift-cache.mjs';
import { fixtureRequest, stageSwiftFixture, useFixtureSlot } from '../bench/swift-fixture-bank.mjs';
import { reconcile } from '../bench/swift-receipt.mjs';

function temp(t) {
  return registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-offline-test-')));
}

test('one slot verifies private copies, exact inputs, environment, tool identity and integrity', t => {
  const bank = temp(t);
  let compiler = 'toolchain-1', launches = 0, validated = 0;
  t.mock.method(cp, 'execFileSync', (command, args) => {
    assert.equal(command, '/usr/bin/xcrun');
    return compiler + args.join(' ');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  function build({ text = 'control', name = 'main.swift', flags = [], env = {}, status = 0, tamper, refuse } = {}) {
    const dir = temp(t), path = join(dir, name), output = join(dir, 'driver'), bytes = Buffer.from(text);
    writeFileSync(path, bytes, { mode: 0o600 });
    const args = ['swiftc', ...flags, '-module-cache-path', join(dir, 'modules'), path, '-o', output];
    const row = {};
    const validate = (command, argv) => {
      validated++;
      assert.equal(command, '/usr/bin/xcrun');
      assert.equal(argv.at(-3), join(bank, name));
      assert.deepEqual(readFileSync(argv.at(-3)), bytes);
      if (refuse) throw Error('fixture refused');
      if (tamper) writeFileSync(path, 'changed');
    };
    const compile = argv => {
      validate('/usr/bin/xcrun', argv);
      launches++;
      writeFileSync(output, status ? 'partial' : text, { mode: 0o700 });
      return { status };
    };
    useFixtureSlot({ path, bytes, output }, bank, '/usr/bin/xcrun', args, env, compile, validate, row);
    assert.equal(readFileSync(output, 'utf8'), status ? 'partial' : text);
    return { output, ...row };
  }
  const cold = build(), warm = build();
  assert.equal(cold.event, 'compile');
  assert.equal(warm.event, 'hit');
  assert.equal(launches, 1);
  assert.equal(validated, 2);
  assert.notEqual(lstatSync(cold.output).ino, lstatSync(warm.output).ino);
  assert.throws(() => build({ refuse: true }), /fixture refused/);
  assert.throws(() => build({ tamper: true }), /Staged Swift fixture changed/);
  writeFileSync(warm.output, 'damaged private copy');
  assert.equal(build().event, 'hit');
  const entry = join(bank, 'entry'), damaged = readFileSync(entry);
  damaged[damaged.length - 1] ^= 1;
  writeFileSync(entry, damaged);
  assert.equal(build().event, 'compile');
  for (const variation of [{ text: 'edit' }, { name: 'second.swift' }, { flags: ['-D', 'SLEIGHT_DRIVER_FIXTURES'] },
    { env: { SDKROOT: 'second' } }]) {
    assert.equal(build(variation).event, 'compile');
    assert.equal(build(variation).event, 'hit');
    assert.equal(build().event, 'compile');
  }
  compiler = 'toolchain-2';
  assert.equal(build().event, 'compile');
  assert.equal(build({ text: 'fail', status: 1 }).event, 'compile');
  assert.equal(build({ text: 'fail', status: 1 }).event, 'compile');
  assert.equal(build().event, 'hit', 'failure did not replace control');
  assert.deepEqual(readdirSync(bank), ['entry']);
});

test('an arbitrary generated file cannot opt into a persistent bank', t => {
  const dir = temp(t), path = join(dir, 'main.swift');
  const prior = { ...process.env };
  process.env.NODE_TEST_SWIFT_FIXTURE_BANK = join(dir, 'bank');
  process.env.NODE_TEST_SWIFT_CACHE_ROOT = join(dir, 'cache');
  t.after(() => {
    for (const key of ['NODE_TEST_SWIFT_FIXTURE_BANK', 'NODE_TEST_SWIFT_CACHE_ROOT']) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
  });
  stageSwiftFixture(import.meta.url, path, 'unreviewed');
  assert.equal(fixtureRequest('/usr/bin/xcrun', ['-module-cache-path', join(dir, 'modules'), path, '-o', path + '.out'], {}), undefined);
});

test('six workers share only the canonical control and keep distinct validated outputs', async t => {
  const root = temp(t), entry = join(root, 'worker.mjs'), cache = join(root, 'cache');
  const url = new URL('../bench/swift-cache.mjs', import.meta.url).href;
  writeFileSync(entry, `import { cachedSwiftc, stageConformanceSource } from ${JSON.stringify(url)};
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const dir = process.argv[2], root = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
    const main = stageConformanceSource(dir, 'control', false);
    const args = ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(dir, 'modules'), main, '-o', join(dir, 'driver')];
    cachedSwiftc('/usr/bin/xcrun', args, { timeout: 30000 }, {
      compilerVersion: () => 'fixture',
      validateInvocation(command, argv) {
        if (readFileSync(argv.at(-3), 'utf8') !== 'control') throw Error('wrong source');
        appendFileSync(join(root, 'validated'), 'v');
      },
      run(command, argv) {
        appendFileSync(join(root, 'compiled'), 'c');
        writeFileSync(argv.at(-1), 'binary');
        return { status: 0 };
      },
    });
    console.log(main);`);
  const dirs = Array.from({ length: 6 }, () => temp(t));
  const paths = await Promise.all(dirs.map(dir => new Promise((resolve, reject) => {
    cp.execFile(process.execPath, [entry, dir], { env: { ...process.env, NODE_TEST_SWIFT_CACHE_ROOT: cache },
      timeout: 60000, killSignal: 'SIGKILL' }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
  })));
  assert.equal(new Set(paths).size, 1);
  assert.equal(readFileSync(join(cache, 'compiled'), 'utf8'), 'c');
  assert.equal(readFileSync(join(cache, 'validated'), 'utf8'), 'vvvvvv');
  assert.equal(new Set(dirs.map(dir => lstatSync(join(dir, 'driver')).ino)).size, 6);
  const prior = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
  process.env.NODE_TEST_SWIFT_CACHE_ROOT = cache;
  t.after(() => {
    if (prior === undefined) delete process.env.NODE_TEST_SWIFT_CACHE_ROOT;
    else process.env.NODE_TEST_SWIFT_CACHE_ROOT = prior;
  });
  writeFileSync(paths[0], 'changed');
  assert.throws(() => stageConformanceSource(root, 'control', false), /control changed/);
  assert.notEqual(stageConformanceSource(root, 'control', true), paths[0]);
});

test('compiler receipts cover sync, async, promisified and nested calls without arguments or paths', t => {
  const root = temp(t), metrics = join(root, 'receipts'), script = join(root, 'probe.mjs');
  mkdirSync(metrics);
  symlinkSync('/usr/bin/true', join(root, 'swiftc'));
  const src = join(root, 'private.swift');
  writeFileSync(src, 'private source');
  const module = new URL('../bench/swift-cache.mjs', import.meta.url).href;
  writeFileSync(script, `import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
    import { promisify } from 'node:util';
    import { once } from 'node:events';
    import { cachedSwiftc } from ${JSON.stringify(module)};
    const [tool, source, child] = process.argv.slice(2);
    if (child) cachedSwiftc(tool, [source]);
    else {
      execFileSync(tool, [source]);
      spawnSync(tool, [source]);
      await once(spawn(tool, [source]), 'close');
      await once(execFile(tool, [source]), 'close');
      const done = promisify(execFile)(tool, [source]);
      if (!done.child) throw Error('lost child');
      await done;
      execFileSync(process.execPath, [process.argv[1], tool, source, 'child']);
    }`);
  const preload = new URL('./fixtures/swift-compile-metrics.mjs', import.meta.url).href;
  const result = cp.spawnSync(process.execPath, [script, join(root, 'swiftc'), src], {
    timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--import=' + preload, NODE_TEST_SWIFT_CENSUS_ROOT: metrics, PRIVATE: 'private value' },
  });
  assert.equal(result.status, 0, result.stderr);
  const data = readdirSync(metrics).map(name => readFileSync(join(metrics, name), 'utf8')).join('');
  assert.ok(!data.includes(root));
  assert.doesNotMatch(data, /private source|private value|private\.swift/);
  const rows = data.trim().split('\n').map(JSON.parse);
  const { compilers, requests } = reconcile(rows);
  assert.equal(compilers.length, 6);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].launches, 1);
  assert.equal(requests[0].reason, 'command');
  assert.equal(new Set(compilers.map(row => row.pid)).size, 2);
  for (const row of compilers) {
    assert.equal(row.exit, 0);
    assert.ok(row.finish >= row.start);
    assert.match(row.recipeDigest, /^[0-9a-f]{64}$/);
    assert.match(row.sourceDigest, /^[0-9a-f]{64}$/);
    assert.equal(row.interrupted, false);
  }
  const lost = reconcile(rows.filter(row => row.kind !== 'finish' || row.id !== compilers[0].id));
  assert.equal(lost.compilers.filter(row => row.interrupted).length, 1);
});
