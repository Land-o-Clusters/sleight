// strip2 F1: who holds secure event input decides whether keys to the approved app refuse.
// Inert providers only: no session read, no process lookup, no input.
let strip2Paths: [Int32: String] = [
    42: "/Applications/Target.app/Contents/MacOS/Target",
    43: "/Applications/Target.app/Contents/Frameworks/Target Helper (Renderer).app/Contents/MacOS/Target Helper (Renderer)",
    77: "/Applications/Other.app/Contents/MacOS/Other",
]
func held(on: Bool, owner: Int?, target: Int32?) -> Bool {
    let providers = DriverSessionProviders(dictionary: { owner.map { ["kCGSSessionSecureInputPID": $0] } ?? [:] },
        acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { on }, processPath: { strip2Paths[$0] })
    return DriverSession(providers: providers).secureInputHeld(by: target)
}
let strip2Result: DriverObject = [
    "off": held(on: false, owner: 42, target: 42),
    "target": held(on: true, owner: 42, target: 42),
    "bundledHelper": held(on: true, owner: 43, target: 42),
    "otherApp": held(on: true, owner: 77, target: 42),
    "unknownOwner": held(on: true, owner: nil, target: 42),
    "unknownTarget": held(on: true, owner: 77, target: nil),
    "unreadablePath": held(on: true, owner: 99, target: 42),
]
print(String(decoding: try JSONSerialization.data(withJSONObject: strip2Result), as: UTF8.self))
