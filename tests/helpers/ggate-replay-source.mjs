import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { macDriverSourceContract, validateMacDriverClipboardSource, validateMacDriverInputSource } from '../../plugins/sleight/lib/mac-driver/build.mjs';
import { replaceOnce } from './replace-once.mjs';

const repo = new URL('../../', import.meta.url);
const nativePath = 'plugins/sleight/lib/mac-driver/native/';
const native = new URL(nativePath, repo);
const disabled = 'fatalError("This native replay requires an injected input provider")';

function replaceEdge(source, before, after = disabled) {
  const parts = source.split(before);
  if (parts.length > 2) throw Error(`Repeated native replay anchor: ${before}`);
  return parts.join(after);
}

function replaceProvider(source, first, last, body) {
  if (!source.includes(first)) return source;
  const start = source.indexOf(first), end = source.indexOf(last, start + first.length);
  if (end === -1 || source.indexOf(first, start + first.length) !== -1) throw Error(`Changed native replay provider: ${first}`);
  return source.slice(0, start + first.length) + body + source.slice(end);
}

// Keyboard continuity replays supply fake AX nodes and measure the semantic
// write's receipt. The C route replay verifies the real gate's X2 dispatch.
export function recordSemanticValueWrite(source) {
  const anchor = 'let ticket = try request.requireGateTicket()\n                _ = try DriverGate.post(.ax(fresh.node, .setValue(value)), ticket) // X2';
  if (source.split(anchor).length !== 2) throw Error('Expected one semantic value write in native replay');
  return source.replace(anchor, '_ = value\n                try access.fixtureWrite(fresh.node, kAXValueAttribute, args[1], request)');
}

export function recordSemanticSelectionWrite(source) {
  const before = 'let selection = CFRange(location: selected[0], length: selected[1])\n' +
    '        let ticket = try request.requireGateTicket()\n' +
    '        _ = try DriverGate.post(.ax(fresh.node, .setSelectedRange(selection)), ticket) // X4';
  return replaceOnce(source, before, 'try access.fixtureWrite(fresh.node, kAXSelectedTextRangeAttribute, selected, request)');
}

// Offline legacy comparisons compile the route code around injected providers.
// This source has a different build identity and disables native effect calls,
// even when an older harness compiles without SLEIGHT_DRIVER_FIXTURES.
function inertReplayFile(name, source) {
  switch (name) {
    case 'DriverGate.swift': {
      const pointer = source.includes('static func pointerLocationBridge()') ?
        '    private static func pointerLocationBridge() -> PointerLocationBridge? { nil }\n' : '';
      const workspace = source.includes('static func prepareWorkspaceEffect(') ?
        `    static func prepareWorkspaceEffect(_ proof: DriverGateLaunchProof) throws -> (DriverLaunchResult, DispatchSemaphore) -> Void { ${disabled} }\n` : '';
      const restore = source.includes('static func prepareFrontActivation(') ?
        `    static func prepareFrontActivation(_ previous: DriverGateHoldBank.Process) throws -> () -> Bool { ${disabled} }\n` : '';
      const status = source.includes('static func invokeStatusClick(') ?
        `    static func invokeStatusClick(_ event: CGEvent, owner: pid_t) { ${disabled} }\n    static func restoreStatusCursor(_ point: CGPoint) { ${disabled} }\n` : '';
      const spaces = source.includes('extension DriverSpaceMembership {') ?
        'extension DriverSpaceMembership { static func systemQuery() -> Query? { nil } }\n' : '';
      // Firefox open's renderer hold (gopen5) has its own sink beside invokeAttribute.
      const renderer = source.includes('static func invokeRendererHoldAttribute(') ?
        `    static func invokeRendererHoldAttribute(_ node: DriverNode, _ name: String, _ value: CFTypeRef) throws { ${disabled} }\n` : '';
      return source.replace(/^#if !SLEIGHT_DRIVER_FIXTURES\nprivate extension DriverGate \{[\s\S]*$/m, `#if !SLEIGHT_DRIVER_FIXTURES
private extension DriverGate {
${pointer}${workspace}${restore}${status}${renderer}    static func invokeEvent(_ event: CGEvent, pid: pid_t) { ${disabled} }
    static func invokeAction(_ node: DriverNode, _ action: String) throws { ${disabled} }
    static func invokeAttribute(_ node: DriverNode, _ name: String, _ value: CFTypeRef) throws { ${disabled} }
}
${spaces}#endif
`);
    }
    case 'DriverInputTicket.swift':
      source = replaceEdge(source, 'event.postToPid(pid)');
      source = replaceEdge(source, 'event.post(tap: .cghidEventTap)');
      source = replaceEdge(source, 'AXUIElementSetAttributeValue(element, name as CFString, value)');
      return replaceEdge(source, 'AXUIElementPerformAction(element, action as CFString)');
    case 'DriverPointer.swift':
      if (source.includes('final class DriverPointerNativeSink: DriverPointerSink') &&
          source.includes('struct DriverPointerGateOperand')) return source;
      source = replaceEdge(source, 'event.postToPid(pid)');
      return replaceProvider(source, 'func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {',
        '\n    }\n}\n\n#if !SLEIGHT_POINTER_STANDALONE', `\n        ${disabled}`);
    case 'DriverRenderer.swift':
      return replaceEdge(source, 'let status = AXUIElementSetAttributeValue(app, name as CFString, value ? kCFBooleanTrue : kCFBooleanFalse)',
        'let status: AXError = .cannotComplete');
    case 'DriverFocusBelief.swift':
      return replaceEdge(source, 'app.activate(options: [])', 'false');
    case 'DriverAppLaunch.swift':
      source = replaceEdge(source, 'previous.activate(options: [])', 'false');
      return replaceProvider(source, 'open: { identity, request in', '\n            }, personInputSince:', `\n                ${disabled}`);
    case 'DriverTools.swift':
      source = replaceEdge(source, 'CGWarpMouseCursorPosition(saved)');
      source = replaceEdge(source, 'app.activate(options: [])', 'false');
      source = replaceEdge(source, 'NSWorkspace.shared.open([URL(fileURLWithPath: path)], withApplicationAt: appURL, configuration: config) { _, error in failure = error; complete.signal() }');
      return replaceProvider(source, '\n        if !spacesBindingTried {\n            spacesBindingTried = true',
        '\n        }\n        guard connection > 0,', '');
    case 'DriverCompoundBackground.swift':
      // K5's window selection keeps its injected main and raise seams in the inert replay, which compiles without
      // SLEIGHT_DRIVER_FIXTURES. Uninjected, each step still posts through the gate.
      source = replaceEdge(source, '    #if SLEIGHT_DRIVER_FIXTURES\n    // Fixture seams only; production builds have no route around the gate here.\n    var main: ((CFTypeRef, Double) throws -> Void)? = nil\n    var raise: ((CFTypeRef, Double) throws -> Void)? = nil\n    #endif\n',
        '    var main: ((CFTypeRef, Double) throws -> Void)? = nil\n    var raise: ((CFTypeRef, Double) throws -> Void)? = nil\n');
      return replaceEdge(source, '        #if SLEIGHT_DRIVER_FIXTURES\n        switch step {\n        case .main: if let main { return try main(root, budget) }\n        case .raise: if let raise { return try raise(root, budget) }\n        }\n        #endif\n',
        '        switch step {\n        case .main: if let main { return try main(root, budget) }\n        case .raise: if let raise { return try raise(root, budget) }\n        }\n');
    case 'DriverMain.swift':
      return replaceEdge(source, '    driverRestoreRendererMain()', '    _exit(64)');
    default:
      return source;
  }
}

export function macDriverReplaySource({ commit } = {}) {
  if (commit !== undefined && !/^[0-9a-f]{8,40}$/.test(commit)) throw Error('Expected a pinned replay commit');
  const git = (...args) => execFileSync('/usr/bin/git', args, { timeout: 10000, killSignal: 'SIGKILL', cwd: fileURLToPath(repo), encoding: 'utf8', maxBuffer: 4 * 2 ** 20 });
  const files = commit ? git('ls-tree', '-r', '--name-only', commit, '--', nativePath).trim().split('\n').map(path => path.split('/').at(-1))
    : readdirSync(native);
  const names = files.filter(name => /^Driver[A-Za-z0-9]*\.swift$/.test(name)).sort();
  if (!names.includes('DriverMain.swift')) throw Error('Missing replay entry');
  const body = [...names.filter(name => name !== 'DriverMain.swift'), 'DriverMain.swift'].map((name, index) => {
    const path = new URL(name, native);
    let source = commit ? git('show', `${commit}:${nativePath}${name}`) : readFileSync(path, 'utf8');
    // Legacy snapshots spelled the read-only clipboard counter with `try`.
    // Normalize that exact line before the current capability validator.
    if (commit && name === 'DriverClipboardWatch.swift')
      source = replaceEdge(source, '\n        return try NSPasteboard.general.changeCount\n', '\n        return NSPasteboard.general.changeCount\n');
    validateMacDriverClipboardSource(source, fileURLToPath(path));
    if (!commit && name === 'DriverGate.swift') validateMacDriverInputSource(source, fileURLToPath(path));
    const replay = inertReplayFile(name, source);
    if (/\b(?:postToPid|postToPSN|AXUIElementSetAttributeValue|AXUIElementPerformAction|CGWarpMouseCursorPosition|dlsym|dlopen|openApplication|withApplicationAt)\b|\.post\(tap\s*:|\.activate\s*\(|#selector\s*\(/.test(replay))
      throw Error(`Unaccounted native replay effect: ${name}`);
    return `// Source: ${name}\n${index ? '#sourceLocation()\n' : ''}#sourceLocation(file: "${name}", line: 1)\n${replay}\n`;
  }).join('\n');
  const contract = macDriverSourceContract();
  const build = createHash('sha256').update('offline native replay\n' + contract + body).digest('hex');
  return `let driverBuild = "${build}"\n${contract}\n${body}`;
}
