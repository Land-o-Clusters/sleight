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
let replay = options["recorded"] as? DriverObject
let virtual = replay != nil || ["old-phase-a", "capture-stall", "guard-stall", "post-belief-guard-stall", "hit-older"].contains(mode)
var clock = 0.0, guardStalled = false, activeCaptures = 0, activeHits = 0, activeFrameReads = 0
var hitCostMs = [Double](), hitProofMs = [Double]()
func fixtureNow() -> Double { virtual ? clock : ProcessInfo.processInfo.systemUptime }
let bounds = CGRect(x: 0, y: 0, width: 400, height: 300)
let point = CGPoint(x: 100, y: ["below", "one-content"].contains(mode) ? 72 : 50)
let toolbar: DriverObject = ["AXRole": "AXToolbar", "pid": 321,
    "frame": ["x": 0.0, "y": 0.0, "width": 400.0, "height": 70.0],
    "children": [["AXRole": mode == "text-bounds" ? "AXTextArea" : "AXGroup", "AXIdentifier": "BackForwardSegmentedControl", "pid": 321,
                  "frame": mode == "tiny" ? ["x": 99.5, "y": 49.5, "width": 1.0, "height": 1.0] : ["x": 76.0, "y": 26.0, "width": 48.0, "height": 44.0]]]]
let content: DriverObject = ["AXRole": "AXWebArea", "pid": 321, "frame": ["x": 0.0, "y": 70.0, "width": 400.0, "height": 230.0]]
let root: DriverObject = ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false, "pid": 321,
    "frame": ["x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0],
    "children": mode == "no-web" ? [toolbar] : (mode == "unlisted" || replay != nil) ? [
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
let motion = ["motion-away", "motion-repaint"].contains(mode)
let personProviders = motion ? DriverPersonProviders(sample: {
    DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10,
        frontmostPID: 999, pointerPID: active ? (mode == "motion-repaint" ? 321 : 999) : nil)
}) : .fixture
let core = DriverCore(fixture: fixture, personProviders: personProviders)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
let beliefLock = NSLock()
var fixtureBelief = mode == "click-recovery"
var active: Bool {
    get { beliefLock.lock(); defer { beliefLock.unlock() }; return fixtureBelief }
    set { beliefLock.lock(); defer { beliefLock.unlock() }; fixtureBelief = newValue }
}
var covered = false, prepared = false, captures = 0, events = [String](), posts = 0
func gpc1Event(_ event: String, _ fields: DriverObject = [:]) {
    var row = fields
    row["gpc1"] = event
    row["at"] = ProcessInfo.processInfo.systemUptime
    var bytes = try! JSONSerialization.data(withJSONObject: row); bytes.append(10)
    FileHandle.standardError.write(bytes)
}
func moveWindow(to x: Double = 1) {
    var data = core.inventory.fixture!, windows = data["windows"] as! [DriverObject]
    var rect = windows[0]["bounds"] as! DriverObject; rect["x"] = x
    windows[0]["bounds"] = rect; data["windows"] = windows; core.inventory.fixture = data
    _ = core.inventory.state()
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
    func currentPixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int)? {
        // The retained GBR3 Firefox shape is unchanged. Challenge the bounds
        // of that same window immediately after its census for the scale read.
        if request.method == "click" && mode == "phase-a-window-moved" {
            events.append("window-moved")
            moveWindow(to: 2)
        }
        return (800, 600)
    }
    private let plain = GBR3Capture.makeImage(changed: false)
    private let marked = GBR3Capture.makeImage(changed: true)
    private static func makeImage(changed: Bool) -> CGImage {
        let count = mode == "large" ? 8080 : mode.hasPrefix("stale") ? 2764 : 7689
        let delta: UInt8 = mode == "large" ? 165 : mode == "subtle" ? 1 : 10
        var bytes = opaqueBlackPixels
        if changed {
            let x0 = Int((point.x - 24) * 2), y0 = Int((point.y - 24) * 2)
            for index in 0..<count {
                let x = x0 + index % 96, y = y0 + index / 96
                if y < 140 || ["content", "subtle", "swap", "web-toolbar", "tiny", "stale", "stale-frontmost", "motion-repaint"].contains(mode) {
                    bytes[(y * 800 + x) * 4] = delta
                }
            }
            if ["content", "subtle", "swap", "one-content", "tiny", "motion-repaint"].contains(mode) { bytes[(145 * 800 + x0) * 4] = 1 }
        }
        let data = Data(bytes) as CFData
        return CGImage(width: 800, height: 600, bitsPerComponent: 8, bitsPerPixel: 32,
            // GPW3: 8-bit BGRA (alpha byte 3), the shipped capture format the re-capture cap requires.
            bytesPerRow: 3200, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue).union(.byteOrder32Little),
            provider: CGDataProvider(data: data)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    }
    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
        #if SLEIGHT_DRIVER_FIXTURES
        if gateCaptureInProgress {
            activeCaptures += 1; events.append("active-capture")
            return DriverCapturedImage(image: plain, target: target)
        }
        #endif
        captures += 1; events.append("capture")
        if active {
            activeCaptures += 1; events.append("active-capture")
            clock += (replay?["captureMs"] as? Double ?? (mode == "capture-stall" ? 350 : 0)) / 1000
            if mode == "person-contact" && activeCaptures == 1 {
                request.personWatch?.touch()
                request.inputRelease?.yieldForPerson()
            }
        } else if captures == 2 {
            clock += (replay?["phaseACaptureMs"] as? Double ?? (mode == "old-phase-a" ? 600 : 0)) / 1000
        }
        if active && ["click-stop", "click-retire"].contains(mode) {
            gpc1Event("capture-stalled")
            Thread.sleep(forTimeInterval: mode == "click-stop" ? 0.1 : 0.55)
            gpc1Event("capture-returned")
            try request.check()
        }
        if active && mode == "bounds" { moveWindow() }
        if active { covered = true }
        let changed = active && replay == nil &&
            !["cover", "panel", "equal", "secure-hit", "person-contact", "capture-stall",
              "hit-older", "expire-before-post", "window-closed", "motion-away", "receiver-frame", "receiver-label"].contains(mode)
            || mode.hasPrefix("stale") && captures > 1
        return DriverCapturedImage(image: changed ? marked : plain, target: target)
    }
}
struct GBR3Prepared: DriverPointerPrepared {
    let steps: [DriverPointerStep]
    func send(_ index: Int) throws {
        posts += 1; events.append(steps[index].release == nil ? "up" : "down")
        if mode == "window-closed", steps[index].release != nil {
            var data = core.inventory.fixture!
            data["windows"] = [DriverObject]()
            core.inventory.fixture = data
            _ = core.inventory.state()
        }
    }
    func release(_ index: Int) throws { posts += 1; events.append("up") }
}
struct GBR3Pointer: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        prepared = true
        return GBR3Prepared(steps: steps)
    }
}
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: {
        // The guard's modifier sample stands in for the removed secure-input sample (strip2 F1).
        if active && mode == "guard-stall" && !guardStalled { guardStalled = true; clock += 0.16 }
        return 0
    },
    snapshot: { _ in
        // This sample falls between the full guard and cheap activation guard.
        // Restore the transient first race here so either mutant is isolated.
        if mode == "phase-a-window-moved" { moveWindow(to: 0) }
        if mode == "activation-window-moved" {
            events.append("window-moved")
            moveWindow(to: 2)
        }
        return DriverFocusSnapshot(pid: 999, processStart: "owner", window: nil)
    }, belief: { _, budget in
        if mode == "click-stop" && !active { gpc1Event("clear-read", ["budget": budget]) }
        if active {
            events.append("believed")
            clock += (replay?["beliefMs"] as? Double ?? (mode == "capture-stall" ? 40 : 0)) / 1000
        } else {
            clock += (replay?["cleanupMs"] as? Double ?? 0) / 1000
        }
        return active
    },
    makeEvent: { state in { _ in
        active = state; events.append(state ? "activate" : "deactivate")
        if mode.hasPrefix("click-") { gpc1Event(state ? "activate" : "deactivate") }
    } },
    now: fixtureNow, pause: { if virtual { clock += $0 } else { Thread.sleep(forTimeInterval: $0) } }, restore: { _, _, _ in false },
    frontmost: { DriverFocusSnapshot(pid: ["stale-frontmost", "hit-older"].contains(mode) ? 321 : 999, processStart: "owner", window: nil) }, personInputSince: { _ in false }))
runtime.registerSettleAndPerson()
let pointerSink: DriverPointerSink
#if SLEIGHT_DRIVER_FIXTURES
if options["gatedPointer"] as? Bool == true {
    pointerSink = GatedPointerRecorder(onPrepare: { prepared = true }, record: { posts += 1; events.append($0) })
} else { pointerSink = GBR3Pointer() }
#else
pointerSink = GBR3Pointer()
#endif
let hitTest: (CGPoint) throws -> DriverNode? = { _ in
    events.append("hit")
    let hitBegan = ProcessInfo.processInfo.systemUptime
    let wasActive = active
    defer {
        if wasActive { hitCostMs.append((ProcessInfo.processInfo.systemUptime - hitBegan) * 1000) }
    }
    if wasActive {
        activeHits += 1
    }
    if prepared && mode == "text-bounds" { moveWindow() }
    if mode == "cover-phase-a" || covered && mode == "cover" {
        return DriverNode(fake: ["AXRole": "AXButton", "pid": 76377, "AXParent": root], path: "foreign")
    }
    if mode == "unlisted" || replay != nil { return DriverNode(fake: root, path: "42") }
    var hit = (toolbar["children"] as! [DriverObject])[0]
    if covered && mode == "receiver-label" { hit["AXTitle"] = "Accept all" }
    if covered && mode == "secure-hit" { hit["AXSubrole"] = "AXSecureTextField" }
    if prepared && mode == "text-bounds" || covered && mode == "receiver-frame" {
        var frame = hit["frame"] as! DriverObject
        frame["x"] = (frame["x"] as! Double) + 1
        hit["frame"] = frame
    }
    let webPath = mode == "web-toolbar"
    if covered && mode == "panel" { return DriverNode(fake: hit.merging(["AXParent": root]) { _, n in n }, path: "42/panel") }
    if mode == "below" || mode == "one-content" { hit = content }
    let toolbarParent = webPath ? ["AXRole": "AXWebArea", "pid": 321, "AXParent": root] as DriverObject : root
    hit["AXParent"] = mode == "below" || mode == "one-content" ? root : toolbar.merging(["AXParent": toolbarParent]) { _, n in n }
    return DriverNode(fake: hit, path: webPath ? "42/0/0/0" : mode == "below" || mode == "one-content" ? "42/1" : "42/0/0")
}
#if SLEIGHT_DRIVER_FIXTURES
#endif
runtime.registerRuntimeInputs(pointerSink: pointerSink, pointerFocus: focus, captureBackend: GBR3Capture(), coordinateHitTest: hitTest)
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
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
        let lineage = map.inputLineage
        map = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root, elements: elements, truncated: false)
        map.inputLineage = lineage
    }
    core.coordinateMaps[id] = map
    return [:]
}
runtime.register(method: "fixtureStats") { _, _ in
    driverFlushInputDiagnosticsForFixture()
    return ["events": events, "posts": posts, "activeCaptures": activeCaptures, "activeHits": activeHits,
        "activeFrameReads": activeFrameReads, "hitCostMs": hitCostMs, "hitProofMs": hitProofMs]
}
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods] }
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
