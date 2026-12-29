// Inert dependencies of replyEnvelope. No AX tree, input provider or clipboard.
struct DriverRowWindowObservation {}
func driverInputDiagnostic(_ record: DriverObject) {}
func driverDialogTag(_ result: DriverObject) -> DriverObject { result }

struct DriverRequest {
    struct Watch { let inputUnknown = false }
    let operation: String
    let params: DriverObject
    let id = 1
    let isAction = true, inputAdmitted = true
    let windowSelectionWasAttempted = false, isGateOpenEnvelope = false
    let personWatch: Watch? = nil
    let personWaitCapMs: Int? = nil
    let waitedForPersonMs = 0.0
    let context: String? = nil
    func finishClipboard() throws -> Bool { false }
    func dialogAfterInput() -> Bool { false }
    func inputTicketPosted() -> Bool { true }
}

let writeParams = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! DriverObject

func refusal(_ line: Any?, operation: String = "typeText", params: DriverObject = writeParams,
             site: DriverSite = .gateTargetChanged, code: String = "TARGET_CHANGED",
             existing: Int? = nil) -> DriverObject {
    var origin = DriverFault(code, site: site)
    origin.disposition["gateLine"] = line
    origin.disposition["fixtureOnly"] = 71
    let keyboard = DriverKeyboardFault(code: code, delivery: "sent-unverified", cleanupComplete: true,
                                       unhealthy: false, charactersDelivered: 1, refusalOrigin: origin)
    var fault = adaptKeyboardFault(keyboard)
    precondition(fault.disposition["gateLine"] == nil)
    if let existing { fault.disposition["gateLine"] = existing }
    let request = DriverRequest(operation: operation, params: params)
    return DriverRuntime().replyEnvelope(request, error: fault)
}

var ordinary = writeParams
ordinary.removeValue(forKey: "openStep")
let replies: [String: DriverObject] = [
    "write": refusal(3925), "lower": refusal(1), "upper": refusal(100000),
    "absent": refusal(nil), "string": refusal("3925"), "boolean": refusal(true),
    "fraction": refusal(1.5), "zero": refusal(0), "negative": refusal(-1), "high": refusal(100001),
    "ordinary": refusal(3925, params: ordinary), "otherMethod": refusal(3925, operation: "setValue"),
    "otherSite": refusal(3925, site: .keyboardTargetChanged), "otherCode": refusal(3925, code: "AX_UNAVAILABLE"),
    "existing": refusal(3925, existing: 4210)
]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: replies))
