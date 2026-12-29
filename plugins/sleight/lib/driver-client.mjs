import { macClientFault as macFault, operationChannel } from './mac-driver/client.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { prepareWindowsHandHost } from './direct-browser/windows-host.mjs';
import { ACTION_METHODS as WINDOWS_ACTION_METHODS, validateActionParams } from './windows-driver/actions.mjs';
import { foregroundFallback } from './windows-driver/routes.mjs';
import { windowBinding as windowsBinding } from './windows-repl/identity.mjs';
import { validCheckpointTimings } from './windows-driver/checkpoint-timings.mjs';
import { windowsDiagnostics } from './windows-driver/diagnostics.mjs';
import { macFocusDiagnostics, rowDialogClause, rowDialogWindow, rowFocusedWindowKind, rowWindowFacts } from './repl/focus-steps.mjs';
import { nativeInputRestrictions, nativeTextDrift, parseNativeInputReceipt } from './repl/target-steps.mjs';
import { macTextReceiver } from './mac-driver/text-receiver.mjs';
import { FIELD_RECEIVER_METHODS, validFieldReceiver } from './mac-driver/field-receiver.mjs';
import { refusalDiagnostic, createRefusalDiagnosticBudget, safariPopupProofReason } from './mac-driver/refusal-diagnostics.mjs';
import { pointerAdvice, pointerReceipt, revealedImageClickUnposted } from './mac-driver/pointer-result.mjs';
import { randomBytes } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { prepareMacDriver } from './mac-driver/build.mjs';
import { validateSemanticArguments } from './mac-driver/semantic.mjs';
import { MAC_DRIVER_SENTENCES, MAC_MENU_BELIEF_SUPERSEDED_NOTICE, MAC_BELIEF_RECOVERY_RELEASED_NOTICE, MAC_DRIVER_PARAM_FIELDS, MAC_INPUT_SOURCE_UNKNOWN_NOTICE, formatMacDriverError, macDesktopNotice, macWindowBinding, macCoordinateHit, macSelectReason } from './mac-driver/errors.mjs';
import { DRIVER_API_VERSION, DRIVER_MAX_BUDGET_MS, DRIVER_CODES, DRIVER_ACTION_METHODS as ACTION_METHODS, DRIVER_CORE_METHODS, DRIVER_SESSION_EXEMPT_METHODS, MAC_ADDRESS_RETURN_MISMATCH_NOTICE, driverContext } from './mac-driver/protocol.mjs';
import { macSelectDelivery } from './mac-driver/select-result.mjs';
const webControlScrollNotice = /* notice */ 'Glide scrolled the control into view.';
const safariPopupPressNotice = /* notice */ 'Glide pressed the Safari select via AXPress.';
const missingSelectFocusSteps = new Set(['responder-focus-missing', 'responder-web-focus-missing', 'responder-web-not-focused']);
const SESSION_EXEMPT_METHODS = new Set(DRIVER_SESSION_EXEMPT_METHODS);
const ownSheetConflicts = ['selectOption', 'checkoutURL', 'bound', 'coordinateReadId', 'rowFill', 'openAddress', 'revealPress',
  'keyboardCommand'];
const MEMOIZED_BUILD_FAILURES = new Set(['APPLE_TOOLS_MISSING', 'HOST_BUILD_FAILED']);
const windowsFault = (code, message = code, unhealthy = false) => Object.assign(new Error(message), { code, unhealthy });
const windowBinding = ({ windowId, processStart }) => ({ windowId, processStart });
// gopen5 r4: a refusal on the tagged open chord or an open step keeps its native refusal site and, for the gate's
// shared site, its source line. Both are bounded integers; nothing else from the helper's fault crosses here.
function openRefusalFacts(call, error) {
  if (!(call.method === 'pressKey' && call.openLocation === true ||
      ['pressKey', 'typeText'].includes(call.method) && call.confirmOpenInput !== undefined)) return {};
  const facts = {};
  if (Number.isSafeInteger(error.refusalSite) && error.refusalSite >= 0 && error.refusalSite <= 999999) facts.refusalSite = error.refusalSite;
  if (Number.isSafeInteger(error.gateLine) && error.gateLine >= 1 && error.gateLine <= 100000) facts.gateLine = error.gateLine;
  return facts;
}
const validBuildHash = value => typeof value === 'string' && value.length === 64 &&
  [...value].every(character => '0123456789abcdef'.includes(character));

export const DRIVER_PROTOCOL = 'sleight.driver/1';
export const WINDOWS_DRIVER_PROTOCOL = 'sleight.windows-driver/1';
export const DRIVER_LINE_LIMIT = 64 * 1024 * 1024;

function validHookCallbacks(value, scope = 'through-next-hook') {
  if (!value || Object.keys(value).sort().join(' ') !== 'callbacks capacity maxUs omitted p50Us p99Us sampled samplesUs saturated scope' ||
      value.scope !== scope || value.capacity !== 8192 ||
      !Number.isInteger(value.callbacks) || value.callbacks < 0 || value.callbacks > 2147483647 ||
      value.sampled !== Math.min(value.callbacks, value.capacity) || value.omitted !== value.callbacks - value.sampled ||
      value.saturated !== (value.callbacks === 2147483647) || !Array.isArray(value.samplesUs) ||
      value.samplesUs.length !== value.sampled || value.samplesUs.some(n => !Number.isFinite(n) || n < 0)) return false;
  if (value.sampled === 0) return value.p50Us === null && value.p99Us === null && value.maxUs === null;
  const sorted = [...value.samplesUs].sort((a, b) => a - b);
  return value.p50Us === sorted[Math.ceil(sorted.length * 0.50) - 1] &&
    value.p99Us === sorted[Math.ceil(sorted.length * 0.99) - 1] &&
    Number.isFinite(value.maxUs) && value.maxUs >= sorted.at(-1);
}

// Construction and import are inert. A call on another platform refuses before preparation.
function parseDriverJSON(bytes) {
  const fail = () => { throw macFault('DRIVER_PROTOCOL', 'Invalid driver JSON.', true); };
  if (bytes.length > DRIVER_LINE_LIMIT) fail();
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('JSON is not UTF-8'); }
  let i = 0;
  const space = () => { while (/[\t\r\n ]/.test(source[i] ?? '\0')) i++; };
  const string = () => {
    const start = i++;
    while (i < source.length) { if (source[i++] === '"') return JSON.parse(source.slice(start, i)); if (source[i - 1] === '\\') i++; }
    fail('unterminated JSON string');
  };
  const value = depth => {
    if (depth > 128) fail('JSON nesting too deep'); space();
    if (source[i] === '"') { string(); return; }
    if (source[i] === '{') {
      i++; space(); const keys = new Set(); if (source[i] === '}') { i++; return; }
      while (i < source.length) {
        space(); if (source[i] !== '"') fail('invalid JSON key'); const key = string();
        if (keys.has(key)) fail('duplicate JSON key'); keys.add(key); space(); if (source[i++] !== ':') fail('invalid JSON colon');
        value(depth + 1); space(); const end = source[i++]; if (end === '}') return; if (end !== ',') fail('invalid JSON object');
      }
    } else if (source[i] === '[') {
      i++; space(); if (source[i] === ']') { i++; return; }
      while (i < source.length) { value(depth + 1); space(); const end = source[i++]; if (end === ']') return; if (end !== ',') fail('invalid JSON array'); }
    } else {
      const token = source.slice(i).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
      if (token) { i += token[0].length; return; }
    }
    fail('invalid JSON value');
  };
  try { value(0); space(); if (i !== source.length) fail('trailing JSON data'); return JSON.parse(source); }
  catch (error) { throw error; }
}

const focusFaults = new Set(macFocusDiagnostics());

// Only fixed focus fields cross stderr, never arbitrary helper output or text.
function focusDiagnostic(line) {
  try {
    const record = JSON.parse(line);
    if (record?.event === 'click-belief') {
      if (!['activation', 'belief-true', 'body', 'deactivation', 'belief-clear', 'complete'].includes(record.phase)) return;
      const safe = { event: record.event, phase: record.phase };
      for (const key of ['elapsedMs', 'budgetLeftMs', 'bodyBudgetLeftMs', 'timeToTrueMs', 'timeToClearMs']) {
        if (!Number.isFinite(record[key]) || record[key] < (key.startsWith('timeTo') ? -1 : 0) || record[key] > 600000) return;
        safe[key] = record[key];
      }
      if (!Number.isSafeInteger(record.budgetCause) || record.budgetCause < 0 || record.budgetCause > 3) return;
      safe.budgetCause = record.budgetCause;
      for (const [key, max] of [['call', Number.MAX_SAFE_INTEGER], ['failureSite', 999999], ['cleanupSite', 999999]]) {
        if (record[key] === undefined) continue;
        if (!Number.isSafeInteger(record[key]) || record[key] < 0 || record[key] > max) return;
        safe[key] = record[key];
      }
      for (const key of ['frontmostBeforePID', 'frontmostAfterPID', 'targetPID', 'belief']) {
        if (!Number.isSafeInteger(record[key]) || record[key] < -1 || record[key] > (key === 'belief' ? 1 : 2147483647)) return;
        safe[key] = record[key];
      }
      return 'sleight: click belief: ' + JSON.stringify(safe);
    }
    if (record?.event === 'coordinate-object') {
      const safe = { event: record.event };
      for (const key of ['equal', 'expectedRole', 'expectedSubrole', 'hitRole', 'hitSubrole']) {
        const max = key === 'equal' ? 1 : key.endsWith('Subrole') ? 8 : 20;
        if (!Number.isSafeInteger(record[key]) || record[key] < (key === 'equal' ? -1 : 0) || record[key] > max) return;
        safe[key] = record[key];
      }
      for (const key of ['expectedFrame', 'hitFrame']) {
        const frame = record[key];
        if (frame !== null && (!Array.isArray(frame) || frame.length !== 4 ||
            frame.some(n => !Number.isFinite(n) || Math.abs(n) > 10000000) || frame[2] <= 0 || frame[3] <= 0)) return;
        safe[key] = frame;
      }
      return 'sleight: coordinate object: ' + JSON.stringify(safe);
    }
    if (record?.event === 'menu-path') {
      if (!['parent-resolve', 'parent-open', 'enabled-poll', 'command-resolve', 'command-press', 'cleanup'].includes(record.phase) ||
          !['begin', 'end'].includes(record.state) || !Number.isFinite(record.elapsedMs) ||
          record.elapsedMs < 0 || record.elapsedMs > 600000) return;
      return 'sleight: menu path: ' + JSON.stringify({ event: record.event, phase: record.phase,
        state: record.state, elapsedMs: record.elapsedMs });
    }
    if (record?.event !== 'keyboard-belief' || typeof record.beliefCleared !== 'boolean') return;
    const safe = { event: record.event, beliefCleared: record.beliefCleared };
    for (const key of ['fakeActiveMs', 'elapsedMs', 'guardMs', 'snapshotMs', 'beliefMs', 'restoreMs']) {
      if (!Number.isFinite(record[key]) || record[key] < 0 || record[key] > 600000) return;
      safe[key] = record[key];
    }
    for (const key of ['checkMs', 'identityMs', 'preflightMs', 'cleanupMs',
      'estimatedKeyMs', 'projectedMs', 'cleanupReserveMs', 'finalGuardMs',
      'phaseAMs', 'witnessAgeMs',
      ...['person', 'boundWindow', 'securePreflight', 'responder'].flatMap(name => [name + 'Ms', name + 'ActiveMs'])]) {
      if (record[key] === undefined) continue;
      if (!Number.isFinite(record[key]) || record[key] < 0 || record[key] > 600000) return;
      safe[key] = record[key];
    }
    for (const key of ['guardCount', 'strokePosts',
      ...['person', 'boundWindow', 'securePreflight', 'responder'].flatMap(name => [name + 'AXCalls', name + 'ActiveAXCalls'])]) {
      if (record[key] === undefined) continue;
      if (!Number.isSafeInteger(record[key]) || record[key] < 0 || record[key] > 600000) return;
      safe[key] = record[key];
    }
    if (record.boundWindowActiveSites !== undefined) {
      const sites = record.boundWindowActiveSites;
      if (!Array.isArray(sites) || sites.length > 16 ||
          sites.some((row, index) => !Array.isArray(row) || row.length !== 2 ||
            !Number.isSafeInteger(row[0]) || row[0] < 10001 || row[0] > 999999 ||
            !Number.isSafeInteger(row[1]) || row[1] < 1 || row[1] > 600000 ||
            (index > 0 && row[0] <= sites[index - 1][0])) ||
          sites.reduce((total, row) => total + row[1], 0) > (safe.boundWindowActiveAXCalls ?? 0)) return;
      safe.boundWindowActiveSites = sites;
    }
    if (record.yielded !== undefined) {
      if (typeof record.yielded !== 'boolean') return;
      safe.yielded = record.yielded;
    }
    if (record.fault !== undefined) {
      if (!focusFaults.has(record.fault)) return;
      safe.fault = record.fault;
    }
    return 'sleight: focus belief: ' + JSON.stringify(safe);
  } catch {}
}

// Only renderer metadata crosses this parser. Never forward arbitrary output.
function rendererDiagnostic(line) {
  if (line === 'sleight: renderer recovery state unavailable; activation disabled.') return line;
  const match = /^sleight: renderer recovery(?: pending)?: (.+)$/.exec(line);
  if (!match) return;
  try {
    const report = JSON.parse(match[1]), safe = {};
    for (const key of ['restored', 'skipped', 'quarantined', 'pruned', 'failed']) {
      if (!Number.isSafeInteger(report[key]) || report[key] < 0) return;
      safe[key] = report[key];
    }
    for (const key of ['retained', 'reasonSaveFailed']) {
      if (report[key] === undefined) continue;
      if (!Number.isSafeInteger(report[key]) || report[key] < 0) return;
      safe[key] = report[key];
    }
    if (typeof report.complete !== 'boolean' || !Array.isArray(report.remaining)) return;
    safe.complete = report.complete;
    for (const key of ['remaining', 'dropped']) {
      if (report[key] === undefined && key === 'dropped') continue;
      if (!Array.isArray(report[key])) return;
      safe[key] = report[key].slice(0, 32).map(row => {
        if (!Number.isInteger(row.pid) || row.pid < 1 || row.pid > 2147483647 ||
            typeof row.processStart !== 'string' || row.processStart.length > 64 ||
            !/^[0-9]+[.][0-9]+$/.test(row.processStart) || /[\r\n]/.test(row.processStart) ||
            typeof row.bundleId !== 'string' || !/^[A-Za-z0-9._+-]{1,255}$/.test(row.bundleId) || /[\r\n]/.test(row.bundleId) ||
            !['AXManualAccessibility', 'AXEnhancedUserInterface'].includes(row.attribute) ||
            !['deadline', 'remove-failed', 'process-unavailable', 'restore-failed', 'already-restored', 'attribute-not-enabled',
              'assistive-technology-running', 'value-changed-since', 'identity-changed', 'lease-unavailable', 'recovery-disabled'].includes(row.reason) &&
            !Object.hasOwn(DRIVER_CODES, row.reason)) throw Error('INVALID_DIAGNOSTIC');
        return Object.fromEntries(['pid', 'processStart', 'bundleId', 'attribute', 'reason'].map(name => [name, row[name]]));
      });
    }
    return 'sleight: renderer recovery: ' + JSON.stringify(safe);
  } catch { return; }
}

// Read identities are protocol fields only at the result/parameter root. Bound
// the walk independently of JSON depth so future compound shapes fail closed.
function hasNestedReadIdentity(root) {
  const pending = [{ value: root, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (++nodes > 50000) return true;
    for (const [key, child] of Object.entries(value)) {
      if (pending.length >= 50000) return true;
      if (key === 'readLineages' || depth > 0 &&
          (key === 'readId' || key === 'afterReadId' || key === 'inputLineage' || key === 'coordinateLineage')) return true;
      if (child && typeof child === 'object') pending.push({ value: child, depth: depth + 1 });
    }
  }
  return false;
}

const readLineageUUID = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;

function decodeReadLineage(g, read, delivered) {
  // Survives object spread in the parent, never JSON or worker structured clone.
  if (Object.hasOwn(read, 'rowKeys')) {
    const keys = read.rowKeys;
    delete read.rowKeys;
    if (!Array.isArray(keys) || keys.length !== 1 || !Array.isArray(keys[0]) || keys[0].length > 10000 ||
        !keys[0].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
    read[Symbol.for('sleight.rowKeys')] = () => keys;
  }
  if (!Object.hasOwn(read, 'inputLineage')) return true;
  if (!rememberReadLineage(g, read.readId, read.inputLineage, delivered)) return false;
  delete read.inputLineage;
  return true;
}

function rememberReadLineage(g, id, token, delivered, bank = g.readLineages) {
  const parts = typeof token === 'string' && token.length <= 96 ? token.split('/') : [];
  if (parts.length !== 3 || !readLineageUUID.test(parts[0]) || !readLineageUUID.test(parts[1]) ||
      !Number.isSafeInteger(id) || id < 1 || parts[2] !== String(id)) return false;
  if (g.readLineageHelper !== undefined && g.readLineageHelper !== parts[0] ||
      [g.readLineages.get(id), g.coordinateLineages.get(id)].some(previous => previous !== undefined && previous !== token)) return false;
  g.readLineageHelper = parts[0];
  if (delivered) {
    bank.set(id, token);
    if (bank.size > 128) bank.delete(bank.keys().next().value);
  }
  return true;
}

export function createDriverClient({ driverPlatform = process.platform, platform = process.platform,
  prepare = driverPlatform === 'win32' ? prepareWindowsHandHost : prepareMacDriver,
  hostOptions = {}, timeoutMs, lineLimit = DRIVER_LINE_LIMIT,
  diagnostics = message => process.stderr.write(message + '\n'),
  minimumApiVersion = DRIVER_API_VERSION, requiredMethods = DRIVER_CORE_METHODS, driveLocked = false, failureMemoMs = 300000,
  actionEvents, stopControl, checkpointTimings = false } = {}) {
  const actionTimeoutMs = timeoutMs ?? 30000;
  timeoutMs ??= 5000;
  const mac = driverPlatform === 'darwin';
  const protocol = mac ? DRIVER_PROTOCOL : WINDOWS_DRIVER_PROTOCOL;
  const methods = mac ? ACTION_METHODS : WINDOWS_ACTION_METHODS;
  const fault = mac ? macFault : windowsFault;
  if (!['darwin', 'win32'].includes(driverPlatform)) throw fault('PLATFORM');
  if (typeof checkpointTimings !== 'boolean' || mac && checkpointTimings) throw fault('INVALID_PARAMS');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
      !Number.isInteger(lineLimit) || lineLimit < 1 || lineLimit > DRIVER_LINE_LIMIT || mac && (
      !Number.isInteger(minimumApiVersion) || minimumApiVersion < 1 || !Array.isArray(requiredMethods) ||
      requiredMethods.some(method => typeof method !== 'string' || !method) || typeof driveLocked !== 'boolean' ||
      !Number.isInteger(failureMemoMs) || failureMemoMs < 1 || failureMemoMs > 3600000)) throw fault('INVALID_PARAMS');
  let generation, starting, retiring = Promise.resolve(), disposed = false, siteLimits = () => false;
  // Reserve the next helper's identity before its first request. Retirement,
  // not a lazy start, invalidates an approval begun with a cold driver.
  let nextHelperToken = Symbol();
  let cancelEpoch = 0, windowsRetirement, windowsTurn = 1, windowsTurnLost = false;
  const pending = new Map(), retireListeners = new Set(), menuRecovery = new Map(), menuSuperseded = new Set(), diagnosticListeners = new Set();
  const operationScope = new AsyncLocalStorage();
  let channel;
  const lastPersonInputs = new Map();
  // A helper restart loses its native window set. Carry the protected reads across it.
  const protectedWindows = new Set();
  let diagnosticCount = 0;
  const privateDiagnosticListeners = new Set(), admitRefusalDiagnostic = createRefusalDiagnosticBudget();
  let unavailable, retirementFailure, userStopped = false, activeStop, stopAfterSuccess = false;
  // Only the helper that took input can release it. A replacement's receipt
  // says nothing about a lost call or modifiers retained by its predecessor.
  let lostInput = false;
  // Native read counters restart at 1. The public range never overlaps an
  // earlier incarnation, including helpers retired without returning a read.
  let readCeiling = 0;
  const cancelledBeforeSend = method => Object.assign(fault('USER_STOPPED'), {
    reason: 'cancel', delivery: 'not-sent', retry: 'safe',
    ...['typeText', 'paste'].includes(method) ? { typed: 0 } : {},
  });
  const stoppedInput = () => Object.assign(fault('USER_STOPPED', MAC_DRIVER_SENTENCES.USER_STOPPED),
    { delivery: 'not-sent', retry: 'safe', next: 'stop-tell-user' });
  const stoppedRetired = g => Object.assign(stoppedInput(), { unhealthy: true, delivery: 'unknown', retry: 'read-first',
    ...g?.menuBeliefs?.size ? { menuBeliefUnconfirmed: true } : {}, stopHelperRetired: true, stopRelease: g?.stopRelease ?? 'unconfirmed' });
  function sendStopControl(g, name, call) {
    if (!g || g.stopped || disposed) return;
    if (name === 'stop' || name === 'release') g.stopRelease = undefined;
    try { g.child.stdin.write(JSON.stringify({ protocol, platform: 'darwin', nonce: g.nonce,
      control: name, ...call !== undefined ? { call } : {} }) + '\n'); }
    catch { stop(g, fault('DRIVER_IO', undefined, true)); }
  }
  function personStop(operation) {
    if (!operation.live || activeStop !== operation || operation.stopRequested) return;
    operation.stopRequested = true;
    operation.abortStart?.();
    userStopped = true;
    if (operation.completed) { stopAfterSuccess = true; return; }
    // A terminal fault has also finished its numeric call. The session
    // releases retained input explicitly instead of cancelling a stale ID.
    if (operation.replied) return;
    const stopBudget = mac ? 450 : 500;
    if (!operation.stopTimer) operation.stopTimer = setTimeout(() => {
      const error = stoppedRetired(operation.g);
      stop(operation.g, error, 'SIGKILL');
    }, stopBudget); // Stop release backstop
    if (operation.id !== undefined) sendStopControl(operation.g, 'stop', operation.id);
  }
  // An end acknowledgement is independent of the native receipt. Host
  // loss still fails closed, but cannot undo an already confirmed Stop.
  async function drainAfter(action, operation, drain) {
    let result, failure;
    try { result = await action; }
    catch (error) { failure = error; }
    try { await drain(); }
    catch (error) {
      if (!operation.replied || failure?.code !== 'USER_STOPPED' || error.code !== 'HAND_HOST_UNAVAILABLE') throw error;
      failure.stopHostUnavailable = true;
      failure.retry = 'read-first';
    }
    if (failure) throw failure;
    return result;
  }
  function stoppedFault(operation, error) {
    const { g } = operation;
    const retire = !operation.replied || error.unhealthy;
    const stopped = retire ? stoppedRetired(g) :
      Object.assign(stoppedInput(), { delivery: 'unknown', retry: 'read-first', requiresRead: true });
    for (const key of ['charactersPosted', 'charactersDelivered', 'personTookOver', 'clipboardChanged', 'rowReturned'])
      if (error[key] !== undefined) stopped[key] = error[key];
    if (retire) stop(g, stopped, 'SIGKILL');
    return stopped;
  }
  function stop(g, error, signal) {
    if (!g) return;
    if (mac && g.menuBeliefs?.size) {
      for (const [key, record] of g.menuBeliefs) menuRecovery.set(key, record);
      error.menuBeliefUnconfirmed = true;
    }
    if (g.stopped) return;
    // A reset or failed peer may have unreported physical Escape evidence.
    // Keep input closed until the trusted parent ends this logical turn.
    if (!mac && g.turn === windowsTurn) windowsTurnLost = true;
    g.stopped = true;
    if (mac && (g.heldModifiers?.size || g.unconfirmedInput)) lostInput = true;
    if (generation === g) {
      generation = undefined;
      nextHelperToken = Symbol();
      // Retained read IDs and element maps belong to this helper incarnation.
      for (const listener of retireListeners) {
        try { listener(error); }
        catch { retirementFailure ??= Object.assign(fault('DRIVER_UNHEALTHY', undefined, true), { delivery: 'not-sent', retry: 'safe' }); }
      }
    }
    for (const [id, call] of pending) if (call.g === g) {
      if (mac && (call.action || call.operation) && (!call.operation?.cancelBeforeInput || call.operation.cleanup)) lostInput = true;
      clearTimeout(call.timer); pending.delete(id);
      call.reject(mac && call.action && error.delivery === undefined
        ? Object.assign(fault(error.code, error.message, error.unhealthy), error, { delivery: 'unknown', retry: 'read-first' }) : error);
    }
    g.parts = []; g.bytes = 0;
    try { g.actionWire?.close(); g.geometryWire?.close(); } catch {}
    // The handle belongs to this client; never signal a PID found through inventory.
    if (!g.closed) {
      retiring = g.closedPromise; g.child.kill(signal);
      if (mac) {
        g.killTimer = setTimeout(() => { if (!g.closed) g.child.kill('SIGKILL'); }, 1000);
        g.killTimer.unref?.();
      }
    }
  }
  async function waitForRetirement() {
    if (!mac) return retiring;
    let timer;
    try { await Promise.race([retiring, new Promise((_, reject) => { timer = setTimeout(() => reject(fault('DRIVER_RETIRE_TIMEOUT', undefined, true)), 3000); })]); }
    finally { clearTimeout(timer); }
  }
  function response(g, bytes, progressOwner) {
    const invalidMacReply = (protocolStep, message) =>
      stop(g, Object.assign(fault('DRIVER_PROTOCOL', message, true), { protocolStep }));
    let value;
    try { value = mac ? parseDriverJSON(bytes) : JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch {
      if (mac) return invalidMacReply('wire-json', 'Invalid driver response.');
      return stop(g, fault('DRIVER_PROTOCOL', 'Invalid driver response.', true));
    }
    if (mac && value?.control === 'released') {
      if (value.protocol !== protocol || value.platform !== 'darwin' || value.nonce !== g.nonce ||
          Object.keys(value).sort().join() !== 'control,nonce,platform,protocol,release' ||
          !['posted', 'unconfirmed'].includes(value.release)) return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      g.stopRelease = value.release;
      return;
    }
    const call = pending.get(value?.id);
    if (mac && (call?.personStart || value?.control === 'person-started')) {
      if (!call?.personStart || call.g !== g || progressOwner || value.control !== 'person-started' ||
          value.protocol !== protocol || value.platform !== 'darwin' || value.nonce !== g.nonce ||
          Object.keys(value).sort().join() !== 'control,id,nonce,platform,protocol')
        return invalidMacReply('person-start');
      pending.delete(value.id);
      clearTimeout(call.timer);
      call.resolve({ generation: g.token, id: value.id });
      return;
    }
    if (mac && value?.checkpoint === 'operation') {
      try {
        if (!call?.channel || call.g !== g || progressOwner) throw fault('DRIVER_PROTOCOL');
        const reply = call.channel.progress(value);
        if (reply) response(g, Buffer.from(JSON.stringify(reply)), call.channel);
      } catch { invalidMacReply('operation-progress'); }
      return;
    }
    if (mac && !value?.checkpoint && call?.stepOwner !== progressOwner) return invalidMacReply('operation-owner');
    if (mac && call?.channel && value?.ok) {
      try { call.channel.validate(value.result); }
      catch { return invalidMacReply('operation-terminal'); }
    }
    if (mac && value?.checkpoint !== undefined) {
      const field = value.checkpoint === 'field-receiver';
      const select = value.checkpoint === 'select-options';
      const payload = field ? 'receiver' : select ? 'labels' : 'observation';
      if (Object.keys(value).filter(key => key !== payload).sort().join(' ') !== 'checkpoint id nonce platform protocol' ||
          value.protocol !== protocol || value.platform !== 'darwin' || value.nonce !== g.nonce ||
          !field && !select && value.checkpoint !== 'person-wait' || !call || call.g !== g || !call.action || call.checkpoint ||
          field && (call.params.checkFieldReceiver !== true || !validFieldReceiver(value.receiver)) ||
          select && (call.method !== 'click' || call.params.selectKeys !== true || !Array.isArray(value.labels) ||
            value.labels.length < 1 || value.labels.length > 64 ||
            value.labels.some(label => typeof label !== 'string' || !label.isWellFormed() || Buffer.byteLength(label) > 1024)))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid admission checkpoint.', true));
      // Protection 3 (D157): the caller's payment policy judges the options the arrows land on (beforeInput's third
      // argument) before any key. Its refusal comes back as the call's error; a call without one sends no arrows.
      if (select && call.cancelled) { control(g, value.id, 'cancel'); return; }
      if (value.observation !== undefined) {
        const observation = value.observation, publicRead = g.readBase + observation?.readId;
        if (!observation || typeof observation.text !== 'string' || !Number.isSafeInteger(observation.readId) ||
            observation.readId < 1 || !Number.isSafeInteger(publicRead) || !observation.window ||
            observation.checkpointReason !== undefined &&
              !['own-reveal', 'person-before-effect', 'person-after-effect'].includes(observation.checkpointReason) ||
            observation.window.windowId !== call.params.windowId || observation.window.processStart !== call.params.processStart ||
            Object.hasOwn(observation, 'coordinateLineage') || hasNestedReadIdentity(observation) || !decodeReadLineage(g, observation, false))
          return stop(g, fault('DRIVER_PROTOCOL', 'Invalid pause observation.', true));
        // Reserve the exposed id across helper restarts. Only a completed
        // reply can put its stamp in the delivered-read cache.
        readCeiling = Math.max(readCeiling, publicRead);
        observation.readId = publicRead;
      }
      call.checkpoint = true;
      Promise.resolve().then(async () => {
        if (call.cancelled || typeof call.beforeInput !== 'function') throw fault('PERSON_TOOK_OVER');
        await call.beforeInput(value.observation, field ? value.receiver : undefined, select ? value.labels : undefined);
      }).then(() => {
        if (pending.get(value.id) !== call) return;
        call.checkpoint = false;
        try { call.confirmOpenInput?.(); }
        catch (error) { call.guardFailure = error; }
        control(g, value.id, call.cancelled || call.guardFailure ? 'deny' : 'allow');
      }, error => {
        call.guardFailure = error;
        if (pending.get(value.id) === call) control(g, value.id, 'deny');
      });
      return;
    }
    if (!mac) {
      const lateCancel = g.lateCancels.has(value?.id);
      const keys = value && typeof value === 'object' ? Object.keys(value).sort().join(' ') : '';
      if (value?.protocol !== protocol || value.nonce !== g.nonce || (!call || call.g !== g) && !lateCancel ||
          typeof value.ok !== 'boolean' || keys !== (value.ok ? 'id nonce ok protocol result' : 'error id nonce ok protocol') ||
          !value.ok && (typeof value.error?.code !== 'string' || typeof value.error?.message !== 'string' ||
            typeof value.error?.unhealthy !== 'boolean' || 'pointerRefusal' in value.error || 'pasteRefusal' in value.error)) return stop(g, fault('DRIVER_PROTOCOL', 'Invalid driver envelope.', true));
      if (!value.ok) {
        const error = value.error;
        if (('delivery' in error || 'retry' in error) &&
            (!['not-sent', 'sent-unverified', 'sent-verified', 'unknown'].includes(error.delivery) ||
              error.retry !== (error.delivery === 'not-sent' && error.code !== 'CLIPBOARD_CHANGED' ? 'safe' : 'read-first')) ||
            'reason' in error && (typeof error.reason !== 'string' || !/^[a-z][a-z-]{0,79}$/.test(error.reason)) ||
            'typed' in error && (!Number.isSafeInteger(error.typed) || error.typed < 0) ||
            'personTookOver' in error && typeof error.personTookOver !== 'boolean' ||
            'limits' in error && (!Array.isArray(error.limits) || error.limits.length > 64 ||
              error.limits.some(limit => typeof limit !== 'string' || limit.length > 256 || /[\x00-\x1f\x7f]/.test(limit))))
          return stop(g, fault('DRIVER_PROTOCOL', 'Invalid driver error disposition.', true));
      }
      const report = value.ok ? value.result : value.error;
      // Malformed optional telemetry is dropped, without changing the verdict.
      const diagnostic = windowsDiagnostics(report);
      if (report && typeof report === 'object') {
        delete report.lifecycleEvents; delete report.identityChecks;
        Object.assign(report, diagnostic);
      }
      if (report && (Object.hasOwn(report, 'escapeStops') && (!Number.isSafeInteger(report.escapeStops) || report.escapeStops < 0) ||
          Object.hasOwn(report, 'counters') && (!report.counters || typeof report.counters !== 'object' || Array.isArray(report.counters) ||
            Object.keys(report.counters).sort().join(' ') !== 'captures finalReads patternCalls postedMessages uiaFetches' ||
            Object.values(report.counters).some(n => !Number.isSafeInteger(n) || n < 0))))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid driver operation counts.', true));
      if (call?.method === 'cancel' || lateCancel) {
        const target = call?.cancelTarget ?? g.lateCancels.get(value.id);
        if (value.ok && (value.result?.cancelled !== target || typeof value.result?.inFlight !== 'boolean'))
          return stop(g, fault('DRIVER_PROTOCOL', 'Invalid cancel response.', true));
        if (lateCancel) { g.lateCancels.delete(value.id); return; }
      }
      if (['turn-start', 'turn-end'].includes(call?.method) && value.ok && (
          Object.keys(value.result ?? {}).filter(key => ['lifecycleEvents', 'identityChecks'].includes(key) || call.method === 'turn-end' && key === 'escapeStops' ? false : checkpointTimings && call.method === 'turn-end' &&
            ['checkpointTimings', 'checkpointTimingSamples'].includes(key) ? false : true).sort().join(' ') !== (call.method === 'turn-end' &&
            Object.hasOwn(value.result ?? {}, 'hookCallbacks') ?
              (Object.hasOwn(value.result, 'hookOwnCallbacks') ? 'active hookCallbacks hookOwnCallbacks turn' : 'active hookCallbacks turn') : 'active turn') ||
          value.result.turn !== call.turn || value.result.active !== (call.method === 'turn-start')))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid turn response.', true));
      if (call?.method === 'turn-end' && value.ok && Object.hasOwn(value.result, 'hookCallbacks') &&
          !validHookCallbacks(value.result.hookCallbacks))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid hook callback samples.', true));
      if (call?.method === 'turn-end' && value.ok && Object.hasOwn(value.result, 'hookOwnCallbacks') &&
          (!validHookCallbacks(value.result.hookOwnCallbacks, 'before-next-hook') ||
            value.result.hookOwnCallbacks.callbacks !== value.result.hookCallbacks.callbacks ||
            value.result.hookOwnCallbacks.maxUs > value.result.hookCallbacks.maxUs ||
            value.result.hookOwnCallbacks.samplesUs.some((n, i) => n > value.result.hookCallbacks.samplesUs[i])))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid own hook callback samples.', true));
      if (value.ok && (Object.hasOwn(value.result ?? {}, 'checkpointTimings') || Object.hasOwn(value.result ?? {}, 'checkpointTimingSamples')) &&
          (!checkpointTimings || ['ping', 'cancel', 'turn-start'].includes(call?.method) || !validCheckpointTimings(value.result)))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid checkpoint samples.', true));
      clearTimeout(call.timer); pending.delete(value.id);
      if (value.ok) call.resolve(value.result);
      else {
        const error = Object.assign(fault(value.error.code, value.error.message, value.error.unhealthy),
          Object.fromEntries(['delivery', 'retry', 'reason', 'typed', 'personTookOver', 'limits', 'escapeStops', 'counters']
            .filter(key => Object.hasOwn(value.error, key)).map(key => [key, value.error[key]])), diagnostic);
        if (error.reason === 'hook-unhook-exhausted') error.unhealthy = true;
        call.reject(error);
        if (error.unhealthy) stop(g, error);
      }
      return;
    }
    const keys = value && typeof value === 'object' ? Object.keys(value).filter(key => key !== 'context').sort().join(' ') : '';
    const contextOK = value?.ok ? !Object.hasOwn(value, 'context') :
      (value?.context === undefined && call?.context === undefined || value?.context && call?.context &&
        Object.keys(value.context).length === Object.keys(call.context).length &&
        Object.keys(value.context).every(key => value.context[key] === call.context[key]));
    if (value?.protocol !== DRIVER_PROTOCOL || value.platform !== 'darwin' || value.nonce !== g.nonce || !call || call.g !== g ||
        !contextOK || typeof value.ok !== 'boolean' || keys !== (value.ok ? 'id nonce ok platform protocol result' : 'error id nonce ok platform protocol') ||
        !value.ok && (typeof value.error?.code !== 'string' || typeof value.error?.message !== 'string' ||
          typeof value.error?.unhealthy !== 'boolean' || !Object.hasOwn(DRIVER_CODES, value.error?.code ?? '') ||
          value.error.next !== DRIVER_CODES[value.error.code]?.next)) return invalidMacReply('wire-envelope', 'Invalid driver envelope.');
    if (value.ok && (!value.result || typeof value.result !== 'object' || Array.isArray(value.result))) return invalidMacReply('wire-result');
    if (value.ok && Object.hasOwn(value.result, 'firefoxOpenTab') &&
        (call.method !== 'pressKey' || call.openLocation !== true || value.result.window?.bundleId !== 'org.mozilla.firefox' ||
          value.result.keysDelivered !== 1 || !['ready', 'unproved', 'baseline-unavailable', 'foreground-changed'].includes(value.result.firefoxOpenTab)))
      return invalidMacReply('firefox-open-focus');
    const keySendPhases = (value.ok ? value.result : value.error).keySendPhases;
    if (keySendPhases !== undefined && (call.method !== 'pressKey' || call.openLocation !== true ||
        !Array.isArray(keySendPhases) || keySendPhases.length > 16 || keySendPhases.some(row =>
          !Array.isArray(row) || row.length !== 3 || !row.every(Number.isSafeInteger) ||
          row[0] < 1 || row[0] > 7 || row[1] < 1 || row[1] > 3 || row[2] < 0 || row[2] > 999999)))
      return invalidMacReply('wire-result', 'Invalid keyboard phase receipt.');
    const { textDrift, launchRestore, restrictions } = parseNativeInputReceipt(value.ok ? value.result : value.error,
      call.method, call.charactersRequested, value.ok);
    function withRestrictions(error) {
      if (restrictions.person || restrictions.clipboard || restrictions.completeAX || restrictions.launchRestore) {
        Object.defineProperty(error, nativeInputRestrictions, { value: restrictions });
        if (restrictions.person) error.personTookOver = true;
        if (restrictions.clipboard) error.clipboardChanged = true;
      }
      return error;
    }
    function invalidNativeDisposition(protocolStep, message) {
      // Attach the authenticated restrictions only to this reply. Other
      // requests retired with this helper get the ordinary lost reply.
      const error = Object.assign(fault('DRIVER_PROTOCOL', message, true),
        { protocolStep, delivery: 'unknown', retry: 'read-first' });
      if (call.action || call.operation) g.unconfirmedInput = true;
      clearTimeout(call.timer); pending.delete(value.id);
      g.geometryWire?.finish(value.id);
      stop(g, error);
      call.reject(withRestrictions(Object.assign(fault(error.code, error.message, error.unhealthy), error)));
    }
    if (textDrift === null) return invalidNativeDisposition('wire-text-drift', 'Invalid native text disposition.');
    if (launchRestore === false) return invalidNativeDisposition('wire-launch-restore', 'Invalid launch restoration receipt.');
    const cap = value.ok ? value.result?.personWaitCapMs : value.error?.personWaitCapMs;
    if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 0 || cap > 30000))
      return stop(g, fault('DRIVER_PROTOCOL', 'Invalid person wait cap.', true));
    const personWait = value.ok ? value.result?.waitedForPersonMs : value.error?.waitedForPersonMs;
    if (personWait !== undefined && (!Number.isSafeInteger(personWait) || personWait < 0 || personWait > 30000))
      return stop(g, fault('DRIVER_PROTOCOL', 'Invalid person wait receipt.', true));
    // strip2 F8 (D157): replies are checked for shape. Any well-formed delivery and retry pair is accepted; only a
    // malformed value stops the helper.
    const deliveries = ['not-sent', 'sent-unverified', 'sent-verified', 'unknown'], retries = ['safe', 'read-first'];
    if (value.ok && 'clipboardChanged' in value.result &&
        (typeof value.result.clipboardChanged !== 'boolean' || value.result.clipboardChanged &&
          (!deliveries.includes(value.result.delivery) || !retries.includes(value.result.retry)))) {
      return invalidNativeDisposition('wire-result', 'Invalid clipboard change result.');
    }
    if (!value.ok) {
      const error = value.error, hasDisposition = 'delivery' in error || 'retry' in error;
      if ('field' in error && !MAC_DRIVER_PARAM_FIELDS.includes(error.field))
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid parameter diagnostic.', true));
      if (DRIVER_CODES[error.code].unhealthy && !error.unhealthy ||
          (hasDisposition || call.action) && (!deliveries.includes(error.delivery) || !retries.includes(error.retry)) ||
          'clipboardChanged' in error && typeof error.clipboardChanged !== 'boolean' ||
          'personTookOver' in error && typeof error.personTookOver !== 'boolean' ||
          'targetRole' in error && !['button', 'container', 'sheet', 'dialog', 'other'].includes(error.targetRole) ||
          'clipboard' in error && error.clipboard !== 'untouched' ||
          'textInput' in error && !['unsupported', 'unsupported-controls'].includes(error.textInput) ||
          'pointerRefusal' in error && !['incomplete-ancestry', 'reorder'].includes(error.pointerRefusal) ||
          'menuRefusal' in error && !['menu-compound', 'not-requested', 'person-popup'].includes(error.menuRefusal) ||
          'hoverTarget' in error && !(Number.isSafeInteger(error.hoverTarget) && error.hoverTarget >= 0 && error.hoverTarget <= 10000) ||
          'cleanup' in error && !['confirmed', 'unconfirmed'].includes(error.cleanup) ||
          'hoverRefusal' in error && !['actions', 'qualification', 'stop'].includes(error.hoverRefusal) ||
          'pasteRefusal' in error && error.pasteRefusal !== 'busy' ||
          'fakeActiveMs' in error && (!Number.isFinite(error.fakeActiveMs) || error.fakeActiveMs < 0) ||
          ['focusChanged', 'focusRestored', 'focusedNamedElement', 'compositionBypassed', 'textBeliefFallback'].some(key => key in error && typeof error[key] !== 'boolean') ||
          'charactersPosted' in error && (!Number.isSafeInteger(error.charactersPosted) || error.charactersPosted < 0) ||
          'charactersDelivered' in error && (!Number.isSafeInteger(error.charactersDelivered) || error.charactersDelivered < 0)) return invalidNativeDisposition('wire-error-disposition', 'Invalid driver error disposition.');
      if ('stopRelease' in error && !['posted', 'unconfirmed'].includes(error.stopRelease))
        return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      if ('matchCount' in error && (!Number.isSafeInteger(error.matchCount) ||
          error.matchCount < 2 || error.matchCount > 1_048_576)) return stop(g, fault('DRIVER_PROTOCOL', 'Invalid semantic match count.', true));
      if ('safariPopupProof' in error && (call.method !== 'click' || error.code !== 'STALE_ELEMENT' ||
          error.delivery !== 'not-sent' || !safariPopupProofReason(error.safariPopupProof)))
        return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      if ('windowBinding' in error && !macWindowBinding(error.windowBinding)) return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      if ('coordinateHit' in error && !macCoordinateHit(error.coordinateHit))
        return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      if ('clickPost' in error && (!call.numberedClick || !revealedImageClickUnposted(error, call.method)))
        return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      if ('textReceiver' in error && !macTextReceiver(error.textReceiver))
        return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
      if ('pointerAdvice' in error && !pointerAdvice(error.pointerAdvice))
        return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
    }
    if (value.ok && value.result.textReceiver !== undefined && (call.method !== 'typeText' ||
        value.result.direct?.reason !== 'focus-changed' || !macTextReceiver(value.result.textReceiver)))
      return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
    if (value.ok && value.result.textAlreadyPresent !== undefined && (call.method !== 'typeText' ||
        value.result.delivery !== 'not-sent' || value.result.textAlreadyPresent !== true))
      return stop(g, fault('DRIVER_PROTOCOL', undefined, true));
    if (mac && value.ok && value.result.valueReadback === 'formatted' &&
        (call.method !== 'setValue' || !deliveries.includes(value.result.delivery)))
      return invalidMacReply('wire-formatted-value');
    if (mac && value.ok && Object.hasOwn(value.result, 'addressReturnMismatch')) {
      const result = value.result;
      if (result.addressReturnMismatch !== true || result.truncated !== false || typeof result.text !== 'string' ||
          !(call.method === 'pressKey' && result.delivery === 'sent-unverified' ||
            ['getApp', 'getAXState', 'getAXStateAndScreenshot'].includes(call.method)))
        return invalidMacReply('wire-address-return');
      delete result.addressReturnMismatch;
      result.notices = [...result.notices ?? [], MAC_ADDRESS_RETURN_MISMATCH_NOTICE];
    }
    if (mac && value.ok && Object.hasOwn(value.result, 'openStepToken') &&
        (call.method !== 'appModals' || call.openEnvelopePhase !== 'start' || value.result.modal !== null ||
         typeof value.result.openStepToken !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.result.openStepToken)))
      return invalidMacReply('open-step-token');
    if (value.ok && value.result.pointerReceipt !== undefined) {
      const receipt = pointerReceipt(value.result.pointerReceipt, call.method);
      if (!receipt || receipt.effect === 'value-changed' && value.result.requiresRead !== true)
        return stop(g, fault('DRIVER_PROTOCOL', 'Invalid pointer outcome.', true));
      value.result.pointerReceipt = receipt;
    }
    if (value.ok && hasNestedReadIdentity(value.result))
      return invalidMacReply('wire-nested-read-id', 'Nested read identity in driver result.');
    if (value.ok && ['getAXState', 'getApp'].includes(call.method)) {
      const { text, window } = value.result;
      if (typeof text !== 'string') return invalidMacReply('read-text');
      if (typeof window?.windowId !== 'string' || typeof window?.processStart !== 'string') return invalidMacReply('read-window');
      if (!Object.hasOwn(value.result, 'readId')) return invalidMacReply('read-id');
    }
    if (value.ok && mac && !decodeReadLineage(g, value.result, true)) return invalidMacReply('read-lineage');
    if (value.ok && mac && value.result.document?.protected === true && value.result.window) {
      const { windowId, processStart } = value.result.window;
      protectedWindows.add(windowId + '|' + processStart);
    }
    if (value.ok && mac && (Object.hasOwn(value.result, 'coordinateReadId') || Object.hasOwn(value.result, 'coordinateLineage'))) {
      const nativeRead = value.result.coordinateReadId, publicRead = g.readBase + nativeRead;
      if (!Number.isSafeInteger(nativeRead) || nativeRead < 1 || !Number.isSafeInteger(publicRead))
        return invalidMacReply('coordinate-read-id');
      if (Object.hasOwn(value.result, 'coordinateLineage')) {
        if (!['getScreenshot', 'getAXStateAndScreenshot'].includes(call.method) ||
            !rememberReadLineage(g, nativeRead, value.result.coordinateLineage, true, g.coordinateLineages))
          return invalidMacReply('coordinate-read-lineage');
        delete value.result.coordinateLineage;
      }
      readCeiling = Math.max(readCeiling, publicRead);
      value.result.coordinateReadId = publicRead;
    }
    if (value.ok && (Object.hasOwn(value.result, 'readId') || mac && Object.hasOwn(value.result, 'ownSheet'))) {
      const nativeRead = value.result.readId, publicRead = g.readBase + nativeRead;
      if (!Number.isSafeInteger(nativeRead) || nativeRead < 1 || !Number.isSafeInteger(publicRead))
        return invalidMacReply('read-id');
      if (mac && Object.hasOwn(value.result, 'ownSheet')) {
        const sheet = value.result.ownSheet;
        if (!sheet || !Array.isArray(sheet.created) || !sheet.created.length ||
            !sheet.created.every(id => Number.isSafeInteger(id) && id > 0 && id <= nativeRead) ||
            sheet.keyboardReadId !== sheet.created.at(-1)) return invalidMacReply('read-id');
        sheet.created = sheet.created.map(id => g.readBase + id);
        sheet.keyboardReadId += g.readBase;
      }
      readCeiling = Math.max(readCeiling, publicRead);
      value.result.readId = publicRead;
    }
    if (value.ok && Array.isArray(call.modifierChange?.keys)) {
      const held = g.heldModifiers ??= new Set();
      for (const key of call.modifierChange.keys)
        call.modifierChange.state === 'down' ? held.add(key) : held.delete(key);
    }
    // Only a posted receipt accounts for a release request. Any other unsent call held nothing of its own.
    const asksRelease = mac && call.operation?.cleanup;
    if (asksRelease || !value.ok && (value.error.code === 'USER_STOPPED' || value.error.stopRelease === 'unconfirmed')) {
      if (value.error?.stopRelease === 'posted') {
        g.heldModifiers?.clear();
        g.unconfirmedInput = false;
        g.nothingHeld = true;
      } else if (asksRelease || !call.operation?.cancelBeforeInput || value.error.stopRelease === 'unconfirmed') g.unconfirmedInput = true;
    }
    // The replies below that retire this helper have already left `pending`, so stop() can't count
    // their input. Without a posted release, nobody can say what it left held.
    const reply = value.ok ? value.result : value.error;
    if (reply.unhealthy === true && (call.action || call.operation && !call.operation.cleanup) && !call.operation?.cancelBeforeInput &&
        reply.delivery !== 'not-sent' && reply.stopRelease !== 'posted') g.unconfirmedInput = true;
    if (call.operation && !call.operation.cleanup) {
      call.operation.replied = true;
      call.operation.physicalEscape = !value.ok && value.error.code === 'USER_STOPPED' && value.error.physicalEscape === true;
      call.operation.released = !value.ok && value.error.code === 'USER_STOPPED' && value.error.stopRelease === 'posted';
    }
    const rowRelease = call.method === 'drag' && (!value.ok || reply.personPaused === true) && reply.rowReturned === true ? { rowReturned: true } : undefined;
    if (call.method === 'typeText' || rowRelease) {
      const owner = call.stepOwner ?? call.operation;
      const { charactersPosted, charactersDelivered } = reply;
      owner?.recordProgress?.(rowRelease ?? { charactersPosted, charactersDelivered });
    }
    clearTimeout(call.timer); pending.delete(value.id);
    g.geometryWire?.finish(value.id);
    if (call.guardFailure) {
      const result = value.ok ? value.result : value.error;
      const guardError = withRestrictions(Object.assign(call.guardFailure, {
        ...rowRelease,
        delivery: result.delivery ?? 'unknown',
        retry: call.guardFailure.retry === 'read-first' ? 'read-first' : result.retry ?? 'read-first',
        ...result.clipboardChanged === true ? { clipboardChanged: true, retry: 'read-first' } : {},
        ...result.timing ? { timing: result.timing } : {},
        ...result.waitedForPersonMs !== undefined ? { waitedForPersonMs: result.waitedForPersonMs } : {},
        ...result.personWaitCapMs !== undefined ? { personWaitCapMs: result.personWaitCapMs } : {},
      }));
      if (textDrift) {
        Object.defineProperty(guardError, nativeTextDrift, { value: textDrift });
        for (const key of ['charactersPosted', 'charactersDelivered']) if (Object.hasOwn(textDrift, key)) guardError[key] = textDrift[key];
      }
      call.reject(guardError);
      if (!value.ok && value.error.unhealthy) stop(g, fault(value.error.code, undefined, true));
      return;
    }
    if (call.operation && !call.operation.cleanup && value.ok) call.operation.completed = true;
    if (value.ok && value.result.clipboardChanged === true) {
      const result = value.result;
      const error = Object.assign(fault('CLIPBOARD_CHANGED', MAC_DRIVER_SENTENCES.CLIPBOARD_CHANGED, result.unhealthy === true),
        { delivery: result.delivery, retry: 'read-first', clipboardChanged: true },
        Object.fromEntries(['timing', 'menuFallbackCount', 'charactersDelivered', 'charactersPosted', 'focusChanged', 'focusRestored', 'focusedNamedElement', 'compositionBypassed', 'textBeliefFallback', 'personTookOver', 'waitedForPersonMs', 'personWaitCapMs', 'step'].filter(key => Object.hasOwn(result, key)).map(key => [key, result[key]])));
      if (call.context) error.context = call.context;
      call.reject(error);
      if (error.unhealthy) stop(g, error);
      return;
    }
    if (value.ok) {
      if (value.result.delivery === 'sent-unverified' &&
          (value.result.observation === 'unavailable' || ['setValue', 'performSecondaryAction', 'paste'].includes(call.method) || call.method === 'click' && value.result.semanticPress === true)) {
        value.result.note = call.method === 'setValue' && value.result.valueReadback === 'uncommitted'
          ? 'The field value was written. The app has yet to commit the name.' +
            (call.params?.rowFill ? '' : ' Rename its list row with app.fill(<row>, "<name>").')
          : MAC_DRIVER_SENTENCES.ACTION_UNCONFIRMED;
      }
      const { webControlScrolled, safariPopupPressed } = value.result;
      if (webControlScrolled === true && call.method === 'click')
        value.result.notices = [...value.result.notices ?? [], webControlScrollNotice];
      if (safariPopupPressed === true && ['click', 'performSecondaryAction'].includes(call.method))
        value.result.notices = [...value.result.notices ?? [], safariPopupPressNotice];
      call.resolve(value.result);
      if (value.result.unhealthy === true) stop(g, fault('DRIVER_UNHEALTHY', undefined, true));
    }
    else {
      // The closed helper table has no contention code. Only the validated
      // typed refusal selects this local code, never provider diagnostics.
      const busy = value.error.pasteRefusal === 'busy';
      const outsideWindow = call.action && value.error.code === 'INVALID_PARAMS' && value.error.reason === 'POINT_OUTSIDE_WINDOW';
      const unsupportedDirectText = mac && call.method === 'typeText' && value.error.code === 'INVALID_PARAMS' &&
        value.error.delivery === 'not-sent' && value.error.reason === 'unsupported-direct-text-keys';
      const moveTakeover = call.method === 'localTool' && call.params?.args?.[0] === 'gxw1-text-move' && value.error.code === 'PERSON_TOOK_OVER';
      const changed = value.error.clipboardChanged === true && value.error.code !== 'USER_STOPPED' && !moveTakeover;
      const rowFill = !changed && call.method === 'setValue' && call.params?.rowFill === true;
      const dialogWindow = rowFill && rowDialogWindow(value.error);
      const d21 = rowFill && rowDialogClause(value.error);
      const focusedWindow = rowFill && rowFocusedWindowKind(value.error);
      const windowFacts = rowFill && rowWindowFacts(value.error, false);
      // The shared receiver sampler can prove focus is absent before the select-specific focus check.
      const missingSelectFocus = value.error.code === 'KEY_FOCUS_UNAVAILABLE' && value.error.delivery === 'not-sent' &&
        missingSelectFocusSteps.has(value.error.step);
      const selectReason = call.params?.selectKeys && (macSelectReason(value.error.reason) || (missingSelectFocus ? 'select-focus' : undefined));
      const error = Object.assign(fault(changed ? 'CLIPBOARD_CHANGED' : busy ? 'DRIVER_BUSY' : value.error.code,
        changed ? MAC_DRIVER_SENTENCES.CLIPBOARD_CHANGED : busy ? undefined : mac && value.error.code === 'PERSON_TOOK_OVER' && value.error.personTookOver === false ? MAC_INPUT_SOURCE_UNKNOWN_NOTICE : value.error.message, value.error.unhealthy),
        keySendPhases === undefined ? {} : { keySendPhases },
        openRefusalFacts(call, value.error),
        rowRelease,
        Object.fromEntries(['inputSource', 'field', 'timing', 'next', 'context', 'delivery', 'retry', 'personTookOver', 'targetRole', 'waitedForPersonMs', 'personWaitCapMs', 'fakeActiveMs', 'charactersDelivered', 'charactersPosted', 'focusChanged', 'focusRestored', 'focusedNamedElement', 'compositionBypassed', 'textBeliefFallback', 'matchCount', 'clipboard', 'textInput', 'menuRefusal', 'pointerRefusal', 'hoverRefusal', 'hoverTarget', 'cleanup', 'clipboardChanged', 'menuFallbackCount', 'step', 'stopRelease', 'windowBinding', 'coordinateHit'].filter(key => Object.hasOwn(value.error, key)).map(key => [key, value.error[key]])),
        (selectReason || outsideWindow || unsupportedDirectText || ['person-pointer', 'input-source-unknown', 'CAPTURE_GEOMETRY_REQUIRED', 'web-choice', 'web-choice-on', 'web-choice-off'].includes(value.error.reason) ||
          mac && macDesktopNotice(value.error) ||
          call.method === 'pressKey' && value.error.code === 'KEY_FOCUS_UNAVAILABLE' &&
          value.error.delivery === 'not-sent' && value.error.reason === 'new-tab-no-claim') ? { reason: selectReason || value.error.reason } : {},
        launchRestore || call.params?.selectKeys && value.error.requiresRead === true ? { requiresRead: true } : {},
        call.params?.selectKeys ? macSelectDelivery(value.error) : {},
        value.error.code === 'ACTION_UNCONFIRMED' && ['unchanged', 'reverted', 'different', 'unreadable', 'over-limit'].includes(value.error.valueReadback)
          ? { valueReadback: value.error.valueReadback } : {},
        // GSG1-2: what the field holds after a "different" readback. The helper
        // withholds sensitive values (D5); this keeps only a bounded string.
        value.error.code === 'ACTION_UNCONFIRMED' && value.error.valueReadback === 'different' &&
          typeof value.error.valueNow === 'string' && value.error.valueNow.length <= 201 ? { valueNow: value.error.valueNow } : {},
        'safariPopupProof' in value.error ? { safariPopupProof: value.error.safariPopupProof } : {},
        'clickPost' in value.error ? { clickPost: value.error.clickPost } : {},
        dialogWindow ? { dialogWindow } : {}, d21 ? { d21 } : {}, focusedWindow ? { focusedWindow } : {},
        windowFacts ? { rowWindowFacts: windowFacts } : {},
        'textReceiver' in value.error ? { textReceiver: macTextReceiver(value.error.textReceiver) } : {});
      if (changed) { error.next = DRIVER_CODES.CLIPBOARD_CHANGED.next; error.retry = 'read-first'; delete error.clipboard; delete error.textInput; delete error.pointerRefusal; delete error.menuRefusal; delete error.targetRole; }
      if (value.error.pointerAdvice) {
        error.reason = 'TARGET_NOT_VISIBLE';
        error.pointerAdvice = pointerAdvice(value.error.pointerAdvice);
      }
      if (value.context) error.context = value.context;
      if (textDrift) Object.defineProperty(error, nativeTextDrift, { value: textDrift });
      withRestrictions(error);
      call.reject(error);
      if (error.unhealthy) stop(g, error);
    }
  }
  function data(g, chunk) {
    if (g.stopped) return;
    const bytes = Buffer.from(chunk);
    let start = 0;
    while (start < bytes.length && !g.stopped) {
      const lf = bytes.indexOf(10, start), end = lf < 0 ? bytes.length : lf;
      const part = bytes.subarray(start, end);
      if (g.bytes + part.length > lineLimit) return stop(g, fault('DRIVER_LINE_LIMIT', undefined, true));
      g.parts.push(part); g.bytes += part.length;
      if (lf < 0) break;
      const line = Buffer.concat(g.parts, g.bytes); g.parts = []; g.bytes = 0;
      response(g, line); start = lf + 1;
    }
  }
  async function start(operation) {
    if (disposed) throw fault('DRIVER_CLOSED');
    if (retirementFailure) throw Object.assign(fault(retirementFailure.code, undefined, true), retirementFailure);
    if (platform !== driverPlatform) throw fault('PLATFORM');
    if (generation && !generation.stopped) { if (mac) await generation.ready; return generation; }
    if (mac && unavailable && Date.now() < unavailable.until) throw unavailable.error;
    if (starting) return starting;
    starting = (async () => {
      await waitForRetirement();
      if (disposed) throw fault('DRIVER_CLOSED');
      if (retirementFailure) throw Object.assign(fault(retirementFailure.code, undefined, true), retirementFailure);
      let host;
      try {
        host = await prepare({ ...hostOptions, platform, ...!mac ? { kind: 'driver' } : {} });
        if (!mac && disposed) throw fault('DRIVER_CLOSED');
        if (host.status !== 'ready') throw fault(host.code ?? 'DRIVER_UNAVAILABLE');
      } catch (cause) {
        if (!mac) throw cause;
        // Keep build diagnostics private while retaining transient retry policy.
        const error = fault('DRIVER_UNAVAILABLE');
        // Busy locks, unsafe banks and cancelled builds can recover immediately.
        const compileFailed = cause.code === 'NATIVE_HELPERS_UNAVAILABLE' && host?.detail?.stage === 'compile' &&
          host.detail.errorCode !== 'ABORT_ERR';
        if (MEMOIZED_BUILD_FAILURES.has(cause.code) || compileFailed) unavailable = { error, until: Date.now() + failureMemoMs };
        throw error;
      }
      if (disposed) throw fault('DRIVER_CLOSED');
      if (operation?.stopRequested) throw stoppedInput();
      if (operation?.startFailure) throw operation.startFailure;
      const nonce = randomBytes(32).toString('hex'), child = host.spawn({ nonce, ...mac && actionEvents?.enabled ? { actionEvents: true } : {}, ...mac && actionEvents?.geometryEnabled ? { geometryEvents: true } : {} });
      const g = { child, nonce, token: nextHelperToken, next: 0, parts: [], bytes: 0, stopped: false, closed: false, readBase: readCeiling, menuBeliefs: new Map(),
        ...mac ? { readLineages: new Map(), coordinateLineages: new Map() } : { lateCancels: new Map() } };
      try { if (mac && child.stdio?.[3]) g.actionWire = actionEvents?.wire({ nonce, stream: child.stdio[3] }); } catch {}
      try { if (mac && child.stdio?.[4]) g.geometryWire = actionEvents?.geometryWire({ nonce, stream: child.stdio[4] }); } catch {}
      g.closedPromise = new Promise(resolve => child.once('close', () => {
        g.closed = true; clearTimeout(g.killTimer); resolve(); stop(g, fault(g.bytes ? 'DRIVER_PROTOCOL' : 'DRIVER_EXIT', undefined, true));
      }));
      generation = g;
      if (operation) operation.g = g;
      child.stdout.on('data', chunk => data(g, chunk));
      child.stdout.once('error', () => stop(g, fault('DRIVER_IO', undefined, true)));
      child.stdout.once('end', () => stop(g, fault(g.bytes ? 'DRIVER_PROTOCOL' : 'DRIVER_EXIT', undefined, true)));
      if (mac) {
        // Bound partial lines and output count while continuously draining stderr.
        let diagnostic = '', oversized = false;
        const emitDiagnostic = () => {
          const record = !oversized && refusalDiagnostic(diagnostic);
          if (record) {
            const admitted = record.event === 'ax-compare'
              ? diagnosticCount < 64 && (++diagnosticCount > 0) : admitRefusalDiagnostic(record, g);
            if (admitted) for (const listener of privateDiagnosticListeners) {
              try { listener(Object.freeze({ ...record })); } catch {}
            }
            diagnostic = ''; oversized = false; return;
          }
          // Recovery records are authenticated helper metadata, consumed even
          // when ordinary diagnostic output has reached its cap.
          if (!oversized) {
            try {
              const row = JSON.parse(diagnostic);
              if (row.event === 'menu-belief-recovery' && ['begin', 'cleared'].includes(row.state) &&
                  Number.isInteger(row.pid) && row.pid > 1 && row.pid <= 2147483647 &&
                  typeof row.processStart === 'string' && row.processStart.length <= 64 &&
                  row.processStart.split('.').length === 2 && row.processStart.split('.').every(part =>
                    part.length > 0 && [...part].every(char => '0123456789'.includes(char))) &&
                  typeof row.windowId === 'string' && row.windowId.length > 0 && row.windowId.length <= 10 &&
                  row.windowId[0] !== '0' && [...row.windowId].every(char => '0123456789'.includes(char)) &&
                  Number(row.windowId) <= 4294967295) {
                const record = { pid: row.pid, processStart: row.processStart, windowId: row.windowId,
                  ...row.ownedActivationRequired === true ? { activationUnowned: true } : {} };
                const key = row.pid + ':' + row.processStart + ':' + row.windowId;
                if (row.state === 'begin') g.menuBeliefs.set(key, record);
                else {
                  g.menuBeliefs.delete(key);
                  if (g.stopped) menuRecovery.delete(key);
                }
              }
            } catch {}
          }
          const focus = !oversized && focusDiagnostic(diagnostic);
          const message = focus || !oversized && rendererDiagnostic(diagnostic);
          diagnostic = ''; oversized = false;
          if (message) {
            if (diagnosticCount >= 64) return;
            diagnosticCount++;
            try { diagnostics(message); } catch {}
            if (focus) for (const listener of diagnosticListeners) {
              try { listener(JSON.parse(focus.slice(focus.indexOf('{')))); } catch {}
            }

          }
        };
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', chunk => {
          for (const piece of String(chunk).split(/(?<=\n)/)) {
            if (!oversized) {
              if (diagnostic.length + piece.length > 65536) { diagnostic = ''; oversized = true; }
              else diagnostic += piece.replace(/\n$/, '');
            }
            if (piece.endsWith('\n')) emitDiagnostic();
          }
        });
        child.stderr?.once('end', emitDiagnostic);
      } else child.stderr?.resume();
      child.stderr?.once('error', () => stop(g, fault('DRIVER_IO', undefined, true)));
      child.once('error', () => stop(g, fault('DRIVER_IO', undefined, true)));
      child.stdin.on('error', () => stop(g, fault('DRIVER_IO', undefined, true)));
      if (mac) g.ready = (async () => {
        const hello = await send(g, 'ping', {}, timeoutMs);
        if (hello.protocol !== DRIVER_PROTOCOL || !Number.isInteger(hello.apiVersion) || hello.apiVersion < minimumApiVersion ||
            !/^[a-f0-9]{64}$/.test(hello.build ?? '') || host.build && hello.build !== host.build ||
            !Array.isArray(hello.methods) || requiredMethods.some(method => !hello.methods.includes(method))) {
          const error = fault('DRIVER_VERSION_MISMATCH', 'Driver version or methods do not match this client.', true);
          stop(g, error); throw error;
        }
        g.methods = Object.freeze([...hello.methods]);
        g.liveObservation = mac && hello.liveObservation === true;
        g.supportsPersonStart = hello.personStart === true;
        // This generation spoke the verified handshake. Its binary identity
        // comes from the validated launch receipt, never a benchmark preflight.
        if (validBuildHash(host.binarySha256)) g.runtimeReceipt = {
          driverVersion: String(hello.apiVersion), driverSourceBuild: hello.build, driverBuild: host.binarySha256,
          ping: { protocol: hello.protocol, apiVersion: hello.apiVersion, build: hello.build },
        };
      })();
      if (mac) await g.ready;
      return g;
    })();
    try { return await starting; } finally { starting = undefined; }
  }
  function request(method, params = {}, options = {}) {
    if (!mac) return requestNative(method, params, options);
    const run = async () => {
      let result;
      try { result = await requestNative(method, params, options); }
      catch (error) {
        const identity = params.windowId !== undefined ? params : params.args?.[1]?.boundProcess;
        // A missing grant names the app macOS holds responsible, which only health reports.
        if (['ACCESSIBILITY_REQUIRED', 'SCREEN_RECORDING_REQUIRED'].includes(error.code)) {
          const { hostApp } = await requestNative('health').catch(() => ({}));
          // A bundle's folder name: short, and one line of printable text.
          if (typeof hostApp === 'string' && hostApp.length <= 100 &&
              [...hostApp].every(c => c >= ' ' && c !== '\x7f' && c !== '\u2028' && c !== '\u2029')) error.hostApp = hostApp;
        }
        if (error.code === 'PERSON_TOOK_OVER' && identity?.processStart) {
          // Keep trusted parent observations through helper retirement.
          const key = identity.windowId !== undefined ? 'window:' + identity.windowId : 'pid:' + identity.pid;
          lastPersonInputs.set(key + ':' + identity.processStart, Date.now());
          if (lastPersonInputs.size > 128) lastPersonInputs.delete(lastPersonInputs.keys().next().value);
        }
        throw error;
      }
      if (method === 'personState' && result.window?.pid && (result.targetActive === true || Number.isFinite(result.quietSeconds) && result.quietSeconds >= 0)) {
        const key = 'pid:' + result.window.pid + ':' + result.window.processStart;
        const observed = result.targetActive === true ? Date.now() : Date.now() - result.quietSeconds * 1000;
        lastPersonInputs.set(key, Math.max(lastPersonInputs.get(key) ?? 0, observed));
        if (lastPersonInputs.size > 128) lastPersonInputs.delete(lastPersonInputs.keys().next().value);
      }
      const identity = params.windowId !== undefined ? params : params.args?.[1]?.driverIdentity ?? params.args?.[1]?.boundProcess;
      const noticeKey = (result.window?.pid ?? result.identity?.pid ?? identity?.pid) + ':' + identity?.processStart;
      if (['getAXState', 'getAXStateAndScreenshot', 'getScreenshot', 'localTool', ...methods].includes(method) && menuSuperseded.delete(noticeKey))
        result.notices = [...result.notices ?? [], MAC_MENU_BELIEF_SUPERSEDED_NOTICE];
      return result;
    };
    return Promise.resolve(actionEvents ? actionEvents.run(method, params, options?.context, run) : run());
  }
  async function requestNative(method, params = {}, { timeoutMs: budget = mac && methods.includes(method) ? actionTimeoutMs : timeoutMs,
    context, beforeInput, checkActive, admitMenuRecovery, observationOnly = false, personStart, openRead } = {}) {
    if (operationScope.getStore()?.terminalError) throw operationScope.getStore().terminalError;
    if (typeof method !== 'string' || !method || !params || Array.isArray(params) || typeof params !== 'object' ||
        !Number.isInteger(budget) || budget < 1 || budget > DRIVER_MAX_BUDGET_MS) throw fault('INVALID_PARAMS');
    if (observationOnly && (!mac || !['verifyWindowIdentity', 'getAXState', 'appModals', 'personState'].includes(method)))
      throw fault('INVALID_PARAMS');
    if (mac && method === 'hover' && typeof stopControl?.begin !== 'function')
      throw Object.assign(fault('ACTION_UNSUPPORTED'), { delivery: 'not-sent', retry: 'safe', hoverRefusal: 'stop' });
    // Private lifecycle frames have no request/worker entry point.
    if (!mac && ['turn-start', 'turn-end'].includes(method)) throw fault('METHOD_NOT_FOUND');
    if (!mac && Object.hasOwn(params, 'checkpointTimings')) throw fault('INVALID_PARAMS');
    if (!mac && method === 'cancel' && (Object.keys(params).join(' ') !== 'id' ||
        !Number.isSafeInteger(params.id) || params.id < 1)) throw fault('INVALID_PARAMS');
    if (mac) {
      if (method === 'recoverMenuBelief' || method === 'operation') throw fault('METHOD_NOT_FOUND');
      if (beforeInput !== undefined && typeof beforeInput !== 'function' || checkActive !== undefined && typeof checkActive !== 'function') throw fault('INVALID_PARAMS');
      context = driverContext(context);
      if (Object.hasOwn(params, 'allowLocked')) throw fault('INVALID_PARAMS');
      validateSemanticArguments(method, params.args);
      // The helper owns the record and re-proves the sheet before input. Keep
      // other routing hints out of a request that must take that proof path.
      const ownSheetMethod = ['setValue', 'selectText', 'click', 'typeText', 'pressKey'].includes(method);
      // Only the owner policy supplied at client construction can add this field.
      // A raw/model request has no route to override the policy.
      const allowed = ['windowId', 'processStart', 'readId', 'target', 'selector', 'launch', 'depth', 'budgetMs',
        ...['getAXState', 'getAXStateAndScreenshot'].includes(method) ? ['reuseIfUnchanged', 'menuRequests', 'desktopObservation'] : [],
        ...['getAXState', 'personState', 'verifyWindowIdentity'].includes(method) ? ['navigationProbeMs'] : [],
        ...method === 'getAXState' ? ['addressFocusProbe', 'arrivalProbe', 'liveWaitMs', 'ordinaryRows'] : [],
        ...method === 'verifyWindowIdentity' ? ['ownClose', 'pages'] : [],
        ...method === 'appModals' ? ['ownTab', 'addressSurface', 'openEnvelope'] : [],
        ...method === 'pressKey' ? ['openLocation'] : [],
        ...['click', 'setValue', 'typeText', 'pressKey'].includes(method) ? ['openStep'] : [],
        // gfast1: a set-value admitted on the kept read asks the helper to re-read the classifiers' inputs first.
        ...method === 'setValue' ? ['rowFill', 'fillReadback', 'focusClick'] : [],
        ...['click', 'setValue'].includes(method) ? ['keptRead'] : [],
        ...FIELD_RECEIVER_METHODS.includes(method) ? ['checkFieldReceiver'] : [],
        ...ACTION_METHODS.includes(method) ? ['noSheet', 'deferObservation'] : [],
        ...['setValue', 'typeText', 'pressKey'].includes(method) ? ['openAddress'] : [],
        ...method === 'getAXState' || ACTION_METHODS.includes(method) ? ['settleCapMs'] : [],
        ...method === 'typeText' ? ['textCell'] : [],
        ...ownSheetMethod ? ['ownSheet'] : [],
        'args', 'read', 'personToken', ...['pressKey', 'typeText', 'modifiers'].includes(method) ? ['keyboardReadId', 'keyboardCompletion'] : [], ...['pressKey', 'typeText'].includes(method) ? ['keyboardCommand'] : [], ...['click', 'doubleClick', 'rightClick', 'hover'].includes(method) ||
          method === 'scroll' && Array.isArray(params.args?.[0]) || method === 'drag' && Array.isArray(params.args) && params.args.some(Array.isArray) ? ['coordinateReadId'] : [], ...method === 'hover' ? ['handPid'] : [],
        'quietMs', 'capMs', 'afterReadId', 'extendForBusy', 'busyCapMs', 'includeScroll', 'waitForWindow',
        ...['getScreenshot', 'getAXStateAndScreenshot'].includes(method) ? ['format', 'scale'] : [],
        // GLF1A: the parent's capture witness request and its bound press.
        // GLF1C: the previous plain press's read that the witness read may seed from.
        ...method === 'getAXState' ? ['settlePriorEffect', 'bindWitness', 'incrementalFrom', 'launchReread', 'menuReadId'] : [], ...method === 'click' ? ['bound', 'checkoutURL', 'selectOption', 'selectSequence', 'revealPress'] : []];
      if (Object.hasOwn(params, 'liveWaitMs') && (!Number.isInteger(params.liveWaitMs) ||
          params.liveWaitMs < 0 || params.liveWaitMs > 150 || params.read === 'full')) throw fault('INVALID_PARAMS');
      // gsaf1 (Q6): the favorites-dropdown census names its read; nothing else rides on it.
      if (Object.hasOwn(params, 'addressSurface') && (params.addressSurface !== 'favorites' ||
          !Number.isSafeInteger(params.readId) || Object.hasOwn(params, 'ownTab'))) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'rowFill') && (method !== 'setValue' || params.rowFill !== true)) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'deferObservation') && params.deferObservation !== true) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'checkFieldReceiver') && params.checkFieldReceiver !== true) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'keptRead') && (params.keptRead !== true || method === 'setValue' && params.checkFieldReceiver !== true ||
          ['rowFill', 'ownSheet', 'openStep', 'bound', 'checkoutURL', 'selectOption'].some(key => Object.hasOwn(params, key)))) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'revealPress') && (!Number.isSafeInteger(params.revealPress) || params.revealPress < 1 ||
          params.args?.length !== 1 || ['bound', 'checkoutURL', 'selectOption', 'coordinateReadId'].some(key => Object.hasOwn(params, key))))
        throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'noSheet') && (params.noSheet !== true || Object.hasOwn(params, 'ownSheet'))) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'openLocation') && (typeof params.openLocation !== 'string' || params.openLocation.length !== 36 || method !== 'pressKey' ||
          params.args?.length !== 1 || !['super+l', 'super+t'].includes(params.args[0]) || params.ownSheet !== undefined ||
          params.openStep !== undefined)) throw fault('INVALID_PARAMS');
      if (params.openStep !== undefined && (params.ownSheet !== undefined ||
          !params.openStep || typeof params.openStep !== 'object' || Array.isArray(params.openStep) ||
          Object.keys(params.openStep).length !== (Object.hasOwn(params.openStep, 'landingVeto') ? 4 : 3) ||
          Object.hasOwn(params.openStep, 'landingVeto') && (params.openStep.stage !== 'cleanup' || params.openStep.landingVeto !== true) ||
          !Number.isSafeInteger(params.openStep.verb) || params.openStep.verb < 1 ||
          typeof params.openStep.token !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(params.openStep.token) ||
          !['focus', 'selectAll', 'write', 'submit', 'removeCompletion', 'cleanup'].includes(params.openStep.stage))) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'textCell') && (!Number.isSafeInteger(params.textCell) || params.textCell < 1)) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'ownSheet') && (!ownSheetMethod || !Number.isSafeInteger(params.ownSheet) || params.ownSheet < 1 ||
          ownSheetConflicts.some(field => Object.hasOwn(params, field))))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      const invalid = SESSION_EXEMPT_METHODS.has(method) ? undefined : Object.keys(params).find(key => !allowed.includes(key));
      if (invalid !== undefined) throw Object.assign(fault('INVALID_PARAMS'), { field: MAC_DRIVER_PARAM_FIELDS.includes(invalid) ? invalid : 'params' });
      if (Object.hasOwn(params, 'arrivalProbe') && (params.arrivalProbe !== true || params.depth === undefined)) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'navigationProbeMs') && (!Number.isInteger(params.navigationProbeMs) ||
          params.navigationProbeMs < 1 || params.navigationProbeMs > 150 || params.read === 'full' ||
          method === 'verifyWindowIdentity' && params.args !== undefined)) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'ownClose') || Object.hasOwn(params, 'ownTab')) {
        const witness = method === 'appModals' ? params.ownTab : params.ownClose;
        if (method === 'appModals' && Object.hasOwn(params, 'readId')) throw fault('INVALID_PARAMS');
        if ((method === 'appModals' ? params.args !== undefined : params.args?.length !== 1) ||
            !witness || typeof witness !== 'object' || Array.isArray(witness) ||
            !Object.hasOwn(witness, 'token') || !Object.hasOwn(witness, 'touchEpoch') || Object.keys(witness).length !== 2 ||
            typeof witness.token !== 'string' || witness.token.length < 1 || witness.token.length > 128 ||
            !Number.isSafeInteger(witness.touchEpoch) || witness.touchEpoch < 0) throw fault('INVALID_PARAMS');
      }
      if (Object.hasOwn(params, 'selectOption') && (method !== 'click' || typeof params.selectOption !== 'string' ||
          params.selectOption.length < 1 || params.selectOption.length > 256))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'selectOption' });
      if (Object.hasOwn(params, 'selectSequence') && (params.selectSequence !== true || !Object.hasOwn(params, 'selectOption')))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'selectSequence' });
      if (Object.hasOwn(params, 'focusClick') && (method !== 'setValue' || ![1, 2].includes(params.focusClick)))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'focusClick' });
      if (Object.hasOwn(params, 'fillReadback') && (method !== 'setValue' || params.fillReadback !== true ||
          !Number.isSafeInteger(params.args?.[0]) || typeof params.args?.[1] !== 'string' ||
          !Number.isSafeInteger(params.readId) || params.readId < 1 || params.ownSheet !== undefined))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      // A UUID: hex with hyphens at 8, 13, 18 and 23 (no regex on this recovery path; mac-driver-errors audits it).
      if (Object.hasOwn(params, 'keyboardCommand') && (typeof params.keyboardCommand !== 'string' ||
          params.keyboardCommand.length !== 36 || ![...params.keyboardCommand].every((char, at) =>
            [8, 13, 18, 23].includes(at) ? char === '-' : '0123456789abcdefABCDEF'.includes(char)))) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'keyboardCompletion') &&
          (typeof params.keyboardCompletion !== 'string' || params.keyboardCompletion.length !== 36 ||
            ![...params.keyboardCompletion].every(char => '0123456789abcdefABCDEF-'.includes(char)))) throw fault('INVALID_PARAMS');
      if (Object.hasOwn(params, 'launchReread') && typeof params.launchReread !== 'boolean' ||
          Object.hasOwn(params, 'menuReadId') && (!Number.isSafeInteger(params.menuReadId) || params.menuReadId < 1) ||
          Object.hasOwn(params, 'bindWitness') && params.bindWitness !== true ||
          Object.hasOwn(params, 'bound') && (!Number.isSafeInteger(params.bound) || params.bound < 1) ||
          Object.hasOwn(params, 'incrementalFrom') && (params.bindWitness !== true || !Number.isSafeInteger(params.incrementalFrom) || params.incrementalFrom < 1))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      if (Object.hasOwn(params, 'checkoutURL') && (method !== 'click' ||
          typeof params.checkoutURL !== 'string' || !params.checkoutURL.length || params.checkoutURL.length >= 16_383 ||
          Object.hasOwn(params, 'bound')))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      if (Object.hasOwn(params, 'desktopObservation') && typeof params.desktopObservation !== 'boolean')
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      if (Object.hasOwn(params, 'settlePriorEffect') && (params.read !== 'full' || params.settlePriorEffect !== true))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      if (Object.hasOwn(params, 'settleCapMs') && (!ACTION_METHODS.includes(method) && (method !== 'getAXState' || params.read !== 'full') ||
          !Number.isInteger(params.settleCapMs) || params.settleCapMs < (method === 'getAXState' ? 1 : 0) || params.settleCapMs > 5000))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'params' });
      // Match DriverTree's parent-authenticated disclosure request: [String],
      // at most 128 titles, each at most 1024 UTF-8 bytes.
      if (Object.hasOwn(params, 'menuRequests') && (!Array.isArray(params.menuRequests) || params.menuRequests.length > 128 ||
          !Array.from(params.menuRequests).every(title => typeof title === 'string' && Buffer.byteLength(title) <= 1024)))
        throw Object.assign(fault('INVALID_PARAMS'), { field: 'menuRequests' });
      if (!SESSION_EXEMPT_METHODS.has(method) && driveLocked) params = { ...params, allowLocked: true };
      if (siteLimits() && (ACTION_METHODS.includes(method) || ['getAXState', 'getAXStateAndScreenshot', 'getScreenshot'].includes(method))) params = { ...params, sites: true };
      if (params.windowId && protectedWindows.has(params.windowId + '|' + params.processStart)) params = { ...params, ordinaryRows: true };
    }
    const admission = cancelEpoch;
    const cancellable = !mac && !['cancel', 'ping'].includes(method);
    // A request admitted during retirement belongs to the replacement peer,
    // unless another cancellation fences it while it waits.
    while (!mac && windowsRetirement) await windowsRetirement;
    if (cancellable && admission !== cancelEpoch) throw cancelledBeforeSend(method);
    let g;
    try { g = await start(); }
    catch (error) {
      if (cancellable && admission !== cancelEpoch) throw cancelledBeforeSend(method);
      throw error;
    }
    // Preparation and even a warm start yield before the first frame is sent.
    if (cancellable && admission !== cancelEpoch) throw cancelledBeforeSend(method);
    const local = method === 'localTool' && params.args;
    const localRead = local && (['keyboard-taps.js', 'app-health.js'].includes(local[0]) ||
      local[0] === 'menubar.js' && ['apps', 'notifications'].includes(local[1]?.op) ||
      local[0] === 'stuck-escape.js' && local[1]?.op === 'check' ||
      local[0] === 'open-file-window.js' && !local[1]?.op);
    const input = mac && (methods.includes(method) || method === 'stuckMenuEscape' || local && !localRead);
    if (input && userStopped) throw stoppedInput();
    if (mac) {
      if (hasNestedReadIdentity(params)) throw fault('INVALID_PARAMS');
      params = { ...params };
      // Parent-only observation of a background open. Never permit this
      // marker on a launch, action or arbitrary worker-supplied parameter.
      if (openRead !== undefined) {
        if (!(method === 'resolveApp' && params.launch === false || method === 'verifyWindowIdentity' || method === 'getAXState') ||
            !Array.isArray(openRead) || !(openRead.length === 2 || openRead.length === 3 && openRead[2] === 1) ||
            !openRead.every(n => Number.isSafeInteger(n) && n > 0)) throw fault('INVALID_PARAMS');
        params.openRead = openRead;
      }
      for (const key of ['readId', 'afterReadId', 'keyboardReadId', 'ownSheet', 'coordinateReadId']) if (Object.hasOwn(params, key)) {
        const publicRead = params[key], nativeRead = publicRead - g.readBase;
        // Check the incarnation immediately before send, after lazy startup.
        if (!Number.isSafeInteger(publicRead) || nativeRead < 1)
          throw Object.assign(fault('STALE_READ', formatMacDriverError({ code: 'STALE_READ', delivery: 'not-sent', retry: 'safe' })),
            { parentSafety: true, delivery: 'not-sent', retry: 'safe' });
        params[key] = nativeRead;
      }
    }
    if (mac && !g.methods.includes(method)) {
      const error = fault('DRIVER_VERSION_MISMATCH', 'Driver does not advertise the requested method.', true);
      stop(g, error); throw error;
    }
    if (mac && operationScope.getStore()) {
      if (operationScope.getStore().terminalError) throw operationScope.getStore().terminalError;
      if (!channel || operationScope.getStore() !== channel || channel.g !== g || menuRecovery.size)
        throw fault('DRIVER_RESTARTED');
      if (channel.halted) throw Object.assign(fault('READ_FIRST_REQUIRED'),
        { delivery: 'not-sent', retry: 'read-first', parentSafety: true });
      if (input && (typeof checkActive !== 'function' || typeof beforeInput !== 'function')) throw fault('INVALID_PARAMS');
      return send(g, method, params, budget, context, beforeInput, undefined, checkActive, channel, personStart);
    }
    if (mac && channel) throw fault('DRIVER_BUSY');
    if (!mac && (methods.includes(method) || method === 'stuckMenuEscape')) {
      if (windowsTurnLost) throw Object.assign(fault('USER_STOPPED'), {
        reason: 'turn-unproven', delivery: 'not-sent', retry: 'safe',
        ...['typeText', 'paste'].includes(method) ? { typed: 0 } : {},
      });
      // Publish the promise before yielding so concurrent actions share one start.
      if (g.turn !== windowsTurn) {
        const startingTurn = windowsTurn;
        g.turnReady = send(g, 'turn-start', { turn: windowsTurn }, timeoutMs);
        g.turn = windowsTurn;
        g.turnReady = g.turnReady.catch(error => {
          // A refused start owns no native turn. A later trusted end must not
          // send INVALID_PARAMS and accidentally retire this healthy peer.
          if (g.turn === startingTurn) g.turn = undefined;
          throw error;
        });
      }
      await g.turnReady;
      if (admission !== cancelEpoch) throw cancelledBeforeSend(method);
    }
    // Inventory and identity establish the window needed by the real Stop
    // adapter. They post nothing; recovery begins on the bound request after it.
    const localIdentity = local?.[0] === 'gxw1-text-move' ? local[1]?.source : local?.[1]?.driverIdentity ?? local?.[1]?.boundProcess;
    const recoveryIdentity = params.windowId !== undefined ? params : localIdentity;
    // D157 (strip3): a menu belief left by a retired helper gets one cleanup try on the next request bound to its
    // app. That request goes ahead whatever the cleanup reports. Automatic reads skip the cleanup.
    const recovering = mac && !observationOnly && menuRecovery.size > 0 && method !== 'verifyWindowIdentity' &&
      typeof recoveryIdentity?.processStart === 'string' &&
      (typeof recoveryIdentity.windowId === 'string' || Number.isInteger(recoveryIdentity.pid)) &&
      [...menuRecovery.values()].some(record => record.processStart === recoveryIdentity.processStart);
    if ((!input || !stopControl) && !recovering) return send(g, method, params, budget, mac ? context : undefined, beforeInput, undefined, checkActive, undefined, personStart);
    if (activeStop) throw fault('DRIVER_BUSY');
    const operation = { g, live: true };
    activeStop = operation;
    let end;
    try {
      try {
        end = await stopControl?.begin(params, () => personStop(operation));
        operation.recordProgress = end?.recordProgress;
      }
      catch (error) { if (!userStopped) throw error; }
      // A person can stop on the first displayed frame, before the ordinary
      // request is sent. Ask the helper only to cancel and release prior holds.
      if (input && userStopped) operation.cancelBeforeInput = true;
      const action = (async () => {
        let unconfirmed = false;
        if (recovering) {
          let targetPID = recoveryIdentity.windowId === undefined ? recoveryIdentity.pid : undefined;
          const recoveryStopped = () => Object.assign(stoppedInput(), { menuBeliefUnconfirmed: true });
          const relevant = record => record.processStart === recoveryIdentity.processStart &&
            (targetPID === undefined ? record.windowId === recoveryIdentity.windowId : record.pid === targetPID);
          const until = Date.now() + 450;
          // The cleanup posts to the app too, so a call that may not send doesn't clean up either. The record stays for
          // the next request that may.
          let refusal;
          const ask = () => { if (!operation.cancelBeforeInput) try { checkActive?.(); } catch (error) { refusal = error; throw error; } };
          try {
            ask();
            operation.cleanup = true;
            if (recoveryIdentity.windowId) {
              const target = await send(g, 'verifyWindowIdentity', { windowId: recoveryIdentity.windowId, processStart: recoveryIdentity.processStart },
                Math.max(1, until - Date.now()), context, undefined, operation);
              targetPID = target.window?.pid;
              if (!Number.isInteger(targetPID)) throw fault('DRIVER_PROTOCOL', undefined, true);
              operation.completed = false;
            }
            // One try per record. Stop keeps the record for the next request.
            const records = [...menuRecovery].filter(([, record]) => relevant(record));
            for (const [key, record] of records) {
              if (operation.stopRequested) throw recoveryStopped();
              const left = until - Date.now();
              if (left <= 0) { menuRecovery.delete(key); unconfirmed = true; continue; }
              ask();
              operation.cleanup = true;
              let recovered;
              try {
                const lastPersonInputAt = Math.max(lastPersonInputs.get('pid:' + record.pid + ':' + record.processStart) ?? 0,
                  lastPersonInputs.get('window:' + record.windowId + ':' + record.processStart) ?? 0);
                const recovery = { pid: record.pid, processStart: record.processStart, windowId: record.windowId, lastPersonInputAt };
                const perform = () => send(g, 'recoverMenuBelief', recovery, left, context, undefined, operation);
                recovered = await (admitMenuRecovery ? admitMenuRecovery(recovery, perform) : perform());
              } catch (error) {
                if (operation.stopRequested) throw error;
                if (error.code === 'LEASE_REFUSED') { refusal = error; throw error; }
                menuRecovery.delete(key); unconfirmed = true;
                if (g.stopped) throw error;
                continue;
              }
              operation.completed = false;
              menuRecovery.delete(key);
              if (recovered.beliefCleared !== true || recovered.menuClosed !== true) unconfirmed = true;
              else if (recovered.superseded === true) menuSuperseded.add(record.pid + ':' + record.processStart);
            }
          } catch (error) {
            if (operation.stopRequested) throw recoveryStopped();
            if (refusal) throw refusal;
            for (const [key, record] of [...menuRecovery]) if (relevant(record)) { menuRecovery.delete(key); unconfirmed = true; }
            // A stalled AX provider retires this peer. The request goes to a replacement.
            if (g.stopped) {
              let spawnTimer;
              const aborted = new Promise((_, reject) => {
                operation.abortStart = () => { operation.startFailure = recoveryStopped(); stop(operation.g, operation.startFailure, 'SIGKILL'); reject(operation.startFailure); };
                spawnTimer = setTimeout(() => {
                  operation.startFailure = fault('DEADLINE_EXCEEDED', undefined, true);
                  stop(operation.g, operation.startFailure, 'SIGKILL'); reject(operation.startFailure);
                }, 450);
              });
              try { g = await Promise.race([start(operation), aborted]); operation.g = g; }
              finally { clearTimeout(spawnTimer); operation.abortStart = undefined; }
            }
          } finally { operation.cleanup = false; operation.completed = false; }
          if (operation.stopRequested) throw recoveryStopped();
        }
        const result = await send(g, method, params, budget, context, beforeInput, operation, checkActive, undefined, personStart);
        if (unconfirmed) result.notices = [...result.notices ?? [], MAC_BELIEF_RECOVERY_RELEASED_NOTICE];
        return result;
      })();
      operation.nativeSettled = action.then(() => {}, () => {}).finally(() => clearTimeout(operation.stopTimer));
      const lost = end?.failure?.then(error => {
        if (operation.replied || !operation.live) return action;
        operation.hostFailure = Object.assign(error, { delivery: 'unknown', retry: 'read-first' });
        sendStopControl(g, 'stop', operation.id);
        operation.stopTimer = setTimeout(() => stop(g, Object.assign(operation.hostFailure,
          { unhealthy: true, stopHelperRetired: true, stopRelease: g.stopRelease ?? 'unconfirmed' }), 'SIGKILL'), mac ? 450 : 500);
        // Wait for release/unwind or the backstop before reporting the host loss.
        return action.then(() => { throw operation.hostFailure; }, error => {
          throw operation.physicalEscape ? error : operation.hostFailure;
        });
      });
      const result = await drainAfter(lost ? Promise.race([action, lost]) : action, operation, () => end?.drain?.());
      if ((operation.stopRequested || input && userStopped) && !operation.completed) {
        const error = stoppedRetired(g);
        stop(g, error, 'SIGKILL'); throw error;
      }
      return result;
    } catch (error) {
      if (operation.hostFailure) {
        // Only native provenance distinguishes a buffered Escape from
        // USER_STOPPED caused by our own host-loss cancellation.
        if (operation.physicalEscape && error.code === 'USER_STOPPED')
          throw Object.assign(error, { stopHostUnavailable: true, retry: 'read-first' });
        throw operation.hostFailure;
      }
      if (error.code === 'HAND_HOST_UNAVAILABLE' || error.stopHostUnavailable) throw error;
      if ((operation.stopRequested || input && userStopped) && (error.code !== 'USER_STOPPED' || error.unhealthy)) {
        throw stoppedFault(operation, error);
      }
      throw error;
    } finally {
      clearTimeout(operation.stopTimer);
      operation.live = false;
      if (activeStop === operation) activeStop = undefined;
      await end?.();
    }
  }
  function endWindowsTurn() {
    cancelEpoch++;
    const turn = windowsTurn++;
    windowsTurnLost = false;
    const g = generation;
    // An end never starts a helper, including during a cold preparation.
    if (!g || g.turn !== turn) return Promise.resolve();
    return send(g, 'turn-end', { turn }, timeoutMs);
  }
  function control(g, id, command) {
    if (g.stopped || g.closed) return;
    try { g.child.stdin.write(JSON.stringify({ protocol, platform: 'darwin', nonce: g.nonce, id, control: command }) + '\n'); }
    catch { stop(g, fault('DRIVER_IO', undefined, true)); }
  }
  function cancelPending() {
    if (!mac) return;
    for (const [id, call] of pending) if (call.action && !call.cancelled) {
      call.cancelled = true;
      control(call.g, id, 'cancel');
    }
  }
  function send(g, method, params, budget, context, beforeInput, operation, checkActive, stepOwner, personStart) {
    const cancelling = !mac && method === 'cancel';
    const lifecycle = !mac && ['turn-start', 'turn-end'].includes(method);
    if (g.stopped || disposed && !cancelling) throw fault('DRIVER_CLOSED');
    if (personStart && personStart.generation !== g.token) throw fault('DRIVER_RESTARTED');
    // The one place every request passes. Nothing below waits before the line is written, so this is the caller's last word
    // on whether the input may go: its lease, its cell and the person's Stop, after the Stop control and any menu recovery.
    // A request that only cancels or releases goes out whatever the answer would be.
    if (mac && !operation?.cancelBeforeInput) checkActive?.();
    // Reserve control capacity even when all 32 data slots are occupied.
    if (pending.size >= (cancelling || lifecycle ? 64 : 32)) throw fault('DRIVER_BUSY');
    if (g.next >= Number.MAX_SAFE_INTEGER) { stop(g, fault('DRIVER_PROTOCOL', undefined, true)); throw fault('DRIVER_PROTOCOL'); }
    const id = ++g.next;
    if (operation) operation.id = id;
    const observeGeometry = mac && !operation?.cleanup && g.geometryWire &&
      (ACTION_METHODS.includes(method) || ['getApp', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot'].includes(method));
    const inputLineage = g.readLineages?.get(params?.readId), keyboardLineage = g.readLineages?.get(params?.keyboardReadId);
    const coordinateLineage = g.coordinateLineages?.get(params?.coordinateReadId);
    const readLineages = inputLineage || keyboardLineage || coordinateLineage ?
      { input: inputLineage, keyboard: keyboardLineage, coordinate: coordinateLineage } : undefined;
    let line;
    try { line = JSON.stringify({ protocol, ...mac ? { platform: 'darwin' } : {}, nonce: g.nonce, id, method, params: mac && method === 'hover' && operation && !operation.cancelBeforeInput ? { ...params, hoverStopReady: true } : params, deadline: Date.now() + budget,
      ...mac && personStart ? { personStart: personStart.id } : {},
      ...!mac && checkpointTimings && !['ping', 'cancel'].includes(method) ? { checkpointTimings: true } : {},
      ...operation?.cancelBeforeInput ? { control: 'cancel-before-input' } : {}, ...context !== undefined ? { context } : {}, readLineages }); }
    catch (error) { if (!mac) throw error; throw fault('INVALID_PARAMS'); }
    // Reserve the fixed private token field before either wire owns this id.
    // Serialize params once: caller toJSON hooks cannot throw after registration.
    const bytes = Buffer.byteLength(line) + (observeGeometry ? 50 : 0);
    if (bytes > lineLimit) throw fault('DRIVER_LINE_LIMIT');
    if (g.child.stdin.writableLength + bytes + 1 > lineLimit + 1) throw fault('DRIVER_BUSY');
    try { if (!operation?.cleanup && method !== 'operation') g.actionWire?.begin(id, method, params); } catch {}
    const geometryTurn = observeGeometry ? g.geometryWire.begin(id, g.actionWire?.identity(id)) : undefined;
    if (geometryTurn) {
      g.actionWire?.bindTurn(id, geometryTurn);
      line = line.slice(0, -1) + ',"geometryTurn":"' + geometryTurn + '"}';
    }
    return new Promise((resolve, reject) => {
      // A lost action reply cannot prove non-delivery. Never replay it.
      const action = methods.includes(method) || method === 'stuckMenuEscape' || mac && method === 'operation';
      // The helper lets go of a held button at this same deadline. Without extra time the client killed it first in 99 of 400 slow drags.
      const grace = action ? 350 : 0;
      if ((action || operation) && !operation?.cancelBeforeInput) g.nothingHeld = false;
      const timer = setTimeout(() => {
        if (cancelling) {
          pending.delete(id);
          // A timed-out control reply may cross the job's reply. Retain bounded
          // ids so it cannot be mistaken for a forged data response later.
          if (g.lateCancels.size >= 32) stop(g, fault('DRIVER_PROTOCOL', 'Too many unanswered cancels.', true));
          else g.lateCancels.set(id, params.id);
          reject(fault('DEADLINE_EXCEEDED')); return;
        }
        stop(g, fault('DEADLINE_EXCEEDED',
        action ? mac ? 'Driver action timed out. Input may have been delivered. Read again before repeating.' :
          'Driver action timed out. Input may have landed; read again before repeating.' : 'Driver request timed out.', true));
      }, cancelling ? Math.min(budget, 300) : budget + grace);
      if (mac) pending.set(id, { g, method,
        channel: method === 'operation' ? channel : undefined, stepOwner,
        openEnvelopePhase: params.openEnvelope?.phase,
        openLocation: typeof params.openLocation === 'string',
        confirmOpenInput: params.openStep === undefined ? undefined : checkActive,
        charactersRequested: method === 'typeText' && typeof params.args?.[0] === 'string' ? [...params.args[0]].length : undefined,
        numberedClick: method === 'click' && params.args?.length === 1 && Number.isSafeInteger(params.args[0]),
        params: { windowId: params.windowId, processStart: params.processStart, rowFill: params.rowFill,
          checkFieldReceiver: params.checkFieldReceiver,
          selectKeys: method === 'click' && Object.hasOwn(params, 'selectOption'),
          selectSequence: method === 'click' && params.selectSequence === true },
        resolve, reject, timer, context, action, beforeInput, operation });
      if (mac && action && typeof checkActive === 'function') {
        const call = pending.get(id);
        const finish = fn => value => { clearTimeout(call.activeTimer); fn(value); };
        call.resolve = finish(call.resolve); call.reject = finish(call.reject);
        const poll = () => {
          if (pending.get(id) !== call || call.guardFailure) return;
          try { checkActive(); }
          catch (error) { call.guardFailure = error; control(g, id, 'cancel'); return; }
          call.activeTimer = setTimeout(poll, 20);
        };
        call.activeTimer = setTimeout(poll, 20);
      }
      if (mac && method === 'hover' && typeof beforeInput === 'function') {
        const call = pending.get(id);
        const finish = fn => value => { clearTimeout(call.hoverGuardTimer); fn(value); };
        call.resolve = finish(call.resolve); call.reject = finish(call.reject);
        const poll = async () => {
          if (pending.get(id) !== call || call.guardFailure) return;
          try { await beforeInput(); }
          catch (error) {
            if (pending.get(id) === call) { call.guardFailure = error; control(g, id, 'cancel'); }
            return;
          }
          if (pending.get(id) === call) call.hoverGuardTimer = setTimeout(poll, 20);
        };
        call.hoverGuardTimer = setTimeout(poll, 20);
      }
      if (!mac) {
        let finish;
        const done = new Promise(resolve => { finish = resolve; });
        pending.set(id, { g, method, resolve(value) { finish(); resolve(value); },
          reject(error) { finish(); reject(error); }, done, timer, context, action,
          ...lifecycle ? { turn: params.turn } : {},
          ...cancelling ? { cancelTarget: params.id } : {} });
      }
      try {
        if (stepOwner) {
          if (stepOwner !== channel || stepOwner.g !== g) throw fault('DRIVER_RESTARTED');
          const frame = stepOwner.frame(JSON.parse(line), error => {
            if (pending.delete(id)) { clearTimeout(timer); reject(error); }
          });
          line = JSON.stringify(frame);
          if (Buffer.byteLength(line) > lineLimit) throw fault('DRIVER_LINE_LIMIT');
        }
        if (mac && method === 'modifiers' && !operation?.cancelBeforeInput)
          pending.get(id).modifierChange = params.args?.[0];
        g.child.stdin.write(line + '\n');
      } catch { stop(g, fault('DRIVER_IO', undefined, true)); }
    });
  }
  async function beginOperation(plan, checkActive) {
    const g = generation;
    if (userStopped) throw stoppedInput();
    if (!mac || !g || g.stopped || !g.methods.includes('operation') || menuRecovery.size || activeStop ||
        channel || pending.size) throw fault('DRIVER_BUSY');
    const frozen = structuredClone(plan);
    const budget = frozen.deadline - Date.now();
    if (!Number.isInteger(budget) || budget < 1 || budget > DRIVER_MAX_BUDGET_MS ||
        !Number.isSafeInteger(frozen.readId) || frozen.readId <= g.readBase) throw fault('INVALID_PARAMS');
    checkActive();
    let owner;
    try { owner = operationChannel(frozen, { checkActive }); }
    catch (error) { throw Object.assign(error, { delivery: 'not-sent', retry: 'safe' }); }
    owner.g = g;
    channel = owner;
    const operation = { g, live: true };
    activeStop = operation;
    let end, terminal;
    const release = async () => {
      try { await end?.drain?.(); }
      finally {
        clearTimeout(operation.stopTimer);
        operation.live = false;
        if (activeStop === operation) activeStop = undefined;
        if (channel === owner) channel = undefined;
        await end?.();
      }
    };
    const cancel = () => {
      if (!operation.live || operation.cancelled) return;
      operation.cancelled = true;
      if (operation.id) control(g, operation.id, 'cancel');
    };
    try {
      end = await stopControl?.begin({ windowId: frozen.windowId, processStart: frozen.processStart }, () => personStop(operation));
      owner.recordProgress = end?.recordProgress;
      if (userStopped || g !== generation || g.stopped) throw stoppedInput();
      const { windowId, processStart, personToken, steps, verb, pid, bundleId, readId } = frozen;
      const params = { windowId, processStart, readId: readId - g.readBase, personToken,
        args: [{ token: owner.token, pid, bundleId, verb, steps: steps.map(({ method, args }) => ({ method, args })),
          ...verb === 'open' ? { url: frozen.url, newTab: frozen.newTab } : {} }] };
      if (driveLocked) params.allowLocked = true;
      const remaining = frozen.deadline - Date.now();
      if (remaining <= 0) throw fault('DEADLINE_EXCEEDED');
      const action = send(g, 'operation', params, remaining, undefined, undefined, operation, checkActive);
      operation.nativeSettled = action.then(() => {}, () => {}).finally(() => clearTimeout(operation.stopTimer));
      terminal = drainAfter(action, operation, release).catch(error => {
        if (operation.stopRequested && !['USER_STOPPED', 'HAND_HOST_UNAVAILABLE'].includes(error.code))
          error = stoppedFault(operation, error);
        owner.fail(error);
        throw error;
      });
      terminal.catch(() => {});
      owner.attach({ id: operation.id, nonce: g.nonce, protocol }, message => {
        try { g.child.stdin.write(JSON.stringify(message) + '\n'); }
        catch { stop(g, fault('DRIVER_IO', undefined, true)); }
        return terminal;
      });
      // send() polls checkActive for the entire root, including time between
      // progress frames. Host loss uses the same stop and release as Escape.
      const lostControl = () => { if (operation.live && !operation.completed) personStop(operation); };
      end?.failure?.then(lostControl, lostControl);
      await owner.ready;
      return Object.freeze({
        async run(task) {
          if (owner.terminalError) throw owner.terminalError;
          return operationScope.run(owner, task);
        },
        get receipts() { return owner.receipts; },
        async finish() {
          try { return await owner.finish(); }
          catch (error) { cancel(); await terminal.catch(() => {}); throw error; }
        },
        async cancel() { cancel(); await terminal.catch(() => {}); },
      });
    } catch (error) {
      if (terminal) { cancel(); await terminal.catch(() => {}); }
      else await release();
      throw error;
    }
  }
  function cancel() {
    cancelEpoch++;
    // Do not start or replace a host to cancel it. Include reads and captures;
    // cancel frames and health probes never cancel themselves.
    const calls = [...pending.entries()].filter(([, call]) => !['cancel', 'ping', 'turn-start', 'turn-end'].includes(call.method));
    return Promise.all(calls.map(([id, call]) => {
      if (!call.cancelling) {
        try { call.cancelling = send(call.g, 'cancel', { id }, 300).catch(() => {}); }
        catch { call.cancelling = Promise.resolve(); }
      }
      return call.cancelling;
    }));
  }
  async function cancelAndCollect() {
    const jobs = [...pending.values()].filter(call => !['cancel', 'ping', 'turn-start', 'turn-end'].includes(call.method));
    let timer;
    try {
      // The acknowledgment proves flag delivery, not release of held input.
      // Give the original jobs the same bounded window to report cleanup.
      await Promise.all([cancel(), Promise.race([
        Promise.all(jobs.map(call => call.done)),
        new Promise(resolve => { timer = setTimeout(resolve, 300); }),
      ])]);
    } finally { clearTimeout(timer); }
  }
  function retireWindows(code, closing = false) {
    if (closing) disposed = true;
    const previous = windowsRetirement;
    const cancelled = cancelAndCollect();
    const retirement = (async () => {
      if (previous) await previous.catch(() => {});
      await cancelled;
      if (starting) await starting.catch(() => {});
      unavailable = undefined;
      if (generation) stop(generation, fault(code, undefined, !closing));
      await waitForRetirement();
    })();
    windowsRetirement = retirement;
    const clear = () => { if (windowsRetirement === retirement) windowsRetirement = undefined; };
    retirement.then(clear, clear);
    return retirement;
  }
  return Object.freeze({ request, setSiteLimits(check) { siteLimits = check; }, cancelPending, ...!mac ? { cancel, endWindowsTurn } : {},
    get helperGeneration() { return generation?.token; },
    get approvalGeneration() { return mac ? nextHelperToken : undefined; },
    ...mac ? {
      // The running helper advertised this method in its verified handshake.
      beginOperation,
      markPersonStart() {
        const g = generation;
        if (!g || g.stopped) throw fault('DRIVER_RESTARTED');
        if (!g.supportsPersonStart) return undefined;
        // Use the normal request ID space so retirement rejects a waiting
        // marker too. No action, operation step or approval travels here.
        if (pending.size >= 32) throw fault('DRIVER_BUSY');
        if (g.next >= Number.MAX_SAFE_INTEGER) throw fault('DRIVER_PROTOCOL');
        const id = ++g.next;
        const line = JSON.stringify({ protocol, platform: 'darwin', nonce: g.nonce, control: 'person-start', id }) + '\n';
        if (g.child.stdin.writableLength + line.length > lineLimit + 1) throw fault('DRIVER_BUSY');
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => stop(g, fault('DEADLINE_EXCEEDED', undefined, true)), timeoutMs);
          pending.set(id, { g, personStart: true, resolve, reject, timer });
          try { g.child.stdin.write(line); }
          catch { stop(g, fault('DRIVER_IO', undefined, true)); }
        });
      },
      supports: method => !!generation && !generation.stopped && Array.isArray(generation.methods) && generation.methods.includes(method),
      runtimeReceipt: () => generation && !generation.stopped && generation.runtimeReceipt
        ? structuredClone(generation.runtimeReceipt) : undefined,
      get stopAfterSuccess() { return stopAfterSuccess; },
      acknowledgeInputWarning() { lostInput = false; },
      async stopHeld() {
        userStopped = true;
        // A native Stop already released every registered hold. A second
        // release during host drain would replace that receipt.
        if (activeStop?.released) return lostInput ? undefined : 'posted';
        // An in-flight native call owns its own finally cleanup. A stepped
        // helper also has to release modifiers retained in this native helper.
        if (activeStop && !activeStop.replied) {
          const operation = activeStop;
          personStop(operation);
          // Before the control opens, the request has no id and can now only
          // send cancel-before-input. Prior holds still require a receipt.
          if (operation.id === undefined && !operation.g.heldModifiers?.size && !operation.g.unconfirmedInput)
            return lostInput ? undefined : 'idle';
          // Collection must not retire the wire before the native release
          // receipt (or its existing Stop backstop). Never await host drain here.
          await operation.nativeSettled;
          // Settlement includes transport failures. Only the final native
          // reply covers persistent modifiers as well as the current hold.
          return operation.released && !lostInput ? 'posted' : undefined;
        }
        if (!generation?.methods || generation.stopped) return lostInput ? undefined : 'idle';
        const g = generation;
        sendStopControl(g, 'release');
        // This helper confirmed its last release and has had no input since. A second question proves nothing, and its
        // answer is lost when an Escape's cleanup is about to restart the helper.
        if (g.nothingHeld) return lostInput ? undefined : 'idle';
        const timer = setTimeout(() => stop(g, stoppedRetired(g), 'SIGKILL'), mac ? 450 : 500);
        try { await send(g, 'modifiers', {}, 500, undefined, undefined, { cancelBeforeInput: true, cleanup: true }); }
        catch (error) {
          const answered = error.code === 'USER_STOPPED' && !error.unhealthy;
          // The stopped call has to hear that its helper never answered the release.
          if (g.stopped || lostInput) return answered ? undefined : 'lost';
          // Any other answer confirms nothing. It warns, and never keeps the person's message from lifting Stop.
          return answered ? error.stopRelease : undefined;
        }
        finally { clearTimeout(timer); }
      },
      userPrompt() {
      // Parent-only continuation from an attributed prompt, never a helper method
      // that evaluated code can invoke. A new prompt cannot revive a running call.
      if (activeStop || [...pending.values()].some(call => call.action)) return false;
      userStopped = false;
      stopAfterSuccess = false;
      sendStopControl(generation, 'prompt');
      return true;
    } } : {},
    ...(mac ? Object.fromEntries(ACTION_METHODS.map(method => [method, (identity, args, options) =>
      request(method, { ...Object.fromEntries(['windowId', 'processStart', 'readId', 'personToken', 'rowFill']
        .filter(key => Object.hasOwn(identity, key)).map(key => [key, identity[key]])), args, read: options?.read ?? 'none' }, options)])) : Object.fromEntries(WINDOWS_ACTION_METHODS.map(method => [method, (identity, args, options = {}) => {
      const { bindingId, ...actionIdentity } = identity;
      const params = structuredClone(validateActionParams(method, { ...actionIdentity, args }));
      const bound = { windowId: params.windowId, processStart: params.processStart, readId: params.readId,
        ...bindingId !== undefined ? { bindingId } : {} };
      const { foreground, ...requestOptions } = options;
      return foregroundFallback({ action: method, identity: bound, args: params.args, foreground,
        background: () => request(method, params, requestOptions),
        verify: () => request('verifyWindowIdentity', windowsBinding(bound), requestOptions),
      });
    }]))),
    ...mac ? {
      onInputDiagnostic(listener) {
        if (typeof listener !== 'function') throw new TypeError('A diagnostic listener is required');
        diagnosticListeners.add(listener); return () => diagnosticListeners.delete(listener);
      },
      onPrivateDiagnostic(listener) {
        if (typeof listener !== 'function') throw new TypeError('A private diagnostic listener is required');
        privateDiagnosticListeners.add(listener); return () => privateDiagnosticListeners.delete(listener);
      },
      onRetire(listener) {
        if (typeof listener !== 'function') throw new TypeError('A retirement listener is required');
        retireListeners.add(listener); return () => retireListeners.delete(listener);
      },
      supportsLiveObservation: () => generation?.liveObservation === true && !generation.stopped,
      endLiveObservation() {
        const g = generation;
        if (!g?.liveObservation || g.stopped) return;
        try { g.child.stdin.write(JSON.stringify({ protocol, platform: 'darwin', nonce: g.nonce, control: 'live-end' }) + '\n'); }
        catch { /* The retiring helper also drops its observation on EOF. */ }
      },
      endGeometryTurn() {
        const g = generation, turn = g?.geometryWire?.end();
        if (!g || !turn || g.stopped) return;
        try { g.child.stdin.write(JSON.stringify({ protocol, platform: 'darwin', nonce: g.nonce, control: 'geometry-end', turn }) + '\n'); }
        catch { g.geometryWire.close(); }
      },
      health: options => request('health', {}, options),
      listWindows: options => request('listWindows', {}, options),
      resolveApp: (selector, options) => request('resolveApp', { selector }, options),
    } : {},
    ping: options => request('ping', {}, options),
    getState: options => request('getState', {}, options),
    listApps: options => request('listApps', {}, options),
    getApp: (selector, options) => request('getApp', { selector }, options),
    ...Object.fromEntries(['getAXState', 'getScreenshot', 'getAXStateAndScreenshot', 'verifyWindowIdentity'].map(method =>
      [method, mac ? async (windowId, { processStart, depth, budgetMs, format, scale, ...options } = {}) => request(method, { ...windowBinding({ windowId, processStart }),
        ...depth !== undefined ? { depth } : {}, ...budgetMs !== undefined ? { budgetMs } : {},
        ...format !== undefined ? { format } : {}, ...scale !== undefined ? { scale } : {} }, options) : async (windowId, { processStart, ...options } = {}) => request(method, windowsBinding({ windowId, processStart }), options)])),
    async restart() {
      if (!mac) return retireWindows('DRIVER_RESTARTED');
      if (starting) await starting.catch(() => {}); unavailable = undefined;
      if (generation) stop(generation, fault('DRIVER_RESTARTED', undefined, true)); await waitForRetirement();
    },
    async close() {
      if (!mac) return retireWindows('DRIVER_CLOSED', true);
      disposed = true; if (starting) await starting.catch(() => {});
      if (generation) stop(generation, fault('DRIVER_CLOSED')); await waitForRetirement();
    },
  });
}

export function createMacDriverClient({ platform = process.platform, prepare, hostOptions, timeoutMs, lineLimit,
  diagnostics, minimumApiVersion, requiredMethods, driveLocked, failureMemoMs, actionEvents, stopControl } = {}) {
  return createDriverClient({ driverPlatform: 'darwin', platform, prepare, hostOptions, timeoutMs, lineLimit,
    diagnostics, minimumApiVersion, requiredMethods, driveLocked, failureMemoMs, actionEvents, stopControl });
}
export function createWindowsDriverClient({ platform = process.platform, prepare, hostOptions, timeoutMs, lineLimit, checkpointTimings = false } = {}) {
  return createDriverClient({ driverPlatform: 'win32', platform, prepare, hostOptions, timeoutMs, lineLimit, checkpointTimings });
}
