import Foundation
import ApplicationServices

// Glide's installed preview includes input. Parent registration still checks
// this helper's source build before handing input to the runtime.
let driverInputGateEnabled = true

// Primitive lanes also use local diagnostic codes. Adapt them to the shared
// wire contract rather than turning an ordinary refusal into DRIVER_PROTOCOL.
private func driverInputFault(_ json: DriverObject, origin: DriverFault? = nil) -> DriverFault {
    let wrapped = json["code"] as? String ?? "ACTION_UNSUPPORTED"
    // After a pointer attempt, preserve the original focus refusal while
    // keeping the pointer's delivery and release evidence.
    let focusOrigin = wrapped == "POINTER_DISPATCH_FAILED" && origin?.code == "KEY_FOCUS_UNAVAILABLE" ? origin : nil
    let original = focusOrigin?.code ?? wrapped
    let aliases = ["CAPTURE_GEOMETRY_REQUIRED": "CAPTURE_GEOMETRY_CHANGED", "CAPTURE_SCALE_MISMATCH": "CAPTURE_SCALE_INVALID",
        "ELEMENT_UNAVAILABLE": "STALE_ELEMENT", "POINT_OUTSIDE_WINDOW": "INVALID_PARAMS", "POINT_OUTSIDE_WEB_AREA": "INVALID_PARAMS",
        "TARGET_NOT_VISIBLE": "ACTION_UNSUPPORTED",
        "POINTER_DISPATCH_FAILED": "ACTION_UNCONFIRMED", "MODIFIER_BINDING_CHANGED": "IDENTITY_CHANGED"]
    let code = driverErrorCodes[original] != nil ? original : aliases[original] ?? "ACTION_UNSUPPORTED"
    var fault = DriverFault(code, focusOrigin?.message ?? json["message"] as? String, unhealthy: focusOrigin?.unhealthy == true || json["unhealthy"] as? Bool == true, site: .inputRegistrarFault)
    fault.disposition = json.filter { !["code", "message", "unhealthy"].contains($0.key) }
    if original != code { fault.disposition["reason"] = original }
    if original == "MODIFIER_BINDING_CHANGED" {
        var mapped = DriverFault(code, "IDENTITY_CHANGED step=modifier-binding", unhealthy: fault.unhealthy, site: .inputRegistrarModifierBinding)
        mapped.disposition = fault.disposition; fault = mapped
    }
    if let step = origin?.disposition["step"], code == "KEY_FOCUS_UNAVAILABLE" { fault.disposition["step"] = step }
    fault.inheritRefusal(from: origin)
    return fault
}

extension DriverCore {
    func keyboardIntervalGuards(_ request: DriverRequest) throws -> (check: () throws -> Void, identity: () throws -> Void) {
        let bound = try boundWindow(request.params, request: request)
        // Install the request's watch and retry path before the first post.
        // Repeated checks of an established watch belong to the gate.
        if !request.personInputChecked {
            try checkPersonBeforeInput(request, window: { bound.window }, checkedBound: bound)
        }
        // Letting go of a held modifier needs no window.
        let state = ((request.params["args"] as? [Any])?.first as? DriverObject)?["state"] as? String
        if request.operation != "modifiers" || state != "up" { try aimInput(bound, request: request) }
        let cheap = {
                    try request.check()
                    try self.session.checkBeforeDesktop(allowLocked: request.allowLocked)
                    try request.resumePersonInput()
                }
        return (check: cheap, identity: { try self.checkActionProcess(bound, request: request) })
    }
}

extension DriverCore {
    // A renamed row sorts away, and the next one slides under the last click. Two clicks there within the double-click time are
    // a double click to Finder, and it opened a folder (2026-12-25). Only rows wait: a stepper or "next" stays as fast as it is.
    func waitOutDoubleClick(_ request: DriverRequest) throws {
        guard let last = lastClick, last.window == request.params["windowId"] as? String, let map = maps[last.window],
              let args = request.params["args"] as? [Any], args.count == 1 else { return }
        let left = last.at + max(0.6, NSEvent.doubleClickInterval) - ProcessInfo.processInfo.systemUptime
        guard left > 0, let target = try? map.retainedElement(args[0]), let frame = try? target.node.frame(request), abs(frame.midX - last.point.x) < 5, abs(frame.midY - last.point.y) < 5 else { return }
        var entry: DriverElement? = target
        for _ in 0..<4 {
            if entry?.role == "AXRow" { return try request.pause(left) }
            entry = entry?.parent.flatMap { node in map.elements.values.first { $0.node.same(node) } }
        }
    }
}

extension DriverRuntime {
    // Defaults use native sinks and DriverPerson. Offline harnesses may replace
    // sinks; screenshot geometry still comes from this registrar's capture bank.
    func registerRuntimeInputs(pointerSink: DriverPointerSink? = nil,
                               pointerFocus: DriverFocusBelief? = nil,
                               geometry: ((DriverRequest) -> DriverPointerGeometry?)? = nil,
                               keyboard: DriverKeyboard? = nil, semantic: DriverSemantic? = nil,
                               captureBackend: DriverCaptureBackend? = nil,
                               coordinateHitTest: ((CGPoint) throws -> DriverNode?)? = nil) {
        register(method: "inputGateState") { request, _ in
            try request.keys([])
            return ["enabled": driverInputGateEnabled]
        }
        registerLocalTools(readOnly: !driverInputGateEnabled)
        guard driverInputGateEnabled else { return }
        // Retain geometry only after the capture service encodes a window result.
        // A failed capture cannot replace the last returned screenshot's scale.
        var captures: [Int: DriverObject] = [:]
        func imageBytes(_ result: DriverObject) -> Int {
            let image = result["screenshot"] as? DriverObject
            return (image?["data"] as? String)?.utf8.count ?? 0
        }
        let capture = DriverCaptureService(backend: captureBackend ?? DriverWindowCaptureBackend())
        for method in ["getScreenshot", "getAXStateAndScreenshot"] {
            register(method: method) { request, core in
                guard core.inventory.fixture == nil || captureBackend != nil else { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .inputRegistrarScreenRecordingRequired) }
                do {
                    guard let id = request.params["windowId"] as? String else { throw DriverFault("INVALID_PARAMS", site: .inputRegistrarInvalidParams) }
                    let previousMap = core.maps[id]
                    // A frame has its own coordinates. It never replaces the numbered read.
                    defer { if method == "getScreenshot" { core.maps[id] = previousMap } }
                    try request.keys(["windowId", "processStart"], optional: method == "getScreenshot"
                        ? ["format", "scale", "args"] : ["depth", "budgetMs", "format", "scale", "args", "menuRequests"])
                    let treeParams = request.params.filter { ["windowId", "processStart", "depth", "budgetMs", "allowLocked", "menuRequests", "args"].contains($0.key) }
                    let captureParams = request.params.filter { ["windowId", "processStart", "format", "scale", "allowLocked"].contains($0.key) }
                    let clean = DriverRequest(copying: request, method: "getScreenshot", params: captureParams)
                    let image = try capture.read(request: clean, combined: false,
                        bind: { try core.boundWindow(request.params, request: request).window }, tree: { [:] })
                    let read = DriverRequest(copying: request, method: "getAXState", params: treeParams)
                    var result: DriverObject
                    let map: DriverReadMap
                    let readID: Int
                    if method == "getScreenshot", !request.sites, treeParams["args"] == nil || self.checkCaptureLease != nil {
                        // Keep lease, focus and secure-field facts current without enumerating descendants.
                        try self.checkCaptureLease?(read, core)
                        try core.session.checkBeforeDesktop(allowLocked: request.allowLocked)
                        let bound = try core.boundWindow(treeParams, request: read)
                        var window = try core.windowVisibility(bound.window, root: bound.root, request: read, known: bound.window)
                        let title = try bound.root.attributes([kAXTitleAttribute], request: read)
                        window["title"] = driverClean(title[kAXTitleAttribute] ?? window["title"])
                        let start = window["processStart"] as! String
                        core.nextRead += 1
                        var frame = DriverReadMap(id: core.nextRead, processStart: start, root: bound.root, elements: [:])
                        frame.inputLineage = DriverGateReadLineage(helper: core.inputReadIncarnation, previous: previousMap?.inputLineage,
                            read: frame.id, sameRoot: previousMap?.processStart == start && previousMap?.root.same(bound.root) == true)
                        map = frame
                        readID = frame.id
                        result = ["window": window]
                    } else {
                        // Site limits need fresh page and frame addresses. Combined reads need numbered rows.
                        result = try self.methods.contains("getAXState") ? self.handle(read, announceNewWindows: false)
                            : core.readTree(treeParams, request: request)
                        guard let number = driverInteger(result["readId"]), let current = core.maps[id] else {
                            throw DriverFault("STALE_READ", site: .inputRegistrarStaleRead2)
                        }
                        map = current
                        readID = number
                    }
                    for key in ["capture", "geometry", "screenshot"] { result[key] = image[key] }
                    result["coordinateReadId"] = readID
                    core.coordinateMaps[readID] = map
                    result["coordinateLineage"] = map.inputLineage?.token
                    captures[readID] = result
                    var retainedBytes = captures.values.reduce(0) { $0 + imageBytes($1) }
                    while captures.count > 16 || retainedBytes > 64 * 1024 * 1024 {
                        guard let oldest = captures.keys.min() else { break }
                        if let removed = captures.removeValue(forKey: oldest) { retainedBytes -= imageBytes(removed) }
                        core.coordinateMaps.removeValue(forKey: oldest)
                    }
                    if method == "getScreenshot" {
                        for key in ["text", "readId", "inputLineage", "truncated", "document"] { result.removeValue(forKey: key) }
                    }
                    return result
                } catch {
                    if method != "getScreenshot", let id = request.params["windowId"] as? String { core.maps.removeValue(forKey: id) }
                    throw error
                }
            }
        }
        let guardInput: DriverKeyboard.Guard = { request, core in
            try request.check()
            if !request.personInputChecked { try core.checkPersonBeforeInput(request) }
            let bound = try core.boundWindow(request.params, request: request)
            try core.checkActionProcess(bound, request: request)
        }
        let keys = keyboard ?? DriverKeyboard(intervalGuards: { request, core in
            try core.keyboardIntervalGuards(request)
        }, beforeInput: guardInput)
        keys.register(in: self, fault: { driverInputFault($0.json, origin: $0.refusalOrigin) })
        // CB1's semantic adapter has no clipboard capability. This registrar
        // still refuses paste below until its direct text routes are qualified.
        let semantics = semantic ?? DriverSemantic(beforeInput: guardInput, menuFocus: pointerFocus)
        register(method: "recoverMenuBelief") { request, core in
            try semantics.recoverMenuBelief(request, core: core)
        }
        for method in DriverSemantic.methods {
            registerAction(method: method) { request, core in
                guard method != "paste" else { throw DriverFault("ACTION_UNSUPPORTED", site: .inputRegistrarActionUnsupported) }
                try guardInput(request, core)
                guard core.inventory.fixture == nil || semantic != nil else { throw DriverFault("ACTION_UNSUPPORTED", site: .inputRegistrarActionUnsupported2) }
                return try keys.registeredSemantic(request, core: core, semantic: semantics)
            }
        }
        for method in DriverPointer.methods {
            registerAction(method: method) { incoming, core in
                if method == "click" { try core.waitOutDoubleClick(incoming) }
                let witnessStarted = pointerFocus?.providers.now() ?? ProcessInfo.processInfo.systemUptime
                let previousTiming = Thread.current.threadDictionary[DriverGuardPhases.key]
                let witnessTiming = ["click", "doubleClick", "rightClick"].contains(method) ? DriverGuardPhases() : nil
                if let timing = witnessTiming {
                    timing.isClickWitness = true
                    if let now = pointerFocus?.providers.now { timing.now = now }
                    Thread.current.threadDictionary[DriverGuardPhases.key] = timing
                }
                defer { if witnessTiming != nil { Thread.current.threadDictionary[DriverGuardPhases.key] = previousTiming } }
                do {
                    if incoming.params["selectOption"] != nil { return try keys.closedSelect(incoming, core: core, fault: driverInputFault) }
                    try guardInput(incoming, core)
                    guard core.inventory.fixture == nil || pointerSink != nil else { throw DriverFault("ACTION_UNSUPPORTED", site: .inputRegistrarActionUnsupported3) }
                    let isCheckout = incoming.params["checkoutURL"] != nil
                    let settingsRoute = isCheckout ? nil : try semantics.settingsSelectionRoute(incoming)
                    if settingsRoute == 1 {
                        do { return try semantics.writeSettingsSelection(incoming, core: core) }
                        catch let pause as DriverPersonPause { throw pause }
                        catch { throw semantics.disposition(error, request: incoming) }
                    }
                    var unbound: DriverObject?
                    if incoming.params["bound"] != nil {
                        var params = incoming.params; params.removeValue(forKey: "bound"); unbound = params
                    }
                    let request = unbound.map { DriverRequest(copying: incoming, method: incoming.operation, params: $0) } ?? incoming
                    if !isCheckout {
                        if let menu = try semantics.tryMenuPress(request, core: core) { return menu }
                        let across = (request.params["windowId"] as? String).flatMap {
                            driverBoolean(core.maps[$0]?.actionWindow?.window["onScreen"])
                        } == false
                        do {
                            if let press = try semantics.trySiblingPress(request, core: core, across: across, hitTest: coordinateHitTest) { return press }
                        } catch var fault as DriverFault where fault.axError == AXError.cannotComplete.rawValue &&
                            DriverSite(rawValue: fault.diagnosticSite) == .gateAXUnconfirmed {
                            if let id = request.params["windowId"] as? String,
                               let pid = driverInteger(core.maps[id]?.actionWindow?.window["pid"]),
                               let front = request.gatePersonHistory?.first.frontmostPID, pid != front,
                               core.dialogWatches[pid]?.kinds.isEmpty != false {
                                fault.disposition["step"] = "background-press"
                            }
                            throw fault
                        }
                        // No pointer, focus belief or reveal fallback on an inactive desktop.
                        if across { throw core.desktopRefusal() }
                        if let popup = try semantics.trySafariPopupPress(request, core: core) { return popup }
                    }
                    let comboChoice = !isCheckout && settingsRoute == nil ? try semantics.prepareComboChoice(request, core: core) : nil
                    func postRequest(_ request: DriverRequest, revealedTarget: DriverNode? = nil,
                                     commandClick: Bool = false) throws -> DriverObject {
                        let pointerPreflight = {
                            // Pointer input never refuses on secure input (strip2 F1).
                            try core.session.checkBeforeDesktop(allowLocked: request.allowLocked)
                            if let focus = pointerFocus { try focus.preflight(check: { try request.check() }) }
                            else if core.inventory.fixture == nil {
                                var scrollProviders = DriverFocusProviders.system
                                scrollProviders.targetPersonWatch = false
                                try DriverFocusBelief(providers: scrollProviders).preflight(check: { try request.check() })
                            }
                        }
                        var trustedGeometry: DriverPointerGeometry?
                        let saved: DriverObject?
                        if ["click", "doubleClick", "rightClick"].contains(method) || request.params["coordinateReadId"] != nil {
                            saved = driverInteger(request.params["coordinateReadId"]).flatMap { captures[$0] }
                        } else {
                            saved = captures.keys.sorted().reversed().compactMap { captures[$0] }.first {
                                ($0["window"] as? DriverObject)?["windowId"] as? String == request.params["windowId"] as? String
                            }
                        }
                        if let saved = saved, let window = saved["window"] as? DriverObject,
                           window["windowId"] as? String == request.params["windowId"] as? String,
                           window["processStart"] as? String == request.params["processStart"] as? String,
                           let fields = saved["geometry"] as? DriverObject, (try? DriverCaptureTarget(window)) != nil,
                           let frame = driverRect(fields["windowBounds"]),
                           let width = DriverPointer.number(fields["pixelWidth"]), let height = DriverPointer.number(fields["pixelHeight"]) {
                            trustedGeometry = DriverPointerGeometry(bounds: frame, pixelWidth: width, pixelHeight: height)
                        }
                        // An explicit harness provider can override the capture
                        // bank. Production always uses its retained image geometry.
                        if let geometry = geometry { trustedGeometry = geometry(request) }
                        let context = try DriverPointer.context(request: request, core: core, geometry: trustedGeometry,
                            checkPerson: {
                                try guardInput(request, core)
                                if commandClick { try request.waitForPersonModifiers { core.person.heldModifiers() } }
                                if method == "scroll" { try pointerPreflight() }
                            }, pointerPreflight: pointerPreflight, hitTest: coordinateHitTest,
                            revealedTarget: revealedTarget, setScrollBar: { node, value, request in
                                // ggconvB M3 (D83): the gate runs the base ticket predicate
                                // (legacy.validate) without marking the ticket posted.
                                _ = try DriverGate.post(.ax(node, .setScrollBar(value)), try request.requireGateTicket())
                            })
                        var pointer = context
                        pointer.commandClick = commandClick
                        return try self.postPointer(method: method, args: request.params["args"] as! [Any],
                            context: pointer, sink: pointerSink ?? DriverPointerNativeSink(),
                            focus: pointerFocus, request: request, core: core, knownBound: nil,
                            witnessStarted: witnessStarted, witnessTiming: witnessTiming)
                    }
                    if settingsRoute == 2 {
                        do {
                            return try semantics.measureSettingsSelection(request, core: core, route: 2) { row, _, _ in
                                var params = request.params
                                params["args"] = [row.number]
                                let plain = DriverRequest(copying: request, method: "click", params: params)
                                return try postRequest(plain, commandClick: true)
                            }
                        } catch let pause as DriverPersonPause { throw pause }
                          catch let fault as DriverPointerFault { throw fault }
                          catch { throw semantics.disposition(error, request: request) }
                    }
                    func finishComboChoice(_ result: DriverObject) throws -> DriverObject {
                        try comboChoice?(result) ?? result
                    }
                    do { return try finishComboChoice(postRequest(request)) }
                    catch let outside as DriverPointerFault where ["POINT_OUTSIDE_WINDOW", "POINT_OUTSIDE_WEB_AREA"].contains(outside.code) && !request.inputAdmitted && !isCheckout {
                        do {
                            guard let revealed = try semantics.revealWebControl(request, core: core) else { throw outside }
                            var result = try semantics.trySafariPopupPress(revealed.request, core: core)
                                ?? revealed.press()
                                ?? postRequest(revealed.request, revealedTarget: revealed.target.node)
                            result["webControlScrolled"] = true
                            result["settleReadId"] = revealed.request.params["readId"]
                            return try finishComboChoice(result)
                        } catch let failure as DriverPointerFault where request.inputAdmitted {
                            var fault = driverInputFault(failure.json, origin: failure.refusalOrigin)
                            // The reveal itself can change the page, even if no click reached it.
                            fault.disposition["delivery"] = "unknown"; fault.disposition["retry"] = "read-first"
                            throw fault
                        } catch var fault as DriverFault where request.inputAdmitted && fault.disposition["delivery"] as? String == "not-sent" {
                            // The belief interval reports pointer delivery. A
                            // refusal there cannot undo the earlier scroll.
                            fault.disposition["delivery"] = "unknown"; fault.disposition["retry"] = "read-first"
                            throw fault
                        }
                    }
                } catch let failure as DriverPointerFault {
                    throw driverInputFault(failure.json, origin: failure.refusalOrigin)
                }
            }
        }
    }
    private func postPointer(method: String, args: [Any], context: DriverPointerContext,
                             sink: DriverPointerSink, focus injected: DriverFocusBelief?,
                             request: DriverRequest, core: DriverCore, knownBound: DriverBoundWindow?,
                             witnessStarted: Double, witnessTiming: DriverGuardPhases?) throws -> DriverObject {
        var clickPhases = [Int: Double]()
        func measure<T>(_ phase: Int, _ body: () throws -> T) rethrows -> T {
            let began = ProcessInfo.processInfo.systemUptime
            defer { clickPhases[phase, default: 0] += (ProcessInfo.processInfo.systemUptime - began) * 1000 }
            return try body()
        }
        defer {
            if method == "click" {
                for (phase, elapsed) in clickPhases.sorted(by: { $0.key < $1.key }) {
                    driverInputDiagnostic(["event": "browser-click-send", "version": 1, "call": request.id,
                        "phase": phase, "elapsedMs": elapsed])
                }
            }
        }
        func postPlan(_ context: DriverPointerContext) throws -> DriverObject {
            let isClick = ["click", "doubleClick", "rightClick"].contains(method)
            return try measure(5) { try DriverPointer.run(method: method, args: args, context: context,
                                                        sink: sink, checkAfterLastPost: !isClick, beforePost: context.checkBeforePost) }
        }
        // The first click or drag into a window behind another only brings it forward. A scroll reaches it as it is.
        if method != "scroll" {
            try core.aimInput(knownBound ?? core.boundWindow(request.params, request: request), request: request)
        }
        // A drag needs the interval as much as a click: an inactive Safari drops the press and every move after it
        // (0 of 6 drags arrived without it, 6 of 6 with it, 2026-12-25). A scroll arrives without it.
        guard ["click", "doubleClick", "rightClick", "drag"].contains(method),
              core.inventory.fixture == nil || injected != nil else { return try postPlan(context) }
        var providers = DriverFocusProviders.system
        providers.targetPersonWatch = false
        // Never activate another app to repair a real focus change.
        providers.restore = { _, _, _ in false }
        let focus = injected ?? DriverFocusBelief(providers: providers)
        let pid = context.window.pid
        if try measure(3, { try DriverGuardPhases.measure("identity", { try focus.providers.frontmost().pid }) }) == pid { // GAI1
            return try postPlan(context)
        }
        let bound = try measure(4) { try knownBound ?? core.boundWindow(request.params, request: request) }
        guard let start = bound.window["processStart"] as? String else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=process-start", site: .inputRegistrarIdentityChanged4)
        }
        guard driverBoolean(bound.window["fullScreen"]) == false else { return try postPlan(context) }
        // A failed witness or event preparation posts nothing, including activation.
        var activationAgeMs = -1.0, activationTiming: DriverObject?
        defer {
            if let witnessTiming = witnessTiming {
                var record = activationTiming ?? witnessTiming.clickRecord
                record["event"] = "click-phase-a"; record["version"] = 1; record["call"] = request.id
                record["oldestStartedMs"] = witnessStarted * 1000
                record["activationAgeMs"] = activationAgeMs
                record["activationAttempted"] = activationTiming == nil ? 0 : 1
                driverInputDiagnostic(record)
            }
        }
        try DriverGuardPhases.measure("securePreflight") { try focus.preflight(check: { try request.check() }) }
        context.prepareClickWitness?()
        let planStarted = ProcessInfo.processInfo.systemUptime
        let steps = try DriverGuardPhases.measure("plan") { try DriverPointer.plan(method: method, args: args, context: context) }
        clickPhases[2] = (ProcessInfo.processInfo.systemUptime - planStarted) * 1000
        context.actionPlan?(steps)
        try measure(1) { try context.checkBeforePost() }
        let prepared = try DriverGuardPhases.measure("plan") {
            try sink.prepare(steps, window: context.window, target: context.gateTarget?(steps) ?? .unbound)
        }
        let clickPlan = DriverPointerClickPlan(steps: steps, prepared: prepared,
            personEpoch: context.personEpoch(), checkPostLatch: {
                try request.check()
                try request.resumePersonInput()
            }, stopRequested: { request.stopRequested || request.inputRelease?.revoked == true })
        try request.launchAdmission?()
        var pointerDelivery = "not-sent"
        var beliefRecorded = false
        func recovery(_ state: String) {
            if state == "begin" { beliefRecorded = true }
            guard beliefRecorded else { return }
            driverBeliefRecovery(state, pid: Int(pid), start: start, windowID: bound.window["windowId"] as! String,
                                 ownedActivationRequired: focus.providers.gated)
        }
        let launchAdmission = request.launchAdmission
        let personUnitCheck = request.personUnitCheck, personUnitRetry = request.personUnitRetry
        let cheapCheck = {
            try request.resumePersonInput()
            try request.check()
            _ = try DriverGuardPhases.measure("session") { try core.session.checkBeforeDesktop(allowLocked: request.allowLocked) }

            try core.checkActionProcess(bound, request: request)
        }
        request.personUnitCheck = cheapCheck
        request.launchAdmission = { try core.inventory.checkKeyboardLaunchPost(request) }
        defer {
            request.launchAdmission = launchAdmission
            request.personUnitCheck = personUnitCheck; request.personUnitRetry = personUnitRetry
        }
        do {
            let result = try measure(6) {
                try focus.run(pid: pid, background: false, // GAI1 click interval
                    restoreFocus: false,
                    check: cheapCheck, identity: {},
                    cheapCheck: cheapCheck, witnessStarted: witnessStarted, clickWitnessTiming: witnessTiming,
                    witnessAge: { activationAgeMs = $0.isFinite && $0 >= 0 ? $0 * 1000 : -1 },
                    cleanupIdentity: { try core.inventory.checkProcess(pid, start: start) },
                    launchCheck: { try request.launchAdmission?() }, remaining: { request.remaining },
                    intervalLimit: 1.8, clickInterval: true, cleanupAfterInterval: true,
                    inputRelease: request.inputRelease, stopRequested: { request.stopRequested },
                    pointerFailureSite: { ($0 as? DriverPointerFault)?.refusalOrigin?.diagnosticSite },
                    willActivate: { recovery("begin") },
                    intervalState: {
                        request.focusBeliefActive = $0
                        if $0 { activationTiming = witnessTiming?.clickRecord }
                    },
                    // Astra r1 #7: the gate ticket is minted at admission, before the
                    // belief activation, so a missing binding refuses with nothing sent.
                    admit: { try request.admitInput(); _ = try request.requireGateTicket() },
                    gateTicket: { try request.requireGateTicket() }) { guardInput, _ in
                        // Pointer.perform unwinds a held button before belief clears.
                        do {
                            let posted = try measure(5) { try DriverPointer.run(method: method, args: args, context: context,
                                sink: sink, checkAfterLastPost: false, clickPlan: clickPlan, beforePost: guardInput) }
                            pointerDelivery = posted["delivery"] as? String ?? "unknown"
                            // Preserve evidence of a completed pair before the final interval check.
                            try guardInput()
                            return posted
                        } catch {
                            if let pointer = error as? DriverPointerFault { pointerDelivery = pointer.delivery }
                            if let pause = error as? DriverPersonPause { pointerDelivery = pause.disposition["delivery"] as? String ?? "unknown" }
                            throw error
                        }
                    }
            }
            recovery("cleared")
            return result
        } catch let failure as DriverFocusFault {
            if failure.beliefCleared || failure.activationCancelled { recovery("cleared") }
            let pause = failure.cause as? DriverPersonPause
            let cause: DriverFault
            if let pointer = failure.cause as? DriverPointerFault { cause = driverInputFault(pointer.json, origin: pointer.refusalOrigin) }
            else { cause = failure.cause as? DriverFault ?? DriverFault("ACTION_UNCONFIRMED", site: .inputRegistrarActionUnconfirmed) }
            if pause != nil || cause.code == "PERSON_TOOK_OVER" || driverBoolean(cause.disposition["personTookOver"]) == true,
               let id = bound.window["windowId"] as? String {
                core.maps.removeValue(forKey: id)
                core.coordinateMaps = core.coordinateMaps.filter { !$0.value.root.same(bound.root) }
            }
            if let pause = pause, !failure.unhealthy, !failure.focusChanged { throw pause }
            var fault = DriverFault(cause.code, cause.message,
                unhealthy: cause.unhealthy || failure.unhealthy || failure.frontmostChangedAway, site: .inputRegistrarFault2)
            fault.disposition = cause.disposition
            fault.inheritRefusal(from: cause)
            fault.disposition["focusChanged"] = failure.focusChanged
            fault.disposition["focusRestored"] = failure.focusRestored
            // Cause health can retire a helper after a clean body timeout.
            // Authenticate a turn stop only for cleanup or a real app switch.
            if !cause.unhealthy || failure.cleanupFailed || failure.frontmostChangedAway ||
                cause.disposition["buttonCleanup"] as? String == "unconfirmed" {
                fault.disposition["fakeActiveMs"] = failure.fakeActiveMs
            }
            if fault.disposition["delivery"] == nil {
                fault.disposition["delivery"] = pointerDelivery; fault.disposition["retry"] = pointerDelivery == "not-sent" ? "safe" : "read-first"
            }
            throw fault
        }
    }
}
