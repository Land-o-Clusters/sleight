// Words Glide's results: a helper's delivery, the shortened tree and the decision summary. It binds no number and
// admits no input: numbers bind through C1 (mac-driver/diff.mjs) whatever is printed here.
import { parseTree } from './intent-verbs.mjs';
import { role, selectorLabel } from '../tree-fields.mjs';

export const helperUncertain = row => row.uncertain || row.settled < row.requests;
export function helperDelivery(row) {
  if (helperUncertain(row)) return row.sent ? 'input sent; further delivery unknown' : 'unknown: input may have arrived';
  return row.sent ? 'input sent' : 'not done: no input sent';
}
export const showsVerbEffect = row => row.verbEffect && !row.stopped && !row.helperStop &&
  !helperUncertain(row) && row.disposition !== 'sent-partial';
export const helperStopLine = row => `stopped (${row.helperStop}); ${helperDelivery(row)}`;

// Keep the label and the value as a unit. A link's child often repeats its
// name, so look for the answer in the next cell of that row, never inside the link.
function shortAnswers(tree) {
  const pairs = new Map();
  const named = row => row.label || row.attrs.Description || row.attrs.Value;
  const cell = row => named(row) ? row : row.children.find(child =>
    ['text', 'heading', 'link'].includes(child.role) && named(child));
  for (const parent of parseTree(tree).rows) {
    const children = parent.children;
    for (let i = 1; i < children.length; i++) {
      let label = children[i - 1], value = children[i];
      if (parent.role === 'row' && label.role === 'cell' && value.role === 'cell') {
        label = cell(label);
        value = cell(value);
        if (!label || !value || value.role === 'link') continue;
      } else if (value.role !== 'text' || !(label.role === 'heading' ||
          label.role === 'text' && /[:：]$/.test(label.label.trim()))) continue;
      if (!named(label) || !named(value) || pairs.has(label.number) ||
          Buffer.byteLength(value.body) > 1024 || Buffer.byteLength(label.body) > 1024) continue;
      const pair = [];
      pairs.set(label.number, pair);
      pairs.set(value.number, pair);
    }
  }
  return pairs;
}

// Work from the already publishable tree. Reserve space for controls across
// the whole window before spending it on prose or structural rows.
export function fallbackTree(tree) {
  if (!tree.startsWith('Window: ') || Buffer.byteLength(tree) <= 12000) return;
  // A long collapsed menu can crowd out the app's values. If the entire
  // observation fits by spelling its repeated roles once, keep every line,
  // including indentation, IDs and disabled state. Never alias a literal row.
  if (/^\t*\d+ menu item \((?:disabled, )?selectable, collapsed\)/m.test(tree) &&
      !/^\t*\d+ (?:disabled )?item\b/m.test(tree)) {
    const text = tree.replace(/^(\t*\d+ )menu item \((disabled, )?selectable, collapsed\)(?= |$)/gm,
      (_, prefix, disabled) => prefix + (disabled ? 'disabled item' : 'item')) +
      '\nsleight: "item" means a selectable, collapsed menu item. "disabled item" is also disabled.';
    if (Buffer.byteLength(text) <= 12000) {
      const numbers = new Set(Array.from(tree.matchAll(/^\t*(\d+) /gm), row => Number(row[1])));
      return { text, numbers, complete: true, extra: [] };
    }
  }
  const note = 'sleight: Shortened tree. For more, call app.getAXState({disableDiffing:true}).';
  const lines = tree.split('\n'), kept = [], numbers = new Set(), extra = [];
  const answers = shortAnswers(tree), tiers = [[], [], [], [], [], []];
  for (const [i, line] of lines.entries()) {
    const match = /^\t*(\d+) (.*)$/.exec(line);
    if (!match) { tiers[0].push({ i, line }); continue; }
    const [, n, body] = match;
    const priority = n === '0' || /^(?:sheet|dialog|alert|popover|system window)\b|\bfocused\b/.test(body) ? 0 :
      /^text .*?\bValue: /.test(body) && Buffer.byteLength(body) <= 1024 ? 1 :
      /^(?:container|group|list|scroll area|splitter|cell|column|table|toolbar|tab group)\b/.test(body) ? 5 :
      /^(?:text(?! field| entry area| area)|heading|image(?! \d+ stars?))\b/.test(body) ? 4 :
      answers.size && body.startsWith('link ') ? 3 : 1;
    let short = body.startsWith('link ') ? body.replace(/, URL: https?:\/\/\S+$/, '') : body;
    // A document can be one field. Keep its number and label without
    // returning its entire value as a separate overflow control.
    if ((priority <= 1 || priority === 3) && Buffer.byteLength(short) > 1024)
      short = short.replace(/\bValue: .+$/, 'Value: [shortened]');
    const kind = role(short), label = selectorLabel({ body: short, role: kind });
    const row = { i, line: n + ' ' + short, n: Number(n), kind, label };
    const pair = answers.get(row.n);
    if (pair && priority > 1) {
      if (!pair.length) tiers[2].push(pair);
      pair.push(row);
    } else tiers[priority].push(row);
  }
  let left = 12000 - Buffer.byteLength(note);
  const shown = new Map(), omitted = [];
  for (const [priority, rows] of tiers.entries()) for (const entry of rows) {
    const group = priority === 2 ? entry : [entry];
    const size = group.reduce((sum, row) => sum + Buffer.byteLength(row.line) + 1, 0);
    for (const row of group) {
      const { i, line, n, kind, label } = row;
      if (size <= left) kept[i] = line;
      else if (priority <= 1 || /^\d+ link /.test(line)) extra.push(line);
      else { if (label) omitted.push(row); continue; }
      if (n !== undefined) numbers.add(n);
      if (label) shown.set(label, shown.has(label) && shown.get(label) !== kind ? null : kind);
    }
    if (size <= left) left -= size;
  }
  // Replay resolves labels across roles. Losing a sibling text row can
  // turn an ambiguous button label into an apparently unique one.
  for (const { line, n, kind, label } of omitted) {
    if (shown.has(label) && shown.get(label) !== kind) {
      extra.push(line);
      numbers.add(n);
    }
  }
  return { text: [...kept.filter(Boolean), note].join('\n'), numbers, extra };
}

function choiceLine({ n, op, batch, role, label }, detail) {
  return `${n} ${op}${batch ? ' batch' : ''} ${role}: ${label}` + (detail ? '\t' + detail : '');
}

// Move the numbered choice to the native row's position. Only combine an
// exact label with its own flags and destination or value. Richer rows
// retain the ordinary fact and choice, as do rows in a change list.
export function inlineChoice(choice, body) {
  const match = choice.role === 'link'
    ? /^link (?:(\(collapsed\)) )?(?:Description: )?(.+?)(?:, URL: (https?:\/\/\S+))?$/.exec(body)
    : choice.role === 'radio button'
      ? /^radio button (?:(\([^)]+\)) )?(?:Description: )?(.+?)(?:, (Value: .*))?$/.exec(body)
      : null;
  if (!match || match[2] !== choice.label) return;
  const detail = [match[1], match[3]].filter(Boolean).join(' ');
  // Keep the original standalone string for the parent's privateMember
  // comparison, even though the wire now joins it with the action.
  choice.inlineSource = choice.role === 'link' && detail ? detail : body;
  return choiceLine(choice, detail);
}

// Fold only a complete, identical group of window furniture. All numbered
// controls, the address, status, focus, selection and page facts stay explicit.
export function foldChrome(facts, positions, previous) {
  const chrome = [...positions].map(i => facts[i]);
  if (!chrome.length || chrome.length !== previous?.length || chrome.some((line, i) => line !== previous[i]))
    return { chrome, text: facts };
  return { chrome, text: ['Browser chrome unchanged.', ...facts.filter((_, i) => !positions.has(i))] };
}

// Keep C1's numbered objects until the wire boundary. Only the parent builds these lines.
export function decisionText(result) {
  const choices = result.choices.filter(choice => !choice.inlineSource).map(choice => choiceLine(choice));
  const wire = { ...result, choices };
  // Even on success, prefix counts proof, and a sent step can still need a read.
  if (wire.status === 'done') {
    for (const key of ['basis', 'code', 'untouchedFrom', 'state']) if (wire[key] === null) delete wire[key];
    for (const key of ['steps', 'lost', 'choices']) if (!wire[key].length) delete wire[key];
  }
  return JSON.stringify(wire);
}

// The caller supplies only parent receipts. A missing comparison cannot turn a
// sent step into a verified step, even if a later step succeeded.
export function decisionResult({ op, basis, rows = [], outcomes = [], proof = false, code, needRead = false,
  cancelled = false, interrupted = false, failedStep, state = null, choices = [] }) {
  const steps = rows.map((row, i) => [i + 1, Number.isSafeInteger(row) ? row : null, outcomes[i] ?? 'untouched']);
  const proved = step => step[2] === 'verified' || step[2] === 'equal';
  const first = steps.findIndex(step => !proved(step));
  const prefix = first < 0 ? steps.length : first;
  const lost = steps.filter(step => step[2] === 'lost').map(step => step[0]);
  // Completion counts sends. The prefix still counts only proved effects.
  const unfinished = steps.find(step => step[0] === failedStep || !proved(step) && step[2] !== 'sent');
  const untouchedFrom = steps.find(step => step[2] === 'untouched')?.[0] ?? null;
  const status = cancelled ? 'cancelled' : steps.some(step => step[2] === 'unknown') ? 'unknown' :
    !code && !interrupted && !unfinished && (steps.length > 0 || proof) ? 'done' :
    steps.some(step => !['untouched', 'refused', 'equal'].includes(step[2])) ? 'partial' : 'refused';
  const unresolved = !steps.length ? null : status === 'done' ? 0 : unfinished?.[0] ?? steps.length;
  return { v: 1, op, basis: Number.isSafeInteger(basis) && basis > 0 ? basis : null, status,
    code: code ?? null, steps, prefix, unresolved, untouchedFrom, lost, needRead: Boolean(needRead),
    state: cancelled ? null : state, choices: cancelled || needRead || !state?.read ? [] : choices };
}
