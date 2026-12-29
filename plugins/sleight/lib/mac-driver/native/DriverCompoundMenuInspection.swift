import Foundation

// Numbers only. The existing read map owns the nodes; disclosure adds no AX
// handles and cannot outlive that map or the person's input sequence.
struct DriverMenuDisclosure {
    let numbers: [Int]
    let sequence: UInt64
}

// A submenu click requests its rows without opening a parent or posting input.
// Keep only that exact node under the same window/process binding. Every read
// still validates it; a title, root or process change hides the rows. The action
// post-read keeps disclosure for the next cell's admission read. That read
// returns the rows, then retires them. A successful press or person input also
// retires disclosure, which grants no input or enabled-state bypass.
final class DriverCompoundMenuInspection {
    private struct Entry {
        let node: DriverNode
        let root: DriverNode
        let window: String
        let start: String
        let identity: [String: String]
        let sequence: UInt64
    }
    private var entries = [Entry]()
    // A read keeps its own disclosure, separate from the bounded active bank.
    // Only the parent's next admission may borrow it. Ordinary reads still
    // consume the active entry and return to normal menu caching.
    func disclosure(_ elements: [Int: DriverElement], window: DriverObject, sequence: UInt64) -> DriverMenuDisclosure {
        let numbers = entries.compactMap { entry -> Int? in
            guard entry.sequence == sequence, entry.window == window["windowId"] as? String,
                  entry.start == window["processStart"] as? String else { return nil }
            return elements.values.first { $0.node.same(entry.node) && $0.root.same(entry.root) &&
                $0.coordinateIdentity == entry.identity }?.number
        }
        return DriverMenuDisclosure(numbers: Array(Set(numbers)).sorted(), sequence: sequence)
    }
    func including(_ elements: [DriverElement], window: DriverObject, sequence: UInt64) -> DriverCompoundMenuInspection {
        _ = active(window, sequence: sequence)
        let copy = DriverCompoundMenuInspection()
        copy.entries = entries
        if let id = window["windowId"] as? String, let start = window["processStart"] as? String {
            for element in elements {
                copy.entries.removeAll { $0.window == id && $0.node.same(element.node) }
                if copy.entries.count >= 128 { copy.entries.removeFirst() }
                copy.entries.append(Entry(node: element.node, root: element.root, window: id, start: start,
                    identity: element.coordinateIdentity, sequence: sequence))
            }
        }
        return copy
    }
    func record(_ element: DriverElement, window: DriverObject, sequence: UInt64, inventory: DriverInventory) throws {
        guard let id = window["windowId"] as? String, let start = window["processStart"] as? String else { throw DriverFault("IDENTITY_UNVERIFIED", site: .compoundMenuInspectionIdentityUnverified) }
        entries.removeAll { $0.sequence != sequence || $0.window == id && ($0.start != start || $0.node.same(element.node)) }
        if entries.count >= 128 {
            // Query inventory only at capacity. Absent windows go before a
            // live disclosure; insertion order then supplies the oldest entry.
            let windows = inventory.state()["windows"] as? [DriverObject] ?? []
            entries.removeAll { entry in !windows.contains {
                $0["windowId"] as? String == entry.window && $0["processStart"] as? String == entry.start
            } }
            if entries.count >= 128 { entries.removeFirst() }
        }
        entries.append(Entry(node: element.node, root: element.root, window: id, start: start, identity: element.coordinateIdentity, sequence: sequence))
    }
    func retire(_ window: DriverObject) {
        entries.removeAll { $0.window == window["windowId"] as? String }
    }
    func active(_ window: DriverObject, sequence: UInt64) -> Bool {
        entries.removeAll { $0.sequence != sequence || $0.window == window["windowId"] as? String && $0.start != window["processStart"] as? String }
        return entries.contains { $0.window == window["windowId"] as? String && $0.start == window["processStart"] as? String }
    }
    func requested(_ node: DriverNode, root: DriverNode, attrs: DriverObject, window: DriverObject, sequence: UInt64) -> Bool {
        entries.contains { $0.sequence == sequence && $0.window == window["windowId"] as? String && $0.start == window["processStart"] as? String &&
            $0.node.same(node) && $0.root.same(root) && $0.identity == driverCoordinateIdentity(attrs) }
    }
}

// Reuse the numbered title-path resolver for the final fallback check. This
// mode validates a leaf and its full closed ancestry without sending input.
enum DriverCompoundMenuValidation {
    static func validate(_ request: DriverRequest, core: DriverCore, number: Int,
                         access: DriverSemanticAccess = .system,
                         beforeInput: @escaping (DriverRequest, DriverCore) throws -> Void = { request, core in try core.checkPersonBeforeInput(request) }) throws {
        guard let id = request.params["windowId"] as? String, let map = core.maps[id] else { throw DriverFault("STALE_READ", site: .compoundMenuInspectionStaleRead) }
        let params: DriverObject = ["windowId": id, "processStart": request.params["processStart"]!,
            "readId": map.id, "args": [number]]
        let check = DriverRequest(copying: request, method: "click", params: params)
        let semantic = DriverSemantic(access: access, beforeInput: beforeInput)
        guard try semantic.tryMenuPress(check, core: core, validateOnly: true) != nil else { throw DriverFault("STALE_ELEMENT", site: .compoundMenuInspectionStaleElement) }
    }
}
