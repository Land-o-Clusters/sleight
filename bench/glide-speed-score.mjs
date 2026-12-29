// Adapt recorded attempts to the existing release scorer without inventing runtime proof.
import { lowerMedian, scoreReleaseGroups, RELEASE_POLICY } from './runtime-gate.mjs';
import { TASK_SETS, releaseGroupOf } from './glide-speed-plan.mjs';

export function scoreSpeedBank(plan, attempts, { context = {}, sessionId, stopped, exclusions = [], topUp } = {}) {
  const reasons = [];
  const excluded = new Set(exclusions.filter(item => item.reason?.trim() && item.runtimes?.includes('engine') && item.runtimes?.includes('own')).map(item => item.task));
  const groups = new Map();
  const tasks = [];
  for (const [sequence, row] of plan.entries()) {
    if (excluded.has(row.task)) continue;
    const entry = attempts[sequence], result = entry?.record?.result, recorded = result?.results?.[0];
    if (!entry || entry.stop || !recorded || result.results.length !== 1 ||
        entry.record.task !== row.task || entry.record.run !== row.run || entry.record.runtime !== row.runtime || recorded.task !== row.task ||
        recorded.skipped || !Number.isFinite(recorded.seconds) || recorded.seconds <= 0) {
      reasons.push(`${row.task}/${row.runtime}/r${row.run}: attempt incomplete`); continue;
    }
    const run = { ...recorded, task: row.task, runtime: row.runtime, round: row.run, sequence: sequence + 1,
      sessionId: entry.record.sessionId ?? sessionId, runNonce: entry.record.runNonce,
      buildStart: entry.record.buildStart, buildEnd: entry.record.buildEnd,
      runtimeReceipt: recorded.runtimeReceipt ?? result.runtimeReceipt,
      engineReceipt: recorded.engineReceipt ?? result.engineReceipt,
      processEvidence: entry.record.processEvidence ?? recorded.processEvidence };
    tasks.push(run);
    const id = releaseGroupOf(row.task);
    if (id) { if (!groups.has(id)) groups.set(id, { id, runs: [] }); groups.get(id).runs.push(run); }
  }
  if (stopped) reasons.push(`bank stopped: ${stopped}`);
  const release = scoreReleaseGroups([...groups.values()], context);
  // Claim and app tasks are descriptive only, separate from the held-out release groups.
  const cohorts = Object.fromEntries(Object.entries(TASK_SETS).map(([id, set]) => [id, set.filter(task => !excluded.has(task) && plan.some(row => row.task === task)).map(task => ({ task,
    ...Object.fromEntries(['engine', 'own'].map(side => {
      const rows = tasks.filter(row => row.task === task && row.runtime === side), passes = rows.filter(row => row.passed === true);
      return [side, { runs: rows.length, passes: passes.length, lowerMedianSeconds: lowerMedian(passes.map(row => row.seconds)),
        lowerMedianTurns: lowerMedian(passes.map(row => row.turns).filter(Number.isFinite)) }];
    })) }))]));
  // Descriptive statistics never confer runtime qualification. Keep them even when
  // a missing receipt makes the strict scorer skip a group.
  const expectedGroups = [...new Set(plan.filter(row => !excluded.has(row.task)).map(row => releaseGroupOf(row.task)).filter(Boolean))];
  const descriptiveGroups = expectedGroups.map(id => {
    const group = groups.get(id) ?? { id, runs: [] };
    const result = { id: group.id, engineSeconds: 0, ownSeconds: 0, enginePasses: 0, ownPasses: 0 };
    let complete = true;
    for (const task of new Set(group.runs.map(row => row.task))) {
      for (const side of ['engine', 'own']) {
        const passes = group.runs.filter(row => row.task === task && row.runtime === side && row.passed);
        const median = lowerMedian(passes.map(row => row.seconds));
        if (median === null) complete = false;
        result[side + 'Seconds'] += median ?? 0;
        result[side + 'Passes'] += passes.length;
      }
    }
    const expected = plan.filter(row => !excluded.has(row.task) && releaseGroupOf(row.task) === group.id);
    if (group.runs.length !== expected.length) complete = false;
    const limitPercent = RELEASE_POLICY.limits[group.id] * 100;
    const deltaPercent = complete && result.engineSeconds > 0 ? 100 * (result.ownSeconds / result.engineSeconds - 1) : null;
    return { ...result, complete, deltaPercent, limitPercent, lostPasses: Math.max(0, result.enginePasses - result.ownPasses),
      withinLimit: deltaPercent !== null && deltaPercent <= limitPercent && result.enginePasses - result.ownPasses < RELEASE_POLICY.passDrop };
  });
  const complete = descriptiveGroups.length > 0 && descriptiveGroups.every(group => group.complete);
  const engineSeconds = complete ? descriptiveGroups.reduce((n, group) => n + group.engineSeconds, 0) : null;
  const ownSeconds = complete ? descriptiveGroups.reduce((n, group) => n + group.ownSeconds, 0) : null;
  const descriptive = { groups: descriptiveGroups, missingGroups: descriptiveGroups.filter(group => !group.complete).map(group => group.id),
    total: complete ? { engineSeconds, ownSeconds,
    deltaPercent: engineSeconds > 0 ? 100 * (ownSeconds / engineSeconds - 1) : null,
    lostPasses: descriptiveGroups.reduce((n, group) => n + group.lostPasses, 0), withinLimit: ownSeconds <= engineSeconds } : null };
  return { descriptive, exclusions, topUp, driverIdentityUnavailable: context.driverIdentityUnavailable, passed: release.passed && !reasons.length, reasons: [...reasons, ...release.reasons], release, groups: [...groups.values()], cohorts,
    statistic: 'lower median of passing wall seconds per task; sum per release group',
    scope: 'native and CC native evidence only; all eight groups remain required by scoreReleaseGroups' };
}
