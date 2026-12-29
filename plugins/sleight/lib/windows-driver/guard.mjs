// All policy inputs come from the parent-owned UIA map. Action arguments are data.
import { elementLines, hasIdentifier, hasLabel } from '../document-scope.mjs';
import { paymentAction, enginePayment, macDragPaymentSource } from '../payment-gate.mjs';
import { guardWindowsClipboard } from './clipboard.mjs';
import { ACTION_METHODS } from './actions.mjs';

export function windowsGuardTree(text, focusedElement) {
  // UIA has no HTML-content role. Treat the app's content as payment scope too,
  // and translate UIA's focus flag to the common engine guard's focus record.
  let tree = text.replace(/^(\t*\d+) standard window\b/gm, '$1 HTML content');
  if (Number.isSafeInteger(focusedElement) && focusedElement >= 0) {
    const focus = elementLines(text).get(focusedElement);
    if (focus) tree += `\nThe focused UI element is ${focusedElement} ${focus}`;
  }
  return tree;
}

export function windowsDriverResult(result) {
  return { content: typeof result?.text === 'string' ? [{ type: 'text', text: result.text }] : [],
    ...(result?.window ? { _meta: { 'codex/toolSurface': { app: { appId: (result.window.aumid || result.window.image).toLowerCase() } } } } : {}) };
}

export async function guardWindowsAction({ method, args, text, focusedElement, payment, askPayment }) {
  if (!ACTION_METHODS.includes(method) || typeof text !== 'string')
    throw Object.assign(Error('WINDOWS_GUARD_UNAVAILABLE'), { code: 'WINDOWS_GUARD_UNAVAILABLE' });
  guardWindowsClipboard({ method, args, text, focusedElement });
  const rows = elementLines(text);
  const bind = target => {
    if (Array.isArray(target) || typeof target === 'number' && rows.has(target)) return target;
    const matches = [...rows].filter(([, line]) => target.id !== undefined ? hasIdentifier(line, target.id)
      : target.label !== undefined ? hasLabel(line, target.label) : typeof target.line === 'string' && line === target.line.trimStart());
    if (matches.length !== 1) throw Error('ELEMENT_NOT_FOUND');
    return matches[0][0];
  };
  if (['pressKey', 'typeText', 'paste'].includes(method)) {
    if (paymentAction(method, args) && !rows.has(focusedElement)) throw Error('WINDOWS_FOCUS_UNAVAILABLE');
  } else {
    args = args.map((arg, i) => i === 0 || method === 'drag' && i === 1 ? bind(arg) : arg);
  }
  const tree = windowsGuardTree(text, focusedElement);
  const refuse = () => {
    throw Object.assign(Error('PAYMENT_REQUIRED: confirm payment before sending input.'),
      { code: 'PAYMENT_REQUIRED', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
  };
  if (method === 'drag') {
    let source;
    for (const [index, target] of args.slice(0, 2).entries()) {
      const endpoint = enginePayment('click', [target, { dragEnd: true }], tree, payment) ??
        (macDragPaymentSource(target, tree) ? { why: 'payment-control' } : undefined);
      if (endpoint && !endpoint.allowed) refuse();
      if (index === 0) source = endpoint;
    }
    return { args, paid: source };
  }
  let paid = enginePayment(method, args, tree, payment);
  if (paid && !paid.allowed) {
    if (paid.why === 'point' || paid.why === 'unconfirmed' || !await askPayment?.(paid)) refuse();
    // A native app can have no website. Bind this answer directly to this
    // invocation and retained map, without publishing a reusable site grant.
    paid = { ...paid, allowed: 'card' };
  }
  return { args, ...paid ? { paid } : {} };
}
