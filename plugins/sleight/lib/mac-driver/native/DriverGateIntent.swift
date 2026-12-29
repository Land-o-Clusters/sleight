import Foundation
import CoreGraphics

// Route operands. These are proposals; a Ticket still binds them to the
// original request and a fresh read before any dispatch can take place.
enum Intent {
    case key(KeyStroke)
    case text(UnicodeChunk)
    case modifier(ModifierKey)
    case selectKey(DriverClosedSelectKeys.GateKey)
    case click(Button, ClickCount, WindowPoint, PointerTarget)
    case drag(DragPlan)
    case wheel(WindowPoint, ScrollDelta)
    case statusItem(DriverNode)
    case ax(DriverNode, AXEffect)
    case activation(witnessStarted: Double?)
    case selectWindow(SelectStep)
    case launch(DiskIdentity)
    case openDocument(DiskIdentity, URL)
    case rendererMode(Bool, attribute: DriverGateRendererAttribute? = nil)
    case restoreFront(ArmedRestore)
    case textMove(TextMovePlan)

}

struct KeyStroke {
    let keyCode: Int
    let flags: UInt64
    var receiver: DriverKeyboardReceiverProof = .unsampled
    var sampleDeadline: Double? = nil
}

struct UnicodeChunk {
    enum Source {
        case layout
        case verified(DriverTextSnapshot)
        case strict(DriverTextSnapshot)
    }
    let text: String
    var keyCode: Int = 0
    var flags: UInt64 = 0
    var receiver: DriverKeyboardReceiverProof = .unsampled
    var source: Source = .layout
    var sampleDeadline: Double? = nil
}

struct ModifierKey {
    enum Edge: String { case flagsChanged, keyDown }
    let keyCode: Int
    let mask: UInt64
    let flags: UInt64
    var receiver: DriverKeyboardReceiverProof = .unsampled
    var edge: Edge = .flagsChanged
    var sampleDeadline: Double? = nil
}

enum DriverKeyboardReceiverProof {
    case unsampled
    case responder(CFTypeRef, root: CFTypeRef?)
    case appCommand(DriverKeyboardMenuMatch)
}
enum DriverGateFocusPurpose {
    case focusForValueFallback(DriverGateAXValue)
    case accessibilityFocus
}

enum Button: Int {
    case left, right, middle
}

struct ClickCount {
    let count: Int
    var ordinal: Int = 1
    var command = false
}

struct WindowPoint {
    let screen: CGPoint
    let captureFrame: CGRect
    var surface: (node: DriverNode, menu: Bool)? = nil
    var menuNumber: UInt32?
}

enum PointerTarget {
    case coordinate
    case numbered(DriverNode)
    case menuView(DriverNode, UInt32)
    case focusForTyping(DriverNode)
}

struct DragPlan {
    enum Phase { case move, down, drag }
    let phase: Phase
    let point: WindowPoint
    let target: PointerTarget
    var source: WindowPoint? = nil
    var destination: WindowPoint? = nil
    var ordinal = 0
    var webRows = false
}

struct ScrollDelta {
    let x: Int32
    let y: Int32
}

enum AXEffect {
    case press, commandPress, showMenu, confirm, cancel, scrollToVisible
    // X9 (ggconvC menu checkpoint): performSecondaryAction's show-menu label on a collapsed Safari page select opens
    // it with its primary press. A purpose of its own, so `.press` stays scoped to ordinary clicks and the reviewed
    // grants.
    case safariPopupOpen
    case showAlternateUI, showDefaultUI, raise, secondary(String)
    case setValue(DriverGateAXValue), setFocused(DriverGateFocusPurpose), setSelectedRange(CFRange), setSelectedText(String)
    case setSelected(Bool), setScrollBar(Double), setMain
}

enum DriverGateAXValue: Equatable {
    case text(String)
    case number(Double)
    case boolean(Bool)

    init?(_ value: Any) {
        if let text = value as? String { self = .text(text); return }
        guard let number = value as? NSNumber, number.doubleValue.isFinite else { return nil }
        self = CFGetTypeID(number) == CFBooleanGetTypeID() ? .boolean(number.boolValue) : .number(number.doubleValue)
    }
}

enum SelectStep {
    case main
    case raise
}

enum DriverGateRendererAttribute: String {
    case manualAccessibility = "AXManualAccessibility"
    case enhancedUserInterface = "AXEnhancedUserInterface"
}

// gopen5 (sleight-arch ruling 1): background Firefox exposes its window chrome to AX only while
// AXEnhancedUserInterface is on. Its open holds that one attribute from before Cmd+T through Return: a begin request
// enables it and an end request restores it, both under the parent's renderer lease. A -25208 write counts as
// attempted, never as confirmed; the renderer service confirms each side by the chrome's effect.
#if !SLEIGHT_DRIVER_GATE_MINIMAL
struct DriverRendererHold {
    enum Phase: String { case begin, end }
    static let bundle = "org.mozilla.firefox"
    static let attribute = DriverGateRendererAttribute.enhancedUserInterface
    let lease: DriverRendererWireLease
    let phase: Phase
    static func envelope(_ params: DriverObject) throws -> DriverRendererHold {
        guard let args = params["args"] as? [Any], args.count == 1, let object = args[0] as? DriverObject,
              Set(object.keys) == ["lease", "hold"], let raw = object["hold"] as? String, let phase = Phase(rawValue: raw) else {
            throw DriverFault("INVALID_PARAMS", site: .gateRendererHoldInvalidParams)
        }
        return .init(lease: try DriverRendererWireLease(object["lease"]), phase: phase)
    }
}
#endif

struct DiskIdentity {
    let bundle: String
    let location: URL
    let executable: URL
    let verifiedIdentity: DriverAppIdentity?

    init(bundle: String, location: URL, executable: URL, verifiedIdentity: DriverAppIdentity? = nil) {
        self.bundle = bundle; self.location = location; self.executable = executable
        self.verifiedIdentity = verifiedIdentity
    }

    init(_ identity: DriverAppIdentity) {
        self.init(bundle: identity.bundleId, location: URL(fileURLWithPath: identity.path),
                  executable: URL(fileURLWithPath: identity.executablePath), verifiedIdentity: identity)
    }
}

struct ArmedRestore: Equatable {
    let previousPID: pid_t
    let previousStart: String
    let ownedPID: pid_t
    let ownedStart: String
    let activationRevision: UInt64
    let spaceRevision: UInt64
    let armedAt: Double?
    let token: String?

    init(previousPID: pid_t, previousStart: String, ownedPID: pid_t, ownedStart: String,
         activationRevision: UInt64, spaceRevision: UInt64, armedAt: Double? = nil, token: String? = nil) {
        self.previousPID = previousPID; self.previousStart = previousStart
        self.ownedPID = ownedPID; self.ownedStart = ownedStart
        self.activationRevision = activationRevision; self.spaceRevision = spaceRevision
        self.armedAt = armedAt
        self.token = token
    }
}

struct TextMovePlan {
    enum Step {
        case selectRange(CFRange)
        case replace(String)
        case reselect(CFRange)
    }
    let source: DriverBoundWindow
    let destination: DriverBoundWindow
    let field: DriverNode
    let step: Step
    let stage: DriverMoveStage
}

enum DriverOutcome {
    case result(DriverObject)
    case fault(DriverFault)
}

struct DriverGateRuntime {
    let core: DriverCore
    let stop: DriverUserStop
    let releases: DriverInputRelease
    let desktopRevision: UInt64

    init(core: DriverCore, stop: DriverUserStop, releases: DriverInputRelease, desktopRevision: UInt64? = nil) {
        self.core = core
        self.stop = stop
        self.releases = releases
        self.desktopRevision = desktopRevision ?? core.gateRestoreRevisions().space
    }

    var desktopChanged: Bool { desktopRevision != core.gateRestoreRevisions().space }

    func checkDesktop() throws {
        if desktopChanged { throw core.desktopRefusal("desktop-changed") }
    }
}
