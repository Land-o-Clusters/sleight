
// Adapter for trees whose person watch reads held state, target touches and the tap (no onset
// counters, no assistive strict mode). The sample mirrors DriverPersonProviders.system: held keys
// touch the frontmost app and held buttons the pointer owner.
let personAPI = "held-state"
func makeProviders(_ w: PersonWorld) -> DriverPersonProviders {
    var providers = DriverPersonProviders(sample: {
        if w.sampleFails { throw DriverFault("DRIVER_INTERNAL", "fixture sample failure") }
        let key = w.keyHeld || w.pulseKey, button = w.buttonHeld || w.pulseButton
        w.pulseKey = false; w.pulseButton = false
        let at = w.clockBack ? w.now - 5 : w.now
        if key { DriverPersonTouches.shared.touch(w.front, at: at) }
        if button { DriverPersonTouches.shared.touch(w.pointer, at: at) }
        return DriverPersonSample(at: at, quietAge: w.invalidQuiet ? .nan : 10, frontmostPID: w.front, pointerPID: w.pointer,
            held: key || button, keyboardHeld: key, pointerHeld: button)
    })
    providers.now = { w.now }
    providers.wait = { w.advance($0) }
    return providers
}
func adapterP2() {
    personEmit("P2", "gpx2b-1 dictation or Voice Control on its own microphone turns strict mode on", nil,
        "absent: this tree has no assistive strict mode (gpx2b's DriverAssistive.swift)", block: 1)
    personEmit("P2", "assistive truth table", nil, "absent: this tree has no assistive strict mode")
}
func adapterP3() {}
