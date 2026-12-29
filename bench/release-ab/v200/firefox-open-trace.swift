// Diagnostic only. This process never sets AX attributes or sends input. The probe
// supplies the PID and kernel start of its fresh Firefox and the proved window number.
import AppKit
import ApplicationServices
import Carbon
import Darwin

let args = CommandLine.arguments
guard args.count == 4, let pid = Int32(args[1]), pid > 0,
      let number = UInt32(args[3]), number > 0, AXIsProcessTrusted(),
      let owned = NSRunningApplication(processIdentifier: pid), owned.bundleIdentifier == "org.mozilla.firefox" else { exit(2) }
func sameProcess() -> Bool {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    return !owned.isTerminated && proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size &&
        "\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)" == args[2]
}
typealias WindowID = @convention(c) (AXUIElement, UnsafeMutablePointer<UInt32>) -> AXError
guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { exit(3) }
let windowID = unsafeBitCast(symbol, to: WindowID.self)
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 0.035)
func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func matches(_ window: AXUIElement) -> Bool {
    var id: UInt32 = 0
    return windowID(window, &id) == .success && id == number
}
func safeURL(_ value: CFTypeRef?) -> String {
    guard let text = value as? String ?? (value as? URL)?.absoluteString else { return "absent" }
    if text.isEmpty || "about:blank".hasPrefix(text) || ["about:newtab", "about:home"].contains(text) { return text }
    if text.hasPrefix("data:text/html,") { return "data:" }
    return "other"
}
func emit(_ row: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: row) else { exit(4) }
    FileHandle.standardOutput.write(data + Data([10]))
}
func now() -> Double { ProcessInfo.processInfo.systemUptime }
func stamp() -> Double { Date().timeIntervalSince1970 * 1000 }
func classification(_ node: AXUIElement) -> (role: String, subrole: String)? {
    var owner: pid_t = 0
    guard AXUIElementGetPid(node, &owner) == .success, owner == pid,
          let role = attr(node, "AXRole") as? String, !role.isEmpty,
          let subrole = attr(node, "AXSubrole") as? String, !subrole.isEmpty,
          ![role, subrole].contains(where: { $0 == "AXSecureTextField" || $0 == "AXProtectedContent" }),
          let protected = attr(node, "AXProtectedContent"), CFEqual(protected, kCFBooleanFalse),
          CFGetTypeID(protected) == CFBooleanGetTypeID() else { return nil }
    return (role, subrole)
}

func sample() -> [String: Any] {
    let until = now() + 0.09
    guard !IsSecureEventInputEnabled(),
          let windows = attr(app, "AXWindows") as? [AXUIElement],
          windows.count == 1, let window = windows.first, matches(window) else { return ["unproved": true] }
    // An element refused once stays refused for the whole sample, even when it is listed again.
    var refused = [AXUIElement]()
    func allowed(_ node: AXUIElement) -> String? {
        guard !refused.contains(where: { CFEqual($0, node) }) else { return nil }
        guard let role = classification(node)?.role else { refused.append(node); return nil }
        return role
    }
    // Recheck the same path before reading a page URL.
    func safePath(_ parents: [AXUIElement], _ node: AXUIElement) -> Bool {
        var child = node
        for parent in parents.reversed() {
            guard let live = attr(child, "AXParent"), CFEqual(live, parent), allowed(parent) != nil else { return false }
            child = parent
        }
        return CFEqual(child, window) && !IsSecureEventInputEnabled()
    }
    // Page URLs are the only content sampled. The observer never reads a field's value or any description, and never
    // walks into toolbars, page content or controls (gff8 round 5, Astra F3a to F3c).
    let stops: Set<String> = ["AXHTMLContent", "AXToolbar", "AXComboBox", "AXTextField", "AXTextArea", "AXSheet",
                              "AXDialog", "AXMenu", "AXList", "AXTable"]
    var queue = [(window, [AXUIElement]())], urls = [String]()
    var index = 0
    while index < queue.count, now() < until {
        let (node, parents) = queue[index]
        index += 1
        guard let role = allowed(node) else { continue }
        if role == "AXWebArea" {
            if safePath(parents, node) { urls.append(safeURL(attr(node, "AXURL"))) }
            continue
        }
        if stops.contains(role) { continue }
        if parents.count < 12, let children = attr(node, "AXChildren") as? [AXUIElement] {
            guard queue.count + children.count <= 192 else { return ["unproved": true] }
            for child in children { queue.append((child, parents + [node])) }
        }
    }
    return ["web": urls, "partial": index < queue.count]
}

// Start observing real foreground ownership before the cell. Only the Return
// receipt starts AX reads. EOF cancels the observer, including on Stop or Pause.
var input = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
var previous: Bool?, started: Double?, next = 0.0
let hardEnd = now() + 40
while now() < hardEnd && sameProcess() {
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.001))
    if let owner = NSWorkspace.shared.frontmostApplication {
        let front = owner.processIdentifier == pid
        if previous != front { emit(["at": stamp(), "frontmost": front]); previous = front }
    }
    if let started {
        if now() - started >= 5 { break }
        if now() >= next {
            let at = stamp()
            var row = sample()
            row["at"] = at
            row["ms"] = stamp() - at
            emit(row)
            repeat { next += 0.1 } while next < now()
        }
    }
    if poll(&input, 1, 10) > 0 {
        guard let line = readLine(), line == "return", started == nil else { break }
        next = now(); started = next
    }
}
