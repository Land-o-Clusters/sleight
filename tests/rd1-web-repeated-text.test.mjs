// rd1 (D159 item 2): Glide's reads of MDN's 418 page were 38-39 KB against the engine's 17 KB (int3pair 2026-12-15).
// Page text that only repeats the name of the link, button or heading holding it now gets no row or number, and a bare
// web container left with no printed rows closes like any anonymous group. Offline: the real printer, a recorded page.
import { spawnDriver } from './fixtures/spawn-driver.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const frame = { x: 0, y: 0, width: 100, height: 100 };
const node = (AXRole, extra = {}) => ({ AXRole, frame, pid: 42, children: [], ...extra });
const request = (id, method, params = {}) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64),
  id, method, params: { windowId: '7', processStart: '1.2', ...params } });
const page = children => {
  const root = node('AXWindow', { AXWindowNumber: 7, AXTitle: 'Page', AXMinimized: false, AXFullScreen: false, children: [
    node('AXWebArea', { AXTitle: 'Page', AXURL: 'https://example.test/', children }),
  ] });
  return { apps: [{ id: 'test.fixture', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Page', bounds: frame,
      onScreen: true, layer: 0, hidden: false }], trees: { 7: root }, axWindows: [root] };
};
const rows = text => [...text.matchAll(/^(\t*)(\d+) (.*)$/gm)];
// The trim off: every text row prints, and only empty AXGroups without a subrole close.
const OFF = [['if !repeatsHolder {', 'if true {'], ['actions.isEmpty || bareWebRow, !secure', 'actions.isEmpty, !secure']];

test('rd1 web text repeating its holder takes no row', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-rd1-'))); t.after(() => rm(root, { recursive: true, force: true }));
  const fixtureMain = await readFile(new URL('./fixtures/gls4a-native.swift', import.meta.url), 'utf8');
  const build = async (name, source) => {
    const swift = join(root, name + '.swift'), binary = join(root, name);
    await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + fixtureMain);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
      { timeout: 300000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    return binary;
  };
  const source = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  for (const [anchor] of OFF) assert.ok(source.includes(anchor), 'mutant anchor: ' + anchor);
  const trimmed = await build('trimmed', source);
  const untrimmed = await build('untrimmed', OFF.reduce((text, [from, to]) => text.replace(from, to), source));
  const read = async (binary, fixture) => {
    const result = await spawnDriver(binary, [], [request(1, 'getAXState')], { budget: 30000, setup: fixture, timeout: 20000, maxBuffer: 4194304 });
    assert.equal(result.status, 0, result.stderr);
    const [reply] = result.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply;
  };

  await t.test('recorded MDN 418 page: bytes, rows, and every name and fact kept', async () => {
    const recorded = await readFile(new URL('./fixtures/rd1-mdn-418-firefox.txt', import.meta.url), 'utf8');
    const before = await read(untrimmed, recordedFixture(recorded)), after = await read(trimmed, recordedFixture(recorded));
    const beforeBytes = Buffer.byteLength(before.result.text), afterBytes = Buffer.byteLength(after.result.text);
    t.diagnostic(`bytes ${beforeBytes} -> ${afterBytes}; rows ${rows(before.result.text).length} -> ${rows(after.result.text).length}`);
    assert.ok(afterBytes <= beforeBytes * 0.8, `${beforeBytes} -> ${afterBytes}`);
    // Dense numbers: every printed row, and only those, is in the retained map.
    const printed = rows(after.result.text);
    assert.deepEqual(printed.map(row => Number(row[2])), printed.map((_, i) => i));
    assert.equal(after.paths.length, printed.length);
    // Every row other than text and bare containers survives with its exact body, in order.
    const kept = text => rows(text).map(row => row[3]).filter(body => !/^text /.test(body) && body !== 'container');
    assert.deepEqual(kept(after.result.text), kept(before.result.text));
    // Every dropped text is inside the name of a link, button or heading that still prints.
    const space = text => text.split(/\s+/).filter(Boolean).join(' ');
    const shownTexts = new Set(rows(after.result.text).map(row => row[3]).filter(body => body.startsWith('text ')));
    const gone = rows(before.result.text).map(row => row[3]).filter(body => body.startsWith('text ') && !shownTexts.has(body));
    assert.ok(gone.length >= 150, String(gone.length));
    for (const body of gone) assert.ok(after.result.text.includes(space(body.slice(5))), body);
    // The answer and the page's prose stay as their own rows.
    // The fixture adapter trims a label's leading space.
    assert.match(after.result.text, /\d+ text ?status response code indicates that the server refuses to brew coffee because it is, permanently, a teapot\./);
    assert.match(after.result.text, /\d+ heading 418 I'm a teapot, Value: 1\n/);
    assert.match(after.result.text, /\d+ link 418 I'm a teapot, URL: https:\/\/developer\.mozilla\.org\/en-US\/docs\/Web\/HTTP\/Reference\/Status\/418\n/);
    assert.doesNotMatch(after.result.text, /\d+ link Web, URL: [^\n]+\n\t+\d+ text Web\n/);
    // Browser chrome is not web content: its tab title text stays.
    assert.match(after.result.text, /\d+ tab [^\n]*418 I'm a teapot - HTTP \| MDN, Value: 1\n\t+\d+ text 418 I'm a teapot - HTTP \| MDN\n/);
  });

  await t.test('only a bare text row repeating a named holder goes', async () => {
    const fixture = page([
      node('AXLink', { AXTitle: 'Docs', AXURL: 'https://example.test/docs', children: [node('AXStaticText', { AXValue: 'Docs' })] }),
      node('AXButton', { AXTitle: 'Save draft', children: [node('AXGroup', { children: [node('AXStaticText', { AXValue: 'Save' }), node('AXStaticText', { AXValue: ' draft' })] })] }),
      node('AXLink', { AXTitle: 'Plans', AXURL: 'https://example.test/plans', children: [node('AXStaticText', { AXValue: 'Pricing' })] }),
      node('AXLink', { AXTitle: 'Help', AXURL: 'https://example.test/help', children: [node('AXStaticText', { AXValue: 'Help', AXIdentifier: 'help-text' })] }),
      node('AXHeading', { AXTitle: 'Billing', children: [node('AXStaticText', { AXValue: 'Billing', AXFocused: true })] }),
      node('AXGroup', { AXTitle: 'Card', children: [node('AXStaticText', { AXValue: 'Card' })] }),
      node('AXGroup', { children: [node('AXStaticText', { AXValue: 'Password' }), node('AXTextField', { AXTitle: '' })] }),
      node('AXStaticText', { AXValue: 'Page' }),
    ]);
    fixture.trees[7].children.push(node('AXButton', { AXTitle: 'Open', children: [node('AXStaticText', { AXValue: 'Open' })] }));
    const { result } = await read(trimmed, fixture);
    const text = result.text.split('\n').slice(1).filter(line => !line.startsWith('The focused UI element')).join('\n');
    assert.equal(text, [
      '0 standard window Page',
      '\t1 web area Page, URL: https://example.test/',
      '\t\t2 link Docs, URL: https://example.test/docs',
      '\t\t3 button Save draft',
      '\t\t4 link Plans, URL: https://example.test/plans',
      '\t\t\t5 text Pricing',
      '\t\t6 link Help, URL: https://example.test/help',
      '\t\t\t7 text Value: Help, ID: help-text',
      '\t\t8 heading Billing',
      '\t\t\t9 text (focused) Billing',
      '\t\t10 container Card',
      '\t\t\t11 text Card',
      '\t\t12 container',
      '\t\t\t13 text Password',
      '\t\t\t14 text field',
      '\t\t15 text Page',
      '\t16 button Open',
      '\t\t17 text Open',
    ].join('\n'));
  });
});
