import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { MAC_WINDOW_NOTICES } from '../plugins/sleight/lib/mac-safety.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';

const nonce = 'a'.repeat(64);
const binding = { windowId: '7', processStart: '1.2' };
const window = { ...binding, pid: 42, bundleId: 'test.fake', app: 'Fixture', title: 'Document',
  bounds: { x: 0, y: 0, width: 100, height: 100 }, onScreen: true, layer: 0, hidden: false };
const tree = { AXRole: 'AXWindow', AXTitle: 'Document', AXMinimized: false, AXFullScreen: false,
  frame: window.bounds, pid: 42, AXWindowNumber: 7, actions: ['AXShowMenu'] };
const fixture = (state = {}, attributes = {}) => ({
  apps: [{ id: window.bundleId, name: 'Fixture', pid: 42, processStart: '1.2' }],
  displays: [window.bounds],
  windowSpaces: { 7: [2] },
  managedDisplaySpaces: [{ 'Current Space': { ManagedSpaceID: 1 }, Spaces: [{ ManagedSpaceID: 1 }, { ManagedSpaceID: 2 }] }],
  windows: [{ ...window, ...state }], trees: { '7': { ...tree, ...attributes, children: [
    { AXRole: 'AXStaticText', AXTitle: 'Source', pid: 42, frame: { x: 10, y: 10, width: 20, height: 20 } },
    { AXRole: 'AXStaticText', AXTitle: 'Destination', pid: 42, frame: { x: 60, y: 10, width: 20, height: 20 } },
    { AXRole: 'AXTextField', AXTitle: 'Input', AXValue: 'fixture', pid: 42, settable: true,
      frame: { x: 10, y: 50, width: 80, height: 20 } },
    { AXRole: 'AXScrollArea', pid: 42, frame: window.bounds },
  ] } },
});
function selectionFixture(state) {
  const data = fixture(state, { spaceRef: 'root' });
  Object.assign(data.trees[7].children[2], { spaceRef: 'field', AXEnabled: true, AXEditable: true });
  return data;
}
const run = (command, args, input = '', env = process.env) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
  child.once('error', reject); child.once('close', code => resolve({ code, stdout, stderr }));
  child.stdin.on('error', () => {}); child.stdin.end(typeof input === 'function' ? input() : input);
});

test('Space admission uses native CG/AX identity with a fake input sink only',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-spaces-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'driver.swift'), binary = join(root, 'driver'), dataFile = join(root, 'fixture.json');
    const registration = `
      runtime.register(method: "stationaryRelease") { request, core in
        try DriverGate.stationaryRelease(request, core)
      }
      var fakeInputs = 0
      var fakeSelection = [0, 0]
      // X4 samples the exact field through DriverTextAccess. Both identities are
      // inert tokens. Resolve every attribute from the same fixture as the AX walk.
      if let trees = core.inventory.fixture?["trees"] as? [String: DriverObject],
         let root = trees["7"], root["spaceRef"] as? String == "root",
         let field = (root["children"] as? [DriverObject])?.first(where: { $0["spaceRef"] as? String == "field" }) {
        core.keyboardAncestorAccess = DriverTextAccess(application: { _ in "application" as CFString },
          isElement: { CFEqual($0, DriverNode.spaceField) || CFEqual($0, DriverNode.spaceRoot) },
          pid: { element in
            let node = CFEqual(element, DriverNode.spaceField) ? field : root
            return driverInteger(node["pid"]).flatMap(Int32.init(exactly:))
          },
          copy: { element, name, _ in
            if CFEqual(element, DriverNode.spaceRoot) { return root[name] as CFTypeRef? }
            guard CFEqual(element, DriverNode.spaceField) else { return nil }
            if name == kAXParentAttribute { return DriverNode.spaceRoot }
            return field[name] as CFTypeRef?
          })
      }
      DriverGateFixtureCounter.shared.setAXEffect { _, attribute, value in
        fakeInputs += 1
        if attribute == kAXSelectedTextRangeAttribute, let value, CFGetTypeID(value) == AXValueGetTypeID() {
          var range = CFRange()
          if AXValueGetValue(value as! AXValue, .cfRange, &range) { fakeSelection = [range.location, range.length] }
        }
      }
      func moveOffSpace(_ core: DriverCore) {
        guard var data = core.inventory.fixture, var windows = data["windows"] as? [DriverObject], !windows.isEmpty else { return }
        windows[0]["onScreen"] = false
        data["windows"] = windows
        core.inventory.fixture = data
        _ = core.inventory.state()
      }
      runtime.register(method: "fixtureMoveSpace") { _, core in moveOffSpace(core); return [:] }
      runtime.register(method: "spaceQueries") { _, core in
        ["count": core.inventory.spaceQueries, "visibility": core.inventory.fixture?["dispatchVisibility"] ?? []]
      }
      runtime.register(method: "changeDesktopTarget") { _, core in
        guard var data = core.inventory.fixture, let change = data["afterRead"] as? DriverObject else { return [:] }
        data.merge(change) { _, new in new }; core.inventory.fixture = data
        _ = core.inventory.state()
        return [:]
      }
      var access = DriverSemanticAccess.system
      access.isSettable = { _, _, request in
        if core.inventory.fixture?["spaceMoveAt"] as? String == request.operation { moveOffSpace(core) }
        if core.inventory.fixture?["hideBeforeWrite"] as? Bool == true,
           var windows = core.inventory.fixture?["windows"] as? [DriverObject] {
          windows[0]["hidden"] = true
          core.inventory.fixture?["windows"] = windows
        }
        return true
      }
      access.parent = { node, _ in
        guard let slash = node.path.lastIndex(of: "/") else { return nil }
        let path = String(node.path[..<slash])
        return core.maps["7"]?.elements.values.first(where: { $0.node.path == path })?.node
      }
      access.attributes = { node, names, request in
        var attrs = try node.attributes(names, request: request)
        if names.contains(kAXValueAttribute) { attrs[kAXValueAttribute] = "fixture" }
        if names.contains(kAXSelectedTextRangeAttribute) { attrs[kAXSelectedTextRangeAttribute] = fakeSelection }
        return attrs
      }
      access.actionNames = { node, _ in node.fake?["actions"] as? [String] ?? [] }
      let semantic = DriverSemantic(access: access,
        beforeInput: { request, core in try core.checkPerson(request) })
      semantic.register(in: runtime)
      // Never post to WindowServer. Replay one planned line with the guard
      // on each down (the matching up is cleanup), alternating arm order.
      runtime.register(method: "measureDesktopRecheck") { request, core in
        guard let map = core.maps["7"], let bound = map.actionWindow, core.inventory.fixture != nil else { return [:] }
        let line = "Glide space check 1234"
        let args = try DriverKeyboard.parse("typeText", [line])
        var counts = [0, 0], samples = [[Double](), [Double]()]
        var membership = [Double]()
        for pair in 0..<35 {
          for arm in [pair % 2, 1 - pair % 2] {
            // Each line gets a new action, including a cold membership sample.
            let typing = DriverRequest(copying: DriverRequest(observing: [:]), method: "typeText", params: [
              "windowId": "7", "processStart": "1.2", "readId": map.id, "args": [line]])
            core.inventory.membershipTime = 0
            let began = ProcessInfo.processInfo.systemUptime
            let events = try DriverKeyboard.plan("typeText", args, layout: [:], strategy: "flags-changed", held: [])
            for event in events where DriverKeyboardGateEdge.isDown(event) {
              let intent = DriverKeyboardGateEdge.intent(event, receiver: .unsampled)
              if arm == 1 { try core.verifyDesktopInput(.ordinary(bound, intent), request: typing) }
              counts[arm] += 1
            }
            let elapsed = ProcessInfo.processInfo.systemUptime - began
            if pair >= 4 { samples[arm].append(elapsed * 1e6) }
            if pair >= 4 && arm == 1 { membership.append(core.inventory.membershipTime * 1e6) }
          }
        }
        return ["counts": counts, "medianUs": samples.map { $0.sorted()[15] },
          "queries": core.inventory.spaceQueries, "membershipUs": membership.sorted()[15]]
      }
      var keyPosts = 0
      let keyGuard: DriverKeyboard.Guard = { request, core in
        if core.inventory.fixture?["spaceMoveAt"] as? String == "pressKey" { moveOffSpace(core) }
        try core.checkPerson(request)
      }
      // gspace1: with "productionKeyGuards" the keyboard takes production's interval route: a focus belief (every
      // production keyboard has one) and DriverCore.keyboardIntervalGuards, whose identity guard runs before each
      // post. Without a belief the route checks only the pid. A gated keyboard cannot run here: DriverKeyboard
      // refuses native transport in a fixture helper (KEYBOARD_FIXTURE_REQUIRES_FAKE).
      let productionKeyGuards = core.inventory.fixture?["productionKeyGuards"] as? Bool == true
      let otherFront = DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil)
      let keyFocus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
        snapshot: { _ in otherFront }, belief: { _, _ in false }, makeEvent: { _ in { _ in } },
        now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
        frontmost: { otherFront }, personInputSince: { _ in false }))
      let keyboard = DriverKeyboard(layout: { ["x": DriverKeyboardMapping(keyCode: 7, modifiers: [])] }, makeEvent: { _ in { _ in keyPosts += 1 } },
        pause: {}, focus: productionKeyGuards ? keyFocus : nil,
        intervalGuards: productionKeyGuards ? { request, core in try core.keyboardIntervalGuards(request) } : nil,
        beforeInput: keyGuard)
      keyboard.register(in: runtime, fault: { failure in
        var fault = DriverFault(failure.code, unhealthy: failure.unhealthy)
        fault.disposition = failure.json; return fault
      })
      let pointer = DriverPointerNativeSink()
      for method in ["click", "doubleClick", "rightClick", "scroll", "drag"] {
        runtime.registerAction(method: method, handler: { request, core in
          do {
            if method == "scroll" { request.parentAdmission = {} }
            let context = try DriverPointer.context(request: request, core: core, geometry: nil,
              checkPerson: { try core.checkPerson(request) },
              hitTest: method == "scroll" ? { _ in core.maps["7"]?.elements[4]?.node } : nil)
            return try DriverPointer.perform(method: method, args: request.params["args"] as! [Any], context: context, sink: pointer)
          } catch let failure as DriverPointerFault {
            var fault = DriverFault(failure.code, failure.message, unhealthy: failure.unhealthy)
            fault.disposition = failure.json; throw fault
          }
        })
      }
      if core.inventory.fixture?["spaceRegistrar"] as? Bool == true {
        final class SpaceCapture: DriverCaptureBackend {
          func preflight() -> Bool { true }
          func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
            let image = CGContext(data: nil, width: 100, height: 100, bitsPerComponent: 8, bytesPerRow: 400,
              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!.makeImage()!
            return DriverCapturedImage(image: image, target: target)
          }
        }
        runtime.registerRuntimeInputs(pointerSink: pointer, pointerFocus: keyFocus, keyboard: keyboard, semantic: semantic,
          captureBackend: SpaceCapture())
      }
      if let change = core.inventory.fixture?["changeDuring"] as? String {
        runtime.register(method: "settle") { _, core in
          if ["settle", "recovered", "separate", "stop"].contains(change) { core.inventory.fixture?["spaceRevision"] = 17 }
          if change == "recovered" { throw DriverFault("AX_UNAVAILABLE") }
          if change == "stop" { throw DriverFault("USER_STOPPED") }
          return ["settled": true]
        }
        runtime.registerAction(method: "typeText", handler: { request, core in
          let bound = core.maps["7"]!.actionWindow!
          try request.admitInput()
          keyPosts += 1
          if ["between", "after"].contains(change) { core.inventory.fixture?["spaceRevision"] = 17 }
          if change == "between" {
            try core.verifyDesktopInput(.ordinary(bound, .text(UnicodeChunk(text: "x"))), request: request)
            keyPosts += 1
          }
          return ["window": bound.window, "delivery": "sent-unverified"]
        }, afterObservation: { _, core, result in
          if change == "observed" { core.inventory.fixture?["spaceRevision"] = 17 }
          return result
        })
      }
      if let directory = core.inventory.fixture?["rendererDirectory"] as? String {
        runtime.register(method: "settle") { _, _ in ["settled": true] }
        runtime.register(method: "getAXState") { request, core in
          let store = try DriverRendererRestoreStore(stateDirectory: directory, processState: { _ in .running("1.2") })
          var enabled = false, writes = [Bool]()
          let service = DriverRendererService(store: store, providers: { _, _ in
            DriverRendererProviders(identity: {}, processIdentity: {}, read: { _ in enabled },
              settable: { _ in true }, write: { _, value in
                // The production gate authenticates the request. Only the fixture flag changes.
                _ = try DriverGate.admit(request)
                writes.append(value); enabled = value
              }, remaining: { 10 }, wait: { _ in }, assistive: .init(state: { _ in false }))
          })
          var result = try service.read(request, core: core)
          result["fixtureWrites"] = writes
          return result
        }
      }
      runtime.register(method: "mapPresent") { _, core in ["present": core.maps["7"] != nil] }
      runtime.register(method: "spaceMetrics") { _, _ in ["inputs": fakeInputs, "keys": keyPosts, "pointer": DriverGateFixtureCounter.shared.drain().filter { $0.hasPrefix("42:") }.count] }
    `;
    // Keep the production down, hold, unhold and optional restore. Supply only
    // the already-proved status window, inert process and quiet witness.
    const base = macDriverSource();
    // Typecheck the production-only read bridge without linking or running it.
    await writeFile(source, base);
    const checked = await run('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-typecheck',
      '-module-cache-path', join(root, 'modules'), source]);
    assert.equal(checked.code, 0, checked.stderr);
    const start = base.indexOf('    private static func dispatchStatusItem(');
    const tail = base.slice(base.indexOf('        guard let source = CGEventSource', start),
      base.indexOf('    private static func statusCursorMotion', start));
    assert.match(tail, /invokeStatusClick\(up,/);
    const release = `
    static func stationaryRelease(_ request: DriverRequest, _ core: DriverCore) throws -> DriverObject {
        let runtime = DriverGateRuntime(core: core, stop: DriverUserStop(), releases: DriverInputRelease())
        request.attachGateRuntime(runtime)
        let ticket = ScopedAdmission(request, legacy: DriverInputTicket(issuing: request), runtime: runtime,
            history: core.person.startRequestHistory(), purpose: .statusItem(.openMenu), parameters: [:], frontRestoreGrant: nil)
        let deadline = request.deadline, owner = DriverGateHoldBank.Process(pid: 42, start: "1.2")
        let bound = try core.boundWindow(["windowId": "7", "processStart": "1.2"], request: request)
        let proof = DriverGateStatusItemProof(owner: owner, window: bound, item: bound.root, point: CGPoint(x: 33, y: 44))
        DriverGateFixtureCounter.shared.statusCursorMoved(CGPoint(x: 10, y: 20))
        func press() throws -> Hold? {
        ${tail.replaceAll('try watch.checkPostLatch()', 'try request.check()').replaceAll('sameProcess(owner)', 'liveProcess(ticket, owner)')}
        let hold = try press()!
        if request.params["change"] as? String == "desktop" { core.inventory.fixture?["spaceRevision"] = 18 }
        if request.params["change"] as? String == "stop" { _ = runtime.releases.stop() }
        try unhold(hold)
        return ["events": DriverGateFixtureCounter.shared.drain()]
    }
`;
    const hooked = base.slice(0, start) + release + base.slice(start);
    const withReferences = replaceOnce(hooked,
      'init(fake: DriverObject, path: String) { self.fake = fake; self.path = path; ax = nil }',
      `static let spaceRoot = AXUIElementCreateApplication(Int32.max)
    static let spaceField = AXUIElementCreateApplication(Int32.max - 1)
    init(fake: DriverObject, path: String) {
        self.fake = fake; self.path = path
        switch fake["spaceRef"] as? String {
        case "root": ax = Self.spaceRoot
        case "field": ax = Self.spaceField
        default: ax = nil
        }
    }`);
    const query = 'private static func query(_ inventory: DriverInventory) -> Query? {';
    const startProof = 'guard raw["windowId"] as? String == id, raw["processStart"] as? String == map.processStart,';
    const endProof = 'let fresh = try identifyWindow(raw, request: request, retained: bound.root)';
    // Install the scripted CG snapshot only after the final dispatch has read
    // its raw row. Let identifyWindow perform the real inventory recheck.
    const rebind = `if intent != nil, let next = inventory.fixture?["dispatchRecheck"] as? [DriverObject] {
            inventory.fixture?["windowSnapshots"] = [next]
        }
        ${endProof}
        if intent != nil, inventory.fixture?["dispatchRecheck"] != nil {
            inventory.fixture?["dispatchVisibility"] = [raw["hidden"] ?? "missing", fresh.window["hidden"] ?? "missing"]
        }`;
    const counted = replaceOnce(withReferences, query, query + '\n        inventory.spaceQueries += 1');
    const timed = replaceOnce(replaceOnce(counted, startProof,
      'let beganProof = ProcessInfo.processInfo.systemUptime\n        ' + startProof), endProof,
      'inventory.membershipTime += ProcessInfo.processInfo.systemUptime - beganProof\n        ' + rebind);
    const composed = replaceOnce(replaceOnce(timed, '        nextRead += 1\n        maps[id] = map',
      '        if inventory.fixture?["changeDuring"] as? String == "plain", nextRead == 1 { inventory.fixture?["spaceRevision"] = 17 }\n        nextRead += 1\n        maps[id] = map'),
      'final class DriverInventory {\n    let fixture: DriverObject?',
      'final class DriverInventory {\n    var spaceQueries = 0\n    var membershipTime = 0.0\n    var fixture: DriverObject?');
    assert.ok(composed.includes('runtime.install(driverRegistrars)'));
    await writeFile(source, composed.replace('runtime.install(driverRegistrars)',
      'runtime.install(driverRegistrars)\n' + registration));
    const built = await run('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), source, '-o', binary]);
    assert.equal(built.code, 0, built.stderr);
    t.diagnostic(`fixture-only driver binary: ${(await stat(binary)).size} bytes`);
    const send = async (data, requests) => {
      await writeFile(dataFile, JSON.stringify(data));
      const child = spawn(binary, ['--fixture', dataFile], {
        env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.stdin.on('error', () => {});
      const exited = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      const replies = [], lineages = new Map();
      let personToken;
      try {
        const dispatch = async (method, given = {}) => {
          const id = replies.length + 1;
          // personToken: true asks for the token of this helper's latest personState reply.
          const params = given.personToken === true ? { ...given, personToken } : given;
          const input = lineages.get(params.readId);
          child.stdin.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce,
            id, method, params, deadline: Date.now() + 10000,
            ...(input ? { readLineages: { input } } : {}),
          }) + '\n');
          const line = await lines.next();
          assert.ok(!line.done, JSON.stringify({ method, lastReply: replies.at(-1), stderr }));
          const reply = JSON.parse(line.value);
          assert.equal(reply.id, id, JSON.stringify(reply));
          replies.push(reply);
          if (typeof reply.result?.inputLineage === 'string') lineages.set(reply.result.readId, reply.result.inputLineage);
          if (method === 'personState') personToken = reply.result?.token;
          return reply;
        };
        if (typeof requests === 'function') await requests(dispatch);
        else for (const request of requests) await dispatch(...request);
      } finally {
        child.stdin.end();
        const code = await exited;
        assert.equal(code, 0, JSON.stringify({ stderr, lastReply: replies.at(-1) }));
      }
      return replies;
    };
    const measure = async (t, data, name) => {
      const [, timed] = await send(data, [['getAXState', binding], ['measureDesktopRecheck']]);
      const posts = 'Glide space check 1234'.length;
      assert.deepEqual(timed.result?.counts, [posts * 35, posts * 35], JSON.stringify(timed));
      const [before, after] = timed.result.medianUs;
      assert.equal(timed.result.queries, name === 'current' ? 0 : 35);
      t.diagnostic(`D194 timing ${name}, membership guard incl. timer, median us/action=${timed.result.membershipUs}, queries=${timed.result.queries}`);
      t.diagnostic(`D194 timing ${name}, fixture only, 31 pairs, ${posts} posts, us before=${before} after=${after} delta/post=${(after - before) / posts}`);
    };
    const action = ['setValue', { ...binding, readId: 1, args: [3, 'fixture'], read: 'none' }];
    const across = () => {
      const data = fixture({ onScreen: false, title: '' }, { AXTitle: 'Untitled 9', AXMain: false, key: 'original' });
      data.trees[7].children.push({ AXRole: 'AXButton', AXTitle: 'Apply', actions: ['AXPress'], pid: 42, frame: window.bounds });
      return { ...data, axWindows: [], axFocusedRoot: data.trees[7], productionKeyGuards: true,
        spaceRegistrar: true, frontmostPID: 1, frontmostProcessStart: 'owner' };
    };
    await t.test('D194: current and inactive desktop guard cost with inert posts', async t => {
      await measure(t, fixture(), 'current');
      await measure(t, across(), 'away');
    });
    const invoke = async (data, method, args) => send(data, [['personState', binding], ['getAXState', binding],
      [method, { ...binding, readId: 1, personToken: true, args, read: 'none' }], ['spaceMetrics']]);
    await t.test('D194: current Space input does not need the private symbols', async () => {
      const requests = [['getAXState', binding], action, ['spaceQueries'], ['spaceMetrics']];
      const [, control, , baseline] = await send(fixture(), requests);
      const [read, result, queries, sink] = await send({ ...fixture(), missingSpaceSymbol: true }, requests);
      assert.equal(control.ok, true, JSON.stringify(control));
      assert.equal(read.ok && result.ok, true, JSON.stringify(result));
      assert.equal(queries.result.count, 0);
      assert.equal(sink.result.inputs, 1);
      assert.deepEqual(sink.result, baseline.result); // Includes the current desktop's text settling events.
    });
    await t.test('D194: an app hidden after preflight stops the AX write at the gate', async () => {
      const [, read, result, sink] = await invoke({ ...across(), hideBeforeWrite: true }, 'setValue', [3, 'fixture']);
      assert.equal(read.ok, true);
      assert.equal(result.error?.reason, 'desktop-unverified', JSON.stringify(result));
      assert.deepEqual(sink.result, { inputs: 0, keys: 0, pointer: 0 });
    });
    for (const hidden of [false, true, null, undefined]) {
      await t.test(`D194: hidden=${hidden} during dispatch rebind`, async () => {
        const data = across();
        data.dispatchRecheck = [{ ...data.windows[0], hidden }];
        const [, read, result, proof, sink] = await send(data, [['personState', binding], ['getAXState', binding],
          ['setValue', { ...action[1], personToken: true }], ['spaceQueries'], ['spaceMetrics']]);
        assert.equal(read.ok, true, JSON.stringify(read));
        assert.deepEqual(proof.result, { count: 1, visibility: [false, hidden === undefined ? 'missing' : hidden] });
        assert.deepEqual(sink.result, { inputs: hidden === false ? 1 : 0, keys: 0, pointer: 0 });
        assert.equal(result.ok, hidden === false, JSON.stringify(result));
        if (hidden !== false) assert.equal(result.error.reason, 'desktop-unverified');
      });
    }
    await t.test('D194: sample once for a line, refuse lost membership on the next action', async () => {
      const data = { ...across(), afterRead: { windowSpaces: { 7: [] } } };
      const [, , first, count, before, , read, , second, final, sink] = await send(data, async dispatch => {
        await dispatch('personState', binding);
        await dispatch('getAXState', binding);
        await dispatch('typeText', { ...binding, readId: 1, personToken: true, args: ['xxx'], read: 'none' });
        await dispatch('spaceQueries');
        await dispatch('spaceMetrics');
        await dispatch('personState', binding);
        const next = await dispatch('getAXState', binding);
        await dispatch('changeDesktopTarget');
        await dispatch('pressKey', { ...binding, readId: next.result.readId, personToken: true, args: ['Return'], read: 'none' });
        await dispatch('spaceQueries');
        await dispatch('spaceMetrics');
      });
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(count.result.count, 1);
      assert.equal(read.ok, true);
      assert.equal(second.ok, false, JSON.stringify(second));
      assert.equal(second.error.reason, 'desktop-unverified');
      assert.equal(final.result.count, 2);
      assert.deepEqual(before.result, { inputs: 0, keys: 6, pointer: 0 }); // Three down/up pairs.
      assert.deepEqual(sink.result, before.result);
    });
    for (const [name, change] of [
      ['held on Space 2', null],
      ['full-size ordered-out window', data => { data.windowSpaces[7] = []; }],
      ['hidden app on Space 2', data => { data.windows[0].hidden = true; }],
      ['unknown app visibility', data => { data.windows[0].hidden = null; }],
      ['missing Space symbol', data => { data.missingSpaceSymbol = true; }],
      ['query threw', data => { data.spaceQueryThrows = true; }],
      ['only sibling held', data => { data.windowSpaces = { 8: [2] }; }],
      ['current Space only', data => { data.windowSpaces[7] = [1]; }],
      ['unmanaged Space', data => { data.windowSpaces[7] = [3]; }],
      ['also on current Space', data => { data.windowSpaces[7] = [2, 1]; }],
      ['current on second display', data => { data.managedDisplaySpaces.push({
        'Current Space': { ManagedSpaceID: 2 }, Spaces: [{ ManagedSpaceID: 2 }] }); }],
      ['missing display list', data => { delete data.managedDisplaySpaces; }],
      ['malformed current Space', data => { data.managedDisplaySpaces[0]['Current Space'].ManagedSpaceID = true; }],
      ['malformed membership', data => { data.windowSpaces[7] = [2, '1']; }],
      ['inconsistent display', data => { data.managedDisplaySpaces[0].Spaces.shift(); }],
    ]) await t.test(`D194: exact numbered blank document, ${name}`, async () => {
      const data = across();
      const bounds = { ...window.bounds, width: 656, height: 422 };
      data.windows[0].bounds = bounds;
      Object.assign(data.axFocusedRoot, { AXTitle: '', frame: bounds });
      change?.(data);
      const [, read, result, sink] = await invoke(data, 'setValue', [3, 'fixture']);
      assert.equal(read.ok, true, JSON.stringify(read));
      assert.deepEqual(sink.result, { inputs: change ? 0 : 1, pointer: 0, keys: 0 });
      assert.equal(result.ok, !change, JSON.stringify(result));
      if (change) {
        assert.equal(result.error.reason, 'desktop-unverified');
        assert.match(formatMacDriverError(result.error, { method: 'setValue', action: true }), /check the window/);
      }
    });
    for (const hidden of [false, true]) await t.test(`D194: no keys to ${hidden ? 'hidden' : 'ordered-out'} window`, async () => {
      const data = across();
      if (hidden) data.windows[0].hidden = true;
      else data.windowSpaces[7] = [];
      const [, read, result, sink] = await invoke(data, 'typeText', ['xx']);
      assert.equal(read.ok, true);
      assert.equal(result.error?.reason, 'desktop-unverified', JSON.stringify(result));
      assert.deepEqual(sink.result, { inputs: 0, keys: 0, pointer: 0 });
    });
    await t.test('D194: open_file and direct selection both refuse the front app on another Space',
      { skip: replWorkerSkip }, async t => {
        const app = 'TextEdit', bundleId = 'com.apple.TextEdit', title = 'away.txt';
        const path = '/System/Applications/TextEdit.app';
        const file = join(root, title), url = pathToFileURL(file).href;
        await writeFile(file, 'away');
        const data = across();
        const target = { ...data.windows[0], app, bundleId, title };
        data.windows = [target];
        Object.assign(data.apps[0], { name: app, id: bundleId });
        Object.assign(data.axFocusedRoot, { AXTitle: title, AXDocument: url });
        data.frontmostPID = target.pid;
        data.frontmostProcessStart = target.processStart;
        const [, read, selected, sink] = await invoke(data, 'pressKey', ['Return']);
        assert.equal(read.result.window.onScreen, false);
        assert.equal(selected.error?.reason, 'app-frontmost', JSON.stringify(selected));
        assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
        await send(data, async dispatch => {
          // Forward the native helper's own person token on the same connection as the opening read.
          let reply, refusal;
          const f = await parityRuntime(t, {
            personStart: false, relayOptions: { openAutoShot: false },
            localReply: () => ({ ok: true, target: { app, appId: bundleId, title, url },
              identity: { pid: target.pid, windowNumber: 7, processStart: target.processStart } }),
            async nativeError(method, params) {
              reply = undefined;
              if (!['getAXState', 'personState', 'pressKey'].includes(method)) return;
              reply = await dispatch(method, params);
              if (method === 'pressKey') refusal = reply.error;
              return reply.error;
            },
            nativeRequest(method) {
              if (method === 'resolveApp') return { app: { id: bundleId, name: app, path, running: true,
                pid: target.pid, processStart: target.processStart, identity: { bundleId, path,
                  executablePath: path + '/Contents/MacOS/TextEdit', codeIdentifier: bundleId,
                  teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } }, windows: [target] };
              if (method === 'appModals') return { modal: null, windows: 1 };
              return reply?.result;
            },
          });
          f.patch(target);
          const opened = (await f.call('open_file', { app, path: file })).result;
          assert.match(plain(opened), /__sleightOpenedApp0.*, already acquired/, plain(opened));
          const result = (await f.call('js', { code: 'await __sleightOpenedApp0.pressKey("Return");' })).result;
          assert.equal(result.isError, true, plain(result));
          assert.deepEqual(f.calls.filter(c => c.method === 'personState').map(c => c.params.readId), [1]);
          assert.equal(refusal?.reason, selected.error.reason, plain(result));
          assert.equal(refusal.code, selected.error.code);
          assert.deepEqual((await dispatch('spaceMetrics')).result, sink.result);
        });
      });
    for (const [method, args, metric] of [['pressKey', ['Return'], 'keys'], ['typeText', ['x'], 'keys'],
      ['setValue', [3, 'fixture'], 'inputs'], ['click', [5], 'inputs']]) {
      await t.test(`D194: cold public focused root absent from AXWindows, ${method}`, async () => {
        const [person, read, result, sink] = await invoke(across(), method, args);
        assert.equal(read.ok, true, JSON.stringify(read));
        assert.equal(read.result.window.title, 'Untitled 9');
        assert.equal(person.ok, true, JSON.stringify(person));
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.ok(sink.result[metric] > 0, JSON.stringify(sink));
        if (method === 'click') assert.equal(result.result.semanticPress, true);
      });
    }
    await t.test('D194: two desktops, one numbered target and one menu press in its app', async () => {
      const data = across();
      data.windows.unshift({ ...window, windowId: '8', title: 'Sibling' });
      data.axWindows = [{ ...tree, AXWindowNumber: 8, AXTitle: 'Sibling' }];
      data.menu = { AXRole: 'AXMenuBar', children: [{ AXRole: 'AXMenuBarItem', AXTitle: 'Edit', children: [
        { AXRole: 'AXMenu', AXExpanded: true, children: [
          { AXRole: 'AXMenuItem', AXTitle: 'Select All', AXEnabled: true, actions: ['AXPress'], pid: 42 },
        ] },
      ] }] };
      const [, read, result, sink] = await send(data, [['personState', binding],
        ['getAXState', { ...binding, menuRequests: ['Edit'] }],
        ['click', { ...binding, readId: 1, personToken: true, args: [{ label: 'Select All' }], read: 'none' }], ['spaceMetrics']]);
      assert.equal(read.result?.window.title, 'Untitled 9', JSON.stringify(read));
      assert.equal(result.result?.semantics, 'menu-accessibility', JSON.stringify({ read, result }));
      assert.deepEqual(sink.result, { inputs: 1, pointer: 0, keys: 0 });
    });
    await t.test('D194: a window-switching menu command never posts', async () => {
      const data = across();
      data.menu = { AXRole: 'AXMenuBar', children: [{ AXRole: 'AXMenuBarItem', AXTitle: 'Window', children: [
        { AXRole: 'AXMenu', AXExpanded: true, children: [
          { AXRole: 'AXMenuItem', AXTitle: 'Sibling', AXEnabled: true, actions: ['AXPress'], pid: 42 },
        ] },
      ] }] };
      const [, read, result, sink] = await send(data, [['personState', binding],
        ['getAXState', { ...binding, menuRequests: ['Window'] }],
        ['click', { ...binding, readId: 1, personToken: true, args: [{ label: 'Sibling' }], read: 'none' }], ['spaceMetrics']]);
      assert.match(read.result?.text, /Sibling/);
      assert.equal(result.error?.code, 'ACTION_UNSUPPORTED', JSON.stringify(result));
      assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
    });
    await t.test('D194: secondary increment stays on the bound element', async () => {
      const data = across();
      data.axFocusedRoot.children[4].actions = ['AXIncrement'];
      const [, read, result, sink] = await invoke(data, 'performSecondaryAction', [5, 'Increment']);
      assert.equal(result.ok, true, JSON.stringify({ read, result }));
      assert.deepEqual(sink.result, { inputs: 1, pointer: 0, keys: 0 });
    });
    for (const key of ['axMainRoot', 'axElementWindow']) await t.test(`D194: unique exact frame from ${key}`, async () => {
      const data = across(); delete data.axFocusedRoot.AXWindowNumber;
      data[key] = data.axFocusedRoot; delete data.axFocusedRoot;
      const [read] = await send(data, [['getAXState', binding]]);
      assert.equal(read.ok, true, JSON.stringify(read));
      assert.equal(read.result.window.title, 'Untitled 9');
    });
    for (const [name, method, args, patch] of [
      ['front app', 'typeText', ['x'], { frontmostPID: 42, axFocusedWindow: 1 }],
      ['sibling focus', 'pressKey', ['Return'], { axFocusedWindow: 1 }],
      ['raise', 'performSecondaryAction', [0, 'Raise'], {}],
      ['coordinate click', 'click', [[10, 10]], {}],
      ['drag', 'drag', [1, 2], {}],
      ['activation chord', 'pressKey', ['Command+Return'], {}],
    ]) await t.test(`D194: no dispatch for ${name}`, async () => {
      const data = { ...across(), ...patch };
      data.windows[0].title = 'Document'; delete data.axFocusedRoot;
      data.axWindows = [{ ...data.trees[7], actions: ['AXRaise'] }, { ...tree, AXWindowNumber: 8 }];
      const [, read, result, sink] = await invoke(data, method, args);
      assert.equal(read.ok, true, JSON.stringify(read));
      assert.equal(result.ok, false, JSON.stringify(result));
        const formatted = formatMacDriverError(result.error, { action: true, method });
        if (name === 'sibling focus') {
          assert.equal(result.error.reason, 'focus-not-bound');
          assert.match(formatted, /focused window.*setValue.*press.*ask/i);
          assert.doesNotMatch(formatted, /select_window/);
        }
        if (name === 'front app') {
          assert.equal(result.error.reason, 'app-frontmost');
          assert.match(formatted, /frontmost.*ask/i);
          assert.doesNotMatch(formatted, /plain keys|select_window/);
        }
        if (['drag', 'coordinate click'].includes(name)) {
        assert.match(result.error.message, /another desktop/);
        assert.match(formatMacDriverError(result.error, { action: true, method }), /Coordinate clicks and drags/);
      }
      assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
    });
    for (const change of ['unchanged', 'desktop', 'stop']) {
      await t.test(`D194: stationary status release after ${change} always balances once`, async () => {
        const [row] = await send(fixture(), [['stationaryRelease', { change }]]);
        assert.deepEqual(row.result?.events, ['42:1', '42:2', ...(change === 'unchanged' ? ['status-cursor-restored'] : [])], JSON.stringify(row));
      });
    }
    const renderer = { renderer: true, lease: { pid: 42, processStart: '1.2', bundleId: 'test.fake', token: 'fixture-token' } };
    await t.test('D194: marked leased full read admits and restores the thin visible renderer', async () => {
      const data = fixture();
      data.trees[7].children = data.trees[7].children.slice(0, 1);
      const [first, read] = await send({ ...data, rendererDirectory: await realpath(root) }, [
        ['getAXState', binding],
        ['getAXState', { ...binding, args: [renderer], desktopObservation: true, read: 'full', settleCapMs: 120 }]]);
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(read.ok, true, JSON.stringify(read));
      assert.equal(read.result.renderer.thin, true);
      assert.deepEqual(read.result.fixtureWrites, [true, false]);
    });
    await t.test('D194: independent combined read can still publish its own map', async () => {
      const [read, map] = await send({ ...fixture(), spaceRegistrar: true }, [
        ['getAXStateAndScreenshot', { ...binding, args: [renderer] }], ['mapPresent']]);
      assert.ok(read.result?.screenshot && read.result?.readId, JSON.stringify(read.error));
      assert.equal(map.result.present, true);
    });
    await t.test('D194: combined follow-up checks the original revision before capture or map replacement', async () => {
      const data = across();
      data.afterRead = { spaceRevision: 17, windows: [{ ...data.windows[0], onScreen: true }] };
      const [, read, key, , combined, map, sink] = await send(data, [
        ['personState', binding], ['getAXState', binding],
        ['pressKey', { ...binding, readId: 1, personToken: true, args: ['Return'], read: 'none' }],
        ['changeDesktopTarget'], ['getAXStateAndScreenshot', { ...binding, args: [renderer], desktopObservation: true }],
        ['mapPresent'], ['spaceMetrics']]);
      assert.equal(read.result.window.onScreen, false);
      assert.equal(key.ok, true, JSON.stringify(key));
      assert.deepEqual(sink.result, { inputs: 0, keys: 2, pointer: 0 }); // down and balancing up
      assert.equal(combined.error?.reason, 'desktop-changed', JSON.stringify(combined));
      assert.equal(combined.error.delivery, 'sent-unverified');
      assert.equal(map.result.present, false);
    });
    await t.test('D194: plain post-read discards a replacement map when the desktop changes', async () => {
      const [, , result, observed, map, sink] = await send({ ...across(), changeDuring: 'plain' }, [
        ['personState', binding], ['getAXState', binding],
        ['typeText', { ...binding, readId: 1, personToken: true, args: ['x'], read: 'none' }],
        ['getAXState', { ...binding, desktopObservation: true }], ['mapPresent'], ['spaceMetrics']]);
      assert.equal(result.ok, true);
      assert.equal(observed.error?.reason, 'desktop-changed', JSON.stringify(observed));
      assert.equal(observed.error.delivery, 'sent-unverified');
      assert.equal(map.result.present, false);
      assert.equal(sink.result.keys, 1);
    });
    for (const changeDuring of ['between', 'after']) {
      await t.test(`D194: a desktop change ${changeDuring} posts stops the call`, async () => {
        const [, read, result, sink] = await invoke({ ...across(), changeDuring }, 'typeText', ['xx']);
        assert.equal(read.ok, true);
        assert.equal(result.error?.reason, 'desktop-changed', JSON.stringify(result));
        assert.equal(result.error.retry, 'read-first');
        if (changeDuring === 'after') assert.equal(result.error.delivery, 'sent-unverified');
        const message = formatMacDriverError(result.error, { method: 'typeText', action: true });
        assert.match(message, /desktop changed.*next=stop-tell-user/i);
        assert.doesNotMatch(message, /select_window/);
        assert.deepEqual(sink.result, { inputs: 0, keys: 1, pointer: 0 });
      });
    }
    for (const changeDuring of ['settle', 'recovered', 'observed', 'separate', 'stop']) {
      await t.test(`D194: desktop switch during follow-up observation (${changeDuring})`, async () => {
        const separate = changeDuring === 'separate';
        const rows = await send({ ...across(), changeDuring }, [['personState', binding], ['getAXState', binding],
          ['typeText', { ...binding, readId: 1, personToken: true, args: ['x'], read: separate ? 'none' : 'full' }],
          ...(separate ? [['getAXState', { ...binding, read: 'full', settleCapMs: 120, settlePriorEffect: true }]] : []),
          ['spaceMetrics']]);
        const result = rows.at(-2);
        assert.deepEqual(rows.at(-1).result, { inputs: 0, keys: 1, pointer: 0 });
        if (changeDuring === 'stop') return assert.equal(result.error?.code, 'USER_STOPPED', JSON.stringify(result));
        assert.equal(result.error?.reason, 'desktop-changed', JSON.stringify(result));
        assert.equal(result.error.delivery, 'sent-unverified');
        assert.match(formatMacDriverError(result.error, { method: 'typeText', action: true }), /desktop changed.*next=stop-tell-user/i);
      });
    }
    for (const subrole of ['AXZoomButton', 'AXFullScreenButton', 'AXMinimizeButton']) {
      await t.test(`D194: gate refuses ${subrole}`, async () => {
        const data = across(); data.axFocusedRoot.children[4].AXSubrole = subrole;
        const [, read, result, sink] = await invoke(data, 'click', [5]);
        assert.equal(read.ok, true);
        assert.equal(result.error?.reason, 'desktop-control', JSON.stringify(result));
        assert.deepEqual(sink.result, { inputs: 0, keys: 0, pointer: 0 });
      });
    }
    for (const [method, args] of [['typeText', ['x']], ['setValue', [3, 'fixture']], ['click', [5]]]) {
      await t.test(`D194: a minimized window refuses ${method} before any dispatch`, async () => {
        const data = across();
        data.axFocusedRoot.AXMinimized = true;
        const [, read, result, sink] = await invoke(data, method, args);
        assert.equal(read.ok, true, JSON.stringify(read));
        assert.equal(result.error?.reason, 'window-minimized', JSON.stringify(result));
        assert.match(formatMacDriverError(result.error, { action: true, method }), /minimized.*restore/i);
        assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
      });
    }
    await t.test('D194: full-screen Space stays readable and refuses input', async () => {
      const data = across(); data.axFocusedRoot.AXFullScreen = true;
      const [, read, result, sink] = await invoke(data, 'typeText', ['x']);
      assert.equal(read.ok, true, JSON.stringify(read));
      assert.equal(result.error?.reason, 'window-full-screen');
      assert.match(formatMacDriverError(result.error, { action: true, method: 'typeText' }), /full.screen.*desktop/i);
      assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
    });
    for (const attr of ['AXMinimized', 'AXFullScreen']) {
      for (const failed of [{ axError: -25204 }, null]) {
        await t.test(`D194: unknown ${attr} on fresh off-desktop bind refuses a press (${failed?.axError ?? 'missing'})`, async () => {
          const data = across();
          data.axWindows = [data.axFocusedRoot]; delete data.axFocusedRoot;
          data.afterRead = { axWindows: [{ ...data.axWindows[0], [attr]: failed }] };
          const [, read, , result, sink] = await send(data, [['personState', binding], ['getAXState', binding],
            ['changeDesktopTarget'], ['click', { ...binding, readId: 1, personToken: true, args: [5], read: 'none' }], ['spaceMetrics']]);
          assert.equal(read.ok, true, JSON.stringify(read));
          assert.equal(result.ok, false, JSON.stringify(result));
          assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
        });
      }
      await t.test(`D194: a failed sample never erases positive ${attr} evidence`, async () => {
        const data = across(), key = attr === 'AXMinimized' ? 'minimized' : 'fullScreen';
        data.windows[0][key] = true;
        data.axFocusedRoot[attr] = { axError: -25204 };
        const [, read, result, sink] = await invoke(data, 'click', [5]);
        assert.equal(read.result?.window[key], true, JSON.stringify(read));
        assert.equal(result.ok, false);
        assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
      });
    }
    for (const [name, afterRead] of [
      ['closed', { windows: [] }],
      ['replaced', { axWindows: [{ ...tree, key: 'replacement' }] }],
      ['document replaced', { axWindows: [{ ...tree, key: 'original', AXDocument: 'file:///other.txt' }] }],
      ['relaunched', { apps: [{ pid: 42, processStart: '2.3' }] }],
      ['desktop changed', { spaceRevision: 17 }],
    ]) await t.test(`D194: ${name} after read`, async () => {
      const data = { ...across(), afterRead };
      data.windows[0].title = 'Document'; delete data.axFocusedRoot;
      data.axWindows = [{ ...data.trees[7], AXTitle: 'Document' }];
      const [, read, , result, sink] = await send(data, [['personState', binding], ['getAXState', binding],
        ['changeDesktopTarget'], ['typeText', { ...binding, readId: 1, personToken: true, args: ['x'], read: 'none' }], ['spaceMetrics']]);
      assert.equal(read.ok, true, JSON.stringify(read));
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(sink.result, { inputs: 0, pointer: 0, keys: 0 });
    });
    for (const [name, state, attributes] of [
      ['current Space', {}, {}],
      ['another Space', { onScreen: false }, {}],
      ['missing optional CG on-screen key', { onScreen: undefined }, {}],
      ['another full-screen Space', { onScreen: false, fullScreen: true }, { AXFullScreen: true }],
      ['current full-screen Space', {}, { AXFullScreen: true }],
      ['current Split View tile', { bounds: { ...window.bounds, width: 50 } }, { AXFullScreen: true }],
      ['minimized window', { onScreen: false }, { AXMinimized: true }],
      ['minimized on-screen metadata', {}, { AXMinimized: true }],
      ['hidden app', { onScreen: false, hidden: true }, {}],
      ['floating window layer', { layer: 3 }, {}],
      ['modal panel layer', { layer: 8 }, {}],
      ['utility window layer', { layer: 19 }, {}],
      ['unsupported window layer', { layer: 24 }, {}],
      ['unknown on-screen state', { onScreen: null }, {}],
      ['unknown hidden state', { hidden: null }, {}],
      ['unknown minimized state', {}, { AXMinimized: null }],
      ['unknown full-screen state', {}, { AXFullScreen: null }],
    ]) await t.test(`${name}: read succeeds, input follows visibility policy`, async () => {
      const data = fixture(state, attributes);
      data.trees['7'].frame = data.windows[0].bounds;
      const rows = await send(data, [['getAXState', binding], action, ['spaceMetrics']]);
      assert.equal(rows[0].ok, true);
      assert.equal(rows[0].result.window.onScreen, Object.hasOwn(state, 'onScreen') ? state.onScreen === undefined ? false : state.onScreen : true);
      assert.equal(rows[0].result.window.minimized, attributes.AXMinimized === undefined ? false : attributes.AXMinimized);
      assert.equal(rows[0].result.window.fullScreen, attributes.AXFullScreen === undefined ? false : attributes.AXFullScreen);
      // A hidden app can retain the exact same AX window on another Space. No AX write is safe there.
      const blocked = state.onScreen === null || attributes.AXMinimized === true ||
        state.onScreen === false && (state.hidden === true || attributes.AXFullScreen === true);
      assert.equal(rows[1].ok, !blocked, JSON.stringify(rows[1]));
      assert.equal(rows[2].result.inputs, blocked ? 0 : 1);
    });
    for (const [method, args, metric] of [['click', [0], 'pointer'], ['doubleClick', [0], 'pointer'],
      ['rightClick', [0], 'pointer'], ['scroll', [4, 'down', 1], 'pointer'],
      ['drag', [1, 2], 'pointer'], ['pressKey', ['Return'], 'keys'], ['typeText', ['x'], 'keys'],
      ['modifiers', [{ keys: ['shift'], state: 'down' }], 'keys'], ['setValue', [3, 'fixture'], 'inputs'],
      ['selectText', [3, 'fixture'], 'inputs'], ['performSecondaryAction', [0, 'Show Menu'], 'inputs']]) {
      for (const onScreen of [true, false]) await t.test(`real ${method} registration onScreen=${onScreen} before its fake sink`, async () => {
        const data = method === 'selectText' ? selectionFixture({ onScreen }) : fixture({ onScreen });
        if (!onScreen) data.spaceRegistrar = true;
        const rows = await send(data, [['getAXState', binding],
          [method, { ...binding, readId: 1, args, read: 'none' }], ['spaceMetrics']]);
        assert.equal(rows[0].ok, true);
        if (!onScreen && ['click', 'doubleClick', 'rightClick', 'scroll', 'drag', 'modifiers', 'performSecondaryAction'].includes(method)) {
          // The window has no AXPress. Its only action opens a menu.
          assert.equal(rows[1].ok, false, JSON.stringify(rows[1]));
          assert.deepEqual(rows[2].result, { pointer: 0, inputs: 0, keys: 0 });
          return;
        }
        assert.equal(rows[1].ok, true, JSON.stringify({ reply: rows[1], sink: rows[2].result }));
        assert.ok(rows[2].result[metric] > 0);
        if (method === 'selectText') assert.deepEqual(rows[1].result.selectedRange, [0, 7]);
      });
    }
    // A missing AX root cannot authorize input.
    await t.test('missing CG key with no AX window gives other-Space advice on read; input fails on the binding', async () => {
      const data = fixture({ onScreen: undefined }); data.axWindows = [];
      const rows = await send(data, [['getAXState', binding], action, ['spaceMetrics']]);
      // id2: with no AX window left that could be the bound one, the read reports the window gone (WINDOW_NOT_FOUND).
      assert.match(rows[0].error.message, /AXWindows.*AXFocusedWindow.*AXMainWindow/);
      assert.doesNotMatch(rows[0].error.message, /bring it to this Space/);
      assert.doesNotMatch(MAC_WINDOW_NOTICES.otherSpace, /bring it to this Space/);
      assert.equal(rows[1].ok, false);
      assert.doesNotMatch(rows[1].error.message, /another Space or off screen/);
      assert.equal(rows[2].result.inputs, 0);
    });
    // gspace1 control: without the move, the same keyboard and guards reach the fake sink.
    await t.test('pressKey with production interval guards reaches the fake sink on the current Space', async () => {
      const data = fixture(); data.productionKeyGuards = true;
      const rows = (await send(data, [['personState', binding], ['getAXState', binding],
        ['pressKey', { ...binding, readId: 1, personToken: true, args: ['Return'], read: 'none' }], ['spaceMetrics']])).slice(1);
      assert.equal(rows[1].ok, true, JSON.stringify(rows[1]));
      assert.ok(rows[2].result.keys > 0, JSON.stringify(rows[2].result));
    });
    // An off-Space window with no candidate still reads as gone. Ambiguous joins refuse too.
    for (const [name, axWindows, code] of [
      ['absent AX window', [], 'WINDOW_NOT_FOUND'], ['wrong AX number', [{ ...tree, AXWindowNumber: 8 }], 'WINDOW_NOT_FOUND'],
      ['wrong AX owner', [{ ...tree, pid: 99 }], 'IDENTITY_UNVERIFIED'],
    ]) await t.test(`off-Space reads fail closed with ${name}`, async () => {
      const data = fixture({ onScreen: false }); data.axWindows = axWindows;
      const rows = await send(data, [['getAXState', binding], ['spaceMetrics']]);
      assert.equal(rows[0].error.code, code);
      assert.match(rows[0].error.message, /AXWindows.*AXFocusedWindow.*AXMainWindow/);
      assert.equal(rows[0].result, undefined); assert.equal(rows[1].result.inputs, 0);
    });
    for (const [name, change] of [
      ['two AX windows with the same number', data => { data.axWindows = [tree, tree]; }],
      ['another CG window with the same bounds', data => {
        data.windows.push({ ...window, windowId: '8' });
        const candidate = { ...tree }; delete candidate.AXWindowNumber;
        data.axWindows = [candidate];
      }],
    ]) await t.test(`D194: an ambiguous off-Space read refuses with ${name}`, async () => {
      const data = fixture({ onScreen: false }); change(data);
      const rows = await send(data, [['getAXState', binding], ['spaceMetrics']]);
      assert.equal(rows[0].ok, false, JSON.stringify(rows[0]));
      assert.equal(rows[0].error.reason, 'ambiguous-window');
      const notice = formatMacDriverError(rows[0].error, { method: 'getAXState' });
      assert.match(notice, /more than one window.*ask/i);
      assert.doesNotMatch(notice, /select_window/);
      assert.equal(rows[1].result.inputs, 0);
    });
  });
