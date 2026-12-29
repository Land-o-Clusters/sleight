import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('popup tracking during a recorded Safari read', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-stallfix20-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = macDriverSource(), path = join(root, 'main.swift'), binary = join(root, 'driver');
  stageSwiftFixture(import.meta.url, path, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' +
    await readFile(new URL('./fixtures/stallfix20-popup.swift', import.meta.url), 'utf8'));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr);
  const { travel } = JSON.parse(await readFile(new URL('./fixtures/gsel1-safari-selects.json', import.meta.url)));
  const popup = { windowId: '8', pid: 42, layer: 101, onScreen: true, bounds: { x: 241, y: 303, width: 454, height: 342 } };
  const edit = JSON.parse(await readFile(new URL('./fixtures/giv2-recorded-trees.json', import.meta.url)))['safari-edit-menu-open'].tree;
  for (const [name, menu, blocked, pressed = blocked, touched = false, outer, scenario] of [
    ['same process popup never answers the focus query', popup, true],
    ['full read settles after the popup press', popup, true, true, false, undefined, 'full'],
    ['getApp resolves the already running app', popup, true, true, false, undefined, 'resolve'],
    ['not-sent result leaves the popup open', popup, true, true, false, undefined, 'notSent'],
    ...['click', 'pressKey'].map(method => [method + ' retains focus checks inside settle', popup, false, true, false, method, 'settle']),
    ['first read starts before the pressed popup becomes visible', null, true],
    ['a person opens the menu bar dropdown at popup level', popup, false],
    ['a person takes over after the popup press', popup, false, true, true],
    ['combined capture bind and its leased AX walk', popup, true, true, false, 'getAXStateAndScreenshot'],
    ['screenshot bind and its frame-time AX walk', popup, true, true, false, 'getScreenshot'],
    ...['typeText', 'pressKey', 'click'].map(method => [method + ' retains focus checks', popup, false, true, false, method]),
    ['another app owns the popup', { ...popup, pid: 43 }, false],
    ['menu bar level', { ...popup, layer: 24 }, false],
    ['offscreen popup', { ...popup, onScreen: false }, false],
  ]) await t.test(name, async () => {
    const menuBar = touched || (!pressed && menu.pid === 42 && menu.onScreen);
    const data = recordedFixture(menuBar ? edit : travel.open);
    data.cgWindows = menu ? [...data.windows, menu] : data.windows;
    data.pressed = pressed;
    data.touched = touched;
    data.outer = outer;
    data.notSent = scenario === 'notSent';
    if (scenario === 'settle') data.nested = 'settle';
    data.blockFocus = blocked;
    const file = join(root, 'fixture.json');
    await writeFile(file, JSON.stringify(data));
    const client = createDriverClient({ driverPlatform: 'darwin', platform: 'darwin', requiredMethods: ['ping', 'getAXState'],
      prepare: async () => ({ status: 'ready', build: /^let driverBuild = "([a-f0-9]{64})"/m.exec(source)[1], spawn({ nonce }) {
        return spawn(binary, [file], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
      } }) });
    try {
      if (scenario === 'resolve') {
        const lookup = await client.request('resolveApp', { selector: 'Safari', launch: false, inspectLaunch: true });
        assert.equal(lookup.windows[0].focusedSecureField, 'unavailable');
      }
      const extra = scenario === 'full' ? { read: 'full', settleCapMs: 180 } : {};
      const read = await client.request('getAXState', { windowId: '7', processStart: '1.2', ...extra });
      if (scenario === 'full') assert.ok(read.nativeSettle);
      if (menuBar) {
        assert.match(read.text, /menu bar item .*Edit/);
      } else {
        assert.match(read.text, /pop up button .*Country/);
        assert.match(read.text, /menu item .*Japan/);
        assert.match(read.text, /menu item .*Norway/);
      }
      assert.equal(read.window.focusedSecureField, blocked ? 'unavailable' : undefined);
      const state = await client.request('fixtureState', {});
      assert.equal(state.samples, blocked ? 0 : 2);
      if (outer) assert.equal(state.bindingSkipped, blocked);
      if (blocked) {
        await client.request('getAXState', { windowId: '7', processStart: '1.2' });
        assert.equal((await client.request('fixtureState', {})).samples, menu ? 0 : 2);
      }
    } finally { await client.close(); }
  });
});
