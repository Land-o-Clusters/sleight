import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameOf, textOf, visit } from './lane-source.mjs';

const directoryWalk = /^(?:readdir(?:Sync)?|opendir(?:Sync)?|glob(?:Sync|Stream)?|walk(?:Sync)?)$/;
const functionTypes = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const callName = node => nameOf(node?.property ?? node);
// Absolute paths and file URLs share this virtual root, so this also works on historical trees.
const repo = '/__lane_repo__';
const unknown = undefined;
const partialPath = prefix => ({ prefix });
const beforePartialName = text => text.slice(0, text.lastIndexOf('/') + 1);

export function directoryReferences(ast, file) {
  const scopes = new WeakMap(), calls = [], assignments = [], parameters = new Map();
  const fileArgs = [], readArgs = [], testArgs = [];
  const filePath = `${repo}/${file}`, fileDir = posix.dirname(filePath);
  const fileUrl = new URL(filePath, 'file:///');

  function declare(scope, name, value) {
    if (!scope.bindings.has(name)) scope.bindings.set(name, []);
    const values = scope.bindings.get(name);
    if (value) values.push(value);
    return values;
  }

  function binding(node) {
    for (let scope = scopes.get(node); scope; scope = scope.parent) {
      if (scope.bindings.has(node.name)) return scope.bindings.get(node.name);
    }
  }

  visit(ast, (node, parent) => {
    const outer = scopes.get(parent);
    const isFunction = functionTypes.has(node.type);
    const scope = !outer || isFunction || ['BlockStatement', 'ForOfStatement'].includes(node.type)
      ? { parent: outer, bindings: new Map(), iterable: node.type === 'ForOfStatement' ? node : null } : outer;
    scopes.set(node, scope);
    if (node.type === 'FunctionDeclaration' && node.id) declare(outer, node.id.name, node);
    if (isFunction) {
      const args = node.params.map(param => {
        const name = param.type === 'AssignmentPattern' ? param.left : param;
        return name.type === 'Identifier' ? declare(scope, name.name, param.right) : null;
      });
      parameters.set(node, args);
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
      const iterable = scope.iterable?.left === parent ? scope.iterable.right : null;
      declare(scope, node.id.name, node.init ?? iterable);
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'ArrayPattern' && scope.iterable?.left === parent) {
      // The harness name in [name, options] of Object.entries(harnesses), or a table of cases.
      const rows = scope.iterable.right;
      node.id.elements.forEach((id, index) => {
        if (id?.type === 'Identifier') declare(scope, id.name, { type: 'Column', rows, index });
      });
    }
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left.type === 'Identifier')
      assignments.push(node);
    if (node.type === 'CallExpression') calls.push(node);
    if (node.type === 'NewExpression' && callName(node.callee) === 'URL' && !directoryWalk.test(callName(parent?.callee)))
      readArgs.push(node);
    if (node.type === 'ImportExpression') fileArgs.push(node.source);
  });
  for (const node of assignments) binding(node.left)?.push(node.right);
  const walkerArgs = [];
  for (const { callee, arguments: args } of calls) {
    const local = callee.type === 'Identifier' && binding(callee)?.map(value => parameters.get(value)).filter(Boolean);
    for (const params of local || []) {
      params.forEach((values, index) => {
        if (values && args[index]) values.push(args[index]);
      });
    }
    // Local helpers are traced through their arguments to the underlying reader.
    if (directoryWalk.test(callName(callee)) && !(local?.length && /^walk/.test(callName(callee))))
      walkerArgs.push(args[0]);
    const name = callName(callee);
    if (name === 'map' && callee.object) {
      const callbacks = args[0]?.type === 'Identifier' ? binding(args[0]) : [args[0]];
      for (const callback of callbacks ?? []) parameters.get(callback)?.[0]?.push(callee.object);
    }
    if (/^(?:readFileSync|readFile)$/.test(name)) readArgs.push(args[0]);
    if (/^(?:require|fork)$/.test(name)) fileArgs.push(args[0]);
    if (/^(?:spawnSync|spawn|execFileSync|execFile)$/.test(name)) {
      fileArgs.push(args[0], args[1]);
      const argv = args[1]?.elements ?? [];
      const flag = argv.findIndex(arg => textOf(arg) === '--test');
      if (flag >= 0) {
        for (let i = flag + 1; i < argv.length; i++) {
          let first = argv[i];
          while (first?.type === 'BinaryExpression' && first.operator === '+') first = first.left;
          const option = textOf(first) ?? first?.quasis?.[0].value.cooked;
          if (['--test-name-pattern', '--test-reporter', '--import'].includes(option)) i++;
          else if (!option?.startsWith('-')) testArgs.push(argv[i]);
        }
      }
    }
  }

  function resolve(argument) {
    const active = new Set();
    let remaining = 512;
    function values(node) {
      if (!node || remaining-- <= 0) return [unknown];
      // A recursive descent through the same directory binding adds no new
      // root. With no concrete caller the empty result is still unresolved.
      if (active.has(node)) return [];
      active.add(node);
      try { return evaluate(node); }
      finally { active.delete(node); }
    }

    function combine(nodes, build) {
      let rows = [[]];
      for (const node of nodes) {
        const parts = values(node);
        if (rows.length * parts.length > 64) return [unknown];
        rows = rows.flatMap(row => parts.map(part => [...row, part]));
      }
      return rows.flatMap(build);
    }

    function evaluate(node) {
      const text = textOf(node);
      if (text !== undefined) return [text];
      if (node.type === 'Identifier') {
        if (node.name === '__dirname' && !binding(node)) return [fileDir];
        const inputs = binding(node);
        return inputs?.length ? [...new Set(inputs.flatMap(values))] : [unknown];
      }
      if (node.type === 'ArrayExpression') return node.elements.flatMap(values);
      if (node.type === 'SpreadElement') return values(node.argument);
      if (node.type === 'AwaitExpression') return values(node.argument);
      if (node.type === 'ConditionalExpression') return [...values(node.consequent), ...values(node.alternate)];
      if (node.type === 'Column') {
        const { rows, index } = node;
        const inputs = rows.type === 'Identifier' ? binding(rows) : [rows];
        return inputs?.flatMap(input => {
          if (input.type === 'ArrayExpression') return input.elements.flatMap(row => values(row?.elements?.[index]));
          if (index === 0 && callName(input.callee) === 'entries' && nameOf(input.callee.object) === 'Object') {
            const object = input.arguments[0];
            const records = object?.type === 'Identifier' ? binding(object) : [object];
            return records?.flatMap(record => record?.properties?.map(p => nameOf(p.key)) ?? [unknown]) ?? [unknown];
          }
          return [unknown];
        }) ?? [unknown];
      }
      if (node.type === 'TemplateLiteral') {
        return combine(node.expressions, parts => {
          let text = '';
          for (const [index, item] of node.quasis.entries()) {
            text += item.value.cooked;
            if (index === parts.length) return text;
            if (typeof parts[index] !== 'string') return partialPath(beforePartialName(text));
            text += parts[index];
          }
        });
      }
      if (node.type === 'BinaryExpression' && node.operator === '+') {
        return combine([node.left, node.right], ([left, right]) => {
          if (typeof left !== 'string') return left?.prefix ? left : unknown;
          return typeof right === 'string' ? left + right : partialPath(beforePartialName(left));
        });
      }
      if (node.type === 'MemberExpression') {
        const property = nameOf(node.property);
        if (node.object.type === 'MetaProperty') {
          if (property === 'url') return [fileUrl];
          if (property === 'dirname') return [fileDir];
        }
        if (property === 'pathname' || property === 'href')
          return values(node.object).map(value => value instanceof URL ? value[property]
            : value?.prefix instanceof URL ? partialPath(value.prefix[property]) : unknown);
      }
      const callee = callName(node.callee);
      if (node.type === 'NewExpression' && callee === 'URL') {
        return combine(node.arguments, ([path, base]) => {
          try {
            if (path?.prefix !== undefined) return partialPath(new URL(path.prefix || '.', base));
            if (path === unknown && base instanceof URL && base.pathname.endsWith('/')) return partialPath(base);
            return typeof path === 'string' || path instanceof URL ? new URL(path, base) : unknown;
          } catch { return unknown; }
        });
      }
      if (node.type !== 'CallExpression') return [unknown];
      if (callee === 'tmpdir') return ['/__lane_temp__'];
      if (['mkdtemp', 'mkdtempSync', 'trackTemp', 'realpath', 'realpathSync'].includes(callee))
        return values(node.arguments[0]);
      if (callee === 'registerTemp') return values(node.arguments[1]);
      if (/^readdir(?:Sync)?$/.test(callee)) return values(node.arguments[0]);
      if (callee === 'map') return nameOf(node.arguments[0]) === 'fileURLToPath'
        ? values(node.callee.object) : values(node.arguments[0]?.body);
      if (callee === 'cwd' && nameOf(node.callee.object) === 'process') return [repo];
      if (callee === 'fileURLToPath') return values(node.arguments[0]).map(value => {
        try { return value?.prefix ? partialPath(fileURLToPath(value.prefix)) : fileURLToPath(value); }
        catch { return unknown; }
      });
      if (callee === 'join' || callee === 'resolve' || callee === 'dirname') {
        return combine(node.arguments, args => {
          const unresolved = args.findIndex(value => typeof value !== 'string');
          if (unresolved !== -1) {
            if (callee === 'dirname') return unknown;
            if (args[0]?.prefix) return args[0];
            // Keep a known prefix, or a literal suffix after a caller-supplied
            // base, as review evidence. It is not a resolved directory edge.
            const known = unresolved ? args.slice(0, unresolved) : args.slice(1);
            const nextUnknown = known.findIndex(value => typeof value !== 'string');
            const parts = nextUnknown < 0 ? known : known.slice(0, nextUnknown);
            return parts.length ? partialPath(posix.join(...parts)) : unknown;
          }
          if (callee === 'dirname') return args.length ? posix.dirname(args[0]) : unknown;
          return callee === 'join' ? posix.join(...args) : posix.resolve(repo, ...args);
        });
      }
      return [unknown];
    }

    return values(argument);
  }

  const directoryRefs = new Set();
  const possibleDirectories = new Set();
  let unresolvedWalks = 0;
  for (const arg of walkerArgs) {
    const paths = resolve(arg);
    let unresolved = !paths.length;
    for (const value of paths) {
      const partial = value?.prefix !== undefined;
      let path = partial ? value.prefix : value;
      if (path instanceof URL) {
        try { path = fileURLToPath(path); } catch { path = unknown; }
      }
      if (partial) unresolved = true;
      if (typeof path !== 'string') { unresolved = true; continue; }
      const glob = path.search(/[*?[{]/);
      const prefix = glob === -1 ? path : path.slice(0, glob).replace(/[^/]*$/, '');
      for (const base of partial ? [repo] : [repo, fileDir]) {
        const relative = posix.relative(repo, posix.resolve(base, prefix));
        if (relative !== '..' && !relative.startsWith('../'))
          (partial ? possibleDirectories : directoryRefs).add(relative || '.');
      }
    }
    if (unresolved) unresolvedWalks++;
  }
  // Child entry points and file reads are graph edges, not just mentions of
  // today's diff. A fixture may itself import or assemble an affected source.
  const fileRefs = new Set(), readRefs = new Set(), fixtureRoots = new Set(), childRefs = new Set();
  let unknownChild = false;
  for (const arg of new Set([...fileArgs, ...testArgs, ...readArgs])) {
    const values = resolve(arg);
    if (!values.length && testArgs.includes(arg)) unknownChild = true;
    for (const value of values) {
      const partial = value?.prefix !== undefined;
      let path = partial ? value.prefix : value;
      if (path instanceof URL || (typeof path === 'string' && path.startsWith('file:'))) {
        try { path = fileURLToPath(path); } catch { path = unknown; }
      }
      if (testArgs.includes(arg) && (partial || typeof path !== 'string')) unknownChild = true;
      if (typeof path !== 'string' || !path || path.startsWith('-') || path.includes('\0')) continue;
      if (testArgs.includes(arg) && !partial) {
        const child = posix.relative(repo, posix.resolve(repo, path));
        if (/^(?:tests|bench|scripts)\//.test(child)) childRefs.add(child);
      }
      for (const base of [repo, fileDir]) {
        const relative = posix.relative(repo, posix.resolve(base, path));
        if (!relative || relative === '..' || relative.startsWith('../')) continue;
        if (!partial) {
          // A source inspection reads the file, not every module it imports.
          // Child entry points and assembled fixtures do carry that closure.
          if (fileArgs.includes(arg) || testArgs.includes(arg) || /^tests\/(?:fixtures|helpers)\//.test(relative))
            fileRefs.add(relative);
          else readRefs.add(relative);
        }
        else if (/^(?:tests\/(?:fixtures|helpers)|plugins\/sleight\/lib\/(?:mac-driver\/native|repl))(?:\/|$)/.test(relative))
          fixtureRoots.add(relative);
      }
    }
  }
  return { directoryRefs, possibleDirectories, unresolvedWalks, fileRefs, readRefs, fixtureRoots, unknownChild, childRefs };
}
