import Foundation
import ApplicationServices

// GCK1 C2, the native half of the input gate. A request's admitInput() issues its
// one InputTicket, after the parent's admission, the clipboard baseline, launch
// identity and the person checkpoint passed. Every input that is not a release
// checks the ticket right before it posts: the release registry's post() for
// CGEvents, DriverSemanticAccess.write and act for AX mutations, and the local
// tools before their AX press, window raise and Escape. check() tests what can
// change between two posts of one admitted request: Stop, the parent's cancel,
// the person latch, the deadline and the screen lock (request.check()), and for
// keys and text that macOS secure event input is off, which a focused secure
// field turns on. Releases (a key or button up that ends a held unit, and the
// prepared release closures Stop and person yield run) never need a ticket, so a
// Stop can always let go of held input.
enum DriverPostKind: String {
    case pointer, key, text, ax, activation, windowSelection
    var keyboard: Bool { self == .key || self == .text }
}

final class DriverInputTicket {
    let requestID: Int
    let method: String
    let readID: Int?
    private let requestOwner: ObjectIdentifier
    private let lock = NSLock()
    private var retiredAt: String?
    // gsafe16 1: every post of this request follows a check that passed, so a refusal before the first passing check
    // sent nothing. admitInput() marks the request admitted before it issues the ticket, so admission can't say that.
    private var cleared = false
    // Whether a post of this request may have gone out (a check passed).
    var posted: Bool { lock.lock(); defer { lock.unlock() }; return cleared }
    // Only DriverRequest.admitInput() constructs a ticket (pinned by X1).
    init(issuing request: DriverRequest) {
        requestID = request.id; method = request.operation; readID = driverInteger(request.params["readId"])
        requestOwner = request.inputTicketOwner
    }
    var retired: Bool { lock.lock(); defer { lock.unlock() }; return retiredAt != nil }
    func retire(_ why: String) { lock.lock(); if retiredAt == nil { retiredAt = why }; lock.unlock() }
    static func missing(_ step: String) -> DriverFault {
        var fault = DriverFault("DRIVER_INTERNAL", "INPUT_TICKET step=\(step)", site: .inputTicketInputTicket)
        fault.disposition = ["delivery": "not-sent", "retry": "safe", "step": step]
        return fault
    }
    // The copy that posts shares the request's original admission.
    func check(_ request: DriverRequest, _ kind: DriverPostKind) throws {
        try validate(request, kind)
        lock.lock(); cleared = true; lock.unlock()
    }
    func validate(_ request: DriverRequest, _ kind: DriverPostKind) throws {
        guard !retired else { throw Self.missing("retired") }
        guard request.id == requestID, request.inputTicketOwner == requestOwner else { throw Self.missing("other-request") }
        try request.check()
        lock.lock(); let posted = cleared; lock.unlock()
        if kind.keyboard, request.secureInputActive() {
            var fault = DriverFault("SECURE_INPUT_ACTIVE", site: .inputTicketSecureInputActive)
            fault.disposition["delivery"] = posted ? "sent-unverified" : "not-sent"
            fault.disposition["retry"] = fault.disposition["delivery"] as? String == "not-sent" ? "safe" : "read-first"
            throw fault
        }
    }
}

extension DriverSemanticAccess {
    // System effects require a typed gate intent. These adapters retain the
    // ticket checks for the injected action recorders used in native replays.
    func write(_ node: DriverNode, _ name: String, _ value: Any, _ request: DriverRequest) throws {
        try request.checkInputTicket(.ax)
        try fixtureWrite(node, name, value, request)
    }
    func act(_ node: DriverNode, _ action: String, _ request: DriverRequest) throws {
        try request.checkInputTicket(.ax)
        try fixtureAction(node, action, request)
    }
    // Closing a menu the helper opened is a release and needs no ticket.
    static let releaseActions: Set<String> = [kAXCancelAction]
    func release(_ node: DriverNode, _ action: String, _ request: DriverRequest) throws {
        guard Self.releaseActions.contains(action) else { throw DriverInputTicket.missing("release-action") }
        try fixtureAction(node, action, request)
    }
}
