// A drag that is still pressed at its deadline: the helper's last release and its answer come at that moment, so the client waits for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { DRIVER_API_VERSION, DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

function start(t, answerAfter) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const child = new EventEmitter(), seen = [];
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.signals = [];
  child.kill = (signal = 'SIGTERM') => { child.signals.push([signal, Date.now()]); queueMicrotask(() => child.emit('close')); return true; };
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build: 'b'.repeat(64), spawn({ nonce }) {
    child.stdin = new Writable({ write(bytes, _, done) {
      const request = JSON.parse(bytes); done(); seen.push(request);
      const send = body => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce, id: request.id, ...body }) + '\n');
      if (request.method === 'ping') queueMicrotask(() => send({ ok: true, result: { protocol: request.protocol, apiVersion: DRIVER_API_VERSION,
        build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'settle'] } }));
      if (request.method === 'drag' && answerAfter !== undefined) setTimeout(() => send({ ok: false, error: { code: 'DEADLINE_EXCEEDED',
        message: 'late', next: DRIVER_CODES.DEADLINE_EXCEEDED.next, unhealthy: true, delivery: 'sent-unverified', retry: 'read-first', requiresRead: true } }), request.deadline - Date.now() + answerAfter);
    } });
    return child;
  } }) });
  t.after(() => client.close());
  return { client, child, seen };
}
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise(resolve => setImmediate(resolve)); };
const drag = client => client.request('drag', { windowId: '7', processStart: '1.2', args: [1, 2] }, { timeoutMs: 2000 }).then(() => 'ok', error => error);

test('the helper has time to let go at the deadline before the client ends it', async t => {
  const { client, child, seen } = start(t, 20);
  const result = drag(client); await settle();
  assert.ok(seen.some(request => request.method === 'drag'), 'the drag was sent');
  t.mock.timers.tick(2005); await settle();
  assert.deepEqual(child.signals, [], 'still alive 5 ms after the deadline');
  t.mock.timers.tick(20); await settle();
  const answer = await result;
  assert.deepEqual([answer.code, answer.delivery], ['DEADLINE_EXCEEDED', 'sent-unverified'], 'the helper\'s own answer');
});
test('a helper that never answers is still ended', async t => {
  const { client, child } = start(t);
  const result = drag(client); await settle();
  t.mock.timers.tick(2400); await settle();
  assert.equal((await result).code, 'DEADLINE_EXCEEDED'); assert.equal(child.signals[0][0], 'SIGTERM');
});
