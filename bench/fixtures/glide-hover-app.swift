// Owned fixture only. --dump validates the action contract without an app/window.
import AppKit
import WebKit
import IOKit

// IOHIDSystem is independent of Quartz's per-event totals. An unavailable
// reading supplies no evidence of quiet.
private func deviceIdleSeconds() -> Double {
    let service = IOServiceGetMatchingService(0, IOServiceMatching("IOHIDSystem"))
    guard service != 0 else { return 0 }
    defer { IOObjectRelease(service) }
    guard let value = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString,
        kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber else { return 0 }
    let seconds = value.doubleValue / 1e9
    return seconds.isFinite && seconds >= 0 ? seconds : 0
}

final class HoverButton: NSButton {
    weak var alternate: NSTextField?
    override func accessibilityPerformShowAlternateUI() -> Bool {
        alternate?.isHidden = false; print("{\"alternateVisible\":true,\"action\":\"alternate\"}"); fflush(stdout); return true
    }
    override func accessibilityPerformShowDefaultUI() -> Bool {
        alternate?.isHidden = true; print("{\"alternateVisible\":false,\"action\":\"default\"}"); fflush(stdout); return true
    }
    override func isAccessibilityAlternateUIVisible() -> Bool { alternate?.isHidden == false }
}
if CommandLine.arguments.contains("--dump") {
    print("{\"actions\":[\"AXShowAlternateUI\",\"AXShowDefaultUI\"],\"capture\":\"window-only\"}")
} else {
    let mode = CommandLine.arguments.dropFirst().first ?? "invalid"
    guard ["appkit", "webkit", "foreground"].contains(mode) else { exit(64) }
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let window = NSWindow(contentRect: NSRect(x: mode == "foreground" ? 750 : 100, y: 200, width: 600, height: 360),
        styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = "GPH2 " + mode
    window.isReleasedWhenClosed = false
    if mode == "appkit" {
        let button = HoverButton(frame: NSRect(x: 40, y: 160, width: 180, height: 40))
        button.title = "GPH2 alternate UI"; button.setAccessibilityIdentifier("gph2-hover")
        let label = NSTextField(labelWithString: "GPH2 semantic tooltip inside this window")
        label.frame = NSRect(x: 40, y: 110, width: 450, height: 30); label.isHidden = true
        button.alternate = label
        window.contentView!.addSubview(button); window.contentView!.addSubview(label)
    } else if mode == "webkit" {
        let view = WKWebView(frame: window.contentView!.bounds)
        // Local HTML only. CSS and tooltip behavior are independently unobserved
        // if WebKit does not advertise reversible AX actions for this button.
        view.loadHTMLString("<style>button:hover{background:red}button{margin:40px}</style><button id='gph2-hover' title='GPH2 web tooltip'>GPH2 web hover</button>", baseURL: nil)
        window.contentView!.addSubview(view)
    } else {
        let label = NSTextField(labelWithString: "Owned foreground witness")
        label.frame = NSRect(x: 40, y: 160, width: 400, height: 30); window.contentView!.addSubview(label)
    }
    window.orderFrontRegardless()
    if mode == "foreground" { app.activate(ignoringOtherApps: true) }
    var focusChanges = 0, pointerChanges = 0, spaceChanges = 0
    var previousFront: pid_t?, previousPoint: CGPoint?
    var observer: NSObjectProtocol?
    if mode == "foreground" {
        observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object:nil, queue:.main) { _ in spaceChanges += 1 }
        Timer.scheduledTimer(withTimeInterval:0.02, repeats:true) { _ in
            let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
            let point = CGEvent(source:nil)?.location
            if let before = previousFront, before != front { focusChanges += 1 }
            if let before = previousPoint, before != point { pointerChanges += 1 }
            previousFront = front; previousPoint = point
            let state: [String:Any] = ["focusChanges":focusChanges,"pointerChanges":pointerChanges,"spaceChanges":spaceChanges,
                "idle":min(CGEventSource.secondsSinceLastEventType(.hidSystemState,eventType:CGEventType(rawValue:UInt32.max)!), deviceIdleSeconds())]
            if let data = try? JSONSerialization.data(withJSONObject:state) { print(String(decoding:data,as:UTF8.self)); fflush(stdout) }
        }
    }
    // EOF closes only the fixture window and exits this owned process.
    DispatchQueue.global().async { while readLine() != nil {}; DispatchQueue.main.async { app.terminate(nil) } }
    app.run()
}
