// Headless core fixture. AX, session, person, pointer and settle providers are
// in memory. No production entry point, capture backend or event sink runs.
let data = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let trees = NSMutableDictionary(dictionary: data["trees"] as! DriverObject)
var fixture = data; fixture["trees"] = trees
let core = DriverCore(fixture: fixture)
let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!
let runtime = DriverRuntime(core: core, nonce: nonce)
final class TimingSink: DriverPointerSink, DriverPointerPrepared {
    let changed: () -> Void
    init(_ changed: @escaping () -> Void) { self.changed = changed }
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { self }
    func send(_ index: Int) throws { if index == 1 { changed() } }
    func release(_ index: Int) throws {}
}
var clicks = 0, changing = false
var admissionReads = 0, settlePhases = 0
var delayed: (ms: Double, sheet: Bool, value: String)?
var simulatedMs = 0.0
func advanceDelayedFixture(_ request: DriverRequest) {
    guard let change = delayed, simulatedMs >= change.ms else { return }
    var tree = trees["7"] as! DriverObject
    var children = tree["children"] as! [DriverObject]
    tree["AXElementBusy"] = false
    if change.sheet {
        // Finder Go to Folder sheet shape, recorded in fixtures/finder-ax.mjs.
        children.append(["AXRole": "AXSheet", "AXIdentifier": "GoToWindow", "frame": tree["frame"]!,
            "children": [["AXRole": "AXTextField", "AXIdentifier": "PathTextField", "frame": tree["frame"]!]]])
    } else {
        // Calculator's display is a static text value, from the GLF3 recording.
        children[0]["AXValue"] = change.value
    }
    tree["children"] = children; trees["7"] = tree
    delayed = nil
    // A real AX handle sees the changed children. Reopen the fake snapshot
    // only when the virtual provider publishes the scheduled change.
    request.invalidateWindowBinding()
}

let timingChanged = {
    clicks += 1
    guard changing else { return }
    var tree = trees["7"] as! DriverObject
    var children = tree["children"] as! [DriverObject]
    children[0]["AXValue"] = String(clicks)
    tree["children"] = children; trees["7"] = tree
}
// D157 (strip1a): every pointer down needs the gate's Hold, so a fixture build that includes
// gated-pointer-recorder.swift sends through the gate's fixture transport. Others keep the inert sink.
#if SLEIGHT_DRIVER_FIXTURES
let sink: DriverPointerSink = GatedPointerRecorder(onPrepare: {}, record: { if $0 == "up" { timingChanged() } })
#else
let sink: DriverPointerSink = TimingSink(timingChanged)
#endif
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "platform": "darwin", "apiVersion": driverAPIVersion,
     "build": driverBuild, "methods": runtime.methods]
}
runtime.register(method: "resolveApp") { request, core in
    try core.inventory.resolve(request.params["selector"]!, launch: false, request: request)
}
runtime.register(method: "verifyWindowIdentity") { request, core in
    ["window": try core.boundWindow(request.params, request: request).window]
}
runtime.register(method: "getAXState") { request, core in
    admissionReads += 1
    return try core.readTree(request.params, request: request)
}
runtime.register(method: "fixtureStats") { _, _ in ["clicks": clicks, "reads": admissionReads, "settles": settlePhases] }
runtime.register(method: "fixtureEnableChanges") { _, _ in changing = true; return [:] }
runtime.register(method: "fixtureDelayedChange") { request, _ in
    guard let args = request.params["args"] as? [Any], args.count == 3, let ms = driverInteger(args[0]),
          let sheet = driverBoolean(args[1]), let value = args[2] as? String else { throw DriverFault("INVALID_PARAMS") }
    if ms >= 0 {
        var tree = trees["7"] as! DriverObject
        tree["AXElementBusy"] = true
        trees["7"] = tree
    }
    delayed = (ms < 0 ? .infinity : Double(ms), sheet, value)
    return [:]
}

runtime.register(method: "rendererRestore") { request, _ in
    let args = request.params["args"] as! [DriverObject]
    let lease = args[0]["lease"] as! DriverObject
    return ["restored": true, "token": lease["token"]!]
}
runtime.registerSettleAndPerson()
// Use the real settle algorithm and tree, replacing only observer, waits,
// capture and inventory providers. Captures use a constant synthetic digest.
runtime.register(method: "settle") { request, core in
    settlePhases += 1
    let bound = try core.boundWindow(request.params, request: request)
    let simulate = delayed != nil
    simulatedMs = 0
    let baseline = core.maps["7"]!.settleTree
    let options = try DriverSettleOptions(request.params)
    return try DriverSettle.run(options, baseline: baseline,
        inputAdmitted: request.inputAdmitted, providers: DriverSettleProviders(
            now: { simulate ? simulatedMs : ProcessInfo.processInfo.systemUptime * 1000 },
            wait: { ms in
                if simulate { simulatedMs += ms; advanceDelayedFixture(request) }
                else { Thread.sleep(forTimeInterval: ms / 1000) }
            },
            check: { try request.check() }, person: { nil },
            observe: { _ in {} },
            tree: { _ in
                let root = simulate ? try core.boundWindow(request.params, request: request).root : bound.root
                return try DriverSettleTree.read(root, request: request, includeScroll: false, watchForSheets: options.priorEffect)
            },
            capture: { simulate ? String(simulatedMs) : "fixture-unchanged-pixels" },
            primaryWindow: { nil }, drain: {}))
}
runtime.registerRuntimeInputs(pointerSink: sink)
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
