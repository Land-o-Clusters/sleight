import AppKit
import ApplicationServices

// Standalone read-only entry point. The benchmark supplies the PID of its
// profile-proved browser. No driver runtime or input ticket is installed.
enum OpenMenuLookupProbe {
    static func request(_ operation: String, chord: String) throws -> DriverRequest {
        let nonce = UUID().uuidString
        var params: DriverObject = ["args": [chord]]
        if chord == "super+l" { params["openLocation"] = UUID().uuidString }
        return try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
            "method": operation, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 1000],
            nonce: nonce, previous: 0)
    }

    static func run(pid: Int32, bundle: String, checkPlacement: Bool) -> [DriverObject] {
        let chords = checkPlacement ? ["super+l"] : ["super+l", "super+a"]
        let app = DriverNode(AXUIElementCreateApplication(pid))
        let core = DriverCore(fixture: [:])
        return chords.map { chord in
            let began = ProcessInfo.processInfo.systemUptime
            var reason: String?
            var phase = "menu-bar"
            var lookupMs: Double?
            var gateMs: Double?
            func row(_ completed: Bool, _ fallback: String) -> DriverObject {
                var result: DriverObject = ["chord": chord, "completed": completed, "phase": phase, "reason": reason ?? fallback,
                 "ms": (ProcessInfo.processInfo.systemUptime - began) * 1000]
                result["lookupMs"] = lookupMs
                result["gateMs"] = gateMs
                return result
            }
            do {
                guard AXIsProcessTrusted(), NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == bundle else {
                    return row(false, "accessOrIdentityUnproved")
                }
                if chord == "super+l", !checkPlacement {
                    phase = "fixed-command"
                    return row(DriverKeyboard.fixedBrowserCommand([chord], bundle: bundle), "fixedCommand")
                }
                let request = try Self.request("appModals", chord: chord)
                let attrs = try app.attributes([kAXMenuBarAttribute], request: request, strict: true)
                guard let raw = attrs[kAXMenuBarAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else {
                    return row(false, "menuBarUnavailable")
                }
                let bar = DriverNode(raw as! AXUIElement)
                let args = try DriverKeyboard.parse("pressKey", [chord])
                let layout = try DriverKeyboard.systemLayout()
                var location: DriverNode? = nil
                if chord == "super+l" {
                    phase = "tagged-lookup"
                    let bound = DriverBoundWindow(window: ["bundleId": bundle], root: app, menu: bar)
                    let lookupStart = ProcessInfo.processInfo.systemUptime
                    location = try core.keyboardMenuEquivalent(args, layout: layout, bound: bound, pid: pid, request: request,
                                                               onRefusal: { reason = $0 })?.item
                    lookupMs = (ProcessInfo.processInfo.systemUptime - lookupStart) * 1000
                    guard location != nil else { return row(false, "bindingNotFound") }
                }
                if checkPlacement, let location {
                    phase = "gate-placement"
                    let trial = try Self.request("appModals", chord: chord)
                    let deadline = ProcessInfo.processInfo.systemUptime + 0.1
                    let current = try app.attributes([kAXMenuBarAttribute], request: trial, strict: true, before: deadline)
                    guard let raw = current[kAXMenuBarAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID(),
                          bar.same(DriverNode(raw as! AXUIElement)) else { return row(false, "menuBarChanged") }
                    let placement = try DriverGatePlacement.read(location, root: bar, pid: pid, retained: nil,
                                                                request: trial, before: deadline)
                    return row(placement?.links.first?.role == "AXMenuItem" && placement?.isSecure == false,
                               placement == nil ? "placementUnproved" : "placementSampled")
                }
                phase = "gate-lookup"
                let gateRequest = try Self.request("appModals", chord: chord)
                let gateStart = ProcessInfo.processInfo.systemUptime
                let proved = try core.proveOpenSelectAll(args, layout: layout, bar: bar, pid: pid, request: gateRequest,
                                                        before: gateStart + 0.1, onRefusal: { reason = $0 })
                gateMs = (ProcessInfo.processInfo.systemUptime - gateStart) * 1000
                return row(proved, proved ? "matched" : "bindingUnproved")
            } catch let fault as DriverFault {
                return row(false, fault.code)
            } catch { return row(false, "lookupFailed") }
        }
    }
    // gopen5: the tagged-chord resolver the keyboard runs before any post, then the gate's per-down recheck of the
    // matched item. Read only; five samples per chord.
    static func tagged(pid: Int32, bundle: String) -> [DriverObject] {
        let chords = bundle == "com.apple.Safari" ? ["super+t", "super+l"] : ["super+t"]
        let app = DriverNode(AXUIElementCreateApplication(pid))
        let core = DriverCore(fixture: [:])
        var rows = [DriverObject]()
        for chord in chords {
            for sample in 1...5 {
                var row: DriverObject = ["chord": chord, "sample": sample]
                do {
                    guard AXIsProcessTrusted(), NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == bundle else {
                        row["reason"] = "accessOrIdentityUnproved"; rows.append(row); continue
                    }
                    let request = try Self.request("pressKey", chord: chord)
                    let attrs = try app.attributes([kAXMenuBarAttribute], request: request, strict: true)
                    guard let raw = attrs[kAXMenuBarAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else {
                        row["reason"] = "menuBarUnavailable"; rows.append(row); continue
                    }
                    let bar = DriverNode(raw as! AXUIElement)
                    let args = try DriverKeyboard.parse("pressKey", [chord])
                    let layout = try DriverKeyboard.systemLayout()
                    let bound = DriverBoundWindow(window: ["bundleId": bundle], root: app, menu: bar)
                    let lookupStart = ProcessInfo.processInfo.systemUptime
                    let match = try core.keyboardOpenCommandMatch(args, layout: layout, bound: bound, pid: pid, request: request)
                    row["lookupMs"] = (ProcessInfo.processInfo.systemUptime - lookupStart) * 1000
                    guard let match else { row["reason"] = "noBinding"; rows.append(row); continue }
                    row["menu"] = match.title ?? ""
                    let gateRequest = try Self.request("pressKey", chord: chord)
                    let gateStart = ProcessInfo.processInfo.systemUptime, deadline = gateStart + 0.1
                    let current = try app.attributes([kAXMenuBarAttribute], request: gateRequest, strict: true, before: deadline)
                    guard let live = current[kAXMenuBarAttribute], CFGetTypeID(live as CFTypeRef) == AXUIElementGetTypeID(),
                          bar.same(DriverNode(live as! AXUIElement)),
                          try core.keyboardOpenCommandMatch(args, layout: layout, bound: bound, pid: pid, request: gateRequest,
                                                            before: deadline)?.item.same(match.item) == true else {
                        row["reason"] = "gateWalkChanged"; rows.append(row); continue
                    }
                    row["gateMs"] = (ProcessInfo.processInfo.systemUptime - gateStart) * 1000
                    row["reason"] = "matched"
                } catch let fault as DriverFault {
                    row["reason"] = fault.code
                } catch { row["reason"] = "lookupFailed" }
                rows.append(row)
            }
        }
        return rows
    }
}

let openMenuArguments = Array(CommandLine.arguments.dropFirst())
guard (openMenuArguments.count == 2 || openMenuArguments.count == 3 && ["placement", "tagged"].contains(openMenuArguments[2])),
      let openMenuPID = Int32(openMenuArguments[0]), openMenuPID > 1,
      ["org.mozilla.firefox", "com.apple.Safari"].contains(openMenuArguments[1]) else { _exit(64) }
let openMenuRows = openMenuArguments.count == 3 && openMenuArguments[2] == "tagged" ?
    OpenMenuLookupProbe.tagged(pid: openMenuPID, bundle: openMenuArguments[1]) :
    OpenMenuLookupProbe.run(pid: openMenuPID, bundle: openMenuArguments[1], checkPlacement: openMenuArguments.count == 3)
guard var openMenuBytes = try? JSONSerialization.data(withJSONObject: openMenuRows) else { _exit(70) }
openMenuBytes.append(10)
FileHandle.standardOutput.write(openMenuBytes)
