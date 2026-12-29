import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

const payload = 'café 日本 🙂';
const harness = String.raw`
let config = try! DriverJSON.decode(Data(readLine()!.utf8))
let mode = config["case"] as? String ?? "exact"
let requested = config["text"] as? String ?? "café 日本 🙂"
if mode.hasPrefix("adapter-") {
    var valueReads = 0, copies = 0
    var selected = CFRange(location: 0, length: 0)
    let selectedValue = AXValueCreate(.cfRange, &selected)!
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() },
        pid: { _ in mode == "adapter-foreign" ? 99 : 42 },
        copy: { raw, name, _ in
            copies += 1
            let node = raw as! String
            if name == kAXFocusedUIElementAttribute {
                if mode == "adapter-exact-field" { fatalError("Value readback must use the written object") }
                return mode == "adapter-window-focus" && node == "app" ? nil : "field" as CFString
            }
            if name == kAXRoleAttribute {
                return (node == "window" ? kAXWindowRole : node == "group" ? kAXGroupRole : mode == "adapter-role" ? kAXButtonRole : kAXTextFieldRole) as CFString
            }
            if name == kAXSubroleAttribute { return node == "group" && mode == "adapter-secure" ? "AXSecureTextField" as CFString : nil }
            if name == kAXEnabledAttribute { return mode == "adapter-disabled" ? kCFBooleanFalse : kCFBooleanTrue }
            if name == kAXParentAttribute { return (mode == "adapter-cycle" ? "field" : node == "field" ? "group" : "window") as CFString }
            if name == "AXWindowNumber" { return mode == "adapter-window" ? NSNumber(value: 8) : nil }
            if name == kAXNumberOfCharactersAttribute { return NSNumber(value: mode == "adapter-size" ? 1_048_577 : 0) }
            if name == kAXValueAttribute { valueReads += 1; return mode == "adapter-no-value" ? nil : "" as CFString }
            if name == kAXSelectedTextRangeAttribute { return selectedValue }
            return nil
        })
    var out: DriverObject
    do {
        let sampled = try DriverKeyboard.sampleTextSnapshot(42, "7", 1, true,
            root: mode == "adapter-root" ? "other" as CFString : "window" as CFString, access: access,
            exactField: mode == "adapter-exact-field" ? "field" as CFString : nil)
        out = ["ok": true, "hasValue": sampled.value != nil]
    } catch { out = ["ok": false, "error": ["code": (error as? DriverFault)?.code ?? "unexpected"]] }
    out["valueReads"] = valueReads; out["copies"] = copies
    print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!); exit(0)
}
let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
let windows = NSMutableArray(array: [["windowId": "7", "pid": 42, "processStart": "start", "app": "Fixture", "title": "Untitled", "bounds": frame, "onScreen": true, "layer": 0, "hidden": false]])
let fixture: DriverObject = ["apps": [["id": "test.fake", "name": "Fixture", "pid": 42, "processStart": "start"]], "windows": windows,
    "trees": ["7": ["AXRole": "AXWindow", "AXTitle": "Untitled", "AXMinimized": false, "AXFullScreen": false, "frame": frame, "children": []]]]
var time = 0.0, active = false, downs = 0, ups = 0
let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
    install: { _ in true }, enabled: { true }, secure: { false }, drain: { true }, now: { time }))
var person = DriverPersonProviders.fixture
person.now = { time }
person.witness = witness
person.inputSequence = { 0 }
let core = DriverCore(fixture: fixture, personProviders: person)
var value = "", range = NSRange(location: 0, length: 0)
var retrying = false
let afterPrefix = config["afterPrefix"] as! Int
let movedReceiver = { !retrying && ups >= afterPrefix }
func mappedTarget() -> DriverKeyboardTarget {
    let receiver = "field" as CFString
    return DriverKeyboardTarget(window: "bound" as CFString, responder: receiver, modals: [],
        chain: [DriverKeyboardResponder(element: receiver, role: "AXTextField", subrole: "", identifier: nil, frame: nil, textInput: true)])
}
core.keyboardTargetSnapshot = { _, _, _, _ in mappedTarget() }
core.keyboardAncestorAccess = DriverTextAccess(application: { _ in "app" as CFString },
    isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { node, attr, _ in
        let name = node as! String
        switch attr {
        case kAXFocusedUIElementAttribute where name == "app": return (movedReceiver() ? "suggestion" : "field") as CFString
        case kAXRoleAttribute: return (["suggestion": "AXMenuItem", "list": "AXMenu", "bound": "AXWindow"][name] ?? "AXTextField") as CFString
        case kAXSubroleAttribute where name == "suggestion": return "AXUnknown" as CFString
        case kAXParentAttribute:
            return ["suggestion": "list", "list": "field", "field": "bound"][name].map { $0 as CFString }
        case kAXEnabledAttribute: return kCFBooleanTrue
        case kAXValueAttribute:
            if name == "suggestion" { fatalError("New receiver value must never be read") }
            return (retrying ? value : config["recordedValue"] as! String) as CFString
        default: return nil
        }
    })
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: movedReceiver() ? 9 : 1, processStart: "owner", window: "owner" as CFString) },
    belief: { _, _ in active }, makeEvent: { state in { pid in active = state; precondition(pid == 42) } },
    now: { time }, pause: { time += $0 }, restore: { _, _, _ in true },
    frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in false }),
    trace: { _ in })
let keyboard = DriverKeyboard(layout: { [:] }, makeEvent: { spec in { pid in
    precondition(pid == 42)
    if spec.type == "keyDown" {
        downs += 1
        let insert = spec.unicode ?? ""
        value = (value as NSString).replacingCharacters(in: range, with: insert)
        range = NSRange(location: range.location + insert.utf16.count, length: 0)
    } else { ups += 1 }
} }, pause: { time += 0.004 }, focus: focus,
    textSnapshot: { pid, window, _, includeValue, _ in
        precondition(pid == 42 && window == "7")
        return DriverTextSnapshot(element: (movedReceiver() ? "suggestion" : "field") as CFString,
            window: "bound" as CFString, value: includeValue ? value : nil, selection: includeValue ? range : nil)
    }, targetSnapshot: { _, _, _, _, _ in mappedTarget() }, beforeInput: { _, _ in })
let nonce = String(repeating: "a", count: 64)
func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method,
        "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: nonce, previous: id - 1)
    if request.maySendInput { request.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil)) }
    return request
}
let binding: DriverObject = ["windowId": "7", "processStart": "start"]
_ = try core.readTree(binding, request: request(1, "getAXState", binding))
var params = binding; params["readId"] = 1; params["args"] = [requested]
if config["unscoped"] as? Bool != true { params["textCell"] = 10 }
var out: DriverObject
do { out = ["ok": true, "result": try keyboard.handle(request(2, "typeText", params), core: core)] }
catch let failure as DriverKeyboardFault { out = ["ok": false, "error": failure.json] }
catch { out = ["ok": false, "error": ["code": (error as? DriverFault)?.code ?? "unexpected"]] }
retrying = true
let before = downs
if config["unscoped"] as? Bool != true { params["textCell"] = config["retryCell"] }
params["args"] = [config["retryText"] as! String]
let read = try core.readTree(binding, request: request(3, "getAXState", binding))
params["readId"] = read["readId"]
var retry: DriverObject
do { retry = ["result": try keyboard.handle(request(4, "typeText", params), core: core)] }
catch let failure as DriverKeyboardFault { retry = ["error": failure.json] }
catch let failure as DriverFault { retry = ["error": ["code": failure.code, "message": failure.message]] }
retry["newDowns"] = downs - before
out["repeat"] = retry
print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
`;

test('native text receiver and secure ancestry with inert OS adapters', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-unicode-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let composed = macDriverSource();
  const recoveryMutants = {
    loop: ['try core.textRecovery.check(attempt, request)', '_ = core.textRecovery'],
    role: ['if let role = role, roles.contains(role) { facts["role"] = role }', '_ = role'],
    subrole: ['if let subrole = raw as? String, subroles.contains(subrole) { facts["subrole"] = subrole }', '_ = raw'],
    window: ['facts["sameWindow"] = CFEqual(node, attempt.window) ? "yes" : "no"', 'facts["sameWindow"] = "unknown"'],
    attachment: ['if CFEqual(node, attempt.field), popup { facts["attachedPopup"] = "yes" }', '_ = popup'],
    partial: ['facts["oldPartial"] = value.utf16.starts(with: prefix.utf16) ? "yes" : "no"', '_ = (value, prefix)'],
  };
  if (process.env.GPT1B_MUTANT) {
    assert.ok(Object.hasOwn(recoveryMutants, process.env.GPT1B_MUTANT), 'known GPT1B mutant');
    const [before, after] = recoveryMutants[process.env.GPT1B_MUTANT];
    assert.equal(composed.split(before).length, 2, 'one GPT1B mutation seam');
    composed = composed.replace(before, after);
  }
  const at = composed.lastIndexOf('\ndriverMain()');
  assert.notEqual(at, -1);
  const source = join(root, 'unicode.swift'), binary = join(root, 'unicode');
  await writeFile(source, composed.slice(0, at) + '\n' + harness);
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary], {
    encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr); t.diagnostic(`binaryBytes=${(await stat(binary)).size}`);
  const run = (scenario = 'exact', text = payload, extra = {}) => {
    const result = spawnSync(binary, [], { input: JSON.stringify({ case: scenario, text, ...extra }) + '\n',
      encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    assert.equal(result.status, 0, result.stderr);
    const trace = result.stderr.trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.ok(trace.every(row => row.event === 'text-epoch-proof'), result.stderr);
    return { ...JSON.parse(result.stdout), epochTrace: trace };
  };
  // D157 (strip1a) deleted the text-receiver and retype fences, so the GPT1B mapped retry replays are gone.
  await t.test('native field binding refuses unsafe ancestry before reading values', () => {
    for (const [scenario, code] of [['secure', 'SECURE_FIELD'], ['foreign', 'IDENTITY_CHANGED'],
      ['window', 'KEY_FOCUS_UNAVAILABLE'], ['root', 'KEY_FOCUS_UNAVAILABLE'], ['role', 'KEY_FOCUS_UNAVAILABLE'],
      ['disabled', 'KEY_FOCUS_UNAVAILABLE'], ['cycle', 'KEY_FOCUS_UNAVAILABLE']]) {
      const row = run('adapter-' + scenario);
      assert.equal(row.ok, false); assert.equal(row.error.code, code); assert.equal(row.valueReads, 0);
      assert.ok(row.copies < 210);
    }
    for (const scenario of ['exact', 'no-value', 'size', 'window-focus', 'exact-field']) {
      const row = run('adapter-' + scenario); assert.equal(row.ok, true);
      assert.equal(row.hasValue, ['exact', 'window-focus', 'exact-field'].includes(scenario)); assert.equal(row.valueReads, scenario === 'size' ? 0 : 1);
    }
  });
});
