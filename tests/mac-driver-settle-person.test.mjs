import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { calculatorTree, excelTree, recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
test('recorded fixture tree geometry census reports synthetic frames as diagnostics', t => {
  let trees = 0, nodes = 0, frameless = 0;
  for (const [name, text] of [['Calculator', calculatorTree], ['Excel', excelTree]]) {
    let count = 0, missing = 0;
    const visit = node => {
      count++;
      if (!node.frame) missing++;
      for (const child of node.children ?? []) visit(child);
    };
    for (const root of Object.values(recordedFixture(text).trees)) { trees++; visit(root); }
    t.diagnostic(`${name}: nodes=${count}, frameless=${missing}; recordedFixture supplies synthetic geometry`);
    nodes += count; frameless += missing;
  }
  t.diagnostic(`recorded trees=${trees}, nodes=${nodes}, frameless=${frameless}; live prevalence is unmeasured`);
});

async function run(command, args, input, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
    child.stdin.end(typeof input === 'function' ? input() : input);
  });
}

test('RT26 settle and person rules with fake providers only', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  assert.ok(existsSync(new URL('DriverSettle.swift', native)), 'RT26 settle implementation is missing');
  assert.ok(existsSync(new URL('DriverPerson.swift', native)), 'RT26 person implementation is missing');
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-rt26-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'rules.swift'), binary = join(root, 'rules');
  const installed = macDriverSource();
  const composed = process.env.GL1_NATIVE_MUTANT === 'disabled'
    ? installed.replace('let driverInputGateEnabled = true', 'let driverInputGateEnabled = false') : installed;
  const entry = composed.indexOf('// Source: DriverMain.swift\n');
  assert.ok(entry > 0);
  // Compile the real entry point too. It runs only with an in-memory fixture;
  // the default mode below executes the fake-provider rules.
  const fixtureMode = '\nif CommandLine.arguments.dropFirst().first == "--fixture" { driverMain() }\n';
  // Mutate only the in-memory tree after the before-action read. No event sink.
  const fixtureAction = `
    // strip2 F6: an unserviced frontmost sample is unknown scope, never a fault.
    runtime.register(method: "fixturePointerTimeout") { _, _ in
      let pid = try DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: { _ in }, read: { 321 })
      return ["frontmost": pid.map { $0 as Any } ?? NSNull()]
    }
    var keyboardTimeouts = 0
    let keyboard = DriverKeyboard(layout: { [:] }, makeEvent: { _ in { _ in } }, ladder: { "flags-changed" }, pause: {}, beforeInput: { _, _ in
      if try DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: { _ in }, read: { 321 }) == nil { keyboardTimeouts += 1 }
    })
    keyboard.register(in: runtime, fault: { failure in
      var error = DriverFault(failure.code, unhealthy: failure.unhealthy)
      error.disposition = failure.json; return error
    })
    runtime.register(method: "fixturePersonTimeout") { _, _ in
      let pid = try DriverPersonProviders.frontmostPID(isMainThread: false, enqueue: { _ in }, read: { 321 })
      return ["frontmost": pid.map { $0 as Any } ?? NSNull()]
    }
    if let trees = core.inventory.fixture?["trees"] as? NSMutableDictionary {
      runtime.register(method: "fixtureChange") { _, _ in
        let changed = NSMutableDictionary(dictionary: trees["42"] as! DriverObject)
        changed["AXTitle"] = "after"; trees["42"] = changed
        return [:]
      }
    }
  `;
  // Count limits and the 40 ms deadline have separate controls. Keep the real
  // deadline for every case except the dense node-count boundary fixture.
  const walkBudget = 'let slice = actionDeadline == nil ? 0.04 : 0.12';
  assert.equal(composed.split(walkBudget).length, 2, 'digest budget fixture anchor');
  const frameEntry = 'func frame(_ request: DriverRequest, cached: DriverObject? = nil, sample: DriverAXStatusSample? = nil,\n' +
    '               before deadline: Double? = nil) throws -> CGRect {';
  assert.equal(composed.split(frameEntry).length, 2, 'frame fault fixture anchor must match once');
  let fixtureSource = composed.replace('struct DriverSettleTree {',
    'var fixtureDigestBudget = 0.04\nstruct DriverSettleTree {')
    .replace(walkBudget, 'let slice = actionDeadline == nil ? fixtureDigestBudget : 0.12')
    .replace('if let forbidden = fake["forbidReads"]',
    'if names.contains("AXHidden"), let code = fake["digestFault"] as? String { throw DriverFault(code) }\n            if let forbidden = fake["forbidReads"]')
    .replace(frameEntry, frameEntry + '\n        if let delay = fake?["frameDelayMs"] as? Int { Thread.sleep(forTimeInterval: Double(delay) / 1000); try timeout(request) }\n        if let code = fake?["frameFault"] as? String { throw DriverFault(code) }')
    .replace('let children = fake["children"] as? [DriverObject] ?? []',
      'if let delay = fake["digestChildrenDelayMs"] as? Int { Thread.sleep(forTimeInterval: Double(delay) / 1000) }\n            let children = fake["children"] as? [DriverObject] ?? []')
    .replace('var methods: [String]', 'func fixtureInvoke(_ request: DriverRequest) throws -> DriverObject { try handlers[request.method]!(request, core) }\n    var methods: [String]')
    .replace('let core = DriverCore(fixture: fixture), runtime =',
    'if let trees = fixture?["trees"] as? DriverObject { fixture?["trees"] = NSMutableDictionary(dictionary: trees) }\n    let core = DriverCore(fixture: fixture), runtime =')
    .replace('runtime.install(driverRegistrars)', 'runtime.install(driverRegistrars)\n' + fixtureAction);
  // Like gtr2b, let two fixture edges name one proxy while AXParent
  // independently identifies (or contradicts) its owning row.
  for (const [from, to] of [
    ['path: path + "/\\($0.offset)"', 'path: $0.element["fixturePath"] as? String ?? (path + "/\\($0.offset)")'],
    ['path: node.path.split(separator: "/").dropLast().joined(separator: "/"))',
      'path: node.fake?["fixtureParentPath"] as? String ?? node.path.split(separator: "/").dropLast().joined(separator: "/"))'],
  ]) {
    assert.equal(fixtureSource.split(from).length, 2, from);
    fixtureSource = fixtureSource.replace(from, to);
  }
  if (process.env.RT26_BOUNDARY_MUTANT === 'nodes') {
    assert.ok(fixtureSource.includes('guard count < 3000, depth <= 64'));
    assert.equal(fixtureSource.split('limit: max(0, 3000 - count)').length - 1, 2);
    fixtureSource = fixtureSource.replace('guard count < 3000, depth <= 64', 'guard count < 3001, depth <= 64')
      .replaceAll('limit: max(0, 3000 - count)', 'limit: max(0, 3001 - count)');
  }
  if (process.env.GDL1_SETTLE_MUTANT === 'fixed-wait') {
    const anchor = 'if options.actionObservation {';
    assert.equal(fixtureSource.split(anchor).length, 2);
    fixtureSource = fixtureSource.replace(anchor, anchor + '\n            try p.wait(1500)');
  }
  // gsettle1: each broken navigation early end must fail a GSETTLE1 case.
  const gsettle1Mutants = {
    off: ['return result("navigation-ready", true, basis: "navigation-ready", stillChanging: true)', '_ = hold'],
    'one-sample': ['sampleBegan - hold.ended >= options.quietMs,', 'true,'],
    'no-span': ['sampleBegan - hold.ended >= options.quietMs,', 'sampleBegan >= hold.ended,'],
    'no-content': ['tree.webContentNodes > 0 {', 'true {'],
    'not-ready': ['!options.waitForWindow && ready && sameDocument', '!options.waitForWindow && complete && sameDocument'],
    'quiet-too': ['hold.changed || signal.sample() != hold.revision {', 'true {'],
    'any-window': ['if browserWindow && !options.waitForWindow && ready', 'if !options.waitForWindow && ready'],
    'no-navigation': ['startingDocument != nil && document != startingDocument && tree.webContentNodes > 0', 'tree.webContentNodes > 0'],
  };
  const gsettle2Mutants = {
    'hidden-content': [['else if !hidden && visible, let frame = frame,', 'else if visible, let frame = frame,']],
    'zero-frame-content': [['else if !hidden && visible, let frame = frame, let area = contentFrame, !area.intersection(frame).isEmpty {',
      'else if !hidden && contentFrame != nil {']],
    'scrollbar-content': [['if role == "AXScrollBar" && !includeScroll { return }',
      'if role == "AXScrollBar", contentFrame != nil, !hidden { webContentNodes += 1 }\n            if role == "AXScrollBar" && !includeScroll { return }']],
    'other-area-content': [
      ['if webArea && !inheritedWeb && visible,', 'if webArea && visible,'],
      ['if webAreaNode?.same(node) == true, webDocument != nil,', 'if webDocument != nil,'],
      ['webContentNodes: visibleTopWebAreas == 1 ? webContentNodes : 0', 'webContentNodes: webContentNodes'],
    ],
    'blank-destination': [['driverSettleDocumentURL(attributes[kAXURLAttribute])?.prefix(while: { $0 != "?" }).lowercased() != "about:blank" {', 'true {']],
    'fragment-navigation': [['let document = url.prefix { $0 != "#" }', 'let document = url[...]']],
    'bounce': [['document != startingDocument && tree.webContentNodes', 'loadingWebArea && tree.webContentNodes']],
    'walks-without-gap': [['sampleBegan - hold.ended >= options.quietMs,', 'sampleBegan >= hold.ended,']],
    'miss-popover': [['ready && sameDocument && !navigated && !tree.hasPopover', 'ready && sameDocument && !navigated']],
  };
  // wt1: each mutant puts back one way a table page stayed unfinished.
  const cartMutants = {
    'strict-repeat': ['if actionWalk && node.pid() == rootPID { feed("repeat"); return }', '_ = actionWalk'],
    owner: ['if actionWalk && node.pid() == rootPID {', 'if actionWalk {'],
    'walk-columns': ['if actionWalk && inTable,', 'if false,'],
    late: ['if now >= began + (extended ? max(options.capMs, extensionCapMs) : options.capMs) {', 'if false {'],
  };
  for (const [selected, mutants] of [[process.env.GSETTLE1_MUTANT, gsettle1Mutants], [process.env.GSETTLE2_MUTANT, gsettle2Mutants],
    [process.env.GDEC_CART_MUTANT, cartMutants]]) {
    if (!selected) continue;
    const mutations = mutants[selected];
    assert.ok(mutations, `unknown settle mutant: ${selected}`);
    for (const [before, after] of typeof mutations[0] === 'string' ? [mutations] : mutations) {
      assert.equal(fixtureSource.split(before).length, 2, `${selected} mutant anchor`);
      fixtureSource = fixtureSource.replace(before, after);
    }
  }
  // Run the shipping sample closure against inert sensors, including the full
  // key/button loops. Neither the tap installer nor a desktop API may run.
  const sampler = fixtureSource.split('static var system: DriverPersonProviders {')[1].split('}, heldModifiers:')[0]
    .replace('DriverInputWitness.listening()', 'sensors.witness')
    .replace('_ = DriverActivationHistory.shared', '')
    .replaceAll('CGEventSource.', 'sensors.')
    .replaceAll('DriverHIDOnsets.counters(', 'sensors.counters(')
    .replaceAll('DriverHIDOnsets.ages()', 'sensors.ages()')
    .replace('CGEvent(source: nil)?.location', 'nil');
  assert.doesNotMatch(sampler, /CGEventSource|CGEvent\(|\.listening\(|DriverActivationHistory/);
  const held = await readFile(new URL('./fixtures/person-held.swift', import.meta.url), 'utf8');
  await writeFile(source, fixtureSource.replace(/\ndriverMain\(\)\s*$/, '\n') + fixtureMode +
    held.replace('// SYSTEM SAMPLE', sampler) + '\n' +
    await readFile(new URL('./fixtures/mac-driver-settle-person.swift', import.meta.url), 'utf8') + '\n' +
    await readFile(new URL('./fixtures/live1.swift', import.meta.url), 'utf8'));
  const build = await run('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), source, '-o', binary]);
  assert.equal(build.code, 0, build.stderr);
  t.diagnostic(`swiftc exit=${build.code}, binaryBytes=${(await stat(binary)).size}`);
  const result = await run('/usr/bin/nice', ['-n', '20', binary]);
  assert.equal(result.code, 0, result.stderr);
  for (const line of result.stderr.split('\n').filter(Boolean)) {
    const record = refusalDiagnostic(line);
    // GPX2: a watch that sees held input traces its evidence once.
    assert.ok(['browser-input-window', 'person-evidence'].includes(record?.event), line);
    assert.deepEqual(record, JSON.parse(line));
  }
  const rows = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.ok(rows.length >= 40, `expected rules and timeout coverage, got ${rows.length}`);
  for (const row of rows) await t.test(row.name, () => assert.equal(row.pass, true, JSON.stringify(row)));
  const frame = { x: 0, y: 0, width: 100, height: 100 };
  const binding = { windowId: '42', processStart: 'start' }, fixture = join(root, 'inventory.json');
  await writeFile(fixture, JSON.stringify({
    apps: [{ id: 'test.settle', name: 'Fixture', pid: 321, processStart: 'start' }],
    windows: ['42', '43'].map(windowId => ({ ...binding, windowId, pid: 321, bounds: frame, onScreen: true, layer: 0, hidden: false })),
    trees: Object.fromEntries(['42', '43'].map(id => [id, { AXRole: 'AXWindow', AXMain: true,
      AXMinimized: false, AXFullScreen: false, pid: 321, frame, children: [] }])),
  }));
  const nonce = 'a'.repeat(64);
  const calls = [['ping', {}], ['personState', binding], ['getAXState', binding],
    ['settle', { ...binding, afterReadId: 1, waitForWindow: true, capMs: 20 }],
    ['settle', { ...binding, waitForWindow: true }],
    ['settle', { ...binding, afterReadId: 999 }],
    ['settle', { ...binding, includeScroll: 1 }], ['getAXState', binding], ['getAXState', binding],
    ['fixtureChange', {}], ['settle', { ...binding, afterReadId: 3 }],
    ['fixturePersonTimeout', {}], ['ping', {}], ['getAXState', binding], ['fixturePointerTimeout', {}],
    ['pressKey', { ...binding, readId: 4, args: ['Return'], read: 'none' }],
    ['getAXState', { ...binding, liveWaitMs: 1 }], ['getAXState', binding]];
  const lines = () => calls.map(([method, params], i) => JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin',
    nonce, id: i + 1, method, params, deadline: Date.now() + 5000 }) + (i === 16 ? '\n' +
      JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, control: 'live-end' }) : '')).join('\n') + '\n';
  const protocol = await run('/usr/bin/nice', ['-n', '20', binary, '--fixture', fixture], lines,
    { ...process.env, SLEIGHT_DRIVER_NONCE: nonce });
  assert.equal(protocol.code, 0, protocol.stderr);
  // Observer fallback is caught inside settle and does not refuse the reply.
  // strip2 F6: the keyboard call after the frontmost timeout now sends, and its numeric input diagnostic goes to stderr.
  assert.deepEqual(protocol.stderr.split('\n').filter(line => line && !/^\{"[^"]+":/.test(line)), []);
  const replies = protocol.stdout.trim().split('\n').map(line => JSON.parse(line));
  await t.test('live1 wire fallback walks and cell release consumes no request or read id', () => {
    assert.equal(replies[0].result.liveObservation, true);
    assert.equal(replies.length, calls.length);
    assert.equal(replies[16].result.readId, 5);
    assert.equal(replies[17].result.readId, 6);
  });
  await t.test('installed registrar advertises settle, person state and pointer input', () => {
    assert.ok(replies[0].result.methods.includes('settle'));
    assert.ok(replies[0].result.methods.includes('personState'));
    assert.ok(replies[0].result.methods.includes('click'));
  });
  await t.test('fixture person state returns a token without host sampling', () => {
    assert.equal(replies[1].result.personTookOver, false); assert.equal(typeof replies[1].result.token, 'string');
  });
  await t.test('existing secondary window cannot satisfy primary wait through real stdin', () => {
    assert.equal(replies[3].result.settled, false); assert.equal(replies[3].result.reason, 'cap');
  });
  await t.test('primary wait needs a retained before-action read', () => assert.equal(replies[4].error.code, 'INVALID_PARAMS'));
  await t.test('stale read refuses settle', () => assert.equal(replies[5].error.code, 'STALE_READ'));
  await t.test('malformed scroll flag refuses before observation', () => assert.equal(replies[6].error.code, 'INVALID_PARAMS'));
  await t.test('settle digest polls preserve retained read numbering', () => {
    assert.equal(replies[2].result.readId, 1); assert.equal(replies[7].result.readId, 2);
  });
  await t.test('production settle sees a completed fixture action without a capture grant', () => {
    assert.equal(replies[10].ok, true, JSON.stringify(replies[10]));
    assert.equal(replies[10].result.reason, 'quiet');
    assert.equal(replies[10].result.digestComplete, true);
    assert.equal(replies[10].result.observer, false);
  });
  await t.test('consecutive idle reads skip settle without a capture grant', () => {
    assert.equal(replies[7].ok, true); assert.equal(replies[8].ok, true); assert.equal(replies[8].result.readId, 3);
  });
  await t.test('frontmost timeout is unknown scope, not a refusal, and keeps helper read maps (strip2 F6)', () => {
    for (const index of [11, 14]) {
      assert.equal(replies[index].ok, true, JSON.stringify(replies[index]));
      assert.equal(replies[index].result.frontmost, null);
    }
    assert.equal(replies[12].ok, true);
    assert.equal(replies[13].result.readId, 4);
  });
  await t.test('keyboard input with an unserviced frontmost sample is not a person refusal (strip2 F6)', () => {
    assert.notEqual(replies[15].error?.code, 'PERSON_TOOK_OVER', JSON.stringify(replies[15]));
    assert.notEqual(replies[15].error?.reason, 'input-source-unknown', JSON.stringify(replies[15]));
  });
});
