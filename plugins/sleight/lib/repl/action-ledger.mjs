import { targetErrorStep } from './target-steps.mjs';
import { macWindowBinding } from '../mac-driver/errors.mjs';
import { SCROLL_EFFECTS } from '../mac-driver/pointer-result.mjs';
import { helperDelivery, helperStopLine, helperUncertain, showsVerbEffect } from './cell-contract.mjs';
// gturns1: the line says what the token means. After 60 bare `next=use-read` lines in 108 recorded Glide runs (gint34,
// gabl1 A to C), the model's next call only read the window in 19, though the read was already in the reply.
export const GLIDE_READ_AGAIN = 'next=read-again: Call app.getAXState() before using these numbers.';
export const GLIDE_USE_RECOVERY_READ = 'next=use-read: the read below is current, so no new read is needed.';
export const GLIDE_USE_RECOVERY_READ_EFFECTS = 'next=use-read: effects may have occurred, and the read below shows them, so no new read is needed.';
// slp1: after a one-row "sent, unverified" line the model wrote a sleep (7) or a native waitFor (1) in 8 of 9 calls over
// four paired rounds (int2pair to int5pair), 10.0 s in all; the engine arm, which prints no such line, wrote none in 169
// calls. Reads after input already wait for the app (native settle) and print "page loading" when it hasn't settled.
export const GLIDE_READS_WAIT = "Reads after it wait for the app; don't sleep.";
const SORTED_LIST_ADVICE = 'Try app.pickFromList.';
// Only parent arrival and reply records populate this ledger. Worker output is
// ordinary display text and cannot vouch for input delivery.
export const GLIDE_ACCOUNTING_NOTICES = Object.freeze([
  'sleight: action ledger',
  'requests arrived; no later action request reached sleight.',
  'next=retry-safe: retry only the refused rows.',
  'Effects may have occurred.',
  'stopped CODE [N reads, M keys]', 'N of M characters', 'late:', 'refused (cell ended)', 'sent-verified', 'sent-unverified', 'sent-partial', 'N more rows', 'N characters omitted', 'unknown', 'refused', 'sent, verified', 'sent, unverified', 'menu-inspection',
  SORTED_LIST_ADVICE, GLIDE_USE_RECOVERY_READ, GLIDE_USE_RECOVERY_READ_EFFECTS, GLIDE_READS_WAIT,
  GLIDE_READ_AGAIN,
]);
const MAX_PRINTED_ROWS = 20, MAX_ARGUMENT_BYTES = 80;
function printedArguments(args) {
  const full = args.map(arg => JSON.stringify(arg)).join(',');
  if (Buffer.byteLength(full) <= MAX_ARGUMENT_BYTES) return full;
  let prefix = '', bytes = 0, kept = 0;
  for (const char of full) {
    bytes += Buffer.byteLength(char);
    if (bytes > MAX_ARGUMENT_BYTES) break;
    prefix += char; kept++;
  }
  return prefix + ` [${[...full].length - kept} characters omitted]`;
}
function displayedArguments({ method, args }) {
  if (method === 'typeText' || method === 'paste') return '';
  // A fillForm row keeps its first inner call's args, which can be the entered text, numbers included: print only a
  // leading element number.
  if (method === 'fillForm') return printedArguments(args.slice(0, 1).filter(arg => Number.isSafeInteger(arg)));
  return printedArguments(method === 'setValue' ? args.slice(0, 1) : args);
}
const helperNames = new Set(['pickFromList', 'fillForm', 'dragTo']);
const helperKey = (name, id) => JSON.stringify([name, id]);
const verbKey = id => JSON.stringify(['verb', id]);
const isInput = method => method !== 'getAXState' && method !== 'getApp';
// Intent verbs share one row each, like helpers. A rung refusal that sent nothing is counted, not a stop: the verb
// moves to its next rung and prints its own checked outcome.
export const LEDGER_VERBS = new Set(['open', 'fill', 'choose', 'waitFor', 'fillBatch']);
const VERB_RUNG_CODES = new Set(['KEY_FOCUS_UNAVAILABLE', 'STALE_READ', 'STALE_ELEMENT', 'ACTION_UNSUPPORTED',
  'TARGET_CHANGED', 'VALUE_NOT_SETTABLE', 'AMBIGUOUS_ELEMENT', 'AX_UNAVAILABLE']);
export const verbRungRefusal = (message, error) => LEDGER_VERBS.has(message?.verb) && message.helper === undefined &&
  VERB_RUNG_CODES.has(error?.code) && error.delivery === 'not-sent' && !(error.charactersDelivered > 0) &&
  error.personTookOver !== true && error.parentSafety !== true;
const verbArguments = (verb, args) => !Array.isArray(args) ? [] : verb === 'open' ? args.slice(0, 1).filter(arg => typeof arg === 'string') :
  verb === 'choose' ? args.slice(0, 2) : verb === 'fill' ? args.slice(0, 1) : [];
const safeCode = code => /^[A-Z][A-Z_]{1,63}$/.test(code) ? code : 'DRIVER_FAILED';

// Only dispatch can attach a snapshot or end proof. Worker effects and the
// last value are prose, never receipts.
export function createDecisionLedger() {
  const rows = [], verbs = new Map(), last = new Map();
  function arrive(method, params, context) {
    const verb = LEDGER_VERBS.has(context.verb) && context.verb;
    const binding = JSON.stringify([params?.windowId, params?.processStart]);
    if (context.postRead && !verb) return last.get(binding);
    if (!['getAXState', 'getApp'].includes(method) && !context.action && !verb) return;
    if (verb && verbs.has(context.verbId)) {
      const row = verbs.get(context.verbId);
      return row.op === verb && row.binding === binding ? row : undefined;
    }
    if (rows.length >= 1024) throw Error('DRIVER_OBSERVATION_LIMIT');
    const op = verb || method;
    const input = verb ? op !== 'waitFor' : context.action;
    const n = verb ? context.args?.[0] : params?.args?.[0];
    const row = { op, binding, verbId: verb ? context.verbId : undefined, basis: params?.readId ?? context.basis,
      rows: input ? [Number.isSafeInteger(n) ? n : null] : [],
      outcomes: [], proof: false, visible: Boolean(input || context.emitsText), helper: Boolean(context.helper) };
    if (op === 'fillBatch') {
      const entries = context.args?.[0];
      row.rows = Array.isArray(entries) && entries.length <= 16 ? entries.map(entry => entry?.[0]) : [];
    }
    if (verb) verbs.set(context.verbId, row);
    rows.push(row);
    if (input) last.set(binding, row);
    return row;
  }
  function settle(row, result, error, action, rung) {
    if (!row) return;
    const receipt = error ?? result;
    if (error && (!rung || row.op === 'open')) row.code = safeCode(error.code);
    if (receipt?.personTookOver || receipt?.personPaused || ['PERSON_TOOK_OVER', 'USER_STOPPED', 'PAUSED'].includes(error?.code))
      row.cancelled = true;
    // A cancelled decision has no choices. Display the pause reply's own map as an ordinary read.
    if (result?.personPaused && row.snapshot && row.snapshot.readId === result.readId) row.full = true;
    if (!action) return;
    const partial = receipt?.delivery === 'sent-partial' ||
      receipt?.delivery === 'not-sent' && receipt.charactersDelivered > 0;
    const outcome = partial ? 'sent-partial' : receipt?.delivery === 'sent-verified' ? 'verified' :
      receipt?.delivery === 'sent-unverified' ? 'sent' :
      receipt?.delivery === 'not-sent' ? 'refused' : 'unknown';
    if (row.op === 'fillBatch') {
      const index = row.nextIndex ?? row.outcomes.length;
      if (error) row.failedStep = index + 1;
      if (index < row.rows.length) row.outcomes[index] = outcome === 'verified' ? 'sent' : outcome;
      return;
    }
    // Opening a menu or focusing the address bar sends only part of the verb.
    if (row.op === 'open' || row.op === 'choose') {
      const prior = row.outcomes[0];
      if (prior === 'unknown' || outcome === 'unknown') row.outcomes[0] = 'unknown';
      else if (prior === 'sent-partial' || partial || prior === 'sent' && outcome === 'refused') row.outcomes[0] = 'sent-partial';
      else row.outcomes[0] = outcome === 'refused' ? 'refused' : 'sent';
      return;
    }
    row.outcomes[0] = outcome;
    row.proof = !error && outcome === 'verified' && !receipt?.requiresRead;
  }
  return { rows, arrive, settle };
}
// Parent-only diagnostics. Never copy arbitrary provider strings or field data
// into timing records, ledger prose or the evaluator's error reply.
const setValueSteps = new Set(['set-value-args', 'set-value-resolve', 'set-value-field', 'set-value-settable',
  'set-value-field-read', 'set-value-field-parent', 'set-value-field-subrole',
  'set-value-recheck', 'set-value-admission', 'set-value-target', 'set-value-old-value', 'set-value-field-recheck',
  'set-value-send', 'set-value-verify-resolve', 'set-value-count', 'set-value-verify-target', 'set-value-readback']);
export function setValueErrorStep(method, error) {
  return method === 'setValue' && (error?.code === 'AX_UNAVAILABLE' ||
    error?.code === 'ACTION_UNSUPPORTED' && error.step === 'set-value-field' ||
    error?.code === 'VALUE_UNREADABLE' && error.step === 'set-value-old-value') &&
    setValueSteps.has(error.step) ? error.step : undefined;
}
const keyboardWindowSteps = new Set([
  'window-baseline-missing', 'window-baseline-window', 'window-baseline-process',
  'window-read-budget', 'window-read-root', 'window-read-element', 'window-read-pid',
  'window-read-focus', 'window-read-focus-element', 'window-read-focus-pid',
  'window-read-role', 'window-read-subrole', 'window-read-standard', 'window-read-number',
  'window-read-sheets', 'window-read-responder', 'window-read-sample', 'window-read-changed',
  'window-select-sheet', 'window-select-empty', 'window-select-prepare', 'window-select-sampler',
  'window-select-proof', 'window-select-changed',
]);
const keyboardResponderSteps = new Set([
  'responder-web-not-focused', 'responder-web-focus-missing', 'responder-focus-conflict', 'responder-focus-ambiguous',
  'responder-ancestry-cycle', 'responder-ancestry-depth', 'responder-ancestry-element',
  'responder-ancestry-identifier-read', 'responder-ancestry-missing', 'responder-ancestry-parent-read',
  'responder-ancestry-pid', 'responder-ancestry-position-read', 'responder-ancestry-role',
  'responder-ancestry-role-read', 'responder-ancestry-size-read', 'responder-ancestry-subrole-read',
  'responder-app-focus-read', 'responder-budget', 'responder-children-read',
  'responder-discovery-children', 'responder-discovery-cycle', 'responder-discovery-element',
  'responder-discovery-limit', 'responder-discovery-pid', 'responder-discovery-role',
  'responder-editable-read', 'responder-element', 'responder-focus-depth',
  'responder-focus-element', 'responder-focus-link-cycle', 'responder-focus-link-element',
  'responder-focus-link-pid', 'responder-focus-missing', 'responder-focus-pid',
  'responder-focus-read', 'responder-focused-read', 'responder-identifier-read',
  'responder-identity-read', 'responder-parent-read', 'responder-pid',
  'responder-position-read', 'responder-role-read', 'responder-secure-marker',
  'responder-settable-read', 'responder-sheets-read', 'responder-sheets-shape',
  'responder-size-read', 'responder-subrole-read', 'responder-web-element',
  'responder-web-focus-read', 'responder-web-pid', 'responder-web-role',
  'responder-window-focus-read', 'responder-window-mismatch', 'responder-window-number',
  'responder-window-number-read', 'responder-window-read',
]);
export function actionErrorStep(method, error) {
  return (error?.code === 'TARGET_CHANGED' ? targetErrorStep(error) : undefined) ?? setValueErrorStep(method, error) ??
    (method === 'click' && error?.code === 'IDENTITY_UNVERIFIED' ? macWindowBinding(error.windowBinding)?.step ?? undefined : undefined) ??
    (['pressKey', 'typeText'].includes(method) && ((error?.code === 'KEY_FOCUS_UNAVAILABLE' && keyboardWindowSteps.has(error.step)) ||
      (['KEY_FOCUS_UNAVAILABLE', 'AX_UNAVAILABLE', 'IDENTITY_CHANGED', 'SECURE_FIELD'].includes(error?.code) && keyboardResponderSteps.has(error.step)))
      ? error.step : undefined);
}
export function createActionLedger(late = []) {
  const rows = late.map(row => structuredClone(row)), helpers = new Map(), privateChoices = new Set();
  let requests = late.length;
  return {
    rows,
    late(row) { rows.push(row); requests++; },
    concealChoice(id) {
      privateChoices.add(id);
      const row = helpers.get(verbKey(id));
      if (row?.verb === 'choose') row.args = row.args.slice(0, 1);
    },
    arrive(message) {
      const helper = helperNames.has(message.helper) && Number.isSafeInteger(message.helperId) ? message.helper : undefined;
      const verb = !helper && message.helper === undefined && LEDGER_VERBS.has(message.verb) && Number.isSafeInteger(message.verbId) ? message.verb : undefined;
      const key = helper ? helperKey(helper, message.helperId) : verb && verbKey(message.verbId);
      let row = key && helpers.get(key);
      if (!row) {
        const args = verb ? verbArguments(verb, message.verbArgs) : message.params?.args ?? [];
        row = { method: helper ?? verb ?? message.method,
          args: structuredClone(verb === 'choose' && privateChoices.has(message.verbId) ? args.slice(0, 1) : args),
          disposition: 'unknown', helper: helper ?? verb, verb, reads: 0, keys: 0, requests: 0, refused: 0, settled: 0 };
        rows.push(row); if (key) helpers.set(key, row);
      }
      if (isInput(message.method)) { requests++; row.requests++; }
      return row;
    },
    // `rung` is the parent's own verdict (repl/client.mjs rungOwner): the row's verb tag alone never makes a refusal a rung.
    settle(row, method, reply, bound, fault, rung = false) {
      const result = reply?.error ?? reply?.result;
      const step = actionErrorStep(method, fault);
      if (step) row.step = step;
      // A refused action may still require recovery from an earlier surface
      // change. Its not-sent receipt does not authorize an immediate retry.
      if (result?.delivery === 'not-sent' && result?.retry === 'read-first') row.readFirst = true;
      if (result?.delivery === 'not-sent' && ['stop-tell-user', 'none'].includes(fault?.next) &&
          (fault.paymentAnswer || fault.next !== 'none' && fault.retry === undefined))
        row.stopAdvice = fault.next;
      if (row.helper && method === 'getAXState' && reply?.result) row.reads++;
      if (row.helper && method === 'pressKey' && result?.delivery !== 'not-sent') row.keys++;
      if (bound?.length) row.bound = [...bound];
      if (fault?.fieldClicked) row.clicked = ', after a click on the field';
      else if (fault?.fieldNote ?? reply?.result?.fieldNote) row.clicked = ', only a click on the field';
      else if (reply?.result?.fieldClicked === true) row.clicked ??= ', after a click on the field';
      const disposition = !reply?.error && result?.delivery === 'not-sent' && result?.semantics === 'menu-inspection' ? 'menu-inspection' :
        !reply?.error && method === 'typeText' && result?.textAlreadyPresent === true ? 'already-present' :
        result?.delivery === 'not-sent' && result?.charactersDelivered > 0 ? 'sent-partial' : result?.delivery === 'not-sent' ? 'refused ' + safeCode(result?.code) :
        ['sent-verified', 'sent-unverified', 'sent-partial'].includes(result?.delivery) ? result.delivery : 'unknown';
      if (method === 'scroll' && disposition.startsWith('sent-') && Object.hasOwn(SCROLL_EFFECTS, result.pointerReceipt?.effect))
        row.scrollEffect = SCROLL_EFFECTS[result.pointerReceipt.effect];
      if (row.helper) {
        if (isInput(method)) row.settled++;
        if (disposition.startsWith('sent-')) row.sent = true;
        if (disposition === 'unknown' && isInput(method)) row.uncertain = true;
        if (reply?.error && row.verb && rung === true) row.refused++;
        else if (reply?.error) row.stopped = safeCode(reply.error.code);
        // A read has no input disposition and cannot erase earlier input.
        if (!isInput(method)) return;
        if (row.uncertain) row.disposition = 'unknown';
        else if (row.sent && (disposition.startsWith('refused') || disposition === 'menu-inspection')) row.disposition = 'sent-unverified';
        else if (!row.stopped || disposition !== 'unknown') row.disposition = disposition;
      } else row.disposition = disposition;
      if (Number.isSafeInteger(result?.charactersDelivered)) row.charactersDelivered = result.charactersDelivered;
    },
    recordOutcomes(content, effects, stops) {
      for (const entry of Array.isArray(effects) ? effects.slice(0, 1024) : []) {
        if (!Array.isArray(entry)) continue;
        const [id, index] = entry;
        if (!Number.isSafeInteger(id) || !Number.isSafeInteger(index) || index < 0) continue;
        const row = helpers.get(verbKey(id)), item = content?.[index];
        if (row && item?.type === 'text' && typeof item.text === 'string') row.verbEffect = { index, text: item.text };
      }
      for (const stop of Array.isArray(stops) ? stops.slice(0, 1024) : []) {
        if (typeof stop?.reason !== 'string' || !/^[a-z][a-z-]{0,31}$/.test(stop.reason)) continue;
        const row = Number.isSafeInteger(stop.helperId) ? helpers.get(helperKey(stop.helper, stop.helperId)) :
          Number.isSafeInteger(stop.verbId) ? helpers.get(verbKey(stop.verbId)) : undefined;
        if (row && row.helper === (stop.helper ?? stop.verb)) row.helperStop = stop.reason;
      }
    },
    // A completed verb's own line is already in the result.
    format(error = false) {
      return formatActionLedger(rows, { requests, error, quiet: new Set(rows.filter(showsVerbEffect)) });
    },
  };
}
export function formatActionLedger(rows, { requests = rows.length, error = false, quiet = new Set() } = {}) {
  // D12(e): finished verbs' rows don't decide whether the block prints; when it prints, every row is listed.
  const loud = error ? rows : rows.filter(row => !quiet.has(row));
  const loudRequests = error ? requests : requests - rows.reduce((sum, row) => sum + (quiet.has(row) ? row.requests : 0), 0);
  if (!error && rows.length && !loud.length) return '';
  if (loudRequests === 1 && !error && loud.length === 1 && !loud[0].late && !loud[0].helper &&
      ['sent-verified', 'sent-unverified'].includes(loud[0].disposition)) {
    const row = loud[0], args = displayedArguments(row);
    const target = row.args.length === 1 && typeof row.args[0] === 'number' ? ' ' + args : '(' + args + ')';
    const bound = row.bound?.length && !(row.bound.length === 1 && row.bound[0] === row.args[0]) ? ' → ' + row.bound.join(',') : '';
    const effect = row.scrollEffect ?? (row.disposition === 'sent-verified' ? 'sent, verified' : 'sent, unverified');
    return row.method + target + bound + ' ' + effect + (row.clicked ?? '') + (effect === 'sent, unverified' ? '. ' + GLIDE_READS_WAIT : '');
  }
  // A helper's delivery row prints unless its own checked outcome accounts for it.
  if (loudRequests < 2 && !error && !loud.some(row => row.late || row.disposition === 'sent-partial' ||
      row.helper)) return '';
  // getApp and reads never arrive here, so the empty line names input only.
  if (!rows.length) return `0 input ${GLIDE_ACCOUNTING_NOTICES[1]}`;
  const line = (row, i) => {
    const args = displayedArguments(row);
    const bound = row.bound?.length ? ' → ' + row.bound.join(',') : '';
    const count = row.charactersDelivered === undefined ? '' :
      `, ${row.charactersDelivered} of ${[...String(row.args[0])].length} characters`;
    const helper = row.helper ? ` [${row.reads} reads, ${row.keys} keys${row.refused ? `, ${row.refused} rungs refused` : ''}]` : '';
    const status = row.late ? 'refused (cell ended)' : row.stopped ? 'stopped ' + row.stopped :
      row.helperStop ? helperStopLine(row) : row.helper ? helperDelivery(row) : row.scrollEffect ?? row.disposition;
    return `${i + 1} ${row.late ? 'late: ' : ''}${row.method}(${args})${bound} ${status}${row.clicked ?? ''}${count}${helper}`;
  };
  const lines = rows.slice(0, MAX_PRINTED_ROWS).map(line);
  const notSent = row => row.late || (row.helper ? !row.sent && !helperUncertain(row) :
    row.disposition.startsWith('refused') || ['menu-inspection', 'already-present'].includes(row.disposition));
  const safe = rows.every(row => notSent(row) && row.readFirst !== true);
  if (rows.length > MAX_PRINTED_ROWS) {
    lines.push(`${rows.length - MAX_PRINTED_ROWS} more rows`);
    // The model must see why next= says read-again: when every printed row was
    // refused, print the first omitted row that sent input or requires a read.
    const decides = rows.findIndex((row, i) => i >= MAX_PRINTED_ROWS && (!notSent(row) || row.readFirst === true));
    if (decides >= 0 && rows.slice(0, MAX_PRINTED_ROWS).every(notSent)) lines.push(line(rows[decides], decides));
  }
  const listScroll = row => row && !row.late && row.method === 'scroll' &&
    ['sent-verified', 'sent-unverified'].includes(row.disposition) &&
    Number.isSafeInteger(row.args[0]) && row.args[0] >= 0;
  const repeatedScroll = rows.some((row, i) => listScroll(row) && [rows[i - 2], rows[i - 1]].every(previous =>
    listScroll(previous) && previous.args[0] === row.args[0] && previous.args[1] === row.args[1]));
  if (repeatedScroll) lines.push(SORTED_LIST_ADVICE);
  const stopAdvice = rows.find(row => row.stopAdvice)?.stopAdvice;
  return [GLIDE_ACCOUNTING_NOTICES[0], ...lines,
    `${requests} ${GLIDE_ACCOUNTING_NOTICES[1].replace(/^requests/, requests === 1 ? 'request' : 'requests')}`,
    stopAdvice ? 'next=' + stopAdvice : GLIDE_ACCOUNTING_NOTICES[safe ? 2 : 3]].join('\n');
}
