import AppKit

// Only the probe process opens this scratch window. stdout is its private event file.
guard CommandLine.arguments.count == 4 else { exit(64) }
let marker = CommandLine.arguments[1], stop = CommandLine.arguments[2]
let inline = CommandLine.arguments[3].hasPrefix("inline")
let kind = CommandLine.arguments[3].split(separator: "-").last!
let largeDocument = kind == "tiled" || kind == "maximized"
let childGrid = ["sheet", "edge", "panel", "popover", "untitled", "helper", "stacked"].contains(String(kind))
func record(_ row: [String: Any]) {
    print(String(decoding: try! JSONSerialization.data(withJSONObject: row), as: UTF8.self))
    fflush(stdout)
}
func mouse(_ whereSeen: String, _ event: NSEvent) {
    let p = event.locationInWindow
    var row: [String: Any] = ["receiver": whereSeen, "type": event.type.rawValue, "window": event.windowNumber, "x": p.x, "y": p.y]
    if event.type == .scrollWheel {
        row["dy"] = event.scrollingDeltaY
        row["field51"] = event.cgEvent?.getIntegerValueField(CGEventField(rawValue: 51)!)
    }
    record(row)
}

// The menu's tracking loop can consume a down before any window's sendEvent.
final class ProbeApplication: NSApplication {
    override func nextEvent(matching mask: NSEvent.EventTypeMask, until expiration: Date?,
                            inMode mode: RunLoop.Mode, dequeue: Bool) -> NSEvent? {
        let event = super.nextEvent(matching: mask, until: expiration, inMode: mode, dequeue: dequeue)
        if dequeue, let event, [.leftMouseDown, .leftMouseUp, .scrollWheel].contains(event.type) { mouse("queue", event) }
        return event
    }
}

final class Cell: NSAccessibilityElement {
    var sample = false
    override func accessibilityFrame() -> NSRect {
        let rect = super.accessibilityFrame()
        if sample { record(["cellAX": NSStringFromRect(rect)]) }
        return rect
    }
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        NSStringFromSelector(selector) != "accessibilityPerformPress" && super.isAccessibilitySelectorAllowed(selector)
    }
}

final class Grid: NSView {
    var highlighted: Int?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    let rects = (0..<16).map { NSRect(x: ($0 % 4) * 40, y: (3 - $0 / 4) * 40, width: 40, height: 40) }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return }
        setAccessibilityElement(true)
        setAccessibilityRole(inline ? .menu : .group)
        setAccessibilityChildren(rects.enumerated().map { i, rect in
            let cell = Cell()
            cell.sample = i == 9
            cell.setAccessibilityParent(self)
            cell.setAccessibilityRole(.button)
            cell.setAccessibilityLabel("Grid cell \(i % 4 + 1) by \(i / 4 + 1)")
            cell.setAccessibilityEnabled(false)
            cell.setAccessibilityFrameInParentSpace(rect)
            return cell
        })
        record(["menu": window.windowNumber, "level": window.level.rawValue])
    }
    override func accessibilityFrame() -> NSRect {
        let frame = super.accessibilityFrame()
        if inline, let window { record(["menuAX": NSStringFromRect(frame), "bounds": NSStringFromRect(window.frame)]) }
        return frame
    }
    override func draw(_ dirtyRect: NSRect) {
        for (i, rect) in rects.enumerated() {
            (highlighted == i ? NSColor.controlAccentColor : NSColor.secondaryLabelColor).setFill()
            rect.insetBy(dx: 2, dy: 2).fill()
        }
    }
    func cell(_ event: NSEvent) -> Int? {
        let point = convert(event.locationInWindow, from: nil)
        return rects.firstIndex { $0.contains(point) }
    }
    override func mouseMoved(with event: NSEvent) {
        highlighted = cell(event)
        needsDisplay = true
        mouse("grid", event)
    }
    override func scrollWheel(with event: NSEvent) {
        mouse("grid", event)
        super.scrollWheel(with: event)
    }
    override func mouseDown(with event: NSEvent) { mouse("grid", event) }
    override func mouseUp(with event: NSEvent) {
        mouse("grid", event)
        guard let index = cell(event) else { return }
        record(["picked": index, "highlighted": highlighted ?? -1])
        enclosingMenuItem?.menu?.cancelTracking()
    }
}

final class Popup: NSMenu {
    // NSWindow and AppKit AX report bottom-left coordinates. Log our own
    // window-server rows in the top-left coordinates Glide binds against.
    func surfaces() -> [[String: Any]] {
        let rows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID)
        let own = (rows as? [[String: Any]] ?? []).filter { $0[kCGWindowOwnerPID as String] as? Int32 == getpid() }
        // Classify the very rows we print using the driver's matcher, including its tie handling.
        let folded = kind == "edge" ? AppWindow.fold(AppWindow.parse(own)) : []
        return own.compactMap { row in
            guard let number = row[kCGWindowNumber as String] as? Int,
                  let layer = row[kCGWindowLayer as String] as? Int,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
            var sample: [String: Any] = ["number": number, "layer": layer, "rect": NSStringFromRect(rect),
                "frame": [rect.minX, rect.minY, rect.width, rect.height],
                "untitled": (row[kCGWindowName as String] as? String ?? "").isEmpty,
                "visible": row[kCGWindowIsOnscreen as String] as? Bool ?? false]
            if let match = folded.first(where: { $0.id == number }) {
                sample["evenHost"] = match.shellID
                if let host = match.candidate {
                    sample[AppWindow.even(rect, in: host.bounds) ? "evenHost" : "unevenHost"] = host.id
                }
            }
            return sample
        }
    }
    override func accessibilityFrame() -> NSRect {
        let frame = super.accessibilityFrame()
        let ax = CommandLine.arguments[3] == "mismatch" ? frame.offsetBy(dx: 20, dy: 0) : frame
        if let host = items.first?.view?.window {
            let top = NSScreen.screens.first?.frame.maxY ?? 0
            let menuCG = NSRect(x: ax.minX, y: top - ax.maxY, width: ax.width, height: ax.height)
            record(["menuAX": NSStringFromRect(ax), "bounds": NSStringFromRect(host.frame),
                    "menuCG": NSStringFromRect(menuCG), "popupLevel": CGWindowLevelForKey(.popUpMenuWindow),
                    "axHeight": ax.height, "windowHeight": host.frame.height,
                    "surfaces": surfaces()])
        }
        return ax
    }
}

// Only the popup trials need to expose a tracking menu under its opener.
final class MenuButton: NSButton {
    var trackingMenu: NSMenu?
    override func accessibilityChildren() -> [Any]? {
        if let trackingMenu { return [trackingMenu] }
        return []
    }
}

final class Document: NSWindow {
    override func sendEvent(_ event: NSEvent) {
        if [.leftMouseDown, .leftMouseUp, .scrollWheel].contains(event.type) { mouse("document", event) }
        super.sendEvent(event)
    }
    let popup = Popup(title: "Grid choices")
    let popover = NSPopover(), alert = NSAlert()
    var panel: NSPanel?
    var helper: NSWindow?
    private var helperNumber = 0
    func placeHelper(in frame: NSRect) {
        let rect = NSRect(x: frame.minX + 3, y: frame.minY + 10, width: 64, height: 64)
        let child = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
        child.isOpaque = false
        child.backgroundColor = .clear
        child.ignoresMouseEvents = true
        child.hasShadow = false
        child.orderFront(nil)
        helperNumber = child.windowNumber
        helper = child
    }
    // Before AppKit flushes its first transaction, CG can list both windows with empty frames.
    // Let the transparent helper acquire a frame before hiding it. Publish only the later sample.
    func publishReady() -> Bool {
        let rows = helper == nil ? [] : popup.surfaces()
        if let helper {
            func visible(_ number: Int) -> Bool? {
                guard let row = rows.first(where: { $0["number"] as? Int == number }),
                      let frame = row["frame"] as? [CGFloat], frame.count == 4, frame[2] > 0, frame[3] > 0 else { return nil }
                return row["visible"] as? Bool
            }
            guard visible(windowNumber) == true, let showing = visible(helperNumber) else { return false }
            if helper.isVisible { helper.orderOut(nil); return false }
            if showing { return false }
        }
        record(["document": windowNumber, "pid": getpid(), "helper": helperNumber, "surfaces": rows])
        return true
    }
    @objc func showGrid(_ button: NSButton) {
        DispatchQueue.main.async { self.track(button) }
    }
    func track(_ button: NSButton) {
        if kind == "alert" {
            alert.messageText = "Scratch alert"
            alert.addButton(withTitle: "Close")
            DispatchQueue.main.async { self.snapshot() }
            alert.runModal()
            return
        }
        if childGrid {
            let view = Grid(frame: NSRect(x: 0, y: 0, width: kind == "stacked" ? 440 : 160, height: kind == "stacked" ? 300 : 160))
            if kind == "popover" {
                let content = NSViewController()
                content.view = view
                popover.contentViewController = content
                popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            } else {
                let child = NSPanel(contentRect: view.bounds, styleMask: [.titled], backing: .buffered, defer: false)
                panel = child
                child.contentView = view
                if kind == "panel" {
                    child.title = "Scratch panel"
                    child.level = .floating
                    child.center()
                    child.orderFront(nil)
                } else { beginSheet(child) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                if kind == "stacked" {
                    self.alert.messageText = "Replace scratch file?"
                    self.alert.addButton(withTitle: "Cancel")
                    self.beginCriticalSheet(self.alert.window)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { self.snapshot() }
                } else { self.snapshot() }
            }
            return
        }
        if inline {
            let view = Grid(frame: NSRect(x: 100, y: 150, width: 160, height: 160))
            contentView!.addSubview(view)
            return
        }
        guard let button = button as? MenuButton else { return }
        button.trackingMenu = popup
        record(["opening": true])
        popup.popUp(positioning: nil, at: NSPoint(x: button.frame.minX, y: button.frame.minY - 6), in: button.superview)
        record(["closed": true])
        button.trackingMenu = nil
    }
    func snapshot() {
        let child = kind == "alert" || kind == "stacked" ? alert.window : panel ?? popover.contentViewController?.view.window
        if let child {
            record(["child": child.windowNumber, "surfaces": popup.surfaces(),
                    "sheet": panel?.windowNumber ?? 0, "helper": helperNumber])
        }
    }
    @objc func ordinary(_ item: NSMenuItem) { record(["ordinary": item.title]) }
}

let app = ProbeApplication.shared
app.setActivationPolicy(.regular)
let window = Document(contentRect: NSRect(x: 0, y: 0, width: kind == "edge" ? 200 : 480, height: 400),
                      styleMask: [.titled], backing: .buffered, defer: false)
window.title = largeDocument || kind == "untitled" ? "" : "Menu grid probe"
let buttonFrame = NSRect(x: kind == "edge" ? 20 : 100, y: 330, width: 140, height: 36)
let button: NSButton
if largeDocument || childGrid || kind == "alert" || inline {
    button = NSButton(title: "Open grid", target: window, action: #selector(Document.showGrid(_:)))
    button.frame = buttonFrame
} else {
    let menuButton = MenuButton(frame: buttonFrame)
    menuButton.title = "Open grid"
    menuButton.setAccessibilityLabel("Open grid")
    menuButton.target = window
    menuButton.action = #selector(Document.showGrid(_:))
    button = menuButton
}
let item = NSMenuItem()
let grid = Grid(frame: NSRect(x: 0, y: 0, width: 160, height: 160))
grid.addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeAlways, .inVisibleRect, .mouseMoved], owner: grid))
item.view = grid
item.setAccessibilityChildren([grid])
grid.setAccessibilityParent(item)
window.popup.autoenablesItems = false
window.popup.addItem(item)
for title in ["First", "Second"] {
    window.popup.addItem(withTitle: title, action: #selector(Document.ordinary(_:)), keyEquivalent: "").target = window
}
if kind == "longmenu", let screen = NSScreen.main {
    // Fixed-height rows make the content taller than the display even when AppKit clips the menu frame.
    let height: CGFloat = 24, count = Int(screen.frame.height / height) + 10
    for index in 1...count {
        let row = NSMenuItem()
        let label = NSTextField(labelWithString: "Choice \(index)")
        label.frame = NSRect(x: 0, y: 0, width: 160, height: height)
        row.view = label
        window.popup.addItem(row)
    }
    record(["rowsHeight": height * CGFloat(count), "screenHeight": screen.frame.height])
}
window.contentView!.addSubview(button)
window.center()
if kind == "edge", let screen = window.screen {
    window.setFrameTopLeftPoint(NSPoint(x: screen.visibleFrame.minX, y: screen.visibleFrame.maxY))
}
if largeDocument, let screen = window.screen {
    var frame = screen.visibleFrame
    if kind == "tiled" { frame.size.width /= 2 }
    window.setFrame(frame, display: true)
}
window.makeKeyAndOrderFront(nil)
if largeDocument { window.placeHelper(in: window.frame) }
if kind == "helper" {
    // Keep the hidden helper in the list before the input that opens the sheet.
    let frame = window.frame
    window.placeHelper(in: NSRect(x: frame.midX - 80, y: frame.maxY - 200, width: 160, height: 160))
}

let monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp, .scrollWheel]) { event in
    mouse("app", event)
    return event
}
let end = Date().addingTimeInterval(15)
// AppKit can keep tracking a menu without servicing the main run-loop
// timer. End this scratch process even when no mouse event dismisses it.
DispatchQueue.global(qos: .utility).async {
    while Date() < end && FileManager.default.fileExists(atPath: marker) &&
            !FileManager.default.fileExists(atPath: stop) {
        Thread.sleep(forTimeInterval: 0.05)
    }
    Thread.sleep(forTimeInterval: 0.25)
    _exit(0)
}
var ready = false, opened = false
let timer = Timer(timeInterval: 0.05, repeats: true) { _ in
    if !FileManager.default.fileExists(atPath: marker) || FileManager.default.fileExists(atPath: stop) || Date() >= end {
        window.popup.cancelTracking()
        app.terminate(nil)
    } else if !ready {
        ready = window.publishReady()
    } else if !opened && FileManager.default.fileExists(atPath: stop + ".open") {
        opened = true
        button.performClick(nil)
    }
}
RunLoop.main.add(timer, forMode: .common)
RunLoop.main.add(timer, forMode: .eventTracking)
app.run()
