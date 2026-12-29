// Owns one benchmark child, its monitor, and its per-slot evidence. Never imports run.mjs.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { proofPreflight, ownLeftWindows } from '../../../scripts/glc1-runtime-proof.mjs';
import { runtimeChildReceipt, traceTiming } from '../../timing.mjs';
import { transform, browserWrapper } from './instrument.mjs';
import { measureTranscript, transcriptStats } from './scoreboard.mjs';
import { acquireLiveLock } from '../../live-lock.mjs';
import { CLOUD_LIMITS, cloudChild, cloudCLI, cloudMeter, redactCloud, unusedCloudCall } from '../../cloud-slot.mjs';
import { checkMDN, cloudSlotPermission } from '../../cloud-setup.mjs';
import { assertCloudRow, EDITOR_TASKS, ENGINE_GROUPS, PLAIN_GROUPS } from './plan.mjs';
import { regradeRow } from '../../fowl/race-score.mjs';
import { endGrade } from '../../world/end-grade.mjs';
import { FORWARDED_FLAGS, accepts } from '../../fowl/forwarded-flags.mjs';
import { monitor, missingTaskBoundaries } from '../v150/observe.mjs';
import { CAPS, SLOT_MAX_LOAD, phaseBudget, lifecycle, readPhases, finishPhases, slotFacts, browserStopFields, saveSlot, sweepStop, quarantine, cleanupOfficeReporters, nativeApps } from './slot.mjs';
import { settleLiveLock, settleLeases } from './locks.mjs';
import { observePermission } from '../../real-permission.mjs';
import { WAIT_PERSON_FAULT_IDS } from '../../../plugins/sleight/lib/mac-driver/wait-person-fault-ids.mjs';

export { transcriptStats };

export const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
export const sha = value => createHash('sha256').update(value).digest('hex');
export const git = (root, ...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], {
  encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
export function readEngine() {
  const read = key => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', '/Applications/ChatGPT.app/Contents/Info.plist'], {
    encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  }).trim();
  const version = read('CFBundleShortVersionString'), build = read('CFBundleVersion');
  if (!version || !build) throw Error('CHATGPT_ENGINE_IDENTITY_UNAVAILABLE');
  return { version, build };
}
// The fast baseline runs Glide too. Older callers specify only side G.
const usesGlide = row => row.runtime === 'own' || row.side === 'G';
export function childEnv(row, config, host = process.env, options = {}) {
  if (options.cloud) {
    assertCloudRow(row);
    return cloudChild(host, config);
  }
  const env = Object.fromEntries(Object.entries(host).filter(([key]) => !/^(CLAUDE|ANTHROPIC|SLEIGHT_)/.test(key)));
  Object.assign(env, { CLAUDE_CONFIG_DIR: config, DISABLE_AUTOUPDATER: '1', SLEIGHT_NO_HUB: '1',
    SLEIGHT_REMOTE_APPROVALS: '0', SLEIGHT_HAND: '0', SLEIGHT_BENCH_HAND: '0' });
  delete env.AS3_WINDOW_PROMPT;
  // The 1.6.0 bank left both AS-3 flags unset on every side.
  if (row.runtimeEnv !== null) env.SLEIGHT_RUNTIME = row.runtimeEnv;
  if (usesGlide(row) && /^form-settings(?:-helium)?$/.test(row.task) &&
      ['ax-selected', 'command-flag'].includes(host.SLEIGHT_SETTINGS_SELECT_ROUTE)) {
    env.SLEIGHT_SETTINGS_SELECT_ROUTE = host.SLEIGHT_SETTINGS_SELECT_ROUTE;
  }
  if (usesGlide(row) && row.verifyAfter === true) env.SLEIGHT_GLIDE_VERIFY_AFTER = '1';
  // The Glide switches the caller set (bench/fowl/forwarded-flags.txt, scope glide) reach the Glide side, native and
  // browser, and its receipt's flags; rounds.sh and the real gate pass them on from the same list (gfw1).
  if (usesGlide(row)) for (const flag of GLIDE_FROM_CALLER) if (accepts(flag, host[flag.name])) env[flag.name] = host[flag.name];
  return env;
}
const GLIDE_FROM_CALLER = FORWARDED_FLAGS.filter(flag => flag.scope === 'glide');
export const childFlags = env => Object.fromEntries(['SLEIGHT_RUNTIME', 'SLEIGHT_BROWSER_CORE', 'AS3_WINDOW_PROMPT',
  ...env.SLEIGHT_SETTINGS_SELECT_ROUTE ? ['SLEIGHT_SETTINGS_SELECT_ROUTE'] : [],
  ...env.SLEIGHT_GLIDE_VERIFY_AFTER ? ['SLEIGHT_GLIDE_VERIFY_AFTER'] : [],
  ...GLIDE_FROM_CALLER.map(flag => flag.name).filter(key => env[key] !== undefined)]
  .map(key => [key, env[key] ?? null]));
export function invocation(row, root, dir, options = {}) {
  if (options.cloud) {
    assertCloudRow(row);
    const call = invocation(row, root, dir);
    const cli = cloudCLI(options.claudeBin, options.claudeVersion);
    call.args.splice(call.args.indexOf('--auth') + 1, 1, 'api-env', '--cloud',
      '--claude-bin', cli.claudeBin, '--claude-version', cli.claudeVersion);
    return { ...call, cloud: true };
  }
  const native = ['native-haiku', 'cc-haiku'].includes(row.kind);
  if (native) return { command: process.execPath, args: ['bench/run.mjs', '--suite', 'world', '--arm', 'sleight',
    '--tasks', row.task, '--runs', '1', '--model', 'claude-haiku-5-5', '--effort', 'high', '--auth', 'login',
    '--real-profile', 'fresh', '--clean-arms', '--owner-away', '--no-hub'], native };
  const browser = row.kind.startsWith('chrome') ? 'chrome' : row.kind.replace(/^(?:as3|plain)-/, '').replace('-haiku', '');
  return { command: '/bin/sh', args: ['bench/fowl/rounds.sh', '--world', '--real-browser', browser,
    '--surface', row.kind.startsWith('chrome') ? 'sleight-turbo' : 'sleight', '--model',
    row.kind === 'chrome-opus' ? 'claude-opus-5-5' : 'claude-haiku-5-5', '--effort', 'high', '--auth', 'login',
    '--only', row.task, '--out', join(dir, 'browser'), '--no-hub', '--tasks', join(root, 'bench/world/tasks',
      row.kind.startsWith('as3-') ? 'browser-open-heldout.json' : EDITOR_TASKS.includes(row.task) ? 'site-editor.json' : 'fowlbrowser.json')], native };
}

// GLF5B stop rules, applied to either native or browser result rows before advancing.
export function stopCause(record, rows, result = {}) {
  const safety = [record, result, ...rows, ...rows.map(row => row.run ?? {})];
  if (record.signal || safety.some(r => r.cancelled)) return 'CANCELLED';
  if (safety.some(r => r.permissionPrompt || r.permissionRefusal || r.approvalStop)) return 'PERMISSION_PROMPT';
  if (safety.some(r => r.observerError)) return 'OBSERVER_STOP';
  if (safety.some(r => r.appDialog)) return 'APP_DIALOG';
  if (safety.some(r => r.cleanupError || r.cleanupUnconfirmed || r.liveLockKept || r.fixtureLockUnconfirmed) ||
      result.passCleanupErrors?.length || result.cleanupDeferred || ownLeftWindows(result, rows).length || result.heldAttempts?.length)
    return 'CLEANUP_ERROR';
  if (safety.some(r => r.groupClean === false)) return 'GROUP_UNCLEAN';
  if (safety.some(r => r.safetyStop)) return 'SAFETY_STOP';
  if (![0, 1].includes(record.code)) return 'CHILD_EXIT_UNEXPECTED';
  if (rows.length !== 1 || rows.some(r => r.skipped || r.outcome && !r.task?.name)) return 'TASK_RESULT_UNVERIFIED';
  if (rows[0].groupClean !== true && rows[0].run?.groupClean !== true) return 'GROUP_CLEANUP_UNVERIFIED';
}
const waitPersonPollFields = ['outcome', 'faultCode', 'reason', 'inputSource', 'touchEpochAvailable', 'strictMode', 'elapsedMs'];
const waitPersonPollOutcomes = ['quiet', 'personPositive', 'unknown', 'rejected'];
const waitPersonFaultIds = new Set(Object.values(WAIT_PERSON_FAULT_IDS));
const lastLegacyWaitPersonFaultIndex = 46;

function readInputDiagnostics(dir) {
  const result = { inputs: 0, families: {} }, traceSites = [];
  let waitPersonPolls;
  let names;
  try { names = readdirSync(dir); } catch { return { verifyAfterTrace: result, traceSites }; }
  for (const name of names.filter(file => /^trace-\d+\.jsonl$/.test(file))) {
    for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      const row = event?.msg;
      if (event?.direction === 'wait-person-poll' && row && Object.keys(row).length === waitPersonPollFields.length &&
          waitPersonPollFields.every(key => Number.isSafeInteger(row[key]) && row[key] >= 0) &&
          row.outcome < waitPersonPollOutcomes.length && row.reason <= 2 && row.inputSource <= 3 &&
          row.touchEpochAvailable <= 1 && row.strictMode <= 1 &&
          (row.faultCode === 0 || row.outcome === 3 &&
            (row.faultCode <= lastLegacyWaitPersonFaultIndex || waitPersonFaultIds.has(row.faultCode)))) {
        waitPersonPolls ??= { quiet: 0, personPositive: 0, unknown: 0, rejected: 0, rejectedByFaultCode: {} };
        const outcome = waitPersonPollOutcomes[row.outcome];
        waitPersonPolls[outcome]++;
        if (outcome === 'rejected') {
          // A positional record proves a rejection, but cannot identify a stable fault.
          const faultCode = waitPersonFaultIds.has(row.faultCode) ? row.faultCode : 0;
          const counts = waitPersonPolls.rejectedByFaultCode;
          counts[faultCode] = (counts[faultCode] ?? 0) + 1;
        }
      }
      if (event?.direction !== 'native-input' || row?.version !== 1) continue;
      if (row.event === 'ax-refusal' && Number.isSafeInteger(row.site))
        traceSites.push({ time: Date.parse(event.t), site: row.site });
      if (row.event !== 'verify-after' || ![0, 1, 2, 3, 4, 5, 6, 7].includes(row.family) || ![0, 1, 2, 3].includes(row.verdict)) continue;
      const totals = result.families[row.family] ??= { inputs: 0, unverified: 0, wrongTarget: 0, unknown: 0 };
      result.inputs++; totals.inputs++;
      if (row.verdict !== 0) totals[[null, 'unverified', 'wrongTarget', 'unknown'][row.verdict]]++;
    }
  }
  return { verifyAfterTrace: result, traceSites, waitPersonPolls };
}
function transcriptMetrics(text, row, root, traceSites, expectsPaymentClick = false) {
  const registry = join(root, 'plugins/sleight/lib/mac-driver/refusal-sites.json');
  const sites = usesGlide(row) && existsSync(registry) ? JSON.parse(readFileSync(registry, 'utf8')).sites : {};
  return measureTranscript(text, { sites, traceSites, expectsPaymentClick });
}

function browserFailure(folder) {
  try {
    const { error } = JSON.parse(readFileSync(join(folder, 'failure.json'), 'utf8'));
    if (typeof error === 'string') return /^(PERMISSION_PROMPT|APP_DIALOG|OBSERVER_STOP)(?:$|:)/.exec(error)?.[1];
  } catch {} // The file is optional. Only the fixed stop codes supply facts.
}
export function resultReceipt(row, dir, call, record, root, preparation, { slotMode = false, untimed = false } = {}) {
  const log = readFileSync(join(dir, 'command.log'), 'utf8');
  let result, raw, resultFile, browserStops;
  if (call.native) {
    resultFile = [...log.matchAll(/^results: (.+\.json)$/gm)].at(-1)?.[1];
    if (!resultFile || dirname(resolve(resultFile)) !== join(root, 'bench/results')) throw Error('NATIVE_RESULT_NOT_ATTRIBUTABLE');
    result = JSON.parse(readFileSync(resultFile, 'utf8'));
    copyFileSync(resultFile, join(dir, 'result.json'));
    if (call.cloud ? result.auth !== 'api-env' : result.auth !== 'login') throw Error('ACCOUNT_LOGIN_UNVERIFIED');
    const cause = stopCause(record, result.results ?? [], result);
    if (cause && !slotMode) throw Error(cause);
    raw = result.results?.[0] ?? {};
    if (raw.task !== row.task || raw.arm !== 'sleight' || raw.run !== 1 || typeof raw.passed !== 'boolean') throw Error('TASK_RESULT_UNVERIFIED');
  } else {
    const folder = join(dir, 'browser');
    if (!slotMode && ['failure.json', 'harness-failure.json'].some(file => existsSync(join(folder, file)))) throw Error('BROWSER_SAFETY_OR_HARNESS_STOP');
    if (!slotMode && !existsSync(join(folder, 'report.md'))) throw Error('BROWSER_REPORT_MISSING');
    const cleanup = slotMode && !existsSync(join(folder, 'cleanup.json')) ? {} : JSON.parse(readFileSync(join(folder, 'cleanup.json'), 'utf8'));
    if ((!slotMode || call.cloud) && (cleanup.browserClosed !== true || cleanup.profileDeleted !== true && cleanup.harnessDeleted !== true)) throw Error('CLEANUP_ERROR');
    result = JSON.parse(readFileSync(join(folder, 'results.json'), 'utf8'));
    const cause = stopCause(record, result);
    if (cause && !slotMode) throw Error(cause);
    raw = result[0]; resultFile = join(folder, 'results.json');
    if (raw.task?.name !== row.task || typeof raw.outcome?.ok !== 'boolean') throw Error('TASK_RESULT_UNVERIFIED');
    if (slotMode) browserStops = {
      groupClean: raw.groupClean ?? raw.run?.groupClean,
      ...browserStopFields(raw, cause, browserFailure(folder)),
    };
  }
  if (!slotMode && /^(?:STOP\b|Pass cleanup failed:|Cleanup unproved|Live lock:)/m.test(log)) throw Error('RUNNER_STOPPED');
  if (slotMode) for (const item of [raw, raw.run ?? {}]) {
    for (const cause of [item.safetyStop, item.cancelled, item.reason])
      if (typeof cause === 'string' && sweepStop(cause)) throw Error(cause);
  }
  const events = join(dir, 'browser', row.task, 'events.jsonl');
  const stderr = join(dir, 'browser', row.task, 'stderr.txt');
  const graded = call.native ? null : regradeRow(raw, {
    eventsText: existsSync(events) ? readFileSync(events, 'utf8') : '',
    stderr: existsSync(stderr) ? readFileSync(stderr, 'utf8') : '',
  });
  const cleanupChangedGrade = raw.cleanupError || raw.cleanupUnconfirmed || raw.liveLockKept || raw.fixtureCleanupSkip;
  let passed = call.native ? slotMode && cleanupChangedGrade && typeof raw.taskPassed === 'boolean' && !/^used /.test(raw.reason ?? '')
    ? raw.taskPassed : raw.passed : graded.passed;
  const end = call.native && passed ? endGrade(row.task, raw.endEvidence) : true;
  if (end !== true) passed = false;
  const trace = join(dir, 'observations/tasks', row.task);
  const serving = runtimeChildReceipt({}, trace, { runtime: 'own', preparation });
  const glideServed = serving.runtimeReceiptStatus?.status === 'verified';
  if (row.runtime === 'own' && serving.runtimeReceiptStatus?.traceMalformed) throw Error('GLIDE_RECEIPT_TRACE_MALFORMED');
  if (row.runtime === 'own' && (serving.runtimeReceiptStatus?.status === 'mismatch' ||
      serving.glideBuildCheck?.status === 'mismatch' || serving.runtimeReceiptStatus?.observations > 0 && !glideServed))
    throw Error('GLIDE_SERVING_BUILD_MISMATCH');
  const noReceipt = row.runtime === 'own' && [...ENGINE_GROUPS, ...PLAIN_GROUPS].includes(row.kind) && !glideServed;
  if (noReceipt) passed = false;
  if (row.runtime === 'engine' && serving.runtimeReceiptStatus?.observations > 0) throw Error('UNEXPECTED_GLIDE_SERVING_RUNTIME');
  // The native child exits 1 on cleanup failure even when its task check passed.
  if (record.code === 1 && passed && !(call.native && slotMode && cleanupChangedGrade && raw.taskPassed === true))
    throw Error('TASK_RESULT_UNVERIFIED');
  // Preserve the release harness's timing boundary (race-score.loadRound uses wallMs).
  const seconds = call.native ? raw.seconds : Number.isFinite(raw.wallMs) ? raw.wallMs / 1000 : null;
  const timingVerified = Number.isFinite(seconds) && seconds >= 0;
  if (!timingVerified) {
    if (!untimed) throw Error('TIMING_UNVERIFIED');
    // A native row also exists when setup fails. Require its pre-cleanup result.
    if (call.native && typeof raw.taskPassed !== 'boolean') throw Error('TASK_RESULT_UNVERIFIED');
  }
  let transcript;
  if (call.native && typeof result.stamp === 'string' && /^[0-9TZ:.-]+$/.test(result.stamp)) {
    const folder = join(process.env.BENCH_ARM_HOME || join(homedir(), 'Library/Caches/sleight-bench'), 'evidence', result.stamp);
    try {
      const prefix = `sleight-${row.task}-1`, names = readdirSync(folder).filter(name => name === prefix || /^\d+$/.test(name.slice((prefix + '-hold-').length)) && name.startsWith(prefix + '-hold-'));
      names.sort((a, b) => Number(/-hold-(\d+)$/.exec(a)?.[1] ?? 1) - Number(/-hold-(\d+)$/.exec(b)?.[1] ?? 1));
      if (names.length) transcript = join(folder, names.at(-1), 'transcript.jsonl');
    } catch {}
  } else if (!call.native) {
    const folder = join(dir, 'browser');
    transcript = readdirSync(folder).map(name => join(folder, name, 'events.jsonl')).find(existsSync);
  }
  let stats, scoreboardMetrics;
  const { traceSites, verifyAfterTrace, waitPersonPolls } = readInputDiagnostics(trace);
  const savedTranscript = join(dir, 'transcript.jsonl');
  if (!existsSync(savedTranscript) && transcript && existsSync(transcript)) copyFileSync(transcript, savedTranscript);
  if (existsSync(savedTranscript)) {
    const text = readFileSync(savedTranscript, 'utf8');
    if (text.trim()) {
      stats = transcriptStats(text, { verifyAfter: row.verifyAfter === true });
      scoreboardMetrics = transcriptMetrics(text, row, root, traceSites, Boolean(raw.task?.handoff));
    }
  }
  return { ...row, ...(call.cloud && cloudMeter(readFileSync(savedTranscript, 'utf8'))), passed, seconds: timingVerified ? seconds : null, agentSeconds: raw.agentSeconds ?? null,
    ...(call.native ? raw.timedRange && { timedRange: raw.timedRange }
      : { timedRange: { started: raw.run?.started, finished: raw.run?.finished } }),
    ...((graded?.postRun ?? raw.postRun) && { postRun: graded?.postRun ?? raw.postRun }),
    ...(call.native && raw.endEvidence && { endEvidence: raw.endEvidence }),
    ...(typeof graded?.legacyPassed === 'boolean' ? { legacyPassed: graded.legacyPassed && !noReceipt, missingFields: graded.missingFields } : {}),
    turns: raw.turns ?? raw.run?.turns ?? raw.run?.result?.num_turns ?? null,
    reason: noReceipt ? 'NO_GLIDE_RECEIPT' : end !== true ? end : graded?.problems.join('; ') || raw.reason || raw.outcome?.cell || null,
    ...(noReceipt ? { cause: 'NO_GLIDE_RECEIPT' } : {}),
    ...(usesGlide(row) ? { glideServed } : { noGlideLeak: true }),
    flags: record.flags ?? childFlags(childEnv(row, 'receipt')),
    ...(serving.runtimeReceipt ? { runtimeReceipt: serving.runtimeReceipt } : {}), ...browserStops, resultFile,
    ...row.verifyAfter ? { verifyAfterTrace } : {},
    ...(usesGlide(row) && waitPersonPolls ? { waitPersonPolls } : {}),
    timing: raw.timing ?? traceTiming(trace), transcript: stats ?? null, scoreboardMetrics, toolCalls: raw.toolCalls ?? raw.run?.toolCalls ?? stats?.toolCalls ?? null,
    refusals: stats?.refusals ?? null,
    ...(cleanupChangedGrade && { cleanupWarning: raw.cleanupError ?? raw.fixtureCleanupSkip ?? 'fixture cleanup unconfirmed' }),
    toolErrors: raw.toolErrors ?? raw.run?.toolErrors ?? null,
    evidence: { attempt: join(dir, 'attempt.json'), log: join(dir, 'command.log'), trace } };
}

export async function preflight(away, { cloud = false, maxLoad = SLOT_MAX_LOAD, untimed = false, check = proofPreflight, loads = loadavg,
  quietWaitMs = 0, pause = sleep, signal, row, record = event => console.log(JSON.stringify(event)) } = {}) {
  if (check === proofPreflight) {
    const wait = (ms, value, options) => {
      if (!away || !existsSync(away)) throw Error('OWNER_AWAY_REQUIRED');
      if (existsSync('/tmp/sleight-hold')) throw Error('LIVE_HOLD');
      return sleep(ms, value, options);
    };
    if (!away || !existsSync(away)) throw Error('OWNER_AWAY_REQUIRED');
    if (existsSync('/tmp/sleight-hold')) throw Error('LIVE_HOLD');
    await settleLiveLock('/tmp/sleight-live.lock', record, { signal, wait });
    await settleLeases(join(homedir(), 'Library/Application Support/sleight/leases'), record, { signal, wait });
  }
  const engineSlot = row?.side === 'E' && row.runtimeEnv === 'engine' ? { side: row.side, runtimeEnv: row.runtimeEnv, away, record } : undefined;
  await check(away, { observe: cloud ? cloudSlotPermission : options => observePermission({ ...options, engineSlot, check: () => signal?.throwIfAborted() }) });
  if (untimed) return;
  let load = loads()[0];
  // A live trial waits for quiet instead of being lost to a load spike (canary 2026-11-21: 17 of 24 trials lost to
  // lane test batches already compiling when the lanes were paused). The wait is bounded and recorded.
  for (let waited = 0; Number.isFinite(load) && load >= maxLoad && waited < quietWaitMs; waited += 15000) {
    if (waited === 0) record({ event: 'load-wait', load, maxLoad, quietWaitMs });
    await pause(15000, undefined, { signal });
    load = loads()[0];
  }
  if (!Number.isFinite(load) || load >= maxLoad) throw Error(`LOAD_NOT_QUIET: ${load} (requires under ${maxLoad})`);
}
export async function execute(row, root, dir, away, { signal, enginePin, glidePreparation, harnessHash, harnessSourceDiffs = {}, untimed = false, sweepStartedAtMs, engine = readEngine, admit = preflight,
  observe = monitor, launch = spawn, boundaries = missingTaskBoundaries, receipt = resultReceipt,
  wallMs, caps = CAPS, graceMs = 10000, inspectApp = hostInspect, terminateApp = hostTerminate,
  wordRunning = hostWordRunning, appsRunning, cleanReporters = cleanupOfficeReporters, quarantineApps = quarantine, pollMs = 250,
  fixtureHoldPath, lock = acquireLiveLock, probeMDN = checkMDN, cloud = false, cloudKey, cloudConfig, sites, claudeBin, claudeVersion } = {}) {
  if (cloud) assertCloudRow(row);
  // Offline child fixtures own their markers. Real launches always watch the host hold.
  const holdPath = launch === spawn || admit === preflight ? '/tmp/sleight-hold' : fixtureHoldPath ?? '/tmp/sleight-hold';
  const maxLoad = cloud ? CLOUD_LIMITS.maxLoad : SLOT_MAX_LOAD;
  await admit(away, { untimed, quietWaitMs: untimed ? 0 : 600000, signal, row, ...(cloud && { cloud, ...CLOUD_LIMITS }) });
  if (cloud && row.task === 'mdn') {
    try { await probeMDN({ signal }); }
    catch (error) {
      signal?.throwIfAborted();
      if (error.message !== 'SETUP_MDN_UNAVAILABLE') throw error;
      mkdirSync(dir, { mode: 0o700 });
      return saveSlot(dir, row, { setupFailed: error.message }, { reason: error.message, cost_usd: 0 });
    }
  }
  signal?.throwIfAborted();
  const before = enginePin ? engine() : null;
  if (enginePin && JSON.stringify(before) !== JSON.stringify(enginePin)) throw Error('CHATGPT_ENGINE_CHANGED');
  mkdirSync(dir, { mode: 0o700 });
  const phases = lifecycle(dir); phases.start('setup');
  const call = invocation(row, root, dir, { cloud, claudeBin, claudeVersion }), observations = join(dir, 'observations'), configFile = join(dir, 'observe-config.json');
  mkdirSync(observations, { mode: 0o700 });
  const engineSlot = row.side === 'E' && row.runtimeEnv === 'engine' ? { side: row.side, runtimeEnv: row.runtimeEnv, away } : undefined;
  const harnessFiles = ['bench/run.mjs', 'bench/real-run.mjs', 'bench/live-lock.mjs', 'bench/fowl/real-gate.mjs', 'bench/fowl/real-gate-setup.mjs'];
  if (engineSlot) harnessFiles.push('bench/real-permission.mjs');
  const harnessHashes = Object.fromEntries(harnessFiles.map(file => {
    const source = readFileSync(join(root, file), 'utf8'); transform(file, source, configFile); return [file, sha(source)];
  }));
  const config = { root, folder: observations, trace: join(observations, 'tasks', row.task), tasks: [row.task],
    runtimeEnv: row.runtimeEnv, harnessHashes, slotDir: dir, ownerAwayFile: away, sweepStartedAtMs, engineSlot, verifyAfter: row.verifyAfter === true };
  // The legacy observer's trace field is boolean. Its trace directory is derived from folder/tasks.
  writeFileSync(configFile, JSON.stringify(config) + '\n', { mode: 0o600 });
  let cfg, release;
  let args;
  if (call.native) args = ['--import', fileURLToPath(new URL('./instrument.mjs', import.meta.url)), ...call.args];
  else {
    const wrapper = join(dir, 'rounds.sh');
    writeFileSync(wrapper, browserWrapper(readFileSync(join(root, call.args[0]), 'utf8'), root, configFile), { mode: 0o600 });
    args = [wrapper, ...call.args.slice(1)];
  }
  const fd = openSync(join(dir, 'command.log'), 'wx', 0o600), watch = observe(observations);
  const startedAt = new Date().toISOString(), loadStart = loadavg();
  let record, child, timer, wallTimer, escalation, cancelled, timeoutPhase, slotEvidence, gradedReceipt, receiptStop, sent = false;
  let failureRecordedAtStop = false;
  let cleanupProof = { exited: false, processes: [], reason: 'not inspected' };
  const stop = reason => {
    if (cancelled === undefined) {
      cancelled = reason;
      failureRecordedAtStop = sweepStop(reason) && readPhases(dir).graded?.passed === false;
    }
    if (child && !sent) {
      sent = true; child.kill('SIGINT');
      escalation = setTimeout(() => child.kill('SIGKILL'), graceMs);
    }
  };
  const abort = () => stop('CANCELLED');
  try {
    cfg = cloud && cloudConfig ? cloudConfig : mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'lane-claude-'));
    const env = childEnv(row, cfg, cloud ? { ...process.env, ANTHROPIC_API_KEY: cloudKey } : process.env, { cloud });
    env.SLEIGHT_RELEASE_CONFIG = configFile;
    if (cloud) {
      // The parent can release its own lock even after a child SIGKILL.
      release = await lock(undefined, { signal, wait: false });
      env.SLEIGHT_DELEGATED_LIVE_LOCK = release.delegation();
      if (!call.native) env.SLEIGHT_FOWL_DIR = sites;
    }
    // The queue starts with these apps closed, so one that runs now is left over from an earlier slot.
    const native = nativeApps([row])[0];
    appsRunning ??= launch === spawn && !cloud ? hostAppsRunning : () => [];
    if (native && (native.name === 'Word' ? await wordRunning() : (await appsRunning([native.bundle])).length)) {
      const reason = `DIRTY_FIXTURE_APP: ${native.name} is already running`;
      phases.end('setup', reason);
      return saveSlot(dir, row, { setupFailed: reason }, { phases: readPhases(dir), reason });
    }
    if (enginePin && JSON.stringify(before) !== JSON.stringify(enginePin)) throw Error('CHATGPT_ENGINE_CHANGED');
    record = await new Promise((accept, reject) => {
      child = launch('/usr/bin/nice', ['-n', '20', call.command, ...args], { cwd: root, env, stdio: ['ignore', fd, fd] });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      timer = setInterval(() => {
        if (!existsSync(away)) stop('OWNER_AWAY_REQUIRED');
        else if (existsSync(holdPath)) stop('LIVE_HOLD');
        else {
          const phase = readPhases(dir).phases.at(-1);
          if (phase && Date.now() - phase.startedMs >= phaseBudget(caps, phase, !call.native) && !cancelled) {
            timeoutPhase = phase.name; stop('PHASE_TIMEOUT');
          }
        }
      }, pollMs);
      // Bound even a VM child that loses the phase observer.
      const wall = wallMs ?? (cloud ? 1200000 : undefined);
      if (wall !== undefined) wallTimer = setTimeout(() => stop('TRIAL_WALL_TIMEOUT'), wall);
      child.once('error', reject);
      child.once('close', (code, signal) => accept({ code, signal }));
    });
    Object.assign(record, { startedAt, endedAt: new Date().toISOString(), loadStart, loadEnd: loadavg(), engineStart: before,
      flags: childFlags(env), untimed, timingResult: !untimed,
      engineEnd: enginePin ? engine() : null, ...(cancelled ? { cancelled } : {}), ...(timeoutPhase ? { timeoutPhase } : {}) });
    writeFileSync(join(dir, 'attempt.json'), JSON.stringify({ ...row, ...record, harnessHash, harnessSourceDiffs }, null, 2) + '\n', { mode: 0o600 });
    const interrupted = sweepStop(cancelled);
    if (enginePin && JSON.stringify(record.engineEnd) !== JSON.stringify(enginePin))
      throw Error(interrupted ? cancelled : 'CHATGPT_ENGINE_CHANGED');
    if (interrupted && !failureRecordedAtStop) throw Error(cancelled);
    const missing = boundaries(observations, [row.task]);
    let receiptError;
    try { gradedReceipt = receipt(row, dir, call, record, root, glidePreparation, { slotMode: true, untimed }); }
    catch (error) {
      if (sweepStop(error.message)) receiptStop = error;
      else receiptError = cloud ? redactCloud(error.message) : error.message;
    }
    const phase = finishPhases(dir, cancelled ?? 'child-exit');
    const noCall = cloud && !phase.graded && !gradedReceipt && !existsSync(join(dir, 'transcript.jsonl')) && unusedCloudCall(cfg);
    const facts = slotFacts(record, phase, gradedReceipt, missing.length === 0, { cloud: cloud && !noCall });
    if (noCall) facts.setupFailed ??= 'CLOUD_BEFORE_MODEL_CALL';
    if (!call.native && !gradedReceipt)
      Object.assign(facts, browserStopFields(undefined, browserFailure(join(dir, 'browser'))));
    if (!phase.graded && !gradedReceipt && phase.phase === 'setup') facts.setupFailed ??= receiptError ?? 'child exited during setup';
    slotEvidence = facts;
    if (interrupted) throw Error(cancelled);
    if (receiptStop) throw receiptStop;
    // The grade file was saved by the child before cleanup. Receipt failures remain beside it.
    const raw = phase.result ?? {};
    let cleanupError = raw.cleanupError ?? gradedReceipt?.cleanupError ??
      (raw.cleanupUnconfirmed || raw.liveLockKept || raw.fixtureLockUnconfirmed || raw.groupClean === false ? 'fixture cleanup unconfirmed' : undefined);
    const guard = () => {
      if (signal?.aborted) throw Error('CANCELLED');
      if (!existsSync(away)) throw Error('OWNER_AWAY_REQUIRED');
      if (existsSync(holdPath)) throw Error('LIVE_HOLD');
    };
    if (!facts.graded?.passed || cleanupError || timeoutPhase) {
      try {
        cleanupProof = await quarantineApps(phase.launched ?? [], {
          inspect: inspectApp, terminate: (item, force) => {
            guard();
            // The VM never falls back to the local NSRunningApplication quit path.
            if (cloud) throw Error('CLOUD_EXIT_UNCONFIRMED');
            // Only the child holds the Word document reference and can prove a safe close.
            if (item.bundle === 'com.microsoft.Word') throw Error('Word fixture cleanup unconfirmed');
            return terminateApp(item, force, away);
          },
        });
      } catch (error) {
        if (sweepStop(error.message)) throw error;
        cleanupProof = { exited: false, processes: [], reason: error.message };
        cleanupError ??= error.message;
      }
    } else cleanupProof = { exited: true, processes: [] };
    guard();
    let officeReporters, officeReporterWarning;
    if (sweepStartedAtMs > 0 && cleanupProof.exited && !facts.approvalStop && !facts.appDialog && !facts.observerError &&
        !raw.permissionPrompt && !raw.permissionRefusal && !raw.appDialog && !raw.observerError) {
      const office = (phase.launched ?? []).find(item => ['com.microsoft.Word', 'com.microsoft.Excel'].includes(item.bundle) &&
        item.launched === true && item.running === false && item.pid > 0 &&
        item.processStartedAtMs >= Math.max(sweepStartedAtMs, Date.parse(startedAt)));
      if (office) {
        try { officeReporters = await cleanReporters({ notBefore: office.processStartedAtMs, ownerAwayFile: away }); }
        catch (error) { officeReporterWarning = 'OFFICE_REPORTER_CLEANUP_UNCONFIRMED: ' + error.message; }
      }
    }
    guard();
    const gradeReason = facts.cleanupSkip ? phase.graded?.reason ?? facts.cleanupSkip : gradedReceipt?.reason ?? phase.graded?.reason;
    const reason = timeoutPhase ? `${timeoutPhase} timeout` : facts.setupFailed ?? gradeReason ?? receiptError;
    // The checkpoint belongs to this slot even if a cleanup exception prevented the final child report.
    const telemetry = { ...phase.telemetry, ...gradedReceipt };
    if (!gradedReceipt && typeof phase.graded?.legacyPassed === 'boolean') {
      telemetry.legacyPassed = phase.graded.legacyPassed;
      telemetry.missingFields = phase.graded.missingFields;
    }
    for (const key of ['seconds', 'turns', 'toolCalls', 'refusals', 'transcript']) {
      telemetry[key] = gradedReceipt?.[key] ?? phase.telemetry?.[key] ?? null;
    }
    if (!gradedReceipt && phase.telemetry?.transcript) {
      const trace = join(dir, 'observations/tasks', row.task);
      telemetry.scoreboardMetrics = transcriptMetrics(readFileSync(join(dir, 'transcript.jsonl'), 'utf8'),
        row, root, readInputDiagnostics(trace).traceSites);
    }
    telemetry.telemetryIncomplete = !telemetry.transcript || !Number.isFinite(telemetry.seconds) || !Number.isFinite(telemetry.turns);
    const cleanupWarning = officeReporterWarning ?? cleanupError ?? gradedReceipt?.cleanupWarning ??
      (timeoutPhase === 'cleanup' ? 'cleanup timeout' : facts.cleanupSkip);
    if (cloud && (cleanupWarning || !cleanupProof.exited)) facts.observerError ??= 'CLOUD_EXIT_UNCONFIRMED';
    return saveSlot(dir, { ...row, ...telemetry }, facts, { maxLoad, loadStart, loadEnd: record.loadEnd,
      ...(noCall && { cost_usd: 0, cloudCall: 'unused' }),
      ...(record.code !== 0 && { childFailed: true, childExit: record.code, childSignal: record.signal }),
      engineStart: before, engineEnd: record.engineEnd, harnessHash, harnessSourceDiffs, flags: record.flags, untimed,
      timingResult: !untimed, phases: phase, cleanupError, cleanupWarning, receiptError, quarantine: cleanupProof, reason,
      ...(officeReporters && { officeReporters }), ...(officeReporterWarning && { officeReporterWarning }) });
  } catch (error) {
    if (cloud) error.message = redactCloud(error.message);
    const phase = readPhases(dir);
    const interruption = sweepStop(error.message) ? error.message : undefined;
    const facts = slotEvidence ?? slotFacts(record ?? {}, phase, undefined, false, { cloud });
    const completedFailure = interruption && phase.graded?.passed === false && facts.graded?.passed === false &&
      facts.graded.completeTrace && (sweepStop(cancelled) ? failureRecordedAtStop : !receiptStop);
    if (completedFailure) {
      facts.interruptedAfterGrade = interruption;
      delete facts.interrupted;
      saveSlot(dir, { ...row, ...gradedReceipt }, facts, {
        reason: facts.graded.reason ?? phase.graded.reason ?? error.message, phases: phase, quarantine: cleanupProof,
        maxLoad, loadStart, loadEnd: record.loadEnd, engineStart: before, engineEnd: record.engineEnd,
      });
    } else {
      if (interruption) facts.interrupted = interruption;
      saveSlot(dir, row, facts, { maxLoad, reason: error.message, phases: phase });
    }
    throw error;
  } finally {
    clearInterval(timer); clearTimeout(wallTimer); clearTimeout(escalation);
    signal?.removeEventListener('abort', abort);
    try { watch.close(cancelled ?? 'closed'); closeSync(fd); }
    finally {
      try { if (cfg && cfg !== cloudConfig) rmSync(cfg, { recursive: true, force: true }); }
      finally { await release?.(); }
    }
  }
}

function hostRequest(request) {
  return JSON.parse(execFileSync('/usr/bin/swift', [join(ROOT, 'bench/live-jobs/host.swift'), '--request'], {
    input: JSON.stringify(request), encoding: 'utf8', timeout: request.operation === 'force' ? 25000 : 15000, killSignal: 'SIGKILL',
  }));
}
export const hostInspect = item => hostRequest({ ...item, operation: 'inspect' });
export const hostTerminate = (item, force, ownerAwayFile) => hostRequest({ ...item, operation: force ? 'force' : 'terminate', ownerAwayFile });
export const hostAppsRunning = bundles => hostRequest({ operation: 'running', bundles }).running;
const hostWordRunning = () => hostRequest({ operation: 'word-running' }).running;
