import { targetErrorStep } from '../repl/target-steps.mjs';

const row = n => Number.isSafeInteger(n) && n >= 0 && n <= 10000;
const point = p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && Math.abs(n) <= 1e9);
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
const roleNames = new Set(['AXWindow', 'AXLayoutArea', 'AXTextArea', 'AXTextField', 'AXButton',
  'AXGroup', 'AXScrollArea', 'AXStaticText', 'AXMenu', 'AXMenuItem', 'AXMenuBar', 'AXToolbar',
  'AXApplication', 'AXWebArea', 'AXCanvas', 'AXImage', 'AXSheet', 'AXDialog', 'AXComboBox',
  'AXSecureTextField', 'AXList', 'AXTable', 'AXOutline', 'AXBrowser', 'AXLink', 'AXPopUpButton',
  'AXSlider', 'AXIncrementor', 'AXStepper', 'AXMenuButton', 'AXDateField', 'AXTimeField', 'AXColorWell',
  'AXValueIndicator', 'AXLevelIndicator', 'AXSplitter', 'AXTabGroup', 'AXSearchField', 'AXScrollBar', 'unknown']);

export function revealedImageClickUnposted(error, method) {
  return method === 'click' && error?.code === 'TARGET_CHANGED' && targetErrorStep(error) === 'coordinate-object' &&
    error.delivery === 'unknown' && error.retry === 'read-first' && error.clickPost === 'unposted';
}

// Only the parent knows which public numbers the native offsets refer to.
export function projectAdvice(advice, number) {
  if (advice?.row === undefined) return advice;
  const row = number?.(advice.row);
  return row === undefined ? { ...advice, route: 'none', row } : { ...advice, row };
}

export function projectPointer(reply, number) {
  const receipt = { ...reply.pointerReceipt };
  if (receipt.route !== 'drag') {
    receipt.scroller = number?.(receipt.scroller) ?? -1;
    if (receipt.bar !== undefined) receipt.bar = number?.(receipt.bar) ?? -1;
    if (receipt.rows) receipt.rows = receipt.rows.map(i => number?.(i)).filter(Number.isSafeInteger);
    if (receipt.advice) receipt.advice = projectAdvice(receipt.advice, number);
  }
  return { ...reply, pointerReceipt: receipt,
    notices: [...Array.isArray(reply.notices) ? reply.notices : [], pointerReceiptText(receipt)] };
}

export function imageRevealDiagnostic(record) {
  const { event, version, call, phase, targetRole, hitRole, identity, geometry, targetGeometry } = record;
  const integer = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
  if (version !== 1 || !integer(call, Number.MAX_SAFE_INTEGER) || call === 0 ||
      ![1, 2, 3, 4, 5].includes(phase) || targetRole !== 16 || !integer(hitRole, 23) ||
      !integer(identity, 2) || !integer(geometry, 4) || !integer(targetGeometry, 3)) return;
  return { event, version, call, phase, targetRole, hitRole, identity, geometry, targetGeometry };
}

export function pointerAdvice(value, projected = false) {
  if (!value || !['from', 'to', 'target'].includes(value.end) ||
      !['not-visible', 'center-hidden', 'covered', 'span', 'no-scroller', 'at-limit', 'no-safe-point', 'no-movement'].includes(value.cause) ||
      !['reveal', 'bar', 'point', 'none'].includes(value.route)) return;
  const advice = { end: value.end, cause: value.cause, route: value.route };
  if (value.route === 'reveal' || value.route === 'bar') {
    if (projected ? !Number.isSafeInteger(value.row) || value.row < 0 : !row(value.row)) return;
    advice.row = value.row;
  }
  if (value.coverPid !== undefined || value.coverBundle !== undefined) {
    if (!Number.isSafeInteger(value.coverPid) || value.coverPid < 1 || value.coverPid > 2147483647 ||
        typeof value.coverBundle !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(value.coverBundle)) return;
    advice.coverPid = value.coverPid;
    advice.coverBundle = value.coverBundle;
  }
  return advice;
}

export function pointerAdviceText(advice) {
  if (!advice) return '';
  const actions = {
    reveal: /* notice */ `Use app.performSecondaryAction(${advice.row}, "AXScrollToVisible"), then read.`,
    bar: /* notice */ `Use app.setValue(${advice.row}, value) on the scroller's own axis scroll bar with a value from 0 to 1, then read.`,
    point: /* notice */ 'Use a point from a window screenshot.',
    none: '',
  };
  return actions[advice.route];
}

export function pointerReceipt(value, method) {
  if (!value || method !== 'scroll' && method !== 'drag') return;
  const { route, effect } = value;
  if (method === 'drag') {
    if (route !== 'drag' || !['moved', 'no-change'].includes(effect) ||
        !['center', 'part'].includes(value.from) || !unit(value.share) ||
        !Array.isArray(value.points) || value.points.length !== 2 || !value.points.every(point) ||
        typeof value.destinationMoved !== 'boolean') return;
    return { route, effect, from: value.from, share: value.share, points: value.points, destinationMoved: value.destinationMoved };
  }
  if (!['wheel', 'bar'].includes(route) || !['scrolled', 'no-movement', 'value-changed'].includes(effect) ||
      value.scroller !== -1 && !row(value.scroller)) return;
  const receipt = { route, effect, scroller: value.scroller };
  if (route === 'wheel') {
    if (!['target', 'target-part', 'scroller'].includes(value.on) || !point(value.point) ||
        !unit(value.share) || !roleNames.has(value.role)) return;
    Object.assign(receipt, { on: value.on, point: value.point, share: value.share, role: value.role });
  }
  if (value.bar !== undefined) {
    if (value.bar !== -1 && !row(value.bar) || !unit(value.before) || value.after !== undefined && !unit(value.after)) return;
    Object.assign(receipt, { bar: value.bar, before: value.before, ...value.after !== undefined ? { after: value.after } : {} });
  }
  if (value.delta !== undefined) {
    if (!point(value.delta)) return;
    receipt.delta = value.delta;
  }
  if (effect === 'value-changed') {
    if (!Array.isArray(value.rows) || !value.rows.length || value.rows.length > 8 || !value.rows.every(row) ||
        !Number.isSafeInteger(value.changed) || value.changed < value.rows.length || value.changed > 10000) return;
    Object.assign(receipt, { rows: value.rows, changed: value.changed });
  }
  if (effect === 'no-movement') {
    const advice = pointerAdvice(value.advice);
    if (!advice || advice.end !== 'target' || advice.cause !== 'no-movement') return;
    receipt.advice = advice;
  }
  return receipt;
}

const number = n => String(Number(n.toFixed(3)));
const coords = pair => '(' + pair.map(number).join(', ') + ')';
const listed = n => n < 0 ? 'unlisted' : String(n);
const percent = n => Math.round(n * 100) + '%';

export const SCROLL_EFFECTS = Object.freeze({
  scrolled: /* notice */ 'scrolled',
  'no-movement': /* notice */ 'sent, no movement seen',
  'value-changed': /* notice */ 'value changed, read required',
});

export function pointerReceiptText(receipt) {
  if (receipt.route === 'drag') {
    const from = receipt.from === 'center' ? 'center' : 'part ' + percent(receipt.share);
    const effect = receipt.effect === 'moved' ? 'moved' : /* notice */ 'sent, no change seen';
    const destination = receipt.destinationMoved ? /* notice */ ' destination-moved' : '';
    return /* notice */ `Drag from ${from} ${coords(receipt.points[0])} to center ${coords(receipt.points[1])}: ${effect}.${destination}`;
  }
  const effects = {
    ...SCROLL_EFFECTS,
    'value-changed': receipt.rows?.length ? /* notice */ `value-changed (rows ${receipt.rows.join(', ')}), read required` : SCROLL_EFFECTS['value-changed'],
  };
  const effect = effects[receipt.effect], scroller = listed(receipt.scroller);
  const bar = receipt.bar === undefined ? '' : /* notice */
    `bar ${listed(receipt.bar)} ${number(receipt.before)} to ${receipt.after === undefined ? 'unverified' : number(receipt.after)}`;
  const advice = pointerAdviceText(receipt.advice);
  if (receipt.route === 'bar') {
    const route = /* notice */ `Scroll area ${scroller}, ${bar}, set through Accessibility, no wheel`;
    return `${effect}: ${route}.${advice ? ' ' + advice : ''}`;
  }
  const on = receipt.on === 'target-part' ? 'target-part ' + percent(receipt.share) : receipt.on;
  const delta = receipt.delta ? /* notice */ `frame delta ${coords(receipt.delta)}` : '';
  const measured = bar || delta;
  const route = /* notice */ `Wheel on ${on} ${coords(receipt.point)} (${receipt.role}), scroller ${scroller}`;
  return `${effect}: ${route}${measured ? ', ' + measured : ''}.${advice ? ' ' + advice : ''}`;
}
