// ggconvC: batch C's census rows (ggate2-SPLIT.md, "Exact pinned Swift rows", pin 83524ed54), on the core at
// c385f6134. The core decides AXPress for a numbered single-argument click (with D69's numbered Back and explicit
// popup-opener grants), AXValue for a numbered setValue target, the setValue fallback's focus and its select-all,
// Return and exact Unicode replacement after that focus, a numbered menu-bar path's ordered commandPress steps,
// pressKey's key and modifier edges, and direct typeText's Unicode chunks and Return. Covered purposes post through DriverGate.post. Uncovered ones keep their unchanged base route and
// are listed in `legacy` with the core purpose they wait for.
export const native = 'plugins/sleight/lib/mac-driver/native';

// One gate post per gated route. `skip` is the base call a skip-gate mutant restores.
const ax = (route, file, anchor, skip) => ({ route, file, anchor: `${anchor} // ${route.replace('focusrange', ' focus or range').replace('R1focus', 'R1 focus')}`, skip });
export const posts = [
  ax('X1', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(row.node, .setSelected(selected)), ticket)', 'try access.write(row.node, kAXSelectedAttribute, selected, request)'),
  ax('X2', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(fresh.node, .setValue(value)), ticket)', 'try access.write(fresh.node, kAXValueAttribute, args[1], request)'),
  ax('X16', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(element.node, .secondary(step)), ticket)', 'try access.act(element.node, step, request)'),
  ax('X3', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(fresh.node, effect), ticket)', 'try access.act(fresh.node, action, request)'),
  ax('X4', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(fresh.node, .setSelectedRange(selection)), ticket)', 'try access.write(fresh.node, kAXSelectedTextRangeAttribute, selected, request)'),
  // pressMenuItem (menu1): one line opens, closes and presses. Its only caller admits the input directly before it.
  ax('X5', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(node, effect), request.requireGateTicket()) }', 'try access.act(node, kAXPressAction, request) }'),
  ax('X9', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(element.node, opening), request.requireGateTicket())', 'try access.act(element.node, kAXPressAction, request)'),
  ax('X10', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(element.node, .scrollToVisible), revealTicket)', 'try access.act(element.node, scroll, request)'),
  ax('D31/D54', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(target.node, .press), revealTicket)', 'try access.act(target.node, kAXPressAction, revealed)'),
  ax('X12', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(element.node, .press), ticket)', 'try access.act(element.node, kAXPressAction, request)'),
  ax('X13', 'DriverSemantic.swift', '_ = try DriverGate.post(.ax(selectedElement!.node, .setSelectedText(text)), ticket)', 'try access.write(selectedElement!.node, kAXSelectedTextAttribute, text, request)'),
];

// Census rows in C's files on this head (file, rule, count). Non-gate rows wait on the named core purpose.
export const legacy = [
  { file: 'DriverSemantic.swift', kind: 'gate', count: 11 },
  { file: 'DriverSemantic.swift', kind: 'activation', count: 1, wait: 'X6 deactivation record (core pending; D owns K8)' },
  { file: 'DriverSemantic.swift', kind: 'ax:release', count: 1, wait: 'X7 owned-menu cancellation (its gate record did not converge in the menu checkpoint), X6 recovery (D110)' },
];

// D83: base checks kept on each gated route, by exact source text (each must match once).
export const baseChecks = [
  { route: 'X12', file: 'DriverSemantic.swift', check: 'guard try siblingEligible(element, bound: bound, request: request, core: core) else { return nil }' },
  { route: 'D31/D54', file: 'DriverSemantic.swift', check: 'guard request.revealPress == element.number,\n                  request.browserPostReceipt?.count == 1 else { return nil }' },
];
