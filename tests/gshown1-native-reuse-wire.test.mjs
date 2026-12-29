// gshown1 reads through the helper process; see gshown1-native-reuse.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { localSpaceFixture } from './fixtures/mac-driver-tools.mjs';
import { useTestFile, number, arrival, window, run, opts, wire } from './fixtures/gshown1-native.mjs';

useTestFile(import.meta.url);

// Review round 1 (Astra 2): every read reports the root generation of its window number and process start, raised by
// each bind that finds a root other than the last one. The parent drops what it held of an earlier root.
for (const [name, rootKeys, generations] of [['the same root read twice', ['a', 'a', 'a'], [0, 0, 0]],
  ['a replacement root at the same number', ['a', 'b', 'b'], [0, 1, 1]], ['the first root back again', ['a', 'b', 'a'], [0, 1, 2]]])
  test(`root generation: ${name}`, opts, async t => {
    const client = wire({ ...localSpaceFixture(), rootKeys });
    t.after(() => client.close());
    const params = { windowId: '7', processStart: 'fixture-start' };
    const seen = [];
    for (let i = 0; i < 3; i++) seen.push((await client.request('getAXState', params)).rootGeneration);
    assert.deepEqual(seen, generations);
  });

// Review round 1 (Astra 5): the census names each app window's role, subrole and modality; a window without a
// subrole makes it unknown.
for (const [name, axAppWindows, expected] of [
  ['one standard window', [{ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXModal: false }], { count: 1, windows: ['AXWindow/AXStandardWindow/modeless'], bound: false }],
  ['a sibling that is modal', [{ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXModal: false }, { AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXModal: true }],
    { count: 2, windows: ['AXWindow/AXDialog/modal', 'AXWindow/AXStandardWindow/modeless'], bound: false }],
  ['a sibling with no AXModal', [{ AXRole: 'AXWindow', AXSubrole: 'AXUnknown' }], { count: 1, windows: ['AXWindow/AXUnknown/unknown'], bound: false }],
  ['a sibling with no subrole', [{ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXModal: false }, { AXRole: 'AXWindow' }], null],
]) test(`census: ${name}`, opts, async t => {
  const client = wire({ ...localSpaceFixture(), axAppWindows });
  t.after(() => client.close());
  const { census } = await client.request('appWindowCensus', { windowId: '7', processStart: 'fixture-start' });
  assert.deepEqual(census, expected);
});

// Round 4 (Astra round 4 finding 6): the generation and the census describe the root a read walked, not the core's
// last bound root, which a second bind during the walk can move.
test('round 4: a walked root other than the last bound one has no generation, and the census vouches only for it', opts, async t => {
  const client = wire({ ...localSpaceFixture(), rootKeys: ['a'], axAppWindows: [{ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXModal: false, key: 'b' }] });
  t.after(() => client.close());
  const params = { windowId: '7', processStart: 'fixture-start' };
  assert.equal((await client.request('getAXState', params)).rootGeneration, 0);
  assert.equal((await client.request('rootGenerationOf', { ...params, args: ['a'] })).generation, 0);
  assert.equal((await client.request('rootGenerationOf', { ...params, args: ['b'] })).generation, -1);
  assert.equal((await client.request('appWindowCensus', { ...params, args: ['b'] })).census.bound, true);
  assert.equal((await client.request('appWindowCensus', { ...params, args: ['a'] })).census.bound, false);
});

// Review round 4 (Astra round 3 finding 4): bound is true only when the app lists one window and it is the bound root.
const standard = key => ({ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXModal: false, key });
for (const [name, axAppWindows, bound] of [['the bound root alone', [standard('a')], true],
  ['another window alone', [standard('b')], false], ['the bound root and a sibling', [standard('a'), standard('b')], false]])
  test(`census bound: ${name}`, opts, async t => {
    const client = wire({ ...localSpaceFixture(), rootKeys: ['a'], axAppWindows });
    t.after(() => client.close());
    const read = await client.request('getAXState', { windowId: '7', processStart: 'fixture-start' });
    assert.equal(read.appWindows.bound, bound, JSON.stringify(read.appWindows));
  });

// Review round 1 (Astra 6): a read counts the attributes it could not read on printed rows.
// Review round 2 (Sonnet 1): an observed read walks strictly, as most live reads do; an absent attribute still isn't a
// fault there.
for (const [name, identifier, expected, observe = false] of [['every attribute read', 'ExtensionsButton', 0], ['an AXIdentifier read fault', { axError: -25200 }, 1],
  ['an unsupported AXIdentifier (not a fault)', { axError: -25205 }, 0], ['an AXIdentifier with no value (not a fault)', { axError: -25212 }, 0],
  ['strict walk: an unsupported AXIdentifier (not a fault)', { axError: -25205 }, 0, true],
  ['strict walk: an AXIdentifier with no value (not a fault)', { axError: -25212 }, 0, true],
  ['strict walk: every attribute read', 'ExtensionsButton', 0, true]])
  test(`attribute faults: ${name}`, opts, async t => {
    const fixture = { ...localSpaceFixture(), ...observe ? { observe: true } : {} };
    fixture.trees['7'].children = [{ AXRole: 'AXToolbar', pid: 42, frame: fixture.trees['7'].frame, children: [
      { AXRole: 'AXButton', AXDescription: 'Extensions', AXIdentifier: identifier, AXEnabled: true, pid: 42, frame: { x: 10, y: 10, width: 20, height: 20 } }] }];
    const client = wire(fixture);
    t.after(() => client.close());
    // An observed read that may be reused fingerprints its walk, which makes it strict (DriverTree readTree).
    const read = await client.request('getAXState', { windowId: '7', processStart: 'fixture-start', ...observe ? { reuseIfUnchanged: 0 } : {} });
    assert.match(read.text, /button/);
    assert.equal(read.attributeFaults, expected, read.text);
    // Review round 3: every read names its helper process and whether its walk was strict.
    assert.equal(read.walkStrict, observe);
    assert.equal(typeof read.helperIncarnation, 'string');
    const again = await client.request('getAXState', { windowId: '7', processStart: 'fixture-start' });
    assert.equal(again.helperIncarnation, read.helperIncarnation);
  });

// Review round 4 (Astra round 4 finding 5): a web area the digest didn't see (the provider exposed it afterwards) still
// makes the rendered walk not strict; without one the same observed read is strict.
for (const [name, web, strict] of [['no web area', false, true], ['a web area that appeared after the digest', true, false]])
  test(`strict walk with ${name}`, opts, async t => {
    const fixture = { ...localSpaceFixture(), observe: true };
    fixture.trees['7'].children = [{ AXRole: 'AXToolbar', pid: 42, frame: fixture.trees['7'].frame, children: [
      { AXRole: 'AXButton', AXDescription: 'Back', AXIdentifier: 'BackButton', AXEnabled: true, pid: 42, frame: { x: 10, y: 10, width: 20, height: 20 } }] },
      ...web ? [{ AXRole: 'AXWebArea', AXDescription: 'Shop', digestHidden: true, pid: 42, frame: { x: 0, y: 40, width: 100, height: 100 } }] : []];
    const client = wire(fixture);
    t.after(() => client.close());
    const read = await client.request('getAXState', { windowId: '7', processStart: 'fixture-start', reuseIfUnchanged: 0 });
    assert.equal(/web area/.test(read.text), web, read.text);
    assert.equal(read.walkStrict, strict);
  });

// Review round 3 (Astra round 2 finding 3): a window whose title or document can't be read refuses the selection.
for (const [name, extra] of [['title', { AXTitle: { axError: -25200 } }], ['document', { AXDocument: { axError: -25200 } }]])
  test(`unreadable ${name}: nothing is selected or raised`, opts, () => {
    const other = window('x', 'Held-out new-tab 9b8ae8ec', { AXWindowNumber: number + 1, AXPosition: [40, 73], ...extra });
    const { result, raised } = run({ windows: [window('w', arrival), other] });
    assert.equal(result.ok, false);
    assert.match(result.error, /could not be read; nothing was selected/);
    assert.deepEqual(raised, []);
  });
