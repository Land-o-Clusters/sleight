import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createRuntimeActionEvents } from '../plugins/sleight/lib/mac-driver/action-events.mjs';
import { createHandClient } from '../plugins/sleight/lib/hand/client.mjs';
import { createGlideStopSession } from '../plugins/sleight/lib/mac-driver/stop.mjs';
import { dragScriptFixture } from './fixtures/drag-script.mjs';
import vm from 'node:vm';
import { measureGlideStop, glideStopProbePlan } from '../bench/glide-stop-live.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { fixture as recordedRuntime, text } from './fixtures/grf1-runtime.mjs';

function fixture(t, { earlyStop = false, clipboardChanged = false, stopControl, delayedStop = false, releases } = {}) {
  const frames = [], controls = [], cancel = Promise.withResolvers();
  let active, activate, ended = 0;
  const began = new Promise(resolve => { activate = resolve; });
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const reply = (request, error, result) => child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin',
    nonce: request.nonce, id: request.id, ok: !error, ...error ? { error } : { result: request.method === 'ping' ? {
      protocol: 'sleight.driver/1', apiVersion: 2, build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS],
    } : result ?? {} } }) + '\n');
  child.stdin = new Writable({ write(bytes, encoding, done) {
    const frame = JSON.parse(bytes); frames.push(frame); done();
    if (frame.control) {
      controls.push(frame);
      if (frame.control === 'cancel') cancel.resolve();
      if (frame.control === 'cancel-before-input') {
        const release = () => reply(frame, { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user',
          unhealthy: false, delivery: 'not-sent', retry: 'safe' });
        if (releases) releases.push(release); else release();
      }
      if (frame.control === 'stop' && !delayedStop) reply(active, { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user',
        unhealthy: false, delivery: 'sent-unverified', retry: 'read-first', ...clipboardChanged ? { clipboardChanged: true } : {} });
    } else if (frame.method === 'typeText' || frame.method === 'drag') { active = frame; activate(); }
    else reply(frame);
  } });
  child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
  let stop;
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: () => child }),
    stopControl: stopControl ?? { async begin(params, onStop) { stop = onStop; if (earlyStop) onStop(); return () => { ended++; }; } } });
  t.after(() => client.close());
  return { client, frames, controls, began, cancelled: cancel.promise, stop: () => stop(), complete: (error, result) => reply(active, error, result), takeover: () => reply(active, {
    code: 'PERSON_TOOK_OVER', message: 'changed', next: 'read-again', unhealthy: false,
    delivery: 'sent-unverified', retry: 'read-first', personTookOver: true, charactersDelivered: 80, charactersPosted: 83,
  }), get ended() { return ended; } };
}
const params = { windowId: '7', processStart: '1.2', readId: 1, args: ['a'.repeat(1000)] };

for (const delivery of ['not-sent', 'sent-unverified', 'unknown'])
test('an unsupported reorder explains the limit even after window selection: ' + delivery, async t => {
  const f = fixture(t);
  const call = assert.rejects(f.client.request('drag', { ...params, args: [1, 2, {reorder:true}] }), error => {
    assert.equal(error.code, 'ACTION_UNSUPPORTED');
    const out = formatMacDriverError(error, { method:'drag', action:true });
    assert.match(out, /Reorder needs.*same web page.*Chromium.*No drag was sent/);
    assert.equal(error.delivery, delivery);
    assert.equal(error.retry, delivery === 'not-sent' ? 'safe' : 'read-first');
    assert.match(out, /native.*app\.drag\(from,to\)/i);
    assert.doesNotMatch(out, /Do not retry/);
    return true;
  });
  await f.began;
  f.complete({ code:'ACTION_UNSUPPORTED', next:DRIVER_CODES.ACTION_UNSUPPORTED.next, unhealthy:false,
    message:'Reorder unavailable.', delivery, retry:delivery === 'not-sent' ? 'safe' : 'read-first',
    pointerRefusal:'reorder', clipboard:'untouched' });
  await call;
});

for (const kind of ['lease', 'takeover', 'stop', 'malformed', 'unrelated'])
test('native drag release travels through the client and Stop progress on ' + kind, { timeout: 3000 }, async t => {
  let revoked = false, reader, click;
  const session = createGlideStopSession({
    control: { async beginGlideStop(_, stop) { click = stop; return () => {}; } },
    stopHelper: () => f.client.stopHeld(),
  });
  session.setStopHandler(() => session.stop(), entry => { reader = entry; return () => {}; });
  const f = fixture(t, { delayedStop: true, stopControl: { begin: (_, stop) => session.begin({}, stop, 41) } });
  const code = kind === 'stop' ? 'USER_STOPPED' : 'PERSON_TOOK_OVER';
  const method = kind === 'unrelated' ? 'typeText' : 'drag';
  const returned = method === 'drag' && kind !== 'malformed';
  const call = assert.rejects(f.client.request(method, method === 'drag' ? { ...params, args: [1, 2] } : params, {
    checkActive() { if (revoked) throw Object.assign(new Error('lease'), { code: 'LEASE_REFUSED' }); },
  }), error => {
    assert.equal(error.code, revoked ? 'LEASE_REFUSED' : code);
    assert.equal(error.rowReturned, returned ? true : undefined);
    const text = formatMacDriverError(error, { method, action: true });
    assert.equal(text.includes('Sent a release at the starting point. The row may have moved. Check the list.'), returned);
    return true;
  });
  await f.began;
  if (kind === 'lease') { revoked = true; await f.cancelled; }
  if (kind === 'stop') { click(); await tick(); assert.ok(f.controls.some(frame => frame.control === 'stop')); }
  f.complete({ code, next: DRIVER_CODES[code].next, unhealthy: false, message: 'stopped',
    delivery: 'sent-unverified', retry: 'read-first', stopRelease: 'posted', rowReturned: kind === 'malformed' ? 'true' : true });
  await call;
  assert.equal(reader.read()?.rowReturned, returned ? true : undefined);
});

for (const release of ['posted', 'unconfirmed', undefined])
test('an in-flight Stop needs a final native release receipt: ' + release, async t => {
  const f = fixture(t, { delayedStop: true });
  const session = createGlideStopSession({ stopHelper: () => f.client.stopHeld() });
  const call = assert.rejects(f.client.request('typeText', params), { code: 'USER_STOPPED' });
  await f.began;
  session.stop();
  await tick();
  assert.ok(f.controls.some(frame => frame.control === 'stop'));
  f.complete({ code: 'USER_STOPPED', next: 'stop-tell-user', unhealthy: false, message: 'stopped',
    delivery: 'sent-unverified', retry: 'read-first', stopRelease: release });
  await call;
  assert.equal((await session.inspectInput()).ok, release === 'posted');
});

for (const up of [false, true]) test('retiring a helper with modifiers, matching key up=' + up, async t => {
  const { client } = fixture(t);
  const change = state => client.request('modifiers', { ...params, args: [{ keys: ['shift'], state }] });
  await change('down');
  if (up) await change('up');
  await client.restart();
  assert.equal(await client.stopHeld(), up ? 'idle' : undefined);
});

test('a posted Stop cannot cover an Interrupt with a missing receipt', async () => {
  const receipts = [undefined, 'posted'];
  const session = createGlideStopSession({ stopHelper: () => receipts.shift() });
  session.interrupt();
  session.stop();
  assert.equal((await session.inspectInput()).ok, false);
});

test('a later release can cover a settled Interrupt without another input action', async () => {
  const receipts = [undefined, 'posted'];
  const session = createGlideStopSession({ stopHelper: () => receipts.shift() });
  session.interrupt();
  assert.equal((await session.inspectInput()).ok, false);
  session.stop();
  assert.deepEqual(await session.inspectInput(), { ok: true, glideRelease: 'posted' });
});

async function checkDriverRelease(t, timing, first) {
  const ack = Promise.withResolvers(), draining = Promise.withResolvers(), releases = [];
  let click, ends = 0, finished = false, collected = false, unregisters = 0, reader;
  const session = createGlideStopSession({
    control: { async beginGlideStop(_, stop) {
      click = stop;
      return Object.assign(() => { ends++; }, { drain() { draining.resolve(); return ack.promise; } });
    } },
    stopHelper: () => f.client.stopHeld(),
  });
  session.setStopHandler(() => session.stop(), entry => { reader = entry; return () => { unregisters++; }; });
  const f = fixture(t, { releases, stopControl: { begin: (_, stop) => session.begin({}, stop, 41) } });
  const call = f.client.request('typeText', params).finally(() => { finished = true; });
  await f.began;
  const progress = { charactersPosted: 83, charactersDelivered: 80 };
  f.complete(undefined, { delivery: 'sent-unverified', ...progress });
  await draining.promise;
  session.interrupt();
  const collection = session.settled().then(() => { collected = true; });
  await tick();
  assert.equal(releases.length, 1);
  if (timing === 'during drain') click();
  ack.resolve();
  await tick();
  assert.equal(ends, 1);
  if (timing === 'after retirement') session.stop({ by: 'peer-runtime' });
  await tick();
  assert.equal(releases.length, timing === 'single' ? 1 : 2);
  if (timing !== 'single') releases[first]();
  await tick();
  const early = { finished, collected, unregisters, progress: reader.read() };
  releases[timing === 'single' ? 0 : 1 - first]();
  await Promise.all([call, collection, session.settled()]);
  assert.deepEqual(early, { finished: false, collected: false, unregisters: 0, progress });
  assert.deepEqual([ends, unregisters], [1, 1]);
}

for (const [timing, first] of [['during drain', 0], ['during drain', 1], ['after retirement', 0]])
test('driver waits for both release replies when Stop follows Interrupt ' + timing + ', first=' + first, async t => {
  await checkDriverRelease(t, 'single');
  await checkDriverRelease(t, timing, first);
});

test('a Stop draining a paused drag retains the release warning through the relay', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  let begin, click;
  const f = fixture(t, { delayedStop: true, stopControl: { begin: (...args) => begin(...args) } });
  const runtime = await recordedRuntime(t, {
    app: 'Safari', title: 'sleight benchmark — Book a trip · Skyway', bundleId: 'com.apple.Safari', tree: 'travelShown',
    stopControl: {
      setStopInput: bind => { begin = bind; }, stopHeld: () => f.client.stopHeld(),
      async beginGlideStop(_, stop) { click = stop; return Object.assign(() => {}, { drain() { click(); } }); }, close() {},
    },
    async act(method, target) {
      const pending = f.client.request(method, target);
      await f.began;
      f.complete(undefined, { personPaused: true, delivery: 'unknown', retry: 'read-first', rowReturned: true,
        note: 'Paused. Sent a release at the starting point. The row may have moved. Check the list.' });
      return pending;
    },
  });
  const out = text(await runtime.js('await app.drag(11,13,{reorder:true});'));
  assert.deepEqual(runtime.inputs(), [['drag', 11, 13, {reorder:true}]], out);
  assert.match(out, /USER_STOPPED.*Sent a release at the starting point\. The row may have moved\. Check the list\./, out);
});

for (const source of ['panel', 'cancel', 'pause', 'pauseRead', 'watchdogText']) test('R5 partial receipt crosses REPL, driver, session and relay, ' + source,
  { skip: replWorkerSkip, timeout: 10000 }, async t => {
    let begin, click;
    const f = fixture(t, { delayedStop: true, stopControl: { begin: (...args) => begin(...args) } });
    const runtime = await recordedRuntime(t, {
      app: 'Safari', title: 'sleight benchmark — Book a trip · Skyway', bundleId: 'com.apple.Safari', tree: 'travelShown',
      stopControl: {
        setStopInput: bind => { begin = bind; }, stopHeld: () => f.client.stopHeld(),
        async beginGlideStop(_, stop) {
          click = stop;
          return Object.assign(() => {}, { drain() { if (source === 'pause') click(); } });
        }, close() {},
      },
      async act(method, target) {
        assert.equal(method, 'typeText');
        const pending = f.client.request(method, target);
        await f.began;
        if (source === 'pause') {
          f.complete(undefined, { personPaused: true, delivery: 'unknown', retry: 'read-first', charactersDelivered: 80 });
          return pending;
        }
        if (source === 'panel') click(); else runtime.cancelCurrent();
        await new Promise(resolve => setImmediate(resolve));
        if (source === 'pauseRead' || source === 'watchdogText') {
          const expired = source === 'watchdogText';
          f.complete({ code: expired ? 'DEADLINE_EXCEEDED' : 'USER_STOPPED', next: expired ? DRIVER_CODES.DEADLINE_EXCEEDED.next : 'stop-tell-user',
            unhealthy: expired, message: 'fixture', delivery: 'unknown', retry: 'read-first', charactersDelivered: 80 });
          return pending;
        }
        f.complete({ code: 'USER_STOPPED', next: 'stop-tell-user', unhealthy: false, message: 'stopped',
          delivery: 'sent-unverified', retry: 'read-first', charactersPosted: 83, charactersDelivered: 80 });
        return pending;
      },
    });
    const result = text(await runtime.js('await app.typeText("a".repeat(1000));'));
    const deliveredOnly = ['pause', 'pauseRead', 'watchdogText'].includes(source);
    if (deliveredOnly) assert.doesNotMatch(result, /posted/);
    assert.match(result, deliveredOnly ? /USER_STOPPED.*unconfirmed.*80 delivered.*Read the app again/
      : /USER_STOPPED.*unconfirmed.*83 posted, 80 delivered.*Read the app again/, result);
    assert.equal(f.controls.filter(row => row.control === 'stop').length, source === 'pause' ? 0 : 1);
  });

for (const [release, hostFirst] of [['posted'], ['unconfirmed'], [], ['posted', true], ['unconfirmed', true]])
test('R1/A4 host loss through REPL, native release=' + release + ', host first=' + !!hostFirst,
  { skip: replWorkerSkip, timeout: 10000 }, async t => {
    let begin;
    const host = hostFirst && handFixture(t);
    const f = fixture(t, { delayedStop: true, stopControl: { begin: (...args) => begin(...args) } });
    const runtime = await recordedRuntime(t, {
      app: 'Safari', title: 'sleight benchmark — Book a trip · Skyway', bundleId: 'com.apple.Safari', tree: 'travelShown',
      stopControl: {
        setStopInput: bind => { begin = bind; }, stopHeld: () => f.client.stopHeld(),
        async beginGlideStop(_, stop) {
          if (host) return host.control.beginGlideStop({ windowId: '7', pid: 42 }, stop);
          return Object.assign(() => {}, { async drain() {
            throw Object.assign(Error(), { code: 'HAND_HOST_UNAVAILABLE', delivery: 'unknown', retry: 'read-first' });
          } });
        }, close() {},
      },
      async act(method, target) {
        const pending = f.client.request(method, target);
        await f.began;
        const sealed = release && Object.freeze({ code: 'USER_STOPPED', next: 'stop-tell-user', unhealthy: release === 'unconfirmed',
          message: 'stopped', delivery: 'sent-unverified', retry: 'read-first', stopRelease: release, charactersPosted: 83,
          charactersDelivered: 80, ...hostFirst ? { physicalEscape: true } : {} });
        if (hostFirst) {
          host.child.emit('exit', 65);
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(f.controls.filter(row => row.control === 'stop').length, 1);
        }
        if (sealed) f.complete(sealed);
        else f.complete(undefined, { delivery: 'sent-unverified' });
        return pending;
      },
    });
    const result = text(await runtime.js('await app.typeText("a".repeat(1000));'));
    assert.match(result, release ? /USER_STOPPED/ : /HAND_HOST_UNAVAILABLE/, result);
    assert.match(result, /retry=read-first/, result);
    if (release) for (const fact of ['stopHost=unavailable', 'stopRelease=' + release, 'charactersPosted=83', 'charactersDelivered=80'])
      assert.ok(result.includes(fact), result);
    else assert.doesNotMatch(result, /USER_STOPPED/);
  });

function handFixture(t, outcome, clicked) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.pid = 999999; child.kill = () => {};
  child.stdin = new Writable({ write(line, encoding, done) {
    const frame = JSON.parse(line); done();
    if (frame.hand !== 'glide-stop') return;
    const emit = (phase, token = frame.token) => child.stdout.write(JSON.stringify({
      hand: frame.hand, nonce: frame.nonce, token, phase }) + '\n');
    setImmediate(() => {
      if (frame.phase === 'begin') emit('ready');
      else {
        emit('stop', 'b'.repeat(32));
        if (clicked) emit('stop');
        if (!outcome?.startsWith('silent')) { emit('ended'); emit('stop'); }
      }
    });
  } });
  const control = createHandClient({ setting: () => ({ enabled: false }), permissions: null, usage: null,
    watch: () => undefined, built: () => true, prepare: async () => ({ status: 'ready', spawn: () => child }) });
  t.after(() => control.close());
  return { child, control };
}

for (const outcome of ['takeover', 'success', 'pause', 'fault', 'silent', 'silent-stop'])
for (const clicked of outcome.startsWith('silent') ? [false] : [false, true]) test('B1/R1 drain before ' + outcome + ', click=' + clicked, async t => {
  const { control } = handFixture(t, outcome, clicked);
  const session = createGlideStopSession({ control });
  let counts;
  session.setStopHandler(progress => { counts = progress?.read?.(); session.stop(); });
  const f = fixture(t, { stopControl: { begin: (_, stop) => session.begin({ windowId: '7', pid: 42 }, stop, 41) } });
  const action = f.client.request('typeText', params);
  await f.began;
  if (outcome === 'takeover') f.takeover();
  else if (outcome === 'silent-stop') f.complete({ code: 'USER_STOPPED', next: 'stop-tell-user', message: 'stopped',
    unhealthy: false, stopRelease: 'posted', delivery: 'sent-unverified', retry: 'read-first', charactersDelivered: 80, charactersPosted: 83 });
  else if (outcome === 'fault') f.complete({ code: 'TARGET_CHANGED', next: 'read-again', message: 'changed',
    unhealthy: false, delivery: 'sent-unverified', retry: 'read-first', charactersDelivered: 80, charactersPosted: 83 });
  else f.complete(undefined, outcome === 'pause' ? { personPaused: true, delivery: 'not-sent', retry: 'read-first' }
    : { delivery: 'sent-unverified', charactersDelivered: 80, charactersPosted: 83 });
  if (outcome === 'silent-stop') {
    await assert.rejects(action, { code: 'USER_STOPPED', stopHostUnavailable: true, stopRelease: 'posted',
      delivery: 'sent-unverified', retry: 'read-first', charactersDelivered: 80, charactersPosted: 83 });
    await assert.rejects(f.client.request('click', params), { code: 'USER_STOPPED' });
  } else if (outcome === 'silent') {
    await assert.rejects(action, { code: 'HAND_HOST_UNAVAILABLE', delivery: 'unknown', retry: 'read-first' });
    await assert.rejects(f.client.request('click', params), { code: 'USER_STOPPED' });
  } else if (['takeover', 'fault'].includes(outcome)) {
    await assert.rejects(action, { code: clicked ? 'USER_STOPPED' : outcome === 'fault' ? 'TARGET_CHANGED' : 'PERSON_TOOK_OVER',
      charactersDelivered: 80, charactersPosted: 83 });
  } else assert.equal((await action).delivery, outcome === 'pause' ? 'not-sent' : 'sent-unverified');
  assert.equal(session.stopState.stopped(), clicked || outcome.startsWith('silent'));
  if (outcome === 'silent') assert.equal(session.stopState.state().by, 'control-lost');
  if (clicked) {
    await assert.rejects(f.client.request('click', params), { code: 'USER_STOPPED' });
    if (outcome !== 'pause') assert.deepEqual(counts, { charactersPosted: 83, charactersDelivered: 80 });
  }
});

test('a person stop bypasses an in-flight request, preserves USER_STOPPED and closes its control', async t => {
  const f = fixture(t), call = f.client.request('typeText', params);
  const rejected = assert.rejects(call, { code: 'USER_STOPPED', next: 'stop-tell-user', delivery: 'sent-unverified' });
  await f.began; f.stop(); await rejected;
  assert.equal(f.controls.length, 1); assert.equal(f.controls[0].call, f.frames.find(row => row.method === 'typeText').id);
  assert.equal(f.ended, 1);
});

test('stop refuses later input until a new prompt, and stale callbacks cannot stop the next call', async t => {
  const f = fixture(t), call = f.client.request('typeText', params);
  const rejected = assert.rejects(call, { code: 'USER_STOPPED' });
  await f.began; f.stop(); await rejected;
  await assert.rejects(f.client.request('click', { ...params, args: [1] }), { code: 'USER_STOPPED', delivery: 'not-sent' });
  await f.client.ping();
  await f.client.userPrompt();
  await f.client.request('click', { ...params, args: [1] });
  f.stop();
  assert.equal(f.controls.filter(row => row.control === 'stop').length, 1);
});

test('action events distinguish a user stop from an ordinary failed action', async () => {
  const records = [], events = createRuntimeActionEvents({ defer: fn => fn() });
  events.connect(record => { records.push(record); });
  await assert.rejects(events.run('typeText', params, {}, async () => {
    throw Object.assign(Error('stopped'), { code: 'USER_STOPPED', delivery: 'sent-unverified' });
  }));
  assert.equal(records.at(-1).outcome.userStopped, true);
  events.close();
});

test('Stop works with artwork off and accepts only its host nonce and current control token', async t => {
  const child = new EventEmitter(), sent = [];
  child.stdout = new PassThrough();
  child.stdin = new Writable({ write(line, encoding, done) {
    const frame = JSON.parse(line); sent.push(frame); done();
    if (frame.hand === 'glide-stop' && frame.phase === 'begin') queueMicrotask(() => {
      child.stdout.write(JSON.stringify({ hand: 'glide-stop', nonce: frame.nonce, token: frame.token, phase: 'ready' }) + '\n');
    });
  } });
  child.kill = () => {}; child.pid = 999999;
  const client = createHandClient({ setting: () => ({ enabled: false }), permissions: null, usage: null,
    watch: () => undefined, built: () => true, prepare: async () => ({ status: 'ready', spawn: () => child }) });
  t.after(() => client.close());
  let stops = 0;
  const end = await client.beginGlideStop({ windowId: '7', pid: 42 }, () => { stops++; });
  const frame = sent.find(row => row.hand === 'glide-stop');
  for (const invalid of [{ nonce: 'b'.repeat(64) }, { token: 'b'.repeat(32) }, { extra: true }]) {
    child.stdout.write(JSON.stringify({ hand: 'glide-stop', nonce: frame.nonce, token: frame.token, phase: 'stop', ...invalid }) + '\n');
  }
  assert.equal(stops, 0);
  const click = { hand: 'glide-stop', nonce: frame.nonce, token: frame.token, phase: 'stop' };
  child.stdout.write(JSON.stringify(click) + '\n'); assert.equal(stops, 1);
  end(); child.stdout.write(JSON.stringify(click) + '\n'); assert.equal(stops, 1);
  assert.equal(sent.at(-1).phase, 'end');
});

test('stepped drag stops while holding and sends only its button release afterward', () => {
  let stopped = false, boundary;
  const f = dragScriptFixture({ background: true, selection: '', areaRole: 'AXGroup', onDelay() {
    if (!stopped && f.pidEvents.some(event => event.type === 1)) { stopped = true; boundary = f.pidEvents.length; }
  } });
  f.context.shouldStop = () => stopped;
  vm.runInContext(`dragStopChannel = () => {
    if (shouldStop()) throw Object.assign(new Error('USER_STOPPED'), { code: 'USER_STOPPED' });
  };`, f.context);
  const result = f.run({ app: 'com.apple.TextEdit', windowId: 11, from: [26.6, 38.5], to: [150, 38.5], dp2: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /USER_STOPPED/);
  assert.equal(stopped, true, 'Stop arrived after button down');
  assert.deepEqual(f.pidEvents.slice(boundary).map(event => event.type), [2], 'only mouse-up after Stop');
  assert.equal(f.events.length, 0, 'no foreground fallback');
  assert.equal(f.textWrites.length, 0, 'no text repair');
});

test('attended probe requires ten person stops, delivery within 500 ms and zero held input', async () => {
  let time = 0, starts = 0;
  const adapter = { check: async () => {}, resetPrompt: async () => {},
    begin: async () => { starts++; return { result: Promise.resolve().then(() => {
      throw Object.assign(Error('stopped'), { code: 'USER_STOPPED', next: 'stop-tell-user' });
    }).catch(error => { return Promise.reject(error); }) }; },
    personStop: async () => ({ person: true, at: time }), now: () => time + 20,
    held: async () => ({ buttons: 0, keys: 0, modifiers: 0, elapsedMs: 20, lastInputAt: 20, lateInput: 0, systemKeys: 0, systemButtons: 0, latched: true }) };
  assert.equal(glideStopProbePlan.trials, 10);
  assert.equal((await measureGlideStop(adapter)).passed, 10); assert.equal(starts, 10);
  await assert.rejects(measureGlideStop({ ...adapter, held: async () => ({ ...await adapter.held(), elapsedMs: 501 }) }), { message: 'STOP_QUALIFICATION_FAILED' });
  await assert.rejects(measureGlideStop({ ...adapter, held: async () => ({ buttons: 0, keys: 0, modifiers: 1 }) }),
    { message: 'STOP_QUALIFICATION_FAILED' });
});


test('a stop on the first UI frame requests only cancellation and held-input cleanup', async t => {
  const f = fixture(t, { earlyStop: true });
  await assert.rejects(f.client.request('typeText', params), { code: 'USER_STOPPED', delivery: 'not-sent' });
  assert.equal(f.controls.at(-1).control, 'cancel-before-input');
  assert.equal(f.frames.filter(frame => frame.method === 'typeText' && !frame.control).length, 0);
  assert.equal(f.ended, 1);
});


test('a simultaneous clipboard change cannot replace the person Stop outcome', async t => {
  const f = fixture(t, { clipboardChanged: true }), call = f.client.request('typeText', params);
  const rejected = assert.rejects(call, { code: 'USER_STOPPED', clipboardChanged: true });
  await f.began; f.stop(); await rejected;
});
