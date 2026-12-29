import CoreGraphics
import Foundation

// A visible row supplies the pixels. The inner row supplies the event address.
// This is also compiled into the standalone bench readers, without the driver.
struct AppWindow {
    static let levels: Set<Int> = [0, Int(CGWindowLevelForKey(.floatingWindow)),
        Int(CGWindowLevelForKey(.modalPanelWindow)), Int(CGWindowLevelForKey(.utilityWindow))]
    static let menu = Int(CGWindowLevelForKey(.popUpMenuWindow))
    let row: [String: Any]
    var order: Int
    let pid, id, layer: Int?
    let bounds: CGRect?
    let rawOnScreen: Bool?
    var shellID: Int?
    var shellBounds: CGRect?
    var candidate: (id: Int, bounds: CGRect)?
    var title: String { row[kCGWindowName as String] as? String ?? "" }
    var onScreen: Bool { shellID != nil || rawOnScreen == true }
    var alpha: Double { row[kCGWindowAlpha as String] as? Double ?? 1 }
    func includes(_ number: Int) -> Bool { id == number || shellID == number }
    var possibleShell: Bool {
        rawOnScreen == true && title.isEmpty && alpha > 0 && (layer == Self.menu || layer.map(Self.levels.contains) == true)
    }

    static func parse(_ rows: [[String: Any]], pid: Int? = nil, levels: Set<Int>? = nil,
                      integer: (Any?) -> Int? = { $0 as? Int }, boolean: (Any?) -> Bool? = { $0 as? Bool }) -> [Self] {
        rows.enumerated().compactMap { index, row in
            let owner = integer(row[kCGWindowOwnerPID as String]), layer = integer(row[kCGWindowLayer as String])
            guard pid == nil || owner == pid, levels?.contains(layer ?? Int.min) != false else { return nil }
            let bounds = (row[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }
            return Self(row: row, order: index, pid: owner, id: integer(row[kCGWindowNumber as String]), layer: layer,
                        bounds: bounds, rawOnScreen: boolean(row[kCGWindowIsOnscreen as String] ?? false))
        }
    }

    static func even(_ frame: CGRect, in outer: CGRect) -> Bool {
        let edges = [frame.minX - outer.minX, frame.minY - outer.minY, outer.maxX - frame.maxX, outer.maxY - frame.maxY]
        return edges.min()! > 0 && edges.max()! - edges.min()! < 0.5
    }

    static func fold(_ windows: [Self]) -> [Self] {
        let shells = windows.filter(\.possibleShell)
        guard !shells.isEmpty else { return windows }
        let hidden = Dictionary(grouping: windows.filter { $0.rawOnScreen == false }, by: \.pid)
        var mapped = [Int: Self](), removed = Set<Int>(), reserved = Set<Int>()
        // Resolve evenly padded pairs first. A document around a sheet or a helper
        // inside its shell must not compete with the sheet. Reserve ties for AX.
        for evenOnly in [true, false] {
            var children = [Int: [Self]](), hosts = [Int: Int]()
            for shell in shells where !reserved.contains(shell.order) {
                guard let outer = shell.bounds, shell.pid != nil, (shell.id ?? 0) > 0 else { continue }
                for inner in hidden[shell.pid] ?? [] where inner.layer == shell.layer && !reserved.contains(inner.order) {
                    guard let frame = inner.bounds, !frame.isEmpty, frame != outer, outer.contains(frame),
                          !evenOnly || even(frame, in: outer) else { continue }
                    children[shell.order, default: []].append(inner)
                    hosts[inner.order, default: 0] += 1
                }
            }
            reserved.formUnion(children.keys)
            reserved.formUnion(hosts.keys)
            for shell in shells {
                guard let matches = children[shell.order], let id = shell.id, let outer = shell.bounds else { continue }
                for var inner in matches where hosts[inner.order] == 1 && (inner.id ?? 0) > 0 && inner.id != id {
                    if evenOnly && matches.count == 1 {
                        removed.insert(inner.order)
                        (inner.order, inner.shellID, inner.shellBounds) = (shell.order, id, outer)
                    } else {
                        // Uneven containment alone never hides a document or promotes a hidden row.
                        guard matches.count == 1 || evenOnly && matches.filter({ $0.bounds == inner.bounds }).count == 1 else { continue }
                        inner.candidate = (id, outer)
                    }
                    mapped[inner.order] = inner
                }
            }
        }
        return windows.compactMap { removed.contains($0.order) ? nil : mapped[$0.order] ?? $0 }
    }
}
