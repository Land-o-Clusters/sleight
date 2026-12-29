import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { trackTemp, removeTemp } from '../scripts/temp-leftovers.mjs';

const window = { appId: 'com.apple.TextEdit', title: 'Draft', url: 'file:///fixture/Draft.txt' };
const owner = { pid: 53117, processStart: '2026-11-16T14:14:00.000Z' };
function fixture(t, factory = InputLease, ownerProcess = owner) {
  const directory = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gdg1b-probe-')));
  const a = new factory({ directory, holder: 'holder', now: () => 1000, ownerProcess });
  const b = new factory({ directory, holder: 'contender', now: () => 1000,
    ownerProcess: { pid: process.pid, processStart: 'contender' } });
  t.after(() => { try { a.close(); } finally { try { b.close(); } finally { removeTemp(directory); } } });
  return { a, b };
}
function noStartProbe(t, factory = InputLease) {
  const f = fixture(t, factory), probes = [];
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(pid, owner.pid); assert.equal(signal, 0); return true;
  });
  t.mock.method(childProcess, 'execFileSync', (...args) => {
    probes.push(args.slice(0, 2)); return 'Mon Nov 16 14:14:00 2026';
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  f.a.acquire(window);
  assert.throws(() => f.b.acquire(window), /held by holder/);
  assert.deepEqual(probes, [], 'contending on a live holder must not start a synchronous child under the lock');
}
test('gdg1b contention checks liveness without a process-start subprocess', t => noStartProbe(t));

test('gdg1b the synchronous-start-probe mutant fails the contention check', async t => {
  const url = new URL('../plugins/sleight/lib/input-lease.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,
    (_, quote, path) => `from ${quote}${new URL(path, url).href}${quote}`);
  const from = 'aliveProcess(pid) ? { pid } : null';
  assert.ok(source.includes(from));
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replace(from,
    'aliveProcess(pid) ? { pid, processStart: processStartTime(pid) } : null')).toString('base64'));
  await assert.rejects(async () => noStartProbe(t, mutant.InputLease), { name: 'AssertionError' });
});
