import AppKit
import ApplicationServices

// On the disposable VM, never press or dismiss an authorization dialog.
// Ignore desktop elements and the menu bar. Hide only Device Hub and verify
// its absence before a fixture can start.
enum Decision { case block, hub, other }
func classify(_ owner: String, layer: Int) -> Decision {
    if ["UserNotificationCenter", "SecurityAgent", "CoreServicesUIAgent", "coreautha"].contains(owner) { return .block }
    if layer == 0 && ["Device Hub", "DeviceHub"].contains(owner) { return .hub }
    return .other
}
if CommandLine.arguments.dropFirst() == ["--self-test"] {
    guard classify("Device Hub", layer: 0) == .hub, classify("Owner", layer: 0) == .other,
          classify("SecurityAgent", layer: 8) == .block, classify("coreautha", layer: 0) == .block,
          classify("CoreServicesUIAgent", layer: 0) == .block else { exit(1) }
    print("ok")
    exit(0)
}
let setup = CommandLine.arguments.dropFirst() == ["--prepare"]
guard setup || CommandLine.arguments.dropFirst() == ["--check"] else { exit(64) }
guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else { exit(2) }
if setup {
    for bundle in ["com.apple.TextEdit", "com.apple.Safari", "org.mozilla.firefox"] {
        guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty else { exit(3) }
    }
}
func check(hide: Bool) {
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] else { exit(4) }
    var hidden = Set<Int32>()
    for window in windows {
        guard let owner = window[kCGWindowOwnerName as String] as? String,
              let layer = window[kCGWindowLayer as String] as? Int else { exit(4) }
        switch classify(owner, layer: layer) {
        case .block: exit(5)
        case .hub:
            // Permission checks run before preparation too. Only --prepare
            // owns the hide action and the second census that verifies it.
            guard setup else { continue }
            guard hide, let pid = window[kCGWindowOwnerPID as String] as? Int32 else { exit(6) }
            if hidden.insert(pid).inserted {
                guard let app = NSRunningApplication(processIdentifier: pid),
                      ["Device Hub", "DeviceHub"].contains(app.localizedName ?? ""), app.hide() else { exit(6) }
            }
        case .other: break
        }
    }
}
if setup { check(hide: true); Thread.sleep(forTimeInterval: 0.5) }
check(hide: false)
print("ok")
