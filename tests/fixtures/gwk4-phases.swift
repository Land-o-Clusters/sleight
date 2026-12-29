// Pure accounting test. No AX provider, app, event or screen API is linked.
enum SampleFailure: Error { case expected }
let phases = DriverGuardPhases()
var clock = 1.0
phases.now = { clock }
Thread.current.threadDictionary[DriverGuardPhases.key] = phases
defer { Thread.current.threadDictionary.removeObject(forKey: DriverGuardPhases.key) }
do {
    try phases.measure("person") {
        DriverGuardPhases.axCopy(); clock += 0.010
        phases.active = true
        try DriverGuardPhases.measureBoundWindow("DriverKeyboard.swift", 628) {
            DriverGuardPhases.axCopy(); clock += 0.020
            try phases.measure("responder") {
                DriverGuardPhases.axCopy(); clock += 0.030
                throw SampleFailure.expected
            }
        }
    }
} catch SampleFailure.expected {}
// A throw must restore the outer phase. No phase owns this last copy.
DriverGuardPhases.axCopy()
phases.active = false
phases.measure("securePreflight") { clock += 0.004 }
print(String(data: try JSONSerialization.data(withJSONObject: phases.record), encoding: .utf8)!)
