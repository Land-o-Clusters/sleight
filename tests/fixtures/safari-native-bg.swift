// The real watched interval and restore code, with inert AX, clock and event providers.
let scenario = CommandLine.arguments[1]
var proxyRoleReads = 0, proxyProtectedQueries = 0
func watchedSafariChord() throws -> Bool {
    var active = false, pulse = false, time = 0.0, lateReads = 0, checks = 0
    let front: Int32 = scenario.hasPrefix("late-") ? 42 : 1
    let original = DriverFocusSnapshot(pid: front, processStart: "original", window: "window" as CFString)
    let focus = DriverFocusBelief(providers: DriverFocusProviders(
        heldModifiers: { 0 },
        snapshot: { _ in
            if pulse && active {
                if scenario == "active-missing" { throw DriverFault("AX_UNAVAILABLE") }
                if scenario == "active-owner" { return .init(pid: 91, processStart: "other", window: nil) }
                if scenario == "active-window" { return .init(pid: front, processStart: "original", window: "other" as CFString) }
            }
            return original
        }, belief: { _, _ in active }, makeEvent: { next in { _ in active = next } },
        now: { time }, pause: { time += $0 }, restore: { _, _, _ in false },
        frontmost: {
            lateReads += 1
            if scenario == "late-missing", lateReads == 1 { throw DriverFault("AX_UNAVAILABLE") }
            return .init(pid: scenario == "late-owner" ? 91 : front, processStart: "original", window: nil)
        }, personInputSince: { _ in false }, targetPersonWatch: true), trace: { _ in })
    let watch = DriverSafariOwnership(scenario == "missing-initial" ? nil : original)
    let result = try focus.run(pid: 42, background: false, realForeground: true, safari: watch,
        check: {}, identity: {}, cheapCheck: { if active && pulse { checks += 1 } },
        cleanupAfterInterval: true, keyInterval: true) { guardInput, _ in
            pulse = true
            try guardInput()
            pulse = false
            try guardInput()
            return ["keysDelivered": 1]
        }
    precondition(checks == 1 && !active)
    if front == 42 { precondition(lateReads > 0) }
    precondition(driverBoolean(result["focusChanged"]) == false)
    return watch.owner != nil
}

// Model the recorded single document, followed by the Start Page and
// two direct AXTabButton children. Fake keys distinguish identical AX rows.
extension DriverGate {
    static func replaySafariTab(onWrite: () -> Void = {}) throws -> Bool {
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "id": 1,
            "nonce": "fixture", "method": "appModals", "params": DriverObject(),
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: "fixture", previous: 0)
        let helper = UUID()
        let departure = DriverGateReadLineage(helper: helper, previous: nil, read: 1, sameRoot: false)
        let delivered = DriverGateReadLineage(helper: helper, previous: departure, read: 2, sameRoot: true)
        let fresh = DriverGateReadLineage(helper: helper, previous: delivered, read: 3, sameRoot: true)
        func map(_ stamp: DriverGateReadLineage) -> DriverReadMap {
            let before = stamp.read == 1, later = stamp.read == 3
            let title = before ? "Departure" : "Start Page"
            func facts(_ role: String, _ name: String, _ id: String, _ key: String) -> DriverObject {
                ["pid": 42, "key": key, "AXRole": role, "AXTitle": name, "AXIdentifier": id]
            }
            var window = facts("AXWindow", "Fixture — " + title, "SafariWindow?UUID=7", "root")
            window["AXSubrole"] = "AXStandardWindow"
            let root = DriverNode(fake: window, path: "window")
            var rows = [Int: DriverElement]()
            func add(_ number: Int, _ node: DriverNode, _ parent: DriverNode?, focused: Bool = false) {
                let info = node.fake!
                rows[number] = DriverElement(number: number, node: node, role: info["AXRole"] as! String,
                    identifier: info["AXIdentifier"] as! String, label: info["AXTitle"] as! String,
                    secure: false, root: root, secondary: [:], coordinateIdentity: driverCoordinateIdentity(info),
                    focused: focused, parent: parent, menuIdentity: driverCoordinateIdentity(info, attributes: driverMenuAttributes),
                    subrole: info["AXSubrole"] as? String ?? "")
            }
            add(0, root, nil)
            let group = DriverNode(fake: facts("AXTabGroup", "", "", "group"), path: "window/group")
            add(1, group, root)
            if before || scenario == "tab-homepage" {
                add(2, DriverNode(fake: facts("AXWebArea", title, "", "page"), path: "window/group/content"), group)
            } else {
                let page = DriverNode(fake: facts("AXList", "", "StartPageCollectionView",
                    later && scenario == "tab-replace-page" ? "other" : "page"), path: "window/group/content")
                add(2, page, group)
                let toolbar = DriverNode(fake: facts("AXToolbar", "", "", "bar"), path: "window/bar")
                add(3, toolbar, root)
                let field = DriverNode(fake: facts("AXTextField", "", "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD",
                    later && scenario == "tab-replace-field" ? "other" : "field"), path: "window/bar/field")
                add(4, field, toolbar, focused: scenario != "tab-unfocused")
                var prior = facts("AXRadioButton", scenario == "tab-prior-name" ? "Another" : "Departure",
                                  "TabBarTab?isActive=false", later && scenario == "tab-replace-prior" ? "other" : "prior")
                prior["AXValue"] = scenario == "tab-both-active" ? 1 : 0
                prior["AXSubrole"] = "AXTabButton"
                var active = facts("AXRadioButton", "Start Page", "TabBarTab?isActive=true",
                                   later && scenario == "tab-replace-selected" ? "other" : "selected")
                active["AXSubrole"] = "AXTabButton"
                active["AXValue"] = scenario == "tab-deselected" ? 0 : 1
                if scenario == "tab-secure" {
                    active["AXSubrole"] = "AXSecureTextField"
                    active["forbidReads"] = ["AXValue"]
                }
                var bar = facts("AXGroup", "", "TabBar?isSeparate=false", "strip")
                bar["children"] = scenario == "tab-extra" ? [prior, active, prior] : [prior, active]
                let strip = DriverNode(fake: bar, path: "window/strip")
                add(5, strip, root)
                add(6, DriverNode(fake: prior, path: "window/strip/0"), strip)
                add(7, DriverNode(fake: active, path: "window/strip/1"), strip)
            }
            return DriverReadMap(id: stamp.read, processStart: "1.2", root: root, elements: rows,
                                 truncated: false, subtreesComplete: true, inputLineage: stamp)
        }
        let before = map(departure), after = map(delivered), current = map(fresh)
        let bound = DriverBoundWindow(window: ["bundleId": "com.apple.Safari", "processStart": "1.2"], root: before.root, menu: nil)
        var receipt: DriverObject = ["readId": 2, "keysDelivered": 1, "personTookOver": false, "keyboardCommand": "menu"]
        if scenario == "tab-person" { receipt["personTookOver"] = true }
        if scenario == "tab-owner" { receipt["focusChanged"] = true }
        if scenario == "tab-wrong-read" { receipt["readId"] = 1 }
        if scenario == "tab-extra-window" { receipt["newWindows"] = [["windowId": "8"]] }
        if scenario == "tab-missing-count" { receipt["keysDelivered"] = nil }
        let now = ProcessInfo.processInfo.systemUptime
        guard let tab = SafariTab.capture(before, after, bound: bound, receipt: receipt, now: now),
              tab.matches(current, bound: bound) else { return false }
        if scenario == "tab-clock" { GateReplayClock.stall(Int(CommandLine.arguments[4])!) }
        guard try tab.live(current, pid: 42, request: request, before: now + 0.1) else { return false }
        func advance(_ phase: String) {
            if scenario == "tab-clock", CommandLine.arguments[2] == phase {
                GateReplayClock.wait(Double(CommandLine.arguments[3])! / 1000)
            }
        }
        let process = DriverGateHoldBank.Process(pid: 42, start: "1.2")
        let keyboard = DriverGateOpenKeyboard(counts: [10: 1], tap: .init(sequence: 1, lossGeneration: 0))
        let checkpoint = OpenLocationCheckpoint(token: UUID(), window: "7", process: process, root: before.root,
            keyboard: keyboard, pointer: [1: 0], epoch: (1, 1), stopRevision: 1)
        let write = SafariHandoff(checkpoint: checkpoint, tab: tab, keyboard: tab.delivered,
                                  admission: fresh, typed: nil, expires: tab.expires)
        do {
            let lost = DriverGateOpenKeyboard(counts: keyboard.counts, tap: .init(sequence: 1, lossGeneration: 1))
            try write.checkContinuity(stop: scenario == "tab-stop" ? 2 : 1, moved: scenario == "tab-launch",
                                      keys: scenario == "tab-tap-lost" ? lost : scenario == "tab-tap-missing" ? nil : keyboard,
                                      pointer: scenario == "tab-pointer" ? [1: 1] : checkpoint.pointer,
                                      epoch: scenario == "tab-epoch" ? (2, 1) : checkpoint.epoch)
        } catch let fault as DriverFault {
            precondition(fault.code == (scenario == "tab-stop" ? "USER_STOPPED" : scenario == "tab-launch" ? "TARGET_CHANGED" : "PERSON_TOOK_OVER"))
            return false
        }
        let url = "https://example.test/café"
        let submitRead = DriverGateReadLineage(helper: helper, previous: fresh, read: 4, sameRoot: true)
        func action(_ method: String, _ arg: String, _ read: DriverGateReadLineage, _ basis: DriverGateReadLineage) throws -> DriverRequest {
            var params: DriverObject = ["windowId": "7", "processStart": "1.2", "args": [arg],
                                        "readId": read.read, "keyboardReadId": basis.read]
            if scenario == "tab-menu-token" { params["keyboardCommand"] = "not-a-grant" }
            return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "id": read.read,
                "nonce": "fixture", "method": method, "params": params,
                "readLineages": ["input": read.token, "keyboard": basis.token],
                "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: "fixture", previous: 0)
        }
        let type = try action("typeText", url, fresh, scenario == "tab-write-rebased" ? fresh : delivered)
        safariPending = write
        advance("write")
        if scenario == "tab-veto-write" { discardSafariContinuation() }
        beginSafariAction(type)
        if scenario == "tab-veto-write" { precondition(checksSafariAction(type)) }
        guard safariPending == nil, checksSafariAction(type),
              let claimedWrite = safariClaim?.handoff,
              claimedWrite.accepts(type, map: current, bound: bound, process: process,
                            now: scenario == "tab-expired" ? tab.expires : GateReplayClock.now()) else { return false }
        onWrite()
        retire(type)
        var written: DriverObject = ["delivery": "sent-verified", "personTookOver": false,
                                     "charactersDelivered": url.unicodeScalars.count]
        if scenario == "tab-partial" { written["charactersDelivered"] = 1 }
        if scenario == "tab-unverified" { written["delivery"] = "sent-unverified" }
        if scenario == "tab-paused" { written["personPaused"] = true }
        if scenario == "tab-read-required" { written["requiresRead"] = true }
        guard let submit = write.afterWrite(url, posted: scenario == "tab-short-post" ? 1 : url.utf16.count,
                                             result: written, map: current, bound: bound, now: GateReplayClock.now()) else { return false }
        let key = try action("pressKey", "Return", submitRead, scenario == "tab-return-rebased" ? submitRead : fresh)
        safariPending = submit
        advance("return")
        if scenario == "tab-veto-return" { discardSafariContinuation() }
        beginSafariAction(key)
        if scenario == "tab-veto-return" { precondition(checksSafariAction(key)) }
        guard safariPending == nil, checksSafariAction(key),
              let claimedSubmit = safariClaim?.handoff,
              claimedSubmit.accepts(key, map: map(submitRead), bound: bound, process: process,
                             now: scenario == "tab-return-expired" ? submit.expires : GateReplayClock.now()) else { return false }
        retire(key)
        let snapshot = DriverTextSnapshot(element: (scenario == "tab-return-field" ? "other" : "field") as CFString,
            window: (scenario == "tab-return-root" ? "other" : "root") as CFString,
            value: scenario == "tab-return-value" ? url.decomposedStringWithCanonicalMapping : url, selection: nil)
        return submit.sameValue(snapshot, field: "field" as CFString, root: "root" as CFString)
    }
}
// Reproduce the third edge of the recorded Cmd+T. The old ticket reads the
// changing window with both keys held. The new route must still veto a bad
// window after release and may never use the release path for another down.
var releaseSamples = 0
func releaseResponse(_ budget: Double) throws {
    releaseSamples += 1
    precondition(releaseSamples == 1 && budget > 0 && budget <= 0.100)
    let latency = scenario == "release-timeout" ? 0.110 : 0.075
    if latency > budget {
        var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable4)
        fault.axError = AXError.cannotComplete.rawValue
        throw fault
    }
}
func sampleReleaseFocus() throws -> Bool {
    let originalPid: Int32 = 42
    let root: DriverObject = ["releaseProbe": true, "pid": 42]
    let bound = DriverBoundWindow(window: ["windowId": "7"], root: DriverNode(fake: root, path: "A"), menu: nil)
    let core = DriverCore(fixture: ["axFocusedWindow": 0, "axWindows": [root]])
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "id": 1,
        "nonce": "fixture", "method": "pressKey", "params": ["args": ["super+t"]],
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: "fixture", previous: 0)
    request.stopCheck = {}
    if scenario == "release-shortened" { request.walkDeadline = ProcessInfo.processInfo.systemUptime + 0.040 }
    return try {
        // SAMPLE_RELEASE_FOCUS
    }()
}
func replaySafariRelease() throws {
    var edges: [String] = []
    var focused = scenario == "release-focus" ? "B" : "A"
    let original = DriverFocusSnapshot(pid: 1, processStart: "original", window: "window" as CFString)
    let owner = DriverSafariOwnership(original)
    if scenario == "release-app" { owner.observe(.init(pid: 91, processStart: "other", window: nil)) }
    var typed = false
    let registry = DriverInputRelease(requireTicket: true)
    func check(_ kind: DriverPostKind) throws {
        let complete = edges == ["T-up", "Cmd-up"]
        edges.append("check")
        if !complete || focused != "A" || scenario == "release-sheet" { throw DriverInputTicket.sheetFault(posted: true) }
        if scenario == "release-secure" { throw DriverFault("SECURE_INPUT_ACTIVE") }
    }
    registry.arm(check, validating: check)
    if scenario != "release-no-hold" { try registry.retain("keyboard") { edges.append("cleanup") } }
    if scenario == "release-stop" { _ = registry.stop() }
    var plan = DriverKeyboard.stroke(17, ["meta"])
    if scenario == "release-next-down" { plan[3] = plan[0] }
    do {
        if scenario == "release-legacy" {
            try registry.runLegacyDispatch("keyboard", release: {}) { edges.append("T-up") }
        } else {
            let finished = try DriverKeyboard.finishSafariTab(plan, at: 2, registry: registry, watch: owner, focused: {
                if ["release-delayed", "release-timeout", "release-shortened"].contains(scenario) {
                    return try sampleReleaseFocus()
                }
                if scenario == "release-unreadable" { throw DriverFault("AX_UNAVAILABLE") }
                return focused == "A"
            }) { edge in
                edges.append(edge == 2 ? "T-up" : "Cmd-up")
                if edge == 2 { focused = "A"; owner.observe(original) }
                if scenario == "release-failed" { throw DriverFault("ACTION_UNCONFIRMED") }
            }
            edges.append(finished ? "done" : "ineligible")
            if finished { _ = try DriverGate.replaySafariTab { typed = true } }
        }
    } catch let fault as DriverFault {
        edges.append(fault.code)
        if fault.code == "TARGET_CHANGED" { edges.append(String(fault.diagnosticSite)) }
    }
    if ["release-delayed", "release-timeout", "release-shortened"].contains(scenario) { precondition(releaseSamples == 1) }
    print(edges.joined(separator: ","), registry.confirmed, typed ? "typed" : "no-write")
}
if scenario.hasPrefix("release-") { try replaySafariRelease() }
else if scenario == "tab-secure-proxy" { print(try DriverGate.replaySafariTab(), proxyRoleReads, proxyProtectedQueries) }
else if scenario == "tab-clock" {
    var wrote = false
    let accepted = try DriverGate.replaySafariTab { wrote = true }
    print(accepted, wrote)
}
else if scenario.hasPrefix("tab-") { print(try DriverGate.replaySafariTab()) }
else { print(try watchedSafariChord()) }
