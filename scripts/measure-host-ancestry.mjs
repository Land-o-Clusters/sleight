// Headless GLR1H2 timing. This script owns and reaps only its CPU workers.
// Run with nice 20 and a throwaway Claude config. No app or UI is used.
import { spawn, execFileSync } from 'node:child_process';
import { cpus, homedir, loadavg } from 'node:os';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';
import { macProcessAncestry as after } from '../plugins/sleight/lib/mac-safety.mjs';

if (process.argv[2] === '--cpu-load-worker') {
  let stop = false;
  process.on('message', () => { stop = true; });
  process.on('disconnect', () => { stop = true; });
  process.send({ ready: true });
  const spin = () => {
    if (stop) { process.disconnect(); return; }
    const until = performance.now() + 50;
    while (performance.now() < until) Math.sqrt(Math.random());
    setImmediate(spin);
  };
  spin();
} else {
  const baselineUrl = new URL(`../plugins/sleight/lib/mac-safety.glr1h-before-${process.pid}.mjs`, import.meta.url);
  writeFileSync(baselineUrl, execFileSync('/usr/bin/git', ['show', 'bd1fb6905e0e71fe0cdeb19efd94be7329341643:plugins/sleight/lib/mac-safety.mjs'],
    { timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }), { flag: 'wx' });
  let before;
  try { ({ macProcessAncestry: before } = await import(baselineUrl)); }
  finally { unlinkSync(baselineUrl); }
  // The Codex lane was reparented to launchd. Read only PID, parent and kernel
  // command paths to find an existing native Claude Code session for comparison.
  let targetPid = process.pid;
  if (process.argv[2] === '--existing-claude') {
    const table = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,comm='],
      { timeout: 3000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const candidates = table.split('\n').map(line => /^\s*([1-9][0-9]*)\s+[0-9]+\s+(.+)$/.exec(line))
      .filter(row => row && /\/(?:\.local\/share\/claude\/versions\/[^/]+|claude\.app\/Contents\/MacOS\/claude)$/.test(row[2]));
    if (!candidates.length) throw Error('no existing native Claude Code process');
    targetPid = Number(candidates[0][1]);
  }
  const workers = [], exits = [];
  let interrupted = false;
  process.on('SIGINT', () => { interrupted = true; });
  const output = { deadlineMs: 3000, samplesPerVersionPerCondition: 20, cores: cpus().length,
    pid: process.pid, targetPid, shellParent: process.ppid, priority: 'nice 20', conditions: [] };
  const measure = condition => {
    const rows = [], samples = { before: [], after: [] };
    for (let sample = 0; sample < 20; sample++) {
      // Alternate order to reduce systematic warmup bias.
      for (const name of sample % 2 ? ['after', 'before'] : ['before', 'after']) {
        if (interrupted) throw Error('interrupted');
        let spawns = 0, chain, error;
        const began = performance.now();
        try {
          chain = ({ before, after })[name]({ pid: targetPid, run(file, args, options) {
            spawns++;
            return execFileSync(file, args, { ...options, timeout: options.timeout, killSignal: 'SIGKILL' });
          } });
        } catch (failure) { error = { message: failure.message, code: failure.code }; }
        const durationMs = performance.now() - began;
        samples[name].push({ durationMs, spawns, ...error ? { error } : {} });
        if (chain && !rows.length) rows.push(...chain.map(row => ({ ...row, path: row.path.replace(homedir(), '~') })));
      }
    }
    const summary = Object.fromEntries(Object.entries(samples).map(([name, values]) => {
      const times = values.map(row => row.durationMs).sort((a, b) => a - b);
      return [name, { medianMs: (times[9] + times[10]) / 2, maxMs: times.at(-1),
        failures: values.filter(row => row.error).length, spawnCounts: [...new Set(values.map(row => row.spawns))] }];
    }));
    output.conditions.push({ condition, load: loadavg(), rows, samples, summary });
  };
  try {
    measure('idle');
    for (let core = 0; core < cpus().length; core++) {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--cpu-load-worker'],
        { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      workers.push(child); exits.push(once(child, 'exit'));
    }
    await Promise.all(workers.map(child => once(child, 'message')));
    await delay(250);
    measure('all-core CPU load');
  } finally {
    for (const child of workers) if (child.connected) child.send({ stop: true });
    let timer;
    try {
      await Promise.race([Promise.all(exits), new Promise(resolve => {
        timer = setTimeout(() => { for (const child of workers) if (child.exitCode === null) child.kill('SIGKILL'); resolve(); }, 3000);
      })]);
      await Promise.all(exits);
    } finally { clearTimeout(timer); }
    output.workers = workers.map(child => ({ pid: child.pid, exitCode: child.exitCode, signal: child.signalCode }));
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
  }
}
