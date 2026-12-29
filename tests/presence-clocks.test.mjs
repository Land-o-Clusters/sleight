import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { isPresent } from '../plugins/sleight/lib/remote-approvals.mjs';
import { parityRuntime, settle } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const lib = name => read('plugins/sleight/lib/' + name);
// hid and session are the any-event Quartz ages, typed the HID age of the one event type asked about (keys 10, clicks).
function clock(name, { hid = 194195, session = 5, device = 4.9, typed = hid, seen = session, locked = false } = {}) {
  const $ = Object.assign(value => value, {
    NSFileManager: {}, CGSessionCopyCurrentDictionary: () => ({ kCGSSessionOnConsoleKey: true,
      kCGSessionLoginDoneKey: true, CGSSessionScreenIsLocked: locked }),
    CGEventSourceSecondsSinceLastEventType: (state, type) => state === 1
      ? type === 0xFFFFFFFF ? hid : typed
      : type === 0xFFFFFFFF ? session : seen,
    IOServiceMatching: key => key, IOServiceGetMatchingService: (_, key) => key === 'IOHIDSystem' ? 9 : 0,
    IORegistryEntryCreateCFProperty: (service, key) => service === 9 && key === 'HIDIdleTime' ? device * 1e9 : null,
    IOObjectRelease() {},
  });
  const ctx = { $, ObjC: { import() {}, unwrap: x => x, deepUnwrap: x => x, castRefToObject: x => x },
    delay() {}, Application: () => ({}), Date };
  runInNewContext(lib(name + '.js'), ctx);
  return ctx;
}
const presence = state => JSON.parse(clock('remote-approvals', state).run(['{"operation":"presence"}']));
const reached = new Error('reached the item');
const item = { position() { throw reached; } };
// Every quiet wait passes and every one-type check sees nothing.
function quietEverywhere(state, age) {
  const hover = clock('hover', state).nativeHover();
  assert.equal(hover.idleSeconds(), age);
  assert.equal(hover.typedSince(Date.now() - 5000), false);
  const drag = clock('drag', state);
  drag.waitForIdle();
  assert.equal(runInNewContext('typedSince(Date.now() - 5000)', drag), false);
  clock('stuck-escape', state).waitForQuiet(2, 0);
  assert.equal(clock('front-restore', state).clickAge(), age);
  assert.throws(() => clock('menubar', state).realClick(item), e => e === reached);
}
// Every quiet wait keeps waiting and every one-type check sees input.
function busyEverywhere(state) {
  const hover = clock('hover', state).nativeHover();
  assert.ok(hover.idleSeconds() < 2);
  assert.equal(hover.typedSince(Date.now() - 5000), true);
  const drag = clock('drag', state);
  assert.throws(() => drag.waitForIdle(), /input|typing|mouse/);
  assert.equal(runInNewContext('typedSince(Date.now() - 5000)', drag), true);
  assert.throws(() => clock('stuck-escape', state).waitForQuiet(2, 0), /input/i);
  assert.ok(clock('front-restore', state).clickAge() < 2);
  assert.throws(() => clock('menubar', state).realClick(item), /typing/);
}
test('any input uses a single session snapshot even if an event arrives during the read', () => {
  const c = clock('remote-approvals', { device: 1 });
  let reads = 0;
  c.$.CGEventSourceSecondsSinceLastEventType = state => state === 1 ? 600 : ++reads === 1 ? 30 : 0;
  assert.equal(c.deviceIdleSeconds(), 30);
  assert.equal(reads, 1);
});
for (const [reason, seen, expected] of [['older', 60, 60], ['unreadable', NaN, 0], ['negative', -1, 0]]) {
  test('stuck HID with ' + reason + ' event-specific session age', () => {
    const state = { device: 1, session: 1, seen };
    assert.equal(clock('hover', state).nativeHover().typedSince(Date.now() - 5000), expected === 0);
    assert.equal(runInNewContext('typedSince(Date.now() - 5000)', clock('drag', state)), expected === 0);
    assert.equal(clock('front-restore', state).clickAge(), expected);
  });
}
test('stuck counter documentation gives the approval window for overlapping posts', () => {
  const entry = read('docs/known-problems.md').split('HID-state counter is stuck')[1].split('\n- ')[0];
  assert.match(entry, /120 (?:s\b|seconds)/);
  assert.doesNotMatch(entry, /same second/);
});
test('pres1: all standalone JXA device readers match', () => {
  const reader = file => lib(file + '.js').match(/function deviceIdleSeconds\([^)]*\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(reader('remote-approvals'));
  for (const file of ['hover', 'drag', 'menubar', 'stuck-escape', 'front-restore'])
    assert.equal(reader(file), reader('remote-approvals'));
});
test('pres1: frozen Quartz, independent device clock, session posts and lock', () => {
  assert.equal(isPresent(presence()), true);
  assert.equal(isPresent(presence({ device: NaN })), true);
  assert.equal(isPresent(presence({ hid: 120, device: 120, session: 120 })), false);
  assert.equal(isPresent(presence({ locked: true })), false);
  // A pid post visible only to the session is not the person.
  assert.equal(isPresent(presence({ hid: 600, session: 0, device: 600 })), false);
});
test('pres1: a session post alone cannot make the helper wait or report typing or a click', () => {
  quietEverywhere({ hid: 600, session: 0, device: 600 }, 600);
});
test('pres2: a working counter answers after sleight types, so a person who left stays away', () => {
  // sleight's typing restarted HIDIdleTime (4.9 s); both Quartz tables still date from the person.
  const left = { hid: 600, session: 600, device: 4.9 };
  assert.equal(isPresent(presence(left)), false);
  quietEverywhere(left, 600);
});
test('pres2: a working counter answers for the one event type a check asks about', () => {
  // The pointer moved a second ago; the last key and click are ten minutes old.
  const moved = { hid: 1, session: 1, device: 1, typed: 600 };
  assert.equal(clock('hover', moved).nativeHover().typedSince(Date.now() - 5000), false);
  assert.equal(runInNewContext('typedSince(Date.now() - 5000)', clock('drag', moved)), false);
  assert.equal(clock('front-restore', moved).clickAge(), 600);
  busyEverywhere({ hid: 1, session: 1, device: 1 });
  // A HID-state reset with a quiet device is input, as on e557a1d2f.
  assert.equal(isPresent(presence({ hid: 0, session: 0, device: 600 })), true);
  busyEverywhere({ hid: 0, session: 0, device: 600 });
});
test('pres2: with a stuck counter, sleight typing never makes a person who left look present', () => {
  // Live on 2026-12-22: sleight typed at 04:52:29Z. The device clock restarted. The session still dated from the person's
  // last key at 04:30:40Z.
  const left = { hid: 208365, session: 1924.3, device: 4.9 };
  assert.equal(isPresent(presence(left)), false);
  quietEverywhere(left, 1924.3);
});
test('pres2: a stuck counter means HID is over 5 s older than both others, and the older of them answers', () => {
  for (const [state, age] of [
    [{ hid: 10, session: 5, device: 0 }, 10], [{ hid: 10, session: 0, device: 5 }, 10],
    [{ hid: 10.01, session: 5, device: 0 }, 5], [{ hid: 10.01, session: 0, device: 5 }, 5],
    [{ hid: 194195, session: 600, device: 300 }, 600],
  ]) assert.equal(clock('remote-approvals', state).deviceIdleSeconds(), age, JSON.stringify(state));
  busyEverywhere({ hid: 194195, session: 0.4, device: 0.5 });
  assert.equal(isPresent(presence({ hid: 194195, session: 0.4, device: 0.5 })), true);
});
test('pres2: an unreadable clock keeps presence present and quiet waits waiting', () => {
  const away = { hid: 600, session: 600, device: 600 };
  quietEverywhere(away, 600);
  for (const unread of ['hid', 'session', 'device']) {
    const state = { ...away, [unread]: NaN };
    assert.equal(isPresent(presence(state)), true, unread);
    busyEverywhere(state);
  }
  // Only the asked event type unread.
  assert.equal(clock('hover', { ...away, typed: NaN }).nativeHover().typedSince(Date.now() - 5000), true);
  assert.equal(clock('front-restore', { ...away, typed: NaN }).clickAge(), 0);
});
test('pres1: uncertain readings cannot show quiet', () => {
  const state = { device: NaN, session: 600 };
  assert.equal(clock('front-restore', state).clickAge(), 0);
  assert.equal(clock('hover', state).nativeHover().typedSince(Date.now() - 100), true);
  assert.equal(runInNewContext('typedSince(Date.now() - 100)', clock('drag', state)), true);
  const helper = clock('remote-approvals', state);
  assert.equal(isPresent(helper.readPresence({ session: () => null, idle: () => 1 })), true);
});
test('pres1: a session requires explicit console and login flags', () => {
  const helper = clock('remote-approvals');
  for (const key of ['kCGSSessionOnConsoleKey', 'kCGSessionLoginDoneKey']) for (const value of [undefined, 0, false]) {
    const session = { kCGSSessionOnConsoleKey: true, kCGSessionLoginDoneKey: true, [key]: value };
    if (value === undefined) delete session[key];
    assert.equal(isPresent(helper.readPresence({ session: () => session, idle: () => 1 })), false);
  }
});
test('pres1: the frozen-clock card waits for the physical reply', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const mac = Promise.withResolvers();
  const f = await parityRuntime(t, { relayOptions: { remoteApprovals: { presence: async () => presence() } }, ask: () => mac.promise });
  t.after(() => mac.resolve('decline'));
  let done = false;
  const reply = f.call('js', { code: 'var app = await cua.getApp("TextEdit");', timeout_ms: 4000 }).then(r => { done = true; return r; });
  while (!f.cards.length && !done) await new Promise(resolve => setTimeout(resolve, 10));
  await settle();
  assert.equal(f.cards.length, 1);
  assert.equal(done, false);
  mac.resolve('accept');
  assert.equal((await reply).result.isError, false);
});
for (const name of ['hover', 'drag', 'menubar', 'stuck-escape', 'front-restore']) {
  test('pres1: ' + name + ' notices input despite frozen HID totals', () => {
    const c = clock(name, { device: 0, session: 0 });
    if (name === 'hover') {
      assert.equal(c.nativeHover().idleSeconds(), 0);
      assert.equal(c.nativeHover().typedSince(Date.now() - 100), true);
    } else if (name === 'drag') {
      assert.throws(() => c.waitForIdle(), /typing|mouse|input/);
      assert.equal(runInNewContext('typedSince(Date.now() - 100)', c), true);
    } else if (name === 'menubar') assert.throws(() => c.realClick({}), /typing/);
    else if (name === 'stuck-escape') assert.throws(() => c.waitForQuiet(2, 0), /input/i);
    else {
      let now = 50;
      const front = { isNil: () => false, processIdentifier: 42, bundleIdentifier: 'app' };
      Object.assign(c.$, { NSProcessInfo: { processInfo: { get systemUptime() { return ++now; } } },
        NSUUID: { UUID: { UUIDString: 'id' } }, NSWorkspace: { sharedWorkspace: { frontmostApplication: front } },
        NSRunningApplication: { runningApplicationWithProcessIdentifier: () => front } });
      c.matchingApps = () => [];
      const { token } = c.run({ action: 'begin', selector: 'Editor' });
      assert.equal(token, 'id');
      assert.equal(c.run({ action: 'arm', token }).armed, false);
    }
  });
}
for (const [file, required] of [
  ['plugins/sleight/lib/mac-driver/native/DriverPerson.swift', /DriverInputAge/],
  ['plugins/sleight/lib/direct-browser/native/character-stage.swift', /func stageInputAge\(\)[\s\S]*?deviceIdleSeconds/],
  ...['rt31-probe', 'sitting-guard', 'runtime-probe-host', 'offspace-probe', 'fowl/host-monitor', 'fixtures/glide-hover-app']
    .map(name => ['bench/' + name + '.swift', /deviceIdleSeconds\(\)/]),
]) test('pres1: ' + file + ' has an independent source', () => {
  const source = read(file);
  assert.ok(required.test(source), file);
  if (file.startsWith('bench/')) {
    assert.ok(source.match(/deviceIdleSeconds\(\)/g).length >= 2);
    const reader = text => text.match(/private func deviceIdleSeconds\(\)[\s\S]*?\n\}/)?.[0];
    assert.equal(reader(source), reader(lib('direct-browser/native/character-stage.swift')));
  }
});
