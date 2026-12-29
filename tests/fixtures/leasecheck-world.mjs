// The outside of the input lease, for tests/leasecheck.test.mjs: virtual clocks, a shared lease directory, fake apps and
// the people and machines around them. Three worlds drive shipped code over it:
//   glide - 2.0's default. Per session: runOwnRuntime (relay, REPL client, safety, lease) and the driver client. The
//           helper process, the Stop control's window and the REPL worker's evaluator are fakes.
//   relay - the ChatGPT engine path. Per session: createRelay with an InputLease, and a fake engine.
//   store - InputLease alone, three sessions, all three scopes.
// The world keeps its own account of who should hold what, from docs/design/input-lease.md ("Actions renew at
// admission, every five seconds while running, and on completion. Without renewal the lease expires after 30 seconds.
// Turn end and normal process exit remove owned JSON files. Abrupt crashes leave files that expire.") and judges the
// product against that account and the lease files, never against the product's own memory.
import { PassThrough, Writable } from 'node:stream';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runOwnRuntime } from '../../plugins/sleight/lib/runtime-select.mjs';
import { createRelay } from '../../plugins/sleight/lib/relay.mjs';
import { createDocumentationTrust } from '../../plugins/sleight/lib/canonical-documentation.mjs';
import { InputLease, leaseKey } from '../../plugins/sleight/lib/input-lease.mjs';
import { prepareMacInputRegistrar } from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { macDriverBuildInfo } from '../../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { localToolChangesInput } from '../../plugins/sleight/lib/mac-driver/input-ticket.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { PreapprovedApps } from '../../plugins/sleight/lib/preapproved.mjs';
import { createPanel } from './stopcheck-world.mjs';
import { MOD_META } from './mod-attribution.mjs';

// ---- clocks --------------------------------------------------------------------------------------------------------
// Timers are virtual. `boot` is the clock leases go by: the timers' time plus time asleep (libuv's timers don't run
// while the Mac sleeps). `wall` is the Mac's clock, which a person or a time server can set as well. A wait for the lease
// lock goes to `onWait` and takes no real time.
const POLL_MS = 20;
export function installClock() {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  const wait = Atomics.wait;
  const timers = new Map();
  let now = 0, next = 0, slept = 0, skew = 0;
  const add = (fn, ms, args, every) => {
    const timer = { id: ++next, at: now + Math.max(0, Number(ms) || 0), ms, fn, args, every,
      ref() { return this; }, unref() { return this; }, hasRef() { return true; },
      refresh() { this.at = now + this.ms; timers.set(this.id, this); return this; },
      [Symbol.toPrimitive]() { return this.id; } };
    timers.set(timer.id, timer);
    return timer;
  };
  const drop = timer => { if (timer !== undefined && timer !== null) timers.delete(typeof timer === 'object' ? timer.id : timer); };
  globalThis.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  globalThis.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  globalThis.clearTimeout = drop;
  globalThis.clearInterval = drop;
  const START = 1_800_000_000_000;
  const clock = {
    onWait: undefined,
    boot: () => 1e6 + now + slept,
    wall: () => START + now + slept + skew,
    elapsed: () => now,
    sleep(ms) { slept += ms; },
    set(ms) { skew += ms; },
    // Moves time forward, firing due timers in order and letting their promises run between them. The driver client asks
    // every 20 ms whether an input in flight may go on. Those polls run once after each other timer and once at the end,
    // because nothing changes in between.
    async advance(ms) {
      const target = now + ms;
      const poll = async () => {
        const due = [...timers.values()].filter(timer => timer.ms === POLL_MS && timer.at <= now);
        for (const timer of due) if (timers.delete(timer.id)) timer.fn(...timer.args);
        if (due.length) await settle();
      };
      for (let fired = 0; fired < 200; fired++) {
        let first;
        for (const timer of timers.values()) if (timer.ms !== POLL_MS && timer.at <= target && (!first || timer.at < first.at || timer.at === first.at && timer.id < first.id)) first = timer;
        if (!first) break;
        now = first.at;
        if (first.every) first.at = now + Math.max(1, first.ms); else timers.delete(first.id);
        first.fn(...first.args);
        await settle();
        await poll();
      }
      now = target;
      await poll();
      await settle();
    },
    // The product waits on short timers of its own (a read after typing). Fire them until `done`, within `limit`.
    async until(done, limit = 8000) {
      const target = now + limit;
      await settle();
      while (!done() && now < target) {
        let first;
        for (const timer of timers.values()) if (timer.at <= target && (!first || timer.at < first.at)) first = timer;
        if (!first) break;
        await clock.advance(first.at - now);
      }
    },
    reset() { timers.clear(); now = 0; next = 0; slept = 0; skew = 0; clock.onWait = undefined; },
    restore() { Object.assign(globalThis, real); Atomics.wait = wait; },
  };
  Atomics.wait = () => { slept += 2; clock.onWait?.(); return 'timed-out'; };
  return clock;
}

let activity = 0;
const moved = () => { activity++; };
// Runs promise and stream callbacks until three turns of the event loop pass with nothing new.
export async function settle() {
  for (let last = -1, quiet = 0, turns = 0; quiet < 3; turns++) {
    if (turns > 500) throw Error('leasecheck: the product never went quiet');
    await new Promise(resolve => setImmediate(resolve));
    if (activity === last) quiet++; else { quiet = 0; last = activity; }
  }
}

// ---- apps and the lease directory ----------------------------------------------------------------------------------
export const APPS = Object.freeze({
  TextEdit: Object.freeze({ app: 'TextEdit', bundleId: 'com.apple.TextEdit', windowId: '101', pid: 120, processStart: '100.25' }),
  // A second window of the same app.
  TextEdit2: Object.freeze({ app: 'TextEdit', bundleId: 'com.apple.TextEdit', windowId: '102', pid: 120, processStart: '100.25' }),
  Notes: Object.freeze({ app: 'Notes', bundleId: 'com.apple.Notes', windowId: '202', pid: 130, processStart: '100.50' }),
});
const windowOf = name => ({ ...APPS[name], title: 'Draft', identityVerified: true, onScreen: true, windowSubrole: 'AXStandardWindow', minimized: false,
  bounds: { x: 0, y: 0, width: 800, height: 600 } });
const appNamed = value => Object.keys(APPS).find(name => APPS[name].bundleId === value || name === value || APPS[name].windowId === String(value));
const LEASE_MS = 30000;
const LEASE_TEXT = /Input lease|LEASE_REFUSED/;
const windowsOf = app => Object.keys(APPS).filter(name => APPS[name].bundleId === APPS[app].bundleId);
const heldBy = text => text.match(/held by (\w+);/)?.[1];

export function readRecords(directory) {
  let names = [];
  try { names = readdirSync(directory).filter(name => name.endsWith('.json')).sort(); }
  catch { return []; }
  return names.map(name => ({ name, ...JSON.parse(readFileSync(join(directory, name), 'utf8')) }));
}

// ---- what every world shares ---------------------------------------------------------------------------------------
// One desk: the directory every session's lease lives in, the processes that are alive, and the account.
function createDesk({ clock, scratch, names }) {
  const directory = mkdtempSync(join(scratch, 'lease-'));
  const alive = new Set(), violations = [];
  const desk = {
    clock, directory, violations,
    sessions: Object.fromEntries(names.map((name, i) => [name, { name, pid: 1000 + i, ended: false, crashed: false, closed: false,
      stopped: false, reused: false, goneAt: undefined,
      // contact: when the design counts the lease as last renewed. read: the last call that succeeded on the app.
      contact: {}, read: {}, expired: {}, handle: {}, flight: undefined }])),
    alive,
    processInfo: pid => alive.has(pid) ? { pid } : null,
    violate(rule, detail, session, app, when = desk.circumstances(session, app)) {
      violations.push({ rule, detail, when });
    },
    // What was going on, so a known finding can be told apart from another fault under the same rule.
    circumstances(session, app) {
      const s = desk.sessions[session];
      if (!s || !app) return [];
      const last = s.read[app];
      return [(s.expired[app] || last !== undefined && clock.boot() - last >= LEASE_MS) && 'no-read-for-30s',
        s.outlived === app && 'after-a-long-call'].filter(Boolean);
    },
    // The design's answer to "does this session hold this app now".
    holds(session, app) {
      const s = desk.sessions[session];
      if (s.crashed || s.closed) return false;
      // A selection, an open or a drag reserves the whole app while it waits to be sent.
      if (s.pending && !s.pending.slept && s.pending.reserves && APPS[s.pending.app].bundleId === APPS[app].bundleId) return true;
      // A call that slept past its lease holds nothing until it has asked again.
      if (s.flight?.app === app && !s.flight.cut && !s.flight.slept) return true;
      return s.contact[app] !== undefined && clock.boot() - s.contact[app] < LEASE_MS;
    },
    // `whole`: a selection or an open can raise any window of the app, so every one of them counts.
    others: (session, app, whole = false) => Object.keys(desk.sessions).filter(name => name !== session &&
      (whole ? windowsOf(app) : [app]).some(window => desk.holds(name, window))),
    contacted(session, app) {
      const s = desk.sessions[session];
      s.ended = false;
      s.contact[app] = clock.boot();
      delete s.expired[app];
      // Someone else gets a window only when the last holder's time ran out. A clock set back later doesn't undo that.
      for (const other of Object.values(desk.sessions)) if (other !== s && other.contact[app] !== undefined && !desk.holds(other.name, app)) {
        delete other.contact[app];
        other.expired[app] = true;
        if (other.flight?.app === app) other.flight.lost = s.name;
      }
    },
    succeeded(session, app) { desk.contacted(session, app); desk.sessions[session].read[app] = clock.boot(); },
    released(session) {
      const s = desk.sessions[session];
      s.read = {}; s.expired = {}; s.ended = true;
      // With the leases busy throughout, nothing can be let go of, and the files run out by themselves.
      if (!desk.contended) s.contact = {};
      if (s.flight) s.flight.cut = true;
      if (s.pending) s.pending.slept = true;
    },
    // A lease file of this session covering the app, unexpired: what another session would see.
    record(session, app) {
      return desk.live(app).find(r => r.holder === session);
    },
    // Every live lease file that covers this window, whoever wrote it.
    live(app, whole = false) {
      return readRecords(directory).filter(r => r.until > clock.boot() && (r.scope === 'desktop' || r.window.appId === APPS[app].bundleId &&
        (whole || r.scope === 'app' || r.window.url || JSON.parse(r.window.title)[0] === APPS[app].windowId)));
    },
    gone: name => name === 'ghost' ? !desk.ghost?.reused : !!desk.sessions[name]?.crashed && !desk.sessions[name].reused,
    // An input is about to reach the app.
    input(session, app, whole = false) {
      const s = desk.sessions[session];
      // By the account, and by what the lease files say at the moment it is sent.
      const others = [...new Set([...desk.others(session, app, whole), ...desk.live(app, whole).map(r => r.holder).filter(name => name !== session && !desk.gone(name))])];
      if (others.length) desk.violate('two-holders', `${session} typed into ${app} while ${others.join()} held it`, session, app,
        [...new Set([session, ...others].flatMap(name => desk.circumstances(name, app)))]);
      if (!desk.record(session, app)) desk.violate('input-without-lease', `${session} typed into ${app} with no live lease of its own`, session, app);
      if (s.stopped) desk.violate('input-after-stop', `${session} typed into ${app} after the person pressed Stop`, session, app);
    },
    // A call ended. `text` is what Claude was told; `when` is what was going on before the call's end renewed anything.
    answered(session, app, refused, text, when, whole = false) {
      // The engine's guard also stops a call whose window is no longer the leased one; that is not a lost lease.
      // After such a stop the relay asks for a full read first ("Missing target identity").
      if (!refused || !LEASE_TEXT.test(text) || /app changed|window changed|Missing target identity/i.test(text)) return;
      // Another process had the database locked for longer than a call waits.
      if (/updating sleight's leases/.test(text)) {
        if (!desk.contended) desk.violate('refused-though-free', `${session} was told the leases are busy, and nobody was in them`, session, app);
        return;
      }
      const s = desk.sessions[session], holder = heldBy(text);
      const report = (rule, detail) => desk.violate(rule, detail, session, app, [...when,
        ...readRecords(directory).some(r => r.holder === holder && r.scope === 'app') ? ['holder-has-a-select-lease'] : []]);
      if (holder) {
        const h = desk.sessions[holder], holds = (whole ? windowsOf(app) : [app]).some(window => desk.holds(holder, window));
        const age = h?.goneAt === undefined ? 0 : clock.boot() - h.goneAt;
        if (h && (h.closed || h.ended && !holds && !h.crashed || h.crashed && (!h.reused || age >= LEASE_MS)))
          report('finished-blocks', `${session} was refused ${app} because of ${holder}, which had ${h.crashed ? 'died' : h.closed ? 'closed' : 'ended its turn'}`);
        else if (holder === 'ghost') {
          if (desk.ghost === undefined || !desk.ghost.reused || clock.boot() - desk.ghost.at >= LEASE_MS)
            report('finished-blocks', `${session} was refused ${app} because of a dead process's file`);
        } else if (!h || holder === session || !holds && !h.crashed)
          report('wrong-holder-named', `${session} was told ${holder} holds ${app}; holders: ${desk.others(session, app, whole).join() || 'none'}`);
        return;
      }
      if (desk.others(session, app, whole).length) return;
      if (desk.holds(session, app)) report('holder-refused', `${session} holds ${app} and was refused: ${text.slice(0, 120)}`);
      else if (s.handle[app] && !s.ended && !s.stopped)
        report('refused-though-free', `nobody else holds ${app}, and ${session} was refused: ${text.slice(0, 120)}`);
    },
    // A file left by a process that died before this run.
    plantGhost(app, reused) {
      const window = { appId: APPS[app].bundleId, title: JSON.stringify([APPS[app].windowId, APPS[app].pid, APPS[app].processStart]), url: null };
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, leaseKey(window) + '.json'), JSON.stringify({ holder: 'ghost', token: 'ghost', scope: 'window',
        window, expires: clock.wall() + LEASE_MS, boot: 'this boot', until: clock.boot() + LEASE_MS, ownerProcess: { pid: 999, processStart: 'x' } }));
      if (reused) alive.add(999);
      desk.ghost = { at: clock.boot(), reused };
    },
    // For a replay: each lease file with its seconds left, and the last thing each session was told.
    told: () => [readRecords(directory).map(r => `${r.holder} ${r.window.appId.replace("com.apple.", "")} ${r.scope} ${r.window.title} ${Math.round((r.until - clock.boot()) / 1000)}s`).join(', ') || 'no lease files',
      ...Object.values(desk.sessions).filter(s => s.last).map(s => `${s.name}: ${s.last}`)].join('  |  '),
    // The state a session's files and account are in, with times measured from now.
    observe() {
      const rel = t => t === undefined ? '' : Math.max(-60000, Math.min(60000, t - clock.boot()));
      return [readRecords(directory).map(r => [r.holder, r.window.appId.slice(10), r.scope, r.window.title, rel(r.until), rel(r.expires - clock.wall() + clock.boot())]),
        Object.values(desk.sessions).map(s => [s.ended, s.crashed, s.closed, s.stopped, s.reused, !!s.slow, s.pending && [s.pending.kind, !!s.pending.slept], Object.keys(s.handle),
          Object.entries(s.contact).map(([a, t]) => [a, rel(t)]), Object.entries(s.read).map(([a, t]) => [a, rel(t)]),
          Object.keys(s.expired),
          s.flight && [s.flight.app, !!s.flight.cut, !!s.flight.slept, !!s.flight.atHelper, s.flight.lost, rel(s.flight.at)]]),
        desk.contended,
        desk.ghost && [desk.ghost.reused, rel(desk.ghost.at)]];
    },
  };
  return desk;
}

const clockEvents = ['wait', 'sleep', 'back', 'ahead', 'lock'];
async function clockEvent(desk, event) {
  const { clock } = desk;
  if (event === 'wait') {
    // An input in flight asks again within 20 ms of a wake (driver-client.mjs), so long before this ends.
    for (const wake of desk.wakes ?? []) await wake();
    await clock.advance(21000);
  } else if (event === 'sleep') { clock.sleep(3600000); await clock.advance(1); }
  else if (event === 'back') { clock.set(-3600000); await clock.advance(1); }
  else if (event === 'ahead') { clock.set(3600000); await clock.advance(1); }
  else if (event === 'lock') { desk.lock?.(); return true; }
  else return false;
  // Asleep past a lease's end: the design lets it expire, so a call that slept through it is excused.
  for (const s of Object.values(desk.sessions)) if (event === 'sleep') for (const call of [s.flight, s.pending]) if (call) call.slept = true;
  return true;
}

// Another process gets into the lease database just before the next call, and stays until that call has given up. While
// the call waits, the other session's turn comes: half a minute passes and it takes the window, if it is free by then.
function contention(desk, names) {
  let database;
  const open = () => { database.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE'); };
  desk.lock = () => {
    if (desk.contended || !readRecords(desk.directory).length) return;
    desk.contended = true;
    database = new DatabaseSync(join(desk.directory, '.coordinator.sqlite'));
    open();
    let waits = 0;
    desk.clock.onWait = () => {
      if (++waits !== 3) return;
      const held = desk.calling, other = names.find(name => name !== held?.name && !desk.sessions[name].crashed && !desk.sessions[name].closed);
      if (!held || !other) return;
      desk.clock.sleep(LEASE_MS);
      for (const s of Object.values(desk.sessions)) if (s.flight) s.flight.slept = true;
      database.exec('ROLLBACK');
      const a = APPS[held.app];
      try {
        desk.leases[other].acquire({ appId: a.bundleId, title: JSON.stringify([a.windowId, a.pid, a.processStart]), url: null });
        desk.contacted(other, held.app);
      } catch { /* someone still holds it */ }
      open();
    };
  };
  desk.unlock = () => {
    if (!desk.contended) return;
    desk.contended = false;
    desk.clock.onWait = undefined;
    try { database.exec('ROLLBACK'); } finally { database.close(); }
  };
}

// Rules that hold between events.
function between(desk) {
  for (const s of Object.values(desk.sessions)) {
    if (!s.flight || s.flight.cut || s.flight.slept || s.crashed || s.closed || !s.flight.atHelper) continue;
    if (!desk.record(s.name, s.flight.app))
      desk.violate('lapsed-during-call', `${s.name}'s call is still typing into ${s.flight.app} and its lease is gone`, s.name, s.flight.app);
  }
}

// ---- Glide ---------------------------------------------------------------------------------------------------------
const BUILD = macDriverBuildInfo().build;
const METHODS = [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool'];
const APPROVED = new PreapprovedApps({ version: 1, apps: [...new Set(Object.values(APPS).map(a => a.bundleId))].map(app => ({ app, riskLevel: 'low' })) });

// The native helper, behind the real driver client: a child process that reads request lines and answers them. A typing
// request stays open until the world answers it. `sent` lists the input that reached it, in order.
function fakeHelper(onInput, onSelect) {
  let reads = 0, opened, exit = () => {};
  const held = [], sent = [];
  const driver = { held, sent, exit: () => exit() };
  driver.spawn = ({ nonce }) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let alive = true, latched = false, protocol;
    const emit = value => { if (alive) { moved(); child.stdout.write(JSON.stringify(value) + '\n'); } };
    const frame = id => ({ protocol, platform: 'darwin', nonce, id });
    const reply = (id, result) => emit({ ...frame(id), ok: true, result });
    const refuse = (request, code, extra) => emit({ ...frame(request.id), ok: false, ...request.context ? { context: request.context } : {},
      error: { code, message: code, next: DRIVER_CODES[code].next, unhealthy: false, delivery: 'sent-unverified', retry: 'read-first', ...extra } });
    const notSent = { delivery: 'not-sent', retry: 'safe' };
    exit = () => {
      if (!alive) return;
      alive = false;
      held.length = 0;
      queueMicrotask(() => { moved(); child.emit('close', 0); });
    };
    child.kill = () => { exit(); return true; };
    child.stdin = new Writable({ write(bytes, _, done) {
      moved();
      const request = JSON.parse(bytes);
      done();
      if (!alive) return;
      protocol = request.protocol;
      const { id, control, method, params } = request;
      if (control && !method) {
        const stop = call => { held.splice(held.indexOf(call), 1); refuse(call.request, 'USER_STOPPED', control === 'cancel' ? {} : { stopRelease: 'posted' }); };
        if (control === 'cancel') held.filter(call => call.request.id === id).forEach(stop);
        else if (control === 'release' || control === 'stop') {
          latched = driver.released = true;
          queueMicrotask(() => { emit({ protocol, platform: 'darwin', nonce, control: 'released', release: 'posted' }); [...held].forEach(stop); });
        } else if (control === 'prompt') latched = false;
        else if (control === 'person-start') queueMicrotask(() => emit({ ...request, control: 'person-started' }));
        return;
      }
      queueMicrotask(() => answer(request));
    } });
    async function answer(request) {
      const { id, method, params } = request, [script, payload] = params?.args ?? [];
      if (method === 'ping') return reply(id, { protocol, apiVersion: 2, build: BUILD, personStart: true, methods: METHODS });
      if (method === 'inputGateState') return reply(id, { enabled: true });
      if (method === 'resolveApp') {
        const name = appNamed(params.selector?.windowId ?? params.selector) ?? 'TextEdit', a = APPS[name];
        // A test can let something else finish before this answer.
        const meanwhile = driver.onResolve?.();
        if (meanwhile) await meanwhile;
        const path = `/System/Applications/${a.app}.app`;
        return reply(id, { app: { id: a.bundleId, name: a.app, pid: a.pid, running: true, processStart: a.processStart, path,
          ...params.inspectGrant ? { identity: { bundleId: a.bundleId, path, executablePath: `${path}/Contents/MacOS/${a.app}`,
            codeIdentifier: a.bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } : {} },
          windows: [windowOf(name)] });
      }
      const name = appNamed(params.windowId ?? payload?.expectedAppId ?? payload?.app) ?? 'TextEdit';
      if (method === 'verifyWindowIdentity') { driver.onVerify?.(); return reply(id, { window: windowOf(name) }); }
      if (method === 'personState') return reply(id, { token: 'leasecheck', personTookOver: false, targetActive: false, touchEpoch: 1 });
      if (method === 'rendererRestore') return reply(id, { restored: true, token: params.args[0].lease.token });
      if (method === 'getAXState') return reply(id, { window: windowOf(name), readId: ++reads, truncated: false,
        text: `Window: "Draft", App: ${APPS[name].app}.\n0 standard window Draft${opened && name === 'TextEdit' ? `, URL: ${opened}` : ''}\n\t1 text area Value: ` });
      if (script === 'open-file-window.js' && payload.op !== 'open') return reply(id, { ok: true, matches: false });
      if (method === 'localTool' && !localToolChangesInput(params)) return reply(id, { ok: true });
      if (method !== 'localTool' && !DRIVER_ACTION_METHODS.includes(method)) throw Error('leasecheck: unexpected native request ' + method);
      // Everything from here on is input. A stopped helper, or one asked only to release, posts none.
      if (request.control === 'cancel-before-input') driver.released = true;
      if (latched || request.control === 'cancel-before-input') return refuse(request, 'USER_STOPPED', { ...notSent, retry: 'read-first', stopRelease: 'posted' });
      sent.push(method === 'localTool' ? script : method);
      if (method !== 'localTool') {
        held.push({ request, name, resolve: () => reply(id, { window: windowOf(name), delivery: 'sent-verified' }), refuse: (code, extra) => refuse(request, code, extra) });
        return onInput(name);
      }
      // Raising a window can move another session's keys, so a selection or an open counts as input to the whole app.
      if (['select-window.js', 'menubar.js'].includes(script)) onSelect(name, true);
      if (script === 'gxw1-text-move') {
        onSelect(appNamed(payload.source.windowId));
        return reply(id, { ok: true, path: 'accessibility', windowId: Number(payload.source.windowId), deliveryVerified: true });
      }
      if (script === 'open-file-window.js') {
        onSelect('TextEdit', true);
        opened = pathToFileURL(payload.path).href;
        return reply(id, { ok: true });
      }
      return reply(id, { ok: true, target: { app: APPS[name].app, appId: APPS[name].bundleId, title: 'Draft' },
        identity: { pid: APPS[name].pid, processStart: APPS[name].processStart, windowNumber: Number(APPS[name].windowId) } });
    }
    return child;
  };
  return driver;
}

// The REPL worker's side of repl/client.mjs: run one statement, ask the parent for each driver call, read the window
// again at the end of a cell that acted (repl/worker.mjs finishCell), and answer. The parent's code is all real.
function fakeWorker() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.connected = true;
  const handles = {}, waiting = new Map();
  let current, next = 0;
  const send = message => queueMicrotask(() => { moved(); if (child.connected) child.emit('message', message); });
  const ask = (method, params, extra = {}) => new Promise(resolve => {
    const id = ++next;
    waiting.set(id, resolve);
    send({ type: 'driver', id, cell: current, method, params, ...extra });
  });
  const problem = error => ({ isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] });
  async function run(code) {
    const acquire = code.match(/(\w+)\s*=\s*await\s+cua\.getApp\((?:"([\w.]+)"|\{.*?"windowId":\s*"102".*?\})\)/);
    if (acquire) {
      const reply = await ask('getApp', { selector: !acquire[2] ? { windowId: APPS.TextEdit2.windowId } : acquire[2] });
      if (reply.error) return problem(reply.error);
      handles[acquire[1]] = { windowId: reply.result.window.windowId, processStart: reply.result.window.processStart };
      return { isError: false, content: [{ type: 'text', text: 'acquired' }] };
    }
    const act = code.match(/(\w+)\.(typeText|getAXState)\(/);
    if (!act || !handles[act[1]]) return problem({ code: 'ReferenceError', message: 'no handle' });
    const [, handle, method] = act, binding = handles[handle];
    const reply = await ask(method, method === 'typeText' ? { ...binding, args: ['x'] } : { ...binding },
      method === 'getAXState' ? { emitsText: true } : {});
    let failed = reply.error;
    if (method === 'typeText' && (!failed || failed.delivery !== 'not-sent')) {
      const after = await ask('getAXState', { ...binding }, { postRead: true, cellEndRead: true, emitsText: true });
      failed ??= after.error;
    }
    return failed ? problem(failed) : { isError: false, content: [{ type: 'text', text: 'done' }] };
  }
  child.send = (message, done) => {
    queueMicrotask(async () => {
      moved();
      if (message.type === 'evaluate') {
        current = message.id;
        send({ type: 'started', id: current });
        send({ type: 'result', id: current, result: await run(message.code) });
      } else if (message.type === 'driver-result') { waiting.get(message.id)?.(message); waiting.delete(message.id); }
      else if (message.type === 'cancel') { send({ type: 'cancelled', id: message.id }); }
    });
    done?.();
    return true;
  };
  child.kill = () => { child.connected = false; queueMicrotask(() => { moved(); child.emit('close', 0); }); return true; };
  return child;
}

const textOf = message => (message.result?.content ?? []).map(row => row.text ?? '').join(' ') + (message.error?.message ?? '');

// What a refusal said, without the action ledger in front of it.
const told = text => (text.match(/(Input lease|LEASE_REFUSED|REPL_TIMEOUT|USER_STOPPED|PERSON_TOOK_OVER)[^|]*/)?.[0] ?? text)
  .replace(/[0-9a-f]{8,}/g, '#').slice(0, 300);

// A JSON-RPC client over the streams a session was given.
function client(input, output) {
  const replies = new Map();
  let buffer = '', serial = 0;
  output.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      moved();
      if (message.method) continue;
      replies.get(message.id)?.(message);
      replies.delete(message.id);
    }
  });
  return (method, params, onReply) => {
    const id = ++serial;
    if (onReply) replies.set(id, onReply);
    moved();
    input.write(JSON.stringify({ jsonrpc: '2.0', ...onReply ? { id } : {}, method, params }) + '\n');
    return id;
  };
}

function sessionLease(desk, session) {
  const s = desk.sessions[session];
  desk.alive.add(s.pid);
  return new InputLease({ directory: desk.directory, holder: session, now: desk.clock.wall, clock: desk.clock.boot, boot: 'this boot',
    ownerProcess: { pid: s.pid, processStart: '1' }, processInfo: desk.processInfo });
}

async function glideSession(desk, name) {
  const s = desk.sessions[name];
  const lease = sessionLease(desk, name);
  const panel = createPanel();
  const driver = fakeHelper(app => {
    desk.input(name, app);
    if (!s.flight) return;
    s.flight.atHelper = true;
    if (s.flight.slept) wentOn(s.flight);
  }, (app, whole) => desk.input(name, app, whole));
  (desk.leases ??= {})[name] = lease;
  // A call that slept goes on, so it has its window back. Not if somebody else used it in between.
  const wentOn = flight => {
    flight.slept = false;
    if (flight.lost) desk.violate('continued-over-another', `${name} went on typing into ${flight.app} after ${flight.lost} had used it`, name, flight.app);
    else desk.contacted(name, flight.app);
  };
  const wake = async () => {
    const { flight } = s;
    if (s.crashed || s.closed || !flight?.slept || !driver.held.length) return;
    await desk.clock.advance(POLL_MS);
    if (!driver.held.length || s.flight !== flight) return;
    wentOn(flight);
  };
  (desk.wakes ??= []).push(wake);
  const input = new PassThrough(), output = new PassThrough();
  // The launcher's host object, with the same stop-control forwarding (runtime-select.mjs, createOwnRuntimeHost).
  let stopInput;
  const real = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build: BUILD, spawn: driver.spawn }),
    stopControl: { begin: (params, press) => stopInput(params, press) } });
  const inputRegistrar = await prepareMacInputRegistrar(real, BUILD);
  const runtimeHost = { driver: real, startup: new AbortController(), children: new Set(), setStopInput: value => { stopInput = value; } };
  const runtime = await runOwnRuntime({ input, output, signals: new EventEmitter(), runtimeHost, inputRegistrar, lease,
    leaseDirectory: desk.directory, browserLookup: async () => ({ ok: true, ids: ['com.apple.Safari'] }),
    paymentCardFactory: () => ({ ask: async () => undefined, close() {} }),
    policy: () => ({ allow: true }), ancestry: () => [{ pid: 500, path: '/fixture/Host' }], targetParents: () => [1],
    ownHostPid: () => false, permissions: { app() {}, page() {}, sitesLimited: () => false },
    approvalStorage: { load: () => APPROVED, live: () => ({ list: () => APPROVED.list(), allows: (...a) => APPROVED.allows(...a),
      add() {}, launchTeam: app => APPROVED.launchTeam(app), unbound: app => APPROVED.unbound(app) }), add() {} },
    grantAudit: () => {}, ask: Object.assign(async () => 'accept', { allowsAlways: true }),
    replOptions: { environment: () => ({}), spawn: () => fakeWorker(),
      // The worker is a stand-in, so this Node's own flags don't matter.
      selectNode: () => ({ flags: new Set(['--permission', '--allow-net']), execPath: process.execPath }) },
    relayOptions: { idleTurnEndMs: 0, runtimeHandClient: panel.client, webBrowser: () => false } });
  const send = client(input, output);
  send('initialize', { clientInfo: { name: 'claude-code', version: 'leasecheck' }, capabilities: {} }, () => {});
  await settle();
  const tool = (toolName, args, onReply, meta) => send('tools/call', { name: toolName, arguments: args, ...meta ? { _meta: meta } : {} }, onReply);
  const turn = args => tool('turn_ended', args, () => {}, MOD_META);

  // One call of Claude's that names an app, with what the account makes of its answer.
  function call(app, kind, toolName, args) {
    const flight = { app, kind, at: desk.clock.boot(), held: desk.holds(name, app), get reserves() { return ['select', 'open', 'drag', 'menu'].includes(kind) && !!panel.opening(); } };
    // A new call means a new turn, whatever it is told.
    s.ended = false;
    desk.calling = { name, app };
    const whole = ['select', 'open', 'menu'].includes(kind);
    // A call that needs no typing is pending only until it is answered.
    if (kind === 'type') s.flight = flight;
    else s.pending = flight;
    tool(toolName, args, message => {
      const text = textOf(message), refused = !!message.error || !!message.result?.isError;
      if (s.flight === flight) s.flight = undefined;
      if (s.pending === flight) s.pending = undefined;
      if (s.crashed) return;
      const when = desk.circumstances(name, app);
      if (!refused && !flight.cut) {
        desk.succeeded(name, app);
        if (kind === 'take') s.handle[app] = true;
      } else if (flight.held && flight.atHelper && !flight.cut && !flight.slept && !desk.others(name, app).length) {
        // A call that held, typed and then failed still completed: the design renews its lease then.
        desk.contacted(name, app);
      }
      if (kind === 'type') s.outlived = desk.clock.boot() - flight.at >= LEASE_MS ? app : undefined;
      else if (kind === 'take' && !refused) s.outlived = undefined;
      s.last = refused ? told(text) : 'ok';
      // A call that slept past its lease is allowed to lose it.
      if (!flight.slept) desk.answered(name, app, refused, text, when, whole || kind === 'drag');
    });
  }
  const handle = app => ({ Notes: 'notes', TextEdit2: 'second' })[app] ?? 'app';
  const session = {
    name, runtime,
    enabled() {
      if (s.crashed || s.closed) return [];
      const events = ['crash', 'close', 'esc', 'stop', 'restart'];
      if (s.stopped) events.push('msg');
      // The Stop control has to answer before any input goes out. `slow` makes it late for the next one.
      if (panel.opening()) events.push('ready', 'over');
      if (s.flight || s.pending) { if (driver.held.length) { events.push('done', 'touch', 'fail'); if (s.flight?.slept) events.push('wake'); } }
      else {
        events.push('end');
        if (!s.slow) events.push('slow');
        events.push('take', 'take2', 'takeN', 'select', 'selectN', 'open');
        if (s.handle.TextEdit) events.push('read', 'type', 'drag', 'menu');
        if (s.handle.TextEdit2) events.push('type2');
        if (s.handle.Notes) events.push('typeN');
      }
      return events;
    },
    apply(event) {
      if (event === 'wake') return wake();
      if (event === 'slow') { s.slow = true; panel.mode = 'slow-open'; }
      else if (event === 'ready') { s.slow = false; panel.opening()?.ready(); return desk.clock.until(() => driver.held.length || !s.flight && !s.pending); }
      else if (['take', 'take2', 'takeN'].includes(event)) {
        const app = { take: 'TextEdit', take2: 'TextEdit2', takeN: 'Notes' }[event];
        const selector = app === 'TextEdit2' ? '{"app":"com.apple.TextEdit","windowId":"102"}' : `"${app}"`;
        call(app, 'take', 'js', { code: `let ${handle(app)} = await cua.getApp(${selector})` });
      } else if (event === 'read') call('TextEdit', 'read', 'js', { code: 'await app.getAXState()' });
      else if (['type', 'type2', 'typeN'].includes(event)) {
        const app = { type: 'TextEdit', type2: 'TextEdit2', typeN: 'Notes' }[event];
        call(app, 'type', 'js', { code: `await ${handle(app)}.typeText("x")` });
      } else if (event === 'drag') call('TextEdit', 'drag', 'drag', { app: 'TextEdit', windowId: 101, from: 'the current text selection', to: 'end of line 1' });
      else if (event === 'menu') call('TextEdit', 'menu', 'menu_bar', { op: 'open', app: 'TextEdit' });
      else if (event === 'select') call('TextEdit', 'select', 'select_window', { app: 'TextEdit', title: 'Draft' });
      else if (event === 'open') call('TextEdit', 'open', 'open_file', { app: 'TextEdit', path: desk.file });
      else if (event === 'selectN') call('Notes', 'select', 'select_window', { app: 'Notes', title: 'Draft' });
      else if (event === 'done') { driver.held.shift()?.resolve(); return desk.clock.until(() => !s.flight); }
      else if (event === 'touch') { if (s.flight) s.flight.cut = true; driver.held.shift()?.refuse('PERSON_TOOK_OVER'); return desk.clock.until(() => !s.flight); }
      else if (event === 'fail') {
        driver.held.shift()?.refuse('DEADLINE_EXCEEDED', { unhealthy: true });
        driver.exit();
        s.handle = {};
      } else if (event === 'restart') { if (s.flight) s.flight.cut = true; driver.exit(); s.handle = {}; }
      // A turn's end, an Escape and a Stop all let go of the session's leases and handles.
      else if (['end', 'over'].includes(event)) {
        desk.calling = undefined; desk.released(name); s.handle = {}; turn({ hook_event_name: 'Stop' });
        // With a call still open, the renderer cleanup comes first, for up to 2 s.
        if (event === 'over') return desk.clock.until(() => !readRecords(desk.directory).some(record => record.holder === name), 3000);
      }
      else if (event === 'esc' || event === 'stop') {
        desk.calling = undefined; desk.released(name); s.handle = {};
        if (event === 'stop') s.stopped = true;
        turn({ hook_event_name: 'Interrupt', ...event === 'stop' ? { sleight_stop: true } : {} });
      } else if (event === 'msg') { s.stopped = false; turn({ sleight_person_prompt: 'composer' }); }
      else if (event === 'crash') { s.crashed = true; s.goneAt = desk.clock.boot(); desk.alive.delete(s.pid); lease.transact = () => { throw Error('leasecheck: this process is dead'); }; }
      else if (event === 'close') {
        desk.released(name); s.closed = true; s.goneAt = desk.clock.boot();
        return runtime.close().then(() => { desk.alive.delete(s.pid); moved(); }, () => moved());
      }
    },
    driver, get safety() { return runtime.runtime.safety; }, waiting: () => !!panel.opening(),
    // The Stop control is prompt from here on.
    prompt() { s.slow = false; panel.mode = 'fast'; },
    async dispose() {
      panel.opening()?.ready();
      driver.exit();
      await runtime.close().catch(() => {});
      input.destroy(); output.destroy();
    },
  };
  return session;
}

// ---- ChatGPT engine path -------------------------------------------------------------------------------------------
const headerOf = app => `Window: "Draft", App: ${app}\nURL: file:///tmp/leasecheck-${app}.txt`;
const engineResult = (id, app) => ({ jsonrpc: '2.0', id, result: {
  content: [{ type: 'text', text: headerOf(app) }],
  _meta: { 'codex/toolSurface': { app: { appId: APPS[app].bundleId } } } } });

// The engine's JavaScript kernel: the forwarded code, with the relay's guard in it, against fake app handles.
function engineKernel(desk, type) {
  const out = [];
  const handle = app => ({
    getAXState: async () => headerOf(app) + '\n0 standard window Draft\n\t1 text area Value: ',
    typeText: async () => { await type(app); },
  });
  const wall = desk.clock.wall;
  // The guard reads the lease file from disk. Read it at once here, so no script is left between two of its steps.
  const fs = { readFile: async (...args) => { moved(); return readFileSync(...args); } };
  const context = vm.createContext({ console, performance, URL, TextEncoder, TextDecoder, __fs: { ...fs, promises: fs }, __fsp: fs,
    setTimeout: (...args) => setTimeout(...args), clearTimeout: id => clearTimeout(id),
    Date: class extends Date { static now() { return wall(); } },
    nodeRepl: { write: text => out.push(String(text)), emitImage() {} } });
  context.cua = { getApp: async selector => handle(/Notes/.test(selector) ? 'Notes' : 'TextEdit') };
  context.app = handle('TextEdit');
  context.notes = handle('Notes');
  return async code => {
    out.length = 0;
    const local = code.replaceAll("await import('node:fs/promises')", '__fsp').replaceAll("await import('node:fs')", '__fs');
    await new vm.Script(`(async () => {\n${local}\n})()`).runInContext(context);
    return out.join('');
  };
}

async function relaySession(desk, name) {
  const s = desk.sessions[name];
  const lease = sessionLease(desk, name);
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const actions = [], apps = new Map();
  let buffer = '', shown = 'TextEdit';
  // The engine process. Collecting it (a Stop, its own exit) ends every script, so a later step of one never runs.
  let engine = 0, running;
  const answer = message => { moved(); serverOut.write(JSON.stringify(message) + '\n'); };
  const run = engineKernel(desk, app => {
    const script = running;
    if (script.engine !== engine) return new Promise(() => {});
    desk.input(name, app);
    if (s.flight) s.flight.atHelper = true;
    return new Promise((resolve, reject) => actions.push({ app, resolve, reject }));
  });
  const act = (id, code) => {
    const script = running = { engine };
    const done = reply => { moved(); if (script.engine === engine) answer({ jsonrpc: '2.0', id, ...reply }); };
    run(code).then(written => done({ result: { content: [{ type: 'text', text: written }],
      _meta: { 'codex/toolSurface': { app: { appId: APPS[/\bnotes\.typeText/.test(code) ? 'Notes' : 'TextEdit'].bundleId } } } } }),
    error => done({ result: { isError: true, content: [{ type: 'text', text: String(error.message ?? error) }] } }));
  };
  const collect = () => { engine++; actions.length = 0; };
  serverIn.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      moved();
      // A cancelled call's script ends with an error, as an interrupted cell does.
      if (message.method === 'notifications/cancelled') { for (const action of actions.splice(0)) action.reject(Error('aborted')); continue; }
      if (message.method !== 'tools/call') { if (message.id !== undefined && message.method) answer({ jsonrpc: '2.0', id: message.id, result: {} }); continue; }
      const code = message.params.arguments?.code;
      if (message.params.name !== 'js') { answer({ jsonrpc: '2.0', id: message.id, result: { content: [] } }); continue; }
      if (/\b(?:app|notes)\.typeText\(/.test(code)) { act(message.id, code); continue; }
      shown = apps.get(message.id) ?? (/getApp\("Notes"\)|\bnotes\./.test(code) ? 'Notes' : /getApp\("TextEdit"\)|\bapp\./.test(code) ? 'TextEdit' : shown);
      answer(engineResult(message.id, shown));
    }
  });
  let relay;
  const trace = () => {};
  relay = createRelay({ clientIn, clientOut, serverIn, serverOut, inputLease: lease, changeReview: false, warmRepl: false,
    warmEngine: false, idleTurnEndMs: 0, trace, runningProbe: () => ({ status: 'responding' }),
    // Without this the relay reads the installed ChatGPT app's documentation on every start.
    documentationTrust: createDocumentationTrust({ load: () => ({ texts: [] }) }),
    stopEngine: async () => { collect(); return { collected: true }; },
    restartEngine: async () => ({ serverIn, serverOut }),
    // The launcher stops the engine when a lease can't be kept (legacy-engine/start.mjs).
    onLeaseFault: () => queueMicrotask(() => {
      moved(); collect(); desk.released(name); s.handle = {};
      if (!s.crashed) relay.engineEnded('Engine exited (lease fault).');
    }) });
  const send = client(clientIn, clientOut);
  send('initialize', { clientInfo: { name: 'claude-code', version: 'leasecheck' }, capabilities: {} }, () => {});
  answer({ jsonrpc: '2.0', id: 1, result: { capabilities: {} } });
  await settle();
  const turn = args => send('tools/call', { name: 'turn_ended', arguments: args, _meta: MOD_META }, () => {});
  function call(app, kind, code) {
    const flight = { app, kind, at: desk.clock.boot() };
    if (kind === 'type') s.flight = flight;
    s.ended = false;
    flight.id = send('tools/call', { name: 'js', arguments: { code } }, message => {
      const text = textOf(message), refused = !!message.error || !!message.result?.isError;
      if (s.flight === flight) s.flight = undefined;
      if (s.crashed) return;
      const when = desk.circumstances(name, app);
      // A read takes no lease on this path; only an action holds the window.
      if (!refused && !flight.cut && kind === 'type') desk.succeeded(name, app);
      if (!refused && kind === 'take') s.handle[app] = true;
      s.last = refused ? told(text) : 'ok';
      // A call that slept past its lease is allowed to lose it.
      if (!flight.slept) desk.answered(name, app, refused, text, when);
    });
  }
  return {
    name,
    enabled() {
      if (s.crashed || s.closed) return [];
      const events = ['crash', 'close', 'esc', 'stop', 'exit'];
      if (s.stopped) events.push('msg');
      if (s.flight) { if (actions.length) events.push('done'); }
      else {
        events.push('end');
        events.push('take', 'takeN');
        if (s.handle.TextEdit) events.push('read', 'type');
        if (s.handle.Notes) events.push('typeN');
      }
      return events;
    },
    apply(event) {
      if (event === 'take') call('TextEdit', 'take', 'let app = await cua.getApp("TextEdit")');
      else if (event === 'takeN') call('Notes', 'take', 'let notes = await cua.getApp("Notes")');
      else if (event === 'read') call('TextEdit', 'read', 'await app.getAXState()');
      else if (event === 'type') call('TextEdit', 'type', 'await app.typeText("x")');
      else if (event === 'typeN') call('Notes', 'type', 'await notes.typeText("x")');
      else if (event === 'done') { actions.shift()?.resolve(); return desk.clock.until(() => !s.flight); }
      else if (event === 'end') { desk.released(name); s.handle = {}; turn({ hook_event_name: 'Stop' }); }
      else if (event === 'esc' || event === 'stop') {
        // Claude Code cancels the running call on Escape and ends the turn once it has gone. The relay refuses a turn end
        // while a call still runs.
        const cancelled = event === 'esc' && s.flight;
        if (cancelled) { send('notifications/cancelled', { requestId: s.flight.id }); s.flight.cut = true; }
        desk.released(name); s.handle = {};
        if (event === 'stop') s.stopped = true;
        const interrupt = () => turn({ hook_event_name: 'Interrupt', ...event === 'stop' ? { sleight_stop: true } : {} });
        // The relay gives a running call a grace period before it collects the engine and lets go.
        const released = () => desk.clock.until(() => !readRecords(desk.directory).some(record => record.holder === name));
        if (cancelled) return settle().then(() => { interrupt(); return released(); });
        interrupt();
        return released();
      } else if (event === 'msg') { s.stopped = false; turn({ sleight_person_prompt: 'composer' }); }
      else if (event === 'exit') { desk.released(name); s.handle = {}; collect(); relay.engineEnded('Engine exited (0).'); }
      else if (event === 'crash') { s.crashed = true; s.goneAt = desk.clock.boot(); desk.alive.delete(s.pid); lease.transact = () => { throw Error('leasecheck: this process is dead'); }; }
      else if (event === 'close') {
        desk.released(name); s.closed = true; s.goneAt = desk.clock.boot();
        return Promise.resolve(relay.close()).then(() => { desk.alive.delete(s.pid); moved(); }, () => moved());
      }
    },
    async dispose() {
      try { await relay.close(); } catch {}
      clientIn.destroy(); clientOut.destroy(); serverIn.destroy(); serverOut.destroy();
    },
  };
}

// Longer than any file may block. Then a new session must get the whole desktop, which any live file would refuse.
async function takesEverything(desk) {
  await desk.clock.advance(31000);
  desk.alive.add(1900);
  const fresh = new InputLease({ directory: desk.directory, holder: 'Z', now: desk.clock.wall, clock: desk.clock.boot, boot: 'this boot',
    ownerProcess: { pid: 1900, processStart: '1' }, processInfo: desk.processInfo });
  try { fresh.acquire({ appId: 'desktop', title: 'anything', url: null }, 'desktop'); }
  catch (error) {
    desk.violate('finished-blocks', `31 s after every session ended, a new one can't take the desktop: ${error.message}`);
  }
  finally { fresh.close(); }
}

// ---- a world of sessions -------------------------------------------------------------------------------------------
// Events are `A take`, or a clock event, or `ghost` / `ghost-reused` (a dead process's file for TextEdit).
function sessionsWorld(make, names) {
  return async ({ clock, scratch }) => {
    const desk = createDesk({ clock, scratch, names });
    const sessions = {};
    writeFileSync(desk.file = join(scratch, 'note.txt'), 'x');
    contention(desk, names);
    for (const name of names) sessions[name] = await make(desk, name);
    const world = {
      desk, sessions, violations: desk.violations,
      enabled() {
        // The engine path refuses at once when the leases are busy, and its guard in the engine still reads the Mac's clock.
        const events = clockEvents.filter(event => desk.leases || !['lock', 'ahead'].includes(event));
        for (const name of names) events.push(...sessions[name].enabled().map(e => `${name} ${e}`));
        return events;
      },
      async apply(event) {
        if (!await clockEvent(desk, event)) {
          if (event.startsWith('ghost')) desk.plantGhost('TextEdit', event === 'ghost-reused');
          else {
            const [name, what] = event.split(' ');
            if (sessions[name].enabled().includes(what)) {
              await sessions[name].apply(what);
              // A call that needs no typing is answered before the next event.
              const s = desk.sessions[name];
              if (s.pending && !sessions[name].waiting?.()) await clock.until(() => !s.pending || sessions[name].waiting?.());
            }
          }
        }
        await settle();
        // The other process stays through one call.
        if (event !== 'lock') desk.unlock();
        between(desk);
      },
      observe: () => JSON.stringify([desk.observe(), names.map(n => sessions[n].enabled())]),
      // The end of every sequence: open calls finish, each live session uses what it has, everyone ends and leaves,
      // and a new session takes both apps.
      async probe() {
        desk.unlock();
        for (const name of names) sessions[name].prompt?.();
        for (const name of names) if (sessions[name].enabled().includes('ready')) await world.apply(`${name} ready`);
        for (const wake of desk.wakes ?? []) await wake();
        await settle();
        const seen = [];
        for (const name of names) while (sessions[name].enabled().includes('done')) await world.apply(`${name} done`);
        for (const name of names) if (sessions[name].enabled().includes('type')) {
          await world.apply(`${name} type`);
          if (sessions[name].enabled().includes('done')) await world.apply(`${name} done`);
          seen.push(name, desk.sessions[name].last);
        }
        for (const name of names) if (sessions[name].enabled().includes('end')) await world.apply(`${name} end`);
        for (const name of names) if (sessions[name].enabled().includes('close')) await world.apply(`${name} close`);
        for (const record of readRecords(desk.directory)) {
          const s = desk.sessions[record.holder];
          if (s && !s.crashed) desk.violate('left-held', `every session ended and ${record.holder}'s lease on ${record.window.appId} is still there`, record.holder);
        }
        await takesEverything(desk);
        return JSON.stringify(seen);
      },
      async dispose() {
        desk.unlock();
        for (const name of names) await sessions[name].dispose();
        rmSync(desk.directory, { recursive: true, force: true });
      },
    };
    return world;
  };
}

// ---- the store alone -----------------------------------------------------------------------------------------------
// Three sessions and every scope. The account: a grant lasts 30 s from its last acquire or renew.
const TARGETS = {
  doc: [{ appId: 'com.apple.TextEdit', title: 'a', url: 'file:///tmp/a' }, 'window'],
  doc2: [{ appId: 'com.apple.TextEdit', title: 'b', url: 'file:///tmp/b' }, 'window'],
  app: [{ appId: 'com.apple.TextEdit', title: 'a', url: null }, 'app'],
  notes: [{ appId: 'com.apple.Notes', title: 'n', url: null }, 'window'],
  desk: [{ appId: 'desktop', title: 'change review', url: null }, 'desktop'],
};
const overlap = (a, b) => {
  const [wa, sa] = TARGETS[a], [wb, sb] = TARGETS[b];
  return sa === 'desktop' || sb === 'desktop' || wa.appId === wb.appId && (sa === 'app' || sb === 'app' || a === b);
};
async function storeWorld({ clock, scratch }) {
  const names = ['A', 'B', 'C'];
  const desk = createDesk({ clock, scratch, names });
  const leases = Object.fromEntries(names.map(name => [name, sessionLease(desk, name)]));
  // grants[session][target] = when it was last acquired or renewed.
  const grants = Object.fromEntries(names.map(name => [name, {}]));
  const held = (name, target) => !desk.sessions[name].crashed && !desk.sessions[name].closed &&
    grants[name][target] !== undefined && clock.boot() - grants[name][target] < LEASE_MS;
  const blockers = (name, target) => names.filter(other => other !== name)
    .flatMap(other => Object.keys(TARGETS).filter(t => overlap(t, target) && held(other, t)).map(() => other));
  const attempt = (run, ok, refused) => { try { run(); ok(); } catch (error) { if (!/Input lease/.test(error.message)) throw error; refused(error.message); } };
  const world = {
    desk, violations: desk.violations,
    enabled() {
      const events = clockEvents.filter(event => event !== 'lock');
      for (const name of names) {
        if (desk.sessions[name].crashed) { if (!desk.sessions[name].reused) events.push(`${name} reuse`); continue; }
        if (desk.sessions[name].closed) continue;
        events.push(...Object.keys(TARGETS).map(target => `${name} ${target}`), `${name} crash`);
        if (Object.keys(grants[name]).length) events.push(`${name} renew`, `${name} release`, `${name} close`);
      }
      return events;
    },
    async apply(event) {
      if (await clockEvent(desk, event)) { if (event === 'sleep') for (const name of names) grants[name] = {}; return; }
      if (event.startsWith('ghost')) return desk.plantGhost('TextEdit', event === 'ghost-reused');
      const [name, what] = event.split(' '), s = desk.sessions[name], lease = leases[name];
      if (!world.enabled().includes(event)) return;
      if (TARGETS[what]) {
        const blocked = blockers(name, what);
        attempt(() => lease.acquire(...TARGETS[what]), () => {
          if (blocked.length) desk.violate('two-holders', `${name} was given ${what} while ${blocked.join()} held it`, name);
          grants[name][what] = clock.boot();
        }, text => {
          const holder = heldBy(text), h = desk.sessions[holder];
          if (holder === 'ghost') { if (!desk.ghost.reused || clock.boot() - desk.ghost.at >= LEASE_MS) desk.violate('finished-blocks', `${name} was refused ${what} by a dead process's file`, name); }
          else if (h?.closed || h?.crashed && (!h.reused || clock.boot() - h.goneAt >= LEASE_MS))
            desk.violate('finished-blocks', `${name} was refused ${what} because of ${holder}, which had ${h.closed ? 'closed' : 'died'}`, name);
          else if (!blocked.includes(holder) && !(h?.crashed))
            desk.violate('wrong-holder-named', `${name} was told ${holder} holds ${what}; holders: ${blocked.join() || 'none'}`, name);
        });
      } else if (what === 'renew') {
        const mine = Object.keys(grants[name]).filter(target => held(name, target));
        const all = mine.length === Object.keys(grants[name]).length;
        attempt(() => lease.renew(mine.map(target => leaseKey(...TARGETS[target]))), () => { for (const target of mine) grants[name][target] = clock.boot(); },
          text => { if (all) desk.violate('holder-refused', `${name} could not renew what it holds: ${text}`, name); });
      } else if (what === 'release') { lease.release(); grants[name] = {}; }
      else if (what === 'close') { lease.close(); grants[name] = {}; s.closed = true; s.goneAt = clock.boot(); desk.alive.delete(s.pid); }
      else if (what === 'crash') { s.crashed = true; s.goneAt = clock.boot(); desk.alive.delete(s.pid); }
      else if (what === 'reuse') { s.reused = true; desk.alive.add(s.pid); }
    },
    observe: () => JSON.stringify([desk.observe(), names.map(name => Object.entries(grants[name]).map(([t, at]) => [t, Math.min(60000, clock.boot() - at)]))]),
    async probe() {
      for (const name of names) if (world.enabled().includes(`${name} renew`)) await world.apply(`${name} renew`);
      for (const name of names) if (!desk.sessions[name].crashed && !desk.sessions[name].closed) await world.apply(`${name} close`), leases[name].close();
      for (const record of readRecords(desk.directory)) {
        const s = desk.sessions[record.holder];
        if (s && !s.crashed) desk.violate('left-held', `every session ended and ${record.holder}'s lease on ${record.window.appId} is still there`, record.holder);
      }
      await takesEverything(desk);
      return '';
    },
    async dispose() {
      for (const lease of Object.values(leases)) { try { lease.close(); } catch {} }
      rmSync(desk.directory, { recursive: true, force: true });
    },
  };
  return world;
}

export const WORLDS = {
  glide: sessionsWorld(glideSession, ['A', 'B']),
  relay: sessionsWorld(relaySession, ['A', 'B']),
  store: storeWorld,
};
