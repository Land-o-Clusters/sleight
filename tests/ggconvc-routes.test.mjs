import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeInputRows } from '../scripts/ggate-census.mjs';
import { native, posts, legacy, baseChecks } from './helpers/ggconvc-rows.mjs';

// ggconvC source controls, pure Node. Behavioral replays and skip-gate mutants: ggconvc-gate-routes.test.mjs.
const root = new URL('../', import.meta.url);
const files = ['DriverSemantic.swift'];
const read = name => readFileSync(new URL(`${native}/${name}`, root), 'utf8');
const source = Object.fromEntries(files.map(file => [file, read(file)]));
const rows = files.flatMap(file => nativeInputRows(file, source[file]));
const counted = new Set(['gate', 'ax:write', 'ax:act', 'ax:release', 'pointer:post', 'pointer:release', 'pointer:dispatch',
  'activation', 'releaseEvent', 'sink', 'semantic:set', 'indirect']);

test('batch C census: the gated routes post through DriverGate.post and only the listed rows stay on their base path', () => {
  const found = {};
  for (const row of rows.filter(row => counted.has(row.kind) || row.kind.startsWith('raw:'))) {
    found[`${row.file} ${row.kind}`] = (found[`${row.file} ${row.kind}`] ?? 0) + 1;
  }
  assert.deepEqual(found, Object.fromEntries(legacy.map(row => [`${row.file} ${row.kind}`, row.count])));
  assert.equal(rows.filter(row => row.kind === 'gate').length, posts.length, 'one gate post row per gated route');
});

test('each gated route has one anchor, takes the gate ticket after admission, and never posts inside a registry dispatch', () => {
  for (const post of posts) {
    const text = source[post.file];
    assert.equal(text.split(post.anchor).length, 2, 'anchor once: ' + post.route);
    const at = text.indexOf(post.anchor);
    const start = post.route === 'D31/D54' ? text.indexOf('    func revealWebControl(') : Math.max(0, at - 2600);
    const before = text.slice(start, at);
    assert.match(before + post.anchor, /gateTicket\(|requireGateTicket\(\)/, post.route + ': a covered purpose takes the gate ticket');
    // The core refuses a gate dispatch inside a legacy registry dispatch (gate-in-legacy-dispatch).
    const lines = before.split('\n').slice(-8).join('\n');
    assert.doesNotMatch(lines, /try (?:post|legacyDispatch)\("/, post.route + ': outside the registry dispatch');
  }
  const semantic = source['DriverSemantic.swift'];
  const table = semantic.slice(semantic.indexOf('    func gateCovers(_ effect: AXEffect) -> Bool {'), semantic.indexOf('    static func gateSelector('));
  for (const row of ['case .setFocused(.accessibilityFocus): return operation == "click" && DriverGateInputPolicy.plainLeftClick(args)',
    'case .press, .commandPress: return operation == "click" && args.count == 1',
    'case .setValue, .setFocused(.focusForValueFallback(.text)): return operation == "setValue" && args.count == 2',
    'case .setSelectedRange: return operation == "selectText"',
    'case .confirm, .cancel, .secondary, .safariPopupOpen: return operation == "performSecondaryAction" && args.count == 2', 'case .setSelected: return operation == "click" && args.count == 2',
    'default: return false'])
    assert.ok(table.includes(row), 'coverage table row (core b0b36afe1): ' + row);
});

test('Stop still controls release and numeric operands round trip', () => {
  const semantic = source['DriverSemantic.swift'];
  const release = read('DriverStop.swift').split('    func releaseGateKeyEdge(')[1].split('    func forgetGateActivation(')[0];
  assert.match(release, /try stop\.withGateStopState \{ stopped in/);
  assert.match(release, /guard gateHolds\.matchesKeyOwnerIfHeld\(hold, owner: owner\)/);
  assert.match(release, /let result = gateHolds\.release\(hold, emergency: stopped \|\| latched \|\| interrupted\)/);
  assert.match(release, /if latched \|\| stopped \{ throw DriverFault\("USER_STOPPED"/);
  // Every gated AXValue operand passes the exact round-trip check first.
  assert.equal(semantic.split('DriverGateAXValue(args[1])').length, 1, 'no lossy operand conversion in the routes');
  assert.equal(semantic.split('try Self.exactGateValue(args[1])').length, 2);
});

test('D83: T moved into the gate, and each named base check is still in the source once', () => {
  // T (checkInputTicket's predicate) runs in DriverGate.dispatch without recording an attempt.
  assert.ok(read('DriverGate.swift').includes('try ticket.legacy.validate(request, .ax)'), 'the gate runs T at dispatch');
  assert.ok(read('DriverGate.swift').includes('if !finishing { try ticket.legacy.validate(ticket.request, .key) }'), 'release dispatch retains T');
  for (const file of files) assert.doesNotMatch(source[file], /checkGateBaseFacts/);
  for (const { route, file, check } of baseChecks) {
    assert.equal(source[file].split(check).length, 2, `${route}: ${check.slice(0, 80)}`);
  }
});

test('A1: the gate sends the menu decision to the worker with the absolute deadline', () => {
  const gate = read('DriverGate.swift');
  assert.match(gate, /DriverMenuPress\.enqueueGateDecision \{\n\s+worker\.complete\(Result \{ try dispatch\(intent, ticket, belief: belief, before: deadline, worker: worker\) \}\)/);
  assert.doesNotMatch(source['DriverSemantic.swift'], /DriverInputSink|try DriverMenuPress\.run\(/);
});
