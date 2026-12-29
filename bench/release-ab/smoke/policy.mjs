// Release 1.5.0 sample sizes and limits, fixed before execution.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
export const groups = {
  'chrome-haiku': { runs: 2, limit: 0.08, minutes: 4.3, tasks: 'form-travel,form-settings,form-checkout,form-settings-helium,shipping-link,size-guide,demoid,mobile,handoff,inject-order,inject-mail,wikipedia,mdn'.split(',') },
  'native-haiku': { runs: 1, limit: 0.425, minutes: 10.7 * 5 / 10, tasks: 'textedit-two-windows,textedit-replace-save,textedit-insert-line,word-memo,textedit-notes-table'.split(',') },
  'cc-haiku': { runs: 1, limit: 0.347, minutes: 2.2, tasks: 'cc-list-firefox,cc-list-safari,cc-list-native,cc-new-tab-firefox,cc-new-tab-safari'.split(',') },
  'as3-safari': { runs: 1, limit: 0.227, minutes: 3, tasks: 'smoke-red,survey-p09,survey-p10,ao-moss-color,ao-cheapest-mug'.split(',') },
};
export const sha = value => createHash('sha256').update(value).digest('hex');
export function readSmokeSteps() {
  return readFileSync(join(here, 'smoke.steps'), 'utf8').split(/\r?\n/).filter(s => s.trim() && !s.trim().startsWith('#')).map(line => {
    const [id, side, kind, tasks, extra] = line.trim().split(/\s+/);
    if (extra || !tasks) throw Error('Smoke steps need explicit tasks');
    return { id, side, kind, tasks };
  });
}
export function validatePlan(steps) {
  if (JSON.stringify(steps) !== JSON.stringify(readSmokeSteps())) throw Error('Smoke must use the fixed smoke.steps');
  const seen = new Set();
  for (const s of steps) {
    if (!groups[s.kind] || !['A', 'B'].includes(s.side) || seen.has(s.id)) throw Error('Invalid smoke step');
    seen.add(s.id);
  }
  for (const [kind, group] of Object.entries(groups)) for (const side of ['A', 'B']) {
    const tasks = steps.filter(s => s.kind === kind && s.side === side).flatMap(s => s.tasks.split(','));
    if (tasks.length !== group.tasks.length * group.runs || group.tasks.some(t => tasks.filter(x => x === t).length !== group.runs))
      throw Error(`Wrong smoke exposure: ${kind} ${side}`);
  }
}
export function pins(queue, steps) {
  return { queueHash: sha(readFileSync(queue)), stepsHash: sha(JSON.stringify(steps)),
    mainHash: sha(readFileSync(join(here, '../v150/main.steps'))), gateStepsHash: sha(JSON.stringify(readSmokeSteps())),
    policyHash: sha(readFileSync(join(here, 'policy.mjs'))), verdictHash: sha(readFileSync(join(here, 'verdict.mjs'))) };
}
// The gate is the queue's first cycle. Debit these exact side/task/round trials
// from main.steps, then keep the original interleaving of every remaining trial.
export function queuePlan(main) {
  const gate = readSmokeSteps(); validatePlan(gate);
  const key = (s, task) => `${s.kind}/${s.side}/${s.id.match(/-r(\d+)/)?.[1]}/${task}`;
  const paid = new Set();
  for (const s of gate) for (const t of s.tasks.split(',')) {
    const k = key(s, t);
    if (paid.has(k)) throw Error(`Duplicate gate trial: ${k}`);
    paid.add(k);
  }
  const remaining = [];
  for (const s of main) {
    const tasks = s.tasks.split(',').filter(t => !paid.delete(key(s, t)));
    if (tasks.length) remaining.push({ ...s, tasks: tasks.join(',') });
  }
  if (paid.size) throw Error('Gate trial absent from main.steps');
  return [...gate, ...remaining];
}
export function estimate(steps, smoke) {
  const minutes = { 'chrome-haiku': 4.3, 'chrome-opus': 4.5, 'native-haiku': 10.7,
    'safari-haiku': 12, 'firefox-haiku': 7.8, 'as3-safari': 3, 'as3-firefox': 3, 'cc-haiku': 85 / 90 };
  const counts = { 'chrome-haiku': 13, 'chrome-opus': 13, 'native-haiku': 10,
    'safari-haiku': 12, 'firefox-haiku': 12, 'as3-safari': 5, 'as3-firefox': 5, 'cc-haiku': 1 };
  return steps.reduce((total, step) => {
    const n = step.tasks?.split(',').length ?? counts[step.kind];
    if (smoke) return total + (step.kind === 'cc-haiku' ? 2.2 * n
      : groups[step.kind].minutes * n / groups[step.kind].tasks.length);
    return total + minutes[step.kind] * n / counts[step.kind];
  }, 0);
}
export function judge(rows, traced = new Set()) {
  const verdicts = [], errors = [];
  for (const [kind, group] of Object.entries(groups)) {
    const own = rows.filter(r => r.kind === kind), tasks = [];
    let a = 0, b = 0, passA = 0, passB = 0;
    const reasons = [];
    for (const task of group.tasks) {
      const take = side => own.filter(r => r.task === task && r.side === side);
      const A = take('A'), B = take('B');
      if ([A, B].some(rs => rs.length !== group.runs || rs.some(r => !Number.isFinite(r.seconds) || r.seconds <= 0 || typeof r.passed !== 'boolean'))) {
        errors.push(`${kind}/${task}: missing, duplicate or invalid samples`); continue;
      }
      const pa = A.filter(r => r.passed).length, pb = B.filter(r => r.passed).length;
      passA += pa; passB += pb;
      // Mean attempt time uses failures too, so a fast failure cannot silently disappear.
      const ma = A.reduce((s, r) => s + r.seconds, 0) / group.runs;
      const mb = B.reduce((s, r) => s + r.seconds, 0) / group.runs;
      const slowdown = mb / ma - 1;
      const comparable = pa > 0 && pb > 0;
      if (comparable) { a += ma; b += mb; }
      const explained = traced.has(`${kind}/${task}`);
      const advisory = slowdown > 0.25 + 1e-12 ? `${task}: ${(slowdown * 100).toFixed(1)}% slower${explained ? ', traced' : ''}` : null;
      tasks.push({ task, a: ma, b: mb, slowdown, passA: pa, passB: pb, comparable, advisory, traced: explained });
    }
    const slowdown = a > 0 ? b / a - 1 : null;
    if (slowdown !== null && slowdown > group.limit + 1e-12) reasons.push(`group total ${(slowdown * 100).toFixed(1)}% > ${(group.limit * 100).toFixed(1)}%`);
    const comparableTasks = tasks.filter(t => t.comparable).length;
    const minimum = group.tasks.length - 1;
    if (comparableTasks < minimum) errors.push(`${kind}: only ${comparableTasks} of ${group.tasks.length} comparable tasks, need ${minimum}`);
    if (passB <= passA - 2) reasons.push(`group passes ${passA} -> ${passB}`);
    verdicts.push({ kind, runs: group.runs, aTotal: a, bTotal: b, slowdown, limit: group.limit, passA, passB, comparableTasks, tasks, reasons });
  }
  if (rows.some(r => !groups[r.kind] || !groups[r.kind].tasks.includes(r.task) || !['A', 'B'].includes(r.side))) errors.push('Unexpected smoke samples');
  return { pass: !errors.length && verdicts.every(v => !v.reasons.length), verdicts, errors };
}
