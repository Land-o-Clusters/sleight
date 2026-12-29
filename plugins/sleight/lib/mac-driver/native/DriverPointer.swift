// Pointer input for sleight.driver/1. Behavior follows sleight's drag.js window-local
// pid posting. No engine or agent-desktop implementation is used here.
import Foundation
import AppKit
import CoreGraphics
import Darwin

struct DriverPickerClosed: Error {}

struct DriverPointerFault: Error {
    let code: String
    let message: String
    var delivery = "not-sent"
    var cleanup = "not-needed"
    var personTookOver = false
    var unhealthy = false
    var reason: String? = nil
    var pointerRefusal: String? = nil
    var targetRole: String? = nil
    var coordinateHit: [String: Any]? = nil
    var pointerAdvice: [String: Any]? = nil
#if !SLEIGHT_POINTER_STANDALONE
    var refusalOrigin: DriverFault? = nil
#endif

    var json: [String: Any] {
        var value: [String: Any] = ["code": code, "message": message, "unhealthy": unhealthy, "delivery": delivery,
         "retry": delivery == "not-sent" ? "safe" : "read-first",
         "personTookOver": personTookOver, "settled": false, "buttonCleanup": cleanup]
        if let reason = reason { value["reason"] = reason }
        if let pointerRefusal = pointerRefusal { value["pointerRefusal"] = pointerRefusal }
        if delivery == "not-sent", let targetRole = targetRole { value["targetRole"] = targetRole }
        if delivery == "not-sent", let coordinateHit = coordinateHit { value["coordinateHit"] = coordinateHit }
        if let pointerAdvice = pointerAdvice { value["pointerAdvice"] = pointerAdvice }
        if code == "ACTION_UNSUPPORTED" && delivery == "not-sent" { value["clipboard"] = "untouched" }
        return value
    }
}

struct DriverPointerWindow {
    let pid: pid_t
    let windowID: UInt32
    let bounds: CGRect
    let json: [String: Any]
}

struct DriverPointerGeometry {
    let bounds: CGRect
    let pixelWidth: Double
    let pixelHeight: Double
}

// RT2 supplies these closures from the bound window and retained read. RT6 supplies
// the person check inside checkBeforePost. None has a permissive default.
struct DriverPointerContext {
    let window: DriverPointerWindow
    let geometry: DriverPointerGeometry?
    let validateRead: () throws -> Void
    let resolveElement: (Any) throws -> CGRect
    let checkBeforePost: () throws -> Void
    let checkReleaseIdentity: () throws -> Void
    let remaining: () -> Double
    let wait: (Double) throws -> Void
    let admitInput: () throws -> Void
    var actionPlan: (([DriverPointerStep]) -> Void)? = nil
    var checkCoordinate: ((CGPoint, () throws -> Void) throws -> Void)? = nil
    var checkRevealedHit: ((CGPoint) throws -> Void)? = nil
    var prepareClickWitness: (() -> Void)? = nil
    var checkClickDown: ((CGPoint, () throws -> Void) throws -> Void)? = nil
    var dispatch: (((() throws -> Void)?, (() throws -> Void)?, () throws -> Void) throws -> Void)? = nil
    var clearRelease: (() -> Void)? = nil
    var unwindRelease: (((() throws -> Void)) throws -> Void)? = nil
    var checkDrag: ((CGPoint, CGPoint) throws -> Void)? = nil
    var scrollElement: ((DriverPointerSink) throws -> [String: Any])? = nil
    var scrollPoint: ((CGRect) -> CGPoint)? = nil
    var visibleDrag: (() throws -> DriverVisibleDrag?)? = nil
    var beforeDragUp: (() -> Void)? = nil
    var checkCheckoutLink: (() throws -> Void)? = nil
    var dragReceipt: (() -> [String: Any]?)? = nil
    var beginUnit: (() throws -> Void)? = nil
    var endUnit: (() -> Void)? = nil
    var personEpoch: () -> UInt64 = { 0 }
    var commandClick = false; var recordCompletedClick: (([DriverPointerStep]) -> Void)?
    // ggconvB: the binding every gated post of this plan carries.
    var gateTarget: (([DriverPointerStep]) -> DriverPointerGateTarget)? = nil
    // Tells dispatch the next post is a button up (Astra r2 #1).
    var markUp: ((Bool) -> Void)? = nil
}

struct DriverPointerEvent {
    let type: CGEventType
    let point: CGPoint                    // global top-left points
    var button: CGMouseButton = .left
    var clickCount: Int64 = 1
    var wheelX: Int32 = 0
    var wheelY: Int32 = 0
    var command = false
}

struct DriverPointerStep {
    let event: DriverPointerEvent
    var release: DriverPointerEvent? = nil // prepared before any input
    var delay: Double = 0
}

struct DriverPointerClickPlan {
    let steps: [DriverPointerStep]
    let prepared: DriverPointerPrepared
    let personEpoch: UInt64
    let checkPostLatch: () throws -> Void
    let stopRequested: () -> Bool
}

struct DriverVisibleDrag {
    let starts: [CGPoint]
    let end: CGPoint
    let startFrame: CGRect
    let endFrame: CGRect
    let check: (CGPoint, CGPoint) throws -> Void
    let refused: () -> DriverPointerFault
}

protocol DriverPointerPrepared {
    func validate(_ index: Int) throws
    func send(_ index: Int) throws
    func release(_ index: Int) throws
}

extension DriverPointerPrepared {
    func validate(_ index: Int) throws {}
    // ggconvB: a recording fixture that names only the legacy post(_:) has no
    // effect edge. The production Prepared sends through DriverGate.
    func send(_ index: Int) throws {
        throw DriverPointer.fault("POINTER_UNAVAILABLE", "This pointer sink has no gate edge.")
    }
}

protocol DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared
}

extension DriverPointerSink {
    // Recording fixtures ignore the binding. The production sink requires it.
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        try prepare(steps, window: window)
    }
}

// What the route bound a pointer plan to. The gate checks every post against
// this binding and its own live reads. Value, not authority: a target never
// widens what the gate admits.
struct DriverPointerGateTarget {
    var operation: String = ""
#if !SLEIGHT_POINTER_STANDALONE
    enum Binding {
        case row(DriverElement, readID: Int)            // number, exact id or label from the retained read
        case menuView(DriverNode, UInt32)
        case focusForTyping(DriverElement)
        case capture(readID: Int, hit: DriverNode?)     // a screenshot point, its delivered map and witness hit
        case scroller(DriverNode, target: DriverElement, readID: Int) // M4: wheel over the target's own scroller
        case unbound
    }
    var request: DriverRequest? = nil
    var menuNumber: UInt32?
    var start: Binding = .unbound
    var end: Binding? = nil                             // a drag destination
    var webRows = false
    var root: DriverNode? = nil
    var processStart: String? = nil
#endif
    static var unbound: DriverPointerGateTarget { DriverPointerGateTarget() }
}

enum DriverPointer {
    static let methods = ["click", "doubleClick", "rightClick", "scroll", "drag"]
    static let dragSteps = 25
    // Below 8 display points a posted drag can activate its source as a click.
    static let minimumDragTravel: CGFloat = 8

    static func fault(_ code: String, _ message: String) -> DriverPointerFault {
        DriverPointerFault(code: code, message: message)
    }

    static func incompleteAncestry() -> DriverPointerFault {
        DriverPointerFault(code: "ACTION_UNSUPPORTED",
            message: "The target's accessibility tree is incomplete. Try another element from a read or a keyboard route.",
            pointerRefusal: "incomplete-ancestry")
    }

    static func number(_ value: Any?) -> Double? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              n.doubleValue.isFinite else { return nil }
        return n.doubleValue
    }

    static func validRect(_ rect: CGRect) -> Bool {
        [rect.origin.x, rect.origin.y, rect.width, rect.height, rect.maxX, rect.maxY].allSatisfy { $0.isFinite }
            && rect.size.width > 0 && rect.size.height > 0
    }

    static func contains(_ rect: CGRect, _ point: CGPoint) -> Bool {
        point.x.isFinite && point.y.isFinite && point.x >= rect.minX && point.y >= rect.minY
            && point.x < rect.maxX && point.y < rect.maxY
    }

    static func validateTarget(_ value: Any) throws {
        if let pair = value as? [Any], pair.count == 2,
           number(pair[0]) != nil, number(pair[1]) != nil { return }
        if let n = number(value), n >= 0, n <= 9_007_199_254_740_991, n.rounded() == n { return }
        if let object = value as? [String: Any], object.count == 1,
           driverFocusedTarget(object) { return }
        if let object = value as? [String: Any], object.count == 1,
           let key = object.keys.first, ["id", "label"].contains(key),
           let text = object[key] as? String, !text.isEmpty, text.utf16.count <= 16_384 { return }
        throw fault("INVALID_PARAMS", "Expected an element number, exact id or label, or a two-number point.")
    }

    static func targetPoint(_ value: Any, context: DriverPointerContext,
                            didResolveFrame: ((CGRect) -> Void)? = nil) throws -> CGPoint {
        let bounds = context.window.bounds
        if let pair = value as? [Any] {
            guard let geometry = context.geometry, validRect(geometry.bounds),
                  geometry.pixelWidth.isFinite, geometry.pixelHeight.isFinite,
                  geometry.pixelWidth > 0, geometry.pixelHeight > 0 else {
                throw fault("CAPTURE_GEOMETRY_REQUIRED", "Read a screenshot of the current window before using a point.")
            }
            let sx = geometry.pixelWidth / geometry.bounds.width, sy = geometry.pixelHeight / geometry.bounds.height
            let x = number(pair[0])!, y = number(pair[1])!
            let point = CGPoint(x: bounds.minX + x / sx, y: bounds.minY + y / sy)
            guard x >= 0, y >= 0, x < geometry.pixelWidth, y < geometry.pixelHeight, contains(bounds, point) else {
                throw fault("POINT_OUTSIDE_WINDOW", "The point is outside the window screenshot.")
            }
            try context.checkCoordinate?(point, {})
            return point
        }
        let frame = try context.resolveElement(value)
        guard validRect(frame) else { throw fault("ELEMENT_UNAVAILABLE", "The element has no usable frame.") }
        let point = context.scrollPoint?(frame) ?? CGPoint(x: frame.midX, y: frame.midY)
        didResolveFrame?(frame)
        return point
    }

    static func arguments(method: String, args: [Any]) throws
        -> (button: CGMouseButton, count: Int64, direction: String?, amount: Double, pages: Bool) {
        guard methods.contains(method) else { throw fault("METHOD_NOT_FOUND", "Unknown pointer method.") }
        var button: CGMouseButton = .left
        var count: Int64 = method == "doubleClick" ? 2 : 1
        var scrollDirection: String?
        var amount: Double = 0
        var isPages = false
        switch method {
        case "click":
            guard args.count == 1 || args.count == 2 else { throw fault("INVALID_PARAMS", "click takes a target and optional options.") }
            if args.count == 2 {
                guard let options = args[1] as? [String: Any], Set(options.keys).isSubset(of: ["mouseButton", "clickCount"]) else {
                    throw fault("INVALID_PARAMS", "Unknown click options.")
                }
                if let value = options["mouseButton"] {
                    guard let name = value as? String, ["left", "right", "middle"].contains(name) else {
                        throw fault("INVALID_PARAMS", "Unknown mouse button.")
                    }
                    button = name == "right" ? .right : name == "middle" ? .center : .left
                }
                if let value = options["clickCount"] {
                    guard let n = number(value), (1...3).contains(n), n.rounded() == n else {
                        throw fault("INVALID_PARAMS", "clickCount must be 1, 2 or 3.")
                    }
                    count = Int64(n)
                }
            }
        case "doubleClick", "rightClick":
            guard args.count == 1 else { throw fault("INVALID_PARAMS", "Expected one pointer target.") }
            if method == "rightClick" { button = .right }
        case "drag":
            if args.count != 2 {
                guard args.count == 3, let option = args[2] as? [String: Any], option.count == 1,
                      let flag = option["reorder"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue
                else { throw fault("INVALID_PARAMS", "Use two targets and optionally {reorder:true}.") }
            }
            try validateTarget(args[1])
        case "scroll":
            guard args.count == 3, let direction = args[1] as? String,
                  ["up", "down", "left", "right"].contains(direction) else {
                throw fault("INVALID_PARAMS", "scroll takes a target, direction and positive pages or pixels.")
            }
            scrollDirection = direction
            if let pixels = args[2] as? [String: Any], Set(pixels.keys) == ["pixels"],
               let n = number(pixels["pixels"]), n > 0, n <= 100_000 {
                // pixels means display points, matching App.scroll's distance unit.
                amount = n
            } else if let pages = number(args[2]), pages > 0, pages <= 100 {
                amount = pages; isPages = true
            } else { throw fault("INVALID_PARAMS", "Scroll distance must be positive and bounded.") }
        default: break
        }
        try validateTarget(args[0])
        return (button, count, scrollDirection, amount, isPages)
    }

    static func plan(method: String, args: [Any], context: DriverPointerContext) throws -> [DriverPointerStep] {
        let parsed = try arguments(method: method, args: args)
        guard context.window.pid > 0, context.window.windowID > 0, validRect(context.window.bounds) else {
            throw fault("IDENTITY_UNVERIFIED", "A verified window and process are required.")
        }
        let button = parsed.button, count = parsed.count
        if let direction = parsed.direction {
            _ = try wheelStep(.zero, direction: direction, amount: parsed.amount, pages: parsed.pages, bounds: context.window.bounds)
        }
        try context.validateRead()
        let start = try targetPoint(args[0], context: context)
        if let direction = parsed.direction {
            return [try wheelStep(start, direction: direction, amount: parsed.amount, pages: parsed.pages, bounds: context.window.bounds)]
        }
        let down: CGEventType = button == .right ? .rightMouseDown : button == .center ? .otherMouseDown : .leftMouseDown
        let up: CGEventType = button == .right ? .rightMouseUp : button == .center ? .otherMouseUp : .leftMouseUp
        if method == "drag" {
            // A numbered row can lie partly behind a toolbar. Check its actual center just like a point.
            if args.count == 3, !(args[0] is [Any]) { try context.checkCoordinate?(start, {}) }
            let end = try targetPoint(args[1], context: context)
            if args.count == 3, !(args[1] is [Any]) { try context.checkCoordinate?(end, {}) }
            try context.checkDrag?(start, end)
            return makeDragSteps(start, end, leadingMove: true)
        }
        let command = context.commandClick
        guard !command || (method == "click" && button == .left && count == 1 && number(args[0]) != nil) else {
            throw fault("INVALID_PARAMS", "The selection measurement needs one numbered left click.")
        }
        var steps: [DriverPointerStep] = []
        for n in 1...count {
            let release = DriverPointerEvent(type: up, point: start, button: button, clickCount: n, command: command)
            steps.append(DriverPointerStep(event: DriverPointerEvent(type: down, point: start, button: button, clickCount: n, command: command),
                                           release: release, delay: 0.01))
            steps.append(DriverPointerStep(event: release, delay: n == count ? 0 : 0.05))
        }
        return steps
    }

    static func verifyDragPoints(_ start: CGPoint, _ end: CGPoint, startFrame: CGRect?, endFrame: CGRect?) throws {
        guard hypot(end.x - start.x, end.y - start.y) >= minimumDragTravel,
              !(startFrame.map { contains($0, end) } ?? false),
              !(endFrame.map { contains($0, start) } ?? false),
              !(startFrame.flatMap { a in endFrame.map { a.intersects($0) } } ?? false) else {
            throw fault("INVALID_PARAMS", "Drag endpoints must be separate elements at least 8 points apart.")
        }
    }

    static func makeDragSteps(_ start: CGPoint, _ end: CGPoint, leadingMove: Bool) -> [DriverPointerStep] {
        func release(_ point: CGPoint) -> DriverPointerEvent { DriverPointerEvent(type: .leftMouseUp, point: point) }
        var steps: [DriverPointerStep] = []
        if leadingMove { steps.append(DriverPointerStep(event: DriverPointerEvent(type: .mouseMoved, point: start), delay: 0.05)) }
        steps.append(DriverPointerStep(event: DriverPointerEvent(type: .leftMouseDown, point: start),
                                       release: release(start), delay: 0.5))
        for i in 1...dragSteps {
            let fraction = Double(i) / Double(dragSteps)
            let point = CGPoint(x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction)
            steps.append(DriverPointerStep(event: DriverPointerEvent(type: .leftMouseDragged, point: point),
                                           release: release(point), delay: 0.02))
        }
        // A stationary destination move lets the target process accept dragover before up.
        steps.append(DriverPointerStep(event: DriverPointerEvent(type: .leftMouseDragged, point: end),
                                       release: release(end), delay: 0.02))
        steps.append(DriverPointerStep(event: release(end)))
        return steps
    }

    static func wheelStep(_ point: CGPoint, direction: String, amount: Double, pages: Bool,
                          bounds: CGRect) throws -> DriverPointerStep {
        let horizontal = direction == "left" || direction == "right"
        let distance = amount * (pages ? (horizontal ? bounds.width : bounds.height) : 1)
        guard distance.isFinite, distance <= 100_000 else {
            throw fault("INVALID_PARAMS", "Scroll distance exceeds 100000 points.")
        }
        let signed = Int32(max(1, distance.rounded())) * ((direction == "up" || direction == "left") ? 1 : -1)
        return DriverPointerStep(event: DriverPointerEvent(type: .scrollWheel, point: point, clickCount: 0,
            wheelX: horizontal ? signed : 0, wheelY: horizontal ? 0 : signed))
    }

    // The input tripwire admits no perform(...) call outside the gate. These
    // names stay for callers that have not converted (C's direct path).
    static func perform(method: String, args: [Any], context: DriverPointerContext,
                        sink: DriverPointerSink) throws -> [String: Any] {
        try run(method: method, args: args, context: context, sink: sink, beforePost: context.checkBeforePost)
    }
    static func run(method: String, args: [Any], context: DriverPointerContext,
                    sink: DriverPointerSink) throws -> [String: Any] {
        try run(method: method, args: args, context: context, sink: sink, beforePost: context.checkBeforePost)
    }

    // Keep the interval guard nonescaping. A retained button-release closure
    // captures only the original context, never this temporary focus guard.
    static func run(method: String, args: [Any], context: DriverPointerContext,
                        sink: DriverPointerSink, checkAfterLastPost: Bool = true,
                        clickPlan: DriverPointerClickPlan? = nil, beforePost: () throws -> Void) throws -> [String: Any] {
        if let scrollElement = context.scrollElement { return try scrollElement(sink) }
        if let drag = try context.visibleDrag?() {
            var checked = context
            checked.checkDrag = nil
            for start in drag.starts {
                try verifyDragPoints(start, drag.end, startFrame: drag.startFrame, endFrame: drag.endFrame)
                checked.checkRevealedHit = { _ in try drag.check(start, drag.end) }
                do {
                    return try execute(method: method, args: args, context: checked, sink: sink, beforePost: beforePost,
                        steps: makeDragSteps(start, drag.end, leadingMove: false), epoch: context.personEpoch())
                } catch let failure as DriverPointerFault where failure.code == "TARGET_NOT_VISIBLE" &&
                    failure.delivery == "not-sent" && failure.pointerAdvice?["end"] as? String == "from" {
                    // The next fixed start point gets its own final witness.
                    continue
                }
            }
            throw drag.refused()
        }
        let epoch = clickPlan?.personEpoch ?? context.personEpoch()
        let steps = try clickPlan?.steps ?? plan(method: method, args: args, context: context)
        return try execute(method: method, args: args, context: context, sink: sink, beforePost: beforePost,
            steps: steps, epoch: epoch, clickPlan: clickPlan, checkAfterLastPost: checkAfterLastPost)
    }

    private static func execute(method: String, args: [Any], context: DriverPointerContext,
                                sink: DriverPointerSink, beforePost: () throws -> Void,
                                steps initialSteps: [DriverPointerStep], epoch: UInt64,
                                clickPlan: DriverPointerClickPlan? = nil, checkAfterLastPost: Bool = true) throws -> [String: Any] {
        let steps = initialSteps
        if clickPlan == nil { context.actionPlan?(steps) }
        let prepared = try clickPlan?.prepared ?? sink.prepare(steps, window: context.window, target: context.gateTarget?(steps) ?? .unbound)
        var attempted = false, pending: Int? = nil
        var posted = steps.count
        do {
            // Leave time for release before the core's hard-deadline watchdog retires
            // the helper. A drag cannot start with less than its full planned spacing.
            let required = steps.reduce(0.1) { $0 + $1.delay }
            guard context.remaining().isFinite, context.remaining() > required else {
                throw fault("DEADLINE_EXCEEDED", "Insufficient time to post and release the pointer sequence.")
            }
            for index in steps.indices {
                try beforePost()
                if pending == nil && method != "drag" && method != "scroll" {
                    try context.beginUnit?()
                }
                let step = steps[index]
                if method == "drag", step.event.type == .leftMouseUp { context.beforeDragUp?() }
                guard context.remaining() > step.delay + 0.05 else {
                    throw fault("DEADLINE_EXCEEDED", "Pointer deadline reached before the next event.")
                }
                try prepared.validate(index)
                var beforeSend: (() throws -> Void)?
                if let clickPlan = clickPlan {
                    if step.release != nil {
                        guard let checkDown = context.checkClickDown else {
                            throw fault("STALE_ELEMENT", "STALE_ELEMENT")
                        }
                        try checkDown(step.event.point, beforePost)
                    }
                    beforeSend = clickPlan.checkPostLatch
                } else {
                    if step.release != nil { try context.checkCheckoutLink?() }
                    try context.admitInput()
                }
                let release: (() throws -> Void)? = step.release == nil ? nil : {
                    try context.checkReleaseIdentity()
                    try prepared.release(index)
                }
                let send = {
                    // The registry may refuse before invoking the transport.
                    // Arm cleanup only once this event can actually go out.
                    let wasAttempted = attempted, wasPending = pending
                    if step.release != nil { pending = index }
                    attempted = true
                    do { try prepared.send(index) } catch {
                        var unsent = error is DriverPickerClosed
                        // ggconvB: a gate refusal before its raw call sent nothing
                        // and holds nothing. Any other failure stays maybe-sent.
                        #if !SLEIGHT_POINTER_STANDALONE
                        // A refused drag step keeps the earlier down pending, so
                        // the unwind still releases it at the last accepted point.
                        // A throw from the gate's post also means this primitive did not
                        // go out, even when an earlier activation makes the gate call it
                        // maybe-sent; the error still carries that delivery.
                        unsent = unsent || DriverPointerGate.notDispatched(error) ||
                            (prepared as? DriverPointerNativeSink.Prepared)?.undispatched == true
                        #endif
                        if unsent {
                            attempted = wasAttempted; pending = wasPending
                        }
                        throw error
                    }
                }
                // Finish validation before the system-wide hit. Dispatch
                // then has only its local person and release interlocks.
                if [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(step.event.type) { try context.checkRevealedHit?(step.event.point) }
                context.markUp?([.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(step.event.type))
                do {
                    if let dispatch = context.dispatch { try dispatch(release, beforeSend, send) }
                    else { try beforeSend?(); try send() }
                } catch is DriverPickerClosed where attempted && pending == nil {
                    // The last release dismissed the popup. Never send the next press into the document.
                    context.endUnit?()
                    posted = index
                    break
                }
                if [.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(step.event.type) { pending = nil }
                if pending == nil { context.clearRelease?(); context.endUnit?() }
                if step.delay > 0 {
                    if clickPlan != nil, method != "drag" {
                        // Only the cheap guard may run between active click events. A drag is held for 1.1 s, so it keeps
                        // looking for Stop and the person while it waits.
                        Thread.sleep(forTimeInterval: step.delay)
                    } else { try context.wait(step.delay) }
                }
            }
            if pending == nil { context.recordCompletedClick?(posted == steps.count ? steps : Array(steps.prefix(posted))) }
            if checkAfterLastPost { try beforePost() }
        } catch {
            context.endUnit?()
            #if !SLEIGHT_POINTER_STANDALONE
            if let pause = error as? DriverPersonPause { throw pause }
            if let fault = error as? DriverFault, !attempted { throw fault }
            #endif
            var disposition = error as? DriverPointerFault ?? fault("POINTER_DISPATCH_FAILED", "Pointer dispatch stopped.")
            disposition.delivery = attempted ? "unknown" : "not-sent"
            #if !SLEIGHT_POINTER_STANDALONE
            if (error as? DriverFault)?.code == "PERSON_TOOK_OVER" { disposition.personTookOver = true }
            if clickPlan?.stopRequested() == true {
                disposition = fault("USER_STOPPED", "USER_STOPPED")
                disposition.delivery = attempted ? "unknown" : "not-sent"
            }
            if disposition.refusalOrigin == nil { disposition.refusalOrigin = error as? DriverFault }
            #endif
            if let index = pending {
                do {
                    // Deadline/person cancellation still permits release, but PID reuse never does.
                    var ran = false
                    let release = { ran = true; try context.checkReleaseIdentity(); try prepared.release(index) }
                    if let unwind = context.unwindRelease {
                        try unwind(release)
                        // The registry skips a lane it already marked released, such as
                        // after a finishing up that failed. Then release directly, once.
                        if !ran { try release() }
                    } else { try release() }
                    context.clearRelease?()
                    disposition.cleanup = "released"
                } catch {
                    disposition.cleanup = "unconfirmed"
                    disposition.unhealthy = true
                }
            }
            throw disposition
        }
        var result: [String: Any] = ["window": context.window.json, "delivery": "sent-unverified", "retry": "read-first",
            "personTookOver": false, "settled": false, "postedEvents": posted]
        if posted < steps.count { result["note"] = "The picker closed before the next click." }
        if let receipt = context.dragReceipt?() { result["pointerReceipt"] = receipt }
        return result
    }
}

#if !SLEIGHT_POINTER_STANDALONE
// ggconvB (D62, batch B: M1, M2, M4, P5). The pointer route's only effect edge.
// Frozen call contract (lanes160/ggate2-SPLIT.md): "post is the sole production
// entry for new effects. Each raw primitive gets its own decision, including
// leading moves, repeated downs, wheel steps [...] The gate owns all OS argument
// construction. No route passes a raw event". "post returns a Hold only for a sent
// key, modifier or button down. unhold consumes that exact Hold once and can only
// issue its matching up." This file builds no CGEvent, resolves no private symbol
// and posts nothing. The legacy window-local construction (83524ed54:522-664) moved
// to the gate's pointer bridge with these exact operands (ggconvB integration note).
// Every route check in DriverPointer.perform and DriverPointer.context still runs
// before each post (D83).
struct DriverPointerGateOperand {
    let operation: String
    let type: CGEventType
    let screen: CGPoint            // global top-left points, as DriverPointerEvent.point
    let button: CGMouseButton
    let clickCount: Int64
    let wheelX: Int32
    let wheelY: Int32
    let command: Bool
    let window: DriverPointerWindow // pid, CG window number and the bounds the plan used
    let points: [CGPoint]          // every planned event point, in order
    let types: [CGEventType]       // every planned event type, in order
    let step: Int                  // this primitive's index in the plan
    let target: DriverPointerGateTarget
}

enum DriverPointerGate {
    static func isDown(_ type: CGEventType) -> Bool { [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(type) }
    static func isUp(_ type: CGEventType) -> Bool { [.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(type) }

    static func operands(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                         target: DriverPointerGateTarget) -> [DriverPointerGateOperand] {
        let points = steps.map(\.event.point), types = steps.map(\.event.type)
        return steps.enumerated().map { index, step in
            let event = step.event
            return DriverPointerGateOperand(operation: target.operation, type: event.type, screen: event.point, button: event.button,
                clickCount: event.clickCount, wheelX: event.wheelX, wheelY: event.wheelY, command: event.command,
                window: window, points: points, types: types, step: index, target: target)
        }
    }

    // The binding the gate checks the live hit against. An unbound plan has
    // nothing to prove, so it never becomes an intent.
    static func pointerTarget(_ binding: DriverPointerGateTarget.Binding?) throws -> PointerTarget {
        switch binding {
        case let .row(element, _)?: return .numbered(element.node)
        case let .menuView(menu, window)?: return .menuView(menu, window)
        case let .focusForTyping(element)?: return .focusForTyping(element.node)
        case let .scroller(_, element, _)?: return .numbered(element.node)
        case .capture?: return .coordinate
        case .unbound?, nil: throw DriverInputTicket.missing("pointer-target")
        }
    }

    // One intent per raw primitive. A drag plan's leading move, down, each
    // interpolated step and the stationary dwell are separate drag(DragPlan)
    // decisions; its up and every click's up are unholds, never posts.
    static func intent(_ op: DriverPointerGateOperand) throws -> Intent {
        var point = WindowPoint(screen: op.screen, captureFrame: op.window.bounds)
        if case let .row(element, _) = op.target.start, let surface = element.surface,
           !surface.menu || op.operation == "drag" || op.type == .scrollWheel {
            point.surface = surface
            point.menuNumber = op.target.menuNumber
        }
        switch op.type {
        case .scrollWheel:
            return .wheel(point, ScrollDelta(x: op.wheelX, y: op.wheelY))
        case .mouseMoved where op.operation == "drag", .leftMouseDown where op.operation == "drag",
             .leftMouseDragged where op.operation == "drag":
            guard let down = op.types.firstIndex(of: .leftMouseDown), let end = op.points.last else {
                throw noIntent("The drag plan has no down.")
            }
            let phase: DragPlan.Phase = op.type == .mouseMoved ? .move : op.type == .leftMouseDown ? .down : .drag
            return .drag(DragPlan(phase: phase, point: point, target: try pointerTarget(op.target.start),
                                  source: WindowPoint(screen: op.points[down], captureFrame: op.window.bounds),
                                  destination: WindowPoint(screen: end, captureFrame: op.window.bounds), ordinal: op.step,
                                  webRows: op.target.webRows))
        case .leftMouseDown, .rightMouseDown, .otherMouseDown:
            let downs = op.points.indices.filter { op.types[$0] == op.type }.count
            let button: Button = op.button == .right ? .right : op.button == .center ? .middle : .left
            return .click(button, ClickCount(count: downs, ordinal: Int(op.clickCount), command: op.command), point,
                          try pointerTarget(op.target.start))
        default:
            throw noIntent("This pointer event has no gate intent.")
        }
    }

    // Refused before any gate call, so certainly not sent.
    static func noIntent(_ message: String) -> DriverFault {
        var fault = DriverFault("ACTION_UNSUPPORTED", message, site: .pointerNoGateIntent)
        fault.disposition["delivery"] = "not-sent"; fault.disposition["retry"] = "safe"
        return fault
    }

    // A refusal the gate raised before its raw call. The design's refusal table
    // (ggate1-DESIGN 3.9) sets delivery not-sent unless the request posted.
    static func notDispatched(_ error: Error) -> Bool {
        (error as? DriverFault)?.disposition["delivery"] as? String == "not-sent"
    }
}

final class DriverPointerNativeSink: DriverPointerSink {
    // The production Prepared. Indices follow the plan. Only a down's Hold can
    // produce an up, so a normal up, an error unwind, Stop and person yield all
    // spend the same Hold once and an absent Hold releases nothing.
    final class Prepared: DriverPointerPrepared {
        let operands: [DriverPointerGateOperand]
        private let admit: () throws -> DriverGateTicket
        private var admitted: DriverGateTicket?
        private let heldLock = NSLock()
        private var heldHold: DriverGateHold?
        // Stop, person yield and the belief timer read this on their own threads.
        var held: DriverGateHold? {
            get { heldLock.withLock { heldHold } }
            set { heldLock.withLock { heldHold = newValue } }
        }
        // Take the Hold once, so two releasers never both unhold it.
        private func takeHeld() -> DriverGateHold? { heldLock.withLock { defer { heldHold = nil }; return heldHold } }
        // A normal up that failed spent the handle. A later unwind must not
        // report that press released (Astra r1 #2).
        private var upFailed = false
        // The last send threw from DriverGate.post, so its primitive did not go out.
        private(set) var undispatched = false
        // Set when release() spent the Hold, so the planned up finds it gone.
        private var releasedEarly = false
        // The request's ticket is minted after the route's own admission, at
        // the first post. Copies of the request share it.
        init(operands: [DriverPointerGateOperand], ticket admit: @escaping () throws -> DriverGateTicket) {
            self.operands = operands; self.admit = admit
        }
        private func ticket() throws -> DriverGateTicket {
            if let admitted = admitted { return admitted }
            let minted = try admit(); admitted = minted; return minted
        }
        func validate(_ index: Int) throws {
            let op = operands[index]
            if op.command {
                guard [.leftMouseDown, .leftMouseUp].contains(op.type), op.button == .left, op.clickCount == 1 else {
                    throw DriverPointer.fault("EVENT_BUILD_FAILED", "Invalid selection click event.")
                }
            }
        }
        func send(_ index: Int) throws {
            let op = operands[index]
            if DriverPointerGate.isUp(op.type) {
                guard let hold = takeHeld() else {
                    // Stop or a person yield released this press already (base returned
                    // silently from the finishing post). Anything else is a planning fault.
                    if heldLock.withLock({ releasedEarly }) { return }
                    throw DriverPointer.fault("EVENT_BUILD_FAILED", "Missing button release.")
                }
                do { try DriverGate.unhold(hold) } catch {
                    if (error as? DriverFault)?.code == "ACTION_UNCONFIRMED" { heldLock.withLock { upFailed = true } }
                    throw error
                }
                return
            }
            let intent = try DriverPointerGate.intent(op), handle = try ticket()
            undispatched = false
            let hold: DriverGateHold?
            do { hold = try DriverGate.post(intent, handle) }
            catch { undispatched = true; throw error }
            if DriverPointerGate.isDown(op.type) {
                guard let hold = hold else {
                    var fault = DriverPointer.fault("DRIVER_INTERNAL", "A sent button down returned no Hold.")
                    fault.unhealthy = true; throw fault
                }
                held = hold
            }
        }
        func release(_ index: Int) throws {
            // The caller has a pending press and rechecks its process identity.
            guard let hold = takeHeld() else {
                if heldLock.withLock({ upFailed }) { throw DriverPointer.fault("ACTION_UNCONFIRMED", "The button release was not confirmed.") }
                return
            }
            heldLock.withLock { releasedEarly = true }
            try DriverGate.unhold(hold, cleanup: true)
        }
    }

    // A caller without a bound target has no request ticket and sends nothing.
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        try prepare(steps, window: window, target: .unbound)
    }

    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        guard let request = target.request else { throw DriverInputTicket.missing("pointer-target") }
        return Prepared(operands: DriverPointerGate.operands(steps, window: window, target: target),
                        ticket: { try request.requireGateTicket() })
    }
}
#endif

#if !SLEIGHT_POINTER_STANDALONE
struct DriverPointerLink {
    let node: DriverNode
    let role: String
    let secure: Bool
}

struct DriverPointerSurface {
    let links: [DriverPointerLink]
    let frame: CGRect
    let visible: CGRect

    static func scroller(_ links: [DriverPointerLink]) -> Int? {
        guard let index = links.firstIndex(where: { DriverPointer.scrollerRoles.contains($0.role) }) else { return nil }
        return links[index].role == "AXWebArea" && links.indices.contains(index + 1) &&
            links[index + 1].role == "AXScrollArea" ? index + 1 : index
    }

    var share: Double { Double(visible.width * visible.height / (frame.width * frame.height)) }
}

struct DriverScrollBarRoute {
    let node: DriverNode
    let before: Double
    let next: Double

    static func read(scroller: DriverPointerSurface, horizontal: Bool, direction: String,
                     amount: Double, pages: Bool, request: DriverRequest) throws -> DriverScrollBarRoute? {
        guard scroller.links[0].role == "AXScrollArea" else { return nil }
        let root = scroller.links[0].node
        let axis = horizontal ? "AXHorizontalScrollBar" : "AXVerticalScrollBar"
        let orientation = horizontal ? "AXHorizontalOrientation" : "AXVerticalOrientation"
        let attrs = try root.attributes([kAXChildrenAttribute, axis, "AXContents"], request: request, strict: true)
        let (children, truncated) = try root.children(request, limit: 256, cached: attrs[kAXChildrenAttribute])
        guard !truncated, let own = attrs[axis] else { return nil }
        var bars: [DriverNode] = [], documents: [DriverNode] = []
        for child in children {
            // A descendant from another pid is an incomplete native child list.
            guard child.pid() == root.pid() else { return nil }
            let facts = try child.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXOrientation"], request: request, strict: true)
            guard let role = facts[kAXRoleAttribute] as? String else { return nil }
            if role == "AXScrollBar", facts[kAXSubroleAttribute] as? String != "AXSecureTextField" {
                let actual = facts["AXOrientation"] as? String
                if sameAX(child, own) || actual == orientation { bars.append(child) }
                else if actual != "AXHorizontalOrientation" && actual != "AXVerticalOrientation" { return nil }
            } else if role == "AXWebArea" || role == "AXDocument" ||
                       (attrs["AXContents"] as? [AXUIElement])?.contains(where: { sameAX(child, $0) }) == true {
                documents.append(child)
            }
        }
        guard bars.count == 1, documents.count == 1, let bar = bars.first, sameAX(bar, own),
              try bar.settable(kAXValueAttribute, request: request, strict: true),
              let before = try value(bar, request: request),
              let frame = try? documents[0].frame(request), DriverPointer.validRect(frame),
              frame.width < 1e9, frame.height < 1e9 else { return nil }
        let viewportExtent = horizontal ? scroller.frame.width : scroller.frame.height
        let range = (horizontal ? frame.width : frame.height) - viewportExtent
        guard range > 0 else { return nil }
        let delta = amount * (pages ? viewportExtent : 1) / range
        let signed = direction == "left" || direction == "up" ? -delta : delta
        return DriverScrollBarRoute(node: bar, before: before, next: min(1, max(0, before + signed)))
    }

    static func sameAX(_ node: DriverNode, _ value: Any?) -> Bool {
        guard let value = value, CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID(),
              let ax = node.ax else { return false }
        return CFEqual(ax, value as CFTypeRef)
    }

    static func value(_ node: DriverNode, request: DriverRequest) throws -> Double? {
        let attrs = try node.attributes([kAXValueAttribute], request: request, strict: true)
        return DriverPointer.number(attrs[kAXValueAttribute]).flatMap { (0...1).contains($0) ? $0 : nil }
    }
}

final class DriverPointerTrace {
    var frames: [[Double]] = []
    var visible: [[Double]] = []
    var points: [[Double]] = []
    var scroller = -1
    var roles: [Int] = []
    var failures: [Int] = []
    var shadowHits: [Int] = []
    var posted = 0
    var writes = 0
    var target: DriverElement?
    var direction: String?
    var scrollerNode: DriverNode?
    var bar: (node: DriverNode, row: Int?, before: Double)?
    var partialDrag = false
    var destination: DriverElement?
    var destinationMoved = false
    var startShare = 1.0
    var startIsCenter = true

    func dragReceipt(bounds: CGRect) -> DriverObject? {
        guard target != nil, destination != nil, points.count == 2 else { return nil }
        let local = points.map { [$0[0] - Double(bounds.minX), $0[1] - Double(bounds.minY)] }
        return ["route": "drag", "from": startIsCenter ? "center" : "part", "points": local,
            "share": startShare, "destinationMoved": destinationMoved]
    }

    private func webSiblingHolder(_ source: DriverElement, in map: DriverReadMap) -> DriverNode? {
        guard let holder = source.parent, destination?.parent?.same(holder) == true,
              let entry = map.elements.values.first(where: { $0.node.same(holder) }),
              ["AXGroup", "AXList", "AXTable", "AXOutline"].contains(entry.role) else { return nil }
        var parent = entry.parent
        for _ in 0..<64 {
            guard let node = parent, let row = map.elements.values.first(where: { $0.node.same(node) }) else { break }
            if ["AXWebArea", "AXHTMLContent"].contains(row.role) { return holder }
            parent = row.parent
        }
        return nil
    }

    private func reordered(_ source: DriverElement, holder: DriverNode,
                           before: DriverReadMap, after: DriverReadMap) -> Bool {
        guard !before.truncated, !after.truncated else { return false }
        func order(in map: DriverReadMap) -> [DriverSettleNodeKey] {
            map.elements.values.filter { $0.parent?.same(holder) == true }
                .sorted { $0.number < $1.number }.map { DriverSettleNodeKey(node: $0.node) }
        }
        var old = order(in: before), new = order(in: after)
        let moved = DriverSettleNodeKey(node: source.node)
        guard let from = old.firstIndex(of: moved), let to = new.firstIndex(of: moved),
              from != to, Set(old).count == old.count, Set(new).count == new.count else { return false }
        old.remove(at: from)
        new.remove(at: to)
        return old == new
    }

    func outcome(_ original: DriverObject, before: DriverReadMap?, after: DriverReadMap?,
                 request: DriverRequest, publishesRead: Bool = true) -> DriverObject {
        var result = original
        guard var receipt = result["pointerReceipt"] as? DriverObject,
              let route = receipt["route"] as? String else { return result }
        receipt["effect"] = route == "drag" ? "no-change" : "no-movement"
        if let before = before, let after = after, before.id != after.id,
           before.root.same(after.root), before.processStart == after.processStart {
            var listed: [DriverSettleNodeKey: DriverElement] = [:]
            for row in after.elements.values { listed[DriverSettleNodeKey(node: row.node)] = row }
            func successor(_ row: DriverElement) -> DriverElement? {
                guard let next = listed[DriverSettleNodeKey(node: row.node)], row.role == next.role,
                      row.subrole == next.subrole else { return nil }
                return next
            }
            if route == "drag", let target = target, let next = successor(target),
               let current = next.frame, let initial = frames.first, initial.count == 4 {
                func index(_ row: DriverElement, in map: DriverReadMap) -> Int? {
                    guard let parent = row.parent else { return nil }
                    return map.elements.values.filter { $0.parent?.same(parent) == true }
                        .sorted { $0.number < $1.number }.firstIndex { $0.node.same(row.node) }
                }
                let previous = index(target, in: before), now = index(next, in: after)
                let observed = Self.rect(current)
                if let holder = webSiblingHolder(target, in: before) {
                    if reordered(target, holder: holder, before: before, after: after) {
                        receipt["effect"] = "moved"
                    }
                } else if !observed.isEmpty && observed != initial || previous != nil && now != nil && previous != now {
                    receipt["effect"] = "moved"
                }
            } else if let direction = direction {
                let changed = before.elements.values.compactMap { row -> Int? in
                    guard !row.secure, let next = successor(row), !next.secure, next.valueSettable,
                          let oldValue = row.coordinateIdentity[kAXValueAttribute], oldValue != "unsupported",
                          let newValue = next.coordinateIdentity[kAXValueAttribute], newValue != "unsupported", newValue != oldValue,
                          !(row.role == "AXScrollBar" && scrollerNode.map { row.parent?.same($0) == true } == true)
                    else { return nil }
                    return next.number
                }.sorted()
                if !changed.isEmpty {
                    receipt["effect"] = "value-changed"
                    receipt["rows"] = Array(changed.prefix(8))
                    receipt["changed"] = changed.count
                    result["requiresRead"] = true
                    result["reason"] = "value-changed"
                }
                let deliversRows = publishesRead || !changed.isEmpty
                if deliversRows, let scrollerNode = scrollerNode {
                    receipt["scroller"] = listed[DriverSettleNodeKey(node: scrollerNode)]?.number ?? -1
                }
                let increasing = direction == "down" || direction == "right"
                let horizontal = direction == "left" || direction == "right"
                if let bar = bar,
                   let next = listed[DriverSettleNodeKey(node: bar.node)],
                   let nextScroller = scrollerNode.flatMap({ listed[DriverSettleNodeKey(node: $0)] })?.number,
                   let value = Self.barValues(after, scroller: nextScroller)[next.number] {
                    if deliversRows { receipt["bar"] = next.number }
                    receipt["before"] = bar.before
                    receipt["after"] = value
                    if changed.isEmpty, increasing ? value > bar.before : value < bar.before { receipt["effect"] = "scrolled" }
                } else if route == "wheel", let target = target, let next = successor(target), let frame = next.frame,
                          let initial = frames.first, initial.count == 4 {
                    let x = Double(frame.minX) - initial[0], y = Double(frame.minY) - initial[1]
                    if [x, y].allSatisfy({ $0.isFinite && abs($0) <= 1e9 }) {
                        receipt["delta"] = [x, y]
                        let delta = horizontal ? x : y
                        if changed.isEmpty, increasing ? delta < 0 : delta > 0 { receipt["effect"] = "scrolled" }
                    }
                }
                if receipt["effect"] as? String == "no-movement" {
                    receipt["advice"] = DriverPointer.scrollAdvice(target: deliversRows ? target.flatMap(successor) : target,
                        scroller: scrollerNode, map: deliversRows ? after : before,
                        cause: "no-movement", end: "target", request: request)
                }
            }
        }
        if route != "drag" && receipt["effect"] as? String == "no-movement" && receipt["advice"] == nil {
            receipt["advice"] = ["end": "target", "cause": "no-movement", "route": "none"]
        }
        result["pointerReceipt"] = receipt
        return result
    }

    static func rect(_ value: CGRect) -> [Double] {
        let fields = [value.origin.x, value.origin.y, value.width, value.height].map { Double($0) }
        return fields.allSatisfy { $0.isFinite && abs($0) <= 1e9 } ? fields : []
    }

    static func barValues(_ map: DriverReadMap, scroller: Int) -> [Int: Double] {
        guard let parent = map.elements[scroller], let bytes = map.text?.utf8 else { return [:] }
        var values: [Int: Double] = [:]
        for row in map.elements.values where row.role == "AXScrollBar" && row.parent?.same(parent.node) == true {
            guard let range = row.scrollValueBytes, range.upperBound <= bytes.count,
                  let n = Double(String(decoding: bytes.dropFirst(range.lowerBound).prefix(range.count), as: UTF8.self)),
                  (0...1).contains(n) else { continue }
            values[row.number] = n
        }
        return values
    }

    func emit(_ request: DriverRequest, before: DriverReadMap?, after: DriverReadMap?) {
        let compared = before.flatMap { a in after.flatMap { b in a.id != b.id && a.root.same(b.root) ? (a, b) : nil } }
        let barChanged = compared.map { a, b in
            let first = Self.barValues(a, scroller: scroller), next = Self.barValues(b, scroller: scroller)
            return first.contains { row, value in
                next[row].map { $0 != value } == true &&
                    a.elements[row].map { b.elements[row]?.node.same($0.node) == true } == true
            } ? 1 : 0
        } ?? -1
        driverInputDiagnostic(["event": "pointer-scroll-drag", "version": 1, "call": request.id,
            "kind": request.operation == "scroll" ? 1 : 2, "scroller": scroller,
            "frames": frames, "visible": visible, "points": points, "roles": roles, "failures": failures, "shadowHits": shadowHits,
            "posted": posted, "writes": writes, "barChanged": barChanged, "readChanged": compared.map { $0.0.text != $0.1.text ? 1 : 0 } ?? -1])
    }
}

// The entry point deliberately requires RT6's person guard and capture geometry
// from the capture lane. Tool params cannot provide their own trusted geometry.
// Integration must preserve DriverPointerFault.json in the protocol error reply.
extension DriverPointer {
    static let scrollerRoles: Set<String> = ["AXScrollArea", "AXList", "AXTable", "AXOutline",
        "AXBrowser", "AXTextArea", "AXWebArea"]

    static func pointerChain(_ node: DriverNode, root: DriverNode, pid: pid_t, map: DriverReadMap,
                             request: DriverRequest) throws -> [DriverPointerLink] {
        var links: [DriverPointerLink] = [], current = node
        for _ in 0..<66 {
            try request.check()
            guard current.pid() == pid || current.fake != nil && current.pid() == nil,
                  !links.contains(where: { $0.node.same(current) }) else { throw incompleteAncestry() }
            let facts = try current.attributes([kAXRoleAttribute, kAXSubroleAttribute, kAXParentAttribute], request: request, strict: true)
            guard let role = facts[kAXRoleAttribute] as? String, !role.isEmpty else { throw incompleteAncestry() }
            links.append(DriverPointerLink(node: current, role: role,
                secure: role == "AXSecureTextField" || facts[kAXSubroleAttribute] as? String == "AXSecureTextField"))
            if current.same(root) { return links }
            if let raw = facts[kAXParentAttribute], current.fake == nil, CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() {
                current = DriverNode(raw as! AXUIElement)
            } else if let parent = facts[kAXParentAttribute] as? DriverObject, current.fake != nil {
                let parentPath = current.path.split(separator: "/").dropLast().joined(separator: "/")
                current = DriverNode(fake: parent, path: parentPath)
            } else if current.fake != nil, let parent = map.elements.values.first(where: { $0.node.same(current) })?.parent {
                // The inert fixture represents parent edges by nesting children.
                current = parent
            } else { throw incompleteAncestry() }
        }
        throw incompleteAncestry()
    }

    static func surface(_ links: [DriverPointerLink], bounds: CGRect, request: DriverRequest) throws -> DriverPointerSurface {
        func checkedFrame(_ node: DriverNode) throws -> CGRect {
            let frame = try? node.frame(request)
            guard let frame = frame, validRect(frame),
                  [frame.minX, frame.minY, frame.maxX, frame.maxY, frame.width, frame.height]
                    .allSatisfy({ abs($0) < 1e9 }) else {
                try request.check()
                throw incompleteAncestry()
            }
            return frame
        }
        let frame = try checkedFrame(links[0].node)
        var visible = frame.intersection(bounds)
        for link in links.dropFirst() where link.role != "AXWebArea" && scrollerRoles.contains(link.role) {
            visible = visible.intersection(try checkedFrame(link.node))
        }
        return DriverPointerSurface(links: links, frame: frame, visible: visible)
    }

    // Where a numbered scroll's wheel goes. The middle of a long page or text lies outside the window, where no app takes
    // a wheel. Aim at the part of the row that shows, or, if none does, at the nearest scroller around it that shows.
    // Uses the frames of the retained read and refuses nothing.
    static func wheelPoint(_ row: DriverElement, frame: CGRect, window: CGRect, map: DriverReadMap?) -> CGPoint {
        let listed: [DriverElement] = map.map { Array($0.elements.values) } ?? []
        let rows = Dictionary(listed.map { (DriverSettleNodeKey(node: $0.node), $0) }, uniquingKeysWith: { first, _ in first })
        var clips: [CGRect] = [], child = row
        while let parent = child.parent, let next = rows[DriverSettleNodeKey(node: parent)], next.depth < child.depth {
            if scrollerRoles.contains(next.role), let clip = next.frame, validRect(clip) { clips.append(clip) }
            child = next
        }
        func shown(_ rect: CGRect, in outer: ArraySlice<CGRect>) -> CGRect? {
            let part = outer.reduce(rect.intersection(window)) { $0.intersection($1) }
            return validRect(part) ? part : nil
        }
        var found = shown(frame, in: clips[...])
        for index in clips.indices where found == nil { found = shown(clips[index], in: clips[(index + 1)...]) }
        guard let aim = found else { return CGPoint(x: frame.midX, y: frame.midY) }
        // Over a list inside that part the wheel would move the list, and over a control that holds a value it could change it.
        // A list that covers the whole part is the part. A control the scroll itself names is its target.
        var lists: [CGRect] = [], controls: [CGRect] = []
        for other in listed {
            guard let box = other.frame, validRect(box), box.intersects(aim) else { continue }
            if other.secure || wheelValueRoles.contains(other.role) ||
                other.focused && ["AXTextField", "AXSearchField"].contains(other.role) {
                if !other.node.same(row.node) { controls.append(box) }
            } else if scrollerRoles.contains(other.role), !box.contains(aim) { lists.append(box) }
        }
        return exposedPoint(in: aim, outside: lists + controls) ?? exposedPoint(in: aim, outside: controls)
            ?? CGPoint(x: aim.midX, y: aim.midY)
    }
    static let wheelValueRoles: Set<String> = ["AXSlider", "AXIncrementor", "AXStepper", "AXDateField", "AXPopUpButton", "AXComboBox"]

    // A point of the part that lies in none of the boxes: near the middle if one of seven is free, else the middle of the
    // largest free gap. Nil only when the boxes leave no gap of 2 by 2 points.
    static func exposedPoint(in part: CGRect, outside boxes: [CGRect]) -> CGPoint? {
        let shares: [(x: CGFloat, y: CGFloat)] = [(0.5, 0.5), (0.25, 0.5), (0.75, 0.5), (0.5, 0.25), (0.5, 0.75), (0.05, 0.5), (0.95, 0.5)]
        for share in shares {
            let point = CGPoint(x: part.minX + part.width * share.x, y: part.minY + part.height * share.y)
            if !boxes.contains(where: { contains($0, point) }) { return point }
        }
        // Between two neighboring top or bottom edges the boxes don't change, so each such band is searched from left to right.
        let edges = boxes.flatMap { [$0.minY, $0.maxY] }.filter { $0 > part.minY && $0 < part.maxY }
        let ys = (edges + [part.minY, part.maxY]).sorted()
        var best: CGPoint?, area: CGFloat = 0
        for (top, bottom) in zip(ys, ys.dropFirst()) where bottom - top >= 2 {
            var x = part.minX
            let across = boxes.filter { $0.minY < bottom && $0.maxY > top }.sorted { $0.minX < $1.minX }
            for (start, end) in across.map({ ($0.minX, $0.maxX) }) + [(part.maxX, part.maxX)] {
                let width = start - x
                if width >= 2, width * (bottom - top) > area {
                    area = width * (bottom - top); best = CGPoint(x: x + width / 2, y: (top + bottom) / 2)
                }
                x = max(x, end)
            }
        }
        return best
    }

    static func candidates(_ frame: CGRect) -> [CGPoint] {
        guard frame.width >= 8, frame.height >= 8, validRect(frame) else { return [] }
        let center = CGPoint(x: frame.midX, y: frame.midY)
        if frame.width >= frame.height {
            return [center, CGPoint(x: center.x - frame.width / 4, y: center.y),
                    CGPoint(x: center.x + frame.width / 4, y: center.y)]
        }
        return [center, CGPoint(x: center.x, y: center.y - frame.height / 4),
                CGPoint(x: center.x, y: center.y + frame.height / 4)]
    }

    static func wheelHazard(_ links: ArraySlice<DriverPointerLink>, request: DriverRequest) throws -> Bool {
        let valueRoles: Set<String> = ["AXSlider", "AXIncrementor", "AXStepper", "AXPopUpButton", "AXComboBox",
            "AXMenuButton", "AXDateField", "AXTimeField", "AXColorWell", "AXValueIndicator", "AXLevelIndicator",
            "AXSplitter", "AXTabGroup", "AXMenu", "AXMenuItem"]
        for link in links {
            if link.secure || valueRoles.contains(link.role) { return true }
            if ["AXTextField", "AXSearchField"].contains(link.role) {
                let attrs = try link.node.attributes([kAXFocusedAttribute], request: request, strict: true)
                if driverBoolean(attrs[kAXFocusedAttribute]) != false { return true }
            }
        }
        return false
    }

    static func scrollAdvice(target: DriverElement?, scroller: DriverNode?, map: DriverReadMap,
                             cause: String, end: String, request: DriverRequest) -> DriverObject {
        var advice: DriverObject = ["end": end, "cause": cause, "route": request.operation == "scroll" ? "none" : "point"]
        guard cause != "span", cause != "at-limit" else { advice["route"] = "none"; return advice }
        if let row = target, row.secondary["AXScrollToVisible"] == "AXScrollToVisible" {
            advice["route"] = "reveal"; advice["row"] = row.number
        } else if let scroller = scroller {
            let axis: [String]
            if request.operation == "scroll", let args = request.params["args"] as? [Any], args.count > 1,
               let direction = args[1] as? String {
                axis = [direction == "left" || direction == "right" ? "AXHorizontalScrollBar" : "AXVerticalScrollBar"]
            } else {
                axis = ["AXVerticalScrollBar", "AXHorizontalScrollBar"]
            }
            if let attributes = try? scroller.attributes([kAXRoleAttribute] + axis, request: request, strict: true),
               attributes[kAXRoleAttribute] as? String == "AXScrollArea",
               let row = map.elements.values.sorted(by: { $0.number < $1.number }).first(where: { row in
                   row.role == "AXScrollBar" && row.scrollValueBytes != nil && row.parent?.same(scroller) == true &&
                       row.valueSettable && axis.contains { DriverScrollBarRoute.sameAX(row.node, attributes[$0]) }
               }) {
                advice["route"] = "bar"; advice["row"] = row.number
            }
        }
        return advice
    }

    static func visibilityFault(_ advice: DriverObject) -> DriverPointerFault {
        DriverPointerFault(code: "TARGET_NOT_VISIBLE", message: "No safe point for this input.", pointerAdvice: advice)
    }

    // Metadata only. A process name or bundle id alone never identifies an own
    // host: only the account's private native-helper cache can supply one.
    static func coordinateProcessMetadata(_ pid: pid_t) -> (bundle: String, own: String) {
        let raw = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "none"
        let bundle = coordinateBundleID(raw)
        if pid == getpid() { return (bundle, "helper") }
        guard let account = getpwuid(getuid()), let home = account.pointee.pw_dir,
              let path = driverProcessPath(pid), driverProcessInfo(pid)?.uid == getuid() else { return (bundle, "unknown") }
        let cache = String(cString: home) + "/Library/Caches/sleight/turbo-host"
        guard path.hasPrefix(cache + "/") else { return (bundle, "other") }
        let parts = String(path.dropFirst(cache.count + 1)).split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].range(of: "^[a-f0-9]{64}\\z", options: .regularExpression) != nil,
              ["consent-host", "peer-host"].contains(String(parts[1])),
              let canonical = realpath(path, nil) else { return (bundle, "other") }
        defer { free(canonical) }
        // Match host.mjs's POSIX realpath check. Foundation can shorten a
        // canonical /private/tmp path to /tmp, which is a different spelling.
        guard String(cString: canonical) == path else { return (bundle, "other") }
        for (file, mode) in [(cache, mode_t(S_IFDIR)), (cache + "/" + parts[0], mode_t(S_IFDIR)), (path, mode_t(S_IFREG))] {
            var info = stat()
            guard lstat(file, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == mode,
                  info.st_mode & 0o777 == 0o700 else { return (bundle, "unknown") }
        }
        return (bundle, parts[1] == "consent-host" ? "host" : "helper")
    }

    static func coordinateBundleID(_ raw: String) -> String {
        // Validate the entire input before truncation, including any final
        // newline or control byte. Keep the marker inside the 80-byte ceiling.
        let allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-"
        guard !raw.isEmpty, raw.utf8.count <= 255,
              raw.allSatisfy({ allowed.contains($0) }) else { return "unknown" }
        return raw.utf8.count <= 80 ? raw : String(raw.prefix(77)) + "..."
    }

    static let dragActionableRoles: Set<String> = ["AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem",
        "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXTab",
        "AXDisclosureTriangle", "AXIncrementor"]

    static func dragActionable(_ node: DriverNode, request: DriverRequest) throws -> Bool {
        let attrs = try fromCore { try node.attributes([kAXRoleAttribute], request: request, strict: true) }
        guard let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty else { throw incompleteAncestry() }
        if ["AXSlider", "AXScrollBar", "AXSplitter"].contains(role) { return false }
        if dragActionableRoles.contains(role) { return true }
        if let fake = node.fake { return (fake["actions"] as? [String] ?? []).contains("AXPress") }
        try fromCore { try node.timeout(request) }
        var actions: CFArray?
        guard AXUIElementCopyActionNames(node.ax!, &actions) == .success, let names = actions as? [String] else {
            throw incompleteAncestry()
        }
        return names.contains("AXPress")
    }

    static func checkDragAncestry(_ source: [DriverNode], _ destination: [DriverNode], request: DriverRequest) throws {
        guard let first = source.first, let last = destination.first, source.count > 0, destination.count > 0 else {
            throw incompleteAncestry()
        }
        if source.contains(where: { $0.same(last) }) || destination.contains(where: { $0.same(first) }) {
            throw fault("INVALID_PARAMS", "Drag endpoints must not be ancestors of one another.")
        }
        for ancestor in source.dropLast() where destination.dropLast().contains(where: { $0.same(ancestor) }) {
            if try dragActionable(ancestor, request: request) {
                throw fault("INVALID_PARAMS", "Drag endpoints share an actionable ancestor.")
            }
        }
    }

    static func fromCore<T>(_ work: () throws -> T) throws -> T {
        do { return try work() }
        catch let error as DriverFault {
            throw DriverPointerFault(code: error.code, message: error.message,
                                     personTookOver: driverBoolean(error.disposition["personTookOver"]) ?? (error.code == "PERSON_TOOK_OVER"), unhealthy: error.unhealthy,
                                     reason: error.disposition["reason"] as? String,
                                     targetRole: error.disposition["targetRole"] as? String,
                                     coordinateHit: error.disposition["coordinateHit"] as? [String: Any], refusalOrigin: error)
        }
    }

    static func appHitTest(request: DriverRequest, core: DriverCore, pid: Int,
                           hitTest: ((CGPoint) throws -> DriverNode?)?) -> (CGPoint) throws -> DriverNode? {
        func coordinateHit(_ point: CGPoint) throws -> DriverNode? {
            if let hitTest = hitTest {
                DriverGuardPhases.axCopy()
                let hit = try checkedCoordinateHit(.success, try hitTest(point))
                if let hit = hit, ["click", "doubleClick", "rightClick"].contains(request.operation), hit.pid() != pid_t(pid) {
                    throw fault("TARGET_CHANGED", "TARGET_CHANGED step=coordinate-pid")
                }
                return hit
            }
            else if core.inventory.fixture != nil { throw fault("ACTION_UNSUPPORTED", "Coordinate fixtures require an injected hit test.") }
            else {
                let app = AXUIElementCreateApplication(pid_t(pid))
                try request.check()
                var element: AXUIElement?
                let budget = min(request.remaining,
                    request.walkDeadline.map { $0 - ProcessInfo.processInfo.systemUptime } ?? request.remaining)
                guard budget > 0 else { throw fault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=active-interval") }
                let status: AXError = {
                    // A system-wide element changes the process default. Restore
                    // the API default (0) before any pid/attribute checks, on
                    // successful, failed and nil hits alike.
                    AXUIElementSetMessagingTimeout(app, Float(min(0.1, budget)))
                    defer { AXUIElementSetMessagingTimeout(app, 0) }
                    DriverGuardPhases.axCopy()
                    return AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &element)
                }()
                let checked = try checkedCoordinateHit(status, element.map(DriverNode.init))
                if let element = checked?.ax {
                    var actual: pid_t = 0
                    let pidStatus = AXUIElementGetPid(element, &actual)
                    if pidStatus != .success || actual != pid_t(pid) {
                        driverInputDiagnostic(["event": "coordinate-witness", "version": 1, "call": request.id,
                            "kind": 2, "expectedPID": pid, "actualPID": max(0, Int(actual)), "axError": Int(pidStatus.rawValue),
                            "beliefActive": request.focusBeliefActive ? 1 : 0])
                    }
                    guard pidStatus == .success else {
                        // A CG window witness cannot establish this AX object's
                        // identity or ancestry. Keep refusing failed pid reads.
                        var error = fault("TARGET_CHANGED", "TARGET_CHANGED step=coordinate-pid case=get-pid-failed axError=\(pidStatus.rawValue)")
                        error.coordinateHit = ["case": "get-pid-failed", "axError": Int(pidStatus.rawValue)]
                        throw error
                    }
                    if actual != pid_t(pid) {
                        let process = coordinateProcessMetadata(actual)
                        var error = fault("TARGET_CHANGED", "TARGET_CHANGED step=coordinate-pid case=foreign-pid hitPid=\(actual) hitBundleId=\(process.bundle) sleightProcess=\(process.own)")
                        error.coordinateHit = ["case": "foreign-pid", "pid": Int(actual), "bundleId": process.bundle, "sleightProcess": process.own]
                        throw error
                    }
                    return DriverNode(element)
                } else { return nil }
            }
        }
        return coordinateHit
    }
    static func context(request: DriverRequest, core: DriverCore, geometry: DriverPointerGeometry?,
                        knownBound: DriverBoundWindow? = nil,
                        checkPerson: @escaping () throws -> Void,
                        pointerPreflight: @escaping () throws -> Void = {},
                        hitTest: ((CGPoint) throws -> DriverNode?)? = nil,
                        pixelCheck: ((CGPoint) throws -> Bool)? = nil,
                        pixelDown: (() -> Void)? = nil,
                        revealedTarget: DriverNode? = nil,
                        setScrollBar: ((DriverNode, Double, DriverRequest) throws -> Void)? = nil) throws -> DriverPointerContext {
        try fromCore { try request.keys(["windowId", "processStart", "args"], optional:
            Set(["readId", "personToken"]).union(request.acceptsCoordinateReadID ? ["coordinateReadId"] : []).union(request.operation == "click" ? ["checkoutURL", "openStep"] : [])) }
        guard let args = request.params["args"] as? [Any], let id = request.params["windowId"] as? String else {
            throw fault("INVALID_PARAMS", "Input requires a process and positional arguments.")
        }
        let readID = core.maps[id]?.id ?? 0
        let parsed = try arguments(method: request.operation, args: args)
        let checkoutURL = request.params["checkoutURL"] as? String
        if request.params["checkoutURL"] != nil {
            guard let url = checkoutURL, !url.isEmpty, url.utf16.count < 16_383,
                  driverInteger(args.first) != nil, parsed.button == .left, parsed.count == 1 else {
                throw fault("INVALID_PARAMS", "Invalid checkout click proof.")
            }
        }
        let activation = ["click", "doubleClick"].contains(request.operation) && parsed.button == .left
        let bound = try fromCore { try knownBound ?? core.boundWindow(request.params, request: request) }
        let metadata = bound.window, sequence = core.person.inputSequence()
        var postsBefore = request.browserPostReceipt?.count ?? 0
        guard let pid = driverInteger(metadata["pid"]), pid > 0, pid <= Int32.max,
              let windowNumber = UInt32(id), windowNumber > 0,
              let bounds = metadata["bounds"] as? DriverObject,
              let x = number(bounds["x"]), let y = number(bounds["y"]),
              let width = number(bounds["width"]), let height = number(bounds["height"]) else {
            throw fault("IDENTITY_UNVERIFIED", "Window metadata is incomplete.")
        }
        let rect = CGRect(x: x, y: y, width: width, height: height)
        let window = DriverPointerWindow(pid: pid_t(pid), windowID: windowNumber, bounds: rect, json: metadata)
        request.actionEvent?.prepare(window: metadata)
        func identity() throws {
            try fromCore { try core.checkActionProcess(bound, request: request) }
        }
        let coordinateHit = appHitTest(request: request, core: core, pid: pid, hitTest: hitTest)
        var menuView: DriverPointerGateTarget.Binding?, menuNumber: UInt32?
        var elementWitness: (node: DriverNode, role: String, frame: CGRect, element: DriverElement)?
        var dragElements: [DriverElement] = []
        let reorder = request.operation == "drag" && args.count == 3
        var areas = [DriverNode]()
        func resolve(_ target: Any, requireFrame: Bool = true) throws -> DriverElement {
            var params = request.params; params["target"] = target
            return try fromCore { try core.resolveElement(params, request: request, requireFrame: requireFrame) }
        }
        func checkCheckout(_ node: DriverNode) throws {
            guard let checkoutURL = checkoutURL else { return }
            let attrs = try node.attributes([kAXRoleAttribute, kAXURLAttribute], request: request)
            let address = (attrs[kAXURLAttribute] as? URL)?.absoluteString ?? attrs[kAXURLAttribute] as? String
            let matches = attrs[kAXRoleAttribute] as? String == "AXLink" &&
                address?.utf8.elementsEqual(checkoutURL.utf8) == true
            driverInputDiagnostic(["event": "checkout-link", "version": 1, "call": request.id, "clause": 2, "count": matches ? 1 : 0])
            guard matches else { throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=checkout-link", site: .pointerTargetChanged) }
        }
        func checkClipboard(_ element: DriverElement, checkLabels: Bool) throws {
            guard !element.secure else { return }
            let node = element.node
            try fromCore {
                let names = checkLabels ? DriverKeyboard.clipboardMenuAttributes : Array(DriverKeyboard.clipboardMenuAttributes.prefix(4))
                try DriverKeyboard.refuseClipboardMenu(node.attributes(names, request: request, strict: checkLabels && element.role == kAXButtonRole),
                    layout: node.fake == nil ? nil : [:], checkLabels: checkLabels)
            }
        }
        func refuseDragField(_ node: DriverNode, role: String) throws {
            guard request.operation == "drag",
                  ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) else { return }
            // Use the fresh admission map's printed evidence without fetching field values.
            guard let map = core.maps[id],
                  let element = map.elements.values.first(where: { $0.node.same(node) }),
                  let line = map.text?.split(separator: "\n").first(where: {
                      $0.trimmingCharacters(in: .whitespaces).hasPrefix("\(element.number) ")
                  }) else { throw incompleteAncestry() }
            if line.range(of: #"(?i)password|passphrase|(?:^|,\s*)Value:\s*[•●*·]+(?:,|$)"#, options: .regularExpression) != nil {
                throw fault("SECURE_FIELD", "SECURE_FIELD")
            }
        }
        let revealPosts = revealedTarget == nil ? nil : DriverImageRevealTrace.Posts()
        var upNext = false, firstCoordinate = true
        let context = DriverPointerContext(window: window, geometry: geometry,
            validateRead: { try identity()
            }, resolveElement: { target in
                let element = try resolve(target)
                if request.operation == "drag" { dragElements.append(element) }
                if element.secure {
                    throw fault("SECURE_FIELD", "SECURE_FIELD")
                }
                let node = element.node
                try fromCore { try checkCheckout(node) }
                try refuseDragField(node, role: element.role)
                try checkClipboard(element, checkLabels: activation || request.operation == "drag" && !(args[0] is [Any]) &&
                    dragElements.count == 1 || element.role == kAXMenuItemRole)
                let webFrame = try ["click", "doubleClick", "rightClick"].contains(request.operation)
                    ? webTargetFrame(element, bound: bound, core: core, request: request) : nil
                if webFrame != nil { postsBefore = request.browserPostReceipt?.count ?? 0 }
                // The list may have sorted since the read. An element stays with its row in Finder and AppKit's and SwiftUI's lists
                // (raw look, 2026-12-26). Keep the read position if the row disappears, except for native menu clicks.
                // A closed menu leaves something else under the remembered point.
                let live = webFrame == nil ? (try? node.frame(request)).flatMap { validRect($0) ? $0 : nil } : nil
                let frame = try webFrame ?? live ?? element.frame ?? fromCore { try node.frame(request) }
                // A drag retains its source address. Inline clicks still use the document.
                let source = request.operation != "drag" || !(args[0] is [Any]) && dragElements.count == 1
                if source, let surface = element.surface, surface.menu {
                    // A wheel aims later, at the visible part of a list that can be longer than its menu.
                    let box = try? surface.node.frame(request), aim = request.operation == "scroll" ? box ?? frame : frame
                    guard live != nil, let match = core.inventory.menuWindow(pid: pid_t(pid), frame: box, point: CGPoint(x: aim.midX, y: aim.midY)) else {
                        throw fault("STALE_ELEMENT", "The open menu no longer identifies one window.")
                    }
                    if case let .popup(number, _) = match {
                        menuNumber = number
                        if request.operation != "scroll" { menuView = .menuView(surface.node, number) }
                    }
                }
                elementWitness = (node, element.role, frame, element)
                if let trace = request.pointerTrace, trace.frames.count < 2 {
                    trace.frames.append(DriverPointerTrace.rect(frame))
                    var visible = frame.intersection(rect), current = element
                    var scroller: DriverElement?
                    let map = core.maps[id]
                    for _ in 0..<66 {
                        if scroller == nil, scrollerRoles.contains(current.role) { scroller = current }
                        guard let parent = current.parent,
                              let next = map?.elements.values.first(where: { $0.node.same(parent) }),
                              next.depth < current.depth else { break }
                        if scroller?.role == "AXWebArea", next.role == "AXScrollArea", scroller?.node.same(current.node) == true { scroller = next }
                        if next.role != "AXWebArea", scrollerRoles.contains(next.role), let clip = next.frame {
                            visible = visible.intersection(clip)
                        }
                        current = next
                    }
                    trace.visible.append(DriverPointerTrace.rect(visible))
                    if trace.scroller < 0 { trace.scroller = scroller?.number ?? -1 }
                }
                request.actionEvent?.prepare(window: metadata, rect: frame)
                return frame
            }, checkBeforePost: {
                try fromCore { try request.check() }
                try identity()
                try fromCore(checkPerson)
            }, checkReleaseIdentity: {
                if let start = metadata["processStart"] as? String {
                    try fromCore { try core.inventory.checkProcess(pid_t(pid), start: start) }
                }
            }, remaining: { request.remaining },
            wait: { seconds in
                guard request.remaining > seconds + 0.05 else { throw fault("DEADLINE_EXCEEDED", "Pointer spacing exceeds the deadline.") }
                let until = ProcessInfo.processInfo.systemUptime + seconds
                while ProcessInfo.processInfo.systemUptime < until {
                    Thread.sleep(forTimeInterval: min(0.02, max(0, until - ProcessInfo.processInfo.systemUptime)))
                    try fromCore { try request.check() }
                    try fromCore(checkPerson)
                }
            }, admitInput: { _ = try fromCore { try request.admitInput() } }, actionPlan: { steps in
                request.actionEvent?.plan(steps.map { $0.event.point })
                if let trace = request.pointerTrace, let first = steps.first?.event.point {
                    trace.points = [first, request.operation == "drag" ? steps.last?.event.point : nil]
                        .compactMap { $0 }.map { [Double($0.x), Double($0.y)] }
                }
            }, checkCoordinate: { point, beforeHit in
                try beforeHit()
                let isSource = firstCoordinate && (reorder || args.first is [Any])
                let numbered = reorder && !(args[firstCoordinate ? 0 : 1] is [Any])
                firstCoordinate = false
                for attempt in 0...1 {
                    var windowGroup = false
                    if let node = try coordinateHit(point) {
                        if !numbered { request.coordinateVerifiedHit = node }
                        try fromCore {
                            // A hit can be a child of a menu item. Establish menu
                            // ancestry from structure before reading any labels.
                            var current = node, lineage: [DriverNode] = [], area: DriverNode?
                            var menuLineage: [DriverNode]? = nil, button = false
                            for depth in 0..<66 {
                                guard !lineage.contains(where: { $0.same(current) }) else { throw DriverFault("STALE_ELEMENT", site: .pointerStaleElement) }
                                lineage.append(current)
                                let structural = try current.attributes([kAXRoleAttribute, kAXSubroleAttribute,
                                    kAXMenuItemCmdCharAttribute, kAXMenuItemCmdVirtualKeyAttribute, kAXMenuItemCmdModifiersAttribute], request: request)
                                guard let role = structural[kAXRoleAttribute] as? String, !role.isEmpty else { throw incompleteAncestry() }
                                if reorder, area == nil, role == "AXWebArea" { area = current }
                                if role == "AXSecureTextField" || structural[kAXSubroleAttribute] as? String == "AXSecureTextField" {
                                    guard menuLineage == nil else { throw incompleteAncestry() }
                                    if ["click", "doubleClick", "rightClick"].contains(request.operation) ||
                                        request.operation == "drag" { throw DriverFault("SECURE_FIELD", site: .pointerSecureField) }
                                    return
                                }
                                try refuseDragField(current, role: role)
                                try DriverKeyboard.refuseClipboardMenu(structural, layout: current.fake == nil ? nil : [:], checkLabels: false)
                                if depth == 0 {
                                    button = role == "AXButton"
                                    windowGroup = reorder && attempt == 0 && role == "AXGroup"
                                }
                                // Prove the chain to a window/app, while keeping label
                                // reads inside the first menu ancestor as before.
                                if [kAXMenuItemRole, kAXMenuRole].contains(role), menuLineage == nil { menuLineage = lineage }
                                if [kAXWindowRole, kAXApplicationRole].contains(role) {
                                    break
                                }
                                let attrs = try current.attributes([kAXParentAttribute], request: request)
                                guard let raw = attrs[kAXParentAttribute] else { throw incompleteAncestry() }
                                if let fake = current.fake, let parent = fake[kAXParentAttribute] as? DriverObject {
                                    current = DriverNode(fake: parent, path: current.path.split(separator: "/").dropLast().joined(separator: "/"))
                                } else {
                                    guard CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { throw incompleteAncestry() }
                                    current = DriverNode(raw as! AXUIElement)
                                }
                                guard current.pid() == pid_t(pid) else { throw DriverFault("STALE_ELEMENT", site: .pointerStaleElement2) }
                                if depth == 65 { throw incompleteAncestry() }
                            }
                            windowGroup = windowGroup && lineage.count == 2 && current.same(bound.root)
                            if let area, current.same(bound.root),
                               !numbered || lineage.contains(where: { dragElements.last?.node.same($0) == true }) {
                                areas.append(area)
                            }
                            if request.operation == "drag", isSource {
                                for target in lineage.dropLast() {
                                    let labels = try target.attributes([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute], request: request, strict: true, optionalErrors: [kAXDescriptionAttribute])
                                    // The structural batch already checks menu key equivalents.
                                    try DriverKeyboard.refuseClipboardLabels(labels)
                                }
                            }
                            guard menuLineage != nil || activation && button else { return }
                            for target in menuLineage ?? [node] {
                                let labels = try target.attributes([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute], request: request, strict: true, optionalErrors: [kAXDescriptionAttribute])
                                try DriverKeyboard.refuseClipboardLabels(labels)
                            }
                        }
                    }
                    // After scrolling the first hit can stop at the window's content group.
                    // Recheck the same point once before any press. The group itself never qualifies.
                    if !windowGroup { break }
                    Thread.sleep(forTimeInterval: 0.02)
                }
            }, checkClickDown: { _, check in
                if checkoutURL != nil, let witness = elementWitness { try checkCheckout(witness.node) }
                try check()
            }, dispatch: { release, beforeSend, gatedSend in
                try fromCore { try request.personWatch?.admitPIDRoute() }
                // A finishing operation can skip its send (an interrupted unit or a
                // lane already released). Record a post only when the send ran.
                var sent = false
                func send() throws {
                    try gatedSend()
                    sent = true
                    request.recordBrowserPost()
                    if release != nil { pixelDown?() }
                    request.pointerTrace?.posted += 1
                    revealPosts?.note(down: release != nil, role: elementWitness?.role, request: request)
                }
                // ggconvB (D83). Every base registry check runs: Stop latch,
                // interrupted unit, witness, yield, ticket kind and beforeSend.
                // The gate's live reads run outside the registry lock.
                if let registry = request.inputRelease, upNext {
                    // An up runs inside the finishing registry operation, as in base:
                    // Stop, the witness and an interrupted unit decide before it, and
                    // the lane callback stays installed until the button is up. Its
                    // send only spends the Hold, with no gate reads under this lock.
                    // The person check can look up the app in front, so it runs before the lock.
                    try fromCore { try beforeSend?() }
                    try fromCore { try registry.runLegacyDispatch("pointer", release: nil, finishing: true) { try send() } }
                } else if let registry = request.inputRelease {
                    // The base checks without touching unit progress (ggate2's
                    // preflightGatedEffect); the gate records the effect and its
                    // Hold. A down then re-arms the pointer lane that Stop, yield
                    // and the belief deadline release, after the real dispatch.
                    try fromCore { try registry.preflightGatedEffect("pointer", beforeSend: beforeSend) }
                    try send()
                    if let release = release {
                        try fromCore {
                            try request.admittedGateInput?.validate(request, .pointer)
                            try registry.trackGatedPointerRelease(owner: request.inputTicketOwner, release: release)
                        }
                    }
                } else {
                    try beforeSend?()
                    try send()
                }
                _ = sent
            }, clearRelease: { request.inputRelease?.clear("pointer") }, unwindRelease: { release in
                defer { revealPosts?.flushDown(role: elementWitness?.role, request: request) }
                if let registry = request.inputRelease { try registry.unwind("pointer", release) } else { try release() }
                request.recordBrowserPost()
            }, beginUnit: { try request.beginPersonUnit() }, endUnit: { request.inputRelease?.endUnit() },
            personEpoch: { request.personWatch?.epoch ?? 0 })
        var routed = context
        if parsed.direction != nil {
            routed.scrollPoint = { frame in
                guard let row = elementWitness?.element else { return CGPoint(x: frame.midX, y: frame.midY) }
                let viewport = row.surface.flatMap { try? $0.node.frame(request) } ?? rect
                return wheelPoint(row, frame: frame, window: viewport, map: core.maps[id])
            }
        }
        if let direction = parsed.direction, metadata["bundleId"] as? String == "org.mozilla.firefox",
           !(args[0] is [Any]), let map = core.maps[id] {
            let target = try resolve(args[0])
            if !target.secure, let page = WebViewport(target, map: map, bounds: rect),
               let anchor = page.scrollAnchor(direction, amount: parsed.amount, pages: parsed.pages, request: request) {
                routed.scrollElement = { _ in
                    _ = try wheelStep(.zero, direction: direction, amount: parsed.amount, pages: parsed.pages, bounds: rect)
                    try checkClipboard(target, checkLabels: target.role == kAXMenuItemRole)
                    try context.checkBeforePost()
                    // The character aims at the page it scrolls, as the wheel route does.
                    request.actionEvent?.prepare(window: metadata, rect: page.viewport)
                    request.actionEvent?.plan([CGPoint(x: page.viewport.midX, y: page.viewport.midY)])
                    try reveal(anchor, request: request)
                    request.pointerTrace?.posted += 1
                    return ["window": metadata, "delivery": "sent-unverified", "retry": "read-first",
                            "personTookOver": false, "settled": false, "postedEvents": 1]
                }
            }
        }
        routed.markUp = { upNext = $0 }
        // ggconvB: the retained row or capture binding behind each gated post.
        // Built from the same witnesses the route checks above; it adds no authority.
        routed.gateTarget = { steps in
            func binding(_ argument: Any, endpoint: Int, point: CGPoint?) -> DriverPointerGateTarget.Binding {
                if argument is [Any] {
                    let delivered = driverInteger(request.params["coordinateReadId"]) ?? readID
                    return .capture(readID: delivered, hit: request.coordinateVerifiedHit)
                }
                if request.operation == "drag" {
                    // A mixed drag resolves only its numbered endpoint (Astra r1 #5).
                    let numbered = args.indices.prefix(2).filter { !(args[$0] is [Any]) }
                    guard dragElements.count == numbered.count, let slot = numbered.firstIndex(of: endpoint) else { return .unbound }
                    return .row(dragElements[slot], readID: readID)
                }
                return menuView ?? elementWitness.map { .row($0.element, readID: readID) } ?? .unbound
            }
            var target = DriverPointerGateTarget(operation: request.operation)
            target.request = request
            target.root = bound.root
            target.processStart = metadata["processStart"] as? String
            target.menuNumber = menuNumber
            target.start = binding(args[0], endpoint: 0, point: steps.first(where: { $0.event.type != .mouseMoved })?.event.point)
            if request.operation == "drag" { target.end = binding(args[1], endpoint: 1, point: steps.last?.event.point) }
            target.webRows = reorder
            return target
        }
        routed.recordCompletedClick = { steps in
            if request.operation != "rightClick", let point = steps.last?.event.point { core.lastClick = (id, point, ProcessInfo.processInfo.systemUptime) }
            if let map = core.maps[id], map.id == readID, map.root.same(bound.root) {
                request.confirmCompletedClick(bound, steps: steps, postsBefore: postsBefore, sequence: sequence)
            }
        }
        if checkoutURL != nil {
            routed.checkCheckoutLink = {
                guard let witness = elementWitness else { throw fault("STALE_ELEMENT", "STALE_ELEMENT") }
                try fromCore { try checkCheckout(witness.node) }
            }
        }
        if request.operation == "drag" {
            routed.dragReceipt = { request.pointerTrace?.dragReceipt(bounds: rect) }
        }
        guard reorder else { return routed }
        // Reject unsupported windows before aiming. Only after aiming can a hit see past a sibling window.
        let unavailable = DriverPointerFault(code: "ACTION_UNSUPPORTED", message: "Reorder unavailable.", pointerRefusal: "reorder")
        guard core.maps[id]?.elements.values.contains(where: { $0.role == "AXWebArea" }) == true,
              let bundle = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleURL,
              !DriverPage.shipsChromium(bundle, ifUnreadable: true) else { throw unavailable }
        routed.checkDrag = { _, _ in
            guard areas.count == 2, areas[0].same(areas[1]) else { throw unavailable }
        }
        return routed
    }

    static func coordinateParent(_ node: DriverNode, request: DriverRequest, before deadline: Double? = nil) throws -> DriverNode? {
        let attrs = try node.attributes([kAXParentAttribute], request: request, strict: true, before: deadline)
        if node.fake != nil, let parent = attrs[kAXParentAttribute] as? DriverObject {
            return DriverNode(fake: parent, path: node.path.split(separator: "/").dropLast().joined(separator: "/"))
        }
        guard let raw = attrs[kAXParentAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
        return DriverNode(raw as! AXUIElement)
    }

    static func coordinateDescendantDepth(_ hit: DriverNode, expected: DriverNode, request: DriverRequest) -> Int? {
        let previous = request.walkDeadline
        let end = ProcessInfo.processInfo.systemUptime + min(0.020, request.remaining)
        request.walkDeadline = min(previous ?? end, end)
        defer { request.walkDeadline = previous }
        var current = hit, seen = [hit]
        for depth in 1..<64 {
            guard ProcessInfo.processInfo.systemUptime < end,
                  let parent = try? coordinateParent(current, request: request),
                  !seen.contains(where: { $0.same(parent) }) else { return nil }
            if parent.same(expected) { return depth }
            seen.append(parent); current = parent
        }
        return nil
    }

    // Numeric codes keep provider-defined role strings and all labels private.
    // Zero is unknown. The first 12 codes cover the recorded Word tree roles.
    static let diagnosticRoles = ["AXWindow", "AXLayoutArea", "AXTextArea", "AXTextField", "AXButton",
        "AXGroup", "AXScrollArea", "AXStaticText", "AXMenu", "AXMenuItem", "AXMenuBar", "AXToolbar",
        "AXApplication", "AXWebArea", "AXCanvas", "AXImage", "AXSheet", "AXDialog", "AXComboBox", "AXSecureTextField"]
    static let diagnosticSubroles = ["AXStandardWindow", "AXDialog", "AXSecureTextField", "AXCloseButton",
        "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton", "AXUnknown"]
    static func coordinateObjectDiagnostic(expected: DriverElement, hit: DriverNode?, request: DriverRequest) {
        guard !request.coordinateDiagnosticEmitted else { return }
        request.coordinateDiagnosticEmitted = true
        func code(_ value: String?, _ names: [String]) -> Int { value.flatMap { names.firstIndex(of: $0) }.map { $0 + 1 } ?? 0 }
        func frame(_ value: CGRect?) -> Any {
            guard let r = value, validRect(r) else { return NSNull() }
            return [Double(r.minX), Double(r.minY), Double(r.width), Double(r.height)]
        }
        // One bounded batch. This reads no title, value, label or identifier.
        let attrs = try? hit?.attributes([kAXRoleAttribute, kAXSubroleAttribute, kAXPositionAttribute, kAXSizeAttribute], request: request)
        let actualFrame = attrs.flatMap { try? hit?.frame(request, cached: $0) }
        driverInputDiagnostic(["event": "coordinate-object", "equal": hit.map { expected.node.same($0) ? 1 : 0 } ?? -1,
            "expectedRole": code(expected.role, diagnosticRoles), "expectedSubrole": code(expected.subrole, diagnosticSubroles),
            "expectedFrame": frame(expected.frame), "hitRole": code(attrs?[kAXRoleAttribute] as? String, diagnosticRoles),
            "hitSubrole": code(attrs?[kAXSubroleAttribute] as? String, diagnosticSubroles), "hitFrame": frame(actualFrame ?? nil)])
    }

    static func coordinateAttributes(for role: String) -> [String] {
        guard ["AXTextArea", "AXTextField", "AXLayoutArea", "AXScrollArea", "AXWebArea"].contains(role) else {
            return driverCoordinateAttributes
        }
        return driverCoordinateAttributes.filter {
            ![kAXValueAttribute, kAXSelectedAttribute, kAXFocusedAttribute].contains($0)
        }
    }

    static func stableCoordinateIdentity(_ identity: [String: String], role: String) -> [String: String] {
        identity.filter { coordinateAttributes(for: role).contains($0.key) }
    }

    static func coordinateCaptureMatches(_ before: DriverReadMap, _ after: DriverReadMap) -> Bool {
        !before.truncated && !after.truncated && before.root.same(after.root) &&
        before.processStart == after.processStart && before.elements.count == after.elements.count &&
        before.elements.allSatisfy { number, element in
            guard let next = after.elements[number], let frame = element.frame else { return false }
            return element.node.same(next.node) && element.role == next.role && element.subrole == next.subrole &&
                frame == next.frame && element.depth == next.depth && element.secure == next.secure &&
                stableCoordinateIdentity(element.coordinateIdentity, role: element.role) == stableCoordinateIdentity(next.coordinateIdentity, role: next.role)
        }
    }

    static func checkedCoordinateHit(_ status: AXError, _ node: DriverNode?) throws -> DriverNode? {
        guard status == .success else { throw fault("AX_UNAVAILABLE", "The coordinate target could not be checked.") }
        guard node != nil else { throw fault("AX_UNAVAILABLE", "The coordinate target could not be checked.") }
        return node
    }
}
#endif

// Available to the standalone planner without importing the tree adapter.
private func driverFocusedTarget(_ target: [String: Any]) -> Bool {
    guard target.count == 1, let value = target["focused"] as? NSNumber else { return false }
    return CFGetTypeID(value) == CFBooleanGetTypeID() && value.boolValue
}


#if !SLEIGHT_POINTER_STANDALONE
extension DriverPointer {
    // Use retained ancestry for addressing. A web area can report document
    // bounds, so its enclosing scroll area and window also clip the viewport.
    private struct WebViewport {
        let web: DriverElement
        let viewport: CGRect
        let rows: [DriverSettleNodeKey: DriverElement]

        init?(_ target: DriverElement, map: DriverReadMap, bounds: CGRect) {
            guard map.elements.values.contains(where: { $0.role == "AXWebArea" }) else { return nil }
            let rows = Dictionary(map.elements.values.map { (DriverSettleNodeKey(node: $0.node), $0) },
                                  uniquingKeysWith: { first, _ in first })
            var row = target, clip = bounds, page: DriverElement?
            if row.role == "AXScrollArea" {
                page = rows.values.first { $0.role == "AXWebArea" && $0.parent?.same(target.node) == true }
                if let page { row = page }
            }
            while true {
                if row.role == "AXWebArea", page == nil { page = row }
                if ["AXWebArea", "AXScrollArea"].contains(row.role), let frame = row.frame, validRect(frame) {
                    clip = clip.intersection(frame)
                }
                guard let parent = row.parent, let next = rows[DriverSettleNodeKey(node: parent)],
                      next.depth < row.depth else { break }
                row = next
            }
            guard let page, validRect(clip) else { return nil }
            web = page; viewport = clip; self.rows = rows
        }

        // A PID wheel may be ignored in background Firefox. Ask the page
        // itself to reveal a row near the requested leading/trailing edge.
        func scrollAnchor(_ direction: String, amount: Double, pages: Bool, request: DriverRequest) -> DriverElement? {
            let horizontal = direction == "left" || direction == "right"
            let forward = direction == "right" || direction == "down"
            let extent = horizontal ? viewport.width : viewport.height
            let distance = amount * (pages ? extent : 1)
            var best: DriverElement?, error = Double.infinity, shift: Double?
            for candidate in rows.values.sorted(by: { $0.number < $1.number }) {
                guard candidate.role != "AXWebArea", !candidate.secure, candidate.secondary.values.contains("AXScrollToVisible"),
                      let frame = candidate.frame, validRect(frame),
                      (horizontal ? frame.width : frame.height) <= extent else { continue }
                var row = candidate
                while let parent = row.parent, let next = rows[DriverSettleNodeKey(node: parent)], next.depth < row.depth {
                    row = next
                    if row.role == "AXWebArea" { break }
                }
                guard row.node.same(web.node) else { continue }
                // Consecutive scrolls can share a read. Translate the recorded
                // rows by the movement of one content row, without a tree walk.
                if shift == nil, let live = try? candidate.node.frame(request) {
                    shift = horizontal ? live.midX - frame.midX : live.midY - frame.midY
                }
                let edge = horizontal
                    ? (forward ? frame.maxX - viewport.maxX : viewport.minX - frame.minX)
                    : (forward ? frame.maxY - viewport.maxY : viewport.minY - frame.minY)
                let delta = edge + (forward ? 1 : -1) * (shift ?? 0)
                let miss = abs(delta - distance)
                if delta > 0, miss < error { best = candidate; error = miss }
            }
            return best
        }
    }

    private static func reveal(_ row: DriverElement, request: DriverRequest) throws {
        try request.admitInput()
        _ = try DriverGate.post(.ax(row.node, .scrollToVisible), request.requireGateTicket())
        request.recordBrowserPost()
    }

    static func webTargetFrame(_ element: DriverElement, bound: DriverBoundWindow,
                               core: DriverCore, request: DriverRequest) throws -> CGRect? {
        guard let id = bound.window["windowId"] as? String, let map = core.maps[id],
              let bounds = driverRect(bound.window["bounds"]),
              let page = WebViewport(element, map: map, bounds: bounds) else { return nil }
        // A preceding fillBatch choice may already have shifted this row.
        guard let frame = (try? element.node.frame(request)) ?? element.frame else { return nil }
        guard !contains(page.viewport, CGPoint(x: frame.midX, y: frame.midY)),
              element.secondary.values.contains("AXScrollToVisible") else { return frame }
        // An option can ignore the reveal. Its list takes it and brings the option along.
        let list = element.role != "AXStaticText" ? nil : map.elements.values.first {
            $0.role == "AXList" && element.parent?.same($0.node) == true && $0.secondary.values.contains("AXScrollToVisible")
        }
        var moved = frame
        for row in [element, list].compactMap({ $0 }) where !contains(page.viewport, CGPoint(x: moved.midX, y: moved.midY)) {
            try reveal(row, request: request)
            // Firefox can return before its content process has moved the row.
            // Only resample position, never repeat the action or renumber the map.
            moved = try element.node.frame(request)
            for _ in 0..<10 {
                guard request.remaining > 0.1 else { break }
                try request.check()
                Thread.sleep(forTimeInterval: 0.01)
                let previous = moved
                moved = try element.node.frame(request)
                if moved == previous, contains(page.viewport, CGPoint(x: moved.midX, y: moved.midY)) { break }
            }
        }
        return moved
    }

    // A web document can report rectangles behind the browser toolbar. The
    // retained ancestry identifies web targets, and live clip frames that show the
    // point outside the visible web area send the click to the reveal path. Missing
    // ancestry or unreadable frames leave the click as planned (strip2 F7).
    static func webClickIsClipped(_ point: CGPoint?, element: DriverElement?, bound: DriverBoundWindow,
                                  core: DriverCore, request: DriverRequest) throws -> Bool {
        guard ["click", "doubleClick", "rightClick"].contains(request.operation),
              let point = point, let element = element else { return false }
        guard let id = bound.window["windowId"] as? String, let map = core.maps[id], map.root.same(bound.root) else { return false }
        var row = element, unproven = false; let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:))
        for _ in 0..<66 {
            if row.role == "AXWebArea" { break }
            guard let parent = row.parent else { return false } // A dropped retained ancestor goes to the live chain.
            guard let next = map.elements.values.first(where: { $0.node.same(parent) }), next.depth < row.depth else { unproven = true; break }
            row = next
        }
        let webNode = unproven ? pid.flatMap { try? pointerChain(element.node, root: bound.root, pid: $0, map: map, request: request) }?.first(where: { $0.role == "AXWebArea" })?.node : row.role == "AXWebArea" ? row.node : nil
        guard let webNode = webNode else { return false }
        guard let pid = pid,
              let bounds = driverRect(bound.window["bounds"]), validRect(bounds),
              let chain = try? pointerChain(element.node, root: bound.root, pid: pid, map: map, request: request),
              chain.contains(where: { $0.role == "AXWebArea" && $0.node.same(webNode) }) else { return false }
        for clip in chain where clip.role == "AXWebArea" || clip.role == "AXScrollArea" {
            guard let frame = try? clip.node.frame(request), validRect(frame) else { return false }
            if !contains(frame, point) { return true }
        }
        return !contains(bounds, point)
    }

    private static func clickTargetFrame(_ element: DriverElement, bound: DriverBoundWindow,
                                         core: DriverCore, request: DriverRequest) throws -> CGRect {
        let frame = try fromCore { try element.node.frame(request) }
        let point = CGPoint(x: frame.midX, y: frame.midY)
        // Leave the existing outside-window recovery in charge of those targets.
        if let bounds = driverRect(bound.window["bounds"]), contains(bounds, point),
           try webClickIsClipped(point, element: element, bound: bound, core: core, request: request) {
            throw fault("POINT_OUTSIDE_WEB_AREA", "The element center is outside the visible web area.")
        }
        return frame
    }
}

enum DriverImageRevealTrace {
    enum Phase: Int { case plan = 1, revealed, hit, down, up }

    static func applies(_ role: String?, request: DriverRequest) -> Bool {
        guard role == "AXImage", request.operation == "click",
              let args = request.params["args"] as? [Any], args.count == 1 else { return false }
        return driverInteger(args[0]) != nil
    }

    static func record(_ phase: Phase, request: DriverRequest, identity: Int = 0, geometry: Int = 0,
                       hitRole: Int = 0, targetGeometry: Int = 0) {
        driverInputDiagnostic(["event": "image-reveal", "version": 1, "call": request.id, "phase": phase.rawValue,
            "targetRole": DriverAXComparison.role("AXImage"), "hitRole": hitRole, "identity": identity,
            "geometry": geometry, "targetGeometry": targetGeometry])
    }

    final class Posts {
        private var downReceipt: (count: Int, last: Double)?
        private var downPosted = false

        func note(down: Bool, role: String?, request: DriverRequest) {
            if down {
                downReceipt = request.browserPostReceipt
                downPosted = true
                return
            }
            flushDown(role: role, request: request)
            DriverWebRevealTrace.record(.up, role: role, request: request)
            if applies(role, request: request) { record(.up, request: request) }
        }

        func flushDown(role: String?, request: DriverRequest) {
            guard downPosted else { return }
            downPosted = false
            DriverWebRevealTrace.emit(.down, role: role, request: request, receipt: downReceipt)
            if applies(role, request: request) { record(.down, request: request) }
        }
    }
}

// Evidence for the original reveal path. Frame comparisons and the
// click-only receipt never grant input authority.
enum DriverWebRevealTrace {
    enum Phase: Int { case scroll = 1, firstRead, finalRead, hit, down, up }
    private static let targetRoles = ["AXButton": 5, "AXStaticText": 8, "AXImage": 16, "AXComboBox": 19,
                                      "AXRadioButton": 24, "AXPopUpButton": 25]

    static func applies(_ role: String?, request: DriverRequest) -> Bool {
        guard let role = role, targetRoles[role] != nil, request.operation == "click",
              let args = request.params["args"] as? [Any], args.count == 1 else { return false }
        return driverInteger(args[0]) != nil
    }

    static func frame(of element: DriverElement, in map: DriverReadMap) -> CGRect? {
        guard let row = map.elements[element.number], row.node.same(element.node) else { return nil }
        return row.frame
    }

    static func movement(_ frame: CGRect?, from previous: CGRect?) -> Int {
        guard let frame = frame, let previous = previous,
              DriverPointer.validRect(frame), DriverPointer.validRect(previous) else { return 0 }
        return frame == previous ? 1 : 2
    }

    static func read(_ phase: Phase, element: DriverElement, map: DriverReadMap, previous: CGRect?, request: DriverRequest) {
        guard applies(element.role, request: request) else { return }
        record(phase, role: element.role, request: request, verdict: 1, movement: movement(frame(of: element, in: map), from: previous))
    }

    static func record(_ phase: Phase, role: String?, request: DriverRequest, verdict: Int = 0, hitRole: Int = 0, movement: Int = 0) {
        emit(phase, role: role, request: request, receipt: request.browserPostReceipt, verdict: verdict, hitRole: hitRole, movement: movement)
    }

    static func emit(_ phase: Phase, role: String?, request: DriverRequest, receipt: (count: Int, last: Double)?,
                     verdict: Int = 0, hitRole: Int = 0, movement: Int = 0) {
        guard applies(role, request: request), let role = role, let targetRole = targetRoles[role] else { return }
        let afterMs = receipt.map { Int(min(600_000, max(0, (ProcessInfo.processInfo.systemUptime - $0.last) * 1000))) } ?? -1
        driverInputDiagnostic(["event": "web-reveal", "version": 1, "call": request.id, "phase": phase.rawValue,
            "targetRole": targetRole, "hitRole": hitRole, "verdict": verdict, "movement": movement,
            "posts": receipt.map { min(255, $0.count) } ?? -1, "afterMs": afterMs])
    }
}
#endif
