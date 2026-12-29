import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { aliveProcess, processStartTime } from '../plugins/sleight/lib/routine-lock.mjs';

const defaultPath = '/tmp/sleight-live.lock';
const ownerFile = 'owner.json';
const script = fileURLToPath(import.meta.url);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const sameDirectory = (a, b) => b?.isDirectory() && a.dev === b.dev && a.ino === b.ino;
const fault = (code, message) => Object.assign(Error(message), { code });
const changed = () => fault('LIVE_LOCK_IDENTITY_CHANGED', 'Live lock ownership changed; refusing to modify it.');
const recordToStderr = row => console.error(JSON.stringify(row));
const openLocks = new Set();
function preserveOpenLocks() {
  for (const preserve of openLocks) preserve();
}
export const liveLockCommand = (...args) => args.map(quote).join(' ');

function canonical(path) {
  path = resolve(path);
  return join(fs.realpathSync(dirname(path)), basename(path));
}

// All record changes and reclaims are serialized, including across worktrees.
// Keep the coordinator inode so an old and a new process always use the same gate.
function transaction(path, operation) {
  const dir = path + '.state';
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) throw changed();
  const db = new DatabaseSync(join(dir, 'admission.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=500; BEGIN IMMEDIATE');
    return operation();
  } finally { db.close(); }
}

function processIdentity() {
  const processStart = processStartTime(process.pid);
  if (!processStart) throw fault('LIVE_LOCK_OWNER_UNVERIFIED', 'Cannot read the live lock owner process start time.');
  return { pid: process.pid, processStart };
}

function alive(owner) {
  if (!aliveProcess(owner.pid)) return false;
  const current = processStartTime(owner.pid);
  // A failed lookup cannot make a process that still exists look dead.
  return current ? current === owner.processStart : aliveProcess(owner.pid);
}

const holderAlive = owner => alive(owner) || (owner.delegate && alive(owner.delegate));

function validProcess(owner) {
  return Number.isSafeInteger(owner?.pid) && owner.pid > 0 &&
    typeof owner.processStart === 'string' && Number.isFinite(Date.parse(owner.processStart));
}

function currentLock(path) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  const lock = { stat };
  if (stat.isDirectory() && stat.uid === process.getuid()) {
    const file = join(path, ownerFile);
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info?.isFile() && info.uid === process.getuid() && !(info.mode & 0o077) && info.size <= 16384) {
      try {
        const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (validProcess(owner) && typeof owner.id === 'string' && typeof owner.command === 'string' &&
            typeof owner.startedAt === 'string' && Number.isFinite(Date.parse(owner.startedAt)) &&
            (!owner.delegate || validProcess(owner.delegate)) &&
            ((owner.keptReason === undefined && owner.clearCommand === undefined) ||
              (typeof owner.keptReason === 'string' && owner.keptReason && typeof owner.clearCommand === 'string' && owner.clearCommand))) {
          lock.owner = owner;
        }
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
  }
  return lock;
}

function stageOwner(path, owner) {
  // Stage outside the lock so a killed writer cannot strand an extra entry in it.
  const staging = join(path + '.state', 'next-owner.json');
  fs.writeFileSync(staging, JSON.stringify(owner) + '\n', { mode: 0o600 });
  return staging;
}

function saveOwner(path, owner) {
  fs.renameSync(stageOwner(path, owner), join(path, ownerFile));
}

function hasExpectedEntries(path, owner) {
  const names = fs.readdirSync(path);
  return owner ? names.length === 1 && names[0] === ownerFile : names.length === 0;
}

// Fixtures can bind their cleanup receipt to the current process and lock inode.
export function ownedLiveLockIdentity(path) {
  const lock = currentLock(path);
  if (!lock?.owner || lock.owner.pid !== process.pid || lock.owner.keptReason ||
      !alive(lock.owner) || !hasExpectedEntries(path, lock.owner)) throw changed();
  const { dev, ino, uid, mode, birthtimeMs } = lock.stat;
  return { dev, ino, uid, mode, birthtimeMs, ownerId: lock.owner.id };
}

export function verifyRetainedLiveLock(path, identity) {
  const lock = currentLock(path);
  if (!lock || !sameDirectory(identity, lock.stat) || !hasExpectedEntries(path, lock.owner) ||
      (lock.owner && (!lock.owner.keptReason || holderAlive(lock.owner)))) throw changed();
}

function removeLock(path, lock) {
  if (!sameDirectory(lock.stat, fs.lstatSync(path, { throwIfNoEntry: false }))) throw changed();
  if (!hasExpectedEntries(path, lock.owner)) {
    throw fault('LIVE_LOCK_CONTENTS_UNVERIFIED', 'Live lock has unexpected contents; refusing to remove it.');
  }
  // Move the directory as a unit. Its record leaves with it, even if cleanup is interrupted.
  const retired = join(path + '.state', 'retired');
  fs.rmSync(retired, { recursive: true, force: true });
  fs.renameSync(path, retired);
  fs.rmSync(retired, { recursive: true, force: true });
}

function held(owner, path) {
  if (owner?.keptReason) throw fault('LIVE_LOCK_KEPT',
    `Live lock at ${path} kept: ${owner.keptReason}. After confirming cleanup, clear it with ${owner.clearCommand}`);
  return fault('LIVE_LOCK_HELD', `Another live run holds ${path}. Wait for it to finish.`);
}

function reclaim(path, lock) {
  const { owner } = lock;
  if (owner?.keptReason) throw held(owner, path);
  if (!owner || holderAlive(owner)) return;
  removeLock(path, lock);
  return { type: 'dead-live-lock', pid: owner.pid, processStart: owner.processStart, command: owner.command,
    startedAt: owner.startedAt, at: new Date().toISOString() };
}

// Preflight for callers that need the lock to be free before starting a child.
export function inspectLiveLock(path = defaultPath) {
  path = canonical(path);
  return transaction(path, () => {
    const lock = currentLock(path);
    if (!lock) return {};
    const record = reclaim(path, lock);
    return record ? { record } : { owner: lock.owner, occupied: true };
  });
}

function keepLock(path, owner, reason, recoveryCommand) {
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000 ||
      (recoveryCommand !== undefined && (typeof recoveryCommand !== 'string' || !recoveryCommand.trim() || recoveryCommand.length > 4000))) {
    throw Error('Live lock retention requires a reason and an optional recovery command.');
  }
  const clearCommand = recoveryCommand ??
    liveLockCommand(process.execPath, script, 'clear', path, owner.id);
  saveOwner(path, { ...owner, keptReason: reason, clearCommand });
  return clearCommand;
}

// Recovery workflows with an independent inode receipt can also clear a legacy,
// empty directory. The CLI below requires the exact kept owner record instead.
export function clearLiveLock(path, { identity, id } = {}) {
  path = canonical(path);
  return transaction(path, () => {
    const lock = currentLock(path);
    if (!lock || !(identity ? sameDirectory(identity, lock.stat) : id && lock.owner?.id === id && lock.owner.keptReason)) throw changed();
    if (lock.owner && (!lock.owner.keptReason || holderAlive(lock.owner))) throw held(lock.owner, path);
    removeLock(path, lock);
  });
}

function handle(path, initial, identity, delegated) {
  let finished = false;
  const modify = operation => transaction(path, () => {
    const lock = currentLock(path);
    if (!lock) throw fault('LIVE_LOCK_REMOVED', `${path} was removed by another process during this run, so other live runs weren't kept out.`);
    if (!sameDirectory(initial.stat, lock.stat) || lock.owner?.id !== initial.owner.id ||
        (delegated && (lock.owner.delegate?.pid !== identity.pid || lock.owner.delegate.processStart !== identity.processStart))) throw changed();
    return operation(lock);
  });
  const forget = () => {
    finished = true;
    openLocks.delete(retainAtExit);
    if (!openLocks.size) process.off('exit', preserveOpenLocks);
  };
  const retainAtExit = () => {
    // Older callers intentionally keep the lock by leaving it in place on exit.
    // Give these paths a record too. A crash without an exit handler is reaped.
    try { modify(({ owner }) => { if (!owner.keptReason) keepLock(path, owner, 'run exited without confirming lock release'); }); }
    catch (error) {
      if (!['LIVE_LOCK_REMOVED', 'LIVE_LOCK_IDENTITY_CHANGED', 'ENOENT'].includes(error.code)) console.error(error.message);
    }
  };
  if (!openLocks.size) process.once('exit', preserveOpenLocks);
  openLocks.add(retainAtExit);
  const release = async () => {
    if (finished) return;
    modify(lock => {
      if (lock.owner.keptReason) throw held(lock.owner, path);
      if (delegated) {
        const { delegate, ...owner } = lock.owner;
        saveOwner(path, owner);
      } else {
        // A parent calling release has confirmed cleanup, but a live child still owns its delegation.
        if (lock.owner.delegate && alive(lock.owner.delegate)) throw held(lock.owner, path);
        removeLock(path, lock);
      }
    });
    forget();
  };
  release.keep = async (reason, recoveryCommand) => {
    if (finished) throw changed();
    const command = modify(({ owner }) => owner.clearCommand ?? keepLock(path, owner, reason, recoveryCommand));
    forget();
    return command;
  };
  release.delegation = () => {
    if (finished || delegated) throw changed();
    return modify(({ owner: { delegate, ...owner } }) => {
      if (owner.keptReason || (delegate && alive(delegate))) throw held(owner, path);
      const token = randomUUID();
      saveOwner(path, { ...owner, token });
      return token;
    });
  };
  return release;
}

export async function acquireLiveLock(path = defaultPath, { wait = false, signal, interval = 15000, record = recordToStderr, delegate } = {}) {
  signal?.throwIfAborted();
  path = canonical(path);
  const identity = processIdentity();
  for (;;) {
    signal?.throwIfAborted();
    const result = transaction(path, () => {
      const before = currentLock(path);
      if (delegate !== undefined) {
        const owner = before?.owner;
        if (!owner || owner.token !== delegate || owner.pid === identity.pid || owner.keptReason || owner.delegate || !alive(owner)) {
          throw fault('LIVE_LOCK_DELEGATION_INVALID', 'Delegated live lock is missing, changed, retained or already in use.');
        }
        delete owner.token;
        owner.delegate = identity;
        saveOwner(path, owner);
        return { lock: before };
      }
      const event = before && reclaim(path, before);
      if (before && !event) return { before };
      const owner = { ...identity, id: randomUUID(), command: liveLockCommand(...process.argv.slice(0, 2)),
        startedAt: new Date().toISOString() };
      const staged = stageOwner(path, owner);
      try { fs.mkdirSync(path, { mode: 0o700 }); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        return { before: currentLock(path), event };
      }
      try { fs.renameSync(staged, join(path, ownerFile)); }
      catch (error) { fs.rmdirSync(path); throw error; }
      return { lock: { stat: fs.lstatSync(path), owner }, event };
    });
    if (result.lock) {
      const release = handle(path, result.lock, identity, delegate !== undefined);
      if (result.event) {
        try { record(result.event); }
        catch (error) { await release(); throw error; }
      }
      return release;
    }
    if (result.event) record(result.event);
    if (!wait) throw held(result.before?.owner, path);
    await sleep(interval, undefined, { signal });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [action, path, id, ...rest] = process.argv.slice(2);
  try {
    if (action !== 'clear' || !path || !id || rest.length) throw Error('Use live-lock.mjs clear PATH OWNER_ID after confirming cleanup.');
    clearLiveLock(path, { id });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
