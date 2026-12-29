// Finder's name editor, as it opened on 2026-12-25 with another app in front: the name without its ending is selected, Return
// and text arrive, and Command-A does nothing. The real row fill, keyboard and gate run; every effect is recorded only.
func rename(_ old: String, to name: String, selects: Int = 1, counted: Bool = true, fails: Bool = false) throws -> DriverObject {
    let row: DriverObject = ["AXRole": "AXRow", "AXTitle": old, "pid": 321, "frame": ["x": 0.0, "y": 0.0, "width": 90.0, "height": 20.0] as DriverObject, "children": []]
    let window: DriverObject = ["AXRole": "AXWindow", "AXTitle": "Files", "AXMinimized": false, "AXFullScreen": false, "pid": 321,
        "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject, "children": [row]]
    var providers = DriverPersonProviders(sample: { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 1, pointerPID: 1) })
    providers.escapeHeld = { false }
    let core = DriverCore(fixture: ["apps": [["id": "test.files", "name": "Files", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "42", "pid": 321, "processStart": "start", "bounds": ["x": 0, "y": 0, "width": 100, "height": 100] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["42": window]], personProviders: providers)
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce)
    func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
        try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method, "params": params,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: id - 1)
    }
    let binding: DriverObject = ["windowId": "42", "processStart": "start"]
    _ = try core.readTree(binding, request: request(1, "getAXState", binding))
    let map = core.maps["42"]!, number = map.elements.values.first { $0.role == "AXRow" }!.number
    let fill = try request(2, "setValue", binding.merging(["readId": map.id, "rowFill": true, "args": [number, name] as [Any]]) { _, new in new })
    let ticket = runtime.userStop.enqueue(2); fill.stopCheck = { try ticket.check() }; runtime.userStop.begin(2)
    fill.inputRelease = runtime.inputRelease
    fill.startGatePersonHistory(core.person.startRequestHistory())
    fill.attachGateRuntime(DriverGateRuntime(core: core, stop: runtime.userStop, releases: runtime.inputRelease))
    defer { fill.personWatch?.finish(); DriverGate.retire(fill); runtime.userStop.end(2) }
    let base = (old as NSString).deletingPathExtension.utf16.count, count = old.utf16.count
    var selected = [0, base], writes = 0
    let editor = DriverNode(fake: ["AXRole": "AXTextField", "pid": 321, "AXSelectedTextRange": selected, "forbidReads": ["AXValue"]], path: "editor")
    if counted { editor.fake!["AXNumberOfCharacters"] = count }
    core.rowEditorApp = DriverRowAppAccess(app: DriverNode(fake: ["pid": 321], path: "app")) { _, _, _ in
        DriverRowFocusSample(nodes: [kAXFocusedUIElementAttribute: editor], windowError: nil, reportedMain: nil)
    }
    _ = DriverGateFixtureCounter.shared.drain()
    DriverGateFixtureCounter.shared.setAXEffect { node, name, value in
        guard node === editor, name == kAXSelectedTextRangeAttribute, let value else { return }
        writes += 1
        var range = CFRange(); AXValueGetValue(value as! AXValue, .cfRange, &range)
        if fails { if selects > 0 { selected = [0, count]; editor.fake!["AXSelectedTextRange"] = selected }; throw DriverFault("ACTION_UNCONFIRMED") }
        if selects > 0, writes >= selects { selected = [range.location, range.length]; editor.fake!["AXSelectedTextRange"] = selected }
    }
    let keyboard = DriverKeyboard(layout: { ["a": 0, "x": 7, "c": 8, "v": 9].mapValues { DriverKeyboardMapping(keyCode: $0, modifiers: []) } }, makeEvent: { _ in { _ in } }, pause: {},
        focus: nil, intervalGuards: { request, core in try core.keyboardIntervalGuards(request) },
        beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
    var code = "done"
    do { _ = try keyboard.fillRow(fill, core: core, semantic: DriverSemantic(beforeInput: { _, _ in })) }
    catch let fault as DriverFault { code = fault.message }
    // Key downs only: 36 Return, 53 Escape, 0 a typed character, and 1000 for Command-A.
    let keys = DriverGateFixtureCounter.shared.drainKeyboardEvents().filter { $0[0] == 10 }.map { $0[2] & 0x100000 != 0 ? 1000 + Int($0[1]) : Int($0[1]) }
    let typed = keys.filter { $0 == 0 }.count
    let whole = selected == [0, count], ending = (old as NSString).pathExtension
    return ["code": code, "writes": writes, "typed": typed, "keys": keys.filter { $0 != 0 },
        "name": typed == 0 ? old : whole || ending.isEmpty ? name : name + "." + ending]
}
// A list of files that sorts itself, as Finder does a moment after a rename. A row's element either keeps its file or its place.
// `moves` says when: before the call, once Return is out, or once the editor stands. `picked` is what the click before it hit.
func list(_ named: String, byPlace: Bool, moves: String = "", picked: String? = nil, selects: String = "adds", steals: Bool = false,
          urls: String = "all", unreadable: String = "", loses: Bool = false, leaves: Bool = false) throws -> DriverObject {
    var files = ["blue 2.txt", "a3.txt", "a4.txt", "a5.txt"], selected: Set<String> = [picked ?? named], editing: String?, looks = 0, writes = 0, listed = 0, reading = true
    func rowFacts(_ file: String) -> DriverObject {
        let y = Double(files.firstIndex(of: file)! * 20), frame: DriverObject = ["x": 0.0, "y": y, "width": 90.0, "height": 20.0]
        var name: DriverObject = ["AXRole": "AXTextField", "pid": 321, "frame": frame, "AXValue": file, "AXURL": "file:///x/" + file, "children": []]
        if urls == "none" || urls == "not this one" && file == named || urls == "none in the read" && reading { name.removeValue(forKey: "AXURL") }
        // As recorded from Finder on 2026-12-25: a row whose name is being edited has no name field at all.
        let fields = file == editing ? [] : [name]
        var row: DriverObject = ["AXRole": "AXRow", "pid": 321, "frame": frame, "AXSelected": selected.contains(file), "children": [["AXRole": "AXCell", "pid": 321, "frame": frame, "children": fields] as DriverObject]]
        if file == "a5.txt", unreadable == "always" || unreadable == "once" && listed == 1 { row.removeValue(forKey: "AXSelected") }
        return row
    }
    let outline: DriverObject = ["AXRole": "AXOutline", "pid": 321, "frame": ["x": 0.0, "y": 0.0, "width": 90.0, "height": 90.0] as DriverObject, "children": files.map(rowFacts)]
    let window: DriverObject = ["AXRole": "AXWindow", "AXTitle": "Files", "AXMinimized": false, "AXFullScreen": false, "pid": 321,
        "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject, "children": [outline]]
    var providers = DriverPersonProviders(sample: { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 1, pointerPID: 1) })
    providers.escapeHeld = { false }
    let core = DriverCore(fixture: ["apps": [["id": "test.files", "name": "Files", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "42", "pid": 321, "processStart": "start", "bounds": ["x": 0, "y": 0, "width": 100, "height": 100] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["42": window]], personProviders: providers)
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce)
    func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
        try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method, "params": params,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: id - 1)
    }
    let binding: DriverObject = ["windowId": "42", "processStart": "start"]
    _ = try core.readTree(binding, request: request(1, "getAXState", binding))
    let map = core.maps["42"]!, elements = map.elements.values.filter { $0.role == "AXRow" }.sorted { $0.number < $1.number }, read = files
    let rows = elements.map(\.node), number = elements[read.firstIndex(of: named)!].number
    func file(_ node: DriverNode) -> String { let at = rows.firstIndex { $0.same(node) }!; return byPlace ? files[at] : read[at] }
    func show() { for node in rows { node.fake = rowFacts(file(node)) } }
    func sort() { files.append(files.removeFirst()); show() } // blue 2.txt goes to the end, the others move up
    let fill = try request(2, "setValue", binding.merging(["readId": map.id, "rowFill": true, "args": [number, "new.txt"] as [Any]]) { _, new in new })
    let ticket = runtime.userStop.enqueue(2); fill.stopCheck = { try ticket.check() }; runtime.userStop.begin(2)
    fill.inputRelease = runtime.inputRelease; fill.startGatePersonHistory(core.person.startRequestHistory())
    fill.attachGateRuntime(DriverGateRuntime(core: core, stop: runtime.userStop, releases: runtime.inputRelease))
    defer { fill.personWatch?.finish(); DriverGate.retire(fill); runtime.userStop.end(2) }
    let editor = DriverNode(fake: ["AXRole": "AXTextField", "pid": 321, "forbidReads": ["AXValue"]], path: "editor")
    core.rowEditorApp = DriverRowAppAccess(app: DriverNode(fake: ["pid": 321], path: "app")) { _, _, _ in
        looks += 1
        if editing == nil { // Return opens the name of whatever is selected.
            if steals { selected = ["a5.txt"] }
            editing = selected.count == 1 ? selected.first : nil
            if moves == "after Return" { sort() }
        } else if loses { // The text is in, and something else has the keys now.
            return DriverRowFocusSample(nodes: [kAXFocusedUIElementAttribute: DriverNode(fake: ["AXRole": "AXTextField", "pid": 321], path: "search")], windowError: nil, reportedMain: nil)
        }
        guard let editing else { return DriverRowFocusSample(nodes: [:], windowError: nil, reportedMain: nil) }
        show(); editor.fake!["frame"] = rowFacts(editing)["frame"]; editor.fake!["AXNumberOfCharacters"] = editing.utf16.count
        if editor.fake!["AXSelectedTextRange"] == nil { editor.fake!["AXSelectedTextRange"] = [0, editing.utf16.count] }
        return DriverRowFocusSample(nodes: [kAXFocusedUIElementAttribute: editor], windowError: nil, reportedMain: nil)
    }
    var sorted = false
    core.rowEditorApp!.rows = { _, _ in
        listed += 1
        if moves == "after the editor", editing != nil, !sorted { sorted = true; sort() }
        show()
        if let editing, !leaves { editor.fake!["frame"] = rowFacts(editing)["frame"] } // The editor goes where its row goes.
        return rows
    }
    _ = DriverGateFixtureCounter.shared.drain()
    DriverGateFixtureCounter.shared.setAXEffect { node, name, value in
        guard name == kAXSelectedAttribute, let value else { return }
        writes += 1
        if selects == "never" { return }
        if CFBooleanGetValue((value as! CFBoolean)) { selected.insert(file(node)) } else { selected.remove(file(node)) }
        show(); if selects == "errors" { throw DriverFault("ACTION_UNCONFIRMED") }
    }
    let keyboard = DriverKeyboard(layout: { ["a": 0, "x": 7, "c": 8, "v": 9].mapValues { DriverKeyboardMapping(keyCode: $0, modifiers: []) } }, makeEvent: { _ in { _ in } }, pause: {},
        focus: nil, intervalGuards: { request, core in try core.keyboardIntervalGuards(request) },
        beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
    reading = false; show(); if moves == "before" { sort() }
    var code = "done", delivery: Any?
    do { _ = try keyboard.registeredSemantic(fill, core: core, semantic: DriverSemantic(beforeInput: { _, _ in })) }
    catch let fault as DriverFault { code = fault.message; delivery = fault.disposition["delivery"] }
    let keys = DriverGateFixtureCounter.shared.drainKeyboardEvents().filter { $0[0] == 10 }.map { Int($0[1]) }, typed = keys.filter { $0 == 0 }.count
    var out: DriverObject = ["code": code, "renamed": typed > 0 ? editing ?? "nothing" : "nothing", "typed": typed, "keys": keys.filter { $0 != 0 }]
    if let delivery { out["delivery"] = delivery }
    return out
}
var results = DriverObject()
results["ending"] = try rename("berry.txt", to: "blue.txt")
results["other letters"] = try rename("Kirsche ü.txt", to: "Ä b.txt")
results["no ending"] = try rename("README", to: "NOTES")
results["late"] = try rename("berry.txt", to: "blue.txt", selects: 3)
results["never"] = try rename("berry.txt", to: "blue.txt", selects: 0)
results["refused"] = try rename("berry.txt", to: "blue.txt", selects: 0, fails: true)
results["answered too late"] = try rename("berry.txt", to: "blue.txt", fails: true)
results["uncounted"] = try rename("berry.txt", to: "blue.txt", counted: false)
for byPlace in [true, false] {
    let how = byPlace ? "by place: " : "by file: "
    for moves in ["", "before", "after Return", "after the editor"] { results[how + "moves " + moves] = try list("a3.txt", byPlace: byPlace, moves: moves) }
    results[how + "the click hit the neighbour"] = try list("a3.txt", byPlace: byPlace, moves: "before", picked: "a4.txt")
    results[how + "no selection through Accessibility"] = try list("a3.txt", byPlace: byPlace, moves: "before", picked: "a4.txt", selects: "never")
    results[how + "the selection reports an error"] = try list("a3.txt", byPlace: byPlace, moves: "before", picked: "a4.txt", selects: "errors")
    results[how + "another name opens"] = try list("a3.txt", byPlace: byPlace, steals: true)
    results[how + "the row leaves the editor behind"] = try list("a3.txt", byPlace: byPlace, moves: "after the editor", leaves: true)
    results[how + "this row has no file"] = try list("a3.txt", byPlace: byPlace, urls: "not this one")
    results[how + "no file in the read"] = try list("a3.txt", byPlace: byPlace, urls: "none in the read")
    results[how + "a list without files"] = try list("a3.txt", byPlace: byPlace, urls: "none")
    results[how + "a row that doesn't say if it's selected"] = try list("a3.txt", byPlace: byPlace, unreadable: "always")
    results[how + "a row that says it late"] = try list("a3.txt", byPlace: byPlace, unreadable: "once")
    results[how + "the keys go elsewhere after the text"] = try list("a3.txt", byPlace: byPlace, loses: true)
}
print(String(decoding: try JSONSerialization.data(withJSONObject: results), as: UTF8.self))
