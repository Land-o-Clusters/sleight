import { nameOf, parse, textOf, visit } from '../../scripts/lib/lane-source.mjs';

const base = 'plugins/sleight/lib/';
const boundary = /^(?:mac-safety\.mjs|runtime-select\.mjs|repl\/client\.mjs|mac-driver\/[^/]+\.mjs)$/;

// These request objects are built by the safety path, with method selection done at runtime.
const requestBuilders = new Map([['mac-safety.mjs', new Set(['admitted'])],
  ['repl/client.mjs', new Set(['requestParams'])]]);
const driverNames = new Set(['driver', 'scheduledDriver']);

export function requestFields(files) {
  const fields = new Map();
  let allowlist = false;
  for (const [file, source] of files) {
    const relative = file.slice(base.length);
    if (!file.startsWith(base) || relative !== 'driver-client.mjs' && !boundary.test(relative)) continue;
    const ast = parse(source, file);
    const requests = [];
    const scopes = new WeakMap();
    const record = (node, name, method) => {
      if (typeof name !== 'string') throw Error(`${file}:${node.loc.start.line}: UNRESOLVED_REQUEST_FIELD`);
      fields.set(`${method ?? '*'}.${name}`, { name, method, file, line: node.loc.start.line });
    };
    visit(ast, (node, parent) => {
      if (relative === 'driver-client.mjs') {
        if (node.type !== 'VariableDeclarator' || node.id.name !== 'allowed' || node.init?.type !== 'ArrayExpression') return;
        if (allowlist) throw Error('Multiple Mac client request allowlists');
        allowlist = true;
        const readAllowlist = value => {
          if (value?.type === 'ArrayExpression') {
            for (const field of value.elements) {
              if (field.type === 'SpreadElement') readAllowlist(field.argument);
              else record(field, textOf(field));
            }
          } else if (value?.type === 'ConditionalExpression') {
            readAllowlist(value.consequent);
            readAllowlist(value.alternate);
          } else {
            throw Error('Unrecognized Mac client allowlist expression');
          }
        };
        readAllowlist(node.init);
        return;
      }
      const outer = scopes.get(parent);
      const scope = !outer || /(?:Function(?:Declaration|Expression))$/.test(node.type)
        ? { outer, definitions: new Map() } : outer;
      scopes.set(node, scope);
      for (const param of node.params ?? []) if (param.type === 'Identifier') scope.definitions.set(param.name, new Set());
      const declared = node.type === 'VariableDeclarator';
      const assigned = node.type === 'AssignmentExpression' && node.operator === '=';
      if (declared || assigned) {
        const [binding, value] = declared ? [node.id, node.init] : [node.left, node.right];
        if (binding?.type === 'Identifier' && value) {
          if (!scope.definitions.has(binding.name)) scope.definitions.set(binding.name, new Set());
          scope.definitions.get(binding.name).add(value);
          if (requestBuilders.get(relative)?.has(binding.name)) requests.push([value]);
        }
        if (binding?.type === 'MemberExpression' && requestBuilders.get(relative)?.has(binding.object.name))
          record(binding, binding.computed ? textOf(binding.property) : nameOf(binding.property));
      }
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
          driverNames.has(node.callee.object.name) && nameOf(node.callee.property) === 'request') {
        const [method, params] = node.arguments;
        if (params) requests.push([params, textOf(method)]);
      }
      if (relative === 'mac-driver/tools.mjs' && node.type === 'CallExpression' && node.callee.name === 'dispatch')
        requests.push([node.arguments[1], textOf(node.arguments[0])]);
    });
    const collect = (node, method, seen = new Set()) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (node.type === 'Identifier') {
        for (let scope = scopes.get(node); scope; scope = scope.outer) {
          if (!scope.definitions.has(node.name)) continue;
          for (const value of scope.definitions.get(node.name)) collect(value, method, seen);
          break;
        }
      } else if (node.type === 'ConditionalExpression') {
        collect(node.consequent, method, seen);
        collect(node.alternate, method, seen);
      } else if (node.type === 'ObjectExpression') {
        for (const property of node.properties) {
          if (property.type === 'SpreadElement') collect(property.argument, method, seen);
          else record(property, property.computed ? textOf(property.key) : nameOf(property.key), method);
        }
      } else if (node.type === 'ArrowFunctionExpression' && node.body.type !== 'BlockStatement') {
        collect(node.body, method, seen);
      }
    };
    for (const [value, method] of requests) collect(value, method);
  }
  if (!allowlist) throw Error('Mac client request allowlist missing');
  return [...fields.values()];
}

export function uncoveredFields(fields, frames) {
  return fields.filter(({ name, method }) =>
    !frames.some(frame => (!method || frame.method === method) && Object.hasOwn(frame.params, name)));
}
