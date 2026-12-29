// Exercise the host blocks synchronously. Only the visibility timer fires between begin and end.
struct Book { func nonce(_ channel: String) -> String? { CommandLine.arguments[1] } }
let nonceBook = Book()
final class Surface: GlideStopSurface {
    var itemShown = true, itemOnScreen = true, stopMonitor: Int? = 1
    // visibility
    func showStop(pid: Int32, desktop: String?, stop: @escaping () -> Void) {}
    func hideStop() {}
}
final class Corner: GlideCornerSurface {
    func show(desktop: String?, stop: @escaping () -> Void) -> Bool { true }
    func dismiss() {}
}
extension GlideStopControl { func tick() { visibility!.fire() } }
final class Host {
    let consent: Surface? = Surface(), channelValidationOnly = false
    let glideStop = GlideStopControl(corner: Corner(), desktopLabel: { _ in nil }, send: { _ in })
    var stopReport: GlideStopReport?
    func launch() {
        // launch
    }
    func receive(_ frame: GlideStopFrame) {
        // receive
    }
}
func mark(_ step: String) { FileHandle.standardOutput.write(Data((step + "\n").utf8)) }
let host = Host(), token = String(repeating: "b", count: 32), nonce = CommandLine.arguments[1]
host.launch()
mark("launch")
host.receive(GlideStopFrame(nonce: nonce, token: token, phase: "begin", pid: 42, window: 7))
mark("begin")
host.consent?.stopMonitor = nil
host.glideStop.tick()
mark("monitor lost")
host.receive(GlideStopFrame(nonce: nonce, token: token, phase: "end"))
mark("end")
