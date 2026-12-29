import ApplicationServices
import Foundation

struct DriverGateReadLineage: Equatable {
    let helper: UUID
    let root: UUID
    let read: Int

    var token: String { "\(helper.uuidString)/\(root.uuidString)/\(read)" }

    init(helper: UUID, previous: Self?, read: Int, sameRoot: Bool) {
        self.helper = helper
        if sameRoot, let previous, previous.helper == helper {
            root = previous.root
        } else {
            root = UUID()
        }
        self.read = read
    }

    init?(token: String) {
        let parts = token.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 3, let helper = UUID(uuidString: String(parts[0])),
              let root = UUID(uuidString: String(parts[1])), let read = Int(parts[2]), read > 0 else { return nil }
        self.helper = helper; self.root = root; self.read = read
        guard self.token == token else { return nil }
    }
}
