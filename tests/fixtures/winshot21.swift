let sample = try DriverJSON.decode(Data(readLine()!.utf8))
var recordedRows = sample["rows"] as! [DriverObject]
var calls = [String]()
func recordedList(_ options: CGWindowListOption, _ id: CGWindowID) -> CFArray? {
    let visible = options.contains(.optionOnScreenOnly)
    calls.append(visible ? "visible" : "all")
    return recordedRows.filter { !visible || driverBoolean($0["kCGWindowIsOnscreen"]) == true } as CFArray
}
var afterWait: (() -> Void)?
func observation(_ after: [DriverObject]) throws -> DriverObject {
    let doc = recordedRows.first!, pid = 42, start = "1.2", nonce = String(repeating: "a", count: 64)
    func node(_ row: DriverObject, _ role: String, _ sub: String) -> DriverObject {
        let b = row["kCGWindowBounds"] as! DriverObject
        return ["AXRole": role, "AXSubrole": sub, "AXTitle": row["kCGWindowName"]!, "pid": pid,
                "key": String(driverInteger(row["kCGWindowNumber"])!), "AXModal": sub == "AXDialog",
                "AXFullScreen": false, "AXMinimized": false, "children": [],
                "frame": ["x": b["X"]!, "y": b["Y"]!, "width": b["Width"]!, "height": b["Height"]!]]
    }
    var root = node(doc, "AXWindow", "AXStandardWindow")
    let id = root["key"] as! String, app: DriverObject = ["pid": pid, "name": "Fixture", "id": "test.winshot", "processStart": start, "hidden": false]
    let core = DriverCore(fixture: ["apps": [app], "axWindows": [root], "trees": [id: root], "inventoryCGWindows": recordedRows])
    let runtime = DriverRuntime(core: core, nonce: nonce)
    let delayed = sample["delayed"] as? String
    var duringWalk: (() -> Void)?
    core.keyboardTargetSnapshot = { _, _, _, _ in
        duringWalk?()
        duringWalk = nil
        return DriverKeyboardTarget(window: "root" as NSString, responder: nil, modals: [])
    }
    runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
    runtime.registerSettleAndPerson()
    func publish() {
        recordedRows = after
        if after.count > 1 {
            let sheet = sample["sheet"] as? Bool == true
            let child = node(after.last!, sheet ? "AXSheet" : "AXWindow", sheet ? "" : sample["plain"] == nil ? "AXDialog" : "AXStandardWindow")
            if sheet { root["children"] = [child] }
            var windows = sheet ? [root] : [root, child], hits = [child]
            var trees = [id: root, child["key"] as! String: child]
            if let other = sample["modal"] as? DriverObject {
                let modal = node(other, "AXWindow", "AXDialog")
                windows.append(modal); hits.append(modal); trees[modal["key"] as! String] = modal
            }
            core.inventory.fixture!["trees"] = trees
            core.inventory.fixture!["axWindows"] = windows
            core.inventory.fixture!["dialogHits"] = sample["miss"] as? Bool == true ? [] : hits
        }
    }
    var posted = 0
    runtime.registerAction(method: "click") { request, core in
        let bound = try core.boundWindow(request.params, request: request)
        try request.admitInput()
        request.recordBrowserPost()
        posted = calls.count
        if delayed == nil { publish() }
        return ["window": bound.window, "delivery": "sent-unverified", "retry": "read-first"]
    }
    var lineage: Any?, began = 0.0
    let methods = ["getAXState", "click"] + (delayed == nil ? [] : ["getAXState"])
    for (index, method) in methods.enumerated() {
        var params: DriverObject = ["windowId": id, "processStart": start]
        if index == 1 {
            params["personToken"] = try core.person.state(window: core.inventory.bound(params))["token"]
            params["args"] = [1]; params["readId"] = core.maps[id]!.id; params["read"] = "full"
        }
        if index == 2 {
            if delayed == "wait" { params["liveWaitMs"] = 5; afterWait = publish }
            else { duringWalk = publish }
        }
        var raw: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": index + 1,
            "method": method, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 20000, "params": params]
        if index == 1, let lineage { raw["readLineages"] = ["input": lineage] }
        let request = try DriverRequest(raw, nonce: nonce, previous: index)
        if index == 1 { request.inputRelease = runtime.inputRelease }
        request.parentAdmission = {}
        calls.removeAll()
        began = ProcessInfo.processInfo.systemUptime
        let result = try request.withSessionCheck({}) { try runtime.handle(request) }
        let elapsed = (ProcessInfo.processInfo.systemUptime - began) * 1000
        if index == 0 { lineage = result["inputLineage"]; continue }
        if index == 1 && delayed != nil { continue }
        func ids(_ key: String) -> [String] { (result[key] as? [DriverObject] ?? []).compactMap { $0["windowId"] as? String } }
        return ["calls": calls, "post": Array(calls.dropFirst(posted)), "ms": elapsed, "open": ids("openDialogs"), "new": ids("newWindows"),
                "pending": core.dialogWatches[pid]!.untold.keys.sorted()]
    }
    fatalError()
}
var output = DriverObject()
if let point = sample["point"] as? [Int] {
    let location = CGPoint(x: point[0], y: point[1])
    let shown = recordedRows.filter { driverBoolean($0["kCGWindowIsOnscreen"]) == true }
    output["owner"] = DriverPersonProviders.pointerPID(rows: shown, point: location)
#if !OLD_WINDOWS
    output["byInner"] = DriverInventory.appWindows(levels: [0], rows: recordedRows)?.first { $0.bounds?.contains(location) == true }?.pid
#endif
} else if let id = sample["closed"] as? String {
    let nonce = String(repeating: "a", count: 64)
    let expected: DriverObject = ["windowId": id, "pid": 42, "processStart": "1.2", "bundleId": "test.winshot"]
    let core = DriverCore(fixture: ["apps": [["id": "test.winshot", "pid": 42, "processStart": "1.2"]],
        "axWindows": [], "closureAXChildren": [], "closureCGSamples": sample["samples"] ?? [recordedRows]])
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
        "id": 1, "method": "getAXState", "params": expected, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
    output = try request.withSessionCheck({}) { try core.closedLastWindow(expected, expected: expected, request: request) }
} else if sample["launch"] != nil {
    let windows = DriverLaunchObserver.windows(42)
    output["active"] = DriverLaunchObserver.onActiveSpace(windows)
    output["sole"] = DriverLaunchObserver.onlyWindow(windows)
} else if sample["health"] != nil {
    let nonce = String(repeating: "a", count: 64)
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
        "id": 1, "method": "getAXState", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
    let app: DriverObject = ["pid": 42, "appId": "test.winshot", "name": "Fixture", "tree": ["AXWindows": []]]
    let io = DriverLocalIO(request, fixture: ["apps": [app], "cg": recordedRows])
    output = try DriverLocalTools().run("app-health.js", ["app": "Fixture"], io)
} else if let after = sample["after"] as? [DriverObject] {
    do { output = try observation(after) }
    catch let error as DriverFault { output["error"] = error.code; output["site"] = error.diagnosticSite }
} else {
#if OLD_WINDOWS
let bank = DriverInventory(fixture: ["apps": [["pid": 42, "processStart": "1.2"]], "inventoryCGWindows": recordedRows])
output["ids"] = (bank.state()["windows"] as! [DriverObject]).compactMap { Int($0["windowId"] as! String) }
#else
let all = DriverInventory.appWindows(pid: 42, includeOffScreen: true, rows: recordedRows)!
output["ids"] = all.compactMap(\.id)
output["hosts"] = all.compactMap(\.shellID)
output["visible"] = DriverInventory.appWindows(pid: 42)!.compactMap(\.id)
output["calls"] = calls
#endif
}
print(String(decoding: try JSONSerialization.data(withJSONObject: output), as: UTF8.self))
