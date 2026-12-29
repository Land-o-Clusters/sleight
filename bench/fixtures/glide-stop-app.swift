// Local, disposable input witness. --dump draws nothing and creates no NSApplication.
import AppKit
import CoreGraphics

func emit(_ value: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: value) {
        print(String(decoding: data, as: UTF8.self)); fflush(stdout)
    }
}
struct InputRecord {
    let at: Double
    let release: Bool
}
func systemSnapshot(_ keys: Set<UInt16>, _ buttons: Set<Int>,
                    keyState: (CGEventSourceStateID, CGKeyCode) -> Bool = { CGEventSource.keyState($0, key: $1) },
                    buttonState: (CGEventSourceStateID, CGMouseButton) -> Bool = { CGEventSource.buttonState($0, button: $1) }) -> [[String: Any]] {
        let sources: [(String, CGEventSourceStateID)] = [("hid", .hidSystemState), ("combined", .combinedSessionState)]
        let system: [[String: Any]] = sources.map { name, source in
            let keyStates: [[String: Any]] = keys.sorted().map { code in
                ["code": Int(code), "down": keyState(source, CGKeyCode(code))]
            }
            let buttonStates: [[String: Any]] = buttons.sorted().map { code in
                ["code": code, "down": buttonState(source, CGMouseButton(rawValue: UInt32(code))!)]
            }
            return ["source": name, "keys": keyStates, "buttons": buttonStates]
        }
        return system
}
func deliveredRecords(_ records: [InputRecord]) -> [[String: Any]] {
    records.map { ["at": $0.at, "release": $0.release] }
}
final class StopFixtureApp: NSApplication {
    var keys = Set<UInt16>(), buttons = Set<Int>()
    var modifiers: UInt = 0
    var records = [InputRecord]()
    var overflow = false
    var usedKeys: Set<UInt16> = [0], usedButtons = Set<Int>()
    override func sendEvent(_ event: NSEvent) {
        var input = true, release = false
        switch event.type {
        case .keyDown: keys.insert(event.keyCode)
        case .keyUp: keys.remove(event.keyCode); release = true
        case .leftMouseDown, .rightMouseDown, .otherMouseDown: buttons.insert(event.buttonNumber)
        case .leftMouseUp, .rightMouseUp, .otherMouseUp: buttons.remove(event.buttonNumber); release = true
        case .flagsChanged:
            let flags = event.modifierFlags.rawValue & 0x9e0000
            release = flags & ~modifiers == 0; modifiers = flags
        case .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel: break
        default: input = false
        }
        if input {
            switch event.type {
            case .keyDown, .keyUp, .flagsChanged: usedKeys.insert(event.keyCode)
            case .leftMouseDown, .rightMouseDown, .otherMouseDown,
                 .leftMouseUp, .rightMouseUp, .otherMouseUp,
                 .leftMouseDragged, .rightMouseDragged, .otherMouseDragged: usedButtons.insert(event.buttonNumber)
            default: break
            }
            if records.count >= 65536 { overflow = true }
            else { records.append(InputRecord(at: Date().timeIntervalSince1970 * 1000, release: release)) }
            emit(["event": "input", "release": release, "at": Date().timeIntervalSince1970 * 1000])
        }
        super.sendEvent(event)
    }
    func snapshot(_ id: Int) {
        // Include the Unicode typing key even if its down event never reached this window.
        let system = systemSnapshot(usedKeys, usedButtons)
        let delivered: [[String: Any]] = deliveredRecords(records)
        emit(["id": id, "buttons": buttons.count, "keys": keys.count, "modifiers": modifiers.nonzeroBitCount,
              "inputs": records.filter { !$0.release }.count, "records": delivered,
              "lastInputAt": records.last(where: { !$0.release }).map { $0.at as Any } ?? NSNull(),
              "usedKeys": usedKeys.sorted().map(Int.init), "usedButtons": usedButtons.sorted(),
              "system": system, "observedAt": Date().timeIntervalSince1970 * 1000, "overflow": overflow])
    }
}

if CommandLine.arguments.contains("--dump") {
    var queries = 0
    let sampled = systemSnapshot([0, 56], [0, 2], keyState: { _, _ in queries += 1; return false },
                                 buttonState: { _, _ in queries += 1; return true })
    let testRecords = deliveredRecords([InputRecord(at: 1499, release: false), InputRecord(at: 1500, release: false),
                                       InputRecord(at: 1501, release: false), InputRecord(at: 1700, release: true)])
    precondition(queries == 8 && sampled.count == 2 && testRecords.count == 4)
    emit(["schema": "sleight.stop-fixture/1", "apps": 0, "windows": 0, "inputCalls": 0,
          "commands": ["reset", "snapshot", "quit"], "recordsLimit": 65536, "systemSources": ["hid", "combined"], "typingKeys": [0],
          "selfCheck": ["queries": queries, "system": sampled, "records": testRecords]])
} else {
    let app = StopFixtureApp()
    app.setActivationPolicy(.regular)
    let window = NSWindow(contentRect: NSRect(x: 150, y: 200, width: 620, height: 380),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = "Sleight attended Stop fixture"; window.isReleasedWhenClosed = false
    let scroll = NSScrollView(frame: NSRect(x: 20, y: 20, width: 580, height: 340))
    let text = NSTextView(frame: scroll.bounds)
    text.isRichText = false; text.setAccessibilityIdentifier("gvs1-text")
    scroll.documentView = text; scroll.hasVerticalScroller = true
    window.contentView!.addSubview(scroll)
    window.makeKeyAndOrderFront(nil); window.makeFirstResponder(text)
    // Only the owned app is activated, once, in the attended run.
    app.activate(ignoringOtherApps: true)
    emit(["event": "ready", "pid": ProcessInfo.processInfo.processIdentifier, "windowId": window.windowNumber])
    DispatchQueue.global().async {
        while let line = readLine() {
            guard let data = line.data(using: .utf8),
                  let command = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = command["id"] as? Int else { continue }
            DispatchQueue.main.async {
                switch command["op"] as? String {
                case "reset":
                    // Reset never conceals a stuck key or button.
                    if app.keys.isEmpty && app.buttons.isEmpty && app.modifiers == 0 {
                        text.string = ""; app.records.removeAll(); app.overflow = false
                        app.usedKeys = [0]; app.usedButtons.removeAll()
                    }
                    app.snapshot(id)
                case "snapshot":
                    app.snapshot(id)
                case "quit": app.terminate(nil)
                default: emit(["id": id, "error": "INVALID_COMMAND"])
                }
            }
        }
        DispatchQueue.main.async { app.terminate(nil) }
    }
    app.run()
}
