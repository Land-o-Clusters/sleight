import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { dragScriptFixture } from './fixtures/drag-script.mjs';
import { fakeDragExecutor, runFakeDragLocal } from './fixtures/drag-via-driver-exec.mjs';
import { resumeHelpers } from '../plugins/sleight/lib/launch.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

test('Glide sends the same-window AX text move to the native helper (strip3 deleted D109)', { skip: replWorkerSkip }, async t => {
  resumeHelpers();
  const desktop = dragScriptFixture({ nativeAppResolution: true, second: false, background: true, ax: {} });
  const execute = fakeDragExecutor(desktop);
  const f = await parityRuntime(t, { nativeRequest(method) {
    if (method === 'health') return { inputWitness: { state: 'listening' } };
  }, localToolOptions: { dragExecutor: (...args) => {
    const child = new EventEmitter(); child.kill = () => true;
    const callback = args.pop();
    queueMicrotask(() => execute(...args, (...reply) => {
      callback(...reply); child.emit('exit', 0); child.emit('close', 0);
    }));
    return child;
  }, runLocal: (script, request, options) => {
    if (script === 'drag-focus.js') return { ok: true };
    return runFakeDragLocal(script, request, options);
  } } });
  f.patch({ windowId: '11', pid: 7, processStart: '7:100', title: '11.txt',
    bounds: { x: 100, y: 100, width: 600, height: 400 } });
  const acquired = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(acquired.result.isError, false, plain(acquired.result));
  const before = f.calls.length, text = desktop.values.get(11);
  const result = await f.call('drag', { app: 'TextEdit', windowId: 11,
    from: 'the current text selection', to: 'end of line 1' });
  assert.doesNotMatch(plain(result.result), /Same-window text move isn't supported/);
  assert.ok(f.calls.slice(before).some(row => row.method === 'localTool' && row.params?.args?.[0] === 'gxw1-text-move'),
    JSON.stringify(f.calls.slice(before).map(row => row.method)));
  assert.equal(desktop.events.length + desktop.pidEvents.length, 0, 'no pointer or key events');
  assert.doesNotMatch(plain(result.result), /beta gamma|alpha/, 'document content stays out of the drag receipt');
  void text;
});

// These use the production relay, worker, parent safety and real driver client.
// Only the native wire and desktop APIs are inert. Native-sender suites cover
// event construction separately; these tests catch transport and wiring gaps.
for (const code of ['await app.doubleClick(1);', 'await app.click(1, { clickCount: 2 });']) {
  test(`background double-click reaches the bound native window: ${code}`, { skip: replWorkerSkip }, async t => {
    const f = await parityRuntime(t, { nativeRequest(method, params, window) {
      if (['doubleClick', 'click'].includes(method)) return { window, delivery: 'sent-unverified', retry: 'read-first', postedEvents: 4 };
    } });
    await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
    const result = await f.call('js', { code });
    assert.equal(result.result.isError, false, plain(result.result));
    const input = f.calls.filter(row => ['doubleClick', 'click'].includes(row.method));
    assert.equal(input.length, 1, 'double-click is one action, with no fallback single click');
    assert.equal(input[0].params.windowId, '101'); assert.equal(input[0].params.processStart, '100.25');
    assert.ok(input[0].params.readId > 0);
    assert.equal(Object.hasOwn(input[0].params, 'personToken'), false);
    assert.ok(f.calls.find(row => row.method === 'getAXState').params.args[0].lease.token);
    assert.ok(input[0].method === 'doubleClick' || input[0].params.args[1].clickCount === 2);
    assert.equal(f.calls.some(row => /activate|raise|front/i.test(row.method)), false);
  });
}

for (const [name, args, script] of [
  ['open_file', { app: 'TextEdit' }, 'open-file-window.js'],
  ['select_window', { app: 'TextEdit', title: 'Draft' }, 'select-window.js'],
  ['menu_bar', { op: 'apps' }, 'menubar.js'],
  ['notifications', { op: 'list' }, 'menubar.js'],
]) {
  test(`${name} crosses the real Glide client without a legacy transport`, { skip: replWorkerSkip }, async t => {
    const f = await parityRuntime(t, { localReply: ([script]) => script === 'select-window.js'
      ? { ok: true, target: { appId: 'com.apple.TextEdit', title: 'Draft' } } : { ok: true } });
    const request = { ...args };
    if (name === 'open_file') { request.path = join(f.directory, 'fixture.txt'); writeFileSync(request.path, 'fixture'); }
    const result = await f.call(name, request);
    assert.notEqual(result.result.isError, true, plain(result.result));
    const native = f.calls.filter(row => row.method === 'localTool');
    assert.ok(native.length > 0); assert.ok(native.every(row => row.params.args[0] === script));
    if (name === 'open_file') assert.equal(native.at(-1).params.args[1].op, 'open');
    assert.equal(f.cards.length, name === 'menu_bar' ? 0 : 1);
    assert.deepEqual(f.writes, [], 'session approval writes no persistent grant');
  });
}

test('combined screenshot and tree survive the real worker and client as one capture', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'getAXStateAndScreenshot') return { window, readId: 20, truncated: false,
      text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 button Done',
      screenshot: { mimeType: 'image/jpeg', data: Buffer.from('inert-jpeg-fixture').toString('base64') },
      geometry: { pixelWidth: 800, pixelHeight: 600, scaleX: 1, scaleY: 1,
        bounds: window.bounds }, capture: { status: 'ok', bytes: 18 } };
  } });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = await f.call('js', { code: 'await app.getAXStateAndScreenshot();' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.match(plain(result.result), /button Done/);
  const images = result.result.content.filter(row => row.type === 'image');
  assert.equal(images.length, 1); assert.equal(images[0].mimeType, 'image/jpeg');
  assert.equal(Buffer.from(images[0].data, 'base64').toString(), 'inert-jpeg-fixture');
  assert.equal(f.calls.filter(row => row.method === 'getAXStateAndScreenshot').length, 1);
  assert.equal(f.calls.filter(row => row.method === 'getScreenshot').length, 0);
});

test('a bare yes from an attributed user turn never grants a Glide app', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals: {
    presence: async () => ({ locked: true, idleSeconds: 600 }),
    catalog: async () => ({ apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit' }], defaults: {} }),
  } } });
  const bootstrap = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  const envelope = JSON.parse(plain(bootstrap.result)).sleightTurbo;
  const begin = await f.call('turn_ended', { sleight_turbo: { ...envelope, event: 'begin',
    turn: 'fixture-turn', text: 'yes', origin: 'bridge', turbo: false } }, MOD_META);
  assert.equal(begin.result.isError, false, plain(begin.result));
  const acquired = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(acquired.result.isError, true); assert.equal(f.cards.length, 1);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  assert.deepEqual(f.writes, []);
});
