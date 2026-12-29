import AppKit
import ApplicationServices
import CoreGraphics
import Darwin

// Local helpers have their existing result shapes. The relay still owns app
// approvals, forbidden targets and input leases. Register at runtime integration.
private struct LocalToolError: Error {
    let message: String
    let selectionCritical: Bool
    init(_ message: String, selectionCritical: Bool = false) { self.message = message; self.selectionCritical = selectionCritical }
}
private let localGlideEngineLine = "That is sleight's Glide engine; tools never act on it."
private let localOwnHostLine = "That is sleight's own confirmation window; only you can answer it."
private func localToolFailure(_ error: LocalToolError) -> DriverObject {
    ["ok": false, "error": error.message, "accessibility": error.message.contains("-25211") || error.message.contains("-1719") || error.message.contains("assistive")]
}
private func localJSON(_ value: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .sortedKeys, .withoutEscapingSlashes]),
          let text = String(data: data, encoding: .utf8) else { return "null" }; return text
}
private func localFile(_ value: String?) -> String? {
    guard let value = value, let url = URL(string: value), url.isFileURL else { return nil }
    return url.resolvingSymlinksInPath().path
}
private func localEqual(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }
private func localSpace(_ c: UInt16) -> Bool {
    (9...13).contains(c) || [0x20, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff].contains(c) || (0x2000...0x200a).contains(c)
}

func driverOpenDocumentPath(_ path: String, appID: String) throws -> String {
    let runnable = ["command", "tool", "sh", "bash", "zsh", "csh", "ksh", "fish", "py", "pyc", "pyw", "rb", "pl", "php", "js", "mjs", "jar", "app", "pkg", "mpkg", "dmg", "scpt", "scptd", "applescript", "workflow", "action", "shortcut", "terminal", "osax", "plugin", "kext", "so", "dylib"]
    let launchers = ["org.python.pythonlauncher", "com.apple.jarlauncher", "com.apple.installer", "com.apple.archiveutility", "com.apple.scriptmenuapp", "com.apple.automator.runner", "com.apple.shortcuts", "com.apple.systemevents", "com.apple.applescriptutility", "com.apple.terminal", "com.googlecode.iterm2"]
    guard !runnable.contains(URL(fileURLWithPath: path).pathExtension.lowercased()), !launchers.contains(appID.lowercased()) else { throw LocalToolError("open_file doesn't open scripts, apps or installers or apps that run them") }
    let actual = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
    if [path, actual].contains(where: { $0.precomposedStringWithCanonicalMapping.lowercased().range(of: "/library/application support/sleight(?:/|$)", options: .regularExpression) != nil }) { throw LocalToolError("open_file doesn't open sleight's own settings files; only the user changes them.") }
    var info = stat()
    guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o111 == 0 else { throw LocalToolError("open_file needs a regular, nonexecutable file") }
    return actual
}

// Fixture objects are admitted only by the existing fixture build's stdin
// harness. No request field enables fixtures or replaces native providers.
final class DriverLocalNode {
    let native: AXUIElement?
    var fake: DriverObject?
    let io: DriverLocalIO
    init(_ native: AXUIElement, _ io: DriverLocalIO) { self.native = native; self.io = io }
    init(fake: DriverObject, io: DriverLocalIO) { self.fake = fake; self.io = io; native = nil }
    func value(_ key: String) throws -> Any? {
        try io.request.check()
        if let fake = fake {
            if key == "AXMain" { io.events.append(["main-read", fake["key"] ?? text("AXTitle")]) }
            // Fixture only: an AX error, as the live branch reports it (unsupported and no value read as absent).
            if let failure = (fake[key] as? DriverObject)?["axError"] as? Int {
                if [Int(AXError.attributeUnsupported.rawValue), Int(AXError.noValue.rawValue)].contains(failure) { return nil }
                throw LocalToolError("Accessibility error \(failure)")
            }
            return fake[key] is NSNull ? nil : fake[key]
        }
        guard let native = native else { return nil }
        guard AXUIElementSetMessagingTimeout(native, Float(min(io.axDeadline, io.request.remaining))) == .success else { throw LocalToolError("AX deadline unavailable") }
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(native, key as CFString, &value)
        if error == .attributeUnsupported || error == .noValue { return nil }
        guard error == .success else { throw LocalToolError("Accessibility error \(error.rawValue)") }
        return value
    }
    func text(_ key: String) -> String { (try? value(key)) as? String ?? "" }
    func bool(_ key: String) -> Bool? { driverBoolean(try? value(key)) }
    func nodes(_ key: String = "AXChildren") -> [DriverLocalNode] {
        guard let raw = try? value(key) else { return [] }
        if let array = raw as? [DriverObject] { return array.map { DriverLocalNode(fake: $0, io: io) } }
        if let array = raw as? [AXUIElement] { return array.map { DriverLocalNode($0, io) } }
        return []
    }
    func node(_ key: String) -> DriverLocalNode? {
        guard let value = try? value(key) else { return nil }
        if let fake = value as? DriverObject { return DriverLocalNode(fake: fake, io: io) }
        if CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() { return DriverLocalNode(value as! AXUIElement, io) }
        return nil
    }
    func point(_ key: String) throws -> CGPoint {
        if io.fixture?["logGeometry"] as? Bool == true { io.events.append([key == "AXPosition" ? "position" : "size"]) }
        if let list = try value(key) as? [Double], list.count == 2, list.allSatisfy({ $0.isFinite }) { return CGPoint(x: list[0], y: list[1]) }
        if let value = try value(key), CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID() {
            var point = CGPoint.zero
            if key == "AXSize" { var size = CGSize.zero; if AXValueGetValue(value as! AXValue, .cgSize, &size) { return CGPoint(x: size.width, y: size.height) } }
            else if AXValueGetValue(value as! AXValue, .cgPoint, &point) { return point }
        }
        throw LocalToolError("Element geometry unavailable")
    }
    func actions() -> [String] {
        if let fake = fake { return fake["actions"] as? [String] ?? [] }
        guard let native = native else { return [] }; var names: CFArray?
        return AXUIElementCopyActionNames(native, &names) == .success ? names as? [String] ?? [] : []
    }
    func refuseClipboardNotification(_ label: String) throws {
        try DriverKeyboard.refuseClipboardLabel(label)
        let attrs: DriverObject
        if let fake = fake { attrs = fake }
        else if let native = native { attrs = try DriverNode(native).attributes(DriverKeyboard.clipboardMenuAttributes, request: io.request) }
        else { throw DriverFault("STALE_ELEMENT", site: .toolsStaleElement) }
        // Banner actions can expose equivalents without being AXMenuItems.
        try DriverKeyboard.refuseClipboardEquivalent(attrs, layout: fake == nil ? nil : [:])
        try DriverKeyboard.refuseClipboardMenu(attrs, layout: fake == nil ? nil : [:])
    }
    func act(_ action: String) throws {
        if action == kAXPressAction {
            let attrs: DriverObject
            if let fake = fake { attrs = fake }
            else if let native = native { attrs = try DriverNode(native).attributes(DriverKeyboard.clipboardMenuAttributes, request: io.request) }
            else { throw DriverFault("STALE_ELEMENT", site: .toolsStaleElement2) }
            try DriverKeyboard.refuseClipboardMenu(attrs, layout: fake == nil ? nil : [:])
        }
        try io.request.check(); try io.request.admitConvertedInput(); try io.request.checkInputTicket(.ax)
        if fake != nil {
            io.events.append(["action", fake?["key"] ?? text("AXTitle"), action])
            if fake?["raiseStatus"] as? Int == -1 { throw LocalToolError("AXRaise failed") }
            if let title = fake?["rename"] { fake?["AXTitle"] = title }
            return
        }
        guard let native = native else { throw LocalToolError("\(action) failed") }
        // T1: the base checks above stay (D83). The gate resolves a named action
        // against the element's live AXActionNames before its own policy.
        let effect: AXEffect = action == kAXPressAction ? .press : action == kAXRaiseAction ? .raise :
            action == kAXCancelAction ? .cancel : .secondary(action)
        try io.gate(.ax(DriverNode(native), effect), failure: "\(action) failed")
    }
    func main() throws {
        try io.request.check(); try io.request.admitConvertedInput(); try io.request.checkInputTicket(.ax)
        if fake != nil {
            let confirmed = fake?["mainStatus"] as? Int != -1
            io.events.append(["main", fake?["key"] ?? text("AXTitle")]); fake?["AXMain"] = confirmed; return
        }
        guard let native = native else { throw LocalToolError("AXMain failed") }
        // T2: select_window's AXMain, as its own gate decision after AXRaise (D67).
        try io.gate(.ax(DriverNode(native), .setMain), failure: "AXMain failed")
    }
}

final class DriverLocalIO {
    private(set) var openedStatusMenu: DriverNode?
    // The local tools' one gate entry. A raw OS failure keeps the tool's base
    // message; a gate refusal keeps its own code and delivery.
    @discardableResult
    func gate(_ intent: Intent, failure: String) throws -> DriverGateHold? {
        let ticket = try DriverGate.admit(request)
        do {
            defer { openedStatusMenu = ticket.openedStatusMenu }
            return try DriverGate.post(intent, ticket)
        }
        catch let fault as DriverFault where driverGateOSWriteFailed(fault) { throw LocalToolError(failure) }
    }
    let request: DriverRequest
    let fixture: DriverObject?
    var targetQuiet: (() throws -> Double)?
    var witnessListening: Bool
    var events: [[Any]] = []
    var elapsed: Double = 0
    var idleReads = 0
    var axDeadline: Double = 0.5
    // The registrar supplies the core's kernel/CG/AX binding, never model data.
    var verifyDriverIdentity: ((DriverObject) throws -> DriverObject)?
    // gshown1: whether `node` is the AX root the core first bound for that window number and process start, with no
    // other root bound there since (DriverCore.firstRoots). A fixture lists its proofs as acquiredRoots by node key.
    var acquiredRoot: ((String, String, DriverLocalNode) -> Bool)?
    func isAcquiredRoot(_ windowId: String, _ processStart: String, _ node: DriverLocalNode) -> Bool {
        if let check = acquiredRoot { return check(windowId, processStart, node) }
        guard let fixture = fixture, let raw = node.fake?["key"], !(raw is NSNull) else { return false }
        let key = "\(raw)"
        return (fixture["acquiredRoots"] as? [DriverObject] ?? []).contains {
            $0["windowId"] as? String == windowId && $0["processStart"] as? String == processStart && $0["key"].map { "\($0)" } == key
        }
    }
    private var identityReads = 0
    func boundIdentity(_ expected: DriverObject) throws -> DriverObject {
        let actual: DriverObject
        if let verify = verifyDriverIdentity { actual = try verify(expected) }
        else if let fixture = fixture {
            let values = fixture["driverIdentities"] as? [DriverObject] ?? []
            guard !values.isEmpty else { throw LocalToolError("Driver identity unavailable") }
            actual = values[min(identityReads, values.count - 1)]; identityReads += 1
            events.append(["driver-identity", actual])
        } else { throw LocalToolError("Driver identity unavailable") }
        if let fixture = fixture {
            guard fixture["focusedWindowId"] as? String == expected["windowId"] as? String else { throw LocalToolError("The target window is not focused in its app") }
        }
        guard expected["identityVerified"] as? Bool == true, actual["identityVerified"] as? Bool == true,
              let id = expected["windowId"] as? String, UInt32(id) != nil,
              let start = expected["processStart"] as? String, !start.isEmpty,
              let bundle = expected["bundleId"] as? String, !bundle.isEmpty,
              driverInteger(expected["pid"]) != nil,
              ["windowId", "processStart", "bundleId", "title"].allSatisfy({ expected[$0] as? String == actual[$0] as? String }),
              driverInteger(expected["pid"]) == driverInteger(actual["pid"]) else { throw LocalToolError("The target window or process changed") }
        return actual
    }
    // Cleanup belongs to the process that received key-down. A lost or changed
    // window must not strand the key, and a reused PID must never receive key-up.
    func verifyReleaseProcess(_ expected: DriverObject) throws {
        guard let pid = driverInteger(expected["pid"]), pid > 0, pid <= Int32.max,
              let start = expected["processStart"] as? String, !start.isEmpty else {
            throw LocalToolError("The target process changed", selectionCritical: true)
        }
        let actual: DriverObject
        if let fixture = fixture {
            let values = fixture["driverIdentities"] as? [DriverObject] ?? []
            guard !values.isEmpty else { throw LocalToolError("The target process changed", selectionCritical: true) }
            actual = values[min(identityReads, values.count - 1)]; identityReads += 1
            events.append(["driver-identity", actual])
        } else {
            actual = ["pid": pid, "processStart": driverStart(pid_t(pid)) as Any? ?? NSNull()]
        }
        guard driverInteger(actual["pid"]) == pid, actual["processStart"] as? String == start else {
            throw LocalToolError("The target process changed", selectionCritical: true)
        }
    }
    // Stop and the lease bound windowless input to this pid and start time in the
    // parent. A relaunch since then refuses here, at delivery.
    func verifyBoundProcess(_ args: DriverObject, _ app: DriverObject) throws {
        guard let bound = args["boundProcess"] else { return }
        guard let expected = bound as? DriverObject, Set(expected.keys) == ["pid", "processStart"],
              driverInteger(app["pid"]) == driverInteger(expected["pid"]) else { throw LocalToolError("The target process changed", selectionCritical: true) }
        try verifyReleaseProcess(expected)
    }
    init(_ request: DriverRequest, fixture: DriverObject?) { self.request = request; self.fixture = fixture; witnessListening = fixture == nil }
    func sleep(_ seconds: Double) throws {
        try request.check()
        if fixture != nil {
            if fixture?["realTime"] as? Bool == true { try request.pause(min(seconds, request.remaining)) }
            elapsed += seconds; events.append(["wait", seconds])
        }
        else { try request.pause(min(seconds, request.remaining)) }
        try request.check()
    }
    func idle() throws -> Double {
        try request.check()
        if let fixture = fixture {
            events.append(["idle", elapsed, 1, UInt32.max])
            idleReads += 1
            let list = fixture["idle"] as? [Double] ?? [fixture["idle"] as? Double ?? 20]
            if fixture["idleError"] as? Bool == true { throw LocalToolError("input state unavailable") }
            if fixture["idleAt"] as? Double == elapsed { return 2 }
            return list.isEmpty ? 0 : list[min(idleReads - 1, list.count - 1)]
        }
        guard let targetQuiet = targetQuiet else { throw LocalToolError("target input state unavailable") }
        let value = try targetQuiet()
        guard value.isFinite else { throw LocalToolError("input state unavailable") }; return value
    }
    func applications() -> [DriverObject] {
        if let fixture = fixture { return fixture["apps"] as? [DriverObject] ?? [] }
        return NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }.map {
            ["appId": $0.bundleIdentifier ?? "", "name": $0.localizedName ?? "", "path": $0.bundleURL?.path ?? "",
             "executable": $0.executableURL?.path ?? "", "pid": Int($0.processIdentifier),
             "processStart": $0.launchDate?.timeIntervalSince1970 ?? 0, "hidden": $0.isHidden,
             "accessory": $0.activationPolicy == .accessory, "active": $0.isActive]
        }
    }
    func matches(_ selector: String, insensitive: Bool = false) -> [DriverObject] {
        applications().filter { app in ["appId", "name", "path"].contains { key in
            guard let text = app[key] as? String else { return false }
            return insensitive ? localEqual(text.lowercased(), selector.lowercased()) : localEqual(text, selector)
        } }
    }
    func ownLine(_ app: DriverObject) -> String? {
        let values = ["name", "executable", "path"].map { app[$0] as? String ?? "" }
        let names = values.map { value -> String in
            let name = (value.trimmingCharacters(in: .whitespacesAndNewlines) as NSString).lastPathComponent.lowercased()
            let bare = name.hasSuffix(".app") ? String(name.dropLast(4)) : name
            return bare.replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
        }
        let paths = values.map { $0.lowercased() }
        let cache = "/library/caches/sleight/turbo-host/", driver = cache + "mac-driver/"
        // A stale consent-host under the driver cache belongs to C and G; C's line wins.
        if names.contains("consenthost") || paths.contains(where: { $0.contains(cache) && !$0.contains(driver) }) { return localOwnHostLine }
        let prebuilt = "/lib/mac-driver/prebuilt/darwin-arm64/glide-engine"
        if names.contains("glideengine") || paths.contains(where: { $0.contains(driver) || $0.hasSuffix(prebuilt) || $0.contains(prebuilt + "/") }) { return localGlideEngineLine }
        return nil
    }
    func own(_ app: DriverObject) -> Bool { ownLine(app) != nil }
    func root(_ app: DriverObject) throws -> DriverLocalNode {
        if let fixture = fixture {
            if fixture["trusted"] as? Bool == false { throw LocalToolError("Accessibility permission unavailable (-25211)") }
            if let error = app["rootError"] as? String { throw LocalToolError(error) }
            guard let tree = app["tree"] as? DriverObject ?? fixture["tree"] as? DriverObject else { throw LocalToolError("Accessibility process unavailable") }
            return DriverLocalNode(fake: tree, io: self)
        }
        guard AXIsProcessTrusted(), let pid = driverInteger(app["pid"]), pid > 0 else { throw LocalToolError("Accessibility permission unavailable (-25211)") }
        return DriverLocalNode(AXUIElementCreateApplication(pid_t(pid)), self)
    }
    func cg(_ pid: Int?) -> [AppWindow] {
        guard let pid else { return [] }
        return DriverInventory.appWindows(pid: pid, includeOffScreen: true, rows: fixture.map { $0["cg"] as? [DriverObject] ?? [] }) ?? []
    }
    func frontPID() -> Int? {
        if let fixture = fixture { return driverInteger(fixture["frontPID"]) }
        return NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) }
    }
    func realClick(_ item: DriverLocalNode, args: DriverObject) throws {
        // The status-item HID route has not been qualified with the witness.
        // Refuse before idle waiting, admission, posting or cursor warping.
        if witnessListening { throw DriverFault("ACTION_UNSUPPORTED", site: .toolsActionUnsupported) }
        var waited: Double = 0
        while try idle() < 2 {
            if waited >= 10 { throw LocalToolError("the person at the Mac kept typing or using the mouse for 10 s, and this icon needs a real click; nothing was clicked. Tell the user, and retry when they have paused") }
            try sleep(0.5); waited += 0.5
        }
        let pos = try item.point("AXPosition"), size = try item.point("AXSize")
        let point = CGPoint(x: pos.x + size.x / 2, y: pos.y + size.y / 2)
        var pid: pid_t = 0
        if let native = item.native { guard AXUIElementGetPid(native, &pid) == .success else { throw DriverFault("IDENTITY_UNVERIFIED", site: .toolsIdentityUnverified) } }
        else if let value = driverInteger(item.fake?["pid"]), value > 0, value <= Int(Int32.max) { pid = pid_t(value) }
        func requireVisibleWindow(_ last: Bool) throws {
            guard let identity = args["driverIdentity"] as? DriverObject,
                  let id = identity["windowId"] as? String else { throw LocalToolError("The leased window changed") }
            let visible: Bool
            if let fixture {
                let data = fixture["spaceInventory"] as? DriverObject
                let snapshots = data?["windowSnapshots"] as? [[DriverObject]]
                let rows = (last ? snapshots?.last : snapshots?.first) ?? data?["windows"] as? [DriverObject] ?? []
                visible = rows.contains { $0["windowId"] as? String == id && driverInteger($0["pid"]) == Int(pid) &&
                    driverBoolean($0["onScreen"]) == true }
            } else {
                visible = cg(Int(pid)).contains { $0.id == Int(id) && $0.onScreen }
            }
            guard visible else { throw LocalToolError("A coordinate click needs the leased window on this desktop") }
        }
        try requireClickWindow(args, pid: Int(pid))
        try requireVisibleWindow(false)
        guard try idle() >= 2 else { throw LocalToolError("User input at the Mac") }
        if fixture != nil {
            try request.check(); try requireClickWindow(args, pid: Int(pid)); try requireVisibleWindow(true)
            guard try idle() >= 2 else { throw LocalToolError("User input at the Mac") }
            try request.admitConvertedInput(); try request.checkInputTicket(.pointer)
            for type in [1, 2] { events.append(["post", elapsed, 0, ["type": type, "point": ["x": point.x, "y": point.y], "button": 0]]) }
            events.append(["restore", fixture?["saved"] ?? ["x": 400, "y": 500]]); return
        }
        guard let source = CGEventSource(stateID: .privateState),
              let saved = CGEvent(source: nil)?.location,
              let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
              let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) else { throw LocalToolError("Cannot create mouse event") }
        try request.check(); try requireClickWindow(args, pid: Int(pid)); try requireVisibleWindow(true)
        guard try idle() >= 2 else { throw LocalToolError("User input at the Mac") }
        try request.admitConvertedInput(); try request.checkInputTicket(.pointer)
        guard let native = item.native else { throw LocalToolError("Cannot create mouse event") }
        _ = (down, up, saved) // The gate builds its own events at the same point.
        // T3: the down is the gate's HID Hold. Its unhold sends the matching up
        // and moves the cursor back only while it is still where the click put
        // it (Astra-2 11). Stop between them releases the button. The gate marks
        // its own HID button posts (request 8); a refused post marks nothing.
        guard let hold = try gate(.statusItem(DriverNode(native)), failure: "Cannot create mouse event") else {
            throw LocalToolError("The click was not confirmed; read the menu bar before trying again")
        }
        try DriverGate.unhold(hold)
    }

    func checkInputLease(_ lease: DriverObject?, appID: String, pid: Int, identity: DriverObject?) throws {
        guard let path = lease?["path"] as? String, !path.isEmpty,
              let token = lease?["token"] as? String, !token.isEmpty else { throw LocalToolError("The input lease is unavailable") }
        let record: DriverObject
        if let fake = fixture?["lease"] as? DriverObject { record = fake }
        else if fixture != nil { throw LocalToolError("The input lease is unavailable") }
        else {
            guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count <= 131072,
                  let decoded = try? DriverJSON.decode(data) else { throw LocalToolError("The input lease is unavailable") }
            record = decoded
        }
        guard record["token"] as? String == token,
              (record["expires"] as? Double ?? 0) > Date().timeIntervalSince1970 * 1000,
              (record["window"] as? DriverObject)?["appId"] as? String == appID else { throw LocalToolError("Input lease ownership lost or expired") }
        if let identity = identity {
            guard let id = identity["windowId"] as? String, let start = identity["processStart"] as? String else { throw LocalToolError("The leased window changed") }
            let window = record["window"] as? DriverObject ?? [:]
            // Both the runtime's identity key and the relay's displayed window
            // must name the same verified process and window.
            let exact = window["title"] as? String == localJSON([id, pid, start]) && window["url"] is NSNull
            let displayed = window["title"] as? String == identity["title"] as? String &&
                (window["url"] == nil || window["url"] is NSNull) &&
                (driverInteger(window["windowNumber"]).map { String($0) == id } ?? false)
            guard exact || displayed else { throw LocalToolError("The leased window changed") }
        }
    }
    private func requireClickWindow(_ args: DriverObject, pid: Int) throws {
        // The click stays with the verified identity's own process incarnation
        // (approved-app scope). The HID route also checks current visibility.
        guard let identity = args["driverIdentity"] as? DriverObject,
              let appID = identity["bundleId"] as? String, identity["identityVerified"] as? Bool == true,
              driverInteger(identity["pid"]) == pid else { throw LocalToolError("The leased window changed") }
        guard let start = identity["processStart"] as? String, start == processStart(pid) else {
            throw LocalToolError("The target process changed")
        }
        try checkInputLease(args["lease"] as? DriverObject, appID: appID, pid: pid, identity: identity)
        try requireFixtureVisibility(identity, pid: pid)
    }
    func requireFixtureVisibility(_ identity: DriverObject, pid: Int) throws {
        // The inert provider records AX and pointer events directly, before
        // the production gate. Use the same leased window for both fixtures.
        if let fixture {
            guard let id = identity["windowId"] as? String, let data = fixture["spaceInventory"] as? DriverObject,
                  let rows = data["windows"] as? [DriverObject],
                  let row = rows.first(where: { $0["windowId"] as? String == id && driverInteger($0["pid"]) == pid }),
                  driverBoolean(row["onScreen"]) == true, driverBoolean(row["minimized"]) != true,
                  let tree = (data["trees"] as? DriverObject)?[id] as? DriverObject,
                  driverBoolean(tree["AXMinimized"]) == false
            else { throw LocalToolError("The leased window must be visible on this desktop") }
        }
    }
    // The kernel's start time for pid. A fixture supplies it in its inventory.
    fileprivate func processStart(_ pid: Int) -> String? {
        guard let fixture = fixture else { return pid > 0 && pid <= Int(Int32.max) ? driverStart(pid_t(pid)) : nil }
        let apps = (fixture["spaceInventory"] as? DriverObject)?["apps"] as? [DriverObject] ?? []
        return apps.first { driverInteger($0["pid"]) == pid }?["processStart"] as? String
    }
    func requireStatusInput(_ args: DriverObject, app: DriverObject) throws {
        if args["driverIdentity"] == nil, args["boundProcess"] != nil, args["op"] as? String != "press" {
            try verifyBoundProcess(args, app)
            let state = DriverInventory(fixture: fixture.map { $0["spaceInventory"] as? DriverObject ?? [:] }).state()
            guard let bundle = app["appId"] as? String, args["appId"] as? String == bundle,
                  (state["errors"] as? [DriverObject])?.isEmpty == true,
                  let windows = state["windows"] as? [DriverObject],
                  !windows.contains(where: { driverInteger($0["pid"]) == driverInteger(app["pid"]) })
            else { throw LocalToolError("The leased window changed") }
            return
        }
        guard let pid = driverInteger(app["pid"]),
              let appID = app["appId"] as? String,
              let identity = args["driverIdentity"] as? DriverObject,
              identity["bundleId"] as? String == appID else { throw LocalToolError("The leased window changed") }
        try requireClickWindow(args, pid: pid)
    }
}

final class DriverLocalTools {
    private var frontCalls: [String: DriverObject] = [:]
    private var frontOrder: [String] = []
    private var pendingFrontRestore: (owner: ObjectIdentifier, proof: ArmedRestore)?

    func takeGateFrontRestore(_ request: DriverRequest) -> ArmedRestore? {
        guard let pendingFrontRestore, pendingFrontRestore.owner == request.inputTicketOwner else { return nil }
        self.pendingFrontRestore = nil
        return pendingFrontRestore.proof
    }

    func run(_ script: String, _ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        switch script {
        case "select-window.js": return try select(args, io)
        case "menubar.js": return try menu(args, io)
        case "open-file-window.js": return try document(args, io)
        case "stuck-escape.js": return try escape(args, io)
        case "front-restore.js": return try front(args, io)
        case "app-health.js": return try probe(args, io)
        case "keyboard-taps.js": return try taps(io)
        default: throw DriverFault("INVALID_PARAMS", site: .toolsInvalidParams)
        }
    }
    private func select(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        guard let name = args["app"] as? String, !name.isEmpty,
              (args["title"] != nil) != (args["url"] != nil),
              args["title"] == nil || args["title"] is String else { throw LocalToolError("Supply app and exactly one of title or file URL") }
        if args["url"] != nil && localFile(args["url"] as? String) == nil { throw LocalToolError("URL must be a file URL") }
        if args["windowNumber"] != nil && (driverInteger(args["windowNumber"]) ?? 0) <= 0 { throw LocalToolError("Invalid window number") }
        let apps = io.matches(name)
        if let line = apps.compactMap(io.ownLine).first { throw LocalToolError(line) }
        guard apps.count == 1, let appID = apps[0]["appId"] as? String, !appID.isEmpty else { throw LocalToolError("Selection needs one running app with a bundle ID") }
        let app = apps[0]
        if let expected = args["expectedAppId"] as? String, expected != appID { throw LocalToolError("The running app changed after its lease was acquired", selectionCritical: true) }
        try io.verifyBoundProcess(args, app)
        let application = try io.root(app), title = args["title"] as? String
        var windows = application.nodes("AXWindows")
        // Title selection must see the same public roots as the window binder.
        let extra = [application.node("AXFocusedWindow"), application.node("AXMainWindow"),
                     application.node("AXFocusedUIElement")?.node("AXWindow")].compactMap { $0 }
            + application.nodes().prefix(64)
        for candidate in extra where candidate.text("AXRole") == "AXWindow" {
            if let ax = candidate.native {
                var pid: pid_t = 0
                guard AXUIElementGetPid(ax, &pid) == .success, Int(pid) == driverInteger(app["pid"]),
                      !windows.contains(where: { $0.native.map { CFEqual(ax, $0) } == true }) else { continue }
            } else if windows.contains(where: { $0.fake?["key"] as? String == candidate.fake?["key"] as? String }) { continue }
            windows.append(candidate)
        }
        // Review round 3 (Astra round 2 finding 3): a window whose title or document can't be read could be the competing
        // exact title or an ineligible document; refuse rather than overlook it.
        for node in windows {
            do { _ = try node.value("AXTitle"); _ = try node.value("AXDocument") }
            catch { throw LocalToolError("A window's title or document could not be read; nothing was selected", selectionCritical: true) }
        }
        func windowTitle(_ node: DriverLocalNode) -> String? { (try? node.value("AXTitle")) as? String }
        lazy var cgRows = io.cg(driverInteger(app["pid"]))
        func number(_ node: DriverLocalNode) -> Int? {
            if let id = driverInteger(try? node.value("AXWindowNumber")), id > 0 { return id }
            guard let p = try? node.point("AXPosition"), let s = try? node.point("AXSize") else { return nil }
            let rows = cgRows.filter {
                guard driverWindowLayer($0.layer), let b = $0.bounds else { return false }
                return abs(b.minX - p.x) < 0.5 && abs(b.minY - p.y) < 0.5 && abs(b.width - s.x) < 0.5 && abs(b.height - s.y) < 0.5
            }
            return rows.count == 1 ? rows[0].id : nil
        }
        func numbered(_ node: DriverLocalNode) -> Bool { args["windowNumber"] == nil || number(node) == driverInteger(args["windowNumber"]) }
        var selected = windows.filter { node in
            numbered(node) && (title != nil ? windowTitle(node).map { localEqual($0, title!) } == true : localFile(node.text("AXDocument")) == localFile(args["url"] as? String))
        }
        var ending = false
        if let title = title, !windows.contains(where: { windowTitle($0).map { localEqual($0, title) } == true }) {
            let count = title.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.filter {
                ![.format, .nonspacingMark, .spacingMark, .enclosingMark].contains($0.properties.generalCategory)
            }.count
            if count >= 12 {
                let suffixes = windows.filter { node in
                    guard let value = windowTitle(node) else { return false }
                    let text = Array(value.utf16), suffix = Array(title.utf16)
                    guard text.count >= suffix.count, text.suffix(suffix.count).elementsEqual(suffix) else { return false }
                    return text.count == suffix.count || localSpace(text[text.count - suffix.count - 1])
                }
                if suffixes.count > 1 {
                    let shown = Array(suffixes.prefix(5)), titles = shown.map { node -> String in
                        let scalars = Array(node.text("AXTitle").unicodeScalars)
                        return scalars.count > 200 ? String(String.UnicodeScalarView(scalars.prefix(197))) + "..." : node.text("AXTitle")
                    }
                    throw LocalToolError("Title ending found \(suffixes.count) windows: \(localJSON(titles))\(suffixes.count > 5 ? " and \(suffixes.count - 5) more" : ""). Window numbers: \(localJSON(shown.map { number($0) as Any? ?? NSNull() }))")
                }
                if suffixes.count == 1 && numbered(suffixes[0]) { selected = suffixes; ending = true }
            }
        }
        // The parent marks acquisitions selected by this title. Only a miss can use the old name.
        // Keep the live title, document and raise rules, including the original AX root for this number.
        if selected.isEmpty, title != nil, let listed = args["reuseAcquired"] as? [DriverObject],
           let bound = args["boundProcess"] as? DriverObject, let start = bound["processStart"] as? String,
           let pid = driverInteger(app["pid"]), driverInteger(bound["pid"]) == pid {
            let ids = Set(listed.compactMap { row -> String? in
                guard row["selectedTitleAppId"] as? String == appID, row["processStart"] as? String == start,
                      driverInteger(row["pid"]) == pid else { return nil }
                return row["windowId"] as? String
            })
            if !ids.isEmpty {
                selected = windows.filter { node in
                    guard numbered(node), let id = number(node), ids.contains(String(id)) else { return false }
                    return io.isAcquiredRoot(String(id), start, node)
                }
            }
        }
        if selected.isEmpty {
            let titles = windows.compactMap(windowTitle), shown = titles.prefix(5).map { localJSON($0.utf16.count > 120 ? String($0.prefix(117)) + "..." : $0) }
            throw LocalToolError("Expected exactly one matching window, found 0. \(app["name"] as? String ?? name) has \(titles.count) window\(titles.count == 1 ? "" : "s") now" +
                (titles.isEmpty ? "" : ": " + shown.joined(separator: ", ") + (titles.count > 5 ? " and \(titles.count - 5) more" : "")) +
                ". No exact title: unique ending after whitespace; 12+ code points after trim(), excluding Cf/M. A window that navigated or was renamed is still the same window: select it by the title it has now, or act on it through the handle you have.")
        }
        guard selected.count == 1 else { throw LocalToolError("Expected exactly one matching window, found \(selected.count). Window numbers: \(localJSON(selected.map { number($0) as Any? ?? NSNull() }))") }
        let target = selected[0], before = windowTitle(selected[0]), url = target.text("AXDocument")
        guard let front = io.frontPID() else { throw LocalToolError("Window selection unconfirmed: foreground app unavailable", selectionCritical: true) }
        // A floating panel can refuse AXMain because it cannot become the app's main
        // window. A verified panel selection records its identity without
        // changing the app's document main window or raising the panel.
        var targetNumber = number(target), cgTarget = cgRows.first { $0.id == targetNumber }
        // AX can publish a new window before the desktop inventory lists it.
        if io.fixture == nil {
            for _ in 0..<10 {
                guard cgTarget == nil, io.request.remaining > 0.1 else { break }
                try io.sleep(0.05)
                cgRows = io.cg(driverInteger(app["pid"]))
                if targetNumber == nil { targetNumber = number(target) }
                cgTarget = cgRows.first { $0.id == targetNumber }
            }
        }
        if io.fixture == nil && (targetNumber == nil || cgTarget == nil) {
            throw LocalToolError("Window selection could not verify the desktop. Use getApp without a title to see the current window.", selectionCritical: true)
        }
        // Public CG omits the optional on-screen key for an inactive desktop.
        let across = cgTarget.map { !$0.onScreen && (io.fixture == nil || $0.row["kCGWindowIsOnscreen"] != nil) } ?? false
        let floating = target.text("AXRole") == "AXWindow" && cgTarget?.layer != 0 && driverWindowLayer(cgTarget?.layer)
        // gshown1 (W1-W5): the parent lists the windows its session acquired (never the model). When this selector, with
        // its own contract unchanged, picked one of them, the window is the AX root the core first bound for that number
        // and process start, and it already is the app's main window, the raise would change nothing: skip it and report
        // reused. Every check below still runs. Anything less raises as before.
        var reused = false
        if !floating, let listed = args["reuseAcquired"] as? [DriverObject], let number = targetNumber,
           let bound = args["boundProcess"] as? DriverObject, let start = bound["processStart"] as? String,
           let pid = driverInteger(app["pid"]), driverInteger(bound["pid"]) == pid,
           listed.contains(where: { $0["windowId"] as? String == String(number) && $0["processStart"] as? String == start && driverInteger($0["pid"]) == pid }),
           io.isAcquiredRoot(String(number), start, target), target.bool("AXMain") == true { reused = true }
        // Review round 1 (Astra 1): while the parent holds a read fence, its own selection may only be reused; it never
        // raises. Any failed condition ends here with nothing posted.
        if args["reuseOnly"] as? Bool == true && !reused { throw LocalToolError("Window reuse unavailable; nothing was raised") }
        var raiseError: Error?
        if !floating && !reused && !across {
            do { try target.act("AXRaise"); try target.main() } catch let error as LocalToolError { raiseError = error }
        }
        try io.request.check()
        let after = windowTitle(target)
        let sameTitle = before.map { first in after.map { localEqual($0, first) } == true } ?? (after == nil)
        // A page's address can change under the same title, so only a file has to stay.
        guard sameTitle, localFile(url) == nil || localEqual(target.text("AXDocument"), url) else { throw LocalToolError("Window selection unconfirmed: identity changed during selection", selectionCritical: true) }
        // Round 8 (Astra round 7 finding 2): a selection by file URL still shows the requested document.
        if let requested = args["url"] as? String, localFile(url) != localFile(requested) {
            throw LocalToolError("Window selection unconfirmed: identity changed during selection", selectionCritical: true)
        }
        if app["active"] as? Bool != true && (io.fixture?["activates"] as? Bool == true || io.frontPID() != front) { throw LocalToolError("Window selection changed the foreground app", selectionCritical: true) }
        if let raiseError = raiseError { throw raiseError }
        guard across || floating || target.bool("AXMain") == true else { throw LocalToolError("Window selection unconfirmed: AXMain is false") }
        // Round 7 (Astra round 6 finding 1): a reuse names the window number its proof checked (targetNumber).
        var identity: DriverObject = ["pid": app["pid"] ?? NSNull(), "windowNumber": (reused ? targetNumber : number(target)) as Any? ?? NSNull()]
        if let bound = args["boundProcess"] as? DriverObject { identity["processStart"] = bound["processStart"] }
        var result: DriverObject = ["ok": true, "target": ["appId": appID, "app": app["name"] ?? name, "title": before as Any? ?? NSNull(), "url": url.isEmpty ? NSNull() : url as Any],
            "identity": identity]
        if reused { result["reused"] = true; result["posted"] = false }
        if ending { result["note"] = "matched by its title ending: \(before ?? "")" }; return result
    }

    private func extrasBar(_ root: DriverLocalNode) -> DriverLocalNode? {
        if let bar = root.node("AXExtrasMenuBar") { return bar }
        let bars = root.nodes().filter { $0.text("AXRole") == "AXMenuBar" }
        return bars.count > 1 ? bars[1] : nil
    }
    private func status(_ name: String, _ io: DriverLocalIO) throws -> (DriverObject, DriverLocalNode, [DriverLocalNode]) {
        let apps = io.applications().filter { localEqual($0["name"] as? String ?? "", name) }
        guard apps.count == 1 else { throw LocalToolError("\(name) isn't running") }
        if let line = io.ownLine(apps[0]) { throw LocalToolError(line) }
        let root = try io.root(apps[0])
        if io.fixture != nil, let bar = extrasBar(root) { return (apps[0], root, bar.nodes()) }
        guard let native = root.native, let pid = driverInteger(apps[0]["pid"]).flatMap(pid_t.init(exactly:)),
              let icons = try DriverStatusIcons.read(app: DriverNode(native), pid: pid, request: io.request, before: io.request.deadline) else {
            throw LocalToolError("\(name) has no status item in the menu bar. Its own menus (File, Edit, Format…) are in its tree: use js.")
        }
        let items = icons.items.compactMap { $0.ax.map { DriverLocalNode($0, io) } }
        guard items.count == icons.items.count else { throw LocalToolError("Status item unavailable") }
        return (apps[0], root, items)
    }
    private func menus(_ node: DriverLocalNode) -> [DriverLocalNode] { node.nodes().filter { $0.text("AXRole") == "AXMenu" } }
    private func popovers(_ root: DriverLocalNode) -> [DriverLocalNode] { root.nodes("AXWindows").filter { $0.text("AXSubrole") != "AXStandardWindow" } }
    private var listedIcons: [String: [Int: DriverNode]] = [:]
    private func fixtureMenuRows(_ menu: DriverLocalNode, _ depth: Int = 0) -> [DriverObject] {
        menu.nodes().compactMap { node in
            let title = node.text("AXTitle"); if title.isEmpty { return nil }
            var item: DriverObject = ["title": title]
            if node.bool("AXEnabled") == false { item["disabled"] = true }
            if !node.text("AXMenuItemMarkChar").isEmpty { item["checked"] = true }
            if depth < 3, let sub = menus(node).first { item["submenu"] = fixtureMenuRows(sub, depth + 1) }; return item
        }
    }
    private let roles = ["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXSlider", "AXTextField", "AXStaticText", "AXLink", "AXSwitch"]
    private func elements(_ root: DriverLocalNode) -> [DriverLocalNode] {
        var found: [DriverLocalNode] = []
        func walk(_ node: DriverLocalNode, _ depth: Int) {
            if depth > 12 || found.count > 300 { return }
            // Never expose secure field metadata, including descendants.
            if node.text("AXRole") == "AXSecureTextField" || node.text("AXSubrole") == "AXSecureTextField" { return }
            if roles.contains(node.text("AXRole")) { found.append(node) }
            for child in node.nodes() { walk(child, depth + 1) }
        }
        walk(root, 0); return found
    }
    private func readWindow(_ win: DriverLocalNode) -> [DriverObject] {
        elements(win).enumerated().map { index, node in
            let role = String(node.text("AXRole").dropFirst(2))
            let text = ["AXTitle", "AXDescription", "AXValue", "AXHelp", "AXIdentifier"].compactMap { key -> String? in
                guard let value = try? node.value(key) else { return nil }
                let text = driverBoolean(value).map { $0 ? "true" : "false" } ?? String(describing: value)
                return text.isEmpty || ["group", "text", "button", "image", "scroll area"].contains(text) ? nil : text
            }.joined(separator: " · ")
            var fallback = "\(role) \(index)"
            if let origin = try? win.point("AXPosition"), let pos = try? node.point("AXPosition") { fallback = "\(role) at (\(Int((pos.x - origin.x).rounded())), \(Int((pos.y - origin.y).rounded())))" }
            return ["element": index, "role": role, "text": text.isEmpty ? fallback : text]
        }
    }
    private func menu(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        guard let op = args["op"] as? String else { throw LocalToolError("unknown op") }
        let allowed = args["caller"] as? String == "menu_bar" ? ["apps", "open", "choose", "press", "close"]
            : args["caller"] as? String == "notifications" ? ["notifications", "notify-press"] : []
        guard allowed.contains(op) else { throw LocalToolError("Invalid menu helper caller or op") }
        if op == "apps" {
            var names: [String] = [], firstError: Error?, readable = 0
            for app in io.applications() where !io.own(app) {
                do {
                    let root = try io.root(app); readable += 1
                    if extrasBar(root) != nil { names.append(app["name"] as? String ?? "") }
                } catch { if firstError == nil { firstError = error } }
            }
            if readable == 0, let error = firstError { throw error }
            return ["ok": true, "apps": names]
        }
        if ["notifications", "notify-press"].contains(op) { return try notifications(args, io) }
        // Only the unwitnessed direct fixture still exercises the old numbered press.
        if op == "press", io.fixture == nil || io.witnessListening {
            throw LocalToolError("Glide can't press a menu bar popover by number yet. Nothing was sent. Use js in the app's own window if it has one, or ask the person to click the icon.")
        }
        guard let name = args["app"] as? String, !name.isEmpty else { throw LocalToolError("menu_bar needs app") }
        if args["item"] != nil && driverInteger(args["item"]) == nil { throw LocalToolError("Invalid status item index") }
        if op == "choose", (args["path"] as? [String])?.isEmpty != false { throw LocalToolError("choose needs a menu path") }
        let (app, root, items) = try status(name, io), index = driverInteger(args["item"]) ?? 0
        guard index >= 0, index < items.count else { throw LocalToolError("no status item \(index); this app has \(items.count). Read again.") }
        let item = items[index], appKey = app["appId"] as? String ?? name
        try io.requireStatusInput(args, app: app)
        if op == "choose", let seen = listedIcons[appKey]?[index] {
            guard let native = item.native, seen.same(DriverNode(native)) else {
                throw LocalToolError("The menu bar icon changed. Read again before choosing.")
            }
        }
        if op == "close" {
            if io.fixture == nil {
                try item.act("AXPress")
                return ["ok": true, "app": name, "click": "sent", "requiresRead": true]
            }
            // D111: close never claims closure. It reports the Cancel it sent or
            // the refusal (and any popover click), and the menu bar must be read
            // before continuing.
            var result: DriverObject = ["ok": true, "app": name, "requiresRead": true]
            if let menu = menus(item).first {
                do { try menu.act("AXCancel"); result["cancel"] = "sent" }
                catch {
                    result["cancel"] = "refused"
                    result["error"] = (error as? LocalToolError)?.message ?? (error as? DriverFault)?.code ?? "AXCancel failed"
                }
            }
            if io.fixture == nil || io.witnessListening {
                let hint = "A popover may still be open. Ask the person to click the icon or beside the popover to close it."
                if result["cancel"] == nil { throw LocalToolError(hint) }
                result["note"] = hint
            } else if !popovers(root).isEmpty {
                try io.realClick(item, args: args); result["click"] = "sent"
            }
            return result
        }
        if op == "press" {
            guard let win = popovers(root).last else { throw LocalToolError("\(name) has no open window from its status item; use open first") }
            let nodes = elements(win)
            guard let n = driverInteger(args["element"]), n >= 0, n < nodes.count else { throw LocalToolError("no element \(args["element"] ?? "undefined")") }
            let observer = DriverValueObservation(nodes[n].native)
            let revision = observer?.checkpoint() ?? 0
            // gdl1-opus: the window's rows changing also ends the wait.
            let pressedBefore = readWindow(win)
            try nodes[n].act("AXPress")
            for _ in 0..<10 {
                if popovers(root).isEmpty || observer.map({ $0.checkpoint() != revision }) == true { break }
                if popovers(root).last.map({ !(readWindow($0) as NSArray).isEqual(to: pressedBefore) }) ?? true { break }
                try io.sleep(0.03)
            }
            return ["ok": true, "app": name, "pressed": n, "elements": popovers(root).last.map(readWindow) ?? []]
        }
        guard ["open", "choose"].contains(op) else { throw LocalToolError("unknown op \(op)") }
        let fixtureMenu = io.fixture != nil && !menus(item).isEmpty
        let before = io.fixture == nil ? 0 : popovers(root).count
        do { try item.act("AXPress") }
        catch {
            // The gate can identify a menu and then lose its publication proof.
            if let menu = io.openedStatusMenu?.ax {
                do { try DriverLocalNode(menu, io).act("AXCancel") }
                catch let fault as DriverFault { throw fault }
                catch { throw LocalToolError("The menu may still be open.") }
            }
            throw error
        }
        // Only the gate's observed menu may supply a live read. A confirmed
        // panel need not have an AXWindows entry. Never click to find out.
        if io.fixture == nil && io.openedStatusMenu == nil {
            if op == "choose" { throw LocalToolError("The icon opened a panel. Use close to dismiss it.") }
            return ["ok": true, "app": name, "opened": "window", "elements": []]
        }
        func wait(_ seconds: Double) throws -> Bool {
            for _ in 0..<Int(seconds * 10) { try io.sleep(0.1); if popovers(root).count > before { return true } }; return false
        }
        if io.fixture != nil && !fixtureMenu {
            let opened = try wait(0.6)
            if !opened { try io.realClick(item, args: args); _ = try wait(1.5) }
        }
        if let first = io.openedStatusMenu?.ax.map({ DriverLocalNode($0, io) }) ?? (fixtureMenu ? menus(item).first : nil) {
            let rows: [DriverObject]
            do {
                if op == "choose" {
                    let path = args["path"] as? [String] ?? []
                    var menu = first
                    for (at, title) in path.enumerated() {
                        guard let mi = menu.nodes().first(where: { $0.text("AXTitle") == title }) else { throw LocalToolError("no menu item \"\(title)\"") }
                        if at == path.count - 1 { try mi.act("AXPress"); return ["ok": true, "app": name, "chose": path] }
                        guard let next = menus(mi).first else { throw LocalToolError("no submenu \"\(title)\"") }
                        if io.fixture == nil { try mi.act("AXPress") }
                        menu = next
                    }
                    throw LocalToolError("choose needs a menu path")
                }
                if let opened = io.openedStatusMenu {
                    guard let read = try io.request.gateRuntime?.core.readStatusMenu(opened, request: io.request) else {
                        throw LocalToolError("The menu couldn't be read.")
                    }
                    rows = read
                } else { rows = fixtureMenuRows(first) }
            } catch let failure {
                // A submenu retains the root for cleanup. Claiming the leaf consumes it.
                if io.openedStatusMenu != nil || (fixtureMenu && op == "choose") {
                    do { try first.act("AXCancel") }
                    catch let fault as DriverFault { throw fault }
                    catch { throw LocalToolError("The menu may still be open.") }
                }
                if let fault = failure as? DriverFault, fault.code == "AX_UNAVAILABLE" {
                    throw LocalToolError("The menu couldn't be read.")
                }
                throw failure
            }
            // Cancel rechecks the exact opening after the recursive read.
            do { try first.act("AXCancel") }
            catch let fault as DriverFault { throw fault }
            catch { throw LocalToolError("Couldn't dismiss the menu. It may still be open.") }
            if let native = item.native {
                listedIcons[appKey, default: [:]][index] = DriverNode(native)
            }
            return ["ok": true, "app": name, "opened": "menu", "menu": rows]
        }
        let wins = popovers(root)
        if op == "choose" { throw LocalToolError("\(name)'s status item opened a \(wins.isEmpty ? "nothing visible" : "window"), not a menu") }
        if let win = wins.last { return ["ok": true, "app": name, "opened": "window", "elements": readWindow(win)] }
        return ["ok": true, "app": name, "opened": "nothing visible"]
    }
    // Keep only the last list in this helper session. DriverLocalNode itself would retain the request.
    private typealias ListedBanner = (node: DriverNode, texts: [String], actions: [String])
    private var listedBanners: (pid: Int, start: String, rows: [ListedBanner])?
    private func notifications(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        let listing = args["op"] as? String == "notifications"
        let stale = LocalToolError("The banner or process changed or wasn't listed. Nothing was sent. List notifications again.")
        if listing { listedBanners = nil }
        let app = io.applications().first {
            localEqual($0["name"] as? String ?? "", "NotificationCenter") ||
            URL(fileURLWithPath: $0["executable"] as? String ?? "").lastPathComponent == "NotificationCenter"
        }
        let pid = driverInteger(app?["pid"])
        let start = pid.flatMap(io.processStart)
        if listedBanners?.pid != pid || listedBanners?.start != start { listedBanners = nil }
        var found: [(node: DriverLocalNode, row: ListedBanner, buttons: [(String, String)])] = []
        func walk(_ node: DriverLocalNode, _ depth: Int) {
            if depth > 8 { return }
            if node.text("AXRole") == "AXSecureTextField" || node.text("AXSubrole") == "AXSecureTextField" { return }
            let actions = node.actions()
            let buttons = actions.compactMap { action -> (String, String)? in
                let name = String(action.split(separator: "\n", omittingEmptySubsequences: false).first ?? "")
                return name.hasPrefix("Name:") ? (String(name.dropFirst(5)), action) : nil
            }
            let texts = node.nodes().filter { $0.text("AXRole") == "AXStaticText" }.map { $0.text("AXValue") }.filter { !$0.isEmpty }
            if !buttons.isEmpty && !texts.isEmpty {
                let element = node.native.map(DriverNode.init) ?? DriverNode(fake: node.fake ?? [:], path: "")
                found.append((node, (element, texts, actions), buttons))
                return
            }
            for child in node.nodes() { walk(child, depth + 1) }
        }
        if let app = app { for win in try io.root(app).nodes("AXWindows") { walk(win, 0) } }
        if listing {
            if let pid, let start { listedBanners = (pid, start, found.map { $0.row }) }
            return ["ok": true, "banners": found.enumerated().map { index, b in ["banner": index, "texts": b.row.texts, "buttons": b.buttons.map { $0.0 }] as DriverObject }]
        }
        guard let app, let index = driverInteger(args["banner"]), let listed = listedBanners,
              listed.rows.indices.contains(index), found.indices.contains(index),
              listed.rows[index].node.same(found[index].row.node),
              listed.rows[index].texts == found[index].row.texts, listed.rows[index].actions == found[index].row.actions else {
            listedBanners = nil
            throw stale
        }
        let b = found[index]
        guard let name = args["button"] as? String else { throw LocalToolError("A banner button name is required") }
        guard let button = b.buttons.first(where: { $0.0 == name }) else { throw LocalToolError("banner \(index) has no \"\(name)\" button; it has \(b.buttons.map { $0.0 }.joined(separator: ", "))") }
        try b.node.refuseClipboardNotification(button.0)
        do { try io.verifyBoundProcess(args, app) }
        catch { listedBanners = nil; throw stale }
        try b.node.act(button.1); return ["ok": true, "pressed": name, "banner": index]
    }

    private func document(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        guard let appID = args["appId"] as? String, !appID.isEmpty, let path = args["path"] as? String, path.hasPrefix("/") else { throw LocalToolError("Invalid open-file target") }
        if args["op"] as? String == "open" {
            // Parent openDocument validates policy and lstat immediately before
            // this call. Repeat the file checks at the native dispatch boundary.
            let actual = try driverOpenDocumentPath(path, appID: appID)
            if args["boundProcess"] != nil {
                let running = io.applications().filter { $0["appId"] as? String == appID }
                guard running.count == 1 else { throw LocalToolError("The target process changed", selectionCritical: true) }
                try io.verifyBoundProcess(args, running[0])
            }
            return try openDocument(args, io, appID: appID, path: path, actual: actual)
        }
        return try documentMatches(appID: appID, path: path, io)
    }

    // The open_file document checks, shared by the open-file tool and (gsaf2, D45) a stopped app's background launch
    // with that document: no script, app or installer, no app that runs what it opens, none of sleight's own settings,
    // and only a regular, nonexecutable file. Nil when the file may be opened.
    static func documentRefusal(_ path: String, appID: String) -> String? {
        guard path.hasPrefix("/"), !appID.isEmpty else { return "Invalid open-file target" }
        let runnable = ["command", "tool", "sh", "bash", "zsh", "csh", "ksh", "fish", "py", "pyc", "pyw", "rb", "pl", "php", "js", "mjs", "jar", "app", "pkg", "mpkg", "dmg", "scpt", "scptd", "applescript", "workflow", "action", "shortcut", "terminal", "osax", "plugin", "kext", "so", "dylib"]
        let launchers = ["org.python.pythonlauncher", "com.apple.jarlauncher", "com.apple.installer", "com.apple.archiveutility", "com.apple.scriptmenuapp", "com.apple.automator.runner", "com.apple.shortcuts", "com.apple.systemevents", "com.apple.applescriptutility", "com.apple.terminal", "com.googlecode.iterm2"]
        guard !runnable.contains(URL(fileURLWithPath: path).pathExtension.lowercased()), !launchers.contains(appID.lowercased()) else { return "open_file doesn't open scripts, apps or installers or apps that run them" }
        let actual = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
            if [path, actual].contains(where: { $0.precomposedStringWithCanonicalMapping.lowercased().range(of: "/library/application support/sleight(?:/|$)", options: .regularExpression) != nil }) { return "open_file doesn't open sleight's own settings files; only the user changes them." }
        var info = stat()
        guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o111 == 0 else { return "open_file needs a regular, nonexecutable file" }
        return nil
    }

    private func openDocument(_ args: DriverObject, _ io: DriverLocalIO, appID: String, path: String, actual: String) throws -> DriverObject {
            // An already-open document needs the same AXRaise/AXMain operation
            // as select_window. A background LaunchServices open does not raise it.
            let running = io.applications().filter { $0["appId"] as? String == appID }
            if running.count == 1, let root = try? io.root(running[0]) {
                let url = URL(fileURLWithPath: actual).absoluteString
                let matches = root.nodes("AXWindows").prefix(64).filter { localFile($0.text("AXDocument")) == localFile(url) }
                if matches.count == 1 {
                    var selection: DriverObject = ["app": appID, "expectedAppId": appID, "url": url]
                    selection["boundProcess"] = args["boundProcess"]
                    do {
                        let result = try select(selection, io)
                        if driverInteger((result["identity"] as? DriverObject)?["windowNumber"]) != nil { return result }
                    } catch let error as LocalToolError where !error.selectionCritical {
                        // An unavailable raise preserves the ordinary background open.
                    }
                    try io.request.check()
                    try io.verifyBoundProcess(args, running[0])
                }
            }
            // The launch already sent this file. Leave confirmation to the relay's window read.
            if driverBoolean(args["documentSent"]) == true { return ["ok": true] }
            if io.fixture != nil { io.events.append(["open", appID, path]); return ["ok": true] }
            guard let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: appID),
                  Bundle(url: appURL)?.bundleIdentifier == appID else { throw LocalToolError("The resolved application changed") }
            try io.request.check(); try io.request.admitConvertedInput()
            // T4 (P11): the gate opens the document in the background with the
            // exact application identity (D45: "in the background (open -g, as
            // the engine does)"). Base checks above stay (D83).
            let identity = try DriverIdentityBudget.within(io.request.deadline) { try DriverAppIdentity.disk(appURL) }
            guard identity.bundleId == appID else { throw LocalToolError("The resolved application changed") }
            try io.gate(.openDocument(DiskIdentity(identity), URL(fileURLWithPath: path)), failure: "The document did not open")
            try io.request.check()
            return ["ok": true]
    }

    private func documentMatches(appID: String, path: String, _ io: DriverLocalIO) throws -> DriverObject {
        let apps = io.applications().filter { $0["appId"] as? String == appID }
        guard apps.count == 1, apps[0]["hidden"] as? Bool == false else { return ["ok": true, "matches": false] }
        guard let root = try? io.root(apps[0]), (try? root.value("AXWindows")) != nil else { return ["ok": false, "matches": false] }
        let wins = root.nodes("AXWindows")
        guard wins.count <= 64 else { return ["ok": false, "matches": false] }
        let expected = URL(fileURLWithPath: path).absoluteString
        return ["ok": true, "matches": wins.contains { $0.text("AXDocument") == expected && $0.bool("AXMinimized") == false && $0.bool("AXVisible") == true && $0.bool("AXMain") == true }]
    }

    private func menuState(_ app: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        io.axDeadline = 0.2
        if let state = io.fixture?["menuState"] as? DriverObject { return state }
        let root = try io.root(app), bar = root.node("AXMenuBar")
        var state: DriverObject = ["selected": NSNull(), "open": NSNull()]
        if let bar = bar, (try? bar.value("AXChildren")) != nil { state["selected"] = bar.nodes().contains { $0.bool("AXSelected") == true } }
        if (try? root.value("AXChildren")) != nil {
            let focus = root.node("AXFocusedUIElement")?.text("AXRole") ?? ""
            state["open"] = root.nodes().contains { $0.text("AXRole") == "AXMenu" } || ["AXMenu", "AXMenuItem"].contains(focus)
        }; return state
    }
    private func escape(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        var posted = false
        var released = false
        var releaseError: String?
        do {
            let check = args["op"] as? String == "check", lease = args["lease"] as? DriverObject
            let driverIdentity = args["driverIdentity"] as? DriverObject
            guard let appID = args["appId"] as? String, !appID.isEmpty, let pid = driverInteger(args["pid"]), pid > 0, pid <= Int32.max,
                  driverIdentity != nil || (args["processStart"] as? Double)?.isFinite == true else { throw LocalToolError("Invalid stuck-menu Escape target") }
            if args["driverIdentity"] != nil && driverIdentity == nil { throw LocalToolError("Invalid stuck-menu Escape target") }
            if let identity = driverIdentity {
                guard identity["bundleId"] as? String == appID, driverInteger(identity["pid"]) == pid,
                      identity["processStart"] as? String == args["processStart"] as? String else { throw LocalToolError("Invalid stuck-menu Escape target") }
                _ = try io.boundIdentity(identity)
            }
            let quiet = args["quietSeconds"] as? Double ?? 0, wait = args["waitSeconds"] as? Double ?? -1
            if !check && (lease?["path"] as? String == nil || (lease?["token"] as? String ?? "").isEmpty || !(0.5...5).contains(quiet) || !(0...2).contains(wait)) { throw LocalToolError("Invalid stuck-menu Escape target") }
            let resultAt = args["resultAt"] as? Double
            if driverIdentity != nil && !check && resultAt == nil { throw LocalToolError("Invalid stuck-menu Escape target") }
            if args["resultAt"] != nil && (resultAt == nil || !resultAt!.isFinite || resultAt! <= 0) { throw LocalToolError("Invalid stuck-menu Escape target") }
            let age = resultAt.map { (Date().timeIntervalSince1970 * 1000 - $0) / 1000 }
            let started = io.fixture != nil ? io.elapsed : ProcessInfo.processInfo.systemUptime
            func checkResultIdle() throws {
                guard let age = age else { return }
                let elapsed = (io.fixture != nil ? io.elapsed : ProcessInfo.processInfo.systemUptime) - started
                if age < 0 { throw LocalToolError("User input at the Mac") }
                if !(try io.idle() >= age + elapsed) { throw LocalToolError("User input at the Mac") }
            }
            let apps = io.applications().filter { $0["appId"] as? String == appID }
            guard apps.count == 1 else { throw LocalToolError("Stuck-menu Escape needs one running app") }
            let app = apps[0]
            guard driverInteger(app["pid"]) == pid,
                  driverIdentity != nil || app["processStart"] as? Double == args["processStart"] as? Double else { throw LocalToolError("The target process changed") }
            let kernelStart = io.fixture == nil ? driverStart(pid_t(pid)) : nil
            if io.fixture == nil && kernelStart == nil { throw LocalToolError("The target process changed") }
            if let line = io.ownLine(app) { throw LocalToolError(line) }
            if check {
                var result = try menuState(app, io)
                if let identity = driverIdentity { _ = try io.boundIdentity(identity) }
                result["ok"] = true; return result
            }
            try checkResultIdle()
            var waited: Double = 0
            while true {
                let idle = try io.idle(); if idle >= quiet { break }
                let step = max(0.1, quiet - (idle.isFinite ? idle : 0))
                if waited + step > wait { throw LocalToolError("User input at the Mac") }
                try io.sleep(step); waited += step
            }
            func checkLease() throws {
                try io.checkInputLease(lease, appID: appID, pid: pid, identity: driverIdentity)
            }
            try checkLease()
            let before = try menuState(app, io)
            guard before["selected"] as? Bool == true, before["open"] as? Bool == false else { throw LocalToolError("The menu bar shows no stuck menu") }
            // Recheck the running process after the HID wait and AX read.
            guard let current = io.applications().first(where: { driverInteger($0["pid"]) == pid }),
                  current["appId"] as? String == appID,
                  driverIdentity != nil || current["processStart"] as? Double == args["processStart"] as? Double,
                  io.fixture != nil || driverStart(pid_t(pid)) == kernelStart else { throw LocalToolError("The target process changed") }
            if let identity = driverIdentity { _ = try io.boundIdentity(identity) }
            try checkLease()
            if let identity = driverIdentity { try io.requireFixtureVisibility(identity, pid: pid) }
            try checkResultIdle()
            guard try io.idle() >= quiet else { throw LocalToolError("User input at the Mac") }
            let postDown: () throws -> Void
            let postUp: () throws -> Void
            if io.fixture != nil {
                postDown = { io.events.append(["key", pid, 53, true, 0]) }
                postUp = {
                    io.events.append(["release-attempt", pid])
                    if io.fixture?["escapeReleaseFails"] as? Bool == true { throw LocalToolError("Escape release failed") }
                    io.events.append(["key", pid, 53, false, 0])
                }
            } else {
                guard let source = CGEventSource(stateID: .privateState),
                      let down = CGEvent(keyboardEventSource: source, virtualKey: 53, keyDown: true),
                      let up = CGEvent(keyboardEventSource: source, virtualKey: 53, keyDown: false) else { throw LocalToolError("Cannot create Escape event") }
                down.flags = []; up.flags = []
                _ = (down, up) // The gate builds the Escape pair itself.
                // T5: the down is the gate's key Hold; the up is that Hold's unhold.
                var hold: DriverGateHold?
                postDown = {
                    hold = try io.gate(.key(KeyStroke(keyCode: 53, flags: 0)), failure: "Escape failed")
                    if hold == nil { throw LocalToolError("Escape was not confirmed; read the menu state before trying again") }
                }
                postUp = {
                    guard let held = hold else { throw LocalToolError("Escape release unconfirmed") }
                    hold = nil; try DriverGate.unhold(held)
                }
            }
            func release() {
                do {
                    // No AX, window, lease or deadline gate may prevent cleanup.
                    if let identity = driverIdentity { try io.verifyReleaseProcess(identity) }
                    else if io.fixture == nil {
                        guard let start = kernelStart, driverStart(pid_t(pid)) == start else { throw LocalToolError("The target process changed") }
                    }
                    try postUp(); released = true
                } catch {
                    releaseError = (error as? LocalToolError)?.message ?? String(describing: error)
                }
            }
            try io.request.check()
            try checkResultIdle()
            guard try io.idle() >= quiet else { throw LocalToolError("User input at the Mac") }
            try io.request.admitConvertedInput()
            try io.request.personWatch?.admitPIDRoute(); try io.request.checkInputTicket(.key)
            try postDown(); posted = true
            do {
                if io.fixture?["escapeWaitFails"] as? Bool == true { throw LocalToolError("Escape wait failed") }
                try io.sleep(0.03)
            } catch {
                // Preserve the original fault and the separate cleanup outcome.
                release()
                throw error
            }
            release()
            if let releaseError = releaseError { throw LocalToolError(releaseError) }
            func selection() -> Any { io.fixture?["afterEscape"] ?? (try? menuState(app, io)["selected"]) ?? NSNull() }
            var selected = selection()
            for _ in 0..<5 {
                if selected as? Bool == false { break }
                try io.sleep(0.03)
                selected = selection()
            }
            return ["ok": true, "posted": true, "released": released, "selected": selected]
        } catch {
            var result: DriverObject = ["ok": false, "posted": posted, "error": (error as? LocalToolError)?.message ?? (error as? DriverFault)?.message ?? "Stuck-menu Escape failed"]
            if posted {
                result["released"] = released
                if let releaseError = releaseError { result["releaseError"] = releaseError }
            }
            return result
        }
    }

    private func front(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        func identity(_ app: DriverObject?) -> Bool { app?["bundleId"] as? String != nil && !(app?["bundleId"] as? String ?? "").isEmpty && (driverInteger(app?["pid"]) ?? 0) > 0 }
        func same(_ a: DriverObject?, _ b: DriverObject?) -> Bool { identity(a) && identity(b) && a?["bundleId"] as? String == b?["bundleId"] as? String && driverInteger(a?["pid"]) == driverInteger(b?["pid"]) }
        func observe(_ selector: String, _ previous: DriverObject? = nil) -> DriverObject {
            if let fixture = io.fixture { return fixture["frontState"] as? DriverObject ?? [:] }
            let time = ProcessInfo.processInfo.systemUptime
            func info(_ app: NSRunningApplication?) -> DriverObject? {
                guard let app = app, !app.isTerminated, let id = app.bundleIdentifier else { return nil }
                return ["bundleId": id, "pid": Int(app.processIdentifier), "app": app.localizedName ?? ""]
            }
            var state: DriverObject = ["time": time, "targets": io.matches(selector, insensitive: true).map { ["bundleId": $0["appId"] ?? "", "pid": $0["pid"] ?? 0, "app": $0["name"] ?? ""] },
                "idleSeconds": (try? io.targetQuiet?()) ?? 0]
            state["front"] = info(NSWorkspace.shared.frontmostApplication)
            if let pid = driverInteger(previous?["pid"]) { state["previous"] = info(NSRunningApplication(processIdentifier: pid_t(pid))) }; return state
        }
        func quiet(_ state: DriverObject, _ call: DriverObject) -> Bool {
            guard let time = state["time"] as? Double, let idle = state["idleSeconds"] as? Double, let started = call["started"] as? Double else { return false }
            return time.isFinite && idle.isFinite && time >= started && time - started < 600 && idle >= time - started
        }
        func processStart(_ pid: pid_t, _ state: DriverObject) -> String? {
            if io.fixture != nil { return (state["processStarts"] as? [String: String])?[String(pid)] }
            return driverStart(pid)
        }
        func revisions(_ state: DriverObject, owner: pid_t? = nil) -> (activation: UInt64, space: UInt64, owner: UInt64?)? {
            if io.fixture != nil {
                guard let activation = driverInteger(state["activationRevision"]).flatMap(UInt64.init(exactly:)),
                      let space = driverInteger(state["spaceRevision"]).flatMap(UInt64.init(exactly:)) else { return nil }
                let owned = owner.flatMap { driverInteger(state["activatedPID"]) == Int($0) ? activation : nil }
                return (activation, space, owned)
            }
            if let owner { return DriverLaunchObserver.shared.revisions(afterActivating: owner) }
            let revision = DriverLaunchObserver.shared.revisions()
            return (revision.activation, revision.space, nil)
        }
        func pid(_ app: DriverObject) -> pid_t? { driverInteger(app["pid"]).flatMap(pid_t.init(exactly:)) }
        if args["action"] as? String == "begin" {
            guard let selector = args["selector"] as? String, !selector.isEmpty else { return [:] }
            let before = io.fixture == nil ? DriverLaunchObserver.shared.revisions() : nil
            let state = observe(selector)
            guard let front = state["front"] as? DriverObject, identity(front), (state["targets"] as? [DriverObject])?.isEmpty == true,
                  let time = state["time"] as? Double, time.isFinite, let idle = state["idleSeconds"] as? Double, idle.isFinite else { return [:] }
            if frontOrder.count >= 128 { frontCalls.removeValue(forKey: frontOrder.removeFirst()) }
            let token = io.fixture?["token"] as? String ?? UUID().uuidString; frontOrder.append(token)
            var call: DriverObject = ["selector": selector, "previous": front, "started": time, "armed": false]
            if let previousPID = pid(front), let previousStart = processStart(previousPID, state), let revision = revisions(state),
               before.map({ $0.activation == revision.activation && $0.space == revision.space }) ?? true {
                call["previousStart"] = previousStart
                call["activationRevision"] = revision.activation
                call["spaceRevision"] = revision.space
            }
            frontCalls[token] = call
            return ["token": token]
        }
        guard let token = args["token"] as? String, var call = frontCalls[token], let selector = call["selector"] as? String, let previous = call["previous"] as? DriverObject else { return ["armed": false, "restored": false] }
        func consume() { frontCalls.removeValue(forKey: token); frontOrder.removeAll { $0 == token } }
        if args["action"] as? String == "arm" {
            let state = observe(selector, previous)
            if call["armed"] as? Bool == true || !same(state["front"] as? DriverObject, previous) || (state["targets"] as? [DriverObject])?.isEmpty != true || !quiet(state, call) { consume(); return ["armed": false] }
            if let previousPID = pid(previous), let previousStart = call["previousStart"] as? String,
               let revision = revisions(state), revision.activation == call["activationRevision"] as? UInt64,
               revision.space == call["spaceRevision"] as? UInt64, processStart(previousPID, state) == previousStart {
                call["gateArmedAt"] = state["time"]
            }
            call["armed"] = true; frontCalls[token] = call; return ["armed": true]
        }
        consume()
        guard args["action"] as? String == "finish", args["success"] as? Bool == true, call["armed"] as? Bool == true else { return ["restored": false] }
        let state = observe(selector, previous), targets = state["targets"] as? [DriverObject] ?? []
        guard targets.count == 1, same(state["front"] as? DriverObject, targets.first), same(state["previous"] as? DriverObject, previous),
              identity(targets.first), targets[0]["bundleId"] as? String != previous["bundleId"] as? String,
              driverInteger(targets[0]["pid"]) != driverInteger(previous["pid"]), quiet(state, call) else { return ["restored": false] }
        // The restore authority comes from the consumed native transition.
        // It is visible only to admission for this finish request.
        if let priorPID = pid(previous), let priorStart = call["previousStart"] as? String,
           processStart(priorPID, state) == priorStart, let ownedPID = pid(targets[0]),
           let ownedStart = processStart(ownedPID, state), let armedAt = call["gateArmedAt"] as? Double,
           let initialActivation = call["activationRevision"] as? UInt64, let initialSpace = call["spaceRevision"] as? UInt64,
           let revision = revisions(state, owner: ownedPID), revision.owner == revision.activation,
           revision.activation == (initialActivation &+ 1), revision.space == initialSpace {
            let proof = ArmedRestore(previousPID: priorPID, previousStart: priorStart, ownedPID: ownedPID, ownedStart: ownedStart,
                activationRevision: revision.activation, spaceRevision: revision.space, armedAt: armedAt, token: token)
            pendingFrontRestore = (io.request.inputTicketOwner, proof)
        }
        defer { pendingFrontRestore = nil }
        if io.fixture != nil {
            io.events.append(["activate", previous]); if io.fixture?["activationOK"] as? Bool == false { return ["restored": false] }
        } else {
            guard let pid = driverInteger(previous["pid"]), let app = NSRunningApplication(processIdentifier: pid_t(pid)),
                  !app.isTerminated, app.bundleIdentifier == previous["bundleId"] as? String else { return ["restored": false] }
            try io.request.check(); try io.request.admitConvertedInput()
            // T6 (P12): the armed single-use transition, front app, identities and
            // quiet checks above stay (D83). The restore names exactly the proof the
            // consumed native transition recorded for this request (pin 93b160df9);
            // without one nothing is posted.
            guard let armed = pendingFrontRestore?.proof, pendingFrontRestore?.owner == io.request.inputTicketOwner,
                  armed.previousPID == app.processIdentifier, armed.token == token else { return ["restored": false] }
            do { try io.gate(.restoreFront(armed), failure: "restore failed") } catch { return ["restored": false] }
            var confirmed = false
            for _ in 0..<10 {
                try io.sleep(0.01)
                if let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier == app.processIdentifier,
                   front.bundleIdentifier == previous["bundleId"] as? String { confirmed = true; break }
            }
            if !confirmed { return ["restored": false] }
        }
        var result = previous; result["restored"] = true; return result
    }

    private var spacesBindingTried = false
    private var connection: Int32 = 0
    private func heldWindows(_ ids: [Int], _ io: DriverLocalIO) -> Int? {
        if let fixture = io.fixture {
            guard let spaces = fixture["spaces"] as? DriverObject else { return nil }
            if !spacesBindingTried {
                spacesBindingTried = true; io.events.append(["bind", "CGSMainConnectionID"])
                connection = fixture["bindThrows"] as? Bool == true ? 0 : Int32(driverInteger(fixture["connection"]) ?? 7)
            }
            guard connection > 0 else { return nil }
            var count = 0
            for id in ids {
                guard id > 0 else { return nil }; io.events.append(["spaces", Int(connection), 7, id])
                guard let list = spaces[String(id)] as? [Any] else { return nil }; if !list.isEmpty { count += 1 }
            }; return count
        }
        // Design 4.1 moves the Spaces read's dynamic bridge into the gate
        // source, and the core authorizes no dynamic bridge yet. Until ggate2
        // provides that read, the probe reports the count as unknown.
        return nil
    }
    private func probe(_ args: DriverObject, _ io: DriverLocalIO) throws -> DriverObject {
        if io.fixture?["trusted"] as? Bool == false || io.fixture == nil && !AXIsProcessTrusted() { return ["status": "denied"] }
        guard let selector = args["app"] as? String, !selector.isEmpty else { return ["status": "unknown"] }
        let apps = io.matches(selector, insensitive: true)
        if apps.isEmpty { return ["status": "absent"] }
        guard apps.count == 1, let pid = driverInteger(apps[0]["pid"]) else { return ["status": "unknown"] }
        let app = apps[0], rows = io.cg(pid).filter {
            guard $0.layer == 0, $0.alpha > 0, let b = $0.row["kCGWindowBounds"] as? DriverObject else { return false }
            return (b["Width"] as? Double ?? 0) >= 100 && (b["Height"] as? Double ?? 0) >= 100
        }
        let accessory = app["accessory"] as? Bool == true
        var result: DriverObject = ["hidden": app["hidden"] as? Bool ?? false, "menuBarOnly": accessory,
            "onScreen": rows.filter(\.onScreen).count, "allWindows": rows.count]
        // Keep INT14's health identity metadata when the same probe uses RT15.
        result["windowNumbers"] = rows.map { $0.id as Any? ?? NSNull() }
        if let start = app["processStart"] as? Double, start.isFinite, start > 0 { result["processStart"] = start }
        if accessory { result["app"] = app["name"] ?? "" }
        if let count = heldWindows(rows.map { $0.id ?? 0 }, io) { result["spaceWindows"] = count }
        if let fixture = io.fixture { result["fullScreenSpace"] = fixture["fullScreen"] as? Bool ?? false }
        else if let front = NSWorkspace.shared.frontmostApplication {
            let node = DriverLocalNode(AXUIElementCreateApplication(front.processIdentifier), io)
            if let win = node.node("AXFocusedWindow") { result["fullScreenSpace"] = win.bool("AXFullScreen") ?? false }
        }
        io.axDeadline = args["deadlineSeconds"] as? Double ?? 0.5
        guard io.axDeadline.isFinite, io.axDeadline > 0, io.axDeadline <= 3 else { throw DriverFault("INVALID_PARAMS", site: .toolsInvalidParams2) }
        var windows: [DriverLocalNode] = [], error = 0
        if let fixture = io.fixture {
            io.events.append(["create", pid]); io.events.append(["deadline", io.axDeadline])
            if fixture["timeoutError"] as? Int != nil && fixture["timeoutError"] as? Int != 0 { result["status"] = "unknown"; return result }
            io.events.append(["read", "AXWindows"])
            error = fixture["error"] as? Int ?? 0
            if error == 0 { windows = try io.root(app).nodes("AXWindows") }
        } else {
            let node = AXUIElementCreateApplication(pid_t(pid)); var values: CFTypeRef?
            guard AXUIElementSetMessagingTimeout(node, Float(min(io.axDeadline, io.request.remaining))) == .success else { result["status"] = "unknown"; return result }
            let status = AXUIElementCopyAttributeValue(node, "AXWindows" as CFString, &values); error = Int(status.rawValue)
            if status == .success { windows = (values as? [AXUIElement] ?? []).map { DriverLocalNode($0, io) } }
        }
        result["pid"] = pid
        if error != 0 { result["status"] = error == -25204 ? "timeout" : error == -25211 ? "denied" : "unknown"; result["error"] = error; return result }
        result["status"] = "responding"; result["windows"] = windows.count
        result["minimized"] = windows.filter { if io.fixture != nil { io.events.append(["read", "AXMinimized"]) }; return $0.bool("AXMinimized") == true }.count
        if windows.count > 1 && windows.count <= 64 {
            let titles = windows.map { try? $0.value("AXTitle") as? String }
            if titles.allSatisfy({ $0 != nil }) { result["windowTitles"] = titles.map { $0! } }
        }
        if windows.isEmpty && !rows.isEmpty && rows.allSatisfy({ $0.title == "Save Panel Accessory View" }) {
            result["savePanelOnly"] = true; result["app"] = app["name"] ?? ""
            result["savePanelWindowIds"] = rows.compactMap(\.id).filter { $0 > 0 }
        }; return result
    }
    private func taps(_ io: DriverLocalIO) throws -> DriverObject {
        if let fixture = io.fixture { return ["ok": true, "taps": filterTaps(fixture["taps"] as? [DriverObject] ?? [], io)] }
        var count: UInt32 = 0
        guard CGGetEventTapList(0, nil, &count) == .success, count <= 16384 else { throw LocalToolError("CGGetEventTapList failed") }
        if count == 0 { return ["ok": true, "taps": []] }
        var entries = [CGEventTapInformation](repeating: CGEventTapInformation(), count: Int(count)), actual: UInt32 = 0
        let status = entries.withUnsafeMutableBufferPointer { CGGetEventTapList(count, $0.baseAddress, &actual) }
        guard status == .success, actual <= count else { throw LocalToolError("CGGetEventTapList failed") }
        return ["ok": true, "taps": filterTaps(entries.prefix(Int(actual)).map {
            ["pid": Int($0.tappingProcess), "enabled": $0.enabled, "options": Int($0.options.rawValue), "events": $0.eventsOfInterest]
        }, io)]
    }
    private func filterTaps(_ rows: [DriverObject], _ io: DriverLocalIO) -> [DriverObject] {
        rows.compactMap { row in
            let keys: UInt64 = (1 << 10) | (1 << 11) | (1 << 12)
            guard row["enabled"] as? Bool == true, driverInteger(row["options"]) == 0,
                  let events = row["events"] as? UInt64, events & keys != 0, let pid = driverInteger(row["pid"]) else { return nil }
            let app = io.applications().first { driverInteger($0["pid"]) == pid }
            return ["pid": pid, "app": app?["name"] ?? "", "bundleId": app?["appId"] ?? ""]
        }
    }
}

extension DriverRuntime {
    func registerLocalTools(readOnly: Bool = true) {
        register(method: "localTool") { request, core in
            try request.keys(["args"])
            guard let args = request.params["args"] as? [Any], args.count == 2, let script = args[0] as? String,
                  let params = args[1] as? DriverObject else { throw DriverFault("INVALID_PARAMS", site: .toolsInvalidParams3) }
            // The preview uses the same timeout boundary as the full transport,
            // but admits only reads until the live input gates pass.
            if readOnly {
                let allowed = script == "keyboard-taps.js" || script == "app-health.js" ||
                    script == "menubar.js" && ["apps", "notifications"].contains(params["op"] as? String ?? "") ||
                    script == "stuck-escape.js" && params["op"] as? String == "check" ||
                    script == "open-file-window.js" && params["op"] == nil
                guard allowed else { throw DriverFault("METHOD_NOT_FOUND", site: .toolsMethodNotFound) }
            }
            if script == "gxw1-text-move" {
                // GXW1 owns its outcome even when Stop arrives after insertion.
                return DriverCrossWindowMove.execute(params, request: request, core: core)
            }
            // Leave time to serialize a cooperative timeout before the shared
            // watchdog. A blocked OS provider still uses the parent's restart.
            let local = DriverRequest(copying: request, method: request.operation, params: request.params, reserving: 0.25)
            let io = DriverLocalIO(local, fixture: core.inventory.fixture.map { $0["localTools"] as? DriverObject ?? [:] })
            io.witnessListening = core.person.witnessListening
            if core.inventory.fixture == nil {
                io.acquiredRoot = { windowId, processStart, node in core.isFirstRoot(windowId, processStart, node.native) }
            }
            io.targetQuiet = {
                guard let identity = params["driverIdentity"] as? DriverObject else { throw LocalToolError("target input state unavailable") }
                let window = try core.inventory.bound(identity), escape = script == "stuck-escape.js"
                guard let quiet = try (escape ? core.person.escapeQuietAge(window: window) : Optional(core.person.quietAge(window: window))), quiet.isFinite else { throw LocalToolError("target input state unavailable") }
                return quiet
            }
            if let identity = params["driverIdentity"] as? DriverObject, core.person.hasWitness {
                let bound = try core.boundWindow(["windowId": identity["windowId"] ?? NSNull(),
                    "processStart": identity["processStart"] ?? NSNull()], request: local)
                // Pause checkpoints and retries need the verified binding. Keep the gate's localTool envelope intact.
                let person = DriverRequest(copying: local, method: local.operation, params: [
                    "windowId": bound.window["windowId"] ?? NSNull(), "processStart": bound.window["processStart"] ?? NSNull()])
                try core.checkPerson(person, checkedBound: bound)
                local.personWatch?.monitor { local.inputRelease?.yieldForPerson() }
                if let watch = local.personWatch { local.inputRelease?.setWitnessPostCheck { [weak watch] in try watch?.checkLockedLatch() } }
            }
            io.verifyDriverIdentity = { identity in
                try local.check()
                let bound = try core.boundWindow(["windowId": identity["windowId"] ?? NSNull(),
                    "processStart": identity["processStart"] ?? NSNull()], request: local)
                if core.inventory.fixture == nil {
                    guard let pid = driverInteger(bound.window["pid"]), let root = bound.root.ax else { throw DriverFault("IDENTITY_UNVERIFIED", site: .toolsIdentityUnverified2) }
                    let app = AXUIElementCreateApplication(pid_t(pid))
                    guard AXUIElementSetMessagingTimeout(app, Float(min(0.2, local.remaining))) == .success else { throw DriverFault("IDENTITY_UNVERIFIED", site: .toolsIdentityUnverified3) }
                    var focused: CFTypeRef?
                    guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &focused) == .success,
                          let focused = focused, CFGetTypeID(focused) == AXUIElementGetTypeID(),
                          CFEqual(root, focused) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-root", site: .toolsIdentityChanged2) }
                }
                return bound.window
            }
            if script == "stuck-escape.js" && params["op"] as? String != "check" && params["driverIdentity"] == nil {
                throw DriverFault("INVALID_PARAMS", site: .toolsInvalidParams4)
            }
            do {
                let result = try core.localTools.run(script, params, io)
                try local.check(); return result
            } catch let fault as DriverFault where fault.code == "DEADLINE_EXCEEDED" {
                let menuHint = script == "menubar.js" && params["caller"] as? String == "menu_bar" && local.inputAdmitted
                    ? " The menu may still be open." : ""
                var result: DriverObject = ["ok": false, "timedOut": true, "helperHealthy": true,
                    "delivery": local.inputAdmitted ? "unknown" : "not-sent", "retry": local.inputAdmitted ? "read-first" : "safe",
                    "error": "Local tool timed out; the shared helper is still healthy." + menuHint + (local.inputAdmitted ? " Input may have been delivered. Read again before repeating." : " Nothing was sent.")]
                if script == "stuck-escape.js" {
                    result["posted"] = local.inputAdmitted
                    result["uncertain"] = local.inputAdmitted
                }
                return result
            } catch let error as LocalToolError {
                var result = localToolFailure(error)
                // open_file tells the person whether the document may be open.
                if script == "open-file-window.js" { result["delivery"] = local.inputAdmitted ? "unknown" : "not-sent" }
                return result
            }
        }
    }
}
