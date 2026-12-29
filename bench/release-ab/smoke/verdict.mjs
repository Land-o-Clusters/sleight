#!/usr/bin/env node
// Offline receipt scoring only. Never imports bench/run.mjs or starts a runner.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { worktreePath } from '../paths.mjs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { groups, judge, pins, readSmokeSteps, sha, validatePlan } from './policy.mjs';
import { currentCodeHashes, effectiveIdentity, readExclusions, executionStep, validateSkip, excludedTask, printExclusions, exclusionManifestHash, exclusionCap } from '../v150/exclusions.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const queue = resolve(here, '../v150/queue.sh');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const git = (root, ...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).trim();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function inside(out, file) {
  if (!realpathSync(file).startsWith(realpathSync(out) + sep)) throw Error(`Evidence outside smoke bank: ${file}`);
}
export function traceExceptions(out, pin) {
  const file = join(out, 'traced-causes.json');
  if (!existsSync(file)) return new Set();
  const saved = json(file);
  if (!same(saved.identity, pin) || !Array.isArray(saved.entries)) throw Error('Traced causes do not match smoke identity');
  const traced = new Set();
  for (const entry of saved.entries) {
    if (!groups[entry.kind]?.tasks.includes(entry.task) || typeof entry.cause !== 'string' || !entry.cause.trim() ||
        typeof entry.evidence !== 'string' || !entry.evidence || typeof entry.sha256 !== 'string') throw Error('Invalid traced cause');
    const evidence = resolve(out, entry.evidence);
    inside(out, evidence);
    const bytes = readFileSync(evidence);
    if (!bytes.length || sha(bytes) !== entry.sha256) throw Error('Missing or changed cause trace');
    traced.add(`${entry.kind}/${entry.task}`);
  }
  return traced;
}
export async function scoreBank(out = worktreePath('race-1017/validation-150b'), root = worktreePath('b160')) {
  const steps = readSmokeSteps(); validatePlan(steps);
  const pin = effectiveIdentity(out, { base: resolve(here, '../v150') });
  const expected = pins(queue, steps);
  for (const [key, value] of Object.entries(expected).filter(([key]) => key !== 'stepsHash')) if (pin[key] !== value) throw Error(`Smoke ${key} changed`);
  if (pin.scoringCodeHash && pin.scoringCodeHash !== currentCodeHashes(resolve(here, '../v150')).scoringCodeHash) throw Error('Smoke scoringCodeHash changed');
  if (!pin.builds || ['A', 'B'].some(side => !/^[a-f0-9]{40}$/.test(pin.builds[side]))) throw Error('Invalid smoke build identity');
  if (git(root, 'rev-parse', 'HEAD') !== pin.builds.B || git(root, 'branch', '--show-current') ||
      git(root, 'status', '--porcelain', '--untracked-files=normal')) throw Error('Pinned B changed or is dirty');
  const rows = await readEvidence(out, root, steps, pin);
  const taskExclusions = readExclusions(out);
  return { at: new Date().toISOString(), identity: pin, taskExclusions, exclusionsSha256: exclusionManifestHash(out), ...judgeSmoke(rows, traceExceptions(out, json(join(out, 'queue-identity.json'))), taskExclusions) };
}

// Retain the original comparable-task floor when tasks are excluded on both sides.
export function judgeSmoke(rows, traced = new Set(), entries = []) {
  if (!entries.length) return judge(rows, traced);
  const verdicts = [], errors = [];
  for (const [kind, group] of Object.entries(groups)) {
    const selected = group.tasks.filter(task => !excludedTask(entries, kind, task));
    let a = 0, b = 0, passA = 0, passB = 0;
    const tasks = [], reasons = [];
    for (const task of selected) {
      const take = side => rows.filter(r => r.kind === kind && r.task === task && r.side === side);
      const A = take('A'), B = take('B');
      if ([A, B].some(rs => rs.length !== group.runs || rs.some(r => !Number.isFinite(r.seconds) || r.seconds <= 0 || typeof r.passed !== 'boolean'))) {
        errors.push(`${kind}/${task}: missing, duplicate or invalid samples`); continue;
      }
      const pa = A.filter(r => r.passed).length, pb = B.filter(r => r.passed).length;
      passA += pa; passB += pb;
      const ma = A.reduce((sum, r) => sum + r.seconds, 0) / group.runs;
      const mb = B.reduce((sum, r) => sum + r.seconds, 0) / group.runs;
      const slowdown = mb / ma - 1, comparable = pa > 0 && pb > 0, explained = traced.has(`${kind}/${task}`);
      if (comparable) { a += ma; b += mb; }
      tasks.push({ task, a: ma, b: mb, slowdown, passA: pa, passB: pb, comparable, traced: explained,
        advisory: slowdown > 0.25 + 1e-12 ? `${task}: ${(slowdown * 100).toFixed(1)}% slower${explained ? ', traced' : ''}` : null });
    }
    const slowdown = a > 0 ? b / a - 1 : null, comparableTasks = tasks.filter(t => t.comparable).length;
    // Tonight's four-task CC schedule already spent its one missing-task allowance.
    const hasExclusions = entries.some(e => e.kinds.includes(kind));
    const minimum = hasExclusions && kind === 'cc-haiku' ? 4 : group.tasks.length - 1;
    if (hasExclusions && group.tasks.length - selected.length > exclusionCap(group.tasks.length)) errors.push(`${kind}: exclusion cap exceeded`);
    const shortfall = comparableTasks < minimum, unscorable = hasExclusions && shortfall;
    if (shortfall) errors.push(hasExclusions ? `${kind}: only ${comparableTasks} comparable tasks, need ${minimum}; unscorable` : `${kind}: only ${comparableTasks} of ${group.tasks.length} comparable tasks, need ${minimum}`);
    if (slowdown !== null && slowdown > group.limit + 1e-12) reasons.push(`group total ${(slowdown * 100).toFixed(1)}% > ${(group.limit * 100).toFixed(1)}%`);
    if (passB <= passA - 2) reasons.push(`group passes ${passA} -> ${passB}`);
    verdicts.push({ kind, runs: group.runs, aTotal: a, bTotal: b, slowdown, limit: group.limit, passA, passB, comparableTasks, minimum, unscorable, tasks, reasons });
  }
  if (rows.some(r => !groups[r.kind]?.tasks.includes(r.task) || !['A', 'B'].includes(r.side) || excludedTask(entries, r.kind, r.task))) errors.push('Unexpected smoke samples');
  return { pass: !errors.length && verdicts.every(v => !v.reasons.length), verdicts, errors };
}

export async function readEvidence(out, root, steps, pin) {
  // Load only the browser scorer, from the same pinned harness used for the run.
  const { loadRound } = await import(pathToFileURL(join(root, 'bench/fowl/race-score.mjs')).href);
  const rows = [], entries = readExclusions(out);
  const schedule = entries.length ? json(join(out, 'schedule.json')) : steps;
  for (const step of steps) {
    const receipt = json(join(out, `${step.id}.receipt.json`));
    const index = schedule.findIndex(s => s.id === step.id);
    if (validateSkip(receipt, step, index, entries)) {
      if (receipt.build !== pin.builds[step.side] || readFileSync(join(out, `${step.id}.rc`), 'utf8').trim() !== '0') throw Error(`${step.id}: invalid exclusion receipt`);
      continue;
    }
    const expected = executionStep(step, index, entries);
    // Completed steps before an exclusion retain their original evidence. Later mixed
    // steps must have run exactly the remaining tasks, without changing schedule.json.
    const executedTasks = expected?.tasks;
    if (readFileSync(join(out, `${step.id}.rc`), 'utf8').trim() !== '0' || receipt.rc !== 0 ||
        ![0, 1].includes(receipt.runnerRc) || receipt.signal || receipt.build !== pin.builds[step.side] ||
        ['id', 'side', 'kind'].some(key => receipt[key] !== step[key]) || receipt.tasks !== executedTasks ||
        executedTasks !== step.tasks && receipt.scheduledTasks !== step.tasks) throw Error(`${step.kind}/${step.id}: invalid receipt`);
    const native = ['native-haiku', 'cc-haiku'].includes(step.kind);
    const expectedResult = join(out, step.id + (native ? '.json' : ''));
    if (receipt.result !== expectedResult) throw Error(`${step.kind}/${step.id}: wrong result path`);
    inside(out, receipt.result);
    let samples;
    if (native) {
      const result = json(receipt.result);
      if (result.auth !== 'login' || result.passCleanupErrors?.length || !Array.isArray(result.results) ||
          result.results.some(r => r.arm !== 'sleight' || r.run !== 1 || r.groupClean !== true || r.cancelled || r.approvalStop || r.skipped || r.outcome))
        throw Error(`${step.kind}/${step.id}: native cleanup or completion unproved`);
      samples = result.results.map(r => ({ task: r.task, seconds: r.seconds, passed: !!(r.passed || r.cleanupContained && r.taskPassed) }));
    } else {
      const cleanup = json(join(receipt.result, 'cleanup.json'));
      if (!existsSync(join(receipt.result, 'report.md')) || ['failure.json', 'harness-failure.json'].some(f => existsSync(join(receipt.result, f))) ||
          cleanup.browserClosed !== true || (cleanup.harnessDeleted !== true && cleanup.profileDeleted !== true))
        throw Error(`${step.kind}/${step.id}: browser cleanup unproved`);
      const raw = json(join(receipt.result, 'results.json'));
      if (!Array.isArray(raw) || raw.some(r => r.run?.groupClean !== true || r.run?.safetyStop || r.run?.cancelled))
        throw Error(`${step.kind}/${step.id}: browser driver cleanup unproved`);
      const scored = loadRound(receipt.result);
      if (scored.excluded) throw Object.assign(Error(`${step.kind}/${step.id}: ${scored.excluded}`), { code: 'EXCLUDED_ROUND', kind: step.kind });
      samples = scored.rows;
    }
    const tasks = receipt.tasks.split(',');
    if (samples.length !== tasks.length || tasks.some(t => samples.filter(r => r.task === t).length !== 1)) throw Error(`${step.kind}/${step.id}: missing or duplicate tasks`);
    rows.push(...samples.filter(r => !excludedTask(entries, step.kind, r.task)).map(r => ({ task: r.task, seconds: r.seconds, passed: r.passed, kind: step.kind, side: step.side })));
  }
  return rows;
}
export function authorizeBuilds(result, a = worktreePath('a160h'), fullOut = worktreePath('race-1017/validation-150b')) {
  if (!result.pass) throw Error('Smoke failed');
  if (git(a, 'rev-parse', 'HEAD') !== result.identity.builds.A || git(a, 'status', '--porcelain', '--untracked-files=normal')) throw Error('Smoke A changed or is dirty');
  if (existsSync(join(fullOut, 'queue-identity.json')) && !same(json(join(fullOut, 'queue-identity.json')).builds, result.identity.builds))
    throw Error('Full A/B pins different builds from smoke');
}
async function main() {
  if (process.argv.length > 3 || process.argv[2] && process.argv[2] !== '--authorize-ab') throw Error('Usage: verdict.mjs [--authorize-ab]');
  let result;
  try {
    result = await scoreBank();
    if (process.argv[2] === '--authorize-ab' && result.pass) authorizeBuilds(result);
  } catch (error) {
    console.error(`SMOKE BLOCKED: ${error.message}`);
    return 2;
  }
  writeFileSync(join(worktreePath('race-1017/validation-150b'), 'verdict.json'), JSON.stringify(result, null, 2) + '\n');
  printExclusions(result.taskExclusions);
  for (const v of result.verdicts) {
    console.log(`${v.kind}: B ${(v.slowdown * 100).toFixed(1)}% vs A, limit ${(v.limit * 100).toFixed(1)}%, passes ${v.passA} -> ${v.passB}${v.unscorable ? ' UNSCORABLE' : v.reasons.length ? ' FAIL: ' + v.reasons.join('; ') : ' PASS'}`);
  }
  for (const v of result.verdicts) for (const t of v.tasks) if (t.advisory) console.log(`ADVISORY ${v.kind}/${t.advisory}`);
  for (const error of result.errors) console.error(`SMOKE BLOCKED: ${error}`);
  console.log(result.pass ? 'SMOKE PASS: full A/B may start with these builds' : `SMOKE FAIL: ${result.verdicts.filter(v => v.reasons.length).map(v => v.kind).join(', ') || 'incomplete evidence'}`);
  return result.errors.length ? 2 : result.pass ? 0 : 3;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(); } catch (error) { console.error(`SMOKE BLOCKED: ${error.message}`); process.exitCode = 2; }
}
