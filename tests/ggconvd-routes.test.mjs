// ggconvD construction controls for batch D of the D62 gate (pure Node).
// 1. The census on the working tree finds no batch-D effect outside the gate.
// 2. Each converted row has a mutant that puts its base raw call back in place
//    of the gate call; the census and the build's input tripwire both catch it.
// 3. D83: each base check the conversion keeps is still in the route, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeInputRows, effectsOutsideGate } from '../scripts/ggate-census.mjs';
import { validateMacDriverInputSource, validateMacDriverClipboardSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

const native = name => new URL(`../plugins/sleight/lib/mac-driver/native/${name}`, import.meta.url);
const read = name => readFileSync(native(name), 'utf8');
const files = ['DriverAppLaunch.swift', 'DriverCompoundBackground.swift', 'DriverCrossWindow.swift', 'DriverFocusBelief.swift',
  'DriverInventory.swift', 'DriverMain.swift', 'DriverRenderer.swift', 'DriverTools.swift'];
const once = (text, anchor, label) => assert.equal(text.split(anchor).length, 2, `${label}: anchor must match once`);
// ggate2's core pin 2a7cbda72 accepts `request.operation` and `runLegacyDispatch`;
// batch-D files are validated on their original bytes.
const masked = text => text;

test('ggconvD census: no batch-D effect outside the gate on the working tree', () => {
  const outside = files.flatMap(name => effectsOutsideGate(nativeInputRows(name, read(name))));
  assert.deepEqual(outside, []);
});

test('ggconvD tripwire: batch-D route files pass the core input tripwire', () => {
  for (const name of files) validateMacDriverInputSource(masked(read(name)), native(name).pathname);
});

// Review 1 (Astra 9): the clipboard validator runs on the original bytes too.
// ggate2's pin b632fdef9 dropped the DriverTools Spaces-bridge pin (request 9),
// so every batch-D file now passes it.
test('ggconvD clipboard validator on original bytes', () => {
  for (const name of files) validateMacDriverClipboardSource(read(name), native(name).pathname);
  assert.doesNotMatch(read('DriverTools.swift'), /dlopen|dlsym/, 'no dynamic bridge in the route file');
});

// [census row at 83524ed54, file, head gate call, base raw call it replaced]
const rows = [
  ['K6 DriverFocusBelief:176 (activation)', 'DriverFocusBelief.swift', 'let hold = try DriverGate.post(.activation(witnessStarted: nil), gateTicket())',
    'DriverInputSink.post(try DriverFocusProviders.activationEvent(true, source: CGEventSource(stateID: .privateState)!), to: 0)\n                let hold = Optional<DriverGateHold>.none'],
  ['K8 DriverFocusBelief:176 (deactivation)', 'DriverFocusBelief.swift', 'deactivate = { _ in try applyActivationCleanup(activationOwner.settle(.deactivate)) }',
    'deactivate = { pid in DriverInputSink.post(try DriverFocusProviders.activationEvent(false, source: CGEventSource(stateID: .privateState)!), to: pid) }'],
  ['K8 DriverFocusBelief:189', 'DriverFocusBelief.swift', '_ = try DriverGate.post(.restoreFront(record), gateTicket())',
    '_ = NSRunningApplication(processIdentifier: record.previousPID)?.activate(options: [])'],
  ['L2 DriverAppLaunch:569-570', 'DriverAppLaunch.swift', '_ = try DriverGate.post(.launch(DiskIdentity(identity)), ticket)',
    'NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: identity.path), configuration: .init()) { _, _ in }; _ = ticket'],
  ['M8 DriverCrossWindow:331 and M9 :284,:287', 'DriverCrossWindow.swift', '            return try DriverGate.post(intent, ticket)\n',
    '            _ = (intent, ticket); try semantic.set(textNodes[0], kAXSelectedTextAttribute, "", request); return nil\n'],
  ['L3 DriverRenderer:688', 'DriverRenderer.swift', 'do { _ = try DriverGate.post(.rendererMode(value, attribute: attribute), ticket) }',
    'do { _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(0), name as CFString, kCFBooleanTrue); _ = ticket }'],
  ['T1-T6 DriverTools local tools', 'DriverTools.swift', '            return try DriverGate.post(intent, ticket)\n',
    '            CGWarpMouseCursorPosition(.zero); _ = (intent, ticket); return nil\n'],
  ['T3 DriverTools:284-286', 'DriverTools.swift', '        try DriverGate.unhold(hold)\n    }\n\n    func checkInputLease',
    '        DriverInputSink.postHID(up, ownedBy: pid); _ = hold\n    }\n\n    func checkInputLease'],
  ['T5 DriverTools:758-759', 'DriverTools.swift', 'hold = nil; try DriverGate.unhold(held)', 'hold = nil; DriverInputSink.post(up, to: pid_t(pid)); _ = held'],
];
for (const [row, name, anchor, bypass] of rows) test(`ggconvD mutant: ${row} skipping the gate is caught`, () => {
  const head = read(name);
  once(head, anchor, row);
  const mutated = head.replace(anchor, bypass);
  assert.notDeepEqual(effectsOutsideGate(nativeInputRows(name, mutated)), [], 'census finds the raw call');
  assert.throws(() => validateMacDriverInputSource(masked(mutated), native(name).pathname), /DRIVER_INPUT_CAPABILITY/);
});

// D83: base checks kept beside the gate, by row. Each must be present once.
const kept = [
  ['K6 activation guard at the boundary', 'DriverFocusBelief.swift', '                    try activationGuard()\n                    if gatedChord && !beliefClear.claimStart() { return }\n                    attempted = true; activeStarted'],
  ['K6 base registry send (Stop, unit, witness, yielding, ticket, lane)', 'DriverFocusBelief.swift', '                    try registry.runLegacyDispatch("belief", release: clearBelief) {}\n                    try postActivation()'],
  ['K8 restore: no person input, owned front, previous process start', 'DriverFocusBelief.swift',
    'guard elapsed >= 0, elapsed < 600, !scopedTouchSince(started),'],
  ['L2 binds the process the launch named', 'DriverAppLaunch.swift', 'guard let start = providers.start(pid), launched.start.map({ $0 == start }) ?? true else'],
  ['M9 process equality', 'DriverCrossWindow.swift', 'driverInteger(destination["pid"]) == Int(pid), destination["processStart"] as? String == start'],
  ['M9 protected ancestry', 'DriverCrossWindow.swift', 'if attrs[kAXRoleAttribute] as? String == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField"'],
  ['M9 Stop, person and clipboard', 'DriverCrossWindow.swift', 'try access.stop(); try access.person(); try access.clipboard(); try access.verify()'],
  ['K6 a settled leave-foreground decision still spends its Hold (review 5, Astra 10)', 'DriverFocusBelief.swift', 'guard case .leaveForeground = cleanup.decision else { throw error }\n                try DriverGate.unhold(cleanup.hold)'],
  ['T6 posts only the consumed transition proof', 'DriverTools.swift', 'guard let armed = pendingFrontRestore?.proof, pendingFrontRestore?.owner == io.request.inputTicketOwner,'],
  ['L3 process identity before the mode write', 'DriverRenderer.swift', '            timeout()\n            try processIdentity()'],
  ['T1/T2 admission and AX ticket', 'DriverTools.swift', '        try io.request.check(); try io.request.admitConvertedInput(); try io.request.checkInputTicket(.ax)\n        if fake != nil {\n            io.events.append(["action"'],
  ['T3 click window, idle and pointer ticket', 'DriverTools.swift',
    '        try request.check(); try requireClickWindow(args, pid: Int(pid)); try requireVisibleWindow(true)\n        guard try idle() >= 2 else { throw LocalToolError("User input at the Mac") }\n        try request.admitConvertedInput(); try request.checkInputTicket(.pointer)\n        guard let native'],
  ['T5 Space, idle, PID route and key ticket', 'DriverTools.swift', 'try io.request.personWatch?.admitPIDRoute(); try io.request.checkInputTicket(.key)'],
  ['T6 armed single-use transition and quiet', 'DriverTools.swift', 'driverInteger(targets[0]["pid"]) != driverInteger(previous["pid"]), quiet(state, call) else { return ["restored": false] }'],
];
test('ggconvD D83: every kept base check is still in its route once', () => {
  for (const [label, name, anchor] of kept) once(read(name), anchor, label);
});

test('ggconvD E1: Glide sends the same-window move to the native helper, never drag.js', () => {
  const tools = readFileSync(new URL('../plugins/sleight/lib/mac-driver/runtime-tools.mjs', import.meta.url), 'utf8');
  once(tools, "return dispatchTextDrag(bound.source, { mode: 'same', source: bound.source, sourceLease: bound.sourceLease,", 'native move');
  const move = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverCrossWindow.swift', import.meta.url), 'utf8');
  assert.doesNotMatch(move, /\.shift\b|DriverMoveGeometry|AXBoundsForRange/);
  assert.doesNotMatch(tools, /dispatchTextDrag\([^)]*runLocal\(script/, 'no drag.js runner behind the dispatch');
  const select = readFileSync(new URL('../plugins/sleight/lib/runtime-select.mjs', import.meta.url), 'utf8');
  once(select, "const params = { args: ['gxw1-text-move', move] };", 'ticketed native params');
  assert.doesNotMatch(select, /args: \['drag\.js', request\]/);
});
