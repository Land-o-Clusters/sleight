import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';

export const holdPaths = { sleight: '/tmp/sleight-hold', puddle: '/tmp/puddle-hold' };
const command = (run, file, args) => {
  const r = run(file, args, { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  return { raw: String(r.stdout || '').trim(), ...(r.error || r.status !== 0 ? { error: r.error?.code || `exit ${r.status}` } : {}) };
};
export function sample({ run = spawnSync, loads = loadavg, exists = existsSync } = {}) {
  const started = performance.now(), [one, five, fifteen] = loads();
  const memory = command(run, '/usr/bin/vm_stat', []);
  const pageSizeBytes = Number(/page size of (\d+) bytes/.exec(memory.raw)?.[1]);
  const pages = name => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(memory.raw)?.[1]);
  if (!memory.error && pageSizeBytes > 0 && Number.isFinite(pages('Pages free'))) {
    const total = ['Pages free', 'Pages active', 'Pages inactive', 'Pages speculative', 'Pages wired down', 'Pages occupied by compressor']
      .reduce((sum, key) => sum + (pages(key) || 0), 0);
    Object.assign(memory, { source: 'vm_stat', pageSizeBytes, freeBytes: pages('Pages free') * pageSizeBytes,
      activeBytes: pages('Pages active') * pageSizeBytes, compressedBytes: pages('Pages occupied by compressor') * pageSizeBytes,
      pressure: { source: 'vm_stat-derived', freePercentOfResidentPages: 100 * pages('Pages free') / total,
        compressedPercentOfResidentPages: 100 * (pages('Pages occupied by compressor') || 0) / total } });
  } else if (!memory.error) memory.error = 'unrecognized vm_stat';
  const thermal = command(run, '/usr/bin/pmset', ['-g', 'therm']);
  const count = pattern => {
    const value = command(run, '/usr/bin/pgrep', ['-f', pattern]);
    if (value.error && value.error !== 'exit 1') return { error: value.error };
    return value.raw.split(/\s+/).filter(p => /^\d+$/.test(p)).length;
  };
  return { at: new Date().toISOString(), loadAverage: { one, five, fifteen }, memory, thermal,
    holds: Object.fromEntries(Object.entries(holdPaths).map(([key, path]) => [key, exists(path)])), holdPaths,
    // Counts of live matching processes, including sleeping ones. No command lines are saved.
    processes: { codexExec: count('(^|/)codex( +[^ ]+)* +exec( |$)'),
      nodeTest: count('(^|/)node( +[^ ]+)* +--test( |$)') }, sampleWallMs: performance.now() - started };
}
const validTask = task => { if (!/^[A-Za-z0-9_-]+$/.test(task)) throw Error('Invalid observation task'); return task; };
// Missing or malformed observations stop queue advancement, never alter task grading.
export function missingTaskBoundaries(folder, tasks) {
  return tasks.filter(task => {
    try {
      const rows = readFileSync(join(folder, 'tasks', validTask(task), 'load.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      return rows.length < 2 || rows[0].phase !== 'start' || rows.at(-1).phase !== 'end' || rows.some(row => row.task !== task);
    } catch { return true; }
  });
}
export function monitor(folder, { sample: take = sample, interval = setInterval, clear = clearInterval, step = true,
  append = appendFileSync, makeDirectory = mkdirSync, onError = message => console.error(message) } = {}) {
  const tasks = new Set(); let closed = false;
  const report = (action, error) => {
    const row = { at: new Date().toISOString(), action, error: String(error.message || error) };
    try { append(join(folder, 'observation-errors.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 }); }
    catch { try { onError('Observation failed: ' + action + ': ' + row.error); } catch {} }
  };
  const safe = (action, fn) => { try { return fn(); } catch (error) { report(action, error); } };
  safe('create observation folder', () => makeDirectory(folder, { recursive: true, mode: 0o700 }));
  const write = (file, phase, row, extra = {}) => safe('write ' + phase + ' ' + file,
    () => append(file, JSON.stringify({ ...row, phase, ...extra }) + '\n', { mode: 0o600 }));
  const taskFile = task => join(folder, 'tasks', validTask(task), 'load.jsonl');
  const sampleAndWrite = (phase, extra = {}) => safe('sample ' + phase, () => {
    const row = take();
    if (step) write(join(folder, 'load.jsonl'), phase, row, extra);
    for (const task of tasks) write(taskFile(task), phase, row, { ...extra, task });
  });
  if (step) sampleAndWrite('start');
  const timer = interval(() => { if (step || tasks.size) sampleAndWrite('interval'); }, 30000);
  timer.unref?.();
  return {
    report,
    startTask(task) {
      validTask(task); if (closed) throw Error('Observation task after close');
      if (tasks.has(task)) throw Error('Duplicate observation task');
      tasks.add(task);
      safe('start task ' + task, () => {
        makeDirectory(join(folder, 'tasks', task), { recursive: true, mode: 0o700 });
        write(taskFile(task), 'start', take(), { task });
      });
    },
    endTask(task, outcome = 'finished') {
      if (!tasks.delete(task)) return;
      safe('end task ' + task, () => write(taskFile(task), 'end', take(), { task, outcome }));
    },
    close(outcome = 'finished') {
      if (closed) return; closed = true; clear(timer);
      for (const task of tasks) this.endTask(task, outcome);
      if (step) safe('end step', () => write(join(folder, 'load.jsonl'), 'end', take(), { outcome }));
    },
  };
}
export function taskObserver(config, dependencies) {
  const m = monitor(config.folder, { ...dependencies, step: false });
  const traceDirectory = task => {
    validTask(task);
    if (!config.tasks.includes(task)) throw Error('Unscheduled observation task');
    const dir = join(config.folder, 'tasks', task);
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (error) { m.report('trace directory ' + task, error); }
    return config.trace ? dir : '';
  };
  return Object.assign(m, { traceDirectory,
    tracePlan(plan, task) {
      const dir = traceDirectory(task);
      plan.env ||= {}; plan.env.SLEIGHT_TRACE = dir;
      for (const server of Object.values(plan.mcpConfig?.mcpServers || {})) {
        server.env ||= {};
        if (dir) server.env.SLEIGHT_TRACE = dir;
        else delete server.env.SLEIGHT_TRACE;
      }
    },
  });
}
let observer;
export function getObserver(file) {
  if (!observer) {
    observer = taskObserver(JSON.parse(readFileSync(file, 'utf8')));
    process.once('exit', () => observer.close('process-exit'));
  }
  return observer;
}
