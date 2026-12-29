// The outside of Stop, for tests/stopcheck.test.mjs: a virtual clock, an in-memory native helper, a Stop panel and
// a client that sends what the mod sends. Everything inside is the shipped code. Three worlds drive it:
//   relay  - runOwnRuntime (relay, Glide runtime, stop session, driver client).
//   card   - the same in T3 Code, where the "Resume sleight?" form ends a Stop and no message does.
//   codex  - a Codex client started from T3, which answers every form it can fill in by itself. No card may reach it.
//   driver - the stop session and driver client alone, for calls the relay needs a REPL worker to make.
// The world keeps its own account of what happened (the helper's answers, what it still holds, who asked for Stop),
// and judges the product against that account, never against the product's own state.
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOwnRuntime } from '../../plugins/sleight/lib/runtime-select.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { prepareMacInputRegistrar } from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createGlideStopSession } from '../../plugins/sleight/lib/mac-driver/stop.mjs';
import { macDriverBuildInfo } from '../../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { localToolChangesInput } from '../../plugins/sleight/lib/mac-driver/input-ticket.mjs';
import { PreapprovedApps } from '../../plugins/sleight/lib/preapproved.mjs';
import { threadApprovals } from '../../plugins/sleight/lib/thread-approvals.mjs';
import { verifyPersonPrompt } from '../../plugins/sleight/lib/mod-attribution.mjs';

// ---- virtual clock -------------------------------------------------------------------------------------------------
// The product reads the global timer functions at call time, so replacing them makes every deadline an event.
export function installClock() {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  const timers = new Map();
  let now = 0, next = 0;
  const add = (fn, ms, args, every) => {
    const timer = { id: ++next, at: now + Math.max(0, Number(ms) || 0), ms, fn, args, every, weak: false,
      ref() { this.weak = false; return this; }, unref() { this.weak = true; return this; },
      hasRef() { return !this.weak; }, refresh() { this.at = now + this.ms; timers.set(this.id, this); return this; },
      [Symbol.toPrimitive]() { return this.id; } };
    timers.set(timer.id, timer);
    return timer;
  };
  const drop = timer => { if (timer !== undefined && timer !== null) timers.delete(typeof timer === 'object' ? timer.id : timer); };
  globalThis.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  globalThis.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  globalThis.clearTimeout = drop;
  globalThis.clearInterval = drop;
  const first = () => {
    let found;
    for (const timer of timers.values()) if (!found || timer.at < found.at || timer.at === found.at && timer.id < found.id) found = timer;
    return found;
  };
  return {
    // Timers that can still change something: unref'd ones only clean up after a helper.
    waiting: () => [...timers.values()].filter(timer => !timer.weak),
    fireNext() {
      const timer = first();
      if (!timer) return false;
      now = timer.at;
      if (timer.every) timer.at = now + Math.max(1, timer.ms); else timers.delete(timer.id);
      timer.fn(...timer.args);
      return true;
    },
    // Runs the oldest timer of this length, however long the others still have.
    fire(ms) {
      const timer = [...timers.values()].find(timer => timer.ms === ms);
      if (timer) { timers.delete(timer.id); timer.fn(...timer.args); }
    },
    reset() { timers.clear(); now = 0; next = 0; },
    restore() { Object.assign(globalThis, real); },
  };
}

// ---- settling ------------------------------------------------------------------------------------------------------
let activity = 0;
const moved = () => { activity++; };
// Runs promise and stream callbacks until three turns of the event loop pass with nothing new.
export async function settle() {
  for (let last = -1, quiet = 0, turns = 0; quiet < 3; turns++) {
    if (turns > 2000) throw Error('stopcheck: the product never went quiet');
    await new Promise(resolve => setImmediate(resolve));
    if (activity === last) quiet++; else { quiet = 0; last = activity; }
  }
}

// ---- native helper -------------------------------------------------------------------------------------------------
const WINDOW = Object.freeze({ windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.TextEdit',
  app: 'TextEdit', title: 'Draft', identityVerified: true, onScreen: true, minimized: false,
  bounds: Object.freeze({ x: 0, y: 0, width: 800, height: 600 }) });
const PATH = '/System/Applications/TextEdit.app';
// Hashes the helper's Swift sources, which don't change during a run.
const BUILD = macDriverBuildInfo().build;
const window = () => structuredClone(WINDOW);
const METHODS = [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool'];

// Answers a request can get. `told` requests were reached by a release, Stop or cancel control.
export const ANSWERS = ['ok', 'stopped', 'unconfirmed', 'missing', 'refused', 'deadline'];
const answerFits = (request, answer) => {
  if (answer === 'ok') return !request.cancelFirst && !request.latched;
  if (answer === 'deadline') return !request.cancelFirst;
  if (['stopped', 'unconfirmed', 'missing'].includes(answer)) return request.told;
  return true;
};

export function createHelpers(build, onInput) {
  const helpers = [];
  const spawn = ({ nonce }) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const helper = { number: helpers.length + 1, alive: true, latched: false, held: new Map(), holds: new Set(), unconfirmed: false,
      releaseUnconfirmed: false };
    helpers.push(helper);
    const emit = value => { if (helper.alive) { moved(); child.stdout.write(JSON.stringify(value) + '\n'); } };
    const frame = id => ({ protocol: helper.protocol, platform: 'darwin', nonce, id });
    const reply = (id, result) => emit({ ...frame(id), ok: true, result });
    helper.exit = code => {
      if (!helper.alive) return;
      moved();
      helper.alive = false;
      // Keys and buttons a dead helper held are still down, and nobody can post their release now.
      if (helper.holds.size) helper.unconfirmed = true;
      for (const request of helper.held.values()) request.done?.('lost');
      helper.held.clear();
      queueMicrotask(() => { moved(); child.emit('close', code); });
    };
    helper.answer = (request, answer) => {
      helper.held.delete(request.id);
      const stopped = ['stopped', 'unconfirmed', 'missing'].includes(answer);
      const own = 'call:' + request.id;
      request.done?.(answer);
      if (answer === 'ok') {
        helper.holds.delete(own);
        if (request.method === 'modifiers') helper.holds.add('mod:shift');
        const result = request.method === 'localTool' ? { ok: true, target: { app: WINDOW.app, appId: WINDOW.bundleId, title: WINDOW.title },
            identity: { pid: WINDOW.pid, processStart: WINDOW.processStart, windowNumber: Number(WINDOW.windowId) } }
          : request.method === 'modifiers' ? { window: window(), delivery: 'not-sent' } : { window: window(), delivery: 'sent-verified' };
        reply(request.id, result);
        return;
      }
      const code = stopped ? 'USER_STOPPED' : answer === 'deadline' ? 'DEADLINE_EXCEEDED' : 'ACTION_UNCONFIRMED';
      const unhealthy = answer === 'unconfirmed' || answer === 'deadline';
      // What the answer says about held input.
      if (answer === 'stopped') { helper.holds.clear(); helper.unconfirmed = false; }
      else if (answer === 'unconfirmed' || answer === 'missing') {
        helper.unconfirmed = true;
        if (request.release) helper.releaseUnconfirmed = true;
      }
      else if (answer === 'refused' && !request.cancelFirst) helper.holds.delete(own);
      else if (answer === 'refused' && helper.holds.size) helper.unconfirmed = true;
      else if (answer === 'deadline' && request.cancelFirst) helper.unconfirmed = true;
      emit({ ...frame(request.id), ok: false, ...request.context ? { context: request.context } : {}, error: {
        code, message: code, next: DRIVER_CODES[code].next, unhealthy,
        delivery: request.cancelFirst || request.latched ? 'not-sent' : 'sent-unverified', retry: 'read-first',
        ...answer === 'stopped' ? { stopRelease: 'posted' } : answer === 'unconfirmed' ? { stopRelease: 'unconfirmed' } : {} } });
      // The helper exits after an unhealthy answer (DriverProtocol.swift, _exit(70)).
      if (unhealthy) helper.exit(70);
    };
    child.stdin = new Writable({ write(bytes, _, done) {
      moved();
      const request = JSON.parse(bytes);
      done();
      if (!helper.alive) return;
      helper.protocol = request.protocol;
      if (request.control && !request.method) {
        if (request.control === 'release' || request.control === 'stop') {
          helper.latched = true;
          for (const held of helper.held.values())
            if (request.control === 'release' || held.id === request.call) held.told = true;
          // The reader thread releases at once and says so (DriverProtocol.swift, control "released").
          helper.holds.clear();
          helper.unconfirmed = false;
          queueMicrotask(() => emit({ protocol: request.protocol, platform: 'darwin', nonce, control: 'released', release: 'posted' }));
        } else if (request.control === 'cancel') {
          const held = helper.held.get(request.id);
          if (held) held.told = true;
        } else if (request.control === 'prompt') {
          if (!helper.held.size) helper.latched = false;
        } else if (request.control === 'person-start') {
          queueMicrotask(() => emit({ ...request, control: 'person-started' }));
        }
        return;
      }
      const { id, method, params } = request;
      const input = method === 'localTool' ? localToolChangesInput(params) : DRIVER_ACTION_METHODS.includes(method);
      if (input) {
        const cancelFirst = request.control === 'cancel-before-input';
        // The release the product asks for is a modifiers request with nothing to press (stopHeld).
        const release = cancelFirst && method === 'modifiers' && !params.args;
        const held = { id, method, cancelFirst, release, latched: helper.latched, told: cancelFirst || helper.latched,
          context: request.context, helper };
        helper.held.set(id, held);
        // A request the helper will refuse posts nothing, so it holds nothing.
        if (!cancelFirst && !helper.latched) helper.holds.add('call:' + id);
        onInput(held);
        return;
      }
      let result;
      if (method === 'ping') result = { protocol: request.protocol, apiVersion: 2, build, personStart: true, methods: METHODS };
      else if (method === 'inputGateState') result = { enabled: true };
      else if (method === 'resolveApp') result = { app: { id: WINDOW.bundleId, name: WINDOW.app, pid: WINDOW.pid, running: true,
        processStart: WINDOW.processStart, path: PATH, ...params.inspectGrant ? { identity: { bundleId: WINDOW.bundleId, path: PATH,
          executablePath: PATH + '/Contents/MacOS/TextEdit', codeIdentifier: WINDOW.bundleId, teamIdentifier: '',
          signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } : {} }, windows: [window()] };
      else if (method === 'verifyWindowIdentity') result = { window: window() };
      else if (method === 'personState') result = { token: 'stopcheck', personTookOver: false };
      else if (method === 'rendererRestore') result = { restored: true, token: params.args[0].lease.token };
      else if (method === 'getAXState') result = { window: window(), readId: ++helper.reads || (helper.reads = 1), truncated: false, text: 'Window: "Draft"' };
      else if (method === 'localTool') result = { ok: true, apps: ['Fixture'] };
      else throw Error('stopcheck: unexpected native request ' + method);
      queueMicrotask(() => reply(id, result));
    } });
    child.kill = () => { queueMicrotask(() => helper.exit(0)); return true; };
    return child;
  };
  const alive = () => helpers.filter(helper => helper.alive);
  return {
    helpers,
    driverOptions: { platform: 'darwin', prepare: async () => ({ status: 'ready', build, spawn }) },
    // Helpers answer in order (one serial queue each), so only the oldest request can be answered.
    oldest() {
      for (const helper of alive()) for (const request of helper.held.values()) return request;
    },
    pending: () => alive().flatMap(helper => [...helper.held.values()]),
    live: alive,
    // Input that may still be down with no confirmed release.
    unaccounted: () => helpers.some(helper => helper.unconfirmed || helper.holds.size > 0),
    acknowledge() { for (const helper of helpers) { helper.unconfirmed = false; if (!helper.alive) helper.holds.clear(); } },
    observe: () => helpers.slice(-3).map(helper => [helper.alive ? 1 : 0, helper.latched ? 1 : 0, helper.unconfirmed ? 1 : 0,
      [...helper.holds].map(hold => hold.split(':')[0]).sort().join(),
      [...helper.held.values()].map(r => r.method + (r.cancelFirst ? '!' : '') + (r.told ? 't' : '') + (r.latched ? 'l' : '')).join()].join('/')),
  };
}

// ---- Stop panel ----------------------------------------------------------------------------------------------------
export function createPanel() {
  const panels = [];
  let gap, mode = 'fast';
  const client = {
    enabled: false,
    close() {},
    showPersonInput: async () => () => {},
    setGlideSessionStop(press) { gap = press; },
    beginGlideStop(target, press) {
      moved();
      const failure = Promise.withResolvers();
      failure.promise.catch(() => {});
      const panel = { press, open: true, lost: false, mode };
      mode = 'fast';
      panels.push(panel);
      const end = () => { moved(); panel.open = false; };
      end.failure = failure.promise;
      end.drain = () => {
        if (panel.lost) return Promise.reject(Object.assign(Error('HAND_HOST_UNAVAILABLE'), { code: 'HAND_HOST_UNAVAILABLE' }));
        if (panel.mode !== 'slow-drain') return Promise.resolve();
        const ack = Promise.withResolvers();
        panel.drained = ack;
        return ack.promise;
      };
      panel.lose = () => {
        panel.lost = true;
        const error = Object.assign(Error('HAND_HOST_UNAVAILABLE'), { code: 'HAND_HOST_UNAVAILABLE' });
        failure.reject(error);
        panel.drained?.reject(error);
        panel.drained = undefined;
      };
      if (panel.mode !== 'slow-open') return Promise.resolve(end);
      const ready = Promise.withResolvers();
      panel.ready = () => { panel.ready = undefined; ready.resolve(end); };
      return ready.promise;
    },
  };
  const latest = test => panels.findLast(test);
  return {
    client, panels,
    set mode(value) { mode = value; },
    latestOpen: () => latest(panel => panel.open && !panel.lost),
    busy: () => panels.some(panel => panel.open && !panel.lost),
    last: () => panels.at(-1),
    draining: () => latest(panel => panel.drained),
    opening: () => latest(panel => panel.ready),
    glove: () => gap,
    observe: () => panels.slice(-2).map(p => [p.mode, p.open ? 'o' : 'c', p.lost ? 'L' : '', p.drained ? 'd' : '', p.ready ? 'r' : ''].join()),
  };
}

// ---- what both worlds share ----------------------------------------------------------------------------------------
export const CALL_LIMIT = 2;
const STOPPED_TEXT = /USER_STOPPED|Stop still holds|still stopped|Stop lasts|Stop holds until|clears Stop|stopped while|was interrupted|do not use sleight|session is closing|stop is already/i;

function createAccount(clock) {
  const panel = createPanel(), violations = [];
  const world = {
    clock, panel, violations,
    holding: false,          // the person asked for Stop and no later message of theirs has been accepted
    controlLost: false,      // a Stop panel was lost, which stops the session until the person's next message
    latched: false,          // one of the Stops since then came while no Escape was releasing
    releaseRefused: false,   // the helper answered a release with an error that is no Stop
    lostAt: undefined,       // the person's Stop count when a Stop panel was last lost
    warned: false,           // a Stop report said unconfirmed, and no message or yes has been accepted since
    interrupted: false,      // Escape, until everything it interrupted has ended
    stops: 0,                // person Stops so far, so a message can be ordered against them
    closed: false,
    calls: [],
    helpers: undefined,
    violate(rule, detail) { violations.push({ rule, detail, when: world.circumstances() }); },
    // What was going on, so a known finding can be told apart from another fault under the same rule.
    circumstances() {
      const loose = world.helpers.helpers.filter(helper => helper.unconfirmed || helper.holds.size);
      return [world.holding && !world.latched && 'stop-during-escape',
        loose.length > 0 && loose.every(helper => helper.releaseUnconfirmed && !helper.holds.size) && 'release-not-confirmed',
        world.releaseRefused && 'release-refused',
        // Kept past an accepted message: the latch can come later, when the lost panel's call drains.
        world.stops === world.lostAt && 'panel-lost'].filter(Boolean);
    },
    personStopped(duringEscape = false) { world.holding = true; world.latched ||= !duringEscape; world.stops++; world.disturb(); },
    disturb() { for (const call of world.calls) if (!call.settled) call.disturbed = true; },
    // Whether the product may refuse a new call now. Stop holds until a message; Escape and a release end by themselves.
    mayRefuse() {
      const busy = world.releases().length > 0 || world.panel.busy() || world.helpers.pending().length > 0;
      if (!busy) world.interrupted = false;
      return world.holding || world.controlLost || world.releases().length > 0 || world.interrupted ||
        world.reports?.some(report => !report.settled) === true;
    },
    accepted() { world.warned = false; world.holding = false; world.latched = false; world.controlLost = false; world.helpers.acknowledge(); },
    // Everything the world itself remembers that changes what it offers or expects next.
    remembered: () => [world.holding, world.latched, world.releaseRefused, world.controlLost, world.stops === world.lostAt,
      world.interrupted, world.closed,
      world.helpers.observe(), panel.observe(),
      world.calls.map(c => [c.kind, c.settled, c.done, c.answer, c.disturbed, c.releaseTrouble, c.panelLost, c.heldAtStart]),
      clock.waiting().map(t => t.ms).sort((a, b) => a - b)],
    releases: () => world.helpers.pending().filter(request => request.cancelFirst),
    onInput(request) {
      const call = world.calls.findLast(c => !c.settled && !c.request && c.kind !== 'read' && (c.kind === 'hold') === (request.method === 'modifiers'));
      if (request.release) {
        // Calls open now hear about it if the release goes unanswered.
        const asked = world.calls.filter(c => !c.settled);
        request.done = answer => {
          if (answer === 'refused') world.releaseRefused = true;
          if (answer !== 'stopped') for (const c of asked) c.releaseTrouble = true;
        };
        return;
      }
      if (!request.cancelFirst && world.holding) world.violate('action-while-stopped', request.method + ' reached the helper while Stop held');
      if (!call) return;
      call.request = request;
      request.done = answer => { call.answer = answer; };
    },
    // Rule: Stop never says everything is released unless the release was confirmed.
    claimsReleased(source) {
      if (world.helpers.unaccounted()) world.violate('false-release-claim', source + ' said released while input was unaccounted for');
    },
  };
  world.helpers = createHelpers(BUILD, request => world.onInput(request));
  return world;
}

// Events that only the helper, the panel and the clock can cause.
function outsideEvents(world) {
  const list = [], request = world.helpers.oldest();
  if (request) for (const answer of ANSWERS) if (answerFits(request, answer)) list.push('answer:' + answer);
  if (world.helpers.live().length) list.push('crash');
  const panel = world.panel;
  if (panel.latestOpen()) list.push('lost');
  if (panel.last()) list.push('press');
  if (panel.glove()) list.push('glove');
  if (panel.draining()) list.push('drained');
  if (panel.opening()) list.push('opened');
  if (world.clock.waiting().length) list.push('timer');
  return list;
}

// Returns true when the event was one of these.
function outsideEvent(world, event) {
  const panel = world.panel;
  if (event.startsWith('answer:')) {
    const request = world.helpers.oldest();
    if (request && answerFits(request, event.slice(7))) request.helper.answer(request, event.slice(7));
  } else if (event === 'crash') world.helpers.live().at(-1)?.exit(1);
  else if (event === 'lost') {
    world.disturb();
    world.controlLost = true;
    world.lostAt = world.stops;
    for (const c of world.calls) if (!c.settled) c.panelLost = true;
    panel.latestOpen()?.lose();
  }
  else if (event === 'press') {
    const target = panel.last();
    // A press on a panel that has already closed is stale and must change nothing.
    if (target?.open && !target.lost) world.personStopped();
    target?.press();
  } else if (event === 'glove') { world.personStopped(); panel.glove()?.(); }
  else if (event === 'drained') { const target = panel.draining(); target.drained.resolve(); target.drained = undefined; }
  else if (event === 'opened') panel.opening()?.ready();
  else if (event === 'timer') world.clock.fireNext();
  else return false;
  return true;
}

// Lets everything end, answering the helper's requests the way a healthy helper would.
async function drain(world) {
  for (let turn = 0; turn < 60; turn++) {
    await settle();
    const panel = world.panel.opening() ?? world.panel.draining();
    const request = world.helpers.oldest();
    if (world.freeRestart) world.freeRestart();
    else if (panel?.ready) panel.ready();
    else if (panel?.drained) { panel.drained.resolve(); panel.drained = undefined; }
    else if (request) request.helper.answer(request, request.told ? 'stopped' : 'ok');
    else if (!world.clock.waiting().length || !world.clock.fireNext()) return;
  }
  world.violate('left-behind', 'timers or requests never ran out: ' + world.clock.waiting().map(t => t.ms).join());
}

// Rules on how one call ended. `stopped` and `done` say what its caller was told.
function judge(world, call) {
  const { done, stopped, lostInput } = call;
  if (done && call.answer !== 'ok' && call.request)
    world.violate('stopped-reported-done', `${call.kind} was reported done; the helper had answered "${call.answer ?? 'nothing yet'}"`);
  const healthy = call.answer === 'ok' || call.answer === 'stopped';
  const excused = call.releaseTrouble || call.panelLost || world.closed;
  if (stopped && call.answer === 'ok' && !excused && (!call.disturbed || call.layer === 'driver'))
    world.violate('normal-reported-stopped', `${call.kind} ended normally and was reported stopped: ${call.text}`);
  if (lostInput && healthy && !excused)
    world.violate('healthy-call-reported-lost', `${call.kind} was answered "${call.answer}" and every release was confirmed, yet: ${call.text}`);
  if (!done && stopped && !call.disturbed && !call.request && !call.heldAtStart)
    world.violate('refused-without-stop', `${call.kind} was refused as stopped with no Stop: ${call.text}`);
}

// ---- relay world ---------------------------------------------------------------------------------------------------
const MOD_META = Object.freeze({ 'claudecode/toolUseId': 'toolu_plugin_' + '0123456789abcdef'.repeat(2) });
const APPROVALS = new PreapprovedApps({ version: 1, apps: [{ app: 'com.apple.TextEdit', riskLevel: 'low' }] });

export const createCardWorld = options => createRelayWorld({ ...options, card: true });
export const createCodexWorld = options => createRelayWorld({ ...options, card: true, codex: true });
export async function createRelayWorld({ clock, scratch, card: t3 = false, codex = false }) {
  const world = createAccount(clock);
  const replies = new Map();
  let input, output, runtime, serial = 0, tickets = [], inTransit;
  // T3 gives a thread's next process the same session ID. Yeses to apps are not saved here: that takes real time.
  const THREAD = '0195a1b2-0000-4000-8000-0000000000aa', home = t3 && mkdtempSync(join(scratch, 'home-'));
  const threadFolder = () => { try { return readdirSync(join(home, 'Library/Application Support/sleight/threads', THREAD)).sort(); } catch { return []; } };
  // The real disk, but each answer comes before the world counts as quiet.
  const io = { mkdir: async (...args) => mkdirSync(...args), writeFile: async (...args) => writeFileSync(...args), rm: async (...args) => rmSync(...args) };
  const threadStore = () => threadApprovals({ env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: THREAD }, home, io });
  const listen = () => { let buffer = ''; output.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      moved();
      if (t3) onCard(message);
      replies.get(message.id)?.(message);
      replies.delete(message.id);
    }
  }); };
  const send = (method, params, onReply) => {
    const id = ++serial;
    if (onReply) replies.set(id, onReply);
    moved();
    input.write(JSON.stringify({ jsonrpc: '2.0', ...onReply ? { id } : {}, method, params }) + '\n');
    return id;
  };
  // The launcher's host object, with the same stop-control forwarding (runtime-select.mjs, createOwnRuntimeHost).
  // The launcher's prepareOwnRuntimeHost hashes the Swift sources on every call, about 100 ms per instance.
  async function boot() {
    input = new PassThrough(); output = new PassThrough(); listen();
    let stopInput;
    const driver = createMacDriverClient({ ...world.helpers.driverOptions,
      stopControl: { begin: (params, press) => stopInput(params, press) } });
    const inputRegistrar = await prepareMacInputRegistrar(driver, BUILD);
    const runtimeHost = { driver, startup: new AbortController(), children: new Set(), setStopInput: value => { stopInput = value; } };
    // launch.mjs reads the host's name from here.
    const entrypoint = process.env.CLAUDE_CODE_ENTRYPOINT;
    if (t3) process.env.CLAUDE_CODE_ENTRYPOINT = 't3-code';
    runtime = await runOwnRuntime({ input, output, signals: new EventEmitter(), runtimeHost, inputRegistrar,
      browserLookup: async () => ({ ok: true, ids: ['com.apple.Safari'] }),
      paymentCardFactory: () => ({ ask: async () => undefined, close() {} }),
      leaseDirectory: mkdtempSync(join(scratch, 'lease-')),
      policy: () => ({ allow: true }), ancestry: () => [{ pid: 500, path: '/fixture/Host' }], targetParents: () => [1], ownHostPid: () => false,
      permissions: { app() {}, page() {}, sitesLimited: () => false },
      approvalStorage: { load: () => APPROVALS, live: () => ({ list: () => APPROVALS.list(), allows: (...a) => APPROVALS.allows(...a),
        add() {}, launchTeam: app => APPROVALS.launchTeam(app), unbound: app => APPROVALS.unbound(app) }), add() {} },
      grantAudit: () => {}, ask: Object.assign(async () => 'accept', { allowsAlways: true }),
      ...t3 ? { threadApprovals: Object.assign(threadStore(), { save: async () => {}, forget: async () => {} }) } : {},
      replOptions: { environment: () => ({}) },
      relayOptions: { idleTurnEndMs: 0, runtimeHandClient: world.panel.client, webBrowser: () => false,
        // As runtime-select.mjs has it, except that a restart can be held up while other things happen.
        ...t3 ? { restartEngine: async isCurrent => {
          permit();
          if (world.holding) world.violate('action-while-stopped', 'a fresh engine started while Stop held');
          if (holdRestart) await new Promise(resolve => { restartGate = () => { holdRestart = false; restartGate = world.freeRestart = undefined; moved(); resolve(); }; world.freeRestart = restartGate; });
          if (!isCurrent()) throw Error('REPL_CELL_ENDED');
          return { serverIn: runtime.runtime.serverIn, serverOut: runtime.runtime.serverOut };
        } } : {},
        // Every Stop's report, including a panel press, which has no reply to read.
        onStopReported(report) {
          world.lastReport = [report.engine, report.resources, report.leases, report.observed?.glideRelease].join('|');
          if (report.resources === 'clear') world.claimsReleased('the Stop report');
          else world.warned = true;
        } },
    });
    if (entrypoint === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = entrypoint;
    send('initialize', { clientInfo: { name: codex ? 'codex-mcp-client' : 'claude-code', version: 'stopcheck' }, capabilities: t3 ? { elicitation: {} } : {} }, () => {});
    await settle();
  }
  await boot();
  async function shutDown() {
    const closing = runtime.close().catch(() => {});
    for (let i = 0; i < 20; i++) { await settle(); if (!clock.fireNext()) break; }
    await closing;
    input.destroy();
    output.destroy();
  }
  // T3 ends an idle thread's Claude process, with its mod and relay, and starts another for the next message.
  const idle = () => !waiting() && !world.helpers.pending().length && !world.panel.busy() && !clock.waiting().length && world.reports.every(r => r.settled);
  async function restartThread() {
    await shutDown();
    turn++; order = 0; modStop = heldFrame = undefined;
    for (const card of cards) card.answer ??= 'gone with its process';
    world.panel.panels.length = 0;
    world.interrupted = world.warned = false;
    world.helpers.acknowledge(); // the new process answers for its own input only
    await boot();
  }
  const tool = (name, args, onReply, meta) => send('tools/call', { name, arguments: args, ...meta ? { _meta: meta } : {} }, onReply);
  const textOf = message => (message.result?.content ?? []).map(row => row.text ?? '').join(' ') + (message.error?.message ?? '');

  // T3's side of the card. A form is open from the moment it arrives until it is answered or withdrawn.
  const cards = [];
  let turn = 1, order = 0, modStop, resets = 0, heldFrame, holdRestart = false, restartGate;
  const waiting = () => resets > 0 || world.calls.some(c => !c.settled);
  const openCard = () => cards.find(card => card.open);
  // Cards that went away unanswered. A yes to any of them may still be on its way, however old.
  const lateCards = () => cards.filter(card => !card.open && !card.answer);
  function onCard(message) {
    if (message.method === 'notifications/cancelled') {
      const card = cards.find(card => card.id === message.params.requestId);
      if (card) card.open = false;
      return;
    }
    if (message.method !== 'elicitation/create') return;
    // Glide's app approval is a form here too. The other worlds' dialog answers it the same way.
    if (!message.params.message.startsWith('Resume sleight?')) {
      input.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { action: 'accept', content: { decision: 'Allow' } } }) + '\n');
      return;
    }
    if (codex) {
      world.violate('card-outside-claude', 'a Codex client got the resume card, which it answers with no person');
      input.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { action: 'accept', content: { decision: 'Allow' } } }) + '\n');
      return;
    }
    const card = { id: message.id, open: true, stops: world.stops, turn, message: message.params.message };
    if (openCard()) world.violate('second-card', 'a card came while another was open');
    // A Stop pressed on an open card answers it, so that Stop has had its card for this turn too.
    if (cards.some(other => other.turn === turn && [other.stops, other.pressed].includes(card.stops))) world.violate('second-card', 'one Stop asked twice in one turn');
    if (!world.holding && !world.controlLost && !world.interrupted) world.violate('card-without-stop', 'the card came with nothing stopped');
    if (!waiting()) world.violate('card-without-stop', 'the card came with no call waiting');
    cards.push(card);
  }
  function answerCard(card, answer) {
    // Rule: only a yes to a card that is still open, for the newest Stop, lets anything run. A late one never does.
    if (answer === 'yes' && card.open && card.stops === world.stops) world.permitted = world.stops;
    card.open = false;
    card.answer = answer;
    moved();
    input.write(JSON.stringify({ jsonrpc: '2.0', id: card.id, result: answer === 'yes' ? { action: 'accept', content: { decision: 'Allow' } }
      : { action: answer === 'no' ? 'decline' : 'cancel' } }) + '\n');
  }
  // A yes takes effect with the first thing sleight does after it.
  const permit = () => {
    if (world.permitted !== world.stops || !world.holding && !world.controlLost) return;
    world.permitted = undefined;
    if (world.releases().length) world.violate('lifted-before-release', 'the card lifted Stop while a release was still open');
    world.accepted();
  };
  if (t3) {
    const { onInput, personStopped } = world;
    world.personStopped = during => { personStopped(during); const card = openCard(); if (card) card.pressed = world.stops; };
    world.onInput = request => { if (!request.cancelFirst) permit(); onInput(request); };
  }
  // The mod's frame before each call (register.tsx, syncStop): the turn, and the Stop it holds until the relay runs again.
  const composeFrame = () => ({ turn: 'turn-' + turn, order: ++order, ...modStop ? { held: modStop } : {} });
  function sync(frame = composeFrame()) {
    tool('turn_ended', { sleight_resume_turn: frame }, reply => {
      if (!reply.result.isError && JSON.parse(textOf(reply)).sleightStopped === false && frame.held && modStop === frame.held) modStop = undefined;
    }, MOD_META);
  }

  function call(kind, mode) {
    if (t3 && !codex) sync();
    const releasing = world.mayRefuse();
    const record = { layer: 'relay', kind, settled: false, disturbed: releasing, heldAtStart: releasing };
    world.calls.push(record);
    world.panel.mode = mode;
    const onReply = message => {
      record.settled = true;
      record.text = textOf(message).slice(0, 200);
      record.done = !message.error && !message.result.isError;
      record.stopped = !record.done && STOPPED_TEXT.test(record.text);
      if (t3 && record.done) permit();
      judge(world, record);
    };
    record.id = kind === 'read' ? tool('menu_bar', { app: 'TextEdit', op: 'apps' }, onReply)
      : tool('select_window', { app: 'TextEdit', title: 'Draft' }, onReply);
  }

  // The mod's side of one message (register.tsx, prompt.submit): the frame is made from what the mod holds when the person
  // submits it, one per message, and a reply's retry value is kept for the next one unless a newer reply already landed.
  // A fix that changes what the mod sends has to change compose() with it.
  const compose = () => ({ retries: tickets, stops: world.stops,
    prompt: tickets.length ? { origin: 'composer', retries: tickets } : 'composer' });
  function deliver(frame) {
    const held = world.holding, record = { settled: false };
    tool('turn_ended', { sleight_person_prompt: frame.prompt }, reply => {
      record.settled = true;
      record.accepted = !reply.result.isError;
      const found = [...textOf(reply).matchAll(/\{"sleightStopRetry":"([a-f0-9]{32})"\}/g)].map(match => match[1]);
      if (frame.retries === tickets) tickets = found;
      if (!record.accepted) return;
      // Rule: a message submitted before a Stop never lifts it, however late it arrives.
      if (world.stops > frame.stops) {
        if (world.holding) world.violate('old-message-lifts-stop', 'a message submitted before the Stop lifted it');
        return;
      }
      if (held && world.helpers.pending().length)
        world.violate('lifted-before-release', 'a message lifted Stop while the helper still had a request open');
      world.accepted();
    }, MOD_META);
    return record;
  }
  const message = () => deliver(compose());
  // The person's /sleight resume, as the mod sends it.
  function resume() {
    const sent = world.stops, held = world.holding, record = { settled: false };
    tool('turn_ended', { sleight_person_resume: 'composer' }, reply => {
      record.settled = true;
      record.text = textOf(reply);
      record.accepted = !reply.result.isError;
      if (!/resumed/.test(record.text)) {
        if (record.accepted && world.holding && world.stops === sent) world.violate('resume-not-lifted', 'resume said nothing was stopped while Stop held');
        return;
      }
      if (world.stops > sent) {
        if (world.holding) world.violate('old-message-lifts-stop', 'a resume from before the Stop lifted it');
        return;
      }
      if (held && world.helpers.pending().length)
        world.violate('lifted-before-release', 'a resume lifted Stop while the helper still had a request open');
      world.accepted();
    }, MOD_META);
    return record;
  }

  const stopFrame = person => {
    const escaping = world.reports.some(r => r.interrupt && !r.settled) || world.interrupted && world.helpers.pending().length > 0;
    if (person) world.personStopped(escaping); else { world.disturb(); world.interrupted = true; }
    const record = { settled: false, interrupt: !person };
    world.reports.push(record);
    if (t3 && person) modStop = 'stop-' + world.stops;
    tool('turn_ended', { hook_event_name: 'Interrupt', ...person ? { sleight_stop: true, ...t3 ? { sleight_stop_id: modStop } : {} } : {} }, reply => {
      record.settled = true;
      record.text = textOf(reply);
      if (/Glide had no held input|confirmed it posted releases|no pressed pointer button/.test(record.text))
        world.claimsReleased('the Stop reply');
    }, MOD_META);
    return record;
  };
  world.reports = [];

  world.enabled = () => {
    if (world.closed) return outsideEvents(world);
    // T3 sends no frame for a message or a resume, so there a message is only a new turn. Codex has no mod: a person stops
    // it with the glove or the corner.
    // Codex threads have no mark and no card, so a new process there is a new session.
    const events = codex ? ['reset', 'close'] : ['stop', 'interrupt', ...t3 ? ['turn'] : ['message', 'resume', inTransit ? 'deliver' : 'submit'], 'reset', 'close'];
    if (openCard()) events.push('card:yes', 'card:no', 'card:dismiss', 'card:expire');
    if (lateCards().length) events.push('card:late-yes');
    if (t3 && !codex) events.push(heldFrame ? 'frame:late' : 'frame:hold', restartGate ? 'restart:go' : 'restart:hold');
    if (t3 && !codex && idle()) events.push('thread:restart');
    if (t3 && !codex && (openCard() || restartGate || idle())) events.push('peer:stop');
    if (world.calls.filter(c => c.kind !== 'read').length < CALL_LIMIT) events.push('call', 'call:slow-drain', 'call:slow-open');
    if (world.calls.filter(c => c.kind === 'read').length < 1) events.push('read');
    if (world.calls.some(c => !c.settled)) events.push('cancel');
    return events.concat(outsideEvents(world));
  };
  world.apply = async event => {
    if (!outsideEvent(world, event)) {
      if (event.startsWith('call')) call('select_window', event.split(':')[1] ?? 'fast');
      else if (event === 'read') call('read', 'fast');
      else if (event === 'stop') stopFrame(true);
      else if (event === 'interrupt') stopFrame(false);
      else if (event === 'message') message();
      else if (event === 'resume') resume();
      else if (event === 'submit') inTransit = compose();
      else if (event === 'deliver') { deliver(inTransit); inTransit = undefined; }
      else if (event === 'turn') turn++;
      // Another process of the same thread is stopped. This one only sees the file.
      else if (event === 'peer:stop') { world.holding = true; world.stops++; await threadStore().keepStop(); }
      else if (event === 'thread:restart') { if (idle()) await restartThread(); }
      else if (event === 'card:expire') { if (openCard()) clock.fire(300000); }
      else if (event === 'card:late-yes') for (const card of lateCards()) answerCard(card, 'yes');
      else if (event === 'frame:hold') heldFrame = composeFrame();
      else if (event === 'frame:late') { if (heldFrame) sync(heldFrame); heldFrame = undefined; }
      else if (event === 'restart:hold') holdRestart = true;
      else if (event === 'restart:go') restartGate?.();
      else if (event.startsWith('card:')) { const card = openCard(); if (card) answerCard(card, event.slice(5)); }
      else if (event === 'reset') { world.disturb(); resets++; tool('js_reset', {}, reply => { resets--; if (t3 && !reply.result?.isError) permit(); }); }
      else if (event === 'cancel') {
        const open = world.calls.find(c => !c.settled);
        // A call the card still holds has done nothing, and a cancelled call needs no reply.
        if (open && t3 && (openCard() || world.holding && open.heldAtStart && !open.request)) { open.settled = true; send('notifications/cancelled', { requestId: open.id }); }
        else if (open) { world.disturb(); world.interrupted = true; send('notifications/cancelled', { requestId: open.id }); }
      } else if (event === 'close') {
        world.closed = true;
        world.disturb();
        runtime.close().then(moved, moved);
      }
    }
    await settle();
    // Rule: a form that nothing reads any more must not stay in the thread, where a yes would seem to count.
    const card = openCard();
    // A closed session's connection takes its forms with it.
    if (card && !world.closed && (card.pressed || !waiting())) world.violate('stale-card', card.pressed ? 'a card outlived a newer Stop' : 'a card outlived its call');
  };
  world.observe = () => JSON.stringify([...world.remembered(), tickets.length,
    inTransit && [inTransit.retries.length, inTransit.retries === tickets, world.stops > inTransit.stops],
    world.reports.map(r => r.settled), world.lastReport,
    ...t3 ? [cards.map(card => [card.open, card.answer, card.stops - world.stops, card.pressed === world.stops, card.turn - turn]), resets, heldFrame && [heldFrame.turn === 'turn-' + turn, heldFrame.held === modStop], holdRestart, !!restartGate, !!modStop, world.permitted === world.stops, world.warned, threadFolder().length] : []]);

  // The end of every sequence: let it all finish, send the person's message, use sleight, stop again.
  // The other ending has them type /sleight resume instead, and ends after one use.
  world.probe = async ending => {
    const seen = [];
    await drain(world);
    if (t3) return await cardEnding(ending, seen);
    if (world.closed) { check(); return JSON.stringify(seen); }
    // A message still in transit arrives now, after whatever came since the person submitted it.
    if (inTransit) {
      const late = deliver(inTransit);
      inTransit = undefined;
      await drain(world);
      seen.push(late.accepted);
    }
    if (world.holding) {
      const early = world.calls.length;
      call('select_window', 'fast');
      await drain(world);
      seen.push(world.calls[early].done);
    }
    world.stoppedAtEnd = world.holding || world.controlLost;
    if (ending === 'resume') {
      const resumed = resume();
      await drain(world);
      const at = world.calls.length;
      call('select_window', 'fast');
      await drain(world);
      if (!resumed.accepted || world.holding || !world.calls[at].done)
        world.violate('resume-not-lifted', 'after /sleight resume: ' + (resumed.text ?? 'no reply') + ' | ' + world.calls[at].text);
      check();
      return '';
    }
    let first = message();
    await drain(world);
    // A message can hand the mod a retry value that the person's next message carries. That one must work.
    if (first.settled && !first.accepted) { first = message(); await drain(world); }
    if (world.holding) world.violate('second-message-not-lifted', "the person's second message after Stop did not lift it");
    seen.push(first.accepted);
    const after = { before: world.calls.length };
    call('select_window', 'fast');
    await drain(world);
    const used = world.calls[after.before];
    seen.push(used.done, used.text?.replace(/[0-9a-f]{8,}/g, '#'));
    if (!first.accepted || !used.done)
      world.violate('stop-not-lifted', "after the person's messages sleight still refuses: " + (used.done ? 'the message was refused' : used.text));
    const report = stopFrame(true);
    await drain(world);
    seen.push(report.settled ? report.text.replace(/[0-9a-f]{8,}/g, '#') : 'no reply');
    // A Stop right after a healthy call, with every release answered, has nothing to warn about.
    if (used.done && report.settled && /unconfirmed/.test(report.text))
      world.violate('false-warning', 'a Stop after a healthy call warned: ' + report.text.slice(0, 160));
    check();
    return JSON.stringify(seen);
  };
  // T3's endings. An open card gets a no (or, in the other ending, a yes). A stopped sleight then asks in the next turn,
  // once, and a yes lets that call go on.
  async function cardEnding(ending, seen) {
    if (codex) {
      if (!world.closed && world.holding) {
        const at = world.calls.length;
        call('select_window', 'fast');
        await drain(world);
        const used = world.calls[at];
        if (used.done) world.violate('action-while-stopped', 'a call ran after a Stop in Codex');
        if (!/new thread/.test(used.text ?? '') || /resume/i.test(used.text)) world.violate('wrong-way-out', 'Codex was told: ' + used.text);
      }
      check();
      return JSON.stringify(seen);
    }
    const use = async () => { const at = world.calls.length; call('select_window', 'fast'); await drain(world); return world.calls[at]; };
    if (world.closed) { check(); return JSON.stringify(seen); }
    if (heldFrame) { sync(heldFrame); heldFrame = undefined; await drain(world); }
    for (const card of lateCards()) { answerCard(card, 'yes'); await drain(world); }
    world.stoppedAtEnd = world.holding || world.controlLost;
    const waiting = openCard();
    if (waiting) { answerCard(waiting, ending === 'resume' ? 'yes' : 'no'); await drain(world); }
    let used;
    if (ending !== 'resume' && world.stoppedAtEnd) {
      turn++;
      const asked = await use();
      if (!openCard()) world.violate('no-card', 'a call after a Stop, in a new turn, brought no card: ' + (asked.text ?? 'no reply'));
      else { answerCard(openCard(), 'no'); await drain(world); }
      const again = await use();
      if (openCard()) { answerCard(openCard(), 'no'); await drain(world); }
      if (asked.done || again.done) world.violate('action-while-stopped', 'a call ran after a no');
      seen.push(asked.text, again.text);
    }
    if (world.stoppedAtEnd) {
      turn++;
      used = await use();
      const card = openCard();
      if (card) { answerCard(card, 'yes'); await drain(world); }
      if (!used.done) world.violate('stop-not-lifted', 'a yes on the card did not let the call go on: ' + (used.text ?? 'no reply'));
    }
    used = await use();
    seen.push(used.done, used.text?.replace(/[0-9a-f]{8,}/g, '#'));
    if (!used.done) world.violate('stop-not-lifted', 'sleight still refuses: ' + (used.text ?? 'no reply'));
    const owed = world.warned;
    const report = stopFrame(true);
    await drain(world);
    seen.push(report.settled ? report.text.replace(/[0-9a-f]{8,}/g, '#') : 'no reply');
    // In T3 only a yes clears the warning an Escape left, since no message counts there.
    if (used.done && report.settled && /unconfirmed/.test(report.text) && !world.helpers.unaccounted() && !owed)
      world.violate('false-warning', 'a Stop after a healthy call warned: ' + report.text.slice(0, 160));
    if (openCard()) world.violate('left-behind', 'a card is still open');
    check();
    return JSON.stringify(seen);
  }
  // Rule: when everything has ended, nothing is left behind.
  function check() {
    const open = world.calls.filter(c => !c.settled);
    if (open.length && !world.closed) world.violate('left-behind', 'calls never answered: ' + open.map(c => c.kind).join());
    if (!world.closed && world.reports.some(r => !r.settled)) world.violate('left-behind', 'a Stop or Interrupt was never answered');
    if (world.helpers.pending().length) world.violate('left-behind', 'helper requests still open');
    const timers = clock.waiting();
    if (timers.length) world.violate('left-behind', 'timers still waiting: ' + timers.map(t => t.ms).join());
    // A helper still holding input that no report ever warned about.
    if (!world.closed && world.helpers.live().some(helper => helper.holds.size && !helper.unconfirmed))
      world.violate('left-behind', 'a live helper still holds input');
  }
  world.dispose = async () => {
    await shutDown();
  };
  return world;
}

// ---- driver world --------------------------------------------------------------------------------------------------
// Wired as runtime-select.mjs wires them: the driver's stopControl begins a session operation, and the session
// releases with stopHeld() and resets with userPrompt().
export async function createDriverWorld({ clock }) {
  const world = createAccount(clock);
  const identity = { windowId: WINDOW.windowId, processStart: WINDOW.processStart };
  let driver, callSerial = 0;
  const session = createGlideStopSession({ control: world.panel.client, resetHelper: () => driver.userPrompt?.(),
    stopHelper: () => driver.stopHeld?.() });
  driver = createMacDriverClient({ ...world.helpers.driverOptions, platform: 'darwin',
    stopControl: { begin: (params, press) => session.begin(identity, press, callSerial) } });
  let closing;
  const lastPrompt = () => verifyPersonPrompt({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'turn_ended', arguments: { sleight_person_prompt: 'composer' }, _meta: MOD_META } }, { modHost: true });
  driver.getAXState(WINDOW.windowId, { processStart: WINDOW.processStart }).catch(() => {});
  await settle();

  function call(kind, mode) {
    const releasing = world.mayRefuse();
    const record = { layer: 'driver', kind, settled: false, disturbed: releasing, heldAtStart: releasing };
    world.calls.push(record);
    world.panel.mode = mode;
    callSerial++;
    const run = kind === 'hold' ? () => driver.modifiers(identity, [{ state: 'down', keys: ['shift'] }])
      : kind === 'read' ? () => driver.getAXState(identity.windowId, { processStart: identity.processStart })
        : () => driver.pressKey(identity, ['Return']);
    const settled = (done, error) => {
      moved();
      record.settled = true;
      record.done = done;
      record.stopped = !done && error.code === 'USER_STOPPED';
      // The call itself says input may still be down: its helper was retired, or its release is unconfirmed.
      record.lostInput = !done && (error.stopHelperRetired === true || error.stopRelease === 'unconfirmed');
      record.text = done ? 'ok' : [error.code, error.stopRelease, error.stopHelperRetired].filter(Boolean).join(' ');
      if (kind !== 'read') judge(world, record);
    };
    run().then(() => settled(true), error => settled(false, error));
  }
  function stop(person, how) {
    if (person) world.personStopped(); else { world.disturb(); world.interrupted = true; }
    // The relay follows a Stop or Interrupt by cancelling what is pending (relay.mjs, interruptTurn).
    how();
    driver.cancelPending();
    // What the Stop report is built from (checked-stop.mjs inspect).
    session.inspectInput().then(state => { if (state.ok) world.claimsReleased('inspectInput'); moved(); });
  }
  function message() {
    const held = world.holding, running = session.stopState.state().mode === 'running';
    const accepted = running || session.stopState.lift(lastPrompt());
    if (accepted) {
      // relay.mjs acknowledges the input warning on every accepted message.
      driver.acknowledgeInputWarning?.();
      if (held && (world.helpers.pending().length || world.calls.some(c => !c.settled && c.kind !== 'read')))
        world.violate('lifted-before-release', 'a message lifted Stop while a stopped call or release was still open');
      world.accepted();
    }
    return accepted;
  }

  world.enabled = () => {
    if (world.closed) return outsideEvents(world);
    const events = ['stop', 'interrupt', 'message', 'restart', 'close'];
    if (world.calls.filter(c => c.kind === 'key').length < CALL_LIMIT) events.push('key', 'key:slow-drain', 'key:slow-open');
    if (!world.calls.some(c => c.kind === 'hold')) events.push('hold');
    if (!world.calls.some(c => c.kind === 'read')) events.push('read');
    return events.concat(outsideEvents(world));
  };
  world.apply = async event => {
    if (!outsideEvent(world, event)) {
      if (event.startsWith('key')) call('key', event.split(':')[1] ?? 'fast');
      else if (event === 'hold' || event === 'read') call(event, 'fast');
      else if (event === 'stop') stop(true, () => session.stop());
      else if (event === 'interrupt') stop(false, () => session.interrupt());
      else if (event === 'message') message();
      else if (event === 'restart') { world.disturb(); driver.restart().then(moved, moved); }
      else if (event === 'close') { world.closed = true; world.disturb(); closing = driver.close().then(moved, moved); }
    }
    await settle();
  };
  world.observe = () => JSON.stringify([...world.remembered(), session.stopState.state().mode]);

  world.probe = async () => {
    const seen = [];
    await drain(world);
    if (!world.closed) {
      if (world.holding) {
        const early = world.calls.length;
        call('key', 'fast');
        await drain(world);
        seen.push(world.calls[early].done);
      }
      const accepted = message();
      await drain(world);
      // A key held on purpose is released by the next Stop, so start the check from a clean helper state.
      const before = world.calls.length;
      call('key', 'fast');
      await drain(world);
      const used = world.calls[before];
      seen.push(accepted, used.text);
      if (!accepted || !used.done)
        world.violate('stop-not-lifted', "after the person's message " + (accepted ? 'a call still fails: ' + used.text : 'Stop stayed'));
      stop(true, () => session.stop());
      await drain(world);
      const inspected = await session.inspectInput();
      seen.push(inspected.ok, inspected.glideRelease);
      if (used.done && !inspected.ok) world.violate('false-warning', 'a Stop after a healthy call was unconfirmed');
      const open = world.calls.filter(c => !c.settled);
      if (open.length) world.violate('left-behind', 'calls never settled: ' + open.map(c => c.kind).join());
      if (world.helpers.live().some(helper => helper.holds.size && !helper.unconfirmed))
        world.violate('left-behind', 'a live helper still holds input');
      // No action or release may still be registered in the driver or the session.
      message();
      await drain(world);
      if (driver.userPrompt() !== true) world.violate('left-behind', 'the driver still has an open operation');
    } else {
      const open = world.calls.filter(c => !c.settled);
      if (open.length) world.violate('left-behind', 'calls never settled after close: ' + open.map(c => c.kind).join());
    }
    if (world.helpers.pending().length) world.violate('left-behind', 'helper requests still open');
    if (clock.waiting().length) world.violate('left-behind', 'timers still waiting: ' + clock.waiting().map(t => t.ms).join());
    return JSON.stringify(seen);
  };
  world.dispose = async () => {
    closing ??= driver.close().catch(() => {});
    for (let i = 0; i < 20; i++) { await settle(); if (!clock.fireNext()) break; }
    await closing;
  };
  return world;
}
