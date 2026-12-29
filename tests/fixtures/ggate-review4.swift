import ApplicationServices
import Foundation

let driverProtocol = "sleight.driver/1"
struct DriverRowWindowObservation {}
func driverInputDiagnostic(_ record: DriverObject) {}
func driverClean(_ value: Any?) -> String { value as? String ?? "" }

final class DriverNode {
    var values: DriverObject = [:]
    func same(_ other: DriverNode) -> Bool { self === other }
    func attributes(_ keys: [String], request: DriverRequest, strict: Bool) throws -> DriverObject {
        values.filter { keys.contains($0.key) }
    }
    func frame(_ request: DriverRequest) throws -> CGRect { .zero }
}

struct DriverElement {
    var number = 1
    let node: DriverNode
    let parent: DriverNode?
    var coordinateIdentity: [String: String]
    var role = "AXTextField"
    var subrole = ""
    var identifier = "field"
    var label = "Receiver"
    var focused = true
    var secure = false
    var depth = 1
    var frame: CGRect?
    var scrollValueBytes: Range<Int>?
}

struct DriverReadMap {
    struct SettleTree { let digest: String }
    let id: Int
    let processStart: String
    let root: DriverNode
    let elements: [Int: DriverElement]
    var truncated = false
    var subtreesComplete = true
    var settleTree: SettleTree?
    var text: String?
    var windowIDs: Set<String> = []
    var surfaceWindows: Set<String>? = nil
    var surfaceWindowID: String? = nil
    var repeatAliases: [Int] = []
    var inputLineage: String?
}

struct DriverFixturePersonWatch {
    let strictMode = false
    let inputUnknown = false
}

struct DriverRequest {
    var isGateOpenEnvelope: Bool { false }
    var windowSelectionWasAttempted: Bool { false }
    let operation: String
    let inputAdmitted: Bool
    let id = 1
    let isAction = true
    let params: DriverObject = [:]
    let personDeliveredText = ""
    let personWatch: DriverFixturePersonWatch? = nil
    let personWaitCapMs: Int? = nil
    let waitedForPersonMs: Double = 0
    let context: String? = nil
    func finishClipboard() throws -> Bool { false }
    func dialogAfterInput() -> Bool { false }
    func inputTicketPosted() -> Bool { false }
    func withDirectDeadlineProgress(_ fault: DriverFault) -> DriverFault { fault }
}

func driverCoordinateIdentity(_ attrs: DriverObject, attributes: [String]) -> [String: String] {
    Dictionary(uniqueKeysWithValues: attributes.map { ($0, attrs[$0] as? String ?? "missing") })
}
func driverDialogTag(_ result: DriverObject) -> DriverObject { result }

struct DriverPersonSample {
    let frontmostPID: Int? = 312
    let pointerPID: Int? = 42
    var witness: DriverWitnessProof?
}

struct DriverPersonTouches {
    static let shared = Self()
    func touch(_ pid: Int?, at: Double) {}
}

struct DriverOwnPosts {
    static let shared = Self()
    func consume(type: UInt32, sourcePID: Int64, nonce: Int64?, at: Double) -> Bool { false }
}

@main enum ReviewFourFixture {
    static func fieldReproof(retained: String, sampled: String, fresh: String, live: String, selection: [Int] = [1, 0]) throws -> Bool {
        let field = DriverNode(), root = DriverNode()
        func read(_ id: Int, value: String) -> DriverReadMap {
            let row = DriverElement(node: field, parent: root, coordinateIdentity: [kAXValueAttribute: value])
            return DriverReadMap(id: id, processStart: "7.0", root: root, elements: [1: row])
        }
        let old = read(1, value: retained)
        field.values = [kAXRoleAttribute: "AXTextField", kAXValueAttribute: sampled, kAXSelectedTextRangeAttribute: [1, 0]]
        let request = DriverRequest(operation: "typeText", inputAdmitted: false)
        let facts = try DriverPauseFacts(map: old, request: request)
        let new = read(2, value: fresh)
        field.values = [kAXRoleAttribute: "AXTextField", kAXValueAttribute: live, kAXSelectedTextRangeAttribute: selection]
        return try facts.changed(new, request: request) == nil
    }

    static func recoveredTap(_ outcome: String) -> String {
        var time: Double = 10
        var permitted = false
        let witness = DriverInputWitness(providers: .init(preflight: { permitted }, install: { _ in false },
            enabled: { true }, secure: { false }, drain: { true }, now: { time },
            rebuild: { receive in
                if outcome == "key" || outcome == "parent-key" || outcome == "gap" || outcome == "lost" {
                    receive(14, time, 7, nil, 312, 42)
                }
                if outcome == "gap" {
                    for _ in 0..<4096 { receive(22, time, 0, nil, 312, 42) }
                }
                return true
            }))
        let parent = witness.proof()
        let history = DriverGatePersonHistory(.init(at: time, counters: [10: 1, 11: 1, 12: 1],
            keyboardHeld: false, pointerHeld: false, touchEpoch: 0, strict: false,
            tap: witness.gateCheckpoint(), parentToken: "parent"))
        if outcome != "absent" {
            permitted = true
            time += 0.01
            witness.rebuildIfDown()
            if outcome == "lost" { witness.invalidate("fixture loss") }
        }
        if outcome != "key" { history.includeParentTap(parent.gateCheckpoint) }
        let current = DriverPersonSample(witness: witness.proof())
        reconcileWatch(history, previous: .init(witness: parent), current: current, now: time)
        return String(describing: history.verdict)
    }

    static func main() throws {
        let actions = try [
            fieldReproof(retained: "cat", sampled: "cat", fresh: "cat", live: "cat"),
            fieldReproof(retained: "cat", sampled: "dog", fresh: "dog", live: "dog"),
            fieldReproof(retained: "cat", sampled: "cat", fresh: "cat", live: "dog"),
            fieldReproof(retained: "cat", sampled: "cat", fresh: "cat", live: "cat", selection: [2, 0])
        ]
        let nativeDenial = fixtureNativeDenial()
        func delivery(_ value: DriverObject) -> [String] {
            [value["delivery"] as? String ?? "", value["retry"] as? String ?? ""]
        }
        let request = DriverRequest(operation: "click", inputAdmitted: false)
        let runtime = DriverRuntime()
        let direct = runtime.replyEnvelope(request, error: nativeDenial, checkClipboard: false)
        let ordinary = runtime.replyEnvelope(request, error: DriverFault("TARGET_CHANGED"), checkClipboard: false)
        let key = DriverKeyboardFault(code: nativeDenial.code, delivery: "not-sent", cleanupComplete: true,
            unhealthy: false, refusalOrigin: nativeDenial)
        let keyboardAfter = DriverKeyboardFault(code: nativeDenial.code, delivery: "unknown", cleanupComplete: false,
            unhealthy: false)
        let results: DriverObject = [
            "fingerprint": actions,
            "tap": ["absent", "quiet", "key", "parent-key", "gap", "lost"].map(recoveredTap),
            "native-retry": [delivery(direct["error"] as? DriverObject ?? [:]), delivery(ordinary["error"] as? DriverObject ?? [:])],
            "keyboard-retry": [delivery(key.json), delivery(keyboardAfter.json)]
        ]
        let data = try JSONSerialization.data(withJSONObject: results)
        print(String(decoding: data, as: UTF8.self))
    }
}
