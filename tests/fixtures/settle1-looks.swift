// settle1: how long the wait after an action looks at a page that is loading. The real settle handler over an in-memory window.
// Every attribute read of a row takes at least one millisecond, as Accessibility does in a real app.
let nonce1 = String(repeating: "a", count: 64)
var sequence1 = 0
func request1(_ method: String, _ params: DriverObject) throws -> DriverRequest {
    sequence1 += 1
    return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce1, "id": sequence1, "method": method,
        "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 25000], nonce: nonce1, previous: 0)
}
let frame1: DriverObject = ["x": 0.0, "y": 0.0, "width": 800.0, "height": 600.0]
// loaded: what the page answers for AXLoaded, nil when it doesn't have the mark. first: a row before all others.
func page1(_ url: String, rows: Int, busy: Bool = false, loaded: Bool? = nil, progress: Double? = nil, first: DriverObject? = nil, twin: Bool = false) -> DriverObject {
    var page: DriverObject = ["AXRole": "AXWebArea", "AXURL": url, "AXElementBusy": busy, "pid": 42, "frame": frame1]
    page["AXLoaded"] = loaded; page["AXLoadingProgress"] = progress
    page["key"] = case1.sameArea == true ? "area" : url // a load makes a new web area, an app that changes its own address keeps it
    page["children"] = (first.map { [$0] } ?? []) + (0..<rows).map { row in
        ["AXRole": "AXStaticText", "AXValue": "Row \(row)", "pid": 42, "frame": frame1, "delayMs": 1] as DriverObject }
    // One row listed twice, as Chrome lists a table's cells under the row and under the column.
    let cell: DriverObject = ["AXRole": "AXCell", "AXValue": "Cell", "pid": 42, "frame": frame1, "fixturePath": "twin"]
    if twin { page["children"] = (page["children"] as! [DriverObject]) + [cell, cell] }
    return page
}
// loaded: the mark, from the start. loadMs: the mark is false until then, and only a few rows are there.
// noMarkMs: the same without the mark. spinnerMs: the loaded page shows a busy row until then, and few rows. frame: the mark of a frame.
struct Case1: Decodable { let app: String; let chromium: Bool; let rows: Int; let navigate: Bool; let cap: Int; let busyMs: Int?
    let loaded: Bool?; let loadMs: Int?; let spinnerMs: Int?; let sheet: Bool?; let frame: Bool?; let noMarkMs: Int?; let twin: Bool?
    let progress: Double?; let tickMs: Int?; let cutOff: Bool?; let sameArea: Bool?; let silent: Bool?; let queued: Bool?; let onceMs: Int? }
let case1 = try! JSONDecoder().decode(Case1.self, from: FileHandle.standardInput.readDataToEndOfFile())
func look1(_ document: String, digest: String, complete: Bool) -> DriverSettleTree {
    var tree = DriverSettleTree(digest: digest, busyElements: 0, complete: complete)
    tree.hasWebArea = true; tree.webDocument = document; tree.webContentNodes = 9; tree.webAreaNode = DriverNode(fake: ["key": document], path: "area")
    if case1.sameArea == true { tree.webAreaNode = DriverNode(fake: ["key": "area"], path: "area") }
    tree.pageLoaded = case1.loaded; tree.loadingProgress = case1.progress
    return tree
}
func show1(_ value: DriverObject) -> Never {
    print(String(data: try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), encoding: .utf8)!); exit(0)
}
// The wait alone, with the real clock, the run loop and the handler's own way to drain it. The page is finished. Its notifications, up to
// five on each of four ports, are all queued when the wait begins, as a page change leaves them.
if case1.queued == true {
    final class Queue1: NSObject, NSMachPortDelegate {
        var receive: ((DriverSettleNotification) -> Void)?
        func handle(_ message: PortMessage) { receive?(.change) }
    }
    let queue = Queue1(), ports = (0..<4).map { _ in NSMachPort() }
    var sent = 0
    let options = try! DriverSettleOptions(["windowId": "7", "processStart": "1.2", "actionObservation": true, "quietMs": 60, "capMs": 180, "busyCapMs": case1.cap])
    var value = driverSettleTiming(try! DriverSettle.run(options, baseline: look1("https://example.test/one", digest: "one", complete: true), chromium: true,
        providers: DriverSettleProviders(now: { ProcessInfo.processInfo.systemUptime * 1000 },
            wait: { _ = CFRunLoopRunInMode(.defaultMode, $0 / 1000, false) }, check: {}, person: { nil },
            observe: { receive in
                queue.receive = receive
                for port in ports {
                    port.setDelegate(queue); port.schedule(in: .current, forMode: .default)
                    for _ in 0..<5 where port.send(before: Date(timeIntervalSinceNow: 0.01), components: nil, from: nil, reserved: 0) { sent += 1 }
                }
                return {}
            },
            tree: { _ in Thread.sleep(forTimeInterval: 0.03); return look1("https://example.test/two", digest: "two", complete: true) },
            capture: { "" }, primaryWindow: { nil }, drain: productDrain1)))
    value["sent"] = sent
    show1(value)
}
// The wait alone, on a clock of its own: every look takes 120 ms, is cut off, and Accessibility reports a change every tickMs.
if case1.cutOff == true {
    // onceMs: whole looks of 30 ms, and one change at that moment, with its notification.
    let once = case1.onceMs.map(Double.init)
    var looks = 0, clock = 0.0, receive: ((DriverSettleNotification) -> Void)?, told = 0.0
    func pass(_ ms: Double) { if let once, clock < once, clock + ms >= once { receive?(.change) }; clock += ms; while told + Double(case1.tickMs ?? 1_000_000) <= clock { told += Double(case1.tickMs ?? 1_000_000); receive?(.change) } }
    var params: DriverObject = ["windowId": "7", "processStart": "1.2", "actionObservation": true, "quietMs": 60, "capMs": 180]; params["busyCapMs"] = case1.cap
    let value = try! DriverSettle.run(DriverSettleOptions(params), baseline: look1("https://example.test/one", digest: "one", complete: true), chromium: case1.chromium,
        providers: DriverSettleProviders(now: { clock }, wait: { pass($0) }, check: {}, person: { nil }, observe: { if case1.silent == true { throw DriverFault("AX_UNAVAILABLE", site: .settleAxUnavailable) }; receive = $0; return {} },
            tree: { _ in
                if let once { let digest = clock < once ? "before" : "after"; pass(30); looks += 1; return look1("https://example.test/two", digest: digest, complete: true) }
                pass(120); looks += 1; return look1("https://example.test/two", digest: "\(clock)", complete: false) }, capture: { "" }, primaryWindow: { nil }, drain: {}))
    show1(driverSettleTiming(value).merging(["looks": looks]) { _, new in new })
}
// One request keeps the window it found, so the page changes inside that window.
let shown1 = NSMutableArray(array: [page1("https://example.test/one", rows: 1)])
let core1 = DriverCore(fixture: ["apps": [["id": case1.app, "name": "Fixture", "pid": 42, "processStart": "1.2"]],
    "windows": [["windowId": "7", "pid": 42, "processStart": "1.2", "bundleId": case1.app, "app": "Fixture", "title": "Fixture",
                 "bounds": frame1, "onScreen": true, "layer": 0, "hidden": false]], "trees": ["7": [
        "AXRole": "AXWindow", "AXTitle": "Fixture", "AXSubrole": "AXStandardWindow", "AXMinimized": false, "AXFullScreen": false, "pid": 42, "frame": frame1, "children": shown1] as DriverObject]])
let binding1: DriverObject = ["windowId": "7", "processStart": "1.2"]
let runtime1 = DriverRuntime(core: core1, nonce: nonce1)
runtime1.registerSettleAndPerson()
if case1.chromium { core1.chromiumProcesses["42 1.2"] = true }
let before1 = try! core1.readTree(binding1, request: request1("getAXState", binding1))
// The action's effect: another page, or the same page with more rows.
let url1 = "https://example.test/" + (case1.navigate ? "two" : "one")
// A frame has a mark of its own. The page's decides.
let frame2: DriverObject? = case1.frame == nil ? nil : page1("https://example.test/frame", rows: 1, loaded: case1.frame)
let spinner1: DriverObject = ["AXRole": "AXGroup", "AXElementBusy": true, "pid": 42, "frame": frame1]
if case1.loadMs != nil || case1.noMarkMs != nil { shown1[0] = page1(url1, rows: 3, loaded: case1.loadMs == nil ? nil : false, progress: case1.progress, first: frame2) }
else if case1.spinnerMs != nil { shown1[0] = page1(url1, rows: 3, loaded: true, first: spinner1) }
else { shown1[0] = page1(url1, rows: case1.rows, busy: case1.busyMs != nil, loaded: case1.loaded, progress: case1.progress, first: frame2, twin: case1.twin == true) }
if case1.sheet == true { shown1.insert(["AXRole": "AXSheet", "pid": 42, "frame": frame1] as DriverObject, at: 0) }
let began1 = ProcessInfo.processInfo.systemUptime
let later1 = case1.busyMs ?? case1.loadMs ?? case1.spinnerMs ?? case1.noMarkMs
var loaded1 = later1 == nil ? 0.0 : -1.0
if let later = later1, later > 0 {
    // The page's content comes later, and only then is the page no longer busy, or loaded.
    let timer = Timer(timeInterval: Double(later) / 1000, repeats: false) { _ in
        let mark: Bool? = case1.loadMs != nil || case1.spinnerMs != nil ? true : nil
        shown1[0] = page1(url1, rows: case1.rows, loaded: mark, first: frame2); loaded1 = (ProcessInfo.processInfo.systemUptime - began1) * 1000
    }
    RunLoop.current.add(timer, forMode: .default)
}
if let tick = case1.tickMs {
    var ticks = 0
    let timer = Timer(timeInterval: Double(tick) / 1000, repeats: true) { _ in
        ticks += 1
        shown1[0] = page1(url1, rows: case1.rows, loaded: case1.loaded, progress: case1.progress, first: ["AXRole": "AXStaticText", "AXValue": "Tick \(ticks)", "pid": 42, "frame": frame1])
    }
    RunLoop.current.add(timer, forMode: .default)
}
var params1 = binding1
params1.merge(["afterReadId": driverInteger(before1["readId"])!, "actionObservation": true, "quietMs": 60, "capMs": 180, "busyCapMs": case1.cap]) { _, new in new }
var settled1 = driverSettleTiming(try! runtime1.invoke1(request1("settle", params1)))
settled1["loadedMs"] = loaded1
print(String(data: try! JSONSerialization.data(withJSONObject: settled1, options: [.sortedKeys]), encoding: .utf8)!)
