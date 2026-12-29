import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

for (const riskLevel of ['low', 'medium', 'high']) test('Glide enrolls ' + riskLevel + ' once', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { preapproved: [{ app: 'com.apple.TextEdit', riskLevel }], enroll: true, answer: 'decline' });
  const read = async () => plain((await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' })).result);
  const first = await read();
  assert.match(first, /tied to its signer \(Apple\)/);
  assert.equal(/whole app, including opening files/.test(first), riskLevel !== 'high', first);
  assert.equal(first.includes('sleight-mcp allow remove com.apple.TextEdit'), riskLevel !== 'high', first);
  assert.doesNotMatch(await read(), /tied to its signer|whole app|allow remove/);
  assert.equal(f.cards.length, 0);
  assert.equal(f.enrolls.length, 1);
});
