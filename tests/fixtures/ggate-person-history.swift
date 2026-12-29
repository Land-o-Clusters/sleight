import Foundation

// Inert dependencies of the production witness core. No tap thread or posts.
struct DriverPersonSample { let frontmostPID: Int?, pointerPID: Int? }
struct DriverOwnPosts {
    static let shared = Self()
    func consume(type: UInt32, sourcePID: Int64, nonce: Int64?, at: Double) -> Bool { false }
}
struct DriverPersonTouches {
    static let shared = Self()
    func touch(_ pid: Int?, at: Double) {}
}

@main
struct GatePersonFixture {
    static let counters: [UInt32: UInt64] = [10: 20, 11: 20, 12: 20, 22: 0]

    static func history(tap: UInt64? = nil) -> DriverGatePersonHistory {
        DriverGatePersonHistory(.init(at: 10, counters: counters, keyboardHeld: false, pointerHeld: false,
            touchEpoch: 7, strict: false, tap: tap.map { .init(sequence: $0, lossGeneration: 0) }, parentToken: "person-read"))
    }

    static func check(_ accepted: Bool, _ description: String) {
        guard accepted else { print(description); exit(1) }
    }

    static func main() {
        for ms in [49, 50, 51, 60] {
            for drained in [true, false] {
                // Starting at zero makes 50/1000 exactly the literal compared by proof().
                var now = 0.0
                let witness = DriverInputWitness(providers: .init(preflight: { true }, install: { _ in true },
                    enabled: { true }, secure: { false }, drain: { now += Double(ms) / 1000; return drained },
                    now: { now }, rebuild: { _ in true }))
                let first = witness.gateCheckpoint()!
                check(first.up && first.sequence == 0 && first.lossGeneration == 0, "up baseline")
                let direct = history(tap: first.sequence), afterRebuild = history(tap: first.sequence)
                let proof = witness.proof(), accepted = drained && ms <= 50
                direct.reconcileTap(proof.gateCheckpoint, events: [], at: now)
                check(proof.up == accepted && direct.verdict == (accepted ? .quiet : .takenOver), "proof \(drained) at \(ms)")
                check(direct.recordEffectStart() == accepted, "effect entry at \(ms)")
                if !accepted {
                    witness.rebuildIfDown()
                    let rebuilt = witness.gateCheckpoint()!
                    check(rebuilt.up && rebuilt.lossGeneration == 1, "rebuild retains one loss")
                    for request in [direct, afterRebuild] {
                        request.reconcileTap(rebuilt, events: [], at: now)
                        check(request.verdict == .takenOver && !request.recordEffectStart() && !request.effectWasStarted,
                              "no effect after loss, even if rebuilt before first reconciliation")
                    }
                }
            }
        }
        let pointer = history()
        check(pointer.recordEffectStart(), "first effect")
        pointer.observe(.pointer, at: 11)
        check(!pointer.recordEffectStart(), "pointer pauses the next effect")
        check(pointer.proveQuiet(at: 11.49, held: false) == nil, "half-second quiet interval")
        check(pointer.proveQuiet(at: 12, held: true) == nil, "held input prevents resumption")
        let proved = pointer.proveQuiet(at: 12, held: false)!
        check(pointer.resume(proved), "quiet pointer resume")
        check(pointer.first.at == 10 && pointer.first.parentToken == "person-read", "original baseline survives")
        check(pointer.observationCount == 1 && pointer.lastResumption?.through == 1,
            "resume receipt retains the evidence it covered")
        check(pointer.recordEffectStart() && pointer.verdict == .quiet, "remaining effect can finish verified")
        pointer.observe(.pointer, at: 13)
        check(pointer.verdict == .pointerPause, "a later pause is new evidence")

        let keyboard = history()
        check(keyboard.recordEffectStart(), "first keyboard effect")
        keyboard.compareKeyboard(counters: counters.merging([11: 21]) { _, value in value }, at: 11)
        keyboard.observe(.pointer, at: 12)
        check(keyboard.verdict == .pointerPause && keyboard.resume(keyboard.proveQuiet(at: 13, held: false)!), "keyboard and pointer resume after quiet")

        let stale = history()
        stale.observe(.pointer, at: 11)
        let earlier = stale.proveQuiet(at: 12, held: false)!
        stale.observe(.pointer, at: 12.1)
        check(!stale.resume(earlier), "evidence invalidates a pending read proof")

        let lost = history(tap: 5)
        lost.reconcileTap(nil, events: [], at: 11)
        check(lost.verdict == .takenOver, "a previously available tap cannot silently disappear")
        let rebuilt = history(tap: 5)
        rebuilt.reconcileTap(.init(sequence: 5, lossGeneration: 1), events: [], at: 11)
        check(rebuilt.verdict == .takenOver, "a rebuilt tap at the same sequence cannot conceal a loss")
        let noTap = history()
        noTap.reconcileTap(nil, events: [], at: 11)
        noTap.compareKeyboard(counters: counters, at: 11)
        check(noTap.verdict == .quiet, "absence from the start is allowed")
        noTap.compareKeyboard(counters: [10: 1, 11: 20, 12: 20], at: 12)
        check(noTap.verdict == .takenOver, "counter reset is uncertain")

        let queued = history(tap: 5)
        queued.observeTap(.pointer, sequence: 7, at: 11.1)
        check(queued.withPublishEvidence { person, pointerOnly in person && !pointerOnly },
              "a pointer callback ahead of the tap cursor does not prove a pointer-only pause")
        let queuedQuiet = queued.proveQuiet(at: 12, held: false)!
        check(!queued.resume(queuedQuiet),
              "an observer callback cannot certify an unexamined ring interval")
        let ring: [DriverGatePersonHistory.TapEvent] = [
            .init(sequence: 6, kind: .keyboard, at: 11), .init(sequence: 7, kind: .pointer, at: 11.1)
        ]
        queued.reconcileTap(.init(sequence: 7, lossGeneration: 0), events: ring, at: 11.2)
        check(queued.verdict == .pointerPause && queued.observationCount == 2, "a later observer callback cannot hide an earlier queued key")

        let fromParent = history(tap: 7)
        fromParent.includeParentTap(.init(sequence: 5, lossGeneration: 0))
        fromParent.reconcileTap(.init(sequence: 7, lossGeneration: 0), events: ring, at: 11.2)
        check(fromParent.verdict == .pointerPause, "between the parent sample and request start, a tap-only key still counts")

        let gap = history(tap: 5)
        gap.reconcileTap(.init(sequence: 7, lossGeneration: 0), events: Array(ring.suffix(1)), at: 11.2)
        check(gap.verdict == .takenOver, "a missing sequence in the retained ring is uncertain")
        check(!gap.recordEffectStart() && !queued.recordEffectStart() && !lost.recordEffectStart(), "no effect after a gap, key or disappearance")

        let duplicated = history(tap: 5)
        duplicated.observeTap(.pointer, sequence: 6, at: 11)
        let fresh = duplicated.proveQuiet(at: 12, held: false)!
        duplicated.observeTap(.pointer, sequence: 6, at: 11)
        duplicated.reconcileTap(.init(sequence: 6, lossGeneration: 0),
                                 events: [.init(sequence: 6, kind: .pointer, at: 11)], at: 12)
        check(duplicated.resume(fresh), "a drained duplicate retains the same pause")
        print("gate person history passed")
    }
}
