const steps = new Set(['frontmost', 'frontmost-timeout', 'snapshot-budget', 'snapshot-timeout', 'snapshot-read', 'snapshot-type',
  'activation-event', 'activation-roundtrip', 'belief-budget', 'belief-read-budget', 'belief-activation-budget', 'belief-body-budget', 'belief-timeout', 'belief-read', 'belief-type',
  'source', 'witness-age', 'active-interval', 'belief-deadline', 'belief', 'clear-belief', 'restore', 'gate-ticket', 'activation-unowned', 'belief-released',
  'text-context', 'text-element', 'text-role', 'text-window', 'text-ancestry', 'menu-fallback',
  'target-window', 'target-responder', 'target-budget', 'launch-sample',
  'element-focused', 'semantic-focus', 'semantic-read', 'turn-belief-hold', 'belief-recovery',
  'real-activation', 'menu-focus-changed', 'menu-cleanup', 'launch-focus', 'launch-budget',
  'flag-census', 'flag-budget', 'flag-identity', 'flag-relations',
  'row-focused-window', 'row-main-window', 'row-sheet', 'row-focus-changed', 'row-editor-not-editable',
  'row-security-unreadable', 'row-editor-frame', 'row-frame-count', 'row-different-row',
  'row-opener-unchanged', 'row-value-unconfirmed', 'row-read-incomplete', 'row-outline-required',
  'row-window-changed', 'row-app-dialog', 'row-focus-unreadable', 'row-backing-unconfirmed',
  'row-selection-unreadable', 'row-selection-unconfirmed', 'row-opener-focus-changed',
  'row-editor-read-partial', 'row-frame-unreadable', 'row-acted-row-changed', 'row-editor-moved',
  'row-sample-too-old', 'row-backing-conflict', 'row-backing-already-set', 'row-editor-not-focused']);
export const macFocusDiagnostics = () => [...steps].map(step => `KEY_FOCUS_UNAVAILABLE step=${step}`);
export function focusErrorStep(error) {
  const step = error?.focusStep ?? /\bstep=([a-z-]+)\b/.exec(error?.message ?? '')?.[1];
  return steps.has(step) ? step : undefined;
}
// gffx2 (05:22Z live run): Safari's focus proof for an unfocused checkout field failed on an AX read before input
// admission, so setValue refused AX_UNAVAILABLE at step set-value-send with nothing sent. Like KEY_FOCUS_UNAVAILABLE
// step=semantic-focus, it is a refusal that delivered no input (D30). The parent passes the step as valueStep.
export const unprovedValueFocus = error => error?.code === 'AX_UNAVAILABLE' && error.delivery === 'not-sent' &&
  error.retry === 'safe' && (error.step === 'set-value-send' || error.valueStep === 'set-value-send') &&
  error.parentSafety !== true && error.unhealthy !== true && error.personTookOver !== true && !(error.charactersDelivered > 0);

// The native vocabulary in DriverTree.swift contains only AX codes and presence states.
const dialogRoles = new Set(['AXWindow', 'AXDialog', 'AXAlert', 'AXScrollArea', 'AXDrawer', 'AXPopover', 'AXApplication', 'AXGroup', 'AXUnknown', 'AXTextField', 'AXTextArea', 'other']);
const dialogSubroles = new Set(['AXStandardWindow', 'AXFloatingWindow', 'AXSystemFloatingWindow', 'AXDialog', 'AXSystemDialog', 'AXUnknown', 'none', 'other']);
const dialogModalStates = new Set(['modal-true', 'modal-false', 'modal-missing', 'modal-unknown']);
const dialogTitleStates = new Set(['titled', 'untitled', 'title-unknown']);
const d21Clauses = new Set(['focus-mismatch', 'role', 'not-editable', 'secure', 'secure-unreadable', 'frame-unreadable',
  'row-zero', 'row-many', 'row-other', 'focused-window', 'main-window', 'sheet', 'window-metadata']);
const focusedWindowKinds = new Set(['other-window', 'unreadable', 'other-element']);
const rowDialogDetail = /\bstep=row-(?:app-dialog|editor-not-focused|focused-window)(?: window=([^;\s]+))?(?: d21=([^;\s]+))?(?: focusedWindow=([^;\s]+))?(?: (axerr=[a-z0-9= -]{1,121}))?;/;
export function rowDialogWindow(error) {
  const step = focusErrorStep(error);
  if (error?.code !== 'KEY_FOCUS_UNAVAILABLE' || (step !== 'row-app-dialog' && step !== 'row-editor-not-focused')) return;
  // The worker receives the parent's formatted error through IPC.
  const shape = error.dialogWindow ?? rowDialogDetail.exec(error.message ?? '')?.[1];
  if (typeof shape !== 'string' || shape.length > 80) return;
  const parts = shape.split('/');
  const [role, subrole, modal, title] = parts;
  if (parts.length === 4 && dialogRoles.has(role) && dialogSubroles.has(subrole) &&
      dialogModalStates.has(modal) && dialogTitleStates.has(title)) return shape;
}

export function rowDialogClause(error) {
  if (error?.code !== 'KEY_FOCUS_UNAVAILABLE') return;
  const clause = error.d21 ?? rowDialogDetail.exec(error.message ?? '')?.[2];
  if (rowDialogWindow(error) && d21Clauses.has(clause) ||
      focusErrorStep(error) === 'row-focused-window' && clause === 'focused-window') return clause;
}

export function rowFocusedWindowKind(error) {
  if (rowDialogClause(error) !== 'focused-window') return;
  const kind = error.focusedWindow ?? rowDialogDetail.exec(error.message ?? '')?.[3];
  if (focusedWindowKinds.has(kind)) return kind;
}

const axErrors = new Set([-25200, -25201, -25202, -25203, -25204, -25205, -25206, -25207, -25208, -25209,
  -25210, -25211, -25212, -25213, -25214, -25220, -25221, null]);
const editorRelations = new Set(['bound', 'self', 'other', 'unreadable', 'absent']);
const windowFlags = new Set(['true', 'false', 'null']);
const rowWindowVocabulary = {
  axerr: axErrors, main: new Set(['bound', 'other', 'unreadable']),
  'editor-window': editorRelations, 'editor-top': editorRelations, front: new Set(['yes', 'no', 'unknown']),
  'win-focused': windowFlags, 'win-main': windowFlags,
};
function rowWindowText(facts) {
  return Object.entries(facts).map(([key, value]) => `${key}=${value}`).join(' ');
}
export function rowWindowFacts(error, formatted = true) {
  if (rowDialogClause(error) !== 'focused-window') return;
  const text = formatted && rowDialogDetail.exec(error.message ?? '')?.[4];
  const source = error.rowWindowFacts ?? (text && Object.fromEntries(text.split(' ').map(field => field.split('='))));
  if (!source || typeof source !== 'object' || Array.isArray(source)) return;
  if (error.rowWindowFacts == null) source.axerr = source.axerr === 'null' ? null : Number(source.axerr);
  const facts = {};
  for (const [key, values] of Object.entries(rowWindowVocabulary)) {
    if (!values.has(source[key])) return;
    facts[key] = source[key];
  }
  if (error.rowWindowFacts != null || rowWindowText(facts) === text) return facts;
}

export function rowFocusDetail(error) {
  if (error?.code !== 'KEY_FOCUS_UNAVAILABLE') return '';
  const step = focusErrorStep(error);
  if (!step?.startsWith('row-')) return '';
  const window = rowDialogWindow(error);
  const clause = rowDialogClause(error);
  const kind = rowFocusedWindowKind(error);
  const facts = rowWindowFacts(error);
  return ` step=${step}${window ? ` window=${window}` : ''}${clause ? ` d21=${clause}` : ''}${kind ? ` focusedWindow=${kind}` : ''}${facts ? ` ${rowWindowText(facts)}` : ''}`;
}
