// No NSApplication, panel, screen, display link, or process sampling.
// Compiled only into the test host's --stage-cache-dump entry point.
extension CharacterRig {
    func referenceCell(_ clip: Clip, scale: Double, at time: Double) -> CGImage {
        // Independently paint the authored body and its entering prop. Use
        // only the clip's holds and fade, never the installed bitmap index.
        var elapsed = 0.0, column = 0
        for ms in clip.ms.dropLast() {
            elapsed += Double(ms) / 1000
            if time + 1e-8 >= elapsed { column += 1 }
        }
        let t = min(1, time / 0.18)
        return draw(clip.frames[column], cell: clip.size, scale: scale, entering: clip.props ?? [],
                    progress: 0.1 + 0.9 * t * t * (3 - 2 * t))!
    }
    // Paint exactly one pose, in part order. No previous drawing can enter this
    // reference. Compare bytes, including partially occluded antialiased edges.
    func singlePose(_ pose: String, cell: CGSize, scale: Double, new: Set<String>, alpha: Double) -> Data {
        let w = Int(ceil(cell.width * scale)), h = Int(ceil(cell.height * scale))
        let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        c.translateBy(x: 0, y: CGFloat(h))
        c.scaleBy(x: CGFloat(w) / cell.width, y: -CGFloat(h) / cell.height)
        c.setShouldAntialias(filter != "nearest"); c.setLineCap(.round); c.setLineJoin(.round)
        for layer in poses[pose]! {
            c.saveGState(); c.concatenate(layer.transform)
            let translucent = new.contains(layer.id) && alpha < 1
            if translucent { c.setAlpha(alpha); c.beginTransparencyLayer(auxiliaryInfo: nil) }
            for shape in layer.shapes { shape.draw(c) }
            if translucent { c.endTransparencyLayer() }
            c.restoreGState()
        }
        return c.makeImage()!.dataProvider!.data! as Data
    }
    func retainedRGBA(_ character: SpriteCharacter) -> Int {
        lock.lock(); defer { lock.unlock() }
        var seen = Set<ObjectIdentifier>()
        let images = hot.values.map { $0.image } + Array(character.images.values)
        return images.reduce(0) { $0 + (seen.insert(ObjectIdentifier($1)).inserted ? $1.height * $1.bytesPerRow : 0) }
    }
    func evictForProbe() {
        lock.lock(); defer { lock.unlock() }
        hot.removeAll(); bytes = 0
    }
}
// Written before dispatch, then on the drawing worker. Read only after
// delivery on main or after the expired worker has drained.
final class RigOpeningProbe {
    var submitted = 0.0, began = 0.0, ended = 0.0, cpu = 0.0
    func now() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }
    func threadMS() -> Double { Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1e6 }
    func submit() { submitted = now() }
    func begin() { began = now(); cpu = threadMS() }
    func finish() { cpu = threadMS() - cpu; ended = now() }
    func phases(_ start: Double, _ total: Double) -> [Double] {
        if ended == 0 { return [] }
        // A timer can expire while the worker is still drawing. Its finish
        // then postdates the decision, with no delivery interval to count.
        return [submitted - start, began - submitted, ended - began, cpu, max(0, start + total - ended)]
    }
}
extension RigTrackRenderer {
    // Prevent a warm track from attaching in the same turn as the opening.
    static func holdTrack() { queue.suspend() }
    static func releaseTrack() { queue.resume() }
    static func holdOpening() { openings.suspend() }
    static func releaseOpening() { openings.resume() }
    static func flushWorker() { openings.sync {}; queue.sync {} }

    // The census asks whether a drawing exists. Keep its result independent
    // of main-queue scheduling. The actual installs below use the live deadline.
    static func censusImage(_ rig: CharacterRig, cells: [PerchCell]) -> CGImage? {
        final class Result { var image: CGImage? }
        let result = Result(), done = DispatchGroup()
        openings.async(group: done) {
            result.image = rig.openingImage(cells, end: 0.4, prior: nil, reduced: false)
        }
        precondition(done.wait(timeout: .now() + 5) == .success, "census worker stalled")
        return result.image
    }
}
func rigProbe() throws {
    func clock() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }
    func usage() -> rusage { var u = rusage(); getrusage(RUSAGE_SELF, &u); return u }
    func cpu() -> Double {
        let u = usage()
        return Double(u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000 + Double(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1000
    }
    func report(_ row: [String: Any]) throws {
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) + Data([10]))
    }
    let input = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [String: Any]
    // Compare drawings with the same decoder and bitmap cache. Each trial is
    // a fresh process, so earlier trials and the contact sheet cannot set RSS.
    if let fixture = input["growth"] as? String, let points = input["points"] as? Double {
        let data = Data(fixture.utf8), scale = 2 * points / 184
        let begin = clock(), cpuStart = cpu()
        let rig = try CharacterRig(data, id: "mabel")
        let decode = clock() - begin, decodeCPU = cpu() - cpuStart
        let decodedRSS = Double(usage().ru_maxrss) / 1048576
        let first = rig.frames([("stage-hang", 0, scale)])!
        let ready = clock() - begin
        var held = first, prior: PerchCell?, installed = 0, peakBytes = 0
        let sequence = ["stage-hang", "stage-hang-look", "stage-hang-tap", "stage-hang-think",
                        "stage-hang-type", "stage-hang-write", "stage-hang-wait", "stage-wait",
                        "stage-think", "stage-wince", "stage-run", "stage-lie-peek", "stage-sleep"]
        let loopStart = cpu()
        for name in sequence {
            try autoreleasepool {
                let clip = rig.clip(name)
                let entry = SpriteEntry(sheet: "rig", row: 0, columns: Array(clip.frames.indices),
                    ms: clip.ms.map(Double.init), loop: clip.loop, flip: false, hotspot: clip.seat,
                    size: nil, scale: scale / 2, then: nil)
                var time = 0.0, cells: [PerchCell] = []
                for index in clip.frames.indices {
                    cells.append(PerchCell(time: time, state: name, entry: entry, column: index))
                    time += entry.ms[index] / 1000
                }
                let track = rig.contentsTrack(cells + [cells.last!], times: cells.map { $0.time } + [time],
                                              prior: prior, backingScale: 2, reduced: false)
                guard let frames = track.frames, frames.count == track.times.count else { throw SpriteLoadError.decode }
                // Keep the preceding contents alive while assembling its replacement.
                withExtendedLifetime(held) {
                    peakBytes = max(peakBytes, frames.dropLast().reduce(0) { $0 + $1.bytesPerRow * $1.height })
                }
                held = frames; prior = cells.last; installed += frames.count - 1
            }
        }
        let loopCPU = cpu() - loopStart
        try report(["points":points, "bytes":data.count, "decodeMs":decode, "decodeCPU":decodeCPU,
                    "decodedRSS":decodedRSS, "firstMs":ready, "keys":installed, "workCPU":loopCPU,
                    "largestTrackMiB":Double(peakBytes)/1048576, "peakMiB":Double(usage().ru_maxrss)/1048576])
        return
    }
    if let paints = input["paints"] as? [String] {
        let pixels = try paints.map { json -> Data in
            let rig = try CharacterRig(Data(json.utf8), id: "mabel")
            guard let image = rig.frames([("stage-stand", 0, 2)])?.first,
                  let bytes = image.dataProvider?.data else { throw SpriteLoadError.decode }
            return bytes as Data
        }
        try report(["zeroMatchesNone": pixels[0] == pixels[1], "visibleStroke": pixels[0] != pixels[2]])
        return
    }
    if let data = input["fixture"] as? String, let id = input["id"] as? String {
        let rig = try CharacterRig(Data(data.utf8), id: id)
        try inspect(rig); return
    }
    let start = clock()
    let cold = input["cold"] as? [String: Any]
    let cast = input["cast"] as? [String: Any]
    let wraps = input["wraps"] as? [String: Any]
    let boundary = input["boundary"] as? [String: Any]
    let handoff = input["handoff"] as? [String: Any]
    let take = input["take"] as? [String: Any]
    let probe = take ?? boundary ?? handoff ?? wraps
    guard case let .character(_, frame)? = handFrame(probe ?? cast ?? cold ?? input) else { exit(65) }
    let result = SpriteCharacter.load(frame)
    guard let character = result.character else { try report(["error": result.reason ?? "load"]); exit(66) }
    let loaded = clock()
    func footprint() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.size)
        let capacity = Int(count)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: capacity) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        precondition(result == KERN_SUCCESS)
        return info.phys_footprint
    }
    let measuring = input["footprint"] as? Bool == true
    let loadFootprint = measuring ? footprint() : 0
    let loadRGBA = measuring ? character.frame.rig!.retainedRGBA(character) : 0
    func pick(_ name: String) -> SpriteStagePose {
        character.stage.select(name, images: character.images)!
    }
    let name = "stage-stand"
    var selected = pick(name)
    if selected.pending { SpriteLoader.queue.sync {}; selected = pick(name) }
    let rig = character.frame.rig
    if cast != nil && rig == nil {
        try report(["id": frame.id, "mode": selected.medium ? "sheet" : "strips", "warnings": result.warnings])
        return
    }
    guard !selected.medium else { exit(67) }
    let points = frame.stageOptions.points ?? (frame.stageOptions.size == "small" ? 92.0 : 184.0)
    let scale = 2 * (cast == nil ? 315.0 : points) / 184
    // Build the actual finite contents track on a detached model layer.
    // Never commit a window or connect a screen.
    let first = measuring ? character.images["sheet"]! : (rig?.frames([(name, 0, scale)])?.first ?? selected.image!)
    let ready = clock()
    let rigRenderer = RigTrackRenderer()
    var submitMS = 0.0, attachMS = 0.0, readyMS = 0.0
    var delays = [Double](), phases = [[Double]](), missedStarts = [Int](), recoveryMS = [Double]()
    var planted = 0
    func failOpening(_ reason: String) -> Never {
        FileHandle.standardError.write(Data(("rig probe \(frame.id): \(reason)\n").utf8))
        exit(82)
    }
    func drain() {
        let deadline = clock() + 5000
        while rigRenderer.busy && clock() < deadline { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.001)) }
        precondition(!rigRenderer.busy)
    }
    func install(_ stagePose: SpriteStagePose, reduced: Bool, state name: String = "stage-stand",
                 points: Double = 315, wait: Bool = true, actual: PerchPlan? = nil, stale: CGImage? = nil,
                 delay: Bool = false, exerciseRecovery: Bool = false) -> CALayer {
        let selected = stagePose, scale = 2 * points / 184
        let stagePose: SpriteStagePose? = selected
        struct Screen { let backingScaleFactor: CGFloat }
        struct Panel { let screen: Screen? }
        let panel = Panel(screen: Screen(backingScaleFactor: boundary == nil && take == nil ? 2 : 1)), layer = CALayer(), cell = selected.cell
        let seat = PerchSeat(pid: 1, window: 1, x: 0, edge: 0, peek: false, rise: 0, frame: .zero, display: .zero, top: 0)
        layer.contents = stale
        layer.position = CGPoint(x: 13, y: 17)
        layer.opacity = 0.75
        layer.isHidden = stale == nil
        func unchanged() -> Bool {
            (layer.contents as AnyObject?) === stale && layer.isHidden == (stale == nil) &&
                layer.position == CGPoint(x: 13, y: 17) && layer.opacity == 0.75 &&
                CATransform3DIsIdentity(layer.transform) && layer.animationKeys()?.isEmpty != false
        }
        let e = selected.entry
        // Stress one-shots as loops too, without changing the pack or the production planner.
        let entry = SpriteEntry(sheet: e.sheet, row: e.row, columns: e.columns, ms: e.ms, loop: wraps != nil || e.loop, flip: e.flip,
            hotspot: e.hotspot, size: e.size, scale: scale * 104 / cell.height, then: nil)
        var builder = PerchBuilder(table: [name:entry], reduced: reduced, plan: PerchPlan(kind: "stay",seat:seat))
        if wraps != nil || cold != nil || boundary != nil { builder.loopLimit = 30 }
        let span = builder.play(name, at: 0)
        builder.plan.duration = span
        builder.plan.positions = [(0, .zero)]
        let plan = actual ?? builder.plan
        let started = clock()
        attachMS = 0
        func present(_ opening: CGImage?) {
            let begin = CACurrentMediaTime(), length = max(plan.duration,0.001)
            func local(_ p: CGPoint, _ e: SpriteEntry, _ k: Double) -> NSValue { NSValue(point: p) }
            layer.isHidden = false
            // PRODUCTION CONTENTS INSTALL
        }
        if let rig = rig {
            // Every request gets the production deadline. On expiry validate
            // the untouched surface and submit exactly one fresh request for
            // this same plan, so no frame or reference comparison is skipped.
            var initial: RigOpeningProbe?
            for attempt in 0...1 {
                let retry = attempt == 1
                let stall = !retry && (delay || exerciseRecovery)
                if stall && stale == nil { RigTrackRenderer.holdOpening() }
                let stamp = RigOpeningProbe()
                rigRenderer.openingProbe = stamp
                let sent = retry ? clock() : started
                var elapsed = 0.0, expired = false
                rigRenderer.start(rig, plan: plan, prior: selected.previousRigCell, expired: {
                    elapsed = clock() - sent
                    expired = true
                }) { image, _ in
                    elapsed = clock() - sent
                    guard !expired && unchanged() else { failOpening("late or stale publication") }
                    if !wait { RigTrackRenderer.holdTrack() }
                    present(image)
                }
                submitMS = clock() - sent
                precondition(unchanged() && rigRenderer.starting)
                if stall && stale != nil {
                    // A real completion queued before the timer, delivered too late.
                    RigTrackRenderer.flushWorker()
                    Thread.sleep(forTimeInterval: Double(RigTrackRenderer.startLimitMS + 2) / 1000)
                }
                while rigRenderer.starting && clock() < sent + 5000 {
                    _ = RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.001))
                }
                if stall && stale == nil { RigTrackRenderer.releaseOpening() }
                guard !rigRenderer.starting && rigRenderer.missed == expired else { failOpening("missing decision") }
                if stall && !expired { failOpening("planted timeout published") }
                if expired {
                    guard unchanged() && !rigRenderer.busy else { failOpening("miss changed previous layer") }
                    if delay { planted += 1; return layer }
                    if retry { failOpening("no recovery on next request for " + (plan.cells.first?.state ?? name)) }
                    missedStarts.append(delays.count)
                    delays.append(elapsed)
                    initial = stamp
                    continue
                }
                guard layer.contents != nil && !layer.isHidden else { failOpening("empty publication") }
                if let initial = initial {
                    // The serial opening worker has now passed the expired job.
                    phases.append(initial.phases(started, delays.last!))
                    recoveryMS.append(elapsed)
                } else {
                    delays.append(elapsed)
                    phases.append(stamp.phases(started, elapsed))
                }
                if wait { drain() } else { RigTrackRenderer.releaseTrack() }
                break
            }
        } else { present(nil) }
        readyMS = clock() - started
        return layer
    }
    if take != nil, let rig = rig {
        func replay() -> [(StageDraw?, Double)] {
            var lines = (input["input"] as! [String]).makeIterator()
            var events = [(StageDraw?, Double)]()
            stageDump(reduced: false, throughRing: true, readInput: { Data((lines.next() ?? "").utf8) }, loadedRig: character) {
                events.append(($0, $1))
            }
            return events
        }
        if measuring {
            // Fresh process per take. Exclude reference paints, census, controls
            // and synthetic warmup. Release detached layers before measuring.
            let count = autoreleasepool { () -> Int in
                let draws = replay().compactMap { $0.0 }
                for draw in draws {
                    autoreleasepool {
                        let layer = install(draw.art!, reduced: draw.pose.reduced, actual: draw.pose)
                        precondition(layer.contents != nil)
                        layer.removeAllAnimations(); layer.contents = nil
                    }
                }
                return draws.count
            }
            let endFootprint = footprint()
            precondition(!rigRenderer.busy && !rigRenderer.missed)
            try report(["loadBytes": loadFootprint, "endBytes": endFootprint,
                "misses": missedStarts.count, "recovered": recoveryMS.count,
                "loadRGBA": loadRGBA, "endRGBA": rig.retainedRGBA(character), "plans": count])
            return
        }
        let times = input["times"] as! [Double]
        let events = replay()
        var bad = [String](), carried = 0, drops = 0, visible = 0, controls = 0, installs = 0
        var states = Set<String>(), turns = [Int](), prior: (StageDraw, Double)?
        let idle = character.images["sheet"]!
        let stages = rig.stages(frame)
        let example = events.compactMap { $0.0 }.first!
        // Focused causal control. Stop a real full-track job after it has
        // checked its ticket. Supersede it while it still owns its worker.
        var blockedMiss = false
        if input["overlap"] as? Bool == true {
            let previous = RigTrackRenderer(), running = DispatchSemaphore(value: 0), release = DispatchSemaphore(value: 0)
            previous.beforeTrack = {
                running.signal()
                precondition(release.wait(timeout: .now() + 5) == .success)
            }
            previous.render(rig, cells: example.pose.cells, times: example.pose.cells.map { $0.time },
                            prior: nil, backingScale: 1, reduced: false) { _, _ in bad.append("stale track") }
            precondition(running.wait(timeout: .now() + 5) == .success)
            var delivered = false
            previous.start(rig, plan: example.pose, prior: nil, expired: { blockedMiss = true }) { _, _ in delivered = true }
            let end = clock() + 5000
            while previous.starting && clock() < end { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.001)) }
            release.signal()
            RigTrackRenderer.flushWorker()
            precondition(delivered != blockedMiss)
        }
        // Compare every authored opening with an independent paint through
        // the production worker. Never let the cache substitute a sheet.
        func missing(_ cache: SpriteStageCache) -> [String] {
            rig.clips.keys.sorted().filter { name in
                let c = rig.clips[name]!
                let entry: SpriteEntry
                if stages[name] != nil {
                    guard let art = cache.select(name, images: character.images),
                          art.source == name, art.image == nil else { return true }
                    entry = art.entry
                } else { entry = rig.entry(name, selected.entry) }
                let cells = [0.0, 0.2].map { PerchCell(time: $0, state: name, entry: entry, column: 0) }
                let picture = RigTrackRenderer.censusImage(rig, cells: cells)
                return picture?.dataProvider?.data as Data? != rig.singlePose(c.frames[0], cell: c.size,
                    scale: 1, new: c.props ?? [], alpha: 0.1)
            }
        }
        bad += missing(character.stage)
        var broken = character.frame
        broken.stage?.removeValue(forKey: "stage-run")
        let rejected = missing(SpriteStageCache(frame: broken))
        // Timeout with a previous body and a late completion, then with no
        // body and a stalled worker. Check both again after the next draws.
        let held = install(example.art!, reduced: false, actual: example.pose, stale: idle, delay: true)
        let hidden = install(example.art!, reduced: false, actual: example.pose, delay: true)
        // Force the ordinary recovery branch on a detached layer. Keep the
        // original two expiry-only controls intact, including the late checks.
        let recovery = install(example.art!, reduced: example.pose.reduced, wait: false,
                               actual: example.pose, exerciseRecovery: true)
        let expected = rig.openingImage(example.pose.cells, end: example.pose.idleCycle ?? example.pose.duration,
                                        prior: example.art!.previousRigCell, reduced: example.pose.reduced)
        let image = recovery.contents as! CGImage
        guard let expected = expected,
              image.dataProvider!.data! as Data == expected.dataProvider!.data! as Data,
              missedStarts == [0], recoveryMS.count == 1 else { failOpening("planted recovery") }
        drain()
        let plantedRecoveryMS = recoveryMS[0]
        delays.removeAll(); phases.removeAll(); missedStarts.removeAll(); recoveryMS.removeAll()
        // Superseding or cancelling before an opening is delivered must
        // invalidate both the pending drawing and the outstanding timer.
        for _ in 0..<2 {
            rigRenderer.start(rig, plan: example.pose, prior: nil, expired: { bad.append("stale timer") }) { _, _ in
                bad.append("stale opening")
            }
        }
        rigRenderer.cancel()
        var idleStates = Set<String>(), attached = 0, carriedKeys = 0, returns = 0
        for (i, event) in events.enumerated() {
            guard let draw = event.0 else { prior = nil; continue }
            guard let art = draw.art, let first = draw.pose.cells.first else { exit(81) }
            let start = event.1, stop = i+1 < events.count ? events[i+1].1 : Double.infinity
            let priorCell = prior.flatMap { $0.0.pose.cell(at: start - $0.1) }
            let plan = draw.pose, clip = rig.clip(first.state)
            let previous = priorCell.flatMap { rig.clip($0.state).props } ?? []
            let props = clip.props ?? [], entering = props.subtracting(previous)
            let shared = props.intersection(previous)
            let travel = ["stage-run", "stage-leap", "stage-grip-turn"].contains(first.state)
            if travel && !shared.isEmpty { carried += 1 }
            if travel && art.previousRigCell != priorCell { bad.append("prior " + first.state) }
            prior = (draw, start)
            installs += 1; states.insert(first.state)
            if first.state == "stage-grip-turn" { turns.append(first.column) }
            if first.state == "stage-handoff" { returns += 1 }
            let layer = install(art, reduced: plan.reduced, wait: false, actual: plan,
                stale: i.isMultiple(of: 2) ? idle : nil)
            // The worker cannot attach on the main queue until drain().
            let pending = layer.contents as! CGImage
            drain()
            let animation = layer.animation(forKey: "contents")
            let starts = ["position", "transform", "opacity", "contents"].compactMap { layer.animation(forKey: $0)?.beginTime }
            if Set(starts).count > 1 { bad.append("split start " + first.state) }
            let parts = (animation as? CAAnimationGroup)?.animations as? [CAKeyframeAnimation] ??
                (animation as? CAKeyframeAnimation).map { [$0] } ?? []
            let fade = min(0.18, (plan.idleCycle ?? plan.duration) * 0.9)
            let animate = first.column == 0 && !plan.reduced && plan.cells.count > 1 && fade >= 0.06 && priorCell?.state != first.state
            func reference(_ cell: PerchCell, at key: Double, scale: Double) -> Data {
                let t = animate ? min(1, key / fade) : 1
                return rig.singlePose(clip.frames[cell.column], cell: clip.size, scale: scale, new: entering,
                    alpha: t < 1 ? 0.1 + 0.9 * t * t * (3 - 2 * t) : 1)
            }
            let opening = reference(first, at: 0, scale: 1)
            func matches(_ image: CGImage) -> Bool { opening == image.dataProvider!.data! as Data }
            if !matches(idle) { controls += 1; idleStates.insert(first.state) }
            if !matches(pending) {
                bad.append("pending " + first.state + " #\(first.column)")
                if travel && !shared.isEmpty { drops += 1 }
            }
            // Sample every visible encoded time and the very first key (also
            // for installs superseded before the next recorded frame).
            let ticks = times.filter { $0 >= start && $0 < stop }.map { $0 - start }
            visible += ticks.count
            var compared = Set<Double>()
            for t in [0.0] + ticks {
                let image: CGImage, key: Double
                if let part = parts.last(where: { parts.count == 1 || $0.beginTime <= t }) {
                    let local = t - (parts.count == 1 ? 0 : part.beginTime)
                    let elapsed = part.repeatDuration > 0 ? local.truncatingRemainder(dividingBy: part.duration) : min(local, part.duration)
                    let index = part.keyTimes!.lastIndex { $0.doubleValue <= elapsed / part.duration }!
                    image = part.values![index] as! CGImage
                    key = part.keyTimes![index].doubleValue * part.duration + (parts.count == 1 ? 0 : part.beginTime)
                } else { image = layer.contents as! CGImage; key = 0 }
                let cell = plan.cell(at: t)!
                if plan.cell(at: key + 1e-8)?.column != cell.column { bad.append("timing " + first.state) }
                if !compared.insert(key).inserted { continue }
                attached += 1
                if travel && !shared.isEmpty { carriedKeys += 1 }
                if reference(cell, at: key, scale: cell.entry.scale) != image.dataProvider!.data! as Data {
                    bad.append("attached \(first.state) @\(key)")
                    if travel && !shared.isEmpty { drops += 1 }
                }
            }
        }
        precondition((held.contents as AnyObject?) === idle && hidden.contents == nil && hidden.isHidden)
        try report(["delays": delays, "phases": phases, "misses": missedStarts.count, "planted": planted, "census": rig.clips.count,
            "missedStarts": missedStarts, "recoveryMS": recoveryMS,
            "blockedMiss": blockedMiss, "plantedRecoveryMS": plantedRecoveryMS,
            "selected": stages.count, "rejected": rejected, "attached": attached, "carriedKeys": carriedKeys,
            "idleStates": idleStates.sorted(), "returns": returns,
            "bad": bad, "installs": installs, "visible": visible, "controls": controls,
            "states": states.sorted(), "turns": turns, "carried": carried, "drops": drops, "loadMs": loaded-start])
        return
    }
    if handoff != nil, let rig = rig {
        func transition(_ prior: String, _ column: Int, _ name: String, _ scale: Double) -> CharacterRig.Track {
            func entry(_ c: CharacterRig.Clip) -> SpriteEntry {
                SpriteEntry(sheet: "rig", row: 0, columns: Array(c.frames.indices), ms: c.ms.map(Double.init),
                    loop: c.loop, flip: false, hotspot: c.seat, size: nil, scale: scale, then: nil)
            }
            let old = PerchCell(time: 0, state: prior, entry: entry(rig.clip(prior)), column: column)
            let c = rig.clip(name), e = entry(c)
            var t = 0.0, cells = [PerchCell]()
            for j in c.frames.indices {
                cells.append(PerchCell(time: t, state: name, entry: e, column: j))
                t += Double(c.ms[j]) / 1000
            }
            cells.append(PerchCell(time: t, state: name, entry: e, column: cells.last!.column))
            return rig.contentsTrack(cells, times: cells.map(\.time), prior: old, backingScale: 1, reduced: false)
        }
        if let output = input["output"] as? String {
            func strip(_ name: String, _ rows: [[CGImage]]) {
                let w = rows[0][0].width, h = rows[0][0].height
                let page = CGContext(data: nil, width: w * rows[0].count, height: h * rows.count,
                    bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                for (r, row) in rows.enumerated() {
                    for (i, image) in row.enumerated() {
                        let box = CGRect(x: i*w, y: (rows.count-1-r)*h, width: w, height: h)
                        page.setFillColor(CGColor(gray: i % 2 == 0 ? 0.98 : 0.94, alpha: 1))
                        page.fill(box); page.draw(image, in: box)
                    }
                }
                let url = URL(fileURLWithPath: output).appendingPathComponent(frame.id + "-" + name + ".png")
                let writer = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
                CGImageDestinationAddImage(writer, page.makeImage()!, nil)
                precondition(CGImageDestinationFinalize(writer))
            }
            if frame.id == "mabel" {
                var runtime = StageRuntime()
                runtime.load(character.frame)
                for pt in [92, 184, 315] {
                    let rows = ["click", "scroll"].map { action -> [CGImage] in
                        runtime.reaction = action
                        let state = runtime.artState(for: "floor-stand")
                        let track = transition("stage-run", 7, state, Double(pt)/92)
                        return (0..<8).map { i in
                            let t = (Double(i) + 0.5) * track.times.last! / 8
                            return track.frames![track.times.lastIndex { $0 <= t }!]
                        }
                    }
                    strip(String(pt), rows)
                }
            } else {
                // One key per discrete exposure, including the prior hand and
                // all inserted fade keys. Heights match the stage observations.
                func hand(_ prior: String, _ name: String, _ pt: Double) {
                    let col = rig.clip(prior).frames.count - 1
                    let before = rig.frames([(prior, col, pt/92)])![0]
                    let track = transition(prior, col, name, pt/92)
                    strip(name, [[before] + track.frames!.dropLast()])
                }
                hand("stage-point", "click", 288)
                hand("stage-run", "scroll-down", 288)
                if frame.id == "dennis" { hand("stage-leap", "stage-hang-think", 168) }
            }
            try report(["id": frame.id]); return
        }
        var changes = 0, keys = 0, mismatches = 0, firstBad = ""
        let scale = 0.5
        for (name, clip) in rig.clips {
            // Every possible interruption column of every other clip. Cache
            // only the expected ink, never the transition under test.
            var references: [Set<String>: [Double: Data]] = [:]
            for (prior, old) in rig.clips where prior != name {
                let new = (clip.props ?? []).subtracting(old.props ?? [])
                for column in old.frames.indices {
                    autoreleasepool {
                        let track = transition(prior, column, name, scale)
                        let duration = min(0.18, track.times.last! * 0.9)
                        changes += 1
                        for (i, time) in track.times.dropLast().enumerated() {
                            let t = min(1, time / duration)
                            let alpha = t < 1 && duration >= 0.06 ? 0.1 + 0.9 * t * t * (3 - 2 * t) : 1
                            let pose = clip.frames[track.cells[i].column]
                            if references[new]?[time] == nil {
                                references[new, default: [:]][time] = rig.singlePose(pose, cell: clip.size,
                                    scale: scale, new: new, alpha: alpha)
                            }
                            keys += 1
                            if track.frames![i].dataProvider!.data! as Data != references[new]![time]! {
                                mismatches += 1
                                if firstBad.isEmpty { firstBad = "\(prior)[\(column)] -> \(name) at \(time)" }
                            }
                        }
                    }
                }
            }
        }
        try report(["id": frame.id, "changes": changes, "keys": keys, "mismatches": mismatches, "firstBad": firstBad])
        return
    }
    if wraps != nil || boundary != nil {
        // Walk the installed discrete animations on the plan clock. A single
        // repeating track and a one-shot followed by a loop are both readable.
        func tracks(_ layer: CALayer, _ key: String) -> [CAKeyframeAnimation] {
            let animation = layer.animation(forKey: key)!
            if let group = animation as? CAAnimationGroup {
                precondition(group.repeatDuration == 0 && group.repeatCount == 0 && group.duration == 30)
                let parts = group.animations as! [CAKeyframeAnimation]
                precondition(parts[0].beginTime == 0 && parts[0].repeatDuration == 0 && parts[0].repeatCount == 0)
                precondition(parts[0].fillMode == .removed && parts[1].fillMode == .forwards)
                return parts
            }
            return [animation as! CAKeyframeAnimation]
        }
        func sample(_ parts: [CAKeyframeAnimation], _ time: Double) -> Any {
            let a = parts.last { parts.count == 1 || $0.beginTime <= time }!
            let t = time - (parts.count == 1 ? 0 : a.beginTime)
            precondition(a.calculationMode == .discrete && t < max(a.repeatDuration, a.duration))
            let local = t.truncatingRemainder(dividingBy: a.duration) / a.duration
            let i = a.keyTimes!.lastIndex { $0.doubleValue <= local }!
            return a.values![i]
        }
        if let boundary = boundary, let rig = rig {
            // Observe both sides of the async handoff on the actual detached
            // layer. The main queue cannot attach the worker's track until drain().
            let times = input["times"] as! [[Int]]
            let restore = boundary["size"] as? String == "stage" ? 216.0 : 184.0
            let idle = character.images["sheet"]!
            for (index, state) in ["stage-hang-wait", "stage-hang-look", "stage-handoff"].enumerated() {
                let clip = rig.clip(state), points = index == 1 ? restore : 92
                let from = index == 1 ? (restore == 216 ? 184.0 : 216.0) : index == 0 ? 138.0 : 92.0
                var art = pick(state)
                if index == 1 { art.previousRigCell = PerchCell(time: 0, state: state, entry: art.entry, column: 0) }
                let layer = install(art, reduced: false, state: state, points: points, wait: false)
                let poster = layer.contents as! CGImage
                drain()
                let parts = tracks(layer, "contents")
                // Use the actual scale keys. Inspect unattenuated RGBA so even
                // an almost transparent first frame must have the right body.
                func rect(_ height: Double) -> CGRect {
                    CGRect(x: 0, y: 0, width: 192 * height / 184, height: 208 * height / 184)
                }
                let seat = PerchSeat(pid: 1, window: 1, x: 0, edge: 0, peek: false, rise: 0, frame: .zero, display: .zero, top: 0)
                var motion = PerchPlan(kind: "stay", seat: seat)
                StageRuntime().route(&motion, from: rect(from), to: rect(points), resize: true, windowChange: false)
                let opening = rig.referenceCell(clip, scale: 1, at: 0)
                let keys = parts[0].keyTimes!.map { $0.doubleValue * parts[0].duration }
                let expected = keys.map { rig.referenceCell(clip, scale: points / 184, at: $0) }
                var wrong = [Int](), attachedWrong = [Int](), idleMatches = [Int]()
                for (n, us) in times[index].dropFirst().enumerated() {
                    autoreleasepool {
                        let t = Double(us) / 1e6, number = times[index][0] + n
                        let size = rect(points * motion.magnification(t)).integral.size
                        let w = Int(size.width), h = Int(size.height)
                        func pixels(_ image: CGImage) -> [UInt32] {
                            let sink = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 4*w,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                            sink.interpolationQuality = rig.filter == "nearest" ? .none : .low
                            sink.draw(image, in: CGRect(origin: .zero, size: size))
                            return Array(UnsafeBufferPointer(start: sink.data!.assumingMemoryBound(to: UInt32.self), count: w*h))
                        }
                        let first = pixels(opening), key = keys.lastIndex { $0 <= t }!
                        if pixels(poster) != first { wrong.append(number) }
                        if pixels(sample(parts, t) as! CGImage) != pixels(expected[key]) { attachedWrong.append(number) }
                        if pixels(idle) == first { idleMatches.append(number) }
                    }
                }
                try report(["state": state, "samples": times[index].count - 1, "pendingWrong": wrong,
                    "attachedWrong": attachedWrong, "idleMatches": idleMatches, "idlePoster": poster === idle])
            }
            return
        }
        guard let rig = rig else {
            // Packed strips select rectangles of one unchanged sheet. Compare
            // every repeated column with the matching first-cycle rectangle.
            let layer = install(selected, reduced: false)
            let rects = tracks(layer, "contentsRect"), cycle = selected.entry.ms.reduce(0,+) / 1000
            precondition(rects.count == 1 && rects[0].values!.count == selected.entry.columns.count + 1)
            precondition((layer.contents as AnyObject?) === selected.image)
            var time = 0.00001
            for ms in selected.entry.ms {
                let first = (sample(rects, time) as! NSValue).rectValue
                for wrap in 1...2 {
                    precondition((sample(rects, time + Double(wrap) * cycle) as! NSValue).rectValue == first)
                }
                time += ms / 1000
            }
            try report(["stripWraps": 2]); return
        }
        var checked = [String](), changed = [String](), flashes = [String](), maxKeys = 0
        let declared = rig.clips.keys.filter { rig.clips[$0]?.props?.isEmpty == false }.sorted()
        let names = Set(declared + ["stage-stand", "stage-wait", "stage-hang-think"]).sorted()
        func pixels(_ image: CGImage) -> Data { image.dataProvider!.data! as Data }
        for name in names {
            guard let c = rig.clips[name] else { continue }
            autoreleasepool {
                let entry = SpriteEntry(sheet: "rig", row: 0, columns: Array(c.frames.indices), ms: c.ms.map(Double.init),
                    loop: c.loop, flip: false, hotspot: c.seat, size: nil, scale: 1, then: nil)
                var pose = SpriteStagePose(image: selected.image, entry: entry, cell: c.size, anchor: c.seat,
                    filter: rig.filter, source: name, medium: false)
                let candidates = ["stage-stand"] + declared
                if name != "stage-wait", let prior = candidates.first(where: {
                    $0 != name && rig.clips[$0]?.size == c.size && rig.clips[$0]?.props?.isEmpty == false
                }) {
                    pose.previousRigCell = PerchCell(time: 0, state: prior, entry: entry, column: 0)
                }
                let layer = install(pose, reduced: false, state: name, points: 92)
                let parts = tracks(layer, "contents"), cycle = entry.ms.reduce(0,+) / 1000
                maxKeys = max(maxKeys, parts.reduce(0) { $0 + $1.values!.count })
                let clean = c.frames.map { pixels(rig.draw($0, cell: c.size, scale: 1)!) }
                if pixels(sample(parts, 0) as! CGImage) != clean[0] { changed.append(name) }
                // Compare every interval, including any inserted fade keys,
                // against independently painted poses with no preceding prop.
                let keys = parts.flatMap { a in a.keyTimes!.map { $0.doubleValue * a.duration } }
                var starts = [0.0]
                for ms in entry.ms { starts.append(starts.last! + ms / 1000) }
                var mismatch = false
                for wrap in 1...2 {
                    for t in (starts + keys) where t < cycle - 0.00001 {
                        let local = t + 0.00001
                        let column = starts.lastIndex { $0 <= local }!
                        let actual = sample(parts, Double(wrap) * cycle + local) as! CGImage
                        if pixels(actual) != clean[column] { mismatch = true }
                    }
                }
                if mismatch { flashes.append(name) }
                checked.append(name)
            }
        }
        try report(["id": frame.id, "checked": checked, "changed": changed, "flashes": flashes, "maxKeys": maxKeys])
        return
    }
    if cast != nil, let pin = rig?.digest {
        let layer = install(selected, reduced: false, points: points)
        guard let animation = layer.animation(forKey: "contents") as? CAKeyframeAnimation,
              let images = animation.values as? [CGImage], !images.isEmpty,
              images.allSatisfy({ $0.width == first.width && $0.height == first.height }) else { exit(72) }
        try report(["id": frame.id, "mode": "rig", "digest": pin, "points": points,
                    "width": first.width, "height": first.height, "keys": images.count])
        return
    }
    if cold != nil, let rig = rig {
        var rejected = frame, runtime = StageRuntime()
        rejected.rigWarning = "rig pin"
        let journal = StageTrace()
        runtime.base.frame = rejected; runtime.trace = journal
        runtime.beginTrace("observe", now: 0); runtime.endTrace()
        let traced = journal.rows.first?["input"] as? [String: Any]
        precondition(traced?["rigWarning"] as? String == "rig pin")
        // Deliberately exceed the bitmap limit. A failure must leave the actual poster.
        let failed = install(selected, reduced: false, points: 2000)
        let expected = rig.draw(rig.clip(name).frames[0], cell: selected.cell, scale: 1)!
        func keptOpening(_ layer: CALayer) -> Bool {
            (layer.contents as! CGImage).dataProvider!.data! as Data == expected.dataProvider!.data! as Data
        }
        precondition(keptOpening(failed) && failed.animation(forKey: "contents") == nil)
        let stale = install(selected, reduced: false, wait: false)
        let current = install(selected, reduced: false)
        precondition(stale.animation(forKey: "contents") == nil && current.animation(forKey: "contents") != nil)
        let parked = install(selected, reduced: false, wait: false)
        rigRenderer.park(); drain()
        precondition(parked.contents != nil && !keptOpening(parked))
        let hidden = install(selected, reduced: false, wait: false)
        rigRenderer.cancel()
        for points in [315.0, 560.0] {
            var submits = [Double](), attaches = [Double](), waits = [Double]()
            for _ in 0..<5 {
                for state in ["stage-run", "stage-hang-think", "stage-lie-peek"] {
                    autoreleasepool {
                        rig.evictForProbe()
                        let layer = install(pick(state), reduced: false, state: state, points: points)
                        precondition(layer.animation(forKey: "contents") != nil && attachMS > 0)
                        submits.append(submitMS); attaches.append(attachMS); waits.append(readyMS)
                    }
                }
            }
            precondition(parked.animation(forKey: "contents") == nil && hidden.animation(forKey: "contents") == nil)
            precondition(keptOpening(hidden) && keptOpening(stale))
            try report(["points": points, "samples": submits.count, "submitMaxMs": submits.max()!,
                        "attachMaxMs": attaches.max()!, "readyMaxMs": waits.max()!, "poster": true, "cancelled": true])
        }
        return
    }
    let installed = install(selected, reduced: false)
    let plan = clock()
    guard installed.contents != nil, installed.animation(forKey: rig == nil ? "contentsRect" : "contents") != nil,
          install(selected,reduced: true).animationKeys()?.isEmpty != false else { exit(71) }
    try report(["rig":rig != nil, "loadMs":loaded-start, "firstMs":ready-start, "planMs":plan-start,
                "layers":1 + (installed.sublayers?.count ?? 0), "width":first.width, "height":first.height,
                "cell":[selected.cell.width, selected.cell.height], "bounds":[installed.bounds.width, installed.bounds.height],
                "peakMiB":Double(usage().ru_maxrss)/1048576])
    for state in ["stage-stand","stage-lie","stage-run"] {
        _ = pick(state); SpriteLoader.queue.sync {}
        let pose = pick(state)
        guard !pose.medium else { exit(68) }
        let cell = pose.cell, count = pose.entry.columns.count, samples = count * 12
        let factor = scale * 208 / cell.height
        let w = Int(ceil(cell.width * factor)), h = Int(ceil(cell.height * factor))
        let sink = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w*4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let keys = pose.entry.columns.map { (state, $0, scale) }
        let warm = clock()
        for _ in 0..<12 {
            if let rig = rig { _ = rig.frames(keys) }
            else { _ = pose.entry.columns.map { NSValue(rect: PerchPlan.rect(pose.entry, $0, cell: cell)) } }
        }
        let amortized = (clock()-warm)/Double(samples)
        let begin = clock(), cpuStart = cpu()
        var prepare = 0.0
        for i in 0..<samples {
            autoreleasepool {
                let tick = clock(), j = i % count
                let image: CGImage
                if let rig = rig { image = rig.draw(rig.clip(state).frames[j],cell:cell,scale:scale)! }
                else { image = pose.image!.cropping(to: CGRect(x: cell.width * CGFloat(j), y: 0, width: cell.width, height: cell.height))! }
                prepare += clock() - tick
                sink.draw(image, in: CGRect(x: 0,y: 0,width: w,height: h))
            }
        }
        let elapsed = clock() - begin, cost = cpu() - cpuStart
        try report(["state":state, "frames":samples, "prepareMs":prepare/Double(samples), "drawMs":elapsed/Double(samples),
                    "cpuMs":cost/Double(samples), "keyMs":amortized, "peakMiB":Double(usage().ru_maxrss)/1048576])
    }
    if let rig = rig {
        var runtime = StageRuntime()
        runtime.load(character.frame)
        var actions: [String:String] = [:]
        for action in ["aim", "click", "key", "type", "setValue", "waiting", "thinking", "error", "done"] {
            runtime.reaction = action == "setValue" ? "type" : action
            runtime.event = PerchEvent(state: runtime.reaction, pid: 1, window: 1, at: .zero, ok: true,
                drop: nil, end: nil, detail: action == "setValue" ? "setValue" : nil)
            let key = runtime.artState(for: "edge-hang")
            let pose = pick(key)
            guard key == runtime.artState(for: "corner-hang"), key == runtime.artState(for: "titlebar-perch"),
                  pose.anchor == pick("stage-hang").anchor,
                  pose.cell == pick("stage-hang").cell, !pose.medium else { exit(72) }
            actions[action] = pose.source
        }
        runtime.reaction = "handback"
        guard runtime.artState(for: "edge-hang") == "stage-handoff" else { exit(73) }
        let box = CGRect(x: 75, y: 31, width: 192, height: 208)
        let gaze = [0, 171, 460].map { rig.gaze("stage-hang-look", box: box, target: CGPoint(x: $0, y: 426)) }
        let prior = PerchCell(time: 0, state: "stage-hang-type", entry: pick("stage-hang-type").entry, column: 1)
        let next = PerchCell(time: 0, state: "stage-hang-write", entry: pick("stage-hang-write").entry, column: 0)
        let second = PerchCell(time: 0.105, state: next.state, entry: next.entry, column: 1)
        let third = PerchCell(time: 0.22, state: next.state, entry: next.entry, column: 2)
        let keys = [next, second, third, third], times = [0.0, 0.105, 0.22, 0.44]
        let fade = rig.contentsTrack(keys, times: times, prior: prior, backingScale: 2, reduced: false)
        let fadeMS = fade.times.map { Int(($0 * 1000).rounded()) }
        let full = rig.contentsTrack(keys, times: times, prior: next, backingScale: 2, reduced: false)
        guard let images = fade.frames, let normal = full.frames, images.count == 7, full.times == times,
              fade.cells.map({ $0.column }) == [0, 0, 1, 1, 1, 2, 2],
              images[0].dataProvider!.data! as Data != images[1].dataProvider!.data! as Data,
              images[2].dataProvider!.data! as Data != images[3].dataProvider!.data! as Data,
              images[4] === normal[1], images.last === normal.last,
              rig.contentsTrack(keys, times: times, prior: prior, backingScale: 2, reduced: true).times == times else { exit(74) }
        // Entry is available during candidate selection. Pose and trace follow selection.
        let trace = StageTrace()
        var anchors: [String: [CGFloat]] = [:]
        for (name, clip) in rig.clips where name.hasPrefix("stage-hang") {
            let pose = pick(name)
            guard character.frame.stage?[name]?.anchor == clip.seat, pose.anchor == clip.seat,
                  pose.source == name, pose.cell == clip.size, !pose.medium,
                  let point = trace.art(pose)["anchor"] as? [CGFloat] else { exit(75) }
            anchors[name] = point
        }
        // Use the real stage solver and installed key rectangles, without a panel.
        let display = CGRect(x: 0, y: 0, width: 1800, height: 1200)
        let win = CGRect(x: 200, y: 140, width: 1200, height: 800)
        var scene = StageWorld(base: PerchWorld(window: win, above: [], display: display, top: 30, fullScreen: false),
            usable: CGRect(x: 0, y: 30, width: 1800, height: 1140), person: nil,
            pointer: CGPoint(x: 1700, y: 1000), inputAge: 20, pointerAway: 10)
        var grips: [[String: Any]] = []
        for kind in ["titlebar-perch", "corner-hang"] {
            var trial = StageRuntime()
            trial.load(character.frame)
            trial.artProvider = { pick($0) }
            trial.event = PerchEvent(state: "aim", pid: 1, window: 1, at: CGPoint(x: 800, y: 780), ok: true, drop: nil, end: nil)
            trial.prepare(scene)
            for (i, h) in [184.0, 288, 315, 184, 315].enumerated() {
                var resized = character.frame
                resized.stageOptions = StageOptions(size: h == 184 ? "medium" : "stage", points: h)
                trial.resize(resized)
                trial.reaction = i == 0 ? "aim" : i == 2 ? "click" : "thinking"
                trial.lastFrame = Double(i)
                guard let solved = trial.locate(scene, avoidingPointer: true, dodge: false, only: kind),
                      let next = trial.place(scene, solved: solved) else { exit(76) }
                let effects = trial.install(next, now: Double(i), reduced: i == 4, faded: false, dodge: false)
                guard case let .draw(draw) = effects.first, let art = draw.art else { exit(77) }
                let keys = draw.pose.positions.indices.map { stageTraceRect(stageKeyRect(draw.pose, draw.metrics, $0)) }
                grips.append(["kind":kind, "height":draw.seat.height, "line":draw.seatLine, "source":art.source,
                              "motion":draw.pose.kind, "keys":keys, "paths":draw.pose.keyPaths(art.cell)])
            }
        }
        scene.base.window.origin.y = scene.usable.minY
        runtime.event = PerchEvent(state: "aim", pid: 1, window: 1, at: CGPoint(x: 800, y: 700), ok: true, drop: nil, end: nil)
        runtime.reaction = "aim"; runtime.prepare(scene)
        let unsupported = ["corner-hang", "titlebar-perch", "edge-hang"].filter {
            runtime.locate(scene, avoidingPointer: true, dodge: false, only: $0) != nil
        }
        let contactsBySize = [1.0, 288.0/184, 2.0, 630.0/184].map { contacts(rig, scale: $0) }
        try report(["hangActions": actions, "gaze": gaze, "fadeMs": fadeMS, "contacts": contactsBySize,
                    "gripAnchors": anchors, "grips":grips, "unsupported":unsupported])
        try inspect(rig)
    }

    // What makes a hang read: each holding paw folds over the grip line and
    // stays there, the body hangs well below it, and the swing grows from
    // paws to chest to feet. Measured in cell units from actual pixels.
    func contacts(_ rig: CharacterRig, scale: Double) -> [String: Any] {
        var card = Int.max, gold = Int.max, samples = 0
        var left: [[Double]] = [], right: [[Double]] = [], drop = Double.infinity
        var sway: [String: [Double]] = [:]
        for (name, clip) in rig.clips where name.hasPrefix("stage-hang") || name == "stage-wait" {
            let seated = name == "stage-wait"
            for pose in clip.frames {
                autoreleasepool {
                    let image = rig.draw(pose, cell: clip.size, scale: scale)!
                    let bytes = image.dataProvider!.data! as Data
                    let sx = Double(image.width) / clip.size.width, sy = Double(image.height) / clip.size.height
                    bytes.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
                        func at(_ x: Int, _ y: Int) -> Int { y * image.bytesPerRow + x * 4 }
                        if seated {
                            for y in 0..<image.height {
                                for x in 0..<image.width {
                                    let i = at(x, y)
                                    if p[i] > 240 && p[i+1] > 165 && p[i+1] < 205 && p[i+2] < 105 { gold = min(gold, x) }
                                    if p[i+3] > 16 { card = min(card, x) }
                                }
                            }
                            return
                        }
                        samples += 1
                        // Cream above and below the line, or nothing if this paw is working.
                        func paw(_ lo: Double, _ hi: Double) -> [Double]? {
                            var top = Int.max, bottom = -1
                            for y in 0..<Int((clip.seat.y + 14) * sy) {
                                for x in Int(lo * sx)..<Int(hi * sx) {
                                    let i = at(x, y)
                                    if p[i] > 220 && p[i+1] > 208 && p[i+2] > 180 { top = min(top, y); bottom = max(bottom, y) }
                                }
                            }
                            return bottom < 0 ? nil : [clip.seat.y - Double(top) / sy, Double(bottom + 1) / sy - clip.seat.y]
                        }
                        if let hold = paw(46, 62) { left.append(hold) }
                        if ["stage-hang", "stage-hang-look", "stage-hang-look-down", "stage-hang-look-right"].contains(name),
                           let hold = paw(130, 146) { right.append(hold) }
                        var low = 0
                        for y in 0..<image.height { for x in 0..<image.width where p[at(x, y) + 3] > 127 { low = y } }
                        drop = min(drop, Double(low) / sy - clip.seat.y)
                        if name == "stage-hang" {
                            // Centers of ink at the paws, the chest and the bottom 12 units.
                            let feet = Double(low) / sy
                            for (part, a, b) in [("paws", clip.seat.y - 8, clip.seat.y), ("chest", 128.0, 138.0), ("feet", feet - 12, feet)] {
                                var sum = 0.0, count = 0.0
                                for y in Int(a * sy)..<Int(b * sy) { for x in 0..<image.width where p[at(x, y) + 3] > 127 {
                                    sum += Double(x) / sx; count += 1
                                }}
                                sway[part, default: []].append(count == 0 ? .nan : sum / count)
                            }
                        }
                    }
                }
            }
        }
        return ["scale": scale, "hangKeys": samples, "left": left, "right": right, "drop": drop,
                "sway": sway.mapValues { $0.max()! - $0.min()! }, "cardMargin": gold, "seatedMargin": card]
    }

    func inspect(_ rig: CharacterRig) throws {
        let names = rig.clips.keys.sorted()
        let width = 8 * 192, height = names.count * 132
        let page = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        var clipped: [String] = [], keys = 0, distinct: [String: Int] = [:], islands: [String] = []
        // Four-neighbor alpha components. Ignore single-pixel antialias flecks.
        // A flying prop is allowed to leave the body, a paw is not.
        func disconnected(_ image: CGImage, _ data: Data) -> Bool {
            let stride = image.width + 2
            var mask = [UInt8](repeating: 0, count: stride * (image.height + 2))
            data.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
                for y in 0..<image.height { for x in 0..<image.width where p[y * image.bytesPerRow + 4*x + 3] > 16 {
                    mask[(y+1)*stride+x+1] = 1
                }}
            }
            var count = 0, stack = [Int]()
            let steps = [-stride,-1,1,stride]
            for start in mask.indices where mask[start] != 0 {
                var area = 0
                stack.append(start); mask[start] = 0
                while let pixel = stack.popLast() {
                    area += 1
                    for step in steps where mask[pixel+step] != 0 {
                        mask[pixel+step] = 0; stack.append(pixel+step)
                    }
                }
                if area >= 16 { count += 1 }
            }
            return count != 1
        }
        for (row,name) in names.enumerated() {
            let clip = rig.clip(name)
            var prints = Set<Data>()
            for (j,pose) in clip.frames.enumerated() {
                let image = rig.draw(pose, cell: clip.size, scale: 2)!
                let bytes = image.dataProvider!.data! as Data
                let w = image.width, h = image.height
                var visible = 0, edge = false
                bytes.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
                    for y in 0..<h { for x in 0..<w where p[y * image.bytesPerRow + x * 4 + 3] != 0 {
                        visible += 1
                        if x == 0 || x == w-1 || y == 0 || y == h-1 { edge = true }
                    }}
                }
                if edge || visible < 50 { clipped.append(name + "/" + pose) }
                if disconnected(image,bytes) { islands.append(pose) }
                prints.insert(Data(SHA256.hash(data: bytes))); keys += 1
                let box = CGRect(x: j*192,y: height-(row+1)*132,width: 192,height: 132)
                page.setFillColor(CGColor(gray: (row+j)%2 == 0 ? 0.97 : 0.15,alpha: 1)); page.fill(box)
                let size = clip.size.applying(CGAffineTransform(scaleX: 0.6,y: 0.6))
                page.draw(image,in:CGRect(x:box.midX-size.width/2,y:box.minY+4,width:size.width,height:size.height))
            }
            distinct[name] = prints.count
            if let output = input["output"] as? String, name.range(of: "^[a-zA-Z0-9_-]{1,64}$", options: .regularExpression) != nil {
                for (size,scale) in [("small",1.0),("medium",2.0),("stage",630.0/184)] {
                    autoreleasepool {
                        let frames = rig.frames(clip.frames.indices.map { (name,$0,scale) })!
                        let w = frames[0].width, h = frames[0].height
                        let strip = CGContext(data: nil, width: w * frames.count, height: h * 2, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                        for (j,frame) in frames.enumerated() {
                            for row in 0...1 {
                                let box = CGRect(x: w*j,y: row*h,width: w,height: h)
                                strip.setFillColor(CGColor(gray: row == 0 ? 0.13 : 0.97, alpha: 1))
                                strip.fill(box); strip.draw(frame,in:box)
                            }
                        }
                        let url = URL(fileURLWithPath: output).appendingPathComponent(name + "-" + size + ".png")
                        guard let writer = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else { exit(69) }
                        CGImageDestinationAddImage(writer,strip.makeImage()!,nil)
                        guard CGImageDestinationFinalize(writer) else { exit(69) }
                    }
                }
            }
        }
        try report(["keys":keys,"clipped":clipped,"states":names,"distinct":distinct,"islands":islands])
        if ProcessInfo.processInfo.environment["RIG_SHEET"] == "1" {
            let data = NSMutableData()
            let out = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
            CGImageDestinationAddImage(out, page.makeImage()!, nil)
            guard CGImageDestinationFinalize(out) else { exit(69) }
            try report(["sheet":data.base64EncodedString()])
        }
    }
}
