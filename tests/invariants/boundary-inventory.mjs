import { readFileSync, readdirSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { parseModule, parseScript } from '../../plugins/sleight/vendor/meriyah/dist/meriyah.min.mjs';

const lib = 'plugins/sleight/lib';
const native = lib + '/mac-driver/native';
const router = lib + '/runtime-router.mjs';
const protectedImports = new Set([
  'driver-client.mjs', 'mac-driver/client.mjs', 'mac-driver/diff.mjs', 'mac-driver/stop.mjs', 'mac-safety.mjs',
]);
// approvalStore carries both writers, so every use of it counts too.
const approvalWriters = /^(?:addPreapproved(?:Async)?|enrollPreapprovedTeam(?:Async)?|approvalStore)$/;
const secureWords = /AXSecureTextField|AXProtectedContent|\b(?:password|passcode|passwd|secure)(?:[ |(\\]|$)|[•●][●•*]/i;
// This exact GSPD7B payment-tail pattern recognizes an inert masked last-four
// suffix in a control's label. It does not detect secure fields.
const paymentLastFour = String.raw`(?<![\p{L}\p{N}•*·])[•*xX·]{4}\s*(?:-\s*)?[0-9]{4}(?![\p{L}\p{N}])`;
const clipboardWords = /\b(?:copy|cut|paste|pegar|coller|kopieren)\b/i;
const actionNames = /\b(?:click|pressKey|typeText|setValue|performSecondaryAction)\b/;

function* sourceFiles(dir, extension) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(file, extension);
    else if (entry.isFile() && extension.test(entry.name)) yield file;
  }
}

function jsRules(source, file, hit) {
  const options = { next: true, loc: true, ranges: true };
  let ast;
  try { ast = parseModule(source, options); }
  catch (error) {
    try { ast = parseScript(source, options); }
    catch { throw Error(`${file}: ${error.message}`); }
  }
  const name = node => node?.type === 'Identifier' ? node.name : node?.value;
  const member = node => node?.type === 'MemberExpression' ? name(node.property) : name(node);
  const stopReset = node => node?.type === 'AssignmentExpression' && node.operator === '=' &&
    (member(node.left) === 'stopped' || member(node.left) === 'glideStopLatched') &&
    (name(node.right) === 'undefined' || name(node.right) === false);
  const routerGuard = node => node?.type === 'LogicalExpression' && node.operator === '&&' &&
    node.left?.type === 'BinaryExpression' && node.left.operator === '===' &&
    name(node.left.left) === 'name' && name(node.left.right) === 'turn_ended' &&
    node.right?.type === 'CallExpression' && name(node.right.callee) === 'hookEnd';
  function walk(node, parent, grandparent) {
    const line = node.loc.start.line;
    const specifier = node.type === 'ImportExpression' ? node.source
      : /^(?:ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/.test(node.type) ? node.source
      : node.type === 'CallExpression' && name(node.callee) === 'require' ? node.arguments[0] : undefined;
    if (typeof specifier?.value === 'string' && specifier.value.startsWith('.')) {
      const target = posix.normalize(posix.join(posix.dirname(file), specifier.value)).slice(lib.length + 1);
      if (protectedImports.has(target)) hit('restricted import: ' + target, line);
    }
    if (node.type === 'CallExpression' && member(node.callee) === 'lift') hit('lift call', line);
    if (node.type === 'AssignmentExpression' && stopReset(node)) {
      // Before C3, the existing router uses an inline hook-end guard. Record
      // that exact shape separately so a different reset cannot reuse its pin.
      const rule = file === router && parent?.type === 'ExpressionStatement' &&
        grandparent?.type === 'IfStatement' && grandparent.consequent === parent && routerGuard(grandparent.test)
        ? 'legacy routed Stop lift' : 'Stop lift';
      hit(rule, line);
    }
    const pattern = node.regex?.pattern ??
      ((node.type === 'CallExpression' || node.type === 'NewExpression') && name(node.callee) === 'RegExp'
        ? node.arguments[0]?.value : undefined);
    if (typeof pattern === 'string') {
      if (pattern.includes('toolu_plugin_')) hit('mod attribution pattern', line);
      if (file === lib + '/payment-gate.mjs' && pattern === paymentLastFour && node.regex?.flags === 'gu')
        hit('payment last-four pattern', line);
      else if (secureWords.test(pattern)) hit('secure pattern', line);
      if (clipboardWords.test(pattern) && !actionNames.test(pattern)) hit('clipboard pattern', line);
    }
    if (node.type === 'Identifier' && approvalWriters.test(node.name)) hit('approval writer', line);
    if (node.type === 'Identifier' && node.name === 'issueMacInputTicket') hit('input ticket issuer', line);
    if (node.type === 'VariableDeclarator' && name(node.id) === 'clipboardWriteLabels') hit('clipboard pattern', line);
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (typeof child?.type !== 'string') continue;
        walk(child, node, parent);
      }
    }
  }
  walk(ast);
}

// Preserve line positions and recognize string literals as single tokens. In
// particular, neither comments nor strings describing a driver call count as one.
function swiftRules(source, hit) {
  const pattern = /\/\/[^\n]*|\/\*|(?:#+)?(?:"""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\\n])*")(?:#+)?|[A-Za-z_]\w*|[^\s]/g;
  const tokens = [];
  const commentDelimiters = /\/\*|\*\//g;
  for (let match; (match = pattern.exec(source));) {
    const value = match[0];
    if (value.startsWith('//')) continue;
    if (value === '/*') {
      let depth = 1;
      commentDelimiters.lastIndex = pattern.lastIndex;
      for (let delimiter; depth && (delimiter = commentDelimiters.exec(source));)
        depth += delimiter[0] === '/*' ? 1 : -1;
      if (depth) throw Error('unterminated Swift block comment');
      pattern.lastIndex = commentDelimiters.lastIndex;
      continue;
    }
    tokens.push({ value, index: match.index });
  }
  const value = i => tokens[i]?.value;
  const line = index => source.slice(0, index).split('\n').length;
  const raw = new Set(['postToPid', 'AXUIElementSetAttributeValue', 'AXUIElementPerformAction']);
  for (const [i, token] of tokens.entries()) {
    const word = token.value;
    const record = rule => hit(rule, line(token.index));
    if (raw.has(word) && value(i + 1) === '(' && value(i - 1) !== 'func') record(word);
    // GCK-F: the HID-tap post is raw input too; the sink and the ticket are pinned to their callers.
    if (word === 'post' && value(i + 1) === '(' && value(i + 2) === 'tap' && value(i + 3) === ':' && value(i - 1) !== 'func')
      record('HID tap post');
    if (word === 'DriverInputSink' && value(i + 1) === '.') record('input sink');
    if (word === 'DriverInputTicket' && value(i + 1) === '(') record('input ticket issue');
    // AX mutations go through DriverSemanticAccess.write, act or release, which check the ticket.
    if ((word === 'access' || word === 'system') && value(i + 1) === '.' && ['set', 'perform'].includes(value(i + 2)) && value(i + 3) === '(')
      record('semantic access bypass');
    if (word === 'admitInput' && value(i - 1) !== 'func' && value(i + 1) === '(' && value(i + 2) === ')')
      record('native admission');
    if (word === 'elements' && value(i + 1) === '[') record('read-map subscript');
    if (/^#*"/.test(word) && /AXSecureTextField|AXProtectedContent/.test(word)) record('secure pattern');
    if (word === 'NSRegularExpression' && value(i + 1) === '(' && value(i + 2) === 'pattern' && value(i + 3) === ':') {
      const expression = value(i + 4) ?? '';
      if (secureWords.test(expression)) record('secure pattern');
      if (clipboardWords.test(expression)) record('clipboard pattern');
    }
  }
}

function inventory(candidateRoot, dir, extension, scan) {
  const entries = {};
  for (const path of sourceFiles(join(candidateRoot, dir), extension)) {
    const file = relative(candidateRoot, path).split(sep).join('/');
    const sites = {};
    scan(readFileSync(path, 'utf8'), file, (rule, line) => (sites[rule] ??= []).push(line));
    if (Object.keys(sites).length) entries[file] = sites;
  }
  return entries;
}

export function boundaryInventory(root) {
  return {
    javascript: inventory(root, lib, /\.[cm]?js$/, jsRules),
    swift: inventory(root, native, /\.swift$/, (source, _file, hit) => swiftRules(source, hit)),
  };
}
