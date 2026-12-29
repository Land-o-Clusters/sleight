import { platformPaths, platformJoin } from './platform/paths.mjs';
// Authority comes only from the OS user's private file, never project settings or HOME.
import * as fs from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { terminalSelector } from './app-policy.mjs';
import { idsCalled, onlyAName, takenAsId } from './remote-approvals.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { observeSettingsFile, readSettingsBytes, trustedSettingsContent, SETTINGS_BUILD_POLICY } from './sealed-settings.mjs';

const RISK = new Map([['low', 0], ['medium', 1], ['high', 2]]);
const error = message => new Error(`Preapproved apps: ${message}`);
const fields = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).every(key => keys.includes(key));

// A capability, never an app identifier. App grants cannot create or consume it.
export const NOTIFICATIONS = 'sleight:notifications';
export class PreapprovedApps {
  #apps = new Map();
  #launchTeams = new Map();
  #folded = new Map();
  duplicates = false;
  /** config: the rows as they are in the file, for showing and editing. */
  constructor(config) {
    this.config = config;
    if (!fields(config, ['version', 'apps']) || config.version !== 1 || !Array.isArray(config.apps)) {
      throw error('expected version 1 and an apps array');
    }
    for (const entry of config.apps) {
      // `added` and `source` record an "Always allow" click (owner, 2026-10-10); hand-written entries omit them.
      if (!fields(entry, ['app', 'riskLevel', 'added', 'source', 'launchTeam']) || typeof entry.app !== 'string' || !entry.app.trim() ||
          (entry.launchTeam !== undefined && !validLaunchTeam(entry.launchTeam)) ||
          (entry.added !== undefined && !/^\d{4}-\d\d-\d\d$/.test(entry.added)) ||
          (entry.source !== undefined && entry.source !== 'always-allow') ||
          entry.app !== entry.app.trim() || /[\u0000-\u001f\u007f*]/.test(entry.app) ||
          !RISK.has(entry.riskLevel)) throw error('invalid app entry');
      if (this.#apps.has(entry.app)) {
        this.duplicates = true;
        if (this.#launchTeams.get(entry.app) !== entry.launchTeam) this.#launchTeams.delete(entry.app);
      } else if (entry.launchTeam !== undefined) this.#launchTeams.set(entry.app, entry.launchTeam);
      this.#apps.set(entry.app, Math.min(this.#apps.get(entry.app) ?? Infinity, RISK.get(entry.riskLevel)));
      this.#folded.set(entry.app.toLowerCase(), (this.#folded.get(entry.app.toLowerCase()) ?? 0) + 1);
    }
  }
  // GT1 E1 in memory: a list without duplicates, one entry for this id in any case, and no recorded team.
  unbound(app) {
    return app !== NOTIFICATIONS && typeof app === 'string' && !this.duplicates && this.#apps.has(app) && this.#folded.get(app.toLowerCase()) === 1 &&
      !this.#launchTeams.has(app);
  }
  get size() { return this.#apps.size; }
  // The user's own "Always allow" click, applied for the rest of this session as well.
  add(app, riskLevel, { launchTeam } = {}) {
    if (app === NOTIFICATIONS) return;
    if (RISK.has(riskLevel) && RISK.get(riskLevel) > (this.#apps.get(app) ?? -1)) this.#apps.set(app, RISK.get(riskLevel));
    if (RISK.has(riskLevel) && validLaunchTeam(launchTeam)) this.#launchTeams.set(app, launchTeam);
  }
  launchTeam(app) { return this.#launchTeams.get(app); }
  // The listed apps, as a copy: reading it changes nothing.
  list() { return [...this.#apps.keys()]; }
  allowsNotifications() { return this.#apps.get(NOTIFICATIONS) === RISK.get('high') && !this.launchTeam(NOTIFICATIONS); }
  // Terminals ask in every session (D189). An entry from an earlier version stays in the file and opens nothing.
  terminals() { return this.list().filter(app => terminalSelector(app)); }
  allows(app, riskLevel) {
    if (app === NOTIFICATIONS || terminalSelector(app)) return false;
    return this.#apps.has(app) && RISK.has(riskLevel) && RISK.get(riskLevel) <= this.#apps.get(app);
  }
}
const validLaunchTeam = team => typeof team === 'string' && /^(?:apple|[A-Z0-9]{10})$/.test(team);

// Duplicate IDs are valid only at their lowest ceiling. All other schema errors still reject the entire list.
export function cleanPreapproved(config, approved = new PreapprovedApps(config)) {
  const entries = new Map();
  for (const entry of config.apps) {
    const before = entries.get(entry.app);
    if (!before || RISK.get(entry.riskLevel) < RISK.get(before.riskLevel)) entries.set(entry.app, { ...entry });
  }
  return { version: 1, apps: [...entries.values()].map(entry => {
    if (!approved.launchTeam(entry.app)) delete entry.launchTeam;
    return entry;
  }) };
}

// Conditional result text, pinned separately in prompt-budget.test.mjs. Healthy sessions emit no text.
export const PREAPPROVED_PROBLEM_NOTICE = 'Preapproved apps ignored. Every app asks. Rename ~/Library/Application Support/sleight/preapproved.json and allow apps again.';
export const PREAPPROVED_DUPLICATE_NOTICE = 'Duplicate apps in ~/Library/Application Support/sleight/preapproved.json use the lowest risk. Always allow cleans the list; sleight-mcp allow remove <app> removes every copy.';
// GT1: once, in the result of the call whose first verified use recorded the team. Only the list's id and the measured team.
export const preapprovedSignerName = team => team === 'apple' ? 'Apple' : 'team ' + team;
const validEnrollApp = app => typeof app === 'string' && app.length > 0 && !/[^A-Za-z0-9.-]/.test(app);
export const preapprovedEnrollNotice = (app, team) => {
  if (!validEnrollApp(app)) throw error('invalid enrollment bundle id');
  return `sleight: Always allow for ${app} is now tied to its signer (${preapprovedSignerName(team)}).`;
};

// Only code supplies storage. No environment or HOME override can select approval authority.
export function sessionPreapproved(storage = { load: loadPreapproved, live: livePreapproved, add: addPreapproved }) {
  let initial, notice;
  try { initial = storage.load(); if (initial.duplicates) notice = PREAPPROVED_DUPLICATE_NOTICE; }
  catch { initial = new PreapprovedApps({ version: 1, apps: [] }); notice = PREAPPROVED_PROBLEM_NOTICE; }
  const preapproved = storage.live(initial);
  return { preapproved, appendNotice(message) {
    if (!notice || message?.method !== undefined || !Array.isArray(message?.result?.content)) return;
    message.result.content.push({ type: 'text', text: notice }); notice = undefined;
  } };
}

function validate(stat, uid) {
  if (stat.isSymbolicLink()) throw error('symlinks are refused');
  if (!stat.isFile()) throw error('expected a regular file');
  if (stat.nlink !== 1) throw error('hard links are refused');
  if (stat.uid !== uid) throw error('file owner must be the current user');
  if (stat.mode & 0o022) throw error('group- or world-writable files are refused');
  if (stat.size > 1024 * 1024) throw error('file exceeds 1 MiB');
}

// The optional filesystem boundary lets unit tests use private fixtures. Startup
// calls this with no arguments; there is no environment or settings path option.
export const preapprovedFile = (home = userInfo().homedir) => platformJoin()(platformPaths({ home }).settings, 'preapproved.json');
// LAWS D211: one more list of this kind for each T3 thread (thread-approvals.mjs). No command shows those as Always.
export const threadsFolder = home => join(preapprovedFile(home), '..', 'threads');
// A removal is known by the app's bundle ID, however its row was spelled, and by the row itself. Each has a mark that changes with
// every removal, and one more stands for all apps, also for a name that no app is found for. Open sessions and a yes that is
// still being saved compare the mark of their app.
const markIn = (folder, app) => join(folder, app === undefined ? 'revoked' : 'revoked-' + createHash('sha256').update(app.toLowerCase()).digest('hex'));
export const revokeMark = (home, app) => markIn(threadsFolder(home), app);
export const revokedAt = (folder, app) => [undefined, app].map(one => { try { return fs.readFileSync(markIn(folder, one), 'utf8'); } catch { return ''; } }).join();

// The list, checked. Every reader comes through here. Missing means empty; anything invalid throws.
const readList = (...args) => readApps(...args).config;
function readApps(io, file, uid, seen, verified = io === fs ? observeSettingsFile(file) : undefined) {
  if (verified?.enforcing) {
    return new PreapprovedApps(JSON.parse(trustedSettingsContent(verified, 'preapproved.json', 'grant') ?? '{"version":1,"apps":[]}'));
  }
  let fd;
  try {
    let before;
    try { before = io.lstatSync(file); } catch (err) { if (err.code === 'ENOENT') return new PreapprovedApps({ version: 1, apps: [] }); throw err; }
    validate(before, uid);
    if (io.realpathSync(file) !== file) throw error('symlinked paths are refused');
    fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = io.fstatSync(fd);
    validate(opened, uid);
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw error('file changed while opening');
    const readStat = seen ? io.fstatSync(fd, { bigint: true }) : undefined;
    const apps = new PreapprovedApps(JSON.parse(io === fs ? readSettingsBytes(file, () => io.readFileSync(fd, 'utf8')) : io.readFileSync(fd, 'utf8')));
    if (readStat) compareStat(io.fstatSync(fd, { bigint: true }), readStat);
    if (seen) seen.stat = readStat;
    return apps;
  } finally { if (fd !== undefined) io.closeSync(fd); }
}

// Writes the whole list through a private temporary file and a rename, so a reader never sees half of it.
// `expected` is the descriptor stat of the locked read: a writer that must not lose a hand edit refuses when the file moved.
function unchangedSince(io, file, expected) {
  compareStat(io.lstatSync(file, { bigint: true }), expected);
}
function compareStat(now, expected) {
  if (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(key => now[key] !== expected[key])) throw error('file changed while recording the signer');
}
function writeList(io, file, config, expected) {
  io.mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  const bytes = JSON.stringify(cleanPreapproved(config), null, 2) + '\n';
  if (Buffer.byteLength(bytes) > 1024 * 1024) throw error('file exceeds 1 MiB');
  writeFileAtomic(file, bytes, { mode: 0o600, io, beforeRename: expected ? () => unchangedSince(io, file, expected) : undefined });
}

// A process's birth second is shared with the native writer. Unknown identity never proves death.
function processStartFromText(text) {
  const time = Date.parse(text.trim() + ' GMT');
  return Number.isFinite(time) ? String(Math.floor(time / 1000)) : undefined;
}
export function preapprovedProcessStart(pid) {
  try {
    const text = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' }, encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
    });
    return processStartFromText(text);
  } catch { return undefined; }
}
function preapprovedProcessStartAsync(pid, until) {
  return new Promise(resolve => {
    execFile('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' }, encoding: 'utf8',
      timeout: Math.max(1, Math.min(1000, until - Date.now())), killSignal: 'SIGKILL',
    }, (err, stdout) => resolve(err ? undefined : processStartFromText(stdout)));
  });
}
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const lockError = (lock, reason) => error(`${reason}: ${lock}. After stopping approval writers, clear it with: rm -f -- ${quote(lock)} ${quote(lock + '.reclaim')}`);
function* gone(owner, until) {
  try { process.kill(owner.pid, 0); }
  catch (err) { return err.code === 'ESRCH'; }
  const current = typeof owner.startTime === 'string' && /^[1-9][0-9]{0,15}$/.test(owner.startTime)
    ? yield { processStart: owner.pid, until } : undefined;
  return current !== undefined && current !== owner.startTime;
}
function lockStat(io, path, uid, { limit = 1024, recheckRelease = false } = {}) {
  let stat = io.lstatSync(path);
  // On Darwin a contending lookup can resolve the writer just before
  // unlink and return its detached inode. Discard that observation once.
  // ENOENT goes through the bounded wait below. A replacement must pass
  // every check. A second zero-link sample still refuses.
  if (recheckRelease && stat.nlink === 0) stat = io.lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit ||
      process.platform !== 'win32' && (stat.uid !== uid || (stat.mode & 0o777) !== 0o600)) throw lockError(path.replace(/\.reclaim$/, ''), 'unreadable or unsafe writer lock');
  return stat;
}
function runAsync(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, timeout: 1000, killSignal: 'SIGKILL' });
    child.once('error', reject);
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(error(`recovery lock refused (${code ?? signal})`)));
  });
}
// lockf's descriptor mode acquires flock on the parent's open file description. Closing the parent's fd releases it.
// The recovery inode stays in place, so even an empty legacy .reclaim cannot strand recovery after a crash.
function recoveryGuard(lock, io, uid) {
  const guard = lock + '.reclaim';
  let fd;
  // Preserve the legacy exclusive guard on parked platforms without a reviewed flock utility.
  if (!['darwin', 'linux'].includes(process.platform)) {
    try {
      fd = io.openSync(guard, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      return { fd, exclusive: true, guard, owned: io.fstatSync(fd) };
    } catch (err) {
      if (fd !== undefined) io.closeSync(fd);
      if (err.code === 'EEXIST') return undefined;
      throw lockError(lock, 'unreadable or unsafe writer lock');
    }
  }
  try {
    fd = io.openSync(guard, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
    const before = lockStat(io, guard, uid, { limit: Infinity }), opened = io.fstatSync(fd);
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.uid !== before.uid || opened.mode !== before.mode) throw lockError(lock, 'writer recovery lock changed');
    const args = process.platform === 'darwin' ? ['/usr/bin/lockf', ['-s', '-t', '0', '3']] :
      process.platform === 'linux' ? ['/usr/bin/flock', ['-n', '3']] : undefined;
    if (!args) throw lockError(lock, 'writer lock recovery unavailable');
    return { fd, command: args, options: { timeout: 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', 'ignore', fd] } };
  } catch (err) { if (fd !== undefined) io.closeSync(fd); throw lockError(lock, 'unreadable or unsafe writer lock'); }
}
function* acquirePreapprovedLock(file, { io = fs, uid = userInfo().uid, timeoutMs = 5000, createParent = true } = {}) {
  const folder = join(file, '..');
  if (createParent) io.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const parent = io.lstatSync(folder);
  if (!parent.isDirectory() || parent.isSymbolicLink() || io.realpathSync(folder) !== folder ||
      process.platform !== 'win32' && (parent.uid !== uid || parent.mode & 0o022)) throw error('unsafe settings folder');
  const lock = file + '.lock', until = Date.now() + timeoutMs;
  const startTime = yield { processStart: process.pid, until };
  while (true) {
    let fd, owned;
    try {
      fd = io.openSync(lock, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      owned = io.fstatSync(fd);
      io.writeFileSync(fd, JSON.stringify({ pid: process.pid, startTime, token: randomUUID() }));
      return () => {
        io.closeSync(fd);
        try { const current = io.lstatSync(lock); if (current.dev === owned.dev && current.ino === owned.ino) io.unlinkSync(lock); }
        catch (err) { if (err.code !== 'ENOENT') throw err; }
      };
    } catch (err) {
      if (fd !== undefined) { io.closeSync(fd); try { io.unlinkSync(lock); } catch {} throw err; }
      if (err.code !== 'EEXIST') throw lockError(lock, 'cannot open writer lock');
    }
    let ownerFD;
    try {
      const before = lockStat(io, lock, uid, { recheckRelease: true });
      ownerFD = io.openSync(lock, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const opened = io.fstatSync(ownerFD);
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.mode !== before.mode || opened.uid !== before.uid) continue;
      let owner;
      try { owner = JSON.parse(io.readFileSync(ownerFD, 'utf8')); } catch {}
      if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0 && owner.pid <= 2147483647 && (yield* gone(owner, until))) {
        if (Date.now() >= until) throw lockError(lock, 'writer busy; retry the change');
        const guard = recoveryGuard(lock, io, uid);
        if (!guard) { yield { wait: 10 }; continue; }
        try {
          if (guard.exclusive || (yield guard)) {
            const current = io.lstatSync(lock);
            if (current.dev === before.dev && current.ino === before.ino) io.unlinkSync(lock);
          }
        } finally {
          io.closeSync(guard.fd);
          if (guard.exclusive) {
            try { const current = io.lstatSync(guard.guard); if (current.dev === guard.owned.dev && current.ino === guard.owned.ino) io.unlinkSync(guard.guard); }
            catch (err) { if (err.code !== 'ENOENT') throw err; }
          }
        }
        continue;
      }
      if (Date.now() >= until) throw lockError(lock, owner?.pid ? 'writer busy; retry the change' : 'unreadable or unsafe writer lock');
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
    finally { if (ownerFD !== undefined) io.closeSync(ownerFD); }
    if (Date.now() >= until) throw lockError(lock, 'writer busy; retry the change');
    yield { wait: Math.min(10, Math.max(1, until - Date.now())) };
  }
}
export function withPreapprovedLock(file, action, options) {
  const acquire = acquirePreapprovedLock(file, options), wait = new Int32Array(new SharedArrayBuffer(4));
  let step, acquired;
  try {
    while (!(step = acquire.next(acquired)).done) {
      acquired = false;
      if (step.value.processStart) acquired = preapprovedProcessStart(step.value.processStart);
      else if (step.value.command) {
        try { execFileSync(...step.value.command, { ...step.value.options, timeout: 1000, killSignal: 'SIGKILL' }); acquired = true; } catch { Atomics.wait(wait, 0, 0, 10); }
      } else Atomics.wait(wait, 0, 0, step.value.wait);
    }
    try { return action(); } finally { step.value(); }
  } finally { acquire.return(); }
}
export async function withPreapprovedLockAsync(file, action, options) {
  const acquire = acquirePreapprovedLock(file, options);
  let step, acquired;
  try {
    while (!(step = acquire.next(acquired)).done) {
      acquired = false;
      if (step.value.processStart) acquired = await preapprovedProcessStartAsync(step.value.processStart, step.value.until);
      else if (step.value.command) { try { await runAsync(...step.value.command, step.value.options); acquired = true; } catch { await delay(10); } }
      else await delay(step.value.wait);
    }
    try { return await action(); } finally { step.value(); }
  } finally { acquire.return(); }
}

// The user clicked "Always allow" for this app: add it at the request's risk level with the date,
// or raise a lower level already listed. Only sleight's approval prompt calls this, never Claude.
export function addPreapproved(app, riskLevel, options = {}) { return editPreapproved(app, riskLevel, options, withPreapprovedLock); }
export function addPreapprovedAsync(app, riskLevel, options = {}) {
  const { io = fs, home = userInfo().homedir, uid = userInfo().uid, file = preapprovedFile(home) } = options;
  const initial = cleanPreapproved(readList(io, file, uid)).apps.find(entry => entry.app === app);
  const marks = () => revokedAt(join(file, '..', 'threads'), app), mark = marks();
  return editPreapproved(app, riskLevel, options, withPreapprovedLockAsync, RISK.get(initial?.riskLevel), () => marks() !== mark);
}
function editPreapproved(app, riskLevel, { io = fs, home = userInfo().homedir, uid = userInfo().uid, now = new Date(), launchTeam, notifications,
  file = preapprovedFile(home), thread = false }, lock, initialCeiling, removed = () => false) {
  if (app === NOTIFICATIONS && (notifications !== true || launchTeam !== undefined || riskLevel !== 'high'))
    throw error('notifications require their own Always allow card');
  if (typeof app !== 'string' || !app.trim() || !RISK.has(riskLevel)) throw error('invalid app or risk level');
  if (launchTeam !== undefined && !validLaunchTeam(launchTeam)) throw error('invalid launch signing team');
  return lock(file, () => {
    const raw = readList(io, file, uid), config = cleanPreapproved(raw);
    const existing = config.apps.find(entry => entry.app === app);
    // A revoke or reduction during asynchronous contention must not be undone by the earlier click. Without a row, its mark tells.
    if (removed() || initialCeiling !== undefined && (RISK.get(existing?.riskLevel) ?? -1) < initialCeiling) {
      throw error('approval changed while waiting; click Always allow again');
    }
    if (existing && RISK.get(existing.riskLevel) >= RISK.get(riskLevel) &&
        (launchTeam === undefined || existing.launchTeam === launchTeam)) {
      if (raw.apps.length !== config.apps.length) writeList(io, file, config);
      return false;
    }
    if (existing) existing.riskLevel = [...RISK.keys()][Math.max(RISK.get(existing.riskLevel), RISK.get(riskLevel))];
    else config.apps.push({ app, riskLevel, added: now.toISOString().slice(0, 10), ...thread ? {} : { source: 'always-allow' } });
    if (launchTeam !== undefined) config.apps.find(entry => entry.app === app).launchTeam = launchTeam;
    writeList(io, file, config);
    return true;
  }, { io, uid });
}

// GT1 E1, E4 and E8: record the measured signer in the one teamless entry for this id, decided from the raw file under
// the lock. Returns 'enrolled' or 'bound' (same team already there) and throws for anything else. It never creates an
// entry, never changes or removes a team and never touches the ceiling. `audit` runs under the lock before any write.
// Enforcing builds never write the list from Node (the helper would read it as tampered); `enforce` only turns that on.
export function enrollPreapprovedTeamAsync(app, team, { io = fs, home = userInfo().homedir, uid = userInfo().uid, audit = () => {}, enforce = false } = {}) {
  if (SETTINGS_BUILD_POLICY.enforce || enforce === true) return Promise.reject(error('enrollment is off in enforcing builds'));
  if (!validEnrollApp(app) || !validLaunchTeam(team)) return Promise.reject(error('invalid app or launch signing team'));
  const file = preapprovedFile(home);
  return withPreapprovedLockAsync(file, () => {
    const seen = {}, raw = readList(io, file, uid, seen);
    const apps = raw.apps;
    if (new Set(apps.map(entry => entry.app)).size !== apps.length) throw error('duplicate apps; click Always allow to record the signer');
    const same = apps.filter(entry => entry.app.toLowerCase() === app.toLowerCase());
    if (same.length !== 1 || same[0].app !== app || !seen.stat) throw error('no single entry for this app');
    const entry = same[0];
    if (Object.hasOwn(entry, 'launchTeam')) {
      if (entry.launchTeam !== team) throw error('the entry is tied to another signer; only Always allow changes it');
      audit('bound');
      return 'bound';
    }
    audit('enrolling');
    writeList(io, file, { ...raw, apps: apps.map(row => row === entry ? { ...row, launchTeam: team } : row) }, seen.stat);
    audit('enrolled');
    return 'enrolled';
  }, { io, uid, createParent: false });
}

// The person's own list, for every real session. One object, so no caller can leave a function out: from 2026-11-10 to
// 2026-12-22 the launcher passed a copy without `enroll`, and saved approvals without a signer kept asking.
export const approvalStore = Object.freeze({ load: loadPreapproved, live: livePreapproved, add: addPreapprovedAsync,
  enroll: enrollPreapprovedTeamAsync });

// Takes the entries that `gone` picks off one list, and says how many apps that were. damaged: a list that nobody can read is left
// as it is, since it allows nothing. touch: write it even if nothing went, so every session looks again.
export function editOut(gone, { io = fs, home = userInfo().homedir, uid = userInfo().uid, file = preapprovedFile(home), damaged = false, touch = false } = {}) {
  return withPreapprovedLock(file, () => {
    let config;
    try { config = readList(io, file, uid); } catch (error) { if (damaged && !error.code) return 0; throw error; }
    const taken = new Set(config.apps.map(entry => entry.app).filter(gone));
    if (taken.size || touch) writeList(io, file, { ...config, apps: config.apps.filter(entry => !taken.has(entry.app)) });
    return taken.size;
  }, { io, uid });
}

// A revoke of one app or of all also ends what the person allowed in T3 threads, where an entry is "<what> <app>".
function revokeInThreads(app, { home, uid } = {}) {
  const gone = entry => app === undefined || entry.split(' ').at(-1) === app;
  let threads = [], found = false, failed;
  // Listed after the mark: a yes saved before it is in the list, and one saved later sees the mark.
  try { threads = fs.readdirSync(threadsFolder(home), { withFileTypes: true }).filter(entry => entry.isDirectory()); } catch (error) { failed = error; }
  for (const thread of threads) {
    const file = join(threadsFolder(home), thread.name, 'preapproved.json');
    try { if (!loadPreapproved(fs, { file }).list().some(gone)) continue; } catch {} // being rewritten or damaged: its lock tells which
    try { found = editOut(gone, { uid, file, damaged: true }) || found; } catch (error) { failed = error; }
  }
  if (failed) throw failed; // that thread still has its yes, so nothing may say that it's gone
  return found;
}
// Takes one app or all of them off every list. Whatever fails, the rest is still done. The mark comes first and the Always
// list is written after it, so a session that sees the list change finds the mark. A spelling that the command doesn't take, and
// that is no row word for word, leaves no mark.
function removeRows(app, took, { io = fs, home, uid, known: installed = [] } = {}) {
  let failed, count = 0;
  const attempt = work => { try { return work(); } catch (error) { failed = error; } };
  if (app !== undefined && !takenAsId(app, installed) && attempt(() => storedApps({ io, home, uid }).includes(app)) === false) return 0;
  const real = io === fs;
  if (real) try { fs.mkdirSync(threadsFolder(home), { recursive: true, mode: 0o700 }); } catch {}
  const threads = real && fs.statSync(threadsFolder(home), { throwIfNoEntry: false })?.isDirectory();
  const ids = app === undefined ? [] : idsCalled(app, installed), any = !ids.length && (app === undefined || onlyAName(app));
  if (threads) for (const id of any ? [undefined] : new Set([app, ...ids])) attempt(() => writeFileAtomic(revokeMark(home, id), randomUUID(), { mode: 0o600 }));
  attempt(() => { count = editOut(entry => app === undefined || entry === app, { io, home, uid, touch: real }); if (count) took.push('the Always list'); });
  if (failed && real) try { fs.utimesSync(preapprovedFile(home), new Date(), new Date()); } catch {} // sessions still look, and find the mark
  if (threads) attempt(() => { if (revokeInThreads(app, { home, uid })) took.push('T3 threads'); });
  if (failed) throw failed;
  return count;
}
// took hears which lists the app came off. known: the installed apps, which tell the ID of a row that is a name.
export function removePreapproved(app, { took = [], ...options } = {}) { removeRows(app, took, options); return took.length > 0; }
/** Every app with an entry, on the Always list or in a T3 thread, as it's written there. */
export function storedApps({ io = fs, home, uid } = {}) {
  const rows = listPreapproved({ io, home, uid }).map(entry => entry.app);
  let threads = [];
  try { if (io === fs) threads = fs.readdirSync(threadsFolder(home)); } catch {}
  for (const thread of threads) try { rows.push(...loadPreapproved(fs, { file: join(threadsFolder(home), thread, 'preapproved.json') }).list().map(entry => entry.split(' ').at(-1))); } catch {}
  return [...new Set(rows)];
}

// It returns how many Always rows went, and took hears whether T3 threads had approvals too, also when a file failed.
export function removeAllPreapproved({ took = [], ...options } = {}) {
  const lists = [];
  try { return removeRows(undefined, lists, options); }
  finally { if (lists.includes('T3 threads')) took.push('T3 thread approvals'); }
}

export function listPreapproved(options) { return preapprovedStatus(options).apps; }
export function preapprovedStatus({ io = fs, home = userInfo().homedir, uid = userInfo().uid } = {}) {
  const list = readApps(io, preapprovedFile(home), uid);
  return { apps: cleanPreapproved(list.config, list).apps, notice: list.duplicates ? PREAPPROVED_DUPLICATE_NOTICE : undefined };
}

export function preapprovedDoctorLine(io) {
  try {
    const list = loadPreapproved(io);
    return list.duplicates ? 'PROBLEM   ' + PREAPPROVED_DUPLICATE_NOTICE : `preapproved ${list.size} apps`;
  } catch { return 'PROBLEM   ' + PREAPPROVED_PROBLEM_NOTICE; }
}

export function preapprovedTerminalsLine(io) {
  let names;
  try { names = loadPreapproved(io).terminals(); } catch { return undefined; }
  return names.length ? `note      ${names.join(', ')} ${names.length === 1 ? 'is a terminal' : 'are terminals'} on your Always list. ` +
    'sleight ignores that and asks in every session.' : undefined;
}

// The list as a running session sees it: loaded again whenever the file changes (a revoke from sleight's menu or
// `sleight-mcp permissions`, `allow remove`, or the user's own edit), so a removal applies at once in every session. A file
// that turns unreadable or unsafe mid-session allows nothing from the list, and every app asks. onRemoved(listener) hears
// the apps a reload took off, so the relay can drop this session's approvals for them too.
export function livePreapproved(initial, { io = fs, file = preapprovedFile(), load = () => loadPreapproved(io) } = {}) {
  const statKey = path => { try { const s = io.lstatSync(path); return [s.dev, s.ino, s.mode, s.uid, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':'); } catch (err) { return err.code ?? 'error'; } };
  const key = () => statKey(file) + (SETTINGS_BUILD_POLICY.enforce && io === fs ? '|' + statKey(file + '.seal') : '');
  const listeners = new Set(), changes = new Set();
  // The mark of each row that is only a name. If it changed by the time the row goes, a command took it and marked the app it meant.
  const folder = join(file, '..', 'threads'), named = () => new Map(io === fs ? apps.list().filter(onlyAName).map(row => [row, revokedAt(folder, row)]) : []);
  let apps = initial, seen = key(), marks = named();
  const fresh = saved => {
    const now = key();
    if (now !== seen || saved) {
      seen = now;
      const before = saved ? [...apps.list(), saved] : apps.list();
      try { apps = load(); } catch { apps = new PreapprovedApps({ version: 1, apps: [] }); }
      const after = new Set(apps.list()), removed = before.filter(app => !after.has(app)), were = marks; marks = named();
      const marked = row => were.has(row) && were.get(row) !== revokedAt(folder, row);
      if (removed.length) for (const listener of listeners) { try { listener(removed, marked); } catch {} }
      for (const listener of changes) { try { listener(); } catch {} } // a removal writes the list after its mark, also when no row went
    }
    return apps;
  };
  return Object.freeze({ get size() { return fresh().size; },
    // Called after this process wrote `app`: read it back, and if somebody has removed it since, that is heard as a removal.
    saved: app => { fresh(app); }, add: (...args) => fresh().add(...args),
    allowsNotifications: () => fresh().allowsNotifications(),
    launchTeam: app => fresh().launchTeam(app), unbound: app => fresh().unbound(app),
    list: () => fresh().list(), allows: (app, riskLevel) => fresh().allows(app, riskLevel), onRemoved: listener => { listeners.add(listener); },
    onChange: listener => { changes.add(listener); }, revokedAt: app => io === fs ? revokedAt(folder, app) : '' });
}

export function loadPreapproved(io = fs, { seals, file } = {}) {
  const user = userInfo();
  try { return readApps(io, file ?? preapprovedFile(user.homedir), user.uid, undefined, seals); }
  catch (err) { throw err.message.startsWith('Preapproved apps:') ? err : error(err.message); }
}
