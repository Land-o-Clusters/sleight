// Value fields alone escape LF, CR, tab and backslash. Decode after parsing
// rows and attributes so provider text never supplies tree structure.
const escapes = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

// DriverTree.swift prints and escapes this closed vocabulary, in field order.
export const TREE_FIELD_KEYS = Object.freeze(['Description', 'Help', 'Field Label', 'Value', 'Details', 'Placeholder', 'ID', 'URL', 'Selected text', 'Secondary Actions']);
export const TREE_FIELD_KEY = TREE_FIELD_KEYS.join('|');

export function escapeTreeValue(value) {
  let output = '';
  for (const scalar of String(value ?? '')) {
    const point = scalar.codePointAt(0);
    const illegal = (point & 0xffff) >= 0xfffe || point >= 0xfdd0 && point <= 0xfdef;
    const control = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(scalar) && !/[\u200e\u200f]/u.test(scalar);
    const text = escapes[scalar] ?? (control || illegal ? ' ' : scalar);
    if (output.length + text.length > 16384) break;
    output += text;
  }
  return output;
}

// Closure-free because document-scope serializes this helper into the engine.
export function unescapeTreeValue(value) {
  return typeof value === 'string'
    ? value.replace(/\\([\\nrt])/g, (_, char) => ({ '\\': '\\', n: '\n', r: '\r', t: '\t' })[char]) : value;
}

// The Mac helper's printed Value also marks a colon: after a field key ("hello, ID\: 9", giv1f) and after "URL" in web
// text ("URL\: "). Every backslash in a printed Value is escaped, so "\:" is always a mark. One pass decodes both
// marks and the codec, so a literal backslash before a colon stays.
export function unescapeFieldValue(value) {
  return typeof value === 'string'
    ? value.replace(/\\([\\nrt:])/g, (_, char) => ({ '\\': '\\', n: '\n', r: '\r', t: '\t', ':': ':' })[char]) : value;
}
