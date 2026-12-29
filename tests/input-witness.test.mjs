import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

test('GPAUSE1 witness reads metadata only and never requests the listen grant', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverInputWitness.swift', import.meta.url), 'utf8');
  assert.match(source, /CGPreflightListenEventAccess/); assert.match(source, /listenOnly/);
  assert.doesNotMatch(source, /CGRequestListenEventAccess|IOHIDRequestAccess|keyboardGetUnicodeString|keyboardEventKeycode|event.location/);
  assert.deepEqual([...source.matchAll(/event.getIntegerValueField\(\.(\w+)\)/g)].map(m => m[1]),
    ['eventSourceUnixProcessID', 'eventSourceUserData']);
});
test('Escape edges use only an existing grant and a keyboard Escape element filter', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverPerson.swift', import.meta.url), 'utf8');
  const listener = source.split('private final class DriverEscapeSource {')[1]?.split('struct DriverPersonProviders {')[0];
  assert.ok(listener);
  assert.match(listener, /CGPreflightListenEventAccess\(\)[\s\S]+IOHIDCheckAccess\(kIOHIDRequestTypeListenEvent\) == kIOHIDAccessTypeGranted[\s\S]+IOHIDManagerOpen\(hid, 0\)/);
  assert.match(listener, /IOHIDManagerSetInputValueMatching\(hid, \["UsagePage": 7, "Usage": 41\] as CFDictionary\)/);
  assert.doesNotMatch(source, /CGRequestListenEventAccess|IOHIDRequestAccess|RegisterInputReport|keyboardGetUnicodeString|keyboardEventKeycode/);
});
test('GIW2 loss and post-boundary regressions through the new witness', { skip: process.platform !== 'darwin', timeout: 360000 }, t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-witness-')));
  let source = macDriverSource();
  source = source.slice(0, source.indexOf('// Source: DriverMain.swift\n'));
  const alter = (from, to) => { assert.ok(source.includes(from), from); source = source.replace(from, to); };
  alter('static let shared = DriverOwnPosts()', 'static let shared = DriverOwnPosts(now: { witnessClock })');
  alter('guard let device, hid > session + 5',
    'guard witnessMutation != "frozen-table", let device, hid > session + 5');
  alter('guard witness?.gateCheckpoint()?.up != true else',
    'guard witnessMutation == "frozen-witness" || witness?.gateCheckpoint()?.up != true else');
  alter('if let age = providers.fallbackAge?(), age < 0.5',
    'if witnessMutation != "frozen-post", let age = providers.fallbackAge?(), age < 0.5');
  alter('if let age = current.fallbackAge, age < quietSeconds',
    'if witnessMutation != "frozen-watch", let age = current.fallbackAge, age < quietSeconds');
  alter('if !providers.preflight() { reason = "listen-unavailable";', 'if !providers.preflight() && witnessMutation != "preflight" { reason = "listen-unavailable";');
  source = source.replaceAll('}) { invalidate("tap-unavailable") }', '}) && witnessMutation != "partial-tap" { invalidate("tap-unavailable") }');
  alter('if providers.secure() {', 'if providers.secure() && witnessMutation != "secure" {');
  alter('if !drained { failedGeneration =', 'if !drained && witnessMutation != "drain-timeout" { failedGeneration =');
  alter('if now - began > 0.050 {', 'if now - began > 0.050 && witnessMutation != "drain-slow" {');
  alter('if now - began > 0.050 &&', 'if (now - began > 0.050 || witnessMutation == "proof-boundary" && now - began == 0.050) &&');
  alter('row.cause = .sequenceGap', 'row.cause = witnessMutation == "proof-causes" ? .realEvent : .sequenceGap');
  alter('return signaled && value', 'return (signaled || witnessMutation == "proof-phases") && value');
  alter('if !timestamp.isFinite || timestamp < 0 || now < lastTime || lag < 0 {',
    'if witnessMutation != "clock-invalid" && (!timestamp.isFinite || timestamp < 0 || now < lastTime || lag < 0) {');
  alter('if lag > 0.250 {', 'if lag > 0.250 && witnessMutation != "event-lag" {');
  alter('if type == CGEventType.tapDisabledByTimeout.rawValue || type == CGEventType.tapDisabledByUserInput.rawValue {',
    'if type == CGEventType.tapDisabledByTimeout.rawValue && witnessMutation != "tap-timeout" || type == CGEventType.tapDisabledByUserInput.rawValue && witnessMutation != "tap-user" {');
  alter('if !providers.enabled() {', 'if !providers.enabled() && witnessMutation != "tap-disabled" {');
  alter('if !providers.preflight() { invalidate(', 'if !providers.preflight() && witnessMutation != "grant-lost" { invalidate(');
  // GPX2 post check: counters only. "no-grant-stale-post" revives a tap-required rule.
  alter('        if !closed {\n            switch DriverPostCounters.of(',
    '        if witnessMutation == "no-grant-stale-post" && providers.witness?.proof().up != true { advanced = true }\n        if witnessMutation != "stale-post" && !closed {\n            switch DriverPostCounters.of(');
  alter('heldNow = current.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight, keyInTarget:',
    'heldNow = witnessMutation != "held-sample-age" && current.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight, keyInTarget:');
  alter('evidence.reset = true', 'evidence.reset = !witnessMutation.hasPrefix("post-clock")');
  alter('if inputRelease?.unitActive != true { try personUnitCheck?() }',
    'if inputRelease?.unitActive != true && witnessMutation != "boundary-hook" { try personUnitCheck?() }');
  alter('if !unit || !unitPosted { try witnessPostCheck?() }',
    'if !unit || !unitPosted && witnessMutation != "first-down-age" { try witnessPostCheck?() }');
  alter('static func personType(_ type: UInt32) -> Bool {',
    'static func personType(_ type: UInt32) -> Bool { if witnessMutation == "narrow-mask" && type == 22 { return false }; return');
  alter('$0 != 57 && down(CGKeyCode($0))', '(witnessMutation == "caps-lock" || $0 != 57) && down(CGKeyCode($0))');
  alter('before.frontmostPID == nil || before.frontmostPID == pid || after.frontmostPID == pid',
    'before.frontmostPID == nil || witnessMutation != "overlapping-target" && before.frontmostPID == pid || after.frontmostPID == pid');
  alter('let nonce = nonce, nonce != 0 else', 'let nonce = nonce, nonce != 0 || witnessMutation == "nonce-zero" else');
  alter('            $0.nonce == nonce\n', '            (witnessMutation == "nonce-zero" && nonce == 0 || $0.nonce == nonce)\n');
  alter('return last.isFinite ? min(3600, max(0, sample.at - last)) : 3600',
    'return witnessMutation == "continuation-no-grant" ? .nan : last.isFinite ? min(3600, max(0, sample.at - last)) : 3600');
  alter('if let proof = sample.witness, proof.fresh(providers.now()) {',
    'if let proof = sample.witness, witnessMutation == "continuation-down-history" || proof.fresh(providers.now()) {');
  alter('let recent = DriverHIDOnsets.all.filter { type in',
    'let recent = (witnessMutation == "continuation-new-monitor" ? DriverHIDOnsets.all + [5] : DriverHIDOnsets.all).filter { type in');
  alter('let inScope = DriverHIDOnsets.keyTypes.contains(type) ? keyScope(sample, pid: pid, since: sample.at - ages[type]!) :',
    'let inScope = witnessMutation == "continuation-new-monitor" || (DriverHIDOnsets.keyTypes.contains(type) ? keyScope(sample, pid: pid, since: sample.at - ages[type]!) :');
  alter('                pointerScope(sample, pid: pid)\n            if inScope { last = max(last, sample.at - ages[type]!) }',
    '                pointerScope(sample, pid: pid))\n            if inScope { last = max(last, sample.at - ages[type]!) }');
  alter('if sample.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight) || providers.agesUnreadable(sample) { return 0 }',
    'if witnessMutation != "quiet-age-held" && sample.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight) || providers.agesUnreadable(sample) { return 0 }');
  alter('last = max(last, proof.events.filter { $0.involves(pid, before: sample, after: sample) }',
    'last = max(last, proof.events.filter { witnessMutation != "quiet-age-touch" && $0.involves(pid, before: sample, after: sample) }');
  alter('func quiet() { finish(); routes.posted(key, echoed: false) }',
    'func quiet() { if witnessMutation != "route-quiet" { finish(); routes.posted(key, echoed: false) } }');
  alter('yielding = false\n        interruptedUnit = false',
    'yielding = false\n        if witnessMutation != "interrupted-unit" { interruptedUnit = false }');
  alter('lock.lock()\n        event.timestamp = CGEventTimestamp(now() * 1_000_000_000)',
    'let beforeLock = witnessMutation == "record-order" ? now() : 0\n        lock.lock()\n        event.timestamp = CGEventTimestamp((witnessMutation == "record-order" ? beforeLock : now()) * 1_000_000_000)');
  // GPX2 mutants 3, 4, 6 to 9, 12 to 14 and 18, one broken variant per row.
  alter('        sample.frontmostPID == nil || sample.frontmostPID == pid || activatedSince(pid, since)',
    '        witnessMutation == "scope-other-front" || witnessMutation != "scope-unknown-front" && sample.frontmostPID == nil || sample.frontmostPID == pid || activatedSince(pid, since)');
  alter('        sample.pointerPID == nil || sample.pointerPID == pid',
    '        witnessMutation == "scope-other-front" || witnessMutation != "scope-unknown-front" && sample.pointerPID == nil || sample.pointerPID == pid');
  alter('    static let all = keyTypes + pointerTypes',
    '    static let all = keyTypes + pointerTypes + (witnessMutation == "motion" ? [UInt32(5)] : witnessMutation == "ups" ? [UInt32(0), 2, 4, 11, 14, 26, 32] : [])');
  alter('guard allowance.excess(type, delta: delta, at: current.at, posts: providers.hidPosts) > 0 else { continue }',
    'guard (witnessMutation == "own-hid-click" ? delta : allowance.excess(type, delta: delta, at: current.at, posts: providers.hidPosts)) > 0 else { continue }');
  alter('let taken = min(delta, UInt64(available.count))',
    'let taken = witnessMutation == "own-hid-unbounded" ? delta : min(delta, UInt64(available.count))');
  assert.equal(source.split('strict = assist.active && (').length, 3);
  source = source.replaceAll('strict = assist.active && (', 'strict = witnessMutation != "strict-due" && assist.active && (witnessMutation == "strict-away" || ');
  alter('var active: Bool { voiceOver != false || switchControl != false || speech != false }',
    'var active: Bool { voiceOver != false || switchControl != false || (witnessMutation == "mic-fail" ? speech == true : speech != false) }');
  const quiet = 'at - lastRelevant >= 0.5 && unheld && (!scrollAt.isFinite || at - scrollAt >= 0.5)';
  alter('let quiet = ' + quiet, 'let quiet = witnessMutation == "quiet-held" || (' + quiet + ')');
  // gpx2c mutants restore each old line: the default-device gate, the drag
  // scope set only by a down counter, and the onset list without gestures.
  alter('guard let list = processes() else { return nil }',
    'if witnessMutation == "speech-own-mic" { return false } // the default input device is idle\n        guard let list = processes() else { return nil }');
  alter('now >= at && now - at <= 0.5 ? answer : nil', 'witnessMutation == "speech-stale" ? answer : now >= at && now - at <= 0.5 ? answer : nil');
  // gpx2d: a failed input read skipped instead of making the list unknown.
  alter('guard let input = audio.runningInput(object) else { return nil }', 'guard let input = audio.runningInput(object) else { if witnessMutation == "capture-list" { continue }; return nil }');
  alter('if sample.pointerHeld == true &&', 'if witnessMutation != "drag-leaves-target" && sample.pointerHeld == true &&');
  alter('if current.pointerHeld == true &&', 'if witnessMutation != "drag-leaves-target" && current.pointerHeld == true &&');
  // gpx2e: each fix restored to its d1c708775 line. The key memory is never set,
  // a still held button outside the target no longer counts, and the post check
  // passes on a nil read (the old if-let chain), as does the 10 ms check.
  alter('if sample.keyboardHeld == true &&', 'if witnessMutation != "key-held-leaves-front" && sample.keyboardHeld == true &&');
  alter('if current.keyboardHeld == true && (current.frontmostPID == nil || current.frontmostPID == pid ||',
    'if witnessMutation != "key-held-leaves-front" && current.keyboardHeld == true && (current.frontmostPID == nil || current.frontmostPID == pid ||');
  alter('pointer && !ownButton && (buttonInTarget ||', 'pointer && !ownButton && (witnessMutation != "button-still-leaves-target" && buttonInTarget ||');
  alter('            case .unreadable: advanced = true', '            case .unreadable: advanced = witnessMutation != "post-counters-nil"');
  alter('let unreadable = current.counters == nil &&', 'let unreadable = witnessMutation != "tick-counters-nil" && current.counters == nil &&');
  alter('if sample.counters == nil && providers.hidCounters != nil ||', 'if witnessMutation != "tick-counters-nil" && sample.counters == nil && providers.hidCounters != nil ||');
  // gpx2f: each fix restored to its 01d9a33fd line. Scope only at the end of
  // the interval (keys, then pointer), nil ages read as quiet, and a nil first
  // counter read that reopens at the first good read.
  alter('let startKey = providers.keyScope(', 'let startKey = witnessMutation != "key-down-before-first-look" && providers.keyScope(');
  alter('if let value = startPointerValue { return value }',
    'if witnessMutation == "button-down-before-first-look" { return false }; if let value = startPointerValue { return value }');
  alter('func agesUnreadable(_ sample: DriverPersonSample) -> Bool { sample.ages == nil &&',
    'func agesUnreadable(_ sample: DriverPersonSample) -> Bool { witnessMutation != "ages-nil-first-look" && sample.ages == nil &&');
  alter('let rebased = current.counters != nil &&', 'let rebased = witnessMutation != "first-read-nil-pause" && current.counters != nil &&');
  alter('            lastRelevant = max(lastRelevant, providers.now())\n        }\n        postBaseline = sample.counters',
    '            if witnessMutation != "first-read-nil-pause" { lastRelevant = max(lastRelevant, providers.now()) }\n        }\n        postBaseline = sample.counters');
  alter('22, 23, 24, 18, 19, 20, 29, 30, 31]', '22, 23, 24] + (witnessMutation == "gesture-onsets" ? [] : [18, 19, 20, 29, 30, 31])');
  const file = join(root, 'main.swift'), binary = join(root, 'witness');
  writeFileSync(file, source + readFileSync(new URL('./fixtures/input-witness.swift', import.meta.url), 'utf8'));
  const build = spawnSync('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), file, '-o', binary],
    { encoding: 'utf8', timeout: 300000, killSignal: 'SIGKILL', maxBuffer: 2 ** 20 });
  assert.equal(build.status, 0, build.stderr);
  const run = variant => {
    const result = spawnSync(binary, [variant], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 2 ** 20 });
    assert.equal(result.status, 0, `${variant}: ${result.stderr}`);
    return result.stdout.trim().split('\n').map(JSON.parse);
  };
  const rows = run('none');
  for (const row of rows) assert.equal(row.pass, true, JSON.stringify(row));
  const variants = rows.map(row => row.name).filter(name => name !== 'other-app-and-motion');
  for (const variant of variants) {
    const broken = run(variant).find(row => row.name === variant);
    assert.equal(broken?.pass, false, `undetected broken variant: ${variant}`);
    if (['held-sample-age', 'post-clock-backward', 'post-clock-invalid', 'boundary-hook', 'first-down-age'].includes(variant))
      t.diagnostic(`broken run ${variant}: ${JSON.stringify(broken)}`);
  }
  t.diagnostic(`${rows.length} behavioral rows, ${variants.length} broken variants detected`);
});
test('pid routes require three consecutive echoed posts', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverInputWitness.swift', import.meta.url), 'utf8');
  assert.match(source, /\(counts\[key\] \?\? 0\) < 3/);
  assert.match(source, /echoed \? \(counts\[key\] \?\? 0\) \+ 1 : 0/);
  assert.match(source, /at - postedAt <= 0\.050/);
});

test('person proof diagnostics admit bounded numbers and discard all event and window content', () => {
  const row = { event: 'person-proof', version: 1, call: 9, cause: 2, stage: 1, delivery: 1, refused: 1,
    upBaseline: 1, generationChanged: 1, eventDelta: 0, hidDelta: 0, queueMs: 1, pumpMs: 3, callerWakeMs: 47.1, totalMs: 51.1 };
  const parse = patch => refusalDiagnostic(JSON.stringify({ ...row, ...patch }));
  assert.deepEqual(parse({ title: 'private', value: 'private', events: [{ key: 'private' }] }), row);
  for (const patch of [{ cause: 6 }, { cause: 0 }, { call: 0 }, { stage: 5 }, { delivery: 5 }, { upBaseline: 2 },
    { queueMs: -0.1 }, { pumpMs: 'private' }, { callerWakeMs: null }, { totalMs: 600001 }, { hidDelta: 0.2 },
    { eventDelta: -2 }, { generationChanged: false }]) assert.equal(parse(patch), undefined);
});
