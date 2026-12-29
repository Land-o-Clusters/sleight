// D5 (gsens1): a value written to a sensitive field never shows in automatic output. runtime-select.mjs and
// mac-driver/diff.mjs withhold any text holding one of the values they're given, as written or with its separators
// gone or changed (a page that prints 5555555555554444 for 5555 5555 5555 4444, Astra review 1, finding 15).
// Letters and digits only; a printed escape (\n, \r, \t in a tree Value) is a separator too.
const compact = text => text.replace(/\\[nrt]/gu, ' ').replace(/[^\p{L}\p{N}]/gu, '');

export function containsGrantedValue(text, value) {
  if (typeof text !== 'string' || typeof value !== 'string' || !value) return false;
  if (text.includes(value)) return true;
  const letters = compact(value);
  return letters.length >= 3 && compact(text).includes(letters);
}

// D60 and D63: a granted security code or expiry never shows, an explicitly requested read included (Astra review 4,
// finding 6). The lines holding it go; if a copy is still left across lines, none of the text shows.
export function withoutWriteOnly(text, values) {
  const holds = part => [...values].some(value => containsGrantedValue(part, value));
  if (typeof text !== 'string' || !holds(text)) return text;
  const kept = text.split('\n').filter(line => !holds(line)).join('\n');
  return holds(kept) ? '' : kept;
}
