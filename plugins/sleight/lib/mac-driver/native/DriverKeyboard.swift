import Foundation
import AppKit
import ApplicationServices
import Carbon

// Clean-room implementation. Layout, event, focus and menu adapters own the OS
// boundary. Construction and registration do not touch the desktop.
struct DriverKeyboardMapping {
    let keyCode: Int
    let modifiers: [String]
    // Safety-only translations never participate in ordinary character mapping.
    var safetyCharacters: [String] = []
}
private struct DriverKeyboardSurfaceChange: Error {}
final class DriverTextDivergence {
    var receiver = false
    var value = false
    var selection = false
    var delivered: Int?
    var recovery: DriverTextRecovery.Attempt?; var replacement: CFTypeRef?
    private var stopDecision: (source: DriverTextInputSource, basis: StopBasis)?
    private let personInput: (Bool) -> Bool
    private let strict, observedTapInput, hasEpoch: () -> Bool
    private let source: (Bool) -> DriverTextInputSource
    init(personInput: @escaping (Bool) -> Bool, strict: @escaping () -> Bool,
         source: @escaping (Bool) -> DriverTextInputSource, observedTapInput: @escaping () -> Bool, hasEpoch: @escaping () -> Bool) {
        self.personInput = personInput; self.strict = strict; self.source = source; self.observedTapInput = observedTapInput; self.hasEpoch = hasEpoch
    }
    var observedInput: Bool { personInput(false) }
    // Strict mode covers assistive input that the hardware witness may miss.
    func personCaused() -> Bool { personInput(true) || strict() }
    private func stopSource(_ fault: DriverFault?, changed: Bool) -> DriverTextInputSource {
        let input = fault?.disposition["reason"] as? String == "person-active" ? .hid : source(true)
        if input.witnessed { return input }
        return (fault?.code == "PERSON_TOOK_OVER" && !changed) || strict() ? .unknown : input
    }
    func classify(_ original: DriverFault?) -> DriverFault? {
        let changed = receiver || value || selection
        guard changed || original?.code == "PERSON_TOOK_OVER" else { return original }
        if let original = original, original.code != "PERSON_TOOK_OVER",
           !original.message.hasPrefix("TARGET_CHANGED step=text-") { return original }
        let unhealthy = original?.unhealthy == true
        let input = stopSource(original, changed: changed), basis = stopBasis(input, changed: changed)
        if basis != .targetChanged {
            var fault = original.flatMap { $0.code == "PERSON_TOOK_OVER" ? $0 : nil } ?? DriverFault("PERSON_TOOK_OVER", unhealthy: unhealthy, site: .keyboardPersonTookOver)
            fault.disposition["personTookOver"] = true; fault.inheritRefusal(from: original)
            return fault
        }
        let step = receiver ? "text-receiver" : value ? "text-value" : "text-selection"

        var fault = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=" + step, unhealthy: unhealthy, site: .keyboardTargetChanged)
        fault.disposition = original?.disposition ?? [:]
        fault.disposition["step"] = step; fault.disposition["personTookOver"] = false; fault.disposition["retry"] = "read-first"
        fault.inheritRefusal(from: original)
        return fault
    }
}
struct DriverKeyboardFault: Error {
    let code: String
    let delivery: String
    let cleanupComplete: Bool
    let unhealthy: Bool
    var focusChanged = false
    var focusRestored = false
    var fakeActiveMs: Double = 0
    var charactersDelivered: Int? = nil
    var menuFallbackCount = 0
    var menuNote: String? = nil
    var personTookOver: Bool? = nil
    var reason: String? = nil
    var message: String? = nil
    var step: String? = nil
    var focusedNamedElement = false
    var refusalOrigin: DriverFault? = nil
    var valueReadback: String? = nil
    var valueNow: String? = nil
    var keySendPhases: [[Int]]? = nil
    var json: DriverObject {
        var value: DriverObject = ["code": code, "message": message ?? code, "unhealthy": unhealthy, "delivery": delivery,
         "retry": delivery == "not-sent" && refusalOrigin?.disposition["retry"] as? String != "read-first" ? "safe" : "read-first",
         "personTookOver": personTookOver ?? (code == "PERSON_TOOK_OVER"), "settled": false,
         "cleanupComplete": cleanupComplete, "focusChanged": focusChanged, "focusRestored": focusRestored,
         "menuFallbackCount": menuFallbackCount]
        if let step = step { value["step"] = step }; if code == "TARGET_CHANGED", step == "text-receiver" { value["textReceiver"] = refusalOrigin?.disposition["textReceiver"] }
        if focusedNamedElement { value["focusedNamedElement"] = true }
        value["fakeActiveMs"] = fakeActiveMs
        if let count = charactersDelivered { value["charactersDelivered"] = count }
        if let menuNote = menuNote { value["note"] = menuNote }
        if let reason = reason { value["reason"] = reason }
        if let readback = valueReadback { value["valueReadback"] = readback }
        if let now = valueNow, valueReadback == "different" { value["valueNow"] = now }
        if let keySendPhases { value["keySendPhases"] = keySendPhases }
        if code == "ACTION_UNSUPPORTED" && delivery == "not-sent" { value["clipboard"] = "untouched" }
        return value
    }
}

// Fixed diagnostic codes. The payload contains only phase, status and refusal site.
final class DriverKeySendTrace {
    enum Phase: Int { case modifierDown = 1, keyDown, keyUp, modifierUp, activation, deactivation, check }
    enum Status: Int { case posted = 1, refused, failed }
    private let lock = NSLock()
    private var rows: [[Int]] = []
    var receipt: [[Int]] { lock.withLock { rows } }
    func record(_ phase: Phase, _ status: Status, _ error: Error? = nil) {
        lock.withLock {
            if rows.count < 16 { rows.append([phase.rawValue, status.rawValue, (error as? DriverFault)?.diagnosticSite ?? 0]) }
        }
    }
}

struct DriverTextSnapshot {
    let element: CFTypeRef
    let window: CFTypeRef
    let value: String?
    let selection: NSRange?
    func sameTarget(_ other: DriverTextSnapshot) -> Bool {
        CFEqual(element, other.element) && CFEqual(window, other.window)
    }
    func inserting(_ text: String) -> (String, NSRange)? {
        guard let value = value, let range = selection, range.location >= 0, range.length >= 0,
              range.location <= value.utf16.count, range.length <= value.utf16.count - range.location else { return nil }
        return ((value as NSString).replacingCharacters(in: range, with: text),
            NSRange(location: range.location + text.utf16.count, length: 0))
    }
    func matches(_ expected: (String, NSRange)) -> Bool {
        // Swift String equality folds canonically equivalent Unicode. Delivery
        // checks require the exact requested UTF-16 units instead.
        value?.utf16.elementsEqual(expected.0.utf16) == true && selection == expected.1
    }
}

struct DriverTextAccess {
    var application: (Int32) -> CFTypeRef
    var isElement: (CFTypeRef) -> Bool
    var pid: (CFTypeRef) -> Int32?
    var copy: (CFTypeRef, String, Double) throws -> CFTypeRef?
    var settable: (CFTypeRef, String, Double) throws -> Bool = { _, _, _ in false }
    static var system: DriverTextAccess {
        DriverTextAccess(application: { AXUIElementCreateApplication($0) },
            isElement: { CFGetTypeID($0) == AXUIElementGetTypeID() }, pid: { element in
                var pid: pid_t = 0
                return AXUIElementGetPid(element as! AXUIElement, &pid) == .success ? pid : nil
            }, copy: { element, name, remaining in
                let ax = element as! AXUIElement
                AXUIElementSetMessagingTimeout(ax, Float(min(0.1, remaining)))
                var value: CFTypeRef?
                DriverGuardPhases.axCopy()
                let status = AXUIElementCopyAttributeValue(ax, name as CFString, &value)
                if status == .noValue || status == .attributeUnsupported { return nil }
                guard status == .success else {
                    let steps = [kAXRoleAttribute: "text-role", kAXSubroleAttribute: "text-subrole", kAXParentAttribute: "text-parent",
                        kAXFocusedUIElementAttribute: "text-focus", kAXValueAttribute: "text-value", kAXSelectedTextRangeAttribute: "text-selection"]
                    var fault = DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=" + (steps[name] ?? "text-attribute"), site: .keyboardAxUnavailable)
                    fault.axAttribute = DriverRefusalDiagnostics.attribute(name); fault.axError = status.rawValue; throw fault
                }
                return value
            }, settable: { element, name, remaining in
                let ax = element as! AXUIElement
                AXUIElementSetMessagingTimeout(ax, Float(min(0.1, remaining)))
                var answer = DarwinBoolean(false)
                let status = AXUIElementIsAttributeSettable(ax, name as CFString, &answer)
                if status == .noValue || status == .attributeUnsupported { return false }
                guard status == .success else { var fault = DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=target-editable", site: .keyboardAxUnavailable2); fault.axAttribute = DriverRefusalDiagnostics.attribute(name); fault.axError = status.rawValue; throw fault }
                return answer.boolValue
            })
    }
}

// Internal keyboard issues are not helper wire codes. Registration must map the
// final DriverKeyboardFault through its explicit disposition-preserving adapter.
private struct DriverKeyboardIssue: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

struct DriverKeyboardMenuItem {
    let character: String?
    let virtualKey: Int?
    let modifiers: Int?
    let glyph: Int?
    let enabled: Bool
    let title: String?
    let mark: String?
    let metadataValid: Bool
    let node: DriverNode?
    let press: (Int32, () throws -> Void) throws -> Void
    static func enabledValue(_ value: Any?) -> Bool {
        guard let value = value, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID() else { return false }
        return (value as? Bool) == true
    }
    init(attributes: DriverObject, enabled: Any?, node: DriverNode? = nil, press: @escaping (Int32, () throws -> Void) throws -> Void) {
        let char = attributes[kAXMenuItemCmdCharAttribute] as? String
        let code = driverInteger(attributes[kAXMenuItemCmdVirtualKeyAttribute])
        let mods = driverInteger(attributes[kAXMenuItemCmdModifiersAttribute])
        let glyph = driverInteger(attributes[kAXMenuItemCmdGlyphAttribute])
        title = attributes[kAXTitleAttribute] as? String; mark = attributes[kAXMenuItemMarkCharAttribute] as? String
        character = char; virtualKey = code; modifiers = mods; self.glyph = glyph
        self.enabled = Self.enabledValue(enabled); self.press = press; self.node = node
        metadataValid = (attributes[kAXMenuItemCmdCharAttribute] == nil || char != nil) &&
            (attributes[kAXMenuItemCmdVirtualKeyAttribute] == nil || code != nil) &&
            (attributes[kAXMenuItemCmdModifiersAttribute] == nil || mods != nil) &&
            (attributes[kAXMenuItemCmdGlyphAttribute] == nil || glyph != nil) &&
            (attributes[kAXTitleAttribute] == nil || title != nil) &&
            (attributes[kAXMenuItemMarkCharAttribute] == nil || mark != nil)
    }
}

// D62 batch A (ggconvA). The keyboard's gate edge. A route posts each down (key, modifier, typed character, select
// key) through DriverGate.post after it leaves the legacy registry.post closure, so the gate's AX reads never hold the
// dispatch mutex. The gate keeps the down's Hold; the route's up is DriverGate.unhold of that exact Hold, never new
// input, and is safe inside a registry release closure. Holds outlive a call (`modifiers` can hold a key across
// calls). A Hold that Stop or person yield already spent sends nothing. Every route check stays in place (D83).
final class DriverKeyboardGateEdge {
    // Production keyboards post through the gate. A keyboard built with an injected event producer (the offline
    // route fixtures) keeps its own sink.
    let active: Bool
    init(active: Bool) { self.active = active }
    private let lock = NSLock()
    // The typed downs of a planned call, reserved by the gate before any effect or ticket (Astra r2 #2, ggate2 seam).
    static func reserve(_ specs: [DriverKeyboardEvent], for request: DriverRequest) throws {
        let downs = specs.filter(isDown)
        if !downs.isEmpty { try DriverGate.reserveKeyboard(downs, for: request) }
    }
    static func modifier(_ keyCode: Int) -> (name: String, mask: UInt64)? {
        DriverKeyboard.modifiers.first(where: { $0.value.0 == keyCode }).map { ($0.key, $0.value.1) }
    }
    static func isDown(_ spec: DriverKeyboardEvent) -> Bool {
        if spec.type == "keyDown" { return true }
        guard spec.type == "flagsChanged", let modifier = modifier(spec.keyCode) else { return false }
        return spec.flags & modifier.mask != 0
    }
    // The typed operand for a planned down. The gate rebuilds and checks the event from the retained request.
    static func intent(_ spec: DriverKeyboardEvent, receiver: DriverKeyboardReceiverProof) -> Intent {
        if let modifier = modifier(spec.keyCode) {
            return .modifier(ModifierKey(keyCode: spec.keyCode, mask: modifier.mask, flags: spec.flags, receiver: receiver,
                                         edge: spec.type == "keyDown" ? .keyDown : .flagsChanged))
        }
        if let text = spec.unicode {
            return .text(UnicodeChunk(text: text, keyCode: spec.keyCode, flags: spec.flags, receiver: receiver))
        }
        return .key(KeyStroke(keyCode: spec.keyCode, flags: spec.flags, receiver: receiver))
    }
    // Each planned down gets one gate stroke, shared by its post and by every up callback planned for it (the normal
    // up and the Stop and cleanup prefixes), so an up can only release that exact down, once (Astra r1 Q3, ggate2
    // seam). Strokes are planned in order per key code and taken in that order when the route posts. A posted
    // modifier's stroke outlives the call while it stays held (`modifiers`), so a later call's up still binds to it.
    private var planned: [Int: [DriverGateKeyboardStroke]] = [:]
    private var latest: [Int: DriverGateKeyboardStroke] = [:]
    private var heldModifiers: [Int: DriverGateKeyboardStroke] = [:]
    private var outstanding = Set<ObjectIdentifier>()
    private var depth = 0
    // A new call: plans of an earlier call can never post. Nested calls (select keys run as a copy) keep the plan.
    func enterCall() {
        lock.lock(); defer { lock.unlock() }
        if depth == 0 { planned = [:]; latest = heldModifiers }
        depth += 1
    }
    func leaveCall() { lock.lock(); depth = max(0, depth - 1); lock.unlock() }
    // Plan time: a down gets its stroke; an up binds to the latest planned (or still held) down of its key code.
    func plan(_ spec: DriverKeyboardEvent) -> DriverGateKeyboardStroke? {
        lock.lock(); defer { lock.unlock() }
        guard Self.isDown(spec) else { return latest[spec.keyCode] }
        let stroke = DriverGateKeyboardStroke(spec)
        planned[spec.keyCode, default: []].append(stroke)
        latest[spec.keyCode] = stroke
        return stroke
    }
    var heldCount: Int { lock.lock(); defer { lock.unlock() }; return outstanding.count }
    // Call outside registry.post, after the route's own checks and its legacy registry post.
    func send(_ intent: Intent, keyCode: Int, ticket: DriverGateTicket, belief: DriverGateBeliefProof? = nil) throws {
        lock.lock()
        guard var queue = planned[keyCode], !queue.isEmpty else { lock.unlock(); throw DriverInputTicket.missing("keyboard-stroke") }
        let stroke = queue.removeFirst(); planned[keyCode] = queue
        lock.unlock()
        _ = try DriverGate.post(intent, ticket, belief: belief, stroke: stroke)
        lock.lock(); defer { lock.unlock() }
        outstanding.insert(ObjectIdentifier(stroke))
        if Self.modifier(keyCode) != nil { heldModifiers[keyCode] = stroke }
    }
    // An up or a modifier release: its own down's stroke. `released` counts only a release the bank posted; a stroke
    // that was never posted, or that Stop already spent, returns `.absent` (Astra r1 #4, r2 Q5).
    private var releaseCount = 0
    var released: Int { lock.lock(); defer { lock.unlock() }; return releaseCount }
    func release(_ stroke: DriverGateKeyboardStroke?, keyCode: Int) throws {
        guard let stroke = stroke else { return }
        let result = try DriverGate.unhold(stroke)
        lock.lock(); defer { lock.unlock() }
        outstanding.remove(ObjectIdentifier(stroke))
        if heldModifiers[keyCode] === stroke { heldModifiers.removeValue(forKey: keyCode) }
        if result == .posted { releaseCount += 1 }
    }
}

final class DriverKeyboard {
    typealias Send = (Int32) throws -> Void
    typealias Guard = (DriverRequest, DriverCore) throws -> Void
    typealias IntervalGuards = (DriverRequest, DriverCore) throws -> (check: () throws -> Void, identity: () throws -> Void)
    static let order = ["control", "alt", "shift", "meta"]
    static let modifiers: [String: (Int, UInt64)] = [
        "control": (59, 0x40000), "alt": (58, 0x80000),
        "shift": (56, 0x20000), "meta": (55, 0x100000)]
    static let modifierAliases = [
        "ctrl": "control", "control_l": "control", "control_r": "control", "ctrl_l": "control", "ctrl_r": "control",
        "option": "alt", "alt_l": "alt", "alt_r": "alt", "option_l": "alt", "option_r": "alt",
        "shift_l": "shift", "shift_r": "shift", "super": "meta", "command": "meta", "cmd": "meta",
        "super_l": "meta", "super_r": "meta", "meta_l": "meta", "meta_r": "meta"]
    static let named: [String: Int] = [
        "Return": 36, "Tab": 48, "Space": 49, "BackSpace": 51, "Escape": 53, "Delete": 117,
        "Home": 115, "End": 119, "PageUp": 116, "PageDown": 121, "Left": 123, "Right": 124, "Down": 125, "Up": 126,
        "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96, "F6": 97, "F7": 98, "F8": 100, "F9": 101,
        "F10": 109, "F11": 103, "F12": 111, "F13": 105, "F14": 107, "F15": 113, "F16": 106, "F17": 64, "F18": 79, "F19": 80, "F20": 90,
        "KP_Enter": 76, "KP_Add": 69, "KP_Subtract": 78, "KP_Multiply": 67, "KP_Divide": 75, "KP_Decimal": 65,
        "KP_Equal": 81, "KP_0": 82, "KP_1": 83, "KP_2": 84, "KP_3": 85, "KP_4": 86, "KP_5": 87, "KP_6": 88, "KP_7": 89, "KP_8": 91, "KP_9": 92]
    static let keyAliases = [
        "enter": "Return", "esc": "Escape", "space": "Space", "backspace": "BackSpace", "del": "Delete",
        "page_up": "PageUp", "prior": "PageUp", "page_down": "PageDown", "next": "PageDown",
        "plus": "+", "minus": "-", "equal": "=", "comma": ",", "period": ".", "slash": "/", "backslash": "\\",
        "semicolon": ";", "apostrophe": "'", "quotedbl": "\"", "grave": "`", "asciitilde": "~",
        "bracketleft": "[", "bracketright": "]", "braceleft": "{", "braceright": "}",
        "exclam": "!", "at": "@", "numbersign": "#", "dollar": "$", "percent": "%", "asciicircum": "^",
        "ampersand": "&", "asterisk": "*", "parenleft": "(", "parenright": ")", "underscore": "_",
        "colon": ":", "less": "<", "greater": ">", "question": "?", "bar": "|"]

    struct Arguments {
        var key: String? = nil
        var keys: [String] = []
        var text: String? = nil
        var state: String? = nil
    }
    static func sorted(_ keys: [String]) -> [String] { order.filter { keys.contains($0) } }
    static func flags(_ keys: [String]) -> UInt64 { keys.reduce(0) { $0 | modifiers[$1]!.1 } }
    static func validText(_ value: Any?) throws -> String {
        guard let text = value as? String, text.utf16.count <= 16384,
              !text.unicodeScalars.contains(where: { $0.value < 32 && ![10, 13].contains($0.value) || $0.value == 127 }) else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams) }
        return text
    }
    static func parse(_ method: String, _ args: [Any]) throws -> Arguments {
        guard args.count == 1 else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams2) }
        if method == "typeText" { return Arguments(text: try validText(args[0])) }
        if method == "modifiers" {
            guard let value = args[0] as? DriverObject, Set(value.keys) == Set(["keys", "state"]),
                  let keys = value["keys"] as? [String], !keys.isEmpty, keys.count <= 4,
                  Set(keys).count == keys.count, keys.allSatisfy({ order.contains($0) }),
                  let state = value["state"] as? String, ["down", "up"].contains(state) else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams3) }
            return Arguments(keys: sorted(keys), state: state)
        }
        guard method == "pressKey", let chord = args[0] as? String, !chord.isEmpty, chord.utf16.count <= 256,
              !chord.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) || $0.value < 32 || $0.value == 127 }) else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams4) }
        var result = Arguments()
        for part in chord.components(separatedBy: "+") {
            guard !part.isEmpty, result.key == nil else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams5) }
            let lower = part.lowercased()
            if let mod = modifierAliases[lower] ?? (order.contains(lower) ? lower : nil) {
                guard !result.keys.contains(mod) else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams6) }
                result.keys.append(mod)
            } else {
                let key = keyAliases[lower] ?? named.keys.first(where: { $0.lowercased() == lower }) ?? part
                guard named[key] != nil || key.unicodeScalars.count == 1 else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams7) }
                result.key = key
            }
        }
        result.keys = sorted(result.keys)
        return result
    }
    static func mapping(_ key: String, _ layout: [String: DriverKeyboardMapping]) throws -> DriverKeyboardMapping {
        if let code = named[key] { return DriverKeyboardMapping(keyCode: code, modifiers: []) }
        guard let map = layout[key], (0...127).contains(map.keyCode),
              map.modifiers.allSatisfy({ ["shift", "alt"].contains($0) }), Set(map.modifiers).count == map.modifiers.count else { throw DriverKeyboardIssue("KEY_UNMAPPABLE") }
        return map
    }
    func closedSelectLetter(_ first: String) -> String? {
        let key = first.lowercased()
        guard key.unicodeScalars.count == 1, key.unicodeScalars.allSatisfy(CharacterSet.letters.contains),
              let map = try? Self.mapping(key, layout()), map.modifiers.isEmpty else { return nil }
        return key
    }
    static func stroke(_ code: Int?, _ keys: [String], unicode: String? = nil,
                       strategy: String = "flags-changed", held: [String] = []) -> [DriverKeyboardEvent] {
        let added = sorted(keys).filter { !held.contains($0) }
        let all = sorted(keys + held)
        var result = [DriverKeyboardEvent](), active = held
        if strategy != "flags-only" {
            for key in added {
                active.append(key)
                result.append(DriverKeyboardEvent(type: strategy == "key-events" ? "keyDown" : "flagsChanged", keyCode: modifiers[key]!.0, flags: flags(active)))
            }
        }
        if let code = code {
            result.append(DriverKeyboardEvent(type: "keyDown", keyCode: code, flags: flags(all), unicode: unicode))
            result.append(DriverKeyboardEvent(type: "keyUp", keyCode: code, flags: flags(all), unicode: unicode))
        }
        if strategy != "flags-only" {
            for key in added.reversed() {
                active.removeAll { $0 == key }
                result.append(DriverKeyboardEvent(type: strategy == "key-events" ? "keyUp" : "flagsChanged", keyCode: modifiers[key]!.0, flags: flags(active)))
            }
        }
        return result
    }
    static func plan(_ method: String, _ args: Arguments, layout: [String: DriverKeyboardMapping],
                     strategy: String, held: [String]) throws -> [DriverKeyboardEvent] {
        guard ["flags-changed", "flags-only", "key-events"].contains(strategy) else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams8) }
        if method == "pressKey" {
            guard let key = args.key else { return stroke(nil, args.keys, held: held) }
            let map = try mapping(key, layout)
            return stroke(map.keyCode, sorted(args.keys + map.modifiers), strategy: strategy, held: held)
        }
        if method == "modifiers" {
            var active = held, out = [DriverKeyboardEvent]()
            let keys = args.state == "up" ? Array(args.keys.reversed()) : args.keys
            for key in keys {
                if args.state == "down" && !active.contains(key) { active.append(key) }
                else if args.state == "up" && active.contains(key) { active.removeAll { $0 == key } }
                else { continue }
                out.append(DriverKeyboardEvent(type: "flagsChanged", keyCode: modifiers[key]!.0, flags: flags(active)))
            }
            return out
        }
        guard held.isEmpty else { throw DriverKeyboardIssue("MODIFIERS_HELD") }
        var result = [DriverKeyboardEvent](), chunk = ""
        func flush() {
            if !chunk.isEmpty { result += stroke(0, [], unicode: chunk); chunk = "" }
        }
        // One grapheme is one input unit. Refuse an oversized cluster
        // before preparing any events.
        for character in args.text! {
            let char = String(character)
            guard char.utf16.count <= 32 else { throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported) }
            let map: DriverKeyboardMapping?
            if char == "\n" || char == "\r" || char == "\r\n" { map = DriverKeyboardMapping(keyCode: 36, modifiers: []) }
            // Printable text may use the layout, but only the characters classified as activation may post those keys.
            else if let key = layout[char], ![36, 76].contains(key.keyCode), key.keyCode != 49 || char == " " {
                map = try mapping(char, layout)
            } else { map = nil }
            if let map = map { flush(); result += stroke(map.keyCode, sorted(map.modifiers), unicode: char) }
            else { chunk = char; flush() }
        }
        flush()
        return result
    }
    private let layout: () throws -> [String: DriverKeyboardMapping]
    private let makeEvent: (DriverKeyboardEvent) throws -> Send
    private let ladder: () -> String?
    private let beforeInput: Guard
    private let intervalGuards: IntervalGuards?
    private let pause: () -> Void
    private let nativeTransport: Bool
    private let focus: DriverFocusBelief?
    private let hasTextSnapshotAdapter: Bool
    private let textSnapshot: (Int32, String, Double, Bool, CFTypeRef?) throws -> DriverTextSnapshot
    private let responderCache: DriverKeyboardResponderCache
    private var shortcutText: String?
    private var held: [String] = []
    private var heldBinding: String? = nil
    private var heldRelease: (() throws -> Void)?
    private var inputRelease: DriverInputRelease?
    let gateEdge: DriverKeyboardGateEdge
    func releaseHeld() throws {
        guard !held.isEmpty else { heldRelease = nil; return }
        defer { held = []; heldBinding = nil; heldRelease = nil; inputRelease?.clear("keyboard") }
        try heldRelease?()
    }
    init(layout: @escaping () throws -> [String: DriverKeyboardMapping] = DriverKeyboard.systemLayout,
         makeEvent: ((DriverKeyboardEvent) throws -> Send)? = nil,
         ladder: @escaping () -> String? = { "flags-changed" },
         pause: @escaping () -> Void = { Thread.sleep(forTimeInterval: 0.001) },
         focus: DriverFocusBelief? = nil,
         textSnapshot: ((Int32, String, Double, Bool, CFTypeRef?) throws -> DriverTextSnapshot)? = nil,
         intervalGuards: IntervalGuards? = nil,
         targetSnapshot: ((Int32, String, Double, CFTypeRef?, DriverKeyboardTarget?) throws -> DriverKeyboardTarget)? = nil,
         responderCache: DriverKeyboardResponderCache = DriverKeyboardResponderCache(),
         beforeInput: @escaping Guard) {
        self.layout = layout; self.ladder = ladder; nativeTransport = makeEvent == nil
        let edge = DriverKeyboardGateEdge(active: makeEvent == nil)
        gateEdge = edge
        if let makeEvent = makeEvent { self.makeEvent = makeEvent }
        else {
            // D62 batch A: production downs post through the gate at their route site with a typed operand. A planned
            // Send only ever releases a Hold; a down reaching it refuses with nothing sent.
            // Construction is still checked for every planned event before the first post, as on the base: the plan
            // fails before any input when an event cannot be built (Astra r1 #3; the gate builds its own at dispatch).
            var source: CGEventSource?
            self.makeEvent = { spec in
                if source == nil { source = CGEventSource(stateID: .privateState) }
                guard let source = source else { throw DriverKeyboardIssue("EVENT_CREATE_FAILED") }
                _ = try DriverKeyboard.systemCGEvent(spec, source: source)
                // A planned down creates its stroke now; an up binds to its down's stroke now, at plan time.
                let stroke = edge.plan(spec)
                return { _ in
                    guard !DriverKeyboardGateEdge.isDown(spec) else { throw DriverInputTicket.missing("keyboard-down-outside-gate") }
                    try edge.release(stroke, keyCode: spec.keyCode)
                }
            }
        }
        self.beforeInput = beforeInput; self.pause = pause
        let cache = responderCache
        self.responderCache = cache
        self.intervalGuards = intervalGuards
        self.focus = focus ?? (makeEvent == nil ? DriverFocusBelief() : nil)
        hasTextSnapshotAdapter = textSnapshot != nil
        self.textSnapshot = textSnapshot ?? {
            try DriverKeyboard.sampleTextSnapshot($0, $1, $2, $3, root: $4, access: .system, cache: cache)
        }
    }
    // Translate each keyboard fault with its real delivery disposition.
    func register(in runtime: DriverRuntime, fault: @escaping (DriverKeyboardFault) -> Error) {
        inputRelease = runtime.inputRelease
        runtime.releaseHeldInput = { [self] in try releaseHeld() }
        for method in ["pressKey", "typeText", "modifiers"] {
            runtime.registerAction(method: method, handler: { [self] request, core in
                do { return try handle(request, core: core) }
                catch let failure as DriverKeyboardFault { throw fault(failure) }
            }, afterObservation: { [self] request, core, observed in
                do { return try completeObservation(request, core: core, observed: observed) }
                catch let failure as DriverKeyboardFault { throw fault(failure) }
            })
        }
    }
    private struct Pending {
        let event: DriverKeyboardEvent
        let modifier: String?
    }
    private static func update(_ pending: inout [Pending], _ spec: DriverKeyboardEvent) {
        let mod = order.first { modifiers[$0]!.0 == spec.keyCode }
        let down = spec.type == "keyDown" || spec.type == "flagsChanged" && mod != nil && spec.flags & modifiers[mod!]!.1 != 0
        if down {
            if !pending.contains(where: { $0.event.keyCode == spec.keyCode }) { pending.append(Pending(event: spec, modifier: mod)) }
        } else { pending.removeAll { $0.event.keyCode == spec.keyCode } }
    }
    private static func releases(_ pending: [Pending], preserving flags: UInt64 = 0, stop: Bool = false) -> [DriverKeyboardEvent] {
        var active = pending.compactMap { $0.modifier }, out = [DriverKeyboardEvent]()
        for key in pending.reversed() {
            if let mod = key.modifier { active.removeAll { $0 == mod } }
            let release = DriverKeyboardEvent(type: key.event.type == "flagsChanged" ? "flagsChanged" : "keyUp",
                keyCode: key.event.keyCode, flags: flags | Self.flags(active), unicode: key.event.unicode)
            out.append(release)
            if stop && release.type == "flagsChanged" {
                out.append(DriverKeyboardEvent(type: "keyUp", keyCode: release.keyCode, flags: release.flags, unicode: release.unicode))
            }
        }
        return out
    }
    func handle(_ request: DriverRequest, core: DriverCore, select: DriverClosedSelectKeys? = nil) throws -> DriverObject {
        let sendTrace = request.params["openLocation"] != nil ? DriverKeySendTrace() : nil
        var tracePhase: DriverKeySendTrace.Phase?
        gateEdge.enterCall(); defer { gateEdge.leaveCall() }
        shortcutText = nil
        let fullLaunchAdmission = request.launchAdmission
        defer { request.launchAdmission = fullLaunchAdmission }
        responderCache.resetCall()
        request.keyboardResponderCache = responderCache
        defer { request.keyboardResponderCache = nil; responderCache.resetCall() }
        var sent = 0, keysDelivered = 0, uncertain = false, cleanupComplete = true
        var releaseFailed = false
        var charactersDelivered: Int? = request.operation == "typeText" ? 0 : nil
        var maxFakeActiveMs = 0.0
        var focusChanged = false, focusRestored = false
        let focusedNamedElement = false
        var beliefRecovery: ((String) -> Void)?
        var cleanup = [Send](), stopCleanup = [Send](), pid: Int32 = 0
        var textInputEpoch: (person: UInt64, tap: UInt64?)?
        let textDivergence = request.operation == "typeText" ? DriverTextDivergence(personInput: { drain in
            core.person.textInputSince(textInputEpoch, pid: Int(pid), drain: drain) == true
        }, strict: { [weak request] in request?.personWatch?.strictMode == true || core.person.strictMode(Int(pid)).on },
        source: { core.person.textStopSource(textInputEpoch, pid: Int(pid), drain: $0) },
        observedTapInput: { core.person.textTapObserved(since: textInputEpoch?.tap) }, hasEpoch: { textInputEpoch != nil }) : nil
        defer {
            if let text = textDivergence {
                if let focus = focus { text.emitDiagnostics(call: request.id, delivered: charactersDelivered ?? 0, trace: focus.trace) }
            }
        }

        // Shortcut key checks retain their independent input epoch.
        let inheritedHeld = held, inheritedBinding = heldBinding
        var survivingHeld = inheritedHeld
        var survivingRelease = [Send]()
        var unwound = false
        func unwind(stop: Bool = false) {
            let stop = stop || request.inputRelease?.revoked == true
            guard !unwound else { return }; unwound = true
            // Cleanup uses only the original process identity. A recycled PID
            // never receives key ups intended for the dead process.
            if sent > 0 || uncertain {
                if let start = request.params["processStart"] as? String, core.inventory.knownProcessStart(pid) == start {
                    let release = {
                        for release in (stop ? stopCleanup : cleanup) {
                            do {
                                let before = self.gateEdge.released
                                try release(pid)
                                if !self.gateEdge.active || self.gateEdge.released != before { request.recordBrowserPost(); sent += 1 }
                            } catch { cleanupComplete = false }
                        }
                    }
                    if let registry = request.inputRelease { do { try registry.unwind("keyboard", release) } catch { cleanupComplete = false } }
                    else { release() }
                } else { cleanupComplete = (stop ? stopCleanup : cleanup).isEmpty }
                if cleanupComplete { request.inputRelease?.clear("keyboard") }
                held = stop ? [] : survivingHeld; heldBinding = held.isEmpty ? nil : inheritedBinding
                if stop { heldRelease = nil }
                else if !held.isEmpty {
                    let retained = survivingRelease, originalPid = pid
                    heldRelease = {
                        guard let start = request.params["processStart"] as? String else { throw request.invalidParams("processStart") }
                        try core.inventory.checkProcess(originalPid, start: start)
                        var failure: Error?
                        for send in retained { do { try send(originalPid) } catch { failure = failure ?? error } }
                        if let failure = failure { throw failure }
                    }
                    if let release = heldRelease {
                        do { try request.inputRelease?.retain("keyboard", release: release) } catch { cleanupComplete = false }
                    }
                } else { heldRelease = nil }
            }
        }
        do {
            let openStage = gateEdge.active && request.params["openStep"] != nil && ["pressKey", "typeText"].contains(request.operation)
            let openLocation = request.params["openLocation"] != nil
            try request.keys(["windowId", "processStart", "args"], optional: Set(["readId", "personToken", "keyboardReadId", "keyboardCompletion", "keyboardCommand"])
                .union(request.operation == "typeText" ? ["textCell"] : []).union(openStage ? ["openStep"] : [])
                .union(request.operation == "pressKey" ? ["openLocation"] : []))
            guard let raw = request.params["args"] as? [Any] else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams9) }
            let args = try Self.parse(request.operation, raw)
            if nativeTransport && core.inventory.fixture != nil { throw DriverKeyboardIssue("KEYBOARD_FIXTURE_REQUIRES_FAKE") }
            let strategy = ladder() ?? "flags-changed"
            guard ["flags-changed", "flags-only", "key-events"].contains(strategy) else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams10) }
            guard let windowId = request.params["windowId"] as? String, let start = request.params["processStart"] as? String,
                  request.params["personToken"] == nil || request.params["personToken"] is String else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams11) }
            if !held.isEmpty && heldBinding != start { throw DriverKeyboardIssue("MODIFIER_BINDING_CHANGED") }
            let bound = try core.boundWindow(request.params, request: request)
            if openLocation {
                guard gateEdge.active, !openStage, held.isEmpty, request.ownSheet == nil,
                      let token = request.params["openLocation"] as? String, UUID(uuidString: token) != nil,
                      Self.fixedBrowserCommand(raw as? [String], bundle: bound.window["bundleId"] as? String) else {
                    throw request.invalidParams("args")
                }
            }
            request.actionEvent?.prepare(window: bound.window)
            let map = core.maps[windowId]
            textInputEpoch = map?.textInputEpoch
            guard let value = driverInteger(bound.window["pid"]), value > 0, value <= Int(Int32.max) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .keyboardIdentityUnverified) }
            pid = Int32(value)
            var beliefRecorded = false
            beliefRecovery = { state in
                if state == "begin" { beliefRecorded = true }
                guard beliefRecorded else { return }
                driverBeliefRecovery(state, pid: value, start: start, windowID: windowId,
                                     ownedActivationRequired: self.focus?.providers.gated == true)
                if state == "cleared" { beliefRecorded = false }
            }
            if (request.operation == "typeText" || select != nil) && !held.isEmpty { throw DriverKeyboardIssue("MODIFIERS_HELD") }
            var pending = held.map { Pending(event: DriverKeyboardEvent(type: "flagsChanged", keyCode: Self.modifiers[$0]!.0, flags: Self.flags(held)), modifier: $0) }
            // Cleanup owns only downs attempted by this call. Earlier holds
            // survive a refusal and are released only by an explicit up call.
            cleanup = []
            try beforeInput(request, core)
            let needsLayout = request.operation == "typeText" && !(args.text?.isEmpty ?? true) || request.operation == "pressKey" && args.key != nil && Self.named[args.key!] == nil
            var currentLayout = try needsLayout ? layout() : [:]
            if driverBoolean(bound.window["onScreen"]) == false {
                // Let the existing Unicode path type capitals without a Shift hold.
                guard held.isEmpty else { throw DriverKeyboardIssue("MODIFIERS_HELD") }
                if request.operation == "typeText" { currentLayout = currentLayout.filter { $0.value.modifiers.isEmpty } }
            }
            let specs = try Self.plan(request.operation, args, layout: currentLayout, strategy: strategy, held: held)
            let menuMatch: DriverKeyboardMenuMatch?
            if openLocation {
                menuMatch = try core.keyboardOpenCommandMatch(args, layout: currentLayout, bound: bound, pid: pid, request: request)
            } else if request.operation == "pressKey", !args.keys.isEmpty {
                menuMatch = try core.keyboardMenuEquivalent(args, layout: currentLayout, bound: bound, pid: pid, request: request)
            } else { menuMatch = nil }
            let appCommand = menuMatch != nil
            func observedOutcome(_ result: DriverObject) -> DriverObject {
                var result = result
                if let sendTrace { result["keySendPhases"] = sendTrace.receipt }
                result["keysDelivered"] = keysDelivered
                if let match = menuMatch { result["ownMenuTitle"] = match.title; result["appCommand"] = true }
                return result
            }
            // A layout change may turn the previously unmodified letter into a chord.
            if select?.sequenced == true, specs.count != 2 || specs.contains(where: { $0.flags != 0 }) {
                throw DriverKeyboardIssue("KEY_UNMAPPABLE")
            }
            try Self.refuseClipboardKeys(specs, layout: currentLayout)
            try request.check()
            if !appCommand, request.operation == "pressKey", args.key != nil {
                shortcutText = map?.text
            }
            var prefixes = [[Send]](), stopPrefixes = [[Send]](), posts = [Send]()
            // Prepare both ordinary events and every possible unwind before input.
            // An allocation failure therefore never leaves a half-built chord down.
            prefixes.append(cleanup)
            stopPrefixes.append(try Self.releases(pending, stop: true).map(makeEvent))
            var callPending = [Pending](), plannedHeld = inheritedHeld
            var inheritedPrefixes = [inheritedHeld], heldPrefixes = [[Send]]()
            heldPrefixes.append(try Self.releases(pending, stop: true).map(makeEvent))
            func prepare(_ spec: DriverKeyboardEvent) throws {
                try request.check()
                posts.append(try makeEvent(spec)); Self.update(&pending, spec)
                let inheritedCode = inheritedHeld.contains { Self.modifiers[$0]!.0 == spec.keyCode }
                if !inheritedCode { Self.update(&callPending, spec) }
                else if spec.type == "keyUp" || spec.type == "flagsChanged" && !inheritedHeld.contains(where: { Self.modifiers[$0]!.0 == spec.keyCode && spec.flags & Self.modifiers[$0]!.1 != 0 }) {
                    plannedHeld.removeAll { Self.modifiers[$0]!.0 == spec.keyCode }
                }
                inheritedPrefixes.append(plannedHeld)
                let remainingHeld = plannedHeld.map { Pending(event: DriverKeyboardEvent(type: "flagsChanged", keyCode: Self.modifiers[$0]!.0, flags: Self.flags(plannedHeld)), modifier: $0) }
                heldPrefixes.append(try Self.releases(remainingHeld, stop: true).map(makeEvent))
                prefixes.append(try Self.releases(callPending, preserving: Self.flags(plannedHeld)).map(makeEvent))
                stopPrefixes.append(try Self.releases(pending, stop: true).map(makeEvent))
            }
            for spec in specs { try prepare(spec) }; cleanup = prefixes[0]; stopCleanup = stopPrefixes[0]; survivingRelease = heldPrefixes[0]
            // A select key's whole permitted sequence was reserved by the original click (closedSelect).
            if gateEdge.active, select == nil { try DriverKeyboardGateEdge.reserve(specs, for: request) }
            let originalPid = pid
            // A release may only ask whether this is still the same process. Stop cancels the request before it releases, so
            // the interval's own identity check, which asks the request first, would refuse every release Stop needs.
            let releaseIdentity: () throws -> Void = { try core.inventory.checkProcess(originalPid, start: start) }
            var identity = releaseIdentity
            var check = { [self] in try request.check(); try beforeInput(request, core); try request.check() }
            var next = 0
            // Only fake-active guards feed post costs. Keep measured transport,
            // pacing and cleanup costs across the call's intervals.
            var largestGuardMs = 0.0, largestPostMs = 0.0, largestPauseMs = 4.0, largestCleanupMs = 20.0
            var intervalCount = 0
            var intervalProjection: DriverObject = [:]
            func dispatch(_ guardInput: () throws -> Void, _ fakeActiveMs: () -> Double = { 0 }) throws -> DriverObject {
                let intervalFirst = next
                func guarded() throws {
                    let began = fakeActiveMs()
                    defer { largestGuardMs = max(largestGuardMs, fakeActiveMs() - began) }
                    try guardInput()
                    try request.check()
                }
                do {
                    // Activation can return before the app handles it. Leave 180 ms of the 400 ms
                    // interval for the posts, guards, menu hold and release. An answer is optional.
                    let activeMs = fakeActiveMs()
                    let activatingChord = activeMs > 0 && request.operation == "pressKey"
                    if let focus, activatingChord {
                        let until = focus.providers.now() + min((220 - activeMs) / 1000, request.remaining - 0.5)
                        for _ in 0..<110 {
                            try guarded()
                            // A person pause gave up this activation. Leave the unsent chord
                            // for the outer loop to sample the foreground and activate anew.
                            if next == 0 && !request.focusBeliefActive { return [:] }
                            let left = until - focus.providers.now()
                            if left <= 0 || (try? focus.providers.belief(pid, min(left, 0.005))) == true { break }
                            let pause = until - focus.providers.now()
                            if pause <= 0 { break }
                            focus.providers.pause(min(pause, 0.002))
                        }
                    }
                    while next < posts.count {
                        if request.operation == "typeText", cleanup.isEmpty {
                            let strokeEnd = (next..<posts.count).first { prefixes[$0 + 1].isEmpty } ?? (posts.count - 1)
                            let postCount = strokeEnd - next + 1
                            let pauses = specs[next...strokeEnd].filter { $0.type == "keyUp" }.count
                            let estimatedKeyMs = Double(postCount) * (largestGuardMs + largestPostMs) + Double(pauses) * largestPauseMs
                            let projectedMs = fakeActiveMs() + estimatedKeyMs + largestGuardMs + largestCleanupMs
                            let yieldInterval = fakeActiveMs() > 0 && (fakeActiveMs() >= 200 || projectedMs >= 400)
                            intervalProjection = ["estimatedKeyMs": estimatedKeyMs, "projectedMs": projectedMs,
                                "cleanupReserveMs": largestCleanupMs, "finalGuardMs": largestGuardMs,
                                "strokePosts": postCount, "yielded": yieldInterval]
                            if yieldInterval && next != intervalFirst { break }
                        }
                        let index = next, keyEvent = posts[index]
                        let modifier = Self.modifiers.values.contains(where: { $0.0 == specs[index].keyCode })
                        let keyDown = specs[index].type == "keyDown" && !modifier
                        let down = DriverKeyboardGateEdge.isDown(specs[index])
                        tracePhase = modifier ? (down ? .modifierDown : .modifierUp) : (down ? .keyDown : .keyUp)
                        let releasedBefore = gateEdge.released
                        try guarded()
                        if cleanup.isEmpty { try request.beginPersonUnit() }
                        // The last guard or beginPersonUnit can pause after the app answered.
                        if next == 0 && activatingChord && !request.focusBeliefActive {
                            request.inputRelease?.endUnit()
                            tracePhase = nil
                            return [:]
                        }
                        let postStarted = fakeActiveMs()
                        if gateEdge.active && request.inputAdmitted {
                            try request.checkRepeatedKeyAdmission()
                        } else {
                            try request.admitInput()
                        }
                        var gateDown: (intent: Intent, ticket: DriverGateTicket)?
                        if gateEdge.active, DriverKeyboardGateEdge.isDown(specs[index]) {
                            if select != nil {
                                gateDown = (.selectKey(.init(planned: specs[index])), try request.requireGateTicket())
                            } else {
                                gateDown = (DriverKeyboardGateEdge.intent(specs[index], receiver: .unsampled), try request.requireGateTicket())
                            }
                        }
                        // Until the gate claims this down, its planned up must not
                        // spend the ready stroke. The gate bank owns any posted down
                        // under the same release lock, including the gap before retain.
                        let typingDown = request.operation == "typeText" && gateDown != nil
                        let release = typingDown ? stopPrefixes[index] : stopPrefixes[index] + stopPrefixes[index + 1]
                        let releaseInput = {
                            if !openStage { try releaseIdentity() }
                            var failure: Error?
                            for send in release { do { try send(originalPid) } catch { failure = failure ?? error } }
                            if let failure = failure { throw failure }
                        }
                        let send = {
                            // A refused registry post owns no new down or release.
                            cleanup = prefixes[index + 1]; survivingHeld = inheritedPrefixes[index + 1]; survivingRelease = heldPrefixes[index + 1]; stopCleanup = stopPrefixes[index + 1]; uncertain = true
                            do {
                                if gateDown == nil {
                                    try keyEvent(originalPid)
                                    request.recordBrowserPost()
                                }
                            }
                            catch {
                                // A failed up keeps its release owned until unwind confirms cleanup.
                                if specs[index].type == "keyUp" || stopPrefixes[index + 1].count < stopPrefixes[index].count {
                                    releaseFailed = true
                                    cleanup = prefixes[index]; stopCleanup = stopPrefixes[index]
                                    survivingHeld = inheritedPrefixes[index]; survivingRelease = heldPrefixes[index]
                                }
                                throw error
                            }
                        }
                        // The gated down, after the legacy dispatch and outside its lock. The select proof and the
                        // focus interval are renewed nearest the gate's reads. A refused or failed gate call sent
                        // nothing and holds nothing, so the route returns to its state before this down (Astra r1 #4).
                        func sendGateDown(_ gateDown: (intent: Intent, ticket: DriverGateTicket)) throws {
                            do {
                                try gateEdge.send(gateDown.intent, keyCode: specs[index].keyCode, ticket: gateDown.ticket, belief: nil)
                            } catch {
                                cleanup = prefixes[index]; stopCleanup = stopPrefixes[index]
                                survivingHeld = inheritedPrefixes[index]; survivingRelease = heldPrefixes[index]; uncertain = false
                                // The dispatch's registered release (earlier held keys plus this down's up, which has
                                // no Hold and sends nothing) stays; it is only withdrawn when nothing else is held. No
                                // earlier release is reinstalled, so a lane Stop or person yield released stays released.
                                if stopPrefixes[index].isEmpty { request.inputRelease?.clear("keyboard") }
                                throw error
                            }
                            request.recordBrowserPost()
                        }
                        if let registry = request.inputRelease {
                            let retained = stopPrefixes[index + 1]
                            if openStage, let gateDown {
                                try registry.prepareGatedKeyboardDown(release: releaseInput)
                                try send()
                                try sendGateDown(gateDown)
                            } else if openStage {
                                try registry.runGatedKeyboardRelease(finishing: retained.isEmpty, send)
                            } else {
                                do {
                                    try registry.runLegacyDispatch("keyboard", release: releaseInput, finishing: retained.isEmpty, send)
                                } catch let fault as DriverFault where typingDown && cleanup.isEmpty && !uncertain &&
                                    fault.code == "PERSON_TOOK_OVER" && request.gatePersonHistory?.verdict != .takenOver {
                                    // A touch between beginUnit and the registry's first
                                    // check. No send ran and the plan still owns this down.
                                    guard let watch = request.personWatch else { throw fault }
                                    watch.touch()
                                    registry.preparePersonWait()
                                    try request.resumePersonInput()
                                    continue
                                }
                                if let gateDown { try sendGateDown(gateDown) }
                            }
                            if retained.isEmpty { registry.clear("keyboard") }
                            else {
                                try registry.retain("keyboard") {
                                    if !openStage { try releaseIdentity() }
                                    var failure: Error?
                                    for send in retained { do { try send(originalPid) } catch { failure = failure ?? error } }
                                    if let failure = failure { throw failure }
                                }
                            }
                        } else {
                            try send()
                            if let gateDown = gateDown { try sendGateDown(gateDown) }
                        }
                        if let tracePhase {
                            let posted = gateDown != nil || !gateEdge.active || gateEdge.released > releasedBefore
                            sendTrace?.record(tracePhase, posted ? .posted : .refused)
                        }
                        tracePhase = nil
                        largestPostMs = max(largestPostMs, fakeActiveMs() - postStarted)
                        uncertain = false; sent += 1; next += 1
                        if cleanup.isEmpty {
                            if request.operation == "typeText" {
                                let start = (0...index).reversed().first { specs[$0].type == "keyDown" }
                                if let start = start { request.deliveredCharacter(specs[start].unicode ?? "") }
                            }
                            request.inputRelease?.endUnit()
                            // Refresh identity even when AX gave no notification.
                        }
                        if keyDown {
                            keysDelivered += 1
                            select?.didPostKey()
                            responderCache.typed = request.operation == "typeText"
                        }
                        if request.operation == "typeText" {
                            if specs[index].type == "keyDown" {
                                charactersDelivered! += specs[index].unicode?.unicodeScalars.count ?? 0
                            }
                            // Pace the address in eight-character bursts. Every
                            // down still takes the ordinary guard and gate.
                            if specs[index].type == "keyUp" && (!request.addressBurst || keysDelivered % 8 == 0) {
                                let began = fakeActiveMs(); pause()
                                largestPauseMs = max(largestPauseMs, fakeActiveMs() - began)
                            }
                        }
                        // The next typing guard covers admission and outcome. Yield and end have a final guard.
                        if request.operation != "typeText" { try guarded() }
                    }
                    // A web page can get a Command key before the app's menu does, and the menu runs its command only while the
                    // app still believes it is active. Safari's Select All took 24 to 50 ms (2026-12-25). Select All gets up
                    // to 400 ms while the focused field has text and shows no selection.
                    if let focus, fakeActiveMs() > 0, !openLocation, specs.contains(where: { $0.flags & 0x100000 != 0 }) {
                        let began = focus.providers.now(), selectAll = args.key?.lowercased() == "a" && Self.textEditingChord(args, layout: currentLayout)
                        func unselected() -> Bool {
                            guard selectAll, let field = try? textSnapshot(pid, windowId, 0.1, true, bound.root.ax) else { return false }
                            return field.value?.isEmpty == false && field.selection?.length == 0
                        }
                        for step in 1...40 {
                            focus.providers.pause(0.01); try guarded()
                            if step >= 10, request.remaining < 0.5 || focus.providers.now() - began >= 0.4 || !unselected() { break }
                        }
                    }
                    try guarded()
                    if request.operation == "modifiers" {
                        held = args.state == "down" ? Self.sorted(held + args.keys) : held.filter { !args.keys.contains($0) }
                        heldBinding = held.isEmpty ? nil : start
                        let release = stopCleanup
                        heldRelease = held.isEmpty ? nil : {
                            try releaseIdentity()
                            var failure: Error?
                            for send in release {
                                do { try send(originalPid) } catch { if failure == nil { failure = error } }
                            }
                            if let failure = failure { throw failure }
                        }
                    }
                    request.inputRelease?.endUnit()
                    var result: DriverObject = ["window": bound.window, "delivery": request.keyboardSentNothing(sent) ? "not-sent" : "sent-unverified",
                            "retry": request.keyboardSentNothing(sent) ? "safe" : "read-first", "personTookOver": false, "settled": false, "menuFallbackCount": 0]
                    if let count = charactersDelivered { result["charactersDelivered"] = count }
                    return result
                } catch {
                    request.inputRelease?.endUnit()
                    if request.inputAdmitted { unwind(stop: (error as? DriverFault)?.code == "USER_STOPPED") }
                    throw error
                }
            }
            if let focus = focus, !posts.isEmpty {
                var result: DriverObject = [:]
                repeat {
                    let witnessStarted = focus.providers.now()
                    request.launchAdmission = fullLaunchAdmission
                    try fullLaunchAdmission?()
                    if let intervalGuards = intervalGuards {
                        let guards = try intervalGuards(request, core)
                        check = { try request.check(); try guards.check(); try request.check() }
                        identity = guards.identity
                    }
                    intervalProjection = [:]
                    intervalCount += 1
                    // Plain keys and text stay pid-only. A key equivalent needs
                    // AppKit's activation belief, with the real owner guarded.
                    let needsBelief = !openStage && request.operation == "pressKey" &&
                        specs.contains { $0.flags & (0x100000 | 0x40000) != 0 }
                    do {
                        result = try focus.run(pid: originalPid, background: !needsBelief, realForeground: openLocation, safari: nil,
                                               check: check, identity: identity,
                            cheapCheck: intervalGuards == nil ? nil : check,
                            witnessStarted: !needsBelief && intervalGuards == nil ? nil : witnessStarted,
                            cleanupIdentity: releaseIdentity,
                            launchCheck: { try request.launchAdmission?() }, remaining: { request.remaining },
                            guardCost: { largestGuardMs = max(largestGuardMs, $0) },
                            cleanupCost: { largestCleanupMs = max(largestCleanupMs, $0) },
                            cleanupReserve: { largestCleanupMs / 1000 },
                            cleanupAfterInterval: true, keyInterval: true, retryUnsentChord: true, inputRelease: request.inputRelease,
                            stopRequested: { request.stopRequested },
                            projection: { intervalProjection },
                            willActivate: { beliefRecovery?("begin") },
                            intervalState: { request.focusBeliefActive = $0 },
                            admit: { try request.admitInput() },
                            gateTicket: { try request.requireGateTicket() }, keySendTrace: sendTrace, body: dispatch)
                    } catch { throw error }
                    beliefRecovery?("cleared")
                    maxFakeActiveMs = max(maxFakeActiveMs, result["fakeActiveMs"] as? Double ?? 0)
                    focusChanged = focusChanged || result["focusChanged"] as? Bool == true; focusRestored = focusRestored || result["focusRestored"] as? Bool == true
                } while next < posts.count
                result["fakeActiveMs"] = maxFakeActiveMs
                result["focusChanged"] = focusChanged; result["focusRestored"] = focusRestored
                return observedOutcome(result)
            }
            return observedOutcome(try dispatch({ try check(); try identity() }))
        } catch {
            if let failure = error as? DriverKeyboardFault { throw failure }
            shortcutText = nil
            let focusFailure = error as? DriverFocusFault
            if focusFailure?.beliefCleared == true || focusFailure?.activationCancelled == true { beliefRecovery?("cleared") }
            let cause = focusFailure?.cause ?? error; if let already = cause as? DriverTextAlreadyPresent, focusFailure?.unhealthy != true { return already.receipt(try core.inventory.bound(request.params)) }
            let originalFailure = cause as? DriverFault
            sendTrace?.record(tracePhase ?? .check, uncertain ? .failed : .refused, cause)
            if focusFailure?.focusChanged == true, focusFailure?.unhealthy == false { textDivergence?.receiver = true }
            if textDivergence != nil { unwind(stop: originalFailure?.code == "USER_STOPPED" || cause is DriverPersonPause) }
            let failure = textDivergence?.describeReceiverStop(textDivergence?.classify(originalFailure), core: core, request: request, count: charactersDelivered ?? 0, mayHaveSent: sent > 0 || uncertain) ?? originalFailure
            let textReadFirst = failure?.disposition["step"] as? String ?? ""
            let divergentText = textReadFirst.hasPrefix("text-") && failure?.code == "TARGET_CHANGED" ||
                textDivergence != nil && failure?.code == "PERSON_TOOK_OVER"
            let valueReadback = failure?.disposition["valueReadback"] as? String
            if let pause = cause as? DriverPersonPause { unwind(stop: true); throw pause }
            if !request.inputAdmitted, let failure = failure,
               failure.disposition["reason"] as? String == "clipboard-count-unavailable" {
                throw failure
            }
            unwind(stop: failure?.code == "USER_STOPPED")
            throw DriverKeyboardFault(code: releaseFailed && !cleanupComplete ? "ACTION_UNCONFIRMED" : failure?.code ?? (cause as? DriverKeyboardIssue)?.code ?? "KEYBOARD_INTERNAL",
                delivery: uncertain || !cleanupComplete || (divergentText || valueReadback != nil) && !request.keyboardSentNothing(sent) ? "unknown" : request.keyboardSentNothing(sent) ? "not-sent" : "sent-unverified",
                cleanupComplete: cleanupComplete, unhealthy: !cleanupComplete || (failure?.unhealthy ?? false) || focusFailure?.unhealthy == true,
                focusChanged: focusChanged || driverBoolean(failure?.disposition["focusChanged"]) == true || focusFailure?.focusChanged == true,
                focusRestored: focusRestored || driverBoolean(failure?.disposition["focusRestored"]) == true || focusFailure?.focusRestored == true,
                fakeActiveMs: max(maxFakeActiveMs, focusFailure?.fakeActiveMs ?? 0), charactersDelivered: charactersDelivered,
                personTookOver: driverBoolean(failure?.disposition["personTookOver"]), reason: failure?.disposition["reason"] as? String, message: ["KEY_FOCUS_UNAVAILABLE", "IDENTITY_CHANGED", "TARGET_CHANGED", "AX_UNAVAILABLE"].contains(failure?.code ?? "") ? failure?.message : nil, step: failure?.disposition["step"] as? String,
                focusedNamedElement: focusedNamedElement, refusalOrigin: failure, valueReadback: valueReadback,
                valueNow: failure?.disposition["valueNow"] as? String, keySendPhases: sendTrace?.receipt)
        }
    }
    static func unicodeTextPlan(_ text: String) throws -> [DriverKeyboardEvent] {
        _ = try validText(text)
        guard !text.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\t" || $0 == "\r\n" }) else {
            throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported3)
        }
        var result = [DriverKeyboardEvent]()
        for character in text {
            guard String(character).utf16.count <= 32 else { throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported4) }
            result += stroke(0, [], unicode: String(character))
        }
        return result
    }

    static func sampleTextSnapshot(_ pid: Int32, _ windowID: String, _ budget: Double, _ includeValue: Bool,
                                   root: CFTypeRef?, access: DriverTextAccess,
                                   cache: DriverKeyboardResponderCache? = nil, exactField: CFTypeRef? = nil) throws -> DriverTextSnapshot {
        let until = ProcessInfo.processInfo.systemUptime + budget
        do { return try readTextSnapshot(pid, windowID, budget, includeValue, root: root, access: access, cache: cache, exactField: exactField) }
        catch let fault as DriverFault where fault.code == "AX_UNAVAILABLE" {
            let left = until - ProcessInfo.processInfo.systemUptime
            guard left > 0 else { throw DriverFault("DEADLINE_EXCEEDED", site: .keyboardDeadlineExceeded) }
            return try readTextSnapshot(pid, windowID, left, includeValue, root: root, access: access, cache: cache, exactField: exactField)
        }
    }
    private static func readTextSnapshot(_ pid: Int32, _ windowID: String, _ budget: Double, _ includeValue: Bool,
                                        root: CFTypeRef?, access: DriverTextAccess,
                                        cache: DriverKeyboardResponderCache?, exactField: CFTypeRef?) throws -> DriverTextSnapshot {
        let until = ProcessInfo.processInfo.systemUptime + budget
        func copy(_ element: CFTypeRef, _ name: String) throws -> CFTypeRef? {
            let remaining = until - ProcessInfo.processInfo.systemUptime
            guard remaining.isFinite, remaining > 0 else { throw DriverFault("DEADLINE_EXCEEDED", site: .keyboardDeadlineExceeded2) }
            return try access.copy(element, name, remaining)
        }
        func element(_ value: CFTypeRef?) throws -> CFTypeRef {
            guard let value = value, access.isElement(value) else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=text-element", site: .keyboardKeyFocusUnavailable6) }
            return value
        }
        guard let root = root else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=text-window", site: .keyboardKeyFocusUnavailable7) }
        let field = try element(exactField ?? DriverKeyboardTarget.focusedResponder(pid, root: root, access: access, cache: cache, copy: copy))
        var current = field, found: CFTypeRef?, fields = [(CFTypeRef, String)]()
        for depth in 0..<66 {
            guard access.pid(current) == pid else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=keyboard-field-pid", site: .keyboardIdentityChanged9) }
            let role = try copy(current, kAXRoleAttribute) as? String
            let subrole = try copy(current, kAXSubroleAttribute) as? String
            guard let role = role else { throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=text-role", site: .keyboardAxUnavailable3) }
            if [role, subrole].contains("AXSecureTextField") { throw DriverFault("SECURE_FIELD", site: .keyboardSecureField2) }
            fields.append((current, role))
            if depth == 0 {
                guard [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role),
                      driverBoolean(try copy(current, kAXEnabledAttribute)) == true else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=text-role", site: .keyboardKeyFocusUnavailable8) }
            }
            if role == kAXWindowRole {
                guard CFEqual(current, root) else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=text-window", site: .keyboardKeyFocusUnavailable9) }
                if let exposed = try copy(current, "AXWindowNumber"), driverInteger(exposed).map({ String($0) == windowID }) != true {
                    throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=text-window", site: .keyboardKeyFocusUnavailable10)
                }
                found = current; break
            }
            current = try element(copy(current, kAXParentAttribute))
        }
        guard let window = found else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=text-ancestry", site: .keyboardKeyFocusUnavailable11) }
        cache?.maskTarget(field, window)
        for (node, role) in fields where !includeValue || !CFEqual(node, field) {
            try DriverKeyboardTarget.refuseMaskedText(node, role: role, copy: copy, cache: cache)
        }
        guard includeValue else { return DriverTextSnapshot(element: field, window: window, value: nil, selection: nil) }
        // Refuse oversized readback before requesting value when a count exists.
        if let count = driverInteger(try copy(field, kAXNumberOfCharactersAttribute)), count > 1_048_576 {
            return DriverTextSnapshot(element: field, window: window, value: nil, selection: nil)
        }
        let value = try copy(field, kAXValueAttribute) as? String
        if fields.first?.1 != "AXTextArea" {
            if cache?.typed != true || cache?.plainMasks.contains(where: { CFEqual($0, field) }) != true {
                try DriverKeyboardTarget.refuseMaskedValue(value)
            }
            if let cache = cache, !cache.plainMasks.contains(where: { CFEqual($0, field) }) { cache.plainMasks.append(field) }
        }
        var selected: NSRange?
        if let raw = try copy(field, kAXSelectedTextRangeAttribute), CFGetTypeID(raw) == AXValueGetTypeID() {
            var range = CFRange()
            guard AXValueGetType(raw as! AXValue) == .cfRange, AXValueGetValue(raw as! AXValue, .cfRange, &range),
                  range.location >= 0, range.length >= 0 else { throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=text-selection", site: .keyboardAxUnavailable4) }
            selected = NSRange(location: range.location, length: range.length)
        }
        let bounded = value.flatMap { $0.utf16.count <= 1_048_576 ? $0 : nil }
        return DriverTextSnapshot(element: field, window: window, value: bounded, selection: selected)
    }

    static func safetyKeyCodes(_ layout: [String: DriverKeyboardMapping], characters: Set<String>, physical: Set<Int>) -> Set<Int> {
        var codes = physical
        for (character, mapping) in layout {
            if (!mapping.modifiers.contains("alt") && characters.contains(character)) ||
                mapping.safetyCharacters.contains(where: { characters.contains($0) }) {
                codes.insert(mapping.keyCode)
            }
        }
        return codes
    }
    static func clipboardKeyCodes(_ layout: [String: DriverKeyboardMapping]) -> Set<Int> {
        safetyKeyCodes(layout, characters: ["c", "C", "x", "X"], physical: [8, 7])
    }
    static let clipboardMenuAttributes = [kAXRoleAttribute, kAXMenuItemCmdCharAttribute,
        kAXMenuItemCmdVirtualKeyAttribute, kAXMenuItemCmdModifiersAttribute, kAXTitleAttribute, kAXDescriptionAttribute]
    static func menuAttributes(_ item: DriverKeyboardMenuItem) -> DriverObject {
        var attrs: DriverObject = [kAXRoleAttribute: kAXMenuItemRole, kAXTitleAttribute: item.title ?? ""]
        attrs[kAXMenuItemCmdCharAttribute] = item.character
        attrs[kAXMenuItemCmdVirtualKeyAttribute] = item.virtualKey
        attrs[kAXMenuItemCmdModifiersAttribute] = item.modifiers
        return attrs
    }
    static func validateMenuAttributes(_ current: DriverObject, original: DriverObject) throws {
        guard NSDictionary(dictionary: current).isEqual(to: original) else { throw DriverFault("STALE_ELEMENT", site: .keyboardStaleElement2) }
    }
    // Advisory title layer. Menu equivalents and planned codes have their own checks.
    private static let clipboardCommandStart = "^[^\\p{L}\\p{N}]*(?:(?:click|tap) to )?"
    private static let clipboardCamel = try! NSRegularExpression(pattern: "([a-z]{2,})([A-Z])")
    private static let clipboardIgnorable = try! NSRegularExpression(pattern: "[\\p{Cf}\\p{Default_Ignorable_Code_Point}]")
    private static let clipboardSpacing = try! NSRegularExpression(pattern: "[\\p{Z}\\p{Pd}_\\s\\u2212]+")
    private static let clipboardWords = try! NSRegularExpression(pattern:
        "\(clipboardCommandStart)(?:copy|cut)(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])(?:copiar|cortar|copier|couper|kopieren|ausschneiden|recortar|copia|copiare|taglia|tagliare)(?![\\p{L}\\p{N}])|コピー|切り取り|切取|复制|複製|拷贝|拷貝|剪切|剪下|복사|잘라내기")
    private static let clipboardLocale = Locale(identifier: "en_US_POSIX")
    private static func clipboardReplace(_ pattern: NSRegularExpression, _ text: String, _ template: String) -> String {
        pattern.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: text.utf16.count), withTemplate: template)
    }
    static func refuseClipboardLabel(_ title: String) throws {
        let camel = clipboardReplace(clipboardCamel, title, "$1 $2")
        let folded = camel.precomposedStringWithCompatibilityMapping
            .folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: clipboardLocale)
        let label = clipboardReplace(clipboardSpacing, clipboardReplace(clipboardIgnorable, folded, ""), " ")
        if clipboardWords.firstMatch(in: label, range: NSRange(location: 0, length: label.utf16.count)) != nil {
            throw clipboardRefusal()
        }
    }
    static func refuseClipboardEquivalent(_ attrs: DriverObject, layout: [String: DriverKeyboardMapping]? = nil) throws {
        // Missing, unsupported or unreadable modifiers cannot prove NoCommand.
        let mods = driverInteger(attrs[kAXMenuItemCmdModifiersAttribute]) ?? 0
        guard mods & 8 == 0 else { return }
        let char = attrs[kAXMenuItemCmdCharAttribute] as? String ?? ""
        if ["c", "C", "x", "X"].contains(char) { throw clipboardRefusal() }
        if let code = driverInteger(attrs[kAXMenuItemCmdVirtualKeyAttribute]) {
            if [8, 7].contains(code) { throw clipboardRefusal() }
            if try clipboardKeyCodes(layout ?? systemLayout()).contains(code) { throw clipboardRefusal() }
        }
        try refusePasteEquivalent(char, attrs: attrs, layout: layout)
    }
    static func refuseClipboardMenu(_ attrs: DriverObject, layout: [String: DriverKeyboardMapping]? = nil, checkLabels: Bool = true) throws {
        if attrs[kAXRoleAttribute] as? String == kAXMenuItemRole { try refuseClipboardEquivalent(attrs, layout: layout) }
        if checkLabels { try refuseClipboardLabels(attrs) }
    }
    static func refuseClipboardLabels(_ attrs: DriverObject) throws {
        for name in [kAXTitleAttribute, kAXDescriptionAttribute] {
            if let title = attrs[name] as? String { try refuseClipboardLabel(title) }
        }
        try refusePasteLabels(attrs)
    }
    static func clipboardRefusal() -> DriverFault {
        var fault = DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported5)
        fault.disposition = ["delivery": "not-sent", "retry": "safe", "clipboard": "untouched"]
        return fault
    }
    static func refuseClipboardKeys(_ specs: [DriverKeyboardEvent], layout: [String: DriverKeyboardMapping]) throws {
        let copy = clipboardKeyCodes(layout)
        let paste = safetyKeyCodes(layout, characters: ["v", "V"], physical: [9])
        let quit = safetyKeyCodes(layout, characters: ["q", "Q"], physical: [12])
        let modifierCodes = Set(modifiers.values.map { $0.0 })
        for spec in specs where spec.type == "keyDown" && !modifierCodes.contains(spec.keyCode) {
            let command = spec.flags & 0x100000 != 0
            let control = spec.flags & 0x40000 != 0
            let controlOnly = control && spec.flags & 0x180000 == 0 // Shift may accompany Control; Command and Option may not.
            if (command || control) && (copy.contains(spec.keyCode) && !controlOnly || paste.contains(spec.keyCode)) ||
                command && spec.flags & 0x20000 != 0 && [20, 21, 22, 23].contains(spec.keyCode) {
                throw clipboardRefusal()
            }
            if command && (quit.contains(spec.keyCode) || spec.keyCode == 53 && spec.flags & 0x80000 != 0) {
                throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported6)
            }
        }
    }
    static func fixedBrowserCommand(_ chord: [String]?, bundle: String?) -> Bool {
        switch bundle {
        case "org.mozilla.firefox": return chord == ["super+t"]
        case "com.apple.Safari": return chord == ["super+l"] || chord == ["super+t"]
        default: return false
        }
    }

    static func matches(_ item: DriverKeyboardMenuItem, args: Arguments, layout: [String: DriverKeyboardMapping]) -> Bool {
        guard item.metadataValid, let key = args.key, let mods = item.modifiers, mods >= 0, mods <= 15,
              let map = try? mapping(key, layout) else { return false }
        let keys = Set(args.keys + map.modifiers)
        let expected = (keys.contains("shift") ? 1 : 0) | (keys.contains("alt") ? 2 : 0) |
            (keys.contains("control") ? 4 : 0) | (keys.contains("meta") ? 0 : 8)
        guard mods == expected else { return false }
        // Empty character plus null glyph denotes no usable equivalent. Zero
        // alone is also ambiguous with the virtual code for A on some layouts.
        if item.character == "" && (item.glyph ?? 0) == 0 { return false }
        if item.virtualKey == 0 && (item.character ?? "").isEmpty && (item.glyph ?? 0) == 0 { return false }
        var evidence = false
        if let char = item.character, !char.isEmpty {
            var characters = ["Return": "\r", "KP_Enter": "\u{3}", "Tab": "\t", "Space": " ", "Escape": "\u{1b}", "BackSpace": "\u{7f}"]
            for (name, value) in [("Up", NSUpArrowFunctionKey), ("Down", NSDownArrowFunctionKey), ("Left", NSLeftArrowFunctionKey),
                ("Right", NSRightArrowFunctionKey), ("Home", NSHomeFunctionKey), ("End", NSEndFunctionKey),
                ("PageUp", NSPageUpFunctionKey), ("PageDown", NSPageDownFunctionKey), ("Delete", NSDeleteFunctionKey)] {
                characters[name] = String(UnicodeScalar(UInt32(value))!)
            }
            for number in 1...20 { characters["F\(number)"] = String(UnicodeScalar(UInt32(NSF1FunctionKey) + UInt32(number - 1))!) }
            let expectedChar = characters[key] ?? key
            let asciiLetter = { (text: String) in
                text.utf8.count == 1 && text.utf8.allSatisfy { (65...90).contains($0) || (97...122).contains($0) }
            }
            guard char.unicodeScalars.count == 1,
                  char == expectedChar || asciiLetter(char) && asciiLetter(expectedChar) && char.lowercased() == expectedChar.lowercased() else { return false }
            evidence = true
        }
        if let code = item.virtualKey {
            guard (0...127).contains(code), code == map.keyCode else { return false }; evidence = true
        }
        if let glyph = item.glyph, glyph != 0 {
            // Delete glyphs describe direction (including RTL), not a unique
            // physical key. Require character or virtual-key evidence as well.
            if glyph == Int(kMenuDeleteLeftGlyph) || glyph == Int(kMenuDeleteRightGlyph) {
                guard [51, 117].contains(map.keyCode), evidence else { return false }
                return true
            }
            var codes = [Int(kMenuEscapeGlyph): 53, Int(kMenuReturnGlyph): 36, Int(kMenuReturnR2LGlyph): 36,
                Int(kMenuEnterGlyph): 76, Int(kMenuTabRightGlyph): 48, Int(kMenuTabLeftGlyph): 48,
                Int(kMenuSpaceGlyph): 49,
                Int(kMenuPageUpGlyph): 116, Int(kMenuPageDownGlyph): 121,
                Int(kMenuLeftArrowGlyph): 123, Int(kMenuRightArrowGlyph): 124, Int(kMenuDownArrowGlyph): 125, Int(kMenuUpArrowGlyph): 126]
            for number in 1...12 { codes[Int(kMenuF1Glyph) + number - 1] = named["F\(number)"] }
            for number in 13...15 { codes[Int(kMenuF13Glyph) + number - 13] = named["F\(number)"] }
            for number in 16...19 { codes[Int(kMenuF16Glyph) + number - 16] = named["F\(number)"] }
            guard codes[glyph] == map.keyCode else { return false }; evidence = true
        }
        return evidence
    }
    func completeObservation(_ request: DriverRequest, core: DriverCore, observed: DriverObject) throws -> DriverObject {
        let previousText = shortcutText; shortcutText = nil
        if observed["keyTarget"] as? String == "container" {
            var result = observed
            result["note"] = driverContainerKeyNote
            return result
        }
        guard let previousText = previousText, request.operation == "pressKey",
              observed["settled"] as? Bool == true, observed["reason"] as? String == "quiet",
              observed["focusChanged"] as? Bool != true, observed["personTookOver"] as? Bool != true,
              observed["truncated"] as? Bool == false, observed["text"] as? String == previousText,
              observed["delivery"] as? String == "sent-unverified" else { return observed }
        var result = observed
        result["note"] = "shortcut delivered with no visible change"
        return result
    }

    // Only the deterministic translation table is reusable. Sample TIS and
    // hardware on every lookup, including the gate's checks before a post.
    private static let layoutLock = NSLock()
    private static var lastLayout: (type: UInt32, bytes: CFData, mappings: [String: DriverKeyboardMapping])?

    static func systemLayout() throws -> [String: DriverKeyboardMapping] {
        // The selected layout, including the underlying layout for an IME. Never
        // substitute a US table or switch the person's input source.
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { throw DriverKeyboardIssue("KEYBOARD_LAYOUT_UNAVAILABLE") }
        let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue()
        guard CFDataGetLength(data) >= MemoryLayout<UCKeyboardLayout>.size, let bytes = CFDataGetBytePtr(data) else { throw DriverKeyboardIssue("KEYBOARD_LAYOUT_UNAVAILABLE") }
        let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
        return withExtendedLifetime(data) {
            let keyboardType = UInt32(LMGetKbdType())
            if let hit = layoutLock.withLock({ lastLayout }), hit.type == keyboardType, CFEqual(hit.bytes, data) {
                return hit.mappings
            }
            let mappings = layoutMappings { code, carbon in
                var dead: UInt32 = 0, length = 0, chars = [UniChar](repeating: 0, count: 8)
                let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), carbon >> 8,
                    keyboardType, OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, chars.count, &length, &chars)
                if status == noErr, length > 0, length <= chars.count, dead == 0 {
                    return String(utf16CodeUnits: chars, count: length)
                }
                return nil
            }
            // Keep a private copy, never a TIS-owned pointer or a source ID.
            // Unusually large layouts still translate, without retaining them.
            let size = CFDataGetLength(data)
            if size <= 1_048_576, let snapshot = CFDataCreate(nil, bytes, size) {
                layoutLock.withLock { lastLayout = (keyboardType, snapshot, mappings) }
            }
            return mappings
        }
    }
    // The same injected translator builds fixture and system layouts. The first
    // four states retain the typing map; Command states add safety evidence only.
    static func layoutMappings(translate: (Int, UInt32) -> String?) -> [String: DriverKeyboardMapping] {
        var result = [String: DriverKeyboardMapping]()
        for mods: [String] in [[], ["shift"], ["alt"], ["alt", "shift"], ["meta"], ["meta", "shift"]] {
            let carbon = (mods.contains("shift") ? UInt32(shiftKey) : 0) |
                (mods.contains("alt") ? UInt32(optionKey) : 0) | (mods.contains("meta") ? UInt32(cmdKey) : 0)
            for code in 0...127 {
                guard let text = translate(code, carbon), text.unicodeScalars.count == 1,
                      let scalar = text.unicodeScalars.first, scalar.value >= 32,
                      !CharacterSet.controlCharacters.contains(scalar) else { continue }
                if !mods.contains("meta"), result[text] == nil { result[text] = DriverKeyboardMapping(keyCode: code, modifiers: mods) }
                if !mods.contains("alt"), ["c", "C", "x", "X", "v", "V", "q", "Q"].contains(text) {
                    result["\u{0}guard:\(code):\(carbon)"] = DriverKeyboardMapping(keyCode: code, modifiers: [], safetyCharacters: [text])
                }
            }
        }
        return result
    }
    static func systemCGEvent(_ spec: DriverKeyboardEvent, source: CGEventSource) throws -> CGEvent {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(spec.keyCode), keyDown: spec.type != "keyUp") else { throw DriverKeyboardIssue("EVENT_CREATE_FAILED") }
        event.type = spec.type == "flagsChanged" ? .flagsChanged : spec.type == "keyDown" ? .keyDown : .keyUp
        event.flags = CGEventFlags(rawValue: spec.flags)
        event.setIntegerValueField(.keyboardEventAutorepeat, value: 0)
        event.setIntegerValueField(.keyboardEventKeyboardType, value: Int64(LMGetKbdType()))
        if let text = spec.unicode {
            let units = Array((text == "\r\n" ? "\n" : text).utf16)
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        return event
    }
    // Paste, Paste and Match Style and their translations. D18 treats a leading English command as a
    // clipboard control and keeps the existing localized label checks.
    private static let pasteWords = try! NSRegularExpression(pattern:
        "\(clipboardCommandStart)paste(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])(?:pegar|coller|einf\u{00FC}gen|colar|incolla|incollare)(?![\\p{L}\\p{N}])|\u{30DA}\u{30FC}\u{30B9}\u{30C8}|\u{8CBC}\u{308A}\u{4ED8}\u{3051}|\u{7C98}\u{8D34}|\u{8CBC}\u{4E0A}|\u{BD99}\u{C5EC}\u{B123}\u{AE30}")
    static func refusePasteLabel(_ title: String) throws {
        let camel = clipboardReplace(clipboardCamel, title, "$1 $2")
        let folded = camel.precomposedStringWithCompatibilityMapping
            .folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: clipboardLocale)
        let label = clipboardReplace(clipboardSpacing, clipboardReplace(clipboardIgnorable, folded, ""), " ")
        let original = title.precomposedStringWithCompatibilityMapping.lowercased()
        for text in [label, original] where pasteWords.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)) != nil {
            throw clipboardRefusal()
        }
    }
    // Standard text editing: Command+A, C, X, V, Z, Shift+Command+Z, and the
    // arrow and Delete combinations with Command or Option (Shift optional).
    static func textEditingChord(_ args: Arguments, layout: [String: DriverKeyboardMapping]) -> Bool {
        guard let key = args.key else { return false }
        if ["Left", "Right", "Up", "Down", "BackSpace", "Delete"].contains(key) {
            let keys = Set(args.keys)
            return !keys.isEmpty && !keys.contains("control") && (keys.contains("meta") || keys.contains("alt"))
        }
        guard let map = try? mapping(key, layout) else { return false }
        let keys = Set(args.keys + map.modifiers)
        switch key.lowercased() {
        case "a", "c", "x", "v": return keys == ["meta"]
        case "z": return keys == ["meta"] || keys == ["meta", "shift"]
        default: return false
        }
    }
}

// The owner requires a witnessed person event for takeover attribution.
// A receiver change ends the batch, and a change to a field's value or
// selection can end the batch without changing the receiver's identity.
// The stop record carries bounded flags and counts. Toolbar readback keeps
// its existing final verification and D5 display filter.
//
// Keep the source coordinates of subsequent refusal sites stable.
extension DriverTextDivergence {
    func diagnostic(call: Int, delivered count: Int) -> DriverObject {
        let input = stopDecision?.source ?? source(false)
        return ["event": "guarded-text", "version": 2, "call": call,
            "personInput": input.witnessed || observedTapInput() ? 1 : 0, "inputSource": input.rawValue,
            "receiverChanged": receiver ? 1 : 0, "valueChanged": value ? 1 : 0,
            "selectionChanged": selection ? 1 : 0, "charactersDelivered": delivered ?? count]
    }













    // shown: a value that already passed shownValue (D5), or nil.
    static func finalValueNote(_ shown: String?) -> String {
        guard let shown = shown else { return "The field changed by itself while typing (for example autocomplete), so delivery is unverified." }
        return "The field changed by itself while typing (for example autocomplete), so delivery is unverified. Its value is now \"\(quoted(shown))\"."
    }
    // A value quoted into a note keeps its own quotes and backslashes escaped,
    // so it never reads as part of the sentence.
    static func quoted(_ value: String) -> String {
        value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    }
    // D5 words for identity documents. The card, account, expiry and secret
    // words are DriverCompoundBoundary.sensitiveLabel, the compound gate's list.
    static let identityLabel = #"\b(?:tax|licen[cs]e|passport)"#
    static func sensitive(label raw: String) -> Bool {
        // NFKC, case and whitespace folded (fullwidth and spaced labels match).
        [DriverCompoundBoundary.normalize(raw), raw.lowercased()].contains { label in
            label.range(of: DriverCompoundBoundary.sensitiveLabel, options: .regularExpression) != nil ||
                label.range(of: identityLabel, options: .regularExpression) != nil
        }
    }
    // D5: a field whose labels are unreadable or name a card, account, ID
    // number, expiry or secret, or whose value holds an ID-length digit run
    // (any separators, URLs included) or a secret-named URL parameter, never
    // has its value echoed.
    static func shownValue(_ value: String?, labels: [String]?) -> String? {
        guard let value = value, let labels = labels else { return nil }
        if labels.contains(where: { sensitive(label: $0) }) { return nil }
        let folded = value.precomposedStringWithCompatibilityMapping
        if folded.range(of: #"(?:\d[\s\p{Pd}./]*){9,}"#, options: .regularExpression) != nil { return nil }
        if folded.range(of: #"[?&#;][^=&#;]*(?:token|key|auth|session|sig|code|secret|passw|pin|otp|ssn|account|card)[^=&#;]*="#,
            options: [.regularExpression, .caseInsensitive]) != nil { return nil }
        let clean = String(value.filter { !$0.isNewline })
        return clean.utf16.count > 200 ? String(clean.prefix(200)) + "…" : clean
    }
    // nil when any label read fails or the budget runs out: the value is then
    // withheld. Each read takes from the request's remaining time.
    static func labels(_ element: CFTypeRef, access: DriverTextAccess, remaining: () -> Double) -> [String]? {
        guard access.isElement(element) else { return nil }
        var out = [String]()
        for name in [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute, kAXHelpAttribute] {
            let left = min(0.05, remaining())
            guard left > 0 else { return nil }
            let raw: CFTypeRef?
            do { raw = try access.copy(element, name, left) } catch { return nil }
            if let text = raw as? String { out.append(text) }
        }
        return out
    }
}

// How a field's value compares with the typed text inserted at the original
// selection. An inline completion is the app's suggestion inserted at the
// caret and selected, with the typed text otherwise intact (Safari's address
// field: typed "h" reads "howsweeteats.com/…" with "owsweeteats.com/…"
// selected, gint27-run1/safari-haiku-shipping-link-G-r1, read #9).
// moved: the exact text with the caret or selection elsewhere.
enum DriverTypedShape: Equatable {
    case exact, moved, completion, different
    static func of(_ observed: DriverTextSnapshot, _ expected: (String, NSRange)) -> DriverTypedShape {
        if observed.matches(expected) { return .exact }
        guard let value = observed.value else { return .different }
        if expected.1.length == 0, let selection = observed.selection,
           selection.length > 0, selection.location == expected.1.location,
           selection.location + selection.length <= value.utf16.count {
            let rest = (value as NSString).replacingCharacters(in: selection, with: "")
            if rest.utf16.elementsEqual(expected.0.utf16) { return .completion }
        }
        return value.utf16.elementsEqual(expected.0.utf16) ? .moved : .different
    }
}

// The app's selected completion is still in a toolbar field after the last
// key. The driver clears it with one Forward Delete before verifying.
private struct DriverToolbarTail: Error {
    let observed: DriverTextSnapshot
}

struct DriverKeyboardEvent {
    let type: String
    let keyCode: Int
    let flags: UInt64
    var unicode: String? = nil
    var json: DriverObject {
        var out: DriverObject = ["type": type, "keyCode": keyCode, "flags": flags]
        if let unicode = unicode { out["unicode"] = unicode }
        return out
    }
}

extension DriverKeyboard {
    static func systemTextSnapshot(_ pid: Int32, _ windowID: String, _ budget: Double, _ includeValue: Bool, _ root: CFTypeRef?) throws -> DriverTextSnapshot {
        try sampleTextSnapshot(pid, windowID, budget, includeValue, root: root, access: .system)
    }

    private static func refusePasteEquivalent(_ char: String, attrs: DriverObject, layout: [String: DriverKeyboardMapping]?) throws {
        // Paste makes the app read the clipboard (GDP1C, sleight-arch; LAWS: no clipboard reads or overwrites):
        // a Command-V equivalent refuses as Command-C and X do, in both flag states.
        if ["v", "V"].contains(char) { throw clipboardRefusal() }
        if let code = driverInteger(attrs[kAXMenuItemCmdVirtualKeyAttribute]) {
            if code == 9 { throw clipboardRefusal() }
            if try safetyKeyCodes(layout ?? systemLayout(), characters: ["v", "V"], physical: [9]).contains(code) { throw clipboardRefusal() }
        }
    }

    private static func refusePasteLabels(_ attrs: DriverObject) throws {
        for name in [kAXTitleAttribute, kAXDescriptionAttribute] {
            if let title = attrs[name] as? String { try refusePasteLabel(title) }
        }
    }

    static func refuseClipboardAction(_ action: String) throws {
        if ["axcopy", "axcut", "axpaste", "copy", "cut", "paste"].contains(action.lowercased()) { throw clipboardRefusal() }
    }
}

extension DriverKeyboard {
    func registeredSemantic(_ request: DriverRequest, core: DriverCore, semantic: DriverSemantic) throws -> DriverObject {
        guard request.params["rowFill"] != nil else { return try semantic.handle(request, core: core) }
        gateEdge.enterCall(); defer { gateEdge.leaveCall() }
        do { return try fillRow(request, core: core, semantic: semantic) }
        catch let pause as DriverPersonPause { throw pause }
        catch { throw semantic.disposition(error, request: request) }
    }

    func fillRow(_ request: DriverRequest, core: DriverCore, semantic: DriverSemantic) throws -> DriverObject {
        guard driverBoolean(request.params["rowFill"]) == true,
              let args = request.params["args"] as? [Any], args.count == 2,
              let number = driverInteger(args[0]), number >= 0 else { throw DriverFault("INVALID_PARAMS", site: .keyboardInvalidParams13) }
        let text = try Self.validText(args[1])
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, ![".", ".."].contains(text),
              !text.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) ||
                  [0x2F, 0x2028, 0x2029].contains($0.value) || (0xF700...0xF8FF).contains($0.value) }),
              held.isEmpty, !nativeTransport || core.inventory.fixture == nil else { throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported7) }
        let bound = try core.boundWindow(request.params, request: request)
        guard let pid = driverInteger(bound.window["pid"]), pid > 0, pid <= Int(Int32.max), let start = bound.window["processStart"] as? String,
              let registry = request.inputRelease else { throw DriverFault("IDENTITY_UNVERIFIED", site: .keyboardIdentityUnverified2) }
        let enter = try Self.plan("pressKey", Self.parse("pressKey", ["Return"]), layout: [:], strategy: "flags-only", held: [])
        let escape = try Self.plan("pressKey", Self.parse("pressKey", ["Escape"]), layout: [:], strategy: "flags-only", held: [])
        // Every keystroke of the fill is planned in order before the first post (open, each character, the Escape that ends a failed one),
        // so each occurrence has its own events and gate stroke; a repeated character never reuses an earlier stroke.
        // nat2: no commit Return. The caller's own Return commits the name (DriverRowEditor.swift fillRow).
        var fillPlan: [(label: String, posts: [Send], down: DriverKeyboardEvent?)] = []
        for (label, specs) in [("open", enter)] + (try text.map { ("text:\($0)", try Self.unicodeTextPlan(String($0))) }) + [("cancel", escape)] {
            fillPlan.append((label, try specs.map(makeEvent), specs.first))
        }
        try beforeInput(request, core)
        if gateEdge.active {
            // The whole row fill's downs, before its first effect.
            let downs = [enter.first] + text.map { try? Self.unicodeTextPlan(String($0)).first } + [escape.first]
            guard downs.allSatisfy({ $0 != nil }) else { throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardRowFillIncompletePlan) }
            try DriverKeyboardGateEdge.reserve(downs.compactMap { $0 }, for: request)
        }
        try core.fillRow(request, text: text, number: number) { key in
            let label: String
            switch key {
            case .open: label = "open"
            case let .select(row, on):
                try request.admitInput()
                _ = try DriverGate.post(.ax(row, .setSelected(on)), request.requireGateTicket())
                return
            case let .selectAll(field, range):
                try request.admitInput()
                _ = try DriverGate.post(.ax(field, .setSelectedRange(range)), request.requireGateTicket())
                return
            case .cancel: label = "cancel"; fillPlan.removeFirst(fillPlan.count - 1)
            case .text(let character): label = "text:" + character
            }
            guard let planned = fillPlan.first, planned.label == label else {
                throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardActionUnsupported8)
            }
            fillPlan.removeFirst()
            let posts = planned.posts, down = planned.down
            guard posts.count == 2 else { throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardRowFillPairBuild) }
            try request.beginPersonUnit()
            defer { registry.endUnit() }
            try request.admitInput()
            try request.personWatch?.admitPIDRoute()
            let ticket = gateEdge.active ? try request.requireGateTicket() : nil
            var gateDown: (intent: Intent, keyCode: Int, ticket: DriverGateTicket)?
            if let ticket = ticket {
                guard let spec = down, DriverKeyboardGateEdge.isDown(spec) else { throw DriverFault("ACTION_UNSUPPORTED", site: .keyboardRowFillUnboundDown) }
                gateDown = (DriverKeyboardGateEdge.intent(spec, receiver: .unsampled), spec.keyCode, ticket)
            }
            let release = {
                try core.inventory.checkProcess(Int32(pid), start: start)
                try posts[1](Int32(pid))
            }
            var attempted = false
            do {
                try registry.runLegacyDispatch("keyboard", release: release) {
                    attempted = true
                    if gateDown == nil {
                        try posts[0](Int32(pid))
                        request.recordBrowserPost()
                    }
                }
                if let gateDown = gateDown {
                    try gateEdge.send(gateDown.intent, keyCode: gateDown.keyCode, ticket: gateDown.ticket)
                    request.recordBrowserPost()
                }
                try registry.runLegacyDispatch("keyboard", release: nil, finishing: true) {
                    try posts[1](Int32(pid))
                    request.recordBrowserPost()
                }
            } catch {
                if attempted { try registry.unwind("keyboard", release) }
                throw error
            }
            pause()
        }
        var result = semantic.result(bound.window, verified: false)
        result["clipboard"] = "untouched"
        return result
    }
}

extension DriverTextDivergence {
    private enum StopBasis: Int {
        case witnessed = 1, observedTap, strictEffect, epochInput, missingEpoch, explicitStop, targetChanged
    }

    // Preserve the takeover predicate's original order. The basis explains
    // which evidence won when the witness itself reported an unknown source.
    private func stopBasis(_ input: DriverTextInputSource, changed: Bool) -> StopBasis {
        let basis: StopBasis
        if input.witnessed { basis = .witnessed }
        else if observedTapInput() { basis = .observedTap }
        else if changed && strict() { basis = .strictEffect }
        else if personInput(true) { basis = hasEpoch() ? .epochInput : .missingEpoch }
        else { basis = changed ? .targetChanged : .explicitStop }
        stopDecision = (input, basis)
        return basis
    }

    func emitDiagnostics(call: Int, delivered: Int, trace: (DriverObject) -> Void) {
        trace(diagnostic(call: call, delivered: delivered))
        if let decision = stopDecision {
            trace(["event": "guarded-text-stop", "version": 1, "call": call, "basis": decision.basis.rawValue])
        }
    }
}

extension DriverRequest {
    // gcell1 review round 1 (Astra 6): a keyboard reply is not-sent only when no key went out and no post of the request
    // cleared its input ticket (a focus write or an activation before the first key is a post too).
    func keyboardSentNothing(_ sent: Int) -> Bool { sent == 0 && !inputTicketPosted() }
}
