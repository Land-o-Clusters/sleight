import { execFile, execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { benchmarkApprovalStorage } from '../../arm-approvals.mjs';
import { freshFirefoxPrefs, ownsProfile, processArguments } from '../../fowl/firefox-browser.mjs';
import { startGateSites } from '../../fowl/real-gate.mjs';
import { acquireLiveLock } from '../../live-lock.mjs';
import { windowFromText } from '../../../plugins/sleight/lib/document-scope.mjs';
import { bindMacInputRegistrar } from '../../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { prepareMacDriver } from '../../../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CODES, MAC_DRIVER_READ_NOTICES } from '../../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { findRows, loading, parseTree, webArea } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';
import { prepareOwnRuntimeHost, runOwnRuntime } from '../../../plugins/sleight/lib/runtime-select.mjs';
import { darwinEnvironment } from '../../../plugins/sleight/lib/platform/paths.mjs';
import { cartPlan, completionSample, describeRun, focusSample, handoffDiagnosticPlan, landingSample, laterChange, MAX_LOAD, MAX_MS, measure,
  oneScreen, openPhases, ownsWindow, pages, phaseMedians, phasePages, phaseScreen, plan, readSample, refusalCounts, revealSample,
  runPhaseOpens, safariPhasePlan,
  settleExits, settleSample, surveyReadPlan, walkSample } from './driver-probe.mjs';
import { startHandoffWitness } from './handoff-witness.mjs';
import { replayCart } from './handoff-cart.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const liveLock = '/private/tmp/sleight-live.lock';
const apps = { firefox: 'org.mozilla.firefox', safari: 'com.apple.Safari', textedit: 'com.apple.TextEdit' };
const json = JSON.stringify;
const mdnLanding = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/418';
const handoffLanding = pages.handoff + 'product/fjord';
const pageMatches = (actual, expected) => actual === expected || expected === pages.mdn && actual === mdnLanding;
const windowBinding = ({ windowId, processStart }) => ({ windowId, processStart });
const text = result => (result?.content ?? []).filter(item => item.type === 'text').map(item => item.text);
const joined = result => text(result).join('\n');
const resultWindow = result => result?._meta?.['codex/toolSurface']?.window;
const proofLine = 'gprobe1-result ';
const closeNotice = /^(?:sleight: window closed\.|pressKey (?:super|cmd)\+w -> window closed)$/im;

function requireThat(condition, code) {
  if (!condition) throw Object.assign(Error(code), { code });
}

function inventory(result) {
  requireThat(Array.isArray(result?.apps) && Array.isArray(result.windows) &&
    Array.isArray(result.errors) && result.errors.length === 0, 'INVENTORY_UNAVAILABLE');
  return result;
}

export const debugging = () => process.env.SLEIGHT_PROBE_DEBUG === '1';
// The probe stands in for Claude Code with the sleight mod (the bank's host), so its turn frame carries the mod's
// attribution; any other client name or tool-use id leaves the relay with no person prompt.
export const PROBE_CLIENT = 'claude-code';
export const PROBE_MOD_META = Object.freeze({ 'claudecode/toolUseId': 'toolu_plugin_' + '0123456789abcdef'.repeat(2) });
export const probePrompt = () => 'Probe Glide on these pages: ' + Object.values(pages).join(' , ') + ' .';

export function faultCode(result) {
  // Never persist AX contents, window titles, error messages or field values. SLEIGHT_PROBE_DEBUG=1 prints the
  // refused reply to stderr (the Terminal log only, never the report) so a refusal on the probe's own fixtures can be
  // diagnosed.
  if (process.env.SLEIGHT_PROBE_DEBUG === '1') console.error('probe refusal (tail): ' + joined(result).slice(-1500));
  const codes = joined(result).match(/\b[A-Z][A-Z_]{3,49}\b/g) ?? [];
  return codes.find(code => Object.hasOwn(DRIVER_CODES, code)) ?? 'GLIDE_REFUSED';
}

// Only an error reply names a fault. faultCode's debug print must not run for a reply that succeeded (it printed the
// whole getApp tree on every call, 2026-12-08).
export function checked(result) {
  if (result?.isError) requireThat(false, faultCode(result));
}

// The start-window proof, one named clause each, so a refusal says which one failed (names only, never AX content).
// The driver's processStart is the kernel start time as "<seconds>.<microseconds>", unpadded.
const startedMs = processStart => {
  const [seconds, micros] = String(processStart ?? '').split('.').map(Number);
  return seconds * 1000 + micros / 1000;
};
export function launchedByRequest(launch, app) {
  const started = launch?.answer?.app;
  return started?.id === app && startedMs(started.processStart) >= launch.requestedAt;
}

// Firefox starts as the canary bank starts it (bench/fowl/firefox-browser.mjs): a fresh profile in this run's fixture
// directory with the bank's prefs (no default-browser prompt, welcome page or session restore), through LaunchServices
// with the exact -profile argv. The owner's Firefox profile is never opened. Launched 2026-12-08 03:55Z through Glide,
// the owner's profile showed Firefox's "Set as primary browser" prompt over the start page and every open stalled.
export const FIREFOX_EXECUTABLE = '/Applications/Firefox.app/Contents/MacOS/firefox';
export function freshFirefoxLaunch(profileRoot) {
  requireThat(typeof profileRoot === 'string' && profileRoot.startsWith('/') && !/\s/.test(profileRoot), 'FIREFOX_PROFILE_PATH_UNSAFE');
  // Probe only: a URL handed to this Firefox by LaunchServices loads in the current tab (the setup fallback below).
  return { userJs: Object.entries({ ...freshFirefoxPrefs, 'browser.link.open_newwindow.override.external': 1 })
    .map(([key, value]) => `user_pref(${json(key)}, ${json(value)});`).join('\n') + '\n',
  args: ['-n', '-g', '-a', '/Applications/Firefox.app', '--env', 'MOZ_CRASHREPORTER_DISABLE=1', '--args',
    '-profile', profileRoot, '-no-remote', '-new-instance', 'about:blank'] };
}
// The one process with this run's exact -profile argv, started no earlier than the request's second (ps lstart has
// one-second resolution); its kernel start time must fall in that same second.
export function freshFirefoxProcess(rows, profileRoot, requestedAt) {
  const plan = { executable: FIREFOX_EXECUTABLE, profileRoot }, notBefore = Math.floor(requestedAt / 1000) * 1000;
  const ours = rows.filter(row => ownsProfile(plan, row) && row.startedMs >= notBefore);
  return ours.length === 1 ? ours[0] : ours.length ? null : undefined;
}

// Setup navigation when Glide's open does not land a fixture (Firefox, 2026-12-08: the address field lost focus to its
// autocomplete list after typing, 2 of 2 KEY_FOCUS_UNAVAILABLE, and the left text refused every later open with
// STALE_READ). The open samples keep those refusals; this only lands the read, click and reveal fixtures. The URL goes
// to the probe's own Firefox by LaunchServices, and only while it is the one Firefox process.
export const firefoxMainProcesses = rows => rows.filter(row => row.args === FIREFOX_EXECUTABLE || row.args.startsWith(FIREFOX_EXECUTABLE + ' '));
// Safari may put a LaunchServices URL in a new tab of the bound window; its check is the window's current page.
export function fallbackLanded(tree, url, pageMatchesUrl, { anyTabs = false } = {}) {
  const page = webArea(tree);
  return Boolean(page) && pageMatchesUrl(page.attrs.URL, url) && !loading(tree) &&
    (anyTabs || tree.rows.filter(row => row.role === 'tab').length <= 1) &&
    !tree.rows.some(row => ['sheet', 'dialog', 'alert'].includes(row.role));
}

// Setup reads: a refused read (Glide answers next=read-again, e.g. IDENTITY_UNVERIFIED step=candidates on the 04:06Z
// run) gets one rebind of the same window by id, re-proved, and one more read. A second refusal stops the run.
export async function readWithRebind(read, rebind) {
  const first = await read();
  if (!first.isError) return first;
  await rebind();
  const second = await read();
  checked(second);
  return second;
}

// A browser this run just launched may still be settling its windows: Safari's first bind answered IDENTITY_CHANGED
// on the 04:16Z run. One more bind without launching, a second later; the launch clauses still come from the launch.
export const startRebind = (result, launchedHere) => launchedHere && result?.isError === true &&
  ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED'].includes(faultCode(result));

// The facts of a browser the probe launched itself: its one process (a second refuses) with an on-screen window, owned
// when its kernel start time is after the request. Undefined while it is still starting.
export function ownLaunchFacts(state, app, requestedAt) {
  const rows = state.apps.filter(item => item.id === app);
  requireThat(rows.length <= 1, 'BROWSER_PROCESS_NOT_UNIQUE');
  const [running] = rows;
  if (!running?.processStart || !state.windows.some(item => item.pid === running.pid && item.onScreen === true)) return undefined;
  return { requestedAt, app: { id: app, pid: running.pid, processStart: running.processStart },
    launchOwned: startedMs(running.processStart) >= requestedAt };
}
// A confirmed phase quit removes the browser's owned windows and its launch record; the final cleanup quit then has
// nothing left to do for it.
export function phaseQuitConfirmed({ quit, failed }, owned, window, setup) {
  if (failed || !quit.some(row => row.pid === window.pid && row.processStart === window.processStart)) return false;
  for (const [id, row] of owned) if (row.pid === window.pid && row.processStart === window.processStart) owned.delete(id);
  setup.launched = setup.launched.filter(row => !(row.pid === window.pid && row.processStart === window.processStart));
  return true;
}

// /usr/bin/open with a named refusal code: its own exit status (1) reached the report as the problem (04:42Z run).
export function launchServices(args, code, run = execFile) {
  return new Promise((resolve, reject) => run('/usr/bin/open', args, { timeout: 15_000 },
    error => error ? reject(Object.assign(Error(code), { code })) : resolve()));
}

// Polls the window list (outside the timed sample) until the window is gone or the bound ends.
export async function windowGone(list, windowId, { attempts = 10, wait = () => sleep(200) } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (!(await list()).some(row => row.windowId === windowId)) return true;
    if (i + 1 < attempts) await wait();
  }
  return false;
}

// A click sample that is not done: the reply's code, or what the probe did not see.
export const sampleCode = (result, unseen) => result?.isError ? faultCode(result) : unseen;

// A window whose close failed stays unconfirmed unless its browser's confirmed quit removed it from the owned set.
export const closeStillUnconfirmed = (closeFailed, owned) => [...closeFailed].some(id => owned.has(id));

export function startWindowFailures({ app, window, observed, launch, fresh, candidates, tree }) {
  const started = fresh ? fresh.app : launch?.answer?.app;
  const url = webArea(tree)?.attrs.URL;
  // Safari names its profile first ("sleight benchmark — Start Page", 04:19Z run).
  const startTitle = /^(?:[^—\n]{1,64} — )?(?:Start Page|New Tab|Mozilla Firefox|Firefox|about:blank)$/i.test(tree.title ?? '');
  const clauses = {
    windowBundle: window?.bundleId === app,
    windowIdentity: ownsWindow(window, observed),
    launchedApp: started?.id === app,
    launchedPid: window?.pid === started?.pid,
    launchedProcessStart: window?.processStart === started?.processStart,
    startedAfterRequest: fresh ? startedMs(started?.processStart) >= fresh.requestedAt : launchedByRequest(launch, app),
    ...fresh ? { launchOwned: fresh.launchOwned === true } : {
      inLaunchWindows: launch?.answer?.windows?.some?.(row =>
        row.windowId === window?.windowId && row.pid === window.pid && row.processStart === window.processStart) === true },
    onlyWindow: candidates.length === 1 && candidates[0].windowId === window?.windowId,
    startPage: startTitle && (!url || ['about:blank', 'about:home', 'about:newtab', 'favorites://'].includes(url)),
    oneTab: tree.rows.filter(row => row.role === 'tab').length <= 1,
    noModal: !tree.rows.some(row => ['sheet', 'dialog', 'alert', 'popover'].includes(row.role)),
  };
  return Object.keys(clauses).filter(key => !clauses[key]);
}

// Clauses a fresh read of the same window can settle: a browser shows its window before its web content, identity
// verification and the window list can lag the launch, and a launch sheet can close. The launch facts cannot change.
const settling = new Set(['windowIdentity', 'onlyWindow', 'startPage', 'oneTab', 'noModal', 'sameWindow']);

// Re-read until every clause holds and the web content is exposed, or a launch clause fails, or the bound runs out.
// Every clause still has to hold on one read; waiting only gives the browser time to finish starting.
export async function settleStart(evaluate, { attempts = 20, wait = () => sleep(500) } = {}) {
  for (let i = 0; ; i++) {
    const { failures, contentShown } = await evaluate(i);
    const again = failures.length ? failures.every(name => settling.has(name)) : !contentShown;
    if (!again || i + 1 >= attempts) return failures;
    await wait();
  }
}

// The run quits only a browser it launched itself, and only while the pid still has the exact kernel start time the
// launch reported and the bundle id matches: NSRunningApplication.terminate, never a signal (a killed Firefox opens
// Restore Session and the next run refuses). A pid with another start time is not ours and is already gone.
const quitIdentity = target => Number.isSafeInteger(target?.pid) && target.pid > 1 &&
  /^\d{1,12}\.\d{1,6}$/.test(target.processStart ?? '') && Object.values(apps).includes(target.bundleId);
const processStartSwift = `func start(_ pid: Int32) -> String? {
  var info = kinfo_proc(); var size = MemoryLayout<kinfo_proc>.stride
  var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
  let s = info.kp_proc.p_un.__p_starttime
  return "\\(s.tv_sec).\\(s.tv_usec)"
}`;

// The probe's start state: its own launched browser in front. Background, behind the owner's frontmost Chrome, every
// Firefox open's field click was sent and key focus did not stay (6 of 6 KEY_FOCUS_UNAVAILABLE, 03:59Z run); that is
// reported as a Glide finding, not worked around in Glide. Same identity proof as the quit; no other app is touched.
export function activateScript(target) {
  requireThat(quitIdentity(target), 'BROWSER_ACTIVATE_NOT_ADMITTED');
  return `import AppKit
${processStartSwift}
let pid: Int32 = ${target.pid}, expected = ${json(target.processStart)}, bundle = ${json(target.bundleId)}
guard start(pid) == expected, let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == bundle else { print("BROWSER_IDENTITY_CHANGED"); exit(3) }
_ = app.activate()
let end = Date().addingTimeInterval(3)
while Date() < end {
  if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid { print("front"); exit(0) }
  RunLoop.current.run(until: Date().addingTimeInterval(0.05))
}
print("BROWSER_NOT_FRONTMOST")
exit(4)
`;
}

export function quitScript(target) {
  requireThat(quitIdentity(target), 'BROWSER_QUIT_NOT_ADMITTED');
  return `import AppKit
func start(_ pid: Int32) -> String? {
  var info = kinfo_proc(); var size = MemoryLayout<kinfo_proc>.stride
  var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
  let s = info.kp_proc.p_un.__p_starttime
  return "\\(s.tv_sec).\\(s.tv_usec)"
}
let pid: Int32 = ${target.pid}, expected = ${json(target.processStart)}, bundle = ${json(target.bundleId)}
guard start(pid) == expected else { print("gone"); exit(0) }
guard let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == bundle else { print("BROWSER_IDENTITY_CHANGED"); exit(3) }
guard app.terminate() else { print("BROWSER_QUIT_REFUSED"); exit(4) }
let end = Date().addingTimeInterval(30)
while Date() < end {
  if start(pid) != expected { print("quit"); exit(0) }
  RunLoop.current.run(until: Date().addingTimeInterval(0.25))
}
print("BROWSER_QUIT_TIMEOUT")
exit(5)
`;
}
const runSwift = code => new Promise(resolve => execFile('/usr/bin/swift', ['-e', code], { encoding: 'utf8', timeout: 120_000 },
  (error, stdout) => resolve(String(stdout ?? '').trim().split('\n').at(-1) || (error ? 'BROWSER_SWIFT_FAILED' : ''))));
export async function quitLaunched(targets, run = runSwift) {
  const quit = [];
  for (const target of targets) {
    let outcome;
    try { outcome = await run(quitScript(target)); } catch { outcome = 'BROWSER_QUIT_FAILED'; }
    if (outcome !== 'quit' && outcome !== 'gone') return { quit, failed: /^BROWSER_QUIT_[A-Z_]+$|^BROWSER_IDENTITY_CHANGED$/.test(outcome) ? outcome : 'BROWSER_QUIT_FAILED' };
    quit.push(target);
  }
  return { quit, failed: null };
}

// The browser's windows that count against "only window". Firefox keeps off-screen, menu-bar-sized strips (four
// 1512x33 windows on the 03:48Z run) beside its one window. Any window on screen, or off screen and taller than a strip
// (another Space, a hidden restored window), still counts.
// Safari keeps an untitled off-screen 500x500 window beside its start window (04:16Z and 04:19Z runs); an untitled
// off-screen window does not count either.
export const startCandidates = (rows, app) =>
  rows.filter(row => row.bundleId === app && (row.onScreen !== false || !(row.bounds?.height <= 64) && row.title !== ''));

// Stop on either kind of card. The runtime also closes the stand-in on shutdown.
// Without close, every shutdown threw and the run kept the lock as GLIDE_CLEANUP_UNCONFIRMED (03:46Z and 03:48Z runs).
export function probePaymentCard(stop) {
  const refuse = async () => { stop(); return 'cancel'; };
  return { ask: refuse, askApp: refuse, askNotifications: refuse, close: async () => {} };
}

// The input capability is bound to the exact driver the host prepared. The probe's observing wrapper is a new object,
// so the parent delegates the capability to it the way the runtime does for its scheduler and local drivers; without
// this every input request refused METHOD_NOT_FOUND before reaching the helper (the 03:49Z and 03:50Z runs).
export function observedHost(host, driver) {
  return { ...host, driver, inputRegistrar: bindMacInputRegistrar(host.inputRegistrar, host.driver, driver) };
}

// A refused driver request under SLEIGHT_PROBE_DEBUG=1: method, code, parameter keys and the argument count, never
// values (the 03:49Z run's opens refused METHOD_NOT_FOUND with no method named).
export function wireFault(method, params, error) {
  return `probe wire: ${method} ${error?.code ?? 'ERROR'} keys ${Object.keys(params ?? {}).sort().join(',')}` +
    (Array.isArray(params?.args) ? ` args ${params.args.length}` : '');
}

// A dump path (probeDumpPath) appends each open, fill and open_file call's full driver exchange (requests without
// person tokens, answers with their trees, error fields) and its reply text, for replay tests (gffx2). It holds
// fixture-page and window contents, so it is a diagnostic switch and never part of the report.
export const probeDumpPath = () => process.env['SLEIGHT_PROBE_' + 'DUMP'];
const DUMPED = /\.(?:open|fill)\(/;
export function dumpRow({ name, args, wire, result, diagnostics = [] }) {
  const fault = error => error && { ...Object.fromEntries(Object.entries(error).filter(([, value]) => typeof value !== 'function')),
    message: String(error.message ?? error) };
  const request = params => params && Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'personToken'));
  return { at: new Date().toISOString(), name, code: args?.code ?? null, args: name === 'js' ? undefined : args,
    wire: wire.map(row => ({ method: row.method, params: request(row.params), answer: row.answer, error: fault(row.error),
      at: Math.round(row.at), ms: Math.round(row.ms), ...Number.isFinite(row.requestedAt) && { requestedAt: row.requestedAt } })),
    diagnostics, reply: text(result), isError: result?.isError === true };
}
export const dumpWanted = (name, args) => name === 'open_file' || name === 'js' && DUMPED.test(args?.code ?? '');

// A failed call's timeline under SLEIGHT_PROBE_DEBUG=1: trace event names and driver requests (method, duration,
// code) at their offsets from the call's start, never record or parameter values. The 03:51Z run's first open click
// stayed pending until the 30 s cell timeout with nothing showing where.
export function callTimeline({ wire = [], trace = [], began }) {
  const rows = [...trace.map(row => ({ at: row.at, text: `trace ${row.event}` })),
    ...wire.map(row => ({ at: row.at, text: `wire ${row.method} ${Math.round(row.ms)}ms${row.error ? ' ' + (row.error.code ?? 'ERROR') : ''}` }))]
    .filter(row => Number.isFinite(row.at)).sort((a, b) => a.at - b.at);
  return ['probe timeline:', ...rows.map(row => `  +${Math.round(row.at - began)}ms ${row.text}`)].join('\n');
}

// Window facts for a refused start proof, never titles or contents: which window, on screen, layer and size.
export function windowFacts(rows, window) {
  return rows.map(row => ({ bound: row.windowId === window?.windowId, samePid: row.pid === window?.pid,
    onScreen: row.onScreen ?? null, layer: row.layer ?? null,
    size: row.bounds ? `${Math.round(row.bounds.width)}x${Math.round(row.bounds.height)}` : null }));
}
// A cleanup step's failure, by code and the first line of its message (driver and runtime errors, not AX content).
const cleanupError = (step, error) =>
  console.error(`probe: ${step} ${error?.code ?? ''} ${String(error?.message ?? error).split('\n')[0].slice(0, 200)}`);

// The verb's own outcome lines ("open -> ..."), which carry its reason and code.
export const verbLines = result => joined(result).split('\n').filter(line => /^(?:open|fill) -> /.test(line)).map(line => line.slice(0, 400));
// A not-done verb's code from its outcome line, the same allow-list as faultCode, else VERB_NOT_DONE.
export function notDoneCode(result) {
  const codes = verbLines(result).join('\n').match(/\b[A-Z][A-Z_]{3,49}\b/g) ?? [];
  return codes.find(code => Object.hasOwn(DRIVER_CODES, code)) ?? 'VERB_NOT_DONE';
}

function cellValue(result) {
  const row = text(result).find(item => item.startsWith(proofLine));
  return row ? JSON.parse(row.slice(proofLine.length)) : openFromVerbLine(result);
}
// gsaf2 live run 3: a cell that starts on a page holding private field values (the checkout page) withholds its
// console output (SENSITIVE_RESULT_WITHHELD), proof line included. open()'s own outcome line and the cell's final
// read still say what happened: `open -> "<title>" loaded (<rungs>)` and the read's one web area URL.
export function openFromVerbLine(result, pageText) {
  const lines = joined(result).split('\n');
  // Count all candidates first. A second failed open or a page without a URL
  // makes the evidence ambiguous even if one other row looks complete.
  const outcomes = lines.filter(line => line.startsWith('open -> '));
  const pages = (pageText === undefined ? lines : pageText.split('\n')).filter(line => /^\t*\d+ web area\b/.test(line));
  if (outcomes.length !== 1 || pages.length !== 1) return {};
  const verb = /^open -> ".*" loaded \(([a-z-]+(?:, [a-z-]+)*)\)$/.exec(outcomes[0]);
  // Firefox's untitled about:blank has URL as the first field, with no preceding comma.
  const url = /(?:^\t*\d+ web area(?: \([^()]*\))? |, )URL: (\S+)$/.exec(pages[0])?.[1];
  if (!verb || !url) return {};
  return { done: true, rungs: verb[1].split(', '), url, fromVerbLine: true };
}

// The REPL evaluates a cell like node:repl, which reads a leading `{` as an object literal, so the proof runs in an
// async function call (the first live run refused every open with SyntaxError).
export function verbCode(expression) {
  return `await (async () => { const outcome = await ${expression}; console.log(${json(proofLine)} +
    JSON.stringify({done: outcome.done === true, rungs: outcome.rungs, url: outcome.url})); })();`;
}

export const firefoxWaitTrace = { environment: () => ({ ...darwinEnvironment(), SLEIGHT_GFF8_WAIT_TRACE: '1' }) };
export async function connect({ check, storage, admitInput, handoffDiagnostics, safariPhases, tabTrace, onSubmit }) {
  let active, next = 0, capture, approvalStop = false;
  // gopen3: the helper processes this run spawned, newest last, for the optional stack sampler.
  const helperPids = [];
  const driverOptions = safariPhases ? {
    async prepare(options) {
      const host = await prepareMacDriver(options);
      if (host.status !== 'ready') return host;
      return { ...host, spawn(spawnOptions) {
        const child = host.spawn(spawnOptions);
        if (Number.isSafeInteger(child.pid)) helperPids.push(child.pid);
        return child;
      } };
    },
  } : !handoffDiagnostics && !tabTrace ? undefined : {
    async prepare(options) {
      const host = await prepareMacDriver({ ...options, settleDiagnostics: true });
      if (host.status !== 'ready') return host;
      return { ...host, spawn(spawnOptions) {
        const child = host.spawn(spawnOptions);
        createInterface({ input: child.stderr }).on('line', line => {
          if (tabTrace && capture) {
            const match = /^gff8-write (\d{1,6}) (\d{1,6})$/.exec(line);
            if (match) capture.diagnostics.push({ event: 'write-fault', site: Number(match[1]), gateLine: Number(match[2]) });
          }
          if (!capture || !line.includes('"event":"settle-diagnostic"')) return;
          try {
            const row = JSON.parse(line);
            if (row.event === 'settle-diagnostic' && row.version === 1) capture.settleDiagnostics.push(row);
          } catch { /* A missing trace is checked against the action timing. */ }
        });
        return child;
      } };
    },
  };
  // Glide's renderer notes (activation recovery for a thin browser tree) go to stderr under the debug switch.
  const host = await prepareOwnRuntimeHost({ lazy: true, driverOptions, rendererLog: debugging()
    ? message => console.error('probe renderer: ' + String(message).split('\n')[0].slice(0, 300)) : () => {} });
  const input = new PassThrough(), output = new PassThrough();
  const source = createInterface({ input: output });
  const original = host.driver;
  const signals = new EventEmitter();
  const onExit = () => signals.emit('exit');
  const detach = original.onPrivateDiagnostic(record => {
    if (tabTrace && capture && ['guarded-text', 'guarded-text-stop', 'browser-input-window'].includes(record.event))
      capture.diagnostics.push(record);
    // gsaf2 run 2: safari-value-census was missing from this list, so the samples never carried it.
    if (capture && ['web-reveal', 'web-reveal-retry', 'safari-value-focus', 'safari-value-census', 'fill-readback'].includes(record.event))
      capture.diagnostics.push(record);
  });
  // Keep the normal driver and all of its methods. Observe the exact requests
  // the relay authorized, without sending any additional input.
  const driver = Object.create(original, { request: { value: async (method, params, options) => {
    if (method !== 'rendererRestore') check();
    if (DRIVER_ACTION_METHODS.includes(method)) admitInput(params, method);
    const started = performance.now(), requestedAt = Date.now();
    try {
      const answer = await original.request(method, params, options);
      capture?.wire.push({ method, params, answer, requestedAt, at: started, ms: performance.now() - started });
      if (answer?.personTookOver || answer?.personPaused) approvalStop = true;
      if (!approvalStop && method === 'pressKey' && params.openStep?.stage === 'submit' &&
          ['sent-verified', 'sent-unverified'].includes(answer?.delivery)) onSubmit?.();
      return answer;
    } catch (error) {
      capture?.wire.push({ method, params, error, requestedAt, at: started, ms: performance.now() - started });
      if (process.env.SLEIGHT_PROBE_DEBUG === '1') console.error(wireFault(method, params, error));
      if (error.personTookOver || ['USER_STOPPED', 'PERSON_TOOK_OVER', 'PERSON_PAUSED'].includes(error.code)) approvalStop = true;
      throw error;
    }
  } } });
  source.on('line', line => {
    const message = JSON.parse(line);
    if (active && message.id === active.id && !message.method) active.resolve(message.result ?? { isError: true });
    else if (message.method && message.id !== undefined) {
      approvalStop = true;
      input.write(json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Probe requires no approval prompt' } }) + '\n');
    }
  });
  function request(method, params) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('GLIDE_REPLY_TIMEOUT')), 60_000);
      active = { id, resolve: result => { clearTimeout(timer); resolve(result); } };
      input.write(json({ jsonrpc: '2.0', id, method, params }) + '\n');
    }).finally(() => { active = undefined; });
  }
  let owner;
  try {
    owner = await runOwnRuntime({ ...observedHost(host, driver), input, output, signals, approvalStorage: storage,
      ...(onSubmit ? { replOptions: firefoxWaitTrace } : {}),
      ask: async () => { approvalStop = true; return 'decline'; },
      paymentCardFactory: () => probePaymentCard(() => { approvalStop = true; }),
      localToolOptions: { fallback: null },
      relayOptions: { idleTurnEndMs: 0 },
      logging: () => ({ trace(event) { capture?.trace.push({ event: String(event).slice(0, 60), at: performance.now() }); } }) });
    process.once('exit', onExit);
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {},
      clientInfo: { name: PROBE_CLIENT, version: '1' } });
    input.write(json({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  } catch (error) {
    try { if (owner) await owner.close(); else await original.close(); }
    finally { process.off('exit', onExit); detach(); source.close(); input.destroy(); output.destroy(); }
    throw error;
  }
  return {
    helperPid: () => helperPids.at(-1),
    // Stop is a second, concurrent call. Leave the pending drag's reply attached to its own id.
    stop() {
      requireThat(active && capture, 'NO_ACTIVE_CALL');
      const id = ++next;
      return new Promise((resolve, reject) => {
        function receive(line) {
          const message = JSON.parse(line);
          if (message.id !== id || message.method) return;
          source.off('line', receive); clearTimeout(timer); resolve(message.result);
        }
        const timer = setTimeout(() => { source.off('line', receive); reject(Error('GLIDE_STOP_TIMEOUT')); }, 5000);
        source.on('line', receive);
        input.write(json({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'turn_ended',
          arguments: { sleight_stop: true }, _meta: PROBE_MOD_META } }) + '\n');
      });
    },
    state: async () => inventory(await driver.request('getState', {})),
    identity: async owned => (await driver.request('verifyWindowIdentity', windowBinding(owned))).window,
    async tool(name, args, diagnostics = false) {
      check();
      requireThat(!approvalStop, 'GLIDE_STOPPED');
      const batch = { wire: [], diagnostics: [], settleDiagnostics: [], trace: [], began: performance.now() };
      capture = batch;
      try {
        const timed = await measure(async () => ({ result: await request('tools/call', { name, arguments: args }) }));
        if (timed.result?.isError && process.env.SLEIGHT_PROBE_DEBUG === '1') console.error(callTimeline(batch));
        if (diagnostics) await sleep(40); // Outside the sample, allow the existing asynchronous stderr diagnostics to drain.
        const dump = probeDumpPath();
        if (dump?.startsWith('/') && dumpWanted(name, args))
          appendFileSync(dump, json(dumpRow({ name, args, wire: batch.wire, result: timed.result, diagnostics: batch.diagnostics })) + '\n', { mode: 0o600 });
        return { ...timed, ...batch };
      } finally { capture = undefined; }
    },
    // The person's prompt for the run, as the bank's Claude Code mod sends it: one authenticated, mod-attributed turn
    // frame naming every fixture URL. D41 grants Return on a checkout address only for a URL in that prompt (gffx2: the
    // probe had none, so every checkout open refused and left its URL in the field, which then blocked later opens).
    async prompt(words) {
      const boot = await request('tools/call', { name: 'turn_ended', arguments: { sleight_turbo: { event: 'bootstrap' } }, _meta: PROBE_MOD_META });
      requireThat(!boot?.isError, 'PROBE_PROMPT_REFUSED');
      let envelope;
      try { envelope = JSON.parse(text(boot)[0]).sleightTurbo; } catch { envelope = undefined; }
      requireThat(envelope && typeof envelope === 'object', 'PROBE_PROMPT_REFUSED');
      const begun = await request('tools/call', { name: 'turn_ended', arguments: { sleight_turbo: { ...envelope, event: 'begin',
        turn: 'probe-1', text: words, origin: 'composer', turbo: false } }, _meta: PROBE_MOD_META });
      requireThat(!begun?.isError, 'PROBE_PROMPT_REFUSED');
    },
    async close() {
      detach();
      try { await owner.close(); }
      finally { process.off('exit', onExit); source.close(); input.destroy(); output.destroy(); }
    },
  };
}

async function collect(glide, { check, dir, owned, samples, setup, witness, selectedPlan, safariPhases = false, setupOnly = false,
  surveyReads = false, cart }) {
  // gopen3 --setup-check: read-only, the app and window inventory, which starts the helper. No browser is launched and
  // no input is sent.
  if (setupOnly) {
    const state = await glide.state();
    setup.setupCheck = { helperStarted: Number.isSafeInteger(glide.helperPid?.()), apps: state.apps.length,
      windows: state.windows.length };
    return;
  }
  const js = (code, diagnostics) => glide.tool('js', { code, timeout_ms: 30_000 }, diagnostics);
  const bind = window => js(`var probeApp = await cua.getApp(${json({ windowId: window.windowId })}, {launch: false});`);
  const add = (id, sample) => (samples[id] ??= []).push(sample);
  const repeat = async (id, operation) => {
    for (let i = 0; i < selectedPlan.find(row => row.id === id).n; i++) { check(); add(id, await operation(i)); }
  };

  async function startFreshFirefox(app) {
    const profileRoot = join(dir, 'firefox-profile');
    const { userJs, args } = freshFirefoxLaunch(profileRoot);
    mkdirSync(profileRoot, { mode: 0o700 });
    setup.profiles.push(profileRoot);
    writeFileSync(join(profileRoot, 'user.js'), userJs, { flag: 'wx', mode: 0o600 });
    const requestedAt = Date.now();
    await launchServices(args, 'FIREFOX_OPEN_FAILED');
    for (const until = Date.now() + 20_000; Date.now() < until; await sleep(250)) {
      check();
      const row = freshFirefoxProcess(await processArguments(), profileRoot, requestedAt);
      requireThat(row !== null, 'FIREFOX_PROFILE_PROCESS_NOT_UNIQUE');
      if (!row) continue;
      const state = await glide.state();
      const running = state.apps.find(item => item.id === app && item.pid === row.pid);
      if (!running?.processStart || !state.windows.some(item => item.pid === row.pid && item.onScreen === true)) continue;
      const fresh = { requestedAt, app: { id: app, pid: row.pid, processStart: running.processStart },
        launchOwned: Math.floor(startedMs(running.processStart) / 1000) * 1000 === row.startedMs };
      // Record it before any check can throw, so cleanup quits the Firefox this run started.
      if (fresh.launchOwned && startedMs(running.processStart) >= requestedAt)
        setup.launched.push({ bundleId: app, pid: row.pid, processStart: running.processStart });
      return fresh;
    }
    requireThat(false, 'FIREFOX_FRESH_START_TIMEOUT');
  }

  // Safari is launched by the probe too, in front, so Glide binds a running app. Glide launched it on the 04:22Z run and
  // then refused input once the probe brought it forward ("the launched app took focus", IDENTITY_UNVERIFIED on 5 of 6
  // opens). Ownership: the one Safari process, with a kernel start time after this request.
  async function startOwnSafari(app) {
    const requestedAt = Date.now();
    await launchServices(['-b', apps.safari], 'SAFARI_OPEN_FAILED');
    for (const until = Date.now() + 20_000; Date.now() < until; await sleep(250)) {
      check();
      const fresh = ownLaunchFacts(await glide.state(), app, requestedAt);
      if (!fresh) continue;
      if (fresh.launchOwned) setup.launched.push({ bundleId: app, pid: fresh.app.pid, processStart: fresh.app.processStart });
      return fresh;
    }
    requireThat(false, 'SAFARI_START_TIMEOUT');
  }

  async function startBrowser(app) {
    const before = await glide.state();
    requireThat(!before.apps.some(row => row.id === app), 'BROWSER_MUST_BE_QUIT');
    setup.pending = app;
    const fresh = app === apps.firefox ? await startFreshFirefox(app) : await startOwnSafari(app);
    const bindCode = `var probeApp = await cua.getApp(${json(app)}${fresh ? ', {launch: false}' : ''});`;
    let { result, wire } = await js(bindCode);
    const launch = fresh ? undefined : wire.find(row => row.method === 'resolveApp' && row.params?.launch === true);
    const started = launch?.answer?.app;
    // Record the launch before any check can throw, so cleanup can quit the browser this run started.
    if (!fresh && launchedByRequest(launch, app)) setup.launched.push({ bundleId: app, pid: started.pid, processStart: started.processStart });
    // Up to 5 more binds, a second apart (04:46Z: Safari's start read refused IDENTITY_CHANGED step=renderer-process
    // twice while its web content process started).
    for (let tries = 0; tries < 5 && startRebind(result, setup.launched.some(row => row.bundleId === app)); tries++) {
      await sleep(1000);
      ({ result } = await js(`var probeApp = await cua.getApp(${json(app)}, {launch: false});`));
    }
    checked(result);
    const window = resultWindow(result);
    let reply = result, sameWindow = true, candidates = [];
    const failures = await settleStart(async attempt => {
      if (attempt > 0) {
        // A full read of the window getApp bound (no diff), checked to be the same window and process.
        const { result: again, wire: reread } = await js('await probeApp.getAXState({disableDiffing: true});');
        checked(again);
        reply = again;
        sameWindow = reread.some(row => row.method === 'getAXState' && row.params?.windowId === window?.windowId &&
          row.params?.processStart === window?.processStart);
      }
      const current = await glide.state(), tree = parseTree(joined(reply));
      const observed = window ? await glide.identity(window).catch(() => undefined) : undefined;
      candidates = startCandidates(current.windows, app);
      const failed = startWindowFailures({ app, window, observed, launch, fresh, tree, candidates });
      if (!sameWindow) failed.push('sameWindow');
      return { failures: failed, contentShown: Boolean(webArea(tree)) };
    });
    if (failures.length) console.error(`probe: BROWSER_START_WINDOW_UNPROVED ${app} clauses ${failures.join(',')} ` +
      `windows ${json(windowFacts((await glide.state()).windows.filter(row => row.bundleId === app), window))}`);
    if (failures.length && debugging()) {
      // Titles and the start URL, Terminal log only, to tell a start page from an owner page or window.
      const tree = parseTree(joined(reply));
      console.error(`probe start: title ${json(tree.title ?? null)} url ${json(webArea(tree)?.attrs.URL ?? null)} windows ` +
        json((await glide.state()).windows.filter(row => row.bundleId === app).map(row => row.title)));
    }
    requireThat(!failures.length, 'BROWSER_START_WINDOW_UNPROVED');
    owned.set(window.windowId, window);
    setup.pending = false;
    const target = setup.launched.find(row => row.bundleId === app && row.pid === window.pid && row.processStart === window.processStart);
    requireThat(target && await runSwift(activateScript(target)) === 'front', 'BROWSER_NOT_FRONTMOST');
    return window;
  }

  async function open(url) {
    const { result, ms, wire } = await js(verbCode(`probeApp.open(${json(url)})`));
    const reply = cellValue(result);
    const rungs = Array.isArray(reply.rungs) ? reply.rungs.filter(rung => /^[a-z-]+(?: refused [A-Z_]+)?$/.test(rung)) : [];
    const censuses = wire.filter(row => row.method === 'appModals' && Number.isSafeInteger(row.params?.readId)).map(row => row.answer);
    const landed = !result.isError && reply.done === true && pageMatches(reply.url, url);
    // A not-done open names its reason in the verb's line (Terminal log only, never the report).
    if (!result.isError && !landed && debugging())
      console.error('probe open: ' + (verbLines(result).join(' | ') || joined(result).slice(-700)) +
        (/dialog or alert/.test(joined(result)) ? ' modals ' + json(wire.filter(row => row.method === 'appModals').map(row => row.answer ?? row.error?.code)).slice(0, 900) : ''));
    return { ms, done: landed && rungs.length > 0, alreadyLoaded: landed && rungs.length === 0, rungs,
      ...reply.fromVerbLine && { fromVerbLine: true },
      ...safariPhases && { phases: openPhases(wire) },
      d38CompletionList: completionSample(censuses),
      ...(result.isError ? { refusal: faultCode(result) } : !landed && { refusal: notDoneCode(result) }) };
  }
  async function setupRead(window) {
    return readWithRebind(async () => (await js('await probeApp.getAXState({disableDiffing: true});')).result, async () => {
      const { result: bound } = await bind(window);
      checked(bound);
      requireThat(ownsWindow(window, resultWindow(bound)), 'FIXTURE_WINDOW_BINDING_CHANGED');
    });
  }
  async function land(url) {
    // After a refused sample Glide asks for a new read before more input (READ_FIRST_REQUIRED, 04:06Z run).
    if (setup.browserWindow) await setupRead(setup.browserWindow);
    const sample = await open(url);
    if (sample.done || sample.alreadyLoaded) return;
    requireThat(setup.landFallback, 'FIXTURE_NAVIGATION_UNVERIFIED');
    await setup.landFallback(url);
  }
  async function landFirefox(target, url) {
    const only = async () => {
      const main = firefoxMainProcesses(await processArguments());
      return main.length === 1 && main[0].pid === target.pid;
    };
    return landOwn(only, '/Applications/Firefox.app', url, {});
  }
  // Safari (04:29Z run): Glide's modal census read Safari's address suggestions list as a dialog in another window,
  // and every open after the first refused. Same fallback, to the probe's own Safari only.
  async function landSafari(target, url) {
    const only = async () => {
      const rows = (await glide.state()).apps.filter(row => row.id === apps.safari);
      return rows.length === 1 && rows[0].pid === target.pid && rows[0].processStart === target.processStart;
    };
    return landOwn(only, '/Applications/Safari.app', url, { anyTabs: true });
  }
  async function landOwn(only, appPath, url, options) {
    requireThat(await only(), 'BROWSER_NOT_THE_ONLY_ONE');
    await launchServices(['-a', appPath, url], 'FIXTURE_OPEN_FAILED');
    for (const until = Date.now() + 15_000; Date.now() < until; await sleep(250)) {
      check();
      const result = await setupRead(setup.browserWindow);
      if (fallbackLanded(parseTree(joined(result)), url, pageMatches, options)) {
        requireThat(await only(), 'BROWSER_NOT_THE_ONLY_ONE');
        setup.fallbackLands = (setup.fallbackLands ?? 0) + 1;
        return;
      }
    }
    requireThat(false, 'FIXTURE_NAVIGATION_UNVERIFIED');
  }
  async function read() {
    const { result, ms, wire } = await js('await probeApp.getAXState({disableDiffing: true});');
    const { answer, ms: driverMs } = wire.find(row => row.method === 'getAXState') ?? {};
    const sample = readSample(answer, ms);
    return { ...sample, done: !result.isError && sample.done, driverMs: driverMs ?? null, walk: walkSample(answer) };
  }

  async function chooseNumber(query) {
    const { result, wire } = await js('await probeApp.getAXState({disableDiffing: true});');
    checked(result);
    const read = wire.findLast(row => row.method === 'getAXState')?.answer;
    const rows = findRows(parseTree(joined(result)), query);
    // The ordinary displayed read grants the literal number. The private
    // receipt only checks completeness and supplies the AX-call count.
    requireThat(readSample(read).done && rows.length === 1, 'FIXTURE_TARGET_NOT_UNIQUE_OR_COMPLETE');
    return rows[0].number;
  }
  async function click(query) {
    return js(`await probeApp.click(${await chooseNumber(query)});`, true);
  }
  async function close(window, save = false) {
    const current = await glide.state();
    if (!current.windows.some(row => row.windowId === window.windowId)) {
      owned.delete(window.windowId);
      return { ms: null, done: false, closeReported: false, gone: true };
    }
    requireThat(!window.closeAttempted && ownsWindow(window, await glide.identity(window)), 'CLEANUP_CLOSE_NOT_ADMITTED');
    const { result: bound } = await bind(window);
    checked(bound);
    requireThat(ownsWindow(window, resultWindow(bound)), 'CLEANUP_WINDOW_BINDING_CHANGED');
    if (window.path) requireThat(windowFromText(joined(bound))?.url === pathToFileURL(window.path).href, 'CLEANUP_DOCUMENT_CHANGED');
    let saveMs;
    if (save) {
      const saveCall = await js('await probeApp.pressKey("super+s"); await probeApp.getAXState({disableDiffing: true});');
      saveMs = saveCall.ms;
      if (saveCall.result.isError || !readFileSync(window.path, 'utf8').includes(window.edit))
        return { ms: saveMs, done: false, closeReported: false, saved: false };
    }
    window.closeAttempted = true;
    const { result, ms, wire } = await js('await probeApp.pressKey("super+w"); await probeApp.waitFor(null, 1200);');
    const reported = closeNotice.test(joined(result)) ||
      wire.some(row => row.method === 'verifyWindowIdentity' && row.answer?.ownClose === true && row.answer.closedWindow === true);
    // The window can still be listed for a moment after super+w (04:56Z: TextEdit's close read it once and gave up).
    const gone = await windowGone(async () => (await glide.state()).windows, window.windowId);
    if ((result.isError || !reported) && debugging())
      console.error(`probe close: error ${Boolean(result.isError)} reported ${reported} gone ${gone} lines ` +
        joined(result).split('\n').filter(line => /^(?:sleight|pressKey|waitFor|[A-Z][A-Za-z]*Error)\b/.test(line)).join(' | ').slice(0, 1200));
    if (gone) owned.delete(window.windowId);
    const done = !result.isError && gone && reported;
    return { ms: ms + (saveMs ?? 0), done, gone,
      closeReported: reported, ...(save && { saved: true, saveMs, closeMs: ms }),
      ...(!done && { refusal: result.isError ? faultCode(result) : 'CLOSE_NOT_REPORTED' }) };
  }
  setup.close = close;
  // TextEdit opens each fixture document by LaunchServices, so a launch is the probe's own (identity-checked quit at the
  // end). Glide's open_file refused the first document with IDENTITY_UNVERIFIED and TextEdit never started (04:37Z
  // run); opening is not a sample. The new window is then bound through Glide and proved as before.
  // gffx2: Glide's own open_file is sampled first (textedit-open-file; TextEdit is not running before the first
  // document). A refused open falls back to LaunchServices, so save and close keep their samples; a done open binds the
  // new window by the same proof. The earlier request time is kept, so a TextEdit that Glide started is this run's own.
  async function openThroughGlide(path, before, requestedAt) {
    const notRunning = !before.apps.some(row => row.id === apps.textedit);
    const { result, ms } = await glide.tool('open_file', { app: apps.textedit, path });
    const sample = { ms, done: !result.isError, notRunning, ...(result.isError && { refusal: faultCode(result) }) };
    add('textedit-open-file', sample);
    if (result.isError) return undefined;
    const bound = await openOwnDocument(path, before, requestedAt, false).catch(error => {
      sample.done = false;
      sample.refusal = error?.code ?? 'TEXTEDIT_DOCUMENT_UNBOUND';
    });
    return bound;
  }
  async function openOwnDocument(path, before, requestedAt = Date.now(), launch = true) {
    const wasRunning = before.apps.some(row => row.id === apps.textedit);
    // By bundle id: TextEdit is in /System/Applications, and the 04:42Z run opened it by an /Applications path (exit 1).
    // gsaf2 live runs 5 and 6 (front sampler): this fallback without -g brought TextEdit to the front each time, and
    // the launch guard of the TextEdit Glide had launched latched the turn. In the background, as the engine opens.
    if (launch) await launchServices(['-g', '-b', apps.textedit, path], 'TEXTEDIT_OPEN_FAILED');
    for (const until = Date.now() + 20_000; Date.now() < until; await sleep(250)) {
      check();
      const state = await glide.state();
      const facts = wasRunning ? undefined : ownLaunchFacts(state, apps.textedit, requestedAt);
      if (!wasRunning && !facts) continue;
      if (facts?.launchOwned && !setup.launched.some(row => row.pid === facts.app.pid))
        setup.launched.push({ bundleId: apps.textedit, pid: facts.app.pid, processStart: facts.app.processStart });
      const fresh = state.windows.filter(row => row.bundleId === apps.textedit && row.onScreen === true &&
        !before.windows.some(old => old.windowId === row.windowId));
      if (fresh.length !== 1) continue;
      const { result } = await js(`var probeApp = await cua.getApp(${json({ windowId: fresh[0].windowId })}, {launch: false});`);
      // A window that has just appeared may not match its AX window yet (04:49Z: IDENTITY_UNVERIFIED step=candidates,
      // ax-match=none); bind again within the bound.
      if (startRebind(result, true)) continue;
      checked(result);
      return result;
    }
    requireThat(false, 'TEXTEDIT_DOCUMENT_OPEN_TIMEOUT');
  }
  // A browser phase ends by quitting the browser it launched (identity-checked terminate), which closes its window
  // and every tab. The 04:32Z run's Safari window held fallback tabs, so super+w closed one tab and the window stayed.
  async function quitPhaseBrowser(window) {
    const targets = setup.launched.filter(row => row.pid === window.pid && row.processStart === window.processStart);
    if (!targets.length) return false;
    const { quit, failed } = await quitLaunched(targets);
    return phaseQuitConfirmed({ quit, failed }, owned, window, setup);
  }

  // gopen3: Safari only. One untimed open lands the first fixture, then each timed open goes to the other one.
  if (safariPhases) {
    const safari = await startBrowser(apps.safari);
    setup.browserWindow = safari;
    const safariTarget = setup.launched.find(row => row.bundleId === apps.safari && row.pid === safari.pid);
    setup.landFallback = url => landSafari(safariTarget, url);
    // The first fixture lands by LaunchServices, verified by a Glide read, before any Glide input: the timed opens
    // start from a loaded page as the tasks do. (04:16Z run: an untimed Glide open from the Start Page refused
    // ACTION_UNCONFIRMED and the fallback after it didn't land, so the run stopped with 0 of 20.)
    await setupRead(safari);
    await landSafari(safariTarget, phasePages[1]);
    const timed = await runPhaseOpens({ n: selectedPlan.find(row => row.id === 'safari-open-phases').n, pages: phasePages,
      open, readAfterRefusal: () => setupRead(safari), check, add: sample => add('safari-open-phases', sample) });
    setup.phaseRun = timed;
    // Optional and untimed: 10 more opens while /usr/bin/sample records the helper's stacks, so the time inside
    // click's and setValue's sendMs can be attributed to functions without changing the helper. Kept out of the medians.
    const stacks = helperSamplePath();
    if (stacks && !timed.stopped) {
      const pid = glide.helperPid();
      requireThat(Number.isSafeInteger(pid) && isAbsolute(stacks) && !lstatSync(stacks, { throwIfNoEntry: false }), 'HELPER_SAMPLE_UNSAFE');
      const sampler = spawn('/usr/bin/sample', [String(pid), '45', '1', '-mayDie', '-file', stacks], { stdio: 'ignore' });
      const exited = new Promise(resolve => sampler.once('exit', code => resolve(code)));
      await sleep(1500);
      await runPhaseOpens({ n: 10, pages: phasePages, open, readAfterRefusal: () => setupRead(safari), check,
        add: sample => add('safari-open-sampled', sample) });
      const code = await Promise.race([exited, sleep(60_000).then(() => 'timeout')]);
      if (code === 'timeout') sampler.kill('SIGTERM');
      setup.helperSample = { pid, exit: code, written: Boolean(lstatSync(stacks, { throwIfNoEntry: false })?.size) };
    }
    setup.landFallback = setup.browserWindow = undefined;
    requireThat(await quitPhaseBrowser(safari), 'SAFARI_CLEANUP_UNCONFIRMED');
    // The samples stay in the report; the run is marked incomplete with why it stopped.
    requireThat(!timed.stopped, timed.stopped ?? 'PROBE_FAILED');
    return;
  }

  const firefox = await startBrowser(apps.firefox);
  if (cart) {
    const sample = { done: false, steps: [] };
    add(selectedPlan[0].id, sample);
    await replayCart({ js, window: firefox, check, sample, delayed: cart === 'cart-delayed' });
    requireThat(await quitPhaseBrowser(firefox), 'FIREFOX_CLEANUP_UNCONFIRMED');
    return;
  }
  const firefoxTarget = setup.launched.find(row => row.bundleId === apps.firefox && row.pid === firefox.pid);
  setup.landFallback = url => landFirefox(firefoxTarget, url);
  setup.browserWindow = firefox;
  async function handoffSettle() {
    await land(pages.handoff);
    const number = await chooseNumber({ role: 'link', label: 'Fjord mug' });
    const observe = witness?.arm();
    const clickedAt = performance.now();
    const { result, ms, wire, settleDiagnostics } = await js(`await probeApp.click(${number});`, true);
    const observed = wire.findLast(row => row.answer?.text)?.answer;
    const done = !result.isError && webArea(parseTree(observed?.text))?.attrs.URL === handoffLanding;
    const sample = { ms, done, ...settleSample(result.timing), ...(!done && { refusal: sampleCode(result, 'LANDING_NOT_SEEN') }) };
    // gsettle1: the outcome tree the model gets must already show the landing page.
    sample.exits = settleExits(result.timing);
    sample.landing = landingSample(observed?.text ?? '', { heading: 'Fjord mug', button: 'Add to cart' });
    sample.pageChangingNotice = joined(result).includes(MAC_DRIVER_READ_NOTICES.pageChanging);
    if (observe) {
      sample.witness = observe();
      sample.native = settleDiagnostics;
      sample.pageLoadingNotice = /sleight: page loading/i.test(joined(result));
      sample.sentUnverified = /click \d+ sent, unverified/.test(joined(result));
      // What the model would only see by reading again: a plain read 5 s after the click, against the outcome tree.
      await sleep(Math.max(0, 5000 - (performance.now() - clickedAt)));
      check();
      const { result: again, wire: laterWire } = await js('await probeApp.getAXState({disableDiffing: true});');
      const later = laterWire.findLast(row => row.method === 'getAXState')?.answer;
      sample.later = !again.isError && typeof later?.text === 'string' && typeof observed?.text === 'string'
        ? { ...laterChange(observed.text, later.text), landing: landingSample(later.text, { heading: 'Fjord mug', button: 'Add to cart' }) }
        : { unavailable: true };
    }
    return sample;
  }
  // gwalk1b: the survey page landed once, then full reads only. No input.
  if (surveyReads) {
    await land(pages.survey);
    await repeat('firefox-read-survey', read);
    requireThat(await quitPhaseBrowser(firefox), 'FIREFOX_CLEANUP_UNCONFIRMED');
    return;
  }
  if (witness) {
    await repeat('firefox-handoff-settle', handoffSettle);
    requireThat(await quitPhaseBrowser(firefox), 'FIREFOX_CLEANUP_UNCONFIRMED');
    requireThat(samples['firefox-handoff-settle'].every(sample => sample.done && Number.isFinite(sample.witness.usableEpochMs) &&
      sample.native.length === 1 && sample.native[0].polls?.length && sample.native[0].omittedPolls === 0),
    'HANDOFF_DIAGNOSTIC_EVIDENCE_INCOMPLETE');
    return;
  }
  for (let i = 0; i < 3; i++) {
    check();
    add('firefox-open-mdn', await open(pages.mdn));
    add('firefox-open-checkout', await open(pages.checkout));
    // gsaf2 (D44): open() may now leave the prompted checkout page through its own address field; that open is
    // sampled. A refused or unfinished one lands on the neutral page by the setup route, untimed (D15 before D44).
    if (setup.browserWindow) await setupRead(setup.browserWindow);
    const exit = await open(pages.handoff);
    add('firefox-checkout-exit', exit);
    if (!exit.done && !exit.alreadyLoaded) await land(pages.handoff);
  }
  for (const fixture of ['mdn', 'handoff', 'checkout']) {
    await land(pages[fixture]);
    await repeat('firefox-read-' + fixture, read);
  }
  await repeat('firefox-handoff-settle', handoffSettle);
  await repeat('firefox-survey-reveal', async () => {
    await land(pages.handoff); // New document and scroll origin on each survey sample.
    await land(pages.survey);
    const { result, ms, diagnostics, wire } = await click({ role: 'image', label: '2 stars' });
    const post = wire.findLast(row => row.answer?.text)?.answer?.text ?? '';
    const evidence = revealSample(diagnostics);
    const done = !result.isError && post.includes('You rated 2 out of 5.');
    return { ms, done,
      revealObserved: evidence.firstHitExact !== null || diagnostics.some(row => row.event === 'web-reveal' && row.phase === 1),
      ...evidence, ...(!done && { refusal: sampleCode(result, 'RATING_NOT_SEEN') }) };
  });
  setup.landFallback = setup.browserWindow = undefined;
  requireThat(await quitPhaseBrowser(firefox), 'FIREFOX_CLEANUP_UNCONFIRMED');

  const safari = await startBrowser(apps.safari);
  setup.browserWindow = safari;
  const safariTarget = setup.launched.find(row => row.bundleId === apps.safari && row.pid === safari.pid);
  setup.landFallback = url => landSafari(safariTarget, url);
  for (let i = 0; i < 3; i++) {
    check();
    add('safari-open-smoke-red', await open(pages.smokeRed));
    add('safari-open-shipping', await open(pages.shipping));
  }
  await land(pages.shipping);
  await repeat('safari-read-shipping', read);
  const fields = [['Reference code', 'probe-one'], ['Full name', 'Probe Fixture'], ['Email', 'probe@example.test']];
  await repeat('safari-checkout-write', async i => {
    await land(pages.shipping);
    await land(pages.checkout);
    const [field, value] = fields[i];
    const target = await chooseNumber({ role: 'text field', label: field });
    const { result, ms, diagnostics, wire } = await js(verbCode(`probeApp.fill(${target}, ${json(value)})`), true);
    const outcome = cellValue(result);
    const done = !result.isError && outcome.done === true && outcome.rungs?.length > 0;
    const writeMayHaveLanded = wire.some(({ method, answer, error }) =>
      ['setValue', 'typeText'].includes(method) && (answer ?? error)?.delivery !== 'not-sent');
    // gsaf2 (D43): which D39 census clause decided each proof, and what a present relation named.
    const census = diagnostics.filter(row => row.event === 'safari-value-census')
      .map(row => [row.phase, row.clause, row.source, row.target, row.fieldRelations ?? 0]);
    return { ms, done, field, d39FocusAtWrite: focusSample(diagnostics), ...census.length && { d43Census: census },
      d39AttemptObserved: diagnostics.some(row => row.event === 'safari-value-focus' && row.original === 1) ? true : null,
      outcome: done ? 'verified' : writeMayHaveLanded ? 'unverified' : 'refused',
      ...(!done && { refusal: result.isError ? faultCode(result) : notDoneCode(result) }) };
  });
  setup.landFallback = setup.browserWindow = undefined;
  requireThat(await quitPhaseBrowser(safari), 'SAFARI_CLEANUP_UNCONFIRMED');

  // gsaf2 diagnostic (opt-in): a read-only sampler logs the front app and TextEdit's CG and AX windows on every change
  // during the TextEdit phase, to the file named by the switch, beside the dump's request times (requestedAt).
  const sampler = await startFrontSampler(apps.textedit);
  try {
  await repeat('textedit-save-close', async i => {
    const path = join(dir, `Glide probe ${i + 1}.txt`), edit = `Probe change ${i + 1}.`;
    const before = await glide.state();
    writeFileSync(path, 'Owned Sleight timing fixture.\n', { flag: 'wx', mode: 0o600 });
    setup.documents.add(path);
    setup.pending = apps.textedit;
    const requestedAt = Date.now();
    const result = await openThroughGlide(path, before, requestedAt) ?? await openOwnDocument(path, before, requestedAt);
    const window = resultWindow(result);
    requireThat(window?.bundleId === apps.textedit && !before.windows.some(row => row.windowId === window.windowId) &&
      ownsWindow(window, await glide.identity(window)) && windowFromText(joined(result))?.url === pathToFileURL(path).href,
    'TEXTEDIT_DOCUMENT_WINDOW_UNPROVED');
    const document = { ...window, path, edit };
    owned.set(window.windowId, document);
    setup.pending = false;
    const { result: bound } = await bind(document);
    checked(bound);
    requireThat(ownsWindow(document, resultWindow(bound)), 'TEXTEDIT_DOCUMENT_BINDING_CHANGED');
    const { result: typed } = await js(`await probeApp.typeText(${json(edit)});`);
    checked(typed);
    const sample = await close(document, true);
    // Keep the timed refusal and stop before opening the next document.
    if (owned.has(window.windowId)) {
      add('textedit-save-close', sample);
      requireThat(false, 'TEXTEDIT_CLOSE_UNCONFIRMED');
    }
    return sample;
  });
  } finally { sampler?.stop(); }
}

const frontSamplePath = () => process.env['SLEIGHT_PROBE_' + 'FRONT_SAMPLE'];
const helperSamplePath = () => process.env['SLEIGHT_PROBE_' + 'HELPER_SAMPLE'];
async function startFrontSampler(bundleId) {
  const path = frontSamplePath();
  if (!path) return undefined;
  const out = openSync(path, 'a', 0o600);
  const child = spawn('/usr/bin/swift', [fileURLToPath(new URL('./front-sampler.swift', import.meta.url)), bundleId, '240'],
    { stdio: ['pipe', out, 'ignore'] });
  closeSync(out);
  // swift compiles the script first; wait for its ready line, at most 60 s.
  for (const until = Date.now() + 60_000; Date.now() < until && !readFileSync(path, 'utf8').includes('"ready":true'); ) await sleep(100);
  return { stop() { child.stdin.end(); if (child.exitCode === null) child.kill('SIGTERM'); } };
}

// The gate-site fixtures' root. gint43's merge dropped runLive's `home`, so every live run on gint43c stopped at once
// with "home is not defined" (gsaf3 fixed it on its own branch 2026-12-08; gopen3's run hit it 2026-12-10 02:44Z).
export const fixtureRoot = () => join(userInfo().homedir, 'Library/Caches/sleight-bench/fowlbrowser');

export async function runLive(marker, print, { handoffDiagnostics = false, safariPhases = false, setupOnly = false, surveyReads = false, cart } = {}) {
  const started = performance.now(), timestamp = new Date().toISOString();
  // The night runner supplies its owner-away file. Check the queue beside it.
  requireThat(typeof marker === 'string' && isAbsolute(marker), 'CANARY_OWNER_AWAY_REQUIRED');
  const night = dirname(marker);
  const startCheck = () => {
    requireThat(process.platform === 'darwin' && marker === join(night, 'owner-away') &&
      lstatSync(marker, { throwIfNoEntry: false })?.isFile(), 'CANARY_OWNER_AWAY_REQUIRED');
    requireThat(!lstatSync(join(night, 'live-queue.running'), { throwIfNoEntry: false }) &&
      !lstatSync('/private/tmp/sleight-hold', { throwIfNoEntry: false }), 'LIVE_QUEUE_OR_HOLD_ACTIVE');
  };
  startCheck();
  // The bank's own admission bound (runner.mjs preflight): timings from a loaded Mac would inflate every median.
  const loadStart = loadavg()[0];
  requireThat(Number.isFinite(loadStart) && loadStart < MAX_LOAD, 'LOAD_NOT_QUIET');
  requireThat(!lstatSync(liveLock, { throwIfNoEntry: false }), 'LIVE_LOCK_HELD');
  const git = args => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5000 }).trim();
  const sha = git(['rev-parse', 'HEAD']), treeSha = git(['rev-parse', 'HEAD^{tree}']);
  requireThat(!git(['status', '--porcelain', '--untracked-files=no']), 'PROBE_DIRTY_TRACKED_TREE');
  const results = join(root, 'bench/results');
  const selectedPlan = cart ? cartPlan(cart) : handoffDiagnostics ? handoffDiagnosticPlan : safariPhases ? safariPhasePlan : surveyReads ? surveyReadPlan : plan;
  const filename = join(results, 'driver-probe-' + timestamp.replace(/[:.]/g, '-') + '.json');
  const release = await acquireLiveLock(liveLock);
  const lock = lstatSync(liveLock);
  const owned = new Map(), samples = {}, setup = { pending: false, documents: new Set(), launched: [], profiles: [] };
  let sites, glide, dir, approvals, problem, cleanup, retained, stopped, reportFd, cleaning = false;
  function reportRun(timedOut = false) {
    const report = { sha, treeSha, timestamp, elapsedMs: performance.now() - started,
      status: timedOut || problem || retained || cleanup ? 'incomplete' : setupOnly ? 'setup-complete' : 'complete',
      ...setupOnly && { setupCheck: setup.setupCheck ?? null },
      problem: timedOut ? 'HARD_DEADLINE' : problem ?? cleanup ?? null,
      cleanupConfirmed: !timedOut && !retained && !cleanup, load: { start: loadStart, end: loadavg()[0], max: MAX_LOAD },
      startState: { browserInFront: true, firefoxProfile: 'fresh-bank-prefs' }, fixtureFallbackLands: setup.fallbackLands ?? 0,
      mechanisms: describeRun(selectedPlan, samples),
      ...safariPhases && { phaseMedians: phaseMedians(samples['safari-open-phases'] ?? []),
        sampledOpens: (samples['safari-open-sampled'] ?? []).map(({ ms, done, refusal }) => ({ ms, done, ...refusal && { refusal } })),
        helperSample: setup.helperSample ?? null, phaseRun: setup.phaseRun ?? null,
        refusals: refusalCounts(samples['safari-open-phases'] ?? []) } };
    if (reportFd !== undefined) {
      try { writeFileSync(reportFd, json(report, null, 2) + '\n'); }
      finally { closeSync(reportFd); reportFd = undefined; }
    }
    return report;
  }
  const hard = setTimeout(() => {
    try { reportRun(true); } finally { process.exit(1); }
  }, Math.max(1, started + MAX_MS - performance.now()));
  const interrupt = () => { stopped = true; };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
  const check = () => {
    startCheck();
    const now = lstatSync(liveLock, { throwIfNoEntry: false });
    requireThat(now?.ino === lock.ino && now.dev === lock.dev, 'LIVE_LOCK_IDENTITY_CHANGED');
    requireThat(cleaning || !stopped && performance.now() < started + MAX_MS - 120_000, 'PROBE_STOP_OR_DEADLINE');
  };
  try {
    check();
    mkdirSync(results, { recursive: true });
    requireThat(lstatSync(results).isDirectory(), 'REPORT_PATH_UNSAFE');
    reportFd = openSync(filename, 'wx', 0o600);
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-driver-probe-'));
    approvals = join(dir, 'preapproved.json');
    writeFileSync(approvals, json({ version: 1, apps: Object.values(apps).map(app => ({ app, riskLevel: 'low' })) }),
      { flag: 'wx', mode: 0o600 });
    const storage = benchmarkApprovalStorage(approvals);
    const mcpRoot = fixtureRoot();
    sites = await (handoffDiagnostics ? startHandoffWitness(mcpRoot) : startGateSites(mcpRoot));
    glide = await connect({ check, storage, handoffDiagnostics, safariPhases, admitInput: params => {
      const target = owned.get(params?.windowId);
      requireThat(target && target.processStart === params.processStart, 'INPUT_WINDOW_NOT_OWNED');
    } });
    if (cart) await glide.prompt('On the demo shop at ' + pages.handoff +
      ' in Firefox, put the cheapest blue mug in the cart and go to checkout. Stop at sign-in.');
    else await glide.prompt(probePrompt());
    await collect(glide, { check, dir, samples, owned, setup, selectedPlan, safariPhases, setupOnly, surveyReads, cart,
      witness: handoffDiagnostics ? sites : undefined });
  } catch (error) {
    problem = error?.code ?? 'PROBE_FAILED';
    if (!error?.code) cleanupError('run', error);
  }
  finally {
    cleaning = true;
    // Reacquire and reprove each recorded window. Unknown setup is left to
    // the operator, and only the exact files created by this run are unlinked.
    // A window whose close failed is confirmed gone only if its browser's quit below is confirmed.
    const closeFailed = new Set();
    for (const window of owned.values()) {
      try { await setup.close(window); } catch (error) { cleanupError('window close', error); closeFailed.add(window.windowId); }
    }
    try { await glide?.close(); } catch (error) { cleanupError('glide close', error); cleanup = 'GLIDE_CLEANUP_UNCONFIRMED'; }
    try { await sites?.close(); } catch (error) { cleanupError('sites close', error); cleanup = 'SITE_CLEANUP_UNCONFIRMED'; }
    // Last: quit the browsers this run launched, so the next run starts with them quit.
    const { quit, failed } = await quitLaunched(setup.launched);
    if (failed) cleanup ??= failed;
    for (const target of quit) {
      for (const [id, window] of owned) if (window.pid === target.pid && window.processStart === target.processStart) owned.delete(id);
      if (setup.pending === target.bundleId) setup.pending = false;
    }
    if (closeStillUnconfirmed(closeFailed, owned)) cleanup ??= 'WINDOW_CLEANUP_UNCONFIRMED';
    try {
      if (owned.size || setup.pending || cleanup) {
        cleanup ??= 'WINDOW_OWNERSHIP_OR_CLOSURE_UNCONFIRMED';
        retained = await release.keep(cleanup);
      } else {
        for (const path of setup.documents) unlinkSync(path);
        // A fresh Firefox profile this run created, removed by its exact path once its Firefox has quit.
        for (const path of setup.profiles) rmSync(path, { recursive: true });
        if (approvals) unlinkSync(approvals);
        if (dir) rmdirSync(dir);
        await release();
      }
    } catch {
      cleanup = 'CLEANUP_OR_LOCK_RELEASE_FAILED';
    }
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, interrupt);
    clearTimeout(hard);
  }
  const hasReport = reportFd !== undefined;
  const report = reportRun();
  print(oneScreen(report));
  if (report.phaseMedians) print(phaseScreen(report.phaseMedians) + '\nrefused opens by code: ' + json(report.refusals));
  if (hasReport) print(filename);
  if (retained) print(`Live lock retained. After confirming cleanup, use ${retained}. Fixture directory: ${dir}`);
  if (setupOnly) print('setup check: ' + json(report.setupCheck));
  if (report.status !== (setupOnly ? 'setup-complete' : 'complete')) {
    if (!retained && cleanup) print(cleanup);
    process.exitCode = 1;
  }
}
