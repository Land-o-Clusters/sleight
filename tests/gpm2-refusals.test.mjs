import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { createMacDriverClient, DRIVER_PROTOCOL } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { MAC_DRIVER_ERRORS, formatMacDriverError, normalizeMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';

function parentFixture(t, noWindows = false, patch = {}) {
  const calls = [], window = { windowId: '7', processStart: '1.2', pid: 42, bundleId: 'test.fixture',
    app: 'Fixture', title: 'Draft', identityVerified: true, onScreen: true, minimized: false,
    bounds: { x: 0, y: 0, width: 100, height: 100 } };
  const safety = createMacSafety({ driver: { async request(method) {
    calls.push(method);
    assert.equal(method, 'resolveApp');
    return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart },
      windows: noWindows ? [] : [{ ...window, ...patch }] };
  } },
  lease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} },
  approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
  ancestry: () => [{ pid: 999, path: '/fixture/host' }], ownHostPid: () => false,
  permissions: { app() {}, page() {}, sitesLimited: () => false } });
  t.after(() => safety.close());
  return { safety, calls };
}

test('GPM2 parent getApp with no windows asks the user before any content read', async t => {
  const f = parentFixture(t, true);
  await assert.rejects(f.safety.request('getApp', { selector: 'Fixture' }), error => {
    assert.equal(error.code, 'NO_WINDOWS_AVAILABLE');
    assert.match(error.message, /next=ask-user/);
    assert.match(error.message, /cua\.getApp\(/);
    assert.match(error.message, /cua\.getState\(\)/);
    assert.doesNotMatch(error.message, /next=none|Do not retry/); return true;
  });
  assert.deepEqual(f.calls, ['resolveApp']);
});

test('GPM2 parent identity refusal names reacquisition and keeps its fixed step', async t => {
  const f = parentFixture(t, false, { bundleId: 'other.fixture' });
  await assert.rejects(f.safety.request('getApp', { selector: 'Fixture' }), error => {
    assert.equal(error.code, 'IDENTITY_CHANGED');
    assert.match(error.message, /step=bundle-id/);
    assert.match(error.message, /cua\.getApp\(/);
    assert.match(error.message, /select_window/); assert.match(error.message, /cua\.getState\(\)/); return true;
  });
  assert.deepEqual(f.calls, ['resolveApp']);
});

test('GPM2 parent read validation names the request and field without values', async t => {
  const f = parentFixture(t);
  for (const [method, field, params] of [
    ['getApp', 'selector', { selector: 'PRIVATE\nVALUE' }],
    ['getApp', 'launch', { selector: 'Fixture', launch: 'PRIVATE VALUE' }],
    ['getAXState', 'windowId', { windowId: 'PRIVATE VALUE', processStart: '1.2' }],
    ['getAXState', 'processStart', { windowId: '7', processStart: 'PRIVATE\nVALUE' }],
    ['getAXState', 'depth', { windowId: '7', processStart: '1.2', depth: 'PRIVATE VALUE' }],
    ['getAXState', 'budgetMs', { windowId: '7', processStart: '1.2', budgetMs: 'PRIVATE VALUE' }],
    ['getScreenshot', 'format', { windowId: '7', processStart: '1.2', format: 'PRIVATE VALUE' }],
    ['getAXStateAndScreenshot', 'scale', { windowId: '7', processStart: '1.2', scale: 'PRIVATE VALUE' }],
    ['getAXState', 'params', { windowId: '7', processStart: '1.2', 'PRIVATE VALUE': 'PRIVATE VALUE' }],
  ]) await assert.rejects(f.safety.request(method, params), error => {
    assert.equal(error.code, 'INVALID_PARAMS');
    assert.match(error.message, new RegExp(`INVALID_PARAMS on ${method}, field ${field}:`));
    assert.match(error.message, /next=retry-safe/);
    assert.doesNotMatch(error.message, /PRIVATE|next=none|Do not retry/); return true;
  });
  assert.deepEqual(f.calls, [], 'invalid requests never reach the driver');
});

// The complete table checks the model's recovery, separately from the wire's
// proof of delivery. A safe physical disposition never authorizes replaying input.
for (const code of Object.keys(MAC_DRIVER_ERRORS)) test('GPM2 recovery table: ' + code, () => {
  for (const method of [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS]) {
    const action = DRIVER_ACTION_METHODS.includes(method);
    for (const delivery of [undefined, 'not-sent', 'sent-unverified', 'sent-verified', 'unknown']) {
      const failure = { code, message: 'PRIVATE VALUE', next: 'none',
        ...delivery ? { delivery, retry: delivery === 'not-sent' ? 'safe' : 'read-first' } : {} };
      const options = { method, action }, error = normalizeMacDriverError(failure, options);
      const line = formatMacDriverError(failure, options);
      assert.doesNotMatch(line, /PRIVATE VALUE/);
      const permanent = ['METHOD_NOT_FOUND', 'OUTPUT_LIMIT', 'LAUNCH_FAILED', 'CAPTURE_UNSUPPORTED', 'CAPTURE_SIZE_LIMIT', 'CAPTURE_ENCODING_FAILED', 'CAPTURE_SCALE_INVALID', 'CAPTURE_TARGET_INVALID'];
      const acquisition = ['getApp', 'resolveApp', 'listWindows'].includes(method) && ['APP_NOT_FOUND', 'AMBIGUOUS_APP', 'NO_WINDOWS_AVAILABLE', 'WINDOW_NOT_FOUND'].includes(code);
      let expected = MAC_DRIVER_ERRORS[code].next;
      if (!action && permanent.includes(code)) expected = 'stop-tell-user';
      else if (!action && expected === 'none') expected =
        ['APP_NOT_FOUND', 'AMBIGUOUS_APP', 'NO_WINDOWS_AVAILABLE', 'SECURE_FIELD'].includes(code) ? 'ask-user' : 'read-again';
      if (acquisition) expected = code === 'NO_WINDOWS_AVAILABLE' ? 'ask-user' : 'read-again';
      if (code === 'NO_WINDOWS_AVAILABLE') expected = 'ask-user';
      if (code === 'INVALID_PARAMS') expected = 'retry-safe';
      if (MAC_DRIVER_ERRORS[code].unhealthy && ['read-again', 'retry-safe'].includes(expected)) expected = 'restart-helper';
      if ((action || delivery !== undefined) && delivery !== 'not-sent' && expected === 'retry-safe') expected = 'read-again';
      assert.equal(error.next, expected, `${method}: ${line}`);
      if (acquisition) {
        assert.doesNotMatch(error.directive, /app\.getAXState/);
        assert.match(error.directive, /cua\.getState\(\)|select_window/);
      }
      if (error.next === 'none') assert.doesNotMatch(line, /retry=safe/);
      if (error.next === 'retry-safe' && error.delivery !== undefined) {
        assert.equal(error.delivery, 'not-sent', line);
        assert.equal(error.retry, 'safe', line);
      }
      if (error.delivery && error.delivery !== 'not-sent') {
        assert.equal(error.retry, 'read-first');
        assert.notEqual(error.next, 'retry-safe');
      }
      if (['PERSON_HOLDS_MODIFIER', 'SECURE_INPUT_ACTIVE', 'USER_STOPPED', 'CLIPBOARD_CHANGED'].includes(code))
        assert.equal(error.next, 'stop-tell-user', line);
    }
  }
});

test('GPM2 identity stops and stale numbers name callable recovery', () => {
  for (const code of ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'WINDOW_NOT_FOUND']) {
    const line = formatMacDriverError({ code, delivery: 'not-sent', retry: 'safe', identityStep: 'window-id' }, { action: true });
    assert.match(line, /cua\.getApp\(/);
    assert.match(line, /select_window/); assert.match(line, /cua\.getState\(\)/);
  }
  for (const code of ['APP_NOT_FOUND', 'AMBIGUOUS_APP']) {
    const line = formatMacDriverError({ code }, { method: 'getApp' });
    assert.match(line, /cua\.getState\(\)/);
    assert.match(line, /cua\.getApp\(/);
  }
});

test('GPM2 request diagnostics reject untrusted method and field names', () => {
  for (const method of ['getAXState\nPRIVATE VALUE', '__proto__', undefined, 7]) {
    const line = formatMacDriverError({ code: 'INVALID_PARAMS', field: 'PRIVATE VALUE', message: 'PRIVATE VALUE' }, { method });
    assert.doesNotMatch(line, /PRIVATE VALUE|field | on /);
    assert.match(line, /next=none/);
  }
  const input = formatMacDriverError({ code: 'INVALID_PARAMS', field: 'args', delivery: 'not-sent', retry: 'safe' }, { method: 'click' });
  assert.match(input, /next=retry-safe/);
  assert.match(input, /INVALID_PARAMS on click, field args/);
});


function faultClient(t, failures) {
  let calls = 0;
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn() {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new Writable({ write(bytes, encoding, done) {
      const request = JSON.parse(String(bytes)); done();
      const result = { protocol: DRIVER_PROTOCOL, apiVersion: 2, build: 'b'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] };
      const failure = request.method === 'ping' ? undefined : failures[calls++];
      queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: DRIVER_PROTOCOL, platform: 'darwin',
        nonce: request.nonce, id: request.id, ok: !failure,
        ...failure ? { error: { ...failure, next: DRIVER_CODES[failure.code].next, unhealthy: false } } : { result } }) + '\n'));
    } });
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
    return child;
  } }) });
  t.after(() => client.close());
  return { client, count: () => calls };
}

test('GPM2 GLS3 calls 2, 4 and 6 replay read faults through the real client without values or blind retries', async t => {
  const failure = { code: 'INVALID_PARAMS', field: 'menuRequests', message: 'PRIVATE VALUE', delivery: 'not-sent', retry: 'safe' };
  const f = faultClient(t, [failure, failure, failure]);
  for (const call of [2, 4, 6]) await assert.rejects(f.client.request('getAXState', { windowId: '7', processStart: '1.2' }), error => {
    const line = formatMacDriverError(error, { method: 'getAXState' });
    assert.match(line, /INVALID_PARAMS on getAXState, field menuRequests/);
    assert.match(line, /next=retry-safe/);
    assert.doesNotMatch(line, /PRIVATE VALUE|next=none|Do not retry/);
    t.diagnostic(`GLS3 call ${call}: ${line}`); return true;
  });
  assert.equal(f.count(), 3, 'formatting did not dispatch a retry');
});

test('parent input validation names the request, field and exact recovery without values', async t => {
  const f = await fixture(t);
  for (const [field, patch] of [['windowId',{windowId:'PRIVATE'}], ['processStart',{processStart:'PRIVATE\nVALUE'}],
    ['readId',{readId:'PRIVATE'}], ['args',{args:'PRIVATE'}], ['args',{args:[null]}], ['read',{read:'PRIVATE'}]]) {
    await assert.rejects(f.runtime.safety.request('click',{windowId:'101',processStart:'100.25',readId:1,args:[1],...patch}), error => {
      assert.match(error.message,new RegExp('INVALID_PARAMS on click, field '+field));
      assert.match(error.message,/next=retry-safe/); assert.doesNotMatch(error.message,/PRIVATE/); return true;
    });
  }
  assert.equal(f.calls.filter(row=>row.method === 'click').length,0);
});
