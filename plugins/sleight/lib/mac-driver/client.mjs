// Mac-specific error vocabulary; framing and child lifetime live in the shared client.
import { DRIVER_CODES } from './protocol.mjs';
export { createMacDriverClient, DRIVER_PROTOCOL, DRIVER_LINE_LIMIT } from '../driver-client.mjs';

const fault = (code, message = code, unhealthy = false) => Object.assign(new Error(message), { code, unhealthy,
  ...DRIVER_CODES[code] ? { next: DRIVER_CODES[code].next } : {} });
// Keep the closed local vocabulary at the platform boundary. Shared transport
// faults use these constructors; native codes retain their protocol-table next.
const localFaults = Object.freeze({
  PLATFORM: (...args) => fault('PLATFORM', ...args),
  DRIVER_BUSY: (...args) => fault('DRIVER_BUSY', ...args),
  DRIVER_CLOSED: (...args) => fault('DRIVER_CLOSED', ...args),
  DRIVER_RESTARTED: (...args) => fault('DRIVER_RESTARTED', ...args),
  DRIVER_UNAVAILABLE: (...args) => fault('DRIVER_UNAVAILABLE', ...args),
  DRIVER_EXIT: (...args) => fault('DRIVER_EXIT', ...args),
  DRIVER_IO: (...args) => fault('DRIVER_IO', ...args),
  DRIVER_LINE_LIMIT: (...args) => fault('DRIVER_LINE_LIMIT', ...args),
  DRIVER_UNHEALTHY: (...args) => fault('DRIVER_UNHEALTHY', ...args),
  DRIVER_RETIRE_TIMEOUT: (...args) => fault('DRIVER_RETIRE_TIMEOUT', ...args),
});
export function macClientFault(code, ...args) {
  return Object.hasOwn(localFaults, code) ? localFaults[code](...args) : fault(code, ...args);
}
import { OPERATION_READS, operationFault, operationFrame } from './protocol.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// The helper requests the next permit only after retiring the last ticket.
// Keep one rendezvous, never a queue of future authorizations.
export function operationChannel(plan, { checkActive, now = Date.now } = {}) {
  const token = randomUUID(), { windowId, processStart, pid, bundleId, deadline, verb, steps } = structuredClone(plan);
  if (!['open', 'fillBatch'].includes(verb) || !Array.isArray(steps) || !steps.length ||
      steps.length > 16 || typeof checkActive !== 'function' || !Number.isSafeInteger(deadline)) throw operationFault();
  if (verb === 'open') {
    const url = plan.url, firefox = bundleId === 'org.mozilla.firefox';
    const command = firefox || plan.newTab ? 'super+t' : 'super+l';
    const expected = [{ method: 'typeText', args: [url] }, { method: 'pressKey', args: ['Return'] }];
    if (firefox || plan.newTab || steps.length === 3) expected.unshift({ method: 'pressKey', args: [command] });
    if (typeof url !== 'string' || !url || !firefox && bundleId !== 'com.apple.Safari' ||
        !isDeepStrictEqual(steps, expected)) throw operationFault();
  } else {
    const controls = new Set();
    for (const { method, args } of steps) {
      if (!Number.isSafeInteger(args?.[0]) || args[0] < 1 || controls.has(args[0]) ||
          !(method === 'click' && args.length === 1 ||
            method === 'setValue' && args.length === 2 && typeof args[1] === 'string')) throw operationFault();
      controls.add(args[0]);
    }
  }
  const ready = Promise.withResolvers(), receipts = [];
  let cursor = 0, previous = null, ordinal = 0, waiting = false, closed = false, failed = false;
  let wire, outstanding, completion, terminalError, removeCompletion = false, cleaned = false, unsafe = false;
  const check = () => {
    if (terminalError) throw terminalError;
    if (closed || now() >= deadline) throw operationFault();
    checkActive();
  };
  const fail = error => {
    terminalError ??= error;
    failed = closed = true;
    ready.reject(error);
    if (outstanding) outstanding.reject(error);
  };
  function progress(frame) {
    check();
    if (waiting || !wire || (cursor > 0 && !outstanding)) throw operationFault();
    const reply = operationFrame(frame, { ...wire, cursor, previous, token });
    if (reply) {
      const pending = outstanding;
      outstanding = undefined;
      const result = reply.ok ? reply.result : reply.error;
      if (!result || result.window && (result.window.windowId !== windowId || result.window.processStart !== processStart ||
          result.window.pid !== pid || result.window.bundleId !== bundleId)) throw operationFault();
      if (pending.input) {
        const { delivery, charactersDelivered, keysDelivered, requiresRead, personTookOver, clipboardChanged } = result;
        if (!['not-sent', 'sent-verified', 'sent-unverified', 'sent-partial', 'unknown'].includes(delivery) ||
            charactersDelivered !== undefined && (!Number.isSafeInteger(charactersDelivered) || charactersDelivered < 0 ||
              pending.method !== 'typeText' || charactersDelivered > [...pending.args[0]].length) ||
            keysDelivered !== undefined && (!Number.isSafeInteger(keysDelivered) || keysDelivered < 0 || keysDelivered > 1))
          throw operationFault();
        if (result.operationProof !== undefined && (verb !== 'fillBatch' || delivery !== 'sent-verified' ||
            !['matched', 'changed', 'unproved'].includes(result.operationProof))) throw operationFault();
        receipts.push(Object.freeze({ ordinal, delivery, charactersDelivered, keysDelivered,
          code: reply.ok ? null : result.code, proof: result.operationProof }));
        unsafe ||= personTookOver || clipboardChanged || result.personPaused || result.unhealthy ||
          ['unknown', 'sent-partial'].includes(delivery);
        failed ||= !reply.ok || unsafe || requiresRead ||
          !['sent-verified', 'sent-unverified'].includes(delivery) ||
          verb === 'fillBatch' && (delivery !== 'sent-verified' || result.operationProof !== 'matched');
        // Only a proven unsent Safari Return can consume the optional branch.
        if (!unsafe && !reply.ok && verb === 'open' && bundleId === 'com.apple.Safari' && !removeCompletion &&
            pending.stage === 'submit' && result.code === 'OPEN_VALUE_MISMATCH' && delivery === 'not-sent') {
          removeCompletion = true;
          steps.push({ method: 'pressKey', args: ['Delete'] }, { method: 'pressKey', args: ['Return'] });
          failed = false;
        }
      }
      if (result.personTookOver || result.personPaused || result.unhealthy) unsafe = true;
    }
    waiting = true;
    ready.resolve();
    return reply;
  }
  function frame(request, reject) {
    check();
    if (!waiting || outstanding || !wire || cursor >= 256 || unsafe) throw operationFault();
    const { id, method, params } = request;
    const input = !OPERATION_READS.includes(method);
    if (params.windowId !== windowId || params.processStart !== processStart || !Number.isSafeInteger(id) ||
        id <= (previous ?? wire.id)) throw operationFault();
    if (!input && params.args !== undefined) {
      const read = params.args?.[0], lease = read?.lease;
      if (method !== 'getAXState' || !Array.isArray(params.args) || params.args.length !== 1 ||
          read?.renderer !== true || Object.keys(read).sort().join() !== 'lease,renderer' ||
          lease?.pid !== pid || lease.processStart !== processStart || lease.bundleId !== bundleId ||
          typeof lease.token !== 'string' || !lease.token || Object.keys(lease).sort().join() !== 'bundleId,pid,processStart,token')
        throw operationFault();
    }
    if (input) {
      const cleanup = verb === 'open' && bundleId === 'com.apple.Safari' && ordinal > 0 &&
        params.openStep?.stage === 'cleanup' && (failed || params.openStep.landingVeto === true);
      const step = cleanup ? { method: 'pressKey', args: ['Escape'] } : steps[ordinal];
      if (cleaned || failed && !cleanup || !step || step.method !== method || !isDeepStrictEqual(step.args, params.args) ||
          !Number.isSafeInteger(params.readId) || params.readId < 1 ||
          !(typeof params.personToken === 'string' && params.personToken ||
            params.personToken === undefined && Number.isSafeInteger(request.personStart) && request.personStart > 0) ||
          method === 'pressKey' && !params.openStep && !params.openLocation ||
          method === 'typeText' && !params.openStep || params.ownSheet !== undefined) throw operationFault();
      cleaned = cleanup;
      ordinal++;
    }
    request.deadline = Math.min(request.deadline, deadline);
    const message = { ...wire, platform: 'darwin', control: 'operation-step', token, cursor: cursor++,
      ordinal, request };
    waiting = false;
    previous = id;
    outstanding = { method, input, args: params.args, stage: params.openStep?.stage, reject };
    return message;
  }
  return {
    token, progress, frame, fail, ready: ready.promise,
    get terminalError() { return terminalError; },
    get halted() { return unsafe || closed; },
    get receipts() { return [...receipts]; },
    get pendingId() { return outstanding ? previous : undefined; },
    attach(identity, end) {
      if (wire) throw operationFault();
      wire = identity;
      completion = end;
    },
    finish() {
      check();
      if (!waiting || outstanding || !wire) throw operationFault();
      closed = true;
      return completion({ ...wire, platform: 'darwin', control: 'operation-finish', token, cursor, ordinal });
    },
    validate(result) {
      if (!closed || outstanding || result?.token !== token || result.cursor !== cursor ||
          result.ordinal !== ordinal || result.cleanup !== 'confirmed') throw operationFault();
    },
  };
}
