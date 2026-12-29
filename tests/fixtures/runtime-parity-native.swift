// This entry point accepts fixture data over stdin. Every desktop boundary is fake.
// The alternate --fixture entry uses the unchanged production stdio dispatcher.
var parityColdRetry = DriverObject(), parityColdStart: Double?
func parityRetryFault() throws {
    guard let start = parityColdStart, ProcessInfo.processInfo.systemUptime - start >= 2 else { return }
    if let code = parityColdRetry["fault"] as? String {
        throw DriverFault(code, unhealthy: parityColdRetry["unhealthy"] as? Bool == true)
    }
}
func parityChildren(_ fake: DriverObject, path: String, request: DriverRequest) throws -> [DriverObject]? {
    guard path == "7", !parityColdRetry.isEmpty else { return fake["children"] as? [DriverObject] }
    let now = ProcessInfo.processInfo.systemUptime
    if parityColdStart == nil { parityColdStart = now }
    guard now - parityColdStart! >= 2 else { return fake["children"] as? [DriverObject] }
    if parityColdRetry["slowRetry"] as? Bool == true {
        try request.pause(6)
        fputs("parity-slow-retry-completed\n", stderr)
    }
    guard parityColdRetry["grow"] as? Bool == true else { return fake["children"] as? [DriverObject] }
    return (0..<508).map { i -> DriverObject in
        ["AXRole": i == 507 ? "AXTextArea" : "AXGroup", "AXTitle": i == 507 ? "Editor" : "Warm \(i)", "frame": fake["frame"]!]
    }
}
func parityWindow(_ window: DriverObject) -> DriverObject {
    guard let start = parityColdStart, ProcessInfo.processInfo.systemUptime - start >= 2,
          let change = parityColdRetry["change"] as? String else { return window }
    var changed = window
    switch change {
    case "pid": changed[change] = 43
    case "processStart": changed[change] = "9.9"
    case "bundleId": changed[change] = "test.other"
    case "windowId": changed[change] = "8"
    case "title": changed[change] = "Other"
    case "bounds": changed[change] = ["x": 101, "y": 50, "width": 400, "height": 600]
    default: break
    }
    return changed
}
func parityRoot(_ tree: DriverObject) -> DriverObject {
    guard let start = parityColdStart, ProcessInfo.processInfo.systemUptime - start >= 2,
          parityColdRetry["change"] as? String == "root" else { return tree }
    var changed = tree; changed["key"] = "replacement-root"; return changed
}

final class ParityPointerSink: DriverPointerSink, DriverPointerPrepared {
    var steps = [DriverPointerStep](), events = [DriverObject]()
    var window: DriverPointerWindow?
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        self.steps = steps; self.window = window; return self
    }
    func send(_ index: Int) throws {
        let event = steps[index].event
        events.append(["pid": Int(window!.pid), "windowID": Int(window!.windowID),
            "x": event.point.x, "y": event.point.y, "type": event.type.rawValue])
    }
    func release(_ index: Int) throws { events.append(["cleanup": true]) }
}

func parityRequest(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
    try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": String(repeating: "a", count: 64),
        "id": id, "method": method, "params": params,
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 15000],
        nonce: String(repeating: "a", count: 64), previous: id - 1)
}

func parityRun(_ input: DriverObject) throws -> DriverObject {
    let binding: DriverObject = ["windowId": input["windowId"] ?? "7", "processStart": "1.2"]
    var fixture = input["fixture"] as! DriverObject
    let mode = input["mode"] as! String
    if mode == "renderer" {
        let frame = ((fixture["windows"] as! [DriverObject])[0])["bounds"]!
        let children = NSMutableArray()
        for i in 0..<10 { children.add(["AXRole": "AXGroup", "AXTitle": "Cold \(i)", "frame": frame]) }
        fixture["trees"] = ["7": ["AXRole": "AXWindow", "AXTitle": "Cold", "frame": frame, "children": children]]
        let core = DriverCore(fixture: fixture)
        let directory = input["stateDirectory"] as! String
        var clock = 0.0, waits = [Double](), writes = [[Any]](), reads = [String]()
        var attributes = ["AXManualAccessibility": false, "AXEnhancedUserInterface": false]
        // RTW2F removed recovery writes, so the store takes no recovery providers.
        let store = try DriverRendererRestoreStore(stateDirectory: directory,
            processState: { _ in .running("1.2") }, now: { clock })
        let lease = input["noLease"] as? Bool == true ? nil : DriverRendererLease(pid: 42, processStart: "1.2",
            bundleID: "test.parity", check: {}, restoreStore: store, armRestore: { _ in }, confirmRestored: { _ in })
        let providers = DriverRendererProviders(identity: {}, processIdentity: {}, read: { name in
            reads.append(name); return attributes[name]
        }, settable: { _ in true }, write: { name, value in
            writes.append([name, value]); attributes[name] = value
        }, remaining: { 15 - clock }, wait: { seconds in
            waits.append(seconds); clock += seconds
            if input["grow"] as? Bool == true && attributes["AXManualAccessibility"] == true {
                for i in 0..<498 { children.add(["AXRole": i == 497 ? "AXTextArea" : "AXGroup",
                    "AXTitle": i == 497 ? "Editor" : "Warm \(i)", "frame": frame]) }
            }
        }, processMatches: { true },
            // Offline: never read the Mac's real accessibility settings.
            assistive: DriverRendererAssistiveProviders(state: { _ in false }))
        let result = try core.readRendererTree(binding, request: parityRequest(1, "getAXState", binding),
            lease: lease, providers: providers)
        return ["result": result, "elements": core.maps["7"]!.elements.count,
            "writes": writes, "waits": waits, "attributeReads": reads, "attributes": attributes,
            "restoreRecords": try FileManager.default.contentsOfDirectory(atPath: directory + "/renderer-restore")
                .filter { $0.hasSuffix(".json") }]
    }
    let core = DriverCore(fixture: fixture)
    let read = try core.readTree(binding, request: parityRequest(1, "getAXState", binding))
    var params = binding; params["readId"] = read["readId"]; params["args"] = input["args"]
    let method = input["method"] as! String
    let request = try parityRequest(2, method, params)
    request.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
    var result: DriverObject
    var front = 900, clock = 0.0, active = false, focusEvents = [DriverObject](), keyEvents = [DriverObject]()
    let sink = ParityPointerSink()
    do {
        if mode == "pointer" {
            let context = try DriverPointer.context(request: request, core: core, geometry: nil, checkPerson: {})
            result = try DriverPointer.perform(method: method, args: input["args"] as! [Any], context: context, sink: sink)
        } else {
            let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
                snapshot: { _ in DriverFocusSnapshot(pid: Int32(front), processStart: "owner", window: nil) },
                belief: { _, _ in active }, makeEvent: { state in { pid in
                    active = state; focusEvents.append(["pid": Int(pid), "active": state])
                } }, now: { clock }, pause: { clock += $0 }, restore: { previous, _, _ in
                    front = Int(previous.pid); return true
                }, frontmost: { DriverFocusSnapshot(pid: Int32(front), processStart: "owner", window: nil) },
                personInputSince: { _ in false }))
            let keyboard = DriverKeyboard(layout: { [:] }, makeEvent: { spec in { pid in
                var event = spec.json; event["pid"] = Int(pid); keyEvents.append(event)
            } }, pause: {}, focus: focus, beforeInput: { _, _ in })
            result = try keyboard.handle(request, core: core)
        }
        result = ["ok": true, "result": result]
    } catch let fault as DriverPointerFault { result = ["ok": false, "error": fault.json] }
    catch let fault as DriverKeyboardFault { result = ["ok": false, "error": fault.json] }
    catch let fault as DriverFault { result = ["ok": false, "error": fault.json] }
    result["pointerEvents"] = sink.events; result["keyEvents"] = keyEvents
    result["focusEvents"] = focusEvents; result["frontPID"] = front
    result["window"] = read["window"]
    return result
}

if CommandLine.arguments.dropFirst().first == "--fixture" {
    let data = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
    parityColdRetry = (try! DriverJSON.decode(data))["coldRetry"] as? DriverObject ?? [:]
    driverMain()
} else {
    guard Array(CommandLine.arguments.dropFirst()) == ["--parity-fixture"] else { exit(64) }
    while let line = readLine() {
        do {
            let output = try parityRun(DriverJSON.decode(Data(line.utf8)))
            driverFlushInputDiagnosticsForFixture()
            print(String(decoding: try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), as: UTF8.self))
        } catch let fault as DriverFault { fputs("Parity fixture: \(fault.code): \(fault.message)\n", stderr); exit(65) }
        catch { fputs("Invalid parity fixture.\n", stderr); exit(65) }
    }
}
