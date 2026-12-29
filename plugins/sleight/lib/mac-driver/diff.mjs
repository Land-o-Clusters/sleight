// giv1f (Neon 8c): a printed Value's "\:" marks are decoded with its codec, so a written "hello, ID: 9" compares equal.
import { TREE_FIELD_KEY, unescapeFieldValue as unescapeTreeValue } from '../repl/tree-value.mjs';
// Parent-owned read state. Driver observations never imply model delivery.
// Optional display diffs never replace the full parent or worker observations.
import { isPaymentTarget, windowFromText } from '../document-scope.mjs';
import { classifyConsequentialLabel, refuseClipboardLabel } from '../action-labels.mjs';
export { classifyConsequentialLabel, consequentialLabels, clipboardWriteLabels, normalizeActionLabel, MAC_CLIPBOARD_WRITE_REFUSAL } from '../action-labels.mjs';
import { verifyWindowIdentity } from '../repl/identity.mjs';
import { GUARD_MARK, GUARD_END, GUARD_OMIT_MARK, createReadCompactor, UNCHANGED_NUMBERS_CURRENT } from '../compact-reads.mjs';
import { formatMacDriverError } from './errors.mjs';
export { macDragPaymentSource } from '../payment-gate.mjs';
import { sendsFieldText } from './keys.mjs';
import { MAC_DRIVER_ROLES, macDriverRole } from './roles.mjs';
import { nativeReadSubtrees } from './protocol.mjs';
import { projectNavigationTree } from './navigation-reply.mjs';
import { decisionText, fallbackTree } from '../repl/cell-contract.mjs';
import { fieldClass } from '../action-outcomes.mjs';
import { d55ContextNames, d55Kind, highRiskFieldName, highRiskFieldNames, highRiskLabelNames, highRiskLabelRow, namesCredential } from './high-risk-field.mjs';
import { NativeIndex, NativeTree, PublicRow } from './row-space.mjs';
import { projectPointer } from './pointer-result.mjs';
import { engineSurface } from './engine-surface.mjs';
import { dragLine } from '../repl/arguments.mjs';
import { cutListNumber, selectorMatches, replayIdentity, treeRowFields, numberedTree, actionLabel, actionLabelParts, role, flagMatch, flags,
  withoutFlags, printedNumber, fieldStart, fieldBoundary } from '../tree-fields.mjs';
import { secureRow } from '../secure-field.mjs';
import { containsGrantedValue } from '../sensitive-grant.mjs';
import { BATCH_CHOICE_ROLES, batchRating, parseTree, verbTarget } from '../repl/intent-verbs.mjs';

export const MAC_DELIVERED_CONTEXT_NOTICE = 'This row was not shown in a delivered read. Use a + line or a choice from app.getAXState().';
export const MAC_STRING_TARGET_NOTICE = 'A string target needs exactly one matching ID in both reads and the same GLR1 binding.';
export const MAC_READ_REFUSAL_DETAILS = Object.freeze({
  'handle-readid': 'The handle readId does not match the retained read.',
  'worker-copy': 'A worker copy has no exact parent tree for this window in the same display.',
  'no-row': 'This row was not shown in a delivered read.',
  belief: 'This number was not shown for this row, or its context changed.',
  selector: MAC_STRING_TARGET_NOTICE,
  'no-shown-tree': 'No tree of this window was shown this turn. Read it before using its numbers.',
  'ambiguous-basis': 'A read in this cell has another element at this number or label. Read again.',
});

export const MAC_NUMBER_REMAP_NOTICE = 'sleight: <name>(N) went to element M';

const bindingKey = value => JSON.stringify([value?.windowId, value?.processStart]);
const untargeted = new Set(['typeText', 'pressKey', 'paste', 'modifiers']);
const reads = new Set(['getApp', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot',
  'getState', 'listApps', 'listWindows', 'resolveApp', 'verifyWindowIdentity', 'ping', 'health']);
const fail = (code, message = code) => { throw Object.assign(Error(message), { code, ...code === 'ELEMENT_NOT_FOUND' ? { parentSafety: true, delivery: 'not-sent', retry: 'safe' } : {} }); };
// giv1c: an intent verb never acts on a secure field. The parent refuses before any input.
const secureRefusal = () => { throw Object.assign(Error(formatMacDriverError({ code: 'SECURE_FIELD', delivery: 'not-sent', retry: 'safe' })),
  { code: 'SECURE_FIELD', parentSafety: true, delivery: 'not-sent', retry: 'safe' }); };

export { MAC_DRIVER_ROLES };
const valuePattern = new RegExp(`(^|, )Value: (.*?)(?=, (?:${TREE_FIELD_KEY}): |$)`);
const placeholderPattern = new RegExp(`(?:^|, )Placeholder: .*?(?=, (?:${TREE_FIELD_KEY}): |$)`);
// Value is metadata only after the role or an attribute separator. Label text
// such as "text field lower Value: alpha" remains identity text.
function valueMatch(body) {
  const plain = withoutFlags(body), name = role(plain);
  const offset = name && plain.startsWith(name + ' ') ? name.length + 1 : 0;
  const match = valuePattern.exec(plain.slice(offset));
  return match && { value: match[2], start: offset + match.index, length: match[0].length };
}
const shownValue = body => unescapeTreeValue(valueMatch(body)?.value);
// D8 (2026-12-02): AXSelectedText is state, like Value. The driver prints it last before Secondary Actions, in
// backticks with each backtick escaped. Only that closed shape is removed; anything else stays identity.
// giv1e (Neon 9b): a page can end a label in that shape, so only rows whose role holds an editable or web selection
// are stripped; on any other row the text stays identity (fail closed).
const selectionPattern = /(^|, )Selected text: `(?:\\`|\\(?!`)|[^\\`])*`(?=, Secondary Actions: |$)/;
const selectionRoles = /^(?:text field|search field|search text field|combo box|text area|text entry area|web area|HTML content)$/;
const withoutSelection = plain => selectionRoles.test(role(plain)) ? plain.replace(selectionPattern, '') : plain;
const selectionOf = body => selectionRoles.test(role(body)) ? selectionPattern.exec(withoutFlags(body))?.[0] ?? '' : '';
function identityText(body) {
  let plain = withoutFlags(body);
  const value = valueMatch(body);
  if (value) plain = plain.slice(0, value.start) + plain.slice(value.start + value.length);
  return withoutSelection(plain);
}
function bareRole(body) {
  const identity = identityText(body), tail = identity.slice(role(body).length).trim();
  const pieces = tail.split(fieldBoundary);
  return !pieces.some((part, i) => i === 0 && part && !fieldStart.test(part) ||
    /^(?:Description|ID|URL|Placeholder): .+/.test(part));
}
const secureField = body => /^(?:secure (?:text )?field|password (?:text )?field)(?: |,|$)/.test(withoutFlags(body));
// Exclusive-selection groups: choosing one same-role sibling changes the others.
const selectionRole = /^(?:radio button|tab|row|cell|toggle button)$/;
const modalRole = /^(?:menu|menu bar|menu bar item|menu item|sheet|dialog|alert|system dialog|popover|pop over|window|standard window|floating window|system window|dialog window|web dialog)$/;
const currencies = Intl.supportedValuesOf('currency').join('|');
const moneyFigure = new RegExp(`\\p{Sc}\\s*[-+−]?\\s*\\d|\\b(?:${currencies})\\s*[-+−]?\\s*\\d|\\d[\\d.,]*\\s*(?:${currencies})\\b|\\b\\d[\\d.,]*[.,]\\d{2}\\b`, 'iu');
const moneyOrSecret = body => moneyFigure.test(body) || /\b(?:pay|card|cc-|credit|debit|cvv|cvc|expir|iban|routing|account|ssn|passw|passcode|pin|otp|secret|security code|billing|bank|secure|checkout|place order|purchase|buy)\b/i.test(body);
// Consequential actions bind the whole tree, including their own state and later lines.
const clipboardActivation = new Set(['click', 'doubleClick', 'performSecondaryAction']);
function refuseClipboardWrite(row) {
  if (!row) return;
  const names = Object.hasOwn(row, 'label') ? [row.label] : (row.actionNames ??= actionLabelParts(row.body));
  for (const name of names) refuseClipboardLabel(name, { commands: true });
}
function selectorCandidates(lines, target, method, probe = false) {
  let matches = lines.filter(row => selectorMatches(row, target));
  if (typeof target.line === 'string' && matches.length === 1) {
    const identity = replayIdentity(target.line);
    if (target.parent !== undefined && lines[matches[0].parentIndex]?.body !== target.parent) matches = [];
    else matches = lines.filter(row => replayIdentity(row.body) === identity);
  }
  if (!probe && typeof target.line === 'string' && matches.length !== 1) {
    // Keep the legacy missing-line reply, which replay recognizes for a safe first-action retry.
    const candidates = matches.map(row => 'candidate ' + (row.number ?? row.index) + ': parent ' +
      (row.parentIndex === undefined ? 'unknown (root)' : treeRowFields(lines[row.parentIndex].body).prefix));
    const message = `sleight stopped before ${method}: ${matches.length ? matches.length + ' elements' : 'no element'} with line ` +
      JSON.stringify(target.line) + ' in this window.' + (candidates.length ? ' ' + candidates.join('; ') + '.' : '') +
      ' Use an element number or another ID from the window below.';
    throw Object.assign(Error(message), { code: 'ELEMENT_NOT_FOUND', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
  }
  if (matches.length < 2 || !['click', 'doubleClick', 'setValue'].includes(method) ||
      Object.keys(target).length !== 1 || typeof target.label !== 'string' || !target.label) return { matches };
  const control = matches.find(row => row.role === 'link' || row.role === 'button');
  if (!control || control.incomplete) return { matches };
  // Only the control's own static text is an alias for its label.
  return matches.every(row => row === control || row.role === 'text' && !row.incomplete &&
    row.parentIndex === control.index && row.depth === control.depth + 1 &&
    !flags(row.body).some(flag => ['focused', 'selected', 'selectable', 'settable'].includes(flag)) &&
    !treeRowFields(row.body).fields.some(([key]) => key === 'Secondary Actions'))
    ? { matches: [control], collapsed: true } : { matches };
}
function possibleFormEnd(row, lines) {
  if (row.role !== 'button') return false;
  // AX has no form-submit bit. A button after a form field in a shared
  // ancestor may end that form, even through wrappers or before another button.
  // Ambiguity binds it too, rather than trusting an empty/malformed label.
  for (let parent = row.parentIndex; parent !== undefined; parent = lines[parent].parentIndex) {
    if (lines.slice(parent + 1, row.index).some(line =>
      /^(?:text field|secure text field|text area|text entry area|search field|search text field|combo box|checkbox|check box|radio button|switch|toggle button|pop up button|menu button|slider|stepper)$/.test(line.role))) return true;
  }
  return false;
}
function consequentialTarget(row, lines) {
  const { body, parents } = row;
  if (isPaymentTarget(body, parents)) return true;
  // Match the shown label and Description (and a control's Value), as the
  // existing submit rules do. Help, IDs and secondary-action names are metadata.
  const labels = [body, ...parents.slice(-2).filter(parent => /^(?:button|link|container|group)\b/.test(parent))];
  return labels.some(line => {
    const classification = classifyConsequentialLabel(actionLabel(line));
    return classification === 'boundary' || classification === 'unknown' && line === body && possibleFormEnd(row, lines);
  });
}
// DriverTree emits () only before a parenthesized label or one that extends the role.
function emptyState(body, kind) {
  if (!kind || !body.startsWith(kind + ' () ')) return false;
  const plain = kind + body.slice(kind.length + 3), extended = macDriverRole(plain);
  return plain[kind.length + 1] === '(' || extended.length > kind.length && plain[extended.length] !== '(';
}
// A row's own name as a { label } selector reads it: the title, else the Description.
function rowName(body, kind) {
  const start = emptyState(body, kind) ? kind.length + 3 : (kind ?? role(body)).length;
  const parts = withoutFlags(body).slice(start).replace(/^,? /, '').split(fieldBoundary);
  const title = parts.find((part, i) => i === 0 && !fieldStart.test(part));
  return (title || parts.find(part => part.startsWith('Description: '))?.slice(13) || '').replace(/\s+/g, ' ').trim();
}

// Neon 6a inspects up to three labeled siblings. D30 checks every sibling label up to the previous control,
// including metadata-only labels and labels on decorative rows.
const siblingLabels = (row, lines, checkout = false) => {
  const labels = [];
  let labeledSiblings = 0;
  for (let i = row.index - 1; i > (row.parentIndex ?? -1); i--) {
    const sibling = lines[i];
    if (sibling.parentIndex !== row.parentIndex || sibling.depth !== row.depth) continue;
    const decorative = sibling.role === 'separator' || sibling.role === 'image';
    if (decorative && !checkout) continue;
    if (!decorative && !/^(?:text|heading|group|container|layout item)$/.test(sibling.role)) break;
    const label = lines.slice(i, sibling.end)
      .filter(at => at === sibling || at.role === 'text')
      .filter(at => checkout || /[\p{L}\p{N}]/u.test(rowName(at.body)));
    labels.push(...label.map(at => at.body));
    if (!checkout && label.length && ++labeledSiblings === 3) break;
  }
  return labels;
};
const fieldAncestors = row => row.parents.slice(1).filter(parent => !/^(?:web area|HTML content)$/.test(role(parent)));
const fieldContext = (row, lines) => [...fieldAncestors(row), ...siblingLabels(row, lines)];
function precedingFieldLabel(row, lines) {
  const staticText = /^(?:static )?text$/;
  const wrapper = /^(?:group|container|layout item)$/;
  let seen = 0;
  for (let i = row.index - 1; i > (row.parentIndex ?? -1); i--) {
    const sibling = lines[i];
    if (sibling.parentIndex !== row.parentIndex || sibling.depth !== row.depth) continue;
    if (/^(?:separator|image|heading)$/.test(sibling.role) && sibling.end === i + 1) continue;
    let label = sibling;
    if (wrapper.test(sibling.role) && !rowName(sibling.body) && sibling.end === i + 2 &&
        staticText.test(lines[i + 1].role)) label = lines[i + 1];
    if (!staticText.test(label.role) || label.end !== label.index + 1) break;
    if (highRiskLabelRow(label.body)) return true;
    if (++seen === 3) break;
  }
  return false;
}
function highRiskTarget(row, lines) {
  return highRiskFieldName(row.body) ||
    fieldAncestors(row).some(label => highRiskLabelRow(label, true) || secureAncestorName(label)) ||
    precedingFieldLabel(row, lines);
}
function secureAncestorName(body) {
  // The ancestor can contribute security labels and role signals, but a
  // mask in its Value describes the ancestor's value alone.
  const { prefix, label, fields } = treeRowFields(body);
  if (!fields.some(([key]) => key === 'Value')) return fieldClass(body).secure;
  const names = fields.filter(([key]) => key !== 'Value').map(([key, value]) => key + ': ' + value);
  return fieldClass(names.length ? prefix + (label ? ', ' : ' ') + names.join(', ') : prefix).secure;
}
const describeHandle = (name, row, lines) => {
  const field = fieldClass(row.body), context = fieldContext(row, lines);
  return { handle: name, row: row.number ?? row.index, secure: handleSecure(row, field), ...securityCodeField(row, lines) ? { securityCode: true } : {},
    sensitive: field.sensitive || context.some(parent => fieldClass(parent).sensitive || fieldClass(parent).secure),
    highRisk: highRiskTarget(row, lines) };
};

const batchClickAllowed = (row, lines) => (BATCH_CHOICE_ROLES.includes(row.role) || row.role === 'image') &&
  !consequentialTarget(row, lines) && !flags(row.body).includes('disabled') &&
  // An image can sit inside the control it activates. Check all of its
  // actionable ancestors, including wrappers beyond the ordinary label context.
  (row.role !== 'image' || row.parents.every(parent =>
    !/^(?:button|link|menu item|toggle button|checkbox|radio button|switch)\b/.test(parent) &&
    classifyConsequentialLabel(actionLabel(parent)) !== 'boundary'));

const editableField = /^(?:.*\bfield|text (?:entry )?area|combo box)$/;
const privateField = (row, lines) => highRiskTarget(row, lines) ||
  handleSecure(row, fieldClass(row.body)) && !secureField(row.body);
const sensitiveWriteRow = (row, lines, includeSecure) => row && editableField.test(row.role) &&
  highRiskTarget(row, lines) && (includeSecure || !handleSecure(row, fieldClass(row.body)));

function sensitiveWriteRows(text, { lines, numbers }, number, useFocus, includeSecure = false) {
  if (!useFocus) return Boolean(sensitiveWriteRow(lines[numbers.get(number)], lines, includeSecure));
  const focus = /^The focused UI element is (\d+) (.*)$/m.exec(text);
  if (focus && editableField.test(role(focus[2])) && highRiskFieldName(focus[2]) &&
      (includeSecure || !fieldClass(focus[2]).secure)) return true;
  const focusedIndex = numbers.get(Number(focus?.[1]));
  return lines.some(row => (flags(row.body).includes('focused') || row.index === focusedIndex) &&
    sensitiveWriteRow(row, lines, includeSecure));
}

export function sensitiveInputTarget(method, args, params, text, read) {
  const focused = sendsFieldText(method, args);
  if (method !== 'setValue' && !focused) return false;
  const target = method === 'setValue' ? args[0] : params.target;
  // Standalone excerpts keep their printed selectors. Retained native read
  // maps still require contiguous numbers and use the existing parse cache.
  return sensitiveWriteRows(text, numberedTree(text, read, read === undefined), target, focused && target === undefined, true);
}

// A row's names: its title and named attributes, without the Value someone typed or the URL.
const nameText = body => {
  const { label, fields } = treeRowFields(body);
  return [label, ...fields.filter(([key]) => !['Value', 'URL'].includes(key)).map(([, name]) => name)].join(' ');
};
function d55RowKind(row, lines) {
  // D60: "Password, passcode, PIN, one-time-code and recovery-code fields stay refused." Any name source saying so, in
  // any spelling, rules the field out (Astra review 4, finding 3).
  if (namesCredential(nameText(row.body))) return undefined;
  const names = [...highRiskFieldNames(row.body)];
  for (const ancestor of fieldAncestors(row)) {
    if (secureAncestorName(ancestor) || namesCredential(nameText(ancestor))) return undefined;
    names.push(...highRiskLabelNames(ancestor, true), ...d55ContextNames(ancestor));
  }
  const staticText = /^(?:static )?text$/, wrapper = /^(?:group|container|layout item)$/;
  let seen = 0;
  for (let i = row.index - 1; i > (row.parentIndex ?? -1); i--) {
    const sibling = lines[i];
    if (sibling.parentIndex !== row.parentIndex || sibling.depth !== row.depth) continue;
    if (/^(?:separator|image|heading)$/.test(sibling.role) && sibling.end === i + 1) {
      if (namesCredential(sibling.body)) return undefined;
      continue;
    }
    let label = sibling;
    if (wrapper.test(sibling.role) && !rowName(sibling.body) && sibling.end === i + 2 && staticText.test(lines[i + 1].role)) label = lines[i + 1];
    if (staticText.test(label.role) && namesCredential(label.body)) return undefined;
    if (!staticText.test(label.role) || label.end !== label.index + 1) break;
    names.push(...highRiskLabelNames(label.body));
    if (++seen === 3) break;
  }
  const kinds = names.map(d55Kind);
  return kinds.length && kinds.every(kind => kind !== undefined && kind === kinds[0]) ? kinds[0] : undefined;
}
// D60 (owner, 2026-12-09), word for word: "D55 covers card security codes too. A field named CVC, CVV, CID or "security
// code" in a card form on the site the user's message gives may take the exact code from that message. Glide doesn't
// read it back or show it in results. Password, passcode, PIN, one-time-code and recovery-code fields stay refused, and
// the purchase itself still stops at the payment gate." Such a field reads secure here only because of that name, so
// it counts as a high-risk field like the card number: not when anything else about it (a secure role, a mask, another
// secret's name, a secure ancestor) says secure, and only in a web document that also holds a card-number field.
const securityCodeWords = /\b(?:card )?security code\b|\bcv[cv]2?\b|\bcid\b/giu;
// The card form (Astra review 4, findings 1 and 2): the nearest card-number field before the field in its own frame
// document (Sonnet review 4, finding 2), with nothing between them but that card's other fields (expiry, security code,
// cardholder name; none of the field's own kind) and no button or link, which would end one form and start another.
// Returns that card-number row, whose value must be empty or the message's card.
const cardholder = /\b(?:name on (?:the )?card|card ?holder(?: name)?)\b/iu;
const formBreak = /^(?:button|link|checkbox|radio button|switch|toggle button)$/;
function formCard(row, lines) {
  let area = lines[row.parentIndex];
  while (area && !/^(?:web area|HTML content)$/.test(area.role)) area = lines[area.parentIndex];
  if (!area) return undefined;
  const sameDocument = other => {
    let at = lines[other.parentIndex];
    while (at && !/^(?:web area|HTML content)$/.test(at.role)) at = lines[at.parentIndex];
    return at === area;
  };
  const kind = d55RowKind(row, lines);
  // One card form per frame document (Astra review 5, finding 1: two forms side by side on one page): every editable
  // field in the document is that card's (number, expiry, code, cardholder name), with exactly one card-number field.
  const kinds = lines.slice(area.index + 1, area.end).filter(other => sameDocument(other) && editableField.test(other.role))
    .map(other => d55RowKind(other, lines) ?? (cardholder.test(nameText(other.body)) ? 'cardholder' : undefined));
  if (kinds.some(other => !['card-number', 'card-expiry', 'card-security-code', 'cardholder'].includes(other)) ||
      kinds.filter(other => other === 'card-number').length !== 1) return undefined;
  for (let i = row.index - 1; i > area.index; i--) {
    const other = lines[i];
    if (!sameDocument(other)) continue;
    if (formBreak.test(other.role)) return undefined;
    if (!editableField.test(other.role)) continue;
    const otherKind = d55RowKind(other, lines);
    // A secure card-number field hides its value, so it can't show that it holds the message's card (Sonnet review 5).
    if (otherKind === 'card-number') return handleSecure(other, fieldClass(other.body)) ? undefined : other;
    if (otherKind === kind) return undefined;
  }
  return undefined;
}
function securityCodeField(row, lines) {
  if (!editableField.test(row.role) || secureField(row.body) || row.parents.some(secureField) || !fieldClass(row.body).secure ||
      fieldClass(row.body.replace(securityCodeWords, 'x')).secure || row.parents.some(parent => fieldClass(parent).secure)) return false;
  return Boolean(formCard(row, lines));
}

const treeBody = /^(?:[+-] )?(?:The focused UI element is )?\s*\d+ (.*)$/;
const privateAttribute = (key, value, values) => values.has(value) ||
  key === 'Selected text' && values.has(value.slice(1, -1));
export function matchesPrivateFieldText(line, values) {
  if (values.has(line.trim())) return true;
  const body = treeBody.exec(line)?.[1];
  if (!body) return false;
  const { label, fields } = treeRowFields(body);
  return values.has(label) || fields.some(([key, value]) => privateAttribute(key, value, values));
}

// A reveal, reflow or navigation can change every field identifier. Once
// protection starts, it covers the entire binding, including this read.
const protectedField = body => secureRow(body) || body.includes('<redacted>') || fieldClass(body).secure;
function hasProtectedField(text, lines) {
  const focus = /^The focused UI element is \d+ (.*)$/m.exec(text)?.[1];
  return focus && editableField.test(role(focus)) && protectedField(focus) ||
    lines.some(row => editableField.test(row.role) && (protectedField(row.body) ||
      row.parents.some(parent => secureRow(parent, { maskedValue: false })) ||
      fieldContext(row, lines).some(label => fieldClass(label).secure)));
}

function projectFields(text, display) {
  return text.replace(/^(\t*|The focused UI element is )(\d+) (.*)$/gm, (line, prefix, number, body) => {
    if (!editableField.test(role(body))) return line;
    const { prefix: name, label, fields } = treeRowFields(body);
    const hide = key => key === 'Value' || key === 'Selected text';
    if (!fields.some(([key]) => hide(key))) return line;
    const attrs = fields.map(([key, value]) => key + ': ' + (hide(key) ? '[value hidden]' : value));
    const projected = prefix + number + ' ' + name + (label ? ', ' : ' ') + attrs.join(', ');
    if (!prefix.startsWith('The focused')) display.set(Number(number), projected);
    return projected;
  });
}

function projectPrivateFieldText(line, values) {
  if (!values.size) return line;
  if (values.has(line.trim())) return 'sleight: line withheld.';
  const body = treeBody.exec(line)?.[1];
  if (!body) return line;
  const { label, prefix, fields } = treeRowFields(body);
  if (values.has(label)) return 'sleight: line withheld.';
  if (!fields.some(([key, value]) => privateAttribute(key, value, values))) return line;
  const attrs = fields.map(([key, value]) => key + ': ' +
    (privateAttribute(key, value, values) ? '[value hidden]' : value)).join(', ');
  return line.slice(0, -body.length) + prefix + (label ? ', ' : ' ') + attrs;
}

// D5 works from the parent-owned tree and its prior observations. If a sensitive
// receiver disappears or changes identity, the display cannot prove a safe tree.
// The original observations still drive verification.
// D55: `granted` holds the values a grant admitted this turn. Any automatic line that contains one, even inside longer
// page text, is withheld, and a read that reflects one counts as populated (its screenshot stays private).
export function actionResultPrivacy(text, earlier, scans, granted = new Set(), displayText = text) {
  if (typeof text !== 'string') return;
  const reflected = [...granted].filter(value => containsGrantedValue(text, value));
  const scan = value => {
    if (scans.has(value)) return scans.get(value);
    const { lines } = numberedTree(value);
    const fields = lines.filter(row => editableField.test(row.role));
    const sensitive = fields.filter(row => privateField(row, lines));
    const footer = /^The focused UI element is (\d+) (.*)$/m.exec(value);
    if (footer && editableField.test(role(footer[2])) && !sensitive.some(row => row.index === Number(footer[1]))) {
      const body = footer[2];
      if (highRiskFieldName(body) || fieldClass(body).secure && !secureField(body)) sensitive.push({
        body, index: Number(footer[1]), role: role(body), depth: 0, parents: [], text: footer[0],
      });
    }
    const facts = { lines, sensitive, footer };
    scans.set(value, facts);
    return facts;
  };
  const previous = [...new Set(earlier.filter(value => typeof value === 'string' && value !== text))].map(scan);
  const prior = previous.flatMap(view => view.sensitive);
  const { lines, sensitive, footer } = scan(text);
  if (!prior.length && !sensitive.length && !reflected.length) return;
  const ambiguous = prior.some(row => sensitive.filter(next => fingerprint(next) === fingerprint(row)).length !== 1);
  const hidden = ambiguous ? [...lines, ...sensitive] : sensitive;
  const secrets = new Set();
  const priorFocus = previous.flatMap(view => view.footer && view.sensitive.some(row => row.index === Number(view.footer[1]))
    ? [view.footer[2]] : []);
  const focusHidden = footer && (ambiguous || hidden.some(row => row.index === Number(footer[1])));
  const populated = reflected.length > 0 || sensitive.some(row => Boolean(shownValue(row.body))) ||
    ambiguous && lines.some(row => editableField.test(row.role) && shownValue(row.body) && prior.some(before =>
      row.index === before.index && row.depth === before.depth && row.role === before.role &&
      row.parents.join('\n') === before.parents.join('\n'))) ||
    Boolean(footer && sensitive.some(row => row.index === Number(footer[1])) && shownValue(footer[2]));
  for (const body of [...prior.map(row => row.body), ...hidden.map(row => row.body), ...priorFocus, ...focusHidden ? [footer[2]] : []]) {
    const values = [valueMatch(body)?.value, selectionPattern.exec(body)?.[0].replace(/^,? ?Selected text: `|`$/g, '')];
    for (const value of values) if (value) {
      const decoded = unescapeTreeValue(value);
      secrets.add(value);
      if (decoded) {
        secrets.add(decoded);
        secrets.add(JSON.stringify(decoded).slice(1, -1));
      }
    }
  }
  for (const value of reflected) secrets.add(value);
  const bodies = new Map(hidden.map(row => [row.index, row.role]));
  // The projection may have public numbers. Its order is still the native order.
  let offset = -1;
  const projected = ambiguous ? '' : displayText.split('\n').map(line => {
    const row = /^(\t*)(\d+) /.exec(line);
    if (row && bodies.has(++offset)) return row[0] + bodies.get(offset) + ' [value hidden]';
    if (footer && line.startsWith('The focused UI element is ') && (ambiguous || bodies.has(Number(footer[1]))))
      return 'sleight: focused field value hidden.';
    const title = /^Window: "(.*)", App:/.exec(line)?.[1];
    if (title !== undefined && secrets.has(title)) return 'Window: "[value hidden]", App: withheld.';
    if (reflected.some(value => containsGrantedValue(line, value))) return 'sleight: line withheld.';
    return projectPrivateFieldText(line, secrets);
  }).join('\n');
  // Any copy left after the line projection, wrapped across lines or beside a masked intact copy, withholds the read
  // (Astra review 3, finding 12).
  const left = reflected.some(value => containsGrantedValue(projected, value));
  return { projected: left ? '' : projected, secrets, populated };
}

// Resolve any remaining selectors before policy and send the same numbers.
export function resolveMacPolicyTargets(method, args, text, read) {
  const resolved = [...args];
  if (untargeted.has(method)) return resolved;
  for (const index of method === 'drag' ? [0, 1] : [0]) {
    const target = resolved[index];
    if (!target || typeof target !== 'object' || Array.isArray(target)) continue;
    if (!dragLine(method, target) && (Object.keys(target).length !== 1 || !['focused', 'id', 'label', 'line'].some(key => Object.hasOwn(target, key)))) fail('INVALID_PARAMS');
    const { lines } = numberedTree(text, read);
    const candidates = target.focused === true ? lines.filter(row => flags(row.body).includes('focused'))
      : selectorCandidates(lines, target, method).matches;
    if (candidates.length !== 1) fail('ELEMENT_NOT_FOUND');
    resolved[index] = candidates[0].index;
  }
  return resolved;
}

const plainSurface = /^(?:sheet|dialog|alert|popover|pop over|system dialog|dialog window|web dialog)$/;
export function plainWebRevealPress(read, number) {
  if (!Number.isSafeInteger(number) || typeof read.text !== 'string' || read.truncated !== false || read.incompleteSubtrees?.length) return false;
  if (!/^\t+\d+ web area(?=[ ,]|$)/m.test(read.text)) return false;
  let lines;
  try { ({ lines } = numberedTree(read.text, read)); } catch { return false; }
  const row = lines[number];
  return !!row && row.parents.some(parent => role(parent) === 'web area') &&
    classifyConsequentialLabel(actionLabel(row.body)) === 'clear' &&
    !lines.slice(row.index, row.end).some(part => consequentialTarget(part, lines) || secureField(part.body)) &&
    !lines.some(line => plainSurface.test(line.role) || line.role === 'menu' && flags(line.body).includes('expanded'));
}

// E1 is a metadata-only viewport, never a web/document region or a price.
// Store row objects so both sides must independently qualify for the exemption.
function displayRows(lines) {
  const display = new Set();
  for (const row of lines) {
    if (!['scroll area', 'layout area'].includes(row.role) || !rowId(row.body)) continue;
    if (row.parents.some(p => role(p) === 'web area')) continue;
    const part = lines.slice(row.index, row.end);
    if (part.some(r => moneyOrSecret(r.body))) continue;
    if (part.some((r, j) => flags(r.body).includes('settable') || j > 0 &&
        (!['text', 'image', 'progress indicator', 'value indicator', 'group', 'container', 'layout item'].includes(r.role) ||
         r.role === 'text' && !treeRowFields(r.body).fields.some(([key, value]) => value && ['Description', 'ID'].includes(key))))) continue;
    for (const r of part) display.add(r);
  }
  return display;
}
const buttonIdentityRole = /^(?:button|toggle button|menu button|pop up button)$/;
// AppKit can flash a collapsed menu title and expose its children for one
// post-save read. Keep the editor and all sibling numbers exactly as read.
function quietSaveTree(tree) {
  const rows = tree.split('\n');
  const title = rows.findIndex(line => /^\t\d+ menu bar item \(selected, collapsed\) /.test(line));
  if (title < 0 || !/^\d+ menu bar \(collapsed\)/.test(rows.slice(0, title).findLast(line => /^\d+ /.test(line))) ||
      !/^\t\t\d+ menu \(expanded\)/.test(rows[title + 1])) return;
  let end = title + 2;
  while (/^\t\t\t\d+ menu item \((?:disabled, )?selectable, collapsed\)/.test(rows[end])) end++;
  if (end === title + 2 || rows[end]?.startsWith('\t\t')) return;
  rows.splice(title, end - title);
  const text = rows.join('\n');
  const cut = fallbackTree(text);
  return cut ? { ...cut, complete: false } : { text, extra: [],
    numbers: new Set(Array.from(text.matchAll(/^\t*(\d+) /gm), row => Number(row[1]))) };
}

const surfaceRole = /^(?:menu|sheet|dialog|alert|system window|system dialog|popover|pop over|floating window|dialog window|web dialog)$/;
const inClosedMenu = row => row.parents.some(p => role(p) === 'menu' && flags(p).includes('collapsed') && !flags(p).includes('expanded'));
const numericDisplayValue = value => typeof value === 'string' && /\d/.test(value) && /^[\d.,+−\-%*/×÷^E ]+$/.test(value.trim());
const displayIdentity = row => ['scroll area', 'layout area'].includes(row.role) ? identityText(row.body).replace(/((?:^scroll area |^layout area |, )ID: [^,]*?);value:([^,]*(?:,(?! [A-Za-z][A-Za-z ]*:)[^,]*)*)/, (all, id, value) => numericDisplayValue(value) ? id : all) : identityText(row.body);
const buttonMetadata = body => withoutFlags(body).slice(role(body).length).trim().split(fieldBoundary)
  .filter(part => fieldStart.test(part) && !/^(?:Description|ID|Value): /.test(part)).join(', ');

const siblingName = row => withoutFlags(row.body).slice(row.role.length).trim().split(fieldBoundary)
  .filter(part => !fieldStart.test(part) || /^(?:Description|ID): /.test(part)).join(', ');

// E2b grants context identity drift only to a same-role sibling of this cell's
// acted button. It grants no target, state, modal or structural freedom.
function siblingIdentity(a, b, i, ctx) {
  if (i === ctx.target || !buttonIdentityRole.test(a.role)) return false;
  if (a.parents.some(p => surfaceRole.test(role(p)) || role(p) === 'web area') ||
      b.parents.some(p => surfaceRole.test(role(p)) || role(p) === 'web area')) return false;
  const old = ctx.delivered.filter(r => r.parentIndex === a.parentIndex && !ctx.display.has(r));
  const fresh = ctx.current.filter(r => r.parentIndex === b.parentIndex && !ctx.display.has(r));
  if (old.length !== fresh.length) return false;
  if (![...ctx.acted].some(n => n !== i && ctx.delivered[n]?.parentIndex === a.parentIndex &&
      ctx.delivered[n]?.role === a.role)) return false;
  const ai = siblingName(a), bi = siblingName(b);
  if ([ai, bi].some(text => moneyOrSecret(text) || classifyConsequentialLabel(text) === 'boundary')) return false;
  if (ctx.delivered.some(r => r.parentIndex === a.parentIndex && r.index !== i && siblingName(r) === bi)) return false;
  if (buttonMetadata(a.body) !== buttonMetadata(b.body)) return false;
  const keptFlags = body => flags(body).filter(flag => !['focused', 'disabled'].includes(flag)).join();
  if (keptFlags(a.body) !== keptFlags(b.body)) return false;
  return shownValue(a.body) === shownValue(b.body);
}

// A row's identity and state are compared in both directions. E2 gives identity
// freedom to an acted button, or to context satisfying the E2b sibling rule.
function lineDiff(a, b, i, ctx, rowSelectionChild = false) {
  if (!a || !b) return 'target-missing';
  if (a.depth !== b.depth) return 'depth';
  if (a.role !== b.role) return 'role';
  if (secureField(a.body) || secureField(b.body)) {
    if (shownValue(a.body) !== undefined || shownValue(b.body) !== undefined) return 'secure';
  }
  if (ctx.batchStep?.index === i) return verifiedBatchChange(a, b, ctx.batchStep) ? undefined : 'batch-effect';
  if (ctx.batchStep?.rating === i && a.role === 'text' && b.index === i &&
      a.parentIndex === b.parentIndex && a.end === i + 1 && b.end === i + 1 &&
      !cellSecure(a) && !cellSecure(b) && !consequentialTarget(a, ctx.delivered) && !consequentialTarget(b, ctx.current))
    return;
  const own = ctx.acted.has(i), isTarget = i === ctx.target;
  if (ctx.writes.has(i)) {
    // The pre-admission check may still hold the original read. An unchanged
    // written row is accepted only above a non-consequential, non-secure target;
    // changed admission rows still have to match the written value.
    if (!isTarget && i < ctx.target && a.body === b.body &&
        !consequentialTarget(ctx.delivered[ctx.target], ctx.delivered) &&
        !secureField(ctx.delivered[ctx.target]?.body)) return;
    const written = ownWrite(a.body, b.body, ctx.writes.get(i));
    if (written === 'other-value') return 'own-write-other-value';
    if (written === true) return;
    return 'own-write-identity';
  }
  if (a.body === b.body) return;
  // giv1e (Neon 3b): a pop up button's label names the control and its Value carries the choice, so E2's label
  // freedom stays with push, toggle and menu buttons.
  if (own && buttonIdentityRole.test(a.role) && a.role !== 'pop up button') return buttonMetadata(a.body) === buttonMetadata(b.body) ? undefined : 'metadata';
  const fa = flags(a.body), fb = flags(b.body);
  const free = new Set(['focused', ...isTarget ? [] : ['disabled']]);
  if (own) for (const flag of [...fa, ...fb]) free.add(flag);
  if (ctx.actedSiblings.has(i)) for (const flag of ['checked', 'selected']) free.add(flag);
  if (rowSelectionChild && !fa.includes('selected') && fb.includes('selected')) free.add('selected');
  if (fa.filter(f => !free.has(f)).join() !== fb.filter(f => !free.has(f)).join()) return 'flags';
  // E3 permits labels and enabled state only under a still-collapsed menu.
  if (!isTarget && a.role === 'menu item' && inClosedMenu(a) && inClosedMenu(b)) {
    if (fb.includes('selected') && !fa.includes('selected')) return 'menu-selection';
    const id = row => /(?:^|, )ID: ([^,]*)/.exec(withoutFlags(row.body))?.[1];
    if (id(a) === id(b) && shownValue(a.body) === shownValue(b.body)) return;
  }
  const display = ctx.display.has(a) && ctx.display.has(b);
  // giv1e: a text field this cell acted on may show or drop its placeholder (Safari prints one only while the field
  // has focus: giv1-recorded-trees safari-address-unfocused row 20, safari-address-focused row 18). Label, description
  // and ID still bind.
  const hint = own && /^(?:text field|search field|search text field|combo box|text area|text entry area)$/.test(a.role)
    ? text => text.replace(placeholderPattern, '') : text => text;
  if ((display ? displayIdentity(a) !== displayIdentity(b) : hint(identityText(a.body)) !== hint(identityText(b.body))) &&
      !siblingIdentity(a, b, i, ctx)) return 'identity';
  // D8: selected text is state. As with Value, only a row this cell acted on may change it.
  if (!own && selectionOf(a.body) !== selectionOf(b.body)) return 'selection-drift';
  if (shownValue(a.body) === shownValue(b.body)) return;
  if (display && numericDisplayValue(shownValue(a.body)) && numericDisplayValue(shownValue(b.body)) || !display && own) return;
  return 'value-drift';
}

function fieldParts(body) {
  const plain = withoutSelection(withoutFlags(body));
  const tail = /^(?:text field|search field|search text field|combo box|text area|text entry area)(?: |$)(.*)$/.exec(plain)?.[1];
  if (tail === undefined) return;
  const pieces = tail.split(fieldBoundary);
  if (['Value: ', 'Placeholder: '].some(prefix => pieces.filter(part => part.startsWith(prefix)).length > 1)) return;
  const bare = fieldStart.test(pieces[0]) ? '' : pieces.shift();
  const printed = pieces.find(part => part.startsWith('Value: '));
  const value = unescapeTreeValue(printed?.slice(7)) ?? bare;
  const placeholder = pieces.find(part => part.startsWith('Placeholder: '))?.slice(13);
  return { value, placeholder, bare, explicitValue: printed !== undefined, rest: pieces.filter(p => !/^(?:Value|Placeholder): /.test(p)).join(', ') };
}
function ownWrite(before, after, written) {
  if (!flags(before).includes('settable') || !flags(after).includes('settable')) return false;
  const a = fieldParts(before), b = fieldParts(after);
  if (!a || !b || a.rest !== b.rest || a.explicitValue && a.bare !== b.bare || b.explicitValue && b.bare && a.bare !== b.bare) return false;
  if (b.value !== written) return 'other-value';
  return a.placeholder === undefined ? b.placeholder === undefined || b.placeholder === a.value : b.placeholder === a.placeholder;
}

function makeCtx(delivered, { acted = [], clicks = [], writes = new Map(), target }) {
  const actedSet = new Set(acted);
  const actedSiblings = new Set();
  for (const i of actedSet) {
    const row = delivered[i]; if (!row) continue;
    if (!selectionRole.test(row.role)) continue;
    for (const s of delivered) if (s.parentIndex === row.parentIndex && s.role === row.role && s.index !== i) actedSiblings.add(s.index);
  }
  return { acted: actedSet, clicks, writes, target, actedSiblings };
}

// All modal surfaces and their children are context even after the target.
// The standard root window is deliberately excluded from this global set.
function surfaceChanged(delivered, current, ctx) {
  // Closed-menu leaves after the target are outside prefix context. AppKit may
  // omit an unselected alternate command there, as in the recorded Calculator
  // read. Bind every surface and expanded/non-menu modal subtree, plus selection gains.
  const nonMenuModal = body => surfaceRole.test(role(body)) && role(body) !== 'menu';
  const expandedMenu = body => role(body) === 'menu' && (!flags(body).includes('collapsed') || flags(body).includes('expanded'));
  // GLS2 D: expanded menu context is byte-exact. Generic context exemptions
  // such as a sibling's disabled flag cannot authorize a popup choice.
  const expanded = lines => lines.filter(row => expandedMenu(row.body) || row.parents.some(expandedMenu))
    .map(row => [row.index, row.depth, row.body]);
  if (JSON.stringify(expanded(delivered)) !== JSON.stringify(expanded(current))) return true;
  const surface = (lines, skip) => lines.filter(row => !skip?.has(row.index) &&
    (surfaceRole.test(row.role) || row.parents.some(nonMenuModal) || row.parents.some(expandedMenu)));
  const a = surface(delivered, ctx.fileDisclosure?.before), b = surface(current, ctx.fileDisclosure?.after);
  if (a.length !== b.length || a.some((row, i) => lineDiff(row, b[i], row.index, ctx))) return true;
  for (let i = 0; i < a.length; i++) {
    let ai = a[i].parentIndex, bi = b[i].parentIndex;
    while (ai !== undefined && bi !== undefined) {
      if (lineDiff(delivered[ai], current[bi], ai, ctx)) return true;
      ai = delivered[ai].parentIndex; bi = current[bi].parentIndex;
    }
    if (ai !== bi) return true;
  }
  const items = lines => lines.filter(row => ['menu item', 'menu bar item'].includes(row.role));
  const prior = items(delivered);
  return items(current).some((row, i) => flags(row.body).includes('selected') &&
    (row.role !== prior[i]?.role || row.depth !== prior[i]?.depth || !flags(prior[i].body).includes('selected')));
}

const webContent = /^(?:web area|HTML content)$/;
const webAncestor = row => row?.parents.findLast(parent => webContent.test(role(parent)));
function printedWebURL(body) {
  const urls = treeRowFields(body).fields.filter(([key]) => key === 'URL');
  return urls.length === 1 && urls[0][1].trim() ? urls[0][1] : undefined;
}
const outsideSurface = row => role(row.parents[0] ?? '') === 'standard window' &&
  !row.parents.slice(1).some(parent => modalRole.test(role(parent)));
// D31 (owner, 2026-12-06): "A consequential click's unchanged-window check ignores enabled or disabled flips on browser
// toolbar buttons outside the web page." Any button under the window's toolbar, outside web content and any modal
// surface (gshown1: Safari's Reading List and Share flip with Back after a load). Only the disabled flag may differ
// (toolbarDisabledFlip); a button added, removed or relabelled, or a shifted row, still fails the row-by-row match.
const toolbarButton = row => row.role === 'button' && !webAncestor(row) && outsideSurface(row) &&
  row.parents.some(parent => role(parent) === 'toolbar');

function toolbarDisabledFlip(row, next) {
  return row.depth === next.depth && toolbarButton(row) && toolbarButton(next) &&
    flags(row.body).includes('disabled') !== flags(next.body).includes('disabled') &&
    enabledBody(row.body) === enabledBody(next.body);
}

// D54 (owner, 2026-12-08): "D31 extended: a consequential click's unchanged-window check also ignores a toolbar button
// the browser adds or relabels outside the web page." A relabel is the same toolbar button at the same depth with the
// same flags (D31's disabled flip aside) and the same other fields; only its title or Description changed. Its
// AXIdentifier must be non-empty and equal in both reads (as D10 anchors identity): without one, a relabel can't be
// told from another button taking the place (gown1-handoff's Firefox Reload to Back stays refused).
const labelFields = body => treeRowFields(withoutFlags(body)).fields.filter(([key]) => key !== 'Description');
// gsafe26 T3: that ID names exactly one toolbar row in each read, so two buttons can't trade labels as two relabels.
const toolbarIdCount = (lines, id) => lines.filter(row => !webAncestor(row) && outsideSurface(row) &&
  row.parents.some(parent => role(parent) === 'toolbar') && rowId(row.body) === id).length;
function toolbarRelabel(row, next, delivered, current) {
  return row.depth === next.depth && toolbarButton(row) && toolbarButton(next) &&
    underRowZero(delivered, row.index) && underRowZero(current, next.index) &&
    withoutFlags(row.body) !== withoutFlags(next.body) && rowId(row.body) !== '' && rowId(row.body) === rowId(next.body) &&
    toolbarIdCount(delivered, rowId(row.body)) === 1 && toolbarIdCount(current, rowId(row.body)) === 1 &&
    JSON.stringify(flags(row.body).filter(flag => flag !== 'disabled')) === JSON.stringify(flags(next.body).filter(flag => flag !== 'disabled')) &&
    JSON.stringify(labelFields(row.body)) === JSON.stringify(labelFields(next.body));
}
// An added toolbar button has no rows of its own under it, and isn't expanded (gsafe26 T2: an open popover's opener).
// Its parent is the toolbar itself or a plain container, never a control (review round 1, Astra 8: an allowlist, since a
// row added under any existing control, a slider or a search field included, changes that control). Review round 3
// (Astra round 2 finding 6): so is every ancestor between the toolbar and the button (plainToolbarChain, which
// covers the parent too).
// Round 7 (Astra round 6 finding 5): under row 0, the bound window's root, not a second top-level window row.
function underRowZero(lines, i) {
  let row = lines[i];
  for (let n = 0; row && row.parentIndex !== undefined && n < 1024; n++) row = lines[row.parentIndex];
  return row?.index === 0;
}
const addedToolbarButton = (lines, j) => toolbarButton(lines[j]) && !(lines[j + 1]?.depth > lines[j].depth) &&
  !flags(lines[j].body).includes('expanded') && plainToolbarChain(lines[j]) && underRowZero(lines, j);
// D70 (3): "An added button counts under D54 only when its ancestor chain reaches the bound window's AXToolbar with no
// AXWebArea in it; an unmapped "container" between them doesn't change that." The chain starts at the window's own
// (outermost) toolbar, so an inner toolbar inside a control can't end the check early (Astra round 3 finding 6).
// Review round 4 (Sonnet round 4 finding 1): the path from the window root down to that toolbar is plain too, so a toolbar
// inside a control (a pop up button's toolbar) is not the window's.
function plainToolbarChain(row) {
  const toolbar = row.parents.findIndex(parent => role(parent) === 'toolbar');
  return toolbar >= 1 && row.parents.every((parent, i) => i === 0 || i === toolbar || /^(?:container|group)$/.test(role(parent)));
}
// gsafe26 T2: the helper's census of the app's AX windows, as one comparable string, or undefined unless well formed.
function windowCensus(value) {
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.count) || value.count < 1 || !Array.isArray(value.windows) ||
      value.windows.length !== value.count || !value.windows.every(kind => typeof kind === 'string' && kind.length <= 200 && /^[^/]+\/[^/]+\/(?:modal|modeless|unknown)$/.test(kind))) return undefined;
  return JSON.stringify([value.count, value.windows]);
}
// Rows match in order by their text without the number. The browser's added toolbar buttons are skipped, and only after
// the target's own subtree, so the target and every row at or above it keep the number the model saw. A row added
// anywhere else, a removed row, or any other change refuses.
function toolbarAligned(delivered, current, target) {
  const tail = delivered[target].end;
  const same = (i, next) => delivered[i].key === next.key ||
    i !== target && (toolbarDisabledFlip(delivered[i], next) || toolbarRelabel(delivered[i], next, delivered, current));
  let j = 0, added = 0;
  for (let i = 0; i <= delivered.length; i++, j++) {
    while (i >= tail && j < current.length && addedToolbarButton(current, j) &&
        (i === delivered.length || !same(i, current[j]))) { j++; added++; }
    if (i === delivered.length) break;
    if (!current[j] || !same(i, current[j])) return false;
  }
  return j === current.length && current.length === delivered.length + added;
}

function unchangedConsequentialTree(delivered, current, target, clickWindow) {
  const before = delivered[target], after = current[target];
  if (!before || !after) return false;
  const beforePage = clickWindow && webAncestor(before), afterPage = clickWindow && webAncestor(after);
  const webClick = beforePage && afterPage && !handleSecure(before, fieldClass(before.body)) &&
    !handleSecure(after, fieldClass(after.body));
  if (webClick && !clickWindow.sameEnvelope) return false;
  const url = webClick && printedWebURL(beforePage);
  const samePage = url && url === printedWebURL(afterPage);
  // D31 on its c2f672c87 evidence; D54 on the strict evidence (D70 (1)).
  const allowToolbar = samePage && clickWindow.toolbar, allowAdded = samePage && clickWindow.toolbarStrict;
  if (delivered.length === current.length && delivered.every((row, i) => {
    const next = current[i];
    return row.text === next.text || allowToolbar && i !== target && toolbarDisabledFlip(row, next);
  })) return true;
  return Boolean(allowAdded) && toolbarAligned(delivered, current, target);
}

function withoutState(body, state) {
  const match = flagMatch(body);
  if (!match || !flags(body).includes(state)) return body;
  const kept = flags(body).filter(flag => flag !== state);
  return kept.length ? body.slice(0, match.offset) + '(' + kept.join(', ') + ')' + body.slice(match.offset + match.text.length)
    : withoutFlags(body);
}

function check(delivered, current, n, ctx) {
  const d = delivered[n], c = current[n];
  if (!d || !c) return { allow: false, why: 'target-missing' };
  // gsafe10 G8.7: the current row by secure-field.mjs's test too, so a row that turned secure or protected binds only
  // across an unchanged tree for an input. A handle rebind (a query, no input) still finds it, and its description says
  // secure, so a verb stops with nothing sent and says why.
  if ((consequentialTarget(c, current) || !ctx.query && cellSecure(c)) &&
      !unchangedConsequentialTree(delivered, current, n, ctx.clickWindow))
    return { allow: false, why: 'consequential-tree' };
  if (d.end !== c.end) return { allow: false, why: 'subtree-size' };
  // Finder's selection is reported on the acted row, its cells and the name field.
  // Allow only added selection flags on those same descendants during an in-place selection.
  const rowSelected = ctx.acted.has(n) && d.role === 'row' && c.role === 'row' &&
    d.parentIndex === c.parentIndex && ['outline', 'list', 'table'].includes(delivered[d.parentIndex]?.role) &&
    flags(d.body).includes('selectable') && !flags(d.body).includes('selected') && flags(c.body).includes('selected');
  const ancestors = new Set();
  for (let parent = d.parentIndex; parent !== undefined; parent = delivered[parent].parentIndex) ancestors.add(parent);
  for (let i = 0; i < d.end; i++) {
    // A verified write can update other ordinary form context. Bind the next
    // row and its ancestors, and still check every field this cell wrote.
    if (ctx.writes.size && i < n && !ancestors.has(i) && !ctx.writes.has(i)) continue;
    const a = delivered[i], b = current[i];
    const rowSelectionChild = rowSelected && i > n && a.parentIndex === b.parentIndex &&
      (a.role === 'cell' && a.parentIndex === n || a.role === 'text field' &&
        delivered[a.parentIndex]?.role === 'cell' && delivered[a.parentIndex].parentIndex === n);
    const why = lineDiff(a, b, i, ctx, rowSelectionChild);
    if (why) return { allow: false, why: (i < n ? 'above:' : i === n ? 'target:' : 'subtree:') + why };
  }
  return { allow: true, why: 'none' };
}
// D10b: a vanished secure field or checked control cannot be skipped by the ID anchor.
const protectedRemoval = row => secureField(row.body) ||
  /^(?:checkbox|check box|switch|radio button|toggle button)$/.test(row.role) &&
    (flags(row.body).some(flag => flag === 'checked' || flag === 'selected') || /^(?:1|true|on)$/i.test(shownValue(row.body) ?? ''));
function removableBlock(block, current, ctx, afterContext) {
  // A removed seen row must still exist in the same parent context, unless its
  // entire metadata viewport qualifies for E1. Multiplicity must survive too.
  const used = new Set(), relocated = new Map();
  for (const row of block) {
    if (ctx.display.has(row) && block.some(root => ['scroll area', 'layout area'].includes(root.role) &&
        ctx.display.has(root) && root.index <= row.index && root.end > row.index && block.at(-1).index >= root.end - 1)) continue;
    const parentInBlock = block.some(parent => parent.index === row.parentIndex);
    if (parentInBlock && !relocated.has(row.parentIndex)) return false;
    const expectedParent = parentInBlock ? relocated.get(row.parentIndex) : row.parentIndex;
    const candidates = current.filter(other => !used.has(other) && other.parentIndex === expectedParent &&
      other.parents.length === row.parents.length &&
      other.parents.every((p, i) => identityText(p) === identityText(row.parents[i])) &&
      identityText(row.body) === identityText(other.body) && !lineDiff(row, other, row.index, ctx));
    if (candidates.length !== 1 || candidates[0].index < afterContext) return false;
    used.add(candidates[0]); relocated.set(row.index, candidates[0].index);
  }
  return true;
}

// E4: exactly one contiguous, well-formed insertion/removal before the target.
// Count alignments, not just target candidates: two possible block boundaries
// are ambiguous even if they happen to reach the same fresh number.
function remap(delivered, current, n, ctx) {
  const d = delivered[n];
  if (!d) return { refuse: 'target-missing' };
  // gsafe16 G16.2: the secure test of C1's check (cellSecure) in every fallback that can bind.
  if (bareRole(d.body) || modalRole.test(d.role) || cellSecure(d)) return { refuse: 'unmapped-role' };
  // Port the engine's sameParent rule: an unnamed group cannot distinguish
  // twin branches or a month named only by a neighboring heading.
  const parent = delivered[d.parentIndex];
  const parentKnown = treeRowFields(d.body).fields.some(([key]) => ['ID', 'Description', 'Help'].includes(key)) || !parent ||
    !/^[a-z][a-z ]*(?: \([^)]*\))*$/.test(parent.body);
  if (!parentKnown) return { refuse: 'unmapped-parent' };
  const size = d.end - n, candidates = [];
  for (let m = 0; m < current.length; m++) {
    const k = m - n, c = current[m];
    if (!k || c.end - m !== size || consequentialTarget(c, current) || cellSecure(c)) continue;
    if (lineDiff(d, c, n, ctx)) continue;
    if (!remappedAncestorsMatch(d, c, ctx)) continue;
    let ok = true;
    for (let j = 1; j < size && ok; j++) if (lineDiff(delivered[n + j], current[m + j], n + j, ctx)) ok = false;
    if (!ok) continue;
    const insert = k > 0, len = Math.abs(k), long = insert ? current : delivered, shortTarget = insert ? n : m;
    for (let p = 0; p <= shortTarget; p++) {
      let good = true;
      for (let i = 0; i < p && good; i++) if (lineDiff(delivered[i], current[i], i, ctx)) good = false;
      if (!good) break;
      const block = long.slice(p, p + len), depth0 = block[0]?.depth, after = long[p + len];
      if (block.length !== len || !after || block.some(r => r.depth < depth0) || after.depth > depth0) continue;
      if (insert && block.some(r => modalRole.test(r.role) || moneyOrSecret(r.body) || isPaymentTarget(r.body) ||
          secureField(r.body) || flags(r.body).some(f => ['settable', 'selected', 'checked'].includes(f)))) continue;
      if (!insert && !removableBlock(block, current, ctx, c.end)) continue;
      for (let i = p; i < shortTarget && good; i++) {
        const di = insert ? i : i + len, ci = insert ? i + len : i;
        if (lineDiff(delivered[di], current[ci], di, ctx)) good = false;
      }
      if (good) candidates.push({ to: m, k, p });
      if (candidates.length > 1) return { refuse: 'ambiguous-shift' };
    }
  }
  return candidates[0] ?? { refuse: 'no-shift' };
}
// GTF1-1 (createMacReadState's shift option, on in the Glide runtime since gcell1): an element keeps its identity across rows
// inserted before it, when one row of each read has its fingerprint (depth, role and label, and every ancestor's
// role and label) and nothing else that could rename it changed. It never binds a consequential, secure or payment
// row (D1), across a new window, sheet, dialog, alert or menu, or across a page load. A non-consequential target
// may have turned enabled.
const fingerprint = row => JSON.stringify([row.depth, identityText(row.body), ...row.parents.map(identityText)]);
const fingerprintCount = (lines, key) => lines.filter(row => fingerprint(row) === key).length;

function remappedAncestorsMatch(from, to, ctx, { fixedAncestorPositions = false } = {}) {
  const { delivered, current } = ctx;
  let a = from.parentIndex, b = to.parentIndex;
  while (a !== undefined && b !== undefined) {
    const before = delivered[a], after = current[b];
    const key = fingerprint(before);
    if (key !== fingerprint(after) || lineDiff(before, after, a, ctx)) return false;
    if (fixedAncestorPositions) {
      if (a !== b) return false;
    } else if (fingerprintCount(delivered, key) !== 1 || fingerprintCount(current, key) !== 1) {
      return false;
    }
    a = before.parentIndex;
    b = after.parentIndex;
  }
  return a === undefined && b === undefined;
}
// gsafe8 G8.7: the cell rule's secure test (secure-field.mjs's): a secure role, a secure or protected flag, a masked
// value, or a secure ancestor, not the role prefix alone.
const cellSecure = row => secureField(row.body) || secureRow(row.body) || row.parents.some(parent => secureRow(parent, { maskedValue: false }));
// gcell1: D1's detector (consequential or secure) on row n of one read.
export function macTargetSensitive(text, n) {
  let lines;
  try { ({ lines } = numberedTree(text)); } catch { return true; }
  const row = lines[n];
  return !row || consequentialTarget(row, lines) || cellSecure(row);
}
function enabledBody(body) {
  const match = flagMatch(body);
  if (!match) return body;
  const rest = flags(body).filter(flag => flag !== 'disabled'), tail = body.slice(match.offset + match.text.length);
  if (rest.length) return body.slice(0, match.offset) + `(${rest.join(', ')})` + tail;
  return match.offset ? body.slice(0, match.offset - 1) + tail : tail.replace(/^ /, '');
}

const writeFingerprint = row => fingerprint({ ...row, body: withoutSelection(row.body) });
function shiftWriteDiff(a, b, i, ctx) {
  const state = row => flags(row.body).filter(flag => flag !== 'focused' && flag !== 'selected').join();
  return state(a) !== state(b) || lineDiff({ ...a, body: withoutSelection(a.body) },
    { ...b, body: withoutSelection(b.body) }, i, ctx);
}

// An action can change an inline numeric counter or rating status. Keep the
// row at the same sibling position, with the same parent chain and metadata.
const counterLabel = /^(?:container|text) (\d+)$/;
const ratingLabel = /^text (?:No rating yet\.|You rated \d+ out of \d+\.)$/;
const counterIdentity = body => identityText(body).replace(counterLabel, role(body));
function counterClickExplains(row, old, fresh, { delivered, clicks }) {
  const before = Number(counterLabel.exec(old)[1]), after = Number(counterLabel.exec(fresh)[1]);
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after) || before === after) return false;
  // Travel prints both a numeric container and a text child for the same counter.
  const group = delivered[row.parentIndex];
  const counterGroup = withoutFlags(group?.body ?? '') === `container ${before}` ? group.parentIndex : row.parentIndex;
  if (counterGroup === undefined) return false;
  let delta = 0, steppers = 0;
  for (const i of clicks) {
    const control = delivered[i];
    if (!control || control.parentIndex !== counterGroup) continue;
    if (control.role === 'stepper') steppers++;
    if (control.role === 'button') {
      const direction = /^button (?:Description: )?(Add|Remove)(?=\s|,|$)/i.exec(identityText(control.body))?.[1].toLowerCase();
      if (direction === 'add') delta++;
      if (direction === 'remove') delta--;
    }
  }
  return Math.abs(after - before - delta) === steppers;
}

const rated = /^text You rated ([1-9]\d*) out of ([1-9]\d*)\.$/;
const starNumber = row => row?.role === 'image' ? /^image Description: ([1-9]\d*) stars?$/.exec(identityText(row.body))?.[1] : undefined;
function ratingClickExplains(row, old, fresh, { delivered, clicks }) {
  const next = rated.exec(fresh);
  if (!next) return false;
  const previous = rated.exec(old);
  if (previous && previous[2] !== next[2]) return false;
  // The recording places a star group immediately before its sibling status container.
  const status = delivered[row.parentIndex];
  if (!status) return false;
  const i = clicks.findLast(index => {
    const star = delivered[index], group = delivered[star?.parentIndex];
    return group?.end === status.index && group.parentIndex === status.parentIndex && starNumber(star) !== undefined;
  });
  if (i === undefined || starNumber(delivered[i]) !== next[1]) return false;
  const group = delivered[delivered[i].parentIndex], total = Number(next[2]);
  const stars = delivered.slice(group.index + 1, group.end).filter(child => child.parentIndex === group.index)
    .map(starNumber).filter(number => number !== undefined);
  return stars.length === total && new Set(stars).size === total && stars.every(number => Number(number) <= total);
}

function siblingPosition(lines, row) {
  let position = 0;
  for (let i = (row.parentIndex ?? -1) + 1; i < row.index; i = lines[i].end) position++;
  return position;
}
function shiftContextLabel(a, b, ctx) {
  const old = withoutFlags(a.body), fresh = withoutFlags(b.body);
  const counter = counterLabel.test(old) && counterLabel.test(fresh);
  const rating = ratingLabel.test(old) && ratingLabel.test(fresh);
  if (!counter && !rating) return false;
  if (flags(a.body).join() !== flags(b.body).join()) return false;
  if (siblingPosition(ctx.delivered, a) !== siblingPosition(ctx.current, b)) return false;
  const parent = counter ? counterIdentity : identityText;
  if (a.parents.length !== b.parents.length || a.parents.some((body, i) => parent(body) !== parent(b.parents[i]))) return false;
  return counter ? counterClickExplains(a, old, fresh, ctx) : ratingClickExplains(a, old, fresh, ctx);
}

function shiftContextMatches(a, b, ctx) {
  if (a.depth !== b.depth || a.role !== b.role) return false;
  if (ctx.writes.has(a.index)) return !shiftWriteDiff(a, b, a.index, ctx);
  if (identityText(a.body) === identityText(b.body)) return !lineDiff(a, b, a.index, ctx);
  return shiftContextLabel(a, b, ctx);
}

function shiftRowsAbove(n, end, ctx) {
  let j = 0;
  for (let i = 0; i < n; i++) {
    while (j < end && !shiftContextMatches(ctx.delivered[i], ctx.current[j], ctx)) j++;
    if (j++ >= end) return false;
  }
  return true;
}

function shiftMatch(delivered, current, n, ctx) {
  const d = delivered[n];
  if (!d || d.incomplete || bareRole(d.body) || modalRole.test(d.role) || cellSecure(d) || moneyOrSecret(d.body) ||
      isPaymentTarget(d.body, d.parents) || consequentialTarget(d, delivered)) return { refuse: 'shift-target' };
  // A page load renames the window row or a web area (title, URL).
  const pages = lines => lines.filter(row => row.index === 0 || /^(?:web area|HTML content)$/.test(row.role))
    .map(row => identityText(row.body)).join('\n');
  if (pages(delivered) !== pages(current)) return { refuse: 'shift-page' };
  // A secure, payment, money or modal row that appeared or went away anywhere stops the rule.
  const guarded = lines => lines.filter(row => secureField(row.body) || moneyOrSecret(row.body) || modalRole.test(row.role) ||
    isPaymentTarget(row.body, row.parents)).map(row => row.depth + ':' + identityText(row.body)).sort().join('\n');
  if (guarded(delivered) !== guarded(current)) return { refuse: 'shift-guarded' };
  const key = fingerprint(d), found = current.filter(row => fingerprint(row) === key);
  if (delivered.filter(row => fingerprint(row) === key).length !== 1 || found.length !== 1) return { refuse: 'shift-ambiguous' };
  const c = found[0], size = d.end - n;
  // gsafe10 G8.7: the bound row by secure-field.mjs's test (a masked value, a secure or protected flag, a secure
  // ancestor), so a row that turned secure after an earlier input in the cell never binds through the shift rule.
  if (c.incomplete || c.end - c.index !== size || consequentialTarget(c, current) || cellSecure(c) ||
      isPaymentTarget(c.body, c.parents)) return { refuse: 'shift-target' };
  const enabled = flags(d.body).includes('disabled') && !flags(c.body).includes('disabled');
  if (lineDiff(enabled ? { ...d, body: enabledBody(d.body) } : d, c, n, ctx)) return { refuse: 'shift-target' };
  for (let j = 1; j < size; j++) if (lineDiff(delivered[n + j], current[c.index + j], n + j, ctx)) return { refuse: 'shift-subtree' };
  // A unique target is insufficient if two indistinguishable branches could own it.
  if (!remappedAncestorsMatch(d, c, ctx)) return { refuse: 'shift-ancestor' };
  // D10: a sibling that went away leaves only a non-empty AXIdentifier, unique in both reads, as identity.
  const siblings = (lines, row) => lines.filter(other => other.parentIndex === row.parentIndex && other !== row)
    .map(other => other.depth + ':' + identityText(other.body));
  // Siblings still in their places, with their roles, have not gone away, even when a label changed (a counter).
  // The target's own label, never a bare role, is its identity, unique in both reads.
  const rows = (lines, row) => lines.filter(other => other.parentIndex === row.parentIndex && other !== row);
  const before = rows(delivered, d), after = rows(current, c);
  const inPlace = before.length === after.length && before.every((row, i) => row.role === after[i].role &&
    row.depth === after[i].depth && row.index < n === after[i].index < c.index);
  const left = inPlace ? [] : siblings(current, c);
  for (const sibling of inPlace ? [] : siblings(delivered, d)) {
    const at = left.indexOf(sibling);
    if (at >= 0) { left.splice(at, 1); continue; }
    const id = /(?:^|, )ID: ([^,]+)/.exec(identityText(d.body))?.[1];
    const unique = lines => lines.filter(row => row.role === d.role && /(?:^|, )ID: ([^,]+)/.exec(identityText(row.body))?.[1] === id).length === 1;
    if (!id || !unique(delivered) || !unique(current)) return { refuse: 'shift-sibling' };
    break;
  }
  // Keep the unique binding for written rows and check every earlier row in order, including after a write.
  if (ctx.writes.size) {
    for (const w of ctx.writes.keys()) {
      if (w >= n || !delivered[w]) continue;
      const print = writeFingerprint(delivered[w]), at = current.filter(row => writeFingerprint(row) === print);
      if (delivered.filter(row => writeFingerprint(row) === print).length !== 1 || at.length !== 1 ||
          shiftWriteDiff(delivered[w], at[0], w, ctx)) return { refuse: 'shift-write' };
    }
  }
  if (!shiftRowsAbove(n, c.index, ctx)) return { refuse: 'shift-above' };
  return { to: c.index };
}

// D10 (2026-12-02): when siblings vanish between reads, an element keeps its identity if its AXIdentifier is non-empty
// and unique in the window in both reads, with the same printed role (the driver prints a known subrole as the role).
// Everything else C1 binds still has to hold: the row and its own subtree pass lineDiff, and every row above it in
// the old read matches the new read in order, except whole subtrees of the element's own siblings, which may be gone.
// Nothing new may appear above it. Consequential, secure and modal rows never anchor. Anything less unique refuses.
const rowId = body => withoutFlags(body).slice(role(body).length).replace(/^,? /, '').split(fieldBoundary)
  .find(part => part.startsWith('ID: '))?.slice(4) ?? '';
function idAnchor(delivered, current, n, ctx) {
  const d = delivered[n], id = d && rowId(d.body);
  if (!id || modalRole.test(d.role) || bareRole(d.body) || cellSecure(d) || consequentialTarget(d, delivered)) return;
  const twins = lines => lines.filter(row => rowId(row.body) === id);
  if (twins(delivered).length !== 1) return;
  const found = twins(current);
  if (found.length !== 1) return;
  const c = found[0], m = c.index;
  if (c.role !== d.role || c.depth !== d.depth || c.end - m !== d.end - n || cellSecure(c) || consequentialTarget(c, current)) return;
  for (let j = 0; j < d.end - n; j++) if (lineDiff(delivered[n + j], current[m + j], n + j, ctx)) return;
  // D10 allows only removal of this target's siblings, below every ancestor.
  if (!remappedAncestorsMatch(d, c, ctx, { fixedAncestorPositions: true })) return;
  // Rows above: in order, each old row matches the next new row, or sits in a removed sibling subtree of the element.
  const sibling = row => { for (let at = row; at; at = delivered[at.parentIndex]) if (at.parentIndex === d.parentIndex) return true; return false; };
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (j < m && delivered[i].depth === current[j].depth && !lineDiff(delivered[i], current[j], i, ctx)) { j++; continue; }
    if (!sibling(delivered[i]) || protectedRemoval(delivered[i])) return;
  }
  return j === m ? m : undefined;
}
function matchTarget(delivered, current, target, evidence) {
  if (delivered[target]?.incomplete) return { refuse: 'incomplete-subtree' };
  const result = matchTreeTarget(delivered, current, target, evidence);
  return current[result.to]?.incomplete ? { refuse: 'incomplete-subtree' } : result;
}
function matchTreeTarget(delivered, current, target, evidence) {
  // GTF1-1: the shift rule's switch rides on the cell's evidence (createMacReadState sets it per call).
  const shift = evidence.shift;
  const ctx = { ...makeCtx(delivered, { ...evidence, target }), delivered, current, fileDisclosure: evidence.fileDisclosure, batchStep: evidence.batchStep, clickWindow: evidence.clickWindow, query: evidence.query === true };
  ctx.display = new Set([...displayRows(delivered), ...displayRows(current)]);
  const d = delivered[target];
  if (!d) return { refuse: 'target-missing' };
  // Whole-read byte equality has no E1-E4 exceptions for consequential/secure
  // controls, regardless of whether the old number now names another control.
  if (consequentialTarget(d, delivered) || cellSecure(d)) {
    if (!unchangedConsequentialTree(delivered, current, target, ctx.clickWindow)) return { refuse: 'consequential-tree', why: 'consequential-tree' };
  }
  if (surfaceChanged(delivered, current, ctx)) return { refuse: 'surface' };
  if (evidence.replyLiteral) return shiftMatch(delivered, current, target, ctx);
  const same = check(delivered, current, target, ctx);
  // E2 belongs to the acted control at its last structural alignment. A new
  // button at the old number cannot borrow that control's identity freedom.
  const movedBefore = evidence.remaps?.has(target) === true;
  const stableIdentity = current[target] && identityText(d.body) === identityText(current[target].body);
  if (same.allow && (!movedBefore || stableIdentity)) {
    // GTF1-1 (F2): with the shift rule on, a twin of the target that appeared anywhere makes the number ambiguous.
    if (shift?.on === true) {
      const key = fingerprint(d), count = lines => lines.filter(row => fingerprint(row) === key).length;
      if (count(current) > count(delivered)) return { refuse: 'shift-ambiguous', why: 'shift-ambiguous' };
    }
    return { to: target, invariant: true };
  }
  const moved = remap(delivered, current, target, ctx);
  const anchored = idAnchor(delivered, current, target, ctx);
  if (anchored !== undefined && moved.to !== undefined && anchored !== moved.to)
    return { refuse: 'ambiguous-shift', invariant: false, why: same.why };
  if (moved.to === undefined && shift?.on === true && !shift.windowChanged) {
    const shifted = shiftMatch(delivered, current, target, ctx);
    if (shifted.to !== undefined && anchored !== undefined && shifted.to !== anchored)
      return { refuse: 'ambiguous-shift', invariant: false, why: same.why };
    if (shifted.to !== undefined) return { ...shifted, invariant: false, shift: true, why: same.why };
  }
  if (moved.to === undefined && anchored !== undefined) return { to: anchored, invariant: false, why: same.why, anchor: 'id' };
  return { ...moved, invariant: false, why: same.why };
}
export function compareMacElement(deliveredText, currentText, target, evidence = {}) {
  return matchTarget(numberedTree(deliveredText).lines, numberedTree(currentText).lines, target, evidence);
}

const wholeReadTruncated = snapshot => snapshot?.truncated === true && snapshot.incompleteRows === undefined;
const completeReadRows = snapshot => !snapshot.truncated;

// A choice is a projection of one numbered control. Its child can supply
// display text only. Selector matching continues to use the control itself.
function decisionChoices({ lines, snapshot }, hiddenValues) {
  const counts = new Map();
  const identity = row => identityText(row.body);
  for (const row of lines) counts.set(identity(row), (counts.get(identity(row)) ?? 0) + 1);
  const available = row => !row.incomplete && !cellSecure(row) && !inClosedMenu(row) &&
    !flags(row.body).some(flag => ['disabled', 'state unknown until opened'].includes(flag)) &&
    !row.parents.some(body => flags(body).includes('disabled'));
  const finderName = row => {
    if (snapshot.window.bundleId !== 'com.apple.finder' || row.role !== 'row' ||
        !flags(row.body).some(flag => ['selectable', 'selected'].includes(flag))) return;
    const fields = lines.slice(row.index + 1, row.end).filter(line => line.role === 'text field' &&
      (line.parentIndex === row.index || lines[line.parentIndex]?.role === 'cell' && lines[line.parentIndex].parentIndex === row.index) &&
      flags(line.body).some(flag => ['settable', 'file name', 'file name uncommitted'].includes(flag)));
    if (fields.length !== 1 || !available(fields[0])) return;
    const field = fields[0], info = describeHandle(undefined, field, lines);
    if (info.sensitive || info.highRisk || info.secure) return;
    // DriverTree replaces settable with the owning row for a Finder name.
    // Only a committed name can offer that row. The field stays read-only.
    const state = flags(field.body);
    if (!state.includes('settable')) {
      const owners = state.filter(flag => flag.startsWith('use app.fill on row '));
      if (!state.includes('file name') || state.includes('file name uncommitted') ||
          owners.length !== 1 || owners[0] !== `use app.fill on row ${row.index} with the new name`) return;
    }
    const urls = treeRowFields(field.body).fields.filter(([key]) => key === 'URL');
    if (urls.length !== 1 || !/^file:/i.test(urls[0][1])) return;
    try {
      const name = decodeURIComponent(new URL(urls[0][1]).pathname.split('/').at(-1));
      if (name && name === shownValue(field.body)) return name;
    } catch { /* No independently proved file name. */ }
  };
  const choices = [];
  for (const row of lines) {
    const kind = row.role, state = flags(row.body);
    const field = /^(?:text field|text entry area|text area|search field|search text field)$/.test(kind);
    const rename = finderName(row);
    const choice = BATCH_CHOICE_ROLES.includes(kind);
    const rating = kind === 'image' && /^\d+ stars?$/i.test(rowName(row.body));
    const op = rename ? 'fill' : field && state.includes('settable') ? 'setValue' :
      ['combo box', 'pop up button'].includes(kind) ? 'choose' :
      choice || rating || ['button', 'link', 'menu item', 'tab'].includes(kind) ? 'click' : null;
    if (!op || !available(row)) continue;
    const target = describeHandle(undefined, row, lines);
    const web = row.parents.some(body => role(body) === 'web area');
    // Display sensitivity (for example, "Reference code") suppresses
    // values. Only a distinct, named, ordinary web setter can still be
    // listed by its own label. This grants no admission exemption.
    const ordinary = web && op === 'setValue' && ['text field', 'text entry area'].includes(kind) &&
      !target.secure && !target.highRisk && !target.securityCode && !consequentialTarget(row, lines) &&
      counts.get(identity(row)) === 1 && Boolean(rowName(row.body));
    if (target.sensitive && (field || kind === 'combo box')) hiddenValues?.add(row.index);
    if (target.secure || (field || kind === 'combo box') && (target.highRisk || target.sensitive && !ordinary)) continue;
    let label = rename ?? rowName(row.body);
    if (!label) {
      const children = lines.slice(row.index + 1, row.end).filter(child => child.parentIndex === row.index &&
        child.depth === row.depth + 1 && child.role === 'text');
      if (children.length > 1) continue;
      const child = children[0];
      if (child) {
        if (!available(child) || child.end !== child.index + 1 || flags(child.body).length ||
            /Secondary Actions:/.test(child.body) || fieldClass(child.body).secure) continue;
        label = rowName(child.body) || shownValue(child.body) || '';
      }
    }
    const batch = Boolean(label && counts.get(identity(row)) === 1 && !target.highRisk && (!target.sensitive || ordinary) &&
      web && !row.parents.some(body => modalRole.test(role(body)) && role(body) !== 'standard window') &&
      (op === 'setValue' && ['text field', 'text entry area'].includes(kind) && !consequentialTarget(row, lines) ||
       (rating || choice && ['0', '1'].includes(shownValue(row.body))) && batchClickAllowed(row, lines)));
    choices.push({ n: row.index, role: kind, label, op, batch });
  }
  return choices;
}

export function createMacReadState({ shift = false, promptHasExactUrl = () => false } = {}) {
  const windows = new Map(), observations = new WeakMap();
  const protectedBindings = new Set();
  const nativeSnapshot = snapshot => observations.get(snapshot)?.native ?? snapshot;
  // C1 (GCK1 2.1): the shown record is what the client was shown, per window.
  // Only the stdout callback (endCell) writes it. Turn end and reset keep it,
  // because the model's context keeps it. Numbers bind to it in its own turn.
  const shown = new Map(), handles = new Map();
  // giv1c: handles an input completed on. Their element may then change value or flags, as an acted number may.
  const actedHandles = new Set();
  // A text entry row with a same-identity twin in either read can't be told from that twin moving into its place (D8
  // made the selection state, so a twin field matches by label alone). Refuse when its value changed (Neon 3c), its
  // number moved, or the twin count changed (an identical field inserted above it: invariant H1 fill-twin). Only the
  // roles D8 strips apply; an open pop up button's expanded copy (Firefox) is not a twin field.
  const twinCount = (lines, n) => lines.filter(row => row.index !== n && row.role === lines[n].role &&
    identityText(row.body) === identityText(lines[n].body)).length;
  const describeBatch = (name, row, lines) => ({
    ...describeHandle(name, row, lines),
    ...(row.role === 'image' && { batchRatingEqual: ratingEqual(row, lines) }),
    batchOrdinary: !bareRole(row.body) && !consequentialTarget(row, lines) &&
      !cellSecure(row) && !privateField(row, lines) && !flags(row.body).includes('disabled') &&
      (['text field', 'text entry area'].includes(row.role) && flags(row.body).includes('settable') ||
        ['radio button', 'checkbox', 'image'].includes(row.role) && batchClickAllowed(row, lines)),
    batchClickAllowed: batchClickAllowed(row, lines),
    batchAmbiguous: twinCount(lines, row.index) > 0,
  });
  function ratingEqual(row, lines) {
    const rating = batchRating(parseTree(lines.map(item => item.text).join('\n')).byNumber.get(row.index));
    return Boolean(rating && rating.text === rating.expected);
  }
  // Keep the last printed slice even on a failed call. Such a print grants
  // no change-note baseline, completeness, action receipt or recovery.
  const failedPrints = new Map();
  const printed = key => failedPrints.get(key) ?? shown.get(key)?.delivered;
  // Display receipt -> windows it may show. A display still in flight at reset
  // or turn end may have reached the client, so it withholds those records.
  const pendingDisplays = new Map();
  // The model can bind these receipts through their printed row references.
  // It needs a fresh full print before another display can reuse their rows.
  const foldedDisplays = new WeakSet();
  const decisionDisplays = new WeakSet();
  const withholdPending = () => {
    const order = ++displayOrder;
    for (const keys of pendingDisplays.values()) for (const key of keys) {
      const record = shown.get(key);
      if (record) shown.set(key, Object.freeze({ ...record, undelivered: Math.max(record.undelivered ?? 0, order) }));
    }
    pendingDisplays.clear();
  };
  let epoch = 0, displayOrder = 0, turn = 0;
  // GTF1-1: cells in which an action reported a new window, a window change or a focus change. The shift rule
  // stays off for the rest of such a cell. Cleared at turn end and reset; the newest 256 cells are kept.
  const windowChanges = new Set();
  const shiftFor = cell => shift ? { on: true, windowChanged: cell === undefined || windowChanges.has(cell) } : undefined;
  const keepShown = key => {
    const entry = windows.get(key);
    if (!entry?.delivered) return;
    // Only committed, visible rows can replace the control Claude saw. A
    // quiet read may temporarily give that same object a different job.
    const view = entry.delivered;
    if (view.ids) for (const i of entry.belief?.keys() ?? []) {
      const row = view.lines[i];
      if (row?.control) view.anchors.set(view.ids[i], { number: row.number, item: row.item, control: row.control });
    }
    shown.delete(key);
    shown.set(key, Object.freeze({ delivered: entry.delivered, belief: entry.belief, deliveryComplete: entry.deliveryComplete === true,
      undelivered: entry.undelivered, deliveredOrder: entry.deliveredOrder, turn }));
    if (shown.size > 256) shown.delete(shown.keys().next().value);
  };
  const shownFor = (key, entry, thisTurn) => {
    const record = shown.get(key);
    // Round 7: a replaced root's record (kept only so its ambiguity isn't lost) is no basis for anything. Its own line,
    // so the base line below (other suites' mutant anchor) stays verbatim.
    if (record?.replaced) return undefined;
    if (!record || thisTurn && record.turn !== turn) return undefined;
    try { verifyWindowIdentity(record.delivered.snapshot.window, entry.snapshot.window, 'darwin'); }
    catch { return undefined; }
    return record;
  };
  const counters = new Map(), books = new Map();
  function content({ body, role }, keyed) {
    const kind = keyed ? macDriverRole(body) : role;
    if (emptyState(body, kind)) return kind + body.slice(kind.length + 3);
    if (flags(body).includes('file name')) return withoutFlags(body);
    if (kind === 'menu item' && /^[01]$/.test(shownValue(body))) return identityText(body);
    return /^(?:text field|secure text field|text area|text entry area|search (?:text )?field|combo box|radio button|check ?box|switch|toggle button|slider|stepper|pop up button|scroll bar|row|progress indicator|value indicator|splitter|disclosure triangle|menu button|tab)$/.test(kind)
      ? identityText(body).trimEnd() : withoutSelection(withoutFlags(body));
  }
  // A shared ID cannot replace the name. Skip expanded rows and later status text.
  function itemKey(row, lines) {
    const key = [row.role === 'row' ? rowName(row.body, 'row') : ''];
    for (let i = row.index; i < row.end; i++) {
      const r = lines[i], kind = macDriverRole(r.body);
      if (i > row.index && kind === 'row') { i = r.end - 1; continue; }
      if (r.body.includes('ID: ') || r.body.includes('URL: '))
        for (const field of treeRowFields(r.body).fields) if (field[0] === 'ID' || field[0] === 'URL') key.push(field);
      if (r.body.includes('file name') && flags(r.body).includes('file name'))
        key.push(['file', shownValue(r.body) || rowName(r.body, kind)]);
      if (!key[0] && !/^(?:checkbox|radio button|switch|toggle button|disclosure triangle|progress indicator|value indicator|slider|stepper|scroll bar|splitter)$/.test(kind))
        key[0] = shownValue(r.body) || (kind === 'text' || kind === 'cell' && r.end === i + 1 ? rowName(r.body, kind) : '');
    }
    return JSON.stringify(key);
  }
  // number20: keep the driver role path, a nonempty name, or an ID unique
  // in both reads. Menu titles can omit a role. Values and flags don't count.
  function sameControl(a, b) {
    if (a.name && a.name === b.name || a.id && a.id === b.id) return true;
    while (a && b) {
      if (a.kind && b.kind && a.kind !== b.kind) return false;
      a = a.parent;
      b = b.parent;
    }
    return !a && !b;
  }
  function numberRows(key, view, helper, generation, text) {
    const { lines, ids } = view, last = books.get(key);
    const sameRoot = last && helper === last.helper && generation === last.generation;
    const live = sameRoot && ids?.some(id => last.entries.has(id));
    view.anchors = live ? last.anchors : new Map();
    const entries = live ? last.entries : new Map(), unique = new Map();
    for (const id of ids ?? []) unique.set(id, !unique.has(id));
    const controls = [], identifiers = new Map();
    for (const row of lines) {
      const parent = lines[row.parentIndex];
      if (ids) {
        const kind = macDriverRole(row.body), id = row.body.includes('ID: ') && rowId(row.body);
        const control = { kind, name: rowName(row.body, kind), id, parent: controls[row.parentIndex] };
        controls.push(control);
        if (id && identifiers.has(id)) identifiers.get(id).id = control.id = '';
        else if (id) identifiers.set(id, control);
      }
      row.list = parent?.list || ['list', 'table', 'outline'].includes(parent?.role);
      row.item = row.list && (row.role === 'row' || row.role === 'cell' && !parent.item)
        ? (parent.item ?? '') + itemKey(row, lines) : parent?.item;
    }
    const framing = text.replace(/^(?:\t*\d+ |The focused UI element is |sleight: no element in this read reports focus\.$).*\n?/gm, '').trimEnd();
    const same = sameRoot && !live && last.framing === framing && lines.length === last.lines.length && lines.every((row,i) => {
      const old = last.lines[i];
      return row.item === old.item && row.depth === old.depth && (row.body === old.body ||
        macDriverRole(row.body) === macDriverRole(old.body) && content(row, ids) === content(old, ids));
    });
    let next = counters.get(key) ?? 1;
    view.publicRows = new Map();
    for (const row of lines) {
      const i = row.index, id = ids?.[i], held = id && unique.get(id) && entries.get(id);
      const anchor = held && view.anchors.get(id);
      const matches = was => was && was.item === row.item && sameControl(was.control, controls[i]);
      const old = matches(anchor) ? anchor : held && held.number !== anchor?.number && matches(held) ? held : undefined;
      row.number = !i ? (sameRoot ? last.lines[0].number : counters.has(key) ? next++ : 0)
        : same ? last.lines[i].number : old ? old.number : next++;
      view.publicRows.set(row.number, i);
      if (row.number !== i) view.renumbered = true;
      if (id && unique.get(id)) {
        row.control = controls[i];
        // A quiet read can hand a number to code. Keep the control that first got it.
        entries.set(id, { number: row.number, item: row.item, control: old ? old.control : row.control });
      }
    }
    counters.set(key, next);
    books.delete(key);
    books.set(key, { helper, generation, entries, lines, framing, anchors: view.anchors });
    if (books.size > 16) books.delete(books.keys().next().value);
  }

  function projectNumbers(text, lines) {
    return text.replace(/^(\t*|The focused UI element is |sleight: list )(\d+)([ ,])(.*)$/gm,
      (line, prefix, index, sep, body) => {
        const row = lines[index];
        if (!row) return '';
        const group = body.includes('use app.fill on row ') && flagMatch(body);
        if (group) {
          const states = flags(body).map(flag => flag.replace(/^use app.fill on row (\d+) with the new name$/,
            (_, owner) => lines[owner] ? 'use app.fill on row ' + lines[owner].number + ' with the new name' : '')).filter(Boolean);
          body = body.replace(group.text, states.length ? '(' + states.join(', ') + ')' : '');
        }
        const result = prefix + row.number + sep + body;
        if (sep === ' ' && !prefix.startsWith('The focused')) row.display = result;
        return result;
      });
  }
  function read(result) {
    const key = bindingKey(result?.window), previous = windows.get(key);
    try {
      verifyWindowIdentity(result?.window, result?.window, 'darwin');
      if (previous) verifyWindowIdentity(previous.snapshot.window, result.window, 'darwin');
      else if (printed(key)) {
        try { verifyWindowIdentity(printed(key).snapshot.window, result.window, 'darwin'); }
        catch { shown.delete(key); failedPrints.delete(key); }
      }
      const reused = result.reused === true;
      if (typeof result.text !== 'string' || !Number.isSafeInteger(result.readId) || result.readId < 1 ||
          result.reused !== undefined && typeof result.reused !== 'boolean' ||
          (reused ? !previous || result.readId !== previous.snapshot.readId || result.text !== nativeSnapshot(previous.snapshot).text ||
            result.truncated === true || previous.snapshot.truncated : previous && result.readId <= previous.snapshot.readId) ||
          result.truncated !== undefined && typeof result.truncated !== 'boolean' ||
          !/^0 (?:standard window|floating window|system window|dialog window|window|sheet|dialog)\b/.test(result.text.split('\n', 2)[1] ?? '') ||
          [GUARD_MARK, GUARD_END, GUARD_OMIT_MARK].some(mark => result.text.includes(mark))) fail('DRIVER_PROTOCOL');
      const header = windowFromText(result.text);
      if (!header || header.app !== result.window.app || header.title !== result.window.title) fail('DRIVER_PROTOCOL');
      const incompleteRows = nativeReadSubtrees(result), tree = numberedTree(result.text, result);
      if (incompleteRows?.some(number => !tree.lines[number])) fail('DRIVER_PROTOCOL');
      const blocked = new Set(incompleteRows);
      // Review round 1 (Astra 2): the helper's root generation for this window number and process start. A different
      // generation from the previous read, or from the shown record, means another window replaced the one read before:
      // nothing shown or held of the earlier root carries over, so input needs a read of the new one.
      // -1: the helper keeps no record of this window's root (review round 2, Sonnet 3): never equal to any read.
      const rootGeneration = Number.isSafeInteger(result.rootGeneration) && result.rootGeneration >= 0 ? result.rootGeneration
        : result.rootGeneration === -1 ? Symbol('unknown root generation') : undefined;
      const helperIncarnation = typeof result.helperIncarnation === 'string' && result.helperIncarnation ? result.helperIncarnation : undefined;
      const last = previous ? previous.snapshot : shown.get(key)?.delivered.snapshot;
      // Review round 2 (Astra 1): another helper process can't vouch for the earlier root, so its reads start over too.
      const replacedRoot = Boolean(last) && (last.rootGeneration !== rootGeneration || last.helperIncarnation !== helperIncarnation);
      // Round 7 (Astra round 6 finding 2): flagged, not deleted, so what the shown tree said (two "Details") isn't lost:
      // no target binds until a read of the new root is delivered (keepShown replaces the record).
      if (replacedRoot && shown.has(key)) shown.set(key, Object.freeze({ ...shown.get(key), replaced: true }));
      const carried = replacedRoot ? undefined : previous;
      const protectedWindow = protectedBindings.has(key) || hasProtectedField(result.text, tree.lines);
      if (protectedWindow) protectedBindings.add(key);
      const display = new Map();
      const prior = observations.get(carried?.snapshot) ?? (!replacedRoot ? printed(key) : undefined);
      const ids = result[Symbol.for('sleight.rowKeys')]?.()?.[0] ?? (reused ? prior?.ids : undefined);
      let text = protectedWindow ? projectFields(result.text, display) : result.text;
      const cutList = result.truncated ? cutListNumber(result.text) : undefined;
      const view = { ...tree, ids, cutList, lines: tree.lines.map(row => ({ ...row, incomplete: blocked.has(row.index),
        display: display.get(row.index) ?? row.text })) };
      numberRows(key, view, helperIncarnation, rootGeneration, result.text);
      if (view.renumbered || text.includes('use app.fill on row ')) text = projectNumbers(text, view.lines);
      const snapshot = Object.freeze({ text, readId: result.readId, truncated: result.truncated === true,
        // Round 6 (Astra round 5 finding 5): whether the read said it was untruncated; an omitted flag is unknown.
        untruncated: result.truncated === false, rootGeneration,
        ...Array.isArray(result.pageDialogs) ? { pageDialogs: Object.freeze([...result.pageDialogs]) } : {},
        helperIncarnation, walkStrict: result.walkStrict === true, combinedCapture: result.combinedCapture === true,
        incompleteRows, hasIncompleteSubtrees: Boolean(result.incompleteSubtrees?.length), appWindows: windowCensus(result.appWindows), appWindowsBound: result.appWindows?.bound === true,
        attributeFaults: Number.isSafeInteger(result.attributeFaults) && result.attributeFaults >= 0 ? result.attributeFaults : undefined,
        window: Object.freeze({ ...result.window,
          ...result.window.bounds && { bounds: Object.freeze({ ...result.window.bounds }) } }) });
      const token = carried?.token ?? Symbol();
      // The worker and display share one projection. Admission still has the
      // original row flags, masks, values and native read identity.
      const native = text === result.text ? snapshot : Object.freeze({ ...snapshot, text: result.text });
      const slice = cutList === undefined ? (prior?.cutList !== undefined ? prior : prior?.slice) : undefined;
      observations.set(snapshot, { ...view, native, protectedWindow, slice, restored: prior?.restore,
        key, epoch, token, snapshot });
      windows.delete(key);
      // A window seen again after reset keeps its withheld-display mark.
      const kept = carried ? undefined : shown.get(key);
      windows.set(key, { snapshot, complete: snapshot.truncated ? carried?.complete : observations.get(snapshot), token, delivered: carried?.delivered, actions: carried?.actions,
        belief: carried?.belief, full: carried?.full, deliveryComplete: carried?.deliveryComplete, displayRedacted: carried?.displayRedacted,
        undelivered: carried ? carried.undelivered : kept?.undelivered, deliveredOrder: carried ? carried.deliveredOrder : kept?.deliveredOrder });
      if (windows.size > 16) windows.delete(windows.keys().next().value);
      return snapshot;
    } catch (error) { windows.delete(key); shown.delete(key); failedPrints.delete(key); throw error; }
  }
  const offsetOf = (view, n) => view?.publicRows.get(n);
  function stale() {
    throw Object.assign(Error('STALE_ELEMENT: The element changed. Read again or find it again.'),
      { code: 'STALE_ELEMENT', parentSafety: true, delivery: 'not-sent', retry: 'read-first' });
  }
  function address(before, current, index) {
    const to = offsetOf(current, before.lines[index]?.number);
    if (to === undefined) stale();
    return to;
  }
  const handleIndex = ({ observation, index }, current) => offsetOf(current, observation.lines[index]?.number);
  function targetRefs(method, params) {
    const targets = [['target', params.target]];
    if (!untargeted.has(method)) targets.push(['first', params.args?.[0]]);
    if (method === 'drag') targets.push(['second', params.args?.[1]]);
    return targets;
  }
  function matches(view, selector, method, probe = false) {
    const rows = selector.focused === true ? view.lines.filter(row => flags(row.body).includes('focused'))
      : selectorCandidates(view.lines, selector, method, probe).matches;
    if (rows.length || typeof selector.label !== 'string' || view.snapshot.window.bundleId !== 'com.apple.finder') return rows;
    return decisionChoices(view).filter(item => item.op === 'fill' && item.label === selector.label).map(item => view.lines[item.n]);
  }
  // A selector needs an ordinary walk. If time ran out before its visible
  // target, acquire that view again, then check both observations before input.
  function rowRead(method, params) {
    const { current } = newestFor(params);
    if (!current.snapshot.truncated) return;
    const slice = current.slice ?? printed(current.key);
    for (const [, ref] of targetRefs(method, params)) {
      if (ref === undefined || Array.isArray(ref) || ref?.focused === true) continue;
      if (typeof ref === 'number' || typeof ref?.handle === 'string') {
        const issued = typeof ref === 'number' ? { observation: slice, index: offsetOf(slice, ref) } : handles.get(ref.handle);
        const number = issued?.observation?.lines[issued.index]?.number;
        if (current.cutList === undefined && issued?.observation?.cutList !== undefined &&
            number !== undefined && !current.publicRows.has(number)) return 'visible';
      } else {
        if (current.cutList !== undefined) return 'ordinary';
        const selector = typeof ref === 'string' ? { id: ref } : ref;
        if (slice?.cutList !== undefined && !matches(current, selector, method, true).length && matches(slice, selector, method, true).length) {
          const view = ({ snapshot, lines, ids, token }) => ({ snapshot, lines, ids, token });
          current.restore = { slice: view(slice), prefix: view(current) };
          return 'visible';
        }
      }
    }
  }
  function resolveAction(method, params, cell, origin) {
    if (reads.has(method)) return;
    const { current } = newestFor(params);
    const mapped = [];
    for (const [slot, ref] of targetRefs(method, params)) {
      if (ref === undefined || Array.isArray(ref)) continue;
      let to;
      if (typeof ref === 'number') {
        if (Number.isSafeInteger(origin?.pickerRead) &&
            (current.snapshot.readId !== origin.pickerRead || current.pickerCell !== cell)) stale();
        to = offsetOf(current, ref);
        if (method === 'selectPayment' && to === undefined) return;
        if (to === undefined && ref >= counters.get(current.key)) fail('ELEMENT_NOT_FOUND');
        if (to === undefined) stale();
      } else if (typeof ref?.handle === 'string') {
        const issued = handles.get(ref.handle);
        if (issued?.observation.key !== current.key) fail('ELEMENT_NOT_FOUND');
        to = address(issued.observation, current, issued.index);
      } else {
        if (current.cutList !== undefined && !current.restored && ref?.focused !== true) fail('ELEMENT_NOT_FOUND');
        const selector = typeof ref === 'string' ? { id: ref } : ref;
        if (!selector || Object.keys(selector).length !== 1 && !dragLine(method, selector)) fail('INVALID_PARAMS');
        if (clipboardActivation.has(method) || method === 'drag') refuseClipboardWrite({ label: selector.label ?? selector.id ?? selector.line ?? '' });
        const candidates = matches(current, selector, method);
        if (candidates.length !== 1) fail('ELEMENT_NOT_FOUND');
        to = candidates[0].index;
        if (selector.focused !== true) for (const other of [current.slice, current.restored?.slice, current.restored?.prefix]) {
          if (!other) continue;
          const prior = matches(other, selector, method, true);
          if (prior.length > 1 || prior.length && address(other, current, prior[0].index) !== to) stale();
        }
      }
      if (!Number.isSafeInteger(to) || to < 0) fail('INVALID_PARAMS');
      if (!current.lines[to]) fail('ELEMENT_NOT_FOUND');
      mapped.push({ slot, to });
    }
    if (clipboardActivation.has(method) || method === 'drag') {
      if (method === 'performSecondaryAction') refuseClipboardWrite({ label: params.args?.[1] });
      for (const { slot, to } of mapped) {
        if (method === 'drag' && slot === 'second') continue;
        let row = current.lines[to];
        refuseClipboardWrite(row);
        // A drag can activate the source's containing control on mouse-down.
        if (method === 'drag') while (row?.parentIndex !== undefined) {
          row = current.lines[row.parentIndex];
          if (row.role === 'standard window') break;
          refuseClipboardWrite(row);
        }
      }
    }
    let nativeArgs = params.args && [...params.args], nativeTarget;
    // One pair per row of this exact read, allocated only for used rows.
    const pair = current.pair ??= i => {
      const row = current.lines[i];
      if (row) return row.refs ??= Object.freeze({ publicRow: new PublicRow(row.number), nativeIndex: new NativeIndex(i),
        body: row.body, parentBody: current.lines[row.parentIndex]?.body });
    };
    const nativeTree = current.nativeTree ??= new NativeTree(current.native, pair);
    const publicLabel = current.publicLabel ??= index => nativeTree.get(index)?.publicRow;
    const targets = mapped.map(({ slot, to }) => {
      if (slot === 'target') nativeTarget = to;
      else nativeArgs[slot === 'first' ? 0 : 1] = to;
      return Object.freeze({ slot, ...pair(to) });
    });
    const row = current.lines[mapped[0]?.to];
    if (row && (method === 'setValue' || method === 'performSecondaryAction'))
      nativeArgs = engineSurface(method, nativeArgs, row.body);
    // Safari number fields that report a text role expect text on the wire.
    if (method === 'setValue' && typeof nativeArgs[1] === 'number' &&
        /^(?:text field|text entry area|search field|combo box)\b/.test(row?.body ?? '')) nativeArgs[1] = String(nativeArgs[1]);
    return Object.freeze({ readId: current.snapshot.readId, nativeTree, publicLabel,
      targets: Object.freeze(targets), nativeArgs: Object.freeze(nativeArgs), nativeTarget,
      nativeLabel: n => offsetOf(current, n),
      wireLabel: i => {
        const label = Number.isSafeInteger(i) && i >= 0 && publicLabel(new NativeIndex(i));
        return label ? PublicRow.number(label) : undefined;
      },
      sheetPress: method === 'click' && row?.parents.some(body => role(body) === 'sheet'),
      fillReadback: () => fillReadbackEligible(targets.length === 1 && row, current.lines, current.snapshot.truncated) });
  }
  const displayDocument = (snapshot, document) => document?.sections?.length && observations.get(snapshot)?.renumbered
    ? { ...document, byOffset: true } : document;
  function projectReply(reply, snapshot, resolved) {
    if (reply?.[Symbol.for('sleight.rowKeys')]) delete reply[Symbol.for('sleight.rowKeys')];
    const view = observations.get(snapshot), number = i => view?.lines[i]?.number;
    if (reply?.pointerReceipt) reply = projectPointer(reply, typeof reply.text === 'string' ? number :
      reply.pointerReceipt.effect === 'value-changed' ? undefined : resolved?.wireLabel);
    if (!view || reply.text === snapshot.text || reply.text !== view.native.text) return reply;
    const sheet = reply.ownSheet;
    return { ...reply, text: snapshot.text, ...reply.document && { document: displayDocument(snapshot, reply.document) },
      ...sheet && { ownSheet: { ...sheet, rows: sheet.rows.map(number), defaultButton: number(sheet.defaultButton) } } };
  }
  const beliefKey = row => row.depth + ':' + identityText(row.body);
  // Only the parent can associate a projection with its original observation.
  // A projection is an exact line prefix with the relay's own omission notice.
  function shownRows(observed, shown, redacted = false) {
    if (typeof shown !== 'string') return undefined;
    let prefix = shown;
    if (!redacted && shown !== observed.snapshot.text) {
      const cut = shown.indexOf('\nsleight: ');
      if (cut < 0 || !/^\nsleight: \d+ tree lines omitted(?:\.| to keep the result and engine docs within the size limit\. Use a filtered read for missing information\.)$/.test(shown.slice(cut))) return undefined;
      prefix = shown.slice(0, cut);
      if (!observed.snapshot.text.startsWith(prefix + '\n')) return undefined;
    }
    const lines = new Set(prefix.split('\n'));
    const belief = new Map(observed.lines.filter(row => !row.incomplete && lines.has(row.display)).map(row => [row.index, beliefKey(row)]));
    if (!belief.has(0) || observed.lines.some(row => surfaceRole.test(row.role) &&
        (row.role !== 'menu' || !flags(row.body).includes('collapsed') || flags(row.body).includes('expanded')) && !belief.has(row.index))) return undefined;
    return belief;
  }
  // The picker still needs its own current inspection before dispatch.
  function returnToCell(snapshot, cell, { read = true } = {}) {
    const observation = observations.get(snapshot);
    if (read && cell !== undefined && observation?.epoch === epoch) observation.pickerCell = cell;
  }
  function handle(snapshot, row, only, cell) {
    const observation = observations.get(snapshot), entry = observation && windows.get(observation.key);
    if (!observation || observation.epoch !== epoch || entry?.token !== observation.token ||
        !Number.isSafeInteger(row) || !observation.lines[row] || observation.lines[row].incomplete) fail('INVALID_PARAMS');
    const name = 'h' + globalThis.crypto.randomUUID().replaceAll('-', '');
    handles.set(name, Object.freeze({ observation, index: row, epoch, cell, ...only ? { only } : {} }));
    if (handles.size > 4096) handles.delete(handles.keys().next().value);
    if (actedHandles.size > 4096) actedHandles.delete(actedHandles.keys().next().value);
    return name;
  }
  // giv1c: the parent queries of an intent verb (GCK1 2.1, giv1b row). None reads, sends or grants evidence.
  // Each answer names rows of the window's newest parent read by handle, with the parent's row classes.
  function sensitiveWriteTarget(binding, number, method) {
    const entry = windows.get(bindingKey(binding)), current = entry && observations.get(entry.snapshot);
    if (!current) return false;
    return sensitiveWriteRows(current.native.text, current, offsetOf(current, number), method === 'typeText');
  }
  const newestFor = params => {
    const entry = windows.get(bindingKey(params));
    if (!entry) fail('APP_NOT_ACQUIRED');
    return { entry, current: observations.get(entry.snapshot) };
  };
  function resolveRef(method, params, cell) {
    if (!['click', 'setValue'].includes(method) || !Array.isArray(params?.args) || params.args.length !== 1 || params.target !== undefined)
      fail('INVALID_PARAMS');
    const { entry, current } = newestFor(params);
    const readRows = !current.restored && rowRead(method, params);
    if (readRows) return { readRows };
    const resolved = resolveAction(method, params, cell);
    if (!resolved.targets.length) fail('INVALID_PARAMS');
    const to = NativeIndex.number(resolved.targets[0].nativeIndex);
    const described = describeHandle(handle(entry.snapshot, to, undefined, cell), current.lines[to], current.lines);
    if (described.secure) secureRefusal();
    if (method === 'click' || entry.snapshot.window.bundleId === 'com.apple.finder') {
      const { text } = entry.snapshot;
      described.target = verbTarget(parseTree(text), described.row);
      if (method === 'click' && params.textReadId !== entry.snapshot.readId) described.view = text;
    }
    return described;
  }
  function matchHandle(name, params) {
    const { entry, current } = newestFor(params), issued = handles.get(name);
    if (!issued || issued.observation.key !== current.key) return null;
    const index = handleIndex(issued, current);
    return current.lines[index] ? { entry, current, issued, index } : null;
  }
  function rebind(name, params, cell, checkoutVerb, batch = false) {
    const match = matchHandle(name, params, cell, checkoutVerb);
    if (!match) return null;
    const { entry, current, issued, index } = match;
    if (issued.observation !== current && cellSecure(current.lines[index])) return { secure: true, sensitive: true };
    const acted = actedHandles.has(name);
    const next = handle(entry.snapshot, index, issued.only, cell ?? issued.cell);
    if (acted) actedHandles.add(next);
    return (batch ? describeBatch : describeHandle)(next, current.lines[index], current.lines);
  }
  function handlesFor(params, rows, cell) {
    if (!Array.isArray(rows) || rows.length > 256) fail('INVALID_PARAMS');
    const { entry, current } = newestFor(params);
    return rows.map(row => {
      const line = Number.isSafeInteger(row) ? current.lines[offsetOf(current, row)] : undefined;
      return line && !cellSecure(line) ? describeHandle(handle(entry.snapshot, line.index, undefined, cell), line, current.lines) : null;
    });
  }
  function endCell(content, snapshots, { projections = new Map(), redactions = new Map(), canDeliver = () => true, defer = false } = {}) {
    const candidates = new Map();
    for (const snapshot of snapshots) {
      const observed = observations.get(snapshot), entry = observed && windows.get(observed.key);
      if (!observed || observed.epoch !== epoch || entry?.token !== observed.token) continue;
      const shown = redactions.get(snapshot) ?? projections.get(snapshot) ?? snapshot.text;
      const matches = candidates.get(shown) ?? new Map();
      matches.set(observed.key, observed); candidates.set(shown, matches);
    }
    for (const item of content ?? []) {
      if (item.type !== 'text') continue;
      const matches = candidates.get(item.text);
      if (matches?.size !== 1) continue;
      const observed = matches.values().next().value;
      const entry = windows.get(observed.key), belief = shownRows(observed, item.text, redactions.has(observed.snapshot));
      if (!belief) continue;
      // Final write callbacks can arrive out of order. Never restore an older map.
      const last = printed(observed.key);
      if (last?.token === observed.token && last.snapshot.readId > observed.snapshot.readId) continue;
      failedPrints.delete(observed.key);
      if (!canDeliver(observed.snapshot)) {
        failedPrints.set(observed.key, observed);
        if (failedPrints.size > 256) failedPrints.delete(failedPrints.keys().next().value);
        continue;
      }
      entry.delivered = observed; entry.actions = undefined;
      observed.slice = observed.restored = undefined;
      entry.deliveryComplete = completeReadRows(observed.snapshot) && (item.text === observed.snapshot.text || redactions.has(observed.snapshot));
      entry.full = entry.deliveryComplete && !redactions.has(observed.snapshot) ? observed : undefined;
      entry.displayRedacted = redactions.has(observed.snapshot);
      entry.belief = belief;
      if (!defer) keepShown(observed.key);
    }
  }
  function prepareDisplay(content, snapshots, { compact = false, forceFull = new Set(), deliveryContent = content, readOrigins,
    allowDelivery = true, allowRecovery = new Set(), incomplete = [], withheld = [], prompt, actionNumbers = true, endorseNumbers = true,
    projections = new Map(), redactions = new Map(), leanNavigation, decision, decisionTargets, fullTree, shortcutSave } = {}) {
    // Some parent paths pass the original receipt alongside the worker copy.
    // Project it before either copy can be used as a diff or delivery basis.
    const masked = new Map();
    for (const snapshot of snapshots) {
      const native = nativeSnapshot(snapshot);
      if (native !== snapshot && observations.get(snapshot)?.protectedWindow) masked.set(native.text, snapshot.text);
    }
    if (masked.size) {
      const project = item => item.type === 'text' && masked.has(item.text) ? { ...item, text: masked.get(item.text) } : item;
      content = content.map(project);
      deliveryContent = deliveryContent.map(project);
    }
    const displayText = snapshot => redactions.get(snapshot) ?? projections.get(snapshot) ?? snapshot.text;
    const displayedRows = (observation, value) => shownRows(observation, value, redactions.has(observation.snapshot));
    const canDeliver = snapshot => allowDelivery || allowRecovery.has(snapshot);
    const candidates = new Map(), scratch = new Map(), fullTexts = new Set(), turn = epoch, order = ++displayOrder;
    const recoveries = new Map(), beliefs = new Map(), full = new Map(), projected = new Map(), seenInCell = new Map(), affected = new Set();
    const mark = (key, force = false) => {
      if (!force && !compact && allowDelivery) return;
      // The shown record keeps the mark, also for a window not read since reset.
      const record = shown.get(key);
      if (record && !(record.deliveredOrder > order))
        shown.set(key, Object.freeze({ ...record, undelivered: Math.max(record.undelivered ?? 0, order) }));
      const entry = windows.get(key);
      if (!entry || entry.deliveredOrder > order) return;
      entry.undelivered = Math.max(entry.undelivered ?? 0, order);
      affected.add(key); recoveries.delete(key);
      // Keep the in-cell history blocked too, even after a later complete read.
      scratch.set(key, null);
    };
    for (const snapshot of withheld) {
      const observation = observations.get(snapshot);
      if (observation?.epoch === epoch) mark(observation.key, true);
    }
    for (const snapshot of incomplete) {
      const observation = observations.get(snapshot);
      if (observation?.epoch === epoch) mark(observation.key);
    }
    for (const snapshot of snapshots) {
      const observation = observations.get(snapshot), entry = observation && windows.get(observation.key);
      if (!observation || observation.epoch !== epoch || entry?.token !== observation.token) continue;
      if (snapshot.truncated || forceFull.has(snapshot)) fullTexts.add(snapshot.text);
      const matches = candidates.get(displayText(snapshot)) ?? new Map();
      matches.set(observation.key, snapshot); candidates.set(displayText(snapshot), matches);
    }
    // A worker may repeat exact current rows beside the parent's complete
    // display (for example a display-value filter). They add no belief. E5
    // below also ignores nonexact copies for windows with a parent baseline.
    const currentRows = new Set(), parentBaselines = new Set();
    for (const snapshot of snapshots) {
      const observation = observations.get(snapshot), entry = observation && windows.get(observation.key);
      if (canDeliver(snapshot) && candidates.get(displayText(snapshot))?.size === 1 &&
          content.some(item => item.type === 'text' && item.text === displayText(snapshot))) parentBaselines.add(observation.key);
      if (!snapshot.truncated && entry?.snapshot === snapshot && candidates.get(displayText(snapshot))?.size === 1 &&
          content.some(item => item.type === 'text' && item.text === snapshot.text))
        for (const row of observation.lines) currentRows.add(row.display.trim());
    }
    const exactCurrentRows = item => {
      if (item.type !== 'text') return false;
      const rows = item.text.trim().split('\n').map(row => row.trim()).filter(Boolean);
      return rows.length > 0 && rows.every(row => /^\d+ /.test(row) && currentRows.has(row));
    };
    // While a write is unacknowledged, another diff against the old baseline
    // could omit a value that the pending write changed. Send the later tree whole.
    // A stored or partial tree has no certified baseline in this cell. It may
    // change what the model believes before a following current read.
    let treeLines;
    const lineKeys = new Map(), partialCache = new Map();
    const partialKeys = item => {
      if (item.type !== 'text' || candidates.get(item.text)?.size === 1 || exactCurrentRows(item)) return [];
      if (partialCache.has(item)) return partialCache.get(item);
      if (!treeLines) {
        treeLines = new Set();
        // Include intermediate observations and retained delivered trees once.
        const sources = new Set([...snapshots, ...[...windows.values()].flatMap(entry =>
          [entry.snapshot, entry.delivered?.snapshot].filter(Boolean))]);
        for (const snapshot of sources) {
          const key = observations.get(snapshot)?.key;
          if (key === undefined) continue;
          for (const row of snapshot.text.split('\n')) {
            const line = row.trim();
            if (!line) continue;
            treeLines.add(line);
            const keys = lineKeys.get(line) ?? new Set();
            keys.add(key); lineKeys.set(line, keys);
          }
        }
      }
      const matches = new Set();
      let unknownTree = false;
      for (const row of item.text.split('\n')) {
        const line = row.trim();
        if (treeLines.has(line)) for (const key of lineKeys.get(line)) matches.add(key);
        else {
          const printed = line.replaceAll('\\t', '\t');
          unknownTree ||= /^(?:Window: |sleight: (?:lines changed|no change since)|[+-] ?\t*\d+ |\t*\d+(?: |$))/.test(printed) || printedNumber.test(printed);
        }
      }
      // Wrapped or JSON-escaped numbered rows without an exact line match have
      // unknown ownership, so conservatively block every retained window.
      const keys = unknownTree ? [...new Set([...windows.keys(), ...shown.keys()])] : [...matches];
      // E5: the exact parent tree is the baseline for its window. Copies grant
      // no rows, even when they resemble a diff or contain forged numbers.
      const blocked = keys.filter(key => !parentBaselines.has(key));
      partialCache.set(item, blocked); return blocked;
    };
    const unboundTree = content.some(item => partialKeys(item).length > 0);
    const canCompact = compact && pendingDisplays.size === 0 && !unboundTree;
    const displayed = content.map(item => {
      for (const key of partialKeys(item)) mark(key, true);
      const matches = item.type === 'text' && candidates.get(item.text);
      if (matches?.size !== 1) return item;
      const snapshot = matches.values().next().value, observation = observations.get(snapshot);
      if (!canDeliver(snapshot) || !displayedRows(observation, item.text)) {
        mark(observation.key, true); return item;
      }
      if (snapshot.truncated || projections.has(snapshot)) mark(observation.key, true);
      const entry = windows.get(observation.key);
      const previous = seenInCell.get(observation.key) ?? entry?.delivered;
      if (previous && snapshot.readId < previous.snapshot.readId) {
        mark(observation.key, true); return item;
      }
      seenInCell.set(observation.key, observation);
      recoveries.set(observation.key, observation);
      // A removal line can quote a value from the last public display.
      if (observation.protectedWindow && !entry?.delivered?.protectedWindow) return item;
      if (snapshot.truncated || redactions.has(snapshot) || projections.has(snapshot) || !entry?.deliveryComplete ||
          entry.displayRedacted || foldedDisplays.has(entry.delivered) || decisionDisplays.has(entry.delivered) ||
          !canCompact || entry.undelivered ||
          scratch.has(observation.key) && scratch.get(observation.key) === null) return item;
      let compactor = scratch.get(observation.key);
      if (!compactor) {
        compactor = createReadCompactor({ compactReacquire: true, compactAcquisition: false, prompt, renumberRefusalNote: false, reacquireNumbers: actionNumbers, removalDiffs: !actionNumbers,
          stableNumbers: true, callTrees: false, scrollNote: false,
          screenshotReads: false, actionNumbers, endorseNumbers });
        const baseline = entry.delivered?.snapshot;
        if (baseline) compactor.process([{ type: 'text', text: baseline.text }], { forceFull: true, filterMark: null });
        scratch.set(observation.key, compactor);
      }
      const output = compactor.process([item], { acquisition: true, code: actionNumbers ? 'app.getAXState()' : '',
        forceFull: fullTexts.has(snapshot.text), filterMark: null });
      const candidate = output.length === 1 ? output[0] : undefined;
      const prefix = snapshot.text.split('\n').slice(0, 2).join('\n') + '\n';
      const nativeDiff = candidate?.text.startsWith(prefix) &&
        /^sleight: (?:lines changed|no change since)/.test(candidate.text.slice(prefix.length));
      // The ChatGPT path can fold degraded button metadata by ID. Delivery of
      // every current line here requires exact text, so keep that read whole.
      if (!candidate || candidate.text !== snapshot.text && !nativeDiff || /button lines returned fewer attributes/.test(candidate.text)) {
        compactor.process([item], { forceFull: true, filterMark: null }); return item;
      }
      // gturns1: after "no change", say the numbers the model holds are current when its delivered belief matches every
      // complete numbered row of this read. In 108 recorded Glide runs the model read the window again after the bare
      // line 34 times. After a diff that renumbered rows it didn't show, the belief differs and the line stays bare
      // (review 1, Sonnet, finding 4). The ChatGPT relay's wording is unchanged.
      const belief = windows.get(observation.key)?.belief;
      if (endorseNumbers && candidate.text.endsWith('\nsleight: no change since the last full tree you saw for this window.') && belief &&
          observation.lines.every(row => !Number.isSafeInteger(row.index) || row.incomplete || belief.get(row.index) === beliefKey(row)))
        return { ...candidate, text: candidate.text.slice(0, -1) + UNCHANGED_NUMBERS_CURRENT };
      return candidate;
    });
    for (let i = 0; i < displayed.length; i++) {
      const matches = content[i]?.type === 'text' && candidates.get(content[i].text);
      if (matches?.size !== 1) continue;
      const snapshot = matches.values().next().value, observation = observations.get(snapshot), key = observation.key;
      if (!canDeliver(snapshot) || !displayedRows(observation, content[i].text)) continue;
      if (displayed[i].text === displayText(snapshot)) {
        beliefs.set(key, displayedRows(observation, displayed[i].text));
        if (completeReadRows(snapshot) && displayed[i].text === snapshot.text) full.set(key, observation);
      } else {
        // Carry belief by number while policy records stay indexed by offset.
        const old = beliefs.get(key) ?? windows.get(key)?.belief, belief = new Map();
        const previous = projected.get(key) ?? windows.get(key)?.delivered;
        for (const row of observation.lines) {
          const i = offsetOf(previous, row.number);
          if (old?.get(i) === beliefKey(row)) belief.set(row.index, beliefKey(row));
        }
        for (const line of displayed[i].text.split('\n')) {
          const added = /^\+ \t*(\d+) /.exec(line);
          if (!added) continue;
          const row = observation.lines[offsetOf(observation, Number(added[1]))];
          if (row?.display === line.slice(2)) belief.set(row.index, beliefKey(row));
        }
        beliefs.set(key, belief);
      }
      projected.set(key, observation);
    }
    let navigation, folded;
    if (leanNavigation && !pendingDisplays.size && !unboundTree && !incomplete.length && !withheld.length) {
      const { snapshot, before, grantedValues = [] } = leanNavigation, observation = observations.get(snapshot);
      const entry = observation && windows.get(observation.key);
      const at = displayed.findIndex(item => item.type === 'text' && item.text === snapshot.text);
      if (at >= 0 && observation && full.get(observation.key) === observation && recoveries.get(observation.key) === observation &&
          entry?.snapshot === snapshot && entry.full && entry.delivered === entry.full && !entry.undelivered && !foldedDisplays.has(entry.full) &&
          !entry.full.snapshot.hasIncompleteSubtrees && !snapshot.hasIncompleteSubtrees && !forceFull.has(snapshot) &&
          !redactions.has(snapshot) && !projections.has(snapshot)) {
        const projected = projectNavigationTree(snapshot.text, before, entry.full.snapshot.text, displayed);
        // Generated row references can match a value absent from the source tree.
        if (projected !== undefined && !grantedValues.some(value => containsGrantedValue(projected, value))) navigation = projected;
        // The acknowledged baseline already showed each folded number with
        // exactly this row. The delivery maps above still hold the full tree.
        if (navigation !== undefined && navigation !== snapshot.text) {
          displayed[at] = { ...displayed[at], text: navigation };
          folded = observation;
        }
      }
    }
    // Prepare the serialized item and its authority together. Only a unique,
    // current parent observation is eligible. Never parse worker JSON for C1.
    const decisions = new Map(), withheldKeys = new Set();
    if (decision) for (const snapshot of snapshots) {
      if (forceFull.has(snapshot) || allowRecovery.has(snapshot) || decisionTargets && !decisionTargets.has(snapshot)) continue;
      const observation = observations.get(snapshot);
      if (observation) withheldKeys.add(observation.key);
    }
    if (decision) for (const [key, observation] of recoveries) {
      const { snapshot, lines } = observation;
      if (!withheldKeys.has(key) || decisionTargets && !decisionTargets.has(snapshot) ||
          windows.get(key)?.snapshot !== snapshot || !snapshot.untruncated || snapshot.hasIncompleteSubtrees ||
          forceFull.has(snapshot) || projections.has(snapshot) || redactions.has(snapshot) ||
          candidates.get(snapshot.text)?.size !== 1 || !beliefs.has(key)) continue;
      const index = content.findLastIndex(item => item.type === 'text' && item.text === snapshot.text);
      if (index < 0) continue;
      const hiddenValues = new Set();
      const choices = decisionChoices(observation, hiddenValues);
      for (const choice of choices) choice.n = lines[choice.n].number;
      const display = displayed[index].text.split('\n').map(line => {
        const match = /^(?:(?:[+-] )?\t*|The focused UI element is )(\d+) (.*)$/.exec(line);
        if (!match || !editableField.test(role(match[2])) ||
            !hiddenValues.has(offsetOf(observation, Number(match[1]))) && !fieldClass(match[2]).sensitive) return line;
        return line.replace(/(?:, | )(?:Value|Selected text): .*/, ', Value: [value hidden]');
      }).join('\n');
      const entry = windows.get(key);
      const previous = !pendingDisplays.size && !entry.undelivered && decisionDisplays.has(entry.delivered) &&
        entry.delivered.protectedWindow === observation.protectedWindow
        ? entry.delivered.snapshot : undefined;
      const result = decision(snapshot, display, choices, previous);
      if (!result) continue;
      const listed = new Map();
      for (const choice of result.choices) {
        if (!choices.includes(choice)) throw Error('DRIVER_PROTOCOL');
        const i = offsetOf(observation, choice.n);
        listed.set(i, beliefKey(lines[i]));
      }
      beliefs.set(key, listed);
      full.delete(key);
      const item = { type: 'text', text: decisionText(result) };
      decisions.set(observation, item);
      withheldKeys.delete(key);
      displayed[index] = item;
    }
    for (const key of withheldKeys) mark(key, true);
    // Cap only fallback displays, after decisions, privacy and per-window
    // coalescing. Never use a shortened display as a full diff baseline.
    const windowIds = new Map();
    for (const [i, item] of displayed.entries()) {
      const matches = candidates.get(content[i].text);
      if (!matches || item.type !== 'text' || !item.text.startsWith('Window: ')) continue;
      // A display label only. Equal trees still grant no rows or delivery baseline.
      const origin = readOrigins?.get(content[i]);
      const source = origin === undefined
        ? matches.size === 1 && matches.values().next().value
        : [...matches.values()].find(row => row.window.windowId === origin);
      if (source) windowIds.set(item, source.window.windowId);
    }
    const shortened = new Set(), shortItems = [];
    if (fullTree) for (let i = displayed.length - 1; i >= 0; i--) {
      const item = displayed[i];
      if (item.type !== 'text' || !item.text.startsWith('Window: ')) continue;
      const matches = candidates.get(content[i].text);
      if (!matches || [...matches.values()].some(snapshot => fullTree.has(snapshot))) continue;
      const flash = shortcutSave && item.text === shortcutSave.text && matches.size === 1 &&
        matches.values().next().value === shortcutSave && quietSaveTree(item.text);
      const cut = flash || fallbackTree(item.text);
      if (!cut) continue;
      const parts = [{ ...item, text: cut.text }];
      // If controls alone exceed the tree budget, keep their numbers separately.
      if (cut.extra.length) parts.push({ type: 'text', text: cut.extra.join('\n') });
      if (windowIds.has(item)) windowIds.set(parts[0], windowIds.get(item));
      displayed.splice(i, 1, ...parts);
      shortItems.push(...parts);
      // The menu shorthand is reversible. Only an actual cut loses rows
      // and invalidates the full observation for the next diff.
      if (cut.complete) continue;
      for (const [key, snapshot] of matches) {
        shortened.add(snapshot);
        const belief = beliefs.get(key);
        if (belief && recoveries.get(key)?.snapshot === snapshot)
          for (const n of belief.keys()) if (!cut.numbers.has(recoveries.get(key).lines[n].number)) belief.delete(n);
      }
    }
    const serialized = [...decisions.values(), ...shortItems].map(item => [item, item.text]);
    const receipt = Symbol();
    pendingDisplays.set(receipt, new Set(snapshots.map(snapshot => observations.get(snapshot)?.key).filter(key => key !== undefined)));
    return { content: displayed, decisionItems: new Set(decisions.values()), shortened, windowIds,
      decisionSnapshots: new Set([...decisions.keys()].map(row => row.snapshot)),
      ...navigation !== undefined ? { leanNavigation: true } : {},
      deliveredSnapshots: new Set([...recoveries.values()].filter(observation => beliefs.has(observation.key)).map(observation => observation.snapshot)),
      commit(error) {
        const pending = pendingDisplays.delete(receipt);
        if (!pending || turn !== epoch) return;
        if (serialized.some(([item, value]) => item.text !== value || !displayed.includes(item))) error = true;
        if (error) { for (const key of [...affected, ...recoveries.keys()]) mark(key, !!decision); return; }
        // Only this parent's generated display can vouch for the corresponding
        // full observations. Worker-authored diff text never enters endCell.
        const previousFull = new Map([...windows].map(([key, entry]) => [key, entry.full]));
        // Partial reads show their actual lines, even in decision mode.
        endCell(deliveryContent, snapshots.filter(snapshot => {
          const row = observations.get(snapshot);
          return snapshot.truncated || !withheldKeys.has(row?.key);
        }), { projections, redactions, canDeliver, defer: true });
        for (const [key, observation] of recoveries) {
          const entry = windows.get(key);
          if (entry?.delivered !== observation || entry.undelivered > order) continue;
          entry.undelivered = undefined; entry.deliveredOrder = order;
          entry.belief = beliefs.get(key); entry.full = entry.deliveryComplete && !entry.displayRedacted ? full.get(key) ?? previousFull.get(key) : undefined;
          if (shortened.has(observation.snapshot)) { entry.full = undefined; entry.deliveryComplete = false; }
          if (observation === folded) foldedDisplays.add(observation);
          if (decisions.has(observation)) {
            decisionDisplays.add(observation);
            entry.full = undefined;
          }
          keepShown(key);
        }
      } };
  }
  // GSG1-1: an untargeted key after an unverified outcome goes on only when the newest read shows one focused text
  // field, and C1 binds to it, by exact identity, the element the model's basis names: the field this cell's input
  // last went to, or else the focused row of this turn's shown record. A focus the model never saw refuses.
  const keyField = /^(?:text field|search field|search text field|text area|text entry area|combo box)$/;
  function keyFocus(binding, cell, method) {
    const key = bindingKey(binding), entry = windows.get(key);
    if (!entry || cell === undefined || cell === null || entry.snapshot.truncated) return false;
    if (!entry.actions || entry.actions.cell !== cell) entry.actions = { cell, writes: new Map(), acted: new Set(), remaps: new Map() };
    const actions = entry.actions, record = shownFor(key, entry, true), current = observations.get(entry.snapshot);
    if (!record || record.undelivered || !current || wholeReadTruncated(record.delivered.snapshot)) return false;
    const delivered = record.delivered, focusedRows = lines => lines.filter(row => flags(row.body).includes('focused'));
    const [now, ...others] = focusedRows(current.lines);
    if (!now || others.length || now.incomplete || !keyField.test(now.role) || cellSecure(now) ||
        consequentialTarget(now, current.lines)) return false;
    let from = actions.focus;
    if (from === undefined) {
      const [shownFocus, ...more] = focusedRows(delivered.lines);
      if (!shownFocus || more.length) return false;
      from = shownFocus.index;
    }
    const row = delivered.lines[from];
    if (!row || row.incomplete || record.belief?.get(from) !== beliefKey(row)) return false;
    const identity = fingerprint(row);
    if (fingerprint(now) !== identity || fingerprintCount(delivered.lines, identity) !== 1 ||
        fingerprintCount(current.lines, identity) !== 1) return false;
    actions.shift = shiftFor(cell);
    if (matchTarget(delivered.lines, current.lines, from, actions).to !== now.index) return false;
    actions.keyFocus = { from, readId: entry.snapshot.readId };
    return true;
  }
  return {
    read, resolveAction, projectReply, endCell, prepareDisplay, returnToCell, keyFocus, resolveRef, rebind, handlesFor, sensitiveWriteTarget,
    handle: (snapshot, n, ...args) => handle(snapshot, offsetOf(observations.get(snapshot), n), ...args),
    nativeSnapshot, rowRead,
    sameObject(before, after, n) {
      const a = observations.get(before), b = observations.get(after), i = offsetOf(a, n), j = offsetOf(b, n);
      return !!a?.lines[i]?.control && !!b?.lines[j]?.control && a.anchors === b.anchors && a.ids[i] === b.ids[j];
    },
    displayDocument,
    protectedWindow: binding => protectedBindings.has(bindingKey(binding)),
    deliveredTree: binding => windows.get(bindingKey(binding))?.delivered?.native.text,
    changedSinceDisplay(snapshot) {
      const previous = shown.get(bindingKey(snapshot.window))?.delivered.snapshot;
      return Boolean(previous && previous.text !== snapshot.text);
    },
    noteWindowChange(cell) {
      if (cell === undefined) return;
      windowChanges.add(cell);
      if (windowChanges.size > 256) windowChanges.delete(windowChanges.values().next().value);
    },
    // Neon 9a: element handles a cell's code was given last for that cell.
    finishCell(cell) {
      if (cell !== undefined) for (const [name, issued] of handles) if (issued.cell === cell) { handles.delete(name); actedHandles.delete(name); }
    },
    displayContext: binding => { const entry = windows.get(bindingKey(binding)); return entry && {
      F: entry.full?.snapshot.text, Ok: entry.complete?.snapshot.text, believed: new Map(entry.belief) }; },
    fullTree: binding => nativeSnapshot(windows.get(bindingKey(binding))?.snapshot)?.text,
    // gfast1: the newest read of the window as one frozen snapshot (text, readId, completeness, window).
    snapshot: binding => windows.get(bindingKey(binding))?.snapshot,
    isCurrentSnapshot: snapshot => windows.get(bindingKey(snapshot.window))?.snapshot === snapshot,
    invalidate: binding => { windows.delete(bindingKey(binding)); shown.delete(bindingKey(binding)); failedPrints.delete(bindingKey(binding)); },
    // gshown1 (review round 3): every window the model was shown, of any turn, as its read reported it.
    shownWindows: () => [...shown.values()].map(record => structuredClone(record.delivered.snapshot.window)),
    // Both keep the shown record (C1). A turn end only stops its numbers (D2).
    endTurn() { epoch++; turn++; windowChanges.clear(); withholdPending(); handles.clear(); actedHandles.clear(); for (const entry of windows.values()) { entry.delivered = undefined; entry.actions = undefined; entry.belief = undefined; entry.full = undefined; } },
    // Keep public counters across a reset. Only the same helper can reuse addresses.
    reset() { epoch++; windowChanges.clear(); withholdPending(); handles.clear(); actedHandles.clear(); windows.clear(); },
  };
}

function verifiedBatchChange(before, after, step) {
  if (before.role !== after.role || before.depth !== after.depth || secureField(before.body) || secureField(after.body)) return false;
  const state = (row, omit) => flags(row.body).filter(flag => !omit.includes(flag)).join();
  if (step.method === 'setValue') return (before.role === 'text field' || before.role === 'text entry area') &&
    typeof step.value === 'string' &&
    state(before, ['focused']) === state(after, ['focused']) && ownWrite(before.body, after.body, step.value) === true;
  // This proves image identity only. The caller also checks the scale's status.
  if (before.role === 'image') return withoutState(before.body, 'focused') === withoutState(after.body, 'focused');
  return BATCH_CHOICE_ROLES.includes(before.role) &&
    identityText(before.body) === identityText(after.body) &&
    state(before, ['focused', 'checked']) === state(after, ['focused', 'checked']) &&
    !flags(before.body).includes('checked') && flags(after.body).includes('checked') &&
    shownValue(before.body) === '0' && shownValue(after.body) === '1';
}

function handleSecure(row, field) {
  // gsafe16 G16.3: an ancestor by C1's secure test too (cellSecure), so a field under a protected parent reads secure.
  return secureField(row.body) || field.secure || row.parents.some(parent => secureField(parent) || secureRow(parent, { maskedValue: false }));
}

export function fillReadbackEligible(row, lines, truncated) {
  return Boolean(!truncated && row && !row.incomplete &&
    ['text field', 'search field', 'text entry area'].includes(row.role) &&
    !handleSecure(row, fieldClass(row.body)));
}
