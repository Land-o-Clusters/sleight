import AppKit
import ApplicationServices

let allowed = Set(["com.apple.finder", "com.apple.calculator", "com.apple.TextEdit", "com.apple.Preview", "com.microsoft.Word", "com.microsoft.Excel"])
func fail(_ message: String) throws -> Never { throw NSError(domain: "StartState", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
func windows(_ app: NSRunningApplication) throws -> [AXUIElement] {
    guard AXIsProcessTrusted() else { try fail("Accessibility unavailable") }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, 1)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXWindowsAttribute as CFString, &value) == .success,
          let result = value as? [AXUIElement] else { try fail("Window count unavailable") }
    return result
}
func attr(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
func wait(_ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(5)
    while !condition() && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
    return condition()
}
// Pure decision shared by the real Quit path and the headless self-test.
func quitRefusal(pid: Int32, startedAtMs: Double, expectedPid: Int32, expectedStart: Double,
                 saved: Bool, dialog: Bool) -> String? {
    if pid != expectedPid || abs(startedAtMs - expectedStart) >= 1 { return "START_STATE_QUIT_IDENTITY_CHANGED" }
    if dialog { return "START_STATE_SAVE_SHEET" }
    if !saved { return "START_STATE_UNSAVED_DOCUMENTS" }
    return nil
}
func hasDialog(_ list: [AXUIElement]) -> Bool {
    list.contains { attr($0, "AXModal") as? Bool == true || !(attr($0, "AXSheets") as? [AXUIElement] ?? []).isEmpty }
}
func documentsSaved(_ list: [AXUIElement], _ bundle: String) -> Bool {
    if bundle == "com.apple.calculator" { return true }
    // Unknown edit state refuses Quit. No document contents are read.
    return list.allSatisfy { attr($0, "AXEdited") as? Bool == false }
}
func birth(_ app: NSRunningApplication) throws -> Double {
    guard let date = app.launchDate else { try fail("START_STATE_LAUNCH_IDENTITY_UNVERIFIED") }
    return date.timeIntervalSince1970 * 1000
}
func perform(_ request: [String: Any]) throws -> [String: Any] {
    guard let action = request["action"] as? String else { try fail("Invalid action") }
    if action == "snapshot" {
        guard let bundles = request["bundles"] as? [String], !bundles.isEmpty, bundles.allSatisfy({ allowed.contains($0) }) else { try fail("Invalid targets") }
        var rows: [[String: Any]] = [], dialog = false
        for bundle in bundles {
            let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
            var count = 0, processes: [[String: Any]] = []
            for app in apps {
                let list = try windows(app)
                count += list.count
                dialog = dialog || hasDialog(list)
                processes.append(["bundle": bundle, "pid": app.processIdentifier, "processStartedAtMs": (app.launchDate.map { $0.timeIntervalSince1970 * 1000 } as Any?) ?? NSNull(),
                                  "documentsSaved": documentsSaved(list, bundle)])
            }
            rows.append(["bundle": bundle, "running": !apps.isEmpty, "windowCount": count, "processes": processes])
        }
        var fixtures = 0
        for finder in NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder") {
            for window in try windows(finder) {
                // An untitled Finder window (progress, info panel) cannot be a Files-<id> fixture.
                guard let title = attr(window, "AXTitle") as? String else { continue }
                if title.range(of: "^Files-.+-[0-9a-f]{16}$", options: .regularExpression) != nil { fixtures += 1 }
            }
        }
        return ["at": Date().timeIntervalSince1970, "frontmostBundleId": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "",
                "targets": rows, "targetDialog": dialog, "finderFixtureWindowCount": fixtures]
    }
    guard let bundle = request["bundle"] as? String, allowed.contains(bundle) else { try fail("Invalid bundle") }
    if action == "quit" {
        guard bundle != "com.apple.finder" else { try fail("Finder is the start-state shell") }
        // Require an exact recorded launch, then recheck its edit state immediately before Quit.
        // Invalid ownership requests fail before any app or window inspection.
        guard let pid = request["pid"] as? Int32, pid > 0,
              let expectedStart = request["processStartedAtMs"] as? Double, expectedStart > 0 else { try fail("Invalid quit identity") }
        guard let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == bundle else { try fail("START_STATE_QUIT_IDENTITY_CHANGED") }
        let list = try windows(app)
        if let reason = quitRefusal(pid: app.processIdentifier, startedAtMs: try birth(app), expectedPid: pid,
                                    expectedStart: expectedStart, saved: documentsSaved(list, bundle), dialog: hasDialog(list)) { try fail(reason + ": " + bundle) }
        guard app.terminate() else { try fail("START_STATE_QUIT_REFUSED: " + bundle) }
        let deadline = Date().addingTimeInterval(5)
        while !app.isTerminated && Date() < deadline {
            // A newly presented Save sheet ends the run. Never answer it.
            if hasDialog(try windows(app)) { try fail("START_STATE_SAVE_SHEET: " + bundle) }
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
        guard app.isTerminated else { try fail("START_STATE_QUIT_UNCONFIRMED: " + bundle) }
    } else if action == "launch" {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { try fail("Application unavailable") }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        configuration.arguments = ["-ApplePersistenceIgnoreState", "YES", "-NSShowAppCentricOpenPanelInsteadOfUntitledFile", "NO",
                                   "-NSDocumentSaveNewDocumentsToCloud", "NO"]
        guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty else { try fail("PRECONDITION_APP_RUNNING: " + bundle) }
        let began = Date().timeIntervalSince1970 * 1000
        var complete = false, launchError: Error?, launched: NSRunningApplication?
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { app, error in launched = app; launchError = error; complete = true }
        guard wait({ complete }), launchError == nil, let app = launched, app.bundleIdentifier == bundle,
              try birth(app) >= began else { try fail("START_STATE_LAUNCH_IDENTITY_UNVERIFIED") }
        return ["ok": true, "bundle": bundle, "pid": app.processIdentifier, "processStartedAtMs": try birth(app)]
    } else if action == "activate" {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first,
              app.activate(options: []), wait({ NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundle }) else { try fail("Focus unconfirmed") }
    } else { try fail("Invalid action") }
    return ["ok": true]
}
do {
    if CommandLine.arguments == [CommandLine.arguments[0], "--selftest"] {
        let cases: [(Int32, Double, Bool, Bool, String?)] = [
            (101, 1000, true, false, nil), (102, 1000, true, false, "START_STATE_QUIT_IDENTITY_CHANGED"),
            (101, 2000, true, false, "START_STATE_QUIT_IDENTITY_CHANGED"),
            (101, 1000, false, false, "START_STATE_UNSAVED_DOCUMENTS"),
            (101, 1000, true, true, "START_STATE_SAVE_SHEET"), (101, 1000, false, true, "START_STATE_SAVE_SHEET")]
        for (pid, start, saved, dialog, expected) in cases {
            guard quitRefusal(pid: pid, startedAtMs: start, expectedPid: 101, expectedStart: 1000, saved: saved, dialog: dialog) == expected else { try fail("Selftest failed") }
        }
        print("{\"passed\":6}"); exit(0)
    }
    guard CommandLine.arguments.count == 2, let data = CommandLine.arguments[1].data(using: .utf8),
          let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { try fail("Invalid request") }
    // Invalid requests exit before accessing any application or window.
    let result = try perform(request)
    print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
} catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
