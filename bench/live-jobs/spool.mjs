#!/usr/bin/env node
// Only the persistent host runs jobs. Submitters provide a closed, authenticated description.
import { spawn } from 'node:child_process';
import { constants, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir, loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { ENGINE_GROUPS, GROUPS, SUITE } from '../release-ab/v200/plan.mjs';

const ROOT = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
export const ID = /^[A-Za-z0-9_-]{1,100}$/;
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const put = (file, value) => {
  try { securePath(file, 0o600); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const staging = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  writeFileSync(staging, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(staging, file);
};
export function alive(pid) {
  if (!Number.isInteger(pid) || pid === 0) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
export function durableBank(bank) {
  const path = resolve(bank);
  let parent = path;
  while (!existsSync(parent)) parent = dirname(parent);
  const canonical = realpathSync(parent) + path.slice(parent.length);
  for (const temp of ['/tmp', '/private/tmp', '/var/tmp', realpathSync(tmpdir())])
    if (canonical === temp || canonical.startsWith(temp + sep)) throw Error('DURABLE_BANK_REQUIRED');
  return canonical;
}
export function hostPolicy(home = homedir()) {
  const state = join(home, 'Library', 'Application Support', 'sleight-live');
  return { state, spool: join(state, 'spool'), key: join(state, 'submit.key'), root: ROOT,
    trees: join(home, 'Projects', 'sleight-wt'), away: join(home, 'Projects', 'sleight-wt', 'ledger', 'vc', 'night', 'owner-away') };
}
function commonDirectory(tree) {
  const marker = join(tree, '.git'), stat = lstatSync(marker);
  if (stat.isSymbolicLink()) throw Error('INVALID_WORKTREE');
  if (stat.isDirectory()) return realpathSync(marker);
  const match = /^gitdir: (.+)\n?$/.exec(readFileSync(marker, 'utf8'));
  if (!stat.isFile() || !match) throw Error('INVALID_WORKTREE');
  const gitDir = realpathSync(resolve(tree, match[1]));
  if (resolve(readFileSync(join(gitDir, 'gitdir'), 'utf8').trim()) !== marker) throw Error('INVALID_WORKTREE');
  return realpathSync(resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim()));
}
function derivedBank(policy, id) {
  const bank = join(policy.state, 'banks', id);
  let parent = bank;
  while (!existsSync(parent)) parent = dirname(parent);
  if (realpathSync(parent) !== parent) throw Error('UNSAFE_BANK_PATH');
  return bank;
}
function securePath(file, mode, directory = false) {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()) ||
      (!directory && stat.nlink !== 1) || stat.uid !== process.getuid() || (stat.mode & 0o777) !== mode || realpathSync(file) !== resolve(file))
    throw Error('UNSAFE_FILE: ' + file);
  return stat;
}
export const secureFolder = folder => securePath(folder, 0o700, true);
function secureRead(file) {
  const before = securePath(file, 0o600), fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.uid !== process.getuid() || (opened.mode & 0o777) !== 0o600)
      throw Error('FILE_CHANGED');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
// Host startup alone creates the signing key; submit alone creates the spool.
export function initializeHost(policy = hostPolicy()) {
  mkdirSync(policy.state, { recursive: true, mode: 0o700 }); secureFolder(policy.state);
  try { writeFileSync(policy.key, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return hostKey(policy);
}
function hostKey(policy) {
  secureFolder(policy.state);
  const key = secureRead(policy.key);
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('INVALID_HOST_KEY');
  return key;
}
export function validate(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job) || typeof job.id !== 'string' || !ID.test(job.id) || !['e5', 'group', 'task', 'check'].includes(job.kind))
    throw Error('INVALID_JOB');
  const fields = { e5: ['skips'], group: ['group'], task: ['target', 'rounds'], check: ['tree'] };
  if (Object.keys(job).some(key => !['id', 'kind', ...fields[job.kind]].includes(key))) throw Error('UNKNOWN_JOB_FIELD');
  if (job.kind === 'check' && !/^[a-z0-9-]+-live$/.test(job.tree ?? '')) throw Error('INVALID_TREE');
  if (job.kind === 'group' && !GROUPS.includes(job.group)) throw Error('INVALID_GROUP');
  const validTarget = target => ENGINE_GROUPS.some(group => SUITE[group].some(task => target === `${group}/${task}`));
  if (job.kind === 'task' && (!validTarget(job.target) || !Number.isInteger(job.rounds) || job.rounds < 1 || job.rounds > 5)) throw Error('INVALID_TASK');
  if (job.kind === 'e5' && job.skips !== undefined) {
    if (!Array.isArray(job.skips)) throw Error('INVALID_SKIPS');
    const seen = new Set();
    for (const entry of job.skips) {
      if (!entry || Object.keys(entry).sort().join(',') !== 'reason,target' || !validTarget(entry.target) || seen.has(entry.target) ||
          typeof entry.reason !== 'string' || !entry.reason.trim() || entry.reason.length > 500 || /[\x00-\x1f]/.test(entry.reason)) throw Error('INVALID_SKIP');
      seen.add(entry.target);
    }
  }
  return job;
}
export function commandFor(job, { policy = hostPolicy(), durable = durableBank, resume = false } = {}) {
  validate(job);
  if (!existsSync(policy.away)) throw Error('OWNER_AWAY_REQUIRED');
  const bank = durable(derivedBank(policy, job.id)), common = ['--candidate-root', policy.root, '--owner-away-file', policy.away, '--out', bank, '--untimed'];
  if (resume) common.push('--resume');
  if (job.kind === 'check') {
    const cwd = join(policy.trees, job.tree);
    const stat = lstatSync(cwd);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(cwd) !== cwd || realpathSync(dirname(cwd)) !== realpathSync(policy.trees)) throw Error('INVALID_TREE');
    if (commonDirectory(cwd) !== commonDirectory(policy.repository ?? policy.root)) throw Error('INVALID_WORKTREE');
    return { lane: 'check', file: '/usr/bin/nice', args: ['-n', '20', '/bin/zsh', join(policy.root, 'bench/live-jobs/check.sh'), cwd], cwd: policy.root, bank };
  }
  if (job.kind === 'e5') {
    for (const entry of job.skips ?? []) common.push('--skip', entry.target, '--reason', entry.reason);
    return { lane: 'live', file: '/usr/bin/nice', args: ['-n', '20', process.execPath, join(policy.root, 'bench/release-ab/glide-smoke.mjs'), ...common], cwd: policy.root, bank };
  }
  return { lane: 'live', file: '/usr/bin/nice', args: ['-n', '20', process.execPath, join(policy.root, 'bench/live-jobs/sweep.mjs'),
    ...common, ...(job.kind === 'group' ? ['--group', job.group] : ['--target', job.target, '--rounds', String(job.rounds)])], cwd: policy.root, bank };
}
const signature = (body, key) => createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');
const sign = (body, key) => ({ body, signature: signature(body, key) });
function authenticate(envelope, key) {
  if (!envelope || typeof envelope.signature !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.signature) ||
      !timingSafeEqual(Buffer.from(envelope.signature, 'hex'), Buffer.from(signature(envelope.body, key), 'hex'))) throw Error('INVALID_SIGNATURE');
  return envelope.body;
}
function readJob(folder, name, key) {
  secureFolder(folder);
  const job = validate(authenticate(JSON.parse(secureRead(join(folder, name))), key));
  if (name !== job.id + '.job') throw Error('JOB_FILENAME_MISMATCH');
  return job;
}
export function submit(folder, job, { policy = hostPolicy() } = {}) {
  validate(job);
  const key = hostKey(policy);
  mkdirSync(folder, { recursive: true, mode: 0o700 }); secureFolder(folder);
  for (const suffix of ['job', 'running', 'done']) if (existsSync(join(folder, `${job.id}.${suffix}`))) throw Error('JOB_EXISTS');
  put(join(folder, job.id + '.job'), sign(job, key));
  return job.id;
}
export function runnerStatus(folder, now = Date.now()) {
  try { const heartbeat = read(join(folder, 'runner.alive')); return { ...heartbeat, reopen: now - heartbeat.atMs > 30000 }; }
  catch { return { reopen: true }; }
}
async function holdLock(file, busy = 'LOCK_BUSY') {
  try { securePath(file, 0o600); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const child = spawn('/usr/bin/python3', [join(ROOT, 'bench/live-jobs/hold-lock.py'), file], { stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise(accept => child.once('close', accept));
  try {
    await new Promise((accept, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('LOCK_HANDSHAKE_TIMEOUT')); }, 10000);
      const finish = error => { clearTimeout(timer); error ? reject(error) : accept(); };
      child.once('error', finish);
      child.once('close', code => { if (code !== 0) finish(Error(code === 73 ? busy : 'LOCK_HOST_FAILED')); });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; if (output.includes('LOCKED\n')) finish(); else if (output.includes('BUSY\n')) finish(Error(busy)); });
    });
  } catch (error) { child.stdin.end(); await closed; throw error; }
  return { record: value => child.stdin.write(JSON.stringify(value) + '\n'),
    async release() { child.stdin.end(); await closed; } };
}
export async function lockRunner(folder) {
  secureFolder(folder);
  const lock = await holdLock(spoolPath(folder, 'runner.lock'), 'RUNNER_ALREADY_ALIVE');
  return () => lock.release();
}
async function lockLive(policy, key) {
  const lock = await holdLock(join(policy.state, 'machine-live.lock'));
  const file = join(policy.state, 'machine-live.json');
  try {
    let record;
    try {
      record = authenticate(JSON.parse(secureRead(file)), key);
      if (!record || !ID.test(record.id ?? '') || !Number.isInteger(record.pid) || record.pid <= 0 ||
          !Number.isInteger(record.pgid) || record.pgid <= 0) throw Error('invalid machine record');
    } catch (error) {
      if (error.code !== 'ENOENT') throw Error('INVALID_MACHINE_LIVE_RECORD', { cause: error });
    }
    if (record && (alive(record.pid) || alive(-record.pgid))) throw Error('LOCK_BUSY');
    return { async release() { await lock.release(); }, record(value) { put(file, sign(value, key)); lock.record(value); } };
  } catch (error) { await lock.release(); throw error; }
}
function rejectFile(folder, name, reason) {
  secureFolder(folder);
  if (!name || name.includes('/') || name === '.' || name === '..') throw Error('UNSAFE_REJECTED_NAME');
  const rejected = join(folder, 'rejected');
  mkdirSync(rejected, { mode: 0o700, recursive: true }); secureFolder(rejected);
  const token = name + '.' + randomBytes(8).toString('hex');
  // Rename the entry itself, including a refused symlink, without opening its target.
  renameSync(join(folder, name), join(rejected, token));
  put(join(rejected, token + '.reason.json'), { name, status: 'REFUSED', reason, at: new Date().toISOString() });
}
// Only direct children of the verified spool may be read, replaced or archived.
export function spoolPath(folder, name) {
  secureFolder(folder);
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === '.' || name === '..' || dirname(resolve(folder, name)) !== realpathSync(folder))
    throw Error('UNSAFE_SPOOL_PATH');
  const file = join(folder, name);
  try { securePath(file, 0o600); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return file;
}
function runningRecord(folder, name, key) {
  const record = authenticate(JSON.parse(secureRead(spoolPath(folder, name))), key);
  if (typeof record.id !== 'string' || !ID.test(record.id)) throw Error('INVALID_RUNNING_ID');
  if (name !== record.id + '.running') throw Error('RUNNING_FILENAME_MISMATCH');
  const job = readJob(folder, record.id + '.job', key);
  if (Object.keys(job).some(field => JSON.stringify(record[field]) !== JSON.stringify(job[field])) ||
      record.lane !== (job.kind === 'check' ? 'check' : 'live') ||
      !Number.isInteger(record.pid) || record.pid <= 0 || !Number.isInteger(record.pgid) || record.pgid <= 0) throw Error('INVALID_RUNNING_RECORD');
  return record;
}
export function recover(folder, { alive: living = alive, excludeIds = [], policy = hostPolicy(), onInvalid } = {}) {
  secureFolder(folder);
  const key = hostKey(policy), recovered = [];
  for (const name of readdirSync(folder).filter(name => name.endsWith('.running'))) {
    try {
    const record = runningRecord(folder, name, key);
    const file = spoolPath(folder, name);
    if (excludeIds.includes(record.id)) continue;
    if (living(record.pid) || living(-record.pgid)) continue;
    const done = spoolPath(folder, record.id + '.done');
    const bank = derivedBank(policy, record.id);
    let summary;
    try { summary = read(join(bank, 'summary.json')); } catch {}
    const finished = summary && summary.notRun === 0 && summary.stopped === null;
    put(done, { ...record, status: finished ? 'finished' : 'STOPPED runner-died', recovered: true, endedAt: new Date().toISOString() });
    renameSync(file, spoolPath(folder, name + `.dead-${Date.now()}`));
    if (!finished && record.kind !== 'check' && existsSync(join(bank, 'bank.json'))) {
      renameSync(done, spoolPath(folder, record.id + `.stopped-${Date.now()}`));
    }
    recovered.push(record.id);
    } catch (error) { if (!onInvalid) throw error; onInvalid(name, error.message); }
  }
  return recovered;
}
export async function runSpool(folder, { once = false, signal, pollMs = 250, heartbeatMs = 10000,
  durable = durableBank, launch = spawn, policy = hostPolicy(), report = console.error } = {}) {
  secureFolder(folder);
  const key = hostKey(policy), unlock = await lockRunner(folder), active = new Map();
  const onInvalid = (name, reason) => {
    rejectFile(folder, name, reason);
    if (name.endsWith('.running')) {
      const job = name.slice(0, -8) + '.job';
      if (existsSync(join(folder, job))) rejectFile(folder, job, 'running record refused: ' + reason);
    }
  };
  const heartbeat = () => put(join(folder, 'runner.alive'), { pid: process.pid, atMs: Date.now(),
    at: new Date().toISOString(), load: loadavg(), jobs: [...active.values()].map(entry => entry.record) });
  let timer, reportedMachineError = false;
  try {
    recover(folder, { policy, onInvalid }); heartbeat(); timer = setInterval(heartbeat, heartbeatMs);
    do {
      recover(folder, { policy, onInvalid, excludeIds: [...active.values()].map(entry => entry.record.id) });
      for (const [lane, entry] of active) if (entry.closed && !alive(-entry.record.pgid)) {
        const file = spoolPath(folder, entry.record.id + '.done');
        put(file, { ...read(file), groupClean: true, status: 'finished' });
        rmSync(join(folder, entry.record.id + '.running'), { force: true }); await entry.liveLock?.release(); rmSync(entry.config, { recursive: true, force: true }); active.delete(lane);
      }
      const retained = readdirSync(folder).filter(name => name.endsWith('.running')).map(name => runningRecord(folder, name, key));
      for (const name of readdirSync(folder).filter(name => name.endsWith('.job')).sort()) {
        let job, command;
        try { job = readJob(folder, name, key); spoolPath(folder, job.id + '.done'); spoolPath(folder, job.id + '.running'); }
        catch (error) { onInvalid(name, error.message); continue; }
        if (active.has((job.kind === 'check' ? 'check' : 'live')) || retained.some(record => record.lane === (job.kind === 'check' ? 'check' : 'live')) || existsSync(spoolPath(folder, job.id + '.done')) || existsSync(join(folder, job.id + '.running'))) continue;
        try { command = commandFor(job, { policy, durable, resume: existsSync(join(derivedBank(policy, job.id), 'bank.json')) }); }
        catch (error) {
          if (error.message === 'OWNER_AWAY_REQUIRED') continue;
          onInvalid(name, error.message); continue;
        }
        let liveLock;
        if (command.lane === 'live') {
          try {
            liveLock = await lockLive(policy, key);
            reportedMachineError = false;
          } catch (error) {
            if (error.message === 'LOCK_BUSY') continue;
            if (error.message !== 'INVALID_MACHINE_LIVE_RECORD') throw error;
            if (!reportedMachineError) report(error.message);
            reportedMachineError = true;
            continue;
          }
        }
        let fd, config, child;
        try {
          fd = openSync(spoolPath(folder, job.id + '.log'), constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
          config = mkdtempSync(join(tmpdir(), 'lane-claude-'));
          child = launch(command.file, command.args, { cwd: command.cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: config },
          detached: true, stdio: ['ignore', fd, fd] }); }
        catch (error) { await liveLock?.release(); if (config) rmSync(config, { recursive: true, force: true }); onInvalid(name, error.message); continue; }
        finally { if (fd !== undefined) closeSync(fd); }
        const record = { ...job, lane: command.lane, pid: child.pid, pgid: child.pid, runnerPid: process.pid, startedAt: new Date().toISOString() };
        const running = spoolPath(folder, job.id + '.running');
        put(running, sign(record, key)); liveLock?.record(record);
        const finished = new Promise(accept => {
          let error;
          child.once('error', failure => { error = failure.message; });
          child.once('close', async (code, signal) => {
            // A descendant can outlive the script. Retain its running receipt and lane until recovery proves it gone.
            const groupClean = !alive(-record.pgid);
            const entry = active.get((job.kind === 'check' ? 'check' : 'live')); if (entry) entry.closed = !groupClean;
            put(spoolPath(folder, job.id + '.done'), { ...record, code, signal, error, groupClean,
              status: groupClean ? 'finished' : 'STOPPED group-uncollected', endedAt: new Date().toISOString() });
            if (groupClean) { await liveLock?.release(); rmSync(running); rmSync(config, { recursive: true, force: true }); active.delete((job.kind === 'check' ? 'check' : 'live')); }
            accept();
          });
        });
        active.set((job.kind === 'check' ? 'check' : 'live'), { record, child, finished, liveLock, config }); heartbeat();
      }
      if (once && active.size === 0) break;
      if (signal?.aborted) {
        // Closing the host does not send input or signals to jobs. Recovery owns their receipts on restart.
        for (const { child } of active.values()) child.unref();
        break;
      }
      await sleep(pollMs);
    } while (true);
  } finally { clearInterval(timer); heartbeat(); await unlock(); }
}
export async function main(argv) {
  const [action, ...args] = argv, policy = hostPolicy();
  if (action === 'run' && !args.length) {
    initializeHost(policy);
    while (!existsSync(policy.spool)) await sleep(250);
    return runSpool(policy.spool, { policy });
  }
  if (action === 'status' && !args.length) { console.log(JSON.stringify(runnerStatus(policy.spool))); return; }
  if (action === 'submit' && args.length === 1) { console.log(submit(policy.spool, read(args[0]), { policy })); return; }
  throw Error('Use run|status|submit JOB.json');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2; });
