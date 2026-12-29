import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

// The same recorded TextEdit shape used by GTS1, from
// gfx1c-live/native-haiku-textedit-insert-line-G-r1/transcript.jsonl:43.
// Window geometry is recordedFixture's inert adapter, with no AXWindowNumber.
const recording = readFileSync(new URL('./fixtures/gfx1d-textedit-insert-line.txt', import.meta.url), 'utf8');
const inventory = recordedFixture(recording);
const window = { ...inventory.windows[0], bundleId: 'com.apple.TextEdit', app: 'TextEdit',
  title: 'Source-2d6a9643.txt', identityVerified: true };
const binding = { windowId: window.windowId, processStart: window.processStart };

async function fixture(t) {
  let readId = 0, posts = 0;
  const driver = { helperGeneration: 1, async restart() {}, async close() {}, async ping() { return { build: 'b'.repeat(64) }; },
    async request(method, params, options) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, text: recording, readId: ++readId, truncated: false };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'click') {
        if (!posts) throw Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent' });
        posts++;
        return { window, delivery: 'sent-unverified' };
      }
      assert.fail('unexpected driver request ' + method);
    } };
  const safety = createMacSafety({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'b'.repeat(64)),
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 999, path: '/fixture/Host' }], permissions: { app() {}, page() {}, sitesLimited: () => false } });
  safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  t.after(() => safety.close());
  await safety.request('getApp', { selector: 'TextEdit' });
  return { get posts() { return posts; },
    input: () => safety.request('click', { ...binding, readId: 1, args: [2] }) };
}

test('GTS1B a native takeover error posts no input', async t => {
  const current = await fixture(t);
  await assert.rejects(current.input(), { code: 'PERSON_TOOK_OVER' });
  assert.equal(current.posts, 0);
});
