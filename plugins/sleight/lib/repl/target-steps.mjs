// Only fixed diagnostics may cross the helper/worker boundary. Never echo provider text.
const textSteps = new Set(['text-receiver', 'text-value', 'text-selection', 'text-input-source', 'text-retype']);
const driftSteps = new Set(['text-receiver', 'text-value', 'text-selection']);
export const nativeTextDrift = Symbol('native text drift');
export const nativeInputRestrictions = Symbol('native input restrictions');
const steps = new Set([
  'coordinate-pid', 'coordinate-ancestry', 'coordinate-map-missing', 'coordinate-map-truncated',
  'coordinate-window', 'coordinate-pixels', 'coordinate-overlap', 'coordinate-unmapped-hit',
  'coordinate-object', 'coordinate-frame', 'coordinate-hit-age', 'coordinate-role', 'coordinate-attributes',
  'coordinate-capture-truncated', 'coordinate-capture-witness', 'coordinate-label',
  'keyboard-window', 'keyboard-modal', 'keyboard-responder', 'keyboard-click', 'keyboard-label', 'keyboard-menu-equivalent',
  'keyboard-stroke-plan', 'keyboard-reservation', 'window-root',
  'keyboard-command-binding', 'keyboard-command-receiver',
  'keyboard-ancestor-fields', 'keyboard-ancestor-census',
  'firefox-secure-focus', 'firefox-focus-unreadable',
  ...textSteps,
  'binding-capture', 'binding-link', 'binding-proof', 'sheet-read', 'hover-transient', 'checkout-link',
  'relay-outcome-read', 'relay-open-field', 'relay-sheet-grant', 'relay-coordinate-capture', 'relay-resume-policy', 'relay-sheet-read',
  'scroll-owner', 'web-viewport', 'field-receiver',
]);
export function textDivergenceStep(error) {
  const step = error?.code === 'TARGET_CHANGED' && targetErrorStep(error);
  return textSteps.has(step) ? step : undefined;
}
export const macTargetDiagnostics = () => [...steps].map(step => ' step=' + step + ';');
export const macTargetStep = value => steps.has(value) ? value : undefined;
export function targetErrorStep(error) {
  return error?.[nativeTextDrift]?.step ??
    macTargetStep(error?.targetStep) ?? macTargetStep(/\bstep=([a-z-]+)(?=$|[\s;:])/.exec(error?.message ?? '')?.[1]);
}

// A native D26 refusal uses its structured step. The message and any alias
// can corroborate it. Only the authenticated wire decoder can attach the record.
function parseNativeTextDrift(error, method) {
  const { delivery, retry, charactersPosted, charactersDelivered } = error;
  if (method !== 'typeText' || error.code !== 'TARGET_CHANGED') return undefined;
  const { step, targetStep, personTookOver } = error;
  const printed = [...(error.message ?? '').matchAll(/\bstep=([^\s;:]*)/g)].map(hit => hit[1]);
  if (![step, targetStep, ...printed].some(value => driftSteps.has(value))) return undefined;
  if (!driftSteps.has(step) || personTookOver !== false ||
      targetStep !== undefined && targetStep !== step || printed.some(value => value !== step)) return null;
  return Object.freeze({ step, delivery, retry, personTookOver,
    ...(charactersPosted !== undefined ? { charactersPosted } : {}),
    ...(charactersDelivered !== undefined ? { charactersDelivered } : {}) });
}

// Decode after authenticating the helper envelope. Delivery can be
// contradictory while the person and clipboard observations are still valid.
export function parseNativeInputReceipt(receipt, method, requested, successful) {
  const { delivery, charactersPosted, charactersDelivered } = receipt;
  const counts = [charactersPosted, charactersDelivered].filter(value => value !== undefined);
  // Older direct replies sometimes know only how much text was delivered.
  // The supplied counts must still agree with the request and delivery.
  const invalidCounts = counts.some(value => !Number.isSafeInteger(value) || value < 0 ||
    method === 'typeText' && (!Number.isSafeInteger(requested) || value > requested)) ||
    charactersPosted !== undefined && charactersDelivered !== undefined && charactersDelivered > charactersPosted;
  const countsContradictDelivery = delivery === 'not-sent' && counts.some(count => count !== 0);
  const textDrift = invalidCounts || countsContradictDelivery ? null : parseNativeTextDrift(receipt, successful ? undefined : method);
  const person = !successful && receipt.personTookOver === true;
  const clipboard = receipt.clipboardChanged === true;
  const completeAX = textDrift === null && method === 'typeText' && counts.some(count => count !== 0);
  const restoreStep = receipt.step === 'launch-restore', restorePending = Object.hasOwn(receipt, 'launchRestorePending');
  const restoreReadFirst = receipt.requiresRead === true && receipt.retry === 'read-first' &&
    ['not-sent', 'sent-unverified', 'unknown'].includes(delivery);
  const restoreStepAgrees = !restoreStep || receipt.code === 'KEY_FOCUS_UNAVAILABLE' &&
    receipt.focusChanged === true && receipt.focusRestored === false;
  const launchRestore = restoreStep || restorePending ? !successful && restoreStepAgrees && restoreReadFirst &&
    (!restorePending || receipt.launchRestorePending === true) : undefined;
  const restrictions = { person, clipboard, completeAX, launchRestore: launchRestore === true || receipt.launchRestorePending === true };
  return { textDrift, launchRestore, restrictions: Object.freeze(restrictions) };
}
