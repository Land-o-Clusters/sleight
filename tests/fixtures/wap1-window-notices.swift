// int7pair trace-34854 gives the opener and the late ID. The editor role is from
// GTF15m. Vary the unrecorded editor frames to exercise both binding ranks.
func windowNotices(_ mode: String) throws -> DriverObject {
    let pid = 735, start = "1795814162.30710", id = "891653", editorID = "891666", docID = "891667"
    let fill = mode.hasPrefix("fill")
    let title = mode == "navigation" ? "Shop" : "Files-91337619-589dc8c9fda37bff"
    let bundle = mode == "navigation" ? "com.apple.Safari" : fill ? "com.apple.finder" : "com.apple.TextEdit"
    func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> [String: Double] {
        ["x": x, "y": y, "width": w, "height": h]
    }
    let frame = rect(259, 221, 915, 436), fieldFrame = rect(484, 330, 160, 20)
    func window(_ number: String, _ name: String, _ bounds: [String: Double]) -> DriverObject {
        ["windowId": number, "pid": pid, "processStart": start, "bundleId": bundle,
         "title": name, "bounds": bounds, "layer": 0, "onScreen": true, "hidden": false]
    }
    let opener = window(id, title, frame)
    let row: DriverObject = ["AXRole": "AXRow", "key": "row", "pid": pid, "frame": rect(450, 328, 680, 24)]
    let root: DriverObject = ["AXRole": "AXWindow", "AXTitle": title, "pid": pid, "frame": frame,
                              "AXMain": true, "AXMinimized": false, "AXFullScreen": false, "children": [row]]
    let field: DriverObject = ["pid": pid, "AXRole": "AXTextField", "frame": fieldFrame, "AXNumberOfCharacters": 9, "AXSelectedTextRange": [0, 9], "forbidReads": ["AXValue"]]
    var fixture: DriverObject = ["apps": [["pid": pid, "processStart": start]], "windows": [opener],
                                 "trees": [id: root], "axWindows": [root]]
    let core = DriverCore(fixture: fixture)
    let nonce = String(repeating: "a", count: 64)
    let binding: DriverObject = ["windowId": id, "processStart": start]
    func request(_ method: String, _ params: DriverObject) throws -> DriverRequest {
        try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
            "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
    }
    _ = try core.readTree(binding, request: request("getAXState", binding))
    guard let map = core.maps[id], let number = map.elements.values.first(where: { $0.role == "AXRow" })?.number else { exit(3) }
    let name = "renamed.txt"
    var params = binding
    params["readId"] = map.id
    if fill { params["args"] = [number, name] as [Any]; params["rowFill"] = true }
    else { params["args"] = ["super+n"] }
    let input = try request(fill ? "setValue" : "pressKey", params)
    core.beginBrowserWindowObservation(input)
    var sent = [String]()
    if fill {
        core.rowEditorApp = DriverRowAppAccess(app: DriverNode(fake: ["pid": pid], path: "app")) { _, _, _ in
            DriverRowFocusSample(nodes: [kAXFocusedUIElementAttribute: DriverNode(fake: field, path: "editor")],
                                 windowError: AXError.noValue.rawValue, reportedMain: nil)
        }
        try core.fillRow(input, text: name, number: number) { key in
            switch key {
            case .select: sent.append("select")
            case .open: sent.append("open")
            case .selectAll: sent.append("selectAll")
            case .cancel: sent.append("cancel")
            case .text(let character): sent.append(character)
            }
            input.recordBrowserPost()
        }
    } else { input.recordBrowserPost() }
    core.recordBrowserWindowPosts(input)
    guard core.windowBaseline?.windows == [id: true], core.windowBaseline?.posted ?? 0 > 0 else { exit(4) }
    var windows = [opener], nodes = [root], trees = [id: root]
    if fill {
        windows.append(window(editorID, "", mode == "fill-exact" ? fieldFrame : rect(482, 328, 164, 24)))
        nodes.append(field)
        trees[editorID] = field
    }
    if mode == "navigation" {
        windows[0]["title"] = "Shipping rates"
    } else if !fill || mode == "fill-both" {
        let docTitle = mode == "untitled" ? "" : "Document"
        let docFrame = rect(152, 73, 656, 422)
        let doc: DriverObject = ["AXRole": "AXWindow", "AXTitle": docTitle, "pid": pid, "frame": docFrame]
        windows.append(window(docID, docTitle, mode == "zoom" ? rect(154, 74, 652, 420) : docFrame))
        nodes.append(doc)
        trees[docID] = doc
    }
    fixture["windows"] = windows
    fixture["axWindows"] = nodes
    fixture["trees"] = trees
    if mode != "fill-late" { core.inventory.fixture = fixture }
    var action: DriverObject = ["window": opener]
    core.observeNewWindows(input, result: &action, sinceLastAction: false)
    core.inventory.fixture = fixture
    let read = try request("getAXState", binding)
    var result = try core.readTree(binding, request: read)
    core.observeNewWindows(read, result: &result, sinceLastAction: true)
    guard core.windowBaseline == nil else { exit(5) }
    // Prove the candidate still binds. A missing fixture tree or a new refusal must not turn the test green.
    let probe: DriverObject = ["windowId": fill ? editorID : mode == "navigation" ? id : docID, "processStart": start]
    let bound = try core.boundWindow(probe, request: request("getAXState", probe))
    return ["sent": sent, "action": action["newWindows"] ?? [], "read": result["newWindows"] ?? [],
            "match": bound.window["identityCorroboration"]!]
}
let modes = ["fill-late", "fill-exact", "fill-both", "key", "untitled", "zoom", "navigation"]
let replies = try Dictionary(uniqueKeysWithValues: modes.map { ($0, try windowNotices($0)) })
print(String(decoding: try JSONSerialization.data(withJSONObject: replies), as: UTF8.self))
