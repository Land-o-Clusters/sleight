import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const execute = promisify(execFile);
const notificationName = 'UserNotificationCenter';
const notificationBundle = 'com.apple.UserNotificationCenter';
const notificationExecutable = '/System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter';
const untitledAlert = titles => titles.length === 1 && titles[0] === '';

async function dismissEngineAlert(slot, pid, { apps, windows, titles, readApps, readWindows, readTitles, readStart, check }) {
  if (slot?.side !== 'E' || slot.runtimeEnv !== 'engine' || !slot.away) return false;
  const { exists = existsSync, signalPid = process.kill, wait = pause, record = event => console.error(JSON.stringify(event)) } = slot;
  const allowed = () => exists(slot.away) && !exists('/tmp/sleight-hold');
  const sameApp = rows => rows.filter(app => app.pid === pid && app.bundleIdentifier === notificationBundle &&
    app.executablePath === notificationExecutable && app.isTerminated === false).length === 1;
  const ownedWindows = rows => rows.filter(window => window.ownerPID === pid);
  const alertWindow = rows => {
    const matches = ownedWindows(rows);
    if (matches.length !== 1) return null;
    const { ownerName, onScreen, windowNumber } = matches[0];
    return ownerName === notificationName && onScreen === true && Number.isInteger(windowNumber) && windowNumber > 0
      ? windowNumber : null;
  };
  const windowNumber = alertWindow(windows);
  if (!windowNumber || !untitledAlert(titles) || !sameApp(apps) || !allowed()) return false;
  const originalStart = await readStart();
  if (!originalStart || !sameApp(await readApps()) || alertWindow(await readWindows()) !== windowNumber ||
      !untitledAlert(await readTitles())) return false;
  if (await readStart() !== originalStart || !allowed()) return false;
  check();
  signalPid(pid, 'SIGTERM');
  record({ event: 'engine-notification-sigterm', pid });
  // A signal request alone never clears a stop. Keep the original refusal if
  // the window lingers, the operator returns, or a hold arrives.
  for (let sample = 0; sample < 10; sample++) {
    if (!allowed()) return false;
    if (!ownedWindows(await readWindows()).length) return allowed();
    await wait(50);
  }
  return false;
}

// Inspect only macOS's authorization process. frontmost-window enumerates all
// windows of the active app, which would expose unrelated Helium windows.
export async function observePermission({ inspector = join(homedir(), '.codex/bin/codex-macos-inspect'), run = execute, check = () => {}, stopOnLiveHold = false,
  engineSlot } = {}) {
  const inspect = (command, args, options) => { check(); return run(command, args, options); };
  if (!existsSync(inspector)) throw new Error('macOS permission observer unavailable: install codex-macos-inspect');
  let pids;
  try { pids = (await inspect('/usr/bin/pgrep', ['-x', notificationName], { timeout: 10000 })).stdout.trim().split(/\s+/); }
  catch (error) { if (error.code === 1) return false; throw error; }
  if (!pids.length || pids.length > 64 || pids.some(pid => !/^[1-9]\d*$/.test(pid))) throw new Error('invalid authorization process identity');
  for (const pid of pids) {
    const inventory = async (kind, args) => {
      const rows = JSON.parse((await inspect(inspector, args, { timeout: 10000 })).stdout);
      if (!Array.isArray(rows)) throw new Error(`invalid authorization ${kind} observation`);
      return rows;
    };
    const readApps = () => inventory('app', ['app-info', pid]);
    const readWindows = () => inventory('window', ['windows-for-pid', pid, '--scope', 'on-screen']);
    const readTitles = async () => {
      const { stdout } = await inspect('/usr/bin/osascript', ['-l', 'JavaScript',
        fileURLToPath(new URL('./real-permission.js', import.meta.url)), pid, ...(stopOnLiveHold ? ['stop-on-live-hold'] : [])], { timeout: 10000 });
      const { titles } = JSON.parse(stdout);
      if (!Array.isArray(titles) || titles.some(title => typeof title !== 'string')) throw new Error('invalid authorization titles');
      return titles;
    };
    // LaunchServices can omit launchDate for this daemon. Read the kernel's
    // start time for this exact PID, with the C-locale date format pinned.
    const readStart = async () => {
      let stdout;
      try {
        ({ stdout } = await inspect('/bin/ps', ['-o', 'lstart=', '-p', pid], { env: { ...process.env, LC_ALL: 'C' }, timeout: 5000 }));
      } catch (error) {
        if (error.code === 1 && !error.stdout?.trim()) return null;
        throw error;
      }
      const start = stdout.trim();
      return /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(start) && Number.isFinite(Date.parse(start)) ? start : null;
    };
    const apps = await readApps();
    if (!apps.some(app => app.bundleIdentifier === notificationBundle)) continue;
    const windows = await readWindows();
    if (!windows.some(window => window.ownerPID === Number(pid))) continue;
    const titles = await readTitles();
    if (!titles.length) throw new Error('visible authorization window has no readable title; live run stopped');
    const stops = titles.filter(title => !/quit unexpectedly/i.test(title));
    if (stops.length && !await dismissEngineAlert(engineSlot, Number(pid),
      { apps, windows, titles, readApps, readWindows, readTitles, readStart, check }))
      return { process: notificationName, title: stops[0] || '(untitled)' };
  }
  return false;
}
