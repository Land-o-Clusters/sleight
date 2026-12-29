import Foundation

// strip4 (D157): the click-focus token (prepare, finish, retain and the GBR3 flag claim) is deleted. strip1a removed its
// callers, so no click made or used a token. What stays retires the keyboard records a window's input outdates.
extension DriverCore {
    func retireKeyboardClaims(windowID: String, webListDestination: Bool = false) {
        keyboardBaselines = keyboardBaselines.filter {
            $0.value.windowID != windowID ||
                (!webListDestination && !DriverBrowserKeys.isWebListReceiver($0.value.target))
        }
        keyboardCompletions.removeValue(forKey: windowID)
    }

    private func clickFocusRow(_ row: DriverElement, map: DriverReadMap) -> DriverElement {
        let selection = row.coordinateIdentity[kAXSelectedAttribute]
        guard selection == "b:0" || selection == "b:1" else { return row }
        var parent = row.parent
        for _ in 0..<64 {
            guard let node = parent, let entry = map.elements.values.first(where: { $0.node.same(node) }) else { break }
            if ["AXList", "AXOutline", "AXTable"].contains(entry.role) { return entry }
            if ["AXWebArea", "AXWindow", "AXComboBox", "AXSheet", "AXDialog"].contains(entry.role) { break }
            parent = entry.parent
        }
        return row
    }

    func isWebListRow(_ row: DriverElement?, in map: DriverReadMap?) -> Bool {
        guard let row = row, let map = map else { return false }
        var entry = clickFocusRow(row, map: map)
        guard ["AXList", "AXOutline", "AXTable"].contains(entry.role) else { return false }
        for _ in 0..<64 {
            guard let parent = entry.parent,
                  let next = map.elements.values.first(where: { $0.node.same(parent) }) else { return false }
            if next.role == "AXWebArea" { return true }
            entry = next
        }
        return false
    }
}
