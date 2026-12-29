import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture, calculatorTree } from './fixtures/mac-driver-recorded-tree.mjs';

test('GPAUSE1 activation carrier and ignored person counters through the real native client', {
  skip: process.platform !== 'darwin', timeout: 600000,
}, async t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-person-sequence-')));
  let source = macDriverSource();
  source = source.slice(0, source.indexOf('// Source: DriverMain.swift\n'));
  // Replace only the OS counter boundary. The system inputSequence closure and
  // all binding/tree/menu rules execute as shipped. No tap is installed.
  source = source.replaceAll('CGEventSource.counterForEventType(', 'sequenceCounter(');
  // GPX2: the sweep's ages, clock and scope lookups are the OS boundary too.
  source = source.replaceAll('CGEventSource.secondsSinceLastEventType(', 'sequenceAge(');
  source = source.replace('static let shared = DriverOwnPosts()', 'static let shared = DriverOwnPosts(now: { sequenceClock })');
  source = source.replace(/static func deviceIdleSeconds\(\) -> Double\? \{[^]*?\n    \}/,
    'static func deviceIdleSeconds() -> Double? { sequenceDevice }');
  assert.doesNotMatch(source, /IOServiceMatching\("IOHIDSystem"\)/);
  for (const [from, to] of [
    ['DriverHIDSweep.shared.sweep(DriverHIDOnsets.counters(), at: ProcessInfo.processInfo.systemUptime,',
      'DriverHIDSweep.shared.sweep(DriverHIDOnsets.counters(), at: sequenceClock,'],
    ['scope: { ((try? frontmostPID()), pointerOwner()) })', 'scope: { (sequenceFront, sequencePointer) })'],
  ]) { assert.equal(source.split(from).length, 2, from); source = source.replace(from, to); }
  assert.ok(source.includes('witness: DriverInputWitness.listening()'));
  source = source.replace('witness: DriverInputWitness.listening()', 'witness: nil');
  const harness = readFileSync(new URL('fixtures/mac-driver-person-sequence.swift', import.meta.url), 'utf8');
  const swift = join(root, 'main.swift'), binary = join(root, 'rules');
  writeFileSync(swift, source + harness);
  const build = spawnSync('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
  { encoding: 'utf8', timeout: 360000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 });
  assert.equal(build.status, 0, build.stderr);
  t.diagnostic(`binaryBytes=${statSync(binary).size}`);
  // The clocks fixture advances shared touch timestamps on its own clock.
  // Use a fresh runtime for events on the real uptime axis.
  await t.test('open_file observes target touches and Escape in the gap between input tickets', () => {
    const open = spawnSync(binary, ['--open-read'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(open.status, 0, open.stderr);
    assert.deepEqual(JSON.parse(open.stdout), { otherApp: 'read', duringRead: 'PERSON_TOOK_OVER',
      beforeNextRead: 'PERSON_TOOK_OVER', gapEscape: 'USER_STOPPED', reads: 3, idleLatched: false,
      firstRead: 'read with touch', afterTouch: 'PERSON_TOOK_OVER', firstEscape: 'USER_STOPPED' });
  });
  const clocks = spawnSync(binary, ['--clocks'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(clocks.status, 0, clocks.stderr);
  for (const [name, ok] of Object.entries(JSON.parse(clocks.stdout)))
    await t.test(name, () => assert.equal(ok, true));
  const selftest = spawnSync(binary, ['--selftest'],
    { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(selftest.status, 0, selftest.stderr);
  const carriers = JSON.parse(selftest.stdout);
  assert.deepEqual(carriers, [{ active: true, cgType: 13, nsType: 13, subtype: 1 },
    { active: false, cgType: 13, nsType: 13, subtype: 2 }]);
  t.diagnostic(JSON.stringify(carriers));

  // Roles, titles, identifiers and child structure come from calculator-tree.txt.
  // recordedFixture supplies inert pid/window identity and synthetic geometry.
  // AXPress is the injected semantic sink contract, not a recorded AX capability.
  // No AXWindowNumber is added (the E5 live windows do not advertise one).
  const fixture = recordedFixture(calculatorTree);
  fixture.windows[0].bundleId = 'test.recorded';
  const visit = node => {
    if (node.AXRole === 'AXButton') node.actions = ['AXPress'];
    for (const child of node.children ?? []) visit(child);
  };
  visit(fixture.trees['7']);
  const path = join(root, 'fixture.json'); writeFileSync(path, JSON.stringify(fixture));
  const client = createMacDriverClient({ platform: 'darwin',
    requiredMethods: ['ping', 'getAXState', 'personState', 'click', 'fixtureEvent', 'fixturePaths', 'fixtureStats', 'fixtureWitness'],
    prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => spawn(binary, [path], {
      env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'],
    }) }) });
  t.after(() => client.close());
  const binding = { windowId: '7', processStart: '1.2' };
  const event = args => client.request('fixtureEvent', { args: [args] });
  const capture = async () => {
    const read = await client.request('getAXState', { ...binding, bindWitness: true });
    assert.equal(read.bindCapture, true, 'the real tree walk must retain capture C');
    const target = /^(\d+) button.*ID: Seven$/m.exec(read.text)?.[1] ?? /^\s*(\d+) button.*ID: Seven$/m.exec(read.text)?.[1];
    assert.ok(target, read.text);
    await client.request('fixturePaths', { ...binding, readId: read.readId, args: ['seed'] });
    await client.request('personState', binding);
    const person = await client.request('personState', binding);
    return { readId: read.readId, args: [Number(target)], personToken: person.token };
  };
  for (const own of ['activate', 'restore', 'both']) await t.test(`own ${own} preserves capture, press, menu and tree`, async () => {
    const captured = await capture();
    await event({ own });
    const paths = await client.request('fixturePaths', { ...binding, readId: captured.readId, args: ['check'] });
    assert.deepEqual(paths, { menu: true, tree: true });
    const pressed = await client.request('click', { ...binding, ...captured, read: 'none' }, { beforeInput: async () => {} });
    assert.equal(pressed.semanticPress, true);
  });
  for (const own of ['activate', 'restore', 'both']) await t.test(`own ${own} admits the gated press`, async () => {
    const captured = await capture();
    const before = await client.request('fixtureStats', {});
    await event({ own });
    const pressed = await client.request('click', { ...binding, ...captured, read: 'none' }, { beforeInput: async () => {} });
    assert.equal(pressed.semanticPress, true);
    assert.equal((await client.request('fixtureStats', {})).presses, before.presses + 1);
    const after = await client.request('fixturePaths', { ...binding, readId: captured.readId, args: ['check'] });
    assert.equal(after.menu, false, 'a successful press retires the window inspection');
  });
  // GPX2 reverses GPAUSE1 P1 for the 11 onset counters (owner, 2026-11-21). An
  // onset outside the target's scope, and every other type anywhere, leaves
  // every retained path. An onset in scope, or with unknown scope, retires them.
  const onsets = [['keyDown', 10], ['flags', 12], ['click', 1], ['right click', 3], ['other click', 25], ['drag', 6],
    ['right drag', 7], ['other drag', 27], ['scroll', 22], ['tablet', 23], ['tablet proximity', 24],
    // gpx2c: trackpad gestures (rotate, gesture begin and end, gesture, magnify, swipe).
    ['rotate', 18], ['gesture begin', 19], ['gesture end', 20], ['gesture', 29], ['magnify', 30], ['swipe', 31]];
  for (const [name, type] of onsets) {
    for (const own of [undefined, 'both']) await t.test(`${name} in another app${own ? ' in the same tick as activation and restore' : ''} preserves every path`, async () => {
      const captured = await capture();
      const before = await client.request('fixtureStats', {});
      await event({ type, own, scope: 'other' });
      const paths = await client.request('fixturePaths', { ...binding, readId: captured.readId, args: ['check'] });
      assert.deepEqual(paths, { menu: true, tree: true });
      const pressed = await client.request('click', { ...binding, ...captured, read: 'none' }, { beforeInput: async () => {} });
      assert.equal(pressed.semanticPress, true);
      assert.equal((await client.request('fixtureStats', {})).presses, before.presses + 1);
    });
    for (const scope of ['target', 'unknown']) await t.test(`${name} with ${scope} scope retires the retained paths`, async () => {
      const captured = await capture();
      await event({ type, scope });
      const paths = await client.request('fixturePaths', { ...binding, readId: captured.readId, args: ['check'] });
      assert.deepEqual(paths, { menu: false, tree: false });
    });
  }
  const neverRead = Array.from({ length: 63 }, (_, i) => i + 1).filter(type => type !== 13 && !onsets.some(([, onset]) => onset === type));
  for (const [name, type] of [['mouse move', 5], ['keyUp', 11], ['mouseUp', 2], ['gesture alias 32', 32], ['system key', 14], ['future type', 63]]) {
    for (const own of [undefined, 'both']) await t.test(`${name} over the target${own ? ' in the same tick as activation and restore' : ''} preserves every path`, async () => {
      const captured = await capture();
      const before = await client.request('fixtureStats', {});
      await event({ type, own, scope: 'target' });
      const paths = await client.request('fixturePaths', { ...binding, readId: captured.readId, args: ['check'] });
      assert.deepEqual(paths, { menu: true, tree: true });
      const pressed = await client.request('click', { ...binding, ...captured, read: 'none' }, { beforeInput: async () => {} });
      assert.equal(pressed.semanticPress, true);
      assert.equal((await client.request('fixtureStats', {})).presses, before.presses + 1);
    });
  }
  await t.test(`all ${neverRead.length} never-read counter types preserve every retained path in the target's scope`, async () => {
    assert.equal(neverRead.length, 45);
    for (const type of neverRead) {
      const captured = await capture(), before = await client.request('fixtureStats', {});
      await event({ type, own: 'both', scope: 'target' });
      const paths = await client.request('fixturePaths', { ...binding, readId: captured.readId, args: ['check'] });
      assert.deepEqual(paths, { menu: true, tree: true }, `type ${type}`);
      const pressed = await client.request('click', { ...binding, ...captured, read: 'none' }, { beforeInput: async () => {} });
      assert.equal(pressed.semanticPress, true);
      assert.equal((await client.request('fixtureStats', {})).presses, before.presses + 1);
    }
  });
  for (const type of [1, 10, 22, 35, 36]) await t.test(`unowned session type ${type} still cancels through the all-events witness`, async () => {
    assert.deepEqual(await client.request('fixtureWitness', { args: [{ type }] }), { stopped: true, unknown: false });
  });
  // GPX2 (replaces the input-source-unknown row): a lagging tap goes down and is
  // advisory. Its event adds no evidence and nothing reads as unknown; a real key
  // would also move onset counter 10, which the rows above cover.
  await t.test('a lagging tap is advisory: no unknown input source and no tap evidence', async () => {
    assert.deepEqual(await client.request('fixtureWitness', { args: [{ type: 10, age: 0.300 }] }), { stopped: false, unknown: false });
  });
});

const native = name => readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/' + name, import.meta.url), 'utf8');
// GPX2 replaces GPAUSE1's deletion test (P1 reversed by the owner, 2026-11-21).
test('GPX2 reads only the 17 onset counters and never HID idle, motion, ups or the own-post signature', () => {
  const person = native('DriverPerson.swift');
  assert.match(person, /static let keyTypes: \[UInt32\] = \[10, 12\]/);
  assert.match(person, /static let pointerTypes: \[UInt32\] = \[1, 3, 25, 6, 7, 27, 22, 23, 24, 18, 19, 20, 29, 30, 31\]/);
  assert.equal(person.match(/counterForEventType\(/g).length, 1);
  assert.doesNotMatch(person, /HIDIdleTime|inputEventSequence|inputEventIdle|person-pointer|newInput|earliestInput|coherent/);
  for (const file of ['DriverFocusBelief.swift', 'DriverSession.swift', 'DriverTools.swift'])
    assert.doesNotMatch(native(file), /counterForEventType|secondsSinceLastEventType|inputEventSequence|inputEventIdle/);
});
test('tree, menu and popup epochs come from the scoped person signal', () => {
  assert.match(native('DriverPerson.swift'), /func inputSequence\(\) -> UInt64 \{ providers.inputSequence\(\) \}/);
  assert.match(native('DriverPerson.swift'), /DriverPersonTouches.shared.epoch/);
  assert.match(native('DriverOwnPosts.swift'), /private var value: UInt64 = 0/);
});
