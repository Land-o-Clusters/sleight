import AppKit
import ApplicationServices

// No window is created by this helper. --dump never samples the desktop.
@main struct SaveWitness {
    static func main() {
        if CommandLine.arguments.dropFirst().first == "--dump" {
            print("{\"screenCapture\":false,\"sampleMs\":20,\"fixtureOnly\":true}"); return
        }
        guard CommandLine.arguments.count == 2 else { exit(64) }
        let witness = FixtureWitness(bank: CommandLine.arguments[1])
        DispatchQueue.global().async {
            while let line = readLine() {
                DispatchQueue.main.async {
                    var reply: [String: Any] = [:]
                    do {
                        let row = try JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
                        reply["id"] = row["id"]
                        reply.merge(try witness.handle(row)) { _, new in new }
                    } catch { reply["error"] = String(describing: error) }
                    if let data = try? JSONSerialization.data(withJSONObject: reply, options: [.sortedKeys]) {
                        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
                    }
                }
            }
            DispatchQueue.main.async { CFRunLoopStop(CFRunLoopGetMain()) }
        }
        CFRunLoopRun()
    }
}
struct ProbeError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}
final class FixtureWitness {
    let file: URL
    var app: NSRunningApplication?, launch: Date?, root: AXUIElement?
    var owner: NSRunningApplication?, ownerWindow: CFTypeRef?
    var timer: Timer?, last: Double?, samples = 0, changes = 0, totalChanges = 0, maxGapMs = 0.0
    init(bank: String) { file = URL(fileURLWithPath: bank).appendingPathComponent("gks2-fixture.txt") }
    func copy(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
        AXUIElementSetMessagingTimeout(element, 0.01)
        var value: CFTypeRef?
        let code = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        if code == .noValue || code == .attributeUnsupported { return nil }
        guard code == .success else { throw ProbeError("AX_UNAVAILABLE") }
        return value
    }
    func element(_ value: CFTypeRef?) throws -> AXUIElement {
        guard let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { throw ProbeError("AX_ELEMENT_REQUIRED") }
        return value as! AXUIElement
    }
    func windows() throws -> [AXUIElement] {
        guard let app = app, !app.isTerminated, app.launchDate == launch else { throw ProbeError("OWNED_PROCESS_CHANGED") }
        return try copy(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute) as? [AXUIElement] ?? []
    }
    func sameOwner() throws -> Bool {
        guard let owner = owner, let now = NSWorkspace.shared.frontmostApplication,
              now.processIdentifier == owner.processIdentifier, now.launchDate == owner.launchDate else { return false }
        let window = try copy(AXUIElementCreateApplication(owner.processIdentifier), kAXFocusedWindowAttribute)
        if let before = ownerWindow, let after = window { return CFEqual(before, after) }
        return ownerWindow == nil && window == nil
    }
    func sample() {
        let now = ProcessInfo.processInfo.systemUptime
        if let last = last { maxGapMs = max(maxGapMs, (now - last) * 1000) }
        last = now; samples += 1
        if (try? sameOwner()) != true { changes += 1; totalChanges += 1 }
    }
    func safe() throws {
        guard totalChanges == 0, try sameOwner() else { throw ProbeError("FOCUS_CHANGED") }
    }
    func retained() throws -> AXUIElement {
        guard let root = root, try windows().count == 1,
              try windows().contains(where: { CFEqual($0, root) }),
              let document = try copy(root, kAXDocumentAttribute) as? String,
              URL(string: document)?.resolvingSymlinksInPath().standardizedFileURL == file.resolvingSymlinksInPath().standardizedFileURL else { throw ProbeError("FIXTURE_WINDOW_CHANGED") }
        return root
    }
    func wait(_ seconds: Double, _ condition: () throws -> Bool) rethrows -> Bool {
        let end = ProcessInfo.processInfo.systemUptime + seconds
        repeat {
            if try condition() { return true }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
        } while ProcessInfo.processInfo.systemUptime < end
        return false
    }
    func handle(_ row: [String: Any]) throws -> [String: Any] {
        switch row["op"] as? String {
        case "preflight":
            guard AXIsProcessTrusted() else { throw ProbeError("ACCESSIBILITY_REQUIRED") }
            guard NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.TextEdit").isEmpty else { throw ProbeError("TEXTEDIT_ALREADY_RUNNING") }
            guard let front = NSWorkspace.shared.frontmostApplication, front.bundleIdentifier == "com.apple.finder" else { throw ProbeError("FINDER_MUST_ALREADY_BE_FRONTMOST") }
            owner = front
            ownerWindow = try copy(AXUIElementCreateApplication(front.processIdentifier), kAXFocusedWindowAttribute)
            timer = Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { [weak self] _ in self?.sample() }
            sample(); return ["ready": true]
        case "open":
            try safe()
            guard NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.TextEdit").isEmpty else { throw ProbeError("TEXTEDIT_ALREADY_RUNNING") }
            let config = NSWorkspace.OpenConfiguration(); config.activates = false; config.addsToRecentItems = false
            var finished = false, failure: Error?
            NSWorkspace.shared.open([file], withApplicationAt: URL(fileURLWithPath: "/System/Applications/TextEdit.app"), configuration: config) { app, error in
                self.app = app; self.launch = app?.launchDate; failure = error; finished = true
            }
            guard wait(5, { finished }), failure == nil, let app = app else { throw ProbeError("FIXTURE_OPEN_FAILED") }
            guard try wait(5, {
                let rows = try self.windows()
                guard rows.count == 1, let window = rows.first,
                      let document = try self.copy(window, kAXDocumentAttribute) as? String,
                      URL(string: document)?.resolvingSymlinksInPath().standardizedFileURL == self.file.resolvingSymlinksInPath().standardizedFileURL else { return false }
                self.root = window; return true
            }) else { throw ProbeError("FIXTURE_BIND_FAILED") }
            try safe(); return ["pid": Int(app.processIdentifier)]
        case "edit":
            try safe(); let window = try retained()
            guard let text = row["text"] as? String, text.utf8.count < 1000 else { throw ProbeError("FIXTURE_TEXT_REQUIRED") }
            var pending = [window], fields = [AXUIElement](), visited = 0
            while let node = pending.popLast() {
                visited += 1; guard visited < 1000 else { throw ProbeError("FIXTURE_TREE_LIMIT") }
                if try copy(node, kAXRoleAttribute) as? String == kAXTextAreaRole { fields.append(node); continue }
                pending += try copy(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
            }
            guard fields.count == 1, AXUIElementSetAttributeValue(fields[0], kAXValueAttribute as CFString, text as CFString) == .success else { throw ProbeError("FIXTURE_EDIT_FAILED") }
            return ["edited": true]
        case "watch":
            try safe(); _ = try retained(); samples = 0; changes = 0; maxGapMs = 0; last = nil; sample()
            return ["watching": true]
        case "sample":
            sample(); return ["samples": samples, "changes": changes, "maxGapMs": maxGapMs, "totalChanges": totalChanges]
        case "close":
            // Cleanup may run after owner return. It closes only the root this
            // helper opened, with no activation and no Apple events.
            if app == nil { return ["confirmed": true] }
            let window = try retained()
            let button = try element(copy(window, kAXCloseButtonAttribute))
            guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else { throw ProbeError("FIXTURE_CLOSE_FAILED") }
            let closed = try wait(3, {
                let rows = try self.windows()
                if rows.isEmpty { return true }
                guard rows.count == 1, CFEqual(rows[0], window) else { throw ProbeError("FIXTURE_CLEANUP_CHANGED") }
                let sheets = try self.copy(window, "AXSheets") as? [AXUIElement] ?? []
                if sheets.count == 1 {
                    var todo = [sheets[0]], discard = [AXUIElement](), count = 0
                    while let node = todo.popLast() {
                        count += 1; guard count < 100 else { throw ProbeError("FIXTURE_SHEET_LIMIT") }
                        if try self.copy(node, kAXRoleAttribute) as? String == kAXButtonRole {
                            let title = try self.copy(node, kAXTitleAttribute) as? String
                            if title == "Don’t Save" || title == "Don't Save" { discard.append(node) }
                        }
                        todo += try self.copy(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
                    }
                    guard discard.count == 1, AXUIElementPerformAction(discard[0], kAXPressAction as CFString) == .success else { throw ProbeError("FIXTURE_DISCARD_UNCONFIRMED") }
                }
                return false
            })
            guard closed, let app = app, app.launchDate == launch else { throw ProbeError("FIXTURE_CLEANUP_UNCONFIRMED") }
            _ = app.terminate()
            let exited = wait(3, { app.isTerminated }); timer?.invalidate()
            return ["confirmed": exited]
        default: throw ProbeError("UNKNOWN_OPERATION")
        }
    }
}
