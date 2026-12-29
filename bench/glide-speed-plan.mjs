// GSP1 section 4. Offline planning only; run.mjs is never imported.
import { readFileSync } from 'node:fs';

export const CLAIM_TASKS = Object.freeze(readFileSync(new URL('./claim-tasks.txt', import.meta.url), 'utf8').trim().split(','));
// The release A/B native group, also listed by validation/audit-140.mjs.
export const HELD_OUT_TASKS = Object.freeze('textedit-edit,finder-rename,finder-create-folder,textedit-two-windows,textedit-window-drag,textedit-replace-save,textedit-insert-line,word-memo,word-brief,textedit-notes-table'.split(','));
export const APP_TASKS = Object.freeze(['vscode-edit', 'slack-post', 'spotify-play']);
export const TASK_SETS = Object.freeze({ heldOut: HELD_OUT_TASKS, ccNative: Object.freeze(['cc-list-native']), claim: CLAIM_TASKS, apps: APP_TASKS });
export const NATIVE_TASKS = Object.freeze(Object.values(TASK_SETS).flat());
export const SUITES = Object.freeze({ native: NATIVE_TASKS, claim: CLAIM_TASKS, baseline: CLAIM_TASKS });
export const cohortOf = task => Object.keys(TASK_SETS).find(id => TASK_SETS[id].includes(task));
export const releaseGroupOf = task => HELD_OUT_TASKS.includes(task) ? 'native-haiku' : task === 'cc-list-native' ? 'cc-haiku' : undefined;

export function checkedRuns(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > 100)
    throw Error('RUNS_INVALID: use an integer from 1 to 100');
  return Number(value);
}
export function turnPlan({ tasks = NATIVE_TASKS, runtimes = ['engine', 'own'], runs = 5, noncePrefix = 'glf5' } = {}) {
  checkedRuns(runs);
  if (!tasks.length || new Set(tasks).size !== tasks.length || tasks.some(task => !NATIVE_TASKS.includes(task))) throw Error('TASK_PLAN_INVALID');
  if (!runtimes.length || new Set(runtimes).size !== runtimes.length || runtimes.some(side => !['engine', 'own'].includes(side))) throw Error('RUNTIMES_INVALID');
  // Canonical A = engine, B = Glide. Finish every task's ABBA sequence before the next task.
  return tasks.flatMap(task => Array.from({ length: runs }, (_, i) =>
    (runtimes.length === 2 ? i % 2 ? ['own', 'engine'] : ['engine', 'own'] : runtimes).map(runtime =>
      ({ task, run: i + 1, runtime, runNonce: `${noncePrefix}-r${i + 1}-${runtime}-${task}` }))).flat());
}

export function measurementPlan(options = {}) {
  const { tasks = NATIVE_TASKS, runtimes = ['engine', 'own'], runs = 5 } = options;
  const plan = turnPlan({ tasks, runtimes, runs });
  // Section 4's rounded wall budgets, including fixture work, rather than task seconds.
  const minutesPerSide = { heldOut: 9.7, ccNative: 1, claim: 5.5, apps: 2 };
  const expectedMinutes = tasks.length === NATIVE_TASKS.length ? 36 * runs * runtimes.length / 2 : Number((Object.entries(TASK_SETS).reduce((sum, [id, set]) =>
    sum + minutesPerSide[id] * tasks.filter(task => set.includes(task)).length / set.length, 0) * runs * runtimes.length).toFixed(1));
  return { kind: 'glide-speed-plan', tasks: [...tasks], taskSets: Object.fromEntries(Object.entries(TASK_SETS)
    .map(([id, set]) => [id, tasks.filter(task => set.includes(task))])), runsPerSide: runs, runtimes,
    attempts: plan.length, order: 'A B B A per task; reverse each even round; odd final round A B', arms: { A: 'engine', B: 'own (Glide)' },
    expectedMinutes, componentMinutesPerSide: minutesPerSide,
    durationBasis: 'GSP1 section 4 rounded wall budget: native 36 minutes per paired round; claim baseline 22 minutes at two a side',
    statistic: 'sum of per-task lower medians of passing wall seconds; report turns beside time',
    releaseLimits: '20% native, Safari, AS-3 Safari and CC; 8% Firefox and AS-3 Firefox; fewer than 2 lost passes; Glide total <= engine total; one top-up on the two closest groups to 5 runs, then final',
    closeCall: { rule: 'One top-up on the two closest groups to 5 runs per side, then final',
      closest: 'absolute distance of group slowdown from its release limit; ties by group id',
      resume: '--resume --top-up, preserving the original --runs 3 and task list', maximumRounds: 1, runsPerSide: 5 },
    controls: ['one clean commit and runner', 'Claude Code 2.1.289; claude-haiku-5-5 high; event model IDs',
      'engine version and build at start and end; update ends bank', 'equal fixture state; Word and Excel closed on both sides',
      'warm helper; cold compile 29.3 seconds reported separately', 'quiet window; aim for load1 < 5; keep all load samples'],
    conditionalBrowserBlock: { ownerDecisionRequired: true, runsPerSide: 3, expectedMinutes: 231,
      closeCall: 'One top-up on the two closest groups to 5 runs per side, then final',
      groups: ['safari-haiku', 'firefox-haiku', 'as3-safari', 'as3-firefox', 'cc-haiku'],
      note: 'Run if 2.0 drives these windows with Glide. Browser routing is an owner decision. Chrome uses turbo on both sides.' },
    fullBank: { nativeMinutes: 180, browserMinutes: 231, totalHours: 6.8, budgetHours: [8, 10], ownerAwayWindows: [2, 3], nativeBudgetHours: [3, 3.5] },
    scoreScope: 'Existing scoreReleaseGroups requires all eight groups. Native-only results cannot pass the full release gate.',
    plan };
}
