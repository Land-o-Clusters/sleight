// No system providers are executed. The harness reads no desktop state and posts no input.
func check(_ name: String, _ pass: @autoclosure () throws -> Bool) {
    let row: DriverObject = ["name": name, "pass": (try? pass()) ?? false]
    let data = try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
    FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
}
func faultCode(_ work: () throws -> Void) -> String {
    do { try work(); return "none" } catch let fault as DriverFault { return fault.code } catch { return "unexpected" }
}
final class SettleFixture {
    var now = 0.0
    var events: [(Double, DriverSettleNotification)] = []
    var changes: [(Double, String?)] = [(0, "initial")]
    var hasWebArea = false
    var busy: [(Double, Int)] = [(0, 0)]
    var windows: [(Double, String?)] = [(0, nil)]
    var images: [(Double, String)] = [(0, "pixels")]
    var digestTimes: [Double] = [], captureTimes: [Double] = [], windowTimes: [Double] = []
    var stopped = 0, started = 0, complete = true
    var completeAt = Double.infinity
    var personReason = "person-took-over"
    var personFault = false, personDelay = 0.0
    var personProvider: (() throws -> String?)?
    var inputAdmitted = false
    var browserWindow = false
    var deadline = Double.infinity, personAt = Double.infinity
    var treeProvider: ((Double) throws -> DriverSettleTree)?
    var treeFault: String?
    var captureFault: String?
    var failTree = false, failCapture = false, failObserve = false
    var delayedTree = 0.0, delayedCapture = 0.0
    var startupEvent = false
    var limited = false
    var baseline: DriverSettleTree?
    var delivered = Set<Int>()
    func latest<T>(_ rows: [(Double, T)]) -> T { rows.last(where: { $0.0 <= now })!.1 }
    func run(_ params: DriverObject = [:]) throws -> DriverObject {
        let options = try DriverSettleOptions(params)
        var receive: ((DriverSettleNotification) -> Void)?
        func deliver() {
            for (index, event) in self.events.enumerated() where event.0 <= self.now && self.delivered.insert(index).inserted { receive?(event.1) }
        }
        return try DriverSettle.run(options, baseline: baseline, inputAdmitted: inputAdmitted,
            browserWindow: browserWindow, providers: DriverSettleProviders(
            now: { self.now }, wait: { ms in
                self.now += ms; deliver()
            }, check: { if self.now >= self.deadline { throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true) } },
            person: {
                self.now += self.personDelay
                if let provider = self.personProvider { return try provider() }
                if self.personFault { throw DriverFault("DRIVER_INTERNAL") }
                return self.now >= self.personAt ? self.personReason : nil
            },
            observe: { callback in
                self.started += 1
                if self.failObserve { throw DriverFault("AX_UNAVAILABLE") }
                receive = callback
                if self.startupEvent { self.now += 100; callback(.change) }
                return { self.stopped += 1; receive = nil }
            }, tree: { _ in
                self.digestTimes.append(self.now); self.now += self.delayedTree
                if let provider = self.treeProvider { return try provider(self.now) }
                if let code = self.treeFault { throw DriverFault(code) }
                if self.failTree { throw DriverFault("IDENTITY_CHANGED") }
                return DriverSettleTree(digest: self.latest(self.changes), busyElements: self.latest(self.busy),
                    complete: self.complete || self.now >= self.completeAt, limited: self.limited, hasWebArea: self.hasWebArea,
                    webDocument: self.hasWebArea ? "fixture-page" : nil)
            }, capture: {
                self.captureTimes.append(self.now); self.now += self.delayedCapture
                if let code = self.captureFault { throw DriverFault(code) }
                if self.failCapture { throw DriverFault("SCREEN_RECORDING_REQUIRED") }
                return self.latest(self.images)
            }, primaryWindow: { self.windowTimes.append(self.now); return self.latest(self.windows) }, drain: { deliver() }))
    }
}
func settle(_ name: String, _ setup: (SettleFixture) -> Void = { _ in }, _ params: DriverObject = [:],
            _ want: (DriverObject, SettleFixture) -> Bool) {
    let fixture = SettleFixture(); setup(fixture)
    do { let value = try fixture.run(params); check(name, want(value, fixture)) }
    catch { check(name, false) }
}

settle("no AX changes require two matching captures 100 ms apart", { _ in }, [:]) { v, f in
    v["reason"] as? String == "matching-captures" && v["settled"] as? Bool == true &&
    f.captureTimes == [120, 220] && f.stopped == 1 && v["quietBasis"] as? String == "captures"
}
settle("tree digest polls run every 50 ms without replacing the retained read", { $0.changes = [(0, "a"), (50, "b")] }) { v, f in
    v["reason"] as? String == "quiet" && v["elapsedMs"] as? Double == 170 && f.digestTimes == [0, 50, 100, 150] && f.captureTimes.isEmpty && v["quietBasis"] as? String == "digest"
}
settle("digest work does not add another 50 ms to the poll cadence", { $0.delayedTree = 5; $0.changes = [(0, "a"), (50, "b")] }) { v, f in
    v["reason"] as? String == "quiet" && f.digestTimes == [0, 50, 100, 150]
}
for event in [DriverSettleNotification.change, .scroll] {
    settle("notification resets quiet: \(event)", { $0.events = [(100, event)] }, ["includeScroll": event == .scroll]) { v, f in
        v["reason"] as? String == "quiet" && v["elapsedMs"] as? Double == 220 && f.captureTimes.isEmpty && v["quietBasis"] as? String == "notification"
    }
}
settle("scroll notifications do not reset quiet by default", { $0.events = [(100, .scroll)] }) { v, f in
    v["reason"] as? String == "matching-captures" && f.captureTimes == [120, 220]
}
settle("notification after first capture invalidates its comparison", { $0.events = [(150, .change)] }) { v, f in
    v["reason"] as? String == "quiet" && v["elapsedMs"] as? Double == 270 && f.captureTimes == [120]
}
settle("notification queued during a tree poll resets quiet before returning", { f in
    f.delayedTree = 40; f.changes = [(0, "a"), (50, "b")]; f.events = [(220, .change)]
}) { v, f in
    v["reason"] as? String == "quiet" && f.now >= 360 && f.stopped == 1
}
settle("notification queued during the second capture invalidates matching pixels", { f in
    f.delayedCapture = 20; f.events = [(250, .change)]
}) { v, f in
    v["reason"] as? String == "quiet" && f.now >= 380 && f.captureTimes == [120, 240]
}
settle("budget-limited digest reports notification-none without capture permission or notifications", { f in
    f.complete = false; f.limited = true; f.failCapture = true
}) { v, f in
    v["reason"] as? String == "quiet" && v["digestComplete"] as? Bool == false && f.now == 120 && f.captureTimes == [120] && v["quietBasis"] as? String == "notification-none"
}
settle("budget-limited quiet still restarts for notifications", { f in
    f.complete = false; f.limited = true; f.events = [(100, .change)]
}) { v, f in v["reason"] as? String == "quiet" && f.now == 220 }
settle("budget-limited digest tries captures when no notification arrived", { f in
    f.complete = false; f.limited = true
}) { v, f in
    v["reason"] as? String == "matching-captures" && v["quietBasis"] as? String == "captures" && f.captureTimes == [120, 220]
}
settle("changed partial prefix resets notification quiet without a capture grant", { f in
    f.complete = false; f.limited = true; f.failCapture = true; f.changes = [(0, "a"), (100, "b")]
}) { v, f in
    v["reason"] as? String == "quiet" && v["quietBasis"] as? String == "notification-none" && f.now == 220 && f.captureTimes == [220]
}
settle("budget-limited digest without an observer cannot claim quiet", { f in
    f.complete = false; f.limited = true; f.failObserve = true
}, ["capMs": 250]) { v, f in v["reason"] as? String == "cap" && f.now == 250 }
settle("a bound browser cannot use native notification fallback even when the walk misses the web area", { f in
    f.browserWindow = true; f.complete = false; f.limited = true; f.events = [(100, .change)]
}, ["capMs": 250]) { v, f in v["settled"] as? Bool == false && f.now == 250 && f.captureTimes.isEmpty }
settle("native post-input wait keeps the matching captures fallback", { f in
    f.inputAdmitted = true; f.complete = false; f.limited = true; f.hasWebArea = true
}, ["capMs": 250]) { v, f in
    v["reason"] as? String == "matching-captures" && v["settled"] as? Bool == true && f.captureTimes == [120, 220]
}
settle("read-time digest sees action completed before the first poll without captures", { f in
    f.baseline = DriverSettleTree(digest: "before", busyElements: 0, complete: true)
    f.failCapture = true
}) { v, f in v["reason"] as? String == "quiet" && f.now == 120 && f.captureTimes.isEmpty }
settle("unchanged read-time digest still needs visual evidence", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
}) { v, f in v["reason"] as? String == "matching-captures" && f.captureTimes == [120, 220] }
settle("changing AX tree resets every quiet window", { $0.changes = [(0, "a"), (50, "b"), (100, "c"), (200, "d")] }) { v, _ in
    v["reason"] as? String == "quiet" && v["elapsedMs"] as? Double == 320
}
settle("never quiet notifications return the normal cap", { f in f.events = stride(from: 50.0, through: 1500, by: 50).map { ($0, .change) } }) { v, f in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false && f.now == 1500 && f.stopped == 1
}
settle("busy progress extends normal cap and reports peak count", { $0.busy = [(0, 2)] }) { v, f in
    v["reason"] as? String == "busy-cap" && v["busyElements"] as? Int == 2 && f.now == 5000 && f.captureTimes.isEmpty
}
settle("busy extension can be disabled", { $0.busy = [(0, 1)] }, ["extendForBusy": false]) { v, f in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false && f.now == 1500
}
settle("busy clears only after a fresh quiet window", { $0.busy = [(0, 3), (1700, 0)] }) { v, f in
    v["reason"] as? String == "quiet" && v["busyElements"] as? Int == 3 && f.now == 1820
}
settle("busy cap cannot shorten normal cap", { $0.busy = [(0, 1)] }, ["busyCapMs": 100]) { v, f in
    v["reason"] as? String == "busy-cap" && f.now == 1500
}
settle("busy appearing after normal quiet prevents early success", { $0.busy = [(0, 0), (100, 1)] }) { v, f in
    v["reason"] as? String == "busy-cap" && f.captureTimes.isEmpty
}
settle("primary window is polled at 50 ms until new primary exists", { $0.windows = [(0, nil), (150, "new-window")]; $0.events = [(150, .change)] }, ["waitForWindow": true]) { v, f in
    v["primaryWindowId"] as? String == "new-window" && v["settled"] as? Bool == true && f.windowTimes == [0, 50, 100, 150] && f.now == 270
}
settle("missing primary window returns cap even with a stable tree", { _ in }, ["waitForWindow": true, "capMs": 200]) { v, f in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false && f.captureTimes.isEmpty && f.now == 200
}
settle("primary-window polling is opt-in", { _ in }) { _, f in f.windowTimes.isEmpty }
settle("changed capture cannot report settled", { $0.images = [(0, "a"), (200, "b"), (400, "c")] }, ["capMs": 250]) { v, f in
    v["settled"] as? Bool == false && v["reason"] as? String == "cap" && f.now == 250
}
settle("no AX tree can settle only from matching captures", { $0.changes = [(0, nil)] }) { v, f in
    v["reason"] as? String == "matching-captures" && f.captureTimes.count == 2
}
settle("incomplete digest cannot prove quiet", { $0.complete = false }, ["capMs": 250]) { v, f in
    v["settled"] as? Bool == false && f.captureTimes.isEmpty && f.now == 250
}
settle("first complete poll after a partial walk starts fresh quiet", { $0.complete = false; $0.completeAt = 200; $0.changes = [(0, "a"), (50, "b")]; $0.events = [(50, .change)] }) { v, f in
    v["reason"] as? String == "quiet" && f.now == 320
}
settle("changed partial digest cannot establish evidence for a later complete walk", { $0.complete = false; $0.completeAt = 200; $0.changes = [(0, "a"), (50, "b")] }) { v, f in
    v["reason"] as? String == "matching-captures" && v["quietBasis"] as? String == "captures" && f.now == 420 && f.captureTimes == [320, 420]
}
settle("observer unavailable still uses tree digest polling", { $0.failObserve = true; $0.changes = [(0, "a"), (50, "b")] }) { v, f in
    v["reason"] as? String == "quiet" && f.now == 170 && f.stopped == 0
}
settle("notification during observer setup starts a new quiet window", { $0.startupEvent = true }) { v, f in
    v["reason"] as? String == "quiet" && f.now == 220 && f.captureTimes.isEmpty && f.stopped == 1
}
settle("person takeover stops settle and cleans observer", { $0.personAt = 100 }) { v, f in
    v["reason"] as? String == "person-took-over" && v["personTookOver"] as? Bool == true && v["settled"] as? Bool == false && f.now == 100 && f.stopped == 1
}
settle("person arriving during a slow tree poll stops a quiet result", { $0.delayedTree = 100; $0.events = [(140, .change)]; $0.personAt = 200 }, ["quietMs": 50]) { v, f in
    v["reason"] as? String == "person-took-over" && v["settled"] as? Bool == false && f.stopped == 1
}
for (name, setup, code) in [
    ("request deadline", { (f: SettleFixture) in f.deadline = 100 }, "DEADLINE_EXCEEDED"),
    ("deadline during capture", { (f: SettleFixture) in f.deadline = 200; f.delayedCapture = 100 }, "DEADLINE_EXCEEDED"),
    ("AX error before the slice ends", { (f: SettleFixture) in f.treeFault = "AX_UNAVAILABLE"; f.delayedTree = 5 }, "AX_UNAVAILABLE"),
    ("identity lost during tree poll", { (f: SettleFixture) in f.failTree = true }, "IDENTITY_CHANGED"),
    ("capture permission unavailable", { (f: SettleFixture) in f.failCapture = true }, "SCREEN_RECORDING_REQUIRED")
] {
    let f = SettleFixture(); setup(f)
    check("\(name) propagates and cleans observer", faultCode { _ = try f.run() } == code && f.stopped == 1)
}
for (name, params, busy) in [("window wait deadline", ["waitForWindow": true] as DriverObject, 0),
                            ("busy extension deadline", [:] as DriverObject, 1)] {
    let f = SettleFixture(); f.deadline = 100; f.busy = [(0, busy)]
    check(name, faultCode { _ = try f.run(params) } == "DEADLINE_EXCEEDED" && f.stopped == 1 && f.now == 100)
}
settle("slow digest beyond cap cannot report quiet", { $0.delayedTree = 200 }, ["capMs": 100]) { v, _ in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false
}
for (key, bad) in [("quietMs", -1), ("quietMs", 0), ("capMs", 30001), ("busyCapMs", 0)] {
    check("reject out-of-range \(key)=\(bad)", faultCode { _ = try DriverSettleOptions([key: bad]) } == "INVALID_PARAMS")
}
for key in ["includeScroll", "waitForWindow", "extendForBusy"] {
    check("reject nonboolean \(key)", faultCode { _ = try DriverSettleOptions([key: 1]) } == "INVALID_PARAMS")
}
check("reject fractional quiet duration", faultCode { _ = try DriverSettleOptions(["quietMs": 1.5]) } == "INVALID_PARAMS")
check("reject boolean cap duration", faultCode { _ = try DriverSettleOptions(["capMs": true]) } == "INVALID_PARAMS")

let personWindow: DriverObject = ["windowId": "42", "pid": 321, "processStart": "start"]
func sample(_ at: Double = 10, _ idle: Double = 10, _ front: Int? = 321, _ pointer: Int? = nil) -> DriverPersonSample {
    DriverPersonSample(at: at, quietAge: idle, frontmostPID: front, pointerPID: pointer)
}
func personCase(_ name: String, _ before: DriverPersonSample, _ after: DriverPersonSample, _ reason: String?) {
    var current = before
    let person = DriverPerson(providers: DriverPersonProviders(sample: { current }))
    do {
        let watch = try person.begin(window: personWindow)
        current = after
        check(name, try watch.check() == reason)
    } catch { check(name, false) }
}
personCase("legacy idle changes never invent takeover", sample(), sample(10.205, 0), nil)
personCase("pointer motion and an app switch do not invent input", sample(), sample(10.2, 0, 999, nil), nil)
var current = sample()
let person = DriverPerson(providers: DriverPersonProviders(sample: { current }))
let state = try! person.state(window: personWindow)
let token = state["token"] as! String
check("person state produces an opaque token", !token.isEmpty && state["personTookOver"] as? Bool == false)
check("same-incarnation token can guard input", faultCode { _ = try person.begin(window: personWindow, token: token) } == "none")
current.held = true
let heldWatch = try! person.begin(window: personWindow, token: token)
check("held target input closes the watch", try! heldWatch.check() == "person-active")
check("fresh person sample replaces obsolete token 256", faultCode { _ = try DriverPerson(providers: DriverPersonProviders(sample: { current })).begin(window: personWindow, token: token) } == "none")
check("fresh person sample replaces obsolete token 257", faultCode { _ = try person.begin(window: ["windowId": "43", "pid": 321, "processStart": "start"], token: token) } == "none")
check("fresh person sample replaces obsolete token 258", faultCode { _ = try person.begin(window: ["windowId": "42", "pid": 321, "processStart": "other"], token: token) } == "none")
for _ in 0..<65 { _ = try! person.state(window: personWindow) }
check("fresh person sample replaces obsolete token 260", faultCode { _ = try person.begin(window: personWindow, token: token) } == "none")
// GPX2: a missing frontmost pid is unknown scope (which counts), not an invalid sample.
check("a sample without a frontmost pid is unknown scope, not invalid",
    faultCode { _ = try DriverPerson(providers: DriverPersonProviders(sample: { sample(10, 1, nil) })).begin(window: personWindow) } == "none")
for bad in [sample(10, .nan), sample(10, -1), sample(.infinity, 1)] {
    let p = DriverPerson(providers: DriverPersonProviders(sample: { bad }))
    check("unavailable person sample fails closed", faultCode { _ = try p.begin(window: personWindow) } == "DRIVER_INTERNAL")
}
var sampled = 0
let inert = DriverPerson(providers: DriverPersonProviders(sample: { sampled += 1; return sample() }))
check("person construction is inert", sampled == 0)
_ = inert

// Integration uses only the RT2 in-memory inventory and RT24 fake session.
let bounds: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
let window: DriverObject = ["windowId": "42", "pid": 321, "processStart": "start", "bounds": bounds,
                            "onScreen": true, "layer": 0, "hidden": false]
func coreFixture(_ locked: Bool) -> DriverObject {
    ["apps": [["pid": 321, "processStart": "start"]], "windows": [window], "session": ["kCGSSessionOnConsoleKey": true,
     "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": locked],
     "trees": ["42": ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false,
                       "pid": 321, "frame": bounds, "children": []]]]
}
func request(_ method: String, _ params: DriverObject) throws -> DriverRequest {
    let nonce = String(repeating: "a", count: 64)
    return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
}
let action = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0]])
var lockedSamples = 0
let lockedCore = DriverCore(fixture: coreFixture(true), personProviders: DriverPersonProviders(sample: { lockedSamples += 1; return sample() }))
check("locked fixture refuses before person sampling or input", faultCode { try lockedCore.checkPerson(action) } == "SCREEN_LOCKED" && lockedSamples == 0)
var inputSample = sample()
let guardedCore = DriverCore(fixture: coreFixture(false), personProviders: DriverPersonProviders(sample: { inputSample }))
do {
    var replaced = window
    replaced["bundleId"] = "test.replaced"
    var changed = coreFixture(false)
    changed["windows"] = [replaced]
    changed["apps"] = [["pid": 321, "processStart": "start", "id": "test.replaced"]]
    let core = DriverCore(fixture: changed, personProviders: .fixture)
    var acquired = window
    acquired["bundleId"] = "test.acquired"
    let click = try request("click", ["windowId": "42", "processStart": "start", "args": [0]])
    check("inline person watch rejects another bundle before sending",
          faultCode { _ = try core.personWatch(click, window: acquired) } == "IDENTITY_CHANGED")
    changed["windows"] = []
    changed["apps"] = [["pid": 321, "processStart": "start", "id": "test.acquired"]]
    let same = DriverCore(fixture: changed, personProviders: .fixture)
    let retained = try request("click", ["windowId": "42", "processStart": "start", "args": [0]])
    check("inline person watch admits the approved process without window metadata",
          faultCode { _ = try same.personWatch(retained, window: acquired).check() } == "none")
    let bound = DriverBoundWindow(window: acquired, root: DriverNode(fake: ["AXRole": "AXWindow"], path: "42"), menu: nil)
    let input = try request("click", ["windowId": "42", "processStart": "start", "args": [0]])
    let history = same.person.startRequestHistory()
    input.startGatePersonHistory(history)
    defer { input.personWatch?.finish() }
    check("retained binding reaches effect entry with missing window metadata", faultCode {
        try same.checkActionProcess(bound, request: input)
        try same.checkPersonBeforeInput(input, checkedBound: bound)
    } == "none" && history.recordEffectStart())
}
check("pre-input guard accepts quiet identity-bound fixture", faultCode { try guardedCore.checkPerson(action) } == "none")
inputSample = sample(10.2, 0)
check("legacy idle changes cannot stop an input request", faultCode { try guardedCore.checkPerson(action) } == "none")
for copyFirst in [true, false] {
    let core = DriverCore(fixture: coreFixture(false), personProviders: DriverPersonProviders(sample: { sample() }))
    let original = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0]])
    let copy = DriverRequest(copying: original, method: "settle", params: original.params)
    let first = copyFirst ? copy : original, second = copyFirst ? original : copy
    try! core.checkPerson(first); try! core.checkPerson(second)
    check("request copies share the person watch regardless of initialization order \(copyFirst)", original.personWatch === copy.personWatch)
}

// Drive the same request, registry and watch through a touch after admission.
func interruptedInput(_ activation: Bool, stop: Bool = false) throws -> Bool {
    var now = 10.0, releases = 0, posts = [Int]()
    let registry = DriverInputRelease()
    let core = DriverCore(fixture: coreFixture(false), personProviders: DriverPersonProviders(
        sample: { sample(now) }, now: { now }, wait: { delay in
            now += delay
            if stop { _ = registry.stop() }
        }))
    let input = try request("click", ["windowId": "42", "processStart": "start", "args": [0]])
    input.inputRelease = registry
    input.stopCheck = { if registry.revoked { throw DriverFault("USER_STOPPED") } }
    try core.checkPersonBeforeInput(input)
    defer { input.personWatch?.finish() }
    if !activation { try input.beginPersonUnit() }
    input.focusBeliefActive = activation
    try registry.runLegacyDispatch(activation ? "belief" : "keyboard", release: { releases += 1 }) { posts.append(1) }
    input.personWatch?.touch()
    registry.yieldForPerson()
    try input.resumePersonInput()
    try registry.runLegacyDispatch("keyboard", release: nil) { posts.append(2) }
    registry.endUnit()
    return posts == [1, 2] && releases == 1 && now >= 10.5 && input.personPauseCount == 1 &&
        !input.focusBeliefActive && !registry.isYielding && !registry.personInterruptedUnit
}
check("mid-unit touch releases once and continues with the next edge after quiet", try interruptedInput(false))
check("touch during activation clears belief and continues after quiet", try interruptedInput(true))
check("Stop interrupts a mid-unit quiet wait", faultCode { _ = try interruptedInput(false, stop: true) } == "USER_STOPPED")

// Digest never reads values or descendants of secure controls.
let secure = DriverNode(fake: ["AXRole": "AXSecureTextField", "frame": bounds, "forbidReads": ["AXValue", "AXTitle", "AXChildren"],
    "children": [["AXRole": "AXStaticText", "forbidReads": ["AXRole"]]]], path: "secure")
let digestRequest = try! request("settle", [:])
check("secure digest skips sensitive attributes and descendants", faultCode { _ = try DriverSettleTree.read(secure, request: digestRequest, includeScroll: false) } == "none")
let busyRoot = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
    ["AXRole": "AXProgressIndicator", "frame": bounds],
    ["AXRole": "AXButton", "AXElementBusy": true, "frame": bounds],
    ["AXRole": "AXProgressIndicator", "AXHidden": true, "frame": bounds]]], path: "busy")
let busyTree = try! DriverSettleTree.read(busyRoot, request: digestRequest, includeScroll: false)
check("digest counts visible progress and busy elements once", busyTree.busyElements == 2 && busyTree.complete)
let framelessRoot = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
    ["AXRole": "AXGroup", "children": [["AXRole": "AXButton", "AXTitle": "child", "frame": bounds]]],
    ["AXRole": "AXProgressIndicator"]]], path: "frameless")
let framelessTree = try! DriverSettleTree.read(framelessRoot, request: digestRequest, includeScroll: false)
check("unavailable geometry leaves the digest incomplete without counting invisible busy state",
    !framelessTree.complete && framelessTree.faulted && !framelessTree.axChanged && framelessTree.busyElements == 0)
let changedFramelessRoot = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
    ["AXRole": "AXGroup", "children": [["AXRole": "AXButton", "AXTitle": "changed child", "frame": bounds]]],
    ["AXRole": "AXProgressIndicator"]]], path: "frameless")
check("digest still visits children of a frameless node",
    try DriverSettleTree.read(changedFramelessRoot, request: digestRequest, includeScroll: false).digest != framelessTree.digest)
do {
    let f = SettleFixture()
    f.treeProvider = { _ in framelessTree }
    let result = try! f.run(["capMs": 200])
    check("persistently frameless fixture reaches cap with a clean observer",
        result["reason"] as? String == "cap" && result["settled"] as? Bool == false &&
        result["observer"] as? Bool == true && f.captureTimes.isEmpty && f.now == 200)
}

func frameTree(_ fault: String? = nil, delay: Int = 0) throws -> DriverSettleTree {
    var child: DriverObject = ["AXRole": "AXButton", "AXTitle": "unchanged", "frame": bounds]
    // Production drops AXValue(.axError) attributes. Missing position/size then
    // reaches frame()'s STALE_ELEMENT guard, just as this in-memory node does.
    if fault == "attribute-error" { child.removeValue(forKey: "frame") }
    else if let fault = fault { child["frameFault"] = fault }
    if delay > 0 { child["frameDelayMs"] = delay }
    return try DriverSettleTree.read(DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds,
        "children": [child]], path: "frame-fault"), request: digestRequest, includeScroll: false)
}
let normalFrameTree = try! frameTree()
let unavailableFrameTree = try! frameTree("AX_UNAVAILABLE")
check("frame transport failure marks the digest faulted without change evidence",
    !unavailableFrameTree.complete && unavailableFrameTree.faulted && !unavailableFrameTree.axChanged && !unavailableFrameTree.limited)
let timedOutFrameTree = try! frameTree(delay: 50)
check("frame messaging slice timeout remains a fault rather than a time limit",
    !timedOutFrameTree.complete && timedOutFrameTree.faulted && !timedOutFrameTree.limited && !timedOutFrameTree.axChanged)
let staleFrameTree = try! frameTree("STALE_ELEMENT")
check("stale frame leaves an incomplete faulted digest without change evidence",
    !staleFrameTree.complete && staleFrameTree.faulted && !staleFrameTree.axChanged && !staleFrameTree.limited)
for code in ["DRIVER_INTERNAL", "DEADLINE_EXCEEDED"] {
    check("frame read propagates \(code)", faultCode { _ = try frameTree(code) } == code)
}
for frameFault in ["AX_UNAVAILABLE", "STALE_ELEMENT", "attribute-error"] {
for captureDenied in [false, true] {
    let f = SettleFixture()
    f.baseline = normalFrameTree; f.failCapture = captureDenied
    var faultedPolls = 0
    f.treeProvider = { now in
        let tree = try frameTree(now == 50 ? frameFault : nil)
        if tree.faulted { faultedPolls += 1 }
        return tree
    }
    if captureDenied {
        check("one failed frame poll \(frameFault) cannot claim digest quiet without capture permission",
            faultCode { _ = try f.run() } == "SCREEN_RECORDING_REQUIRED" && faultedPolls == 1 && f.captureTimes == [220])
    } else {
        do {
            let value = try f.run()
            check("one failed frame poll \(frameFault) requires capture evidence after recovery",
                value["reason"] as? String == "matching-captures" && value["quietBasis"] as? String == "captures" &&
                faultedPolls == 1 && f.captureTimes == [220, 320])
        } catch { check("one failed frame poll \(frameFault) requires capture evidence after recovery", false) }
    }
}
}

// Cut the same two-level tree after the root, then walk it warm without any action.
// Only fake child enumeration is delayed. Production hashing is unchanged.
let coldTreeRoot = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "digestChildrenDelayMs": 50,
    "children": [["AXRole": "AXButton", "AXTitle": "unchanged", "frame": bounds]]], path: "cold-warm")
let warmTreeRoot = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds,
    "children": [["AXRole": "AXButton", "AXTitle": "unchanged", "frame": bounds]]], path: "cold-warm")
let coldTree = try! DriverSettleTree.read(coldTreeRoot, request: digestRequest, includeScroll: false)
let warmTree = try! DriverSettleTree.read(warmTreeRoot, request: digestRequest, includeScroll: false)
check("cold walk retains a real root prefix and warm walk completes the same tree",
    !coldTree.complete && coldTree.limited && !coldTree.faulted && coldTree.digest != nil && warmTree.complete && coldTree.digest != warmTree.digest)
settle("cold read then warm no-op poll requires capture evidence", { f in
    f.baseline = coldTree; f.treeProvider = { _ in warmTree }
}) { v, f in
    v["reason"] as? String == "matching-captures" && v["quietBasis"] as? String == "captures" && f.captureTimes == [120, 220]
}
settle("cold poll then warm no-op poll requires a fresh capture pair", { f in
    f.treeProvider = { now in now < 50 ? coldTree : warmTree }
}) { v, f in
    v["reason"] as? String == "matching-captures" && v["quietBasis"] as? String == "captures" && f.captureTimes == [170, 270]
}
let deniedColdWarm = SettleFixture()
deniedColdWarm.baseline = coldTree; deniedColdWarm.treeProvider = { _ in warmTree }; deniedColdWarm.failCapture = true
check("cold then warm no-op without capture permission cannot claim digest quiet",
    faultCode { _ = try deniedColdWarm.run() } == "SCREEN_RECORDING_REQUIRED" && deniedColdWarm.captureTimes == [120])
func scrollTree(_ value: Int, _ include: Bool) -> String? {
    try! DriverSettleTree.read(DriverNode(fake: ["AXRole": "AXScrollBar", "AXValue": value, "frame": bounds], path: "scroll"), request: digestRequest, includeScroll: include).digest
}
check("scroll-only digest changes are ignored by default", scrollTree(0, false) == scrollTree(1, false))
check("scroll-only digest changes count when requested", scrollTree(0, true) != scrollTree(1, true))

// Real bounded walks, all against in-memory nodes.
let slowRoot = DriverNode(fake: ["AXRole": "AXWindow", "delayMs": 25, "frame": bounds], path: "slow")
let beforeWalkDeadline = digestRequest.walkDeadline
let slowTree = try! DriverSettleTree.read(slowRoot, request: digestRequest, includeScroll: false)
check("40 ms walk budget marks an incomplete digest for notification fallback", !slowTree.complete && slowTree.limited)
let actionTree = try! DriverSettleTree.read(slowRoot, request: digestRequest, includeScroll: false,
    actionDeadline: ProcessInfo.processInfo.systemUptime + 0.120)
check("action walk finishes a tree that exceeds the ordinary 40 ms slice", actionTree.complete && !actionTree.faulted)
let shortActionTree = try! DriverSettleTree.read(slowRoot, request: digestRequest, includeScroll: false,
    actionDeadline: ProcessInfo.processInfo.systemUptime + 0.020)
check("action walk does not cross a shorter caller deadline", !shortActionTree.complete)
for attribute in ["AXChildren", "AXElementBusy", "AXIdentifier", "AXURL"] {
    let faulty = DriverNode(fake: ["AXRole": "AXWebArea", "frame": bounds,
        attribute: ["axError": Int(AXError.cannotComplete.rawValue)]], path: "faulty-web")
    let tree = try! DriverSettleTree.read(faulty, request: digestRequest, includeScroll: false,
        actionDeadline: ProcessInfo.processInfo.systemUptime + 0.120)
    check("action walk with a failed \(attribute) slot cannot prove quiet", !tree.complete && tree.faulted)
}
for (attribute, invalid) in [("AXChildren", "invalid list"), ("AXElementBusy", "invalid flag")] {
    let faulty = DriverNode(fake: ["AXRole": "AXWebArea", "frame": bounds, attribute: invalid], path: "malformed-web")
    let tree = try! DriverSettleTree.read(faulty, request: digestRequest, includeScroll: false,
        actionDeadline: ProcessInfo.processInfo.systemUptime + 0.120)
    check("action walk with a malformed \(attribute) slot cannot prove quiet", !tree.complete && tree.faulted)
}
check("page identity cannot use a shortened URL",
    driverSettleDocumentIdentity("https://example.test/" + String(repeating: "a", count: 17000)) == nil)
let urlAfterAbsent = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
    ["AXRole": "AXWebArea", "frame": bounds],
    ["AXRole": "AXWebArea", "frame": bounds, "AXURL": "https://example.test/page"]
]], path: "url-after-absent")
let urlAfterAbsentTree = try! DriverSettleTree.read(urlAfterAbsent, request: digestRequest, includeScroll: false,
    actionDeadline: ProcessInfo.processInfo.systemUptime + 0.120)
check("an earlier URL-less web area cannot hide the first known document URL",
    urlAfterAbsentTree.complete && urlAfterAbsentTree.webDocument == driverSettleDocumentIdentity("https://example.test/page") &&
    !urlAfterAbsentTree.webAreaURLAbsent)
check("bounded digest restores the request walk deadline", digestRequest.walkDeadline == beforeWalkDeadline)
let deadlineNonce = String(repeating: "a", count: 64)
let deadlineWalk = try! DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": deadlineNonce,
    "id": 1, "method": "settle", "params": [:] as DriverObject,
    "deadline": Int(Date().timeIntervalSince1970 * 1000) + 20], nonce: deadlineNonce, previous: 0)
check("request deadline during a slow digest remains a fault", faultCode {
    _ = try DriverSettleTree.read(slowRoot, request: deadlineWalk, includeScroll: false)
} == "DEADLINE_EXCEEDED" && deadlineWalk.walkDeadline == nil)
for children in [2998, 2999, 3000] {
    // This case measures the node limit. Slow-walk and expired-request cases
    // above still exercise the unchanged 40 ms production deadline.
    let oldBudget = fixtureDigestBudget
    fixtureDigestBudget = 10
    defer { fixtureDigestBudget = oldBudget }
    let root = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds,
        "children": (0..<children).map { _ in ["AXRole": "AXSecureTextField"] as DriverObject }], path: "large")
    let tree = try! DriverSettleTree.read(root, request: digestRequest, includeScroll: false)
    check("node boundary \(children + 1) counts root and never treats a truncated prefix as complete",
        children < 3000 ? tree.complete : !tree.complete && tree.limited)
}
let sharedNode = DriverNode(fake: ["key": "same"], path: "same")
var visitedNodes = Set<DriverSettleNodeKey>()
check("visited set accepts the first node", visitedNodes.insert(DriverSettleNodeKey(node: sharedNode)).inserted)
check("visited set rejects the same proxy in a cycle", !visitedNodes.insert(DriverSettleNodeKey(node: DriverNode(fake: ["key": "same"], path: "same"))).inserted)
check("visited set keeps distinct nodes", visitedNodes.insert(DriverSettleNodeKey(node: DriverNode(fake: ["key": "other"], path: "same"))).inserted)
let expiredDigest = try! request("settle", [:])
expiredDigest.walkDeadline = ProcessInfo.processInfo.systemUptime - 1
let expiredTree = try! DriverSettleTree.read(busyRoot, request: expiredDigest, includeScroll: false)
check("digest respects an earlier caller walk deadline", !expiredTree.complete && expiredTree.limited && expiredTree.digest == nil)
var secondary = window; secondary["windowId"] = "43"
var replacement = secondary; replacement["processStart"] = "replacement"
let mainAttrs: DriverObject = ["AXRole": "AXWindow", "AXSubrole": "AXStandardWindow", "AXMain": true]
check("existing secondary window cannot satisfy new primary wait", try DriverSettle.primaryWindow([secondary], previous: ["42", "43"], bound: window, inspect: { _ in mainAttrs }) == nil)
check("new primary from the bound process is accepted", try DriverSettle.primaryWindow([secondary], previous: ["42"], bound: window, inspect: { _ in mainAttrs }) == "43")
check("replacement process cannot satisfy primary wait", try DriverSettle.primaryWindow([replacement], previous: ["42"], bound: window, inspect: { _ in mainAttrs }) == nil)
check("new dialog cannot satisfy primary wait", try DriverSettle.primaryWindow([secondary], previous: ["42"], bound: window, inspect: { _ in ["AXRole": "AXWindow", "AXSubrole": "AXDialog", "AXMain": true] }) == nil)
check("new nonprimary window cannot satisfy primary wait", try DriverSettle.primaryWindow([secondary], previous: ["42"], bound: window, inspect: { _ in ["AXRole": "AXWindow", "AXMain": false] }) == nil)
var otherPrimary = secondary; otherPrimary["windowId"] = "44"
check("ambiguous new primaries do not pick the first window", try DriverSettle.primaryWindow([secondary, otherPrimary], previous: ["42"], bound: window, inspect: { _ in mainAttrs }) == nil)
check("new CG window waits for AX readiness", try DriverSettle.primaryWindow([secondary], previous: ["42"], bound: window, inspect: { _ in throw DriverFault("AX_UNAVAILABLE") }) == nil)
check("uncorroborated primary window is polled again", try DriverSettle.primaryWindow([secondary], previous: ["42"], bound: window, inspect: { _ in throw DriverFault("IDENTITY_UNVERIFIED") }) == nil)
check("primary wait propagates process identity changes", faultCode { _ = try DriverSettle.primaryWindow([secondary], previous: ["42"], bound: window, inspect: { _ in throw DriverFault("IDENTITY_CHANGED") }) } == "IDENTITY_CHANGED")
let treeCore = DriverCore(fixture: coreFixture(false))
_ = try! treeCore.readTree(["windowId": "42", "processStart": "start"], request: digestRequest)
check("retained read records before-action window IDs", treeCore.maps["42"]?.windowIDs == ["42"])
check("retained read has a complete before-action digest", treeCore.maps["42"]?.settleTree?.complete == true && treeCore.maps["42"]?.settleTree?.digest != nil)

for code in ["STALE_ELEMENT", "AX_UNAVAILABLE", "DRIVER_INTERNAL"] {
    var fixture = coreFixture(false)
    fixture["trees"] = ["42": ["AXRole": "AXWindow", "pid": 321, "frame": bounds, "children": [
        ["AXRole": "AXButton", "AXTitle": "prefix", "frame": bounds],
        ["AXRole": "AXButton", "frame": bounds, "digestFault": code]]]]
    let core = DriverCore(fixture: fixture)
    let req = try! request("getAXState", ["windowId": "42", "processStart": "start"])
    check("readTree survives a mid-digest \(code) and discards its baseline",
        faultCode { _ = try core.readTree(req.params, request: req) } == "none" && core.maps["42"]?.settleTree == nil)
    if code == "STALE_ELEMENT" || code == "AX_UNAVAILABLE" {
        let root = DriverNode(fake: (fixture["trees"] as! DriverObject)["42"] as! DriverObject, path: "42")
        do {
            let tree = try DriverSettleTree.read(root, request: req, includeScroll: false)
            check("mid-walk \(code) keeps an incomplete prefix without claiming a limit", !tree.complete && !tree.limited && tree.digest != nil)
        } catch { check("mid-walk \(code) keeps an incomplete prefix without claiming a limit", false) }
    }
}

let staleSettle = SettleFixture()
staleSettle.failCapture = true
staleSettle.treeProvider = { now in
    let child: DriverObject = now < 100 ? ["AXRole": "AXButton", "frame": bounds, "digestFault": "STALE_ELEMENT"] :
        ["AXRole": "AXButton", "frame": bounds]
    let root = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [child]], path: "dynamic")
    return try DriverSettleTree.read(root, request: digestRequest, includeScroll: false)
}
do {
    let value = try staleSettle.run()
    check("settle survives a vanished element and waits for a fresh complete walk",
        value["reason"] as? String == "quiet" && value["quietBasis"] as? String == "digest" && staleSettle.now == 220)
} catch { check("settle survives a vanished element and waits for a fresh complete walk", false) }
for code in ["STALE_ELEMENT", "AX_UNAVAILABLE"] {
    let f = SettleFixture()
    f.treeProvider = { _ in
        let root = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
            ["AXRole": "AXButton", "frame": bounds, "digestFault": code]]], path: "fault")
        return try DriverSettleTree.read(root, request: digestRequest, includeScroll: false)
    }
    do {
        let value = try f.run(["capMs": 250])
        check("repeated mid-walk \(code) cannot claim notification quiet", value["settled"] as? Bool == false && value["reason"] as? String == "cap" && f.captureTimes.isEmpty)
    } catch { check("repeated mid-walk \(code) cannot claim notification quiet", false) }
}

settle("person-active detail is retained in settle", { f in f.personAt = 0; f.personReason = "person-active" }) { v, f in
    v["reason"] as? String == "person-active" && v["personTookOver"] as? Bool == true && v["settled"] as? Bool == false && f.now == 0
}
let personError = SettleFixture(); personError.personFault = true
check("settle propagates a sampler error and cleans observer", faultCode { _ = try personError.run() } == "DRIVER_INTERNAL" && personError.stopped == 1)

// Test the main-queue adapter with fake reads only. No NSWorkspace, HID or CG calls.
var mainReads = 0, enqueues = 0
check("main-thread PID sample reads directly without dispatch", try DriverPersonProviders.frontmostPID(isMainThread: true,
    enqueue: { _ in enqueues += 1 }, read: { mainReads += 1; return 321 }) == 321 && mainReads == 1 && enqueues == 0)
var foreground = 999
let enqueue: (@escaping () -> Void) -> Void = { block in enqueues += 1; block() }
let firstPID = try! DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: enqueue, read: { foreground })
foreground = 321
let secondPID = try! DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: enqueue, read: { foreground })
check("off-main PID samples dispatch a fresh read for each call", firstPID == 999 && secondPID == 321 && enqueues == 2)
for pid in [nil, 0, -1] as [Int?] {
    check("unavailable frontmost PID fails closed \(String(describing: pid))", faultCode {
        _ = try DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: enqueue, read: { pid })
    } == "DRIVER_INTERNAL")
}
var queuedRead: (() -> Void)?, lateReads = 0
let beforeTimeout = ProcessInfo.processInfo.systemUptime
// strip2 F6: an unserviced main queue leaves scope unknown. That is a nil sample,
// which the watch treats as the target's (it pauses and continues), never a fault.
var timedOut: Int?? = .none
do { timedOut = .some(try DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: { queuedRead = $0 }, read: { lateReads += 1; return 321 })) }
catch { timedOut = .none }
check("unserviced main queue gives an unknown sample without a fault", timedOut == .some(nil) &&
    ProcessInfo.processInfo.systemUptime - beforeTimeout < 0.5)
queuedRead?()
check("timed-out queued sample is discarded before reading", lateReads == 0)
for admitted in [false, true] {
    for timeoutCheck in [1, 2, 12] {
        let f = SettleFixture(); f.inputAdmitted = admitted
        var checks = 0
        let watch = DriverPersonWatch(sample: sample(), pid: 321, providers: DriverPersonProviders(sample: {
            checks += 1
            let pid = try DriverPersonProviders.frontmostPID(isMainThread: false,
                enqueue: { if checks != timeoutCheck { $0() } }, read: { 321 })
            return sample(10, 10, pid)
        }), fresh: false)
        f.personProvider = { try watch.check() }
        check("settle watch timeout check=\(timeoutCheck) admitted=\(admitted) continues without a fault",
            faultCode { _ = try f.run() } == "none" && f.started == 1 && f.stopped == 1)
        check("settle watch remains usable after timeout check=\(timeoutCheck) admitted=\(admitted)", try watch.check() == nil)
    }
    // The real registrar keeps the shared request's admission state.
    for timeoutSample in [1, 2] {
        var samples = 0
        let core = DriverCore(fixture: coreFixture(false), personProviders: DriverPersonProviders(sample: {
            samples += 1
            let pid = try DriverPersonProviders.frontmostPID(isMainThread: false,
                enqueue: { if samples != timeoutSample { $0() } }, read: { 321 })
            return sample(10, 10, pid)
        }))
        let runtime = DriverRuntime(core: core, nonce: String(repeating: "a", count: 64))
        runtime.registerSettleAndPerson()
        let req = try! request("settle", ["windowId": "42", "processStart": "start"])
        if admitted {
            let ingress = DriverPerson(providers: DriverPersonProviders(sample: { sample() }))
            req.startGatePersonHistory(ingress.startRequestHistory())
            try req.admitInput()
        }
        // The settle itself may still need a retained read; only a person fault would come from the timeout.
        let code = faultCode { _ = try runtime.fixtureInvoke(req) }
        check("settle registrar timeout sample=\(timeoutSample) admitted=\(admitted) settles without a person fault",
            code != "PERSON_TOOK_OVER" && code != "unexpected" && req.inputAdmitted == admitted)
    }
}
// A timed-out sample during the person check before input is unknown scope: the
// check passes on quiet samples and the token stays usable.
var timeoutNext = false
let timeoutCore = DriverCore(fixture: coreFixture(false), personProviders: DriverPersonProviders(sample: {
    let pid = try DriverPersonProviders.frontmostPID(isMainThread: false,
        enqueue: { if !timeoutNext { $0() } }, read: { 321 })
    return sample(10, 10, pid)
}))
let timeoutToken = try! timeoutCore.person.state(window: window)["token"] as! String
for admitted in [false, true] {
    let req = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0], "personToken": timeoutToken])
    if admitted {
        req.startGatePersonHistory(timeoutCore.person.startRequestHistory(parentToken: timeoutToken))
        try req.admitInput()
    }
    timeoutNext = true
    check("frontmost timeout before input is not a refusal admitted=\(admitted)",
        faultCode { try timeoutCore.checkPersonBeforeInput(req) } == "none")
    timeoutNext = false
    check("person token and watch remain usable after frontmost timeout admitted=\(admitted)",
        faultCode { try timeoutCore.checkPersonBeforeInput(req) } == "none")
}
for explicit in [nil, false, true] as [Bool?] {
    do {
        let _: Int = try DriverPointer.fromCore {
            var fault = DriverFault("PERSON_TOOK_OVER")
            if let explicit = explicit { fault.disposition["personTookOver"] = explicit }
            throw fault
        }
        check("pointer core mapping honors explicit person flag \(String(describing: explicit))", false)
    } catch let fault as DriverPointerFault {
        check("pointer core mapping honors explicit person flag \(String(describing: explicit))", fault.personTookOver == (explicit ?? true))
    }
}

var sharedSample = sample(), sharedSamples = 0
let sharedCore = DriverCore(fixture: coreFixture(false), personProviders: DriverPersonProviders(sample: { sharedSamples += 1; return sharedSample }))
let sharedRuntime = DriverRuntime(core: sharedCore, nonce: String(repeating: "a", count: 64))
sharedRuntime.registerSettleAndPerson()
let settleRequest = try! request("settle", ["windowId": "42", "processStart": "start", "capMs": 1])
let beforeSettleCopy = DriverRequest(copying: settleRequest, method: "click", params: action.params)
_ = try! sharedRuntime.fixtureInvoke(settleRequest)
check("settle stores its watch in the shared request holder", settleRequest.personWatch != nil && settleRequest.personWatch === beforeSettleCopy.personWatch)
sharedSample = sample(10.2, 0)
check("guard after settle ignores legacy idle changes", faultCode { try sharedCore.checkPerson(beforeSettleCopy) } == "none")
check("input preflight keeps an existing person watch without a token", faultCode { try sharedCore.checkPersonBeforeInput(beforeSettleCopy) } == "none" && beforeSettleCopy.personWatch != nil)
for badToken in [7, false] as [Any] {
    let bad = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0], "personToken": badToken])
    check("input preflight refuses malformed personToken \(String(describing: badToken))", faultCode { try sharedCore.checkPersonBeforeInput(bad) } == "INVALID_PARAMS")
}
sharedSample = sample()
let inputToken = try! sharedCore.person.state(window: window)["token"] as! String
let tokenRequest = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0], "personToken": inputToken])
let tokenSettle = DriverRequest(copying: tokenRequest, method: "settle", params: settleRequest.params)
sharedSample = sample(12, 1.5)
let tokenResult = try! sharedRuntime.fixtureInvoke(tokenSettle)
check("settle-first copy shares the original input watch", tokenRequest.personWatch === tokenSettle.personWatch)
check("input preflight shares settle-first quiet watch", faultCode { try sharedCore.checkPersonBeforeInput(tokenRequest) } == "none")
sharedSample = sample()
let quietToken = try! sharedCore.person.state(window: window)["token"] as! String
let quietInput = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0], "personToken": quietToken])
check("input preflight accepts a quiet token-bound request without admitting input", faultCode { try sharedCore.checkPersonBeforeInput(quietInput) } == "none" && !quietInput.inputAdmitted)

for delay in [5, 50] {
    let faultRoot = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
        ["AXRole": "AXButton", "frame": bounds, "delayMs": delay, "digestFault": "AX_UNAVAILABLE"]]], path: "unavailable")
    let f = SettleFixture()
    f.treeProvider = { _ in try DriverSettleTree.read(faultRoot, request: digestRequest, includeScroll: false) }
    do {
        let value = try f.run(["capMs": 150])
        check("AX failure after \(delay) ms never becomes a budget limit",
            value["reason"] as? String == "cap" && value["settled"] as? Bool == false && f.captureTimes.isEmpty)
    } catch { check("AX failure after \(delay) ms never becomes a budget limit", false) }
}
for code in ["CAPTURE_UNAVAILABLE", "IDENTITY_CHANGED", "DRIVER_INTERNAL"] {
    let f = SettleFixture(); f.complete = false; f.limited = true; f.captureFault = code
    check("notification fallback propagates capture fault \(code)", faultCode { _ = try f.run() } == code && f.stopped == 1)
}
settle("notification during denied capture resets quiet before observer fallback", { f in
    f.complete = false; f.limited = true; f.failCapture = true; f.delayedCapture = 20; f.events = [(130, .change)]
}) { v, f in
    v["reason"] as? String == "quiet" && v["quietBasis"] as? String == "notification" && f.now == 260 && f.captureTimes == [120]
}
let deniedDeadline = SettleFixture()
deniedDeadline.complete = false; deniedDeadline.limited = true; deniedDeadline.failCapture = true
deniedDeadline.delayedCapture = 100; deniedDeadline.deadline = 200
check("denied capture fallback still propagates request deadline", faultCode { _ = try deniedDeadline.run() } == "DEADLINE_EXCEEDED" && deniedDeadline.stopped == 1)
settle("caps carry no quiet basis", { _ in }, ["capMs": 100]) { v, _ in v["reason"] as? String == "cap" && v["quietBasis"] == nil }

settle("quiet clock includes time spent sampling the person after a poll", { f in
    f.personDelay = 5; f.changes = [(0, "a"), (50, "b")]
}) { v, f in
    v["reason"] as? String == "quiet" && v["quietBasis"] as? String == "digest" && f.now == 195
}
let latePersonDeadline = SettleFixture(); latePersonDeadline.personDelay = 200; latePersonDeadline.deadline = 100
check("deadline spent in person sampling propagates before a settle result", faultCode { _ = try latePersonDeadline.run() } == "DEADLINE_EXCEEDED" && latePersonDeadline.stopped == 1)

let tokenlessInput = try! request("click", ["windowId": "42", "processStart": "start", "readId": 1, "args": [0]])
let samplesBeforeTokenlessInput = sharedSamples
check("tokenless input samples the target and arms a person watch", faultCode {
    try sharedCore.checkPersonBeforeInput(tokenlessInput)
} == "none" && tokenlessInput.personWatch != nil && sharedSamples > samplesBeforeTokenlessInput)

let repeatedEffect: DriverObject = ["priorEffect": true]
settle("a witnessed effect with an unchanged complete digest needs no capture", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
    f.failCapture = true
}, repeatedEffect) { v, f in
    v["quietBasis"] as? String == "stable-digest" && v["capMs"] as? Double == 1500 &&
        v["digestComplete"] as? Bool == true && v["currentBusyElements"] as? Int == 0 &&
        f.now == 420 && f.captureTimes.isEmpty
}
settle("a change inside the observation interval restarts digest quiet", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
    f.changes.append((380, "changed"))
}, repeatedEffect) { v, f in
    v["quietBasis"] as? String == "digest" && f.now == 520 && f.captureTimes.isEmpty
}
settle("a busy complete digest keeps the wait open across 420 ms", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
    f.busy = [(0, 1), (510, 0)]
}, repeatedEffect) { v, f in
    v["busyElements"] as? Int == 1 && v["currentBusyElements"] as? Int == 0 &&
        v["quietBasis"] as? String == "digest" && f.now == 670
}
settle("an incomplete observation cannot take the repeated-effect exit", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
    f.complete = false
}, repeatedEffect) { v, f in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false &&
        v["digestComplete"] as? Bool == false && f.now == 1500
}
settle("a reduced deadline preserves the ordinary capture path", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
    f.images = [(0, "a"), (200, "b"), (300, "c"), (400, "d")]
}, ["priorEffect": true, "capMs": 420]) { v, f in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false &&
        v["capMs"] as? Double == 420 && f.now == 420 && !f.captureTimes.isEmpty
}
settle("person takeover interrupts a repeated effect wait", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
    f.personAt = 300
}, repeatedEffect) { v, f in
    v["reason"] as? String == "person-took-over" && v["settled"] as? Bool == false && f.now == 300
}

let stoppedRepeatedEffect = SettleFixture()
stoppedRepeatedEffect.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true)
stoppedRepeatedEffect.deadline = 340
check("the request check aborts a repeated effect wait", faultCode { _ = try stoppedRepeatedEffect.run(repeatedEffect) } == "DEADLINE_EXCEEDED" &&
    stoppedRepeatedEffect.stopped == 1 && stoppedRepeatedEffect.captureTimes.isEmpty)

// Event times exercise the observed changes independently of provider speed.
for at in [30.0, 200, 420, 1400] {
    settle("action waits for the notification at \(at) ms", { f in
        f.events = [(at, .change)]
        if at > 180 {
            f.hasWebArea = true
            f.busy = [(0, 1), (at, 0)]
        }
    }, ["actionObservation": true]) { v, f in
        v["reason"] as? String == "quiet" && v["quietBasis"] as? String == (at > 180 ? "digest" : "notification") &&
            (at + 60...at + 80).contains(f.now) && f.captureTimes.isEmpty
    }
}
settle("silent action without complete evidence hits its short cap", { f in
    f.complete = false
}, ["actionObservation": true]) { v, f in
    v["settled"] as? Bool == false && f.now == 180 && f.captureTimes.isEmpty
}
settle("a browser action's notification cannot settle an incomplete walk", { f in
    f.browserWindow = true; f.complete = false; f.limited = true; f.events = [(10, .change)]
}, ["actionObservation": true]) { v, f in
    v["settled"] as? Bool == false && f.now == 180 && f.captureTimes.isEmpty
}
settle("a native action's notification still settles a budget-limited walk", { f in
    f.inputAdmitted = true; f.complete = false; f.limited = true; f.hasWebArea = true; f.events = [(10, .change)]
}, ["actionObservation": true]) { v, f in
    v["settled"] as? Bool == true && v["quietBasis"] as? String == "notification" &&
        v["digestComplete"] as? Bool == false && (70...90).contains(f.now)
}

settle("a complete URL-less page settles once its retained web area and digest stabilize", { f in
    let page = DriverNode(fake: ["AXRole": "AXWebArea", "pid": 42], path: "fixture-page")
    f.browserWindow = true
    f.treeProvider = { now in
        DriverSettleTree(digest: now < 250 ? "loading" : "ready", busyElements: now < 250 ? 1 : 0,
            complete: true, hasWebArea: true, webAreaNode: page, webAreaURLAbsent: true)
    }
}, ["actionObservation": true]) { v, f in
    v["settled"] as? Bool == true && f.now >= 310 && f.now < 1000
}
settle("a URL-less page with no stable web area stops at the native cap without claiming quiet", { f in
    f.browserWindow = true
    f.treeProvider = { now in
        let page = DriverNode(fake: ["AXRole": "AXWebArea", "pid": 42], path: "page-\(now)")
        return DriverSettleTree(digest: "page", busyElements: now < 250 ? 1 : 0,
            complete: true, hasWebArea: true, webAreaNode: page, webAreaURLAbsent: true)
    }
}, ["actionObservation": true]) { v, f in
    v["settled"] as? Bool == false && v["reason"] as? String == "busy-cap" && f.now == 1200
}

for obstruction in ["incomplete", "busy", "loading", "sheet", "unknown-document", "changed-document"] {
    settle("navigation waits through \(obstruction) and settles the same complete document", { f in
        f.browserWindow = true
        f.baseline = DriverSettleTree(digest: "before", busyElements: 0, complete: true,
            hasWebArea: true, webDocument: "before", pageLoading: 1)
        f.treeProvider = { now in
            let blocked = now >= 120 && now < 420
            let document: String? = blocked && obstruction == "unknown-document" ? nil :
                blocked && obstruction == "changed-document" && now < 240 ? "redirect" :
                blocked && obstruction == "changed-document" ? "redirect-again" : "after"
            let sheet = blocked && obstruction == "sheet"
            return DriverSettleTree(digest: document, busyElements: blocked && obstruction == "busy" ? 1 : 0,
                complete: !(blocked && obstruction == "incomplete"), hasSheet: sheet,
                hasWebArea: true, webDocument: document, pageLoading: blocked && obstruction == "loading" ? 1 : 0)
        }
    }, ["actionObservation": true]) { v, f in
        v["settled"] as? Bool == true && v["digestComplete"] as? Bool == true &&
            f.now >= 480 && f.now < 1000 && f.captureTimes.isEmpty
    }
}
settle("loading stays open for two seconds", { f in
    f.hasWebArea = true
    f.busy = [(0, 1), (2000, 0)]
    f.events = [(2000, .change)]
}, ["actionObservation": true]) { v, f in
    v["settled"] as? Bool == true && f.now >= 2060 && f.now <= 2080 && f.captureTimes.isEmpty
}
settle("physical input interrupts a loading action", { f in
    f.busy = [(0, 1)]
    f.personAt = 25
}, ["actionObservation": true]) { v, f in
    v["personTookOver"] as? Bool == true && f.now < 100 && f.captureTimes.isEmpty
}

settle("busy web area reports page loading at the page deadline", { f in
    f.hasWebArea = true; f.busy = [(0, 1)]
}, ["actionObservation": true]) { v, f in
    v["reason"] as? String == "busy-cap" && v["pageLoading"] as? Bool == true && f.now == 5000
}
settle("busy native window caps at its shorter deadline", { f in
    f.busy = [(0, 1)]
}, ["actionObservation": true]) { v, f in
    v["reason"] as? String == "busy-cap" && v["pageLoading"] == nil && f.now == 1200
}

// gint26 port of gdl1-opus's page-load rules onto the action observation.
// Recorded Safari shapes: gint23-e5c as3-safari-smoke-red ("BrowserView?IsPageLoaded=false&WebViewProcessID=47277")
// and tests/fixtures/gbr3-safari-checkout.txt (IsPageLoaded=true).
func safariTree(_ loaded: Bool) -> DriverSettleTree {
    try! DriverSettleTree.read(DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [
        ["AXRole": "AXGroup", "AXIdentifier": "BrowserView?IsPageLoaded=\(loaded)&WebViewProcessID=47277", "frame": bounds]]],
        path: "safari"), request: digestRequest, includeScroll: false)
}
check("GDL1 Safari's IsPageLoaded=false browser view counts as one loading page, apart from busy elements",
    safariTree(false).pageLoading == 1 && safariTree(false).busyElements == 0 && safariTree(false).hasWebArea)
check("GDL1 Safari's IsPageLoaded=true browser view is a web window with no loading page",
    safariTree(true).pageLoading == 0 && safariTree(true).busyElements == 0 && safariTree(true).hasWebArea)
check("GDL1 the page flag parser ignores other identifiers",
    driverSafariPageLoading("BrowserView?IsPageLoaded=false") == true && driverSafariPageLoading("BrowserView?IsPageLoaded=true") == false &&
    driverSafariPageLoading("NotBrowserView?IsPageLoaded=false") == nil &&
    driverSafariPageLoading("BrowserView?IsPageLoaded=falsey") == nil && driverSafariPageLoading(nil) == nil)
func safariLoad(_ f: SettleFixture, before: Int, loadingUntil: Double) {
    f.browserWindow = true
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 0, complete: true,
        hasWebArea: true, webDocument: "safari-page", pageLoading: before)
    f.treeProvider = { now in
        let loading = now < loadingUntil
        return DriverSettleTree(digest: loading ? "initial" : "loaded", busyElements: 0, complete: true,
            hasWebArea: true, webDocument: "safari-page", pageLoading: loading ? 1 : 0)
    }
}
settle("GDL1 a Safari page that started loading after the action is waited for past the native cap", {
    safariLoad($0, before: 0, loadingUntil: 2000)
}, ["actionObservation": true]) { v, f in
    v["reason"] as? String == "quiet" && v["settled"] as? Bool == true && v["quietBasis"] as? String == "digest" &&
        v["pageLoading"] == nil && v["capMs"] as? Double == 5000 && f.now > 2000 && f.now <= 2200 && f.captureTimes.isEmpty
}
settle("GDL1 a Safari page still loading at 5 s says so", { safariLoad($0, before: 0, loadingUntil: .infinity) }, ["actionObservation": true]) { v, f in
    v["reason"] as? String == "busy-cap" && v["settled"] as? Bool == false && v["pageLoading"] as? Bool == true && f.now == 5000
}
settle("GDL1 a Safari page already loading before the action is not waited for", {
    safariLoad($0, before: 1, loadingUntil: .infinity)
}, ["actionObservation": true]) { v, f in
    v["reason"] as? String != "busy-cap" && v["pageLoading"] == nil && f.now <= 180
}
settle("GDL1 a web window busy before the action keeps the native 1.2 s cap", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 1, complete: true, hasWebArea: true)
    f.treeProvider = { _ in DriverSettleTree(digest: "initial", busyElements: 1, complete: true, hasWebArea: true) }
}, ["actionObservation": true]) { v, f in
    v["reason"] as? String == "busy-cap" && v["pageLoading"] == nil && f.now == 1200
}
settle("GDL1 a web window whose busy count rose after the action waits up to 5 s", { f in
    f.baseline = DriverSettleTree(digest: "initial", busyElements: 1, complete: true, hasWebArea: true)
    f.treeProvider = { _ in DriverSettleTree(digest: "initial", busyElements: 2, complete: true, hasWebArea: true) }
}, ["actionObservation": true]) { v, f in
    v["reason"] as? String == "busy-cap" && v["pageLoading"] as? Bool == true && f.now == 5000
}

// gsettle1: a browser navigation ends its wait once the new document is usable. Shapes follow gbusy2's live
// Firefox polls: the URL changes on the first sample, every walk is complete and ready, and AX notifies
// throughout (revision rose by two per poll), so the ordinary quiet window never closed before the 5 s cap.
func navTree(_ document: String, digest: String? = nil, content: Int = 12, complete: Bool = true, sheet: Bool = false,
             busy: Int = 0, loading: Int = 0) -> DriverSettleTree {
    DriverSettleTree(digest: complete ? digest ?? document : nil, busyElements: busy, complete: complete, hasSheet: sheet,
        hasWebArea: true, webDocument: document, pageLoading: loading, webContentNodes: content)
}
func firefoxNavigation(_ f: SettleFixture, walkMs: Double = 40, notify: Bool = true, browser: Bool = true,
                       tree: @escaping (Double) -> DriverSettleTree) {
    f.browserWindow = browser; f.delayedTree = walkMs
    f.baseline = navTree("shop")
    if notify { f.events = stride(from: 10.0, to: 6000, by: 25).map { ($0, DriverSettleNotification.change) } }
    f.treeProvider = tree
}
let nav: DriverObject = ["actionObservation": true]
settle("GSETTLE1 a navigation still notifying ends after two ready samples of the new document", { f in
    firefoxNavigation(f, walkMs: 70) { _ in navTree("product") }
}, nav) { v, f in
    v["reason"] as? String == "navigation-ready" && v["settled"] as? Bool == true && v["stillChanging"] as? Bool == true &&
        v["quietBasis"] as? String == "navigation-ready" && v["pageLoading"] == nil &&
        f.digestTimes.starts(with: [0, 70]) && f.now >= 270 && f.now < 400 && f.captureTimes.isEmpty
}
settle("GSETTLE1 the ready samples must leave time between walks", { f in
    firefoxNavigation(f, walkMs: 10) { _ in navTree("product") }
}, nav) { v, f in
    v["reason"] as? String == "navigation-ready" && f.now >= 70 && f.now < 200
}
settle("GSETTLE1 a changing digest during the hold is reported as still changing", { f in
    firefoxNavigation(f, walkMs: 40, notify: false) { now in navTree("product", digest: "product-\(Int(now / 40))") }
}, nav) { v, f in
    v["reason"] as? String == "navigation-ready" && v["stillChanging"] as? Bool == true && f.now < 400
}
settle("GSETTLE1 a navigation that goes quiet keeps the ordinary quiet result", { f in
    firefoxNavigation(f, walkMs: 40, notify: false) { _ in navTree("product") }
}, nav) { v, f in
    v["reason"] as? String == "quiet" && v["quietBasis"] as? String == "digest" && v["stillChanging"] == nil && f.now < 400
}
for (name, shape) in [("an empty new document", { (now: Double) in navTree("product", content: 0) }),
                      ("a sheet on every sample", { (now: Double) in navTree("product", sheet: true) }),
                      ("busy rows", { (now: Double) in navTree("product", busy: 1) }),
                      ("a loading page", { (now: Double) in navTree("product", loading: 1) }),
                      ("incomplete walks", { (now: Double) in navTree("product", complete: false) })] {
    settle("GSETTLE1 \(name) never ends a navigation early", { f in firefoxNavigation(f, tree: shape) }, nav) { v, f in
        v["reason"] as? String != "navigation-ready" && v["settled"] as? Bool == false && f.now >= 5000
    }
}
settle("GSETTLE1 a sheet arriving during the hold stops the early end", { f in
    firefoxNavigation(f) { now in navTree("product", sheet: now >= 100) }
}, nav) { v, f in
    v["reason"] as? String != "navigation-ready" && v["settled"] as? Bool == false && f.now >= 5000
}
settle("GSETTLE1 a redirect during the hold restarts it on the final document", { f in
    firefoxNavigation(f) { now in navTree(now < 100 ? "product" : "product-final") }
}, nav) { v, f in
    v["reason"] as? String == "navigation-ready" && f.digestTimes.count >= 5 && f.now >= 200 && f.now < 400
}
settle("GSETTLE1 an incomplete sample during the hold restarts it", { f in
    firefoxNavigation(f) { now in navTree("product", complete: !(now >= 100 && now < 130)) }
}, nav) { v, f in
    v["reason"] as? String == "navigation-ready" && f.digestTimes.count >= 5 && f.now >= 200 && f.now < 400
}
settle("GSETTLE1 person input during the hold still stops the wait", { f in
    firefoxNavigation(f) { _ in navTree("product") }; f.personAt = 90
}, nav) { v, f in
    v["personTookOver"] as? Bool == true && v["reason"] as? String != "navigation-ready" && f.now < 200
}
settle("GSETTLE1 a non-browser window's navigation keeps its existing wait", { f in
    firefoxNavigation(f, browser: false) { _ in navTree("product") }
}, nav) { v, f in
    v["reason"] as? String != "navigation-ready" && f.now >= 1200
}
settle("GSETTLE1 a browser action without navigation keeps its 180 ms cap", { f in
    firefoxNavigation(f) { _ in navTree("shop") }
}, nav) { v, f in
    v["reason"] as? String == "cap" && v["settled"] as? Bool == false && f.now >= 180 && f.now < 300
}
settle("GSETTLE1 a wait for a new window never ends early on navigation", { f in
    firefoxNavigation(f) { _ in navTree("product") }
}, ["actionObservation": true, "waitForWindow": true]) { v, f in
    v["reason"] as? String != "navigation-ready" && v["settled"] as? Bool == false && f.now >= 5000
}

func walkedNavigationTree(_ url: String, content: [DriverObject], otherAreas: [DriverObject] = [],
                          blockers: [DriverObject] = [], includeScroll: Bool = false) throws -> DriverSettleTree {
    let web: DriverObject = ["AXRole": "AXWebArea", "AXURL": url, "frame": bounds, "children": content]
    let root = DriverNode(fake: ["AXRole": "AXWindow", "frame": bounds, "children": [web] + otherAreas + blockers],
                          path: "navigation")
    return try DriverSettleTree.read(root, request: request("settle", [:]), includeScroll: includeScroll,
        watchForSheets: true, actionDeadline: ProcessInfo.processInfo.systemUptime + 0.120)
}
let heading: DriverObject = ["AXRole": "AXHeading", "AXTitle": "New page", "frame": bounds]
let otherArea: DriverObject = ["AXRole": "AXWebArea", "AXURL": "https://example.test/side",
                              "frame": bounds, "children": [heading]]
let startURL = "https://example.test/start"
let landingURL = "https://example.test/landing"
let walkedStart = try! walkedNavigationTree(startURL, content: [heading])
func walkedNavigation(_ f: SettleFixture, tree: @escaping (Double) -> DriverSettleTree) {
    firefoxNavigation(f, tree: tree)
    f.baseline = walkedStart
}
for (name, url, content, otherAreas, scroll) in [
    ("hidden content", landingURL, [["AXRole": "AXHeading", "AXHidden": true, "frame": bounds] as DriverObject], [], false),
    ("zero-frame content", landingURL, [["AXRole": "AXGroup", "frame": ["x": 0.0, "y": 0.0, "width": 0.0, "height": 0.0]] as DriverObject], [], false),
    ("excluded scrollbar", landingURL, [["AXRole": "AXScrollBar", "frame": bounds] as DriverObject], [], false),
    ("included scrollbar", landingURL, [["AXRole": "AXScrollBar", "frame": bounds] as DriverObject], [], true),
    ("sibling web area", landingURL, [], [otherArea], false),
    ("nested web area", landingURL, [otherArea], [], false),
    ("blank destination", "about:blank#fragment", [heading], [], false),
] {
    let tree = try! walkedNavigationTree(url, content: content, otherAreas: otherAreas, includeScroll: scroll)
    settle("GSETTLE2 \(name) cannot supply navigation content", { f in
        walkedNavigation(f) { _ in tree }
    }, nav) { v, _ in
        tree.complete && v["reason"] as? String != "navigation-ready" && v["settled"] as? Bool == false
    }
}
let walkedLanding = try! walkedNavigationTree(landingURL, content: [heading])

// G3 trace-3985:116 and gtr2b-cart.txt rows 42–59. Firefox enumerates
// six cells by row, then enumerates the same proxies again by column.
// wt1: "header" adds Safari's header group, which lists the first row's cells
// a third time (int5pair r4 shipping-link: 12 column and 3 group repeats).
// "column-fault" gives each column an AXHidden read that faults, and
// "foreign-header" names another process's proxy in the header group.
func cartWalk(_ fault: String = "", action: Bool = true) throws -> DriverSettleTree {
    func node(_ role: String, _ children: [DriverObject] = []) -> DriverObject {
        ["AXRole": role, "pid": 42, "frame": bounds, "children": children]
    }
    var rows = [DriverObject](), columns = [[DriverObject](), [DriverObject]()]
    for row in 0..<3 {
        var cells = [DriverObject]()
        for column in 0..<2 {
            let first = row == 0 && column == 0
            let path = "cart/0/0/\(row)"
            var cell = node(first && fault == "role" ? "AXGroup" : "AXCell")
            if first && fault == "busy" { cell["AXElementBusy"] = true }
            if first && fault == "hidden" { cell["AXHidden"] = true }
            cells.append(cell)
            cell["fixturePath"] = path + "/\(column)"
            cell["AXParent"] = ["pid": first && fault == "parent-pid" ? 43 : 42]
            cell["fixtureParentPath"] = first && fault == "parent" ? "cart/0/0/3" : path
            if first && fault == "missing" { cell.removeValue(forKey: "AXParent") }
            if first && fault == "foreign" { cell["pid"] = 43 }
            if first && fault == "secure" { cell["AXSubrole"] = "AXSecureTextField" }
            columns[column].append(cell)
            if first && fault == "third" { columns[column].append(cell) }
        }
        rows.append(node(fault == "row" ? "AXGroup" : "AXRow", cells))
    }
    var lists = columns.map { node(fault == "column" ? "AXGroup" : "AXColumn", $0) }
    if fault == "column-fault" { for i in lists.indices { lists[i]["AXHidden"] = ["axError": -25200] } }
    if fault == "header" { lists.append(node("AXGroup", [columns[0][0], columns[1][0]])) }
    if fault == "foreign-header" { var copy = columns[0][0]; copy["pid"] = 43; lists.append(node("AXGroup", [copy, columns[1][0]])) }
    let tables = fault == "table" ? [node("AXTable", rows), node("AXTable", lists)] : [node("AXTable", rows + lists)]
    var web = node("AXWebArea", tables)
    web["AXURL"] = "https://example.test/cart"
    let root = DriverNode(fake: node("AXWindow", [web]), path: "cart")
    return try DriverSettleTree.read(root, request: request("settle", [:]), includeScroll: false,
        watchForSheets: true, actionDeadline: action ? ProcessInfo.processInfo.systemUptime + 0.120 : nil)
}
let cartSample = try! cartWalk()
// wt1: the table, three rows and six cells count; the two skipped columns don't.
check("GX2-4 column listings cover the cart once", cartSample.complete && cartSample.webContentNodes == 10)
check("GX2-4 ordinary digest still rejects repeats", try !cartWalk(action: false).complete)
settle("GX2-4 notifying cart reaches navigation-ready after the hold", { f in
    walkedNavigation(f) { _ in cartSample }
}, nav) { v, f in
    v["settled"] as? Bool == true && v["reason"] as? String == "navigation-ready" && f.now < 400
}
// wt1: any second listing in an action walk is covered, so these shapes are ready pages now.
for shape in ["header", "column-fault", "foreign", "role", "row", "column", "table", "parent-pid", "parent", "missing", "third", "hidden", "secure"] {
    let shown = try! cartWalk(shape)
    settle("wt1 cart \(shape) reaches navigation-ready", { f in
        walkedNavigation(f) { _ in shown }
    }, nav) { v, f in
        shown.complete && v["settled"] as? Bool == true && v["reason"] as? String == "navigation-ready" && f.now < 400
    }
}
for fault in ["foreign-header", "busy"] {
    let badCart = try! cartWalk(fault)
    settle("GX2-4 cart \(fault) cannot settle", { f in
        walkedNavigation(f) { _ in badCart }
    }, nav) { v, _ in
        (!badCart.complete || badCart.busyElements > 0) && v["settled"] as? Bool == false && v["reason"] as? String == "busy-cap"
    }
}
settle("GX2-4 expired confirmation cannot turn a cap into success", { f in
    firefoxNavigation(f, walkMs: 70) { _ in navTree("cart") }
}, ["actionObservation": true, "capMs": 180, "busyCapMs": 250]) { v, _ in
    v["settled"] as? Bool == false && v["reason"] as? String == "cap"
}
settle("GSETTLE2 visible content in the bound web area still qualifies", { f in
    walkedNavigation(f) { _ in walkedLanding }
}, nav) { v, f in v["reason"] as? String == "navigation-ready" && f.now < 400 }

for (name, oldURL, newURL) in [
    ("scroll-spy", startURL, startURL + "#section"),
    ("replaceState", startURL + "#previous", startURL + "#replacement"),
] {
    let before = try! walkedNavigationTree(oldURL, content: [heading])
    let after = try! walkedNavigationTree(newURL, content: [heading])
    settle("GSETTLE2 \(name) fragment changes keep the ordinary settle", { f in
        walkedNavigation(f) { _ in after }
        f.baseline = before
    }, nav) { v, f in v["reason"] as? String == "cap" && v["settled"] as? Bool == false && f.now < 300 }
}
settle("GSETTLE2 a navigation bounce cannot end early on the starting document", { f in
    walkedNavigation(f) { now in now < 60 ? walkedLanding : walkedStart }
}, nav) { v, _ in v["reason"] as? String != "navigation-ready" && v["settled"] as? Bool == false }

settle("GSETTLE2 slow notifying walks leave a quiet window between the qualifying samples", { f in
    firefoxNavigation(f, walkMs: 70) { _ in navTree("product") }
}, nav) { v, f in
    v["reason"] as? String == "navigation-ready" &&
        (f.digestTimes.last ?? 0) - (f.digestTimes.dropFirst().first ?? .infinity) - f.delayedTree >= 60 && f.now < 450
}
let withPopover = try! walkedNavigationTree(landingURL, content: [heading],
    blockers: [["AXRole": "AXPopover", "frame": bounds]])
settle("GSETTLE2 a popover appearing during the hold blocks the early end", { f in
    walkedNavigation(f) { now in now < 100 ? walkedLanding : withPopover }
}, nav) { v, _ in withPopover.complete && v["reason"] as? String != "navigation-ready" && v["settled"] as? Bool == false }
