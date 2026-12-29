import assert from 'node:assert/strict';

// The fixture state machine owns the simulated AppKit transitions. Present
// the same facts to direct DriverNode reads and to DriverSemanticAccess.
export function liveMenuReplay(source, fixture) {
  const mutableFacts = process.env.GGATE_MENU_STATIC_NODES === '1' ? 'node.recordedMenuFacts' : 'menuState(node).recordedMenuFacts';
  const replace = (body, anchor, replacement) => {
    assert.equal(body.split(anchor).length, 2, anchor);
    return body.replace(anchor, replacement);
  };
  source = replace(source, '    let fake: DriverObject?\n',
    '    let recordedMenuFacts: DriverObject?\n    var fake: DriverObject? { liveMenuFacts(self) }\n');
  source = replace(source, 'init(_ ax: AXUIElement) { self.ax = ax; fake = nil; path = "" }',
    'init(_ ax: AXUIElement) { self.ax = ax; recordedMenuFacts = nil; path = "" }');
  source = replace(source, 'init(fake: DriverObject, path: String) { self.fake = fake; self.path = path; ax = nil }',
    'init(fake: DriverObject, path: String) { self.recordedMenuFacts = fake; self.path = path; ax = nil }');
  fixture = replace(fixture, 'guard var fake = node.fake else { return node }',
    'guard var fake = node.recordedMenuFacts else { return node }');
  return source + '\n' + fixture + `
func liveMenuFacts(_ node: DriverNode) -> DriverObject? {
    guard node.path == "7/menu" || node.path.hasPrefix("7/menu/") else { return node.recordedMenuFacts }
    guard var facts = ${mutableFacts} else { return nil }
    if facts["AXRole"] as? String == "AXMenuBarItem" {
        if facts["AXEnabled"] == nil { facts["AXEnabled"] = true }
        facts["actions"] = ["AXPress"]
    }
    // A recorded menu row prints only "disabled" or "state unknown until opened"; a row with neither was read enabled.
    // The gate's menu leaf check needs the bit AppKit always reports (ggconvC menu checkpoint).
    if facts["AXRole"] as? String == "AXMenuItem", facts["AXEnabled"] == nil { facts["AXEnabled"] = true }
    if labelSwap, facts["AXIdentifier"] as? String == "_NS:717" { facts["AXTitle"] = "Changed command" }
    return facts
}
`;
}
