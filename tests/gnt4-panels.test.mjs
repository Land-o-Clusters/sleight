import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createCua } from '../plugins/sleight/lib/repl/cua.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// Compare the whole lane, including local edits, from its fork even when
// integration advances. A published integration compares to its predecessor.
function panelTimingNeeded(git = args => execFileSync('/usr/bin/git', args, {
  cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'],
})) {
  try {
    const base = git(['for-each-ref', '--no-contains=HEAD', '--sort=-version:refname', '--count=1',
      '--format=%(objectname)', 'refs/remotes/private/codex/gint[0-9]*']).trim();
    if (!base) return true;
    const tracked = git(['diff', '--merge-base', '--no-renames', '--name-only', '-z', base, '--', 'plugins/sleight/lib']);
    const added = git(['ls-files', '--others', '--exclude-standard', '-z', '--', 'plugins/sleight/lib']);
    return (tracked + added).split('\0').some(path =>
      /^plugins\/sleight\/lib\/(?:mac-safety|driver-client|repl\/(?:cua|intent-verbs)|mac-driver\/(?:client|protocol|surfaces|diff))\.mjs$/.test(path) ||
      /^plugins\/sleight\/lib\/mac-driver\/native\/Driver(?:Core|Protocol|Inventory|AppWindow|WindowCensus|Tools|Pointer|Semantic|Gate|GatePointer|GatePlacement|GateWindow|Sheet|Popup|Settle|Tree|Binding)\.swift$/.test(path) ||
      /(?:click|panel).*\.(?:swift|mjs)$/i.test(path));
  } catch {
    return true; // Missing history or an unreadable change list cannot justify a skip.
  }
}

test('P1 times click and panel changes, including local files, and skips unrelated edits', () => {
  const decide = (tracked, added = '') => panelTimingNeeded(args => {
    if (args[0] === 'for-each-ref' && args.includes('--no-contains=HEAD')) return 'a'.repeat(40) + '\n';
    if (args[0] === 'diff' && args.includes('--merge-base')) return tracked + '\0';
    if (args[0] === 'ls-files') return added + '\0';
    throw Error('unexpected Git command');
  });
  const native = 'plugins/sleight/lib/mac-driver/native/';
  for (const file of ['DriverProtocol', 'DriverCore', 'DriverInventory', 'DriverAppWindow', 'DriverPointer', 'DriverSemantic', 'DriverTools'])
    assert.equal(decide(native + file + '.swift'), true, file);
  assert.equal(decide('plugins/sleight/lib/repl/cua.mjs'), true);
  assert.equal(decide('', native + 'DriverPanel.swift'), true);
  assert.equal(decide(native + 'DriverKeyboard.swift'), false);
  assert.equal(decide(''), false);
  assert.equal(panelTimingNeeded(() => ''), true);
  assert.equal(panelTimingNeeded(() => { throw Error('history unavailable'); }), true);
});

const recorded = JSON.parse(await readFile(new URL('./fixtures/gnt4-textedit-window.json', import.meta.url)));
test('private dialog wait trace includes only call, tries, duration and result', () => {
  const row = { event: 'dialog-wait', version: 1, call: 59, tries: 3, ms: 165, end: 'identified' };
  const parse = extra => refusalDiagnostic(JSON.stringify({ ...row, ...extra }));
  assert.deepEqual(parse({ title: 'private' }), row);
  assert.deepEqual(parse({ tries: 12 }), { ...row, tries: 12 });
  for (const end of ['gone', 'limit', 'stop', 'person', 'unavailable']) assert.deepEqual(parse({ end }), { ...row, end });
  for (const bad of [{ tries: -1 }, { tries: 13 }, { ms: -1 }, { end: 'private' }]) assert.equal(parse(bad), undefined);
});
const tree = await readFile(new URL('./fixtures/gmb1-textedit-format.txt', import.meta.url), 'utf8');
// CG keys below project the recorded WindowServer metadata, without adding an
// AXWindowNumber. Panel title, frame, layer and subrole are explicit variations
// of that recorded window, not a claim to have recorded a live Table panel.
function fixture(layer, subrole, orderedOut = false) {
  const source = recordedFixture(tree), doc = structuredClone(recorded.window);
  const panel = { ...doc, windowId: String(Number(doc.windowId) + 1), title: 'Table', layer,
    bounds: { ...doc.bounds, x: doc.bounds.x + doc.bounds.width + 10, width: 280, height: 220 } };
  const own = { ...panel, windowId: String(Number(panel.windowId) + 3), pid: 9998, bundleId: 'test.own', title: 'Consent' };
  const foreign = { ...panel, windowId: String(Number(panel.windowId) + 1), pid: 9999, bundleId: 'test.other', title: 'Other app' };
  const cg = window => ({ kCGWindowNumber: Number(window.windowId), kCGWindowOwnerPID: window.pid,
    kCGWindowLayer: window.layer, kCGWindowName: window.title, kCGWindowIsOnscreen: window.onScreen,
    kCGWindowBounds: { X: window.bounds.x, Y: window.bounds.y, Width: window.bounds.width, Height: window.bounds.height } });
  const root = window => ({ ...structuredClone(source.trees['7']), pid: window.pid, frame: window.bounds,
    AXTitle: window.title, AXSubrole: window === doc ? 'AXStandardWindow' : subrole, AXFullScreen: false,
    AXMinimized: false, children: [] });
  const button = { ...structuredClone(source.trees['7'].children.find(node => node.AXRole === 'AXButton')),
    pid: doc.pid, frame: { ...doc.bounds, width: 20, height: 20 } };
  const docRoot = root(doc); docRoot.children = [button];
  const panelRoot = root(panel); panelRoot.children = [button];
  return { apps: [{ ...source.apps[0], id: doc.bundleId, pid: doc.pid, processStart: doc.processStart,
    name: doc.app, hidden: false }, { id: foreign.bundleId, name: 'Other', pid: foreign.pid, processStart: foreign.processStart, hidden: false }, { id: own.bundleId, name: 'consent-host', path: '/fixture/consent-host', pid: own.pid, processStart: own.processStart }],
    windows: [doc], trees: { [doc.windowId]: docRoot, [panel.windowId]: panelRoot, [foreign.windowId]: root(foreign) },
    // Title and bounds are the fallback identity witnesses; no invented number.
    axWindows: [docRoot], inventoryCGWindows: [cg(doc), ...orderedOut ? [{ ...cg(panel), kCGWindowIsOnscreen: false }] : []],
    afterAX: [docRoot, panelRoot, root(foreign)], afterCG: [cg(doc), cg(panel), cg(foreign), cg(own), { ...cg(own), kCGWindowNumber: Number(own.windowId) + 1, kCGWindowLayer: 8 }],
    localTools: { frontPID: 8888, cg: [cg(doc), cg(panel)], apps: [{ appId: doc.bundleId, name: doc.app, pid: doc.pid,
      active: false, tree: { AXWindows: [{ AXRole: 'AXWindow', AXSubrole: subrole, AXTitle: 'Table',
        AXPosition: [panel.bounds.x, panel.bounds.y], AXSize: [panel.bounds.width, panel.bounds.height], mainStatus: -1, raiseStatus: -1 }] } }] },
    displays: [{ x: 0, y: 0, width: 4000, height: 2000 }], doc, panel };
}

test('GNT4 titles preserve the window id, remove controls and stay bounded', async () => {
  const output = [], window = recorded.window;
  const cua = createCua({ platform: 'darwin', write: value => output.push(value), emitImage() {},
    request: async () => ({ window, readId: 1, text: 'Window: "Fixture", App: TextEdit.\n0 standard window Fixture',
      newWindows: [{ title: '<id>', windowId: '99' }, { title: '\u001b' + 'X'.repeat(400) + '\n', windowId: '100' }] }) });
  const app = await cua.getApp(window.bundleId);
  await app.click(0);
  assert.ok(output.includes('New app window: "<id>", windowId=99.'), 'title and window id survive independently');
  assert.ok(output.includes('New app window: ' + JSON.stringify('X'.repeat(256)) + ', windowId=100.'), 'titles are stripped and capped');
});

test('an open dialog is told once, by one line, until a later list no longer has it', async () => {
  const output = [], window = recorded.window, dialog = { windowId: '99', title: '<id>\u001b', buttons: ['OK', 'X'.repeat(60), 7] };
  let reply = {};
  const cua = createCua({ platform: 'darwin', write: value => output.push(value), emitImage() {},
    request: async (method, { windowId } = {}) => ({ window: windowId === '99' ? { ...window, windowId } : window, readId: 1, text: 'Window: "Fixture", App: TextEdit.\n0 standard window Fixture', ...reply }) });
  const app = await cua.getApp(window.bundleId), line = `This app showed a dialog (id 99) with title "<id>". Its parent is unknown. It may block input to window ${window.windowId}. To read its message and numbered buttons without answering, run await cua.getApp({ windowId: "99" }).`;
  const said = async (next, act = () => app.click(0)) => { reply = next; const from = output.length; const result = await act(); assert.equal(result?.openDialogs, undefined);
    return output.slice(from).filter(item => /showed a dialog|New app window|appeared/.test(String(item))); };
  const both = { openDialogs: [dialog], newWindows: [{ title: 'Table', windowId: '99' }, { title: 'Plain', windowId: '100' }] };
  assert.deepEqual(await said(both), [line, 'New app window: "Plain", windowId=100.'], 'the dialog has one line, the other window keeps its own');
  assert.deepEqual(await said(both), ['New app window: "Plain", windowId=100.']);
  assert.deepEqual(await said({}), [], 'a reply without a list forgets nothing');
  assert.deepEqual(await said({ openDialogs: [dialog] }, () => cua.getApp(window.bundleId)), []);
  assert.deepEqual(await said({ openDialogs: [] }), []);
  assert.deepEqual(await said({ openDialogs: [dialog] }, () => cua.getApp(window.bundleId)), [line], 'getApp prints it too, and the same ID back again is news');
});

test('an untitled dialog has its own read, separate from the document and from answering', async () => {
  const output = [], calls = [], doc = recorded.window, dialog = { windowId: '99', title: '' };
  const message = '0 dialog\n\t1 text Two changes made\n\t2 button OK';
  const cua = createCua({ platform: 'darwin', write: value => output.push(value), emitImage() {},
    request: async (method, { selector }) => {
      calls.push([method, selector]);
      return { window: selector?.windowId === '99' ? { ...doc, ...dialog } : doc, readId: calls.length,
        text: selector?.windowId === '99' ? message : '0 standard window Draft', openDialogs: [dialog] };
    } });
  await cua.getApp(doc.bundleId);
  const line = `This app showed a dialog (id 99) with no title. Its parent is unknown. It may block input to window ${doc.windowId}. To read its message and numbered buttons without answering, run await cua.getApp({ windowId: "99" }).`;
  assert.ok(output.includes(line), output.join('\n'));
  assert.ok(!output.includes(message));
  await cua.getApp({ windowId: '99' });
  assert.ok(output.includes(message));
  assert.equal(output.filter(item => item === line).length, 1);
  assert.deepEqual(calls, [['getApp', doc.bundleId], ['getApp', { windowId: '99' }]]);
});

test('printing a click after a dialog closes does not duplicate the receipt', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest(method, _, window) {
    if (method === 'click') return { window, delivery: 'sent-unverified', openDialogs: [] };
  } });
  const { result } = await f.call('js', { code: 'var app = await cua.getApp("TextEdit"); nodeRepl.write(await app.click(1));' });
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /click 1 sent/);
  assert.doesNotMatch(plain(result), /"delivery"|openDialogs/);
});

test('GNT4 panel inventory, explicit acquisition, input and new-window results',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gnt4-panels-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverSource(), info = macDriverBuildInfo(original), binaries = new Map();
    const mutations = {
      // The old rules: what is open at the next look counts as known, and a look that was reported uses the dialog up.
      seenIsKnown: ['watch.known.formIntersection(rows.keys)', 'watch.known = Set(rows.keys)'],
      usedUp: ['watch.listed = watch.listed || !open.isEmpty', 'watch.known.formUnion(watch.kinds.keys); watch.kinds = [:]; watch.listed = watch.listed || !open.isEmpty'],
      retainBaseline: ['if sinceLastAction { windowBaseline = nil }', 'if false { windowBaseline = nil }'],
      P1: ['func finishBrowserAction(_ result: inout DriverObject) {\n',
        'func finishBrowserAction(_ result: inout DriverObject) {\n                    try? request.pause(0.12)\n'],
      nonMainPanel: ['let floating = target.text("AXRole") == "AXWindow" && cgTarget?.layer != 0', 'let floating = false && cgTarget?.layer != 0'],
      selection: ['guard driverWindowLayer($0.layer), let b = $0.bounds', 'guard $0.layer == 0, let b = $0.bounds'],
      inventory: ['id > 0, driverWindowLayer(row.layer),', 'id > 0, row.layer == 0,'],
      visibility: ['validWindowID(id), before.windows[id] != true,', 'validWindowID(id), false,'],
      announce: ['if !notices.isEmpty {', 'if false {'],
      owner: ['let uniqueNew = candidates.filter { !$0.shownAgain }.count == 1',
        'let uniqueNew = false'],
    };
    async function binary(variant = '') {
      if (binaries.has(variant)) return binaries.get(variant);
      let source = original.replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
      const historical = ['gnt3', 'gkb1d'].includes(variant);
      if (historical) {
        const revision = variant === 'gkb1d' ? '9f3c3af610390041a656085697c5329552093749' : 'a5d1c9dd';
        const directory = 'plugins/sleight/lib/mac-driver/native/';
        const names = execFileSync('/usr/bin/git', ['ls-tree', '--name-only', revision, directory],
          { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim().split('\n').filter(name => /Driver[A-Za-z0-9]*\.swift$/.test(name)).sort();
        assert.ok(names.length > 10, 'gnt3 source is present');
        const main = directory + 'DriverMain.swift';
        source = original.slice(0, original.indexOf('// Source:')) + [...names.filter(name => name !== main), main].map(name =>
          execFileSync('/usr/bin/git', ['show', revision + ':' + name], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })).join('\n');
        source = source.replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
      } else if (variant) {
        const [from, to] = mutations[variant]; assert.equal(source.split(from).length, 2, 'unique anchor');
        source = source.replace(from, to);
      }
      source = source.replaceAll('core.reportOpenDialogs(request, result: &result)',
        'core.reportOpenDialogs(core.inventory.fixture?["tight"] == nil ? request : DriverRequest(copying: request, method: request.operation, params: request.params, reserving: request.remaining - 0.05), result: &result)');
      // Keep the live target available to recheck while the last full inventory is empty.
      if (!historical) source = source.replace('let rows = polls == 0 ?', 'let rows = polls == 0 || fixture["liveTarget"] != nil ?');
      const state = historical ? 'func state() -> DriverObject {' : 'func state(appsOnly: Bool = false) -> DriverObject {';
      assert.equal(source.split(state).length, 2, 'unique inventory census hook');
      const count = historical ? 'censusCalls += 1' : 'if !appsOnly { censusCalls += 1 }';
      source = source.replace('final class DriverInventory {', 'final class DriverInventory {\n    var censusCalls = 0')
        .replace(state, state + '\n        ' + count);
      if (!variant) {
        // Publish the settled fixture only on a fresh window list, never on a reused snapshot.
        source = source.replace('guard knownProcessStart(pid_t(pid)) == start else { return nil }\n        let rows: [DriverObject]', `
        if snapshot == nil, var f = fixture, let key = f.removeValue(forKey: "nextList") as? String,
           let next = (f["states"] as? DriverObject)?[key] as? DriverObject {
            f["inventoryCGWindows"] = next["cg"]; f["axWindows"] = next["ax"]; f["dialogHits"] = next["hits"]
            fixture = f
        }
        $&`).replace('core.observeNewWindows(request, result: &result, sinceLastAction: true)', `
            if core.inventory.fixture?["stopDuringRead"] != nil {
                let stopAt = ProcessInfo.processInfo.systemUptime + 0.075
                core.inventory.stopAt = stopAt
                let previous = request.stopCheck
                request.stopCheck = {
                    try previous?()
                    if ProcessInfo.processInfo.systemUptime >= stopAt {
                        throw DriverFault("USER_STOPPED")
                    }
                }
            }
            if request.operation == "getScreenshot", request.stopCheck == nil,
               core.inventory.fixture?["releaseDuringWait"] != nil {
                core.inventory.waitStop = (userStop, nonce)
            }
            $&`).replace('private func stopLocked() {', `var fixtureStopAt: Double?
        $&
            fixtureStopAt = ProcessInfo.processInfo.systemUptime`).replace('var censusCalls = 0', `$&
        var waitStop: (DriverUserStop, String)?
        var stopAt: Double?
        var stopToWrite = -1.0
        var releaseElapsed = -1.0`).replace('scan.walkDeadline = until', `$&
        // A software release without a request ticket or a physical input.
        if let (stop, nonce) = inventory.waitStop {
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.005) {
                _ = try? stop.receive(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "control": "release"], nonce: nonce)
            }
        }
        defer {
            if let (stop, _) = inventory.waitStop, stop.stopped { inventory.stopAt = stop.fixtureStopAt }
            if let stopAt = inventory.stopAt {
                inventory.releaseElapsed = (ProcessInfo.processInfo.systemUptime - stopAt) * 1000
            }
        }`);
      }
      // The production entrypoint, inventory, identity and action wrapper stay
      // real. Replace only the input delivery boundary with an inert opener.
      source = source.replace('    runtime.install(driverRegistrars)', `    runtime.install(driverRegistrars)
    runtime.register(method: "fixtureShow") { request, core in
        var fixture = core.inventory.fixture!
        let state = (fixture["states"] as! DriverObject)[(request.params["args"] as! [String])[0]] as! DriverObject
        fixture["tight"] = state["tight"]
        fixture["nextList"] = state["nextList"]
        fixture["stopDuringRead"] = state["stopDuringRead"]
        fixture["releaseDuringWait"] = state["releaseDuringWait"]
        fixture["axFocusedRoot"] = state["sheet"]
        fixture["dialogHits"] = state["hits"]
        fixture["moveOnCheck"] = state["moveOnCheck"]
        fixture["liveTarget"] = state["liveTarget"]
        // A click publishes the after state, so it stays what is open now.
        for (key, value) in ["inventoryCGWindows": state["cg"], "afterCG": state["cg"], "axWindows": state["ax"], "afterAX": state["ax"]] { fixture[key] = value }
        core.inventory.fixture = fixture
        // A live recheck asks the window server. A fixture's looks in the last census.
        _ = core.inventory.state()
        return [:]
    }
    // What a look costs on a real window server: one list of the windows on screen, and the process start.
    runtime.register(method: "fixtureListCost") { _, _ in
        let began = ProcessInfo.processInfo.systemUptime
        var rows = 0
        for _ in 0..<50 {
            _ = driverStart(getpid())
            rows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [DriverObject])?.count ?? -1
        }
        return ["listMs": (ProcessInfo.processInfo.systemUptime - began) * 20, "windows": rows]
    }
    for method in ["setValue", "scroll"] {
        runtime.registerAction(method: method) { request, core in
            let bound = try core.boundWindow(request.params, request: request)
            if (request.params["args"] as? [Any])?.last as? String == "pause" {
                var pause = DriverPersonPause("Fixture person pause.")
                pause.disposition = ["window": bound.window, "delivery": "not-sent", "retry": "safe"]
                throw pause
            }
            try request.admitInput()
            return ["window": bound.window, "delivery": "sent-unverified", "retry": "read-first"]
        }
    }
    runtime.register(method: "fixtureCensus") { _, core in ["calls": core.inventory.censusCalls] }
    runtime.register(method: "fixtureBeforeClick") { _, core in
        var fixture = core.inventory.fixture!
        fixture["inventoryCGWindows"] = fixture["afterCG"]; fixture["axWindows"] = fixture["afterAX"]
        core.inventory.fixture = fixture
        return ["missingSnapshot": core.inventory.browserWindowSnapshot("4294967295", start: "missing") == nil]
    }
    runtime.register(method: "fixtureClickCost") { request, core in
        var censusMs = 0.0, bindMs = 0.0
        for _ in 0..<50 {
            var began = ProcessInfo.processInfo.systemUptime
            _ = core.inventory.state()
            censusMs += (ProcessInfo.processInfo.systemUptime - began) * 1000
            began = ProcessInfo.processInfo.systemUptime
            _ = try core.boundWindow(request.params, request: request)
            bindMs += (ProcessInfo.processInfo.systemUptime - began) * 1000
        }
        return ["samples": 50, "censusMs": censusMs / 50, "bindMs": bindMs / 50]
    }
    runtime.register(method: "settle") { request, _ in
        try request.pause(0.04)
        return ["settled": true, "reason": "quiet"]
    }
    runtime.registerAction(method: "click") { request, core in
        if driverInteger((request.params["args"] as? [Any])?.first) == 99 { throw DriverFault("STALE_ELEMENT") }
        let bound = try core.boundWindow(request.params, request: request)
        try request.admitInput()
        ${['gnt3', 'gkb1d'].includes(variant) ? '' : 'request.recordBrowserPost()'}
        ${historical ? '' : 'if bound.window["dialogHost"] != nil { try core.verifyDesktopInput(.ordinary(bound, nil), request: request) }'}
        if let fault = core.inventory.fixture?["probeFault"] as? String {
            request.stopCheck = { throw DriverFault(fault) }
        }
        var fixture = core.inventory.fixture!
        let after = fixture
        // Layer and subrole coverage needs a panel present after input, not a timer race.
        // Explicit delay fixtures retain the no-wait and late-read coverage below.
        let publish = {
            var changed = after
            changed["inventoryCGWindows"] = after["afterCG"]; changed["axWindows"] = after["afterAX"]
            core.inventory.fixture = changed
        }
        if let delay = fixture["panelDelayMs"] as? Double, delay > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + delay / 1000) { publish() }
        } else { publish() }
        return ["window": bound.window, "delivery": "sent-unverified", "retry": "read-first", "semantics": "menu-accessibility"]
    }`);
      if (historical) source = source.replace('core.inventory.browserWindowSnapshot("4294967295", start: "missing") == nil', 'true');
      // Change both CG frames and the AX frame between selection and the target-only check.
      if (!variant) source = source.replace('    func recheck(_ window: DriverObject, advanceSnapshots: Bool = true) throws -> DriverObject {', `$&
        if window["dialogHost"] != nil, var f = fixture, let next = f.removeValue(forKey: "moveOnCheck") as? DriverObject {
            f["inventoryCGWindows"] = next["cg"]; f["axWindows"] = next["ax"]; fixture = f; _ = state()
        }`);
      // Keep the production crop. Substitute a 2x monochrome window for ScreenCaptureKit.
      if (!variant) {
        source = source.replace('["calls": core.inventory.censusCalls]',
          '["calls": core.inventory.censusCalls, "releaseMs": core.inventory.releaseElapsed, "replyMs": core.inventory.stopToWrite]')
          .replace('else { bytes.append(10); FileHandle.standardOutput.write(bytes) }', `$&
            if let at = core.inventory.stopAt, core.inventory.stopToWrite < 0 {
                core.inventory.stopToWrite = (ProcessInfo.processInfo.systemUptime - at) * 1000
            }`);
        const start = source.indexOf('        let window = try find(source, request: request)');
        const end = source.indexOf('            let area = target.bounds.offsetBy', start);
        assert.ok(start > 0 && end > start);
        source = source.slice(0, start) + `
        let scale = 2.0, width = Int(source.bounds.width * scale), height = Int(source.bounds.height * scale)
        let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
        // The inner CG row is black. Its visible host is ten IDs later. A direct capture has no host.
        let visible = target.window["dialogHost"] == nil ? target.id : target.id + 10
        c.setFillColor(gray: source.id == visible ? 1 : 0, alpha: 1)
        let inset = CGFloat(width - Int(target.bounds.width * scale)) / 2
        c.fill(CGRect(x: 0, y: 0, width: width, height: height).insetBy(dx: inset, dy: inset))
        do {
            let image = c.makeImage()!
` + source.slice(end);
        source = source.replace('func preflight() -> Bool { CGPreflightScreenCaptureAccess() }', 'func preflight() -> Bool { true }')
          .replace('runtime.install(driverRegistrars)', 'runtime.install(driverRegistrars)\n    runtime.registerCapture(backend: DriverWindowCaptureBackend())')
          .replace('return DriverCapturedImage(image: result, target: target)', `
            let check = CGContext(data: nil, width: result.width, height: result.height, bitsPerComponent: 8,
                                  bytesPerRow: result.width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
            check.draw(result, in: CGRect(x: 0, y: 0, width: result.width, height: result.height))
            guard result.width == Int(target.bounds.width * scale), result.height == Int(target.bounds.height * scale),
                  UnsafeBufferPointer(start: check.data!.assumingMemoryBound(to: UInt8.self), count: result.width * result.height).allSatisfy({ $0 == 255 })
            else { throw DriverFault("CAPTURE_UNAVAILABLE", "wrong crop") }
            $&`);
      }
      const path = join(root, (variant || 'control') + '.swift'), output = join(root, variant || 'control');
      await writeFile(path, source);
      const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', output],
        { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(built.status, 0, built.stderr);
      t.diagnostic('variant=' + (variant || 'control') + ' bytes=' + (await stat(output)).size);
      binaries.set(variant, output); return output;
    }
    async function panelDriver(data, variant = '', requiredMethods) {
      const file = join(root, 'fixture.json'), executable = await binary(variant);
      await writeFile(file, JSON.stringify(data));
      return createMacDriverClient({ platform: 'darwin', diagnostics() {}, requiredMethods,
        prepare: async () => ({ status: 'ready', build: info.build,
          spawn: ({ nonce }) => spawn(executable, ['--fixture', file], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
    }
    async function withPanel(data, variant, inspect) {
      const driver = await panelDriver(data, variant), output = [];
      let safety, approvals = 0;
      try {
        const inputRegistrar = await prepareMacInputRegistrar(driver, info.build);
        safety = createMacSafety({ driver, inputRegistrar,
          lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => { approvals++; return true; },
          policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 8888, path: '/fixture/host' }],
          permissions: { app() {}, page() {}, sitesLimited: () => false } });
        safety.setPolicy({ checkPause() {}, beforeAction: action => ({ args: action.args, personToken: action.personToken }) });
        const cua = createCua({ platform: 'darwin', request: async (...args) => {
          const reply = await safety.request(...args);
          if (reply?.capture?.encodeMs != null) t.diagnostic('capture window=' + reply.window.windowId + ' elapsedMs=' + reply.elapsedMs + ' encodeMs=' + reply.capture.encodeMs);
          return reply;
        }, write: value => output.push(value), emitImage() {} });
        return await inspect({ cua, driver, output, safety, approvals: () => approvals });
      } finally { await safety?.close(); await driver.close(); }
    }
    async function run(layer, subrole, variant = '', stale = false, dedicated = false) {
      const data = fixture(layer, subrole);
      return withPanel(data, variant, async ({ cua, driver, output, safety, approvals }) => {
        if (dedicated) await safety.selectWindow({ target: { appId: data.doc.bundleId },
          identity: { pid: data.doc.pid, processStart: data.doc.processStart, windowNumber: Number(data.doc.windowId) } });
        const app = await cua.getApp(data.doc.bundleId);
        if (stale) {
          const snapshot = await driver.request('fixtureBeforeClick');
          assert.equal(snapshot.missingSnapshot, true, 'an absent target has no baseline');
        }
        const began = performance.now();
        const result = await app.click(1);
        t.diagnostic("panel clickMs=" + (performance.now() - began).toFixed(3));
        // Isolate the input guard mutant: its old rule also suppresses the
        // announcement while the action wrapper verifies the new panel.
        if (stale) assert.equal(result.newWindows, undefined, 'fresh before-click census excludes windows opened by earlier input');
        else if (variant !== 'space') {
          assert.deepEqual(result.newWindows?.map(({ windowId, title, attributed, shownAgain }) => ({ windowId, title, attributed, shownAgain })),
            [{ windowId: data.panel.windowId, title: 'Table', attributed: true, shownAgain: false }], 'only the approved app panel is announced');
          assert.ok(output.some(line => typeof line === 'string' && line.includes('"Table"') && line.includes('id ' + data.panel.windowId)), 'model sees new panel id');
        }
        if (dedicated) {
          await assert.rejects(safety.inputForWindows([data.doc], () => {
            throw Object.assign(Error('person took over the opener'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent' });
          }), { code: 'PERSON_TOOK_OVER' });
          const followed = await safety.request('getApp', { selector: { windowId: data.panel.windowId } });
          assert.equal(followed.window.windowId, data.panel.windowId);
          assert.notEqual(followed.readId, result.readId);
          return;
        }
        const panel = await cua.getApp({ windowId: data.panel.windowId });
        assert.match(await panel.getAXState(), /Table/);
        await panel.click(1); // proves the nonzero panel layer passes input Space admission
        const selection = await driver.request('localTool', { args: ['select-window.js', { app: data.doc.bundleId, title: 'Table', windowNumber: Number(data.panel.windowId) }] });
        assert.equal(selection.ok, true, 'panel selection is confirmed: ' + JSON.stringify(selection));
        assert.equal(String(selection.identity.windowNumber), data.panel.windowId);
        await safety.selectWindow({ target: { appId: data.doc.bundleId },
          identity: { pid: data.doc.pid, processStart: data.doc.processStart, windowNumber: Number(data.panel.windowId) } });
        const selected = await safety.request('getApp', { selector: data.doc.bundleId });
        assert.equal(selected.window.windowId, data.panel.windowId, 'selected panel is retained');
        assert.equal(approvals(), 1, 'same app approval is reused');
        assert.ok(!output.some(line => typeof line === 'string' && line.includes('Other app')));
        const cost = await driver.request('fixtureClickCost', { windowId: data.panel.windowId, processStart: data.panel.processStart });
        t.diagnostic('inertClickCost=' + JSON.stringify(cost));
        const inventory = await driver.request('getState');
        assert.ok(!inventory.windows.some(row => row.pid === 9998), 'own consent-host panels at levels 3 and 8 are excluded');
        const foreignPanel = await cua.getApp({ windowId: String(Number(data.panel.windowId) + 1) });
        assert.ok(foreignPanel);
        assert.equal(approvals(), 2, 'foreign panel requires its own app approval');
      });
    }
    for (const [layer, subrole] of [[3, 'AXFloatingWindow'], [3, 'AXSystemFloatingWindow'], [8, 'AXDialog'], [19, 'AXStandardWindow']])
      await t.test('layer=' + layer + ' subrole=' + subrole, () => run(layer, subrole));
    await t.test('GBF1 case 17 reports the opener interruption and follows a fresh popup read', async () => {
      await run(3, 'AXFloatingWindow', '', false, true);
    });
    await t.test('stale inventory and absent baseline announce nothing', () => run(3, 'AXFloatingWindow', '', true));
    for (const fault of ['USER_STOPPED', 'DEADLINE_EXCEEDED']) await t.test('probe ' + fault + ' retains delivery', async () => {
      const data = fixture(3, 'AXFloatingWindow'); data.probeFault = fault;
      const driver = await panelDriver(data);
      try {
        const read = await driver.request('getAXState', { windowId: data.doc.windowId, processStart: data.doc.processStart });
        await assert.rejects(driver.request('click', { windowId: data.doc.windowId, processStart: data.doc.processStart, readId: read.readId, args: [1] }),
          error => { assert.equal(error.code, fault); assert.equal(error.delivery, 'unknown'); return true; });
      } finally { await driver.close(); }
    });

    await t.test('P1 late panel is named on the next read without extra click waiting', async () => {
      const data = fixture(3, 'AXFloatingWindow'); data.panelDelayMs = 120;
      const driver = await panelDriver(data), output = [];
      try {
        const cua = createCua({ platform: 'darwin', request: (...args) => driver.request(...args), write: value => output.push(value), emitImage() {} });
        const app = await cua.getApp(data.doc.bundleId);
        const clicked = await app.click(1);
        assert.equal(clicked.newWindows, undefined, 'late panel does not delay click');
        await new Promise(resolve => setTimeout(resolve, 140));
        await app.getAXState();
        assert.ok(output.some(line => String(line).startsWith('Window "Table" (id ' + data.panel.windowId + ') appeared ')), 'late panel named in next app result');
        const before = output.length; await app.getAXState();
        assert.equal(output.slice(before).filter(row => String(row).startsWith('Window "Table"')).length, 0, 'notice appears once');
      } finally { await driver.close(); }
    });
    // Alerts of an app, as Word shows one after Replace All (2026-12-26): a window of its own with an empty title and one button.
    async function alerts(steps, variant = '') {
      const data = fixture(8, 'AXDialog'), [docCG] = data.inventoryCGWindows, [docRoot] = data.axWindows, button = docRoot.children[0];
      const foreign = data.afterAX[2], foreignCG = data.afterCG[2];
      foreign.children = [{ ...button, pid: foreign.pid }];
      const open = (number, name, subrole, title, layer) => { const frame = { x: 100 * number, y: 40, width: 260, height: 120 + number };
        return { cg: { ...docCG, kCGWindowNumber: Number(data.doc.windowId) + number, kCGWindowLayer: layer, kCGWindowName: title,
          kCGWindowBounds: { X: frame.x, Y: frame.y, Width: frame.width, Height: frame.height } },
        ax: { ...docRoot, AXTitle: title, AXMain: false, AXSubrole: subrole, ...subrole === 'AXDialog' ? { AXModal: true } : {}, key: 'late-' + number, frame,
          children: [{ AXRole: 'AXGroup', pid: data.doc.pid, key: 'group-' + number, frame, children: [{ ...button, AXTitle: name, key: 'button-' + number, frame }] }] } }; };
      const shown = { first: open(5, 'OK', 'AXDialog', '', 8), second: open(6, 'Replace', 'AXDialog', '', 8), plain: open(7, 'Go', 'AXStandardWindow', 'Other', 0), find: open(8, 'Next', 'AXDialog', 'Find', 0), tip: open(9, 'Tip', 'AXDialog', '', 101) };
      shown.find.ax.AXModal = false;
      const state = (...names) => ({ cg: [docCG, foreignCG, ...names.map(name => shown[name].cg)], ax: [docRoot, ...(steps.includes('other') ? [foreign] : []), ...names.map(name => shown[name].ax)] });
      const opening = state('first'); opening.cg[2] = { ...opening.cg[2], kCGWindowBounds: { X: 503, Y: 42, Width: 254, Height: 121 } };
      data.states = { none: state(), first: state('first'), second: state('second'), both: state('first', 'second'), plain: state('plain'), find: state('find'), tip: state('tip'),
        unlisted: { ...state('first'), ax: state().ax }, opening };
      // macOS 27.3. AX and AppKit name the inner CG row. Only the larger, centered window is visible.
      function hosted(names, pad = 75) {
        const sample = structuredClone(state(...names));
        for (const [i, row] of sample.cg.slice(2).entries()) {
          const frame = i ? { x: 320, y: 160, width: 230, height: 196 } : { x: 626, y: 220, width: 260, height: 202 };
          sample.ax[i+1].frame = frame;
          const { x, y, width, height } = frame;
          Object.assign(row, { kCGWindowLayer: 0, kCGWindowBounds: { X: x, Y: y, Width: width, Height: height } });
          delete row.kCGWindowIsOnscreen;
          sample.cg.push({ ...row, kCGWindowNumber: row.kCGWindowNumber + 10, kCGWindowIsOnscreen: true,
            kCGWindowBounds: { X: x-pad, Y: y-pad, Width: width+2*pad, Height: height+2*pad } });
        }
        return sample;
      }
      const pair = data.states.pair = hosted(['first']);
      // Recorded CG during the opening animation. AX already has the settled frame.
      const zoom = data.states.zoom = structuredClone(pair);
      zoom.cg[2].kCGWindowBounds = { X: 609, Y: 207, Width: 294, Height: 228 };
      zoom.cg[3].kCGWindowBounds = { X: 525, Y: 122, Width: 462, Height: 398 };
      const offCenter = data.states.offCenter = structuredClone(zoom);
      offCenter.ax[1].frame.x += 12;
      const modeless = data.states.modeless = structuredClone(zoom);
      modeless.ax[1].AXModal = false;
      const double = data.states.doubleZoom = structuredClone(zoom);
      double.ax.push({ ...double.ax[1], key: 'another' });
      zoom.nextList = 'pair';
      // f2837251b, memo r1, native call 59. Inner CG measured, padding modeled.
      const small = data.states.small = structuredClone(zoom);
      small.cg[2].kCGWindowBounds = { X: 680, Y: 262, Width: 152, Height: 118 };
      small.cg[3].kCGWindowBounds = { X: 636, Y: 218, Width: 240, Height: 206 };
      const busy = data.states.busy = structuredClone(pair);
      busy.ax[1].AXModal = { axError: -25204 };
      busy.nextList = 'pair';
      data.states.noRoot = { cg: pair.cg, ax: [docRoot], nextList: 'pair' };
      data.states.disappears = { ...data.states.noRoot, nextList: 'none' };
      data.states.stopped = { cg: pair.cg, ax: [docRoot], stopDuringRead: true };
      data.states.release = { cg: pair.cg, ax: [docRoot], releaseDuringWait: true };
      const modalPanel = data.states.modalPanel = structuredClone(pair);
      for (const row of modalPanel.cg.slice(2)) { row.kCGWindowLayer = 8; delete row.kCGWindowName; }
      data.states.two = hosted(['first', 'second'], 48);
      for (const [name, delta] of [['slide', { x: 30, y: 44 }], ['grow', { width: 24, height: 10 }]]) {
        const next = data.states[name] = structuredClone(pair);
        for (const [key, value] of Object.entries(delta)) {
          next.ax[1].frame[key] += value;
          for (const row of next.cg.slice(2)) row.kCGWindowBounds[key[0].toUpperCase() + key.slice(1)] += value;
        }
        data.states[name + 'During'] = { ...pair, moveOnCheck: next };
      }
      const cloud = data.states.cloud = structuredClone(state('first'));
      cloud.cg[2].kCGWindowLayer = 0;
      for (const [name, x, y, width, height] of [['unequal',626,260,260,122], ['collision',646,240,220,162]]) {
        const sample = data.states[name] = hosted(['first','second']);
        sample.cg.pop();
        sample.ax[2].frame = { x, y, width, height };
        sample.cg[3].kCGWindowBounds = { X: x, Y: y, Width: width, Height: height };
      }
      data.states.leftover = { cg: data.states.collision.cg, ax: pair.ax };
      data.states.axOnly = { cg: pair.cg, ax: data.states.collision.ax };
      const collision = data.states.collision;
      data.states.lag = { cg: collision.cg, ax: [docRoot, collision.ax[2]], hits: [pair.ax[1]] };
      data.states.miss = { ...pair, hits: [] };
      data.states.switched = { ...pair, hits: [collision.ax[2]] };
      const resized = data.states.resized = structuredClone(pair);
      resized.ax[1].frame = { x: 616, y: 210, width: 280, height: 222 };
      resized.cg[2].kCGWindowBounds = { X: 616, Y: 210, Width: 280, Height: 222 };
      const sheet = data.states.sheet = structuredClone(pair);
      sheet.sheet = { ...sheet.ax.pop(), AXRole: 'AXSheet', AXSubrole: undefined, AXModal: undefined };
      sheet.sheet.frame = { x: 160, y: 660, width: 260, height: 122 };
      sheet.cg[2].kCGWindowBounds = { X: 160, Y: 660, Width: 260, Height: 122 };
      sheet.cg[3].kCGWindowBounds = { X: 85, Y: 585, Width: 410, Height: 272 };
      const untitled = data.states.untitled = structuredClone(sheet);
      untitled.cg[0].kCGWindowName = untitled.ax[0].AXTitle = '';
      untitled.cg[0].kCGWindowBounds = { X: 80, Y: 620, Width: 420, Height: 202 };
      untitled.ax[0].frame = { x: 80, y: 620, width: 420, height: 202 };
      const child = data.states.child = structuredClone(sheet);
      child.ax[0].children.push(child.sheet); delete child.sheet;
      const direct = data.states.direct = structuredClone(sheet);
      direct.cg.pop(); direct.cg[2].kCGWindowIsOnscreen = true;
      const overlap = data.states.overlap = structuredClone(direct);
      overlap.cg.push({ ...overlap.cg[2], kCGWindowNumber: shown.second.cg.kCGWindowNumber });
      overlap.ax.push({ ...docRoot, key: 'second-doc' });
      overlap.cg.push({ ...docCG, kCGWindowNumber: docCG.kCGWindowNumber + 20 });
      data.states.gone = { cg: pair.cg, ax: [docRoot] };
      data.states.sub = structuredClone(pair); delete data.states.sub.ax[1].AXModal;
      for (const [key, change] of Object.entries({
        mixed: s => s.cg[3].kCGWindowLayer = 8,
        ambiguous: s => s.cg.push({ ...s.cg[3], kCGWindowNumber: 90899 }),
        shifted: s => s.cg[3].kCGWindowBounds.X++, titled: s => s.cg[3].kCGWindowName = 'Other',
        menu: s => s.cg[3].kCGWindowLayer = 101, missing: s => s.cg.splice(2, 1),
        foreign: s => s.cg[3].kCGWindowOwnerPID++, nonmodal: s => s.ax[1].AXModal = false,
        listed: s => s.ax.push({ ...docRoot, key: 'host', AXTitle: '', frame: { x: 551, y: 145, width: 410, height: 352 } }),
      })) change(data.states[key] = structuredClone(pair));
      const secure = data.states.secure = structuredClone(state('first'));
      Object.assign(secure.ax.at(-1).children[0], { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' });
      secure.ax.at(-1).children[0].children[0].AXTitle = 'Private label';
      const fault = { axError: -25204 };
      for (const [key, patch] of Object.entries({ near: { frame: { ...shown.first.ax.frame, x: 502 } }, frame: { frame: {} },
        role: { AXRole: fault }, subrole: { AXSubrole: fault, AXModal: undefined }, modal: { AXModal: fault, AXSubrole: 'AXStandardWindow' } })) {
        const sample = data.states[key] = state('first'); sample.ax[1] = { ...sample.ax[1], ...patch };
      }
      const moved = data.states.moved = structuredClone(state('first'));
      moved.cg[2].kCGWindowBounds.X = moved.ax[1].frame.x = 502;
      data.states.tight = { ...state('first'), tight: true };
      const slow = data.states.slow = state('first', 'second'); slow.ax[1] = { ...slow.ax[1], delayMs: 115 };
      data.states.staleList = { ...state(), cg: [], liveTarget: true };
      for (const sample of Object.values(data.states)) {
        const hits = sample.hits ?? [sample.sheet, ...sample.ax, ...sample.ax[0].children];
        sample.hits = hits.filter(node => node?.key?.startsWith('late-')).map(({ key, frame }) => ({ key, frame }));
      }
      data.inventoryCGWindows = data.states.none.cg; data.axWindows = data.states.none.ax;
      for (const { cg, ax } of Object.values(shown)) data.trees[cg.kCGWindowNumber] = ax;
      data.afterCG = data.inventoryCGWindows; data.afterAX = data.axWindows;
      return withPanel(data, variant, async ({ cua, driver, output, safety }) => {
        const id = number => String(Number(data.doc.windowId) + number);
        let app = await cua.getApp(data.doc.bundleId), other;
        const run = { click: () => app.click(1), stale: () => assert.rejects(app.click(99)), setValue: () => app.setValue(1, 'x'), paused: () => assert.rejects(app.setValue(1, 'pause')), scroll: () => app.scroll(1, 'down', 1),
          combined: () => app.getAXStateAndScreenshot(),
          bounded: async () => {
            const start = performance.now();
            await app.getAXStateAndScreenshot();
            const elapsed = performance.now() - start;
            assert.ok(elapsed >= 530 && elapsed < 900, 'one bounded wait, ms=' + elapsed);
          },
          stoppedRead: () => assert.rejects(app.getAXStateAndScreenshot(), {
            code: 'USER_STOPPED', delivery: 'not-sent', stopRelease: 'posted', next: 'stop-tell-user',
          }),
          releasedShot: () => driver.request('getScreenshot', { windowId: data.doc.windowId, processStart: data.doc.processStart }),
          quick: async () => {
            const start = performance.now();
            await app.getAXStateAndScreenshot();
            assert.ok(performance.now() - start < 330, 'no full wait');
          },
          read: () => app.getAXState(), byId: async () => { app = await cua.getApp({ windowId: data.doc.windowId }); }, byName: () => cua.getApp(data.doc.bundleId),
          other: async () => { other ??= await cua.getApp({ windowId: foreign.windowId ?? String(foreignCG.kCGWindowNumber) }); await other.click(1); },
          wait: () => new Promise(resolve => setTimeout(resolve, 10100)),
          changed: () => assert.rejects(driver.request('getAXState', { windowId: id(5), processStart: data.doc.processStart }), { code: 'IDENTITY_CHANGED' }),
          retain: async () => { other = await cua.getApp({ windowId: id(5) }); },
          oldPoint: () => assert.rejects(other.click([20, 20]), { code: 'IDENTITY_CHANGED' }),
          follow: async () => {
            const dialog = await cua.getApp({ windowId: id(5) });
            const { state, screenshot } = await dialog.getAXStateAndScreenshot();
            assert.match(state, /button .*OK/); assert.ok(screenshot);
            assert.equal((await driver.request('getAXState', { windowId: id(5), processStart: data.doc.processStart })).window.onScreen, true);
            await dialog.getAXState();
            await dialog.click(1);
          },
          quiet: () => cua.getApp({ windowId: id(5) }, { emit: false }),
          answer: async () => { const dialog = await cua.getApp({ windowId: id(5) }); await dialog.click(1); },
          // A poll inside the parent: its reply reaches nobody.
          poll: () => safety.request('getAXState', { windowId: data.doc.windowId, processStart: data.doc.processStart }) };
        const said = [];
        for (const step of steps) {
          const from = output.length;
          await (run[step] ?? (() => driver.request('fixtureShow', { args: [step] })))();
          if (step === 'releasedShot' || step === 'stoppedRead') {
            const { releaseMs, replyMs } = await driver.request('fixtureCensus');
            t.diagnostic(step + ' Stop to wait end and reply, ms=' + JSON.stringify({ releaseMs, replyMs }));
            assert.ok(releaseMs >= 0 && releaseMs < 70, 'Stop to end of dialog wait, ms=' + releaseMs);
            assert.ok(replyMs >= releaseMs && replyMs < 100, 'Stop to reply, ms=' + replyMs);
          }
          said.push(...output.slice(from).filter(line => /^(?:This app showed a dialog|New app window|New window|Window "[^"]*" \(id)/.test(String(line))).map(line => step + ': ' + line));
        }
        return said.map(line => line.replace(/\d{3,}/g, text => '#' + (Number(text) - Number(data.doc.windowId))));
      });
    }
    const dialog = (step, number) => `${step}: This app showed a dialog (id #${number}) with no title. Its parent is unknown. It may block input to window #0. To read its message and numbered buttons without answering, run await cua.getApp({ windowId: "#${number}" }).`;
    const first = step => dialog(step, 5), second = step => dialog(step, 6);
    for (const [name, steps, expected] of [
      // The six cases of the Word run.
      ['right after the read that follows the click', ['click', 'read', 'first', 'read', 'read', 'click'], [first('read')]],
      ['after the read, and Claude acts without another', ['click', 'read', 'first', 'click', 'read', 'click'], [first('click')]],
      ['two in a row', ['click', 'read', 'first', 'read', 'second', 'read', 'click'], [first('read'), second('read')]],
      ['gone again before anybody looked', ['click', 'read', 'first', 'none', 'read', 'click', 'read'], []],
      ['opened by the click before a setValue', ['click', 'setValue', 'first', 'read'], [first('read')]],
      ['already open during that setValue', ['click', 'first', 'setValue', 'read'], [first('setValue')]],
      ['already open during a scroll', ['click', 'first', 'scroll', 'read'], [first('scroll')]],
      ['a person holds the next action up', ['click', 'first', 'paused', 'read'], [first('paused')]],
      // The review's sequences.
      ['the document is acquired again by ID', ['click', 'read', 'first', 'byId', 'read'], [first('byId')]],
      ['the document is acquired again by name', ['click', 'read', 'first', 'byName', 'read'], [first('byName')]],
      ['the next click has a stale target', ['click', 'read', 'first', 'stale', 'read', 'read'], [first('read')]],
      ['a poll sees it first', ['click', 'read', 'first', 'poll', 'poll', 'read', 'read'], [first('read')]],
      ['another app has the turn in between', ['click', 'read', 'other', 'first', 'read', 'other', 'read'], [first('read')]],
      ['a scroll in between', ['click', 'scroll', 'first', 'read', 'read'], [first('read')]],
      ['only a scroll before it', ['scroll', 'read', 'first', 'read'], [first('read')]],
      ['OK in one, then a second one', ['click', 'read', 'first', 'read', 'answer', 'none', 'read', 'second', 'read'], [first('read'), second('read')]],
      ['a second one beside the first', ['click', 'read', 'first', 'read', 'both', 'read', 'read'], [first('read'), second('read')]],
      ['the same ID closed and back again', ['click', 'read', 'first', 'read', 'none', 'read', 'first', 'read'], [first('read'), first('read')]],
      // Accessibility can be behind the window server.
      ['Accessibility lists it one read later', ['click', 'read', 'unlisted', 'read', 'read', 'first', 'read'], [first('read')]],
      ['its window is still growing', ['click', 'read', 'opening', 'read', 'first', 'read'], [first('read')]],
      ['alert zooming at the combined read is announced once', ['click', 'zoom', 'combined', 'pair', 'read'], [first('combined')]],
      ...['small', 'busy', 'noRoot'].map(key => ['new pair settles after ' + key, ['click', key, 'combined', 'pair', 'read'], [first('combined')]]),
      ['one wait for an unresolved pair, even across more input', ['click', 'gone', 'bounded', 'click', 'quick'], []],
      ['Stop interrupts a pending pair', ['click', 'stopped', 'stoppedRead'], []],
      ['software Stop interrupts a screenshot with no ticket', ['click', 'release', 'releasedShot'], []],
      ['a vanished pair ends the wait', ['click', 'disappears', 'quick', 'pair', 'read'], [first('read')]],
      ['no wait after setValue', ['setValue', 'gone', 'quick'], []],
      ...['offCenter', 'modeless', 'doubleZoom'].map(key => ['no zoom inference for ' + key, ['click', key, 'combined'], []]),
      ['cloud alert opens, captures and accepts OK', ['click', 'cloud', 'read', 'follow'], [first('read')]],
      ...['slide', 'grow'].flatMap(name => [
        [name + ' before a new read', ['click', 'pair', 'read', 'follow', name, 'follow'], [first('read')]],
        [name + ' during recheck then a new read', ['click', 'pair', 'read', name + 'During', 'changed', 'follow'], [first('read')]],
      ]),
      ['only the evenly padded modal pairs', ['click', 'unequal', 'read'], [first('read')]],
      ['two evenly padded modals cannot share a host', ['click', 'collision', 'read'], []],
      ['a second AX modal alone makes a host ambiguous', ['click', 'axOnly', 'read'], []],
      ['a leftover CG row is not a second modal', ['click', 'leftover', 'read', 'follow'], [first('read')]],
      ['the inner frame changed before a point click', ['click', 'pair', 'retain', 'resized', 'oldPoint'], []],
      ['the other Space has the only listed modal but the hit belongs to the new one', ['click', 'lag', 'read'], []],
      ['no app hit at the middle of the modal', ['click', 'miss', 'read'], []],
      ['the hit changed before a point click', ['click', 'pair', 'retain', 'switched', 'oldPoint'], []],
      ['only one of two coincident direct sheets has reached AX', ['click', 'overlap', 'read'], []],
      ['a direct sheet outside AXWindows has no separate notice', ['click', 'direct', 'read'], []],
      ['AX closed while CG kept both rows', ['click','pair','read','gone','read','pair','read'], [first('read'), first('read')]],
      ...['sub','untitled','child'].map(key => ['sheet or dialog ' + key, ['click', key, 'read', 'follow'], [first('read')]]),
      ['hosted alert is named, closed and shown again', ['click', 'pair', 'read', 'read', 'none', 'read', 'pair', 'read'], [first('read'), first('read')]],
      ['hosted alert opens, captures and accepts OK', ['click', 'pair', 'read', 'follow'], [first('read')]],
      ['the alert and host share the modal panel level', ['click', 'modalPanel', 'read', 'follow'], [first('read')]],
      ['the alert and host must share a level', ['click', 'mixed', 'read'], []],
      ['two hosted alerts with different padding', ['click', 'two', 'read'], [first('read'), second('read')]],
      ['a focused sheet absent from AXWindows', ['click', 'sheet', 'read', 'follow'], [first('read')]],
      ['uneven shell margins still enclose the dialog', ['click', 'shifted', 'read'], [first('read')]],
      ...['ambiguous', 'titled', 'menu', 'missing', 'foreign', 'nonmodal', 'listed'].map(key =>
        ['no host when ' + key, ['click', key, 'read'], []]),
      ['no labels from a secure field', ['click', 'read', 'secure', 'read'], [first('read')]],
      ['after ten seconds retry only on change', ['click', 'read', 'near', 'read', 'wait', 'first', 'read', 'moved', 'byId'], [first('byId')]],
      ['quietly acquired by ID', ['click', 'read', 'first', 'quiet', 'read'], [first('read')]],
      ['shown by ID', ['click', 'read', 'first', 'answer', 'read'], []],
      ...['near', 'frame', 'role', 'subrole', 'modal'].map(key => ['only AX recovers: ' + key, ['click', 'read', key, 'read', 'first', 'read'], [first('read')]]),
      ['leave room to reply', ['click', 'read', 'tight', 'setValue', 'first', 'read'], [first('read')]],
      ['slow binds leave both alerts for the next read', ['click', 'read', 'slow', 'setValue', 'both', 'read'], [first('read'), second('read')]],
      ['retained action window missing in last census', ['staleList', 'click', 'none', 'read', 'first', 'read'], [first('read')]],
      // No noise.
      ['open before the first input', ['first', 'read', 'click', 'read', 'read'], []],
      ['no input yet', ['read', 'first', 'read'], []],
      ['an ordinary window that opens late', ['click', 'read', 'plain', 'read', 'click', 'read'], []],
      ['a find panel that takes no input away', ['click', 'read', 'find', 'read', 'click', 'read'], []],
      ['a tooltip layer', ['click', 'read', 'tip', 'read', 'click', 'read'], []],
    ]) await t.test('an alert: ' + name, async () => assert.deepEqual(await alerts(steps), expected));
    await t.test('each old rule misses the alert', async () => {
      assert.deepEqual(await alerts(['click', 'read', 'first', 'read', 'click'], 'seenIsKnown'), []);
      assert.deepEqual(await alerts(['click', 'read', 'first', 'poll', 'read', 'click'], 'usedUp'), []);
    });
    await t.test('a read without a dialog costs one window list', async () => {
      const data = fixture(0, 'AXStandardWindow'); data.afterCG = data.inventoryCGWindows; data.afterAX = data.axWindows;
      const driver = await panelDriver(data);
      let readId;
      try {
        const at = { windowId: data.doc.windowId, processStart: data.doc.processStart }, times = async () => { const all = [];
          for (let i = 0; i < 31; i++) { const began = performance.now(), read = await driver.request('getAXState', at); all.push(performance.now() - began); assert.equal(read.openDialogs, undefined); readId = read.readId; }
          return all.sort((a, b) => a - b)[15].toFixed(3); };
        const before = await times();
        await driver.request('click', { ...at, readId, args: [1] });
        t.diagnostic(`readMs before the first input (as the base) ${before}, after it ${await times()}, real list ${JSON.stringify(await driver.request('fixtureListCost'))}`);
      } finally { await driver.close(); }
    });
    async function speed(variant) {
      const data = fixture(0, 'AXStandardWindow');
      data.afterCG = data.inventoryCGWindows; data.afterAX = data.axWindows;
      const driver = await panelDriver(data, variant, ['ping', 'getAXState', 'click']);
      try {
        let read = await driver.request('getAXState', { windowId: data.doc.windowId, processStart: data.doc.processStart });
        const samples = [];
        for (let i = 0; i < 9; i++) {
          const began = performance.now();
          read = await driver.request('click', { windowId: data.doc.windowId, processStart: data.doc.processStart, readId: read.readId, args: [1], read: 'full' });
          assert.equal(read.newWindows, undefined);
          if (i > 1) samples.push(performance.now() - began);
        }
        return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
      } finally { await driver.close(); }
    }
    await t.test('P1 no-panel click matches gnt3 on the same fixture; added-wait mutant fails', async t => {
      if (!panelTimingNeeded()) return t.skip('no click or panel change since the preceding integration');
      try { execFileSync('/usr/bin/git', ['cat-file', '-e', 'a5d1c9dd^{commit}'], { timeout: 10000, killSignal: 'SIGKILL', stdio: 'ignore' }); }
      catch { t.skip('gnt3 source history is absent in this checkout'); return; }
      const baseline = await speed('gnt3'), current = await speed(''), mutant = await speed('P1');
      t.diagnostic('P1 noPanelClickMs=' + current.toFixed(3) + ' gnt3Ms=' + baseline.toFixed(3) + ' mutantMs=' + mutant.toFixed(3) + ' samples=7 median');
      assert.ok(current <= baseline + 20, 'no extra click wait against gnt3');
      assert.throws(() => assert.ok(mutant <= baseline + 20, 'no extra click wait against gnt3'), { code: 'ERR_ASSERTION' });
    });
    async function census(variant, kind) {
      const data = fixture(0, 'AXStandardWindow');
      if (kind === 'none') { data.afterCG = data.inventoryCGWindows; data.afterAX = data.axWindows; }
      if (kind === 'late') data.panelDelayMs = 120;
      const driver = await panelDriver(data, variant, ['ping', 'getAXState', 'click']);
      const counts = [], replies = []; let read;
      const measure = async method => {
        const before = (await driver.request('fixtureCensus')).calls;
        const params = { windowId: data.doc.windowId, processStart: data.doc.processStart };
        read = await driver.request(method, method === 'click' ? { ...params, readId: read.readId, args: [1], read: 'full' } : params);
        counts.push((await driver.request('fixtureCensus')).calls - before); replies.push(read);
      };
      try {
        await measure('getAXState'); await measure('getAXState'); await measure('click');
        if (kind === 'late') await new Promise(resolve => setTimeout(resolve, 140));
        await measure('getAXState'); await measure('getAXState');
        await measure('click'); await measure('getAXState'); await measure('getAXState');
        return { counts, replies, panel: data.panel.windowId };
      } finally { await driver.close(); }
    }
    async function censusOracle(kind, variant = '') {
      const baseline = await census('gkb1d', kind), current = await census(variant, kind);
      const delta = current.counts.map((calls, at) => calls - baseline.counts[at]);
      // The phase-A CG snapshot bypasses the full inventory. Each action and
      // its one pending read sample once, including after an immediate panel.
      assert.deepEqual(delta, [0, 0, 1, 1, 0, 1, 1, 0], 'census calls added against gkb1d: ' + kind);
      if (kind === 'immediate') assert.equal(current.replies[2].newWindows?.[0]?.windowId, current.panel);
      if (kind === 'late') assert.equal(current.replies[3].newWindows?.[0]?.windowId, current.panel);
      assert.equal(current.replies[4].newWindows, undefined);
      t.diagnostic(JSON.stringify({ censusKind: kind, baseline: baseline.counts, current: current.counts, added: delta }));
    }
    for (const kind of ['immediate', 'late', 'none'])
      await t.test('GINT16 consumes the census baseline: ' + kind, () => censusOracle(kind));
    await t.test('GINT16 retained baseline mutant fails the same census oracle', async () => {
      await binary('retainBaseline'); // A build failure cannot count as a kill.
      await assert.rejects(censusOracle('none', 'retainBaseline'), error => {
        assert.equal(error.code, 'ERR_ASSERTION'); assert.match(error.message, /^census calls added against gkb1d:/); return true;
      });
      t.diagnostic('killed=retained-window-baseline');
    });

    if (process.env.GNT4_CONTROLS_ONLY === '1') return;
    for (const variant of Object.keys(mutations).filter(name => !['P1', 'retainBaseline', 'seenIsKnown', 'usedUp'].includes(name))) await t.test('kills ' + variant, async () => {
      await assert.rejects(run(3, 'AXFloatingWindow', variant), error => {
        {
          assert.equal(error.code, 'ERR_ASSERTION');
          assert.ok(error.message.startsWith(['selection', 'nonMainPanel'].includes(variant)
            ? 'panel selection is confirmed' : 'only the approved app panel is announced'), error.message);
        }
        return true;
      });
      t.diagnostic('killed=' + variant);
    });
  });
