import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { effectsOutsideGate, nativeInputRows } from '../scripts/ggate-census.mjs';
import { helperCompileArgs, helperSettingsFlags } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { macDriverSource, validateMacDriverCompilerSource, validateMacDriverInputSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

// Trace all Swift dispatch sinks, including the helper calls inherited from
// dispatch and dispatchScoped. The release closures and renderer restoration
// may retire existing holds even when starting new input is forbidden.
const desktopRoutes = src => {
  const active = [true], edges = {}, bodies = {};
  const production = src.split('\n').filter(line => {
    const directive = line.trim();
    if (directive.startsWith('#if ')) {
      assert.match(directive, /^#if !?SLEIGHT_DRIVER_(?:GATE_MINIMAL|FIXTURES)$/);
      active.push(directive.startsWith('#if !'));
    } else if (directive === '#else') active.push(!active.pop());
    else if (directive === '#endif') active.pop();
    else return active.every(Boolean);
    return false;
  }).join('\n').replace(/\/\/[^\n]*/g, '');
  assert.deepEqual(active, [true]);
  // Count primitive calls independently, including references outside a
  // recognized function. Keep both the returned closures and their callers.
  const primitive = /\b(?:CGWarpMouseCursorPosition|CGEventPost\w*|AXUIElement(?:PerformAction|SetAttributeValue)|invoke(?:StatusClick|Event|Action|Attribute|RendererHoldAttribute)?|restoreStatusCursor|prepare(?:FrontActivation|WorkspaceEffect)|dispatch(?:Key|PointerDrag|PointerClick|Activation|GatedCG|StatusItem|TextMove|ScopedSurfaceAX|StatusAX|RendererMode|Workspace|FrontRestore|ScopedFrontRestore|Scoped)?|postOnce|onAXWorker|startAX|startAppKit|settleTextWrite)\s*\(|\.(?:postToPid|post|activate|openApplication|open)\s*\(/g;
  const calls = body => [...body.replace(/\bfunc\s+\w+\s*\(/g, '').matchAll(primitive)].map(m => m[0].slice(0, -1).trim());
  for (const [, name, body] of production.matchAll(/^    (?:\w+ )*func (\w+)\(([\s\S]*?)^    \}/gm)) {
    bodies[name] = body;
    const sites = calls(body);
    if (sites.length) (edges[name] ??= []).push(...sites);
  }
  assert.deepEqual(Object.values(edges).flat(), calls(production), 'unclassified gate primitive or caller');
  return { edges, bodies };
};
test('D194: every native posting route crosses verifyDesktopInput before its first effect', () => {
  const gate = readFileSync(new URL('./native/DriverGate.swift', buildURL), 'utf8');
  const inventory = src => {
    const { edges, bodies } = desktopRoutes(src);
    assert.deepEqual(Object.fromEntries(Object.entries(edges).map(([k, v]) => [k, v.join(' ')])), {
      post: 'postOnce',
      postOnce: 'dispatchScoped dispatchScoped onAXWorker dispatch dispatch',
      onAXWorker: 'dispatch',
      startAppKit: 'dispatchGatedCG dispatchGatedCG invoke',
      dispatch: 'dispatchKey dispatchPointerClick dispatchPointerDrag dispatchGatedCG invokeEvent startAX invokeAttribute startAX invokeAction startAX invokeAttribute settleTextWrite startAX invokeAttribute settleTextWrite startAX invokeAttribute startAX invokeAttribute invokeAction dispatchActivation dispatchFrontRestore',
      dispatchScoped: 'dispatchRendererMode dispatchWorkspace dispatchWorkspace dispatchScopedFrontRestore dispatchTextMove dispatchStatusItem dispatchStatusAX dispatchScopedSurfaceAX dispatchKey startAX invokeAction invokeAttribute',
      dispatchWorkspace: 'prepareWorkspaceEffect startAppKit invoke',
      dispatchScopedFrontRestore: 'dispatchFrontRestore',
      dispatchFrontRestore: 'prepareFrontActivation startAppKit invoke',
      dispatchStatusAX: 'dispatchScopedSurfaceAX',
      dispatchScopedSurfaceAX: 'startAX invokeAction',
      dispatchStatusItem: 'invokeStatusClick dispatchGatedCG invokeStatusClick dispatchGatedCG restoreStatusCursor',
      dispatchTextMove: 'startAX invokeAttribute',
      dispatchRendererMode: 'invokeRendererHoldAttribute invokeAttribute startAX invokeRendererHoldAttribute invokeAttribute',
      dispatchPointerClick: 'invokeEvent dispatchGatedCG invokeEvent',
      dispatchPointerDrag: 'invokeEvent dispatchGatedCG invokeEvent',
      dispatchKey: 'invokeEvent invokeEvent dispatchGatedCG invokeEvent',
      dispatchActivation: 'invokeEvent dispatchGatedCG invokeEvent',
      settleTextWrite: 'dispatchGatedCG invokeEvent invokeEvent',
      startAX: 'startAX dispatchGatedCG',
      invokeStatusClick: '.post',
      restoreStatusCursor: 'CGWarpMouseCursorPosition',
      prepareFrontActivation: '.activate',
      prepareWorkspaceEffect: '.open invoke .openApplication invoke',
      invokeEvent: '.postToPid',
      invokeAction: 'AXUIElementPerformAction',
      invokeAttribute: 'AXUIElementSetAttributeValue',
      invokeRendererHoldAttribute: 'AXUIElementSetAttributeValue',
    });
    return bodies;
  };
  const bodies = inventory(gate);
  for (const addition of ['CGWarpMouseCursorPosition(point)', 'restoreStatusCursor(point)', 'invokeAction(node, action)'])
    assert.throws(() => inventory(gate + '\n    static func unchecked() {\n        ' + addition + '\n    }'), assert.AssertionError);
  assert.throws(() => inventory(gate.replace('CGWarpMouseCursorPosition(point)', '')), assert.AssertionError);
  // Only paired releases, emergency key-up, and owned renderer disable
  // may bypass a new claim. The cursor warp is a separate gated effect.
  for (const [name, args] of Object.entries({
    dispatchPointerClick: ['pair.up'], dispatchPointerDrag: ['up'], dispatchKey: ['event', 'up'],
    dispatchActivation: ['leave'], dispatchStatusItem: ['up'],
  })) {
    const release = bodies[name].split('dispatchGatedCG(')[0];
    assert.deepEqual([...release.matchAll(/invoke(?:Event|StatusClick)\(([^,]+),/g)].map(m => m[1]), args);
  }
  assert.equal(bodies.dispatchRendererMode.split('startAX(')[0].match(/name, kCFBooleanFalse/g)?.length, 2);
  const routes = {
    dispatch: '.ordinary', dispatchScoped: '.visible', dispatchWorkspace: '.system',
    dispatchFrontRestore: '.system', dispatchScopedSurfaceAX: 'window.map',
    dispatchStatusItem: '.visible', dispatchTextMove: '.visible', dispatchRendererMode: '.system',
    settleTextWrite: '.visible',
  };
  for (const [name, scope] of Object.entries(routes)) {
    const body = bodies[name];
    const sink = ({ dispatch: 'dispatchKey', dispatchScoped: 'dispatchKey', dispatchWorkspace: 'startAppKit',
      dispatchFrontRestore: 'startAppKit', dispatchStatusItem: 'invokeStatusClick', settleTextWrite: 'dispatchGatedCG' })[name] ?? 'startAX';
    const verify = source => {
      const offset = source.indexOf('verifyDesktopInput(' + scope);
      assert.ok(offset >= 0 && offset < source.indexOf(sink + '('), name);
      assert.match(source.slice(0, offset), /(?:^|\n) {8,12}try [\w.]+\.$/);
    };
    verify(body);
    assert.throws(() => verify(body.replace('verifyDesktopInput(', 'omitted(')), assert.AssertionError);
  }
  const restore = bodies.dispatchStatusItem.slice(bodies.dispatchStatusItem.indexOf('afterUp:'));
  const guardedWarp = source => assert.match(source, /try core\.verifyDesktopInput\(\.visible[\s\S]*dispatchGatedCG\([\s\S]*checkGateRevocations\(\)[\s\S]*restoreStatusCursor\(saved\)/);
  guardedWarp(restore);
  assert.throws(() => guardedWarp(restore.replace('verifyDesktopInput', 'omitted')), assert.AssertionError);
  assert.match(bodies.dispatchTextMove, /\.visible\(\[proof.source, proof.destination\]\)/);
  assert.match(bodies.dispatchStatusAX, /dispatchScopedSurfaceAX\([^\n]*window: scope.window/);
});

const buildURL = new URL('../plugins/sleight/lib/mac-driver/build.mjs', import.meta.url);
const gateName = 'DriverGate.swift';
const main = 'func driverMain() {}\ndriverMain()\n';
const rawGate = 'let postEvent = CGEvent.postToPid\n';
const isolatedGate = `#if !SLEIGHT_DRIVER_FIXTURES\n${rawGate}#endif\n`;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

test('the production helper stages with AX dispatch owned by the gate', () => {
  const staged = macDriverSource();
  assert.equal(staged.split('AXUIElementPerformAction(').length, 2);
  assert.doesNotMatch(staged, /\bDriverInputSink\b/);
  const semantic = new URL('./native/DriverSemantic.swift', buildURL);
  const source = readFileSync(semantic, 'utf8');
  const refusal = 'throw DriverInputTicket.missing("semantic-action-purpose")';
  assert.equal(source.split(refusal).length, 2);
  const restored = source.replace(refusal, 'let _ = DriverInputSink.perform(node, name)');
  assert.throws(() => validateMacDriverInputSource(restored, fileURLToPath(semantic)), /DRIVER_INPUT_CAPABILITY.*DriverInputSink/);
});

// D226 (the owner, 2026-12-27): sleight shows an app again that its own key just hid. That is the one call.
test('the reviewed show-again call is the only call, and only as DriverInventory.swift has it', () => {
  const staged = macDriverSource(), call = '        _ = hidden.unhide()';
  assert.deepEqual(staged.split('\n').filter(line => /\bunhide\b/.test(line) && !line.includes('ask the user to unhide')), [call]);
  const path = fileURLToPath(new URL('../plugins/sleight/lib/mac-driver/native/DriverInventory.swift', import.meta.url));
  const file = readFileSync(path, 'utf8');
  const reviewed = '        guard let hidden = app(), hidden.isHidden, untouched(), !stopped() else { return nil }\n        let before = front()\n' + call + '\n';
  assert.ok(file.includes(reviewed));
  assert.doesNotThrow(() => validateMacDriverInputSource(file, path));
  // The same lines anywhere else, a second copy, or the call under another guard.
  for (const source of [reviewed, reviewed.replace(', !stopped()', ''), file + reviewed,
    file.replace(reviewed, reviewed.replace(', !stopped()', ''))]) {
    assert.throws(() => validateMacDriverInputSource(source, '<compiler input>'), /DRIVER_INPUT_CAPABILITY.*unhide/);
  }
});

// strip2 F9 (D157) deleted the Space refusal that held the second hidden-window literal.
test('apart from that call, only the hidden-window advice literal may contain unhide', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverTree.swift', import.meta.url), 'utf8');
  const advice = source.split('\n').filter(line => line.includes('ask the user to unhide'));
  assert.equal(advice.length, 1);
  const fragment = advice.join('\n');
  assert.doesNotThrow(() => validateMacDriverInputSource(fragment, '<compiler input>'));
  for (const extra of [
    'app.unhide()', 'let awaken = app.`unhide`', 'let privateName = "unhide"',
    String.raw`let value = "\(app.unhide())"`, '// unhide',
  ]) {
    assert.throws(() => validateMacDriverInputSource(`${fragment}\n${extra}`, '<compiler input>'), /DRIVER_INPUT_CAPABILITY.*unhide/);
  }
});

test('offline replay keeps OS sinks inert in both the working tree and the checked-out commit', () => {
  const head = execFileSync('/usr/bin/git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  }).trim();
  for (const commit of [undefined, head]) {
    const source = macDriverReplaySource({ commit });
    assert.match(source, /func driverMain\(\) \{[\s\S]*?\n    _exit\(64\)/);
    assert.match(source, /This native replay requires an injected input provider/);
    assert.doesNotMatch(source, /\b(?:postToPid|AXUIElementPerformAction|AXUIElementSetAttributeValue|CGWarpMouseCursorPosition|dlsym|dlopen)\b/);
    assert.throws(() => validateMacDriverCompilerSource(source), /DRIVER_INPUT_CAPABILITY/);
  }
});

const canaries = [
  ['raw PID post', 'event.postToPid(pid)'],
  ['raw HID post reference', 'let post = event.post'],
  ['escaped raw HID post with nested comments', 'event. /* a /* nested */ comment */ `post`(tap: .cghidEventTap)'],
  ['extended regex before raw member', 'let r1 = #/"/#\nevent.post(tap: t)\nlet r2 = #/"/#'],
  ['extended regex containing comment characters', 'let pattern = #/a//b/#; event.post(tap: t)'],
  ['bare regex before raw member', 'let pattern = /"/; event.post(tap: t); let r2 = /"/'],
  ['raw HID call without a receiver', 'func f() { post(tap: t) }'],
  ['system extension with an implicit workspace receiver', 'extension NSWorkspace { func f() { open(url) } }'],
  ['implicit semantic action', 'func f() { perform(action) }'],
  ['raw AX function reference', 'let f = AXUIElementPerformAction'],
  ['raw AX setter reference', 'let f = AXUIElementSetAttributeValue'],
  ['raw semantic setter', 'try semantic.set(node, name, value, request)'],
  ['aliased semantic setter reference', 'let renamed = semantic; let setter = renamed.set'],
  ['interpolated semantic setter', String.raw`let value = "\(semantic.set(node, name, value, request))"`],
  ['interpolated workspace open', String.raw`let value = #"\#(NSWorkspace.shared.open(url))"#`],
  ['parenthesized workspace receiver', 'let openFile = (NSWorkspace.shared).open'],
  ['indirect workspace lookup', 'let lookup = NSWorkspace.instanceMethod(for: selector)'],
  ['selector lookup on a request-shaped receiver', 'let request = NSWorkspace.shared; let lookup = request.method'],
  ['HID post on a registry-shaped receiver', 'let inputRelease = event; inputRelease.post(tap: .cghidEventTap)'],
  ['raw post inside a legacy registry block', 'try inputRelease.runLegacyDispatch("keyboard", release: nil) { event.post(tap: .cghidEventTap) }'],
  ['bundle function resolver', 'let lookup = CFBundleGetFunctionPointerForName'],
  ['raw activation reference', 'let activate = app.activate'],
  ['line comment followed by an LF and a member reference', '// comment\nlet activate = app.activate'],
  ['line comment followed by a CR and a member reference', '// comment\rlet activate = app.activate'],
  ['raw application launch reference', 'let openApp = workspace.openApplication'],
  ['raw cursor warp reference', 'let warp = CGWarpMouseCursorPosition'],
  ['deprecated raw keyboard reference', 'let emit = CGPostKeyboardEvent'],
  ['workspace file open reference', 'let openFile = workspace.openFile'],
  ['HID tap proxy post reference', 'let emit = event.tapPostEvent'],
  ['workspace selector', '#selector(NSWorkspace.open(_:withApplicationAt:configuration:completionHandler:))'],
  ['unlisted bridge symbol', 'let symbol = dlsym(handle, "CGEventPost")'],
  ['gate extension', 'extension DriverGate {}'],
  ['gate constructor', 'let gate = DriverGate()'],
  ['gate constructor typealias', 'typealias T = DriverGate.Ticket; let ticket = T()'],
  ['gate name shadowed by a local receiver', 'let DriverGate = counter; let emit = DriverGate.post'],
  ['gate name shadowed before a direct call', 'let DriverGate = counter; try DriverGate.post(intent, ticket)'],
  ['qualified impostor gate', 'try Other.DriverGate.post(intent, ticket)'],
  ['retaining the real gate call as a value', 'let emit = DriverGate.post'],
  ['contextual ticket constructor', 'let ticket: DriverGate.Ticket = .init()'],
  ['raw string closes before extension', String.raw`let x = #"x\"#; extension DriverGate {}; let y = "z"`],
  ['forged gate source location', '// Source: DriverGate.swift\n#sourceLocation(file: "DriverGate.swift", line: 1)\nevent.postToPid(pid)'],
];

async function fixtureBuild(t, mutate, gate = isolatedGate) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-census-'));
  t.after(() => removeTemp(directory));
  const builder = join(directory, 'build.mjs');
  let source = await readFile(buildURL, 'utf8');
  const sourceRoot = "const sourceRoot = fileURLToPath(new URL('./native/', import.meta.url));";
  assert.equal(source.split(sourceRoot).length, 2);
  source = source.replace(sourceRoot, `const sourceRoot = ${JSON.stringify(directory)};`);
  const gatePin = /const reviewedGateHash = '[a-f0-9]{64}';/g;
  assert.equal([...source.matchAll(gatePin)].length, 1);
  source = source.replace(gatePin, `const reviewedGateHash = '${createHash('sha256').update(gate).digest('hex')}';`);
  if (mutate) source = mutate(source);
  source = source.replace(/from '(\.[^']+)'/g, (_, path) => `from '${new URL(path, buildURL).href}'`)
    .replaceAll('import.meta.url', JSON.stringify(buildURL.href));
  await writeFile(builder, source);
  await writeFile(join(directory, 'DriverMain.swift'), main, { mode: 0o600 });
  await writeFile(join(directory, gateName), gate, { mode: 0o600 });
  const url = pathToFileURL(builder).href;
  return { directory, url, build: await import(url) };
}

test('repeat scans reuse only successful checks for the same Swift path and bytes', async t => {
  const { build, directory } = await fixtureBuild(t, source => source + `
    export const scans = [];
    const input = validateMacDriverInputSource, clipboard = validateMacDriverClipboardSource;
    validateMacDriverInputSource = (body, path) => { scans.push(['input', path]); input(body, path); };
    validateMacDriverClipboardSource = (body, path) => { scans.push(['clipboard', path]); clipboard(body, path); };
  `);
  const watch = join(directory, 'DriverClipboardWatch.swift'), other = join(directory, 'DriverOther.swift');
  const valid = '        return NSPasteboard.general.changeCount\nlet x = event.p0st(a)\n';
  const put = (path, body) => writeFile(path, body, { mode: 0o600 });
  const count = path => build.scans.filter(([, file]) => file === path).map(([kind]) => kind);
  await put(watch, valid);
  const first = build.macDriverSource();
  assert.deepEqual(count(watch), ['input', 'clipboard']);
  assert.deepEqual(count('<compiler input>'), ['input', 'input']);
  build.scans.length = 0;
  assert.equal(build.macDriverSource(), first);
  assert.deepEqual(count(watch), []);
  assert.deepEqual(count('<compiler input>'), []);
  for (const [changed, error, expected] of [
    [valid.replace('p0st', 'post'), /DRIVER_INPUT_CAPABILITY/, ['input']],
    [valid.replace(' ', '\t'), /DRIVER_CLIPBOARD_CAPABILITY/, ['input', 'clipboard']],
  ]) {
    await put(watch, changed);
    for (let i = 0; i < 2; i++) {
      build.scans.length = 0;
      assert.throws(() => build.macDriverSource(), error);
      assert.deepEqual(count(watch), expected);
    }
    await put(watch, valid);
    assert.equal(build.macDriverSource(), first);
  }
  await put(other, valid);
  assert.throws(() => build.macDriverSource(), /DRIVER_CLIPBOARD_CAPABILITY/);
  assert.deepEqual(count(other), ['input', 'clipboard']);
  assert.throws(() => build.validateMacDriverCompilerSource(first + 'event.post(a)'), /DRIVER_INPUT_CAPABILITY/);
  assert.doesNotThrow(() => build.validateMacDriverCompilerSource(first));
  await put(join(directory, gateName), isolatedGate.replace('let', 'var'));
  assert.throws(() => build.validateMacDriverCompilerSource(first), /unreviewed gate bytes/);
});

test('only the reviewed gate can resolve the exact pointer accessors and Space queries', async t => {
  const set = '        guard let set = dlsym(handle, "CGEventSetWindowLocation"),';
  const get = '              let get = dlsym(handle, "CGEventGetWindowLocation") else { return nil }';
  const query = '              let windows = dlsym(handle, "CGSCopySpacesForWindows"),';
  const gate = `func bridge() {\n${set}\n${get}\n${query}\n}\n`;
  const relax = process.env.GGATE_CENSUS_MUTANT === 'pointer-bridge-file' ? source => {
    const anchor = 'if (isGate) for (const line of gateBridgeLines)';
    assert.equal(source.split(anchor).length, 2, 'one pointer bridge path guard');
    return source.replace(anchor, 'for (const line of gateBridgeLines)');
  } : undefined;
  const { build, directory } = await fixtureBuild(t, relax, gate);
  const path = join(directory, 'DriverGate.swift');
  assert.doesNotThrow(() => build.validateMacDriverInputSource(gate, path));
  assert.throws(() => build.validateMacDriverInputSource(gate, join(directory, 'DriverOther.swift')), /DRIVER_INPUT_CAPABILITY.*dlsym/);
  for (const bad of [gate.replace('CGEventGetWindowLocation', 'CGEventPost'), gate.replace(get, get + '\n' + get),
    gate.replace('CGSCopySpacesForWindows', 'OtherSymbol'), gate.replace(query, query + '\n' + query)]) {
    const fixture = await fixtureBuild(t, undefined, bad);
    assert.throws(() => fixture.build.validateMacDriverInputSource(bad, join(fixture.directory, 'DriverGate.swift')), /DRIVER_INPUT_CAPABILITY.*dlsym/);
  }
});

test('the census includes both cross-window edit closures as effects outside the gate', async () => {
  const source = [
    'func field() {',
    '    func clean() {}',
    '    return Field(setRange: { range in',
    '        try semantic.set(node, range)',
    '    }, setText: { text in',
    '        try semantic.set(node, text)',
    '    })',
    '}',
  ].join('\n');
  let scan = nativeInputRows;
  if (process.env.GGATE_CENSUS_MUTANT === 'semantic-row') {
    const census = await readFile(new URL('../scripts/ggate-census.mjs', import.meta.url), 'utf8');
    const anchor = census.split('\n').filter(line => line.includes("['semantic:set',"));
    assert.equal(anchor.length, 1, 'semantic census mutation anchor');
    const mutant = census.replace(anchor[0], '');
    ({ nativeInputRows: scan } = await import('data:text/javascript;base64,' + Buffer.from(mutant).toString('base64')));
  }
  const rows = scan('DriverCrossWindow.swift', source);
  assert.deepEqual(effectsOutsideGate(rows).map(({ line, kind, context }) => [line, kind, context]), [
    [4, 'semantic:set', 'setRange'], [6, 'semantic:set', 'setText'],
  ]);
  assert.deepEqual(effectsOutsideGate(nativeInputRows('DriverGate.swift', 'event.postToPid(pid)')), []);
  assert.equal(effectsOutsideGate(nativeInputRows('DriverOther.swift', 'let store = AXUIElementPerformAction')).length, 1);
});

test('strict census scans the named commit through a filesystem alias', async t => {
  const { directory } = await fixtureBuild(t);
  const published = new URL('../scripts/ggate-census.mjs', import.meta.url);
  let script = fileURLToPath(published);
  if (process.env.GGATE_CENSUS_MUTANT === 'census-alias') {
    const source = await readFile(published, 'utf8'), anchor = 'realpathSync(process.argv[1])';
    assert.equal(source.split(anchor).length, 2, 'census entry mutation anchor');
    script = join(directory, 'mutated-census.mjs');
    await writeFile(script, source.replace(anchor, 'process.argv[1]'));
  }
  const alias = join(directory, 'census-alias.mjs');
  await symlink(script, alias);
  const args = [fileURLToPath(new URL('../', import.meta.url)), 'HEAD', '--assert-gated'];
  const options = { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' };
  const canonical = spawnSync(process.execPath, [script, ...args], options);
  const linked = spawnSync(process.execPath, [alias, ...args], options);
  assert.ifError(canonical.error);
  assert.ifError(linked.error);
  assert.ok([0, 1].includes(canonical.status));
  assert.ok(Number.isInteger(JSON.parse(canonical.stderr.trim()).effectsOutsideGate));
  assert.equal(linked.status, canonical.status);
  assert.equal(linked.stdout, canonical.stdout);
  assert.equal(linked.stderr, canonical.stderr);
});

function expectTripwire(build, label) {
  try { build.macDriverSource(); }
  catch (error) {
    assert.match(error.message, /^DRIVER_INPUT_CAPABILITY\b/, label);
    return;
  }
  process.stderr.write(`Input tripwire did not refuse ${label}\n`);
  process.exit(97);
}

test('the staged helper rejects raw input names outside the physical gate file', async t => {
  const mutations = {
    'input-check': ['export function validateMacDriverInputSource(source, path) {', anchor => anchor + '\n  return;'],
    'swift-regex': ["      if (word.startsWith('#') && word.endsWith('/') || bareRegex) throw inputFault(path, 'unsupported Swift regex literal');", () => ''],
    'implicit-input': ["    if (before !== '.' && before !== 'func' && next === '(' && ['post', 'activate', 'open', 'set', 'perform'].includes(token)) {",
      anchor => anchor.replace('if (', 'if (false && ')],
    'legacy-keyboard': ['CGPost(?:Keyboard|Mouse|ScrollWheel)Event|', () => ''],
    'cr-comment': ['\\/\\/[^\\r\\n]*', () => '\\/\\/[^\\n]*'],
  };
  const mutation = mutations[process.env.GGATE_CENSUS_MUTANT];
  const { build, directory } = await fixtureBuild(t, mutation ? source => {
    const [anchor, replacement] = mutation;
    assert.equal(source.split(anchor).length, 2, 'input tripwire mutation anchor');
    return source.replace(anchor, replacement(anchor));
  } : undefined);
  assert.match(build.macDriverSource(), /let postEvent = CGEvent\.postToPid/);
  const injected = join(directory, 'DriverInjected.swift');
  await writeFile(injected, [
    'let division = count/2 + (current / total)',
    'let message = #"the string can contain #/ and .post"#',
    'let fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)',
    'let ticket = try DriverGate.admit(request)',
    'let hold = try DriverGate.post(intent, ticket)',
  ].join('\n'), { mode: 0o600 });
  assert.doesNotThrow(() => build.macDriverSource(), 'division, literal text and the read-only directory open are ordinary code');
  for (const [label, code] of canaries) {
    await writeFile(injected, code + '\n', { mode: 0o600 });
    expectTripwire(build, label);
  }
});

test('the staged helper admits the actual request property and legacy registry wrapper', async t => {
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const { build, directory } = await fixtureBuild(t);
  const controls = [
    ['DriverInventory.swift', 'let wait = DriverRequest(copying: request, method: request.', 'registry-request-property', '.operation', '.method'],
    ['DriverFocusBelief.swift', '("belief", release: clearBelief) {}', 'registry-wrapper', '.runLegacyDispatch', '.post'],
  ];
  const staged = join(directory, 'DriverInjected.swift');
  for (const [file, hint, mutant, safeMember, formerMember] of controls) {
    const lines = (await readFile(new URL(file, native), 'utf8')).split('\n').filter(line => line.includes(hint));
    assert.equal(lines.length, 1, `${file} production anchor`);
    let [line] = lines;
    if (process.env.GGATE_CENSUS_MUTANT === mutant) {
      assert.equal(line.split(safeMember).length, 2, `${mutant} unique mutation anchor`);
      line = line.replace(safeMember, formerMember);
    }
    await writeFile(staged, line + '\n', { mode: 0o600 });
    assert.doesNotThrow(() => build.macDriverSource(), `${file} should stage its ordinary ${safeMember} access`);
  }
});

test('engine conformance uses the native session and frame anchors', async () => {
  const [protocol, tree, recipe] = await Promise.all([
    readFile(new URL('./native/DriverProtocol.swift', buildURL), 'utf8'),
    readFile(new URL('./native/DriverTree.swift', buildURL), 'utf8'),
    readFile(new URL('../scripts/engine-conformance.mjs', import.meta.url), 'utf8'),
  ]);
  const lines = protocol.split('\n').filter(line => line.includes('if driverSessionExemptMethods.contains(request.'));
  assert.equal(lines.length, 1, 'one native session exemption');
  assert.ok(recipe.includes(`['${lines[0].trim()}',`), 'fixture substitution matches the native exemption');
  const frame = tree.match(/^    (func frame\(_ request: DriverRequest,[\s\S]*? throws -> CGRect \{)/m);
  assert.ok(frame && recipe.includes('const frameEntry = `' + frame[1] + '`;'), 'fixture substitution matches the native frame signature');
});

test('a raw addition after source staging also refuses before compilation', async t => {
  const { build } = await fixtureBuild(t, source => {
    const anchor = '  validateMacDriverCompilerSource(source);';
    assert.equal(source.split(anchor).length, 2, 'emitted Swift mutation anchor');
    return source.replace(anchor, '  validateMacDriverCompilerSource(source + "\\nevent.postToPid(pid)");');
  });
  expectTripwire(build, 'a raw post in additional emitted Swift');
});

test('the compiler recipe checks the final input and fixture configuration', async t => {
  const { build, directory } = await fixtureBuild(t, process.env.GGATE_CENSUS_MUTANT === 'canonical-input' ? source => {
    const anchor = '    source = ordinary(input, 0o600)';
    assert.equal(source.split(anchor).length, 2, 'canonical compiler input mutation anchor');
    return "import { realpathSync } from 'node:fs';\n" + source.replace(anchor, '    source = ordinary(realpathSync(input), 0o600)');
  } : undefined);
  const input = join(directory, 'main.swift'), extra = join(directory, 'extra.swift');
  const args = ['-module-cache-path', join(directory, 'modules'), input, '-o', join(directory, 'driver')];
  const fixtureArgs = ['-D', 'SLEIGHT_DRIVER_FIXTURES', ...args];
  await writeFile(input, build.macDriverSource(), { mode: 0o600 });
  assert.doesNotThrow(() => build.validateMacDriverCompilerArguments(args));
  assert.doesNotThrow(() => build.validateMacDriverCompilerArguments(fixtureArgs, { fixture: true }));
  assert.throws(() => build.validateMacDriverCompilerArguments(args, { fixture: true }), /DRIVER_INPUT_CAPABILITY/);
  assert.throws(() => build.validateMacDriverCompilerArguments(fixtureArgs), /DRIVER_INPUT_CAPABILITY/);
  assert.throws(() => build.validateMacDriverCompilerArguments([...args, extra]), /DRIVER_INPUT_CAPABILITY/);
  assert.throws(() => build.validateMacDriverCompilerArguments([...args, '@swift.rsp']), /DRIVER_INPUT_CAPABILITY/);
  for (const option of ['-o', '-module-cache-path', '-module-name', '-target', '-sdk', '-debug-prefix-map', '-file-compilation-dir']) {
    assert.throws(() => build.validateMacDriverCompilerArguments([option, '@swift.rsp', ...args]), /DRIVER_INPUT_CAPABILITY/, option);
  }
  const linkedInput = join(directory, 'linked.swift');
  await symlink(input, linkedInput);
  assert.throws(() => build.validateMacDriverCompilerArguments(args.map(arg => arg === input ? linkedInput : arg)), /DRIVER_INPUT_CAPABILITY/);
  await writeFile(input, build.macDriverSource() + '\nevent.postToPid(pid)\n');
  assert.throws(() => build.validateMacDriverCompilerArguments(fixtureArgs, { fixture: true }), /DRIVER_INPUT_CAPABILITY/);
});

test('fixture compilation rejects a privileged raw sink outside the production-only branch', async t => {
  const { build, directory } = await fixtureBuild(t, process.env.GGATE_CENSUS_MUTANT === 'fixture-sink' ? source => {
    const anchor = '  if (fixture) validateFixtureGate(gate);';
    assert.equal(source.split(anchor).length, 2, 'fixture sink mutation anchor');
    return source.replace(anchor, '');
  } : undefined, rawGate);
  const input = join(directory, 'main.swift');
  await writeFile(input, build.macDriverSource(), { mode: 0o600 });
  const args = [input, '-o', join(directory, 'driver')];
  assert.doesNotThrow(() => build.validateMacDriverCompilerArguments(args));
  assert.throws(() => build.validateMacDriverCompilerArguments(['-D', 'SLEIGHT_DRIVER_FIXTURES', ...args], { fixture: true }), /DRIVER_INPUT_CAPABILITY/);
});

test('the final input cannot repeat the privileged source fragment', async t => {
  const { build } = await fixtureBuild(t, process.env.GGATE_CENSUS_MUTANT === 'single-gate' ? source => {
    const anchor = "  if (parts.length !== 2) throw inputFault('<compiler input>', 'gate source missing or repeated');";
    assert.equal(source.split(anchor).length, 2, 'unique gate fragment mutation anchor');
    return source.replace(anchor, '');
  } : undefined);
  const fragment = `#sourceLocation(file: "${gateName}", line: 1)\n${isolatedGate}\n`;
  assert.throws(() => build.validateMacDriverCompilerSource(build.macDriverSource() + fragment), /DRIVER_INPUT_CAPABILITY/);
});

test('a change to the privileged file requires its reviewed content pin', async t => {
  const { build, directory } = await fixtureBuild(t, process.env.GGATE_CENSUS_MUTANT === 'gate-pin' ? source => {
    const anchor = "  if (isGate && digest(source) !== reviewedGateHash) throw inputFault(path, 'unreviewed gate bytes');";
    assert.equal(source.split(anchor).length, 2, 'gate content pin mutation anchor');
    return source.replace(anchor, '');
  } : undefined);
  assert.doesNotThrow(() => build.macDriverSource());
  await writeFile(join(directory, gateName), isolatedGate + '\n');
  assert.throws(() => build.macDriverSource(), /DRIVER_INPUT_CAPABILITY.*unreviewed gate bytes/);
});

const recipes = [
  ['scripts/helper-release.mjs', 'await chmod(binary, 0o700);'],
  ['scripts/engine-conformance.mjs', 'if (compile.status !== 0)'],
  ['scripts/dt1d-measure.mjs', 'const cache = new Map()'],
  ['tests/fixtures/gxw1-native.mjs', 'assert.equal(built.status, 0'],
];

for (const [recipe, end] of recipes) test(`${recipe} refuses before the compiler sees a modified staged input`, async t => {
  const { build, directory } = await fixtureBuild(t);
  const full = await readFile(new URL('../' + recipe, import.meta.url), 'utf8');
  const start = 'const compilerArgs = [';
  assert.equal(full.split(start).length, 2, 'one compiler argument construction');
  const compileBlock = full.slice(full.indexOf(start));
  assert.equal(compileBlock.split(end).length, 2, 'one end of compiler block');
  let code = compileBlock.slice(0, compileBlock.indexOf(end));
  if (process.env.GGATE_CENSUS_MUTANT === recipe) {
    const anchor = /validateMacDriverCompilerArguments\(compilerArgs(?:, \{ fixture: true \})?\);|validateInvocation: validateMacDriverFixtureInvocation/g;
    assert.equal([...code.matchAll(anchor)].length, 1, 'recipe validator mutation anchor');
    code = code.replace(anchor, '');
  }
  if (process.env.GGATE_CENSUS_MUTANT === 'forwarded-argv' && recipe === 'scripts/helper-release.mjs') {
    const anchor = "['swiftc', ...compilerArgs]";
    assert.equal(code.split(anchor).length, 2, 'forwarded compiler argv mutation anchor');
    code = code.replace(anchor, "['swiftc', ...compilerArgs, '-Onone']");
  }
  const input = join(directory, 'main.swift');
  const staged = build.macDriverSource();
  let calls = 0;
  let admittedArgs;
  function compilerSpy(command, args) {
    calls++;
    const compilerIndex = args.indexOf('swiftc');
    assert.ok(command === '/usr/bin/xcrun' || command === '/usr/bin/nice');
    assert.equal(readFileSync(input, 'utf8'), staged, 'the compiler reads the checked bytes');
    assert.deepEqual(args.slice(compilerIndex + 1), admittedArgs, 'the compiler receives the checked argv');
    return { status: 0 };
  }
  const scope = {
    directory, stage: directory, root: directory, temp: directory, join,
    sdk: '/SDK/macOS.sdk', toolEnv: {}, compilerInput: input, main: input, source: input, file: input,
    binary: join(directory, 'driver'),
    validateMacDriverCompilerArguments(args, options) {
      build.validateMacDriverCompilerArguments(args, options);
      admittedArgs = [...args];
    },
    validateMacDriverFixtureInvocation(command, args) {
      build.validateMacDriverFixtureInvocation(command, args);
      admittedArgs = args.slice(args.indexOf('swiftc') + 1);
      assert.notEqual(admittedArgs[admittedArgs.indexOf('-module-cache-path') + 1], join(directory, 'modules'), 'the cache changed argv before checking');
    },
    run: compilerSpy,
    cachedSwiftc(command, args, options, hooks) {
      const prior = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
      process.env.NODE_TEST_SWIFT_CACHE_ROOT = join(directory, 'test-cache');
      try { return cachedSwiftc(command, args, options, { ...hooks, run: compilerSpy, compilerVersion: () => 'fixture Swift' }); }
      finally {
        if (prior === undefined) delete process.env.NODE_TEST_SWIFT_CACHE_ROOT;
        else process.env.NODE_TEST_SWIFT_CACHE_ROOT = prior;
      }
    },
  };
  // Run the recipe's real argument construction and invocation on generated
  // input with the compiler replaced by a counter.
  const invoke = new AsyncFunction(...Object.keys(scope), code);
  await writeFile(input, staged, { mode: 0o600 });
  await invoke(...Object.values(scope));
  assert.equal(calls, 1, 'clean control reaches the compiler');
  await writeFile(input, staged + '\nlet sentinel = AXUIElementPerformAction\n');
  await assert.rejects(invoke(...Object.values(scope)), /DRIVER_INPUT_CAPABILITY/);
  assert.equal(calls, 1, 'unreviewed bytes never reach the compiler');
});

test('the shared host refuses a changed input at the Glide compiler entry', async t => {
  const { build, directory, url } = await fixtureBuild(t);
  const source = join(directory, 'glide-engine.swift');
  const binary = join(directory, 'glide-engine');
  const host = await readFile(new URL('../plugins/sleight/lib/direct-browser/host.mjs', import.meta.url), 'utf8');
  const declaration = 'async function compileNative(';
  const after = '\n// The build lock is a private folder';
  assert.equal(host.split(declaration).length, 2, 'one native compiler declaration');
  assert.equal(host.split(after).length, 2, 'one native compiler end');
  let code = host.slice(host.indexOf(declaration), host.indexOf(after));
  if (process.env.GGATE_CENSUS_MUTANT === 'shared-host') {
    const anchor = '    validateMacDriverCompilerArguments(args.slice(1));';
    assert.equal(code.split(anchor).length, 2, 'shared host mutation anchor');
    code = code.replace(anchor, '');
  }
  code = code.replace("'../mac-driver/build.mjs'", JSON.stringify(url));
  let calls = 0;
  const run = new AsyncFunction('helperCompileArgs', 'helperSettingsFlags', 'environment', 'spawn', 'job',
    code + '\nreturn compileNative(job);');
  const invoke = () => run(helperCompileArgs, helperSettingsFlags, () => ({}), () => {
    calls++;
    const process = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => process.emit('close', 0, null));
    return process;
  }, { name: 'glide-engine', source, binary, moduleCache: join(directory, 'modules'), bank: directory });
  const staged = build.macDriverSource();
  await writeFile(source, staged, { mode: 0o600 });
  await invoke();
  assert.equal(calls, 1, 'the private bank reaches the compiler');
  await writeFile(source, staged + '\nlet sentinel = AXUIElementPerformAction\n');
  await assert.rejects(invoke(), /DRIVER_INPUT_CAPABILITY/);
  assert.equal(calls, 1, 'the compiler receives no unreviewed bank input');
});
