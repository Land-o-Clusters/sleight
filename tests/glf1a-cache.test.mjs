import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { marker } from '../plugins/sleight/lib/cache-entry.mjs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { glf1aDriver } from './helpers/glf1a-cache.mjs';

function fixture(t) {
  const root = realpathSync(registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glf1a-test-')))));
  const cache = join(root, 'glf1c');
  function use(source, compile = (_, binary) => writeFileSync(binary, source)) {
    const run = trackTemp(mkdtempSync(join(root, 'run-')));
    const result = glf1aDriver(cache, run, source, compile);
    t.after(() => result.release?.());
    return { ...result, run, path: dirname(result.binary) };
  }
  return { root, cache, use };
}
const age = path => {
  const old = new Date(Date.now() - 25 * 3600000);
  utimesSync(path, old, old);
};

test('legacy hits, missing drivers, mixed directories and bad records are never adopted or evicted', t => {
  const { cache, use } = fixture(t);
  mkdirSync(cache, { mode: 0o700 });
  const legacy = source => {
    const path = join(cache, 'glf1a-' + createHash('sha256').update(source).digest('hex').slice(0, 16));
    mkdirSync(path, { mode: 0o700 });
    return path;
  };
  const old = legacy('old'), empty = legacy('empty');
  writeFileSync(join(old, 'driver'), 'old binary');
  age(old); age(empty);
  const oldTime = lstatSync(old).mtimeMs;
  const hit = use('old', () => assert.fail('legacy hit recompiled'));
  assert.equal(hit.path, old); hit.release();
  const miss = use('empty');
  assert.equal(miss.path, miss.run); miss.release();
  const mixed = use('mixed'), mismatch = use('mismatch'), unreadable = use('unreadable');
  writeFileSync(join(mixed.path, 'mine'), 'keep');
  writeFileSync(join(mismatch.path, marker), readFileSync(join(mixed.path, marker)));
  chmodSync(join(unreadable.path, marker), 0);
  for (const entry of [mixed, mismatch, unreadable]) { entry.release(); age(entry.path); }
  for (const n of [1, 2]) {
    const stale = use('stale' + n); stale.release(); age(stale.path);
    use('fresh' + n);
    assert.ok(!existsSync(stale.path));
    assert.equal(lstatSync(old).mtimeMs, oldTime);
    assert.equal(readFileSync(join(old, 'driver'), 'utf8'), 'old binary');
    assert.ok(!existsSync(join(empty, 'driver')));
    for (const path of [old, empty]) assert.ok(!existsSync(join(path, marker)));
    for (const entry of [mixed, mismatch, unreadable]) assert.ok(existsSync(entry.binary));
    assert.equal(readFileSync(join(mixed.path, 'mine'), 'utf8'), 'keep');
  }
});

test('the next glf1a cache hit evicts stale sources and reuses its own old hash', t => {
  const { use } = fixture(t);
  const current = use('current'), stale = use('stale'), fresh = use('fresh'), active = use('active');
  for (const entry of [current, stale, fresh]) entry.release();
  for (const entry of [current, stale, active]) age(entry.path);
  const hit = use('current', () => assert.fail('cache hit compiled again'));
  assert.equal(hit.binary, current.binary);
  assert.equal(existsSync(stale.path), false);
  for (const entry of [fresh, active, current]) assert.ok(existsSync(entry.binary));
  active.release();
  use('another');
  assert.equal(existsSync(active.path), false);
});

test('a second run during compile cannot evict or write into the first run', t => {
  const { use } = fixture(t);
  const first = use('one', (path, binary) => {
    age(path);
    use('two');
    assert.ok(existsSync(path));
    const concurrent = use('one');
    assert.equal(concurrent.path, concurrent.run);
    assert.equal(existsSync(binary), false);
    writeFileSync(binary, 'first');
  });
  assert.ok(existsSync(first.binary));
});

test('a live claim outlasts the age limit, a dead claim does not', t => {
  const { cache, use } = fixture(t);
  const live = use('live'), dead = use('dead');
  for (const [entry, pid] of [[live, process.ppid], [dead, 2147483647]]) {
    entry.release();
    const claim = mkdtempSync(join(cache, '.' + basename(entry.path) + '-' + pid + '-'));
    age(claim);
    age(entry.path);
  }
  use('next');
  assert.ok(existsSync(live.binary));
  assert.equal(existsSync(dead.path), false);
});

test('glf1a leaves linked and unrelated entries and a live legacy fixture alone', t => {
  const { root, cache, use } = fixture(t);
  const legacy = use('legacy');
  legacy.release();
  writeFileSync(join(legacy.path, 'fixture-' + process.pid + '-abc.json'), '{}');
  age(legacy.path);
  const outside = join(root, 'outside'), other = join(cache, 'glf1a-not-a-hash');
  for (const path of [outside, other]) { mkdirSync(path); age(path); }
  const link = join(cache, 'glf1a-' + 'f'.repeat(16));
  symlinkSync(outside, link);
  use('new');
  assert.ok(lstatSync(link).isSymbolicLink());
  for (const path of [outside, other, legacy.binary]) assert.ok(existsSync(path));
  const alias = join(root, 'linked-cache');
  symlinkSync(cache, alias);
  assert.throws(() => glf1aDriver(alias, root, 'new', () => {}), /Unsafe/);
});
