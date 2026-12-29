import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildMenuReplay } from './helpers/menu-mutants.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// The menu is the retained gmb1b-live notes-table r1 T:97 hierarchy.
// Focus/input transitions below are adversarial provider outcomes, not AX fields.
const recording = await readFile(new URL('./fixtures/gmb1-textedit-format.txt', import.meta.url), 'utf8');
const replace = (source, from, to) => {
  if (source.split(from).length !== 2) throw Object.assign(Error('Nonunique mutation anchor: ' + from), { code: 'GNT4B_MUTANT_INVALID' });
  return source.replace(from, to);
};
test('GNT4b R2 R3 R6 recovery outcomes and per-post guards in the production helper',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gnt4b-native-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = macDriverReplaySource(), info = macDriverBuildInfo(original);
  let helper = 'setbuf(stdin, nil)\n' + await readFile(new URL('./fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
  // GPX2: a person's click is a button-down onset with a per-type age, which
  // personState reads and the parent retains across a helper replacement.
  helper = replace(helper, 'providers.inputSequence = { personSequence }', `providers.inputSequence = { personSequence }
var gntClickAt = -Double.infinity
providers.hidAges = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, $0 == 1 && gntClickAt.isFinite ? max(0, ProcessInfo.processInfo.systemUptime - gntClickAt) : 3600) }) }`);
  helper = replace(helper, 'var labelSwap = false', `var labelSwap = false
let scenario = data["scenario"] as? String ?? "clear"
var events = [String]()
var cancelledPath = ""
var person = scenario == "person" || scenario == "inspect-person"
var owner = scenario == "frontmost" || scenario == "inspect-frontmost" || scenario == "unowned-frontmost"
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 90, processStart: "9.9", window: nil) },
    belief: { _, _ in
        if scenario == "real-stop" { FileHandle.standardError.write(Data("recovery-poll\\n".utf8)); Thread.sleep(forTimeInterval: 0.02); return true }
        return false
    }, makeEvent: { active in
        if scenario == "person-during-event-allocation" { person = true }
        return { _ in
        events.append(active ? "activate" : "deactivate")
        FileHandle.standardError.write(Data("recovery-post\\n".utf8))
        if scenario == "person-after-deactivate" { person = true }
        if scenario == "front-after-deactivate" { owner = true }
    } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { Thread.sleep(forTimeInterval: $0) },
    restore: { _, _, _ in false }, frontmost: {
        if scenario == "front-timeout" { throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
        return DriverFocusSnapshot(pid: owner ? 42 : 90, processStart: owner ? "1.2" : "9.9", window: nil)
    }, personInputSince: { at in scenario == "parent-person" || scenario == "local-person" ? DriverFocusProviders.scopedTouchSince(at) : person },
    gated: scenario.hasPrefix("unowned")))`);
  helper = replace(helper, 'return core.maps.values.flatMap { $0.elements.values }.first { $0.node.path == path }?.node', `
    if let mapped = core.maps.values.flatMap({ $0.elements.values }).first(where: { $0.node.path == path })?.node { return mapped }
    guard path.hasPrefix("7/menu"), var current = core.inventory.fixture?["menu"] as? DriverObject else { return nil }
    for component in path.dropFirst("7/menu".count).split(separator: "/") {
        guard let index = Int(component), let rows = current["children"] as? [DriverObject], rows.indices.contains(index) else { return nil }
        current = rows[index]
    }
    return DriverNode(fake: current, path: path)`);
  helper = replace(helper, 'var attrs = try menuState(node).attributes(names, request: request)', `var attrs = try menuState(node).attributes(names, request: request)
    if !cancelledPath.isEmpty && (node.path == cancelledPath || node.path + "/0" == cancelledPath) {
        attrs["AXExpanded"] = false; attrs["AXSelected"] = false
    }`);
  helper = replace(helper, 'menuCancelled = true\n            openedPaths.removeAll()', `events.append("cancel")
            if scenario == "person-after-cancel" { person = true; cancelledPath = node.path; return }
            menuCancelled = true
            openedPaths.removeAll()`);
  helper = replace(helper, 'try core.checkPersonBeforeInput(request)\n})', 'try core.checkPersonBeforeInput(request)\n}, menuFocus: focus)');
  helper = helper.slice(0, helper.indexOf('var previous = 0')) + `
runtime.register(method: "fixtureRecover") { request, core in
    var fixture = core.inventory.fixture!
    var rows = (fixture["menu"] as! DriverObject)["children"] as! [DriverObject]
    let index = rows.firstIndex { $0["AXTitle"] as? String == "Format" }!
    if scenario == "person-after-cancel" { rows.append(rows[index]); var bar = fixture["menu"] as! DriverObject; bar["children"] = rows; fixture["menu"] = bar }
    core.inventory.fixture = fixture
    openedPaths.insert("7/menu/\\(index)")
    if scenario == "person-after-cancel" { openedPaths.insert("7/menu/\\(rows.count - 1)") }
    publishMenuState()
    if scenario == "gone" || scenario == "inspect-gone" { fixture = core.inventory.fixture!; fixture["apps"] = [DriverObject](); core.inventory.fixture = fixture }
    if scenario == "unowned-identity-unavailable" {
        fixture = core.inventory.fixture!; var apps = fixture["apps"] as! [DriverObject]
        apps[0].removeValue(forKey: "processStart"); fixture["apps"] = apps; core.inventory.fixture = fixture
    }
    if scenario == "window-gone" { fixture = core.inventory.fixture!; fixture["windows"] = [DriverObject](); core.inventory.fixture = fixture }
    if scenario == "replaced" || scenario == "unowned-replaced" { fixture = core.inventory.fixture!; var apps = fixture["apps"] as! [DriverObject]; apps[0]["processStart"] = "2.3"; fixture["apps"] = apps; core.inventory.fixture = fixture }
    var recoveryParams: DriverObject = ["pid": 42, "processStart": "1.2", "windowId": "7"]
    if scenario.hasPrefix("inspect-") { recoveryParams["inspectOnly"] = true }
    let recovery = DriverRequest(copying: request, method: "recoverMenuBelief", params: recoveryParams)
    if scenario == "stopped" { recovery.stopCheck = { throw DriverFault("USER_STOPPED") } }
    do {
        var result = try semantic.recoverMenuBelief(recovery, core: core)
        result["events"] = events; return result
    } catch let fault as DriverFault { return ["fault": fault.code, "events": events] }
}
runtime.register(method: "fixtureTouch") { _, _ in
    DriverPersonTouches.shared.touch(42, at: ProcessInfo.processInfo.systemUptime); gntClickAt = ProcessInfo.processInfo.systemUptime
    driverBeliefRecovery("begin", pid: 42, start: "1.2", windowID: "7")
    return [:]
}
runtime.register(method: "recoverMenuBelief") { request, core in try semantic.recoverMenuBelief(request, core: core) }
if scenario == "local-person" { DriverPersonTouches.shared.touch(42, at: ProcessInfo.processInfo.systemUptime) }
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
`;
  const mutations = [
    ['catch let fault as DriverFault where fault.code == "WINDOW_NOT_FOUND" { return recovered }',
      'catch let fault as DriverFault where fault.code == "WINDOW_NOT_FOUND" { if menuMutant == "M1" { throw fault }; return recovered }'],
    // bindsInputStop now controls both ticket registration and input accounting.
    ['if isAction || operation == "localTool" || operation == "recoverMenuBelief"',
      'if isAction || operation == "localTool" || (menuMutant != "M2" && operation == "recoverMenuBelief")'],
    ['let latestTouch = max(DriverPersonTouches.shared.last(pid), parentTouch)',
      'let latestTouch = menuMutant == "M3" ? DriverPersonTouches.shared.last(pid) : max(DriverPersonTouches.shared.last(pid), parentTouch)'],
    ['guard try processAlive() else { return recovered }\n        func safeToPost()',
      'if menuMutant == "R2" { try core.inventory.checkProcess(Int32(pid), start: start) }\n' +
      'else { guard try processAlive() else { return recovered } }\n        func safeToPost()'],
    ['if focus.providers.gated {\n            // D110:', 'if menuMutant != "D110", focus.providers.gated {\n            // D110:'],
    ['if let current = core.inventory.knownProcessStart(Int32(pid)), current != start { return recovered }',
      'if menuMutant == "D110Process" { if core.inventory.knownProcessStart(Int32(pid)) != start { return recovered } }\n' +
      'else if let current = core.inventory.knownProcessStart(Int32(pid)), current != start { return recovered }'],
    ['if owner.pid == Int32(pid), owner.processStart == start { return false }',
      'if menuMutant != "R3", owner.pid == Int32(pid), owner.processStart == start { return false }'],
    ['guard try safeToPost() else { return try processAlive() ? superseded() : recovered }\n                try access.release',
      'guard try menuMutant == "R6" || safeToPost() else { return try processAlive() ? superseded() : recovered }\n                try access.release'],
    ['guard try safeToPost() else { return try processAlive() ? superseded() : recovered }\n        try deactivate',
      'guard try menuMutant == "R6deactivate" || safeToPost() else { return try processAlive() ? superseded() : recovered }\n        try deactivate'],
  ];
  // Only the replacement helper's input-age comparison uses fixture time.
  // The client still records and transports a real parent timestamp, and
  // the helper still converts it and applies the production quiet window.
  const instrumented = replace(original, 'Date().timeIntervalSince1970 - $0 / 1000',
    '(data["recoveryWallTime"] as? Double ?? Date().timeIntervalSince1970) - $0 / 1000');
  const launch = await buildMenuReplay(t, root, instrumented, body => body + '\n' + helper, mutations);
  async function run(scenario, variant = '') {
    const data = recordedFixture(recording); data.scenario = scenario;
    const driver = createMacDriverClient({ platform: 'darwin', requiredMethods: ['ping', 'fixtureRecover'], diagnostics() {},
      prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
        const child = launch(nonce, variant);
        child.stdin.write(JSON.stringify(data) + '\n'); return child;
      } }) });
    try { return await driver.request('fixtureRecover', {}, { timeoutMs: 450 }); }
    finally { await driver.close(); }
  }
  const checks = {
    'inspect-alive': out => { assert.equal(out.beliefCleared, false); assert.deepEqual(out.events, []); },
    'inspect-person': out => { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.deepEqual(out.events, []); },
    'inspect-frontmost': out => { assert.equal(out.superseded, true); assert.deepEqual(out.events, []); },
    'inspect-gone': out => { assert.equal(out.beliefCleared, true); assert.deepEqual(out.events, []); },
    "window-gone": out => { assert.equal(out.beliefCleared, true); assert.deepEqual(out.events, ["deactivate"]); },
    gone: out => { assert.equal(out.beliefCleared, true); assert.deepEqual(out.events, []); },
    replaced: out => { assert.equal(out.beliefCleared, true); assert.deepEqual(out.events, []); },
    frontmost: out => { assert.equal(out.superseded, true); assert.deepEqual(out.events, []); },
    person: out => { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.deepEqual(out.events, []); },
    'person-during-event-allocation': out => { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.deepEqual(out.events, []); },
    'front-timeout': out => { assert.equal(out.fault, 'KEY_FOCUS_UNAVAILABLE'); assert.deepEqual(out.events, []); },
    stopped: out => { assert.equal(out.fault, 'USER_STOPPED'); assert.deepEqual(out.events, []); },
    'person-after-deactivate': out => { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.deepEqual(out.events, ['deactivate']); },
    'front-after-deactivate': out => { assert.equal(out.superseded, true); assert.deepEqual(out.events, ['deactivate']); },
    'person-after-cancel': out => { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.deepEqual(out.events, ['deactivate', 'cancel']); },
    clear: out => { assert.equal(out.menuClosed, true); assert.deepEqual(out.events, ['deactivate', 'cancel']); },
  };
  for (const [scenario, check] of Object.entries(checks)) await t.test(scenario, async () => check(await run(scenario)));
  const checkUnowned = out => {
    assert.equal(out.beliefCleared, false);
    assert.equal(out.menuClosed, false);
    assert.equal(out.requiresRead, true);
    assert.equal(out.activationUnowned, true);
    assert.deepEqual(out.events, []);
  };
  await t.test('D110 an unowned activation never posts or reports closed', async () => {
    checkUnowned(await run('unowned'));
    checkUnowned(await run('unowned-frontmost'));
    checkUnowned(await run('unowned-identity-unavailable'));
    checks.replaced(await run('unowned-replaced'));
    for (const [variant, scenario] of [['D110', 'unowned'], ['D110Process', 'unowned-identity-unavailable']]) {
      const out = await run(scenario, variant);
      assert.throws(() => checkUnowned(out), { code: 'ERR_ASSERTION' });
      t.diagnostic('killed=' + variant + ' scenario=' + scenario);
    }
  });
  for (const [variant, scenario] of [['M1', 'window-gone'], ['R2', 'gone'], ['R3', 'frontmost'], ['R6', 'person-after-deactivate'], ['R6deactivate', 'person-during-event-allocation']])
    await t.test('kills ' + variant, async () => {
      const out = await run(scenario, variant);
      assert.throws(() => checks[scenario](out), { code: 'ERR_ASSERTION' });
      t.diagnostic('killed=' + variant + ' scenario=' + scenario);
    });
  async function nativeRecovery(scenario, variant = '', expiredParentTouch = false) {
    const data = recordedFixture(recording); data.scenario = scenario;
    const posted = [], nativeErrors = [], children = [];
    let stop, ready, recoveryWallTime;
    const polling = new Promise(resolve => { ready = resolve; });
    const driver = createMacDriverClient({ platform: 'darwin', diagnostics() {}, timeoutMs: 3000, requiredMethods: ['ping', 'getAXState', 'verifyWindowIdentity', 'personState', 'recoverMenuBelief'],
      stopControl: { begin(_, callback) { stop = callback; return () => {}; } },
      prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
        const child = launch(nonce, variant);
        children.push(child);
        let stdout = ''; child.stdout.on('data', bytes => {
          stdout += bytes; const rows = stdout.split('\n'); stdout = rows.pop();
          for (const row of rows) { try { const value = JSON.parse(row); if (value.error) nativeErrors.push(value.error.code); } catch {} }
        });
        let buffer = '';
        child.stderr.on('data', bytes => {
          buffer += bytes; const lines = buffer.split('\n'); buffer = lines.pop();
          for (const line of lines) { if (line === 'recovery-poll') ready(); if (line === 'recovery-post') posted.push(line); }
        });
        child.stdin.write(JSON.stringify({ ...data, recoveryWallTime }) + '\n'); return child;
      } }) });
    try {
      await driver.request('ping');
      await driver.request('fixtureTouch');
      if (scenario === 'parent-person') {
        const before = Date.now();
        const person = await driver.request('personState', { windowId: '7', processStart: '1.2' });
        assert.equal(person.targetActive, true, 'real person store sampled before helper retirement');
        recoveryWallTime = (expiredParentTouch ? Date.now() + 650 : before) / 1000;
      }
      await driver.restart();
      const request = driver.request('getAXState', { windowId: '7', processStart: '1.2' }).then(result => ({ result }), error => ({ error }));
      if (scenario === 'real-stop') {
        await Promise.race([polling, request.then(value => { throw value.error ?? Error('no recovery poll'); })]);
        const began = performance.now(); stop(); const value = await request;
        assert.equal(value.error?.code, 'USER_STOPPED');
        assert.equal(value.error.stopHelperRetired, undefined, 'native Stop unwinds recovery cooperatively');
        assert.ok(nativeErrors.includes('USER_STOPPED'), 'native action ticket reports USER_STOPPED before parent normalization');
        assert.ok(performance.now() - began < 1500, 'native Stop has scheduling margin');
        t.diagnostic('M2 nativeStopMs=' + (performance.now() - began).toFixed(3));
      } else {
        const value = await request;
        if (expiredParentTouch) {
          assert.equal(value.error, undefined, 'expired input allows ordinary menu recovery');
          assert.equal(value.result?.window?.windowId, '7');
        } else {
          // D157 (strip3): the client no longer holds the request. The helper's cleanup still waits for recent person
          // input, so it stays unconfirmed, the read goes ahead with the notice and nothing is posted.
          assert.equal(value.error, undefined, 'the request goes ahead after one cleanup try');
          assert.match(value.result?.notices?.join(' ') ?? '', /cleanup unconfirmed; recovery released/,
            'retained parent input holds a fresh helper');
          assert.deepEqual(posted, [], 'recovery posts nothing while person input is recent');
        }
      }
    } finally { await driver.close(); }
  }
  await t.test('M2 real helper Stop during recovery', () => nativeRecovery('real-stop'));
  await t.test('M3 real person store survives helper replacement through parent time', () => nativeRecovery('parent-person'));
  await t.test('M3 expired parent input allows ordinary recovery', () => nativeRecovery('parent-person', '', true));
  await t.test('M3 later native input also holds recovery', () => nativeRecovery('local-person'));
  for (const [variant, scenario] of [['M2', 'real-stop'], ['M3', 'parent-person']])
    await t.test('kills ' + variant + ' through real client', async () => {
      const message = variant === 'M3' ? /retained parent input holds a fresh helper/ :
        /native Stop unwinds recovery cooperatively|native action ticket reports USER_STOPPED/;
      await assert.rejects(nativeRecovery(scenario, variant), { code: 'ERR_ASSERTION', message });
      t.diagnostic('killed=' + variant + ' scenario=' + scenario);
    });

});
