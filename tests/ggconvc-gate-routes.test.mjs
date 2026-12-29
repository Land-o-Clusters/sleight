// ggconvC behavioral controls through the real native client, parent admission and helper, on the glf1a fixture
// harness (inert fake AX, no app, window, pointer or key event), compiled from ggate2's inert replay staging
// (tests/helpers/ggate-replay-source.mjs) with SLEIGHT_DRIVER_FIXTURES. For each gated route:
// - base replay: the press or write reaches the gate's fixture sink (DriverGateFixtureCounter) and never the legacy
//   AX shim or the direct key hook;
// - skip-gate mutant (GGCONVC_SKIP=<route>, one anchor each, compiled into the same binary): the effect lands in the
//   legacy counter instead of the gate sink.
// Routes whose gate proof needs a live app read this fixture cannot serve (X8's menu bar, R5 and
// R6's keyboard receiver) replay as a gate refusal with zero effects on either side; their mutant must then reach the
// legacy side, which shows the route's only effect path is the gate.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, existsSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from './helpers/native-launch.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { posts } from './helpers/ggconvc-rows.mjs';

const skip = process.env.GGCONVC_SKIP ?? '';
const swaps = [
  ['    let fake: DriverObject?\n', '    let stored: DriverObject?\n    var fake: DriverObject? { glf1aLive(self) }\n'],
  ['init(_ ax: AXUIElement) { self.ax = ax; fake = nil; path = "" }', 'init(_ ax: AXUIElement) { self.ax = ax; stored = nil; path = "" }'],
  ['init(fake: DriverObject, path: String) { self.fake = fake; self.path = path; ax = nil }', 'init(fake: DriverObject, path: String) { self.stored = fake; self.path = path; ax = nil }'],
  ['(fake?["key"] as? String) == (other.fake?["key"] as? String)', '(stored?["key"] as? String) == (other.stored?["key"] as? String)'],
  ['hasher.combine(node.fake?["key"] as? String)', 'hasher.combine(node.stored?["key"] as? String)'],
  ['        let key = current ?? "other"\n        calls[key, default: 0] += 1;', '        glf1aAXCalls += 1\n        let key = current ?? "other"\n        calls[key, default: 0] += 1;'],
];
// A press that acts and answers late: the app has it, and the caller waits only as long as the limit set on that element.
swaps.push(['if let ax = ax { AXUIElementSetMessagingTimeout(ax, Float(min(cap, remaining))) }',
  'safariback1Limit = min(cap, remaining)\n        if let ax = ax { AXUIElementSetMessagingTimeout(ax, Float(min(cap, remaining))) }'],
['if let delay = node.fake?["delayEffectMs"] as? Int { Thread.sleep(forTimeInterval: Double(delay) / 1000) }',
  'if let delay = node.fake?["delayEffectMs"] as? Int {\n            Thread.sleep(forTimeInterval: min(Double(delay) / 1000, safariback1Limit))\n' +
  '            if Double(delay) / 1000 > safariback1Limit { throw axUnconfirmed(.cannotComplete) }\n        }']);
const fixtureSwaps = [
  ['isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },',
    'isSettable: { node, name, _ in\n        let resolved = try glf1aResolve(node)\n        return ((resolved?["settableAttributes"] ?? resolved?["settable"]) as? [String])?.contains(name) == true\n    },\n    set: { _, _, _, _ in ggconvcSets += 1 },'],
  ['children: { try $0.children($1, limit: 256).0 }, focused: { _, _ in nil })',
    'children: { try $0.children($1, limit: 256).0 }, focused: { _, _ in ggconvcFocus.flatMap { path in glf1aObject(path).map { DriverNode(fake: $0, path: path) } } })'],
  // The person clicks another field right after Glide saw the focus in this one.
  ['let access = DriverSemanticAccess(attributes: { try $0.attributes($1, request: $2) },',
    'let access = DriverSemanticAccess(attributes: { node, names, request in\n        let read = try node.attributes(names, request: request)\n' +
    '        if let to = loses1PersonMoves, node.path == loses1ClickFocus, driverBoolean(read["AXFocused"]) == true {\n' +
    '            loses1PersonMoves = nil; loses1Set(node.path, "AXFocused", false); loses1Set(to, "AXFocused", true)\n' +
    '            glf1aCounter += 1; DriverPersonTouches.shared.touch(42, at: glf1aClock); glf1aButtons += 1; glf1aButtonAt = glf1aClock\n        }\n        return read\n    },'],
  // A click is refused until a test names the field it focuses.
  ['func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { throw DriverFault("ACTION_UNSUPPORTED") }\n    func send(_ index: Int) throws { throw DriverFault("DRIVER_INTERNAL") }',
    'func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {\n' +
    '        guard loses1ClickFocus != nil else { throw DriverFault("ACTION_UNSUPPORTED") }\n' +
    '        let at = steps[0].event.point; loses1Clicks.append("\\(Int(at.x)),\\(Int(at.y))"); return self\n    }\n' +
    '    func send(_ index: Int) throws { if let path = loses1ClickFocus, loses1Clicks.count >= loses1FocusAt {\n        if loses1Secures { loses1Set(path, "AXSubrole", "AXSecureTextField") }\n        loses1Set(path, "AXFocused", true)\n    } }'],
  ['DispatchQueue.global().async { runtime.serve() }', `runtime.register(method: "ggconvcGate") { request, core in
    let params = (request.params["args"] as? [DriverObject])?.first ?? [:]
    if let focus = params["focus"] as? String { ggconvcFocus = focus.isEmpty ? nil : focus }
    if let field = params["clickFocuses"] as? String { loses1ClickFocus = field; loses1FocusAt = params["at"] as? Int ?? 1; loses1Secures = params["secures"] as? Bool ?? false }
    if let path = params["personMoves"] as? String { loses1PersonMoves = path }
    if params["chromium"] != nil { core.chromiumProcesses["42 1.2"] = true }
    if let path = params["blurs"] as? String { loses1Set(path, "AXFocused", false) }
    if let shows = params["shows"] as? String { loses1Reveal(shows, option: params["option"] as! String) }
    if let slider = params["slider"] as? String { loses1Slider(slider, step: params["step"] as! Int, takes: params["takes"] as! Bool) }
    defer { glf1aPresses = 0; ggconvcSets = 0; loses1Clicks = [] }
    if params["clicks"] != nil { return ["gate": DriverGateFixtureCounter.shared.drain(), "clicks": loses1Clicks] }
    return ["gate": DriverGateFixtureCounter.shared.drain(), "presses": glf1aPresses, "sets": ggconvcSets]
}
DispatchQueue.global().async { runtime.serve() }`],
];
const live = `
var safariback1Limit = 0.0
var ggconvcSets = 0, ggconvcFocus: String?
func glf1aLive(_ node: DriverNode) -> DriverObject? {
    guard let stored = node.stored else { return nil }
    guard let current = glf1aObject(node.path) else { return stored }
    return current["key"] as? String == stored["key"] as? String ? current : ["glf1aDead": true]
}
var loses1ClickFocus: String?, loses1Clicks = [String](), loses1FocusAt = 1, loses1Secures = false, loses1PersonMoves: String?
// A page slider: it keeps or takes a written value, and its own step actions always move it.
func loses1Put(_ object: DriverObject, _ path: [Int], _ key: String, _ value: Any) -> DriverObject {
    var out = object
    guard let index = path.first else { out[key] = value; return out }
    var children = out["children"] as! [DriverObject]
    children[index] = loses1Put(children[index], Array(path.dropFirst()), key, value)
    out["children"] = children; return out
}
func loses1Set(_ path: String, _ key: String, _ value: Any) {
    var fixture = core.inventory.fixture!, trees = fixture["trees"] as! DriverObject
    trees["7"] = loses1Put(trees["7"] as! DriverObject, path.split(separator: "/").dropFirst().map { Int($0)! }, key, value)
    fixture["trees"] = trees; core.inventory.fixture = fixture
}
// The page scrolls an option into view only when the element at that path is asked to.
func loses1Reveal(_ path: String, option: String) {
    DriverGateFixtureCounter.shared.setAXEffect { node, name, _ in
        if node.path == path, name == "AXScrollToVisible" { loses1Set(option, "frame", ["x": 200, "y": 100, "width": 20, "height": 20]) }
    }
}
func loses1Slider(_ path: String, step: Int, takes: Bool) {
    DriverGateFixtureCounter.shared.setAXEffect { node, name, value in
        guard node.path == path, let old = driverInteger(glf1aObject(path)?["AXValue"]) else { return }
        let next: Int
        switch name {
        case "AXIncrement": next = old + step
        case "AXDecrement": next = old - step
        case "AXValue" where takes: next = (value as! NSNumber).intValue
        default: return
        }
        loses1Set(path, "AXValue", next)
    }
}
`;

function helperSource() {
  let source = macDriverReplaySource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  // Every skip-gate mutant is selected at run time, so one compile serves the head and all mutants.
  for (const post of posts.filter(post => Object.hasOwn(cases, post.route))) {
    assert.equal(source.split(post.anchor).length, 2, 'one anchor: ' + post.route);
    if (post.anchor.startsWith('let hold = ')) {
      // A binding stays in scope: the mutant is an immediately invoked throwing closure that skips the gate.
      const call = post.anchor.slice('let hold = '.length).replace(/ \/\/ .*$/, '');
      source = source.replace(post.anchor, `let hold: DriverGateHold? = try { () throws -> DriverGateHold? in if ProcessInfo.processInfo.environment["GGCONVC_SKIP"] == ${JSON.stringify(post.route)} { ${post.skip}; return nil }; return ${call} }()`);
      continue;
    }
    const head = post.anchor.startsWith('} else ') ? post.anchor.slice('} else '.length) : post.anchor;
    const prefix = post.anchor.startsWith('} else ') ? '} else ' : '';
    const skipBody = post.skip.startsWith('} else ') ? post.skip.slice('} else '.length).replace(/^\{ |\s*\}$/g, '') : post.skip;
    source = source.replace(post.anchor,
      `${prefix}if ProcessInfo.processInfo.environment["GGCONVC_SKIP"] == ${JSON.stringify(post.route)} { ${skipBody} } else {\n${head}\n}`);
  }
  for (const [before, after] of swaps) {
    assert.equal(source.split(before).length, 2, 'one anchor: ' + before.slice(0, 80)); source = source.replace(before, after);
  }
  let fixture = readFileSync(new URL('./fixtures/glf1a-binding.swift', import.meta.url), 'utf8');
  for (const [before, after] of fixtureSwaps) {
    assert.equal(fixture.split(before).length, 2, 'one fixture anchor: ' + before.slice(0, 80)); fixture = fixture.replace(before, after);
  }
  return source.slice(0, source.lastIndexOf('\ndriverMain()')) + live + fixture;
}

let compiledHelper;
function compiled() {
  if (compiledHelper) return compiledHelper;
  const source = helperSource(), hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
  const root = join(tmpdir(), 'ggconvc', 'routes-' + hash), binary = join(root, 'driver');
  if (!existsSync(binary)) {
    mkdirSync(root, { recursive: true });
    const path = join(root, 'driver.swift'); writeFileSync(path, source);
    const result = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', binary + '.tmp'],
      { timeout: 900000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 22 });
    assert.equal(result.status, 0, result.stderr?.split('\n').filter(line => / error: /.test(line)).slice(0, 30).join('\n'));
    renameSync(binary + '.tmp', binary);
  }
  return (compiledHelper = { binary, root, build: /^let driverBuild = "([a-f0-9]{64})"\n/.exec(source)[1] });
}

const frame = { x: 0, y: 0, width: 400, height: 300 };
const at = (x, y = 10) => ({ x, y, width: 20, height: 20 });
const button = (title, x) => ({ AXRole: 'AXButton', AXTitle: title, AXIdentifier: title, AXEnabled: true,
  actions: ['AXPress'], pid: 42, frame: at(x), key: 'b-' + title });
const field = (title, y, settable, extra = {}) => ({ AXRole: 'AXTextField', AXTitle: title, AXIdentifier: title, AXValue: '10',
  AXEnabled: true, AXEditable: true, pid: 42, frame: at(10, y), key: 'f-' + title, settable, ...extra });
// X9: a Safari window whose page holds one collapsed select offering AXShowMenu as "show menu".
function safari(data) {
  data.apps[0].id = 'com.apple.Safari'; data.apps[0].name = 'Safari';
  data.windows[0].bundleId = 'com.apple.Safari'; data.windows[0].app = 'Safari';
  data.trees[7].children.push({ AXRole: 'AXWebArea', AXTitle: 'Page', pid: 42, frame, key: 'web', children: [
    { AXRole: 'AXPopUpButton', AXTitle: 'Size', AXIdentifier: 'Size', AXValue: 'Small', AXEnabled: true, AXExpanded: false,
      actions: ['AXPress', 'AXShowMenu'], actionDescriptions: { AXShowMenu: 'show menu' }, pid: 42, frame: at(200, 200), key: 'p-size' }] });
  return data;
}
function base({ focusPress, openMenu, secondaryAction = 'AXShowMenu' } = {}) {
  return {
    apps: [{ id: 'test.fixture', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Draft', bounds: frame,
      onScreen: true, layer: 0, hidden: false }],
    trees: { 7: { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXSheets: [], AXTitle: 'Draft', AXMinimized: false, AXFullScreen: false, pid: 42, frame, key: 'w7', children: [
      { AXRole: 'AXGroup', AXIdentifier: 'Pad', pid: 42, frame, key: 'g-pad', children: ['One', 'Two', 'Three'].map((title, i) => button(title, 10 + 30 * i)) },
      field('Amount', 60, ['AXValue', 'AXSelectedTextRange'], { AXSelectedTextRange: [0, 0] }),
      field('Note', 100, ['AXFocused'], focusPress ? {
        actions: ['AXPress'], settable: true, settableAttributes: ['AXFocused'],
      } : {}),
      { ...button('Menu', 100), actions: ['AXPress', secondaryAction], actionDescriptions: { [secondaryAction]: 'show menu' } },
      ...openMenu ? [{ AXRole: 'AXMenu', AXTitle: 'Already open', pid: 42, frame, key: 'already-open',
        actions: ['AXCancel'], actionDescriptions: { AXCancel: 'cancel' },
        children: [{ AXRole: 'AXMenuItem', AXTitle: 'Minimize', pid: 42, frame, key: 'menu-item' }] }] : [],
    ] } },
    menu: { AXRole: 'AXMenuBar', pid: 42, frame, key: 'bar', children: [{ AXRole: 'AXMenuBarItem', AXTitle: 'View', AXEnabled: true,
      AXSelected: false, actions: ['AXPress'], pid: 42, frame, key: 'bar-view', children: [{ AXRole: 'AXMenu', AXExpanded: false, pid: 42,
        frame, key: 'menu-view', children: [{ AXRole: 'AXMenuItem', AXTitle: 'Zoom', AXEnabled: false, actions: ['AXPress'], pid: 42,
          frame, key: 'item-zoom' }] }] }] },
  };
}

const reveals = { actions: ['AXScrollToVisible'], actionDescriptions: { AXScrollToVisible: 'scroll to visible' } };
// An ordinary page: one field without the focus, one with it, and a slider with its two step actions.
function page(data) {
  data.trees[7].children.push({ AXRole: 'AXWebArea', AXTitle: 'Page', pid: 42, frame, key: 'web', children: [
    field('Blurred', 140, ['AXValue', 'AXFocused'], { AXFocused: false }),
    field('Current', 170, ['AXValue', 'AXFocused'], { AXFocused: true }),
    { AXRole: 'AXSlider', AXTitle: 'Volume', AXIdentifier: 'Volume', AXValue: 50, AXEnabled: true, settable: ['AXValue'], pid: 42,
      frame: at(200, 200), key: 's-volume', actions: ['AXIncrement', 'AXDecrement'], actionDescriptions: { AXIncrement: 'increment', AXDecrement: 'decrement' } },
    { AXRole: 'AXList', AXTitle: 'Languages', pid: 42, frame: { x: 200, y: 500, width: 100, height: 60 }, key: 'l-languages', ...reveals, children: [
      { AXRole: 'AXStaticText', AXTitle: 'Japanese', AXEnabled: true, AXSelected: false, pid: 42, frame: at(200, 510), key: 'o-japanese', ...reveals }] },
    field('City', 200, ['AXValue', 'AXFocused'], { AXFocused: false, AXHasPopup: true })] });
  return data;
}

async function stack(t, { sheet, answersAfter, web = false, bind = true, focusPress = false, menuRequests = [], browser = false, openMenu = false, secondaryAction } = {}) {
  const helper = compiled();
  const dataPath = join(helper.root, `fixture-${process.pid}-${Math.random().toString(16).slice(2)}.json`);
  const data = base({ focusPress, openMenu, secondaryAction });
  if (sheet) {
    // Live shape: AXSheets was empty. The numbered buttons were under a split group,
    // and the sheet was a child of the document even in a newly attached session.
    const group = { AXRole: 'AXSplitGroup', pid: 42, frame, key: 'split', children: [
      { ...button('Discard', 30), ...sheet.button }, button('Abbrechen', 60)] };
    const panel = { AXRole: 'AXSheet', pid: 42, frame, key: 'panel', children: sheet.outside ? [] : [group] };
    data.trees[7].children = [panel, ...sheet.outside ? [group] : []];
    if (sheet.ambiguous) data.trees[7].children.push({ ...panel, key: 'second', children: [] });
  }
  // Safari's Back and Forward: two buttons in one group, outside any sheet.
  if (answersAfter) data.trees[7].children = [{ AXRole: 'AXGroup', pid: 42, frame, key: 'pair',
    children: [{ ...button('Zurueck', 30), delayEffectMs: answersAfter }, button('Vor', 60)] }];
  writeFileSync(dataPath, JSON.stringify(browser ? safari(data) : web ? page(data) : data));
  const env = { ...process.env, GGCONVC_SKIP: skip };
  const client = createMacDriverClient({ platform: 'darwin',
    requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click', 'ggconvcGate'],
    prepare: async () => ({ status: 'ready', build: helper.build,
      spawn: ({ nonce }) => spawn(helper.binary, [dataPath], { env: { ...env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
  t.after(() => client.close());
  const safety = createMacSafety({ driver: client, inputRegistrar: await prepareMacInputRegistrar(client, helper.build), bind,
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => true, policy: () => ({ allow: true }),
    targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/fixture/host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  t.after(() => safety.close());
  safety.setPolicy({ checkPause() {}, menuReadRequests: () => menuRequests, beforeAction: async ({ args, personToken }) => ({ args, personToken }) });
  const reads = createMacReadState();
  const first = await safety.request('getApp', { selector: browser ? 'Safari' : 'Fixture' });
  reads.endCell([{ type: 'text', text: first.text }], [reads.read(first)]);
  const h = { readId: first.readId, text: first.text };
  const context = { cell: 'c0', observe: result => reads.read(result),
    beforeRequest: (method, params) => assertCurrent(reads, method, params, 'c0'), fullTree: params => reads.fullTree(params) };
  h.number = label => Number(new RegExp(`\\n\\t*(\\d+) [^\\n]*\\b${label}\\b`).exec(h.text)?.[1]);
  h.gate = (params = {}) => client.request('ggconvcGate', { args: [params] });
  h.act = async (method, args) => {
    try { const result = await safety.request(method, { windowId: '7', processStart: '1.2', readId: h.readId, args }, context); h.readId = result.readId ?? h.readId; return { result }; }
    catch (error) { if (Number.isSafeInteger(error.readId)) h.readId = error.readId; return { error }; }
  };
  await h.gate();
  return h;
}

// What each route's effect looks like at the gate sink and at the legacy side.
const effects = {
  press: { gate: entry => entry.endsWith(':AXPress'), legacy: row => row.presses },
  value: { gate: entry => entry.endsWith(':AXValue'), legacy: row => row.sets },
  focus: { gate: entry => entry.endsWith(':AXFocused'), legacy: row => row.sets },
  menu: { gate: entry => entry.endsWith(':AXShowMenu'), legacy: row => row.presses },
  cancel: { gate: entry => entry.endsWith(':AXCancel'), legacy: row => row.presses },
  range: { gate: entry => entry.endsWith(':AXSelectedTextRange'), legacy: row => row.sets },
};

async function route(t, name, { bind = true, focusPress, method, target, rest = [], kind, focus, refused = false, menuRequests, browser, openMenu }) {
  const h = await stack(t, { bind, focusPress, menuRequests, browser, openMenu });
  const args = target === undefined ? rest : [h.number(target), ...rest];
  if (target !== undefined) assert.ok(Number.isSafeInteger(args[0]), 'numbered target ' + target + ' in\n' + h.text);
  if (focus) await h.gate({ focus: '7/' + focus });
  const shape = effects[kind];
  const replay = await h.act(method, args);
  const replayEffects = await h.gate();
  const facts = {
    replayThroughGate: replayEffects.gate.filter(shape.gate).length,
    replayLegacy: shape.legacy(replayEffects),
  };
  t.diagnostic(`${name} ${skip || 'head'} ${JSON.stringify({ ...facts, replay: replay.error?.code ?? replay.result?.delivery, gate: replayEffects.gate,
    detail: replay.error && { message: replay.error.message, disposition: replay.error.disposition, step: replay.error.step, site: replay.error.site },
    note: replay.result?.note })}`);
  // The head must pass every check below. A skip-gate mutant must fail at least one, at the intended assertion:
  // its effect lands on the legacy side instead of the gate sink.
  const failures = [];
  if (refused) {
    if (!replay.error || facts.replayThroughGate !== 0) failures.push('the gate refuses without a live proof and sends nothing');
  } else if (facts.replayThroughGate !== 1) failures.push('the effect reaches the gate sink');
  if (kind === 'cancel' && replay.result?.delivery !== 'sent-unverified') failures.push('Cancel returns its delivery receipt');
  if (facts.replayLegacy !== 0) failures.push('nothing reaches the legacy path');
  if (focusPress && (replayEffects.gate.some(effects.press.gate) || replayEffects.presses !== 0)) {
    failures.push('focusing a control never invokes its press action');
  }
  if (skip !== name) assert.deepEqual(failures, [], `${name}: ${JSON.stringify(replayEffects)}`);
  else {
    assert.ok(failures.includes('nothing reaches the legacy path') &&
      (refused || failures.includes('the effect reaches the gate sink')), `${name} mutant must bypass the gate: ${failures.join('; ')}`);
    t.diagnostic(`${name} mutant caught by: ${failures.join('; ')}`);
  }
}

// X9 replays on a Safari variant of the fixture (one collapsed page select). Not replayed here: X5, X10 and X14 need
// a Safari page and pop-up record, X13 is ordinary paste (refused at the
// registrar), and X1 needs the ax-selected settings route over a web list. In this fixture R4's base live hit refuses
// ("covered") and X8's base menu resolution refuses before their gated posts; the menu tests replay X8 through the gate.
// R5 and R6 refuse at gate admission (gate-keyboard-binding), before the post a mutant would replace, so they replay as
// refusals only. Their anchors and mutants stay source-pinned.
const cases = {
  X12plain: { method: 'click', target: 'Two', kind: 'press' },
  X12: { bind: false, method: 'click', target: 'Two', rest: [{ mouseButton: 'left', clickCount: 1 }], kind: 'press' },
  X2: { method: 'setValue', target: 'Amount', rest: ['11'], kind: 'value' },
  X3: { method: 'performSecondaryAction', target: 'Menu', rest: ['show menu'], kind: 'menu' },
  X3cancel: { method: 'performSecondaryAction', target: 'Already open', rest: ['cancel'], kind: 'cancel', openMenu: true },
  X9: { browser: true, method: 'performSecondaryAction', target: 'Size', rest: ['show menu'], kind: 'press' },
  X4: { method: 'selectText', target: 'Amount', rest: ['1'], kind: 'range' },
};

for (const [name, options] of Object.entries(cases)) {
  if (skip && skip !== name) continue;
  if (process.env.GGCONVC_ONLY && process.env.GGCONVC_ONLY !== name) continue;
  test(`ggconvC ${name}: native gate replay${skip ? ', skip-gate mutant' : ''}`,
    { skip: process.platform !== 'darwin', timeout: 1200000 }, t => route(t, name, options));
}

if (!skip && !process.env.GGCONVC_ONLY) {
  // Safari puts an Accessibility text write at the page's focus (form-settings, form-travel, 2026-12-24). Writing AXFocused
  // brought Safari to the front (loses1-probe, 23:04Z), so the field gets a click.
  test('setValue clicks a page field that lacks the focus, once, and leaves the others as they were', { skip: process.platform !== 'darwin' }, async t => {
    for (const [label, path, clicks] of [['Blurred', '7/4/0', ['20,150']], ['Current', '7/4/1', []], ['City', '7/4/4', ['20,210']], ['Amount', '7/1', []]]) {
      const h = await stack(t, { web: true });
      await h.gate({ clickFocuses: path });
      const number = h.number(label);
      for (const expected of [clicks, []]) {
        const { result, error } = await h.act('setValue', [number, 'p07']);
        assert.equal(result?.delivery, 'sent-unverified', `${label}: ${error?.message}`);
        const seen = await h.gate({ clicks: true });
        // A text write is followed by one Shift pair ("42:12"), which this doesn't count.
        assert.deepEqual([seen.clicks, seen.gate.filter(entry => entry.startsWith('7/'))], [expected, [path + ':AXValue']], label);
      }
    }
  });
  test('a click that gives no focus is not repeated, and the text is written once', { skip: process.platform !== 'darwin' }, async t => {
    const h = await stack(t, { web: true });
    await h.gate({ clickFocuses: '7/4/0', at: 9, blurs: '7/4/1' });
    const { result, error } = await h.act('setValue', [h.number('Blurred'), 'p07']);
    assert.equal(result?.delivery, 'sent-unverified', error?.message);
    const seen = await h.gate({ clicks: true });
    assert.deepEqual([seen.clicks, seen.gate.filter(entry => entry.startsWith('7/'))], [['20,150'], ['7/4/0:AXValue']]);
  });
  test('a field that turns into a password field when it gets the focus is not written', { skip: process.platform !== 'darwin' }, async t => {
    const h = await stack(t, { web: true });
    await h.gate({ clickFocuses: '7/4/0', secures: true });
    const number = h.number('Blurred'), { error } = await h.act('setValue', [number, 'p07']);
    assert.deepEqual([error?.code, error?.delivery, error?.fieldNote], ['SECURE_FIELD', 'sent-unverified', `Field ${number} was clicked and no text was written.`]);
    const seen = await h.gate({ clicks: true });
    assert.deepEqual([seen.clicks, seen.gate.filter(entry => entry.endsWith(':AXValue'))], [['20,150'], []]);
  });
  // A write to City went into First, which had the focus, and replaced its text (loses1-probe, 23:21Z).
  test('nothing is written while another field of the page keeps the focus', { skip: process.platform !== 'darwin' }, async t => {
    for (const [setup, clicks, delivery] of [[{ clickFocuses: '7/4/0', at: 9 }, 1, 'sent-unverified'], [{}, 0, 'not-sent'],
      [{ clickFocuses: '7/4/0', blurs: '7/4/1', personMoves: '7/4/1' }, 1, 'sent-unverified']]) {
      const h = await stack(t, { web: true });
      await h.gate(setup);
      const number = h.number('Blurred'), { error } = await h.act('setValue', [number, 'p07']);
      assert.deepEqual([error?.code, error?.delivery], ['KEY_FOCUS_UNAVAILABLE', delivery], JSON.stringify(setup));
      assert.equal(error.message, `sleight: field ${number} didn't get the text, because another field has the focus. Click it, then typeText.`);
      const seen = await h.gate({ clicks: true });
      assert.deepEqual([seen.clicks.length, seen.gate.filter(entry => entry.endsWith(':AXValue'))], [clicks, []]);
    }
  });
  test('an app that puts the text into the named field gets no click and no focus check', { skip: process.platform !== 'darwin' }, async t => {
    const h = await stack(t, { web: true });
    await h.gate({ clickFocuses: '7/4/0', chromium: true });
    const { result, error } = await h.act('setValue', [h.number('Blurred'), 'p07']);
    assert.equal(result?.delivery, 'sent-unverified', error?.message);
    const seen = await h.gate({ clicks: true });
    assert.deepEqual([seen.clicks, seen.gate.filter(entry => entry.startsWith('7/'))], [[], ['7/4/0:AXValue']]);
  });
  test('a page field is still written when the click before it is refused', { skip: process.platform !== 'darwin' }, async t => {
    const h = await stack(t, { web: true });
    await h.gate({ blurs: '7/4/1' });
    const { result, error } = await h.act('setValue', [h.number('Blurred'), 'p07']);
    assert.equal(result?.delivery, 'sent-unverified', error?.message);
    assert.deepEqual((await h.gate()).gate.filter(entry => entry.startsWith('7/')), ['7/4/0:AXValue']);
  });
  // Safari ignored the scroll request on an option below the page's edge, and the click went to a point outside the window.
  test('a click on an option out of view asks its list to show it when the option itself is ignored', { skip: process.platform !== 'darwin' }, async t => {
    const option = '7/4/3/0', list = '7/4/3';
    for (const [shows, expected] of [[list, [option, list]], [option, [option]]]) {
      const h = await stack(t, { web: true });
      await h.gate({ shows, option });
      await h.act('click', [h.number('Japanese')]); // The fixture's pointer refuses every post.
      assert.deepEqual((await h.gate()).gate, expected.map(path => path + ':AXScrollToVisible'), shows);
    }
  });
  // Safari accepted 37 for a slider at 50 and kept 50. 13 of its own decrements moved it there.
  test('setValue steps a slider that keeps its old value, and never one that takes it', { skip: process.platform !== 'darwin' }, async t => {
    const write = '7/4/2:AXValue', down = '7/4/2:AXDecrement', up = '7/4/2:AXIncrement';
    for (const [name, wanted, step, takes, expected] of [['ignored, down', 47, 1, false, [write, down, down, down]],
      ['ignored, up', 52, 1, false, [write, up, up]], ['taken', 37, 1, true, [write]], ['already there', 50, 1, false, [write]],
      ['coarse steps', 37, 5, false, [write, down, down, down]], ['back to the nearest', 38, 5, false, [write, down, down, down, up]], ['steps that do nothing', 37, 0, false, [write, down]]]) {
      const h = await stack(t, { web: true });
      await h.gate({ slider: '7/4/2', step, takes });
      const { result, error } = await h.act('setValue', [h.number('Volume'), wanted]);
      assert.equal(result?.delivery, 'sent-unverified', `${name}: ${error?.message}`);
      assert.deepEqual((await h.gate()).gate, expected, name);
    }
  });
  for (const [label, index] of [['Discard', 0], ['Abbrechen', 1]]) {
    test('sheet1 fresh session presses only the chosen sheet descendant ' + label, { skip: process.platform !== 'darwin' }, async t => {
      const h = await stack(t, { sheet: {} });
      const reply = await h.act('click', [h.number(label)]);
      const effects = await h.gate();
      assert.deepEqual(effects.gate, [`7/0/0/${index}:AXPress`]);
      assert.equal(effects.presses, 0);
      assert.equal(reply.result?.delivery, 'sent-unverified');
    });
  }
  // Safari answers the press on its Back button after 101 ms and has gone back by then (6 of 6, 2026-12-25).
  test('a button that answers its press after 100 ms is no error', { skip: process.platform !== 'darwin' }, async t => {
    const h = await stack(t, { answersAfter: 100 });
    const reply = await h.act('click', [h.number('Zurueck')]);
    assert.equal(reply.error, undefined);
    assert.equal(reply.result.delivery, 'sent-unverified');
    assert.deepEqual((await h.gate()).gate, ['7/0/0:AXPress']);
  });
  test('a button that never answers is still reported as unconfirmed, after one press', { skip: process.platform !== 'darwin' }, async t => {
    const h = await stack(t, { answersAfter: 20000 }), began = performance.now();
    const reply = await h.act('click', [h.number('Zurueck')]);
    assert.equal(reply.error?.code, 'ACTION_UNCONFIRMED');
    assert.notEqual(reply.error.delivery, 'not-sent');
    assert.ok(performance.now() - began < 5000);
    assert.match(formatMacDriverError(reply.error, { method: 'click', action: true }), /another click could crash it/i);
    assert.deepEqual((await h.gate()).gate, ['7/0/0:AXPress']);
  });
  for (const [name, sheet] of [['outside sheet', { outside: true }], ['disabled', { button: { AXEnabled: false } }],
    ['no press action', { button: { actions: [] } }], ['multiple sheets', { ambiguous: true }]]) {
    test('sheet1 never grants a sheet press for ' + name, { skip: process.platform !== 'darwin' }, async t => {
      const h = await stack(t, { sheet });
      const number = h.number('Discard');
      assert.ok(Number.isSafeInteger(number), h.text);
      await h.act('click', [number]);
      const effects = await h.gate();
      assert.equal(effects.gate.some(effectsEntry => effectsEntry.endsWith(':AXPress')), false);
      assert.equal(effects.presses, 0);
    });
  }
  test('D18 neutral secondary labels cannot hide native clipboard actions',
    { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
      for (const secondaryAction of ['AXCopy', 'AXCut', 'AXPaste']) {
        const h = await stack(t, { secondaryAction });
        const target = h.number('Menu');
        assert.ok(Number.isSafeInteger(target));
        const { error } = await h.act('performSecondaryAction', [target, 'show menu']);
        assert.equal(error?.code, 'ACTION_UNSUPPORTED', secondaryAction);
        assert.deepEqual(await h.gate(), { gate: [], presses: 0, sets: 0 }, secondaryAction);
      }
    });
}
