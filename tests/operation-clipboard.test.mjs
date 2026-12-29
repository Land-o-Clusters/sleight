import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { operationChannel } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { refuseClipboardRow } from '../plugins/sleight/lib/clipboard-policy.mjs';

const window = { windowId: '3', processStart: '100.25', pid: 21, bundleId: 'com.apple.Safari' };
const root = { id: 1, platform: 'darwin', nonce: 'a'.repeat(64), protocol: 'sleight.driver/1' };
const url = 'https://example.test/';
function scenario(chord, scenario, factory = operationChannel) {
  const steps = [{ method: 'pressKey', args: [chord] }, { method: 'typeText', args: [url] }, { method: 'pressKey', args: ['Return'] }];
  const channel = factory({ ...window, verb: 'open', steps, newTab: chord === 'super+t', url, deadline: Date.now() + 5000 }, { checkActive() {} });
  const progress = (cursor, previous) => channel.progress({ ...root, checkpoint: 'operation', token: channel.token, cursor, previous });
  channel.attach(root, () => {});
  progress(0, null);
  const sent = [];
  for (const [i, step] of steps.entries()) {
    const id = i + 2;
    try {
      channel.frame({ ...root, id, method: step.method, params: { ...window, args: step.args, personToken: 'quiet',
        readId: i + 1, ...i === 0 ? { openLocation: 'bound' } : { openStep: { stage: i === 1 ? 'write' : 'submit' } } },
        deadline: Date.now() + 1500 }, () => {});
    } catch (error) { assert.equal(error.code, 'DRIVER_PROTOCOL'); break; }
    if (i === 0 && scenario === 'paste') {
      assert.throws(() => refuseClipboardRow('menu item Paste, ID: paste:'));
      progress(1, { ...root, id, ok: false, error: { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent' } });
    } else if (i === 0 && scenario === 'hidden') {
      progress(1, { ...root, id, ok: false, error: { code: 'TARGET_CHANGED', delivery: 'not-sent' } });
    } else {
      sent.push(step.method);
      progress(i + 1, { ...root, id, ok: true, result: { delivery: 'sent-verified', clipboardChanged: i === 1 && scenario === 'changed' } });
    }
  }
  return sent;
}
for (const chord of ['super+t', 'super+l']) test(chord + ' respects the live menu refusal and clipboard watch', async () => {
  assert.deepEqual(scenario(chord, 'clear'), ['pressKey', 'typeText', 'pressKey']);
  for (const reason of ['paste', 'hidden']) assert.deepEqual(scenario(chord, reason), []);
  const beforeReturn = ['pressKey', 'typeText'];
  assert.deepEqual(scenario(chord, 'changed'), beforeReturn);
  const file = new URL('../plugins/sleight/lib/mac-driver/client.mjs', import.meta.url);
  const source = readFileSync(file, 'utf8'), anchor = 'clipboardChanged ||';
  assert.equal(source.split(anchor).length, 2);
  const mutated = source.replace(anchor, '').replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) =>
    "from '" + new URL(path, file).href + "'");
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(mutated).toString('base64'));
  assert.throws(() => assert.deepEqual(scenario(chord, 'changed', mutant.operationChannel), beforeReturn), assert.AssertionError);
});
