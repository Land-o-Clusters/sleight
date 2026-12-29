// Staged into a fixture-only build. These providers never post input, acquire
// desktop AX objects, read the clipboard, or create a window.
// GKS1B controls: `focusedBefore` focuses the receiver before any key (as after
// a click on it); `menuFlash` marks that menu-bar title selected once a key went
// out, as Safari's Edit title read after Command+A (gint26-run1
// safari-haiku-shipping-link-G-r1 transcript line 28); `keyPath` gives the
// receiver key path its responder samplers over the same fake AX access.
var conformanceKeyPath = false, conformanceSamples = 0

// GCK-F sweep (the gdp1b harness on the base tree): one event per cell (fixture["harness"]: {event, at}),
// fired right after the at-th post (0: after the cell's read, before its first action) through the
// sources the input paths read: the protocol's Stop latch, the session dictionary's lock key, the
// session's secure-input reading, and held keys in the target (diagnostic). Every post is logged by kind.
// GDP1B adds the person provider's input sequence (the tap's epoch, "person") and the app focus the semantic
// access reads ("focusSecure" moves it to the read's secure field).
final class ConformanceHarness {
    var event: String?, at = -1, sequence: UInt64 = 0, locked = false, secure = false, touched = false, focusSecure = false
    var focusedNode: DriverNode?, focusChanged = false, spec: DriverObject?, revealAt: Double?
    var dialogReceiver: String?, dialogReceiverFocused = false
    // GKS1B `treeFocus`: the receiver row's AXFocused in reads, as the keyboard access below reports it.
    var treeFocus: (path: String, focused: () -> Bool)?
    var sampledAfterKey = false
    var sampledForeignRole = false
    var focusChangeAt: Double?
    var frameReads = [Double](), pointerTimes = [Double]()
    var fired = -1, posts: [String] = [], stop: (() -> Void)?, windows: ((String) -> Void)?
    // gsafe19 G19.4: the app's AX window list and its focused entry once a window event fired (the fixture's own before).
    var axWindows: [DriverObject]?, axFocusedWindow: Int?
    func reset(_ spec: DriverObject?) {
        self.spec = spec; focusedNode = nil; focusChanged = false; focusChangeAt = nil; revealAt = nil; frameReads = []; pointerTimes = []
        dialogReceiver = nil; dialogReceiverFocused = false; treeFocus = nil
        sampledAfterKey = false
        sampledForeignRole = false
        event = spec?["event"] as? String; at = driverInteger(spec?["at"]) ?? -1
        sequence = 0; locked = false; secure = false; touched = false; focusSecure = false; fired = -1; posts = []; axWindows = nil; axFocusedWindow = nil
    }
    // Real posts so far; "call" marks where each replayed call begins.
    var count: Int { posts.filter { $0 != "call" }.count }
    func fire() {
        guard fired < 0, let event = event, count == at else { return }
        fired = posts.count
        switch event {
        case "person": sequence += 1; touched = true
        case "lock": locked = true
        case "secureInput": secure = true
        case "focusSecure", "focusOther":
            if let delay = driverInteger(spec?["focusDelayMs"]) {
                focusChangeAt = ProcessInfo.processInfo.systemUptime + Double(delay) / 1000
            } else { moveFocus() }
        case "stop": stop?()
        // gsafe19 G19.4: the app's windows change: a dialog opens (unfocused, or focused), or the app has 157 windows
        // (with or without one dialog among them).
        case "dialog", "focusedDialog", "manyWindows", "manyWindowsDialog": windows?(event)
        default: break
        }
    }
    func moveFocus() {
        focusChanged = true
        focusSecure = event == "focusSecure"
    }
    func recordPost(_ kind: String) {
        if kind == "pointer", let began = revealAt { pointerTimes.append((ProcessInfo.processInfo.systemUptime - began) * 1000) }
        posts.append(kind); fire()
    }
    func clipboardLabel(_ node: DriverNode, names: [String]) -> String? {
        guard let path = spec?["clipboardPath"] as? String, node.path == path,
              posts.contains("call"), names.contains(kAXTitleAttribute), names.contains(kAXMenuItemCmdVirtualKeyAttribute),
              node.fake?[kAXRoleAttribute] as? String == "AXLink" else { return nil }
        return spec?["clipboardLabel"] as? String
    }
    func changedAttributes(_ node: DriverNode, names: [String], attributes: DriverObject) -> DriverObject {
        guard fired >= 0, node.path == spec?["expandedPath"] as? String, names.contains("AXExpanded") else { return attributes }
        var updated = attributes
        updated["AXExpanded"] = true
        return updated
    }
    func revealedFrame(_ node: DriverNode) -> CGRect? {
        guard let began = revealAt, let spec = spec?["reveal"] as? DriverObject,
              let title = spec["title"] as? String, node.fake?[kAXTitleAttribute] as? String == title,
              var frame = driverRect(spec["frame"]) else { return nil }
        let now = ProcessInfo.processInfo.systemUptime
        frameReads.append((now - began) * 1000)
        if let ms = driverInteger(spec["movesForMs"]), (now - began) * 1000 < Double(ms) {
            frame.origin.y += (now - began) * 50 + 10
        }
        return frame
    }
    var log: DriverObject { ["fired": fired, "posts": posts, "after": fired < 0 ? [] : Array(posts[fired...]),
        "frameReads": frameReads, "pointerTimes": pointerTimes] }
}
extension ConformanceHarness { static let shared = ConformanceHarness() } // lazy: this file follows main.swift's top-level code

func conformanceNode(_ path: String, core: DriverCore) -> DriverNode? {
    let parts = path.split(separator: "/")
    guard let id = parts.first, let trees = core.inventory.fixture?["trees"] as? DriverObject,
          var node = trees[String(id)] as? DriverObject else { return nil }
    for part in parts.dropFirst() {
        guard let index = Int(part), let children = node["children"] as? [DriverObject],
              children.indices.contains(index) else { return nil }
        node = children[index]
    }
    return DriverNode(fake: node, path: path)
}

func conformanceHit(_ core: DriverCore) -> DriverNode? {
    let harness = ConformanceHarness.shared
    let key = harness.fired >= 0 && harness.spec?["hitAfter"] != nil ? "hitAfter" : "hit"
    return (harness.spec?[key] as? String).flatMap { conformanceNode($0, core: core) }
}

final class ConformanceCapture: DriverCaptureBackend {
    func preflight() -> Bool { true }
    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
        let width = Int(target.bounds.width), height = Int(target.bounds.height)
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        return DriverCapturedImage(image: context.makeImage()!, target: target)
    }
}

func conformanceCore(_ fixture: DriverObject, keyPosted: @escaping () -> Bool = { false }) -> DriverCore {
    let control = fixture["commandFixture"] as? DriverObject
    let harness = ConformanceHarness.shared
    harness.reset(fixture["harness"] as? DriverObject)
    var person = DriverPersonProviders.fixture
    if fixture["harness"] != nil, let target = ((fixture["windows"] as? [DriverObject])?.first?["pid"]).flatMap(driverInteger) {
        person.sample = { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: harness.touched ? 0 : 10,
            frontmostPID: harness.touched ? target : Int(getpid()), pointerPID: nil, held: harness.touched,
            keyboardHeld: harness.touched, pointerHeld: false) }
        person.inputSequence = { harness.sequence }
    }
    if driverBoolean(control?["personHeld"]) == true, let pid = driverInteger(control?["pid"]) {
        let started = ProcessInfo.processInfo.systemUptime
        var now = started
        person.now = { now }
        person.wait = { now += $0 }
        person.sample = {
            DriverPersonSample(at: now, quietAge: 0, frontmostPID: pid, pointerPID: nil,
                               held: true, keyboardHeld: true, pointerHeld: false)
        }
    }
    let base = fixture["session"] as? DriverObject ?? ["kCGSSessionOnConsoleKey": true,
        "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false]
    let session = DriverSessionProviders(dictionary: {
        var state = base; if harness.locked { state["CGSSessionScreenIsLocked"] = true }; return state
    }, acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { harness.secure })
    let core = DriverCore(fixture: fixture, personProviders: person, sessionProviders: session)
    if let after = fixture["windowsAfterCommand"] as? [DriverObject] {
        core.inventory.conformanceWindows = { keyPosted() ? after : nil }
    }
    if let control = control, let pid = driverInteger(control["pid"]).flatMap(Int32.init(exactly:)),
       let root = control["window"] as? String {
        let receiverPath = control["receiverPath"] as? String
        // Let the post-command read acquire a valid baseline. For the late-change
        // cases the receiver changes at the first per-key sample, not during that read.
        let receiverChanged = {
            keyPosted() && (driverBoolean(control["changeOnSample"]) != true || harness.sampledAfterKey)
        }
        let initial = control["secure"] as? Bool == true ? "secure-field" :
            control["focusedBefore"] as? Bool == true ? receiverPath : nil
        var nodes = [String: DriverObject]()
        func index(_ node: DriverObject, path: String) {
            nodes[path] = node
            for (offset, child) in (node["children"] as? [DriverObject] ?? []).enumerated() {
                index(child, path: path + "/\(offset)")
            }
        }
        for (id, tree) in fixture["trees"] as? [String: DriverObject] ?? [:] { index(tree, path: id) }
        // b669f52c2 checks every field write's live receiver against the admission read's focused row. A recorded
        // Safari read prints a focused address field "(focused, settable)" with the footer row (gbr3-live-safari
        // safari-haiku-shipping-link-G-r1 transcript line 34), so the read agrees with the app focus modeled here.
        if driverBoolean(control["treeFocus"]) == true, driverBoolean(control["dialogReplay"]) != true, let path = receiverPath {
            harness.treeFocus = (path, { keyPosted() || initial == path })
        }
        if driverBoolean(control["dialogReplay"]) == true {
            if let boundWindow = nodes[root] { harness.axWindows = [boundWindow] }
            harness.dialogReceiver = receiverPath
            harness.dialogReceiverFocused = initial == receiverPath
        }
        core.keyboardAncestorAccess = DriverTextAccess(application: { _ in "application" as CFString },
            isElement: { ($0 as? String) != nil }, pid: { element in
                if let path = receiverPath, (element as? String) == path, receiverChanged(),
                   driverBoolean(control["otherPID"]) == true { return pid + 1 }
                return pid
            },
            copy: { element, name, _ in
                guard let id = element as? String else { return nil }
                // A later identity guard may also reject the write. Observe the
                // first sampler separately so it cannot inspect a foreign role.
                if id == receiverPath, name == kAXRoleAttribute, harness.sampledAfterKey,
                   driverBoolean(control["otherPID"]) == true { harness.sampledForeignRole = true }
                let switched = harness.fired >= 0 && harness.event == "windowChanged"
                let window = (keyPosted() || switched ? control["focusedWindowAfter"] : control["focusedWindow"]) as? String ?? root
                if id == "application" {
                    switch name {
                    case kAXMainWindowAttribute, kAXFocusedWindowAttribute: return window as CFString
                    case kAXFocusedUIElementAttribute:
                        let focused = driverBoolean(control["dialogReplay"]) == true
                            ? (harness.dialogReceiverFocused ? receiverPath : initial)
                            : (keyPosted() ? receiverPath : initial)
                        return focused.map { $0 as CFString }
                    default: return nil
                    }
                }
                if id == "secure-field" && name == kAXRoleAttribute { return "AXSecureTextField" as CFString }
                if driverBoolean(control["dialogReplay"]) == true {
                    if name == kAXFocusedUIElementAttribute, id == root, harness.dialogReceiverFocused {
                        return receiverPath.map { $0 as CFString }
                    }
                    if name == kAXChildrenAttribute, let children = nodes[id]?["children"] as? [DriverObject] {
                        return children.indices.map { "\(id)/\($0)" } as CFArray
                    }
                    if name == kAXFocusedAttribute, id == receiverPath {
                        return keyPosted() || id == initial ? kCFBooleanTrue : kCFBooleanFalse
                    }
                }
                if name == kAXSubroleAttribute, let path = receiverPath, id == path, receiverChanged(),
                   driverBoolean(control["secureAfter"]) == true { return "AXSecureTextField" as CFString }
                if name == kAXParentAttribute, let slash = id.lastIndex(of: "/") { return String(id[..<slash]) as CFString }
                return nodes[id]?[name] as CFTypeRef?
            },
            settable: { element, name, _ in
                guard let id = element as? String, name == kAXValueAttribute else { return false }
                return driverBoolean(nodes[id]?["settable"]) == true
            })
        if let title = control["menuFlash"] as? String, var menu = fixture["menu"] as? DriverObject,
           var items = menu["children"] as? [DriverObject], let at = items.firstIndex(where: { $0["AXTitle"] as? String == title }) {
            // The live read printed only "(selected, collapsed)" and no menu rows.
            items[at]["AXSelected"] = true; items[at]["AXExpanded"] = false; items[at]["children"] = [DriverObject]()
            menu["children"] = items
            core.inventory.conformanceMenu = { keyPosted() ? menu : nil }
        }
    }
    let access = core.keyboardAncestorAccess
    if conformanceKeyPath {
        core.keyboardTargetSnapshot = { pid, id, budget, _ in
            try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: id as CFString, access: access)
        }
    } else {
        core.keyboardTargetSnapshot = { _, _, _, _ in throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
    }
    return core
}

final class ConformancePointer: DriverPointerSink, DriverPointerPrepared {
    private var steps: [DriverPointerStep] = []
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { self.steps = steps; return self }
    func send(_ index: Int) throws {
        let type = index < steps.count ? steps[index].event.type : .null
        ConformanceHarness.shared.recordPost([.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(type) ? "pointer-up" : "pointer")
    }
    func release(_ index: Int) throws { ConformanceHarness.shared.recordPost("pointer-release") }
}

func conformanceInputs(_ runtime: DriverRuntime) {
    let semantic = DriverSemantic(access: DriverSemanticAccess(
        attributes: { node, names, request in
            ConformanceHarness.shared.changedAttributes(node, names: names, attributes: try node.attributes(names, request: request))
        },
        isSettable: { try $0.settable($1, request: $2) },
        set: { node, attribute, value, _ in
            let harness = ConformanceHarness.shared
            if attribute == kAXFocusedAttribute, driverBoolean(value) == true { harness.focusedNode = node }
            harness.recordPost("ax-set")
        },
        actionNames: { node, _ in node.fake?["actions"] as? [String] ?? [] },
        secondaryActions: { try $0.secondaryActions($1) },
        perform: { _, action, _ in
            let harness = ConformanceHarness.shared
            if action == "AXScrollToVisible" { harness.revealAt = ProcessInfo.processInfo.systemUptime }
            harness.recordPost("ax-perform")
        },
        parent: { node, _ in
            guard let slash = node.path.lastIndex(of: "/") else { return nil }
            let path = String(node.path[..<slash])
            return conformanceNode(path, core: runtime.core)
        },
        children: { try $0.children($1, limit: 256).0 },
        focused: { bound, _ in
            let harness = ConformanceHarness.shared
            if harness.event == "deadline", harness.fired >= 0 { throw DriverFault("DEADLINE_EXCEEDED") }
            if let at = harness.focusChangeAt, ProcessInfo.processInfo.systemUptime >= at { harness.moveFocus() }
            let rows = (bound.window["windowId"] as? String).flatMap { runtime.core.maps[$0] }?.elements.values
            if harness.focusSecure { return rows?.first(where: { $0.secure })?.node }
            if !harness.focusChanged, let focused = harness.focusedNode { return focused }
            let key = harness.focusChanged ? "focusAfter" : "focus"
            if let path = harness.spec?[key] as? String { return conformanceNode(path, core: runtime.core) }
            return harness.focusedNode ?? rows?.filter(\.focused).max(by: { $0.number < $1.number })?.node
        }),
        beforeInput: { request, _ in try request.check() }, valueWait: { _ in }, pause: { _ in })
    var keyPosted = false
    var keyDowns = 0
    var returnPosts: [String] = []
    let keys = DriverKeyboard(layout: {
        // ANSI virtual codes for the test transport. No layout query on the host.
        var layout: [String: DriverKeyboardMapping] = [:]
        for (char, code) in [("t", 17), ("l", 37), ("w", 13), ("n", 45), ("c", 8), ("x", 7), ("v", 9), ("a", 0), ("s", 1)] {
            layout[char] = DriverKeyboardMapping(keyCode: code, modifiers: [])
            layout[char.uppercased()] = DriverKeyboardMapping(keyCode: code, modifiers: ["shift"])
        }
        return layout
    }, makeEvent: { event in { _ in
        let harness = ConformanceHarness.shared
        // Count actual posts, not prepared events. The ordinary keyboard path
        // can finish without a keysDelivered field in its success receipt.
        if event.keyCode == 36 { returnPosts.append(event.type) }
        if event.type == "keyDown" {
            keyDowns += 1
            keyPosted = true
            if harness.dialogReceiver != nil { harness.dialogReceiverFocused = true }
        }
        harness.recordPost(event.type)
    } }, pause: {},
        targetSnapshot: { pid, id, budget, _, identity in
            guard conformanceKeyPath else { throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
            conformanceSamples += 1
            if keyPosted { ConformanceHarness.shared.sampledAfterKey = true }
            return try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: id as CFString,
                access: runtime.core.keyboardAncestorAccess, identity: identity)
        },
        beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
    let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"] ?? ""
    let control = { (name: String) in
        try? runtime.userStop.receive(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "control": name], nonce: nonce)
    }
    ConformanceHarness.shared.stop = { control("release"); _ = runtime.inputRelease.stop() }
    ConformanceHarness.shared.windows = { event in
        guard let fixture = runtime.core.inventory.fixture, let window = (fixture["windows"] as? [DriverObject])?.first,
              let id = window["windowId"] as? String, let root = (fixture["trees"] as? DriverObject)?[id] as? DriverObject else { return }
        let other = { (subrole: String, title: String) -> DriverObject in
            ["AXRole": "AXWindow", "AXSubrole": subrole, "AXTitle": title, "AXMinimized": false, "AXFullScreen": false,
             "pid": window["pid"] ?? 0, "frame": ["x": 0.0, "y": 0.0, "width": 80.0, "height": 60.0], "children": []]
        }
        let dialog = other("AXDialog", "Late dialog")
        switch event {
        case "dialog": ConformanceHarness.shared.axWindows = [root, dialog]
        case "focusedDialog": ConformanceHarness.shared.axWindows = [root, dialog]; ConformanceHarness.shared.axFocusedWindow = 1
        default:
            var list = [root] + (1...156).map { other("AXStandardWindow", "Window \($0)") }
            if event == "manyWindowsDialog" { list[100] = dialog }
            ConformanceHarness.shared.axWindows = list
        }
    }
    runtime.registerRuntimeInputs(pointerSink: ConformancePointer(), keyboard: keys, semantic: semantic, captureBackend: ConformanceCapture(),
        coordinateHitTest: { _ in conformanceHit(runtime.core) })
    runtime.register(method: "fixtureLoad") { request, _ in
        try request.keys(["args"])
        guard let args = request.params["args"] as? [DriverObject], args.count == 1 else { throw DriverFault("INVALID_PARAMS") }
        keyPosted = false
        keyDowns = 0
        returnPosts = []
        conformanceKeyPath = driverBoolean((args[0]["commandFixture"] as? DriverObject)?["keyPath"]) == true
        conformanceSamples = 0
        // A Stop from the last cell clears as a new prompt clears it.
        control("prompt"); runtime.inputRelease.prompt()
        // Each cell replaces the fake desktop, while the wire connection keeps
        // one helper incarnation and a single increasing read-ID sequence.
        let nextCore = conformanceCore(args[0], keyPosted: { keyPosted })
        nextCore.inputReadIncarnation = runtime.core.inputReadIncarnation
        nextCore.incarnation = runtime.core.incarnation
        nextCore.nextRead = runtime.core.nextRead
        runtime.core = nextCore
        runtime.conformanceFault = nil
        return [:]
    }
    runtime.register(method: "fixtureSamples") { _, _ in
        ["samples": conformanceSamples, "keyPosted": keyPosted, "keyDowns": keyDowns, "returnPosts": returnPosts,
         "sampledForeignRole": ConformanceHarness.shared.sampledForeignRole]
    }
    // After the cell's read and before its first action: an event at 0 fires here.
    runtime.register(method: "fixtureHarnessArm") { _, _ in ConformanceHarness.shared.fire(); return [:] }
    runtime.register(method: "fixtureHarnessMark") { _, _ in
        let harness = ConformanceHarness.shared
        if harness.event == "focusOther", harness.spec?["restoreFocusOnNextCall"] as? Bool == true {
            harness.focusChanged = false
        }
        harness.posts.append("call")
        return [:]
    }
    runtime.register(method: "fixtureHarness") { _, _ in ConformanceHarness.shared.log }
    runtime.register(method: "fixtureFault") { _, _ in
        defer { runtime.conformanceFault = nil }
        guard let fault = runtime.conformanceFault else { return [:] }
        return ["code": fault.code, "site": fault.diagnosticSite]
    }
    runtime.register(method: "fixtureRows") { request, core in
        try request.keys(["windowId"])
        guard let id = request.params["windowId"] as? String, let map = core.maps[id] else { throw DriverFault("STALE_READ") }
        return ["rows": map.elements.values.map { ["path": $0.node.path, "number": $0.number] }]
    }
}
