import Foundation

// GBR3 P3. Only native toolbars listed by this read classify presentation.
// Unknown geometry or a partial map classifies the entire patch as content.
enum DriverBrowserPixels {
    static func regions(_ map: DriverReadMap, request: DriverRequest) -> (toolbars: [CGRect], webAreas: [CGRect]) {
        guard !map.truncated, map.elements.values.contains(where: { $0.role == "AXWebArea" }) else { return ([], []) }
        do {
            var toolbars = [CGRect](), webAreas = [CGRect]()
            for entry in map.elements.values where ["AXToolbar", "AXWebArea"].contains(entry.role) {
                let attrs = try entry.node.attributes([kAXRoleAttribute], request: request, strict: true)
                guard attrs[kAXRoleAttribute] as? String == entry.role else { return ([], []) }
                let frame = try entry.node.frame(request)
                guard DriverPointer.validRect(frame), frame == entry.frame else { return ([], []) }
                if entry.role == "AXWebArea" { webAreas.append(frame); continue }
                var node = entry.node, seen = [DriverNode](), reached = false, web = false
                for _ in 0..<66 {
                    guard !seen.contains(where: { $0.same(node) }) else { return ([], []) }
                    seen.append(node)
                    let structural = try node.attributes([kAXRoleAttribute], request: request, strict: true)
                    guard let role = structural[kAXRoleAttribute] as? String else { return ([], []) }
                    if role == "AXWebArea" { web = true }
                    if node.same(map.root) { reached = true; break }
                    // Fixture nodes keep the same parent edges as the read.
                    if node.fake != nil, let parent = map.elements.values.first(where: { $0.node.same(node) })?.parent { node = parent }
                    else if let parent = try DriverPointer.coordinateParent(node, request: request) { node = parent }
                    else { return ([], []) }
                }
                guard reached else { return ([], []) }
                if !web { toolbars.append(frame) }
            }
            return (toolbars, webAreas)
        } catch { return ([], []) }
    }
}
