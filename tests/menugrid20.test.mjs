import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';

// The normal gate needs no git history. The one-off comparison also runs the
// same assertions against the pre-fix driver and identifies how each failed.
const base = '518606d7367d4a9f527c24c8213ff129eb1bd71b';
function replay(commit) {
  let body = macDriverReplaySource({ commit });
  // Allow a fixture row and the window census to change between phases.
  body = replaceOnce(body, '    let fake: DriverObject?\n', '    var fake: DriverObject?\n');
  const inventory = 'final class DriverInventory {\n    let fixture: DriverObject?';
  body = replaceOnce(body, inventory, inventory.replace('let fixture', 'var fixture'));
  // Observe the fixture bridge and transport only. Leave planning, binding,
  // event construction, dispatch and the release path intact.
  const encode = 'encoded[ObjectIdentifier(event)] = point';
  body = replaceOnce(body, encode, encode + '; menuTrace.encode(event, point)');
  const send = 'DriverGateFixtureCounter.shared.recordEvent(event, pid: pid)';
  body = replaceOnce(body, send, send + '; menuTrace.sent(event)');
  const entry = readFileSync(new URL('./fixtures/menugrid20.swift', import.meta.url), 'utf8');
  return replaceOnce(body, '\ndriverMain()\n', '\n' + entry + '\n');
}

function compile(t, commit) {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-menugrid20-')));
  const path = join(dir, 'main.swift'), binary = join(dir, 'driver');
  stageSwiftFixture(import.meta.url, path, replay(commit));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(dir, 'modules'), path, '-o', binary],
  { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr || String(built.error));
  return binary;
}

const bounds = { x: 100, y: 50, width: 800, height: 600 };
const menu = { x: 260, y: 170, width: 200, height: 180 };
const document = { windowId: '7', pid: 42, bounds, layer: 0, onScreen: true, hidden: false,
  processStart: '1.2', bundleId: 'test.menugrid', app: 'Fixture', title: 'Fixture' };
const popup = { windowId: '8', pid: 42, bounds: menu, layer: 101, onScreen: true };
const other = { ...popup, windowId: '9' };
// The three window-server rows from the 2026-12-27 scratch app, macOS 27.3.
const host = { ...document, windowId: '331122', bounds: { x: 516, y: 163, width: 480, height: 432 } };
const inner = { ...popup, windowId: '331123', onScreen: false, bounds: { x: 616, y: 266, width: 160, height: 218 } };
const shell = { ...popup, windowId: '331124', bounds: { x: 541, y: 191, width: 310, height: 368 } };
const node = (key, AXRole, frame, children = []) => ({ key, AXRole, pid: 42, frame, children });

function run(binary, { web, outside, recorded, tall, container, windows = [popup], ...changes }) {
  const doc = recorded ? host : document, frame = recorded ? inner.bounds : menu;
  const cell = { ...node('cell', 'AXButton', recorded ? { x: 656, y: 351, width: 40, height: 40 }
    : { x: outside ? 510 : 310, y: 210, width: 40, height: 20 }),
    AXTitle: 'Grid cell', AXEnabled: false, actions: [] };
  if (tall) cell.frame = { x: 270, y: 180, width: 180, height: 900 };
  const grid = node('group', 'AXGroup', frame, [cell]);
  const item = web ? { ...cell, AXRole: 'AXMenuItem', AXEnabled: true, actions: ['AXPress'] }
    : node('item', 'AXMenuItem', frame, [grid]);
  const end = { ...cell, key: 'end', AXTitle: 'Destination', frame: { x: 365, y: 260, width: 20, height: 20 } };
  const picker = node('menu', changes.surface ?? 'AXMenu', frame, changes.surface ? [grid] : [item]);
  if (container) { picker.key = 'cell'; cell.key = 'inside'; }
  if (changes.method === 'drag') grid.children.push(end);
  const root = node('root', 'AXWindow', doc.bounds, [web ? node('web', 'AXWebArea', doc.bounds, [picker]) : picker]);
  const fixture = { apps: [{ id: document.bundleId, name: document.app, pid: 42, processStart: '1.2' }],
    windows: [doc], cgWindows: [doc, ...windows], ...changes,
    trees: { [doc.windowId]: { ...root, AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false } } };
  const child = spawnSync(binary, [], { input: JSON.stringify(fixture) + '\n', encoding: 'utf8',
    timeout: 20000, killSignal: 'SIGKILL' });
  assert.equal(child.status, 0, child.stderr || String(child.error));
  const [read, reply] = child.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(read.ok, true, JSON.stringify(read.error));
  assert.deepEqual(read.posts, []);
  assert.match(read.result.text, web ? /menu item .*Grid cell/ : /button \(disabled[^)]*\).*Grid cell/);
  return reply;
}

function verify(reply, expected, { outside, recorded }) {
  if (typeof expected === 'string') {
    assert.equal(reply.ok, false);
    assert.equal(reply.error.code, expected);
    assert.equal(reply.error.disposition?.delivery ?? reply.error.delivery, 'not-sent');
    if (expected === 'TARGET_CHANGED') assert.equal(reply.gateChanged, true);
    assert.deepEqual(reply.posts, []);
    assert.deepEqual(reply.events, []);
    return;
  }
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  assert.equal(reply.result.delivery, 'sent-unverified');
  assert.deepEqual(reply.posts, ['42:1', '42:2']);
  const screen = recorded ? [676, 371] : [outside ? 530 : 330, 220];
  const local = recorded ? (expected === 331123 ? [60, 105] : [160, 208])
    : expected === 8 ? [70, 50] : [outside ? 430 : 230, 170];
  assert.deepEqual(reply.events, [1, 2].map(type => ({
    type, pid: 42, window91: expected, window92: expected, screen, local,
  })));
}

const winshot = [
  ['attached sheet', { surface: 'AXSheet', windows: [{ ...popup, layer: 0, onScreen: false },
    { ...popup, layer: 0, windowId: '9', bounds: { x: 230, y: 150, width: 290, height: 250 } }] }, 8],
  ['popover', { surface: 'AXPopover', windows: [{ ...popup, layer: 0 }] }, 8],
  ['sheet drawn in its document', { surface: 'AXSheet', windows: [] }, 7],
  ['wheel inside menu', { method: 'scroll' }, 8],
  ['drag inside menu', { method: 'drag' }, 8],
  ['wheel on the menu itself', { method: 'scroll', container: true }, 8],
  ['wheel on a list taller than its menu', { method: 'scroll', tall: true }, 8],
  ...['AXPopover', 'AXSheet'].map(surface => ['wheel on ' + surface, {
    method: 'scroll', container: true, surface, windows: [{ ...popup, layer: 0 }],
  }, 8]),
  ...['scroll', 'drag'].flatMap(method => [
    [method + ' with two matching windows', { method, windows: [popup, other] }, 'STALE_ELEMENT'],
    [method + ' in a menu drawn in the document', { method, windows: [] }, 7],
    [method + ' after a popup appears', { method, windows: [], beforeSend: [document, popup] }, 'TARGET_CHANGED'],
    [method + ' with missing menu frame', { method, lostFrame: 'menu' }, 'STALE_ELEMENT'],
    [method + ' with missing cell frame', { method, lostFrame: 'cell' }, 'STALE_ELEMENT'],
    [method + ' after popup replacement', { method, beforeSend: [document, other] }, 'TARGET_CHANGED'],
    [method + ' after popup disappears', { method, beforeSend: [document] }, 'TARGET_CHANGED'],
  ]),
];
const cases = [
  ['one matching popup gets both events', {}, 8],
  ['recorded menu inside a visible shell', { recorded: true, windows: [shell, inner] }, 331123],
  ['shell alone cannot receive a click', { recorded: true, windows: [shell] }, 'STALE_ELEMENT'],
  ['two shells still cover one unique menu', { recorded: true, windows: [shell, inner, { ...shell, windowId: '331125' }] }, 331123],
  ['offscreen menu alone keeps the document route', { recorded: true, windows: [inner] }, 331122],
  ['partial overlap is insufficient', { recorded: true, windows: [inner, { ...shell, bounds: { ...shell.bounds, x: 617 } }] }, 'STALE_ELEMENT'],
  ['shell vanishes before send', { recorded: true, windows: [inner, shell], beforeSend: [host, inner] }, 'TARGET_CHANGED'],
  ['in-window menu keeps document coordinates', { windows: [] }, 7],
  ['foreign and offscreen popups are ignored', { windows: [{ ...popup, pid: 99 }, { ...other, onScreen: false }] }, 7],
  ['duplicate popup bounds', { windows: [popup, other] }, 'STALE_ELEMENT'],
  ['shifted popup', { windows: [{ ...popup, bounds: { ...menu, x: 262 } }] }, 'STALE_ELEMENT'],
  ['cell outside popup', { outside: true }, 'STALE_ELEMENT'],
  ['missing live menu frame', { lostFrame: 'menu' }, 'STALE_ELEMENT'],
  ['missing live cell frame', { lostFrame: 'cell' }, 'STALE_ELEMENT'],
  ['popup replaced after resolution', { beforeSend: [document, other] }, 'TARGET_CHANGED'],
  ['page menu ignores even an exact popup match', { web: true }, 7],
  ['closed menu cannot click through to the document', { lostFrame: 'cell', afterRead: [document] }, 'STALE_ELEMENT'],
];

test('menugrid20 offline driver instrumentation matches the fixture transport', () => {
  assert.ok(replay().includes('let menuTrace = MenuTrace()'));
});

const pinned = '8a3f783cdcaddab0bae1568f04849db984a2e6b8';
for (const commit of process.argv.includes('--compare-base') ? [base, undefined] :
  process.argv.includes('--compare-winshot') ? [pinned, undefined] : [undefined]) {
  const label = commit?.slice(0, 9) ?? 'head';
  test('menugrid20 numbered clicks ' + label, { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const binary = compile(t, commit);
    if (commit !== base) for (const [name, options, expected] of winshot) await t.test(name, () => {
      const reply = run(binary, options), window = commit ? 7 : expected;
      if (!options.method || typeof window === 'string') return verify(reply, window, options);
      assert.equal(reply.ok, true, JSON.stringify(reply.error));
      const wheel = options.method === 'scroll';
      assert.deepEqual(reply.events.map(e => e.type), wheel ? [22] : [5, 1, ...Array(26).fill(6), 2]);
      if (options.tall && !commit) assert.deepEqual(reply.events[0].screen, [360, 265]);
      for (const event of reply.events) {
        assert.equal(event.window91, window);
        if (!wheel) assert.equal(event.window92, window);
        const { x, y } = window === 7 ? bounds : menu;
        assert.deepEqual(event.local, [event.screen[0] - x, event.screen[1] - y]);
      }
    });
    if (commit !== pinned) for (const [name, options, expected] of cases) await t.test(name, sub => {
      const reply = run(binary, options);
      const original = options.recorded ? 331122 : 7;
      if (commit && expected !== original) {
        // A crash, missing row or unrelated refusal is not the regression.
        verify(reply, original, options);
        assert.throws(() => verify(reply, expected, options), assert.AssertionError);
        sub.diagnostic(label + ' RED ' + name + ' ' + JSON.stringify(reply.events));
      } else {
        verify(reply, expected, options);
        sub.diagnostic(label + ' GREEN ' + name);
      }
    });
  });
}
