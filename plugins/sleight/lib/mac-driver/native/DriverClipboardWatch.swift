import AppKit

// Only count metadata crosses this boundary. Requests share their first
// admission baseline.
final class DriverClipboardWatch {
    final class Admission {
        let baseline: Int
        init(_ baseline: Int) { self.baseline = baseline }
    }
    private let count: () throws -> Int
    init(count: @escaping () throws -> Int = DriverClipboardWatch.systemCount) {
        self.count = count
    }
    static func systemCount() throws -> Int {
        // The single reviewed OS boundary returns an integer, never contents.
        return NSPasteboard.general.changeCount
    }
    private func readCount(admitted: Bool) throws -> Int {
        do { return try count() }
        catch {
            var fault = DriverFault("ACTION_UNSUPPORTED", site: .clipboardWatchActionUnsupported)
            fault.disposition = ["delivery": admitted ? "unknown" : "not-sent",
                "retry": admitted ? "read-first" : "safe", "reason": "clipboard-count-unavailable"]
            if !admitted { fault.disposition["clipboard"] = "untouched" }
            throw fault
        }
    }
    // The baseline is read when input is admitted. A change between two actions
    // came from someone else (the person, a clipboard manager, the app) and never
    // refuses input (strip2 F4). A change during an action is reported by finish(),
    // because that change can be this action's own write (protection 7).
    func admit(_ admission: inout Admission?) throws {
        guard admission == nil else { return }
        admission = Admission(try readCount(admitted: false))
    }
    func finish(_ admission: Admission?) throws -> Bool {
        guard let admission = admission else { return false }
        return try readCount(admitted: true) != admission.baseline
    }
    // A person's pause hands the clipboard to the person. Their copy during the
    // pause is theirs, so the action resumes on a fresh baseline.
    func rebase(_ admission: inout Admission?) throws {
        guard admission != nil else { return }
        admission = Admission(try readCount(admitted: true))
    }
    // A compound shares one Admission. It must check between input steps and
    // stop before its next step when this returns true.
    func changed(_ admission: Admission) throws -> Bool {
        try readCount(admitted: true) != admission.baseline
    }
}
