// Original sleight source. UI choices come only from native button/menu events.
// No accessibility grant, synthetic input, browser launch or page bridge.
// With --hand the same binary is the ghost hand's host instead: it only draws, and never writes stdout.
// Compile with character-stage.swift.
import AppKit
import Foundation
import CoreFoundation
import QuartzCore
import ImageIO
import Carbon.HIToolbox
import ObjectiveC
import Darwin
import os.log
import LocalAuthentication
import CryptoKit

// BEGIN PERSON INPUT
private var consentFeedbackKey: UInt8 = 0
private var consentArmingKey: UInt8 = 0
// Match the Windows card interval. Compare the input's timestamp, including queued input.
let consentArmingDelay: TimeInterval = 0.5
final class ConsentArming {
    private(set) var presentedAt = Double.infinity
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []
    init(_ window: NSWindow) {
        func observe(_ center: NotificationCenter, _ name: Notification.Name, object: AnyObject? = nil, activation: Bool = false) {
            let token = center.addObserver(forName: name, object: object, queue: nil) { [weak self, weak window] _ in
                guard let self = self, let window = window, window.isVisible else { return }
                if activation { self.activated(window) } else { self.presented() }
            }
            observers.append((center, token))
        }
        observe(.default, NSWindow.didBecomeKeyNotification, object: window, activation: true)
        observe(.default, NSApplication.willBecomeActiveNotification, activation: true)
        observe(.default, NSApplication.didBecomeActiveNotification, activation: true)
        observe(.default, NSWindow.didChangeOcclusionStateNotification, object: window)
        observe(NSWorkspace.shared.notificationCenter, NSWorkspace.activeSpaceDidChangeNotification)
        observe(NSWorkspace.shared.notificationCenter, NSWorkspace.sessionDidBecomeActiveNotification)
        observe(DistributedNotificationCenter.default(), Notification.Name("com.apple.screenIsUnlocked"))
    }
    deinit { for (center, observer) in observers { center.removeObserver(observer) } }
    func presented(at timestamp: Double = ProcessInfo.processInfo.systemUptime) { presentedAt = timestamp }
    private func activated(_ window: NSWindow) {
        if !activationExempts(window) { presented() }
    }
    private func activationExempts(_ window: NSWindow, now: Double = ProcessInfo.processInfo.systemUptime) -> Bool {
        var path = "current-event", began: Double?
        if let event = NSApp.currentEvent, [.leftMouseDown, .leftMouseUp].contains(event.type) {
            // Never let an invalid mouse event fall through to the HID fallback or reuse an earlier down.
            if event.type == .leftMouseDown, event.window === window,
                event.timestamp.isFinite, event.timestamp >= 0, event.timestamp <= now,
                now - event.timestamp < 1, personInput(event.cgEvent) {
                began = event.timestamp
            }
        } else {
            // NSAlert activation can carry an app-defined event instead of the activating click.
            path = "hid"
            let age = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown)
            if age.isFinite, age >= 0, age < 0.1, window.frame.contains(NSEvent.mouseLocation),
                NSWindow.windowNumber(at: NSEvent.mouseLocation, belowWindowWithWindowNumber: 0) == window.windowNumber {
                began = now - age
            }
        }
        // Neither path grants consent. Dispatch still validates the actual down and up independently.
        let exempt = began.map { $0 >= presentedAt + consentArmingDelay } ?? false
        let message = "CONSENT_ACTIVATION path=\(path) exempt=\(exempt)"
        os_log("%{public}@", log: OSLog(subsystem: "com.sleight.consent", category: "input"), type: .info, message)
        FileHandle.standardError.write(Data("sleight consent: \(message)\n".utf8))
        return exempt
    }
    func accepts(_ event: NSEvent) -> Bool { event.timestamp >= presentedAt + consentArmingDelay }
}
func consentArming(_ window: NSWindow) -> ConsentArming {
    if let arming = objc_getAssociatedObject(window, &consentArmingKey) as? ConsentArming { return arming }
    let arming = ConsentArming(window)
    objc_setAssociatedObject(window, &consentArmingKey, arming, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return arming
}
let consentInputMessage = "This button needs your own click or key press."
let consentTimingMessage = "Too soon: try again."
func refuseConsentInput(_ button: NSButton? = nil, tooSoon: Bool = false) {
    if let button = button, let label = objc_getAssociatedObject(button, &consentFeedbackKey) as? NSTextField {
        label.stringValue = tooSoon ? consentTimingMessage : consentInputMessage
    }
    let reason = tooSoon ? "CONSENT_TOO_SOON" : "PERSON_INPUT_REQUIRED"
    os_log("%{public}@", log: OSLog(subsystem: "com.sleight.consent", category: "input"), type: .error, reason)
    FileHandle.standardError.write(Data("sleight consent refused: \(reason)\n".utf8))
}
// Source state alone is insufficient: a poster can select the HID state table too.
func personInput(_ event: CGEvent?) -> Bool {
    guard let event = event, [.leftMouseDown, .leftMouseUp, .keyDown, .keyUp].contains(event.type),
        event.getIntegerValueField(.eventSourceStateID) == Int64(CGEventSourceStateID.hidSystemState.rawValue),
        event.getIntegerValueField(.eventSourceUserData) == 0 else { return false }
    let pid = event.getIntegerValueField(.eventSourceUnixProcessID)
    if pid == 0 { return true }
    guard pid > 0, pid <= Int64(Int32.max) else { return false }
    var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(Int32(pid), &path, UInt32(path.count)) > 0 else { return false }
    // Canonicalize process paths through filesystem metadata only, without loading a file or resource.
    let systemServer = ("/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer" as NSString).resolvingSymlinksInPath
    return (String(cString: path) as NSString).resolvingSymlinksInPath == systemServer
}
// One activation rule for consent, the cursor picker and the pause control. AX entry points refuse separately,
// even if AppKit still has a fresh hardware event from an earlier interaction.
private var personSpentByWindow: [Int: Double] = [:]
func personActivation(_ event: NSEvent?, windowMatches: Bool, keyboard: Bool = true,
    highlighted: Bool = true, accessibility: Bool = false, now: Double = ProcessInfo.processInfo.systemUptime,
    windowNumber: Int? = nil, consent: Bool = false) -> Bool {
    guard !accessibility, let event = event, windowMatches,
        event.timestamp.isFinite, event.timestamp >= 0, event.timestamp <= now, now - event.timestamp < 5,
        let cg = event.cgEvent, (consent || cg.getIntegerValueField(.eventSourceUnixProcessID) == 0), personInput(cg) else { return false }
    // Consent retains WindowServer provenance. A repeated key-down can never confirm.
    if consent {
        guard !(event.type == .keyDown && event.isARepeat),
            keyboard || [.leftMouseDown, .leftMouseUp].contains(event.type) else { return false }
    } else {
        guard event.type == .leftMouseUp || keyboard && highlighted && event.type == .keyDown && !event.isARepeat && [36, 49, 76].contains(event.keyCode) else { return false }
    }
    let window = windowNumber ?? event.windowNumber
    guard event.timestamp > (personSpentByWindow[window] ?? -Double.infinity) else { return false }
    personSpentByWindow[window] = event.timestamp
    return true
}
func personActivation(_ event: NSEvent?, in window: NSWindow?, keyboard: Bool = true, highlighted: Bool = true, consent: Bool = false) -> Bool {
    guard let window = window else { return false }
    return personActivation(event, windowMatches: event?.window === window, keyboard: keyboard, highlighted: highlighted, windowNumber: window.windowNumber, consent: consent)
}
func personChoice(_ kind: String, _ choice: String) -> Bool {
    if ["cancel", "decline"].contains(choice) { return false }
    if choice == "session" { return kind == "glide-app" }
    // A debugger's Once is also a consent to debugging.
    return choice == "always" || ["action", "debugger", "relaunch", "opt-in", "resume", "turbo-off", "handoff"].contains(kind)
}
// NSAlert owns its NSButtons and their private subclasses. Add guarded input overrides to a zero-storage runtime
// subclass of the actual button class, preserving its layout, key equivalents and original modal action.
func refuseAccessibilityPress(_ button: NSButton) -> Bool {
    guard let base = object_getClass(button) else { return false }
    // Layout may have put a KVO subclass above ours. Never replace that observer's class.
    var ancestor: AnyClass? = base
    while let next = ancestor {
        if NSStringFromClass(next).hasPrefix("SleightPersonInput_") { return true }
        ancestor = class_getSuperclass(next)
    }
    let name = "SleightPersonInput_" + NSStringFromClass(base)
    if let guarded = NSClassFromString(name) { object_setClass(button, guarded); return true }
    let selector = #selector(NSButton.accessibilityPerformPress)
    let legacySelector = #selector(NSButton.accessibilityPerformAction(_:))
    guard let method = class_getInstanceMethod(base, selector), let types = method_getTypeEncoding(method),
        let legacy = class_getInstanceMethod(base, legacySelector), let legacyTypes = method_getTypeEncoding(legacy),
        let guarded = objc_allocateClassPair(base, name, 0) else { return false }
    let reject: @convention(block) (AnyObject) -> Bool = { sender in refuseConsentInput(sender as? NSButton); return false }
    let implementation = imp_implementationWithBlock(reject)
    typealias LegacyAction = @convention(c) (AnyObject, Selector, NSString) -> Void
    let previous = unsafeBitCast(method_getImplementation(legacy), to: LegacyAction.self)
    let rejectLegacy: @convention(block) (AnyObject, NSString) -> Void = { sender, action in
        if action as String == NSAccessibility.Action.press.rawValue { refuseConsentInput(sender as? NSButton) }
        else { previous(sender, legacySelector, action) }
    }
    let legacyImplementation = imp_implementationWithBlock(rejectLegacy)
    let mouseSelector = #selector(NSButton.mouseDown(with:))
    let firstSelector = #selector(NSButton.acceptsFirstMouse(for:))
    guard let mouseMethod = class_getInstanceMethod(base, mouseSelector), let mouseTypes = method_getTypeEncoding(mouseMethod),
        let firstMethod = class_getInstanceMethod(base, firstSelector), let firstTypes = method_getTypeEncoding(firstMethod) else {
        imp_removeBlock(implementation); imp_removeBlock(legacyImplementation); objc_disposeClassPair(guarded); return false
    }
    typealias MouseDown = @convention(c) (AnyObject, Selector, NSEvent) -> Void
    let previousMouse = unsafeBitCast(method_getImplementation(mouseMethod), to: MouseDown.self)
    let mouse: @convention(block) (NSButton, NSEvent) -> Void = { sender, event in
        if let action = sender.target as? ConsentInputAction {
            action.trackMouseDown(event) { previousMouse(sender, mouseSelector, event) }
        } else { previousMouse(sender, mouseSelector, event) }
    }
    let first: @convention(block) (NSButton, NSEvent?) -> Bool = { _, _ in true }
    let mouseImplementation = imp_implementationWithBlock(mouse), firstImplementation = imp_implementationWithBlock(first)
    guard class_addMethod(guarded, selector, implementation, types),
        class_addMethod(guarded, legacySelector, legacyImplementation, legacyTypes),
        class_addMethod(guarded, mouseSelector, mouseImplementation, mouseTypes),
        class_addMethod(guarded, firstSelector, firstImplementation, firstTypes) else {
        for imp in [implementation, legacyImplementation, mouseImplementation, firstImplementation] { imp_removeBlock(imp) }
        objc_disposeClassPair(guarded); return false
    }
    objc_registerClassPair(guarded)
    object_setClass(button, guarded)
    return true
}
final class ConsentInputAction: NSObject {
    weak var button: NSButton?
    weak var typing: ConsentTyping?
    let originalTarget: AnyObject?, originalAction: Selector?
    let currentEvent: () -> NSEvent?
    let mouseOnly: Bool
    private var mouseDown: NSEvent?
    init(_ button: NSButton, mouseOnly: Bool = false, currentEvent: @escaping () -> NSEvent? = { NSApp.currentEvent }) {
        self.button = button
        originalTarget = button.target; originalAction = button.action; self.currentEvent = currentEvent; self.mouseOnly = mouseOnly
        super.init()
        if let window = button.window { _ = consentArming(window) }
        // Failure leaves the protected button disabled. It must never fall back to the unguarded action.
        guard refuseAccessibilityPress(button) else { button.isEnabled = false; refuseConsentInput(button); return }
        button.target = self; button.action = #selector(press(_:))
        button.sendAction(on: .leftMouseUp)
    }
    func trackMouseDown(_ event: NSEvent, perform: () -> Void) {
        // AppKit may end tracking without dispatching an action. Refuse a posted down here so
        // a protected button always reports it, even when no mouse-up action follows.
        guard personInput(event.cgEvent) else { refuseConsentInput(button); return }
        mouseDown = event
        defer { mouseDown = nil }
        perform()
    }
    @objc @discardableResult func press(_ sender: NSButton) -> Bool {
        return dispatch(sender)
    }
    func pressTyped(_ sender: NSButton, from field: ConsentWordField) -> Bool {
        guard typing?.field === field, field.isEnabled, let window = sender.window,
            window.isKeyWindow, window.firstResponder === field else { refuseConsentInput(sender); return false }
        return dispatch(sender, typed: true)
    }
    private func dispatch(_ sender: NSButton, typed: Bool = false) -> Bool {
        let event = currentEvent()
        guard let event = event, let window = sender.window,
            typed ? event.type == .keyDown : event.type == .leftMouseUp
            else { refuseConsentInput(sender); return false }
        let arming = consentArming(window)
        if !typed {
            guard let down = mouseDown, down.type == .leftMouseDown, down.window === window,
                down.timestamp.isFinite, down.timestamp >= 0, down.timestamp <= event.timestamp,
                ProcessInfo.processInfo.systemUptime - down.timestamp < 5,
                personInput(down.cgEvent) else { refuseConsentInput(sender); return false }
            guard arming.accepts(down) else { refuseConsentInput(sender, tooSoon: true); return false }
        }
        guard arming.accepts(event) else { refuseConsentInput(sender, tooSoon: true); return false }
        guard personActivation(event, in: window, keyboard: typed, consent: true)
            else { refuseConsentInput(sender); return false }
        return sender.sendAction(originalAction, to: originalTarget)
    }
}

protocol ConsentWordFocusing: AnyObject {
    func focusWordField(_ field: ConsentWordField) -> Bool
}
// No field editor: only keyDown can change the private buffer. AX reads only its masked length.
final class ConsentWordField: NSTextField {
    private static let abcLayout: CFData? = {
        let filter = [kTISPropertyInputSourceID as String: "com.apple.keylayout.ABC"] as CFDictionary
        guard let sources = TISCreateInputSourceList(filter, true)?.takeRetainedValue() as? [TISInputSource],
            let source = sources.first,
            let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
        return Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue()
    }()
    private static func letter(_ event: NSEvent) -> String? {
        guard let text = event.charactersIgnoringModifiers?.lowercased(), text.count == 1 else { return nil }
        func latin(_ value: String) -> String? {
            guard value.utf8.count == 1, let byte = value.utf8.first, (97...122).contains(byte) else { return nil }
            return value
        }
        if let letter = latin(text) { return letter }
        // Retain Latin layouts' own letters. For a non-Latin letter, use the same physical key in ABC.
        guard text.unicodeScalars.allSatisfy({ CharacterSet.letters.contains($0) }),
            let data = abcLayout, let bytes = CFDataGetBytePtr(data) else { return nil }
        let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
        var deadKey: UInt32 = 0, count = 0
        var characters = [UniChar](repeating: 0, count: 4)
        let status = UCKeyTranslate(layout, event.keyCode, UInt16(kUCKeyActionDown), 0,
            UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &deadKey,
            characters.count, &count, &characters)
        guard status == noErr, count == 1 else { return nil }
        return latin(String(utf16CodeUnits: characters, count: count).lowercased())
    }
    private var entries: [String: ConsentInputAction]
    private var typed = ""
    private var maskedText: String { String(repeating: "•", count: typed.count) }
    private var dispatching = false
    private var lastTimestamp: TimeInterval = -.infinity
    private var lastPresentation = Double.infinity
    private var focusObserver: NSObjectProtocol?
    let accessibilityState: () -> (voiceOver: Bool, switchControl: Bool)
    init(_ entries: [String: ConsentInputAction], instructions: String,
        accessibilityState: @escaping () -> (voiceOver: Bool, switchControl: Bool) = {
            (NSWorkspace.shared.isVoiceOverEnabled, NSWorkspace.shared.isSwitchControlEnabled)
        }) {
        self.entries = entries
        self.accessibilityState = accessibilityState
        super.init(frame: .zero)
        isEditable = false; isSelectable = false; isBezeled = true; drawsBackground = true
        setAccessibilityElement(true)
        placeholderString = "Type a word, then Return"
        setAccessibilityLabel("Keyboard confirmation. " + instructions)
        setAccessibilityHelp("Use your physical keyboard in this sleight card. Pasting and automated input cannot confirm.")
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    deinit { if let observer = focusObserver { NotificationCenter.default.removeObserver(observer) } }
    override var acceptsFirstResponder: Bool { isEnabled }
    override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
    // Keep plaintext out of NSTextField and its drawing cell, including programmatic value writes.
    override var stringValue: String {
        get { super.stringValue }
        set { super.stringValue = maskedText }
    }
    override var attributedStringValue: NSAttributedString {
        get { super.attributedStringValue }
        set { super.stringValue = maskedText }
    }
    override var objectValue: Any? {
        get { super.objectValue }
        set { super.stringValue = maskedText }
    }
    override func accessibilityRole() -> NSAccessibility.Role? { .textField }
    override func accessibilityValue() -> String? { maskedText }
    override func accessibilityString(for range: NSRange) -> String? {
        guard range.location >= 0, range.length >= 0,
            range.location <= typed.count, range.length <= typed.count - range.location else { return nil }
        return String(repeating: "•", count: range.length)
    }
    override func accessibilityAttributedString(for range: NSRange) -> NSAttributedString? {
        guard let text = accessibilityString(for: range) else { return nil }
        return NSAttributedString(string: text)
    }
    override func accessibilitySelectedText() -> String? { "" }
    override func accessibilitySelectedTextRange() -> NSRange { NSRange(location: typed.count, length: 0) }
    override func accessibilityNumberOfCharacters() -> Int { typed.count }
    override func accessibilityVisibleCharacterRange() -> NSRange { NSRange(location: 0, length: typed.count) }
    override func accessibilityAttributeValue(_ attribute: NSAccessibility.Attribute) -> Any? {
        switch attribute {
        case .value: return accessibilityValue()
        case .selectedText: return accessibilitySelectedText()
        case .selectedTextRange: return NSValue(range: accessibilitySelectedTextRange())
        case .numberOfCharacters: return accessibilityNumberOfCharacters()
        case .visibleCharacterRange: return NSValue(range: accessibilityVisibleCharacterRange())
        default: return super.accessibilityAttributeValue(attribute)
        }
    }
    override func accessibilityAttributeValue(_ attribute: NSAccessibility.ParameterizedAttribute, forParameter parameter: Any?) -> Any? {
        if attribute == .stringForRange || attribute == .attributedStringForRange {
            guard let value = parameter as? NSValue,
                String(cString: value.objCType) == String(cString: NSValue(range: NSRange()).objCType) else { return nil }
            let range = value.rangeValue
            return attribute == .stringForRange ? accessibilityString(for: range) : accessibilityAttributedString(for: range)
        }
        return super.accessibilityAttributeValue(attribute, forParameter: parameter)
    }
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        if selector == #selector(setAccessibilityValue(_:)) { return false }
        return super.isAccessibilitySelectorAllowed(selector)
    }
    override func setAccessibilityValue(_ value: Any?) { refuse() }
    private func focusForTyping() -> Bool {
        guard isEnabled else { return false }
        if let panel = window as? ConsentWordFocusing { return panel.focusWordField(self) }
        return window?.makeFirstResponder(self) ?? false
    }
    private func focusFromAccessibility() -> Bool {
        if window is ConsentWordFocusing {
            let state = accessibilityState()
            guard state.voiceOver || state.switchControl else { refuse(); return false }
        }
        return focusForTyping()
    }
    override func setAccessibilityFocused(_ focused: Bool) {
        if focused { guard focusFromAccessibility() else { return } }
        else if window?.firstResponder === self { _ = window?.makeFirstResponder(nil) }
        super.setAccessibilityFocused(focused)
    }
    override func accessibilityPerformPress() -> Bool {
        return focusFromAccessibility()
    }
    override func mouseDown(with event: NSEvent) {
        let now = ProcessInfo.processInfo.systemUptime
        guard event.type == .leftMouseDown, event.window === window,
            event.timestamp <= now, now - event.timestamp < 5,
            personInput(event.cgEvent) else { refuse(); return }
        _ = focusForTyping()
    }
    override func resignFirstResponder() -> Bool { clear(); return super.resignFirstResponder() }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow(); clear()
        if let observer = focusObserver { NotificationCenter.default.removeObserver(observer); focusObserver = nil }
        if let window = window {
            focusObserver = NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification, object: window, queue: nil) { [weak self] _ in self?.clear() }
        }
    }
    private func clear() { typed = ""; stringValue = "" }
    private func refuse(tooSoon: Bool = false) { clear(); refuseConsentInput(entries.values.first?.button, tooSoon: tooSoon) }
    func invalidate() { clear(); entries.removeAll(); isEnabled = false }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        // Let an empty field retain the card's existing default. A pending word owns both Return keys,
        // including a wrong word, refused event or nested dispatch, so NSAlert cannot send them to another button.
        guard window?.firstResponder === self, !typed.isEmpty || dispatching,
            event.type == .keyDown, event.keyCode == 36 || event.keyCode == 76 else {
            return super.performKeyEquivalent(with: event)
        }
        keyDown(with: event)
        return true
    }
    override func keyDown(with event: NSEvent) {
        guard !dispatching else { return }
        if let window = window {
            let presentation = consentArming(window).presentedAt
            if presentation != lastPresentation { clear(); lastPresentation = presentation }
        }
        if typed.isEmpty && (event.keyCode == 36 || event.keyCode == 76) { return }
        let letter = Self.letter(event)
        // Navigation, digits, punctuation and dead keys do not change or refuse a pending word.
        let multipleCharacters = (event.charactersIgnoringModifiers?.count ?? 0) > 1
        guard [36, 76, 48, 51].contains(event.keyCode) || letter != nil || multipleCharacters else { return }
        if let window = window, !consentArming(window).accepts(event) { refuse(tooSoon: true); return }
        let now = ProcessInfo.processInfo.systemUptime
        guard isEnabled, !entries.isEmpty, let window = window, window.isKeyWindow,
            window.firstResponder === self, event.window === window, event.type == .keyDown,
            event.timestamp <= now, now - event.timestamp < 5, event.timestamp > lastTimestamp,
            !event.isARepeat, personInput(event.cgEvent),
            event.modifierFlags.intersection([.command, .control, .option, .function]).isEmpty else { refuse(); return }
        lastTimestamp = event.timestamp
        // Tab changes the responder only. It never answers, including when Switch Control focuses this field through AX.
        if event.keyCode == 48 {
            clear()
            if event.modifierFlags.contains(.shift) { window.selectPreviousKeyView(self) } else { window.selectNextKeyView(self) }
            return
        }
        if event.keyCode == 36 || event.keyCode == 76 {
            guard let action = entries[typed], let button = action.button, button.isEnabled,
                button.window === window else { refuse(); return }
            // Clear the word and block nested input before dispatch, but leave the field answerable if press refuses.
            clear(); dispatching = true
            let pressed = action.pressTyped(button, from: self)
            dispatching = false
            if pressed { invalidate() }
            return
        }
        if event.keyCode == 51 { if !typed.isEmpty { typed.removeLast() } }
        else {
            guard let letter = letter, typed.count < 12 else { refuse(); return }
            typed += letter
        }
        stringValue = maskedText
    }
}

final class ConsentTyping: NSView {
    let instructions: NSTextField
    let field: ConsentWordField
    init(_ actions: [ConsentInputAction]) {
        // Words are local UI challenges, not secrets or bearer tokens. Provenance is checked on every key, including Return.
        let words = ["birch", "cedar", "coral", "daisy", "fern", "finch", "lake", "leaf", "maple", "moss", "oak", "pearl", "pine", "plum", "reed", "rose"].shuffled()
        let entries = zip(words, actions).map { (word: $0.0, action: $0.1) }
        let text = entries.map { "\($0.action.button?.title ?? "Confirm"): type \($0.word), then Return." }.joined(separator: "\n")
        instructions = NSTextField(wrappingLabelWithString: text)
        instructions.font = .systemFont(ofSize: 11); instructions.textColor = .secondaryLabelColor
        field = ConsentWordField(Dictionary(uniqueKeysWithValues: entries.map { ($0.word, $0.action) }), instructions: text)
        super.init(frame: .zero)
        addSubview(instructions); addSubview(field)
        for action in actions { action.typing = self }
        _ = fit(width: 360)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    @discardableResult func fit(width: CGFloat) -> CGFloat {
        instructions.preferredMaxLayoutWidth = width
        let height = ceil(instructions.sizeThatFits(NSSize(width: width, height: 10000)).height)
        field.frame = NSRect(x: 0, y: 0, width: width, height: 24)
        instructions.frame = NSRect(x: 0, y: 30, width: width, height: height)
        frame.size = NSSize(width: width, height: height + 30)
        return frame.height
    }
    func invalidate() { field.invalidate() }
}
func consentInputActions(_ alert: NSAlert, choices: [String], kind: String) -> [ConsentInputAction] {
    // Reserve a line before layout so a refusal does not resize or dismiss the card. Only fixed text goes here.
    let feedback = NSTextField(wrappingLabelWithString: "")
    feedback.frame = NSRect(x: 0, y: 0, width: 360, height: 36)
    feedback.widthAnchor.constraint(equalToConstant: 360).isActive = true
    feedback.heightAnchor.constraint(equalToConstant: 36).isActive = true
    feedback.textColor = .secondaryLabelColor
    let previous = alert.accessoryView
    if let previous = previous {
        let stack = NSStackView(views: [previous, feedback])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 8
        stack.frame = NSRect(x: 0, y: 0, width: max(360, previous.frame.width), height: previous.frame.height + 44)
        alert.accessoryView = stack
    } else { alert.accessoryView = feedback }
    // Set the class before NSAlert's stack view registers KVO, then wrap the modal actions layout installed.
    let buttons = zip(alert.buttons, choices).compactMap { button, choice -> NSButton? in
        guard personChoice(kind, choice) else { return nil }
        objc_setAssociatedObject(button, &consentFeedbackKey, feedback, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        guard refuseAccessibilityPress(button) else { button.isEnabled = false; refuseConsentInput(button); return nil }
        return button
    }
    alert.layout()
    let actions = buttons.map { ConsentInputAction($0) }
    if !actions.isEmpty {
        let typing = ConsentTyping(actions)
        typing.widthAnchor.constraint(equalToConstant: 360).isActive = true
        typing.heightAnchor.constraint(equalToConstant: typing.frame.height).isActive = true
        let stack = NSStackView(views: [typing, alert.accessoryView!])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 8
        stack.frame = NSRect(x: 0, y: 0, width: 360, height: typing.frame.height + alert.accessoryView!.frame.height + 8)
        alert.accessoryView = stack
        alert.layout()
    }
    // NSAlert assigns Return to its first button. Clear protected equivalents after the final layout,
    // preserving button order and therefore the modal response indexes every caller already uses.
    for (button, choice) in zip(alert.buttons, choices) {
        if personChoice(kind, choice) {
            button.keyEquivalent = ""
            if alert.window.defaultButtonCell === button.cell { alert.window.defaultButtonCell = nil }
        } else if choice == "cancel" && button.keyEquivalent.isEmpty { button.keyEquivalent = "\u{1b}" }
    }
    return actions
}
// END PERSON INPUT

// BEGIN GLIDE STOP
struct GlideStopFrame {
    let nonce: String, token: String, phase: String
    var pid: Int32 = 0
    var window: UInt32 = 0
    func desktopLabel(rows: [[String: Any]], name: String, all: () -> [[String: Any]] = { [] }) -> String? {
        guard window != 0 else { return nil }
        // If the targeted query omits the window, use the same inventory as
        // acquisition. A visible or foreign row must never become an away label.
        let candidates = rows.isEmpty ? all() : rows
        guard let target = candidates.first(where: {
            ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == window &&
            ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid
        }), (target[kCGWindowIsOnscreen as String] as? Bool) != true else { return nil }
        return "Working in \(name) on another desktop"
    }
    func desktopLabel() -> String? {
        guard window != 0 else { return nil }
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, window) as? [[String: Any]] ?? []
        return desktopLabel(rows: rows, name: NSRunningApplication(processIdentifier: pid)?.localizedName ?? "the app") {
            CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]] ?? []
        }
    }
    static func parse(_ data: [String: Any]) -> GlideStopFrame? {
        guard data["hand"] as? String == "glide-stop", let nonce = data["nonce"] as? String,
            nonce.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
            let token = data["token"] as? String, token.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil,
            let phase = data["phase"] as? String else { return nil }
        if phase == "end", Set(data.keys) == ["hand", "nonce", "token", "phase"] {
            return GlideStopFrame(nonce: nonce, token: token, phase: phase)
        }
        func integer(_ raw: Any?, _ max: Double) -> Double? {
            guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite,
                n.doubleValue.rounded() == n.doubleValue, n.doubleValue >= 1, n.doubleValue <= max else { return nil }
            return n.doubleValue
        }
        // A begin without windowId is windowless local input: window 0 names the process only.
        if phase == "begin", Set(data.keys) == ["hand", "nonce", "token", "phase", "pid"], let pid = integer(data["pid"], Double(Int32.max)) {
            return GlideStopFrame(nonce: nonce, token: token, phase: phase, pid: Int32(pid), window: 0)
        }
        guard phase == "begin", Set(data.keys) == ["hand", "nonce", "token", "phase", "pid", "windowId"],
            let pid = integer(data["pid"], Double(Int32.max)), let window = integer(data["windowId"], Double(UInt32.max)) else { return nil }
        return GlideStopFrame(nonce: nonce, token: token, phase: phase, pid: Int32(pid), window: UInt32(window))
    }
}
protocol GlideStopSurface: AnyObject {
    var stopVisible: Bool { get }
    var itemShown: Bool { get }
    var itemOnScreen: Bool { get }
    func showStop(pid: Int32, desktop: String?, stop: @escaping () -> Void)
    func hideStop()
    func afterStopMenu(_ expire: @escaping () -> Void)
}
extension GlideStopSurface {
    func afterStopMenu(_ expire: @escaping () -> Void) { expire() }
}
func glideStatusPress(_ event: NSEvent, in window: NSWindow?) -> Bool {
    guard event.type == .leftMouseDown, !event.modifierFlags.contains(.control),
        personActivation(event, in: window, keyboard: false, consent: true) else { return false }
    return true
}
func glideMenuPress(_ event: NSEvent?, in window: NSWindow?, highlighted: Bool) -> Bool {
    guard highlighted else { return false }
    return personActivation(event, in: window, highlighted: highlighted)
}
func glideStopCorner(_ screen: CGRect, top: CGFloat, away: Bool = false) -> CGRect {
    let size = CGSize(width: away ? 356 : 204, height: 44)
    return CGRect(x: screen.maxX - size.width - 8, y: top - size.height - 8, width: size.width, height: size.height)
}
final class GlideStopPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}
class GlideStopButton: NSButton {
    var stop: () -> Void = {}
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func accessibilityPerformPress() -> Bool { false }
    override func accessibilityPerformAction(_ action: NSAccessibility.Action) {
        if action != .press { super.accessibilityPerformAction(action) }
    }
    override func mouseDown(with event: NSEvent) {
        // Stop on the person's down. Waiting for up would let a held click or
        // the takeover guard end the call before this safety control answers.
        guard event.type == .leftMouseDown,
            personActivation(event, in: window, keyboard: false, consent: true) else { return }
        stop()
    }
    override func keyDown(with event: NSEvent) {
        guard [36, 49, 76].contains(event.keyCode), window?.firstResponder === self,
            personActivation(event, in: window, consent: true) else { return }
        stop()
    }
}
// Require positive evidence that the entire button lies in reserved menu
// space. A background helper's own menu setting alone cannot establish that.
func glideStopOnBar(_ rect: CGRect, screen: CGRect, visible: CGRect, hidden: Bool,
    notch: Bool, safeAreas: [CGRect]) -> Bool {
    guard !hidden, !rect.isEmpty, screen.contains(rect), rect.minY >= visible.maxY else { return false }
    return !notch || safeAreas.contains { $0.contains(rect) }
}
func alwaysAllowedTitle(_ names: [String]) -> String {
    let title = "Always allowed: " + names.joined(separator: ", ")
    return title.count <= 60 ? title : String(title.prefix(59)) + "…"
}
protocol GlideCornerSurface {
    func show(desktop: String?, stop: @escaping () -> Void) -> Bool
    func dismiss()
}
final class GlideStopCornerPanel: GlideCornerSurface {
    private var panel: GlideStopPanel?
    func dismiss() {
        (panel?.contentView?.subviews.first as? GlideStopButton)?.stop = {}
        panel?.orderOut(nil); panel?.close(); panel = nil
    }
    func show(desktop: String?, stop: @escaping () -> Void) -> Bool {
        guard let screen = NSScreen.screens.first else { return false }
        let top = min(screen.visibleFrame.maxY, screen.frame.maxY - NSStatusBar.system.thickness)
        let rect = glideStopCorner(screen.visibleFrame, top: top, away: desktop != nil)
        if let panel = panel {
            if panel.frame != rect { panel.setFrame(rect, display: false) }
            return panel.isVisible
        }
        let panel = GlideStopPanel(contentRect: rect, styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "sleight"; panel.titleVisibility = .hidden; panel.titlebarAppearsTransparent = true
        panel.level = .statusBar; panel.hidesOnDeactivate = false; panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle, .fullScreenAuxiliary, .stationary]
        panel.animationBehavior = .none; panel.sharingType = .none; panel.becomesKeyOnlyIfNeeded = true
        let button = GlideStopButton(title: desktop.map { "Stop · " + $0 } ?? "Stop the Glide engine", target: nil, action: nil)
        button.toolTip = desktop
        button.bezelStyle = .rounded; button.keyEquivalent = ""
        button.frame = NSRect(x: 8, y: 6, width: rect.width - 16, height: rect.height - 12)
        button.stop = stop
        panel.contentView?.addSubview(button)
        panel.setFrame(rect, display: false)
        self.panel = panel
        panel.orderFrontRegardless()
        return panel.isVisible
    }
}
final class GlideStopControl {
    weak var surface: GlideStopSurface?
    private let corner: GlideCornerSurface
    private var visibility: Timer?
    private var idle: Timer?
    private var active: GlideStopFrame?
    private let send: ([String: Any]) -> Void
    private let desktopLabel: (GlideStopFrame) -> String?
    private var desktop: String?
    private var held = "none" // the Stop the last check left the person
    weak var reporter: GlideStopReport?
    init(corner: GlideCornerSurface = GlideStopCornerPanel(),
         desktopLabel: @escaping (GlideStopFrame) -> String? = { $0.desktopLabel() },
         send: @escaping ([String: Any]) -> Void) {
        self.corner = corner; self.desktopLabel = desktopLabel; self.send = send
    }
    private func emit(_ phase: String, _ frame: GlideStopFrame) {
        send(["hand": "glide-stop", "nonce": frame.nonce, "token": frame.token, "phase": phase])
    }
    private func retire() {
        active = nil; held = "none"
        visibility?.invalidate(); visibility = nil
        corner.dismiss()
    }
    func close() {
        retire()
        idle?.invalidate(); idle = nil
        surface?.hideStop()
    }
    private func stopped(gapNonce: String? = nil) {
        guard let frame = active else {
            // The ended token is retired. Deliver the press to the session now
            // so a later attributed prompt can clear it before another begin.
            guard idle != nil, let nonce = gapNonce else { return }
            send(["hand": "glide-stop", "nonce": nonce, "phase": "session-stop"])
            close()
            return
        }
        active = nil
        emit("stop", frame)
        close()
    }
    func receive(_ frame: GlideStopFrame) {
        if frame.phase == "end" {
            if active?.token == frame.token {
                reporter?.publish()
                retire()
                let timer = Timer(timeInterval: 1, repeats: false) { [weak self] timer in
                    self?.surface?.afterStopMenu { [weak self] in
                        guard self?.idle === timer else { return }
                        self?.idle = nil
                        self?.surface?.hideStop()
                    }
                }
                idle = timer; RunLoop.main.add(timer, forMode: .common)
            }
            // The main queue emits any accepted mouse-down before this fence.
            emit("ended", frame)
            return
        }
        guard active == nil else { emit("unavailable", frame); return }
        idle?.invalidate(); idle = nil
        active = frame
        desktop = desktopLabel(frame)
        surface?.showStop(pid: frame.pid, desktop: desktop) { [weak self, nonce = frame.nonce] in self?.stopped(gapNonce: nonce) }
        guard refreshVisibility() else { close(); emit("unavailable", frame); return }
        emit("ready", frame)
        // Auto-hide and overflow can change during a long action without a
        // screen change notification. Only inspect our own status item.
        let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            guard let self = self, let frame = self.active else { return }
            if !self.refreshVisibility() { self.close(); self.emit("unavailable", frame) }
            self.reporter?.publish()
        }
        visibility = timer; RunLoop.main.add(timer, forMode: .common)
    }
    private func refreshVisibility() -> Bool {
        if surface?.stopVisible == true { corner.dismiss(); held = "square"; return true }
        let shown = corner.show(desktop: desktop) { [weak self] in self?.stopped() }
        held = shown ? "corner" : "none"
        return shown
    }
    // For GlideStopReport. The Stop is the last check's, so a check still to come never reads as "none".
    var report: [String: Any] {
        ["item": surface?.itemShown == true ? "shown" : "hidden", "onScreen": surface?.itemOnScreen == true,
         "action": active != nil, "stop": active == nil ? "none" : held]
    }
}
// Only for a traced session (the launcher sets SLEIGHT_STOP_REPORT with SLEIGHT_TRACE). Where this host's glove is and which
// Stop the person has for the current action, written when that changes. Nothing reads it back.
final class GlideStopReport {
    private let control: GlideStopControl
    private let send: ([String: Any]) -> Bool
    private var last: NSDictionary?
    private var timer: Timer?
    private init(_ control: GlideStopControl, _ send: @escaping ([String: Any]) -> Bool) { self.control = control; self.send = send }
    static func ifTracing(_ environment: [String: String], _ control: @autoclosure () -> GlideStopControl,
        send: @escaping ([String: Any]) -> Bool) -> GlideStopReport? {
        environment["SLEIGHT_STOP_REPORT"] == "1" ? GlideStopReport(control(), send) : nil
    }
    func publish() {
        let row = control.report
        if last?.isEqual(to: row) == true { return }
        if send(row) { last = row as NSDictionary }
    }
    // A menu bar that hides, or an icon that gets tucked away, sends no notification this host can rely on.
    func start() {
        guard timer == nil else { return }
        control.reporter = self
        publish()
        let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in self?.publish() }
        self.timer = timer; RunLoop.main.add(timer, forMode: .common)
    }
}
func writeGlideStop(_ message: [String: Any]) {
    if let bytes = try? JSONSerialization.data(withJSONObject: message) { FileHandle.standardOutput.write(bytes + Data([10])) }
}
// The same protected button implementation serves target notices. No AX press,
// programmatic action or synthetic source can answer the person's question.
// END GLIDE STOP
func writeStopReport(_ row: [String: Any]) -> Bool {
    guard let nonce = nonceBook.nonce("hand") else { return false }
    writeGlideStop(row.merging(["hand": "stop-report", "nonce": nonce]) { _, ours in ours })
    return true
}

// BEGIN PERSON CONFIRM
// High-stakes settings changes (person-confirm.mjs names them) wait for macOS's own Touch ID or
// password sheet, which an agent can't answer: it has no finger, and the password sheet is the system's, which sleight's
// tools refuse to drive (own-host.mjs). The sheet's reason comes only from this table: a key, and at most a bundle id (a
// short list of them for allow-add) or one of the browser names below. On macOS it reads "consent-host is trying to <reason>."
let personConfirmReasons: [String: (plain: String, subject: String?)] = [
    "owner-present-sitting": ("start a hands-off input check on this Mac", nil),
    "turbo-on": ("turn on sleight turbo", "turn on sleight turbo for %@"),
    "turbo-app-on": ("let sleight turbo drive an app", "let sleight turbo drive %@"),
    "allow-add": ("always let sleight use an app", "always let sleight use %@"),
    "permissions-unblock": ("lift one of sleight's blocks", "let sleight act in %@ again"),
    "permissions-unblock-site": ("lift one of sleight's site blocks", "let sleight act on %@ again"),
    "permissions-sites-only": ("limit the sites sleight may act on", "limit sleight to %@ sites"),
    "permissions-sites-all": ("lift the limit to chosen sites; blocked sites stay blocked", nil),
    "permissions-repair": ("repair sleight's permissions file", nil),
    "permissions-repair-discard": ("erase every sleight block and site limit", nil),
    "routine-add": ("install a sleight routine", nil),
    "routine-unlock": ("clear a sleight routine's run lock", nil),
    "watch-add": ("install a sleight watch", nil),
    "watch-unlock": ("clear a sleight watch's run lock", nil),
    "replay": ("run a saved script", nil),
    "record": ("record or convert a run", nil),
    "settings": ("change sleight's settings", nil),
]
let personConfirmBrowsers: Set<String> = ["Google Chrome", "Helium", "Google Chrome Beta", "Google Chrome Dev", "Google Chrome Canary",
    "Chromium", "Brave Browser", "Microsoft Edge", "Vivaldi"]
func personConfirmSubject(_ value: String) -> Bool {
    personConfirmBrowsers.contains(value) || value.count <= 100 && value.range(of: #"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$"#, options: .regularExpression) != nil
}
/// The sheet's reason for [key] or [key, subject], or nil for anything the table doesn't hold.
func personConfirmReason(_ arguments: [String]) -> String? {
    guard (1...2).contains(arguments.count), let entry = personConfirmReasons[arguments[0]] else { return nil }
    let key = arguments[0]
    if key == "allow-add" {
        // The sheet has to name every app it grants, so there is no plain form.
        guard arguments.count == 2, let template = entry.subject, arguments[1].count <= 100,
            arguments[1].rangeOfCharacter(from: .controlCharacters) == nil,
            arguments[1].range(of: #"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(, [A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)*$"#, options: .regularExpression) != nil
        else { return nil }
        return template.replacingOccurrences(of: "%@", with: arguments[1])
    }
    if key == "permissions-sites-only" || key == "permissions-unblock-site" {
        guard arguments.count == 2, let template = entry.subject else { return nil }
        let value = arguments[1]
        if key == "permissions-sites-only" {
            guard value.range(of: #"^[1-9][0-9]{0,2}$"#, options: .regularExpression) != nil,
                let count = Int(value), count <= 256 else { return nil }
        } else {
            guard value.count <= 2048,
                value.range(of: #"^https?://(?:[a-z0-9*.-]+|\[[a-f0-9:.]+\])(?::[0-9]{1,5})?$"#, options: .regularExpression) != nil,
                value.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        }
        return template.replacingOccurrences(of: "%@", with: value)
    }
    if arguments.count == 1 { return entry.plain }
    guard let template = entry.subject, personConfirmSubject(arguments[1]) else { return nil }
    return template.replacingOccurrences(of: "%@", with: arguments[1])
}
// The helper's exit codes, which person-confirm.mjs reads.
enum PersonConfirmResult: Int32 { case confirmed = 0, failed = 1, cancelled = 2, timedOut = 3, unavailable = 69 }
/// The seam around LocalAuthentication: whether the Mac can ask, ask once (done is called once), and withdraw the sheet.
/// Tests pass a stand-in; nothing else replaces localAuthentication().
struct PersonEvaluator {
    let available: () -> Bool
    let evaluate: (String, @escaping (PersonConfirmResult) -> Void) -> Void
    let cancel: () -> Void
}
func localAuthentication() -> PersonEvaluator {
    let context = LAContext()
    return PersonEvaluator(
        available: { var error: NSError?; return context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) },
        evaluate: { reason, done in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { passed, error in
                let code = (error as? LAError)?.code
                done(passed ? .confirmed : code == .userCancel || code == .systemCancel || code == .appCancel ? .cancelled : .failed)
            }
        },
        cancel: { context.invalidate() })
}
/// One answer per ask, on `queue`: the person's, unavailable when the Mac can't ask (no Touch ID and no password), or timedOut
/// after `timeout` seconds, when the sheet is withdrawn. The returned function cancels: it withdraws the sheet and answers
/// cancelled. Only confirmed lets a change through.
@discardableResult
func confirmPerson(_ reason: String, evaluator: PersonEvaluator, timeout: Double = 60, queue: DispatchQueue = .main,
    done: @escaping (PersonConfirmResult) -> Void) -> () -> Void {
    guard evaluator.available() else { queue.async { done(.unavailable) }; return {} }
    var answered = false
    let finish: (PersonConfirmResult) -> Void = { result in queue.async { if !answered { answered = true; done(result) } } }
    let timer = DispatchWorkItem { evaluator.cancel(); finish(.timedOut) }
    queue.asyncAfter(deadline: .now() + timeout, execute: timer)
    evaluator.evaluate(reason) { result in timer.cancel(); finish(result) }
    return { timer.cancel(); evaluator.cancel(); finish(.cancelled) }
}
// END PERSON CONFIRM

#if SLEIGHT_SEALED_SETTINGS
// All authorization is produced here. No argument or pipe field claims that a person confirmed.
private var settingsIntentCard: AskCardPanel?
private var settingsIntentSignals: [DispatchSourceSignal] = []
func settingsAuthorizedIntentMain(_ store: SealedSettings, _ arguments: [String]) -> Int32 {
    func finish(_ action: () throws -> Void) -> Never {
        do { try action(); for row in try store.verifyAll() { print(try row.line()) }; exit(0) }
        catch { FileHandle.standardError.write(Data("\(error)\n".utf8)); exit(65) }
    }
    func sheet(_ reason: String, action: @escaping () throws -> Void) -> Never {
        let cancel = confirmPerson(reason, evaluator: localAuthentication()) { result in
            guard result == .confirmed else { exit(result.rawValue) }; finish(action)
        }
        for number in [SIGINT, SIGTERM, SIGHUP] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { cancel() }; source.resume(); settingsIntentSignals.append(source)
        }
        dispatchMain()
    }
    do {
        if arguments == ["adopt"] || arguments == ["repair"] || arguments == ["permissions", "repair"] {
            guard isatty(STDIN_FILENO) == 1 && isatty(STDOUT_FILENO) == 1 else { throw SettingsFault.person }
            let review = try store.reviewAdoption()
            FileHandle.standardOutput.write(Data((review.text + "\nGrants are not adopted. Rename preapproved.json and electron-grants.json yourself, then allow each app again.\nType adopt to review these settings with Touch ID: ").utf8))
            guard readLine() == "adopt" else { throw SettingsFault.person }
            let repair = arguments == ["repair"]
            sheet("adopt sleight settings written before sealing") { try store.adoptReviewed(review, word: "adopt", confirmed: true, repair: repair) }
        }
        let change = try store.prepareIntent(arguments)
        if let name = change.cardApp, let risk = change.risk {
            let application = NSApplication.shared
            application.setActivationPolicy(.accessory)
            let card = AskCard(question: "Always allow sleight in " + name + "?", detail: "Risk level: " + risk + ". " + settingsSignerLine(change.launchTeam),
                host: "sleight", icon: consentIconPath(), kind: "opt-in", choices: ["cancel", "always"])
            settingsIntentCard = AskCardPanel(card, deadline: (Date().timeIntervalSince1970 + 60) * 1000) { choice in
                guard choice == "always" else { exit(2) }
                // The protected Always button and typed-word path are the only callers of this closure.
                finish { try store.commitIntent(change, personConfirmed: true) }
            }
            settingsIntentCard!.show(); application.run(); return 2
        }
        if change.needsSheet { sheet(change.reason) { try store.commitIntent(change, personConfirmed: true) } }
        finish { try store.commitIntent(change, personConfirmed: false) }
    } catch { FileHandle.standardError.write(Data("\(error)\n".utf8)); return 65 }
}
#endif

// BEGIN SESSION FRAME
func sessionFrame(_ data: [String: Any], _ choices: [String]) -> (kind: String, session: String)? {
    guard Set(data.keys) == Set(["kind", "session", "epoch"]),
        let kind = data["kind"] as? String, ["opt-in", "resume"].contains(kind),
        let session = data["session"] as? String, !session.isEmpty, session.count <= 128,
        session.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
        let epoch = data["epoch"] as? NSNumber, CFGetTypeID(epoch) != CFBooleanGetTypeID(),
        epoch.doubleValue >= 0, epoch.doubleValue.rounded() == epoch.doubleValue,
        choices == [kind == "opt-in" ? "enable" : "resume", "cancel"] else { return nil }
    return (kind, session)
}
// END SESSION FRAME

// BEGIN OPERATION TEXT
func operationCardText(_ operation: [String: Any], scope: String?) -> (body: String, allow: String)? {
    if Set(operation.keys) == ["payment"], let payment = operation["payment"] as? [String: String],
        Set(payment.keys) == ["question", "detail"], let question = payment["question"], let detail = payment["detail"] {
        return (question + "\n" + detail, "Allow once")
    }
    guard let bytes = try? JSONSerialization.data(withJSONObject: operation, options: [.prettyPrinted, .sortedKeys]),
        let text = String(data: bytes, encoding: .utf8) else { return nil }
    return ((scope.map { $0 + "\n\n" } ?? "") + "Page labels are observations. Review this exact operation:\n" + text,
        scope == "Allow for this Grok Bot session only" || scope == "Allow for this browser worker session only" ? "Allow this session" : "Allow once")
}
// END OPERATION TEXT

// BEGIN APP FRAME
// Debugger and relaunch cards for an Electron app. Exact keys and exact choice sets: Always is offered only on a
// debugger card for a persistent profile, and a relaunch card never offers a standing choice.
func appFrame(_ data: [String: Any], _ choices: [String]) -> (kind: String, app: [String: Any], session: String, turn: String)? {
    func text(_ value: Any?, _ limit: Int) -> String? {
        guard let value = value as? String, !value.isEmpty, value.count <= limit,
            value.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7f && !(0x80...0x9f).contains($0.value) }) else { return nil }
        return value
    }
    func count(_ value: Any?) -> Bool {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return false }
        return value.doubleValue >= 1 && value.doubleValue.rounded() == value.doubleValue
    }
    // A process, or the unlaunched form (pid 0 with birth "unlaunched", as electron-identity validates it) on a
    // debugger card only: the card names the code before sleight starts it. A relaunch card needs a running process.
    func process(_ kind: String, _ app: [String: Any]) -> Bool {
        guard let birth = text(app["pidBirth"], 64) else { return false }
        if count(app["pid"]) { return birth != "unlaunched" }
        guard let pid = app["pid"] as? NSNumber, CFGetTypeID(pid) != CFBooleanGetTypeID() else { return false }
        return kind == "debugger" && pid.doubleValue == 0 && birth == "unlaunched"
    }
    guard Set(data.keys) == Set(["kind", "app", "session", "turn", "epoch"]),
        let kind = data["kind"] as? String, ["debugger", "relaunch"].contains(kind),
        let app = data["app"] as? [String: Any],
        Set(app.keys) == Set(["name", "bundleId", "signer", "version", "runtime", "profile", "temporary", "pid", "pidBirth", "executable", "cdhash"]),
        text(app["executable"], 4096)?.hasPrefix("/") == true,
        text(app["cdhash"], 64)?.range(of: "^([0-9a-f]{40}|[0-9a-f]{64})$", options: .regularExpression) != nil,
        text(app["name"], 256) != nil, text(app["signer"], 256) != nil, text(app["version"], 128) != nil, text(app["runtime"], 128) != nil,
        process(kind, app),
        let bundle = text(app["bundleId"], 255), bundle.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]*$", options: .regularExpression) != nil,
        let profile = text(app["profile"], 4096), profile.hasPrefix("/"),
        let temporary = app["temporary"] as? NSNumber, CFGetTypeID(temporary) == CFBooleanGetTypeID(),
        let session = data["session"] as? String, !session.isEmpty, session.count <= 128,
        session.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
        let turn = text(data["turn"], 4096),
        count(data["epoch"]),
        choices == (kind == "relaunch" ? ["relaunch", "cancel"] : temporary.boolValue ? ["once", "session", "cancel"] : ["once", "session", "always", "cancel"])
        else { return nil }
    return (kind, app, session, turn)
}
func appCardText(_ card: (kind: String, app: [String: Any], session: String, turn: String)) -> (title: String, body: String, summary: String, identity: String) {
    let name = card.app["name"] as? String ?? "", version = card.app["version"] as? String ?? ""
    let bundle = card.app["bundleId"] as? String ?? "", profile = card.app["profile"] as? String ?? ""
    let pid = (card.app["pid"] as? NSNumber)?.intValue ?? 0
    let executable = card.app["executable"] as? String ?? "", signer = card.app["signer"] as? String ?? ""
    // pid 0: no process with the debugger yet. A copy the user is running without it gets its own relaunch card next.
    let process = pid == 0 ? "not connected yet (sleight starts or reopens it only after your approval)" : "\(pid)"
    let identity = "\(name) \(version)\nBundle: \(bundle)\nSigner: \(signer)\nExecutable: \(executable)\nProfile: \(profile)\nProcess: \(process)\nSession: \(card.session)"
    let title: String, explanation: String
    if card.kind == "relaunch" {
        title = "Quit and reopen " + name + " for sleight?"
        explanation = "sleight will ask " + name + " to quit through its own Quit command, then reopen it on the same profile with the debugger connection. It may come to the front briefly. Unsaved work follows the app's own prompts, and sleight answers none of them. Cancel keeps " + name + " as it is. This approval is for this process only, once."
    } else {
        title = "Let sleight control " + name + "?"
        let standing = (card.app["temporary"] as? NSNumber)?.boolValue == true ? "" : " Always allow stays until you revoke it for this build and profile."
        explanation = "The debugger lets sleight read the pages in " + name + " and operate them in the background, including anything open or signed in. This is separate from the app approval you already gave. Once ends with this turn. This session ends with the session." + standing
    }
    let summary = "\(name) \(version) · \(bundle)\n\n" + explanation
    return (title, explanation + "\n\n" + identity, summary, identity)
}
// END APP FRAME

// BEGIN STATUS MENU
// The menu bar item shows only while turbo is in use: connected, idle, paused or waiting for cleanup, or while a request
// waits for the person. Disconnected with nothing pending, it is hidden. The menu is a status block (coloured dot, bold
// state, quiet detail lines), the session controls, Turn Turbo Off… (confirmed first), Settings & Help…, and the version.
// The worker's choices map to labels here and nowhere else.
enum StatusRow: Equatable {
    case status(title: String, dot: String, details: [String])
    case action(String, choice: String)
    case confirm(String, choice: String)
    case toggle(String, choice: String, on: Bool)
    case permissions([PermissionRow])
    case usage(String)
    case help
    case separator
    case footer(String)
}
let stateWords = ["yielding": "Waiting", "connected": "Connected", "connected-idle": "Connected", "paused": "Paused", "cleanup-required": "Cleanup needed", "disconnected": "Disconnected"]
let dotColours = ["yielding": "hollow-green", "connected": "green", "connected-idle": "green", "paused": "orange", "cleanup-required": "red", "disconnected": "gray"]
let choiceWords = ["pause": "Pause", "resume": "Resume", "disconnect": "Disconnect", "connect": "Connect", "cleanup": "Clean Up", "turbo-off": "Turn Turbo Off…", "cancel": "Cancel",
    "hand-on": "Ghost Hand", "hand-off": "Ghost Hand", "block-site": "Never Act on This Site"]
let paymentWords = ["ask": "Payments: asks unless you named the amount", "always": "Payments: always asks", "never": "Payments: asks only for ones you didn't request"]
let optOutFailed = "Couldn't turn turbo off. Run sleight-mcp turbo off."
func statusVisible(_ status: String?, requests: Int) -> Bool {
    requests > 0 || ["connected", "connected-idle", "paused", "yielding", "cleanup-required"].contains(status ?? "")
}
func statusRows(_ data: [String: Any], _ choices: [String]) -> [StatusRow]? {
    // The Ghost Hand row shows the hand's setting with a checkmark, and its one choice flips it.
    let hand = data["hand"] as? String, handChoices = choices.filter { $0.hasPrefix("hand-") }
    // Never Act on <site>: the site turbo last worked on, a bare http(s) origin, and only with its choice.
    let site = (data["site"] as? String).flatMap { $0.range(of: #"^https?://[a-z0-9.-]{1,253}(:[0-9]{1,5})?$"#, options: .regularExpression) != nil ? $0 : nil }
    guard let status = data["status"] as? String, let word = stateWords[status], let dot = dotColours[status],
        choices.allSatisfy({ choiceWords[$0] != nil }), data["hand"] == nil || hand == "on" || hand == "off",
        data["site"] == nil || site != nil, !choices.contains("block-site") || site != nil,
        handChoices.isEmpty || handChoices == [hand == "on" ? "hand-off" : "hand-on"] && hand != nil else { return nil }
    let browser = (data["browser"] as? String).flatMap { name in
        !name.isEmpty && name.count <= 40 && name.allSatisfy({ $0.isLetter || $0.isNumber || $0 == " " }) ? name : nil }
    let title = browser.map { status.hasPrefix("connected") ? word + " to " + $0 : word + " · " + $0 } ?? word
    var details: [String] = []
    // The host as the session's MCP client introduced itself ("Claude Code 2.1.289"), never a guess, and no model:
    // no host reports one through MCP.
    if let host = (data["host"] as? String).flatMap({ name in
        name.count <= 72 && name.range(of: "^[A-Za-z0-9][A-Za-z0-9 ._+-]*$", options: .regularExpression) != nil ? name : nil }) {
        details.append("Host: " + host)
    }
    if status == "connected-idle" { details.append("Its session has ended") }
    if status == "yielding" { details.append("Waiting while you use " + (browser ?? "the app") + ". Continues by itself.") }
    if status == "paused" { details.append("Resumes when Claude next asks, with your OK") }
    if let payments = data["payments"] as? String, let words = paymentWords[payments] { details.append(words) }
    if data["optOut"] as? String == "failed" { details.append(optOutFailed) }
    var rows: [StatusRow] = [.status(title: title, dot: dot, details: details)]
    let session = choices.filter { $0 != "turbo-off" && $0 != "block-site" && !$0.hasPrefix("hand-") }
    if !session.isEmpty { rows.append(.separator); rows += session.map { .action(choiceWords[$0]!, choice: $0) } }
    if let site = site, choices.contains("block-site") {
        if session.isEmpty { rows.append(.separator) }
        rows.append(.action("Never Act on " + (site.hasPrefix("https://") ? String(site.dropFirst(8)) : site), choice: "block-site"))
    }
    rows.append(.separator)
    if let choice = handChoices.first { rows.append(.toggle(choiceWords[choice]!, choice: choice, on: hand == "on")) }
    if choices.contains("turbo-off") { rows.append(.confirm(choiceWords["turbo-off"]!, choice: "turbo-off")) }
    rows.append(.help)
    if let version = data["version"] as? String, version.range(of: #"^\d{1,3}\.\d{1,3}\.\d{1,3}$"#, options: .regularExpression) != nil {
        rows += [.separator, .footer("sleight " + version)]
    }
    return rows
}
// The picker stays reachable for this host's lifetime whenever the hand is on, including between actions.
func menuVisible(_ status: String?, requests: Int, handEnabled: Bool) -> Bool {
    statusVisible(status, requests: requests) || handEnabled
}
// The usage row (1.4.0): the opt-in action log's last 7 days from the hand channel's menu frame, as numbers this host words.
// Exact keys: saved, with native, turbo or both, each that path's median seconds per action (paths are never mixed). Seconds
// run 0 to 3600, and reads saved is a whole number.
struct UsageStats: Equatable { let native: Double?, turbo: Double?, saved: Int }
func usageData(_ value: Any?) -> UsageStats? {
    func seconds(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite,
            number.doubleValue >= 0, number.doubleValue <= 3600 else { return nil }
        return number.doubleValue
    }
    guard let data = value as? [String: Any], data["saved"] != nil, data["native"] != nil || data["turbo"] != nil,
        Set(data.keys).isSubset(of: ["native", "turbo", "saved"]), let saved = data["saved"] as? NSNumber, CFGetTypeID(saved) != CFBooleanGetTypeID(),
        saved.doubleValue.rounded() == saved.doubleValue, saved.doubleValue >= 0, saved.doubleValue <= 1e9 else { return nil }
    var native: Double?, turbo: Double?
    if data["native"] != nil { guard let value = seconds(data["native"]) else { return nil }; native = value }
    if data["turbo"] != nil { guard let value = seconds(data["turbo"]) else { return nil }; turbo = value }
    return UsageStats(native: native, turbo: turbo, saved: Int(saved.doubleValue))
}
func usageWords(_ usage: UsageStats) -> String {
    var parts: [String] = []
    if let native = usage.native { parts.append(String(format: "%.1f s per native action", native)) }
    if let turbo = usage.turbo { parts.append(String(format: "%.1f s per turbo action", turbo)) }
    parts.append(usage.saved == 1 ? "1 read saved" : "\(usage.saved) reads saved")
    return "Last 7 days: " + parts.joined(separator: " · ")
}
// Without turbo, the hand's own block: its toggle, the Permissions submenu, the usage row, Settings & Help and the version.
func handRows(enabled: Bool, version: String?, permissions: [PermissionRow]? = nil, usage: UsageStats? = nil) -> [StatusRow] {
    var rows: [StatusRow] = [.toggle("Ghost Hand", choice: "hand-toggle", on: enabled)]
    if let permissions = permissions { rows.append(.permissions(permissions)) }
    if let usage = usage { rows.append(.usage(usageWords(usage))) }
    rows += [.separator, .help]
    if let version = version, version.range(of: #"^\d{1,3}\.\d{1,3}\.\d{1,3}$"#, options: .regularExpression) != nil {
        rows += [.separator, .footer("sleight " + version)]
    }
    return rows
}
// With turbo, the hand channel's toggle (unless a status frame already has one), its Permissions submenu and its usage row join
// the turbo menu before Turn Turbo Off.
func withHand(_ rows: [StatusRow], enabled: Bool, permissions: [PermissionRow]? = nil, usage: UsageStats? = nil) -> [StatusRow] {
    guard let at = rows.firstIndex(where: { if case .confirm = $0 { return true }; return $0 == .help }) else { return rows }
    var added: [StatusRow] = []
    if !rows.contains(where: { if case .toggle = $0 { return true }; return false }) { added.append(.toggle("Ghost Hand", choice: "hand-toggle", on: enabled)) }
    if let permissions = permissions { added.append(.permissions(permissions)) }
    if let usage = usage { added.append(.usage(usageWords(usage))) }
    var merged = rows
    merged.insert(contentsOf: added, at: at)
    return merged
}
// The Permissions submenu, from the hand channel's menu frame: each standing permission (an always-allowed app, an app's debugger
// grant, turbo's browser) with its own Revoke, Revoke All, Never Act in the app sleight last acted in, the blocks, and ChatGPT's own
// list, which only ChatGPT's settings change. Every click removes access; nothing here grants or lifts a block, which only
// `sleight-mcp permissions unblock` does.
struct PermissionGrant: Equatable { let title: String, detail: String, used: Double?, target: String }
struct PermissionApp: Equatable { let title: String, target: String }
struct PermissionsData: Equatable { let grants: [PermissionGrant], current: PermissionApp?, blocked: [String], only: [String]?; var problems: [String] = [] }
enum PermissionRow: Equatable {
    case grant(String, target: String)
    case revokeAll
    case block(String, target: String)
    case info(String)
    case separator
}
func permissionText(_ value: Any?, _ limit: Int) -> String? {
    guard let value = value as? String, !value.isEmpty, value.count <= limit,
        value.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7f && !(0x80...0x9f).contains($0.value) }) else { return nil }
    return value
}
let bundlePattern = #"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$"#
let grantTargetPattern = #"^(app:.{1,255}|electron:[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+|turbo)$"#
// Exact keys only; used is seconds since 1970 or null.
func permissionsData(_ value: Any?) -> PermissionsData? {
    guard let data = value as? [String: Any], Set(data.keys).isSubset(of: ["grants", "current", "blocked", "only", "problems"]),
        let rawGrants = data["grants"] as? [Any], rawGrants.count <= 24, let rawBlocked = data["blocked"] as? [Any], rawBlocked.count <= 24 else { return nil }
    var grants: [PermissionGrant] = []
    for raw in rawGrants {
        guard let grant = raw as? [String: Any], Set(grant.keys) == ["title", "detail", "used", "target"],
            let title = permissionText(grant["title"], 80), let detail = permissionText(grant["detail"], 40),
            let target = permissionText(grant["target"], 300), target.range(of: grantTargetPattern, options: .regularExpression) != nil else { return nil }
        var used: Double?
        if let number = grant["used"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite, number.doubleValue >= 0 { used = number.doubleValue }
        else if !(grant["used"] is NSNull) { return nil }
        grants.append(PermissionGrant(title: title, detail: detail, used: used, target: target))
    }
    let blocked = rawBlocked.compactMap { permissionText($0, 80) }
    guard blocked.count == rawBlocked.count else { return nil }
    var current: PermissionApp?
    if let raw = data["current"] {
        guard let app = raw as? [String: Any], Set(app.keys) == ["title", "target"], let title = permissionText(app["title"], 80),
            let target = permissionText(app["target"], 255), target.range(of: bundlePattern, options: .regularExpression) != nil else { return nil }
        current = PermissionApp(title: title, target: target)
    }
    var only: [String]?
    if let raw = data["only"] {
        guard let list = raw as? [Any], (1...12).contains(list.count) else { return nil }
        let sites = list.compactMap { permissionText($0, 80) }
        guard sites.count == list.count else { return nil }
        only = sites
    }
    var problems: [String] = []
    if let raw = data["problems"] {
        guard let list = raw as? [Any], list.count <= 3 else { return nil }
        problems = list.compactMap { permissionText($0, 200) }
        guard problems.count == list.count else { return nil }
    }
    return PermissionsData(grants: grants, current: current, blocked: blocked, only: only, problems: problems)
}
func usedWords(_ used: Double?, now: Double) -> String {
    guard let used = used else { return "not used yet" }
    let seconds = max(0, now - used)
    if seconds < 60 { return "used just now" }
    if seconds < 3600 { return "used \(Int(seconds / 60))m ago" }
    if seconds < 86400 { return "used \(Int(seconds / 3600))h ago" }
    return "used \(Int(seconds / 86400))d ago"
}
func permissionRows(_ data: PermissionsData, now: Double) -> [PermissionRow] {
    // Turbo's row has no Revoke: Turn Turbo Off… is turbo's one path, with its one confirmation. Revoke All leaves turbo too.
    var rows: [PermissionRow] = data.grants.isEmpty ? [.info("Nothing beyond this session's approvals")] : data.grants.flatMap { grant -> [PermissionRow] in
        let words = grant.title + " · " + grant.detail + " · " + usedWords(grant.used, now: now)
        return grant.target == "turbo" ? [.info(words), .info("Turn Turbo Off… or sleight-mcp turbo off stops turbo")] : [.grant(words, target: grant.target)]
    }
    if data.grants.contains(where: { $0.target != "turbo" }) { rows.append(.revokeAll) }
    rows += data.problems.map { .info($0) }
    if let current = data.current { rows += [.separator, .block("Never Act in " + current.title, target: current.target)] }
    if !data.blocked.isEmpty || data.only != nil {
        rows.append(.separator)
        rows += data.blocked.map { .info("Blocked: " + $0) }
        if let only = data.only { rows.append(.info("Acts only on: " + only.joined(separator: ", "))) }
        rows.append(.info("sleight-mcp permissions changes these"))
    }
    rows += [.separator, .info("ChatGPT's own Always allow list: in ChatGPT's settings")]
    return rows
}
// END STATUS MENU

// BEGIN HOOKUP
// Fable's menu bar glove (2026-10-18, picked by the owner): an open glove whose wrist breaks into the icon's square dabs, with
// the pointer at its fingertips. A vector template image, drawn by macOS in the bar's own colour.
let gloveGlyph = ##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 18" width="24" height="18"><g fill="none" stroke="#000" stroke-width="2" stroke-linecap="round"><line x1="5"  y1="3.5" x2="5"  y2="10"/><line x1="8"  y1="2"   x2="8"  y2="10"/><line x1="11" y1="2.8" x2="11" y2="10"/><line x1="14" y1="4.5" x2="14" y2="10"/><line x1="5.5" y1="12.5" x2="1.8" y2="8.5"/></g><path fill="#000" d="M4 9 H15 V11 L14 13.5 H6 L5 11 Z"/><rect x="6"    y="14.5" width="2"   height="2"   fill="#000"/><rect x="9.5"  y="15"   width="2"   height="2"   fill="#000"/><rect x="13"   y="14.5" width="2"   height="2"   fill="#000"/><rect x="2.5"  y="16"   width="2"   height="2"   fill="#000"/>"##
let menuGlyph = gloveGlyph + ##"<path fill="#000" d="M16.5 1 L16.5 9.75 L18.6 7.86 L20.4 11.22 L21.68 10.59 L19.95 7.44 L22.94 7.44 Z"/></svg>"##
// Turbo's connect hookup (LAWS): when turbo connects, the glove's four dabs rise into the wrist one after another, 150 ms apart,
// fading in on an ease-out the way the ghost hand's dabs trail it, and settle on the glyph. 10 frames 80 ms apart (0.8 s), on
// the menu bar button only: no window, no focus.
let hookupFrameCount = 10, hookupInterval = 0.08
func hookupConnects(from previous: String?, to status: String) -> Bool {
    status == "connected" && previous != "connected" && previous != "connected-idle"
}
func hookupFrame(_ glyph: String, _ index: Int) -> String {
    let t = Double(index + 1) / Double(hookupFrameCount)
    guard t < 1, let dabs = try? NSRegularExpression(pattern: #"<rect x="([\d.]+)"\s+y="([\d.]+)"[^>]*/>"#) else { return glyph }
    var frame = "", last = glyph.startIndex, dab = 0
    for match in dabs.matches(in: glyph, range: NSRange(glyph.startIndex..., in: glyph)) {
        guard let whole = Range(match.range, in: glyph), let xs = Range(match.range(at: 1), in: glyph), let ys = Range(match.range(at: 2), in: glyph),
            let x = Double(glyph[xs]), let y = Double(glyph[ys]) else { continue }
        let progress = min(1, max(0, (t - 0.15 * Double(dab)) / 0.4)), eased = 1 - pow(1 - progress, 3)
        frame += String(glyph[last..<whole.lowerBound]) + "<rect x=\"\(x)\" y=\"\(y + 4 * (1 - eased))\" width=\"2\" height=\"2\" fill=\"#000\" fill-opacity=\"\(eased)\"/>"
        last = whole.upperBound; dab += 1
    }
    return frame + String(glyph[last...])
}
// END HOOKUP

// BEGIN MODAL GUARD
// The card on screen, if any. When its sender's channel ends the card is aborted, so no button stays up that answers nothing.
final class ModalGuard {
    private var abort: (() -> Void)?
    var active: Bool { abort != nil }
    func run<T>(abort: @escaping () -> Void, _ body: () -> T) -> T {
        self.abort = abort
        defer { self.abort = nil }
        return body()
    }
    func close() { let abort = self.abort; self.abort = nil; abort?() }
}
// END MODAL GUARD

// BEGIN FOCUS RETURN
// The click that answers a card activates this accessory host (the card is a titled panel, and runModal activates it for an
// alert), and the host then stays active with no window. When it later exits, macOS activates another app, and in the
// Electron qualification (2026-10-22) that was the VS Code copy the card was about: in front 1034 of 1039 samples once the
// worker and its host exited. So when the last card closes, the host hands activation back to the person's latest app: the
// one in front just before the host activated, or else when the card appeared. It does so only if the host itself, the
// card's app or no app holds activation, and it never activates the card's app or a relaunched copy of a recorded one.
// Accepted trade-off: a card that times out or is aborted while the card's own app is in front returns focus too, even if
// the person chose that app themselves.
struct AppIdentity: Equatable { let pid: pid_t; let bundle: String?; let launched: Double? }
struct CardTargets {
    var pids: Set<pid_t> = [], bundles: Set<String> = []
    mutating func add(_ data: [String: Any]) {
        guard let target = cardTarget(data) else { return }
        if let pid = target.pid { pids.insert(pid) }
        if let bundle = target.bundle { bundles.insert(bundle) }
    }
    mutating func merge(_ other: CardTargets) { pids.formUnion(other.pids); bundles.formUnion(other.bundles) }
    func contains(_ app: AppIdentity) -> Bool { pids.contains(app.pid) || app.bundle.map { bundles.contains($0) } == true }
}
final class FocusReturn {
    let host: pid_t
    let frontmost: () -> pid_t?, identify: (pid_t) -> AppIdentity?, hostActive: () -> Bool, activate: (pid_t) -> Void
    private(set) var previous: AppIdentity?
    private(set) var open = 0
    // The apps the open cards are about, and those of the cards closed since the last record.
    private var targets = CardTargets(), recent = CardTargets()
    init(host: pid_t, frontmost: @escaping () -> pid_t?, identify: @escaping (pid_t) -> AppIdentity?, hostActive: @escaping () -> Bool,
        activate: @escaping (pid_t) -> Void) {
        self.host = host; self.frontmost = frontmost; self.identify = identify; self.hostActive = hostActive; self.activate = activate
    }
    // Activation moves asynchronously, so right after a card closes the frontmost app can still name this host or the card's
    // app. Neither is ever recorded: the earlier record carries over until another app is in front.
    private func record() {
        guard let pid = frontmost(), pid != host, let app = identify(pid), !targets.contains(app), !recent.contains(app) else { return }
        previous = app; recent = CardTargets()
    }
    // A card or alert is about to show.
    func presenting(_ data: [String: Any]) { open += 1; targets.add(data); record() }
    // NSApplication.willBecomeActiveNotification: the app in front now is the person's latest choice.
    func hostActivating() { if open > 0 { record() } }
    // A card or alert closed: answered, timed out or aborted. Returns the pid it activated.
    @discardableResult func dismissed() -> pid_t? {
        guard open > 0 else { return nil }
        open -= 1
        guard open == 0 else { return nil }
        let closed = targets
        targets = CardTargets(); recent.merge(closed)
        guard let previous = previous, !closed.contains(previous), identify(previous.pid) == previous else { return nil }
        // While the host is active the workspace's frontmost app can lag, so activity decides.
        if !hostActive(), let pid = frontmost(), pid != host {
            guard let app = identify(pid), closed.contains(app) else { return nil }
        }
        activate(previous.pid)
        return previous.pid
    }
}
// The app a debugger or relaunch card is about: its pid (none before launch) and bundle. Other cards name no app.
func cardTarget(_ data: [String: Any]) -> (pid: pid_t?, bundle: String?)? {
    guard let app = data["app"] as? [String: Any] else { return nil }
    let pid = (app["pid"] as? NSNumber).map { $0.int32Value }.flatMap { $0 > 0 ? $0 : nil }
    return (pid, app["bundleId"] as? String)
}
// END FOCUS RETURN

// BEGIN ASK CARD
// The ask.js layout in the nonce-bound host. Protected actions retain GB12's native event guard.
struct AskCard {
    let question: String, detail: String, host: String, icon: String, kind: String
    let choices: [String]
    var diagnostics: String = ""
    var thread = false // a T3 Code thread, where the yes outlives the session
    var labels: [String] {
        if kind == "app" || kind == "action" { return ["Don't allow", kind == "app" ? "Allow this session" : "Allow once"] }
        let names = ["once": "Allow once", "session": thread ? "Allow in this thread" : "Allow this session", "always": "Always allow", "relaunch": "Quit and reopen", "continue": "Continue", "cancel": ["relaunch", "handoff"].contains(kind) ? "Cancel" : "Don't allow"]
        return choices.map { names[$0] ?? "Cancel" }
    }
}
func askCard(_ data: [String: Any], _ choices: [String]) -> AskCard? {
    guard Set(data.keys) == ["view", "operation", "presentation"],
        let view = data["view"] as? [String: Any], view["clientSession"] as? String == "Grok Bot",
        let operation = data["operation"] as? [String: Any],
        let text = data["presentation"] as? [String: Any],
        Set(text.keys) == ["style", "question", "detail", "host", "icon", "kind"], text["style"] as? String == "ask",
        let question = text["question"] as? String, !question.isEmpty, question.utf8.count <= 16384,
        let detail = text["detail"] as? String, detail.utf8.count <= 16384,
        let host = text["host"] as? String, host == "Grok Bot",
        let icon = text["icon"] as? String, icon.hasPrefix("/"), icon.hasSuffix("/assets/icon.png"),
        let kind = text["kind"] as? String, ["app", "action"].contains(kind),
        choices == ["once", "cancel"] else { return nil }
    // Only an app grant for this session may use the host-answerable Allow button.
    if kind == "app" {
        guard view["scope"] as? String == "Allow for this Grok Bot session only",
            operation["scope"] as? String == "Allow for this Grok Bot session only", operation["request"] is String else { return nil }
    }
    return AskCard(question: question, detail: detail, host: host, icon: icon, kind: kind, choices: ["cancel", "once"])
}

func consentIconPath(_ icon: String = ProcessInfo.processInfo.environment["SLEIGHT_CONSENT_ICON"] ?? "") -> String {
    // Only the trusted native launcher supplies this value, from its installed assets directory.
    guard icon.hasPrefix("/"), icon.hasSuffix("/assets/icon.png") else { return "" }
    return icon
}
// No page words or credential fields enter this card. Tab/session identifiers
// come from the worker, and Continue is protected by the same person input guard.
func handoffFrame(_ data: [String: Any], _ choices: [String]) -> (session: String, tab: String?, app: String?)? {
    func identifier(_ value: Any?) -> String? {
        guard let value = value as? String, !value.isEmpty, value.count <= 4096,
            value.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7f && !(0x80...0x9f).contains($0.value) }) else { return nil }
        return value
    }
    let native = data["app"] != nil
    guard Set(data.keys) == Set(["kind", "session", "turn", native ? "app" : "tab"]), data["kind"] as? String == "handoff",
        let session = identifier(data["session"]), identifier(data["turn"]) != nil,
        choices == ["continue", "cancel"] else { return nil }
    if native {
        guard let app = identifier(data["app"]), app.count <= 255,
            app.range(of: "^[A-Za-z0-9][A-Za-z0-9-]*(\\.[A-Za-z0-9-]+)+$", options: .regularExpression) != nil else { return nil }
        return (session, nil, app)
    }
    guard let tab = identifier(data["tab"]), tab.range(of: "^t[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil else { return nil }
    return (session, tab, nil)
}
// Only the Glide parent sends these frames. Notifications have no app signer.
// Keep it disjoint from operation sheets and the session-only shell prompt.
func glideAppCard(_ data: [String: Any], _ choices: [String]) -> AskCard? {
    guard data["kind"] as? String == "glide-app", choices == ["session", "always", "cancel"],
        let host = data["host"] as? String, host.range(of: "^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,39}$", options: .regularExpression) != nil,
        let question = data["question"] as? String, !question.isEmpty, question.utf8.count <= 2048 else { return nil }
    if Set(data.keys) == ["kind", "host", "question", "notifications"], data["notifications"] as? Bool == true {
        let detail = "Banners can include private messages and sign-in codes from any app. Allow this session gives access until the session ends. Always allow lasts until you revoke it."
        return AskCard(question: question, detail: detail, host: host, icon: consentIconPath(), kind: "glide-app",
            choices: ["cancel", "session", "always"])
    }
    // The parent names the thread only where it keeps the yes for it.
    let thread = data["thread"] as? Bool == true
    guard Set(data.keys) == Set(["kind", "host", "question", "bundleId", "team"] + (thread ? ["thread"] : [])),
        let bundle = data["bundleId"] as? String, bundle.utf8.count <= 255,
        bundle.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]*$", options: .regularExpression) != nil,
        let team = data["team"] as? String, team.range(of: "^(apple|[A-Z0-9]{10})$", options: .regularExpression) != nil
        else { return nil }
    let allow = thread ? "Allow in this thread lets the agent click and type in the app whenever it works in this thread."
        : "Allow this session lets the agent click and type in the app until this session ends."
    let detail = "Bundle: \(bundle)\nSigner: \(team)\n\(allow) Always allow adds this app to your pre-approved list until you revoke it."
    return AskCard(question: question, detail: detail, host: host, icon: consentIconPath(), kind: "glide-app",
        choices: ["cancel", "session", "always"], thread: thread)
}
func automaticCard(_ data: [String: Any], _ choices: [String]) -> AskCard? {
    if data["kind"] as? String == "glide-app" { return glideAppCard(data, choices) }
    if data["presentation"] != nil { return askCard(data, choices) }
    // Both runtimes send ordinary payments without a shell presentation.
    // Keep the host label trusted and route Allow once through the action input guard.
    if choices == ["once", "cancel"], Set(data.keys) == ["view", "operation"],
        let view = data["view"] as? [String: String], Set(view.keys) == ["clientSession", "origin"],
        let operation = data["operation"] as? [String: Any], Set(operation.keys) == ["payment"],
        let payment = operation["payment"] as? [String: String], Set(payment.keys) == ["question", "detail"],
        let question = payment["question"], !question.isEmpty, let detail = payment["detail"], !detail.isEmpty {
        return AskCard(question: question, detail: detail, host: "sleight", icon: consentIconPath(), kind: "action",
            choices: ["cancel", "once"])
    }
    if let handoff = handoffFrame(data, choices) {
        let target = handoff.tab.map { "tab " + $0 } ?? (handoff.app ?? "")
        let continuation = handoff.app != nil ? "Continue acquires and reads the same app fresh, including its new window. "
            : "Continue reads this tab or its owned opener again. "
        return AskCard(question: "Finish signing in or entering your code in " + target,
            detail: "Use the app or your password manager yourself. sleight is paused. Confirm Continue only after the secret fields are gone. To use the keyboard, focus the confirmation field first. " + continuation + "Payments and submits still need their usual checks. Cancel leaves your work open. This request expires in at most four minutes.",
            host: "sleight", icon: consentIconPath(), kind: "handoff", choices: ["cancel", "continue"], diagnostics: "Session: " + handoff.session)
    }
    guard let card = appFrame(data, choices) else { return nil }
    let words = appCardText(card)
    return AskCard(question: words.title, detail: words.summary, host: "sleight", icon: consentIconPath(), kind: card.kind,
        choices: ["cancel"] + choices.filter { $0 != "cancel" }, diagnostics: words.identity)
}

final class HandoffPanel: NSPanel, ConsentWordFocusing {
    private var wordFocusAllowed = false
    override var canBecomeKey: Bool { wordFocusAllowed }
    override var canBecomeMain: Bool { false }
    func focusWordField(_ field: ConsentWordField) -> Bool {
        guard field.window === self, field.isEnabled else { return false }
        wordFocusAllowed = true
        guard makeFirstResponder(field) else { wordFocusAllowed = false; return false }
        // A nonactivating panel takes keys only after the person focuses this
        // field. Showing or reviewing the card never calls this method.
        makeKey()
        wordFocusAllowed = isKeyWindow
        guard wordFocusAllowed else { _ = makeFirstResponder(nil); return false }
        return firstResponder === field
    }
    override func resignKey() {
        wordFocusAllowed = false
        _ = makeFirstResponder(nil)
        super.resignKey()
    }
}
final class AskCardPanel: NSObject {
    let panel: NSPanel
    let passive: Bool
    let answer: (String) -> Void
    var actions: [ConsentInputAction] = []
    var typing: ConsentTyping?
    var timer: Timer?
    var finished = false
    let choices: [String]
    let content = NSView()
    let text = NSView()
    let scroll = NSScrollView()
    let detailsScroll = NSScrollView()
    let detailsText = NSTextField(wrappingLabelWithString: "")
    let disclosure = NSButton(title: "Details", target: nil, action: nil)
    let feedback = AskCardFeedback(wrappingLabelWithString: "")
    let icon = NSImageView()
    var fields: [NSTextField] = []
    var buttons: [NSButton] = []
    var expanded = false
    var area: NSRect
    init(_ card: AskCard, deadline: Double, answer: @escaping (String) -> Void) {
        self.answer = answer
        passive = card.kind == "handoff"
        choices = card.choices
        func label(_ text: String, _ size: CGFloat, _ weight: NSFont.Weight, _ color: NSColor) -> NSTextField {
            let field = NSTextField(wrappingLabelWithString: text)
            field.font = .systemFont(ofSize: size, weight: weight); field.textColor = color
            return field
        }
        let eyebrow = label(card.host == "sleight" ? "sleight · computer use" : "sleight · " + card.host + " computer use", 10, .medium, .tertiaryLabelColor)
        let title = label(card.question, 13, .semibold, .labelColor)
        let body = label(card.detail, 11, .regular, .secondaryLabelColor)
        let screen = NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main
        area = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1024, height: 768)
        panel = passive ? HandoffPanel(contentRect: .zero,
            styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: false)
            : NSPanel(contentRect: .zero, styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        super.init()
        if passive { panel.becomesKeyOnlyIfNeeded = true }
        panel.title = "sleight"; panel.titlebarAppearsTransparent = true; panel.titleVisibility = .hidden
        panel.isMovableByWindowBackground = true; panel.isOpaque = false; panel.backgroundColor = .clear
        // Keep the card visible while the accessory host is inactive.
        panel.hidesOnDeactivate = false
        panel.level = .modalPanel; panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { panel.standardWindowButton(button)?.isHidden = true }
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: .zero)
            glass.cornerRadius = 22; glass.contentView = content; panel.contentView = glass
        } else {
            let frost = NSVisualEffectView(frame: .zero)
            frost.material = .hudWindow; frost.blendingMode = .behindWindow; frost.state = .active
            frost.wantsLayer = true; frost.layer?.cornerRadius = 16; frost.layer?.masksToBounds = true
            frost.addSubview(content); panel.contentView = frost
        }
        icon.image = NSImage(contentsOfFile: card.icon) ?? NSImage(systemSymbolName: "hand.raised.fill", accessibilityDescription: "sleight")
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.wantsLayer = true; icon.layer?.cornerRadius = 12; icon.layer?.masksToBounds = true; content.addSubview(icon)
        fields = [eyebrow, title, body]
        for field in fields { text.addSubview(field) }
        scroll.drawsBackground = false
        scroll.documentView = text; content.addSubview(scroll)
        feedback.font = .systemFont(ofSize: 10); feedback.textColor = .secondaryLabelColor; content.addSubview(feedback)
        feedback.changed = { [weak self] in self?.layout() }
        detailsText.stringValue = card.diagnostics; detailsText.font = .systemFont(ofSize: 10)
        detailsText.textColor = .secondaryLabelColor; detailsText.isSelectable = true
        detailsScroll.drawsBackground = false; detailsScroll.hasVerticalScroller = true
        detailsScroll.documentView = detailsText; content.addSubview(detailsScroll)
        disclosure.setButtonType(.momentaryPushIn); disclosure.isBordered = false
        disclosure.alignment = .left; disclosure.imagePosition = .imageLeading
        disclosure.target = self; disclosure.action = #selector(toggleDetails(_:))
        disclosure.font = .systemFont(ofSize: 11); content.addSubview(disclosure)
        let labels = card.labels, choices = card.choices
        for index in choices.indices {
            let button = NSButton(title: labels[index], target: self, action: #selector(press(_:)))
            button.tag = index
            button.controlSize = .large
            if index == 0 { button.keyEquivalent = "\u{1b}" }
            // Return has no default action, as in ask.js.
            // A resting accent can look like a different choice was pressed when the panel activates.
            // Let AppKit highlight only the button the person is pressing.
            if #available(macOS 26.0, *) { button.tintProminence = .none }
            content.addSubview(button)
            buttons.append(button)
            if personChoice(card.kind, choices[index]) {
                objc_setAssociatedObject(button, &consentFeedbackKey, feedback, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
                actions.append(ConsentInputAction(button, mouseOnly: passive))
            }
        }
        if !actions.isEmpty {
            typing = ConsentTyping(actions)
            content.addSubview(typing!)
        }
        layout()
        timer = Timer.scheduledTimer(withTimeInterval: max(0.001, deadline / 1000 - Date().timeIntervalSince1970), repeats: false) { [weak self] _ in
            self?.finish(card.kind == "glide-app" ? "expired" : "cancel")
        }
    }
    func layout(in availableArea: NSRect? = nil) {
        let area = availableArea ?? self.area
        self.area = area
        let pad: CGFloat = 20, textX: CGFloat = 92, gap: CGFloat = 8, buttonHeight: CGFloat = 28
        let intrinsicWidths = buttons.map { ceil($0.intrinsicContentSize.width) }
        let preferredWidths = intrinsicWidths.map { max(96, $0 + 12) }
        let gaps = gap * CGFloat(max(0, buttons.count - 1))
        let preferredRow = preferredWidths.reduce(0, +) + gaps
        let minimumRow = intrinsicWidths.reduce(0, +) + gaps
        let buttonPad = max(8, min(pad, (area.width - minimumRow) / 2))
        let width = max(minimumRow + buttonPad * 2, min(max(400, textX + preferredRow + pad), area.width))
        let textWidth = width - textX - pad
        // On a narrow display the row may use the icon column, preserving every label on one line.
        let buttonX = textWidth >= minimumRow ? textX : buttonPad
        let rowWidth = width - buttonX - buttonPad
        let baseWidths = rowWidth >= preferredRow ? preferredWidths : intrinsicWidths
        let extraWidth = (rowWidth - baseWidths.reduce(0, +) - gaps) / CGFloat(buttons.count)
        let widths = baseWidths.map { $0 + extraWidth }
        func measure(_ field: NSTextField, _ width: CGFloat) -> CGFloat {
            field.preferredMaxLayoutWidth = width
            return ceil(field.sizeThatFits(NSSize(width: width, height: 100000)).height)
        }
        let heights = fields.map { measure($0, textWidth) }
        let textHeight = heights.reduce(0, +) + 6
        let hasDetails = !detailsText.stringValue.isEmpty
        let disclosureHeight: CGFloat = hasDetails ? 26 : 0
        let feedbackHeight: CGFloat = feedback.stringValue.isEmpty ? 0 : measure(feedback, textWidth) + gap
        let typingHeight = typing.map { $0.fit(width: textWidth) + gap } ?? 0
        let fixedHeight = pad * 2 + 18 + buttonHeight + disclosureHeight + feedbackHeight + typingHeight
        let detailsWanted = expanded && hasDetails ? measure(detailsText, textWidth - 18) : 0
        // Reserve a readable Details viewport before a long summary consumes the available height.
        let detailsReserved = min(detailsWanted, min(120, max(0, area.height - fixedHeight - 56 - 48)))
        let summaryBudget = area.height - fixedHeight - 40 - (detailsReserved > 0 ? detailsReserved + gap : 0)
        let topHeight = min(max(56, textHeight), max(56, summaryBudget))
        let detailHeight = min(detailsWanted, max(0, area.height - fixedHeight - topHeight - 48))
        let detailsHeight = detailHeight > 0 ? detailHeight + gap : 0
        let height = fixedHeight + topHeight + detailsHeight
        // Preserve the top edge during disclosure/refusal so the existing controls never change consent targets.
        let wasSized = panel.frame.width > 0
        let origin = wasSized ? NSPoint(x: max(area.minX, min(panel.frame.minX, area.maxX - width)),
            y: max(area.minY, min(area.maxY - height, panel.frame.maxY - height))) :
            NSPoint(x: area.midX - width / 2, y: area.minY + (area.height - height) * 0.62)
        panel.setFrame(NSRect(origin: origin, size: NSSize(width: width, height: height)), display: false)
        content.frame = NSRect(x: 0, y: 0, width: width, height: height)
        panel.contentView?.frame = content.frame
        icon.frame = NSRect(x: pad, y: height - pad - 56, width: 56, height: 56)
        text.frame = NSRect(x: 0, y: 0, width: textWidth, height: textHeight)
        var y = textHeight
        for index in fields.indices {
            y -= [0.0, 2.0, 4.0][index] + heights[index]
            fields[index].frame = NSRect(x: 0, y: y, width: textWidth, height: heights[index])
        }
        scroll.frame = NSRect(x: textX, y: height - pad - topHeight, width: textWidth, height: topHeight)
        scroll.hasVerticalScroller = textHeight > topHeight
        scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, textHeight - topHeight)))
        disclosure.isHidden = !hasDetails
        disclosure.frame = NSRect(x: textX, y: scroll.frame.minY - disclosureHeight, width: 90, height: 22)
        disclosure.image = NSImage(systemSymbolName: expanded ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
        disclosure.setAccessibilityValue(expanded ? "Expanded" : "Collapsed")
        detailsScroll.isHidden = detailHeight == 0
        detailsScroll.frame = NSRect(x: textX, y: disclosure.frame.minY - detailsHeight, width: textWidth, height: detailHeight)
        detailsText.isHidden = detailHeight == 0
        detailsText.frame = NSRect(x: 0, y: 0, width: textWidth - 18, height: measure(detailsText, textWidth - 18))
        detailsScroll.contentView.scroll(to: NSPoint(x: 0, y: detailsText.isFlipped ? 0 : max(0, detailsText.frame.height - detailHeight)))
        feedback.isHidden = feedbackHeight == 0
        feedback.frame = NSRect(x: textX, y: pad, width: textWidth, height: max(0, feedbackHeight - gap))
        typing?.frame.origin = NSPoint(x: textX, y: pad + feedbackHeight + buttonHeight + gap)
        var x = buttonX
        for index in buttons.indices {
            buttons[index].frame = NSRect(x: x, y: pad + feedbackHeight, width: widths[index], height: buttonHeight)
            x += widths[index] + gap
        }
    }
    @objc func toggleDetails(_ sender: NSButton) { expanded.toggle(); layout() }
    func show() {
        if passive { panel.orderFrontRegardless() } else { panel.makeKeyAndOrderFront(nil) }
        consentArming(panel).presented()
        NSSound(named: "Glass")?.play()
    }
    func review() {
        if passive { panel.orderFrontRegardless() } else { panel.makeKeyAndOrderFront(nil) }
        consentArming(panel).presented()
    }
    @objc func press(_ sender: NSButton) {
        guard choices.indices.contains(sender.tag) else { return }
        finish(choices[sender.tag])
    }
    func finish(_ choice: String) {
        guard !finished else { return }
        close(); answer(choice)
    }
    func close() {
        finished = true; timer?.invalidate(); timer = nil; typing?.invalidate(); panel.orderOut(nil)
        // The guarded action retains its original target (this card). Break that cycle after dismissal.
        actions.removeAll()
    }
}
final class AskCardFeedback: NSTextField {
    var changed: (() -> Void)?
    override var stringValue: String { didSet { changed?() } }
}
// END ASK CARD

// One nonce per channel in the shared host: the hand's sender and turbo's worker each bind their own, and neither binds the other's.
final class NonceBook {
    let lock = NSLock()
    var bound: [String: String] = [:]
    func admit(_ channel: String, _ nonce: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if let mine = bound[channel] { return mine == nonce }
        if bound.values.contains(nonce) { return false }
        bound[channel] = nonce
        return true
    }
    func resetConsent() { lock.lock(); defer { lock.unlock() }; bound.removeValue(forKey: "consent") }
    func nonce(_ channel: String) -> String? { lock.lock(); defer { lock.unlock() }; return bound[channel] }
}
let nonceBook = NonceBook()
// The person's click on the Ghost Hand row, the hand channel's only output, on the shared host's stdout. No hand frame is ever
// answered; the relay writes hand.json from this.
func writeHandToggle(_ enabled: Bool) {
    guard let nonce = nonceBook.nonce("hand"),
        let bytes = try? JSONSerialization.data(withJSONObject: ["hand": "toggle", "nonce": nonce, "enabled": enabled], options: [.sortedKeys]) else { return }
    FileHandle.standardOutput.write(bytes + Data([10]))
}
// A hand fault may leave the shared consent process alive, so process exit alone cannot detect control loss.
func writeHandControlGone() {
    guard let nonce = nonceBook.nonce("hand"), let bytes = try? JSONSerialization.data(withJSONObject: ["hand": "control-gone", "nonce": nonce]) else { return }
    FileHandle.standardOutput.write(bytes + Data([10]))
}
func handControlExit(_ frame: [String: Any], nonce: String?) -> Bool {
    guard let nonce = nonce else { return false }
    return Set(frame.keys) == ["hand", "nonce"] && frame["hand"] as? String == "control-exit" && frame["nonce"] as? String == nonce
}
// Pause requests are prepared, committed, then confirmed on the hand's nonce-bound channel.
// A missed acknowledgment leaves the displayed state unchanged and exposes a retry mark.
final class CursorPauseControl {
    private(set) var paused = false, failed = false
    private(set) var pending: (token: String, value: Bool, before: Bool, deadline: Double)?
    private var applied: (token: String, before: Bool)?
    var changed: ((Bool) -> Void)?
    var nonce: () -> String? = { nonceBook.nonce("hand") }
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    var send: ([String: Any]) -> Bool = { frame in
        guard let data = try? JSONSerialization.data(withJSONObject: frame, options: [.sortedKeys]) else { return false }
        do { try FileHandle.standardOutput.write(contentsOf: data + Data([10])); return true } catch { return false }
    }
    var schedule: (Double, @escaping () -> Void) -> Void = { delay, task in DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task) }
    func set(_ value: Bool) { paused = value; changed?(value) }
    func emit(_ phase: String, _ token: String, _ value: Bool) -> Bool {
        guard let nonce = nonce() else { return false }
        return send(["hand": "pause", "nonce": nonce, "paused": value, "token": token, "phase": phase])
    }
    @discardableResult func click(_ event: NSEvent?, windowMatches: Bool, highlighted: Bool = true, accessibility: Bool = false) -> Bool {
        guard pending == nil,
            personActivation(event, windowMatches: windowMatches, highlighted: highlighted, accessibility: accessibility, now: now()) else { return false }
        return request(!paused)
    }
    // Internal continuation of a hardware-authenticated badge drag, never a consent action.
    @discardableResult func request(_ value: Bool) -> Bool {
        guard pending == nil, value != paused else { return false }
        applied = nil
        guard nonce() != nil else { failed = true; changed?(paused); return false }
        let token = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        pending = (token, value, paused, now() + 0.5); failed = false
        guard emit("request", token, value) else { pending = nil; failed = true; changed?(paused); return false }
        schedule(0.5) { [weak self] in if self?.pending?.token == token { self?.expire() } }
        return true
    }
    func expire() {
        guard let request = pending else { return }
        pending = nil; failed = true
        _ = emit("cancel", request.token, request.value)
        set(request.before)
    }
    func receive(_ phase: String, token: String, value: Bool) {
        if phase == "restore" { pending = nil; applied = nil; failed = false; set(value); _ = emit("restored", token, value); return }
        if phase == "aborted", let previous = applied, previous.token == token {
            applied = nil; pending = nil; failed = true; set(previous.before); return
        }
        guard let request = pending, request.token == token, request.value == value else { return }
        guard now() < request.deadline else { expire(); return }
        if phase == "ready" { _ = emit("commit", token, value) }
        else if phase == "applied" {
            guard emit("confirm", token, value) else { expire(); return }
            applied = (token, request.before); pending = nil; failed = false; set(value)
        } else if phase == "aborted" { pending = nil; failed = true; set(request.before) }
    }
}
final class CursorPauseMenuItem: NSMenuItem {
    var refused: (() -> Void)?
    override func accessibilityPerformPress() -> Bool { refused?(); return false }
    override func accessibilityPerformAction(_ action: NSAccessibility.Action) { if action == .press { refused?() } else { super.accessibilityPerformAction(action) } }
}
// A Permissions row's click, on the hand channel's stdout beside the toggle: revoke or block with its target, or revoke-all.
func writePermissionEvent(_ event: [String: String]) {
    guard let nonce = nonceBook.nonce("hand"), let op = event["permissions"], ["revoke", "revoke-all", "block"].contains(op),
        let bytes = try? JSONSerialization.data(withJSONObject: event.merging(["nonce": nonce]) { $1 }, options: [.sortedKeys]) else { return }
    FileHandle.standardOutput.write(bytes + Data([10]))
}
func glyphImage(_ svg: String) -> NSImage? {
    guard let data = svg.data(using: .utf8), let image = NSImage(data: data) else { return nil }
    image.size = NSSize(width: 24, height: 18)
    image.isTemplate = true
    return image
}

let channelValidationOnly = CommandLine.arguments.dropFirst().first == "--channels-selftest"

// BEGIN MENU INSTANCE
// A session never waits for menu ownership. Sessions share their own presence file; the standalone menu checks it and
// yields. Keep lock inodes after release so hosts cannot accidentally acquire separate banks.
final class MenuInstance {
    private var descriptor: Int32 = -1
    private var snapshot = stat()
    private var heldPath = ""
    private var reported = Set<String>()
    private(set) var reason: String?
    private func note(_ value: String, standalone: Bool) -> Bool {
        reason = value
        if reported.insert(value).inserted {
            FileHandle.standardError.write(Data("sleight menu: \(value); \(standalone ? "standalone yields" : "session keeps its menu")\n".utf8))
        }
        return !standalone
    }
    private func valid(_ info: stat) -> Bool {
        info.st_uid == getuid() && info.st_nlink == 1 && info.st_mode & S_IFMT == S_IFREG && info.st_mode & 0o7777 == 0o600
    }
    private func same(_ a: stat, _ b: stat) -> Bool {
        a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size && a.st_mode == b.st_mode &&
            a.st_uid == b.st_uid && a.st_nlink == b.st_nlink && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
            a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec && a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec && a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec
    }
    private func openLock(_ path: String) -> Int32 {
        var fd = open(path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK, mode_t(0o600))
        if fd < 0 && errno == EEXIST { fd = open(path, O_RDWR | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK) }
        guard fd >= 0 else { return -1 }
        var info = stat(), named = stat()
        guard fstat(fd, &info) == 0, lstat(path, &named) == 0, valid(info), same(info, named) else { close(fd); return -1 }
        return fd
    }
    func claim(_ path: String = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/sleight/menu-presence.lock").path, standalone: Bool = true) -> Bool {
        reason = nil
        let folder = (path as NSString).deletingLastPathComponent
        if mkdir(folder, mode_t(0o700)) != 0 && errno != EEXIST { return note("unavailable-directory", standalone: standalone) }
        let dir = open(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        guard dir >= 0 else { return note("unsafe-directory", standalone: standalone) }
        defer { close(dir) }
        var directory = stat()
        guard fstat(dir, &directory) == 0, directory.st_uid == getuid(), directory.st_mode & S_IFMT == S_IFDIR,
            directory.st_mode & 0o7777 == 0o700 else { return note("unsafe-directory", standalone: standalone) }
        if descriptor >= 0 {
            var current = stat(), named = stat()
            guard fstat(descriptor, &current) == 0, lstat(heldPath, &named) == 0, valid(current), same(snapshot, current), same(current, named) else {
                release(); return note("changed-lock", standalone: standalone)
            }
            if !standalone { return true }
        }
        let sessionPath = folder + "/menu-session.lock"
        if standalone {
            let session = openLock(sessionPath)
            guard session >= 0 else { return note("unsafe-lock", standalone: true) }
            let free = flock(session, LOCK_EX | LOCK_NB) == 0
            let code = errno
            close(session)
            if !free { return note(code == EWOULDBLOCK ? "session-present" : "unavailable-lock", standalone: true) }
            if descriptor >= 0 { return true }
        }
        let lockPath = standalone ? path : sessionPath
        let fd = openLock(lockPath)
        guard fd >= 0 else { return note("unsafe-lock", standalone: standalone) }
        guard flock(fd, (standalone ? LOCK_EX : LOCK_SH) | LOCK_NB) == 0 else {
            let held = errno == EWOULDBLOCK; close(fd)
            return note(held ? "held-lock" : "unavailable-lock", standalone: standalone)
        }
        var info = stat()
        guard fstat(fd, &info) == 0 else { close(fd); return note("unavailable-lock", standalone: standalone) }
        descriptor = fd; snapshot = info; heldPath = lockPath; return true
    }
    func release() { if descriptor >= 0 { close(descriptor); descriptor = -1 } }
    deinit { release() }
}
// END MENU INSTANCE
func writeMenuReady(_ existing: Bool) {
    guard let nonce = nonceBook.nonce("hand"), let data = try? JSONSerialization.data(withJSONObject:
        ["hand": "menu-ready", "nonce": nonce, "existing": existing]) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}
// The same plan controls the live menu and the no-window dump.
struct SettingsMenuPlan {
    let menuOnly: Bool
    var consentOnly = false, hasRequests = false
    var pause: Bool { !menuOnly && !consentOnly }
    var quit: Bool { menuOnly }
    func visible(retiring: Bool, owns: Bool) -> Bool { !retiring && (consentOnly ? hasRequests : !menuOnly || owns) }
    var json: [String: Any] { ["pause": pause, "resume": pause, "quit": quit, "drawsCursor": pause,
        "extraRows": quit ? ["Quit Menu"] : []] }
}
final class ConsentHost: NSObject, NSApplicationDelegate, NSMenuDelegate, GlideStopSurface {
    var settingsMenu = false, settingsReady = false
    let menuInstance = MenuInstance()
    var menuRetry: Timer?
    var menuBusy = false
    private var menuExpiry: Timer?
    let cursorPause = CursorPauseControl()
    var cursorControlSession = false
    var controlRetiring = false
    lazy var item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    var pending: [String: [String: Any]] = [:]
    var nonce: String?
    let outputLock = NSLock()
    // The consent channel: stdin and stdout, or fds 3 and 4 in the shared host, where its end leaves the hand running. The
    // hand-only host (--menu) has none. The shared host ends when both its channels have.
    var input: FileHandle? = FileHandle.standardInput, output = FileHandle.standardOutput, shared = false
    var consentOpen = true, handOpen = true
    var activeAsk: (id: String, panel: AskCardPanel)?
    func closeAsk() { guard let ask = activeAsk else { return }; ask.panel.close(); activeAsk = nil; if !ask.panel.passive { focus.dismissed() } }
    func reviewAsk(_ id: String) -> Bool {
        guard let frame = pending[id], let data = frame["data"] as? [String: Any],
            let choices = frame["choices"] as? [String], automaticCard(data, choices) != nil else { return false }
        if activeAsk?.id == id { activeAsk?.panel.review() } else { showNextAsk() }
        return true
    }
    func showNextAsk() {
        if channelValidationOnly { return }
        guard activeAsk == nil, !modal.active else { return }
        for id in pending.keys.sorted() {
            guard let frame = pending[id], let data = frame["data"] as? [String: Any],
                let choices = frame["choices"] as? [String], let card = automaticCard(data, choices),
                let deadline = frame["deadline"] as? Double else { continue }
            if deadline <= Date().timeIntervalSince1970 * 1000 { pending.removeValue(forKey: id); continue }
            let panel = AskCardPanel(card, deadline: deadline) { [weak self] choice in
                guard let self = self, self.activeAsk?.id == id else { return }
                self.activeAsk = nil; if card.kind != "handoff" { self.focus.dismissed() }; self.respond(id, choice); self.showNextAsk()
            }
            activeAsk = (id, panel); if !panel.passive { focus.presenting(data) }; panel.show(); return
        }
        rebuildMenu()
    }
    let modal = ModalGuard()
    let focus = FocusReturn(host: getpid(), frontmost: { NSWorkspace.shared.frontmostApplication?.processIdentifier },
        identify: { pid in
            guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return nil }
            return AppIdentity(pid: pid, bundle: app.bundleIdentifier, launched: app.launchDate?.timeIntervalSince1970)
        },
        hostActive: { NSApp.isActive },
        activate: { pid in
            guard let app = NSRunningApplication(processIdentifier: pid) else { return }
            if #available(macOS 14.0, *) { NSApp.yieldActivation(to: app); _ = app.activate(from: .current, options: []) }
            else { _ = app.activate(options: []) }
        })
    override init() {
        super.init()
        if !channelValidationOnly { item.isVisible = false }
        // Posted on the main thread before the activating click is handled; nil queue runs it there and then.
        NotificationCenter.default.addObserver(forName: NSApplication.willBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.focus.hostActivating()
        }
    }
    func personModal(_ alert: NSAlert, choices: [String], kind: String) -> NSApplication.ModalResponse {
        if channelValidationOnly { return .abort }
        let actions = consentInputActions(alert, choices: choices, kind: kind)
        defer { for action in actions { action.typing?.invalidate() } }
        focus.presenting([:])
        consentArming(alert.window).presented()
        let result = withExtendedLifetime(actions) { modal.run(abort: { NSApp.abortModal() }) { alert.runModal() } }
        focus.dismissed()
        // A shell card received during the modal waits until its run loop has ended.
        DispatchQueue.main.async { self.showNextAsk() }
        return result
    }
    // The hand channel's state in the shared host: its setting, the version for its block, and when sleight last acted.
    var hand: (enabled: Bool, version: String)?
    var offersCursor: Bool { settingsMenu || hand != nil }
    // The Permissions submenu's rows from the hand channel; its times are worded again each time the submenu opens.
    var permissions: PermissionsData?
    var usage: UsageStats?
    let cursorPicker = CursorPickerHost()
    var hookupTimer: Timer?

    var yieldingApp: String?
    var status: String?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !channelValidationOnly {
            if let image = glyphImage(menuGlyph) { item.button?.image = image } else { item.button?.title = "sleight" }
            item.isVisible = false
            item.menu = NSMenu()
            if !settingsMenu { rebuildMenu() }
        }
        guard let input = input else { consentOpen = false; return }
        DispatchQueue.global().async { [weak self] in
            var buffer = Data()
            while let self = self {
                let chunk = input.availableData
                if chunk.isEmpty {
                    DispatchQueue.main.async { if self.shared { self.channelClosed() } else { NSApp.terminate(nil) } }
                    return
                }
                buffer.append(chunk)
                if buffer.count > 131072 { exit(65) }
                while let end = buffer.firstIndex(of: 10) {
                    let line = buffer.prefix(upTo: end)
                    buffer.removeSubrange(...end)
                    guard line.count <= 65536,
                        let frame = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { exit(65) }
                    DispatchQueue.main.async { self.receive(frame) }
                }
            }
        }
    }
    func receive(_ frame: [String: Any], resetDeadline: Date? = nil) {
        if shared, frame["hand"] as? String == "control-exit" {
            guard handControlExit(frame, nonce: nonceBook.nonce("hand")) else { exit(65) }
            retireControl(); closeAsk(); modal.close(); pending.removeAll()
            NSApp.terminate(nil); return
        }
        // Parent-only reset on the consent pipe, after every byte from the exited worker.
        // It carries the hand channel's secret, which no worker receives.
        if shared, frame["hand"] as? String == "consent-reset" {
            // The first worker can exit before this host has read its initial hand menu.
            // Wait for that channel to bind itself; a reset never binds its secret on the worker's behalf.
            let deadline = resetDeadline ?? Date().addingTimeInterval(2)
            if nonceBook.nonce("hand") == nil && Date() < deadline {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) { self.receive(frame, resetDeadline: deadline) }
                return
            }
            guard Set(frame.keys) == ["hand", "nonce", "token"],
                let incoming = frame["nonce"] as? String, incoming == nonceBook.nonce("hand"),
                let token = frame["token"] as? String, token.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil else { exit(65) }
            closeAsk(); modal.close(); pending.removeAll(); status = nil; nonce = nil
            nonceBook.resetConsent(); rebuildMenu()
            if let bytes = try? JSONSerialization.data(withJSONObject: ["hand": "consent-ready", "nonce": incoming, "token": token]) {
                FileHandle.standardOutput.write(bytes + Data([10]))
            }
            return
        }
        if frame["dismiss"] != nil {
            guard Set(frame.keys) == ["id", "nonce", "dismiss"], frame["dismiss"] as? Bool == true,
                let id = frame["id"] as? String, !id.isEmpty,
                let incoming = frame["nonce"] as? String, incoming == nonceBook.nonce("consent") else { exit(65) }
            pending.removeValue(forKey: id)
            if activeAsk?.id == id { closeAsk() }
            rebuildMenu(); showNextAsk(); return
        }
        guard let id = frame["id"] as? String, !id.isEmpty,
            let incoming = frame["nonce"] as? String, incoming.count == 64,
            nonceBook.admit("consent", incoming),
            let choices = frame["choices"] as? [String], !choices.isEmpty,
            let deadline = frame["deadline"] as? Double,
            deadline > Date().timeIntervalSince1970 * 1000,
            let data = frame["data"] as? [String: Any], pending.count < 32 else { exit(65) }
        nonce = incoming
        guard pending[id] == nil else { exit(65) }
        pending[id] = frame
        if data["presentation"] != nil { guard askCard(data, choices) != nil else { exit(65) } }
        if let status = data["status"] as? String {
            // Status is broker-owned; page observations belong only in the sheet.
            guard statusRows(data, choices) != nil else { exit(65) }
            let previous = self.status
            self.status = status
            if hookupConnects(from: previous, to: status) { DispatchQueue.main.async { if self.item.isVisible { self.hookup() } } }
            idleTip = "sleight turbo: " + (stateWords[status] ?? status)
            if stopAction == nil {
                item.button?.toolTip = idleTip
                item.button?.appearsDisabled = status == "paused"
            }
            for old in Array(pending.keys) where old != id && (pending[old]?["data"] as? [String: Any])?["status"] != nil {
                pending.removeValue(forKey: old)
            }
        } else if data["kind"] as? String == "glide-app" {
            guard glideAppCard(data, choices) != nil else { exit(65) }
        } else if data["kind"] as? String == "handoff" {
            guard handoffFrame(data, choices) != nil else { exit(65) }
        } else if data["kind"] as? String == "debugger" || data["kind"] as? String == "relaunch" {
            guard appFrame(data, choices) != nil else { exit(65) }
        } else if data["kind"] != nil {
            guard sessionFrame(data, choices) != nil else { exit(65) }
        } else {
            // A payment or operation sheet offers exactly what consent-ui sends: Allow once or Don't allow.
            guard choices == ["once", "cancel"] else { exit(65) }
        }
        rebuildMenu()
        // Opening is independent of the status item's visibility, including macOS menu-bar overflow.
        showNextAsk()
    }
    func add(_ rows: [StatusRow], to menu: NSMenu, id: String) {
        for row in rows {
            switch row {
            case let .status(title, dot, details):
                let entry = NSMenuItem(); entry.view = statusView(title, dot: dot, details: details); menu.addItem(entry)
            case let .action(title, choice), let .confirm(title, choice):
                let entry = NSMenuItem(title: title, action: row == .confirm(title, choice: choice) ? #selector(confirmOff(_:)) : #selector(control(_:)), keyEquivalent: "")
                entry.target = self; entry.representedObject = ["id": id, "choice": choice]; menu.addItem(entry)
            case let .toggle(title, choice, on):
                // The hand channel's toggle answers on the hand channel; a status frame's own answers that frame.
                let entry = NSMenuItem(title: title, action: choice == "hand-toggle" ? #selector(handToggle(_:)) : #selector(control(_:)), keyEquivalent: "")
                entry.state = on ? .on : .off
                entry.target = self; entry.representedObject = ["id": id, "choice": choice]; menu.addItem(entry)
            case .permissions:
                let entry = NSMenuItem(title: "Permissions", action: nil, keyEquivalent: ""), submenu = CursorPickerMenu()
                submenu.permissionsRoot = true
                submenu.delegate = self
                fillPermissions(submenu)
                entry.submenu = submenu; menu.addItem(entry)
            case .help:
                let entry = NSMenuItem(title: "Settings & Help…", action: #selector(help(_:)), keyEquivalent: "")
                entry.target = self; menu.addItem(entry)
            case .separator: menu.addItem(NSMenuItem.separator())
            case let .footer(text): menu.addItem(NSMenuItem(title: text, action: nil, keyEquivalent: ""))
            case let .usage(text): menu.addItem(NSMenuItem(title: text, action: nil, keyEquivalent: ""))
            }
        }
    }
    private var stopAction: (() -> Void)?
    private var stopMonitor: Any?
    private var trackingIdleMenu: NSMenu?
    private var deferredExpiry: (() -> Void)?
    private var menuOpens = 0
    func afterStopMenu(_ expire: @escaping () -> Void) {
        if trackingIdleMenu != nil { deferredExpiry = expire } else { expire() }
    }
    private var workingMenu: CursorPickerMenu?
    private var idleTip: String?
    var stopVisible: Bool { stopMonitor != nil && itemOnScreen }
    var itemShown: Bool { item.isVisible }
    // What the square needs before the person is counted as having it, asked of the glove with or without an action.
    var itemOnScreen: Bool {
        guard item.isVisible, NSMenu.menuBarVisible(), let button = item.button, !button.isHiddenOrHasHiddenAncestor,
            let window = button.window, window.isVisible, window.isOnActiveSpace, window.occlusionState.contains(.visible),
            let screen = window.screen else { return false }
        let rect = window.convertToScreen(button.convert(button.bounds, to: nil))
        let options = NSApp.currentSystemPresentationOptions
        let hidden = options.contains(.autoHideMenuBar) || options.contains(.hideMenuBar)
        var notch = false, safeAreas = [CGRect]()
        if #available(macOS 12.0, *) {
            notch = screen.safeAreaInsets.top > 0
            safeAreas = [screen.auxiliaryTopLeftArea, screen.auxiliaryTopRightArea].compactMap { $0 }
        }
        return glideStopOnBar(rect, screen: screen.frame, visible: screen.visibleFrame,
            hidden: hidden, notch: notch, safeAreas: safeAreas)
    }
    func showStop(pid: Int32, desktop: String?, stop: @escaping () -> Void) {
        stopAction = stop
        let name = NSRunningApplication(processIdentifier: pid)?.localizedName ?? "the app"
        item.button?.toolTip = desktop.map { "Stop sleight · " + $0 } ?? "Stop sleight (working in \(name))"
        guard stopMonitor == nil else { return }
        hookupTimer?.invalidate(); hookupTimer = nil
        if trackingIdleMenu == nil { item.menu = nil }
        item.button?.appearsDisabled = false
        let icon = gloveGlyph + ##"<rect x="15.5" y="1" width="8.5" height="8.5" rx="1" fill="#000"/></svg>"##
        if let image = glyphImage(icon) { item.button?.image = image }
        else { item.button?.image = nil; item.button?.title = "■" }
        // Intercept down before NSButton tracking can wait for mouse-up.
        stopMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            guard let self = self, let button = self.item.button, let window = button.window,
                event.window === window, button.bounds.contains(button.convert(event.locationInWindow, from: nil)) else { return event }
            if event.type == .rightMouseDown || event.modifierFlags.contains(.control) {
                self.workingMenu?.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.maxY), in: button)
            } else if glideStatusPress(event, in: window) { self.stopAction?() }
            return nil
        }
        rebuildMenu()
    }
    func hideStop() {
        guard stopAction != nil else { return }
        stopAction = nil
        if let monitor = stopMonitor { NSEvent.removeMonitor(monitor); stopMonitor = nil }
        workingMenu = nil
        item.button?.toolTip = idleTip
        item.button?.appearsDisabled = status == "paused"
        item.button?.title = ""
        if let image = glyphImage(menuGlyph) { item.button?.image = image } else { item.button?.title = "sleight" }
        rebuildMenu()
    }
    @objc func stopClick(_ sender: NSMenuItem) {
        guard let menu = sender.menu as? CursorPickerMenu,
            glideMenuPress(NSApp.currentEvent, in: menu.trackingWindow, highlighted: sender.isHighlighted || menu.lastHighlighted === sender) else { return }
        stopAction?()
    }
    private func addAlwaysAllowed(to menu: NSMenu) {
        let apps = permissions?.grants.filter { $0.target.hasPrefix("app:") && $0.detail == "always" } ?? []
        guard !apps.isEmpty else { return }
        let title = alwaysAllowedTitle(apps.map { $0.title })
        let group = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let choices = CursorPickerMenu()
        choices.delegate = self; choices.addWindowProbe()
        for grant in apps {
            let remove = CursorPickerMenuItem(title: "Remove " + grant.title, action: #selector(permissionClick(_:)), keyEquivalent: "")
            remove.target = self; remove.representedObject = ["permissions": "revoke", "target": grant.target]
            choices.addItem(remove)
        }
        group.submenu = choices; menu.addItem(group)
    }
    func inUse() -> Bool {
        menuExpiry?.invalidate(); menuExpiry = nil
        let now = Date().timeIntervalSince1970 * 1000
        let expiry = pending.values.compactMap { frame -> Double? in
            guard let deadline = frame["deadline"] as? Double, deadline > now else { return nil }
            let state = (frame["data"] as? [String: Any])?["status"] as? String
            return statusVisible(state, requests: state == nil ? 1 : 0) ? deadline : nil
        }.min()
        if let expiry = expiry {
            let timer = Timer(timeInterval: (expiry - now) / 1000, repeats: false) { [weak self] _ in self?.rebuildMenu() }
            menuExpiry = timer; RunLoop.main.add(timer, forMode: .common)
        }
        return settingsMenu || trackingIdleMenu != nil || stopAction != nil || expiry != nil ||
            (handOpen && (menuBusy || yieldingApp != nil || cursorPause.paused || cursorPause.pending != nil || cursorPause.failed))
    }
    func rebuildMenu() {
        if channelValidationOnly || (settingsMenu && trackingIdleMenu != nil) { return }
        guard inUse() else {
            menuRetry?.invalidate(); menuRetry = nil; menuInstance.release()
            hookupTimer?.invalidate(); hookupTimer = nil
            item.isVisible = false
            return
        }
        let menu = CursorPickerMenu()
        if stopAction != nil {
            let entry = CursorPickerMenuItem(title: "Stop sleight", action: #selector(stopClick(_:)), keyEquivalent: "")
            entry.target = self; menu.addItem(entry)
        }
        menu.addWindowProbe()
        let plan = SettingsMenuPlan(menuOnly: settingsMenu, consentOnly: !shared || !handOpen, hasRequests: !pending.isEmpty)
        if plan.pause && !controlRetiring {
            let entry = CursorPauseMenuItem(title: cursorPause.failed ? "Pause not confirmed. Try again" : cursorPause.paused ? "Resume sleight" : "Pause sleight", action: #selector(cursorPauseClick(_:)), keyEquivalent: "")
            entry.target = self; menu.addItem(entry); menu.addItem(NSMenuItem.separator())
        }
        var statusShown = false
        if let app = yieldingApp {
            add(statusRows(["status": "yielding", "browser": app], []) ?? [], to: menu, id: "")
            statusShown = true
        }
        for id in pending.keys.sorted() {
            guard let frame = pending[id], (frame["deadline"] as? Double ?? 0) > Date().timeIntervalSince1970 * 1000,
                let choices = frame["choices"] as? [String],
                let data = frame["data"] as? [String: Any] else { continue }
            if data["status"] != nil {
                if yieldingApp != nil { continue }
                let rows = statusRows(data, choices) ?? []
                add(hand.map { withHand(rows, enabled: $0.enabled, permissions: permissionMenu, usage: usage) } ?? rows, to: menu, id: id)
                statusShown = true
            } else {
                let row = NSMenuItem(title: "Review sleight request", action: #selector(review(_:)), keyEquivalent: "")
                row.target = self; row.representedObject = id; menu.addItem(row)
            }
        }
        addAlwaysAllowed(to: menu)
        if !statusShown, let hand = hand {
            if !menu.items.isEmpty { menu.addItem(NSMenuItem.separator()) }
            add(handRows(enabled: hand.enabled, version: hand.version, permissions: permissionMenu, usage: usage), to: menu, id: "")
        }
        cursorPicker.install(in: menu, enabled: offersCursor)
#if SLEIGHT_SEALED_SETTINGS
        menu.addItem(NSMenuItem(title: settingsMenuSealLine(), action: nil, keyEquivalent: ""))
#endif
        if plan.quit {
            menu.addItem(NSMenuItem.separator())
            let quit = CursorPickerMenuItem(title: "Quit Menu", action: #selector(quitMenu(_:)), keyEquivalent: "")
            quit.target = self; menu.addItem(quit)
        }
        menu.delegate = self
        workingMenu = stopAction == nil ? nil : menu
        if trackingIdleMenu == nil { item.menu = stopAction == nil ? menu : nil }
        // Without a hand channel this host can review requests but cannot replace the settings menu.
        if plan.consentOnly {
            menuRetry?.invalidate(); menuRetry = nil; menuInstance.release()
            item.isVisible = (!controlRetiring && trackingIdleMenu != nil) || plan.visible(retiring: controlRetiring, owns: false)
            return
        }
        // Only an in-use session displaces the standalone menu. Its own item never depends on a successful lock.
        let owns = controlRetiring ? false : menuInstance.claim(standalone: settingsMenu)
        item.isVisible = plan.visible(retiring: controlRetiring, owns: owns)
        menuRetry?.invalidate(); menuRetry = nil
        if !controlRetiring && (settingsMenu && item.isVisible || !settingsMenu && menuInstance.reason != nil) {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                let owns = self.menuInstance.claim(standalone: self.settingsMenu)
                if self.settingsMenu && !owns { self.item.isVisible = false; NSApp.terminate(nil) }
                else if !self.settingsMenu && self.menuInstance.reason == nil { self.menuRetry?.invalidate(); self.menuRetry = nil }
            }
            menuRetry = timer; RunLoop.main.add(timer, forMode: .common)
        }
        if settingsMenu && !settingsReady {
            settingsReady = true
            if owns || ["session-present", "held-lock"].contains(menuInstance.reason ?? "") { writeMenuReady(!item.isVisible) }
        }
        if settingsMenu && !item.isVisible { NSApp.terminate(nil) }
    }
    // Hide before reporting the fault, so a replacement never appears beside an obsolete status item.
    func retireControl() { menuRetry?.invalidate(); menuRetry = nil; menuInstance.release(); controlRetiring = true; hookupTimer?.invalidate(); hookupTimer = nil; if !channelValidationOnly { item.isVisible = false } }
    // The shared host's consent channel ended (its worker exited): an open card is aborted, its requests and status go, and the
    // hand stays.
    func channelClosed() { closeAsk(); modal.close(); pending.removeAll(); status = nil; consentOpen = false; rebuildMenu(); if !handOpen { NSApp.terminate(nil) } }
    // The hand channel ended or faulted: its state goes, and turbo's channel, if open, keeps the host.
    func handGone() { handOpen = false; hand = nil; permissions = nil; usage = nil; cursorControlSession = false; cursorPause.changed = nil; cursorPause.set(false); rebuildMenu(); if !consentOpen { NSApp.terminate(nil) } }
    func handState(enabled: Bool, version: String, permissions: PermissionsData?, usage: UsageStats?) {
        hand = (enabled, version); self.permissions = permissions; self.usage = usage; rebuildMenu()
    }
    var permissionMenu: [PermissionRow]? { permissions.map { permissionRows($0, now: Date().timeIntervalSince1970) } }
    func fillPermissions(_ submenu: NSMenu) {
        submenu.removeAllItems()
        (submenu as? CursorPickerMenu)?.addWindowProbe()
        for row in permissionMenu ?? [] {
            switch row {
            case let .grant(title, target):
                let entry = NSMenuItem(title: title, action: nil, keyEquivalent: ""), inner = CursorPickerMenu()
                inner.delegate = self; inner.addWindowProbe()
                let revoke = NSMenuItem(title: "Revoke", action: #selector(permissionClick(_:)), keyEquivalent: "")
                revoke.target = self; revoke.representedObject = ["permissions": "revoke", "target": target]
                inner.addItem(revoke); entry.submenu = inner; submenu.addItem(entry)
            case .revokeAll:
                let entry = NSMenuItem(title: "Revoke All", action: #selector(permissionClick(_:)), keyEquivalent: "")
                entry.target = self; entry.representedObject = ["permissions": "revoke-all"]; submenu.addItem(entry)
            case let .block(title, target):
                let entry = NSMenuItem(title: title, action: #selector(permissionClick(_:)), keyEquivalent: "")
                entry.target = self; entry.representedObject = ["permissions": "block", "target": target]; submenu.addItem(entry)
            case let .info(text): submenu.addItem(NSMenuItem(title: text, action: nil, keyEquivalent: ""))
            case .separator: submenu.addItem(NSMenuItem.separator())
            }
        }
    }
    // Opening the submenu words the last-use times against the current time. Only Permissions submenus have this delegate.
    func menuNeedsUpdate(_ menu: NSMenu) {
        if menu === item.menu { return }
        if (menu as? CursorPickerMenu)?.permissionsRoot == true { fillPermissions(menu) }
    }
    // Revoke and block only remove access, so they don't ask.
    @objc func permissionClick(_ sender: NSMenuItem) {
        guard personMenuActivation(sender) else { return }
        guard let event = sender.representedObject as? [String: String] else { return }
        writePermissionEvent(event)
    }
    @objc func quitMenu(_ sender: NSMenuItem) {
        guard settingsMenu, personMenuActivation(sender) else { return }
        NSApp.terminate(nil)
    }
    @objc func handToggle(_ sender: NSMenuItem) {
        guard personMenuActivation(sender) else { return }
        guard let hand = hand else { return }
        writeHandToggle(!hand.enabled)
    }
    // Replacing the status item's menu during tracking dismisses the person's
    // open submenu. Apply the latest menu only once tracking has ended.
    func menuDidClose(_ menu: NSMenu) {
        guard menu === trackingIdleMenu else { return }
        // Keep the clicked item's tracking window alive through action dispatch.
        // The same menu can open again before this runs. Its own close then does this work.
        let opened = menuOpens
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.trackingIdleMenu === menu, self.menuOpens == opened else { return }
            self.trackingIdleMenu = nil
            self.deferredExpiry?(); self.deferredExpiry = nil
            self.rebuildMenu()
        }
    }
    func menuWillOpen(_ menu: NSMenu) {
        (menu as? CursorPickerMenu)?.lastHighlighted = nil
        if menu === item.menu || menu === workingMenu, offersCursor { writeCursorPickerEvent(["op": "refresh"]) }
        if menu === item.menu || menu === workingMenu {
            trackingIdleMenu = menu; menuOpens += 1
            if settingsMenu { menuRetry?.invalidate() }
        }
    }
    func menu(_ menu: NSMenu, willHighlight entry: NSMenuItem?) { if let entry = entry { (menu as? CursorPickerMenu)?.lastHighlighted = entry } }
    @objc func cursorPauseClick(_ sender: NSMenuItem) {
        guard let menu = sender.menu as? CursorPickerMenu, let window = menu.trackingWindow else { return }
        _ = cursorPause.click(NSApp.currentEvent, windowMatches: NSApp.currentEvent?.window === window,
            highlighted: sender.isHighlighted || menu.lastHighlighted === sender)
    }
    // Turbo's connect hookup on the menu bar button: a template image per frame, then the glyph, and the timer is gone.
    func hookup() {
        if stopAction != nil || channelValidationOnly { return }
        hookupTimer?.invalidate()
        var index = 0
        hookupTimer = Timer.scheduledTimer(withTimeInterval: hookupInterval, repeats: true) { [weak self] timer in
            guard let self = self, index < hookupFrameCount else { timer.invalidate(); return }
            if let image = glyphImage(hookupFrame(menuGlyph, index)) { self.item.button?.image = image }
            index += 1
            if index == hookupFrameCount { timer.invalidate(); self.hookupTimer = nil }
        }
    }
    @objc func control(_ sender: NSMenuItem) {
        guard personMenuActivation(sender) else { return }
        guard let event = sender.representedObject as? [String: String], let id = event["id"], let choice = event["choice"] else { return }
        respond(id, choice)
    }
    // Turning turbo off lasts past this session and reaches every session, so it asks once.
    @objc func confirmOff(_ sender: NSMenuItem) {
        guard personMenuActivation(sender) else { return }
        guard let event = sender.representedObject as? [String: String], let id = event["id"], let choice = event["choice"] else { return }
        let alert = NSAlert()
        alert.messageText = "Turn turbo off?"
        alert.informativeText = "Turbo stops in every Claude Code session within a minute, and browsers go back to the engine's slower path. Run sleight-mcp turbo on to turn it back on."
        alert.addButton(withTitle: "Turn Off")
        alert.addButton(withTitle: "Cancel")
        let answer = personModal(alert, choices: ["turbo-off", "cancel"], kind: "turbo-off")
        if answer == .alertFirstButtonReturn { respond(id, choice) }
    }
    @objc func help(_ sender: NSMenuItem) {
        guard personMenuActivation(sender) else { return }
        if let url = URL(string: "https://github.com/Land-o-Clusters/sleight/blob/main/docs/settings.md#" + (status == nil ? "ghost-hand" : "turbo")) { NSWorkspace.shared.open(url) }
    }
    // The status block: a coloured dot and the state in bold, then quiet detail lines under it. A view, so it never highlights.
    func statusView(_ title: String, dot: String, details: [String]) -> NSView {
        let colours: [String: NSColor] = ["hollow-green": .systemGreen, "green": .systemGreen, "orange": .systemOrange, "red": .systemRed, "gray": .systemGray]
        let mark = NSImageView()
        if let circle = NSImage(systemSymbolName: dot == "hollow-green" ? "circle" : "circle.fill", accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 8, weight: .regular).applying(.init(paletteColors: [colours[dot] ?? .systemGray]))) {
            mark.image = circle
        }
        let heading = NSTextField(labelWithString: title)
        heading.font = .boldSystemFont(ofSize: NSFont.systemFontSize)
        let top = NSStackView(views: [mark, heading]); top.spacing = 6
        let stack = NSStackView(views: [top]); stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 3
        stack.edgeInsets = NSEdgeInsets(top: 6, left: 14, bottom: 6, right: 16)
        for line in details {
            let label = NSTextField(labelWithString: line)
            label.font = .systemFont(ofSize: NSFont.smallSystemFontSize); label.textColor = .secondaryLabelColor
            let indented = NSStackView(views: [label]); indented.edgeInsets = NSEdgeInsets(top: 0, left: 14, bottom: 0, right: 0)
            stack.addArrangedSubview(indented)
        }
        stack.frame = NSRect(origin: .zero, size: stack.fittingSize)
        return stack
    }
    @objc func review(_ sender: NSMenuItem) {
        guard personMenuActivation(sender) else { return }
        guard let id = sender.representedObject as? String, let frame = pending[id],
            let data = frame["data"] as? [String: Any], let choices = frame["choices"] as? [String],
            pending[id] != nil else { return }
        if reviewAsk(id) { return }
        if let session = sessionFrame(data, choices) {
            let alert = NSAlert()
            alert.messageText = session.kind == "opt-in" ? "Enable sleight turbo for " + session.session : "Resume sleight turbo for " + session.session
            alert.informativeText = "This choice applies only to this session. Site permissions and action confirmations still apply."
            for choice in choices { alert.addButton(withTitle: choice == "cancel" ? "Don't allow" : "Allow this session") }
            let result = personModal(alert, choices: choices, kind: session.kind).rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
            respond(id, result >= 0 && result < choices.count ? choices[result] : "cancel")
            return
        }
        guard
            let privateOperation = data["operation"] as? [String: Any],
            let view = data["view"] as? [String: Any],
            let session = view["clientSession"] as? String, let origin = view["origin"] as? String,
            let words = operationCardText(privateOperation, scope: view["scope"] as? String) else { return }
        let alert = NSAlert()
        // A document inside an Electron app is named as one. It never reads as a web address.
        if view["documentKind"] as? String == "app-document" {
            alert.messageText = "sleight request for " + session + " in app document " + origin + " of " + (view["app"] as? String ?? "an app")
        } else { alert.messageText = "sleight request for " + session + " at " + origin }
        // Native plain text, outside the page. Exact destination, payload and
        // payment terms are visible to the person, and never emitted on stdout.
        alert.informativeText = words.body
        for choice in choices {
            alert.addButton(withTitle: choice == "once" ? words.allow : "Don't allow")
        }
        let result = personModal(alert, choices: choices, kind: "action").rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        if result >= 0 && result < choices.count { respond(id, choices[result]) }
        else { respond(id, "cancel") }
    }
    func respond(_ id: String, _ choice: String) {
        guard let frame = pending.removeValue(forKey: id), let choices = frame["choices"] as? [String],
            let deadline = frame["deadline"] as? Double, let nonce = nonce,
            (choice == "expired" && (frame["data"] as? [String: Any])?["kind"] as? String == "glide-app") ||
                (choices.contains(choice) && deadline > Date().timeIntervalSince1970 * 1000),
            let bytes = try? JSONSerialization.data(withJSONObject: ["id": id, "choice": choice, "nonce": nonce]) else { rebuildMenu(); return }
        outputLock.lock(); defer { outputLock.unlock() }
        output.write(bytes + Data([10]))
        rebuildMenu()
    }
}


let arguments = Array(CommandLine.arguments.dropFirst(channelValidationOnly ? 2 : 1))
#if SLEIGHT_CALL_SELFTEST
if arguments.first == "--call-host-selftest" {
    guard arguments.count == 2, arguments[1].hasPrefix("/private/tmp/") else { exit(64) }
    callHostSelftest(arguments[1]); exit(0)
}
#endif
if arguments == ["--stage-call-query"] { exit(stageCallQueryMain()) }
if arguments == ["--stage-call-worker"] { exit(stageCallWorkerMain()) }
#if SLEIGHT_SEALED_SETTINGS
if arguments.first == "--settings" { exit(settingsMain(Array(arguments.dropFirst()))) }
#if SLEIGHT_KEYSTORE_PROBE
if arguments.first == "--key-store-probe" {
    guard arguments.count == 4, let store = try? KeychainKeyStore(probeGroup: arguments[3]) else { exit(69) }
    exit(store.probe(arguments[1], op: arguments[2]))
}
#endif
#endif
#if SLEIGHT_STAGE_BENCH
if arguments.first == "--stage-bench" { stageBenchMain(Array(arguments.dropFirst())); exit(0) }
#endif
if channelValidationOnly && arguments.first != "--hand" && arguments.first != "--hand-dump" { exit(64) }
if ["--stage-producer-dump", "--stage-producer-reader-dump"].contains(arguments.first ?? "") {
    guard (1...2).contains(arguments.count) else { exit(64) }
    stageProducerDump(reader: arguments[0] == "--stage-producer-reader-dump", characterPath: arguments.count == 2 ? arguments[1] : nil); exit(0)
}
if arguments == ["--stage-cache-dump"] { spriteStageCacheDump(); exit(0) }
if arguments == ["--honest-mood-dump"] { honestMoodDump(); exit(0) }
if arguments == ["--pause-control-dump"] { cursorPauseDump(); exit(0) }
if arguments.first == "--cursor-menu-dump" { guard arguments.count == 1 else { exit(64) }; cursorMenuDump(); exit(0) }
if arguments.first == "--narration-audio-selftest" { guard arguments.count == 1 else { exit(64) }; narrationAudioSelftest(); exit(0) }
if arguments.first == "--narration-selftest" { guard arguments.count == 1 else { exit(64) }; narrationSelftest(); exit(0) }
if arguments.first == "--narration-voices" { guard arguments.count == 1 else { exit(64) }
    narrationJSON(narrationVoices().map { ["id": $0.identifier, "name": $0.name, "language": $0.language] }); exit(0) }
if arguments.first == "--narration-buffer-dump" { guard arguments.count == 1 else { exit(64) }; narrationBufferDump(); exit(0) }
if arguments.first == "--decode-sheet" { spriteDecodeChild(Array(arguments.dropFirst())) }
if arguments == ["--decode-worker"] { spriteRunDecoder(sheet: nil) }
// `--check-character`: one character frame on stdin, the same checks and decode child as the live host, one JSON line out
// (loaded, reason, warnings). `sleight-mcp cursor check` runs it so the user sees why a character shows the ring alone.
if arguments.first == "--check-character" {
    // The optional second argument is a character bank folder: an absolute path, or it is a usage error.
    guard (1...2).contains(arguments.count), arguments.count == 1 || arguments[1].hasPrefix("/") else { exit(64) }
    var input = Data()
    while input.count <= 32768, case let chunk = FileHandle.standardInput.availableData, !chunk.isEmpty { input.append(chunk) }
    let line = input.split(separator: 10).first ?? Data()
    guard input.count <= 32769, let data = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
        data["nonce"] as? String != nil, case let .character(_, frame)? = handFrame(data) else { exit(65) }
    let result = SpriteCharacter.check(frame, validateStage: true)
    let out = try! JSONSerialization.data(withJSONObject: ["id": frame.id, "loaded": result.character != nil,
        "reason": result.reason as Any? ?? NSNull(), "warnings": result.warnings], options: [.sortedKeys])
    FileHandle.standardOutput.write(out + Data([10]))
    exit(0)
}
if arguments == ["--settings-menu-dump"] {
    let bytes = try! JSONSerialization.data(withJSONObject: SettingsMenuPlan(menuOnly: true).json, options: [.sortedKeys])
    FileHandle.standardOutput.write(bytes + Data([10])); exit(0)
}
if arguments.first == "--stage-dump" {
    let flags = Array(arguments.dropFirst())
    guard flags.allSatisfy({ ["--reduce-motion", "--through-ring", "--legacy-perch"].contains($0) }), Set(flags).count == flags.count else { exit(64) }
    if flags.contains("--legacy-perch") {
        guard !flags.contains("--through-ring") else { exit(64) }
        perchDump(reduced: flags.contains("--reduce-motion"), seed: 1, callChecks: true); exit(0)
    }
    stageDump(reduced: flags.contains("--reduce-motion"), throughRing: flags.contains("--through-ring")); exit(0)
}
if arguments.first == "--perch-dump" {
    let flags = Array(arguments.dropFirst()), seeds = flags.filter { $0.hasPrefix("--seed=") }
    guard seeds.count <= 1, flags.allSatisfy({ $0 == "--reduce-motion" || $0.hasPrefix("--seed=") }), Set(flags).count == flags.count else { exit(64) }
    guard let seed = seeds.first.map({ UInt64($0.dropFirst(7)) }) ?? 1 else { exit(64) }
    perchDump(reduced: flags.contains("--reduce-motion"), seed: seed); exit(0)
}
if arguments.first == "--ring-plan-dump" {
    var flags = Array(arguments.dropFirst())
    func take(_ prefix: String) -> String?? {
        let found = flags.filter { $0.hasPrefix(prefix) }
        guard found.count <= 1 else { return nil }
        flags.removeAll { $0.hasPrefix(prefix) }
        return .some(found.first.map { String($0.dropFirst(prefix.count)) })
    }
    guard let rawClip = take("--clip="), let rawSeed = take("--seed="), let rawGone = take("--gone="), let rawStyle = take("--cursor-style=") else { exit(64) }
    let clip: CGRect
    if let raw = rawClip { guard let value = handDemoRect(raw) else { exit(64) }; clip = value } else { clip = CGRect(x: 0, y: 0, width: 1000, height: 1000) }
    let seed: UInt64
    if let raw = rawSeed { guard let value = UInt64(raw) else { exit(64) }; seed = value } else { seed = 1 }
    let gone = Set((rawGone ?? "").split(separator: ",").compactMap { UInt32($0) })
    guard rawGone == nil || gone.count == rawGone!.split(separator: ",", omittingEmptySubsequences: false).count else { exit(64) }
    guard rawStyle == nil || cursorStyles.contains("--cursor-style=" + rawStyle!), Set(flags).count == flags.count,
        flags.allSatisfy({ ["--reduce-motion", "--secure-input", "--time-plans"].contains($0) }) else { exit(64) }
    ringPlanDump(theme: rawStyle.flatMap { ringThemes[$0] }, reduced: flags.contains("--reduce-motion"), secure: flags.contains("--secure-input"),
        clip: clip, seed: seed, gone: gone, timed: flags.contains("--time-plans"), sprite: rawStyle == "sprite")
    exit(0)
}
// --confirm-person <key> [subject]: macOS's own Touch ID or password sheet for one high-stakes settings change, then exit with
// its PersonConfirmResult (0 only when the person passed it). Before the sheet it prints one JSON line, { path, sha256 }.
// Cancel, Ctrl-C, SIGTERM or 60 s withdraw the sheet. It opens no window of its own. --confirm-person-check prints the
// same first line and the reason the sheet would show, then exits, so tests never show a sheet.
var personSignals: [DispatchSourceSignal] = []
if arguments.first == "--confirm-person" || arguments.first == "--confirm-person-check" {
    guard let reason = personConfirmReason(Array(arguments.dropFirst())) else { exit(64) }
    // The first line names the file this process runs (proc_pidpath) and its SHA-256, which the launcher compares with
    // the private copy it wrote before it trusts the answer.
    var own = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(getpid(), &own, UInt32(own.count)) > 0 else { exit(70) }
    let ownPath = String(cString: own)
    guard let ownBytes = FileManager.default.contents(atPath: ownPath),
        let line = try? JSONSerialization.data(withJSONObject: ["path": ownPath,
            "sha256": SHA256.hash(data: ownBytes).map { String(format: "%02x", $0) }.joined()], options: [.sortedKeys, .withoutEscapingSlashes]) else { exit(70) }
    FileHandle.standardOutput.write(line + Data([10]))
    if arguments.first == "--confirm-person-check" { print(reason); exit(0) }
    let cancel = confirmPerson(reason, evaluator: localAuthentication()) { result in exit(result.rawValue) }
    for number in [SIGINT, SIGTERM, SIGHUP] {
        signal(number, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
        source.setEventHandler { cancel() }
        source.resume(); personSignals.append(source)
    }
    dispatchMain()
}
let app = NSApplication.shared
if arguments.isEmpty {
    let host = ConsentHost()
    app.setActivationPolicy(.accessory)
    app.delegate = host
    app.run()
} else {
    let mode = arguments[0]
    var rest = Array(arguments.dropFirst()), demo: CGRect?
    if mode == "--hand-demo" { guard let first = rest.first, let rect = handDemoRect(first) else { exit(64) }; demo = rect; rest.removeFirst() }
    let consent = mode == "--hand" && rest.last == "--consent", menuOnly = mode == "--hand" && ["--menu", "--settings-menu"].contains(rest.last ?? "")
    let settingsMenu = mode == "--hand" && rest.last == "--settings-menu"
    if consent { rest.removeLast(); guard fcntl(3, F_GETFD) != -1, fcntl(4, F_GETFD) != -1 else { exit(64) } }
    if menuOnly { rest.removeLast() }
    let styles = rest.filter { $0.hasPrefix("--cursor-style=") }
    guard styles.count <= 1, styles.allSatisfy({ cursorStyles.contains($0) }) else { exit(64) }
    let cursorStyle = styles.first.map { String($0.dropFirst(15)) } ?? "glove"
    rest.removeAll { $0.hasPrefix("--cursor-style=") }
    guard ["--hand", "--hand-demo", "--hand-dump"].contains(mode), let capture = handCapture(rest) else { exit(64) }
    if mode == "--hand-dump" {
        guard let bytes = try? JSONSerialization.data(withJSONObject: handDump(capture: capture), options: [.sortedKeys]) else { exit(70) }
        FileHandle.standardOutput.write(bytes + Data([10]))
        exit(0)
    }
    let hand = HandHost()
    hand.settingsMenu = settingsMenu
    hand.demo = demo; hand.capture = capture; hand.cursorStyle = cursorStyle
    hand.ringRuntime = RingRuntime(theme: ringThemes[cursorStyle] ?? .seamPlus, seed: UInt64.random(in: 1...UInt64.max))
    if consent || menuOnly {
        let host = ConsentHost()
        host.settingsMenu = settingsMenu
        host.cursorPicker.rows = CursorPickerRow.defaults(cursorStyle)
        host.input = consent ? FileHandle(fileDescriptor: 3, closeOnDealloc: true) : nil
        if consent { host.output = FileHandle(fileDescriptor: 4, closeOnDealloc: true) }
        host.shared = true
        hand.consent = host
    }
    app.setActivationPolicy(.accessory)
    app.delegate = hand
    app.run()
}
