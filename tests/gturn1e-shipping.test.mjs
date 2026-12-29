import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settleStatus } from '../plugins/sleight/lib/repl/cell-change.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const recording = JSON.parse(readFileSync(new URL('./fixtures/gturn1e-shipping.json', import.meta.url), 'utf8'));
const options = { skip: replWorkerSkip };
const text = result => result.content.map(item => item.text).join('\n');
const effect = (result, verb) => result.content.find(item => item.text?.startsWith(verb + ' ->'))?.text ?? '';

async function safari(t, initial, { app = 'Safari', bundleId = 'com.apple.Safari' } = {}) {
  const [, title] = /^Window: "([^"]+)"/.exec(initial);
  const actions = [];
  const h = await fixture(t, {
    initial, realPolicy: true, sentVerified: true, wireClient: true,
    windowPatch: { app, bundleId, title, windowSubrole: 'AXStandardWindow' },
    onRequest(method, params, { window }) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (!['click', 'setValue', 'typeText', 'pressKey'].includes(method)) return;
      actions.push([method, ...params.args]);
      return { window, delivery: 'sent-verified' };
    },
  });
  const acquired = await h.js('let app = await cua.getApp({windowId: "101"});');
  assert.equal(acquired.isError, false, text(acquired));
  return { ...h, actions };
}

test('the recorded Shipping text match in browser chrome leaves page load unverified', options, async t => {
  const h = await safari(t, recording.stops[0].tree);
  assert.match(recording.chromeWait.effect, /7 matches.*smart search field/);
  const call = recording.chromeWait.code.split('\n')[0];
  const result = await h.js(call);
  const line = effect(result, 'waitFor');
  assert.equal(result.isError, false, text(result));
  assert.match(line, /7 matches/);
  assert.match(line, /7 in browser chrome; page load unverified/);
  assert.deepEqual(h.actions, []);
  // A matching document row must stay outside the chrome count.
  const page = recording.stops[0].tree.replace(/Description: Sleight Gate [^,]+, URL:/, 'Description: Shipping, URL:');
  h.change(page);
  const mixed = effect(await h.js(call), 'waitFor');
  assert.match(mixed, /8 matches/);
  assert.match(mixed, /7 in browser chrome/);
  assert.doesNotMatch(mixed, /page load unverified/);
  const documentOnly = effect(await h.js('await app.waitFor({ text: "Shipping", role: "web area" }, 0);'), 'waitFor');
  assert.match(documentOnly, /1 match.*web area Shipping/);
  assert.doesNotMatch(documentOnly, /browser chrome/);
});

test('a web area alone does not label an Electron toolbar browser chrome', options, async t => {
  const tree = ['Window: "Shipping", App: Editor.', '0 standard window Shipping', '\t1 toolbar',
    '\t\t2 button Shipping', '\t3 web area Description: Editor, URL: https://fixture.invalid/'].join('\n');
  const h = await safari(t, tree, { app: 'Editor', bundleId: 'org.test.ElectronEditor' });
  const result = await h.js('await app.waitFor({ text: "Shipping", role: "button" }, 0);');
  assert.equal(result.isError, false, text(result));
  const line = effect(result, 'waitFor');
  assert.match(line, /1 match/);
  assert.doesNotMatch(line, /browser chrome|page load unverified/);
  assert.deepEqual(h.actions, []);
});

test('the recorded no-match timeout reports a text-poll outcome separately from native busy-cap', options, async t => {
  const { code, effect: original, tree } = recording.textTimeout;
  assert.match(original, /no match after 5234 ms/);
  const h = await safari(t, tree);
  const wait = code.split('\n').find(line => line.startsWith('await app.waitFor(')).replace('5000', '0');
  const line = effect(await h.js(wait), 'waitFor');
  assert.match(line, /^waitFor -> no match after \d+ ms$/);
  assert.deepEqual(h.actions, []);
  assert.equal(recording.nativeSettle.reason, 'busy-cap');
  assert.equal(settleStatus(recording.nativeSettle, tree), 'still loading');
});
