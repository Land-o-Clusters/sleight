// Standalone study host. Never linked into the product driver.
import AppKit
import ApplicationServices
import Carbon
import IOKit.hid

struct ProbeConfig {
    let phase: String
    let seconds: Int
    let nonce: Int64
    let marker: String?
    let observeOnly: Bool
    init(_ data: Data) throws {
        guard let row = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(row.keys) == (row["observeOnly"] == nil ? Set(["phase", "seconds", "nonce", "ownerAwayFile"]) : Set(["phase", "seconds", "nonce", "ownerAwayFile", "observeOnly"])),
              let phase = row["phase"] as? String, ["away", "present"].contains(phase),
              let seconds = row["seconds"] as? NSNumber, CFGetTypeID(seconds) != CFBooleanGetTypeID(),
              seconds.doubleValue == Double(seconds.intValue), (1...60).contains(seconds.intValue),
              let text = row["nonce"] as? String, let nonce = Int64(text), nonce > 0,
              String(nonce) == text else { throw ProbeError.invalid }
        let marker = row["ownerAwayFile"] as? String
        guard phase == "away" ? (marker?.hasPrefix("/") == true) : row["ownerAwayFile"] is NSNull else {
            throw ProbeError.invalid
        }
        guard row["observeOnly"] == nil || row["observeOnly"] as? Bool != nil else { throw ProbeError.invalid }
        observeOnly = row["observeOnly"] as? Bool ?? false
        guard !observeOnly || phase == "away" else { throw ProbeError.invalid }
        self.phase = phase; self.seconds = seconds.intValue; self.nonce = nonce; self.marker = marker
    }
}
enum ProbeError: Error { case invalid }
func emit(_ row: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) else { exit(65) }
    FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
}
func markerIdentity(_ path: String?) -> String? {
    guard let path = path, let a = try? FileManager.default.attributesOfItem(atPath: path),
          a[.type] as? FileAttributeType == .typeRegular,
          (a[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
          let device = a[.systemNumber] as? NSNumber, let inode = a[.systemFileNumber] as? NSNumber else { return nil }
    return "\(device):\(inode)"
}

// Interval comparison, not an invented exact last-input time. Overlap or >3 ms
// read skew is unknown. Even a definite reset has no certified physical origin.
struct IdleSample { let before: Double; let after: Double; let age: Double }
func idleSample() -> IdleSample {
    let before = ProcessInfo.processInfo.systemUptime
    let age = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .init(rawValue: ~UInt32(0))!)
    return IdleSample(before: before, after: ProcessInfo.processInfo.systemUptime, age: age)
}
func idleReset(_ old: IdleSample?, _ new: IdleSample) -> Any {
    guard let old = old, old.age.isFinite, new.age.isFinite, old.age >= 0, new.age >= 0,
          old.after >= old.before, new.after >= new.before, new.before >= old.after,
          old.after - old.before <= 0.003, new.after - new.before <= 0.003 else { return NSNull() }
    let oldLow = old.before - old.age, oldHigh = old.after - old.age
    let newLow = new.before - new.age, newHigh = new.after - new.age
    if newLow > oldHigh { return true }
    if newHigh < oldLow { return NSNull() }
    return NSNull() // Overlap cannot establish absence of input.
}

func metadata(_ event: CGEvent, reset: Any) -> [String: Any] {
    // Deliberately never read key codes, flags, text, locations or wheel deltas.
    return ["type": Int(event.type.rawValue), "timestampNS": String(event.timestamp),
        "pid": event.getIntegerValueField(.eventSourceUnixProcessID),
        "stateID": event.getIntegerValueField(.eventSourceStateID),
        "userData": String(event.getIntegerValueField(.eventSourceUserData)), "hidReset": reset]
}
let pointerTypes: [CGEventType] = [.mouseMoved, .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp,
    .otherMouseDown, .otherMouseUp, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
let keyTypes: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]

final class FixtureView: NSView {
    override var acceptsFirstResponder: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill(); bounds.fill()
        let label = "Owned input witness fixture\nMetadata only. No text or positions are recorded.\nClose this window to stop."
        label.draw(in: bounds.insetBy(dx: 20, dy: 35), withAttributes: [.font: NSFont.systemFont(ofSize: 16)])
    }
    override func keyDown(with event: NSEvent) {}
    override func keyUp(with event: NSEvent) {}
    override func flagsChanged(with event: NSEvent) {}
    override func performKeyEquivalent(with event: NSEvent) -> Bool { true }
    override func mouseDown(with event: NSEvent) {}
    override func mouseUp(with event: NSEvent) {}
    override func mouseDragged(with event: NSEvent) {}
    override func scrollWheel(with event: NSEvent) {}
}
final class FixtureWindow: NSWindow {
    var observe: ((CGEvent) -> Void)?
    override func sendEvent(_ event: NSEvent) {
        if let cg = event.cgEvent, (pointerTypes + keyTypes).contains(cg.type) { observe?(cg) }
        super.sendEvent(event)
    }
}
final class TapContext {
    weak var host: ProbeHost?
    let name: String
    init(_ host: ProbeHost, _ name: String) { self.host = host; self.name = name }
}
let callback: CGEventTapCallBack = { _, type, event, info in
    guard let info = info else { return Unmanaged.passUnretained(event) }
    let context = Unmanaged<TapContext>.fromOpaque(info).takeUnretainedValue()
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        emit(["kind": "tap", "tap": context.name, "status": "disabled"])
        context.host?.tapLost = true
    } else { context.host?.observe(event, tap: context.name) }
    // listenOnly callbacks never consume, alter or replace the original event.
    return Unmanaged.passUnretained(event)
}
struct ScheduledPost {
    let event: CGEvent
    let route: String
    let action: String
    let repetition: Int
    let release: CGEvent?
    let endsHold: Bool
}
final class ProbeHost: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let config: ProbeConfig
    let marker: String?
    var window: FixtureWindow!
    var contexts = [TapContext]()
    var taps = [CFMachPort]()
    var loopSources = [CFRunLoopSource]()
    var timer: Timer?
    var deadline = 0.0
    var emitAfter = 0.0
    var queue = [ScheduledPost]()
    var index = 0
    var tapLost = false
    var ended = false
    var eventCount = 0
    var previousIdle: [String: IdleSample] = [:]
    var stdinSource: DispatchSourceRead?
    var source: CGEventSource?
    init(_ config: ProbeConfig) {
        self.config = config; marker = markerIdentity(config.marker)
    }
    func observe(_ event: CGEvent, tap: String) {
        guard !ended else { return }
        eventCount += 1
        if eventCount > 45000 { finish("record-limit"); return }
        let sample = idleSample()
        var row = metadata(event, reset: idleReset(previousIdle[tap], sample))
        previousIdle[tap] = sample
        row["kind"] = "event"; row["tap"] = tap; emit(row)
    }
    func installTap(_ name: String, types: [CGEventType], allowed: Bool) {
        guard allowed else { emit(["kind": "tap", "tap": name, "status": "permission-missing"]); return }
        let context = TapContext(self, name); contexts.append(context)
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
            options: .listenOnly, eventsOfInterest: mask, callback: callback,
            userInfo: Unmanaged.passUnretained(context).toOpaque()),
              let loop = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
            emit(["kind": "tap", "tap": name, "status": "creation-failed"]); return
        }
        taps.append(tap); loopSources.append(loop)
        CFRunLoopAddSource(CFRunLoopGetMain(), loop, .commonModes)
        emit(["kind": "tap", "tap": name, "status": "installed"])
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        // The phase deadline includes permission checks, fixture setup and emitting.
        deadline = ProcessInfo.processInfo.systemUptime + Double(config.seconds)
        emitAfter = ProcessInfo.processInfo.systemUptime + 1
        emit(["kind": "run", "phase": config.phase, "seconds": config.seconds,
            "pid": getpid(), "nonce": String(config.nonce)])
        let ax = AXIsProcessTrusted()
        let listen = CGPreflightListenEventAccess()
        let post = CGPreflightPostEventAccess()
        emit(["kind": "permissions", "ax": ax, "listen": listen, "post": post,
            "hidListen": Int(IOHIDCheckAccess(kIOHIDRequestTypeListenEvent).rawValue)])
        if config.phase == "away" && (marker == nil || markerIdentity(config.marker) != marker) {
            finish("owner-away-lost"); return
        }
        installTap("pointer", types: pointerTypes, allowed: listen)
        installTap("keyboard", types: keyTypes, allowed: listen)
        // No UI or input is useful when all observation is unavailable.
        if taps.isEmpty { finish("tap-unavailable"); return }
        if config.phase == "away" && !config.observeOnly && !post { finish("post-permission-missing"); return }
        if !config.observeOnly {
        window = FixtureWindow(contentRect: NSRect(x: 180, y: 180, width: 500, height: 300),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Input witness study (owned fixture)"; window.isReleasedWhenClosed = false
        window.delegate = self; window.contentView = FixtureView()
        window.observe = { [weak self] event in self?.observe(event, tap: "fixture") }
        window.makeKeyAndOrderFront(nil); window.makeFirstResponder(window.contentView)
        NSApp.activate(ignoringOtherApps: true)
        if config.phase == "away" {
            do { try prepare() } catch { finish("event-build-failed"); return }
        }
        }
        let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
        input.setEventHandler { [weak self] in
            var buffer = [UInt8](repeating: 0, count: 128)
            let count = read(STDIN_FILENO, &buffer, buffer.count)
            self?.finish(count == 0 ? "stdin-closed" : "stop")
        }
        input.resume(); stdinSource = input
        timer = Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { [weak self] _ in self?.tick() }
    }
    func fixtureOwns(_ point: CGPoint) -> Bool {
        guard window?.isVisible == true, NSApp.keyWindow === window, NSApp.isActive,
              NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid(),
              let rows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else { return false }
        // Inspect metadata only. Any covering foreign window, including a panel, stops session input.
        for row in rows {
            guard let data = row[kCGWindowBounds as String] as? [String: Any],
                  let bounds = CGRect(dictionaryRepresentation: data as CFDictionary), bounds.contains(point),
                  (row[kCGWindowAlpha as String] as? Double ?? 1) > 0 else { continue }
            return (row[kCGWindowOwnerPID as String] as? Int32) == getpid() &&
                (row[kCGWindowNumber as String] as? Int) == window.windowNumber
        }
        return false
    }
    func prepare() throws {
        guard let source = CGEventSource(stateID: .privateState),
              let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventSetWindowLocation") else { throw ProbeError.invalid }
        self.source = source; source.userData = config.nonce
        source.localEventsSuppressionInterval = 0
        let permitAll = CGEventFilterMask(rawValue: 7) // mouse, keyboard, system-defined hardware events
        source.setLocalEventsFilterDuringSuppressionState(permitAll, state: .eventSuppressionStateSuppressionInterval)
        source.setLocalEventsFilterDuringSuppressionState(permitAll, state: .eventSuppressionStateRemoteMouseDrag)
        typealias SetLocation = @convention(c) (CGEvent, CGPoint) -> Void
        let setLocation = unsafeBitCast(symbol, to: SetLocation.self)
        guard let screen = NSScreen.screens.first else { throw ProbeError.invalid }
        let frame = window.frame
        let origin = CGPoint(x: frame.minX, y: screen.frame.maxY - frame.maxY)
        func pointer(_ type: CGEventType, _ offset: Double = 0) throws -> CGEvent {
            let local = CGPoint(x: 160 + offset, y: 150)
            let point = CGPoint(x: origin.x + local.x, y: origin.y + local.y)
            let event: CGEvent
            if type == .scrollWheel {
                guard let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                    wheel1: -12, wheel2: 0, wheel3: 0) else { throw ProbeError.invalid }; event = e
            } else {
                guard let nativeType = NSEvent.EventType(rawValue: UInt(type.rawValue)),
                      let e = NSEvent.mouseEvent(with: nativeType, location: NSPoint(x: local.x, y: frame.height - local.y),
                        modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                        context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)?.cgEvent?.copy()
                    else { throw ProbeError.invalid }
                event = e; event.type = type; event.setSource(source)
                event.setIntegerValueField(.mouseEventSubtype, value: 3)
                event.setIntegerValueField(.mouseEventClickState, value: 1)
                for field: UInt32 in [91, 92] {
                    event.setIntegerValueField(CGEventField(rawValue: field)!, value: Int64(window.windowNumber))
                }
            }
            event.flags = []; event.location = point; setLocation(event, local)
            event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(getpid()))
            event.setIntegerValueField(.eventSourceUserData, value: config.nonce)
            return event
        }
        func key(_ type: CGEventType, code: CGKeyCode, flags: CGEventFlags) throws -> CGEvent {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: type != .keyUp) else { throw ProbeError.invalid }
            event.type = type; event.flags = flags
            event.setIntegerValueField(.keyboardEventAutorepeat, value: 0)
            event.setIntegerValueField(.keyboardEventKeyboardType, value: Int64(LMGetKbdType()))
            event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(getpid()))
            event.setIntegerValueField(.eventSourceUserData, value: config.nonce)
            return event
        }
        for route in ["pid", "session"] {
            for repetition in 1...5 {
                func append(_ event: CGEvent, action: String, release: CGEvent? = nil, endsHold: Bool = false) {
                    queue.append(ScheduledPost(event: event, route: route, action: action, repetition: repetition,
                        release: release, endsHold: endsHold))
                }
                let up = try pointer(.leftMouseUp)
                append(try pointer(.leftMouseDown), action: "click", release: up)
                append(up, action: "click", endsHold: true)
                append(try pointer(.scrollWheel), action: "scroll")
                let shiftUp = try key(.flagsChanged, code: 56, flags: [])
                let aUp = try key(.keyUp, code: 0, flags: .maskShift)
                append(try key(.flagsChanged, code: 56, flags: .maskShift), action: "chord", release: shiftUp)
                append(try key(.keyDown, code: 0, flags: .maskShift), action: "chord", release: aUp)
                append(aUp, action: "chord")
                append(shiftUp, action: "chord", endsHold: true)
                let dragUp = try pointer(.leftMouseUp, 40)
                append(try pointer(.leftMouseDown), action: "drag", release: dragUp)
                for offset in stride(from: 0.0, through: 40.0, by: 10.0) {
                    append(try pointer(.leftMouseDragged, offset), action: "drag")
                }
                append(dragUp, action: "drag", endsHold: true)
            }
        }
    }
    // A separate release stack preserves both the key and its modifier on abort.
    var held = [ScheduledPost]()
    var pendingPost: (row: [String: Any], before: IdleSample)?
    func flushPost() {
        guard var receipt = pendingPost else { return }
        receipt.row["hidReset"] = idleReset(receipt.before, idleSample())
        pendingPost = nil; emit(receipt.row)
    }
    func send(_ item: ScheduledPost, cleanup: Bool = false) {
        flushPost()
        let before = idleSample()
        item.event.timestamp = DispatchTime.now().uptimeNanoseconds
        if item.route == "pid" { item.event.postToPid(getpid()) }
        else { item.event.post(tap: .cgSessionEventTap) }
        var row = metadata(item.event, reset: NSNull())
        row["kind"] = "post"; row["route"] = item.route; row["action"] = item.action
        row["repetition"] = item.repetition; row["cleanup"] = cleanup
        pendingPost = (row: row, before: before)
        if cleanup { flushPost() }
    }
    func tick() {
        guard !ended else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if config.phase == "away" && markerIdentity(config.marker) != marker { finish("owner-away-lost"); return }
        if now >= deadline { finish(config.phase == "away" && index < queue.count ? "phase-cap" : "complete"); return }
        if tapLost { finish("tap-unavailable"); return }
        guard config.phase == "away", now >= emitAfter else { return }
        flushPost()
        guard index < queue.count else { return }
        let item = queue[index]
        // Session posts can reach another app if focus changes. Require the owned
        // fixture to be frontmost and uncovered before every route, including keys.
        let point = item.action == "chord" ? queue[0].event.location : item.event.location
        guard fixtureOwns(point), markerIdentity(config.marker) == marker else { finish("fixture-lost"); return }
        if let release = item.release {
            held.append(ScheduledPost(event: release, route: "pid", action: item.action,
                repetition: item.repetition, release: nil, endsHold: true))
        }
        send(item); index += 1
        if item.endsHold { held.removeAll() }
        emitAfter = now + 0.05
    }
    func windowWillClose(_ notification: Notification) { finish("stop") }
    func finish(_ reason: String) {
        guard !ended else { return }; ended = true
        timer?.invalidate(); stdinSource?.cancel()
        flushPost()
        // Cleanup targets only this live process, even if session focus was lost.
        for release in held.reversed() { send(release, cleanup: true) }; held.removeAll()
        for (tap, loop) in zip(taps, loopSources) {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), loop, .commonModes); CFMachPortInvalidate(tap)
        }
        window?.observe = nil; window?.orderOut(nil); window?.close()
        emit(["kind": "end", "reason": reason])
        NSApp.terminate(nil)
    }
}

let args = Array(CommandLine.arguments.dropFirst())
// Both headless modes return before preflights, NSApplication and event creation.
if args == ["--dump"] {
    emit(["schema": "sleight.input-witness-native/1", "windowsCreated": 0, "tapsCreated": 0,
        "postedEvents": 0, "phaseCapSeconds": 60, "repetitions": 5]); exit(0)
}
if args == ["--validate"] {
    let valid = (try? ProbeConfig(FileHandle.standardInput.readDataToEndOfFile())) != nil
    emit(["valid": valid, "windowsCreated": 0, "tapsCreated": 0, "postedEvents": 0]); exit(valid ? 0 : 65)
}
if args == ["--selftest-idle"] {
    let old = IdleSample(before: 10, after: 10.001, age: 5)
    let reset = idleReset(old, IdleSample(before: 11, after: 11.001, age: 0.1)) as? Bool == true
    let skew = idleReset(old, IdleSample(before: 11, after: 11.01, age: 0.1)) is NSNull
    let overlap = idleReset(old, IdleSample(before: 11, after: 11.001, age: 6)) is NSNull
    emit(["reset": reset, "skewUnknown": skew, "overlapUnknown": overlap,
        "windowsCreated": 0, "tapsCreated": 0, "postedEvents": 0]); exit(reset && skew && overlap ? 0 : 65)
}
guard args.count == 2, args[0] == "--live",
      let data = FileManager.default.contents(atPath: args[1]), let config = try? ProbeConfig(data) else { exit(64) }
let app = NSApplication.shared
let host = ProbeHost(config)
app.setActivationPolicy(config.observeOnly ? .accessory : .regular); app.delegate = host
app.run()
