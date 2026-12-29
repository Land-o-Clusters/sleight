// Every clock, session, inventory and event transport is in memory.
func report(_ name: String, _ pass: Bool) {
    if CommandLine.arguments.contains("--control-server") { return }
    let row: DriverObject = ["name": name, "pass": pass]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: row))
    FileHandle.standardOutput.write(Data([10]))
}
func code(_ work: () throws -> Void) -> String {
    do { try work(); return "none" } catch let f as DriverFault { return f.code } catch let f as DriverKeyboardFault { return f.code } catch { return "unexpected" }
}
final class PersonWaitFixture {
    var now = 0.0, lastKey = 0.0, burstEnds = 2.0
    var pointer = false, unrelated = false, leavesTarget = false
    var pauses: [Double] = [], samples: [Double] = [], checks = 0, checkpointWork = 0.0
    var checkpointFault: String?
    var providers: DriverPersonProviders {
        DriverPersonProviders(sample: {
            self.samples.append(self.now)
            self.lastKey = min(self.now, self.burstEnds)
            return DriverPersonSample(at: 100 + self.now, quietAge: self.unrelated ? 0 : self.now - self.lastKey,
                frontmostPID: self.unrelated || self.pointer || self.leavesTarget && self.now >= 0.1 ? 999 : 321, pointerPID: self.pointer ? 321 : nil, held: self.pointer)
        }, now: { self.now }, wait: { seconds in self.pauses.append(seconds); self.now += seconds })
    }
    func run(budget: Double = 20) throws -> Double {
        let watch = DriverPersonWatch(sample: try providers.sample(), pid: 321, providers: providers, fresh: true)
        return try watch.waitForQuiet(remaining: { budget - self.now }, checkpoint: {
            self.checks += 1
            self.now += self.checkpointWork
            if self.now >= 0.1, let fault = self.checkpointFault { throw DriverFault(fault) }
        }, waiting: { _ in })
    }
}
do {
    let f = PersonWaitFixture(); let waited = try f.run()
    report("typing burst ends at 2 s then posts only after 0.5 s of quiet", waited >= 2500 && waited <= 2521 && f.now >= 2.5 && f.now <= 2.521)
    report("poll spacing never exceeds 20 ms", !f.pauses.isEmpty && f.pauses.allSatisfy { $0 > 0 && $0 <= 0.020001 })
}
do {
    let f = PersonWaitFixture(); f.checkpointWork = 0.005
    _ = try f.run()
    report("poll cadence includes checkpoint work", zip(f.samples.dropFirst(2), f.samples.dropFirst()).allSatisfy { $0 - $1 <= 0.020001 })
}
do {
    let f = PersonWaitFixture(); f.burstEnds = 100
    report("continuous typing refuses at the 8 s cap", code { _ = try f.run() } == "PERSON_TOOK_OVER" && f.now >= 7.999 && f.now <= 8.001)
}
do {
    let f = PersonWaitFixture(); f.burstEnds = 100
    report("deadline reserve refuses with person takeover at remaining minus 150 ms", code { _ = try f.run(budget: 0.5) } == "PERSON_TOOK_OVER" && f.now >= 0.349 && f.now <= 0.351)
}
do {
    let f = PersonWaitFixture(); f.pointer = true; f.burstEnds = 0
    report("pointer parked over covered target refuses at cap", code { _ = try f.run() } == "PERSON_TOOK_OVER" && f.now >= 7.999 && f.now <= 8.001)
}
do {
    let f = PersonWaitFixture(); f.unrelated = true
    report("typing outside a background target needs no wait", try f.run() == 0 && f.pauses.isEmpty)
}
do {
    let f = PersonWaitFixture(); f.leavesTarget = true; f.burstEnds = 0
    report("leaving the target still waits out its last HID event", try f.run() >= 500 && f.now <= 0.521)
}
do {
    let f = PersonWaitFixture()
    let watch = DriverPersonWatch(sample: try f.providers.sample(), pid: 321, providers: f.providers, fresh: false)
    f.unrelated = true
    let initial = try watch.check(quietSeconds: 1.0)
    let waited = try watch.waitForQuiet(remaining: { 20 - f.now }, checkpoint: {}, waiting: { _ in })
    report("leaving between the token and initial guard preserves target HID recency", initial == "person-active" && waited >= 500 && waited <= 521)
}
for fault in ["SCREEN_LOCKED", "SECURE_INPUT_ACTIVE", "PERSON_HOLDS_MODIFIER", "IDENTITY_CHANGED"] {
    let f = PersonWaitFixture(); f.checkpointFault = fault
    report("wait checkpoint propagates \(fault) before posting", code { _ = try f.run() } == fault && f.now < 0.13)
}
do {
    var current = DriverPersonSample(at: 10, quietAge: 10, frontmostPID: 321, pointerPID: nil)
    let watch = DriverPersonWatch(sample: current, pid: 321, providers: DriverPersonProviders(sample: { current }), fresh: false)
    current = DriverPersonSample(at: 10.1, quietAge: 0, frontmostPID: 321, pointerPID: nil)
    report("post-admission takeover stays sticky without waiting", try watch.check() == "person-took-over" && watch.check() == "person-took-over")
}

final class WaitRecordingSink: DriverPointerSink, DriverPointerPrepared {
    var steps: [DriverPointerStep] = [], points: [CGPoint] = []
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { self.steps = steps; return self }
    func send(_ index: Int) throws { points.append(steps[index].event.point) }
    func release(_ index: Int) throws {}
}
final class AdmissionFixture {
    var now = 0.0, held = false, changed = false, resume = false, realtime = false
    var resumeAfterQuiet = false, quietReads = 0
    var sampleOverride: DriverPersonSample?
    var mutation: (AdmissionFixture) -> Void = { _ in }
    let bounds: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
    let trees = NSMutableDictionary(), windows = NSMutableArray()
    let session = NSMutableDictionary(dictionary: ["kCGSSessionOnConsoleKey": true,
        "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false])
    let secure = NSMutableDictionary(dictionary: ["active": false])
    lazy var core: DriverCore = {
        let fixture: DriverObject = ["apps": [["id": "test.wait", "name": "Wait", "pid": 321, "processStart": "start"]],
            "windows": windows, "trees": trees, "session": session, "secureInput": secure]
        return DriverCore(fixture: fixture, personProviders: DriverPersonProviders(sample: {
            if self.now >= 0.7 { self.quietReads += 1 }
            return self.sampleOverride ?? DriverPersonSample(at: 100 + self.now, quietAge: self.resume || self.resumeAfterQuiet && self.quietReads > 1 ? 0 : max(0, self.now - 0.2), frontmostPID: 321, pointerPID: nil)
        }, now: { self.now }, wait: { seconds in
            if self.realtime { Thread.sleep(forTimeInterval: seconds) }
            self.now += seconds
            if self.now >= 0.1 && !self.changed { self.changed = true; self.mutation(self) }
        }, heldModifiers: { self.held ? 0x20000 : 0 }))
    }()
    let binding: DriverObject = ["windowId": "42", "processStart": "start"]
    init() {
        windows.add(["windowId": "42", "processStart": "start", "pid": 321, "bundleId": "test.wait", "app": "Wait",
            "bounds": bounds, "onScreen": true, "hidden": false, "layer": 0])
        trees["42"] = tree()
    }
    func tree(focus: Bool = true, title: String = "One") -> DriverObject {
        ["AXRole": "AXWindow", "AXMain": true, "AXMinimized": false, "AXFullScreen": false, "pid": 321, "frame": bounds,
            "children": [["AXRole": "AXButton", "AXTitle": title, "AXFocused": focus, "AXEnabled": true,
                "frame": ["x": 10.0, "y": 20.0, "width": 20.0, "height": 20.0]]]]
    }
    func request(_ method: String, _ params: DriverObject, budgetMs: Int = 20000) throws -> DriverRequest {
        let nonce = String(repeating: "a", count: 64)
        return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
            "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + budgetMs], nonce: nonce, previous: 0)
    }
    func action(_ method: String = "click") throws -> DriverRequest {
        _ = try core.readTree(binding, request: request("getAXState", binding))
        let token = try core.person.state(window: core.inventory.bound(binding))["token"] as! String
        var params = binding; params["personToken"] = token; params["readId"] = core.maps["42"]!.id; params["args"] = [1]
        return try request(method, params)
    }
}
do {
    let f = AdmissionFixture(), action = try f.action()
    f.now = 0.04
    let outcome = code { try f.core.checkPersonBeforeInput(action) }
    report("typing between the person token and first input guard waits inside the call", outcome == "PERSON_TOOK_OVER" &&
        action.waitedForPersonMs >= 500 && !action.inputAdmitted)
} catch { report("initial token fixture completed", false) }
do {
    let f = AdmissionFixture(), action = try f.action(), sink = WaitRecordingSink()
    var failure: DriverFault?
    do { try f.core.checkPersonBeforeInput(action) } catch let error as DriverFault { failure = error }
    report("quiet wait requires a delivered read before any pointer post", failure?.code == "PERSON_TOOK_OVER" && sink.points.isEmpty && !action.inputAdmitted && f.now >= 0.7)
    let runtime = DriverRuntime(core: f.core, nonce: String(repeating: "a", count: 64))
    let reply = runtime.replyEnvelope(action, error: failure)["error"] as! DriverObject
    report("read-first receipt reports wait shared with request copies", (reply["waitedForPersonMs"] as? Int ?? 0) >= 700 && reply["retry"] as? String == "safe" && DriverRequest(copying: action, method: "settle", params: f.binding).waitedForPersonMs == action.waitedForPersonMs)
} catch { report("pointer fixture completed", false) }

for condition in ["focus", "lines", "modifiers", "lock", "secure", "bounds", "binding"] {
    let f = AdmissionFixture(), action = try f.action(condition == "secure" ? "typeText" : "click")
    f.mutation = { f in
        switch condition {
        case "focus": f.trees["42"] = f.tree(focus: false)
        case "lines": f.trees["42"] = f.tree(title: "Replaced")
        case "modifiers": f.held = true
        case "lock": f.session["CGSSessionScreenIsLocked"] = true
        case "secure": f.secure["active"] = true
        case "bounds":
            var window = f.windows[0] as! DriverObject
            window["bounds"] = ["x": 5.0, "y": 0.0, "width": 100.0, "height": 100.0]; f.windows[0] = window
        default:
            var window = f.windows[0] as! DriverObject; window["processStart"] = "replacement"; f.windows[0] = window
        }
    }
    let expected = ["focus": "STALE_READ", "lines": "STALE_READ", "modifiers": "PERSON_HOLDS_MODIFIER",
        "lock": "SCREEN_LOCKED", "secure": "SECURE_INPUT_ACTIVE", "bounds": "IDENTITY_CHANGED", "binding": "IDENTITY_CHANGED"][condition]!
    var fault: DriverFault?
    do { try f.core.checkPersonBeforeInput(action) } catch let error as DriverFault { fault = error }
    let reply = DriverRuntime(core: f.core, nonce: String(repeating: "a", count: 64)).replyEnvelope(action, error: fault)
    let error = reply["error"] as? DriverObject ?? [:]
    report("fresh \(condition) check refuses after waiting before any admission", fault?.code == expected && !action.inputAdmitted &&
        error["delivery"] as? String == "not-sent" && (error["waitedForPersonMs"] as? Int ?? 0) > 0)
}
do {
    let f = AdmissionFixture(); f.now = 2
    let action = try f.action()
    try f.core.checkPersonBeforeInput(action)
    f.now += 0.1; f.resume = true
    report("resumed typing at the posting boundary refuses without admitting", code { try f.core.checkPerson(action) } == "PERSON_TOOK_OVER" && !action.inputAdmitted)
} catch { report("posting boundary fixture completed", false) }
do {
    let f = AdmissionFixture(); f.now = 2
    let first = try f.action()
    try f.core.checkPersonBeforeInput(first); try first.admitInput()
    // A second native request in the same cell gets its own watch and token.
    f.now = 2.1; f.changed = false; f.resume = true
    let second = try f.action()
    f.mutation = { $0.trees["42"] = $0.tree(title: "Changed between actions") }
    report("second action refuses the previous takeover before resolving new points", code { try f.core.checkPersonBeforeInput(second) } == "PERSON_TOOK_OVER" &&
        second.waitedForPersonMs == 0 && !second.inputAdmitted && first.inputAdmitted)
} catch { report("second action fixture completed", false) }

// A token reporting a past takeover must refuse even after HID has been quiet.
// The retained read focuses field 1; the person's caret has since moved to 2.
do {
    let f = AdmissionFixture()
    func fields(_ focused: Int) -> DriverObject {
        ["AXRole": "AXWindow", "AXMain": true, "AXMinimized": false, "AXFullScreen": false, "pid": 321, "frame": f.bounds,
         "children": (1...2).map { i -> DriverObject in ["AXRole": "AXTextField", "AXTitle": "Field \(i)",
             "AXValue": i == 2 ? "person text" : "", "AXFocused": i == focused, "AXEnabled": true,
             "frame": ["x": 10.0, "y": Double(i * 20), "width": 30.0, "height": 15.0]] }]
    }
    f.trees["42"] = fields(1)
    _ = try f.core.readTree(f.binding, request: f.request("getAXState", f.binding))
    f.sampleOverride = DriverPersonSample(at: 100, quietAge: 10, frontmostPID: 321, pointerPID: nil)
    _ = try f.core.person.state(window: f.core.inventory.bound(f.binding))
    f.trees["42"] = fields(2)
    f.sampleOverride = DriverPersonSample(at: 105, quietAge: 2, frontmostPID: 321, pointerPID: nil)
    let tookOver = try f.core.person.state(window: f.core.inventory.bound(f.binding))
    var params = f.binding; params["readId"] = f.core.maps["42"]!.id; params["personToken"] = tookOver["token"]; params["args"] = ["agent text"]
    let action = try f.request("typeText", params)
    var posts = 0
    let keyboard = DriverKeyboard(layout: { [:] }, makeEvent: { _ in { _ in posts += 1 } }, pause: {},
        beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
    let outcome = code { _ = try keyboard.handle(action, core: f.core) }
    report("quiet took-over token never types at the person's moved caret (\(outcome), posts=\(posts))", tookOver["reason"] as? String == "person-took-over" &&
        outcome == "PERSON_TOOK_OVER" && posts == 0 && !action.inputAdmitted)
} catch { report("quiet takeover fixture completed", false) }

do {
    let f = AdmissionFixture(), action = try f.action()
    var authorizations = 0
    action.parentAdmission = { authorizations += 1; throw DriverFault("PERSON_TOOK_OVER") }
    report("parent admission after the wait can refuse before input", code { try f.core.checkPersonBeforeInput(action) } == "PERSON_TOOK_OVER" && authorizations == 1 && !action.inputAdmitted)
}
do {
    let f = AdmissionFixture(), action = try f.action()
    f.mutation = { _ in action.cancelInput() }
    report("cancel during wait refuses before quiet and before input", code { try f.core.checkPersonBeforeInput(action) } == "PERSON_TOOK_OVER" && f.now < 0.13 && !action.inputAdmitted)
}
do {
    let f = AdmissionFixture(); f.now = 2
    f.sampleOverride = DriverPersonSample(at: 102, quietAge: 0.1, frontmostPID: 999, pointerPID: nil)
    let action = try f.action()
    try f.core.checkPersonBeforeInput(action)
    f.now += 0.05
    f.sampleOverride = DriverPersonSample(at: 102.05, quietAge: 0.15, frontmostPID: 321, pointerPID: nil)
    let began = f.now
    report("later unadmitted guard refuses without waiting or reusing resolved points", code { try f.core.checkPersonBeforeInput(action) } == "PERSON_TOOK_OVER" && f.now == began && action.waitedForPersonMs == 0)
} catch { report("later guard fixture completed", false) }
do {
    let f = AdmissionFixture(), template = try f.action()
    let action = try f.request("click", template.params, budgetMs: 500)
    f.mutation = { $0.sampleOverride = DriverPersonSample(at: 101.2, quietAge: 1, frontmostPID: 321, pointerPID: nil) }
    let outcome = code { try f.core.checkPersonBeforeInput(action) }
    report("post-wait budget floor refuses without retiring the helper (\(outcome), waited=\(action.waitedForPersonMs), cap=\(action.personWaitCapMs ?? -1))", outcome == "PERSON_TOOK_OVER" && !action.inputAdmitted)
    let reply = DriverRuntime(core: f.core, nonce: String(repeating: "a", count: 64)).replyEnvelope(action, error: DriverFault("PERSON_TOOK_OVER"))
    let error = reply["error"] as? DriverObject ?? [:]
    report("effective cap is reported as request budget minus reserve", (error["personWaitCapMs"] as? Int ?? -1) >= 340 && (error["personWaitCapMs"] as? Int ?? 1000) <= 350 && error["unhealthy"] as? Bool == false)
}
do {
    let f = AdmissionFixture()
    func tree(_ value: String) -> DriverObject {
        var root = f.tree(focus: false)
        var children = root["children"] as! [DriverObject]
        children.append(["AXRole": "AXTextField", "AXTitle": "Other", "AXFocused": true, "AXValue": value,
            "frame": ["x": 50.0, "y": 20.0, "width": 30.0, "height": 20.0]])
        root["children"] = children; return root
    }
    f.trees["42"] = tree("before")
    let action = try f.action()
    f.mutation = { $0.trees["42"] = tree("person typed") }
    report("unrelated field typing in the target also requires a new delivered read", code { try f.core.checkPersonBeforeInput(action) } == "PERSON_TOOK_OVER" && action.waitedForPersonMs >= 700)
}

do {
    let f = AdmissionFixture(), action = try f.action()
    f.resumeAfterQuiet = true
    report("final fresh sample rejects typing resumed after quiet", code { try f.core.checkPersonBeforeInput(action) } == "PERSON_TOOK_OVER" && !action.inputAdmitted)
}

do {
    let f = AdmissionFixture(), template = try f.action()
    let action = try f.request("click", template.params, budgetMs: 100)
    action.beginPersonWait()
    report("post-wait validation deadline refuses without an unhealthy deadline fault", code { try action.check() } == "PERSON_TOOK_OVER")
}

do {
    let f = AdmissionFixture()
    func tree(_ title: String) -> DriverObject {
        var root = f.tree()
        var children = root["children"] as! [DriverObject]
        children.append(["AXRole": "AXButton", "AXTitle": title, "AXFocused": false, "AXEnabled": true,
            "frame": ["x": 50.0, "y": 20.0, "width": 30.0, "height": 20.0]])
        root["children"] = children; return root
    }
    f.trees["42"] = tree("Destination")
    let template = try f.action("drag")
    var params = template.params; params["args"] = [1, 2]
    let action = try f.request("drag", params)
    f.mutation = { $0.trees["42"] = tree("Changed destination") }
    report("drag checks the original destination after waiting", code { try f.core.checkPersonBeforeInput(action) } == "STALE_READ" && !action.inputAdmitted)
}

if CommandLine.arguments.contains("--control-server") {
    let f = AdmissionFixture(); f.realtime = true
    let runtime = DriverRuntime(core: f.core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
    var posts = 0
    runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
    runtime.register(method: "personState") { request, core in try core.person.state(window: core.inventory.bound(request.params)) }
    runtime.register(method: "fixtureStats") { _, _ in ["posts": posts] }
    runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": 2, "build": driverBuild, "methods": runtime.methods] }
    runtime.registerAction(method: "click") { request, core in
        try core.checkPersonBeforeInput(request)
        try request.admitInput(); posts += 1
        return ["window": try core.inventory.bound(request.params), "delivery": "sent-unverified", "retry": "read-first"]
    }
    DispatchQueue.global().async { runtime.serve() }
    RunLoop.main.run()
}
