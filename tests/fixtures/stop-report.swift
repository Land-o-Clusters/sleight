// No application, status item, window, or event tap. The real Stop control with a fake glove and corner.
final class Surface: GlideStopSurface {
    var itemShown = false, itemOnScreen = false, stopVisible = true
    func showStop(pid: Int32, desktop: String?, stop: @escaping () -> Void) {}
    func hideStop() {}
}
final class Corner: GlideCornerSurface {
    var works = true
    func show(desktop: String?, stop: @escaping () -> Void) -> Bool { works }
    func dismiss() {}
}
func check(_ yes: Bool, _ message: String) { if !yes { FileHandle.standardError.write(Data((message + "\n").utf8)); exit(1) } }
func pass(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
let surface = Surface(), corner = Corner()
let control = GlideStopControl(corner: corner, desktopLabel: { _ in nil }, send: { _ in })
control.surface = surface
var listening = false
func send(_ row: [String: Any]) -> Bool {
    guard listening, let bytes = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) else { return false }
    FileHandle.standardOutput.write(bytes + Data([10]))
    return true
}
var built = 0
func traced() -> GlideStopControl { built += 1; return control }
check(GlideStopReport.ifTracing([:], traced(), send: send) == nil, "a report without the trace")
check(GlideStopReport.ifTracing(["SLEIGHT_STOP_REPORT": "0"], traced(), send: send) == nil, "a report with the flag off")
check(built == 0, "tracing off touched the Stop control")
let report = GlideStopReport.ifTracing(["SLEIGHT_STOP_REPORT": "1"], traced(), send: send)!
report.publish() // the channel is not up yet: the row is owed, not lost
listening = true
report.publish()
report.publish() // nothing changed
surface.itemShown = true; report.publish()
surface.itemOnScreen = true; report.publish()
let nonce = String(repeating: "a", count: 64)
let begin = GlideStopFrame(nonce: nonce, token: String(repeating: "b", count: 32), phase: "begin", pid: 42, window: 7)
let end = GlideStopFrame(nonce: nonce, token: begin.token, phase: "end")
control.receive(begin); report.publish()
surface.stopVisible = false; report.publish() // before the control's next check: never "none" during an action
pass(0.25); report.publish()
report.start()
surface.itemOnScreen = false; pass(0.25)
control.receive(end); report.publish()
surface.itemShown = false; pass(0.25)
// An action with no Stop at all is refused, so the report has no row for it.
corner.works = false
control.receive(begin); report.publish()
pass(0.25)
