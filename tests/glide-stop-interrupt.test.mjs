import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createGlideStopSession } from '../plugins/sleight/lib/mac-driver/stop.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const meta = { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) };
async function variant(path, before, after, name) {
  const url = new URL(path, import.meta.url), source = readFileSync(url, 'utf8');
  assert.ok(source.includes(before), 'mutation anchor missing: ' + before);
  const changed = source.replace(before, after).replace(/(from\s*|import\s*\()(['"])(\.[^'"]+)\2/g,
    (_, prefix, quote, relative) => prefix + quote + new URL(relative, url).href + quote)
    .replace(/new URL\((['"])(\.[^'"]+)\1,\s*import.meta.url\)/g,
      (_, quote, relative) => `new URL(${JSON.stringify(new URL(relative, url).href)})`);
  return (await import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64')))[name];
}
let relayCreate = createRelay, ownCreate = createOwnRuntime;
if (process.env.INT22D_MUTANT === 'b-latch') relayCreate = await variant('../plugins/sleight/lib/relay.mjs',
  'else nativeSession?.interrupt?.();', 'else nativeSession?.stop?.();', 'createRelay');
if (process.env.INT22D_MUTANT === 'b-person') relayCreate = await variant('../plugins/sleight/lib/relay.mjs',
  "const privateFrame = ['sleight_stop',", 'const privateFrame = [', 'createRelay');
if (process.env.INT22D_MUTANT === 'b-wire') ownCreate = await variant('../plugins/sleight/lib/runtime-select.mjs',
  'safety.interrupt = stopSession.interrupt;', '', 'createOwnRuntime');
if (process.env.INT22D_MUTANT === 'b-refusal') relayCreate = await variant('../plugins/sleight/lib/relay.mjs',
  'if (nativeRuntime && stopState.stopped() && stopFinished)', 'if (false)', 'createRelay');

function fixture(mod = false, { inspectOk = true, releaseOk = true, collecting, panelEnd, release, onCollect, routedStopNotice } = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, replies = [];
  let click, releases = 0, stops = 0, interrupts = 0, cancels = 0, reports = 0, id = 0;
  const session = createGlideStopSession({ control: { async beginGlideStop(_, stop) { click = stop; return panelEnd ?? (() => {}); } },
    stopHelper: () => { releases++; return release?.(releases); }, resetHelper: () => true });
  clientOut.on('data', bytes => replies.push(...String(bytes).trim().split('\n').map(JSON.parse)));
  serverIn.on('data', bytes => {
    for (const line of String(bytes).trim().split('\n')) {
      const row = JSON.parse(line);
      if (row.id !== undefined && row.params?.name !== 'js') serverOut.write(JSON.stringify({ id: row.id, result: { content: [] } }) + '\n');
    }
  });
  const relay = relayCreate({ clientIn, clientOut, serverIn, serverOut, nativeMac: true, modHost: () => mod,
    nativeSession: { ...session, setPolicy() {},
      stop() { stops++; return session.stop(); }, interrupt() { interrupts++; return session.interrupt(); },
      cancelPending() { cancels++; } },
    ...!releaseOk ? { inputLease: { releaseChecked() { throw Error('lease release unconfirmed'); }, close() {}, release() {} } } : {},
    changeReview: false, idleTurnEndMs: 0, stopGraceMs: 1, stderr: { write() {} },
    routedStopNotice,
    stopEngine: async () => { onCollect?.(); await session.settled(); await collecting; return { collected: true }; },
    restartEngine: async () => ({ serverIn, serverOut }), inspectInput: async () => ({ ok: inspectOk }),
    onStopReported: () => { reports++; } });
  return { session, counts: () => ({ releases, stops, interrupts, cancels, reports }),
    send(row) { clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...row }) + '\n'); },
    replies, late: id => serverOut.write(JSON.stringify({ id, result: { content: [{ type: 'text', text: '999 characters delivered' }] } }) + '\n'),
    async call(name, args = {}, attribution) {
      const callId = ++id;
      clientIn.write(JSON.stringify({ id: callId, method: 'tools/call', params: { name, arguments: args,
        ...attribution ? { _meta: attribution } : {} } }) + '\n');
      for (let n = 0; n < 100 && !replies.some(row => row.id === callId); n++) await tick();
      const reply = replies.find(row => row.id === callId);
      assert.ok(reply, 'relay replied'); return reply;
    },
    clickControl() { click(); },
    async stop() {
      const end = await session.begin({}, () => {}); click(); await end();
      for (let n = 0; n < 100 && !reports; n++) await tick();
      assert.equal(reports, 1);
    },
    close() { relay.dispose(); streams.forEach(stream => stream.destroy()); },
  };
}

async function checkRelayRelease(timing, first) {
  const ack = Promise.withResolvers(), releases = [Promise.withResolvers(), Promise.withResolvers()];
  let ends = 0, collecting = false, finished = false;
  const f = fixture(true, {
    panelEnd: Object.assign(() => { ends++; }, { drain: () => ack.promise }),
    release: n => releases[n - 1].promise, onCollect() { collecting = true; },
    routedStopNotice: timing === 'after retirement',
  });
  const answers = () => f.replies.filter(row => row.id === 41);
  try {
    f.send({ id: 41, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getState()' } } });
    await tick();
    const finish = await f.session.begin({}, () => {}, 41);
    f.send({ method: 'notifications/cancelled', params: { requestId: 41 } });
    await tick();
    assert.ok(collecting);
    const done = finish().then(() => { finished = true; });
    if (timing === 'during drain') f.clickControl();
    ack.resolve();
    await tick();
    assert.equal(ends, 1);
    if (timing === 'after retirement') f.send({ method: 'notifications/sleight/peer-stop' });
    await tick();
    assert.equal(f.counts().releases, timing === 'single' ? 1 : 2);
    assert.throws(f.session.check, { code: 'USER_STOPPED', interrupted: timing === 'single' });
    if (timing !== 'single') releases[first].resolve();
    await tick();
    const early = { finished, replies: answers().length };
    finish.recordProgress({ charactersPosted: 83, charactersDelivered: 80 });
    releases.forEach(r => r.resolve());
    await done;
    await f.session.settled();
    await tick();
    assert.equal(answers().length, 1);
    assert.match(answers()[0].result.content[0].text, /USER_STOPPED.*83 posted, 80 delivered/);
    assert.deepEqual(early, { finished: false, replies: 0 });
    assert.equal(ends, 1);
  } finally { ack.resolve(); releases.forEach(r => r.resolve()); f.close(); }
}

for (const [timing, first] of [['during drain', 0], ['during drain', 1], ['after retirement', 0]])
test('relay retains late counts when Stop follows Interrupt ' + timing + ', first=' + first, async () => {
  await checkRelayRelease('single');
  await checkRelayRelease(timing, first);
});

for (const source of ['panel', 'cancel'])
for (const timing of ['before', 'late', 'after-worker', 'missing', 'other', 'invalid', 'delivered', 'finished']) test('R5 relay keeps only trusted stopped-call counts, ' + source + ' ' + timing, async () => {
  let collect;
  const f = fixture(true, { collecting: new Promise(resolve => { collect = resolve; }) });
  try {
    f.send({ id: 41, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getState()' } } });
    await tick();
    let end = await f.session.begin({}, () => {}, timing === 'other' ? 42 : 41);
    const progress = () => end.recordProgress?.({ charactersPosted: 83, charactersDelivered: 80 });
    if (['before', 'other', 'invalid'].includes(timing)) progress();
    if (timing === 'finished') {
      progress(); await end();
      if (source === 'panel') end = await f.session.begin({}, () => {}, 41);
    }
    if (source === 'panel') f.clickControl();
    else f.send({ method: 'notifications/cancelled', params: { requestId: 41 } });
    if (timing === 'late') progress();
    if (timing === 'invalid') end.recordProgress?.({ charactersPosted: 80, charactersDelivered: 83 });
    if (timing === 'delivered') end.recordProgress?.({ charactersDelivered: 80 });
    if (timing !== 'before') { f.late(41); await tick(); }
    if (timing === 'after-worker') progress();
    collect(); await end();
    for (let n = 0; n < 100 && !f.counts().reports; n++) await tick();
    const answers = f.replies.filter(row => row.id === 41);
    assert.equal(answers.length, 1);
    const line = answers[0].result.content[0].text;
    assert.match(line, /USER_STOPPED.*unconfirmed.*Read the app again/);
    assert.doesNotMatch(line, /999/);
    if (['before', 'late', 'after-worker'].includes(timing)) assert.match(line, /83 posted, 80 delivered/);
    else if (timing === 'delivered') { assert.match(line, /80 delivered/); assert.doesNotMatch(line, /posted/); }
    else assert.match(line, /progress unknown/i);
  } finally { collect(); f.close(); }
});

test('a late drag release reaches just its stopped caller after the worker exits', async () => {
  const collecting = Promise.withResolvers();
  const f = fixture(true, { collecting: collecting.promise });
  try {
    f.send({ id: 41, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getState()' } } });
    await tick();
    const end = await f.session.begin({}, () => {}, 41);
    f.clickControl();
    f.late(41); await tick();
    end.recordProgress({ rowReturned: true });
    collecting.resolve(); await end();
    for (let n = 0; n < 100 && !f.counts().reports; n++) await tick();
    const answers = f.replies.filter(row => row.id === 41);
    assert.equal(answers.length, 1);
    assert.match(answers[0].result.content[0].text, /USER_STOPPED.*Sent a release at the starting point\. The row may have moved\. Check the list\./);
  } finally { collecting.resolve(); f.close(); }
});

test('F5 host cancellation interrupts only its pending Glide call and releases the session', async () => {
  const f = fixture(true);
  try {
    const end = await f.session.begin({}, () => {});
    f.send({ id: 41, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.getState()' } } });
    await tick();
    const cancel = requestId => f.send({ method: 'notifications/cancelled', params: { requestId } });
    cancel(42);
    assert.doesNotThrow(f.session.check);
    cancel(41);
    assert.throws(f.session.check, { code: 'USER_STOPPED', interrupted: true });
    await end();
    for (let n = 0; n < 100 && !f.counts().reports; n++) await tick();
    assert.equal(f.counts().interrupts, 1);
    assert.equal(f.counts().reports, 1);
    assert.match(f.replies.find(row => row.id === 41).result.content[0].text, /^USER_STOPPED: .*unconfirmed/);
    cancel(41);
    assert.equal(f.counts().interrupts, 1);
    assert.doesNotThrow(f.session.check);
  } finally { f.close(); }
});

test('INT22D Interrupt cancels the current action and releases holds without latching the session', async () => {
  const f = fixture();
  try {
    let cancelled = 0;
    const end = await f.session.begin({}, () => { cancelled++; });
    const interrupt = f.call('turn_ended', { hook_event_name: 'Interrupt' });
    assert.throws(f.session.check, { code: 'USER_STOPPED' }, 'input stays blocked during release');
    await end(); await interrupt;
    assert.equal(cancelled, 1);
    assert.deepEqual(f.counts(), { releases: 1, stops: 0, interrupts: 1, cancels: 1, reports: 1 });
    assert.doesNotThrow(f.session.check, 'Interrupt must permit the next action');
    assert.notEqual((await f.call('js_reset')).result?.isError, true, 'Interrupt must not leave the relay closing');
  } finally { f.close(); }
});

test('INT22D only the person control and attributed slash Stop latch', async () => {
  for (const via of ['control', 'slash']) {
    const f = fixture(via === 'slash');
    try {
      if (via === 'control') await f.stop();
      else await f.call('turn_ended', { sleight_stop: true }, meta);
      assert.equal(f.counts().stops, 1, via);
      assert.throws(f.session.check, { code: 'USER_STOPPED' });
      for (const args of [{ hook_event_name: 'Stop' }, { hook_event_name: 'Interrupt' }, { sleight_stop: true },
        { hook_event_name: 'Stop', sleight_glide_turn_end: true }]) {
        await f.call('turn_ended', args);
        assert.throws(f.session.check, { code: 'USER_STOPPED' }, 'model calls cannot clear a person Stop');
      }
    } finally { f.close(); }
  }
});

test('INT22D a model sleight_stop cannot enter the person-only path', async () => {
  for (const mod of [false, true]) {
    const f = fixture(mod);
    try {
      const result = await f.call('turn_ended', { sleight_stop: true });
      assert.equal(result.result.isError, true, 'model Stop must be refused');
      assert.deepEqual(f.counts(), { releases: 0, stops: 0, interrupts: 0, cancels: 0, reports: 0 });
      assert.doesNotThrow(f.session.check);
    } finally { f.close(); }
  }
});

test('INT22D a person Stop during transient interruption remains latched after cleanup', async () => {
  let release;
  const session = createGlideStopSession({ control: { async beginGlideStop() { return () => {}; } },
    stopHelper: () => new Promise(resolve => { release = resolve; }) });
  const end = await session.begin({}, () => {});
  assert.equal(session.interrupt(), true); await tick();
  const first = release;
  assert.equal(session.stop(), true); await tick();
  first(); release(); await end(); await session.settled();
  assert.throws(session.check, { code: 'USER_STOPPED' });
});

test('INT22D the real runtime wires nonlatching interruption and releases its helper', async () => {
  let released = 0, resets = 0;
  const runtime = ownCreate({ driver: { request() {}, close() {}, restart() {},
    userPrompt() { resets++; return true; }, stopHeld() { released++; } }, lease: { close() {}, release() {} } });
  try {
    assert.equal(typeof runtime.safety.interrupt, 'function');
    runtime.safety.interrupt();
    await tick(); await tick();
    assert.equal(released, 1); assert.equal(resets, 1);
    assert.equal(runtime.safety.stop(), true, 'the interrupt left no persistent latch');
  } finally { await runtime.close(); }
});

test('INT22D the person control can latch while an Interrupt is collecting', async () => {
  const f = fixture();
  try {
    const end = await f.session.begin({}, () => {});
    const interrupted = f.call('turn_ended', { hook_event_name: 'Interrupt' });
    f.clickControl();
    await end(); await interrupted;
    assert.equal(f.counts().interrupts, 1);
    assert.equal(f.counts().stops, 1, 'the person Stop must survive current collection');
    assert.throws(f.session.check, { code: 'USER_STOPPED' });
    assert.equal((await f.call('js_reset')).result.isError, true);
  } finally { f.close(); }
});

test('INT22D an Interrupt with unconfirmed lease cleanup keeps the relay closed without a person latch', async () => {
  const f = fixture(false, { releaseOk: false });
  try {
    await f.call('turn_ended', { hook_event_name: 'Interrupt' });
    assert.equal(f.counts().stops, 0);
    assert.doesNotThrow(f.session.check);
    assert.equal((await f.call('js_reset')).result.isError, true, 'unconfirmed input cleanup must not resume automatically');
  } finally { f.close(); }
});


test('INT22D repeated Interrupt explains what clears a collected person Stop', async () => {
  for (const mod of [false, true]) {
    const f = fixture(mod);
    try {
      if (mod) await f.call('turn_ended', { sleight_person_prompt: 'composer' }, meta);
      await f.stop();
      const reply = await f.call('turn_ended', { hook_event_name: 'Interrupt' });
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0].text, mod ? /Stop holds until the person's \/sleight resume/ : /start a new session/,
        'a collected Stop must explain its reset rather than claim pending collection');
      assert.throws(f.session.check, { code: 'USER_STOPPED' });
      assert.equal(f.counts().interrupts, 0, 'the refused call cannot start another cleanup');
    } finally { f.close(); }
  }
});
