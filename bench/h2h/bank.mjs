// D174/D176. With no arguments, only print the matrix. Live invocation belongs to sleight-arch.
import { loadavg } from 'node:os';
import { loadMark } from '../post-run.mjs';
import { watchedTrial } from './supervisor.mjs';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invocation, preflight, ROOT, stopCause } from '../release-ab/v200/runner.mjs';
import { regradeRow } from '../fowl/race-score.mjs';
import { endGrade } from '../world/end-grade.mjs';
import { pins, digest } from './install.mjs';
import { needsForeground } from './tools.mjs';
import { GLIDE_MODEL as model } from '../freefall-arm.mjs';

export const tasks = [
  'native-haiku/textedit-edit', 'native-haiku/finder-rename', 'as3-firefox/survey-p10',
  'firefox-haiku/handoff', 'firefox-haiku/mdn', 'as3-firefox/smoke-red',
  'safari-haiku/shipping-link', 'as3-safari/smoke-red', 'cc-haiku/cc-new-tab-safari',
];
export const arms = ['axline', 'cua', 'peekaboo', 'fmu', 'agent-desktop', 'sleight', 'claude-cu', 'freefall'];
// The approved amount covers the previous bank as well.
const maxLoad = 7.5;
export const priorBankUsd = 2.18;
export const cap = 60 - priorBankUsd;
// Ten times the mean token cost of int9pair G ($0.03454655 / 9), rounded up to cents.
const prior = 0.04;
const roundUsd = value => Math.round(value * 1e7) / 1e7;
// Williams design for eight arms. Adjacent differences cover every nonzero
// residue once, so rotating arm labels balances immediate predecessors.
const sequence = [0, 1, 7, 2, 6, 3, 5, 4];
export function plan() {
  const rows = [];
  for (const round of [1, 2, 3]) for (const [index, slot] of tasks.entries()) {
    const [kind, task] = slot.split('/');
    // Successive tasks shift once. Stride three balances the three Safari fixtures.
    const shift = (index + 3 * (round - 1)) % arms.length;
    for (let position = 1; position <= arms.length; position++) {
      const arm = arms[(sequence[position - 1] - shift + arms.length) % arms.length];
      rows.push({ id: [arm, round, kind, task].join('-'), order: rows.length + 1, position,
        arm, version: pins[arm].version, round, kind, task, model, auth: 'api', effort: 'high',
        ...(arm === 'fmu' && !kind.startsWith('native') && { mode: 'native AX fallback' }) });
    }
  }
  return rows;
}

// A separate planning manifest only. Never include Chrome in plan() or scoreTable().
export function chromePlan() {
  const tasks = ['form-travel', 'form-settings', 'shipping-link', 'demoid', 'handoff', 'smoke-red', 'survey-p10'];
  return [1, 2, 3].flatMap(round => tasks.flatMap(task => {
    const rank = arm => digest(JSON.stringify(['chrome', round, task, arm]));
    return ['sleight-turbo', 'chrome-devtools', 'fmu'].sort((a, b) => rank(a).localeCompare(rank(b)))
      .map(arm => ({ track: 'chrome', arm, round, task, model, effort: 'high', auth: 'api',
        ...(arm === 'fmu' && { mode: 'web engine' }) }));
  })).map((row, i) => ({ ...row, order: i + 1 }));
}

export function commandFor(row, dir) {
  const call = invocation(row, ROOT, dir);
  const route = call.args.indexOf(call.native ? '--arm' : '--surface'), auth = call.args.indexOf('--auth');
  if (call.args[route + 1] !== 'sleight' || call.args[auth + 1] !== 'login' ||
      call.args[call.args.indexOf('--model') + 1] !== model) throw Error('paired harness changed');
  call.args[route + 1] = 'h2h-' + row.arm;
  call.args[auth + 1] = 'api';
  return call;
}

function assertCost({ usd, source, harnessFault, passed, failed }) {
  if (source === 'timeout-no-reported-usage') {
    if (usd === 0 && !harnessFault && passed !== true && (failed || passed === false)) return;
    throw Error('H2H_UNPRICED');
  }
  if (usd === 0 && harnessFault && (failed || passed === false) && ['stream', 'pre-submit', 'no-reported-usage'].includes(source)) return;
  if (!Number.isFinite(usd) || usd <= 0) throw Error('H2H_UNPRICED');
}
export function scoreTable(done) {
  const table = Object.fromEntries(arms.map(arm => [arm, { passed: 0, failed: 0, harnessFaults: 0, firstRoundFaults: 0 }]));
  for (const row of done.values()) {
    const counts = table[row.arm];
    if (row.harnessFault) {
      counts.harnessFaults++;
      if (['H2H_EXECUTOR', 'H2H_GRANT'].includes(row.harnessFault)) counts.stopped = row.harnessFault;
      if (row.round === 1) counts.firstRoundFaults++;
    } else if (row.voidReason) counts.void = (counts.void ?? 0) + 1;
    else if (row.passed) counts.passed++;
    else counts.failed++;
    if (row.arm === 'freefall' && row.capReached) counts.stopped = 'FREEFALL_CAP';
  }
  return table;
}
export function positionTable(done) {
  const result = {};
  for (const row of done.values()) {
    const slots = result[row.arm] ??= {};
    const counts = slots[row.position] ??= { passed: 0, failed: 0, harnessFaults: 0 };
    if (row.voidReason && !row.harnessFault) counts.void = (counts.void ?? 0) + 1;
    else counts[row.harnessFault ? 'harnessFaults' : row.passed ? 'passed' : 'failed']++;
  }
  return result;
}
export function projection(rows, done) {
  const table = scoreTable(done);
  const totals = new Map();
  let spent = 0, calibration = 0, n = 0;
  for (const receipt of done.values()) {
    const { arm, round, usd } = receipt;
    assertCost(receipt);
    spent += usd;
    if (usd === 0) continue;
    const total = totals.get(arm) ?? { cost: 0, count: 0 };
    total.cost += usd; total.count++;
    totals.set(arm, total);
    if (round === 1) { calibration += usd; n++; }
  }
  // Pool first-round calibration across all arms, retaining higher individual means.
  const base = n ? calibration / n : prior;
  let projected = spent;
  for (const row of rows) if (!table[row.arm].stopped && !done.has(row.id)) {
    const seen = totals.get(row.arm);
    projected += seen ? Math.max(base, seen.cost / seen.count) : base;
  }
  return { priorBankUsd, spentUsd: roundUsd(spent), projectedUsd: roundUsd(projected), capUsd: cap,
    calibrationCount: n, firstRoundUsd: n === tasks.length * arms.length ? roundUsd(calibration) : null };
}

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => {
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(path + '.tmp', path);
};
export function grade(row, dir, call, record, root = ROOT) {
  const log = readFileSync(join(dir, 'command.log'), 'utf8');
  if (/^(?:STOP\b|Pass cleanup failed:|Cleanup unproved|Live lock:)/m.test(log)) throw Error('RUNNER_STOPPED');
  let cost, passed, seconds, reason, agentSeconds, postRun;
  if (call.native) {
    const path = [...log.matchAll(/^results: (.+\.json)$/gm)].at(-1)?.[1];
    if (!path || dirname(resolve(path)) !== join(root, 'bench/results')) throw Error('NATIVE_RESULT_NOT_ATTRIBUTABLE');
    copyFileSync(path, join(dir, 'result.json'));
    const result = read(join(dir, 'result.json'));
    const stop = stopCause(record, result.results, result);
    if (stop) throw Error(stop);
    const [raw] = result.results;
    if (result.auth !== 'api' || result.model !== model || raw.task !== row.task || raw.run !== 1 ||
        raw.arm !== 'h2h-' + row.arm || typeof raw.passed !== 'boolean') throw Error('NATIVE_IDENTITY');
    const end = endGrade(row.task, raw.endEvidence);
    passed = raw.passed && end === true;
    reason = raw.reason ?? (end === true ? undefined : end);
    ({ seconds, agentSeconds, h2h: cost, postRun } = raw);
  } else {
    const folder = join(dir, 'browser');
    if (existsSync(join(folder, 'failure.json')) || !existsSync(join(folder, 'report.md'))) throw Error('BROWSER_HARNESS_STOP');
    const marker = join(folder, 'harness-failure.json');
    const automatic = existsSync(marker) ? read(marker) : null;
    if (automatic && (automatic.decided !== 'automatic' || automatic.total !== 1 ||
        automatic.count !== 1 || automatic.tasks?.[0] !== row.task)) throw Error('BROWSER_HARNESS_STOP');
    const cleanup = read(join(folder, 'cleanup.json'));
    if (cleanup.browserClosed !== true || cleanup.profileDeleted !== true && cleanup.harnessDeleted !== true)
      throw Error('CLEANUP_ERROR');
    const rows = read(join(folder, 'results.json')), stop = stopCause(record, rows);
    if (stop) throw Error(stop);
    const [raw] = rows;
    if (raw.task?.name !== row.task || raw.task.browser !== call.args[call.args.indexOf('--real-browser') + 1] ||
        raw.surface !== 'h2h-' + row.arm || typeof raw.outcome?.ok !== 'boolean') throw Error('BROWSER_IDENTITY');
    const evidence = name => readFileSync(join(folder, row.task, name), 'utf8');
    const graded = regradeRow(raw, { eventsText: evidence('events.jsonl'), stderr: evidence('stderr.txt') });
    passed = graded.passed;
    postRun = graded.postRun;
    seconds = Number.isFinite(raw.wallMs) ? raw.wallMs / 1000 : null;
    reason = graded.problems.join('; ');
    agentSeconds = raw.agentSeconds;
    cost = raw.run.h2h;
    if (automatic) {
      if (automatic.class !== raw.errorClass?.class || raw.outcome.ok) throw Error('BROWSER_HARNESS_STOP');
      cost = { ...cost, harnessFault: cost.harnessFault ?? automatic.class };
    }
  }
  if (cost?.failed || cost?.harnessFault) passed = false;
  if (record.code === 1 && passed || !Number.isFinite(seconds) || seconds < 0) throw Error('TASK_RESULT_UNVERIFIED');
  if (cost?.name !== row.arm || cost.model !== model || cost.auth !== 'api' || cost.version !== row.version)
    throw Error('H2H_IDENTITY');
  assertCost(cost);
  if (row.arm !== 'freefall' && !['modelUsage', 'stream', 'pre-submit', 'no-reported-usage', 'timeout-no-reported-usage'].includes(cost.source)) throw Error('H2H_UNMEASURED');
  const safetyStop = needsForeground(row.arm) && cost.harnessFault === 'H2H_FRONT_APP';
  return { passed, seconds, agentSeconds, reason, ...(postRun && { postRun }),
    ...(postRun?.voidReason && { voidReason: postRun.voidReason }), safetyStop, capReached: cost.capReached, harnessFault: cost.harnessFault, usd: cost.usd, source: cost.source };
}

async function runChild(row, dir, away, signal) {
  const call = commandFor(row, dir);
  const env = Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'TERM']
    .filter(k => process.env[k]).map(k => [k, process.env[k]]));
  env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
  mkdirSync(env.CLAUDE_CONFIG_DIR, { mode: 0o700 });
  const fd = openSync(join(dir, 'command.log'), 'wx', 0o600);
  let record;
  try {
    record = await watchedTrial(call, row.task, away, signal, ROOT, env, fd, dir);
  } finally { closeSync(fd); }
  save(join(dir, 'attempt.json'), { ...record, call });
  try {
    if (!record.groupClean || record.cancelled || record.signal || record.residual.length) throw Error('RUNNER_STOPPED');
    return grade(row, dir, call, record);
  } catch (error) {
    // Save the charge, but do not authorize another slot after a safety stop.
    if (!record.usage) throw error;
    return { ...record.usage, passed: false, seconds: null, harnessFault: error.message, safetyStop: true };
  }
}

export function refusedArms(check, print = console.log) {
  const refused = new Map();
  for (const arm of arms) {
    try { check(arm); }
    catch (error) {
      refused.set(arm, 'SETUP_REQUIRED');
      print(JSON.stringify({ refused: arm, reason: error.message }));
    }
  }
  return refused;
}

// One directory per attempt. A lost receipt might hide spend. Never rerun it automatically.
export async function bank({ dryRun = true, out, away, signal, execute = runChild, generation, admit = preflight, print = console.log } = {}) {
  const rows = plan(), done = new Map(), identity = digest(JSON.stringify({ rows, pins, scoring: 5 }));
  if (!dryRun && (!out || !away || !signal)) throw Error('need output directory, away marker and cancellation');
  if (out && existsSync(out)) {
    for (const row of rows) {
      const dir = join(out, row.id);
      if (!existsSync(dir)) continue;
      const path = join(dir, 'receipt.json');
      if (!existsSync(path)) throw Error('H2H_INCOMPLETE: reconcile ' + dir);
      const receipt = read(path);
      if (receipt.safetyStop) throw Error('RUNNER_STOPPED: reconcile ' + dir);
      if (receipt.id !== row.id || receipt.identity !== identity || receipt.arm !== row.arm ||
          receipt.round !== row.round || receipt.position !== row.position || receipt.version !== row.version || receipt.kind !== row.kind ||
          receipt.harnessFault !== undefined && (typeof receipt.harnessFault !== 'string' || !receipt.harnessFault || receipt.passed) ||
          receipt.model !== model || receipt.task !== row.task || typeof receipt.passed !== 'boolean' || !Number.isFinite(receipt.seconds))
        throw Error('H2H_RESUME_MISMATCH ' + row.id);
      assertCost(receipt);
      done.set(row.id, receipt);
    }
  }
  const liveCheck = !dryRun && execute === runChild ? (await import('./drive.mjs')).ready : null;
  if (liveCheck) generation = (await import('./computer.mjs')).clipboardGeneration;
  if (!dryRun && generation && done.size < rows.length) {
    try {
      if (!Number.isSafeInteger(generation())) throw Error('Invalid change count');
    } catch (cause) { throw Error('H2H_CLIPBOARD_UNOBSERVED', { cause }); }
  }
  const refused = liveCheck ? refusedArms(liveCheck, print) : new Map();
  const forecast = () => projection(rows.filter(row => !refused.has(row.arm)), done);
  let budget = forecast();
  for (const row of rows) {
    const stopped = scoreTable(done)[row.arm].stopped ?? refused.get(row.arm);
    const status = done.has(row.id) ? 'finished' : stopped ? 'stopped' : 'pending';
    print(JSON.stringify({ ...row, status, stopped, projectedUsd: budget.projectedUsd }));
    if (dryRun || status !== 'pending') continue;
    if (budget.projectedUsd > cap || budget.spentUsd >= cap) throw Error('H2H_BUDGET ' + JSON.stringify(budget));
    signal.throwIfAborted();
    await admit(away, { signal, quietWaitMs: 2400000, maxLoad });
    if (liveCheck) {
      try { liveCheck(row.arm); }
      catch (error) {
        refused.set(row.arm, 'SETUP_REQUIRED');
        budget = forecast();
        print(JSON.stringify({ refused: row.arm, reason: error.message }));
        continue;
      }
    }
    let before;
    try { before = generation?.(); }
    catch { before = null; }
    const dir = join(out, row.id);
    mkdirSync(out, { recursive: true, mode: 0o700 });
    mkdirSync(dir, { mode: 0o700 });
    const loadStart = loadavg()[0];
    const result = before === null
      ? { passed: false, seconds: 0, usd: 0, source: 'pre-submit', harnessFault: 'H2H_CLIPBOARD_UNOBSERVED' }
      : await execute(row, dir, away, signal);
    assertCost(result);
    const receipt = { ...row, ...result, passed: !result.harnessFault && !result.voidReason && result.passed, identity,
      loadMark: loadMark(before === null ? [] : [loadStart, loadavg()[0]], maxLoad) };
    if (generation) {
      try { receipt.clipboardChanged = before === null ? null : generation() !== before; }
      catch { receipt.clipboardChanged = null; }
      if (receipt.clipboardChanged !== false) {
        receipt.passed = false;
        receipt.harnessFault ??= receipt.clipboardChanged ? 'H2H_CLIPBOARD_CHANGED' : 'H2H_CLIPBOARD_UNOBSERVED';
      }
    }
    save(join(dir, 'receipt.json'), receipt);
    if (receipt.safetyStop) throw Error('RUNNER_STOPPED: ' + receipt.harnessFault);
    done.set(row.id, receipt);
    budget = forecast();
    print(JSON.stringify({ finished: row.id, ...receipt, scores: scoreTable(done)[row.arm], ...budget }));
    if (budget.projectedUsd > cap) throw Error('H2H_BUDGET ' + JSON.stringify(budget));
  }
  const summary = { slots: rows.length, runnable: rows.filter(r => !refused.has(r.arm)).length, refused: [...refused], completed: done.size, table: scoreTable(done), byPosition: positionTable(done), ...budget };
  print(JSON.stringify(summary));
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode = '--dry-run', outFlag, path, awayFlag, marker, ...extra] = process.argv.slice(2);
  if (mode === '--preflight' && !outFlag) {
    const refused = refusedArms((await import('./drive.mjs')).ready);
    console.log(JSON.stringify({ eligible: arms.filter(a => !refused.has(a)) }));
    process.exit(refused.size === arms.length ? 1 : 0);
  }
  if (mode === '--dry-run-chrome' && !outFlag) {
    for (const slot of chromePlan()) console.log(JSON.stringify(slot));
    process.exit(0);
  }
  const dryRun = mode === '--dry-run';
  if (!dryRun && (mode !== '--live' || !path || awayFlag !== '--owner-away-file' || !marker) ||
      (outFlag !== undefined && (outFlag !== '--out' || !path)) || dryRun && awayFlag || extra.length)
    throw Error('use --dry-run [--out DIR] or --live --out DIR --owner-away-file FILE');
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => controller.abort());
  if (!dryRun) process.umask(0o077);
  await bank({ dryRun, out: path && resolve(path), away: marker && resolve(marker), signal: controller.signal });
}
