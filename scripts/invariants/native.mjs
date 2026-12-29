#!/usr/bin/env node
// GCK-F native shard, person half (GCK1-fable 3.2, P1 to P4). Builds a candidate checkout's own helper source
// (without DriverMain) with a fixture harness that drives its DriverPersonWatch and DriverPerson through fake
// providers, runs it once, and judges each row:
//   node scripts/invariants/native.mjs --candidate-root <checkout> [--only P2] [--json]
// The adapter follows the candidate's person API: held state and touches, or gpx2b's HID onset counters with
// assistive strict mode. A row the candidate's API cannot express is reported as absent, never as a pass.
// Builds are cached by source hash, so a warm run only starts the binary. Nothing posts input or opens a window.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const harness = name => readFileSync(join(here, 'native', name), 'utf8');

export async function nativePersonSource(candidateRoot, mutate) {
  const build = pathToFileURL(join(candidateRoot, 'plugins/sleight/lib/mac-driver/build.mjs')).href;
  let source = (await import(build)).macDriverSource();
  const main = source.indexOf('// Source: DriverMain.swift\n');
  if (main < 0) throw Error('DriverMain.swift is missing from the candidate source');
  source = source.slice(0, main);
  if (mutate) source = mutate(source);
  const api = source.includes('struct DriverAssistiveState') ? 'hid-counters' : 'held-state';
  const parts = api === 'hid-counters'
    ? ['person-hid.swift', source.includes('static func speechCapturing(processes:') ? 'speech-processes.swift' : 'speech-direct.swift']
    : ['person-base.swift'];
  return { api, source: source + '\n#sourceLocation()\n' + [...parts, 'person-common.swift'].map(harness).join('\n') };
}

function swiftVersion() {
  const result = spawnSync('/usr/bin/xcrun', ['swiftc', '--version'], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' });
  if (result.status !== 0) throw Error('swiftc unavailable: ' + (result.stderr || result.error));
  return result.stdout.trim();
}

// Returns the binary, compiling only on a cache miss.
export function buildNative(source, { cacheDir = join(homedir(), 'Library/Caches/sleight-bench/invariants-native'), name = 'person' } = {}) {
  const hash = createHash('sha256').update(swiftVersion()).update('\0').update(source).digest('hex').slice(0, 24);
  const binary = join(cacheDir, `${name}-${hash}`);
  if (existsSync(binary)) return { binary, warm: true, buildMs: 0 };
  mkdirSync(cacheDir, { recursive: true });
  const stage = mkdtempSync(join(tmpdir(), 'sleight-native-shard-'));
  try {
    const file = join(stage, 'main.swift'), output = join(stage, 'shard');
    writeFileSync(file, source);
    const started = performance.now();
    const modules = join(homedir(), 'Library/Caches/sleight-bench/swift-module-cache');
    mkdirSync(modules, { recursive: true });
    const result = spawnSync('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', modules, file, '-o', output],
      { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL', maxBuffer: 8 * 2 ** 20 });
    if (result.status !== 0) throw Error('Native shard compile failed: ' + (result.stderr || result.error));
    renameSync(output, binary);
    return { binary, warm: false, buildMs: performance.now() - started };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export function runNative(binary, only = []) {
  const started = performance.now();
  const result = spawnSync(binary, only, { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 8 * 2 ** 20 });
  if (result.status !== 0) throw Error(`Native shard exited ${result.status ?? result.signal}: ${result.stderr}`);
  const rows = result.stdout.split('\n').filter(line => line.startsWith('{') && line.includes('"gckfNative"')).map(line => {
    const { gckfNative, ...row } = JSON.parse(line);
    return row;
  });
  return { rows, runMs: performance.now() - started };
}

export async function runNativePerson({ candidateRoot, mutate, only = [], cacheDir } = {}) {
  const { api, source } = await nativePersonSource(resolve(candidateRoot), mutate);
  const build = buildNative(source, { cacheDir });
  const { rows, runMs } = runNative(build.binary, only);
  const failing = rows.filter(row => row.pass === false), absent = rows.filter(row => row.pass === null);
  return { api, rows, failing, absent, warm: build.warm, buildMs: build.buildMs, runMs };
}

async function main(argv) {
  const options = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--candidate-root') options.candidateRoot = argv[++i];
    else if (argv[i] === '--only') options.only = argv[++i].split(',');
    else if (argv[i] === '--json') options.json = true;
    else throw Error('Usage: node scripts/invariants/native.mjs --candidate-root <checkout> [--only P1,P2] [--json]');
  }
  if (!options.candidateRoot) throw Error('--candidate-root is required');
  const started = performance.now();
  const result = await runNativePerson(options);
  const summary = { api: result.api, rows: result.rows.length, failing: result.failing.length, absent: result.absent.length,
    warm: result.warm, buildMs: Math.round(result.buildMs), runMs: Math.round(result.runMs), wallMs: Math.round(performance.now() - started) };
  if (options.json) console.log(JSON.stringify({ ...summary, table: result.rows }, null, 2));
  else {
    for (const row of result.rows)
      console.log(`${row.pass === true ? 'pass  ' : row.pass === false ? 'FAIL  ' : 'absent'} ${row.property} ${row.name}${row.detail ? ' (' + row.detail + ')' : ''}`);
    console.log(JSON.stringify(summary));
  }
  process.exitCode = result.failing.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
