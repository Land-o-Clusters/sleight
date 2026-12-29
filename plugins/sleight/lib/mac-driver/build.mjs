import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, chmod, realpath } from 'node:fs/promises';
import { lstatSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { reuseGlideBank, prepareNativeHelpers, environment, appleToolsPresent, nativeHelpersBuilt } from '../direct-browser/host.mjs';
import { ordinary, defaultHelperCache, helperBuildRecipes } from '../direct-browser/host-cache.mjs';
import { DRIVER_API_VERSION, DRIVER_MAX_BUDGET_MS, DRIVER_CODES, DRIVER_SESSION_EXEMPT_METHODS, MAC_DRIVER_READ_NOTICES, MAC_DRIVER_CONTAINER_KEY_NOTICE } from './protocol.mjs';
import { preparePrebuiltMacDriver } from './host.mjs';

const sourceRoot = fileURLToPath(new URL('./native/', import.meta.url));
const peerSource = fileURLToPath(new URL('../direct-browser/native/peer-host.c', import.meta.url));
const inputGatePath = join(sourceRoot, 'DriverGate.swift');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// Update this pin in the same reviewed change as any peer source edit.
const reviewedPeerHash = 'e67c072cbb553d77f3b1fe57440c15b56f8a8017c71f27ec1c5723f814fc62e1';
// Update the privileged source pin in its reviewed change.
const reviewedGateHash = '26fadf3b3dda166927f8a9631b5343d0f5cf7254b24a6f60bdcfef8bcb3448ff';

const clipboardWatchPath = join(sourceRoot, 'DriverClipboardWatch.swift');
const spacesBridgePath = join(sourceRoot, 'DriverTools.swift');
const gateBridgeLines = [
  '        guard let set = dlsym(handle, "CGEventSetWindowLocation"),',
  '              let get = dlsym(handle, "CGEventGetWindowLocation") else { return nil }',
  '        guard let main = dlsym(handle, "CGSMainConnectionID"),',
  '              let windows = dlsym(handle, "CGSCopySpacesForWindows"),',
  '              let displays = dlsym(handle, "CGSCopyManagedDisplaySpaces") else { return nil }',
];
const reviewedSourceLines = new Map([
  [join(sourceRoot, 'DriverAppLaunch.swift'), [
    // glaunch1 (2026-12-08): the completion block is @escaping; the line is otherwise unchanged.
    'typealias DriverWorkspaceOpen = @convention(c) (NSWorkspace, Selector, NSURL, NSWorkspace.OpenConfiguration, @escaping @convention(block) (NSRunningApplication?, NSError?) -> Void) -> Void',
    // gsaf2 (D45): the documents form of the same background open, its block @escaping as above.
    'typealias DriverWorkspaceOpenDocuments = @convention(c) (NSWorkspace, Selector, NSArray, NSURL, NSWorkspace.OpenConfiguration, @escaping @convention(block) (NSRunningApplication?, NSError?) -> Void) -> Void',
  ]],
  [inputGatePath, [
    ...gateBridgeLines,
    '    typealias OpenDocuments = @convention(c) (NSWorkspace, Selector, NSArray, NSURL, NSWorkspace.OpenConfiguration, @escaping @convention(block) (NSRunningApplication?, NSError?) -> Void) -> Void',
  ]],
  [clipboardWatchPath, ['        return NSPasteboard.general.changeCount']],
  [spacesBridgePath, [
    '            if let handle = dlopen(nil, RTLD_LAZY), let main = dlsym(handle, "CGSMainConnectionID"), let spaces = dlsym(handle, "CGSCopySpacesForWindows") {',
  ]],
  [join(sourceRoot, 'DriverPointer.swift'), [
    '              let setSymbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventSetWindowLocation"),',
    '              let getSymbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventGetWindowLocation") else {',
  ]],
]);

export function validateMacDriverClipboardSource(source, path) {
  // Pin the entire peer, including preprocessing spellings the scan cannot see.
  if (path === peerSource && digest(source) !== reviewedPeerHash) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
  // C preprocessing can hide identifiers from the scan below. The peer needs
  // neither token pasting nor line splices with spaces or tabs.
  if (path?.endsWith('.c') && /##|\\[ \t]*(?:\r\n?|\n)/.test(source)) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
  const literal = 'NSPasteboard.general.changeCount';
  let rest = source;
  if (path === undefined) {
    // Existing assembled-source callers get only exact, separately validated
    // file bodies from disk. Source comments confer no exception authority.
    if (source.split(literal).length !== 2) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
    for (const file of reviewedSourceLines.keys()) {
      const body = ordinary(file).toString('utf8');
      validateMacDriverClipboardSource(body, file);
      if (rest.split(body).length !== 2) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
      rest = rest.replace(body, '');
    }
  } else {
    if (path === clipboardWatchPath) {
      if (source.split(literal).length !== 2) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
    }
    for (const line of reviewedSourceLines.get(path) ?? []) {
      const exactLine = '\n' + line + '\n';
      const occurrences = ('\n' + rest + '\n').split(exactLine).length - 1;
      // B and D retire their legacy bridges. With no exact line to remove,
      // all remaining bytes still pass through the normal dynamic-name scan.
      const retiredDocumentAlias = path === join(sourceRoot, 'DriverAppLaunch.swift') && line.startsWith('typealias DriverWorkspaceOpenDocuments =');
      if (occurrences === 0 && (retiredDocumentAlias || [spacesBridgePath, inputGatePath, join(sourceRoot, 'DriverPointer.swift')].includes(path))) continue;
      if (occurrences !== 1) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
      rest = ('\n' + rest + '\n').replace(exactLine, '\n');
    }
  }
  // Tripwire for known board APIs and dynamic bridges, including aliases and
  // escaped identifiers. Source review covers reflection outside this list.
  // Generic string/types properties remain usable.
  if (/\b(?:NSPasteboard|NSPasteboardItem|UIPasteboard|Pasteboard\w*|pasteboardItems|readObjects|writeObjects|clearContents|setString|setData|DriverSemanticClipboardRecovery|DriverSemanticPasteboardNative|pbcopy|pbpaste|osascript|NSAppleScript|NSAppleEventDescriptor|NSTask|NSClassFromString|NSSelectorFromString|objc_getClass|objc_lookUpClass|objc_msgSend|dlsym|dlopen|classNamed|_silgen_name|objc_getRequiredClass|objc_getClassList|objc_copyClassList|NSProtocolFromString|sel_getUid|sel_registerName|Selector)\b|\b(?:system|popen|posix_spawn\w*|exec[lv][ep]?|fork|SetClipboardData|OpenClipboard|gtk_clipboard_set_\w*)\s*\(|\bProcess\s*[.(]|\bdata\s*\(\s*forType\b/.test(rest)) throw Error('DRIVER_CLIPBOARD_CAPABILITY');
}

const rawInputName = /\b(?:postToPid|postToPSN|tapPostEvent|CGEventPost\w*|CGPost(?:Keyboard|Mouse|ScrollWheel)Event|AXUIElementSetAttributeValue|AXUIElementPerformAction|AXUIElementPostKeyboardEvent|CGWarpMouseCursorPosition|CGDisplayMoveCursorToPoint|IOHIDPostEvent|IOHIDSetMouseLocation|IOConnectCall\w*|activateWithOptions|openApplication|launchApplication|openURLs|openFile|selectFile|withApplicationAt|unhide|forceTerminate|DriverInputSink|DriverGateRaw\w*)\b/g;
const hiddenWindowAdvice = new Set([
  '"the app is hidden; ask the user to unhide it on this Space"',
  '"sleight: the app is hidden; ask the user to unhide it on this Space before input."',
]);
const dynamicInputName = /\b(?:dlsym|dlopen|dlvsym|CFBundleGet(?:Function|Data)Pointers?ForNames?|NSSelectorFromString|NSClassFromString|objc_msgSend\w*|objc_getClass|objc_lookUpClass|sel_getUid|sel_registerName|imp_implementationWithBlock|class_getMethodImplementation|method_getImplementation|AESend\w*|NSAppleScript|NSTask|_silgen_name)\b/;
const inputFault = (path, name) => Error(`DRIVER_INPUT_CAPABILITY ${path}: ${name}`);

// Keep comments and literal text out of member matching, while scanning
// interpolations as Swift code. Raw strings use their own number of hashes.
function swiftInputTokens(source, path, emit) {
  const lexeme = /\s+|\/\/[^\r\n]*|\/\*|#+\/|#*"|`[^`\r\n]+`|[A-Za-z_]\w*|./sy;
  const comment = /\/\*|\*\//g;
  let offset = 0;
  function string(hashes) {
    const multiline = source.startsWith('""', offset);
    if (multiline) offset += 2;
    const end = (multiline ? '"""' : '"') + hashes;
    const escape = '\\' + hashes;
    while (offset < source.length) {
      if (source.startsWith(end, offset)) { offset += end.length; return; }
      if (source.startsWith(escape, offset)) {
        offset += escape.length;
        if (source[offset++] === '(') code(true);
      } else offset++;
    }
    throw inputFault(path, 'unterminated string');
  }
  function code(interpolation = false) {
    let parentheses = 0;
    while (offset < source.length) {
      lexeme.lastIndex = offset;
      const { 0: word, index } = lexeme.exec(source);
      offset = lexeme.lastIndex;
      if (/^\s/.test(word) || word.startsWith('//')) continue;
      const bareRegex = word === '/' && offset < source.length && /\S/.test(source[offset]) &&
        (index === 0 || /[\s(\[{=,:;?!|&]/.test(source[index - 1]));
      if (word.startsWith('#') && word.endsWith('/') || bareRegex) throw inputFault(path, 'unsupported Swift regex literal');
      if (word === '/*') {
        let depth = 1;
        comment.lastIndex = offset;
        for (let edge; depth && (edge = comment.exec(source));) depth += edge[0] === '/*' ? 1 : -1;
        if (depth) throw inputFault(path, 'unterminated block comment');
        offset = comment.lastIndex;
      } else if (word.endsWith('"')) {
        emit('<string>', index);
        string(word.slice(0, -1));
        emit('<string-end>', offset);
      } else {
        if (interpolation && word === ')' && parentheses === 0) return;
        if (word === '(') parentheses++;
        if (word === ')') parentheses--;
        emit(word.replace(/^`|`$/g, ''), index);
      }
    }
    if (interpolation) throw inputFault(path, 'unterminated interpolation');
  }
  code();
}

// D226: the one call that shows an app again, only in DriverInventory.swift as it is on disk, with its guard, once.
const reviewedShowAgain = '        guard let hidden = app(), hidden.isHidden, untouched(), !stopped() else { return nil }\n        let before = front()\n        _ = hidden.unhide()\n';
function validateMacDriverEffectNames(text, path, gateDefinitions = false) {
  const reviewed = text.includes(reviewedShowAgain) && ordinary(join(sourceRoot, 'DriverInventory.swift')).toString('utf8');
  const source = !reviewed ? text : text.replace(reviewed, () => reviewed.replace(reviewedShowAgain, () => reviewedShowAgain.replace('.unhide()', '.shown()')));
  // The longest check looks three words back (.post) or twelve ahead (open).
  // Keep that overlap across batches, including inside string interpolations.
  const behind = 3, ahead = 12;
  const names = source.matchAll(rawInputName);
  let raw = names.next().value, stringStart, memberError;
  let tokens = [], start = 0;
  swiftInputTokens(source, path, (word, index) => {
    // Only an exact diagnostic literal with adjacent string markers can exempt
    // an unhide match. Leave every other raw match in place, even in comments.
    if (word === '<string-end>' && stringStart !== undefined && raw?.[0] === 'unhide' &&
        stringStart < raw.index && raw.index < index && hiddenWindowAdvice.has(source.slice(stringStart, index))) {
      raw = names.next().value;
    }
    stringStart = word === '<string>' ? index : undefined;
    if (memberError) return;
    tokens.push(word);
    if (tokens.length === 4096) {
      const end = tokens.length - ahead;
      // Preserve error order: lexical errors first, then raw names, then members.
      try { checkMembers(tokens, start, end, path, gateDefinitions); }
      catch (error) { memberError = error; }
      tokens = tokens.slice(end - behind);
      start = behind;
    }
  });
  if (raw) throw inputFault(path, raw[0]);
  if (memberError) throw memberError;
  checkMembers(tokens, start, tokens.length, path, gateDefinitions);
}

function checkMembers(tokens, start, end, path, gateDefinitions) {
  for (let index = start; index < end; index++) {
    const token = tokens[index];
    const before = tokens[index - 1], receiver = tokens[index - 2];
    const next = tokens[index + 1];
    // Admit direct façade calls only. Reject declaration, alias, receiver
    // shadowing, extension and retained-method forms at their gate token.
    if (!gateDefinitions && token === 'DriverGate' &&
        !(before !== '.' && next === '.' && ['admit', 'post', 'unhold', 'finish', 'retire', 'reserveKeyboard', 'abandonActivation', 'takeLaunchProcess',
          'admitLaunchRestore', 'completeLaunchRestore', 'restoreHover', 'bindRevealRead', 'reservePointerClick',
          'openEnvelope', 'checksOpenStep', 'checksFirefoxOpenStep', 'settleFirefoxOpenTab',
          'beginSafariAction', 'checksSafariAction', 'enterLaunchScope', 'recordSafariOwner', 'discardSafariContinuation',
          'invalidateOpenStep', 'verifiedMoveCleanupReceipt', 'rendererHeld'].includes(tokens[index + 2]) &&
          tokens[index + 3] === '(')) throw inputFault(path, 'gate reference outside reviewed source');
    if (token === 'selector' && before === '#' || token === 'unsafeBitCast' &&
        tokens.slice(index + 1, index + 10).join(' ') !== '( native , to : NSURL . self )') throw inputFault(path, token);
    if (before !== '.' && before !== 'func' && next === '(' && ['post', 'activate', 'open', 'set', 'perform'].includes(token)) {
      // The helper has two read-only POSIX directory opens. Their full flag
      // list distinguishes them from an implicit NSWorkspace receiver.
      const posixOpen = token === 'open' && ['( path', '( <string> <string-end>'].some(start =>
        tokens.slice(index + 1, index + 1 + start.split(' ').length + 9).join(' ') ===
          `${start} , O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC )`);
      if (!posixOpen) throw inputFault(path, `implicit ${token}`);
    }
    if (before !== '.') continue;
    if (token === 'post' && !(receiver === 'DriverGate' && next === '(' && tokens[index - 3] !== '.')) throw inputFault(path, '.post');
    if (['activate', 'method', 'instanceMethod', 'set', 'perform'].includes(token) ||
        token === 'open' && (!['case', '(', ',', ':', '='].includes(receiver) || next === '(')) {
      throw inputFault(path, `.${token}`);
    }
  }
}

// The privileged body comes from its physical source file. Source-location
// directives and caller-provided paths with the same basename confer no authority.
export function validateMacDriverInputSource(source, path) {
  const isGate = path === inputGatePath && ordinary(inputGatePath).toString('utf8') === source;
  if (isGate && digest(source) !== reviewedGateHash) throw inputFault(path, 'unreviewed gate bytes');
  // Only the pinned gate can resolve the event accessors and read-only Space queries.
  let rest = source;
  if (isGate) for (const line of gateBridgeLines) rest = rest.replace('\n' + line + '\n', '\n');
  const dynamic = dynamicInputName.exec(rest);
  if (dynamic) throw inputFault(path, dynamic[0]);
  if (!isGate) validateMacDriverEffectNames(source, path);
}

function validateFixtureGate(gate) {
  const fence = /^#if !SLEIGHT_DRIVER_FIXTURES$/m.exec(gate);
  if (!fence) return validateMacDriverEffectNames(gate, inputGatePath, true);
  const directives = [];
  let hash;
  swiftInputTokens(gate, inputGatePath, (word, index) => {
    if (hash !== undefined && ['if', 'else', 'elseif', 'endif'].includes(word)) directives.push(hash);
    hash = index >= fence.index && word === '#' ? index : undefined;
  });
  if (directives.length !== 2 || directives[0] !== fence.index || gate.slice(directives[1]).trim() !== '#endif') {
    throw inputFault(inputGatePath, 'fixture sink fence');
  }
  validateMacDriverEffectNames(gate.slice(0, fence.index), inputGatePath, true);
}

// Remember only the last successful digest per side of the gate. Both parts
// always have the unprivileged compiler path. The gate, its placement and
// the fixture fence are checked afresh, even when the surrounding text matches.
const checkedParts = [];

// Final compiler input can include generated Swift or fixture text appended
// after staging. Only the exact, uniquely present canonical gate body is privileged.
export function validateMacDriverCompilerSource(source, { fixture = false } = {}) {
  const gate = ordinary(inputGatePath).toString('utf8');
  validateMacDriverInputSource(gate, inputGatePath);
  const fragment = `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n`;
  const parts = source.split(fragment);
  if (parts.length !== 2) throw inputFault('<compiler input>', 'gate source missing or repeated');
  if (fixture) validateFixtureGate(gate);
  for (const [index, part] of parts.entries()) {
    // Hash the exact JS code units, including any unpaired surrogate.
    const hash = createHash('sha256').update(part, 'utf16le').digest('hex');
    if (checkedParts[index] === hash) continue;
    validateMacDriverInputSource(part, '<compiler input>');
    checkedParts[index] = hash;
  }
}

// Check the final files from the actual invocation. A response file, an
// unaccounted input or a fixture built with the production sink is an error.
export function validateMacDriverCompilerArguments(args, { fixture = false } = {}) {
  if (args.some(arg => typeof arg !== 'string' || !arg || /^@|[\0\r\n]/.test(arg))) {
    throw inputFault('<compiler arguments>', 'response file or malformed argument');
  }
  const inputs = [];
  const canonicalPath = value => isAbsolute(value ?? '') && normalize(value) === value;
  const valueOptions = new Map([
    ['-o', canonicalPath], ['-module-cache-path', canonicalPath], ['-sdk', canonicalPath],
    ['-module-name', value => /^[A-Za-z_]\w*$/.test(value ?? '')],
    ['-target', value => /^(?:arm64|x86_64)-apple-macos\d+(?:\.\d+){0,2}$/.test(value ?? '')],
    ['-file-compilation-dir', value => value === '.'],
    ['-debug-prefix-map', value => value?.endsWith('=.') && canonicalPath(value.slice(0, -2))],
  ]);
  const switches = new Set(['-O', '-Onone', '-whole-module-optimization', '-parse-as-library']);
  let fixtureDefined = false;
  let minimalDefined = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-D' && args[i + 1] === 'SLEIGHT_DRIVER_FIXTURES' && !fixtureDefined) {
      fixtureDefined = true;
      i++;
    } else if (arg === '-D' && args[i + 1] === 'SLEIGHT_DRIVER_GATE_MINIMAL' && fixture && !minimalDefined) {
      minimalDefined = true;
      i++;
    } else if (arg === '-Xlinker' && ['-no_uuid', '-no_adhoc_codesign'].includes(args[i + 1])) {
      i++;
    } else if (valueOptions.get(arg)?.(args[i + 1])) {
      i++;
    } else if (switches.has(arg)) {
      continue;
    } else if (arg.endsWith('.swift') && canonicalPath(arg)) {
      inputs.push(arg);
    } else {
      throw inputFault('<compiler arguments>', arg);
    }
  }
  if (fixture !== fixtureDefined || inputs.length !== 1) throw inputFault('<compiler arguments>', 'unexpected source or fixture configuration');
  const [input] = inputs;
  let source;
  try {
    const directory = lstatSync(dirname(input));
    if (!directory.isDirectory() || directory.uid !== process.getuid() || directory.mode & 0o077) throw Error();
    source = ordinary(input, 0o600).toString('utf8');
  } catch { throw inputFault(input, 'expected a canonical private staged source'); }
  validateMacDriverCompilerSource(source, { fixture });
}

export function validateMacDriverFixtureInvocation(command, args) {
  const niced = command === '/usr/bin/nice' && args.slice(0, 3).join(' ') === '-n 20 /usr/bin/xcrun';
  const argv = niced ? args.slice(3) : args;
  if ((!niced && command !== '/usr/bin/xcrun') || argv[0] !== 'swiftc') {
    throw inputFault('<compiler arguments>', 'unexpected fixture compiler');
  }
  validateMacDriverCompilerArguments(argv.slice(1), { fixture: true });
}

export function macDriverSourceContract() {
  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `    "${code}": ("${row.next}", ${row.unhealthy})`).join(',\n');
  return `let driverAPIVersion = ${DRIVER_API_VERSION}\nlet driverMaxBudgetMs = ${DRIVER_MAX_BUDGET_MS}\nlet driverSessionExemptMethods: Set<String> = ${JSON.stringify(DRIVER_SESSION_EXEMPT_METHODS)}\nlet driverContainerKeyNote = ${JSON.stringify(MAC_DRIVER_CONTAINER_KEY_NOTICE)}\nlet driverSelectionNote = ${JSON.stringify(MAC_DRIVER_READ_NOTICES.selection)}\nlet driverNoFocusNote = ${JSON.stringify(MAC_DRIVER_READ_NOTICES.noFocus)}\nlet driverNoPageNote = ${JSON.stringify(MAC_DRIVER_READ_NOTICES.noPage)}\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [\n${codes}\n]\n`;
}

// The path selects the reviewed exceptions. Keep one hash per path, never
// the body. The gate also depends on a second disk read and its reviewed pin.
const checkedFiles = new Map();

// Single-file staging gives the Glide engine its own source map while retaining the compiler's
// lock, private cache, timeout and exact-byte checks. No consent UI is compiled.
const driverNames = () => readdirSync(sourceRoot).filter(name => /^Driver[A-Za-z0-9]*\.swift$/.test(name)).sort();

export function macDriverSource() {
  const names = driverNames();
  if (!names.includes('DriverMain.swift')) throw Error('DRIVER_SOURCE_MISSING');
  const body = [...names.filter(name => name !== 'DriverMain.swift'), 'DriverMain.swift']
    .map((name, index) => {
      const path = join(sourceRoot, name), bytes = ordinary(path), source = bytes.toString('utf8');
      const hash = digest(bytes), checked = checkedFiles.get(path) === hash;
      if (!checked || path === inputGatePath) validateMacDriverInputSource(source, path);
      if (!checked) {
        validateMacDriverClipboardSource(source, path);
        checkedFiles.set(path, hash);
      }
      return `// Source: ${name}\n${index ? '#sourceLocation()\n' : ''}#sourceLocation(file: "${name}", line: 1)\n${source}\n`;
    }).join('\n');
  const contract = macDriverSourceContract();
  const source = `let driverBuild = "${digest(contract + body)}"\n${contract}\n${body}`;
  validateMacDriverCompilerSource(source);
  return source;
}

// Generated by the full proof in tests/rest-cache.test.mjs. A writable bank
// alone cannot vouch for a changed input. A stale pin costs a full proof.
const reviewedInputs = '19017a8d562c4bd1c0451c88437a6d50c9b8b26698224565305da5ae0a5af555';
const reviewedIdentity = Object.freeze({
  build: 'bb5b37db9aed832829685bb6d873550e072beb52b9464508158d6846431a74ea',
  sourceHash: '5c9eb0d851661910b91a0f47e9094b365a5167b2ba1c423b78352814156d8ba6',
});

function installedIdentity() {
  const files = driverNames().map(name => [name, digest(ordinary(join(sourceRoot, name)))]);
  if (files.some(([name, hash]) => name === 'DriverGate.swift' && hash === reviewedGateHash) &&
      digest(JSON.stringify([macDriverSourceContract(), files])) === reviewedInputs) return reviewedIdentity;
  return macDriverBuildInfo(macDriverSource());
}

// Both distribution receipts and the client handshake use this single identity.
export function macDriverBuildInfo(source) {
  if (source === undefined) return installedIdentity();
  const build = /^let driverBuild = "([a-f0-9]{64})"\n/.exec(source)?.[1];
  if (!build) throw Error('DRIVER_BUILD_MISSING');
  return Object.freeze({ build, sourceHash: digest(source) });
}

export const macDriverSettingsEnvironment = (env = process.env) =>
  ['ax-selected', 'command-flag'].includes(env.SLEIGHT_SETTINGS_SELECT_ROUTE)
    ? { SLEIGHT_SETTINGS_SELECT_ROUTE: env.SLEIGHT_SETTINGS_SELECT_ROUTE } : {};

// A bare opt-in is insufficient. The bench supplies an absolute, private
// trace directory as well as an owned private recorder directory.
export function macDriverRecordEnvironment(env = process.env) {
  const absolutePrivate = path => {
    if (typeof path !== 'string' || !isAbsolute(path)) return false;
    try {
      const stat = lstatSync(path);
      return stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
    } catch { return false; }
  };
  return absolutePrivate(env.SLEIGHT_TRACE) && absolutePrivate(env.SLEIGHT_GLIDE_RECORD_AX)
    ? { SLEIGHT_GLIDE_RECORD_AX: env.SLEIGHT_GLIDE_RECORD_AX } : {};
}

function launchReceipt({ binary, build, validate, origin, settleDiagnostics }) {
  const binarySha256 = digest(ordinary(binary));
  return Object.freeze({ status: 'ready', binary, binarySha256, build, origin, spawn: ({ nonce, actionEvents = false, geometryEvents = false }) => {
    if (!/^[a-f0-9]{64}$/.test(nonce ?? '')) throw Error('INVALID_NONCE');
    validate();
    return spawn(binary, [], { env: { ...environment(), ...macDriverSettingsEnvironment(), ...macDriverRecordEnvironment(),
      SLEIGHT_DRIVER_NONCE: nonce, ...process.env.SLEIGHT_TRACE ? { SLEIGHT_DRIVER_REPEAT_TRACE: '1' } : {},
      ...settleDiagnostics ? { SLEIGHT_GLIDE_SETTLE_DIAGNOSTICS: '1' } : {},
      ...actionEvents ? { SLEIGHT_DRIVER_EVENTS: '1' } : {}, ...geometryEvents ? { SLEIGHT_DRIVER_GEOMETRY: '1' } : {} },
      stdio: ['pipe', 'pipe', 'pipe', ...geometryEvents ? ['pipe', 'pipe'] : actionEvents ? ['pipe'] : []] });
  } });
}

const selectedSources = { 'peer-host': 'peer-host.c', 'glide-engine': 'glide-engine.swift' };
function driverInputs() {
  const peer = ordinary(peerSource);
  validateMacDriverClipboardSource(peer.toString('utf8'), peerSource);
  const identity = installedIdentity();
  const sources = { 'peer-host.c': digest(peer), 'glide-engine.swift': identity.sourceHash };
  const inventory = { accepted: true, protocol: 1, node: process.version, helperMode: 'source',
    files: Object.entries(sources).map(([name, sha256]) => ({ path: 'native/' + name, sha256 })) };
  return { peer, identity, sources, inventory };
}

// For stdio, a verified bank avoids launching xcode-select. Setup checks the tools first.
// No staging, build, launch or grant probe. Preparation still validates its own inputs at first use.
export async function macDriverToolsMissing({ cacheFirst = false, tools = appleToolsPresent, prebuilt = preparePrebuiltMacDriver,
  cached = nativeHelpersBuilt, cacheRoot = join(defaultHelperCache(), 'mac-driver') } = {}) {
  if (!cacheFirst && await tools()) return false;
  const { identity, inventory } = driverInputs();
  return !prebuilt(identity) && !cached({ inventory, cacheRoot, selectedSources }) && (!cacheFirst || !await tools());
}

// Construction is inert. prepare is an internal test seam, never a tool parameter.
export async function prepareMacDriver({ platform = process.platform, cacheRoot = join(defaultHelperCache(), 'mac-driver'),
  signal, onProgress, prepare = prepareNativeHelpers, tools = appleToolsPresent, cached = nativeHelpersBuilt,
  prebuilt = preparePrebuiltMacDriver, automatic = true, settleDiagnostics = false } = {}) {
  if (platform !== 'darwin') return Object.freeze({ status: 'unavailable', code: 'PLATFORM' });
  const { peer, identity, sources, inventory } = driverInputs();
  signal?.throwIfAborted();
  const checkSources = () => {
    if (installedIdentity().sourceHash !== identity.sourceHash || digest(ordinary(peerSource)) !== sources['peer-host.c'])
      throw Error('HOST_SOURCE_MISMATCH');
  };
  const released = prebuilt(identity);
  if (released) return launchReceipt({ ...released, origin: 'prebuilt', settleDiagnostics, validate: () => {
    checkSources();
    released.validate();
  } });
  const options = { inventory, cacheRoot, selectedSources };
  const bank = reuseGlideBank(options, checkSources);
  if (bank) {
    onProgress?.({ stage: 'cache', status: 'ready', cached: true });
    return receipt(bank);
  }
  if (!cached(options) && !await tools()) return Object.freeze({ status: 'unavailable', code: 'APPLE_TOOLS_MISSING' });
  const source = macDriverSource();
  if (digest(source) !== identity.sourceHash) throw Error('HOST_SOURCE_MISMATCH');
  const staging = await mkdtemp(join(await realpath(tmpdir()), 'sleight-driver-source-'));
  try {
    await chmod(staging, 0o700);
    await writeFile(join(staging, 'glide-engine.swift'), source, { mode: 0o600, flag: 'wx' });
    await writeFile(join(staging, 'peer-host.c'), peer, { mode: 0o600, flag: 'wx' });
    const built = await prepare({ inventory, sourceRoot: staging, cacheRoot, signal, onProgress, automatic, waitForBuild: true }, selectedSources);
    return built.status === 'ready' ? receipt(built) : built;
  } finally { await rm(staging, { recursive: true, force: true }); }

  function receipt(built) {
    const binary = join(built.directory, 'glide-engine');
    const recordHash = built.recordHash ?? digest(ordinary(built.record, 0o600));
    const validate = () => {
      checkSources();
      const recordBytes = ordinary(built.record, 0o600);
      if (digest(recordBytes) !== recordHash) throw Error('HOST_PACKAGE_MISMATCH');
      const record = JSON.parse(recordBytes);
      if (record.protocol !== 1 || record.arch !== process.arch ||
          JSON.stringify(record.sources) !== JSON.stringify(sources) ||
          JSON.stringify(record.recipes) !== JSON.stringify(helperBuildRecipes(sources)) ||
          digest(ordinary(binary, 0o700)) !== record.binaries?.['glide-engine']) throw Error('HOST_PACKAGE_MISMATCH');
    };
    validate();
    return launchReceipt({ binary, build: identity.build, validate, origin: 'source', settleDiagnostics });
  }
}
