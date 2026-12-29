// npm run check:staged -- --output result.json [--shard 1/3] [--concurrency 3]
// npm run check:staged -- --output all.json --merge one.json two.json three.json
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { checkConcurrency, checkShard, routeReplayJobs, testSchedule, tierFiles } from './test-tiers.mjs';

const names = ['temp-sweep', 'npm test', 'npm run validate', 'npm run test:mod'];
const counts = ['tests', 'pass', 'fail', 'skipped', 'cancelled'];
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const capture = (command, args) => execFileSync(command, args,
  { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).trim();

function machine() {
  const cores = cpus();
  return { cpu: cores[0].model, cores: cores.length, memoryBytes: totalmem(), platform: platform(), release: release(),
    macOS: platform() === 'darwin' ? capture('/usr/bin/sw_vers', ['-productVersion']) : null };
}

async function run(name, command, args) {
  const start = performance.now();
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  let tail = '', error, file, firstError;
  const failures = new Map();
  // Claude's mod runner prints Bun output, not Node test events.
  if (name === 'npm run test:mod') for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on('line', raw => {
      const line = stripVTControlCharacters(raw).trim();
      tail = (tail + line + '\n').slice(-8192);
      if (/^tests\/.*\.test\.\w+:$/.test(line)) { file = 'plugins/sleight/' + line.slice(0, -1); firstError = undefined; }
      if (/^(?:\w*Error|error):/.test(line)) firstError ??= line;
      if (file && line.startsWith('(fail)') && !failures.has(file)) failures.set(file, firstError ?? line);
    });
  }
  child.on('error', e => { error = e.message; });
  return new Promise(resolve => child.on('close', (code, signal) => {
    const stage = { name, exitCode: code ?? 1, signal, durationMs: Math.round(performance.now() - start),
      totals: null, failures: Array.from(failures, ([file, error]) => ({ file, error })) };
    if (error) stage.error = error;
    if (name === 'npm run test:mod') {
      const summary = tail.match(/(\d+) pass\s+(?:(\d+) skip\s+)?(\d+) fail\s+(?:\d+ expect\(\) calls\s+)?Ran (\d+) tests?/);
      if (summary) stage.totals = { tests: +summary[4], pass: +summary[1], fail: +summary[3], skipped: +(summary[2] ?? 0), cancelled: 0 };
    }
    resolve(stage);
  }));
}

function checkCoverage(stage, expected) {
  const actual = new Set(stage.files);
  if (stage.files.length !== expected.length || actual.size !== expected.length || expected.some(file => !actual.has(file)))
    throw Error('check file coverage differs from schedule');
  if (!counts.every(key => Number.isSafeInteger(stage.totals?.[key]) && stage.totals[key] >= 0))
    throw Error('incomplete Node totals');
}

function passed(stages) {
  return stages.every(s => s.exitCode === 0 && !s.signal && !s.error && !s.failures.length && !s.totals?.fail && !s.totals?.cancelled);
}

async function staged(commit, files, shard, concurrency) {
  const expected = checkShard(files, shard);
  const hold = await run('wait-hold', 'scripts/wait-hold.sh', []);
  if (hold.exitCode) throw Error('hold wait failed, no stages started');
  const dir = mkdtempSync(join(tmpdir(), 'sleight-staged-'));
  try {
    const report = join(dir, 'node.json');
    const stages = [await run(names[0], process.execPath, ['scripts/temp-sweep.mjs'])];
    const tests = await run(names[1], 'npm', ['test', '--', ...(shard ? ['--check-shard=' + shard] : []),
      '--check-concurrency=' + concurrency, '--test-reporter=spec', '--test-reporter-destination=stdout',
      '--test-reporter=' + new URL('./lib/full-check-report.mjs', import.meta.url).href,
      '--test-reporter-destination=' + report]);
    try {
      Object.assign(tests, read(report));
      checkCoverage(tests, expected);
    } catch (error) { tests.error ??= error.message; }
    stages.push(tests, await run(names[2], 'npm', ['run', 'validate']), await run(names[3], 'npm', ['run', 'test:mod']));
    return { commit, machine: machine(), shard, concurrency, stages, ok: passed(stages) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function merge(summaries, commit, files) {
  if (!summaries.length) throw Error('missing shards');
  const { concurrency } = summaries[0];
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 12)
    throw Error('missing or invalid shard concurrency');
  const seen = new Set();
  const totals = Object.fromEntries(counts.map(key => [key, 0]));
  for (const { shard, stages, commit: sha, concurrency: workers } of summaries) {
    if (workers !== concurrency) throw Error('different shard concurrency');
    if (commit !== sha) throw Error('different commit');
    if (typeof shard !== 'string' || !shard.endsWith('/' + summaries.length)) throw Error('missing or inconsistent shards');
    if (seen.has(shard)) throw Error('repeated shard ' + shard);
    seen.add(shard);
    if (stages.length !== names.length || !names.every((name, i) => stages[i]?.name === name && Number.isInteger(stages[i].exitCode)))
      throw Error('incomplete stages');
    checkCoverage(stages[1], checkShard(files, shard));
    for (const key of counts) totals[key] += stages[1].totals[key];
  }
  return { commit, concurrency, totals, shards: summaries, ok: summaries.every(s => passed(s.stages)) };
}

async function main() {
  const { values: { output, shard, merge: combine, concurrency }, positionals } = parseArgs({ allowPositionals: true,
    options: { output: { type: 'string' }, shard: { type: 'string' }, merge: { type: 'boolean' },
      concurrency: { type: 'string', multiple: true } } });
  if (!output || (combine ? shard !== undefined || concurrency || !positionals.length : positionals.length || concurrency?.length > 1))
    throw Error('use --output FILE [--shard i/n] [--concurrency N] or --output FILE --merge FILE ...');
  const workers = concurrency && checkConcurrency(concurrency[0]);
  const commit = capture('/usr/bin/git', ['rev-parse', 'HEAD']);
  const schedule = testSchedule('check', tierFiles('check', process.cwd()));
  const files = routeReplayJobs(schedule.files);
  const summary = combine ? merge(positionals.map(read), commit, files)
    : await staged(commit, files, shard, workers ?? schedule.concurrency);
  writeFileSync(output, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
  if (!summary.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
