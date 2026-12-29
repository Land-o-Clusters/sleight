import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as module from '../plugins/sleight/lib/read-failure.mjs';

test('a target that responds to the longer re-probe is not diagnosed as hung', async () => {
  const calls = [];
  const diagnosis = await module.diagnoseReadFailure('Editor', 'Control', {
    probeApp: async (app, options) => {
      calls.push([app, options]);
      return { status: calls.length === 1 ? 'timeout' : 'responding', windows: 1 };
    }, readControl: async () => ({ status: 'responding' }),
  });
  assert.equal(diagnosis.kind, 'app-read');
  assert.deepEqual(calls, [['Editor', undefined], ['Editor', { deadlineSeconds: 3 }], ['Control', undefined]]);
});
test('two target timeouts still diagnose a hang, but a failed re-probe stays unknown', async () => {
  for (const second of ['timeout', 'unknown']) {
    let targets = 0;
    const diagnosis = await module.diagnoseReadFailure('Editor', 'Control', {
      probeApp: async app => app === 'Editor'
        ? { status: ++targets === 1 ? 'timeout' : second } : { status: 'responding', windows: 1 },
      readControl: async () => ({ status: 'responding' }),
    });
    assert.equal(diagnosis.kind, second === 'timeout' ? 'app-hung' : 'unknown');
    assert.equal(targets, 2);
  }
});

test('orphan advice uses the probed app and pid rather than the request selector', () => {
  const advice = module.readFailureAdvice('com.example.editor', { kind: 'app-save-panel',
    target: { app: 'Fixture Editor', pid: 84, savePanelOnly: true } });
  assert.match(advice, /Fixture Editor.*84/);
  assert.match(advice, /quit and reopen Fixture Editor/);
  assert.doesNotMatch(advice, /TextEdit|com.example.editor/);
});
test('a Save panel without document windows is named before helper or Space advice', async () => {
  const target = { status: 'responding', app: 'TextEdit', pid: 42, windows: 0, savePanelOnly: true, hidden: false, onScreen: 0, allWindows: 1, fullScreenSpace: true };
  assert.equal(module.classifyReadFailure({ target }), 'app-save-panel');
  assert.equal(module.offSpace(target), false);
  const diagnosis = await module.diagnoseReadFailure('TextEdit', undefined, { probeApp: async () => target });
  assert.equal(diagnosis.kind, 'app-save-panel');
  const advice = module.readFailureAdvice('TextEdit', diagnosis);
  assert.match(advice, /Save Panel Accessory View/); assert.match(advice, /Cancel|Escape/); assert.match(advice, /quit and reopen TextEdit/);
  assert.doesNotMatch(advice, /restart ChatGPT/);
});
test('app hang diagnosis requires a fresh successful control read', () => {
  assert.equal(typeof module.classifyReadFailure, 'function');
  assert.equal(module.classifyReadFailure({ target: { status: 'timeout' }, control: { status: 'responding' }, read: { status: 'responding' } }), 'app-hung');
  assert.equal(module.classifyReadFailure({ target: { status: 'timeout' }, control: { status: 'responding' }, read: { status: 'timeout' } }), 'unknown');
});
test('helper advice requires two responsive AX processes and a failed engine control read', () => {
  assert.equal(typeof module.classifyReadFailure, 'function');
  assert.equal(module.classifyReadFailure({ target: { status: 'responding', windows: 1 }, control: { status: 'responding', windows: 1 }, read: { status: 'timeout' } }), 'helper-stuck');
  for (const status of ['denied', 'absent', 'unknown', 'timeout']) {
    assert.equal(module.classifyReadFailure({ target: { status }, control: { status: 'responding' }, read: { status: 'timeout' } }), 'unknown');
  }
});
test('a responsive control with missing target windows identifies an app window fault', () => {
  assert.equal(typeof module.classifyReadFailure, 'function');
  assert.equal(module.classifyReadFailure({ target: { status: 'responding', windows: 0 }, read: { status: 'responding' } }), 'app-windows');
  assert.equal(module.classifyReadFailure({ target: { status: 'responding', windows: 1 }, read: { status: 'responding' } }), 'app-read');
});
test('unknown diagnosis never instructs a ChatGPT restart or an app quit', () => {
  assert.equal(typeof module.readFailureAdvice, 'function');
  const advice = module.readFailureAdvice('textedit', { kind: 'unknown' });
  assert.doesNotMatch(advice, /(?:restart|quit) ChatGPT|quit textedit/i);
  assert.match(advice, /not determined|could not distinguish/i);
});
test('app hang advice points at the app and preserves unsaved work', () => {
  assert.equal(typeof module.readFailureAdvice, 'function');
  const advice = module.readFailureAdvice('textedit', { kind: 'app-hung', control: 'calculator' });
  assert.match(advice, /calculator.*respond|respond.*calculator/i);
  assert.match(advice, /quit.*textedit/i); assert.match(advice, /unsaved/i);
  assert.doesNotMatch(advice, /restart ChatGPT/);
});
test('independent probe failures and absent control apps stay unknown', async () => {
  assert.equal(typeof module.diagnoseReadFailure, 'function');
  const failure = await module.diagnoseReadFailure('textedit', 'calculator', {
    probeApp: async () => { throw new Error('denied'); }, readControl: async () => ({ status: 'timeout' }),
  });
  assert.equal(failure.kind, 'unknown');
  const absent = await module.diagnoseReadFailure('textedit', undefined, {
    probeApp: async () => ({ status: 'timeout' }), readControl: async () => { throw new Error('must not acquire an unapproved app'); },
  });
  assert.equal(absent.kind, 'unknown');
});
test('an app whose windows are all on another Space is diagnosed without a control app', async () => {
  // On another Space an app's windows leave AXWindows, so only CGWindowList counts them.
  const away = { status: 'responding', windows: 0, minimized: 0, hidden: false, onScreen: 0, allWindows: 2, fullScreenSpace: true };
  assert.equal(module.offSpace(away), true);
  assert.equal(module.offSpace({ status: 'timeout', hidden: false, onScreen: 0, allWindows: 1, fullScreenSpace: true }), true);
  for (const health of [{ ...away, onScreen: 1 }, { ...away, hidden: true }, { ...away, minimized: 2 }, { ...away, allWindows: 0 },
    { ...away, fullScreenSpace: false }, { ...away, fullScreenSpace: undefined }, { status: 'absent' }]) {
    assert.equal(module.offSpace(health), false, JSON.stringify(health));
  }
  const diagnosis = await module.diagnoseReadFailure('TextEdit', undefined, { probeApp: async () => away });
  assert.equal(diagnosis.kind, 'app-off-space');
  const advice = module.readFailureAdvice('TextEdit', diagnosis);
  assert.match(advice, /none of TextEdit's windows are on it/); assert.match(advice, /full-screen or Split View/);
  assert.doesNotMatch(advice, /quit|restart ChatGPT/i);
});
test('one app-health helper answers many probes, and a stuck probe resolves unknown and restarts it', async t => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough, Writable } = await import('node:stream');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let spawned = 0;
  const helper = module.createAppHealthHelper({ timeoutMs: 200, spawnHelper: () => {
    spawned++;
    const child = new EventEmitter(); child.stdout = new PassThrough();
    child.stdin = new Writable({ write(data, _encoding, done) {
      const r = JSON.parse(data);
      if (r.app !== 'stuck') queueMicrotask(() => child.stdout.write(JSON.stringify({ id: r.id, status: 'responding', app: r.app }) + '\n'));
      done();
    } });
    child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
    return child;
  } });
  try {
    assert.deepEqual(await helper.probe('TextEdit'), { status: 'responding', app: 'TextEdit' });
    assert.deepEqual(await Promise.all([helper.probe('A'), helper.probe('B')]), [{ status: 'responding', app: 'A' }, { status: 'responding', app: 'B' }]);
    assert.equal(spawned, 1, 'one process for every probe');
    let resolved = false;
    const stuck = helper.probe('stuck').then(result => { resolved = true; return result; });
    t.mock.timers.tick(199); await Promise.resolve();
    assert.equal(resolved, false, 'the deadline has not elapsed');
    t.mock.timers.tick(1);
    assert.deepEqual(await stuck, { status: 'unknown' });
    assert.deepEqual(await helper.probe('Calculator'), { status: 'responding', app: 'Calculator' });
    assert.equal(spawned, 2, 'the stuck helper was replaced');
  } finally { await helper.close(); }
  assert.deepEqual(await helper.probe('TextEdit'), { status: 'unknown' }, 'closed');
});


test('DPi gives close-count requests 400 ms without shortening ordinary identity requests', async t => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough, Writable } = await import('node:stream');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const helper = module.createAppHealthHelper({ spawnHelper: () => {
    const child = new EventEmitter(); child.stdout = new PassThrough();
    child.stdin = new Writable({ write(data, encoding, done) { done(); } });
    child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
    return child;
  } });
  try {
    let resolved = false;
    const count = helper.windowIdentity({ appId: 'fixture.app', closeCount: true,
      nativeIdentity: { pid: 123, processStart: 1 } }).then(result => { resolved = true; return result; });
    t.mock.timers.tick(399); await Promise.resolve();
    assert.equal(resolved, false);
    t.mock.timers.tick(1);
    assert.deepEqual(await count, { status: 'unknown', unknownReason: 'deadline' });
    resolved = false;
    const identity = helper.windowIdentity({ appId: 'fixture.app' }).then(result => { resolved = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(200); await Promise.resolve();
    assert.equal(resolved, false, 'normal identity retains its existing deadline');
    await helper.close();
    assert.deepEqual(await identity, { status: 'unknown' });
  } finally { await helper.close(); }
});

test('DPi a slow close-count reply retains the shared target helper for queued identity work', async t => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough, Writable } = await import('node:stream');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let starts = 0, kills = 0;
  const helper = module.createAppHealthHelper({ spawnHelper: () => {
    starts++;
    const child = new EventEmitter(); child.stdout = new PassThrough();
    child.stdin = new Writable({ write(data, encoding, done) {
      const request = JSON.parse(data);
      setTimeout(() => child.stdout.write(JSON.stringify({ id: request.id, status: 'unknown' }) + '\n'),
        request.window.closeCount ? 250 : 0);
      done();
    } });
    child.kill = () => { kills++; queueMicrotask(() => child.emit('close')); return true; };
    return child;
  } });
  try {
    const close = helper.windowIdentity({ closeCount: true });
    const ordinary = helper.windowIdentity({ appId: 'fixture.app' });
    t.mock.timers.tick(250);
    assert.deepEqual(await close, { status: 'unknown' });
    t.mock.timers.tick(1);
    assert.deepEqual(await ordinary, { status: 'unknown' });
    assert.equal(starts, 1);
    assert.equal(kills, 0);
  } finally { await helper.close(); }
});

test('target quiet metadata comes from DriverPerson with the exact native window binding', async () => {
  const { PassThrough } = await import('node:stream');
  const requests = [];
  const child = { stdin: new PassThrough(), stdout: new PassThrough(), once() {}, unref() {}, ref() {}, kill() {} };
  child.stdin.on('data', bytes => {
    const request = JSON.parse(bytes);
    child.stdout.write(JSON.stringify({ id: request.id, status: 'ok', windowNumber: 7, pid: 42, processStart: 1,
      appId: 'test.fixture', title: 'Document' }) + '\n');
  });
  let closed = 0;
  const driverIdentity = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', title: 'Document', identityVerified: true };
  const driver = { async request(method, params) {
    requests.push([method, params]);
    if (method === 'listWindows') return { windows: [driverIdentity] };
    return { quietSeconds: 0.75, escapeQuietSeconds: 0.25 };
  }, close() { closed++; } };
  const health = module.createAppHealthHelper({ spawnHelper: () => child, personDriver: driver });
  const result = await health.windowIdentity({ appId: 'test.fixture' });
  assert.equal(result.targetQuietSeconds, 0.75); assert.equal(result.hidIdleSeconds, undefined);
  assert.equal(result.escapeQuietSeconds, 0.25);
  assert.deepEqual(result.driverIdentity, driverIdentity);
  assert.deepEqual(requests, [['listWindows', {}], ['personState', { windowId: '7', processStart: '1.2' }]]);
  // The helper stream is inert. Remove its process reference before close so no
  // unrelated child is signaled by this fixture.
  child.once = (name, fn) => { if (name === 'close') queueMicrotask(fn); };
  await health.close(); assert.equal(closed, 1);
});
