import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { firstClientCallRefresh } from './surface-cache.mjs';
import { createStartupCache, startupIdentity } from './startup-cache.mjs';
import { createRelayHand } from './hand/relay-hand.mjs';
import { startRunRetention } from './runs/retention.mjs';
import { staleHelperJobs } from './helper-health.mjs';
import { resolveServer, restartLaunchFiles, selectSurfaces } from './engine-config.mjs';
import { createRelay, firstCallBatchSetting } from '../relay.mjs';
import { createSessionPause } from '../session-pause.mjs';
import { sessionCursorEvents } from '../hand/events.mjs';
import { isV3Frontend } from '../direct-browser/worker.mjs';
import { prepareTextWrite, settleTextWrite } from '../text-save.mjs';
import { stuckEscapeOption } from '../stuck-escape.mjs';
import { createAppHealthHelper, diagnoseReadFailure } from '../read-failure.mjs';
import { loadFlowRules } from '../flow-rules.mjs';
import { InputLease } from '../input-lease.mjs';
import { lightReturnEnabled } from '../light-return.mjs';
import { collectOwnedEngine } from '../checked-stop.mjs';
import { approvalStore, sessionPreapproved } from '../preapproved.mjs';
import { threadApprovals } from '../thread-approvals.mjs';
import { appendSettingsSealNotes } from '../sealed-settings.mjs';
import { createPermissionCheck, noteCurrentApp } from '../permissions.mjs';
import { forbiddenTargetsAllowed } from '../blocked-apps.mjs';
import { replayBridge } from '../replay.mjs';
import { ownedHelperChildren } from '../owned-helpers.mjs';
import { recoverNativeClipboard } from '../clipboard.mjs';
import { skillRules } from '../skill-rules.mjs';
import { approvalOptions, shellRelayOptions, shellCardContext, paymentConfirmationSetting,
  prepareInstalledStartup, ensureInstalledTurbo, remoteApprovalOptions, receiptOptions, outcomeOptions,
  localToolDefinitions, prepareOpenFile, reopenDocument, runScript, callLocalTool, readForbiddenTargets,
  resolveAppId, wordForHost, stopHelpers, resumeHelpers, webBrowserCheck } from '../launch.mjs';

export { resolveServer, restartLaunchFiles, engineLaunchPaths, probeSurfaces, setupCommand } from './engine-config.mjs';
export { unwrappedLaunch } from './engine-launch.mjs';
export { probeHelper, staleHelperJobs } from './helper-health.mjs';

const ENGINE_DIR = dirname(fileURLToPath(import.meta.url));
const LIB = dirname(ENGINE_DIR);
const ICON = join(LIB, '..', 'assets', 'icon.png');
const runLegacyScript = (script, request, options) => runScript(script, request, { ...options, scriptRoot: ENGINE_DIR });

// The fixed trusted host authenticates opt-in and package before binding a
// branded frontend. Environment and project settings cannot supply one.
export function directBrowserServer(server, frontend) {
  if (frontend === undefined) return server;
  if (!isV3Frontend(frontend)) throw Error('TRUSTED_ROUTE_REQUIRED');
  return { ...server, env: { ...server.env, CUA_REPL_ENABLED_SURFACES: 'browser,computer' } };
}

// Preserve native guidance verbatim. Only an authenticated direct route selects
// the compact browser section; default and lean engine skills stay unchanged.
export function directBrowserRules(rules, frontend) {
  if (frontend === undefined) return rules;
  if (!isV3Frontend(frontend) || !/^b[A-Za-z0-9_-]{1,63}$/.test(frontend.browser ?? '') || typeof rules !== 'string') throw Error('TRUSTED_ROUTE_REQUIRED');
  const section = /## Browsers\n[\s\S]*?(?=\n## |$)/;
  if (!section.test(rules)) throw Error('TRUSTED_ROUTE_REQUIRED');
  const compact = readFileSync(join(LIB, '../skills/drive-mac-apps/BROWSERS.turbo-v3.md'), 'utf8').trimEnd()
    .replace('{browser}', frontend.browser).replace('{application}', frontend.application ? ` (${frontend.application})` : '');
  return rules.replace(section, compact + '\n');
}

export async function runLegacyEngine({ leaseDirectory, inspectStoppedInput,
  healthHelperFactory = createAppHealthHelper, browserFactory, directBrowser, ensureTurbo, shellRoute,
  runRetentionOptions, clientOutputFactory, runtimeNotice,
  logging, approvalStorage, paymentCardFactory, onFirstCall, recoverClipboard = recoverNativeClipboard,
  fail, listLaunchdJobs, setHelperTrace }) {
  await recoverClipboard();
  let finishStartup;
  const startupReady = new Promise(resolve => { finishStartup = resolve; });
  process.stdin.on('end', () => stop());
  process.stdin.once('close', () => stop());
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => stop(signal));
  }
  // The ghost hand's session client, before turbo's bridge forks its worker so the worker can share the session's one host.
  // It spawns nothing until sleight acts or turbo forks, and the default off setting leaves it out. The relay's hand hooks take this
  // same client.
  // The hand client can report numeric host events before approval logging exists. Retain them.
  let handTrace;
  const earlyHandTrace = [];
  const cursor = sessionCursorEvents();
  const runRetention = startRunRetention({
    ...runRetentionOptions,
    onSkip: row => process.stderr.write(`sleight runs: skipped ${row.name}: ${row.reason}\n`),
    onError: error => process.stderr.write(`sleight runs: retention failed: ${error.code ?? error.message}\n`),
  });
  await runRetention.ready;
  process.once('exit', () => runRetention.close());
  const pause = createSessionPause();
  process.once('exit', () => cursor.close());
  // The relay always starts: a hand that can't be created leaves the session without one.
  let hand;
  try {
    hand = (await import('../hand/client.mjs')).sessionHandClient({ onPause: value => pause.set(value), trace: (direction, msg) => { if (handTrace) handTrace(direction, msg); else if (earlyHandTrace.length < 64) earlyHandTrace.push([direction, msg]); } });
  } catch { if (earlyHandTrace.length < 64) earlyHandTrace.push(['hand-off', { reason: 'client', code: 'HAND_CLIENT_FAILED' }]); }
  process.once('exit', () => hand?.close());
  // Claim the trace with O_EXCL before startup workers append their numeric events to it.
  const { preapproved, appendNotice: appendPreapprovedNotice } = sessionPreapproved(approvalStorage);
  const { trace, grantAudit } = logging(preapproved);
  const prepared = shellRoute ? { turboUnavailable: shellRelayOptions().turboUnavailable }
    : directBrowser === undefined ? await prepareInstalledStartup(browserFactory, undefined, { ensure: ensureTurbo ? ensureInstalledTurbo : undefined, defer: true }) : { directBrowser };
  directBrowser = prepared.directBrowser;
  const turnHook = prepared.turnHook;
  process.once('exit', () => { turnHook?.close(); });
  let flowRules;
  try { flowRules = loadFlowRules(); } catch (err) { fail(err.message); }
  // The user's blocks and site limits. With site limits already set, which apps are browsers is asked now, not at the first action.
  const permissionCheck = createPermissionCheck(), webBrowser = webBrowserCheck();
  if (!onFirstCall && permissionCheck.sitesLimited()) webBrowser.ask();
  const appBlocked = (bundleId, app) => permissionCheck.app({ bundleId, name: app });
  setHelperTrace(trace);
  handTrace = trace;
  for (const event of earlyHandTrace.splice(0)) trace?.(...event);
  let s = directBrowserServer(resolveServer(), directBrowser);
  if (s.error) fail(s.error);
  if (!existsSync(s.command)) fail(`server runtime missing: ${s.command}`);
  let surfaceCache, child, childClosed, firstCallObserver, relay, paymentCard;
  let stopping = false, deadCleanup;
  let stoppingForReceipt = false;
  let terminating = false;
  let activeServer = s;
  const serverIdentity = server => JSON.stringify([server.version, server.configPath, server.command, server.args]);
  let runningServerIdentity;
  function prepareEngine() {
    const latest = directBrowserServer(resolveServer(), directBrowser);
    if (latest.error) throw new Error(latest.error);
    if (!Array.isArray(latest.args) || !latest.args.length || latest.args.some(arg => typeof arg !== 'string')) {
      throw new Error('Engine launch arguments are invalid.');
    }
    for (const [label, path] of restartLaunchFiles(latest.command, latest.args)) {
      if (typeof path !== 'string' || !existsSync(path)) throw new Error(`server ${label} missing: ${path}`);
    }
    return latest;
  }
  async function startEngine(isCurrent = () => true, preparedServer = prepareEngine(), first = false) {
    s = preparedServer;
    runningServerIdentity = serverIdentity(s);
    surfaceCache = directBrowser ? undefined : selectSurfaces(s);
    activeServer = directBrowser ? directBrowserServer(s, directBrowser) : s;
    if (!isCurrent()) { await surfaceCache?.close(); throw new Error('Engine restart was stopped.'); }
    const current = spawn(activeServer.command, activeServer.args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...activeServer.env } });
    child = current;
    trace?.('engine-started', { pid: current.pid });
    childClosed = new Promise(resolve => current.once('close', (code, signal) => { trace?.('engine-closed', { code, signal }); resolve({ code, signal }); }));
    let startError;
    current.on('error', err => { startError = err; });
    const observer = firstClientCallRefresh(surfaceCache), cache = surfaceCache;
    firstCallObserver = observer;
    current.on('close', async (code, signal) => {
      if (current !== child || stoppingForReceipt) return;
      observer.dispose(); await cache?.close();
      relay?.engineEnded(startError ? `Could not start engine: ${startError.message}`
        : `Engine exited (${signal ?? code ?? 'unknown'}).`);
      if (stopping) {
        await paymentCard?.close?.();
        await stopHelpers(); await appHealth.close(); await relay.close(); process.exit(code ?? 0);
      }
      // The launcher outlives an engine that died unplanned, so stop its helpers as a Stop does (the relay revokes
      // direct browser work). A restart waits for this.
      deadCleanup = stopHelpers().catch(() => {});
    });
    terminating = false; stoppingForReceipt = false;
    // The first start is fatal when the engine can't spawn, as before: no client call or relay exists yet to
    // receive an error, and the client's initialize would wait forever. Later starts recover through the relay.
    if (first) await new Promise((resolve, reject) => current.once('spawn', resolve).once('error', reject))
      .catch(err => fail(`could not start server: ${err.message}`));
    return { serverIn: current.stdin, serverOut: current.stdout };
  }
  await startEngine(undefined, s, true);
  function terminateEngine(signal = 'SIGTERM') {
    if (terminating || child.exitCode !== null || child.signalCode !== null) return;
    terminating = true;
    const current = child;
    current.stdin.end();
    // The launcher owns this child. Finish collecting it before exit cleanup
    // releases the leases, including when a call or approval never answers.
    setTimeout(() => current.kill(signal), 2000).unref();
    setTimeout(() => current.kill('SIGKILL'), 5000).unref();
  }
  const sessionId = randomUUID();

  let appHealth = healthHelperFactory();
  const openedFiles = new Map();
  process.once('exit', () => appHealth.close());
  const cardContext = shellRoute ? shellCardContext() : undefined;
  const replayClient = replayBridge({ input: process.stdin, onFirstCall: onFirstCall && (() => {
    onFirstCall();
    if (permissionCheck.sitesLimited()) webBrowser.ask();
  }),
    output: clientOutputFactory?.(process.stdin, process.stdout) ?? process.stdout, ...cardContext });
  paymentCard = paymentCardFactory(shellRoute ? { presentation: { icon: ICON },
    requestContext: cardContext.current, prepareTimeoutMs: 175000, onStatus: params => {
    replayClient.clientOut.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/sleight/approval', params }) + '\n');
  } } : undefined);
  // Compilation checks for installed Apple tools before xcrun and starts no UI.
  // The first request joins this work; startup does not wait for a cold compiler.
  if (shellRoute) void paymentCard.prepare?.();
  const approval = shellRoute ? shellRelayOptions(undefined, paymentCard) : approvalOptions();
  const { wording, ...promptOptions } = approval;
  relay = createRelay({
    directBrowser, turboUnavailable: prepared.turboUnavailable,
    directHost: prepared.directHost,
    ...remoteApprovalOptions(),
    startupCache: createStartupCache({ identity: startupIdentity(activeServer, join(LIB, '..')) }),
    prepareEngine,
    engineChanged: () => {
      // Re-enter the ordinary engine preparation on its next call after deferred turbo fails.
      if (directBrowser && prepared.directHost?.unavailable?.()) { directBrowser = undefined; return true; }
      try {
        const latest = directBrowserServer(resolveServer(), directBrowser);
        return !latest.error && serverIdentity(latest) !== runningServerIdentity;
      } catch { return false; } // An update may be replacing the cache directory right now.
    },
    diagnoseRead: (app, control, readControl) => diagnoseReadFailure(app, control, { readControl, probeApp: appHealth.probe }),
    staleHelperCheck: async () => staleHelperJobs(await listLaunchdJobs()),
    settleTextWrite: (target, current, grant) => settleTextWrite(target, current, grant,
      { identity: window => appHealth.windowIdentity(window), run: runLegacyScript }),
    prepareTextWrite: (target, current) => {
      if (!existsSync(join(ENGINE_DIR, 'settle-text-write.js'))) throw new Error('Text-write settle helper is unavailable.');
      return prepareTextWrite(target, current, { identity: window => appHealth.windowIdentity(window), run: runLegacyScript });
    },
    stuckEscape: stuckEscapeOption(process.env, { identity: window => appHealth.windowIdentity(window), run: runScript }),
    spaceProbe: app => appHealth.probe(app),
    frontRestore: process.env.SLEIGHT_FRONT_RESTORE === '0' ? undefined : request => appHealth.frontRestore(request),
    guardMode: process.env.SLEIGHT_GUARD,
    guardLightReturn: lightReturnEnabled(),
    firstCallBatch: firstCallBatchSetting(process.env.SLEIGHT_FIRST_CALL_BATCH),
    warmRepl: true,
    warmEngine: true,
    openFast: true,
    runtimeNotice,
    onClientReply: message => { firstCallObserver?.reply(message); appendSettingsSealNotes(message); appendPreapprovedNotice(message); },
    confirmPayments: paymentConfirmationSetting(),
    rs: process.env.SLEIGHT_RS,
    // sleight's own card for an engine-path payment the gate stopped (payment-card.mjs); opened on the first such payment.
    paymentCard,
    // The shell waits for the card's own deadline, unlike hosts with a shorter MCP tool timeout.
    ...(shellRoute ? { paymentCardHoldMs: 300000 } : {}),
    clientIn: replayClient.clientIn,
    clientOut: replayClient.clientOut,
    serverIn: child.stdin,
    serverOut: child.stdout,
    sessionId,
    clipboardHelper: join(LIB, 'clipboard.js'),
    clipboardMode: process.env.SLEIGHT_CLIPBOARD,
    // SLEIGHT_APPROVAL_SCOPE=once asks again on every action instead.
    approvalScope: ['once', 'document'].includes(process.env.SLEIGHT_APPROVAL_SCOPE) ? process.env.SLEIGHT_APPROVAL_SCOPE : 'session',
    ...promptOptions,
    preapproved, threadApprovals: approvalStorage === approvalStore ? threadApprovals() : undefined,
    alwaysAllow: async (app, riskLevel) => { await approvalStorage.add(app, riskLevel); if (preapproved.saved) preapproved.saved(app); else preapproved.add(app, riskLevel); },
    grantAudit,
    flowRules,
    changeReview: process.env.SLEIGHT_CHANGE_REVIEW === '1',
    ...shellRoute ? {} : { reviewCard: words => paymentCard.askReview?.(words) },
    ...receiptOptions(),
    ...outcomeOptions(),
    // End the engine's turn after 30 s without a running call, so the app it
    // holds is released even where the mod doesn't run. 0 turns this off.
    idleTurnEndMs: Number(process.env.SLEIGHT_IDLE_TURN_END_MS ?? 30000),
    // The mod runs only in Claude Code, which initialize's clientInfo names (hostWording).
    modHost: () => wording().claudeCode,
    inputLease: new InputLease({ directory: leaseDirectory, holder: `session ${sessionId} (pid ${process.pid})` }),
    // Snapshot at launch: lifting the switch needs a new relay session. A stale
    // refusal stays closed even if the runtime adapter observes a later change.
    engineForbiddenTargets: forbiddenTargetsAllowed(readForbiddenTargets),
    // The user's blocks, read again whenever permissions.json changes.
    permissions: { ...permissionCheck, noteApp: noteCurrentApp },
    webBrowser,
    onLeaseFault: err => { process.stderr.write(`sleight: ${err.message}; stopping the owned engine.\n`); terminateEngine(); },
    // SLEIGHT_MENU_BAR=0 leaves out the menu bar and notification tools,
    // SLEIGHT_DRAG=0 the drag tool, SLEIGHT_HOVER=0 the hover tool,
    // SLEIGHT_SELECT_WINDOW=0 window selection.
    localTools: {
      tools: localToolDefinitions(),
      // Status-only apps need identity resolution without a window lookup.
      resolve: async app => ({ app, appId: await resolveAppId(app) }),
      prepareOpen: (args, approve) => prepareOpenFile(args, (parts, message, options) =>
        approve(parts, wordForHost(message, wording()), options), { openedFiles, blocked: appBlocked }),
      reopen: (bundleId, path) => reopenDocument(bundleId, path, { openedFiles }),
      selectionWindow: target => runLegacyScript('handle-selection-window.js', target),
      call: (name, args, approve, runLocal, resolved, prepared, options) => callLocalTool(name, args, (parts, message, options) =>
        approve(parts, wordForHost(message, wording()), options), runLocal, resolved, prepared,
        { ...options, blocked: appBlocked }),
      target: async args => {
        const result = await appHealth.target(args);
        // sleight's own consent host answers with its one line, which Claude passes on.
        if (!result.ok) throw new Error(result.ownHost ? result.error : `Input lease: ${result.error}`);
        return result.target;
      },
    },
    trace,
    // The ghost hand, only when the settings enable it, on the session's one client (made above, before turbo forks).
    cursor, pause, pauseHost: hand,
    hand: createRelayHand({ client: hand, events: cursor, locate: request => appHealth.handLocate(request), trace: (direction, msg) => trace?.(direction, msg),
      clientOptions: { trace: (direction, msg) => trace?.(direction, msg) } }),
    guardTiming: !!process.env.SLEIGHT_TRACE,
    traceCode: process.env.SLEIGHT_TRACE_CODE === '1',
    // SLEIGHT_SKILL=none leaves the skill out, for A/Bs. The app-agnostic skill replaced the old one after
    // matching or beating it: 14.5 s against 15.6 s a run, and 38.9 s against 44.7 s on textedit-save (2026-10-11).
    firstCallRules: process.env.SLEIGHT_SKILL === 'none' ? undefined : shellRoute
      ? skillRules(undefined, { ...process.env, SLEIGHT_RUNTIME: 'engine', SLEIGHT_CONFIRM_PAYMENTS: 'always', SLEIGHT_RS: '0' })
        .replaceAll('`mcp__plugin_sleight_computer__js`', "`sleight-mcp js '<code>'` through the local shell")
      : directBrowserRules(skillRules(undefined, { ...process.env, SLEIGHT_RUNTIME: 'engine' }), directBrowser),
    keyboardTaps: () => appHealth.keyboardTaps(),
    windowIdentity: window => appHealth.windowIdentity(window),
    elementVisibility: async request => (await appHealth.elementVisibility?.(request)) ?? { status: 'unknown' },
    beginStop: () => { stoppingForReceipt = true; },
    stopEngine: async () => {
      const engine = await collectOwnedEngine({ child, closed: childClosed });
      firstCallObserver.dispose(); await surfaceCache?.close();
      await stopHelpers();
      return engine;
    },
    restartEngine: async (isCurrent, preparedServer) => {
      await deadCleanup;
      await appHealth.close();
      if (!isCurrent()) throw new Error('Engine restart was stopped.');
      resumeHelpers();
      appHealth = healthHelperFactory();
      return startEngine(isCurrent, preparedServer);
    },
    inspectInput: inspectStoppedInput ?? (async () => {
      const pointer = await runLegacyScript('input-state.js', {}, { cleanup: true });
      const taps = await appHealth.keyboardTapState();
      await appHealth.close(); await stopHelpers();
      const ok = pointer.ok === true && Array.isArray(pointer.buttons) && pointer.buttons.length === 0 &&
        taps.ok === true && Array.isArray(taps.taps) && taps.taps.length === 0 && ownedHelperChildren().length === 0;
      return { ok, error: ok ? undefined : pointer.ok !== true ? 'Pointer state inspection failed'
        : pointer.buttons.length ? 'A pointer button is down; its owner is unknown'
        : taps.ok !== true ? 'Keyboard tap inspection failed'
        : taps.taps.length ? 'Keyboard filter taps remain: ' + taps.taps.map(tap => tap.app || tap.bundleId || `pid ${tap.pid}`).join(', ')
        : 'Owned helper exit is unconfirmed' };
    }),
    onStopReported: report => {
      if (report.engine === 'unconfirmed') stoppingForReceipt = false;
    },
    // These fixed values follow all environment-derived options, including alwaysAllow and modHost.
    ...(shellRoute ? promptOptions : {}),
  });
  // Stamps for the harness tail (stop entry to exit); they only write when SLEIGHT_TRACE is set.
  process.once('exit', () => trace?.('process-exit', { code: process.exitCode ?? 0 }));
  process.once('exit', () => relay.close());

  // Claude Code closing the connection is the end of the session: end the
  // open turn so the server releases what it holds, then stop the server.
  async function stop(signal) {
    // Collect an early EOF or signal once the owned engine and relay are ready to shut down.
    await startupReady;
    if (stopping) return;
    stopping = true;
    cardContext?.onClose();
    const cardClosed = paymentCard?.close?.();
    trace?.('stop-entry', { signal });
    // Begin the deadline before draining, not after an unanswered call.
    const deadline = setTimeout(() => terminateEngine(signal), 3000);
    deadline.unref();
    const ended = await relay.shutdown();
    trace?.('relay-shutdown', { ended });
    await turnHook?.close();
    if (ended !== false) clearTimeout(deadline);
    terminateEngine(signal);
    await childClosed;
    await cardClosed;
    await stopHelpers(); await appHealth.close(); await relay.close(); process.exit(0);
  }
  finishStartup();
  if (process.stdin.destroyed || process.stdin.readableEnded) void stop();
}
