// Compiled alongside mac-driver-settle-person.swift. Only the scripted
// inventory, observer, clock and person providers are used here.
do {
    var clock = 0.0, events = [0.003, 0.009, 0.011], checks = 0
    let signal = DriverLiveSignal(now: { clock })
    let revision = signal.wait(after: 0, until: 0.150, debounce: 0.040, pause: { slice in
        clock += slice
        while let next = events.first, next <= clock {
            events.removeFirst()
            signal.receive()
        }
    }, check: { checks += 1; return true })
    check("live1 coalesces a burst outside the callback and wakes before the fallback",
          revision == 3 && clock < 0.080 && clock >= 0.050 && checks > 1)
    let silent = signal.wait(after: 3, until: 0.150, debounce: 0.008, pause: { clock += $0 }, check: { true })
    check("live1 a lost notification wakes the full walk at the bounded deadline", silent == nil && clock == 0.150)
    let old = clock
    _ = signal.wait(after: 3, until: 2, debounce: 0.008, pause: { clock += $0 }, check: { false })
    check("live1 a Stop checkpoint ends the wait immediately", clock == old)
}

do {
    let binding: DriverObject = ["windowId": "42", "processStart": "start"]
    let trees = NSMutableDictionary()
    func node(_ key: String, _ title: String) -> DriverObject {
        ["key": key, "pid": 321, "frame": bounds, "AXRole": "AXButton", "AXTitle": title]
    }
    func change(_ children: [DriverObject]) {
        trees["42"] = ["AXRole": "AXWindow", "AXTitle": "Fixture", "key": "window", "pid": 321,
                       "frame": bounds, "children": children] as DriverObject
    }
    change([node("save", "Save")])
    var data = coreFixture(false)
    data["trees"] = trees
    let core = DriverCore(fixture: data, personProviders: DriverPersonProviders(sample: { sample() }))
    var installed = 0, removed = 0
    var sink: DriverLiveSignal?
    core.liveObserver = { approved, signal in
        guard driverInteger(approved.window["pid"]) == 321 else { fatalError("foreign observer") }
        installed += 1
        sink = signal
        return DriverReadObservation(sample: { signal.sample().revision }, stop: { removed += 1 })
    }
    let runtime = DriverRuntime(core: core, nonce: String(repeating: "a", count: 64))
    var scheduled = 0
    core.liveSchedule = { _, _ in scheduled += 1 }
    runtime.registerSettleAndPerson()
    runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
    func read(_ extra: DriverObject = [:]) throws -> DriverObject {
        try runtime.handle(request("getAXState", binding.merging(extra) { _, new in new }))
    }
    _ = try read(["liveWaitMs": 0])
    let first = core.maps["42"]!
    check("live1 idle observation schedules no work", scheduled == 0)
    check("live1 arms only the approved pid for the cell", installed == 1 && first.id == 1)
    let secure: DriverObject = ["key": "password", "pid": 321, "frame": bounds, "AXRole": "AXTextField",
        "AXSubrole": "AXSecureTextField", "AXValue": "DO-NOT-READ", "forbidReads": ["AXValue", "AXTitle"],
        "children": [["key": "inner", "pid": 321, "frame": bounds, "AXRole": "AXStaticText",
                      "AXValue": "DO-NOT-READ", "forbidReads": ["AXValue", "AXTitle"]] as DriverObject]]
    change([node("new", "Saved"), node("save", "Save"), secure])
    sink!.receive()
    sink!.receive()
    check("live1 a burst enqueues a single refresh", scheduled == 1)
    Thread.sleep(forTimeInterval: 0.045)
    core.refreshLive(sink!, stop: runtime.userStop)
    let warm = core.live!.consume(revision: sink!.sample().revision, next: first.id + 1, person: core.person.inputSequence())
    check("live1 delayed refresh samples the changed labels without publishing",
          warm?.map.elements[1]?.label == "Saved" && core.maps["42"]?.id == first.id && scheduled == 1)
    let pendingRequest = try request("getAXState", binding)
    let bound = try core.boundWindow(binding, request: pendingRequest)
    let revision = sink!.sample().revision
    var staged: DriverLiveView?
    _ = try core.readTree(binding, request: pendingRequest, known: bound, stage: { staged = $0 })
    guard let view = staged else { fatalError("missing private walk") }
    check("live1 delayed event view matches a fresh walk", warm?.map.text == view.map.text &&
          warm?.map.elements.count == view.map.elements.count && warm?.map.elements[3]?.secure == true)
    check("live1 no private read id or renumbering", core.nextRead == first.id && core.maps["42"]?.elements[1]?.label == "Save")
    check("live1 never reads or retains secure values, including secure ancestry",
        view.map.elements[3]?.secure == true && view.map.elements[3]?.label == "" &&
        !String(describing: view.result).contains("DO-NOT-READ"))
    core.live!.stage(view, request: pendingRequest.id, revision: revision)
    sink!.receive()
    check("live1 superseded view is discarded",
        core.live!.take(bound, request: pendingRequest.id, next: 2, person: core.person.inputSequence()) == nil)
    let post: DriverObject = ["read": "full", "settleCapMs": 500]
    func compare(_ result: DriverObject, _ message: String) throws {
        let fresh = DriverCore(fixture: data, personProviders: DriverPersonProviders(sample: { sample() }))
        let walked = try fresh.readTree(binding, request: request("getAXState", binding))
        let numbered = core.maps["42"]!, control = fresh.maps["42"]!
        check(message, result["text"] as? String == walked["text"] as? String &&
            (result["document"] as? NSDictionary) == (walked["document"] as? NSDictionary) &&
            numbered.elements.count == control.elements.count && numbered.elements.allSatisfy { index, row in
                guard let other = control.elements[index] else { return false }
                return row.node.same(other.node) && row.frame == other.frame && row.secure == other.secure &&
                    row.label == other.label && row.role == other.role && row.coordinateIdentity == other.coordinateIdentity
            })
    }
    let after = try read(post)
    let facts = after["nativeSettle"] as? DriverObject
    check("live1 consumes a single event view before the cap", facts?["reason"] as? String == "quiet" &&
          (after["receipt"] as? DriverObject)?["liveState"] as? Bool == true && core.nextRead == 2)
    try compare(after, "live1 inserted and secure rows match a fresh walk")
    change([node("save", "Silent rename")])
    let missed = try read(post)
    check("live1 silence does a new walk and observes deletion and relabeling",
          (missed["text"] as? String)?.contains("Silent rename") == true && core.maps["42"]?.elements.count == 2)
    try compare(missed, "live1 unannounced mutations match a fresh walk")
    change([node("save", "Arrived")])
    sink!.receive()
    let eventRead = try read(["liveWaitMs": 150])
    try compare(eventRead, "live1 a wait consumes a change already queued before it started")
    change([node("save", "Second notification")])
    sink!.receive()
    Thread.sleep(forTimeInterval: 0.045)
    core.refreshLive(sink!, stop: runtime.userStop)
    let warmed = try read(["liveWaitMs": 150])
    check("live1 wait publishes a ready event view once", (warmed["receipt"] as? DriverObject)?["liveState"] as? Bool == true)
    try compare(warmed, "live1 wait publishes the same rows as the fresh reader")
    change([node("save", "No notification")])
    let unannounced = try read(["liveWaitMs": 12, "reuseIfUnchanged": core.nextRead])
    check("live1 silent wait forces a walk even with an old reuse hint",
          (unannounced["receipt"] as? DriverObject)?["liveState"] == nil &&
          (unannounced["text"] as? String)?.contains("No notification") == true)
    try compare(unannounced, "live1 silent wait reads match a fresh walk")
    var foreign = bound
    foreign.window["processStart"] = "replacement"
    check("live1 a replacement process cannot use a pending view", !core.live!.matches(foreign))
    core.endLive()
    let final = sink!.sample().revision
    sink!.receive()
    check("live1 cell teardown detaches once and late callbacks do nothing",
          installed == 1 && removed == 1 && sink!.sample().revision == final && core.live == nil)
} catch { check("live1 scripted session threw \(error)", false) }

do {
    var clock = 220.0, walks = 0
    let options = try DriverSettleOptions(["actionObservation": true, "busyCapMs": 900])
    let result = try DriverSettle.run(options, started: 0, initialTree: safariTree(false),
        providers: DriverSettleProviders(now: { clock }, wait: { clock += $0 }, check: {}, person: { nil },
            observe: { _ in {} }, tree: { _ in walks += 1; return safariTree(true) },
            capture: { fatalError("live1 no pixels") }, primaryWindow: { nil }, drain: {}))
    check("live1 a slow busy first walk still enters the existing load hold",
          result["reason"] as? String == "quiet" && walks > 0 && clock < 900)
} catch { check("live1 busy handoff threw \(error)", false) }
