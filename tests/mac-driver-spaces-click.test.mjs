import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeLocal, nativeToolsSkip, localSpaceFixture, prepareNativeToolsFixture } from './fixtures/mac-driver-tools.mjs';

test('local real click requires the leased window to remain on screen among siblings', { skip: nativeToolsSkip }, () => {
  prepareNativeToolsFixture();
  const data = localSpaceFixture();
  const identity = { ...data.windows[0], identityVerified: true };
  const args = { driverIdentity: identity, lease: { path: '/fixture/lease', token: 'owned' } };
  const lease = { token: 'owned', expires: Date.now() + 30000,
    window: { appId: identity.bundleId, title: identity.title, windowNumber: 7, url: null } };
  const sibling = { ...data.windows[0], windowId: '8', title: 'Sibling',
    bounds: { x: 400, y: 0, width: 200, height: 200 } };
  data.windows.unshift(sibling);
  const send = (inventory = data, request = args, patch = {}) => nativeLocal('real-click', request,
    { spaceInventory: inventory, clickPID: 42, lease, ...patch });
  const admitted = send();
  assert.equal(admitted.result.ok, true, JSON.stringify(admitted));
  assert.equal(admitted.events.filter(e => e[0] === 'post').length, 2);
  const keyed = send(data, args, { lease: { ...lease,
    window: { appId: identity.bundleId, title: JSON.stringify(['7', 42, 'fixture-start']), url: null } } });
  assert.equal(keyed.result.ok, true, JSON.stringify(keyed));
  assert.equal(keyed.events.filter(e => e[0] === 'post').length, 2);
  for (const patch of [
    f => { f.windows[1].onScreen = false; },
    f => { f.windows = [f.windows[0]]; },
    f => { f.windowSnapshots = [f.windows, [f.windows[0], { ...f.windows[1], onScreen: false }]]; },
  ]) {
    const moved = structuredClone(data); patch(moved);
    const refused = send(moved);
    assert.equal(refused.result.ok, false, JSON.stringify(refused));
    assert.equal(refused.events.filter(e => e[0] === 'post').length, 0);
  }
  for (const patch of [
    f => { f.trees[7].AXMinimized = true; },

  ]) {
    const moved = structuredClone(data); patch(moved);
    const refused = send(moved);
    assert.equal(refused.result.ok, false, JSON.stringify(refused));
    assert.equal(refused.events.filter(e => e[0] === 'post').length, 0);
  }
  const visible = structuredClone(data);
  visible.trees[7].AXFullScreen = null;
  assert.equal(send(visible).result.ok, true);
  for (const request of [{}, { ...args, driverIdentity: { ...identity, processStart: 'old' } },
    { ...args, driverIdentity: { ...identity, pid: 43 } }, { ...args, driverIdentity: { ...identity, windowId: '8' } },
    { ...args, driverIdentity: { ...identity, identityVerified: false } },
    { ...args, driverIdentity: { ...identity, bundleId: 'org.test.other' } },
    { ...args, driverIdentity: { ...identity, title: 'Other' } }, { ...args, lease: undefined }]) {
    const refused = send(localSpaceFixture(), request);
    assert.equal(refused.result.ok, false, JSON.stringify(refused));
    assert.equal(refused.events.filter(e => ['post', 'restore'].includes(e[0])).length, 0);
  }
  for (const patch of [{ clickPID: 0 }, { idle: [20, 0] }, { idle: [20, 20, 0] },
    { lease: { ...lease, expires: 0 } }, { lease: { ...lease, token: 'other' } },
    { lease: { ...lease, window: { ...lease.window, windowNumber: 8 } } },
    { lease: { ...lease, window: { ...lease.window, url: 'https://example.test/' } } }]) {
    const refused = send(localSpaceFixture(), args, patch);
    assert.equal(refused.result.ok, false, JSON.stringify(refused));
    assert.equal(refused.events.filter(e => ['post', 'restore'].includes(e[0])).length, 0);
  }
});

test('local real click refuses a missing lease window before posting into a visible app', { skip: nativeToolsSkip }, () => {
  prepareNativeToolsFixture();
  const data = localSpaceFixture();
  const row = nativeLocal('real-click', { driverIdentity: { ...data.windows[0], identityVerified: true },
    lease: { path: '/fixture/lease', token: 'owned' } }, { spaceInventory: data, clickPID: 42,
    lease: { token: 'owned', expires: Date.now() + 30000, window: { appId: data.windows[0].bundleId } } });
  assert.equal(row.result.ok, false, JSON.stringify(row));
  assert.equal(row.events.filter(e => ['post', 'restore'].includes(e[0])).length, 0);
});

test('D194: select a background document by title without AXRaise or AXMain', { skip: nativeToolsSkip }, () => {
  prepareNativeToolsFixture();
  const data = { frontPID: 5, apps: [{ appId: 'test.fake', pid: 42, name: 'Fixture', active: false,
    tree: { AXWindows: [{ key: 'sibling', AXRole: 'AXWindow', AXTitle: 'Sibling', AXWindowNumber: 8 }],
      AXMainWindow: { key: 'target', AXRole: 'AXWindow', AXTitle: 'Untitled 9', AXWindowNumber: 7 } } }],
    cg: [{ kCGWindowOwnerPID: 42, kCGWindowNumber: 7, kCGWindowLayer: 0, kCGWindowIsOnscreen: false }] };
  const { result, events } = nativeLocal('select-window.js', { app: 'Fixture', title: 'Untitled 9' }, data);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.identity.windowNumber, 7);
  assert.deepEqual(events.filter(([kind]) => ['action', 'main', 'post', 'activate'].includes(kind)), []);
});
