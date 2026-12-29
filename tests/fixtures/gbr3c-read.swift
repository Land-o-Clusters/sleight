// Recorded witness summaries: gbr2-live-firefox trace-55684:23,
// trace-71441:41 and trace-50802:33. No raw source pixels were retained.
// These generated images reproduce the recorded count/delta/patch dimensions.
// AX roles follow those reads (native toolbar, field, web area). Geometry,
// object identities, activation and covers are explicit adversarial controls.
// The retained opaque native group and its identifier are Safari checkout
// T:102 row 97 (gbr3-safari-checkout.txt). Firefox's records supply the pixel
// summaries, not a claim about this group's live Firefox identifier.
setbuf(stdin, nil)
let options = try DriverJSON.decode(Data(readLine()!.utf8))
let mode = options["mode"] as! String
let mutation = options["mutant"] as? String ?? "none"
let bounds = CGRect(x: 0, y: 0, width: 400, height: 300)
let point = CGPoint(x: 100, y: ["below", "one-content"].contains(mode) ? 72 : 50)
let toolbar: DriverObject = ["AXRole": "AXToolbar", "pid": 321,
    "frame": ["x": 0.0, "y": 0.0, "width": 400.0, "height": 70.0],
    "children": [["AXRole": mode == "text-bounds" ? "AXTextArea" : "AXGroup", "AXIdentifier": "BackForwardSegmentedControl", "pid": 321,
                  "frame": mode == "tiny" ? ["x": 99.5, "y": 49.5, "width": 1.0, "height": 1.0] : ["x": 76.0, "y": 26.0, "width": 48.0, "height": 44.0]]]]
let content: DriverObject = ["AXRole": "AXWebArea", "pid": 321, "frame": ["x": 0.0, "y": 70.0, "width": 400.0, "height": 230.0]]
var root: DriverObject = ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false, "pid": 321,
    "frame": ["x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0],
    "children": mode == "no-web" ? [toolbar] : mode == "unlisted" ? [
        ["AXRole": "AXButton", "AXSubrole": "AXCloseButton", "pid": 321, "frame": ["x": 5.0, "y": 5.0, "width": 10.0, "height": 10.0]],
        ["AXRole": "AXButton", "AXSubrole": "AXFullScreenButton", "pid": 321, "frame": ["x": 20.0, "y": 5.0, "width": 10.0, "height": 10.0]],
        ["AXRole": "AXButton", "AXSubrole": "AXMinimizeButton", "pid": 321, "frame": ["x": 35.0, "y": 5.0, "width": 10.0, "height": 10.0]]
    ] : mode == "web-toolbar" ? [["AXRole": "AXWebArea", "pid": 321,
        "frame": ["x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0], "children": [toolbar, content]]] : [toolbar, content]]
// gbr3-live form-settings transcript:21/28 lists only native window controls,
// with no toolbar or web area. The unlisted mode retains that empty content tree;
// the control frames, point and bytes remain inert adversarial controls as above.
let window: DriverObject = ["windowId": "42", "pid": 321, "processStart": "100.25",
    "bundleId": "org.test.fixture", "app": "Fixture", "title": "", "onScreen": true,
    "fullScreen": false, "fullScreenTile": false, "minimized": false, "hidden": false, "layer": 0, "bounds": ["x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0]]
let fixture: DriverObject = ["apps": [["id": "org.test.fixture", "name": "Fixture", "pid": 321, "processStart": "100.25"]],
    "displays": [window["bounds"]!], "windows": [window], "trees": ["42": root]]
// Controls-only shape from gbr3-live form-settings transcript:21/28.
// The recovered toolbar/web roles follow GBR3's recorded browser read shapes.
// Recovery timing, frames and identities are inert controls, not a live replay.
var thinRoot: DriverObject = ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false, "pid": 321,
    "frame": root["frame"]!, "children": [["AXRole": "AXButton", "AXSubrole": "AXCloseButton", "pid": 321]]]
var thinFixture = fixture; thinFixture["trees"] = ["42": thinRoot]
let observationClock = 10.0
let core = DriverCore(fixture: thinFixture)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
var active = false, covered = false, prepared = false, captures = 0, events = [String](), posts = 0
func moveWindow() {
    var data = core.inventory.fixture!, windows = data["windows"] as! [DriverObject]
    var rect = windows[0]["bounds"] as! DriverObject; rect["x"] = 1.0
    windows[0]["bounds"] = rect; data["windows"] = windows; core.inventory.fixture = data
}
// Fill the unchanged synthetic frame before the input interval. The fixture
// still computes each challenged patch and runs the production pixel comparison.
let opaqueBlackPixels: [UInt8] = {
    var bytes = [UInt8](repeating: 0, count: 800 * 600 * 4)
    for pixel in 0..<(800 * 600) { bytes[pixel * 4 + 3] = 255 }
    return bytes
}()
final class GBR3Capture: DriverCaptureBackend {
    func preflight() -> Bool { true }
    func currentPixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int)? { (800, 600) }
    private let plain = GBR3Capture.makeImage(changed: false)
    private let marked = GBR3Capture.makeImage(changed: true)
    private static func makeImage(changed: Bool) -> CGImage {
        let count = driverInteger(options["count"]) ?? 7689
        let delta = UInt8(driverInteger(options["delta"]) ?? 10)
        var bytes = opaqueBlackPixels
        if changed {
            let x0 = Int((point.x - 24) * 2), y0 = Int((point.y - 24) * 2)
            for index in 0..<count {
                let maskIndex = index == count - 1 ? 87 * 96 + 95 : index
                let x = x0 + maskIndex % 96, y = y0 + maskIndex / 96
                if y < 140 || ["content", "subtle", "swap", "web-toolbar", "tiny", "stale"].contains(mode) {
                    bytes[(y * 800 + x) * 4] = delta
                }
            }
            if ["content", "subtle", "swap", "one-content", "tiny"].contains(mode) { bytes[(145 * 800 + x0) * 4] = 1 }
        }
        let data = Data(bytes) as CFData
        return CGImage(width: 800, height: 600, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: 3200, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: CGDataProvider(data: data)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    }
    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
        // The gate independently samples the retained patch after the focus
        // transition. Only the transition sample carries the recorded tint.
        if gateCaptureInProgress {
            events.append("gate-capture")
            return DriverCapturedImage(image: plain, target: target)
        }
        captures += 1; events.append("capture")
        if active && mode == "bounds" && captures >= 4 { moveWindow() }
        if active && (mode != "secure" || captures >= 4) { covered = true }
        let changed = active && !["cover", "panel"].contains(mode) || mode == "stale" && captures > 1
        return DriverCapturedImage(image: changed ? marked : plain, target: target)
    }
}
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 999, processStart: "owner", window: nil) }, belief: { _, _ in active },
    makeEvent: { state in { _ in active = state; events.append(state ? "activate" : "deactivate") } },
    now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
    frontmost: { DriverFocusSnapshot(pid: 999, processStart: "owner", window: nil) }, personInputSince: { _ in false }))
var rendererActive = false, writes = 0
let store = try DriverRendererRestoreStore(stateDirectory: options["stateDirectory"] as! String,
    processState: { _ in .unavailable })
try store.recover()
let service = DriverRendererService(store: store, providers: { _, request in
    DriverRendererProviders(identity: {}, processIdentity: {}, read: { _ in rendererActive },
        settable: { _ in true }, write: { _, value in
            rendererActive = value; writes += 1
            var data = core.inventory.fixture!; var trees = data["trees"] as! DriverObject
            trees["42"] = value ? root : thinRoot; data["trees"] = trees; core.inventory.fixture = data
            // A live AX root sees renderer updates through the same handle.
            // The fixture switches value snapshots when the renderer toggles.
            request.invalidateWindowBinding()
        }, remaining: { 30 }, wait: { _ in }, processMatches: { true },
        assistive: DriverRendererAssistiveProviders(state: { _ in false }))
})
runtime.registerRenderer(service: service, captureBackend: GBR3Capture())
runtime.registerSettleAndPerson()
let hitTest: (CGPoint) throws -> DriverNode? = { _ in
    events.append("hit")
    if prepared && mode == "text-bounds" { moveWindow() }
    if covered && mode == "cover" { return DriverNode(fake: ["AXRole": "AXButton", "pid": 76377, "AXParent": root], path: "foreign") }
    if mode == "unlisted" { return DriverNode(fake: root, path: "42") }
    var hit = (toolbar["children"] as! [DriverObject])[0]
    let webPath = mode == "web-toolbar"
    if covered && mode == "panel" { return DriverNode(fake: hit.merging(["AXParent": root]) { _, n in n }, path: "42/panel") }
    if mode == "below" || mode == "one-content" { hit = content }
    let toolbarParent = webPath ? ["AXRole": "AXWebArea", "pid": 321, "AXParent": root] as DriverObject : root
    hit["AXParent"] = mode == "below" || mode == "one-content" ? root : toolbar.merging(["AXParent": toolbarParent]) { _, n in n }
    return DriverNode(fake: hit, path: webPath ? "42/0/0/0" : mode == "below" || mode == "one-content" ? "42/1" : "42/0/0")
}
let pointerSink = GatedPointerRecorder(onPrepare: { prepared = true }, record: { posts += 1; events.append($0) })
runtime.registerRuntimeInputs(pointerSink: pointerSink, pointerFocus: focus, captureBackend: GBR3Capture(), coordinateHitTest: hitTest)

runtime.register(method: "fixtureDamage") { request, core in
    let id = driverInteger(request.params["args"] as? [Any] == nil ? nil : (request.params["args"] as! [Any])[0])!
    var map = core.coordinateMaps[id]!
    if mode == "truncated" { map.truncated = true }
    if mode == "unreadable" {
        let elements = map.elements.mapValues { entry -> DriverElement in
            guard entry.role == "AXToolbar", var fake = entry.node.fake else { return entry }
            fake["frame"] = ["x": "unreadable"]
            var entry = entry
            entry = DriverElement(number: entry.number, node: DriverNode(fake: fake, path: entry.node.path), role: entry.role,
                identifier: entry.identifier, label: entry.label, secure: entry.secure, root: entry.root, secondary: entry.secondary,
                frame: entry.frame, depth: entry.depth, coordinateIdentity: entry.coordinateIdentity, parent: entry.parent)
            return entry
        }
        map = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root, elements: elements, truncated: false)
    }
    core.coordinateMaps[id] = map
    return [:]
}
runtime.register(method: "fixtureReplaceRoot") { _, core in
    // Keep the window number, process, rows and pixels. Replace only its AX root.
    root["key"] = "replacement"
    thinRoot["key"] = "replacement"
    var data = core.inventory.fixture!
    data["trees"] = ["42": thinRoot]
    core.inventory.fixture = data
    return [:]
}
runtime.register(method: "fixtureLineage") { request, core in
    guard let id = driverInteger((request.params["args"] as? [Any])?.first),
          let numbered = core.maps["42"]?.inputLineage,
          let captured = core.coordinateMaps[id]?.inputLineage else { return [:] }
    return ["sameRoot": numbered.root == captured.root]
}
runtime.register(method: "fixtureAddWindow") { request, core in
    let mode = (request.params["args"] as? [String])?.first ?? "one"
    var before = ["42": true]
    if mode == "shown" { before["43"] = false }
    core.windowBaseline = mode == "no-input" ? nil : DriverBrowserWindowBaseline(opener: "42", pid: 321,
        processStart: "100.25", windows: before, epoch: mode == "touch" ? 1 : core.person.inputSequence(),
        posted: 2, lastPost: observationClock - (mode == "expired" ? 5.1 : 0.300))
    var data = core.inventory.fixture!
    var nextWindow = window
    nextWindow["windowId"] = "43"; nextWindow["title"] = "New fixture window"
    var rows = [window, nextWindow]
    var trees = data["trees"] as! DriverObject
    trees["43"] = thinRoot
    if mode == "two" {
        nextWindow["windowId"] = "44"
        rows.append(nextWindow); trees["44"] = thinRoot
    }
    data["windows"] = rows
    data["trees"] = trees
    core.inventory.fixture = data
    return [:]
}
runtime.register(method: "getState") { _, core in core.inventory.state() }
runtime.register(method: "fixtureStats") { _, _ in driverFlushInputDiagnosticsForFixture(); return ["events": events, "posts": posts] }
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods] }
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
