import AppKit
import Foundation

private let reporterBundle = "com.microsoft.errorreporting"
private let wordBundle = "com.microsoft.Word"

private struct ForceQuitNotice: Decodable {
    let bundle: String
    let forcedAtMs: Double
    let launchedAtMs: Double
    let title: String
    let width: Double
    let height: Double
    let text: [String]
    let buttons: [String]
    let hasCloseButton: Bool

    var matches: Bool {
        bundle == reporterBundle && launchedAtMs > forcedAtMs && launchedAtMs - forcedAtMs <= 10_000 &&
            title == "Microsoft Error Reporting" && width == 450 && height == 247 && hasCloseButton &&
            buttons.sorted() == ["", "", "", "More Information", "OK"] &&
            text.joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ") ==
            "A Force Quit was performed, indicating you were not able to quit Microsoft Word normally. If so, we apologize for the inconvenience."
    }
}

private func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
// NSRunningApplication has no launchDate for an app whose binary was started directly, as the bench starts Chrome.
private func kernelStartMs(_ pid: Int32) -> Double {
    var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return 0 }
    let start = info.kp_proc.p_starttime
    return Double(start.tv_sec) * 1000 + Double(start.tv_usec) / 1000
}

private func ax(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

private struct NoticeNode<Element> {
    let role: String
    let label: String?
    let actionable: Bool
    let children: [Element]
}

// The recorded census contains text and controls, with no record of their
// surrounding AX groups or decoration. Count content through any inert layout.
private func noticeContents<Element>(
    _ children: [Element], read: (Element) -> NoticeNode<Element>?,
    isClose: (Element) -> Bool, allowed: () -> Bool
) -> (text: [String], buttons: [String])? {
    var pending = Array(children.reversed()), visited = 0
    var text: [String] = [], buttons: [String] = []
    while let element = pending.popLast() {
        guard visited < 32, allowed() else { return nil }
        visited += 1
        if isClose(element) { continue }
        guard let node = read(element) else { return nil }
        switch node.role {
        case kAXStaticTextRole:
            guard let value = node.label else { return nil }
            text.append(value)
        case kAXButtonRole:
            buttons.append(node.label ?? "")
        default:
            guard !node.actionable,
                  ![kAXWindowRole, kAXSheetRole, "AXDialog", kAXTextFieldRole, kAXTextAreaRole].contains(node.role)
            else { return nil }
        }
        pending.append(contentsOf: node.children.reversed())
    }
    return (text, buttons)
}

private func noticeChildren(_ element: AXUIElement) -> [AXUIElement]? {
    var value: CFTypeRef?
    switch AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) {
    case .success: return value as? [AXUIElement]
    case .attributeUnsupported, .noValue: return []
    default: return nil
    }
}

private func readNoticeNode(_ element: AXUIElement) -> NoticeNode<AXUIElement>? {
    guard let role = ax(element, kAXRoleAttribute) as? String, !role.isEmpty,
          let children = noticeChildren(element) else { return nil }
    switch role {
    case kAXStaticTextRole:
        return NoticeNode(role: role, label: ax(element, kAXValueAttribute) as? String, actionable: false, children: children)
    case kAXButtonRole:
        var title: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, kAXTitleAttribute as CFString, &title) {
        case .success:
            guard let label = title as? String else { return nil }
            return NoticeNode(role: role, label: label, actionable: true, children: children)
        case .attributeUnsupported, .noValue:
            return NoticeNode(role: role, label: nil, actionable: true, children: children)
        default: return nil
        }
    default:
        var actions: CFArray?
        guard AXUIElementCopyActionNames(element, &actions) == .success, let names = actions as? [String] else { return nil }
        return NoticeNode(role: role, label: nil, actionable: !names.isEmpty, children: children)
    }
}

private struct NoticeContentSample: Decodable {
    struct Element: Decodable {
        let role: String
        let label: String?
        let actionable: Bool?
        let children: [Element]?
        let close: Bool?
    }
    let notice: ForceQuitNotice
    let nodes: [Element]

    var matches: Bool {
        guard notice.matches, let census = noticeContents(nodes, read: { element in
            NoticeNode(role: element.role, label: element.label, actionable: element.actionable ?? false,
                       children: element.children ?? [])
        }, isClose: { $0.close == true }, allowed: { true }) else { return false }
        return census.buttons.sorted() == notice.buttons.sorted() &&
            census.text.joined(separator: " ") == notice.text.joined(separator: " ")
    }
}

private func wordNoticeBoundary(away: String?, held: () -> Bool) -> String? {
    var directory: ObjCBool = false
    guard let away, !away.isEmpty,
          FileManager.default.fileExists(atPath: away, isDirectory: &directory), !directory.boolValue
    else { return "owner-away file missing" }
    return held() ? "live hold present" : nil
}

private struct NoticeTarget<Reference> {
    let window: Reference
    let close: Reference
}

private func noticeTarget<Reference>(
    _ windows: [Reference], reporterPid: pid_t, readClose: (Reference) -> Reference?, owner: (Reference) -> pid_t?
) -> NoticeTarget<Reference>? {
    guard windows.count == 1, let window = windows.first, owner(window) == reporterPid,
          let close = readClose(window), owner(close) == reporterPid else { return nil }
    return NoticeTarget(window: window, close: close)
}

private func pressReviewedNotice<Reference>(
    _ target: NoticeTarget<Reference>, readAgain: () -> NoticeTarget<Reference>?,
    equal: (Reference, Reference) -> Bool, allowed: () -> Bool, press: (Reference) -> Bool
) -> Bool {
    guard allowed(), let current = readAgain(), equal(current.window, target.window),
          equal(current.close, target.close), allowed() else { return false }
    return press(current.close)
}

private func noticeAxOwner(_ element: AXUIElement) -> pid_t? {
    var pid: pid_t = 0
    return AXUIElementGetPid(element, &pid) == .success ? pid : nil
}

private func noticeCloseButton(_ window: AXUIElement) -> AXUIElement? {
    guard ax(window, kAXRoleAttribute) as? String == kAXWindowRole,
          let raw = ax(window, kAXCloseButtonAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
    let button = raw as! AXUIElement
    return ax(button, kAXRoleAttribute) as? String == kAXButtonRole ? button : nil
}

private func closeWordNotice(after forcedAtMs: Double, wordPid: pid_t, away: String?, refusal: inout String?) -> Bool {
    func allowed() -> Bool {
        refusal = wordNoticeBoundary(away: away) { FileManager.default.fileExists(atPath: "/tmp/sleight-hold") }
        return refusal == nil && nowMs() - forcedAtMs <= 10_000
    }
    func reporters() -> [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: reporterBundle).filter { !$0.isTerminated }
    }
    guard allowed(), AXIsProcessTrusted() else { return false }
    while allowed() {
        let running = reporters()
        if running.count > 1 { return false }
        if let reporter = running.first {
            guard let launchedAtMs = reporter.launchDate.map({ $0.timeIntervalSince1970 * 1000 }),
                  launchedAtMs > forcedAtMs, launchedAtMs <= forcedAtMs + 10_000 else { return false }
            if NSRunningApplication(processIdentifier: wordPid)?.isTerminated != false, reporter.isFinishedLaunching {
                let pid = reporter.processIdentifier
                let app = AXUIElementCreateApplication(pid)
                AXUIElementSetMessagingTimeout(app, 0.25)
                func matchedTarget(_ windows: [AXUIElement]) -> NoticeTarget<AXUIElement>? {
                    guard allowed(), let target = noticeTarget(windows, reporterPid: pid, readClose: noticeCloseButton, owner: noticeAxOwner),
                          let title = ax(target.window, kAXTitleAttribute) as? String,
                          let rawSize = ax(target.window, kAXSizeAttribute), CFGetTypeID(rawSize) == AXValueGetTypeID()
                    else { return nil }
                    var size = CGSize.zero
                    guard AXValueGetValue(rawSize as! AXValue, .cgSize, &size), let children = noticeChildren(target.window),
                          let content = noticeContents(children, read: readNoticeNode, isClose: { CFEqual($0, target.close) },
                                                       allowed: allowed) else { return nil }
                    let notice = ForceQuitNotice(bundle: reporter.bundleIdentifier ?? "", forcedAtMs: forcedAtMs,
                        launchedAtMs: launchedAtMs, title: title, width: size.width, height: size.height,
                        text: content.text, buttons: content.buttons, hasCloseButton: true)
                    return notice.matches ? target : nil
                }
                if let windows = ax(app, kAXWindowsAttribute) as? [AXUIElement], !windows.isEmpty {
                    guard let target = matchedTarget(windows) else { return false }
                    return pressReviewedNotice(target, readAgain: {
                        let current = reporters()
                        guard current.count == 1, current.first?.processIdentifier == pid,
                              current.first?.launchDate == reporter.launchDate,
                              NSRunningApplication(processIdentifier: wordPid)?.isTerminated != false,
                              let windows = ax(app, kAXWindowsAttribute) as? [AXUIElement],
                              let fresh = matchedTarget(windows),
                              let finalWindows = ax(app, kAXWindowsAttribute) as? [AXUIElement],
                              let final = noticeTarget(finalWindows, reporterPid: pid, readClose: noticeCloseButton, owner: noticeAxOwner),
                              CFEqual(final.window, fresh.window), CFEqual(final.close, fresh.close) else { return nil }
                        return final
                    }, equal: { CFEqual($0, $1) }, allowed: allowed, press: {
                        AXUIElementPerformAction($0, kAXPressAction as CFString) == .success
                    })
                }
            }
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    }
    return false
}

private struct NoticeSafetySample: Decodable {
    struct Element: Decodable {
        let id: String
        let pid: pid_t
    }
    struct Window: Decodable {
        let window: Element
        let close: Element
    }
    let reporterPid: pid_t
    let before: [Window]
    let after: [Window]
    let pressAllowed: Bool

    var pressed: Bool {
        func read(_ snapshot: [Window]) -> NoticeTarget<Element>? {
            noticeTarget(snapshot.map(\.window), reporterPid: reporterPid, readClose: { ref in
                snapshot.first(where: { $0.window.id == ref.id })?.close
            }, owner: { $0.pid })
        }
        guard let target = read(before) else { return false }
        var checks = 0
        return pressReviewedNotice(target, readAgain: { read(after) }, equal: { $0.id == $1.id }, allowed: {
            checks += 1
            return checks == 1 || pressAllowed
        }, press: { _ in true })
    }
}

private func recordWordNotice(after forcedAtMs: Double, wordPid: pid_t, away: String?, result: inout [String: Any]) {
    var refusal: String?
    result["wordForceQuitNoticeClosed"] = closeWordNotice(after: forcedAtMs, wordPid: wordPid, away: away, refusal: &refusal)
    if let refusal { result["wordForceQuitNoticeSkip"] = refusal }
}

// This operation reports state from the process that inherits the launcher's
// grants. It never requests a grant or sends an event to a window.
private func startStateSnapshot(bundles: Set<String>) -> [String: Any] {
    let accessibility = AXIsProcessTrusted()
    let screenRecording = CGPreflightScreenCaptureAccess()
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    let locked = session == nil || session?["CGSSessionScreenIsLocked"] as? Bool == true ||
        session?["kCGSSessionOnConsoleKey"] as? Bool == false || session?["kCGSessionLoginDoneKey"] as? Bool == false
    let sleeping = CGDisplayIsAsleep(CGMainDisplayID()) != 0
    let running = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
    func identity(_ app: NSRunningApplication) -> [String: Any] {
        ["pid": Int(app.processIdentifier), "bundle": app.bundleIdentifier ?? "",
         "app": app.localizedName ?? "", "processStartedAtMs": app.launchDate.map { $0.timeIntervalSince1970 * 1000 } ?? 0]
    }
    let ids = Dictionary(running.map { (Int($0.processIdentifier), identity($0)) }, uniquingKeysWith: { first, _ in first })
    let rawWindows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID) as? [[String: Any]]
    let windows: [[String: Any]] = (rawWindows ?? []).compactMap { row in
        guard let pid = row[kCGWindowOwnerPID as String] as? Int,
              let layer = row[kCGWindowLayer as String] as? Int,
              let owner = row[kCGWindowOwnerName as String] as? String,
              let rawBounds = row[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: rawBounds as CFDictionary),
              bounds.width > 0, bounds.height > 0 else { return nil }
        var window = ids[pid] ?? ["pid": pid]
        window["app"] = owner
        window["layer"] = layer
        window["title"] = row[kCGWindowName as String] as? String
        window["bounds"] = startStateRect(bounds)
        return window
    }
    var documents: [[String: Any]] = []
    var unreadableApps: [Int] = []
    if accessibility {
        // AX has no global document census. Read the configured target and
        // ledger apps, and Finder folders. Bound the time spent on stalled apps.
        let until = ProcessInfo.processInfo.systemUptime + 4
        for process in running where bundles.contains(process.bundleIdentifier ?? "") {
            let pid = process.processIdentifier
            guard ProcessInfo.processInfo.systemUptime < until else {
                unreadableApps.append(Int(pid))
                continue
            }
            let app = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(app, 0.15)
            var value: CFTypeRef?
            let result = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value)
            if result == .noValue || result == .attributeUnsupported { continue }
            guard result == .success, let appWindows = value as? [AXUIElement] else {
                unreadableApps.append(Int(pid))
                continue
            }
            for window in appWindows {
                guard ProcessInfo.processInfo.systemUptime < until else {
                    unreadableApps.append(Int(pid))
                    break
                }
                AXUIElementSetMessagingTimeout(window, 0.15)
                var document: String?
                for attribute in [kAXDocumentAttribute, kAXURLAttribute] {
                    var raw: CFTypeRef?
                    let status = AXUIElementCopyAttributeValue(window, attribute as CFString, &raw)
                    if status == .cannotComplete { unreadableApps.append(Int(pid)) }
                    let url = (raw as? URL) ?? (raw as? String).flatMap { URL(string: $0) }
                    if let url, url.isFileURL {
                        document = url.standardizedFileURL.path
                        break
                    }
                    if let path = raw as? String, path.hasPrefix("/") {
                        document = URL(fileURLWithPath: path).standardizedFileURL.path
                        break
                    }
                }
                var row: [String: Any] = ["pid": Int(pid)]
                row["document"] = document
                if let bounds = startStateAXRect(window) { row["bounds"] = startStateRect(bounds) }
                documents.append(row)
            }
        }
    }
    return ["accessibility": accessibility, "screenRecording": screenRecording, "sessionLocked": locked,
            "displayAsleep": sleeping, "apps": Array(ids.values), "windows": windows, "windowListAvailable": rawWindows != nil,
            "documents": documents, "unreadableApps": Array(Set(unreadableApps)).sorted()]
}

private func startStateRect(_ rect: CGRect) -> [String: Double] {
    ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}

private func startStateAXRect(_ window: AXUIElement) -> CGRect? {
    guard let position = ax(window, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
          let size = ax(window, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { return nil }
    return CGRect(origin: point, size: dimensions)
}

private struct StartStateRequest: Decodable {
    let bundles: [String]
}

// No Apple events, prompts, captures, or app launches. Terminal keeps its grants.
if CommandLine.arguments.dropFirst() == ["--start-state"] {
    var input = Data()
    while input.count <= 16_384 {
        guard let chunk = try FileHandle.standardInput.read(upToCount: 16_385 - input.count), !chunk.isEmpty else { break }
        input.append(chunk)
    }
    guard input.count <= 16_384, let request = try? JSONDecoder().decode(StartStateRequest.self, from: input),
          request.bundles.count <= 128,
          request.bundles.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 255 }) else { exit(64) }
    let output = try JSONSerialization.data(withJSONObject: startStateSnapshot(bundles: Set(request.bundles)), options: [.sortedKeys])
    FileHandle.standardOutput.write(output)
} else if CommandLine.arguments.dropFirst() == ["--hide-terminal"] {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Terminal").forEach { _ = $0.hide() }
} else if CommandLine.arguments.dropFirst() == ["--selftest"] {
    print("host argument validation ok")
} else if CommandLine.arguments.dropFirst() == ["--word-notice-selftest"] {
    let notices = try JSONDecoder().decode([ForceQuitNotice].self, from: FileHandle.standardInput.readDataToEndOfFile())
    FileHandle.standardOutput.write(try JSONEncoder().encode(notices.map(\.matches)))
} else if CommandLine.arguments.dropFirst() == ["--word-content-selftest"] {
    let samples = try JSONDecoder().decode([NoticeContentSample].self, from: FileHandle.standardInput.readDataToEndOfFile())
    FileHandle.standardOutput.write(try JSONEncoder().encode(samples.map(\.matches)))
} else if CommandLine.arguments.dropFirst() == ["--word-boundary-selftest"] {
    struct BoundarySample: Decodable { let away: String?; let hold: Bool }
    let cases = try JSONDecoder().decode([BoundarySample].self, from: FileHandle.standardInput.readDataToEndOfFile())
    FileHandle.standardOutput.write(try JSONEncoder().encode(cases.map { sample in
        wordNoticeBoundary(away: sample.away) { sample.hold }
    }))
} else if CommandLine.arguments.dropFirst() == ["--word-safety-selftest"] {
    let cases = try JSONDecoder().decode([NoticeSafetySample].self, from: FileHandle.standardInput.readDataToEndOfFile())
    FileHandle.standardOutput.write(try JSONEncoder().encode(cases.map(\.pressed)))
} else if CommandLine.arguments.dropFirst() == ["--request"] {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let request = try? JSONSerialization.jsonObject(with: input) as? [String: Any],
          let operation = request["operation"] as? String,
          ["snapshot", "inspect", "terminate", "force", "word-running", "running", "word-notice"].contains(operation) else { exit(64) }
    var result: [String: Any] = [:]
    if operation == "running" {
        guard let bundles = request["bundles"] as? [String], !bundles.isEmpty, bundles.count <= 16 else { exit(64) }
        result["running"] = bundles.filter { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).isEmpty }
    } else if operation == "word-running" {
        result["running"] = !NSRunningApplication.runningApplications(withBundleIdentifier: "com.microsoft.Word").isEmpty
    } else {
        guard let pid = request["pid"] as? Int32, pid > 0,
              let bundle = request["bundle"] as? String, !bundle.isEmpty else { exit(64) }
        let expectedStart = request["processStartedAtMs"] as? Double ?? 0
        if operation != "snapshot" && expectedStart <= 0 { exit(64) }
        let away = request["ownerAwayFile"] as? String
        if operation == "word-notice" {
            // The fixture helper issued the force after verifying a cold launch
            // and an empty reporter census, then independently proved Word gone.
            guard bundle == wordBundle, let forcedAtMs = request["forcedAtMs"] as? Double,
                  forcedAtMs > expectedStart, forcedAtMs <= nowMs() else { exit(64) }
            recordWordNotice(after: forcedAtMs, wordPid: pid, away: away, result: &result)
        } else if let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated {
            let started = app.launchDate.map { $0.timeIntervalSince1970 * 1000 } ?? kernelStartMs(pid)
            result = ["alive": true, "bundle": app.bundleIdentifier ?? "", "processStartedAtMs": started]
            if operation == "terminate" || operation == "force" {
                guard app.bundleIdentifier == bundle, abs(started - expectedStart) < 1 else { exit(65) }
                // Only the recorded cold-launch process is eligible. A preexisting reporter is never eligible.
                let watchNotice = operation == "force" && bundle == wordBundle &&
                    NSRunningApplication.runningApplications(withBundleIdentifier: reporterBundle).isEmpty
                let forcedAtMs = nowMs()
                let requested = operation == "force" ? app.forceTerminate() : app.terminate()
                result["requested"] = requested
                if requested && watchNotice {
                    recordWordNotice(after: forcedAtMs, wordPid: pid, away: away, result: &result)
                }
            }
        } else { result = ["alive": false] }
    }
    let output = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
    FileHandle.standardOutput.write(output)
} else {
    fputs("unsupported host operation\n", stderr)
    exit(64)
}
