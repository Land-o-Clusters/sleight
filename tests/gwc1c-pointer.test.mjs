import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const frame = (x, y, width, height) => ({ x, y, width, height });
const bounds = frame(0, 0, 1200, 800);
const node = (key, AXRole, box, attrs = {}, children = []) => ({ key, AXRole, pid: 42, frame: box, children, ...attrs });

// Firefox GLV5 trace-94993 calls 13 to 16 supplies the scroll area, web area,
// reference code, slider, language list, time zone combo box and off-window card.
// Safari trace-22092 calls 61 to 77 supplies the single native bar, the web
// area, and drag endpoints 84 and 78 with text 85. Frames, AX hit/focus/axis
// replies, and injected hazards are scenario inputs. The bank has no frames.
function fixture({ hits, mode, targetFrame = frame(20, 900, 60, 24), areaFrame = bounds, targetRole = 'AXGroup',
  bar, drag = false, endFrame = frame(120, 240, 80, 32), extra = [], reveal, direction, targetKey, barAttrs,
  childRole = 'AXStaticText', endAttrs, revealLabel = 'AXScrollToVisible', read,
  barOwner = 'bar', secondBar = false, barInWeb = false, unpairedWeb = false }) {
  const app = bar === undefined && !drag ? 'Firefox' : 'Safari';
  const bundleId = app === 'Firefox' ? 'org.mozilla.firefox' : 'com.apple.Safari';
  const target = node('target', targetRole, targetFrame, { AXTitle: 'Settings card', ...(reveal ? {
    actions: ['AXScrollToVisible'], actionDescriptions: { AXScrollToVisible: revealLabel },
  } : {}) }, drag ? [node('child', childRole, targetFrame, { AXValue: 'PRIVATE', AXTitle: 'Text' })] : []);
  const web = node('web', 'AXWebArea', frame(0, 0, 1200, 1600), {}, [
    target, ...(drag ? [node('end', 'AXGroup', endFrame, { AXTitle: 'Destination', ...endAttrs })] : []), ...extra,
  ]);
  const bars = bar === undefined ? [] : [
    node('bar', 'AXScrollBar', frame(1180, 0, 20, 800), { AXValue: bar, AXOrientation: 'AXVerticalOrientation', settable: true, ...barAttrs }),
  ];
  if (secondBar) bars.push(node('second-bar', 'AXScrollBar', frame(1180, 0, 20, 800),
    { AXValue: 0, AXOrientation: 'AXVerticalOrientation', settable: true }));
  if (barInWeb) web.children.push(...bars);
  // The recorded Safari tree lists the bar under the area. The owner's AX
  // attribute reply is injected here, like the frame and orientation replies.
  const ownership = bar === undefined || barOwner === null ? {} : { AXVerticalScrollBar: { key: barOwner } };
  const area = node('area', unpairedWeb ? 'AXWebArea' : 'AXScrollArea', areaFrame, ownership,
    [web, ...barInWeb ? [] : bars]);
  const barParent = barInWeb ? web : area;
  for (const scrollBar of bars) scrollBar.AXParent = { key: barParent.key, AXRole: barParent.AXRole, pid: barParent.pid };
  return { hits, mode, method: drag ? 'drag' : 'scroll', direction, targetKey, read,
    apps: [{ id: bundleId, name: app, pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', processStart: '1.2', bounds, pid: 42, bundleId, app,
      title: 'Fixture', onScreen: true, layer: 0, hidden: false }],
    trees: { 7: node('root', 'AXWindow', bounds, { AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false }, [area]) },
  };
}

// The parent covers the compile and every registrar case. Alone it takes about 35 s, but V7's full checks on
// 2026-12-13 spent 307.5 s and 304.0 s here behind the shared AppKit launch lock. The file deadline is 900 s.
test('GSC1 pointer rules through the production native registrar', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const temp = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwc1c-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const source = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  const end = source.lastIndexOf('\ndriverMain()');
  assert.ok(end > 0);
  const swift = join(temp, 'fixture.swift'), binary = join(temp, 'fixture');
  await writeFile(swift, source.slice(0, end) + '\n' +
    await readFile(new URL('./fixtures/gwc1-person-clock.swift', import.meta.url), 'utf8') + '\n' +
    await readFile(new URL('./fixtures/gwc1c-pointer.swift', import.meta.url), 'utf8'));
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(temp, 'modules'), swift, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = params => {
    const child = spawnSync(binary, [], { input: JSON.stringify(fixture(params)) + '\n',
      timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1048576 });
    assert.equal(child.status, 0, child.stderr);
    const [read, reply] = child.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.doesNotMatch(child.stderr, /PRIVATE|Settings card|Destination/);
    assert.equal(reply.writes, 0);
    return reply;
  };
  function wheel(params) {
    const reply = run(params);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.posts, ['42:22']);
    return reply;
  }
  for (const params of [{}, { bar: 0.5, targetKey: 'web' }, { read: 'none' }, { direction: 'up' }])
    await t.test('wheel goes to the approved process ' + JSON.stringify(params), () => wheel(params));
  await t.test('a touch delays one wheel until quiet', () => {
    const reply = wheel({ mode: 'person' });
    assert.ok(reply.wait >= 500, JSON.stringify(reply));
  });
  const drag = { drag: true, targetFrame: frame(20, 140, 60, 24) };
  await t.test('one drag posts a balanced pair only to the approved process', () => {
    const reply = run(drag);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.ok(reply.posts.every(post => post.startsWith('42:')));
    assert.deepEqual(reply.posts.filter(post => ['42:1', '42:2'].includes(post)), ['42:1', '42:2']);
  });
  // strip2 F1 (D157 protection 5): pointer input never types into a field, so secure event input refuses no
  // scroll or drag, whether the approved app (42) or another app (99) holds it.
  for (const mode of ['secure-input', 'secure-input-other']) {
    for (const params of [{ mode }, { ...drag, mode }]) await t.test('pointer dispatches beside secure input ' + JSON.stringify(params), () => {
      const reply = run(params);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.ok(reply.posts.length > 0 && reply.posts.every(post => post.startsWith('42:')), JSON.stringify(reply.posts));
    });
  }
  for (const [params, code] of [
    [{ mode: 'stop' }, 'USER_STOPPED'], [{ mode: 'relaunch' }, 'IDENTITY_CHANGED'],
    [{ mode: 'locked' }, 'SCREEN_LOCKED'],
    [{ targetRole: 'AXSecureTextField' }, 'SECURE_FIELD'],
    [{ ...drag, endAttrs: { AXSubrole: 'AXSecureTextField' } }, 'SECURE_FIELD'],
  ]) await t.test('no dispatch for ' + JSON.stringify(params), () => {
    const reply = run(params);
    assert.equal(reply.error?.code, code, JSON.stringify(reply));
    assert.deepEqual(reply.posts, []);
    if (params.mode === 'stop') assert.ok(Number.isFinite(reply.stoppedMs) && reply.stoppedMs < 500);
  });
});

test('a coordinate scroll outside the window never suggests another screenshot point', () => {
  const fault = { code: 'INVALID_PARAMS', reason: 'POINT_OUTSIDE_WINDOW', delivery: 'not-sent' };
  assert.doesNotMatch(formatMacDriverError(fault, { action: true, method: 'scroll' }), /point from a window screenshot/i);
  assert.match(formatMacDriverError(fault, { action: true, method: 'click' }), /point from a window screenshot/i);
});
