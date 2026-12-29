import Foundation
import CoreGraphics

let fixturePath = CommandLine.arguments.dropFirst().first
let fixtureData = try fixturePath.map { try Data(contentsOf: URL(fileURLWithPath: $0)) } ?? Data(readLine()!.utf8)
let fixture = try DriverJSON.decode(fixtureData)
let mode = fixture["mode"] as? String
let placeholderControl = fixture["placeholderControl"] as? String
let popupParentMode = fixture["popupParentMode"] as? String ?? mode
var actions: [String] = [], posts = 0, checkpoints = 0, readAtDown = 0
var webClickPrepared = false
var downPoint: [CGFloat] = []
var eventOrder: [String] = []
var pendingSafariChoice: String?
var firstSafariReadFailed = false
var d126PreflightRead = false
var fixtureCall = 0
var observedPersonEpoch: UInt64 = 0
let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
    install: { _ in true }, enabled: { true }, secure: { false }, drain: { true }, now: personNow))
let core = DriverCore(fixture: fixture, personProviders: DriverPersonProviders(sample: {
    DriverPersonSample(at: personNow(), quietAge: 10, frontmostPID: 99, pointerPID: nil)
}, now: personNow, wait: personWait, inputSequence: { witness.proof().sequence + observedPersonEpoch }, witness: witness))

func updateTree(_ update: (inout DriverObject) -> Void) {
    var next = core.inventory.fixture!, trees = next["trees"] as! DriverObject, root = trees["7"] as! DriverObject
    update(&root)
    trees["7"] = root; next["trees"] = trees
    if var windows = next["axWindows"] as? [DriverObject], let key = root["key"] as? String,
       let slot = windows.firstIndex(where: { $0["key"] as? String == key }) {
        windows[slot] = root
        next["axWindows"] = windows
    }
    core.inventory.fixture = next
}

func setFixtureWindowWidth(_ width: Double) {
    var next = core.inventory.fixture!, windows = next["windows"] as! [DriverObject]
    var bounds = windows[0]["bounds"] as! DriverObject
    bounds["width"] = width
    windows[0]["bounds"] = bounds
    next["windows"] = windows
    core.inventory.fixture = next
    _ = core.inventory.state()
}

func addPopupFixtureWindow() {
    var next = core.inventory.fixture!, windows = next["windows"] as! [DriverObject]
    var extra = windows[0]
    extra["windowId"] = "8"
    windows.append(extra)
    next["windows"] = windows
    core.inventory.fixture = next
}

func updateNode(_ key: String, _ update: (inout DriverObject) -> Void) {
    func updateChild(_ node: inout DriverObject) {
        if node["key"] as? String == key { update(&node); return }
        guard var children = node["children"] as? [DriverObject] else { return }
        for index in children.indices { updateChild(&children[index]) }
        node["children"] = children
    }
    updateTree(updateChild)
}

func liveNode(_ key: String, in node: DriverNode) -> DriverNode? {
    if node.fake?["key"] as? String == key { return node }
    for (index, child) in (node.fake?["children"] as? [DriverObject] ?? []).enumerated() {
        if let found = liveNode(key, in: DriverNode(fake: child, path: node.path + "/\(index)")) { return found }
    }
    return nil
}

// D133 review: a fake node's children are frozen at its read. The competing
// surface witnesses need the gate's live child reads to see the late node.
func liveFixtureChildren(_ key: String) -> [DriverObject]? {
    guard fixture["competingAXRole"] != nil,
          let root = (core.inventory.fixture?["trees"] as? DriverObject)?["7"] as? DriverObject else { return nil }
    func find(_ node: DriverObject) -> DriverObject? {
        if node["key"] as? String == key { return node }
        for child in node["children"] as? [DriverObject] ?? [] { if let found = find(child) { return found } }
        return nil
    }
    return find(root)?["children"] as? [DriverObject]
}

// D49: the gate verifies each live child's reverse edge as it walks the
// revealed image's group. The synthetic tree stores only downward links.
func liveGroupParent(_ path: String) -> DriverObject? {
    guard let base = core.maps["7"]?.root.path, path.hasPrefix(base + "/"),
          var parent = (core.inventory.fixture?["trees"] as? DriverObject)?["7"] as? DriverObject else { return nil }
    for part in path.dropFirst(base.count).split(separator: "/").dropLast() {
        guard let index = Int(part), let children = parent["children"] as? [DriverObject],
              children.indices.contains(index) else { return nil }
        parent = children[index]
    }
    return parent
}

func applySafariChoice() {
    guard let choice = pendingSafariChoice else { return }
    pendingSafariChoice = nil
    updateNode("target") { target in
        target["AXExpanded"] = false
        if mode != "detached-choice-no-op" { target["AXValue"] = choice }
        if mode == "detached-empty-echo" {
            var children = target["children"] as! [DriverObject]
            children[0]["AXExpanded"] = false
            target["children"] = children
        }
    }
    updateNode("browser-view") { host in
        host["children"] = (host["children"] as! [DriverObject]).filter { $0["key"] as? String != "detached-menu" }
    }
}

func showContextMenu() {
    // E5 dropdown T35 and slow dropdown T21. The menu is outside Region.
    let context = fixture["contextMenu"] as! DriverObject
    updateTree { root in
        var children = root["children"] as! [DriverObject]
        var surface = children[0], content = surface["children"] as! [DriverObject]
        content.append(context)
        surface["children"] = content; children[0] = surface; root["children"] = children
    }
}

// D121: every pointer post goes through the production gate edge, DriverPointerNativeSink's own Prepared (so the
// pointer loop still sees a refused primitive as undispatched). This fixture build records the gate's events instead
// of posting them. The reply
// counts only the events the gate dispatched (gatePointerPosts below).
final class WebControlSink: DriverPointerSink {
    private let gated = DriverPointerNativeSink()
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        try prepare(steps, window: window, target: .unbound)
    }
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        webClickPrepared = true
        return try gated.prepare(steps, window: window, target: target)
    }
}
// The read current at the gate's last live hit; a down the gate then dispatched was admitted against it.
var readAtHit = 0
// Folds the gate's dispatched button events into the reply: down and up follow the hit that admitted them.
func gatePointerPosts() {
    let points = DriverGateFixtureCounter.shared.drainPointerEvents()
    let buttons = DriverGateFixtureCounter.shared.drain().compactMap { entry -> String? in
        switch UInt32(entry.split(separator: ":").last ?? "") {
        case CGEventType.leftMouseDown.rawValue, CGEventType.rightMouseDown.rawValue, CGEventType.otherMouseDown.rawValue: return "down"
        case CGEventType.leftMouseUp.rawValue, CGEventType.rightMouseUp.rawValue, CGEventType.otherMouseUp.rawValue: return "up"
        default: return nil
        }
    }
    guard !buttons.isEmpty else { return }
    if buttons.first == "down" {
        readAtDown = readAtHit
        if let point = points.first?["point"] as? [CGFloat] { downPoint = point }
    }
    posts += buttons.count
    let at = (eventOrder.lastIndex(of: "hit") ?? eventOrder.count - 1) + 1
    eventOrder.insert(contentsOf: buttons, at: at)
}

let access = DriverSemanticAccess(attributes: { node, names, request in
    var attrs = try node.attributes(names, request: request)
    // The Forest sibling is from the same Region read. Simulate its selected
    // flag changing only when the live menu is sampled for admission.
    if mode == "popup-sibling-state", node.fake?["AXIdentifier"] as? String == "sibling",
       names.contains(kAXSelectedAttribute) { attrs[kAXSelectedAttribute] = true }
    if mode == "closed-before-option", actions == ["AXPress:Region"], node.fake?["key"] as? String == "target",
       names.contains("AXExpanded") { attrs["AXExpanded"] = false }
    return attrs
},
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    actionNames: { node, _ in
        if node.fake?["key"] as? String == "empty-echo" {
            if placeholderControl == "changed-live-actions" { return ["AXCancel"] }
            if let names = fixture["placeholderLiveActions"] as? [String] { return names }
        }
        return node.fake?["actions"] as? [String] ?? []
    },
    secondaryActions: { try $0.secondaryActions($1) },
    perform: { node, action, request in
        actions.append(action + ":" + (node.fake?["AXTitle"] as? String ?? node.fake?["AXDescription"] as? String ?? ""))
        if action == "AXScrollToVisible" { eventOrder.append("scroll") }
        if action == "AXPress", request.revealPress != nil { eventOrder.append("press") }
        if action == "AXPress", mode == "press-uncertain" { throw DriverFault("ACTION_UNCONFIRMED") }
        if action == "AXScrollToVisible", mode != "still-outside" {
            updateNode("target") { target in
                target["frame"] = fixture["surveyRevealFrame"] ?? ["x": 20.0, "y": 40.0, "width": 60.0, "height": 22.0]
                if mode == "replaced" { target["key"] = "replacement" }
            }
        }
        if action == "AXScrollToVisible" {
            if mode == "changed-sibling-consent" {
                updateNode("consent-sibling") { $0["AXTitle"] = "Accept all" }
            }
            updateNode("scrollbar") { bar in
                bar["AXValue"] = 1
                if mode == "replaced-scrollbar" { bar["key"] = "replacement-bar" }
                if mode == "changed-scrollbar-help" { bar["AXHelp"] = "Changed after scroll" }
            }
        }
        if action == "AXScrollToVisible", mode == "person-after-scroll" {
            // Inert session-tap metadata, as in fixtures/input-witness.swift.
            witness.receive(CGEventType.leftMouseDown.rawValue, at: personNow(),
                frontmostPID: 42, pointerPID: 42, scoped: true)
        }
        if fixture["popup"] != nil && action == "AXShowMenu" { showContextMenu() }
        if action == "AXPress", node.fake?["AXRole"] as? String == "AXPopUpButton" {
            if mode == "context-instead" { showContextMenu(); return }
            if mode == "detached-list-before" {
                updateNode("workshop-list") { $0["AXExpanded"] = false }
            }
            updateNode("target") { target in
                target["AXExpanded"] = true
                if fixture["detachedPopup"] == nil { target["children"] = [fixture["popup"]!] }
                if mode == "detached-empty-echo" {
                    var children = target["children"] as! [DriverObject]
                    children[0]["AXExpanded"] = true
                    if placeholderControl == "changed-subrole" { children[0].removeValue(forKey: "AXSubrole") }
                    if placeholderControl == "changed-actions-on-open" { children[0]["actions"] = ["AXCancel"] }
                    if placeholderControl == "second-actionable-menu" {
                        let menu = fixture["popup"] as! DriverObject
                        children[0]["children"] = [(menu["children"] as! [DriverObject])[1]]
                    }
                    target["children"] = children
                }
            }
            if fixture["detachedPopup"] != nil {
                updateNode("browser-view") { host in
                    var children = host["children"] as! [DriverObject]
                    children.append(fixture["popup"] as! DriverObject)
                    host["children"] = children
                }
                if let surfaces = fixture["popupCGWindowsOnOpen"] as? [DriverObject] {
                    core.inventory.fixture!["cgWindows"] = (fixture["windows"] as! [DriverObject]) + surfaces
                }
                if mode == "detached-window-set-changed" {
                    addPopupFixtureWindow()
                }
            }
        }
        if action == "AXPress", node.fake?["AXRole"] as? String == "AXMenuItem" {
            if fixture["detachedPopup"] != nil {
                pendingSafariChoice = node.fake?["AXTitle"] as? String
                return
            }
            updateNode("target") { target in
                target["AXExpanded"] = false
                target["AXValue"] = node.fake?["AXTitle"]
                target["children"] = [] as [DriverObject]
            }
        }
        if action == "AXCancel", node.fake?["key"] as? String == "detached-menu" {
            pendingSafariChoice = "Choose a region"
        }
    }, parent: { node, _ in
        if node.fake?["key"] as? String == "detached-menu" {
            if popupParentMode == "detached-parent-read-error" {
                var fault = DriverFault("AX_UNAVAILABLE")
                fault.axAttribute = DriverRefusalDiagnostics.attribute(kAXParentAttribute)
                fault.axError = -25200
                throw fault
            }
            if popupParentMode == "detached-host-parent" || popupParentMode == "detached-wrong-parent" {
                let key = popupParentMode == "detached-host-parent" ? "browser-view" : "target"
                return core.maps["7"]?.elements.values.first { $0.node.fake?["key"] as? String == key }?.node
            }
            return nil
        }
        guard let slash = node.path.lastIndex(of: "/") else { return nil }
        let path = String(node.path[..<slash])
        return core.maps["7"]?.elements.values.first { $0.node.path == path }?.node
    }, children: { node, request in
        if placeholderControl == "unreadable-children", node.fake?["key"] as? String == "empty-echo" {
            var fault = DriverFault("AX_UNAVAILABLE")
            fault.axAttribute = DriverRefusalDiagnostics.attribute(kAXChildrenAttribute)
            fault.axError = -25200
            throw fault
        }
        if node.fake?["key"] as? String == "browser-view", let live = liveFixtureChildren("browser-view") {
            return live.enumerated().map { DriverNode(fake: $0.element, path: node.path + "/\($0.offset)") }
        }
        let children = try node.children(request, limit: 256).0
        if mode == "reordered-before-option", node.fake?["key"] as? String == "detached-menu" { return Array(children.reversed()) }
        return children
    }, focused: { _, _ in nil })
let frontmost = DriverFocusSnapshot(pid: 99, processStart: "person", window: nil)
var beliefActive = false
let revealFaultModes = ["grev1-focus-changed", "grev1-unhealthy", "grev1-missing-click-proof", "grev1-unknown-delivery"]
let focus = (["background-overlay", "grev1-background-converges"] + revealFaultModes).contains(mode ?? "") ? DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { 0 }, snapshot: { _ in frontmost }, belief: { _, _ in beliefActive },
    makeEvent: { state in { _ in
        beliefActive = state
        eventOrder.append(state ? "activate" : "deactivate")
    } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
    frontmost: { frontmost }, personInputSince: { _ in false })) : nil
// The live hit, for the gate's pointer proof at dispatch and the route's coordinate reads alike.
let fixtureHit: (CGPoint) throws -> DriverNode? = { point in
        eventOrder.append("hit"); readAtHit = core.maps["7"]?.id ?? 0
        if let hitKey = fixture["recordedGroupHit"] as? String,
           let map = core.maps["7"], let root = (core.inventory.fixture?["trees"] as? DriverObject)?["7"] as? DriverObject {
            if mode == "gq2-live-sibling" {
                updateNode("late-child") { $0["actions"] = ["AXPress"] }
            }
            // gint43: the image's live role changes at hit time; the read and the grant saw an image.
            if mode == "gq2-live-role" {
                updateNode("target") { $0["AXRole"] = "AXStaticText" }
            }
            // gint43: an inert descendant that belongs to another process at hit time.
            if mode == "gq2-foreign-child" {
                updateNode("late-child") { $0["pid"] = 43 }
            }
            if mode == "gq2-window-change" {
                setFixtureWindowWidth(1200)
            }
            if mode == "gq2-restore-bounds-at-hit" { setFixtureWindowWidth(1280) }
            if mode == "gq2-nested-late-menu" {
                let menu: DriverObject = ["pid": 42, "windowId": "31", "layer": 101,
                    "bounds": ["x": 90, "y": 102, "width": 180, "height": 75]]
                core.inventory.fixture!["cgWindows"] = (fixture["windows"] as! [DriverObject]) + [menu]
            }
            if mode == "gq2-person-after-hit" {
                witness.receive(CGEventType.leftMouseDown.rawValue, at: personNow(),
                    frontmostPID: 42, pointerPID: 42, scoped: true)
            }
            let liveRoot = (core.inventory.fixture?["trees"] as? DriverObject)?["7"] as? DriverObject ?? root
            let covered = mode == "gq2-covered-at-hit"
            return liveNode(covered ? "late-child" : hitKey, in: DriverNode(fake: liveRoot, path: map.root.path))
        }
        let expected = mode == "outside-scroller" ? CGPoint(x: 324, y: 61)
            : (fixture["surveyRevealFrame"] == nil ? CGPoint(x: 50, y: 51) : CGPoint(x: 324, y: 502.5))
        let chromePoint = fixture["gclk1ChromePoint"] as? [Double]
        guard point == expected || chromePoint == [point.x, point.y] else { return nil }
        guard let target = core.maps["7"]?.elements.values.first(where: { $0.node.fake?["key"] as? String == "target" }) else { return nil }
        let overlay = ["AXRole": "AXButton", "pid": 42, "key": "cover"]
        switch mode {
        case "gint34-stop-at-hit": throw DriverFault("USER_STOPPED")
        case "gint34-pause-at-hit": throw DriverPersonPause("Fixture person pause.")
        case "gturn1d-address-bar":
            return DriverNode(fake: ["AXRole": "AXTextField", "pid": 42, "key": "address",
                "frame": ["x": 290.0, "y": 492.0, "width": 80.0, "height": 22.0]], path: "address")
        case "gref2c-group-hit":
            return DriverNode(fake: ["AXRole": "AXGroup", "pid": 42, "key": "group",
                "frame": ["x": 290.0, "y": 492.0, "width": 80.0, "height": 22.0]], path: "group")
        case let testMode where (["grev1-converges", "grev1-background-converges", "grev1-replaced-after-hit", "grev1-person-after-hit"] + revealFaultModes).contains(testMode ?? ""):
            if eventOrder.filter({ $0 == "hit" }).count > 1 { return target.node }
            if mode == "grev1-replaced-after-hit" { updateNode("target") { $0["key"] = "replacement" } }
            if mode == "grev1-person-after-hit" {
                witness.receive(CGEventType.leftMouseDown.rawValue, at: personNow(),
                    frontmostPID: 42, pointerPID: 42, scoped: true)
            }
            return DriverNode(fake: ["AXRole": "AXGroup", "pid": 42, "key": "group",
                "frame": ["x": 290.0, "y": 492.0, "width": 80.0, "height": 22.0]], path: "group")
        case "grev1-toolbar", "grev1-cookie-banner", "grev1-modal":
            return core.maps["7"]?.elements.values.first { $0.node.fake?["key"] as? String == "cover" }?.node
        case "overlay", "background-overlay": return DriverNode(fake: overlay, path: target.node.path + "/overlay")
        case "foreign-hit": return DriverNode(fake: ["AXRole": "AXButton", "pid": 99, "key": "cover"], path: "foreign")
        case "no-hit": return nil
        default: return target.node
        }
}
let semantic = DriverSemantic(access: access, beforeInput: { _, _ in })
// prepare() waits for this fixture before the real client creates its nonce.
// Read it separately so stdio buffering cannot consume the client's first ping.
if fixturePath != nil { FileHandle(fileDescriptor: 5).write(Data([1])) }
let nonce = fixturePath == nil ? String(repeating: "a", count: 64)
    : String(decoding: FileHandle(fileDescriptor: 6).readDataToEndOfFile(), as: UTF8.self)
let runtime = DriverRuntime(core: core, nonce: nonce)
driverSemanticAdapter = semantic
runtime.registerRuntimeInputs(pointerSink: WebControlSink(), pointerFocus: focus,
    semantic: semantic, coordinateHitTest: fixtureHit)
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "settle") { request, core in
    if let read = driverInteger(request.params["afterReadId"]), core.maps["7"]?.id != read {
        throw DriverFault("STALE_READ")
    }
    return ["settled": true, "reason": "quiet"]
}

// Both the raw replay and the real-client wire drive the same inert AX provider
// after the gate dispatches. The fixture wraps DriverRuntime.handle to bind the request.
var gateEffectRequest: DriverRequest?
DriverGateFixtureCounter.shared.setAXEffect { node, name, value in
    guard let request = gateEffectRequest else { throw DriverFault("DRIVER_INTERNAL") }
    if let value { try access.fixtureWrite(node, name, value, request) }
    else { try access.fixtureAction(node, name, request) }
}

if fixturePath != nil {
    runtime.register(method: "fixtureBrowserPosts") { _, core in
        gatePointerPosts()
        return ["posted": core.windowBaseline?.posted ?? 0, "pointerPosts": posts, "actions": actions, "downPoint": downPoint]
    }
    runtime.register(method: "ping") { _, _ in
        ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods]
    }
    runtime.register(method: "personState") { request, core in
        try core.person.state(window: core.inventory.bound(request.params))
    }
    runtime.serve()
    exit(0)
}

var previous = 0
FileHandle(fileDescriptor: 5).write(Data([1]))
while let line = readLine() {
    var raw = try DriverJSON.decode(Data(line.utf8)), params = raw["params"] as! DriverObject
    if raw["method"] as? String != "getAXState" {
        let person = try core.person.state(window: core.inventory.bound(params))
        params["personToken"] = person["token"]
        if var args = params["args"] as? [Any], let row = driverInteger(args.first),
           row == driverInteger(fixture["recordedNumber"]),
           let map = core.maps["7"], let target = map.elements.values.first(where: { $0.node.fake?["key"] as? String == "target" }) {
            args[0] = target.number
            params["args"] = args
            if driverInteger(params["revealPress"]) == row { params["revealPress"] = target.number }
        }
        raw["params"] = params
        if let id = params["windowId"] as? String, let map = core.maps[id], map.id == driverInteger(params["readId"]),
           let token = map.inputLineage?.token {
            raw["readLineages"] = ["input": token]
        }
    }
    let request = try DriverRequest(raw, nonce: nonce, previous: previous)
    if request.isAction { request.inputRelease = runtime.inputRelease }
    defer { DriverGate.retire(request) }
    previous = request.id
    fixtureCall = request.id
    // gspace1 (Astra 2): the live WindowServer sample loses the bound window while its own recheck still lists it.
    if request.id == 2, let surfaces = fixture["cgWindowsBeforeOpen"] as? [DriverObject] { core.inventory.fixture!["cgWindows"] = surfaces }
    if request.id == 4, let surfaces = fixture["cgWindowsBeforeOption"] as? [DriverObject] { core.inventory.fixture!["cgWindows"] = surfaces }
    if request.id == 3, let frame = fixture["popupFrameAfterFirstRead"] as? DriverObject {
        updateNode("detached-menu") { $0["frame"] = frame }
    }
    if request.id == 4, let role = fixture["competingAXRole"] as? String {
        updateNode("browser-view") { host in
            var children = host["children"] as! [DriverObject]
            children.append(["AXRole": role, "AXExpanded": true, "pid": 42,
                "key": "competing-surface", "children": [DriverObject]()])
            host["children"] = children
        }
    }
    if request.id == 3, let surfaces = fixture["popupCGWindowsAfterFirstRead"] as? [DriverObject] {
        core.inventory.fixture!["cgWindows"] = (fixture["windows"] as! [DriverObject]) + surfaces
    }
    if request.id == 4, let surfaces = fixture["popupCGWindowsBeforeOption"] as? [DriverObject] {
        core.inventory.fixture!["cgWindows"] = (fixture["windows"] as! [DriverObject]) + surfaces
    }
    if request.id == 3, mode == "detached-list-live" {
        updateNode("workshop-list") { $0["AXExpanded"] = true }
    }
    if request.id == 3, mode == "detached-window-set-after-first-read" { addPopupFixtureWindow() }
    if request.id == 3, mode == "detached-person-after-open" || placeholderControl == "person-after-open" {
        witness.receive(CGEventType.leftMouseDown.rawValue, at: personNow(),
            frontmostPID: 42, pointerPID: 42, scoped: true)
    }
    if request.id == 3, placeholderControl == "changed-actions-in-map" {
        updateNode("empty-echo") { $0["actions"] = ["AXCancel"] }
    }
    request.parentAdmission = {
        checkpoints += 1
        eventOrder.append("checkpoint")
        if mode == "checkpoint-denied" { throw DriverFault("ACTION_UNSUPPORTED") }
    }
    var reply: DriverObject
    do { reply = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { reply = runtime.replyEnvelope(request, error: fault) }
    driverFlushInputDiagnosticsForFixture()
    gatePointerPosts()
    reply["actions"] = actions; reply["posts"] = posts; reply["checkpoints"] = checkpoints; reply["eventOrder"] = eventOrder
    reply["readAtDown"] = readAtDown
    reply["downPoint"] = downPoint
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: reply) + Data([10]))
}
