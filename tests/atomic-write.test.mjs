import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { InputLease, leaseKey } from '../plugins/sleight/lib/input-lease.mjs';
import { RoutineStore } from '../plugins/sleight/lib/routines.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';

const window = { appId: 'com.example.AtomicWrite', title: 'Example' };

function fixture(t) {
  const directory = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'sleight-atomic-write-'));
  const lease = new InputLease({ directory, holder: 'atomic write test', now: () => 1000 });
  t.after(() => {
    try { lease.disposeCoordinator(); }
    finally { removeTemp(directory); }
  });
  const path = join(directory, `${leaseKey(window)}.json`);
  return { directory, lease, path, temporary: `${path}.${process.pid}.tmp` };
}

test('1,000 lease writes to one target publish from exactly one temporary path', t => {
  const { lease, path, temporary } = fixture(t);
  const sources = new Set();
  let writes = 0;
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === path) { sources.add(from); writes++; }
    return rename(from, to);
  };
  syncBuiltinESMExports();
  try {
    lease.acquire(window);
    for (let n = 1; n < 1000; n++) lease.renew();
  } finally {
    fs.renameSync = rename;
    syncBuiltinESMExports();
  }
  assert.equal(writes, 1000);
  assert.equal(sources.size, 1);
  assert.ok(sources.has(temporary));
  assert.equal(fs.statSync(path).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(temporary), false);
});

test('a reused PID can publish a lease after a crash left an owned regular temp file', t => {
  const { lease, path, temporary } = fixture(t);
  fs.writeFileSync(temporary, 'incomplete old write', { mode: 0o600 });
  lease.acquire(window);
  assert.equal(JSON.parse(fs.readFileSync(path)).holder, 'atomic write test');
  assert.equal(fs.existsSync(temporary), false);
});

test('a lease refuses a symlink at the fixed temp path without removing it or touching its referent', t => {
  const { directory, lease, path, temporary } = fixture(t);
  const referent = join(directory, 'keep');
  fs.writeFileSync(referent, 'keep this');
  fs.symlinkSync(referent, temporary);
  assert.throws(() => lease.acquire(window), { code: 'ATOMIC_WRITE_TEMP_UNSAFE' });
  assert.equal(fs.readlinkSync(temporary), referent);
  assert.equal(fs.readFileSync(referent, 'utf8'), 'keep this');
  assert.equal(fs.existsSync(path), false);
});

test('a failed rename cleans only the temp created by the lease writer', t => {
  const { lease, path, temporary } = fixture(t);
  fs.mkdirSync(path);
  assert.throws(() => lease.store(path, {}), { syscall: 'rename' });
  assert.ok(fs.statSync(path).isDirectory());
  assert.equal(fs.existsSync(temporary), false);
});

test('the standalone installed launcher recovers its notice temp and writes the notice', async t => {
  const { directory: home } = fixture(t);
  const store = new RoutineStore({ home, launchctl: async () => {} });
  const script = { sleightReplay: 1, steps: [{ tool: 'js', args: { code: 'let app = await cua.getApp("com.apple.calculator");' }, positions: [] }] };
  const plan = store.plan(script, '1m');
  await store.install(plan, script, {});
  const { queueWatchNotice, claimWatchNotice } = await import(pathToFileURL(plan.launcherPath));
  const pending = join(plan.directory, 'notice-pending.json');
  const temporary = `${pending}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, 'stale');
  queueWatchNotice(plan.directory, 'WATCH_NOT_FOUND');
  assert.deepEqual(JSON.parse(fs.readFileSync(pending)), { error: 'WATCH_NOT_FOUND' });
  assert.equal(fs.existsSync(temporary), false);
  assert.equal(claimWatchNotice(plan.directory, 1000), true);
  assert.equal(claimWatchNotice(plan.directory, 1001), false);
});

test('no random names in JavaScript atomic replacement writers', () => {
  const root = new URL('../plugins/sleight/lib/', import.meta.url);
  const offenders = [];
  for (const file of fs.readdirSync(root, { recursive: true }).filter(name => name.endsWith('.mjs'))) {
    const lines = fs.readFileSync(new URL(file.replaceAll('\\', '/'), root), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (/\brandom(?:UUID|Bytes)\(/.test(line) && (/\.tmp\b/.test(line) || /\b(?:temp(?:orary)?|partial)\s*=/.test(line))) {
        offenders.push(`${file}:${index + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});
