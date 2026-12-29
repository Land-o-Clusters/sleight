import Foundation
import ApplicationServices

// This proof is private to one logical request. A fresh tree can remap row
// numbers, but cannot replace the AX object, root, ancestry or action facts.
final class DriverPauseFacts {
    let map: DriverReadMap
    private let target: DriverElement?
    private let keyboard: Bool
    private let value: String?
    private let selection: NSRange?
    private var effects: [Int: String]
    private var textEffectPending = false
    var hasPinnedReceiver: Bool { target != nil && !map.truncated && map.subtreesComplete }
    init(map: DriverReadMap, request: DriverRequest) throws {
        self.map = map
        let isKeyboard = ["typeText", "pressKey", "modifiers"].contains(request.operation)
        keyboard = isKeyboard
        let address = (request.params["args"] as? [Any])?.first
        let matches = map.elements.values.filter { element in
            if isKeyboard { return element.focused }
            if let number = driverInteger(request.params["bound"] ?? address) { return element.number == number }
            if let selector = address as? DriverObject {
                if selector["focused"] as? Bool == true { return element.focused }
                if let id = selector["id"] as? String { return element.identifier == id }
                if let label = selector["label"] as? String { return element.label == label }
            }
            return false
        }
        target = matches.count == 1 ? matches[0] : nil
        if let target = target, !target.secure, keyboard, Self.readable(target, request: request) {
            let attrs = try target.node.attributes([kAXValueAttribute, kAXSelectedTextRangeAttribute], request: request, strict: true)
            value = attrs[kAXValueAttribute] as? String
            selection = Self.range(attrs[kAXSelectedTextRangeAttribute])
        } else { value = nil; selection = nil }
        effects = Self.readEffects(map, target: target, originalFrame: true, request: request)
    }
    // gfast1 (D138 fix 2, Astra round 3 finding 3). A saved row's value is requested only after its live role and
    // subrole show it is still the row the read saw and not a secure field. The person check builds these facts from
    // the helper's map, which a kept-read input does not refresh first.
    static func readable(_ element: DriverElement, request: DriverRequest) -> Bool {
        guard !element.secure,
              let attrs = try? element.node.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request, strict: true),
              let role = attrs[kAXRoleAttribute] as? String, role == element.role,
              (attrs[kAXSubroleAttribute] as? String ?? "") == element.subrole,
              !driverRoleIsSecure(role, attrs[kAXSubroleAttribute] as? String) else { return false }
        return true
    }
    static func range(_ raw: Any?) -> NSRange? {
        if let numbers = raw as? [Int], numbers.count == 2, numbers[0] >= 0, numbers[1] >= 0 { return NSRange(location: numbers[0], length: numbers[1]) }
        guard let raw = raw, CFGetTypeID(raw as CFTypeRef) == AXValueGetTypeID() else { return nil }
        let ax = raw as! AXValue
        var range = CFRange()
        guard AXValueGetType(ax) == .cfRange, AXValueGetValue(ax, .cfRange, &range), range.location >= 0, range.length >= 0 else { return nil }
        return NSRange(location: range.location, length: range.length)
    }
    private static func readEffects(_ map: DriverReadMap, target: DriverElement?, originalFrame: Bool, request: DriverRequest) -> [Int: String] {
        var parts: [Int: String] = [:]
        if let target = target {
            let frame = originalFrame ? target.frame : try? target.node.frame(request)
            parts[-1] = frame.map { "\($0.minX),\($0.minY),\($0.width),\($0.height)" } ?? "missing"
        }
        for row in map.elements.values.sorted(by: { $0.number < $1.number }) where ["AXScrollBar", "AXScrollArea"].contains(row.role) {
            guard readable(row, request: request) else { parts[row.number] = "unreadable"; continue }
            let attrs = try? row.node.attributes([kAXValueAttribute, "AXHorizontalScrollBar", "AXVerticalScrollBar"], request: request, strict: true)
            parts[row.number] = driverClean(attrs?[kAXValueAttribute])
        }
        return parts
    }
    func scroll(_ request: DriverRequest) -> String {
        let parts = Self.readEffects(map, target: target, originalFrame: false, request: request)
        return parts.keys.sorted().map { "\($0):\(parts[$0]!)" }.joined(separator: "|")
    }
    // A completed pair may reach AX asynchronously. Acknowledge its caret
    // scroll once, as soon as the exact delivered text and selection arrive.
    func recordTextEffect(_ request: DriverRequest) {
        guard request.personWatch?.strictMode == true, request.operation == "typeText" else { return }
        textEffectPending = true
        acknowledgeTextEffect(request)
    }
    private func acknowledgeTextEffect(_ request: DriverRequest) {
        guard textEffectPending, request.personWatch?.strictMode == true, request.operation == "typeText",
              let target = target, !target.secure, let value = value, let selection = selection,
              selection.location <= value.utf16.count, selection.length <= value.utf16.count - selection.location,
              let chain = ancestors(target, map), Self.readable(target, request: request),
              let attrs = try? target.node.attributes([kAXValueAttribute, kAXSelectedTextRangeAttribute,
                  kAXFocusedAttribute, kAXEnabledAttribute], request: request, strict: true),
              attrs[kAXFocusedAttribute] as? Bool == true, attrs[kAXEnabledAttribute] as? Bool != false else { return }
        let delivered = request.personDeliveredText
        let expected = (value as NSString).replacingCharacters(in: selection, with: delivered)
        guard !delivered.isEmpty, (attrs[kAXValueAttribute] as? String)?.utf16.elementsEqual(expected.utf16) == true,
              Self.range(attrs[kAXSelectedTextRangeAttribute]) == NSRange(location: selection.location + delivered.utf16.count, length: 0) else { return }
        let current = Self.readEffects(map, target: target, originalFrame: false, request: request)
        guard let frame = current[-1], frame != "missing" else { return }
        let scrollAreas = map.elements.values.filter { row in row.role == "AXScrollArea" && chain.contains(where: { $0.same(row.node) }) }
        let ownScroll = Set(scrollAreas.map { $0.number } + map.elements.values.filter { row in
            row.role == "AXScrollBar" && row.parent.map { parent in scrollAreas.contains(where: { $0.node.same(parent) }) } == true
        }.map { $0.number } + [-1])
        guard current.allSatisfy({ effects[$0.key] == $0.value || ownScroll.contains($0.key) }) else { return }
        effects = current; textEffectPending = false
    }
    func effectChanged(_ request: DriverRequest) -> Bool {
        // gfast1 (D138 fix 2): a target that reads secure now, or whose role changed, is an effect; its value is not asked.
        if !request.inputAdmitted, let target = target, !target.secure, !Self.readable(target, request: request) { return true }
        if !request.inputAdmitted, let target = target, !target.secure,
           let attrs = try? target.node.attributes([kAXValueAttribute, kAXSelectedAttribute, kAXEnabledAttribute], request: request, strict: true) {
            let current = driverCoordinateIdentity(attrs, attributes: [kAXValueAttribute, kAXSelectedAttribute, kAXEnabledAttribute])
            if current.contains(where: { target.coordinateIdentity[$0.key] != $0.value }) { return true }
        }
        acknowledgeTextEffect(request)
        let current = Self.readEffects(map, target: target, originalFrame: false, request: request)
        guard current != effects else { return false }
        effects = current; return true
    }
    private func ancestors(_ element: DriverElement, _ map: DriverReadMap) -> [DriverNode]? {
        var chain = [element.node], parent = element.parent
        for _ in 0..<64 {
            guard let node = parent else { return chain.last?.same(map.root) == true ? chain : nil }
            guard !chain.contains(where: { $0.same(node) }) else { return nil }
            chain.append(node)
            if node.same(map.root) { return chain }
            parent = map.elements.values.first { $0.node.same(node) }?.parent
        }
        return nil
    }
    // Return a short fixed reason. No private field values leave this object.
    func changed(_ fresh: DriverReadMap, request: DriverRequest) throws -> String? {
        guard map.root.same(fresh.root), map.processStart == fresh.processStart else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .pauseFactsIdentityChanged) }
        guard !fresh.truncated else { return "the target could not be proved" }
        let surfaceRoles = ["AXMenuBarItem", "AXMenu", "AXSheet", "AXDialog", "AXPopover"]
        let beforeSurfaces = map.elements.values.filter { surfaceRoles.contains($0.role) }
        let afterSurfaces = fresh.elements.values.filter { surfaceRoles.contains($0.role) }
        guard beforeSurfaces.count == afterSurfaces.count, beforeSurfaces.allSatisfy({ old in
            afterSurfaces.contains { next in
                next.node.same(old.node) && next.role == old.role && next.label == old.label &&
                    [kAXSelectedAttribute, "AXExpanded"].allSatisfy { old.coordinateIdentity[$0] == next.coordinateIdentity[$0] }
            }
        }) else { return "the active menu or dialog" }
        guard let target = target else { return map.settleTree?.digest == fresh.settleTree?.digest ? nil : "the target area" }
        let candidates = fresh.elements.values.filter { $0.node.same(target.node) }
        guard candidates.count == 1 else { return "the target element" }
        let next = candidates[0]
        guard !next.secure else { throw DriverFault("SECURE_FIELD", site: .pauseFactsSecureField) }
        guard next.role == target.role, next.identifier == target.identifier, next.label == target.label,
              let oldChain = ancestors(target, map), let chain = ancestors(next, fresh), oldChain.count == chain.count,
              zip(oldChain, chain).allSatisfy({ $0.same($1) }) else { return "the target identity" }
        for key in [kAXEnabledAttribute, kAXSelectedAttribute] {
            guard target.coordinateIdentity[key] == next.coordinateIdentity[key] else { return "the target state" }
        }
        guard next.coordinateIdentity[kAXEnabledAttribute] != "b:0" else { return "the target is disabled" }
        if keyboard {
            guard next.focused, fresh.elements.values.filter({ $0.focused }).count == 1 else { return "the focused element" }
            let attrs = try next.node.attributes([kAXValueAttribute, kAXSelectedTextRangeAttribute], request: request, strict: true)
            let delivered = request.personDeliveredText
            if !delivered.isEmpty {
                guard let value = value, let selection = selection, selection.location <= value.utf16.count,
                      selection.length <= value.utf16.count - selection.location else { return "the field value or selection" }
                let expected = (value as NSString).replacingCharacters(in: selection, with: delivered)
                guard (attrs[kAXValueAttribute] as? String)?.utf16.elementsEqual(expected.utf16) == true,
                      Self.range(attrs[kAXSelectedTextRangeAttribute]) == NSRange(location: selection.location + delivered.utf16.count, length: 0) else { return "the field value or selection" }
            } else {
                guard let value, let selection else { return "the field value or selection could not be proved" }
                guard target.coordinateIdentity[kAXValueAttribute] == next.coordinateIdentity[kAXValueAttribute],
                      (attrs[kAXValueAttribute] as? String)?.utf16.elementsEqual(value.utf16) == true,
                      selection == Self.range(attrs[kAXSelectedTextRangeAttribute]) else { return "the field value or selection" }
            }
        } else if target.coordinateIdentity[kAXValueAttribute] != next.coordinateIdentity[kAXValueAttribute] { return "the target value" }
        return nil
    }
    // Safari prints the native enclosing scrollbar's position after a reveal.
    // Compare every other byte, including the scrollbar's name and state.
    func matchesRevealText(_ fresh: DriverReadMap) -> Bool {
        guard let before = map.text?.utf8, let after = fresh.text?.utf8 else { return false }
        if before.elementsEqual(after) { return true }
        guard let target = target, let chain = ancestors(target, map) else { return false }
        let scrollChain = map.elements.values.filter { row in
            ["AXWebArea", "AXScrollArea"].contains(row.role) && chain.contains { $0.same(row.node) }
        }
        guard let webDepth = scrollChain.filter({ $0.role == "AXWebArea" }).map(\.depth).min() else { return false }
        let scrollAreas = scrollChain.filter { $0.role == "AXScrollArea" && $0.depth < webDepth }

        let ranges = map.elements.values.compactMap { row -> (Range<Int>, Range<Int>)? in
            guard row.role == "AXScrollBar", let parent = row.parent, let prior = row.scrollValueBytes,
                  scrollAreas.contains(where: { $0.node.same(parent) }),
                  let next = fresh.elements[row.number], next.role == row.role, next.node.same(row.node),
                  next.parent?.same(parent) == true, let current = next.scrollValueBytes else { return nil }
            return (prior, current)
        }.sorted { $0.0.lowerBound < $1.0.lowerBound }
        guard !ranges.isEmpty else { return false }
        let old = Array(before), new = Array(after)
        var oldEnd = 0, newEnd = 0
        for (prior, current) in ranges {
            guard prior.lowerBound >= oldEnd, prior.upperBound <= old.count,
                  current.lowerBound >= newEnd, current.upperBound <= new.count,
                  old[oldEnd..<prior.lowerBound].elementsEqual(new[newEnd..<current.lowerBound]) else { return false }
            oldEnd = prior.upperBound; newEnd = current.upperBound
        }
        return old[oldEnd...].elementsEqual(new[newEnd...])
    }

    func resumeArguments(_ fresh: DriverReadMap, request: DriverRequest) -> [Any] {
        var args = request.params["args"] as? [Any] ?? []
        guard !keyboard else { return args }
        for index in args.indices {
            if let number = driverInteger(args[index]), let old = map.elements[number] {
                let matches = fresh.elements.values.filter { $0.node.same(old.node) }
                if matches.count == 1 { args[index] = matches[0].number }
            }
        }
        return args
    }
    func remap(_ fresh: DriverReadMap) -> DriverReadMap {
        var elements: [Int: DriverElement] = [:]
        for (number, old) in map.elements {
            let matches = fresh.elements.values.filter { $0.node.same(old.node) && $0.role == old.role && $0.identifier == old.identifier && $0.label == old.label }
            if matches.count == 1 { var next = matches[0]; next.number = number; elements[number] = next }
        }
        var remapped = DriverReadMap(id: map.id, processStart: fresh.processStart, root: fresh.root, elements: elements)
        remapped.truncated = fresh.truncated; remapped.settleTree = fresh.settleTree; remapped.text = fresh.text
        remapped.windowIDs = fresh.windowIDs
        remapped.repeatAliases = fresh.repeatAliases
        if map.processStart == fresh.processStart, map.root.same(fresh.root) { remapped.inputLineage = map.inputLineage }
        return remapped
    }
}

extension DriverPauseFacts {
    // Strict mode only: the focused field no longer equals its start value
    // with Glide's delivered text, or its caret moved. Never a secure field.
    func textDiverged(_ request: DriverRequest) -> Bool {
        guard keyboard, request.operation == "typeText", let target = target, !target.secure,
              let value = value, let selection = selection, selection.location <= value.utf16.count,
              selection.length <= value.utf16.count - selection.location else { return false }
        // gfast1 (D138 fix 2): a field that reads secure now has diverged; its value is not asked.
        guard Self.readable(target, request: request) else { return true }
        guard let attrs = try? target.node.attributes([kAXValueAttribute, kAXSelectedTextRangeAttribute], request: request, strict: true) else { return false }
        // A field may apply the last delivered character a moment late. Its
        // state before that character also counts as explained.
        let delivered = request.personDeliveredText
        let current = attrs[kAXValueAttribute] as? String, caret = Self.range(attrs[kAXSelectedTextRangeAttribute])
        return ![delivered, String(delivered.dropLast())].contains { typed in
            let expected = (value as NSString).replacingCharacters(in: selection, with: typed)
            return current?.utf16.elementsEqual(expected.utf16) == true &&
                caret == NSRange(location: selection.location + typed.utf16.count, length: 0)
        }
    }
}
