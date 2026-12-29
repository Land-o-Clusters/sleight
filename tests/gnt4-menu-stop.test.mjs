import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildMenuReplay } from './helpers/menu-mutants.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { liveMenuReplay } from './helpers/ggate-menu-replay.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// Menu shape: gmb1b-live notes-table r1 T:97, retained by GMB1. The engine
// enabled-state witness is retained in gnt2-engine-format.txt. Sleep, Stop,
// failed samples and wedged cleanup are adversarial transport controls.
const recording = await readFile(new URL('./fixtures/gmb1-textedit-format.txt', import.meta.url), 'utf8');
const binding = { windowId: '7', processStart: '1.2' };
const replace = (source, from, to) => {
  assert.equal(source.split(from).length, 2, 'unique anchor: ' + from);
  return source.replace(from, to);
};

test('GNT4 slow menu press, cleanup and recovery through the real client',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gnt4-stop-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverReplaySource(), info = macDriverBuildInfo(original);
    let helper = await readFile(new URL('./fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
    helper = `func gnt4CleanupBudget(_ value: Int) -> Int {
    FileHandle.standardError.write(try! JSONSerialization.data(withJSONObject: ["cleanupBudget": value]) + Data([10]))
    return value
}
setbuf(stdin, nil)
` + helper;
    helper = replace(helper, 'var labelSwap = false', `var labelSwap = false
let scenario = data["scenario"] as? String ?? "slow"
var beliefActive = scenario == "recovery"
var beliefEvents = [Bool]()
var beliefClearRead = false
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { scenario == "held" ? CGEventFlags.maskCommand.rawValue : 0 },
    snapshot: { _ in
        if scenario == "final-sample" && beliefClearRead {
            throw DriverFault("KEY_FOCUS_UNAVAILABLE")
        }
        return DriverFocusSnapshot(pid: 90, processStart: "9.9", window: nil)
    }, belief: { _, _ in
        if !beliefActive && !beliefEvents.isEmpty { beliefClearRead = true }
        return beliefActive
    }, makeEvent: { active in { _ in
        beliefEvents.append(active); beliefActive = active
        if !active {
            let row: DriverObject = ["gnt4Clear": true, "openCount": openedPaths.count, "beliefActive": beliefActive]
            var line = try JSONSerialization.data(withJSONObject: row); line.append(10); FileHandle.standardError.write(line)
        }
    } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { Thread.sleep(forTimeInterval: $0) },
    restore: { _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    frontmost: { DriverFocusSnapshot(pid: 90, processStart: "9.9", window: nil) }, personInputSince: { _ in scenario == "first-guard" }), trace: { row in
        var line = try! JSONSerialization.data(withJSONObject: row); line.append(10); FileHandle.standardError.write(line)
    })`);
    helper = replace(helper, 'perform: { node, action, _ in', 'perform: { node, action, request in');
    helper = replace(helper, 'menuCancelled = true\n            openedPaths.removeAll()', `
            if scenario == "wedged-cleanup" { Thread.sleep(forTimeInterval: 2) }
            menuCancelled = true
            openedPaths.removeAll()`);
    helper = replace(helper, 'presses.append(node.fake?["AXTitle"] as? String ?? "")', `
            if scenario != "final-sample" {
                try DriverMenuPress.run(deadline: request.deadline, check: { try request.check() }) { budget in
                    FileHandle.standardError.write(Data("gnt4-press-start\\n".utf8))
                    Thread.sleep(forTimeInterval: 0.55)
                }
            }
            presses.append(node.fake?["AXTitle"] as? String ?? "")`);
    helper = replace(helper, 'let semantic = DriverSemantic', `
if scenario == "recovery" {
    let rows = (data["menu"] as? DriverObject)?["children"] as? [DriverObject] ?? []
    if let index = rows.firstIndex(where: { $0["AXTitle"] as? String == "Format" }) {
        openedPaths.insert("7/menu/\\(index)"); publishMenuState()
    }
}
let semantic = DriverSemantic`);
    helper = replace(helper, 'return core.maps.values.flatMap { $0.elements.values }.first { $0.node.path == path }?.node', `
    if let mapped = core.maps.values.flatMap({ $0.elements.values }).first(where: { $0.node.path == path })?.node { return mapped }
    guard path.hasPrefix("7/menu"), var current = core.inventory.fixture?["menu"] as? DriverObject else { return nil }
    for component in path.dropFirst("7/menu".count).split(separator: "/") {
        guard let index = Int(component), let children = current["children"] as? [DriverObject], children.indices.contains(index) else { return nil }
        current = children[index]
    }
    return DriverNode(fake: current, path: path)`);
    // strip1m moved the fixture's closing brace to its own line.
    helper = replace(helper, 'try core.checkPersonBeforeInput(request)\n})',
      'try core.checkPersonBeforeInput(request)\n}, menuFocus: focus)');
    helper = replace(helper, '"retained": core.menuInspection.active(window, sequence: personSequence)',
      '"retained": core.menuInspection.active(window, sequence: personSequence), "beliefActive": beliefActive, "beliefEvents": beliefEvents, "openCount": openedPaths.count');
    helper = helper.slice(0, helper.indexOf('var previous = 0')) + `
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
`;
    const clientURL = new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url);
    const parentSource = replace(await readFile(clientURL, 'utf8'), 'for (const [key, record] of records)', 'for (const [key, record] of [])')
      .replace(/from (['\"])(\.[^'\"]+)\1/g, (_, q, path) => 'from ' + q + new URL(path, clientURL).href + q);
    const brokenParent = (await import('data:text/javascript;base64,' + Buffer.from(parentSource).toString('base64'))).createMacDriverClient;
    const mutations = [
      // strip1a deleted the menu press's own belief activation, its owned-menu cancellation and the separate Stop
      // cleanup budget, so the R1, cleanup100 and cancel mutants are gone.
      // ggconvC menu checkpoint (D83): the background X8 press now waits in the gate's own worker loop, which polls Stop
      // and the posting request's check every 5 ms and again at acceptance, in place of the legacy worker's poll (kept
      // for ungated targets). This fixture's slow press runs its own DriverMenuPress loop, so it cannot tell the two
      // apart; the gate poll's mutant and its queued-session replay are in tests/ggate-core.test.mjs (the
      // .gateMenuWaitStopped anchor and 'a full session failure while X8 is queued prevents its press').
      ['let end = min(deadline, start + 0.6)', 'let end = min(deadline, start + (menuMutant == "allowance" ? 0.1 : 0.6))'],
      ['try (cleanupIdentity ?? identity)(); try activationSend(deactivate, .deactivation)',
        'try (cleanupIdentity ?? identity)(); if menuMutant != "clear" { try activationSend(deactivate, .deactivation) }'],
      ['try access.release(menus[0], kAXCancelAction, cleanup)',
        'if menuMutant != "recoveryCancel" { try access.release(menus[0], kAXCancelAction, cleanup) }'],
      ['cleanupFailed: beliefCleanupFailed', 'cleanupFailed: menuMutant == "wording" ? unhealthy : beliefCleanupFailed'],
    ];
    const instrumented = original;
    // The gate's own reads must see the fixture's menu transitions.
    const launch = await buildMenuReplay(t, root, instrumented, body => liveMenuReplay(body, helper),
      process.env.GNT4_CONTROLS_ONLY === '1' ? [] : mutations);
    async function run(scenario, variant = '') {
      const data = recordedFixture(recording); data.scenario = scenario;
      data.displays = [data.windows[0].bounds];
      function prepare(node) {
        if (['AXMenuBarItem', 'AXMenuItem'].includes(node.AXRole)) node.actions = ['AXPress'];
        // A recorded menu row prints only "disabled" or "state unknown until opened"; one with neither was read enabled (ggconvC menu checkpoint: the gate reads this fixture's raw rows and needs the bit AppKit always reports).
        if (['AXMenuBarItem', 'AXMenuItem'].includes(node.AXRole) && node.AXEnabled === undefined) node.AXEnabled = true;
        node.children?.forEach(prepare);
      }
      prepare(data.menu);
      const clears = [], signals = [], children = [], records = [], cleanupBudgets = [];
      let stop, pressStarted, stopBegins = 0;
      const pressed = new Promise(resolve => { pressStarted = resolve; });
      const driver = (variant === 'parent' ? brokenParent : createMacDriverClient)({ platform: 'darwin', diagnostics() {},
        requiredMethods: ['ping', 'getAXState', 'inputGateState', 'click'],
        stopControl: { async begin(_, callback) { stop = callback; if (scenario === 'first-stop' && ++stopBegins === 2) callback(); return () => {}; } },
        prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
          const child = launch(nonce, variant === 'parent' ? '' : variant);
          children.push(child);
          const kill = child.kill.bind(child); child.kill = signal => { signals.push(signal); return kill(signal); };
          let stderr = '';
          child.stderr.on('data', bytes => {
            stderr += bytes;
            const lines = stderr.split('\n'); stderr = lines.pop();
            for (const line of lines) {
              if (line === 'gnt4-press-start') pressStarted();
              try { const row = JSON.parse(line); if (row.gnt4Clear) clears.push(row); if (row.event === "menu-belief-recovery") records.push(row); if (row.cleanupBudget) cleanupBudgets.push(row.cleanupBudget); } catch {}
            }
          });
          child.stdin.write(JSON.stringify(data) + '\n'); return child;
        } }) });
      try {
        await prepareMacInputRegistrar(driver, info.build);
        let current = await driver.request('getAXState', binding);
        const title = Number(/^\t(\d+) Format(?:,|$)/m.exec(current.text)[1]);
        // D157 strip: the click returns sent-unverified with no post-read, so the menu read names the read before the
        // click, as mac-safety does for an opened menu.
        const before = current;
        await driver.request('click', { ...binding, readId: current.readId, args: [title], personToken: (await driver.request('personState', binding)).token }, { beforeInput: async () => {} });
        current = await driver.request('getAXState', { ...binding, menuReadId: before.readId });
        const number = Number(current.text.split('\n').find(line => / menu item .*Table…/.test(line)).trimStart().split(' ')[0]);
        const action = driver.request('click', { ...binding, readId: current.readId, args: [number], personToken: (await driver.request('personState', binding)).token }, { beforeInput: async () => {} });
        // Attach immediately so a malformed mutant's early refusal is observed.
        const outcome = action.then(result => ({ result }), error => ({ error }));
        if (['slow', 'stop', 'wedged-cleanup'].includes(scenario)) {
          await Promise.race([pressed, outcome.then(value => { throw value.error ?? Error('press never began'); })]);
        }
        let elapsed;
        if (['stop', 'wedged-cleanup'].includes(scenario)) {
          const began = performance.now(); stop();
          const value = await outcome; elapsed = performance.now() - began;
          assert.ok(elapsed < 1500, 'Stop completes despite scheduling delay ms=' + elapsed);
          assert.equal(value.error?.code, 'USER_STOPPED');
          // D157 strip (strip1a): the menu press no longer activates a focus belief of its own, so there is no belief
          // clear record, belief-unconfirmed flag or next-helper belief recovery to check. Stop still halts the press.
          if (scenario === 'stop') assert.equal(value.error.menuBeliefUnconfirmed, undefined);
          else assert.equal(value.error.stopHelperRetired, true);
          t.diagnostic('scenario=' + scenario + ' stopMs=' + elapsed.toFixed(3));
        } else {
          const value = await outcome;
          if (scenario === 'first-stop') {
            assert.ok(value.error, 'Stop before the press refuses');
            assert.ok(!records.some(row => row.state === 'begin'), 'R1 no begin before activation post');
          } else {
            if (value.error) throw value.error;
            assert.equal(value.result.semantics, 'menu-accessibility');
            const stats = await driver.request('fixtureStats');
            assert.deepEqual(stats.presses, ['Table…']);
          }
        }
      } finally { await driver.close(); }
    }
    // strip1a: the secure, held, first-guard and final-sample scenarios tested the menu press's own belief activation
    // guards and its final belief sample, which are gone.
    for (const scenario of ['slow', 'stop', 'wedged-cleanup', 'first-stop'])
      await t.test(scenario, () => run(scenario));
    if (process.env.GNT4_CONTROLS_ONLY === '1') return;
    // strip1a: the clear, wording, parent and recoveryCancel mutants broke the deleted belief cleanup and recovery.
    for (const [variant, scenario] of [['allowance', 'slow']]) {
      await t.test('kills ' + variant, async () => {
        await assert.rejects(run(scenario, variant), error => {
          if (['parent', 'recoveryCancel'].includes(variant)) assert.equal(error.code, 'KEY_FOCUS_UNAVAILABLE');
          else if (variant === 'allowance') assert.equal(error.code, 'ACTION_UNCONFIRMED');
          else {
            assert.equal(error.code, 'ERR_ASSERTION');
            if (variant === 'R1') assert.match(error.message, /R1 no begin/);
            else if (variant === 'cancel') {
              assert.deepEqual(error.actual, { gnt4Clear: true, openCount: 1, beliefActive: false });
              assert.deepEqual(error.expected, { gnt4Clear: true, openCount: 0, beliefActive: false });
            }
            else if (variant === 'cleanup100') assert.match(error.message, /Stop cleanup deadline receives exactly 100 ms/);
            else if (variant === 'wording') assert.equal(error.operator, 'doesNotMatch');
            else assert.ok(error.message.startsWith(variant === 'parent'
              ? 'next helper clears prior belief' : 'cooperative cleanup is confirmed before retirement'), error.message);
          }
          return true;
        });
        t.diagnostic('killed=' + variant + ' scenario=' + scenario);
      });
    }
  });
