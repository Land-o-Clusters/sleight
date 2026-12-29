import Foundation
import CoreFoundation

typealias DriverObject = [String: Any]

// Internal control flow. A yielded action returns an ordinary observation,
// rather than adding a fault to the public helper error table.
struct DriverPersonPause: Error {
    let message: String
    var menuCleanupFailed = false
    var disposition: DriverObject = [:]
    init(_ message: String) { self.message = message }
}

struct DriverFault: Error {
    let code: String
    let message: String
    private(set) var unhealthy: Bool
    // Provider status is internal retry evidence, never part of the wire fault.
    var axError: Int32?
    var menuCleanupFailed = false
    var axAttribute = 0
    private(set) var diagnosticSite = 0
    // The keyboard wrapper replaces disposition. Carry only the numeric source line to the open probe.
    private(set) var inheritedGateLine: Int?
    var disposition: DriverObject = [:]
    private var inheritedWindowBinding: DriverObject?
    init(_ code: String, _ message: String? = nil, unhealthy: Bool = false, site: DriverSite = .unregistered) {
        self.code = driverErrorCodes[code] == nil ? "DRIVER_PROTOCOL" : code
        self.message = message ?? self.code
        self.unhealthy = unhealthy || driverErrorCodes[self.code]!.unhealthy
        diagnosticSite = site.rawValue
    }
    mutating func inheritRefusal(from origin: DriverFault?) {
        guard let origin = origin else { return }
        diagnosticSite = origin.diagnosticSite; axError = origin.axError; axAttribute = origin.axAttribute
        inheritedGateLine = driverInteger(origin.disposition["gateLine"]) ?? origin.inheritedGateLine
        if code == "DRIVER_INTERNAL", origin.code == code, disposition["step"] == nil {
            disposition["step"] = origin.disposition["step"]
        }
        if code == "IDENTITY_UNVERIFIED", origin.code == code {
            inheritedWindowBinding = origin.disposition["windowBinding"] as? DriverObject ?? origin.inheritedWindowBinding
        }
    }
    func requiringRestart() -> DriverFault {
        var failure = self
        failure.unhealthy = true
        return failure
    }
    func recordRefusal() {
        DriverRefusalDiagnostics.record(code: code, site: diagnosticSite, raw: axError, attribute: axAttribute)
    }
    var json: DriverObject {
        var value: DriverObject = ["code": code, "message": message, "next": driverErrorCodes[code]!.next, "unhealthy": unhealthy]
        value.merge(disposition) { _, new in new }
        if value["windowBinding"] == nil { value["windowBinding"] = inheritedWindowBinding }
        return value
    }
}
// Only an opted-in description slot with a role returned in the same batch
// may treat this provider failure as absence. Retained roles never qualify.
func driverOptionalDescriptionError(_ name: String, role: Any?, code: Int32) -> Bool {
    name == "AXDescription" && role as? String == "AXTextArea" && code == -25200
}

func driverInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue,
          abs(number.doubleValue) <= 9_007_199_254_740_991 else { return nil }
    return number.intValue
}

func driverBoolean(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}

let driverSemanticTextLimit = 1_048_576

func driverWithinSemanticTextLimit(_ value: String) -> Bool {
    value.utf8.prefix(driverSemanticTextLimit + 1).count <= driverSemanticTextLimit
}

// Match the requested UTF-16 text and its adjacent context, including
// overlapping occurrences. The semantic route and the gate use the same
// range derivation, each against its own sample.
func driverSelectionMatch(_ value: String, needle: String, options: DriverObject,
                          check: () throws -> Void) rethrows -> (range: NSRange?, count: Int) {
    let haystack = value as NSString, units = Array(value.utf16)
    let prefix = (options["prefix"] as? String).map { Array($0.utf16) }
    let suffix = (options["suffix"] as? String).map { Array($0.utf16) }
    var first: NSRange?, count = 0, start = 0
    while start <= haystack.length {
        try check()
        let found = haystack.range(of: needle, options: .literal, range: NSRange(location: start, length: haystack.length - start))
        if found.location == NSNotFound { break }
        let end = found.location + found.length
        let before = prefix.map { found.location >= $0.count && units[(found.location - $0.count)..<found.location].elementsEqual($0) } ?? true
        let after = suffix.map { haystack.length - end >= $0.count && units[end..<(end + $0.count)].elementsEqual($0) } ?? true
        if before && after {
            count += 1
            if first == nil { first = found }
        }
        start = found.location + 1
    }
    if let match = first {
        switch options["selectionType"] as? String {
        case "cursor_before": first = NSRange(location: match.location, length: 0)
        case "cursor_after": first = NSRange(location: match.location + match.length, length: 0)
        default: break
        }
    }
    return (first, count)
}

// Private stderr records carry only closed numeric fields. Stable site IDs
// identify the throwing check without changing any refusal or retry decision.
// Empty file slots keep the file indexes of later files.
final class DriverRefusalContext {
    let call: Int, operation: Int
    var count = 0
    init(_ call: Int, _ operation: Int) { self.call = call; self.operation = operation }
}
enum DriverRefusalDiagnostics {
    static let files: [String] = ["DriverActionEvents.swift", "DriverAppLaunch.swift", "DriverBinding.swift", "DriverCapture.swift", "DriverClipboardWatch.swift", "DriverCompound.swift", "DriverCompoundBackground.swift", "", "DriverCompoundMenuInspection.swift", "DriverCore.swift", "DriverDocument.swift", "DriverFocusBelief.swift", "DriverGeometry.swift", "", "DriverInputRegistrar.swift", "DriverInputWitness.swift", "DriverInventory.swift", "DriverKeyboard.swift", "DriverKeyboardClick.swift", "DriverLegacyClipboardInventory.swift", "DriverMain.swift", "DriverMenuCache.swift", "DriverOwnPosts.swift", "DriverPauseFacts.swift", "DriverPerson.swift", "DriverPointer.swift", "DriverPopup.swift", "DriverProcessFacts.swift", "DriverProtocol.swift", "DriverRelease.swift", "DriverRenderer.swift", "DriverSemantic.swift", "DriverSession.swift", "DriverSettle.swift", "DriverSheet.swift", "DriverStop.swift", "DriverStrictText.swift", "DriverTools.swift", "DriverTree.swift", "DriverValues.swift", "", "DriverBrowserKeys.swift", "DriverBrowserPixels.swift", "", "DriverInputTicket.swift", "DriverRowEditor.swift", "DriverTextRecovery.swift", "DriverClosedSelectKeys.swift", "DriverFieldReceiver.swift"]
    static let attributes: [String] = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXIdentifier", "AXHelp", "AXPlaceholderValue", "AXParent", "AXEnabled", "AXValue", "AXSelectedTextRange", "AXSelectedText", "AXNumberOfCharacters", "AXWindows", "AXWindowNumber", "AXFocusedUIElement", "AXFocusedWindow", "AXFocused", "AXChildren", "AXSheets", "AXPosition", "AXSize", "AXFrontmost", "AXMain", "AXManualAccessibility", "AXEnhancedUserInterface", "AXEditable", "AXMinimized", "AXFullScreen", "AXSelected", "AXMenuBar", "AXDocument", "AXURL"]
    static let rawErrors: Set<Int32> = [0, -25200, -25201, -25202, -25203, -25204, -25205, -25206,
        -25207, -25208, -25209, -25210, -25211, -25212, -25213, -25214, -25220, -25221]
    private static let lock = NSLock()
    private static var count = 0
    static func boundWindowTimingSite(_ file: String, _ line: Int) -> Int {
        guard let index = files.firstIndex(of: URL(fileURLWithPath: file).lastPathComponent),
              line > 0, line < 10000 else { return 0 }
        return (index + 1) * 10000 + line
    }
    static func attribute(_ name: String) -> Int { attributes.firstIndex(of: name).map { $0 + 1 } ?? 0 }
    static func begin(_ call: Int, _ method: String) {
        let methods = ["selectText", "setValue", "pressKey", "typeText", "modifiers", "paste", "click", "doubleClick", "rightClick"]
        Thread.current.threadDictionary["sleight.refusal"] = DriverRefusalContext(call, methods.firstIndex(of: method).map { $0 + 1 } ?? 0)
    }
    static func end() { Thread.current.threadDictionary.removeObject(forKey: "sleight.refusal") }
    static var call: Int? { (Thread.current.threadDictionary["sleight.refusal"] as? DriverRefusalContext)?.call }
    static var operation: Int? { (Thread.current.threadDictionary["sleight.refusal"] as? DriverRefusalContext)?.operation }
    static func comparison(site: Int, compare: Int, mismatch: Int = 0, index: Int = 0, fields: [Int],
                           detail: DriverObject = [:]) {
        guard site > 0, fields.count == 5,
              let context = Thread.current.threadDictionary["sleight.refusal"] as? DriverRefusalContext else { return }
        var record: DriverObject = ["event": "ax-compare", "version": 1, "call": context.call,
            "operation": context.operation, "site": site, "compare": compare, "mismatch": mismatch, "index": index,
            "relation": fields[0], "expectedRole": fields[1], "sampledRole": fields[2],
            "expectedSubrole": fields[3], "sampledSubrole": fields[4]]
        for key in ["censusNodes", "censusMs", "walkStage", "walkFailure", "walkLink",
                    "focusFailure", "focusSource", "focusAttribute", "focusAX", "focusAppState", "focusWindowState",
                    "focusWebState", "focusAppRole", "focusWindowRole", "focusWebRole", "focusActive", "focusMs", "focusClaim", "focusClaimFlag"] {
            if let value = detail[key] as? NSNumber { record[key] = value }
        }
        // Share GAI3's asynchronous 64-record native session allowance.
        driverInputDiagnostic(record)
    }
    static func recordClickFailure(primary: Int?, cleanup: Int?, elapsedMs: Double) {
        let primary = primary ?? 0, cleanup = cleanup ?? 0
        guard primary > 0 || cleanup > 0,
              let context = Thread.current.threadDictionary["sleight.refusal"] as? DriverRefusalContext else { return }
        write(["event": "click-focus-fault", "version": 1, "call": context.call, "failureSite": primary,
            "cleanupSite": cleanup, "elapsedMs": elapsedMs], context: context)
    }
    static func rendererCleanup(_ name: String, stage: Int, failure: Error?, cleanup: Error, web: Bool) {
        guard let context = Thread.current.threadDictionary["sleight.refusal"] as? DriverRefusalContext else { return }
        func site(_ error: Error?) -> [Int] {
            guard let fault = error as? DriverFault else { return [0, 0, 1, 0] }
            let ax = fault.axError.flatMap { rawErrors.contains($0) ? Int($0) : nil } ?? 1
            let sent = fault.disposition["delivery"] as? String
            return [fault.diagnosticSite, driverInteger(fault.disposition["gateLine"]) ?? 0, ax,
                    sent == "not-sent" ? 1 : sent == "sent-unverified" ? 2 : 0]
        }
        write(["event": "renderer-cleanup", "version": 1, "call": context.call, "attribute": attribute(name),
               "web": web, "stage": stage, "failure": site(failure), "cleanup": site(cleanup)], context: context)
    }
    static func record(code: String, site: Int, raw: Int32?, attribute: Int) {
        guard site > 0, let context = Thread.current.threadDictionary["sleight.refusal"] as? DriverRefusalContext else { return }
        // The server can _exit(70) immediately after sending this fault. Use the
        // synchronous private channel before stdout, never the asynchronous input log.
        if code == "DRIVER_INTERNAL" {
            write(["event": "driver-internal", "version": 1, "call": context.call, "site": site], context: context)
            return
        }
        guard let kind = ["AX_UNAVAILABLE": 1, "KEY_FOCUS_UNAVAILABLE": 2][code] else { return }
        let record: DriverObject = ["event": "ax-refusal", "version": 1, "call": context.call,
            "operation": context.operation, "kind": kind, "site": site,
            "ax": raw.flatMap { rawErrors.contains($0) ? Int($0) : nil } ?? 1,
            "attribute": (0...attributes.count).contains(attribute) ? attribute : 0]
        write(record, context: context)
    }
    private static func write(_ record: DriverObject, context: DriverRefusalContext) {
        lock.lock(); defer { lock.unlock() }
        guard count < 4096, context.count < 32 else { return }
        count += 1; context.count += 1
        if var bytes = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]) {
            bytes.append(10); FileHandle.standardError.write(bytes)
        }
    }
}

// Synchronous, thread-local accounting for the existing guard. Nested phases
// use exclusive wall time and AX copy counts. This never issues an AX call.
final class DriverGuardPhases {
    static let key = "sleight.guard-phases"
    static var current: DriverGuardPhases? { Thread.current.threadDictionary[key] as? DriverGuardPhases }
    static let names = ["person", "boundWindow", "securePreflight", "responder"]
    static let clickNames = ["session", "boundWindow", "person", "securePreflight", "identity", "plan", "h1", "f1", "scale"]
    var active = false
    var isClickWitness = false
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    private var phase: String?
    private var boundWindowSite = 0
    private var activeWindowCalls = [Int: Int]()
    private var totals = [String: Double](), calls = [String: Int]()
    private var children = 0.0
    func measure<T>(_ name: String, site: Int = 0, _ body: () throws -> T) rethrows -> T {
        let previous = phase, previousChildren = children, previousSite = boundWindowSite
        let began = now(), wasActive = active
        phase = name; children = 0; boundWindowSite = site
        defer {
            let elapsed = max(0, (now() - began) * 1000)
            let own = max(0, elapsed - children)
            totals[name + "Ms", default: 0] += own
            if wasActive { totals[name + "ActiveMs", default: 0] += own }
            phase = previous; children = previousChildren + elapsed; boundWindowSite = previousSite
        }
        return try body()
    }
    static func measure<T>(_ name: String, site: Int = 0, _ body: () throws -> T) rethrows -> T {
        guard let current = current else { return try body() }
        return try current.measure(name, site: site, body)
    }
    static func axCopy() {
        guard let current = current, let phase = current.phase else { return }
        current.calls[phase + "AXCalls", default: 0] += 1
        if current.active { current.calls[phase + "ActiveAXCalls", default: 0] += 1 }
        let site = current.boundWindowSite
        if current.active, site > 0, current.activeWindowCalls[site] != nil || current.activeWindowCalls.count < 16 {
            current.activeWindowCalls[site, default: 0] += 1
        }
    }
    static func measureBoundWindow<T>(_ file: String, _ line: Int, _ body: () throws -> T) rethrows -> T {
        guard let current = current else { return try body() }
        let site = current.active ? DriverRefusalDiagnostics.boundWindowTimingSite(file, line) : 0
        return try current.measure("boundWindow", site: site, body)
    }
    var record: DriverObject {
        var result = DriverObject()
        for name in Self.names {
            for suffix in ["Ms", "ActiveMs"] { result[name + suffix] = totals[name + suffix] ?? 0 }
            for suffix in ["AXCalls", "ActiveAXCalls"] { result[name + suffix] = calls[name + suffix] ?? 0 }
        }
        result["boundWindowActiveSites"] = activeWindowCalls.keys.sorted().map { [$0, activeWindowCalls[$0]!] }
        return result
    }
    var clickRecord: DriverObject {
        var result = DriverObject()
        for name in Self.clickNames {
            result[name + "Ms"] = totals[name + "Ms"] ?? 0
            result[name + "AXCalls"] = calls[name + "AXCalls"] ?? 0
        }
        return result
    }
}
