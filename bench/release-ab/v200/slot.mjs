import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { windowCover } from '../../fowl/window-cover.mjs';
import { cardTime } from '../../card-time.mjs';
import { auditVerdict, taskLoad } from '../../post-run.mjs';
import { coverFacts } from './cover.mjs';
import { transcriptStats } from './scoreboard.mjs';

export const SLOT_MAX_LOAD = 5;
export const CAPS = { setup: 180000, agent: 720000, grade: 60000, cleanup: 120000 };
const MAX_COVER_WAIT_MS = 3 * 60_000; // The existing browser-group guard allows three one-minute sleeps.
export function phaseBudget(caps, phase, browser) {
  const wait = phase.browserCoverWaitMs;
  const allowance = browser && phase.name === 'setup' && Number.isSafeInteger(wait) && wait > 0
    ? Math.min(wait, MAX_COVER_WAIT_MS) : 0;
  return caps[phase.name] + allowance;
}
export function sweepStop(reason = '') {
  return /^(?:OWNER_AWAY_REQUIRED|LIVE_HOLD|LIVE_LOCK_KEPT|FOREIGN_INPUT|PERSON_TOOK_OVER|USER_STOPPED|CANCELLED|CHATGPT_ENGINE_CHANGED|BANK_IDENTITY_CHANGED|GLIDE_SERVING_BUILD_MISMATCH|UNEXPECTED_GLIDE_SERVING_RUNTIME)(?:\b|:)/.test(reason);
}
function coverVerdict(verdict, window) {
  if (!Number.isFinite(window?.fraction)) return verdict;
  const { owner, bundle, fraction, processStartedAtMs, launchedBeforeSweep } = window;
  const reason = `covered by ${owner || 'unknown app'} (${Math.round(fraction * 100)}%)${bundle ? ` [${bundle}]` : ''}`;
  return { ...verdict, reason, cover: { owner, ...(bundle ? { bundle } : {}), fraction,
    ...(Number.isFinite(processStartedAtMs) ? { processStartedAtMs } : {}),
    ...(typeof launchedBeforeSweep === 'boolean' ? { launchedBeforeSweep } : {}) } };
}
export function classify(facts = {}) {
  if (facts.setupFailed || facts.preSkipped || facts.screenCheckFailed || facts.timeoutPhase === 'setup') return { class: 'harness-skip', rule: 1 };
  if (facts.interrupted) return { class: 'harness-skip', rule: 2 };
  const stopped = facts.approvalStop || facts.appDialog || facts.observerError || facts.exitDisagreements?.length;
  const hasGrade = typeof facts.graded?.passed === 'boolean';
  const failed = facts.graded?.passed === false || facts.timeoutPhase === 'agent';
  const coverEligible = hasGrade || failed;
  if (coverEligible && (facts.coverAtStart || facts.systemAlertCover))
    return coverVerdict({ class: 'harness-skip', rule: 3 }, facts.startCover ?? facts.alertCover);
  if (coverEligible && facts.coverMidSlot?.alreadyRunning === true)
    return coverVerdict({ class: 'indeterminate', rule: 4 }, facts.coverMidSlot);
  if (!stopped && facts.graded?.completeTrace && hasGrade)
    return { class: failed ? 'glide-fail' : 'pass', rule: 5 };
  if (!stopped && facts.timeoutPhase === 'agent') return { class: 'glide-fail', rule: 5 };
  if (!stopped && !facts.graded && (facts.cleanupSkip || facts.timeoutPhase === 'cleanup')) return { class: 'harness-skip', rule: 1 };
  return { class: 'indeterminate', rule: 6 };
}
export function appFor(row) {
  if (/^word-/.test(row.task)) return 'com.microsoft.Word';
  if (/^excel-/.test(row.task)) return 'com.microsoft.Excel';
  if (/^finder-/.test(row.task) || row.task === 'cc-list-native') return 'com.apple.finder';
  if (/^textedit-/.test(row.task)) return 'com.apple.TextEdit';
  if (/firefox/.test(row.kind) || /firefox/.test(row.task)) return 'org.mozilla.firefox';
  if (/safari/.test(row.kind) || /safari/.test(row.task)) return 'com.apple.Safari';
  if (/chrome/.test(row.kind)) return 'com.google.Chrome';
  if (/^plain-helium/.test(row.kind)) return 'net.imput.helium';
  return row.app ?? row.task;
}
const put = (file, value) => {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); renameSync(file + '.tmp', file);
};
export function readPhases(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'phases.json'), 'utf8')); } catch { return { phases: [] }; }
}
export function lifecycle(dir, { ownerAwayFile, sweepStartedAtMs, verifyAfter } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'phases.json');
  const state = existsSync(file) ? readPhases(dir) : { phases: [], launched: [] };
  const save = () => put(file, state);
  return {
    ownerAwayFile,
    start(name) {
      const previous = state.phases.at(-1);
      if (previous?.name === name && !previous.endedAt) return;
      if (previous && !previous.endedAt) this.end(previous.name, 'ok');
      if (name === 'setup' && state.graded) {
        // An in-child hold retry starts a fresh attempt within the same slot.
        delete state.graded;
        delete state.telemetry;
        delete state.telemetryError;
        rmSync(join(dir, 'receipt.json'), { force: true });
        rmSync(join(dir, 'transcript.jsonl'), { force: true });
      }
      state.phase = name; state.phases.push({ name, startedAt: new Date().toISOString(), startedMs: Date.now() }); save();
    },
    end(name, result = 'ok') {
      const phase = state.phases.findLast(item => item.name === name && !item.endedAt);
      if (phase) Object.assign(phase, { endedAt: new Date().toISOString(), result }); save();
    },
    launched(items = []) {
      state.launched = items.map(({ pid, bundle, processStartedAtMs, launched, running }) => ({ pid, bundle, processStartedAtMs, launched, running })); save();
    },
    samples(value) { state.samples = { ...state.samples, ...value }; save(); },
    sampleCover(cover, coverRun) {
      const titles = {};
      this.samples(coverFacts(cover, coverRun, { sweepStartedAtMs, onTitle: (key, title) => { titles[key] = title; } }));
      const privateSummary = join(dir, 'cover-summary.json');
      if (Object.keys(titles).length) put(privateSummary, titles);
      else rmSync(privateSummary, { force: true });
    },
    coverWait(ms) {
      const phase = state.phases.at(-1);
      if (phase?.name !== 'setup' || phase.endedAt || !Number.isSafeInteger(ms) || ms <= 0) return;
      phase.browserCoverWaitMs = Math.min((phase.browserCoverWaitMs ?? 0) + ms, MAX_COVER_WAIT_MS);
      save();
    },
    browser(browser, notBefore) {
      const bundle = { safari: 'com.apple.Safari', firefox: 'org.mozilla.firefox', chrome: 'com.google.Chrome', helium: 'net.imput.helium' }[browser.browser];
      if (!Number.isInteger(browser.pid) || !bundle || browser.ownerCheck?.ok !== true) return;
      const current = JSON.parse(execFileSync('/usr/bin/swift', [fileURLToPath(new URL('../../live-jobs/host.swift', import.meta.url)), '--request'], {
        input: JSON.stringify({ operation: 'snapshot', pid: browser.pid, bundle }), encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
      }));
      if (!current.alive || current.bundle !== bundle || current.processStartedAtMs < notBefore - 1000) throw Error('BROWSER_LAUNCH_IDENTITY_UNVERIFIED');
      const item = { pid: browser.pid, bundle, processStartedAtMs: current.processStartedAtMs, launched: true, running: false };
      state.launched = [...(state.launched ?? []).filter(old => old.pid !== item.pid), item]; save();
    },
    graded(result, transcriptPath) {
      // The lifecycle calls this before entering its cleanup finally block.
      state.graded = { passed: result.taskPassed ?? result.passed, seconds: result.seconds, reason: result.reason,
        ...(result.timedRange && { timedRange: result.timedRange }),
        ...(result.postRun && { postRun: result.postRun }),
        ...(result.endEvidence && { endEvidence: result.endEvidence }),
        ...(typeof result.legacyPassed === 'boolean' ? { legacyPassed: result.legacyPassed, missingFields: result.missingFields } : {}),
        groupClean: result.groupClean, approvalStop: result.approvalStop, permissionPrompt: result.permissionPrompt,
        permissionRefusal: result.permissionRefusal, observerError: result.observerError, appDialog: result.appDialog, exitDisagreements: result.exitDisagreements };
      if (transcriptPath) {
        let transcript;
        try {
          const text = readFileSync(transcriptPath, 'utf8');
          const stats = text.trim() ? transcriptStats(text, { verifyAfter }) : null;
          const path = join(dir, 'transcript.jsonl');
          writeFileSync(path + '.tmp', text, { mode: 0o600 });
          renameSync(path + '.tmp', path);
          transcript = stats;
        } catch (error) { state.telemetryError = error.code ?? 'TRANSCRIPT_CHECKPOINT_FAILED'; }
        const turns = result.turns ?? result.out?.num_turns ?? null;
        const toolCalls = result.toolCalls ?? transcript?.toolCalls ?? null;
        state.telemetry = { seconds: result.seconds ?? null, turns, toolCalls, refusals: transcript?.refusals ?? null, transcript: transcript ?? null };
        try { put(join(dir, 'receipt.json'), { ...state.graded, ...state.telemetry }); }
        catch (error) { state.telemetryError = error.code ?? 'RECEIPT_CHECKPOINT_FAILED'; }
      }
      this.end('grade', 'ok'); save();
    },
    finish(result) {
      this.end(state.phase, result.cleanupError ?? result.reason ?? 'ok');
      state.result = result; save();
    },
  };
}
let active;
export function fromConfig(configFile) {
  if (!active) {
    const config = JSON.parse(readFileSync(configFile, 'utf8'));
    active = config.slotDir ? lifecycle(config.slotDir, config) : null;
  }
  return active;
}
async function sampleNativeCover(context, session, readCover) {
  const targets = new Map();
  for (const fixture of context.fixtureDiagnostics ?? []) {
    const { pid } = fixture;
    const windowId = fixture.fixtureWindow?.windowNumber ?? fixture.createdWindowNumber;
    if (Number.isSafeInteger(pid) && pid > 0 && Number.isSafeInteger(windowId) && windowId > 0)
      targets.set(`${pid}:${windowId}`, { pid, windowId });
  }
  const reads = await Promise.all([...targets.values()].map(async ({ pid, windowId }) => {
    try { return await readCover(pid, { windowId, privateTitles: true }); } catch { return null; }
  }));
  session.sampleCover({ covering: reads.flatMap(reading => reading?.covering ?? []) });
}
export function wrapNative(task, ctx, options, session, { readCover = windowCover } = {}) {
  if (!session) return { task, options };
  session.start('setup');
  ctx.fixtureOwnerAwayFile = session.ownerAwayFile;
  ctx.refuseLeftoverFixtures = Boolean(session.ownerAwayFile) && !options.dryRun;
  const onDiagnostics = ctx.onFixtureDiagnostics;
  ctx.onFixtureDiagnostics = (...args) => { session.launched(ctx.fixtureDiagnostics); return onDiagnostics?.(...args); };
  const wrapped = { ...task,
    async setup(context) {
      try {
        const value = await task.setup?.(context);
        session.launched(context.fixtureDiagnostics);
        if (!options.setupOnly) await sampleNativeCover(context, session, readCover);
        session.end('setup');
        return value;
      }
      catch (error) { session.end('setup', error.message); throw error; }
    },
    async check(context) { session.start('grade'); return task.check(context); },
    async cleanup(context) { session.start('cleanup'); session.launched(context.fixtureDiagnostics); return task.cleanup?.(context); },
  };
  return { task: wrapped, options: { ...options, drive: async (...args) => {
    session.start('agent');
    try { return await options.drive(...args); } finally { session.end('agent'); session.start('grade'); }
  } } };
}
export async function quarantine(launches, { inspect, terminate, sleep: wait = sleep } = {}) {
  const processes = [];
  for (const item of launches.filter(item => item.launched === true && item.running === false)) {
    if (!Number.isInteger(item.pid) || item.pid <= 0 || !(item.processStartedAtMs > 0) || !item.bundle) {
      processes.push({ ...item, exited: false, reason: 'launch identity missing' }); continue;
    }
    const same = value => value.bundle === item.bundle && Math.abs(value.processStartedAtMs - item.processStartedAtMs) < 1;
    let current, wordForceQuitNoticeClosed, wordForceQuitNoticeSkip;
    try {
      current = await inspect(item);
      if (current.alive && same(current)) {
        await terminate(item, false); await wait(5000);
        current = await inspect(item);
        if (current.alive && same(current)) {
          const forced = await terminate(item, true);
          wordForceQuitNoticeClosed = forced?.wordForceQuitNoticeClosed === true;
          wordForceQuitNoticeSkip = forced?.wordForceQuitNoticeSkip;
          await wait(1000); current = await inspect(item);
        }
      }
      processes.push({ ...item, exited: current.alive === false, ...(current.alive ? { reason: same(current) ? 'still running' : 'identity changed' } : {}),
        ...(wordForceQuitNoticeClosed ? { wordForceQuitNoticeClosed } : {}),
        ...(wordForceQuitNoticeSkip ? { wordForceQuitNoticeSkip } : {}) });
    } catch (error) { processes.push({ ...item, exited: false, reason: error.message }); }
  }
  return { exited: processes.every(item => item.exited), processes };
}
export function slotFacts(record, phase, receipt, completeTrace, { cloud = false } = {}) {
  const raw = phase.result ?? {}, graded = receipt && typeof receipt.passed === 'boolean' ? receipt : phase.graded;
  // Use the stop fields saved at grading for a failure. Cleanup evidence stays in the phase receipt.
  const gradeState = phase.graded?.passed === false ? phase.graded : raw;
  const setup = phase.phases?.find(item => item.name === 'setup');
  return { ...(phase.samples ?? {}),
    setupFailed: setup?.endedAt && setup.result !== 'ok' ? setup.result : undefined,
    interrupted: record.cancelled && sweepStop(record.cancelled) ? record.cancelled : undefined,
    timeoutPhase: record.timeoutPhase,
    cleanupSkip: raw.fixtureCleanupSkip === 'Word dialog inspection deadline' ? raw.fixtureCleanupSkip : undefined,
    appDialog: gradeState.appDialog || graded?.appDialog, observerError: cloud && !receipt
      ? 'CLOUD_RECEIPT_UNVERIFIED' : gradeState.observerError || graded?.observerError,
    exitDisagreements: gradeState.exitDisagreements || graded?.exitDisagreements,
    approvalStop: gradeState.approvalStop || gradeState.permissionRefusal || gradeState.permissionPrompt ||
      graded?.approvalStop || graded?.permissionPrompt || graded?.permissionRefusal,
    ...(graded ? { graded: { ...graded, completeTrace: completeTrace && graded.groupClean !== false && gradeState.groupClean !== false } } : {}) };
}
// The apps the plan's fixtures launch. Finder always runs, and the browsers check their own launches.
const NATIVE_APPS = { 'com.apple.TextEdit': 'TextEdit', 'com.microsoft.Word': 'Word', 'com.microsoft.Excel': 'Excel' };
export function nativeApps(rows) {
  return [...new Set(rows.map(appFor))].filter(bundle => NATIVE_APPS[bundle]).map(bundle => ({ bundle, name: NATIVE_APPS[bundle] }));
}
export function browserStopFields(row = {}, ...causes) {
  const run = row.run ?? {};
  const stopped = code => causes.includes(code) || row.safetyStop === code || run.safetyStop === code;
  const fields = {
    approvalStop: row.approvalStop || run.approvalStop || stopped('PERMISSION_PROMPT'),
    permissionPrompt: row.permissionPrompt || run.permissionPrompt,
    permissionRefusal: row.permissionRefusal || run.permissionRefusal,
    observerError: row.observerError || run.observerError || stopped('OBSERVER_STOP'),
    appDialog: row.appDialog || run.appDialog || stopped('APP_DIALOG'),
    exitDisagreements: row.exitDisagreements?.length ? row.exitDisagreements : run.exitDisagreements,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}
export function saveSlot(dir, row, facts, extra = {}) {
  const saved = row.postRun ?? facts.graded?.postRun;
  const personStops = row.scoreboardMetrics?.personStops || row.refusals?.PERSON_TOOK_OVER || row.transcript?.refusals?.PERSON_TOOK_OVER;
  const postRun = saved || personStops ? auditVerdict(saved, facts.graded?.passed, personStops) : undefined;
  const { voidReason } = postRun ?? {};
  const verdict = voidReason ? { class: 'indeterminate', rule: 6, reason: voidReason } : classify(facts);
  const result = { ...row, ...extra, facts, verdict, class: verdict.class,
    ...(postRun && { postRun }), ...(voidReason && { voidReason }),
    ...cardTime(join(dir, 'observations', 'tasks', row.task ?? ''), row.seconds, row.timedRange ?? facts.graded?.timedRange),
    loadMark: taskLoad(dir, row.task, extra.maxLoad ?? SLOT_MAX_LOAD),
    ...(verdict.reason ? { reason: verdict.reason } : {}),
    ...(verdict.class === 'pass' || verdict.class === 'glide-fail' ? { passed: verdict.class === 'pass' } : { skipped: true }) };
  if (voidReason) delete result.passed;
  put(join(dir, 'slot.json'), result); return result;
}
export function finishPhases(dir, reason = 'child-exit') {
  const state = readPhases(dir);
  for (const phase of state.phases) if (!phase.endedAt) Object.assign(phase, { endedAt: new Date().toISOString(), result: reason });
  put(join(dir, 'phases.json'), state); return state;
}

export function cleanupOfficeReporters({ notBefore, ownerAwayFile }) {
  return JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript',
    fileURLToPath(new URL('../../real-fixture.js', import.meta.url)),
    JSON.stringify({ mode: 'office-reporters', notBefore, ownerAwayFile, stopOnLiveHold: true })],
  { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' }));
}
