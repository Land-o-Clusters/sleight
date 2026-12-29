import Foundation

let driverProtocol = "sleight.driver/1"
let driverLineLimit = 1024
struct DriverRowWindowObservation {}
func driverInputDiagnostic(_ record: DriverObject) {}
struct ArmedRestore {}
enum DriverGateScopedPurpose {
    case launch
    static func from(operation: String, parameters: DriverObject) throws -> Self? { nil }
}
struct DriverLaunchObserver {
    static func focusFault(restored: Bool = false) -> DriverFault {
        var fault = DriverFault("KEY_FOCUS_UNAVAILABLE")
        fault.disposition = ["focusChanged": true, "focusRestored": restored]
        return fault
    }
}

enum DriverPostKind { case pointer, activation, ax, text, key }
enum DriverInputTicket {
    static func missing(_ step: String) -> DriverFault { DriverFault("DRIVER_INTERNAL", step) }
}

final class DriverPersonWatch {
    var escapeStopped = false
    let sampled = DispatchSemaphore(value: 0)
    let inputUnknown = false
    func check() throws -> String? { sampled.signal(); return nil }
    static func historyRefusal(unhealthy: Bool = false) -> DriverFault {
        var fault = DriverFault("PERSON_TOOK_OVER", unhealthy: unhealthy, site: .personGateHistoryStopped)
        fault.disposition = ["personTookOver": true, "retry": "read-first"]
        return fault
    }
}

final class DriverActionState {
    private(set) var observed: DriverObject?
    func finish(result: DriverObject?, error: DriverFault?, admitted: Bool) { observed = error?.json ?? result }
}

final class DriverRequest {
    let id: Int
    let actionEvent: DriverActionState? = DriverActionState()
    let stopCheck: (() throws -> Void)?
    let params = DriverObject()
    let operation = "getApp"
    let context: DriverObject? = nil
    let inputAdmitted: Bool
    let isAction: Bool
    let windowSelectionWasAttempted: Bool
    let inputTicketIssued: Bool
    let personWaitCapMs: Int? = nil
    let waitedForPersonMs: Double = 0
    // Operation steps reply through their channel. These requests write stdout.
    let progressReply: ((Data) -> Void)? = nil
    let personWatch: DriverPersonWatch?
    let gatePersonHistory: DriverGatePersonHistory?
    var openPublication: (stopRevision: UInt64, personChanged: () -> Bool)?
    var isGateOpenEnvelope = false
    init(_ id: Int, watched: Bool = false, admitted: Bool = true, action: Bool = false,
         selected: Bool = false, effect: Bool = true, issued: Bool = true, stopBound: Bool = true) {
        self.id = id
        inputAdmitted = admitted
        isAction = action
        windowSelectionWasAttempted = selected
        inputTicketIssued = issued
        stopCheck = stopBound ? {} : nil
        personWatch = watched ? DriverPersonWatch() : nil
        let history = DriverGatePersonHistory(.init(at: 0, counters: [:], keyboardHeld: false, pointerHeld: false,
            touchEpoch: 0, strict: false, tap: nil, parentToken: nil))
        if effect { precondition(history.recordEffectStart()) }
        gatePersonHistory = history
    }
    func inputTicketPosted() -> Bool { windowSelectionWasAttempted || gatePersonHistory?.effectWasStarted == true }
    func dialogAfterInput() -> Bool { false }
    func finishClipboard() throws -> Bool { false }
    func withDirectDeadlineProgress(_ fault: DriverFault) -> DriverFault { fault }
}

func driverDialogTag(_ current: DriverObject) -> DriverObject { current }

@main enum PublishFixture {
    static func main() throws {
        let runtime = DriverRuntime()
        let late = DriverRequest(1, watched: true), race = DriverCompletion(request: 1)
        let done = DispatchSemaphore(value: 0)
        runtime.output.lock()
        DispatchQueue.global().async {
            _ = runtime.reply(late, result: ["prior": true, "clipboardChanged": true,
                "charactersPosted": 2, "charactersDelivered": 1], completion: race)
            done.signal()
        }
        precondition(late.personWatch?.sampled.wait(timeout: .now() + 2) == .success)
        late.gatePersonHistory?.observeTap(.keyboard, sequence: 1, at: 1)
        runtime.output.unlock()
        precondition(done.wait(timeout: .now() + 2) == .success)
        let loser = runtime.reply(late, error: DriverFault("DEADLINE_EXCEEDED"), checkClipboard: false, completion: race)

        let stopRuntime = DriverRuntime(), stopped = DriverRequest(2, watched: true)
        _ = stopRuntime.userStop.enqueue(stopped.id)
        stopRuntime.userStop.cancel(stopped.id)
        stopped.gatePersonHistory?.observe(.keyboard, at: 1)
        _ = stopRuntime.reply(stopped, error: DriverFault("DEADLINE_EXCEEDED", unhealthy: true), checkClipboard: false)
        let watchdogDidNotSample = stopped.personWatch?.sampled.wait(timeout: .now()) == .timedOut

        let tooLarge = DriverRequest(3)
        _ = runtime.reply(tooLarge, result: ["large": String(repeating: "x", count: driverLineLimit * 2),
            "clipboardChanged": true, "charactersPosted": 2, "charactersDelivered": 1])

        let expired = DriverRequest(4)
        _ = runtime.reply(expired, result: ["prior": true, "clipboardChanged": true,
            "charactersPosted": 2, "charactersDelivered": 1], completion: DriverCompletion(request: 4, deadline: 0))

        let expectedID = DriverCompletion(request: 5)
        let planned = DriverCompletion.Variants(original: "quiet", person: "person", stopped: "stop", stoppedWithPerson: "both")
        let publication = expectedID.seal(planned, stopped: false, person: false)
        let rejectsWrong = publication?.spend(for: 90) == nil
        let forwardsRight = publication?.spend(for: 5) == "quiet"
        let consumed = publication?.spend(for: 5) == nil
        let selection = DriverRequest(6, admitted: false, action: true, selected: true, effect: false)
        let beforeSelection = DriverRequest(7, admitted: false, action: true, effect: false)
        _ = runtime.reply(selection, error: DriverFault("DEADLINE_EXCEEDED"), checkClipboard: false)
        _ = runtime.reply(beforeSelection, error: DriverFault("DEADLINE_EXCEEDED"), checkClipboard: false)
        let denied = DriverRequest(8, admitted: false, action: true, effect: false, issued: false)
        _ = stopRuntime.userStop.enqueue(denied.id)
        denied.gatePersonHistory?.observe(.keyboard, at: 1)
        _ = stopRuntime.reply(denied, error: DriverFault("DEADLINE_EXCEEDED"), checkClipboard: false)
        let unknown = DriverRequest(9)
        var receipt = DriverFault("ACTION_UNCONFIRMED")
        receipt.disposition = ["delivery": "unknown", "retry": "read-first", "personTookOver": true]
        _ = runtime.reply(unknown, error: receipt)
        let personState = DriverRequest(10, admitted: false, effect: false, issued: false, stopBound: false)
        _ = runtime.reply(personState, result: ["personTookOver": true, "token": "read-evidence"])
        let pointerPause = DriverRequest(11, admitted: false, effect: false, issued: false)
        pointerPause.gatePersonHistory?.observe(.pointer, at: 1)
        _ = runtime.reply(pointerPause, result: ["personPaused": true, "delivery": "not-sent", "retry": "read-first"])
        let takeover = DriverRequest(15, admitted: false, effect: false, issued: false, stopBound: false)
        takeover.isGateOpenEnvelope = true
        let denial = DriverPersonWatch.historyRefusal()
        let rawOpen = runtime.replyEnvelope(takeover, error: denial, checkClipboard: false)["error"] as? DriverObject
        _ = runtime.reply(takeover, error: denial)
        let beforeSeal = DriverRequest(16, admitted: false, effect: false, issued: false, stopBound: false)
        beforeSeal.isGateOpenEnvelope = true
        var personSamples = 0
        beforeSeal.openPublication = (runtime.userStop.gateOpenStopRevision!, {
            personSamples += 1
            if runtime.output.try() { runtime.output.unlock(); return false }
            return true
        })
        _ = runtime.reply(beforeSeal, result: ["modal": NSNull()])
        let stoppedOpen = DriverRequest(17, admitted: false, effect: false, issued: false, stopBound: false)
        stoppedOpen.isGateOpenEnvelope = true
        stoppedOpen.openPublication = (runtime.userStop.gateOpenStopRevision!, { false })
        _ = runtime.userStop.enqueue(90)
        runtime.userStop.cancel(90)
        runtime.userStop.end(90)
        try runtime.userStop.receive(["protocol": driverProtocol, "platform": "darwin", "nonce": runtime.nonce,
                                      "control": "prompt"], nonce: runtime.nonce)
        precondition(!runtime.userStop.stopped)
        _ = runtime.reply(stoppedOpen, result: ["modal": NSNull()])
        let pointerBlocked = DriverRequest(18, action: true, effect: false)
        pointerBlocked.gatePersonHistory?.observeTap(.pointer, sequence: 1, at: 1)
        _ = runtime.reply(pointerBlocked, error: DriverFault("SCREEN_LOCKED"))
        let keyboardBlocked = DriverRequest(19, action: true, effect: false)
        keyboardBlocked.gatePersonHistory?.observeTap(.pointer, sequence: 1, at: 1)
        keyboardBlocked.gatePersonHistory?.observeTap(.keyboard, sequence: 2, at: 2)
        _ = runtime.reply(keyboardBlocked, error: DriverFault("SECURE_INPUT_ACTIVE"))
        var latch = DriverFault("PERSON_TOOK_OVER", site: .personPersonTookOver)
        latch.disposition["personTookOver"] = true
        let prePost = DriverRequest(20, action: true, effect: false)
        _ = runtime.reply(prePost, error: latch)
        let post = DriverRequest(21, action: true)
        _ = runtime.reply(post, error: latch)
        let queued = DriverRequest(22, action: true, effect: false)
        queued.gatePersonHistory?.observeTap(.pointer, sequence: 2, at: 2)
        _ = runtime.reply(queued, error: DriverFault("SCREEN_LOCKED"))
        let loss = DriverRequest(23, action: true)
        loss.gatePersonHistory?.observe(.uncertain, at: 1)
        precondition(loss.gatePersonHistory?.recordEffectStart() == false)
        _ = runtime.reply(loss, result: ["charactersDelivered": 3])
        let touched = DriverRequest(24, action: true)
        touched.gatePersonHistory?.observe(.pointer, at: 1)
        touched.gatePersonHistory?.observe(.uncertain, at: 2)
        _ = runtime.reply(touched, result: ["charactersDelivered": 3])
        let escaped = DriverRequest(25, watched: true, action: true)
        escaped.personWatch?.escapeStopped = true
        _ = runtime.reply(escaped, result: ["charactersDelivered": 3])
        let gateLoss = DriverRequest(26, action: true)
        gateLoss.gatePersonHistory?.observe(.uncertain, at: 1)
        _ = runtime.reply(gateLoss, error: DriverPersonWatch.historyRefusal())
        let result: DriverObject = ["loser": loser == nil, "boundedWatchdog": watchdogDidNotSample,
            "handoff": [rejectsWrong, forwardsRight, consumed],
            "openDisposition": rawOpen?["delivery"] as? String ?? "missing", "openPersonSamples": personSamples,
            "events": [late, stopped, tooLarge, expired, selection, beforeSelection, denied, unknown, personState, pointerPause,
                       takeover, beforeSeal, stoppedOpen,
                       pointerBlocked, keyboardBlocked, prePost, post, queued, loss, touched, escaped, gateLoss].map { $0.actionEvent!.observed! }]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
