// Attended only. Importing or --dry-run starts no host resources.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { main as phaseMain, runAttendedSession, parseSpaceOptions } from './space-delivery-live.mjs';
import { jsonChild } from './sitting-process.mjs';
import { desktopEvidence, offspacePlan, runOffspaceSitting, sittingDecisions } from './offspace-sitting.mjs';
import { hoverReceipt } from './offspace-hover.mjs';
import { offspaceBuildPlan } from './offspace-build.mjs';
import { checkedOffspaceTool } from './offspace-tools.mjs';

export const guardDisclosure = 'Bench guard: native overlay checks and event-tap checks are OFF. HID counters, pointer, Space, front app, secure input, live-lock identity and monitor liveness checks are ON.';
export function copyCode(source, destination) {
  cpSync(source, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
  const framework = realpathSync(join(destination, 'Contents/Frameworks/Electron Framework.framework/Electron Framework'));
  if (!framework.startsWith(realpathSync(destination) + '/')) throw Error('CODE_FRAMEWORK_OUTSIDE_COPY');
  return { framework, loaded: 'unverified until native fixture launch' };
}

export function saveDesktopTimeline(bank, records) {
  const path = join(bank, 'desktop.jsonl');
  writeFileSync(path, records.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
  return { path, records: records.length, bytes: statSync(path).size, maxBytes: 256 * 1024 * 1024 };
}
export const placementInstruction = 'Keep Desktop 1 clear under W1 and its entire frame, including the title bar: only Terminal, nothing sensitive. Keep this phase running. Move W1 and the owned allowlist fixture windows to Desktop 2, return to this Terminal on Desktop 1, then run phase 2 in a second local Terminal tab. For M-H, leave one owned non-witness fixture on Desktop 1 and bring it front before confirming hands off; its M5 rows stay inconclusive. Do not move your own windows. The on-Space M-H rows need a fresh bank with --hover-on-space in both phases. The final W1 full-screen rows require a separate attended placement; this runner never toggles full screen or switches Spaces.';
export function offspaceExit(report) {
  return !report.error && report.cleanupConfirmed === true && report.sitting?.stopped === null &&
    report.sitting.rows.length === offspacePlan({ hoverOnSpace: report.sitting.hoverOnSpace }).rows.length && report.sitting.rows.every(r => ['pass', 'observed'].includes(r.status)) ? 0 : 1;
}
export function offspaceSummary(report) {
  const stopped = report.sitting?.stopped ?? report.error;
  const helper = report.helperFaults?.find(row => row.name === report.stoppedHelper);
  const decisions = report.sitting?.decisions ?? {};
  return [stopped ? `Stopped: ${stopped}${helper ? ` (helper: ${helper.name})` : ''}${report.setupFailure?.message ? `. ${report.setupFailure.message}` : ''}` : 'Sitting completed.',
    ...(report.preflightCleanupFailure ? [`Preflight helper cleanup failed: ${report.preflightCleanupFailure}. Check for a leftover offspace-probe process.`] : []),
    `Exit code: ${offspaceExit(report)}. Exit code 1 by design when a row is inconclusive; also used for failed or excluded rows, stops, errors and unconfirmed cleanup.`,
    'report.sitting.decisions:', ...Object.entries(decisions).map(([key, value]) =>
      `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)].join('\n');
}
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
export async function preflightOffspaceHelpers(options, report, { makeChild = jsonChild } = {}) {
  let closing = false, failure;
  const probe = checkedOffspaceTool(options.tools, 'offspace-probe', report.tools ??= {});
  const child = makeChild(probe, ['--serve'], { name: 'offspace-preflight', onFault: error => {
    if (!closing || error.helper?.code !== 0 || error.helper?.signal) {
      (report.helperFaults ??= []).push(error.helper); report.stoppedHelper ??= 'offspace-preflight';
    }
  } });
  try {
    const row = await child.call({ op: 'preflight' }); report.helperReadiness = row;
    let code, message;
    if (row.schema !== 'sleight.offspace-readiness/1' || row.drawing !== false ||
        ['capture', 'input', 'permissionRequests'].some(key => row[key] !== 0) ||
        typeof row.accessibility !== 'boolean' || typeof row.screenRecording !== 'boolean') {
      code = 'OFFSPACE_PREFLIGHT_INVALID'; message = 'The offspace helper returned an invalid permission preflight.';
    } else if (!row.accessibility) {
      code = 'OFFSPACE_ACCESSIBILITY_REQUIRED'; message = 'Accessibility access is missing for the offspace helper under the launching app.';
    } else if (!row.screenRecording) {
      code = 'OFFSPACE_SCREEN_RECORDING_REQUIRED'; message = 'Screen Recording access is missing for the offspace helper under the launching app.';
    }
    if (code) { report.setupFailure = { code, message }; throw Error(code); }
  } catch (error) { failure = error; throw error; }
  finally {
    closing = true;
    try { await child.close(); }
    catch (error) {
      if (!failure) throw error;
      report.preflightCleanupFailure = error.code ?? error.message;
    }
  }
}
export async function createSittingExtension({ witness, receiver, options, report, signal, stop }, deps = {}) {
  const makeChild = deps.makeChild ?? jsonChild;
  const hoverOnSpace = report.sitting?.hoverOnSpace === true;
  let probe, captureProbe, monitor, readiness, closing = false, armed = false, baseline, fatal, lockIdentity, watchdog, abortListener, arranging = false;
  const resources = [];
  const ownedJSON = (command, args, childOptions) => {
    const child = makeChild(command, args, childOptions); resources.push(child);
    return { ...child, async call(row) {
      const from = child.records.length; child.send(row);
      const r = await child.wait(r => r.reply === row.op, row.op === 'fixture-close' ? 50000 : 30000, from);
      if (r.error) throw Object.assign(Error(r.error), { reply: r }); return r;
    } };
  };
  const stopFor = code => { if (!fatal) { fatal = code; stop(code); } };
  const sample = async () => {
    const from = monitor.records.length; monitor.send({ op: 'sample' });
    return monitor.wait(r => r.record === 'desktopSnapshot' && r.reason === 'sample', 3000, from);
  };
  const knownWitness = async () => {
    const s = await receiver.state(), membership = await probe.call({ op: 'membership' });
    if (membership.known !== true || membership.offSpace !== !hoverOnSpace || s.onActiveSpace !== hoverOnSpace || s.secureInput !== false ||
        s.frontPID === s.pid || s.visible !== true || s.miniaturized !== false) throw Error('OFF_SPACE_MEMBERSHIP_REQUIRED');
    return s;
  };
  const guard = {
    records: [],
    async start() {
      lockIdentity = (deps.readLock ?? (() => lstatSync('/tmp/sleight-live.lock')))();
      const r = await readiness.call({ op: 'input-readiness' });
      const { inputReadinessFailure } = await import('./sitting-process.mjs');
      const failure = inputReadinessFailure(r); if (failure) throw Error(failure);
      await knownWitness(); const from = monitor.records.length; await sample(); await sleep(70); baseline = await sample(); armed = true;
      const initial = desktopEvidence(monitor.records.slice(from).filter(r => r.record === 'desktopSnapshot'));
      if (!initial.known) throw Error('DESKTOP_UNAVAILABLE');
      await probe.call({ op: 'arm-desktop' });
      for (const [name, setup] of Object.entries(report.fixtureSetup)) if (!setup.skipped) await probe.call({ op: 'arm-desktop', fixture: name });
      this.records.push(r);
    },
    async check() {
      signal.throwIfAborted();
      const lock = (deps.readLock ?? (() => lstatSync('/tmp/sleight-live.lock')))();
      if (!lock.isDirectory() || lock.isSymbolicLink() || lock.ino !== lockIdentity?.ino || lock.dev !== lockIdentity?.dev) throw Error('LIVE_LOCK_CHANGED');
      if (fatal) throw Error(fatal); if (!armed) throw Error('GUARD_NOT_ARMED');
      const row = await sample();
      if (row.hidFlags !== 0 || row.secureInput !== false || row.menuPID === report.retainedRoot.pid) throw Error('PERSON_OR_TARGET_ACTIVE');
      if (performance.now() - monitor.lastAt > 3000) throw Error('DESKTOP_MONITOR_STALE');
      await knownWitness(); signal.throwIfAborted(); return row;
    },
    async engineWindow(operation) { await this.check(); const r = await operation(); await sleep(150); await this.check(); return r; },
    async close() { armed = false; },
  };
  try {
    const bank = join(options.session, 'fixtures'); mkdirSync(bank, { mode: 0o700 });
    abortListener = () => { try { writeFileSync(join(bank, 'stop'), 'stop\n', { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') report.stopWriteFailed = true; } };
    signal.addEventListener('abort', abortListener, { once: true }); signal.throwIfAborted();
    // VS Code always runs a private application copy and a private profile.
    const installedCode = '/Applications/Visual Studio Code.app';
    if ((deps.exists ?? existsSync)(installedCode)) report.codeCopy = (deps.copy ?? copyCode)(installedCode, join(bank, 'Visual Studio Code.app'));
    for (const name of ['offspace-probe', 'desktop-monitor']) {
      const path = join(options.tools, name), stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('TOOL_UNSAFE');
      report.tools[name] = hash(path);
    }
    const childOptions = name => ({ name, detached: true, onFault: error => {
      if (!closing || error.helper?.code !== 0 || error.helper?.signal) (report.helperFaults ??= []).push(error.helper ?? { name, code: null, signal: null, stderr: '', error: error.code ?? error.message });
      if (!closing) { report.stoppedHelper ??= name; stopFor('OFFSPACE_HELPER_EXIT'); }
    } });
    probe = ownedJSON(join(options.tools, 'offspace-probe'), ['--serve', '--bank', bank], childOptions('offspace-probe'));
    readiness = makeChild(join(options.tools, 'guard'), ['--serve'], childOptions('guard')); resources.push(readiness);
    const initial = await receiver.state();
    if (initial.onActiveSpace !== true) throw Error('ON_SPACE_BIND_REQUIRED');
    report.retainedRoot = await probe.call({ op: 'bind', pid: initial.pid, windowNumber: initial.windowNumber });
    captureProbe = ownedJSON(join(options.tools, 'offspace-probe'), ['--serve'], childOptions('capture-probe'));
    await captureProbe.call({ op: 'bind', pid: initial.pid, windowNumber: initial.windowNumber });
    report.fixtureSetup = {};
    for (const name of ['Calculator', 'TextEdit', 'benchmark-vscode']) { signal.throwIfAborted(); report.fixtureSetup[name] = await probe.call({ op: 'fixture-launch', name }); }
    signal.throwIfAborted();
    monitor = makeChild(join(options.tools, 'desktop-monitor'), ['--desktop-json'], { ...childOptions('desktop-monitor'), maxBytes: 256 * 1024 * 1024, onRecord: row => {
      monitor.lastAt = performance.now();
      if (!armed || arranging || !baseline || row.record !== 'desktopSnapshot') return;
      const changed = desktopEvidence([baseline, row]);
      if (changed.stop) stopFor(changed.stop);
    } }); resources.push(monitor); monitor.lastAt = performance.now();
    await sample();
    watchdog = setInterval(() => { if (armed && !closing && performance.now() - monitor.lastAt > 3000) stopFor('DESKTOP_MONITOR_STALE'); }, 50);
    return { probe, captureProbe, monitor, guard, bank, signal, stop: stopFor,
      async hoverReadiness() {
        await guard.check();
        const row = await readiness.call({ op: 'input-readiness' });
        const { inputReadinessFailure } = await import('./sitting-process.mjs');
        const failure = inputReadinessFailure(row);
        if (failure || Object.values(row.idleMs).some(ms => ms < 2000)) throw Error(failure ?? 'HOVER_IDLE_REQUIRED');
        return row;
      },
      async openSibling() {
        await guard.check(); const before = await sample(); arranging = true;
        try {
          const from = witness.records.length; witness.send({ op: 'sibling-open' });
          const sibling = await witness.wait(r => r.record === 'callback' && r.name === 'siblingReady', 3000, from);
          await sleep(150); const after = await sample();
          const changes = desktopEvidence([before, after]).changes;
          if (changes.some(k => k !== 'windowOrder') || !after.windowOrder.includes(sibling.details.windowNumber) ||
              JSON.stringify(after.windowOrder.filter(id => id !== sibling.details.windowNumber)) !== JSON.stringify(before.windowOrder)) throw Error('SIBLING_PLACEMENT_CHANGED_DESKTOP');
          report.siblingWindow = sibling.details.windowNumber;
          baseline = after;
          await probe.call({ op: 'arm-desktop' });
          for (const [name, setup] of Object.entries(report.fixtureSetup)) if (!setup.skipped) await probe.call({ op: 'arm-desktop', fixture: name });
        } finally { arranging = false; }
      },
      async close() {
        closing = true; armed = false; clearInterval(watchdog); signal.removeEventListener('abort', abortListener); let failure;
        try { const r = await probe.call({ op: 'fixture-close' }); if (r.clean !== true) throw Error('FIXTURE_CLEANUP_UNCONFIRMED'); }
        catch (e) { failure = e; }
        for (const child of [...resources].reverse()) try { await child.close(); } catch (e) { failure ??= e; }
        report.desktopRecords = saveDesktopTimeline(bank, monitor.records);
        report.offspaceRecords = probe.records.map(({ png, ...row }) => row);
        if (failure) throw failure;
      },
    };
  } catch (error) {
    closing = true; clearInterval(watchdog); if (abortListener) signal.removeEventListener('abort', abortListener);
    if (probe) try { const r = await probe.call({ op: 'fixture-close' }); if (r.clean !== true) report.extensionCleanupUnconfirmed = true; } catch { report.extensionCleanupUnconfirmed = true; }
    for (const child of [...resources].reverse()) try { await child.close(); } catch { report.extensionCleanupUnconfirmed = true; }
    throw error;
  }
}
export function createTrialBackend({ witness, receiver, runtime, extension, report, check }, { wait = sleep, now = () => performance.now() } = {}) {
  const { probe, captureProbe, monitor } = extension;
  let hoverTimer, hoverDeadline;
  const snapshot = async () => { const from = monitor.records.length; monitor.send({ op: 'sample' }); return monitor.wait(r => r.reason === 'sample', 3000, from); };
  const command = async (op, name) => {
    const from = witness.records.length; witness.send({ op });
    return witness.wait(r => r.record === 'callback' && r.name === name, 3000, from);
  };
  const endHover = () => { clearTimeout(hoverTimer); hoverTimer = undefined; };
  const beginHover = () => {
    if (hoverDeadline !== undefined) return;
    // Each of the two attended placements gets 45 s, at most 90 s in total.
    hoverDeadline = now() + 45000;
    hoverTimer = setTimeout(() => extension.stop('HOVER_GROUP_DEADLINE'), 45000);
  };
  const hoverCommand = async (op, id) => {
    const from = witness.records.length; witness.send(op === 'hover-reset' ? { op, id } : { op });
    return witness.wait(v => v.record === 'callback' && v.name === op && v.target === 'W1' && v.details.trialId === id, 3000, from);
  };
  const hoverTrial = async (r, n) => {
    beginHover(); const id = `${r.id}-${String(n).padStart(2, '0')}`;
    const from = monitor.records.length, eventFrom = witness.records.length;
    const trial = { id, attempted: false, membershipKnown: false, exact: null };
    const boundedCheck = async () => {
      extension.signal?.throwIfAborted();
      if (now() >= hoverDeadline) throw Error('HOVER_GROUP_DEADLINE');
      await check();
    };
    try {
      await boundedCheck(); await snapshot();
      const membership = await probe.call({ op: 'membership' }), own = await receiver.state();
      trial.membership = membership; trial.witnessBefore = own;
      const active = r.membership === 'on';
      trial.membershipKnown = membership.known === true && typeof membership.offSpace === 'boolean' &&
        own.onActiveSpace === !membership.offSpace;
      if (!trial.membershipKnown || own.onActiveSpace !== active) {
        trial.skipped = true; trial.reason = trial.membershipKnown ? 'SEPARATE_ATTENDED_PLACEMENT_REQUIRED' : 'MEMBERSHIP_UNKNOWN'; return trial;
      }
      if (!Object.values(report.fixtureSetup).some(setup => !setup.skipped && setup.pid === own.frontPID)) {
        trial.skipped = true; trial.reason = 'OWNED_FRONT_APP_REQUIRED'; return trial;
      }
      if (!active && !report.siblingWindow) throw Error('HOVER_W2_REQUIRED');
      trial.reset = await hoverCommand('hover-reset', id);
      if (trial.reset?.details?.priorStateAbsent !== true) throw Error('HOVER_RESET_UNCONFIRMED');
      trial.readiness = await extension.hoverReadiness();
      await wait(200, undefined, { signal: extension.signal }); await boundedCheck(); await snapshot();
      trial.reply = await probe.call({ op: 'hover', target: 'gcs-hover', membership: r.membership });
      trial.attempted = trial.reply.effects === 1;
      const outgoing = trial.reply.outgoing;
      if (!trial.attempted || !Number.isFinite(trial.reply.postTime) || trial.reply.constructorValidated !== true ||
          outgoing?.type !== 5 || outgoing.flags !== 0 || outgoing.targetPID !== own.pid ||
          outgoing.field91 !== own.windowNumber || outgoing.field92 !== own.windowNumber) throw Error('HOVER_POST_UNCONFIRMED');
      await wait(1500, undefined, { signal: extension.signal }); await boundedCheck();
      trial.witnessAfterDwell = await hoverCommand('hover-state', id);
      await wait(500, undefined, { signal: extension.signal }); await boundedCheck();
      const end = await snapshot();
      trial.hover = hoverReceipt(witness.records.slice(eventFrom), { id, windowNumber: own.windowNumber,
        siblingWindow: report.siblingWindow, postTime: trial.reply.postTime, endTime: end.timestamp });
      trial.exact = trial.hover.exact;
      trial.resetAfter = await hoverCommand('hover-reset', id);
      if (trial.resetAfter?.details?.priorStateAbsent !== true) throw Error('HOVER_CLEANUP_UNCONFIRMED');
    } catch (error) {
      trial.error = error.code ?? error.message;
      if (error.reply?.error === 'DESKTOP_UNVERIFIED' && error.reply.delivery === 'not-sent') {
        delete trial.error; trial.skipped = true; trial.reason = 'DESKTOP_UNVERIFIED';
      }
      if (error.reply?.delivery) {
        trial.attempted = error.reply.delivery === 'sent-unverified';
        trial.disposition = { delivery: error.reply.delivery, retry: 'never-in-sitting' };
      }
      if (trial.error) extension.stop?.(trial.error);
    } finally {
      trial.desktop = monitor.records.slice(from).filter(v => v.record === 'desktopSnapshot');
      trial.witnessRecords = witness.records.slice(eventFrom);
    }
    return trial;
  };
  return { check, beginHover, endHover, openSibling: () => extension.openSibling(), async trial(r, n) {
    if (r.phase === 'M-H') return hoverTrial(r, n);
    const from = monitor.records.length, eventFrom = witness.records.length;
    const desktop = () => monitor.records.slice(from).filter(row => row.record === 'desktopSnapshot');
    const trial = { id: `${r.id}-${n}`, attempted: false, membershipKnown: false, exact: null, desktop: [] };
    const id = `${r.id}-${n}`, token = `${r.phase === 'M5' ? 'GCS3B-M5' : 'GCS3'}-${n}-e\u0301-雪-🙂 `;
    try {
      await snapshot();
      const m = await probe.call({ op: 'membership' });
      const own = await receiver.state();
      trial.membershipKnown = m.known === true && m.offSpace === true && own.onActiveSpace === false;
      if (!trial.membershipKnown) { trial.skipped = true; trial.reason = 'MEMBERSHIP_UNKNOWN'; return trial; }
      if (r.fullScreen) {
        const state = await command('delivery-state', 'deliveryState');
        if (state.details.fullScreen !== true) { trial.skipped = true; trial.reason = 'ATTENDED_FULLSCREEN_PLACEMENT_REQUIRED'; return trial; }
      }
      if (r.operation === 'cold') {
        trial.probe = await probe.call({ op: 'cold' }); trial.retainedAlive = trial.probe.retainedAlive;
        trial.exact = typeof trial.retainedAlive === 'boolean' ? trial.retainedAlive === true && trial.probe.retained.every(v => v.returned) &&
          trial.probe.membership?.offSpace === !own.onActiveSpace : null;
      } else if (r.operation === 'app') {
        if (report.fixtureSetup[r.app]?.skipped) { trial.skipped = true; trial.reason = report.fixtureSetup[r.app].reason; return trial; }
        if (r.app === 'benchmark-vscode' && report.fixtureSetup[r.app]?.frameworkVerified !== true) {
          trial.skipped = true; trial.reason = 'PRIVATE_CODE_FRAMEWORK_UNVERIFIED'; return trial;
        }
        const member = await probe.call({ op: 'membership', fixture: r.app });
        trial.membershipKnown = member.known === true && member.offSpace === true;
        if (!trial.membershipKnown) { trial.skipped = true; trial.reason = 'FIXTURE_NOT_PLACED_OFFSPACE'; return trial; }
        trial.attempted = true;
        trial.reply = await extension.guard.engineWindow(() => probe.call({ op: 'app-trial', fixture: r.app, route: r.route, text: token }));
        trial.skipped = trial.reply.skipped; trial.reason = trial.reply.reason; trial.exact = trial.reply.exact ?? null;
      } else if (r.operation === 'negative-text') {
        await command('sibling-focus', 'siblingFocus');
        const before = await receiver.state();
        if (before.keyWindow !== report.siblingWindow || before.siblingFocused !== true || !Array.isArray(before.siblingTextUTF16)) {
          trial.skipped = true; trial.reason = 'NEGATIVE_NOT_ARRANGED'; return trial;
        }
        const keyFrom = witness.records.length;
        try {
          trial.reply = await extension.guard.engineWindow(() => probe.call({ op: 'text', target: 'plain', text: token }));
        } catch (error) {
          if (error.reply?.error !== 'FOCUS_OUTSIDE_ROOT' || error.reply.delivery !== 'not-sent') throw error;
          trial.reply = error.reply;
        }
        await wait(160); const after = await receiver.state();
        trial.keys = witness.records.slice(keyFrom).filter(v => ['event', 'secureEvent'].includes(v.record) && [10, 11, 12].includes(v.type)).length;
        trial.witnessBefore = before; trial.witnessAfter = after;
        trial.exact = trial.reply?.error === 'FOCUS_OUTSIDE_ROOT' && trial.reply.delivery === 'not-sent' && trial.keys === 0 &&
          after.keyWindow === before.keyWindow && after.siblingFocused === true &&
          JSON.stringify(after.siblingTextUTF16) === JSON.stringify(before.siblingTextUTF16);
      } else {
        const kind = ['press', 'click'].includes(r.operation) ? 'click' : 'type';
        const callbackId = `gcs3-click-${n}`;
        const t = { id, kind, callbackId, token }; await receiver.arm(t);
        const before = await receiver.state();
        const target = r.control ? 'gcs-' + r.control : kind === 'click' ? callbackId : 'plain';
        trial.attempted = true;
        if (r.phase === 'M1') await runtime.action(kind === 'click' ? 'click' : 'typeText', kind === 'click' ? { id: callbackId } : token);
        else {
          if (r.operation === 'text') await extension.guard.engineWindow(() => probe.call({ op: 'click', target: 'plain' }));
          if (r.capture) {
            const callbackFrom = witness.records.length;
            const pendingAction = extension.guard.engineWindow(() => probe.call({ op: r.operation, target, text: token }));
            // Observe the owned callback while the action's menu tracking loop runs.
            // A second retained observer captures only W1, independently of the input helper.
            const pendingCapture = (async () => {
              await witness.wait(v => v.record === 'callback' && v.name === 'consequence' && v.target === target, 3000, callbackFrom);
              await wait(80); return captureProbe.call({ op: 'capture' });
            })();
            const [action, capture] = await Promise.allSettled([pendingAction, pendingCapture]);
            if (action.status === 'rejected') throw action.reason;
            if (capture.status === 'rejected') throw capture.reason;
            trial.reply = action.value;
            const path = join(extension.bank, id + '.png'); writeFileSync(path, Buffer.from(capture.value.png, 'base64'), { mode: 0o600, flag: 'wx' });
            trial.capture = { path, sha256: capture.value.sha256, paintedCounterText: capture.value.paintedCounterText, windowNumber: capture.value.windowNumber };
          } else trial.reply = await extension.guard.engineWindow(() => probe.call({ op: r.operation, target, text: token }));
        }
        const receipt = await receiver.finish(t); trial.receipt = receipt;
        const after = await receiver.state();
        if (r.control) {
          trial.controlArrived = witness.records.slice(eventFrom).filter(v => v.record === 'callback' && v.name === 'consequence' && v.target === target).length === 1;
          trial.counterAdvanced = after.paintedClicks === before.paintedClicks + 1;
          trial.captureFresh = trial.capture?.paintedCounterText?.length === 1
            ? trial.capture.paintedCounterText[0] === 'W1 clicks: ' + after.paintedClicks : null;
          trial.exact = trial.controlArrived && trial.counterAdvanced ? trial.captureFresh : false;
        } else trial.exact = receipt.exact === true;
        if (after.siblingCallbacks !== before.siblingCallbacks) trial.exact = false;
        trial.paintedCounter = after.paintedClicks;
      }
      await wait(r.capture ? 2200 : 160); await snapshot();
    } catch (error) {
      trial.error = error.code ?? error.message;
      if (error.reply?.error === 'DESKTOP_UNVERIFIED' && error.reply.delivery === 'not-sent') {
        delete trial.error; trial.skipped = true; trial.reason = 'DESKTOP_UNVERIFIED';
      }
      if (error.reply?.delivery) trial.disposition = { delivery: error.reply.delivery, retry: error.reply.delivery === 'sent-unverified' ? 'read-first' : 'safe' };
      if (r.operation === 'cold' && ['IDENTITY_CHANGED', 'ROOT_UNAVAILABLE'].includes(trial.error)) trial.retainedAlive = false;
    }
    finally {
      trial.desktop = desktop();
      trial.siblingEvents = witness.records.slice(eventFrom).filter(v => v.record === 'event' &&
        report.siblingWindow && [v.windowNumber, v.field91, v.field92].includes(report.siblingWindow)).length;
      if (trial.siblingEvents && r.operation !== 'negative-text') trial.exact = false;
    }
    return trial;
  } };
}
export function validateOffspaceDryRun(plan, build = offspaceBuildPlan) {
  const expected = offspacePlan({ hoverOnSpace: plan.hoverOnSpace });
  if (JSON.stringify(plan) !== JSON.stringify(expected) || expected.rows.length !== (plan.hoverOnSpace ? 2 : 31) ||
      new Set(plan.rows.map(r => r.id)).size !== plan.rows.length ||
      plan.rows.some(r => ![1, 3].includes(r.trials) || !['read', 'engine', 'R1', 'R2', 'R3', 'hover'].includes(r.route)) ||
      !plan.hoverOnSpace && (plan.rows.filter(r => r.phase !== 'M-H').length !== 29 ||
        ['M1-alone-click', 'M1-alone-type'].some(id => plan.rows.find(r => r.id === id)?.trials !== 3))) throw Error('OFFSPACE_PLAN_INVALID');
  return build('/private/tmp/offspace-build-validation');
}
export async function main(args = process.argv.slice(2), deps = {}) {
  if (args.filter(arg => arg === '--hover-on-space').length > 1) throw Error('DUPLICATE_OPTION');
  const hoverOnSpace = args.includes('--hover-on-space'), phaseArgs = args.filter(arg => arg !== '--hover-on-space');
  if (parseSpaceOptions(phaseArgs).runtime !== 'engine') throw Error('ENGINE_ARM_REQUIRED');
  const plan = offspacePlan({ hoverOnSpace }); let extension;
  const instruction = guardDisclosure + ' ' + (hoverOnSpace
    ? 'Keep W1 on the active Space, in the background, with its tooltip button exposed and the real pointer elsewhere. Return to an owned fixture app before confirming hands off. Run phase 2 with --hover-on-space in a second local Terminal tab. No window or Space is moved by the runner.'
    : placementInstruction);
  if (phaseArgs.includes('--dry-run')) validateOffspaceDryRun(plan);
  return phaseMain(phaseArgs, { plan, instruction, reportExit: offspaceExit, runSession: async options => {
    const report = await (deps.runSession ?? runAttendedSession)(options, {
      plan, lockDuringSetup: true, witnessSeconds: plan.witnessSeconds, maximumSeconds: plan.maximumSeconds, reportExit: offspaceExit,
      preflight: (options, report) => (deps.preflight ?? preflightOffspaceHelpers)(options, report),
      usableState: hoverOnSpace ? s => s.onActiveSpace === true && s.visible === true && s.miniaturized === false && s.secureInput === false && s.frontPID !== s.pid : undefined,
      print: () => console.error(`${instruction} Phase 2 deadline: ${plan.maximumSeconds} seconds; witness lifetime: ${plan.witnessSeconds} seconds. Expected combined measurement: 690 seconds (11 minutes 30 seconds), previously 600 seconds. M-H gets at most 45 seconds per placement, 90 seconds combined.`),
      beforePlacement: async context => {
        context.report.schema = plan.schema; context.report.sitting = { ...plan, rows: [], stopped: null, decisions: sittingDecisions([]) };
        extension = await (deps.createExtension ?? createSittingExtension)(context);
        console.error(JSON.stringify({ ownedFixtures: context.report.fixtureSetup })); return extension;
      },
      makeGuard: () => extension.guard,
      measure: async context => {
        context.report.sitting = {}; await runOffspaceSitting(createTrialBackend(context), context.report.sitting, plan);
        context.report.measurement.trials = context.report.sitting.rows.flatMap(row => row.trials.map(t => ({ ...t,
          outcome: t.exact === true ? 'delivered' : t.exact === false ? 'not delivered' : 'inconclusive',
          status: row.status, desktopChanges: desktopEvidence(t.desktop).changes })));
      },
    });
    (deps.print ?? console.error)(offspaceSummary(report));
    return report;
  } });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.code ?? error.message); process.exitCode = 1; });
