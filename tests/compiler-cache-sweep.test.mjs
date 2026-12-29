import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { prepareNativeHelpers, preparePdfHelper } from '../plugins/sleight/lib/direct-browser/host.mjs';
import { prepareMacDriver } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { recordPublication, recordStage, recordedBank, sweepCompilerCaches } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { marker } from '../plugins/sleight/lib/cache-entry.mjs';

const old = new Date(Date.now() - 2 * 3600000);
function fixture(t) {
  const root = realpathSync(registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-compiler-sweep-')))));
  const cacheRoot = join(root, 'cache');
  mkdirSync(cacheRoot, { mode: 0o700 });
  const entry = (name, { pid, fresh, legacy, artifact } = {}) => {
    const bank = join(cacheRoot, name);
    mkdirSync(bank, { mode: 0o700 });
    if (pid) writeFileSync(join(bank, 'owner.json'), JSON.stringify({ pid }), { mode: 0o600 });
    const modules = join(bank, 'module-cache');
    mkdirSync(modules, { mode: 0o700 });
    if (!legacy) recordStage(bank, name.startsWith('mac-driver/') ? { 'glide-engine': 'glide-engine.swift' } : undefined);
    writeFileSync(join(modules, 'Swift-ABC123.swiftmodule'), 'leftovers');
    if (artifact) writeFileSync(join(bank, artifact[0]), artifact[1]);
    if (!legacy && /[a-f0-9]{64}$/.test(name)) recordPublication(bank, bank);
    if (!fresh) for (const path of [modules, bank]) utimesSync(path, old, old);
    return bank;
  };
  const source = readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/pdf-host.swift', import.meta.url));
  const inventory = { accepted: true, protocol: 1, helperMode: 'source', node: process.version,
    files: [{ path: 'native/pdf-host.swift', sha256: createHash('sha256').update(source).digest('hex') }] };
  const build = options => preparePdfHelper({ cacheRoot, inventory,
    compile: async ({ binary }) => writeFileSync(binary, 'fixture'), ...options });
  return { root, cacheRoot, entry, build };
}

const skip = process.platform !== 'darwin';
test('the next locked compile clears abandoned staging and only modules from a finished build', { skip }, async t => {
  const { root, cacheRoot, entry, build } = fixture(t);
  const stale = entry('build-stale1', { pid: 2147483647 }), legacy = entry('build-legacy', { legacy: true });
  const fresh = entry('build-fresh1', { fresh: true }), live = entry('build-active', { pid: process.pid });
  const child = entry('build-child1'), peer = entry('build-parent', { pid: process.ppid });
  const invalid = entry('build-badrec');
  writeFileSync(join(invalid, 'owner.json'), 'bad', { mode: 0o600 });
  utimesSync(invalid, old, old);
  const published = entry('a'.repeat(64), { artifact: ['build.json', 'preserve'] }), recent = entry('b'.repeat(64), { fresh: true });
  utimesSync(published, old, old);
  const other = entry('build-unrelated');
  const outside = join(root, 'outside');
  mkdirSync(outside, { mode: 0o700 });
  mkdirSync(join(outside, 'module-cache'), { mode: 0o700 });
  for (const path of [join(outside, 'module-cache'), outside]) utimesSync(path, old, old);
  for (const name of ['build-linked', 'c'.repeat(64)]) symlinkSync(outside, join(cacheRoot, name));
  const linked = join(cacheRoot, 'd'.repeat(64));
  mkdirSync(linked, { mode: 0o700 });
  symlinkSync(outside, join(linked, 'module-cache'));
  utimesSync(linked, old, old);
  let locked = false;
  const result = await build({ compilerProcesses: () => {
    locked = existsSync(join(cacheRoot, 'build.lock'));
    return [join(child, 'peer-host')];
  } });
  assert.equal(result.status, 'ready');
  assert.equal(existsSync(stale), false);
  assert.ok(existsSync(legacy));
  assert.ok(recordedBank(result.directory));
  assert.ok(locked);
  assert.equal(existsSync(join(published, 'module-cache')), false);
  assert.equal(readFileSync(join(published, 'build.json'), 'utf8'), 'preserve');
  for (const bank of [fresh, live, peer, child, invalid, recent, other, outside])
    assert.ok(existsSync(join(bank, 'module-cache')), bank);
  assert.ok(lstatSync(join(linked, 'module-cache')).isSymbolicLink());
  assert.ok(lstatSync(join(cacheRoot, 'build-linked')).isSymbolicLink());
});

test('a mac-driver compile sweeps its own root and keeps the finished driver and parent cache', { skip }, async t => {
  const { cacheRoot, entry } = fixture(t), driver = join(cacheRoot, 'mac-driver');
  mkdirSync(driver, { mode: 0o700 });
  const parent = entry('build-parent');
  const stale = entry('mac-driver/build-stale1', { pid: 2147483647 });
  const fresh = entry('mac-driver/build-fresh1', { fresh: true });
  const live = entry('mac-driver/build-active', { pid: process.ppid });
  const version = entry('mac-driver/' + 'e'.repeat(64), { artifact: ['glide-engine', 'previous'] });
  utimesSync(version, old, old);
  const compiled = [];
  const built = await prepareMacDriver({ cacheRoot: driver, tools: async () => true, prebuilt: () => undefined,
    prepare: (options, sources) => prepareNativeHelpers({ ...options, compilerProcesses: () => [],
      compile: async ({ name, binary }) => { compiled.push(name); writeFileSync(binary, 'fixture'); } }, sources) });
  assert.equal(built.status, 'ready');
  assert.deepEqual(compiled, ['peer-host', 'glide-engine']);
  assert.ok(existsSync(built.binary));
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(join(version, 'module-cache')), false);
  assert.equal(readFileSync(join(version, 'glide-engine'), 'utf8'), 'previous');
  for (const bank of [parent, fresh, live]) assert.ok(existsSync(join(bank, 'module-cache')), bank);
});

test('a recorded 0750 bank is swept, and a bank another account can write is kept', { skip }, async t => {
  const { cacheRoot, entry, build } = fixture(t);
  const banks = { 'build-remnt1': 0o750, 'build-group1': 0o770, 'build-world1': 0o752 };
  for (const [name, mode] of Object.entries(banks)) {
    const bank = entry(name), modules = join(bank, 'module-cache');
    for (const path of [modules, bank]) { chmodSync(path, mode); utimesSync(path, old, old); }
  }
  const [remnant, group, world] = Object.keys(banks).map(name => join(cacheRoot, name));
  assert.equal((await build({ compilerProcesses: () => [] })).status, 'ready');
  assert.equal(existsSync(remnant), false);
  for (const bank of [group, world]) assert.ok(existsSync(join(bank, 'module-cache')), bank);
});

for (const [name, compilerProcesses] of [
  ['orphan compiler', () => ['/Xcode/usr/bin/swift-frontend']],
  ['unknown inventory', () => { throw Error('unavailable'); }],
]) test(name + ' protects stale staging without blocking compilation', { skip }, async t => {
  const { entry, build } = fixture(t), bank = entry('build-orphan', { pid: 2147483647 });
  assert.equal((await build({ compilerProcesses })).status, 'ready');
  assert.ok(existsSync(bank));
});

test('first and later compiles leave old, mixed and mismatched banks and modules intact', t => {
  const { cacheRoot, entry } = fixture(t);
  const legacy = entry('build-old001', { legacy: true, pid: 2147483647 });
  const oldBuild = entry('c'.repeat(64), { legacy: true });
  const mixed = entry('build-mixed1'), mixedBuild = entry('d'.repeat(64));
  const foreign = entry('build-mixed2'), added = entry('b'.repeat(64));
  writeFileSync(join(foreign, 'pdf-host'), 'other producer');
  writeFileSync(join(added, 'module-cache', 'Other-ABC123.swiftmodule'), 'unregistered');
  const unreadable = entry('build-noread'), mismatch = entry('e'.repeat(64)), unmarked = entry('f'.repeat(64), { legacy: true });
  writeFileSync(join(mixed, 'keep'), 'mine');
  const nested = join(mixedBuild, 'module-cache', 'ABC123');
  mkdirSync(nested);
  writeFileSync(join(nested, 'keep'), 'mine');
  chmodSync(join(unreadable, marker), 0);
  writeFileSync(join(mismatch, 'module-cache', marker), readFileSync(join(mixed, 'module-cache', marker)));
  writeFileSync(join(unmarked, marker), readFileSync(join(mismatch, marker)), { mode: 0o600 });
  const kept = [legacy, oldBuild, mixed, mixedBuild, unreadable, mismatch, unmarked, foreign, added];
  for (const bank of kept) for (const path of [bank, join(bank, 'module-cache')]) utimesSync(path, old, old);
  for (const n of [1, 2]) {
    const stale = entry('build-stale' + n), version = entry(String(n).repeat(64));
    sweepCompilerCaches(cacheRoot, join(cacheRoot, 'build.lock'), '', () => []);
    assert.ok(!existsSync(stale) && !existsSync(join(version, 'module-cache')));
    for (const bank of kept) {
      assert.equal(readFileSync(join(bank, 'module-cache', 'Swift-ABC123.swiftmodule'), 'utf8'), 'leftovers');
      assert.ok(Math.abs(lstatSync(bank).mtimeMs - old.getTime()) < 1);
    }
    assert.equal(readFileSync(join(nested, 'keep'), 'utf8'), 'mine');
    assert.ok(!existsSync(join(legacy, marker)) && !existsSync(join(oldBuild, marker)));
  }
});
