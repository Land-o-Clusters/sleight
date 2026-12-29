// A Stop that lands while a key is down releases it and says so. The keyboard here has the interval checks the shipped
// one has. Without them glide-stop-native could not see that a release asked the stopped request for permission, which
// made 5 of 22 live Stops warn (2026-12-23). No app is started and no OS event is posted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cachedSwiftc, swiftModuleCache } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const entry = String.raw`
let nonce = String(repeating: "a", count: 64)
func run(_ mode: String) throws -> DriverObject {
  let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
  let apps = NSMutableArray(array: [["id": "test.fake", "name": "Fixture", "pid": 42, "processStart": "start"]])
  let row: DriverObject = ["key": "row", "AXRole": "AXRow", "AXTitle": "alpha", "frame": frame, "children": []]
  let core = DriverCore(fixture: ["apps": apps,
    "windows": [["windowId": "7", "pid": 42, "processStart": "start", "app": "Fixture", "title": "Fixture", "bounds": frame,
      "onScreen": true, "layer": 0, "hidden": false]],
    "trees": ["7": ["key": "original", "AXRole": "AXWindow", "AXTitle": "Fixture", "AXMinimized": false, "AXFullScreen": false,
      "frame": frame, "children": [row]]]],
    personProviders: DriverPersonProviders(sample: {
      DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 1, pointerPID: nil)
    }, now: { ProcessInfo.processInfo.systemUptime }, wait: { Thread.sleep(forTimeInterval: $0) }),
    sessionProviders: DriverSessionProviders(dictionary: {
      ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false]
    }, acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { false }))
  let access = DriverTextAccess(application: { _ in "app" as CFString }, isElement: { CFGetTypeID($0) == CFStringGetTypeID() },
    pid: { _ in 42 }, copy: { _, name, _ in
      switch name {
      case kAXFocusedWindowAttribute, kAXFocusedUIElementAttribute: return "original" as CFString
      case kAXRoleAttribute: return "AXWindow" as CFString
      case "AXSheets": return [] as CFArray
      default: return nil
      }
    }, settable: { _, _, _ in false })
  core.keyboardTargetSnapshot = { pid, id, budget, _ in
    try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: "original" as CFString, access: access)
  }
  let owner = DriverFocusSnapshot(pid: 1, processStart: "owner", window: "owner" as CFString)
  let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 }, snapshot: { _ in owner },
    belief: { _, _ in false }, makeEvent: { _ in { _ in } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in },
    restore: { _, _, _ in false }, frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) },
    personInputSince: { _ in false }), trace: { _ in })
  let registry = DriverInputRelease()
  var events = [String](), stopped = false, receipt: Bool?, downs = 0
  // The reader cancels the request first, then releases, as DriverProtocol.serve does.
  func stop() {
    if mode == "typing-new-process" {
      apps[0] = ["id": "test.fake", "name": "Fixture", "pid": 42, "processStart": "another"]
      _ = core.inventory.state()
    }
    stopped = true; receipt = registry.stop()
  }
  let keyboard = DriverKeyboard(layout: { ["a": DriverKeyboardMapping(keyCode: 0, modifiers: [])] }, makeEvent: { spec in
    { _ in
      events.append(spec.type)
      if spec.type == "keyDown" { downs += 1; if mode == "row-fill" || downs == 3 { stop() } }
    }
  }, pause: {}, focus: focus, intervalGuards: { request, core in try core.keyboardIntervalGuards(request) },
    targetSnapshot: { pid, id, budget, _, identity in
      try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: "original" as CFString, access: access, identity: identity)
    }, beforeInput: { _, _ in })
  var id = 0
  func request(_ method: String, _ params: DriverObject, milliseconds: Int = 30000) throws -> DriverRequest {
    id += 1
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method,
      "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + milliseconds], nonce: nonce, previous: id - 1)
    if request.maySendInput {
      request.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
      request.inputRelease = registry
      request.stopCheck = { if stopped { throw DriverFault("USER_STOPPED") } }
    }
    return request
  }
  let binding: DriverObject = ["windowId": "7", "processStart": "start"]
  _ = try core.readTree(binding, request: request("getAXState", binding))
  func input(_ args: [Any], _ extra: DriverObject = [:]) -> DriverObject {
    binding.merging(["readId": 1, "args": args]) { $1 }.merging(extra) { $1 }
  }
  var outcome = "finished"
  func attempt(_ body: () throws -> DriverObject) {
    do { _ = try body() }
    catch let fault as DriverKeyboardFault { outcome = fault.code }
    catch let fault as DriverFault { outcome = fault.code }
    catch { outcome = String(describing: error) }
  }
  switch mode {
  case "typing", "typing-new-process":
    let typing = try request("typeText", input(["aaaaaa"]))
    attempt { try keyboard.handle(typing, core: core) }
  case "held-modifier":
    // The modifier outlives its own call, so its release must not depend on that call's deadline either.
    let hold = try request("modifiers", input([["keys": ["shift"], "state": "down"]]), milliseconds: 1500)
    attempt { try keyboard.handle(hold, core: core) }
    guard outcome == "finished" else { break }
    Thread.sleep(forTimeInterval: 1.7)
    stop()
  case "row-fill":
    // The Stop comes on the fill's first key, before the editor is read.
    core.rowEditorApp = DriverRowAppAccess(app: DriverNode(fake: ["pid": 42], path: "app")) { _, _, _ in throw DriverFault("AX_UNAVAILABLE") }
    let fill = try request("setValue", input([1, "beta"], ["rowFill": true]))
    attempt { try keyboard.fillRow(fill, core: core, semantic: DriverSemantic(beforeInput: { _, _ in })) }
  default: throw DriverFault("INVALID_PARAMS")
  }
  return ["receipt": receipt.map { $0 ? "posted" : "unconfirmed" } ?? "none", "confirmed": registry.confirmed, "outcome": outcome, "events": events]
}
while let mode = readLine() {
  do { print(String(data: try JSONSerialization.data(withJSONObject: run(mode), options: [.sortedKeys]), encoding: .utf8)!) }
  catch { print("{\"failure\":\"\(error)\"}") }
}
`;

const mutants = {
  'interval check in the typing release': ['let releaseIdentity: () throws -> Void = { try core.inventory.checkProcess(originalPid, start: start) }',
    'let releaseIdentity: () throws -> Void = { if CommandLine.arguments.contains("--ask-request") { try request.check() }; try core.inventory.checkProcess(originalPid, start: start) }'],
  'request check in the row fill release': ['let release = {\n                try core.inventory.checkProcess(Int32(pid), start: start)',
    'let release = {\n                if CommandLine.arguments.contains("--ask-request") { try request.check() }\n                try core.inventory.checkProcess(Int32(pid), start: start)'],
  'no identity check at all': ['if !openStage { try releaseIdentity() }', 'if !openStage && !CommandLine.arguments.contains("--any-process") { try releaseIdentity() }'],
};

test('a Stop with a key down releases it, and only a changed process leaves it unconfirmed',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-stop-release-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let source = macDriverSource();
    for (const [name, [before, after]] of Object.entries(mutants)) {
      assert.ok(source.includes(before), 'missing anchor: ' + name);
      source = source.replaceAll(before, after);
    }
    const path = join(root, 'main.swift'), binary = join(root, 'fixture');
    await writeFile(path, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + entry);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(), path, '-o', binary],
      { timeout: 540000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 20 });
    assert.equal(built.status, 0, String(built.stderr).slice(0, 3000));
    const modes = ['typing', 'held-modifier', 'row-fill', 'typing-new-process'];
    const run = (...flags) => {
      const child = spawnSync(binary, flags, { input: modes.join('\n') + '\n', encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
      const rows = child.stdout.trim().split('\n').map(line => JSON.parse(line));
      return Object.fromEntries(modes.map((mode, i) => [mode, rows[i]]));
    };
    const shipped = run();
    t.diagnostic(JSON.stringify(shipped));
    for (const mode of ['typing', 'held-modifier', 'row-fill']) await t.test(mode, () => {
      assert.equal(shipped[mode].receipt, 'posted', 'the release is confirmed');
      assert.equal(shipped[mode].confirmed, true);
      assert.notEqual(shipped[mode].events.at(-1), 'keyDown', 'the key went up again');
    });
    await t.test('typing stops', () => {
      assert.equal(shipped.typing.outcome, 'USER_STOPPED');
      assert.equal(shipped.typing.events.filter(type => type === 'keyDown').length, 3, 'no key after the Stop');
    });
    await t.test('a release into another process is still refused and still warns', () => {
      assert.equal(shipped['typing-new-process'].receipt, 'unconfirmed');
      assert.equal(shipped['typing-new-process'].events.at(-1), 'keyDown', 'nothing was sent to the new process');
    });
    await t.test('a release that asks the stopped request is caught', () => {
      const broken = run('--ask-request');
      for (const mode of ['typing', 'held-modifier', 'row-fill']) assert.equal(broken[mode].receipt, 'unconfirmed', mode);
    });
    await t.test('a release that asks nothing is caught', () => assert.equal(run('--any-process')['typing-new-process'].receipt, 'posted'));
  });
