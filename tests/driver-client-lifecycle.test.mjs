import { assertCurrent } from './fixtures/legacy-read.mjs';
import { printedRow } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { DRIVER_API_VERSION, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function fixture(t, { factory = createMacDriverClient, platform = 'darwin', tree = () => 'Window: "Fixture", App: Fixture.\n0 window Fixture\n\t1 button Seven', readStart = generation => generation === 1 ? 4 : 0, reply, ...options } = {}) {
  const children = [], requests = [];
  let failure, prepares = 0, hold, held;
  const client = factory({ platform, ...options,
    prepare: async () => {
      prepares++; if (failure) return { status: 'unavailable', code: failure };
      return { status: 'ready', build: 'b'.repeat(64), spawn({ nonce }) {
        const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.signals = [];
        const retained = new Set(); let nextRead = readStart(children.length + 1);
        const respond = request => {
          const stale = ['readId', 'afterReadId', 'keyboardReadId'].some(key => request.params[key] !== undefined && !retained.has(request.params[key]));
          if (request.method === 'getAXState') { retained.clear(); retained.add(++nextRead); }
          child.stdout.write(JSON.stringify({ protocol: request.protocol,
          ...platform === 'darwin' ? { platform: 'darwin' } : {}, nonce, id: request.id, ok: !stale,
          ...stale ? { error: { code: 'STALE_READ', message: 'Read again.', next: DRIVER_CODES.STALE_READ.next,
            unhealthy: false, delivery: 'not-sent', retry: 'safe' } } : {
          result: request.method === 'ping' ? { protocol: request.protocol, apiVersion: DRIVER_API_VERSION,
            build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'settle'] } :
            { generation: children.length, ...request.method === 'getAXState' ? { window, text: tree(), readId: nextRead } : {}, ...reply?.(request, nextRead) } },
        }) + '\n'); };
        child.stdin = new Writable({ write(bytes, _, done) {
          const request = JSON.parse(bytes); requests.push(request); done();
          if (hold === request.method) { held = () => respond(request); return; }
          queueMicrotask(() => respond(request));
        } });
        child.kill = (signal = 'SIGTERM') => { child.signals.push(signal); queueMicrotask(() => child.emit('close')); return true; };
        children.push(child); return child;
      } };
    },
  });
  t.after(() => client.close());
  return { client, children, requests, fail: value => { failure = value; }, hold: value => { hold = value; },
    release() { held(); hold = undefined; }, get prepares() { return prepares; } };
}
function clock(t) { t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 }); }

test('the live helper stays available while idle', async t => {
  clock(t); const f = fixture(t);
  await f.client.ping(); t.mock.timers.tick(120000); await tick();
  assert.deepEqual(f.children[0].signals, []);
});
const window = { windowId: '7', pid: 123, processStart: '1.2', bundleId: 'com.example.Fixture',
  app: 'Fixture', title: 'Fixture', identityVerified: true, bounds: { x: 0, y: 0, width: 800, height: 600 } };

async function collidingHandle(t, factory) {
  let tree = 'Window: "Fixture", App: Fixture.\n0 window Fixture\n\t1 button Delete';
  const f = fixture(t, { factory, readStart: () => 0, tree: () => tree });
  const reads = createMacReadState();
  f.client.onRetire(() => reads.reset());
  const read = async () => {
    const result = await f.client.getAXState('7', { processStart: '1.2' });
    const snapshot = reads.read(result);
    reads.endCell([{ type: 'text', text: snapshot.text }], [snapshot]);
    return snapshot;
  };
  const old = await read();
  reads.endTurn(); await f.client.restart();
  tree = tree.replace('Delete', 'Save');
  const fresh = await read();
  assert.notEqual(fresh.readId, old.readId, 'the client translates colliding native IDs across generations');
  const params = { windowId: '7', processStart: '1.2', readId: old.readId, args: [1] };
  // The new tree has already been delivered. Turn cleanup cannot explain this refusal.
  const sent = f.requests.length;
  await assert.rejects(f.client.click(params, params.args), { code: 'STALE_READ', delivery: 'not-sent', retry: 'safe' });
  assert.equal(f.requests.length, sent, 'the driver generation check refuses before native dispatch');
  const current = { ...params, readId: fresh.readId, args: [printedRow(fresh.text, params.args[0])] };
  const complete = assertCurrent(reads, 'click', current, 'new-turn');
  await f.client.click(current, current.args); complete();
  assert.equal(f.requests.at(-1).params.readId, 1, 'native IDs collide across helpers');
  assert.equal(f.children.length, 2);
}
test('colliding id-1 handles cannot click a new helper\'s delivered tree', async t => {
  clock(t); await collidingHandle(t);
});

async function crossTurnReplay(t, { factory, count = 90 } = {}) {
  const bank = JSON.parse(readFileSync(new URL('./fixtures/rt11f-replay.json', import.meta.url), 'utf8'));
  const reads = createMacReadState();
  let delivered, actions = 0, stale = 0, old;
  const f = fixture(t, { factory, tree: () => delivered, readStart: () => 0 });
  f.client.onRetire(() => reads.reset());
  const read = async () => reads.read(await f.client.getAXState('7', { processStart: '1.2' }));
  for (const row of bank.actions.slice(0, count)) {
    delivered = 'Window: "Fixture", App: Fixture.\n' + bank.pairs[row.pair].delivered.replace(/^0 [^\n]+/, '0 window Fixture');
    old ??= await read();
    reads.endCell([{ type: 'text', text: old.text }], [old]);
    reads.endTurn(); await f.client.restart();
    const fresh = await read();
    reads.endCell([{ type: 'text', text: fresh.text }], [fresh]);
    const params = { windowId: '7', processStart: '1.2', readId: old.readId, args: [row.n] };
    // First refusal is at the driver boundary AFTER the replacement read is
    // delivered. It cannot pass just because endTurn cleared delivered state.
    const sent = f.requests.length;
    await assert.rejects(f.client.click(params, params.args), { code: 'STALE_READ', delivery: 'not-sent', retry: 'safe' });
    assert.equal(f.requests.length, sent, 'generation refusal must precede native dispatch');
    stale++;
    // Retired delivery callbacks cannot replace the fresh baseline.
    reads.endCell([{ type: 'text', text: old.text }], [old]);
    const current = { ...params, readId: fresh.readId, args: [printedRow(fresh.text, params.args[0])] };
    const complete = assertCurrent(reads, 'click', current, 'next-turn');
    const action = await f.client.click(current, current.args); complete();
    assert.equal(action.generation, f.children.length, row.task);
    assert.equal(f.requests.at(-1).params.readId, 1); actions++;
    old = fresh;
  }
  assert.ok(f.requests.filter(request => request.method === 'getAXState').every(request => !('readId' in request.params)));
  return { actions, stale, helpers: f.children.length, exits: f.children.filter(c => c.signals.length).length };
}
test('recorded bank crosses 90 explicit restarts with colliding native IDs and generation refusals', async t => {
  clock(t);
  assert.deepEqual(await crossTurnReplay(t), { actions: 90, stale: 90, helpers: 91, exits: 90 });
  t.diagnostic('Cross-turn replay: 90 generation refusals before native dispatch after fresh delivery, 90 successful actions, 91 helpers, 90 exits; native read ID 1 in every helper. No native input or tree remapping.');
});
test('retirement notifies once on explicit restart and unexpected helper exit', async t => {
  clock(t); const f = fixture(t), reasons = [];
  f.client.onRetire(error => reasons.push(error.code));
  await f.client.ping(); await f.client.restart();
  await f.client.ping(); f.children.at(-1).emit('close'); await tick();
  assert.deepEqual(reasons, ['DRIVER_RESTARTED', 'DRIVER_EXIT']);
});
const sourceURL = new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url);
async function brokenClient(from, to, prefix = '') {
  let source = readFileSync(sourceURL, 'utf8');
  for (const [before, after] of typeof from === 'string' ? [[from, to]] : from) {
    assert.equal(source.split(before).length, 2, 'mutation matches exactly once'); source = source.replace(before, after);
  }
  const changed = (prefix + source).replace(/from '(\.\.?\/[^']+)'/g,
    (_, path) => `from '${new URL(path, sourceURL).href}'`);
  return (await import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64'))).createMacDriverClient;
}
test('broken retirement notification silences the subscribed parent observer', async t => {
  clock(t); const factory = await brokenClient('listener(error);', 'void error;');
  const f = fixture(t, { factory }); let calls = 0;
  f.client.onRetire(() => { calls++; }); await f.client.ping(); await f.client.restart();
  assert.throws(() => assert.equal(calls, 1), assert.AssertionError);
});
test('retirement observers can detach without affecting collection', async t => {
  clock(t); const f = fixture(t); let calls = 0;
  const detach = f.client.onRetire(() => { calls++; });
  await f.client.ping(); detach(); await f.client.restart();
  assert.equal(calls, 0); assert.deepEqual(f.children[0].signals, ['SIGTERM']);
});

const generationCheck = 'if (!Number.isSafeInteger(publicRead) || nativeRead < 1)';
for (const scenario of [collidingHandle, crossTurnReplay]) test(`broken generation check fails ${scenario.name}`, async t => {
  clock(t); const factory = await brokenClient(generationCheck, 'if (false)');
  await assert.rejects(scenario === collidingHandle ? scenario(t, factory) : scenario(t, { factory }), error =>
    error instanceof assert.AssertionError && /generation check|generation refusal/.test(error.message));
});

async function actionRetirement(t, mode, factory) {
  const f = fixture(t, { factory, readStart: () => 0 });
  const reads = createMacReadState(); f.client.onRetire(() => reads.reset());
  const read = async () => reads.read(await f.client.getAXState('7', { processStart: '1.2' }));
  const old = await read(); reads.endCell([{ type: 'text', text: old.text }], [old]);
  const params = { windowId: '7', processStart: '1.2', readId: old.readId, args: [1] };
  f.hold('click'); const pending = f.client.click(params, params.args).catch(error => error); await tick();
  assert.equal(f.requests.filter(row => row.method === 'click').length, 1);
  if (mode === 'restart') await f.client.restart();
  else { f.children[0].emit('close'); await tick(); }
  assert.equal(reads.fullTree(params), undefined, 'parent read state is empty after retirement');
  const error = await pending;
  assert.equal(error.code, mode === 'restart' ? 'DRIVER_RESTARTED' : 'DRIVER_EXIT');
  assert.equal(error.delivery, 'unknown', 'a lost action reply cannot prove non-delivery');
  assert.equal(error.retry, 'read-first');
  f.release(); await tick(); // A retired reply must never rehydrate parent state.
  assert.equal(reads.fullTree(params), undefined);
  const fresh = await read(); reads.endCell([{ type: 'text', text: fresh.text }], [fresh]);
  const sent = f.requests.length;
  await assert.rejects(f.client.click(params, params.args), { code: 'STALE_READ', delivery: 'not-sent' });
  assert.equal(f.requests.length, sent, 'old action is never dispatched to the replacement');
  const current = { ...params, readId: fresh.readId, args: [printedRow(fresh.text, params.args[0])] };
  const complete = assertCurrent(reads, 'click', current, 'next');
  await f.client.click(current, current.args); complete();
  assert.equal(f.requests.at(-1).params.readId, 1);
  assert.equal(f.children.length, 2);
}
for (const mode of ['restart', 'crash']) {
  test(`${mode} with an action in flight loses its reply, clears parent state and refuses colliding IDs`, async t => {
    clock(t); await actionRetirement(t, mode);
  });
  test(`broken action delivery disposition fails the ${mode} race`, async t => {
    clock(t); const factory = await brokenClient("error, { delivery: 'unknown', retry: 'read-first' }) : error", "error, { delivery: 'not-sent', retry: 'safe' }) : error");
    await assert.rejects(actionRetirement(t, mode, factory), error =>
      error instanceof assert.AssertionError && /lost action reply/.test(error.message));
  });
  test(`broken parent reset fails the ${mode} race`, async t => {
    clock(t); const factory = await brokenClient('listener(error);', 'void error;');
    await assert.rejects(actionRetirement(t, mode, factory), error =>
      error instanceof assert.AssertionError && /parent read state/.test(error.message));
  });
}

async function doubleRestart(t, factory, middleRead = true) {
  const f = fixture(t, { factory, readStart: () => 0 });
  const reads = createMacReadState(), snapshots = [];
  f.client.onRetire(() => reads.reset());
  const read = async () => {
    const snapshot = reads.read(await f.client.getAXState('7', { processStart: '1.2' }));
    reads.endCell([{ type: 'text', text: snapshot.text }], [snapshot]); return snapshot;
  };
  snapshots.push(await read()); await f.client.restart();
  assert.equal(reads.fullTree(window), undefined);
  if (middleRead) snapshots.push(await read()); else await f.client.ping();
  await f.client.restart(); await f.client.restart();
  assert.equal(reads.fullTree(window), undefined);
  const fresh = await read();
  const sent = f.requests.length;
  for (const old of snapshots) {
    const params = { windowId: '7', processStart: '1.2', readId: old.readId, args: [1] };
    await assert.rejects(f.client.click(params, params.args), { code: 'STALE_READ', delivery: 'not-sent' });
    assert.equal(f.requests.length, sent, 'two restarts cannot dispatch an old handle');
    reads.endCell([{ type: 'text', text: old.text }], [old]);
  }
  const params = { windowId: '7', processStart: '1.2', readId: fresh.readId, args: [1] };
  assertCurrent(reads, 'click', params, 'third'); await f.client.click(params, params.args);
  assert.equal(f.requests.at(-1).params.readId, 1); assert.equal(f.children.length, 3);
}
for (const middleRead of [true, false]) test(`two consecutive restarts with middle read=${middleRead} keep old IDs retired`, async t => {
  clock(t); await doubleRestart(t, undefined, middleRead);
});
test('broken generation check fails two consecutive restarts', async t => {
  clock(t); const factory = await brokenClient(generationCheck, 'if (false)');
  await assert.rejects(doubleRestart(t, factory), error =>
    error instanceof assert.AssertionError && /two restarts/.test(error.message));
});

test('every action and retained-map request translates public read IDs only in the current helper', async t => {
  clock(t); const f = fixture(t, { readStart: () => 0, stopControl: { begin: async () => () => {} },
    reply: (request, readId) => ['resolveElement', 'settle', 'click'].includes(request.method) ? { readId } : {} });
  const old = await f.client.getAXState('7', { processStart: '1.2' }); await f.client.restart();
  const fresh = await f.client.getAXState('7', { processStart: '1.2' });
  assert.equal(fresh.readId, 2);
  const binding = { windowId: '7', processStart: '1.2' };
  for (const method of [...DRIVER_ACTION_METHODS, 'resolveElement']) {
    const args = ['setValue', 'selectText'].includes(method) ? [1, 'text'] : method === 'performSecondaryAction' ? [1, 'press'] : method === 'paste' ? ['text'] : [1];
    const sent = f.requests.length;
    await assert.rejects(f.client.request(method, { ...binding, readId: old.readId, args }), { code: 'STALE_READ', delivery: 'not-sent' });
    assert.equal(f.requests.length, sent, method);
  }
  for (const [method, key] of [['click', 'readId'], ['resolveElement', 'readId'], ['settle', 'afterReadId']]) {
    const params = { ...binding, [key]: fresh.readId, ...method === 'settle' ? {} : { args: [1] } };
    const result = await f.client.request(method, params);
    assert.equal(f.requests.at(-1).params[key], 1); assert.equal(params[key], 2); assert.equal(result.readId, 2);
    const sent = f.requests.length;
    await assert.rejects(f.client.request(method, { ...params, [key]: old.readId }), { code: 'STALE_READ', delivery: 'not-sent' });
    assert.equal(f.requests.length, sent);
  }
});

async function listenerFailure(t, factory) {
  const f = fixture(t, { factory }); let resets = 0;
  f.client.onRetire(() => { throw Error('RESET_FAILED'); });
  f.client.onRetire(() => { resets++; });
  await f.client.ping(); await f.client.restart();
  assert.equal(resets, 1, 'remaining reset listeners still run');
  await assert.rejects(f.client.ping(), { code: 'DRIVER_UNHEALTHY', delivery: 'not-sent' });
  await f.client.restart();
  await assert.rejects(f.client.ping(), { code: 'DRIVER_UNHEALTHY', delivery: 'not-sent' });
  assert.equal(f.children.length, 1);
}
test('a throwing retirement listener permanently blocks new dispatch', async t => { clock(t); await listenerFailure(t); });
test('broken listener failure handling is detected before a new helper starts', async t => {
  clock(t); const factory = await brokenClient("catch { retirementFailure ??= Object.assign(fault('DRIVER_UNHEALTHY', undefined, true), { delivery: 'not-sent', retry: 'safe' }); }", 'catch {}');
  await assert.rejects(listenerFailure(t, factory), assert.AssertionError);
});

test('malformed native read IDs and public-ID overflow retire before a number can escape', async t => {
  for (const readId of [0, -1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    const f = fixture(t, { readStart: () => 0, reply: () => ({ readId }) });
    await assert.rejects(f.client.getAXState('7', { processStart: '1.2' }), { code: 'DRIVER_PROTOCOL' });
    assert.deepEqual(f.children[0].signals, ['SIGTERM']);
  }
  const f = fixture(t, { readStart: generation => generation === 1 ? Number.MAX_SAFE_INTEGER - 1 : 0 });
  assert.equal((await f.client.getAXState('7', { processStart: '1.2' })).readId, Number.MAX_SAFE_INTEGER);
  await f.client.restart();
  await assert.rejects(f.client.getAXState('7', { processStart: '1.2' }), { code: 'DRIVER_PROTOCOL' });
});
test('broken public reply translation admits the colliding parent handle', async t => {
  clock(t); const factory = await brokenClient('value.result.readId = publicRead;', 'value.result.readId = nativeRead;');
  await assert.rejects(collidingHandle(t, factory), assert.AssertionError);
});
test('broken request translation refuses a fresh action at the native map', async t => {
  clock(t); const factory = await brokenClient('params[key] = nativeRead;', 'void nativeRead;');
  await assert.rejects(collidingHandle(t, factory), { code: 'STALE_READ' });
});
function skipReadTranslation(field) {
  const translate = 'const publicRead = params[key], nativeRead = publicRead - g.readBase;';
  return brokenClient(translate, `if (key === '${field}') continue;\n        ${translate}`);
}
test('broken afterReadId translation fails settle after a colliding restart', async t => {
  clock(t); const factory = await skipReadTranslation('afterReadId');
  const f = fixture(t, { factory, readStart: () => 0 });
  await f.client.getAXState('7', { processStart: '1.2' }); await f.client.restart();
  const fresh = await f.client.getAXState('7', { processStart: '1.2' });
  await assert.rejects(f.client.request('settle', { windowId: '7', processStart: '1.2', afterReadId: fresh.readId }), { code: 'STALE_READ' });
});


for (const key of ['readId', 'afterReadId']) for (const array of [false, true])
test(`INT22L nested ${key} in a ${array ? 'list' : 'map'} result retires the helper`, async t => {
  const f = fixture(t, { reply: request => request.method === 'getAXState' ? {
    compound: array ? [{ [key]: 1 }] : { [key]: 1 },
  } : {} });
  await assert.rejects(f.client.getAXState('7'), { code: 'DRIVER_PROTOCOL', unhealthy: true });
  assert.equal(f.children[0].signals.length, 1);
});
for (const key of ['readId', 'afterReadId'])
test(`INT22L nested request ${key} is refused before native dispatch`, async t => {
  const f = fixture(t); await f.client.ping();
  const before = f.requests.length;
  await assert.rejects(f.client.request('getState', { compound: [{ [key]: 1 }] }), { code: 'INVALID_PARAMS' });
  assert.equal(f.requests.length, before);
});

async function keyboardIncarnation(t, factory) {
  const f = fixture(t, { factory, readStart: () => 0 });
  const old = await f.client.getAXState('7', { processStart: '1.2' });
  await f.client.restart();
  const fresh = await f.client.getAXState('7', { processStart: '1.2' });
  const count = f.requests.length;
  await assert.rejects(f.client.request('typeText', { windowId: '7', processStart: '1.2', readId: fresh.readId,
    keyboardReadId: old.readId, args: ['a'] }), { code: 'STALE_READ' });
  assert.equal(f.requests.length, count, 'old baseline refuses before dispatch');
  await f.client.request('typeText', { windowId: '7', processStart: '1.2', readId: fresh.readId,
    keyboardReadId: fresh.readId, args: ['a'] });
  assert.equal(f.requests.at(-1).params.keyboardReadId, 1);
}
test('keyboard baseline read IDs stay bound to their helper incarnation', async t => {
  await keyboardIncarnation(t);
});
test('broken keyboard baseline translation admits a colliding old read after restart', async t => {
  const factory = await skipReadTranslation('keyboardReadId');
  await assert.rejects(keyboardIncarnation(t, factory), assert.AssertionError);
});
