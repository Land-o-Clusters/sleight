// The real menu press and gate, a fake clock and a fake app that does what TextEdit did on 2026-12-25: opening a menu while the
// app believes it is active decides which items work, a command runs 25 ms after its press if the app still believes it, and
// the end of that belief closes an open menu.
let input = try DriverJSON.decode(Data(readLine()!.utf8))
func row(_ role: String, _ title: String, _ extra: DriverObject = [:], _ children: [DriverObject] = []) -> DriverObject {
    var out: DriverObject = ["AXRole": role, "AXTitle": title, "AXEnabled": true, "actions": ["AXPress"], "children": children]
    out.merge(extra) { _, new in new }; return out
}
let stale: DriverObject = ["AXEnabled": false], menuRow: DriverObject = ["AXRole": "AXMenu", "AXEnabled": true, "AXExpanded": false, "actions": ["AXCancel"]]
func menu(_ rows: [DriverObject]) -> DriverObject { var out = menuRow; out["children"] = rows; return out }
let bar: DriverObject = ["AXRole": "AXMenuBar", "children": [
    row("AXMenuBarItem", "Edit", [:], [menu([row("AXMenuItem", "Select All", stale), row("AXMenuItem", "Left on"), row("AXMenuItem", "Never", stale),
        row("AXMenuItem", "Copy", ["AXMenuItemCmdChar": "C", "AXMenuItemCmdModifiers": 0]),
        row("AXMenuItem", "Transformations", [:], [menu([row("AXMenuItem", "Make Upper Case", stale)])])])]),
    row("AXMenuBarItem", "Window", [:], [menu([row("AXMenuItem", "Target.txt"), row("AXMenuItem", "Zoom", stale), row("AXMenuItem", "Twin.txt"), row("AXMenuItem", "Twin.txt")])]),
    row("AXMenuBarItem", "Long", [:], [menu((0..<299).map { row("AXMenuItem", "Row \($0)") } + [row("AXMenuItem", "Never", stale)])])]]

func run(_ labels: [String], _ options: DriverObject = [:]) throws -> DriverObject {
    let flag = { (name: String) in options[name] as? Bool == true }
    let frame: DriverObject = ["x": 0, "y": 0, "width": 100, "height": 100]
    var providers = DriverPersonProviders(sample: { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 1, pointerPID: 1) })
    providers.escapeHeld = { false }
    let core = DriverCore(fixture: ["apps": [["id": "test.editor", "name": "Editor", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "7", "pid": 321, "processStart": "start", "bounds": frame, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["7": ["AXRole": "AXWindow", "AXTitle": "Source.txt", "AXMinimized": false, "AXFullScreen": false, "pid": 321, "frame": frame, "children": []] as DriverObject],
        "menu": bar], personProviders: providers)
    core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce)
    var time = 0.0, on = flag("front"), since = 0.0, open = [String](), works = Set<String>(), rebuilt = Set<String>(), ran = [String](), due: (at: Double, title: String)?
    var shownAt: Double?, shown = 0.0, stopped = false, tick = 0, fronts = 0, held = driverInteger(options["held"]) ?? 0, current: DriverRequest?
    var id = 0
    func request(_ method: String, _ args: [Any] = []) throws -> DriverRequest {
        id += 1
        var params: DriverObject = ["windowId": "7", "processStart": "start"]
        if !args.isEmpty { params["args"] = args }
        return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method, "params": params,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000] as DriverObject, nonce: nonce, previous: id - 1)
    }
    // The app takes 15 ms to act on the activation event.
    var active: Bool { on && time >= since }
    func close() { if let from = shownAt { shown += time - from }; shownAt = nil; open = [] }
    func title(_ node: DriverNode) -> String { node.fake?["AXTitle"] as? String ?? "" }
    func dead(_ node: DriverNode) -> Bool { flag("rebuilds") && node.path.hasPrefix("7/menu/1/0/") && !node.path.hasSuffix("n") && rebuilt.contains("7/menu/1") }
    let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { held -= 1; return held >= 0 ? CGEventFlags.maskCommand.rawValue : 0 },
        snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in active },
        makeEvent: { go in { _ in on = go; if go { time += 0.001; since = time + 0.015 } else { close() } } }, now: { time }, pause: {
            time += $0; tick += 1
            if tick == driverInteger(options["stopAt"]) { stopped = true }
            if tick == driverInteger(options["personAt"]), let current {
                // The person clicks in the app: Glide lets go and waits for quiet.
                current.gatePersonHistory!.observe(.pointer, at: ProcessInfo.processInfo.systemUptime)
                current.personWatch!.touch(); current.inputRelease!.yieldForPerson()
            }
            if let next = due, time >= next.at { due = nil; if active { ran.append(next.title) } }
        }, restore: { _, _, _ in false }, frontmost: {
            fronts += 1 // The person brings the app to the front between two looks.
            return DriverFocusSnapshot(pid: flag("front") || fronts >= driverInteger(options["frontAt"]) ?? 1000 ? 321 : 1, processStart: "owner", window: nil)
        },
        personInputSince: { _ in false }), trace: { _ in })
    func parent(_ node: DriverNode) -> DriverNode? {
        let path = node.path.split(separator: "/").dropLast(), indexes = path.dropFirst(2).compactMap { Int($0) }
        guard path.count >= 2 else { return nil }
        let fake = indexes.reduce(bar) { ($0["children"] as! [DriverObject])[$1] }
        return DriverNode(fake: fake, path: path.joined(separator: "/"))
    }
    let access = DriverSemanticAccess(attributes: { node, names, request in
        if dead(node) { throw DriverFault("AX_UNAVAILABLE") }
        var attrs = try node.attributes(names, request: request)
        if flag("drifts"), node.path == "7/menu/1/0/0", names.contains(kAXTitleAttribute) { attrs[kAXTitleAttribute] = "Twin.txt" }
        if names.contains(kAXSelectedAttribute) { attrs[kAXSelectedAttribute] = open.contains(node.path) }
        if names.contains(kAXEnabledAttribute), works.contains(title(node)) { attrs[kAXEnabledAttribute] = true }
        return attrs
    }, isSettable: { _, _, _ in false }, set: { _, _, _, _ in }, actionNames: { _, _ in ["AXPress"] }, secondaryActions: { _, _ in [] },
       perform: { _, _, _ in }, parent: { node, _ in parent(node) }, children: { node, request in
        let (rows, cut) = try node.children(request, limit: 256)
        guard !cut else { throw DriverFault("ACTION_UNSUPPORTED") } // As the system's reader does.
        guard flag("rebuilds"), rebuilt.contains("7/menu/1"), node.path == "7/menu/1/0" else { return rows }
        let fresh = rows.enumerated().map { index, old -> DriverNode in
            var fake = old.fake!
            if flag("drifts"), index == 0 { fake["AXTitle"] = "Twin.txt (1)" }
            if flag("renames"), index == 2 { fake["AXTitle"] = "Renamed.txt" }
            if flag("turnsIntoSubmenu"), index == 1 { fake["children"] = [menu([row("AXMenuItem", "Below")])] }
            return DriverNode(fake: fake, path: old.path + "n")
        }
        return flag("twins") ? fresh + [DriverNode(fake: rows[0].fake!, path: "7/menu/1/0/9n")] : fresh
    }, focused: { _, _ in nil })
    DriverGateFixtureCounter.shared.setAXEffect { node, action, _ in
        if action == kAXCancelAction { close(); return }
        guard action == kAXPressAction else { return }
        let below = try node.children(request("getAXState"), limit: 256).0.first
        if below == nil {
            if active, works.contains(title(node)) || flag("front"), !dead(node) { due = (time + 0.025, title(node)) }
            return
        }
        open.append(node.path); if shownAt == nil { shownAt = time }; rebuilt.insert(node.path)
        for item in try below!.children(request("getAXState"), limit: 3000).0 where active && title(item) != "Never" { works.insert(title(item)) }
        if flag("lateAnswer") { throw DriverFault("ACTION_UNCONFIRMED") }
    }
    let semantic = DriverSemantic(access: access, beforeInput: { request, core in if !request.personInputChecked { try core.checkPersonBeforeInput(request) } }, menuFocus: focus)
    if let titles = options["menuRequests"] { _ = try core.readTree(["windowId": "7", "processStart": "start", "menuRequests": titles], request: request("getAXState")) }
    else { _ = try core.readTree(["windowId": "7", "processStart": "start"], request: request("getAXState")) }
    _ = DriverGateFixtureCounter.shared.drain()
    var code = "done", step = "", semantics = "", began = 0.0, listed = [String](), delivery = ""
    for label in labels {
        // "Twin.txt#0" is the first row of that name, by its number.
        let parts = label.split(separator: "#"), numbers = core.maps["7"]!.elements.values.filter { $0.label == String(parts[0]) }.map(\.number).sorted()
        let click = try request("click", [parts.count == 2 ? numbers[Int(parts[1])!] : ["label": label] as Any]), stop = runtime.userStop, ticket = stop.enqueue(id)
        stop.begin(id)
        click.stopCheck = { if stopped { throw DriverFault("USER_STOPPED") }; try ticket.check() }
        click.inputRelease = runtime.inputRelease
        click.startGatePersonHistory(core.person.startRequestHistory())
        click.attachGateRuntime(DriverGateRuntime(core: core, stop: stop, releases: runtime.inputRelease))
        began = time; current = click
        do {
            let result = try semantic.tryMenuPress(click, core: core)
            semantics = result?["semantics"] as? String ?? "none"; delivery = result?["delivery"] as? String ?? ""
        } catch let fault as DriverFault { code = fault.code; step = fault.message; delivery = fault.disposition["delivery"] as? String ?? "" }
        click.personWatch?.finish(); DriverGate.retire(click); stop.end(click.id)
        if code != "done" { break }
        _ = try core.readTree(["windowId": "7", "processStart": "start"], request: request("getAXState"))
        listed = core.maps["7"]!.elements.values.filter { $0.role == "AXMenuItem" }.sorted { $0.number < $1.number }.map(\.label)
    }
    let ms = ((time - began) * 1000).rounded(), left = open
    focus.providers.pause(1)
    return ["code": code, "step": step, "semantics": semantics, "delivery": delivery, "ran": ran, "ms": ms, "shownMs": (shown * 1000).rounded(), "leftOpen": left, "active": active, "listed": listed,
        "events": DriverGateFixtureCounter.shared.drain()]
}
var results = DriverObject()
for (name, value) in input {
    let spec = value as! DriverObject
    results[name] = try run(spec["labels"] as! [String], spec["options"] as? DriverObject ?? [:])
}
print(String(decoding: try JSONSerialization.data(withJSONObject: results), as: UTF8.self))
