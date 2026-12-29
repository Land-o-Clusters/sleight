var codes = [Int]()
ggconvAStandInSink = { codes.append($0.keyCode) }
for code in [125, 126] {
    _ = try ggconvAStandInPost(.selectKey(.init(planned: .init(type: "keyDown", keyCode: code, flags: 0))))
}
for spec in [DriverKeyboardEvent(type: "keyDown", keyCode: 0, flags: 0),
             DriverKeyboardEvent(type: "flagsChanged", keyCode: 55, flags: 0x100000),
             DriverKeyboardEvent(type: "keyDown", keyCode: 1, flags: 0, unicode: "s")] {
    _ = try ggconvAStandInPost(DriverKeyboardGateEdge.intent(spec, receiver: .unsampled))
}
print(String(decoding: try JSONEncoder().encode(codes), as: UTF8.self))
