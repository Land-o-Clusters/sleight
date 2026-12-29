import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { processStartTime } from '../plugins/sleight/lib/routine-lock.mjs';
import { trackTemp, removeTemp } from '../scripts/temp-leftovers.mjs';

const window = { appId: 'com.apple.TextEdit', title: 'Draft', url: 'file:///fixture/Draft.txt' };
function fixture(t, ownerProcess, factory = InputLease) {
  const directory = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gdg1b-default-')));
  // No processInfo injection: every assertion exercises the production default.
  const a = new factory({ directory, holder: 'holder', now: () => 1000, ownerProcess });
  const b = new factory({ directory, holder: 'contender', now: () => 1000,
    ownerProcess: { pid: process.pid, processStart: 'contender' } });
  t.after(() => { try { a.close(); } finally { try { b.close(); } finally { removeTemp(directory); } } });
  const old = a.acquireGrant(window);
  return { a, b, old };
}
function retained(f) {
  assert.throws(() => f.b.acquire(window), /held by holder/);
  assert.equal(f.b.inspect(f.old.key).active, true);
  assert.equal(f.a.renewGrant(f.old.key, f.old.token).active, true);
}

test('gdg1b default probe retains live and reused identities, and reclaims only an exited child', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, ['-e',
    'process.stdout.write("ready\\n"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0));'],
  { stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  t.after(async () => { child.stdin.end(); await closed; });
  await once(child.stdout, 'data');
  const start = processStartTime(child.pid);
  assert.equal(typeof start, 'string');
  const live = fixture(t, { pid: child.pid, processStart: start });
  retained(live);
  const reused = fixture(t, { pid: child.pid, processStart: 'different recorded start time' });
  retained(reused);
  child.stdin.end();
  const [code, signal] = await closed;
  assert.deepEqual([code, signal], [0, null]);
  assert.equal(live.b.inspect(live.old.key).active, false);
  const next = live.b.acquireGrant(window);
  assert.notEqual(next.token, live.old.token);
  assert.throws(() => live.a.renewGrant(live.old.key, live.old.token), /lost/);
  assert.throws(() => live.a.releaseGrant(live.old.key, live.old.token), /lost/);
});

function probeError(t, code, factory = InputLease) {
  const pid = 53117, probes = [];
  const f = fixture(t, { pid, processStart: 'recorded start' }, factory);
  t.mock.method(process, 'kill', (actual, signal) => {
    probes.push(actual); assert.equal(actual, pid); assert.equal(signal, 0);
    throw Object.assign(Error('probe unavailable'), code ? { code } : {});
  });
  retained(f);
  assert.ok(probes.length >= 3, 'acquire, inspect and renew use the real default probe');
}
for (const code of ['EPERM', 'EACCES', 'EIO', undefined]) {
  test(`gdg1b default probe retains ownership on ${code ?? 'an unclassified error'}`, t => probeError(t, code));
}
function selfProbe(t, factory = InputLease) {
  const f = fixture(t, { pid: process.pid, processStart: 'different recorded self start' }, factory), probes = [];
  t.mock.method(process, 'kill', (...args) => { probes.push(args); throw Error('self must not be probed'); });
  retained(f);
  assert.deepEqual(probes, [], 'executing in this process proves its own liveness');
}
test('gdg1b default probe recognizes its own pid without a syscall', t => selfProbe(t));

test('gdg1b default-probe mutants fail the retention checks', async t => {
  const url = new URL('../plugins/sleight/lib/input-lease.mjs', import.meta.url);
  const routineURL = new URL('../plugins/sleight/lib/routine-lock.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,
    (_, quote, path) => `from ${quote}${new URL(path, url).href}${quote}`);
  const routine = readFileSync(routineURL, 'utf8');
  for (const code of ['EPERM', 'EIO']) await t.test(`${code}-is-gone`, async t => {
    const from = "if (error.code === 'ESRCH') return false;";
    assert.ok(routine.includes(from));
    const changed = routine.replace(from, `if (['ESRCH', '${code}'].includes(error.code)) return false;`);
    const data = 'data:text/javascript;base64,' + Buffer.from(changed).toString('base64');
    const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replace(routineURL.href, data)).toString('base64'));
    await assert.rejects(async () => probeError(t, code, mutant.InputLease), { name: 'AssertionError' });
  });
  await t.test('self-probe', async t => {
    const from = 'pid === process.pid || aliveProcess(pid)';
    assert.ok(source.includes(from));
    const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replace(from, 'aliveProcess(pid)')).toString('base64'));
    await assert.rejects(async () => selfProbe(t, mutant.InputLease), { name: 'AssertionError' });
  });
});
