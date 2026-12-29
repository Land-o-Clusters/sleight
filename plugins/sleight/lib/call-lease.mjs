// Glide's side of the input lease (docs/design/input-lease.md): a call keeps the windows it uses for as long as it
// runs, as the relay's heartbeat does on the ChatGPT engine path. Input asks `use` before it is sent, and that checks
// the time left and that nobody has replaced the lease file. The file is renewed at most once at the start of a call, then every
// five seconds. A lease that ran out is taken back when nobody else has the window, and otherwise the refusal names the
// holder. An ended call renews nothing.
import { LEASE_MS, leaseKey } from './input-lease.mjs';

export const HEARTBEAT_MS = 5000;
// With less than this left, a call renews before its first input. Two missed heartbeats still fit in it.
const SPARE_MS = 2 * HEARTBEAT_MS;
// If the lock never comes free, input may go out on a lease with at least this much left.
const LAST_MS = 1000;
// Another session's transaction holds the shared file lock for about a millisecond. That is no reason to refuse.
const BUSY_TRIES = 10, BUSY_WAIT_MS = 2;
export const LEASE_LOST = 'Input lease: another session used this window while this call was stopped or asleep. Read the window again before acting.';
const LEASE_OVER = 'Input lease: this call was stopped.';
const pause = new Int32Array(new SharedArrayBuffer(4));

export function createCallLease(lease) {
  const now = () => (lease.clock ?? lease.now ?? Date.now)();
  const left = row => row ? row.until - now() : 0;
  const untouched = key => lease.untouched?.(key) ?? true;
  // release() gathers its errors.
  const isBusy = error => Boolean(error.leaseBusy || error.errors?.length && error.errors.every(inner => inner.leaseBusy));
  const held = new Map(); // lease key -> { target, scope, until, token }
  const calls = new Map(); // call -> { active, keys: Map(lease key -> the token this call started with) }
  let timer, reserved;

  function patiently(operation) {
    for (let tries = 1; ; tries++) {
      try { return operation(); }
      catch (error) {
        if (!isBusy(error) || tries === BUSY_TRIES) throw error;
        Atomics.wait(pause, 0, 0, BUSY_WAIT_MS);
      }
    }
  }
  function record(key, target, scope, at) {
    const row = { target, scope, until: at + LEASE_MS, token: lease.grant?.(key)?.token };
    held.set(key, row);
    return row;
  }
  // Renews the lease, or takes it back if it ran out and nobody else has it.
  function keep(key, target, scope = 'window', renew = () => lease.renew([key])) {
    const at = now(), row = held.get(key), lapsed = row && row.until <= at;
    let refused;
    if (!lapsed) try { patiently(renew); }
    catch (error) { if (isBusy(error)) throw error; refused = error; }
    if (lapsed || refused) patiently(() => lease.acquire(target, scope));
    // The store called a lease lost that had time left here. Ask it again before trusting the new one.
    if (refused) patiently(renew);
    return record(key, target, scope, at);
  }
  function stop() { clearInterval(timer); timer = undefined; }
  function beat() {
    const wanted = new Set();
    for (const [call, { active, keys }] of calls) {
      if (!active()) calls.delete(call);
      else for (const key of keys.keys()) wanted.add(key);
    }
    for (const key of wanted) {
      const row = held.get(key);
      // Lost: the call's next input asks the store again, and that refusal reaches Claude.
      if (row) try { keep(key, row.target, row.scope); } catch (error) { if (!isBusy(error)) row.until = -Infinity; }
    }
    if (!calls.size) stop();
  }
  // A call whose turn has ended, or whose app was taken away, takes and sends nothing more.
  function open(call) { if (calls.get(call)?.over) throw Error(LEASE_OVER); }
  function join(call, active, key, token) {
    if (call === undefined) return;
    if (!calls.has(call)) calls.set(call, { active, keys: new Map() });
    calls.get(call).keys.set(key, token);
    if (!timer) { timer = setInterval(beat, HEARTBEAT_MS); timer.unref?.(); }
  }

  // Before input. A call that lost the window to someone else for a while stays refused until Claude reads again.
  function use(call, active, key, target) {
    open(call);
    let row = held.get(key);
    if (left(row) < SPARE_MS || !untouched(key)) {
      try { row = keep(key, target, row?.scope); }
      // Waiting for the lock took time as well, so this asks what is left now.
      catch (error) { if (!isBusy(error) || left(row) < LAST_MS || !untouched(key)) throw error; }
    }
    const started = calls.get(call)?.keys;
    if (!started?.has(key)) join(call, active, key, row.token);
    else if (started.get(key) !== row.token) throw Error(LEASE_LOST);
  }

  // A new hold: getApp, a launch, a selection. The store decides, whatever is remembered here.
  function take(call, active, target, scope = 'window') {
    open(call);
    const at = now(), key = patiently(() => lease.acquire(target, scope));
    join(call, active, key, record(key, target, scope, at).token);
    return key;
  }
  // Without keys everything goes: the turn or the session ended. `over` says the same of the calls that used these.
  function forget(keys, over = !keys) {
    if (over) for (const entry of calls.values()) if (!keys || keys.some(key => entry.keys.has(key))) entry.over = true;
    for (const key of keys ?? [...held.keys()]) {
      if (reserved === key) reserved = undefined;
      held.delete(key);
      for (const { keys: used } of calls.values()) used.delete(key);
    }
  }
  // A lock that is busy for a moment must not leave a window reserved for half a minute.
  function release(keys) { return patiently(() => keys ? lease.release(keys) : lease.release()); }
  function settle() {
    const key = reserved;
    if (!key) return;
    forget([key]);
    try { release([key]); } catch { /* It expires by itself, and the next reservation asks the store. */ }
  }

  return {
    take,
    // select_window and open_file can raise any window of an app, and so move another session's keys. They reserve the
    // whole app first, and `settle` lets go once the window they end up with has its own lease, or nothing came of it.
    // They ask before the approval card and again after it. Nothing has been sent by then, so an app that another session
    // used and left during the wait is taken back like any other.
    reserve(call, active, appId) {
      const target = { appId }, key = leaseKey(target, 'app');
      if (reserved === key && held.has(key)) { join(call, active, key, keep(key, target, 'app').token); return; }
      settle();
      reserved = take(call, active, target, 'app');
    },
    settle,
    release,
    use,
    // The same, for every window a local tool holds. Its steps ask before each request to the helper.
    recheck(call) {
      if (call !== undefined && !calls.has(call)) throw Error(LEASE_OVER);
      open(call);
      for (const key of calls.get(call)?.keys.keys() ?? []) use(call, undefined, key, held.get(key).target);
    },
    // The call has read the window, so what it holds now is what it saw.
    seen(call, active, key) {
      const row = held.get(key);
      if (row) join(call, active, key, row.token);
    },
    keep,
    // A local tool is known from its start, so a turn that ends before it holds anything still ends it.
    begin(call, active) { calls.set(call, { active, keys: new Map() }); },
    end(call) {
      calls.delete(call);
      if (!calls.size) stop();
    },
    // The leases themselves are being released. Nothing here may take them back.
    forget,
  };
}
