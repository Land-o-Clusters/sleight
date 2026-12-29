import Foundation
import CoreGraphics
import AppKit
import Darwin

// No window, screenshot, permission request or HID counter read.
// The JS owner launches and validates the scratch child before supplying its pid.
func output(_ row: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!); fflush(stdout)
}
if CommandLine.arguments.contains("--scratch") {
    // The owner tears down this child through stdin after the posting process
    // has completed its matching releases, including terminal cancellation.
    signal(SIGINT, SIG_IGN); signal(SIGTERM, SIG_IGN)
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    DispatchQueue.global().async {
        while let line = readLine() { if line == "stop" { DispatchQueue.main.async { app.terminate(nil) }; return } }
        DispatchQueue.main.async { app.terminate(nil) }
    }
    output(["scratch": Int(getpid())]); app.run(); exit(0)
}
if CommandLine.arguments.contains("--selftest") {
    let source = CGEventSource(stateID: .privateState)!
    let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)!
    event.setIntegerValueField(.eventSourceUserData, value: 42)
    precondition(event.getIntegerValueField(.eventSourceUserData) == 42)
    output(["selftest": true, "posts": 0, "windows": 0]); exit(0)
}
var records: [[String: Any]] = []
// A terminal interrupt may stop the next pair, never its required release.
signal(SIGINT, SIG_IGN); signal(SIGTERM, SIG_IGN)
var stopping = false
let interrupts = [SIGINT, SIGTERM].map { number -> DispatchSourceSignal in
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler { stopping = true }; source.resume(); return source
}
var omitted = 0
let granted = CGPreflightListenEventAccess()
let tap = granted ? CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
    eventsOfInterest: ~CGEventMask(0), callback: { _, type, event, _ in
        if records.count >= 4096 { omitted += 1; return Unmanaged.passUnretained(event) }
        records.append(["type": type.rawValue, "pid": event.getIntegerValueField(.eventSourceUnixProcessID),
            "nonce": event.getIntegerValueField(.eventSourceUserData), "at": event.timestamp])
        return Unmanaged.passUnretained(event)
    }, userInfo: nil) : nil
if let tap = tap { CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, tap, 0), .defaultMode) }
func state() -> [String: Any] {
    ["key": CGEventSource.keyState(.hidSystemState, key: 0),
     "button": CGEventSource.buttonState(.hidSystemState, button: .left),
     "flags": CGEventSource.flagsState(.hidSystemState).rawValue]
}
guard let index = CommandLine.arguments.firstIndex(of: "--target"), CommandLine.arguments.count > index + 1,
      let pid = Int32(CommandLine.arguments[index + 1]), pid > 1, pid != getpid() else { exit(64) }
guard CGPreflightPostEventAccess() else { output(["refused": "POST_GRANT_MISSING", "posts": 0]); exit(1) }
let source = CGEventSource(stateID: .privateState)!
var posted = 0
for type in [CGEventType.keyDown, .keyUp, .leftMouseDown, .leftMouseUp] {
    if stopping && [CGEventType.keyDown, .leftMouseDown].contains(type) { break }
    let event = [CGEventType.keyDown, .keyUp].contains(type)
        ? CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: type == .keyDown)!
        : CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: .zero, mouseButton: .left)!
    let nonce = Int64.random(in: 1...Int64.max)
    event.timestamp = CGEventTimestamp(ProcessInfo.processInfo.systemUptime * 1_000_000_000)
    event.setIntegerValueField(.eventSourceUserData, value: nonce)
    let before = state(), at = ProcessInfo.processInfo.systemUptime
    event.postToPid(pid)
    posted += 1
    let immediate = state()
    CFRunLoopRunInMode(.defaultMode, 0.1, false)
    output(["postType": type.rawValue, "nonce": nonce, "sourcePID": Int(getpid()), "targetPID": pid,
        "at": at, "before": before, "immediate": immediate, "after": state()])
}
if let tap = tap { CFMachPortInvalidate(tap) }
output(["listenGranted": granted, "tapInstalled": tap != nil, "events": records, "omitted": omitted, "posts": posted, "windows": 0, "cancelled": stopping])
withExtendedLifetime(interrupts) {}
