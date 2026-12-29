import { spawnDriver } from './fixtures/spawn-driver.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { createDragViaDriver } from '../plugins/sleight/lib/drag-via-driver.mjs';
import { dragScriptFixture } from './fixtures/drag-script.mjs';
import { fakeDragExecutor, runFakeDragLocal } from './fixtures/drag-via-driver-exec.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';

const mutations = {
  'title-double': ['(options["clickCount"] == nil || driverInteger(options["clickCount"]) == 1)', 'true'],
  'title-right': ['(options["mouseButton"] == nil || options["mouseButton"] as? String == "left")', 'true'],
  'title-modified': ['Set(options.keys).isSubset(of: ["mouseButton", "clickCount"])', 'true'],
  route: ['if let menu = try semantics.tryMenuPress(request, core: core) { return menu }', ''],
  identity: ['driverCoordinateIdentity(attrs) == retained.coordinateIdentity', 'true'],
  ambiguity: ['guard sameLabel.count == 1 else', 'guard true else'],
  disabled: ['                        guard driverBoolean(attrs[kAXEnabledAttribute]) != false else', '                        guard true else'],
  secure: ['guard !element.secure, element.role == "AXMenuItem"', 'guard true, element.role == "AXMenuItem"'],
  root: ['element.root.same(menu)', 'true'],
  bar: ['if inspectingSubmenu || inspectingTitle {\n                try core.menuInspection.record', 'if inspectingSubmenu {\n                try core.menuInspection.record'],
  reason: ['out["semantics"] = "menu-inspection"', 'out["semantics"] = "other"'],
  parent: ['retained.parent.map({ $0.same(parent) }) == true', 'true'],
  request: ['guard !title.isEmpty, core.requestedMenuTitles.contains(where:', 'guard !title.isEmpty, true || core.requestedMenuTitles.contains(where:'],
  read: ['if fullRead || result["semantics"] as? String == "menu-accessibility" || result["semantics"] as? String == "menu-inspection" || result["keyboardObservation"] as? Bool == true, let settle = settle {', 'if fullRead, let settle = settle {'],
};
const frame = { x: 0, y: 0, width: 100, height: 100 };
const menuItem = (title, attrs = {}) => ({ AXRole: 'AXMenuItem', AXTitle: title, AXEnabled: true, actions: ['AXPress'], ...attrs });
const fixture = control => ({ control, displays: [frame],
  apps: [{ id: control.firefoxFile ? 'org.mozilla.firefox' : 'test.fake', name: 'Fixture', pid: 42, processStart: 'start' }],
  windows: [{ windowId: '7', pid: 42, processStart: 'start', app: 'Fixture', title: 'Untitled', bounds: frame, onScreen: true, layer: 0, hidden: false,
    ...control.firefoxFile ? { bundleId: 'org.mozilla.firefox' } : {} }],
  trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Untitled', AXMinimized: false, AXFullScreen: control.fullScreen === true, frame, children: [] } },
  // This legacy negative control covers a disabled item in an already open
  // menu. Closed-menu validation and opening use GMD1's recorded fixtures.
  menu: { AXRole: 'AXMenuBar', children: [{ AXRole: 'AXMenuBarItem', AXTitle: control.firefoxFile ? 'File' : control.apple ? 'Apple' : 'View', AXExpanded: control.alwaysDisabled === true, AXEnabled: true, frame: { x: 0, y: 0, width: 10, height: 10 }, actions: ['AXPress'], children: [
    { AXRole: 'AXMenu', AXExpanded: control.alwaysDisabled === true, children: [menuItem(control.firefoxFile ? 'Open Location…' : 'Basic', control.submenu ? { frame: { x: 10, y: 10, width: 20, height: 20 }, children: [{ AXRole: 'AXMenu', AXExpanded: false, children: [menuItem('Nested command')] }] } : control.alwaysDisabled || control.closedDisabled ? { AXEnabled: false } : {}), menuItem('Scientific'), menuItem('Copy')] },
  ] }, ...control.reparentedExisting ? [{ AXRole: 'AXMenuBarItem', AXTitle: 'Other', AXEnabled: true, children: [
    { AXRole: 'AXMenu', AXExpanded: false, children: [menuItem('Other command')] }] }] : []] },
});
const binding = { windowId: '7', processStart: 'start' };
const envelope = (id, method, params) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64), id, method, params });

test('GLC1 native menu clicks use title paths without frames, through the installed registrar', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-glc1-native-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let source = macDriverSource();
  if (process.env.GLC1_NATIVE_MUTANT) {
    const [before, after] = mutations[process.env.GLC1_NATIVE_MUTANT];
    assert.ok(source.includes(before), 'native variant anchor');
    if (process.env.GLC1_NATIVE_MUTANT.startsWith('title-')) {
      const start = source.indexOf('    func tryMenuPress(');
      assert.ok(start >= 0);
      const menu = source.slice(start);
      assert.ok(menu.includes(before), 'menu title variant anchor');
      source = source.slice(0, start) + menu.replace(before, after);
    } else source = source.replace(before, after);
    if (process.env.GLC1_NATIVE_MUTANT === 'secure') source = source.replace('guard !retained.secure else', 'guard true else');
    if (process.env.GLC1_NATIVE_MUTANT === 'ambiguity') source = source.replace('guard matches.count < 2 else', 'guard true else');
  }
  const at = source.lastIndexOf('\ndriverMain()'); assert.notEqual(at, -1);
  const path = join(root, 'driver.swift'), binary = join(root, 'driver');
  await writeFile(path, source.slice(0, at) + '\n' + await readFile(new URL('./fixtures/glc1-menu.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', binary], { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`nativeBinaryBytes=${(await stat(binary)).size}`);
  const run = async (control = {}, target = { label: 'Basic' }, readId = 1, extras = []) => {
    const requests = [envelope(1, 'getAXState', { ...binding, menuRequests: control.requested ? ['View', 'Basic'] : ['View', 'Other'] }), envelope(2, 'click', { ...binding, readId, args: [target, ...control.options === undefined ? [] : [control.options]] }), ...extras];
    const result = await spawnDriver(binary, [], requests, { budget: 30000, setup: fixture(control), events: true, timeout: 10000,
      env: { ...process.env, SLEIGHT_DRIVER_EVENTS: '1', SLEIGHT_DRIVER_NONCE: 'a'.repeat(64) }, maxBuffer: 65536 });
    assert.equal(result.status, 0, result.stderr);
    const rows = result.stdout.trim().split('\n').map(JSON.parse);
    rows.events = String(result.output[3] ?? '').trim().split('\n').filter(Boolean).map(JSON.parse);
    return rows;
  };
  const realClient = async (data, run) => {
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    const client = createDriverClient({ driverPlatform: 'darwin', platform: 'darwin',
      requiredMethods: ['ping', 'getAXState', 'click', 'resolveApp', 'verifyWindowIdentity'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, GPM5_CLIENT_FIXTURE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(data) + '\n');
        return child;
      } }) });
    try { return await run(client); } finally { await client.close(); }
  };
  await t.test('submenu reaches the real driver client through the production wrapper', async () => {
    await realClient(fixture({ submenu: true }), async client => {
      const first = await client.request('getAXState', { ...binding, menuRequests: ['Basic'] });
      assert.doesNotMatch(first.text, /Nested command/);
      const inspected = await client.request('click', { ...binding, readId: first.readId, args: [{ label: 'Basic' }] });
      assert.equal(inspected.semantics, 'menu-accessibility');
      assert.equal(inspected.delivery, 'sent-unverified');
    });
  });
  await t.test('TextEdit drag replays the engine AX text-move transaction through the real driver client', async () => {
    const data = fixture({});
    const bounds = { x: 100, y: 100, width: 600, height: 400 };
    data.apps = [{ id: 'com.apple.TextEdit', name: 'TextEdit', pid: 7, processStart: '7:100', running: true }];
    data.windows = [{ windowId: '11', pid: 7, processStart: '7:100', bundleId: 'com.apple.TextEdit', app: 'TextEdit', title: '11.txt',
      bounds, onScreen: true, layer: 0, hidden: false }];
    data.trees = { 11: { AXRole: 'AXWindow', AXTitle: '11.txt', AXMinimized: false, AXFullScreen: false, frame: bounds, children: [] } };
    delete data.menu;
    await realClient(data, async driver => {
      const source = (await driver.verifyWindowIdentity('11', { processStart: '7:100' })).window;
      const script = dragScriptFixture({ second: false, background: true, ax: {}, nativeAppResolution: true });
      const run = createDragViaDriver({ driver, bindings: () => ({ source }), current: () => {}, runLocal: runFakeDragLocal });
      const result = await run('drag.js', { app: 'com.apple.TextEdit', windowId: 11, from: 'the current text selection', to: 'end of line 1', dp2: false },
        { run: fakeDragExecutor(script) });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.path, 'accessibility'); assert.equal(result.textChanged, true);
      assert.equal(script.values.get(11), 'beta gamma alpha\n');
      assert.equal(script.activations.length, 0); assert.equal(script.pidEvents.length, 0);
      assert.equal(script.axWrites.filter(Array.isArray).length, 2);
    });
  });
  for (const target of [4, { label: 'Basic' }]) await t.test('closed leaf works by ' + JSON.stringify(target), async () => {
    const [before, after] = await run({}, target);
    assert.equal(before.ok, true, JSON.stringify(before));
    assert.equal(after.ok, true, JSON.stringify(after));
    assert.deepEqual(after.presses, ['Basic']); assert.equal(after.pointerPosts, 0);
    assert.equal(after.result.semantics, 'menu-accessibility');
    assert.equal(after.result.delivery, 'sent-unverified');
  });
  await t.test('a menu action keeps its owned window in the private event stream', async () => {
    const rows = await run();
    const act = rows.events.find(row => row.phase === 'act');
    assert.ok(act); assert.deepEqual(act.window, { id: 7, pid: 42, rect: [0, 0, 100, 100] });
    assert.doesNotMatch(JSON.stringify(rows.events), /Basic|Scientific|Untitled/);
  });
  for (const fullScreen of [false, true]) for (const apple of [false, true]) {
    for (const options of [{ clickCount: 2 }, { mouseButton: 'right' }, { modifiers: ['cmd'] }])
      await t.test(`title options ${JSON.stringify({ fullScreen, apple, options })}`, async () => {
        const [, reply] = await run({ fullScreen, apple, options }, { label: apple ? 'Apple' : 'View' });
        assert.equal(reply.ok, false, JSON.stringify(reply));
        assert.equal(reply.error.code, 'ACTION_UNSUPPORTED'); assert.equal(reply.error.menuRefusal, 'menu-compound');
        assert.equal(reply.error.delivery, 'not-sent'); assert.equal(reply.pointerPosts, 0); assert.deepEqual(reply.presses, []);
      });
  }
  for (const [control, code] of [[{ secure: true }, 'SECURE_FIELD'], [{ wrongRoot: true }, 'STALE_ELEMENT'], [{ reparented: true }, 'STALE_ELEMENT'],
    [{ stop: true }, 'USER_STOPPED'], [{ identity: true }, 'IDENTITY_CHANGED']]) await t.test('menu refuses ' + JSON.stringify(control), async () => {
    const [, reply] = await run(control);
    assert.equal(reply.ok, false); assert.equal(reply.error.code, code, JSON.stringify(reply));
    assert.equal(reply.error.delivery, 'not-sent'); assert.equal(reply.error.retry, 'safe');
    assert.deepEqual(reply.presses, []); assert.equal(reply.pointerPosts, 0);
    if (code === 'IDENTITY_CHANGED') assert.match(formatMacDriverError(reply.error), /step=window-id;/);
  });
  await t.test('clipboard command still refuses without a press', async () => {
    const [, reply] = await run({}, { label: 'Copy' });
    assert.equal(reply.ok, false); assert.equal(reply.error.code, 'ACTION_UNSUPPORTED');
    assert.deepEqual(reply.presses, []); assert.equal(reply.pointerPosts, 0);
  });
  await t.test('a number naming a menu container still refuses without a press', async () => {
    const [, reply] = await run({}, 3);
    assert.equal(reply.ok, false); assert.equal(reply.error.code, 'STALE_ELEMENT');
    assert.deepEqual(reply.presses, []); assert.equal(reply.pointerPosts, 0);
  });
  await t.test('a lost press reply never falls back to pointer input', async () => {
    const [, reply] = await run({ lostPress: true });
    assert.equal(reply.ok, false); assert.equal(reply.error.delivery, 'sent-unverified');
    assert.deepEqual(reply.presses, ['Basic']); assert.equal(reply.pointerPosts, 0);
  });
});
