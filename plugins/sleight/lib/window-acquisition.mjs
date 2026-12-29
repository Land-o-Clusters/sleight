// The ChatGPT engine needs a separate select_window before the cell. Glide selects at getApp instead.
import { parseCell, walk, memberCall, literalValue, UNKNOWN } from './code-ast.mjs';

export const WINDOW_OPTION_FIX = /* notice */ 'getApp window: a literal title or file URL, in the first statement. Nothing ran.';
const WINDOW_OPTIONS_LITERAL_FIX = 'GET_APP_WINDOW_OPTIONS: Use a literal options object with a window title or file URL. Nothing ran.';

const keyName = property => property.type === 'Property' && !property.computed
  ? property.key.type === 'Identifier' ? property.key.name : property.key.value : undefined;

// The cell's first statement must be the acquisition itself, so the selection runs before anything else in the cell.
function entryCall(statement) {
  let expression = statement?.type === 'VariableDeclaration' && statement.declarations.length === 1 ? statement.declarations[0].init
    : statement?.type === 'ExpressionStatement' ? statement.expression : undefined;
  if (expression?.type === 'AssignmentExpression' && expression.operator === '=') expression = expression.right;
  if (expression?.type === 'AwaitExpression') expression = expression.argument;
  return expression;
}

// Only classify a standalone native read for the relay. The worker still runs the original cell.
export function windowLeaseRead(code) {
  if (!code.includes('getApp') || !code.includes('window') && !code.includes('url')) return code;
  const body = parseCell(code).ast?.body;
  if (body?.length !== 1) return code;
  const node = entryCall(body[0]), call = memberCall(node);
  if (call?.method !== 'getApp' || call.optional || call.receiver.name !== 'cua' || call.args.length !== 2) return code;
  const [app, options] = call.args;
  if (typeof literalValue(app) !== 'string' || options.type !== 'ObjectExpression' || options.properties.length !== 1) return code;
  const [property] = options.properties, key = keyName(property), value = property.value;
  if (property.kind !== 'init' || !['window', 'url', 'windowId'].includes(key)) return code;
  const number = literalValue(value);
  if (number === UNKNOWN && value.type !== 'Identifier') return code;
  let selector = code.slice(...app.range);
  if (key === 'windowId') {
    if (!Number.isSafeInteger(number) || number < 1) return code;
    selector = '{windowId:' + number + '}';
  }
  return code.slice(0, app.range[0]) + selector + code.slice(options.range[1]);
}

// Returns undefined when the cell has no window option, { fix } when it has one this can't run, else the selection
// arguments and the cell without the option.
export function windowAcquisition(code, windowId) {
  if (typeof code !== 'string' || !code.includes('window')) return;
  const parsed = parseCell(code);
  if (parsed.error) return; // The runtime reports the syntax error.
  const plan = planWindowAcquisition(code, parsed.ast, windowId);
  if (plan?.select) return { code: plan.code, select: plan.select };
  return plan;
}

// Launcher preflight uses the same plan and validates the rest of the cell
// while leaving the option in the source for the relay.
export function planWindowAcquisition(code, ast, windowId) {
  if (!code.includes('window')) return;
  const found = [];
  for (const node of walk(ast)) {
    if (node.type !== 'CallExpression') continue;
    const call = memberCall(node);
    if (call?.method !== 'getApp' || call.receiver.type !== 'Identifier' || call.receiver.name !== 'cua') continue;
    const options = call.args[1];
    const property = options?.type === 'ObjectExpression' && options.properties.find(p => keyName(p) === 'window');
    if (property) found.push({ node, call, options, property });
  }
  if (!found.length) return;
  if (found.length > 1 || entryCall(ast.body?.[0]) !== found[0].node) {
    const calls = [];
    for (const { call, options, property } of found) {
      const app = literalValue(call.args[0]), title = literalValue(property.value);
      if (call.args.length !== 2 || options.properties.length !== 1 || call.optional ||
          typeof app !== 'string' || !app.trim() || typeof title !== 'string' || !title.trim()) return { fix: WINDOW_OPTION_FIX };
      calls.push(`await cua.getApp(${JSON.stringify(app)}, {window:${JSON.stringify(title)}})`);
    }
    return { fix: WINDOW_OPTION_FIX + ' Start each js call separately.\n' + calls.join('\n') };
  }
  const [{ node, call, options, property }] = found;
  const app = literalValue(call.args[0]), window = literalValue(property.value);
  if (call.args.length !== 2 || node.optional ||
      typeof app !== 'string' || !app.trim() || typeof window !== 'string' || !window.trim() ||
      options.properties.filter(p => keyName(p) === 'window').length !== 1) return { fix: WINDOW_OPTION_FIX };
  if (literalValue(options) === UNKNOWN) return { fix: WINDOW_OPTIONS_LITERAL_FIX };
  const rest = options.properties.filter(p => p !== property);
  const replacement = rest.length ? `{ ${rest.map(p => code.slice(p.range[0], p.range[1])).join(', ')} }` : undefined;
  const edited = replacement ? code.slice(0, options.range[0]) + replacement + code.slice(options.range[1])
    : code.slice(0, call.args[0].range[1]) + code.slice(options.range[1]);
  const [start, end] = call.args[0].range;
  const bound = windowId === undefined ? edited :
    edited.slice(0, start) + JSON.stringify({ app, windowId }) + edited.slice(end);
  return { call: node, code: bound, select: { app, ...(window.startsWith('file://') ? { url: window } : { title: window }) } };
}
