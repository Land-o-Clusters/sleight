// No application, status item, window, or event tap.
final class FixtureMenu { var lastHighlighted: Int? }
final class FixtureItem {
    var menu: FixtureMenu? = FixtureMenu()
    var button: FixtureItem? { self }
    var window: FixtureItem? { self }
    var occlusionState: NSWindow.OcclusionState = []
}
let channelValidationOnly = false
final class Reader {
    let consent: Session? = Session()
    func readBusy() {
        let busy = NSNumber(value: true)
        // REVEAL
    }
}
final class Session: GlideStopSurface {
    var handOpen = true, menuBusy = false, settingsMenu = false
    var cursorPause = (paused: false, pending: Optional<Int>.none, failed: false)
    var yieldingApp: String?, trackingIdleMenu: FixtureMenu?
    let item = FixtureItem(), workingMenu = FixtureMenu(), offersCursor = false
    func writeCursorPickerEvent(_ data: [String: String]) {}
    // MENUS
    var pending: [String: [String: Any]] = [:]
    var menuExpiry: Timer?, menuRetry: Timer?, stopAction: (() -> Void)?, deferredExpiry: (() -> Void)?
    var menuOpens = 0
    var visible = false, stopVisible = true
    var itemShown: Bool { visible }
    var itemOnScreen: Bool { stopVisible }
    func rebuildMenu() { visible = inUse() }
    // IN USE
    func showStop(pid: Int32, desktop: String?, stop: @escaping () -> Void) { stopAction = stop }
    func hideStop() { stopAction = nil }
}
final class Corner: GlideCornerSurface {
    var shown = false
    func show(desktop: String?, stop: @escaping () -> Void) -> Bool { shown = true; return true }
    func dismiss() { shown = false }
}
var failures = [String]()
func check(_ ok: Bool, _ message: String) { if !ok { failures.append(message) } }
let a = Session(), b = Session()
func count() -> Int { [a, b].filter { $0.inUse() }.count }
check(count() == 0, "idle hosts visible")
a.menuBusy = true; check(count() == 1, "first use")
b.menuBusy = true; check(count() == 2, "each session owns its item")
a.menuBusy = false; b.menuBusy = false
for status in ["connected", "connected-idle", "paused", "yielding", "cleanup-required", "disconnected"] {
    a.pending = ["status": ["deadline": Date().timeIntervalSince1970 * 1000 + 10000, "data": ["status": status]]]
    check(a.inUse() == (status != "disconnected"), status)
}
a.pending["card"] = ["deadline": Date().timeIntervalSince1970 * 1000 + 80, "data": ["kind": "payment"]]
a.rebuildMenu()
check(a.visible, "missing request")
RunLoop.main.run(until: Date().addingTimeInterval(0.2))
check(!a.visible, "expired request did not withdraw")
a.cursorPause.paused = true; check(a.inUse(), "paused")
a.cursorPause.paused = false; a.cursorPause.pending = 1; check(a.inUse(), "pause pending")
a.cursorPause.pending = nil; a.cursorPause.failed = true; check(a.inUse(), "pause retry")
a.cursorPause.failed = false; a.yieldingApp = "Fixture"; check(a.inUse(), "yielding")
a.yieldingApp = nil
let idleMenu = a.item.menu!
a.menuWillOpen(idleMenu); check(a.inUse(), "open menu")
a.menuDidClose(idleMenu)
RunLoop.main.run(until: Date().addingTimeInterval(0.02))
check(!a.inUse(), "closed menu")
let corner = Corner()
var phases = [String]()
let control = GlideStopControl(corner: corner, desktopLabel: { _ in nil }, send: { phases.append($0["phase"] as! String) })
control.surface = a
let begin = GlideStopFrame(nonce: "n", token: "first", phase: "begin", pid: 42)
let end = GlideStopFrame(nonce: "n", token: "first", phase: "end")
control.receive(begin)
check(a.inUse() && !corner.shown && phases == ["ready"], "first visible action")
a.menuWillOpen(a.workingMenu)
control.receive(end)
RunLoop.main.run(until: Date().addingTimeInterval(1.2))
check(a.inUse() && a.trackingIdleMenu === a.workingMenu, "lost working menu")
a.menuDidClose(a.workingMenu)
a.stopAction?()
check(phases == ["ready", "ended", "session-stop"], "Stop chosen after grace did nothing")
RunLoop.main.run(until: Date().addingTimeInterval(0.02))
check(!a.inUse(), "retained item after selection")
// Close and reopen the same menu before the queued close runs.
phases.removeAll()
control.receive(begin)
a.menuWillOpen(a.workingMenu)
control.receive(end)
RunLoop.main.run(until: Date().addingTimeInterval(1.2))
a.menuDidClose(a.workingMenu); a.menuWillOpen(a.workingMenu)
RunLoop.main.run(until: Date().addingTimeInterval(0.02))
check(a.inUse() && a.trackingIdleMenu === a.workingMenu, "reopened menu treated as closed")
a.menuDidClose(a.workingMenu); a.stopAction?()
check(phases == ["ready", "ended", "session-stop"], "Stop from a reopened menu did nothing")
RunLoop.main.run(until: Date().addingTimeInterval(0.02))
check(!a.inUse(), "retained item after the reopened menu closed")
a.settingsMenu = true; check(a.inUse(), "standalone settings hidden")
a.settingsMenu = false
for reveal in [true, false] {
    let reader = Reader(), host = reader.consent!
    phases.removeAll()
    control.surface = host
    DispatchQueue.global().async {
        reader.readBusy()
        DispatchQueue.main.async {
            host.stopVisible = host.item.occlusionState.contains(.visible)
            control.receive(begin)
        }
    }
    if reveal {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) {
            host.item.occlusionState = [.visible]
            NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: host.item)
        }
    }
    RunLoop.main.run(until: Date().addingTimeInterval(0.25))
    check(host.visible && phases == ["ready"] && corner.shown != reveal, "first layout or fallback failed")
    check(host.stopVisible || corner.shown, "ready without Stop")
    control.close()
}
if !failures.isEmpty { print(failures); exit(1) }
print("independent items, request expiry, pause, yielding and delayed Stop passed")
