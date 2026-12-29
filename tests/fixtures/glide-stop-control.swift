func check(_ yes: Bool, _ message: String) { if !yes { print(message); exit(1) } }
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let button = GlideStopButton()
let window = NSWindow(contentRect: NSRect(x: -20000, y: -20000, width: 220, height: 60), styleMask: .borderless, backing: .buffered, defer: false)
window.contentView!.addSubview(button)
var stops = 0
button.stop = { stops += 1 }
check(!button.accessibilityPerformPress(), "AX press accepted")
button.accessibilityPerformAction(.press)
check(stops == 0, "legacy AX press accepted")
func event(_ state: CGEventSourceStateID, pid: Int64, type: CGEventType, data: Int64 = 0) -> NSEvent {
    let source = CGEventSource(stateID: state)!
    let cg = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: .zero, mouseButton: .left)!
    cg.setIntegerValueField(.eventSourceStateID, value: Int64(state.rawValue))
    cg.setIntegerValueField(.eventSourceUnixProcessID, value: pid)
    cg.setIntegerValueField(.eventSourceUserData, value: data)
    cg.setIntegerValueField(CGEventField(rawValue: 51)!, value: Int64(window.windowNumber))
    cg.timestamp = DispatchTime.now().uptimeNanoseconds
    return NSEvent(cgEvent: cg)!
}
for state in [CGEventSourceStateID.privateState, .combinedSessionState, .hidSystemState] {
    let down = event(state, pid: Int64(getpid()), type: .leftMouseDown)
    let up = event(state, pid: Int64(getpid()), type: .leftMouseUp)
    button.mouseDown(with: down); check(stops == 0, "posted event accepted")
}
let down = event(.hidSystemState, pid: 0, type: .leftMouseDown)
let up = event(.hidSystemState, pid: 0, type: .leftMouseUp)
button.mouseDown(with: down)
check(stops == 1, "person click refused")
button.mouseDown(with: down)
check(stops == 1, "same click accepted twice")
check(stops == 1, "one person click, one stop")
func key(pid: Int64, repeatKey: Bool = false) -> NSEvent {
    let source = CGEventSource(stateID: .hidSystemState)!
    let cg = CGEvent(keyboardEventSource: source, virtualKey: 49, keyDown: true)!
    cg.setIntegerValueField(.eventSourceStateID, value: Int64(CGEventSourceStateID.hidSystemState.rawValue))
    cg.setIntegerValueField(.eventSourceUnixProcessID, value: pid)
    cg.setIntegerValueField(.eventSourceUserData, value: 0)
    cg.setIntegerValueField(.keyboardEventAutorepeat, value: repeatKey ? 1 : 0)
    cg.setIntegerValueField(CGEventField(rawValue: 51)!, value: Int64(window.windowNumber))
    cg.timestamp = DispatchTime.now().uptimeNanoseconds
    return NSEvent(cgEvent: cg)!
}
check(window.makeFirstResponder(button), "button cannot receive a person's key")
button.keyDown(with: key(pid: Int64(getpid())))
button.keyDown(with: key(pid: 0, repeatKey: true))
check(stops == 1, "posted or repeated key accepted")
button.keyDown(with: key(pid: 0))
check(stops == 2, "person key refused")
_ = window.makeFirstResponder(nil)
button.keyDown(with: key(pid: 0))
check(stops == 2, "unfocused key accepted")
// GLF6: windowless local input names only its process.
let nonce = String(repeating: "a", count: 64), token = String(repeating: "b", count: 32)
let processOnly = GlideStopFrame.parse(["hand": "glide-stop", "nonce": nonce, "token": token, "phase": "begin", "pid": 42])
check(processOnly?.pid == 42 && processOnly?.window == 0, "process-only begin refused")
check(GlideStopFrame.parse(["hand": "glide-stop", "nonce": nonce, "token": token, "phase": "begin", "pid": 42, "windowId": 0]) == nil, "window 0 admitted")
check(GlideStopFrame.parse(["hand": "glide-stop", "nonce": nonce, "token": token, "phase": "begin"]) == nil, "begin without pid admitted")
check(GlideStopFrame.parse(["hand": "glide-stop", "nonce": nonce, "token": token, "phase": "begin", "pid": 42, "windowId": 7])?.window == 7, "window begin changed")

let screen = CGRect(x: -1000, y: 200, width: 1000, height: 800)
let corner = glideStopCorner(screen, top: 976)
check(corner.maxX == -8 && corner.maxY == 968 && screen.contains(corner), "corner misplaced")
final class FakeSurface: GlideStopSurface {
    var press: (() -> Void)?
    var visible = true
    var label: String?
    func showStop(pid: Int32, desktop: String?, stop: @escaping () -> Void) { label = desktop; press = stop }
    func hideStop() { press = nil }
    var stopVisible: Bool { visible }
    var itemShown: Bool { visible }
    var itemOnScreen: Bool { visible }
}
let frame = GlideStopFrame(nonce: nonce, token: token, phase: "begin", pid: 42, window: 7)
func row(_ pid: Int, _ number: Int, layer: Int, x: Double) -> [String: Any] {
    [kCGWindowOwnerPID as String: NSNumber(value: pid), kCGWindowNumber as String: NSNumber(value: number)]
}
let rows = [row(9, 1, layer: 0, x: 1), row(42, 2, layer: 25, x: 2), row(42, 3, layer: 0, x: 3), row(42, 4, layer: 0, x: 4)]
let away = row(42, 7, layer: 0, x: 7)
check(frame.desktopLabel(rows: rows + [away], name: "TextEdit") == "Working in TextEdit on another desktop", "other desktop missing")
check(frame.desktopLabel(rows: rows, name: "TextEdit") == nil, "wrong number")
check(frame.desktopLabel(rows: [row(9, 7, layer: 0, x: 7)], name: "TextEdit") == nil, "wrong owner")
var visible = away; visible[kCGWindowIsOnscreen as String] = true
check(frame.desktopLabel(rows: [visible], name: "TextEdit", all: { [away] }) == nil, "visible window")
check(frame.desktopLabel(rows: [], name: "TextEdit", all: { rows + [away] }) == "Working in TextEdit on another desktop", "missing CG fallback")
check(frame.desktopLabel(rows: [], name: "TextEdit", all: { [row(9, 7, layer: 0, x: 7)] }) == nil, "foreign fallback")
let surface = FakeSurface()
var phases = [String]()
final class FakeCorner: GlideCornerSurface {
    var available = true
    var press: (() -> Void)?
    var label: String?
    func show(desktop: String?, stop: @escaping () -> Void) -> Bool { label = desktop; press = stop; return available }
    func dismiss() { press = nil }
}
let fallback = FakeCorner()
let control = GlideStopControl(corner: fallback, desktopLabel: {
    $0.desktopLabel(rows: [], name: "TextEdit", all: { [away] })
}) { message in
    let phase = message["phase"] as! String
    if phase == "session-stop" {
        check(Set(message.keys) == ["hand", "nonce", "phase"] && message["nonce"] as? String == nonce &&
            message["hand"] as? String == "glide-stop", "wrong session frame")
    }
    phases.append(phase)
}
control.surface = surface
control.receive(processOnly!)
check(phases == ["ready"], "windowless begin refused")
let end = GlideStopFrame(nonce: nonce, token: token, phase: "end")
control.receive(end)
check(surface.press != nil && phases == ["ready", "ended"], "icon blinked between actions")
let next = GlideStopFrame(nonce: nonce, token: String(repeating: "c", count: 32), phase: "begin", pid: 42, window: 7)
control.receive(next)
control.receive(end)
check(phases.suffix(2) == ["ready", "ended"], "stale end changed active control")
for state in [CGEventSourceStateID.privateState, .combinedSessionState, .hidSystemState] {
    let posted = event(state, pid: Int64(getpid()), type: .leftMouseDown)
    if glideStatusPress(posted, in: window) { surface.press?() }
    check(phases.last == "ended", "posted status press accepted")
    check(!glideMenuPress(event(state, pid: Int64(getpid()), type: .leftMouseUp), in: window, highlighted: true), "posted menu press accepted")
}
let start = ProcessInfo.processInfo.systemUptime
let click = event(.hidSystemState, pid: 0, type: .leftMouseDown)
if glideStatusPress(click, in: window) { surface.press?() }
let elapsed = (ProcessInfo.processInfo.systemUptime - start) * 1000
check(phases.last == "stop" && elapsed < 500 && surface.press == nil, "status stop missed bound")
check(!glideStatusPress(click, in: window), "replay accepted")
control.receive(next)
if glideMenuPress(event(.hidSystemState, pid: 0, type: .leftMouseUp), in: window, highlighted: true) { surface.press?() }
check(phases.suffix(2) == ["ready", "stop"], "menu did not stop")
var lost = [String]()
for (press, begin) in [(0.2, 0.5), (0.95, 1.10), (0.2, 2.2), (0.5, 6.0)] {
    control.receive(processOnly!)
    control.receive(end)
    let ended = Date()
    RunLoop.main.run(until: ended.addingTimeInterval(press))
    check(surface.press != nil, "no square at \(press)")
    phases.removeAll()
    surface.press?()
    if phases != ["session-stop"] { lost.append("no immediate Stop at \(press)") }
    RunLoop.main.run(until: ended.addingTimeInterval(begin))
    phases.removeAll()
    control.receive(next)
    if phases != ["ready"] { lost.append("\(press)/\(begin): \(phases)") }
    control.close()
}
check(lost.isEmpty, "gap click lost \(lost)")
control.receive(processOnly!)
control.receive(end)
RunLoop.main.run(until: Date().addingTimeInterval(0.7))
check(surface.press != nil, "grace expired early")
RunLoop.main.run(until: Date().addingTimeInterval(0.5))
check(surface.press == nil, "icon failed to return to idle")
control.close()
let safe = CGRect(x: -400, y: 976, width: 400, height: 24)
let item = CGRect(x: -100, y: 976, width: 30, height: 24)
let work = CGRect(x: -1000, y: 200, width: 1000, height: 776)
func onBar(_ rect: CGRect, _ visible: CGRect, hidden: Bool = false, safeAreas: [CGRect] = [safe]) -> Bool {
    glideStopOnBar(rect, screen: screen, visible: visible, hidden: hidden, notch: true, safeAreas: safeAreas)
}
check(onBar(item, work), "reachable item lost")
check(!onBar(item, screen) && !onBar(item, work, hidden: true), "auto-hidden bar trusted")
check(!onBar(item.offsetBy(dx: -310, dy: 0), work) && !onBar(item, work, safeAreas: []), "notch overlap trusted")
check(!onBar(item.offsetBy(dx: 90, dy: 0), work), "overflow trusted")
check(alwaysAllowedTitle(["Safari"]) == "Always allowed: Safari", "short title changed")
let title = alwaysAllowedTitle(Array(repeating: String(repeating: "a", count: 80), count: 24))
check(title.count == 60 && title.hasSuffix("…"), "title not capped")
surface.visible = false
control.receive(next)
check(fallback.press != nil && phases.last == "ready", "missing corner")
check(surface.label == "Working in TextEdit on another desktop" && fallback.label == surface.label, "desktop label lost")
surface.visible = true
RunLoop.main.run(until: Date().addingTimeInterval(0.3))
check(fallback.press == nil, "corner stayed after reveal")
surface.visible = false
RunLoop.main.run(until: Date().addingTimeInterval(0.3))
check(fallback.press != nil, "corner missing after auto-hide")
fallback.press?()
check(phases.last == "stop" && fallback.press == nil, "corner failed to stop")
fallback.available = false
control.receive(next)
check(phases.last == "unavailable", "missing surfaces admitted input")
check(!window.isVisible, "fixture showed a window")
print("statusDownToStopMs=\(elapsed) visible=0")
