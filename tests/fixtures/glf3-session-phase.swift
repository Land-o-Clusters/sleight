// GLF3: the session is sampled once per read part; the lock state that
// notifications update is still checked before every AX call. Fake session
// providers and lock events only.
var glf3Dictionary: [String: Any]? = ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false]
var glf3DictionaryCalls = 0
var glf3TransientAway = false
var glf3Notify: ((Bool) -> Void)?
func glf3Session() -> DriverSession {
    glf3Dictionary = ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false]
    glf3TransientAway = false
    return DriverSession(providers: DriverSessionProviders(dictionary: {
        glf3DictionaryCalls += 1
        let value = glf3Dictionary
        // The request must retain even a one-sample session failure. A walker
        // that stops immediately still cannot publish a partial map afterward.
        if glf3TransientAway && glf3Dictionary?["kCGSSessionOnConsoleKey"] as? Bool == false {
            glf3Dictionary?["kCGSSessionOnConsoleKey"] = true
            glf3TransientAway = false
        }
        return value
    },
         acquireSleep: { 1 }, releaseSleep: { _ in 0 }),
        lockEvents: DriverLockEvents(observe: { changed in glf3Notify = changed; return { glf3Notify = nil } }))
}
func glf3AXCalls(_ request: DriverRequest) -> Int { request.axReceipt.object["axCalls"] as? Int ?? -1 }
// Runs one read as the runtime does, inside a phased desktop request. The
// hook fires on the given request.check() and may lock the session.
// Returns the ending code, AX calls at the hook and at the end, the part the
// hook fired in, and whether the read left a retained map.
func glf3PhasedRead(_ record: DriverObject, at: Int, _ hook: @escaping () -> Void) -> (String, Int, Int, String?, Bool) {
    let session = glf3Session(), core = DriverCore(fixture: record)
    let request = try! glf3Request("getAXState", glf3Binding)
    var checks = 0, atLock = -1, part: String?
    request.stopCheck = {
        checks += 1
        if checks == at { atLock = glf3AXCalls(request); part = request.axReceipt.part; hook() }
    }
    do {
        _ = try session.withPhasedDesktopRequest { check, lock in
            try request.withSessionCheck(check, lock: lock) { try core.readTree(glf3Binding, request: request) }
        }
        return ("none", atLock, glf3AXCalls(request), part, core.maps["7"] != nil)
    } catch let fault as DriverFault { return (fault.code, atLock, glf3AXCalls(request), part, core.maps["7"] != nil) }
    catch { return ("other", atLock, glf3AXCalls(request), part, core.maps["7"] != nil) }
}
func glf3Ending(_ row: (String, Int, Int, String?, Bool)) -> DriverObject {
    ["code": row.0, "axAtLock": row.1, "axAtStop": row.2, "part": row.3 ?? "none", "retained": row.4]
}

if let record = glf3Records.dropFirst().first {
    // Samples per read, against AX calls per read.
    let session = glf3Session(), core = DriverCore(fixture: record)
    let request = try! glf3Request("getAXState", glf3Binding)
    glf3DictionaryCalls = 0
    let ok = (try? session.withPhasedDesktopRequest { check, lock in
        try request.withSessionCheck(check, lock: lock) { try core.readTree(glf3Binding, request: request) }
    }) != nil
    let calls = glf3AXCalls(request)
    // Part edges plus one resample per 64 checks: well under one sample per call.
    glf3Check("session samples per read part and per 64 checks, not per AX call",
        ok && calls > 100 && glf3DictionaryCalls <= 24 + calls / 64 + 2,
        ["dictionaryCalls": glf3DictionaryCalls, "axCalls": calls])

    // A notified lock stops the very next AX call, inside a sampled part.
    let notified = glf3PhasedRead(record, at: 40) { glf3Notify?(true) }
    glf3Check("notified lock stops the next AX call", notified.0 == "SCREEN_LOCKED" && notified.1 >= 0 &&
        notified.2 == notified.1 && notified.3 == "window" && !notified.4, glf3Ending(notified))

    // A lock only the dictionary shows (no notification), and a switch away
    // from the console, end the read within 64 AX calls and keep no map.
    let silent = glf3PhasedRead(record, at: 40) { glf3Dictionary?["CGSSessionScreenIsLocked"] = true }
    glf3Check("dictionary-only lock ends the read within 64 AX calls", silent.0 == "SCREEN_LOCKED" &&
        silent.3 == "window" && silent.1 >= 0 && silent.2 - silent.1 <= 64 && !silent.4, glf3Ending(silent))
    let away = glf3PhasedRead(record, at: 40) {
        glf3Dictionary?["kCGSSessionOnConsoleKey"] = false
        glf3TransientAway = true
    }
    glf3Check("off-console session ends the read within 64 AX calls", away.0 == "DRIVER_INTERNAL" &&
        away.3 == "window" && away.1 >= 0 && away.2 - away.1 <= 64 && !away.4, glf3Ending(away))
}

// Outside a read part every check samples the session, as before.
do {
    let session = glf3Session(), request = try! glf3Request("getAXState", glf3Binding)
    glf3DictionaryCalls = 0
    try session.withPhasedDesktopRequest { check, lock in
        try request.withSessionCheck(check, lock: lock) { for _ in 0..<5 { try request.check() } }
    }
    // Three samples belong to the request bracket (admission, start and end).
    glf3Check("checks outside a part sample every call", glf3DictionaryCalls == 5 + 3, ["dictionaryCalls": glf3DictionaryCalls])
} catch { glf3Check("checks outside a part sample every call", false) }

exit(glf3Failed ? 1 : 0)
