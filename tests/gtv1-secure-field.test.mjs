import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

if (process.env.GTV1_DROP_MASK_CHECK === '1') {
  const checks = new Map([
    ['native-arguments.mjs', "fields.some(([key, value]) => key === 'Value' && /^\\s*(?:[•●·]|\\*(?!\\*?[^*\\s][^*]*?\\*))/.test(value))"],
    ['secure-field.mjs', 'maskedValue && (startsMasked(valueOf(body)) ||\n' +
      "      treeRowFields(body).fields.some(([key, value]) => key === 'Value' && startsMasked(value)))"],
  ]);
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    const check = checks.get(url.split('/').at(-1));
    if (!check) return loaded;
    const source = String(loaded.source);
    assert.equal(source.split(check).length, 2, `one mask check in ${url}`);
    return { ...loaded, source: source.replace(check, 'false') };
  } });
}

const { guardedCode } = await import('../plugins/sleight/lib/document-scope.mjs');
const { refuseMacInputRowClasses } = await import('../plugins/sleight/lib/mac-safety.mjs');

const readFixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const namedRow = readFixture('gdp1/firefox-popup.tree.txt').split('\n')
  .find(line => /^\t+39 text field \(settable\) Email, Value: /.test(line)).trimStart();
const unnamedRow = JSON.parse(readFixture('rt11d-notes-own-write.json')).current.split('\n')
  .find(line => /^\t+18 text field \(settable\) Value: violet, Placeholder: Replace$/.test(line)).trimStart();
const tree = row => `Window: "Fixture", App: Editor.\n0 standard window Fixture\n\t${row}\nThe focused UI element is ${row}`;
// Preserve the recorded role, flags, labels and row numbers. The bullet spelling
// comes from the masked typing replay in bench/runtime-parity-results/gpb1/combined.tap.
const variants = [
  [namedRow.replace(/Value: .+$/, 'Value: ••••, Frame: 10, 20, 140, 25'), 'Frame suffix'],
  [namedRow.replace(/Value: .+$/, 'Value: ••••, text'), 'text suffix'],
  [unnamedRow.replace('Value: violet', 'Value: ·, text'), 'unnamed control with a single mask character'],
  [unnamedRow.replace('Value: violet', 'Value: * item'), 'an asterisk run followed by a space'],
  [unnamedRow.replace('Value: violet', 'Value: ***a'), 'an asterisk run with one revealed character'],
];

async function engineRecovery(row) {
  const sent = [];
  const raw = { getAXState: async () => tree(row), typeText: async value => sent.push(value), paste: async value => sent.push(value) };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  const code = 'const editor = await cua.getApp("Editor"); await editor.getAXState(); await editor.typeText("café");';
  let message;
  await assert.rejects(runInNewContext(`(async () => { ${guardedCode(code, { title: 'Fixture', app: 'Editor' })} })()`, context),
    error => { message = error.message; return /nothing typed\./.test(message); });
  assert.deepEqual(sent, []);
  return message;
}

for (const [row, label] of variants) {
  test(`serialized engine keeps focus unknown for a masked Value with ${label}`, async () => {
    assert.match(await engineRecovery(row), /Read the window again; use app\.paste/);
  });
  test(`Glide refuses typing for a masked Value with ${label}`, () => {
    assert.throws(() => refuseMacInputRowClasses('typeText', ['sample'], {}, tree(row), {}),
      { code: 'SECURE_FIELD', delivery: 'not-sent', parentSafety: true });
  });
}

test('the unmodified recorded text field keeps its plain typing verdict', async () => {
  assert.match(await engineRecovery(namedRow), /Use app\.paste\(<same text>\)\./);
  assert.doesNotThrow(() => refuseMacInputRowClasses('typeText', ['sample'], {}, tree(namedRow), {}));
});

test('a printed card label alone is not a secure field', () => {
  const sensitive = namedRow.replace('Email', 'Card number');
  assert.doesNotThrow(() => refuseMacInputRowClasses('setValue', [39, 'sample'], {}, tree(sensitive), {}));
  assert.doesNotThrow(() => refuseMacInputRowClasses('typeText', ['sample'], { target: 39 }, tree(sensitive), {}));
});

// Word prints a bold run as **text** (gint29e review of gtv1, finding 1). The recorded body row must stay plain.
const wordRow = (() => {
  const raw = readFixture('rt11f-replay.json');
  const row = 'text entry area (disabled, settable) Description: Page 1 content, Value: **Brief 45668d45**';
  assert.ok(raw.includes(row), 'recorded Word body row present');
  return '28 ' + row;
})();
test('the recorded Word body row with a bold title keeps its plain typing verdict', async () => {
  assert.doesNotMatch(await engineRecovery(wordRow), /Read the window again; use app\.paste/);
  assert.doesNotThrow(() => refuseMacInputRowClasses('typeText', ['sample'], {}, tree(wordRow), {}));
});
