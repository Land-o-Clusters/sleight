import { existsSync, lstatSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { InputLease } from '../../../plugins/sleight/lib/input-lease.mjs';
import { inspectLiveLock } from '../../live-lock.mjs';
import { alive } from '../../live-jobs/spool.mjs';

// Called only after the child successfully acquired this directory itself.
export function receiptLock(path, release) {
  const file = join(path, 'glh1-owner.json');
  writeFileSync(file, JSON.stringify({ pid: process.pid, expires: Date.now() + 20 * 60000 }) + '\n', { flag: 'wx', mode: 0o600 });
  return async () => { unlinkSync(file); return release(); };
}
export async function settleLiveLock(path, record, { signal, living = alive, now = Date.now, wait = sleep } = {}) {
  while (existsSync(path)) {
    signal?.throwIfAborted();
    const current = inspectLiveLock(path);
    if (current.record) { record(current.record); return; }
    if (!current.occupied) return;
    if (current.owner) {
      const expires = Date.parse(current.owner.startedAt) + 20 * 60000;
      if (now() >= expires) throw Error('LIVE_LOCK_HOLDER_ALIVE_AT_TTL');
      await wait(Math.min(250, expires - now()), undefined, { signal });
      continue;
    }
    // Historical A/B checkouts wrote this receipt and cannot prove a recycled PID is stale.
    const before = lstatSync(path), file = join(path, 'glh1-owner.json');
    if (!before.isDirectory() || before.isSymbolicLink() || !existsSync(file)) throw Error('LIVE_LOCK_OWNER_UNVERIFIED');
    const text = readFileSync(file, 'utf8'), owner = JSON.parse(text);
    if (!Number.isInteger(owner.pid) || owner.pid <= 0 || !Number.isFinite(owner.expires)) throw Error('LIVE_LOCK_OWNER_UNVERIFIED');
    if (!living(owner.pid)) {
      if (readdirSync(path).some(name => name !== 'glh1-owner.json')) throw Error('LIVE_LOCK_CONTENTS_UNVERIFIED');
      record({ type: 'dead-live-lock', pid: owner.pid, at: new Date().toISOString() });
      const after = lstatSync(path);
      if (before.ino !== after.ino || before.dev !== after.dev || readFileSync(file, 'utf8') !== text) throw Error('LIVE_LOCK_IDENTITY_CHANGED');
      unlinkSync(file); rmdirSync(path); return;
    }
    if (now() >= owner.expires) throw Error('LIVE_LOCK_HOLDER_ALIVE_AT_TTL');
    await wait(Math.min(250, owner.expires - now()), undefined, { signal });
  }
}
export async function settleLeases(directory, record, { signal, living = alive, now = Date.now, wait = sleep } = {}) {
  if (!existsSync(directory)) return;
  const leases = new InputLease({ directory, ownerProcess: null, now,
    processInfo: pid => living(pid) ? { pid } : null });
  try {
    for (const name of readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
      const key = name.slice(0, -5);
      for (;;) {
        signal?.throwIfAborted();
        const delay = leases.transact(key, (path, owner) => {
          if (!owner || owner.expires <= now()) return 0;
          if (leases.ownerGone(owner)) {
            record({ type: 'dead-input-lease', key, pid: owner.ownerProcess.pid, at: new Date().toISOString() });
            unlinkSync(path); return 0;
          }
          return Math.min(250, owner.expires - now());
        });
        if (!delay) break;
        await wait(delay, undefined, { signal });
      }
    }
  } finally { leases.close(); }
}
