import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { MAC_API_FIXES } from '../plugins/sleight/lib/repl/arguments.mjs';
import { createCua } from '../plugins/sleight/lib/repl/cua.mjs';

test('printing a Glide verb gives usage without dispatch or wrapper source', async () => {
  const window = { windowId: '7', processStart: 'start', pid: 42, bundleId: 'test.fake', identityVerified: true };
  const calls = [];
  const cua = createCua({ platform: 'darwin', helpers: {}, write() {}, emitImage() {}, async request(method) {
    calls.push(method);
    return { window, readId: 1, text: 'Fixture' };
  } });
  const app = await cua.getApp('Fixture');
  for (const name of ['click', 'run', 'pickFromList', 'selectText', 'paste', 'pressKey', 'drag', 'setValue']) {
    assert.equal(typeof app[name], 'function');
    const verb = app[name], usage = String(verb);
    assert.equal(usage, MAC_API_FIXES[name] ?? `app.${name}(...)`);
    assert.doesNotMatch(usage, /=>|closed|dispatch|\n/);
    assert.equal(verb.toString(), usage);
    assert.equal(inspect(verb), usage);
    assert.doesNotMatch(Function.prototype.toString.call(verb), /closed|dispatch/);
  }
  assert.deepEqual(calls, ['getApp']);
});
