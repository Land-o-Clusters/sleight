import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from './helpers/native-launch.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { createRuntimeActionEvents } from '../plugins/sleight/lib/mac-driver/action-events.mjs';
import { createRuntimeHand } from '../plugins/sleight/lib/hand/runtime-hand.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

const recording = JSON.parse(readFileSync(new URL('./fixtures/rt11d-notes-own-write.json', import.meta.url)));

export function pauseFixture(t) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpause1-')));
  const base = process.env.GPAUSE1_BASE;
  let source = macDriverReplaySource({ commit: base || undefined });
  source = source.slice(0, source.indexOf('// Source: DriverMain.swift\n'));
  const begin = source.indexOf('// Source: DriverTree.swift\n');
  const end = source.indexOf('// Source: ', begin + 12);
  const tree = source.slice(begin, end).replace('    let fake: DriverObject?',
    '    private let fixtureRow: DriverObject?\n    var fake: DriverObject? { gpTransform(fixtureRow, path) }')
    .replace('fake = nil; path = ""', 'fixtureRow = nil; path = ""')
    .replace('self.fake = fake; self.path', 'fixtureRow = fake; self.path');
  source = source.slice(0, begin) + tree + source.slice(end);
  source = source.replace('static let shared = DriverOwnPosts()', 'static let shared = DriverOwnPosts(now: { gpClock })')
    .replace('let ticket = userStop.enqueue(request.id)', 'let ticket = userStop.enqueue(request.id); gpStop = ticket')
    .replace('"CGSSessionScreenIsLocked": false] },', '"CGSSessionScreenIsLocked": gpMode == "lock" && gpTicks >= 2] },')
    .replace('acquireSleep: { 1 }, releaseSleep: { _ in 0 }))',
      'acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { gpMode == "secure" && gpTicks >= 2 }))');
  if (base) {
    source += readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverOwnPosts.swift', import.meta.url), 'utf8')
      .replace('static let shared = DriverOwnPosts()', 'static let shared = DriverOwnPosts(now: { gpClock })');
    source += `
      extension DriverWitnessEvent { static func personType(_ type: UInt32) -> Bool { ![UInt32(0), 5, 13, 39, 63].contains(type) } }
      extension DriverInputWitness {
        func receive(_ type: UInt32, at: Double, sourcePID: Int64, nonce: Int64?, frontmostPID: Int?, pointerPID: Int?, scoped: Bool) { receive(type, at: at) }
      }
    `;
  }
  if (!base) {
    const alter = (from, to) => { assert.ok(source.includes(from), from); source = source.replace(from, to); };
    alter('static func personType(_ type: UInt32) -> Bool {', `static func personType(_ type: UInt32) -> Bool {
        if gpVariant == "motion" && type == 5 { return true }
        if gpVariant == "family" || gpVariant == "held" && type == 12 { return false }; return`);
    alter('heldNow = current.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight, keyInTarget:',
      'heldNow = gpVariant != "held" && gpVariant != "fallback" && gpVariant != "no-modifier" && current.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight, keyInTarget:');
    alter('if inScope {\n                evidence.types.append(type); evidence.at = max(evidence.at, at)',
      'if inScope && gpVariant != "counters" {\n                evidence.types.append(type); evidence.at = max(evidence.at, at)');
    const clickFrame = 'let frame = try fromCore { try element.node.frame(request) }\n        let point = CGPoint(x: frame.midX, y: frame.midY)';
    assert.equal(source.split(clickFrame).length, 2, clickFrame);
    alter(clickFrame, clickFrame.replace('try element.node.frame(request)',
      'gpVariant == "frame" ? element.frame!.offsetBy(dx: 0, dy: -gpShift) : (try element.node.frame(request))'));
    alter('func changed(_ fresh: DriverReadMap, request: DriverRequest) throws -> String? {',
      'func changed(_ fresh: DriverReadMap, request: DriverRequest) throws -> String? { if gpVariant == "facts" { return nil }');
    // D157 (strip1a): the person wait runs to the request's hard deadline instead of a 20 s cap.
    alter('cap = max(0, remaining() - 0.05)', 'cap = gpVariant == "cap" ? 0.1 : max(0, remaining() - 0.05)');
    alter('guard sourcePID == pid, at.isFinite,', 'guard gpVariant != "ownership", sourcePID == pid, at.isFinite,');
    alter('if stopped { throw DriverFault("USER_STOPPED", site: .stopUserStopped7) }', 'if stopped && gpVariant != "stop" { throw DriverFault("USER_STOPPED", site: .stopUserStopped7) }');
    alter('guard Self.personType(type) else { return false }', 'if gpVariant == "scope" { return Self.personType(type) }; guard Self.personType(type) else { return false }');
    alter('!$0.used && $0.type == type', '(gpVariant == "reuse" || !$0.used) && $0.type == type');
    // GPX2: a down tap is advisory. "loss" revives the forced unknown pause.
    alter('// (c) the session tap, only while it is up. A down tap is no evidence.',
      '// (c) the session tap, only while it is up. A down tap is no evidence.\n        if gpVariant == "loss", current.witness?.up == false { unknown = true; stopped = "input-source-unknown"; lastRelevant = current.at }');
    const parentLoss = 'if let tap, tap.lossGeneration != parent.lossGeneration {';
    assert.equal(source.split(parentLoss).length, 2, parentLoss);
    alter(parentLoss, parentLoss + '\n                if gpVariant == "parent-tap-loss" { observeLocked(.uncertain, at: lastSampleAt) }');
    const retainedParent = 'for event in retained where event.sequence > parent.sequence && event.sequence <= tap.sequence';
    assert.equal(source.split(retainedParent).length, 2, retainedParent);
    alter(retainedParent, retainedParent + ' && gpVariant != "forget-parent-tap-events"');
    const preserveDesktop = 'let person = evidence && !(pointerOnly && desktopRefusal)';
    assert.equal(source.split(preserveDesktop).length, 2, preserveDesktop);
    alter(preserveDesktop, preserveDesktop.replace('pointerOnly', 'gpVariant != "override-desktop-refusal" && pointerOnly'));
    alter('func effectChanged(_ request: DriverRequest) -> Bool {', 'func effectChanged(_ request: DriverRequest) -> Bool { if gpVariant == "fallback" { return false }');
    // D157 (strip1a): keyboard evidence the helper did not post is a resumable pause, like a pointer touch. "d25"
    // restores the old rule, where such a key took the input over.
    alter('if evidence != .uncertain && at.isFinite && at >= 0 {',
      'if evidence != .uncertain && !(["d25", "pre-d25"].contains(gpVariant) && evidence == .keyboard) && at.isFinite && at >= 0 {');
    alter('func checkParentAdmission() throws { try parentAdmission?(); try control.check() }',
      'func checkParentAdmission() throws { try parentAdmission?(); try control.check(); if gpMode == "slow-parent" && !gpSlowParent { gpSlowParent = true; gpClock += 0.300; gpHeld = true } }');
    const readEntry = 'publishObservation: ((DriverReadMap) -> Bool)? = nil, ordinaryRows: Bool = false,\n' +
      '                  cutList: DriverRowSample? = nil) throws -> DriverObject {';
    alter(readEntry, readEntry + ' if gpMode == "tail-read" && gpTicks >= 999 { throw DriverFault("AX_UNAVAILABLE") }');
    // The pause catch clean1a restored (919609e02) lists no STALE_READ.
    alter('["DEADLINE_EXCEEDED", "AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) && !fault.unhealthy',
      '["DEADLINE_EXCEEDED", "AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) && !fault.unhealthy && gpVariant != "tail-read"');
    alter('if gpVariant == "family" || gpVariant == "held" && type == 12 { return false }',
      'if gpVariant == "family" || ["held", "no-modifier"].contains(gpVariant) && type == 12 { return false }');
    alter('unit = true', 'unit = gpVariant != "units"');
    alter('if !unit || !unitPosted { try witnessPostCheck?() }',
      'if !unit || !unitPosted && gpVariant != "first-down" { try witnessPostCheck?() }');
    const dispatch = 'beforeSend: (() throws -> Void)? = nil, _ send: () throws -> Void) throws {';
    const aged = 'if (gpMode == "aged-first-down" || gpMode == "aged-second-down" && !gpPosts.isEmpty) && unit && !unitPosted && !gpTouched { gpTouched = true; gpAdvance(10) }';
    alter(dispatch, dispatch + ' ' + aged);
    // Pointer downs, moves and wheels reach the registry through the gate's dispatch
    // (dispatchGatedCG), which runs the same first-post witness check under its lock.
    const gated = '        defer { lock.unlock() }\n        guard !latched else { return .stopped }\n';
    assert.equal(source.split(gated).length, 2, gated);
    alter(gated, gated.replace('        guard !latched', '        ' + aged + '\n        guard !latched'));
    const gatedWitness = '        if !unit || !unitPosted {\n            do { try witnessPostCheck?() }';
    assert.equal(source.split(gatedWitness).length, 2, gatedWitness);
    alter(gatedWitness, gatedWitness.replace('!unitPosted {', '!unitPosted && gpVariant != "first-down" {'));
    alter('func recordTextEffect(_ request: DriverRequest) {',
      'func recordTextEffect(_ request: DriverRequest) { if gpVariant == "own-scroll" { return }');
    alter('scrollAreas.contains(where: { $0.node.same(parent) })',
      '(gpVariant == "unrelated-scroll" ? chain.contains(where: { $0.same(parent) }) : scrollAreas.contains(where: { $0.node.same(parent) }))');
    alter('personFacts?.recordTextEffect(self)', `personFacts?.recordTextEffect(self)
        if ["late-own-scroll", "late-person-scroll"].contains(gpMode) { gpValue += gpDelayedText; gpRange = [gpValue.utf16.count, 0]; gpShift += 10; gpDelayedText = ""; if gpMode == "late-person-scroll" && !gpTouched { gpTouched = true; gpPersonScrolls += 1; gpShift += 25 } }
        if gpMode == "mid-scroll" && !gpTouched { gpTouched = true; gpShift = 25; gpAdvance(22) }
        if gpMode == "after-own-scroll" && personCharactersDelivered == 1 { gpShift += 25 }
        if gpMode == "after-own-scroll" && gpVariant == "scroll-bypass" { personFacts?.recordTextEffect(self) }`);
    alter('func beginUnit() throws {', 'func beginUnit() throws { if gpMode == "admit-race" && !gpTouched { gpTouched = true; gpEvent(10) }');
    alter('func beginUnit() throws {', 'func beginUnit() throws { if gpMode.hasPrefix("stale-unit") && !gpTouched { gpTouched = true; gpAdvance(10) };');
    alter('        if !closed {\n            switch DriverPostCounters.of(',
      '        if gpVariant != "stale-post" && !closed {\n            switch DriverPostCounters.of(');
    alter('guard let retry = personUnitRetry else', 'guard gpVariant != "race", let retry = personUnitRetry else');
    alter('if pending == nil && method != "drag" && method != "scroll" {', 'if pending == nil && (gpVariant == "drag" || method != "drag") && method != "scroll" {');
    alter('func checkBeforeDesktop(allowLocked: Bool = false) throws -> DriverSessionSample {', `func checkBeforeDesktop(allowLocked: Bool = false) throws -> DriverSessionSample {
        if gpVariant == "safety" { return DriverSessionSample(onConsole: true, loginDone: true, sessionLocked: false, secureInput: false) }`);
    // The broken-safety variant must also bypass the independent per-post secure probe.
    alter('request.setSecureInputProbe { [core] pid in core.session.secureInputHeld(by: pid) }',
      'request.setSecureInputProbe { [core] pid in gpVariant != "safety" && core.session.secureInputHeld(by: pid) }');
    alter('func check(since start: UInt64, allowLocked: Bool) throws {', 'func check(since start: UInt64, allowLocked: Bool) throws { if gpVariant == "safety" { return }');
    alter('func changed(_ admission: Admission) throws -> Bool {', 'func changed(_ admission: Admission) throws -> Bool { if gpVariant == "safety" { return false }; return');
    // GPX2 recorded-stop variants: a divergence alone as a person, strict mode
    // off when due or on when the target is not frontmost, a failed read as silence.
    assert.equal(source.split('strict = assist.active && (').length, 3);
    source = source.replaceAll('strict = assist.active && (', 'strict = gpVariant == "always-strict" || gpVariant != "strict-off" && assist.active && (gpVariant == "strict-anywhere" || ');
    alter('var active: Bool { voiceOver != false || switchControl != false || speech != false }',
      'var active: Bool { voiceOver != false || switchControl != false || (gpVariant == "mic-silent" ? speech == true : speech != false) }');
    alter('if fresh && sample.at - lastRelevant < 0.5 {', 'if gpVariant == "idle" { lastRelevant = sample.at }; if fresh && sample.at - lastRelevant < 0.5 {');
  }
  const main = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverMain.swift', import.meta.url), 'utf8');
  const inventory = main.slice(main.indexOf('    for method in ["getState", "listApps", "listWindows"] {'), main.indexOf('    runtime.register(method: "resolveApp")'));
  assert.match(inventory, /core.inventory.state/);
  source += '\nfunc gpRegisterInventory(_ runtime: DriverRuntime) {\n' + inventory + '\n}\n';
  let harness = readFileSync(new URL('./fixtures/gpause1.swift', import.meta.url), 'utf8');
  if (!base) {
    // Run the shipping onset provider. Substitute only its OS reads. The
    // delayed reader sees a policy touch independently of the helper pipe.
    const onset = source.split('        providers.markOnset = ')[1].split('        // The post check reads')[0]
      .replaceAll('ProcessInfo.processInfo.systemUptime', 'gpClock')
      .replaceAll('DriverHIDOnsets.counters(', 'gpOnsetCounters(')
      .replaceAll('CGEvent(source: nil)?.location', 'gpPoint()')
      .replaceAll('NSWorkspace.shared.frontmostApplication', 'gpForeground()')
      .replaceAll('try? frontmostPID()', 'gpFront')
      .replaceAll('pointerOwner(at: point)', 'gpOwner(at: point)');
    assert.doesNotMatch(onset, /CGEvent|NSWorkspace|DriverHIDOnsets\.counters|pointerOwner\(|frontmostPID\(/);
    harness = harness.replace('// GPAUSE1_ONSET', 'gpProviders.markOnset = ' + onset);
    source = source.replace('core.person.markStart(id)', '({ gpDelayMarker(); return core.person.markStart(id) })()');
  }
  harness = harness.replace('gpRuntime.registerRuntimeInputs(', 'gpRegisterInventory(gpRuntime)\ngpRuntime.registerRuntimeInputs(');
  if (base) harness = harness.replace(/    \/\/ GPAUSE1_SELFTEST_BEGIN[\s\S]*?    \/\/ GPAUSE1_SELFTEST_END\n/, '').replace('quietAge: 10', 'hidIdle: 10').replace(',\n        keyboardHeld: gpHeld, pointerHeld: gpPointerHeld', '');
  writeFileSync(join(root, 'main.swift'), source + harness.replace('own ? ProcessInfo.processInfo.systemUptime : gpClock', 'gpClock'));

  const binary = join(root, 'fixture');
  const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), join(root, 'main.swift'), '-o', binary],
  { encoding: 'utf8', timeout: 360000, killSignal: 'SIGKILL', maxBuffer: 2 ** 20 });
  assert.equal(built.status, 0, built.stderr);
  t.diagnostic(`binaryBytes=${statSync(binary).size}`);
  const selftest = spawnSync(binary, ['--selftest'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(selftest.status, 0, selftest.stderr);
  assert.equal(JSON.parse(selftest.stdout).pass, true);
  let serial = 0, variant = '';
  const clients = [];
  const close = () => Promise.all(clients.splice(0).map(client => client.close()));
  // Plain subtests also own their retirement. Never charge a previous
  // scenario's close to the next control or its broken variant.
  t.afterEach(close);
  const mutants = { 30: 'always-strict', 31: 'counters', 32: 'strict-off', 33: 'strict-anywhere', 34: 'mic-silent', 1: 'no-modifier', 2: 'frame', 3: 'facts', 4: 'facts', 5: 'cap', 6: 'ownership', 7: 'stop',
    8: 'scope', 9: 'motion', 10: 'family', 11: 'reuse', 12: 'loss', 13: 'fallback', 14: 'units', 15: 'drag', 16: 'safety', 17: 'idle', 18: 'race', 19: 'counters', 20: 'stale-post', 21: 'tail-read', 22: 'held', 23: 'unit-frame', 24: 'first-down', 25: 'own-scroll', 26: 'scroll-bypass', 27: 'unrelated-scroll', 29: 'counters' };
  const caseTest = (name, body, mutation) => t.test(name, async () => {
    try {
      await body(); await close();
      if (!base && mutation !== null && !name.includes('row outside') && !name.includes('unchanged own prefix')) {
        const selected = mutation ?? (name.includes('mid-text person edit') ? 'pre-d25' :
          name.includes('unowned keyboard input') ? 'd25' : mutants[Number(name.match(/^\d+/)[0])]);
        for (const candidate of [selected].flat()) {
          variant = candidate;
          // A broken build must make this same behavioral assertion fail.
          await assert.rejects(body, error => {
            if (variant === 'parent-tap-loss') assert.equal(error.code, 'PERSON_TOOK_OVER');
            if (variant === 'forget-parent-tap-events') assert.match(error.message, /Missing expected rejection/);
            if (variant === 'override-desktop-refusal') assert.equal(error.actual?.code, 'PERSON_TOOK_OVER');
            if (['first-down', 'own-scroll', 'scroll-bypass', 'unrelated-scroll', 'd25', 'pre-d25'].includes(variant)) t.diagnostic(`broken run ${variant}: ${error.message}`);
            return true;
          }, `undetected broken variant: ${variant}`);
          t.diagnostic(`broken variant detected: ${variant}`);
          await close();
        }
      }
    } finally { variant = ''; await close(); }
  });
  async function start(mode, extra = {}) {
    const fixture = recordedFixture(recording.delivered);
    fixture.windows[0].bundleId = 'test.recorded';
    let value;
    const visit = node => {
      if (node.AXRole === 'AXTextArea') { node.AXFocused = true; value = node.AXValue; }
      for (const child of node.children ?? []) visit(child);
    };
    visit(fixture.trees['7']);
    let rootBarPath;
    if (mode === 'mid-drag') {
      // The recording supplies the two sibling controls and their ancestry.
      // Separate synthetic frames exercise GSP4E's real overlap guard before
      // GPAUSE1's inert sink interrupts the drag; these are not live geometry.
      const place = node => {
        if (node.AXRole === 'AXCheckBox' && node.AXTitle === 'Replace')
          node.frame = { x: 10, y: 10, width: 20, height: 20 };
        if (node.AXRole === 'AXButton' && node.AXTitle === 'Done')
          node.frame = { x: 70, y: 70, width: 20, height: 20 };
        for (const child of node.children ?? []) place(child);
      };
      place(fixture.trees['7']);
    }
    if (mode === 'unrelated-scroll') {
      // Adversarial reparenting of the recording's existing bar, with no new AX fields.
      const tree = fixture.trees['7'], area = tree.children.find(node => node.AXRole === 'AXScrollArea');
      const index = area.children.findIndex(node => node.AXRole === 'AXScrollBar');
      tree.children.push(area.children.splice(index, 1)[0]);
      rootBarPath = '7/' + (tree.children.length - 1);
    }
    // No AXWindowNumber. Focus and caret are controlled inputs; the role,
    // identifier, value and ancestor shapes come from the named recording.
    const path = join(root, `config-${++serial}.json`);
    writeFileSync(path, JSON.stringify({ fixture, value, mode, variant, rootBarPath, ...extra }));
    const feed = createRuntimeActionEvents(), frames = [], yielding = [];
    feed.connect(createRuntimeHand({ client: { send: frame => frames.push(frame), yieldForPerson: window => yielding.push(window), hide() {} } }));
    t.after(() => feed.close());
    const client = createMacDriverClient({ platform: 'darwin', actionEvents: feed,
      requiredMethods: ['ping', 'getAXState', 'personState', 'click', 'pressKey', 'typeText', 'fixtureTouch', 'fixtureStats'],
      prepare: async () => ({ status: 'ready', spawn: ({ nonce, actionEvents }) => spawn(binary, [path], {
        env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, ...actionEvents ? { SLEIGHT_DRIVER_EVENTS: '1' } : {},
          SLEIGHT_DRIVER_REPEAT_TRACE: mode.startsWith('proof-') ? '1' : '0' }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      }) }) });
    clients.push(client);
    const binding = { windowId: '7', processStart: '1.2' };
    const read = await client.request('getAXState', binding);
    const person = extra.inline ? undefined : await client.request('personState', binding);
    const row = Number(/^\s*(\d+) checkbox Replace,/m.exec(read.text)?.[1]);
    assert.ok(Number.isInteger(row), read.text);
    let admissions = 0;
    return {
      frames, yielding, client, read,
      signalKey: () => writeFileSync(path + '.key', 'down'),
      row, done: Number(/^\s*(\d+) button Done$/m.exec(read.text)?.[1]),
      touch: type => client.request('fixtureTouch', { args: [{ type }] }),
      stats: () => client.request('fixtureStats', {}),
      action: (method = 'click', args = [row], checkpoint) => client.request(method, { ...binding, readId: read.readId,
        ...person ? { personToken: person.token } : {}, args, read: 'none' }, { beforeInput: async observation => { admissions++; await checkpoint?.(observation); } }),
      get admissions() { return admissions; },
    };
  }
  // D157 protection 2: the input waits out the person's touch (fixture ticks), then sends on its own.
  async function pausesThenPosts(f, action, { paused = true } = {}) {
    const result = await action;
    assert.match(result.delivery, /^sent-/, JSON.stringify(result));
    const stats = await f.stats();
    assert.ok(stats.posts.length > 0, JSON.stringify(stats));
    if (paused) assert.ok(stats.ticks > 0, 'paused before sending: ' + JSON.stringify(stats));
    return result;
  }
  return { base, start, caseTest, pausesThenPosts };
}
