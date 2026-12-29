// Test tiers (TSA2, owner-approved 2026-11-10). `check` runs every suite file except the bench and harness files
// listed in tests/tiers/bench.txt, which run in `bench`. `fast` is `check` without tests/tiers/full-only.txt, the
// files outside the pinned must-run-fast.txt list. A new file lands in `check` and `fast` until a list names it.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeFiles, mergeScope } from './lib/merge-plan.mjs';

export const DIRECTORIES = ['tests', 'tests/atlas', 'bench/native-path/test', 'bench/direct-native/test'];
export const CONCURRENCY = 4;
export const TIERS = ['check', 'bench', 'fast', 'safety', 'merge'];
const ROOT = fileURLToPath(new URL('../', import.meta.url));

// The long native files otherwise cluster under g*, hand-* and mac-driver-*.
// Put the existing two-mode replay typecheck first, start the longest jobs
// early and spread the rest reproducibly, including newly discovered files.
const early = [
  'tests/ggconvc-typecheck.test.mjs', 'tests/hand-area-protection.test.mjs',
  'tests/gnt2-menu-belief.test.mjs', 'tests/gmd1b-menu-cleanup.test.mjs',
  'tests/gnt4-panels.test.mjs', 'tests/gnt4b-recovery-native.test.mjs',
];

export function testSchedule(tier, files, platform = process.platform, cpus = availableParallelism()) {
  if (!['check', 'merge'].includes(tier) || platform !== 'darwin') return { files, concurrency: CONCURRENCY };
  // Two extra slots for files waiting on the shared AppKit launch lock.
  const concurrency = Math.max(CONCURRENCY, Math.min(cpus + 2, 12));
  const ranked = files.map(file => {
    const index = early.indexOf(file);
    return { file, rank: index < 0 ? createHash('sha256').update(file).digest().readUInt32BE() : index - early.length };
  });
  return { concurrency, files: ranked.sort((a, b) => a.rank - b.rank).map(row => row.file) };
}

// NODE_TEST_SWIFT_CENSUS_ROOT adds the Swift compile metrics preload (tc1). The per-file deadline is a global setup
// (testRunnerArgs, tf1), so it isn't a preload here.
export function testProcessOptions(options, env = process.env) {
  const metrics = env.NODE_TEST_SWIFT_CENSUS_ROOT && '--import=' + new URL('../tests/fixtures/swift-compile-metrics.mjs', import.meta.url).href;
  return [options, metrics, '--import=' + new URL('../tests/helpers/native-launch-preload.mjs', import.meta.url).href]
    .filter(Boolean).join(' ');
}

export function testRunnerArgs(files, concurrency, extra = []) {
  if (extra.some(arg => /^--(?:experimental-)?test-(?:isolation|global-setup)(?:=|$)/.test(arg)))
    throw Error('tier runs require supervised, isolated test files');
  const setup = fileURLToPath(new URL('../tests/helpers/file-deadline.mjs', import.meta.url));
  return ['--test', `--test-concurrency=${concurrency}`, `--test-global-setup=${setup}`, ...extra, ...files];
}

// Compilation staging (including the shared conformance source) dies with this
// run. Only the reviewed offline fixtures have a persistent, per-user bank.
export function testSwiftEnvironment(root, bank = join(tmpdir(), 'sleight-offline-fixtures-v1')) {
  return { NODE_TEST_SWIFT_CACHE_ROOT: root, NODE_TEST_SWIFT_FIXTURE_BANK: bank };
}

export function suiteFiles(root = ROOT) {
  const files = new Set();
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name.endsWith('.test.mjs')) files.add(file);
    }
  }
  for (const dir of DIRECTORIES) visit(dir);
  return [...files];
}

export function readTierList(name, root = ROOT) {
  return readFileSync(join(root, 'tests/tiers', name), 'utf8').split('\n')
    .map(line => line.replace(/#.*/, '').trim().split(/\s+/)[0]).filter(Boolean);
}

export function tierFiles(tier, root = ROOT, scope) {
  if (!TIERS.includes(tier)) throw Error(`unknown test tier: ${tier}`);
  const all = suiteFiles(root), known = new Set(all);
  if (tier === 'safety') {
    const safety = readTierList('safety.txt', root);
    if (!safety.length) throw Error('safety tier has no test files');
    if (new Set(safety).size !== safety.length) throw Error('safety tier repeats a test file');
    for (const file of safety) if (!known.has(file)) throw Error(`safety tier names a missing test file: ${file}`);
    return safety;
  }
  const bench = new Set(readTierList('bench.txt', root)), slow = new Set(readTierList('full-only.txt', root));
  for (const file of [...bench, ...slow]) if (!known.has(file)) throw Error(`tier list names a missing test file: ${file}`);
  if (tier === 'bench') return all.filter(file => bench.has(file));
  const check = all.filter(file => !bench.has(file));
  if (tier === 'merge') return mergeFiles(root, readTierList('merge.txt', root),
    tierFiles('safety', root), new Set(check), scope ?? mergeScope(root));
  return tier === 'check' ? check : check.filter(file => !slow.has(file));
}

function tierRun([tier, ...extra]) {
  const recording = !!process.env.SLEIGHT_TIER_REPORT;
  if (tier === 'merge' && !recording) throw Error('use npm run check:merge');
  if (recording && extra.length) throw Error('qualification requires whole files');
  const selected = recording && tier === 'bench' ? nightlyFiles(tier) : tierFiles(tier);
  if (recording) extra.push('--test-reporter=' + new URL('./lib/merge-report.mjs', import.meta.url).href);
  return { tier, extra, ...testSchedule(tier, selected) };
}

// The release bank's workspace guard lives outside the usual test directories.
// Include this offline witness in the nightly comparison, without changing npm test.
export function nightlyFiles(tier) {
  const files = tierFiles(tier);
  return tier === 'bench' ? [...files, 'bench/release-ab/paths.test.mjs'] : files;
}

// Split only after tier selection. Each replay occupies one normal worker
// slot, including the long row editor. These .test.mjs entries outside suite
// discovery keep the file deadline. Filtered runs stay on the direct entry.
export function routeReplayJobs(files, platform = process.platform, env = process.env) {
  const entry = 'tests/ggconvA-route-replay.test.mjs';
  if (platform !== 'darwin' || env.GGCONVA_ROUTE_ONLY || !files.includes(entry)) return files;
  // strip1m made gbr3-keys a recorded replay with no gate route (int2 b1e67b66c), so its job is gone.
  const jobs = ['gsel9-closed-select'];
  return files.flatMap(file => file === entry ? jobs.map(name => `scripts/ggconvA-jobs/${name}.test.mjs`) : [file]);
}

// Deal the ranked, replay-routed jobs round-robin so the slow starters spread
// across machines. Never pass an empty list to Node (it would rediscover tests).
export function checkShard(files, shard) {
  if (shard === undefined) return files;
  const [index, count] = /^[1-9]\d*\/[1-9]\d*$/.test(shard) ? shard.split('/').map(Number) : [];
  if (!index || index > count || count > files.length) throw Error('invalid check shard: ' + shard);
  return files.filter((_, i) => i % count === index - 1);
}

export function checkConcurrency(value) {
  if (typeof value !== 'string' || !/^(?:[1-9]|1[0-2])$/.test(value))
    throw Error('invalid concurrency: expected an integer from 1 to 12');
  return Number(value);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { tier, extra, files: selection, concurrency } = tierRun(process.argv.slice(2));
  // Qualification runs (SLEIGHT_TIER_REPORT) keep the direct entry: tests/tiers/refusals.mjs names the four replays as
  // cases of tests/ggconvA-route-replay.test.mjs, and the merge reporter keys witnesses by file.
  const routed = process.env.SLEIGHT_TIER_REPORT ? selection : routeReplayJobs(selection);
  const shard = tier === 'check' && extra[0]?.startsWith('--check-shard=') ? extra.shift().slice('--check-shard='.length) : undefined;
  const files = checkShard(routed, shard);
  const workers = tier === 'check' && extra[0]?.startsWith('--check-concurrency=')
    ? checkConcurrency(extra.shift().slice('--check-concurrency='.length)) : concurrency;
  const args = testRunnerArgs(files, workers, extra);
  const swiftCache = mkdtempSync(join(tmpdir(), 'sleight-check-swift-'));
  const child = spawn(process.execPath, args,
    { cwd: ROOT, stdio: 'inherit', env: {
      ...process.env,
      NODE_OPTIONS: testProcessOptions(process.env.NODE_OPTIONS),
      ...testSwiftEnvironment(swiftCache),
    } });
  const forward = signal => child.kill(signal);
  process.on('SIGINT', forward); process.on('SIGTERM', forward);
  child.once('error', error => {
    rmSync(swiftCache, { recursive: true, force: true });
    process.off('SIGINT', forward); process.off('SIGTERM', forward);
    console.error(error.message); process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    rmSync(swiftCache, { recursive: true, force: true });
    process.off('SIGINT', forward); process.off('SIGTERM', forward);
    if (signal) process.kill(process.pid, signal); else process.exitCode = code ?? 1;
  });
}
