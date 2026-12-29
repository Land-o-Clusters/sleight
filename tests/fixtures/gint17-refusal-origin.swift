// Inert transport, fixture inventory and recording sinks. No OS event is posted.
let data = try! DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let core = DriverCore(fixture: data)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!, clipboardCount: { 0 })
let gint18Compound = data["compound"] as? String
var gint18Active = false, gint18Now = 0.0, gint18Beliefs = [Bool]()
let gint18Focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 90, processStart: "90", window: nil) },
    belief: { _, _ in gint18Active }, makeEvent: { value in { _ in
        gint18Active = value; gint18Beliefs.append(value)
    } }, now: { gint18Now }, pause: { gint18Now += $0 }, restore: { _, _, _ in false },
    frontmost: { DriverFocusSnapshot(pid: 90, processStart: "90", window: nil) }, personInputSince: { _ in false }))
func gint18Origin() throws -> DriverFault {
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": runtime.nonce,
        "id": 1, "method": "click", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000],
        nonce: runtime.nonce, previous: 0)
    // The recorded error is supplied through the production fake-node transport.
    do { _ = try DriverNode(fake: [kAXDescriptionAttribute: ["axError": -25200]], path: "origin")
        .attributes([kAXDescriptionAttribute], request: request, strict: true) }
    catch let fault as DriverFault { return fault }
    fatalError("the injected description fault must refuse")
}
var posts = 0, releases = 0
// D157 (strip1a): a pointer down needs the gate's Hold, so posts go through the gate's fixture transport.
struct Gint17Prepared: DriverPointerPrepared {
    let gated: DriverPointerPrepared
    func validate(_ index: Int) throws {
        guard let kind = gint18Compound, !kind.hasPrefix("focus-") else { return }
        guard gint18Active else { throw DriverFault("DRIVER_INTERNAL", "compound fixture never entered belief") }
        let fault = try gint18Origin()
        if kind == "pointer" { throw DriverPointerFault(code: fault.code, message: fault.message, refusalOrigin: fault) }
        throw fault
    }
    func send(_ index: Int) throws {
        posts += 1
        if let id = driverInteger(data["focusFixtureSite"]), let site = DriverSite(rawValue: id) {
            let origin = driverKeyboardWindowFault("window-read-budget", site: site)
            if gint18Compound == "focus-wrapped-after-down" {
                // The pointer transport can report an attempted dispatch with
                // the original focus failure attached as the private cause.
                throw DriverPointerFault(code: "POINTER_DISPATCH_FAILED", message: "Pointer dispatch stopped.", refusalOrigin: origin)
            }
            throw origin
        }
        try gated.send(index)
    }
    func release(_ index: Int) throws { releases += 1; try gated.release(index) }
}
struct Gint17Sink: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        try prepare(steps, window: window, target: .unbound)
    }
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        Gint17Prepared(gated: try DriverPointerNativeSink().prepare(steps, window: window, target: target))
    }
}
let keys = DriverKeyboard(layout: { [:] }, makeEvent: { _ in { _ in posts += 1 } }, beforeInput: { _, _ in
    // The test replaces only this adapter's AX transport and messaging timeout.
    // Its production failure construction supplies the original numeric site.
    _ = try DriverTextAccess.system.copy(AXUIElementCreateApplication(1), kAXDescriptionAttribute, 1)
})
for method in data["coreMethods"] as! [String] {
    runtime.register(method: method) { request, core in
        if ["ping", "health"].contains(request.method) {
            return ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods]
        }
        if request.method == "getAXState" { return try core.readTree(request.params, request: request) }
        return [:]
    }
}
runtime.registerSettleAndPerson()
runtime.registerRuntimeInputs(pointerSink: Gint17Sink(), pointerFocus: gint18Compound == nil ? nil : gint18Focus, keyboard: keys)
runtime.register(method: "fixtureStats") { _, _ in ["posts": posts, "releases": releases, "beliefEvents": gint18Beliefs] }
runtime.serve()
