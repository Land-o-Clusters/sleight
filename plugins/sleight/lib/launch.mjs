import { createRemoteApprovals, revokeReport } from './remote-approvals.mjs';
import { watchStdioParent } from './stdio-lifetime.mjs';
import { validateLocalArguments, localTargetPolicy } from './local-tool-policy.mjs';
import { cardText } from './card-text.mjs';
export { skillRules } from './skill-rules.mjs';
// Starts the computer-use MCP server that ships with the ChatGPT desktop app.
//
// The ChatGPT app writes the server's launch config to a versioned folder,
// ~/.codex/plugins/cache/openai-bundled/unified-computer-use/<version>/.mcp.json,
// and deletes the old folder on every update. Resolving the newest folder at
// each launch keeps the registration working across those updates.
//
//   launch.mjs           run the server over stdio, through relay.mjs
//   launch.mjs --doctor  print what would run, and check it exists
//   launch.mjs setup     install the helper, open permission panes, run doctor
//   launch.mjs turbo on [--browser chrome|helium] | off | status   turbo is on by default; these are the user's controls
//   launch.mjs hand on | off | capture hidden|visible | status   the ghost hand is off by default; the user's controls
//   launch.mjs permissions [list] | revoke … | block|unblock … | sites …   what sleight may do, and where it never acts
//   launch.mjs record|replay …  turn a finished run into a script, and run it again (replay.mjs)

import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, constants, existsSync, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { CHARACTER_ROWS, characterDecision } from './hand/character-decisions.mjs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
export { SCREENSHOT_GUIDANCE_START, SCREENSHOT_GUIDANCE_END } from './screenshot-guidance.mjs';
import { readSetupRuntime } from './runtime-setup-state.mjs';
import { attachPointerPlacement } from './hand/pointer-placement.mjs';
export { attachPointerPlacement } from './hand/pointer-placement.mjs';
import { approvalStore, listPreapproved, loadPreapproved, removePreapproved, sessionPreapproved, storedApps, preapprovedDoctorLine, preapprovedTerminalsLine, preapprovedSignerName } from './preapproved.mjs';
import { settingsSealDoctorLine } from './sealed-settings.mjs';
import { createPermissionCheck } from './permissions.mjs';
import { browserDefinitions } from './direct-browser/browsers.mjs';
import { createGrantAudit } from './preapproved-audit.mjs';
import { ALLOW_FORBIDDEN_COMMAND, forbiddenTargetsAllowed, matchBlockedApp } from './blocked-apps.mjs';
import { selectWindow } from './select-window.mjs';
import { loadInstalledDocumentation } from './canonical-documentation.mjs';
import { setup, startupPlan, glideReviewNotice } from './setup.mjs';
import { handPid } from './hand/pid.mjs';
import { ActionLog, actionLogPath } from './action-outcomes.mjs';
import { answersForms, hostLabel, hostWording } from './host-label.mjs';
import { createPaymentCard } from './payment-card.mjs';
import { ownHelper, ownedHelperChildren } from './owned-helpers.mjs';
export { ownedHelperPid } from './owned-helpers.mjs';
import { codexTurnClient } from './codex-turn.mjs';
import { doctorVersionLine } from './version.mjs';
import { withLauncher } from './launcher-command.mjs';
import { parserDoctorLine } from './code-ast.mjs';
import { isMainModule } from './main-module.mjs';
import { sweepClipboardSnapshots } from './clipboard-recovery.mjs';

export function receiptOptions(env = process.env) {
  return { receipts: env.SLEIGHT_RECEIPTS === '1', stateReview: env.SLEIGHT_STATE_REVIEW === '1',
    redactReceiptTitles: env.SLEIGHT_RECEIPT_REDACT_TITLES !== '0' };
}

// SLEIGHT_OUTCOMES=1 is opt-in. SLEIGHT_ACTION_LOG names a file under
// ~/Library/Logs/sleight/, rotated at 5 MB with two old files kept.
export function outcomeOptions(env = process.env, warn = message => process.stderr.write(message + '\n')) {
  const path = actionLogPath(env.SLEIGHT_ACTION_LOG);
  // A user who set a path outside the folder would otherwise believe the log is on.
  if (env.SLEIGHT_ACTION_LOG && !path) warn('sleight: SLEIGHT_ACTION_LOG takes a file name or a path under ~/Library/Logs/sleight/; this one is ignored and the action log is off.');
  return { outcomes: env.SLEIGHT_OUTCOMES === '1', actionLog: path ? new ActionLog({ path }) : undefined };
}

function fail(message) {
  process.stderr.write(`sleight: ${message}\n`);
  process.exit(1);
}

// The helper's own opt-out of its app refusals, which only the user sets.
export const readForbiddenTargets = () => execFileSync(process.execPath, [join(LIB, 'probe-supervisor.mjs'), '--forbidden-targets'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000, killSignal: 'SIGKILL' });

const listLaunchdJobs = () => new Promise((resolve, reject) =>
  execFile(process.execPath, [join(LIB, 'probe-supervisor.mjs'), '--launchd-jobs'], { timeout: 6000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))));

// Read-only, like the turbo lines: is sleight a Codex plugin here, and is Codex's own Computer Use on beside it.
async function codexDoctor(env) {
  const { codexDoctorLines, codexStatus } = await import('./codex-host.mjs');
  try { return codexDoctorLines(codexStatus({ env })); }
  catch (err) { return ['Codex', `PROBLEM   could not read Codex's config (${err.message})`]; }
}
// Read-only too: is sleight set up in Cursor, and by which route.
async function cursorDoctor() {
  const { cursorDoctorLines, cursorStatus } = await import('./cursor-host.mjs');
  try { return cursorDoctorLines(cursorStatus()); }
  catch (err) { return ['Cursor', `PROBLEM   could not read Cursor's config (${err.message})`]; }
}
async function grokDoctor(env) {
  const { grokDoctorLines, grokStatus } = await import('./grok-host.mjs');
  try { return grokDoctorLines(grokStatus({ env })); }
  catch (err) { return ['Grok CLI', `PROBLEM   could not read Grok's config (${err.message})`]; }
}
export async function grokbotDoctor(status) {
  const { grokbotDoctorLines, grokbotSessionStatus } = await import('./grokbot-host.mjs');
  status ??= grokbotSessionStatus;
  try { return grokbotDoctorLines(await status()); }
  catch (err) { return ['Grok Bot', `PROBLEM   could not read the Grok Bot shell session (${err.message})`]; }
}

// Read-only. The doctor prints it first so it shows even when the engine checks below stop early.
async function turboDoctorLines() {
  try { const turbo = await import('./direct-browser/turbo-setup.mjs'); return turbo.doctorLines(turbo.turboDiagnosis()); }
  catch (err) { return ['turbo (direct browser path)', `PROBLEM   could not read turbo state (${err.message})`]; }
}
async function handDoctorSection() {
  try {
    const [{ handDoctorLines, handSetting }, { handHostBuilt }] = await Promise.all([import('./hand/settings.mjs'), import('./direct-browser/host.mjs')]);
    const { builtinCharacterDoctorLines } = await import('./hand/character.mjs');
    return [...handDoctorLines(handSetting(), handHostBuilt()), ...builtinCharacterDoctorLines()];
  } catch (err) { return ['ghost hand', `PROBLEM   could not read the hand's state (${err.message})`]; }
}
async function permissionsDoctorSection() {
  try {
    const lines = (await import('./permissions-command.mjs')).permissionsDoctorLines();
    return createPermissionCheck().sitesLimited() ? [...lines, ...await browserDoctorLines()] : lines;
  }
  catch (err) { return ['permissions', `PROBLEM   could not read the permissions (${err.message})`]; }
}

export function claudeModDoctorLine() {
  // Doctor has no live MCP session to attribute. State the pinned contract and
  // fallback, without claiming the installed host was probed by this command.
  return 'Claude Code mod attribution: toolu_plugin_ plus 32 lowercase hex (measured 2.1.309, 4 runs). Missing or changed IDs refuse typed approvals and turbo; approve on the Mac. Payments ask on sleight\'s card. This doctor has no live mod probe.';
}

export async function doctor({ setupPlan, toolsMissing, preparedRuntime = readSetupRuntime, platform = process.platform, exists = existsSync, windows, documentation = loadInstalledDocumentation, env = process.env, log = console.log, app = process.argv.includes('--doctor') ? process.argv[process.argv.indexOf('--doctor') + 1] : undefined, timeoutMs = 5000, startupTimeoutMs = 10000, launchctlList = listLaunchdJobs, forbiddenTargets = readForbiddenTargets, preapprovedIO, auditDirectory, seals = settingsSealDoctorLine, turbo = turboDoctorLines, hand = handDoctorSection, permissions = permissionsDoctorSection, settings = async () => [(await import('./settings-link.mjs')).settingsDoctorLine(undefined, env)], codex = codexDoctor, cursor = cursorDoctor, grok = grokDoctor, grokbot = grokbotDoctor, liveRead, runtime = options => import('./runtime-doctor.mjs').then(module => module.runtimeDoctor(options)), runtimeGroups: table } = {}) {
  let plan;
  try { plan = setupPlan ?? await startupPlan({ env, exists, platform, table, toolsMissing }); }
  catch (error) { log(error.message); return 1; }
  const startupRuntime = plan.primary;
  if (platform === 'win32') return (await import('./windows-launch.mjs')).windowsDoctor({ ...windows, log });
  if (app !== undefined && (typeof app !== 'string' || !app.trim() || app.startsWith('-'))) {
    log('usage: sleight-mcp --doctor [running app name or bundle ID]'); return 1;
  }
  let prepared;
  try { prepared = preparedRuntime(); }
  catch { log('PROBLEM   setup runtime record is unreadable. Run setup again.'); return 1; }
  if (prepared && prepared !== startupRuntime) {
    const name = value => value === 'own' ? 'Glide engine' : 'ChatGPT engine';
    const difference = `setup prepared the ${name(prepared)}, but startup selects the ${name(startupRuntime)}.`;
    if (env.SLEIGHT_RUNTIME !== undefined) {
      log(`PROBLEM   ${difference} Run setup with the same environment as startup.`);
      return 1;
    }
    log(withLauncher(`note      ${difference} Run sleight-mcp setup to prepare the selected runtime.`));
  }
  log(doctorVersionLine());
  if (startupRuntime === 'own') glideReviewNotice(env, log);
  log(preapprovedDoctorLine(preapprovedIO));
  const terminals = preapprovedTerminalsLine(preapprovedIO);
  if (terminals) log(terminals);
  const runtimeState = await runtime({ env, platform, exists, table, plan });
  for (const line of runtimeState.lines) if (line !== setupPlan?.notice) log(line);
  // A routed session also starts Glide for the groups the table gives it, so the doctor checks both runtimes.
  // An unreadable table keeps every group on the ChatGPT engine, and the doctor still reports it as a problem.
  let glideReady = !plan.problem;
  if (plan.routed) {
    const glide = await runtime({ env: { ...env, SLEIGHT_RUNTIME: 'own' }, platform, exists, table });
    for (const line of glide.lines) log(line);
    glideReady = glide.ok;
    if (!glideReady) log(`PROBLEM   Glide serves ${Object.keys(plan.groups).filter(id => plan.groups[id] === 'own').join(', ')} but is not ready. Run setup again.`);
  }
  if (startupRuntime && runtimeState.selected !== startupRuntime) {
    log(`PROBLEM   startup would select ${startupRuntime === 'own' ? 'Glide' : 'engine'}, but the doctor reports ${runtimeState.selected === 'own' ? 'Glide' : runtimeState.selected}. Run setup with the same environment as startup.`);
    return 1;
  }
  for (const line of await turbo()) log(line);
  for (const line of await hand()) log(line);
  for (const line of await permissions()) log(line);
  for (const line of await settings()) log(line);
  for (const line of await codex(env)) log(line);
  for (const line of await cursor()) log(line);
  for (const line of await grok(env)) log(line);
  for (const line of await grokbot()) log(line);
  // Only the ChatGPT engine path needs its installed-bundle checks and live read.
  const allowed = forbiddenTargetsAllowed(forbiddenTargets);
  const glideApps = 'Glide apps  terminals ' + (allowed ? 'ask for approval with a warning' : 'refused') +
    '; ChatGPT, Codex and Atlas use the per-app approval card';
  if (runtimeState.selected !== 'engine') {
    if (runtimeState.selected === 'own') log(glideApps);
    log(claudeModDoctorLine());
    log(seals()); return runtimeState.ok ? 0 : 1;
  }
  log(claudeModDoctorLine());
  log(seals());
  try {
    documentation({ app: env.SLEIGHT_CHATGPT_APP || '/Applications/ChatGPT.app' });
    log('engine docs validated against the installed bundle');
  } catch {
    log("WARNING: engine docs couldn't be validated and are not being promoted. Documentation deferral, replay and deduplication are unavailable until the bundle is readable and the engine restarts.");
  }
  const { resolveServer, probeSurfaces, unwrappedLaunch, engineLaunchPaths, setupCommand, probeHelper, staleHelperJobs } =
    await loadLegacyEngine();
  const s = resolveServer(env);
  if (s.error) { log(`sleight: ${s.error}`); return 1; }
  await probeSurfaces(s, env);
  // Only Node launches need a script and option files.
  const launch = unwrappedLaunch(s.command, s.args);
  const launchPaths = launch.nodeRepl ? undefined : engineLaunchPaths(launch.args);
  const checks = [
    ...launch.wrapper ? [['shell', s.command]] : [],
    ...launch.nodeRepl ? [] : [['node', launch.runtime], ['server script', launchPaths.script],
      ...launchPaths.optionFiles.map(path => ['server file', path])],
    ['node_repl', launch.nodeRepl ? launch.runtime : s.env.CUA_REPL_NODE_REPL_PATH],
    ['computer-use helper', s.env.SKY_CUA_SERVICE_PATH],
  ];
  log(`Codex computer-use ${s.version}`);
  if (s.configVersion) log(`config version  ${s.configVersion} (installed ChatGPT app: ${s.version})`);
  if (s.appVersionUnreadable) log(`WARNING: ChatGPT app version is unreadable; using configured version ${s.version}.`);
  log(`config    ${s.configPath}`);
  log(`surfaces  ${s.env.CUA_REPL_ENABLED_SURFACES}`);
  if (launch.wrapper) log(`launch    ${s.command} exec wrapper (exports ${launch.wrapper.exports.join(', ')})`);
  log(`refused apps  ${allowed ? 'allowed through the engine (ComputerUseAllowForbiddenTargets is on)' : `refused by the engine (the user can run ${ALLOW_FORBIDDEN_COMMAND})`}`);
  log(glideApps);
  let ok = true;
  if (s.command === '/bin/sh' && !launch.wrapper) { ok = false; log('MISSING   engine launch: /bin/sh with an unrecognized wrapper'); }
  for (const [label, path] of checks) {
    const found = Boolean(path) && existsSync(path);
    ok &&= found;
    log(`${found ? 'ok     ' : 'MISSING'}   ${label}: ${path ?? '(not set)'}`);
  }
  if (!ok) { log(`Run ${setupCommand()} to install the helper and grant its permissions.`); return 1; }
  log(parserDoctorLine());
  let preapproved, grantAudit;
  if (app !== undefined) {
    preapproved = sessionPreapproved({ load: () => loadPreapproved(preapprovedIO), live: apps => apps }).preapproved;
    grantAudit = preapproved.size ? createGrantAudit(auditDirectory) : undefined;
  }
  let probe;
  try { probe = await (liveRead === undefined ? probeHelper : liveRead)(s, { app, preapproved, grantAudit, timeoutMs, startupTimeoutMs }); }
  catch (err) { log(`live read cleanup FAILED: ${err.message}`); return 1; }
  if (probe.ok || probe.inventoryOk) log('live read ok (helper inventory)');
  if (probe.appRead) {
    const read = probe.appRead;
    log(read.status === 'skipped' ? `app read skipped (${app}): ${read.reason}`
      : `app read ${read.status === 'ok' ? 'ok' : 'FAILED'} (${app}): ${read.ms} ms, window header: ${read.hasWindowHeader ? 'yes' : 'no'}${read.error ? `; ${read.error}` : ''}`);
    return probe.ok && glideReady ? 0 : 1;
  }
  if (probe.ok) return glideReady ? 0 : 1;
  log(`live read FAILED: ${probe.error}`);
  const setupHint = `Run ${setupCommand()} to install the helper and grant its permissions.`;
  if (/startup request failed/i.test(probe.error)) {
    const jobs = staleHelperJobs(await launchctlList().catch(() => ''));
    log(jobs.length
      ? `macOS won't relaunch the helper while launchd keeps its old job. This clears it without restarting ChatGPT:\n${jobs.map(j => `  launchctl remove ${j}`).join('\n')}`
      : `macOS refused to launch the helper. ${setupHint}`);
  } else if (!probe.stuck) log(setupHint);
  if (probe.stuck) log('SkyComputerUseService helper appears stuck. Stop retrying. The user needs to restart ChatGPT; this ends their Codex sessions. Never quit or restart ChatGPT automatically.');
  return 1;
}

// Which apps are web browsers, for site limits on the engine path: the apps LaunchServices lists for https (web-browsers.js),
// joined with the browsers below, so a short or wrong answer never clears a real browser. Asked in the background, at
// startup when permissions.json already has site limits (ask) or else the first time a check needs it. Answers: true or
// false; undefined while the ask is pending, when an action without a proven site is refused; null when the ask failed or
// came back empty, or the window has no bundle id, when the relay judges the window by whether its read shows web content.
// A failed ask is repeated after 5 minutes.
const KNOWN_BROWSERS = new Set([...browserDefinitions('/', '/').map(browser => browser.bundleId), 'com.apple.Safari', 'com.apple.SafariTechnologyPreview',
  'org.mozilla.firefox', 'org.mozilla.firefoxdeveloperedition', 'org.mozilla.nightly', 'company.thebrowser.Browser', 'com.operasoftware.Opera',
  'com.openai.atlas', 'com.kagi.kagimacOS', 'app.zen-browser.zen', 'com.duckduckgo.macos.browser'].map(id => id.toLowerCase()));
const BROWSER_RETRY_MS = 300000;
const browserIds = result => result?.ok === true && Array.isArray(result.ids) ? result.ids.filter(id => typeof id === 'string' && id) : [];
export function webBrowserCheck(run = runScript, now = Date.now) {
  let ids, pending = false, failedAt;
  const ask = () => {
    if (ids || pending || failedAt !== undefined && now() - failedAt < BROWSER_RETRY_MS) return;
    pending = true;
    Promise.resolve().then(() => run('web-browsers.js', {})).then(result => {
      const found = browserIds(result);
      if (found.length) { ids = new Set(found.map(id => id.toLowerCase())); failedAt = undefined; } else failedAt = now();
    }, () => { failedAt = now(); }).finally(() => { pending = false; });
  };
  const check = appId => {
    if (!ids) ask();
    if (typeof appId !== 'string' || !appId) return null;
    const id = appId.toLowerCase();
    if (KNOWN_BROWSERS.has(id) || ids?.has(id)) return true;
    return ids ? false : failedAt !== undefined ? null : undefined;
  };
  return Object.assign(check, { ask, failed: () => !ids && failedAt !== undefined });
}
// The doctor's line for that lookup, shown while site limits exist.
export async function browserDoctorLines(run = runScript) {
  let found = [];
  try { found = browserIds(await run('web-browsers.js', {})); } catch {}
  return found.length ? [`ok        browsers: ${found.length} apps open https links`]
    : ["PROBLEM   sleight couldn't list your browsers, so site limits on the engine path hold for known browsers and for windows that show web content",
      '          a session asks again every 5 minutes'];
}

// SLEIGHT_TRACE=1 logs every relayed message to
// ~/Library/Logs/sleight/trace-<pid>.jsonl; any other value is used as the
// directory. Long strings (screenshots, UI state) are cut to 300 characters, or to
// SLEIGHT_TRACE_CUT. Claude's code, which the relay records only with SLEIGHT_TRACE_CODE=1
// and caps itself, is kept whole: cut at 300, it lost the end of every batch (2026-10-10).
function traceTo(setting, limit) {
  const defaultDir = join(homedir(), 'Library', 'Logs', 'sleight');
  const dir = setting === '1' ? defaultDir : setting;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const directory = lstatSync(dir);
  if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid())
    throw Error('Unsafe trace directory');
  // Tighten only the owned directory we checked, never a symlink target swapped in before chmod.
  const directoryFd = openSync(dir, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(directoryFd);
    if (!opened.isDirectory() || opened.uid !== process.getuid() || opened.dev !== directory.dev || opened.ino !== directory.ino)
      throw Error('Unsafe trace directory');
    if ((opened.mode & 0o777) !== 0o700) {
      if (dir !== defaultDir) throw Error('Unsafe trace directory');
      fchmodSync(directoryFd, 0o700);
    }
    const tightened = fstatSync(directoryFd), current = lstatSync(dir);
    if ((tightened.mode & 0o777) !== 0o700 || current.isSymbolicLink() || current.dev !== opened.dev || current.ino !== opened.ino)
      throw Error('Unsafe trace directory');
  } finally { closeSync(directoryFd); }
  const file = join(dir, `trace-${process.pid}.jsonl`);
  const created = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let identity;
  try { identity = fstatSync(created); } finally { closeSync(created); }
  process.stderr.write(`sleight: tracing to ${file}\n`);
  const max = /^[1-9]\d*$/.test(limit ?? '') ? Number(limit) : 300;
  const cut = keep => (key, value) =>
    typeof value === 'string' && value.length > max && !(keep && key === 'code') ? `${value.slice(0, max)}…(${value.length})` : value;
  // Only the private character rows rotate. Ordinary relay diagnostics
  // remain append-only. The ordinal orders slots after the first wrap.
  const slots = [], width = 768;
  let ordinal = 0;
  return (direction, msg) => {
    const character = direction === 'character', slot = ordinal % CHARACTER_ROWS;
    const fd = openSync(file, constants.O_WRONLY | (character ? 0 : constants.O_APPEND) | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.uid !== process.getuid() || (opened.mode & 0o777) !== 0o600 ||
          opened.dev !== identity.dev || opened.ino !== identity.ino) throw Error('Unsafe trace file');
      if (character) {
        const data = JSON.stringify({ t: new Date().toISOString(), direction, ordinal, msg: characterDecision(msg) });
        const position = slots[slot] ?? opened.size;
        // The fixed projection is ASCII. Refuse growth into the next slot.
        if (Buffer.byteLength(data) >= width || (slots[slot] !== undefined && position + width > opened.size)) return;
        const bytes = Buffer.from(data.padEnd(width - 1) + '\n');
        if (writeSync(fd, bytes, 0, width, position) !== width) throw Error('Incomplete character receipt');
        slots[slot] = position; ordinal++;
      } else appendFileSync(fd, JSON.stringify({ t: new Date().toISOString(), direction, msg }, cut(['call-received', 'write-code'].includes(direction))) + '\n');
    } finally { closeSync(fd); }
  };
}

export function approvalLogging(preapproved, env = process.env, auditDirectory) {
  let trace;
  if (env.SLEIGHT_TRACE) {
    try { trace = traceTo(env.SLEIGHT_TRACE, env.SLEIGHT_TRACE_CUT); }
    catch { process.stderr.write('sleight: tracing disabled; continuing without tracing.\n'); }
  }
  return {
    trace,
    grantAudit: preapproved.size ? createGrantAudit(auditDirectory) : undefined,
  };
}

// Asks about an app approval with sleight's own prompt (ask.js). The desktop
// app's Code tab (Claude 2.19675.0, 2026-10-03) declines MCP form prompts
// without showing them, so under it the relay asks this way instead. The
// prompt gives up (cancel) after five minutes; the engine waits that long.
const LIB = dirname(fileURLToPath(import.meta.url));

// 'always' keeps every payment confirmation. 'never' (the user's own opt-out, an MCP-server env var the model and pages cannot set) drops the
// one confirmation for a payment the user's message asked for. Anything else, unset included, is 'requested'. Exact match, as for 'always'.
export function paymentConfirmationSetting(env = process.env) {
  const value = env.SLEIGHT_CONFIRM_PAYMENTS;
  return value === 'always' || value === 'never' ? value : 'requested';
}

const ICON = join(LIB, '..', 'assets', 'icon.png');
const ASK_SECONDS = 300;
const pendingDrags = new Set();
let helpersClosing = false;
let helperTrace;
const closeHelper = child => new Promise(resolve => {
  const force = setTimeout(() => child.kill('SIGKILL'), 2000);
  child.once('close', () => { clearTimeout(force); resolve(); });
  child.kill('SIGTERM');
});
export async function stopHelpers() {
  helpersClosing = true;
  await Promise.all(ownedHelperChildren().map(closeHelper));
  // A cancelled drag may start its restoration helper after the child snapshot.
  // The whole operation owns that cleanup, so drain it before the launcher exits.
  await Promise.allSettled([...pendingDrags]);
}
export function resumeHelpers() {
  if (ownedHelperChildren().length || pendingDrags.size) throw new Error('Owned helpers are not collected.');
  helpersClosing = false;
}

export { hostWording } from './host-label.mjs';

export function wordForHost(message, wording) {
  if (typeof message !== 'string' || wording?.claudeCode !== false) return message;
  return message.replace(/^Allow Claude to /, `Allow ${wording.host || 'this agent'} to `);
}

// Glide's questions (mac-driver/launch-approval.mjs) also name a file to open, and the folder an app would start from.
const quoted = String.raw`("(?:[^"\\]|\\.)*")`;
const glideQuestion = new RegExp(String.raw`^Allow Computer Use (?:to use ${quoted}|in ${quoted} to open ${quoted})(?: at ${quoted})?\?$`);

// Shared by ask.js and the consent host's guarded shell card.
export function approvalCardText(message, sessionScoped, options = {}) {
  // The engine asks 'Allow Computer Use to use "App"?'; sleight's own tools ask in plain words.
  // Names come from the app or the model: line breaks stay escaped, invisible and direction characters get escaped.
  const glide = glideQuestion.exec(message)?.slice(1).map(part => part && cardText(part.slice(1, -1).replace(/\\(["\\])/g, '$1')));
  const [file, path] = glide?.slice(2) ?? [];
  const app = glide ? glide[0] ?? glide[1] : /^Allow Computer Use to use "(.+)"\?$/.exec(message)?.[1];
  const claudeCode = options.claudeCode !== false;
  const who = claudeCode ? 'Claude' : (options.host || 'this agent');
  const actor = claudeCode ? 'Claude' : (options.host || 'The agent');
  const session = claudeCode ? 'this Claude session' : (options.host ? `this ${options.host} session` : 'this sleight server session');
  const duration = options.browserWorker ? 'Allow lasts until this browser worker closes. The script launcher closes it after one plan.'
    : options.thread ? 'Allow lasts for this thread.' : `Allow lasts until ${session} ends.`;
  const scope = !sessionScoped ? 'once' : options.thread ? 'thread' : 'session'; // ask.js names the button from it
  const panel = options.panel ?? (claudeCode ? 'claude-code' : 'generic');
  // The folder and the file each get their own line. A name can't hold a line break here, so it can't pass for either.
  const question = app ? `Allow ${who} to ${file ? 'open a file in' : 'use'} ${app}?` + (path ? `\nApp: ${path}` : '') + (file ? `\nFile: ${file}` : '')
    : wordForHost(message, { claudeCode, host: options.host });
  const review = options?.kind === 'review';
  const flow = options?.kind === 'flow';
  let detail = flow ? options.detail : review ? `${options.detail}\n\nUndo restores the saved copy. A capped preview is shown above. Reopen it in the app afterward. Later leaves the decision pending.` : (app ? `${actor} can then click and type in ${app} in the background. ` : '') +
    (sessionScoped ? duration + (options?.always ? ' Always allow adds it to your pre-approved list.' : '') : 'It asks again next time.');
  if (typeof options.appWarning === 'string' && options.appWarning) detail += '\n' + options.appWarning;
  return { question, detail, panel, scope, mode: flow ? 'flow' : review ? 'review' : 'approval' };
}

export function askWithDialog(message, sessionScoped, options = {}, launch = execFile) {
  // JXA has no hardware-origin input guard. It grants only session/once approvals; reviews stay pending.
  // An already withdrawn card never shows a dialog.
  if (helpersClosing || options.kind === 'review' || options.signal?.aborted) return Promise.resolve('cancel');
  const { question, detail, panel, scope, mode } = approvalCardText(message, sessionScoped, { ...options, always: false });
  const args = ['-l', 'JavaScript', join(LIB, 'ask.js'), question, detail, ICON, String(ASK_SECONDS), mode, panel,
    '', scope];
  return new Promise((resolve, reject) => {
    // A withdrawn card (options.signal) closes its dialog and grants nothing.
    let withdrawn = false, settled = false;
    const withdraw = () => { if (settled || withdrawn) return; withdrawn = true; closeHelper(child); };
    const child = ownHelper(launch('/usr/bin/osascript', args, (err, stdout, stderr) => {
      settled = true; options.signal?.removeEventListener('abort', withdraw);
      if (withdrawn) return resolve('cancel');
      const answer = stdout.trim();
      if (!err && answer === 'always') return resolve('decline');
      if (!err && ['accept', 'decline', 'cancel'].includes(answer)) return resolve(answer);
      // Logged, so a broken prompt doesn't pass for a decline.
      process.stderr.write(`sleight: approval prompt failed: ${stderr || err?.message || answer}\n`);
      reject(Object.assign(new Error("The approval prompt couldn't be shown. The user made no decision. Stop and tell them."), { code: 'SLEIGHT_PROMPT_UNAVAILABLE' }));
    }));
    if (!settled) options.signal?.addEventListener('abort', withdraw, { once: true });
  });
}
Object.assign(askWithDialog, { allowsAlways: false, allowsReview: false });

import { localToolDefinitions } from './tool-definitions.mjs';
export { localToolDefinitions, HOVER_TOOL, OPEN_FILE_TOOL } from './tool-definitions.mjs';

const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// Apps whose job is to run, install or unpack what they open, refused whatever file they get.
const LAUNCHER_BUNDLES = new Set(['org.python.pythonlauncher', 'com.apple.jarlauncher', 'com.apple.installer',
  'com.apple.archiveutility', 'com.apple.scriptmenuapp', 'com.apple.automator.runner', 'com.apple.shortcuts',
  'com.apple.systemevents', 'com.apple.applescriptutility']);
// Files that run code when the right app opens them, refused whatever app is named.
const RUNNABLE = /\.(?:command|tool|sh|bash|zsh|csh|ksh|fish|py|pyc|pyw|rb|pl|php|js|mjs|jar|app|pkg|mpkg|dmg|scpt|scptd|applescript|workflow|action|shortcut|terminal|osax|plugin|kext|so|dylib)$/i;
// LaunchServices' answer for an app name or bundle ID: its real bundle ID, or '' when no app matches.
export const resolveAppId = name => new Promise(resolve => execFile(process.execPath, [join(LIB, 'probe-supervisor.mjs'), '--resolve-app', name],
  { timeout: 11000 }, (err, stdout) => resolve(err ? '' : String(stdout).trim())));
const runOpen = (file, argv) => new Promise((resolve, reject) =>
  execFile(file, argv, { timeout: 15000 }, err => (err ? reject(err) : resolve())));
// Only evidence decides these words. "didn't open" needs proof that nothing went out: a refusal before the dispatch or the
// helper's own not-sent, and no launch that already carried the document. macOS is named only when `open` ran and refused.
function openFailure(err, raw, app) {
  const why = String(err.message || err).split('\n')[0];
  if (err.whole) return why;
  if (err.delivery === 'not-sent' && err.documentSent !== true) return `sleight didn't open ${raw} in ${app}: ${why}`;
  if (Number.isInteger(err.code) && err.killed === false) return `macOS couldn't open ${raw} in ${app}: ${why}`;
  // A second request that never went out says "Nothing was sent.", but the launch before it took the file along.
  return `sleight couldn't confirm that ${raw} opened in ${app}, so it may be open: ${why.replace(' Nothing was sent.', '')}`;
}
// Refuses what would run code or reach outside the app: a path or .app as the app, an app that
// doesn't resolve, the apps the engine refuses (terminals and OpenAI's apps), launchers, script and
// executable files, relative paths, and anything but an existing regular file. The open goes to the
// resolved bundle ID, so the app checked is the app that opens the file.
// blocked(bundleId, app) is the user's line for an app they blocked (permissions.mjs), checked once the name resolves, so a
// block by bundle id holds whatever name Claude used and whether or not the app runs.
export async function openDocument(args, { exec = runOpen, resolve = resolveAppId, home = homedir(),
  fast = false, glide = false, allowForbidden = false, bundleId: preparedId, current = () => {}, openedFiles, target, blocked = () => undefined,
  hasDocument = async (appId, path) => {
    const result = await runScript('open-file-window.js', { appId, path });
    return result.ok === true && result.matches === true;
  } } = {}) {
  const app = String(args.app ?? '').trim();
  const raw = String(args.path ?? '');
  const path = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
  if (!app || app.includes('/') || /\.app$/i.test(app)) return text('open_file needs an app name or bundle ID, not a path.', true);
  if (!isAbsolute(path)) return text('open_file needs an absolute path or one starting with ~/.', true);
  if (RUNNABLE.test(path)) return text(`open_file doesn't open scripts, apps or installers (${raw}).`, true);
  let info;
  try { info = lstatSync(path); } catch { return text(`No file at ${raw}.`, true); }
  // sleight's own settings (permissions.json, the always list, turbo's switch) change only by the user's hand, so no app
  // opens them for Claude to edit. The real path decides, so a link elsewhere doesn't get around it.
  let actual = path;
  try { actual = realpathSync(path); } catch {}
  if ([path, actual].some(value => /\/library\/application support\/sleight(?:\/|$)/i.test(value.normalize('NFC')))) {
    return text("open_file doesn't open sleight's own settings files; only the user changes them.", true);
  }
  if (!info.isFile()) return text(`${raw} isn't a regular file.`, true);
  if (info.mode & 0o111) return text(`open_file doesn't open executable files (${raw}).`, true);
  let bundleId;
  try { bundleId = await (preparedId ?? resolve(app)); }
  catch (error) { return text(`sleight couldn't look up ${app}, so it didn't open ${raw}: ${String(error?.message || error).split('\n')[0]}`, true); }
  if (!BUNDLE_ID.test(bundleId)) return text(`macOS has no app named ${app}.`, true);
  const refusal = blocked(bundleId, app);
  if (refusal) return text(refusal, true);
  const forbidden = glide ? localTargetPolicy('open_file', args, { app, appId: bundleId }, allowForbidden, { glide }).refusal
    : matchBlockedApp(app, bundleId);
  if (forbidden || LAUNCHER_BUNDLES.has(bundleId.toLowerCase())) return text(neverLine(app), true);
  current();
  const started = Date.now(), key = JSON.stringify([bundleId, path]);
  let present = false, lazy = false;
  if (fast && target?.appId === bundleId) {
    // The app runs, so the engine read that follows decides: the relay opens the file and reads again only
    // when the window it gets back isn't this file (the osascript probe cost 150 to 200 ms, 2026-10-18). A
    // file changed since the last open still opens now.
    try {
      const lastOpened = openedFiles?.get(key), latest = lstatSync(path);
      lazy = present = latest.isFile() && latest.mtimeMs === info.mtimeMs &&
        (lastOpened === undefined || latest.mtimeMs <= lastOpened);
    } catch { lazy = present = false; }
  } else if (fast) {
    let timer;
    try {
      present = await Promise.race([
        Promise.resolve().then(() => { current(); return hasDocument(bundleId, path); }),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 1000); }),
      ]) === true;
      // A visible window for this exact file URL needs no `open -g` (150 to 200 ms, 2026-10-17), as the skill
      // has Claude acquire an already-open document. The open still runs when the file changed during this
      // call or since this session last opened it.
      const lastOpened = openedFiles?.get(key), latest = lstatSync(path);
      lazy = present = present && latest.isFile() && latest.mtimeMs === info.mtimeMs &&
        (lastOpened === undefined || latest.mtimeMs <= lastOpened);
    } catch { present = false; }
    finally { clearTimeout(timer); }
  }
  current();
  try { if (!present) await exec('/usr/bin/open', ['-g', '-b', bundleId, path]); }
  catch (err) { return text(openFailure(err, raw, app), true); }
  if (!present) openedFiles?.set(key, started);
  // The relay checks the window it reads next against this path (or its real path, /tmp being /private/tmp).
  let real = path;
  try { real = realpathSync(path); } catch { /* The open already ran; the plain path still names the file. */ }
  return { ...text(`Opened ${raw} in ${app} in the background.`),
    _meta: { 'sleight/openedApp': bundleId, 'sleight/openedFile': { path, real, size: info.size, ...(lazy ? { lazy } : {}) } } };
}

// The relay's follow-up when a running app's window wasn't showing the file: the same background open.
export async function reopenDocument(bundleId, path, { exec = runOpen, openedFiles } = {}) {
  const started = Date.now();
  await exec('/usr/bin/open', ['-g', '-b', bundleId, path]);
  openedFiles?.set(JSON.stringify([bundleId, path]), started);
}

// Apps open_file never opens a file in, whatever the person answers, so it doesn't ask about them.
const neverLine = app => `open_file doesn't open files in ${app}, which runs or installs what it opens or isn't driven by sleight.`;
const neverOpens = (app, bundleId = '') => matchBlockedApp(app, bundleId) || LAUNCHER_BUNDLES.has(bundleId.toLowerCase()) ? neverLine(app) : undefined;
// grant: the relay writes the bundle ID here that the yes is for. A helper that finds the app by name may then act on that app
// only. open_file opens by the ID itself.
const approveOpenFile = (args, approve, appId) => approve(['open_file', args.app],
  `Allow Claude to open files in ${args.app}? They open in the background.`, ...appId === undefined ? [] : [{ appId, grant: {} }]);

export function prepareOpenFile(args, approve, { resolve = resolveAppId, openedFiles, blocked } = {}) {
  let approval;
  const bundleId = Promise.resolve().then(() => resolve(String(args.app ?? '').trim())).catch(() => '');
  return {
    openedFiles,
    bundleId,
    // Resolution can overlap target lookup; approval starts only when the caller is ready. A blocked app is never asked about.
    get approval() {
      return approval ??= (blocked ? bundleId.then(id => BUNDLE_ID.test(id) && blocked(id, args.app) || neverOpens(args.app, id)) : Promise.resolve(neverOpens(args.app)))
        .then(refused => refused ? false : approveOpenFile(args, approve, bundleId));
    },
  };
}


export function runScript(script, request, options = {}) {
  // Tests pass a stand-in for execFile directly; the drag cleanup path passes { cleanup: true }.
  const { cleanup = false, run = execFile, trace = helperTrace, placeHand, scriptRoot = LIB } =
    typeof options === 'function' ? { run: options } : options;
  if (helpersClosing && !cleanup) return Promise.resolve({ ok: false, error: 'sleight session is closing' });
  // Base64 PNGs from ordinary app windows can exceed execFile's 1 MiB default.
  // The ghost hand stops waiting for locate.js after 2 s; a stalled AX app must not leave osascripts running.
  const execOptions = { timeout: script === 'open-file-window.js' ? 1000 : script === 'hand/locate.js' ? 2500 : cleanup ? 3000 :
    script === 'remote-approvals.js' ? (request.operation === 'catalog' ? 30000 : request.operation === 'consent-host' ? 750 : 1500) :
      script === 'stuck-escape.js' ? 5000 : 30000,
    ...(script === 'hover.js' ? { maxBuffer: 16 * 1024 * 1024 } : {}) };
  if (script === 'drag.js') request = { ...request, deadline: Date.now() + execOptions.timeout,
    dp2: process.env.SLEIGHT_DP2 !== '0', trace: !!process.env.SLEIGHT_TRACE };
  // Their cover checks skip the ghost hand's panel by this pid, which only the launcher sets: a pid
  // in the call could exempt a window that really covers the point.
  if (script === 'drag.js' || script === 'hover.js') {
    const { handPid: _, ...rest } = request;
    request = handPid() ? { ...rest, handPid: handPid() } : rest;
  }
  return new Promise(resolve => {
    let child, detachPlacement;
    const placement = placeHand && ['drag.js', 'hover.js'].includes(script);
    const token = placement ? randomUUID().replaceAll('-', '') : undefined;
    const path = join(scriptRoot, script);
    const args = placement ? [join(LIB, 'hand/pointer-placement.js'), path, JSON.stringify(request), token] : [path, JSON.stringify(request)];
    child = ownHelper(run('/usr/bin/osascript', ['-l', 'JavaScript', ...args], execOptions, (err, stdout, stderr) => {
      detachPlacement?.();
      const diagnostic = String(stderr ?? '').split('\n').filter(line => {
        if (placement && (line.startsWith('sleight-place ') || line.startsWith('sleight-place-timeout '))) return false;
        if (script !== 'drag.js' || !line.startsWith('sleight-drag-phase ')) return true;
        if (request.trace) try {
          const { phase, edge, monoMs } = JSON.parse(line.slice('sleight-drag-phase '.length));
          if (['ax-move', 'raise', 'settle', 'posted-press'].includes(phase) && ['start', 'end'].includes(edge) &&
              Number.isFinite(monoMs) && monoMs >= 0) trace?.('drag-phase', { phase, edge, monoMs, helperPid: child?.pid });
        } catch {}
        return false;
      }).join('\n').trim();
      try {
        resolve(JSON.parse(stdout));
      } catch {
        // A killed child prints nothing, and execFile's message is only the command line
        // (chess-drag, 2026-10-09). Say what happened instead.
        const timedOut = err?.killed && !diagnostic;
        resolve({ ok: false, timedOut: !!timedOut, error: timedOut
          ? `${script} timed out after ${execOptions.timeout / 1000} s and was stopped; whether it pressed anything is unknown. Read the window again before acting`
          : diagnostic || err?.message || 'no output' });
      }
    }));
    if (placement) detachPlacement = attachPointerPlacement(child, { token, ...placeHand });
  });
}

const text = (value, isError) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }], ...(isError ? { isError: true } : {}) });

async function performDrag(args, runLocal, afterDrag, onDrag, glide) {
  const focus = await runLocal('drag-focus.js', { op: 'capture', app: args.app });
  if (!focus.ok) return text(focus.error, true);
  let result, dragTimedOut = false, dragRefused = false;
  try {
    result = await runLocal('drag.js', args);
  }
  catch (e) { dragRefused = e.refused === true; result = { ok: false, error: String(e.message || e) }; }
  finally {
    // Copy-and-Paste advice follows the drag's own timeout, not a focus restore timing out after a drag that worked.
    dragTimedOut = !result?.ok && (!!result?.timedOut || /timed out/i.test(result?.error ?? ''));
    // A completed background or Accessibility attempt never owned focus, including lost text.
    // Unknown child termination retains the existing guarded timeout cleanup.
    if (!dragRefused && !['background', 'accessibility', 'none'].includes(result?.path)) {
      if (!result?.path) {
        // The child ended without reporting (a timeout or a crash), maybe mid-press.
        try {
          const released = await runLocal('drag-focus.js', { op: 'release' }, { cleanup: true });
          if (released?.released) result = { ...result, ok: false, error: [result?.error, 'a posted mouse button was still down, so sleight released it'].filter(Boolean).join('; ') };
        } catch {}
      }
      try {
        const restored = await runLocal('drag-focus.js', { ...focus, op: 'restore' }, { cleanup: true });
        if (!restored.ok) throw new Error(restored.error);
      } catch (e) {
        result = { ...result, ok: false, error: [result?.error, `Focus restoration failed: ${e.message || e}`].filter(Boolean).join('; ') };
      }
    }
  }
  if (!result.ok && dragTimedOut) {
    result = { ...result, error: `${result.error}; for files, use Copy and then the app's Move command; for list items, Cut and Paste` };
  }
  const { ok, _sleightHand, ...rest } = result;
  if (glide && args.from === 'the current text selection') rest.format = 'plain text';
  // Resolved points are private renderer metadata, never a tool result or text endpoint.
  if (ok && _sleightHand) try { onDrag?.(_sleightHand); } catch {}
  const reply = text(rest, !ok);
  if (result.textChanged === true && afterDrag) {
    try { reply.content.push(...await afterDrag(result)); }
    catch { /* The drag result stands when its optional read fails. Never repeat input. */ }
  }
  return reply;
}

// These fields come only from the relay after it validates the public call.
const LOCAL_PRIVATE_FIELDS = {
  // gshown1: reuseAcquired: true marks the relay's own getApp window option selection (runtime-select fills it in).
  select_window: ['expectedAppId', 'reuseAcquired'],
  drag: ['screenshot', 'screenshots', 'screenshotFrame', 'screenshotFrames', 'screenshotsByWindow',
    'elementLines', 'elementWindow', 'toElementLines', 'toElementWindow'],
};
export function validateLocalToolArguments(name, args, { internal = false } = {}) {
  const tool = localToolDefinitions({}).find(tool => tool.name === name);
  const publicArgs = internal && args && typeof args === 'object' && !Array.isArray(args)
    ? Object.fromEntries(Object.entries(args).filter(([key]) => !LOCAL_PRIVATE_FIELDS[name]?.includes(key))) : args;
  validateLocalArguments(tool, publicArgs);
}

export async function callLocalTool(name, args, approve, runLocal = runScript, resolved, prepared, { blocked, resolve = resolveAppId, afterDrag, onDrag, placeHand, current = () => {}, internal = false, allowForbidden = false, glide = false } = {}) {
  try { validateLocalToolArguments(name, args, { internal }); }
  catch (error) { return text(error.message, true); }
  let policy = localTargetPolicy(name, args, resolved, allowForbidden, { glide });
  if (policy.refusal) return text(policy.refusal, true);
  current();
  if (name !== 'notifications' && name !== 'open_file' && !(name === 'menu_bar' && args.op === 'apps') && !resolved) {
    try { resolved = { app: args.app, appId: await resolve(args.app) }; }
    catch (error) { return text(String(error?.message ?? error), true); }
    current();
    policy = localTargetPolicy(name, args, resolved, allowForbidden, { glide });
    if (policy.refusal) return text(policy.refusal, true);
  }
  const originalApprove = approve;
  approve = (key, message, options) => originalApprove(key, message,
    { ...options, ...policy.warning ? { appWarning: policy.warning, noPreapproved: true } : {} });
  const run = (script, request, options) => {
    // Cleanup must release any input already sent, even if handoff began while
    // the helper ran. New reads and actions recheck at the helper boundary.
    if (!options?.cleanup) {
      try { current(); }
      catch (error) { throw Object.assign(new Error(String(error?.message ?? error)), { refused: true }); }
    }
    return runLocal(script, request, placeHand && ['drag.js', 'hover.js'].includes(script) ? { ...options, placeHand } : options);
  };
  current();
  if (name === 'hover') {
    if (!await approve(['hover', args.app], `Allow Claude to hover in ${args.app}? It moves your pointer briefly.`)) {
      return text(`The user didn't allow hovering in ${args.app}. Stop and tell them; don't work around it. Their next message lets you ask again.`, true);
    }
    const { ok, image, _sleightHand, ...rest } = await run('hover.js', args);
    if (ok && _sleightHand) try { onDrag?.(_sleightHand); } catch {}
    const result = text(rest, !ok);
    if (ok && image) result.content.push({ type: 'image', data: image, mimeType: 'image/png' });
    return result;
  }
  if (name === 'select_window') return selectWindow(args, { approve, runScript: run });
  if (name === 'open_file') {
    // A blocked app is refused before the user is asked to approve opening files in it.
    let bundleId = prepared?.bundleId;
    if (blocked) {
      bundleId ??= Promise.resolve().then(() => resolve(String(args.app ?? '').trim())).catch(() => '');
      const id = await bundleId, refusal = BUNDLE_ID.test(id) && blocked(id, args.app);
      if (refusal) return text(refusal, true);
    }
    const never = neverOpens(args.app, await bundleId);
    if (never) return text(never, true);
    if (!await approveOpenFile(args, approve, bundleId)) {
      return text(`The user didn't allow opening files in ${args.app}. Stop and tell them; don't work around it. Their next message lets you ask again.`, true);
    }
    return openDocument(args, { ...prepared ? { ...prepared, fast: true, target: resolved } : {}, ...bundleId ? { bundleId } : {}, ...blocked ? { blocked } : {}, current });
  }
  if (name === 'drag') {
    const message = glide
      ? `Allow Claude to move the current text selection in ${args.app}? It uses Accessibility and sends Shift only to that app after the write.`
      : `Allow Claude to drag in ${args.app}? Background comes first; foreground fallback can move your pointer for a few seconds.`;
    const grant = {};
    if (!await approve(['drag', args.app], message, { grant })) {
      return text(`The user didn't allow dragging in ${args.app}. Stop and tell them; don't work around it. Their next message lets you ask again.`, true);
    }
    const operation = performDrag(grant.appId ? { ...args, expectedAppId: grant.appId } : args, run, afterDrag, onDrag, glide);
    pendingDrags.add(operation);
    try { return await operation; }
    finally { pendingDrags.delete(operation); }
  }
  let request;
  if (name === 'menu_bar') {
    const grant = {};
    if (args.op !== 'apps') {
      if (!args.app) return text('menu_bar needs `app` for this op.', true);
      if (!await approve(['menu_bar', args.app], `Allow Claude to use ${args.app}'s menu bar item?`, { grant })) {
        return text(`The user didn't allow ${args.app}'s menu bar item. Stop and tell them; don't work around it. Their next message lets you ask again.`, true);
      }
    }
    request = { caller: 'menu_bar', op: args.op,
      ...args.op === 'apps' ? {} : { app: args.app, ...grant.appId ? { expectedAppId: grant.appId } : {} },
      ...['open', 'choose', 'close'].includes(args.op) && args.item !== undefined ? { item: args.item } : {},
      ...args.op === 'choose' && args.path !== undefined ? { path: args.path } : {},
      ...args.op === 'press' && args.element !== undefined ? { element: args.element } : {} };
  } else {
    if (!await approve(['notifications'], 'Allow Claude to read and use your notifications?')) {
      return text("The user didn't allow notifications. Stop and tell them; don't work around it. Their next message lets you ask again.", true);
    }
    request = args.op === 'list' ? { caller: 'notifications', op: 'notifications' }
      : { caller: 'notifications', op: 'notify-press', banner: args.banner, button: args.button };
  }
  const menuRead = () => ` For app menus, read in js: await cua.getApp(${JSON.stringify(args.app)}, {launch:false})`;
  let result;
  try { result = await run('menubar.js', request); }
  catch (error) {
    if (name === 'menu_bar' && args.app && error?.code === 'INVALID_PARAMS' && error.clipboard !== 'untouched')
      error.message += menuRead();
    throw error;
  }
  if (result.ok) {
    const { ok, ...rest } = result;
    return text(rest);
  }
  const hint = result.accessibility
    ? ' Grant Accessibility permission to the app running this session in System Settings → Privacy & Security → Accessibility, then restart that app.'
    : name === 'menu_bar' && args.app && (result.error === 'INVALID_PARAMS' || /has no status item in the menu bar/.test(result.error)) ? menuRead()
    : '';
  return text(`${result.error}${hint}`, true);
}

export function remoteApprovalOptions(env = process.env, run = runScript) {
  const reader = createRemoteApprovals({ run });
  // Handoffs still read presence when every approval card waits at the Mac.
  return { presence: reader.presence,
    remoteApprovals: env.SLEIGHT_REMOTE_APPROVALS === '0' ? undefined : reader };
}

// Apps that run Claude Code and show its forms in their own window and phone app. T3 Code: read in its code, 2026-12-23.
// The relay also checks that the client is Claude Code, because a Codex started from a T3 shell inherits this variable.
const FORM_HOSTS = new Set(['t3-code']);

// SLEIGHT_APPROVAL_PROMPT=dialog or client picks how approvals reach the user;
// Otherwise the relay selects the dialog when initialize advertises no form support.
export function approvalOptions(env = process.env, dialog = askWithDialog) {
  const setting = env.SLEIGHT_APPROVAL_PROMPT;
  let wording = hostWording(undefined, env);
  // Claude Code's CLI names itself claude-code; the desktop app's Code tab may name itself otherwise.
  const onInitialize = info => {
    wording = hostWording(info, env);
    // Once per session, so a host detected the wrong way shows in the host's MCP log.
    const label = hostLabel(info) ?? 'an unnamed client';
    process.stderr.write(`sleight: host ${label}, ${wording.claudeCode ? 'with the sleight mod (Claude Code)' : codexTurnClient(info)
      ? 'without the sleight mod: turn_ended hidden, Codex\'s prompt hook binds turbo turns, its Stop hook ends them'
      : 'without the sleight mod: turn_ended hidden, no turbo, sleight ends turns itself'}\n`);
  };
  const prompt = (message, scoped, options) => dialog(message, scoped, { ...options, ...wording });
  // hostForms: the host still shows the person a form, for the change review. The desktop app's Code tab declines every form
  // unseen, whether the dialog is its default or was set.
  Object.assign(prompt, { allowsAlways: false, allowsReview: false, hostForms: env.CLAUDE_CODE_ENTRYPOINT !== 'claude-desktop' });
  // Even `client` and `dialog` keep this rule: in a host that can answer forms by itself, the panel asks what only a person may answer.
  const extras = { onInitialize, wording: () => wording, hostShowsForms: FORM_HOSTS.has(env.CLAUDE_CODE_ENTRYPOINT),
    panelAsk: prompt, answersForms: info => answersForms(info, env) };
  if (setting === 'dialog' || (!setting && env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop')) return { ask: prompt, ...extras, dialogOnly: setting === 'dialog' };
  return { fallbackAsk: setting === 'client' ? undefined : prompt, ...extras };
}

// No shell argument or environment setting supplies the user's message or a lasting consent answer.
export function shellRelayOptions(dialog, card = createPaymentCard()) {
  const wording = hostWording({ name: 'Grok Bot' });
  // Keep the GB12 input guard and own-host refusal while using ask.js's card text and appearance.
  dialog ??= async (message, scoped, options) => {
    const text = approvalCardText(message, scoped, options);
    const answer = await card.ask({ session: 'Grok Bot', site: 'this Mac', request: message, scoped, app: options?.app,
      presentation: { style: 'ask', question: text.question, detail: text.detail, host: 'Grok Bot', icon: ICON,
        kind: options?.appApproval && scoped ? 'app' : 'action' } });
    if (answer === undefined) throw Object.assign(new Error('sleight consent panel unavailable; no approval was granted. Retry when the panel is available.'),
      { code: 'SLEIGHT_PROMPT_UNAVAILABLE' });
    return answer === 'once' ? 'accept' : 'cancel';
  };
  return {
    ask: async (message, scoped, options) => {
      const answer = await dialog(message, scoped, { ...options, ...wording, always: false });
      return answer === 'always' ? 'cancel' : answer;
    },
    wording: () => wording,
    modHost: () => false,
    alwaysAllow: undefined,
    confirmPayments: 'always', rs: '0', prompt: null, panelOnly: true,
    resolveApprovalApp: resolveAppId,
    turboUnavailable: 'Grok Bot shell has no trusted user-turn binding',
  };
}

// Only the fixed socket relay supplies this envelope field. Tool arguments are
// never deadline authority, and the private envelope is removed before forwarding.
export function shellCardContext({ now = Date.now, clock = { setTimeout, clearTimeout } } = {}) {
  const calls = new Map();
  let closed = false;
  const end = id => {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id); clock.clearTimeout(call.timer); call.controller.abort();
  };
  return {
    current: () => !closed && calls.size === 1 ? calls.values().next().value.context : undefined,
    onRequest(message) {
      if (message.method === 'notifications/cancelled') { end(message.params?.requestId); return; }
      if (message.method !== 'tools/call' || message.id === undefined) return;
      const supplied = message.params?._meta?.sleightShellDeadline;
      if (message.params?._meta) {
        delete message.params._meta.sleightShellDeadline;
        if (!Object.keys(message.params._meta).length) delete message.params._meta;
      }
      end(message.id);
      if (closed) return;
      const controller = new AbortController();
      const deadline = Number.isFinite(supplied) ? Math.min(supplied, now() + 300000) : now();
      const context = Object.freeze({ deadline, signal: controller.signal });
      const timer = clock.setTimeout(() => controller.abort(), Math.max(0, deadline - now()));
      timer?.unref?.();
      calls.set(message.id, { context, controller, timer });
      if (deadline <= now()) controller.abort();
    },
    onReply: message => end(message.id),
    onClose() { closed = true; for (const id of calls.keys()) end(id); },
  };
}

import { createInstalledBrowserBridge, sessionTurbo, turboState } from './turbo-startup.mjs';
export { createInstalledBrowserBridge, ensureInstalledTurbo, prepareInstalledStartup, turboOff, turboState } from './turbo-startup.mjs';

// Runtime selection keeps the ChatGPT engine out of the Glide module graph.
// Engine setup and doctor use this same entry after choosing the engine.
export function loadLegacyEngine() {
  return import('./legacy-engine/start.mjs');
}

// An embedded caller can still request a ready session before connecting its streams.
export const serve = options => import('./mcp-front.mjs').then(front => front.serve(options));

export async function run(options = {}) {
  const { platform = process.platform, windows, shellRoute, ownRuntimeOptions = {}, toolsMissing } = options;
  if (platform === 'win32') return (await import('./windows-launch.mjs')).runWindows(windows);
  if (platform === 'darwin' && !shellRoute && !ownRuntimeOptions.input) watchStdioParent(process.stdin, process.stdout);
  const plan = await startupPlan({ platform, toolsMissing });
  return runSelected(plan, options);
}

export async function runSelected(plan, { idle = false, leaseDirectory, inspectInput: inspectStoppedInput, healthHelperFactory, browserFactory,
  directBrowser, ensureTurbo = false, shellRoute = false, runRetentionOptions, clientOutputFactory, ownRuntimeOptions = {},
  logging = approvalLogging, approvalStorage = approvalStore, preparedTurbo,
  paymentCardFactory = createPaymentCard, recoverClipboard, sweepClipboard = sweepClipboardSnapshots } = {}) {
  if (plan.routed) return (await import('./runtime-router.mjs')).runRuntimeRouter({ plan, script: fileURLToPath(import.meta.url),
    args: process.argv.slice(2) });
  if (!idle || shellRoute) await sweepClipboard();
  if (plan.primary === 'own') {
    const prepared = shellRoute ? { turboUnavailable: shellRelayOptions().turboUnavailable }
      : preparedTurbo ?? await sessionTurbo({ browserFactory, ensureTurbo, directBrowser });
    const own = await import('./runtime-select.mjs');
    const host = await own.prepareOwnRuntimeHost({ driverOptions: ownRuntimeOptions.driverOptions, lazy: true, idle });
    try { return await own.runOwnRuntime({ leaseDirectory, approvalStorage,
      allowForbidden: (terminal = true) => terminal && forbiddenTargetsAllowed(readForbiddenTargets),
      onFirstCall: idle ? sweepClipboard : undefined, ...prepared, ...ownRuntimeOptions, ...host,
      relayOptions: ownRuntimeOptions.relayOptions ?? {
        ...(shellRoute ? {} : remoteApprovalOptions()),
        cursor: (await import('./hand/events.mjs')).sessionCursorEvents() } }); }
    catch (error) {
      await (await import('./glide-host.mjs')).discardHost(host);
      throw error;
    }
  }
  // Turbo can fork long after the selection. Give its worker the same choice even with the override unset.
  if (plan.notice) browserFactory ??= options => createInstalledBrowserBridge(undefined, { ...options, runtime: plan.primary });
  return (await loadLegacyEngine()).runLegacyEngine({ leaseDirectory, inspectStoppedInput, healthHelperFactory, runtimeNotice: plan.notice,
    browserFactory, directBrowser, ensureTurbo, shellRoute, runRetentionOptions, clientOutputFactory,
    logging, approvalStorage, paymentCardFactory, recoverClipboard, onFirstCall: idle ? sweepClipboard : undefined,
    fail, listLaunchdJobs, setHelperTrace: trace => { helperTrace = trace; } });
}

// `record` and `replay` (replay.mjs): a finished run, run again with no model. Approvals go to the
// terminal. The executable's dispatch gates both families through person-gate.mjs; library callers own their context.
export async function replayCommand(args, { home, between } = {}) {
  const { record, replay, relayServer, replayOptions } = await import('./replay.mjs');
  const [command, source, out] = args;
  if (!source) { process.stderr.write('usage: sleight-mcp record <transcript.jsonl | session id> [out.json]\n       sleight-mcp replay <script.json> [--allow-positions] [--wait-ms 5000]\n'); return 2; }
  if (command === 'record') {
    // A recording never lands in sleight's settings folder, under any name or link: the write itself checks the folder it
    // opens (person-gate.mjs writeOutsideSettings). write is a test seam for the swap between check and open.
    const { insideSettings, writeOutsideSettings } = await import('./person-gate.mjs');
    const write = (path, text, options = {}) => writeOutsideSettings(path, text, { ...home ? { home } : {}, ...between ? { between } : {}, ...options });
    const refused = error => { if (error?.code !== 'SETTINGS_OUT') throw error; process.stderr.write(`sleight: ${error.message}.\n`); return 2; };
    if (source === '--watch') {
      const { recordWatch, watchOptions } = await import('./demonstration.mjs');
      const options = watchOptions(args.slice(1));
      // A courtesy before a recording of up to an hour; the write still checks for itself.
      if (insideSettings(options.output, home ? { home } : undefined)) return refused(Object.assign(Error("record doesn't write into sleight's settings folder; pick another output path"), { code: 'SETTINGS_OUT' }));
      try { await recordWatch({ ...options, write: (path, text) => write(path, text, { exclusive: true, mode: 0o600 }), log: line => process.stderr.write(`sleight: ${line}\n`) }); }
      catch (error) { return refused(error); }
      return 0;
    }
    const script = record(source);
    const text = JSON.stringify(script, null, 1) + '\n';
    if (out && !out.startsWith('--')) {
      try { write(out, text); } catch (error) { return refused(error); }
      process.stderr.write(`sleight: ${script.steps.length} steps written to ${out}\n`);
    }
    else process.stdout.write(text);
    return 0;
  }
  const { createReadStream, openSync } = await import('node:fs');
  const { createInterface: lines } = await import('node:readline');
  let tty;
  try { tty = createReadStream(null, { fd: openSync('/dev/tty', 'r') }); } catch {}
  const ask = message => new Promise(resolve => {
    if (!tty) return resolve(false);
    process.stderr.write(`${message} [y/N] `);
    const rl = lines({ input: tty });
    rl.once('line', answer => { rl.close(); resolve(/^y(es)?$/i.test(answer.trim())); });
  });
  const result = await replay(JSON.parse(readFileSync(source, 'utf8')), {
    server: relayServer, ask, ...replayOptions(args.slice(2)),
    log: line => process.stderr.write(`sleight: ${line}\n`),
  });
  tty?.destroy();
  process.stderr.write(result.ok ? `sleight: replayed ${result.steps} steps\n` : `sleight: stopped at step ${result.step}: ${result.error}\n`);
  return result.ok ? 0 : 1;
}

/** The installed apps with their names, for the two commands that take one app's approval away. */
export async function knownApps([family, op, app, ...rest], catalog = () => createRemoteApprovals({ run: runScript }).catalog()) {
  if (!app || rest.length || !['allow remove', 'permissions revoke'].includes(`${family} ${op}`) || ['all', 'turbo'].includes(app) || app.includes('://')) return [];
  try { return (await catalog()).apps ?? []; } catch { return []; } // an ID needs no app list
}

// `allow list`, `allow add <app>...` and `allow remove <app>`: the user's pre-approved list, which "Always allow" adds to.
export function allowCommand(args, { list = listPreapproved, remove = removePreapproved, out = text => process.stdout.write(text), add, confirmed, known = [], rows = storedApps } = {}) {
  const [, op, app] = args;
  if (op === 'add' && app) return import('./allow-add.mjs').then(({ saveConfirmed }) => saveConfirmed(confirmed, { add, out }));
  if (op === 'list') {
    const apps = list();
    out(apps.length ? apps.map(a => `${a.app}  ${a.riskLevel}${a.added ? `  added ${a.added}${a.source === 'always-allow' ? ' by Always allow' : ''}` : ''}${a.launchTeam ? `  signer ${preapprovedSignerName(a.launchTeam)}` : ''}`).join('\n') + '\n' : 'No pre-approved apps.\n');
    return 0;
  }
  if (op === 'remove' && app) {
    const took = [], removed = remove(app, { took, known });
    const { code, text = `${app} isn't on a list.\n` } = revokeReport(app, { took: took.length || !removed ? took : ['the list'], known, rows: known.length ? rows() : [], command: 'allow remove', done: 'Removed' });
    out(text); return code;
  }
  out('usage: sleight-mcp allow list\n       sleight-mcp allow add <app> [<app> ...]\n       sleight-mcp allow remove <app>\n');
  return 2;
}

// The command families whose settings-changing forms run only when a person starts them in a terminal (person-gate.mjs,
// GATED_COMMANDS). The list lives here too so the server's own start never loads the gate.
const SETTINGS_COMMANDS = ['hand', 'turbo', 'cursor', 'permissions', 'allow', 'routine', 'watch', 'runs', 'replay', 'record', 'menu', 'link', 'unlink'];

/** The refusal line for a settings command, or undefined when it may run: the terminal check (person-gate.mjs) first, then
 *  for high-stakes changes macOS's Touch ID or password sheet (person-confirm.mjs). The launcher dispatches only on undefined,
 *  so a refused or failed confirmation writes nothing. Tests inject gate and confirmation; production passes neither.
 *  `allow add` turns its names into bundle IDs between the two, so the sheet names what it grants. onConfirmed gets what
 *  the person confirmed, the only thing the command then saves. */
export async function settingsChangeRefusal(args, { gate, confirmation = {}, onConfirmed, allow } = {}) {
  let refusal;
  // Replay and record use the same 10 s session-age bar as high-stakes settings forms.
  try {
    const { highStakesChange } = await import('./person-confirm.mjs');
    const freshMs = (['replay', 'record'].includes(args[0]) || highStakesChange(args)) ? 10000 : 0;
    refusal = gate ? gate(args, { freshMs }) : await (await import('./person-gate.mjs')).settingsRefusalAsync(args, { freshMs });
  }
  catch { refusal = `sleight: ${args[0]} ${['replay', 'record'].includes(args[0]) ? 'starts a separate recording or replay' : "changes sleight's settings"}, so run it yourself in a terminal (or use the menu bar). Reason: check failed.`; }
  if (refusal) return refusal;
  if (args[0] !== 'allow' || args[1] !== 'add' || args.length < 3) return settingsConfirmation(args, confirmation);
  try {
    const result = await (await import('./allow-add.mjs')).confirmAllowAdd(args.slice(2), {
      catalog: () => createRemoteApprovals({ run: runScript }).catalog(), confirm: ids => settingsConfirmation(ids, confirmation), ...allow });
    if (!result.confirmed.length) return result.refusal + (result.left.length ? `\nNot added: ${result.left.map(app => app.name).join(' and ')}.` : '');
    (onConfirmed ?? (value => { confirmedApps = value; }))(result);
  } catch { return "sleight: allow add couldn't read the installed apps, so nothing changed."; }
}
let confirmedApps; // what the person confirmed for this one command
async function settingsConfirmation(args, confirmation) {
  try {
    const { confirmationRefusal, helperConfirm } = await import('./person-confirm.mjs');
    const notice = text => process.stderr.write(text);
    return await confirmationRefusal(args, { notice, confirm: (found, options) => helperConfirm(found, { ...options, notice }),
      presence: process.platform === 'win32' ? async () => (await import('./platform/index.mjs')).getPlatform().person.presence() :
        async () => (await import('./remote-approvals.mjs')).isPresent(await runScript('remote-approvals.js', { operation: 'presence' })),
      ...confirmation });
  } catch { return `sleight: ${args[0]} needs ${process.platform === 'win32' ? 'Windows Hello' : 'Touch ID'} or your password, so ${['replay', 'record'].includes(args[0]) ? 'nothing ran' : 'nothing changed'}. Reason: the check failed.`; }
}

// The commands run after this module finishes evaluating. An await at the top level would hold launch.mjs open, and a
// module that imports it (runtime-select.mjs does, through mac-driver/runtime-tools.mjs) could then never load: the
// Glide doctor and setup stopped at their first import of it and Node exited 13 (2026-11-22).
if (isMainModule(import.meta.url)) main().catch(err => fail(err.message));

async function main() {
  // Windows has its own settings dispatcher, but replay must not reach it before the shared process gate.
  const replayRefusal = process.platform === 'win32' && ['replay', 'record'].includes(process.argv[2])
    ? await settingsChangeRefusal(process.argv.slice(2)) : undefined;
  if (replayRefusal) { process.stderr.write(replayRefusal + '\n'); process.exitCode = 3; }
  else if (process.platform === 'win32') {
    try { process.exitCode = await (await import('./windows-launch.mjs')).windowsCommand(process.argv.slice(2)); }
    catch (err) { fail(err.message); }
  } else {
  const refusal = SETTINGS_COMMANDS.includes(process.argv[2]) ? await settingsChangeRefusal(process.argv.slice(2)) : undefined;
  if (refusal) { process.stderr.write(refusal + '\n'); process.exitCode = 3; }
  else if (process.argv[2] === 'agent') {
    process.exitCode = await (await import('./browser-agent.mjs')).agentCommand(process.argv.slice(3));
  }
  else if (['session', 'js', 'js_reset', 'open_file', 'select_window', 'drag'].includes(process.argv[2])) {
    try {
      await sweepClipboardSnapshots();
      process.exitCode = await (await import('./socket-bridge.mjs')).socketCommand(process.argv.slice(2));
    }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === '--socket-relay') run({ shellRoute: true }).catch(err => fail(err.message));
  else if (process.argv[2] === 'turbo') {
    try { process.exitCode = (await import('./direct-browser/turbo-setup.mjs')).turboCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === 'hand') {
    try { process.exitCode = (await import('./hand/command.mjs')).handCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === 'cursor') {
    try { process.exitCode = await (await import('./hand/cursor-command.mjs')).cursorCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === 'runs') {
    try { process.exitCode = await (await import('./runs/command.mjs')).runsCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === 'turbo-state') {
    const { readInstalledConfig } = await import('./direct-browser/installed-config.mjs');
    const { cachedHandSetting } = await import('./hand/settings.mjs');
    process.stdout.write(JSON.stringify({ ...turboState(readInstalledConfig), narration: cachedHandSetting().narration,
      presence: await runScript('remote-approvals.js', { operation: 'presence' }) }) + '\n');
  } else if (process.argv[2] === 'permissions') {
    try {
      process.exitCode = (await import('./permissions-command.mjs')).permissionsCommand(process.argv.slice(3), { out: text => process.stdout.write(text), known: await knownApps(process.argv.slice(2)) });
    }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === 'stats') {
    try { process.exitCode = await (await import('./action-stats.mjs')).statsCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv[2] === 'allow') {
    try {
      process.exitCode = await allowCommand(process.argv.slice(2), { confirmed: confirmedApps, known: await knownApps(process.argv.slice(2)) });
    }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (['menu', 'link', 'unlink'].includes(process.argv[2])) {
    try {
      const op = process.argv[2];
      process.exitCode = op === 'menu'
        ? await (await import('./hand/menu-command.mjs')).menuCommand(process.argv.slice(3))
        : await (await import('./settings-link.mjs')).linkCommand(op, process.argv.slice(3));
    } catch (error) { fail(error.message); }
  } else if (process.argv[2] === 'setup') {
    try {
      process.exitCode = await setup({ doctor, dryRun: process.argv.includes('--dry-run') });
      if (process.exitCode === 0 && !process.argv.includes('--dry-run') && !await settingsChangeRefusal(['link']))
        await (await import('./settings-link.mjs')).linkCommand('link', [], { automatic: true });
    }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else if (process.argv.includes('--doctor')) process.exitCode = await doctor();
  else if (process.argv[2] === 'routine') {
    try { process.exitCode = await (await import('./routines.mjs')).routineCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  }
  else if (process.argv[2] === 'watch') {
    try { process.exitCode = await (await import('./watches.mjs')).watchCommand(process.argv.slice(3)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  }
  else if (['record', 'replay'].includes(process.argv[2])) {
    try { process.exitCode = await replayCommand(process.argv.slice(2)); }
    catch (err) { process.stderr.write(`sleight: ${err.message}\n`); process.exitCode = 1; }
  } else serve({ ensureTurbo: true }).then(owner => owner?.done).catch(err => fail(err.message));
  }
}
