import { MAC_DRIVER_ROLES } from './mac-driver/roles.mjs';
import { TREE_FIELD_KEY, unescapeFieldValue as unescapeTreeValue } from './repl/tree-value.mjs';
import { regexWord } from './action-labels.mjs';

// This separate driver line marks a viewport cut. An app label always has a row number.
export function cutListNumber(text) {
  const match = /^sleight: list (\d+), \d+\/\d+ rows\. Scroll for more\.$/m.exec(text);
  return match ? Number(match[1]) : undefined;
}

// The driver prints one state group immediately after its role.
const stateFlag = 'disabled|focused|selected|selectable|checked|expanded|collapsed|settable|file name|float|boolean|state unknown until opened|file name uncommitted|use app\\.fill on row \\d+ with the new name|value cut from \\d+ UTF-16 units';
const flagPattern = new RegExp(`^\\((?:${stateFlag})(?:, (?:${stateFlag}))*\\)(?= |$)`);
function flagMatch(body) {
  const name = role(body), offset = name ? name.length + 1 : 0;
  const match = flagPattern.exec(body.slice(offset));
  return match && { text: match[0], offset };
}
const flags = body => flagMatch(body)?.text.slice(1, -1).split(', ') ?? [];
function withoutFlags(body) {
  const match = flagMatch(body);
  if (!match) return body;
  const tail = body.slice(match.offset + match.text.length);
  return match.offset ? body.slice(0, match.offset - 1) + tail : tail.replace(/^ /, '');
}
// The driver's closed role vocabulary (DriverTree.swift driverRoles and driverSubroles, default "container"), longest match
// first. A regex that stops at the first capital letter reads "button cancel" as the role "button cancel".
const allRoles = [...MAC_DRIVER_ROLES, 'group', 'search text field', 'text area', 'system window', 'dialog window', 'window', 'system dialog', 'check box', 'pop over', 'web dialog'].sort((a, b) => b.length - a.length);
const printedNumber = new RegExp(`\\b\\d+ (?:${allRoles.join('|')})(?:\\b|,)`);
const rolePrefix = new RegExp('^(?:' + allRoles.map(regexWord).join('|') + ')(?=[ ,]|$)');
const role = body => rolePrefix.exec(body)?.[0] ?? '';
const fieldStart = new RegExp(`^(?:${TREE_FIELD_KEY}): `);
const fieldBoundary = new RegExp(`, (?=(?:${TREE_FIELD_KEY}): )`);
function actionLabelParts(line) {
  const field = /^(?:text field|text area|text entry area|search field|search text field|combo box|link)$/.test(role(line));
  return withoutFlags(line).slice(role(line).length).replace(/^,? /, '').split(fieldBoundary)
    .filter(part => !fieldStart.test(part) || /^Description: /.test(part) || !field && /^Value: /.test(part))
    .map(part => part.startsWith('Value:') ? unescapeTreeValue(part.replace(/^Value: ?/, '')) : part.replace(/^Description: ?/, ''));
}
const actionLabel = line => actionLabelParts(line).join(' ');
const parsedReads = new WeakMap();
function numberedTree(text, read, allowGaps = false) {
  const cached = read && parsedReads.get(read);
  if (cached && cached.text === text) return cached;
  const numbers = new Map(), lines = [], stack = [];
  let previous = -1;
  for (const line of text.split('\n')) {
    const match = /^(\t*)(\d+) (.*)$/.exec(line);
    if (!match) continue;
    const depth = match[1].length, number = Number(match[2]);
    if (!Number.isSafeInteger(number) || (allowGaps ? number <= previous : number !== lines.length))
      throw Object.assign(Error('DRIVER_PROTOCOL'), { code: 'DRIVER_PROTOCOL' });
    previous = number;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop().end = lines.length;
    const row = { text: line, depth, key: match[1] + match[3], body: match[3], role: role(match[3]),
      parents: stack.map(parent => parent.body), parentIndex: stack.at(-1)?.index, index: lines.length, end: undefined };
    numbers.set(number, lines.length); lines.push(row); stack.push(row);
  }
  while (stack.length) stack.pop().end = lines.length;
  const tree = { numbers, lines };
  if (read) parsedReads.set(read, { ...tree, text });
  return tree;
}

export { numberedTree, actionLabel, actionLabelParts, role, flagMatch, flags, withoutFlags,
  printedNumber, fieldStart, fieldBoundary };

// Metadata begins after a comma and space, or immediately after the role and states when the row has no title.
// document-scope injects this parser and its two constants into the ChatGPT engine.
export function treeRowFields(body, fieldKeys = TREE_FIELD_KEY, extraKey = '', controlValueLabel = false) {
  const keys = fieldKeys + (extraKey ? '|' + extraKey : '');
  const engineRole = /^(?:alert dialog|alertdialog|static text|search text field|email field|telephone number field|text entry area|text entry|text area|check box|menuitemcheckbox|menuitemradio|group|region|section|main|navigation|banner|complementary|content info|form|system window|window)(?=[ ,]|$)/.exec(body)?.[0];
  // These three engine spellings can also begin a Glide title. Prefer the
  // Glide role unless an undelimited field key follows the compound role and its optional states.
  const titleCollision = engineRole === 'alert dialog' || engineRole === 'text entry' || engineRole === 'text area';
  const engineBoundary = !titleCollision || new RegExp(`^ (?:\\([^()]*\\) )?(?:${keys}): `).test(body.slice(engineRole.length));
  const role = (engineBoundary ? engineRole : undefined) ??
    MAC_DRIVER_ROLES.find(name => body === name || body.startsWith(name + ' ') || body.startsWith(name + ',')) ?? '';
  // Glide prints one state group, including () to separate a title that starts with a parenthesis.
  const start = role ? /^,? (?:\([^()]*\)(?: |$))?/.exec(body.slice(role.length))?.[0].length ?? 0 : 0;
  const offset = role.length + start;
  const tail = body.slice(offset);
  const marks = [...tail.matchAll(new RegExp(`(?:^|, )(${keys}): `, 'g'))];
  // The ChatGPT engine can print a button or link title beginning with Value:.
  // Payment and consent must consider that text as the control's own wording.
  if (controlValueLabel && (role === 'button' || role === 'link') && body[offset - 2] !== ',' && tail.startsWith('Value: ')) marks.shift();
  const fields = marks.map((mark, i) => [mark[1], tail.slice(mark.index + mark[0].length, marks[i + 1]?.index)]);
  const labelEnd = marks[0]?.index ?? tail.length;
  return { prefix: body.slice(0, offset + labelEnd).trimEnd(), label: tail.slice(0, labelEnd).trimEnd(), fields };
}

// A different control can inherit the exact printed line when focus or a value moves.
export function replayIdentity(body) {
  const plain = withoutFlags(body), { label, fields } = treeRowFields(plain);
  return JSON.stringify([role(plain), label, fields.filter(([key]) => key !== 'Value' && key !== 'Selected text')]);
}

const selectorParts = row => withoutFlags(row.body).slice(row.role.length).replace(/^,? /, '').split(fieldBoundary);
export function selectorLabel(row) {
  const parts = selectorParts(row);
  const title = parts.find((part, i) => i === 0 && !fieldStart.test(part))
    ?.replace(/ \(submenu, \d+ items\)$/, '');
  const description = parts.find(part => part.startsWith('Description: '))?.slice(13).replace(/ \(submenu, \d+ items\)$/, '');
  return title || description || '';
}

// Mirror the native retained-map label/ID selectors. Unknown and ambiguous
// selectors refuse before any policy keyed by element number runs.
export function selectorMatches(row, target) {
  if (typeof target.line === 'string') return row.body === target.line;
  if (typeof target.id === 'string') return selectorParts(row).includes('ID: ' + target.id);
  return typeof target.label === 'string' && target.label === selectorLabel(row);
}

export function treeRowFieldsCode() {
  return `(() => {
    const MAC_DRIVER_ROLES = ${JSON.stringify(MAC_DRIVER_ROLES)}, TREE_FIELD_KEY = ${JSON.stringify(TREE_FIELD_KEY)};
    return (${treeRowFields.toString()});
  })()`;
}
