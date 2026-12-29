import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { escapeReply } from './fixtures/windows-escape-seams.mjs';
import { createWindowsDriverClient } from '../plugins/sleight/lib/windows-driver/client.mjs';
import { formatWindowsDriverError } from '../plugins/sleight/lib/windows-driver/errors.mjs';

// Source: wsit2-owner-20261112c/raw.json, escape-stop-hardware trial 7.
// These distinct reply snapshots do not claim to simulate native scheduling.
for (const [name, escaped, want] of [
  ['hook latch published after the person fault', true, 'USER_STOPPED'],
  ['no hook latch before the reply', false, 'PERSON_TOOK_OVER'],
]) {
  test(`${name} keeps the appropriate stop reason`, () => {
    const { reply } = escapeReply();
    const response = reply({ escaped });
    assert.equal(response.error.code, want);
    assert.equal(response.error.reason, escaped ? 'escape' : 'person-active');
    assert.equal(response.error.personTookOver, !escaped);
    assert.equal(response.error.typed, 7);
    assert.equal(response.error.delivery, 'sent-unverified');
    assert.equal(response.error.retry, 'read-first');
  });
}

const inputMethods = ['click', 'doubleClick', 'rightClick', 'setValue', 'typeText', 'pressKey', 'paste',
  'scroll', 'selectText', 'performSecondaryAction', 'drag', 'stuckMenuEscape'];

test('every input error uses the latched Escape as a backstop', () => {
  const { reply } = escapeReply();
  for (const method of inputMethods) {
    for (const code of ['PERSON_TOOK_OVER', 'ACTION_UNCONFIRMED', 'DEADLINE_EXCEEDED']) {
      // An ordinary completed deadline fault has unhealthy:false. Retirement is
      // a separate Entry path with unhealthy:true, covered below.
      const response = reply({ method, code, escaped: true, typed: 0, attempted: 0 });
      assert.equal(response.ok, false, method);
      assert.equal(response.error.code, 'USER_STOPPED', method);
      assert.equal(response.error.typed, 0);
      assert.equal(response.error.delivery, 'not-sent');
      assert.equal(response.error.retry, 'safe');
      assert.equal(response.error.unhealthy, false);
      assert.equal(response.result, undefined);
    }
  }
});

test('success with a latched Escape keeps its complete payload unchanged', () => {
  const { reply } = escapeReply();
  // Field names from DriverActions.cs's existing action result builders.
  const result = { typed: 7, valueChanged: true, route: 'uia', settle: { reason: 'cap' },
    foregroundChanged: false, clipboardChanged: true };
  for (const method of inputMethods) {
    assert.deepEqual(reply({ method, code: null, escaped: true, result }), reply({ method, code: null, result }));
  }
});

test('retirement with a latched Escape keeps unhealthy and both cleanup outcomes unchanged', () => {
  const { reply } = escapeReply();
  for (const method of inputMethods) for (const cleaned of [false, true]) {
    const response = reply({ method, retirement: true, cleaned, escaped: true });
    assert.deepEqual(response, reply({ method, retirement: true, cleaned }));
    assert.equal(response.error.code, 'DEADLINE_EXCEEDED');
    assert.equal(response.error.unhealthy, true);
    assert.match(response.error.message, new RegExp('Cleanup completed: ' + (cleaned ? 'True' : 'False')));
    assert.match(response.error.message, /Clipboard recovery after termination is unproved/);
  }
});

test('Escape arriving during error serialization still replaces the error', () => {
  const { reply } = escapeReply();
  const response = reply({ escapeOnEncode: true });
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'USER_STOPPED');
});

test('Escape arriving during success serialization preserves success', () => {
  const { reply } = escapeReply();
  assert.deepEqual(reply({ code: null, escapeOnEncode: true }), reply({ code: null }));
});

test('Escape arriving during retirement serialization preserves the retirement warning', () => {
  const { reply } = escapeReply();
  assert.deepEqual(reply({ retirement: true, escapeOnEncode: true }), reply({ retirement: true }));
});

test('non-Escape person input and injected Escape without a physical latch keep their original outcome', () => {
  const { reply } = escapeReply();
  assert.equal(reply().error.code, 'PERSON_TOOK_OVER');
  assert.equal(reply({ code: null }).ok, true);
  for (const method of ['getApp', 'getState', 'getScreenshot', 'verifyWindowIdentity', 'ping'])
    assert.equal(reply({ method, escaped: true, code: null }).ok, true, method);
  assert.equal(reply({ escaped: true, turn: false }).error.code, 'PERSON_TOOK_OVER');
});

for (const outcome of ['stop', 'success', 'retirement', 'clipboard']) test(`real Windows client preserves ${outcome} with a latched Escape`, async t => {
  const { reply } = escapeReply();
  const result = { typed: 7, valueChanged: true, clipboardChanged: outcome === 'clipboard',
    delivery: 'sent-unverified', retry: 'read-first' };
  let killed = 0;
  const client = createWindowsDriverClient({ platform: 'win32', prepare: async () => ({ status: 'ready', spawn({ nonce }) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { killed++; queueMicrotask(() => child.emit('close', 0, null)); return true; };
    child.stdin = new Writable({ write(bytes, _encoding, done) {
      const request = JSON.parse(String(bytes));
      const response = request.method === 'typeText' ? reply({ escaped: true,
        code: ['success', 'clipboard'].includes(outcome) ? null : 'PERSON_TOOK_OVER',
        retirement: outcome === 'retirement', result }) :
        ['turn-start', 'turn-end'].includes(request.method) ? { ok: true, result: {
          turn: request.params.turn, active: request.method === 'turn-start',
        } } : { ok: true, result: {
        protocol: 'sleight.windows-driver/1', methods: ['ping', 'typeText'],
      } };
      queueMicrotask(() => child.stdout.write(JSON.stringify({ ...response, protocol: 'sleight.windows-driver/1',
        nonce, id: request.id }) + '\n')); done();
    } });
    return child;
  } }) });
  t.after(() => client.close());
  const request = client.request('typeText', { windowId: '101', processStart: '1', readId: 1, args: ['abc'] });
  if (outcome === 'success') assert.deepEqual(await request, result);
  else await assert.rejects(request, error => {
    assert.equal(error.code, outcome === 'retirement' ? 'DEADLINE_EXCEEDED' : outcome === 'clipboard' ? 'CLIPBOARD_CHANGED' : 'USER_STOPPED');
    if (outcome === 'retirement') {
      assert.equal(error.unhealthy, true);
      assert.match(error.message, /Cleanup completed: False/);
      assert.match(error.message, /Clipboard recovery after termination is unproved/);
    } else {
      if (outcome === 'stop') assert.equal(error.typed, 7);
      assert.match(formatWindowsDriverError(error, { action: true }), /next=stop-tell-user:/);
    }
    return true;
  });
  if (outcome === 'retirement') assert.equal(killed, 1, 'unhealthy retirement must stop the transport');
});
