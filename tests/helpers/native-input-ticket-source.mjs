import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

export function nativeInputTicketSource() {
  const source = readFileSync(new URL('../../plugins/sleight/lib/mac-driver/native/DriverInputTicket.swift', import.meta.url), 'utf8');
  const end = source.indexOf('\nextension DriverSemanticAccess {');
  assert.ok(end > 0, 'ticket and sink source ends before the full driver adapter');
  return source.slice(0, end) + '\n';
}

// The focus fixtures exercise providers directly and never create a request.
export const unusedTicketRequest = `
struct DriverRequest {
    var id: Int { fatalError("Focus fixture has no input ticket") }
    var inputTicketOwner: ObjectIdentifier { fatalError("Focus fixture has no input ticket") }
    var operation: String { fatalError("Focus fixture has no input ticket") }
    var params: DriverObject { fatalError("Focus fixture has no input ticket") }
    var inputAdmitted: Bool { fatalError("Focus fixture has no input ticket") }
    func check() throws { fatalError("Focus fixture has no input ticket") }
    func secureInputActive() -> Bool { fatalError("Focus fixture has no input ticket") }
    func sheetAttached(selecting: Bool = false) -> Bool { fatalError("Focus fixture has no input ticket") }
    func inputTicketPosted() -> Bool { fatalError("Focus fixture has no input ticket") }
    func recordWindowSelectionAttempt() { fatalError("Focus fixture does not select a window") }
}
`;

// Partial keyboard fixtures never enter Finder's separate row-editor route.
export const unusedRowWindowObservation = 'struct DriverRowWindowObservation {}\n';

export function nativeFocusGateTypes() {
  const native = new URL('../../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const intent = readFileSync(new URL('DriverGateIntent.swift', native), 'utf8');
  const types = ['enum SelectStep', 'struct ArmedRestore'].map(name => {
    const start = intent.indexOf(name + (name.startsWith('enum') ? ' {' : ': Equatable {'));
    const end = intent.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start, name);
    return intent.slice(start, end + 2);
  });
  return [...types, readFileSync(new URL('DriverGateActivation.swift', native), 'utf8')].join('\n') + '\n';
}

// The sliced fixtures inject their own focus and event providers.
export const unusedFocusLaunchObserver = `
enum DriverLaunchObserver {
    static let shared = DriverLaunchObserver.self
    static func revisions() -> (UInt64, UInt64) { fatalError("Unexpected real launch observation") }
}
`;

export const unusedFocusGate = `
enum DriverGateTicket {}
enum DriverGateHold {}
enum FixtureFocusIntent { case activation(witnessStarted: Double?), restoreFront(ArmedRestore) }
enum DriverGate {
    static func post(_ intent: FixtureFocusIntent, _ ticket: DriverGateTicket) throws -> DriverGateHold? {
        fatalError("Unexpected gated focus post")
    }
    static func unhold(_ hold: DriverGateHold) throws { fatalError("Unexpected gated focus release") }
    static func abandonActivation(_ hold: DriverGateHold, foreground: DriverGateHoldBank.Process) throws {
        fatalError("Unexpected gated activation discard")
    }
}
`;
