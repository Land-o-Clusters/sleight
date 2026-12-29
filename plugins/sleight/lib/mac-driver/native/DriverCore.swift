import Foundation
import AppKit
import ApplicationServices

final class DriverCore {
    let inventory: DriverInventory
    let localTools = DriverLocalTools()
    // Fixture inventory only (probeDialogs ignores it otherwise): the full window check reports a dialog.
    var probeForceDialog = false
    #if SLEIGHT_DRIVER_FIXTURES
    // Native fixtures: the input ticket probe's focused window, and a step run while its full window check scans.
    var probeFocusOverride: Int?
    var probeScanHook: (() -> Void)?
    #endif
    let session: DriverSession
    let person: DriverPerson
    let geometry = DriverGeometryBank()
    let sheets = DriverSheetBank()
    let menuInspection = DriverCompoundMenuInspection()
    var requestedMenuTitles: [String] = []
    var maps: [String: DriverReadMap] = [:]
    // A failed walk or a Space change invalidates input, but surviving objects can keep their numbers.
    var rowBooks: [String: (read: Int, start: String, root: DriverNode, addresses: DriverRowAddresses)] = [:]
    var nextRowAddress = 0
    // Keep the same window on ordinary walks after a secure field, even if its map expires.
    var secureRowWindows = Set<String>()
    var live: DriverLiveState?
    // chromium2: which processes ship Chromium, and the windows whose wait for a page has already run out (DriverPage).
    var chromiumProcesses: [String: Bool] = [:]
    var pagelessWindows: [String: DriverNode] = [:]
    var liveObserver: ((DriverBoundWindow, DriverLiveSignal) -> DriverReadObservation?)?
    var liveSchedule: ((DriverLiveSignal, Double) -> Void)?
    private var liveAction: Int?
    // gwalk1b: per-window facts kept between walks (DriverWalkFacts.swift).
    let walks = DriverWalkStore()
    // gshown1: each window's AX root when this helper first bound it, by window number and process start, and the keys
    // whose later binding found another root (a window that replaced it at the same number). select_window's reuse
    // proof reads both. Past the cap no new window gets a record, so it can't be reused (fail closed).
    var firstRoots: [String: DriverNode] = [:]
    var replacedRoots = Set<String>()
    var lastRoots: [String: DriverNode] = [:]
    // gshown1 (review round 2, Astra 1): this helper process, in every read, so the parent never carries evidence or a
    // root generation across a restart.
    let incarnation = UUID().uuidString
    var rootGenerations: [String: Int] = [:]
    var fixtureRootBinds = 0
    let inputReadIncarnation = UUID()
    // Bounded history for the image/read actually delivered by the parent.
    // Before-action walks replace maps, never these immutable frame snapshots.
    var coordinateMaps: [Int: DriverReadMap] = [:]
    var keyboardBaselineFailures: [Int: String] = [:]
    var keyboardCommand: DriverKeyboardCommand?
    var keyboardBaselines: [Int: DriverKeyboardBaseline] = [:]
    var keyboardCompletions: [String: DriverKeyboardCompletion] = [:]
    var keyboardAncestorAccess: DriverTextAccess = .system
    var keyboardTargetSnapshot: ((Int32, String, Double, CFTypeRef?) throws -> DriverKeyboardTarget)?
    var windowBaseline: DriverBrowserWindowBaseline?
    var dialogWatches: [Int: DriverDialogWatch] = [:]
    var lastInputs = [Int: DriverLastInput]()
    var popupPress: (pid: Int, start: String, window: String, sequence: UInt64, read: Int?)?
    var lastClick: (window: String, point: CGPoint, at: Double)?
    var nextRead = 0
    var observeRead: ((DriverBoundWindow) -> DriverReadObservation?)?; let textRecovery = DriverTextRecovery()
    init(fixture: DriverObject? = nil, personProviders: DriverPersonProviders? = nil, sessionProviders: DriverSessionProviders? = nil) {
        inventory = DriverInventory(fixture: fixture)
        if fixture == nil { keyboardTargetSnapshot = { try DriverKeyboardTarget.baseline($0, windowID: $1, budget: $2, root: $3) } }
        person = DriverPerson(providers: personProviders ?? (fixture == nil ? .system : .fixture))
        if let fixture = fixture {
            session = DriverSession(providers: sessionProviders ?? DriverSessionProviders(
                dictionary: { fixture["session"] as? DriverObject ?? ["kCGSSessionOnConsoleKey": true,
                    "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false] },
                acquireSleep: { 1 }, releaseSleep: { _ in 0 }))
        } else {
            session = DriverSession()
        }
    }
    func health() -> DriverObject {
        var result: DriverObject = ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "healthy": true,
         "accessibility": inventory.fixture != nil ? true : AXIsProcessTrusted(),
         "screenRecording": inventory.fixture != nil ? false : CGPreflightScreenCaptureAccess()]
        result["inputWitness"] = person.witnessHealth; result["hostApp"] = grantHostName()
        result.merge(session.sample().health) { _, new in new }; return result
    }
    var rowEditorApp: DriverRowAppAccess?
    private var publishedTextReadEpochs: [Int: DriverPublishedTextEpoch] = [:]
}
struct DriverBrowserWindowBaseline {
    let opener: String
    let pid: Int
    let processStart: String
    let windows: [String: Bool]
    let epoch: UInt64?
    var posted = 0
    var lastPost: Double? = nil
    var reported = Set<String>()
    var clickOrKey = false
}
func driverIsDialog(_ attrs: DriverObject) -> Bool {
    let role = attrs[kAXRoleAttribute] as? String ?? "", subrole = attrs[kAXSubroleAttribute] as? String ?? ""
    return role == "AXSheet" || (driverBoolean(attrs["AXModal"]) ??
        (["AXDialog", "AXSystemDialog"].contains(subrole) || ["AXDialog", "AXAlert"].contains(role)))
}

// The dialogs of a process since Claude's first input to it. It holds what each window is, never what Claude was told.
struct DriverDialogWatch {
    let start: String
    var known: Set<String>
    var kinds: [String: DriverObject] = [:]
    var hosted: [String: DriverSettleNodeKey] = [:]
    // Retry incomplete samples for ten seconds, then only when the AX list or CG frame changes.
    var untold: [String: (list: Set<DriverSettleNodeKey>, bounds: CGRect?, since: Double, last: Double)] = [:]
    var listed = false
}
extension DriverCore {
    func beginDialogWatch(_ request: DriverRequest) {
        guard let id = request.params["windowId"] as? String, let start = request.params["processStart"] as? String,
              let window = maps[id]?.actionWindow?.window, window["processStart"] as? String == start,
              let pid = driverInteger(window["pid"]), dialogWatches[pid]?.start != start,
              let shown = inventory.shownWindows(pid: pid, start: start) else { return }
        dialogWatches[pid] = DriverDialogWatch(start: start, known: Set(shown.compactMap { $0["windowId"] as? String }))
    }
    // A late alert can block input to other windows. Once all windows are known, this takes one CG list.
    func reportOpenDialogs(_ request: DriverRequest, result: inout DriverObject, stop: DriverUserStop? = nil) {
        // Share the AX budget across all binds, leave 100 ms for the reply and try the least recent windows first.
        let now = ProcessInfo.processInfo.systemUptime
        let end = min(now + 0.1, request.deadline - 0.1, request.walkDeadline ?? .infinity)
        guard now < end, !request.stopRequested, let window = result["window"] as? DriverObject, let pid = driverInteger(window["pid"]),
              let start = window["processStart"] as? String, var watch = dialogWatches[pid], watch.start == start,
              let shown = inventory.shownWindows(pid: pid, start: start, snapshot: request.windowObservation) else { return }
        let rows = Dictionary(shown.compactMap { row in (row["windowId"] as? String).map { ($0, row) } }, uniquingKeysWith: { first, _ in first })
        watch.known.formIntersection(rows.keys)
        watch.kinds = watch.kinds.filter { rows[$0.key] != nil }
        watch.untold = watch.untold.filter { rows[$0.key] != nil }
        watch.hosted = watch.hosted.filter { rows[$0.key]?["dialogCandidate"] != nil }
        var new = rows.filter { !watch.known.contains($0.key) }
        let scan = DriverRequest(copying: request, method: "dialogScan", params: [:])
        scan.walkDeadline = end
        if !new.isEmpty || !watch.hosted.isEmpty, let nodes = try? probeWindows(nil, pid: pid, request: scan) {
            let list = Set(nodes.map(DriverSettleNodeKey.init))
            // An ordered-out CG row can outlive its AX window.
            for (id, root) in watch.hosted where !list.contains(root) {
                watch.hosted[id] = nil; watch.known.remove(id); watch.kinds[id] = nil; new[id] = rows[id]
            }
            var hosts = Set<String>()
            for (id, listed) in new.sorted(by: { (watch.untold[$0.key]?.last ?? 0) < (watch.untold[$1.key]?.last ?? 0) }) {
                guard ProcessInfo.processInfo.systemUptime < end else { break }
                let bounds = driverRect(listed["bounds"]), prior = watch.untold[id]
                let since = prior?.list == list && prior?.bounds == bounds ? prior?.since ?? now : now
                if now - since >= 10 { continue }
                watch.untold[id] = (list, bounds, since, now)
                let row = listed.merging(window.filter { ["bundleId", "app"].contains($0.key) }) { _, own in own }
                guard let bound = try? identifyWindow(row, request: scan, retained: nil),
                      driverBoolean(bound.window["onScreen"]) == true, bound.window["identityCorroboration"] as? String != "pid-near",
                      let attrs = try? bound.root.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: scan, strict: true),
                      let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty else { continue }
                let dialog = driverIsDialog(attrs)
                guard dialog || driverBoolean(attrs["AXModal"]) != nil && !(attrs[kAXSubroleAttribute] as? String ?? "").isEmpty else { continue }
                let root = DriverSettleNodeKey(node: bound.root)
                if let host = (bound.window["dialogHost"] as? DriverObject)?["windowId"] as? String {
                    hosts.insert(host)
                    if list.contains(root) { watch.hosted[id] = root }
                }
                watch.untold[id] = nil
                watch.known.insert(id)
                if dialog { watch.kinds[id] = ["windowId": id, "title": String(driverClean(bound.window["title"]).prefix(256))] }
            }
            for host in hosts where rows[host] != nil {
                watch.untold[host] = nil; watch.kinds[host] = nil; watch.known.insert(host)
            }
        }
        let open = watch.kinds.keys.sorted().compactMap { watch.kinds[$0] }
        watch.listed = watch.listed || !open.isEmpty
        dialogWatches[pid] = watch
        // An empty list says that the ones before it are gone.
        if watch.listed { result["openDialogs"] = open }
        guard let pending = request.unresolvedDialogs, let stop else { return }
        var pairs = pending.hosts.filter { !watch.known.contains($0.key) }
        guard !pairs.isEmpty else { return }

        // Only the first read after input consumes the baseline. Retry the same
        // inner/shell IDs with normal identity checks, sharing one deadline.
        let began = ProcessInfo.processInfo.systemUptime
        let until = min(began + 0.6, request.deadline - 0.1, request.walkDeadline ?? .infinity)
        var tries = 0, reason = "limit"
        defer {
            if DriverPersonProofTrace.enabled {
                driverInputDiagnostic(["event": "dialog-wait", "version": 1, "call": request.id,
                    "tries": tries, "ms": (ProcessInfo.processInfo.systemUptime - began) * 1000, "end": reason])
            }
        }
        let previous = scan.stopCheck
        scan.stopCheck = { [person] in
            try previous?()
            if stop.stopped { throw CancellationError() } // Screenshots have no scoped Stop ticket.
            if person.browserWindowEpoch() != pending.epoch { throw DriverPersonPause("input") }
        }
        scan.walkDeadline = until
        while ProcessInfo.processInfo.systemUptime + 0.05 < until {
            do { try scan.pause(0.05) }
            catch is DriverPersonPause { reason = "person"; return }
            catch { reason = "stop"; return }
            tries += 1
            guard let fresh = inventory.shownWindows(pid: pid, start: start, hosted: true) else { reason = "unavailable"; return }
            pairs = pairs.filter { id, host in fresh.contains {
                $0["windowId"] as? String == id && ($0["dialogCandidate"] as? DriverObject)?["windowId"] as? String == host
            } }
            scan.windowObservation = fresh
            reportOpenDialogs(scan, result: &result)
            guard !pairs.isEmpty else { reason = "gone"; return }
            pairs = pairs.filter { dialogWatches[pid]?.known.contains($0.key) != true }
            if pairs.isEmpty { reason = "identified"; return }
        }
    }
    func beginBrowserWindowObservation(_ request: DriverRequest) {
        windowBaseline = nil
        if request.isAction { DriverRecord.shared.address.clearBeforeInput() }
        guard ["click", "doubleClick", "rightClick", "pressKey", "typeText", "setValue"].contains(request.operation),
              let id = request.params["windowId"] as? String, let start = request.params["processStart"] as? String else { return }
        let epoch = person.browserWindowEpoch()
        guard let capture = inventory.browserWindowSnapshot(id, start: start) else { return }
        windowBaseline = DriverBrowserWindowBaseline(opener: id, pid: capture.pid, processStart: start,
            windows: capture.windows, epoch: epoch == person.browserWindowEpoch() ? epoch : nil,
            clickOrKey: ["click", "doubleClick", "rightClick", "pressKey"].contains(request.operation))
    }
    func recordBrowserWindowPosts(_ request: DriverRequest) {
        guard !request.stopRequested, let receipt = request.browserPostReceipt else {
            windowBaseline = nil
            return
        }
        windowBaseline?.posted = receipt.count
        windowBaseline?.lastPost = receipt.last
    }

    static func browserTabCount(_ map: DriverReadMap?) -> Int? {
        guard let map = map, !map.truncated else { return nil }
        let groups = map.elements.values.filter { $0.role == "AXTabGroup" }
        let counts = groups.compactMap { group -> Int? in
            let children = map.elements.values.filter { $0.parent?.same(group.node) == true }
            let tabs = children.filter { ["AXTab", "AXRadioButton"].contains($0.role) }
            if !tabs.isEmpty { return tabs.count }
            // Some browsers hide the tab bar at one tab. The retained group
            // must show one content branch with a listed web area beneath it.
            guard children.count == 1, children[0].role == "AXGroup" else { return nil }
            let web = map.elements.values.contains { row in
                guard row.role == "AXWebArea" else { return false }
                var parent = row.parent
                for _ in 0..<64 {
                    if parent?.same(children[0].node) == true { return true }
                    guard let ancestor = parent else { return false }
                    parent = map.elements.values.first(where: { $0.node.same(ancestor) })?.parent
                }
                return false
            }
            return web ? 1 : nil
        }
        return counts.count == 1 ? counts.first : nil
    }

    // Post-settle and one subsequent read may add an advisory observation.
    // That read consumes the baseline even when there is nothing to report.
    func observeNewWindows(_ request: DriverRequest, result: inout DriverObject, sinceLastAction: Bool) {
        guard var before = windowBaseline, let postedAt = before.lastPost, before.posted > 0 else { return }
        let operation = ["pressKey": 3, "typeText": 4, "setValue": 2, "click": 7, "doubleClick": 8, "rightClick": 9][request.operation] ?? 0
        let now = ProcessInfo.processInfo.systemUptime
        guard !request.stopRequested, now - postedAt <= 5 else { windowBaseline = nil; return }
        let window = result["window"] as? DriverObject ?? [:]
        guard driverInteger(window["pid"]) == before.pid, window["processStart"] as? String == before.processStart else { return }
        if sinceLastAction { windowBaseline = nil }
        var candidates = [(id: String, title: String, shownAgain: Bool)](), hosts = Set<String>()
        let changeTime = ProcessInfo.processInfo.systemUptime
        do {
            try request.check()
            if request.windowObservation == nil {
                _ = inventory.state()
                request.windowObservation = inventory.lastWindows
            }
            guard let rows = inventory.shownWindows(pid: before.pid, start: before.processStart, snapshot: request.windowObservation) else { return }
            let scan = DriverRequest(copying: request, method: "dialogScan", params: [:])
            for row in rows {
                guard let id = row["windowId"] as? String, validWindowID(id), before.windows[id] != true,
                      !candidates.contains(where: { $0.id == id }) else { continue }
                guard let bound = try? identifyWindow(row, request: scan, retained: nil),
                      driverInteger(bound.window["pid"]) == before.pid, bound.window["processStart"] as? String == before.processStart,
                      driverBoolean(bound.window["onScreen"]) == true else {
                    if sinceLastAction, before.clickOrKey, before.windows[id] == nil, !before.reported.contains(id),
                       let epoch = before.epoch, let host = (row["dialogCandidate"] as? DriverObject)?["windowId"] as? String {
                        if request.unresolvedDialogs == nil { request.unresolvedDialogs = (epoch, [:]) }
                        request.unresolvedDialogs?.hosts[id] = host
                    }
                    continue
                }
                // Finder lists its in-place rename field in AXWindows. Count only window roles
                // before deciding whether a single new window can be attributed to the input.
                guard let attrs = try? bound.root.attributes([kAXRoleAttribute], request: request),
                      let role = attrs[kAXRoleAttribute] as? String,
                      ["AXWindow", "AXSheet", "AXDialog", "AXPopover", "AXAlert"].contains(role) else { continue }
                if let host = (bound.window["dialogHost"] as? DriverObject)?["windowId"] as? String { hosts.insert(host) }
                candidates.append((id, String(driverClean(bound.window["title"]).prefix(256)), before.windows[id] != nil))
            }
            candidates.removeAll { hosts.contains($0.id) }
        } catch { return }
        let untouched = before.epoch != nil && before.epoch == person.browserWindowEpoch()
        let uniqueNew = candidates.filter { !$0.shownAgain }.count == 1
        let elapsed = max(0, changeTime - postedAt) * 1000
        var notices = [DriverObject]()
        for candidate in candidates where before.reported.insert(candidate.id).inserted {
            notices.append(["windowId": candidate.id, "title": candidate.title, "afterMs": Int(elapsed.rounded()),
                "attributed": untouched && uniqueNew && !candidate.shownAgain, "shownAgain": candidate.shownAgain])
        }
        if !sinceLastAction { windowBaseline = before }
        if !notices.isEmpty {
            result["newWindows"] = notices
            result["newWindowsSinceLastAction"] = sinceLastAction
        }
        if operation != 0 {
            for id in notices.isEmpty ? [0] : notices.prefix(8).compactMap({ ($0["windowId"] as? String).flatMap(Int.init) }) {
                driverInputDiagnostic(["event": "browser-input-window", "version": 1, "call": request.id,
                    "operation": operation, "posted": before.posted, "windowId": id, "afterMs": elapsed])
            }
        }
    }

    func checkActionProcess(_ bound: DriverBoundWindow, request: DriverRequest) throws {
        try request.check()
        guard let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)), pid > 0,
              let start = request.params["processStart"] as? String, bound.window["processStart"] as? String == start else {
            throw request.invalidParams("processStart")
        }
        try inventory.checkProcess(pid, start: start)
        request.noteInputTarget(pid)
        if request.isAction, liveAction != request.id {
            liveAction = request.id
            observeLive(bound, request: request)?.begin()
        }
    }
}

extension DriverCore {
    // The live menu item a modified chord matches, and the title of its
    // menu-bar item. AppKit highlights that title while it dispatches the key
    // equivalent; the parent treats only that title as Glide's own (GKS1B).
    func keyboardMenuEquivalent(_ args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                                bound: DriverBoundWindow, pid: Int32, request: DriverRequest,
                                onRefusal: ((String) -> Void)? = nil) throws -> DriverKeyboardMenuMatch? {
        guard let menu = bound.menu else { return nil }
        return try Self.findAppCommand(menu, args: args, layout: layout, pid: pid, request: request,
                                       requireComplete: false, onRefusal: onRefusal)
    }

    // gopen5 (Astra, clipboard core): a tagged browser chord resolves its live
    // menu equivalent like any app command. The walk must be complete, so an
    // earlier branch it could not read refuses instead of being skipped, and a
    // clipboard match throws its refusal from appCommandMatches. An unread menu
    // bar proves nothing, so it refuses too (gopen5, Sonnet 2).
    func keyboardOpenCommandMatch(_ args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                                  bound: DriverBoundWindow, pid: Int32, request: DriverRequest,
                                  before deadline: Double? = nil) throws -> DriverKeyboardMenuMatch? {
        var incomplete = bound.menu == nil, match: DriverKeyboardMenuMatch?, reason = bound.menu == nil ? "noMenuBar" : ""
        let began = ProcessInfo.processInfo.systemUptime
        if let menu = bound.menu {
            // The walk has its own 0.6 s window, bounded by the request deadline and the caller's. A walk budget an
            // earlier read already spent would make every menu read fail and refuse the chord (gopen5 live, 5/5).
            let spent = request.walkDeadline
            request.walkDeadline = nil
            defer { request.walkDeadline = spent }
            match = try Self.findAppCommand(menu, args: args, layout: layout, pid: pid, request: request,
                                            requireComplete: true, before: deadline, onRefusal: { incomplete = true; reason = $0 })
        }
        driverInputDiagnostic(["event": "open-menu-walk", "version": 1, "call": request.id, "complete": !incomplete,
            "matched": match != nil, "reason": reason, "ms": (ProcessInfo.processInfo.systemUptime - began) * 1000,
            "walkLeftMs": request.walkDeadline.map { ($0 - began) * 1000 } ?? -1])
        if incomplete {
            var fault = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=keyboard-menu-equivalent", site: .coreOpenCommandMenuIncomplete)
            fault.disposition["menuWalk"] = reason.isEmpty ? "incomplete" : reason
            throw fault
        }
        return match
    }

    private static let commandMenuKeys = DriverKeyboard.clipboardMenuAttributes + [kAXMenuItemCmdGlyphAttribute, kAXEnabledAttribute]

    private static func appCommandMatches(_ node: DriverNode, args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                                          pid: Int32, request: DriverRequest, before deadline: Double? = nil) throws -> Bool {
        guard node.pid() == pid else { return false }
        let attrs = try node.attributes(commandMenuKeys, request: request, strict: true, optionalErrors: [kAXDescriptionAttribute], before: deadline)
        let item = DriverKeyboardMenuItem(attributes: attrs, enabled: attrs[kAXEnabledAttribute]) { _, _ in }
        guard attrs[kAXRoleAttribute] as? String == "AXMenuItem", item.enabled, DriverKeyboard.matches(item, args: args, layout: layout) else { return false }
        try DriverKeyboard.refuseClipboardMenu(attrs, layout: layout)
        return true
    }

    // Resolve the normal key equivalent first. A same-key command earlier in
    // the menu must keep its original clipboard refusal or veto the open.
    func proveOpenSelectAll(_ args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                              bar: DriverNode, pid: Int32, request: DriverRequest, before deadline: Double,
                              onRefusal: ((String) -> Void)? = nil) throws -> Bool {
        guard let resolved = try Self.findAppCommand(bar, args: args, layout: layout, pid: pid, request: request,
                                                     requireComplete: true, before: deadline, onRefusal: onRefusal) else { return false }
        let attrs = try resolved.item.attributes([kAXTitleAttribute], request: request, strict: true, before: deadline)
        let title = driverClean(attrs[kAXTitleAttribute])
        return resolved.title?.caseInsensitiveCompare("Edit") == .orderedSame && title.caseInsensitiveCompare("Select All") == .orderedSame
    }

    private static func findAppCommand(_ menu: DriverNode, args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                                       pid: Int32, request: DriverRequest, requireComplete: Bool,
                                       before deadline: Double? = nil,
                                       onRefusal: ((String) -> Void)? = nil) throws -> DriverKeyboardMenuMatch? {
        enum IncompleteMenu: String, Error { case depthLimit, nodeLimit, unprovableBranch, truncatedChildren }
        func skip(_ reason: IncompleteMenu) throws -> DriverKeyboardMenuMatch? {
            if requireComplete { throw reason }
            return nil
        }
        let previousDeadline = request.walkDeadline
        let end = ProcessInfo.processInfo.systemUptime + 0.6
        request.walkDeadline = min(previousDeadline ?? end, deadline ?? end, end)
        defer { request.walkDeadline = previousDeadline }
        var visited = Set<DriverSettleNodeKey>()
        func walk(_ node: DriverNode, role: String, depth: Int, bar: DriverNode?) throws -> DriverKeyboardMenuMatch? {
            guard depth < 12 else { return try skip(.depthLimit) }
            guard visited.count < 768 else { return try skip(.nodeLimit) }
            guard node.pid() == pid,
                  visited.insert(DriverSettleNodeKey(node: node)).inserted else {
                return try skip(.unprovableBranch)
            }
            let keys = [kAXRoleAttribute, kAXChildrenAttribute] + (requireComplete ? [kAXSubroleAttribute] : [])
            let attrs = try node.attributes(keys, request: request, strict: true)
            guard attrs[kAXRoleAttribute] as? String == role else { return try skip(.unprovableBranch) }
            if requireComplete {
                let subrole = attrs[kAXSubroleAttribute] as? String
                guard attrs[kAXSubroleAttribute] == nil || subrole != nil,
                      !driverRoleIsSecure(role, subrole ?? "") else { return try skip(.unprovableBranch) }
            }
            let bar = role == "AXMenuBarItem" ? node : bar
            if role == "AXMenuItem", try appCommandMatches(node, args: args, layout: layout, pid: pid, request: request) {
                guard let bar = bar, bar.pid() == pid else { return nil }
                let title = driverClean(try bar.attributes([kAXTitleAttribute], request: request, strict: true)[kAXTitleAttribute])
                // gopen5 r2 (Sonnet A1): the item's own title too, so a later walk can tell another item in the same menu.
                let item = driverClean(try node.attributes([kAXTitleAttribute], request: request, strict: true)[kAXTitleAttribute])
                return DriverKeyboardMenuMatch(item: node, title: title.isEmpty || title.count > 128 ? nil : title,
                                               itemTitle: item.isEmpty || item.count > 128 ? nil : item)
            }
            let (children, cut) = try node.children(request, limit: 256, cached: attrs[kAXChildrenAttribute])
            if requireComplete && cut { throw IncompleteMenu.truncatedChildren }
            let childRole = role == "AXMenuBar" ? "AXMenuBarItem" : role == "AXMenu" ? "AXMenuItem" : "AXMenu"
            for (index, child) in children.enumerated() {
                // Match the tree reader's Apple menu identification.
                if role == "AXMenuBar", index == 0, child.pid() == pid {
                    let title = try child.attributes([kAXTitleAttribute], request: request, strict: true)
                    if ["", "Apple", ""].contains(driverClean(title[kAXTitleAttribute])) { continue }
                }
                if let item = try walk(child, role: childRole, depth: depth + 1, bar: bar) { return item }
            }
            return nil
        }
        do { return try walk(menu, role: "AXMenuBar", depth: 0, bar: nil) }
        catch let reason as IncompleteMenu { onRefusal?(reason.rawValue); return nil }
        catch let fault as DriverFault where !fault.unhealthy && ["AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) {
            onRefusal?(fault.code)
            return nil
        }
    }

}

struct DriverKeyboardMenuMatch {
    let item: DriverNode
    let title: String?
    var itemTitle: String? = nil
}

struct DriverKeyboardCommand {
    let token = UUID().uuidString
    let pid: Int32
    let start: String
    let windows: Set<String>
    let personSequence: UInt64
}

private struct DriverPublishedTextEpoch {
    let windowID: String
    let processStart: String
    let pid: Int
    let root: DriverNode
    let epoch: (person: UInt64, tap: UInt64?)
}

extension DriverCore {
    func recordPublishedRead(_ map: DriverReadMap, window: DriverObject, request: Int, result: inout DriverObject) {
        DriverRecord.shared.read(map, window: window, request: request, result: &result)
        guard let epoch = map.textInputEpoch,
              let id = window["windowId"] as? String, let pid = driverInteger(window["pid"]), pid > 0 else { return }
        // Admission replaces the current map. Keep only the read's recipient and input epoch.
        publishedTextReadEpochs[map.id] = DriverPublishedTextEpoch(windowID: id, processStart: map.processStart,
            pid: pid, root: map.root, epoch: epoch)
        if publishedTextReadEpochs.count > 128, let oldest = publishedTextReadEpochs.keys.min() {
            publishedTextReadEpochs.removeValue(forKey: oldest)
        }
    }

    enum TextEpochRoute: Int { case keyboard = 1, direct }

    func publishedTextEpoch(read: Int?, bound: DriverBoundWindow, request: DriverRequest,
                            route: TextEpochRoute) -> (person: UInt64, tap: UInt64?)? {
        enum Result: Int { case unavailable = 0, retained, wrongWindow, wrongProcess, wrongPID, wrongRoot }
        var result = Result.unavailable
        defer {
            driverInputDiagnostic(["event": "text-epoch-proof", "version": 1, "call": request.id,
                "route": route.rawValue, "read": read ?? 0, "admissionRead": driverInteger(request.params["readId"]) ?? 0,
                "result": result.rawValue])
        }
        guard let read = read, let retained = publishedTextReadEpochs[read] else { return nil }
        guard retained.windowID == bound.window["windowId"] as? String else { result = .wrongWindow; return nil }
        guard retained.processStart == bound.window["processStart"] as? String else { result = .wrongProcess; return nil }
        guard retained.pid == driverInteger(bound.window["pid"]) else { result = .wrongPID; return nil }
        guard retained.root.same(bound.root) else { result = .wrongRoot; return nil }
        result = .retained
        return retained.epoch
    }

    // The first parent is the relay, which may use another app's bundled Node.
    // A nested helper belongs to the outer app. Only the name leaves the driver.
    private func grantHostName() -> String? {
        let paths: [String]
        if let fixture = inventory.fixture {
            paths = fixture["hostPaths"] as? [String] ?? []
        } else {
            paths = driverHostProcessChain(getppid(), check: {})?.map(\.path) ?? []
        }
        for path in paths.dropFirst() where path.contains(".app/Contents/MacOS/") {
            guard let end = path.range(of: ".app/Contents/") else { continue }
            let name = (String(path[..<end.lowerBound]) as NSString).lastPathComponent
            if !name.isEmpty { return name }
        }
        return nil
    }
}
