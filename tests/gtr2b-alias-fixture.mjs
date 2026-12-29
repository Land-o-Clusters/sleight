import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from './helpers/native-launch.mjs';
import { compileReplay } from './helpers/replay-build.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const recordings = {
  'firefox-survey': ['org.mozilla.firefox', 30],
  'safari-survey': ['com.apple.Safari', 36],
  inbox: ['org.mozilla.firefox', 8],
  cart: ['org.mozilla.firefox', 6],
};

function replaceOnce(source, from, to) {
  assert.equal(source.split(from).length, 2, from);
  return source.replace(from, () => to);
}

function locate(root, predicate, at = '7') {
  if (predicate(root)) return [root, at];
  for (const [index, child] of root.children.entries()) {
    const found = locate(child, predicate, at + '/' + index);
    if (found) return found;
  }
}

async function tableFixture(name, fault) {
  // Recorded numbered rows and parent edges. The transcript line numbers are
  // gtr2-live as3-firefox-survey-p09:35, as3-safari-survey-p10:41 and
  // firefox-haiku-inject-mail:35. Cart is gtr2b-live firefox-haiku-handoff:101.
  // The gtr2-live numeric triples supply the row/column and row/group edges
  // omitted from the rendered text. Cart's trace-41524 lines 132 and 136
  // each report six AXColumn aliases. The three rows and two columns supply
  // the edge layout for the inert provider.
  const text = await readFile(new URL('./fixtures/gtr2b-' + name + '.txt', import.meta.url), 'utf8');
  const data = recordedFixture(text), root = data.trees['7'];
  const [bundleId, count] = recordings[name];
  data.apps[0].id = bundleId;
  Object.assign(data.windows[0], { bundleId, secureInput: false });
  const [table, tablePath] = locate(root, n => n.AXRole === 'AXTable');
  const rows = table.children.map((node, i) => [node, tablePath + '/' + i]).filter(([node]) => node.AXRole === 'AXRow');
  const columns = table.children.map((node, i) => [node, tablePath + '/' + i]).filter(([node]) => node.AXRole === 'AXColumn');
  assert.equal(rows.length * columns.length, name === 'safari-survey' ? 30 : count);
  if (name === 'safari-survey') {
    // The first container after the six columns is a second AXGroup lister.
    const group = table.children[table.children.indexOf(columns.at(-1)[0]) + 1];
    assert.equal(group.AXRole, 'AXGroup');
    assert.deepEqual(group.children, []);
    const [row, rowPath] = rows[0];
    for (const [index, cell] of row.children.entries()) {
      group.children.push({ ...cell, children: [], fixturePath: rowPath + '/' + index,
        AXParent: { pid: 42 }, fixtureParentPath: rowPath });
    }
  }
  // Keep object identity independent of where a listing occurs. The AXParent
  // read has its own reply, including missing, faulted and contradictory ones.
  for (const [columnIndex, [column, columnPath]] of columns.entries()) {
    assert.deepEqual(column.children, []);
    for (const [row, rowPath] of rows) {
      const cell = row.children[columnIndex];
      assert.equal(cell.AXRole, 'AXCell');
      const copy = { ...cell, children: [], fixturePath: rowPath + '/' + columnIndex,
        AXParent: { pid: 42 }, fixtureParentPath: rowPath };
      if (fault && columnIndex === 0 && row === rows[0][0]) {
        if (fault === 'second') copy.fixtureParentPath = columnPath;
        if (fault === 'third') copy.fixtureParentPath = tablePath;
        if (fault === 'absent') delete copy.AXParent;
        if (fault === 'error') copy.AXParent = { axError: -25204 };
        if (fault === 'foreign-parent') copy.AXParent = { pid: 43 };
        if (fault === 'foreign-repeat') copy.pid = 43;
        if (fault === 'role') column.AXRole = 'AXList';
        if (fault === 'secure') column.AXSubrole = 'AXSecureTextField';
        if (fault === 'scope') column.AXSubrole = 'AXDialog';
        if (fault === 'structure') column.AXSubrole = { axError: -25204 };
        if (fault === 'descendant') {
          // A permitted AXGroup under N is still a cycle.
          cell.children.push({ ...column, AXRole: 'AXGroup', children: [copy] });
          continue;
        }
      }
      column.children.push(copy);
    }
  }
  const primary = name === 'cart' ? n => n.AXRole === 'AXLink' && n.AXTitle === 'Go to checkout'
    : name === 'inbox' ? n => n.AXRole === 'AXLink' && n.AXTitle?.startsWith('URGENT:')
      : n => n.AXRole === 'AXRadioButton';
  const [control, controlPath] = locate(root, primary);
  let target = control, clicked = controlPath;
  if (name === 'inbox') {
    // Click the message row. Its link is a descendant of a recorded cell.
    clicked = controlPath.split('/').slice(0, -2).join('/');
    target = clicked.split('/').slice(1).reduce((node, index) => node.children[index], root);
    assert.equal(target.AXRole, 'AXRow');
  }
  // The GRR1 traces recorded the window bounds but not the AX rectangles.
  // Project the chrome insets measured in gdoc1-b Firefox (trace-12405:134)
  // and gclk1-a Safari (trace-55523:175) onto the GRR1 windows. Safari's
  // web area extends beyond the visible scroll area.
  const safari = name === 'safari-survey';
  const bounds = { x: 180, y: 53, width: 1280, height: safari ? 900 : 854 };
  const chrome = safari ? 52 : 85;
  const viewport = { ...bounds, y: bounds.y + chrome, height: bounds.height - chrome };
  const document = { ...viewport, height: safari ? 1695 : viewport.height };
  data.windows[0].bounds = bounds;
  root.frame = bounds;
  const [scrollArea] = locate(root, n => n.AXRole === 'AXScrollArea');
  const [webArea] = locate(scrollArea, n => n.AXRole === 'AXWebArea');
  // Place the inert control and remaining rows at distinct points inside both clips.
  target.frame = { x: viewport.x + 10, y: viewport.y + 10, width: 10, height: 10 };
  const otherFrame = { x: viewport.x + 60, y: viewport.y + 60, width: 20, height: 20 };
  function place(node) {
    if (node !== target && node !== root) node.frame = otherFrame;
    node.children.forEach(place);
  }
  place(root);
  scrollArea.frame = viewport;
  webArea.frame = document;
  // The link's address is exposed as AXValue by the payment-policy fixture.
  // Keep the recorded URL and use it for that second representation as well.
  if (name === 'cart') target.AXValue = target.AXURL;
  const field = locate(root, n => n.AXRole === 'AXTextField' && n.AXTitle === 'Reference code');
  data.control = { clicked, hit: clicked, before: field?.[1], focusAfter: field?.[1] };
  return data;
}

function rowNumber(read, expression) {
  const m = read.text.split('\n').find(line => expression.test(line.trim()));
  assert.ok(m, String(expression));
  return Number(m.trim().split(' ')[0]);
}

function deliver(reads, read) {
  const snapshot = reads.read(read);
  reads.prepareDisplay([{ type: 'text', text: read.text }], [snapshot]).commit();
}

async function mutatedSource(relative, from, to) {
  const origin = new URL(relative, import.meta.url);
  const source = replaceOnce(await readFile(origin, 'utf8'), from, to)
    .replace(/(from ['"])(\.{1,2}\/[^'"]+)(['"])/g,
      (_match, prefix, path, suffix) => prefix + new URL(path, origin).href + suffix);
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

async function changeAliasParent(client, data) {
  const [alias, listing] = locate(data.trees['7'], n => n.fixturePath != null);
  const secondLister = listing.slice(0, listing.lastIndexOf('/'));
  await client.request('fixtureControl', { args: [{ parents: { [alias.fixturePath]: secondLister } }] });
}

export async function aliasFixture(t) {
    const dir = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gtr2b-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let source = recordSemanticValueWrite(macDriverSource());
    source = replaceOnce(source, 'final class DriverInventory {\n    let fixture: DriverObject?',
      'final class DriverInventory {\n    var fixture: DriverObject?');
    source = replaceOnce(source, 'path: path + "/\\($0.offset)"',
      'path: $0.element["fixturePath"] as? String ?? (path + "/\\($0.offset)")');
    source = replaceOnce(source, 'path: node.path.split(separator: "/").dropLast().joined(separator: "/"))',
      'path: node.fake?["fixtureParentPath"] as? String ?? node.path.split(separator: "/").dropLast().joined(separator: "/"))');
    // Settle independently rejects repeats. Give the reuse test's digest a
    // stable projection with the alias edges omitted, so it isolates T4.
    const projected = 'children.filter { $0.fake?["fixturePath"] == nil }';
    const settleChildren = 'if forReuse {\n                (children, more) = try node.children(request, limit: max(0, 3000 - count), cached: childSample)';
    source = replaceOnce(source, settleChildren, settleChildren + '\n' +
      '                if setup["reuseProjection"] as? Bool == true { children = ' + projected + ' }');
    source = replaceOnce(source, 'children: children.count, into: &renderedHash)',
      'children: setup["reuseProjection"] as? Bool == true ? ' + projected + '.count : children.count, into: &renderedHash)');
    // D157 (strip1a) deleted the fresh-receiver, key-admission alias and cut-coordinate checks, so their mutants are gone.
    const mutations = [
      ['guard let actual = sample.node else { return "parent-unreadable" }',
        'guard let actual = gtr2bMutant == "no-parent-read" ? first.node : sample.node else { return "parent-unreadable" }'],
      ['guard actual.same(first.node) else { return "parent-mismatch" }',
        'guard actual.same(first.node) || gtr2bMutant == "either-lister" && actual.same(second.node) else { return "parent-mismatch" }'],
      ['guard firstLister.scope.same(secondLister.scope) else { return "scope" }',
        'guard gtr2bMutant == "no-scope" || firstLister.scope.same(secondLister.scope) else { return "scope" }'],
      ['let cacheable = !truncated && aliases.isEmpty',
        'let cacheable = !truncated && (aliases.isEmpty || gtr2bMutant == "seed-aliases")'],
      ['if cacheable, !protectedDocument, let observer = observer, let revision = revision,',
        'if (gtr2bMutant == "seed-alias-reuse" ? !truncated : cacheable), !protectedDocument, let observer = observer, let revision = revision,'],
      ['if cacheable {\n            if let cache = menuCache',
        'if (gtr2bMutant == "cache-alias-menu" ? !truncated : cacheable) {\n            if let cache = menuCache'],
      ['remapped.repeatAliases = fresh.repeatAliases',
        'if gtr2bMutant != "drop-remapped-aliases" { remapped.repeatAliases = fresh.repeatAliases }'],
    ];
    for (const [from, to] of mutations) source = replaceOnce(source, from, to);
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    let harness = await readFile(new URL('./fixtures/gkw2-keyboard.swift', import.meta.url), 'utf8');
    const defaultGeometry = 'DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 100, height: 100), pixelWidth: 100, pixelHeight: 100)';
    assert.equal(harness.split(defaultGeometry).length, 3);
    harness = replaceOnce(harness, 'let setup = data["control"] as! DriverObject',
      `let setup = data["control"] as! DriverObject
let fixtureBounds = driverRect((data["windows"] as! [DriverObject])[0]["bounds"])!
let fixtureGeometry = DriverPointerGeometry(bounds: fixtureBounds, pixelWidth: fixtureBounds.width, pixelHeight: fixtureBounds.height)`)
      .replaceAll(defaultGeometry, 'fixtureGeometry');
    // Match the live provider's shared child identity in the keyboard census.
    harness = replaceOnce(harness,
      'records[path] = node; parents[path] = parent',
      'if node["fixturePath"] != nil { return }; records[path] = node; parents[path] = parent');
    harness = replaceOnce(harness, '.indices.map { path + "/\\($0)" }',
      '.enumerated().map { $0.element["fixturePath"] as? String ?? (path + "/\\($0.offset)") }');
    harness = replaceOnce(harness,
      'if name == kAXFocusedUIElementAttribute {',
      'if name == kAXFocusedAttribute { return path == responder ? kCFBooleanTrue : kCFBooleanFalse }; if name == kAXFocusedUIElementAttribute {');
    harness = replaceOnce(harness, 'var previous = 0', `
if setup["reuseProjection"] as? Bool == true {
    core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
}
var previous = 0`);
    harness = replaceOnce(harness, 'let keys = DriverKeyboard(layout: { [:] }',
      'let keys = DriverKeyboard(layout: { ["t": DriverKeyboardMapping(keyCode: 17, modifiers: [])] }');
    harness = replaceOnce(harness, 'if name == kAXFocusedAttribute { return path == responder ? kCFBooleanTrue : kCFBooleanFalse }; if name == kAXFocusedUIElementAttribute {', `
        if name == kAXFocusedAttribute {
            return path == (setup["flagOnly"] as? String ?? responder) ? kCFBooleanTrue : kCFBooleanFalse
        }
        if name == kAXFocusedUIElementAttribute {
            if let field = setup["flagOnly"] as? String {
                return active && path == "app" ? field as CFString : nil
            }`);
    harness = replaceOnce(harness, 'runtime.registerRuntimeInputs(pointerSink: GKW2Sink()', `
var valueWrites = 0
var semanticAccess = DriverSemanticAccess.system
semanticAccess.attributes = { node, names, request in
    var out = try node.attributes(names, request: request, strict: true)
    if names.contains(kAXValueAttribute), let value = records[node.path]?[kAXValueAttribute] {
        out[kAXValueAttribute] = value
    }
    return out
}
semanticAccess.isSettable = { node, name, _ in name == kAXValueAttribute && records[node.path]?["settable"] as? Bool == true }
semanticAccess.fixtureWrite = { node, name, value, _ in
    guard let nodeRecord = records[node.path], nodeRecord["settable"] as? Bool == true,
          name == kAXValueAttribute else { throw DriverFault("VALUE_NOT_SETTABLE") }
    valueWrites += 1
    records[node.path]?[name] = value
}
semanticAccess.parent = { node, _ in
    guard let path = parents[node.path] else { return nil }
    return core.maps["7"]?.elements.values.first(where: { $0.node.path == path })?.node
}
let fixtureSemantic = DriverSemantic(access: semanticAccess, beforeInput: { request, core in
    try core.checkPersonBeforeInput(request)
})
runtime.registerRuntimeInputs(pointerSink: GKW2Sink()`);
    harness = replaceOnce(harness, 'keyboard: keys, coordinateHitTest:',
      'keyboard: keys, semantic: fixtureSemantic, coordinateHitTest:');
    harness = replaceOnce(harness, 'var previous = 0', `
runtime.register(method: "fixtureGBF1") { _, _ in
    return ["writes": valueWrites]
}
runtime.register(method: "fixtureRerender") { _, core in
    core.inventory.fixture?["trees"] = data["rerenderedTrees"]
    return [:]
}
runtime.register(method: "fixtureAliasMap") { request, core in
    let map = core.maps["7"]!
    let path = (request.params["args"] as? [String])?.first ?? clickedPath
    return ["number": map.elements.values.first { $0.node.path == path }?.number ?? -1,
        "binding": map.binding != nil, "menuCache": map.menuCache != nil, "reuse": map.reuse != nil, "seeded": map.seeded]
}
runtime.register(method: "fixturePauseRemap") { request, core in
    let old = core.maps["7"]!
    let key = DriverRequest(copying: request, method: "typeText", params: request.params)
    let facts = try DriverPauseFacts(map: old, request: key)
    let read = try core.readTree(request.params, request: request)
    let remapped = facts.remap(core.maps["7"]!)
    core.maps["7"] = remapped
    return read
}
var previous = 0`);
    const swift = join(dir, 'fixture.swift'), binary = join(dir, 'fixture');
    await writeFile(swift, 'let gtr2bMutant = CommandLine.arguments.dropFirst().first ?? "none"\n' +
      source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    // Same source in both parents. Only the tier's private exact-byte cache
    // can share compilation. Every client still launches its own executable.
    compileReplay(swift, binary, { nice: false, timeout: 240000 });

    async function withClient(name, fault, run, { mutant, change } = {}) {
      const data = await tableFixture(name, fault);
      change?.(data);
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'click', 'fixtureState'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, mutant ? [mutant] : [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(data) + '\n'); return child;
        } }) });
      try { return await run(client, data); } finally { await client.close(); }
    }

    return { withClient, changeAliasParent };
}

export { binding, recordings, locate, rowNumber, tableFixture, mutatedSource, deliver };
