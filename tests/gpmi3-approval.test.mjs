import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

if (process.env.GPMI3_APPROVAL_MUTANT === 'expiry') registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('/runtime-select.mjs')) return loaded;
  const before = 'if (!card.identity) {';
  assert.ok(String(loaded.source).includes(before));
  return { ...loaded, source: String(loaded.source).replace(before,
    "if (!card.identity && preapproved.allows(card.app, 'low')) return true;\n      " + before) };
} });
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');

test('expired native identity check offers a session card through the real runtime and driver client', { skip: replWorkerSkip }, async t => {
  const frames = [];
  const f = await parityRuntime(t, { answer: 'decline',
    preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'high', launchTeam: 'apple' }],
    nativeError(method, params, frame) {
      frames.push(frame);
      if (method === 'resolveApp' && params.inspectGrant) return { code: 'IDENTITY_UNVERIFIED', unhealthy: false };
    } });
  const result = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.writes, []);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  const identity = frames.find(row => row.params.inspectGrant);
  assert.ok(identity.deadline - Date.now() > 25000, 'identity snapshot has room for the measured large-bundle check');
  const ordinary = frames.find(row => row.method === 'ping');
  assert.ok(ordinary.deadline - Date.now() <= 5000, 'ordinary calls retain the short budget');
  assert.equal(f.cards[0][2].always, false);
});
