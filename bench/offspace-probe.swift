// Bench-only retained AX root. Compile with DriverPointer.swift and
// -D SLEIGHT_POINTER_STANDALONE. No product admission gate is changed.
import AppKit
import ApplicationServices
import Foundation
import Darwin
import Carbon
import ScreenCaptureKit
import Vision
import ImageIO
import CryptoKit
import IOKit

// IOHIDSystem is independent of Quartz's per-event totals. An unavailable
// reading supplies no evidence of quiet.
private func deviceIdleSeconds() -> Double {
    let service = IOServiceGetMatchingService(0, IOServiceMatching("IOHIDSystem"))
    guard service != 0 else { return 0 }
    defer { IOObjectRelease(service) }
    guard let value = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString,
        kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber else { return 0 }
    let seconds = value.doubleValue / 1e9
    return seconds.isFinite && seconds >= 0 ? seconds : 0
}

private func offEmit(_ row: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: row) {
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
    }
}
private func offReadiness() -> [String: Any] {
    // Queries only. Never request permission or open ScreenCaptureKit here.
    ["schema": "sleight.offspace-readiness/1", "accessibility": AXIsProcessTrusted(),
     "screenRecording": CGPreflightScreenCaptureAccess(), "drawing": false,
     "capture": 0, "input": 0, "permissionRequests": 0]
}
private func offCanonicalPath(_ path: String) -> String? {
    // Foundation rewrites /private/tmp to /tmp on this Mac. Use the same
    // filesystem identity as Node realpath, retaining the no-symlink rule.
    guard let resolved = realpath(path, nil) else { return nil }
    defer { free(resolved) }
    return String(cString: resolved)
}
private var offDeadline = Double.infinity
private var offEffectAttempted = false
private func offAction(_ e: AXUIElement, _ action: CFString) -> AXError {
    offEffectAttempted = true; return AXUIElementPerformAction(e, action)
}
private func offSet(_ e: AXUIElement, _ attribute: CFString, _ value: CFTypeRef) -> AXError {
    offEffectAttempted = true; return AXUIElementSetAttributeValue(e, attribute, value)
}
private func offAX(_ e: AXUIElement, _ name: String, timeout: Float = 0.04) -> CFTypeRef? {
    guard ProcessInfo.processInfo.systemUptime < offDeadline else { return nil }
    AXUIElementSetMessagingTimeout(e, timeout)
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}
private func offElement(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
private func offWindowID(_ element: AXUIElement) -> UInt32? {
    typealias Get = @convention(c) (AXUIElement, UnsafeMutablePointer<UInt32>) -> AXError
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
    var id: UInt32 = 0
    return unsafeBitCast(symbol, to: Get.self)(element, &id) == .success && id > 0 ? id : nil
}
private func offBirth(_ pid: pid_t) -> UInt64? {
    var info = proc_bsdinfo(); let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
    return info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
}
private func offSpaces(_ id: UInt32) -> ([UInt64]?, [UInt64]?) {
    typealias Connection = @convention(c) () -> Int32
    typealias Windows = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
    typealias Displays = @convention(c) (Int32) -> Unmanaged<CFArray>?
    guard let lib = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY) else { return (nil, nil) }
    defer { dlclose(lib) }
    guard let c = dlsym(lib, "CGSMainConnectionID"), let w = dlsym(lib, "CGSCopySpacesForWindows"),
          let d = dlsym(lib, "CGSCopyManagedDisplaySpaces") else { return (nil, nil) }
    let connection = unsafeBitCast(c, to: Connection.self)()
    let spaces = unsafeBitCast(w, to: Windows.self)(connection, 7, [NSNumber(value: id)] as CFArray)?.takeRetainedValue() as? [UInt64]
    let displays = unsafeBitCast(d, to: Displays.self)(connection)?.takeRetainedValue() as? [[String: Any]]
    let active = displays?.compactMap { ($0["Current Space"] as? [String: Any])?["ManagedSpaceID"] as? UInt64 }
    guard let displays, let active, !active.isEmpty, active.count == displays.count else { return (spaces, nil) }
    return (spaces, active)
}
// D112/D114 retired the standalone pointer sender used by these historical trials.
private func offClickRetired() -> DriverPointerFault {
    DriverPointer.fault("OFFSPACE_CLICK_RETIRED", "The standalone click route was retired.")
}
// Shared by the live text handler and the non-drawing protocol replay.
// The focus gate runs before construction or posting of any keyboard event.
private func offTextRoute(_ row: [String: Any], focused: () -> Bool, post: (String) throws -> Int) throws -> Int {
    guard row["op"] as? String == "text", row["target"] as? String == "plain",
          let text = row["text"] as? String, text.utf16.count <= 80, focused() else {
        throw DriverPointer.fault("FOCUS_OUTSIDE_ROOT", "Refused with zero keys.")
    }
    return try post(text)
}
// Only retry metadata reads. Never repeat an effect or retry past the request deadline.
private func offFocusRead<T>(_ read: () -> T?) -> T? {
    for _ in 0..<2 {
        guard ProcessInfo.processInfo.systemUptime < offDeadline else { return nil }
        if let value = read() { return value }
    }
    return nil
}
private final class OffspaceProbe {
    var app: AXUIElement?, root: AXUIElement?, pid: pid_t = 0, window: UInt32 = 0, birth: UInt64 = 0
    var targets: [String: AXUIElement] = [:]
    var calculatorDisplay: AXUIElement?
    var stopFile: String?
    init(stopFile: String? = nil) { self.stopFile = stopFile }
    func validateRelease() throws {
        guard let root, offBirth(pid) == birth, offWindowID(root) == window else { throw DriverPointer.fault("IDENTITY_CHANGED", "Release identity changed.") }
    }
    var bundle = "org.sleight.bench.rt25-witness"
    var desktopSignature: Data?, desktopFocus: AXUIElement?
    private var desktopArmedAt = 0.0
    func currentDesktop() throws -> (Data, AXUIElement) {
        guard let front = NSWorkspace.shared.frontmostApplication, let menu = NSWorkspace.shared.menuBarOwningApplication,
              let active = offSpaces(window).1, !active.isEmpty,
              let pointer = CGEvent(source: nil)?.location,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            throw DriverPointer.fault("DESKTOP_UNVERIFIED", "Desktop metadata unavailable.")
        }
        let frontApp = AXUIElementCreateApplication(front.processIdentifier)
        guard let (focus, id) = offFocusRead({ () -> (AXUIElement, UInt32)? in
            guard let focus = offElement(offAX(frontApp, "AXFocusedUIElement", timeout: 0.02)),
                  let focusedWindow = offElement(offAX(frontApp, "AXFocusedWindow", timeout: 0.02)) else { return nil }
            AXUIElementSetMessagingTimeout(focusedWindow, 0.02)
            guard let id = offWindowID(focusedWindow) else { return nil }
            return (focus, id)
        }) else {
            throw DriverPointer.fault("DESKTOP_UNVERIFIED", "Front focus metadata unavailable.")
        }
        let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDown, .leftMouseUp,
            .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
        let row: [String: Any] = ["front": front.processIdentifier, "menu": menu.processIdentifier, "frontWindow": id,
            "spaces": active.sorted(), "pointer": [pointer.x, pointer.y], "clipboard": NSPasteboard.general.changeCount,
            "hid": events.map { CGEventSource.counterForEventType(.hidSystemState, eventType: $0) },
            "windows": windows.compactMap { $0[kCGWindowNumber as String] as? UInt32 }]
        return (try JSONSerialization.data(withJSONObject: row, options: .sortedKeys), focus)
    }
    func armDesktop() throws -> [String: Any] {
        desktopArmedAt = ProcessInfo.processInfo.systemUptime
        try validate(); let (signature, focus) = try currentDesktop(); desktopSignature = signature; desktopFocus = focus
        return ["armed": true]
    }
    func nodes(_ root: AXUIElement) -> [AXUIElement] {
        var queue = [root], result = [AXUIElement]()
        while !queue.isEmpty, result.count < 2000 {
            if ProcessInfo.processInfo.systemUptime >= offDeadline { return [] }
            let node = queue.removeFirst(); result.append(node)
            queue += offAX(node, "AXChildren") as? [AXUIElement] ?? []
        }
        return result
    }
    func bind(_ row: [String: Any], fixture: Bool = false) throws -> [String: Any] {
        guard root == nil, let p = row["pid"] as? Int32, p > 0, let w = row["windowNumber"] as? UInt32, w > 0,
              let running = NSRunningApplication(processIdentifier: p), ["org.sleight.bench.rt25-witness", "com.apple.calculator", "com.apple.TextEdit", "com.microsoft.VSCode"].contains(running.bundleIdentifier ?? ""),
              let b = offBirth(p), (fixture || running.bundleIdentifier == "org.sleight.bench.rt25-witness") else { throw DriverPointer.fault("IDENTITY_UNVERIFIED", "Owned witness required.") }
        let application = AXUIElementCreateApplication(p); AXUIElementSetMessagingTimeout(application, 0.2)
        let windows = offAX(application, "AXWindows") as? [AXUIElement] ?? []
        guard let r = windows.first(where: { offWindowID($0) == w }) else { throw DriverPointer.fault("ROOT_UNAVAILABLE", "Bind on the active Space first.") }
        bundle = running.bundleIdentifier!
        app = application; root = r; pid = p; window = w; birth = b
        for node in nodes(r) {
            if let id = offAX(node, "AXIdentifier") as? String, !id.isEmpty { targets[id] = node }
        }
        guard bundle != "org.sleight.bench.rt25-witness" || (targets["plain"] != nil && targets["probe-button"] != nil) else { throw DriverPointer.fault("TARGET_UNAVAILABLE", "Witness controls absent.") }
        return ["retained": true, "windowNumber": w, "pid": p, "birth": b, "targets": targets.keys.sorted()]
    }
    func validate() throws {
        guard let root, offBirth(pid) == birth, offWindowID(root) == window,
              offAX(root, "AXRole") as? String == "AXWindow" else { throw DriverPointer.fault("IDENTITY_CHANGED", "Retained root is dead.") }
    }
    func membership() -> [String: Any] {
        let (spaces, active) = offSpaces(window)
        let windows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]]
        let entry = windows?.first { ($0[kCGWindowNumber as String] as? UInt32) == window }
        let known = spaces?.isEmpty == false && active?.isEmpty == false && entry != nil
        let off = known && !spaces!.contains { active!.contains($0) }
        return ["known": known, "offSpace": off, "spaces": spaces as Any? ?? NSNull(), "activeSpaces": active as Any? ?? NSNull(),
                "onScreen": entry?[kCGWindowIsOnscreen as String] as Any? ?? NSNull(), "layer": entry?[kCGWindowLayer as String] as Any? ?? NSNull()]
    }
    func admit() throws {
        guard ProcessInfo.processInfo.systemUptime < offDeadline else { throw DriverPointer.fault("DEADLINE", "Probe deadline expired.") }
        if let stopFile, FileManager.default.fileExists(atPath: stopFile) { throw DriverPointer.fault("OWNER_STOPPED", "Sitting stopped before the next effect.") }
        try validate()
        let (signature, focus) = try currentDesktop()
        guard let desktopSignature, let desktopFocus, signature == desktopSignature, CFEqual(focus, desktopFocus) else {
            throw DriverPointer.fault("DESKTOP_CHANGED", "Desktop differs before the effect.")
        }
        guard let app, offAX(app, "AXFrontmost") as? Bool == false,
              NSWorkspace.shared.frontmostApplication?.processIdentifier != pid,
              NSWorkspace.shared.menuBarOwningApplication?.processIdentifier != pid,
              NSRunningApplication(processIdentifier: pid)?.isHidden == false,
              offAX(root!, "AXMinimized") as? Bool == false else { throw DriverPointer.fault("TARGET_FRONT_OR_HIDDEN", "Target must remain background and visible.") }
        let m = membership()
        guard m["known"] as? Bool == true, m["offSpace"] as? Bool == true,
              m["onScreen"] as? Bool == false, m["layer"] as? Int == 0 else { throw DriverPointer.fault("MEMBERSHIP_UNKNOWN", "Positive Space membership required.") }
        let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: UInt32.max)!)
        let elapsed = ProcessInfo.processInfo.systemUptime - desktopArmedAt
        guard !IsSecureEventInputEnabled(), idle >= 0.5, deviceIdleSeconds() > max(0.5, elapsed),
              CGEventSource.flagsState(.hidSystemState).isEmpty else { throw DriverPointer.fault("PERSON_ACTIVE", "Person input ends measurement.") }
    }
    func focusedInRoot() -> Bool {
        guard let app, let root, var current = offElement(offAX(app, "AXFocusedUIElement")) else { return false }
        for _ in 0..<64 {
            if CFEqual(current, root) { return true }
            guard let parent = offElement(offAX(current, "AXParent")) else { return false }
            current = parent
        }
        return false
    }
    func cold() throws -> [String: Any] {
        guard let root else { return ["retainedAlive": false, "retained": [], "cold": []] }
        guard offBirth(pid) == birth else { return ["retainedAlive": false, "retained": [], "cold": [], "reason": "PROCESS_IDENTITY_CHANGED"] }
        var role: CFTypeRef?; AXUIElementSetMessagingTimeout(root, 0.2)
        let rootStatus = AXUIElementCopyAttributeValue(root, "AXRole" as CFString, &role)
        if rootStatus == .invalidUIElement { return ["retainedAlive": false, "retained": [], "cold": [], "reason": "INVALID_RETAINED_ROOT"] }
        guard rootStatus == .success, role as? String == "AXWindow", let currentID = offWindowID(root) else {
            return ["retainedAlive": NSNull(), "retained": [], "cold": [], "reason": "RETAINED_READ_UNVERIFIED"]
        }
        guard currentID == window else { return ["retainedAlive": false, "retained": [], "cold": [], "reason": "WINDOW_ID_CHANGED"] }
        // A new application handle on each lookup, without using retained targets.
        var rows = [[String: Any]]()
        for name in ["AXWindows", "AXChildren", "AXFocusedWindow", "AXMainWindow", "AXFocusedUIElement"] {
            let fresh = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(fresh, 0.2)
            let began = ProcessInfo.processInfo.systemUptime, value = offAX(fresh, name)
            var candidates = value as? [AXUIElement] ?? []
            if let element = offElement(value) {
                candidates.append(element)
                if let parent = offElement(offAX(element, "AXWindow")) { candidates.append(parent) }
            }
            rows.append(["attribute": name, "milliseconds": (ProcessInfo.processInfo.systemUptime - began) * 1000,
                         "returned": value != nil, "containsW1": candidates.contains { offWindowID($0) == window }])
        }
        var retained = [[String: Any]]()
        for name in ["AXRole", "AXPosition", "AXSize", "AXChildren"] {
            let began = ProcessInfo.processInfo.systemUptime, value = offAX(root, name)
            retained.append(["attribute": name, "returned": value != nil, "milliseconds": (ProcessInfo.processInfo.systemUptime - began) * 1000])
        }
        return ["cold": rows, "retained": retained, "retainedAlive": offWindowID(root) == window, "membership": membership()]
    }
    func postPlain(_ text: String) throws -> Int {
        guard text.utf16.count <= 80, !text.utf16.contains(where: { $0 < 32 || $0 == 127 }), focusedInRoot(),
              let source = CGEventSource(stateID: .privateState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) else {
            throw DriverPointer.fault("FOCUS_OUTSIDE_ROOT", "Plain text needs focus in the retained root.")
        }
        let units = Array(text.utf16)
        for event in [down, up] { event.flags = []; event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
        try admit(); guard focusedInRoot() else { throw DriverPointer.fault("FOCUS_OUTSIDE_ROOT", "Focus changed before text.") }
        offEffectAttempted = true; down.postToPid(pid)
        // The paired release cannot depend on a still-idle desktop or focus.
        try validateRelease(); up.postToPid(pid)
        return 2
    }
    func field() -> AXUIElement? {
        guard let root else { return nil }
        let fields = nodes(root).filter { ["AXTextArea", "AXTextField"].contains(offAX($0, "AXRole") as? String ?? "") }
        return fields.count == 1 ? fields[0] : nil
    }
    func waitForText(_ field: AXUIElement, expected: String) -> Bool {
        let deadline = min(offDeadline, ProcessInfo.processInfo.systemUptime + 1.5)
        repeat {
            if let value = offAX(field, "AXValue") as? String, Array(value.utf16) == Array(expected.utf16) { return true }
            Thread.sleep(forTimeInterval: 0.02)
        } while ProcessInfo.processInfo.systemUptime < deadline
        return false
    }
    func calculatorValue(_ root: AXUIElement, expected: String) -> Bool {
        func text(_ node: AXUIElement) -> String? {
            let value = offAX(node, "AXValue"); return value as? String ?? (value as? NSNumber)?.stringValue
        }
        func displayDescendant(_ node: AXUIElement) -> Bool {
            var current = node
            for _ in 0..<64 {
                if CFEqual(current, root) { return true }
                if ["AXButton", "AXMenuItem"].contains(offAX(current, "AXRole") as? String ?? "") { return false }
                guard let parent = offElement(offAX(current, "AXParent")) else { return false }; current = parent
            }
            return false
        }
        let deadline = min(offDeadline, ProcessInfo.processInfo.systemUptime + 1.5)
        repeat {
            if let display = calculatorDisplay {
                if displayDescendant(display), text(display) == expected { return true }
            } else {
                let displays = nodes(root).filter { node in
                    ["AXStaticText", "AXTextField", "AXTextArea"].contains(offAX(node, "AXRole") as? String ?? "") &&
                        text(node) == expected && displayDescendant(node)
                }
                if displays.count == 1 { calculatorDisplay = displays[0]; return true }
            }
            Thread.sleep(forTimeInterval: 0.02)
        } while ProcessInfo.processInfo.systemUptime < deadline
        return false
    }
    func appTrial(_ row: [String: Any]) throws -> [String: Any] {
        if row["route"] as? String == "R3" { throw offClickRetired() }
        try admit()
        guard let root, let route = row["route"] as? String, ["R1", "R2"].contains(route),
              let token = row["text"] as? String, token.utf16.count <= 80 else { throw DriverPointer.fault("INVALID_PARAMS", "Fixture route required.") }
        var effects = 0
        if bundle == "com.apple.calculator" {
            calculatorDisplay = nil
            // Use AXPress for the full calculation or just the R2 Clear control.
            let aliases = [["Clear", "All Clear", "AC", "C"], ["1"], ["7"], ["Multiply", "multiply", "×"], ["2"], ["3"], ["Equals", "equals", "="]]
            for names in (route == "R2" ? Array(aliases.prefix(1)) : aliases) {
                try admit()
                let candidates = nodes(root).filter { node in
                    offAX(node, "AXRole") as? String == "AXButton" &&
                        ["AXTitle", "AXDescription", "AXValue"].contains { key in names.contains(offAX(node, key) as? String ?? "") }
                }
                guard candidates.count == 1 else { throw DriverPointer.fault("TARGET_UNAVAILABLE", "Calculator control is ambiguous.") }
                guard offAction(candidates[0], "AXPress" as CFString) == .success else { throw DriverPointer.fault("AX_FAILED", "Calculator press failed.") }
                effects += 1
                if names == aliases[0], !calculatorValue(root, expected: "0") {
                    return ["skipped": true, "reason": "Fresh zero readback after Clear unavailable", "effects": effects]
                }
            }
            if route == "R2" { for character in "17*23=" { effects += try postPlain(String(character)) } }
            return ["exact": calculatorValue(root, expected: "391"), "effects": effects, "membership": membership()]
        }
        guard ["com.apple.TextEdit", "com.microsoft.VSCode"].contains(bundle), let field = field() else {
            return ["skipped": true, "reason": "Unique fixture text area unavailable"]
        }
        let before = offAX(field, "AXValue") as? String
        guard let before, before.isEmpty || before.hasPrefix("GCS3B-M5-") else {
            throw DriverPointer.fault("FIXTURE_CONTENT_CHANGED", "Only the owned empty fixture may be edited.")
        }
        if route == "R1" {
            guard offSet(field, "AXValue" as CFString, token as CFString) == .success else {
                return ["skipped": true, "reason": "Fixture does not advertise AXValue write"]
            }; effects = 1
        } else { effects += try postPlain(token) }
        return ["exact": waitForText(field, expected: route == "R1" ? token : before + token), "effects": effects, "membership": membership()]
    }
    func capture() async throws -> [String: Any] {
        guard CGPreflightScreenCaptureAccess() else { throw DriverPointer.fault("OFFSPACE_SCREEN_RECORDING_REQUIRED", "Screen Recording access is missing for the offspace helper.") }
        try validate()
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let target = content.windows.first(where: { $0.windowID == window && $0.owningApplication?.processID == pid }) else {
            throw DriverPointer.fault("CAPTURE_UNAVAILABLE", "Retained witness window absent.")
        }
        let filter = SCContentFilter(desktopIndependentWindow: target)
        let config = SCStreamConfiguration(); config.width = Int(target.frame.width * 2); config.height = Int(target.frame.height * 2)
        config.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else {
            throw DriverPointer.fault("CAPTURE_UNAVAILABLE", "PNG destination unavailable.")
        }
        CGImageDestinationAddImage(destination, image, nil); guard CGImageDestinationFinalize(destination) else {
            throw DriverPointer.fault("CAPTURE_UNAVAILABLE", "PNG encoding failed.")
        }
        let request = VNRecognizeTextRequest(); request.recognitionLevel = .accurate
        try VNImageRequestHandler(cgImage: image).perform([request])
        let counters = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
            .filter { $0.hasPrefix("W1 clicks:") }
        return ["png": (data as Data).base64EncodedString(), "sha256": SHA256.hash(data: data as Data).map { String(format: "%02x", $0) }.joined(),
                "paintedCounterText": counters, "windowNumber": window, "timestamp": ProcessInfo.processInfo.systemUptime]
    }
    func receive(_ row: [String: Any]) throws -> [String: Any] {
        guard let op = row["op"] as? String else { throw DriverPointer.fault("INVALID_PARAMS", "Operation required.") }
        if op == "bind" { return try bind(row) }
        if op == "arm-desktop" { return try armDesktop() }
        if op == "app-trial" { return try appTrial(row) }
        if op == "cold" { return try cold() }
        if op == "membership" { try validate(); return membership() }
        if op == "hover" { throw DriverPointer.fault("OFFSPACE_HOVER_RETIRED", "The standalone hover route was retired.") }
        if op == "click" { throw offClickRetired() }
        try admit()
        targets.removeAll()
        for node in nodes(root!) {
            if let id = offAX(node, "AXIdentifier") as? String { targets[id] = node }
        }
        guard let id = row["target"] as? String, let target = targets[id] else { throw DriverPointer.fault("TARGET_UNAVAILABLE", "Use a phase-1 retained control.") }
        var effects = 0
        if op == "press" {
            AXUIElementSetMessagingTimeout(target, 2.5)
            guard offAction(target, "AXPress" as CFString) == .success else { throw DriverPointer.fault("AX_FAILED", "AXPress failed.") }; effects = 1
        } else if op == "value" || op == "selected-text" {
            guard id == "plain", let text = row["text"] as? String, text.utf16.count <= 80 else { throw DriverPointer.fault("INVALID_PARAMS", "Plain witness text required.") }
            let key = op == "value" ? "AXValue" : "AXSelectedText"
            guard offSet(target, key as CFString, text as CFString) == .success else { throw DriverPointer.fault("AX_FAILED", "AX write failed.") }; effects = 1
        } else if op == "text" {
            effects = try offTextRoute(row, focused: focusedInRoot, post: postPlain)
        } else { throw DriverPointer.fault("ROUTE_REFUSED", "Only the GCS2 bench routes are admitted.") }
        return ["effects": effects, "membership": membership(), "freshValue": offAX(target, "AXValue") as? String as Any? ?? NSNull()]
    }
}
// Read mappings only for the new, identity-checked benchmark instance.
private func offFrameworkPaths(_ pid: pid_t) -> [String] {
    var address: UInt64 = 0, paths = Set<String>()
    let deadline = ProcessInfo.processInfo.systemUptime + 0.5
    for _ in 0..<8192 {
        if ProcessInfo.processInfo.systemUptime >= deadline { return [] }
        var info = proc_regionwithpathinfo()
        let size = Int32(MemoryLayout<proc_regionwithpathinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDREGIONPATHINFO, address, &info, size) == size else { break }
        let path = withUnsafePointer(to: &info.prp_vip.vip_path) {
            $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXPATHLEN)) { String(cString: $0) }
        }
        if path.contains("/Electron Framework.framework/") { paths.insert(URL(fileURLWithPath: path).resolvingSymlinksInPath().path) }
        let start = info.prp_prinfo.pri_address, length = info.prp_prinfo.pri_size
        guard length > 0, start <= UInt64.max - length, start + length > address else { break }
        address = start + length
    }
    return paths.sorted()
}
private final class OffspaceFixtures {
    var apps: [String: NSRunningApplication] = [:]
    var roots: [String: OffspaceProbe] = [:]
    var births: [String: UInt64] = [:]
    var collected: Bool?
    let bank: URL
    init(bank: URL) { self.bank = bank }
    func launch(_ name: String) async throws -> [String: Any] {
        guard !FileManager.default.fileExists(atPath: bank.appendingPathComponent("stop").path) else { throw DriverPointer.fault("OWNER_STOPPED", "Fixture launch stopped.") }
        let bundles = ["Calculator": "com.apple.calculator", "TextEdit": "com.apple.TextEdit", "benchmark-vscode": "com.microsoft.VSCode"]
        guard let bundle = bundles[name], apps[name] == nil else { throw DriverPointer.fault("FIXTURE_REFUSED", "Fixed fixture name required.") }
        let preexisting = Set(NSRunningApplication.runningApplications(withBundleIdentifier: bundle).map { $0.processIdentifier })
        if name != "benchmark-vscode", !preexisting.isEmpty {
            return ["skipped": true, "reason": "App already running; owner's process untouched"]
        }
        let appURL: URL
        if name == "benchmark-vscode" {
            appURL = bank.appendingPathComponent("Visual Studio Code.app")
            guard FileManager.default.fileExists(atPath: appURL.path), appURL.resolvingSymlinksInPath().path == appURL.path else {
                return ["skipped": true, "reason": "Benchmark VS Code copy absent"]
            }
        } else {
            guard let installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { return ["skipped": true, "reason": "Allowlist app absent"] }
            appURL = installed
        }
        let config = NSWorkspace.OpenConfiguration(); config.activates = false; config.createsNewApplicationInstance = true
        let document = bank.appendingPathComponent(name + ".txt")
        if name != "Calculator" { try Data().write(to: document, options: .withoutOverwriting) }
        if name == "benchmark-vscode" {
            config.arguments = ["--user-data-dir=" + bank.appendingPathComponent("vscode-profile").path,
                                "--extensions-dir=" + bank.appendingPathComponent("vscode-extensions").path,
                                "--disable-extensions", "--skip-welcome", "--skip-release-notes", "--new-window", document.path]
        }
        let app: NSRunningApplication = try await withCheckedThrowingContinuation { continuation in
            let completion: @Sendable (NSRunningApplication?, Error?) -> Void = { app, error in
                if let app { continuation.resume(returning: app) }
                else { continuation.resume(throwing: error ?? DriverPointer.fault("FIXTURE_LAUNCH_FAILED", "Launch failed.")) }
            }
            if name == "TextEdit" { NSWorkspace.shared.open([document], withApplicationAt: appURL, configuration: config, completionHandler: completion) }
            else { NSWorkspace.shared.openApplication(at: appURL, configuration: config, completionHandler: completion) }
        }
        guard app.bundleIdentifier == bundle, !preexisting.contains(app.processIdentifier),
              app.bundleURL?.resolvingSymlinksInPath().path == appURL.resolvingSymlinksInPath().path else {
            throw DriverPointer.fault("IDENTITY_CHANGED", "Fixture launch did not return the requested new application copy.")
        }
        apps[name] = app; births[name] = offBirth(app.processIdentifier)
        let deadline = ProcessInfo.processInfo.systemUptime + 20
        while ProcessInfo.processInfo.systemUptime < deadline {
            let ax = AXUIElementCreateApplication(app.processIdentifier); AXUIElementSetMessagingTimeout(ax, 0.2)
            let windows = offAX(ax, "AXWindows") as? [AXUIElement] ?? []
            if windows.count == 1, let id = offWindowID(windows[0]) {
                var result: [String: Any] = ["pid": app.processIdentifier, "windowNumber": id, "birth": offBirth(app.processIdentifier) as Any? ?? NSNull(), "bundle": bundle]
                if name == "benchmark-vscode" {
                    let paths = offFrameworkPaths(app.processIdentifier)
                    let prefix = appURL.resolvingSymlinksInPath().path + "/Contents/Frameworks/"
                    result["frameworkPaths"] = paths
                    result["frameworkVerified"] = !paths.isEmpty && paths.allSatisfy { $0.hasPrefix(prefix) }
                }
                return result
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        return ["skipped": true, "reason": "Fixture window unavailable"]
    }
    func codeProcesses() -> [pid_t]? {
        guard apps["benchmark-vscode"] != nil else { return [] }
        let expected = bank.appendingPathComponent("Visual Studio Code.app").path + "/"
        let count = proc_listallpids(nil, 0)
        guard count > 0 else { return nil }
        var pids = [pid_t](repeating: 0, count: Int(count) + 256)
        let capacity = pids.count * MemoryLayout<pid_t>.size
        let read = pids.withUnsafeMutableBytes { proc_listallpids($0.baseAddress, Int32(capacity)) }
        guard read > 0, Int(read) < pids.count else { return nil }
        return pids.prefix(Int(read)).filter { pid in
            var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
            let length = path.withUnsafeMutableBytes { proc_pidpath(pid, $0.baseAddress, UInt32($0.count)) }
            return length > 0 && String(cString: path).hasPrefix(expected)
        }
    }
    func close() async -> Bool {
        if let collected { return collected }
        var clean = true
        for (name, app) in apps {
            if app.isTerminated { continue }
            guard offBirth(app.processIdentifier) == births[name], let bound = roots[name],
                  let windows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]] else { clean = false; continue }
            let ownWindows = windows.filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == app.processIdentifier && ($0[kCGWindowLayer as String] as? Int) == 0 }
            guard ownWindows.count == 1, ownWindows[0][kCGWindowNumber as String] as? UInt32 == bound.window else { clean = false; continue }
            app.terminate()
            var discarded = false
            let deadline = ProcessInfo.processInfo.systemUptime + 8
            while !app.isTerminated, ProcessInfo.processInfo.systemUptime < deadline {
                if !discarded, let bound = roots[name], let root = bound.root, offBirth(app.processIdentifier) == bound.birth {
                    // This instance and its one document were created in our private bank.
                    // Only its retained document's own discard sheet may be answered.
                    let buttons = bound.nodes(root).filter { node in
                        offAX(node, "AXRole") as? String == "AXButton" && offAX(node, "AXTitle") as? String == "Don't Save"
                    }
                    if buttons.count == 1 { discarded = true; _ = offAction(buttons[0], "AXPress" as CFString) }
                }
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
            // No force quit or activation on cleanup.
            if !app.isTerminated { clean = false }
        }
        let deadline = ProcessInfo.processInfo.systemUptime + 8
        while let running = codeProcesses(), !running.isEmpty, ProcessInfo.processInfo.systemUptime < deadline {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        if codeProcesses()?.isEmpty != true { clean = false }
        collected = clean; return clean
    }
}
@main struct OffspaceMain {
    static func main() async {
        if CommandLine.arguments.dropFirst() == ["--replay-focus"] {
            while let line = readLine() {
                guard line.utf8.count < 4096, let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                      row["op"] as? String == "focus-read", let available = row["available"] as? [Bool],
                      (1...3).contains(available.count) else { exit(65) }
                offDeadline = row["expired"] as? Bool == true ? 0 : ProcessInfo.processInfo.systemUptime + 1
                var reads = 0
                let focus = offFocusRead { () -> Bool? in
                    let value = reads < available.count && available[reads]; reads += 1
                    if row["expireAfterRead"] as? Bool == true { offDeadline = 0 }
                    return value ? true : nil
                }
                offEmit(["reply": "focus-read", "available": focus == true, "reads": reads, "posts": 0, "drawing": false])
            }
            return
        }
        if CommandLine.arguments.dropFirst() == ["--replay-text"] {
            while let line = readLine() {
                guard line.utf8.count < 4096, let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                      let focus = row["focusInRoot"] as? Bool else { exit(65) }
                var posts = 0
                do {
                    let effects = try offTextRoute(row, focused: { focus }, post: { _ in posts += 2; return 2 })
                    offEmit(["reply": "text", "effects": effects, "posts": posts, "drawing": false])
                } catch let error as DriverPointerFault {
                    offEmit(["reply": "text", "error": error.code, "delivery": posts == 0 ? "not-sent" : "sent-unverified", "posts": posts])
                } catch { exit(70) }
            }
            return
        }
        if CommandLine.arguments.dropFirst() == ["--selftest"] {
            offEmit(["drawing": false, "binding": "retained-root", "productGatesChanged": false]); return
        }
        let args = Array(CommandLine.arguments.dropFirst())
        guard args == ["--serve"] || (args.count == 3 && args[0] == "--serve" && args[1] == "--bank") else { exit(64) }
        if args.count == 3 {
            var info = stat()
            var failure: String?
            if !args[2].hasPrefix("/") { failure = "BANK_ABSOLUTE_PATH_REQUIRED" }
            else if lstat(args[2], &info) != 0 { failure = "BANK_STAT_FAILED errno=\(errno)" }
            else if (info.st_mode & S_IFMT) != S_IFDIR { failure = "BANK_DIRECTORY_REQUIRED" }
            else if (info.st_mode & 0o077) != 0 { failure = "BANK_PRIVATE_MODE_REQUIRED" }
            else if info.st_uid != getuid() { failure = "BANK_OWNER_REQUIRED" }
            else if offCanonicalPath(args[2]) != args[2] { failure = "BANK_CANONICAL_PATH_REQUIRED" }
            if let failure { FileHandle.standardError.write(Data((failure + "\n").utf8)); exit(64) }
        }
        let fixtures = args.count == 3 ? OffspaceFixtures(bank: URL(fileURLWithPath: args[2])) : nil
        let stopFile = args.count == 3 ? URL(fileURLWithPath: args[2]).appendingPathComponent("stop").path : nil
        var probes: [String: OffspaceProbe] = ["witness": OffspaceProbe(stopFile: stopFile)]
        while let line = readLine() {
            guard line.utf8.count < 4096, let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { exit(65) }
            do {
                offEffectAttempted = false
                offDeadline = ProcessInfo.processInfo.systemUptime + (["fixture-launch", "fixture-close"].contains(row["op"] as? String ?? "") ? 40 : 8)
                var reply: [String: Any]
                let key = row["fixture"] as? String ?? "witness"
                if row["op"] as? String == "preflight" { reply = offReadiness() }
                else if row["op"] as? String == "fixture-launch", let fixtures, let name = row["name"] as? String {
                    reply = try await fixtures.launch(name)
                    if reply["skipped"] as? Bool != true {
                        let probe = OffspaceProbe(stopFile: stopFile); _ = try probe.bind(reply, fixture: true); probes[name] = probe; fixtures.roots[name] = probe
                    }
                } else if row["op"] as? String == "fixture-close", let fixtures { reply = ["clean": await fixtures.close()] }
                else if let probe = probes[key], row["op"] as? String == "capture" { reply = try await probe.capture() }
                else if let probe = probes[key] { reply = try probe.receive(row) }
                else { reply = ["skipped": true, "reason": "Fixture not bound"] }
                reply["reply"] = row["op"]; offEmit(reply)
            } catch let error as DriverPointerFault { offEmit(["reply": row["op"] ?? "", "error": error.code, "delivery": offEffectAttempted ? "sent-unverified" : "not-sent"]) }
            catch { offEmit(["reply": row["op"] ?? "", "error": "PROBE_FAILED"]) }
        }
        offDeadline = ProcessInfo.processInfo.systemUptime + 40
        if let fixtures, !(await fixtures.close()) { exit(70) }
    }
}
