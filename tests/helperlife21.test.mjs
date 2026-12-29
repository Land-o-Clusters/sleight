import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { REFUSAL_SITE } from '../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';

const record = { event: 'driver-internal', version: 1, call: 2, site: REFUSAL_SITE.rendererDriverInternal5 };
const injected = { ...record, siteName: 'PRIVATE', message: 'PRIVATE', title: 'PRIVATE' };
const expected = { ...record, siteName: 'rendererDriverInternal5' };

test('renderer cleanup carries only closed stage, delivery and registered site evidence', () => {
  const trace = { event: 'renderer-cleanup', version: 1, call: 2, attribute: 26, web: true, stage: 5,
    failure: [REFUSAL_SITE.gateTargetChanged, 1627, 1, 1], cleanup: [REFUSAL_SITE.gateTargetChanged, 1605, 1, 1] };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...trace, title: 'PRIVATE' })), trace);
  for (const patch of [{ web: 1 }, { attribute: 0 }, { stage: 8 }, { failure: [999999, 0, 1, 0] },
    { cleanup: [0, 0, 1, 3] }, { cleanup: [0, 0, 'PRIVATE', 0] }, { cleanup: [0, 0, 1, 0, 'PRIVATE'] }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...trace, ...patch })), undefined);
});

test('internal fault names come only from the site registry', () => {
  assert.deepEqual(refusalDiagnostic(JSON.stringify(injected)), expected);
  for (const patch of [{ site: 0 }, { site: 999999 }, { site: String(record.site) }, { call: 0 }, { call: 1.5 }, { version: 2 }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...injected, ...patch })), undefined);
});

test('a final private site survives a split stderr line arriving after an unhealthy read reply', async t => {
  const records = [], logs = [], retired = [], build = 'b'.repeat(64);
  const client = createMacDriverClient({ platform: 'darwin', diagnostics: text => logs.push(text),
    prepare: async () => ({ status: 'ready', build, spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => true;
      child.stdin = new Writable({ write(bytes, _, done) {
        const { protocol, platform, nonce, id, method } = JSON.parse(bytes);
        done();
        const send = reply => child.stdout.write(JSON.stringify({ protocol, platform, nonce, id, ...reply }) + '\n');
        queueMicrotask(() => {
          if (method === 'ping') return send({ ok: true, result: { protocol, apiVersion: 2, build, methods: [...DRIVER_CORE_METHODS] } });
          assert.equal(method, 'getAXState');
          assert.equal(id, record.call);
          const line = JSON.stringify(injected) + '\n';
          child.stderr.write(line.slice(0, 16));
          send({ ok: false, error: { code: 'DRIVER_INTERNAL', message: 'DRIVER_INTERNAL',
            unhealthy: true, next: DRIVER_CODES.DRIVER_INTERNAL.next } });
          child.stderr.write(line.slice(16));
          child.emit('close', 70, null);
        });
      } });
      return child;
    } }),
  });
  t.after(() => client.close());
  client.onPrivateDiagnostic(row => records.push(row));
  client.onRetire(error => retired.push(error.code));
  await assert.rejects(client.request('getAXState', { windowId: '202', processStart: '100.25' }), error => {
    assert.equal(error.code, 'DRIVER_INTERNAL');
    assert.equal(error.unhealthy, true);
    assert.doesNotMatch(JSON.stringify(error), /site|PRIVATE|rendererDriverInternal5/);
    return true;
  });
  assert.deepEqual(retired, ['DRIVER_INTERNAL']);
  assert.deepEqual(logs, []);
  assert.deepEqual(records, [expected]);
});
