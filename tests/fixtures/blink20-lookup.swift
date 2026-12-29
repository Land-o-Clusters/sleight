// The renderer's app checks against scripted lookups by pid. The process is this test's own. No app, no desktop.
let pid = Int(getpid()), start = driverStart(getpid())!, gonePid = 99_999_999
let bounds: DriverObject = ["x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0]
func tree(_ pid: Int) -> DriverObject {
    ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false, "pid": pid, "frame": bounds,
     "children": [["AXRole": "AXButton", "AXTitle": "One", "pid": pid, "frame": ["x": 10.0, "y": 10.0, "width": 40.0, "height": 20.0]]]]
}
func window(_ pid: Int) -> DriverObject {
    ["windowId": "42", "pid": pid, "processStart": start, "bundleId": "org.test.Editor", "app": "Editor", "title": "",
     "onScreen": true, "fullScreen": false, "fullScreenTile": false, "minimized": false, "hidden": false, "layer": 0, "bounds": bounds]
}
func core() -> DriverCore {
    DriverCore(fixture: ["apps": [["id": "org.test.Editor", "name": "Editor", "pid": pid, "processStart": start]],
        "displays": [bounds], "windows": [window(pid)], "trees": ["42": tree(pid)],
        "gateRendererApp": ["pid": pid, "AXManualAccessibility": false, "settable": true] as DriverObject])
}
let nonce = String(repeating: "a", count: 64)
func request(_ params: DriverObject, _ seconds: Double) throws -> DriverRequest {
    try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1, "method": "getAXState",
        "params": params, "deadline": Int((Date().timeIntervalSince1970 + seconds) * 1000)], nonce: nonce, previous: 0)
}
let lease: DriverObject = ["pid": pid, "processStart": start, "bundleId": "org.test.Editor", "token": "token-1"]
func providers(_ target: Int, _ seconds: Double) throws -> DriverRendererProviders {
    let asked = try request([:], seconds)
    let bound = DriverBoundWindow(window: window(target), root: DriverNode(fake: tree(target), path: "42"), menu: nil)
    return core().rendererProviders(bound, request: asked, lease: nil, admission: asked)
}
func proof(_ target: Int) throws -> DriverGateRendererProof {
    DriverGateRendererProof(app: DriverNode(fake: ["pid": target], path: "app"),
        window: DriverBoundWindow(window: window(target), root: DriverNode(fake: tree(target), path: "42"), menu: nil),
        process: .init(pid: pid_t(target), start: start), lease: try DriverRendererWireLease(lease), attribute: .manualAccessibility)
}

// Each site builds what it needs first, and returns the check alone, so the script starts at the check's first look.
let sites: [String: (Int, Double) throws -> () throws -> Bool] = [
    "identity": { target, seconds in
        let checks = try providers(target, seconds)
        return { try checks.processIdentity(); return true }
    },
    "restore": { target, seconds in
        let checks = try providers(target, seconds)
        return { try checks.processMatches!() }
    },
    "read": { _, seconds in
        let service = DriverRendererService(store: nil, providers: { _, _ in
            DriverRendererProviders(identity: {}, processIdentity: {}, read: { _ in nil }, settable: { _ in false },
                write: { _, _ in }, remaining: { 30 }, wait: { _ in }, processMatches: { true },
                assistive: DriverRendererAssistiveProviders(state: { _ in false }))
        })
        let asked = try request(["windowId": "42", "processStart": start, "args": [["renderer": true, "lease": lease] as DriverObject]], seconds)
        let bound = core()
        return { _ = try service.read(asked, core: bound); return true }
    },
    "hold": { target, seconds in
        let held = try proof(target), asked = try request([:], seconds), bound = core()
        return { try bound.gateRendererHoldAlive(held, request: asked) }
    },
    "activation": { _, seconds in
        let asked = try request([:], 10), bound = core(), wire = try DriverRendererWireLease(lease)
        return {
            try bound.proveGateRendererEnable(.manualAccessibility, lease: wire, parameters: ["windowId": "42", "processStart": start],
                request: asked, before: ProcessInfo.processInfo.systemUptime + seconds) != nil
        }
    }
]

var rows = DriverObject()
func run(_ site: String, _ looks: [String], target: Int = pid, seconds: Double = 5) -> DriverObject {
    var row: DriverObject = ["passed": false]
    do {
        let check = try sites[site]!(target, seconds)
        ScriptedApp.script = looks; ScriptedApp.looks = 0
        let began = ProcessInfo.processInfo.systemUptime
        do { row["passed"] = try check() }
        catch let fault as DriverFault { row["fault"] = fault.message }
        row["ms"] = (ProcessInfo.processInfo.systemUptime - began) * 1000
        row["looks"] = ScriptedApp.looks
    } catch { row["setup"] = "\(error)" }
    return row
}
for site in sites.keys {
    var found = DriverObject()
    found["ready"] = run(site, ["ok"])
    found["gone for two looks"] = run(site, ["gone", "gone", "ok"])
    found["no bundle ID yet"] = run(site, ["no bundle", "ok"])
    found["another bundle ID"] = run(site, ["other bundle", "ok"])
    found["never"] = run(site, ["gone"], seconds: 0.5)
    rows[site] = found
}
var ended = DriverObject()
for site in ["identity", "restore", "hold"] { ended[site] = run(site, ["ok"], target: gonePid) }
rows["ended"] = ended
print(String(decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self))
