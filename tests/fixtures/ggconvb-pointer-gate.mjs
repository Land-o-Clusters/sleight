// ggconvB: the production runtime, registrar and pointer route against the
// real gate core with its fixture counter (-D SLEIGHT_DRIVER_FIXTURES). The
// head build applies batch B's proposed pointer proofs to DriverGate.swift
// (ggconvb-gate-pointer.mjs); the core alone refuses every pointer intent.
// The base build compiles the D61 pin's sources unchanged with a recording
// sink, since the base has no gate. Nothing here posts input.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';
import { DRIVER_CODES } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { clockedDriver } from '../helpers/gate-replay-clock.mjs';

const nativeRoot = new URL('../../plugins/sleight/lib/mac-driver/native/', import.meta.url);
const nativePath = 'plugins/sleight/lib/mac-driver/native/';
const git = args => spawnSync('/usr/bin/git', args, { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });

// The legacy sink records the base's events; the head passes no sink, so the
// registrar uses the production DriverPointerNativeSink and its gate edge.
const recordingSink = method => String.raw`
final class RecordingSink: DriverPointerSink {
    final class Prepared: DriverPointerPrepared {
        let steps: [DriverPointerStep]
        init(_ steps: [DriverPointerStep]) { self.steps = steps }
        func ${method}(_ index: Int) throws {
            let e = steps[index].event
            events.append("42:" + String(e.type.rawValue))
        }
        // The legacy unwind posts the prepared up (a press never outlives a failure).
        func release(_ index: Int) throws { events.append("42:" + String(CGEventType.leftMouseUp.rawValue)) }
    }
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { Prepared(steps) }
}
`;

const main = (head) => String.raw`
var events: [String] = []
let input = try DriverJSON.decode(Data(readLine()!.utf8))
let directReveal = input["directReveal"] as? Bool == true
let nonce = String(repeating: "a", count: 64)
${head ? String.raw`
var hitXs = [Double]()
let replayDrain = ReplayDrain(input["drainHostMs"] as? Int)
// The isolated drain starts at zero. Subtracting a large uptime from
// uptime + 0.050 can round a nominal equality down below the threshold.
let proofOnly = input["proofOnly"] as? Bool == true
let zeroOrigin = proofOnly && input["defaultProvider"] as? Bool != true
var proofTime = 0.0
func fixtureDrain() -> Bool {
    if proofOnly {
        let seconds = Double(input["drainMs"] as! Int) / 1000
        if zeroOrigin { proofTime += seconds } else { GateReplayClock.wait(seconds) }
    }
    return replayDrain.complete() && input["failedDrain"] as? Bool != true
}
` : ''}
var witnessProviders = DriverWitnessProviders(preflight: { true },
    install: { _ in true }, enabled: { true }, secure: { false },
    drain: ${head ? 'fixtureDrain' : '{ true }'})
${head ? 'if zeroOrigin { witnessProviders.now = { proofTime } }' : ''}
let witness = DriverInputWitness(providers: witnessProviders)
${head ? 'let firstProof = proofOnly ? witness.proof() : nil' : ''}
// The person types while a drag waits between two moves: "elsewhere" in the app in front, "here" in the app Glide drives,
// or presses Escape. The driver's next guard is the first to see the counter.
let typing = input["typing"] as? String
var typedKeys: UInt64 = 5, typingTicks = 0, escapeDown = false
func personTick() {
    guard let typing, typing != "building" else { return }
    typingTicks += 1
    if typing == "elsewhere" ? typingTicks % 4 == 0 : typingTicks == 4 { typedKeys += 1; escapeDown = typing == "escape" }
}
func personBuilding() { if typing == "building" { typedKeys += 1 } }
var personProviders = DriverPersonProviders(sample: {
    typing == nil ? DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 42, pointerPID: nil)
        : DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: typing == "here" && typedKeys > 5 ? 42 : 99,
                             pointerPID: 99, keyboardHeld: false, pointerHeld: false)
}, ${head ? 'wait: GateReplayClock.wait, ' : ''}inputSequence: { witness.proof().sequence }, witness: witness)
// "building": the key falls while the gate builds an event, after its own look at the person.
${head ? 'DriverGateFixtureCounter.shared.setPointerConstruction { personBuilding() }' : ''}
${head ? 'if typing != nil { personProviders.hidCounters = { [10: typedKeys] }; personProviders.escapeHeld = { escapeDown } }' : ''}
let core = DriverCore(fixture: input["fixture"] as? DriverObject, personProviders: personProviders)
let runtime = DriverRuntime(core: core, nonce: nonce)
func directRevealFixtureFrame(_ node: DriverNode) -> CGRect? {
    guard directReveal, node.fake?["key"] as? String == "source",
          let tree = (core.inventory.fixture?["trees"] as? DriverObject)?["7"] as? DriverObject,
          let first = (tree["children"] as? [DriverObject])?.first else { return nil }
    return driverRect(first["frame"])
}
let front = DriverFocusSnapshot(pid: input["behind"] as? Bool == true ? 99 : 42, processStart: "1.2", window: nil)
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    ${head ? '' : 'secureInput: { false }, '}heldModifiers: { 0 },
    snapshot: { _ in front }, belief: { _, _ in false }, makeEvent: { on in { _ in ${head ? 'events += DriverGateFixtureCounter.shared.drain(); ' : ''}events.append(on ? "activation" : "deactivation") } },
    now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
    frontmost: { front }, personInputSince: { _ in false }, targetPersonWatch: false))
func hit(_ point: CGPoint) -> DriverNode? {
    func walk(_ node: DriverObject, path: String, parent: DriverObject?) -> DriverNode? {
        let f = node["frame"] as! DriverObject
        guard CGRect(x: f["x"] as! Double, y: f["y"] as! Double, width: f["width"] as! Double,
                     height: f["height"] as! Double).contains(point) else { return nil }
        var current = node
        if let parent { current["AXParent"] = parent }
        for (i, child) in (node["children"] as? [DriverObject] ?? []).enumerated().reversed() {
            if let found = walk(child, path: path + "/" + String(i), parent: current) { return found }
        }
        return DriverNode(fake: current, path: path)
    }
    let tree = ((core.inventory.fixture!["trees"] as! DriverObject)["7"] as! DriverObject)
    let path = directReveal ? core.maps["7"]?.root.path ?? "7" : "7"
    return walk(tree, path: path, parent: nil)
}
// Fixture AX: fake nodes advertise a press; effects are recorded, never sent.
var access = DriverSemanticAccess.system
access.parent = { node, request in
    // A parent the app can't name answers as the live adapter does.
    if (node.fake?["AXParent"] as? DriverObject)?["axError"] != nil { _ = try node.attributes(["AXParent"], request: request, strict: true) }
    if let parent = node.fake?["AXParent"] as? DriverObject, let separator = node.path.lastIndex(of: "/") {
        return DriverNode(fake: parent, path: String(node.path[..<separator]))
    }
    return core.maps["7"]?.elements.values.first(where: { $0.node.same(node) })?.parent
}
access.actionNames = { node, _ in node.fake?["actions"] as? [String] ?? ["AXPress"] }
access.secondaryActions = { _, _ in [] }
access.${head ? 'fixtureAction' : 'perform'} = { _, name, _ in events.append("ax:" + name) }
access.${head ? 'fixtureWrite' : 'set'} = { _, name, _, _ in events.append("ax-set:" + name) }
// The head passes the production sink, whose only edge is DriverGate.post.
runtime.registerRuntimeInputs(pointerSink: ${head ? 'DriverPointerNativeSink()' : 'RecordingSink()'}, pointerFocus: focus,
    semantic: DriverSemantic(access: access, beforeInput: { _, _ in }), coordinateHitTest: { hit($0) })
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "settle") { _, core in
    // What the app shows once the first action has reached it.
    if let after = input["after"] as? DriverObject, var trees = core.inventory.fixture?["trees"] as? DriverObject { trees["7"] = after; core.inventory.fixture!["trees"] = trees }
    return ["settled": true, "reason": "quiet"]
}
${head ? String.raw`
DriverGateFixtureCounter.shared.setAXEffect { _, action, _ in
    guard (directReveal || input["reveal"] as? Bool == true), action == "AXScrollToVisible" else { return }
    var fixtures = core.inventory.fixture!, trees = fixtures["trees"] as! DriverObject
    var root = trees["7"] as! DriverObject
    let frame: DriverObject = ["x": 20.0, "y": 20.0, "width": 120.0, "height": 60.0]
    if directReveal {
        var children = root["children"] as! [DriverObject]
        children[0]["frame"] = frame
        if input["replaceAfterReveal"] as? Bool == true { children[0]["key"] = "replacement" }
        root["children"] = children
    } else {
        var scroller = (root["children"] as! [DriverObject])[0]
        var web = (scroller["children"] as! [DriverObject])[0]
        var target = (web["children"] as! [DriverObject])[0]
        target["frame"] = frame
        web["children"] = [target]; scroller["children"] = [web]; root["children"] = [scroller]
    }
    trees["7"] = root; fixtures["trees"] = trees; fixtures["axWindows"] = [root]
    core.inventory.fixture = fixtures
}
` : ''}
var lineage: Any? = nil
var outputs: [DriverObject] = [], clicked = [Double]()
// "again": the arguments of more actions of the same kind, each on the read the one before it left.
let again = input["again"] as? [[Any]] ?? []
for (index, method) in (["getAXState"] + Array(repeating: input["method"] as! String, count: 1 + again.count)).enumerated() {
    var params: DriverObject = ["windowId": "7", "processStart": "1.2"]
    var raw: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": index + 1,
        "method": method, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 20000]
    if index > 0 {
        let person = try core.person.state(window: core.inventory.bound(params))
        params["personToken"] = person["token"]
        params["readId"] = 1; params["read"] = "full"; params["settleCapMs"] = 0
        params["args"] = index > 1 ? again[index - 2] : input["args"]
        if index > 1 { params["readId"] = core.maps["7"]?.id }
        if input["reveal"] as? Bool == true {
            let target = core.maps["7"]!.elements.values.first { $0.node.fake?["key"] as? String == "source" }!
            params["args"] = [target.number]; params["revealPress"] = target.number
        }
        if directReveal {
            let target = core.maps["7"]!.elements.values.first { $0.node.fake?["key"] as? String == "source" }!
            params["args"] = [target.number, ["mouseButton": "left", "clickCount": 1]]
        }
        if let option = input["selectOption"] { params["selectOption"] = option }
        if let lineage, input["noLineage"] as? Bool != true { raw["readLineages"] = ["input": lineage] }
    }
    // "moved": where rows stand by the time of the click, by key. Null is an element that is gone.
    ${head ? String.raw`if index == 1, let moved = input["moved"] as? DriverObject {
        for element in core.maps["7"]!.elements.values {
            guard let key = element.node.fake?["key"] as? String, let frame = moved[key] else { continue }
            element.node.fake!["frame"] = frame as? DriverObject
        }
    }` : ''}
    raw["params"] = params
    let request = try DriverRequest(raw, nonce: nonce, previous: index)
    if index > 0, input["noRegistry"] as? Bool != true { request.inputRelease = ${head ? 'runtime.inputRelease' : 'DriverInputRelease()'} }
    // D83 controls: the request's registry is latched or yielding before the action.
    if index > 0, input["registry"] as? String == "stopped" { _ = request.inputRelease?.stop() }
    if index > 0, input["registry"] as? String == "yielding" { request.inputRelease?.yieldForPerson() }
    request.parentAdmission = {}
    var reply: DriverObject
    do {
        let result = try request.withSessionCheck({}) { try runtime.handle(request) }
        if index == 0 || !again.isEmpty { lineage = result["inputLineage"] ?? lineage }
        clicked.append(ProcessInfo.processInfo.systemUptime)
        reply = runtime.replyEnvelope(request, result: result)
    } catch let fault as DriverFault {
        reply = runtime.replyEnvelope(request, error: fault)
        reply["site"] = fault.diagnosticSite
    }
    ${head ? String.raw`
    events += DriverGateFixtureCounter.shared.drain()
    reply["hitXs"] = hitXs
    if proofOnly || index == 1 && input["drainHostMs"] != nil {
        if index == 1 { replayDrain.check() }
        let proof = firstProof ?? witness.proof()
        if proofOnly { reply["drainSeconds"] = [proof.startedAt, proof.at] }
        reply["proof"] = ["up": proof.up, "reason": proof.reason, "generation": proof.lossGeneration] as DriverObject
    }
    ` : ''}
    reply["events"] = events; events = []
    ${head ? 'if index > 0, let point = core.lastClick?.point { reply["point"] = [Double(point.x), Double(point.y)] }' : ''}
    if !again.isEmpty { reply["at"] = clicked.last${head ? '; DriverGate.retire(request)' : ''} } // The reply closes the ticket.
    if index > 0 { reply["releaseConfirmed"] = request.inputRelease?.confirmed ?? false }
    outputs.append(reply)
    if input["proofOnly"] as? Bool == true { break }
}
print(String(data: try JSONSerialization.data(withJSONObject: outputs), encoding: .utf8)!)
`;

// Each mutant names the route skipping or weakening the gate, or a dropped
// base check. Its anchor must match the head source exactly once.
export const mutants = {
  'skip-gate': ['DriverPointer.swift', 'do { hold = try DriverGate.post(intent, handle) }',
    'do { hold = nil; _ = (intent, handle, belief) }'],
  'advance-on-refusal': ['DriverPointer.swift', 'do { try prepared.send(index) } catch {',
    'do { try? prepared.send(index); if index < 0 { throw DriverPointer.fault("X", "X") } } catch {'],
  'refused-is-sent': ['DriverPointer.swift', 'attempted = wasAttempted; pending = wasPending', '_ = (wasAttempted, wasPending)'],
  'no-release': ['DriverPointer.swift', `            heldLock.withLock { releasedEarly = true }
            try DriverGate.unhold(hold, cleanup: true)`, `            heldLock.withLock { releasedEarly = true }
            _ = hold`],
  'no-legacy-dispatch': ['DriverPointer.swift', 'try fromCore { try registry.preflightGatedEffect("pointer", beforeSend: beforeSend) }',
    'try beforeSend?()'],
  'unbound-target': ['DriverPointer.swift', 'target.start = binding(args[0], endpoint: 0, point:',
    'target.start = .unbound; _ = binding(args[0], endpoint: 0, point:'],
};

// A key falls after the wait between two drag events and before the guard that follows it.
const personTicks = source => {
  const wait = 'GateReplayClock.wait(min(0.02, max(0, until - ProcessInfo.processInfo.systemUptime)))';
  assert.equal(source.split(wait).length, 2, 'one drag spacing wait');
  const build = 'let type: CGEventType = plan.phase == .move ?';
  assert.equal(source.split(build).length, 2, 'one drag event construction');
  return source.replace(wait, wait + '; personTick()').replace(build, 'personBuilding(); ' + build);
};

const contract = codes => 'let driverBuild = "fixture"\nlet driverAPIVersion = 1\nlet driverMaxBudgetMs = 30000\n' +
  'let driverSessionExemptMethods: Set<String> = []\nlet driverContainerKeyNote = ""\nlet driverSelectionNote = ""\n' +
  `let driverNoFocusNote = ""\nlet driverNoPageNote = ""\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]\n`;

// base: a commit compiled with the recording sink; otherwise the head with the core's fixture counter.
export function compilePointerGateFixture({ base, mutant, typecheckOnly = false, revision = base, observe = text => text } = {}) {
  const dir = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-ggconvb-')));
  const source = join(dir, 'PointerGate.swift'), binary = join(dir, 'pointer-gate');
  const names = revision
    ? git(['ls-tree', '--name-only', revision, nativePath]).stdout.split('\n').map(p => p.split('/').at(-1))
    : readdirSync(nativeRoot);
  const files = names.filter(name => /^Driver[A-Za-z0-9]*\.swift$/.test(name) && name !== 'DriverMain.swift').sort();
  const body = files.map(name => {
    let text = revision ? git(['show', `${revision}:${nativePath}${name}`]).stdout : readFileSync(new URL(name, nativeRoot), 'utf8');
    assert.ok(text.length > 100, name);
    if (name === 'DriverInventory.swift') text = text.replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
    if (!base && name === 'DriverTree.swift') {
      const frame = 'before deadline: Double? = nil) throws -> CGRect {';
      assert.equal(text.split(frame).length, 2, 'one Direct reveal fixture frame anchor');
      text = text.replace(frame, frame + '\n        if let live = directRevealFixtureFrame(self) { return live }');
      const fake = '    let fake: DriverObject?\n'; assert.equal(text.split(fake).length, 2, 'one fake node'); text = text.replace(fake, '    var fake: DriverObject?\n');
    }
    if (mutant && mutants[mutant][0] === name) {
      const [, from, to] = mutants[mutant];
      assert.equal(text.split(from).length, 2, `${mutant} anchor`); text = text.replace(from, to);
    }
    return `#sourceLocation(file: "${name}", line: 1)\n${text}\n#sourceLocation()\n`;
  }).join('\n');
  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',');
  const drain = readFileSync(new URL('./replay-drain.swift', import.meta.url), 'utf8');
  writeFileSync(source, observe(contract(codes) + (base ? body + recordingSink('post') + main(false) : personTicks(clockedDriver(body)) + '\n' + drain + main(true))));
  const flags = base ? [] : ['-D', 'SLEIGHT_DRIVER_FIXTURES'];
  if (typecheckOnly) {
    const checked = spawnSync('/usr/bin/nice', ['-n', '15', '/usr/bin/xcrun', 'swiftc', '-typecheck', ...flags,
      '-module-cache-path', join(dir, 'cache'), source], { encoding: 'utf8', timeout: 900000, killSignal: 'SIGKILL', maxBuffer: 1 << 24 });
    return { status: checked.status, errors: (checked.stderr || '').split('\n').filter(line => / error: /.test(line)) };
  }
  const result = cachedSwiftc('/usr/bin/nice', ['-n', '15', '/usr/bin/xcrun', 'swiftc', ...flags,
    '-module-cache-path', join(dir, 'cache'), source, '-o', binary],
  { encoding: 'utf8', timeout: 900000, killSignal: 'SIGKILL', maxBuffer: 1 << 24 });
  assert.equal(result.status, 0, (result.stderr || String(result.error)).slice(0, 20000));
  return Object.assign(input => {
    const reply = spawnSync(binary, [], { input: JSON.stringify(input) + '\n', encoding: 'utf8', timeout: 20000,
      killSignal: 'SIGKILL', maxBuffer: 1 << 24 });
    assert.equal(reply.status, 0, (reply.stderr || String(reply.error)).slice(-4000));
    return JSON.parse(reply.stdout);
  }, { binary });
}
