var probes = 0, walkCount = 0
let nonce = String(repeating: "a", count: 64)
let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
let window: DriverObject = ["windowId": "42", "pid": 321, "processStart": "start", "bounds": frame,
                            "onScreen": true, "layer": 0, "hidden": false]
let children = NSMutableArray()
func item(_ role: String, _ title: String) -> DriverObject {
    ["key": title, "AXRole": role, "AXTitle": title, "pid": 321, "frame": frame]
}
let root = item("AXWindow", "Sample").merging(["children": children]) { _, new in new }
func freshCore() -> DriverCore { DriverCore(fixture: ["apps": [["pid": 321, "processStart": "start"]], "windows": [window],
    "trees": ["42": root]], personProviders: DriverPersonProviders(sample: {
        DriverPersonSample(at: 10, quietAge: 10, frontmostPID: 999, pointerPID: nil)
    })) }
var core = freshCore()
var seq = 0
func read(_ visible: [Int]?, delay: Int, role: String = "AXTable", container: String = "AXScrollArea",
          tail: String? = nil, password: Int? = nil, screenDelay: Int? = nil, restored: Bool = false,
          bullet: Bool = false, stale: Bool = false, menu: Bool = false, resume: Bool = false) throws -> DriverObject {
    seq += 1
    children.removeAllObjects()
    var list = item(role, "List")
    var rows = (0..<80).map { i -> DriverObject in
        var row = item("AXRow", "Entry-\(i)-")
        row["delayMs"] = visible?.contains(i) == true ? (screenDelay ?? delay) : delay
        return row
    }
    if let password {
        var field = item(bullet ? "AXTextField" : "AXSecureTextField", "Never")
        if bullet { field["AXValue"] = "• Notes.txt"; field["AXFilename"] = "• Notes.txt" }
        else { field["forbidReads"] = ["AXTitle", "AXDescription", "AXValue"] }
        rows[password]["children"] = [field]
        var search = item("AXTextField", "Search")
        search["AXSubrole"] = "AXSearchField"
        search["AXValue"] = "Other editable value"
        search["AXFocused"] = true
        children.add(search)
    }
    if stale { rows[41]["staleDuringCut"] = true }
    if let visible {
        if role == "AXList" || role == "AXColumn" { list["AXVisibleChildren"] = visible; list["AXRows"] = Array(rows.indices) }
        else { list["AXRows"] = Array(rows.indices); list["AXVisibleRows"] = visible }
    }
    rows.append(item("AXColumn", "Header"))
    list["children"] = rows
    var parent = item(container, "Scroll")
    parent["children"] = [list]
    children.add(parent)
    for role in ["AXToolbar", "AXStaticText"] { children.add(item(role, "Tail-" + role)) }
    if let tail { children.add(item(tail, "Policy")) }
    var params: DriverObject = ["windowId": "42", "processStart": "start", "budgetMs": 400]
    if restored { params["ordinaryRows"] = true }
    if menu {
        var owner = item("AXMenuItem", "More"), submenu = item("AXMenu", "Menu")
        submenu["children"] = [item("AXMenuItem", "Previously disclosed")]
        owner["children"] = [submenu]
        children.add(owner)
        if resume { params["menuReadId"] = core.maps["42"]!.id }
    }
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": seq,
        "method": "getAXState", "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
        nonce: nonce, previous: seq - 1)
    probes = 0
    walkCount = 0
    let started = ProcessInfo.processInfo.systemUptime
    let result = try core.readTree(params, request: request)
    let ms = (ProcessInfo.processInfo.systemUptime - started) * 1000
    let map = core.maps["42"]!
    let keys = result["rowKeys"] as? [Any] ?? []
    let current = keys.first as? [Int] ?? []
    return ["text": result["text"]!, "cut": map.truncated, "probes": probes, "id": map.id,
        "walks": walkCount, "ms": ms,
        "vectors": keys.count,
        "keys": current,
        "digest": map.settleTree != nil, "reuse": map.reuse != nil,
        "labels": map.elements.values.map(\.label).sorted(), "receipt": result["receipt"]!]
}
let middle = [42, 40, 41]
var output = [String: DriverObject]()
// Pay the first framework load outside the timed fixture. The window has no prior map.
_ = try read(nil, delay: 0)
core = freshCore()
output["first"] = try read(middle, delay: 8, password: 12)
output["next"] = try read(middle, delay: 8, password: 12)
core = freshCore()
output["bullet"] = try read(middle, delay: 8, password: 12, bullet: true)
// Deterministic controls even when a timed prefix ends before Entry-12.
core = freshCore()
output["secureControl"] = try read(middle, delay: 0, password: 12)
core = freshCore()
output["bulletControl"] = try read(middle, delay: 0, password: 12, bullet: true)
core = freshCore()
output["ordinary"] = try read(nil, delay: 0)
output["fast"] = try read(middle, delay: 0)
output["slow"] = try read(middle, delay: 8)
output["moved"] = try read([77,78,79], delay: 8)
output["cheapHidden"] = try read([0,1,2], delay: 0, screenDelay: 8)
output["costlyHidden"] = try read([0,1,2], delay: 8, screenDelay: 0)
output["expired"] = try read(Array(40...49), delay: 8, screenDelay: 55)
output["column"] = try read(middle, delay: 8, role: "AXList")
output["realColumn"] = try read(middle, delay: 8, role: "AXColumn")
output["stale"] = try read(middle, delay: 8, stale: true)
_ = try read(middle, delay: 0, menu: true)
let owner = core.maps["42"]!.elements.values.first { $0.label == "More" }!
try core.menuInspection.record(owner, window: window, sequence: core.person.inputSequence(), inventory: core.inventory)
output["disclosed"] = try read(middle, delay: 0, menu: true)
output["resumed"] = try read(middle, delay: 0, menu: true, resume: true)
output["bad"] = try read([1,1], delay: 0)
output["web"] = try read(middle, delay: 8, container: "AXWebArea")
output["sheet"] = try read(middle, delay: 8, container: "AXSheet")
for role in ["AXSheet", "AXWebArea", "AXForm", "AXTextField"] {
    output[role] = try read(middle, delay: 8, tail: role)
}
output["past"] = try read(nil, delay: 8, password: 72)
output["beforeSecure"] = try read(middle, delay: 8)
output["restored"] = try read(middle, delay: 8, restored: true)
output["secure"] = try read(middle, delay: 8, tail: "AXSecureTextField")
output["later"] = try read(middle, delay: 8)
output["visible"] = try read(middle, delay: 0, password: 40)
output["again"] = try read(middle, delay: 8)
// Map eviction must not return a sliced window to positional numbering.
core = freshCore()
_ = try read(nil, delay: 0)
output["cutBeforeEviction"] = try read(middle, delay: 8)
core.maps.removeValue(forKey: "42")
output["afterEviction"] = try read(middle, delay: 0)
// Fail after readTree drops the action map. Neither this nor losing the map
// on a Space change should lose keys on a changed page with the same root.
seq += 1
let failedParams: DriverObject = ["windowId": "42", "processStart": "start", "depth": 65]
let failedRequest = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": seq,
    "method": "getAXState", "params": failedParams, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
    nonce: nonce, previous: seq - 1)
do {
    _ = try core.readTree(failedParams, request: failedRequest)
    fatalError("invalid depth accepted")
} catch let fault as DriverFault where fault.code == "INVALID_PARAMS" {
    precondition(core.maps["42"] == nil)
}
output["afterFailure"] = try read(nil, delay: 0, tail: "AXButton")
core.maps.removeValue(forKey: "42")
output["afterSpace"] = try read(nil, delay: 0)
core.rowBooks["42"]?.root = DriverNode(fake: item("AXWindow", "Different"), path: "other")
output["otherRoot"] = try read(nil, delay: 0)
core.rowBooks["42"]?.start = "other"
output["otherProcess"] = try read(nil, delay: 0)
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: output))
