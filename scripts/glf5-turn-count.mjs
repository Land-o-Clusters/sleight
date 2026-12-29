#!/usr/bin/env node
// GLF5 turn count: interleaved Glide and engine attempts, then a summary of turns,
// tool calls, refusals and Glide action receipts. It reuses the GLC1 sitting (owner-away monitor,
// live preflight, prepareGlide, ownLeftWindows and its stop causes). run.mjs is launched, never imported.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProof, proofCommand, proofPreflight, proofExitCode, attemptStopCause } from './glc1-runtime-proof.mjs';
import { startStatePlan, buildStartStateHelper } from '../bench/glf5-start-state.mjs';
import { sourceIdentity } from '../bench/runtime-arm.mjs';
import { runOwned } from '../bench/preapproved-process.mjs';
import { beginWindowControl } from '../bench/pass-hygiene.mjs';
import { randomUUID } from 'node:crypto';
import { CLAIM_TASKS, NATIVE_TASKS, SUITES, checkedRuns, turnPlan as speedTurnPlan, measurementPlan, releaseGroupOf } from '../bench/glide-speed-plan.mjs';
import { scoreSpeedBank } from '../bench/glide-speed-score.mjs';
import { assertStep1, engineIdentity, validEngine, sameIdentity } from '../bench/runtime-gate.mjs';
import { runtimeBuild } from '../bench/runtime-arm.mjs';
import { readEngine } from '../bench/engine-version.mjs';
export { CLAIM_TASKS };
// Explicit start-state or failure-pair flags select the opt-in nine-task study.
export function turnPlan(options = {}) {
  if (!options.pairEngine) return speedTurnPlan(options);
  return speedTurnPlan({ tasks: CLAIM_TASKS, runtimes: ['own'], runs: 1, ...options }).flatMap(row =>
    [row, { ...row, runtime: 'engine', runNonce: row.runNonce.replace('-own-', '-engine-'), pairOnly: true }]);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const RUNTIMES = ['own', 'engine'];

// What each claim task's fixture needs. closed: process names (pgrep -x, the same check run.mjs makes
// for Calculator) that must not run before setup. Office is checked by process list only: no Apple
// events go to Word or Excel. finderWindows: no Finder window of a world fixture folder may be open
// before the task, nor be left after it.
export const TASK_NEEDS = Object.freeze({
  'calculator-click': { closed: ['Calculator'] },
  'calculator-menu': { closed: ['Calculator'] },
  'textedit-save': { closed: ['TextEdit'] },
  'textedit-drag': { closed: ['TextEdit'] },
  'textedit-replace-save': { closed: ['TextEdit'] },
  'preview-read': { closed: ['Preview'] },
  'textedit-calculator': { closed: ['Calculator', 'TextEdit'] },
  'word-edit': { closed: ['Microsoft Word'] },
  'excel-edit': { closed: ['Microsoft Excel'] },
  'finder-move': { finderWindows: true },
  'finder-rename': { finderWindows: true },
  'finder-create-folder': { finderWindows: true },
  'cc-list-native': { finderWindows: true },
  'word-memo': { closed: ['Microsoft Word'] },
  'word-brief': { closed: ['Microsoft Word'] },
  'vscode-edit': { closed: ['Code'] },
  'slack-post': { closed: ['Slack'] },
  'spotify-play': { closed: ['Spotify'] },
});
// bench/world/tasks.mjs names each Finder fixture folder Files-<nonce>-<16 hex>, and Finder titles the window with it.
const FINDER_FIXTURE = /^Files-.+-[0-9a-f]{16}$/;

export function parseTasks(text) {
  const tasks = String(text ?? '').split(',').map(task => task.trim()).filter(Boolean);
  if (!tasks.length) throw Error('TASKS_EMPTY');
  const unknown = tasks.filter(task => !NATIVE_TASKS.includes(task));
  if (unknown.length) throw Error(`TASK_UNKNOWN: ${unknown.join(', ')} (native tasks: ${NATIVE_TASKS.join(', ')})`);
  if (new Set(tasks).size !== tasks.length) throw Error('TASK_REPEATED');
  return tasks;
}
export function parseRuntimes(text) {
  const runtimes = String(text ?? '').split(',').map(r => r.trim()).filter(Boolean);
  if (!runtimes.length || runtimes.some(r => !RUNTIMES.includes(r)) || new Set(runtimes).size !== runtimes.length)
    throw Error(`RUNTIMES_INVALID: use a comma list of ${RUNTIMES.join(', ')}`);
  return runtimes;
}
export function parseArgs(argv) {
  const options = { suite: 'native', runtimes: ['engine', 'own'], dryRun: false, resume: false, startState: 'background', pairEngine: false, stateStudy: false };
  const value = (flag, i) => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw Error(`${flag} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--ring-ab') options.ringAB = true;
    else if (arg === '--pair-engine') { options.pairEngine = true; options.stateStudy = true; }
    else if (arg === '--start-state') { options.startState = value(arg, i++); options.stateStudy = true; }
    else if (arg === '--resume') options.resume = true;
    else if (arg === '--top-up') options.topUp = true;
    else if (arg === '--step1') options.step1 = resolve(value(arg, i++));
    else if (arg === '--exclude') {
      const text = value(arg, i++), split = text.indexOf('='), task = text.slice(0, split), reason = text.slice(split + 1).trim();
      if (split < 0 || !reason) throw Error('EXCLUSION_REASON_REQUIRED: use --exclude task=reason');
      parseTasks(task);
      (options.exclusions ??= []).push({ task, reason });
    }
    else if (arg === '--preflight') options.preflightOnly = true;
    else if (arg === '--tasks') options.tasks = parseTasks(value(arg, i++));
    else if (arg === '--runtimes') options.runtimes = parseRuntimes(value(arg, i++));
    else if (arg === '--runs') options.runs = checkedRuns(value(arg, i++));
    else if (arg === '--suite') {
      options.suite = value(arg, i++);
      if (!Object.hasOwn(SUITES, options.suite)) throw Error('SUITE_INVALID: use native, claim or baseline');
    }
    else if (arg === '--owner-away-file') options.ownerAwayFile = resolve(value(arg, i++));
    else if (arg === '--out') options.out = resolve(value(arg, i++));
    else if (arg === '--summarize') options.summarize = resolve(value(arg, i++));
    else if (arg === '--cleared') options.cleared = value(arg, i++).split(',').map(name => name.trim()).filter(Boolean);
    else if (arg === '--force') options.force = true;
    else throw Error(`Unknown argument ${arg}. Use [--start-state background|front] [--pair-engine] [--suite native|claim|baseline] [--tasks a,b] [--runs N] [--runtimes own,engine] [--step1 FILE] [--resume [--cleared r1-own-task] [--exclude task=reason] [--top-up] [--force]] ` +
      '--owner-away-file FILE --out DIR, or --dry-run, --preflight --owner-away-file FILE, or --summarize DIR');
  }
  const modes = [options.dryRun, options.preflightOnly, !!options.summarize].filter(Boolean).length;
  if (modes > 1) throw Error('Pick one of --dry-run, --preflight and --summarize');
  if (options.preflightOnly && !options.ownerAwayFile) throw Error('--preflight needs --owner-away-file');
  if (!modes && (!options.ownerAwayFile || !options.out)) throw Error('A sitting needs --owner-away-file FILE and --out DIR');
  if ((options.cleared || options.force || options.exclusions || options.topUp) && !options.resume) throw Error('--cleared, --force, --exclude and --top-up apply only to --resume');
  if (options.ringAB) {
    if (options.stateStudy || options.exclusions || options.topUp || options.step1 || options.force ||
        argv.includes('--tasks') || argv.includes('--runs') || argv.includes('--runtimes') || argv.includes('--suite'))
      throw Error('RING_AB_FIXED_PLAN: three native tasks, five runs per side, Glide, background start state');
    return options;
  }
  if (options.stateStudy) {
    if (!argv.includes('--runtimes')) options.runtimes = ['own'];
    options.tasks ??= [...CLAIM_TASKS];
    options.runs ??= 1;
    for (const task of options.tasks) startStatePlan(task, options.startState);
    if (options.pairEngine && options.runtimes.join(',') !== 'own') throw Error('PAIR_ENGINE_REQUIRES_OWN: omit --runtimes');
    if (options.exclusions || options.topUp || options.step1) throw Error('START_STATE_STUDY_FLAGS: bank exclusions, top-up and step1 apply to speed banks');
  }
  options.tasks ??= [...SUITES[options.suite]];
  options.runs ??= options.suite === 'baseline' ? 2 : 5;
  return options;
}
export const attemptName = row => `r${row.run}-${row.runtime}-${row.task}${row.cursorArm ? `-${row.cursorArm}` : ''}`;

export const pairNeeded = record => !!record && !attemptStopCause(record) && record.result?.results?.[0]?.passed === false;
// One shared preparation, with a failure-only engine row immediately after its Glide row.
// Each runProof call retains its preflight, owner-away, permission and cleanup stops.
export async function runTurnProof(options, dependencies = {}) {
  let preparation;
  const prepare = dependencies.prepare;
  const report = { kind: 'information-only', plan: options.plan, results: [], refused: [], loadWarnings: [], startState: options.startState };
  for (const row of options.plan) {
    if (row.pairOnly && !pairNeeded(report.results.find(item => item.task === row.task && item.run === row.run && item.runtime === 'own'))) continue;
    const part = await runProof({ ...options, plan: [row] }, { ...dependencies,
      ...(preparation || prepare ? { prepare: async args => preparation ??= await prepare(args) } : {}) });
    preparation ??= part.glidePreparation;
    report.results.push(...part.results.map(result => ({ ...row, ...result })));
    report.refused.push(...part.refused ?? []); report.loadWarnings.push(...part.loadWarnings);
    if (part.glidePreparation) report.glidePreparation = part.glidePreparation;
    if (part.buildUnverified) report.buildUnverified = true;
    if (part.stopped) { report.stopped = part.stopped; break; }
  }
  return report;
}

// An attempt directory's record, with result.json read when attempt.json does not inline it.
export function loadAttempt(dir, { exists = existsSync, read = readFileSync } = {}) {
  const file = join(dir, 'attempt.json');
  if (!exists(file)) return undefined;
  const record = JSON.parse(read(file, 'utf8'));
  if (!record.result && exists(join(dir, 'result.json'))) record.result = JSON.parse(read(join(dir, 'result.json'), 'utf8'));
  const stop = exists(join(dir, 'stop.json')) ? JSON.parse(read(join(dir, 'stop.json'), 'utf8')).cause : undefined;
  const observed = attemptStopCause(record);
  return { record, stop: SAFETY_STOP.test(stop ?? '') ? stop : SAFETY_STOP.test(observed ?? '') ? observed : stop ?? observed };
}
export const attemptCommit = record => attemptRowsOf(record)[0]?.sleightCommit ?? record?.result?.sleight?.commit;
const attemptRowsOf = record => Array.isArray(record?.result?.results) ? record.result.results : [];
// Stops the owner must deal with before resume may move past the row (name it with --cleared).
const SAFETY_STOP = /^(PERMISSION_PROMPT|OBSERVER_STOP|APP_DIALOG|CLEANUP_ERROR|GROUP_UNCLEAN|GROUP_CLEANUP_UNVERIFIED)\b/;

// Resume plan, decided before anything runs. A row is kept only when its attempt completed
// (attemptStopCause is undefined) on this commit. An attempt that was cancelled, signalled or did not
// complete is set aside and runs again. A safety stop refuses the resume until --cleared names the row,
// which then runs again. Another commit's row refuses the resume unless --force, and keeps its own commit label.
export function resumePlan(plan, out, { commit, startState, cleared = [], force = false, exists = existsSync, read = readFileSync } = {}) {
  // A sitting from before the lock existed leaves no sitting.lock; its report.json appears only when it ends.
  if (!exists(join(out, 'report.json')) && !force)
    throw Error(`RESUME_UNFINISHED_SITTING: ${out} has no report.json, so a sitting may still be running there; pass --force once it has exited`);
  const decisions = new Map(), problems = [];
  for (const row of plan) {
    const name = attemptName(row), dir = join(out, name);
    if (!exists(dir)) continue;
    const loaded = loadAttempt(dir, { exists, read });
    if (!loaded) { decisions.set(name, { action: 'rerun', why: 'interrupted' }); continue; }
    if (startState && loaded.record.startState?.mode !== startState) {
      problems.push(`RESUME_START_STATE_MISMATCH: ${name} has ${loaded.record.startState?.mode ?? 'unrecorded'} state, requested ${startState}; use a new out directory`); continue;
    }
    if (loaded.stop && SAFETY_STOP.test(loaded.stop) && !cleared.includes(name)) {
      problems.push(`RESUME_BLOCKED: ${name} stopped with ${loaded.stop}; deal with it, then pass --cleared ${name}`); continue;
    }
    if (loaded.stop) { decisions.set(name, { action: 'rerun', why: 'stopped' }); continue; }
    const rowCommit = attemptCommit(loaded.record);
    if (rowCommit !== commit && !force) {
      problems.push(`RESUME_COMMIT_MISMATCH: ${name} ran on ${rowCommit ?? 'an unknown commit'}, this is ${commit}; pass --force to keep it`); continue;
    }
    decisions.set(name, { action: 'keep', record: loaded.record });
  }
  if (problems.length) throw Error(problems.join('\n'));
  return decisions;
}
// The completed hook for runProof: kept rows come back, set-aside rows move to <dir>.<why>-<time>
// (kept as evidence) when the sitting reaches them, inside the sitting's out-directory lock.
export function resumeHook(decisions, out, { rename = renameSync, now = Date.now } = {}) {
  return row => {
    const name = attemptName(row), decision = decisions.get(name);
    if (decision?.action === 'keep') return decision.record;
    if (decision?.action === 'rerun') { const dir = join(out, name); rename(dir, `${dir}.${decision.why}-${now()}`); }
    return undefined;
  };
}
// One sitting per out directory: sitting.lock holds the owner's pid and is checked live.
export function lockOut(out, { pid = process.pid, alive = isAlive, now = () => new Date().toISOString() } = {}) {
  const file = join(out, 'sitting.lock');
  for (let tries = 0; tries < 2; tries++) {
    try { writeFileSync(file, JSON.stringify({ pid, startedAt: now() }) + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let holder;
      try { holder = JSON.parse(readFileSync(file, 'utf8')).pid; } catch {}
      if (Number.isSafeInteger(holder) && alive(holder)) throw Error(`OUT_IN_USE: pid ${holder} holds ${file}`);
      unlinkSync(file); continue;
    }
    return () => { try { if (JSON.parse(readFileSync(file, 'utf8')).pid === pid) unlinkSync(file); } catch {} };
  }
  throw Error(`OUT_LOCK_UNAVAILABLE: ${file}`);
}
function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function taskRefusal(row, phase, { running = [], finderWindows = [], untitledFinder = 0 } = {}) {
  const needs = TASK_NEEDS[row.task] ?? {};
  if (phase === 'before') {
    const open = (needs.closed ?? []).filter(name => running.includes(name));
    if (open.length) return `PRECONDITION_APP_RUNNING: ${open.join(', ')} must be closed before ${row.task} setup`;
  }
  // Without a title the fixture check would pass blind, so an untitled on-screen Finder window fails it.
  if (needs.finderWindows && untitledFinder)
    return `${phase === 'before' ? 'PRECONDITION_' : ''}FINDER_TITLES_UNREADABLE: ${untitledFinder} on-screen Finder window(s) without a title`;
  if (needs.finderWindows && finderWindows.length) {
    const titles = finderWindows.map(window => window.title).join(', ');
    return phase === 'before' ? `PRECONDITION_FINDER_FIXTURE_OPEN: ${titles}` : `FINDER_FIXTURE_LEFT_OPEN: ${titles}`;
  }
  return undefined;
}
// The pass-hygiene snapshot helper, compiled (when its cached binary is missing) at nice 20 by main
// before the first row's preflight, never between rows while an attempt's window may open.
export const windowControlNiced = ({ run = runOwned } = {}) => beginWindowControl({
  run: (command, args, options) => run('/usr/bin/nice', ['-n', '20', command, ...args], options) });
// Observations for one row: pgrep per named process, and one window snapshot for Finder tasks.
// windowControl is the helper main built up front.
export function taskChecker({ run = runOwned, windowControl } = {}) {
  let control;
  const isRunning = async name => {
    const result = await run('/usr/bin/pgrep', ['-x', name], { timeoutMs: 10000 });
    if (!result.groupClean || ![0, 1].includes(result.exit?.code)) throw Error(`PRECONDITION_CHECK_FAILED: pgrep ${name}`);
    return result.exit.code === 0;
  };
  return async (row, phase) => {
    const needs = TASK_NEEDS[row.task] ?? {};
    const running = [];
    if (phase === 'before') for (const name of needs.closed ?? []) if (await isRunning(name)) running.push(name);
    let finderWindows = [], untitledFinder = 0;
    if (needs.finderWindows) {
      if (!windowControl) throw Error('PRECONDITION_CHECK_FAILED: no window snapshot helper was built');
      control ??= await windowControl();
      const finder = (await control.snapshot()).windows.filter(window => window.bundle === 'com.apple.finder');
      finderWindows = finder.filter(window => typeof window.title === 'string' && FINDER_FIXTURE.test(window.title));
      untitledFinder = finder.filter(window => window.onScreen === true && typeof window.title !== 'string').length;
    }
    return taskRefusal(row, phase, { running, finderWindows, untitledFinder });
  };
}

// ---- Summary ----
const shortName = name => String(name).replace(/^mcp__.*__/, '');
const textBlocks = content => typeof content === 'string' ? [content]
  : Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text) : [];
const bytes = text => Buffer.byteLength(text, 'utf8');
// One code per refused ledger row ("1 click(94) → 94 refused STALE_READ"). An error result with
// no ledger row counts once, by its leading code, a tool_use_error, or ERROR.
export function refusalCodes(text, isError) {
  const codes = [...text.matchAll(/^\d+ .*\brefused ([A-Z][A-Z0-9_]{2,})\b/gm)].map(match => match[1]);
  if (codes.length || !isError) return codes;
  if (/<tool_use_error>/.test(text)) return ['TOOL_USE_ERROR'];
  // The action line may follow other text; a bare code counts only on the first line.
  const code = /^sleight: action \d+ \w+: ([A-Z][A-Z0-9_]{2,})\b/m.exec(text)?.[1] ??
    /^([A-Z][A-Z0-9_]{2,})\b/.exec(text.split('\n')[0])?.[1];
  return [code ?? 'ERROR'];
}
export function transcriptStats(text) {
  const tools = {}, refusals = {};
  let toolCalls = 0, resultBytes = 0, readCalls = 0, readBytes = 0, images = 0, errors = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const content = Array.isArray(event?.message?.content) ? event.message.content : [];
    for (const block of content) {
      if (event.type === 'assistant' && block?.type === 'tool_use') {
        toolCalls++; const name = shortName(block.name); tools[name] = (tools[name] ?? 0) + 1;
      }
      if (event.type === 'user' && block?.type === 'tool_result') {
        const texts = textBlocks(block.content), size = texts.reduce((sum, t) => sum + bytes(t), 0), joined = texts.join('\n');
        resultBytes += size;
        if (Array.isArray(block.content)) images += block.content.filter(part => part?.type === 'image').length;
        // A tree read: the result carries a window header, as getAXState and getApp print it.
        if (/(^|\n)Window: "/.test(joined)) { readCalls++; readBytes += size; }
        if (block.is_error) errors++;
        for (const code of refusalCodes(joined, block.is_error === true)) refusals[code] = (refusals[code] ?? 0) + 1;
      }
    }
  }
  return { toolCalls, tools, errors, refusals, resultBytes, readCalls, readBytes, images };
}
export const armHome = (env = process.env) => env.BENCH_ARM_HOME || join(homedir(), 'Library', 'Caches', 'sleight-bench');
// run.mjs writes evidence at <arm home>/evidence/<stamp>/sleight-<task>-<run>[-hold-N]; the last hold is the recorded attempt.
export function evidenceDir(result, row, { home = armHome(), list = readdirSync } = {}) {
  if (typeof result?.stamp !== 'string' || !/^[0-9TZ:.-]+$/.test(result.stamp)) return undefined;
  // Each child receives --runs 1, even when the outer bank is on round five.
  const childRun = result?.results?.[0]?.run ?? row.run;
  const base = join(home, 'evidence', result.stamp), prefix = `sleight-${row.task}-${childRun}`;
  let names;
  try { names = list(base).filter(name => name === prefix || name.startsWith(`${prefix}-hold-`)); } catch { return undefined; }
  const hold = name => Number(/-hold-(\d+)$/.exec(name)?.[1] ?? 1);
  return names.length ? join(base, names.sort((a, b) => hold(a) - hold(b)).at(-1)) : undefined;
}
const round = (n, places = 1) => Number.isFinite(n) ? Number(n.toFixed(places)) : null;
// transcriptToolCalls counts the model's tool_use blocks; relayCalls is sleight's trace count of
// calls it served. They measure different things (8 against 31 on GLS4's menu run) and are never mixed.
export function engineTraceReceipt(files, { read = readFileSync } = {}) {
  const calls = new Map(); let malformed = false, own = false;
  for (const file of files) {
    let text;
    try { text = read(file, 'utf8'); } catch { malformed = true; continue; }
    for (const line of text.split('\n').filter(Boolean)) {
      let event;
      try { event = JSON.parse(line); } catch { malformed = true; continue; }
      const msg = event?.msg, key = `${file}:${msg?.id}`;
      if (Object.hasOwn(msg?.result ?? {}, 'runtimeReceipt')) own = true;
      if (msg?.id === undefined) continue;
      if (event.direction === 'call-received' && msg.params?.name === 'js') calls.set(key, { sent: false });
      const call = calls.get(key);
      if (!call) continue;
      if (event.direction === 'to-server' && msg.method === 'tools/call') call.sent = true;
      if (event.direction === 'from-server' && msg.method === undefined && call.sent) call.reply = msg;
      if (event.direction === 'to-client' && msg.method === undefined) call.client = msg;
    }
  }
  const successful = call => call?.result && !call.error && call.result.isError !== true &&
    Array.isArray(call.result.content) && call.result.content.length > 0;
  const rows = [...calls.values()];
  const served = rows.filter(call => call.reply && successful(call.client)).length;
  return { schema: 'sleight.engine-trace-receipt/1', status: !malformed && !own && served > 0 ? 'verified' : 'unverified', served, traceFiles: files.length };
}
export function summarizeAttempt(record, dir, { home = armHome(), read = readFileSync, exists = existsSync, list = readdirSync, stop } = {}) {
  let result = record.result;
  if (!result && exists(join(dir, 'result.json'))) result = JSON.parse(read(join(dir, 'result.json'), 'utf8'));
  const row = Array.isArray(result?.results) ? result.results[0] ?? {} : {};
  const timing = row.timing ?? {};
  const evidence = evidenceDir(result, record, { home, list });
  let traces = [], transcript, stats;
  if (evidence) {
    try { traces = list(evidence).filter(name => /^trace-\d+\.jsonl$/.test(name)).sort().map(name => join(evidence, name)); } catch {}
    if (exists(join(evidence, 'transcript.jsonl'))) {
      transcript = join(evidence, 'transcript.jsonl'); stats = transcriptStats(read(transcript, 'utf8'));
    }
  }
  const actions = timing.glideActions, phases = timing.glideActionPhases;
  return {
    task: record.task, runtime: record.runtime, run: record.run, commit: attemptCommit({ result }) ?? null,
    startState: record.startState ?? null,
    ...(record.runtime === 'engine' && { engineReceipt: engineTraceReceipt(traces, { read }) }),
    engine: result?.engine ?? null, load: { start: row.loadStart ?? null, end: row.loadEnd ?? null },
    ...(stop && { stopped: stop }),
    passed: row.passed ?? false, reason: row.reason ?? (result ? undefined : 'NO_RESULT'), exitCode: record.code, signal: record.signal ?? undefined,
    wallSeconds: row.seconds ?? null, agentSeconds: row.agentSeconds ?? null, turns: row.turns ?? null,
    transcriptToolCalls: stats?.toolCalls ?? null, relayCalls: timing.calls ?? null, relayRefused: timing.refused ?? null,
    tools: stats?.tools ?? {}, refusals: stats?.refusals ?? {}, toolErrors: stats?.errors ?? null,
    modelMs: timing.modelMs ?? null, toolMs: timing.toolMs ?? null,
    readCalls: stats?.readCalls ?? null, readBytes: stats?.readBytes ?? null, resultBytes: stats?.resultBytes ?? null, images: stats?.images ?? null,
    glide: phases ? { cells: timing.glideCells, actions, failures: timing.glideActionFailures,
      nativeTimingMissing: timing.glideNativeTimingMissingActions, cellMs: round(timing.glideCellMs),
      phaseSumsMs: Object.fromEntries(Object.entries(phases).map(([key, n]) => [key, round(n)])),
      perActionMs: actions > 0 ? Object.fromEntries(Object.entries(phases).map(([key, n]) => [key, round(n / actions)])) : null } : null,
    evidence: { attempt: join(dir, 'attempt.json'), log: join(dir, 'command.log'),
      result: exists(join(dir, 'result.json')) ? join(dir, 'result.json') : undefined, resultFile: record.resultFile, dir: evidence, transcript, traces },
  };
}
function buildStudySummary(out, plan, report = {}, options = {}) {
  const { exists = existsSync, read = readFileSync } = options;
  const refused = new Map((report.refused ?? []).map(row => [attemptName(row), row.reason]));
  // An attempt that stopped the sitting (cancelled, signalled, a safety or cleanup stop, incomplete)
  // is listed with its cause and evidence but does not count as ran.
  const candidates = plan.map(row => {
    const dir = join(out, attemptName(row)), loaded = loadAttempt(dir, { exists, read });
    if (loaded) return summarizeAttempt(loaded.record, dir, { ...options, stop: loaded.stop });
    return { task: row.task, runtime: row.runtime, run: row.run, passed: false,
      ...(refused.has(attemptName(row)) ? { refused: refused.get(attemptName(row)) } : { notRun: true }) };
  });
  const included = candidates.filter((row, i) => !plan[i].pairOnly || candidates.some(own => own.task === row.task && own.run === row.run && own.runtime === 'own' &&
    !own.notRun && !own.refused && !own.stopped && own.passed === false));
  const tasks = included.filter(row => row.runtime === 'own'), engineTasks = included.filter(row => row.runtime === 'engine');
  const pairs = tasks.filter(row => row.runtime === 'own' && !row.notRun && !row.refused && !row.passed).map(glide => {
    const engine = engineTasks.find(row => row.task === glide.task && row.run === glide.run && row.runtime === 'engine');
    const gap = !engine || engine.notRun || engine.refused || engine.stopped || engine.engineReceipt?.status !== 'verified' || !Number.isFinite(engine.wallSeconds) ? 'engine-unavailable'
      : engine.passed ? 'glide-only' : 'both';
    return { task: glide.task, glide, engine: engine ?? null, gap };
  });
  const countsFor = rows => {
    const ran = rows.filter(t => !t.refused && !t.notRun && !t.stopped);
    const sum = key => ran.reduce((total, t) => total + (Number.isFinite(t[key]) ? t[key] : 0), 0);
    return { planned: rows.length, ran: ran.length, passed: ran.filter(t => t.passed).length,
      refused: rows.filter(t => t.refused).length, stoppedAttempts: rows.filter(t => t.stopped).length,
      notRun: rows.filter(t => t.notRun).length,
      totals: { wallSeconds: round(sum('wallSeconds')), turns: sum('turns'), transcriptToolCalls: sum('transcriptToolCalls'),
        transcriptMissing: ran.filter(t => !Number.isFinite(t.transcriptToolCalls)).length, relayCalls: sum('relayCalls'), readBytes: sum('readBytes') } };
  };
  const commits = [...new Set(tasks.filter(t => !t.notRun && !t.refused).map(t => t.commit ?? 'unknown'))];
  return { kind: 'glf5-turn-count', commit: report.commit, commits, stopped: report.stopped,
    startState: report.startState ?? included.find(row => row.startState)?.startState?.mode ?? 'unrecorded',
    pairs, ...countsFor(tasks), tasks, engine: { ...countsFor(engineTasks), tasks: engineTasks } };
}
export function buildSummary(out, plan, report = {}, options = {}) {
  if (report.startState || plan.some(row => row.pairOnly)) return buildStudySummary(out, plan, report, options);
  const { exists = existsSync, read = readFileSync } = options;
  const exclusions = new Map((report.exclusions ?? []).map(item => [item.task, item.reason]));
  const refused = new Map((report.refused ?? []).map(row => [attemptName(row), row.reason]));
  // An attempt that stopped the sitting (cancelled, signalled, a safety or cleanup stop, incomplete)
  // is listed with its cause and evidence but does not count as ran.
  const tasks = plan.map(row => {
    if (exclusions.has(row.task)) return { ...row, excluded: exclusions.get(row.task), passed: false };
    const dir = join(out, attemptName(row)), loaded = loadAttempt(dir, { exists, read });
    if (loaded) return summarizeAttempt(loaded.record, dir, { ...options, stop: loaded.stop });
    return { task: row.task, runtime: row.runtime, run: row.run, passed: false,
      ...(refused.has(attemptName(row)) ? { refused: refused.get(attemptName(row)) } : { notRun: true }) };
  });
  const ran = tasks.filter(t => !t.excluded && !t.refused && !t.notRun && !t.stopped);
  const sum = key => ran.reduce((total, t) => total + (Number.isFinite(t[key]) ? t[key] : 0), 0);
  const commits = [...new Set(ran.concat(tasks.filter(t => t.stopped)).map(t => t.commit ?? 'unknown'))];
  const score = scoreSpeedBank(plan, plan.map(row => loadAttempt(join(out, attemptName(row)), { exists, read })), report);
  return { kind: 'glf5-turn-count', commit: report.commit, commits, stopped: report.stopped, planned: plan.length, ran: ran.length, score,
    passed: ran.filter(t => t.passed).length, refused: tasks.filter(t => t.refused).length,
    excluded: tasks.filter(t => t.excluded).length, exclusions: report.exclusions ?? [],
    stoppedAttempts: tasks.filter(t => t.stopped).length, notRun: tasks.filter(t => t.notRun).length,
    totals: { wallSeconds: round(sum('wallSeconds')), turns: sum('turns'), transcriptToolCalls: sum('transcriptToolCalls'),
      transcriptMissing: ran.filter(t => !Number.isFinite(t.transcriptToolCalls)).length, relayCalls: sum('relayCalls'),
      readBytes: sum('readBytes') }, tasks };
}
// The plan of an existing out directory: its report, else the newest earlier report, else its attempt directories.
export function outPlan(out, { list = readdirSync, exists = existsSync, read = readFileSync } = {}) {
  const reports = ['report.json', 'speed-bank.json', ...list(out).filter(name => /^report-\d+\.json$/.test(name)).sort().reverse()];
  for (const name of reports) if (exists(join(out, name))) {
    const plan = JSON.parse(read(join(out, name), 'utf8')).plan;
    if (Array.isArray(plan)) return plan;
  }
  return list(out).map(name => /^r(\d+)-(own|engine)-([a-z-]+)$/.exec(name)).filter(Boolean)
    .map(([, run, runtime, task]) => ({ task, run: Number(run), runtime }));
}
const counts = object => Object.entries(object ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || '-';
const focus = row => {
  const before = row.startState?.beforeTask?.frontmostBundleId ?? 'unobserved', first = row.startState?.firstToolCall?.frontmostBundleId ?? 'unobserved';
  return `${before} | ${first} | ${before === 'unobserved' || first === 'unobserved' ? 'unobserved' : before === first ? 'same' : 'drift'}`;
};
function studyMarkdown(summary) {
  const lines = [`# GLF5 turn count (start state: ${summary.startState ?? 'unrecorded'}; sitting ${summary.commit ?? 'commit unknown'}; rows on ${summary.commits.join(', ') || 'none'})`, '',
    `${summary.ran} of ${summary.planned} ran, ${summary.passed} passed, ${summary.refused} refused, ${summary.stoppedAttempts} stopped, ` +
      `${summary.notRun} not run.` + (summary.stopped ? ` Sitting stopped: ${summary.stopped}.` : ''), '',
    'Turns are Claude Code\'s num_turns. Model tool calls come from the transcript, relay calls from sleight\'s trace.', '',
    '| Task | Runtime | Commit | Passed | Wall s | Turns | Model tool calls | Relay calls | Tools | Refusals | Glide actions | ms per action (read, send, total) | Read KB | Before task frontmost | First tool call frontmost | Start state |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const t of summary.tasks) {
    if (t.refused || t.notRun) { lines.push(`| ${t.task} | ${t.runtime} | | ${t.refused ? `refused: ${t.refused}` : 'not run'} | | | | | | | | | | unobserved | unobserved | unobserved |`); continue; }
    const per = t.glide?.perActionMs;
    const passed = t.stopped ? `stopped: ${t.stopped}` : t.passed ? 'yes' : `no${t.reason ? ` (${t.reason})` : ''}`;
    lines.push(`| ${t.task} | ${t.runtime} | ${t.commit ? t.commit.slice(0, 9) : '-'} | ${passed} | ${t.wallSeconds ?? '-'} | ${t.turns ?? '-'} | ` +
      `${t.transcriptToolCalls ?? '-'} | ${t.relayCalls ?? '-'} | ${counts(t.tools)} | ${counts(t.refusals)} | ${t.glide ? `${t.glide.actions} (${t.glide.failures} failed)` : '-'} | ` +
      `${per ? `${per.admissionReadMs}, ${per.sendMs}, ${per.totalMs}` : '-'} | ${Number.isFinite(t.readBytes) ? round(t.readBytes / 1024) : '-'} | ${focus(t)} |`);
  }
  const totals = summary.totals;
  lines.push('', `Glide totals: ${totals.wallSeconds} s, ${totals.turns} turns, ${totals.transcriptToolCalls} model tool calls` +
    `${totals.transcriptMissing ? ` (${totals.transcriptMissing} without a transcript)` : ''}, ${totals.relayCalls} relay calls.`);
  if (summary.pairs?.length) {
    lines.push('', '## Engine pairs', '', '| Task | Glide engine passed | Glide engine wall s | ChatGPT engine passed | ChatGPT engine wall s | gap | Before task frontmost | First tool call frontmost | Start state |', '|---|---|---|---|---|---|---|---|---|');
    for (const { task, glide, engine, gap } of summary.pairs)
      lines.push(`| ${task} | ${glide.passed ? 'yes' : 'no'} | ${glide.wallSeconds ?? '-'} | ${!engine || engine.notRun || engine.refused || engine.stopped || engine.engineReceipt?.status !== 'verified' ? 'unavailable' : engine.passed ? 'yes' : 'no'} | ${engine?.wallSeconds ?? '-'} | ${gap} | ${focus(engine ?? {})} |`);
  }
  if (summary.engine?.planned) lines.push('', `Engine rows: ${summary.engine.ran} of ${summary.engine.planned} ran, ${summary.engine.passed} passed; ` +
    `${summary.engine.totals.wallSeconds} s, ${summary.engine.totals.turns} turns, ${summary.engine.totals.transcriptToolCalls} model tool calls, ${summary.engine.totals.relayCalls} relay calls.`);
  lines.push('Evidence paths per task are in summary.json.');
  return lines.join('\n') + '\n';
}
export function summaryMarkdown(summary) {
  if (!summary.score) return studyMarkdown(summary);
  const lines = [`# GLF5 turn count (sitting ${summary.commit ?? 'commit unknown'}; rows on ${summary.commits.join(', ') || 'none'})`, '',
    `${summary.ran} of ${summary.planned} ran, ${summary.passed} passed, ${summary.refused} refused, ${summary.stoppedAttempts} stopped, ` +
      `${summary.notRun} not run.` + (summary.stopped ? ` Sitting stopped: ${summary.stopped}.` : ''), '',
    'Turns are Claude Code\'s num_turns. Model tool calls come from the transcript, relay calls from sleight\'s trace.', '',
    '| Task | Runtime | Commit | Passed | Wall s | Turns | Model tool calls | Relay calls | Tools | Refusals | Glide actions | ms per action (read, send, total) | Read KB | Run |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const t of summary.tasks) {
    if (t.excluded) { lines.push(`| ${t.task} | ${t.runtime} | | excluded: ${t.excluded} | | | | | | | | | | ${t.run} |`); continue; }
    if (t.refused || t.notRun) { lines.push(`| ${t.task} | ${t.runtime} | | ${t.refused ? `refused: ${t.refused}` : 'not run'} | | | | | | | | | | ${t.run} |`); continue; }
    const per = t.glide?.perActionMs;
    const passed = t.stopped ? `stopped: ${t.stopped}` : t.passed ? 'yes' : `no${t.reason ? ` (${t.reason})` : ''}`;
    lines.push(`| ${t.task} | ${t.runtime} | ${t.commit ? t.commit.slice(0, 9) : '-'} | ${passed} | ${t.wallSeconds ?? '-'} | ${t.turns ?? '-'} | ` +
      `${t.transcriptToolCalls ?? '-'} | ${t.relayCalls ?? '-'} | ${counts(t.tools)} | ${counts(t.refusals)} | ${t.glide ? `${t.glide.actions} (${t.glide.failures} failed)` : '-'} | ` +
      `${per ? `${per.admissionReadMs}, ${per.sendMs}, ${per.totalMs}` : '-'} | ${Number.isFinite(t.readBytes) ? round(t.readBytes / 1024) : '-'} | ${t.run} |`);
  }
  const totals = summary.totals;
  lines.push('', `Totals over tasks that ran: ${totals.wallSeconds} s, ${totals.turns} turns, ${totals.transcriptToolCalls} model tool calls` +
    `${totals.transcriptMissing ? ` (${totals.transcriptMissing} without a transcript)` : ''}, ${totals.relayCalls} relay calls.`,
    'Evidence paths per task are in summary.json.', '', `Release gate: ${summary.score.passed ? 'pass' : 'incomplete or failed'}.`,
    summary.score.statistic + '.', summary.score.scope + '.',
    ...(summary.score.driverIdentityUnavailable ? [summary.score.driverIdentityUnavailable + '.'] : []), '',
    ...summary.score.reasons.map(reason => `- ${reason}`));
  lines.push('', '## Descriptive release statistics', '',
    '| Group | Engine s | Glide s | Change % | Limit % | Lost passes |', '|---|---|---|---|---|---|');
  for (const group of summary.score.descriptive.groups) lines.push(`| ${group.id} | ${group.engineSeconds ?? '-'} | ${group.ownSeconds ?? '-'} | ${group.deltaPercent ?? '-'} | ${group.limitPercent} | ${group.lostPasses} |`);
  const total = summary.score.descriptive.total;
  if (total) lines.push(`| Available groups total | ${total.engineSeconds} | ${total.ownSeconds} | ${total.deltaPercent ?? '-'} | 0 | ${total.lostPasses} |`);
  else lines.push(`Total unavailable. Missing groups or passing medians: ${(summary.score.descriptive.missingGroups ?? []).join(', ') || 'none recorded'}.`);
  lines.push('',
    'These statistics describe available groups. Full qualification still requires all eight groups and runtime proof.',
    `Top-up: ${summary.score.topUp ? 'used once; resume remaining scheduled rows, then results final' : 'two closest groups to 5 runs once, then final'}.`);
  for (const item of summary.exclusions) lines.push(`Excluded on both sides: ${item.task}, ${item.reason}.`);
  for (const [cohort, rows] of Object.entries(summary.score.cohorts)) {
    if (!rows.length) continue;
    lines.push('', `## ${cohort}`, '', '| Task | Engine passes/runs | Engine s | Engine turns | Glide passes/runs | Glide s | Glide turns |',
      '|---|---|---|---|---|---|---|');
    for (const t of rows) lines.push(`| ${t.task} | ${t.engine.passes}/${t.engine.runs} | ${t.engine.lowerMedianSeconds ?? '-'} | ${t.engine.lowerMedianTurns ?? '-'} | ` +
      `${t.own.passes}/${t.own.runs} | ${t.own.lowerMedianSeconds ?? '-'} | ${t.own.lowerMedianTurns ?? '-'} |`);
  }
  return lines.join('\n') + '\n';
}
export function writeSummary(out, plan, report, options) {
  const summary = buildSummary(out, plan, report, options);
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
  writeFileSync(join(out, 'summary.md'), summaryMarkdown(summary), { mode: 0o600 });
  return summary;
}
export function dryRun(options) {
  if (options.stateStudy) return turnPlan(options).map(row => ({ ...row, dir: attemptName(row), needs: TASK_NEEDS[row.task] ?? {},
    startState: startStatePlan(row.task, options.startState), ...(row.pairOnly && { when: 'Glide failed with verified cleanup' }),
    env: { SLEIGHT_RUNTIME: row.runtime }, command: proofCommand(row, { root, env: {} }).args.slice(1) }));
  const measured = measurementPlan(options);
  return { ...measured, plan: measured.plan.map(row => ({ ...row, dir: attemptName(row), needs: TASK_NEEDS[row.task] ?? {},
    command: proofCommand(row, { root, env: {} }).args.slice(1) })) };
}

export function checkBankIdentity(bank, { engine, source }) {
  if (!validEngine(engine) || !sameIdentity(bank.context.engine, engine)) throw Error('ENGINE_BUILD_CHANGED: start a fresh bank');
  if (source.sleightDirty !== false || source.sleightCommit !== bank.commit) throw Error('SOURCE_CHANGED: start a fresh bank');
}
export function checkBankAttempt(record, bank) {
  const result = record.result;
  const { claudeVersion = '2.1.289', model = 'claude-haiku-5-5', effort = 'high' } = bank.driver ?? {};
  if (!result) return;
  if (result.engine?.changed !== false || !sameIdentity(engineIdentity(result.engine.start), bank.context.engine) ||
      !sameIdentity(engineIdentity(result.engine.end), bank.context.engine)) throw Error('ENGINE_BUILD_CHANGED: start a fresh bank');
  const cli = result.armMetadata?.sleight?.claudeVersion;
  if (cli !== claudeVersion) throw Error(`CLAUDE_VERSION_CHANGED: expected ${claudeVersion}`);
  if (result.model !== model || result.effort !== effort || result.results?.some(row =>
    !Array.isArray(row.models) || !row.models.length || row.models.some(actual => actual !== model)))
    throw Error(`MODEL_UNVERIFIED: expected event model ${model} ${effort}`);
}
export function createBankContext({ engine, source, build, step1 }) {
  const context = { engine, sleightCommit: source.sleightCommit, build };
  if (step1) {
    assertStep1(step1, context);
    context.driverIdentity = step1.driverIdentity;
  } else context.driverIdentityUnavailable = 'No --step1 proof supplied; descriptive statistics only, runtime qualification unavailable';
  return context;
}
const planCoordinates = plan => plan.map(({ task, run, runtime }) => ({ task, run, runtime }));
export function checkResumeBank(bank, requested) {
  const excluded = new Set((bank.exclusions ?? []).map(item => item.task));
  // All exclusions are recorded with reasons and apply to both arms. No other coordinate may change.
  if ((bank.exclusions ?? []).some(item => !item.reason?.trim() || !sameIdentity(item.runtimes, ['engine', 'own'])))
    throw Error('EXCLUSION_INVALID');
  const candidates = [bank.plan, bank.initialPlan ?? bank.plan];
  const requestedTasks = new Set(requested.map(row => row.task));
  if (!candidates.some(plan => {
    const removed = new Set(plan.filter(row => !requestedTasks.has(row.task)).map(row => row.task));
    return [...removed].every(task => excluded.has(task)) &&
      sameIdentity(planCoordinates(plan.filter(row => !removed.has(row.task))), planCoordinates(requested));
  }))
    throw Error('RESUME_PLAN_CHANGED: only recorded paired exclusions or the scheduled top-up may change the plan');
}
export function excludeTask(bank, task, reason) {
  if (!bank.plan.some(row => row.task === task) || !reason?.trim()) throw Error('EXCLUSION_INVALID');
  bank.exclusions ??= [];
  if (!bank.exclusions.some(item => item.task === task)) bank.exclusions.push({ task, reason: reason.trim(),
    runtimes: ['engine', 'own'], at: new Date().toISOString() });
}
export function scheduleTopUp(bank, score) {
  if (bank.topUp) throw Error('TOP_UP_ALREADY_USED: results are final');
  if (score.reasons.some(reason => /attempt incomplete|bank stopped/.test(reason))) throw Error('TOP_UP_INCOMPLETE_BANK');
  const excluded = new Set((bank.exclusions ?? []).map(item => item.task));
  const candidates = score.descriptive.groups.filter(group => group.deltaPercent !== null &&
    bank.plan.filter(row => releaseGroupOf(row.task) === group.id && !excluded.has(row.task)).every(row => row.run <= 3));
  candidates.sort((a, b) => Math.abs(a.deltaPercent - a.limitPercent) - Math.abs(b.deltaPercent - b.limitPercent) || a.id.localeCompare(b.id));
  if (candidates.length < 2) throw Error('TOP_UP_NEEDS_TWO_THREE_RUN_GROUPS: five-run groups are already final');
  const groups = candidates.slice(0, 2).map(group => group.id);
  const tasks = [...new Set(bank.plan.filter(row => groups.includes(releaseGroupOf(row.task)) && !excluded.has(row.task)).map(row => row.task))];
  for (const task of tasks) {
    const trials = bank.plan.filter(row => row.task === task);
    if (trials.length !== 6 || new Set(trials.map(row => row.runtime)).size !== 2) throw Error('TOP_UP_NEEDS_THREE_RUNS_PER_SIDE');
  }
  const extra = turnPlan({ tasks, runs: 5, noncePrefix: bank.sessionId }).filter(row => row.run > 3);
  bank.initialPlan ??= structuredClone(bank.plan);
  bank.plan.push(...extra);
  bank.topUp = { groups, fromRuns: 3, toRuns: 5, final: true };
}

async function mainStudy(options, dependencies = {}) {
  if (options.dryRun) { console.log(JSON.stringify(dryRun(options), null, 2)); return; }
  if (options.preflightOnly) { await proofPreflight(options.ownerAwayFile); console.log('LIVE_PREFLIGHT_CLEAR'); return; }
  const plan = turnPlan(options);
  if (options.summarize) {
    const dir = options.summarize, reportFile = join(dir, 'report.json');
    const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : {};
    const summary = writeSummary(dir, outPlan(dir), report);
    console.log(JSON.stringify({ ran: summary.ran, planned: summary.planned, summary: join(dir, 'summary.md') })); return;
  }
  const { ownerAwayFile, out } = options;
  const source = (dependencies.sourceIdentity ?? sourceIdentity)(root);
  if (source.sleightDirty) throw Error('CLEAN_COMMIT_REQUIRED');
  if (existsSync(out) && !options.resume) throw Error(`OUT_EXISTS: ${out} (pass --resume to continue that sitting)`);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const unlock = lockOut(out);
  let bank, preserveBank = false;
  try {
    let decisions = new Map();
    if (options.resume) decisions = resumePlan(plan, out, { commit: source.sleightCommit, startState: options.startState, cleared: options.cleared, force: options.force });
    await (dependencies.preflight ?? proofPreflight)(ownerAwayFile);
    bank = mkdtempSync(join(dependencies.temporaryRoot ?? '/private/tmp', 'glf5-state-'));
    let binary;
    try { binary = await (dependencies.buildStartStateHelper ?? buildStartStateHelper)({ bank }); }
    catch (error) { preserveBank = error.uncollected === true; throw error; }
    const control = await (dependencies.windowControl ?? windowControlNiced)();
    const report = await runTurnProof({ ownerAwayFile, out, plan, startState: options.startState }, {
      ...dependencies,
      rowCheck: taskChecker({ run: dependencies.run, windowControl: async () => control }),
      completed: resumeHook(decisions, out),
      execute: dependencies.execute ?? ((row, dir, away) => proofAttempt(row, dir, away, { startState: { mode: options.startState, binary } })),
      onStop: (row, _record, cause) => writeFileSync(join(out, attemptName(row), 'stop.json'),
        JSON.stringify({ cause, at: new Date().toISOString() }) + '\n', { mode: 0o600 }),
    });
    report.commit = source.sleightCommit;
    if (existsSync(join(out, 'report.json'))) renameSync(join(out, 'report.json'), join(out, `report-${Date.now()}.json`));
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    for (const warning of report.loadWarnings) console.log(warning);
    const summary = writeSummary(out, plan, report);
    console.log(JSON.stringify({ ran: summary.ran, passed: summary.passed, refused: summary.refused, stopped: report.stopped,
      planned: summary.planned, summary: join(out, 'summary.md') }));
    // A refused task means the sitting is incomplete, so it exits 1 like a failed task.
    process.exitCode = proofExitCode(report) || (summary.refused ? 1 : 0);
  } finally { if (bank && !preserveBank) rmSync(bank, { recursive: true, force: true }); unlock(); }
}

export async function main(argv, deps = {}) {
  const sourceRead = deps.sourceRead ?? (() => sourceIdentity(root));
  const engineRead = deps.engineRead ?? (() => engineIdentity(readEngine()));
  const buildFor = deps.runtimeBuild ?? runtimeBuild;
  const preflight = deps.preflight ?? proofPreflight;

  const options = parseArgs(argv);
  if (options.ringAB) return (await import('../bench/hand/glide-ab.mjs')).runRingAB(options, deps);
  if (options.stateStudy) return mainStudy(options, deps);
  if (options.dryRun) { console.log(JSON.stringify(dryRun(options), null, 2)); return; }
  if (options.preflightOnly) { await preflight(options.ownerAwayFile); console.log('LIVE_PREFLIGHT_CLEAR'); return; }
  if (options.summarize) {
    const dir = options.summarize, reportFile = join(dir, 'report.json');
    const bankFile = join(dir, 'speed-bank.json');
    const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8'))
      : existsSync(bankFile) ? JSON.parse(readFileSync(bankFile, 'utf8')) : {};
    const bank = existsSync(bankFile) ? JSON.parse(readFileSync(bankFile, 'utf8')) : {};
    const summary = writeSummary(dir, bank.plan ?? outPlan(dir), { ...report, ...bank, stopped: report.stopped });
    console.log(JSON.stringify({ ran: summary.ran, planned: summary.planned, releaseGatePassed: summary.score?.passed, summary: join(dir, 'summary.md') })); return;
  }
  const { ownerAwayFile, out } = options;
  const source = sourceRead();
  if (source.sleightDirty) throw Error('CLEAN_COMMIT_REQUIRED');
  if (existsSync(out) && !options.resume) throw Error(`OUT_EXISTS: ${out} (pass --resume to continue that sitting)`);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const unlock = lockOut(out);
  try {
    const bankFile = join(out, 'speed-bank.json');
    const initialEngine = engineRead();
    if (!validEngine(initialEngine)) throw Error('ENGINE_VERSION_BUILD_UNAVAILABLE');
    let bank;
    if (options.resume) {
      if (!existsSync(bankFile)) throw Error('RESUME_BANK_MISSING: use --summarize for legacy evidence; start a fresh speed bank');
      bank = JSON.parse(readFileSync(bankFile, 'utf8'));
      const requestedBank = structuredClone(bank);
      for (const item of options.exclusions ?? []) excludeTask(requestedBank, item.task, item.reason);
      checkResumeBank(requestedBank, turnPlan(options));
      checkBankIdentity(bank, { engine: initialEngine, source });
      if (options.step1) {
        const qualified = createBankContext({ engine: initialEngine, source, build: buildFor(root, 'own'),
          step1: JSON.parse(readFileSync(options.step1, 'utf8')) });
        if (!sameIdentity(bank.context.driverIdentity, qualified.driverIdentity)) throw Error('RESUME_DRIVER_CHANGED');
      }
    } else {
      const sessionId = randomUUID();
      bank = { schema: 'sleight.glide-speed-bank/1', sessionId, commit: source.sleightCommit,
        context: createBankContext({ engine: initialEngine, source, build: buildFor(root, 'own'),
          step1: options.step1 ? JSON.parse(readFileSync(options.step1, 'utf8')) : undefined }),
        exclusions: [], driver: { claudeVersion: '2.1.289', model: 'claude-haiku-5-5', effort: 'high' },
        plan: turnPlan({ ...options, noncePrefix: sessionId }), measurement: measurementPlan(options) };
      writeFileSync(bankFile, JSON.stringify(bank, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    let decisions = new Map();
    if (options.resume) decisions = resumePlan(bank.plan, out, { commit: source.sleightCommit, cleared: options.cleared, force: options.force });
    const saveBank = () => writeFileSync(bankFile, JSON.stringify(bank, null, 2) + '\n', { mode: 0o600 });
    for (const item of options.exclusions ?? []) excludeTask(bank, item.task, item.reason);
    if (options.topUp) {
      const score = scoreSpeedBank(bank.plan, bank.plan.map(row => loadAttempt(join(out, attemptName(row)))), bank);
      scheduleTopUp(bank, score);
    }
    saveBank();
    const plan = bank.plan;
    // Build the Finder snapshot helper now, behind its own preflight, so no compile runs between attempts.
    let windowControl;
    if (!deps.rowCheck && plan.some(row => TASK_NEEDS[row.task]?.finderWindows)) { await preflight(ownerAwayFile); windowControl = await windowControlNiced(); }
    const checkTask = deps.rowCheck ?? taskChecker({ windowControl: windowControl && (() => windowControl) });
    const rowCheck = async (row, phase, record) => {
      const excluded = bank.exclusions?.find(item => item.task === row.task);
      if (phase === 'before' && excluded) return excluded.reason;
      const reason = await checkTask(row, phase, record);
      if (phase === 'before' && reason) { excludeTask(bank, row.task, reason); saveBank(); }
      return reason;
    };
    const report = await runProof({ ownerAwayFile, out, plan }, {
      ...(deps.prepare && { prepare: deps.prepare }),
      completed: row => bank.exclusions?.some(item => item.task === row.task) ? undefined : resumeHook(decisions, out)(row),
      preflight: async file => {
        await preflight(file);
        checkBankIdentity(bank, { engine: engineRead(), source: sourceRead() });
      },
      rowCheck: (row, phase) => phase === 'before' ? rowCheck(row, phase) : undefined,
      execute: async (row, dir, away) => {
        const { proofAttempt } = await import('./glc1-runtime-proof.mjs');
        const buildRead = () => {
          const engine = engineRead();
          return { ...sourceRead(), runtime: row.runtime, runtimeBuild: buildFor(root, row.runtime, engine.version),
            engineVersion: engine.version, engineBuild: engine.build };
        };
        const buildStart = buildRead();
        const record = await (deps.attempt ?? proofAttempt)(row, dir, away);
        // Decide the raw stop before checking identity or event models. Run the after check even
        // for a pre-model fixture failure; a bank finding can never replace a safety cause.
        let cause = attemptStopCause(record);
        const findings = [];
        try {
          const left = await rowCheck(row, 'after', record);
          if (left && !SAFETY_STOP.test(cause ?? '')) cause = `CLEANUP_ERROR: ${left}`;
        } catch (error) {
          if (!SAFETY_STOP.test(cause ?? '')) cause = `CLEANUP_ERROR: ${error.message}`;
          else findings.push(`after check: ${error.message}`);
        }
        record.sessionId = bank.sessionId;
        record.buildStart = buildStart;
        try { record.buildEnd = buildRead(); } catch (error) { findings.push(error.message); }
        for (const check of [() => checkBankIdentity(bank, { engine: engineRead(), source: sourceRead() }),
          () => checkBankAttempt(record, bank)]) {
          try { check(); } catch (error) { findings.push(error.message); }
        }
        record.bankFindings = findings;
        writeFileSync(join(out, attemptName(row), 'attempt.json'), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
        cause ??= findings[0];
        if (cause) {
          writeFileSync(join(out, attemptName(row), 'stop.json'), JSON.stringify({ cause, findings }) + '\n', { mode: 0o600 });
          throw Error(cause);
        }
        return record;
      },
      onStop: (row, _record, cause) => writeFileSync(join(out, attemptName(row), 'stop.json'),
        JSON.stringify({ cause, at: new Date().toISOString() }) + '\n', { mode: 0o600 }),
    });
    report.sessionId = bank.sessionId;
    report.context = bank.context;
    report.measurement = bank.measurement;
    report.exclusions = bank.exclusions;
    report.topUp = bank.topUp;
    try { checkBankIdentity(bank, { engine: engineRead(), source: sourceRead() }); }
    catch (error) { report.stopped ??= error.message; }
    report.commit = source.sleightCommit;
    if (existsSync(join(out, 'report.json'))) renameSync(join(out, 'report.json'), join(out, `report-${Date.now()}.json`));
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    for (const warning of report.loadWarnings) console.log(warning);
    const summary = writeSummary(out, plan, report);
    console.log(JSON.stringify({ ran: summary.ran, passed: summary.passed, refused: summary.refused, excluded: summary.excluded, stopped: report.stopped,
      planned: plan.length, releaseGatePassed: summary.score?.passed, summary: join(out, 'summary.md') }));
    // Preconditions exclude both arms; ordinary failed attempts still set a nonzero status.
    process.exitCode = proofExitCode(report) || (summary.refused || summary.excluded ? 1 : 0);
  } finally { unlock(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
