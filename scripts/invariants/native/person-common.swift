
// GCK-F person properties P1 to P4 (GCK1-fable 3.2), appended to a candidate's helper source without
// DriverMain. The person code under test is the candidate's own DriverPersonWatch and DriverPerson. Only
// the providers are fake: a scripted world with a fake clock, held state, scope, onset counters (on
// trees that read them) and assistive state. Nothing here posts input, reads the HID state, opens a
// window or touches the audio hardware. One JSON line per row; the runner judges and prints the table.
import Foundation
import CoreGraphics

final class PersonWorld {
    var now: Double
    let target: Int, other: Int
    var keyHeld = false, buttonHeld = false
    var front: Int?, pointer: Int?
    // A stroke between two samples. A tree without onset counters sees it only as held state at the
    // next sample, the way its 10 ms held-state poll would.
    var pulseKey = false, pulseButton = false
    var counters: [UInt32: UInt64] = [:]
    var lastAt: [UInt32: Double] = [:]
    var assist: (Bool?, Bool?, Bool?) = (false, false, false)
    var sampleFails = false, invalidQuiet = false, clockBack = false, countersFail = false
    var timeline: [(Double, (PersonWorld) -> Void)] = []
    var extra: AnyObject?
    init(target: Int) {
        personClock += 100; now = personClock; self.target = target; other = target + 1; front = target; pointer = target
    }
    func advance(_ dt: Double) { now += max(0, dt); personClock = max(personClock, now); fire() }
    func fire() {
        timeline.sort { $0.0 < $1.0 }
        while let first = timeline.first, first.0 <= now + 1e-9 { timeline.removeFirst(); first.1(self) }
    }
    func at(_ offset: Double, _ change: @escaping (PersonWorld) -> Void) { timeline.append((now + offset, change)) }
    // A person's onset of one HID type: 10 key down, 1 left button down, 6 left drag, 22 scroll.
    func onset(_ type: UInt32) {
        counters[type, default: 0] += 1; lastAt[type] = now
        if type == 10 || type == 12 { pulseKey = true } else { pulseButton = true }
    }
}
var personClock = 10_000.0
var personNextPID = 40_000
func nextWorld() -> PersonWorld { personNextPID += 10; return PersonWorld(target: personNextPID) }

func personEmit(_ property: String, _ name: String, _ pass: Bool?, _ detail: String = "", block: Int? = nil) {
    var row: [String: Any] = ["gckfNative": 1, "property": property, "name": name, "pass": pass as Any? ?? NSNull(), "detail": detail]
    if let block = block { row["block"] = block }
    let data = try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
    FileHandle.standardOutput.write(data); FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}
func refuses(_ body: () throws -> Void) -> Bool { do { try body(); return false } catch { return true } }
func newWatch(_ w: PersonWorld, fresh: Bool = true) throws -> DriverPersonWatch {
    let providers = makeProviders(w)
    return DriverPersonWatch(sample: try providers.targetSample(w.target), pid: w.target, providers: providers, fresh: fresh)
}
// The fake seconds from the call until waitForQuiet let the action go, or nil when it reported the pause.
func quietAfter(_ watch: DriverPersonWatch, _ w: PersonWorld) -> Double? {
    let began = w.now
    do { _ = try watch.waitForQuiet(remaining: { 30 }, checkpoint: {}, waiting: { _ in }); return w.now - began }
    catch { return nil }
}
func tick(_ watch: DriverPersonWatch) -> String?? { do { return .some(try watch.check()) } catch { return .none } }
func window(_ w: PersonWorld) -> DriverObject { ["windowId": "7", "pid": w.target, "processStart": "fixture-start"] }

// P1: hardware input in the target after post k stops every later post until 0.5 s of quiet.
func personP1() {
    for (type, label) in [(UInt32(10), "key"), (UInt32(1), "button")] {
        for k in 0...3 {
            let w = nextWorld()
            guard let watch = try? newWatch(w) else { personEmit("P1", "\(label) in the target after post \(k)", false, "watch did not start"); continue }
            var early = 0
            for _ in 0..<k { w.advance(0.01); _ = tick(watch); if refuses({ try watch.checkPostLatch() }) { early += 1 } }
            w.advance(0.01); w.onset(type); let onsetAt = w.now
            w.advance(0.01); _ = tick(watch)
            let blocked = refuses { try watch.checkPostLatch() }
            let resumedAt = quietAfter(watch, w) == nil ? nil : Optional(w.now)
            let ok = early == 0 && blocked && resumedAt.map { $0 >= onsetAt + 0.5 - 1e-9 } == true
            personEmit("P1", "\(label) in the target after post \(k)", ok,
                "posts before \(k - early)/\(k), post after blocked \(blocked), resumed \(resumedAt.map { String(format: "%.3f", $0 - onsetAt) } ?? "never") s after")
        }
        let w = nextWorld()
        if type == 10 { w.front = w.other } else { w.pointer = w.other }
        guard let watch = try? newWatch(w) else { personEmit("P1", "\(label) in another app", false, "watch did not start"); continue }
        w.advance(0.01); w.onset(type); w.advance(0.01)
        let state = tick(watch)
        personEmit("P1", "\(label) in another app does not pause", state.map { $0 == nil } == true, "check \(String(describing: state))")
    }
    let w = nextWorld()
    w.onset(10); let onsetAt = w.now; w.advance(0.2)
    if let watch = try? newWatch(w) {
        let blocked = refuses { try watch.checkPostLatch() }
        let after = quietAfter(watch, w)
        let ok = blocked && after != nil && w.now >= onsetAt + 0.5 - 1e-9
        personEmit("P1", "key in the target between two calls", ok, "first post blocked \(blocked), resumed \(String(format: "%.3f", w.now - onsetAt)) s after")
    } else { personEmit("P1", "key in the target between two calls", true, "the new call refused at its first sample") }
}

// P2: every provider failure counts as a person, and the gpx2b BLOCK rows.
func personP2() {
    var w = nextWorld(); w.sampleFails = true
    personEmit("P2", "sample throws at the call's first sample", refuses { _ = try DriverPerson(providers: makeProviders(w)).begin(window: window(w)) })
    w = nextWorld()
    if let watch = try? newWatch(w) {
        w.advance(0.01); w.sampleFails = true
        personEmit("P2", "sample throws at a later check", tick(watch) == nil)
    } else { personEmit("P2", "sample throws at a later check", false, "watch did not start") }
    // strip2 F6 (D157): a frontmost sample that times out is unknown (nil), not a fault. The watch then treats held or
    // recent input as the target's, which is the protection 2 pause ("frontmost unknown with a key onset" below).
    let frontmostTimeoutIsUnknown: Bool = {
        do { return try DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: { _ in }, read: { 1 }) == nil }
        catch { return false }
    }()
    personEmit("P2", "frontmost read times out as unknown", frontmostTimeoutIsUnknown)
    w = nextWorld()
    if let watch = try? newWatch(w) {
        w.advance(0.01); w.invalidQuiet = true
        personEmit("P2", "quiet age is not a number", tick(watch) == nil)
    } else { personEmit("P2", "quiet age is not a number", false, "watch did not start") }
    w = nextWorld()
    if let watch = try? newWatch(w) {
        w.advance(0.01); w.clockBack = true
        personEmit("P2", "sample clock runs backward", tick(watch) == nil)
    } else { personEmit("P2", "sample clock runs backward", false, "watch did not start") }
    w = nextWorld(); w.front = nil
    do {
        let watch = try newWatch(w)
        w.advance(0.01); w.onset(10); w.advance(0.01)
        let state = tick(watch)
        personEmit("P2", "frontmost unknown with a key onset", state.map { $0 != nil } ?? true, "check \(String(describing: state))")
    } catch { personEmit("P2", "frontmost unknown with a key onset", true, "refused at the first sample") }
    w = nextWorld(); w.pointer = nil
    do {
        let watch = try newWatch(w)
        w.advance(0.01); w.buttonHeld = true; w.advance(0.01)
        let state = tick(watch)
        personEmit("P2", "pointer owner unknown with a button held", state.map { $0 != nil } ?? true, "check \(String(describing: state))")
    } catch { personEmit("P2", "pointer owner unknown with a button held", true, "refused at the first sample") }
    // gpx2b BLOCK 2: a keyboard read whose epoch was pruned or never stored.
    w = nextWorld()
    let since = DriverPerson(providers: makeProviders(w)).textInputSince(nil, drain: false)
    personEmit("P2", "gpx2b-2 a missing keyboard epoch counts as a person", since != false, "textInputSince(nil) = \(String(describing: since))", block: 2)
    // gpx2b BLOCK 3: a button held in the target when the call starts, dragged out over another app.
    let (ok, detail) = heldLeaves(button: true, drag: true)
    personEmit("P2", "gpx2b-3 a held drag that leaves the target keeps the pause", ok, detail, block: 3)
    adapterP2()
}

// P3: sleight's own posts never set the person latch.
func personP3() {
    let w = nextWorld()
    guard let watch = try? newWatch(w) else { personEmit("P3", "own posts", false, "watch did not start"); return }
    let source = CGEventSource(stateID: .privateState)
    let point = CGPoint(x: 10, y: 10)
    let events: [(String, CGEvent?)] = [
        ("key down", CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)),
        ("key up", CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)),
        ("left down", CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)),
        ("left up", CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)),
        ("right down", CGEvent(mouseEventSource: source, mouseType: .rightMouseDown, mouseCursorPosition: point, mouseButton: .right)),
        ("move", CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)),
        ("drag", CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left)),
        ("scroll", CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: 1, wheel2: 0, wheel3: 0)),
    ]
    for (name, event) in events {
        guard let event = event else { personEmit("P3", "own \(name)", false, "event not created"); continue }
        // Stamped as the sink stamps a post. Nothing is posted.
        DriverOwnPosts.shared.stamp(event, target: Int32(w.target))
        w.advance(0.01)
        let state = tick(watch)
        let open = !refuses { try watch.checkPostLatch() }
        personEmit("P3", "own \(name) does not set the latch", state.map { $0 == nil } == true && open, "check \(String(describing: state)), post latch open \(open)")
    }
    DriverOwnPosts.shared.record(type: 13, target: Int32(w.target))
    personEmit("P3", "own activation is not a person's", DriverOwnPosts.shared.causedActivation(Int32(w.target)))
    adapterP3()
}

// A key or button down in the target at the call's start, which then leaves the target while still down.
func heldLeaves(button: Bool, drag: Bool, releaseAt: Double = 1.5) -> (Bool, String) {
    let w = nextWorld()
    if button { w.buttonHeld = true } else { w.keyHeld = true }
    w.at(0.2) { if button { $0.pointer = $0.other } else { $0.front = $0.other } }
    if drag { var t = 0.22; while t < releaseAt { w.at(t) { $0.onset(6) }; t += 0.02 } }
    w.at(releaseAt) { if button { $0.buttonHeld = false } else { $0.keyHeld = false } }
    let started = w.now
    guard let watch = try? newWatch(w) else { return (true, "refused at the first sample") }
    let after = quietAfter(watch, w)
    guard let waited = after else { return (true, "the call reported the pause") }
    let resumed = w.now - started
    return (resumed >= releaseAt - 1e-9, String(format: "resumed %.3f s after the start, release at %.3f s (waited %.3f)", resumed, releaseAt, waited))
}

// P4: no own post while a button or key that went down in the target is still down.
func personP4() {
    var (ok, detail) = heldLeaves(button: false, drag: false)
    personEmit("P4", "key held in the target, target loses front, released outside", ok, detail)
    (ok, detail) = heldLeaves(button: true, drag: false)
    personEmit("P4", "button held in the target, pointer leaves without moving", ok, detail)
    (ok, detail) = heldLeaves(button: true, drag: true)
    personEmit("P4", "button held in the target, dragged out", ok, detail)
    // Non-vacuity: a release outside, then quiet, lets the call go.
    let w = nextWorld(); w.buttonHeld = true
    w.at(0.1) { $0.pointer = $0.other }; w.at(0.3) { $0.buttonHeld = false }
    if let watch = try? newWatch(w) {
        let began = w.now
        let after = quietAfter(watch, w)
        personEmit("P4", "released outside, then quiet, resumes", after != nil && w.now - began <= 1.5, after.map { String(format: "resumed after %.3f s", $0) } ?? "never")
    } else { personEmit("P4", "released outside, then quiet, resumes", false, "watch did not start") }
    let v = nextWorld(); v.pointer = v.other; v.buttonHeld = true
    if let watch = try? newWatch(v) {
        v.advance(0.6)
        let state = tick(watch)
        personEmit("P4", "a button held in another app does not pause", state.map { $0 == nil } == true, "check \(String(describing: state))")
    } else { personEmit("P4", "a button held in another app does not pause", false, "watch did not start") }
}

let personOnly = Set(CommandLine.arguments.dropFirst().filter { $0.hasPrefix("P") })
if personOnly.isEmpty || personOnly.contains("P1") { personP1() }
if personOnly.isEmpty || personOnly.contains("P2") { personP2() }
if personOnly.isEmpty || personOnly.contains("P3") { personP3() }
if personOnly.isEmpty || personOnly.contains("P4") { personP4() }
exit(0)
