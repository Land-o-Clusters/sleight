import Foundation
import ApplicationServices

// One mailbox per request. The stdin thread delivers cancellation directly to
// DriverRequest, independently of the serial worker waiting for the next step.
final class DriverOperation {
    private let lock = NSLock()
    private let ready = DispatchSemaphore(value: 0)
    private var expected: Int?
    private var parked: DriverObject?
    private let token: String
    private let root: DriverRequest
    private let verb: String
    private let windowID: String
    private let start: String
    private let pid: Int
    private let bundle: String
    private var ordinal = 0, cursor = 0
    private let notify: (DriverObject) -> Void

    init(_ request: DriverRequest, notify: @escaping (DriverObject) -> Void) throws {
        try request.keys(["windowId", "processStart", "args"], optional: ["readId", "personToken"])
        guard let args = request.params["args"] as? [DriverObject], args.count == 1,
              let window = request.params["windowId"] as? String, let start = request.params["processStart"] as? String,
              let pid = driverInteger(args[0]["pid"]), pid > 1, let bundle = args[0]["bundleId"] as? String,
              let token = args[0]["token"] as? String, UUID(uuidString: token) != nil,
              let verb = args[0]["verb"] as? String, ["open", "fillBatch"].contains(verb),
              let steps = args[0]["steps"] as? [DriverObject], (1...16).contains(steps.count) else { throw request.invalidParams("params") }
        self.root = request; self.notify = notify; self.token = token; self.verb = verb
        self.windowID = window; self.start = start; self.pid = pid; self.bundle = bundle
    }

    func receive(_ frame: DriverObject) -> Bool {
        lock.withLock {
            guard let index = expected, driverInteger(frame["cursor"]) == index,
                  frame["token"] as? String == token, parked == nil else { return false }
            expected = nil
            parked = frame
            ready.signal()
            return true
        }
    }

    private func next(_ previous: DriverObject?) throws -> DriverObject {
        try root.check()
        lock.withLock { expected = cursor }
        notify(["token": token, "cursor": cursor, "previous": previous as Any? ?? NSNull()])
        while ready.wait(timeout: .now() + 0.010) != .success { try root.check() }
        try root.check()
        return try lock.withLock {
            guard let frame = parked else { throw root.invalidParams("params") }
            parked = nil
            return frame
        }
    }

    private func authorize(_ child: DriverRequest, _ frame: DriverObject, _ core: DriverCore) throws {
        let input = child.isAction
        guard driverInteger(try core.inventory.bound(child.params)["pid"]) == pid, child.params["processStart"] as? String == start,
              child.allowLocked == root.allowLocked,
              driverInteger(frame["ordinal"]) == ordinal + (input ? 1 : 0),
              input || ["verifyWindowIdentity", "getAXState", "appModals", "personState"].contains(child.operation) else {
            throw root.invalidParams("params")
        }
        // The only authorized write on a read is the ordinary renderer
        // lease. The renderer rechecks ownership and performs its cleanup.
        guard input else {
            if let raw = child.params["args"] {
                guard child.operation == "getAXState", let args = raw as? [DriverObject], args.count == 1,
                      Set(args[0].keys) == ["renderer", "lease"], driverBoolean(args[0]["renderer"]) == true,
                      let lease = args[0]["lease"] as? DriverObject, Set(lease.keys) == ["pid", "bundleId", "processStart", "token"],
                      driverInteger(lease["pid"]) == pid, lease["processStart"] as? String == start,
                      lease["bundleId"] as? String == bundle, let token = lease["token"] as? String, !token.isEmpty else {
                    throw root.invalidParams("params")
                }
            }
            return
        }
        let methods = verb == "fillBatch" ? ["setValue", "click"] : ["typeText", "pressKey"]
        guard methods.contains(child.operation) else { throw root.invalidParams("params") }
        ordinal += 1
    }

    func run(_ runtime: DriverRuntime) throws -> DriverObject {
        let core = runtime.core
        let person = root.params["personToken"] as? String
        guard let history = root.gatePersonHistory, let process = pid_t(exactly: pid) else {
            throw root.invalidParams("params")
        }
        let window: DriverObject = ["windowId": windowID, "processStart": start, "pid": pid, "bundleId": bundle]
        let watch = try core.person.begin(window: window, token: person, requestHistory: history)
        root.personWatch = watch
        watch.monitor(global: false) { [weak root = self.root] in root?.inputRelease?.yieldForPerson() }
        var previous: DriverObject?, lastID = root.id
        while cursor <= 256 {
            let frame = try next(previous)
            try core.inventory.checkProcess(process, start: start)
            while try watch.check() != nil || history.verdict == .pointerPause {
                try watch.checkLatch()
                _ = try watch.waitForQuiet(remaining: { self.root.remaining }, checkpoint: {
                    try self.root.check()
                }, waiting: { _ in self.root.actionEvent?.waitingForPerson() })
                if let quiet = watch.proveGateQuiet() { _ = history.resume(quiet) }
                try root.inputRelease?.resumePerson()
            }
            if frame["control"] as? String == "operation-finish" {
                guard driverInteger(frame["ordinal"]) == ordinal, frame["request"] == nil else { throw root.invalidParams("params") }
                return ["token": token, "cursor": cursor, "ordinal": ordinal, "cleanup": "confirmed"]
            }
            guard cursor < 256, var object = frame["request"] as? DriverObject else { throw root.invalidParams("params") }
            if let raw = object.removeValue(forKey: "geometryTurn") {
                guard let turn = raw as? String, turn.count == 32, turn.allSatisfy({ "0123456789abcdef".contains($0) })
                    else { throw root.invalidParams("params") }
                core.geometry.begin(turn)
            }
            let child = try DriverRequest(object, nonce: runtime.nonce, previous: lastID)
            guard !child.isAction || child.params["read"] == nil ||
                ["full", "none"].contains(child.params["read"] as? String ?? "") else {
                throw root.invalidParams("read")
            }
            lastID = child.id
            // No shared InputAdmission or effect bit. The enclosing watch and
            // deadline stay live through policy waits, posts and the final read.
            previous = try runtime.operationStep(child, parent: root) {
                try self.authorize(child, frame, core)
                return try runtime.handle(child)
            }
            cursor += 1
            let report = (previous?["result"] ?? previous?["error"]) as? DriverObject
            if driverBoolean(report?["unhealthy"]) == true { throw DriverPersonWatch.historyRefusal(unhealthy: true) }
        }
        throw root.invalidParams("params")
    }
}
