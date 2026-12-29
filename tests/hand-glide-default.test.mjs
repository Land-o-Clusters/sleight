import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { handSetting, readHandConfig, createHandSettingReader } from '../plugins/sleight/lib/hand/settings.mjs';
import { handCommand, writeHandSetting } from '../plugins/sleight/lib/hand/command.mjs';
import { createHandClient, sessionHandClient } from '../plugins/sleight/lib/hand/client.mjs';
import { prepareHandHost } from '../plugins/sleight/lib/direct-browser/host.mjs';
import { approvalLogging } from '../plugins/sleight/lib/launch.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createSessionPause } from '../plugins/sleight/lib/session-pause.mjs';
import { connectGlideCues } from '../plugins/sleight/lib/hand/runtime-hand.mjs';
import { createRuntimeActionEvents } from '../plugins/sleight/lib/mac-driver/action-events.mjs';
import { createCharacterDecisions } from '../plugins/sleight/lib/hand/character-decisions.mjs';
import { createRunRecorder, readRun } from '../plugins/sleight/lib/runs/store.mjs';
import { createCursorEvents } from '../plugins/sleight/lib/hand/events.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
function fixture(t, runtime = 'own') {
  const root = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-ring-default-'))));
  const path = join(root, 'hand.json'), env = { SLEIGHT_RUNTIME: runtime };
  return { root, path, env, setting: () => handSetting({ env, platform: 'darwin', path }),
    save: data => writeFileSync(path, JSON.stringify({ version: 1, ...data }), { mode: 0o600 }) };
}
function child() {
  const c = new EventEmitter(); c.pid = 12345;
  c.stdin = Object.assign(new EventEmitter(), { writableLength: 0, write: () => true, end() {} });
  c.stdout = new EventEmitter(); c.stdio = [c.stdin, c.stdout, null, new PassThrough(), new PassThrough()];
  c.kill = () => {}; return c;
}
const options = f => ({ env: f.env, setting: f.setting, platform: 'darwin', watch: () => undefined, permissions: null, usage: null });

async function glideSession(t, claude = false) {
  const pause = createSessionPause(), output = new PassThrough(), replies = [];
  output.on('data', bytes => replies.push(...String(bytes).trim().split('\n').map(JSON.parse)));
  let reload;
  const f = fixture(t), host = child(), frames = [], decisions = [], input = new PassThrough();
  const { checkBuiltinCharacter, resolveCharacterStates } = await import('../plugins/sleight/lib/hand/character.mjs');
  f.save({ enabled: true, style: 'sprite', character: 'tsugi', size: 'stage' });
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => true,
    loadSprite: async () => ({ character: checkBuiltinCharacter('tsugi'), resolve: resolveCharacterStates }),
    onPause: value => pause.set(value),
    stageCache: { ensure: (character, options) => new Promise(resolve => {
      reload = async () => {
        const { createCharacterStageCache } = await import('../plugins/sleight/lib/hand/character-stage.mjs');
        const { fixtureRender } = await import('./fixtures/character-stage-render.mjs');
        const cache = createCharacterStageCache({ root: join(f.root, 'cache'), render: fixtureRender });
        const ready = await cache.ensure(character, options);
        assert.ok(ready?.stageKey);
        resolve(ready);
        return ready.stageKey;
      };
    }) },
    prepare: async () => ({ status: 'ready', spawn: () => host }) });
  const owner = await runOwnRuntime({ input, output, signals: new EventEmitter(),
    driver: { async close() {}, restart() {}, userPrompt: () => true }, lease: { close() {}, release() {} },
    logging: () => ({ trace: (name, row) => { if (name === 'character') decisions.push(row); } }),
    policy: () => ({ allow: true }), permissions: { sitesLimited: () => false }, ownHostPid: () => false,
    approvalStorage: { load: () => ({}), live: () => ({ list: () => [], allows: () => false }) }, grantAudit() {},
    relayOptions: { idleTurnEndMs: 0, runtimeHandClient: client, pause, stopGraceMs: 1, inspectInput: async () => ({ ok: true }) } });
  t.after(async () => { await owner.close(); client.close(); });
  const feed = owner.runtime.actionEvents, stream = new PassThrough(), nonce = 'a'.repeat(64);
  const wire = feed.wire({ nonce, stream });
  let id = 0;
  if (claude) {
    input.write(JSON.stringify({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'claude-code', title: 'Claude Code', version: '2.1.309' } } }) + '\n');
    await settle();
    assert.ok(replies.some(row => row.id === 'init' && row.result));
  }
  async function step(method, kind, point, outcome = 'done', delivery = method === 'setValue' ? 'sent-verified' : 'sent-unverified') {
    await feed.run(method, { args: ['PRIVATE'] }, { cell: ++id }, async () => {
      wire.begin(id, method, {});
      const send = phase => stream.write(JSON.stringify({ protocol: 'sleight.runtime-action/1', nonce, id, kind, phase,
        window: { pid: 42, id, title: 'PRIVATE', rect: [0, 0, 400, 300] }, rect: [10, 20, 30, 40], point, detail: 'person',
        outcome: { delivery } }) + '\n');
      if (point) {
        send('aim');
        await settle();
        assert.ok(frames.some(row => row.hand === 'aim' && row.windowId === id), 'aim reaches the host before admission');
        assert.ok(!frames.some(row => row.hand === 'act' && row.windowId === id));
      }
      if (method === 'pressKey') send('waiting');
      send('act');
      if (outcome !== 'missing') send(outcome);
      return { delivery };
    });
    if (outcome !== 'missing') await settle();
  }
  const finish = async (args = { hook_event_name: 'Stop' }, stamp = true) => {
    const request = ++id;
    input.write(JSON.stringify({ jsonrpc: '2.0', id: request, method: 'tools/call', params: { name: 'turn_ended', arguments: args,
      ...stamp ? { _meta: { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) } } : {} } }) + '\n');
    for (let n = 0; n < 100 && !replies.some(r => r.id === request); n++) await new Promise(setImmediate);
    await settle();
    return replies.find(r => r.id === request);
  };
  const terminals = () => frames.filter(r => r.state === 'handback' || r.state === 'done' && !r.ok).map(r => r.state);
  return { input, feed, frames, decisions, step, finish, terminals, pause, host, client, get reload() { return reload; } };
}

test('Glide default cursor delivers a mixed native turn to one host without input waits or fabricated points', async t => {
  const { input, feed, frames, decisions, step } = await glideSession(t);
  await step('click', 'click', [25, 40]);
  await step('setValue', 'key');
  await step('typeText', 'key');
  await step('pressKey', 'key');
  await step('scroll', 'scroll', [40, 60]);
  await step('click', 'click', [50, 60], 'failed');
  await step('click', 'click', [70, 70], 'missing');
  for (const n of [101, 102]) {
    input.write(JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 'turn_ended', arguments: { hook_event_name: 'Stop' } } }) + '\n');
    await settle();
  }
  assert.equal(feed.droppedConsumers, 0);
  assert.ok(frames.some(r => r.hand === 'character'));
  assert.deepEqual(frames.filter(r => r.hand === 'glide').map(r => r.decisions), [true]);
  assert.deepEqual(decisions.filter(r => r.disposition === 'sent').map(r => r.seq),
    frames.filter(r => ['aim', 'act', 'status'].includes(r.hand)).map(r => r.seq));
  assert.ok(!decisions.some(r => r.disposition === 'dropped'));
  assert.ok(frames.findLastIndex(r => r.state === 'error') < frames.findIndex(r => r.state === 'handback'));
  assert.equal(frames.filter(r => r.hand === 'aim').length, 4);
  assert.equal(frames.filter(r => r.hand === 'act' && r.delayMs === 0).length, 4);
  const edits = frames.filter(r => [2, 3, 4].includes(r.windowId) && r.area === 'window' && r.kind && !r.at);
  assert.deepEqual(edits.map(r => [r.kind, r.detail]), [['type', 'setValue'], ['type', undefined], ['key', undefined]]);
  assert.deepEqual(decisions.filter(r => r.disposition === 'sent' && r.detail === 'setValue').map(r => r.seq), [edits[0].seq]);
  assert.equal(decisions.filter(r => r.disposition === 'admitted' && r.phase === 'act' &&
    r.kind === 'type' && r.detail === 'setValue').length, 1);
  assert.ok(frames.some(r => r.state === 'waiting' && r.detail === 'person'));
  assert.ok(frames.some(r => r.state === 'thinking'));
  assert.ok(frames.some(r => r.state === 'done' && r.ok));
  assert.equal(frames.filter(r => r.state === 'error').length, 2);
  assert.equal(frames.filter(r => r.hand === 'hide').length, 0);
  assert.deepEqual(frames.filter(r => r.state === 'handback' || r.state === 'done' && !r.ok).map(r => r.state), ['handback']);
  assert.equal(decisions.filter(r => r.phase === 'act' && r.disposition === 'admitted').length, 7);
  assert.ok(decisions.some(r => r.outcome === 'missing'));
  assert.doesNotMatch(JSON.stringify([decisions, frames]), /PRIVATE/);
});

for (const [method, kind, point] of [['click', 'click', [25, 40]], ['pressKey', 'key'], ['typeText', 'key'], ['scroll', 'scroll', [40, 70]]]) {
  test('Claude Code completes sent-unverified ' + method + ' at the mod Stop', async t => {
    const s = await glideSession(t, true);
    await s.step(method, kind, point);
    assert.deepEqual(s.terminals(), []);
    await s.finish({ hook_event_name: 'Stop', sleight_stats: 'turn-1' });
    assert.deepEqual(s.terminals(), ['done']);
    assert.ok(s.frames.some(r => r.state === 'done' && r.ok));
    assert.ok(s.decisions.some(r => r.outcome === 'sent-unverified'));
    await s.finish();
    assert.deepEqual(s.terminals(), ['done']);
  });
}

for (const ending of ['touch pause and resume', 'Escape', 'mod Stop control', 'host Stop without stats or stamp', 'art reload', 'refusal', 'recovery']) {
  test('Claude Code sends one terminal through ' + ending, async t => {
    const s = await glideSession(t, true);
    const failed = ['refusal', 'recovery'].includes(ending);
    await s.step('setValue', 'key', undefined, failed ? 'failed' : 'done', failed ? 'not-sent' : 'sent-verified');
    if (failed) assert.ok(s.frames.some(r => r.state === 'error'));
    if (ending === 'recovery') await s.step('click', 'click', [30, 50]);
    const nonce = s.frames.find(r => r.hand === 'menu').nonce;
    if (ending === 'touch pause and resume') {
      for (const paused of [true, false]) {
        const token = (paused ? '1' : '2').repeat(32);
        for (const phase of ['request', 'commit', 'confirm'])
          s.host.stdout.emit('data', JSON.stringify({ hand: 'pause', nonce, phase, paused, token }) + '\n');
        assert.equal(s.pause.paused, paused);
      }
      assert.ok(s.frames.some(r => r.state === 'paused'));
    }
    if (ending === 'art reload') {
      const seq = s.frames.find(r => r.kind === 'type').seq;
      for (const disposition of ['received', 'retained']) {
        s.host.stdout.emit('data', JSON.stringify({ hand: 'decision', nonce, seq, disposition, wide: 1 }) + '\n');
        if (disposition === 'received') {
          assert.equal(s.reload, undefined, 'a pinned rig does not request strips');
          s.host.stdout.emit('data', JSON.stringify({ hand: 'character', nonce, id: 'tsugi',
            loaded: true, reason: null, warnings: ['rig pin'] }) + '\n');
          await settle();
          const key = await s.reload();
          await settle();
          assert.equal(s.frames.findLast(r => r.hand === 'character').stage.cache, key);
        }
      }
      assert.equal(s.frames.filter(r => r.hand === 'character').length, 2);
      assert.deepEqual(s.decisions.filter(r => r.seq === seq && r.wide === 1).map(r => r.disposition), ['received', 'retained']);
    }
    assert.deepEqual(s.terminals(), []);
    const interrupt = ending === 'Escape' || ending === 'mod Stop control';
    const reply = await s.finish(interrupt ? { hook_event_name: 'Interrupt', ...ending === 'mod Stop control' ? { sleight_stop: true } : {} }
      : { hook_event_name: 'Stop' }, ending !== 'host Stop without stats or stamp');
    if (interrupt) assert.equal(reply?.result?._meta?.['sleight/stop']?.engine, 'exited and collected');
    assert.deepEqual(s.terminals(), [interrupt || ending === 'refusal' ? 'handback' : 'done']);
  });
}

test('Claude Code read-only JS turn ends at Stop without input or a following prompt', async t => {
  const f = fixture(t), host = child(), frames = [], feed = createRuntimeActionEvents();
  f.save({ enabled: true, style: 'ring' });
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => true, prepare: async () => ({ status: 'ready', spawn: () => host }) });
  const cursor = createCursorEvents({ setting: f.setting });
  const glideCues = connectGlideCues({ events: cursor, client, feed });
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const forwarded = [];
  serverIn.on('data', bytes => {
    const message = JSON.parse(String(bytes));
    forwarded.push(message.id);
    serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [] } }) + '\n');
  });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, cursor, glideCues, modHost: () => true,
    sessionId: 'fixture', changeReview: false, idleTurnEndMs: 0 });
  t.after(() => { relay.dispose(); feed.close(); client.close(); return cursor.close(); });
  // The session has a known window. This turn has no action or hand touch.
  client.send({ hand: 'status', area: 'window', state: 'thinking', pid: 77, windowId: 7 });
  await settle(); frames.length = 0;
  clientIn.write(JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'js', arguments: { code: '1 + 1' } } }) + '\n');
  await settle();
  assert.ok(forwarded.includes(1));
  assert.ok(frames.some(r => r.state === 'thinking'));
  clientIn.write(JSON.stringify({ id: 2, method: 'tools/call', params: { name: 'turn_ended', arguments: { hook_event_name: 'Stop' },
    _meta: { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) } } }) + '\n');
  await settle();
  assert.ok(!frames.some(r => r.hand === 'act' || r.hand === 'aim'));
  assert.deepEqual(frames.filter(r => r.state === 'handback' || r.state === 'done' && !r.ok).map(r => r.state), ['done']);
});

test('a full Glide queue reports boundary pressure and delivers error then handback after the protected actions', async t => {
  const f = fixture(t), host = child(), frames = [], decisions = [], feed = createRuntimeActionEvents({ limit: 2 });
  f.save({ enabled: true, style: 'ring' });
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => true, prepare: async () => ({ status: 'ready', spawn: () => host }) });
  const events = createCursorEvents({ setting: f.setting });
  const cues = connectGlideCues({ events, client, feed, trace: (_, row) => decisions.push(row) });
  t.after(() => { feed.close(); client.close(); return events.close(); });
  for (const windowId of ['1', '2']) cues.read({ identityVerified: true, pid: 77, windowId });
  cues.end();
  await settle();
  assert.deepEqual(frames.filter(r => r.hand === 'status').map(r => [r.state, r.windowId]),
    [['thinking', 1], ['thinking', 2], ['error', 2], ['handback', 2]]);
  assert.ok(decisions.some(r => r.disposition === 'dropped' && r.terminal && r.hide === 'backlog'));
  assert.equal(feed.droppedConsumers, 0);
});

test('Glide anchors approvals, reads, local selection, open_file and a rect-only edit to verified identities', async t => {
  const f = fixture(t), host = child(), frames = [], feed = createRuntimeActionEvents();
  f.save({ enabled: true, style: 'ring' });
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => true,
    prepare: async () => ({ status: 'ready', spawn: () => host }) });
  const events = createCursorEvents({ setting: f.setting });
  const cues = connectGlideCues({ events, client, feed });
  t.after(() => { feed.close(); client.close(); return events.close(); });
  const window = { identityVerified: true, pid: 77, windowId: '12', processStart: 'record' };
  await feed.run('getApp', {}, {}, async () => {
    await feed.approval(async () => {}, 77);
    cues.read({ ...window, windowId: '99', identityVerified: false });
    cues.read(window);
  });
  await settle();
  assert.ok(frames.some(r => r.area === 'app' && r.pid === 77 && r.state === 'waiting' && r.detail === 'approval'));
  assert.ok(!frames.some(r => r.windowId === 99));
  assert.ok(frames.some(r => r.area === 'window' && r.windowId === 12 && r.state === 'thinking'));
  for (const [kind, windowNumber] of [['select', 14], ['navigate', 15]]) {
    cues.local({ kind, source: 'local', call: events.call(), index: 0 }, { pid: 77, windowNumber });
    assert.ok(frames.some(r => r.kind === kind && r.windowId === windowNumber && r.pid === 77 && r.area === 'window'));
  }
  const stream = new PassThrough(), nonce = 'c'.repeat(64), wire = feed.wire({ nonce, stream });
  await feed.run('setValue', {}, {}, async () => {
    feed.bindWindow(window, window);
    wire.begin(1, 'setValue', {});
    for (const phase of ['act', 'done']) stream.write(JSON.stringify({ protocol: 'sleight.runtime-action/1', nonce, id: 1,
      kind: 'key', phase, rect: [20, 20, 90, 35], outcome: { delivery: 'sent-verified' } }) + '\n');
  });
  cues.end(); cues.end();
  await settle();
  assert.deepEqual(frames.find(r => r.kind === 'type' && r.detail === 'setValue' && r.windowId === 12)?.rect, [20, 20, 90, 35]);
  assert.ok(!frames.some(r => r.at || r.hand === 'aim'));
  assert.equal(frames.filter(r => r.state === 'done' && !r.ok).length, 1);
});

test('an expired Glide protection holds the sprite through call success until a real turn ends', async t => {
  const { checkBuiltinCharacter, resolveCharacterStates } = await import('../plugins/sleight/lib/hand/character.mjs');
  const f = fixture(t), host = child(), frames = [], decisions = [];
  let now = 0;
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => false, now: () => now,
    setting: () => ({ enabled: true, style: 'sprite', character: 'tsugi', size: 'medium' }),
    loadSprite: async () => ({ character: checkBuiltinCharacter('tsugi'), resolve: resolveCharacterStates }),
    stageCache: { ensure: async () => null },
    prepare: async () => { now = 2000; return { status: 'ready', spawn: () => host }; } });
  t.after(() => client.close());
  client.onCharacterDecision(row => decisions.push(row));
  client.send({ kind: 'click', pid: 77, windowId: 88, at: [10, 20] });
  await settle();
  client.cursor({ type: 'status', state: 'done', call: '1'.repeat(32) });
  assert.ok(decisions.some(r => r.disposition === 'dropped' && r.hide === 'build-delay'));
  assert.ok(!frames.some(r => r.hand === 'character'));
  client.cursor({ type: 'status', state: 'handback' });
  assert.ok(frames.some(r => r.hand === 'character'));
});

test('private character receipts join host sequence to the recorded run with bounded, content-free fields', async t => {
  const f = fixture(t), root = join(f.root, 'runs'), host = child(), frames = [];
  const setting = () => ({ enabled: true, style: 'sprite', record_runs: true });
  const recorder = createRunRecorder({ root });
  const events = createCursorEvents({ setting, recorder: () => recorder });
  const client = createHandClient({ ...options(f), setting, built: () => true,
    prepare: async () => ({ status: 'ready', spawn: () => host }) });
  t.after(async () => { client.close(); await events.close(); });
  host.stdin.write = line => { frames.push(JSON.parse(line)); return true; };
  client.onCharacterDecision(createCharacterDecisions(events));
  const call = events.call();
  client.send({ kind: 'click', pid: 75, windowId: 10, at: [100, 100] }, { call, index: 3 });
  await settle();
  const { nonce, seq } = frames.find(row => row.hand === 'act');
  const reply = overrides => host.stdout.emit('data', JSON.stringify({ hand: 'decision', nonce, seq,
    disposition: 'installed', frame: 2, art: 'stage-hang-write', rung: 'stage', seat: 'edge-hang',
    hostMs: 321.5, box: [42, 100, 100, 150], title: 'PRIVATE', value: 'PRIVATE', ...overrides }) + '\n');
  reply({ nonce: 'wrong' }); reply({ seq: seq + 1 }); reply({});
  reply({ disposition: 'hidden', hide: 'pointer-covered', art: 'PRIVATE', seat: 'PRIVATE', detail: 'PRIVATE' });
  await events.close();
  const rows = await readRun(recorder.stats().id, { root });
  const decisions = rows.filter(row => row.type === 'character');
  assert.deepEqual(decisions.map(row => row.disposition), ['sent', 'installed', 'hidden']);
  assert.equal(decisions[0].call, call); assert.equal(decisions[0].index, 3);
  assert.ok(decisions.every(row => row.seq === seq && row.session === rows[0].session));
  assert.equal(decisions[1].art, 'stage-hang-write'); assert.equal(decisions[1].hostMs, 321.5);
  assert.equal(decisions[2].hide, 'pointer-covered');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test('the diagnostic trace rotates only character slots and keeps ordinary rows intact', t => {
  const { root } = fixture(t);
  const { trace } = approvalLogging([], { SLEIGHT_TRACE: root });
  const decision = createCharacterDecisions(undefined, trace);
  trace('fixture', { id: 1 });
  for (let seq = 1; seq <= 4200; seq++) {
    if (seq === 20) trace('fixture', { id: 2 });
    decision({ disposition: 'received', seq, title: 'PRIVATE' });
  }
  trace('fixture', { id: 3 });
  const rows = readFileSync(join(root, 'trace-' + process.pid + '.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.filter(r => r.direction === 'fixture').map(r => r.msg.id), [1, 2, 3]);
  const recent = rows.filter(r => r.direction === 'character').sort((a, b) => a.ordinal - b.ordinal);
  assert.equal(recent.length, 4096);
  assert.equal(recent[0].msg.seq, 105);
  assert.equal(recent.at(-1).msg.seq, 4200);
  assert.doesNotMatch(JSON.stringify(recent), /PRIVATE/);
});

test('Glide sprite cues stay enabled when receipt recording is off', async t => {
  const f = fixture(t), host = child(), frames = [], feed = createRuntimeActionEvents();
  const { checkBuiltinCharacter, resolveCharacterStates } = await import('../plugins/sleight/lib/hand/character.mjs');
  f.save({ enabled: true, style: 'sprite', character: 'tsugi', size: 'medium' });
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => true,
    loadSprite: async () => ({ character: checkBuiltinCharacter('tsugi'), resolve: resolveCharacterStates }),
    prepare: async () => ({ status: 'ready', spawn: () => host }) });
  const events = createCursorEvents({ setting: f.setting });
  const cues = connectGlideCues({ events, client, feed });
  t.after(() => { feed.close(); client.close(); return events.close(); });
  cues.read({ identityVerified: true, pid: 77, windowId: '12' });
  cues.end(); await settle();
  assert.equal(frames.find(row => row.hand === 'glide')?.decisions, false);
  assert.deepEqual(frames.filter(row => row.hand === 'status').map(row => row.state), ['thinking', 'done']);
});

test('recorded character decisions wrap at 4096 and preserve the newest turn', async t => {
  const root = join(fixture(t).root, 'runs'), recorder = createRunRecorder({ root });
  const events = createCursorEvents({ setting: () => ({ record_runs: true }), recorder: () => recorder });
  const decision = createCharacterDecisions(events);
  for (let i = 0; i < 5000; i++) decision({ disposition: 'received', seq: i, title: 'PRIVATE' });
  await events.flushRecording();
  decision({ disposition: 'installed', seq: 5000, terminal: true });
  await events.close();
  const rows = (await readRun(recorder.stats().id, { root })).filter(row => row.type === 'character');
  assert.equal(rows.length, 4096);
  assert.deepEqual(rows.map(r => r.seq), Array.from({ length: 4096 }, (_, n) => n + 905));
  assert.equal(rows.at(-1).terminal, true);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test('real reader keeps absent settings off with hidden capture on both runtimes', t => {
  for (const runtime of ['own', 'engine']) {
    const f = fixture(t, runtime), setting = f.setting();
    assert.equal(readHandConfig(f.path).state, 'absent');
    assert.equal(setting.enabled, false);
    assert.equal(setting.style, undefined);
    assert.equal(setting.capture, 'hidden');
    for (const style of [undefined, 'glove', 'ring', 'seam', 'sprite']) for (const enabled of [true, false]) {
      f.save({ enabled, ...style ? { style } : {} });
      assert.equal(f.setting().enabled, enabled);
      assert.equal(f.setting().style, style);
      assert.equal(f.setting().reason, 'user');
    }
    f.save({ enabled: true, style: 'bad' });
    assert.equal(f.setting().enabled, false); assert.equal(f.setting().reason, 'unsafe');
  }
});

test('unset runtime stays off through the reader and session client regardless of ChatGPT installation', t => {
  for (const installed of [true, false]) {
    const f = fixture(t), lookedUp = [];
    delete f.env.SLEIGHT_RUNTIME;
    const setting = () => handSetting({ env: f.env, platform: 'darwin', path: f.path,
      exists: path => { lookedUp.push(path); return path === '/Applications/ChatGPT.app' && installed; } });
    assert.equal(setting().enabled, false);
    assert.equal(setting().capture, 'hidden');
    const client = sessionHandClient({ ...options(f), setting, prepare: () => assert.fail('no host may launch') });
    try { assert.equal(client, undefined); }
    finally { client?.close(); }
    assert.deepEqual(lookedUp, []); // An off default needs no runtime or app lookup.
  }
});

test('session client uses the real reader and keeps saved off and both defaults host-free', async t => {
  for (const runtime of ['own', 'engine']) for (const saved of [undefined, { enabled: false }, { enabled: true, style: 'glove' }]) {
    const f = fixture(t, runtime); if (saved) f.save(saved);
    let starts = 0, spawnOptions;
    const c = sessionHandClient({ ...options(f), built: () => true, prepare: async () => ({ status: 'ready', spawn: opts => {
      starts++; spawnOptions = opts; return child();
    } }) });
    try {
      if (saved?.enabled === false || !saved) { assert.equal(c, undefined); assert.equal(starts, 0); }
      else {
        c.send({ kind: 'click', pid: 1, windowId: 2, at: [10, 10] }); await settle();
        assert.equal(starts, 1); assert.equal(spawnOptions.cursorStyle, saved?.style ?? 'ring');
        assert.equal(spawnOptions.capture, 'hidden');
      }
    } finally { c?.close(); }
  }
});

test('saved ring reaches the real host spawn arguments without launching a window', { skip: process.platform !== 'darwin' }, async t => {
  const f = fixture(t); f.save({ enabled: true, style: 'ring' });
  const sourceRoot = join(f.root, 'source'), cacheRoot = join(f.root, 'cache');
  mkdirSync(sourceRoot);
  for (const name of ['peer-host.c', 'consent-host.swift', 'character-stage.swift']) writeFileSync(join(sourceRoot, name), `fixture ${name}`);
  const ready = await prepareHandHost({ sourceRoot, cacheRoot, tools: async () => true,
    compile: async ({ binary }) => writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 }) });
  let args = '', collected;
  const c = createHandClient({ ...options(f), built: () => true, prepare: async () => ({ ...ready, spawn: opts => {
    const host = ready.spawn(opts);
    host.stdout.on('data', bytes => { args += bytes; });
    collected = new Promise(resolve => host.once('close', resolve)); return host;
  } }) });
  try {
    c.send({ kind: 'click', pid: 1, windowId: 2, at: [10, 10] }); await settle();
    assert.equal(await collected, 0);
    assert.match(args, /--cursor-style=ring/); assert.match(args, /--capture=hidden/);
  } finally { c.close(); }
});

test('menu off and CLI off both persist through real writes and fresh readers', async t => {
  for (const source of ['menu', 'cli']) {
    const f = fixture(t), host = child(); f.save({ enabled: true, style: 'ring' });
    let menu;
    host.stdin.write = text => { const row = JSON.parse(text); if (row.hand === 'menu') menu = row; return true; };
    const c = createHandClient({ ...options(f), built: () => true,
      setHand: async enabled => writeHandSetting({ enabled }, { path: f.path }),
      prepare: async () => ({ status: 'ready', spawn: () => host }) });
    try {
      c.send({ kind: 'click', pid: 1, windowId: 2, at: [10, 10] }); await settle();
      assert.equal(menu.enabled, true);
      if (source === 'menu') host.stdout.emit('data', JSON.stringify({ hand: 'toggle', nonce: menu.nonce, enabled: false }) + '\n');
      else assert.equal(handCommand(['off'], { path: f.path, env: f.env, out() {} }), 0);
      await settle();
      assert.equal(createHandSettingReader({ env: f.env, platform: 'darwin', path: f.path })().enabled, false);
      assert.equal(readHandConfig(f.path).state, 'off');
      if (source === 'menu') assert.equal(c.enabled, false);
    } finally { c.close(); }
  }
});

test('Glide connects the explicitly supplied benchmark hand client to action events', async t => {
  const f = fixture(t), host = child(), frames = []; f.save({ enabled: true, style: 'ring' });
  const input = new PassThrough();
  host.stdin.write = text => { frames.push(JSON.parse(text)); return true; };
  const client = createHandClient({ ...options(f), built: () => true,
    prepare: async () => ({ status: 'ready', spawn: () => host }) });
  const cursor = createCursorEvents({ env: f.env, setting: f.setting }); cursor.connectHost(client);
  const owner = await runOwnRuntime({ input, output: new PassThrough(), signals: new EventEmitter(),
    driver: { async close() {} }, lease: { close() {}, release() {} },
    policy: () => ({ allow: true }), permissions: { sitesLimited: () => false }, ownHostPid: () => false,
    approvalStorage: { load: () => ({}), live: () => ({ list: () => [], allows: () => false }) }, grantAudit() {},
    relayOptions: { idleTurnEndMs: 0, runtimeHandClient: client, cursor } });
  try {
    const events = owner.runtime.actionEvents, stream = new PassThrough();
    assert.equal(events.enabled, true); assert.equal(events.geometryEnabled, false);
    const wire = events.wire({ nonce: 'f'.repeat(64), stream });
    // Same native event wire shape as runtime-action-events.test.mjs. This is no AX window tree.
    await events.run('click', { args: [1] }, { cell: 1 }, async () => {
      wire.begin(2, 'click', { args: [1] });
      for (const phase of ['act', 'done']) stream.write(JSON.stringify({ protocol: 'sleight.runtime-action/1', nonce: 'f'.repeat(64),
        id: 2, phase, kind: 'click', outcome: { delivery: 'sent-verified' }, point: [25, 40], rect: [10, 20, 30, 40],
        window: { pid: 42, id: 7, rect: [0, 0, 400, 300] } }) + '\n');
      return {};
    });
    await settle(); assert.ok(frames.some(frame => frame.hand === 'act'));
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'turn_ended', arguments: { hook_event_name: 'Stop' } } }) + '\n');
    await settle(); assert.ok(frames.some(frame => frame.hand === 'status' && frame.state === 'done' && !frame.ok));
  }
  finally { await owner.close(); await cursor.close(); client.close(); }
});
