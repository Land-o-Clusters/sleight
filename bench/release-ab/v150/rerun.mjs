// Offline rerun planning and receipt scoring. No benchmark runner is imported.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { worktreePath } from '../paths.mjs';
import { sha, pins } from '../smoke/policy.mjs';
import { currentCodeHashes, effectiveIdentity, readExclusions, validateSkip, excludedTask, printExclusions, exclusionFloor, exclusionCap, exclusionManifestHash, droppedRegression } from './exclusions.mjs';
import { readEvidence } from '../smoke/verdict.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const json = p => JSON.parse(readFileSync(p, 'utf8'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const token = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const scoringCodeHash = (base = here) => currentCodeHashes(base).scoringCodeHash;
function contained(root, file) {
  if (!realpathSync(file).startsWith(realpathSync(root) + sep)) throw Error('Rerun path escapes its bank');
}
export function validateRule(rule) {
  if (rule?.version !== 1 || !['passing-median', 'attempt-mean'].includes(rule.statistic) ||
      !Number.isInteger(rule.passDrop) || rule.passDrop < 1 || rule.passDrop > 100 ||
      (rule.missingTaskAllowance !== null && (!Number.isInteger(rule.missingTaskAllowance) || rule.missingTaskAllowance < 0 || rule.missingTaskAllowance > 100)) ||
      !['any', 'majority'].includes(rule.aggregate?.mode) || !Number.isInteger(rule.aggregate.minimumGroups) || rule.aggregate.minimumGroups < 1 ||
      !rule.limits || !Object.keys(rule.limits).length || Object.entries(rule.limits).some(([k, v]) => !token(k) || !Number.isFinite(v) || v < 0 || v > 10))
    throw Error('Unsupported frozen scoring rule');
}
export function population(steps) {
  const cells = {};
  for (const s of steps) {
    if (!token(s.id) || !token(s.kind) || !['A', 'B'].includes(s.side) || typeof s.tasks !== 'string') throw Error('Invalid first schedule');
    const tasks = s.tasks.split(',');
    if (tasks.some(t => !token(t)) || new Set(tasks).size !== tasks.length) throw Error('Invalid first task list');
    for (const task of tasks) {
      const cell = ((cells[s.kind] ??= {})[task] ??= { A: 0, B: 0 }); cell[s.side]++;
    }
  }
  for (const tasks of Object.values(cells)) for (const cell of Object.values(tasks))
    if (cell.A < 1 || cell.A !== cell.B) throw Error('First A/B counts are unbalanced');
  return cells;
}
export function schedule(config, firstSteps) {
  const cells = population(firstSteps), selected = {};
  if (!config.tasks || typeof config.tasks !== 'object' || !Array.isArray(config.groups) || !config.counts ||
      new Set(config.groups).size !== config.groups.length) throw Error('Rerun needs tasks, groups and counts');
  for (const [kind, tasks] of Object.entries(config.tasks)) {
    if (!cells[kind] || !Array.isArray(tasks) || !tasks.length || new Set(tasks).size !== tasks.length || tasks.some(t => !cells[kind][t])) throw Error('Unknown or duplicate rerun task');
    selected[kind] = [...tasks];
  }
  // A group named as affected expands to its whole original population.
  for (const kind of config.groups) {
    if (!cells[kind]) throw Error('Unknown affected group');
    selected[kind] = Object.keys(cells[kind]);
  }
  if (!Object.keys(selected).length || !same(Object.keys(config.counts).sort(), Object.keys(selected).sort())) throw Error('Rerun counts do not match selected groups');
  const steps = [];
  for (const [kind, tasks] of Object.entries(selected)) {
    const count = config.counts[kind];
    if (!Number.isInteger(count) || count < 1 || tasks.some(t => cells[kind][t].A !== count)) throw Error(`Rerun must retain first A/B counts: ${kind}`);
    for (let round = 1; round <= count; round++) for (const side of round % 2 ? ['A', 'B'] : ['B', 'A'])
      steps.push({ id: `rerun-${kind}-${side}-r${round}`, side, kind, tasks: tasks.join(',') });
  }
  return steps;
}
export function loadRerun(name, { base = here, W: workspace = worktreePath(), dry = false, main } = {}) {
  if (!token(name)) throw Error('Invalid rerun name');
  const reruns = resolve(base, '../reruns'), file = join(reruns, name, 'rerun.json'); contained(reruns, file);
  const bytes = readFileSync(file); let config = JSON.parse(bytes);
  // A selection template binds to the actual first bank at launch. Dry planning needs no bank.
  if (config.selectionOnly === true) {
    if (!token(config.first?.bank)) throw Error('Invalid first bank name');
    const rule = json(join(base, 'scoring-policy.json')); validateRule(rule);
    const first = join(workspace, 'race-1017', config.first?.bank || '');
    if (existsSync(join(first, 'queue-identity.json'))) {
      const pinBytes = readFileSync(join(first, 'queue-identity.json')), pin = JSON.parse(pinBytes);
      config = { ...config, rule, first: { bank: config.first.bank, identityHash: sha(pinBytes), policyHash: pin.scoringPolicyHash, stepsHash: pin.stepsHash } };
    } else if (dry && main) {
      config = { ...config, rule, first: { bank: config.first.bank, identityHash: '0'.repeat(64), policyHash: sha(JSON.stringify(rule)), stepsHash: sha(JSON.stringify(main)) }, preview: true };
    } else throw Error('First A/B policy has not been pinned');
  }
  if (config.version !== 1 || !token(config.first?.bank) || !digest(config.first.policyHash) || !digest(config.first.identityHash) || !digest(config.first.stepsHash)) throw Error('Invalid first A/B reference');
  validateRule(config.rule);
  if (sha(JSON.stringify(config.rule)) !== config.first.policyHash) throw Error('Copied scoring rule hash differs');
  let firstSteps, firstTaskExclusions = [];
  if (config.preview === true && dry) {
    if (!main) throw Error('Preview needs the main schedule');
    firstSteps = main;
    if (sha(JSON.stringify(firstSteps)) !== config.first.stepsHash) throw Error('Preview first schedule changed');
  } else {
    const race = join(workspace, 'race-1017'), first = join(race, config.first.bank); contained(race, first);
    const pinBytes = readFileSync(join(first, 'queue-identity.json')), pin = JSON.parse(pinBytes);
    const rule = json(join(first, 'scoring-policy.json')); firstSteps = json(join(first, 'schedule.json'));
    firstTaskExclusions = readExclusions(first, firstSteps);
    if (sha(pinBytes) !== config.first.identityHash || pin.scoringPolicyHash !== config.first.policyHash ||
        !same(rule, config.rule) || sha(JSON.stringify(firstSteps)) !== config.first.stepsHash || pin.stepsHash !== config.first.stepsHash)
      throw Error('First A/B policy, schedule or identity changed or was never pinned');
  }
  const steps = schedule(config, firstSteps);
  if (Object.keys(population(steps)).length < config.rule.aggregate.minimumGroups) throw Error('Frozen rule requires more groups; expand the rerun');
  if (steps.some(s => config.rule.limits[s.kind] === undefined)) throw Error('Selected group absent from frozen rule');
  const out = join(workspace, 'race-1017', `validation-150b-rerun-${name}`);
  return { name, file, config, steps, out, firstTaskExclusions, queue: join(base, 'queue.sh'), pins: { ...(firstTaskExclusions.length ? { firstExclusionsHash: sha(JSON.stringify(firstTaskExclusions)) } : {}), rerunHash: sha(bytes), firstIdentityHash: config.first.identityHash,
    scoringPolicyHash: config.first.policyHash, scoringCodeHash: scoringCodeHash(base), rerunCodeHash: sha(readFileSync(join(base, 'rerun.mjs'))),
    evidenceCodeHash: sha(readFileSync(join(base, '../smoke/verdict.mjs'))) } };
}
export function judgeRerun(rows, steps, rule, entries = []) {
  validateRule(rule);
  const cells = population(steps), errors = [], verdicts = [];
  if (Object.keys(cells).some(kind => rule.limits[kind] === undefined)) throw Error('Schedule group absent from frozen rule');
  for (const [kind, tasks] of Object.entries(cells)) {
    let a = 0, b = 0, passA = 0, passB = 0, comparable = 0;
    const taskVerdicts = [];
    for (const [task, counts] of Object.entries(tasks)) {
      if (excludedTask(entries, kind, task)) continue;
      const take = side => rows.filter(r => r.kind === kind && r.task === task && r.side === side);
      const A = take('A'), B = take('B');
      if ([A, B].some(rs => rs.length !== counts.A || rs.some(r => typeof r.passed !== 'boolean' ||
          (r.passed || rule.statistic === 'attempt-mean') && (!Number.isFinite(r.seconds) || r.seconds <= 0)))) {
        errors.push(`${kind}/${task}: incomplete or invalid samples`); continue;
      }
      const pa = A.filter(r => r.passed), pb = B.filter(r => r.passed); passA += pa.length; passB += pb.length;
      if (!pa.length || !pb.length) { taskVerdicts.push({ task, passA: pa.length, passB: pb.length, slowdown: null }); continue; }
      const value = rs => {
        if (rule.statistic === 'attempt-mean') return rs.reduce((sum, r) => sum + r.seconds, 0) / rs.length;
        const v = rs.filter(r => r.passed).map(r => r.seconds).sort((a, b) => a - b); return v[Math.floor((v.length - 1) / 2)];
      };
      const av = value(A), bv = value(B);
      taskVerdicts.push({ task, passA: pa.length, passB: pb.length, slowdown: bv / av - 1 });
      a += av; b += bv; comparable++;
    }
    // null uses the checkpoint's comparable-task set, with no arbitrary exclusion allowance.
    const hasExclusions = entries.some(e => e.kinds.includes(kind)), n = Object.keys(tasks).length;
    const minimum = Math.max(hasExclusions ? exclusionFloor(n) : 1, rule.missingTaskAllowance === null ? 1 : n - rule.missingTaskAllowance);
    const removed = Object.keys(tasks).filter(task => excludedTask(entries, kind, task)).length;
    if (hasExclusions && removed > exclusionCap(n)) errors.push(`${kind}: exclusion cap ${exclusionCap(n)} of ${n} exceeded`);
    const unscorable = comparable < minimum && (entries.some(e => e.kinds.includes(kind)) || !(rule.missingTaskAllowance === null && passB <= passA - rule.passDrop));
    if (unscorable) errors.push(`${kind}: only ${comparable} comparable tasks, need ${minimum}${hasExclusions ? '; unscorable' : ''}`);
    const slowdown = a > 0 ? b / a - 1 : null;
    const regressed = passB <= passA - rule.passDrop || slowdown !== null && slowdown > rule.limits[kind] + 1e-12;
    verdicts.push({ kind, passA, passB, comparable, aTotal: a, bTotal: b, slowdown, limit: rule.limits[kind], passesLost: Math.max(0, passA - passB), regressed, ...(hasExclusions ? {minimum, unscorable} : {}), tasks: taskVerdicts });
  }
  if (rows.some(r => !cells[r.kind]?.[r.task] || !['A', 'B'].includes(r.side) || excludedTask(entries, r.kind, r.task))) errors.push('Unexpected rerun samples');
  if (verdicts.length < rule.aggregate.minimumGroups) errors.push('Frozen rule requires more groups; expand the rerun');
  const count = verdicts.filter(v => v.regressed).length;
  const failed = rule.aggregate.mode === 'any' ? count > 0 : count > verdicts.length / 2;
  return { pass: !errors.length && !failed, verdicts, errors, exitCode: errors.length ? 2 : failed ? 3 : 0 };
}
export function prepareRerun(name, bank, selection, { base = here, W: workspace = worktreePath() } = {}) {
  if (!token(name) || !token(bank)) throw Error('Invalid rerun or first bank name');
  const race = join(workspace, 'race-1017'), first = join(race, bank); contained(race, first);
  const pinBytes = readFileSync(join(first, 'queue-identity.json')), pin = JSON.parse(pinBytes);
  const rule = json(join(first, 'scoring-policy.json')), firstSteps = json(join(first, 'schedule.json'));
  validateRule(rule);
  const policyHash = sha(JSON.stringify(rule)), stepsHash = sha(JSON.stringify(firstSteps));
  if (pin.scoringPolicyHash !== policyHash || pin.stepsHash !== stepsHash) throw Error('First A/B rule or schedule was never pinned');
  const config = { version: 1, first: { bank, identityHash: sha(pinBytes), policyHash, stepsHash },
    tasks: selection.tasks, groups: selection.groups, counts: selection.counts, rule };
  const steps = schedule(config, firstSteps);
  if (Object.keys(population(steps)).length < rule.aggregate.minimumGroups) throw Error('Frozen rule requires more groups; expand the rerun');
  if (steps.some(s => rule.limits[s.kind] === undefined)) throw Error('Selected group absent from frozen rule');
  const root = resolve(base, '../reruns');
  const folder = join(root, name);
  // Root already belongs to the ledger. Refuse a pre-existing rerun, including symlinks.
  mkdirSync(folder);
  contained(root, folder);
  writeFileSync(join(folder, 'rerun.json'), JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
  return folder;
}
export async function scoreRerun(plan, root = worktreePath('b160')) {
  const verified = loadRerun(plan.name, { base: dirname(plan.queue), W: dirname(dirname(plan.out)) });
  if (!same(verified.config, plan.config) || !same(verified.pins, plan.pins)) throw Error('First A/B policy or rerun changed before scoring');
  const pin = effectiveIdentity(plan.out, { base: dirname(plan.queue) });
  const codePins = pins(plan.queue, plan.steps);
  if (Object.entries(codePins).some(([k, v]) => pin[k] !== v) || Object.entries(plan.pins).some(([k, v]) => pin[k] !== v) ||
      !same(json(join(plan.out, 'scoring-policy.json')), plan.config.rule) ||
      !same(json(join(plan.out, 'rerun.json')), plan.config) || !same(json(join(plan.out, 'schedule.json')), plan.steps)) throw Error('Rerun pins changed');
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).trim();
  if (git('rev-parse', 'HEAD') !== pin.builds.B || git('branch', '--show-current') || git('status', '--porcelain', '--untracked-files=normal')) throw Error('Pinned B changed');
  const first = join(dirname(plan.out), plan.config.first.bank);
  return scoreBankEvidence(plan.out, root, plan.steps, pin, plan.config.rule, { firstEngines: engineHistory(first) });
}

const timestamp = (value, label) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || time > Date.now() + 60000) throw Error(`${label}: invalid or future timestamp`);
  return time;
};
// Schedule order is execution order. Missing suffixes are allowed only for admission/status.
export function bankTimeline(out, { partial = false } = {}) {
  const pin = json(join(out, 'queue-identity.json')), steps = json(join(out, 'schedule.json'));
  if (sha(JSON.stringify(steps)) !== pin.stepsHash) throw Error(`${out}: saved schedule hash changed`);
  population(steps);
  const entries = readExclusions(out, steps);
  const start = timestamp(pin.startedAt, `${out}: bank startedAt`);
  let last = start, gap = false, finished = true, completed = 0;
  for (const [index, step] of steps.entries()) {
    const path = join(out, step.id + '.receipt.json');
    if (!existsSync(path)) { gap = true; finished = false; continue; }
    if (gap) throw Error(`${step.id}: receipts out of order (missing earlier receipt)`);
    const receipt = json(path), began = timestamp(receipt.startedAt, `${step.id}: receipt startedAt`), end = timestamp(receipt.endedAt, `${step.id}: receipt endedAt`);
    if (began < last || end < began) throw Error(`${step.id}: receipts out of order or bank startedAt later than a receipt (backward clock step)`);
    last = end;
    if (receipt.build !== undefined && receipt.build !== pin.builds?.[step.side]) throw Error(`${step.id}: receipt build changed`);
    const skipped = validateSkip(receipt, step, index, entries);
    if (receipt.rc !== 0 || !existsSync(join(out, step.id + '.rc')) || readFileSync(join(out, step.id + '.rc'), 'utf8').trim() !== '0' ||
        !skipped && (![0, 1].includes(receipt.runnerRc) || receipt.signal || !receipt.result || !existsSync(receipt.result))) finished = false;
    else completed++;
  }
  if (!partial && !finished) throw Error('Bank has unfinished or invalid receipts');
  return { start, end: last, startedAt: pin.startedAt, endedAt: new Date(last).toISOString(), finished: finished && !existsSync(join(out, '.queue-owner')), completed, total: steps.length };
}
function rerunBanks(race, warnings = []) {
  return readdirSync(race, { withFileTypes: true }).filter(e => e.isDirectory() && e.name.startsWith('validation-150b-rerun-'))
    .flatMap(e => {
      const out = join(race, e.name), file = join(out, 'rerun.json');
      if (!existsSync(file)) {
        const message = `${e.name}: no rerun.json; skipped bank without receipts or queue owner`;
        if (existsSync(join(out, '.queue-owner')) || readdirSync(out).some(name => name.endsWith('.receipt.json')))
          return [{ out, name: e.name, problem: `${e.name}: no rerun.json but receipts or queue owner exist; inspect its bank before resuming` }];
        warnings.push(message); return [];
      }
      const config = json(file);
      return [{ out, name: e.name.replace(/^validation-150b-rerun-/, ''), config,
        groups: [...new Set([...(config.groups || []), ...Object.keys(config.tasks || {}),
          ...Object.keys(existsSync(join(out, 'schedule.json')) ? population(json(join(out, 'schedule.json'))) : {})])] }];
    });
}
// Atomic per-group claims close the scan/start race, including queues for other first banks.
export function claimRerunGroups(plan) {
  const race = dirname(plan.out), groups = Object.keys(population(plan.steps)).sort(), held = [];
  mkdirSync(race, { recursive: true });
  const release = () => {
    for (const path of held.splice(0).reverse()) {
      try { rmSync(join(path, 'holder.json'), { force: true }); rmdirSync(path); }
      catch (error) { if (error.code !== 'ENOENT') console.error(`Could not release rerun claim ${path}: ${error.message}`); }
    }
  };
  try {
    for (const group of groups) {
      const path = join(race, '.rerun-group-' + group);
      try { mkdirSync(path); } catch {
        let holder = 'holder pid unavailable';
        try { const saved = json(join(path, 'holder.json')); holder = `holder pid ${saved.pid}, bank ${saved.bank}`; } catch { /* A crash may precede the holder write. */ }
        throw Error(`${group}: another rerun admission is active or uncollected at ${path} (${holder})`);
      }
      held.push(path);
      writeFileSync(join(path, 'holder.json'), JSON.stringify({ pid: process.pid, bank: plan.out }) + '\n', { flag: 'wx' });
    }
    const now = Date.now(), first = bankTimeline(join(race, plan.config.first.bank), { partial: true });
    release.notBefore = first.end;
    if (now < first.end) throw Error('Rerun clock precedes first-bank last receipt (backward clock step)');
    if (existsSync(join(plan.out, 'queue-identity.json')) && now < bankTimeline(plan.out, { partial: true }).end)
      throw Error('Resume clock precedes last receipt (backward clock step)');
    const warnings = [], banks = rerunBanks(race, warnings);
    for (const warning of warnings) console.error(warning);
    for (const other of banks) {
      if (other.problem) throw Error(other.problem);
      if (other.out === plan.out || !other.groups.some(g => groups.includes(g))) continue;
      const span = bankTimeline(other.out, { partial: true });
      if (!span.finished) throw Error(`${other.name}: unfinished rerun of ${other.groups.filter(g => groups.includes(g)).join(', ')}; finish that bank before starting or resuming this rerun`);
      release.notBefore = Math.max(release.notBefore, span.end);
      if (now < span.end) throw Error(`${other.name}: clock precedes last receipt (backward clock step)`);
      if (existsSync(join(plan.out, 'queue-identity.json')) && bankTimeline(plan.out, { partial: true }).start < span.end)
        throw Error(`${plan.name} and ${other.name}: overlapping reruns; cannot resume`);
    }
    return release;
  } catch (error) { release(); throw error; }
}
export function engineRecord(receipt, phase, builds) {
  return { at: phase === 'start' ? receipt.startedAt : receipt.endedAt, phase, step: receipt.id, attempt: receipt.attempt,
    startedAt: receipt.startedAt, ...(phase === 'start' ? receipt.engine : receipt.engineEnd), builds };
}
export function repairEngineHistory(out, steps, pin) {
  const file = join(out, 'engine-starts.jsonl');
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8'), lines = text.trimEnd().split('\n');
  if (!text) return;
  try {
    lines.forEach(line => JSON.parse(line));
    if (!text.endsWith('\n')) {
      writeFileSync(file + '.repair', text + '\n'); renameSync(file + '.repair', file);
      return 'Repaired missing final newline in engine-starts.jsonl';
    }
    return;
  } catch { /* Only a final torn write can be repaired. */ }
  const fragment = lines.pop();
  try { lines.forEach(line => JSON.parse(line)); } catch { throw Error('Malformed engine-starts.jsonl before last line; restore evidence or rerun the whole group'); }
  const receipts = steps.flatMap(step => {
    const file = join(out, step.id + '.receipt.json');
    if (!existsSync(file)) return [];
    const r = json(file);
    return [r];
  });
  const field = key => {
    const match = fragment.match(new RegExp(`"${key}":("(?:[^"\\\\]|\\\\.)*")`));
    return match ? JSON.parse(match[1]) : undefined;
  };
  const step = field('step'), startedAt = field('startedAt');
  if (!fragment || receipts.some(r => step === r.id && startedAt === r.startedAt ||
      ['start', 'end'].some(phase => JSON.stringify(engineRecord(r, phase, pin.builds)).startsWith(fragment))))
    throw Error('Truncated last line of engine-starts.jsonl is referenced by a receipt; restore evidence or rerun the whole group');
  appendFileSync(file + '.torn', fragment + '\n');
  const repaired = lines.length ? lines.join('\n') + '\n' : '';
  writeFileSync(file + '.repair', repaired); renameSync(file + '.repair', file);
  return 'Dropped torn engine-starts.jsonl last line without a matching receipt; saved to engine-starts.jsonl.torn; step will rerun';
}
function engineHistory(out) {
  const steps = json(join(out, 'schedule.json')), entries = readExclusions(out, steps);
  const history = existsSync(join(out, 'engine-starts.jsonl')) ? readFileSync(join(out, 'engine-starts.jsonl'), 'utf8').trimEnd() : '';
  const records = (history ? history.split(/\r?\n/) : []).map(line => {
    try { return JSON.parse(line); } catch { throw Error('Malformed or truncated engine-starts.jsonl; resume the queue to drop an unreceipted final fragment, or rerun the whole group'); }
  });
  const validEngine = e => typeof e?.version === 'string' && !!e.version.trim() && typeof e.build === 'string' && !!e.build.trim();
  if (records.some(s => !validEngine(s) || !['start', 'end'].includes(s.phase) || !steps.some(step => step.id === s.step) || !Number.isInteger(s.attempt) || s.attempt < 1))
    throw Error('Missing or invalid engine version/build history');
  // A first bank may stop early. Validate existing receipts in schedule order.
  const receipts = steps.flatMap(step => {
    const file = join(out, step.id + '.receipt.json');
    return existsSync(file) ? [json(file)] : [];
  });
  for (const r of receipts) {
    const index = steps.findIndex(s => s.id === r.id);
    if (validateSkip(r, steps[index], index, entries)) continue;
    if (!validEngine(r.engine) || !validEngine(r.engineEnd) || !Number.isInteger(r.attempt)) throw Error(`${r.id}: missing receipt engine/engineEnd/attempt`);
    for (const phase of ['start', 'end']) {
      const expected = engineRecord(r, phase, {}), matches = records.filter(s => s.step === r.id && s.attempt === r.attempt && s.startedAt === r.startedAt && s.phase === phase);
      if (matches.length !== 1 || ['at', 'version', 'build'].some(key => matches[0][key] !== expected[key]))
        throw Error(`${r.id}: engine history does not match receipt ${phase} engine ${expected.version} build ${expected.build}; history ${engineText(matches)}`);
    }
  }
  const engines = [...records, ...receipts.filter(r => r.outcome !== 'excluded').flatMap(r => [r.engine, r.engineEnd])];
  return [...new Map(engines.map(s => [JSON.stringify([s.version, s.build]), { version: s.version, build: s.build }])).values()];
}
const engineText = engines => engines.map(e => `${e.version} build ${e.build}`).join(', ');
// Shared by the queue and offline scoring, including reruns.
export async function scoreBankEvidence(out, root, steps, pin, rule, { allowExcluded = false, firstEngines } = {}) {
  bankTimeline(out);
  const engines = engineHistory(out), taskExclusions = readExclusions(out, steps);
  const aborted = Object.fromEntries(Object.keys(population(steps)).map(kind => [kind, { A: 0, B: 0 }]));
  const archives = existsSync(join(out, 'aborted')) ? readdirSync(join(out, 'aborted'), { withFileTypes: true }) : [];
  for (const entry of archives.filter(e => e.isDirectory())) {
    const step = steps.find(s => entry.name.startsWith(s.id + '-') && /^\d+$/.test(entry.name.slice(s.id.length + 1)));
    if (step) aborted[step.kind][step.side]++;
  }
  const rows = [], excluded = [];
  if (allowExcluded) {
    for (const kind of Object.keys(population(steps))) {
      try { rows.push(...await readEvidence(out, root, steps.filter(s => s.kind === kind), pin)); }
      catch (error) {
        if (error.code !== 'EXCLUDED_ROUND') throw error;
        excluded.push({ kind, message: error.message });
      }
    }
  } else rows.push(...await readEvidence(out, root, steps, pin));
  const remaining = steps.filter(s => !excluded.some(e => e.kind === s.kind));
  const result = remaining.length ? judgeRerun(rows, remaining, rule, taskExclusions) : { pass: true, verdicts: [], errors: [], exitCode: 0 };
  if (excluded.length) {
    result.errors.push(...excluded.map(e => e.message)); result.pass = false; result.exitCode = 2;
  }
  if (engines.length > 1) {
    result.errors.push(`Mixed engine versions/builds: ${engineText(engines)}; unscorable pending owner decision`);
    result.pass = false; result.exitCode = 2;
  }
  if (firstEngines && (firstEngines.length !== 1 || engines.length !== 1 || !same(firstEngines[0], engines[0]))) {
    result.errors.push(`Rerun engine ${engineText(engines)} differs from first-bank engine ${engineText(firstEngines)}; unscorable`);
    result.pass = false; result.exitCode = 2;
  }
  return { at: new Date().toISOString(), identity: pin, engines, aborted, excluded, taskExclusions, exclusionsSha256: exclusionManifestHash(out), ...result };
}

// Rescore a finished bank without starting runners or changing its evidence.
export async function scoreFinishedBank(out, root = worktreePath('b160'), { base = here, allowExcluded = false } = {}) {
  if (existsSync(join(out, '.queue-owner'))) throw Error('Bank still has a queue owner');
  if (existsSync(join(out, 'rerun.json'))) {
    const saved = json(join(out, 'rerun.json'));
    const name = out.split(sep).at(-1).replace(/^validation-150b-rerun-/, '');
    const plan = loadRerun(name, { base, W: dirname(dirname(out)) });
    if (!same(saved, plan.config)) throw Error('Saved rerun differs from first bank policy');
    return scoreRerun(plan, root);
  }
  const pin = effectiveIdentity(out, { base }), steps = json(join(out, 'schedule.json'));
  const rule = json(join(out, 'scoring-policy.json')); validateRule(rule);
  const expected = pins(join(base, 'queue.sh'), steps);
  if (Object.entries(expected).some(([k, v]) => pin[k] !== v) ||
      pin.scoringPolicyHash !== sha(JSON.stringify(rule)) ||
      pin.scoringCodeHash !== scoringCodeHash(base)) throw Error('First A/B policy, schedule or scorer pins changed');
  // Full scoring must include every policy group. A rerun may select fewer.
  if (!same(Object.keys(population(steps)).sort(), Object.keys(rule.limits).sort())) throw Error('First bank omits policy groups');
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).trim();
  if (git('rev-parse', 'HEAD') !== pin.builds.B || git('branch', '--show-current') || git('status', '--porcelain', '--untracked-files=normal')) throw Error('Pinned B changed');
  return scoreBankEvidence(out, root, steps, pin, rule, { allowExcluded });
}

// Re-read evidence instead of trusting saved verdict.json files. A passing subset
// may resolve a measured miss; excluded evidence always requires the whole group.
export async function releaseStatus(out, root = worktreePath('b160'), { base = here } = {}) {
  if (existsSync(join(out, 'rerun.json'))) throw Error('Release status needs the first bank');
  const progress = bankTimeline(out, { partial: true });
  if (progress.completed < progress.total) throw Error(`first bank incomplete (${progress.completed} of ${progress.total})`);
  const first = await scoreFinishedBank(out, root, { base, allowExcluded: true });
  const identityHash = sha(readFileSync(join(out, 'queue-identity.json')));
  const bank = out.split(sep).at(-1), race = dirname(out), workspace = dirname(race);
  const droppedMisses = first.taskExclusions.filter(e => droppedRegression(e, first.verdicts.find(v => v.kind === e.kinds[0])?.limit ?? json(join(out, 'scoring-policy.json')).limits[e.kinds[0]]));
  const misses = [...new Set([...droppedMisses.map(e => e.kinds[0]), ...first.verdicts.filter(v => v.regressed).map(v => v.kind), ...first.excluded.map(e => e.kind)])];
  const errors = first.errors.filter(message => !first.excluded.some(e => e.message === message));
  const reruns = Object.fromEntries(misses.map(kind => [kind, []]));
  const spans = [], warnings = [];
  // Discovery reports abandoned pre-launch folders without making release status unusable.
  for (const entry of rerunBanks(race, warnings).sort((a, b) => a.name.localeCompare(b.name))) {
    const folder = entry.out, name = entry.name;
    if (entry.problem) { errors.push(entry.problem); continue; }
    let saved;
    try { saved = json(join(folder, 'rerun.json')); }
    catch { errors.push(`${name}: unreadable rerun manifest`); continue; }
    let span;
    try {
      span = bankTimeline(folder, { partial: true });
      const firstSpan = bankTimeline(join(race, saved.first.bank), { partial: true });
      if (span.start < firstSpan.end) throw Error('Rerun startedAt precedes first-bank last receipt (backward clock step)');
      spans.push({ ...span, name, groups: [...new Set([...(saved.groups || []), ...Object.keys(saved.tasks || {}), ...Object.keys(population(json(join(folder, 'schedule.json'))))])] });
    } catch (error) { errors.push(`${name}: ${error.message}`); }
    if (saved.first?.bank !== bank) continue;
    const selected = misses.filter(kind => saved.groups?.includes(kind) || Object.hasOwn(saved.tasks || {}, kind));
    if (!selected.length) continue;
    let result, problem, build = 'unknown', startedAt, endedAt;
    try {
      const pin = json(join(folder, 'queue-identity.json'));
      build = pin.builds?.B; startedAt = pin.startedAt;
      endedAt = span?.endedAt;
      if (!span) throw Error('Rerun chronology unavailable');
      if (!/^[a-f0-9]{40}$/.test(build) || typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt))) throw Error('Invalid rerun B commit or bank start time');
      if (saved.first.identityHash !== identityHash) throw Error('Rerun references a different first-bank identity');
      const candidates = [root, join(workspace, 'b160'), join(workspace, 'b160-' + pin.builds.B)];
      const harness = candidates.find(path => {
        if (!existsSync(path)) return false;
        try { return execFileSync('/usr/bin/git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] }).trim() === pin.builds.B; }
        catch { return false; }
      });
      if (!harness) throw Error('Pinned rerun B harness unavailable');
      result = await scoreFinishedBank(folder, harness, { base });
      if (result.exitCode === 2) problem = result.errors.join('; ') || 'Incomplete rerun evidence';
    } catch (error) { problem = error.message; }
    if (!Number.isFinite(Date.parse(startedAt))) errors.push(`${name}: rerun chronology unavailable`);
    for (const kind of selected) {
      const whole = !first.excluded.some(e => e.kind === kind) || saved.groups?.includes(kind);
      const original = first.verdicts.find(v => v.kind === kind);
      const needed = [...(original?.tasks.filter(t => t.passB < t.passA || t.slowdown !== null && t.slowdown > original.limit + 1e-12).map(t => t.task) || []), ...droppedMisses.filter(e => e.kinds.includes(kind)).map(e => e.task)];
      const covered = (saved.groups?.includes(kind) || needed.every(task => saved.tasks?.[kind]?.includes(task))) &&
        needed.every(task => !result?.taskExclusions?.some(e => e.task === task && e.kinds.includes(kind)));
      const verdict = problem || result.exitCode === 2 ? 'BLOCKED' : !whole ? 'PARTIAL (whole group required)' : !covered ? 'PARTIAL (slow or lost-pass tasks missing)' : result.verdicts.find(v => v.kind === kind)?.regressed ? 'FAIL' : 'PASS';
      reruns[kind].push({ name, build, startedAt, endedAt, verdict, ...(problem ? { error: problem } : {}) });
    }
  }
  for (const [kind, entries] of Object.entries(reruns)) {
    entries.sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt) || a.name.localeCompare(b.name));
    if (entries.length > 1 && Date.parse(entries.at(-1).endedAt) === Date.parse(entries.at(-2).endedAt)) errors.push(`${kind}: newest rerun receipt end time is ambiguous`);
    // Unfinished evidence cannot be hidden by a later passing rerun.
    if (entries.some(e => e.verdict === 'BLOCKED')) errors.push(`${kind}: blocked rerun evidence`);
  }
  for (let i = 0; i < spans.length; i++) for (const b of spans.slice(i + 1)) {
    const a = spans[i], groups = a.groups.filter(g => b.groups.includes(g));
    if (groups.length && (a.start === b.start || a.start < (b.finished ? b.end : Infinity) && b.start < (a.finished ? a.end : Infinity)))
      errors.push(`${groups.join(', ')}: overlapping reruns ${a.name} and ${b.name}`);
  }
  const unresolved = misses.filter(kind => reruns[kind].at(-1)?.verdict !== 'PASS');
  const blocked = errors.length || unresolved.some(kind => first.excluded.some(e => e.kind === kind) || reruns[kind].at(-1)?.verdict === 'BLOCKED');
  return { first, misses, reruns, errors, warnings, unresolved, exitCode: blocked ? 2 : unresolved.length ? 3 : 0 };
}
export function printReleaseStatus(result) {
  printExclusions(result.first.taskExclusions);
  for (const warning of result.warnings || []) console.error(warning);
  const groups = result.misses.map(kind => `${kind}: rerun bank ${result.reruns[kind].length ? result.reruns[kind].map(r => `${r.name} ${r.verdict} B ${r.build}${r === result.reruns[kind].at(-1) ? ' (newest)' : ''}${r.error ? ' (' + r.error + ')' : ''}`).join(', ') : 'none'}`);
  console.log(`first-bank misses: ${result.misses.join(', ') || 'none'}; ${groups.length ? groups.join('; ') + '; ' : ''}RELEASE ${result.exitCode === 0 ? (result.first.taskExclusions.length ? 'OK WITH DISCLOSED EXCLUSIONS' : 'OK') : 'BLOCKED' + (result.unresolved.length ? ': ' + result.unresolved.join(', ') : '')}`);
  for (const error of result.errors) console.error(error);
}
export function printScore(result, label = 'RELEASE') {
  printExclusions(result.taskExclusions);
  for (const e of result.engines || []) console.log(`engine: ${e.version} build ${e.build}`);
  for (const v of result.verdicts) console.log(`${v.kind}: passing lower-median total A ${v.aTotal.toFixed(3)} s, B ${v.bTotal.toFixed(3)} s; B ${v.slowdown === null ? 'unscored' : (v.slowdown * 100).toFixed(2) + '%'}; limit ${(v.limit * 100).toFixed(1)}%; ${v.unscorable && result.taskExclusions?.some(e => e.kinds.includes(v.kind)) ? 'UNSCORABLE' : v.regressed ? 'FAIL' : result.errors.length ? 'BLOCKED' : 'PASS'}; passes lost ${v.passesLost} (A ${v.passA}, B ${v.passB}); comparable tasks ${v.comparable}`);
  for (const [kind, n] of Object.entries(result.aborted || {})) console.log(`${kind}: aborted attempts: A ${n.A}, B ${n.B}${n.B > n.A ? '; FLAG B > A' : ''}`);
  for (const error of result.errors) console.error(error);
  const missed = result.verdicts.filter(v => v.regressed).map(v => v.kind);
  console.log(`${label} ${result.exitCode === 2 ? 'BLOCKED' + (missed.length ? ': ' + missed.join(', ') : '') : result.pass ? 'PASS' : 'FAIL: ' + missed.join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === '--prepare') {
      if (process.argv.length !== 6) throw Error('Usage: rerun.mjs --prepare NAME FIRST_BANK SELECTION_JSON');
      console.log(prepareRerun(process.argv[3], process.argv[4], json(process.argv[5])));
      process.exitCode = 0;
    } else {
      if (process.argv.length !== 3) throw Error('Usage: rerun.mjs NAME');
      const plan = loadRerun(process.argv[2]); const result = await scoreRerun(plan);
      writeFileSync(join(plan.out, 'verdict.json'), JSON.stringify(result, null, 2) + '\n');
      printScore(result, 'RERUN'); process.exitCode = result.exitCode;
    }
  } catch (error) { console.error(`RERUN BLOCKED: ${error.message}`); process.exitCode = 2; }
}
