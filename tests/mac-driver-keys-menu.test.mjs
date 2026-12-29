import { spawnDriver } from './fixtures/spawn-driver.mjs';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

const matching = { title: 'Save', mark: '', character: 'S', virtualKey: 1, modifiers: 0, glyph: 0 };
test('real core and action wrapper with fake keyboard, focus and AX menus', {
  skip: process.platform !== 'darwin', timeout: 300000,
}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-keyboard-menu-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'menu.swift'), binary = join(root, 'menu');
  const composed = await macDriverSource();
  const at = composed.lastIndexOf('\ndriverMain()');
  assert.notEqual(at, -1);
  stageSwiftFixture(import.meta.url, source, composed.slice(0, at) + '\n' + await readFile(new URL('./fixtures/mac-driver-keyboard-integration.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary], {
    killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000, maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`menuBinaryBytes=${(await stat(binary)).size}`);
  await t.test('layout and production CGEvent constructors dump fields without posting', async () => {
    const dump = spawnSync(binary, ['--dump-layout'], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000 });
    assert.equal(dump.status, 0, dump.stderr);
    const result = JSON.parse(dump.stdout); t.diagnostic(JSON.stringify(result));
    assert.ok(result.layoutCount > 0);
    assert.ok(result.backgroundLayoutCount > 0);
    assert.deepEqual(result.events.map(e => e.type), [12, 10, 11]);
    assert.deepEqual(result.events.map(e => e.flags), [0x100000, 0x100000, 0]);
    assert.deepEqual(result.events.map(e => e.keyCode), [55, 1, 0]);
    assert.equal(result.events[2].unicode, '🪄');
    for (const event of result.events) {
      assert.equal(event.keyboardType, result.keyboardType); assert.equal(event.sourceState, result.sourceState);
    }
    assert.ok(![0, 1].includes(result.sourceState));
    assert.deepEqual(result.belief, [{ sourceState: result.sourceState, subtype: 1, type: 13 }, { sourceState: result.sourceState, subtype: 2, type: 13 }]);
  });
  const run = async (control = {}, chord = 'cmd+s', read = 'full', preceding = []) => {
    const frame = { x: 0, y: 0, width: 100, height: 100 };
    const fixture = { control, apps: [{ id: 'test.fake', name: 'Fixture', pid: 42, processStart: 'start' }],
      windows: [{ windowId: '7', pid: 42, processStart: 'start', app: 'Fixture', title: 'Untitled', bounds: frame,
        onScreen: !control.offSpace, layer: 0, hidden: false }],
      trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Untitled', AXMinimized: false, AXFullScreen: false, frame, children: [] } } };
    const binding = { windowId: '7', processStart: 'start' };
    const requests = [{ method: 'getAXState', params: binding }, ...preceding.map(params => ({ method: 'modifiers', params: { ...binding, readId: 1, args: [params] } })),
      { method: control.typeText === undefined ? 'pressKey' : 'typeText', params: { ...binding, readId: 1, args: [control.typeText ?? chord], read } }].map((request, i) => ({ ...request,
        protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64), id: i + 1 }));
    const fixturePath = join(root, 'fixture.json'); writeFileSync(fixturePath, JSON.stringify(fixture));
    const result = await spawnDriver(binary, [fixturePath], requests, { budget: 30000, timeout: 10000 });
    assert.equal(result.status, control.focusTimeoutAfterPosts === undefined ? 0 : 70, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, requests.length, result.stdout + result.stderr);
    return { reply: JSON.parse(result.stdout.trim().split('\n').at(-1)), presses: (result.stderr.match(/menu:press/g) ?? []).length,
      keyDowns: (result.stderr.match(/key:keyDown/g) ?? []).length,
      keyCodes: [...result.stderr.matchAll(/key:keyDown:(\d+)/g)].map(match => Number(match[1])),
      traces: result.stderr.trim().split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line)),
      log: result.stderr.trim().split('\n').filter(line => !line.startsWith('{')) };
  };

  for (const reused of [false, true]) await t.test(`Cmd+W unwinds belief after window closure, reused pid=${reused}`, async t => {
    // Lifecycle fault injection: Cmd+W removes the existing numberless window.
    const frame = { x: 0, y: 0, width: 100, height: 100 };
    const data = { control: { closeWindowAfterKey: true, recycleProcessAtClose: reused },
      apps: [{ id: 'test.fake', name: 'Fixture', pid: 42, processStart: 'start' }],
      windows: [{ windowId: '7', pid: 42, processStart: 'start', app: 'Fixture', title: 'Untitled', bounds: frame,
        onScreen: true, layer: 0, hidden: false }],
      trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Untitled', AXMinimized: false, AXFullScreen: false, frame, children: [] } } };
    const path = join(root, `close-${reused}.json`); writeFileSync(path, JSON.stringify(data));
    let log = '';
    const client = createDriverClient({ platform: 'darwin', requiredMethods: ['ping', 'getAXState', 'pressKey'],
      prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => {
        const child = spawn(binary, [path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stderr.on('data', bytes => { log += bytes; }); return child;
      } }) });
    t.after(() => client.close());
    const binding = { windowId: '7', processStart: 'start' }, read = await client.request('getAXState', binding);
    // D157: with the post-key window re-check gone, closing the window can end the key without an error. Either way
    // the belief activation unwinds once, and a recycled process is never deactivated.
    await client.request('pressKey', { ...binding, readId: read.readId, args: ['cmd+w'] }).catch(() => {});
    assert.equal((log.match(/belief:activate/g) ?? []).length, 1, log);
    assert.equal((log.match(/belief:deactivate/g) ?? []).length, reused ? 0 : 1, log);
  });

  for (const [chord, menu] of [['cmd+s', matching], ['cmd+d', { ...matching, character: 'D', virtualKey: 2 }]])
    await t.test(`delivered ${chord} with no tree change presses nothing`, async () => {
      const r = await run({ menus: [menu] }, chord);
      assert.equal(r.reply.ok, true, JSON.stringify(r.reply)); assert.equal(r.keyDowns, 1); assert.equal(r.presses, 0);
      assert.equal(r.reply.result.menuFallbackCount, 0); assert.equal(r.reply.result.note, 'shortcut delivered with no visible change');
    });
  for (const [name, control] of [['zero', { menus: [] }], ['two', { menus: [matching, matching] }],
    ['not quiet', { menus: [matching], reason: 'cap' }], ['not settled', { menus: [matching], settled: false }],
    ['wrong character', { menus: [{ ...matching, character: 'X' }] }], ['wrong virtual key', { menus: [{ ...matching, virtualKey: 2 }] }],
    ['wrong modifiers', { menus: [{ ...matching, modifiers: 1 }] }], ['unknown glyph', { menus: [{ ...matching, glyph: 999 }] }],
    ['disabled', { menus: [{ ...matching, enabled: false }] }], ['missing modifiers', { menus: [{ character: 'S' }] }],
    ['changed tree', { menus: [matching], changedTree: true }], ['partial tree', { menus: [matching], partialTree: true }],
    ['disabled duplicate', { menus: [matching, { ...matching, enabled: false }] }],
    ['malformed character', { menus: [{ ...matching, character: 8 }] }],
    ['malformed code', { menus: [{ ...matching, virtualKey: 'wrong' }] }],
    ['malformed duplicate', { menus: [matching, { ...matching, virtualKey: 'wrong' }] }],
    ['malformed enabled', { menus: [{ ...matching, enabled: 1 }] }], ['empty equivalent', { menus: [{ ...matching, character: '' }] }],
    ['ambiguous zero', { sCode: 0, menus: [{ virtualKey: 0, modifiers: 0 }] }]]) await t.test(name + ' preserves posted delivery and never presses a menu', async () => {
      const r = await run(control);
      assert.equal(r.reply.ok, true, JSON.stringify(r.reply)); assert.equal(r.presses, 0); assert.equal(r.keyDowns, 1);
      assert.equal(r.reply.result.delivery, 'sent-unverified'); assert.equal(r.reply.result.menuFallbackCount, 0);
  });
  for (const [name, patch] of [['mark', { mark: '✓' }], ['title', { title: 'Undo Save' }], ['enabled', { enabled: false }]]) {
    await t.test('changed menu ' + name + ' prevents replay', async () => {
      const r = await run({ menus: [matching], menusAfter: [{ ...matching, ...patch }] });
      assert.equal(r.reply.ok, true); assert.equal(r.keyDowns, 1); assert.equal(r.presses, 0);
      assert.equal(r.reply.result.delivery, 'sent-unverified');
    });
  }
  for (const chord of ['cmd+z', 'shift+cmd+z', 'Command+Z']) await t.test(chord + ' never falls back', async () => {
    const r = await run({ menus: [{ title: 'Undo', mark: '', character: 'Z', virtualKey: 6,
      modifiers: chord.includes('shift') || chord.endsWith('Z') ? 1 : 0, glyph: 0 }] }, chord);
    assert.equal(r.reply.ok, true, JSON.stringify(r.reply)); assert.equal(r.presses, 0); assert.equal(r.keyDowns, 1);
  });
  for (const failure of ['AX_UNAVAILABLE', 'IDENTITY_CHANGED']) for (const phase of ['before', 'after']) await t.test(failure + ' menu read ' + phase, async () => {
    const r = await run({ menus: [matching], menuReadFailure: failure, menuReadPhase: phase });
    assert.equal(r.reply.ok, true); assert.equal(r.presses, 0); assert.equal(r.keyDowns, 1);
    assert.equal(r.reply.result.delivery, 'sent-unverified');
  });
  for (const menus of [[{ ...matching, virtualKey: 31 }]]) await t.test('active non-US layout supplies key and fallback', async () => {
    const r = await run({ sCode: 31, menus });
    assert.equal(r.reply.ok, true); assert.deepEqual(r.keyCodes, [31]); assert.equal(r.presses, 0);
  });
  for (const chord of ['cmd+c', 'cmd+x', 'cmd+v', 'ctrl+v', 'cmd+q', 'cmd+alt+Escape']) await t.test('CB1/session chord ' + chord, async () => {
    // Named physical codes are tested elsewhere; this fixture maps C/X too.
    const r = await run({ menus: [matching] }, chord);
    assert.equal(r.reply.ok, false); assert.equal(r.keyDowns, 0); assert.equal(r.presses, 0);
    assert.equal(r.reply.error.delivery, 'not-sent');
    if (chord === 'cmd+c' || chord === 'cmd+x') {
      assert.equal(r.reply.error.code, 'ACTION_UNSUPPORTED');
      assert.equal(r.reply.error.clipboard, 'untouched');
    }
  });
  // D157 deleted the off-Space window check before keys, so its refusal case is gone.
  await t.test('500 characters stay in the background without activation intervals', async () => {
    const r = await run({ typeText: 's'.repeat(500), paceMs: 4 }, '', 'none');
    assert.equal(r.reply.ok, true, JSON.stringify(r.reply)); assert.equal(r.keyDowns, 500);
    assert.equal(r.reply.result.charactersDelivered, 500); assert.equal(r.reply.result.fakeActiveMs, 0);
    assert.equal(r.traces.filter(row => row.event === 'keyboard-belief').length, 0);
  });
});
