// GVP1 V2 and the owner's 2026-11-11 ruling. No live imports.
import { readFileSync } from 'node:fs';
import { scoreboard, scoreboardMarkdown, hasTimingTelemetry, scoredSeconds, timedTelemetry } from './scoreboard.mjs';
import { exclusionCap, exclusionFloor } from '../v150/exclusions.mjs';
import { fastPlan } from './fastbench.mjs';

export const SUITE = JSON.parse(readFileSync(new URL('../tripwire.json', import.meta.url))).groups;
// chromium1: Chrome and Helium with turbo off. Smoke-only, never part of the release bank, its groups or its score.
export const EDITOR_TASKS = ['site-edit', 'site-publish'];
export const PLAIN_GROUPS = ['plain-chrome-haiku', 'plain-helium-haiku'];
const TASKS = { ...SUITE, ...Object.fromEntries(PLAIN_GROUPS.map(kind => [kind, [...SUITE['chrome-haiku'], ...EDITOR_TASKS]])) };
// A is the current public release, v1.6.8 (2026-12-24). It sits on the release line, not the 2.0 line, so the
// candidate's ancestry is still checked against 1.6.0 FINAL (GVP1 E1).
export const BASELINE = '538dce74183107ab718a9f17bf3895a4b0785485';
export const BASELINE_TAG = 'v1.6.8';
export const LINE_BASE = 'd51f2a52';
export const ENGINE_GROUPS = ['native-haiku', 'safari-haiku', 'firefox-haiku', 'as3-safari', 'as3-firefox', 'cc-haiku'];
const CANARY = {
  'native-haiku': ['textedit-edit', 'finder-rename'],
  'safari-haiku': ['shipping-link', 'form-travel'],
  'firefox-haiku': ['mdn', 'handoff'],
  'cc-haiku': ['cc-new-tab-safari', 'cc-dropdown-safari'],
  'as3-safari': ['smoke-red', 'survey-p09'],
  'as3-firefox': ['smoke-red', 'survey-p10'],
};
export const CHROME_GROUPS = ['chrome-haiku', 'chrome-opus'];
export const GROUPS = [...ENGINE_GROUPS, ...CHROME_GROUPS];
export const LIMITS = Object.fromEntries(GROUPS.map(kind => [kind,
  ['chrome-haiku', 'firefox-haiku', 'as3-firefox'].includes(kind) ? .08 : .2]));
export const counts = kind => kind === 'chrome-haiku' ? 5 : kind === 'chrome-opus' ? 1 : 3;
export const lowerMedian = values => values.length ? [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] : null;
export const rowId = row => `${row.kind}-${row.task}-${row.side}-r${row.round}`;
export const scoringFile = file => ['bench/release-ab/v200/plan.mjs', 'bench/release-ab/tripwire.json',
  'bench/card-time.mjs', 'bench/post-run.mjs', 'bench/release-ab/v200/slot.mjs', 'bench/fowl/checkout-grade.mjs', 'bench/world/cc-held-out.mjs',
  'bench/fowl/race-score.mjs', 'bench/release-ab/v150/exclusions.mjs', 'bench/release-ab/v200/runner.mjs',
  'bench/release-ab/v200/queue.mjs', 'bench/release-ab/v200/scoreboard.mjs', 'bench/timing.mjs', 'bench/glide-preflight.mjs'].includes(file);

export const cloudTasks = new Set(['native-haiku/textedit-edit', 'native-haiku/finder-rename',
  'as3-firefox/survey-p10', 'firefox-haiku/handoff', 'firefox-haiku/mdn', 'as3-firefox/smoke-red',
  'safari-haiku/shipping-link', 'as3-safari/smoke-red', 'cc-haiku/cc-new-tab-safari']);
export function assertCloudRow(row) {
  if (row.side !== 'G' || row.runtimeEnv !== 'own' || !cloudTasks.has(row.kind + '/' + row.task))
    throw Error('CLOUD_GLIDE_ONLY');
}

export function plan({ fast = false, cloud = false, smoke = false, paired = false, canary = false, verifyAfter = false, topup = [], smokeGroup, smokeTarget, smokeRounds = 1 } = {}) {
  if (fast) {
    if (!smoke || cloud || paired || canary || verifyAfter || topup.length || smokeGroup || smokeTarget || smokeRounds !== 1)
      throw Error('Use --fast alone in the development smoke');
    return fastPlan();
  }
  if (cloud && (!smoke || paired || canary || topup.length || smokeGroup || smokeTarget || smokeRounds !== 1))
    throw Error('CLOUD_GLIDE_ONLY');
  if (paired && !smoke) throw Error('--paired is smoke-only');
  if (canary && (!paired || smokeGroup || smokeTarget || smokeRounds !== 1))
    throw Error('Canary requires a full paired selection and one round');
  if (verifyAfter && !paired) throw Error('Verify-after requires a paired smoke');
  if ((smokeGroup || smokeTarget || smokeRounds !== 1) && !smoke) throw Error('Selection is smoke-only');
  if (smokeGroup && (![...GROUPS, ...PLAIN_GROUPS].includes(smokeGroup) || smokeTarget)) throw Error('INVALID_GROUP');
  if (smokeTarget && !ENGINE_GROUPS.some(kind => SUITE[kind].some(task => smokeTarget === `${kind}/${task}`))) throw Error('INVALID_TASK');
  if (!Number.isInteger(smokeRounds) || smokeRounds < 1 || smokeRounds > 5) throw Error('INVALID_ROUNDS');
  const rows = [];
  const smokeKinds = canary ? Object.keys(CANARY) : smokeGroup ? [smokeGroup] : ENGINE_GROUPS;
  const phases = smoke ? [smokeKinds] : topup.length ? [topup] : [ENGINE_GROUPS, CHROME_GROUPS];
  for (const kinds of phases) for (const round of smoke ? Array.from({ length: smokeRounds }, (_, i) => i + 1) : topup.length ? [4, 5] : [1, 2, 3, 4, 5]) {
    for (const kind of kinds) {
      if (!smoke && !topup.length && round > counts(kind)) continue;
      for (const task of canary ? CANARY[kind] : TASKS[kind]) {
        if (!TASKS[kind].includes(task)) throw Error(`Canary task missing from tripwire: ${kind}/${task}`);
        if (smokeTarget && smokeTarget !== `${kind}/${task}`) continue;
        // A paired smoke (owner, 2026-11-19: the engine-against-Glide scoreboard) runs the engine path (E) and Glide (G) on
        // the same build for each slot, alternating which side goes first from one slot to the next.
        const first = canary ? rows.length % 4 === 0 : (TASKS[kind].indexOf(task) + round) % 2;
        const sides = smoke ? paired ? (first ? ['E', 'G'] : ['G', 'E']) : ['G'] : ENGINE_GROUPS.includes(kind)
          ? round % 2 ? ['E', 'G'] : ['G', 'E']
          : round % 2 ? ['A', 'G'] : ['G', 'A'];
        // Native slots and top-ups compare E/G. Baseline A runs on Chrome only.
        for (const side of topup.length ? sides.filter(side => side !== 'A') : sides) {
          const row = { kind, task, round, side, runtime: side === 'G' ? 'own' : 'engine',
            runtimeEnv: side === 'G' ? smoke ? 'own' : null : 'engine',
            ...side === 'G' && verifyAfter ? { verifyAfter: true } : {} };
          rows.push({ ...row, id: rowId(row) });
        }
      }
    }
  }
  if (cloud) {
    const selected = rows.filter(row => cloudTasks.has(row.kind + '/' + row.task));
    if (selected.length !== cloudTasks.size) throw Error('CLOUD_SCHEDULE_CHANGED');
    selected.forEach(assertCloudRow);
    return selected;
  }
  return rows;
}

function compare(rows, kinds, left, right) {
  return kinds.map(kind => {
    let a = 0, b = 0, rawA = 0, rawB = 0, passA = 0, passB = 0;
    const tasks = SUITE[kind].map(task => {
      const samples = side => rows.filter(r => r.kind === kind && r.task === task && r.side === side && !r.excluded && !r.voidReason);
      const A = samples(left), B = samples(right), pa = A.filter(r => r.passed), pb = B.filter(r => r.passed);
      passA += pa.length; passB += pb.length;
      const x = lowerMedian(pa.filter(timedTelemetry).map(scoredSeconds)), y = lowerMedian(pb.filter(timedTelemetry).map(scoredSeconds));
      if (x !== null && y !== null) {
        a += x; b += y;
        rawA += lowerMedian(pa.filter(timedTelemetry).map(r => r.seconds));
        rawB += lowerMedian(pb.filter(timedTelemetry).map(r => r.seconds));
      }
      return { task, passA: pa.length, passB: pb.length, comparable: x !== null && y !== null,
        aSeconds: x, bSeconds: y, aTurns: lowerMedian(pa.filter(timedTelemetry).map(r => r.turns)),
        bTurns: lowerMedian(pb.filter(timedTelemetry).map(r => r.turns)) };
    });
    const comparable = tasks.filter(t => t.comparable).length;
    const excluded = SUITE[kind].filter(task => rows.some(r => r.kind === kind && r.task === task && r.excluded)).length;
    const minimum = excluded ? exclusionFloor(SUITE[kind].length) : 1;
    const slowdown = comparable && a > 0 ? b / a - 1 : null;
    return { kind, left, right, aTotal: a, bTotal: b, rawA, rawB, passA, passB, comparable, excluded, minimum, slowdown, limit: LIMITS[kind],
      pass: excluded <= exclusionCap(SUITE[kind].length) && comparable >= minimum && passA - passB < 2 &&
        slowdown !== null && slowdown <= LIMITS[kind] + 1e-12, tasks };
  });
}

export function score(rows, { checkpoint = false, topup = [] } = {}) {
  const errors = [], expected = checkpoint ? plan().filter(r => ENGINE_GROUPS.includes(r.kind) && r.round === 1) : [...plan(), ...(topup.length ? plan({ topup }) : [])];
  let missing = 0;
  const ids = new Set(expected.map(r => r.id));
  if (rows.some(r => !ids.has(r.id))) errors.push('Unexpected trial');
  for (const row of expected) {
    const found = rows.filter(r => r.id === row.id);
    if (found.length !== 1) { errors.push(`${row.id}: missing or duplicate`); continue; }
    const value = found[0];
    if (['kind', 'task', 'round', 'side', 'runtime'].some(key => value[key] !== row[key])) errors.push(`${row.id}: identity differs`);
    if (value.voidReason) missing++;
    else if (value.excluded) {
      if (typeof value.reason !== 'string' || !value.reason.trim()) errors.push(`${row.id}: exclusion has no reason`);
    } else if ((row.side !== 'G' ? value.noGlideLeak !== true : ENGINE_GROUPS.includes(row.kind) &&
        value.glideServed !== true && !(value.passed === false && value.cause === 'NO_GLIDE_RECEIPT')) || typeof value.passed !== 'boolean' ||
        !Number.isFinite(value.seconds) || value.seconds < 0 || value.passed && value.telemetryIncomplete === true) errors.push(`${row.id}: invalid result or serving runtime`);
  }
  // Exclusions apply to the whole task/group across every side and round.
  for (const kind of GROUPS) for (const task of SUITE[kind]) {
    const samples = rows.filter(r => r.kind === kind && r.task === task);
    if (samples.some(r => r.excluded) && samples.some(r => !r.excluded)) errors.push(`${kind}/${task}: asymmetric exclusion`);
  }
  const speed = compare(rows, ENGINE_GROUPS, 'E', 'G');
  // Native E/G top-ups do not change the Chrome-only A/G release reading.
  const release = compare(rows.filter(r => r.round <= counts(r.kind)), checkpoint ? [] : CHROME_GROUPS, 'A', 'G');
  const engineTotal = speed.reduce((n, g) => n + g.aTotal, 0), glideTotal = speed.reduce((n, g) => n + g.bTotal, 0);
  const groupsPass = speed.every(g => g.pass), aggregatePass = glideTotal <= engineTotal + 1e-9;
  const releasePass = release.every(g => g.pass);
  const needsTopup = !missing && !checkpoint && !topup.length && !errors.length && groupsPass && !aggregatePass;
  // Largest G-over-E relative gaps, stable in suite order on a tie. Persist before more trials.
  const largest = needsTopup ? [...speed].sort((a, b) => b.slowdown - a.slowdown).slice(0, 2).map(g => g.kind) : [];
  const passLoss = [...speed, ...release].filter(g => g.passA - g.passB >= 2).map(g => `${g.kind} ${g.left}/${g.right}`);
  const causeCounts = {};
  for (const row of rows) if (row.cause) causeCounts[row.cause] = (causeCounts[row.cause] ?? 0) + 1;
  return { statistic: 'passing-median', checkpoint, causeCounts, errors, speed, release, engineTotal, glideTotal,
    groupsPass, aggregatePass, releasePass, passLoss, needsTopup, topup: largest, final: !missing && !checkpoint && !needsTopup,
    ...(missing && { status: 'incomplete', missing }),
    pass: missing ? null : !errors.length && (checkpoint ? !passLoss.length : groupsPass && releasePass && aggregatePass) };
}

function verifyAfterGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (row.flags?.SLEIGHT_GLIDE_VERIFY_AFTER !== '1') continue;
    const group = groups.get(row.kind) ?? {
      kind: row.kind, slots: 0, slotsWithRecords: 0, inputs: 0,
      families: {}, refusals: { core: 0, K: 0, latch: 0, other: 0 },
    };
    groups.set(row.kind, group);
    group.slots++;
    if (row.verifyAfterTrace?.inputs) group.slotsWithRecords++;
    group.inputs += row.verifyAfterTrace?.inputs ?? 0;
    for (const [family, counts] of Object.entries(row.verifyAfterTrace?.families ?? {})) {
      const total = group.families[family] ??= { inputs: 0, unverified: 0, wrongTarget: 0, unknown: 0 };
      for (const key of Object.keys(total)) total[key] += counts[key];
    }
    for (const key of Object.keys(group.refusals)) group.refusals[key] += row.transcript?.refusalClasses?.[key] ?? 0;
  }
  return [...groups.values()];
}
export function summary(rows, scheduled, stopped, verdict, { paired = false, conformance } = {}) {
  const voids = rows.filter(row => row.voidReason).length;
  if (voids && !verdict) verdict = { status: 'incomplete', missing: voids, pass: null, final: false };
  const ran = rows.filter(r => !r.excluded && !r.skipped && !r.voidReason), passed = ran.filter(r => r.passed).length;
  // Preserve the statistical verdict and pre-cleanup task grades separately.
  const total = scheduled.length - rows.filter(row => row.outsideSelection).length;
  const clean = ran.filter(row => row.passed === true && !row.childFailed &&
    (!row.class || row.class === 'pass')).length;
  const selection = { total, passed: clean, failed: ran.length - clean, missing: total - ran.length,
    ok: !stopped && total > 0 && clean === total && ran.length === total };
  const verifyAfter = verifyAfterGroups(ran), measured = ran.filter(hasTimingTelemetry);
  return { selection, planned: scheduled.length, arms: Object.fromEntries(['A', 'E', 'G'].map(side =>
    [side, scheduled.filter(row => row.side === side).length])), ran: ran.length, passed, failed: ran.length - passed,
    excluded: rows.filter(r => r.excluded).length, skipped: rows.filter(r => r.skipped).length,
    coveredPasses: rows.filter(r => r.facts?.graded?.passed === true && [3, 4].includes(r.verdict?.rule)).length,
    notRun: scheduled.length - rows.length, stopped: stopped ?? null,
    totals: { seconds: measured.reduce((n, r) => n + r.seconds, 0), turns: measured.reduce((n, r) => n + r.turns, 0),
      turnsMissing: ran.filter(r => !Number.isFinite(r.turns)).length }, rows,
    ...(paired ? { scoreboard: scoreboard(rows, scheduled, conformance) } : {}),
    ...(verifyAfter.length ? { verifyAfter } : {}), ...(verdict ? { verdict } : {}) };
}
export function markdown(report, { coverReason = () => undefined } = {}) {
  const lines = [report.fast ? '## Development attempts' : '# Release 2.0 validation', '', `${report.ran} of ${report.planned} ran, ${report.passed} passed, ` +
    `${report.failed} failed, ${report.excluded} excluded, ${report.skipped ?? 0} skipped (harness), ${report.notRun} not run.`,
  ...(report.selection ? [`Selected slots: ${report.selection.passed}/${report.selection.total} passed, ` +
    `${report.selection.failed} failed, ${report.selection.missing} missing.`] : []),
  ...(report.coveredPasses ? [`Recorded covers on ${report.coveredPasses} graded ${report.coveredPasses === 1 ? 'pass' : 'passes'}.`] : []),
  ...(report.verdict?.status === 'incomplete' ? [`Verdict incomplete, ${report.verdict.missing} missing.`] : report.verdict ? ['', 'A/G covers Chrome only; native slots compare E/G.'] : []),
  ...(report.arms ? [`Planned trials by side: A ${report.arms.A}, E ${report.arms.E}, G ${report.arms.G}.`] : []),
  ...(report.untimed ? ['', 'Untimed smoke: not a timing result. Load is recorded for every slot.'] : []),
  ...(report.scoreboard ? scoreboardMarkdown(report) : []),
  ...harnessChanges(report.history),
  ...(report.stopped ? [`Stopped: ${report.stopped}.`] : []), '',
  '| Group | Task | Side | Runtime | Round | Pass | Seconds | Turns | Tool calls | Refusals | Read bytes | Evidence |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|'];
  const cell = value => String(value ?? '').replaceAll('|', '\\|').replaceAll(/[\r\n]/g, ' ');
  for (const row of report.rows) {
    const cover = coverReason(row);
    const reason = cell(cover ?? row.reason);
    const refusals = row.refusals ?? row.transcript?.refusals;
    const refusalText = refusals ? Object.entries(refusals).map(([code, n]) => `${code} ${n}`).join(', ') || '0' : '';
    lines.push(`| ${row.kind} | ${row.task} | ${row.side} | ${row.runtime} | ${row.round} | ` +
    `${row.voidReason ? `void ${cell(row.voidReason)}` : row.excluded ? (cover ? `excluded: ${reason}` : 'excluded') : row.skipped ? `${report.scoreboard ? 'lost (harness)' : 'skipped (harness)'}: ${reason}` : row.passed ? hasTimingTelemetry(row) ? 'yes' : 'yes (timing unavailable)' : 'no'} | ${row.seconds ?? ''} | ${row.turns ?? ''} | ` +
    `${row.toolCalls ?? ''} | ${refusalText} | ` +
    `${row.transcript?.readBytes ?? ''} | ${row.id}${row.childFailed ? ` (child exit: ${cell(row.childExit ?? row.childSignal ?? 'unknown')})` : ''}` +
    `${row.loadMark?.above ? ` (mean load ${row.loadMark.mean.toFixed(2)} > ${row.loadMark.limit})` : ''}` +
    `${row.postRun?.flags?.length ? ` (${row.postRun.flags.join(', ')})` : ''}` +
    `${row.cleanupWarning ? ` (cleanup warning: ${cell(row.cleanupWarning)})` : ''} |`);
  }
  const waits = report.rows.filter(row => row.cardWaitSeconds > 0);
  if (waits.length) lines.push('', '## Card waits', '', '| Slot | Raw seconds | Card seconds | Scored seconds |', '|---|---|---|---|',
    ...waits.map(row => `| ${row.id} | ${row.seconds} | ${row.cardWaitSeconds} | ${scoredSeconds(row)} |`));
  const checkout = report.rows.filter(row => typeof row.legacyPassed === 'boolean');
  if (checkout.length) lines.push('', '## Checkout grades', '',
    '| Slot | Round | Pass | Legacy pass | Missing or wrong fields |', '|---|---|---|---|---|',
    ...checkout.map(row => `| ${row.id} | ${row.round} | ${row.voidReason ? `void ${cell(row.voidReason)}` : row.excluded || row.skipped ? 'excluded' : row.passed ? 'yes' : 'no'}` +
      ` | ${row.legacyPassed ? 'yes' : 'no'} | ${row.missingFields?.join(', ') ?? ''} |`));
  if (report.verdict && report.verdict.status !== 'incomplete') for (const [name, groups] of [['Speed E/G', report.verdict.speed], ['Release A/G', report.verdict.release]]) {
    if (!groups.length) continue;
    const ratio = (a, b) => a > 0 ? (b / a).toFixed(4) : 'unscored';
    const sum = key => groups.reduce((n, g) => n + g[key], 0);
    lines.push('', `## ${name}`, '', `G/left with card waits ${ratio(sum('rawA'), sum('rawB'))}, without waits ${ratio(sum('aTotal'), sum('bTotal'))}.`,
      '', '| Group | Left seconds | G seconds | Passes left/G | Slowdown | Limit | Pass |', '|---|---|---|---|---|---|---|');
    for (const g of groups) lines.push(`| ${g.kind} | ${g.aTotal.toFixed(3)} | ${g.bTotal.toFixed(3)} | ${g.passA}/${g.passB} | ` +
      `${g.slowdown === null ? 'unscored' : (g.slowdown * 100).toFixed(2) + '%'} | ${g.limit * 100}% | ${g.pass} |`);
  }
  for (const [title, records] of [['Flags by side and group', report.flags], ['Verify-after by group and family', report.verifyAfter], ['Harness trials', report.harnessTrials],
    ['Exclusions', report.exclusions], ['Harness skips', report.skips], ['Bank history', report.history], ['ChatGPT engine history', report.engineHistory]]) {
    if (records?.length) lines.push('', `## ${title}`, '', ...records.map(record => JSON.stringify(record)), '');
  }
  return lines.join('\n') + '\n';
}
function harnessChanges(history = []) {
  const changes = history.filter(event => event.type === 'harness-change');
  if (!changes.length) return [];
  const scoring = [...new Set(changes.flatMap(event => event.changedFiles ?? []).filter(scoringFile))];
  return ['', ...(scoring.length ? [`Changed scoring files: ${scoring.join(', ')}.`] : []),
    ...changes.map(event => `Harness change (${event.reason}): ${(event.changedFiles ?? []).join(', ') || 'per-file history unavailable'}.`), ''];
}
