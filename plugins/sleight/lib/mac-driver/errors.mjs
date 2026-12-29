import { targetErrorStep, textDivergenceStep } from '../repl/target-steps.mjs';
import { macTextReceiver, macTextReceiverCodes, MAC_TEXT_FILL_RECOVERY, MAC_TEXT_OPEN_RECOVERY } from './text-receiver.mjs';
import { focusErrorStep, rowFocusDetail, rowDialogClause, rowDialogWindow, rowFocusedWindowKind, rowWindowFacts } from '../repl/focus-steps.mjs';
import { identityErrorStep } from '../repl/identity-steps.mjs';
import { boundPressErrorStep } from '../repl/press-steps.mjs';
// Model-visible recovery belongs here, not in provider messages. Importing this
// module only loads the shared protocol table. RT3 formats in the parent catch,
// before IPC, and prints the returned line directly in the worker.
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from './protocol.mjs';
import { STRICT_TEXT_REFUSAL, STRICT_TEXT_CONTROL_REFUSAL } from './preserve.mjs';
import { stopRecovery } from '../../hooks/stop-notice.mjs';
import { withLauncher } from '../launcher-command.mjs';
import { pointerAdvice, pointerAdviceText, revealedImageClickUnposted } from './pointer-result.mjs';
import { safariPopupProofReason } from './refusal-diagnostics.mjs';
import { macSelectDelivery } from './select-result.mjs';
const desktopActions = Object.freeze({
  'other-desktop': 'On another desktop, use a pressable element, plain keys or text. Coordinate clicks and drags are unavailable.',
  'desktop-changed': "The person's desktop changed during this operation. Stop and tell the person before continuing.",
  'desktop-control': 'This control can move the app to another desktop. Ask the person to use it.',
  'desktop-unverified': "Glide couldn't verify that the app is unhidden and this window belongs to another desktop. Ask the person to check the window.",
  'focus-not-bound': "Keys and text go to the app's focused window, which is a different window. Use setValue on the intended text area, press its elements or ask the person to focus it.",
  'app-frontmost': 'The app is frontmost on this desktop. Ask the person to switch to a different app before working on its other desktop.',
  'window-minimized': 'The window is minimized. Ask the person to restore it before input.',
  'window-full-screen': 'Input to a full-screen window on another desktop is unavailable. Ask the person to exit full screen.',
});
export function macDesktopNotice({ code, reason } = {}) {
  if (code === 'ACTION_UNSUPPORTED' && typeof reason === 'string' && Object.hasOwn(desktopActions, reason)) return desktopActions[reason];
  if (reason === 'app-hidden' && ['IDENTITY_CHANGED', 'NO_WINDOWS_AVAILABLE'].includes(code))
    return 'The app is hidden; ask the user to unhide it on this Space, then read again.';
  if (code === 'IDENTITY_CHANGED' && reason === 'ambiguous-window')
    return 'More than one window matches on another desktop. Ask the person to separate the windows before reading again.';
  if (reason === 'desktop-unbound' && ['WINDOW_NOT_FOUND', 'IDENTITY_UNVERIFIED', 'IDENTITY_CHANGED', 'AX_UNAVAILABLE', 'STALE_ELEMENT'].includes(code))
    return "No verified match on another desktop through AXWindows, AXFocusedWindow, AXMainWindow, the focused element's AXWindow or AXChildren. Ask the person for help.";
}

export const MAC_DRIVER_NEXT = Object.freeze({
  'read-again': 'The app state may have changed.',
  'retry-safe': 'Correct the request if needed, then retry only the operation that was not sent.',
  'stop-tell-user': 'Stop this call and tell the user what prevented it.',
  'ask-user': 'Ask the user to resolve this condition before continuing.',
  'restart-helper': 'Restart the helper and acquire the app again.',
  none: 'Do not retry this operation.',
  acquisition: "Call cua.getState() for the app id. Send the actions that didn't run in a new call that starts with let <handle> = await cua.getApp(\"<app>\") and acts through that handle.",
  identity: 'For one window of an app, call select_window with the app and its exact title or file URL, then let <handle> = await cua.getApp("<app>"). Call cua.getState() if the app is unknown.',
});

const entry = (message, next, unhealthy = false) => Object.freeze({ message, next, unhealthy });
export const GLIDE_MANUAL_PURCHASE_NOTICE = 'Ask the user to click this purchase control themselves. No click was sent.';
// What a payment that wasn't sent leaves to do. step names it, since earlier steps of the same call may have gone out.
export const UNATTENDED_PAYMENT = 'Nobody was there to ask. The scheduled payment action was not sent.';
export const glidePaymentNotice = (why, step) => 'PAYMENT_REQUIRED: ' + {
  unattended: UNATTENDED_PAYMENT,
  numbered: step,
  twice: `${step} presses more than once, and a payment takes a single click, so it was not sent.`,
  typed: `${step} types and presses in one step, so it was not sent: type the text first, read the window, then press Return.`,
  unanswered: `No answer came on sleight's card, so ${step} was not sent: tell the user, and don't send it again by yourself.`,
  cancel: "The user declined this. Stop and tell them. Don't work around it. Their next message lets you ask again.",
  changed: `The page changed before ${step} could go out, so it was not sent: read the window, then send the step again. sleight may ask the user again.`,
  manual: `The page keeps changing, so ${step} was not sent. Ask the user to click it themselves.`,
}[why];
export const MAC_MENU_BELIEF_SUPERSEDED_NOTICE = 'Real activation superseded the prior menu belief; recovery posted nothing.';
export const MAC_BELIEF_RECOVERY_RELEASED_NOTICE = 'Belief or menu cleanup unconfirmed; recovery released. Read first.';
export const MAC_MENU_BELIEF_RECOVERY_NOTICE = 'The app may still believe it is active and its menu may remain open. Recovery is required before further input.';
export const MAC_INPUT_SOURCE_UNKNOWN_NOTICE = 'Input source unknown. Read the window again before continuing.';
export const MAC_TEXT_DIVERGENCE_NOTICES = Object.freeze({
  'text-receiver': 'The text receiver changed. Read the window again and locate the intended field.',
  'text-retype': 'Typing this field again was refused after a receiver change.',
  'text-value': 'The field value changed. Read the window again and check its value before typing.',
  'text-selection': 'The text selection changed. Read the window again and check the selection before typing.',
  'text-input-source': MAC_INPUT_SOURCE_UNKNOWN_NOTICE,
});

export const MAC_DRIVER_BINDING_DIAGNOSTICS = Object.freeze([
  ' step=candidates;', ' step=ambiguous;',
  ' binding cg=<number> bounds=<x>,<y>,<width>,<height> on-screen=<true|false|unknown> ax-match=<none|ambiguous|rejected>',
]);
export const MAC_DRIVER_COORDINATE_DIAGNOSTICS = Object.freeze([
  ' hit=get-pid-failed axError=<number>;',
  ' hit=foreign-pid pid=<number> bundleId=<id> sleightProcess=<class>;',
]);
export const MAC_BOUND_PRESS_DIAGNOSTIC = ' step=bound-press;';

export function macCoordinateHit(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const keys = Object.keys(value).sort().join(' ');
  if (value.case === 'get-pid-failed' && keys === 'axError case' &&
      Number.isSafeInteger(value.axError) && value.axError < 0 && value.axError >= -2147483648)
    return { case: value.case, axError: value.axError };
  if (value.case === 'foreign-pid' && keys === 'bundleId case pid sleightProcess' &&
      Number.isSafeInteger(value.pid) && value.pid >= 0 && value.pid <= 2147483647 &&
      typeof value.bundleId === 'string' && value.bundleId.length > 0 && value.bundleId.length <= 255 &&
      [...value.bundleId].every(character => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-'.includes(character)) &&
      ['host', 'helper', 'other', 'unknown'].includes(value.sleightProcess))
    return { case: value.case, pid: value.pid,
      bundleId: value.bundleId.length <= 80 ? value.bundleId : value.bundleId.slice(0, 77) + '...',
      sleightProcess: value.sleightProcess };
  return undefined;
}

export function macWindowBinding(value) {
  // Structured metadata only. Provider messages cannot supply diagnostic fields.
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(' ') !== 'axMatch bounds onScreen step windowId' ||
      !Number.isSafeInteger(value.windowId) || value.windowId <= 0 || value.windowId > 4294967295 ||
      !Array.isArray(value.bounds) || value.bounds.length !== 4 ||
      value.bounds.some(n => !Number.isFinite(n) || Math.abs(n) > 1e9) || value.bounds[2] <= 0 || value.bounds[3] <= 0 ||
      value.onScreen !== null && typeof value.onScreen !== 'boolean' ||
      !['none', 'ambiguous', 'rejected'].includes(value.axMatch) ||
      ![null, 'candidates', 'ambiguous'].includes(value.step)) return undefined;
  return { windowId: value.windowId, bounds: [...value.bounds], onScreen: value.onScreen, axMatch: value.axMatch, step: value.step };
}
export const MAC_DRIVER_TARGET_NOTICES = Object.freeze({
  TARGET_CHANGED: 'The input target changed.',
  READ_FIRST_REQUIRED: 'The previous input outcome is unverified.',
});
export const MAC_DRIVER_SENTENCES = Object.freeze({
  ...MAC_DRIVER_TARGET_NOTICES,
  // The client puts the app's name in place of "the host app" when the helper can say it.
  ACCESSIBILITY_REQUIRED: 'Allow the host app Accessibility in Privacy & Security settings. Restarting it ends threads.',
  SCREEN_RECORDING_REQUIRED: 'Allow the host app Screen Recording in Privacy & Security settings. Restarting it ends threads.',
  INVALID_PARAMS: 'The driver rejected the request arguments.',
  METHOD_NOT_FOUND: 'The requested operation is absent from this helper.',
  APP_NOT_FOUND: 'The requested app could not be found among installed apps. Call cua.getState() and use an exact app id with cua.getApp(...).',
  AMBIGUOUS_APP: 'The app selector matched multiple installed apps. Call cua.getState() and use an exact app id with cua.getApp(...).',
  LAUNCH_FAILED: 'The requested app did not finish launching.',
  NO_WINDOWS_AVAILABLE: 'The app has no window available to drive. Ask the user to open a window, then acquire it again with cua.getApp(...).',
  MENU_BELIEF_UNAVAILABLE: 'Background menu activation requires a verified window outside full screen. Stop this call until the user leaves full screen, then acquire and read the window again.',
  WINDOW_NOT_FOUND: 'The bound window is no longer available.',
  IDENTITY_CHANGED: 'The window or its owning process changed after binding.',
  IDENTITY_UNVERIFIED: 'The target\'s window identity could not be verified.',
  AX_UNAVAILABLE: 'The app did not provide a usable accessibility response.',
  AX_TIMEOUT: 'The app did not answer the accessibility request within its time budget.',
  STALE_READ: 'The target numbers belong to an earlier read.',
  STALE_ELEMENT: 'The retained target no longer matches a live element.',
  AMBIGUOUS_ELEMENT: 'More than one element matches this target.',
  PERSON_TOOK_OVER: 'The person changed the target. Read the window again, then continue from their change.',
  PERSON_HOLDS_MODIFIER: 'A person is holding a keyboard modifier. Stop this call until the user releases it.',
  SECURE_INPUT_ACTIVE: 'Secure keyboard input is active. Stop keyboard automation until the user resolves it.',
  KEY_FOCUS_UNAVAILABLE: 'The target app did not enter or leave the required keyboard focus state.',
  OPEN_VALUE_MISMATCH: 'Read the address field again.',
  DEADLINE_EXCEEDED: 'The driver did not finish within this call\'s time budget.',
  OUTPUT_LIMIT: 'The driver reply exceeded its size limit.',
  DRIVER_PROTOCOL: 'The helper reply does not satisfy the driver contract.',
  DRIVER_INTERNAL: 'The helper could not complete the operation because of an internal fault.',
  DRIVER_VERSION_MISMATCH: 'The helper and client support different driver interfaces.',
  SCREEN_LOCKED: 'The Mac session is locked and this request cannot run while locked.',
  ELEMENT_DISABLED: 'The target element is disabled.',
  ACTION_UNSUPPORTED: 'The target does not expose the requested action.',
  SECURE_FIELD: 'Stop automation for this secure field. The user must type into it.',
  VALUE_NOT_SETTABLE: 'The target does not allow its value to be set.',
  VALUE_UNREADABLE: 'The value is unreadable. Click the numbered field and type if it is a plain text field.',
  ACTION_UNCONFIRMED: 'Input was attempted, but its effect could not be confirmed.',
  CLIPBOARD_CHANGED: 'The clipboard changed during or since sleight\'s last action. sleight did not write or read it and cannot restore it.',
  CLIPBOARD_RESTORE_FAILED: 'The paste ended, but the earlier clipboard contents could not be restored.',
  PASTE_UNCONFIRMED_CLIPBOARD_HELD: 'Paste is unconfirmed, so the clipboard is being kept for the target to finish reading.',
  USER_STOPPED: 'Glide input stopped.',
  CAPTURE_TARGET_INVALID: 'The capture target is not a valid bound window.',
  CAPTURE_UNSUPPORTED: 'Window capture is unavailable on this system.',
  CAPTURE_UNAVAILABLE: 'The window capture provider returned no image.',
  CAPTURE_GEOMETRY_CHANGED: 'The window geometry changed during capture.',
  CAPTURE_SCALE_INVALID: 'The capture scale could not be reconciled with the window bounds.',
  CAPTURE_SIZE_LIMIT: 'The window image exceeds the capture size limit.',
  CAPTURE_ENCODING_FAILED: 'The window image could not be encoded.',
});

// These failures originate in the client, outside the helper's wire table.
export const MAC_DRIVER_LOCAL_ERRORS = Object.freeze({
  HAND_HOST_STARTING: entry(stopStartingMessage(), 'retry-safe'),
  HAND_HOST_UNAVAILABLE: entry('The Glide engine refused input because its Stop control host is unavailable. Run sleight-mcp --doctor.', 'stop-tell-user'),
  PLATFORM: entry('This driver requires macOS.', 'stop-tell-user'),
  DRIVER_BUSY: entry('The driver request queue is full.', 'retry-safe'),
  DRIVER_CLOSED: entry('This driver client has already closed.', 'stop-tell-user'),
  DRIVER_RESTARTED: entry('The helper was restarted while this call was pending.', 'restart-helper', true),
  DRIVER_UNAVAILABLE: entry('Mac helper not ready. Run xcode-select --install, then sleight-mcp setup.', 'stop-tell-user'),
  DRIVER_EXIT: entry('The helper exited before this call received its reply.', 'restart-helper', true),
  DRIVER_IO: entry('The helper connection failed before a complete reply arrived.', 'restart-helper', true),
  DRIVER_LINE_LIMIT: entry('A driver protocol line exceeded its size limit.', 'stop-tell-user'),
  DRIVER_UNHEALTHY: entry('The helper reported that it can no longer serve requests.', 'restart-helper', true),
  DRIVER_RETIRE_TIMEOUT: entry('The previous helper has not finished shutting down.', 'stop-tell-user', true),
});

export function stopStartingMessage(ms) {
  const estimate = Number.isFinite(ms) && ms > 0 && ms <= 600000 ? Math.ceil(ms / 1000) : undefined;
  return 'The Stop control is starting.' +
    (estimate ? ` Estimated build time is ${estimate} second${estimate === 1 ? '' : 's'}.` : '');
}

// Helper recovery comes from the same table the client validates and Swift builds.
// Sentences have no independent recovery policy that can drift from that table.
export const MAC_DRIVER_ERRORS = Object.freeze({
  ...Object.fromEntries(Object.entries(MAC_DRIVER_SENTENCES).map(([code, message]) =>
    [code, entry(message, DRIVER_CODES[code].next, DRIVER_CODES[code].unhealthy)])),
  ...MAC_DRIVER_LOCAL_ERRORS,
});

const deliveryValues = new Set(['not-sent', 'sent-unverified', 'sent-verified', 'unknown']);
const internalSteps = new Set(['input-ticket', 'semantic-action-purpose', 'semantic-write-purpose',
  'gate-ingress', 'gate-scope-ingress', 'gate-binding', 'gate-root', 'gate-busy', 'gate-expired-ticket',
  'gate-in-legacy-dispatch', 'gate-keyboard-binding', 'not-admitted', 'person-history', 'person-watch', 'registry',
  'open-address', 'open-checkout', 'open-envelope', 'open-envelope-state', 'open-field', 'open-finalizer',
  'open-keyboard-binding', 'open-read', 'open-stage', 'open-stage-gate-required', 'open-step', 'open-window',
  'pointer-plan-required', 'pointer-release-hold', 'key-release-hold', 'keyboard-plan-state', 'keyboard-plan-source',
  'keyboard-plan-edge', 'keyboard-plan-retired', 'keyboard-down-outside-gate', 'keyboard-stroke']);
// Diagnostics carry vocabulary only, never provider prose or arbitrary keys.
export const MAC_DRIVER_PARAM_FIELDS = Object.freeze(['params', 'windowId', 'processStart', 'readId', 'target', 'selector',
  'launch', 'depth', 'budgetMs', 'reuseIfUnchanged', 'menuRequests', 'menuReadId', 'args', 'read', 'personToken', 'coordinateReadId',
  'quietMs', 'capMs', 'afterReadId', 'extendForBusy', 'busyCapMs', 'includeScroll', 'waitForWindow', 'format', 'scale', 'allowLocked', 'selectOption', 'selectSequence']);
const selectReasons = new Set(['select-binding', 'select-window', 'select-transition', 'select-document',
  'select-focused-window', 'select-focus', 'select-receiver', 'select-envelope', 'select-read',
  'select-surface', 'select-sample-budget', 'select-census', 'select-option', 'select-labels',
  'select-value', 'select-census-changed', 'select-readback', 'select-direction', 'select-repeat', 'select-key-limit',
  'select-consequential-option']);
export const macSelectReason = reason => selectReasons.has(reason) ? reason : undefined;
export const MAC_DRIVER_PARAM_NOTICE = ' on <method>, field <field>';
export const MAC_DRIVER_GUARD_ARGUMENT_NOTICE = ' step=guard-arguments;';
// Only a parent-created error carries this detail. Helper prose is never trusted.
const guardArgumentErrors = new WeakMap();
export function macGuardArgumentError(message) {
  const error = Object.assign(Error(message), { code: 'INVALID_PARAMS', field: 'args',
    parentSafety: true, delivery: 'not-sent', retry: 'safe' });
  guardArgumentErrors.set(error, message);
  return error;
}
const requestMethods = [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'settle', 'personState'];
const stopReleaseNotice = 'OS delivery unconfirmed. Check held input in the app.';
export const GLIDE_ROW_RETURNED = 'Sent a release at the starting point. The row may have moved. Check the list.';
export const macDriverStopNotices = () => [stopReleaseNotice, 'Stop release record failed'];
export const GLIDE_STOP_SESSION_NOTICE = 'Stop lasts for this session; start a new session to continue.';
export const GLIDE_STOP_PERSON_NOTICE = stopRecovery(true);
export const GLIDE_INTERRUPT_NOTICE = 'The action was interrupted. Input resumes after release completes.';
const outsideWindowNotice = /* notice */ 'Target is outside the window.';
const incompleteAncestryDetail = "The target's accessibility tree is incomplete. Try another element from a read or a keyboard route.";
export const MAC_DRIVER_MENU_DETAILS = Object.freeze({
  'menu-compound': "Menu title: click the item's number; the menu need not be open.",
  'not-requested': 'Not requested.',
  'person-popup': 'Not sleight-opened. Read when closed.',
});
export const MAC_KEYBOARD_RECOVERY = Object.freeze({
  newTab: 'Click the numbered New Tab control in this read, or choose the enabled New Tab command in the menu.',
  frontmost: 'Ask the user to make this window frontmost, then read again. sleight never takes focus.',
  other: 'Read the window again; ask the user to restore its keyboard focus if needed. sleight never takes focus.',
  window: 'The bound window could not be made focused in the background. sleight never takes focus.',
});
export const PERSON_WAIT_NOTICE = 'sleight waited <ms> ms for the person to pause';
export const PERSON_POINTER_NOTICE = 'The pointer is over the target window.';
const replyShapes = new Set(['wire-json', 'wire-envelope', 'wire-result', 'wire-error-disposition', 'wire-nested-read-id',
  'read-text', 'read-window', 'read-id']);
export function personWaitNotice(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 30000
    ? PERSON_WAIT_NOTICE.replace('<ms>', String(value)) : undefined;
}

// Accept either a client Error or a protocol failure envelope. The caller marks
// action requests because a missing disposition on a lost reply proves nothing.
// Never infer non-delivery from an error code or from provider-authored wording.
export function normalizeMacDriverError(failure, { action = false, method } = {}) {
  const source = failure?.error ?? failure;
  const guardArgument = source && typeof source === 'object' ? guardArgumentErrors.get(source) : undefined;
  const known = typeof source?.code === 'string' && Object.hasOwn(MAC_DRIVER_ERRORS, source.code);
  const code = known ? source.code : 'DRIVER_PROTOCOL';
  const { message: mappedMessage, next: mappedNext, unhealthy: mappedUnhealthy } = MAC_DRIVER_ERRORS[code];
  const hasDisposition = action || source?.delivery !== undefined || source?.retry !== undefined;
  const delivery = deliveryValues.has(source?.delivery) ? source.delivery : 'unknown';
  const outsideWindow = code === 'INVALID_PARAMS' && source?.reason === 'POINT_OUTSIDE_WINDOW';
  const unsupportedDirectText = code === 'INVALID_PARAMS' && method === 'typeText' &&
    delivery === 'not-sent' && source?.reason === 'unsupported-direct-text-keys';
  const visibility = code === 'ACTION_UNSUPPORTED' && source?.reason === 'TARGET_NOT_VISIBLE' && delivery === 'not-sent'
    ? pointerAdvice(source.pointerAdvice, true) : undefined;
  const incompleteAncestry = code === 'ACTION_UNSUPPORTED' && delivery === 'not-sent' && source?.pointerRefusal === 'incomplete-ancestry';
  const reorder = code === 'ACTION_UNSUPPORTED' && source?.pointerRefusal === 'reorder';
  // Only explicit proof of non-delivery permits a safe retry. A malformed retry
  // value cannot turn sent or unknown input into a replayable operation.
  // The wire's safe disposition proves non-delivery. This structural refusal
  // still must not invite the model to repeat the same coordinate input.
  const retry = !outsideWindow && !incompleteAncestry && !visibility && !['CLIPBOARD_CHANGED', 'TARGET_CHANGED', 'READ_FIRST_REQUIRED', 'PERSON_TOOK_OVER'].includes(code) &&
    delivery === 'not-sent' && (source?.retry === undefined || source.retry === 'safe') ? 'safe' : 'read-first';
  const strictRefusal = code === 'ACTION_UNSUPPORTED' && ['unsupported', 'unsupported-controls'].includes(source?.textInput) && delivery === 'not-sent' && retry === 'safe';
  const menuRefusal = code === 'ACTION_UNSUPPORTED' && delivery === 'not-sent' && retry === 'safe' &&
    Object.hasOwn(MAC_DRIVER_MENU_DETAILS, source?.menuRefusal ?? '') ? source.menuRefusal : undefined;
  const textStep = textDivergenceStep(source);
  // The helper shares one code for a window that changed and a point with no screenshot behind it.
  const noCapture = code === 'CAPTURE_GEOMETRY_CHANGED' && source?.reason === 'CAPTURE_GEOMETRY_REQUIRED';
  const choiceReads = { 'web-choice': '', 'web-choice-on': ' It reads on.', 'web-choice-off': ' It reads off.' };
  const webChoice = code === 'VALUE_NOT_SETTABLE' && Object.hasOwn(choiceReads, source?.reason ?? '');
  const desktop = macDesktopNotice({ code, reason: source?.reason });
  const message = code === 'HAND_HOST_STARTING' ? stopStartingMessage(source.expectedCompileMs)
    : source?.leftScreen === true ? "Command-W was sent and the window was off screen when checked, but sleight couldn't confirm it closed. Read the app before going on."
    : textStep ? MAC_TEXT_DIVERGENCE_NOTICES[textStep].split('. ')[0] + '.' : strictRefusal
    ? source.textInput === 'unsupported-controls' ? STRICT_TEXT_CONTROL_REFUSAL : STRICT_TEXT_REFUSAL
    : desktop ? desktop
    : noCapture ? 'No usable screenshot for this point.'
    : webChoice ? "A web checkbox, switch or radio button can't be set by value, so nothing was sent." + choiceReads[source.reason]
    : code === 'ACTION_UNCONFIRMED' && method === 'click' && delivery !== 'not-sent'
      ? 'Delivery is uncertain. The read or picture may predate the effect. ' + (source.step === 'background-press'
        ? 'The app may be waiting to come forward and another click could crash it. If unsure, ask the person to bring it forward.'
        : 'Check the result before continuing. Do not repeat the click.')
    : outsideWindow ? outsideWindowNotice
    : unsupportedDirectText ? 'Direct typeText refuses Unicode line separators and AppKit function-key characters.'
    : code === 'AX_UNAVAILABLE' && method === 'typeText' && source.step === 'text-after-input' &&
      delivery === 'not-sent' && source.charactersDelivered === 0 && retry === 'safe' && !source.unhealthy
      ? 'The app did not answer. Read the window and, if the intended field has focus, type the text again without repeating the shortcut.'
    : visibility ? `${visibility.end} ${visibility.cause}.${visibility.coverPid ? ` Cover pid ${visibility.coverPid} (${visibility.coverBundle}).` : ''}`
    : reorder ? 'Reorder needs two targets on the same web page. Chrome and other Chromium browsers are not supported yet. No drag was sent.'
    : incompleteAncestry ? incompleteAncestryDetail
    : revealedImageClickUnposted(source, method) ? 'No target click was posted. Read the window after the reveal.'
    : menuRefusal ? MAC_DRIVER_MENU_DETAILS[menuRefusal]
    : code === 'PERSON_TOOK_OVER' && source?.personTookOver === false ? MAC_INPUT_SOURCE_UNKNOWN_NOTICE
    : code === 'USER_STOPPED' && source?.interrupted === true ? GLIDE_INTERRUPT_NOTICE
    : ['ACCESSIBILITY_REQUIRED', 'SCREEN_RECORDING_REQUIRED'].includes(code) && source.hostApp ? mappedMessage.replace('the host app', () => source.hostApp)
    : guardArgument ?? mappedMessage;
  const unhealthy = mappedUnhealthy || source?.unhealthy === true;
  let next = mappedNext;
  if (menuRefusal === 'menu-compound') next = 'read-again';
  const readRequest = requestMethods.includes(method) && !DRIVER_ACTION_METHODS.includes(method) && !action;
  const acquisition = ['getApp', 'resolveApp', 'listWindows'].includes(method) &&
    ['APP_NOT_FOUND', 'AMBIGUOUS_APP', 'NO_WINDOWS_AVAILABLE', 'WINDOW_NOT_FOUND'].includes(code);
  const permanent = ['METHOD_NOT_FOUND', 'OUTPUT_LIMIT', 'LAUNCH_FAILED', 'CAPTURE_UNSUPPORTED',
    'CAPTURE_SIZE_LIMIT', 'CAPTURE_ENCODING_FAILED', 'CAPTURE_SCALE_INVALID', 'CAPTURE_TARGET_INVALID'].includes(code);
  if (readRequest && !acquisition && next === 'none') next = permanent ? 'stop-tell-user' :
    ['APP_NOT_FOUND', 'AMBIGUOUS_APP', 'NO_WINDOWS_AVAILABLE', 'SECURE_FIELD'].includes(code) ? 'ask-user' : 'read-again';
  if (acquisition) next = code === 'NO_WINDOWS_AVAILABLE' ? 'ask-user' : 'read-again';
  if (code === 'NO_WINDOWS_AVAILABLE') next = 'ask-user';
  if (code === 'INVALID_PARAMS' && requestMethods.includes(method)) next = outsideWindow ? 'read-again' : 'retry-safe';
  if (visibility) next = visibility.route === 'none' ? 'none' : 'read-again';
  if (unhealthy && ['read-again', 'retry-safe'].includes(next)) next = 'restart-helper';
  if (hasDisposition && retry === 'read-first' && next === 'retry-safe') next = 'read-again';
  if (desktop) next = source.reason === 'desktop-changed' ? 'stop-tell-user' : source.reason === 'app-hidden' ? 'ask-user' : 'none';
  const dialogWindow = rowDialogWindow(source);
  const d21 = rowDialogClause(source);
  const focusedWindow = rowFocusedWindowKind(source);
  const windowFacts = rowWindowFacts(source);
  return Object.freeze({ code: visibility ? 'TARGET_NOT_VISIBLE' : noCapture ? 'CAPTURE_GEOMETRY_REQUIRED' : code, message, next,
    directive: reorder ? 'For native controls, plain app.drag(from,to) may work.' :
    desktop ? MAC_DRIVER_NEXT[next] : noCapture ? 'Run await app.getScreenshot() in its own call.' : webChoice ? "Click it if that isn't what you want." : outsideWindow && method !== 'scroll' ? pointerAdviceText({ route: 'point' }) :
    visibility && visibility.route !== 'none' ? pointerAdviceText(visibility) : acquisition ? MAC_DRIVER_NEXT.acquisition :
    textStep === 'text-receiver' && next === 'read-again' && source.textOpenRecovery === true ? MAC_TEXT_OPEN_RECOVERY :
    textStep && next === 'read-again' ? MAC_TEXT_DIVERGENCE_NOTICES[textStep] +
      (textStep === 'text-receiver' || textStep === 'text-retype' ? ' ' + MAC_TEXT_FILL_RECOVERY : '') :
    ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'WINDOW_NOT_FOUND'].includes(code) ? MAC_DRIVER_NEXT.identity : MAC_DRIVER_NEXT[next],
    unhealthy,
    ...code === 'DRIVER_PROTOCOL' && replyShapes.has(source?.protocolStep) ? { protocolStep: source.protocolStep } : {},
    ...code === 'DRIVER_INTERNAL' && internalSteps.has(source?.step) ? { internalStep: source.step } : {},
    ...outsideWindow || visibility ? { pointerRecovery: true } : {},
    ...guardArgument ? { guardArgument: true } : {},
    ...code === 'INVALID_PARAMS' && method === 'click' && boundPressErrorStep(source) === 'bound-press'
      ? { boundPress: true } : {},

    ...code === 'INVALID_PARAMS' && requestMethods.includes(method) ? { method,
      field: MAC_DRIVER_PARAM_FIELDS.includes(source?.field) ? source.field : 'params' } : {},
    ...['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED'].includes(code) && identityErrorStep(source) ? { identityStep: identityErrorStep(source) } : {},
    ...['IDENTITY_UNVERIFIED', 'AX_UNAVAILABLE', 'STALE_ELEMENT'].includes(code) && macWindowBinding(source?.windowBinding)
      ? { windowBinding: macWindowBinding(source.windowBinding),
        ...source.windowBinding.step ? { identityStep: source.windowBinding.step } : {} } : {},
    ...code === 'TARGET_CHANGED' && targetErrorStep(source) ? { targetStep: targetErrorStep(source) } : {},
    ...textStep === 'text-receiver' && macTextReceiver(source.textReceiver) ? { textReceiver: macTextReceiver(source.textReceiver) } : {},
    ...code === 'TARGET_CHANGED' && delivery === 'not-sent' && targetErrorStep(source) === 'coordinate-pid' && macCoordinateHit(source?.coordinateHit)
      ? { coordinateHit: macCoordinateHit(source.coordinateHit) } : {},
    ...code === 'KEY_FOCUS_UNAVAILABLE' && focusErrorStep(source) ? { focusStep: focusErrorStep(source) } : {},
    ...dialogWindow ? { dialogWindow } : {},
    ...d21 ? { d21 } : {},
    ...focusedWindow ? { focusedWindow } : {},
    ...windowFacts ? { rowWindowFacts: windowFacts } : {},
    ...code === 'KEY_FOCUS_UNAVAILABLE' && delivery === 'not-sent' && source?.reason === 'new-tab-no-claim'
      ? { newTabNoClaim: true } : {},
    ...method === 'click' && macSelectReason(source?.reason) ? { selectReason: source.reason } : {},
    ...method === 'click' ? macSelectDelivery(source) : {},
    ...code === 'STALE_ELEMENT' && delivery === 'not-sent' && safariPopupProofReason(source?.safariPopupProof)
      ? { safariPopupProof: source.safariPopupProof } : {},
    ...source?.menuBeliefUnconfirmed === true ? { menuBeliefUnconfirmed: true } : {},
    ...source?.stopHelperRetired === true ? { stopHelperRetired: true } : {},
    ...code === 'USER_STOPPED' && source?.stopHostUnavailable === true ? { stopHostUnavailable: true } : {},
    ...['posted', 'unconfirmed'].includes(source?.stopRelease) ? { stopRelease: source.stopRelease } : {},
    ...hasDisposition ? { delivery, retry } : {},
    ...source?.clipboard === 'untouched' ? { clipboard: 'untouched' } : {},
    ...code === 'TARGET_CHANGED' && delivery === 'not-sent' && ['button', 'container', 'sheet', 'dialog', 'other'].includes(source?.targetRole)
      ? { targetRole: source.targetRole } : {},
    ...strictRefusal ? { textInput: source.textInput } : {},
    ...code === 'ACTION_UNCONFIRMED' && ['unchanged', 'reverted', 'different', 'unreadable', 'over-limit', 'envelope'].includes(source?.valueReadback)
      ? { valueReadback: source.valueReadback } : {},
    ...code === 'ACTION_UNCONFIRMED' && source?.valueReadback === 'different' && typeof source?.valueNow === 'string' &&
      source.valueNow.length <= 201 && !source.valueNow.includes('\r') && !source.valueNow.includes('\n') ? { valueNow: source.valueNow } : {},
    ...typeof source?.personTookOver === 'boolean' ? { personTookOver: source.personTookOver } : {},
    ...personWaitNotice(source?.waitedForPersonMs) ? { waitedForPersonMs: source.waitedForPersonMs } : {},
    ...code === 'PERSON_TOOK_OVER' && source?.reason === 'person-pointer' ? { pointerOverTarget: true } : {},
    ...Object.fromEntries([['charactersDelivered', source?.charactersDelivered], ['charactersPosted', source?.charactersPosted]]
      .filter(([, value]) => Number.isSafeInteger(value) && value >= 0)),
    ...Object.fromEntries([['focusChanged', source?.focusChanged], ['focusRestored', source?.focusRestored],
      ['compositionBypassed', source?.compositionBypassed], ['textBeliefFallback', source?.textBeliefFallback]]
      .filter(([, value]) => typeof value === 'boolean')),
    ...code === 'AMBIGUOUS_ELEMENT' && Number.isSafeInteger(source?.matchCount) && source.matchCount >= 2 && source.matchCount <= 1_048_576
      ? { matchCount: source.matchCount } : {},
  });
}

export function formatMacDriverError(failure, options) {
  const error = normalizeMacDriverError(failure, options);
  const rowFocus = rowFocusDetail(error);
  const typedStep = error.selectReason ?? error.identityStep ?? error.focusStep ?? error.targetStep ?? error.protocolStep ?? error.internalStep;
  const step = rowFocus ? rowFocus + ';' : error.boundPress ? MAC_BOUND_PRESS_DIAGNOSTIC :
    typedStep ? ` step=${typedStep};` :
    error.guardArgument ? MAC_DRIVER_GUARD_ARGUMENT_NOTICE : '';

  // The text reports delivery of the requested click. The structured error
  // keeps the read fence for the whole action, including the completed reveal.
  const clickUnposted = revealedImageClickUnposted(failure?.error ?? failure, options?.method);
  const delivery = clickUnposted ? 'not-sent' : error.delivery;
  const disposition = delivery === undefined ? '' : ` delivery=${delivery}; retry=${error.retry};`;
  const clipboard = error.clipboard === 'untouched' ? ' clipboard=untouched;' : '';
  const takeover = error.personTookOver === undefined ? '' : ` personTookOver=${error.personTookOver};`;
  const valueReadback = error.valueReadback ? ` valueReadback=${error.valueReadback};${error.valueNow === undefined ? '' : ` valueNow=${JSON.stringify(error.valueNow)};`}` : '';
  const selectReadback = error.keysDelivered === undefined ? '' :
    ` keysDelivered=${error.keysDelivered};${error.lastValueRead === undefined ? '' : ` lastValueRead=${JSON.stringify(error.lastValueRead)};`}`;
  const popupProof = error.safariPopupProof ? ` safariPopupProof=${error.safariPopupProof};` : '';
  const matches = error.matchCount === undefined ? '' : ` matches=${error.matchCount};`;
  const menuBelief = error.menuBeliefUnconfirmed ? ' ' + MAC_MENU_BELIEF_RECOVERY_NOTICE : '';
  const stopHelper = (error.stopHostUnavailable ? ' stopHost=unavailable;' : '') + (error.stopHelperRetired || error.stopRelease ?
    ` ${error.stopHelperRetired ? 'stopHelper=retired; ' : ''}stopRelease=${error.stopRelease ?? 'unconfirmed'}; ${stopReleaseNotice}` : '');
  const text = error.textBeliefFallback === undefined && error.code !== 'USER_STOPPED' ? '' :
    ['charactersDelivered', 'charactersPosted', 'focusChanged', 'focusRestored', 'compositionBypassed', 'textBeliefFallback']
      .filter(key => Object.hasOwn(error, key)).map(key => ` ${key}=${error[key]};`).join('');
  const targetRole = error.targetRole === undefined ? '' : ` found=${error.targetRole};`;
  const pointer = (error.pointerOverTarget ? ` ${PERSON_POINTER_NOTICE}` : '') +
    ((failure?.error ?? failure)?.rowReturned === true ? ' ' + GLIDE_ROW_RETURNED : '');
  const waited = personWaitNotice(error.waitedForPersonMs);
  const keyboard = error.code === 'KEY_FOCUS_UNAVAILABLE' ? ` ${MAC_KEYBOARD_RECOVERY[error.newTabNoClaim ? 'newTab' : error.focusStep === 'frontmost' ? 'frontmost' : error.focusStep === 'target-window' ? 'window' : 'other']}` : '';
  const request = error.method ? MAC_DRIVER_PARAM_NOTICE.replace('<method>', error.method).replace('<field>', error.field) : '';
  const safeDisposition = error.next === 'none' ? disposition.replace(' retry=safe;', '') : disposition;
  const binding = error.windowBinding;
  const bindingText = binding ? ` binding cg=${binding.windowId} bounds=${binding.bounds.join(',')} on-screen=${binding.onScreen ?? 'unknown'} ax-match=${binding.axMatch}` : '';
  const hit = error.coordinateHit;
  const hitText = !hit ? '' : hit.case === 'get-pid-failed'
    ? MAC_DRIVER_COORDINATE_DIAGNOSTICS[0].replace('<number>', String(hit.axError))
    : MAC_DRIVER_COORDINATE_DIAGNOSTICS[1].replace('<number>', String(hit.pid))
      .replace('<id>', hit.bundleId).replace('<class>', hit.sleightProcess);
  const reset = error.code === 'DRIVER_PROTOCOL' && error.protocolStep
    ? ' A new JavaScript session (js_reset) is required before re-acquisition.' : '';
  // The sentences stay the same on every Mac, so the launcher's path follows the line that names it.
  const launcher = ['HAND_HOST_UNAVAILABLE', 'DRIVER_UNAVAILABLE'].includes(error.code) ? withLauncher(' Run it as sleight-mcp.') : '';
  return `sleight: ${error.code}${request}: ${error.message}${step}${safeDisposition}${bindingText}${hitText}${clipboard}${takeover}${matches}${valueReadback}${selectReadback}${popupProof}${stopHelper}${menuBelief}${text}${targetRole}${macTextReceiverCodes(error.textReceiver)}${reset} next=${error.next}: ${error.directive}${keyboard}${pointer}${launcher}${waited ? `\n${waited}` : ''}`;
}
