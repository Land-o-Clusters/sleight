// One Messages API action per invocation. Never request permission or read the clipboard.
import AppKit
import ScreenCaptureKit

struct Action: Decodable {
    let pid: Int32?
    let expected: UInt32?
    let bounds: [String: Double]?
    let windowId: UInt32?
    let region: [Double]?
    let app: String
    let name: String
    let text: String?
    let coordinate: [Double]?
    let start_coordinate: [Double]?
    let scroll_direction: String?
    let scroll_amount: Int32?
    let count: Int?
}

enum Refusal: Error { case permission, wrongApp, invalid, capture, closed, windowChanged }

@main struct Computer {
    static let keys: [String: CGKeyCode] = [
        "a":0,"s":1,"d":2,"f":3,"h":4,"g":5,"z":6,"x":7,"c":8,"v":9,"b":11,
        "q":12,"w":13,"e":14,"r":15,"y":16,"t":17,"1":18,"2":19,"3":20,"4":21,
        "6":22,"5":23,"=":24,"9":25,"7":26,"-":27,"8":28,"0":29,"]":30,"o":31,
        "u":32,"[":33,"i":34,"p":35,"return":36,"enter":36,"l":37,"j":38,"'":39,
        "k":40,";":41,",":43,"/":44,"n":45,"m":46,".":47,"tab":48,"space":49,
        "backspace":51,"escape":53,"esc":53,"home":115,"page_up":116,"delete":117,
        "minus":27,"slash":44,"colon":41,":":41,"period":47,"comma":43,"semicolon":41,
        "prior":116,"next":121,"pageup":116,"pagedown":121,"forwarddelete":117,"equal":24,
        "end":119,"page_down":121,"left":123,"right":124,"down":125,"up":126
    ]

    static func modifiers(_ parts: [String]) throws -> CGEventFlags {
        var flags: CGEventFlags = []
        for part in parts {
            switch part {
            case "cmd", "command", "super", "super_l", "super_r", "meta": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "ctrl", "control": flags.insert(.maskControl)
            case "alt", "option": flags.insert(.maskAlternate)
            default: throw Refusal.invalid
            }
        }
        return flags
    }

    @MainActor static func main() async {
        do {
#if H2H_OFFLINE
            let frame = CGRect(x: 10, y: 20, width: 300, height: 200)
            switch CommandLine.arguments.last {
            case "panel", "hosted", "second", "replaced":
                let kind = CommandLine.arguments.last
                func row(_ id: Int, _ bounds: CGRect, _ visible: Bool, _ owner: Int = 8) -> [String: Any] {
                    [kCGWindowNumber as String: id, kCGWindowLayer as String: 0, kCGWindowOwnerPID as String: owner,
                     kCGWindowBounds as String: bounds.dictionaryRepresentation, kCGWindowIsOnscreen as String: visible]
                }
                let shell = row(44, frame.insetBy(dx: -30, dy: -30), true)
                var rows = [shell, row(33, frame, false)]
                if kind == "second" { rows.append(row(45, frame, true)) }
                if kind == "panel" { rows.insert(row(46, frame, true, 9), at: 0) }
                let list = AppWindow.fold(AppWindow.parse(rows)).filter(\.onScreen)
                let result = try pinned(list, pid: 8, expected: kind == "replaced" ? 44 : 33)
                guard result == (33, frame) else { throw Refusal.invalid }
            case "capture": throw Refusal.capture
            case "front": throw Refusal.wrongApp
            default: throw Refusal.invalid
            }
#else
            try await perform()
#endif
        }
        catch Refusal.capture { exit(16) }
        catch Refusal.windowChanged { exit(15) }
        catch Refusal.closed { exit(14) }
        catch Refusal.permission { exit(10) }
        catch Refusal.wrongApp { exit(11) }
        catch Refusal.invalid, is DecodingError { exit(12) }
        catch { exit(13) }
    }

    static func pinned(_ rows: [AppWindow], pid: Int32, expected: UInt32?) throws -> (UInt32, CGRect) {
        let windows = rows.filter { $0.pid == Int(pid) && $0.layer == 0 && $0.alpha > 0 }
        guard windows.count == 1, let window = windows.first, let number = window.id.flatMap(UInt32.init(exactly:)),
              (expected ?? number) == number, let frame = window.bounds, !frame.isEmpty else { throw Refusal.windowChanged }
        for row in rows {
            if row.order == window.order { break }
            guard row.layer == 0, row.alpha > 0 else { continue }
            guard let rect = row.bounds, !rect.intersects(frame) else { throw Refusal.windowChanged }
        }
        return (number, frame)
    }

    static func visibleWindows() throws -> [AppWindow] {
        func list(_ scope: CGWindowListOption) throws -> [AppWindow] {
            guard let rows = CGWindowListCopyWindowInfo([scope, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]] else { throw Refusal.capture }
            return AppWindow.parse(rows, levels: [0])
        }
        let visible = try list(.optionOnScreenOnly)
        guard visible.contains(where: \.possibleShell) else { return visible }
        return AppWindow.fold(try list(.optionAll)).filter(\.onScreen)
    }

    @MainActor static func perform() async throws {
        guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else { throw Refusal.permission }
        if CommandLine.arguments == [CommandLine.arguments[0], "--probe"] { return }
        // Record only the pasteboard generation. Never request its contents.
        if CommandLine.arguments == [CommandLine.arguments[0], "--change-count"] {
            print(NSPasteboard.general.changeCount)
            return
        }
        let a = try JSONDecoder().decode(Action.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let apps = ["Finder":"com.apple.finder", "TextEdit":"com.apple.TextEdit",
                    "Safari":"com.apple.Safari", "Firefox":"org.mozilla.firefox"]
        guard let bundle = apps[a.app] else { throw Refusal.invalid }
        let matches = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
            .filter { a.pid == nil || $0.processIdentifier == a.pid }
        guard matches.count == 1, let target = matches.first else { throw Refusal.windowChanged }
        if a.name == "activate" && !target.isActive {
            _ = target.activate(options: [])
            for attempt in 0..<60 {
                if target.isActive { break }
                if attempt == 10 {
                    let element = AXUIElementCreateApplication(target.processIdentifier)
                    guard AXUIElementSetAttributeValue(element, kAXFrontmostAttribute as CFString, kCFBooleanTrue) == .success
                    else { throw Refusal.wrongApp }
                }
                try await Task.sleep(nanoseconds: 50_000_000)
            }
        }
        // Safari's AX reference is opaque. Resolve the CG number only after
        // activation, with no ambiguity about other windows of the same app.
        let capture = a.name == "screenshot" || a.name == "zoom"
        let rows = try visibleWindows()
        if capture && !rows.contains(where: { $0.pid == Int(target.processIdentifier) && $0.alpha > 0 }) { throw Refusal.closed }
        guard let front = NSWorkspace.shared.frontmostApplication,
              front.processIdentifier == target.processIdentifier else { throw Refusal.wrongApp }
        // A panel or a replaced same-app window invalidates this action only.
        // Keep the original pin and never send input to a replacement.
        let (number, frame) = try pinned(rows, pid: target.processIdentifier, expected: a.expected ?? a.windowId)
        if a.name == "validate" {
            guard let b = a.bounds, b["x"] == frame.minX, b["y"] == frame.minY,
                  b["width"] == frame.width, b["height"] == frame.height else { throw Refusal.windowChanged }
        }
        if a.name == "activate" {
            let info: [String: Any] = ["windowId":number,
                "bounds":["x":frame.minX, "y":frame.minY, "width":frame.width, "height":frame.height]]
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: info))
            return
        }
        let id = CGMainDisplayID(), bounds = CGDisplayBounds(id)
        let scale = min(1, 1600 / bounds.width, 1100 / bounds.height)
        if capture {
            guard let list = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true),
                  let display = list.displays.first(where: { $0.displayID == id }),
                  let app = list.applications.first(where: { $0.processID == front.processIdentifier })
            else { throw Refusal.capture }
            let filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
            let config = SCStreamConfiguration()
            config.width = Int(bounds.width * scale)
            config.height = Int(bounds.height * scale)
            config.showsCursor = true
            if a.name == "zoom" {
                guard let r = a.region, r.count == 4 else { throw Refusal.invalid }
                let crop = CGRect(x: r[0]/scale, y: r[1]/scale, width: (r[2]-r[0])/scale, height: (r[3]-r[1])/scale)
                guard r[2] > r[0], r[3] > r[1], bounds.contains(crop) else { throw Refusal.invalid }
                config.sourceRect = crop
                let factor = min(2, 1600/crop.width, 1100/crop.height)
                config.width = max(1, Int(crop.width * factor))
                config.height = max(1, Int(crop.height * factor))
            }
            guard let image = try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config),
                  let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
            else { throw Refusal.capture }
            print(png.base64EncodedString())
            return
        }
        var point = CGEvent(source: nil)?.location ?? .zero
        if let xy = a.coordinate {
            guard xy.count == 2 else { throw Refusal.invalid }
            let unit = a.name == "validate" ? 1.0 : scale
            point = CGPoint(x: xy[0] / unit, y: xy[1] / unit)
        } else if a.name == "scroll" {
            point = CGPoint(x: frame.midX, y: frame.midY)
        }
        var parts = (a.text ?? "").lowercased().split(separator: "+").map(String.init)
        if a.name == "key" || a.name == "type" {
            let literal = a.name == "type"
            guard let code = literal ? 0 : keys[parts.popLast() ?? ""] else { throw Refusal.invalid }
            var flags: CGEventFlags = literal ? [] : try modifiers(parts)
            if !literal && ["colon", ":"].contains(a.text?.lowercased() ?? "") { flags.insert(.maskShift) }
            if flags.contains(.maskControl) && (flags != .maskControl || code != 37) { throw Refusal.invalid }
            if flags.contains(.maskCommand) {
                let navigation: [CGKeyCode] = [115, 116, 119, 121, 123, 124, 125, 126]
                let editing: [CGKeyCode] = [0, 1, 13, 6, 3, 37, 17, 15, 31]
                guard navigation.contains(code) || (flags == .maskCommand && editing.contains(code)) ||
                      (flags == [.maskCommand, .maskAlternate] && code == 3)
                else { throw Refusal.invalid }
            }
            let strings = literal ? (a.text ?? "").map(String.init) : [""]
            for _ in 0..<min(100, max(1, a.count ?? 1)) {
                for string in strings {
                    guard front.isActive else { throw Refusal.wrongApp }
                    for down in [true, false] {
                        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
                        else { throw Refusal.invalid }
                        event.flags = flags
                        if literal {
                            let units = Array(string.utf16)
                            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                        }
                        event.post(tap: .cghidEventTap)
                    }
                }
            }
            return
        }
        guard bounds.contains(point) else { throw Refusal.invalid }
        if a.name == "cursor_position" {
            print("X=\(Int(point.x * scale)), Y=\(Int(point.y * scale))")
            return
        }
        // The menu bar belongs to the system, even when our app is active.
        func validate(_ p: CGPoint) throws {
            guard bounds.contains(p), frame.contains(p), p.y >= NSStatusBar.system.thickness else { throw Refusal.invalid }
            var element: AXUIElement?
            var pid: pid_t = 0
            guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &element) == .success,
                  let element, AXUIElementGetPid(element, &pid) == .success, pid == front.processIdentifier
            else { throw Refusal.invalid }
        }
        try validate(point)
        if a.name == "validate" { return }
        if a.name == "left_click_drag" {
            guard let xy = a.start_coordinate, xy.count == 2, a.coordinate != nil, parts.isEmpty else { throw Refusal.invalid }
            let start = CGPoint(x: xy[0] / scale, y: xy[1] / scale)
            try validate(start)
            // Allocate the entire gesture, including release, before posting down.
            func dragEvent(_ type: CGEventType, _ p: CGPoint) throws -> CGEvent {
                guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
                else { throw Refusal.invalid }
                event.flags = []
                return event
            }
            let move = try dragEvent(.mouseMoved, start), down = try dragEvent(.leftMouseDown, start)
            let samples = try (1...12).map { i -> (CGEvent, CGEvent) in
                let f = CGFloat(i) / 12
                let p = CGPoint(x: start.x + (point.x - start.x) * f, y: start.y + (point.y - start.y) * f)
                return try (dragEvent(.leftMouseDragged, p), dragEvent(.leftMouseUp, p))
            }
            var release = try dragEvent(.leftMouseUp, start)
            guard front.isActive else { throw Refusal.wrongApp }
            move.post(tap: .cghidEventTap)
            down.post(tap: .cghidEventTap)
            defer { release.post(tap: .cghidEventTap) }
            for (event, up) in samples {
                try await Task.sleep(nanoseconds: 12_000_000)
                guard front.isActive else { throw Refusal.wrongApp }
                event.post(tap: .cghidEventTap)
                release = up
            }
            return
        }
        let flags = try modifiers(parts)
        let button: CGMouseButton = a.name == "right_click" ? .right : a.name == "middle_click" ? .center : .left
        func mouse(_ type: CGEventType, _ count: Int64) throws {
            guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button)
            else { throw Refusal.invalid }
            event.flags = flags
            event.setIntegerValueField(.mouseEventClickState, value: count)
            event.post(tap: .cghidEventTap)
        }
        try mouse(.mouseMoved, 0)
        if a.name == "mouse_move" { return }
        if a.name == "scroll" {
            let amount = min(100, max(1, a.scroll_amount ?? 1))
            let vertical: Int32 = a.scroll_direction == "up" ? amount : a.scroll_direction == "down" ? -amount : 0
            let horizontal: Int32 = a.scroll_direction == "left" ? amount : a.scroll_direction == "right" ? -amount : 0
            guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2,
                                      wheel1: vertical, wheel2: horizontal, wheel3: 0) else { throw Refusal.invalid }
            event.flags = flags
            event.post(tap: .cghidEventTap)
            return
        }
        guard ["left_click", "double_click", "triple_click", "right_click", "middle_click"].contains(a.name)
        else { throw Refusal.invalid }
        let n: Int64 = a.name == "double_click" ? 2 : a.name == "triple_click" ? 3 : 1
        for count in 1...n {
            try mouse(button == .left ? .leftMouseDown : button == .right ? .rightMouseDown : .otherMouseDown, count)
            try mouse(button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp, count)
        }
    }
}
