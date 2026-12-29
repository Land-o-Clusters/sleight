// gsaf2 diagnostic (probe kit, opt-in): samples, every 20 ms, the front app, the given app's CG windows and its AX
// windows, and prints one JSON line (epoch ms first) whenever any of them changes. Read-only: no input, no activation.
// Usage: swift front-sampler.swift <bundle id> <seconds>. Ends after <seconds> or when stdin closes.
import AppKit
import ApplicationServices

let bundleID = CommandLine.arguments[1]
let limit = Date().addingTimeInterval(Double(CommandLine.arguments[2]) ?? 120)
FileHandle.standardInput.readabilityHandler = { handle in if handle.availableData.isEmpty { exit(0) } }
var last = ""
func rect(_ value: CFTypeRef?, _ type: AXValueType) -> [Double]? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    if type == .cgPoint { var p = CGPoint.zero; return AXValueGetValue(value as! AXValue, type, &p) ? [p.x, p.y] : nil }
    var s = CGSize.zero; return AXValueGetValue(value as! AXValue, type, &s) ? [s.width, s.height] : nil
}
func copy(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
print(#"{"ready":true}"#); fflush(stdout)
while Date() < limit {
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    let front = NSWorkspace.shared.frontmostApplication
    let target = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first
    var state: [String: Any] = ["front": front?.bundleIdentifier ?? "none", "frontPid": Int(front?.processIdentifier ?? 0)]
    if let target {
        let pid = target.processIdentifier
        state["pid"] = Int(pid); state["active"] = target.isActive
        let rows = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
            .filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(pid) && ($0[kCGWindowLayer as String] as? Int) == 0 }
        state["cg"] = rows.map { row -> [String: Any] in
            let b = row[kCGWindowBounds as String] as? [String: Any] ?? [:]
            return ["id": row[kCGWindowNumber as String] ?? 0, "on": row[kCGWindowIsOnscreen as String] ?? false,
                    "b": [b["X"] ?? 0, b["Y"] ?? 0, b["Width"] ?? 0, b["Height"] ?? 0], "alpha": row[kCGWindowAlpha as String] ?? 0]
        }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.05)
        let windows = copy(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
        state["ax"] = windows.map { window -> [String: Any] in
            ["pos": rect(copy(window, kAXPositionAttribute), .cgPoint) ?? [], "size": rect(copy(window, kAXSizeAttribute), .cgSize) ?? [],
             "main": (copy(window, kAXMainAttribute) as? Bool) ?? false, "sub": (copy(window, kAXSubroleAttribute) as? String) ?? "",
             "title": String(((copy(window, kAXTitleAttribute) as? String) ?? "").prefix(40))]
        }
    }
    let line = String(data: try! JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]), encoding: .utf8)!
    if line != last {
        last = line
        print("{\"t\":\(Int(Date().timeIntervalSince1970 * 1000)),\"s\":\(line)}"); fflush(stdout)
    }
}
