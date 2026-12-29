import AppKit
import ApplicationServices

// Only hidden-app-probe.mjs runs this. It reads TextEdit and cleans up the probe's own document. No Apple events.
let arguments = CommandLine.arguments
guard arguments.count == 3, AXIsProcessTrusted() else { exit(64) }
let command = arguments[1], wanted = URL(fileURLWithPath: arguments[2]).resolvingSymlinksInPath().path

func out(_ row: [String: Any]) {
    print(String(decoding: try! JSONSerialization.data(withJSONObject: row), as: UTF8.self))
}
func running() -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.TextEdit").filter { !$0.isTerminated }
}
func read(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func elements(_ element: AXUIElement, _ name: String) -> [AXUIElement] { read(element, name) as? [AXUIElement] ?? [] }
func axValue(_ value: CFTypeRef?) -> AXValue? {
    guard let value = value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    return (value as! AXValue)
}
func windows() -> [AXUIElement] {
    guard let app = running().first else { return [] }
    return elements(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute)
}
func ours() -> [AXUIElement] {
    windows().filter { window in
        guard let text = read(window, kAXDocumentAttribute) as? String, let url = URL(string: text) else { return false }
        return url.resolvingSymlinksInPath().path == wanted
    }
}
func textArea(_ element: AXUIElement, _ depth: Int) -> AXUIElement? {
    if read(element, kAXRoleAttribute) as? String == "AXTextArea" { return element }
    if depth > 6 { return nil }
    for child in elements(element, kAXChildrenAttribute) {
        if let found = textArea(child, depth + 1) { return found }
    }
    return nil
}
// A run loop with nothing to wait on returns at once. This gives it something.
let ticking = Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { _ in }
// Waits with the run loop turning, which is how NSRunningApplication's state gets refreshed.
func settle(_ seconds: Double, _ done: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while !done() {
        if Date() >= end { return false }
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    }
    return true
}

// The normal windows on screen in front of TextEdit's first one, front to back. Nil while none of its own is shown.
func above() -> [Int]? {
    guard let pid = running().first?.processIdentifier,
          let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    var front = [Int]()
    for row in list where row[kCGWindowLayer as String] as? Int == 0 {
        if row[kCGWindowOwnerPID as String] as? pid_t == pid { return front }
        if let number = row[kCGWindowNumber as String] as? Int { front.append(number) }
    }
    return nil
}
func now() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }
func frontmost() -> Bool { NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.TextEdit" }

switch command {
case "watch":
    // Only reads: TextEdit's hide and show notices, and the front app every 20 ms, until its input closes or 60 s pass.
    let began = Date(), closed = DispatchSemaphore(value: 0)
    DispatchQueue.global().async { while readLine() != nil {}; closed.signal() }
    var samples = 0, active = 0, front = 0, changed = 0, hides = [Double](), shows = [Double](), back = 0.0
    let first = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let center = NSWorkspace.shared.notificationCenter
    let watched = [(NSWorkspace.didHideApplicationNotification, true), (NSWorkspace.didUnhideApplicationNotification, false)].map { name, hidden in
        center.addObserver(forName: name, object: nil, queue: nil) { notice in
            guard let app = notice.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                  app.bundleIdentifier == "com.apple.TextEdit" else { return }
            if hidden { hides.append(now()) } else { shows.append(now()) }
        }
    }
    repeat {
        samples += 1
        if running().first?.isActive == true { active += 1 }
        if frontmost() { front += 1 }
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != first { changed += 1 }
        // The first time after a hide that a window of its own is on screen again.
        if !hides.isEmpty && back == 0 && above() != nil { back = now() }
        RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    } while closed.wait(timeout: .now()) != .success && Date().timeIntervalSince(began) < 60
    watched.forEach(center.removeObserver)
    out(["samples": samples, "samplesActive": active, "samplesFrontmost": front, "samplesFrontChanged": changed,
         "hiddenAtMs": hides, "shownAtMs": shows, "windowBackAtMs": back])
case "hide":
    // Stands for a hide that isn't Claude's: the app is already hidden when the next key is sent.
    let app = running().first
    _ = app?.hide()
    out(["hidden": settle(3) { app?.isHidden == true }])
case "state":
    var row: [String: Any] = ["running": running().count]
    if let app = running().first {
        row["hidden"] = app.isHidden
        row["active"] = app.isActive
        row["frontmost"] = frontmost()
        row["above"] = above() as Any? ?? NSNull()
        row["windows"] = windows().count
        let mine = ours()
        row["ours"] = mine.count
        if let window = mine.first, let area = textArea(window, 0) {
            row["typed"] = (read(area, kAXValueAttribute) as? String)?.contains("UNHIDDEN") == true
            var origin = CGPoint.zero, size = CGSize.zero, range = CFRange(location: 0, length: 0)
            if let p = axValue(read(area, kAXPositionAttribute)), let s = axValue(read(area, kAXSizeAttribute)),
               AXValueGetValue(p, .cgPoint, &origin), AXValueGetValue(s, .cgSize, &size) {
                row["area"] = [origin.x, origin.y, size.width, size.height]
            }
            if let selected = axValue(read(area, kAXSelectedTextRangeAttribute)), AXValueGetValue(selected, .cfRange, &range) {
                row["caret"] = [range.location, range.length]
                // The rectangle of the character after the caret, on the screen.
                var one = CFRange(location: range.location, length: 1), rect = CGRect.zero
                var found: CFTypeRef?
                if let asked = AXValueCreate(.cfRange, &one),
                   AXUIElementCopyParameterizedAttributeValue(area, kAXBoundsForRangeParameterizedAttribute as CFString, asked, &found) == .success,
                   let value = axValue(found), AXValueGetValue(value, .cgRect, &rect) {
                    row["character"] = [rect.minX, rect.minY, rect.width, rect.height]
                }
            }
        }
    }
    out(row)
case "unhide":
    let app = running().first
    _ = app?.unhide()
    out(["hidden": !settle(3) { app?.isHidden != true }])
case "close":
    // Only the window that shows the probe's file. The file was never edited, so no sheet asks to keep it.
    for window in ours() {
        if let button = read(window, kAXCloseButtonAttribute), CFGetTypeID(button) == AXUIElementGetTypeID() {
            _ = AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString)
        }
    }
    out(["closed": settle(3) { ours().isEmpty }])
case "quit":
    guard let app = running().first else { out(["gone": true]); break }
    let pid = app.processIdentifier
    _ = app.terminate()
    out(["gone": settle(5) { kill(pid, 0) != 0 }])
default:
    exit(64)
}
