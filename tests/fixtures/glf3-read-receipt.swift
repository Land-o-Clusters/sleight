// GLF3: AX call receipts, byte-equal output and the read-fed settle digest.
// In-memory inventory and fake AX only; driverMain never runs.
let glf3Nonce = String(repeating: "a", count: 64)
var glf3Sequence = 0, glf3Failed = false
let glf3Binding: DriverObject = ["windowId": "7", "processStart": "1.2"]
let glf3Frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]

func glf3Request(_ method: String, _ params: DriverObject) throws -> DriverRequest {
    glf3Sequence += 1
    return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": glf3Nonce, "id": glf3Sequence,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 25000], nonce: glf3Nonce, previous: 0)
}
func glf3Emit(_ row: DriverObject) {
    print(String(data: try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]), encoding: .utf8)!)
}
func glf3Check(_ name: String, _ pass: Bool, _ extra: DriverObject = [:]) {
    if !pass { glf3Failed = true }
    var row = extra; row["name"] = name; row["pass"] = pass; glf3Emit(row)
}
func glf3Sha(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}
func glf3Fixture(_ tree: DriverObject, menu: DriverObject? = nil) -> DriverObject {
    var fixture: DriverObject = ["apps": [["id": "test.glf3", "name": "Fixture", "pid": 42, "processStart": "1.2"]],
        "windows": [["windowId": "7", "pid": 42, "processStart": "1.2", "app": "Fixture", "title": "",
                     "bounds": glf3Frame, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["7": tree]]
    if let menu = menu { fixture["menu"] = menu }
    return fixture
}
func glf3Node(_ role: String, _ extra: DriverObject = [:]) -> DriverObject {
    var node: DriverObject = ["AXRole": role, "frame": glf3Frame, "pid": 42]
    node.merge(extra) { _, value in value }; return node
}
// Same digest, busy count, completeness and person rows, node by node.
func glf3SameSettle(_ a: DriverSettleTree?, _ b: DriverSettleTree?) -> Bool {
    guard let a = a, let b = b else { return a == nil && b == nil }
    return a.digest == b.digest && a.busyElements == b.busyElements && a.complete == b.complete &&
        a.limited == b.limited && a.faulted == b.faulted && a.personNodes.count == b.personNodes.count &&
        zip(a.personNodes, b.personNodes).allSatisfy {
            $0.node.same($1.node) && $0.depth == $1.depth && $0.identity == $1.identity && $0.digest == $1.digest && $0.focused == $1.focused
        }
}
// Reads the window, then compares the retained before-action digest with a
// separate walk of the same tree, which is what the helper did before GLF3.
func glf3Read(_ core: DriverCore, _ options: DriverObject = [:]) throws -> (DriverObject, DriverSettleTree?, DriverSettleTree?) {
    var params = glf3Binding; params.merge(options) { _, value in value }
    let result = try core.readTree(params, request: try glf3Request("getAXState", params))
    let retained = core.maps["7"]?.settleTree
    let separate = try? DriverSettleTree.read(core.maps["7"]!.root, request: try glf3Request("settle", [:]), includeScroll: false)
    return (result, retained, separate?.faulted == false ? separate : nil)
}

let glf3Arguments = Array(CommandLine.arguments.dropFirst())
let glf3Records = try! JSONSerialization.jsonObject(with: try! Data(contentsOf: URL(fileURLWithPath: glf3Arguments[0]))) as! [DriverObject]
let glf3Names = glf3Arguments.dropFirst().map { $0 }

for (record, name) in zip(glf3Records, glf3Names) {
    do {
        let plain = DriverCore(fixture: record)
        let (result, retained, separate) = try glf3Read(plain)
        let text = result["text"] as? String ?? ""
        glf3Emit(["name": "counts", "pass": true, "fixture": name, "mode": "plain", "textSha": glf3Sha(text),
                  "textBytes": text.utf8.count, "truncated": result["truncated"] as? Bool ?? true,
                  "receipt": result["receipt"] ?? NSNull()])
        glf3Check("settle digest equals the separate walk: \(name)",
                  separate?.complete != true || glf3SameSettle(retained, separate),
                  ["complete": separate?.complete ?? false])
        // A seeded read builds the reuse proof around the walk, as explicit reads do by default.
        let seeded = DriverCore(fixture: record)
        seeded.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
        let (first, _, _) = try glf3Read(seeded, ["reuseIfUnchanged": 0])
        glf3Emit(["name": "counts", "pass": true, "fixture": name, "mode": "seeded", "textSha": glf3Sha(first["text"] as? String ?? ""),
                  "receipt": first["receipt"] ?? NSNull()])
        glf3Check("seeded read prints the same bytes: \(name)", first["text"] as? String == text)
        let (again, _, _) = try glf3Read(seeded, ["reuseIfUnchanged": first["readId"]!])
        glf3Emit(["name": "counts", "pass": true, "fixture": name, "mode": "reused", "reused": again["reused"] as? Bool ?? false,
                  "receipt": again["receipt"] ?? NSNull()])
        glf3Check("reused read prints the same bytes: \(name)", again["text"] as? String == text)
    } catch let fault as DriverFault { glf3Check("recorded read \(name)", false, ["code": fault.code]) }
    catch { glf3Check("recorded read \(name)", false) }
}

// speedmap2: open()'s probe after Return is cut off by its depth. It prints what any probe prints, without the second walk
// that a probe before an input still makes for its baseline.
do {
    let leaf = glf3Node("AXGroup", ["children": [glf3Node("AXGroup", ["children": [glf3Node("AXButton", ["AXTitle": "Deep"])]])]])
    let core = DriverCore(fixture: glf3Fixture(glf3Node("AXWindow", ["AXTitle": "Page", "AXMinimized": false, "AXFullScreen": false, "children": [leaf]])))
    let (before, kept, _) = try glf3Read(core, ["depth": 1]), (after, dropped, _) = try glf3Read(core, ["depth": 1, "arrivalProbe": true])
    func digests(_ row: DriverObject) -> Int { ((row["receipt"] as? DriverObject)?["digestCalls"] as? Int) ?? -1 }
    glf3Check("an arrival probe walks once", before["truncated"] as? Bool == true && after["text"] as? String == before["text"] as? String &&
        digests(before) > 0 && kept != nil && digests(after) == 0 && dropped == nil, ["before": digests(before), "after": digests(after)])
    var refused = 0
    for bad in [["arrivalProbe": true], ["arrivalProbe": false, "depth": 1], ["arrivalProbe": "yes", "depth": 1]] as [DriverObject] {
        do { _ = try glf3Read(core, bad) } catch let fault as DriverFault { if fault.code == "INVALID_PARAMS" { refused += 1 } }
    }
    glf3Check("an arrival probe names a depth", refused == 3, ["refused": refused])
} catch { glf3Check("an arrival probe walks once", false) }

// Secure rows: no label or value is requested, the row stays redacted, and
// the digest still matches the separate walk, which never opens the field.
do {
    let secrets = ["AXTitle", "AXDescription", "AXValue", "AXIdentifier", "AXHelp", "AXURL", "AXDocument", "AXSelectedText", "AXPlaceholderValue"]
    let tree = glf3Node("AXWindow", ["AXTitle": "Login", "AXMinimized": false, "AXFullScreen": false, "children": [
        glf3Node("AXButton", ["AXTitle": "Sign in", "actions": ["AXPress", "AXShowMenu"]]),
        glf3Node("AXTextField", ["AXSubrole": "AXSecureTextField", "AXValue": "SECRET", "AXTitle": "SECRET", "forbidReads": secrets,
            "children": [glf3Node("AXStaticText", ["AXValue": "SECRET-DESCENDANT", "forbidReads": secrets])]]),
        glf3Node("AXSecureTextField", ["AXValue": "SECRET2", "forbidReads": secrets]),
        glf3Node("AXTextField", ["AXValue": "visible", "settable": true]),
    ]])
    let core = DriverCore(fixture: glf3Fixture(tree))
    let (result, retained, separate) = try glf3Read(core)
    let text = result["text"] as? String ?? ""
    glf3Check("secure rows are never asked for a label or value", result["truncated"] as? Bool == false &&
        !text.contains("SECRET") && text.components(separatedBy: "<redacted>").count == 4 && text.contains("visible"),
        ["text": text])
    glf3Check("settle digest equals the separate walk: secure", glf3SameSettle(retained, separate))
    glf3Emit(["name": "counts", "pass": true, "fixture": "secure", "mode": "plain", "receipt": result["receipt"] ?? NSNull()])
} catch { glf3Check("secure rows are never asked for a label or value", false) }

// Hidden subtrees, busy rows, scroll bars and values. Every input the digest
// feeds differs somewhere in this tree.
do {
    let tree = glf3Node("AXWindow", ["AXTitle": "Structure", "AXMinimized": false, "AXFullScreen": false, "children": [
        glf3Node("AXButton", ["AXTitle": "A", "AXFocused": true]),
        glf3Node("AXProgressIndicator", ["AXValue": 0.5]),
        glf3Node("AXGroup", ["AXHidden": true, "children": [
            glf3Node("AXButton", ["AXTitle": "Hidden B", "AXElementBusy": true]),
            glf3Node("AXProgressIndicator"),
        ]]),
        glf3Node("AXScrollArea", ["children": [
            glf3Node("AXTextArea", ["AXValue": "body", "settable": true]),
            glf3Node("AXScrollBar", ["AXValue": 0.25, "children": [glf3Node("AXValueIndicator", ["AXValue": 0.25])]]),
        ]]),
        glf3Node("AXStaticText", ["AXValue": "status"]),
        glf3Node("AXCheckBox", ["AXTitle": "Option", "AXValue": 1, "AXEnabled": false, "AXSelected": false, "selectable": true]),
        glf3Node("AXGroup", ["children": [glf3Node("AXButton", ["AXTitle": "Nested", "AXElementBusy": true])]]),
    ]])
    let core = DriverCore(fixture: glf3Fixture(tree))
    let (result, retained, separate) = try glf3Read(core)
    glf3Check("settle digest equals the separate walk: structure", separate?.complete == true && glf3SameSettle(retained, separate),
        ["busy": retained?.busyElements ?? -1, "settleFromRead": (result["receipt"] as? DriverObject)?["settleFromRead"] ?? NSNull()])
    glf3Emit(["name": "counts", "pass": true, "fixture": "structure", "mode": "plain", "receipt": result["receipt"] ?? NSNull()])
} catch { glf3Check("settle digest equals the separate walk: structure", false) }

// These rows also feed the worker's waits. Keep the child number and
// distinguish a real state from a label that looks like one.
do {
    let tree = glf3Node("AXWindow", ["AXTitle": "Wizard", "AXMinimized": false, "AXFullScreen": false, "children": [
        glf3Node("AXGroup", ["AXHidden": true, "children": [glf3Node("AXStaticText", ["AXValue": "Export complete"])]]),
        glf3Node("AXWebArea", ["AXElementBusy": true, "AXTitle": "Loading"]),
        glf3Node("AXHTMLContent", ["AXElementBusy": true, "AXTitle": "Frame"]),
        glf3Node("AXWebArea", ["AXElementBusy": false, "AXTitle": "(busy) Example"]),
    ]])
    let (result, _, _) = try glf3Read(DriverCore(fixture: glf3Fixture(tree)))
    let text = result["text"] as? String ?? ""
    glf3Check("hidden ancestry reaches the wait", text.contains("\t1 container (hidden)\n\t\t2 text Export complete"), ["text": text])
    glf3Check("web busy reaches the wait", text.contains("web area (busy) Loading") &&
        text.contains("HTML content (busy) Frame") && text.contains("web area () (busy) Example"), ["text": text])
} catch { glf3Check("wait states", false) }

// A window menu whose submenu the printer collapses. The separate walk visits
// the submenu; the printed walk does not, so the digest falls back to it.
do {
    let tree = glf3Node("AXWindow", ["AXTitle": "Popup", "AXMinimized": false, "AXFullScreen": false, "children": [
        glf3Node("AXButton", ["AXTitle": "Mode"]),
        glf3Node("AXMenu", ["children": [
            glf3Node("AXMenuItem", ["AXTitle": "Basic"]),
            glf3Node("AXMenuItem", ["AXTitle": "More", "children": [glf3Node("AXMenu", ["AXExpanded": false, "children": [
                glf3Node("AXMenuItem", ["AXTitle": "Recent-a.txt"]), glf3Node("AXMenuItem", ["AXTitle": "Recent-b.txt"])]])]]),
        ]]),
    ]])
    let core = DriverCore(fixture: glf3Fixture(tree))
    let (result, retained, separate) = try glf3Read(core)
    let text = result["text"] as? String ?? ""
    glf3Check("pruned window submenu keeps the separate digest", !text.contains("Recent-") && glf3SameSettle(retained, separate),
        ["settleFromRead": (result["receipt"] as? DriverObject)?["settleFromRead"] ?? NSNull()])
} catch { glf3Check("pruned window submenu keeps the separate digest", false) }

// An action that appears after the initial reuse digest (the test build adds
// it to `glf3LateAction` rows during the window part) must print: the render
// may not reuse answers recorded before it began. The proof then refuses.
do {
    let tree = glf3Node("AXWindow", ["AXTitle": "Late", "AXMinimized": false, "AXFullScreen": false, "children": [
        glf3Node("AXButton", ["AXTitle": "Tool", "glf3LateAction": true]),
        glf3Node("AXButton", ["AXTitle": "Steady", "actions": ["AXPress", "AXRaise"]]),
    ]])
    let core = DriverCore(fixture: glf3Fixture(tree))
    core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
    let (result, _, _) = try glf3Read(core, ["reuseIfUnchanged": 0])
    let text = result["text"] as? String ?? ""
    glf3Check("printed actions are never older than the render walk",
        text.contains("button Tool, Secondary Actions: Show Menu") && text.contains("button Steady, Secondary Actions: Raise") &&
        core.maps["7"]?.reuse == nil, ["text": text])
} catch { glf3Check("printed actions are never older than the render walk", false) }

// A node without geometry faults both digests, and no baseline is retained.
do {
    let tree = glf3Node("AXWindow", ["AXTitle": "Frameless", "AXMinimized": false, "AXFullScreen": false, "children": [
        ["AXRole": "AXGroup", "pid": 42, "children": [glf3Node("AXButton", ["AXTitle": "child"])]]]])
    let core = DriverCore(fixture: glf3Fixture(tree))
    let (_, retained, _) = try glf3Read(core)
    glf3Check("frameless node discards the baseline", retained == nil)
} catch { glf3Check("frameless node discards the baseline", false) }
