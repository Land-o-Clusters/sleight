// Inspect the submitted cell without executing it or changing the upstream JS.
// Explicit keys and coordinates must be reviewable before any part of a batch runs.
import { literalValue, parseCell, UNKNOWN, walk } from '../../plugins/sleight/lib/code-ast.mjs';
import { validatePlan } from '../../plugins/sleight/lib/repl/plan-runner.mjs';
import { planWindowAcquisition } from '../../plugins/sleight/lib/window-acquisition.mjs';
import { checkKey } from './keys.mjs';
import { point } from './target.mjs';

const keys = new Set(['key', 'press', 'pressKey']);
const clicks = new Set(['click', 'doubleClick', 'rightClick']);
const pointers = new Set([...clicks, 'hover', 'scroll', 'drag']);
const forbidden = method => typeof method === 'string' && /clipboard|pasteboard|^(paste|modifiers)$/i.test(method);
const guarded = method => keys.has(method) || pointers.has(method) || ['run', 'openFile', 'getApp'].includes(method) || forbidden(method);
const reject = () => { throw Error('Use direct fixture operations with literal keys and points'); };

function position(value, target) {
  if (Array.isArray(value)) return point(value, target, true);
  if (value && typeof value === 'object') {
    if ('x' in value || 'y' in value) return point([value.x, value.y], target, true);
  }
  // Other values are semantic targets resolved by Glide under its fixture lease.
}

function slotApp(value, target) {
  return typeof value === 'string' && (value === target.app || value === target.bundle);
}

function windowSelector(selector, target) {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector) ||
      Object.keys(selector).some(k => k !== 'app' && k !== 'windowId') ||
      ('app' in selector && !slotApp(selector.app, target)) ||
      !Number.isSafeInteger(target.windowId) || target.windowId <= 0 ||
      ![target.windowId, String(target.windowId)].includes(selector.windowId)) reject();
}

function acquisition({ selector, expectedApp }, target) {
  if (expectedApp !== undefined && !slotApp(expectedApp, target)) reject();
  if (!slotApp(selector, target)) windowSelector(selector, target);
  // The relay consumes the title before getApp. Recheck the pinned PID,
  // sole window, frame and AX owner independently at worker dispatch.
  const { width, height } = target.bounds;
  point([width / 2, height / 2], target, true);
}

function check(method, args, target) {
  if (forbidden(method)) reject();
  if (method === 'openFile') {
    if (args.length !== 2) reject();
    glide('open_file', { path: args[0], app: args[1] }, target);
  } else if (keys.has(method)) {
    if (args.length !== 1) reject();
    checkKey(args[0]);
  } else if (pointers.has(method)) {
    if (!target.runtimeGuard && !clicks.has(method) && args[0] === UNKNOWN) reject();
    if (!target.runtimeGuard && method === 'drag' && args[1] === UNKNOWN) reject();
    position(args[0], target);
    if (method === 'drag') position(args[1], target);
  } else if (method === 'run') {
    if (args.length > 2) reject();
    const { steps } = validatePlan(...args);
    checkSteps(steps, target);
  }
}

function checkSteps(steps, target) {
  for (const step of steps) {
    switch (step.verb) {
      case 'ifVisible':
        checkSteps(step.then, target);
        checkSteps(step.else, target);
        break;
      case 'pressKey': checkKey(step.args[0]); break;
      case 'click':
        if (step.target.point) point(step.target.point, target, true);
        break;
      case 'open': case 'fill': case 'fillBatch': case 'choose':
      case 'typeText': case 'waitFor': case 'read': break;
      default: reject();
    }
  }
}

// The worker resolves JS expressions and expands plans into driver requests.
// Gate the serialized arguments before the parent's REPL client receives them.
// Leave the normal dispatch, safety policy and child ownership intact.
export function fixtureSpawn(target, fork) {
  return (...argv) => {
    const child = fork(...argv);
    const emit = child.emit.bind(child);
    child.emit = (event, message, ...rest) => {
      if (event === 'message' && message?.type === 'driver' &&
          (message.method === 'getApp' || keys.has(message.method) || pointers.has(message.method) || forbidden(message.method))) {
        try {
          if (message.method === 'getApp') acquisition(message.params, target);
          else check(message.method, message.params?.args ?? [], target);
        } catch (error) {
          if (child.connected) child.send({ type: 'driver-result', id: message.id, error: {
            code: 'H2H_FIXTURE', message: error.message, delivery: 'not-sent', retry: 'safe',
          } });
          return true;
        }
      }
      return emit(event, message, ...rest);
    };
    return child;
  };
}

function cell(code, target) {
  const { ast } = parseCell(code);
  if (!ast) reject();
  // Match the relay's actual first-statement selection before it can run.
  const plan = planWindowAcquisition(code, ast);
  if (plan && (!plan.select || !slotApp(plan.select.app, target) ||
      !target.title || plan.select.title !== target.title)) reject();
  const direct = new Map(), literals = new Map(), pointArguments = new Set();
  function argument(node) {
    pointArguments.add(node);
    if (node.type === 'Identifier' && literals.has(node.name)) node = literals.get(node.name);
    const value = literalValue(node);
    // Never mistake a partially dynamic coordinate literal for an element handle.
    if (value === UNKNOWN && (node.type === 'ArrayExpression' || node.type === 'ObjectExpression' &&
        node.properties.some(p => p.computed || !p.key || ['x', 'y'].includes(p.key.name ?? p.key.value)))) reject();
    return value;
  }
  for (const node of walk(ast)) {
    if (node.type === 'CallExpression') direct.set(node.callee, node.arguments);
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init)
      literals.set(node.id.name, node.init);
    if (node.type === 'ObjectPattern') for (const p of node.properties) {
      if (p.type === 'RestElement') continue;
      const name = p.computed ? literalValue(p.key) : p.key.name ?? p.key.value;
      if (name === UNKNOWN || guarded(name)) reject();
    }
    if (node.type === 'ImportExpression' || node.type === 'TaggedTemplateExpression') reject();
    if (node.type === 'Identifier' && (['eval', 'Function', 'Reflect'].includes(node.name) || forbidden(node.name))) reject();
    if (node.type !== 'MemberExpression') continue;
    const method = node.computed ? literalValue(node.property) : node.property.name;
    if (method === UNKNOWN && target.runtimeGuard && pointArguments.has(node)) continue;
    if (method === UNKNOWN || typeof method !== 'string' && typeof method !== 'number' ||
        ['constructor', '__proto__'].includes(method) || forbidden(method)) reject();
    if (guarded(method)) {
      if (!direct.has(node)) reject();
      const args = direct.get(node).map((arg, index) =>
        pointers.has(method) && index < (method === 'drag' ? 2 : 1) ? argument(arg) : literalValue(arg));
      if (method === 'getApp') {
        if (args.length === 2) {
          if (plan?.call.callee !== node || Object.keys(args[1]).some(k => k !== 'window')) reject();
        } else if (args.length !== 1) reject();
        if (!slotApp(args[0], target) && !(target.runtimeGuard && args[0] === UNKNOWN))
          windowSelector(args[0], target);
      } else check(method, args, target);
    }
  }
}

export function glide(name, args, target) {
  if ('toWindowId' in args || 'windowTitle' in args && args.windowTitle !== target.title) reject();
  if (name === 'select_window' && (!target.title || args.title !== target.title)) throw Error('Fixture title required');
  if (name === 'open_file' && (target.app !== 'TextEdit' || !target.document || args.path !== target.document ||
      !['TextEdit', 'com.apple.TextEdit'].includes(args.app))) reject();
  if (name === 'js') cell(args.code, target);
  if (name === 'hover') point(args.at, target, true);
  if (name === 'drag') check('drag', [args.from, args.to], target);
  return args;
}
