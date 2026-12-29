// 2026-12-24: open_file's launch started TextEdit with the file and then reported delivery "not-sent". Once the launch went out,
// only the helper's own "not-sent" proves that nothing was opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';

const identity = { bundleId: 'org.test.Editor', path: '/fixture/Editor.app', executablePath: '/fixture/Editor.app/Contents/MacOS/Editor',
  codeIdentifier: 'org.test.Editor', signingAuthority: 'developer-id', teamIdentifier: 'FIXTURE123', cdHash: 'a'.repeat(40) };
const fault = (code, fields = {}) => Object.assign(Error(code), { code, ...fields });

async function open(t, { launch, inspect = () => identity }) {
  let launches = 0, inspections = 0;
  const app = (running, id = identity) => ({ app: { id: identity.bundleId, name: 'Editor', path: identity.path, running,
    pid: running ? 50 : null, processStart: running ? '7.5' : null, identity: id }, windows: [] });
  const request = async (method, params) => {
    assert.equal(method, 'resolveApp');
    if (!params.launch) return app(false, params.launchScope ? inspect(++inspections) : identity);
    launches++;
    assert.equal(params.openDocument, '/fixture/note.txt');
    return launch(app);
  };
  const safety = createMacSafety({ driver: { helperGeneration: 1, request }, policy: () => ({ allow: true, riskLevel: 'low' }), ancestry: () => [{ pid: 900, path: '/fixture/host' }],
    targetParents: () => [1], approve: async () => true, lease: { acquire: () => 'app', renew() {}, release() {}, close() {} },
    permissions: { app: () => undefined, page() {}, sitesLimited: () => false } });
  t.after(() => safety.close());
  const error = await safety.withOpenApproval('Editor', async decide => {
    assert.equal(await decide(async () => true), true);
    return safety.launchForOpen('Editor', { request, document: '/fixture/note.txt' });
  }, () => {}, '/fixture/note.txt').then(() => undefined, reason => reason);
  return { error, launches };
}

for (const [name, launch, code] of [
  ['the helper could not prove the launch', () => { throw fault('LAUNCH_FAILED', { delivery: 'unknown', retry: 'read-first' }); }, 'LAUNCH_FAILED'],
  ['the helper never answered', () => { throw fault('DEADLINE_EXCEEDED'); }, 'DEADLINE_EXCEEDED'],
  ['the app opened no window', () => { throw fault('NO_WINDOWS_AVAILABLE', { delivery: 'sent-unverified', retry: 'read-first' }); }, 'NO_WINDOWS_AVAILABLE'],
  ['another app came up', app => app(true, { ...identity, cdHash: 'b'.repeat(40) }), 'IDENTITY_CHANGED'],
]) test('the file may be open when ' + name, async t => {
  const { error, launches } = await open(t, { launch });
  assert.equal(launches, 1);
  assert.deepEqual([error?.code, error?.delivery, error?.retry], [code, 'unknown', 'read-first'], error?.stack);
});

test('nothing was opened when the helper says so', async t => {
  const { error } = await open(t, { launch: () => { throw fault('TARGET_CHANGED', { delivery: 'not-sent', retry: 'safe' }); } });
  assert.deepEqual([error?.code, error?.delivery], ['TARGET_CHANGED', 'not-sent']);
});
test('nothing was opened when the app changed before the launch', async t => {
  const { error, launches } = await open(t, { launch: () => assert.fail('no launch'), inspect: () => ({ ...identity, cdHash: 'b'.repeat(40) }) });
  assert.equal(launches, 0);
  assert.deepEqual([error?.code, error?.delivery], ['IDENTITY_CHANGED', 'not-sent']);
});
test('a proven launch passes', async t => {
  assert.equal((await open(t, { launch: app => app(true) })).error, undefined);
});
