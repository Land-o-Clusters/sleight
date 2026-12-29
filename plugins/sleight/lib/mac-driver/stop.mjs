import { MAC_DRIVER_SENTENCES, GLIDE_INTERRUPT_NOTICE } from './errors.mjs';
import { takePersonPrompt } from '../mod-attribution.mjs';

// C3 (GCK1): the one writer of a session's stop mode. The relay and the router read it or mirror it; they never set it.
// running -> stopped by stop(); running -> interrupted by interrupt(); interrupted -> running by settle() once the
// action has released its input; stopped or interrupted -> running only by lift() with a PersonPrompt from
// mod-attribution.mjs. canLift is the session's own check that nothing is still releasing.
export function createStopState({ canLift = () => true } = {}) {
  let mode = 'running', by, generation = 0;
  const listeners = new Set();
  const state = () => Object.freeze({ mode, by, generation });
  const set = (next, nextBy) => {
    const before = state();
    mode = next; by = nextBy;
    if (next !== 'running') generation++;
    const after = state();
    for (const listener of listeners) listener(after, before);
  };
  return Object.freeze({
    state,
    stopped: () => mode === 'stopped',
    stop({ by: source = 'person-control' } = {}) {
      if (mode === 'stopped') return false;
      set('stopped', source); return true;
    },
    interrupt({ by: source = 'interrupt' } = {}) {
      if (mode !== 'running') return false;
      set('interrupted', source); return true;
    },
    settle() {
      if (mode !== 'interrupted') return false;
      set('running'); return true;
    },
    lift(proof) {
      if (!takePersonPrompt(proof) || canLift() === false) return false;
      if (mode !== 'running') set('running');
      return true;
    },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  });
}

// Start synchronously so the panel is dismissed immediately. Share the
// promise even when a Stop callback reenters during the first call.
function onceAsync(run) {
  let pending;
  return () => {
    if (!pending) {
      pending = Promise.withResolvers();
      pending.resolve(run());
    }
    return pending.promise;
  };
}

// The session owns the latch across native calls, stepped helpers and restarts.
// Only an attributed person prompt can reset Stop; no worker API exposes this.
export function createGlideStopSession({ control, resetHelper = () => true, stopHelper = () => {} } = {}) {
  let onStop, registerProgress, cleanupFailure, release;
  const operations = new Set(), releases = new Set();
  const quiet = () => !operations.size && !releases.size && resetHelper() !== false;
  const stopState = createStopState({ canLift: () => !cleanupFailure && quiet() });
  const interrupted = () => stopState.state().mode === 'interrupted';
  const check = () => {
    if (stopState.state().mode !== 'running') throw Object.assign(Error(interrupted() ? GLIDE_INTERRUPT_NOTICE : MAC_DRIVER_SENTENCES.USER_STOPPED),
      { code: 'USER_STOPPED', interrupted: interrupted(), next: 'stop-tell-user', delivery: 'not-sent', retry: 'safe' });
  };
  const settle = () => interrupted() && quiet() && stopState.settle();
  const recordFailure = error => {
    // A posted release cannot confirm a different, unconfirmed attempt.
    cleanupFailure ??= {};
    if (error?.stopRelease === 'unconfirmed' || !cleanupFailure.stopRelease) cleanupFailure.stopRelease = error?.stopRelease;
    if (error?.stopHelperRetired === true) cleanupFailure.stopHelperRetired = true;
  };
  const collect = () => {
    // A later, independent inspection replaces a missing receipt. The
    // driver remembers any input a retired helper could not account for.
    if (!releases.size) release = undefined;
    const current = Promise.resolve().then(stopHelper).then(receipt => {
      // Concurrent Interrupt and Stop receipts must both be accounted for.
      if (!['posted', 'idle'].includes(receipt)) release = [receipt, release].includes('lost') ? 'lost' : 'unconfirmed';
      else if (!release || release === 'idle') release = receipt;
    }).catch(recordFailure).finally(() => {
      releases.delete(current);
      settle();
    });
    releases.add(current);
  };
  // Every stop and interrupt, from any caller of the state, cancels the operations and releases held input.
  stopState.onChange((after, before) => {
    if (after.mode === 'running' || after.mode === before.mode) return;
    // Interrupt can already have settled back to running when Stop arrives
    // during reset. Only a new operation starts a fresh release history.
    for (const operation of operations) operation.cancel();
    collect();
  });
  const stop = options => stopState.stop({ by: options?.by ?? 'person-control' });
  // Gap presses have no live operation or progress reader. Use the same
  // relay and latch as an active press, including cancellation and cleanup.
  const personStop = reader => {
    // Even while latched a fresh host press invalidates a prior retry.
    if (onStop) onStop(reader);
    else stop();
  };
  control?.setGlideSessionStop?.(() => personStop());
  const interrupt = () => stopState.interrupt();
  const releaseFault = ({ stopRelease, stopHelperRetired }) => Object.assign(
    Error(interrupted() ? GLIDE_INTERRUPT_NOTICE : MAC_DRIVER_SENTENCES.USER_STOPPED),
    { code: 'USER_STOPPED', interrupted: interrupted(), next: 'stop-tell-user', delivery: 'unknown', retry: 'read-first', unhealthy: true,
      ...stopRelease ? { stopRelease } : {}, ...stopHelperRetired === true ? { stopHelperRetired: true } : {} });
  const settled = async () => {
    // Stop can start a second release while collection or finish awaits Interrupt.
    do { await Promise.all(releases); } while (releases.size);
    if (cleanupFailure) throw releaseFault(cleanupFailure);
  };
  // Undefined when nothing is open. Otherwise resolves once every stopped call and release has ended.
  const released = () => operations.size || releases.size ? (async () => {
    while (operations.size || releases.size) await Promise.all([...[...operations].map(operation => operation.ended.promise), ...releases]);
  })() : undefined;
  return Object.freeze({ check, stop, interrupt, settled, released, stopState,
    async inspectInput() {
      try {
        await settled();
        if (!releases.size && (release === 'posted' || release === 'idle')) return { ok: true, glideRelease: release };
      } catch { /* A failed release stays unconfirmed. */ }
      return { ok: false, glideRelease: 'unconfirmed', error: 'Glide could not confirm release of its held input' };
    },
    setStopHandler(handler, register) { onStop = handler; registerProgress = register; },
    async begin(window, cancel, callId) {
      check();
      if (!operations.size) { cleanupFailure = undefined; release = undefined; }
      let live = true, accepting = true, driverDraining = false, end, progress, unregister;
      const reader = { id: callId, read: () => progress };
      const operation = { ended: Promise.withResolvers(), cancel() {
        try { cancel(); } catch (error) { recordFailure(error); }
      } };
      operations.add(operation);
      const drain = onceAsync(async () => {
        // The client sends end immediately. The host acknowledges it after
        // accepted clicks. Controls without this protocol close synchronously.
        try { if (end?.drain) await end.drain(); }
        catch (error) {
          stop({ by: 'control-lost' });
          throw error;
        }
        finally {
          accepting = false;
          end?.();
        }
      });
      const finishOnce = onceAsync(async () => {
        try {
          if (driverDraining) await drain().catch(() => {}); // The driver owns the rejection.
          else await drain();
        }
        finally {
          // The panel is gone. Keep progress and the reservation through
          // the last native release receipt, including on a failed drain.
          try {
            await settled();
            // Only this call fails when its helper never answered the release. The person's next
            // message can still lift Stop.
            if (release === 'lost') throw releaseFault({ stopRelease: 'unconfirmed', stopHelperRetired: true });
          }
          finally {
            live = false;
            unregister?.();
            operations.delete(operation);
            operation.ended.resolve();
            if (interrupted() && !operations.size) settle();
          }
        }
      });
      // Concurrent finishers share the outcome. A later cleanup call is
      // already complete and must not replay a reported failure.
      const finish = () => live ? finishOnce() : Promise.resolve();
      try {
        unregister = registerProgress?.(reader);
        end = await control.beginGlideStop(window, () => {
          if (accepting) personStop(reader);
        });
        finish.failure = end?.failure;
        finish.drain = () => { driverDraining = true; return drain(); };
        finish.recordProgress = receipt => {
          const { charactersPosted, charactersDelivered } = receipt;
          if (!live) return;
          // A later text step with unusable counts cannot inherit an earlier step's numbers.
          progress = undefined;
          if (receipt.rowReturned === true) { progress = { rowReturned: true }; return; }
          if ([charactersPosted, charactersDelivered].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 0)) ||
              charactersDelivered > charactersPosted || charactersPosted === undefined && charactersDelivered === undefined) return;
          progress = { charactersPosted, charactersDelivered };
        };
        return finish;
      } catch (error) { await finish(); throw error; }
    },
  });
}
