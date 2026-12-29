// The watchdog lives outside both the trial group and the bank. Losing the
// bank's IPC channel cancels the trial even if the bank was killed outright.
import { fork, spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { addSpend } from '../api-auth.mjs';
import { addArmSpend, armDir } from '../freefall-arm.mjs';
import { CAPS, quarantine } from '../release-ab/v200/slot.mjs';
import { hostInspect, hostTerminate } from '../release-ab/v200/runner.mjs';
import { ownsProfile, processArguments } from '../fowl/firefox-browser.mjs';

const file = fileURLToPath(import.meta.url);
export function wallBudget(call, task) {
  const seconds = call.native ? null : JSON.parse(readFileSync(call.args[call.args.indexOf('--tasks') + 1]))
    .find(t => t.name === task)?.budgetSeconds;
  return CAPS.setup + (call.native ? 300000 : (seconds || 600) * 4000) + CAPS.grade + CAPS.cleanup;
}
function awayNow(path) {
  try { return lstatSync(path).isFile() && !existsSync('/tmp/sleight-hold'); } catch { return false; }
}
export async function collectApps(apps, away, { inspect = hostInspect, terminate = hostTerminate,
  list = processArguments, wait } = {}) {
  const owned = [];
  for (const item of apps) {
    if (item.firefox) {
      // Firefox's launch receipt uses lstart (seconds). Require its exact
      // profile too, then bind the paired runner's sub-ms identity check.
      const current = await inspect(item);
      if (!current.alive) continue;
      const row = (await list()).find(r => r.pid === item.pid);
      if (!ownsProfile(item.firefox, row) || row.startedMs !== item.processStartedAtMs ||
          current.bundle !== item.bundle) return { exited: false, reason: 'Firefox identity changed' };
      item.processStartedAtMs = current.processStartedAtMs;
    }
    owned.push(item);
  }
  return quarantine(owned, { inspect, terminate: (item, force) => terminate(item, force, away), sleep: wait });
}

export async function supervise({ call, away, wallMs, signal, launch = spawn, kill = process.kill,
  graceMs = 10000, pollMs = 250, present = awayNow, collect = collectApps }) {
  signal.throwIfAborted();
  if (!present(away)) throw Error('OWNER_AWAY_REQUIRED');
  const child = launch('/usr/bin/nice', ['-n', '20', call.command, ...call.args], {
    detached: true, env: { ...process.env, H2H_SUPERVISED: '1' }, stdio: ['ignore', 1, 2, 'pipe'] });
  const groups = new Set(), apps = new Map(), errors = [];
  if (child.pid) groups.add(child.pid);
  let usage;
  const records = createInterface({ input: child.stdio[3] });
  records.on('line', line => {
    try {
      const { start, end, app, cost } = JSON.parse(line);
      if (Number.isFinite(cost?.usd) && cost.usd >= 0 && (cost.final || cost.usd > (usage?.usd ?? 0)))
        usage = { usd: cost.usd, source: cost.source };
      if (Number.isSafeInteger(start) && start > 1) groups.add(start);
      if (end !== child.pid) groups.delete(end);
      if (app) apps.set(app.pid, app);
    } catch { errors.push('invalid ownership record'); }
  });
  const send = (pid, sig) => {
    try { kill(-pid, sig); }
    catch (e) {
      if (e.code === 'ESRCH') groups.delete(pid);
      else errors.push(e.code ?? 'signal failed');
    }
  };
  let cancelled, escalation;
  const stop = reason => {
    if (cancelled) return;
    cancelled = reason;
    if (child.pid) send(child.pid, 'SIGINT');
    escalation = setTimeout(() => { for (const pid of groups) send(pid, 'SIGKILL'); }, graceMs);
  };
  const abort = () => stop('CANCELLED');
  const timer = setInterval(() => { if (!present(away)) stop('OWNER_AWAY_REQUIRED'); }, pollMs);
  const wall = setTimeout(() => stop('TRIAL_WALL_TIMEOUT'), wallMs);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let record;
  try {
    child.on('error', e => errors.push(e.code));
    record = await new Promise(done => child.once('close', (code, signal) => done({ code, signal })));
  } finally {
    clearInterval(timer); clearTimeout(wall); clearTimeout(escalation);
    signal.removeEventListener('abort', abort);
  }
  // A leader can crash, or close its pipes before the last descendant exits.
  for (const pid of groups) send(pid, 0);
  const residual = [...groups];
  for (const sig of ['SIGTERM', 'SIGKILL']) {
    for (const pid of groups) send(pid, sig);
    for (const end = Date.now() + graceMs; groups.size && Date.now() < end;) {
      await sleep(20);
      for (const pid of groups) send(pid, 0);
    }
  }
  // Exit 1 can mean either a task loss or an unhandled runner error.
  // LaunchServices apps have independent groups. Probe their recorded pids
  // even on normal exit, then require the paired identity checks before quit.
  const remaining = [...apps.values()].filter(({ pid }) => {
    try { kill(pid, 0); return true; }
    catch (error) { return error.code !== 'ESRCH'; }
  });
  let cleanup;
  if (remaining.length) {
    try { cleanup = await collect(remaining, away); }
    catch { cleanup = { exited: false, reason: 'app collection unproved' }; }
  }
  return { ...record, cancelled, residual, errors, cleanup, usage, groupClean: !groups.size && !errors.length && cleanup?.exited !== false };
}

export function watchedTrial(call, task, away, signal, cwd, env, fd, dir) {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const guard = fork(file, [], { cwd, env, execArgv: [], stdio: ['ignore', fd, fd, 'ipc'] });
    const abort = () => { if (guard.connected) guard.send({ cancel: true }); };
    signal.addEventListener('abort', abort, { once: true });
    let record;
    guard.on('message', value => { record = value; });
    guard.on('error', reject);
    guard.on('close', code => {
      signal.removeEventListener('abort', abort);
      if (code || !record) reject(Error('RUNNER_STOPPED: watchdog lost'));
      else accept(record);
    });
    guard.send({ call, wallMs: wallBudget(call, task), away, dir });
    if (signal.aborted) abort();
  });
}

if (process.argv[1] && resolve(process.argv[1]) === file && process.send) {
  const controller = new AbortController();
  for (const event of ['disconnect', 'SIGINT', 'SIGHUP', 'SIGTERM']) process.on(event, () => controller.abort());
  process.once('message', async options => {
    process.on('message', event => { if (event.cancel) controller.abort(); });
    try {
      const record = await supervise({ ...options, signal: controller.signal });
      if (options.dir && record.usage) {
        writeFileSync(join(options.dir, 'usage.json'), JSON.stringify(record.usage), { flag: 'wx', mode: 0o600 });
        if (options.call.args.includes('h2h-freefall')) addArmSpend(armDir(), record.usage.usd);
        addSpend(record.usage.usd);
      }
      if (process.connected) process.send(record);
    } finally { if (process.connected) process.disconnect(); }
  });
}
