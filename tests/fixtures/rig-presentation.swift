// Detached host adapted from the charm4b review. Named sections are filled
// with production source at compile time. No AppKit window is constructed.
extension RigTrackRenderer {
    static func hold() { openings.suspend(); queue.suspend() }
    static func resume() { openings.resume(); queue.resume(); openings.sync {}; queue.sync {} }
}
final class FakePanel: HandPanelSurface {
    var isVisible = false, refuse = false, ignoresMouseEvents = true
    var mode = NSWindow.SharingType.readOnly
    var sharingType: NSWindow.SharingType { get { mode } set { if !refuse { mode = newValue } } }
    var fronts = 0
    func orderOut(_ sender:Any?) { isVisible = false }
    func orderFrontRegardless() { fronts += 1; print("front",HandPanelPolicy(self).captureName); isVisible = true }
}
final class Owner {
    let pauseOverlay = PauseOverlay()
    struct PauseOverlay { func hide(owner:AnyObject?) {} }
    var capture = "hidden", captureHeld = false; var badgeDrag = Drag(); struct Drag { var active = false } }
final class ReviewHost {
    var stage = StageRuntime(), runtime = PerchRuntime(), loaded: SpriteCharacter?
    var panel: FakePanel? = FakePanel(), host: Owner? = Owner()
    var stageLocked = false, stageSleeping = false, now = 0.0
    struct Call { func isActive(_ t:Double) -> Bool { false } }
    let stageCall = Call(), rigRenderer = RigTrackRenderer()
    let stageSlot = StageSlot(root: ProcessInfo.processInfo.environment["SLEIGHT_CURSOR_STAGE_ROOT"]! + "/slot")
    var seen: StageDraw? { presented?.draw }
    var paints = 0, unsafe = 0, starts = 0, receipts = 0
    var trackPrior: PerchCell?
    var lastImage: CGImage?
    func closeBubble() {}
    func hideLegacyCall() { fatalError() }
    func release() { rigRenderer.cancel(); panel?.isVisible = false; presented = nil; stageSlot.release() }
    func takeDown() { print("down"); release() }
    func decision(_ a:String, seq:Int, hide:String? = nil) { if a == "installed" { receipts += 1 } }
    // USE admission
    func performStage(_ effects:[StageEffect]) {
        // USE recheck
        for effect in effects {
            switch effect {
            case let .draw(draw):
                starts += 1
                // USE request
            case let .hide(reason,_): print("hide",reason); release()
            case .park: rigRenderer.park()
            case .reseat: fatalError()
            }
        }
        // USE release
    }
    // USE published
    // USE guards
    // USE install
        let panel = self.panel!, layer = CALayer()
        // USE policy
        CATransaction.begin()
        // USE opening
        trackPrior = /* TRACK PRIOR */
        lastImage = opening
        paints += 1
        if !HandPanelPolicy(panel).stageSafe(for:host!.capture) { unsafe += 1 }
        print("commit",HandPanelPolicy(panel).captureName, "wasVisible",panel.isVisible)
        // USE commit
    }
    func drain() {
        let until = Date(timeIntervalSinceNow: 2)
        while rigRenderer.starting && Date() < until { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.001)) }
        precondition(!rigRenderer.starting)
    }
    func step(_ effects:[StageEffect], stall:Bool) {
        if stall { RigTrackRenderer.hold() }
        performStage(effects); drain()
        if stall { RigTrackRenderer.resume() }
    }
}
func exercise(_ c: SpriteCharacter, _ runtime:StageRuntime, _ plan:StageDraw) {
    var failures = [String]()
    func check(_ pass:Bool, _ label:String) { if !pass { failures.append(label) } }
    if c.frame.id=="hal" {
        let rig=c.frame.rig!, ev=runtime.event!, w=plan.seat.world
        for mode in ["cancel","miss","show"] {
            let h=ReviewHost(); h.stage=runtime; h.loaded=c
            h.step([.draw(plan)],stall:false)
            h.now = 2.3
            let typing=PerchEvent(state:"type",pid:ev.pid,window:ev.window,at:ev.at,ok:false,drop:nil,end:nil)
            let b=h.stage.receive(typing,seq:plan.seq+1,rect:runtime.aimRect,now:2.3,world:w,reduced:false)
            if mode=="cancel" { RigTrackRenderer.hold(); h.performStage(b) }
            else { h.step(b,stall:mode=="miss") }
            let at=mode=="cancel" ? 2.305 : 2.35
            h.now = at
            let visible=h.seen!.pose.cell(at:mode=="show" ? 0.05 : at)!
            let next=h.stage.receive(ev,seq:plan.seq+2,rect:runtime.aimRect,now:at,world:w,reduced:false)
            if mode=="cancel" { h.performStage(next); RigTrackRenderer.resume(); h.drain() }
            else { h.step(next,stall:false) }
            let d=h.seen!, p=d.pose, actual=d.art?.previousRigCell
            let expected=rig.openingImage(p.cells,end:p.idleCycle ?? p.duration,prior:visible,reduced:false)!
            let same=(expected.dataProvider!.data! as Data)==(h.lastImage!.dataProvider!.data! as Data)
            let fade=rig.entrance(p.cells+[p.cells.last!],times:p.cells.map{$0.time}+[p.idleCycle ?? p.duration],prior:actual,reduced:false)
            print("Hal",mode,"paints",h.paints,"visible",visible.state,"used",actual?.state ?? "-",p.cells.first!.state,"fade",fade?.parts ?? [],"matches",same)
            precondition(h.paints==(mode=="show" ? 3 : 2))
            check(h.trackPrior == visible && actual == visible,"track and opening predecessor "+mode)
            if mode=="show" { precondition(same) }
            else { check(same,"Hal tool "+mode) }
        }
        print("failures",failures)
        if !failures.isEmpty { exit(1) }
        return
    }
    // Restore before the next poll. Keep the original locked drag as the
    // control, and also exercise release without dragging the badge.
    for mode in ["keptLock", "uncontested", "contested", "releaseContested", "yielding"] {
        let h = ReviewHost(), b = ReviewHost()
        h.stage = runtime; h.loaded = c; b.stage = runtime; b.loaded = c
        var w = plan.seat.world
        w.displayID = "1"; w.stageAvailable = h.stageAdmission(w)
        precondition(w.stageAvailable)
        h.step([.draw(plan)], stall: false)
        h.now = 2.3
        h.step(h.stage.setPaused(true, now: h.now, world: w, reduced: false), stall: false)
        precondition(h.panel!.isVisible && h.presented?.large == true && h.stageSlot.display == "1" && h.stage.paused)
        let targets = h.stage.activeTargets, references = h.stage.requiredReferences
        precondition(!targets.isEmpty && !references.isEmpty)
        if mode == "releaseContested" {
            h.release()
        } else {
            let perch = h, panel: FakePanel? = nil
            // USE cancelBadge
            // USE hideBadge
            if mode == "keptLock" { perch.presented = nil }
            else {
                // USE unlockBadge
            }
        }
        precondition(!h.panel!.isVisible && h.presented == nil && (h.stageSlot.display == nil) == (mode != "keptLock"))
        h.now = 11.3; w.inputAge = mode == "yielding" ? 0.1 : 9
        let contested = mode == "contested" || mode == "releaseContested"
        if contested || mode == "keptLock" {
            b.now = 11.2; w.stageAvailable = b.stageAdmission(w)
            precondition(w.stageAvailable == contested)
            if w.stageAvailable {
                let ev = runtime.event!
                let aim = PerchEvent(state: "aim", pid: ev.pid, window: ev.window, at: CGPoint(x: 990, y: 140),
                                     ok: false, drop: nil, end: nil)
                b.step(b.stage.receive(aim, seq: plan.seq + 1, rect: CGRect(x: 960, y: 125, width: 60, height: 30),
                                       now: b.now, world: w, reduced: false), stall: false)
                precondition(b.panel!.isVisible && b.presented?.large == true && b.stageSlot.display == "1")
            }
        }
        w.stageAvailable = h.stageAdmission(w)
        precondition(w.stageAvailable == (mode == "keptLock" || mode == "uncontested"))
        let paints = h.paints, receipts = h.receipts
        if !w.stageAvailable {
            var quarter = h.stage
            quarter.seat?.rung = "three-quarter"
            let effects = quarter.setPaused(true, now: h.now, world: w, reduced: false)
            if case .hide("stage-slot", 0)? = effects.first {} else { failures.append("three-quarter " + mode) }
        }
        h.step(h.stage.setPaused(true, now: h.now, world: w, reduced: false), stall: false)
        let next = h.stage.nextWake(h.now)!
        print("restore", mode, "admitted", w.stageAvailable, "visible", h.panel!.isVisible,
              "large", h.presented?.large as Any, "slot", h.stageSlot.display ?? "-",
              "second visible", b.panel!.isVisible, "second slot", b.stageSlot.display ?? "-", "wake", next.at)
        check(h.stage.paused && h.stage.activeTargets == targets && h.stage.requiredReferences == references,
              "pause and obligations " + mode)
        check(!h.panel!.isVisible || h.presented?.large != true || h.stageSlot.display == "1", "large requires lock " + mode)
        if w.stageAvailable {
            check(h.presented?.large == true && h.panel!.isVisible && h.receipts == receipts + 1, "restore " + mode)
        } else {
            check(!h.panel!.isVisible && h.presented == nil && h.paints == paints && h.receipts == receipts &&
                  h.stage.hiddenReason == "stage-slot" && h.stageSlot.display == nil, "denial " + mode)
        }
        w.inputAge += next.at - h.now; h.now = next.at; w.stageAvailable = h.stageAdmission(w)
        h.step(h.stage.observe(next.at, world: w, reduced: false), stall: false)
        check(h.stage.paused && (h.presented?.large != true || h.stageSlot.display == "1"), "after wake " + mode)
        if contested { check(b.panel!.isVisible && b.stageSlot.display == "1", "competitor " + mode) }
        b.release(); h.release()
    }
    weak var abandoned: CharacterRig?
    weak var abandonedLayer: CALayer?
    let renderer = RigTrackRenderer()
    for track in [false,true] {
        RigTrackRenderer.hold()
        autoreleasepool {
            let data = try! Data(contentsOf:URL(fileURLWithPath:ProcessInfo.processInfo.environment["SLEIGHT_BUILTIN_CHARACTERS"]! + "/rigs/mo.json"))
            let rig = try! CharacterRig(data,id:"mo"), layer = CALayer()
            abandoned = rig; abandonedLayer = layer
            let samples = rig.clip("stage-run").frames.indices.map { ("stage-run",Int($0),3.0) }
            _ = rig.frames(samples)
            if track {
                renderer.render(rig,cells:plan.pose.cells,times:plan.pose.cells.map { $0.time },prior:nil,
                                backingScale:2,reduced:false) { _,_ in layer.contents = nil; fatalError() }
            } else {
                renderer.start(rig,plan:plan.pose,prior:nil,expired:{ fatalError() }) { bitmap,_ in layer.contents = bitmap; fatalError() }
            }
            renderer.cancel()
        }
        print("queued after cancel rig alive",abandoned != nil,"layer alive",abandonedLayer != nil,"hot bytes",abandoned?.reviewBytes ?? 0)
        check(abandoned == nil,track ? "abandoned track retains rig" : "abandoned opening retains rig")
        precondition(abandonedLayer == nil)
        RigTrackRenderer.resume()
        print("after drain rig alive",abandoned != nil)
        precondition(abandoned == nil)
    }
    print("initial",plan.seat.box,plan.seat.rung,plan.pose.kind,plan.art!.source)
    for visible in [false,true] {
        for refuse in [false,true] {
            let h=ReviewHost(); h.stage=runtime; h.loaded=c; h.host!.capture="visible"
            h.panel!.isVisible=visible; h.panel!.refuse=refuse
            RigTrackRenderer.hold(); h.performStage([.draw(plan)])
            h.host!.capture="hidden"; h.panel!.sharingType = NSWindow.SharingType.none
            RigTrackRenderer.resume(); h.drain()
            print("policy",visible,refuse,"unsafe",h.unsafe,"visible",h.panel!.isVisible)
            precondition(h.receipts == h.paints)
            if refuse { check(h.unsafe == 0 && h.paints == 0 && h.panel!.fronts == 0 && !h.panel!.isVisible,"unsafe publish visible=\(visible)") }
            else { precondition(h.unsafe == 0 && h.paints == 1 && h.panel!.isVisible) }
        }
    }
    for refuse in [false, true] {
        let h=ReviewHost(); h.stage=runtime; h.loaded=c; h.host!.capture="visible"
        h.step([.draw(plan)],stall:false)
        h.panel!.refuse=refuse
        h.host!.capture="hidden"
        h.panel!.sharingType=NSWindow.SharingType.none
        h.verifyPanelCapture("hidden")
        check(h.panel!.isVisible == !refuse && h.receipts == 1, "parked menu update")
        if !refuse { precondition(h.seen!.panelPolicy.stageSafe) }
    }
    for test in ["yield","pointer","during","front","frontOK","paused","first","normal"] {
        print("case",test)
        let h=ReviewHost(); h.stage=runtime; h.loaded=c
        var w=plan.seat.world; w.displayID="1"; w.stageAvailable=h.stageAdmission(w)
        h.step([.draw(plan)],stall:test=="first")
        var t=0.0
        func advance(_ end:Double, stall:Bool) {
            while let wake=h.stage.nextWake(t), wake.at <= end {
                t=wake.at; h.now=t
                if t > 2.3 && !["first","paused"].contains(test) { w.inputAge=t-2.3 }
                w.stageAvailable=h.stageAdmission(w)
                let effects=h.stage.observe(t,world:w,reduced:false)
                h.step(effects,stall:stall)
                if !effects.isEmpty { print("wake",t,wake.source,"starts",h.starts,h.stage.seat?.rung ?? "-",h.stage.draw?.pose.kind ?? "-") }
            }
            t=end; h.now=t
        }
        if test=="first" {
            precondition(h.paints == 0 && !h.panel!.isVisible && h.stageSlot.display == nil)
            advance(h.stage.nextWake(0)!.at,stall:false)
            check(h.starts==2 && h.paints==1 && h.panel!.isVisible, "first poll")
            advance(10,stall:false)
        }
        else {
            advance(2.3,stall:false)
            guard let old=h.seen else { fatalError() }
            print("settled",old.seat.box,old.seat.rung,old.art!.source)
            if test=="pointer" { w.pointer=CGPoint(x:old.seat.box.midX,y:old.seat.box.midY) }
            if test.hasPrefix("front") {
                let front=CGRect(x:0,y:390,width:320,height:338)
                w.person=front; w.base.above=[front]
                let k=StageWindowKey(pid:99,window:77)
                w.windows?[k]=front; w.orderedWindows.insert(k,at:0)
            }
            if test != "paused" { w.inputAge=0; w.pointerAway=0 }
            w.stageAvailable=h.stageAdmission(w)
            if test == "during" {
                // The requested small pose stays safe. A pointer update
                // under the old large pose must work even without a redraw.
                RigTrackRenderer.hold()
                h.performStage(h.stage.observe(t,world:w,reduced:true))
                precondition(h.rigRenderer.starting && h.panel!.isVisible && h.stage.seat?.rung == "small")
                w.pointer=CGPoint(x:old.seat.box.minX+10,y:old.seat.box.midY)
                let poll=h.stage.observe(t+0.005,world:w,reduced:true)
                precondition(poll.isEmpty)
                h.performStage(poll)
                check(!h.panel!.isVisible && h.seen == nil, "pointer during preparation")
                h.drain()
                RigTrackRenderer.resume()
                h.release()
                continue
            }
            let effects=test=="paused" ? h.stage.setPaused(true,now:t,world:w,reduced:false) : h.stage.observe(t,world:w,reduced:false)
            let stall = !["normal","frontOK"].contains(test)
            if test == "front" {
                RigTrackRenderer.hold()
                h.performStage(effects)
                check(!h.panel!.isVisible && h.stageSlot.display == nil, "front while preparing")
                h.drain()
                RigTrackRenderer.resume()
                check(h.paints == 1 && !h.panel!.isVisible, "expired front")
            } else { h.step(effects,stall:stall) }
            if test == "yield" {
                let other=StageSlot(root:h.stageSlot.root)
                check(h.stageSlot.display != nil && h.seen?.seat.rung == "stage" && !other.claim("1"), "visible lock")
            }
            print("request",h.stage.draw?.pose.kind ?? "-",h.stage.seat?.rung ?? "-",h.stage.seat?.box ?? .null,"miss",h.rigRenderer.missed)
            advance(3.3,stall:stall)
            print("worker available",h.starts)
            advance(test=="paused" ? 32 : 9.9,stall:false)
        }
        print("end",test,t,h.starts,h.paints,"planner",h.stage.seat?.rung ?? "-",h.stage.shown,"panel",h.seen?.seat.rung ?? "-",h.panel!.isVisible,"slot",h.stageSlot.display ?? "-","miss",h.rigRenderer.missed)
        if test.hasPrefix("front") {
            let pixels=h.seen?.darkPixels(c.frame.rig!,elapsed:t - (h.presented?.began ?? 0),region:w.person!,mask:.zero) ?? 0
            print("front dark pixels",pixels)
            if test=="frontOK" { precondition(pixels==0 && h.seen?.seat.rung=="small") }
            else { check(pixels==0 && h.seen?.seat.rung=="small" && h.panel!.isVisible,"old art over person") }
        }
        if test=="pointer" { check(!h.panel!.isVisible && h.stageSlot.display == nil, "covered pointer") }
        if test=="normal" { precondition(h.seen?.seat.rung=="small" && h.stageSlot.display == nil) }
        if test=="yield" || test=="front" {
            let other=StageSlot(root:h.stageSlot.root)
            check(h.seen?.seat.rung=="small" && h.stageSlot.display == nil && other.claim("1"),"missed fold and slot")
            other.release()
        }
        if test=="first" {
            check(h.panel!.isVisible,"no retry on first draw")
            h.step(h.stage.receive(runtime.event!,seq:plan.seq+1,rect:runtime.aimRect,now:t,world:w,reduced:false),stall:false)
            print("fresh aim",h.panel!.isVisible,h.rigRenderer.missed)
            precondition(h.panel!.isVisible && !h.rigRenderer.missed)
        }
        h.release()
    }
    print("failures",failures)
    if !failures.isEmpty { exit(1) }
}
extension CharacterRig { var reviewBytes: Int { bytes } }
