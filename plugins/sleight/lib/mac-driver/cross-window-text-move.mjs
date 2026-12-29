import { formatMacDriverError } from './errors.mjs';
import { glideCrossWindowTextDrag } from './number-drag.mjs';

export const CROSS_WINDOW_MOVE_NOTICES = Object.freeze([
  'B showed the text. Check both copies before Cmd+Z in window B.',
  'Read both windows. If text is missing, press Cmd+Z in window A first.',
  'Read both windows.',
  'A was not cut. The text may be in both windows. Read both windows.',
]);
export const CROSS_WINDOW_MOVE_REASONS = Object.freeze({
  'source-focus': 'Select text in window A first; then call drag. Do not select B afterward.',
  'source-selection': 'Select text in window A first.',
  'target-line': 'Window B did not resolve that line.',
  'insert-ignored': 'Window B ignored insertion.',
});
const reasons = new Set(['parent-bind', 'parent-resolve', 'parent-verify', 'parent-input', 'helper-request',
  'identity', 'source-focus', 'source-value', 'source-selection', 'source-format', 'target-value', 'target-line',
  'insert-guard', 'insert-range', 'insert-text', 'insert-verify', 'insert-ignored', 'cut-guard', 'cut-range', 'cut-text',
  'final-verify', 'rollback-guard', 'rollback-range', 'rollback-text', 'rollback-verify', 'settle']);
// 'moved, read first': both windows showed the verified move, then the settle or
// the gate's final check required a read. Never undo advice (review 5, Astra 5 and 8).
// 'unknown': a malformed success receipt; read both windows, no window-specific undo (fix check, Astra 9).
const outcomes = new Set(['nothing changed', 'inserted and removed again', 'inserted but not cut', 'unverified', 'moved, read first', 'unknown']);
const codes = new Set(['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'USER_STOPPED', 'PERSON_TOOK_OVER', 'CLIPBOARD_CHANGED',
  'READ_FIRST_REQUIRED',
  'SECURE_FIELD', 'AX_TIMEOUT', 'DEADLINE_EXCEEDED', 'ACTION_UNSUPPORTED', 'ACTION_UNCONFIRMED', 'TARGET_CHANGED',
  'AX_UNAVAILABLE', 'LEASE_REFUSED', 'APP_DECLINED', 'APPROVAL_UNANSWERED', 'DRIVER_PROTOCOL']);
// Rebuild the public receipt from a closed vocabulary. A faulty helper cannot
// smuggle document text through an error, extra field or unexpected path.
export function crossWindowMoveReceipt(value, source, destination, readWindowId) {
  if (value?.clipboardChanged === true) value = { ...value, ok: false, code: 'CLIPBOARD_CHANGED', outcome: 'unverified' };
  const valid = value && value.path === 'accessibility' && String(value.windowId) === source &&
    String(value.toWindowId) === destination;
  if (valid && value.ok === false && value.code === 'ACTION_UNSUPPORTED' && value.reason === 'desktop-changed') {
    const delivery = value.delivery === 'not-sent' ? 'not-sent' : 'sent-unverified';
    return { ok: false, code: value.code, reason: value.reason, delivery, retry: 'read-first',
      path: 'accessibility', windowId: source, toWindowId: destination, outcome: 'unknown', textChanged: true,
      deliveryVerified: false, error: formatMacDriverError({ code: value.code, reason: value.reason, delivery,
        retry: 'read-first' }, { action: true, method: 'drag' }) };
  }
  // Native checks the insertion before cutting. It does not attest to the final cut.
  if (valid && value.ok === true && value.textChanged === true && value.delivery === 'sent-unverified' &&
      value.deliveryVerified !== true && value.code === undefined && value.outcome === undefined) return {
    ok: true, path: 'accessibility', windowId: source, toWindowId: destination, textChanged: true,
    delivery: 'sent-unverified', deliveryVerified: false,
  };
  // A success the gate tagged read-first (a sheet after the last effect) keeps
  // the move but not the verified success, so each window still needs a read.
  const readFirst = value?.requiresRead === true || value?.retry === 'read-first' || ['sent-unverified', 'unknown'].includes(value?.delivery);
  if (valid && value.ok === true && value.textChanged === true && value.deliveryVerified === true && !readFirst) return {
    ok: true, path: 'accessibility', windowId: source, toWindowId: destination, textChanged: true, deliveryVerified: true,
  };
  if (valid && value.ok === true && value.textChanged === true && value.deliveryVerified === true && readFirst) {
    value = { ...value, ok: false, code: codes.has(value.code) ? value.code : 'READ_FIRST_REQUIRED', outcome: 'moved, read first' };
  } else if (valid && value.ok === true) {
    // Any other success shape is contradictory: the partial-outcome vocabulary
    // belongs to failure receipts only.
    value = { path: value.path, windowId: value.windowId, toWindowId: value.toWindowId, ok: false, code: 'DRIVER_PROTOCOL', outcome: 'unknown' };
  }
  const code = valid && codes.has(value.code) ? value.code : 'DRIVER_PROTOCOL';
  // D109: window-specific undo advice needs both verified windows named by the
  // receipt; anything else is 'unknown' with read-both advice.
  // Native names a confirmed insertion and says when it stopped before any text write.
  const outcome = !valid ? 'unknown' : outcomes.has(value.outcome) ? value.outcome :
    value.textChanged === false ? 'nothing changed' : 'unverified';
  const reason = valid && reasons.has(value.reason) ? value.reason : undefined;
  const recovery = outcome === 'inserted but not cut'
    ? CROSS_WINDOW_MOVE_NOTICES[0]
    : outcome === 'unverified' ? CROSS_WINDOW_MOVE_NOTICES[reason === 'insert-verify' ? 3 : 1]
      : CROSS_WINDOW_MOVE_NOTICES[2];
  const readWindow = outcome === 'nothing changed' && reason === 'parent-input' && ['READ_FIRST_REQUIRED', 'TARGET_CHANGED'].includes(code) && [source, destination].includes(readWindowId)
    ? `Read window: await cua.getApp({windowId: ${JSON.stringify(readWindowId)}}).` : undefined;
  const advice = reason ? `${reason}. ${readWindow || outcome === 'nothing changed' && CROSS_WINDOW_MOVE_REASONS[reason] || recovery}` : recovery;
  return { ok: false, code, path: 'accessibility', windowId: source, toWindowId: destination, outcome,
    ...reason ? { reason } : {},
    rolledBack: value?.rolledBack === true && outcome === 'inserted and removed again',
    textChanged: !['nothing changed', 'inserted and removed again'].includes(outcome), deliveryVerified: false,
    error: `${code}: ${outcome}. ${advice}` };
}

const metadataCorroboration = new Set(['pid-bounds-ax-title', 'pid-bounds-ax-document']);
function sameCorroboration(actual, expected) {
  return actual === expected || metadataCorroboration.has(actual) && metadataCorroboration.has(expected);
}

export function createCrossWindowTextMove({ driver, schedule, bindings, current, inputForWindows }) {
  return async (script, args) => {
    if (script === 'drag-focus.js') return { ok: true, released: false, restored: false };
    const publicArgs = Object.fromEntries(['app', 'windowId', 'toWindowId', 'from', 'to'].map(key => [key, args[key]]));
    if (script !== 'drag.js' || !glideCrossWindowTextDrag(publicArgs)) throw Object.assign(Error('ACTION_UNSUPPORTED'), { code: 'ACTION_UNSUPPORTED' });
    let started = false, boundary = 'parent-bind';
    const source = String(args.windowId), destination = String(args.toWindowId);
    try {
      current();
      const bound = await bindings(args); current();
      if (!bound.source || !bound.destination) throw Object.assign(Error('IDENTITY_UNVERIFIED'), { code: 'IDENTITY_UNVERIFIED' });
      if (['pid', 'bundleId', 'processStart'].some(key => bound.source[key] !== bound.destination[key]))
        throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED' });
      boundary = 'parent-resolve';
      const resolved = (await schedule(() => driver.request('resolveApp', { selector: args.app, launch: false })))?.app;
      current();
      if (resolved?.running !== true || resolved.id !== bound.source.bundleId || resolved.pid !== bound.source.pid ||
          resolved.processStart !== bound.source.processStart) throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED' });
      const verify = async () => {
        boundary = 'parent-verify';
        for (const expected of [bound.source, bound.destination]) {
          current();
          const actual = (await schedule(() => driver.request('verifyWindowIdentity', {
            windowId: expected.windowId, processStart: expected.processStart,
          })))?.window;
          current();
          if (expected.identityVerified !== true || actual?.identityVerified !== true ||
              ['windowId', 'pid', 'bundleId', 'processStart'].some(key => actual[key] !== expected[key]) ||
              !sameCorroboration(actual.identityCorroboration, expected.identityCorroboration))
            throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED' });
        }
      };
      await verify();
      boundary = 'parent-input';
      const request = { args: ['gxw1-text-move', {
        source: bound.source, destination: bound.destination, sourceLease: bound.sourceLease,
        destinationLease: bound.destinationLease, line: Number(args.to.slice(12)),
      }] };
      return await inputForWindows([bound.source, bound.destination], async ticket => {
        await verify(); current();
        started = true;
        boundary = 'helper-request';
        // Native request.check() uses the authenticated Stop ticket before each
        // read and write. No JXA process, pointer helper or foreground fallback.
        const value = await schedule(() => driver.request('localTool', request, { ticket }));
        return crossWindowMoveReceipt(value, source, destination);
      }, { request });
    } catch (error) {
      // No helper receipt attests to either window's effects on this path.
      return crossWindowMoveReceipt({ ok: false, path: 'accessibility', windowId: source, toWindowId: destination,
        code: codes.has(error?.code) ? error.code : 'ACTION_UNCONFIRMED', reason: started && error?.reason === 'desktop-changed' ? error.reason : boundary,
        delivery: error?.delivery, outcome: started ? 'unknown' : 'nothing changed' }, source, destination, error?.readWindowId);
    }
  };
}
