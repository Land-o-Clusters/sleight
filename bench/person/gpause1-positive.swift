import AppKit
import CoreGraphics

func positiveOutput(_ row: [String: Any]) {
    let bytes = try! JSONSerialization.data(withJSONObject: row)
    print(String(data: bytes, encoding: .utf8)!); fflush(stdout)
}
if CommandLine.arguments.contains("--selftest") {
    positiveOutput(["selftest": true, "windows": 0, "posts": 0]); exit(0)
}
var postingPID: Int64 = -1
final class PositiveWindow: NSWindow {
    override func sendEvent(_ event: NSEvent) {
        if let cg = event.cgEvent {
            let source = cg.getIntegerValueField(.eventSourceUnixProcessID)
            let nonce = cg.getIntegerValueField(.eventSourceUserData)
            // This is a control receipt, not the driver's ownership decision.
            // The driver still consumes its own private one-use nonce ledger.
            if source != postingPID || nonce == 0 {
                let type = cg.type.rawValue
                let families: [String: [UInt32]] = ["key": [10, 11, 12, 14], "click": [1, 2, 3, 4, 25, 26],
                    "scroll": [22], "tablet": [23, 24], "gesture": [18, 19, 20, 29, 30, 31, 32, 33, 34, 37, 38]]
                if let family = families.first(where: { $0.value.contains(type) })?.key {
                    positiveOutput(["family": family, "at": Date().timeIntervalSince1970 * 1000])
                }
            }
        }
        super.sendEvent(event)
    }
}
final class PositiveView: NSView {
    override var acceptsFirstResponder: Bool { true }
    override func keyDown(with event: NSEvent) {}
    override func keyUp(with event: NSEvent) {}
    override func scrollWheel(with event: NSEvent) {}
    override func tabletPoint(with event: NSEvent) {}
    override func tabletProximity(with event: NSEvent) {}
    override func magnify(with event: NSEvent) {}
    override func rotate(with event: NSEvent) {}
    override func swipe(with event: NSEvent) {}
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = PositiveWindow(contentRect: NSRect(x: 80, y: 80, width: 640, height: 360),
    styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "GPAUSE1 scratch fixture"
window.isReleasedWhenClosed = false
let view = PositiveView(frame: window.contentView!.bounds)
let button = NSButton(title: "Pulse", target: nil, action: nil)
button.frame = NSRect(x: 270, y: 160, width: 100, height: 32)
button.setAccessibilityIdentifier("gpause1-pulse")
view.addSubview(button); window.contentView = view
window.makeKeyAndOrderFront(nil); window.makeFirstResponder(view)
app.activate(ignoringOtherApps: true)
positiveOutput(["ready": Int(getpid())])
DispatchQueue.global().async {
    while let line = readLine() {
        if line == "stop" { DispatchQueue.main.async { app.terminate(nil) }; return }
        if let pid = Int64(line), pid > 0 { DispatchQueue.main.async { postingPID = pid } }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
