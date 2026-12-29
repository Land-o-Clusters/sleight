import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { trackTemp, removeTemp } from '../scripts/temp-leftovers.mjs';
import { runOwned } from '../bench/preapproved-process.mjs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const window = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'Draft', url: 'file:///fixture/Draft.txt' };
const original = { pid: 53117, processStart: '2026-11-16T14:14:00.000Z' };
const successor = { pid: 53118, processStart: '2026-11-16T14:15:00.000Z' };
function fixture(t, factory = InputLease) {
  const directory = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gdg1-dead-')));
  const table = new Map([[original.pid, original], [successor.pid, successor]]), probes = [];
  let unknown = false, failure = false;
  const processInfo = pid => { probes.push(pid); if (failure) throw Error('process table unavailable'); return unknown ? undefined : table.get(pid) ?? null; };
  const a = new factory({ directory, holder: 'cancelled arm', now: () => 1000, ownerProcess: original, processInfo });
  const b = new factory({ directory, holder: 'next arm', now: () => 1000, ownerProcess: successor, processInfo });
  t.after(() => { try { a.close(); } finally { try { b.close(); } finally { removeTemp(directory); } } });
  return { directory, a, b, table, probes, unknown: () => { unknown = true; }, fail: () => { failure = true; } };
}
async function deadScenario(t, factory = InputLease) {
  const f = fixture(t, factory), old = f.a.acquireGrant(window);
  assert.deepEqual(JSON.parse(readFileSync(f.a.grant(old.key).path, 'utf8')).ownerProcess, original);
  f.table.delete(original.pid);
  assert.equal(f.b.inspect(old.key).active, false);
  assert.throws(() => f.a.renewGrant(old.key, old.token), /lost/);
  assert.throws(() => f.a.renew(), /lost/);
  let next;
  assert.doesNotThrow(() => { next = f.b.acquireGrant(window); });
  assert.notEqual(next.token, old.token);
  assert.throws(() => f.a.renewGrant(old.key, old.token), /lost/);
  assert.throws(() => f.a.releaseGrant(old.key, old.token), /lost/);
  f.a.release();
  assert.equal(f.b.inspect(next.key).holder, 'next arm');
}
test('gdg1 a cancelled dead holder is free immediately and its old token stays fenced', t => deadScenario(t));
for (const kind of ['alive', 'reused', 'unknown', 'failed-probe', 'legacy']) {
  test(`gdg1 ${kind} process evidence retains the lease until expiry`, t => {
    const f = fixture(t), grant = f.a.acquireGrant(window);
    if (kind === 'reused') f.table.set(original.pid, { ...original, processStart: successor.processStart });
    if (kind === 'unknown') f.unknown();
    if (kind === 'failed-probe') f.fail();
    if (kind === 'legacy') {
      const path = f.a.grant(grant.key).path, record = JSON.parse(readFileSync(path, 'utf8'));
      delete record.ownerProcess; writeFileSync(path, JSON.stringify(record)); f.table.delete(original.pid);
    }
    assert.throws(() => f.b.acquire(window), /held by cancelled arm/);
    assert.equal(f.b.inspect(grant.key).active, true);
  });
}
for (const scope of ['window', 'app', 'desktop']) test(`gdg1 dead ${scope} overlap is reclaimed under the coordinator`, t => {
  const f = fixture(t), grant = f.a.acquireGrant(window, scope);
  f.table.delete(original.pid);
  const next = f.b.acquireGrant(window);
  assert.equal(f.b.inspect(next.key).active, true);
  if (scope !== 'window') assert.equal(f.b.inspect(grant.key), null);
});
test('gdg1 unrelated leases do not query another holder process', t => {
  const f = fixture(t); f.a.acquire(window); f.probes.length = 0;
  f.b.acquire({ ...window, url: 'file:///fixture/Other.txt' });
  assert.equal(f.probes.includes(original.pid), false);
});
test('gdg1 malformed holder identity fails closed', t => {
  const f = fixture(t), grant = f.a.acquireGrant(window), path = f.a.grant(grant.key).path;
  const record = JSON.parse(readFileSync(path, 'utf8'));
  try {
    for (const ownerProcess of [{ pid: -1, processStart: original.processStart }, { pid: original.pid },
      { pid: original.pid, processStart: '' }, null, 'invalid']) {
      writeFileSync(path, JSON.stringify({ ...record, ownerProcess }));
      assert.throws(() => f.b.acquire(window), /invalid/);
    }
  } finally { writeFileSync(path, JSON.stringify(record)); }
});
test('gdg1 an ownerless reservation remains held after its coordinator is disposed', t => {
  const directory = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gdg1-broker-')));
  const ownerless = new InputLease({ directory, now: () => 1000, holder: 'external runtime', ownerProcess: null });
  const grant = ownerless.acquireGrant(window);
  ownerless.disposeCoordinator();
  const record = JSON.parse(readFileSync(join(directory, grant.key + '.json'), 'utf8'));
  assert.equal(record.ownerProcess, undefined);
  const contender = new InputLease({ directory, now: () => 1000, ownerProcess: successor, processInfo: () => null });
  t.after(() => { try { contender.close(); } finally { removeTemp(directory); } });
  assert.throws(() => contender.acquire(window), /held by external runtime/);
});

test('gdg1 harness cancellation waits for collection before the next arm reclaims its lease', async t => {
  const f = fixture(t); f.a.acquire(window);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const child = Object.assign(new EventEmitter(), { pid: original.pid, stdout: new PassThrough(), stderr: new PassThrough() });
  const signals = [], controller = new AbortController();
  t.mock.method(childProcess, 'spawn', () => child); syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(pid, -original.pid);
    if (!f.table.has(original.pid)) throw Object.assign(Error('collected'), { code: 'ESRCH' });
    if (signal === 0) return true;
    signals.push(signal);
    if (signal === 'SIGKILL') {
      f.table.delete(original.pid); child.emit('exit', null, signal); child.emit('close', null, signal);
    }
    return true;
  });
  let returned = false;
  const pending = runOwned('offline-arm', [], { signal: controller.signal, graceMs: 100 }).then(value => { returned = true; return value; });
  controller.abort();
  assert.equal(returned, false);
  assert.throws(() => f.b.acquire(window), /held by cancelled arm/);
  t.mock.timers.tick(100);
  const result = await pending;
  assert.equal(result.cancelled, true); assert.equal(result.groupClean, true);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.doesNotThrow(() => f.b.acquire(window));
});

test('gdg1 dead-holder mutants fail the same behavioral checks', async t => {
  const url = new URL('../plugins/sleight/lib/input-lease.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,
    (_, quote, path) => `from ${quote}${new URL(path, url).href}${quote}`);
  for (const [name, from, to, check] of [
    ['never-reclaim', 'this.ownerGone(other)', 'false', (t, factory) => deadScenario(t, factory)],
    ['live-or-reused', 'this.processInfo(record.ownerProcess.pid) === null', 'true', (t, factory) => {
      const f = fixture(t, factory); f.a.acquire(window); f.table.set(original.pid, { ...original, processStart: successor.processStart });
      assert.throws(() => f.b.acquire(window), /held/);
    }],
    ['unknown-is-dead', 'this.processInfo(record.ownerProcess.pid) === null', 'this.processInfo(record.ownerProcess.pid) == null', (t, factory) => {
      const f = fixture(t, factory); f.a.acquire(window); f.unknown(); assert.throws(() => f.b.acquire(window), /held/);
    }],
    ['lose-process-receipt', '...this.ownerProcess ? { ownerProcess: this.ownerProcess } : {}', '', (t, factory) => deadScenario(t, factory)],
    ['renew-dead-holder', 'this.remaining(record) <= 0 || this.ownerGone(record)', 'this.remaining(record) <= 0', (t, factory) => deadScenario(t, factory)],
  ]) await t.test(name, async t => {
    assert.ok(source.includes(from), name);
    const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replaceAll(from, to)).toString('base64'));
    await assert.rejects(async () => check(t, mutant.InputLease), { name: 'AssertionError' });
  });
});
