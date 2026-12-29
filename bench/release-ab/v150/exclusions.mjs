// Bank evidence only. This module never imports or starts a runner.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha } from '../smoke/policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const token = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value);
const text = value => typeof value === 'string' && !!value.trim() && value.length <= 2000 && !/[\r\n\x00-\x1f]/.test(value);
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 60000;
const codeKeys = ['queueHash', 'verdictHash', 'scoringCodeHash'];

export function currentCodeHashes(base = here) {
  return { queueHash: sha(readFileSync(join(base, 'queue.sh'))), verdictHash: sha(readFileSync(join(base, '../smoke/verdict.mjs'))),
    scoringCodeHash: sha(JSON.stringify(['rerun.mjs', 'score.mjs', 'exclusions.mjs', 'checkpoint.mjs'].map(file => sha(readFileSync(join(base, file)))))) };
}

function transition(before, after, base) {
  const recipe = json(join(base, 'ql2-migration.json'));
  const current = currentCodeHashes(base);
  if (recipe.version !== 1 || recipe.item !== 'QL2' ||
      codeKeys.some(key => before[key] !== recipe.old[key] || after[key] !== recipe.new[key] || recipe.new[key] !== current[key]) ||
      [...new Set([...Object.keys(before), ...Object.keys(after)])].some(key => !codeKeys.includes(key) && !same(before[key], after[key])))
    throw Error('Tooling migration refuses changes outside the exact QL2 code hashes');
}

// Keep queue-identity.json byte-for-byte intact, including references from reruns.
export function effectiveIdentity(out, { base = here } = {}) {
  const saved = json(join(out, 'queue-identity.json')), file = join(out, 'tooling-migration.json');
  if (!existsSync(file)) return saved;
  const migration = json(file);
  if (migration.version !== 1 || migration.item !== 'QL2' || !text(migration.who) || !text(migration.reason) || !time(migration.at) ||
      migration.identityHash !== sha(readFileSync(join(out, 'queue-identity.json'))) || !same(migration.oldIdentity, saved) ||
      !same(migration.oldHashes, Object.fromEntries(codeKeys.map(key => [key, saved[key]]))) ||
      !same(migration.newHashes, Object.fromEntries(codeKeys.map(key => [key, migration.newIdentity?.[key]]))))
    throw Error('Invalid tooling migration evidence');
  transition(saved, migration.newIdentity, base);
  return migration.newIdentity;
}

export function migrateTooling(out, current, reason, { base = here, who = userInfo().username } = {}) {
  if (!text(reason) || !text(who)) throw Error('Tooling migration needs a reason and actor');
  const before = json(join(out, 'queue-identity.json'));
  if (existsSync(join(out, 'tooling-migration.json'))) {
    if (!same(effectiveIdentity(out, { base }), current)) throw Error('Migration target changed');
    return false;
  }
  if (same(before, current)) throw Error('Bank already uses current tooling');
  transition(before, current, base);
  const record = { version: 1, item: 'QL2', at: new Date().toISOString(), who, reason,
    identityHash: sha(readFileSync(join(out, 'queue-identity.json'))), oldIdentity: before, newIdentity: current,
    oldHashes: Object.fromEntries(codeKeys.map(key => [key, before[key]])), newHashes: Object.fromEntries(codeKeys.map(key => [key, current[key]])) };
  writeFileSync(join(out, 'tooling-migration.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  appendFileSync(join(out, 'queue.log'), `${record.at} tooling migration QL2 ${JSON.stringify(record)}\n`);
  return true;
}

export const exclusionCap = n => Math.max(1, Math.floor(n * 0.2));
export const exclusionFloor = n => Math.max(1, n - exclusionCap(n));
export const exclusionManifestHash = out => existsSync(join(out, 'exclusions.json')) ? sha(readFileSync(join(out, 'exclusions.json'))) : null;
const taskList = (steps, kind) => [...new Set(steps.filter(s => s.kind === kind).flatMap(s => s.tasks.split(',')))];
function evidenceFile(out, file) {
  if (typeof file !== 'string' || file !== relative(out, resolve(out, file)) || !realpathSync(resolve(out, file)).startsWith(realpathSync(out) + sep))
    throw Error('Exclusion evidence escapes bank');
  return resolve(out, file);
}
function priorReceipts(out, steps, index, at) {
  return sha(JSON.stringify(steps.slice(0, index).map(step => {
    const bytes = readFileSync(join(out, step.id + '.receipt.json')), receipt = JSON.parse(bytes);
    if (receipt.rc !== 0 || !time(receipt.endedAt) || Date.parse(receipt.endedAt) > Date.parse(at) ||
        readFileSync(join(out, step.id + '.rc'), 'utf8').trim() !== '0') throw Error('Exclusion prior receipt chronology changed');
    return sha(bytes);
  }).sort()));
}
// These world tasks use the same acquireFixture(ctx, 'finder', ...) setup in bench/world/tasks.mjs.
const finderFixture = new Set(['finder-rename', 'finder-create-folder', 'finder-move']);
function failureTask(log, step, task) {
  for (const candidate of step.tasks.split(',')) {
    const line = log.split(/\r?\n/).find(line => new RegExp('^FAIL \\S+ ' + candidate + ' #\\d+ .*', 'u').test(line) && /Fixture setup failed|[Rr]unner (?:failed|failure|stopped|crashed)/.test(line));
    if (line && (candidate === task || finderFixture.has(task) && finderFixture.has(candidate) && /Fixture setup failed/.test(line))) return candidate;
  }
  throw Error(`${task}: no recorded runner or fixture failure for task`);
}
function samples(out, steps, index, task, kind, bank = out) {
  const dropped = { A: [], B: [] };
  for (const step of steps.slice(0, index + 1).filter(s => s.kind === kind)) {
    const file = join(out, step.id + '.receipt.json');
    if (!existsSync(file)) continue;
    const receipt = json(file);
    if (!receipt.tasks.split(',').includes(task)) continue;
    let rows;
    const native = ['native-haiku', 'cc-haiku'].includes(kind);
    const local = join(out, step.id + (native ? '.json' : ''));
    const result = existsSync(local) ? local : receipt.result;
    if (result && existsSync(result)) {
      const raw = json(native ? result : join(result, 'results.json'));
      if (!native && receipt.root) {
        // Browser result files store wallMs and grading evidence, not scored passed/seconds.
        // Use only the recorded harness at its pinned commit, exactly as readEvidence does.
        const git = (...args) => execFileSync('/usr/bin/git', ['-C', receipt.root, ...args], {encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL'}).trim();
        if (git('rev-parse', 'HEAD') !== json(join(bank, 'queue-identity.json')).builds[step.side] || git('status', '--porcelain', '--untracked-files=no'))
          throw Error('Dropped browser samples need the unchanged pinned harness');
        const { loadRound } = createRequire(import.meta.url)(join(receipt.root, 'bench/fowl/race-score.mjs'));
        rows = loadRound(result).rows;
      } else rows = Array.isArray(raw) ? raw.map(r => ({...r, task: r.task.name})) : raw.results;
    } else if (existsSync(join(out, step.id + '.log'))) {
      rows = readFileSync(join(out, step.id + '.log'), 'utf8').split(/\r?\n/).flatMap(line => {
        const match = line.match(/^(PASS|FAIL) \S+ (\S+) #\d+ ([\d.]+)s(?: |$)/);
        return match ? [{task:match[2], passed:match[1] === 'PASS', seconds:Number(match[3])}] : [];
      });
    } else rows = [];
    if (!Array.isArray(rows)) throw Error('Invalid dropped sample evidence');
    for (const row of rows.filter(r => r.task === task)) {
      if (!Number.isFinite(row.seconds) || row.seconds < 0 || typeof row.passed !== 'boolean') throw Error('Invalid dropped sample');
      dropped[step.side].push({ step: step.id, passed: !!(row.passed || row.cleanupContained && row.taskPassed), seconds: row.seconds });
    }
  }
  return dropped;
}
export function readExclusions(out, steps, visited = new Set()) {
  out = resolve(out);
  if (visited.has(out)) throw Error('Cyclic inherited exclusion evidence');
  visited = new Set([...visited, out]);
  const file = join(out, 'exclusions.json');
  if (!existsSync(file)) return [];
  steps ??= json(join(out, 'schedule.json'));
  const manifest = json(file), identityBytes = readFileSync(join(out, 'queue-identity.json'));
  if (manifest.version !== 2 || manifest.identityHash !== sha(identityBytes) ||
      manifest.stepsHash !== sha(JSON.stringify(steps)) || JSON.parse(identityBytes).stepsHash !== manifest.stepsHash || !Array.isArray(manifest.entries))
    throw Error('Exclusions do not match the bank identity and schedule');
  const seen = new Set(), log = readFileSync(join(out, 'queue.log'), 'utf8');
  for (const entry of manifest.entries) {
    const kind = entry.kinds?.[0], key = `${kind}/${entry.task}`, boundary = steps[entry.fromIndex];
    if (!token(entry.task) || !token(kind) || seen.has(key) || !text(entry.reason) || !text(entry.who) || !time(entry.at) ||
        !Number.isInteger(entry.fromIndex) || !boundary || entry.fromStep !== boundary.id ||
        !same(entry.sides, ['A', 'B']) || entry.kinds.length !== 1 ||
        ['A', 'B'].some(side => !steps.some(s => s.kind === kind && s.side === side && s.tasks.split(',').includes(entry.task))))
      throw Error('Invalid or asymmetric task exclusion');
    seen.add(key);
    if (!log.split('\n').includes(`${entry.at} excluded task ${JSON.stringify(entry)}`)) throw Error('Missing exclusion queue log evidence');
    if (priorReceipts(out, steps, entry.fromIndex, entry.at) !== entry.priorReceiptsHash) throw Error('Exclusion prior receipts hash changed');
    for (const step of steps.slice(entry.fromIndex)) {
      const receiptFile = join(out, step.id + '.receipt.json');
      if (existsSync(receiptFile) && (!time(json(receiptFile).startedAt) || Date.parse(json(receiptFile).startedAt) < Date.parse(entry.at)))
        throw Error('Exclusion is backdated or progress does not match receipts');
    }
    if (entry.inherited) {
      const rerun = json(join(out, 'rerun.json')), source = join(dirname(out), rerun.first.bank);
      if (entry.inherited.bank !== rerun.first.bank || entry.inherited.manifestSha256 !== exclusionManifestHash(source) ||
          sha(readFileSync(join(source, 'queue-identity.json'))) !== rerun.first.identityHash) throw Error('Inherited exclusion source changed');
      const original = readExclusions(source, undefined, visited).find(e => e.task === entry.task && e.kinds[0] === kind);
      if (!original || entry.inherited.entrySha256 !== sha(JSON.stringify(original)) ||
          !same(entry.failure, original.failure) || !same(entry.dropped, original.dropped)) throw Error('Inherited exclusion evidence changed');
    } else {
      if (boundary.kind !== kind || !boundary.tasks.split(',').includes(entry.task)) throw Error('task did not fail at the resume boundary');
      const f = entry.failure;
      if (!f || !f.archivedAttempt?.startsWith(`aborted/${boundary.id}-`) ||
          f.receipt !== `${f.archivedAttempt}/${boundary.id}.receipt.json` || f.log !== `${f.archivedAttempt}/${boundary.id}.log`) throw Error('Missing archived failure evidence');
      const bytes = readFileSync(evidenceFile(out, f.receipt)), logBytes = readFileSync(evidenceFile(out, f.log)), receipt = JSON.parse(bytes);
      if (sha(bytes) !== f.receiptSha256 || sha(logBytes) !== f.logSha256 || receipt.rc === 0 || !Number.isInteger(receipt.rc) || receipt.signal ||
          receipt.runnerRc !== f.runnerRc || receipt.reason !== f.reason || !time(receipt.endedAt) || Date.parse(receipt.endedAt) > Date.parse(entry.at) ||
          ['id', 'kind', 'side'].some(key => receipt[key] !== boundary[key]) ||
          receipt.tasks !== executionStep(boundary, entry.fromIndex, manifest.entries.filter(e => e.failure?.archivedAttempt !== f.archivedAttempt && Date.parse(e.at) <= Date.parse(receipt.startedAt)))?.tasks ||
          receipt.tasks !== boundary.tasks && receipt.scheduledTasks !== boundary.tasks ||
          failureTask(logBytes.toString(), boundary, entry.task) !== f.task) throw Error('Changed or invalid exclusion failure evidence');
      // Reconstruct the snapshot using the immutable failed attempt and earlier completed receipts.
      const archivedRoot = join(out, f.archivedAttempt);
      const snapshot = samples(out, steps, entry.fromIndex - 1, entry.task, kind);
      const failedSamples = samples(archivedRoot, [boundary], 0, entry.task, kind, out);
      for (const side of ['A','B']) snapshot[side].push(...failedSamples[side]);
      if (!same(snapshot, entry.dropped)) throw Error('Dropped sample evidence changed');
    }
    if (['A','B'].some(side => !Array.isArray(entry.dropped?.[side]) || entry.dropped[side].some(r => !token(r.step) || typeof r.passed !== 'boolean' || !Number.isFinite(r.seconds) || r.seconds < 0)))
      throw Error('Invalid dropped samples');
  }
  enforceCaps(steps, manifest.entries);
  return manifest.entries;
}
function enforceCaps(steps, entries) {
  for (const kind of new Set(entries.map(e => e.kinds[0]))) {
    const n = taskList(steps, kind).length, excluded = entries.filter(e => e.kinds.includes(kind)).length;
    if (excluded > exclusionCap(n) || n - excluded < exclusionFloor(n))
      throw Error(`${kind}: exclusion cap ${exclusionCap(n)} of ${n}; ${n - excluded} left, need ${exclusionFloor(n)}; larger exclusion needs owner approval`);
  }
}

export const excludedTask = (entries, kind, task) => entries.some(e => e.task === task && e.kinds.includes(kind));
export function executionStep(step, index, entries) {
  const tasks = step.tasks.split(',').filter(task => !entries.some(e => e.fromIndex <= index && e.task === task && e.kinds.includes(step.kind)));
  return tasks.length ? { ...step, tasks: tasks.join(',') } : null;
}
export function validateSkip(receipt, step, index, entries) {
  if (receipt?.outcome !== 'excluded') return false;
  const expected = entries.filter(e => e.fromIndex <= index && e.kinds.includes(step.kind) && step.tasks.split(',').includes(e.task));
  if (executionStep(step, index, entries) || !same(receipt.exclusions, expected) ||
      ['id', 'side', 'kind', 'tasks'].some(key => receipt[key] !== step[key]) || receipt.rc !== 0 || receipt.runnerRc !== null || receipt.result)
    throw Error(`${step.id}: invalid exclusion receipt`);
  return true;
}

export function addExclusion(out, tasks, reason, { kind, who = userInfo().username } = {}) {
  tasks = Array.isArray(tasks) ? tasks : [tasks];
  if (!token(kind)) throw Error('Exclusion needs an explicit kind');
  if (!tasks.length || new Set(tasks).size !== tasks.length || tasks.some(task => !token(task)) || !text(reason) || !text(who)) throw Error('Exclusion needs tasks, reason and actor');
  const steps = json(join(out, 'schedule.json')), entries = readExclusions(out, steps);
  for (const task of tasks) {
    if (excludedTask(entries, kind, task)) throw Error('Task is already excluded; existing evidence is immutable');
    if (!taskList(steps, kind).includes(task)) throw Error(`Task is absent from the pinned schedule kind ${kind}: ${task}`);
  }
  const fromIndex = steps.findIndex(step => !existsSync(join(out, step.id + '.rc')) || readFileSync(join(out, step.id + '.rc'), 'utf8').trim() !== '0');
  const step = steps[fromIndex], receiptFile = step && join(out, step.id + '.receipt.json');
  if (!step || step.kind !== kind || tasks.some(task => !step.tasks.split(',').includes(task)) || !existsSync(receiptFile) ||
      json(receiptFile).rc === 0 || !existsSync(join(out, step.id + '.log'))) throw Error('task did not fail at the resume boundary');
  const receipt = json(receiptFile), logBytes = readFileSync(join(out, step.id + '.log'));
  const at = new Date().toISOString(), archivedAttempt = `aborted/${step.id}-${Date.now()}`;
  const added = tasks.map(task => ({ task, kinds: [kind], sides: ['A','B'], fromIndex, fromStep: step.id, at, who, reason,
    priorReceiptsHash: priorReceipts(out, steps, fromIndex, at),
    failure: { archivedAttempt, receipt: `${archivedAttempt}/${step.id}.receipt.json`, receiptSha256: sha(readFileSync(receiptFile)),
      log: `${archivedAttempt}/${step.id}.log`, logSha256: sha(logBytes), task: failureTask(logBytes.toString(), step, task),
      runnerRc: receipt.runnerRc, reason: receipt.reason,
      abortedAttempts: existsSync(join(out, 'aborted')) ? readdirSync(join(out, 'aborted')).filter(name => name.startsWith(step.id + '-')).length : 0 },
    dropped: samples(out, steps, fromIndex, task, kind) }));
  enforceCaps(steps, [...entries, ...added]);
  if (!Number.isInteger(receipt.rc) || receipt.signal || !time(receipt.endedAt) || Date.parse(receipt.endedAt) > Date.parse(at) ||
      ['id','kind','side'].some(key => receipt[key] !== step[key]) ||
      receipt.tasks !== executionStep(step, fromIndex, entries)?.tasks || receipt.tasks !== step.tasks && receipt.scheduledTasks !== step.tasks) throw Error('Invalid failed attempt receipt');
  // Archive before publication, while the CLI owns the bank. The next resume must not move this evidence again.
  mkdirSync(join(out, 'aborted'), {recursive:true});
  mkdirSync(join(out, archivedAttempt));
  for (const suffix of ['', '.json', '.log', '.rc', '.receipt.json', '.receipts']) if (existsSync(join(out, step.id + suffix)))
    renameSync(join(out, step.id + suffix), join(out, archivedAttempt, step.id + suffix));
  publishExclusions(out, steps, entries, added);
  return Array.isArray(arguments[1]) ? added : added[0];
}
function publishExclusions(out, steps, entries, added) {
  enforceCaps(steps, [...entries, ...added]);
  const file = join(out, 'exclusions.json');
  const manifest = { version: 2, identityHash: sha(readFileSync(join(out, 'queue-identity.json'))), stepsHash: sha(JSON.stringify(steps)), entries: [...entries, ...added] };
  rmSync(file + '.tmp', {force:true});
  writeFileSync(file + '.tmp', JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  for (const entry of added) appendFileSync(join(out, 'queue.log'), `${entry.at} excluded task ${JSON.stringify(entry)}\n`);
  renameSync(file + '.tmp', file);
  readExclusions(out, steps);
}
export function inheritExclusions(out, source, originals) {
  const steps = json(join(out, 'schedule.json')), entries = readExclusions(out, steps), at = new Date().toISOString();
  const verified = readExclusions(source);
  const added = originals.filter(e => taskList(steps, e.kinds[0]).includes(e.task) && !excludedTask(entries, e.kinds[0], e.task)).map(e => {
    if (!verified.some(v => same(v,e))) throw Error('Unverified inherited exclusion');
    return {...e, fromIndex:0, fromStep:steps[0].id, at, priorReceiptsHash:sha('[]'),
      inherited:{bank:source.split(sep).at(-1), manifestSha256:exclusionManifestHash(source), entrySha256:sha(JSON.stringify(e))}};
  });
  if (added.length) publishExclusions(out, steps, entries, added);
}
export function droppedRegression(entry, limit) {
  const A = entry.dropped.A, B = entry.dropped.B, mean = rows => rows.length ? rows.reduce((s,r)=>s+r.seconds,0)/rows.length : null;
  return B.filter(r=>r.passed).length < A.filter(r=>r.passed).length || mean(A) > 0 && mean(B) !== null && mean(B) > mean(A) * (1 + limit) + 1e-12;
}
export function printExclusions(entries = []) {
  for (const e of entries) {
    console.log(`EXCLUDED ${e.task} (${e.kinds.join(', ')}, A and B) from ${e.fromStep}: ${e.reason}; ${e.who} at ${e.at}`);
    console.log(`  evidence: ${e.failure.receipt} sha256=${e.failure.receiptSha256}; ${e.failure.log} sha256=${e.failure.logSha256}; failed task=${e.failure.task}; runnerRc=${e.failure.runnerRc}; ${e.failure.reason}`);
    if (e.inherited) console.log(`  inherited from ${e.inherited.bank}, manifest sha256=${e.inherited.manifestSha256}`);
    for (const side of ['A','B']) {
      const rows = e.dropped[side], mean = rows.length ? (rows.reduce((s,r)=>s+r.seconds,0)/rows.length).toFixed(3) : 'none';
      console.log(`  dropped ${side}: ${rows.length} samples, ${rows.filter(r=>r.passed).length} passes, mean ${mean} s`);
      for (const row of rows) console.log(`    ${row.step} ${side} seconds=${row.seconds} passed=${row.passed}`);
    }
  }
}
