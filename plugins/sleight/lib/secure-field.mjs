// The parent's one secure-field detector (GCK1 C2). It reads DriverTree rows: "secure text field (settable) Password"
// is AXSecureTextField or its subrole, and a row inside one inherits it, as the helper's `inheritedSecure` does
// (native/DriverTree.swift). Platform signals refuse every write, selection and named action. The helper's name rule
// (native/DriverSemantic.swift valueEvidence) also refuses value writes and selections. secureName is the wider
// redaction list of action-outcomes.mjs, for text the model sees, never a reason to send.
import { treeRowFields } from './tree-fields.mjs';

const flagsOf = body => /^[a-z ]+? \(([^)]*)\)/.exec(body)?.[1].split(/,\s*/) ?? [];
const valueOf = body => /(?:^|, )Value: ?(.*?)(?=, [A-Za-z][A-Za-z ]*:|$)/.exec(body)?.[1];
// Any leading mask character counts, except a closed bold or italic pair (Word prints bold as **text**).
const startsMasked = value => /^\s*(?:[•●·]|\*(?!\*?[^*\s][^*]*?\*))/.test(value ?? '');

export const secureRole = body => typeof body === 'string' &&
  /^(?:secure (?:text )?field|password (?:text )?field)(?=[ ,(]|$)/.test(body);

// Keep the legacy Value scan and also check the parsed Value on untitled rows.
export function secureRow(body, { maskedValue = true } = {}) {
  if (typeof body !== 'string') return false;
  const flags = flagsOf(body);
  return secureRole(body) || flags.includes('secure') || flags.includes('protected') || /\bAXSecureTextField\b/.test(body) ||
    maskedValue && (startsMasked(valueOf(body)) ||
      treeRowFields(body).fields.some(([key, value]) => key === 'Value' && startsMasked(value)));
}

export const SECURE_NAME = /password|passcode|passphrase|\bpin\b|recovery (?:key|code|phrase)|secret key|security code|verification code|one-time|\botp\b|\bcv[cv]2?\b|api key|access token|protected|passwort|kennwort|mot de passe|contrase[ñn]a|senha|wachtwoord|l[öo]senord|adgangskode|salasana|has[łl]o|пароль|密码|パスワード|비밀번호|jelsz[óo]/i;
export const secureName = text => typeof text === 'string' && SECURE_NAME.test(text);

// Rows of one DriverTree read: number, body and parent numbers, by tab depth.
export function treeRows(text) {
  const rows = new Map(), stack = [];
  if (typeof text !== 'string') return rows;
  for (const line of text.split('\n')) {
    const match = /^(\t*)(\d+) (.*)$/.exec(line);
    if (!match) continue;
    const depth = match[1].length, number = Number(match[2]);
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    rows.set(number, { number, depth, body: match[3], parents: stack.map(row => row.number) });
    stack.push({ number, depth });
  }
  return rows;
}

// DriverTree's footer records the last focused row. A container can also be flagged focused.
export function focusedRow(text, rows = treeRows(text)) {
  const footer = typeof text === 'string' ? /^The focused UI element is (\d+) /m.exec(text) : null;
  if (footer && rows.has(Number(footer[1]))) return Number(footer[1]);
  let focused;
  for (const row of rows.values()) if (row.number !== 0 && flagsOf(row.body).includes('focused')) focused = row.number;
  return focused;
}

// Whether row n of a read, or any row it sits inside, is secure: a secure role or subrole, a secure or protected flag
// or a masked value. Field names never decide it (D157 protection 5).
export function secureTarget(text, n, { rows = treeRows(text) } = {}) {
  const row = rows.get(n);
  if (!row) return false;
  return secureRow(row.body) || row.parents.some(parent => secureRow(rows.get(parent)?.body, { maskedValue: false }));
}
