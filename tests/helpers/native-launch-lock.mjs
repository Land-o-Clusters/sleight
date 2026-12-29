import fs from 'node:fs';
import { join } from 'node:path';

const { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync } = fs;
const cooldownNs = 100_000_000n;
// The lock covers a helper's AppKit startup, the WindowServer connection burst it exists to space out (gws2). A long-lived
// helper releases it after this window, and a second launch from the owning process releases it at once, so tests that keep
// one host alive while starting another neither deadlock nor wait out waitLimitNs (gint24w check, 2026-11-21: 7 such waits).
const startupWindowMs = 1000;
const active = new Map();
const waitLimitNs = 900_000_000_000n;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const now = () => process.hrtime.bigint();
const sleep = ms => Atomics.wait(sleeper, 0, 0, ms);

function entries(path) {
  try { return readdirSync(path); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function removeEmpty(path) {
  try { rmdirSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(Number(pid), 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

export function createLaunchLock(path, observe = () => {}) {
  function waitForOwner() {
    const [name] = entries(path);
    if (!name) return;
    const owner = join(path, name);
    const markers = entries(owner);
    const child = markers.find(marker => marker.startsWith('child-'));
    let ended = markers.find(marker => marker.startsWith('ended-'));
    if (!ended) {
      if (active.has(owner)) {
        active.get(owner)();
        return;
      }
      if (alive(name.split('-')[0]) || alive(child?.slice('child-'.length))) {
        sleep(20);
        return;
      }
      // Recovery starts its own cooldown after both recorded PIDs have gone.
      ended = markers.find(marker => marker.startsWith('stale-'));
      if (!ended) {
        try { mkdirSync(join(owner, 'stale-' + now())); }
        catch (error) {
          // APFS can return EINVAL when another waiter removes this owner during mkdir.
          if (error.code !== 'ENOENT' && error.code !== 'EEXIST' &&
              !(error.code === 'EINVAL' && !existsSync(owner))) throw error;
        }
        return;
      }
    }
    const remaining = cooldownNs - (now() - BigInt(ended.split('-')[1]));
    if (remaining > 0n) {
      sleep(Number(remaining) / 1e6);
      return;
    }
    // The lease name is unique. A contender can never remove the next owner's markers.
    for (const marker of entries(owner)) removeEmpty(join(owner, marker));
    try { removeEmpty(owner); }
    catch (error) { if (error.code !== 'ENOTEMPTY') throw error; }
  }

  function acquire() {
    const began = now();
    // Publish a populated mkdir lock atomically. A process dying during setup cannot leave an ownerless lock.
    const staging = mkdtempSync(path + '.');
    const name = process.pid + '-' + staging.slice(path.length + 1);
    mkdirSync(join(staging, name));
    try {
      for (;;) {
        try { renameSync(staging, path); break; }
        catch (error) {
          if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
        }
        if (now() - began >= waitLimitNs) throw Error('Timed out waiting for AppKit test launch lock ' + path);
        waitForOwner();
      }
    } catch (error) {
      removeEmpty(join(staging, name));
      removeEmpty(staging);
      throw error;
    }
    const owner = join(path, name);
    const started = now();
    let done = false;
    const lease = {
      started(pid) {
        mkdirSync(join(owner, 'child-' + pid));
        active.set(owner, lease.finish);
      },
      finish() {
        if (done) return;
        done = true;
        const ended = now();
        mkdirSync(join(owner, 'ended-' + ended));
        active.delete(owner);
        observe({ started, ended, waitNs: started - began });
      },
    };
    return lease;
  }

  return {
    runSync(launch) {
      const lease = acquire();
      try { return launch(); } finally { lease.finish(); }
    },
    runAsync(launch) {
      const lease = acquire();
      try {
        const child = launch();
        if (child.pid) {
          lease.started(child.pid);
          child.prependOnceListener('exit', lease.finish);
          setTimeout(lease.finish, startupWindowMs).unref();
        } else lease.finish();
        return child;
      } catch (error) {
        lease.finish();
        throw error;
      }
    },
  };
}
