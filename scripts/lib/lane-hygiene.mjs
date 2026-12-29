import { createHash } from 'node:crypto';
import { basename, posix } from 'node:path';
import { lexShell, shellSegments } from '../../plugins/sleight/hooks/shell-words.mjs';
import { javascript, nameOf, parse, sources, textOf, visit } from './lane-source.mjs';

const filePattern = /\.(?:[cm]?js|sh|zsh|bash|command|py)$/;
const shellFile = /\.(?:sh|zsh|bash|command)$/;
const processCalls = new Set(['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync']);
const shellNames = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const ambiguous = '$laneExpansion';
const variable = /[$`*?\[]/;

function commandRule(command, args, owned = new Set()) {
  command = basename(command ?? '');
  const options = args.slice(0, args.indexOf('--') === -1 ? args.length : args.indexOf('--'));
  const short = char => options.some(word => /^-[^-]/.test(word) && word.includes(char));
  if (command === 'killall') return 'PROCESS_NAME';
  if (command === 'pkill' && (short('f') || options.includes('--full'))) return 'PROCESS_PATTERN';
  if (command !== 'rm' || !(short('r') || short('R') || options.includes('--recursive')) ||
      !(short('f') || options.includes('--force'))) return;
  const operands = args.slice(args.findIndex(word => !word.startsWith('-') || word === '--'));
  if (operands.some(word => variable.test(word) && !owned.has(word))) return 'UNOWNED_RECURSIVE_REMOVE';
}

function shellRules(source, report, inherited = new Set()) {
  const owned = new Set(inherited);
  for (const item of source.matchAll(/(?:^|\n)[ \t]*(\w+)=\$\(mktemp -d (?:[^\n()]|"[^"\n]*")+\)[ \t]*(?:\|\|[ \t]*exit(?:[ \t]+\d+)?[ \t]*)?(?=\n|$)/g)) {
    // A single assignment, a failing allocation aborts the script, and cleanup expands only the owned directory.
    const [, name] = item;
    const start = item.index + item[0].length;
    const before = source.slice(0, item.index);
    if (!item[0].includes('||') && !/^set -[a-z]*e/m.test(before)) continue;
    if (new RegExp(`(?:^|[;\\s])(?:export\\s+|local\\s+)?${name}(?:\\+?=|\\s*\\[)`, 'm').test(source.slice(start))) continue;
    // An allocation must precede every use. A separate command string can borrow the caller's owned set.
    if (new RegExp(`\\$\\{?${name}\\b`).test(before)) continue;
    const quoted = new RegExp(`["]\\$\\{?${name}\\}?["]`);
    if (!source.slice(start).split('\n').filter(line => /\brm\b/.test(line) && new RegExp(`\\$\\{?${name}\\b`).test(line))
      .every(line => quoted.test(line))) continue;
    owned.add('$' + name);
    owned.add('${' + name + '}');
  }
  const { tokens, substitutions, heredocs } = lexShell(source);
  for (const { words } of shellSegments(tokens)) {
    const at = words.findIndex(word => !/^(?:[a-z_][a-z_0-9]*=|(?:command|exec|env|then|do|if|elif|else|!|sudo|time)$)/i.test(word));
    if (at < 0) continue;
    const [command, ...args] = words.slice(at);
    const rule = commandRule(command, args, owned);
    if (rule) report(rule);
    const scriptFlag = args.findIndex(word => /^-[^-]*c/.test(word));
    if (shellNames.has(basename(command)) && scriptFlag >= 0 && args[scriptFlag + 1]) shellRules(args[scriptFlag + 1], report, owned);
    if (command === 'trap' && args[0]) shellRules(args[0], report, owned);
    if (command === 'eval' && args.length) shellRules(args.join(' '), report, owned);
  }
  for (const { body } of substitutions) shellRules(body, report, owned);
  // Quoted heredocs in benchmarks sometimes hold executable shell scripts.
  for (const { body } of heredocs) if (/^#!.*\b(?:ba|z|da|k)?sh\b/.test(body)) shellRules(body, report, owned);
}

function shellText(node) {
  const literal = textOf(node);
  if (literal !== undefined) return literal;
  if (node?.type === 'TemplateLiteral') return node.quasis.map(part => part.value.cooked).join(ambiguous);
  if (node?.type === 'BinaryExpression' && node.operator === '+') return shellText(node.left) + shellText(node.right);
  return ambiguous;
}

export function unsafeCommands(source, file) {
  // Fast filter also keeps generated material without process commands out of the parser.
  if (!/\b(?:killall|pkill|rm)\b/.test(source)) return [];
  const issues = [];
  const report = (rule, line) => issues.push({ rule, line });
  if (shellFile.test(file)) shellRules(source, report);
  if (/\.py$/.test(file)) {
    // Python benchmark scripts use literal subprocess argv or shell strings.
    for (const match of source.matchAll(/(?:\bsubprocess\.(?:run|Popen|call|check_call|check_output)|\bos\.(?:system|popen))\s*\(\s*(?:\[([^\]]*)\]|(['"])(.*?)\2)/gs)) {
      const line = source.slice(0, match.index).split('\n').length;
      if (match[1]) {
        const [command, ...args] = match[1].split(',').map(value => value.trim().match(/^(['"])(.*)\1$/s)?.[2] ?? ambiguous);
        const rule = commandRule(command, args);
        if (rule) report(rule, line);
      } else shellRules(match[3], rule => report(rule, line));
    }
  }
  if (!javascript.test(file)) return issues;

  const aliases = new Map([...processCalls].map(name => [name, name]));
  const namespaces = new Set();
  const ast = parse(source, file);
  visit(ast, node => {
    if (node.type === 'ImportDeclaration' && /^(?:node:)?child_process$/.test(textOf(node.source))) {
      for (const item of node.specifiers) {
        if (item.type === 'ImportSpecifier' && processCalls.has(nameOf(item.imported)))
          aliases.set(item.local.name, nameOf(item.imported));
        else if (item.type !== 'ImportSpecifier') namespaces.add(item.local.name);
      }
    }
    if (node.type === 'VariableDeclarator' && node.init?.type === 'CallExpression' &&
        nameOf(node.init.callee) === 'require' && /^(?:node:)?child_process$/.test(textOf(node.init.arguments[0]))) {
      if (node.id.type === 'Identifier') namespaces.add(node.id.name);
      for (const item of node.id.properties ?? []) if (processCalls.has(nameOf(item.key))) aliases.set(nameOf(item.value), nameOf(item.key));
    }
  });
  visit(ast, node => {
    if (node.type !== 'CallExpression') return;
    const { callee, arguments: [command, argv, options] } = node;
    const method = aliases.get(nameOf(callee)) ?? (namespaces.has(nameOf(callee.object)) ? nameOf(callee.property) : undefined);
    if (!processCalls.has(method)) return;
    const found = rule => report(rule, node.loc.start.line);
    const fileName = textOf(command);
    if (method === 'exec' || method === 'execSync') {
      shellRules(shellText(command), found);
      return;
    }
    const args = (argv?.elements ?? []).map(shellText);
    const rule = commandRule(fileName, args);
    if (rule) found(rule);
    const scriptFlag = args.findIndex(word => /^-[^-]*c/.test(word));
    if (fileName && shellNames.has(basename(fileName)) && scriptFlag >= 0 && args[scriptFlag + 1]) shellRules(args[scriptFlag + 1], found);
    const settings = argv?.type === 'ObjectExpression' ? argv : options;
    if (settings?.properties?.some(property => nameOf(property.key) === 'shell' && property.value?.value === true))
      shellRules([shellText(command), ...args].join(' '), found);
  });
  return issues;
}

export function unownedTemps(source, file) {
  const ast = parse(source, file), parents = new Map(), names = new Map(), initializers = new Map(), calls = [];
  const tempNames = new Set(['mkdtemp', 'mkdtempSync']);
  visit(ast, (node, parent) => {
    parents.set(node, parent);
    if (node.type === 'ImportDeclaration') {
      const from = textOf(node.source);
      if (from.startsWith('.') && posix.join(posix.dirname(file), from) === 'scripts/temp-leftovers.mjs')
        for (const item of node.specifiers) names.set(item.local.name, nameOf(item.imported));
      if (/^(?:node:)?fs(?:\/promises)?$/.test(from))
        for (const item of node.specifiers) if (tempNames.has(nameOf(item.imported))) tempNames.add(item.local.name);
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
      if (!initializers.has(node.id.name)) initializers.set(node.id.name, []);
      initializers.get(node.id.name).push(node.init);
    }
    if (node.type === 'CallExpression') calls.push(node);
  });
  const cleanup = call => call?.type === 'CallExpression' ? names.get(nameOf(call.callee)) : undefined;
  const allocations = calls.filter(call => tempNames.has(nameOf(call.callee.property ?? call.callee)));
  return allocations.flatMap(call => {
    let prefixed = false;
    const seen = new Set();
    function check(node) {
      if (!node || seen.has(node)) return;
      seen.add(node);
      visit(node, part => {
        if ((textOf(part) ?? '').includes('sleight-') || part.quasis?.some(p => p.value.cooked?.includes('sleight-'))) prefixed = true;
        if (part.type === 'Identifier') for (const value of initializers.get(part.name) ?? []) check(value);
      });
    }
    check(call.arguments[0]);
    if (!prefixed) return [];
    let assignment = parents.get(call);
    let value = call;
    while (assignment?.type === 'AwaitExpression') { value = assignment; assignment = parents.get(assignment); }
    if (cleanup(assignment) === 'trackTemp' && assignment.arguments[0] === value ||
        cleanup(assignment) === 'registerTemp' && assignment.arguments[1] === value) return [];
    const binding = assignment?.type === 'VariableDeclarator' && assignment.id;
    if (binding?.type === 'Identifier' && initializers.get(binding.name)?.length === 1 && calls.some(other => {
      const helper = cleanup(other);
      return other.start > call.start && (helper === 'trackTemp' || helper === 'removeTemp' || helper === 'registerTemp') &&
        nameOf(other.arguments[helper === 'registerTemp' ? 1 : 0]) === binding.name &&
        other.arguments[helper === 'registerTemp' ? 1 : 0]?.type === 'Identifier';
    })) return [];
    return [{ rule: 'UNOWNED_SLEIGHT_TEMP', line: call.loc.start.line }];
  });
}

// Pre-existing live bench commands require an owner and a live review to change.
// Fingerprint the entire file so changes or copies get scanned again.
const existing = new Map([
  ['bench/drag-probe/build.sh', 'd35f5109cf74c683f85874a3da2d28d3455083d031e233a69eab99d4912ac6fd'],
  ['bench/fowl/as3-ab.command', 'ee33e0bd716265fce9b52e93cb54276e9ffceb236626ccc91eafc123d11af3e5'],
  ['bench/tasks.mjs', '24f82f17a1fa6d633a6938d872434195c467b38096e45a171ad07f0f0c3ca2ad'],
]);

export function checkLaneHygiene(root, addedTests = []) {
  const added = new Set(addedTests), issues = [];
  for (const [file, source] of sources(root, file => filePattern.test(file), ['scripts', 'bench', 'tests'])) {
    const hash = createHash('sha256').update(source).digest('hex');
    const commands = existing.get(file) === hash ? [] : unsafeCommands(source, file);
    for (const { rule, line } of [...commands, ...(added.has(file) ? unownedTemps(source, file) : [])])
      issues.push(`${file}${line ? ':' + line : ''}: ${rule}`);
  }
  return issues;
}
