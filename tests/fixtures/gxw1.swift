// Stdin-only provider: recorded AX shapes plus explicit fault schedules. The
// production discovery, ancestry, secure checks and transaction run unchanged.
// Batch cases (tests/helpers/batch-child.mjs) end as a fresh process would: every queued diagnostic written and the
// per-process diagnostic caps cleared. Then the case end is marked on both streams.
extension DriverInputDiagnostics {
    func endBatchCase() {
        flushPopupForFixture(); writer.sync {}
        lock.lock(); count = 0; verifyPending = 0; verifyCount = 0; lock.unlock()
        print("\u{1E}SLEIGHT-CASE-END"); fflush(stdout); fputs("\u{1E}SLEIGHT-CASE-END\n", stderr)
    }
}
while let line = readLine() {
    defer { DriverInputDiagnostics.shared.endBatchCase() }
    do {
        let row = try DriverJSON.decode(Data(line.utf8)), scenario = row["scenario"] as? String ?? "ok"
        if let selection = row["selection"] as? DriverObject {
            let args = selection["args"] as! DriverObject
            let nonce = String(repeating: "a", count: 64)
            let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
                "id": 1, "method": "localTool", "params": ["args": ["select-window.js", args]],
                "deadline": Int(Date().timeIntervalSince1970 * 1000 + 30000)], nonce: nonce, previous: 0)
            let runtime = DriverRuntime(core: DriverCore(fixture: [:]), nonce: nonce, clipboardCount: { 10 })
            var io: DriverLocalIO?
            runtime.register(method: "localTool") { request, _ in
                let local = DriverRequest(copying: request, method: request.operation, params: request.params, reserving: 0.25)
                let provider = DriverLocalIO(local, fixture: selection["fixture"] as! DriverObject)
                io = provider
                if row["mutant"] as? String == "selectReceipt" {
                    return try GXW1_SelectReceipt().run("select-window.js", args, provider)
                }
                return try DriverLocalTools().run("select-window.js", args, provider)
            }
            let result: DriverObject
            do {
                result = try runtime.handle(request)
            } catch {
                if let error = error as? LocalToolError { result = localToolFailure(error) }
                else if let fault = error as? DriverFault { result = ["ok": false, "error": fault.message, "code": fault.code] }
                else { result = ["ok": false, "error": "fixture selection refused"] }
            }
            print(localJSON(["result": result, "events": io?.events ?? []])); continue
        }
        var params = row["params"] as? DriverObject ?? [:]
        let source = params["source"] as! DriverObject
        let same = params["mode"] as? String == "same"
        var destination = same ? source : params["destination"] as! DriverObject
        if scenario == "helper-swap" { destination["identityVerified"] = false; params["destination"] = destination }
        let aid = source["windowId"] as! String, bid = destination["windowId"] as! String
        let original = row["before"] as! String, target = row["other"] as! String, moved = row["moved"] as! String
        var values = [original, target], ranges = [(original as NSString).range(of: moved), NSRange(location: 0, length: 0)]
        // gxd3 r3 transcript 110/139: B is focused with no selection while A retains one.
        if scenario == "source-empty" { ranges[0] = NSRange(location: 0, length: 0) }
        var writes = 0, sets = 0, reads = 0, posts = 0, clipChecks = 0, selectionReads = 0, lateReads = 0, boundsReads = 0
        var boundsRanges: [[Int]] = []
        var attributedReads = 0, wholeLineReads = 0, linkNow = false
        let sourceBounds = driverRect(source["bounds"]) ?? .zero
        var events: [String] = [], sourceChanged = false
        func tree(_ window: DriverObject, count: Int = 1) -> DriverObject {
            let areas: [Any] = (0..<count).map { _ in
                var area: DriverObject = ["AXRole": "AXTextArea", "AXIdentifier": "First Text View", "settable": true, "frame": window["bounds"]!]
                // Review 6, Astra 1: a toolbar inside the text area over the drop edge only.
                if scenario == "same-toolbar-in-field" {
                    area["children"] = [["AXRole": "AXToolbar", "frame": ["x": 45.0, "y": 100.0, "width": 30.0, "height": 50.0] as DriverObject] as DriverObject]
                }
                return area }
            var scroll: DriverObject = ["AXRole": "AXScrollArea", "children": areas]
            // A viewport that no longer shows the text, and a toolbar over it.
            if scenario == "same-scrolled" { scroll["frame"] = ["x": 0.0, "y": 0.0, "width": 2000.0, "height": 100.0] as DriverObject }
            var children: [Any] = [scroll]
            if scenario == "same-toolbar-sibling" {
                children.append(["AXRole": "AXToolbar", "frame": ["x": 0.0, "y": 100.0, "width": 2000.0, "height": 50.0] as DriverObject] as DriverObject)
            }
            if scenario == "same-toolbar-frameless" { children.append(["AXRole": "AXToolbar"] as DriverObject) }
            if scenario == "same-deep-tree" {
                var chain: DriverObject = ["AXRole": "AXGroup"]
                for _ in 0..<13 { chain = ["AXRole": "AXGroup", "children": [chain]] }
                children.append(chain)
            }
            if scenario == "same-toolbar-edge" {
                let group: DriverObject = ["AXRole": "AXGroup", "children": [["AXRole": "AXToolbar",
                    "frame": ["x": 45.0, "y": 100.0, "width": 30.0, "height": 50.0] as DriverObject] as DriverObject]]
                children.append(group)
            }
            return ["AXRole": "AXWindow", "AXSubrole": "AXStandardWindow", "AXTitle": window["title"]!, "frame": window["bounds"]!,
             "AXIdentifier": window["windowIdentifier"] ?? "_NS:31", "pid": window["pid"]!, "AXMinimized": window["minimized"] ?? false, "AXFullScreen": false,
             "children": children]
        }
        var actualB = destination
        if scenario == "title-drift" { actualB["title"] = (destination["title"] as! String) + " - Edited" }
        let trees: DriverObject = same ? [aid: tree(source)] : [aid: tree(source), bid: tree(actualB, count: scenario == "two-fields" ? 2 : scenario == "zero-fields" ? 0 : 1)]
        let core = DriverCore(fixture: ["apps": [["id": source["bundleId"]!, "name": "TextEdit", "pid": source["pid"]!, "processStart": source["processStart"]!]],
            "windows": same ? (row["cover"] as? [DriverObject] ?? []) + [source] + (row["extraShown"] as? [DriverObject] ?? []) : [source, actualB], "trees": trees])
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": String(repeating: "a", count: 64),
            "id": 1, "method": "localTool", "params": ["args": ["gxw1-text-move", params]],
            "deadline": Int(Date().timeIntervalSince1970 * 1000 + 30000)], nonce: String(repeating: "a", count: 64), previous: 0)
        // As DriverRuntime.handle does for any input request (the core requires it at admission).
        request.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
        func index(_ node: DriverNode) -> Int { same || node.path.hasPrefix(aid) ? 0 : 1 }
        var insertChecks = 0
        func stop() throws {
            if writes == 1 { insertChecks += 1 }
            if scenario == "stop-before" || scenario == "stop-insert" && writes == 1 || scenario == "stop-cut" && writes == 2 { throw DriverFault("USER_STOPPED") }
        }
        // The fake field's write behavior and fault schedules, shared by the
        // semantic seam and the recording gate stand-in below.
        func apply(_ node: DriverNode, _ name: String, _ value: Any) throws {
            let i = index(node)
            // A real text area rejects an out-of-range edit; so does this fake.
            if name == "AXSelectedTextRange", let r = value as? [Int], r[0] < 0 || r[1] < 0 || r[0] + r[1] > (values[i] as NSString).length { throw DriverFault("AX_UNAVAILABLE") }
            if name != "AXSelectedTextRange", NSMaxRange(ranges[i]) > (values[i] as NSString).length { throw DriverFault("AX_UNAVAILABLE") }
            if name == "AXSelectedTextRange" {
                if scenario == "switch-after-range" || scenario == "desktop-range" { core.inventory.fixture?["spaceRevision"] = 17 }
                let r = value as! [Int]; ranges[i] = NSRange(location: r[0], length: r[1]); sets += 1; events.append("select-\(i)"); return
            }
            if ["cut-error", "rollback-error"].contains(scenario) && i == 0 {
                // The production gate's definite cut refusal (D107): its AX-write site and attributeUnsupported.
                var refusal = DriverFault("ACTION_UNCONFIRMED", site: .gateAXUnconfirmed); refusal.axError = AXError.attributeUnsupported.rawValue
                throw refusal
            }
            if scenario == "cut-timeout" && i == 0 { var fault = DriverFault("ACTION_UNCONFIRMED", site: .gateAXUnconfirmed); fault.axError = AXError.cannotComplete.rawValue; throw fault }
            if scenario == "rollback-error" && i == 1 && writes == 1 { throw DriverFault("ACTION_UNCONFIRMED") }
            writes += 1; events.append("write-\(i)")
            if !scenario.hasPrefix("ignored") { values[i] = (values[i] as NSString).replacingCharacters(in: ranges[i], with: value as! String) }
            if scenario == "mirror" { values[1 - i] = values[i] }
            if scenario == "drop-insert" && i == 1 { values[1] = target }
            if scenario == "normalize-source" && i == 1 { values[0] = original.decomposedStringWithCanonicalMapping }
            if scenario == "same-gap-drift" && writes == 1 { values[i] += " app" }
        }
        var backend = DriverCrossWindowBackend()
        var binds = 0, boundRoots: [String: DriverNode] = [:]
        backend.bindWindow = { expected, request in
            let bound = try core.boundWindow(["windowId": expected["windowId"]!, "processStart": expected["processStart"]!], request: request)
            let id = expected["windowId"] as! String
            var window = bound.window
            // The generic DriverCore fixture marks bindings as "fixture". Supply
            // the recorded raw corroboration, never an invented AXWindowNumber.
            window["identityCorroboration"] = expected["identityCorroboration"]
            if scenario == "corroboration-drift" { window["identityCorroboration"] = "pid-bounds" }
            if scenario == "same-hidden-window" { window["onScreen"] = false }
            if writes > 0 && scenario == "corroboration-class-drift" { window["identityCorroboration"] = "pid-bounds-ax-document" }
            if writes > 0 && scenario == "corroboration-route-switch" { window["identityCorroboration"] = "window-number" }
            binds += 1
            let root = scenario == "root-swap" && binds > 2
                ? DriverNode(fake: trees[id] as! DriverObject, path: id + "/replacement") : bound.root
            boundRoots[id] = root
            return DriverBoundWindow(window: window, root: root, menu: bound.menu)
        }
        backend.semantic = DriverSemanticAccess(attributes: { node, names, request in
            let i = index(node), isField = node.path.hasSuffix("/0/0")
            var attrs = try node.attributes(names, request: request, strict: true)
            if names.contains("AXRole"), scenario == "secure-ancestor", node.path.split(separator: "/").count == 2 { attrs["AXSubrole"] = "AXSecureTextField" }
            if names.contains("AXRole"), scenario.hasSuffix("-web"), node.path.split(separator: "/").count == 2 { attrs["AXRole"] = "AXWebArea" }
            if names.contains("AXRole"), scenario == "same-toolbar", node.path.split(separator: "/").count == 2 { attrs["AXRole"] = "AXToolbar" }
            if isField && (["secure-b", "secure-after"].contains(scenario) && i == 1 && (scenario != "secure-after" || writes > 0) || scenario == "secure-a" && i == 0) { attrs["AXSubrole"] = "AXSecureTextField" }
            if (scenario == "unknown-role" || scenario == "unknown-after" && writes > 0) && isField && i == 1 { attrs.removeValue(forKey: "AXRole") }
            if names.contains("AXDocument") { attrs["AXDocument"] = scenario == "shared-document" ? "file:///fixture/shared.txt" : "" }
            for name in names where ["AXValue", "AXSelectedText", "AXSelectedTextRange"].contains(name) {
                events.append("read-\(i)-\(name)"); reads += 1
                if scenario == "source-value-unavailable" && i == 0 && name == "AXValue" ||
                    scenario == "target-value-unavailable" && i == 1 && name == "AXValue" {
                    throw DriverFault("AX_UNAVAILABLE")
                }
                if scenario == "timeout-insert" && writes > 0 { throw DriverFault("AX_TIMEOUT") }
                // Review 5, Sonnet 1: the final verification's value read fails once (not
                // terminal) after both edits; the later recovery read shows the result.
                if scenario == "same-final-flicker" && writes == 2 && i == 0 && name == "AXValue" {
                    lateReads += 1; if lateReads == 2 { throw DriverFault("AX_UNAVAILABLE") }
                }
                if name == "AXValue" {
                    // The second value read after the first edit is the next edit's pre-range check.
                    if scenario == "same-late-drift" && writes == 1 { lateReads += 1; if lateReads == 2 { values[i] += " app" } }
                    if scenario == "source-before" && i == 0 && reads >= 4 && writes == 0 { values[0] = "person edit" }
                    if scenario == "b-edit" && writes == 1 && i == 1 { values[1] += "person edit" }
                    if scenario == "final-wrong" && writes == 2 && i == 1 { values[1] = target }
                    // The second value read after the last write is the final verification.
                    if scenario == "same-final-wrong" && writes == 2 { lateReads += 1; if lateReads == 2 { values[0] = original } }
                    if scenario == "shared-no-document" && writes == 1 && i == 0 && !sourceChanged { values[0] += " mirror"; sourceChanged = true }
                    attrs[name] = values[i]
                    if scenario.hasPrefix("late-insert") && writes == 1 && i == 1 {
                        lateReads += 1; if lateReads < 10 { attrs[name] = target }
                    }
                    // A page that shows a write late, or can't be read after it.
                    if scenario == "unreadable-web" && writes == 2 { throw DriverFault("AX_UNAVAILABLE") }
                    if scenario == "slow-web" && writes == 2 { lateReads += 1; if lateReads < 3 { attrs[name] = i == 0 ? original : target } }
                } else if name == "AXSelectedTextRange" {
                    selectionReads += 1
                    attrs[name] = (scenario == "selection-before" && i == 0 && selectionReads > 1 && writes == 0 || scenario == "selection-after" && writes == 1 && i == 0 ||
                        scenario == "selection-transient" && i == 0 && writes == 1 && insertChecks == 1 ||
                        scenario == "same-preselect-drift" && selectionReads >= 2 && sets == 0)
                      ? [0, 1] : [ranges[i].location, ranges[i].length]
                } else { attrs[name] = (values[i] as NSString).substring(with: ranges[i]) }
            }
            return attrs
        }, isSettable: { _, _, _ in true }, set: { node, name, value, _ in try apply(node, name, value) }, actionNames: { _, _ in fatalError("no actions") }, secondaryActions: { _, _ in fatalError("no actions") },
        perform: { _, _, _ in fatalError("no actions") }, parent: { node, _ in
            let parts = node.path.split(separator: "/").map(String.init).filter { $0 != "replacement" }
            guard parts.count > 1 else { return nil }
            let id = parts[0]; var current = boundRoots[id] ?? DriverNode(fake: trees[id] as! DriverObject, path: id)
            if scenario == "wrong-ancestor" { return DriverNode(fake: trees[bid] as! DriverObject, path: bid) }
            for part in parts.dropFirst().dropLast() { current = try current.children(request, limit: 256).0[Int(part)!] }
            return current
        }, children: { try $0.children($1, limit: 256).0 }, focused: { bound, _ in
            if scenario == "source-unfocused" { return nil }
            let root = ["same-field", "focus-in-b"].contains(scenario) ? DriverNode(fake: trees[bid] as! DriverObject, path: bid) : bound.root
            return try root.children(request, limit: 256).0[0].children(request, limit: 256).0[0]
        })
        backend.query = { node, name, argument, _ in
            let i = index(node), text = values[i] as NSString
            if name == "AXLineForIndex" {
                let end = (argument as! NSNumber).intValue
                // UTF-16 units, as AX counts: a CRLF's LF is a line end too.
                return NSNumber(value: text.substring(to: min(end, text.length)).utf16.filter { $0 == 10 }.count)
            }
            if name == "AXRangeForLine" {
                let n = (argument as! NSNumber).intValue
                var start = 0
                for _ in 0..<n {
                    let next = text.range(of: "\n", options: .literal, range: NSRange(location: start, length: text.length - start))
                    if next.location == NSNotFound { throw DriverFault("ACTION_UNSUPPORTED") }; start = next.location + 1
                }
                let next = text.range(of: "\n", options: .literal, range: NSRange(location: start, length: text.length - start))
                let end = next.location == NSNotFound ? text.length : next.location + 1
                var range = CFRange(location: start, length: end - start)
                return AXValueCreate(.cfRange, &range)!
            }
            fatalError("unexpected query")
        }
        backend.stop = stop
        let countWatch = DriverClipboardWatch(count: {
            clipChecks += 1
            if scenario == "desktop-clipboard" && clipChecks > 1 {
                core.inventory.fixture?["spaceRevision"] = 17
                return 11
            }
            return scenario == "clipboard-before" && clipChecks > 1 || scenario == "clipboard-cut" && writes == 1 || scenario == "clipboard-after" && writes == 2 ? 11 : 10
        })
        request.watchClipboard(countWatch)
        var gatePosts: [DriverObject] = []
        backend.gate = { intent in
            guard case let .textMove(plan) = intent else { throw DriverFault("DRIVER_INTERNAL") }
            if scenario == "desktop-unhealthy" {
                core.inventory.fixture?["spaceRevision"] = 17
                throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true)
            }
            let field = index(plan.field)
            let step: String
            switch plan.step {
            case let .selectRange(range), let .reselect(range):
                step = plan.stage == .reselect ? "reselect" : "range"
                try apply(plan.field, kAXSelectedTextRangeAttribute, [range.location, range.length])
            case let .replace(text):
                step = "text"
                try apply(plan.field, kAXSelectedTextAttribute, text)
            }
            gatePosts.append(["field": field, "step": step, "stage": String(describing: plan.stage)])
            return nil
        }
        func executeMove() -> DriverObject {
            let transaction: DriverObject
            GXW1_INVOKE
            return transaction
        }
        let runtime = DriverRuntime(core: core, nonce: String(repeating: "a", count: 64), clipboardCount: { 10 })
        let envelope: DriverObject
        if scenario.hasPrefix("desktop-") {
            runtime.register(method: "localTool") { _, _ in request.watchClipboard(countWatch); return executeMove() }
            do { envelope = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
            catch let fault as DriverFault { envelope = runtime.replyEnvelope(request, error: fault) }
        } else { envelope = runtime.replyEnvelope(request, result: executeMove()) }
        let result = envelope["result"] as? DriverObject ?? ["ok": false, "error": "fixture envelope failed"]
        let out: DriverObject = ["fault": envelope["error"] ?? NSNull(), "bounds": boundsRanges, "result": result, "writes": writes, "sets": sets, "reads": reads, "posts": posts, "gate": gatePosts, "holds": 0,
            "value": row["revealValue"] as? Bool == true ? values[0] : NSNull(),
            "clipboardChecks": clipChecks, "events": events, "sourceUnchanged": values[0] == original, "destinationUnchanged": values[1] == target,
            "sourceHasMoved": values[0].contains(moved), "destinationHasMoved": values[1].contains(moved)]
        let bytes = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
        print(String(data: bytes, encoding: .utf8)!)
    } catch { print("{\"fixtureError\":true}") }
}
