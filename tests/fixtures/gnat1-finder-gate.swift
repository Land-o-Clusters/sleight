// Inert Finder census and row from gint44 trace-71042. No AX or input providers.
func finderGate(_ mode: String) throws -> DriverObject {
    let pid = 735, start = "1795814162.30710", id = "548244", title = "Files-34dc87b6-962cbcc7ba14aaf3"
    let app = ["foreign-app", "row-finder-other-app"].contains(mode) ? "fixture.other" : "com.apple.finder"
    let frame: [String: Double] = ["x": 259, "y": 221, "width": 915, "height": 436]
    let window: DriverObject = ["windowId": id, "pid": pid, "processStart": start, "bundleId": app, "app": "Finder",
        "title": title, "bounds": frame, "layer": 0, "onScreen": true, "hidden": false]
    let row: DriverObject = ["AXRole": "AXRow", "AXTitle": "Draft", "key": "row", "pid": pid, "frame": frame, "actions": ["AXPress"]]
    let root: DriverObject = ["AXRole": "AXWindow", "key": "window", "pid": pid, "frame": frame,
                              "AXMinimized": false, "AXFullScreen": false, "children": [row]]
    let core = DriverCore(fixture: ["apps": [["pid": pid, "processStart": start]], "windows": [window],
                                    "trees": [id: root], "session": ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true]])
    let nonce = String(repeating: "a", count: 64)
    let params: DriverObject = ["windowId": id, "processStart": start]
    func request(_ method: String, _ params: DriverObject) throws -> DriverRequest {
        try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
            "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
    }
    _ = try core.readTree(params, request: request("getAXState", params))
    guard let map = core.maps[id], let number = map.elements.values.first(where: { $0.role == "AXRow" })?.number else { exit(3) }
    let field = DriverNode(fake: ["pid": pid, "AXRole": "AXTextField", "AXSubrole": mode == "secure" ? "AXSecureTextField" : "AXStandardTextField",
                                  "AXNumberOfCharacters": 5, "AXSelectedTextRange": [0, 5], "forbidReads": ["AXValue"]], path: "field")
    core.rowEditorApp = DriverRowAppAccess(app: DriverNode(fake: ["pid": pid], path: "app")) { _, _, _ in
        DriverRowFocusSample(nodes: [kAXFocusedUIElementAttribute: field], windowError: nil, reportedMain: nil)
    }
    let input = try request("setValue", params.merging(["args": [number, "a"], "readId": map.id]) { _, new in new })
    var sent = 0
    do {
        try core.fillRow(input, text: "a", number: number) { _ in
            sent += 1
            if mode == "stop" { input.stopCheck = { throw DriverFault("USER_STOPPED") } }
        }
        return ["sent": sent]
    } catch let fault as DriverFault { return ["sent": sent, "code": fault.code] }
}
print(String(decoding: try JSONSerialization.data(withJSONObject: ["normal", "secure", "stop"].map(finderGate)), as: UTF8.self))
