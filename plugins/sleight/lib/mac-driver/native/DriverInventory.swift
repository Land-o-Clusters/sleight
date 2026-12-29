import AppKit
import ApplicationServices

// A successful CG row omits this optional key for off-screen windows. Preserve
// explicit null or malformed values so genuinely unreadable state fails closed.
func driverOnScreen(_ value: Any?) -> Any { value ?? false }

func driverStart(_ pid: pid_t) -> String? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
          info.pbi_start_tvsec > 0 else { return nil }
    return "\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)"
}

// Document, floating, modal-panel and utility-window levels. Menus, shields,
// popovers and desktop surfaces are not independently acquirable windows.
func driverWindowLayer(_ value: Any?) -> Bool {
    driverInteger(value).map(AppWindow.levels.contains) == true
}

extension CGRect {
    var driverBounds: DriverObject { ["x": minX, "y": minY, "width": width, "height": height] }
}

extension DriverInventory {
    static func windowList(_ options: CGWindowListOption) -> [DriverObject]? {
        CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [DriverObject]
    }
    static func appWindows(pid: Int? = nil, includeOffScreen: Bool = false, levels: Set<Int>? = nil,
                           rows: [DriverObject]? = nil, limit: Int = .max, candidates: Bool = false) -> [AppWindow]? {
        let scope: CGWindowListOption = includeOffScreen ? .optionAll : .optionOnScreenOnly
        guard let list = rows ?? windowList([scope, .excludeDesktopElements]), list.count <= limit else { return nil }
        let windows = AppWindow.parse(list, pid: pid, levels: levels, integer: driverInteger, boolean: driverBoolean)
        if includeOffScreen { return AppWindow.fold(windows) }
        func shown(_ row: AppWindow) -> Bool { row.onScreen || candidates && row.candidate != nil }
        if rows == nil, windows.contains(where: \.possibleShell) {
            return appWindows(pid: pid, includeOffScreen: true, levels: levels, limit: limit)?.filter(shown)
        }
        return (rows == nil ? windows : AppWindow.fold(windows)).filter(shown)
    }
}

final class DriverInventory {
    let fixture: DriverObject?
    private var didLaunch = false
    private var fixtureDiskReads = 0
    private var fixtureLaunchRestored = false
    private(set) var fixtureLaunchRestores = 0
    private(set) var fixtureLaunchDocuments: [String] = []
    private(set) lazy var appLaunch: DriverAppLaunch = {
        guard let fixture = fixture else { return DriverAppLaunch(.system) }
        let launch = fixture["backgroundLaunch"] as? DriverObject ?? [:]
        var providers = DriverAppLaunchProviders(
            disk: { [unowned self] _ in
                self.fixtureDiskReads += 1
                return try DriverAppIdentity(self.fixtureDiskReads > 1 ? launch["identityBeforeOpen"] ?? launch["identity"] : launch["identity"])
            }, running: { _, _ in try DriverAppIdentity(launch["runningIdentity"] ?? launch["identity"]) },
            snapshot: { [unowned self] _ in
                let after = self.didLaunch && !self.fixtureLaunchRestored
                let value = (after ? launch["focusAfter"] : launch["focusBefore"]) as? DriverObject ?? [:]
                return DriverLaunchSnapshot(focus: DriverFocusSnapshot(pid: Int32(driverInteger(value["pid"]) ?? 800),
                    processStart: value["processStart"] as? String ?? (driverInteger(value["pid"]) == 50 ? "100.25" : "1.1"),
                    window: value["window"] as? NSString), revision: UInt64(driverInteger(value["revision"]) ?? 0),
                    activations: driverInteger(value["activationPID"]).map { [Int32($0): UInt64(driverInteger(value["revision"]) ?? 1)] } ?? [:],
                    spaceRevision: UInt64(driverInteger(value["spaceRevision"]) ?? 0),
                    onActiveSpace: driverBoolean(value["onActiveSpace"]) ?? true, app: "Fixture person app")
            }, start: { pid in pid == 800 ? launch["previousStart"] as? String ?? "1.1" : launch["processStart"] as? String ?? "100.25" },
            launchApp: { [unowned self] _, _ in self.didLaunch = true; return (Int32(driverInteger(launch["pid"]) ?? 50), nil) },
            personInputSince: { _ in driverBoolean(launch["personInput"]) ?? false },
            restore: { [unowned self] _, _ in
                self.fixtureLaunchRestores += 1
                self.fixtureLaunchRestored = driverBoolean(launch["restoreSucceeds"]) ?? true
                return self.fixtureLaunchRestored
            })
        providers.keySnapshot = providers.snapshot // Inert fixture metadata.
        providers.openDocument = { [unowned self] _, document, _ in
            self.didLaunch = true; self.fixtureLaunchDocuments.append(document.path)
            return Int32(driverInteger(launch["pid"]) ?? 50)
        }
        return DriverAppLaunch(providers)
    }()
    // This accessor does not construct a desktop provider for ordinary input.
    private var launchWasUsed = false
    func takeLaunchReport() -> [DriverObject] { launchWasUsed ? appLaunch.takeReport() : [] }
    func checkBackgroundLaunch(_ request: DriverRequest, ticketed: Bool = false) throws {
        guard launchWasUsed else { return }
        if ticketed { try appLaunch.checkTicketed(request) } else { try appLaunch.check(request) }
    }
    func checkKeyboardLaunchPost(_ request: DriverRequest) throws {
        if launchWasUsed { try appLaunch.checkKeyPost(request) }
    }
    private var polls = 0
    private(set) var lastWindows: [DriverObject] = []
    // A proposed host is private until AX confirms the modal and its hit.
    private var listedWindows: [DriverObject] {
        lastWindows.map { row in
            guard row["dialogCandidate"] != nil else { return row }
            var copy = row; copy["dialogCandidate"] = nil; return copy
        }
    }
    init(fixture: DriverObject? = nil) { self.fixture = fixture }
    func state(appsOnly: Bool = false) -> DriverObject {
        if let fixture = fixture {
            if appsOnly {
                let apps = didLaunch ? fixture["appsAfterLaunch"] ?? fixture["apps"] : fixture["apps"]
                return ["apps": apps ?? [], "windows": [], "errors": []]
            }
            polls += 1
            let snapshots = fixture["windowSnapshots"] as? [[DriverObject]]
            let snapshot = snapshots?.isEmpty == false ? snapshots![min(polls - 1, snapshots!.count - 1)] : nil
            let windows: Any = polls <= (driverInteger(fixture["windowPollsBeforeReady"]) ?? 0) ? [] : snapshot ?? (didLaunch ? fixture["windowsAfterLaunch"] ?? fixture["windows"] : fixture["windows"]) ?? []
            if let rows = fixture["inventoryCGWindows"] as? [DriverObject] {
                lastWindows = cgWindows(Self.appWindows(includeOffScreen: true, rows: rows) ?? [], apps: fixture["apps"] as? [DriverObject] ?? [])
                return ["apps": ranked(fixture["apps"] as? [DriverObject] ?? []), "windows": listedWindows, "errors": []]
            }
            lastWindows = (windows as? [DriverObject] ?? []).map { row in
                var current = row; current["onScreen"] = driverOnScreen(row["onScreen"]); return current
            }
            return ["apps": ranked((didLaunch ? fixture["appsAfterLaunch"] ?? fixture["apps"] : fixture["apps"]) as? [DriverObject] ?? []), "windows": lastWindows, "errors": fixture["errors"] ?? []]
        }
        let running = NSWorkspace.shared.runningApplications.filter { $0.bundleURL != nil && !$0.isTerminated && $0.executableURL?.lastPathComponent != "consent-host" }
        let apps: [DriverObject] = running.map { app in
            ["id": app.bundleIdentifier ?? app.bundleURL!.path, "name": app.localizedName ?? app.bundleURL!.deletingPathExtension().lastPathComponent,
             "path": app.bundleURL!.path, "running": true, "pid": Int(app.processIdentifier),
             "processStart": driverStart(app.processIdentifier) as Any? ?? NSNull(), "useCount": 0, "hidden": app.isHidden]
        }
        if appsOnly { return ["apps": apps, "windows": [], "errors": []] }
        let listed = Self.appWindows(includeOffScreen: true)
        lastWindows = cgWindows(listed ?? [], apps: apps)
        return ["apps": ranked(apps), "windows": listedWindows,
                "errors": listed == nil ? [["source": "windows", "code": "AX_UNAVAILABLE", "message": "Window metadata could not be read."]] : []]
    }
    // The data projection is shared by live inventory and recorded CG fixtures.
    func cgWindows(_ rows: [AppWindow], apps: [DriverObject]) -> [DriverObject] {
        let byPID = Dictionary(apps.compactMap { app -> (Int, DriverObject)? in
            guard (app["path"] as? String).map({ URL(fileURLWithPath: $0).lastPathComponent != "consent-host" }) ?? true,
                  let pid = driverInteger(app["pid"]) else { return nil }; return (pid, app)
        }, uniquingKeysWith: { first, _ in first })
        return rows.compactMap { row in
            guard let pid = row.pid, let app = byPID[pid], let start = app["processStart"] as? String,
                  let id = row.id, id > 0, driverWindowLayer(row.layer),
                  let rect = row.bounds, rect.width > 0, rect.height > 0 else { return nil }
            var window: DriverObject = ["windowId": String(id), "pid": pid, "processStart": start,
                "bundleId": app["id"] as Any? ?? NSNull(), "app": app["name"] as? String ?? "", "title": row.title,
                "bounds": rect.driverBounds, "onScreen": driverOnScreen(row.row[kCGWindowIsOnscreen as String]),
                "layer": row.layer as Any? ?? NSNull(), "hidden": app["hidden"] as Any? ?? NSNull(),
                "minimized": NSNull(), "fullScreen": NSNull(), "identityVerified": false]
            if let host = row.shellID ?? row.candidate?.id, let frame = row.shellBounds ?? row.candidate?.bounds {
                window["dialogCandidate"] = ["windowId": String(host), "bounds": frame.driverBounds] as DriverObject
            }
            return window
        }
    }
    func ranked(_ apps: [DriverObject]) -> [DriverObject] {
        apps.sorted {
            let a = driverInteger($0["useCount"]) ?? 0, b = driverInteger($1["useCount"]) ?? 0
            return a == b ? ($0["name"] as? String ?? "").localizedCaseInsensitiveCompare($1["name"] as? String ?? "") == .orderedAscending : a > b
        }
    }
    // Frame and host matches belong to the same process incarnation.
    private func sameApp(_ row: DriverObject, _ window: DriverObject) -> Bool {
        driverInteger(row["pid"]) == driverInteger(window["pid"]) && row["processStart"] as? String == window["processStart"] as? String
    }
    func uniqueFrame(_ window: DriverObject, bounds: CGRect) -> Bool {
        let matches = lastWindows.filter { sameApp($0, window) && driverRect($0["bounds"]).map { driverSameBounds($0, bounds) } == true }
        return matches.count == 1 && matches[0]["windowId"] as? String == window["windowId"] as? String
    }
    func observedWindowIDs(_ window: DriverObject) -> Set<String> {
        Set(lastWindows.compactMap { sameApp($0, window) ? $0["windowId"] as? String : nil })
    }
    func dialogHost(_ window: DriverObject) -> DriverObject? {
        lastWindows.first { $0["windowId"] as? String == window["windowId"] as? String && sameApp($0, window) &&
            driverRect($0["bounds"]) == driverRect(window["bounds"]) }?["dialogCandidate"] as? DriverObject
    }
    func shownWindows(pid: Int, start: String, snapshot: [DriverObject]? = nil, hosted: Bool = false) -> [DriverObject]? {
        guard knownProcessStart(pid_t(pid)) == start else { return nil }
        let rows: [DriverObject]
        if let snapshot { rows = snapshot }
        else if let fixture, fixture["inventoryCGWindows"] == nil { rows = fixture["windows"] as? [DriverObject] ?? [] }
        else {
            guard let list = Self.appWindows(pid: pid, includeOffScreen: hosted, rows: fixture?["inventoryCGWindows"] as? [DriverObject], candidates: true) else { return nil }
            rows = cgWindows(list, apps: [["pid": pid, "processStart": start]])
        }
        return rows.filter { driverInteger($0["pid"]) == pid && $0["processStart"] as? String == start &&
            (driverBoolean($0["onScreen"]) == true || $0["dialogCandidate"] != nil) }
    }
    func browserWindowSnapshot(_ id: String, start: String) -> (pid: Int, windows: [String: Bool])? {
        guard let row = lastWindows.first(where: { $0["windowId"] as? String == id && $0["processStart"] as? String == start }),
              let pid = driverInteger(row["pid"]), knownProcessStart(pid_t(pid)) == start else { return nil }
        var windows = [String: Bool]()
        if fixture != nil && fixture?["inventoryCGWindows"] == nil {
            for row in lastWindows where driverInteger(row["pid"]) == pid && row["processStart"] as? String == start {
                if let id = row["windowId"] as? String { windows[id] = driverBoolean(row["onScreen"]) == true }
            }
        } else {
            guard let list = Self.appWindows(pid: pid, includeOffScreen: true, rows: fixture?["inventoryCGWindows"] as? [DriverObject]) else { return nil }
            for row in list { if let id = row.id, id > 0 { windows[String(id)] = row.onScreen } }
        }
        return windows[id] == nil ? nil : (pid, windows)
    }
    func firstWindow(_ resolved: DriverObject, request: DriverRequest, accept: (DriverObject) throws -> Bool) throws -> DriverObject {
        var windows = resolved["windows"] as? [DriverObject] ?? []
        let app = resolved["app"] as? DriverObject ?? [:]
        func standard(_ window: DriverObject) -> Bool {
            if let fixture = fixture, let trees = fixture["trees"] as? DriverObject,
               let tree = trees[window["windowId"] as? String ?? ""] as? DriverObject {
                return tree["AXRole"] as? String == "AXWindow" && !["AXDialog", "AXSystemDialog", "AXFloatingWindow", "AXSystemFloatingWindow"].contains(tree["AXSubrole"] as? String ?? "")
            }
            return true // AX correspondence is verified by the core before reading.
        }
        while true {
            var pending: DriverFault?
            for window in windows where standard(window) {
                do { if try accept(window) { return window } }
                catch let fault as DriverFault {
                    // A launch can publish its CG surface before AX exposes the
                    // corresponding window. Recheck without creating a document.
                    guard ["AX_UNAVAILABLE", "IDENTITY_UNVERIFIED", "WINDOW_NOT_FOUND"].contains(fault.code) else { throw fault }
                    pending = fault
                }
            }
            if request.remaining <= 0.15 { throw pending ?? DriverFault("NO_WINDOWS_AVAILABLE", site: .inventoryNoWindowsAvailable) }
            try request.check(); Thread.sleep(forTimeInterval: min(0.025, max(0, request.remaining - 0.1)))
            windows = (state()["windows"] as? [DriverObject] ?? []).filter {
                driverInteger($0["pid"]) == driverInteger(app["pid"]) && $0["processStart"] as? String == app["processStart"] as? String
            }.filter(standard)
        }
    }
    func resolve(_ selector: Any, launch: Bool, approvedIdentity: Any? = nil, document: URL? = nil, request: DriverRequest) throws -> DriverObject {
        try request.check()
        if request.params["launchScope"] != nil { try appLaunch.beginScope(request.params["launchScope"]) }
        // Grant snapshots and local app-name resolution precede approval. Neither
        // needs CG metadata or a window for policyWindows to bind through AX.
        let appsOnly = selector is String && !launch &&
            (driverBoolean(request.params["inspectGrant"]) == true || driverBoolean(request.params["appsOnly"]) == true)
        var inventory = state(appsOnly: appsOnly)
        if let object = selector as? DriverObject, Set(object.keys) == ["windowId"],
           let id = object["windowId"] as? String, validWindowID(id) {
            guard let window = (inventory["windows"] as? [DriverObject])?.first(where: { $0["windowId"] as? String == id }),
                  let app = (inventory["apps"] as? [DriverObject])?.first(where: { driverInteger($0["pid"]) == driverInteger(window["pid"]) }) else { throw DriverFault("WINDOW_NOT_FOUND", site: .inventoryWindowNotFound) }
            return ["app": app, "windows": [window]]
        }
        guard let name = selector as? String, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              name.utf8.count <= 4096 else { throw DriverFault("INVALID_PARAMS", site: .inventoryInvalidParams) }
        func matching(_ state: DriverObject) -> [DriverObject] {
            (state["apps"] as? [DriverObject] ?? []).filter { app in
                ["id", "name", "path"].contains { key in (app[key] as? String)?.caseInsensitiveCompare(name) == .orderedSame }
            }
        }
        var matches = matching(inventory)
        var documentSent = false
        var stopped: DriverObject?
        var appURL: URL?
        if matches.count == 1, driverBoolean(matches[0]["running"]) == false {
            stopped = matches.removeFirst()
            if let path = stopped?["path"] as? String { appURL = URL(fileURLWithPath: path) }
        }
        if matches.isEmpty && fixture == nil && appURL == nil {
            let url: URL?
            if name.hasPrefix("/"), name.hasSuffix(".app") { url = URL(fileURLWithPath: name).standardizedFileURL }
            else { url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) }
            appURL = try name.hasPrefix("/") || name.contains(".") ? url : applicationNamed(name)
            guard let url = appURL else { throw DriverFault("APP_NOT_FOUND", site: .inventoryAppNotFound) }
            stopped = ["name": url.deletingPathExtension().lastPathComponent, "running": false,
                       "pid": NSNull(), "processStart": NSNull(), "useCount": 0]
        }
        if let url = appURL, var app = stopped {
            if !launch && driverBoolean(request.params["inspectLaunch"]) != true {
                // Name and file lookups do not acquire or launch an app.
                // Preserve their metadata-only behavior, even for unsigned apps.
                app["path"] = url.path
                if app["id"] == nil { app["id"] = Bundle(url: url)?.bundleIdentifier ?? url.path }
                return ["app": app, "windows": []]
            }
            // A launch keeps launchWait of its budget for open() and the first window.
            let identity = try DriverIdentityBudget.within(request.deadline - DriverIdentityBudget.replyMargin -
                (launch ? DriverIdentityBudget.launchWait : 0)) { try appLaunch.providers.disk(url) }
            app["id"] = identity.bundleId; app["path"] = identity.path; app["identity"] = identity.object
            if !launch { return ["app": app, "windows": []] }
            let approved = try DriverAppIdentity(approvedIdentity)
            guard identity == approved else {
                var fault = DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .inventoryIdentityChanged)
                fault.disposition = ["delivery": "not-sent", "retry": "safe"] // open_file's document hasn't gone out yet
                throw fault
            }
            // Every native launch requires both the parent's approval identity
            // and an active desktop session. resolveApp otherwise reads metadata.
            launchWasUsed = true
            // The long budget covers identity inspection only. Opening and the
            // wait for a first window keep the ordinary short request budget,
            // so an app that opens no window refuses after about five seconds.
            let wait = DriverRequest(copying: request, method: request.operation, params: request.params,
                reserving: max(0, request.remaining - DriverIdentityBudget.launchWait))
            let pid = try DriverIdentityBudget.within(wait.deadline) { try appLaunch.launch(approved, document: document, request: wait) }
            // A launch request that found the app already running did not send its document.
            documentSent = document != nil
            // gsaf2 (sleight-arch follow-up on D45): a new window's frame grows through its open animation (TextEdit,
            // live run 5: 648x418 to 658x422 over 130 ms after it appeared), and an identity check during it finds no
            // AX window with that frame. The launch returns once its windows' frames have held still for 0.2 s, or
            // 1 s after the first window appeared, whichever is first. The launch guard keeps running each poll.
            var firstWindowAt: Double?, stillSince = 0.0, lastFrames: [String] = []
            repeat {
                try wait.check(); try DriverIdentityBudget.within(wait.deadline) { try checkBackgroundLaunch(wait, ticketed: true) }
                inventory = state()
                matches = (inventory["apps"] as? [DriverObject] ?? []).filter { driverInteger($0["pid"]) == Int(pid) }
                if matches.count == 1, let start = matches[0]["processStart"] as? String {
                    let own = (inventory["windows"] as? [DriverObject] ?? []).filter {
                        driverInteger($0["pid"]) == Int(pid) && $0["processStart"] as? String == start
                    }
                    if !own.isEmpty {
                        let now = ProcessInfo.processInfo.systemUptime
                        let frames = own.map { "\($0["windowId"] ?? "") \(driverRect($0["bounds"]).map { "\($0)" } ?? "none")" }.sorted()
                        if frames != lastFrames { lastFrames = frames; stillSince = now }
                        if firstWindowAt == nil { firstWindowAt = now }
                        if now - stillSince >= 0.2 || now - firstWindowAt! >= 1.0 || wait.remaining <= 0.15 { break }
                    } else {
                        // G12.2 (gsafe12): the launched app's windows went away. A window that comes back waits a fresh
                        // 0.2 s, even with the same id and frame as before; the 1 s bound still runs from the first one.
                        lastFrames = []; stillSince = 0
                    }
                }
                if wait.remaining <= 0.15 { throw DriverFault("NO_WINDOWS_AVAILABLE", site: .inventoryNoWindowsAvailable2) }
                try wait.pause(0.025)
            } while true
            guard matches[0]["id"] as? String == approved.bundleId,
                  matches[0]["path"] as? String == approved.path else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .inventoryIdentityChanged2) }
            matches[0]["identity"] = try appLaunch.providers.running(pid, approved).object
        } else if launch, let approvedIdentity = approvedIdentity {
            // Another process may have started the app while approval was open.
            let approved = try DriverAppIdentity(approvedIdentity)
            guard matches.count == 1, let pid = driverInteger(matches[0]["pid"]),
                  matches[0]["path"] as? String == approved.path,
                  matches[0]["id"] as? String == approved.bundleId,
                  try appLaunch.providers.running(Int32(pid), approved) == approved else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .inventoryIdentityChanged3) }
            matches[0]["identity"] = try appLaunch.providers.running(Int32(pid), approved).object
        }
        guard matches.count <= 1 else { throw DriverFault("AMBIGUOUS_APP", site: .inventoryAmbiguousApp) }
        // Ordinary acquisition of a running app remains metadata-only. A
        // parent grant snapshot explicitly asks for its signing identity.
        if !launch, driverBoolean(request.params["inspectGrant"]) == true, matches.count == 1,
           matches[0]["identity"] == nil, let path = matches[0]["path"] as? String {
            let identity = try appLaunch.providers.disk(URL(fileURLWithPath: path))
            guard identity.bundleId == matches[0]["id"] as? String else { throw DriverFault("IDENTITY_UNVERIFIED", site: .inventoryIdentityUnverified) }
            guard let pid = driverInteger(matches[0]["pid"]),
                  let start = matches[0]["processStart"] as? String,
                  appLaunch.providers.start(Int32(pid)) == start,
                  try appLaunch.providers.running(Int32(pid), identity) == identity,
                  appLaunch.providers.start(Int32(pid)) == start else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .inventoryIdentityChanged4) }
            matches[0]["identity"] = identity.object
        }
        guard let app = matches.first else { throw DriverFault("APP_NOT_FOUND", site: .inventoryAppNotFound2) }
        let windows = (inventory["windows"] as? [DriverObject] ?? []).filter { driverInteger($0["pid"]) == driverInteger(app["pid"]) && $0["processStart"] as? String == app["processStart"] as? String }
        var result: DriverObject = ["app": app, "windows": windows]
        if documentSent { result["documentSent"] = true }
        return result
    }
    func applicationNamed(_ name: String) throws -> URL? {
        // Restrict name lookup to ordinary app roots; never treat a document as an app selector.
        let roots = ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
        var found = [URL]()
        for root in roots {
            guard let entries = try? FileManager.default.contentsOfDirectory(at: URL(fileURLWithPath: root), includingPropertiesForKeys: nil) else { continue }
            found += entries.filter { $0.pathExtension == "app" && $0.deletingPathExtension().lastPathComponent.caseInsensitiveCompare(name) == .orderedSame }
        }
        if found.count > 1 { throw DriverFault("AMBIGUOUS_APP", site: .inventoryAmbiguousApp2) }
        return found.first
    }
    // Cleanup may outlive the window (Cmd+W). The process must still be the one leased.
    func checkProcess(_ pid: Int32, start: String) throws {
        guard knownProcessStart(pid) == start else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=process-start", site: .inventoryIdentityChanged5) }
    }

    func knownProcessStart(_ pid: Int32) -> String? {
        if let fixture = fixture {
            let apps = (didLaunch ? fixture["appsAfterLaunch"] ?? fixture["apps"] : fixture["apps"]) as? [DriverObject] ?? []
            return apps.first(where: { driverInteger($0["pid"]) == Int(pid) })?["processStart"] as? String
        }
        return driverStart(pid)
    }

    func processBundle(_ pid: Int32) -> String? {
        if let fixture {
            let apps = (didLaunch ? fixture["appsAfterLaunch"] ?? fixture["apps"] : fixture["apps"]) as? [DriverObject] ?? []
            return apps.first { driverInteger($0["pid"]) == Int(pid) }?["id"] as? String
        }
        let app = NSRunningApplication(processIdentifier: pid)
        return app?.bundleIdentifier ?? app?.bundleURL?.path
    }

    // Button balancing and recheck each read one exact target. No AX or AppKit while spending the Hold.
    private func targetWindow(_ id: UInt32) -> AppWindow? {
        guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [DriverObject], rows.count == 1 else { return nil }
        return AppWindow.parse(rows, integer: driverInteger, boolean: driverBoolean).first
    }
    func pointerReleaseEligible(_ window: DriverObject) -> Bool {
        if fixture != nil { return (try? recheck(window)) != nil }
        guard let id = UInt32(window["windowId"] as? String ?? ""), let pid = driverInteger(window["pid"]),
              let row = targetWindow(id), row.id == Int(id), row.pid == pid, driverWindowLayer(row.layer),
              let frame = row.bounds else { return false }
        return DriverPointer.validRect(frame)
    }

    func bound(_ params: DriverObject) throws -> DriverObject {
        guard let id = params["windowId"] as? String, validWindowID(id),
              let start = params["processStart"] as? String, !start.isEmpty else { throw DriverFault("INVALID_PARAMS", site: .inventoryInvalidParams2) }
        guard let window = (state()["windows"] as? [DriverObject])?.first(where: { $0["windowId"] as? String == id }) else { throw DriverFault("WINDOW_NOT_FOUND", site: .inventoryWindowNotFound2) }
        guard window["processStart"] as? String == start else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=process-start", site: .inventoryIdentityChanged6) }
        return window
    }
    // GLF2: the verified window's process facts from the kernel (DriverProcessFacts.swift).
    // A fixture supplies them by pid under "processFacts"; without that row the
    // reply omits them and the parent keeps its own walk. A pid reused during
    // the reads gives a null chain, which the parent refuses.
    func processFacts(_ window: DriverObject) -> DriverObject? {
        guard let pid = driverInteger(window["pid"]), pid > 1, pid <= Int(Int32.max),
              let start = window["processStart"] as? String, !start.isEmpty else { return nil }
        if let fixture = fixture { return (fixture["processFacts"] as? DriverObject)?[String(pid)] as? DriverObject }
        let chain = driverProcessChain(pid_t(pid))
        let rows: Any
        if driverStart(pid_t(pid)) == start, let chain = chain {
            rows = chain.map { row -> DriverObject in
                ["pid": Int(row.pid), "ppid": Int(row.ppid), "uid": Int(row.uid), "path": row.path as Any? ?? NSNull(),
                 "command": row.command as Any? ?? NSNull()]
            }
        } else { rows = NSNull() }
        return ["pid": pid, "processStart": start, "chain": rows]
    }
    // One target-only WindowServer query and one kernel start-time check. Never
    // rebuild the running-app inventory after a tree walk.
    // advanceSnapshots is fixture-only: a second sample in the same gate step reads the step's snapshot again.
    func recheck(_ window: DriverObject, advanceSnapshots: Bool = true) throws -> DriverObject {
        func changedBounds() -> DriverFault { DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=bounds", site: .inventoryIdentityChanged16) }
        if let host = window["dialogHost"] as? DriverObject, let pid = driverInteger(window["pid"]), let start = window["processStart"] as? String {
            guard let row = shownWindows(pid: pid, start: start, hosted: true)?.first(where: { $0["windowId"] as? String == window["windowId"] as? String }),
                  let current = row["dialogCandidate"] as? DriverObject, (host as NSDictionary).isEqual(to: current),
                  driverRect(row["bounds"]) == driverRect(window["bounds"]) else { throw changedBounds() }
            var result = window
            result["onScreen"] = true
            if fixture == nil { result["hidden"] = NSRunningApplication(processIdentifier: pid_t(pid))?.isHidden as Any? ?? NSNull() }
            return result
        }
        if let fixture {
            // A target-only recheck sees live WindowServer changes. Advance
            // scripted snapshots even when a caller reuses its AX binding.
            if advanceSnapshots, fixture["windowSnapshots"] != nil { _ = state() }
            let rows = polls == 0 ? fixture["windows"] as? [DriverObject] ?? [] : lastWindows
            guard let current = rows.first(where: { $0["windowId"] as? String == window["windowId"] as? String }) else {
                throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-id", site: .inventoryIdentityChanged7)
            }
            guard driverInteger(current["pid"]) == driverInteger(window["pid"]) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=pid", site: .inventoryIdentityChanged8) }
            guard current["processStart"] as? String == window["processStart"] as? String else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=process-start", site: .inventoryIdentityChanged9) }
            var normalized = current
            normalized["onScreen"] = driverOnScreen(current["onScreen"])
            // WindowServer rechecks refresh CG facts and retain the bound AX
            // visibility metadata. Fixture CG rows can omit these AX fields.
            for key in ["minimized", "fullScreen", "fullScreenTile"] where normalized[key] == nil {
                normalized[key] = window[key]
            }
            return normalized
        }
        guard let id = UInt32(window["windowId"] as? String ?? "") else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-id", site: .inventoryIdentityChanged10) }
        guard let pid = driverInteger(window["pid"]) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=pid", site: .inventoryIdentityChanged11) }
        guard driverStart(pid_t(pid)) == window["processStart"] as? String else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=process-start", site: .inventoryIdentityChanged12) }
        guard let row = targetWindow(id) else {
            // A hidden app's window is missing here. Say that it is hidden, not that it changed.
            let hidden = NSRunningApplication(processIdentifier: pid_t(pid))?.isHidden == true
            let advice = "sleight: the app is hidden; ask the user to unhide it on this Space before input."
            var fault = DriverFault("IDENTITY_CHANGED", hidden ? "IDENTITY_CHANGED\n" + advice : "IDENTITY_CHANGED step=window-inventory", site: .inventoryIdentityChanged13)
            if hidden { fault.disposition["reason"] = "app-hidden" }
            throw fault
        }
        guard row.id == Int(id) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-id", site: .inventoryIdentityChanged14) }
        guard row.pid == pid else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=pid", site: .inventoryIdentityChanged15) }
        guard let frame = row.bounds else { throw changedBounds() }
        var current = window
        current["dialogHost"] = nil
        current["bounds"] = frame.driverBounds
        current["onScreen"] = driverOnScreen(row.row[kCGWindowIsOnscreen as String])
        current["layer"] = row.row[kCGWindowLayer as String] as Any? ?? NSNull()
        current["hidden"] = NSRunningApplication(processIdentifier: pid_t(pid))?.isHidden as Any? ?? NSNull()
        return current
    }
    // Public display geometry only. A full-screen surface smaller than a whole
    // display may be a Split View tile and remains unqualified for input.
    func fullScreenTile(_ window: DriverObject) -> Bool? {
        guard let frame = driverRect(window["bounds"]), !frame.isNull, !frame.isInfinite,
              frame.width > 0, frame.height > 0 else { return nil }
        let displays: [CGRect]
        if let fixture = fixture {
            guard let rows = fixture["displays"] as? [DriverObject], !rows.isEmpty else { return nil }
            displays = rows.compactMap(driverRect)
            guard displays.count == rows.count else { return nil }
        } else {
            var count: UInt32 = 0
            guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0, count <= 64 else { return nil }
            var ids = [CGDirectDisplayID](repeating: 0, count: Int(count)), received = count
            guard CGGetActiveDisplayList(count, &ids, &received) == .success, received == count else { return nil }
            displays = ids.map(CGDisplayBounds)
        }
        guard displays.allSatisfy({ !$0.isNull && !$0.isInfinite && $0.width > 0 && $0.height > 0 }) else { return nil }
        return !displays.contains { driverSameBounds(frame, $0) }
    }
}

func validWindowID(_ id: String) -> Bool { !id.isEmpty && id.first != "0" && id.allSatisfy { $0.isASCII && $0.isNumber } && UInt32(id) != nil }
final class DriverLaunchResult {
    private let lock = NSLock()
    private var app: NSRunningApplication?, error: Error?
    func set(_ app: NSRunningApplication?, _ error: Error?) { lock.lock(); defer { lock.unlock() }; self.app = app; self.error = error }
    var succeeded: Bool { lock.lock(); defer { lock.unlock() }; return app != nil && error == nil }
    var pid: pid_t? { lock.lock(); defer { lock.unlock() }; return app?.processIdentifier }
    var ended: Bool { lock.lock(); defer { lock.unlock() }; return app?.isTerminated == true }
    var failure: NSError? { lock.lock(); defer { lock.unlock() }; return error.map { $0 as NSError } }
}

// D226: no key or button of the person's since a second before the key was sent, at any app, and none down now.
func driverHandsOff(since began: Double, down: () -> Bool = driverSomethingDown) -> Bool { DriverPersonTouches.shared.latest < began - 1 && !down() }
func driverSomethingDown() -> Bool { DriverPersonProviders.heldKeys { CGEventSource.keyState(.hidSystemState, key: $0) } ||
    (0..<32).contains { CGEventSource.buttonState(.hidSystemState, button: CGMouseButton(rawValue: UInt32($0))!) } }
// D226: shows an app that sleight's own Cmd+H just hid. Made before the key and dropped after it, so a person's hide stays.
struct DriverKeyHide {
    let pid: pid_t, start: String, untouched: () -> Bool, stopped: () -> Bool
    init?(pid: pid_t, start: String, stopped: @escaping () -> Bool, untouched: @escaping () -> Bool) {
        self.pid = pid; self.start = start; self.stopped = stopped; self.untouched = untouched
        guard app()?.isHidden == false, untouched() else { return nil }
    }
    private func app() -> NSRunningApplication? { driverStart(pid) == start ? NSRunningApplication(processIdentifier: pid) : nil }
    private func wait(while hidden: Bool, unless done: () -> Bool) {
        let end = ProcessInfo.processInfo.systemUptime + 1
        while app()?.isHidden == hidden && ProcessInfo.processInfo.systemUptime < end && !done() { Thread.sleep(forTimeInterval: 0.01) }
    }
    func showAgain(front: () -> Int? = { (try? DriverPersonProviders.frontmostPID()) ?? nil }) -> (shown: Bool, tookFront: Bool)? {
        wait(while: false, unless: { stopped() || !untouched() })
        guard let hidden = app(), hidden.isHidden, untouched(), !stopped() else { return nil }
        let before = front()
        _ = hidden.unhide()
        wait(while: true, unless: stopped)
        return (app()?.isHidden == false, before != Int(pid) && front() == Int(pid))
    }
}
