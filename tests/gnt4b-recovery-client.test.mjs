import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';

const record = (windowId = '7') => ({ pid: 42, processStart: '1.2', windowId });
const binding = { windowId: '7', processStart: '1.2' };
const runtimeWindow = { ...record(), app: 'Fixture', title: 'Draft', bundleId: 'test.fixture',
  identityVerified: true, onScreen: true, bounds: { x: 0, y: 0, width: 200, height: 150 } };
function peer(t, createClient = createMacDriverClient, strictStop = false, options = {}) {
  const verifiedWindows = new Set(['7']);
  const requests = [], children = [], timers = [], retirements = [];
  let recover = () => ({ beliefCleared: true, menuClosed: true }), callback, stopBegins = 0;
  const client = createClient({ platform: 'darwin', diagnostics() {},
    stopControl: { begin(params, stop) {
      if (strictStop && !verifiedWindows.has(params.windowId)) throw Object.assign(Error('Stop needs a verified window'), { code: 'IDENTITY_UNVERIFIED' });
      callback = stop; stopBegins++; return () => {}; } },
    prepare: async () => ({ status: 'ready', build: 'b'.repeat(64), spawn: ({ nonce }) => {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      let readId = 0;
      child.send = (r, result) => child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, id: r.id, ok: true, result }) + '\n');
      child.stdin = new Writable({ write(bytes, _, done) {
        const r = JSON.parse(bytes); done(); requests.push(r);
        if (r.control) return;
        queueMicrotask(() => {
          if (options.slowHello && children.length === 3 && r.method === 'ping') {
            options.onHello?.();
            if (options.slowHelloMs) timers.push(setTimeout(() => child.send(r, { protocol: 'sleight.driver/1', apiVersion: 2,
              build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'localTool'] }), options.slowHelloMs));
            return;
          }
          if (options.takeover && r.method === 'typeText') {
            child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, id: r.id,
              ok: false, error: { code: 'PERSON_TOOK_OVER', message: 'PERSON_TOOK_OVER', unhealthy: false,
                next: DRIVER_CODES.PERSON_TOOK_OVER.next, ...options.takeover } }) + '\n');
            return;
          }
          if (options.verifyFault && r.method === 'verifyWindowIdentity') {
            if (options.verifyFault === 'hang') return;
            child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, id: r.id,
              ok: false, error: { code: options.verifyFault, message: options.verifyFault, unhealthy: DRIVER_CODES[options.verifyFault].unhealthy === true,
                next: DRIVER_CODES[options.verifyFault].next } }) + '\n'); return;
          }
          if (r.method === 'ping') child.send(r, { protocol: 'sleight.driver/1', apiVersion: 2, build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'localTool', 'rendererRestore'] });
          else if (r.method === 'resolveApp' && options.runtime)
            child.send(r, { app: { id: runtimeWindow.bundleId, name: runtimeWindow.app, pid: runtimeWindow.pid,
              processStart: runtimeWindow.processStart, running: true, path: '/fixture/Fixture.app' }, windows: [runtimeWindow] });
          else if (r.method === 'rendererRestore') child.send(r, { restored: true, token: r.params.args[0].lease.token });
          else if (r.method === 'recoverMenuBelief') { const result = recover(r);
            if (result?.fault) child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, id: r.id,
              ok: false, error: { code: result.fault, message: result.fault, unhealthy: DRIVER_CODES[result.fault].unhealthy === true, next: DRIVER_CODES[result.fault].next } }) + '\n');
            else if (result) child.send(r, result); }
          else {
            if (r.method === 'verifyWindowIdentity') verifiedWindows.add(r.params.windowId);
            child.send(r, { marker: 'served', ...['click', 'localTool'].includes(r.method) ? { delivery: 'sent-unverified', retry: 'read-first' } : {},
              ...r.params.windowId ? { window: { ...options.runtime ? runtimeWindow : {}, windowId: r.params.windowId,
                processStart: r.params.processStart, pid: r.params.windowId === '8' ? 84 : r.params.windowId === '6' ? 126 : 42 } } : {},
              ...r.method === 'getAXState' ? { text: '0 standard window Fixture', readId: ++readId } : {},
              ...r.method === 'localTool' ? { identity: { pid: r.params.args?.[1]?.boundProcess?.pid ?? 42 } } : {} });
          }
        });
      } });
      child.kill = () => { for (const timer of timers) clearTimeout(timer); child.killed = true; queueMicrotask(() => child.emit('close')); return true; };
      children.push(child); return child;
    } }) });
  client.onRetire(error => retirements.push(error));
  t.after(async () => {
    for (const timer of timers) clearTimeout(timer);
    if (!options.runtime) await client.close();
  });
  return { client, requests, children, timers, retirements, get stopBegins() { return stopBegins; }, stop() { callback(); },
    recover(fn) { recover = fn; },
    emit(state, row = record()) { children.at(-1).stderr.write(JSON.stringify({ event: 'menu-belief-recovery', state, ...row }) + '\n'); },
    async retire() { await client.restart(); } };
}
async function retained(t, createClient) {
  const f = peer(t, createClient); await f.client.health(); f.emit('begin'); await f.retire(); return f;
}
// strip3 (D157): a belief left by a retired helper gets one cleanup try on the next request bound to its app, and
// that request goes ahead whatever the cleanup reports. The D110 and GINT16 holds and their mutants are deleted.
test('gref2b an automatic read skips the menu cleanup; the next bound request runs it once', async t => {
  const f = await retained(t);
  assert.equal((await f.client.request('getAXState', binding, { observationOnly: true })).marker, 'served');
  assert.equal(f.requests.some(row => row.method === 'recoverMenuBelief'), false);
  await assert.rejects(f.client.request('click', { ...binding, readId: 1, args: [1] }, { observationOnly: true }),
    { code: 'INVALID_PARAMS' });
  assert.equal((await f.client.request('getAXState', binding)).marker, 'served');
  assert.equal(f.requests.filter(row => row.method === 'recoverMenuBelief').length, 1);
});
test('strip3 a confirmed cleanup sends the input with no notice', async t => {
  const f = await retained(t);
  const click = await f.client.request('click', { ...binding, readId: 1, args: [1] });
  assert.equal(click.delivery, 'sent-unverified'); assert.equal(click.notices, undefined);
  assert.equal(f.requests.filter(row => row.method === 'recoverMenuBelief').length, 1);
});
for (const [label, outcome] of [
  ['an open menu', () => ({ beliefCleared: false, menuClosed: false })],
  ['an unowned activation', () => ({ beliefCleared: false, menuClosed: false, activationUnowned: true, requiresRead: true })],
  ['a refused cleanup', () => ({ fault: 'PERSON_TOOK_OVER' })],
  ['an unavailable cleanup', () => ({ fault: 'AX_UNAVAILABLE' })],
]) test('strip3 ' + label + ' does not hold the input and is tried once', async t => {
  const f = await retained(t); f.recover(outcome);
  const click = await f.client.request('click', { ...binding, readId: 1, args: [1] });
  assert.equal(click.delivery, 'sent-unverified');
  assert.match(click.notices?.join(' ') ?? '', /cleanup unconfirmed; recovery released/);
  const again = await f.client.request('click', { ...binding, readId: 1, args: [1] });
  assert.equal(again.delivery, 'sent-unverified'); assert.equal(again.notices, undefined);
  assert.equal(f.requests.filter(row => row.method === 'recoverMenuBelief').length, 1, 'one try per record');
  assert.equal(f.requests.filter(row => row.method === 'click').length, 2);
});
test('strip3 cross-window text input runs the cleanup for its source app, then moves', async t => {
  const f = await retained(t);
  f.recover(() => ({ beliefCleared: false, menuClosed: false, activationUnowned: true, requiresRead: true }));
  const source = { ...binding, pid: 42, bundleId: 'test.fixture' };
  const moved = await f.client.request('localTool', { args: ['gxw1-text-move', { source, destination: { ...source, windowId: '9' } }] });
  assert.equal(moved.delivery, 'sent-unverified');
  assert.equal(f.requests.filter(row => row.method === 'recoverMenuBelief').length, 1);
});
const url = new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url);
async function mutant(from, to) {
  let source = await readFile(url, 'utf8'); assert.equal(source.split(from).length, 2, from);
  source = source.replace(from, to).replace(/from (['"])(\.[^'"]+)\1/g, (_, q, path) => 'from ' + q + new URL(path, url).href + q);
  return (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).createMacDriverClient;
}
async function scoped(t, createClient) {
  const f = await retained(t, createClient);
  f.recover(() => ({ fault: 'PERSON_TOOK_OVER' }));
  assert.equal((await f.client.request('getAXState', { windowId: '8', processStart: '8.8' })).marker, 'served', 'unrelated app');
  assert.equal((await f.client.request('getAXState', { windowId: '8', processStart: '1.2' })).marker, 'served', 'another pid with the same start');
  assert.equal((await f.client.request('localTool', { args: ['select-window.js', { boundProcess: { pid: 84, processStart: '1.2' } }] })).marker,
    'served', 'local input for another pid');
  assert.equal((await f.client.request('click', { windowId: '8', processStart: '8.8', readId: 1, args: [1] })).delivery, 'sent-unverified');
  assert.equal(f.requests.filter(r => r.method === 'recoverMenuBelief').length, 0, 'unrelated requests do not run the cleanup');
  const local = await f.client.request('localTool', { args: ['select-window.js', { boundProcess: { pid: 42, processStart: '1.2' } }] });
  assert.equal(local.marker, 'served', 'local input for the app goes ahead');
  assert.equal(f.requests.filter(r => r.method === 'recoverMenuBelief').length, 1, 'local input for the app runs the cleanup');
}
for (const [personTookOver, delivery] of [[true, 'unknown'], [false, 'not-sent']]) {
  test(`menu recovery retains the ${delivery} person-attributed text refusal`, async t => {
    const f = peer(t, createMacDriverClient, false, { takeover: {
      personTookOver, delivery, retry: delivery === 'unknown' ? 'read-first' : 'safe',
    } });
    const before = Date.now();
    await assert.rejects(f.client.request('typeText', { ...binding, readId: 1, args: ['fixture'] }), {
      code: 'PERSON_TOOK_OVER', personTookOver, delivery,
    });
    f.emit('begin');
    await f.retire();
    await f.client.request('getAXState', binding);
    const recovery = f.requests.find(row => row.method === 'recoverMenuBelief');
    assert.ok(recovery?.params.lastPersonInputAt >= before);
    assert.ok(recovery.params.lastPersonInputAt <= Date.now());
  });
}
test('GNT4b bootstrap and identity reads do not require Stop before a window is known', async t => {
  const f = peer(t, createMacDriverClient, true);
  await f.client.health(); f.emit('begin'); await f.retire();
  f.recover(() => ({ beliefCleared: false, menuClosed: false }));
  await f.client.health();
  await f.client.request('resolveApp', { selector: 'fixture.other' });
  await f.client.request('verifyWindowIdentity', { windowId: '8', processStart: '8.8' });
  assert.equal(f.requests.filter(r => r.method === 'recoverMenuBelief').length, 0, 'bootstrap and identity remain inert');
  assert.equal((await f.client.request('getAXState', { windowId: '8', processStart: '8.8' })).marker, 'served');
});
async function fairness(t, createClient) {
  const f = peer(t, createClient); await f.client.health(); f.emit('begin');
  f.emit('begin', { pid: 84, processStart: '8.8', windowId: '8' }); await f.retire();
  f.recover(r => r.params.pid === 42 ? { fault: 'PERSON_TOOK_OVER' } : { beliefCleared: true, menuClosed: true, superseded: true });
  const result = await f.client.request('getAXState', { windowId: '8', processStart: '8.8' });
  assert.equal(result.marker, 'served');
  assert.match(result.notices.join(' '), /real activation/i);
  assert.deepEqual(f.requests.filter(r => r.method === 'recoverMenuBelief').map(r => r.params.pid), [84]);
  const own = await f.client.request('getAXState', binding);
  assert.equal(own.marker, 'served', 'a refused cleanup does not hold its own app');
  assert.match(own.notices.join(' '), /cleanup unconfirmed/);
}
test('GNT4b one app recovery refusal cannot starve a later app record', async t => fairness(t));
test('GNT4b a reused window id and start cannot hold a different pid', async t => {
  const f = peer(t); await f.client.health();
  f.emit('begin', { pid: 42, processStart: '1.2', windowId: '8' }); await f.retire();
  f.recover(() => ({ beliefCleared: false, menuClosed: false }));
  const result = await f.client.request('getAXState', { windowId: '8', processStart: '1.2' });
  assert.equal(result.marker, 'served', 'PID determines app scope even if window and start collide');
  assert.equal(f.requests.some(r => r.method === 'recoverMenuBelief'), false);
});
test('GNT4b R4 the cleanup runs only for the affected app', async t => scoped(t));
test('GNT4b R3 superseded recovery is announced once for that app', async t => {
  const f = await retained(t); f.recover(() => ({ beliefCleared: true, menuClosed: true, superseded: true }));
  await f.client.request('getAXState', { windowId: '8', processStart: '8.8' });
  const result = await f.client.request('getAXState', { ...binding, windowId: '9' });
  assert.match(result.notices.join(' '), /real activation/i);
  assert.equal((await f.client.request('getAXState', binding)).notices, undefined);
  f.emit('begin'); await f.retire();
  const local = await f.client.request('localTool', { args: ['select-window.js', { boundProcess: { pid: 42, processStart: '1.2' } }] });
  assert.match(local.notices.join(' '), /real activation/i, 'a local tool receives the one-shot app notice');
  assert.equal((await f.client.request('getAXState', binding)).notices, undefined);
});
async function silentRetirement(t, createClient) {
  const f = peer(t, createClient); await f.client.health(); await f.retire();
  assert.equal(f.retirements.at(-1).menuBeliefUnconfirmed, undefined, 'no record has no warning');
  await f.client.health(); f.emit('begin'); f.emit('cleared'); await f.retire();
  assert.equal(f.retirements.at(-1).menuBeliefUnconfirmed, undefined, 'cleared record has no warning');
}
test('GNT4b R7 empty and cleared helpers retire without a belief warning', async t => silentRetirement(t));
test('GNT4b R7 begin records retain every window and cleared records retire silently', async t => {
  const f = peer(t); await f.client.health(); f.emit('begin'); f.emit('begin', record('9')); f.emit('cleared', record('9')); await f.retire();
  await f.client.request('getAXState', binding);
  assert.deepEqual(f.requests.filter(r => r.method === 'recoverMenuBelief').map(r => r.params.windowId), ['7'], 'second begin retains first unfinished window');
  f.emit('begin'); f.emit('cleared'); await f.retire(); await f.client.health();
  assert.equal(f.requests.filter(r => r.method === 'recoverMenuBelief').length, 1, 'cleared record does not recover');
  assert.equal(f.retirements.at(-1).menuBeliefUnconfirmed, undefined, 'cleared helper retires without a belief warning');
});
async function stopRecovery(t, createClient) {
  const f = await retained(t, createClient);
  let proof;
  f.recover(r => {
    proof = { armed: f.stopBegins > 0, budget: r.deadline - Date.now() };
    if (proof.armed) f.stop(); return undefined;
  });
  const error = await f.client.request('getAXState', binding).then(() => undefined, error => error);
  assert.ok(proof.armed, 'Stop armed before recovery');
  assert.ok(proof.budget <= 450, 'recovery deadline is at most 450 ms');
  assert.equal(error.code, 'USER_STOPPED');
  assert.ok(f.requests.some(r => r.control === 'stop'), 'Stop reaches recovery request');
  assert.equal(error.menuBeliefUnconfirmed, true, 'Stop retains the affected app warning');
  f.client.userPrompt(); f.recover(() => ({ beliefCleared: true, menuClosed: true }));
  await f.client.request('getAXState', binding);
  assert.equal(f.requests.filter(r => r.method === 'recoverMenuBelief').length, 2, 'Stop retains the record for the next request');
}
test('GNT4b R5 recovery is covered by Stop with a total 450 ms deadline', async t => stopRecovery(t));
async function stopTimer(t, createClient) {
  const original = globalThis.setTimeout, values = [];
  globalThis.setTimeout = (callback, ms, ...args) => { values.push(ms); return original(callback, ms, ...args); };
  try {
    const f = peer(t, createClient); await f.client.health();
    const child = f.children[0], send = child.send; child.send = (r, result) => { if (r.method !== 'click') send(r, result); };
    const action = f.client.request('click', { ...binding, readId: 1, args: [1] });
    await new Promise(resolve => original(resolve, 0)); f.stop();
    await assert.rejects(action, { code: 'USER_STOPPED' });
    assert.ok(values.includes(450), 'configured Stop backstop reaches timer at 450 ms');
    assert.ok(!values.includes(500), 'no 500 ms Mac backstop');
  } finally { globalThis.setTimeout = original; }
}
test('GNT4b R8 Stop timer receives 450 before any begin record', async t => stopTimer(t));
test('GNT4b parent mutants kill R4, R5, R7 and R8 regressions', async t => {
  const variants = [
    ['R7clear', 'g.menuBeliefs.delete(key);', '/* retain cleared record */', silentRetirement],
    ['R5', 'const until = Date.now() + 450;', 'const until = Date.now() + 500;', stopRecovery],
    ['R8', 'const stopBudget = mac ? 450 : 500;', 'const stopBudget = mac ? 500 : 500;', stopTimer],
    ['R4', '(targetPID === undefined ? record.windowId === recoveryIdentity.windowId : record.pid === targetPID);', 'true;', scoped],
    ['R7', "const key = row.pid + ':' + row.processStart + ':' + row.windowId;", "const key = 'one';", async (t, createClient) => {
      const f = peer(t, createClient); await f.client.health(); f.emit('begin'); f.emit('begin', record('9')); await f.retire(); await f.client.request('getAXState', binding);
      assert.equal(f.requests.filter(r => r.method === 'recoverMenuBelief').length, 2, 'both windows recovered');
    }],
  ];
  for (const [rule, from, to, check] of variants) await t.test(rule, async () => {
    const broken = await mutant(from, to); await assert.rejects(check(t, broken), error => { assert.ok(['ERR_ASSERTION', 'KEY_FOCUS_UNAVAILABLE'].includes(error.code)); return true; });
  });
});

async function replacementStop(t, createClient = createMacDriverClient) {
  let hello;
  const waiting = new Promise(resolve => { hello = resolve; });
  const f = peer(t, createClient, false, { slowHello: true, onHello: hello });
  await f.client.health(); f.emit('begin'); await f.retire(); f.recover(() => undefined);
  const outcome = f.client.request('getAXState', binding).then(result => ({ result }), error => ({ error }));
  await Promise.race([waiting, outcome.then(value => { throw value.error ?? Error('replacement did not start'); })]);
  const original = globalThis.setTimeout, values = [];
  globalThis.setTimeout = (fn, ms, ...args) => { values.push(ms); return original(fn, ms, ...args); };
  try {
    const began = performance.now(); f.stop();
    assert.equal(f.children.at(-1).killed, true, 'Stop immediately cancels the replacement handshake');
    const value = await outcome;
    assert.equal(value.error?.code, 'USER_STOPPED');
    assert.ok(performance.now() - began < 1500, 'replacement Stop remains bounded with scheduling margin');
    assert.ok(values.includes(450), 'Stop backstop reaches timer during replacement hello');

    t.diagnostic('M4 replacementStopMs=' + (performance.now() - began).toFixed(3));
  } finally { globalThis.setTimeout = original; }
}
test('GAI3b M4 Stop during replacement slow hello', replacementStop);
test('GAI3b kills M4 replacement Stop mutant', async t => {
  const broken = await mutant('operation.abortStart?.();', '/* omit startup cancellation */');
  await assert.rejects(replacementStop(t, broken), { code: 'ERR_ASSERTION' });
});

async function unavailableRelease(t, mode, verification = false) {
  const f = peer(t, createMacDriverClient, false, verification ? { verifyFault: mode } : {});
  await f.client.health(); f.emit('begin'); await f.retire();
  f.recover(() => mode === 'hang' ? undefined : { fault: mode });
  const first = await f.client.request('getAXState', binding);
  assert.equal(first.marker, 'served', 'the first request goes ahead');
  assert.match(first.notices?.join(' ') ?? '', /cleanup unconfirmed; recovery released/);
  assert.equal((await f.client.request('getAXState', binding)).notices, undefined, 'the release notice appears once');
  assert.equal(f.requests.filter(row => row.method === (verification ? 'verifyWindowIdentity' : 'recoverMenuBelief')).length, 1);
}
for (const mode of ['AX_UNAVAILABLE', 'AX_TIMEOUT', 'DEADLINE_EXCEEDED', 'KEY_FOCUS_UNAVAILABLE', 'hang'])
  test('GINT16 M1 unavailable cleanup releases on its one try: ' + mode, t => unavailableRelease(t, mode));
for (const mode of ['AX_UNAVAILABLE', 'hang'])
  test('GINT16 M1 unavailable identity verification releases on its one try: ' + mode, t => unavailableRelease(t, mode, true));
async function replacementDeadline(t, createClient = createMacDriverClient) {
  const f = peer(t, createClient, false, { slowHello: true, slowHelloMs: 2000 });
  await f.client.health(); f.emit('begin'); await f.retire(); f.recover(() => undefined);
  const began = performance.now();
  const value = await f.client.request('getAXState', binding)
    .then(result => ({ result }), error => ({ error }));
  const elapsedMs = performance.now() - began;
  assert.ok(elapsedMs < 1800, 'replacement hello exceeded its total bound: ' + elapsedMs);
  assert.equal(value.error?.code, 'DEADLINE_EXCEEDED');
  assert.equal(f.children.at(-1).killed, true, 'the replacement timeout retires its peer');
  assert.equal(f.requests.some(row => row.method === 'getAXState'), false, 'ordinary read cannot pass an unfinished hello');
  t.diagnostic('replacementDeadlineMs=' + elapsedMs);
}
test('GINT16 M4 bounds replacement hello without a Stop', replacementDeadline);
test('GINT16 M4 missing spawn timer fails the same no-Stop deadline oracle', async t => {
  const anchor = `spawnTimer = setTimeout(() => {
                  operation.startFailure = fault('DEADLINE_EXCEEDED', undefined, true);
                  stop(operation.g, operation.startFailure, 'SIGKILL'); reject(operation.startFailure);
                }, 450);`;
  const broken = await mutant(anchor, 'spawnTimer = undefined;');
  await assert.rejects(replacementDeadline(t, broken), error => {
    assert.equal(error.code, 'ERR_ASSERTION'); assert.match(error.message, /replacement hello exceeded its total bound/); return true;
  });
});
