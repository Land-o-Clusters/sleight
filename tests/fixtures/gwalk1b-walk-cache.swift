// gwalk1b: facts kept between walks, the alias page's settle tree and the skipped reuse proof.
// In-memory inventory and fake AX only; driverMain never runs. Argument 1 is the survey fixture (gwalk1b-survey.mjs).
let gw1Nonce = String(repeating: "b", count: 64)
var gw1Sequence = 0, gw1Failed = false
let gw1Binding: DriverObject = ["windowId": "7", "processStart": "1.2"]
// The fixture window's watch. The test build's fake provider also reports to it (gwalk1bNotify rows).
var gw1Watch: DriverWalkWatch?

func gw1Request(_ method: String, _ params: DriverObject) throws -> DriverRequest {
    gw1Sequence += 1
    return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": gw1Nonce, "id": gw1Sequence,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 25000], nonce: gw1Nonce, previous: 0)
}
func gw1Emit(_ row: DriverObject) {
    print(String(data: try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]), encoding: .utf8)!)
}
func gw1Check(_ name: String, _ pass: Bool, _ extra: DriverObject = [:]) {
    if !pass { gw1Failed = true }
    var row = extra; row["name"] = name; row["pass"] = pass; gw1Emit(row)
}
func gw1Core(_ fixture: DriverObject, watch: Bool = true) -> DriverCore {
    let core = DriverCore(fixture: fixture)
    if watch { core.walks.observe = { _ in let made = DriverWalkWatch(); gw1Watch = made; return made } }
    else { core.walks.observe = { _ in nil } }
    return core
}
func gw1Read(_ core: DriverCore, _ options: DriverObject = [:]) throws -> DriverObject {
    var params = gw1Binding; params.merge(options) { _, value in value }
    return try core.readTree(params, request: try gw1Request("getAXState", params))
}
func gw1Text(_ result: DriverObject) -> String { result["text"] as? String ?? "" }
func gw1Receipt(_ result: DriverObject) -> DriverObject { result["receipt"] as? DriverObject ?? [:] }
func gw1Int(_ result: DriverObject, _ key: String) -> Int { driverInteger(gw1Receipt(result)[key]) ?? -1 }
func gw1Tree(_ core: DriverCore) -> DriverObject { (core.inventory.fixture!["trees"] as! DriverObject)["7"] as! DriverObject }
func gw1SetTree(_ core: DriverCore, _ tree: DriverObject) {
    var fixture = core.inventory.fixture!; fixture["trees"] = ["7": tree]; core.inventory.fixture = fixture
}
// Index path of the first node (pre-order) that matches, skipping alias listings.
func gw1Find(_ tree: DriverObject, _ match: (DriverObject) -> Bool) -> [Int]? {
    if match(tree) { return [] }
    for (index, child) in (tree["children"] as? [DriverObject] ?? []).enumerated() where child["fixturePath"] == nil {
        if let path = gw1Find(child, match) { return [index] + path }
    }
    return nil
}
func gw1Edit(_ tree: DriverObject, _ path: [Int], _ change: (inout DriverObject) -> Void) -> DriverObject {
    var node = tree
    guard let first = path.first else { change(&node); return node }
    var children = node["children"] as! [DriverObject]
    children[first] = gw1Edit(children[first], Array(path.dropFirst()), change)
    node["children"] = children
    return node
}
func gw1Node(_ tree: DriverObject, _ path: [Int]) -> DriverObject {
    path.reduce(tree) { node, index in (node["children"] as! [DriverObject])[index] }
}
func gw1Key(_ path: [Int]) -> DriverNode { DriverNode(fake: [:], path: (["7"] + path.map(String.init)).joined(separator: "/")) }
func gw1Titled(_ role: String, _ title: String) -> (DriverObject) -> Bool {
    { $0["AXRole"] as? String == role && ($0["AXTitle"] as? String == title || $0["AXDescription"] as? String == title) }
}
// A fresh core's cold read of the same tree.
func gw1Cold(_ fixture: DriverObject, _ tree: DriverObject) throws -> String {
    let cold = gw1Core(fixture, watch: false)
    gw1SetTree(cold, tree)
    return gw1Text(try gw1Read(cold))
}
func gw1Changed(_ name: String, _ fixture: DriverObject, notify: [Int]? = nil, _ change: (DriverObject) -> DriverObject) {
    do {
        let core = gw1Core(fixture)
        _ = try gw1Read(core)
        _ = try gw1Read(core)
        let warm = try gw1Read(core)
        guard gw1Int(warm, "walkCacheHits") > 0 else { gw1Check(name, false, ["why": "no warm entries"]); return }
        let tree = change(gw1Tree(core))
        gw1SetTree(core, tree)
        if let path = notify { gw1Watch?.receive(gw1Key(path)) }
        let next = try gw1Read(core), cold = try gw1Cold(fixture, tree)
        gw1Check(name, gw1Text(next) == cold && gw1Text(next) != gw1Text(warm), ["hits": gw1Int(next, "walkCacheHits")])
    } catch { gw1Check(name, false, ["error": "\(error)"]) }
}

let gw1Fixture = try! JSONSerialization.jsonObject(with: try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! DriverObject
let gw1Window = gw1Fixture["trees"].flatMap { ($0 as? DriverObject)?["7"] as? DriverObject }!

// A warm read prints a cold read's bytes, with most rows' actions from the earlier walk.
do {
    let core = gw1Core(gw1Fixture)
    // The first read is cold and starts no walk; the second keeps facts; the third serves them.
    let first = try gw1Read(core)
    _ = try gw1Read(core)
    let warm = try gw1Read(core)
    let cold = try gw1Cold(gw1Fixture, gw1Window)
    gw1Emit(["name": "counts", "pass": true, "mode": "cold", "receipt": gw1Receipt(first)])
    gw1Emit(["name": "counts", "pass": true, "mode": "warm", "receipt": gw1Receipt(warm)])
    gw1Check("warm read prints the cold read's bytes", gw1Text(warm) == cold && gw1Text(first) == cold)
    // Firefox's own descriptions ("show menu", "AXScrollToVisible") name the actions, so neither prints.
    gw1Check("action labels come from the app's descriptions", !gw1Text(first).contains("Show Menu") &&
        !gw1Text(first).contains("Scroll To Visible") && !gw1Text(first).contains("show menu"))
    gw1Check("warm read takes most rows' actions from the earlier walk",
        gw1Int(warm, "walkCacheHits") >= 150 && gw1Int(warm, "windowCalls") + 400 <= gw1Int(first, "windowCalls"),
        ["hits": gw1Int(warm, "walkCacheHits"), "cold": gw1Int(first, "windowCalls"), "warm": gw1Int(warm, "windowCalls")])
}

// The four page changes the brief names, on web-page rows that the warm read serves from kept facts. No AX
// notification is posted for any of them.
let gw1Heading = gw1Find(gw1Window, gw1Titled("AXHeading", "How are we doing?"))!
let gw1Intro = gw1Find(gw1Window, { node in
    (node["children"] as? [DriverObject])?.first?["AXTitle"] as? String == "Your answers help us decide what to build next." })!
let gw1Field = gw1Find(gw1Window, { $0["AXRole"] as? String == "AXTextField" })!
let gw1More: (inout DriverObject) -> Void = { node in
    node["actions"] = ["AXShowMenu", "AXScrollToVisible", "AXRaise"]
    node["actionDescriptions"] = ["AXShowMenu": "show menu", "AXScrollToVisible": "AXScrollToVisible", "AXRaise": "raise"]
}
func gw1Pinned(_ node: inout DriverObject, _ path: [Int]) { node["fixturePath"] = (["7"] + path.map(String.init)).joined(separator: "/") }
// A moved row keeps its AX object: both rows keep their identity across the swap.
gw1Changed("a moved row shows in the next read", gw1Fixture) { tree in
    gw1Edit(tree, Array(gw1Heading.dropLast())) { node in
        var children = node["children"] as! [DriverObject]
        var heading = children[gw1Heading.last!], intro = children[gw1Intro.last!]
        gw1Pinned(&heading, gw1Heading); gw1Pinned(&intro, gw1Intro)
        heading["frame"] = ["x": 40.0, "y": 8.0, "width": 24.0, "height": 24.0]
        children[gw1Heading.last!] = intro; children[gw1Intro.last!] = heading
        node["children"] = children
    }
}
gw1Changed("a removed row shows in the next read", gw1Fixture) { tree in
    gw1Edit(tree, Array(gw1Intro.dropLast())) { node in
        var children = node["children"] as! [DriverObject]; children.remove(at: gw1Intro.last!); node["children"] = children
    }
}
gw1Changed("a new sheet shows in the next read", gw1Fixture) { tree in
    gw1Edit(tree, []) { node in
        var children = node["children"] as! [DriverObject]
        children.append(["AXRole": "AXSheet", "pid": 42, "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0],
            "actions": ["AXShowMenu", "AXScrollToVisible"],
            "children": [["AXRole": "AXButton", "AXTitle": "Leave page", "pid": 42,
                "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0], "actions": ["AXPress"]]]])
        node["children"] = children
    }
}
gw1Changed("a renamed element shows in the next read", gw1Fixture) { tree in
    gw1Edit(tree, gw1Heading) { $0["AXTitle"] = "How did we do?" }
}

// Changes to the kept facts themselves.
gw1Changed("an action list shows when the app names the element", gw1Fixture, notify: gw1Heading) { gw1Edit($0, gw1Heading, gw1More) }
gw1Changed("an action list shows when the row's state changes", gw1Fixture) { tree in
    gw1Edit(tree, gw1Heading) { node in gw1More(&node); node["AXEnabled"] = false }
}
gw1Changed("an action list shows when the row's role changes", gw1Fixture) { tree in
    gw1Edit(tree, gw1Field) { node in gw1More(&node); node["AXRole"] = "AXComboBox" }
}
// A removed element's notification (AXUIElementDestroyed) drops its entry, so a new row that takes over its identity
// with the same role and states prints its own actions.
gw1Changed("a new row with a removed row's identity prints its own actions", gw1Fixture, notify: gw1Intro) { tree in
    gw1Edit(tree, gw1Intro) { node in gw1More(&node); node["children"] = [] }
}
// Rows outside the page, and AXMenu rows, always fetch live.
let gw1Reload = gw1Find(gw1Window, gw1Titled("AXButton", "Reload"))!
gw1Changed("a browser chrome row's action list shows unnotified", gw1Fixture) { gw1Edit($0, gw1Reload, gw1More) }
do {
    let menuTree = gw1Edit(gw1Window, Array(gw1Intro.dropLast())) { node in
        var children = node["children"] as! [DriverObject]
        children.append(["AXRole": "AXMenu", "pid": 42, "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0],
            "actions": ["AXShowMenu", "AXScrollToVisible"],
            "actionDescriptions": ["AXShowMenu": "show menu", "AXScrollToVisible": "AXScrollToVisible"]])
        node["children"] = children
    }
    var menuFixture = gw1Fixture; menuFixture["trees"] = ["7": menuTree]
    let menu = gw1Find(menuTree, { $0["AXRole"] as? String == "AXMenu" })!
    gw1Changed("a page menu's action list shows unnotified", menuFixture) { gw1Edit($0, menu, gw1More) }
}
// A link's new address drops its kept actions. Live AXURL values are CFURLs; the fingerprint reads their text.
let gw1WebArea = gw1Find(gw1Window, { $0["AXRole"] as? String == "AXWebArea" })!
gw1Changed("a new URL drops the row's kept actions", gw1Fixture) { tree in
    gw1Edit(tree, gw1WebArea) { node in gw1More(&node); node["AXURL"] = "http://127.0.0.1:5413/survey?step=2" }
}
// The kept AXSelected settability ("selectable") follows the app's notification.
do {
    let selectable = gw1Edit(gw1Window, gw1Heading) { node in node["AXSelected"] = false; node["selectable"] = true }
    var fixture = gw1Fixture; fixture["trees"] = ["7": selectable]
    gw1Changed("a selectable state shows when the app names the element", fixture, notify: gw1Heading) { tree in
        gw1Edit(tree, gw1Heading) { $0["selectable"] = false }
    }
}
// An unnotified change with the same role and states shows once its facts are past the 12 s cap.
do {
    let core = gw1Core(gw1Fixture)
    var clock = 1000.0
    core.walks.now = { clock }
    _ = try gw1Read(core)
    _ = try gw1Read(core)
    let warm = try gw1Read(core)
    let tree = gw1Edit(gw1Window, gw1Heading, gw1More)
    gw1SetTree(core, tree)
    clock += DriverWalkStore.maxAge + 1
    let next = try gw1Read(core)
    let expected = try gw1Cold(gw1Fixture, tree)
    gw1Check("kept facts expire after 12 s", gw1Int(warm, "walkCacheHits") > 0 && gw1Text(next) == expected &&
        gw1Int(next, "walkCacheHits") == 0)
} catch { gw1Check("kept facts expire after 12 s", false) }

// An element the app names while the walk reads it is not kept: the next read fetches it live.
do {
    let core = gw1Core(gw1Fixture)
    gw1SetTree(core, gw1Edit(gw1Window, gw1Heading) { $0["gwalk1bNotify"] = true })
    _ = try gw1Read(core)
    _ = try gw1Read(core)
    let tree = gw1Edit(gw1Window, gw1Heading, gw1More)
    gw1SetTree(core, tree)
    let next = try gw1Read(core)
    let expected = try gw1Cold(gw1Fixture, tree)
    gw1Check("an element named during the walk is fetched live next time", gw1Text(next) == expected,
        ["hits": gw1Int(next, "walkCacheHits")])
} catch { gw1Check("an element named during the walk is fetched live next time", false) }

// An internal re-read (a safety check's own walk) keeps every fact live.
do {
    let core = gw1Core(gw1Fixture)
    _ = try gw1Read(core)
    _ = try gw1Read(core)
    gw1SetTree(core, gw1Edit(gw1Window, gw1Heading, gw1More))
    var observed: DriverReadMap?
    _ = try core.readTree(gw1Binding, request: try gw1Request("getAXState", gw1Binding), publishObservation: { observed = $0; return false })
    let heading = observed?.elements.values.first { $0.role == "AXHeading" && $0.label == "How are we doing?" }
    gw1Check("an internal re-read keeps every fact live", heading?.secondary["raise"] == "AXRaise")
} catch { gw1Check("an internal re-read keeps every fact live", false) }

// Without a complete watch nothing carries over, and a flood of names drops every entry.
do {
    let core = gw1Core(gw1Fixture, watch: false)
    let first = try gw1Read(core), second = try gw1Read(core)
    gw1Check("no watch, no carried facts", gw1Receipt(second)["walkCacheHits"] == nil &&
        gw1Int(second, "windowCalls") == gw1Int(first, "windowCalls") && gw1Text(first) == gw1Text(second))
    let flooded = gw1Core(gw1Fixture)
    _ = try gw1Read(flooded)
    _ = try gw1Read(flooded)
    for index in 0...DriverWalkWatch.limit { gw1Watch?.receive(DriverNode(fake: [:], path: "flood/\(index)")) }
    let after = try gw1Read(flooded)
    gw1Check("a flood of notifications drops every entry", gw1Int(after, "walkCacheHits") == 0 && gw1Int(after, "walkCacheMisses") > 150,
        ["hits": gw1Int(after, "walkCacheHits")])
} catch { gw1Check("no watch, no carried facts", false) }

// The alias page's settle tree comes from the rendered walk, marked incomplete like the separate walk's.
do {
    let core = gw1Core(gw1Fixture)
    let result = try gw1Read(core)
    let kept = core.maps["7"]?.settleTree
    let separate = try DriverSettleTree.read(core.maps["7"]!.root, request: try gw1Request("settle", [:]), includeScroll: false)
    let same = kept.map { kept in
        kept.digest == separate.digest && kept.busyElements == separate.busyElements && !kept.complete && !separate.complete &&
        kept.faulted == separate.faulted && kept.hasWebArea == separate.hasWebArea && kept.webDocument == separate.webDocument &&
        kept.personNodes.count == separate.personNodes.count && zip(kept.personNodes, separate.personNodes).allSatisfy {
            $0.node.same($1.node) && $0.depth == $1.depth && $0.identity == $1.identity && $0.digest == $1.digest && $0.focused == $1.focused
        }
    } ?? false
    gw1Check("alias page keeps the rendered walk's settle tree", gw1Receipt(result)["settleFromRead"] as? Bool == true &&
        gw1Int(result, "aliasCount") == 30 && same,
        ["aliases": gw1Int(result, "aliasCount"), "keptComplete": kept?.complete ?? true, "separateComplete": separate.complete])
} catch { gw1Check("alias page keeps the rendered walk's settle tree", false) }

// A first listing under a scroll bar is never hashed by the builder, while a separate walk hashes the second listing.
// That page keeps the separate walk's tree.
do {
    let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
    let cell: DriverObject = ["AXRole": "AXCell", "AXTitle": "Shared", "pid": 42, "frame": frame]
    var copy = cell; copy["fixturePath"] = "7/0/0"; copy["AXParent"] = ["pid": 42]; copy["fixtureParentPath"] = "7/0"
    let tree: DriverObject = ["AXRole": "AXWindow", "AXTitle": "Scroll", "AXMinimized": false, "AXFullScreen": false, "pid": 42, "frame": frame,
        "children": [["AXRole": "AXScrollBar", "AXValue": 0.5, "pid": 42, "frame": frame, "children": [cell]],
                     ["AXRole": "AXColumn", "pid": 42, "frame": frame, "children": [copy]]]]
    var fixture = gw1Fixture; fixture["trees"] = ["7": tree]
    let core = gw1Core(fixture)
    let result = try gw1Read(core)
    let kept = core.maps["7"]?.settleTree
    let separate = try DriverSettleTree.read(core.maps["7"]!.root, request: try gw1Request("settle", [:]), includeScroll: false)
    gw1Check("an alias first listed under a scroll bar keeps the separate walk", gw1Int(result, "aliasCount") == 1 &&
        kept?.digest == separate.digest && kept?.complete == separate.complete,
        ["aliases": gw1Int(result, "aliasCount"), "settleFromRead": gw1Receipt(result)["settleFromRead"] ?? NSNull()])
} catch { gw1Check("an alias first listed under a scroll bar keeps the separate walk", false) }

// A web page skips the reuse proof it can't complete; a native window keeps it and is still reused.
do {
    let core = gw1Core(gw1Fixture)
    core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
    let first = try gw1Read(core, ["reuseIfUnchanged": 0])
    let second = try gw1Read(core, ["reuseIfUnchanged": first["readId"]!])
    gw1Emit(["name": "counts", "pass": true, "mode": "reuse-first", "receipt": gw1Receipt(first)])
    gw1Emit(["name": "counts", "pass": true, "mode": "reuse-second", "receipt": gw1Receipt(second)])
    gw1Check("a web page skips the reuse proof it can't complete", gw1Receipt(second)["reuseProofSkipped"] as? Bool == true &&
        gw1Int(second, "digestCalls") == 0 && gw1Int(first, "digestCalls") > 0 && gw1Text(first) == gw1Text(second) &&
        second["reused"] as? Bool == false, ["first": gw1Int(first, "digestCalls"), "second": gw1Int(second, "digestCalls")])
} catch { gw1Check("a web page skips the reuse proof it can't complete", false) }
do {
    let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
    let tree: DriverObject = ["AXRole": "AXWindow", "AXTitle": "Native", "AXMinimized": false, "AXFullScreen": false, "pid": 42, "frame": frame,
        "children": [["AXRole": "AXButton", "AXTitle": "Go", "pid": 42, "frame": frame, "actions": ["AXPress", "AXShowMenu"],
                      "actionDescriptions": ["AXShowMenu": "show menu"]],
                     ["AXRole": "AXCheckBox", "AXTitle": "Option", "AXValue": 0, "pid": 42, "frame": frame, "settable": true]]]
    var fixture = gw1Fixture; fixture["trees"] = ["7": tree]
    let core = gw1Core(fixture)
    core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
    let first = try gw1Read(core, ["reuseIfUnchanged": 0])
    let second = try gw1Read(core, ["reuseIfUnchanged": first["readId"]!])
    gw1Check("a native window keeps its reuse proof", second["reused"] as? Bool == true && gw1Receipt(second)["reuseProofSkipped"] == nil)
    // A read that proves reuse prints live actions: an unnotified action change shows and the proof refuses.
    gw1SetTree(core, gw1Edit(tree, [0]) { node in
        node["actions"] = ["AXPress", "AXShowMenu", "AXRaise"]; node["actionDescriptions"] = ["AXShowMenu": "show menu", "AXRaise": "raise"]
    })
    let third = try gw1Read(core, ["reuseIfUnchanged": second["readId"]!])
    let expected = try gw1Cold(fixture, gw1Tree(core))
    gw1Check("a read that proves reuse prints live actions", gw1Text(third) == expected &&
        gw1Text(third).contains("Secondary Actions: raise"), ["reused": third["reused"] ?? NSNull()])
    // Only web-page rows can be served, so a native window's plain reads start no observer and keep nothing.
    let plain = gw1Core(fixture)
    _ = try gw1Read(plain)
    let again = try gw1Read(plain)
    gw1Check("a native window starts no walk observer", gw1Receipt(again)["walkCacheHits"] == nil)
} catch { gw1Check("a native window keeps its reuse proof", false) }

exit(gw1Failed ? 1 : 0)
