import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const mutations = {
  'skip-file-name-rename': {
    file: 'repl/cua.mjs',
    before: 'if (observed.bundleId === \'com.apple.finder\' && typeof args[1] === \'string\' &&',
    after: 'if (false && observed.bundleId === \'com.apple.finder\' && typeof args[1] === \'string\' &&',
  },
  'row-fill-catch': {
    file: 'repl/intent-verbs.mjs',
    before: 'if (!fallbackRefusal(error)) throw error;\n          return finish(false, `not done: ${error.code}${rowFocusDetail(error)}`);',
    after: 'throw error;',
  },
  'fill-row-line': {
    file: 'repl/cell-contract.mjs',
    before: '    return `${label} -> ${helperDelivery(row)}`;',
    after: "    if (row.verb === 'fill' && row.sent && !helperUncertain(row)) return `${label} -> done`;\n" +
      '    return `${label} -> ${helperDelivery(row)}`;',
  },
  'allow-file-field-write': {
    file: 'repl/intent-verbs.mjs',
    before: "if (row?.flags.includes('file name')) {",
    after: 'if (false) {',
  },
  'omit-file-name-flag': {
    file: 'mac-driver/diff.mjs',
    before: '|settable|file name|float|',
    after: '|settable|float|',
  },
  'allow-set-value-on-file-name': {
    file: 'mac-safety.mjs',
    before: "  if (method === 'setValue') refuseFileNameWrite(rows, args[0]);\n",
    after: '',
  },
  'drop-file-name-row-from-ledger': {
    file: 'repl/action-ledger.mjs',
    before: '? { fileNameRow: fault.fileNameRow } : {},',
    after: '? {} : {},',
  },
  'skip-printed-file-url': {
    file: 'repl/intent-verbs.mjs',
    before: 'if (!hasPrintedFileURL(fileRow)) return finish(false, \'not done: ROW_FILE_URL_UNCONFIRMED\');',
    after: '',
  },
  'skip-filename-mismatch': {
    file: 'repl/intent-verbs.mjs',
    before: "if (row?.flags.includes('file name uncommitted')) {",
    after: 'if (false) {',
  },
};

for (const [kind, name] of Object.entries({ lf: 'name\n.txt', tab: 'name\t.txt', slash: 'name/.txt', ls: 'name\u2028.txt',
  ps: 'name\u2029.txt', function: 'name\uF700.txt', dot: '.', 'dot-dot': '..' })) {
  const clause = "if (!text.trim() || CONTROL.test(text) || /[\\/\\p{Cf}\\uF700-\\uF8FF]/u.test(text) || ['.', '..'].includes(text))";
  mutations['name-' + kind] = { file: 'repl/intent-verbs.mjs', before: clause,
    after: `if (text !== ${JSON.stringify(name)} && (${clause.slice(4, -1)}))` };
}

const mutation = mutations[process.env.GTF15F_LEDGER_MUTANT];
assert.ok(mutation, 'select a GTF15f ledger mutant');
const target = new URL(`../../plugins/sleight/lib/${mutation.file}`, import.meta.url).href;
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url !== target) return result;
    const source = result.source.toString();
    assert.equal(source.split(mutation.before).length, 2, 'one mutation site');
    return { ...result, source: source.replace(mutation.before, mutation.after) };
  },
});
