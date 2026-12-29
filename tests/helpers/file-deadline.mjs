// node --test global setup runs in the scheduler. Keep Node's file queue, reporters and
// child pipes intact. A timer inside the test can't interrupt a synchronous fixture.
import { ChildProcess, execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';

// V5 tier2/3, summed top-level test times per file. Allow 5 min through 200 s
// (RT19B measured 100 s), 15 through 600 s, 20 through 800 s and 30 for CA1 (1286 s).
const slow = new Set([
  'gbr3-keys', 'gds1-case16', 'gds1-label-fault', 'ggate-core', 'ggconvA-route-replay',
  'gkb1', 'gkf1-focus-frontmost', 'gkw2', 'gmd1b-menu-cleanup', 'gnt4-menu-stop',
  'gnt4-panels', 'gnt4b-recovery-native', 'gsp4b-drag-safety', 'gsp4c-drag-safety',
  'gwc1-web-controls', 'gwc1c-pointer', 'gwk2-descendant', 'gxw1-cross-window-text-move',
  'hand-producer-contract', 'hand-ring', 'hand-sprite', 'hand-stage-stateful',
  'mac-driver-keys-background', 'mac-driver-keys-clipboard', 'mac-driver-pointer',
  'mac-driver-renderer', 'mac-driver-semantic', 'mac-driver-strict-model',
]);
const longest = new Set(['gnt2-menu-belief', 'hand-stage', 'mac-driver-pointer-core']);
// About 1.5 times the slowest complete uncached cloud run (145 s). The three
// files now share a single optimized measurement host within a test tier.
const castRigs = new Set(['character-rig-cast4-native', 'character-rig-humans', 'character-rig-engineers']);
// tc3 split ggconvA-route-replay into one job file per harness. Each keeps the entry's limit: in V6's full check the
// jobs took 434.3 s (gbr3-keys), 394.9 s (gtf15), 284.8 s (gkb2b) and over 300 s (gsel9, ended at 300).
const slowDirs = new Set(['ggconvA-jobs']);

export function deadlineSeconds(file, override) {
  if (override !== undefined) {
    const seconds = Number(override);
    if (!(seconds * 1000 >= 1 && seconds * 1000 <= 0x7fffffff)) throw Error('invalid TEST_FILE_DEADLINE_S');
    return seconds;
  }
  const name = basename(file, '.test.mjs');
  if (castRigs.has(name)) return 220;
  return name === 'hand-area-protection' ? 1800 : longest.has(name) ? 1200
    : slow.has(name) || slowDirs.has(basename(dirname(file))) ? 900 : 300;
}

const groups = process.platform !== 'win32';
export const survivors = [];

// The scheduler owns the detached group. Never collect command lines for other groups.
function snapshotGroup(file, pgid) {
  try {
    process.kill(-pgid, 0);
    const ps = args => execFileSync('/bin/ps', args, {
      encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 1 << 20,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    // On Linux -g selects a session, not a process group. Select by numeric PID
    // there and recheck the group in the result before retaining any row.
    let select = ['-g', String(pgid)];
    if (process.platform !== 'darwin') {
      const ids = ps(['-eo', 'pid=,pgid=']).trim().split('\n')
        .map(line => line.trim().split(/\s+/)).filter(([, group]) => Number(group) === pgid);
      if (!ids.length) return;
      select = ['-p', ids.map(([pid]) => pid).join(',')];
    }
    for (const line of ps(['-ww', '-o', 'pid=,ppid=,pgid=,etime=,command=', ...select]).split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
      if (!match || Number(match[3]) !== pgid || Number(match[1]) === pgid) continue;
      const row = { file, pgid, pid: Number(match[1]), ppid: Number(match[2]), elapsed: match[4], command: match[5] };
      survivors.push(row);
      console.error('file survivor: ' + JSON.stringify(row));
    }
  } catch { /* The group may already be gone. Diagnostics must never interrupt cleanup. */ }
}

function stop(child) {
  try {
    if (groups) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') {
      process.exitCode = 1;
      console.error(`file cleanup unconfirmed for pid ${child.pid}: ${error.message}`);
    }
    return false;
  }
}

export function globalSetup() {
  const spawn = ChildProcess.prototype.spawn;
  const active = new Set();
  const cleanup = () => { for (const child of active) stop(child); };
  process.on('exit', cleanup);
  ChildProcess.prototype.spawn = function supervise(options) {
    const file = options.args.at(-1);
    if (options.file !== process.execPath || !file.endsWith('.test.mjs')) return spawn.call(this, options);
    const seconds = deadlineSeconds(file, process.env.TEST_FILE_DEADLINE_S);
    const started = performance.now();
    const result = spawn.call(this, { ...options, detached: groups });
    if (!this.pid) return result;
    active.add(this);
    let drain;
    const timer = setTimeout(() => {
      console.error(`file deadline: ${file} ran past ${seconds} s`);
      process.exitCode = 1;
      if (active.delete(this)) stop(this);
      // Even an escaped writer mustn't hold the runner's EOF wait open.
      drain = setTimeout(() => {
        this.stdout?.destroy();
        this.stderr?.destroy();
      }, 1000).unref();
    }, seconds * 1000 - (performance.now() - started)).unref();
    this.once('exit', code => {
      // Collect the owned group immediately, before inherited pipes close.
      // Never signal a stale pid from the later pipe deadline.
      if (!active.delete(this) || !groups) return;
      snapshotGroup(file, this.pid);
      if (stop(this) && code === 0) {
        console.error(`file cleanup: ${file} left a running descendant`);
        process.exitCode = 1;
      }
    });
    this.once('close', () => { clearTimeout(timer); clearTimeout(drain); });
    return result;
  };
}
