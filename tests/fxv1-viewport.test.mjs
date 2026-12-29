import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { spawnDriver } from './fixtures/spawn-driver.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const box = (x, y, width, height) => ({ x, y, width, height });
// strippair shop handoff, pointer-scroll-drag calls 73 and 76. The survey
// supplies the other roles and labels. Their frame positions are synthetic.
const viewport = box(4, 118, 1280, 769), bounds = box(4, 33, 1280, 854);
const row = (AXRole, AXTitle, y, extra) => ({ AXRole, AXTitle, pid: 42, documentRow: true,
  frame: box(270.5, y, 115, 42), actions: ['AXScrollToVisible'], children: [], ...extra });
function page(children, safari) {
  const bundleId = safari ? 'com.apple.Safari' : 'org.mozilla.firefox', app = safari ? 'Safari' : 'Firefox';
  const web = { AXRole: 'AXWebArea', frame: viewport, pid: 42, children: [
    { AXRole: 'AXGroup', pid: 42, frame: viewport, children },
  ] };
  return { apps: [{ id: bundleId, name: app, pid: 42, processStart: '1.2' }],
    windows: [{ ...binding, bounds, pid: 42, bundleId, app, title: 'Fixture', onScreen: true, layer: 0, hidden: false }],
    trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Fixture', frame: bounds, AXFullScreen: false, AXMinimized: false,
      pid: 42, children: [{ AXRole: 'AXScrollArea', frame: viewport, pid: 42, children: [web] }] } } };
}

test('FXV1 background web controls through native registration', { skip: process.platform !== 'darwin' }, async t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-fxv1-')));
  const swift = join(root, 'fixture.swift'), binary = join(root, 'fixture');
  const source = macDriverSource();
  const anchor = 'if let frame = fake?["frame"] as? DriverObject {';
  assert.equal(source.split(anchor).length, 2);
  writeFileSync(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')).replace(anchor,
    'if var frame = fake?["frame"] as? DriverObject {\n' +
    '    if fake?["documentRow"] as? Bool == true { frame["y"] = (frame["y"] as! Double) - contentOffset() }') +
    '\n' + readFileSync(new URL('./fixtures/fxv1-viewport.swift', import.meta.url), 'utf8'));
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), swift, '-o', binary], { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(compiled.status, 0, compiled.stderr);
  async function run(children, actions, safari = false, expectedError) {
    const requests = [['getAXState'], ...actions].map(([method, ...args], index) => ({
      protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64), id: index + 1, method,
      params: index ? { ...binding, args, readId: 1, read: 'none' } : binding,
    }));
    const result = await spawnDriver(binary, [], requests, { budget: 30000, timeout: 30000, setup: page(children, safari) });
    assert.equal(result.status, 0, result.stderr);
    const replies = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies.length, requests.length);
    for (const reply of replies) {
      if (expectedError && reply === replies.at(-1)) assert.equal(reply.error?.code, expectedError);
      else assert.equal(reply.ok, true, JSON.stringify(reply.error));
    }
    return replies.slice(1);
  }
  const cart = row('AXButton', 'Add to cart', 1248);
  for (const safari of [false, true]) {
    await t.test((safari ? 'Safari' : 'Firefox') + ' reveals once before a label click and targets the new midpoint', async () => {
      const [click] = await run([cart], [['click', { label: 'Add to cart' }]], safari);
      assert.deepEqual(click.events, ['AXScrollToVisible', '1', '2']);
      assert.deepEqual(click.points, [[328, 502.5], [328, 502.5]]);
    });
  }
  await t.test('fillBatch choices keep their numbers while earlier reveals change their positions', async () => {
    const choices = [row('AXImage', '2 stars', 920), row('AXRadioButton', 'No', 1060), row('AXCheckBox', '9', 990)];
    const replies = await run(choices, [['click', 4], ['click', 5], ['click', 6]]);
    assert.deepEqual(replies.map(r => r.events), [['AXScrollToVisible', '1', '2'], ['1', '2'], ['1', '2']]);
    assert.deepEqual(replies.map(r => r.points[0]), [[328, 502.5], [328, 642.5], [328, 572.5]]);
  });
  await t.test('a button behind browser chrome is revealed before the sibling AXPress', async () => {
    const send = row('AXButton', 'Send feedback', 60, { actions: ['AXScrollToVisible', 'AXPress'] });
    const [click] = await run([send, cart], [['click', 4]]);
    assert.deepEqual(click.events, ['AXScrollToVisible', 'AXPress']);
  });
  for (const target of [1, 2, 4]) {
    await t.test('Firefox scroll from row ' + target + ' moves page content without posting a wheel', async () => {
      const [scroll] = await run([cart], [['scroll', target, 'down', 10]]);
      assert.deepEqual(scroll.events, ['AXScrollToVisible']);
      assert.equal(scroll.offset, 766.5);
    });
  }
  await t.test('Firefox scroll gives the character a point in the page viewport (chr1)', async () => {
    const nonce = 'a'.repeat(64);
    const requests = [['getAXState'], ['scroll', 4, 'down', 10]].map(([method, ...args], index) => ({
      protocol: 'sleight.driver/1', platform: 'darwin', nonce, id: index + 1, method,
      params: index ? { ...binding, args, readId: 1, read: 'none' } : binding,
    }));
    const result = await spawnDriver(binary, [], requests, { budget: 30000, timeout: 30000, setup: page([cart]),
      events: true, env: { ...process.env, SLEIGHT_DRIVER_EVENTS: '1', SLEIGHT_DRIVER_NONCE: nonce } });
    assert.equal(result.status, 0, result.stderr);
    const act = result.output[3].trim().split('\n').map(line => JSON.parse(line)).find(row => row.phase === 'act');
    assert.equal(act?.kind, 'scroll');
    assert.deepEqual(act.rect, [4, 118, 1280, 769]);
    assert.deepEqual(act.point, [644, 502.5]);
  });
  // A page taller than its window has its middle outside it. Wheels sent there moved nothing in Safari and TextEdit (2026-12-24).
  await t.test('a scroll by element puts the wheel on a part that shows', async t => {
    const at = (AXRole, AXTitle, frame, children = []) => ({ AXRole, AXTitle, pid: 42, frame, children });
    const web = (...children) => at('AXScrollArea', 'Area', viewport, [at('AXWebArea', 'Page', box(4, -1500, 1280, 6000), children)]);
    const list = at('AXList', 'Languages', box(494, 402, 300, 200), [at('AXButton', 'Japanese', box(500, 700, 100, 20))]);
    const text = at('AXScrollArea', 'Area', box(10, 100, 600, 400), [at('AXTextArea', 'Notes', box(10, -3000, 600, 6000))]);
    for (const [name, child, target, direction, expected] of [
      ['a long page', web(), 'Page', 'down', [644, 502.5]],
      ['a long text', text, 'Notes', 'up', [310, 300]],
      ['a wide row, sideways', web(at('AXButton', 'Wide', box(-2000, 200, 6000, 100))), 'Wide', 'right', [644, 250]],
      ['a page with a list in its middle', web(list), 'Page', 'down', [324, 502.5]],
      ['the scroll area around that page', web(list), 'Area', 'down', [324, 502.5]],
      ['a row scrolled out of the page', web(at('AXButton', 'Far', box(270, 3000, 115, 42))), 'Far', 'down', [644, 502.5]],
      ['an option scrolled out of its list', web(list), 'Japanese', 'down', [644, 502]],
      ['a row that shows', web(at('AXButton', 'Near', box(270, 400, 100, 40))), 'Near', 'down', [320, 420]],
      // The seven spots near the middle all lie in this list. The page shows 100 points above and below it.
      ['a page with a list across it', at('AXScrollArea', 'Area', box(100, 100, 1000, 600), [at('AXWebArea', 'Page', box(100, -900, 1000, 6000),
        [at('AXList', 'Wide', box(100, 200, 1000, 400))])]), 'Page', 'down', [600, 150]],
      ['two lists that leave a gap between them', web(at('AXList', 'Left', box(4, 118, 700, 769)), at('AXList', 'Right', box(724, 118, 560, 769))), 'Page', 'down', [714, 502.5]],
      ['a list that leaves no room', web(at('AXList', 'Whole', box(4, 118, 1280, 768))), 'Page', 'down', [644, 502.5]],
      ...['AXSlider', 'AXIncrementor', 'AXStepper', 'AXDateField', 'AXPopUpButton', 'AXComboBox', 'AXSecureTextField'].map(role =>
        ['a page with ' + role + ' in its middle', web(at(role, 'Control', box(494, 402, 300, 200))), 'Page', 'down', [324, 502.5]]),
      ['a page with a focused field in its middle', web({ ...at('AXTextField', 'Control', box(494, 402, 300, 200)), AXFocused: true }), 'Page', 'down', [324, 502.5]],
      ['a page with an unfocused field in its middle', web(at('AXTextField', 'Control', box(494, 402, 300, 200))), 'Page', 'down', [644, 502.5]],
      ['a control that fills the page', web(at('AXSlider', 'Control', box(4, 118, 1280, 769))), 'Page', 'down', [644, 502.5]],
      ['a control and a list that fill the page: over the list', web(at('AXSlider', 'Control', box(4, 118, 1280, 400)), at('AXList', 'Below', box(4, 518, 1280, 369))), 'Page', 'down', [644, 694.75]],
      ['a slider that is the target', web(at('AXSlider', 'Volume', box(494, 402, 300, 200))), 'Volume', 'down', [644, 502]],
    ]) await t.test(name, async () => {
      const setup = page([], true), nonce = 'a'.repeat(64);
      setup.trees[7].children = [child];
      const ask = (id, method, params) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, id, method, params });
      const send = requests => spawnDriver(binary, [], requests, { budget: 30000, timeout: 30000, setup, events: true,
        env: { ...process.env, SLEIGHT_DRIVER_EVENTS: '1', SLEIGHT_DRIVER_NONCE: nonce } });
      const lines = text => text.trim().split('\n').map(line => JSON.parse(line));
      const read = ask(1, 'getAXState', binding), tree = lines((await send([read])).stdout)[0].result.text;
      const row = Number(new RegExp('^\\s*(\\d+) .*\\b' + target, 'm').exec(tree)?.[1]);
      assert.ok(Number.isSafeInteger(row), name + '\n' + tree);
      const result = await send([read, ask(2, 'scroll', { ...binding, args: [row, direction, 1], readId: 1, read: 'none' })]);
      const reply = lines(result.stdout)[1];
      assert.deepEqual([reply.ok, reply.events], [true, ['22']], name + ' ' + JSON.stringify(reply.error));
      assert.deepEqual(lines(result.output[3]).find(event => event.phase === 'act')?.point, expected, name);
    });
  });
  await t.test('Safari keeps its wheel and visible clicks do not reveal', async () => {
    const [wheel, click] = await run([row('AXButton', 'Send feedback', 420)], [['scroll', 2, 'down', 1], ['click', 4]], true);
    assert.deepEqual(wheel.events, ['22']);
    assert.deepEqual(click.events, ['1', '2']);
    assert.deepEqual(click.points[0], [328, 441]);
  });
  await t.test('Safari popup preserves its native press after reveal', async () => {
    const [click] = await run([row('AXPopUpButton', 'Region', 1050)], [['click', 4]], true);
    assert.deepEqual(click.events, ['AXScrollToVisible', 'AXPress']);
    assert.equal(click.result.safariPopupPressed, true);
  });
  await t.test('a delayed position update causes no second reveal or early button down', async () => {
    const [click] = await run([{ ...cart, pendingFrames: [0, 0, 430] }], [['click', 4]]);
    assert.deepEqual(click.events, ['AXScrollToVisible', '1', '2']);
    assert.deepEqual(click.points[0], [328, 502.5]);
  });
  await t.test('scroll distance and direction are relative to the moved content on the same read', async () => {
    const rows = [row('AXStaticText', 'Top', 180), cart, row('AXStaticText', 'End', 2110)];
    const replies = await run(rows, [['scroll', 2, 'down', { pixels: 400 }], ['scroll', 2, 'down', 1], ['scroll', 2, 'up', 5]]);
    assert.deepEqual(replies.map(r => r.events), Array(3).fill(['AXScrollToVisible']));
    assert.deepEqual(replies.map(r => r.offset), [766.5, 1628.5, -301.5]);
  });
  await t.test('failed AX reveal is never followed by a click', async () => {
    const [click] = await run([{ ...cart, failEffect: true }], [['click', 4]], false, 'ACTION_UNCONFIRMED');
    assert.deepEqual(click.events, ['AXScrollToVisible']);
  });
  await t.test('clipboard and secure-field refusals precede reveal', async () => {
    for (const [target, code] of [[row('AXButton', 'Copy', 920), 'ACTION_UNSUPPORTED'],
      [row('AXSecureTextField', 'Password', 920, { forbidReads: ['AXValue'] }), 'SECURE_FIELD']]) {
      const [click] = await run([target], [['click', 4]], false, code);
      assert.deepEqual(click.events, []);
    }
  });
});
