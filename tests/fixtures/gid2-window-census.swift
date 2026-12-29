// Inert AX entries challenge the recorded on-screen Firefox binding. The
// recorded bank has no candidate entries or statuses to replay verbatim.
setbuf(stdin, nil)
let options = try DriverJSON.decode(Data(readLine()!.utf8))
let window = options["window"] as! DriverObject
let id = window["windowId"] as! String
let pid = driverInteger(window["pid"])!
let start = window["processStart"] as! String
let frame = window["bounds"] as! DriverObject
let standard: DriverObject = ["AXRole": "AXWindow", "AXSubrole": "AXStandardWindow", "pid": pid,
    "AXTitle": window["title"]!, "AXMinimized": false, "AXFullScreen": false, "frame": frame]
var fixture: DriverObject = ["windows": [window], "trees": [id: standard], "axWindows": [standard],
    "apps": [["id": "org.mozilla.firefox", "name": "Firefox", "pid": pid, "processStart": start]]]
if options["desktop"] as? Bool == true {
    fixture["axWindows"] = [DriverObject]()
    fixture["axFocusedRoot"] = standard
}
let core = DriverCore(fixture: fixture)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "platform": "darwin", "apiVersion": driverAPIVersion,
     "build": driverBuild, "healthy": true, "methods": runtime.methods]
}
runtime.register(method: "getAXState") { request, core in
    defer { driverFlushInputDiagnosticsForFixture() }
    return try core.readTree(request.params, request: request)
}
runtime.registerAction(method: "click", handler: { request, core in
    // This boundary is after admission in the recorded failure. Mark an inert
    // post receipt and use the production pointer error adaptation.
    _ = try request.admitInput()
    request.recordBrowserPost()
    var titleFailure = standard, contradictory = standard, foreign = standard
    titleFailure["AXTitle"] = ["axError": -25204]
    titleFailure["AXDocument"] = "file:///PRIVATE-other-document"
    contradictory["AXWindowNumber"] = Int(id)! + 1
    contradictory["AXMinimized"] = true
    foreign["pid"] = pid + 1
    foreign["AXSubrole"] = "AXDialog"
    var changed = fixture
    changed["axWindows"] = [titleFailure, contradictory, foreign]
    core.inventory.fixture = changed
    defer { core.inventory.fixture = fixture; driverFlushInputDiagnosticsForFixture() }
    // D157 strip (strip1a): an action on a retained read binds without a window identity re-check, so the changed AX
    // window list no longer refuses here. The census still runs on reads.
    do {
        let bound = try DriverPointer.fromCore { try core.boundWindow(request.params, request: request) }
        return ["window": bound.window, "delivery": "sent-unverified"]
    } catch var fault as DriverPointerFault {
        fault.delivery = "unknown"
        throw driverInputFault(fault.json, origin: fault.refusalOrigin)
    }
})
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
