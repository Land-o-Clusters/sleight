import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMacDriverError, formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { clipboardClientReply } from './fixtures/mac-driver-clipboard-client.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const failure = coordinateHit => ({ code: 'TARGET_CHANGED', message: 'TARGET_CHANGED step=coordinate-pid',
  next: DRIVER_CODES.TARGET_CHANGED.next, unhealthy: false, delivery: 'not-sent', retry: 'safe', coordinateHit });
for (const [diagnostic, text] of [
  [{ case: 'get-pid-failed', axError: -25204 }, ' hit=get-pid-failed axError=-25204;'],
  [{ case: 'foreign-pid', pid: 999, bundleId: 'org.test.cover', sleightProcess: 'other' },
    ' hit=foreign-pid pid=999 bundleId=org.test.cover sleightProcess=other;'],
  [{ case: 'foreign-pid', pid: 999, bundleId: 'none', sleightProcess: 'host' },
    ' hit=foreign-pid pid=999 bundleId=none sleightProcess=host;'],
  [{ case: 'foreign-pid', pid: 0, bundleId: 'none', sleightProcess: 'unknown' },
    ' hit=foreign-pid pid=0 bundleId=none sleightProcess=unknown;'],
  [{ case: 'foreign-pid', pid: 2147483647, bundleId: 'a'.repeat(80), sleightProcess: 'unknown' },
    ` hit=foreign-pid pid=2147483647 bundleId=${'a'.repeat(80)} sleightProcess=unknown;`],
]) test('GCP1 coordinate metadata survives the real client, normalization and formatter: ' + diagnostic.case + '/' + (diagnostic.sleightProcess ?? ''), async () => {
  const reply = await clipboardClientReply({ ok: false, error: failure(diagnostic) });
  assert.equal(reply.ok, false); assert.equal(reply.error.delivery, 'not-sent');
  assert.deepEqual(reply.error.coordinateHit, diagnostic);
  assert.ok(formatMacDriverError(reply.error).includes(text));
  assert.equal(normalizeMacDriverError(reply.error).targetStep, 'coordinate-pid');
});

test('GCP1B caps printed bundle IDs at 80 characters with a marker after validating the whole ID', async () => {
  const diagnostic = { case: 'foreign-pid', pid: 999, bundleId: 'a'.repeat(255), sleightProcess: 'host' };
  let spawns = 0;
  const reply = await clipboardClientReply({ ok: false, error: failure(diagnostic) }, { onSpawn: () => spawns++ });
  assert.equal(reply.error.code, 'TARGET_CHANGED'); assert.equal(reply.error.unhealthy, false);
  assert.equal(reply.error.coordinateHit.bundleId, 'a'.repeat(77) + '...');
  assert.equal(spawns, 1);
  assert.ok(formatMacDriverError(reply.error).includes(`bundleId=${'a'.repeat(77)}... `));
  for (const bundleId of ['a'.repeat(80) + '\n', 'a'.repeat(80) + '\u0001']) {
    const reply = await clipboardClientReply({ ok: false, error: failure({ ...diagnostic, bundleId }) });
    assert.equal(reply.error.code, 'DRIVER_PROTOCOL', 'invalid raw wire metadata is still refused');
  }
});

test('GCP1 diagnostics admit only bounded metadata, never element text or provider messages', () => {
  const valid = { case: 'foreign-pid', pid: 999, bundleId: 'org.test.cover', sleightProcess: 'host' };
  for (const diagnostic of [
    { ...valid, title: 'secret' }, { ...valid, value: 'secret' }, { ...valid, bundleId: 'secret\ntext' },
    { ...valid, bundleId: 'a'.repeat(256) }, { ...valid, pid: -1 }, { ...valid, pid: 2147483648 },
    { ...valid, pid: true }, { ...valid, sleightProcess: 'consent-host /private/path' },
    { case: 'get-pid-failed', axError: -25204, value: 'secret' }, { case: 'get-pid-failed', axError: 0 },
    { case: 'get-pid-failed', axError: 1.5 }, { case: 'get-pid-failed', axError: -2147483649 },
  ]) {
    assert.equal(normalizeMacDriverError(failure(diagnostic)).coordinateHit, undefined);
    assert.doesNotMatch(formatMacDriverError(failure(diagnostic)), /secret|org\.test\.cover|hit=|private/);
  }
  assert.equal(normalizeMacDriverError({ ...failure(valid), code: 'STALE_ELEMENT' }).coordinateHit, undefined);
  assert.equal(normalizeMacDriverError({ ...failure(valid), message: 'TARGET_CHANGED step=coordinate-window' }).coordinateHit, undefined);
  assert.equal(normalizeMacDriverError({ ...failure(valid), delivery: 'unknown' }).coordinateHit, undefined);
  assert.doesNotMatch(formatMacDriverError({ ...failure(undefined), message: JSON.stringify(valid) }), /hit=|org\.test\.cover/);
});

// strip2 F8 (D157) dropped the coordinateHit pairing with code, message and delivery. Malformed hit text still fails.
test('GCP1 real client rejects diagnostic text at the wire boundary', async () => {
  const valid = { case: 'foreign-pid', pid: 999, bundleId: 'org.test.cover', sleightProcess: 'host' };
  for (const error of [
    failure({ ...valid, title: 'private title' }),
    failure({ ...valid, bundleId: 'private\nvalue' }),
  ]) {
    const reply = await clipboardClientReply({ ok: false, error });
    assert.equal(reply.ok, false); assert.equal(reply.error.code, 'DRIVER_PROTOCOL');
    assert.equal(reply.error.coordinateHit, undefined);
    assert.doesNotMatch(formatMacDriverError(reply.error), /private|org\.test\.cover/);
  }
});
