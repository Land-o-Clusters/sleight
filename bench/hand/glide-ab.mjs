// The ring bank extends GLF5's sitting and launches its existing world benchmark.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { RING_TASKS } from './glide-ab-config.mjs';
import { startStatePlan, buildStartStateHelper } from '../glf5-start-state.mjs';
import { sourceIdentity, runtimeBuild } from '../runtime-arm.mjs';
import { prepareHandHost } from '../../plugins/sleight/lib/direct-browser/host.mjs';
import { proofAttempt, proofCommand, proofPreflight, runProof, attemptStopCause } from '../../scripts/glc1-runtime-proof.mjs';
import { attemptName, lockOut, resumePlan, resumeHook, taskChecker } from '../../scripts/glf5-turn-count.mjs';
import { loadReceipt } from '../load.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const RING_RULE = Object.freeze({ runsPerSide: 5, maxMedianSlowdownPercent: 20, maxLostPasses: 0,
  statistic: 'median passing wall seconds; ranges use passing runs',
  model: 'claude-haiku-5-5', effort: 'high', runtime: 'own', startState: 'background', capture: 'hidden' });
export function ringPlan(prefix = 'ringab1', rule = RING_RULE) {
  return RING_TASKS.flatMap(task => Array.from({ length: rule.runsPerSide }, (_, index) =>
    (index % 2 ? ['off', 'ring'] : ['ring', 'off']).map(cursorArm => ({ task, run: index + 1, runtime: 'own', cursorArm,
      runNonce: `${prefix}-r${index + 1}-${task}-${cursorArm}` }))).flat());
}
export function ringDryRun() {
  return { schema: 'sleight.ring-ab-bank/1', rule: RING_RULE, order: 'ABBA ABBA AB; A=ring, B=off, per task',
    warmup: ['optimized consent host', 'start-state helper', 'Glide helper'],
    plan: ringPlan().map(row => ({ ...row, dir: attemptName(row), startState: startStatePlan(row.task, 'background'),
      handSetting: { version: 1, enabled: row.cursorArm === 'ring', style: 'ring', capture: 'hidden' },
      handConfig: '<mkdtemp config for this trial>/bench-config.json',
      command: proofCommand({ ...row, handConfig: '<mkdtemp config for this trial>/bench-config.json' }, { root, env: {} }).args,
      load: 'loadStart, loadEnd (1, 5, 15 minutes), loadCores from the existing world trial' })) };
}
const median = values => { const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null; };
export function scoreRingAB(plan, records, { stopped, rule = RING_RULE } = {}) {
  const reasons = [];
  if (stopped) reasons.push(stopped);
  const tasks = RING_TASKS.map(task => {
    const side = arm => {
      const expected = plan.filter(row => row.task === task && row.cursorArm === arm);
      const samples = expected.map(row => records.filter(record => attemptName(record) === attemptName(row)));
      const valid = samples.length === rule.runsPerSide && samples.every(rows => rows.length === 1 && rows[0].verified === true);
      const rows = samples.flat(), passing = rows.filter(row => row.passed === true).map(row => row.seconds);
      const times = passing.filter(value => Number.isFinite(value) && value > 0);
      return { runs: rows.length, passes: passing.length, valid: valid && times.length === passing.length,
        median: median(times), range: times.length ? [Math.min(...times), Math.max(...times)] : null };
    };
    const ring = side('ring'), off = side('off'), lostPasses = Math.max(0, off.passes - ring.passes);
    const slowdownPercent = ring.median !== null && off.median > 0 ? 100 * (ring.median / off.median - 1) : null;
    const passed = ring.valid && off.valid && ring.median !== null && off.median !== null &&
      ring.median <= off.median * (1 + rule.maxMedianSlowdownPercent / 100) && lostPasses <= rule.maxLostPasses;
    if (!passed) reasons.push(`${task}: incomplete evidence, lost passes or median exceeds the ${rule.maxMedianSlowdownPercent}% limit`);
    return { task, ring, off, slowdownPercent, lostPasses, passed };
  });
  const count = RING_TASKS.length * 2 * rule.runsPerSide;
  if (plan.length !== count || records.length !== count) reasons.push(`expected exactly ${count} trials`);
  if (!isDeepStrictEqual(plan.map(attemptName), ringPlan(undefined, rule).map(attemptName))) reasons.push('fixed ABBA plan changed');
  return { passed: reasons.length === 0, rule, tasks, reasons };
}
export function ringMarkdown(score) {
  return ['# Glide ring A/B', '', `Pass rule: each task has ${score.rule.runsPerSide} trials per side, loses at most ${score.rule.maxLostPasses} passes and has a median passing time at most ${score.rule.maxMedianSlowdownPercent}% slower with the ring.`, '',
    '| Task | Ring passes/runs | Ring median s | Ring range s | Off passes/runs | Off median s | Off range s | Change % | Pass |',
    '|---|---|---|---|---|---|---|---|---|', ...score.tasks.map(row =>
      `| ${row.task} | ${row.ring.passes}/${row.ring.runs} | ${row.ring.median ?? '-'} | ${row.ring.range?.join(' to ') ?? '-'} | ${row.off.passes}/${row.off.runs} | ${row.off.median ?? '-'} | ${row.off.range?.join(' to ') ?? '-'} | ${row.slowdownPercent?.toFixed(2) ?? '-'} | ${row.passed} |`),
    '', `Result: ${score.passed ? 'pass' : 'incomplete or fail'}.`, ...score.reasons.map(reason => `- ${reason}`), ''].join('\n');
}
export function makeHandConfig(bank, row) {
  const dir = mkdtempSync(join(bank, `${row.cursorArm}-`)), hand = join(dir, 'hand.json'), config = join(dir, 'bench-config.json');
  writeFileSync(hand, JSON.stringify({ version: 1, enabled: row.cursorArm === 'ring', style: 'ring', capture: 'hidden' }), { mode: 0o600 });
  writeFileSync(config, JSON.stringify({ schema: 'sleight.ring-ab-config/1', task: row.task, cursorArm: row.cursorArm, hand }), { mode: 0o600 });
  return config;
}
export function handEvidence(path, arm) {
  try {
    const files = readdirSync(join(path, 'servers')).filter(name => /^\d+\.json$/.test(name));
    const rows = files.map(file => JSON.parse(readFileSync(join(path, 'servers', file), 'utf8')));
    const valid = rows.length > 0 && rows.every(row => row.collected === true && row.setting.enabled === (arm === 'ring') &&
      row.setting.style === 'ring' && row.setting.capture === 'hidden' && row.hosts.every(host => host.collected && host.code === 0) &&
      row.starts.every(start => start.cursorStyle === 'ring' && start.capture === 'hidden'));
    const frames = rows.reduce((sum, row) => sum + row.frames, 0);
    return { verified: valid && (arm === 'ring' ? frames > 0 : frames === 0), frames, servers: rows.length };
  } catch { return { verified: false, frames: 0, servers: 0 }; }
}
export function trialEvidence(record, hand, commit) {
  const result = record?.result, row = result?.results?.[0], load = loadReceipt(row), state = record?.startState;
  return { ...record, result: undefined, seconds: row?.seconds, passed: row?.passed, load, hand,
    verified: !attemptStopCause(record) && result.auth === 'login' && result.model === RING_RULE.model && result.effort === 'high' &&
      result.results.length === 1 && row.task === record.task && record.runtime === 'own' && row.sleightCommit === commit && row.sleightDirty === false &&
      row.runtimeReceiptStatus?.status === 'verified' &&
      row.glideBuildCheck?.status === 'match' && result.ghostHand === (record.cursorArm === 'ring' ? 'on' : 'off') &&
      Array.isArray(row.models) && row.models.length > 0 && row.models.every(model => model === RING_RULE.model) &&
      typeof row.passed === 'boolean' && Number.isFinite(row.seconds) && row.seconds > 0 && !!load.loadStart &&
      state?.mode === 'background' && state.beforeTask?.frontmostBundleId === 'com.apple.finder' &&
      state.firstToolCall?.frontmostBundleId === 'com.apple.finder' && hand.verified };
}
export function ringSourceDigest(directory = root) {
  const hash = createHash('sha256');
  for (const path of ['bench/hand/glide-ab.mjs', 'bench/hand/glide-ab-config.mjs', 'bench/hand/glide-ab-server.mjs',
    'scripts/glf5-turn-count.mjs', 'scripts/glc1-runtime-proof.mjs', 'bench/glf5-start-state.mjs', 'bench/runtime-arm.mjs',
    'bench/run.mjs', 'plugins/sleight/lib/launch.mjs', 'plugins/sleight/lib/runtime-select.mjs',
    'plugins/sleight/lib/hand/settings.mjs', 'plugins/sleight/lib/hand/events.mjs', 'plugins/sleight/lib/mac-driver/person-input.mjs'])
    hash.update(path).update('\0').update(readFileSync(join(directory, path))).update('\0');
  return hash.digest('hex');
}
function assertBankIdentity(bank, source, digest) {
  if (source.sleightDirty) throw Error('CLEAN_COMMIT_REQUIRED');
  if (bank.commit !== source.sleightCommit || bank.sourceSha256 !== digest || !isDeepStrictEqual(bank.rule, RING_RULE) ||
      !isDeepStrictEqual(bank.build, runtimeBuild(root, 'own'))) throw Error('RING_AB_IDENTITY_CHANGED');
}
export async function runRingAB(options, deps = {}) {
  if (options.dryRun) { console.log(JSON.stringify(ringDryRun(), null, 2)); return; }
  const preflight = deps.preflight ?? proofPreflight;
  if (options.preflightOnly) { await preflight(options.ownerAwayFile); return; }
  const out = options.summarize ?? options.out, bankFile = join(out, 'ring-bank.json');
  const source = (deps.sourceIdentity ?? sourceIdentity)(root);
  if (source.sleightDirty) throw Error('CLEAN_COMMIT_REQUIRED');
  const digest = (deps.sourceDigest ?? ringSourceDigest)(root);
  if (options.summarize) {
    const bank = JSON.parse(readFileSync(bankFile, 'utf8'));
    assertBankIdentity(bank, source, digest);
    console.log(ringMarkdown(scoreRingAB(bank.plan, bank.trials ?? [], bank))); return;
  }
  if (existsSync(out) && !options.resume) throw Error('OUT_EXISTS');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const unlock = lockOut(out);
  try {
    let bank;
    if (options.resume) {
      bank = JSON.parse(readFileSync(bankFile, 'utf8'));
      assertBankIdentity(bank, source, digest);
    } else {
      const privateRoot = mkdtempSync(join(deps.temporaryRoot ?? '/private/tmp', 'sleight-ring-ab-'));
      bank = { schema: 'sleight.ring-ab-bank/1', rule: RING_RULE, commit: source.sleightCommit, sourceSha256: digest, privateRoot,
        build: runtimeBuild(root, 'own'), plan: ringPlan(randomUUID()).map(row => ({ ...row, handConfig: makeHandConfig(privateRoot, row) })) };
    }
    const save = () => writeFileSync(bankFile, JSON.stringify(bank, null, 2) + '\n', { mode: 0o600 }); save();
    const decisions = options.resume ? resumePlan(bank.plan, out, { commit: bank.commit, startState: 'background', cleared: options.cleared }) : new Map();
    await preflight(options.ownerAwayFile);
    const host = await (deps.prepareHandHost ?? prepareHandHost)({ recipe: 'optimized' });
    if (host.status !== 'ready') throw Error('RING_AB_HOST_UNAVAILABLE');
    const binary = await (deps.buildStartStateHelper ?? buildStartStateHelper)({ bank: bank.privateRoot });
    const rowCheck = deps.rowCheck ?? taskChecker();
    const report = await (deps.runProof ?? runProof)({ ownerAwayFile: options.ownerAwayFile, out, plan: bank.plan }, {
      preflight: async file => {
        await preflight(file);
        const now = (deps.sourceIdentity ?? sourceIdentity)(root);
        assertBankIdentity(bank, now, (deps.sourceDigest ?? ringSourceDigest)(root));
      }, rowCheck, completed: resumeHook(decisions, out),
      execute: (row, dir, away) => (deps.proofAttempt ?? proofAttempt)(row, dir, away, { startState: { mode: 'background', binary } }),
      onStop: (row, _record, cause) => writeFileSync(join(out, attemptName(row), 'stop.json'), JSON.stringify({ cause }), { mode: 0o600 }),
    });
    bank.trials = report.results.map(record => trialEvidence(record, handEvidence(join(record.handConfig, '..'), record.cursorArm), bank.commit));
    bank.stopped = report.stopped;
    bank.score = scoreRingAB(bank.plan, bank.trials, bank); save();
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    // Persist runProof's build correlation for resumption, including every failed task.
    for (const record of report.results) writeFileSync(join(out, attemptName(record), 'attempt.json'), JSON.stringify(record, null, 2), { mode: 0o600 });
    const markdown = ringMarkdown(bank.score); writeFileSync(join(out, 'ring-summary.md'), markdown, { mode: 0o600 }); console.log(markdown);
    process.exitCode = bank.score.passed ? 0 : 1;
  } finally { unlock(); }
}
