// The installer copies this to a stable user-data path and embeds the atomic writer.
import { readFileSync, statSync, lstatSync, existsSync, mkdirSync, rmSync, readdirSync, appendFileSync, renameSync, chmodSync, accessSync, constants } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { userInfo } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFileAtomic } from './atomic-write.mjs';

// Kept self-contained because launchd runs a copy of this module without its neighbours.
// The installer stamps this literal from SETTINGS_BUILD_POLICY, without adding imports to each tick.
const settingsEnforcement = /* settings build policy */ false;
function ordinary(path) {
  for (let at = resolve(path); dirname(at) !== at; at = dirname(at)) {
    try { if (lstatSync(at).isSymbolicLink()) throw Error('scheduled storage refuses symlinks'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return path;
}

// launchd reopens stderr on the next tick. Keep the previous generation beside each file.
function rotate(file) {
  try {
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size >= 1024 * 1024) renameSync(file, file + '.1');
  } catch { /* A blocked backup must not prevent a receipt or pause. */ }
}
export function appendScheduleLog(path, line) {
  rotate(path);
  rotate(path + '.stderr');
  appendFileSync(path, line, { mode: 0o600 });
}

export function queueWatchNotice(directory, error) {
  const pending = ordinary(join(directory, 'notice-pending.json'));
  writeFileAtomic(pending, JSON.stringify({ error }) + '\n', { mode: 0o600 });
}

// Reserve before attempting delivery. A failed delivery or crash cannot flood the next tick.
// A stale admission directory suppresses notices until removal, rather than risking duplicates.
export function claimWatchNotice(directory, at = Date.now()) {
  const admission = ordinary(join(directory, 'notice.lock')), marker = ordinary(join(directory, 'notice.json'));
  try { mkdirSync(admission, { mode: 0o700 }); }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  try {
    if (!Number.isFinite(at)) throw Error('invalid notice time');
    if (existsSync(marker)) {
      let last;
      try { last = JSON.parse(readFileSync(marker, 'utf8'))?.at; } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (Number.isFinite(last) && at - last < 3600000) return false;
    }
    writeFileAtomic(marker, JSON.stringify({ at }) + '\n', { mode: 0o600 });
    return true;
  } finally { rmSync(admission, { recursive: true }); }
}

function watchPaths(home, id) {
  if (!/^[a-f0-9]{20}$/.test(id ?? '')) throw Error('invalid watch ID');
  const root = ordinary(join(home, 'Library/Application Support/sleight/watches'));
  const label = `com.landoclusters.sleight-watch-${id}`;
  return { root, label, directory: ordinary(join(root, id)), marker: ordinary(join(root, `.retiring-${id}.json`)),
    plist: ordinary(join(home, 'Library/LaunchAgents', `${label}.plist`)),
    log: ordinary(join(home, 'Library/Logs/sleight/watches', `${id}.jsonl`)) };
}
function privateJSON(path, value) {
  writeFileAtomic(ordinary(path), JSON.stringify(value) + '\n', { mode: 0o600, beforeRename: () => ordinary(path) });
}
const bootout = args => promisify(execFile)('/bin/launchctl', args, { timeout: 10000 });

// Serialize retirement, sweeps and reinstallations. SQLite releases admission on self-bootout.
export async function withWatchLifecycle(home, id, action) {
  const { root } = watchPaths(home, id), locks = ordinary(join(root, '.locks'));
  mkdirSync(locks, { recursive: true, mode: 0o700 });
  const coordinator = ordinary(join(locks, `retirement-${id}.sqlite`));
  const db = new DatabaseSync(coordinator); chmodSync(coordinator, 0o600);
  try {
    try { db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE'); }
    catch (error) { if (error.errcode === 5 || /locked|busy/i.test(error.message)) throw Error('WATCH_LIFECYCLE_BUSY'); throw error; }
    try { return await action(); } finally { db.exec('ROLLBACK'); }
  } finally { db.close(); }
}

function validRetirement(record) {
  if (record?.ok !== false) return false;
  if (record.error === 'WATCH_EXPIRED' || record.error === 'WATCH_REBOOTED') return true;
  return record.error === 'WATCH_NEEDS_ONE_EXISTING_TAB' && Number.isSafeInteger(record.missingTabs) && record.missingTabs >= 3;
}

// This must also work from the copied launcher when the plugin has been uninstalled.
export async function retireWatch(id, { home = userInfo().homedir, result, launchctl = bootout,
  notify = async () => {}, now = Date.now } = {}) {
  return withWatchLifecycle(home, id, async () => {
    const paths = watchPaths(home, id);
    const receipt = value => {
      mkdirSync(dirname(paths.log), { recursive: true, mode: 0o700 });
      appendScheduleLog(paths.log, JSON.stringify({ at: new Date(now()).toISOString(), id, result: value }) + '\n');
    };
    const retry = existsSync(paths.marker), installed = existsSync(paths.directory);
    if (!retry && !installed && result?.error !== 'WATCH_NOT_FOUND') return { ok: false, error: 'WATCH_NOT_FOUND' };
    if (!retry && installed && result?.error === 'WATCH_NOT_FOUND') return { ok: false, busy: true };
    const record = retry ? optionalJSON(paths.marker) : result;
    const error = /^WATCH_[A-Z_]+$/.test(record?.error) ? record.error : 'WATCH_REMOVED';
    const pending = { ok: false, error, ...(Number.isSafeInteger(record?.missingTabs) && record.missingTabs > 0 ? { missingTabs: record.missingTabs } : {}) };
    // A leftover marker may finish bootout, but only a recorded retirement can delete a live watch.
    if (installed && !validRetirement(retry ? record : pending)) {
      const paused = ordinary(join(paths.directory, 'paused.json')), previous = optionalJSON(paused);
      if (!previous || (previous.error === 'WATCH_INSTALL_MISSING' && !previous.previous))
        privateJSON(paused, { ok: false, error: 'WATCH_RETIREMENT_INVALID' });
      if (retry) rmSync(paths.marker, { force: true });
      return { ok: false, paused: true };
    }
    if (!retry) {
      // Persist the once-only decision before attempting delivery, then delete all installed files.
      privateJSON(paths.marker, pending);
      if (!result?.noticeAttempted) {
        try { if (claimWatchNotice(paths.directory, now())) await notify(`Watch retired (${error}).`); } catch { /* Delivery cannot prevent retirement. */ }
      }
    }
    rmSync(paths.plist, { force: true });
    rmSync(paths.directory, { recursive: true, force: true });
    receipt({ ...pending, installationRemoved: true, bootout: 'pending' });
    try { await launchctl(['bootout', `gui/${process.getuid()}/${paths.label}`]); }
    catch (error) {
      if (error.code !== 3) {
        const unconfirmed = { ok: false, error: 'WATCH_REMOVAL_UNCONFIRMED', installationRemoved: true, removed: false };
        receipt(unconfirmed); return unconfirmed;
      }
    }
    rmSync(paths.marker, { force: true });
    const removed = { ...pending, removed: true }; receipt(removed); return removed;
  });
}

export async function sweepRetiredWatches({ home = userInfo().homedir, launchctl = bootout, now = Date.now } = {}) {
  const root = watchPaths(home, '0'.repeat(20)).root;
  if (!existsSync(root)) return;
  for (const file of readdirSync(root)) {
    const id = /^\.retiring-([a-f0-9]{20})\.json$/.exec(file)?.[1];
    if (!id) continue;
    try { await retireWatch(id, { home, launchctl, now }); }
    catch (error) { if (error.message !== 'WATCH_LIFECYCLE_BUSY') throw error; }
  }
}

export function resolveInstall(home = userInfo().homedir) {
  const registry = JSON.parse(readFileSync(join(home, '.claude/plugins/installed_plugins.json'), 'utf8'));
  const entries = (registry.plugins?.['sleight@sleight'] ?? []).filter(entry => entry.scope === 'user');
  if (entries.length !== 1 || typeof entries[0].installPath !== 'string') throw new Error('current user Sleight install is missing or ambiguous in the plugin registry');
  const root = entries[0].installPath;
  if (resolve(root) !== root) throw new Error('plugin install path must be absolute');
  for (const candidate of [join(root, 'bin/sleight-mcp'), join(root, 'plugins/sleight/bin/sleight-mcp')]) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch (error) { if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  throw new Error('current Sleight install has no executable launcher');
}
async function notifyFailure(message) {
  await promisify(execFile)('/usr/bin/osascript', ['-e',
    `display notification ${JSON.stringify(message)} with title "sleight routine could not start"`], { timeout: 5000 });
}

function optionalJSON(path) {
  try { return JSON.parse(readFileSync(ordinary(path), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return; throw error; }
}

export const isoTime = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
export function watchExpiry({ created, expires } = {}) {
  if (isoTime(created) && isoTime(expires) && Date.parse(expires) > Date.parse(created) && Date.parse(expires) - Date.parse(created) <= 31 * 86400000)
    return Date.parse(expires);
}

export const installPause = 'Watch paused: the Claude Code plugin registry or launcher is unavailable. Check the installation. The next tick retries, or use watch run-now ID.';

async function pauseForInstall(id, { home, directory, now, notify, launchctl }) {
  // Without a working CLI, enforce the same expiry and damaged-metadata age limit here.
  const plan = optionalJSON(join(directory, 'routine.json')), plist = watchPaths(home, id).plist;
  const at = now();
  if ((existsSync(plist) && at - statSync(plist).mtimeMs >= 31 * 86400000) || at >= watchExpiry(plan ?? {}))
    return retireWatch(id, { home, launchctl, now, notify, result: { error: 'WATCH_EXPIRED' } });
  await withWatchLifecycle(home, id, async () => {
    if (!existsSync(directory)) return;
    const paused = ordinary(join(directory, 'paused.json')), previous = optionalJSON(paused);
    const decision = previous?.error === 'WATCH_INSTALL_MISSING' ? previous : { ok: false, error: 'WATCH_INSTALL_MISSING', previous };
    if (decision !== previous) privateJSON(paused, decision);
    if (!decision.noticeAttempted && claimWatchNotice(directory, at)) {
      privateJSON(paused, { ...decision, noticeAttempted: true });
      await notify(installPause);
    }
  });
}

// Resolve through the installed CLI, because launchd runs this file without adjacent plugin modules.
export async function verifyScheduledSettings(bin, home, id, kind, { load = url => import(url), enforce = settingsEnforcement } = {}) {
  if (!enforce) return;
  let seals, view;
  try {
    seals = await load(pathToFileURL(join(dirname(bin), '../lib/sealed-settings.mjs')).href);
    view = seals.verifySettings();
  }
  catch { throw Error('SETTINGS_UNTRUSTED'); }
  if (!view.enforcing) throw Error('SETTINGS_UNTRUSTED');
  const prefix = `${kind}s/${id}/`;
  const required = ['routine-launcher.mjs', prefix + 'script.json', prefix + 'routine.json'];
  const rows = view.entries().filter(row => row.file === 'routine-launcher.mjs' || row.file.startsWith(prefix));
  for (const row of rows) { const note = seals.settingsSealNote(row); if (note) process.stderr.write(note + '\n'); }
  if (view.enforcing && [...new Set([...required, ...rows.map(row => row.file)])].some(file => {
    const row = view.get(file); return row.state !== 'trusted' && !(row.state === 'absent' && !required.includes(file));
  })) throw Error('SETTINGS_UNTRUSTED');
}
export async function launchRoutine(id, { home = userInfo().homedir, notify = notifyFailure, spawnChild = spawn, kind = 'routine',
  launchctl = bootout, now = Date.now, verify = verifyScheduledSettings } = {}) {
  let directory;
  try {
    if (!/^[a-f0-9]{20}$/.test(id ?? '')) throw new Error('invalid routine ID');
    if (!['routine', 'watch'].includes(kind)) throw new Error('invalid scheduled task kind');
    // Even a missing plugin can write to launchd's stderr.
    const folder = kind === 'watch' ? 'watches' : 'routines';
    rotate(ordinary(join(home, 'Library/Logs/sleight', folder, id + '.jsonl.stderr')));
    let bin, installError;
    try { bin = resolveInstall(home); }
    catch (error) { if (kind !== 'watch') throw error; installError = error; }
    if (bin) {
      // Verify before reading or changing watch lifecycle files.
      try { await verify(bin, home, id, kind); }
      catch (error) { if (error.message === 'SETTINGS_UNTRUSTED') throw error; }
    }
    if (kind === 'watch') {
      directory = ordinary(join(home, 'Library/Application Support/sleight/watches', id));
      const wasRetiring = existsSync(watchPaths(home, id).marker);
      await sweepRetiredWatches({ home, launchctl, now });
      if (!existsSync(directory)) {
        if (!wasRetiring) await retireWatch(id, { home, launchctl, now, result: { error: 'WATCH_NOT_FOUND', noticeAttempted: true } });
        return 1;
      }
      if (installError) {
        await pauseForInstall(id, { home, directory, now, notify, launchctl });
        return 1;
      }
      const paused = ordinary(join(directory, 'paused.json')), decision = optionalJSON(paused);
      if (decision?.error === 'WATCH_INSTALL_MISSING') {
        if (decision.previous) privateJSON(paused, decision.previous);
        else rmSync(paused, { force: true });
        const pending = ordinary(join(directory, 'notice-pending.json'));
        if (optionalJSON(pending)?.error === decision.error) rmSync(pending, { force: true });
      }
    }
    try {
      const child = spawnChild(bin, [kind, 'run-now', id, '--scheduled'], { stdio: 'inherit' });
      return await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code ?? 1)); });
    } catch (error) {
      if (kind === 'watch') await pauseForInstall(id, { home, directory, now, notify, launchctl });
      throw error;
    }
  } catch (error) {
    process.stderr.write(`sleight: current plugin install or registry unavailable: ${error.message}\n`);
    try {
      if (kind !== 'watch' || error.message === 'SETTINGS_UNTRUSTED') await notify(`Current plugin install or registry unavailable: ${error.message}`);
    }
    catch (failure) { process.stderr.write(`sleight: notification failed: ${failure.message}\n`); }
    return 1;
  }
}
// The installed copy runs from Application Support with only built-in imports.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await launchRoutine(process.argv[2], { kind: process.argv[3] ?? 'routine' });
