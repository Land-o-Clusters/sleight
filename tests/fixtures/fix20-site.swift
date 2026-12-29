// The pages a window shows, over trees as Safari, Chrome and Firefox printed them on 2026-12-25 (rows before the page, page row,
// and what stands in it). Both ways are asked: the read's own rows, and the look that stops at the page.
let cases = try DriverJSON.decode(Data(readLine()!.utf8))
func node(_ raw: DriverObject, _ path: String) -> DriverObject {
    var made: DriverObject = ["AXRole": raw["role"] as! String, "key": path, "pid": 321, "frame": raw["frame"] ?? ["x": 0.0, "y": 80.0, "width": 800.0, "height": 500.0] as DriverObject]
    for key in ["AXTitle", "AXHidden", "AXDocument", "AXIdentifier"] { if let value = raw[key] { made[key] = value } }
    if let url = raw["AXURL"] as? String { made["AXURL"] = URL(string: url)! } // live, AXURL is a URL
    if raw["broken"] as? Bool == true { made["AXRole"] = ["axError": -25204] as DriverObject } // cannot complete
    made["children"] = (raw["children"] as? [DriverObject] ?? []).enumerated().map { node($0.element, path + "/" + String($0.offset)) }
    return made
}
var out = DriverObject()
for (name, raw) in cases {
    var root = node(raw as! DriverObject, "root")
    root["frame"] = ["x": 0.0, "y": 0.0, "width": 800.0, "height": 600.0] as DriverObject; root["AXMinimized"] = false; root["AXFullScreen"] = false
    let core = DriverCore(fixture: ["apps": [["id": "test.browser", "name": "Browser", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "42", "pid": 321, "processStart": "start", "bounds": ["x": 0, "y": 0, "width": 800, "height": 600] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]], "trees": ["42": root]])
    let nonce = String(repeating: "a", count: 64), binding: DriverObject = ["windowId": "42", "processStart": "start"]
    func request(_ id: Int, _ method: String, sites: Bool = true) throws -> DriverRequest {
        try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method, "params": sites ? binding.merging(["sites": true]) { $1 } : binding,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: id - 1)
    }
    let free = try core.readTree(binding, request: request(1, "getAXState", sites: false)) // a person without a limit
    let read = try core.readTree(binding, request: request(2, "getAXState")), look = try request(3, "verifyWindowIdentity")
    out[name] = ["free": free["pages"] == nil && free["frames"] == nil, "sameText": free["text"] as? String == read["text"] as? String, "read": read["pages"] ?? "none", "frames": read["frames"] ?? [String](), "look": core.pages(try core.boundWindow(binding, request: look), request: look) as Any? ?? "none", "text": read["text"]!]
}
print(String(decoding: try JSONSerialization.data(withJSONObject: out), as: UTF8.self))
