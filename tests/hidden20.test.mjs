// hidden20: a hidden app is reported as hidden, with the next step, and never as a changed window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

// What the helper sends when a hidden app's window is missing from the one-window query.
const fault = { code: 'IDENTITY_CHANGED', reason: 'app-hidden',
  message: 'IDENTITY_CHANGED\nsleight: the app is hidden; ask the user to unhide it on this Space before input.' };

function onlyHidden(text) {
  assert.equal(text.match(/unhide it on this Space/g)?.length, 1, text);
  assert.doesNotMatch(text, /changed after binding|select_window|step=|\n/, text);
  assert.match(text, /next=ask-user/, text);
}

for (const [name, extra, params] of [
  ['a screenshot read', {}, {}],
  ['a key press that was sent', { delivery: 'sent-unverified', retry: 'read-first' }, {}],
]) test(`hidden app: ${name} says hidden, through the helper wire`, async t => {
  const client = createMacDriverClient({ driverPlatform: 'darwin', platform: 'darwin', prepare: async () => ({
    status: 'ready', build: 'b'.repeat(64), spawn({ nonce }) {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, encoding, done) {
        const r = JSON.parse(bytes); done();
        const reply = r.method === 'ping'
          ? { ok: true, result: { protocol: r.protocol, apiVersion: 2, build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } }
          : { ok: false, error: { ...fault, ...extra, next: DRIVER_CODES.IDENTITY_CHANGED.next, unhealthy: false } };
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform: 'darwin', nonce, id: r.id, ...reply }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
      return child;
    } }) });
  t.after(() => client.close());
  const error = await client.request('getScreenshot', { windowId: '7', processStart: '1.2', ...params }).then(
    () => assert.fail('the fault was lost'), caught => caught);
  const text = formatMacDriverError(error);
  onlyHidden(text);
  if (extra.delivery) assert.match(text, /delivery=sent-unverified; retry=read-first;/);
});

const app = { id: 'test.editor', name: 'Editor', path: '/Applications/Editor.app' };
const running = { ...app, pid: 42, processStart: '100.2' };
const identity = { bundleId: app.id, path: app.path, executablePath: app.path + '/Contents/MacOS/Editor',
  codeIdentifier: app.id, teamIdentifier: '', cdHash: 'a'.repeat(40) };
const window = { windowId: '3', pid: 42, processStart: '100.2', bundleId: app.id, app: app.name, title: 'Document',
  identityVerified: true, windowSubrole: 'AXStandardWindow', bounds: { x: 0, y: 0, width: 500, height: 400 }, hidden: true };

async function refusal(t, resolve) {
  const safety = createMacSafety({
    driver: { async request(method, params) {
      if (method === 'resolveApp') return resolve(params);
      assert.equal(method, 'verifyWindowIdentity');
      throw Object.assign(Error(fault.message), { code: fault.code, reason: fault.reason });
    } },
    policy: () => ({ allow: true }),
    ancestry: () => [{ pid: 90, path: '/Applications/Host.app/Contents/MacOS/Host' }],
    targetParents: () => [1], permissions: { app() {}, page() {}, sitesLimited: () => false },
    approve: async () => true,
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
  });
  t.after(() => safety.close());
  return safety.request('getApp', { selector: app.name }).then(() => assert.fail('a hidden app was acquired'), error => error.message);
}

test('hidden app: getApp answers one sentence, without the changed-window line beside it', async t => {
  onlyHidden(await refusal(t, () => ({ app: running, windows: [window] })));
});

test('hidden app: getApp of an app sleight launched keeps the same sentence', async t => {
  onlyHidden(await refusal(t, params => params.launch === true
    ? { app: { ...running, running: true, identity }, windows: [window] }
    : { app: { ...app, running: false, pid: null, processStart: null, identity }, windows: [] }));
});

test('hidden app: getApp with no listed window says hidden, not that no window opened', async t => {
  const text = await refusal(t, () => ({ app: { ...running, hidden: true }, windows: [] }));
  onlyHidden(text);
  assert.match(text, /NO_WINDOWS_AVAILABLE/);
});
