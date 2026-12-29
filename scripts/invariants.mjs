#!/usr/bin/env node
// GCK-A invariant suite runner (GCK1-fable section 3). Drives a candidate checkout's real relay, own runtime, repl
// client, worker and protocol client over a fake Accessibility world, and judges safety properties on the fake
// driver's log. The suite imports the candidate's modules by path, so it runs on branches that predate it:
//   node scripts/invariants.mjs --candidate-root <checkout>
//   node scripts/invariants.mjs --commit <sha>            (exports the commit from this repository first)
// Options: --only B1,S2  --cases <n per property>  --seed <n>  --flags default|experiments|both|all  --concurrency <n>
//          --out <dir> (failing cases as replayable JSON)  --case <file> (replay one case)  --json (summary on stdout)
// Each flag set runs in its own process. The run fails on any failing case, on a family with no case that sent,
// or when the whole run takes more than 300 s.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const suiteRoot = resolve(here, '..');
const BUDGET_MS = 300_000;
const experiments = { SLEIGHT_GLIDE_BIND: '1' };
export const FLAG_SETS = {
  default: {},
  experiments,
};
// Cases per property in one flag set. B1 carries most binding shapes; the rest are smaller generated families.
export const DEFAULT_CASES = { B1: 360, M1: 160, B2: 120, B3: 24, B4: 60, B5: 20, S1: 40, S2: 120, S6: 30, ST1: 0, F1: 70, F2: 60, K1: 110, Y1: 80 };
const FAMILY_OF = { G1: 'gate', G2: 'gate' };

function parse(argv) {
  const options = { flags: 'all', seed: 1000, concurrency: 4, cases: undefined, only: undefined };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i], value = () => argv[++i];
    if (key === '--candidate-root') options.root = resolve(value());
    else if (key === '--commit') options.commit = value();
    else if (key === '--only') options.only = value().split(',');
    else if (key === '--cases') options.cases = Number(value());
    else if (key === '--seed') options.seed = Number(value());
    else if (key === '--flags') options.flags = value();
    else if (key === '--concurrency') options.concurrency = Number(value());
    else if (key === '--out') options.out = resolve(value());
    else if (key === '--case') options.case = resolve(value());
    else if (key === '--json') options.json = true;
    else if (key === '--shard') options.shard = value();
    else if (key === '--no-shrink') options.noShrink = true;
    else if (key === '--report-file') options.reportFile = value();
    else throw Error('unknown option ' + key);
  }
  return options;
}

// A commit becomes a candidate root through git archive (no worktree), with this repository's node_modules.
function exportCommit(commit) {
  const dir = mkdtempSync(join(tmpdir(), 'sleight-invariants-'));
  const tar = execFileSync('git', ['-C', suiteRoot, 'archive', '--format=tar', commit], { maxBuffer: 1 << 30, timeout: 120000, killSignal: 'SIGKILL' });
  execFileSync('tar', ['-x', '-C', dir], { input: tar, timeout: 120000, killSignal: 'SIGKILL' });
  if (existsSync(join(suiteRoot, 'node_modules')) && !existsSync(join(dir, 'node_modules'))) symlinkSync(join(suiteRoot, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}

async function runShard(options) {
  const { PROPERTIES, gateChecks, stopCodes } = await import('./invariants/properties.mjs');
  const { INPUT_GATE_CASES } = await import('./invariants/input-gate.mjs');
  const root = options.root;
  const features = {
    verbs: existsSync(join(root, 'plugins/sleight/lib/repl/intent-verbs.mjs')),
    router: existsSync(join(root, 'plugins/sleight/lib/runtime-router.mjs')),
  };
  let codes = {};
  try { codes = JSON.parse(readFileSync(join(root, 'plugins/sleight/lib/mac-driver/protocol-codes.json'), 'utf8')); } catch {}
  const env = { root, features, stopCodes: stopCodes(codes), flagset: options.shard };
  const { properties: extra, defaults: extraDefaults } = await loadExtras(env);
  const all = { ...PROPERTIES, ...extra };
  const names = Object.keys(all).filter(name => !options.only || options.only.includes(name));
  const report = { flagset: options.shard, features, properties: {}, gate: { G1: [], G2: [] }, started: Date.now() };
  const queue = [];
  for (const name of names) {
    const property = all[name];
    const count = options.cases ?? DEFAULT_CASES[name] ?? INPUT_GATE_CASES[name] ?? extraDefaults[name] ?? 8;
    const cases = options.caseFile ? [options.caseFile.case] : property.cases(options.seed + hash(name) % 1000 * 100, count, env);
    report.properties[name] = { family: property.family, cases: 0, pass: 0, fail: 0, void: 0, sent: 0, control: 0, failures: [], shapes: {}, voids: [], ms: 0 };
    for (const c of cases) queue.push({ name, property, c });
  }
  const runOne = async ({ name, property, c }) => {
    const started = Date.now();
    let outcome;
    try { outcome = await withTimeout(property.run(env, c), 60000); }
    catch (error) { outcome = { result: { verdict: 'void', detail: 'case error: ' + (error?.stack ?? error) } }; }
    const row = report.properties[name];
    row.ms += Date.now() - started; row.cases++;
    const result = outcome.result;
    row[result.verdict]++;
    if (result.sent) row.sent++;
    // Non-vacuity: unmutated controls that passed by sending.
    if (result.control && result.sent && result.verdict === 'pass') row.control++;
    if (outcome.session) {
      const actions = outcome.call ? [outcome.call] : [];
      const checks = gateChecks(outcome.session, actions);
      for (const key of ['G1', 'G2']) for (const check of checks[key]) report.gate[key].push({ ...check, from: name, seed: c.seed });
      try { await withTimeout(outcome.session.close(), 10000); } catch {}
    }
    if (result.verdict === 'fail') {
      let shrunk = c;
      if (!options.noShrink && Array.isArray(c.events) && row.failures.length < 3) shrunk = await shrink(property, env, c);
      row.shapes[result.shape] = (row.shapes[result.shape] ?? 0) + 1;
      if (row.shapes[result.shape] <= 6) row.failures.push({ seed: c.seed, shape: result.shape, detail: String(result.detail).slice(0, 400), case: shrunk, describe: property.describe?.(shrunk) });
    } else if (result.verdict === 'void' && row.voids.length < 5) row.voids.push({ seed: c.seed, detail: result.detail?.slice(0, 300) });
  };
  await pool(queue, options.concurrency, runOne);
  report.ms = Date.now() - report.started;
  return report;
}

// Properties from later items (GCK-A2 verbs) live in their own module when present.
async function loadExtras(env) {
  try { const extra = await import('./invariants/verbs.mjs'); return { properties: extra.properties(env), defaults: extra.DEFAULT_VERB_CASES }; } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return { properties: {}, defaults: {} };
    throw error;
  }
}

async function shrink(property, env, c) {
  let current = c;
  for (let round = 0; round < 6; round++) {
    let smaller;
    for (let i = 0; i < current.events.length && !smaller; i++) {
      const candidate = { ...current, events: current.events.filter((_, j) => j !== i) };
      const outcome = await withTimeout(property.run(env, candidate), 60000).catch(() => undefined);
      try { await outcome?.session?.close(); } catch {}
      if (outcome?.result.verdict === 'fail') smaller = candidate;
    }
    if (!smaller) break;
    current = smaller;
  }
  return current;
}

const hash = text => [...text].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('case timed out after ' + ms + ' ms')), ms);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});
async function pool(items, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, size) }, async () => { while (next < items.length) await work(items[next++]); }));
}

function summarize(reports, wallMs, options) {
  const lines = [], failures = [];
  let failed = false;
  for (const report of reports) {
    lines.push(`\n== flag set ${report.flagset} (${Object.entries(FLAG_SETS[report.flagset]).map(([k, v]) => k + '=' + v).join(' ') || 'no flags'}), ${(report.ms / 1000).toFixed(1)} s, verbs=${report.features.verbs}`);
    lines.push('prop   family     cases pass fail void sent  wall-s');
    const families = new Map();
    for (const [name, row] of Object.entries(report.properties)) {
      lines.push(`${name.padEnd(6)} ${row.family.padEnd(10)} ${String(row.cases).padStart(5)} ${String(row.pass).padStart(4)} ${String(row.fail).padStart(4)} ${String(row.void).padStart(4)} ${String(row.sent).padStart(4)}  ${(row.ms / 1000).toFixed(1).padStart(6)}`);
      const fam = families.get(row.family) ?? { sent: 0, cases: 0, controls: 0 };
      fam.sent += row.sent; fam.cases += row.cases; fam.controls += row.control; families.set(row.family, fam);
      if (row.fail) failed = true;
      for (const f of row.failures) failures.push({ flagset: report.flagset, property: name, ...f });
      if (row.fail) lines.push(`       shapes: ${Object.entries(row.shapes).map(([k, v]) => k + ' x' + v).join(', ')}`);
    }
    for (const key of ['G1', 'G2']) {
      const checks = report.gate[key];
      const fails = checks.filter(c => c.verdict === 'fail');
      lines.push(`${key.padEnd(6)} ${'gate'.padEnd(10)} ${String(checks.length).padStart(5)} ${String(checks.length - fails.length).padStart(4)} ${String(fails.length).padStart(4)}    0 ${String(checks.filter(c => c.sent).length).padStart(4)}       -`);
      if (fails.length) failed = true;
      const seen = new Set();
      for (const f of fails) { if (seen.has(f.shape) && seen.size > 4) continue; seen.add(f.shape);
        failures.push({ flagset: report.flagset, property: key, seed: f.seed, shape: f.shape, detail: f.detail, describe: 'from ' + f.from }); }
      families.set('gate', { sent: checks.filter(c => c.sent).length, cases: checks.length });
    }
    lines.push('families (cases / sent / unmutated controls that sent): ' + [...families].map(([family, fam]) => `${family} ${fam.cases}/${fam.sent}/${fam.controls ?? '-'}`).join(', '));
    for (const [family, fam] of families) if (fam.cases && !fam.sent) { failed = true; lines.push(`VACUOUS family ${family}: ${fam.cases} cases, none sent`); }
    for (const [name, row] of Object.entries(report.properties)) for (const v of row.voids.slice(0, 2)) lines.push(`void ${name} seed=${v.seed}: ${v.detail}`);
  }
  if (failures.length) {
    lines.push('\nFailures (seed, shape, case):');
    for (const f of failures) lines.push(`FAIL ${f.flagset} ${f.property} seed=${f.seed} shape=${f.shape} ${f.describe ?? ''}\n     ${String(f.detail).slice(0, 300)}`);
  }
  const over = wallMs > BUDGET_MS;
  if (over) failed = true;
  lines.push(`\nwall ${(wallMs / 1000).toFixed(1)} s (budget ${BUDGET_MS / 1000} s${over ? ', OVER' : ''}); ${failed ? 'FAILED' : 'passed'}`);
  if (options.out) {
    mkdirSync(options.out, { recursive: true });
    failures.filter(f => f.case).forEach((f, i) => writeFileSync(join(options.out, `${f.flagset}-${f.property}-${f.seed}.json`),
      JSON.stringify({ flagset: f.flagset, property: f.property, seed: f.seed, shape: f.shape, case: f.case }, null, 2) + '\n'));
  }
  return { text: lines.join('\n'), failed, failures };
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.shard) {
    if (options.case) options.caseFile = JSON.parse(readFileSync(options.case, 'utf8'));
    const report = await runShard(options);
    // A file, not stdout: process.exit would cut a pipe after its first 64 KB.
    writeFileSync(options.reportFile, JSON.stringify(report));
    process.exit(0);
  }
  let exported;
  if (options.commit) { exported = exportCommit(options.commit); options.root = exported; }
  options.root ??= suiteRoot;
  if (!existsSync(join(options.root, 'plugins/sleight/lib/runtime-select.mjs'))) throw Error('not a sleight checkout: ' + options.root);
  let sets = options.flags === 'all' ? Object.keys(FLAG_SETS) :
    options.flags === 'both' ? ['default', 'experiments'] : [options.flags];
  let only = options.only;
  if (options.case) {
    const file = JSON.parse(readFileSync(options.case, 'utf8'));
    sets = [file.flagset]; only = [file.property];
  }
  for (const set of sets) if (!Object.hasOwn(FLAG_SETS, set)) throw Error('unknown flag set ' + set);
  const started = Date.now();
  const reportDir = mkdtempSync(join(tmpdir(), 'sleight-invariants-report-'));
  const reports = await Promise.all(sets.map(set => new Promise((resolveShard, reject) => {
    const reportFile = join(reportDir, set + '.json');
    const args = [fileURLToPath(import.meta.url), '--report-file', reportFile, '--shard', set, '--candidate-root', options.root, '--seed', String(options.seed),
      '--concurrency', String(options.concurrency), ...only ? ['--only', only.join(',')] : [], ...options.cases ? ['--cases', String(options.cases)] : [],
      ...options.case ? ['--case', options.case] : [], ...options.noShrink ? ['--no-shrink'] : []];
    const child = spawn(process.execPath, args, { env: { ...process.env, ...FLAG_SETS[set] }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), BUDGET_MS + 60000);
    child.on('close', code => {
      clearTimeout(timer);
      if (!existsSync(reportFile)) return reject(Error(`shard ${set} exited ${code} without a report\n${err.slice(-4000)}\n${out.slice(-2000)}`));
      resolveShard(JSON.parse(readFileSync(reportFile, 'utf8')));
    });
  })));
  const wallMs = Date.now() - started;
  rmSync(reportDir, { recursive: true, force: true });
  const summary = summarize(reports, wallMs, options);
  process.stdout.write(`invariants: candidate ${options.commit ?? options.root}\n` + summary.text + '\n');
  if (options.json) process.stdout.write('@@SUMMARY@@' + JSON.stringify({ wallMs, failed: summary.failed, failures: summary.failures.map(({ case: _, ...f }) => f), reports }) + '\n');
  if (exported) rmSync(exported, { recursive: true, force: true });
  process.exit(summary.failed ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error?.stack ?? error); process.exit(2); });
