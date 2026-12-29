import Foundation
import ApplicationServices

// Fixed window stage for the caller and a more specific step for the parent.
func driverKeyboardWindowFault(_ step: String, site: DriverSite = .unregistered) -> DriverFault {
    var fault = DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=target-window", site: site)
    fault.disposition["step"] = step
    return fault
}
// Fixed stages travel separately from model-facing error text.
func driverKeyboardResponderFault(_ code: String, _ step: String, _ legacy: String = "target-responder", site: DriverSite = .unregistered) -> DriverFault {
    var fault = DriverFault(code, code + " step=" + legacy, site: site)
    fault.disposition["step"] = "responder-" + step
    return fault
}

struct DriverKeyboardWindowSelection {
    let previous: CFTypeRef?
    func same(_ other: DriverKeyboardWindowSelection) -> Bool {
        if let previous = previous, let next = other.previous { return CFEqual(previous, next) }
        return previous == nil && other.previous == nil
    }
}

// The gate's own failure of an attempted OS write (an AX setter or action that
// returned a definite error), as distinct from a refused proof, a failed proof
// read, a timeout or unhealthy cleanup (review 5, Astra 11).
func driverGateOSWriteFailed(_ fault: DriverFault) -> Bool {
    guard fault.code == "ACTION_UNCONFIRMED", !fault.unhealthy,
          DriverSite(rawValue: fault.diagnosticSite) == .gateAXUnconfirmed, let status = fault.axError else { return false }
    let definite: [AXError] = [.failure, .illegalArgument, .attributeUnsupported, .actionUnsupported, .notImplemented]
    return definite.contains { Int($0.rawValue) == Int(status) }
}

// A unit owns the structural discovery only. Focus relations, roles, pids and
// ancestry are read again before every post. Never share this across units.
final class DriverKeyboardResponderCache {
    var pid: Int32?
    var root: CFTypeRef?
    var webAreas: [CFTypeRef]?
    var typed = false
    var maskResponder: CFTypeRef?
    var maskWindow: CFTypeRef?
    var plainMasks = [CFTypeRef]()
    func reset() { pid = nil; root = nil; webAreas = nil }
    func resetCall() { reset(); typed = false; maskResponder = nil; maskWindow = nil; plainMasks = [] }
    func maskTarget(_ responder: CFTypeRef, _ window: CFTypeRef) {
        if maskResponder.map({ CFEqual($0, responder) }) != true || maskWindow.map({ CFEqual($0, window) }) != true {
            plainMasks = []; maskResponder = responder; maskWindow = window
        }
    }
}

// Identity-only keyboard context. Values and selected text are never sampled.
// The same reader is used at admission and before every pid post.
struct DriverKeyboardResponder {
    let element: CFTypeRef
    let role: String
    let subrole: String
    let identifier: String?
    let frame: CGRect?
    var textInput = false
    var textRole: Bool { ["AXTextField", "AXTextArea", "AXWebArea", "AXComboBox", "AXSearchField"].contains(role) }
    func same(_ other: DriverKeyboardResponder) -> Bool {
        if CFEqual(element, other.element) { return true }
        // A rebuilt AX object needs a stable ID and the same geometry and
        // ancestor chain. Role or geometry alone cannot identify a field.
        return role == other.role && subrole == other.subrole &&
            identifier?.isEmpty == false && identifier == other.identifier && frame == other.frame
    }
}
// Observation of existing copies only. No diagnostic read can grant a key.
private final class DriverKeyboardFocusTrace {
    let app: CFTypeRef, root: CFTypeRef
    var sources = [Int: CFTypeRef](), states = [Int: Int](), roles = [(CFTypeRef, Int)]()
    var source = 0, attribute = 0, raw: Int32 = 1
    let began = ProcessInfo.processInfo.systemUptime
    init(app: CFTypeRef, root: CFTypeRef) { self.app = app; self.root = root }
    func scope(_ node: CFTypeRef) -> Int { CFEqual(node, app) ? 1 : CFEqual(node, root) ? 2 : 3 }
    func copied(_ node: CFTypeRef, _ name: String, _ value: CFTypeRef?) {
        if name == kAXFocusedUIElementAttribute {
            source = scope(node); states[source] = value == nil ? 1 : 2
            sources[source] = value
        }
        if name == kAXRoleAttribute, let role = value as? String, roles.count < 256 {
            roles.append((node, DriverAXComparison.role(role)))
        }
    }
    func failed(_ node: CFTypeRef, _ name: String, _ error: Error) {
        attribute = DriverRefusalDiagnostics.attribute(name)
        raw = (error as? DriverFault)?.axError ?? 1
        if name == kAXFocusedUIElementAttribute { source = scope(node); states[source] = 3; sources[source] = nil }
    }
    func emit(_ failure: Int, expectedRole: Int, site: Int) {
        func role(_ index: Int) -> Int {
            guard let node = sources[index] else { return 0 }
            return roles.last(where: { CFEqual($0.0, node) })?.1 ?? 0
        }
        DriverRefusalDiagnostics.comparison(site: site, compare: 32,
            fields: [0, expectedRole, 0, 0, 0], detail: [
                "focusFailure": failure, "focusSource": source, "focusAttribute": attribute,
                "focusAX": DriverRefusalDiagnostics.rawErrors.contains(raw) ? Int(raw) : 1,
                "focusAppState": states[1] ?? 0, "focusWindowState": states[2] ?? 0,
                "focusWebState": states[3] ?? 0, "focusAppRole": role(1),
                "focusWindowRole": role(2), "focusWebRole": role(3),
                "focusActive": DriverGuardPhases.current?.active == true ? 1 : 0,
                "focusMs": max(0, (ProcessInfo.processInfo.systemUptime - began) * 1000)])
    }
}

struct DriverKeyboardTarget {
    // Focus is a live AX relation, never a remembered click or a guessed field.
    // Structural discovery has its own bound: 256 nodes, 8 focus links per area,
    // and the caller's shared deadline. Per-post samples keep their 100 ms cap.
    static func focusedResponder(_ pid: Int32, root: CFTypeRef, access: DriverTextAccess,
                                 cache: DriverKeyboardResponderCache? = nil, expectedRole: Int = 0,
                                 allowsEmptyWebFocus: Bool = false, allowDiscovery: Bool = true,
                                 copy providerCopy: (CFTypeRef, String) throws -> CFTypeRef?) throws -> CFTypeRef? {
        let trace = DriverKeyboardFocusTrace(app: access.application(pid), root: root)
        func copy(_ node: CFTypeRef, _ name: String) throws -> CFTypeRef? {
            do { let value = try providerCopy(node, name); trace.copied(node, name, value); return value }
            catch { trace.failed(node, name, error); throw error }
        }
        func resolve() throws -> CFTypeRef? {
        func focus(_ node: CFTypeRef, _ stage: String) throws -> CFTypeRef? {
            let value: CFTypeRef?
            do { value = try copy(node, kAXFocusedUIElementAttribute) }
            catch let fault as DriverFault where fault.disposition["step"] as? String == "responder-budget" { throw fault }
            catch { throw driverKeyboardResponderFault("AX_UNAVAILABLE", stage, site: .compoundBackgroundAxUnavailable) }
            guard let value = value else { return nil }
            guard access.isElement(value) else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "focus-element", site: .compoundBackgroundFocusElement) }
            guard access.pid(value) == pid else { throw driverKeyboardResponderFault("IDENTITY_CHANGED", "focus-pid", "keyboard-field-pid", site: .compoundBackgroundFocusPid) }
            return value
        }
        func leaf(_ start: CFTypeRef) throws -> CFTypeRef? {
            var current = start, seen = [CFTypeRef](), viaWeb = false
            for _ in 0..<8 {
                guard access.isElement(current) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "focus-link-element", site: .compoundBackgroundFocusLinkElement) }
                guard access.pid(current) == pid else { throw driverKeyboardResponderFault("IDENTITY_CHANGED", "focus-link-pid", site: .compoundBackgroundFocusLinkPid) }
                guard !seen.contains(where: { CFEqual($0, current) }) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "focus-link-cycle", site: .compoundBackgroundFocusLinkCycle) }
                seen.append(current)
                let role = try copy(current, kAXRoleAttribute) as? String
                if try copy(current, kAXSubroleAttribute) as? String == "AXSecureTextField" { return current }
                if role != "AXWebArea" {
                    if role == "AXSecureTextField" { return current }
                    if viaWeb, driverBoolean(try copy(current, kAXFocusedAttribute)) != true { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "web-not-focused", site: .compoundBackgroundWebNotFocused) }
                    return ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"].contains(role ?? "") ? current : nil
                }
                viaWeb = true
                guard let next = try focus(current, "web-focus-read") else {
                    if allowsEmptyWebFocus { return nil }
                    throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "web-focus-missing", site: .compoundBackgroundWebFocusMissing)
                }
                guard !CFEqual(next, current) else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "focus-link-cycle", site: .compoundBackgroundFocusLinkCycle2) }
                current = next
            }
            throw driverKeyboardResponderFault("AX_UNAVAILABLE", "focus-depth", site: .compoundBackgroundFocusDepth)
        }
        let appFocus = try focus(access.application(pid), "app-focus-read")
        let windowFocus = try focus(root, "window-focus-read")
        // A native focus relation is authoritative, including a non-text view.
        // Never discard that evidence in favor of a page's DOM activeElement.
        for direct in [appFocus, windowFocus].compactMap({ $0 }) {
            let role = try copy(direct, kAXRoleAttribute) as? String
            if role != "AXWebArea" {
                // Native controls receive keys too. Text entry is a separate
                // policy fact; keep the web leaf rules unchanged.
                let target = try leaf(direct) ?? direct
                // Conflicting native responders provide no safe input target.
                for other in [appFocus, windowFocus].compactMap({ $0 }) where !CFEqual(other, direct) {
                    guard try copy(other, kAXRoleAttribute) as? String == "AXWebArea" else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "focus-conflict", site: .compoundBackgroundFocusConflict) }
                }
                return target
            }
        }
        // A named web area must resolve through its own relation. An unrelated
        // second page cannot supply the missing responder for that relation.
        let named = [appFocus, windowFocus].compactMap({ $0 })
        if let direct = named.first {
            guard named.allSatisfy({ CFEqual($0, direct) }) else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "focus-conflict", site: .compoundBackgroundFocusConflict2) }
            return try leaf(direct)
        }
        guard allowDiscovery else { return nil }; var webAreas: [CFTypeRef]
        if let cache = cache, cache.pid == pid, let cachedRoot = cache.root, CFEqual(cachedRoot, root), let areas = cache.webAreas {
            webAreas = areas
        } else {
            // Only absent app AND window relations permit structural discovery.
            // Any error or bound exhaustion refuses the whole discovery.
            var pending = [root], seen = [CFTypeRef]()
            webAreas = []
            while let node = pending.popLast() {
                guard seen.count < 256 else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "discovery-limit", site: .compoundBackgroundDiscoveryLimit) }
                guard access.isElement(node) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "discovery-element", site: .compoundBackgroundDiscoveryElement) }
                guard access.pid(node) == pid else { throw driverKeyboardResponderFault("IDENTITY_CHANGED", "discovery-pid", site: .compoundBackgroundDiscoveryPid) }
                guard !seen.contains(where: { CFEqual($0, node) }) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "discovery-cycle", site: .compoundBackgroundDiscoveryCycle) }
                seen.append(node)
                let role = try copy(node, kAXRoleAttribute) as? String
                let subrole = try copy(node, kAXSubroleAttribute) as? String
                guard let role = role else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "discovery-role", site: .compoundBackgroundDiscoveryRole) }
                if role == "AXSecureTextField" || subrole == "AXSecureTextField" { throw driverKeyboardResponderFault("SECURE_FIELD", "secure-marker", site: .compoundBackgroundSecureMarker) }
                if role == "AXWebArea" { webAreas.append(node); continue }
                guard ["AXWindow", "AXSplitGroup", "AXTabGroup", "AXGroup", "AXScrollArea"].contains(role) else { continue }
                if let raw = try copy(node, kAXChildrenAttribute) {
                    guard CFGetTypeID(raw) == CFArrayGetTypeID(), let children = raw as? [CFTypeRef],
                          children.count <= 256 - seen.count - pending.count else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "discovery-children", site: .compoundBackgroundDiscoveryChildren) }
                    pending.append(contentsOf: children)
                }
            }
            cache?.pid = pid; cache?.root = root; cache?.webAreas = webAreas
        }
        var candidates = [CFTypeRef]()
        for web in webAreas {
            guard access.isElement(web) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "web-element", site: .compoundBackgroundWebElement) }
            guard access.pid(web) == pid else { throw driverKeyboardResponderFault("IDENTITY_CHANGED", "web-pid", site: .compoundBackgroundWebPid) }
            guard try copy(web, kAXRoleAttribute) as? String == "AXWebArea" else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "web-role", site: .compoundBackgroundWebRole) }
            if try copy(web, kAXSubroleAttribute) as? String == "AXSecureTextField" { throw driverKeyboardResponderFault("SECURE_FIELD", "secure-marker", site: .compoundBackgroundSecureMarker2) }
            if let direct = try focus(web, "web-focus-read"), let candidate = try leaf(direct) {
                // Page focus persists outside web content. Require the field's
                // own positive focus flag as well as the page focus relation.
                guard driverBoolean(try copy(candidate, kAXFocusedAttribute)) == true else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "web-not-focused", site: .compoundBackgroundWebNotFocused2) }
                if !candidates.contains(where: { CFEqual($0, candidate) }) { candidates.append(candidate) }
            }
        }
        guard candidates.count <= 1 else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "focus-ambiguous", site: .compoundBackgroundFocusAmbiguous) }
        return candidates.first
        }
        do {
            let result = try resolve()
            if result == nil || DriverGuardPhases.current?.active == true { trace.emit(0, expectedRole: expectedRole, site: DriverSite.compoundBackgroundComparison.rawValue) }
            return result
        } catch {
            let fault = error as? DriverFault
            let failure = fault?.disposition["step"] as? String == "responder-budget" ? 2 : fault?.code == "AX_UNAVAILABLE" ? 1 : 3
            trace.emit(failure, expectedRole: expectedRole, site: DriverSite.compoundBackgroundComparison2.rawValue)
            throw error
        }
    }
    let window: CFTypeRef
    let responder: CFTypeRef?
    let modals: [CFTypeRef]
    var chain: [DriverKeyboardResponder] = []
    // A read can witness an unselected window without granting any key target.
    // Only guarded background window selection may consume this witness.
    var pendingWindowFocus: DriverKeyboardWindowSelection? = nil
    func same(_ other: DriverKeyboardTarget, continuing: Bool = false) -> Bool {
        if let pending = pendingWindowFocus, let previous = other.pendingWindowFocus {
            guard pending.same(previous) else { return false }
        } else if pendingWindowFocus != nil || other.pendingWindowFocus != nil { return false }
        guard CFEqual(window, other.window), modals.count == other.modals.count,
              zip(modals, other.modals).allSatisfy({ CFEqual($0.0, $0.1) }) else { return false }
        if responder == nil && other.responder == nil { return true }
        if let responder = responder, let previous = other.responder, CFEqual(responder, previous) { return true }
        if !chain.isEmpty, chain.count == other.chain.count,
           zip(chain, other.chain).allSatisfy({ $0.0.same($0.1) }) { return true }
        // A container may resolve to its text responder after our printable
        // key. Interactive descendants must never receive the rest of a string.
        guard continuing, let previous = other.responder,
              let index = chain.firstIndex(where: { CFEqual($0.element, previous) }), index > 0,
              chain.count - index == other.chain.count else { return false }
        guard let resolved = chain.first, resolved.textInput else { return false }
        let fields = chain[..<index].filter { $0.textRole }
        guard fields.count == 1, let container = other.chain.first,
              ["AXGroup", "AXSplitGroup", "AXLayoutArea"].contains(container.role) else { return false }
        return zip(chain[index...], other.chain).allSatisfy { $0.0.same($0.1) }
    }
    // Safari's recorded full AX reads have a 477.85 ms p95 (GSA1B, 263 reads).
    // Allow 500 ms for read-time discovery only; post-time samples stay at 100 ms.
    static let readSampleBudget = 0.5
    // Read values only after the whole responder chain is proved nonsecure.
    // Multiline document content is never read for a mask check.
    static func refuseMaskedText(_ node: CFTypeRef, role: String,
                                 copy: (CFTypeRef, String) throws -> CFTypeRef?,
                                 cache: DriverKeyboardResponderCache? = nil) throws {
        guard ["AXTextField", "AXComboBox", "AXSearchField"].contains(role) else { return }
        if cache?.typed == true, cache!.plainMasks.contains(where: { CFEqual($0, node) }) { return }
        let value = try copy(node, kAXValueAttribute) as? String
        try refuseMaskedValue(value)
        if let cache = cache, !cache.plainMasks.contains(where: { CFEqual($0, node) }) { cache.plainMasks.append(node) }
    }
    static func refuseMaskedValue(_ raw: String?) throws {
        let value = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty && value.unicodeScalars.allSatisfy({ "•●*·".unicodeScalars.contains($0) }) { throw DriverFault("SECURE_FIELD", site: .compoundBackgroundSecureField2) }
    }
    static func baseline(_ pid: Int32, windowID: String, budget: Double, root: CFTypeRef?,
                         access: DriverTextAccess = .system) throws -> DriverKeyboardTarget {
        guard budget.isFinite, budget > 0 else { throw driverKeyboardWindowFault("window-read-budget", site: .compoundBackgroundWindowReadBudget) }
        let end = ProcessInfo.processInfo.systemUptime + min(readSampleBudget, budget)
        guard let root = root else { throw driverKeyboardWindowFault("window-read-root", site: .compoundBackgroundWindowReadRoot) }
        guard access.isElement(root) else { throw driverKeyboardWindowFault("window-read-element", site: .compoundBackgroundWindowReadElement) }
        guard access.pid(root) == pid else { throw driverKeyboardWindowFault("window-read-pid", site: .compoundBackgroundWindowReadPid) }
        func copy(_ node: CFTypeRef, _ name: String, _ step: String) throws -> CFTypeRef? {
            let left = end - ProcessInfo.processInfo.systemUptime
            guard left > 0 else { throw driverKeyboardWindowFault("window-read-budget", site: .compoundBackgroundWindowReadBudget2) }
            do { return try access.copy(node, name, left) }
            catch { throw driverKeyboardWindowFault(step, site: .compoundBackgroundFault) }
        }
        let focused = try copy(access.application(pid), kAXFocusedWindowAttribute, "window-read-focus")
        if let focused = focused {
            guard access.isElement(focused) else { throw driverKeyboardWindowFault("window-read-focus-element", site: .compoundBackgroundWindowReadFocusElement) }
            guard access.pid(focused) == pid else { throw driverKeyboardWindowFault("window-read-focus-pid", site: .compoundBackgroundWindowReadFocusPid) }
            if CFEqual(focused, root) {
                do { return try sampleBounded(pid, windowID: windowID, budget: end - ProcessInfo.processInfo.systemUptime, root: root, access: access, identity: nil, cache: nil, maximumBudget: readSampleBudget) }
                catch let fault as DriverFault {
                    throw driverKeyboardWindowFault(fault.disposition["step"] as? String ?? "window-read-responder", site: .compoundBackgroundFault2)
                }
                catch { throw driverKeyboardWindowFault("window-read-responder", site: .compoundBackgroundWindowReadResponder) }
            }
        }
        // The bound-window checks already proved this root. Selecting it needs
        // no responder or ancestry from the app's OTHER window. A missing AX
        // focus relation is only a pending selection, never authority to post.
        guard try copy(root, kAXRoleAttribute, "window-read-role") as? String == "AXWindow" else { throw driverKeyboardWindowFault("window-read-role", site: .compoundBackgroundWindowReadRole) }
        guard try copy(root, kAXSubroleAttribute, "window-read-subrole") as? String == "AXStandardWindow" else { throw driverKeyboardWindowFault("window-read-standard", site: .compoundBackgroundWindowReadStandard) }
        if let number = try copy(root, "AXWindowNumber", "window-read-number"), driverInteger(number).map({ String($0) == windowID }) != true {
            throw driverKeyboardWindowFault("window-read-number", site: .compoundBackgroundWindowReadNumber)
        }
        var modals = [CFTypeRef]()
        if let raw = try copy(root, "AXSheets", "window-read-sheets") {
            guard CFGetTypeID(raw) == CFArrayGetTypeID(), let rows = raw as? [CFTypeRef], rows.count <= 64,
                  rows.allSatisfy({ access.isElement($0) && access.pid($0) == pid }) else { throw driverKeyboardWindowFault("window-read-sheets", site: .compoundBackgroundWindowReadSheets) }
            modals = rows
        }
        guard ProcessInfo.processInfo.systemUptime < end else { throw driverKeyboardWindowFault("window-read-budget", site: .compoundBackgroundWindowReadBudget3) }
        return DriverKeyboardTarget(window: root, responder: nil, modals: modals,
            pendingWindowFocus: DriverKeyboardWindowSelection(previous: focused))
    }

    static func sample(_ pid: Int32, windowID: String, budget: Double,
                       root: CFTypeRef?, access: DriverTextAccess = .system,
                       identity: DriverKeyboardTarget? = nil, cache: DriverKeyboardResponderCache? = nil) throws -> DriverKeyboardTarget {
        try sampleBounded(pid, windowID: windowID, budget: budget, root: root, access: access,
                          identity: identity, cache: cache, maximumBudget: 0.1)
    }
    // An app command needs a live window and secure-field check, but no
    // responder claim. A successful empty focus sample can still be safe.
    static func appCommand(_ pid: Int32, windowID: String, budget: Double,
                           root: CFTypeRef, access: DriverTextAccess) throws -> DriverKeyboardTarget {
        try read(pid, windowID: windowID, budget: min(0.1, budget), root: root,
                 access: access, identity: nil, cache: nil, appCommand: true)
    }

    private static func sampleBounded(_ pid: Int32, windowID: String, budget: Double,
                                      root: CFTypeRef?, access: DriverTextAccess,
                                      identity: DriverKeyboardTarget?, cache: DriverKeyboardResponderCache?,
                                      maximumBudget: Double) throws -> DriverKeyboardTarget {
        guard budget.isFinite, budget > 0, maximumBudget.isFinite, maximumBudget > 0 else {
            throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "budget", "target-budget", site: .compoundBackgroundBudget)
        }
        let end = ProcessInfo.processInfo.systemUptime + min(budget, maximumBudget)
        do { return try read(pid, windowID: windowID, budget: end - ProcessInfo.processInfo.systemUptime, root: root, access: access, identity: identity, cache: cache) }
        catch let fault as DriverFault where fault.code == "AX_UNAVAILABLE" {
            // AX objects can be replaced by the key just delivered. Restart the
            // whole witness once, within the same cap, without posting a key or
            // reusing any part of the failed observation.
            guard ProcessInfo.processInfo.systemUptime < end else { throw fault }
            return try read(pid, windowID: windowID, budget: end - ProcessInfo.processInfo.systemUptime, root: root, access: access, identity: nil, cache: cache)
        }
    }
    static func click(_ pid: Int32, windowID: String, budget: Double, root: CFTypeRef?,
                      element: CFTypeRef, access: DriverTextAccess = .system) throws -> DriverKeyboardTarget {
        try read(pid, windowID: windowID, budget: min(0.1, budget), root: root, access: access,
                 identity: nil, cache: nil, clicked: element)
    }
    private static func read(_ pid: Int32, windowID: String, budget: Double,
                             root: CFTypeRef?, access: DriverTextAccess, identity: DriverKeyboardTarget?, cache: DriverKeyboardResponderCache?,
                             clicked: CFTypeRef? = nil, appCommand: Bool = false) throws -> DriverKeyboardTarget {
        guard budget.isFinite, budget > 0 else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "budget", "target-budget", site: .compoundBackgroundBudget2) }
        let end = ProcessInfo.processInfo.systemUptime + budget
        let app = access.application(pid)
        var metadata = [(CFTypeRef, String, CFTypeRef?)]()
        func copy(_ node: CFTypeRef, _ name: String) throws -> CFTypeRef? {
            let remaining = end - ProcessInfo.processInfo.systemUptime
            guard remaining > 0 else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "budget", "target-budget", site: .compoundBackgroundBudget3) }
            // Each copy uses the remaining shared deadline. Read-time discovery
            // has a separate bound; every per-post sample still has 100 ms.
            // Role metadata is reused only within this sample, never focus.
            if let row = metadata.first(where: { $0.1 == name && CFEqual($0.0, node) }) { return row.2 }
            do {
                let value = try access.copy(node, name, remaining)
                if name == kAXRoleAttribute || name == kAXSubroleAttribute { metadata.append((node, name, value)) }
                return value
            }
            catch let fault as DriverFault where ["KEY_FOCUS_UNAVAILABLE", "DEADLINE_EXCEEDED"].contains(fault.code) { throw fault }
            catch {
                let steps = [kAXFocusedWindowAttribute: "target-window", "AXWindowNumber": "target-window-number",
                    kAXFocusedUIElementAttribute: "target-responder", "AXSheets": "target-sheets",
                    kAXRoleAttribute: "target-role", kAXSubroleAttribute: "target-subrole", kAXParentAttribute: "target-parent"]
                let stages = [kAXFocusedWindowAttribute: "window-read", "AXWindowNumber": "window-number-read",
                    kAXFocusedUIElementAttribute: "focus-read", "AXSheets": "sheets-read",
                    kAXRoleAttribute: "role-read", kAXSubroleAttribute: "subrole-read", kAXParentAttribute: "parent-read",
                    kAXIdentifierAttribute: "identifier-read", kAXPositionAttribute: "position-read", kAXSizeAttribute: "size-read", "AXEditable": "editable-read",
                    kAXFocusedAttribute: "focused-read", kAXChildrenAttribute: "children-read"]
                var fault = driverKeyboardResponderFault("AX_UNAVAILABLE", stages[name] ?? "identity-read", steps[name] ?? "target-identity", site: .compoundBackgroundAxUnavailable3)
                fault.axError = (error as? DriverFault)?.axError
                fault.axAttribute = (error as? DriverFault)?.axAttribute ?? 0
                throw fault
            }
        }
        let focusedWindow = try copy(app, kAXFocusedWindowAttribute)
        // A background app can omit AXFocusedWindow. Its responder's complete
        // ancestry must still reach the bound root below. An explicit different
        // focused window is never replaced by the bound window.
        guard let window = focusedWindow ?? root, access.isElement(window), access.pid(window) == pid,
              let root = root, CFEqual(window, root) else {
            throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "window-mismatch", "target-window", site: .compoundBackgroundWindowMismatch)
        }
        if let exposed = try copy(window, "AXWindowNumber"), driverInteger(exposed).map({ String($0) == windowID }) != true {
            throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "window-number", "target-window", site: .compoundBackgroundWindowNumber)
        }
        func sheets() throws -> [CFTypeRef] {
            guard let raw = try copy(window, "AXSheets") else { return [] }
            guard CFGetTypeID(raw) == CFArrayGetTypeID(), let rows = raw as? [CFTypeRef], rows.count <= 64,
                  rows.allSatisfy({ access.isElement($0) && access.pid($0) == pid }) else {
                throw driverKeyboardResponderFault("AX_UNAVAILABLE", "sheets-shape", "target-sheets", site: .compoundBackgroundSheetsShape)
            }
            return rows
        }
        if appCommand {
            // An explicit alternate focused window above always refuses.
            // Even when AXFocusedWindow is absent, require the app's own main
            // window to be the bound root before sending a window-scoped chord.
            let main = try copy(app, kAXMainWindowAttribute)
            guard let main = main ?? focusedWindow, access.isElement(main),
                  access.pid(main) == pid, CFEqual(main, root) else {
                throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "window-mismatch", "target-window", site: .compoundBackgroundWindowMismatch2)
            }
        }
        guard let responder = try clicked ?? focusedResponder(pid, root: root, access: access, cache: cache, expectedRole: DriverAXComparison.role(identity?.chain.first?.role),
                                                      allowsEmptyWebFocus: appCommand, copy: copy) else {
            if appCommand { return DriverKeyboardTarget(window: window, responder: nil, modals: try sheets()) }
            throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "focus-missing", site: .compoundBackgroundFocusMissing)
        }
        guard access.isElement(responder) else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "element", site: .compoundBackgroundElement) }
        guard access.pid(responder) == pid else { throw driverKeyboardResponderFault("IDENTITY_CHANGED", "pid", site: .compoundBackgroundPid) }
        let sheetWitness = try sheets()
        // AXSheets is the complete bounded sheet witness. Never enumerate a
        // window's content siblings for modal evidence (flat windows can have
        // thousands). The separately bounded web discovery runs once per unit.
        // Modal roles on the responder chain are checked below.
        var modals = sheetWitness, chain = [DriverKeyboardResponder]()
        func ancestryCopy(_ node: CFTypeRef, _ name: String) throws -> CFTypeRef? {
            do { return try copy(node, name) }
            catch let fault as DriverFault where fault.disposition["step"] as? String == "responder-budget" { throw fault }
            catch {
                let stages = [kAXRoleAttribute: "ancestry-role-read", kAXSubroleAttribute: "ancestry-subrole-read",
                    kAXIdentifierAttribute: "ancestry-identifier-read", kAXPositionAttribute: "ancestry-position-read",
                    kAXSizeAttribute: "ancestry-size-read", kAXParentAttribute: "ancestry-parent-read", "AXEditable": "editable-read"]
                throw driverKeyboardResponderFault("AX_UNAVAILABLE", stages[name] ?? "identity-read", site: .compoundBackgroundAxUnavailable4)
            }
        }
        do {
            var node = responder, visited = [CFTypeRef](), reached = false
            for _ in 0..<64 {
                guard access.isElement(node) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "ancestry-element", "target-ancestry", site: .compoundBackgroundAncestryElement) }
                guard access.pid(node) == pid else { throw driverKeyboardResponderFault("IDENTITY_CHANGED", "ancestry-pid", "target-ancestry", site: .compoundBackgroundAncestryPid) }
                guard !visited.contains(where: { CFEqual($0, node) }) else { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "ancestry-cycle", "target-ancestry", site: .compoundBackgroundAncestryCycle) }
                visited.append(node)
                guard let role = try ancestryCopy(node, kAXRoleAttribute) as? String, !role.isEmpty else {
                    throw driverKeyboardResponderFault("AX_UNAVAILABLE", "ancestry-role", "target-role", site: .compoundBackgroundAncestryRole)
                }
                let subrole = try ancestryCopy(node, kAXSubroleAttribute) as? String ?? ""
                if role == "AXSecureTextField" || subrole == "AXSecureTextField" { throw driverKeyboardResponderFault("SECURE_FIELD", "secure-marker", site: .compoundBackgroundSecureMarker3) }
                if ["AXSheet", "AXDialog", "AXAlert"].contains(role) || ["AXDialog", "AXSystemDialog"].contains(subrole),
                   !modals.contains(where: { CFEqual($0, node) }) { modals.append(node) }
                // Only identifier and geometry are reused inside one key unit.
                // Ancestry, pid, role, secure state and modals stay fresh before
                // every post. A new AX object always needs new metadata.
                let cached = identity?.chain.first { CFEqual($0.element, node) && $0.role == role && $0.subrole == subrole }
                var identifier = cached?.identifier
                if cached == nil { identifier = try ancestryCopy(node, kAXIdentifierAttribute) as? String }
                var frame: CGRect?
                if let cached = cached { frame = cached.frame }
                else if let position = try ancestryCopy(node, kAXPositionAttribute), let size = try ancestryCopy(node, kAXSizeAttribute),
                   CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() {
                    var point = CGPoint.zero, dimensions = CGSize.zero
                    if AXValueGetType(position as! AXValue) == .cgPoint, AXValueGetType(size as! AXValue) == .cgSize,
                       AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
                       point.x.isFinite, point.y.isFinite, dimensions.width.isFinite, dimensions.height.isFinite,
                       dimensions.width > 0, dimensions.height > 0 { frame = CGRect(origin: point, size: dimensions) }
                }
                var textInput = ["AXTextField", "AXTextArea"].contains(role)
                // Text capability belongs to the responder, not its ancestors.
                // Safari web-area ancestors are structural evidence. Querying
                // their editable/value capability adds unrelated AX reads.
                if CFEqual(node, responder), ["AXWebArea", "AXComboBox", "AXSearchField"].contains(role) {
                    let editable = driverBoolean(try ancestryCopy(node, "AXEditable"))
                    let remaining = end - ProcessInfo.processInfo.systemUptime
                    guard remaining > 0 else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "budget", "target-budget", site: .compoundBackgroundBudget4) }
                    if let editable = editable { textInput = editable }
                    else {
                        do { textInput = try access.settable(node, kAXValueAttribute, remaining) }
                        catch { throw driverKeyboardResponderFault("AX_UNAVAILABLE", "settable-read", "target-editable", site: .compoundBackgroundSettableRead) }
                    }
                }
                chain.append(DriverKeyboardResponder(element: node, role: role, subrole: subrole, identifier: identifier, frame: frame, textInput: textInput))
                if CFEqual(node, window) { reached = true; break }
                guard let parent = try ancestryCopy(node, kAXParentAttribute) else {
                    throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "ancestry-missing", site: .compoundBackgroundAncestryMissing)
                }
                node = parent
            }
            guard reached else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "ancestry-depth", site: .compoundBackgroundAncestryDepth) }
        }
        cache?.maskTarget(responder, window)
        for entry in chain { try refuseMaskedText(entry.element, role: entry.role, copy: copy, cache: cache) }
        guard ProcessInfo.processInfo.systemUptime < end else { throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "budget", "target-budget", site: .compoundBackgroundBudget5) }
        return DriverKeyboardTarget(window: window, responder: responder, modals: modals, chain: chain)
    }
}

struct DriverKeyboardBaseline {
    let pid: Int32
    let windowID: String
    let processStart: String
    let target: DriverKeyboardTarget
    var readMap: DriverReadMap? = nil
    var sequence: UInt64? = nil
    // A later admission read can have a different number for this responder.
    // Keep the delivered focus and D8/D126 identity evidence for the gate,
    // without retaining labels, field values, captures or other map caches.
    static func readWitness(_ map: DriverReadMap) -> DriverReadMap {
        DriverBrowserKeys.readWitness(map, keyboardBaseline: true)
    }
}
