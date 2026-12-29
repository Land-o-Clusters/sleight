import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = file => readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/Driver' + file + '.swift', import.meta.url), 'utf8');
const status = source('GateStatusItem'), gate = source('Gate'), tools = source('Tools');
const surface = gate.slice(gate.indexOf('func dispatchScopedSurfaceAX'), gate.indexOf('func dispatchStatusItem'));
const dispatch = gate.slice(gate.indexOf('func dispatchStatusAX'), gate.indexOf('func dispatchScopedSurfaceAX'));
const menuTools = tools.slice(0, tools.indexOf('private typealias ListedBanner'));
const icons = status.slice(status.indexOf('struct DriverStatusIcons'), status.indexOf('struct DriverGateStatusItemProof'));
check('agent fallback verifies the live Apple host and reads only the requested PID', icons, s => {
  assert.match(s, /facts\["AXExtrasMenuBar"\][\s\S]*bars\.count < 2[\s\S]*return try hosted/);
  assert.match(s, /\/System\/Library\/CoreServices\/MenuBarAgent\.app[\s\S]*agent\.bundleURL\?\.path == path[\s\S]*agent\.executableURL\?\.path == path/);
  assert.match(s, /anchor apple and identifier \\"com\.apple\.MenuBarAgent\\"[\s\S]*SecCodeCopyGuestWithAttributes[\s\S]*kSecGuestAttributePid as String: hostPID[\s\S]*SecCodeCheckValidity\(code, \[\], requirement\)/);
  assert.match(s, /guard let owner = child\.pid\(\)[\s\S]*guard owner == pid else \{ continue \}\s*let facts = try child\.attributes[\s\S]*== "AXButton"[\s\S]*!buttons\.contains[\s\S]*buttons\.append\(child\)/);
  assert.doesNotMatch(s, /kAXTitleAttribute|kAXDescriptionAttribute|kAXPositionAttribute|\.frame\(/);
}, ['anchor apple and identifier', 'anchor apple generic and identifier'], ['agent.bundleURL?.path == path','true'],
['SecCodeCheckValidity(code, [], requirement)', 'SecCodeCheckValidity(code, [], nil)'],
['guard owner == pid else { continue }', ''], ['== "AXButton"', '!= nil'], ['!buttons.contains','buttons.contains']);

check('named tools and final gate share discovery while apps keeps its old scope', menuTools + status, s => {
  const listing = s.slice(s.indexOf('if op == "apps"'), s.indexOf('if ["notifications", "notify-press"]'));
  assert.match(listing, /if extrasBar\(root\) != nil/);
  assert.doesNotMatch(listing, /DriverStatusIcons|hosted/);
  assert.match(s, /private func status\([\s\S]*DriverStatusIcons\.read\(app: DriverNode\(native\)/);
  assert.match(s, /func proveGateStatusScope[\s\S]*DriverStatusIcons\.read\(app: app,[\s\S]*node.pid\(\) == pid[\s\S]*DriverGatePlacement\.read[\s\S]*!placement.isSecure/);
}, ['if extrasBar(root) != nil','if hosted(root) != nil'], ['DriverStatusIcons.read(app: app,','cached(app: app,'],
['DriverStatusIcons.read(app: DriverNode(native)','cached(app: DriverNode(native)']);

// Linux checks the production dispatch path and rejects each planted edit.
// These are structural checks. The native helper and live probe exercise AX.
function check(name, original, verify, ...faults) {
  test('status gate / ' + name, () => {
    verify(original);
    for (const [anchor, replacement] of faults) {
      const mutant = original.replaceAll(anchor, replacement);
      assert.notEqual(mutant, original, anchor);
      assert.throws(() => verify(mutant), assert.AssertionError, anchor);
    }
  });
}
check('renamed, reparented, disabled, hidden or ambiguous leaf', status.slice(status.indexOf('func gateStatusMenuLeaf')), s => {
  assert.match(s, /matches.count == 1[\s\S]*for step in chain[\s\S]*let facts = try step.node.attributes\(keys,[\s\S]*localEqual\(label, step.title\)[\s\S]*statusFlag\(facts\[kAXEnabledAttribute\]\) == true[\s\S]*statusParent\(facts, step.menu\)[\s\S]*refuseClipboardMenu\(facts\)/);
  assert.match(s, /visible.contains\(where: \{ \$0.same\(step.node\) \}\)/);
}, ['step.title)', 'label)'], ['statusParent(facts, step.menu)', 'true'], ['== true,\n                  statusParent', '!= false,\n                  statusParent'],
['visible.contains(where: { $0.same(step.node) })', '!visible.isEmpty'], ['matches.count == 1', '!matches.isEmpty']);

check('a hosted menu needs a fresh surface, app notification and visible rows from that app', status + dispatch, s => {
  assert.match(s, /AXObserverAddNotification\(observer, app, "AXMenuOpened"[\s\S]*AXUIElementCopyElementAtPosition\(app,[\s\S]*menu.pid\(\) == scope.owner.pid[\s\S]*!visible.isEmpty/);
  assert.match(s, /scope.hosted[\s\S]*DriverStatusMenuWatch\(scope\)[\s\S]*dispatchScopedSurfaceAX[\s\S]*!priorNumbers.contains\(found.surface.number\)[\s\S]*watch\?\.matches\(found.node\) == true[\s\S]*opening.menuSurface = found.surface/);
}, ['AXMenuOpened','AXMenuClosed'], ['menu.pid() == scope.owner.pid','true'], ['!priorNumbers.contains(found.surface.number)','true'],
['watch?.matches(found.node) == true','true']);

check('hosted menu identity survives publication and is checked again before a choice or cancellation', gate, s => {
  assert.match(s, /func matchesMenu[\s\S]*found.surface == menuSurface[\s\S]*menu.same\(found.node\)/);
  assert.match(s, /opening.matches\(scope, sequence: sequence\)[\s\S]*opening.matchesMenu\(scope,[\s\S]*action = kAXCancelAction/);
  assert.match(s, /!now.numbers.contains\(surface.number\)[\s\S]*ticket.handle.openedStatusMenu = opening.menu[\s\S]*opening.matchesMenu\(live,/);
}, ['found.surface == menuSurface','true'], ['menu.same(found.node)','true'], ['!now.numbers.contains(surface.number)','true'],
['opening.matchesMenu(live,','opening.matchesMenu(scope,']);

check('moving or adjacent old panel cannot earn a second press', dispatch, s => {
  assert.match(s, /priorNumbers = [^\n]*\.numbers[\s\S]*dispatchScopedSurfaceAX[\s\S]*!priorNumbers.contains\(panel.number\)[\s\S]*opening.panel = panel/);
  assert.match(s, /let panel = prior.panel[\s\S]*== \[panel\]/);
}, ['!priorNumbers.contains(panel.number)', 'true'], ['== [panel]', '!= nil']);

check('only unsent choices can cancel, and failed cleanup is visible', dispatch + menuTools, s => {
  assert.match(s, /dispatchScopedSurfaceAX\([\s\S]*ticket.statusOpening = nil\s+ticket.handle.openedStatusMenu = nil/);
  assert.match(s, /defer \{ openedStatusMenu = ticket.openedStatusMenu \}[\s\S]*try DriverGate.post/);
  assert.match(s, /catch let failure \{[\s\S]*io.openedStatusMenu != nil[\s\S]*try first.act\("AXCancel"\)[\s\S]*menu may still be open/);
}, ['io.openedStatusMenu != nil', 'true'], ['defer { openedStatusMenu = ticket.openedStatusMenu }', ''],
['ticket.handle.openedStatusMenu = nil', ''], ['menu may still be open', 'menu closed']);

check('failed fields and foreign rows cannot shorten a successful read', status, s => {
  assert.match(s, /func readStatusMenu[\s\S]*let raw = facts\[kAXChildrenAttribute\][\s\S]*gateStatusChildren\(raw, pid: menu.pid\(\)\)[\s\S]*strict: true[\s\S]*statusParent\(row, menu\)[\s\S]*let enabled = statusFlag\(row\[kAXEnabledAttribute\]\)/);
}, ['let raw = facts[kAXChildrenAttribute]', 'let raw = facts["unknown"]'], ['statusParent(row, menu)', 'true'], ['let enabled = statusFlag(row[kAXEnabledAttribute])','let enabled = true']);

check('no window lookup under Stop', surface, s => {
  const [before, locked] = s.split('func claim()');
  assert.match(before, /core.person.inputSequence\(\)/);
  assert.match(locked, /DriverPersonTouches.shared.epoch/);
  assert.doesNotMatch(locked, /inputSequence\(|checkPostLatch\(/);
}, ['DriverPersonTouches.shared.epoch','core.person.inputSequence()']);

check('menu ownership is independent of overlay level', status, s => {
  assert.doesNotMatch(s, /popUpMenuWindow/);
  // 26.6.2 returned AXExpanded=0 on a five-row tracking menu.
  // That default must not override the icon's selected/visible transition.
  const icon = s.slice(s.indexOf('func gateStatusMenu('), s.indexOf('func gateStatusIcon('));
  assert.match(icon, /if status, let selected, let rawVisible[\s\S]*selected == !visible.isEmpty[\s\S]*return .init\(menu: menu, expanded: selected\)[\s\S]*let declared/);
  assert.doesNotMatch(icon, /values.first == !visible.isEmpty/);
  assert.match(s, /AXUIElementCopyElementAtPosition[\s\S]*role == "AXMenu" \|\| role == "AXMenuItem"[\s\S]*if opening && statusMenuAt\(rect/);
}, ['role == "AXMenu" || role == "AXMenuItem"', 'true'], ['if opening && statusMenuAt(rect', 'if opening && layer == 101 && statusMenuAt(rect'],
['selected == !visible.isEmpty', 'values.first == !visible.isEmpty']);

check('numbered press stays fixture-only', source('GateScope') + dispatch + status + menuTools, s => {
  assert.match(s, /args\["boundProcess"\] != nil, args\["op"\] as\? String != "press"/);
  assert.match(s, /case openMenu = "open", choose, close/);
  assert.doesNotMatch(s, /statusItem\(\.press\)|gateStatusPopoverElement/);
}, ['choose, close','choose, press, close'], ['case (.close, .press)', 'case (.press, .press): gateStatusPopoverElement()\ncase (.close, .press)'],
['args["op"] as? String != "press"', 'true']);

check('the index cannot silently change icons between read and choice', tools, s => {
  assert.match(s, /op == "choose", let seen = listedIcons\[.*\][\s\S]*seen.same\(DriverNode\(native\)\)[\s\S]*Read again[\s\S]*try item.act\("AXPress"\)[\s\S]*listedIcons\[.*\] = DriverNode\(native\)/);
}, ['seen.same(DriverNode(native))','true'], ['[index] = DriverNode(native)', '[index] = nil']);

check('status delivery counts a recorded effect, not a preliminary ticket check', source('Protocol'), s => {
  const posted = s.slice(s.indexOf('func inputTicketPosted()'));
  assert.match(posted, /inputState.operation == "localTool"[\s\S]*case \.statusItem\? = try\? DriverGateScopedPurpose.from\([\s\S]*parameters: inputState.parameters\)[\s\S]*return history.effectWasStarted[\s\S]*return selected \|\| ticket\?\.posted == true/);
}, ['return history.effectWasStarted', 'return true'], ['case .statusItem?', 'case .notification?']);

check('a second icon press cannot start another opening', dispatch, s => {
  assert.match(s, /guard !ticket.statusAXStarted,\s+let prior = try core.gateStatusPanels/);
}, ['!ticket.statusAXStarted,', '']);

check('only the bound opening can authorize follow-up input', surface, s => {
  assert.match(s, /guard !ticket.statusAXStarted \|\| consumesOpening, !ticket.statusClickStarted/);
}, ['!ticket.statusAXStarted || consumesOpening, ', '']);

check('input during AXPress invalidates the opening before observation', dispatch, s => {
  assert.match(s, /repeat \{\s*try request.checkGateRevocations\(\)[^\n]*\n.*stop.stopped.*\n\s*try request.personWatch\?\.checkPostLatch\(\)\s*guard opening.matches\(scope, sequence: core.person.inputSequence\(\)\) else/);
}, ['opening.matches(scope, sequence: core.person.inputSequence())', 'true']);

check('the tool can cancel a proven opening when its final recheck throws', dispatch + menuTools, s => {
  assert.match(s, /ticket.handle.openedStatusMenu = opening.menu[\s\S]*let live = try core.proveGateStatusScope/);
  assert.match(s, /do \{ try item.act\("AXPress"\) \}\s*catch[\s\S]*io.openedStatusMenu\?\.ax[\s\S]*AXCancel/);
}, ['ticket.handle.openedStatusMenu = opening.menu', ''], ['do { try item.act("AXPress") }', 'try item.act("AXPress")']);

check('a choice gets the button timeout and must dismiss the original menu', dispatch, s => {
  assert.match(s, /request.pressTarget = node[\s\S]*dispatchScopedSurfaceAX[\s\S]*next \?\? closing \?\? choice/);
  assert.match(s, /choice != nil[\s\S]*!now.numbers.contains\(surface.number\)/);
}, ['request.pressTarget = node', ''], ['?? choice else', 'else'], ['!now.numbers.contains(surface.number)', 'true']);

check('each submenu must be opened once and supply visible children before descent', dispatch + menuTools, s => {
  assert.match(s, /opening.submenus.count[\s\S]*ticket.statusOpening\?\.submenus.append[\s\S]*kAXVisibleChildrenAttribute[\s\S]*!visible.isEmpty/);
  assert.match(s, /let next = menus\(mi\).first[^\n]*\s*if io.fixture == nil \{ try mi.act\("AXPress"\) \}\s*menu = next/);
}, ['ticket.statusOpening?.submenus.append', ''], ['!visible.isEmpty', 'true'], ['try mi.act("AXPress")', '']);
