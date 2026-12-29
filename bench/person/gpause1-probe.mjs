import { mkdtemp, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2), dry = args.includes('--dry-run'), selftest = args.includes('--selftest');
const away = args[args.indexOf('--owner-away-file') + 1];
if (!selftest && (!args.includes('--owner-away-file') || !away)) throw Error('OWNER_AWAY_FILE_REQUIRED');
if (!selftest && !dry) await access(away);
const plan = { windows: 0, screenshots: 0, posts: selftest ? 0 : 4, target: 'owned scratch child only', listen: 'preflight only' };
if (dry) { process.stdout.write(JSON.stringify(plan) + '\n'); process.exit(0); }
if (!selftest) {
  try { await access('/tmp/sleight-hold'); throw Error('HOLD_ACTIVE'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
const root = await mkdtemp(join(tmpdir(), 'sleight-gpause1-probe-'));
const binary = join(root, 'probe');
const run = (file, argv, timeoutMs = 120000) => new Promise((resolve, reject) => {
  const child = spawn(file, argv, { stdio: ['ignore', 'pipe', 'inherit'] });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  let stdout = ''; child.stdout.on('data', chunk => { stdout += chunk; });
  child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(Error(`probe exit ${code}`)); });
});
let scratch;
let stopping = false;
const stop = () => { stopping = true; };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
try {
  await run('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'),
    join(dirname(fileURLToPath(import.meta.url)), 'gpause1-probe.swift'), '-o', binary]);
  if (selftest) process.stdout.write(await run(binary, ['--selftest']));
  else {
    if (stopping) throw Error('PROBE_CANCELLED');
    scratch = spawn(binary, ['--scratch'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('SCRATCH_READY_TIMEOUT')), 5000);
      scratch.once('error', error => { clearTimeout(timer); reject(error); }); scratch.stdout.once('data', bytes => { clearTimeout(timer); resolve(JSON.parse(bytes)); });
    });
    if (ready.scratch !== scratch.pid) throw Error('SCRATCH_IDENTITY_CHANGED');
    await access(away);
    if (stopping) throw Error('PROBE_CANCELLED');
    process.stdout.write(await run(binary, ['--target', String(scratch.pid)]));
  }
} finally {
  if (scratch) {
    if (scratch.exitCode === null) {
      const timer = setTimeout(() => scratch.kill('SIGKILL'), 2000);
      const exit = new Promise(resolve => scratch.once('exit', resolve));
      scratch.stdin.end('stop\n'); await exit; clearTimeout(timer);
    }
  }
  await rm(root, { recursive: true, force: true });
  process.off('SIGINT', stop); process.off('SIGTERM', stop);
}
