import Foundation
import Darwin
import ApplicationServices
let driverProtocol = "sleight.driver/1"
// API 2 reads accept reuseIfUnchanged (0 seeds a proof). Read results carry
// reused: Bool; only a verified reuse keeps its previous readId and native map.
let driverLineLimit = 64 * 1024 * 1024
// Only the authenticated parent channel supplies this identity. Evaluated code
// has no renderer or lease fields in the parent safety request schema.
struct DriverRendererWireLease: Equatable {
    let pid: Int
    let processStart: String
    let bundleID: String
    let token: String
    static func envelope(_ params: DriverObject, read: Bool) throws -> DriverObject {
        let expected: Set<String> = read ? ["renderer", "lease"] : ["lease"]
        guard let args = params["args"] as? [Any], args.count == 1,
              let object = args[0] as? DriverObject,
              Set(object.keys) == expected,
              !read || driverBoolean(object["renderer"]) == true else { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams) }
        return object
    }
    init(_ value: Any?) throws {
        guard let value = value as? DriverObject,
              Set(value.keys) == ["pid", "processStart", "bundleId", "token"],
              let pid = driverInteger(value["pid"]), pid > 0, pid <= Int(Int32.max),
              let start = value["processStart"] as? String, start.utf8.count <= 64,
              start.range(of: "\\A[0-9]+[.][0-9]+\\z", options: .regularExpression) != nil,
              let bundle = value["bundleId"] as? String,
              bundle.range(of: "\\A[A-Za-z0-9._+-]{1,255}\\z", options: .regularExpression) != nil,
              let token = value["token"] as? String, token.utf8.count >= 1, token.utf8.count <= 128,
              token.range(of: "\\A[A-Za-z0-9-]+\\z", options: .regularExpression) != nil else {
            throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams2)
        }
        self.pid = pid; processStart = start; bundleID = bundle; self.token = token
    }
}

// Foundation accepts repeated object keys. Scan the JSON grammar before decoding,
// comparing decoded keys so escaped aliases cannot hide duplicates.
struct DriverJSON {
    let bytes: [UInt8]
    var offset = 0
    mutating func whitespace() { while offset < bytes.count && [9, 10, 13, 32].contains(bytes[offset]) { offset += 1 } }
    mutating func string() throws -> String {
        let start = offset
        guard offset < bytes.count, bytes[offset] == 34 else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol) }
        offset += 1
        while offset < bytes.count {
            let byte = bytes[offset]; offset += 1
            if byte == 92 { offset += 1; continue }
            if byte == 34 {
                let data = Data([91] + Array(bytes[start..<offset]) + [93])
                guard let array = try JSONSerialization.jsonObject(with: data) as? [String], let text = array.first else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol2) }
                return text
            }
        }
        throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol3)
    }
    mutating func value(_ depth: Int = 0) throws {
        guard depth < 128 else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol4) }
        whitespace()
        guard offset < bytes.count else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol5) }
        if bytes[offset] == 34 { _ = try string(); return }
        if bytes[offset] == 123 || bytes[offset] == 91 {
            let object = bytes[offset] == 123, end: UInt8 = object ? 125 : 93
            var keys = Set<String>(); offset += 1; whitespace()
            if offset < bytes.count, bytes[offset] == end { offset += 1; return }
            while true {
                whitespace()
                if object {
                    let key = try string()
                    guard keys.insert(key).inserted else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol6) }
                    whitespace()
                    guard offset < bytes.count, bytes[offset] == 58 else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol7) }
                    offset += 1
                }
                try value(depth + 1); whitespace()
                guard offset < bytes.count else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol8) }
                let separator = bytes[offset]; offset += 1
                if separator == end { return }
                guard separator == 44 else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol9) }
            }
        }
        let start = offset
        while offset < bytes.count && ![9, 10, 13, 32, 44, 93, 125].contains(bytes[offset]) { offset += 1 }
        guard offset > start else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol10) }
    }
    static func decode(_ data: Data) throws -> DriverObject {
        guard String(data: data, encoding: .utf8) != nil else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol11) }
        var parser = DriverJSON(bytes: Array(data)); try parser.value(); parser.whitespace()
        guard parser.offset == data.count, let object = try JSONSerialization.jsonObject(with: data) as? DriverObject else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol12) }
        return object
    }
}

// Copies can be created before the watch exists. Share the holder so the first
// sample and every later sticky refusal belong to the entire logical request.
private final class DriverPersonRequestState {
    let token: Any?
    var checkPointerButton: ((DriverRequest, DriverNode, CGPoint) throws -> Bool)?
    var start: Int?
    var watch: DriverPersonWatch?
    var waitedMs = 0.0
    var inputChecked = false
    var focusBeliefActive = false
    var coordinateDiagnosticEmitted = false
    var capMs: Int?
    var softDeadline: Double?
    var resuming = false
    var pauseCount = 0
    let charactersDelivered = DriverDeliveredCharacters()
    var totalCharacters = 0
    var deliveredText = ""
    var textBaseline: DriverKeyboardTarget?
    var facts: DriverPauseFacts?
    var observation: DriverObject?
    init(token: Any?) { self.token = token }
}

private final class DriverInputControl {
    private let lock = NSLock()
    let ready = DispatchSemaphore(value: 0)
    private var cancelled = false, awaiting = false, optionPolicy = false
    private var decision: Bool?
    var resolution: Bool? { lock.withLock { decision } }
    func check() throws {
        lock.lock(); defer { lock.unlock() }
        if cancelled { throw DriverFault("PERSON_TOOK_OVER", "Input was cancelled; read again.", site: .protocolInput) }
    }
    func cancel() { lock.lock(); cancelled = true; lock.unlock(); ready.signal() }
    func whileActive(_ body: () -> Bool) -> Bool { lock.withLock { !cancelled && body() } }
    func begin(optionPolicy: Bool = false) throws {
        try lock.withLock {
            guard !cancelled, !awaiting else { throw DriverFault("PERSON_TOOK_OVER", site: .protocolAdmissionCancelled) }
            awaiting = true; decision = nil; self.optionPolicy = optionPolicy
        }
    }
    func answer(_ allow: Bool) {
        lock.lock(); defer { lock.unlock() }
        guard awaiting else { return }
        awaiting = false
        if allow || optionPolicy { decision = allow } else { cancelled = true }
        ready.signal()
    }
}

// GLF3: AX accounting for one request. Copies share it. Counts are taken at
// the DriverNode call sites, so a fixture counts the calls a live app would get.
// A part is also a session phase: the session is sampled when a part begins,
// and the notification-driven lock check still runs before every AX call.
final class DriverAXReceipt {
    static let parts = ["bind", "window", "menu", "digest", "keyboard"]
    private let lock = NSLock()
    private var calls = [String: Int](), seconds = [String: Double](), wall = [String: Double]()
    private var current: String?
    private var since = ProcessInfo.processInfo.systemUptime
    var part: String? { lock.lock(); defer { lock.unlock() }; return current }
    func record(since began: Double) {
        DriverGuardPhases.axCopy()
        let elapsed = max(0, ProcessInfo.processInfo.systemUptime - began)
        lock.lock(); defer { lock.unlock() }
        let key = current ?? "other"
        calls[key, default: 0] += 1; seconds[key, default: 0] += elapsed
    }
    func switchTo(_ next: String?) {
        let now = ProcessInfo.processInfo.systemUptime
        lock.lock(); defer { lock.unlock() }
        if let part = current { wall[part, default: 0] += max(0, now - since) }
        current = next; since = now
    }
    // Inside a part the full session sample is due every 64 checks (each AX
    // call makes one) or 250 ms, whichever comes first.
    static let resampleChecks = 64, resampleSeconds = 0.25
    // A failed in-part sample (lock, off console, login not done) holds for
    // the rest of the request. The walk catches faults row by row, so without
    // the latch it would go on reading until the next sample.
    private var failure: Error?
    var latched: Error? { lock.lock(); defer { lock.unlock() }; return failure }
    func latch(_ error: Error) { lock.lock(); if failure == nil { failure = error }; lock.unlock() }
    private var checksSinceSample = 0
    private var sampledAt = ProcessInfo.processInfo.systemUptime
    func sampled() {
        lock.lock(); defer { lock.unlock() }
        checksSinceSample = 0; sampledAt = ProcessInfo.processInfo.systemUptime
    }
    func sampleDue() -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        lock.lock(); defer { lock.unlock() }
        checksSinceSample += 1
        guard checksSinceSample >= Self.resampleChecks || now - sampledAt >= Self.resampleSeconds else { return false }
        checksSinceSample = 0; sampledAt = now
        return true
    }
    var object: DriverObject {
        let now = ProcessInfo.processInfo.systemUptime
        lock.lock(); defer { lock.unlock() }
        var result: DriverObject = ["axCalls": calls.values.reduce(0, +),
            "axMs": seconds.values.reduce(0, +) * 1000, "otherCalls": calls["other"] ?? 0]
        for part in Self.parts {
            result[part + "Calls"] = calls[part] ?? 0
            result[part + "Ms"] = ((wall[part] ?? 0) + (current == part ? max(0, now - since) : 0)) * 1000
        }
        return result
    }
}

// GLF3: action names, descriptions and settable answers for one read. Only a
// clean answer (success or unsupported) is kept, so a strict caller never
// receives a value that hid an AX fault. readTree removes it before its final
// reuse digest, which must read live.
final class DriverAXCache {
    var settable = [DriverSettleNodeKey: [String: Bool]]()
    var actions = [DriverSettleNodeKey: [(label: String, action: String)]]()
    var hits = 0
}

final class DriverRequest {
    let id: Int
    let method: String
    // Keep dispatch metadata distinct from Objective-C implementation lookup.
    var operation: String { method }
    var textMoveFault: DriverFault?
    var gateOperation: String { operation }
    let params: DriverObject
    private(set) var openRead: (pid: Int, since: Double, first: Bool)?
    // The parent's clearance is usable only by the reveal handler. Other
    // click routes keep their own parameter contracts and proofs.
    let revealPress: Int?
    // The person has set a site limit, so a tree names its pages' addresses. Parent metadata, stripped like openRead.
    let sites: Bool
    private(set) var ordinaryRows = false
    private(set) var fullReadAdmission: DriverRequest?
    let inputReadLineage: DriverGateReadLineage?
    let keyboardReadLineage: DriverGateReadLineage?
    let coordinateReadLineage: DriverGateReadLineage?
    fileprivate let hardDeadline: Double
    var deadline: Double { min(hardDeadline, personState.softDeadline ?? hardDeadline) }
    let context: DriverObject?
    var walkDeadline: Double?
    let axReceipt: DriverAXReceipt
    var axCache: DriverAXCache?
    // Only a paired settle + read can consume a private observation.
    var liveReadParams: DriverObject?
    var stagedReadID: Int?
    // Internal menu-leaf scope only. Wire parameters cannot set this allowance.
    var menuCommandPress = false
    var pressTarget: DriverNode?
    var stopRequested: Bool {
        do { try stopCheck?(); return false }
        catch { return (error as? DriverFault)?.code == "USER_STOPPED" }
    }
    // GLS5 F5: the parent granted this action on the call's own sheet record.
    var ownSheet: Int?
    var addressBurst = false
    private var sessionCheck: (() throws -> Void)?
    private var sessionLockCheck: (() throws -> Void)?
    var stopCheck: (() throws -> Void)?
    var keyboardResponderCache: DriverKeyboardResponderCache?
    var standaloneTreeRead: Bool {
        // Capture binds under its own name, then calls getAXState. Renderer
        // lease arguments on those reads are distinct from keyboard input.
        let reads = ["getAXState", "getAXStateAndScreenshot", "getScreenshot"]
        if operation == "resolveApp" && inputState.operation == operation { return driverBoolean(params["launch"]) == false }
        // A full post-action read settles first. An input's own settle still needs focus.
        return reads.contains(inputState.operation) && (operation == "settle" || reads.contains(operation))
    }
    // Last map object verified against the live coordinate hit before input.
    var keyboardCoordinateElement: DriverElement?
    // Repeated coordinate checks in one call must keep the same live hit.
    var coordinateVerifiedHit: DriverNode?
    var checkPointerButton: ((DriverRequest, DriverNode, CGPoint) throws -> Bool)? {
        get { personState.checkPointerButton }
        set { personState.checkPointerButton = newValue }
    }
    var windowObservation: [DriverObject]?
    var unresolvedDialogs: (epoch: UInt64, hosts: [String: String])?
    var pointerTrace: DriverPointerTrace?; private(set) var observingCompletedClick = false
    var inputRelease: DriverInputRelease?
    var coordinateDiagnosticEmitted: Bool {
        get { personState.coordinateDiagnosticEmitted }
        set { personState.coordinateDiagnosticEmitted = newValue }
    }
    var focusBeliefActive: Bool {
        get { personState.focusBeliefActive }
        set { personState.focusBeliefActive = newValue }
    }
    var personUnitRetry: (() throws -> Void)?
    var personUnitCheck: (() throws -> Void)?
    var aimAgain: (() throws -> Void)?
    var lentWindow: (window: DriverNode, bound: DriverBoundWindow, pauses: Int)?
    var priorInput: DriverLastInput?, thisInput: DriverLastInput?, followed: DriverNode?
    func resumePersonInput() throws {
        guard !personResuming, let watch = personWatch else { return }
        try checkGateRevocations()
        let wasActive = inputRelease?.unitActive == true || inputRelease?.personInterruptedUnit == true
        if inputRelease?.isYielding != true && gatePersonHistory?.verdict != .pointerPause {
            do { try watch.checkPostLatch(); return }
            catch let fault as DriverFault where fault.code == "PERSON_TOOK_OVER" {
                watch.touch()
                inputRelease?.preparePersonWait()
            }
        }
        if let retry = personUnitRetry {
            try retry()
        } else {
            // Scoped operations have a PID watch but no ordinary window binding.
            inputRelease?.preparePersonWait()
            personResuming = true
            defer { personResuming = false }
            repeat {
                try watch.checkLatch()
                waitedForPersonMs += try watch.waitForQuiet(remaining: { self.personWaitRemaining },
                    checkpoint: { try self.check() }, waiting: { _ in self.actionEvent?.waitingForPerson() })
                guard let history = gatePersonHistory, history.verdict == .pointerPause else { break }
                if let quiet = watch.proveGateQuiet(), history.resume(quiet) { break }
            } while true
            try inputRelease?.resumePerson()
        }
        if wasActive { try inputRelease?.beginUnit() }
    }
    func beginPersonUnit() throws {
        while true {
            try check()
            try resumePersonInput()
            if inputRelease?.unitActive != true { try personUnitCheck?() }
            do { try inputRelease?.beginUnit(); return }
            catch let fault as DriverFault where fault.code == "PERSON_TOOK_OVER" {
                guard let retry = personUnitRetry else { throw fault }
                try retry()
            }
        }
    }
    private let personState: DriverPersonRequestState
    var personToken: Any? { personState.token }
    var personStart: Int? { personState.start }
    var personInputChecked: Bool {
        get { personState.inputChecked }
        set { personState.inputChecked = newValue }
    }
    var personWaitCapMs: Int? {
        get { personState.capMs }
        set { personState.capMs = newValue }
    }
    func beginPersonWait() {}
    var personResuming: Bool { get { personState.resuming } set { personState.resuming = newValue } }
    var personPauseCount: Int { get { personState.pauseCount } set { personState.pauseCount = newValue } }
    var personCharactersDelivered: Int { personState.charactersDelivered.count }
    var personDeliveredText: String { personState.deliveredText }
    var personObservation: DriverObject? { get { personState.observation } set { personState.observation = newValue } }
    var personFacts: DriverPauseFacts? { get { personState.facts } set { personState.facts = newValue } }
    var personTextBaseline: DriverKeyboardTarget? { get { personState.textBaseline } set { personState.textBaseline = newValue } }
    func deliveredCharacter(_ text: String) {
        personState.deliveredText += text; personState.charactersDelivered.add(text.unicodeScalars.count)
        personFacts?.recordTextEffect(self)
    }

    // Cancellation and checkpoint replies arrive on the authenticated stdin
    // reader, independently of the serial action queue.
    private let control: DriverInputControl
    var parentAdmission: (() throws -> Void)?
    fileprivate var operationMailbox: DriverOperation?
    fileprivate var progressReply: ((Data) -> Void)?
    fileprivate var progressNotify: ((Int, String, DriverObject) -> Void)?
    var selectOptionPolicy: (([String]) throws -> Bool)?
    var launchAdmission: (() throws -> Void)?
    func checkParentAdmission() throws { try parentAdmission?(); try control.check() }
    // Stop and a cancel only, cheap enough for every node of a scan.
    func checkStop() throws { try control.check(); try stopCheck?() }
    func cancelInput() { control.cancel() }
    func whileInputActive(_ body: () -> Bool) -> Bool { control.whileActive(body) }
    func authorizeInput(_ allow: Bool) { control.answer(allow) }
    func awaitParentAdmission(_ notify: () -> Void) throws {
        _ = try awaitAdmission(optionPolicy: false, notify)
    }
    private func awaitAdmission(optionPolicy: Bool, _ notify: () -> Void) throws -> Bool {
        try control.begin(optionPolicy: optionPolicy); notify()
        while true {
            try check()
            if let answer = control.resolution { return answer }
            _ = control.ready.wait(timeout: .now() + 0.020)
        }
    }
    func awaitSelectOptions(_ labels: [String], _ notify: () -> Void) throws -> Bool {
        guard (1...64).contains(labels.count), labels.allSatisfy({ $0.utf8.count <= 1024 }) else {
            return false
        }
        return try awaitAdmission(optionPolicy: true, notify)
    }
    var waitedForPersonMs: Double {
        get { personState.waitedMs }
        set { personState.waitedMs = newValue }
    }
    var personWatch: DriverPersonWatch? {
        get { personState.watch }
        set { personState.watch = newValue }
    }
    private final class InputAdmission {
        let lock = NSLock()
        let operation: String
        let arguments: [Any]
        let parameters: DriverObject
        init(operation: String, parameters: DriverObject) {
            self.operation = operation; self.parameters = parameters
            arguments = parameters["args"] as? [Any] ?? []
        }
        var admitted = false
        var windowBinding: (core: ObjectIdentifier, bound: DriverBoundWindow)?
        let spaceMembership = DriverSpaceMembership()
        var personHistory: DriverGatePersonHistory?
        var clipboardWatch: DriverClipboardWatch?
        var clipboardAdmission: DriverClipboardWatch.Admission?
        var clipboardFailure: DriverFault?
        var clipboardChangedBeforePause = false
        var retireKeyboardClaims: (() -> Void)?
        var browserPosts = 0; var completedClick: DriverCompletedClick?
        var lastBrowserPost: Double?
        var ticket: DriverInputTicket?
        var gateRuntime: DriverGateRuntime?
        var openPublication: (stopRevision: UInt64, personChanged: () -> Bool)?
        var gateFinished = false
        var gateSelectedText: DriverTextSnapshot?
        var windowSelectionAttempted = false
        var secureInput: ((Int32?) -> Bool)?
        var secureTarget: Int32?
    }
    private let inputState: InputAdmission
    var spaceMembership: DriverSpaceMembership { inputState.spaceMembership }
    let actionEvent: DriverActionState?
    func cachedWindowBinding(_ core: DriverCore, id: String, start: String) -> DriverBoundWindow? {
        inputState.lock.withLock {
            guard let entry = inputState.windowBinding, entry.core == ObjectIdentifier(core),
                  entry.bound.window["windowId"] as? String == id,
                  entry.bound.window["processStart"] as? String == start else { return nil }
            return entry.bound
        }
    }
    func cacheWindowBinding(_ bound: DriverBoundWindow, core: DriverCore) {
        inputState.lock.withLock { inputState.windowBinding = (ObjectIdentifier(core), bound) }
        if let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)) { noteInputTarget(pid) }
    }
    // The approved app's process, for the secure-input owner check (strip2 F1).
    func noteInputTarget(_ pid: Int32) {
        inputState.lock.withLock { inputState.secureTarget = pid }
    }
    func invalidateWindowBinding() {
        windowObservation = nil
        inputState.lock.withLock { inputState.windowBinding = nil }
    }
    var gatePersonHistory: DriverGatePersonHistory? { inputState.lock.withLock { inputState.personHistory } }
    func startGatePersonHistory(_ history: DriverGatePersonHistory) {
        inputState.lock.withLock { if inputState.personHistory == nil { inputState.personHistory = history } }
    }
    var inputTicketOwner: ObjectIdentifier { ObjectIdentifier(inputState) }
    var gateRuntime: DriverGateRuntime? { inputState.lock.withLock { inputState.gateRuntime } }
    var openPublication: (stopRevision: UInt64, personChanged: () -> Bool)? { inputState.lock.withLock { inputState.openPublication } }
    func pinOpenPublication(_ stopRevision: UInt64, personChanged: @escaping () -> Bool) {
        inputState.lock.withLock { inputState.openPublication = (stopRevision, personChanged) }
    }
    var isGateOpenEnvelope: Bool { operation == "appModals" && params["openEnvelope"] != nil }
    var admittedGateInput: DriverInputTicket? { inputState.lock.withLock { inputState.ticket } }
    var acceptsCoordinateReadID: Bool {
        if ["click", "doubleClick", "rightClick"].contains(operation) { return true }
        guard let args = params["args"] as? [Any] else { return false }
        return operation == "scroll" && args.first is [Any] || operation == "drag" && args.contains { $0 is [Any] }
    }
    var gateSelectedText: DriverTextSnapshot? { inputState.lock.withLock { inputState.gateSelectedText } }
    func bindGateSelectedText(_ proof: DriverTextSnapshot) {
        inputState.lock.withLock {
            if inputState.operation == "paste", inputState.gateSelectedText == nil {
                inputState.gateSelectedText = proof
            }
        }
    }
    func sealGateAdmission() { inputState.lock.withLock { inputState.gateFinished = true } }
    func checkGateIngress() throws {
        guard !inputState.lock.withLock({ inputState.gateFinished }),
              method == inputState.operation, let args = params["args"] as? [Any],
              NSArray(array: inputState.arguments).isEqual(to: args) else {
            throw DriverInputTicket.missing("gate-ingress")
        }
    }
    #if !SLEIGHT_DRIVER_GATE_MINIMAL
    func gateScopedIngress() throws -> (purpose: DriverGateScopedPurpose, parameters: DriverObject)? {
        let original = inputState.parameters
        guard !inputState.lock.withLock({ inputState.gateFinished }), operation == inputState.operation else {
            throw DriverInputTicket.missing("gate-ingress")
        }
        guard let purpose = try DriverGateScopedPurpose.from(operation: inputState.operation, parameters: original) else { return nil }
        // The caller supplies the original request or a duration-only copy.
        // All subsequent scoped checks use the original authenticated values.
        guard NSDictionary(dictionary: original).isEqual(to: params) else {
            throw DriverInputTicket.missing("gate-scope-ingress")
        }
        return (purpose, original)
    }
    // Call after the route's existing admission and before entering a
    // legacy registry dispatch closure, while AX is still outside its lock.
    func requireGateTicket() throws -> DriverGateTicket {
        guard admittedGateInput != nil else { throw DriverInputTicket.missing("not-admitted") }
        return try DriverGate.admit(self)
    }
    #endif
    func attachGateRuntime(_ runtime: DriverGateRuntime) {
        inputState.lock.withLock { inputState.gateRuntime = runtime }
    }
    // The decision lock can check the authenticated in-memory revocations.
    // Session sampling and AX work stay outside it.
    func checkGateRevocations() throws {
        try control.check()
        try stopCheck?()
        try sessionLockCheck?()
        try gateRuntime?.checkDesktop()
    }
    fileprivate func bindOperation(to parent: DriverRequest) {
        // Never sample the session or send AX while the gate decision lock is held.
        sessionCheck = parent.sessionCheck
        sessionLockCheck = parent.sessionLockCheck
        stopCheck = {
            try parent.checkGateRevocations()
            try parent.personWatch?.checkLatch()
            guard parent.remaining > 0 else {
                throw DriverPersonWatch.historyRefusal()
            }
        }
    }
    func checkGateCleanupSession(allowSample: Bool = false) throws {
        try (sessionLockCheck ?? (allowSample ? sessionCheck : nil))?()
    }
    var inputAdmitted: Bool { inputState.lock.lock(); defer { inputState.lock.unlock() }; return inputState.admitted }
    func retireKeyboardClaimsOnAdmission(_ retire: @escaping () -> Void) { inputState.retireKeyboardClaims = retire }
    func recordBrowserPost() {
        inputState.lock.lock()
        defer { inputState.lock.unlock() }
        inputState.browserPosts += 1
        inputState.lastBrowserPost = ProcessInfo.processInfo.systemUptime
    }
    var browserPostReceipt: (count: Int, last: Double)? {
        inputState.lock.withLock {
            inputState.lastBrowserPost.map { (inputState.browserPosts, $0) }
        }
    }
    func watchClipboard(_ watch: DriverClipboardWatch) { inputState.clipboardWatch = watch }
    // strip2 F6 (protection 2): a modifier the person holds is their touch. The
    // action waits until they let go, then continues. check() keeps Stop, Escape
    // and the request deadline ending the wait at once.
    func waitForPersonModifiers(_ held: () -> Bool, pause: (Double) -> Void = { Thread.sleep(forTimeInterval: $0) }) throws {
        guard held() else { return }
        let began = ProcessInfo.processInfo.systemUptime
        defer { waitedForPersonMs += max(0, ProcessInfo.processInfo.systemUptime - began) * 1000 }
        repeat { try check(); pause(0.02) } while held()
    }
    func admitClipboardBaseline() throws { try inputState.clipboardWatch?.admit(&inputState.clipboardAdmission) }
    // A person pause keeps any change this action already made, then hands the
    // clipboard to the person: their copy during the pause never refuses (strip2 F4).
    func beginClipboardPause() throws {
        guard let admission = inputState.clipboardAdmission else { return }
        if try inputState.clipboardWatch?.changed(admission) == true { inputState.clipboardChangedBeforePause = true }
    }
    func rebaseClipboardAfterPause() throws { try inputState.clipboardWatch?.rebase(&inputState.clipboardAdmission) }
    @discardableResult
    func admitInput() throws -> DriverInputTicket {
        return try admitInput(observeLaunch: { try launchAdmission?() })
    }
    func checkRepeatedKeyAdmission() throws {
        try launchAdmission?()
        if ["typeText", "pressKey", "modifiers"].contains(method) { try personWatch?.admitPIDRoute() }
    }
    @discardableResult
    func admitConvertedInput() throws -> DriverInputTicket { try admitInput() }
    private func admitInput(observeLaunch: () throws -> Void) throws -> DriverInputTicket {
        try check()
        guard let history = gatePersonHistory else { throw DriverInputTicket.missing("person-history") }
        if history.verdict == .takenOver || personWatch == nil && history.verdict != .quiet { throw DriverPersonWatch.historyRefusal() }
        try checkClipboardAdmission()
        try observeLaunch()
        do { try inputState.clipboardWatch?.admit(&inputState.clipboardAdmission) }
        catch let fault as DriverFault {
            inputState.clipboardFailure = fault
            throw fault
        }
        if inputRelease?.unitActive != true {
            while true {
                do {
                    try personWatch?.admitWitness()
                    try personWatch?.checkPostLatch()
                    break
                } catch let fault as DriverFault where fault.code == "PERSON_TOOK_OVER" {
                    guard let retry = personUnitRetry else { throw fault }
                    // Admission can wait on policy or launch checks. A touch
                    // during that wait gets the same quiet and fresh proof as
                    // a touch before admission, before any effect is sent.
                    try retry()
                }
            }
        }
        if ["typeText", "pressKey", "modifiers"].contains(method) { try personWatch?.admitPIDRoute() }
        inputState.lock.lock(); inputState.admitted = true; inputState.lock.unlock()
        inputState.retireKeyboardClaims?()
        actionEvent?.admit()
        if inputRelease?.unitActive != true { try personWatch?.checkPostLatch() }
        return issueInputTicket()
    }
    func checkClipboardAdmission() throws {
        if let fault = inputState.clipboardFailure { throw fault }
    }
    func finishClipboard() throws -> Bool {
        guard inputAdmitted else { return false }
        let changed = try inputState.clipboardWatch?.finish(inputState.clipboardAdmission) ?? false
        return changed || inputState.clipboardChangedBeforePause
    }
    // CPD1 is disabled. A future compound must use this between steps, with
    // copies sharing admission, before it can admit the next step.
    func checkClipboardStep(after step: Int) throws {
        guard let admission = inputState.clipboardAdmission,
              try inputState.clipboardWatch?.changed(admission) == true else { return }
        var fault = DriverFault("CLIPBOARD_CHANGED", site: .protocolClipboardChanged)
        fault.disposition = ["delivery": "sent-unverified", "retry": "read-first",
            "clipboardChanged": true, "step": step]
        throw fault
    }
    static let actionMethods = ["click", "doubleClick", "rightClick", "scroll", "drag", "typeText", "pressKey", "modifiers",
        "setValue", "selectText", "performSecondaryAction", "paste", "stuckMenuEscape"]
    var isAction: Bool { Self.actionMethods.contains(method) }
    var bindsInputStop: Bool {
        if isAction || operation == "localTool" || operation == "recoverMenuBelief" || operation == "operation" { return true }
        #if SLEIGHT_DRIVER_GATE_MINIMAL
        return false
        #else
        // Include scoped launches and renderer writes from receipt through
        // publication. Plain app lookups and inventory have no effect scope.
        return (try? gateScopedIngress()) != nil
        #endif
    }
    var maySendInput: Bool {
        if isAction { return true }
        switch method {
        case "operation", "localTool", "recoverMenuBelief", "resolveApp", "getApp", "rendererRestore", "rendererHold": return true
        case "getAXState", "getAXStateAndScreenshot": return params["args"] != nil
        default: return false
        }
    }
    var allowLocked: Bool { driverBoolean(params["allowLocked"]) ?? false }
    func fullReadTreeRequest(_ params: DriverObject) -> DriverRequest {
        let copy = DriverRequest(copying: self, method: operation, params: params)
        if params["args"] != nil { copy.fullReadAdmission = fullReadAdmission ?? self }
        return copy
    }
    init(copying request: DriverRequest, method operation: String, params: DriverObject, reserving seconds: Double = 0) {
        id = request.id; method = operation; self.params = params; hardDeadline = request.hardDeadline - max(0, seconds); context = request.context
        revealPress = request.revealPress; sites = request.sites
        ordinaryRows = request.ordinaryRows
        inputReadLineage = request.inputReadLineage.flatMap { $0.read == driverInteger(params["readId"]) ? $0 : nil }
        keyboardReadLineage = request.keyboardReadLineage.flatMap { $0.read == driverInteger(params["keyboardReadId"]) ? $0 : nil }
        coordinateReadLineage = request.coordinateReadLineage.flatMap { $0.read == driverInteger(params["coordinateReadId"]) ? $0 : nil }
        axReceipt = request.axReceipt; axCache = request.axCache
        sessionCheck = request.sessionCheck; sessionLockCheck = request.sessionLockCheck
        stopCheck = request.stopCheck
        inputRelease = request.inputRelease
        personUnitRetry = request.personUnitRetry; personUnitCheck = request.personUnitCheck
        personState = request.personState
        inputState = request.inputState
        pointerTrace = request.pointerTrace
        actionEvent = request.actionEvent
        control = request.control; parentAdmission = request.parentAdmission; launchAdmission = request.launchAdmission
        selectOptionPolicy = request.selectOptionPolicy
        ownSheet = request.ownSheet
    }
    // A notification refresh never inherits a previous request's authority,
    // reply channel, deadline, input ticket or per-call AX cache.
    init(observing binding: DriverObject) {
        id = 0; method = "getAXState"; params = binding; sites = false
        hardDeadline = ProcessInfo.processInfo.systemUptime + 0.300
        context = nil; revealPress = nil; actionEvent = nil
        inputReadLineage = nil; keyboardReadLineage = nil; coordinateReadLineage = nil
        axReceipt = DriverAXReceipt()
        personState = DriverPersonRequestState(token: nil)
        inputState = InputAdmission(operation: method, parameters: binding)
        control = DriverInputControl()
    }
    init(_ object: DriverObject, nonce: String, previous: Int) throws {
        let required = Set(["protocol", "platform", "nonce", "id", "method", "params", "deadline"])
        let start = driverInteger(object["personStart"])
        guard required.isSubset(of: Set(object.keys)), Set(object.keys).isSubset(of: required.union(["context", "readLineages", "personStart"])),
              object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
              object["nonce"] as? String == nonce, let id = driverInteger(object["id"]), id > previous,
              let operation = object["method"] as? String, !operation.isEmpty,
              var params = object["params"] as? DriverObject, let wall = driverInteger(object["deadline"]),
              object["personStart"] == nil || ((start ?? 0) > 0 && Self.actionMethods.contains(operation) &&
                  params["personToken"] == nil) else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol13) }
        let now = Date().timeIntervalSince1970 * 1000
        let remaining = Double(wall) - now
        // Strip the parent's read marker before the ordinary method schema
        // and renderer admission. Use the same clock mapping as the deadline.
        if let marker = params["openRead"] as? [Any],
           marker.count == 2 || (marker.count == 3 && driverInteger(marker[2]) == 1),
           operation == "verifyWindowIdentity" || operation == "getAXState" ||
             (operation == "resolveApp" && driverBoolean(params["launch"]) == false),
           let pid = driverInteger(marker[0]), pid > 1, pid <= Int(Int32.max),
           let start = driverInteger(marker[1]), start > 0 {
            openRead = (pid, ProcessInfo.processInfo.systemUptime - (now - Double(start)) / 1000, marker.count == 3)
            params.removeValue(forKey: "openRead")
        }
        sites = driverBoolean(params.removeValue(forKey: "sites")) == true
        ordinaryRows = driverBoolean(params.removeValue(forKey: "ordinaryRows")) == true
        guard remaining <= Double(driverMaxBudgetMs) else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol14) }
        if let raw = object["context"] {
            guard let context = raw as? DriverObject, Set(context.keys).isSubset(of: ["session", "turn", "call", "addressRecorder"]),
                  context.values.allSatisfy({ value in
                      guard let text = value as? String else { return false }
                      return text.unicodeScalars.count <= 128 && !text.unicodeScalars.contains(where: {
                          CharacterSet.controlCharacters.contains($0) || $0.value == 0x2028 || $0.value == 0x2029
                      })
                  }) else { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol15) }
            self.context = context
        } else { self.context = nil }
        func invalidLineage() -> DriverFault { DriverFault("DRIVER_PROTOCOL", site: .protocolReadLineage) }
        let lineages: DriverObject
        if let raw = object["readLineages"] {
            guard let parsed = raw as? DriverObject, Set(parsed.keys).isSubset(of: ["input", "keyboard", "coordinate"]) else {
                throw invalidLineage()
            }
            lineages = parsed
        } else {
            lineages = [:]
        }
        func lineage(_ name: String, _ parameter: String) throws -> DriverGateReadLineage? {
            guard let raw = lineages[name] else { return nil }
            guard let token = raw as? String, token.utf8.count <= 96,
                  let proof = DriverGateReadLineage(token: token), proof.read == driverInteger(params[parameter]) else {
                throw invalidLineage()
            }
            return proof
        }
        inputReadLineage = try lineage("input", "readId")
        keyboardReadLineage = try lineage("keyboard", "keyboardReadId")
        coordinateReadLineage = try lineage("coordinate", "coordinateReadId")
        self.id = id; method = operation
        if operation == "click", let row = driverInteger(params["revealPress"]), row > 0,
           (params["args"] as? [Any])?.count == 1,
           !["bound", "checkoutURL", "ownSheet", "selectOption", "coordinateReadId"].contains(where: { params[$0] != nil }) {
            revealPress = row
            self.params = params.filter { $0.key != "revealPress" }
        } else {
            revealPress = nil
            self.params = params
        }
        axReceipt = DriverAXReceipt()
        personState = DriverPersonRequestState(token: params["personToken"])
        personState.start = start
        inputState = InputAdmission(operation: operation, parameters: params)
        control = DriverInputControl()
        actionEvent = Self.actionMethods.contains(operation) && DriverActionPipe.shared.enabled
            ? DriverActionState(id: id, method: operation, args: params["args"] as? [Any] ?? []) : nil
        hardDeadline = ProcessInfo.processInfo.systemUptime + max(0, remaining) / 1000
    }
    var remaining: Double { max(0, deadline - ProcessInfo.processInfo.systemUptime) }
    func boundedGateRead(before end: Double) -> DriverRequest {
        DriverRequest(copying: self, method: operation, params: params, reserving: max(0, hardDeadline - end))
    }
    var personWaitRemaining: Double { max(0, hardDeadline - ProcessInfo.processInfo.systemUptime) }
    func check() throws {
        try control.check()
        try stopCheck?()
        try personWatch?.checkLatch()
        if remaining <= 0 {
            throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .protocolDeadlineExceeded2)
        }
        // Inside a read part the session dictionary is sampled at the part's
        // edges and every 64 checks or 250 ms. The lock notification state is
        // still checked on every call.
        if let failure = axReceipt.latched { throw failure }
        if axReceipt.part != nil, let lock = sessionLockCheck {
            if axReceipt.sampleDue() { try sampleSession() } else { try lock() }
        } else { try sessionCheck?() }
    }
    private func sampleSession() throws {
        do { try sessionCheck?() } catch { axReceipt.latch(error); throw error }
    }
    // Begins a read part (nil ends it) with a fresh full session sample.
    @discardableResult
    func enterPart(_ part: String?) throws -> String? {
        let previous = axReceipt.part
        axReceipt.switchTo(part)
        if let failure = axReceipt.latched { throw failure }
        try sampleSession()
        axReceipt.sampled()
        return previous
    }
    func pause(_ seconds: Double) throws {
        let end = ProcessInfo.processInfo.systemUptime + max(0, seconds)
        repeat {
            try check()
            let left = end - ProcessInfo.processInfo.systemUptime
            if left <= 0 { return }
            Thread.sleep(forTimeInterval: min(0.02, left, remaining))
        } while true
    }
    func withSessionCheck<T>(_ check: @escaping () throws -> Void, lock: (() throws -> Void)? = nil,
                             _ body: () throws -> T) rethrows -> T {
        let previous = sessionCheck, previousLock = sessionLockCheck
        sessionCheck = check; sessionLockCheck = lock
        defer { sessionCheck = previous; sessionLockCheck = previousLock }
        return try body()
    }
    func keys(_ required: Set<String>, optional: Set<String> = []) throws {
        let common: Set<String> = isAction ? ["allowLocked", "read"] : ["allowLocked"]
        if let field = required.subtracting(params.keys).sorted().first { throw invalidParams(field) }
        if let field = Set(params.keys).subtracting(required.union(optional).union(common)).sorted().first { throw invalidParams(field) }
        if params["allowLocked"] != nil && driverBoolean(params["allowLocked"]) == nil { throw invalidParams("allowLocked") }
        if isAction, let read = params["read"] { guard ["full", "none"].contains(read as? String ?? "") else { throw invalidParams("read") } }
    }
    func invalidParams(_ field: String) -> DriverFault {
        var fault = DriverFault("INVALID_PARAMS", site: .protocolInvalidParams3)
        // Only fixed protocol names leave the helper. Unknown keys can contain
        // private data, so they receive the generic params name.
        let fields: Set<String> = ["windowId", "processStart", "selector", "depth", "budgetMs", "reuseIfUnchanged", "menuRequests", "args", "read", "allowLocked", "format", "scale"]
        fault.disposition["field"] = fields.contains(field) ? field : "params"
        return fault
    }
}

final class DriverRuntime {
    typealias Handler = (DriverRequest, DriverCore) throws -> DriverObject
    var checkCaptureLease: ((DriverRequest, DriverCore) throws -> Void)?
    let core: DriverCore
    let nonce: String
    private let clipboardWatch: DriverClipboardWatch
    var onEOF: () -> Void = {}
    let userStop = DriverUserStop()
    let inputRelease = DriverInputRelease(requireTicket: true)
    var releaseHeldInput: () throws -> Void = {}
    private var handlers: [String: Handler] = [:]
    private let output = NSLock()
    private let controls = NSLock()
    private var requests: [Int: DriverRequest] = [:]
    private let queue = DispatchQueue(label: "sleight.driver.requests")
    init(core: DriverCore, nonce: String, clipboardCount: (() throws -> Int)? = nil) {
        self.core = core; self.nonce = nonce
        core.person.bindEscape(userStop, releases: inputRelease)
        let fixture = core.inventory.fixture != nil
        clipboardWatch = DriverClipboardWatch(count: clipboardCount ?? (fixture ? { 0 } : DriverClipboardWatch.systemCount))
        handlers["operation"] = { [unowned self] request, _ in
            guard let channel = request.operationMailbox else { throw request.invalidParams("params") }
            return try channel.run(self)
        }
        if !fixture {
            core.liveSchedule = { [weak self] signal, delay in
                self?.queue.asyncAfter(deadline: .now() + delay) { [weak self, weak signal] in
                    guard let self, let signal, self.core.live?.signal === signal, !self.userStop.stopped else { return }
                    self.core.refreshLive(signal, stop: self.userStop)
                }
            }
        }
    }
    // Subrequests take the ordinary handler, admission, completion and
    // retirement path. Only their sealed reply goes to progress instead of stdout.
    func operationStep(_ child: DriverRequest, parent: DriverRequest,
                       execute: () throws -> DriverObject) throws -> DriverObject {
        guard let notify = parent.progressNotify, child.id > parent.id else { throw parent.invalidParams("params") }
        child.bindOperation(to: parent)
        child.inputRelease = inputRelease
        child.parentAdmission = { [weak child] in
            guard let child else { throw DriverPersonWatch.historyRefusal() }
            try child.awaitParentAdmission {
                notify(child.id, "person-wait", child.personObservation.map { ["observation": $0] } ?? [:])
            }
        }
        guard controls.withLock({ () -> Bool in
            guard requests[child.id] == nil else { return false }
            requests[child.id] = child
            return true
        }) else { throw parent.invalidParams("params") }
        defer {
            child.personWatch?.finish()
            controls.lock(); requests.removeValue(forKey: child.id); controls.unlock()
            if child.isAction { DriverRecord.shared.finishInput(request: child, core: core) }
        }
        var result: DriverObject?, failure: DriverFault?, data: Data?
        child.progressReply = { data = $0 }
        do {
            try child.check()
            result = try execute()
            try child.check()
        } catch let stepFault as DriverFault { failure = stepFault }
        catch { failure = DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .protocolOperationInternal) }
        child.finishInputRequest(registry: inputRelease)
        guard reply(child, result: result, error: failure, completion: DriverCompletion(request: child.id, deadline: child.deadline)) != nil,
              !inputRelease.failed, let data else { throw DriverPersonWatch.historyRefusal(unhealthy: true) }
        return try DriverJSON.decode(data)
    }
    func handle(_ request: DriverRequest, announceNewWindows: Bool = true) throws -> DriverObject {
        if let watch = request.openRead {
            func touched() throws -> Bool {
                try core.person.checkOpenRead(pid: watch.pid, since: watch.since, first: watch.first)
            }
            _ = try touched()
            var result: DriverObject
            do { result = try handleObserved(request, announceNewWindows: announceNewWindows) }
            catch let fault as DriverFault where !fault.unhealthy &&
                ["WINDOW_NOT_FOUND", "NO_WINDOWS_AVAILABLE", "AX_UNAVAILABLE", "IDENTITY_UNVERIFIED"].contains(fault.code) {
                _ = try touched()
                throw fault
            }
            if try touched() { result["personTookOver"] = true }
            return result
        }
        return try handleObserved(request, announceNewWindows: announceNewWindows)
    }
    private func handleObserved(_ request: DriverRequest, announceNewWindows: Bool) throws -> DriverObject {
        defer { core.live?.discard() }
        let treeRead = request.operation == "getAXState" || request.operation == "getAXStateAndScreenshot"
        let marker = treeRead ? request.params["desktopObservation"] : nil
        if marker != nil && driverBoolean(marker) == nil { throw request.invalidParams("desktopObservation") }
        let observing = marker != nil || (request.operation == "getAXState" && request.params["read"] as? String == "full")
        guard request.maySendInput || observing || request.operation == "appModals" && request.params["openEnvelope"] != nil else {
            return try handleRequest(request, announceNewWindows: announceNewWindows)
        }
        let id = request.params["windowId"] as? String
        let prior = id.flatMap { core.maps[$0] }
        let revision = (observing || request.isAction) && prior?.processStart == request.params["processStart"] as? String
            ? prior?.desktopRevision : nil
        // The capture registrar's nested AX walk shares the outer request's
        // input state. Keep its original revision through map installation.
        let inherited = request.operation == "getAXState" && !observing ? request.gateRuntime : nil
        let runtime = inherited ?? DriverGateRuntime(core: core, stop: userStop, releases: inputRelease, desktopRevision: revision)
        request.attachGateRuntime(runtime)

        // Keep the original revision across settlement, replacement maps,
        // recovered observation failures and afterObservation callbacks.
        func finish() throws {
            guard runtime.desktopChanged else { return }
            if let id { core.maps.removeValue(forKey: id) }
            var fault = core.desktopRefusal("desktop-changed")
            if request.inputAdmitted || driverBoolean(marker) == true || driverBoolean(request.params["settlePriorEffect"]) == true {
                fault.disposition["delivery"] = "sent-unverified"
                fault.disposition["retry"] = "read-first"
                fault.disposition["requiresRead"] = true
            }
            throw fault
        }
        let result: DriverObject
        do {
            try runtime.checkDesktop()
            // Strip the parent-only marker before the ordinary read schema.
            // Without the previous binding a post-send walk cannot vouch for a replacement.
            if driverBoolean(marker) == true && revision == nil {
                var fault = core.desktopIdentityChanged()
                if driverBoolean(prior?.actionWindow?.window["onScreen"]) == false { fault.disposition["reason"] = "desktop-unbound" }
                fault.disposition["delivery"] = "sent-unverified"
                fault.disposition["retry"] = "read-first"
                throw fault
            }
            let input = marker == nil ? request : request.fullReadTreeRequest(request.params.filter { $0.key != "desktopObservation" })
            result = try handleRequest(input, announceNewWindows: announceNewWindows)
            // GXW1 returns a partial receipt even on failure. Preserve the
            // typed cause for restart and the higher-priority safety outcomes.
            if let fault = request.textMoveFault {
                if fault.unhealthy { throw fault }
                if ["USER_STOPPED", "PERSON_TOOK_OVER", "CLIPBOARD_CHANGED"].contains(fault.code) { return result }
            }
        } catch let fault as DriverFault {
            if !fault.unhealthy && !["USER_STOPPED", "PERSON_TOOK_OVER", "CLIPBOARD_CHANGED"].contains(fault.code) {
                try finish()
            }
            throw fault
        }
        try finish()
        return result
    }

    private func handleRequest(_ request: DriverRequest, announceNewWindows: Bool) throws -> DriverObject {
        if request.maySendInput, request.gatePersonHistory == nil {
            request.startGatePersonHistory(core.person.startRequestHistory(parentToken: request.personToken as? String))
        }
        attachInputWatches(to: request)
        request.launchAdmission = { [core, weak request] in
            guard let request = request else { throw DriverFault("IDENTITY_UNVERIFIED", site: .protocolIdentityUnverified) }
            try core.inventory.checkBackgroundLaunch(request)
        }
        guard let handler = handlers[request.operation] else { throw DriverFault("METHOD_NOT_FOUND", site: .protocolMethodNotFound) }
        let tool = request.operation == "localTool" ? (request.params["args"] as? [Any])?.first as? String : request.operation
        // The document may still open after a failed answer, so its app is forgotten first.
        if tool == "open-file-window.js", let open = (request.params["args"] as? [Any])?.last as? DriverObject, open["op"] as? String == "open" {
            core.lastInputs = core.lastInputs.filter { $0.value.app != open["appId"] as? String }
        }
        var result: DriverObject
        if request.operation == "getAXState", request.params["read"] as? String == "full" {
            guard request.params["navigationProbeMs"] == nil, let cap = driverInteger(request.params["settleCapMs"]), (1...5000).contains(cap),
                  let settle = handlers["settle"] else { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams5) }
            var params = request.params
            params.removeValue(forKey: "read"); params.removeValue(forKey: "settleCapMs")
            let priorEffect = params.removeValue(forKey: "settlePriorEffect")
            guard priorEffect == nil || driverBoolean(priorEffect) == true else { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams6) }
            guard let windowID = params["windowId"] as? String, let start = params["processStart"] as? String else {
                throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams7)
            }
            var binding: DriverObject = ["windowId": windowID, "processStart": start,
                "actionObservation": true, "quietMs": min(60, cap), "capMs": min(180, cap), "busyCapMs": cap]
            if let map = core.maps[windowID], map.processStart == start {
                binding["afterReadId"] = map.id
                if priorEffect != nil && !map.truncated { binding["priorEffect"] = true }
            }
            if request.allowLocked { binding["allowLocked"] = true }
            let began = ProcessInfo.processInfo.systemUptime
            let settling = DriverRequest(copying: request, method: "settle", params: binding)
            settling.liveReadParams = params
            let sample = try settle(settling, core)
            let elapsed = max(0, ProcessInfo.processInfo.systemUptime - began) * 1000
            do {
                try request.resumePersonInput()
                var tree = try handler(request.fullReadTreeRequest(params), core)
                let settled = driverPublishedSettle(sample, staged: settling.stagedReadID, tree: tree)
                tree["settleMs"] = elapsed
                tree["settled"] = settled["settled"]
                if settled["quietBasis"] as? String == "stable-digest",
                   tree["truncated"] as? Bool != false { tree["settled"] = false }
                tree["nativeSettle"] = driverSettleTiming(settled)
                result = tree
            } catch var fault as DriverFault {
                let lost = driverPublishedSettle(sample, staged: settling.stagedReadID)
                fault.disposition["timing"] = ["settleMs": elapsed, "nativeSettle": driverSettleTiming(lost)]
                throw fault
            }
        } else if request.operation == "getAXState", let raw = request.params["liveWaitMs"] {
            guard let ms = driverInteger(raw), (0...150).contains(ms) else { throw request.invalidParams("liveWaitMs") }
            var params = request.params
            params.removeValue(forKey: "liveWaitMs")
            let bound = try core.boundWindow(params, request: request)
            let live = core.observeLive(bound, request: request)
            var event: Int?
            if ms > 0 {
                if let live {
                    event = try live.signal.wait(after: live.baseline, until: live.signal.now() + Double(ms) / 1000,
                                             debounce: 0.008) { try request.check(); return true }
                } else { try request.pause(Double(ms) / 1000) }
                request.invalidateWindowBinding()
            }
            // Read even on silence. No revision can certify a missed update.
            if let live, let event, !request.sites, DriverLiveState.standardRead(params, menus: core.requestedMenuTitles),
               let view = live.consume(revision: event, next: core.nextRead + 1, person: core.person.inputSequence()) {
                live.begin(revision: event)
                live.stage(view, request: request.id, revision: event)
            } else {
                live?.begin()
                params.removeValue(forKey: "reuseIfUnchanged")
            }
            result = try handler(request.fullReadTreeRequest(params), core)
        } else { result = try handler(request, core) }
        if ["resolveApp", "getApp", "select-window.js"].contains(tool),
           let pid = driverInteger(((result["app"] ?? result["window"] ?? result["identity"]) as? DriverObject)?["pid"]) { core.lastInputs[pid] = nil }
        // Ordinary approved reads also arm observation for later changes in
        // this cell. Bind only to the window the handler actually published.
        if request.operation == "getAXState", let id = request.params["windowId"] as? String,
           let map = core.maps[id], driverInteger(result["readId"]) == map.id,
           let source = map.actionWindow, core.live?.matches(source) != true {
            core.observeLive(source, request: request)
        }
        // Optional semantic/menu fallbacks cannot swallow a failed count read
        // and recast the refusal as a successful local-tool response.
        try request.checkClipboardAdmission()
        if userStop.stopped { core.windowBaseline = nil }
        if announceNewWindows, ["getAXState", "getAXStateAndScreenshot", "getScreenshot"].contains(request.operation) {
            core.observeNewWindows(request, result: &result, sinceLastAction: true)
            core.reportOpenDialogs(request, result: &result, stop: userStop)
        }
        return DriverAddressRecording.reportResult(result, method: request.operation)
    }
    func register(method: String, handler: @escaping Handler) {
        if DriverRequest.actionMethods.contains(method) { registerAction(method: method, handler: handler) }
        else { handlers[method] = handler }
    }
    // Input lanes must call request.admitInput() immediately before the first
    // post or AX mutation. A subsequent fault then cannot claim non-delivery.
    func registerAction(method: String, handler: @escaping Handler,
                        afterObservation: ((DriverRequest, DriverCore, DriverObject) throws -> DriverObject)? = nil) {
        handlers[method] = { [self] request, core in
            var openOptions: Set<String> = ["click", "setValue", "typeText", "pressKey"].contains(method) ? ["openStep"] : []
            if method == "pressKey" { openOptions.insert("openLocation") }
            try request.keys(["windowId", "processStart", "args"], optional: openOptions.union(["readId"]).union(
                Set(["read", "personToken", "settleCapMs", "ownSheet", "noSheet", "deferObservation"]).union(["pressKey", "typeText", "modifiers"].contains(request.operation) ? ["keyboardReadId", "keyboardCompletion"] : []).union(["pressKey", "typeText"].contains(request.operation) ? ["keyboardCommand"] : []).union(request.acceptsCoordinateReadID ? ["coordinateReadId"] : []).union(request.operation == "typeText" ? ["textCell"] : []).union(request.operation == "click" ? ["bound", "checkoutURL", "selectOption", "selectSequence"] : []).union(request.operation == "setValue" ? ["rowFill", "fillReadback", "focusClick"] : []).union(["click", "setValue"].contains(request.operation) ? ["keptRead"] : []).union(["setValue", "typeText", "pressKey"].contains(method) ? ["openAddress"] : []).union(DriverFieldReceiver.methods.contains(method) ? ["checkFieldReceiver"] : [])))
            if request.params["openStep"] != nil {
                guard !["ownSheet", "keyboardCompletion", "keyboardCommand", "selectOption", "selectSequence", "rowFill", "bound"].contains(where: { request.params[$0] != nil }) else {
                    throw request.invalidParams("params")
                }
            }
            guard request.params["args"] is [Any], request.params["openAddress"] == nil || driverBoolean(request.params["openAddress"]) == true, request.params["checkFieldReceiver"] == nil || driverBoolean(request.params["checkFieldReceiver"]) == true,
                  request.params["keptRead"] == nil || driverBoolean(request.params["keptRead"]) == true && !["rowFill", "ownSheet", "openStep", "bound", "checkoutURL", "selectOption"].contains(where: { request.params[$0] != nil }),
                  request.params["noSheet"] == nil || driverBoolean(request.params["noSheet"]) == true && request.params["ownSheet"] == nil else { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams8) }
            guard request.params["selectSequence"] == nil ||
                    driverBoolean(request.params["selectSequence"]) == true && request.params["selectOption"] is String
            else { throw DriverFault("INVALID_PARAMS", site: .protocolSelectSequenceInvalidParams) }
            let settleCap = driverInteger(request.params["settleCapMs"])
            guard request.params["settleCapMs"] == nil || settleCap.map({ (0...5000).contains($0) }) == true else {
                throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams9)
            }
            let ownSheet = driverInteger(request.params["ownSheet"])
            guard request.params["ownSheet"] == nil || ownSheet.map({ $0 > 0 }) == true &&
                    ["setValue", "selectText", "click", "typeText", "pressKey"].contains(request.operation) else { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams10) }
            guard request.params["checkoutURL"] == nil || request.params["bound"] == nil else {
                throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams11)
            }
            let fullRead = request.params["read"] as? String == "full"
            let deferObservation = driverBoolean(request.params["deferObservation"]) == true
            guard request.params["deferObservation"] == nil || deferObservation && !fullRead &&
                ownSheet == nil && request.params["openStep"] == nil && request.params["checkoutURL"] == nil &&
                request.params["selectOption"] == nil else { throw request.invalidParams("params") }
            let settle = handlers["settle"]
            guard !fullRead || settle != nil else { throw DriverFault("ACTION_UNSUPPORTED", site: .protocolActionUnsupported2) }
            let keptRead = driverBoolean(request.params["keptRead"]) == true
            var timing: DriverObject = ["sendMs": 0.0, "settleMs": 0.0, "postReadMs": 0.0]
            var phase: String? = "sendMs", phaseStart = ProcessInfo.processInfo.systemUptime
            func mark(_ next: String? = nil) {
                let at = ProcessInfo.processInfo.systemUptime
                if let phase = phase { timing[phase] = max(0, at - phaseStart) * 1000 }
                phase = next; phaseStart = at
            }
            if request.params["keyboardCommand"] == nil { core.keyboardCommand = nil }
            let commandPersonSequence = core.person.inputSequence()
            core.beginBrowserWindowObservation(request)
            core.beginDialogWatch(request)
            var windowPostsRecorded = false
            func recordWindowPosts() {
                guard !windowPostsRecorded else { return }
                windowPostsRecorded = true
                request.windowObservation = nil // Never carry a pre-input list into a reply.
                core.recordBrowserWindowPosts(request)
            }
            defer { recordWindowPosts() }
            do {
                let popupWindow = request.params["windowId"] as? String ?? ""
                let popupMap = core.maps[popupWindow]
                let clickNumber = driverInteger((request.params["args"] as? [Any])?.first)
                let clickRow: DriverElement? = clickNumber.flatMap { popupMap?.elements[$0] }
                if ["click", "doubleClick", "rightClick", "performSecondaryAction"].contains(method) {
                    // This hint can only retire a claim. The actual send
                    // applies its own live element and focus checks.
                    let selector = (request.params["args"] as? [Any])?.first as? DriverObject
                    let target = clickRow ?? popupMap?.elements.values.first { row in
                        if let label = selector?["label"] as? String, !label.isEmpty { return row.label == label }
                        if let id = selector?["id"] as? String, !id.isEmpty { return row.identifier == id }
                        return driverBoolean(selector?["focused"]) == true && row.focused
                    }
                    request.retireKeyboardClaimsOnAdmission { [weak request] in
                        core.retireKeyboardClaims(windowID: popupWindow,
                            webListDestination: core.isWebListRow(request?.keyboardCoordinateElement ?? target, in: popupMap))
                    }
                }
                var privatePointerMap: DriverReadMap?
                if method == "scroll" || method == "drag" { request.pointerTrace = DriverPointerTrace() }
                defer { request.pointerTrace?.emit(request, before: popupMap, after: privatePointerMap ?? core.maps[popupWindow]) }
                let popupSequence = core.person.inputSequence()
                var inputParams = request.params; inputParams.removeValue(forKey: "deferObservation"); inputParams.removeValue(forKey: "settleCapMs"); inputParams.removeValue(forKey: "ownSheet"); let openAddress = inputParams.removeValue(forKey: "openAddress") != nil
                let checkFieldReceiver = inputParams.removeValue(forKey: "checkFieldReceiver") != nil; let noSheet = inputParams.removeValue(forKey: "noSheet") != nil
                inputParams.removeValue(forKey: "keptRead")
                let inputRequest = settleCap == nil && ownSheet == nil && !openAddress && !checkFieldReceiver && !noSheet && !deferObservation && !keptRead ? request : DriverRequest(copying: request, method: request.operation, params: inputParams)
                inputRequest.ownSheet = ownSheet
                inputRequest.addressBurst = openAddress && method == "typeText"
                var appCommand = false
                var keySendPhases: [[Int]]?
                // D226: for Cmd+H alone, taken before the key. Unsure means it stays hidden.
                let began = ProcessInfo.processInfo.systemUptime
                let chord = method == "pressKey" ? try? DriverKeyboard.parse(method, request.params["args"] as? [Any] ?? []) : nil
                let keyHide = chord?.keys != ["meta"] || chord?.key != "h" || core.inventory.fixture != nil ? nil
                    : driverInteger(popupMap?.actionWindow?.window["pid"]).flatMap { pid in (request.params["processStart"] as? String).flatMap {
                        DriverKeyHide(pid: pid_t(pid), start: $0, stopped: { request.stopRequested }) {
                            _ = core.person.inputSequence()
                            return driverHandsOff(since: began) && request.personWatch?.inputUnknown != true
                        } } }
                var hideNotice: String?
                func finishBrowserAction(_ result: inout DriverObject) {
                    // Added here, after the lists that drop what they don't name.
                    if let hideNotice { result["notices"] = (result["notices"] as? [String] ?? []) + [hideNotice] }
                    result["keySendPhases"] = keySendPhases
                    if !deferObservation {
                        core.observeNewWindows(request, result: &result, sinceLastAction: false)
                    }
                    core.reportOpenDialogs(request, result: &result)
                    if inputRequest.followed != nil { result["keysFollowed"] = true }
                    let notices = result["newWindows"] as? [DriverObject] ?? []
                    if appCommand, inputParams["openLocation"] == nil, result["delivery"] as? String == "sent-unverified",
                       result["focusChanged"] as? Bool != true, result["personTookOver"] as? Bool != true,
                       commandPersonSequence == core.person.inputSequence(), !request.stopRequested,
                       let window = result["window"] as? DriverObject,
                       let pid = driverInteger(window["pid"]).flatMap(Int32.init(exactly:)),
                       let start = window["processStart"] as? String {
                        let newWindows = notices.filter {
                            $0["attributed"] as? Bool == true && $0["shownAgain"] as? Bool == false
                        }.compactMap { $0["windowId"] as? String }
                        let command = DriverKeyboardCommand(pid: pid, start: start,
                            windows: Set([popupWindow] + newWindows), personSequence: commandPersonSequence)
                        core.keyboardCommand = command
                        result["keyboardCommand"] = command.token
                    }
                }
                if let bound = popupMap?.actionWindow {
                    try core.verifyDesktopInput(.ordinary(bound, nil), request: inputRequest)
                }
                defer { core.returnLentWindow(inputRequest) }
                core.rememberInput(inputRequest)
                var result = try handler(inputRequest, core)
                core.inputSent(inputRequest, result)
                if result["delivery"] as? String != "not-sent", result["personTookOver"] as? Bool != true, let found = keyHide?.showAgain() {
                    hideNotice = !found.shown ? "sleight: the app is hidden; ask the user to unhide it on this Space before input."
                        : "Cmd+H hides an app on the Mac. sleight showed it again. For Replace, use the app's menu or pane. If the person wanted it hidden, use the app's Hide menu item."
                    if found.tookFront { result["focusChanged"] = true }
                }
                try request.gateRuntime?.checkDesktop()
                keySendPhases = result["keySendPhases"] as? [[Int]]
                appCommand = result.removeValue(forKey: "appCommand") as? Bool == true
                recordWindowPosts()
                // A reveal replaces the action's retained map before posting.
                let settleReadID = result.removeValue(forKey: "settleReadId") ?? request.params["readId"]
                if request.inputAdmitted, inputParams["selectOption"] == nil, let map = popupMap {
                    core.sheets.began(map, window: popupWindow, sequence: popupSequence)
                }
                mark()
                if fullRead, let settle = settle {
                    request.invalidateWindowBinding()
                    var binding: DriverObject = ["windowId": request.params["windowId"]!, "processStart": request.params["processStart"]!, "allowLocked": request.allowLocked]
                    var settleParams = binding; settleParams["afterReadId"] = settleReadID
                    settleParams["actionObservation"] = true
                    if let cap = settleCap {
                        settleParams["quietMs"] = min(60, max(1, cap)); settleParams["capMs"] = min(180, cap)
                        settleParams["busyCapMs"] = max(1, cap)
                    }
                    do {
                        mark("settleMs")
                        let sample: DriverObject
                        var stagedReadID: Int?
                        do {
                            if settleCap == 0 || result["requiresRead"] as? Bool == true {
                                sample = ["settled": false, "reason": "cap"]
                                timing["nativeSettle"] = ["elapsedMs": 0, "capMs": settleCap ?? 1500, "settled": false,
                                    "reason": settleCap == 0 ? "skipped-budget" : "skipped-surface"] as DriverObject
                            } else {
                                let settling = DriverRequest(copying: request, method: "settle", params: settleParams)
                                settling.liveReadParams = binding
                                sample = try settleCompletedClick(settling, core, settle)
                                stagedReadID = settling.stagedReadID
                                timing["nativeSettle"] = driverSettleTiming(driverPublishedSettle(sample, staged: stagedReadID))
                            }
                        }
                        catch let fault as DriverFault where result["semantics"] as? String == "menu-accessibility" && !fault.unhealthy &&
                            ["STALE_ELEMENT", "IDENTITY_UNVERIFIED", "IDENTITY_CHANGED", "WINDOW_NOT_FOUND"].contains(fault.code) {
                            // Resizing can invalidate settle's geometry witness.
                            // Only the exact-identity post read below may recover;
                            // a failed rebind still returns observation unavailable.
                            sample = ["settled": false, "reason": "window-changed"]
                            timing["nativeSettle"] = ["elapsedMs": max(0, ProcessInfo.processInfo.systemUptime - phaseStart) * 1000,
                                "capMs": settleCap ?? 1500, "settled": false, "reason": "window-changed"] as DriverObject
                        }
                        binding.removeValue(forKey: "allowLocked")
                        mark("postReadMs")
                        let publishPointerObservation: ((DriverReadMap) -> Bool)?
                        if !fullRead, result["pointerReceipt"] != nil, let trace = request.pointerTrace {
                            publishPointerObservation = { map in
                                privatePointerMap = map
                                result = trace.outcome(result, before: popupMap, after: map, request: inputRequest, publishesRead: false)
                                return result["requiresRead"] as? Bool == true
                            }
                        } else { publishPointerObservation = nil }
                        let tree = try request.withCompletedClickObservation { try core.readTree(binding, request: request,
                            menuAfter: result["semantics"] as? String == "menu-accessibility" ? result["window"] as? DriverObject : nil,
                            publishObservation: publishPointerObservation) }
                        if publishPointerObservation == nil, let trace = request.pointerTrace {
                            result = trace.outcome(result, before: popupMap, after: core.maps[popupWindow], request: inputRequest)
                        }
                        mark()
                        let settled = driverPublishedSettle(sample, staged: stagedReadID, tree: tree)
                        if stagedReadID != nil { timing["nativeSettle"] = driverSettleTiming(settled) }
                        result.merge(settled) { _, new in new }; result.merge(tree) { _, new in new }
                        if settled["quietBasis"] as? String == "stable-digest",
                           tree["truncated"] as? Bool != false { result["settled"] = false }
                    } catch let fault as DriverFault where !fault.unhealthy &&
                        ["sent-verified", "sent-unverified"].contains(result["delivery"] as? String ?? "") &&
                        ["STALE_ELEMENT", "WINDOW_NOT_FOUND", "NO_WINDOWS_AVAILABLE", "IDENTITY_UNVERIFIED", "IDENTITY_CHANGED",
                         "AX_UNAVAILABLE", "SCREEN_RECORDING_REQUIRED", "CAPTURE_TIMEOUT", "CAPTURE_TARGET_INVALID", "DEADLINE_EXCEEDED"].contains(fault.code) {
                        // The handler succeeded. Losing its window during observation
                        // cannot undo delivery or authorize a replay of the write.
                        if appCommand, fault.code == "WINDOW_NOT_FOUND" {
                            result["reason"] = "window-changed"
                            result["surfaceChangedAfterKey"] = result["keysDelivered"]
                        }
                        result = result.filter { ["window", "delivery", "retry", "personTookOver", "focusChanged", "focusRestored", "fakeActiveMs", "charactersDelivered", "keysDelivered", "surfaceChangedAfterKey", "requiresRead", "stopKeysForCell", "reason", "note", "webControlScrolled", "safariPopupPressed", "pointerReceipt", "keyTarget", "focusedNamedElement", "nativeTextCompletion", "keyboardCompletion", "keyboardCommand", "ownMenuTitle", "newWindows", "charactersPosted", "compositionBypassed", "textBeliefFallback", "menuFallbackCount", "valueVerified", "valueReadback", "valueReadbackLimit", "selectedRange", "matchCount", "semanticPress", "boundProof", "clipboardRestored", "clipboard", "textPath", "semantics", "comboChoice", "settingsSelectionRoute", "direct"].contains($0.key) }
                        if let trace = request.pointerTrace {
                            result = trace.outcome(result, before: popupMap, after: nil, request: inputRequest)
                        }
                        result["delivery"] = "sent-unverified"; result["retry"] = "read-first"; result["settled"] = false
                        result["observation"] = "unavailable"; result["observationError"] = fault.code
                        mark(); result["timing"] = timing
                        finishBrowserAction(&result)
                        return result
                    }
                    if let afterObservation { result = try afterObservation(inputRequest, core, result) }
                } else {
                    result = result.filter { ["window", "delivery", "retry", "personTookOver", "settled", "focusChanged", "focusRestored", "fakeActiveMs", "charactersDelivered", "keysDelivered", "surfaceChangedAfterKey", "requiresRead", "stopKeysForCell", "reason", "note", "webControlScrolled", "safariPopupPressed", "pointerReceipt", "keyTarget", "focusedNamedElement", "nativeTextCompletion", "keyboardCompletion", "keyboardCommand", "ownMenuTitle", "newWindows", "charactersPosted", "compositionBypassed", "textBeliefFallback", "menuFallbackCount", "valueVerified", "valueReadback", "valueReadbackLimit", "selectedRange", "matchCount", "semanticPress", "boundProof", "clipboardRestored", "clipboard", "textPath", "semantics", "comboChoice", "settingsSelectionRoute", "direct"].contains($0.key) }
                    if let trace = request.pointerTrace {
                        result = trace.outcome(result, before: popupMap, after: nil, request: inputRequest)
                    }
                }
                finishBrowserAction(&result)
                result["timing"] = timing
                return result
            } catch let status as DriverPersonPause {
                // Protection 2 (D157): a person still using the app when the wait ends is a plain pause the next call
                // continues from. strip1a removed this catch, so the pause surfaced as DRIVER_INTERNAL (base 784be47ae).
                mark()
                var result = status.disposition
                let selectionAttempted = request.windowSelectionWasAttempted
                let admitted = request.inputAdmitted || selectionAttempted
                if admitted, result["delivery"] as? String == "not-sent" {
                    result["delivery"] = selectionAttempted ? "sent-unverified" : "unknown"
                    result["retry"] = "read-first"
                    if selectionAttempted { result["requiresRead"] = true }
                }
                if result["text"] == nil {
                    let binding: DriverObject = ["windowId": request.params["windowId"]!, "processStart": request.params["processStart"]!]
                    do {
                        request.invalidateWindowBinding()
                        let tree = try core.readTree(binding, request: request)
                        result.merge(tree) { old, _ in old }
                    } catch let fault as DriverFault where ["DEADLINE_EXCEEDED", "AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) && !fault.unhealthy {
                        result["observation"] = "unavailable"; result["observationError"] = fault.code
                    }
                }
                result["personPaused"] = true
                result["note"] = admitted ? status.message.replacingOccurrences(of: "This action was not sent.", with: "Remaining input was not sent.") : status.message
                if request.operation == "typeText", request.personCharactersDelivered > 0 {
                    if result["charactersDelivered"] == nil { result["charactersDelivered"] = request.personCharactersDelivered }
                    if let note = result["note"] as? String, !note.contains("Typed ") {
                        let total = ((request.params["args"] as? [Any])?.first as? String)?.unicodeScalars.count ?? 0
                        result["note"] = note + " Typed \(request.personCharactersDelivered) of \(total)."
                    }
                }
                result["isError"] = false
                result["timing"] = timing
                result["inputSource"] = request.personWatch?.inputUnknown == true ? "input source unknown" : "hid state"
                recordWindowPosts()
                core.observeNewWindows(request, result: &result, sinceLastAction: false)
                core.reportOpenDialogs(request, result: &result)
                return result
            } catch var fault as DriverFault {
                mark(); fault.disposition["timing"] = timing
                recordWindowPosts()
                if let baseline = core.windowBaseline {
                    var observation: DriverObject = ["window": ["pid": baseline.pid, "processStart": baseline.processStart]]
                    core.observeNewWindows(request, result: &observation, sinceLastAction: false)
                    fault.disposition["newWindows"] = observation["newWindows"]
                }
                throw fault
            }
        }
    }
    func install(_ registrars: [(DriverRuntime) -> Void]) { for registrar in registrars { registrar(self) } }
    var methods: [String] { (Array(handlers.keys) + (["operationBatch"])).sorted() }
    func replyEnvelope(_ request: DriverRequest, result: DriverObject? = nil, error: DriverFault? = nil,
                       checkClipboard: Bool = true, refusal: ((DriverFault) -> Void)? = nil) -> DriverObject {
        var result = result, error = error
        // A watchdog must never wait on the pasteboard server. Its unhealthy
        // reply already stops input and retires the helper.
        if checkClipboard {
            do {
                if try request.finishClipboard() {
                    let gxw = request.operation == "localTool" && (request.params["args"] as? [Any])?.first as? String == "gxw1-text-move"
                    if gxw && error == nil, result != nil {
                        // GXW1 already names a partial state. Keep it across the
                        // ordinary client's clipboard backstop and stop this turn.
                        result!["ok"] = false
                        if !["USER_STOPPED", "PERSON_TOOK_OVER"].contains(result!["code"] as? String ?? "") {
                            result!["code"] = "CLIPBOARD_CHANGED"
                        }
                        result!["deliveryVerified"] = false
                        if result!["outcome"] == nil { result!["outcome"] = "unverified" }
                    } else if error != nil {
                        error!.disposition["clipboardChanged"] = true
                    } else {
                        if result == nil { result = [:] }
                        result!["clipboardChanged"] = true
                        // Local tools have their own result shapes. A completed
                        // admitted mutation is still delivery evidence when the
                        // tool omitted the ordinary action receipt.
                        if result!["delivery"] == nil {
                            result!["delivery"] = "sent-unverified"; result!["retry"] = "read-first"
                        }
                    }
                }
            } catch let fault as DriverFault {
                if error == nil { error = fault }
            } catch let unexpected {
                _ = unexpected
                if error == nil { error = DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .protocolDriverInternal) }
            }
        }
        if checkClipboard, request.personWatch?.inputUnknown == true {
            if error != nil { error!.disposition["inputSource"] = "input source unknown" }
            else { if result == nil { result = [:] }; result!["inputSource"] = "input source unknown" }
        }
        if checkClipboard, let cap = request.personWaitCapMs {
            if error != nil { error!.disposition["personWaitCapMs"] = cap }
            else { if result == nil { result = [:] }; result!["personWaitCapMs"] = cap }
        }
        if checkClipboard, request.waitedForPersonMs > 0 {
            if error != nil { error!.disposition["waitedForPersonMs"] = Int(request.waitedForPersonMs.rounded(.up)) }
            else { if result == nil { result = [:] }; result!["waitedForPersonMs"] = Int(request.waitedForPersonMs.rounded(.up)) }
        }
        if var failure = error {
            if failure.code == "PERSON_TOOK_OVER", failure.disposition["personTookOver"] as? Bool == false {
                var unknown = DriverFault("PERSON_TOOK_OVER", "Input source unknown.", unhealthy: failure.unhealthy, site: .protocolInput2)
                unknown.disposition = failure.disposition; unknown.disposition["reason"] = "input-source-unknown"
                failure = unknown
            }
            let site = DriverSite(rawValue: failure.diagnosticSite)
            // gopen5 r4: a refusal on the tagged open chord or an open step names its native site on the wire.
            if ["pressKey", "typeText"].contains(request.operation),
               request.params["openLocation"] != nil || request.params["openStep"] != nil {
                failure.disposition["refusalSite"] = failure.diagnosticSite
                if failure.code == "TARGET_CHANGED", site == .gateTargetChanged,
                   failure.disposition["gateLine"] == nil, let line = failure.inheritedGateLine, (1...100000).contains(line) {
                    failure.disposition["gateLine"] = line
                }
            }
            let delivery = failure.disposition["delivery"] as? String
            let firstPostRefused = site == .personPersonTookOver && delivery == nil ||
                site == .personGateHistoryStopped && delivery == "not-sent"
            if request.operation == "operation" {
                // A broken channel cannot prove the last permit was unused.
                failure.disposition["delivery"] = "unknown"
                failure.disposition["retry"] = "read-first"
                failure.disposition["requiresRead"] = true
            } else if request.windowSelectionWasAttempted {
                if delivery == nil || delivery == "not-sent" { failure.disposition["delivery"] = "sent-unverified" }
                failure.disposition["retry"] = "read-first"
                failure.disposition["requiresRead"] = true
            } else if request.inputAdmitted, firstPostRefused, failure.code == "PERSON_TOOK_OVER",
                      failure.disposition["requiresRead"] == nil, !request.inputTicketPosted() {
                // D113: a post latch or a gate refusal confirmed there was no dispatch.
                failure.disposition["delivery"] = "not-sent"
                failure.disposition["retry"] = "safe"
            } else if request.inputAdmitted || request.isAction || request.isGateOpenEnvelope, failure.disposition["delivery"] == nil {
                failure.disposition["delivery"] = request.inputAdmitted ? "unknown" : "not-sent"
                if request.inputAdmitted || failure.disposition["retry"] == nil {
                    failure.disposition["retry"] = request.inputAdmitted ? "read-first" : "safe"
                }
            }
            error = failure
        }
        var envelope: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": request.id, "ok": error == nil]
        if let error = error {
            refusal?(error)
            envelope["error"] = error.json
            if let context = request.context { envelope["context"] = context }
        } else { envelope["result"] = result ?? [:] }
        return envelope
    }
    func reply(_ request: DriverRequest, result: DriverObject? = nil, error: DriverFault? = nil,
               checkClipboard: Bool = true, completion: DriverCompletion? = nil) -> Bool? {
        var result = result, error = error
        #if !SLEIGHT_DRIVER_GATE_MINIMAL
        let sealed = DriverGate.finish(request, error.map(DriverOutcome.fault) ?? .result(result ?? [:]))
        guard let outcome = sealed.spend(for: request) else { return nil }
        switch outcome {
        case let .result(value): result = value
        case let .fault(fault): error = fault; result = nil
        }
        if request.gatePersonHistory?.rowReturned == true, let note = result?["note"] as? String {
            result?["rowReturned"] = true
            result?["note"] = note + " Sent a release at the starting point. The row may have moved. Check the list."
        }
        #endif
        let coordinated = completion != nil
        let completion = completion ?? DriverCompletion(request: request.id)
        // A gate history refusal is a summary, not a second witness. A
        // listener gap alone must not become affirmative input on the wire.
        if let site = error?.diagnosticSite, DriverSite(rawValue: site) == .personGateHistoryStopped,
           request.gatePersonHistory?.withPublishEvidence({ _, _, lossOnly in lossOnly }) == true {
            error?.disposition["personTookOver"] = false
        }
        var finalRefusal: DriverFault?
        var envelope = replyEnvelope(request, result: result, error: error,
            checkClipboard: checkClipboard, refusal: { finalRefusal = $0 })
        var eventError = error
        if let wireError = envelope["error"] as? DriverObject, let code = wireError["code"] as? String {
            var fault = DriverFault(code, unhealthy: wireError["unhealthy"] as? Bool ?? false, site: .protocolFault)
            fault.disposition = wireError; eventError = fault
        }
        let receiptEvidence = (envelope["error"] as? DriverObject) ?? (envelope["result"] as? DriverObject) ?? [:]
        func preserveReceiptEvidence(_ fault: inout DriverFault) {
            for key in ["clipboardChanged", "personTookOver", "requiresRead"] where driverBoolean(receiptEvidence[key]) == true {
                fault.disposition[key] = true
            }
            for key in ["charactersPosted", "charactersDelivered"] {
                if let count = driverInteger(receiptEvidence[key]), count >= 0,
                   count > (driverInteger(fault.disposition[key]) ?? -1) {
                    fault.disposition[key] = count
                }
            }
            if fault.disposition["delivery"] as? String == "not-sent",
               ["charactersPosted", "charactersDelivered"].contains(where: { (driverInteger(fault.disposition[$0]) ?? 0) > 0 }) {
                fault.disposition["delivery"] = "unknown"
                fault.disposition["retry"] = "read-first"
            }
        }
        var data = try? JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys, .fragmentsAllowed])
        if data == nil || data!.count > driverLineLimit {
            envelope.removeValue(forKey: "result"); envelope["ok"] = false
            var fault = DriverFault("OUTPUT_LIMIT", site: .protocolOutputLimit)
            if request.inputTicketPosted() {
                fault.disposition = ["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]
            } else if request.isAction {
                fault.disposition = ["delivery": request.inputAdmitted ? "unknown" : "not-sent", "retry": request.inputAdmitted ? "read-first" : "safe"]
            }
            preserveReceiptEvidence(&fault)
            eventError = fault
            finalRefusal = nil
            envelope["error"] = fault.json
            if let context = request.context { envelope["context"] = context }
            data = try? JSONSerialization.data(withJSONObject: envelope)
        }
        let original = DriverReplyFrame(bytes: data, result: envelope["result"] as? DriverObject, error: eventError, refusal: finalRefusal)
        let attempted = request.inputTicketPosted()
        let inputBound = request.stopCheck != nil || request.inputTicketIssued || attempted
        let openPublication = request.openPublication
        let history = inputBound ? request.gatePersonHistory : nil
        // A read-only personState reports observations as its successful data.
        // Input outcomes and the open census can use that field as refusal evidence.
        let witnessed = (inputBound || request.isGateOpenEnvelope) && driverBoolean(receiptEvidence["personTookOver"]) == true
        let reportedPointerPause = envelope["ok"] as? Bool == true && driverBoolean(receiptEvidence["personPaused"]) == true &&
            receiptEvidence["retry"] as? String == "read-first" &&
            ["not-sent", "unknown", "sent-unverified"].contains(receiptEvidence["delivery"] as? String ?? "")
        let admitted = request.inputAdmitted
        let stopBound = request.stopCheck != nil
        func faultFrame(_ fault: DriverFault) -> DriverReplyFrame {
            var object: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
                                        "id": request.id, "ok": false, "error": fault.json]
            if let context = request.context { object["context"] = context }
            return DriverReplyFrame(bytes: try? JSONSerialization.data(withJSONObject: object), result: nil, error: fault, refusal: fault)
        }
        func overridden(_ reason: DriverCompletion.Reason, from frame: DriverReplyFrame) -> DriverReplyFrame {
            var fault: DriverFault
            let unhealthy = frame.error?.unhealthy == true || driverBoolean(frame.result?["unhealthy"]) == true
            switch reason {
            case .original: return frame
            case .unknownInput:
                fault = DriverFault("PERSON_TOOK_OVER", "Input source unknown.", unhealthy: unhealthy, site: .protocolUnknownInputAtPublication)
                fault.disposition = ["reason": "input-source-unknown", "personTookOver": false]
            case .person:
                if !attempted, let refused = frame.error, refused.code == "PERSON_TOOK_OVER",
                   driverBoolean(refused.disposition["personTookOver"]) == true,
                   refused.disposition["delivery"] as? String == "not-sent", refused.disposition["retry"] as? String == "safe" {
                    return frame
                }
                fault = DriverPersonWatch.historyRefusal(unhealthy: unhealthy)
            case .stopped, .stoppedWithPerson:
                fault = DriverFault("USER_STOPPED", unhealthy: unhealthy, site: .protocolPublishStopped)
                fault.disposition["stopRelease"] = eventError?.code == "USER_STOPPED"
                    ? eventError?.disposition["stopRelease"] as? String ?? "unconfirmed" : "unconfirmed"
                if reason == .stoppedWithPerson { fault.disposition["personTookOver"] = true }
            }
            let unknown = request.operation == "operation" || error?.disposition["delivery"] as? String == "unknown" ||
                result?["delivery"] as? String == "unknown"
            fault.disposition["delivery"] = unknown ? "unknown" : attempted ? "sent-unverified" : admitted ? "unknown" : "not-sent"
            fault.disposition["retry"] = unknown || attempted || admitted || reason == .person || reason == .unknownInput ? "read-first" : "safe"
            if attempted { fault.disposition["requiresRead"] = true }
            preserveReceiptEvidence(&fault)
            return faultFrame(fault)
        }
        func prepare(_ frame: DriverReplyFrame) -> DriverCompletion.Variants<DriverReplyFrame> {
            .init(original: frame, person: overridden(.person, from: frame), stopped: overridden(.stopped, from: frame),
                  stoppedWithPerson: overridden(.stoppedWithPerson, from: frame),
                  unknownInput: history == nil || witnessed ? nil : overridden(.unknownInput, from: frame))
        }
        // Prepare exact bytes before the writer selects a variant. A watchdog
        // skips fresh reads and can conservatively seal the available evidence.
        let prepared = prepare(original)
        let expired: DriverCompletion.Variants<DriverReplyFrame>?
        if coordinated && checkClipboard {
            var fault = watchdogFault()
            if attempted {
                fault.disposition.merge(["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]) { _, new in new }
            }
            else if admitted || request.isAction {
                fault.disposition["delivery"] = admitted ? "unknown" : "not-sent"
                fault.disposition["retry"] = admitted ? "read-first" : "safe"
            }
            preserveReceiptEvidence(&fault)
            expired = prepare(faultFrame(fault))
        } else {
            expired = nil
        }
        if checkClipboard, attempted, let history, let watch = request.personWatch {
            #if !SLEIGHT_DRIVER_GATE_MINIMAL
            watch.proofTrace.beginPublication()
            #endif
            do { _ = try watch.check() }
            catch let fault as DriverFault where fault.code == "USER_STOPPED" { /* latched through publication */ }
            catch { history.observe(.uncertain, at: ProcessInfo.processInfo.systemUptime) }
        }
        output.lock(); defer { output.unlock() }
        let openPerson = checkClipboard && openPublication?.personChanged() == true
        let published = userStop.withGateOpenStopState { stopped, revision in
            let stopped = stopBound && stopped || eventError?.code == "USER_STOPPED" || request.personWatch?.escapeStopped == true ||
                (openPublication.map { stopped || $0.stopRevision != revision } ?? false)
            if let history {
                return history.withPublishEvidence(reportedPointerPause: reportedPointerPause) { evidence, pointerOnly, lossOnly in
                    let variants = completion.expired ? expired ?? prepared : prepared
                    // D113: a pending pointer pause cannot replace a confirmed
                    // secure-input or screen-lock refusal with retry guidance.
                    let desktopRefusal = ["SECURE_INPUT_ACTIVE", "SCREEN_LOCKED"].contains(variants.original.error?.code ?? "")
                    let person = evidence && !(pointerOnly && desktopRefusal)
                    return completion.seal(variants, stopped: stopped, person: person || witnessed, lossOnly: lossOnly && !witnessed)
                }
            }
            let variants = completion.expired ? expired ?? prepared : prepared
            return completion.seal(variants, stopped: stopped, person: witnessed || openPerson)
        }
        guard var frame = published?.spend(for: request.id) else { return nil }
        #if !SLEIGHT_DRIVER_GATE_MINIMAL
        defer { DriverGate.retire(request) }
        if var fault = frame.error {
            // Observation and the watchdog can interrupt a pause before its
            // result exists. The completed-pair counter is safe on either writer.
            if request.operation == "typeText", ["USER_STOPPED", "DEADLINE_EXCEEDED"].contains(fault.code),
               fault.disposition["charactersDelivered"] == nil {
                let count = request.personCharactersDelivered
                if count > 0 {
                    fault.disposition["charactersDelivered"] = count
                    if fault.disposition["delivery"] as? String != "sent-unverified" { fault.disposition["delivery"] = "unknown" }
                    fault.disposition["retry"] = "read-first"
                    frame = faultFrame(fault)
                }
            }
            if fault.code == "USER_STOPPED", userStop.stoppedByEscape(request.id) {
                fault.disposition["physicalEscape"] = true
                frame = faultFrame(fault)
            }
        }
        // The watchdog exits immediately after writing. Another request may
        // own a persistent modifier, even when this request has no ticket.
        if !checkClipboard {
            let released = inputRelease.releaseBeforeExit()
            if var fault = frame.error, fault.code == "USER_STOPPED" {
                fault.disposition["stopRelease"] = released ? "posted" : "unconfirmed"
                frame = faultFrame(released ? fault : fault.requiringRestart())
            }
        }
        // The last sample or an Escape edge can win after normal input
        // cleanup. Only the winning request writer may clear keyboard state.
        if checkClipboard, stopBound, var fault = frame.error, fault.code == "USER_STOPPED",
           eventError?.disposition["stopRelease"] == nil {
            var released = inputRelease.stop()
            do { try self.releaseHeldInput() } catch { released = false }
            released = released && inputRelease.confirmed
            fault.disposition["stopRelease"] = released ? "posted" : "unconfirmed"
            frame = faultFrame(released ? fault : fault.requiringRestart())
        }
        if var fault = frame.error, history?.rowReturned == true {
            fault.disposition["rowReturned"] = true
            frame = faultFrame(fault)
        }
        #endif
        request.actionEvent?.finish(result: frame.result, error: frame.error, admitted: request.inputAdmitted)
        if var bytes = frame.bytes {
            frame.refusal?.recordRefusal()
            if let progress = request.progressReply { progress(bytes) }
            else { bytes.append(10); FileHandle.standardOutput.write(bytes) }
        }
        #if !SLEIGHT_DRIVER_GATE_MINIMAL
        if DriverPersonProofTrace.enabled, let history = request.gatePersonHistory {
            let fields = frame.error?.disposition ?? frame.result
            let refused = frame.error?.code == "PERSON_TOOK_OVER" || driverBoolean(fields?["personTookOver"]) == true
            let trace = request.personWatch?.proofTrace ?? DriverPersonProofTrace()
            driverInputDiagnostic(trace.record(call: request.id, history: history, refused: refused,
                delivery: fields?["delivery"] as? String))
        }
        #endif
        return frame.error?.unhealthy == true || driverBoolean(frame.result?["unhealthy"]) == true
    }
    private func watchdogFault() -> DriverFault {
        DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .protocolDeadlineExceeded4)
    }
    func serve() {
        func checkpoint(_ id: Int, _ kind: String, _ payload: DriverObject) {
            let envelope: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
                                          "id": id, "checkpoint": kind]
            output.lock(); defer { output.unlock() }
            var data = try! JSONSerialization.data(withJSONObject: envelope.merging(payload) { header, _ in header })
            data.append(10)
            FileHandle.standardOutput.write(data)
        }
        // Scope may need a main-thread lookup. Keep Stop and operation
        // controls responsive even when the serial worker is awaiting policy.
        let starts = DispatchQueue(label: "sleight.person-start", qos: .userInitiated)
        var buffer = Data(), previous = 0
        while true {
            let chunk = FileHandle.standardInput.availableData
            if chunk.isEmpty {
                if !buffer.isEmpty { _exit(65) }
                controls.withLock { for request in requests.values where request.operationMailbox != nil { request.cancelInput() } }
                queue.sync { core.endLive() }
                let stopped = DispatchSemaphore(value: 0)
                DispatchQueue.global().async { self.onEOF(); stopped.signal() }
                _ = stopped.wait(timeout: .now() + 2)
                _exit(0)
            }
            buffer.append(chunk)
            while let lf = buffer.firstIndex(of: 10) {
                let line = buffer[..<lf]; guard line.count <= driverLineLimit else { _exit(65) }
                let request: DriverRequest
                var cancelBeforeInput = false
                var geometryTurn: String?
                do {
                    var object = try DriverJSON.decode(Data(line))
                    if object["control"] as? String == "person-start" {
                        guard Set(object.keys) == ["protocol", "platform", "nonce", "control", "id"],
                              object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
                              object["nonce"] as? String == nonce, let id = driverInteger(object["id"]),
                              id > previous else { _exit(65) }
                        previous = id
                        starts.async { [self] in
                            guard core.person.markStart(id) else { _exit(65) }
                            let ack: DriverObject = ["protocol": driverProtocol, "platform": "darwin",
                                "nonce": nonce, "id": id, "control": "person-started"]
                            var data = try! JSONSerialization.data(withJSONObject: ack)
                            data.append(10)
                            output.lock(); defer { output.unlock() }
                            FileHandle.standardOutput.write(data)
                        }
                        buffer.removeSubrange(...lf); continue
                    }
                    if let command = object["control"] as? String, ["operation-step", "operation-finish"].contains(command) {
                        let keys: Set<String> = ["protocol", "platform", "nonce", "id", "control", "token", "cursor", "ordinal"]
                        guard Set(object.keys) == (command == "operation-step" ? keys.union(["request"]) : keys),
                              object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
                              object["nonce"] as? String == nonce, let id = driverInteger(object["id"]),
                              let (parent, mailbox) = controls.withLock({ () -> (DriverRequest, DriverOperation)? in
                                  guard let parent = requests[id], let mailbox = parent.operationMailbox else { return nil }
                                  return (parent, mailbox)
                              }) else { _exit(65) }
                        if command == "operation-step" {
                            guard let child = object["request"] as? DriverObject,
                                  let childID = driverInteger(child["id"]), childID > previous else { _exit(65) }
                            previous = childID
                        }
                        if !mailbox.receive(object) { parent.cancelInput() }
                        buffer.removeSubrange(...lf); continue
                    }
                    if object["control"] as? String == "live-end" {
                        guard Set(object.keys) == ["protocol", "platform", "nonce", "control"],
                              object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
                              object["nonce"] as? String == nonce else { _exit(65) }
                        queue.async { [self] in core.endLive() }
                        buffer.removeSubrange(...lf); continue
                    }
                    if object["control"] as? String == "geometry-end" {
                        guard Set(object.keys) == ["protocol", "platform", "nonce", "control", "turn"],
                              object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
                              object["nonce"] as? String == nonce, let token = object["turn"] as? String,
                              token.count == 32, token.allSatisfy({ "0123456789abcdef".contains($0) }) else { _exit(65) }
                        queue.async { [self] in core.geometry.end(token) }
                        buffer.removeSubrange(...lf); continue
                    }
                    if let token = object.removeValue(forKey: "geometryTurn") {
                        guard let token = token as? String, token.count == 32,
                              token.allSatisfy({ "0123456789abcdef".contains($0) }) else { _exit(65) }
                        geometryTurn = token
                    }
                    if let command = object["control"] as? String, ["cancel", "allow", "deny"].contains(command) {
                        guard Set(object.keys) == ["protocol", "platform", "nonce", "id", "control"],
                              object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
                              object["nonce"] as? String == nonce, let id = driverInteger(object["id"]), id > 0,
                              let command = object["control"] as? String, ["cancel", "allow", "deny"].contains(command) else { _exit(65) }
                        controls.lock(); let pending = requests[id]; controls.unlock()
                        if command == "cancel" { pending?.cancelInput() }
                        else { pending?.authorizeInput(command == "allow") }
                        buffer.removeSubrange(...lf); continue
                    }
                    if object["control"] as? String == "cancel-before-input" {
                        object.removeValue(forKey: "control"); cancelBeforeInput = true
                    } else if object["control"] != nil {
                        if try userStop.receive(object, nonce: nonce) {
                            let posted = inputRelease.stop()
                            let receipt: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
                                "control": "released", "release": posted ? "posted" : "unconfirmed"]
                            output.lock()
                            if var bytes = try? JSONSerialization.data(withJSONObject: receipt) {
                                bytes.append(10); FileHandle.standardOutput.write(bytes)
                            }
                            output.unlock()
                        } else if object["control"] as? String == "prompt" && !userStop.stopped { inputRelease.prompt() }
                        buffer.removeSubrange(...lf)
                        continue
                    }
                    request = try DriverRequest(object, nonce: nonce, previous: previous)
                    if cancelBeforeInput && !request.isAction && request.operation != "localTool" { throw DriverFault("DRIVER_PROTOCOL", site: .protocolDriverProtocol17) }
                    if request.operation == "operation" {
                        let id = request.id
                        request.progressNotify = checkpoint
                        request.operationMailbox = try DriverOperation(request) { checkpoint(id, "operation", $0) }
                    }
                }
                catch { _exit(65) }
                previous = request.id; buffer.removeSubrange(...lf)
                if request.remaining <= 0 {
                    _ = reply(request, error: DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .protocolDeadlineExceeded3), checkClipboard: false); _exit(70)
                }
                controls.lock(); requests[request.id] = request; controls.unlock()
                request.parentAdmission = { [weak request] in
                    guard let request = request else { throw DriverFault("PERSON_TOOK_OVER", site: .protocolPersonTookOver3) }
                    _ = try request.awaitParentAdmission {
                        checkpoint(request.id, "person-wait", request.personObservation.map { ["observation": $0] } ?? [:])
                    }
                }
                if request.operation == "click", request.params["selectOption"] is String {
                    request.selectOptionPolicy = { [weak request] labels in
                        guard let request else { return false }
                        return try request.awaitSelectOptions(labels) {
                            checkpoint(request.id, "select-options", ["labels": labels])
                        }
                    }
                }
                let input = request.bindsInputStop
                if input {
                    let ticket = userStop.enqueue(request.id)
                    request.stopCheck = { try ticket.check() }
                    request.inputRelease = inputRelease
                    if cancelBeforeInput { userStop.cancel(request.id) }
                }
                // Watchdog starts at receipt, including time waiting in the serial queue.
                let finished = DriverCompletion(request: request.id, deadline: request.hardDeadline)
                DispatchQueue.global().asyncAfter(deadline: .now() + request.remaining) { [self] in
                    if reply(request, error: watchdogFault(),
                             checkClipboard: false, completion: finished) != nil {
                        _exit(70)
                    }
                }
                let capturedGeometryTurn = geometryTurn
                queue.async { [self] in
                    DriverRefusalDiagnostics.begin(request.id, request.operation)
                    defer { DriverRefusalDiagnostics.end() }
                    if request.maySendInput { request.startGatePersonHistory(core.person.startRequestHistory(parentToken: request.personToken as? String)) }
                    if let token = capturedGeometryTurn { core.geometry.begin(token) }
                    defer {
                        controls.lock(); requests.removeValue(forKey: request.id)
                        request.operationMailbox = nil; request.progressNotify = nil
                        controls.unlock()
                    }
                    var result: DriverObject?, failure: DriverFault?, textReceipt: DriverObject?
                    defer { if input { DriverRecord.shared.finishInput(request: request, core: core) } }
                    if input {
                        if !userStop.stopped { inputRelease.prompt() }
                        userStop.begin(request.id)
                    }
                    do {
                        try request.check()
                        result = try core.session.withRequestPower {
                            if let value = request.params["allowLocked"], driverBoolean(value) == nil { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams12) }
                            if request.isAction {
                                guard request.params["read"] == nil || ["full", "none"].contains(request.params["read"] as? String ?? "") else { throw DriverFault("INVALID_PARAMS", site: .protocolInvalidParams13) }
                            }
                            let run = { [self] () throws -> DriverObject in
                                // Identity work answers before the watchdog below exits.
                                let value = try DriverIdentityBudget.within(request.deadline - DriverIdentityBudget.replyMargin) { try handle(request) }
                                // The final check or cleanup may throw after typing.
                                if request.operation == "typeText" { textReceipt = value }
                                try request.check(); return value
                            }
                            if driverSessionExemptMethods.contains(request.operation) { return try run() }
                            return try core.session.withPhasedDesktopRequest(allowLocked: request.allowLocked) { check, lock in
                                try request.withSessionCheck(check, lock: lock, run)
                            }
                        }
                    } catch let fault as DriverFault { failure = fault }
                    catch { failure = DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .protocolDriverInternal2) }
                    request.finishInputRequest(registry: input ? inputRelease : nil)
                    defer { request.personWatch?.finish() }
                    if inputRelease.failed {
                        var fault = DriverFault(failure?.code ?? "ACTION_UNCONFIRMED", unhealthy: true, site: .protocolFault2)
                        fault.disposition = failure?.disposition ?? [:]
                        fault.disposition["stopRelease"] = "unconfirmed"
                        failure = fault; result = nil
                    }
                    if input {
                        if userStop.stopped {
                            // The input lanes unwind first. Persistent modifiers from
                            // earlier calls also belong to this helper, even on a drag.
                            var unhealthy = failure?.unhealthy == true || driverBoolean(result?["unhealthy"]) == true
                            do { try releaseHeldInput() }
                            catch { unhealthy = true }
                            if !inputRelease.confirmed { unhealthy = true }
                            var stopped = DriverFault("USER_STOPPED", unhealthy: unhealthy, site: .protocolUserStopped)
                            stopped.disposition = (failure?.disposition ?? [:]).filter { !["code", "message", "next", "unhealthy"].contains($0.key) }
                            if let textReceipt {
                                for key in ["charactersPosted", "charactersDelivered", "delivery", "retry", "requiresRead", "personTookOver", "clipboardChanged"]
                                    where stopped.disposition[key] == nil {
                                    stopped.disposition[key] = textReceipt[key]
                                }
                            }
                            stopped.disposition["stopRelease"] = unhealthy ? "unconfirmed" : "posted"
                            failure = stopped; result = nil
                        }
                    }
                    defer { if input { userStop.end(request.id) } }
                    // Keep the watchdog armed through the final server read.
                    // Only the winner serializes output and finishes the event.
                    if let unhealthy = reply(request, result: result, error: failure, completion: finished) {
                        if unhealthy { _exit(70) }
                    } else {
                        // The watchdog claimed the reply and owns process exit.
                        // Do not let EOF race that write and exit successfully.
                        DispatchSemaphore(value: 0).wait()
                    }
                }
            }
            if buffer.count > driverLineLimit { _exit(65) }
        }
    }
}

private struct DriverReplyFrame {
    let bytes: Data?
    let result: DriverObject?
    let error: DriverFault?
    let refusal: DriverFault?
}

final class DriverCompletion {
    enum Reason: Equatable { case original, person, stopped, stoppedWithPerson, unknownInput }
    struct Variants<Payload> {
        let original: Payload
        let person: Payload
        let stopped: Payload
        let stoppedWithPerson: Payload
        var unknownInput: Payload? = nil
    }
    final class Published<Payload> {
        private let request: Int
        private let lock = NSLock()
        private var value: Payload?
        fileprivate init(request: Int, value: Payload) { self.request = request; self.value = value }
        func spend(for request: Int) -> Payload? {
            lock.withLock {
                guard request == self.request else { return nil }
                defer { value = nil }
                return value
            }
        }
    }
    private let request: Int
    private let deadline: Double
    private let lock = NSLock()
    private var done = false
    init(request: Int, deadline: Double = .infinity) { self.request = request; self.deadline = deadline }
    var expired: Bool { ProcessInfo.processInfo.systemUptime >= deadline }
    func seal<T>(_ prepared: Variants<T>, stopped: Bool, person: Bool, lossOnly: Bool = false) -> Published<T>? {
        lock.withLock {
            guard !done else { return nil }
            done = true
            let value: T
            switch (stopped, person) {
            case (true, true): value = lossOnly ? prepared.stopped : prepared.stoppedWithPerson
            case (true, false): value = prepared.stopped
            case (false, true): value = lossOnly ? prepared.unknownInput ?? prepared.person : prepared.person
            case (false, false): value = prepared.original
            }
            return Published(request: request, value: value)
        }
    }
}

// The watchdog can reply while the serial action queue is still unwinding.
private final class DriverDeliveredCharacters {
    private let lock = NSLock()
    private var value = 0
    var count: Int { lock.withLock { value } }
    func add(_ count: Int) { lock.withLock { value += count } }
}

private extension DriverRequest {
}

extension DriverRequest {
    private func issueInputTicket() -> DriverInputTicket {
        inputState.lock.lock()
        let ticket = inputState.ticket ?? DriverInputTicket(issuing: self)
        inputState.ticket = ticket
        inputState.lock.unlock()
        // Held until the runtime disarms the registry when this request ends.
        inputRelease?.arm({ [self] kind in try ticket.check(self, kind) },
                          validating: { [self] kind in try ticket.validate(self, kind) })
        return ticket
    }
    func checkInputTicket(_ kind: DriverPostKind) throws {
        inputState.lock.lock(); let ticket = inputState.ticket; inputState.lock.unlock()
        guard let ticket = ticket else { throw DriverInputTicket.missing("not-admitted") }
        if let history = gatePersonHistory, history.verdict != .quiet { throw DriverPersonWatch.historyRefusal() }
        try ticket.check(self, kind)
    }
    func retireInputTicket() {
        inputState.lock.lock(); let ticket = inputState.ticket; inputState.lock.unlock()
        ticket?.retire("request-ended")
    }
    func setSecureInputProbe(_ probe: @escaping (Int32?) -> Bool) {
        inputState.lock.lock(); inputState.secureInput = probe; inputState.lock.unlock()
    }
    // Whether the target process holds secure event input (strip2 F1). Only
    // keys and text ask: pointer input never types into a field.
    func secureInputActive(for pid: Int32? = nil) -> Bool {
        inputState.lock.lock(); let probe = inputState.secureInput, target = inputState.secureTarget; inputState.lock.unlock()
        return probe?(pid ?? target) ?? false
    }
    fileprivate func finishInputRequest(registry: DriverInputRelease?) {
        retireInputTicket()
        registry?.disarm()
    }
}

private extension DriverRuntime {
    func attachInputWatches(to request: DriverRequest) {
        request.watchClipboard(clipboardWatch)
        request.setSecureInputProbe { [core] pid in core.session.secureInputHeld(by: pid) }
    }

}


extension DriverRequest {
    var completedClick: DriverCompletedClick? {
        inputState.lock.withLock { inputState.completedClick }
    }

    func confirmCompletedClick(_ bound: DriverBoundWindow, steps: [DriverPointerStep],
                               postsBefore: Int, sequence: UInt64) {
        guard method == "click", ownSheet == nil, bound.window["bundleId"] as? String == "org.mozilla.firefox",
              steps.map({ $0.event.type }) == [.leftMouseDown, .leftMouseUp],
              steps[0].release?.type == steps[1].event.type else { return }
        inputState.lock.withLock {
            guard inputState.browserPosts == postsBefore + steps.count, let last = inputState.lastBrowserPost else { return }
            inputState.completedClick = DriverCompletedClick(bound: bound, count: inputState.browserPosts,
                                                            last: last, personSequence: sequence)
        }
    }

    func withCompletedClickObservation<T>(_ observe: () throws -> T) rethrows -> T {
        let previous = observingCompletedClick
        observingCompletedClick = completedClick != nil
        defer { observingCompletedClick = previous }
        return try observe()
    }
}

private extension DriverRuntime {
    func settleCompletedClick(_ request: DriverRequest, _ core: DriverCore, _ settle: Handler) throws -> DriverObject {
        try request.withCompletedClickObservation { try settle(request, core) }
    }
}

private extension DriverRequest {

    // AXMain and AXRaise can change the app's state before this request sends a key.
    func recordWindowSelectionAttempt() {
        inputState.lock.withLock { inputState.windowSelectionAttempted = true }
    }
    var windowSelectionWasAttempted: Bool { inputState.lock.withLock { inputState.windowSelectionAttempted } }
    // Delivery evidence includes a selection attempt or a post that cleared the legacy input ticket.
    func inputTicketPosted() -> Bool {
        #if !SLEIGHT_DRIVER_GATE_MINIMAL
        // A status item clears the legacy AX check before proving the icon.
        // Both AX and pointer dispatch record their first effect under Stop.
        if inputState.operation == "localTool", let history = gatePersonHistory,
           case .statusItem? = try? DriverGateScopedPurpose.from(operation: inputState.operation, parameters: inputState.parameters) {
            return history.effectWasStarted
        }
        if gatePersonHistory?.effectWasStarted == true { return true }
        #endif
        let (ticket, selected) = inputState.lock.withLock { (inputState.ticket, inputState.windowSelectionAttempted) }
        return selected || ticket?.posted == true
    }
    var inputTicketIssued: Bool { inputState.lock.withLock { inputState.ticket != nil } }
}
