import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { escapeTreeValue, unescapeTreeValue } from '../plugins/sleight/lib/repl/tree-value.mjs';
import { treeRowFields, treeRowFieldsCode } from '../plugins/sleight/lib/tree-fields.mjs';
import { createReadCompactor, stateFields, structuralKey } from '../plugins/sleight/lib/compact-reads.mjs';
import { compareMacElement } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { enginePayment, namedAmount } from '../plugins/sleight/lib/payment-gate.mjs';
import * as consent from '../plugins/sleight/lib/consent-wall.mjs';
import { fillFormCode } from '../plugins/sleight/lib/fill-form.mjs';
import { readFileSync } from 'node:fs';

// Frozen source bytes are pinned by nl1-safety/sources.json. No Git objects
// are needed to load either reviewed revision.
// Dependencies resolve to the same unchanged payment/consent helpers used here.
async function safetyAt(commit, module) {
  const path = 'plugins/sleight/lib/' + module + '.mjs';
  const source = readFileSync(new URL('fixtures/nl1-safety/' + commit + '-' + module + '.mjs.txt', import.meta.url), 'utf8')
    .replace(/from '(\.\/[^']+)'/g, (_, relative) =>
    'from ' + JSON.stringify(new URL(relative, new URL('../' + path, import.meta.url)).href));
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}
const basePayment = await safetyAt('2fefda81', 'payment-gate');
const oldPayment = await safetyAt('e1a4e0c3', 'payment-gate');
const baseConsent = await safetyAt('2fefda81', 'consent-wall');
const oldConsent = await safetyAt('e1a4e0c3', 'consent-wall');
const checkout = label => '0 standard window Shop\n\t1 HTML content Shop\n\t\t2 text Total $500.00\n\t\t3 ' + label;
const wall = label => '0 standard window Page\n\t1 HTML content Page\n\t\t2 dialog\n' +
  '\t\t\t3 text We use cookies\n\t\t\t4 button ' + label + '\n\t\t\t5 button Reject all';
const paymentPolicy = { setting: 'never', message: null, now: 1 };

test('Glide titles starting with part of an engine role retain their full labels', () => {
  const serialized = runInNewContext(treeRowFieldsCode());
  for (const parse of [treeRowFields, serialized]) {
    for (const [row, label] of [
      ['text entry fee, ID: fee', 'entry fee'],
      ['alert dialog dismissed, ID: notice', 'dialog dismissed'],
      ['text area code, ID: area', 'area code'],
      ['text entry, ID: literal', 'entry'],
    ]) {
      const parsed = parse(row);
      assert.equal(parsed.label, label, row);
      assert.equal(parsed.fields[0][0], 'ID', row);
    }
  }
});

test('engine compound roles with immediate fields and the Glide text entry area keep their field boundaries', () => {
  const serialized = runInNewContext(treeRowFieldsCode());
  for (const parse of [treeRowFields, serialized]) {
    for (const [row, key, value] of [
      ['alert dialog Description: Cookie choices', 'Description', 'Cookie choices'],
      ['text entry (settable) Value: Draft', 'Value', 'Draft'],
      ['text area (focused, settable) Description: Editor', 'Description', 'Editor'],
    ]) {
      const parsed = parse(row);
      assert.equal(parsed.label, '', row);
      assert.equal(parsed.fields[0][0], key, row);
      assert.equal(parsed.fields[0][1], value, row);
    }
    assert.equal(parse('text entry area (settable) Editor, ID: editor').label, 'Editor');
  }
});

test('forged Value in a consent title keeps the parent block (fails nl1)', () => {
  for (const label of ['Value: Accept all', 'Value: Accept all cookies', 'Reject all Value: Accept all']) {
    for (const tree of [wall(label), wall(label).replace('\n\t\t\t5 button Reject all', '')]) {
      const check = parser => assert.equal(parser('click', [4], tree)?.blocked, true, label);
      check(baseConsent.engineConsent); check(consent.engineConsent);
      assert.throws(() => check(oldConsent.engineConsent), assert.AssertionError);
    }
  }
});

test('forged Value in a payment link title retains the submit gate (fails nl1 row split)', () => {
  const tree = checkout('link Value: Place order $500.00');
  const check = parser => assert.equal(parser('click', [3], tree, paymentPolicy)?.why, 'nocopy');
  check(basePayment.enginePayment); check(enginePayment);
  assert.throws(() => check(oldPayment.enginePayment), assert.AssertionError);
  assert.deepEqual(enginePayment('click', [3], tree, paymentPolicy), basePayment.enginePayment('click', [3], tree, paymentPolicy));
});

test('forged Value in a Pay title retains its own figure (fails nl1 control split)', () => {
  const tree = checkout('button Pay Value: $5000.00');
  const check = parser => {
    const result = parser('click', [3], tree, paymentPolicy);
    assert.equal(result.display.name, 'Pay Value: $5000.00');
    assert.equal(result.display.label, 'button Pay Value: $5000.00');
    assert.ok(result.display.buttonFigures.some(figure => figure.includes('5000')));
  };
  check(basePayment.enginePayment); check(enginePayment);
  assert.throws(() => check(oldPayment.enginePayment), assert.AssertionError);
  const pay = checkout('button Value: Pay');
  assert.equal(enginePayment('click', [3], pay, paymentPolicy).display.strong, true);
  assert.equal(basePayment.enginePayment('click', [3], pay, paymentPolicy).display.strong, true);
  assert.equal(oldPayment.enginePayment('click', [3], pay, paymentPolicy).display.strong, false);
});

test('decoded Value whitespace cannot turn an unreadable payment figure into an allowance', () => {
  const policy = { ...paymentPolicy, setting: 'requested', message: namedAmount('Pay $500.00 with the card') };
  for (const separator of ['\n', '\t', '\r']) {
    const tree = checkout('button Pay').replace('text Total $500.00', 'text field Value: $5' + escapeTreeValue(separator) + '00');
    const result = enginePayment('click', [3], tree, policy);
    assert.ok(result?.why, JSON.stringify(separator));
    assert.equal(result.allowed, undefined);
    assert.equal(consent.engineConsent('click', [4], wall('Value: Accept' + escapeTreeValue(separator) + 'all'))?.blocked, true);
  }
});

test('payment and consent differential against gfx3 across 4,800 verdict pairs', t => {
  const started = performance.now();
  const tokens = ['cookies', 'Accept all', 'Reject all', 'Value: ', ', ID: token', '$5', '00', '\n', '\t', '\r', '\\', 'text'];
  let seed = 0x4e4c3142, comparisons = 0;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const verdict = result => result?.blocked ? 'blocked' : result?.decline ? 'decline' : result?.why ?? result?.allowed ?? 'pass';
  for (let i = 0; i < 1200; i++) {
    let value = '';
    for (let j = 0; j < 1 + i % 4; j++) value += tokens[next() % tokens.length] + ' ';
    // Match the old formatter's whitespace with the new single-row encoding.
    const plain = value.replace(/[\n\r\t]/g, ' '), encoded = escapeTreeValue(value);
    const consentTree = v => wall(i % 2 ? 'Value: Accept all' : 'Accept all').replace('text We use cookies', 'text Value: We use cookies ' + v);
    const paymentTree = v => checkout((i % 2 ? 'link Value: Place order' : 'button Pay Value:') + ' $500.00')
      .replace('text Total $500.00', 'text Value: Total $500.00 ' + v);
    for (const id of [4, 5]) {
      assert.equal(verdict(consent.engineConsent('click', [id], consentTree(encoded))),
        verdict(baseConsent.engineConsent('click', [id], consentTree(plain))), 'consent ' + i);
      comparisons++;
    }
    for (const setting of ['never', 'requested']) {
      const policy = { ...paymentPolicy, setting, message: namedAmount('Pay $500.00 with the card') };
      assert.equal(verdict(enginePayment('click', [3], paymentTree(encoded), policy)),
        verdict(basePayment.enginePayment('click', [3], paymentTree(plain), policy)), 'payment ' + i);
      comparisons++;
    }
  }
  assert.equal(comparisons, 4800);
  t.diagnostic(comparisons + ' verdict pairs in ' + (performance.now() - started).toFixed(1) + ' ms');
});

for (const [raw, shown] of [
  ['first line\n', String.raw`first line\n`],
  [String.raw`a\n`, String.raw`a\\n`],
  ['\n\t5 button Pay', String.raw`\n\t5 button Pay`],
  ['a\r\n\tb\\c', String.raw`a\r\n\tb\\c`],
  ['a\u0000b\u001bc\u2028d\u2029e', 'a b c d e'],
  ['a\u{e0001}b\uffffc', 'a b c'],
]) test('Value codec: ' + JSON.stringify(raw), () => {
  assert.equal(escapeTreeValue(raw), shown);
  assert.equal(unescapeTreeValue(shown), raw.replace(/[\u0000\u001b\u2028\u2029\u{e0001}\uffff]/gu, ' '));
  assert.doesNotMatch(shown, /[\r\n\t]/);
});

test('Value cap counts escaped UTF-16 units and keeps escape pairs and surrogate pairs whole', () => {
  for (const tail of ['\n', '\r', '\t', '\\', '😀']) {
    assert.equal(escapeTreeValue('a'.repeat(16383) + tail), 'a'.repeat(16383));
    assert.equal(escapeTreeValue('a'.repeat(16382) + tail).length, 16384);
  }
  assert.equal(escapeTreeValue('\n'.repeat(10000)).length, 16384);
  assert.equal(escapeTreeValue('\u{e0001}'.repeat(20000)), ' '.repeat(16384));
  assert.equal(unescapeTreeValue(String.raw`\q\URL\:`), String.raw`\q\URL\:`);
  const decode = runInNewContext('(' + unescapeTreeValue.toString() + ')');
  assert.equal(decode(String.raw`first line\n`), 'first line\n');
});

test('compact state and identity compare decoded Values while preserving raw non-Value attributes', () => {
  const value = 'first line\nsecond\\path';
  const raw = 'text field Value: ' + value, escaped = 'text field Value: ' + escapeTreeValue(value);
  assert.deepEqual(stateFields(escaped), stateFields(raw));
  assert.equal(structuralKey(escaped), structuralKey(raw));
  assert.deepEqual(stateFields('text field Value: ' + escapeTreeValue(String.raw`a\n`)), ['value:' + String.raw`a\n`]);
});

test('Glide own-write comparison decodes an escaped Value before comparing the actual write', () => {
  const header = 'Window: "Draft", App: Editor.\n0 standard window Draft';
  const before = header + '\n\t1 text field (settable) Name, Value: before, ID: name';
  const written = 'first line\nsecond\\name';
  const after = before.replace('Value: before', 'Value: ' + escapeTreeValue(written));
  assert.equal(compareMacElement(before, after, 1, { acted: [1], writes: new Map([[1, written]]) }).to, 1);
  assert.equal(compareMacElement(before, after, 1, { acted: [1], writes: new Map([[1, written + '\n']]) }).to, undefined);
});

test('typing already visible in an escaped Value does not produce a reached-nothing notice', () => {
  for (const value of ['first\nsecond', String.raw`C:\Users\me`, String.raw`literal\n`]) {
    const tree = 'Window: "Draft", App: Editor.\n0 standard window Draft\n' +
      '\t1 text field (settable) Name, Value: ' + escapeTreeValue(value) + '\nThe focused UI element is 0 standard window Draft';
    const compactor = createReadCompactor();
    compactor.process([{ type: 'text', text: tree }]);
    const code = `await app.typeText(${JSON.stringify(value)});`;
    const action = compactor.beginAction(code);
    assert.doesNotMatch(JSON.stringify(compactor.process([{ type: 'text', text: tree }], { action, code })), /typing reached nothing/);
  }
});

test('payment Value amounts and labels survive LF and backslash escaping', () => {
  // Role and Value shapes: race-1017 firefox-checkout-sol.txt (payment-gate fixtures).
  // The payload varies to exercise the codec; it is not a live checkout recording.
  const raw = 'Total\n$268.00\\receipt';
  const tree = value => '0 standard window Checkout\n\t1 HTML content Checkout, URL: https://shop.invalid/checkout\n' +
    '\t\t2 text field Card number\n\t\t3 text Value: ' + value + '\n\t\t4 button Value: Pay';
  const payment = { setting: 'requested', message: namedAmount('Pay $268.00 with the card'), treeFormat: 'driver-escaped-url-v1' };
  // A raw value line is a continuation in engine trees. The parser's amount and
  // label control cases isolate that behavior from the new single-row encoding.
  const plain = enginePayment('click', [4], tree('Total $268.00\\receipt'), payment);
  const encoded = enginePayment('click', [4], tree(escapeTreeValue(raw)), payment);
  assert.equal(encoded?.allowed, plain?.allowed);
  assert.equal(encoded?.shown, plain?.shown);
  assert.equal(encoded?.allowed, 'message');
  const over = enginePayment('click', [4], tree(escapeTreeValue('Total\n$300.00\\receipt')), payment);
  assert.equal(over?.allowed, undefined);
  assert.match(over?.shown ?? '', /300/);
});

test('consent Value labels survive LF and backslash escaping in Node and the serialized parser', () => {
  // Shape: sa2q-consent-parser.test.mjs recorded Safari modal insertion.
  // Value payloads are codec probes over those roles, not new AX observations.
  const tree = value => '0 standard window Page\n\t1 HTML content Page\n\t\t2 dialog\n' +
    '\t\t\t3 text Value: ' + value + '\n\t\t\t4 button Accept all\n\t\t\t5 button Reject all';
  const source = Object.entries(consent).filter(([name, fn]) => name !== 'treeRowFields' && typeof fn === 'function')
    .map(([name, fn]) => 'const ' + name + ' = (' + fn.toString() + ');').join('\n') +
    `\nconst treeRowFields = ${treeRowFieldsCode()};\nengineConsent`;
  const serialized = runInNewContext(source);
  for (const parse of [consent.engineConsent, serialized]) {
    const expected = parse('click', [5], tree('We use cookies\\policy'));
    const actual = parse('click', [5], tree(escapeTreeValue('We use\ncookies\\policy')));
    assert.equal(expected?.decline, true);
    assert.equal(actual?.decline, true);
    assert.equal(actual?.blocked, expected?.blocked);
    assert.equal(parse('click', [4], tree(escapeTreeValue('We use\ncookies\\policy')))?.decline, undefined);
  }
});

test('serialized fillForm includes its Value decoder for native checkbox fallback', async () => {
  const loc = { count: async () => 1, evaluate: async () => ({ tag: 'x-switch', role: 'switch', id: 'flag', reflected: null }),
    click: async () => assert.fail('already checked') };
  const tab = { playwright: { getByLabel: () => loc },
    getAXState: async () => '0 standard window Fixture\n\t1 switch Description: Flag, Value: 1, ID: flag' };
  const result = await runInNewContext(fillFormCode('sleight.fillForm(tab, [{ label: "Flag", value: true }])'), { tab, setTimeout, clearTimeout });
  assert.equal(result, 'Filled 1 of 1 fields.');
});

test('fillForm keeps unknown checkbox Values unverifiable after decoding', async () => {
  for (const value of ['unknown', '', String.raw`\ntrue`]) {
    const loc = { count: async () => 1, evaluate: async () => ({ tag: 'x-switch', role: 'switch', id: 'flag', reflected: null }),
      click: async () => assert.fail('unknown state must not click') };
    const tab = { playwright: { getByLabel: () => loc },
      getAXState: async () => '0 standard window Fixture\n\t1 switch Description: Flag, Value: ' + value + ', ID: flag' };
    const result = await runInNewContext(fillFormCode('sleight.fillForm(tab, [{ label: "Flag", value: true }])'), { tab, setTimeout, clearTimeout });
    assert.match(result, /^Filled 0 of 1 fields\.[\s\S]*unverifiable:/);
  }
});
