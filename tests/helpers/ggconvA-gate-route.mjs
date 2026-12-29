// ggconvA route replays. The existing keyboard harnesses (gbr3, gsel9, gtf15, gkb2b) inject their own event sink, so
// their scenarios never reach the gate edge. In the offline replay GGCONVA_GATE_ROUTE=1 enables these changes:
// - a keyboard built with an injected sink still takes the production gate path for every down;
// - the gate façade becomes a recording stand-in that forwards each decided intent to that injected sink, as the
//   event the down encodes, and logs the intent and its operands to GGCONVA_GATE_LOG;
// The real gate's own decisions are ggate2's tests; this replays the batch A routes against their harness assertions.
// Use: GGCONVA_GATE_ROUTE=1 GGCONVA_GATE_LOG=<file> node --test <file>
import { macDriverReplaySource } from './ggate-replay-source.mjs';

const swiftStandIn = `
// ggconvA gate stand-in (offline route replay only).
let ggconvAGateRoute = ProcessInfo.processInfo.environment["GGCONVA_GATE_ROUTE"] == "1"
var ggconvAStandInSink: ((DriverKeyboardEvent) throws -> Void)?
var ggconvAStandInRequest: DriverRequest?
func ggconvAStandInLog(_ line: String) {
    guard let path = ProcessInfo.processInfo.environment["GGCONVA_GATE_LOG"],
          let handle = FileHandle(forWritingAtPath: path) else { return }
    // The harness case that ran this binary, when the replay tags it (gsel9), so each case's intents are its own.
    let tag = ProcessInfo.processInfo.environment["GGCONVA_GATE_CASE"].map { " case=" + $0 } ?? ""
    handle.seekToEndOfFile(); handle.write(Data((line + tag + "\\n").utf8)); handle.closeFile()
}
func ggconvAReceiver(_ proof: DriverKeyboardReceiverProof) -> String {
    switch proof {
    case .unsampled: return "unsampled"
    case .responder: return "responder"
    case .appCommand: return "appCommand"
    }
}
func ggconvAStandInPost(_ intent: Intent) throws -> DriverGate.Hold? {
    guard let sink = ggconvAStandInSink else { throw DriverInputTicket.missing("ggconvA-stand-in-sink") }
    switch intent {
    case let .key(stroke):
        ggconvAStandInLog("key \\(stroke.keyCode) \\(stroke.flags) \\(ggconvAReceiver(stroke.receiver))")
        try sink(DriverKeyboardEvent(type: "keyDown", keyCode: stroke.keyCode, flags: stroke.flags))
    case let .text(chunk):
        let source: String
        switch chunk.source { case .layout: source = "layout"; case .verified: source = "verified"; case .strict: source = "strict" }
        ggconvAStandInLog("text \\(chunk.keyCode) \\(chunk.flags) \\(source) \\(ggconvAReceiver(chunk.receiver))")
        try sink(DriverKeyboardEvent(type: "keyDown", keyCode: chunk.keyCode, flags: chunk.flags, unicode: chunk.text))
    case let .modifier(modifier):
        ggconvAStandInLog("modifier \\(modifier.keyCode) \\(modifier.flags) \\(modifier.edge.rawValue) \\(ggconvAReceiver(modifier.receiver))")
        try sink(DriverKeyboardEvent(type: modifier.edge.rawValue, keyCode: modifier.keyCode, flags: modifier.flags))
    case let .selectKey(step):
        let code = step.planned.keyCode
        ggconvAStandInLog("select \\(code == 126 ? "Up" : "Down") \\(code)")
        try sink(step.planned)
    default:
        throw DriverInputTicket.missing("ggconvA-stand-in-intent")
    }
    return nil
}
`;

function replaceOnce(source, from, to, label) {
  const count = source.split(from).length - 1;
  if (count !== 1) throw Error(`ggconvA gate route anchor ${label}: ${count}`);
  return source.replace(from, to);
}

// Route-level mutants, applied to the production route source before the replay (GGCONVA_ROUTE_MUTANT).
export const routeMutants = {
  // K1: the converted down never reaches the gate.
  'k1-skip-gate': ['try sendGateDown(gateDown)', '_ = gateDown', 3],
  'k3-skip-gate': ['gateDown = (DriverKeyboardGateEdge.intent(spec, receiver: .unsampled), spec.keyCode, ticket)',
    'gateDown = nil', 1],
  'select-plain-key': ['gateDown = (.selectKey(.init(planned: specs[index])), try request.requireGateTicket())',
    'gateDown = (DriverKeyboardGateEdge.intent(specs[index], receiver: .unsampled), try request.requireGateTicket())', 1],
};

export function applyGateRoute(source, mutant = process.env.GGCONVA_ROUTE_MUTANT) {
  if (mutant) {
    const [from, to, count] = routeMutants[mutant] ?? [];
    if (!from || source.split(from).length - 1 !== count) throw Error(`ggconvA route mutant anchor ${mutant}`);
    source = source.replaceAll(from, to);
  }
  const contractEnd = source.indexOf('// Source: ');
  if (contractEnd < 0) throw Error('ggconvA replay contract anchor');
  source = source.slice(0, contractEnd) + swiftStandIn + '\n' + source.slice(contractEnd);
  source = replaceOnce(source, 'static func admit(_ incoming: DriverRequest) throws -> Ticket {',
    'static func admit(_ incoming: DriverRequest) throws -> Ticket {\n        if ggconvAGateRoute { ggconvAStandInRequest = incoming; return Ticket() }', 'admit');
  const post = source.match(/static func post\(_ intent: Intent, _ handle: Ticket[^{]*\{/g);
  if (post?.length !== 1) throw Error('ggconvA gate route anchor post');
  source = source.replace(post[0], post[0] + '\n        if ggconvAGateRoute { return try ggconvAStandInPost(intent) }');
  const reserve = source.match(/static func reserveKeyboard\([^{]*\{/g);
  if (reserve?.length !== 1) throw Error('ggconvA gate route anchor reserve');
  source = source.replace(reserve[0], reserve[0] + '\n        if ggconvAGateRoute { return }');
  source = replaceOnce(source, 'let edge = DriverKeyboardGateEdge(active: makeEvent == nil)',
    'let edge = DriverKeyboardGateEdge(active: makeEvent == nil || ggconvAGateRoute)\n' +
    '        if ggconvAGateRoute, let injected = makeEvent { ggconvAStandInSink = { spec in try injected(spec)(42) } }', 'keyboard');
  // The harness's injected producer also plans each event's gate stroke, as the production producer does, so the
  // route's gate send finds its planned down (ups keep the harness's own sink in this mode).
  source = replaceOnce(source, '        if let makeEvent = makeEvent { self.makeEvent = makeEvent }',
    '        if let makeEvent = makeEvent { self.makeEvent = ggconvAGateRoute ? { spec in _ = edge.plan(spec); return try makeEvent(spec) } : makeEvent }',
    'stroke plan');
  return source;
}

// Tier workers compile identical final bytes for the plain and gate runs.
// Only the gate child turns on the stand-in. Direct plain runs keep the
// original source, including the uninstrumented gate.
export function keyboardReplaySource() {
  const source = macDriverReplaySource();
  if (process.env.GGCONVA_GATE_ROUTE === '1') return applyGateRoute(source);
  return process.env.NODE_TEST_SWIFT_CACHE_ROOT ? applyGateRoute(source, '') : source;
}
