import Foundation
import ApplicationServices

// One dispatcher owns strict text delivery. It has no board, snapshot, restore
// timer or recovery callback. Adapters supply explicit data only. Qualification
// belongs to the integrator, never to model arguments or AX settable alone.
enum DriverStrictTextPath: String {
    case selectedText = "ax-selected-text"
    case unicode = "unicode-pid"
}
struct DriverStrictText {
    static let refusal = "No qualified direct text operation supports this request. Nothing was sent. Read again and use typeText or setValue where the app supports it."
    static let controlRefusal = "Line breaks and tabs require a qualified selected-text insertion path. Unicode key events could submit a form or move focus. Nothing was sent."
    static func hasTextControls(_ text: String) -> Bool {
        text.unicodeScalars.contains { [9, 10, 13, 0x85, 0x2028, 0x2029].contains($0.value) }
    }
    static func unsupported(_ reason: String = refusal, controls: Bool = false) -> DriverFault {
        var fault = DriverFault("ACTION_UNSUPPORTED", reason, site: .strictTextActionUnsupported)
        fault.disposition = ["delivery": "not-sent", "retry": "safe", "clipboard": "untouched", "textInput": controls ? "unsupported-controls" : "unsupported"]
        return fault
    }
    // validate -> resolve -> admit -> send once -> observe. There is no retry
    // edge, including after a lost acknowledgment or a failed observation.
    static func dispatch(_ request: DriverRequest, text: String, format: String,
                         resolve: () throws -> DriverStrictTextPath,
                         admit: (DriverStrictTextPath) throws -> Void,
                         send: (DriverStrictTextPath) throws -> Void,
                         observe: (DriverStrictTextPath) throws -> DriverObject) throws -> DriverObject {
        guard text.utf8.prefix(1_048_577).count <= 1_048_576 else { throw DriverFault("INVALID_PARAMS", site: .strictTextInvalidParams) }
        guard format == "text", !text.isEmpty,
              !text.unicodeScalars.contains(where: { $0.value < 32 && ![9, 10, 13, 0x85, 0x2028, 0x2029].contains($0.value) || $0.value == 127 }) else { throw unsupported() }
        try request.check()
        let path = try resolve()
        guard path != .unicode || !hasTextControls(text) else { throw unsupported(controlRefusal, controls: true) }
        try request.check()
        try admit(path)
        try request.check()
        try request.admitInput()
        do {
            try send(path)
            var result = try observe(path)
            result["clipboard"] = "untouched"
            result["textPath"] = path.rawValue
            result["semantics"] = "replace-selection-plain-text"
            return result
        } catch {
            // Once the adapter has been invoked, even a not-sent error is not
            // sufficient proof to replay a possibly partial Unicode sequence.
            if let pause = error as? DriverPersonPause { throw pause }
            var fault = error as? DriverFault ?? DriverFault("ACTION_UNCONFIRMED", site: .strictTextActionUnconfirmed)
            fault.disposition["delivery"] = "unknown"; fault.disposition["retry"] = "read-first"
            fault.disposition.removeValue(forKey: "textInput")
            if fault.code == "PERSON_TOOK_OVER" && fault.disposition["personTookOver"] == nil { fault.disposition["personTookOver"] = true }
            fault.disposition["clipboard"] = "untouched"
            throw fault
        }
    }
    // Unicode payloads are explicit strings, chunked on scalar boundaries. No
    // menu command, focus activation, engine request or clipboard staging occurs.
    // Delivery remains unverified until the target's bounded AX observation.
    typealias UnicodePost = (Int32) throws -> Void
    typealias UnicodePrepare = ([String]) throws -> [UnicodePost]
    static func postUnicode(_ request: DriverRequest, pid: Int32, text: String,
                            prepare: UnicodePrepare? = nil, checkpoint: () throws -> Void) throws {
        guard !hasTextControls(text) else { throw unsupported(controlRefusal, controls: true) }
        guard pid > 0, text.utf16.count <= 16_384 else { throw unsupported() }
        var chunks = [String]()
        for character in text {
            let next = String(character)
            guard next.utf16.count <= 32 else { throw unsupported() }
            chunks.append(next)
        }
        guard let prepare = prepare else { return try gateUnicode(request, pid: pid, chunks: chunks, checkpoint: checkpoint) }
        let posts = try prepare(chunks)
        guard posts.count == chunks.count else { throw DriverFault("ACTION_UNCONFIRMED", site: .strictTextActionUnconfirmed2) }
        for (index, pair) in posts.enumerated() {
            try checkpoint(); try request.check()
            try request.beginPersonUnit()
            do {
                if let registry = request.inputRelease {
                    try registry.runLegacyDispatch("strict-text", release: nil) { try pair(pid) }
                } else { try pair(pid) }
                request.deliveredCharacter(chunks[index]); request.inputRelease?.endUnit()
            }
            catch { request.inputRelease?.endUnit(); throw error }
        }
    }
    // D62 batch A (ggconvA), K4's production pairs. Each down is DriverGate.post(.text(chunk)) after the registry post,
    // outside its mutex, with the receiver's exact value and selection this chunk must land on (Source.strict). The up
    // is that Hold's unhold, which carries no text. The route's checkpoints stay before the down and between the edges
    // (D83), and a failed second checkpoint still lets go of the down.
    static func gateUnicode(_ request: DriverRequest, pid: Int32, chunks: [String],
                                    checkpoint: () throws -> Void) throws {
        guard chunks.allSatisfy({ !$0.isEmpty && $0.utf16.count <= 32 && !hasTextControls($0) }) else { throw unsupported() }
        guard let core = request.gateRuntime?.core, let windowID = request.params["windowId"] as? String,
              let root = core.maps[windowID]?.root.ax else { throw DriverInputTicket.missing("strict-text-receiver") }
        // The gate reserves every chunk's event pair before the first post (Astra r1 #3, r2 #2).
        try DriverKeyboardGateEdge.reserve(chunks.map { DriverKeyboardEvent(type: "keyDown", keyCode: 0, flags: 0, unicode: $0) }, for: request)
        var expected = try DriverKeyboard.sampleTextSnapshot(pid, windowID, min(0.1, request.remaining), true,
                                                            root: root, access: core.keyboardAncestorAccess)
        for chunk in chunks {
            try checkpoint(); try request.check()
            try request.beginPersonUnit()
            do {
                try request.personWatch?.admitPIDRoute()
                let ticket = try request.requireGateTicket()
                if let registry = request.inputRelease { try registry.runLegacyDispatch("strict-text", release: nil) {} }
                // One stroke per chunk, shared by its down and both release paths (ggate2 seam).
                let stroke = DriverGateKeyboardStroke(DriverKeyboardEvent(type: "keyDown", keyCode: 0, flags: 0, unicode: chunk))
                _ = try DriverGate.post(.text(UnicodeChunk(text: chunk, receiver: .responder(expected.element, root: root),
                                                           source: .strict(expected))), ticket, stroke: stroke)
                do { try request.personWatch?.admitPIDRoute() }
                catch { try DriverGate.unhold(stroke); throw error }
                try DriverGate.unhold(stroke)
                guard let next = expected.inserting(chunk) else { throw DriverFault("ACTION_UNCONFIRMED", site: .strictTextProgressUnconfirmed) }
                expected = DriverTextSnapshot(element: expected.element, window: expected.window, value: next.0, selection: next.1)
                request.deliveredCharacter(chunk); request.inputRelease?.endUnit()
            }
            catch { request.inputRelease?.endUnit(); throw error }
        }
    }
}
