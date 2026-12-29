// Offline corpus replay. Recorded JavaScript is parsed as data and never executed.
import { readFile, readdir, writeFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { cachedSwiftc, stageConformanceSource } from '../bench/swift-cache.mjs';
import { reachableAdmission, scoreboard as pairedScoreboard } from '../bench/release-ab/v200/scoreboard.mjs';
import { macDriverSource, macDriverBuildInfo, validateMacDriverFixtureInvocation } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { macInputSurfaceChanged } from '../plugins/sleight/lib/mac-driver/surfaces.mjs';
import { engineSurface } from '../plugins/sleight/lib/mac-driver/engine-surface.mjs';
import { normalizeMacAction } from '../plugins/sleight/lib/repl/arguments.mjs';
import { elementLines, windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import registry from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };
import rules from './engine-conformance-ruled.json' with { type: 'json' };
import { recordedFixture, recordedAXFixture } from '../tests/fixtures/mac-driver-recorded-tree.mjs';
import { installNativeLaunchLimiter, spawn } from '../tests/helpers/native-launch.mjs';
import { applyRecordedDiff } from './replay-read-reuse.mjs';

const inputs = new Set(['click', 'doubleClick', 'rightClick', 'drag', 'hover', 'scroll', 'pressKey',
  'typeText', 'setValue', 'selectText', 'performSecondaryAction', 'paste']);
const readMethods = new Set(['getAXState', 'getAXStateAndScreenshot']);
const targeted = new Set([...inputs].filter(method => !['pressKey', 'typeText', 'paste'].includes(method)));
const groups = /^(?:as3-firefox|as3-safari|race-firefox|race-safari)(?:-|$)/;
const byName = (a, b) => a.name.localeCompare(b.name);
const fromJSONL = text => text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

function literal(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand))
    return -Number(node.operand.text);
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (ts.isObjectLiteralExpression(node)) {
    const pairs = node.properties.map(property => {
      if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)))
        throw Error('nonliteral property');
      return [property.name.text, literal(property.initializer)];
    });
    if (new Set(pairs.map(([key]) => key)).size !== pairs.length) throw Error('duplicate property');
    return Object.fromEntries(pairs);
  }
  throw Error('nonliteral argument');
}

export function parseRecordedCalls(code) {
  const source = ts.createSourceFile('cell.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      const method = name.text;
      if ((inputs.has(method) || readMethods.has(method)) && (ts.isIdentifier(expression) || ts.isParenthesizedExpression(expression))) {
        let args;
        let statement = node;
        while (statement.parent && (ts.isAwaitExpression(statement.parent) || ts.isVariableDeclaration(statement.parent) ||
          ts.isVariableDeclarationList(statement.parent) || ts.isVariableStatement(statement.parent) ||
          ts.isExpressionStatement(statement.parent))) statement = statement.parent;
        if (statement.parent === source && !source.parseDiagnostics.length) {
          try { args = node.arguments.map(literal); } catch { /* Count the unsupported form. */ }
        }
        calls.push({ method, args });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return calls;
}

export function updateTree(before, text) {
  const headers = [...text.matchAll(/^Window: .*, App: .+$/gm)];
  let tree = before;
  for (const [index, header] of headers.entries()) {
    const section = text.slice(header.index, headers[index + 1]?.index);
    if (!windowFromText(header[0])) continue;
    // A bare header can accompany a successful action without a fresh tree.
    if (/^sleight: lines changed since/m.test(section) || /^[+] \t*\d+ /m.test(section))
      tree = tree && applyRecordedDiff(tree, section);
    else if (/^0 standard window(?:[ ,]|$)/m.test(section))
      tree = /\b(?:tree|read) (?:was )?truncated\b/i.test(section) ? undefined : section;
  }
  if (!headers.length && /^[+-] \t*\d+ /m.test(text)) tree = tree && applyRecordedDiff(tree, text);
  return tree;
}

const resultText = value => typeof value === 'string' ? value :
  Array.isArray(value) ? value.filter(row => row.type === 'text').map(row => row.text).join('\n') : '';

export function recordedCells(events, task, { glide = false } = {}) {
  const pending = new Map(), cells = [];
  let tree, seenTree = false, position = 0;
  for (const event of events) {
    for (const row of event.message?.content ?? []) {
      if (row.type === 'tool_use' && /(?:^|__)js$/.test(row.name) && typeof row.input?.code === 'string')
        pending.set(row.id, row.input.code);
      if (row.type !== 'tool_result' || !pending.has(row.tool_use_id)) continue;
      const code = pending.get(row.tool_use_id), text = resultText(row.content);
      pending.delete(row.tool_use_id);
      const ledger = glide ? parseActionLedger(text) : [];
      cells.push({ task, position: ++position, code, tree, noTree: seenTree ? 'unreconstructed-diff' : 'no-earlier-full-tree',
        error: row.is_error === true, ledger });
      // A tool error can still include a full read the model saw. The error
      // cell itself remains excluded from the engine conformance population.
      tree = updateTree(tree, text);
      seenTree ||= tree !== undefined;
    }
  }
  return cells;
}

export function parseActionLedger(text) {
  const ledger = [];
  let unverified = false;
  for (const match of text.matchAll(/^(\d+) (\w+)\(([^\n]*?)\)(?: → [^\n]*?)? (sent-unverified|sent-verified|not-sent|unknown)\b[^\n]*/gm)) {
    const [, position, method, argument, delivery] = match;
    if (!inputs.has(method) || Number(position) !== ledger.length + 1) continue;
    const parsed = parseRecordedCalls('app.' + method + '(' + argument + ')')[0]?.args;
    const min = ['setValue', 'drag', 'selectText', 'performSecondaryAction'].includes(method) ? 2 : method === 'scroll' ? 3 : 1;
    const args = parsed?.length >= min ? parsed : undefined;
    ledger.push({ position: Number(position), method, args, delivery, followedUnverified: unverified });
    if (delivery === 'sent-unverified') unverified = true;
  }
  return ledger;
}

export async function cellsFromBank(root, glide, { side } = {}) {
  const cells = [];
  let runs = 0;
  const entries = (await readdir(root, { withFileTypes: true })).sort(byName);
  if (glide) {
    const summary = await readFile(join(root, 'summary.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const graded = summary === undefined ? undefined : new Set(JSON.parse(summary).rows
      .filter(row => (!side || row.side === side) && ['pass', 'glide-fail'].includes(row.class)).map(row => row.id));
    for (const { name } of entries.filter(entry => entry.isDirectory() &&
      !entry.name.includes('.stopped-') && (!graded || graded.has(entry.name)))) {
      const file = await readFile(join(root, name, 'transcript.jsonl'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (file !== undefined) {
        runs++;
        cells.push(...await withAXRecords(join(root, name), recordedCells(fromJSONL(file), name, { glide })));
      }
    }
  } else {
    for (const { name } of entries.filter(entry => entry.isDirectory() && groups.test(entry.name) && !entry.name.includes('.'))) {
      const results = JSON.parse(await readFile(join(root, name, 'results.json'), 'utf8'));
      for (const { task, outcome } of results) {
        if (outcome?.ok !== true) continue;
        const file = await readFile(join(root, name, task.name, 'events.jsonl'), 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (file !== undefined) {
          runs++;
          cells.push(...await withAXRecords(join(root, name, task.name), recordedCells(fromJSONL(file), name + '/' + task.name)));
        }
      }
    }
  }
  return { cells, runs };
}

async function withAXRecords(directory, cells) {
  const names = (await readdir(directory)).filter(name => /^ax-[0-9]+-[a-f0-9-]+\.jsonl$/i.test(name));
  if (!names.length) return cells;
  const byHash = new Map();
  for (const name of names) for (const read of fromJSONL(await readFile(join(directory, name), 'utf8'))) {
    if (read.truncated !== false) continue;
    const old = byHash.get(read.treeHash);
    if (old === undefined) byHash.set(read.treeHash, read);
    else if (old && JSON.stringify([old.windowId, old.pid, old.bounds, old.nodes]) !==
      JSON.stringify([read.windowId, read.pid, read.bounds, read.nodes])) byHash.set(read.treeHash, null);
  }
  for (const cell of cells) if (cell.tree)
    cell.ax = byHash.get(createHash('sha256').update(cell.tree.trim()).digest('hex'));
  return cells;
}

function fixtureFor(tree, ax) {
  if (!tree) return;
  const header = /^Window: .*, App: .+$/m.exec(tree)?.[0];
  const window = header && windowFromText(header);
  const elements = elementLines(tree);
  if (!window || !elements.has(0) || elements.size < 2) return;
  if (ax) return recordedAXFixture([ax], { text: tree, onNode: (node, number) => nodeNumbers.set(node, number) });
  const fixture = recordedFixture(tree.replaceAll(' HTML Content', ' web area'), { window, onNode: (node, number) => {
    nodeNumbers.set(node, number);
  } });
  fixture.windows[0].bundleId = fixture.apps[0].id;
  return fixture;
}

const nodeNumbers = new WeakMap();
function numberMap(fixture, nativeRows) {
  const id = fixture.windows[0].windowId;
  const byPath = new Map(nativeRows.map(row => [row.path, row.number]));
  const numbers = new Map();
  function walk(node, path) {
    if (!node) return;
    if (byPath.has(path)) numbers.set(nodeNumbers.get(node), byPath.get(path));
    node.children.forEach((child, index) => walk(child, path + '/' + index));
  }
  walk(fixture.trees[id], id);
  walk(fixture.menu, id + '/menu');
  return numbers;
}

async function fixtureDriver(directory, { recordDirectory, mutateSource } = {}) {
  if (process.platform !== 'darwin') throw Error('Native fixture replay requires macOS.');
  installNativeLaunchLimiter();
  let source = macDriverSource();
  const build = macDriverBuildInfo(source).build;
  const frameEntry = `func frame(_ request: DriverRequest, cached: DriverObject? = nil, sample: DriverAXStatusSample? = nil,
               before deadline: Double? = nil) throws -> CGRect {`;
  const runtimeCore = '    let core: DriverCore\n    let nonce: String';
  const substitutions = [
    // The build check allows this call only in an unchanged DriverInventory.swift, and a replay must never show a real app.
    ['        _ = hidden.unhide()\n', '        _ = hidden.isHidden\n'],
    [runtimeCore, '    var core: DriverCore\n    var conformanceFault: DriverFault?\n    let nonce: String'],
    ['    let inputReadIncarnation = UUID()', '    var inputReadIncarnation = UUID()'],
    ['    let incarnation = UUID().uuidString', '    var incarnation = UUID().uuidString'],
    ['} catch let fault as DriverFault { failure = fault }', '} catch let fault as DriverFault { failure = fault; conformanceFault = fault }'],
    // GCK-F sweep: the fixture's own control calls run outside the desktop session check, so a harness lock
    // refuses only the cell's input and the replay can still read the fault and load the next cell.
    ['if driverSessionExemptMethods.contains(request.operation) { return try run() }',
      'if driverSessionExemptMethods.contains(request.operation) || ["fixtureLoad", "fixtureFault", "fixtureSamples", "fixtureHarness", "fixtureHarnessArm", "fixtureHarnessMark"].contains(request.operation) { return try run() }'],
    ['    let core = DriverCore(fixture: fixture), runtime = DriverRuntime(core: core, nonce: nonce)',
      '    guard let fixture = fixture else { _exit(64) }; let core = conformanceCore(fixture), runtime = DriverRuntime(core: core, nonce: nonce)'],
    ['    runtime.install(driverRegistrars)', '    runtime.registerSettleAndPerson(); conformanceInputs(runtime)'],
    ['    private var polls = 0', '    var conformanceWindows: (() -> [DriverObject]?)?\n    var conformanceMenu: (() -> DriverObject?)?\n    private var polls = 0'],
    ['menu = (fixture["menu"] as? DriverObject).map', 'menu = (inventory.conformanceMenu?() ?? fixture["menu"] as? DriverObject).map'],
    ['let windows: Any = polls <=', 'let windows: Any = conformanceWindows?() ?? (polls <='],
    [': snapshot ?? (didLaunch ? fixture["windowsAfterLaunch"] ?? fixture["windows"] : fixture["windows"]) ?? []',
      ': snapshot ?? (didLaunch ? fixture["windowsAfterLaunch"] ?? fixture["windows"] : fixture["windows"]) ?? [])'],
    ['return try core.readDocumentTree(request.params, request: request)', 'return try core.readTree(request.params, request: request)'],
    // gsafe19 G19.4: the input ticket's probe reads the app's AX window list, which the harness's "dialog" event changes.
    ['            guard let candidates = fixture["axWindows"] as? [DriverObject] else {\n                if let bound { return [bound.root] }',
      '            guard let candidates = ConformanceHarness.shared.axWindows ?? fixture["axWindows"] as? [DriverObject] else {\n                if let bound { return [bound.root] }'],
    ['focused = probeFocusOverride ?? driverInteger(fixture["axFocusedWindow"])',
      'focused = ConformanceHarness.shared.axFocusedWindow ?? probeFocusOverride ?? driverInteger(fixture["axFocusedWindow"])'],
    ['guard let candidates = fixture["axWindows"] as? [DriverObject], candidates.indices.contains(index) else {',
      'guard let candidates = ConformanceHarness.shared.axWindows ?? fixture["axWindows"] as? [DriverObject], candidates.indices.contains(index) else {'],
    [frameEntry, frameEntry + '\n' +
      '        if let frame = ConformanceHarness.shared.revealedFrame(self) { try request.check(); return frame }'],
    ['var result = fake.filter { names.contains($0.key) }',
      'var result = fake.filter { names.contains($0.key) }\n' +
      '            let harness = ConformanceHarness.shared\n' +
      '            if names.contains(kAXFocusedAttribute), harness.dialogReceiver == path { result[kAXFocusedAttribute] = harness.dialogReceiverFocused }\n' +
      '            if names.contains(kAXFocusedAttribute), let focus = harness.treeFocus, focus.path == path { result[kAXFocusedAttribute] = focus.focused() }\n' +
      '            if let label = harness.clipboardLabel(self, names: names) { result[kAXTitleAttribute] = label }'],
  ];
  for (const [old, replacement] of substitutions) {
    if (source.split(old).length !== 2) throw Error('Fixture build anchor changed: ' + old.trim());
    source = source.replace(old, replacement);
  }
  if (mutateSource) source = mutateSource(source);
  const harness = await readFile(new URL('../tests/fixtures/engine-conformance/driver.swift', import.meta.url), 'utf8');
  // Only exact controls share a runner-owned main.swift. Each replay owns its
  // output and bootstrap, even when another worker compiled the same source.
  const main = stageConformanceSource(directory, source + '\n#sourceLocation()\n' + harness, mutateSource != null);
  const binary = join(directory, 'driver'), bootstrap = join(directory, 'fixture.json');
  await writeFile(bootstrap, '{}');
  const compilerArgs = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(directory, 'modules'), main, '-o', binary];
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', ...compilerArgs],
    { timeout: 300000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 262144 },
    { validateInvocation: validateMacDriverFixtureInvocation });
  if (compile.status !== 0) throw Error('Fixture compile failed: ' + (compile.stderr || compile.error));
  const driver = createMacDriverClient({ requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState',
    'inputGateState', 'personState', 'fixtureLoad', 'fixtureRows', 'fixtureFault', 'fixtureSamples', 'fixtureHarness'],
  diagnostics: () => {},
  prepare: async () => ({ status: 'ready', build, spawn: ({ nonce }) => spawn(binary, ['--fixture', bootstrap], {
    env: { PATH: '/usr/bin:/bin', TMPDIR: directory, SLEIGHT_DRIVER_NONCE: nonce,
      ...recordDirectory ? { SLEIGHT_GLIDE_RECORD_AX: recordDirectory } : {} },
    stdio: ['pipe', 'pipe', 'pipe'],
  }) }) });
  return { driver, build };
}

const kind = value => Array.isArray(value) ? 'point/array' : value !== null && typeof value === 'object'
  ? '{' + Object.keys(value).sort().join(',') + '}' : typeof value;
const count = (object, key) => { object[key] = (object[key] ?? 0) + 1; };

// Responder samples so far and whether any key went out, for control cells.
const fixtureSamples = async driver => {
  const { samples, keyPosted, keyDowns, returnPosts, sampledForeignRole } = await driver.request('fixtureSamples', {});
  return { samples, keyPosted, keyDowns, returnPosts, sampledForeignRole };
};

async function replayCell(driver, registrar, cell, fixture, calls, createSafety = createMacSafety) {
  // GCK-F: a cell may carry one harness event (the conformance harness in tests/fixtures).
  await driver.request('fixtureLoad', { args: [cell.harness ? { ...fixture, harness: cell.harness } : fixture] });
  const safety = createSafety({ driver, inputRegistrar: registrar,
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    diagnostics: () => {},
    ancestry: () => [{ pid: 999, path: '/fixture/host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  // A control cell can apply the relay's surface rule (relay.mjs beforeAction) to
  // the parent's real action record. Other cells keep the permissive policy.
  safety.setPolicy({ checkPause() {}, beforeAction: ({ args, personToken, before, text, ownMenuTitles }) => {
    if (cell.surfacePolicy && macInputSurfaceChanged(before, text, { ownMenuTitles }))
      throw Object.assign(Error('IDENTITY_CHANGED step=surface'), { code: 'IDENTITY_CHANGED', step: 'surface', parentSafety: true, delivery: 'not-sent', retry: 'safe',
        surfaceRows: text.split('\n').filter(line => /^\t*\d+ (?:menu|sheet|dialog|alert|popover|floating)/.test(line)), ownMenuTitles });
    return { args, personToken };
  } });
  const reads = createMacReadState(), rows = [];
  try {
    const window = fixture.windows[0];
    let { windowId, processStart } = window;
    let current;
    try { current = await safety.request('getApp', { selector: { windowId }, launch: false }); }
    catch (error) {
      if (cell.fixtureControl && error.code === 'FORBIDDEN_TARGET')
        return [{ method: calls[0].method, position: 1, refusal: { code: error.code } }];
      throw error;
    }
    const snapshot = reads.read(current);
    reads.endCell([{ type: 'text', text: current.text }], [snapshot]);
    if (cell.capture) await safety.request('getScreenshot', { windowId, processStart });
    const { rows: nativeRows } = await driver.request('fixtureRows', { windowId });
    const numbers = numberMap(fixture, nativeRows);
    const context = { cell: cell.position, observe: result => reads.read(result),
      beforeRequest: (method, params) => reads.resolveAction(method, params, context.cell), fullTree: params => reads.fullTree(params) };
    const elements = elementLines(cell.tree);
    if (cell.harness) await driver.request('fixtureHarnessArm', {});
    let blocked = false, retired = false;
    for (const [index, call] of calls.entries()) {
      const { method, args } = call, position = call.position ?? index + 1;
      if (index === cell.nextCellAfter) {
        safety.finishCell(context.cell);
        context.cell++;
      }
      const row = { method, position, argument: args?.map(kind).join(', ') ?? null };
      rows.push(row);
      if (blocked || !args) {
        row.skipped = blocked ? 'after-refusal-or-unknown' : 'unparsed-call';
        blocked = true;
        continue;
      }
      if (readMethods.has(method)) {
        // A recorded intermediate tree is unavailable. A read of this fixture
        // cannot stand in for it and grant the following input.
        row.skipped = 'intermediate-read';
        blocked = true;
        continue;
      }
      const mapped = [...args];
      const form = typeof args[1] === 'string' && typeof args[0] === 'number' && /^combo box(?:[ ,]|$)/.test(elements.get(args[0]) ?? '') ? 'combo box' : undefined;
      if (targeted.has(method)) {
        const indexes = method === 'drag' ? [0, 1] : [0];
        for (const i of indexes) if (typeof mapped[i] === 'number') mapped[i] = numbers.get(mapped[i]);
        if (indexes.some(i => typeof args[i] === 'number' && mapped[i] === undefined)) {
          row.skipped = 'unmapped-target'; blocked = true; continue;
        }
      }
      const started = performance.now();
      try {
        if (index === cell.refreshBefore) {
          const prior = current.readId;
          current = await safety.request('getAXState', { windowId, processStart }, context);
          const snapshot = reads.read(current);
          reads.endCell([{ type: 'text', text: current.text }], [snapshot]);
          const complete = current.truncated !== true && !current.incompleteSubtrees?.length;
          if (cell.fixtureControl && fixture.commandFixture?.treeFocus) {
            // Follow the actual receiver path in the new map. The same row
            // number can name a different field after a tab change.
            const { rows } = await driver.request('fixtureRows', { windowId });
            const receivers = rows.filter(entry => entry.path === fixture.commandFixture.receiverPath);
            const field = receivers.length === 1 && elementLines(current.text).get(receivers[0].number);
            row.refresh = {
              newer: Number.isSafeInteger(current.readId) && current.readId > prior, complete,
              sameWindow: current.window.windowId === windowId && current.window.processStart === processStart,
              focused: /^(?:combo box|text field) \([^)]*\bfocused\b/.test(field),
            };
          }
        }
        if (index === 1 && cell.acquireAfterCommand) {
          // Ordinary cell input may defer its window census. Ask the original
          // window for that observation before selecting the new window.
          if (!rows[0].receipt?.newWindows?.length) {
            const after = await safety.request('getAXState', { windowId, processStart }, context);
            const delivered = reads.read(after);
            reads.endCell([{ type: 'text', text: after.text }], [delivered]);
            row.windowNotice = { newWindows: after.newWindows, sinceLastAction: after.newWindowsSinceLastAction };
          }
          windowId = cell.acquireAfterCommand;
          current = await safety.request('getApp', { selector: { windowId }, launch: false }, context);
          row.acquiredWindow = current.window.windowId;
          processStart = current.window.processStart;
          reads.returnToCell(reads.read(current), context.cell);
        }
        if (cell.harness) await driver.request('fixtureHarnessMark', {});
        const normalized = normalizeMacAction(method, engineSurface(method, mapped, elements.get(args[0])));
        const result = await safety.request(normalized.method, { windowId, processStart, readId: current.readId, args: normalized.args }, context);
        row.actionMs = performance.now() - started;
        row.delivery = result.delivery ?? 'admitted';
        if (cell.harness) row.reason = result.reason;
        if (cell.fixtureControl) Object.assign(row, await fixtureSamples(driver));
        if (cell.fixtureControl) row.receipt = {
          requiresRead: result.requiresRead, retry: result.retry, reason: result.reason, personPaused: result.personPaused,
          surfaceChangedAfterKey: result.surfaceChangedAfterKey, charactersDelivered: result.charactersDelivered,
          keysDelivered: result.keysDelivered, newWindows: result.newWindows, note: result.note,
        };
        // "Not done" can include partial input, recorded in the delivery above.
        if (result.direct?.outcome === 'not-done') {
          row.notDone = result.direct.reason; row.candidates = result.direct.candidates?.length ?? 0;
          blocked = !cell.continueAfterNotDone;
        }
        if (result.direct?.rung) {
          row.rung = result.direct.rung; row.effect = result.direct.effect; row.mismatch = result.direct.mismatch === true;
          if (result.observation) row.observation = result.observationError ?? result.observation;
        }
        current = { ...current, ...result };
      } catch (error) {
        row.actionMs = performance.now() - started;
        if (error.unhealthy && !(cell.fixtureControl && error.code === cell.expectedUnhealthy)) throw error;
        retired = error.unhealthy === true;
        const native = retired ? {} : await driver.request('fixtureFault', {});
        const site = native.code === error.code && native.site > 0 ? native.site : null;
        row.refusal = { code: error.code ?? 'UNKNOWN', step: error.step ?? /\bstep=([\w-]+)/.exec(error.message)?.[1] ?? null,
          site, source: registry.sites[site] ?? null,
          ...error.menuRefusal ? { menuRefusal: error.menuRefusal } : {},
          ...error.surfaceRows ? { surfaceRows: error.surfaceRows, ownMenuTitles: error.ownMenuTitles } : {},
          ruling: rules.find(rule => rule.code === error.code && (!rule.method || rule.method === method) &&
            (!rule.form || rule.form === form))?.source ?? null };
        if (cell.fixtureControl && !retired) Object.assign(row, await fixtureSamples(driver));
        if (cell.fixtureControl && (retired || error.charactersDelivered !== undefined))
          row.receipt = { charactersDelivered: error.charactersDelivered, delivery: error.delivery, retry: error.retry };
        blocked = retired || !cell.fixtureControl || !cell.continueAfterRefusal;
      }
    }
    if (cell.harness && !retired) cell.harnessLog = await driver.request('fixtureHarness', {});
    return rows;
  } finally {
    // Keep the protocol client alive across cells while retiring parent leases.
    await safety.close();
  }
}

async function withFixtureDriver(run, { recordDirectory, mutateSource } = {}) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-conformance-'));
  let driver;
  try {
    const fixture = await fixtureDriver(directory, { recordDirectory, mutateSource });
    driver = fixture.driver;
    const registrar = await prepareMacInputRegistrar(driver, fixture.build);
    return await run(driver, registrar);
  } finally {
    await driver?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function replayCells(driver, registrar, cells, { glide = false, configureFixture, createSafety } = {}) {
  const summary = { cells: cells.length, replayed: 0, recordedAXCells: 0, skipped: {}, callsAdmitted: 0,
    timedActions: 0, maxActionMs: null, callsSkipped: {}, callsNotDone: {}, notDone: [], directRungs: {}, directMismatches: 0,
    refusals: [], ledger: [] };
  const rankings = new Map();
  for (const cell of cells) {
    let calls = parseRecordedCalls(cell.code);
    const actions = calls.filter(call => inputs.has(call.method));
    if (glide && actions.length === cell.ledger.length && actions.every((call, index) => call.method === cell.ledger[index].method))
      actions.forEach((call, index) => { call.position = index + 1; });
    else if (glide) calls = cell.ledger;
    const replayActions = calls.filter(call => inputs.has(call.method));
    let skipped = !glide && cell.error ? 'recorded-error' : !cell.tree ? cell.noTree ?? 'no-earlier-full-tree' : undefined;
    let fixture;
    if (!skipped) {
      try { fixture = fixtureFor(cell.tree, cell.ax); } catch { /* Count unusable tree separately. */ }
      if (!fixture) skipped = 'unusable-tree';
    }
    let rows = [];
    if (skipped) count(summary.skipped, skipped);
    else if (replayActions.length && !replayActions.some(call => call.args)) count(summary.skipped, 'unparsed-cell');
    else {
      if (replayActions.length) {
        configureFixture?.(fixture, cell);
        rows = await replayCell(driver, registrar, cell, fixture, calls, createSafety);
      }
      summary.replayed++;
      if (cell.ax) summary.recordedAXCells++;
    }
    cell.verdicts = rows;
    for (const row of rows) {
      if (Number.isFinite(row.actionMs)) {
        summary.timedActions++;
        summary.maxActionMs = Math.max(summary.maxActionMs ?? 0, row.actionMs);
      }
      if (row.skipped) count(summary.callsSkipped, row.skipped);
      // Count a partial send as admitted and keep its unfinished effect.
      else if (row.notDone) {
        if (row.delivery === 'sent-unverified') summary.callsAdmitted++;
        count(summary.callsNotDone, row.notDone);
        summary.notDone.push({ task: cell.task, cell: cell.position, method: row.method, argument: row.argument,
          position: row.position, reason: row.notDone, candidates: row.candidates });
      } else if (!row.refusal) {
        summary.callsAdmitted++;
        if (row.rung) count(summary.directRungs, row.rung);
        if (row.mismatch) summary.directMismatches++;
      } else {
        const key = JSON.stringify([row.method, row.argument, row.position, row.refusal]);
        const total = rankings.get(key) ?? { method: row.method, position: row.position, argument: row.argument,
          refusal: row.refusal, calls: 0, tasks: new Set() };
        total.calls++; total.tasks.add(cell.task.split('/').at(-1)); rankings.set(key, total);
      }
    }
    for (const entry of cell.ledger ?? []) {
      const replay = rows.find(row => row.position === entry.position && row.method === entry.method);
      summary.ledger.push({ task: cell.task, cell: cell.position, position: entry.position, method: entry.method,
        recorded: entry.delivery, followedUnverified: entry.followedUnverified,
        replay: replay?.refusal ?? replay?.delivery ?? replay?.skipped ?? skipped ?? 'unreconstructable' });
    }
  }
  summary.refusals = [...rankings.values()].map(({ tasks, ...row }) => ({ ...row, distinctTasks: tasks.size }));
  return summary;
}

export async function replayEngineCells(cells, options = {}) {
  return withFixtureDriver((driver, registrar) => replayCells(driver, registrar, cells, options), options);
}

export function conformanceVerdict(engine, glide) {
  const admission = reachableAdmission(engine);
  const unexplained = engine.refusals.reduce((total, row) => total + (row.refusal.ruling ? 0 : row.calls), 0);
  const unexplainedShare = admission.reachable ? unexplained / admission.reachable : null;
  const errors = [];
  if (unexplainedShare === null || unexplainedShare >= 0.02)
    errors.push('Engine replay requires fewer than 2% unexplained refusals.');
  for (const [name, replay] of [['Engine', engine], ['Glide', glide]]) {
    if (!replay.timedActions || !Number.isFinite(replay.maxActionMs) || replay.maxActionMs >= 80)
      errors.push(name + ' replay requires measured actions and a maximum action time under 80 ms.');
  }
  return { admission, unexplained, unexplainedShare, errors };
}

async function checkConformance(argv) {
  if (argv.length < 2 || argv.length > 3 || argv.some(arg => !arg || arg.startsWith('--')))
    throw Error('Usage: npm run check:conformance -- ENGINE_BANK CANARY_BANK [REPORT_JSON]');
  const [engineBank, canaryBank, output] = argv.map(path => resolve(path));
  const started = performance.now();
  const canary = JSON.parse(await readFile(join(canaryBank, 'summary.json'), 'utf8'));
  const { rows } = canary;
  if (!canary.canary || canary.stopped || canary.notRun !== 0 || !Array.isArray(rows) ||
      !rows.length || rows.length !== canary.planned)
    throw Error('A complete recorded paired canary is required.');
  const slots = new Map();
  for (const row of rows) {
    if (!['E', 'G'].includes(row.side) || row.skipped || row.excluded || typeof row.passed !== 'boolean')
      throw Error('The canary contains an ungraded trial.');
    const key = JSON.stringify([row.kind, row.task, row.round]);
    const sides = slots.get(key) ?? new Set();
    if (sides.has(row.side)) throw Error('The canary contains a duplicate trial.');
    sides.add(row.side);
    slots.set(key, sides);
  }
  if ([...slots.values()].some(sides => sides.size !== 2)) throw Error('The canary contains an unpaired trial.');
  const [engineInput, glideInput] = await Promise.all([
    cellsFromBank(engineBank, false),
    cellsFromBank(canaryBank, true, { side: 'G' }),
  ]);
  if (!engineInput.cells.length || !glideInput.cells.length) throw Error('Both banks must contain recorded cells.');
  if (glideInput.runs !== slots.size) throw Error('Each Glide canary trial must have a transcript.');
  const { engine, glide } = await withFixtureDriver(async (driver, registrar) => ({
    engine: await replayCells(driver, registrar, engineInput.cells),
    glide: await replayCells(driver, registrar, glideInput.cells, { glide: true }),
  }));
  const verdict = conformanceVerdict(engine, glide);
  const scoreboard = pairedScoreboard(rows, rows, verdict.admission.share);
  const durationMs = Math.round(performance.now() - started);
  const report = { engineBank, canaryBank, engineRuns: engineInput.runs, glideRuns: glideInput.runs,
    engine, glide, verdict, scoreboard, durationMs,
    evidence: 'Fixture replay uses inert input providers and recorded trees. The paired scoreboard uses archived trial results.' };
  const reportPath = output ?? join(tmpdir(), 'sleight-check-conformance.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ verdict, engineMaxActionMs: engine.maxActionMs, glideMaxActionMs: glide.maxActionMs,
    sharedPasses: scoreboard.total.sharedPasses, durationMs, reportPath }, null, 2));
  if (verdict.errors.length) process.exitCode = 1;
}

async function main(argv) {
  if (argv[0] === '--check') return checkConformance(argv.slice(1));
  const scoreboard = argv[0] === '--scoreboard';
  if (scoreboard) argv = argv.slice(1);
  const glide = argv[0] === '--glide-bank', banks = [];
  while (argv[0] === '--glide-bank') {
    if (!argv[1] || argv[1].startsWith('--')) throw Error('Missing Glide bank directory.');
    banks.push(resolve(argv[1])); argv = argv.slice(2);
  }
  if (scoreboard && glide) throw Error('--scoreboard requires an engine bank');
  if (!glide) {
    if (!argv[0]) throw Error('Missing engine bank directory.');
    banks.push(resolve(argv.shift()));
  }
  if (argv.length > 1) throw Error('Usage: node scripts/engine-conformance.mjs [--scoreboard] (BANK | --glide-bank DIR ...) [REPORT_JSON]');
  const reportPath = resolve(argv[0] ?? join(tmpdir(), 'engine-conformance.json'));
  const started = performance.now(), byTask = new Map();
  for (const bank of banks) {
    const input = await cellsFromBank(bank, glide);
    const fromBank = new Map();
    for (const cell of input.cells) {
      const rows = fromBank.get(cell.task) ?? [];
      rows.push(cell); fromBank.set(cell.task, rows);
    }
    // An explicitly supplied later graded run supersedes the earlier slot.
    for (const [task, rows] of fromBank) byTask.set(task, rows);
  }
  const runs = byTask.size, cells = [...byTask.values()].flat();
  if (!cells.length) throw Error('No matching recorded cells.');
  const report = { banks, runs, ...await replayEngineCells(cells, { glide }), durationMs: Math.round(performance.now() - started),
    evidence: 'Fixture only. Text trees have placeholder geometry and identity. Live hit tests, responder objects and effects are absent.' };
  if (glide) {
    const cohort = report.ledger.filter(row => row.followedUnverified && row.recorded.startsWith('sent-'));
    report.sameCell = { population: cohort.length,
      forcedReadBeforeEveryNextAction: cohort.length,
      forcedReadBeforeNextCell: 0,
      fixtureRefused: cohort.filter(row => typeof row.replay === 'object').length,
      fixtureAdmitted: cohort.filter(row => typeof row.replay === 'string' && row.replay.startsWith('sent-')).length };
    report.sameCell.unreconstructed = cohort.length - report.sameCell.fixtureRefused - report.sameCell.fixtureAdmitted;
  }
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  if (scoreboard) {
    const { share } = reachableAdmission(report);
    if (share === null) throw Error('No reachable engine calls');
    console.log(share.toFixed(6));
    return;
  }
  console.log(JSON.stringify({ banks, runs, cells: report.cells, replayed: report.replayed, skipped: report.skipped,
    callsAdmitted: report.callsAdmitted, callsSkipped: report.callsSkipped, callsNotDone: report.callsNotDone,
    directRungs: report.directRungs, directMismatches: report.directMismatches,
    callsRefused: report.refusals.reduce((sum, row) => sum + row.calls, 0), sameCell: report.sameCell,
    durationMs: report.durationMs, reportPath }, null, 2));
  if (glide) console.table(report.ledger.map(({ replay, ...row }) => ({
    ...row, replay: typeof replay === 'object' ? [replay.code, replay.step].filter(Boolean).join(' ') : replay,
  })));
  for (const ruled of [true, false]) {
    const rows = report.refusals.filter(row => Boolean(row.refusal.ruling) === ruled);
    console.log(ruled ? 'Ruled refusals' : 'Unexplained refusals');
    const byCalls = [...rows].sort((a, b) => b.calls - a.calls || b.distinctTasks - a.distinctTasks);
    const byTasks = [...rows].sort((a, b) => b.distinctTasks - a.distinctTasks || b.calls - a.calls);
    console.table(byCalls.map((row, index) => ({ callRank: index + 1, taskRank: byTasks.indexOf(row) + 1,
      calls: row.calls, tasks: row.distinctTasks, method: row.method, args: row.argument, position: row.position,
      code: row.refusal.code, step: row.refusal.step, site: row.refusal.source?.join(':') ?? row.refusal.site,
      ruling: row.refusal.ruling })));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main(process.argv.slice(2));
