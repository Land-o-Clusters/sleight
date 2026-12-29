import { nativeInputRestrictions } from './target-steps.mjs';
import { createActionLedger, createDecisionLedger, LEDGER_VERBS, verbRungRefusal } from './action-ledger.mjs';
import { identityErrorStep } from '../repl/identity-steps.mjs';
import { isDeepStrictEqual } from 'node:util';
import { fork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { win32Environment, darwinEnvironment } from '../platform/paths.mjs';
import { createWindowsDriverClient } from '../windows-driver/client.mjs';
import { createMacDriverReader } from '../mac-driver/reader.mjs';
import { replDocumentation } from './docs.mjs';
import { formatMacDriverError, GLIDE_MANUAL_PURCHASE_NOTICE, MAC_DRIVER_NEXT, MAC_DRIVER_MENU_DETAILS, MAC_INPUT_SOURCE_UNKNOWN_NOTICE,
  MAC_BELIEF_RECOVERY_RELEASED_NOTICE, MAC_MENU_BELIEF_SUPERSEDED_NOTICE, macSelectReason } from '../mac-driver/errors.mjs';
import { focusErrorStep, unprovedValueFocus } from './focus-steps.mjs';
import { DRIVER_ACTION_METHODS } from '../mac-driver/protocol.mjs';
import { macSelectDelivery } from '../mac-driver/select-result.mjs';
import { axTextFix, normalizeRuntimeCell } from '../runtime-api.mjs';
import { apiMisuse, MAC_API_FIXES } from './arguments.mjs';
import { runtimeHelperSource, helperInspection, validateHelperInspection } from './helpers.mjs';
import { PAUSED_NOTE } from '../session-pause.mjs';
import { selectReplNode, nodeSelectionRefusals } from './node.mjs';
import { normalizeActionLabel } from '../action-labels.mjs';

export const WINDOWS_SAFETY_UNAVAILABLE = 'Windows native access requires an active safety policy for approval, forbidden-target and lease checks. No driver request ran.';
export const WINDOWS_REPL_NODE_UNSUPPORTED = 'REPL_NODE_UNSUPPORTED: Windows JavaScript needs Node 25 or later with network permissions.';
export const MAC_SAFETY_UNAVAILABLE = 'Mac native access requires an active safety policy for approval, forbidden-target and lease checks. No driver request ran.';
export const REPL_NODE_UNSUPPORTED = 'REPL_NODE_UNSUPPORTED: Install Node 25 or later with network permissions, from nodejs.org or Homebrew. Check doctor for refusal reasons.';
export const MAC_CHANGED_LINES_NOTICE = "sleight: Use returned rows. Read for missing detail.";
export const MAC_FIRST_GUIDE = `# Driving Mac apps with sleight
The user approves each app once. Input pauses for their touch. Terminals are off by default.
Never read passwords, use the clipboard or answer macOS prompts. Stop for sign-in.
Full guide: await cua.rewriteDocumentation()
${MAC_CHANGED_LINES_NOTICE}`;
export const MAC_TIMEOUT_KEPT_NOTICE = ' The cell ended. App handles remain available.';
export const APPROVAL_WITHDRAWN_NOTICE = ' It was waiting for the user to answer an approval. That approval was withdrawn, so nothing was allowed and the next call asks again.';
const failure = text => ({ isError: true, content: [{ type: 'text', text }] });
export function replWorkerArguments(flags = process.allowedNodeEnvironmentFlags, platform = process.platform) {
  if (!flags.has('--permission') || !flags.has('--allow-net')) throw Error(platform === 'win32' ? WINDOWS_REPL_NODE_UNSUPPORTED : REPL_NODE_UNSUPPORTED);
  return ['--permission', `--allow-fs-read=${fileURLToPath(new URL('./', import.meta.url))}`,
    `--allow-fs-read=${fileURLToPath(new URL('../../vendor/meriyah/dist/meriyah.min.mjs', import.meta.url))}`,
    `--allow-fs-read=${fileURLToPath(new URL('../mac-driver/preserve.mjs', import.meta.url))}`,
    `--allow-fs-read=${fileURLToPath(new URL('../mac-driver/engine-surface.mjs', import.meta.url))}`];
}
export const windowsWorkerArguments = flags => replWorkerArguments(flags, 'win32');
// verbQuery is an intent verb's parent query through C1: no driver call and no input (runtime-select.mjs).
const verbQueries = new Set(['verbQuery']);
// giv1f (Neon 10): whether a refusal is an intent verb's rung is worked out here from what this parent sent, never from
// the worker's tag on the refused call. A rung names a handle this parent issued to that verb (verbId) of this cell in
// answer to its own query, or is a keyboard rung of a verb this parent issued handles to.
const INPUT_VERB_NAMES = new Set(['open', 'fill', 'choose']);
const HANDLE_RUNGS = new Set(['click', 'setValue', 'selectText', 'performSecondaryAction']);
function issuedHandles(result) {
  const named = [result?.handle, result?.row?.handle, ...Array.isArray(result?.rows) ? result.rows.map(row => row?.handle) : []];
  return named.filter(name => typeof name === 'string');
}
function rungOwner(cell, message) {
  if (message.helper !== undefined || !Number.isSafeInteger(message.verbId)) return undefined;
  const target = message.params?.args?.[0];
  if (HANDLE_RUNGS.has(message.method)) {
    const issued = target && typeof target === 'object' && typeof target.handle === 'string' ? cell.verbHandles?.get(target.handle) : undefined;
    return issued?.verbId === message.verbId ? issued.verb : undefined;
  }
  return ['typeText', 'pressKey'].includes(message.method) ? cell.verbIssued?.get(message.verbId) : undefined;
}
const methods = new Set(['getState', 'listApps', 'getApp', 'getAXState', 'getScreenshot', 'getAXStateAndScreenshot', ...verbQueries,
  'click', 'doubleClick', 'rightClick', 'setValue', 'performSecondaryAction', 'scroll', 'selectText', 'drag', 'hover', 'typeText', 'paste', 'pressKey']);
const maxCellBytes = 1024 * 1024;

export function createReplClient({ platform = process.platform,
  driver = platform === 'win32' ? createWindowsDriverClient() : createMacDriverReader(),
  admit = async () => false, dispatch, inspectHelperCall, onReset = () => {}, finalize = result => result,
  environment = platform === 'win32' ? win32Environment : darwinEnvironment, spawn = fork, timeoutMs = 30000,
  supportedPlatform, selectNode = selectReplNode, fullDocumentation = true,
  benchmarkRecovery,
  documentation = ['darwin', 'win32'].includes(platform) ? replDocumentation(platform) : null } = {}) {
  let generation, retiring = Promise.resolve(), pending, next = 0, disposed = false, resetting = false;
  const lateActions = [];
  let handles = new Set(['app']), misuseCount = 0, referenceShown = false;
  const misuse = message => {
    const result = failure(message);
    if (++misuseCount > 3 && !referenceShown) {
      referenceShown = true;
      if (documentation !== null) result.content.push({ type: 'text', text: documentation });
    }
    return result;
  };
  const refuse = (message, context = {}, parseError = false) => finalize(parseError ? failure(message) : misuse(message),
    { results: new Map(), methods: [], errors: [], noInput: true }, { ...context, docs: false });
  async function retire(reason) {
    const previous = retiring;
    const g = generation; generation = undefined;
    if (pending) {
      if (pending.awaiting && !reason.includes(APPROVAL_WITHDRAWN_NOTICE)) reason += APPROVAL_WITHDRAWN_NOTICE;
      pending.dead = true; for (const refuse of pending.held) refuse(); pending.ended?.abort(); clearTimeout(pending.timer); pending.resolve?.(failure(reason)); pending = undefined;
    }
    // A replacement waits for the worker, driver and parent's reset callback.
    // Timeout results can be returned before this cleanup finishes.
    const workerClosed = previous.then(async () => {
      if (g) {
        // Only this client's child is signalled, never a discovered PID.
        const deadline = setTimeout(() => g.child.kill('SIGKILL'), 2000);
        try { g.child.kill(); await g.closed; }
        finally { clearTimeout(deadline); }
      }
    });
    const cleanup = workerClosed.then(async () => {
      await driver.restart();
      await onReset();
    });
    // Keep cleanup ordered without making one failed attempt poison later calls.
    // The caller still receives this cleanup's error once.
    retiring = cleanup.catch(() => {});
    await cleanup;
  }
  async function start(call) {
    await retiring;
    if (disposed) throw Error('REPL_CLOSED');
    if (pending !== call) throw Error('REPL_RESET');
    if (!['darwin', 'win32'].includes(platform) || supportedPlatform && supportedPlatform !== platform) throw Error('PLATFORM');
    if (generation) return generation;
    const node = platform === 'darwin' ? selectNode() : undefined;
    if (platform === 'darwin' && !node) {
      const reasons = nodeSelectionRefusals(selectNode);
      throw Error(REPL_NODE_UNSUPPORTED + (reasons ? ` Refused: ${reasons}.` : ''));
    }
    const child = spawn(fileURLToPath(new URL('./worker.mjs', import.meta.url)), [platform], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...environment() },
      execArgv: replWorkerArguments(platform === 'darwin' ? node?.flags ?? new Set() : undefined, platform), windowsHide: true,
      ...(node?.fallback ? { execPath: node.execPath } : {}),
    });
    const g = generation = { child, docs: false, closed: new Promise(resolve => child.once('close', resolve)) };
    child.stdout.resume(); child.stderr.resume();
    // A person's answer takes as long as it takes, so a cell's clock stops while one is awaited. pause: false keeps it
    // running for the prompts that a timeout withdraws. unsent: the question comes before its action's input, so if the cell
    // ends first, refuse() records that action as not sent. Call the result when the wait is over, with true if it was withdrawn.
    const awaitPerson = (cell, refuse) => ({ pause = true, unsent = false } = {}) => {
      if (cell.dead || pending !== cell) return () => {};
      const asks = pause || !unsent; // an unsent step on the call's own clock is sleight's own read, no open question
      if (asks) cell.awaiting++;
      if (unsent && refuse) cell.held.add(refuse);
      if (pause && !cell.pauses++) { clearTimeout(cell.timer); cell.pausedAt = performance.now(); }
      let over = false;
      return (withdrawn = false) => {
        if (over) return;
        over = true; if (asks) cell.awaiting--; if (!withdrawn) cell.held.delete(refuse);
        if (!pause || --cell.pauses) return;
        cell.deadline += performance.now() - cell.pausedAt;
        if (cell.dead || pending !== cell) return;
        cell.timer = setTimeout(() => { timeout(cell, g).catch(() => {}); }, Math.max(1, cell.deadline - performance.now()));
      };
    };
    child.on('message', async message => {
      if (message?.type === 'driver' && (generation !== g || !pending || pending.dead || pending.id !== message.cell || pending.finishing)) {
        if (DRIVER_ACTION_METHODS.includes(message.method)) {
          const row = { method: message.method, args: structuredClone(message.params?.args ?? []),
            disposition: 'refused REPL_CELL_ENDED', late: true };
          if (pending && !pending.dead) pending.ledger.late(row); else lateActions.push(row);
        }
        if (child.connected) child.send({ type: 'driver-result', id: message.id, error: {
          code: 'REPL_CELL_ENDED', message: 'REPL_CELL_ENDED', delivery: 'not-sent', retry: 'safe' } });
        return;
      }
      if (generation !== g || !pending) return;
      if (message?.type === 'cancelled' && message.id === pending.id && pending.dead) {
        pending.cancelled?.(); return;
      }
      if (message?.type === 'started' && message.id === pending.id && !g.started && !pending.dead) {
        // The first evaluator builds its VM and helper source before this frame.
        // Give its code the requested budget once, after that startup work.
        g.started = true; clearTimeout(pending.timer); const call = pending;
        call.deadline = performance.now() + call.timeoutMs;
        call.timer = setTimeout(() => { timeout(call, g).catch(() => {}); }, call.timeoutMs);
        return;
      }
      if (message?.type === 'result' && message.id === pending.id) {
        const call = pending;
        if (call.finishing) { if (call.dead) call.cancelled?.(); return; }
        call.finishing = true;
        if (call.dead) { call.cancelled?.(); return; }
        // A forged early result cannot outrun driver work or erase its parent observations.
        while (call.work.size) await Promise.allSettled([...call.work]);
        if (generation !== g || pending !== call) return;
        if (call.dead) { call.cancelled?.(); return; }
        clearTimeout(call.timer);
        call.resolve(call.desktopStop ? failure(call.desktopStop) : message.result);
      } else if (message?.type === 'driver' && message.cell === pending.id) {
        const cell = pending;
        if (cell.finishing) return;
        const action = DRIVER_ACTION_METHODS.includes(message.method);
        const helperRead = (['pickFromList', 'fillForm', 'dragTo'].includes(message.helper) ||
          message.helper === undefined && LEDGER_VERBS.has(message.verb)) && message.method === 'getAXState';
        const ledgerRow = platform === 'darwin' && (action || helperRead) ? cell.ledger.arrive(message) : undefined;
        if (cell.work.size >= 8) {
          const error = { code: 'DRIVER_BUSY', delivery: 'not-sent', retry: 'safe',
            message: platform === 'darwin' ? formatMacDriverError({ code: 'DRIVER_BUSY', delivery: 'not-sent', retry: 'safe' },
              { action }) : 'DRIVER_BUSY' };
          if (ledgerRow) {
            cell.ledger.settle(ledgerRow, message.method, { error });
            error.message = `sleight: action ${cell.ledger.rows.indexOf(ledgerRow) + 1} ${message.method}: ` + error.message.replace(/^sleight: /, '');
          }
          if (cell.facts.errors.length < 8) cell.facts.errors.push(error);
          if (child.connected) child.send({ type: 'driver-result', id: message.id, error });
          return;
        }
        let finish;
        const work = new Promise(resolve => { finish = resolve; });
        cell.work.add(work);
        const observe = result => {
          if (cell.dead) return;
          if (result && typeof result === 'object') {
            const key = result.window?.windowId ?? 'inventory';
            if (cell.facts.results.size >= 64 && !cell.facts.results.has(key)) throw Object.assign(
              Error('DRIVER_OBSERVATION_LIMIT'), { code: 'DRIVER_OBSERVATION_LIMIT' });
            const before = cell.facts.results.get(key);
            cell.facts.results.delete(key);
            cell.facts.results.set(key, { ...before, ...structuredClone(result) });
          }
        };
        let reply, boundTargets, fault, recoveryNotice, decision, rung = false, driverCall = false;
        const refuse = () => {
          const error = Object.assign(Error('REPL_CELL_ENDED'), { code: 'REPL_CELL_ENDED', delivery: 'not-sent', retry: 'safe' });
          if (ledgerRow) cell.ledger.settle(ledgerRow, message.method, { error }, boundTargets);
          cell.decisions?.settle(decision, undefined, error, action);
        };
        const fillWrite = platform === 'darwin' && message.method === 'setValue' && rungOwner(cell, message) === 'fill';
        // An intent verb's name rides on its calls for the ledger and for the Stop checks of its reads. It never
        // changes which element a number or handle binds to (C1 takes no worker tag).
        const verbContext = platform === 'darwin' && message.helper === undefined && (LEDGER_VERBS.has(message.verb) || ['find', 'findAll'].includes(message.verb)) &&
          Number.isSafeInteger(message.verbId) && message.verbId > 0
          ? { verb: message.verb, verbId: message.verbId } : {};
        if (verbContext.verb === 'open' && typeof message.verbArgs?.[0] === 'string') {
          // The first shortcut needs the normalized destination even when the landing read can't be reused.
          if (message.method === 'pressKey' && ['super+l', 'super+t'].includes(message.params?.args?.[0]))
            verbContext.openDestination = message.verbArgs[0];
          if (!/checkout/i.test(message.verbArgs[0])) verbContext.openObservationUrl = message.verbArgs[0];
        }
        try {
          if (!Number.isSafeInteger(message.id) || message.id <= 0) throw Error('INVALID_PARAMS');
          if (!methods.has(message.method)) throw Error('METHOD_NOT_FOUND');
          if (cell.desktopStop) throw Object.assign(Error(cell.desktopStop),
            { code: 'ACTION_UNSUPPORTED', parentSafety: true, reason: 'desktop-changed', delivery: 'not-sent' });
          const needsControl = action || (message.method === 'getApp' && message.params?.window !== undefined);
          if (needsControl && cell.facts.textTakeover) throw Object.assign(Error('PERSON_TOOK_OVER'),
            { code: 'PERSON_TOOK_OVER', personTookOver: true, delivery: 'not-sent' });
          if (needsControl && cell.facts.userStopped) throw Object.assign(Error('USER_STOPPED'),
            { code: 'USER_STOPPED', delivery: 'not-sent' });
          if (needsControl && cell.facts.inputUnknown) throw Object.assign(Error(MAC_INPUT_SOURCE_UNKNOWN_NOTICE),
            { code: 'PERSON_TOOK_OVER', personTookOver: false, delivery: 'not-sent', retry: 'read-first' });
          if (verbQueries.has(message.method) && (platform !== 'darwin' || !verbContext.verb || !dispatch)) throw Error('METHOD_NOT_FOUND');
          const isActive = () => generation === g && pending === cell && !cell.dead;
          if (cell.facts.methods.length < 1024) cell.facts.methods.push(message.method);
          let inspected;
          if (platform === 'darwin' && message.helper !== undefined && DRIVER_ACTION_METHODS.includes(message.method)) {
            cell.facts.helperInput = true;
            const id = message.id, method = message.method, helper = message.helper;
            if (!Array.isArray(message.params?.args)) throw Object.assign(Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS', delivery: 'not-sent', retry: 'safe' });
            inspected = helperInspection(helper, method, message.params);
            validateHelperInspection(inspected);
            let allowed;
            try { allowed = await inspectHelperCall?.(inspected, { isActive, signal: cell.ended?.signal, cell: cell.id, messageId: id, observe,
              requestId: cell.requestId, awaitPerson: awaitPerson(cell, refuse) }); }
            catch (error) {
              const resync = error.parentSafety === true && error.delivery === 'not-sent' &&
                Number.isSafeInteger(error.readId) && error.readId > 0 ? { readId: error.readId } : {};
              if (error.paused === true && error.parentSafety === true) throw Object.assign(Error(PAUSED_NOTE),
                { code: 'PAUSED', parentSafety: true, delivery: 'not-sent', retry: 'safe', ...resync });
              if (platform === 'darwin' && error.parentSafety === true && error.code === 'PERSON_TOOK_OVER')
                throw Object.assign(Error(formatMacDriverError(error, { action: true })),
                  { code: error.code, parentSafety: true, delivery: 'not-sent', retry: 'read-first', ...resync });
              if (platform === 'darwin' && error.parentSafety === true && error.code === 'ACTION_UNSUPPORTED' &&
                  error.delivery === 'not-sent' && error.retry === 'safe' && Object.hasOwn(MAC_DRIVER_MENU_DETAILS, error.menuRefusal ?? ''))
                throw Object.assign(Error(formatMacDriverError(error)), { code: error.code, menuRefusal: error.menuRefusal,
                  parentSafety: true, delivery: 'not-sent', retry: 'safe', ...resync });
              const code = /^[A-Z][A-Z_]{1,63}$/.test(error.code) ? error.code : 'MAC_SAFETY_UNAVAILABLE';
              if (code === 'PAYMENT_REQUIRED' && error.parentSafety === true && error.paymentAnswer) throw Object.assign(error, resync);
              const manualPurchase = 'PAYMENT_REQUIRED: ' + GLIDE_MANUAL_PURCHASE_NOTICE;
              if (code === 'PAYMENT_REQUIRED' && error.parentSafety === true && error.delivery === 'not-sent' && error.message === manualPurchase)
                throw Object.assign(Error(manualPurchase), { code, parentSafety: true, delivery: 'not-sent', retry: 'safe', ...resync });
              throw Object.assign(Error(code + (code === 'IDENTITY_CHANGED' && identityErrorStep(error) ? ' step=' + identityErrorStep(error) : '') + ': ' + MAC_DRIVER_NEXT['stop-tell-user']), { code, parentSafety: true, delivery: 'not-sent', retry: 'safe', ...resync });
            }
            if (allowed !== true) throw Object.assign(Error(MAC_SAFETY_UNAVAILABLE), { code: 'MAC_SAFETY_UNAVAILABLE', delivery: 'not-sent', retry: 'safe' });
            if (!isActive()) return;
            if (message.id !== id || message.method !== method || message.helper !== helper || !isDeepStrictEqual(message.params, inspected.params))
              throw Object.assign(Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
          }
          const displayRead = platform === 'darwin' && ['getAXState', 'getAXStateAndScreenshot'].includes(message.method);
          const fullRead = displayRead && message.params?.disableDiffing === true;
          let requestParams = inspected ? structuredClone(inspected.params) : message.params;
          if (requestParams && Object.hasOwn(requestParams, 'selectOption')) {
            const { selectOption, ...plain } = requestParams;
            const label = typeof selectOption === 'string' && selectOption.length <= 256 && normalizeActionLabel(selectOption);
            if (platform !== 'darwin' || typeof dispatch !== 'function' || message.method !== 'click' || rungOwner(cell, message) !== 'choose' ||
                selectOption !== message.verbArgs?.[1] || !label ||
                /[\p{Cc}\p{Cf}]/u.test(selectOption))
              throw Object.assign(Error('SELECT_KEYS_OPTION_UNPROVED'), { code: 'ACTION_UNSUPPORTED',
                reason: 'select-option-policy', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
            requestParams = plain;
            verbContext.menuOption = selectOption;
          }
          if (displayRead && requestParams && Object.hasOwn(requestParams, 'disableDiffing')) {
            const { disableDiffing, ...nativeParams } = requestParams; requestParams = nativeParams;
          }
          if (action && cell.facts.personPaused) reply = { result: structuredClone(cell.facts.personPaused) };
          else if (dispatch) {
            driverCall = true;
            if (platform === 'darwin') decision = cell.decisions.arrive(message.method, requestParams, {
              ...verbContext, action, args: message.verbArgs, helper: message.helper, basis: message.basis,
              postRead: message.postRead === true, emitsText: message.emitsText === true,
            });
            const send = () => dispatch(message.method, requestParams,
              { cell: cell.id, requestId: cell.requestId, cellReads: cell.cellReads, ...verbContext, decision, fillWrite, isActive, signal: cell.ended?.signal, deadline: cell.deadline,
                awaitPerson: awaitPerson(cell, refuse), observe, helper: message.helper, messageId: message.id, fullRead, postRead: message.postRead === true,
                ...message.planRead === true ? { planRead: true } : {},
                emitsText: displayRead && message.emitsText === true,
                waited: message.waited === true,
                cellEndRead: displayRead && message.cellEndRead === true,
                refusalRead: displayRead && message.cellEndRead === true && message.refusalRead === true,
                boundTargets: targets => {
                boundTargets = targets;
                if (ledgerRow && !cell.dead && targets?.length) ledgerRow.bound = [...targets];
              } });
            // Return can replace the page during either landing read. Retry only
            // that read, before a transient fault becomes a terminal ledger entry.
            for (let pause = 40; ; pause = Math.min(240, pause * 2)) {
              try { reply = { result: await send() }; break; }
              catch (error) {
                if (message.method !== 'getAXState' || verbContext.verb !== 'open' || !decision?.openDeadline ||
                    !['AX_UNAVAILABLE', 'IDENTITY_CHANGED'].includes(error.code) || error.unhealthy || error.personTookOver ||
                    error.parentSafety || error.policyRefusal || !isActive()) throw error;
                // A page can be replaced inside the same window. A new owner cannot restore the old binding.
                if (error.code === 'IDENTITY_CHANGED' && !error.unspecifiedIdentity && ![undefined, 'bounds', 'window-bounds',
                    'window-inventory', 'window-root', 'document', 'title', 'url'].includes(identityErrorStep(error))) throw error;
                const end = Math.min(cell.deadline, decision.openDeadline);
                if (performance.now() + pause >= end) throw error;
                await delay(pause, undefined, { signal: cell.ended?.signal });
                if (!isActive() || performance.now() >= end) throw error;
              }
            }
            if (decision?.op === 'open' && message.method === 'pressKey' && requestParams.args[0] === 'Return' &&
                reply.result?.delivery !== 'not-sent' && Number.isInteger(message.verbArgs?.[3]))
              decision.openDeadline = performance.now() + message.verbArgs[3];
          }
          else {
            if (await admit(message.method, requestParams) !== true) throw Object.assign(
              Error(platform === 'win32' ? WINDOWS_SAFETY_UNAVAILABLE : MAC_SAFETY_UNAVAILABLE),
              { code: platform === 'win32' ? 'WINDOWS_SAFETY_UNAVAILABLE' : 'MAC_SAFETY_UNAVAILABLE', delivery: 'not-sent', retry: 'safe' });
            if (!isActive()) return;
            driverCall = true;
            reply = { result: await driver.request(message.method, requestParams) };
          }
          if (message.method === 'verbQuery' && (INPUT_VERB_NAMES.has(verbContext.verb) || verbContext.verb === 'fillBatch') && !cell.dead) {
            if (verbContext.verb === 'choose' && reply.result?.row?.highRisk === true)
              cell.ledger.concealChoice(verbContext.verbId);
            const names = issuedHandles(reply.result);
            if (names.length && (cell.verbIssued ??= new Map()).size < 1024) {
              cell.verbIssued.set(verbContext.verbId, verbContext.verb);
              cell.verbHandles ??= new Map();
              for (const name of names) if (cell.verbHandles.size < 8192)
                cell.verbHandles.set(name, { verb: verbContext.verb, verbId: verbContext.verbId });
            }
          }
          if (message.helper === 'pickFromList') {
            if (message.method === 'getAXState') cell.facts.pickerReads = (cell.facts.pickerReads ?? 0) + 1;
            if (message.method === 'pressKey' && reply.result?.delivery !== 'not-sent') cell.facts.pickerKeys = (cell.facts.pickerKeys ?? 0) + 1;
          }
          if (DRIVER_ACTION_METHODS.includes(message.method) && (reply.result?.delivery !== 'not-sent' || reply.result?.charactersDelivered > 0)) cell.facts.inputPossible = true;
          // Recording a received reply is parent bookkeeping, outside the driver fault boundary.
          driverCall = false;
          if (platform === 'darwin' && action && reply.result?.personPaused === true)
            cell.facts.personPaused = structuredClone(reply.result);
          if (reply.result) observe(reply.result);
          if (action && reply.result && (cell.facts.actionReplies?.length ?? 0) < 1024)
            (cell.facts.actionReplies ??= []).push(structuredClone(reply.result));
        } catch (error) {
          // The relay keeps paste a clipboard refusal. Claude's own app.paste reads it as a verb to swap, not a stop.
          if (error.noPastePath === true && message.helper === undefined) error = Object.assign(apiMisuse('paste'), { parentSafety: true });
          fault = error;
          // Stop and terminal takeover errors survive even if the worker catches the error.
          // A normal pause resolves on the personState path before any input is sent.
          if (platform === 'darwin' && driverCall && error.code === 'ACTION_UNSUPPORTED' && error.reason === 'desktop-changed')
            cell.desktopStop ??= formatMacDriverError(error, { action, method: message.method });
          if (platform === 'darwin' && driverCall && error.code === 'USER_STOPPED') cell.facts.userStopped = true;
          if (platform === 'darwin' && driverCall && error.code === 'PERSON_TOOK_OVER' && error.personTookOver === false)
            cell.facts.inputUnknown = true;
          if (platform === 'darwin' && driverCall && action &&
              (error[nativeInputRestrictions]?.person === true ||
               error.personTookOver === true && ['PERSON_TOOK_OVER', 'USER_STOPPED'].includes(error.code)))
            cell.facts.textTakeover = true;
          if (driverCall && DRIVER_ACTION_METHODS.includes(message.method) && (error.delivery !== 'not-sent' || error.charactersDelivered > 0)) cell.facts.inputPossible = true;
          if (driverCall && message.method === 'click' && error.code === 'ACTION_UNCONFIRMED' && error.delivery !== 'not-sent')
            cell.facts.unconfirmedPress = true;
          reply = { error: { code: error.code ?? 'DRIVER_FAILED',
          message: platform === 'darwin' && driverCall && error.parentSafety !== true
            ? formatMacDriverError(error, { method: message.method, action: DRIVER_ACTION_METHODS.includes(message.method) }) : error.message,
          ...typeof error.approval === 'string' ? { approval: error.approval } : {},
          ...error.boundOutcomeRead === true ? { boundOutcomeRead: true } : {},
          ...error.refusalRead === true ? { refusalRead: true } : {},
          ...error.boundFirefoxClick ? { boundFirefoxClick: true } : {},
          ...['not-sent', 'sent-unverified', 'sent-verified', 'unknown'].includes(error.delivery) ? { delivery: error.delivery } : {},
          ...['safe', 'read-first'].includes(error.retry) ? { retry: error.retry } : {},
          ...verbContext.selectOption !== undefined && macSelectReason(error.reason) ? { selectReason: error.reason } : {},
          ...verbContext.selectOption !== undefined && error.requiresRead === true ? { requiresRead: true } : {},
          // gffx2: Safari's focus proof failed on an AX read before admission. fill reads it as a no-input focus refusal.
          ...['fill', 'fillBatch'].includes(verbContext.verb) && message.method === 'setValue' && unprovedValueFocus(error)
            ? { valueStep: 'set-value-send' } : {},
          ...verbContext.selectOption !== undefined ? macSelectDelivery(error) : {},
          ...platform === 'darwin' && message.method === 'getAXState' && message.postRead === true ? { postRead: true } : {},
          ...Number.isSafeInteger(error.readId) && error.readId > 0 ? { readId: error.readId } : {},
          ...typeof message.params?.windowId === 'string' ? { windowId: message.params.windowId, processStart: message.params.processStart } : {},
          ...typeof error.unhealthy === 'boolean' ? { unhealthy: error.unhealthy } : {},
          ...typeof error.personTookOver === 'boolean' ? { personTookOver: error.personTookOver } : {},
          ...platform === 'darwin' && driverCall && error.parentSafety !== true &&
              message.method === 'pressKey' && error.code === 'KEY_FOCUS_UNAVAILABLE' &&
              error.menuBeliefUnconfirmed === true && focusErrorStep(error) === 'belief-read-budget' ? { tabCleanupRead: true } : {},
          ...typeof error.partialTextRead === 'string' ? { partialTextRead: error.partialTextRead } : {},
          ...error.parentSafety === true && typeof error.rebind === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(error.rebind) ? { rebind: error.rebind } : {},
          ...error.parentSafety === true && error.cellRuleRead === true ? { cellRuleRead: true } : {},
          ...Number.isSafeInteger(error.charactersDelivered) ? { charactersDelivered: error.charactersDelivered } : {},
          // An intent verb ends on a parent refusal instead of trying its next rung.
          ...platform === 'darwin' && typeof message.verb === 'string' && error.parentSafety === true ? { parentSafety: true } : {},
        } };
          if (typeof error.fieldNote === 'string') reply.error.message += '\n' + error.fieldNote;
          if (benchmarkRecovery && driverCall && error.code === 'DEADLINE_EXCEEDED' && error.unhealthy === true) {
            reply.error.message = reply.error.message.replace(/ next=restart-helper:[^\n]*/, '');
            recoveryNotice = benchmarkRecovery(true);
          }
          if (['pickFromList', 'fillForm', 'dragTo'].includes(message.helper)) {
            // Preserve the picker's stop shape even when its terminal parent
            // refusal prevents the reused body's final read and summary.
            reply.error.message = `${message.helper} stopped (${reply.error.code}): ${reply.error.message}` +
              (message.helper === 'pickFromList' ? ` [${cell.facts.pickerReads ?? 0} reads, ${cell.facts.pickerKeys ?? 0} keys]` : '');
          }
          if (ledgerRow && /delivery=|retry=/.test(reply.error.message))
            reply.error.message = `sleight: action ${cell.ledger.rows.indexOf(ledgerRow) + 1} ${message.method}: ` + reply.error.message.replace(/^sleight: /, '');
          // A verb's rung refusal sent nothing; the verb moves on and reports its own checked outcome. The verb is the
          // one this parent issued the target to (rungOwner), never the worker's tag.
          const owner = rungOwner(cell, message);
          const batchFocus = message.method === 'setValue' && (error.code === 'KEY_FOCUS_UNAVAILABLE' && focusErrorStep(error) === 'semantic-focus' ||
            unprovedValueFocus(error));
          rung = platform === 'darwin' && (owner !== 'fillBatch' || batchFocus) &&
            verbRungRefusal({ verb: owner }, { ...reply.error, parentSafety: error.parentSafety });
          if (rung)
            cell.facts.verbRungRefusals = (cell.facts.verbRungRefusals ?? 0) + 1;
          else if (cell.facts.errors.length < 8) cell.facts.errors.push(reply.error);
          else cell.facts.droppedErrors = (cell.facts.droppedErrors ?? 0) + 1;
        } finally {
          if (decision) cell.decisions.settle(decision, reply?.result, fault, action, rung);
          if (ledgerRow && !cell.dead) {
            cell.ledger.settle(ledgerRow, message.method, reply, boundTargets, fault, rung);
          }
          if (recoveryNotice) reply.error.message += '\n' + recoveryNotice;
          cell.work.delete(work); finish();
        }
        if (platform === 'darwin' && message.method === 'getAXState' && reply.result?.notices?.some(note =>
          note === MAC_BELIEF_RECOVERY_RELEASED_NOTICE || note === MAC_MENU_BELIEF_SUPERSEDED_NOTICE))
          reply.result = { ...reply.result, tabRecoveryUnconfirmed: true };
        if (platform === 'darwin' && message.method === 'setValue' && reply.result && Number.isSafeInteger(boundTargets?.[0]))
          reply.result = { ...reply.result, writeRow: boundTargets[0] };
        if (generation === g && pending === cell && child.connected) child.send({ type: 'driver-result', id: message.id, ...reply });
      }
    });
    const lost = () => { if (generation === g) retire('REPL_EXIT: JavaScript session ended. Acquire the app again.').catch(() => {}); };
    child.once('error', lost); child.once('close', lost);
    return g;
  }
  async function timeout(call, g) {
    if (pending !== call || call.dead) return;
    call.dead = true; for (const refuse of call.held) refuse();
    const reason = 'REPL_TIMEOUT: JavaScript timed out.' + (call.awaiting ? APPROVAL_WITHDRAWN_NOTICE : '');
    // Withdraws an approval card this cell is waiting on, so its driver work settles.
    call.ended?.abort();
    const resetReason = reason + (benchmarkRecovery ? ' ' + benchmarkRecovery(true) : ' The session was reset; acquire the app again.');
    if (platform !== 'darwin' || typeof driver.ping !== 'function') {
      await retire(resetReason); return;
    }
    let deadline, interrupt;
    try {
      // Cooperative cancellation ends an async cell without discarding its VM.
      // The VM watchdog interrupts synchronous code; an unresponsive worker retires.
      await Promise.race([
        new Promise((resolve, reject) => {
          call.cancelled = () => { clearTimeout(interrupt); resolve(); };
          g.child.send({ type: 'cancel', id: call.id }, error => { if (error) reject(error); });
          // The REPL's VM watchdog catches SIGINT during synchronous code.
          // Async cells acknowledge cancel first and never need this signal.
          interrupt = setTimeout(() => { if (generation === g && pending === call) g.child.kill('SIGINT'); }, 100);
        }).then(async () => { await Promise.allSettled([...call.work]); await driver.ping(); }),
        new Promise((_, reject) => { deadline = setTimeout(() => reject(Error('REPL_CANCEL_TIMEOUT')), 500); }),
      ]);
      if (pending === call && generation === g)
        call.resolve(failure(reason + (benchmarkRecovery ? ' ' + benchmarkRecovery(false) : MAC_TIMEOUT_KEPT_NOTICE)));
    } catch {
      if (pending === call && generation === g)
        await retire(resetReason);
    } finally { clearTimeout(deadline); clearTimeout(interrupt); delete call.cancelled; }
  }
  function cellRefusal(code, timeout) {
    if (typeof code !== 'string' || Buffer.byteLength(code) > maxCellBytes ||
        !Number.isInteger(timeout) || timeout < 1 || timeout > 120000) return failure('INVALID_PARAMS');
    if (pending || resetting) return failure('REPL_BUSY');
  }
  return {
    preflight(code) {
      return normalizeRuntimeCell(code, handles, { beforeRelay: true });
    },
    async rejectPreflight(code, context) {
      const rejected = cellRefusal(code, timeoutMs);
      if (rejected) return rejected;
      const normalized = normalizeRuntimeCell(code, handles, { beforeRelay: true });
      if (!normalized.fix) throw Error('EXPECTED_API_MISUSE');
      return refuse(normalized.fix, context, normalized.parseError);
    },
    async execute({ code, timeout_ms = timeoutMs } = {}, context = {}) {
      const rejected = cellRefusal(code, timeout_ms);
      if (rejected) return rejected;
      let normalized;
      if (platform === 'darwin') {
        try { normalized = normalizeRuntimeCell(code, handles); }
        catch { return failure('Runtime preflight failed'); }
        if (normalized.fix) return refuse(normalized.fix, context, normalized.parseError);
        code = normalized.code;
      }
      // Reserve the slot before asynchronous startup so concurrent calls cannot share it.
      const call = pending = { id: ++next, awaiting: 0, pauses: 0, held: new Set(), cellReads: context.cellReads !== false, timeoutMs: timeout_ms, ledger: createActionLedger(lateActions.splice(0)), work: new Set(), ended: new AbortController(), facts: { results: new Map(), methods: [], errors: [] } };
        call.requestId = context.id;
        call.decisions = createDecisionLedger();
      try {
        const g = await start(call);
        const docs = !g.docs;
        // The sandboxed worker cannot read the installed skill. Supply it once per worker for explicit requests.
        const guide = docs && platform === 'darwin' ? (await import('../skill-rules.mjs'))
          .skillRules(undefined, { ...process.env, SLEIGHT_RUNTIME: 'own' }, platform) : undefined;
        if (pending !== call) return failure('REPL_RESET');
        g.docs = true;
        const result = await new Promise(resolve => {
          call.resolve = resolve;
          call.deadline = performance.now() + timeout_ms;
          call.timer = setTimeout(() => { timeout(call, g).catch(() => {}); }, timeout_ms);
          g.child.send({ type: 'evaluate', id: call.id, code,
            ...docs ? { documentation, guide } : {},
            ...(docs && platform === 'darwin' ? { helperSource: runtimeHelperSource() } : {}) }, error => {
            if (error && pending === call) retire('REPL_IO').catch(() => {});
          });
        });
        if (normalized) handles = normalized.handles;
        if (result && typeof result === 'object') {
          // Only the facade's read writer tags an emission. Keep it out of the public content.
          for (const item of result.content ?? []) if (item?.readWindowId !== undefined) {
            (call.facts.readOrigins ??= new Map()).set(item, item.readWindowId);
            delete item.readWindowId;
          }
          const effects = result.verbEffects;
          if (Array.isArray(effects)) for (const entry of effects.slice(0, 1024)) {
            if (!Array.isArray(entry) || !entry.every(Number.isSafeInteger)) continue;
            const row = call.decisions.rows.find(row => row.verbId === entry[0]);
            const item = result.content?.[entry[1]];
            if (row && item?.type === 'text' && item.text.startsWith(row.op + ' -> ')) row.effect = item.text;
          }
          call.ledger.recordOutcomes(result.content, effects, result.helperStops);
          // A verb can fail between sends, e.g. the menu opened but its option
          // was missing. A worker stop can report that gap, never prove a send.
          if (Array.isArray(result.helperStops)) for (const stop of result.helperStops.slice(0, 1024)) {
            if (!Number.isSafeInteger(stop?.verbId)) continue;
            const row = call.decisions.rows.find(row => row.verbId === stop.verbId && row.op === stop.verb);
            if (row) row.interrupted = true;
          }
          delete result.verbEffects;
          delete result.helperStops;
        }
        if (!result.isError && call.facts.helperInput && call.facts.errors.length) {
          result.isError = true;
          result.content = [...result.content ?? [], ...call.facts.errors.map(error => ({ type: 'text', text: error.message }))];
        }
        if (platform === 'darwin') {
          const jsError = result.content?.find(item => item.type === 'text' && /^(?:TypeError|ReferenceError|SyntaxError):/.test(item.text));
          if (jsError) {
            const fix = result.isError && axTextFix(code, jsError.text, call.facts.methods);
            jsError.text += '\nFix: ' + (fix || MAC_API_FIXES.javascript);
          }
          if (call.facts.errors.length) result.isError = true;
          const misleading = result.content?.some(item => item.type === 'text' && /^sleight:.*(?:refused|Operation not sent|delivery=)/m.test(item.text));
          const ledger = call.ledger.format(result.isError || misleading);
          call.facts.ledger = ledger;
          // Without a batch plan the final read proves only the read. Keep the
          // verb's progress line on early exit, including an interrupted batch
          // whose line was written directly instead of recorded as an effect.
          for (const row of call.decisions.rows) {
            if (row.op === 'fillBatch' && !row.rows.length && row.snapshot && !row.cancelled &&
                !row.effect?.startsWith('fillBatch -> verified ')) {
              row.op = 'getAXState';
              row.effect = undefined;
            }
          }
          call.facts.decisions = call.decisions.rows;
          call.facts.dead = call.dead === true;
          if (ledger) {
            // The parent ledger alone states delivery, including earlier input.
            result.content = (result.content ?? []).map(item => item.type === 'text'
              ? { ...item, text: item.text.replace(/ ?Operation not sent\./g, '') } : item);
            result.content = [{ type: 'text', text: ledger }, ...result.content];
          }
        }
        const includeDocs = docs && (platform !== 'darwin' || fullDocumentation) && !referenceShown;
        if (includeDocs && platform === 'darwin') referenceShown = true;
        const displayed = includeDocs ? { ...result, content: [...call.facts.ledger ? result.content.slice(0, 1) : [],
          ...documentation === null ? [] : [{ type: 'text', text: documentation }],
          ...guide ? [{ type: 'text', text: MAC_FIRST_GUIDE }] : [],
          ...result.content?.slice(call.facts.ledger ? 1 : 0) ?? []] } : result;
        const projected = await finalize(displayed, call.facts, { ...context, docs, cell: call.id });
        if (pending === call) pending = undefined;
        return projected;
      } catch (error) { if (pending === call) pending = undefined; return failure(error.message); }
    },
    async reset() {
      resetting = true;
      handles = new Set(['app']);
      try { await retire('REPL_RESET'); return { content: [{ type: 'text', text: platform === 'win32' ? 'Windows JavaScript session reset.' : 'Mac JavaScript session reset.' }] }; }
      finally { resetting = false; }
    },
    async close() {
      disposed = true;
      try { await retire('REPL_CLOSED'); }
      finally { await driver.close(); }
    },
  };
}

// The old factory keeps its Windows-only gate even on a Mac host.
export const createWindowsReplClient = options => createReplClient({ ...options, supportedPlatform: 'win32' });
export const createMacReplClient = options => createReplClient({ ...options, supportedPlatform: 'darwin' });
