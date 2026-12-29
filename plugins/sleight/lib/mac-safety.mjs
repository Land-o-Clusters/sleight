const namedFocusNotice = /* notice */ 'Glide set AXFocused on the named element before this key.';
import { identityErrorStep, identityFieldStep, macIdentityError } from './repl/identity-steps.mjs';
// Native admission belongs to the parent, never to evaluated JavaScript.
import { createDriverSafety } from './driver-safety.mjs';
import { createHmac, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyWindowIdentity } from './repl/identity.mjs';
import { DRIVER_ACTION_METHODS } from './mac-driver/protocol.mjs';
import { glideHoverUnavailable } from './mac-driver/hover.mjs';
import { formatMacDriverError, personWaitNotice, MAC_DRIVER_PARAM_FIELDS, MAC_DRIVER_SENTENCES } from './mac-driver/errors.mjs';
import { treeRows, focusedRow, secureTarget } from './secure-field.mjs';
import { parseKeyChord, sendsFieldText } from './mac-driver/keys.mjs';
import { clipboardChord, clipboardControl, refuseClipboardCommand, refuseClipboardRow } from './clipboard-policy.mjs';
import { macDriverRole } from './mac-driver/roles.mjs';
import { isOwnHost, ownLine } from './own-host.mjs';
import { terminalName, terminalSelector, terminalWarning } from './app-policy.mjs';
import { GLIDE_LOCAL_TARGET_NOTICE } from './local-tool-policy.mjs';
import { ALLOW_FORBIDDEN_COMMAND } from './blocked-apps.mjs';
import { addressSite, ownPage, pageSite, pageSiteRefusal } from './permissions.mjs';
import { systemExecutable } from './platform/darwin-ancestry.mjs';
import { classifyAncestorPath } from './app-policy/ancestry.mjs';
import { admitsMacInput } from './mac-driver/input-registrar.mjs';
import { macInputTicketError, localToolChangesInput } from './mac-driver/input-ticket.mjs';
import { helperInspection, validateHelperInspection } from './repl/helpers.mjs';
import { normalizeMacAction } from './repl/arguments.mjs';
import { PublicRow } from './mac-driver/row-space.mjs';
import { resolveMacPolicyTargets } from './mac-driver/diff.mjs';
import { unansweredFor, unansweredNotice } from './remote-approvals.mjs';
import { elementLines, windowFromText } from './document-scope.mjs';
import { closedSelectOptionTree, closedSelectPayment, paymentKey, typedActivation, unseenPagePayment } from './payment-gate.mjs';
import { enginePayment, pageDialogText } from './payment-gate.mjs';
import { optionsOf, parseTree } from './repl/intent-verbs.mjs';
import { unpricedPurchase, unpricedPurchaseRow } from './glide-purchase-refusal.mjs';
import { createCallLease } from './call-lease.mjs';
import { NO_BEATS_LATER_YES, appsNamed, createAppAccess } from './app-access.mjs';

// As in open_file, keep the plain path when the filesystem cannot resolve it.
// Decode once so a filename containing "%20" stays distinct from one containing a space.
function documentPath(url) {
  let path;
  try { path = fileURLToPath(url).replace(/\/+$/, '') || '/'; }
  catch { return undefined; }
  try { return realpathSync(path); }
  catch { return path; }
}

// Protection 3 (D157): an option the relay's payment policy would stop or ask about when chosen, as a click on it: the
// payment rule's page decision, or D84's unpriced purchase control.
const selectOptionGated = (number, label, text) => closedSelectPayment(number, label, text) ||
  unpricedPurchase('click', [number], closedSelectOptionTree(number, label, text) ?? '') === true;
// Type-ahead can select a different item on the first letter. A point probes the whole page.
export function selectPayment(number, text) {
  const tree = parseTree(text), field = tree.byNumber.get(number);
  return !field || enginePayment('click', [[0, 0]], text, {}, true) === true ||
    tree.rows.some(at => (at.role === 'button' || at.role === 'link') && unpricedPurchaseRow(at)) ||
    optionsOf(field).some(at => selectOptionGated(number, at.label || at.attrs.Description, text));
}
const MENU_ITEM_ROW = /^\t+\d+ menu item(?: |$)/m;
// Whether a window's page is missing from its reads: from the read the helper marks so until one that shows a page. A cut read
// or one with a smaller depth can't tell.
const pageMissing = (read, last = false) => read.receipt?.truncationReason === 'page-missing' ||
  last && !/^\t*\d+ (?:web area|HTML content)\b/m.test(read.text);
export const MAC_LAUNCH_NOTICE = 'sleight: background app identity changed or could not be verified. Tell the user.';
export const MAC_LAUNCH_REREAD_NOTICE = 'sleight: launch reread unavailable; kept the first read.';
export const MAC_SELECTION_DROPPED_NOTICE = /* notice */ 'Earlier window selection was dropped after getApp failed; use select_window again.';
export const MAC_LAUNCH_REFUSALS = Object.freeze({
  identity: MAC_LAUNCH_NOTICE,
  activation: 'sleight: the launched app took focus. Tell the user; focus was not restored.',
  restored: 'sleight: the launched app took focus. sleight restored the previous app once. Tell the user.',
  focus: 'sleight: background app launch could not verify focus.',
  NO_WINDOWS_AVAILABLE: 'sleight: the background app opened no window before the deadline. Ask the user to open one, then acquire the app again.',
  LAUNCH_FAILED: 'sleight: the background app did not finish launching.',
  DEADLINE_EXCEEDED: 'sleight: the background app launch deadline expired.',
  DRIVER_PROTOCOL: 'sleight: the background app launch reply was invalid. Tell the user.',
});
export const MAC_SAFETY_NOTICES = Object.freeze({
  policy: 'sleight: app policy is unavailable. No app content was read. Stop and tell the user.',
  permissions: 'sleight: permissions are unavailable. No app content was read. Stop and tell the user.',
  ancestry: 'sleight: the agent host could not be verified. No app content was read. Stop and tell the user.',
  declined: 'sleight: app access was declined. Stop and tell the user. Their next message lets you ask again.',
  forbidden: `sleight: this app is a terminal. Only the user may lift this refusal with \`${ALLOW_FORBIDDEN_COMMAND}\`.`,
});
export const MAC_WINDOW_NOTICES = Object.freeze({
  hidden: 'sleight: the app is hidden; ask the user to unhide it on this Space before input.',
  minimized: 'sleight: the window is minimized; ask the user to restore it on this Space before input.',
  otherSpace: 'sleight: the window is on another Space or off screen. Use elements. Keys need focus in the app.',
  fullScreenOtherSpace: 'sleight: the window is in a full-screen Space outside the current Space. Read only.',
  fullScreenCurrentSpace: 'sleight: the window is full screen on the current Space.',
  splitView: 'sleight: Split View or partial full screen; ask the user to exit Split View before input.',
  unverified: 'sleight: the window\'s current Space could not be verified; ask the user to bring it to this Space and read again.',
});
// Pin the native refusal wording too. Only these exact helper messages bypass
// the generic error formatter; app text can never supply a new instruction.
export const MAC_WINDOW_REFUSALS = Object.freeze(Object.fromEntries(Object.entries(MAC_WINDOW_NOTICES)
  .filter(([key]) => key !== 'fullScreenCurrentSpace')
  .map(([key, note]) => [key, note.replace(/ before input\.$/, '.') +
    ' Input refused.'])));
export const macWindowCandidate = row => row.onScreen !== false || Boolean(row.title) || row.identityVerified === true;
// Derive advice only from parent-observed metadata, never from app text.
export function macWindowNote(window) {
  if (window?.hidden === true) return MAC_WINDOW_NOTICES.hidden;
  if (window?.minimized === true) return MAC_WINDOW_NOTICES.minimized;
  if (window?.onScreen === false) return window.fullScreen === true
    ? MAC_WINDOW_NOTICES.fullScreenOtherSpace : MAC_WINDOW_NOTICES.otherSpace;
  if (window?.onScreen === true && window.fullScreen === true) {
    if (window.fullScreenTile === true) return MAC_WINDOW_NOTICES.splitView;
    if (window.fullScreenTile === false) return MAC_WINDOW_NOTICES.fullScreenCurrentSpace;
    return MAC_WINDOW_NOTICES.unverified;
  }
}
const fail = (code, message = code, details = {}) => { throw Object.assign(Error(message), { code, parentSafety: true, delivery: 'not-sent',
  retry: ['TARGET_CHANGED', 'READ_FIRST_REQUIRED'].includes(code) ? 'read-first' : 'safe', ...details }); };
export const MAC_FIELD_FOCUS_NOTICE = "sleight: field <n> didn't get the text, because another field has the focus. Click it, then typeText.";
export const MAC_FIELD_CLICKED_NOTICE = 'Field <n> was clicked and no text was written.';
export const MAC_ACTION_RECOVERY_NOTICES = Object.freeze({
  turnBeliefHold: /* notice */ "KEY_FOCUS_UNAVAILABLE step=turn-belief-hold. Input to this app is held for the rest of this turn. An earlier click's cleanup is unconfirmed. Stop and tell the user, or end the turn.",
  truncatedScroll: /* notice */ 'The page read is incomplete. Get one fresh window read to check for a cookie wall before scrolling.',
  truncatedScrollAgain: /* notice */ 'The fresh read is still incomplete. This page cannot be scrolled safely. Ask the user to scroll it.',
});
// GCK1 C2 row classes, judged on the read the input is admitted against (and again on a resume observation): the one
// secure detector and the one clipboard policy, before any post. The helper keeps its own checks; this is the parent's.
// Value writes and selections use the helper's name rule too (DriverSemantic.swift); keys use the platform rule.
const inputActivation = (method, args) => method === 'pressKey' ? paymentKey(args[0])
  : method === 'typeText' ? typedActivation(args[0]) : undefined;
// GSF2: with a secure field focused or targeted, a key goes only when it cannot change the field: Tab, shift+Tab,
// Return, KP_Enter, Escape and the four arrows, with no other modifier. The check runs on the canonical parse the
// driver sends (keys.mjs), so aliases and chord spellings are normalized; a chord it cannot parse refuses.
const SECURE_FOCUS_KEYS = new Set(['Tab', 'Return', 'KP_Enter', 'Escape', 'Left', 'Right', 'Up', 'Down']);
export function secureFocusKey(key) {
  let parsed;
  try { parsed = parseKeyChord(key); } catch { return false; }
  if (!SECURE_FOCUS_KEYS.has(parsed.key)) return false;
  return !parsed.modifiers.length || parsed.key === 'Tab' && parsed.modifiers.length === 1 && parsed.modifiers[0] === 'shift';
}
export function refuseMacInputRowClasses(method, args, params, text, window, read) {
  const rows = treeRows(text);
  const secure = n => Number.isSafeInteger(n) && secureTarget(text, n, { rows });
  const refuseSecure = () => fail('SECURE_FIELD', MAC_DRIVER_SENTENCES.SECURE_FIELD, { targetStep: 'parent-secure' });
  const focus = focusedRow(text, rows);
  const focusSecure = window?.focusedSecureField === true || secure(focus);
  if (['setValue', 'selectText'].includes(method) && secure(args[0])) refuseSecure();
  if (method === 'performSecondaryAction') {
    if (secure(args[0])) refuseSecure();
    if (typeof args[1] === 'string') refuseClipboardCommand(args[1]);
  }
  if (method === 'drag' && (secure(args[0]) || secure(args[1]))) refuseSecure();
  if (['typeText', 'paste'].includes(method) && (Number.isSafeInteger(params?.target) ? secure(params.target) : focusSecure))
    refuseSecure();
  if (method === 'pressKey' && (focusSecure || secure(params?.target)) && !secureFocusKey(args[0])) refuseSecure();
  const activation = inputActivation(method, args);
  // Clipboard: a row named Copy or Cut writes the pasteboard and one named Paste reads it, by click, named action,
  // drag source or an activation key on the focused row.
  const activated = ['click', 'doubleClick', 'performSecondaryAction', 'drag'].includes(method) ? [args[0]]
    : activation ? [focus] : [];
  for (const n of activated.filter(Number.isSafeInteger)) {
    const row = rows.get(n);
    if (!row) continue;
    const isControl = ({ body, parents }) => clipboardControl(body, parents.map(parent => rows.get(parent)?.body));
    if (isControl(row)) {
      refuseClipboardRow(row.body);
      if (method !== 'drag') for (const child of rows.values())
        if (child.depth <= row.depth + 2 && child.parents.includes(n) && macDriverRole(child.body) === 'text')
          refuseClipboardRow(child.body);
    }
    // A drag can activate the source's containing control on mouse-down.
    if (method === 'drag') for (const parent of row.parents) {
      const containing = rows.get(parent);
      if (isControl(containing)) refuseClipboardRow(containing.body);
    }
  }
}

const changed = step => { throw Object.assign(macIdentityError(step), { parentSafety: true, delivery: 'not-sent', retry: 'safe' }); };
const missingWindow = error => !error.unhealthy && !error.personTookOver &&
  (error.code === 'WINDOW_NOT_FOUND' || error.code === 'NO_WINDOWS_AVAILABLE');
const openWaitMs = 2400;
// Four gaps total 900 ms. Allow another 300 ms for intervening reads and scheduling.
const openURLWaitMs = 1200;
const openLost = /* notice */ 'Glide lost its helper after the file request. The file may be open. Check its window before trying again.';
function checkOwner(expected, observed, partial = false) {
  for (const key of ['pid', 'processStart', 'bundleId']) {
    if (partial && observed[key] === undefined) continue;
    if (expected[key] !== observed[key]) changed(identityFieldStep(key));
  }
}
const validString = value => typeof value === 'string' && value.length > 0 && value.length <= 32768 &&
  value.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const binding = window => ({ windowId: window.windowId, processStart: window.processStart });
const boundsEqual = (a, b) => ['x', 'y', 'width', 'height'].every(key => Number.isFinite(a?.[key]) && a[key] === b?.[key]);
// The opaque process start is part of the lease key. Titles never move a lease.
export const macLeaseTarget = window => ({ appId: window.bundleId,
  title: JSON.stringify([window.windowId, window.pid, window.processStart]), url: null });

// Each walk uses one deadline across its child calls, including bundle IO.
function ancestryBudget(now, budgetMs = 3000) {
  const deadline = now() + budgetMs;
  return () => { const left = deadline - now(); if (left <= 0) throw Error('ANCESTRY_UNAVAILABLE'); return left; };
}
function readParentPid(pid, run, left) {
  const parent = String(run('/bin/ps', ['-p', String(pid), '-o', 'ppid='],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: left(), stdio: ['ignore', 'pipe', 'ignore'] })).trim();
  left();
  if (!/^[1-9][0-9]*$/.test(parent) || !Number.isSafeInteger(Number(parent))) throw Error('ANCESTRY_UNAVAILABLE');
  return Number(parent);
}
export function macProcessParents({ pid, run = execFileSync, now = Date.now, budgetMs = 3000 } = {}) {
  const rows = [], seen = new Set(), left = ancestryBudget(now, budgetMs);
  if (!Number.isSafeInteger(pid) || pid <= 1) throw Error('ANCESTRY_UNAVAILABLE');
  for (let depth = 0; pid > 1 && depth < 32; depth++) {
    if (seen.has(pid)) throw Error('ANCESTRY_UNAVAILABLE');
    seen.add(pid); rows.push(pid);
    pid = readParentPid(pid, run, left);
  }
  if (pid !== 1) throw Error('ANCESTRY_UNAVAILABLE');
  return rows;
}
// GLF2: the helper's kernel facts for one verified process (DriverProcessFacts.swift).
// They stand in for the target walk's ps and lsof calls for the rest of one
// dispatch. undefined means the helper sent none and the spawned walk applies;
// a present row that is unusable returns `unavailable`, which refuses.
export function macKernelFacts(value, window, uid = process.getuid()) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Number.isSafeInteger(value.pid) ||
      value.pid !== window?.pid || !validString(value.processStart) || value.processStart !== window?.processStart)
    fail('DRIVER_PROTOCOL');
  const unavailable = { pid: value.pid, processStart: value.processStart, unavailable: true };
  const chain = value.chain, seen = new Set();
  if (!Array.isArray(chain) || !chain.length || chain.length > 32) return unavailable;
  for (const [index, row] of chain.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || !Number.isSafeInteger(row.pid) || row.pid <= 1 ||
        seen.has(row.pid) || !Number.isSafeInteger(row.ppid) || row.ppid < 1 || !Number.isSafeInteger(row.uid) || row.uid < 0 ||
        row.pid !== (index === 0 ? value.pid : chain[index - 1].ppid) ||
        (index === chain.length - 1 ? row.ppid !== 1 : row.ppid <= 1) ||
        ![row.path, row.command].every(text => text === null || typeof text === 'string' && text.length <= 32768))
      return unavailable;
    seen.add(row.pid);
  }
  // ps output was trimmed and an empty name refused. lsof's path was its first
  // txt row, which it could not read for another user's process: that target
  // keeps no path and policy refuses it as before.
  const text = value => typeof value === 'string' && value.length ? value : null;
  return { pid: value.pid, processStart: value.processStart,
    executablePath: chain[0].uid === uid ? text(chain[0].path) : null,
    chain: chain.map(row => ({ pid: row.pid, command: typeof row.command === 'string' ? row.command.trim() : '', path: text(row.path) })) };
}
// The relay's own-host test for one target-chain pid. With the helper's kernel
// name (ps comm's own source) it spawns nothing; without it, ps as before.
export const macOwnHostPid = ({ owned = () => false, run = execFileSync } = {}) => (pid, timeout, command) => {
  const path = typeof command === 'string' ? command.trim() : String(run('/bin/ps', ['-p', String(pid), '-o', 'comm='],
    { encoding: 'utf8', timeout, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] })).trim();
  if (!path) throw Error('ANCESTRY_UNAVAILABLE');
  return (isOwnHost(path) || owned(pid)) && path;
};
function ancestorProcessTable(run, left) {
  const output = String(run('/bin/ps', ['-A', '-o', 'pid=,ppid=,comm='],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: left(), maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
  left();
  const table = new Map(); let current;
  const lines = output.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const line of lines) {
    const header = /^\s*([0-9]+)(?=\s)/.exec(line);
    if (header) {
      const pid = Number(header[1]), rows = table.get(pid) ?? [];
      current = { text: line }; rows.push(current); table.set(pid, rows);
    } else if (current) {
      // Keep a newline in a command attached to its row. Ignoring this tail
      // could make an invalid ancestor look like a valid command prefix.
      current.text += '\n' + line;
    }
  }
  left();
  return { get(pid) {
    const rows = table.get(pid);
    if (!rows) return undefined;
    if (rows.length !== 1 || /[\r\n\u2028\u2029]/.test(rows[0].text)) throw Error('ANCESTRY_UNAVAILABLE');
    const match = /^\s*(0|[1-9][0-9]*)\s+(0|[1-9][0-9]*)\s+(.+)$/.exec(rows[0].text);
    if (!match || Number(match[1]) !== pid || !Number.isSafeInteger(pid) || !Number.isSafeInteger(Number(match[2])) ||
        !validString(match[3].trim())) throw Error('ANCESTRY_UNAVAILABLE');
    return { pid, ppid: Number(match[2]), command: match[3].trim() };
  } };
}
// Every row needs its own kernel path, including shells and root-owned rows.
function ancestorExecutables(rows, left, run) {
  const paths = new Map(), mapped = new Set(rows.map(row => row.pid));
  // lsof's process field binds each first txt path to its requested PID. One
  // scan covers the chain; repeating that scan per level can exhaust the budget.
  const output = String(run('/usr/sbin/lsof', ['-a', '-p', [...mapped].join(','), '-d', 'txt', '-Fn'],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: left(), stdio: ['ignore', 'pipe', 'ignore'] }));
  left();
  let current;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      current = /^[1-9][0-9]*$/.test(line.slice(1)) ? Number(line.slice(1)) : undefined;
      if (!mapped.has(current)) throw Error('ANCESTRY_UNAVAILABLE');
    } else if (line.startsWith('n')) {
      if (current === undefined) throw Error('ANCESTRY_UNAVAILABLE');
      if (!paths.has(current)) paths.set(current, line.slice(1));
    }
  }
  return paths;
}
export function macProcessAncestry({ pid = process.pid, run = execFileSync, executable, onLookup,
  now = Date.now, budgetMs = 3000, readBundleId = (plist, timeout) => String(run('/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] })).trim() } = {}) {
  const started = now(), rows = [], seen = new Set(), left = ancestryBudget(now, Math.min(3000, budgetMs));
  let spawnCount = 0, outcome = 'refused', timedOut = false;
  const childRun = run;
  run = (file, args, options) => {
    spawnCount++;
    try { return childRun(file, args, { ...options, timeout: options.timeout, killSignal: 'SIGKILL' }); }
    catch (error) { timedOut ||= error?.code === 'ETIMEDOUT'; throw error; }
  };
  try {
    if (!Number.isSafeInteger(pid) || pid <= 1) throw Error('ANCESTRY_UNAVAILABLE');
    // The production path reads parent and command together in one snapshot.
    // Keep the injected executable seam for callers with their own OS facts.
    const table = executable ? undefined : ancestorProcessTable(run, left);
    for (let depth = 0; pid > 1 && depth < 32; depth++) {
      left();
      if (seen.has(pid)) throw Error('ANCESTRY_UNAVAILABLE');
      seen.add(pid);
      let facts, ppid;
      if (executable) {
        const path = executable(pid, left());
        left();
        if (!validString(path) || !classifyAncestorPath(path, () => 'path-validation')) throw Error('ANCESTRY_UNAVAILABLE');
        facts = { path, ...classifyAncestorPath(path, plist => readBundleId(plist, left())) ?? { bundleId: null } };
        left();
        ppid = readParentPid(pid, run, left);
      } else {
        const row = table.get(pid);
        if (!row || row.ppid < 1) throw Error('ANCESTRY_UNAVAILABLE');
        ({ ppid } = row);
        facts = { command: row.command };
      }
      rows.push({ pid, ppid, ...facts });
      pid = ppid;
    }
    if (pid !== 1 || !rows.length) throw Error('ANCESTRY_UNAVAILABLE');
    if (!executable) {
      // A vanished ancestor has no mapped row and refuses. PID reuse between
      // snapshot and lsof still needs a PID wrap; no name fallback is allowed.
      const paths = ancestorExecutables(rows, left, run);
      for (const row of rows) {
        const path = paths.get(row.pid);
        if (!validString(path) || !classifyAncestorPath(path, () => 'path-validation')) throw Error('ANCESTRY_UNAVAILABLE');
        delete row.command;
        Object.assign(row, { path, ...classifyAncestorPath(path, plist => readBundleId(plist, left())) ?? { bundleId: null } });
        left();
      }
    }
    left();
    outcome = 'resolved';
    return rows;
  } catch (error) {
    timedOut ||= error?.code === 'ETIMEDOUT';
    throw error;
  } finally {
    const durationMs = Math.max(0, now() - started);
    try { onLookup?.({ durationMs, spawnCount, deadline: timedOut || durationMs >= 3000 ? 'exceeded' : 'met', outcome }); }
    catch { /* Diagnostics grant nothing. */ }
  }
}

// Optional read-only helper method. Older helpers retain the strict two-spawn
// fallback; a present but unusable reply never falls back to process names.
export async function macHostProcessAncestry({ driver, pid = process.pid, ppid = process.ppid,
  run = execFileSync, now = Date.now, onLookup, readBundleId } = {}) {
  const started = now(), left = ancestryBudget(now);
  let spawnCount = 0, outcome = 'refused', timedOut = false;
  const bundleId = readBundleId ?? ((plist, timeout) => {
    spawnCount++;
    return String(run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist],
      { killSignal: 'SIGKILL', encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] })).trim();
  });
  const fallback = () => {
    const rows = macProcessAncestry({ pid, run, now, budgetMs: left(), readBundleId,
      onLookup: report => { spawnCount += report.spawnCount; timedOut ||= report.deadline === 'exceeded'; } });
    left(); outcome = 'resolved'; return rows;
  };
  const request = async (method, params) => {
    const timeoutMs = left(); let timer;
    try {
      // The request's own timer starts after startup. This also bounds hello.
      return await Promise.race([Promise.resolve().then(() => driver.request(method, params, { timeoutMs })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(Error('ANCESTRY_UNAVAILABLE'),
          { code: 'DEADLINE_EXCEEDED' })), timeoutMs); })]);
    } finally { clearTimeout(timer); }
  };
  try {
    // Older injected backends lack helper negotiation. A real client waits for
    // this generation's hello instead of consulting a synchronous snapshot.
    if (typeof driver?.supports !== 'function') return fallback();
    const hello = await request('ping', {});
    left();
    if (!Array.isArray(hello?.methods) || !hello.methods.every(method => typeof method === 'string'))
      throw Error('ANCESTRY_UNAVAILABLE');
    if (!hello.methods.includes('driverProcessChain')) return fallback();
    const reply = await request('driverProcessChain', { pid });
    left();
    const chain = reply?.chain, seen = new Set();
    if (!Array.isArray(chain) || !chain.length || chain.length > 32) throw Error('ANCESTRY_UNAVAILABLE');
    for (const [index, row] of chain.entries()) {
      left();
      if (!row || typeof row !== 'object' || Array.isArray(row) ||
          !Number.isSafeInteger(row.pid) || row.pid <= 1 || seen.has(row.pid) ||
          !Number.isSafeInteger(row.ppid) || row.ppid < 1 || !Number.isSafeInteger(row.uid) || row.uid < 0 ||
          (index === 0 && (row.pid !== pid || row.ppid !== ppid)) ||
          (index > 0 && row.pid !== chain[index - 1].ppid) ||
          (index === chain.length - 1 ? row.ppid !== 1 : row.ppid <= 1) ||
          typeof row.startBefore !== 'string' || !/^[0-9]{1,20}\.[0-9]{1,6}$/.test(row.startBefore) ||
          row.startBefore !== row.startAfter || !validString(row.path) || row.path.length > 16384 ||
          !classifyAncestorPath(row.path, () => 'path-validation')) throw Error('ANCESTRY_UNAVAILABLE');
      seen.add(row.pid);
    }
    const rows = chain.map(row => {
      left();
      const classification = classifyAncestorPath(row.path, plist => bundleId(plist, left()));
      left();
      return { pid: row.pid, ppid: row.ppid, path: row.path, ...classification ?? { bundleId: null } };
    });
    left();
    outcome = 'resolved';
    return rows;
  } catch (error) {
    timedOut ||= ['ETIMEDOUT', 'DEADLINE_EXCEEDED'].includes(error?.code);
    throw error;
  } finally {
    const durationMs = Math.max(0, now() - started);
    try { onLookup?.({ durationMs, spawnCount, deadline: timedOut || durationMs >= 3000 ? 'exceeded' : 'met', outcome }); }
    catch { /* Diagnostics grant nothing. */ }
  }
}

// These fields come only from the authenticated native metadata provider.
function launchIdentity(app) {
  const value = app?.identity;
  const keys = ['bundleId', 'path', 'executablePath', 'codeIdentifier', 'teamIdentifier', 'cdHash'];
  const fileKeys = ['bundleDevice', 'bundleInode', 'executableDevice', 'executableInode'];
  if (value && Object.hasOwn(value, 'signingAuthority')) keys.push('signingAuthority');
  if (value && fileKeys.some(key => Object.hasOwn(value, key))) keys.push(...fileKeys);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(' ') !== keys.sort().join(' ') ||
      keys.some(key => typeof value[key] !== 'string' || value[key].length > 4096 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value[key])) ||
      !value.bundleId || value.bundleId !== (app.bundleId ?? app.id) || !value.codeIdentifier ||
      value.path !== app.path || !value.path.startsWith('/') || !value.path.endsWith('.app') ||
      !value.executablePath.startsWith(value.path + '/Contents/MacOS/') ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.cdHash)) fail('IDENTITY_UNVERIFIED');
  return Object.fromEntries(keys.map(key => [key, value[key]]));
}
const identityKey = identity => JSON.stringify(Object.entries(identity).sort(([a], [b]) => a.localeCompare(b)));
const runningApproval = app => ({ path: app.path, pid: app.pid, processStart: app.processStart,
  ...app.identity ? { identity: launchIdentity(app) } : {} });
const approvalSignature = app => app.running === false && app.pid === null
  ? identityKey(launchIdentity(app)) : JSON.stringify(runningApproval(app));

// Keep the positional injection seam for existing callers. The shipped RT28
// evaluator takes metadata and settings objects, built only from parent facts.
export async function loadMacAppPolicy({ load = () => import('./app-policy.mjs'), executable = systemExecutable } = {}) {
  try {
    const module = await load();
    if (typeof module.evaluateAppPolicy === 'function') return (bundleId, processAncestry, windowTitle,
      { app = {}, operation, allowForbiddenTargets = false, kernel } = {}) => {
      let executablePath, identity;
      try {
        if (app.identity) identity = launchIdentity(app);
        if (app.pid === null && app.running === false) executablePath = identity?.executablePath;
        // GLF2: the helper's proc_pidpath for this pid replaces lsof. An
        // unreadable kernel path stays missing, as a failed lsof did.
        else if (Number.isSafeInteger(app.pid) && app.pid > 1) executablePath = kernel !== undefined
          ? kernel?.pid === app.pid && typeof kernel.executablePath === 'string' ? kernel.executablePath : undefined
          : executable(app.pid, 1000);
      }
      catch { /* Missing identity remains invalid metadata, never a display-name fallback. */ }
      const metadata = { pid: app.pid, processStart: app.processStart, bundleId, processAncestry, windowTitle, operation,
        executableName: typeof executablePath === 'string' ? executablePath.split('/').at(-1) : undefined,
        executablePath, secureInput: app.secureInput, focusedSecureField: app.focusedSecureField, focusedTextInput: app.focusedTextInput,
        windowSubrole: app.windowSubrole, windowIdentifier: app.windowIdentifier };
      let verdict = module.evaluateAppPolicy(metadata, { allowForbiddenTargets });
      if (verdict.allow && identity) {
        // A renamed executable cannot hide a forbidden signed identifier.
        const signed = module.evaluateAppPolicy({ ...metadata, bundleId: identity.codeIdentifier }, { allowForbiddenTargets });
        if (!signed.allow) verdict = signed;
      }
      return { ...verdict, message: verdict.sentence, riskLevel: 'high' };
    };
  } catch { /* A failed or malformed policy load grants nothing. */ }
  return () => ({ allow: false, code: 'APP_POLICY_UNAVAILABLE', message: MAC_SAFETY_NOTICES.policy });
}

function validate(method, params, input = false) {
  const invalid = field => fail('INVALID_PARAMS', 'INVALID_PARAMS',
    { field: MAC_DRIVER_PARAM_FIELDS.includes(field) ? field : 'params' });
  if (!params || typeof params !== 'object' || Array.isArray(params)) invalid('params');
  let allowed;
  if (input) {
    allowed = ['windowId', 'processStart', 'readId', 'args', 'read'];
    if (typeof params.windowId !== 'string' || !/^[1-9][0-9]*$/.test(params.windowId)) invalid('windowId');
    if (params.readId !== undefined && (!Number.isSafeInteger(params.readId) || params.readId < 1)) invalid('readId');
    if (!validString(params.processStart)) invalid('processStart');
    if (!Array.isArray(params.args)) invalid('args');
    if (params.read !== undefined && !['full', 'none'].includes(params.read)) invalid('read');
    let normalized;
    try { normalized = normalizeMacAction(method, params.args); } catch { invalid('args'); }
    if (normalized.method !== method || JSON.stringify(normalized.args) !== JSON.stringify(params.args)) invalid('args');
  } else if (['getState', 'listApps'].includes(method)) allowed = [];
  else if (method === 'getApp') {
    allowed = ['selector', 'launch'];
    const selector = params.selector;
    if (!validString(selector) && !(selector && Object.keys(selector).length === 1 &&
      typeof selector.windowId === 'string' && /^[1-9][0-9]*$/.test(selector.windowId))) invalid('selector');
    if (params.launch !== undefined && typeof params.launch !== 'boolean') invalid('launch');
  } else if (['getAXState', 'getScreenshot', 'getAXStateAndScreenshot'].includes(method)) {
    const capture = method !== 'getAXState';
    allowed = ['windowId', 'processStart', ...method === 'getScreenshot' ? [] : ['depth', 'budgetMs'],
      ...capture ? ['format', 'scale'] : []];
    if (typeof params.windowId !== 'string' || !/^[1-9][0-9]*$/.test(params.windowId)) invalid('windowId');
    if (!validString(params.processStart)) invalid('processStart');
    for (const [key, min, max] of [['depth', 0, 64], ['budgetMs', 1, 30000]])
      if (params[key] !== undefined && (!Number.isInteger(params[key]) || params[key] < min || params[key] > max)) invalid(key);
    if (capture && params.format !== undefined && !['png', 'jpeg'].includes(params.format)) invalid('format');
    if (capture && params.scale !== undefined && !['pixel', 'point'].includes(params.scale)) invalid('scale');
  } else fail('METHOD_NOT_FOUND', formatMacDriverError({ code: 'METHOD_NOT_FOUND', delivery: 'not-sent' }, { action: true }));
  const extra = Object.keys(params).find(key => !allowed.includes(key));
  if (extra !== undefined) invalid(extra);
}

export function createMacSafety({ driver, personInput, lease, approve, launched, policy,
  ancestry = options => macHostProcessAncestry({ driver, ...options }),
  targetParents = (pid, budgetMs) => macProcessParents({ pid, budgetMs }),
  allowForbidden = () => false, permissions, ownHostPid = () => false, access = (own => () => own)(createAppAccess()), refreshApprovals = () => access().refresh(), approvalScope = 'session',
  beforeLeaseEnd, inputRegistrar, ancestryTrace, focusRefusalTrace, identityRefusalTrace, checkStop,
  now = Date.now, timingNow = () => performance.now(), diagnostics = line => process.stderr.write(line + '\n'),
  readReuse = process.env.SLEIGHT_GLIDE_READ_REUSE !== '0', callLease = createCallLease(lease),
  launchReread = process.env.SLEIGHT_LAUNCH_REREAD === '1', pageWaitMs = 2000 } = {}) {
  const inputTickets = new WeakMap();
  // D5: each value a grant admitted, masked anywhere in automatic results for the rest of the session (a page can keep
  // showing it into later turns, Astra review 1 finding 15), with the windows it went to.
  const grantedSensitiveValues = new Set(), grantedSensitiveWindows = new Set();
  // D60 and D63: the granted codes and expiries, which an explicitly requested read doesn't show either.
  const grantedWriteOnlyValues = new Set();
  function issueMacInputTicket(method, params) {
    const ticket = Object.freeze({});
    inputTickets.set(ticket, { method, params: structuredClone(params), epoch });
    return ticket;
  }
  function takeInputTicket(ticket, method, params) {
    const admitted = inputTickets.get(ticket);
    if (!admitted || admitted.epoch !== epoch || admitted.method !== method || !isDeepStrictEqual(admitted.params, params))
      throw macInputTicketError();
    inputTickets.delete(ticket);
  }
  const acquired = new Map();
  // Sign saved frames per window incarnation. Native still owns eviction.
  let writeOrder = 0, replaying = false;
  const frameTag = (frames, { id, mobile }, image) => createHmac('sha256', frames.key)
    .update(JSON.stringify([id, mobile, image.mimeType])).update(image.data).digest('base64');
  const currentFrames = entry => entry?.frames && entry.frames.helper === driver.helperGeneration &&
    entry.frames.epoch === helperEpoch ? entry.frames : undefined;
  function coordinateFrame(windowId, cell) {
    const frames = currentFrames(acquired.get(windowId));
    return frames && (frames.cell === cell ? frames.latest : frames.shown ?? frames.latest);
  }
  const launchedTargets = new Map();
  const openReads = new Map();
  // A read of the previous document still owns a renderer lease. Keep it
  // through ordinary restoration and revoke, without granting an app handle.
  const openLeases = new Map();
  let launchScope = randomBytes(16).toString('hex');
  // gsaf1 (Q10): the stopped app identity the current open_file approval named, while that call runs.
  let openLaunch;
  function reportLaunchRefusal(error, method) {
    if (error.reason === 'app-hidden') return;
    // Capture the allowlisted check before the launch notice replaces the native message.
    if (error.code === 'IDENTITY_CHANGED') {
      const step = identityErrorStep(error);
      if (!step) error.unspecifiedIdentity = true;
      error.identityStep = step ?? 'native-identity';
      try { identityRefusalTrace?.({ method, step: error.identityStep }); } catch { /* tracing is optional */ }
      // A frame mismatch can recover with a read, even on a cold launch.
      if (error.identityStep === 'bounds' || error.identityStep === 'window-bounds') return;
    }
    if (error.launchRelated !== true || !['IDENTITY_CHANGED',
      'IDENTITY_UNVERIFIED', 'KEY_FOCUS_UNAVAILABLE', 'LAUNCH_FAILED', 'DEADLINE_EXCEEDED', 'NO_WINDOWS_AVAILABLE', 'DRIVER_PROTOCOL'].includes(error.code))
      return;
    const activation = error.code === 'KEY_FOCUS_UNAVAILABLE' && error.focusChanged === true;
    error.message = activation ? error.focusRestored === true ? MAC_LAUNCH_REFUSALS.restored : MAC_LAUNCH_REFUSALS.activation : error.code === 'KEY_FOCUS_UNAVAILABLE'
      ? MAC_LAUNCH_REFUSALS.focus : MAC_LAUNCH_REFUSALS[error.code] ?? MAC_LAUNCH_NOTICE;
    if (error.code === 'IDENTITY_CHANGED') error.message += ' step=' + error.identityStep + ';';
    if (!DRIVER_ACTION_METHODS.includes(method)) error.delivery = 'not-sent';
    error.next = 'stop-tell-user';
    error.parentSafety = true;
  }
  const endings = new Set();
  const readReceipts = new WeakMap();
  let outcomeSequence = 0, observationSequence = 0, helperEpoch = 0;
  const windowKey = window => JSON.stringify([window?.windowId, window?.processStart]);
  const rememberRead = (result, sequence, admissionReadId) => {
    if (result && (typeof result.text === 'string' || result.screenshot)) {
      readReceipts.set(result, { epoch, helperEpoch, generation: driver.helperGeneration,
        observation: ++observationSequence, key: windowKey(result.window), sequence,
        complete: result.truncated !== true,
        attachedOutcome: result.requiresRead === true && result.reason !== 'window-changed' && Number.isSafeInteger(result.readId),
        freshAfterInput: admissionReadId === undefined || Number.isSafeInteger(result.readId) &&
          result.readId > admissionReadId && result.reason !== 'window-changed',
        readId: Number.isSafeInteger(result.readId) && result.readId > 0 ? result.readId : undefined });
    }
    return result;
  };
  const currentRead = result => {
    const receipt = readReceipts.get(result), window = result?.window;
    const current = acquired.get(window?.windowId)?.window;
    return !closed && current && typeof result.text === 'string' && receipt?.epoch === epoch && receipt.helperEpoch === helperEpoch &&
      receipt.generation === driver.helperGeneration && receipt.sequence === outcomeSequence &&
      receipt.freshAfterInput && receipt.readId !== undefined && result.truncated === false &&
      !result.incompleteSubtrees?.length && result.reason !== 'window-changed' &&
      result.personTookOver !== true && result.personPaused !== true && result.focusChanged !== true &&
      !result.newWindows?.length && window?.identityVerified === true && receipt.key === windowKey(current) &&
      ['pid', 'bundleId'].every(key => window[key] === current[key]) && isDeepStrictEqual(window.bounds, current.bounds);
  };
  // A re-proved acquisition can seed one more native check, never a fresh action outcome.
  const currentActionRead = result => result?.reused !== true && currentRead(result);
  const keptFor = (binding, snapshot) => acquired.has(binding.windowId) ? snapshot : undefined;
  const inputForWindows = async (windows, perform, { request } = {}) => {
    if (request) {
      if (!localToolChangesInput(request)) throw macInputTicketError();
      const [script, payload] = request.args;
      if (script === 'menubar.js') {
        const label = payload?.op === 'choose' ? payload.path?.at(-1) ?? payload.item
          : payload?.op === 'open' ? payload.item : payload?.op === 'notify-press' ? payload.button : undefined;
        if (typeof label === 'string') refuseClipboardCommand(label);
      }
    }
    ++outcomeSequence;
    const ticket = request && issueMacInputTicket('localTool', request);
    try {
      const result = await perform(ticket);
      return result;
    } finally { inputTickets.delete(ticket); }
  };
  const queue = { queued: 0, serial: Promise.resolve() };
  let runtimePolicy, selectedAppWindow, droppedAppSelection;
  let epoch = 0, closed = false, preparingClose = false, hostChain, unsafeLeaseEnd, hostLookupLogged = false;
  // A card waits only while its epoch lasts: Stop, the turn's end and the session's end withdraw it, and a withdrawn card
  // grants nothing. A call that ends first gets no answer, but its card stays, and said() records what the person then says.
  const pendingApprovals = new Map(); // each with its card's app, or with none for a question inside a call
  const jobs = new Set(); // what runs now, as functions that name its app, or nothing where macOS couldn't tell it
  const queuedApps = new Map();
  const askApproval = (card, { cellEnded, awaitPerson, queued, verified, inspectForEnrollment, said, known } = {}) => {
    if (cellEnded?.aborted) return 'unanswered';
    const withdraw = new AbortController();
    pendingApprovals.set(withdraw, card.app);
    const withdrawn = new Promise(resolve => withdraw.signal.addEventListener('abort', () => resolve('unanswered'), { once: true }));
    const answer = Promise.resolve().then(() => approve?.(card, { signal: withdraw.signal, cellEnded, awaitPerson, queued, verified, inspectForEnrollment, said, known }))
      .finally(() => pendingApprovals.delete(withdraw));
    const call = Promise.withResolvers(), end = () => call.resolve('unanswered');
    cellEnded?.addEventListener('abort', end, { once: true });
    return Promise.race([answer, withdrawn, call.promise]).finally(() => cellEnded?.removeEventListener('abort', end));
  };
  // A payment question belongs to one action of one call. The call's clock stops while the card is open (pause). Stop, the
  // turn's end or the call's end takes the card down, and an answer after that grants nothing.
  const askInCall = async (ask, { signal, awaitPerson }, pause = true) => {
    const withdraw = new AbortController(), ended = AbortSignal.any([withdraw.signal, signal].filter(Boolean));
    if (ended.aborted) return;
    pendingApprovals.set(withdraw);
    const answered = awaitPerson?.({ unsent: true, pause });
    try { return await Promise.race([ask(ended), new Promise(resolve => ended.addEventListener('abort', () => resolve(), { once: true }))]); }
    finally { pendingApprovals.delete(withdraw); answered?.(ended.aborted); }
  };
  // A session's answer is about one process and signer. A launch approval names a disk identity as well as its resulting
  // process, and only that original stopped-app question can authorize the same launch again.
  const scoped = approvalScope === 'session', keepsNo = scoped || NO_BEATS_LATER_YES;
  const declined = app => `${MAC_SAFETY_NOTICES.declined} App: ${app.name ?? app.id}.`;
  const given = (id, about) => { const { no, blocked, ...yes } = access().may(id, { what: 'glide', ...about }); return { no: keepsNo && no && !blocked, blocked, ...scoped ? yes : {} }; };
  const remember = (app, allowed, { programs = [approvalSignature(app)], ...about }) => {
    if (!allowed) return keepsNo && !given(app.id).no ? access().no(app.id) : undefined;
    if (scoped) access().yes(app.id, { what: 'glide', programs, ...about });
  };
  // Input needs the yes to hold. A window that is open may be read on unless the person said no.
  const stillGiven = ({ bundleId, window }, input) => { const { no, yes, blocked } = given(bundleId); if (blocked) fail('APP_BLOCKED', blocked); if (no || input && scoped && !yes) fail('APP_DECLINED', declined({ id: bundleId, name: window.app })); };
  const atWork = theirs => !jobs.size || [...jobs].some(names => !names().length || theirs(...names()));
  // theirs: a removal ends the work in its own apps. One request runs at a time, and one that is for another app goes on.
  const nextEpoch = (theirs = () => true) => {
    const all = atWork(theirs);
    for (const [id, read] of openReads) if (theirs(read.appId)) openReads.delete(id);
    if (theirs(selectedAppWindow?.window.bundleId)) selectedAppWindow = undefined;
    if (theirs(droppedAppSelection?.window.bundleId)) droppedAppSelection = undefined;
    if (all) epoch++;
    for (const [card, app] of pendingApprovals) if (theirs(app) || all && app === undefined) { pendingApprovals.delete(card); card.abort(); }
    for (const [selector, group] of queuedApps) if (theirs(selector)) { queuedApps.delete(selector); group.controller.abort(); }
    if (all) driver.cancelPending?.();
    return all;
  };
  const leased = (method, ...args) => {
    try { return lease[method](...args); }
    catch (error) { fail('LEASE_REFUSED', error.message); }
  };
  const heldByCall = (method, ...args) => {
    try { return callLease[method](...args); }
    catch (error) { fail('LEASE_REFUSED', error.message); }
  };
  // A launch can outlast a lease, so it holds the app the way a call holds its windows.
  const holdLaunch = bundleId => {
    const launch = Symbol('launch'), key = heldByCall('take', launch, () => true, { appId: bundleId }, 'app');
    return () => { callLease.end(launch); callLease.forget([key]); heldByCall('release', [key]); };
  };
  // Invalidation is synchronous. Start the bounded undo even while a read is
  // in flight. New admissions still wait for that read and all lease endings.
  const finishLeases = (entries, release) => {
    if (unsafeLeaseEnd) {
      const refused = Promise.reject(unsafeLeaseEnd);
      queue.serial = Promise.allSettled([queue.serial, refused]).then(() => {});
      return refused;
    }
    if (!beforeLeaseEnd || !entries.length && !endings.size) return release();
    const restoring = Promise.resolve().then(() => entries.length ? beforeLeaseEnd(entries) : undefined);
    const ending = Promise.allSettled([...endings, restoring]).then(async results => {
      // A prior release failure cannot suppress this ending's release. A failed
      // current undo/retirement must retain its lease until safe or expired.
      if (results.at(-1).status === 'rejected') { unsafeLeaseEnd = results.at(-1).reason; throw unsafeLeaseEnd; }
      if (unsafeLeaseEnd) throw unsafeLeaseEnd;
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
      try { await release(); } catch (error) { failures.push(error); }
      if (failures.length) throw failures[0];
    }).finally(() => { endings.delete(ending); });
    endings.add(ending);
    queue.serial = Promise.allSettled([queue.serial, ending]).then(() => {});
    return ending;
  };
  const clearAcquired = () => {
    const entries = [...acquired.values(), ...openLeases.values()];
    acquired.clear(); openLeases.clear(); callLease.forget();
    return entries;
  };
  async function checkTarget(app, facts) {
    // null alone represents an app that is not running. Missing or malformed
    // process identity must never bypass the descendant refusal.
    if (app.pid === null) return;
    const unavailable = () => fail('ANCESTRY_UNAVAILABLE', MAC_SAFETY_NOTICES.ancestry, { targetAncestry: true });
    if (!Number.isSafeInteger(app.pid) || app.pid <= 1) unavailable();
    const left = ancestryBudget(now);
    try {
      let rows;
      if (facts) {
        // The kernel chain already starts at app.pid and ends below launchd.
        if (facts.unavailable || facts.pid !== app.pid) unavailable();
        rows = facts.chain;
      } else {
        const parents = await targetParents(app.pid, left());
        left();
        if (!Array.isArray(parents) || !parents.length || parents.some(pid => !Number.isSafeInteger(pid) || pid < 1)) unavailable();
        rows = [...new Set([app.pid, ...parents])].map(pid => ({ pid }));
      }
      for (const { pid, command, path } of rows) {
        if (pid === process.pid) fail('OWN_HOST_REFUSED', ownLine());
        // An unreadable kernel name refuses, as ps printing nothing did.
        if (facts && !command) unavailable();
        // The kernel executable path also counts, so a spoofed argv[0] cannot
        // hide the consent host, the Glide engine or an authentication agent.
        if (path && isOwnHost(path)) fail('OWN_HOST_REFUSED', ownLine(path));
        const owned = await ownHostPid(pid, left(), command);
        left();
        if (owned) fail('OWN_HOST_REFUSED', ownLine(typeof owned === 'string' ? owned : undefined));
      }
    } catch (error) {
      if (error.code === 'OWN_HOST_REFUSED') throw error;
      unavailable();
    }
  }
  // A dispatch scope keeps one target verdict per process for that dispatch
  // only, with the helper's kernel facts when it sent them, and sums checkMs.
  async function check(app, title, expected, operation, policyWindow, scope) {
    const started = timingNow();
    try { return await checkOnce(app, title, expected, operation, policyWindow, scope); }
    finally { if (scope) scope.checkMs += Math.max(0, timingNow() - started); }
  }
  const policyAncestry = chain => chain.map(row => row.kind !== undefined ?
    row.kind === 'non-app' && !Object.hasOwn(row, 'bundleId') ? { kind: 'non-app' } : null :
    Object.hasOwn(row, 'bundleId') ?
    typeof row.bundleId === 'string' && row.bundleId.trim() ? { bundleId: row.bundleId } : null :
    classifyAncestorPath(row.path));
  async function checkOnce(app, title = '', expected, operation, policyWindow = app, scope) {
    if (!app || !validString(app.bundleId ?? app.id)) fail('IDENTITY_UNVERIFIED');
    const id = app.bundleId ?? app.id;
    if (isOwnHost(id, app.app, app.name, app.path, app.identity?.codeIdentifier))
      fail('OWN_HOST_REFUSED', ownLine(id, app.app, app.name, app.path));
    const key = JSON.stringify([app.pid, app.processStart]);
    const facts = Number.isSafeInteger(app.pid) && app.pid > 1 ? scope?.kernel?.get(key) : undefined;
    if (scope && Number.isSafeInteger(app.pid) && app.pid > 1) {
      if (!scope.targets.has(key)) scope.targets.set(key, checkTarget(app, facts));
      await scope.targets.get(key);
    } else await checkTarget(app);
    let chain;
    // The server's launching host stays its host across worker resets and turns.
    if (!hostChain) {
      const started = now();
      let lookup, outcome = 'resolved';
      hostChain = Promise.resolve().then(() => ancestry({ onLookup: row => { lookup = row; } }))
        .catch(error => { outcome = 'refused'; hostChain = undefined; throw error; }).finally(() => {
        if (!hostLookupLogged) {
          hostLookupLogged = true;
          const durationMs = lookup?.durationMs ?? Math.max(0, now() - started);
          const line = `sleight: Glide first host ancestry lookup ${durationMs} ms; spawns=${lookup?.spawnCount ?? 'unknown'}; deadline=${lookup?.deadline ?? (durationMs >= 3000 ? 'exceeded' : 'met')}; outcome=${lookup?.outcome ?? outcome}`;
          try { diagnostics(line); } catch { /* Diagnostics grant nothing. */ }
          try { ancestryTrace?.(line); } catch { /* Trace failure grants nothing. */ }
        }
      });
    }
    try { chain = await hostChain; } catch { fail('ANCESTRY_UNAVAILABLE', MAC_SAFETY_NOTICES.ancestry); }
    if (!Array.isArray(chain) || !chain.length || chain.some(row => !row || !Number.isSafeInteger(row.pid) || !validString(row.path)))
      fail('ANCESTRY_UNAVAILABLE', MAC_SAFETY_NOTICES.ancestry);
    for (const [index, row] of chain.entries()) {
      if (Object.hasOwn(row, 'bundleId') && (typeof row.bundleId !== 'string' || !row.bundleId.trim()))
        throw Object.assign(Error('APP_POLICY_INVALID_METADATA'), { code: 'APP_POLICY_INVALID_METADATA',
          cause: `processAncestry[${index}]`, parentSafety: true, delivery: 'not-sent', retry: 'safe' });
    }
    let forbidden = terminalName(id) ?? terminalName(app.identity?.codeIdentifier);
    let lifted = await allowForbidden(Boolean(forbidden)) === true;
    const evaluate = () => policy?.(id, policyAncestry(chain), title,
      { app: { ...app, secureInput: policyWindow?.secureInput, focusedSecureField: policyWindow?.focusedSecureField,
        focusedTextInput: policyWindow?.focusedTextInput,
        windowSubrole: policyWindow?.windowSubrole, windowIdentifier: policyWindow?.windowIdentifier },
      operation, allowForbiddenTargets: lifted,
      ...facts ? { kernel: facts.unavailable ? null : { pid: facts.pid, executablePath: facts.executablePath } } : {} });
    let verdict = await evaluate();
    // An exact terminal executable may be the only match. Read the switch
    // only for a terminal and repeat the signed-ID decision on opt-in.
    if (!forbidden && verdict?.category === 'terminals') {
      forbidden = app.app ?? app.name ?? id;
      if (!lifted && await allowForbidden(true) === true) {
        lifted = true;
        verdict = await evaluate();
      }
    }
    if (!verdict || typeof verdict.allow !== 'boolean') fail('APP_POLICY_UNAVAILABLE', MAC_SAFETY_NOTICES.policy);
    if (!verdict.allow && verdict.code === 'APP_POLICY_INVALID_METADATA')
      throw Object.assign(Error(verdict.code), { code: verdict.code, cause: verdict.cause,
        parentSafety: true, delivery: 'not-sent', retry: 'safe' });
    if (!verdict.allow && !(verdict.overridable === true && lifted))
      fail(verdict.code ?? 'APP_POLICY_REFUSED', verdict.message ?? MAC_SAFETY_NOTICES.policy);
    if (forbidden && !lifted) fail('FORBIDDEN_TARGET', MAC_SAFETY_NOTICES.forbidden);
    const blocked = permissions?.app?.({ bundleId: id, name: app.app ?? app.name });
    if (blocked) fail('APP_BLOCKED', blocked);
    if (expected) checkOwner(expected, app);
    const warning = lifted && forbidden ? terminalWarning(forbidden) : undefined;
    return { riskLevel: verdict.riskLevel ?? 'high', warning: [warning, verdict.warning].filter(Boolean).join('\n') || undefined };
  }
  // A request queued before the worker learned of a desktop switch must
  // stop at the serial boundary too. The parent owns one signal per call.
  const changedDesktops = new WeakSet();
  async function dispatch(method, params, context) {
    if (changedDesktops.has(context.signal)) throw Object.assign(Error('ACTION_UNSUPPORTED'),
      { code: 'ACTION_UNSUPPORTED', reason: 'desktop-changed', delivery: 'not-sent', retry: 'safe' });
    const entry = acquired.get(params?.windowId);
    let launchTarget = entry?.window;
    if (method === 'getApp' && typeof params?.selector === 'string')
      launchTarget = [...launchedTargets.values()].find(target => [target.bundleId, target.path].includes(params.selector));
    const job = () => [entry?.bundleId, launchTarget?.bundleId, launchTarget?.app, params?.selector];
    jobs.add(job);
    try { return await dispatchTarget(method, params, context, target => { launchTarget = target; }); }
    catch (error) {
      if (entry?.openedReadId !== undefined && DRIVER_ACTION_METHODS.includes(method) && !context.inspectOnly) {
        // A refusal consumes the handoff too. A proven replacement or AX move
        // invalidates the old read, while a transient CG mismatch does not.
        if (error.code === 'WINDOW_NOT_FOUND' || error.code === 'IDENTITY_CHANGED' &&
            ['window-root', 'document', 'window-bounds', 'pid', 'process-start', 'bundle-id', 'window-id'].includes(identityErrorStep(error)))
          entry.invalidOpeningRead = entry.openedReadId;
        delete entry.openedReadId;
      }
      if (context.signal && error.code === 'ACTION_UNSUPPORTED' && error.reason === 'desktop-changed')
        changedDesktops.add(context.signal);
      const launched = launchTarget && launchedTargets.get(launchTarget.bundleId);
      if (error.focusedNamedElement === true) error.message += '\n' + namedFocusNotice;
      error.launchRelated = !!launched && (launchTarget.pid === null
        ? launchTarget.path === launched.path : launchTarget.pid === launched.pid);
      throw error;
    } finally { jobs.delete(job); }
  }
  async function dispatchTarget(method, params, context, noteTarget) {
    const generation = epoch;
    // The production preview refuses before driver access. Only a capability
    // obtained by the trusted gate host can reach the input admission seam.
    const input = DRIVER_ACTION_METHODS.includes(method);
    const began = input ? timingNow() : undefined;
    if (input && !admitsMacInput(inputRegistrar, method, driver)) {
      const note = macWindowNote(acquired.get(params?.windowId)?.window);
      fail('METHOD_NOT_FOUND', [formatMacDriverError({ code: 'METHOD_NOT_FOUND', delivery: 'not-sent' }, { action: true }),
        note].filter(Boolean).join('\n'));
    }
    validate(method, params, input);
    params = structuredClone(params);
    if (!input) {
      const resolved = context.beforeRequest?.(method, params);
      if (resolved?.nativeTarget !== undefined) Object.assign(params, { readId: resolved.readId, target: resolved.nativeTarget });
    }
    if (!['app', 'page', 'sitesLimited'].every(key => typeof permissions?.[key] === 'function'))
      fail('PERMISSIONS_UNAVAILABLE', MAC_SAFETY_NOTICES.permissions);
    const active = () => {
      refreshApprovals();
      if (closed || preparingClose || generation !== epoch || context.isActive?.() === false) fail('REPL_CELL_ENDED');
    };
    const callRuns = () => !closed && generation === epoch && context.isActive?.() !== false;
    const recoveryBudget = context.readDeadline === undefined ? undefined : { readDeadline: context.readDeadline, checkActive: active };
    active();
    // GLF2: one dispatch's process verdicts and kernel facts. Never shared with
    // another dispatch; a new verify of the same process replaces both.
    const scope = { targets: new Map(), kernel: new Map(), checkMs: 0 };
    const replaceFacts = (target, value) => {
      const facts = macKernelFacts(value, target);
      const key = JSON.stringify([target.pid, target.processStart]);
      if (facts) scope.kernel.set(key, facts); else scope.kernel.delete(key);
      scope.targets.delete(key);
    };
    const verify = async (window, budget = recoveryBudget) => {
      try {
        const verified = await driver.request('verifyWindowIdentity', {
          ...binding(window), ...method === 'getAXState' ? context.navigationProbe?.() : {},
        }, budget); active();
        if (budget?.openRead) checkOpenSignals(verified);
        verifyWindowIdentity({ ...window, identityVerified: true }, verified?.window, 'darwin');
        // Each verify replaces this process's facts and verdict; a reply
        // without facts drops older ones so the next check walks again.
        replaceFacts(verified.window, verified.process);
        return verified;
      } catch (error) {
        // The current AX window may disappear after a Space move. Accept only
        // the helper's fixed advice, even when the preceding read was on-screen.
        const note = Object.values(MAC_WINDOW_NOTICES).find(note => error.message === `${error.code}\n${note}`) ?? macWindowNote(window);
        if (note && ['IDENTITY_UNVERIFIED', 'IDENTITY_CHANGED', 'AX_UNAVAILABLE', 'STALE_ELEMENT', 'WINDOW_NOT_FOUND'].includes(error.code)) {
          if (note === MAC_WINDOW_NOTICES.otherSpace || note === MAC_WINDOW_NOTICES.fullScreenOtherSpace) {
            if (!error.reason) error.reason = 'desktop-unbound';
            error.message = formatMacDriverError(error);
          } else error.message = error.reason === 'app-hidden' ? formatMacDriverError(error) : `${formatMacDriverError(error)}\n${note}`;
          error.parentSafety = true;
        }
        throw error;
      }
    };
    // The person's site limits. A read brings its pages' addresses along. An input, a screenshot and a read that didn't get as
    // far as the page have a look of their own. Without a limit none of it happens.
    // Only a separate look returns a promise. Otherwise keep the last Pause check next to the send.
    const checkSites = (entry, result, { sent, pending = false } = {}) => {
      if (!(permissions.limited ?? permissions.sitesLimited)()) {
        if (!pending && typeof result?.text === 'string') entry.showsPage = undefined;
        return;
      }
      const read = typeof result?.text === 'string', browser = runtimePolicy?.webBrowser?.(entry.bundleId);
      let pages = result?.pages;
      // The picture includes panes beyond the read's cut. Keep the addresses and frames the read did reach.
      const cutPicture = method === 'getAXStateAndScreenshot' && result?.truncated;
      // A window read without limits has never said whether it shows a page.
      if (cutPicture || !pages && (![false, null].includes(browser) || !read && entry.showsPage !== false)) {
        // The helper can't answer while the input it is about to send waits for this check.
        if (!pending) return look();
        pages = [''];
      }
      judgePages(entry, result, pages, browser, sent, pending);
      async function look() {
        const outer = await driver.request('verifyWindowIdentity', { ...binding(entry.window), pages: true }); active();
        pages = pages ? [...pages, ...(outer.pages ?? [''])] : outer.pages;
        if (!read && entry.showsPage === undefined) entry.showsPage = pages !== undefined;
        if ((!read || cutPicture) && entry.showsPage) pages ??= [''];
        judgePages(entry, result, pages, browser, sent, pending);
      }
    };
    const judgePages = (entry, result, pages, browser, sent, pending) => {
      const read = typeof result?.text === 'string', frames = result?.frames ?? [];
      // A read that was cut off can have missed the page, so it doesn't say that there is none.
      if (read && !pending && (pages || !result.truncated)) entry.showsPage = pages !== undefined;
      if (result) { delete result.pages; delete result.frames; }
      const judge = site => permissions.page(site, browser);
      const destination = !result && context.openDestination;
      // Without an address from the helper the text can only veto.
      const refusal = (destination && !ownPage(destination) ? judge(addressSite(destination)) : undefined) ??
        (pages ? pages.filter(address => !ownPage(address)).map(address => judge(addressSite(address))).find(Boolean) ??
          frames.map(address => permissions.frame?.(addressSite(address))).find(Boolean)
        : read ? pageSiteRefusal(result.text, result.window, judge) ?? judge(pageSite(result.text, result.window)) : judge());
      if (refusal) fail('SITE_BLOCKED', refusal, sent);
    };
    if (input && !['beforeAction', 'checkPause'].every(key => typeof runtimePolicy?.[key] === 'function'))
      fail('MAC_SAFETY_UNAVAILABLE');
    if (['getState', 'listApps'].includes(method)) {
      const state = await driver.request('getState', {}); active();
      if (!Array.isArray(state.apps)) fail('DRIVER_PROTOCOL');
      const apps = [], errors = [];
      for (const app of state.apps) {
        try {
          const { process: facts, ...target } = app;
          if (facts !== undefined) replaceFacts(target, facts);
          await check(target, '', undefined, method, target, scope);
          apps.push({ id: app.bundleId ?? app.id, name: app.name, running: app.running, useCount: app.useCount });
        }
        catch (error) {
          if (error.code === 'APP_POLICY_INVALID_METADATA')
            errors.push({ app: app.bundleId ?? app.id, code: error.code, cause: error.cause });
          else if (!error.targetAncestry && ['APP_POLICY_UNAVAILABLE', 'ANCESTRY_UNAVAILABLE'].includes(error.code)) throw error;
          // No unapproved titles, paths, windows or policy-refused apps leave the parent.
        }
        active();
      }
      return method === 'listApps' ? { apps, errors } : { apps, windows: [], errors };
    }
    let touched = false, retrying = false;
    function checkOpenSignals(reply) {
      if (reply?.personTookOver || reply?.personPaused || reply?.focusChanged) {
        if (retrying) fail('PERSON_TOOK_OVER');
        touched = true;
      }
    }
    let entry, coldLaunchRead = false, acquisitionMenuRead, repeatRead;
    if (method === 'getApp') {
      const selection = selectedAppWindow;
      if (context.selectedId !== undefined && (!selection?.inline || selection.window.windowId !== context.selectedId))
        changed('window-id');
      if (terminalSelector(params.selector)) {
        if (await allowForbidden(true) !== true) fail('FORBIDDEN_TARGET', GLIDE_LOCAL_TARGET_NOTICE);
        active();
      }
      const opening = !selection && openReads.get(context.requestId);
      const stillOpening = () => {
        active(); checkStop?.(); opening.current(); runtimePolicy?.checkPause?.(context.cell);
        if (opening.helper !== driver.helperGeneration || opening.incarnation !== helperEpoch) fail('REPL_CELL_ENDED');
        if (!given(opening.appId, { program: opening.signature }).yes)
          fail('APP_DECLINED', MAC_SAFETY_NOTICES.declined);
      };
      // Only the first pass may finish despite a touch. Escape applies to both.
      const readOptions = opening ? { checkActive: stillOpening, openRead: [...opening.watch, 1] } : recoveryBudget;
      const inventory = async params => {
        if (opening) stillOpening();
        const reply = await driver.request('resolveApp', params, opening ? readOptions : undefined);
        if (opening) { stillOpening(); checkOpenSignals(reply); }
        return reply;
      };
      const resolvedApp = await inventory({ selector: params.selector, launch: false, inspectLaunch: params.launch !== false, launchScope });
      active();
      let resolved = resolvedApp;
      // An inline selection is only a constraint. The normal acquisition below
      // verifies and leases it once. Never substitute a new main window.
      if (selection?.inline && (selection.helper !== driver.helperGeneration ||
          selection.window.bundleId !== resolved?.app?.id)) changed('bundle-id');
      if (selection && selection.window.bundleId === resolved?.app?.id) {
        const chosen = resolved.windows?.find(w => w.windowId === selection.window.windowId);
        if (selection.inline) {
          if (!chosen) changed('window-id');
          if (chosen.pid !== selection.window.pid) changed('pid');
          if (chosen.processStart !== selection.window.processStart) changed('process-start');
          if (chosen.bundleId !== selection.window.bundleId) changed('bundle-id');
        }
        if (chosen) resolved = { ...resolved, windows: [chosen] };
        else selectedAppWindow = undefined;
      }
      let app = resolved?.app;
      if (resolved?.process !== undefined) replaceFacts(app, resolved.process);
      noteTarget(app && { ...app, bundleId: app.id ?? app.bundleId });
      let first = resolved.windows?.find?.(w => w?.identityVerified === true && w.windowSubrole === 'AXStandardWindow') ?? resolved.windows?.[0];
      const wording = await check(app, first?.title ?? '', undefined, method, first, scope); active();
      if (!Array.isArray(resolved.windows)) fail('DRIVER_PROTOCOL');
      const older = given(app.id), prior = older.program && JSON.parse(older.program);
      const stopped = app.running === false && app.pid === null;
      if (opening && (opening.appId !== params.selector || opening.appId !== app.id || app.running !== true ||
          prior?.pid !== app.pid || prior.processStart !== app.processStart || prior.path !== app.path)) changed('process-start');
      const approvedIdentity = stopped && params.launch !== false ? launchIdentity(app) : undefined;
      if (!opening && !resolved.windows.length && (!stopped || params.launch === false))
        fail('NO_WINDOWS_AVAILABLE', formatMacDriverError({ code: 'NO_WINDOWS_AVAILABLE', ...app.hidden === true && { reason: 'app-hidden' } }, { method }));
      if (!stopped && resolved.windows.length) {
        const candidate = resolved.windows.find(w => w?.identityVerified === true && w.windowSubrole === 'AXStandardWindow') ?? resolved.windows[0];
        if (candidate.bundleId !== app.id) changed('bundle-id');
        if (candidate.pid !== app.pid) changed('pid');
        if (candidate.processStart !== app.processStart) changed('process-start');
        if (typeof params.selector === 'object' && candidate.windowId !== params.selector.windowId) changed('window-id');
      }
      if (older.no) fail('APP_DECLINED', declined(app));
      // Only the same process can reuse a signed decision. A replacement already
      // differs in the signature below and gets its own inspection at approval.
      if (prior?.identity && !stopped && prior.pid === app.pid &&
          prior.processStart === app.processStart && prior.path === app.path) {
        try {
          const snapshot = await inventory({ selector: app.id, launch: false, inspectLaunch: true, inspectGrant: true }); active();
          if (!snapshot?.app || ['id', 'path', 'pid', 'processStart'].some(key => snapshot.app[key] !== app[key])) changed('process-start');
          app = { ...app, identity: launchIdentity(snapshot.app) };
        } catch (error) {
          active(); access().drop(app.id);
          if (opening) throw error;
        }
      }
      // A session decision for a running app belongs to this process, not an id
      // another process can claim after replacement or relaunch.
      const runningApp = stopped ? undefined : { path: app.path, pid: app.pid, processStart: app.processStart };
      const signature = approvalSignature(app);
      if (opening && opening.signature !== signature) changed('native-identity');
      let answer = given(app.id, { program: signature, warning: wording.warning }).yes;
      if (!answer) {
        // The runtime already inspects a running app for the card. Bind that same
        // verified signer for subsequent local tools without another inspection.
        let verifiedSignature, told = false;
        // The same answer whether it comes in time or after the call: this process and signer, for the session.
        const said = (allowed, more) => { told = true; return remember(app, allowed, { warning: wording.warning, programs: [verifiedSignature ?? signature], ...more }); };
        answer = await askApproval({ app: app.id, name: app.name, ...wording,
          ...approvedIdentity ? { identity: structuredClone(approvedIdentity), path: app.path } : { runningApp } },
          { cellEnded: context.signal, awaitPerson: context.awaitPerson, queued: context.queuedApproval,
            said, known: () => given(app.id, { program: verifiedSignature ?? signature, warning: wording.warning }),
            verified: identity => { verifiedSignature = approvalSignature({ ...app, identity }); } }); active();
        scope.targets.clear(); scope.kernel.clear(); // Drop both the verdict and its facts after the wait.
        // Nobody answered: refuse without a session decision, so the next call asks again.
        if (answer === 'unanswered') fail('APPROVAL_UNANSWERED', unansweredFor(app.name ?? app.id), { approval: app.id });
        if (!told && answer !== 'dismissed') await said(answer === true); // a form that was closed is no answer, so the next call asks
      }
      if (answer !== true) fail('APP_DECLINED', declined(app));
      if (stopped) {
        try {
          // Recheck the user's current policy after the approval wait. Launch uses
          // the approved path, never the original display name or LS lookup.
          await check(app, '', undefined, method, undefined, scope); active();
          const releaseLaunch = holdLaunch(approvedIdentity.bundleId);
          const launchTarget = { bundleId: approvedIdentity.bundleId, path: approvedIdentity.path, pid: null };
          noteTarget(launchTarget); launchedTargets.set(approvedIdentity.bundleId, launchTarget);
          try {
            resolved = await driver.request('resolveApp', { selector: approvedIdentity.path, launch: true,
              approvedIdentity, launchScope }); active();
            app = resolved?.app;
            if (!app || app.running !== true || !Number.isSafeInteger(app.pid) || app.pid <= 1 ||
                !validString(app.processStart) || identityKey(launchIdentity(app)) !== signature)
              fail('IDENTITY_CHANGED');
            const runningTarget = { bundleId: app.id, path: app.path, pid: app.pid };
            noteTarget(runningTarget); launchedTargets.set(app.id, runningTarget);
            if (resolved.process !== undefined) replaceFacts(app, resolved.process);
            first = resolved.windows?.find?.(w => w?.identityVerified === true && w.windowSubrole === 'AXStandardWindow') ?? resolved.windows?.[0];
            const launchedWording = await check(app, first?.title ?? '', undefined, method, first, scope); active();
            // GT1 E9: a cardless launch records the signer from the launched pid. A refusal revokes the decision.
            if (launched && await launched({ app: approvedIdentity.bundleId, pid: app.pid, processStart: app.processStart,
              path: app.path, warning: launchedWording?.warning }) !== true) {
              fail('IDENTITY_UNVERIFIED');
            }
            active();
            remember(app, true, { warning: wording.warning, programs: [approvalSignature(app), signature] });
            coldLaunchRead = launchReread;
          } finally { releaseLaunch(); }
        } catch (error) {
          // GT1: a failed launch cannot retain a session decision.
          access().drop(app?.id ?? approvedIdentity.bundleId);
          throw error;
        }
      }
      const named = window => window?.title === opening.title || window?.title === opening.stem;
      const newWindow = window => opening.before && !opening.before.has(window.windowId);
      const dialog = window => ['AXDialog', 'AXSystemDialog', 'AXSheet'].includes(window.windowSubrole);
      let transient;
      const verifyCandidate = async windows => {
        if (!Array.isArray(windows)) fail('DRIVER_PROTOCOL');
        if (!windows.length) fail('NO_WINDOWS_AVAILABLE', formatMacDriverError({ code: 'NO_WINDOWS_AVAILABLE' }, { method }));
        // CG order may still put the previous document first. A title only
        // chooses which standard window to verify. Only the URL proves the file.
        const standard = w => w?.identityVerified === true && w.windowSubrole === 'AXStandardWindow';
        const candidate = (opening && (windows.find(w => standard(w) && named(w) && newWindow(w)) ||
          windows.find(w => standard(w) && named(w)) ||
          newWindow(windows[0]) && dialog(windows[0]) && windows[0])) ||
          (resolved.windows.find(w => w?.identityVerified === true && w.windowSubrole === 'AXStandardWindow') ?? resolved.windows[0]);
        if (candidate.bundleId !== app.id) changed('bundle-id');
        if (candidate.pid !== app.pid) changed('pid');
        if (candidate.processStart !== app.processStart) changed('process-start');
        if (typeof params.selector === 'object' && candidate.windowId !== params.selector.windowId) changed('window-id');
        // Metadata resolution is not AX corroboration. Verify before leasing or reading.
        if (opening) stillOpening();
        try { return await verify(candidate, readOptions); }
        catch (error) {
          // Like DriverInventory.firstWindow, retry incomplete AX binding,
          // never a rejected owner, policy refusal or changed identity.
          if (opening && !error.unhealthy && !error.personTookOver && !error.policyRefusal &&
              candidate.identityVerified !== true && newWindow(candidate) &&
              ['AX_UNAVAILABLE', 'IDENTITY_UNVERIFIED'].includes(error.code) &&
              !error.windowBinding?.step && (!error.windowBinding || error.windowBinding.axMatch === 'none'))
            transient = error;
          // CG can put an untitled helper ahead of the document on an inactive
          // desktop. Only an unqualified app lookup may skip a proven non-window.
          if (error.code !== 'WINDOW_NOT_FOUND' || selection || typeof params.selector !== 'string' ||
              macWindowCandidate(candidate)) throw error;
          for (const row of windows.slice(1)) {
            if (row.onScreen !== false || row.pid !== app.pid || row.processStart !== app.processStart ||
                row.bundleId !== app.id) continue;
            if (opening) stillOpening(); else active();
            try { return await verify(row, readOptions); }
            catch (next) { if (next.code !== 'WINDOW_NOT_FOUND') throw next; }
          }
          throw error;
        }
      };
      // The closing CG row, the new row before AX and a verified old front
      // document are stages of the same open. They share one deadline.
      let deadline, missing, pending, finish = false, pauseMs = 100;
      for (;;) {
        try {
          if (deadline !== undefined) {
            stillOpening();
            // Limit pass starts only. Shortening a driver's normal timeout
            // would retire a healthy helper and expire unrelated handles.
            if (deadline - performance.now() <= pauseMs) break;
            await delay(pauseMs, undefined, { signal: context.signal });
            stillOpening();
            if (performance.now() >= deadline) break;
            pauseMs = Math.min(300, pauseMs + 100);
            retrying = true;
            readOptions.openRead = opening.watch;
            resolved = await inventory({ selector: app.id, launch: false, launchScope });
            if (resolved?.app?.running !== true || resolved.app.id !== app.id || resolved.app.path !== app.path ||
                resolved.app.pid !== app.pid || resolved.app.processStart !== app.processStart) changed('process-start');
            if (resolved.app.identity && approvalSignature(resolved.app) !== signature) changed('native-identity');
          }
          const verified = await verifyCandidate(resolved.windows);
          if (opening) stillOpening();
          if (selection?.inline) {
            if (selection.helper !== driver.helperGeneration) changed('process-start');
            selectedAppWindow = { ...selection, inline: false, window: structuredClone(verified.window), path: app.path };
          }
          await check(verified.window, verified.window.title, undefined, method, undefined, scope); active();
          const window = structuredClone(verified.window);
          const key = heldByCall('take', context.cell, callRuns, macLeaseTarget(window));
          const previous = acquired.get(window.windowId);
          acquisitionMenuRead = undefined;
          if (previous && ['windowId', 'pid', 'processStart', 'bundleId'].every(field => previous.window[field] === window[field]) &&
              Number.isSafeInteger(previous.readId) && MENU_ITEM_ROW.test(previous.text))
            acquisitionMenuRead = previous.readId;
          // gshown1 (review round 1, Astra 2): the helper generation that verified it; a restarted helper has no first-root record.
          entry = { window, bundleId: app.id, path: app.path, key, helper: driver.helperGeneration };
          const sameAcquisition = other => other && other.helper === entry.helper && other.window.pid === window.pid &&
            other.window.bundleId === window.bundleId && windowKey(other.window) === windowKey(window);
          if (previous && windowKey(previous.window) === windowKey(window))
            Object.assign(entry, { truncatedScrollPage: previous.truncatedScrollPage, pageMissing: previous.pageMissing });
          // Remember the requested name (including a unique suffix) only on its verified acquisition.
          if (sameAcquisition(previous)) {
            entry.selectedTitles = previous.selectedTitles;
            // Hint only. Native checks the live root, controls, digest and person sequence or walks afresh.
            if (!opening && !previous.focusStale && previous.reuseReadId === previous.readId &&
                previous.snapshot?.truncated === false && !previous.snapshot.requiresRead && !previous.snapshot.incompleteSubtrees?.length)
              repeatRead = previous.reuseReadId;
          }
          if (previous?.frames && sameAcquisition(previous)) entry.frames = currentFrames(previous);
          if (typeof selection?.title === 'string' && sameAcquisition(selection))
            (entry.selectedTitles ??= new Set()).add(selection.title);
          if (context.selectedURL !== undefined) {
            // A different tab or document can occupy the same verified window by the first read.
            // Native selection already proved AXDocument against the requested URL.
            const selected = documentPath(selection.url ?? context.selectedURL);
            return readEntry(readOptions, observation => {
              if (!selected || documentPath(windowFromText(observation.text)?.url) !== selected) fail('WINDOW_NOT_FOUND');
              openLeases.delete(key);
              acquired.set(window.windowId, entry); callLease.settle();
              return true;
            });
          }
          if (!opening) {
            openLeases.delete(key);
            acquired.set(window.windowId, entry); callLease.settle();
            return readEntry();
          }
          // Never publish the previous document's map as a new acquisition.
          // Keep its last checked reply only for the usual unconfirmed notice.
          if (previous?.key !== key) openLeases.set(key, entry);
          stillOpening();
          const result = await readEntry(readOptions, observation => {
            stillOpening();
            checkOpenSignals(observation);
            const shown = opening.document(observation.text);
            if (!shown.matches) {
              pending = observation;
              missing = undefined;
              const front = resolved.windows[0]?.windowId === window.windowId;
              if (front && newWindow(window) && dialog(window)) finish = true;
              // A new document can still have a temporary title. Never reset
              // the URL grace period as the title or window number changes.
              else if (!shown.hasURL && (named(window) || newWindow(window)))
                deadline = Math.min(deadline ?? context.deadline ?? Infinity, performance.now() + openURLWaitMs);
              return false;
            }
            openLeases.delete(key);
            acquired.set(window.windowId, entry); callLease.settle();
            return true;
          });
          if (result) return result;
          if (finish || touched) break;
        } catch (error) {
          if (pending && error.code === 'PERSON_TOOK_OVER' && !error.unhealthy) {
            stillOpening();
            return pending;
          }
          // An opening window grows into place, so its frame can differ between two reads. Look again:
          // every pass checks the process, window, URL and lease afresh.
          const growing = error.code === 'IDENTITY_CHANGED' && !error.unhealthy && ['bounds', 'window-bounds'].includes(identityErrorStep(error));
          if (!opening || error !== transient && !growing && !missingWindow(error)) throw error;
          missing = error;
          if (touched) break;
        }
        deadline ??= Math.min(context.deadline ?? Infinity, performance.now() + openWaitMs);
      }
      stillOpening();
      if (missing) throw missing;
      return pending;
    } else {
      entry = acquired.get(params.windowId);
      if (!entry) fail('APP_NOT_ACQUIRED');
      stillGiven(entry);
      if (params.processStart !== entry.window.processStart) changed('process-start');
    }
    if (input) {
      // The acquired app supplies the process and the last native map. An
      // action does not need a second AX walk, a displayed tree or a receipt.
      const stillAllowed = () => {
        active();
        runtimePolicy.checkPause(context.cell);
        stillGiven(entry, true);
      };
      const leaseTarget = macLeaseTarget(entry.window);
      const checkActive = () => {
        stillAllowed();
        if (!context.inspectOnly) heldByCall('use', context.cell, callRuns, entry.key, leaseTarget);
      };
      checkActive();
      // The Glide helper has no hover. Say so here, before any request for it goes out.
      if (method === 'hover' && driver.supports && driver.supports('hover') !== true) throw glideHoverUnavailable();
      if (entry.invalidOpeningRead !== undefined && entry.invalidOpeningRead === entry.readId) fail('READ_FIRST_REQUIRED');
      const rowRead = () => context.helper !== 'pickFromList' && context.rowRead?.(method, params, context.cell);
      for (let mode = rowRead(); mode; mode = mode === 'ordinary' && rowRead() === 'visible' ? 'visible' : undefined) {
        const { cell, requestId, isActive, signal, deadline, awaitPerson } = context;
        const found = await dispatchTarget('getAXState', binding(entry.window),
          { cell, requestId, isActive, signal, deadline, awaitPerson, fullRead: true, ordinaryRows: mode === 'ordinary' }, noteTarget);
        context.observe(found);
        checkActive();
      }
      // app.open's Return goes to the address bar it has just focused, right after the address it typed there. It never asks.
      const opensAddress = method === 'pressKey' && params.args[0] === 'Return' && context.verb === 'open' &&
        context.verbId !== undefined && entry.addressTyped === context.verbId;
      // D214 is about a web browser's page. Slack, VS Code and other apps that ship Chromium keep their old behavior.
      const lacksPage = (missing = entry.pageMissing) => missing && !opensAddress && runtimePolicy.webBrowser?.(entry.bundleId) === true;
      if (entry.pageMissing && !context.inspectOnly && runtimePolicy.webBrowser?.(entry.bundleId) === true) {
        // A step that could press something in a page the last read didn't have looks for the page first, for up to 2 s of the
        // call's own time. Input since that read can have moved the focus, so its focus line doesn't count any more.
        const bound = () => context.boundArgs?.(method, params) ?? resolveMacPolicyTargets(method, params.args, entry.text, entry.snapshot);
        const unseen = () => entry.pageMissing &&
          unseenPagePayment(method, bound(), entry.focusStale ? entry.text.replace(/^The focused UI element is .*$/m, '') : entry.text);
        const named = () => JSON.stringify(bound().map(target => Number.isSafeInteger(target) && elementLines(entry.text).get(target)));
        if (unseen()) {
          const { cell, requestId, isActive, signal, deadline, awaitPerson } = context, rows = named(), end = timingNow() + pageWaitMs;
          await askInCall(async ended => {
            try {
              for (;;) {
                const found = await dispatchTarget('getAXState', { ...binding(entry.window), budgetMs: Math.max(1, Math.ceil(end - timingNow())) },
                  { cell, requestId, isActive, signal, deadline, awaitPerson, fullRead: true }, noteTarget);
                // Everything below resolves and judges the step on this read.
                context.observe?.(found);
                // A page that this look's own time limit cut off can't be judged.
                if (found.receipt?.truncationCounts?.budget > 0) entry.pageMissing = true;
                if (ended.aborted || opensAddress || !unseen() || end - timingNow() <= 250) return;
                await delay(250, undefined, { signal: ended }).catch(() => {});
              }
            } catch (error) { entry.pageMissing = entry.focusStale = true; throw error; } // A look that broke off found nothing.
          }, context, false).catch(error => { error.delivery ??= 'not-sent'; throw error; });
          checkActive();
          // A number must still mean the same row there.
          if (named() !== rows) fail('READ_FIRST_REQUIRED');
        }
      }
      const admitted = { ...params, readId: entry.readId ?? params.readId };
      const admission = context.beforeRequest?.(method, admitted);
      const resolved = admission?.resolved ?? (admission?.nativeTree ? admission : context.focusAction);
      const read = resolved?.nativeTree.snapshot ?? context.keptSnapshot?.(params) ?? entry.snapshot ?? { text: entry.text ?? '', window: entry.window };
      if (resolved) admitted.readId = resolved.readId;
      const args = context.focusAction ? admitted.args : resolved?.nativeArgs ?? resolveMacPolicyTargets(method, admitted.args, read.text, read);
      const numbered = resolved?.targets.length ? PublicRow.number(resolved.targets[0].publicRow) : args[0];
      // Safari's number field ignores a number written as one. A text field gets text, as app.fill sends it.
      if (!resolved && method === 'setValue' && typeof args[1] === 'number' &&
          /^(?:text field|text entry area|search field|combo box)\b/.test(elementLines(read.text).get(args[0]) ?? '')) args[1] = String(args[1]);
      if (method === 'pressKey') {
        if (clipboardChord(args[0])) fail('CLIPBOARD_CHANGED');
        try { parseKeyChord(args[0]); } catch { fail('INVALID_PARAMS'); }
      }
      admitted.args = args;
      // Cadence only. The same per-character checks, input ticket, payment
      // policy and person checkpoints still apply to the entire URL.
      if (method === 'typeText' && context.verb === 'open' && args[0] === context.openObservationUrl &&
          ['com.apple.Safari', 'org.mozilla.firefox'].includes(entry.bundleId))
        admitted.openAddress = true;
      if (context.selectOption !== undefined) {
        admitted.selectOption = context.selectOption;
        admitted.selectSequence = true;
      }
      if (method === 'setValue' && context.verb === 'fill' && /^row(?: |$)/.test(elementLines(read.text).get(args[0]) ?? ''))
        admitted.rowFill = true;
      if (method === 'setValue' && context.fillWrite && (admission?.fillReadback ?? resolved?.fillReadback)?.()) admitted.fillReadback = true;
      const frame = args.some(Array.isArray) && entry.frames && (context.swipe ?? coordinateFrame(entry.window.windowId, context.cell));
      if (frame) admitted.coordinateReadId = frame.id;
      // Native answers "focus-click", with nothing sent, for a page's text field that needs a click first (below).
      if (method === 'setValue' && typeof args[1] === 'string' && context.verb !== 'open' &&
          /^(?:text field|text entry area|search field|combo box)\b/.test(elementLines(read.text).get(args[0]) ?? '') && /^\t*\d+ (?:web area|HTML content)\b/m.test(read.text))
        admitted.focusClick = context.fieldClicked ? 2 : 1;
      refuseMacInputRowClasses(method, args, admitted, read.text, entry.window, read);
      if (entry.window.secureInput === true && sendsFieldText(method, args)) fail('SECURE_INPUT_ACTIVE');
      if (context.verb === 'fillBatch' && method === 'setValue') runtimePolicy.checkBatchPayment?.(args[0], read.text);
      const personBegan = timingNow();
      await personInput?.checkpoint(checkActive);
      // Mark the start of the policy interval before any card or queue wait.
      // Wait for the helper to retain both starting owners. The marker has
      // no action arguments or permit. Held state is fresh at the action.
      let person;
      const mark = () => driver.supports?.(method) === true ? driver.markPersonStart?.() : undefined;
      let personStart = context.inspectOnly ? undefined : await mark();
      const opening = entry.openedReadId !== undefined && entry.openedReadId === entry.readId;
      if (!personStart || opening) {
        const personParams = binding(entry.window);
        // Only personState with the opening read ID verifies the retained AX root and document.
        if (opening) personParams.readId = entry.readId;
        person = await driver.request('personState', personParams);
        if (person?.targetActive === true && personInput?.touch) {
          const pause = await personInput.touch(entry.window, { check: checkActive });
          if (pause.personPaused) return pause;
          person = await driver.request('personState', personParams);
        }
        if (typeof person?.token !== 'string' || !person.token) fail('DRIVER_PROTOCOL');
        if (person.window) checkOwner(entry.window, person.window, true);
        // The acknowledged start and a legacy token are mutually exclusive on the wire.
        if (personStart) person = undefined;
      }
      checkActive();
      const policyStart = timingNow();
      const action = { method, args, text: pageDialogText(read), window: structuredClone(entry.window),
        before: read.text, readId: admitted.readId, helper: context.helper, cell: context.cell,
        personToken: person?.token, complete: read.untruncated ?? read.truncated === false, resolved, pageMissing: lacksPage(),
        // Protection 3 (D157): the policy judges choosing this option as a click on it (closedSelectOptionTree).
        ...(context.menuOption ?? context.selectOption) !== undefined ? { selectOption: context.menuOption ?? context.selectOption } : {} };
      // After a card's yes: a new person mark, since the tap on the card was input too, and the whole window once more. Only
      // the page the policy finds the same replaces the old one.
      const readAgain = async same => {
        if (personStart) personStart = await mark(); else person = await driver.request('personState', binding(entry.window));
        permissions.sitesLimited(); // The card can have stood for minutes, so this looks at the person's limits afresh.
        const read = await driver.request('getAXState', { ...binding(entry.window), ordinaryRows: true });
        checkActive(); checkOwner(entry.window, read.window);
        const look = checkSites(entry, read);
        if (look) { await look; checkActive(); }
        if (read.window.windowId !== entry.window.windowId || read.truncated === true && !(lacksPage() && pageMissing(read)) ||
            read.incompleteSubtrees?.length || !same(pageDialogText(read))) return false;
        const { text, readId } = read;
        Object.assign(entry, { text, readId, snapshot: read, window: structuredClone(read.window) });
        Object.assign(action, { text: pageDialogText(read), readId, before: text }); admitted.readId = readId;
        context.observe?.(read);
        return true;
      };
      const policyContext = { ...action, requestId: context.requestId, isActive: () => { checkActive(); return true; },
        askPerson: (ask, pause) => askInCall(ask, context, pause), readAgain: same => readAgain(same).catch(error => { error.delivery ??= 'not-sent'; throw error; }) };
      if (context.inspectOnly) {
        const proposal = helperInspection(context.helper, method, { ...params, args, readId: admitted.readId });
        if (await runtimePolicy.inspectHelperStep?.(proposal, policyContext) !== true) fail('MAC_SAFETY_UNAVAILABLE');
        return true;
      }
      const verdict = await runtimePolicy.beforeAction(action, policyContext);
      checkActive();
      if (!Array.isArray(verdict?.args) || JSON.stringify(verdict.args) !== JSON.stringify(args)) fail('INVALID_PARAMS');
      // A process may exec a terminal while a card is up. Classify the
      // executable without asking the driver to inspect the window again.
      if (verdict.noApprovalWait !== true) {
        const app = entry.window;
        const current = await policy?.(app.bundleId, policyAncestry(await hostChain), '', { app, operation: 'getAXState' });
        if (current?.category === 'terminals' && await allowForbidden(true) !== true)
          fail('FORBIDDEN_TARGET', MAC_SAFETY_NOTICES.forbidden);
        checkActive();
      }
      if (person) admitted.personToken = person.token;
      if (verdict.checkout) { admitted.checkoutURL = verdict.checkout.url; admitted.read = 'full'; }
      if (Number.isFinite(context.settleLimitMs)) admitted.settleCapMs = Math.max(0, Math.min(5000, Math.floor(context.settleLimitMs)));
      const sequence = ++outcomeSequence;
      const { checkout } = verdict;
      // Protection 3 (D157): the select options the payment policy has judged for this action (the target, at admission).
      const answered = new Set(context.selectOption !== undefined ? [context.selectOption] : []);
      // The benchmark reads complete phase records. Admission uses the retained map (no AX read).
      // Native send/settle/read overlap driverMs and must come from the driver, never from wall time.
      const driverStart = timingNow();
      const recordPhases = (reply, observed) => {
        const timing = reply.timing;
        if (!timing) return;
        const end = timingNow();
        reply.timing = { ...timing, admissionMs: personBegan - began, admissionReadMs: 0,
          personMs: policyStart - personBegan, policyMs: driverStart - policyStart,
          driverMs: observed - driverStart, observeMs: end - observed, totalMs: end - began,
          nativeTimingAvailable: ['sendMs', 'settleMs', 'postReadMs'].every(key => Number.isFinite(timing[key]) && timing[key] >= 0) };
      };
      let result;
      const look = checkSites(entry);
      if (look) { await look; checkActive(); }
      for (;;) try {
        const blocked = permissions.app({ bundleId: entry.bundleId, name: entry.window.app ?? entry.window.name });
        if (blocked) fail('APP_BLOCKED', blocked);
        entry.focusStale = true; // Until the next read, however this input ends.
        result = await driver.request(method, admitted, { ticket: issueMacInputTicket(method, admitted), checkActive, personStart,
          beforeInput: async (observation, _receiver, selectLabels) => {
            checkActive();
            if (selectLabels) {
              // The options the arrows land on, from the current value to the target, before any key. The first one
              // the payment rule gates that the policy hasn't judged goes back to it below, with nothing sent.
              const option = selectLabels.find(label => !answered.has(label) && selectOptionGated(args[0], label, read.text));
              if (option !== undefined) throw Object.assign(Error('PAYMENT_REQUIRED'),
                { code: 'PAYMENT_REQUIRED', selectOption: option, parentSafety: true, delivery: 'not-sent', retry: 'safe' });
              return;
            }
            if (observation?.text) {
              checkSites(entry, observation, { pending: true });
              refuseMacInputRowClasses(method, args, admitted, observation.text, entry.window, observation);
              // Protection 3 (D157): a person's touch can change the page between admission and the resumed send, so the
              // payment policy judges the resumed page too. It asks or refuses there as at admission.
              const resumed = await runtimePolicy.beforeAction({ ...action, text: pageDialogText(observation), readId: observation.readId,
                window: structuredClone(observation.window), complete: observation.truncated === false,
                pageMissing: lacksPage(pageMissing(observation, entry.pageMissing)), sending: { text: action.text, payment: verdict.payment } }, policyContext);
              checkActive();
              if (JSON.stringify(resumed?.args) !== JSON.stringify(args) || JSON.stringify(resumed?.checkout) !== JSON.stringify(checkout))
                fail('TARGET_CHANGED', 'TARGET_CHANGED step=resume-policy');
              // As at admission: a process may exec a terminal while a card is up (protection 8).
              if (resumed?.noApprovalWait !== true) {
                const current = await policy?.(entry.window.bundleId, policyAncestry(await hostChain), '', { app: entry.window, operation: 'getAXState' });
                if (current?.category === 'terminals' && await allowForbidden(true) !== true)
                  fail('FORBIDDEN_TARGET', MAC_SAFETY_NOTICES.forbidden);
                checkActive();
              }
            }
            await personInput?.checkpoint(checkActive);
            checkActive();
          } });
        break;
      } catch (error) {
        const option = error?.selectOption;
        if (error?.code === 'PAYMENT_REQUIRED' && typeof option === 'string' && error.delivery === 'not-sent' && !answered.has(option)) {
          // Protection 3 (D157): an option on the arrow path gets the payment card, or the message's exemption, exactly
          // as the target got at admission. A refusal throws here. Once the policy lets it go, the select is sent again.
          answered.add(option);
          if (!person) {
            personStart = await mark();
            checkActive();
            if (!personStart) fail('DRIVER_RESTARTED');
          }
          await runtimePolicy.beforeAction({ ...action, selectOption: option }, policyContext);
          checkActive();
          continue;
        }
        recordPhases(error, timingNow());
        if (checkout && error.delivery !== 'not-sent') {
          const outcome = runtimePolicy.afterCheckout?.(checkout, context.cell, {});
          if (outcome?.notices?.length) error.message += '\n' + outcome.notices.join('\n');
        }
        throw error;
      }
      // Only input that is known to have gone out whole lets the browser's own confirm follow it.
      if (['sent-verified', 'sent-unverified'].includes(result.delivery) && !(result.charactersDelivered < [...String(args[0])].length)) verdict.sent?.();
      const observedAt = timingNow();
      delete entry.openedReadId;
      stillAllowed();
      if (result.window) checkOwner(entry.window, result.window);
      if (admitted.focusClick && result.delivery === 'not-sent' && result.reason === 'focus-click') {
        // As a person gives a field the focus: one click, then the text.
        const { cell, requestId, isActive, signal, deadline, awaitPerson } = context;
        let clicked;
        try {
          clicked = await dispatchTarget('click', { ...binding(entry.window), readId: entry.readId, args: [args[0]] },
            { cell, requestId, isActive, signal, deadline, awaitPerson, settleLimitMs: 0, focusAction: resolved }, noteTarget);
        } catch (error) {
          // A click its own point refused leaves the write to native's last check. Any other refusal ends the write.
          if (error.delivery !== 'not-sent' || error.parentSafety || error.unhealthy || error.personTookOver ||
              !['ACTION_UNSUPPORTED', 'INVALID_PARAMS', 'TARGET_NOT_VISIBLE', 'AX_UNAVAILABLE'].includes(error.code)) throw error;
        }
        if (clicked?.personPaused === true) return clicked;
        const sent = clicked !== undefined && clicked.delivery !== 'not-sent', note = MAC_FIELD_CLICKED_NOTICE.replace('<n>', numbered);
        const clickOnly = { delivery: 'sent-unverified', retry: 'read-first' };
        try {
          const wrote = await dispatchTarget(method, params, { ...context, fieldClicked: true }, noteTarget);
          if (!sent) return wrote;
          if (wrote.delivery === 'not-sent') Object.assign(wrote, clickOnly, { fieldNote: note, note: wrote.note?.replace('This action was not sent.', note) });
          // What the click opened or changed belongs to this action.
          for (const key of ['newWindows', 'notices']) if (clicked[key]?.length) wrote[key] = [...clicked[key], ...wrote[key] ?? []];
          for (const key of ['focusChanged', 'requiresRead']) if (clicked[key] === true) wrote[key] = true;
          return Object.assign(wrote, { fieldClicked: true });
        } catch (error) {
          const refused = error.delivery === 'not-sent';
          if (sent) Object.assign(error, refused ? clickOnly : { fieldClicked: true }, {
            fieldNote: [refused ? note : `Field ${args[0]} was clicked.`, ...(clicked.newWindows ?? []).map(window =>
            `Window ${JSON.stringify(String(window.title).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 80))} opened.`), ...clicked.notices ?? []].join(' ') });
          throw error;
        }
      }
      // The page would put the text into the field that has the focus.
      if (admitted.focusClick && result.delivery === 'not-sent' && result.reason === 'focus-elsewhere')
        fail('KEY_FOCUS_UNAVAILABLE', MAC_FIELD_FOCUS_NOTICE.replace('<n>', numbered));
      if (result.delivery !== 'not-sent') {
        entry.addressTyped = context.verb === 'open' && (['typeText', 'setValue'].includes(method) || entry.addressTyped === context.verbId) ? context.verbId : undefined;
      }
      const waited = personWaitNotice(result.waitedForPersonMs);
      if (waited) result.notices = [...result.notices ?? [], waited];
      if (typeof result.text === 'string') {
        try {
          const look = checkSites(entry, result, { sent: { delivery: result.delivery, retry: 'read-first' } });
          if (look) await look;
        } catch (error) {
          // The click went out, so a payment it made is held as after any reply that didn't come.
          const outcome = checkout && result.delivery !== 'not-sent' && runtimePolicy.afterCheckout?.(checkout, context.cell, {});
          if (outcome?.notices?.length) error.message += '\n' + outcome.notices.join('\n');
          throw error;
        }
        entry.text = result.text;
        entry.readId = result.readId;
        entry.snapshot = result;
        if (entry.frames && result.rootGeneration != null && result.rootGeneration !== entry.frames.root) delete entry.frames;
        entry.pageMissing = pageMissing(result, entry.pageMissing); entry.focusStale = false;
        context.observe?.(result);
        runtimePolicy.observe?.(result, { action: true });
      } else result.readId ??= entry.readId;
      if (result.window) entry.window = structuredClone(result.window);
      if (checkout && result.delivery !== 'not-sent') {
        const outcome = runtimePolicy.afterCheckout?.(checkout, context.cell, result);
        if (outcome?.notices?.length) result.notices = [...result.notices ?? [], ...outcome.notices];
      }
      for (const name of ['keyboardCommand', 'keyboardCompletion', 'ownMenuTitle']) delete result[name];
      // Only this admitted route opened a row editor. The worker's earlier tree may describe a different row.
      if (admitted.rowFill) result.rowFill = true;
      recordPhases(result, observedAt);
      return rememberRead(result, sequence);
    }
    return readEntry();

    async function readEntry(budget = recoveryBudget, accept) {
      const observed = { window: entry.window };
      // Firefox open already observed the page after Return. Reuse only that
      // exact receipt, after today's ordinary window, lease and policy checks.
      const retained = context.retainedOpenRead?.receipt, receipt = retained && readReceipts.get(retained);
      let retainedObservation = method === 'getAXState' && receipt?.complete && receipt.epoch === epoch &&
          receipt.helperEpoch === helperEpoch && receipt.generation === driver.helperGeneration &&
          receipt.sequence === outcomeSequence && retained.readId === entry.readId &&
          performance.now() - context.retainedOpenRead.at < 500 &&
          observed.window.title === retained.window.title && boundsEqual(observed.window.bounds, retained.window.bounds) &&
          ['windowId', 'pid', 'processStart', 'bundleId', 'app'].every(key => observed.window[key] === retained.window[key]);
      if (retainedObservation && context.retainedOpenRead.cell !== undefined) {
        const witness = await driver.request('personState', binding(observed.window));
        active();
        runtimePolicy.checkPause(context.cell);
        retainedObservation = witness.personTookOver === false && witness.targetActive === false &&
          Number.isSafeInteger(witness.touchEpoch) && witness.touchEpoch === context.retainedOpenRead.touchEpoch &&
          receipt.generation === driver.helperGeneration && receipt.epoch === epoch && receipt.sequence === outcomeSequence &&
          performance.now() - context.retainedOpenRead.at < 500;
      }
      if (retainedObservation && context.retainedOpenRead.verbId === undefined)
        return retained;
      let admitted = method === 'getApp' ? { ...binding(entry.window),
        ...acquisitionMenuRead !== undefined ? { menuReadId: acquisitionMenuRead } : {} } : params;
      if (method === 'getAXState') admitted = { ...admitted, ...context.navigationProbe?.() };
      if (['getApp', 'getAXState'].includes(method) && (context.ordinaryRows || context.verb || context.helper || context.protectedWindow?.(admitted)))
        admitted = { ...admitted, ordinaryRows: true };
      if (method === 'getAXState' && context.verb === 'waitFor' && context.liveWaitMs !== undefined)
        admitted = { ...admitted, liveWaitMs: context.liveWaitMs };
      if (method === 'getAXState' && Number.isSafeInteger(entry.readId) && MENU_ITEM_ROW.test(entry.text ?? ''))
        admitted = { ...admitted, menuReadId: entry.readId };
      // Combined captures retain their native full-walk contract. Their registrar
      // does not accept the standalone reader's internal reuse proof parameter.
      const seedReadReuse = readReuse && ['getApp', 'getAXState'].includes(method);
      const priorObservation = context.reuseActionRead;
      const reuseActionRead = seedReadReuse && method === 'getAXState' && context.postRead &&
        currentActionRead(priorObservation) && readReceipts.get(priorObservation).observation === observationSequence &&
        priorObservation.readId === entry.readId && priorObservation.window.windowId === entry.window.windowId;
      // Acquisition already published a default tree. The same cell's first
      // default read can ask native to re-prove that exact map. Native still
      // checks its live digest, receiver and person epoch, and walks on a miss.
      const acquisition = entry.acquisitionRead;
      delete entry.acquisitionRead;
      const acquisitionAge = acquisition && now() - acquisition.at;
      const reuseAcquisition = seedReadReuse && method === 'getAXState' && !context.postRead && !context.fullRead &&
        context.cell != null && (!context.verb || context.verb === 'open' && context.openObservationUrl !== undefined) &&
        context.helper === undefined &&
        params.depth === undefined && params.budgetMs === undefined && acquisition?.cell === context.cell &&
        acquisitionAge >= 0 && acquisitionAge < 300 && acquisition.epoch === epoch && acquisition.helperEpoch === helperEpoch &&
        acquisition.generation === driver.helperGeneration && acquisition.sequence === outcomeSequence &&
        acquisition.observation === observationSequence && acquisition.readId === entry.readId;
      if (seedReadReuse)
        admitted = { ...admitted, reuseIfUnchanged: reuseActionRead ? priorObservation.readId : reuseAcquisition ? acquisition.readId : repeatRead ?? 0 };
      if (runtimePolicy?.menuReadRequests && ['getApp', 'getAXState', 'getAXStateAndScreenshot'].includes(method))
        admitted = { ...admitted, menuRequests: runtimePolicy.menuReadRequests() };
      // Cell-end observations use the native quiet wait before their full walk.
      // These fields are parent metadata, never options accepted from model code.
      if (method === 'getAXState' && context.postRead ||
          ['getAXState', 'getAXStateAndScreenshot'].includes(method) && context.desktopObservation === true)
        admitted = { ...admitted, desktopObservation: context.desktopObservation === true };
      if (method === 'getAXState' && (context.postRead || context.firefoxOpenLanding) && context.settleLimitMs > 0)
        admitted = { ...admitted, read: 'full', settleCapMs: Math.max(1, Math.min(5000, Math.floor(context.settleLimitMs))),
          ...context.settlePriorEffect === true ? { settlePriorEffect: true } : {} };
      // Match the engine's opt-in reread only on acquisition of an absent app.
      // Model options cannot supply this parent-only flag.
      if (coldLaunchRead) admitted = { ...admitted, launchReread: true };
      // Parent metadata too: a shallow probe between open()'s Return and its full read.
      if (context.arrivalProbe === true && params.depth !== undefined) admitted = { ...admitted, arrivalProbe: true };
      const readSequence = outcomeSequence;
      const postAdmissionReadId = context.postRead ? entry.readId : undefined;
      // The cold acquisition needs the ordinary first read plus the optional
      // 2.5 s wait and 5.5 s reread. All other reads keep the client default.
      // A cell-end read's quiet wait (up to 5 s for a page load) runs inside
      // its request, so the read keeps its own 5 s budget after the wait (gdl1-opus).
      const readHelper = driver.helperGeneration, readHelperEpoch = helperEpoch;
      const beforePicture = method === 'getScreenshot' && checkSites(entry);
      if (beforePicture) await beforePicture;
      const result = retainedObservation ? retained : await driver.request(method === 'getApp' ? 'getAXState' : method, admitted,
        budget ?? (coldLaunchRead ? { timeoutMs: 15000 } : admitted.read === 'full' && admitted.settleCapMs > 0
          ? { timeoutMs: admitted.settleCapMs + 5000 } : undefined));
      const acquiredAt = method === 'getApp' ? now() : undefined;
      if (!retainedObservation && method === 'getAXState' && context.postRead && context.settleLimitMs === 0)
        result.nativeSettle = { reason: 'skipped-budget', capMs: 0, elapsedMs: 0, settled: false };
      active();
      // Reuse certifies an unchanged observation. A contradictory reply cannot
      // replace the current read ID or reach the runtime's display candidates.
      if (result.reused === true && (result.newWindows?.length || result.personTookOver === true ||
          result.personPaused === true || result.focusChanged === true)) fail('DRIVER_PROTOCOL');
      if (coldLaunchRead && result.launchRereadUnavailable === true)
        result.notices = [...result.notices ?? [], MAC_LAUNCH_REREAD_NOTICE];
      await check({ ...result?.window, path: entry.path }, result?.window?.title, observed.window, method, undefined, scope); active();
      if (typeof result.text === 'string') {
        if (!Number.isSafeInteger(result.readId) || result.readId < 1) fail('DRIVER_PROTOCOL');
      }
      const look = checkSites(entry, result);
      if (look) await look;
      if (accept && !accept(result)) return;
      if (!context.postRead) callLease.seen(context.cell, callRuns, entry.key);
      entry.window = structuredClone(result.window);
      const note = macWindowNote(result.window);
      if (note) result.spaceNote = note;
      if (entry.frames && result.rootGeneration != null && result.rootGeneration !== entry.frames.root) delete entry.frames;
      const mobile = (result.capture || result.screenshot) && context.mobileScroll?.observe(result);
      if (result.screenshot && (result.coordinateReadId ?? result.readId)) {
        const frames = entry.frames = currentFrames(entry) ?? { helper: readHelper, epoch: readHelperEpoch,
          root: result.rootGeneration ?? entry.snapshot?.rootGeneration, key: randomBytes(32), order: 0 };
        frames.cell = context.cell;
        frames.latest = { window: entry.window.windowId, id: result.coordinateReadId ?? result.readId, mobile };
        if (context.cell != null) result.frameToken = { ...frames.latest, tag: frameTag(frames, frames.latest, result.screenshot) };
      }
      if (typeof result.text === 'string') {
        entry.text = result.text; entry.readId = result.readId; entry.snapshot = result;
        entry.pageMissing = pageMissing(result, entry.pageMissing); entry.focusStale = false;
        if (seedReadReuse) entry.reuseReadId = result.readId;
        else delete entry.reuseReadId;
        runtimePolicy?.observe?.(result);
      }
      if (method === 'getApp' && droppedAppSelection?.window.bundleId === entry.bundleId) {
        result.notices = [...result.notices ?? [], MAC_SELECTION_DROPPED_NOTICE];
        droppedAppSelection = undefined;
      }
      if (!retainedObservation) rememberRead(result, readSequence, postAdmissionReadId);
      if (seedReadReuse && method === 'getApp' && context.cell != null && readHelper === driver.helperGeneration &&
          readHelperEpoch === helperEpoch && currentRead(result) && (result.reused !== true || result.readId === repeatRead))
        entry.acquisitionRead = { ...readReceipts.get(result), cell: context.cell, at: acquiredAt };
      return result;
    }
  }
  const requests = createDriverSafety({ platform: 'darwin' }, { queue, epoch: () => epoch, fail, dispatch,
    onError(error, method) {
      if (method === 'getApp' && selectedAppWindow) droppedAppSelection = selectedAppWindow;
      if (method === 'getApp') { selectedAppWindow = undefined; callLease.settle(); }
      if (error.policyRefusal !== true && error.parentSafety === true && ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'WINDOW_NOT_FOUND'].includes(error.code)) {
        const note = Object.values(MAC_WINDOW_NOTICES).find(note => typeof error.message === 'string' && error.message.endsWith('\n' + note));
        error.message = [formatMacDriverError(error, { method, action: DRIVER_ACTION_METHODS.includes(method) }), note].filter(Boolean).join('\n');
      }
      // Parent validation refusals bypass the REPL's provider formatter. Keep
      // the same method/field vocabulary and read recovery at this boundary.
      if (error.code === 'INVALID_PARAMS') {
        error.message = formatMacDriverError(error, { method, action: DRIVER_ACTION_METHODS.includes(method) });
        error.parentSafety = true;
      }
      reportLaunchRefusal(error, method);
      if (error.code === 'NO_WINDOWS_AVAILABLE' && Object.values(MAC_WINDOW_REFUSALS).includes(error.message)) {
        error.message = `${formatMacDriverError(error, { method, action: DRIVER_ACTION_METHODS.includes(method) })}\n${error.message}`;
        error.parentSafety = true;
      }
    },
  });
  return {
    // The relay owns this split's request id. A normal getApp never waits,
    // even if it uses the same selector or follows an unsuccessful open.
    beginOpenRead(requestId, appId, current, title, beforeOpen, document) {
      const id = appId.toLowerCase(), signature = given(appId).program;
      if (!signature) return;
      // Unsigned single-use answers cannot supply a process to wait on.
      const prior = JSON.parse(signature);
      if (!prior.identity || !prior.pid) return;
      const before = Array.isArray(beforeOpen) ? new Set(beforeOpen) : undefined;
      const stem = title.lastIndexOf('.') > 0 ? title.slice(0, title.lastIndexOf('.')) : title;
      openReads.set(requestId, { id, appId, current, title, stem, before, document, signature,
        watch: [prior.pid, Date.now()], helper: driver.helperGeneration, incarnation: helperEpoch });
      return () => openReads.delete(requestId);
    },
    // gfast1: the kept read for fill's plan (runtime-select verbQuery 'kept'), under the same rule as a kept input.
    keptRead: (binding, snapshot) => keptFor(binding, snapshot),
    clearSelection() { selectedAppWindow = undefined; callLease.settle(); },
    // gshown1: the windows this session acquired, identity fields only. runtime-select gives them to select_window's
    // native reuse proof when the relay's own getApp window option runs it (DriverTools.swift select).
    acquiredIdentities(title) {
      // Only windows the current helper verified: after a restart its first-root record starts empty, so a window
      // that replaced one before the restart could be recorded as first (review round 1, Astra 2).
      return [...acquired.values()].filter(entry => entry.helper === driver.helperGeneration)
        .map(({ window, selectedTitles }) => ({ windowId: window.windowId, processStart: window.processStart, pid: window.pid,
          ...selectedTitles?.has(title) ? { selectedTitleAppId: window.bundleId } : {} }));
    },
    retainsOpening(identity) {
      const entry = acquired.get(String(identity.windowNumber));
      return entry?.openingIdentity === identity && entry.helper === driver.helperGeneration && entry.openingEpoch === helperEpoch;
    },
    reacquireReadLease(value, { opened = false } = {}) {
      // Only the relay's retained open_file selection may recover a reservation.
      // Keep the acquired identity and entry key. The ensuing read still checks
      // app policy and fresh native identity before any content is requested.
      const windowId = String(value?.identity?.windowNumber ?? '');
      const entry = acquired.get(windowId);
      if (!entry) fail('APP_NOT_ACQUIRED');
      verifyWindowIdentity(entry.window, { ...entry.window, windowId,
        bundleId: value.target?.appId, pid: value.identity.pid, processStart: value.identity.processStart }, 'darwin');
      leased('acquire', macLeaseTarget(entry.window), 'window');
      if (opened) Object.assign(entry, { openedReadId: entry.readId, openingIdentity: value.identity, openingEpoch: helperEpoch });
    },
    async selectWindow(value, current = () => {}, recovery, title, inline = false) {
      selectedAppWindow = undefined;
      droppedAppSelection = undefined;
      const generation = epoch;
      const windowId = String(value?.identity?.windowNumber ?? '');
      if (!/^[1-9][0-9]*$/.test(windowId) || !Number.isSafeInteger(value?.identity?.pid) ||
          !validString(value?.identity?.processStart)) changed('window-id');
      if (inline) {
        current();
        selectedAppWindow = { inline, helper: driver.helperGeneration, recovery, title, url: value.target.url, window: {
          windowId, bundleId: value.target.appId, pid: value.identity.pid,
          processStart: value.identity.processStart } };
        return;
      }
      const resolved = await driver.request('resolveApp', { selector: { windowId }, launch: false }); current();
      if (generation !== epoch || closed) fail('REPL_CELL_ENDED');
      const window = resolved.windows?.[0];
      const expected = { ...window, windowId, bundleId: value.target.appId, pid: value.identity.pid,
        processStart: value.identity.processStart, identityVerified: true };
      verifyWindowIdentity(expected, { ...window, identityVerified: true }, 'darwin');
      const verified = await driver.request('verifyWindowIdentity', binding(expected)).catch(error => {
        if ((window.hidden === true || resolved.app?.hidden === true) && error.code === 'IDENTITY_CHANGED' &&
            identityErrorStep(error) === 'window-inventory')
          error.message += /* notice */ ' The app is hidden. Use macOS open -a with the app name to bring it back, then retry select_window.';
        throw error;
      }); current();
      if (generation !== epoch || closed) fail('REPL_CELL_ENDED');
      verifyWindowIdentity(expected, verified?.window, 'darwin');
      selectedAppWindow = { window: structuredClone(verified.window), path: resolved.app?.path, recovery,
        title, helper: driver.helperGeneration };
      // The relay clears its title-based selection after navigation. The race
      // retains the marker's verified identity for the turn and always rebinds it.
      return structuredClone(verified.window);
    },
    withOpenApproval(selector, perform, current, file) {
      return this.withLocalApproval(selector, perform, current, { opening: true, file });
    },
    // Only the parent can share an app decision. A relay-only question about an
    // unresolved target is single-use and can never create a shared decision.
    async withLocalApproval(selector, perform, current = () => {}, { opening = false, file, expectedId, selectionOnly = false, acquisitionApproval } = {}) {
      const approvalHelper = () => driver.helperGeneration ?? driver.approvalGeneration;
      const generation = epoch, helper = approvalHelper(), incarnation = helperEpoch;
      const helperChanged = () => incarnation !== helperEpoch || helper !== approvalHelper();
      const active = (terminal = false) => {
        checkStop?.();
        current();
        refreshApprovals();
        if (closed || preparingClose || generation !== epoch || !terminal && helperChanged()) fail('REPL_CELL_ENDED');
      };
      let observedId;
      const inspect = async () => {
        const result = await driver.request('resolveApp', { selector, launch: false, inspectLaunch: true, inspectGrant: true });
        active();
        const app = result?.app;
        if (validString(app?.id)) observedId ??= app.id;
        // Only a running process can stand on its own without a signer.
        // File opens still require a signed inspection or a single-use answer.
        if (opening || app?.running !== true || app.identity) launchIdentity(app);
        if (!validString(app.id) || !validString(app.path) || !app.path.startsWith('/') || !app.path.endsWith('.app'))
          fail('IDENTITY_UNVERIFIED');
        if (!(app.running === false && app.pid === null) &&
            !(app.running === true && Number.isSafeInteger(app.pid) && app.pid > 1 && validString(app.processStart))) fail('IDENTITY_UNVERIFIED');
        return structuredClone(app);
      };
      let before, granted = false, warning, completed = false, keepAnswer = false;
      try { before = await inspect(); }
      catch (error) { active(); if (error?.code === 'APP_NOT_FOUND') throw error; } // nothing to ask about
      const id = (observedId ?? expectedId ?? selector).toLowerCase();
      if (expectedId && observedId && observedId !== expectedId) fail('IDENTITY_CHANGED');
      const job = () => observedId || expectedId ? [observedId, expectedId, before?.name] : [];
      jobs.add(job);
      let result;
      try {
        result = await perform(async (ask, options = {}) => {
          active();
          if (given(id).no) { keepAnswer = true; return false; }
          if (!before) {
            granted = await ask({ ...options, once: true, noPreapproved: true, refusesApp: true,
              appWarning: [options.appWarning, "Always allow is unavailable because sleight couldn't verify this app."]
                .filter(Boolean).join('\n') });
            active();
            return granted;
          }
          if (!opening && !before.running) fail('IDENTITY_UNVERIFIED');
          const wording = await check(before, '', undefined, 'getApp');
          active();
          warning = [...new Set([wording.warning, options.appWarning].filter(Boolean))].join('\n') || undefined;
          const same = given(before.id, { program: approvalSignature(before), warning }).yes === true;
          let told = same;
          const said = (allowed, more) => { told = true; return remember(before, allowed, { warning, ...more }); };
          // The benchmark hook can authorize raising its marker without
          // authorizing a content read from a new browser process.
          if (same) granted = true;
          else if (selectionOnly) granted = await ask({ ...options, once: true, noPreapproved: true, appWarning: warning });
          else granted = await askApproval({ app: before.id, name: before.name, ...wording, warning, openFile: file,
              identity: before.identity && launchIdentity(before), grantInspected: true, path: before.path,
              ...before.running ? { runningApp: { path: before.path, pid: before.pid, processStart: before.processStart } } : {} },
            { ...acquisitionApproval, said, known: () => given(before.id, { program: approvalSignature(before), warning }), inspectForEnrollment: before.running ? async () => {
              const fresh = await inspect();
              return fresh.id === before.id && approvalSignature(fresh) === approvalSignature(before) ? fresh : undefined;
            } : undefined });
          active();
          if (granted === 'unanswered') fail('APPROVAL_UNANSWERED', unansweredNotice);
          if (granted !== true) {
            if (!selectionOnly && !told && granted !== 'dismissed') await said(false);
            keepAnswer = true;
            return false;
          }
          // Recheck after a human wait before dispatch. A stopped app may
          // launch only through this call's existing signed launch guard.
          if (before.running && !same) {
            const after = await inspect();
            if (after.id !== before.id || approvalSignature(after) !== approvalSignature(before)) fail('IDENTITY_CHANGED');
          }
          if (before.running) {
            if (!selectionOnly && !told) said(true);
            keepAnswer = true;
          } else if (opening) {
            openLaunch = { id, signature: identityKey(launchIdentity(before)), generation, helper };
          }
          return granted === true;
        }, before?.id);
        // A failed drag is terminal. Keep its delivery facts if the helper died
        // during the move. No success or further work may cross a restart.
        if (!opening && result?.isError === true && result._sleightDragFailure && helper !== driver.helperGeneration) {
          current();
          refreshApprovals();
          if (closed || preparingClose || generation !== epoch) fail('REPL_CELL_ENDED');
          return result;
        }
        active();
        if (!opening) return result;
        // Another session has the app and nothing was sent, before the card or after it.
        if (result?._sleightNothingSent === true) completed = true;
        if (!before && granted === true && !result?.isError && result?._meta?.['sleight/openedApp']) completed = true;
        if (granted === true && before) {
          // Even an unconfirmed open may have changed the process. Keep the
          // answer only after rechecking it. Never transfer a failed launch.
          keepAnswer = false;
          const after = await inspect();
          const opened = !result?.isError && result?._meta?.['sleight/openedApp'] === before.id;
          if (after.id === before.id && identityKey(launchIdentity(after)) === identityKey(launchIdentity(before)) &&
              after.running === true && (before.running === false ? opened :
                after.pid === before.pid && after.processStart === before.processStart)) {
            remember(after, true, { warning });
            keepAnswer = true;
            completed ||= opened;
          }
        }
        return result;
      } catch (error) {
        // Losing the helper during dispatch or the signer recheck cannot
        // undo the open. Keep a terminal failure, never a grant or handle.
        if (!opening || !result || granted !== true || !helperChanged()) throw error;
        keepAnswer = false;
        active(true);
        if (result.isError) return result;
        fail('REPL_CELL_ENDED', openLost, { delivery: 'unknown', retry: 'read-first' });
      } finally {
        jobs.delete(job);
        if (opening && openLaunch?.generation === generation && openLaunch.id === id) openLaunch = undefined;
        if (!completed && opening && generation === epoch) {
          await this.revoke([observedId ?? selector], { keepAnswer });
        }
      }
    },
    openLaunchPending: id => typeof id === 'string' && openLaunch?.id === id.toLowerCase() && openLaunch.generation === epoch &&
      openLaunch.helper === driver.helperGeneration && !closed,
    // gsaf1 (owner question Q10, pending): open_file of an app that isn't running launches it through Glide's own
    // launch path (the one getApp uses: lease, launch scope, approved identity, the launched-process record), and only
    // the stopped identity this open_file call's approval named. Stop binds to the launched process afterwards.
    // `request` is the caller's unscheduled helper request: open_file's own local call holds the schedule here.
    async launchForOpen(selector, { request = (method, params) => driver.request(method, params), current = () => {}, document } = {}) {
      const pending = openLaunch, generation = epoch, helper = driver.helperGeneration;
      const active = () => {
        current();
        if (closed || generation !== epoch || helper !== driver.helperGeneration || openLaunch !== pending) fail('REPL_CELL_ENDED');
      };
      if (!pending || pending.generation !== generation || pending.helper !== helper) fail('IDENTITY_UNVERIFIED');
      const inspected = await request('resolveApp', { selector, launch: false, inspectLaunch: true, launchScope }); active();
      const app = inspected?.app;
      if (!(app?.running === false && app.pid === null) || app.id?.toLowerCase() !== pending.id) fail('IDENTITY_UNVERIFIED');
      const approvedIdentity = launchIdentity(app);
      if (identityKey(approvedIdentity) !== pending.signature) fail('IDENTITY_CHANGED');
      await check(app, '', undefined, 'getApp'); active();
      const releaseLaunch = holdLaunch(approvedIdentity.bundleId);
      let sent = false; // The launch went out with the document. Only the helper's own not-sent takes that back.
      try {
        launchedTargets.set(approvedIdentity.bundleId, { bundleId: approvedIdentity.bundleId, path: approvedIdentity.path, pid: null });
        // gsaf2 (D45, owner 2026-12-08): "open_file may start an app that isn't running through Glide's launch path,
        // in the background (open -g, as the engine does), with Stop bound once the process exists." The launch carries
        // open_file's document, as the engine's open -g -b <app> <file>: launched without one, TextEdit showed its
        // open panel and took the front (gsaf1 runs 3 and 4, KEY_FOCUS_UNAVAILABLE step=launch-focus).
        const resolved = await request('resolveApp', { selector: approvedIdentity.path, launch: true,
          approvedIdentity, launchScope, ...typeof document === 'string' ? { openDocument: document } : {} })
          .catch(error => { sent = error?.delivery !== 'not-sent'; throw error; });
        sent = true; active();
        const started = resolved?.app;
        if (!started || started.running !== true || !Number.isSafeInteger(started.pid) || started.pid <= 1 ||
            !validString(started.processStart) || identityKey(launchIdentity(started)) !== pending.signature) fail('IDENTITY_CHANGED');
        launchedTargets.set(started.id, { bundleId: started.id, path: started.path, pid: started.pid });
        // As getApp does after its launch: the launched process and its first window pass the app policy, including
        // the ancestry and own-host checks that a stopped app (no pid) skipped.
        const first = resolved.windows?.find?.(w => w?.identityVerified === true && w.windowSubrole === 'AXStandardWindow') ?? resolved.windows?.[0];
        const launchedWording = await check(started, first?.title ?? '', undefined, 'getApp', first); active();
        // gfix43: E9's post-launch snapshot (a cardless launch of an unbound preapproved entry) takes the same request.
        if (launched && await launched({ app: approvedIdentity.bundleId, pid: started.pid, processStart: started.processStart,
          path: started.path, warning: launchedWording?.warning }, { request }) !== true) fail('IDENTITY_UNVERIFIED');
        active();
        return { app: { ...structuredClone(started), running: true }, windows: structuredClone(resolved.windows ?? []),
          documentSent: resolved.documentSent === true };
      } catch (error) {
        if (error && typeof error === 'object') {
          error.launchRelated = true; reportLaunchRefusal(error, 'getApp');
          if (sent) Object.assign(error, { delivery: 'unknown', retry: 'read-first', documentSent: true });
        }
        throw error;
      } finally { releaseLaunch(); }
    },
    setPolicy(value) { runtimePolicy = value; },
    cancelPending() { nextEpoch(); },
    // giv1c: the relay's Pause check, for the reads an intent verb takes in a loop.
    checkPause(cell) { runtimePolicy?.checkPause?.(cell); },
    promptHasExactUrl(url) { return runtimePolicy?.promptHasExactUrl?.(url) === true; },
    grantedSensitiveValues() { return new Set(grantedSensitiveValues); },
    grantedSensitiveWindows() { return new Set(grantedSensitiveWindows); },
    grantedWriteOnlyValues() { return new Set(grantedWriteOnlyValues); },
    checkBatchPayment(row, text) { runtimePolicy?.checkBatchPayment?.(row, text); },
    finishCell(cell) {
      callLease.end(cell);
      runtimePolicy?.endCell?.(cell);
    },
    inspectHelperCall(proposal, context = {}) {
      try { validateHelperInspection(proposal); }
      catch { return Promise.reject(Object.assign(Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS', parentSafety: true, delivery: 'not-sent', retry: 'safe' })); }
      return this.request(proposal.method, proposal.params, { ...context, helper: proposal.helper, inspectOnly: true });
    },
    ...requests,
    // Driver requests serialize through approval. Keep a card available while
    // another getApp for this selector is queued. Every caller still resolves
    // the app, checks policy and matches the process and signer independently.
    request(method, params, context = {}) {
      if (method !== 'getApp' || approvalScope !== 'session' || typeof params?.selector !== 'string')
        return requests.request(method, params, context);
      const key = params.selector;
      const group = queuedApps.get(key) ?? { count: 0, controller: new AbortController() };
      queuedApps.set(key, group);
      group.count++;
      return requests.request(method, params, { ...context, queuedApproval: group.controller.signal }).finally(() => {
        if (--group.count === 0) {
          if (queuedApps.get(key) === group) queuedApps.delete(key);
          group.controller.abort();
        }
      });
    },
    inputForWindows,
    takeInputTicket,
    // The driver supplies its retained menu record after verifying the
    // request's process. The helper checks identity and recent person input
    // again before deactivating that menu.
    admitMenuRecovery(params, perform) {
      if (!Number.isSafeInteger(params.pid) || params.pid <= 1 || typeof params.processStart !== 'string' ||
          !params.processStart || typeof params.windowId !== 'string' || !/^[1-9]\d*$/.test(params.windowId))
        throw macInputTicketError();
      const ticket = issueMacInputTicket('recoverMenuBelief', params);
      try { return perform(ticket); } finally { inputTickets.delete(ticket); }
    },
    currentActionRead, coordinateFrame,
    replayFrames(active) {
      replaying = active;
      // Replay uses the latest capture. Fence off even a delayed pre-replay acknowledgment.
      if (active) for (const { frames } of acquired.values())
        if (frames) Object.assign(frames, { order: ++writeOrder, shown: undefined });
    },
    captureWrite(image, token) {
      if (replaying) return;
      const frames = currentFrames(acquired.get(token.window));
      if (!frames || !Number.isSafeInteger(token.id) || frameTag(frames, token, image) !== token.tag) return;
      const order = ++writeOrder;
      return () => { if (order > frames.order) Object.assign(frames, { order, shown: token }); };
    },
    helperRestarted() { helperEpoch++; },
    atWork,
    // For a removed approval. A failed open keeps the person's answer and lets go of the windows only.
    revoke(apps, { keepAnswer = false } = {}) {
      const theirs = appsNamed(apps);
      if (nextEpoch(theirs)) runtimePolicy?.reset?.();
      if (!keepAnswer) for (const app of apps) access().drop(app);
      const entries = [];
      for (const source of [acquired, openLeases]) {
        for (const [id, entry] of source) if (theirs(entry.window.bundleId, entry.bundleId, entry.window.app)) {
          source.delete(id); entries.push(entry);
        }
      }
      callLease.forget(entries.map(entry => entry.key), true);
      if (entries.length) return finishLeases(entries, () => heldByCall('release', entries.map(entry => entry.key)));
    },
    reset() { nextEpoch(); runtimePolicy?.reset?.(); return finishLeases(clearAcquired(), () => callLease.release()); },
    endTurn({ clipboardTurnEnded = true } = {}) {
      if (clipboardTurnEnded) {
        requests.endClipboardTurn(); launchedTargets.clear(); launchScope = randomBytes(16).toString('hex');
      }
      nextEpoch(); runtimePolicy?.reset?.();
      return finishLeases(clearAcquired(), () => callLease.release());
    },
    // Shutdown restores before retiring the helper, but keeps leases until its
    // child has been collected. close() performs the final lease close.
    prepareClose() { if (closed) return; preparingClose = true; nextEpoch(); runtimePolicy?.reset?.(); return finishLeases(clearAcquired(), () => {}); },
    abandon() { closed = true; nextEpoch(); runtimePolicy?.reset?.(); clearAcquired(); },
    close() {
      if (closed) return;
      closed = true; nextEpoch(); runtimePolicy?.reset?.();
      return finishLeases(clearAcquired(), () => lease.close());
    },
  };
}
