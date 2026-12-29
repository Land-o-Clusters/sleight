import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fieldClass } from '../plugins/sleight/lib/action-outcomes.mjs';
import { actionResultPrivacy, createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { highRiskFieldName } from '../plugins/sleight/lib/mac-driver/high-risk-field.mjs';

const ordinary = [
  'Reference code', 'Promo code', 'Zip code', 'Postal code', 'Order number', 'Phone number',
  'Number of guests', 'Account name', 'Username', 'API docs', 'Gift card message', 'Reference',
  'Card color', 'Credit card type', 'Bank name', 'Account type', 'Birth city', 'Expiry reminder',
  'Code de référence', 'Numéro de commande', 'Nom du compte', 'Código postal', 'Número de pedido',
  'Nombre de la cuenta', 'Sin comentarios', 'Postleitzahl', 'Kontoname',
  'Código promocional', 'Número do pedido', 'Nome da conta', 'Codice promozionale', 'Numero di telefono',
  'Bestelnummer', 'Rekeningnaam', 'Postnummer', 'Kontonamn', 'Numer zamówienia', 'Nazwa konta',
  '注文番号', 'カードの色', '订单号码', '卡片颜色', 'VAT rate',
  'Coupon expiration date', 'Coupon/Offer expiration date', 'Offer expiration date', 'Card expiry reminder',
  'Loyalty card number', 'Library card number', 'Membership card number', 'Store card number', 'Gift card number', 'Rib eye',
  'Gift card code', 'Student card code', 'Library card code', 'Loyalty card code', 'Store card code',
  'Membership card code', 'Rewards card code',
  // Short identifier codes count only in capitals: these are ordinary words in German, Spanish and English.
  'Ein Kommentar', 'Bitte geben Sie Ihren Namen ein', 'Nie wieder anzeigen', 'Envío sin cargo', 'Tin can', 'Niño',
];

const highRisk = [
  'Card number', 'Credit card', 'Debit card number', 'Card security code', 'CVV2', 'CVC', 'CID',
  'Card expiry date', 'Expiration date', 'Exp. date', 'Card verification value', 'MM / YY', 'MM / AA', 'MM / JJ', 'cc-exp-year',
  'SSN', 'Social security number', 'National ID number', 'National insurance number', 'NINO',
  'Tax ID number', 'TIN', 'EIN', 'VAT', 'VAT number', 'Codice fiscale', 'CPF', 'DNI', 'NIE', 'NIF',
  'Bank account number', 'Account number', 'IBAN', 'Routing number', 'Sort code', 'BIC', 'SWIFT code',
  'Passport number', 'Passport details', 'Date of birth', 'DOB',
  'Numéro de carte', 'N° de carte', 'Code de sécurité de la carte', 'Date d’expiration', 'Numéro de sécurité sociale',
  'Numéro de passeport', 'Date de naissance', 'RIB', 'Número de tarjeta', 'Fecha de vencimiento',
  'Número de cuenta', 'N.º de cuenta', 'Número de pasaporte', 'Fecha de nacimiento', 'Kartennummer', 'Kreditkartennummer', 'Kartenprüfnummer',
  'Ablaufdatum', 'Kontonummer', 'Bankleitzahl', 'Steuer-ID', 'Geburtsdatum', 'Reisepassnummer',
  'Número do cartão', 'Número da conta', 'Data de nascimento', 'Numero di carta', 'Scadenza della carta',
  'Numero di conto', 'Numero di passaporto', 'Kaartnummer', 'Rekeningnummer', 'Bankrekeningnummer', 'Paspoortnummer',
  'Kortnummer', 'Bankkontonummer', 'Personnummer', 'Numer karty', 'PESEL', 'Numer paszportu', 'Data urodzenia',
  'カード番号', '有効期限', '生年月日', '银行卡号', '护照号码', '出生日期',
  'Bank account', 'Card #', 'Visa number', 'Mastercard number', 'Amex number', 'Discover number',
  'SWIFT/BIC', 'Birthday', 'Year of birth', 'Passport expiry', 'Routing',
  'D.O.B.', 'Birth year', 'Geburtstag', '誕生日', '生日', 'Cuenta bancaria', 'Conta bancária', 'Conto corrente',
  '银行账户', 'Steueridentifikationsnummer', 'Tax file number', 'ITIN', 'TFN', 'NSS', '社保号', '纳税人识别号',
  'CSC', 'Card security number', 'Verification value', '安全码', 'CVV码', 'Student card number',
];

const secureLabels = [
  'Password', 'Passcode', 'Passphrase', 'PIN', 'Recovery key', 'Recovery code', 'Recovery phrase',
  'Secret key', 'Security code', 'Verification code', 'One-time password', 'OTP', 'API key', 'Access token',
  'Passwort', 'Kennwort', 'Mot de passe', 'Contraseña', 'Senha', 'Wachtwoord', 'Lösenord',
  'Adgangskode', 'Salasana', 'Hasło', 'Пароль', '密码', 'パスワード', '비밀번호', 'Jelszó',
];

const value = 'fixture-value-40692';
const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.mozilla.firefox',
  app: 'Firefox', title: 'Fixture form', identityVerified: true };
const tree = (body, footer = body) => 'Window: "Fixture form", App: Firefox.\n0 standard window Fixture form\n\t1 ' +
  body + '\nThe focused UI element is 1 ' + footer;
const field = label => `text field (focused, settable) ${label}, Value: ${value}`;

function writeTargets(text, row = 1) {
  const state = createMacReadState();
  const { readId } = state.read({ text, window, readId: 1, truncated: false });
  const binding = { ...window, readId };
  return [state.sensitiveWriteTarget(binding, row, 'setValue'), state.sensitiveWriteTarget(binding, undefined, 'typeText')];
}

test('ordinary label table keeps writes and automatic results available', () => {
  for (const label of ordinary) {
    const text = tree(field(label));
    assert.deepEqual(writeTargets(text), [false, false], label);
    assert.equal(actionResultPrivacy(text, [], new Map()), undefined, label);
  }
  assert.equal(fieldClass(field('Reference code')).sensitive, true, 'the broad D5 classifier still sees this label');
});

test('high-risk label table masks the row and focus and stops writes', () => {
  for (const label of highRisk) {
    const body = field(label), text = tree(body);
    // The existing SECURE_FIELD route owns secure names within the high-risk set.
    const writeStop = !fieldClass(body).secure;
    assert.deepEqual(writeTargets(text), [writeStop, writeStop], label);
    const projected = actionResultPrivacy(text, [], new Map())?.projected;
    assert.match(projected ?? '', /1 text field \[value hidden\]/, label);
    assert.ok(!projected.includes(value), label);
    assert.match(projected, /focused field value hidden/, label);
  }
});

test('existing secure labels and secure AX signals stay covered by automatic masking', () => {
  for (const body of [
    ...secureLabels.map(field),
    `text field (focused, secure) Name, Value: ${value}`,
    `text field (protected) Name, Value: ${value}`,
    `text field AXSecureTextField, Value: ${value}`,
    'text field Name, Value: •••••',
  ]) {
    assert.equal(fieldClass(body).secure, true, body);
    assert.deepEqual(writeTargets(tree(body)), [false, false], body);
    assert.match(actionResultPrivacy(tree(body), [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, body);
    const unfocused = tree(body).split('\nThe focused UI element')[0];
    assert.match(actionResultPrivacy(unfocused, [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, body);
  }
  const nativeRedacted = 'secure text field (focused) <redacted>';
  assert.equal(fieldClass(nativeRedacted).secure, true);
  assert.match(actionResultPrivacy(tree(nativeRedacted), [], new Map())?.projected ?? tree(nativeRedacted), /<redacted>/);
});

test('labels in AX metadata count, words in Value, selection, and URL do not', () => {
  for (const name of [
    'Card number, Description: Payment field', 'Description: Card number', 'Help: Enter your card number',
    'Placeholder: Card number', 'ID: cardNumber', 'ID: cardnumber', 'ID: cc-number', 'ID: CCNumber', 'ID: cc-csc',
  ]) {
    const text = tree(`text field (focused, settable) ${name}, Value: ${value}`);
    assert.deepEqual(writeTargets(text), [true, true], name);
    assert.match(actionResultPrivacy(text, [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, name);
  }
  const text = tree('text field (focused, settable) Comments, Value: Card number, URL: https://example.test/ssn, Selected text: `Card number`');
  assert.deepEqual(writeTargets(text), [false, false]);
  assert.equal(actionResultPrivacy(text, [], new Map()), undefined);
});

test('focus footer can independently identify a high-risk field', () => {
  const text = tree(field('Comments'), field('Routing number'));
  const result = actionResultPrivacy(text, [], new Map());
  assert.match(result?.projected ?? '', /focused field value hidden/);
  assert.ok(!result.projected.includes(value));
});

test('GPAY3 B focus footer high-risk evidence also stops a write', () => {
  const text = tree(field('Comments'), field('Routing number'));
  assert.deepEqual(writeTargets(text), [false, true]);
});

test('GPAY3C a preceding label counts alongside the receiver title and other static rows', () => {
  const rows = (preceding, name) => 'Window: "Fixture form", App: Firefox.\n0 standard window Fixture form\n' +
    preceding + '\n\t3 ' + field(name) + '\nThe focused UI element is 3 ' + field(name);
  for (const text of [
    rows('\t1 text Please do not include your card number\n\t2 text Comments', 'Comments'),
    rows('\t1 text Comments\n\t2 text Please do not include your card number', ''),
    rows('\t1 text Card number\n\t2 text Comments', ''),
    rows('\t1 text Comments\n\t2 text Card number', 'Comments'),
  ]) {
    assert.deepEqual(writeTargets(text, 3), [true, true], text);
    assert.match(actionResultPrivacy(text, [], new Map())?.projected ?? '', /3 text field \[value hidden\]/);
  }
  const labelled = rows('\t1 text Please give only the information requested\n\t2 text Card number', '');
  assert.deepEqual(writeTargets(labelled, 3), [true, true]);
  assert.match(actionResultPrivacy(labelled, [], new Map())?.projected ?? '', /3 text field \[value hidden\]/);
});

test('GPAY3C scans up to three static rows in the same field group', () => {
  const rows = (siblings, name = '') => {
    const index = siblings.length + 1;
    return {
      index, text: tree(field(name)).replace('\t1 ' + field(name),
        [...siblings, field(name)].map((row, i) => '\t' + (i + 1) + ' ' + row).join('\n'))
        .replace('focused UI element is 1 ', 'focused UI element is ' + index + ' '),
    };
  };
  for (const [siblings, risk, name] of [
    [['text Card number', 'text 16 digits'], true],
    [['text Card number', 'text Required', 'text As on card'], true],
    [['text Card number', 'text MM/YY', 'text Required'], true],
    [['text Card number', 'text Required', 'text As on card', 'text 16 digits'], false],
    [['text Card number', 'text field Other', 'text Required'], false],
    [['text Card number', 'button Continue', 'text Required', 'text As on card'], false],
    [['text Card number', 'text Comments', 'text Required'], true],
    [['text Card number', 'text Required'], true, 'Comments'],
    [['text Card number', 'text Please do not include sensitive information'], true],
    [['text Card number', 'text Required'], true, 'Description: Never share your SSN here'],
  ]) {
    const { index, text } = rows(siblings, name);
    const label = siblings.join(' / ');
    assert.deepEqual(writeTargets(text, index), [risk, risk], label);
    const privacy = actionResultPrivacy(text, [], new Map());
    if (risk) assert.match(privacy?.projected ?? '', new RegExp(index + ' text field \\[value hidden\\]'), label);
    else assert.match(privacy?.projected ?? text, new RegExp(index + ' text field .*Value: ' + value), label);
  }
});

test('GPAY3B unnamed checkout field retains its recorded sibling label across a hint', () => {
  const recorded = readFileSync(new URL('./fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8');
  const rows = /^\t+73 (text Card number)\n\t+74 text field \(settable\) Card number, (Value: [^\n]*)/m.exec(recorded);
  assert.ok(rows, 'checkout recording contains the label and its field');
  const text = 'Window: "Fixture form", App: Firefox.\n0 standard window Fixture form\n' +
    '\t1 ' + rows[1] + '\n\t2 text 16 digits\n\t3 text field (focused, settable) ' + rows[2];
  assert.deepEqual(writeTargets(text, 3), [true, true]);
  assert.match(actionResultPrivacy(text, [], new Map())?.projected ?? '', /3 text field \[value hidden\]/);
});

test('GPAY3B high-risk names cover card codes, bank accounts and formatted dates of birth', () => {
  const names = ['Security code', 'CCV', 'Card verification', 'Card code', 'Account #', 'Checking account',
    'Savings account', 'Transit number', 'SS#', 'Birthday (MM/DD)', 'Date of birth (DD/MM/YYYY)'];
  for (const name of names) {
    const body = field(name);
    const text = tree(body);
    assert.equal(highRiskFieldName(body), true, name);
    const stop = !fieldClass(body).secure;
    assert.deepEqual(writeTargets(text), [stop, stop], name);
    assert.match(actionResultPrivacy(text, [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, name);
    const preceding = 'Window: "Fixture form", App: Firefox.\n0 standard window Fixture form\n' +
      '\t1 text ' + name + '\n\t2 ' + field('');
    assert.match(actionResultPrivacy(preceding, [], new Map())?.projected ?? '', /2 text field \[value hidden\]/, name);
  }
  for (const name of ['Transit schedule number', 'Birthday reminder']) {
    assert.equal(highRiskFieldName(field(name)), false, name);
  }
});

test('GPAY3C notice prose in own metadata stops writes and masks the value', () => {
  for (const [key, notice] of [
    ['Placeholder', 'Do not include your card number'], ['Help', 'Never share your SSN here'],
    ['Description', 'Search by account number'], ['Help', "Don't give your SSN"],
    ['Description', 'Include a card number'], ['Placeholder', 'Share your account number'],
    ['Help', 'Your SSN is optional here.'], ['Description', 'Your card number goes on another form'],
  ]) {
    const suffix = ', ' + key + ': ' + notice;
    const comments = tree(field('Comments' + suffix));
    assert.deepEqual(writeTargets(comments), [true, true], notice);
    assert.match(actionResultPrivacy(comments, [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, notice);
    const titled = tree(field('Card number' + suffix));
    assert.deepEqual(writeTargets(titled), [true, true], notice);
    assert.match(actionResultPrivacy(titled, [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, notice);
    const labelled = tree(field('Field Label: Routing number' + suffix));
    assert.deepEqual(writeTargets(labelled), [true, true], notice);
  }
});

test('GPAY3C decorated names independently stop writes and mask automatic results', () => {
  const names = [
    'Credit card number.', 'Please enter your 16 digit credit card number',
    'Enter your Social Security Number (no dashes)', 'SSN: ###-##-####', 'Card number, e.g. 4242...',
    'CCV2', 'CVV2', 'CVC3', 'CID4', 'Account # (optional)', 'Checking account (optional)',
    'Transit #', 'Transit number (5 digits)', 'Birthday (optional)', 'Billing card no.', 'Card # (required)',
    'Security code description', 'CCV documentation', 'Card code settings', 'Card verification (optional)',
    'Account # format options', 'Checking account type', 'Savings account provider', 'Acct no (optional)',
    'Bank account (optional)', 'Routing (ACH only)', 'Tax ID (optional)', 'U.S. TIN (optional)',
    'Business EIN (optional)', 'SIN number', 'sin number', 'Tin Number', 'TIN-Nummer', 'International IBAN (optional)', 'Swift version', 'BIC pen color',
    'UK sort code (optional)', 'Passport country', 'Birth date (optional)', 'DOB (optional)',
    'Birthdate (optional)', 'Year of birth (optional)', 'SS# (no dashes)', 'UK National Insurance reference',
    'National ID (optional)', 'Card date of expiration (optional)', 'Billing exp date (optional)',
    'Use MM/YY here.', 'Numéro de carte (facultatif)', 'Kartennummer (optional)', 'カード番号（任意）',
  ];
  for (const key of ['title', 'Field Label', 'Description', 'Placeholder', 'Help']) {
    for (const name of names) {
      const body = field(key === 'title' ? name : 'Comments, ' + key + ': ' + name);
      const text = tree(body);
      const stop = !fieldClass(body).secure;
      assert.deepEqual(writeTargets(text), [stop, stop], `${key}: ${name}`);
      assert.match(actionResultPrivacy(text, [], new Map())?.projected ?? '', /1 text field \[value hidden\]/, `${key}: ${name}`);
    }
  }
});

test('GPAY3C exceptions and expiry context stay within their own source', () => {
  for (const name of [
    'Rewards card number', 'Gift card #', 'Library card no.', 'Promo expiration date', 'Tracking number',
    'Rib', 'Reminder', 'First name, Help: Check the expiration, Description: Use this card',
  ]) {
    assert.deepEqual(writeTargets(tree(field(name))), [false, false], name);
  }
  for (const name of [
    'Loyalty card number, Help: SSN', 'Gift card number or SSN', 'Coupon expiration and card expiration',
    'Gift card code, Help: CSC', 'Student card code or card security number',
    'Coupon expiration date, Help: Use MM/YY', 'Comments, Placeholder: card, Description: expiry, Help: CCV2',
  ]) {
    assert.deepEqual(writeTargets(tree(field(name))), [true, true], name);
  }
});

test('GPAY3C nearby static names survive arbitrary hints and a heading in the recorded checkout group', () => {
  const recorded = readFileSync(new URL('./fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8');
  const rows = /^\t+73 (text Card number)\n\t+74 text field \(settable\) Card number, (Value: [^\n]*)/m.exec(recorded);
  assert.ok(rows, 'checkout recording contains the label and its field');
  const target = 'text field (focused, settable) Comments, Field Label: Description of order, ' + rows[2];
  for (const [intervening, risk] of [
    [['text 3 or 4 digits'], true], [['text No spaces'], true],
    [['text Please use the number from your statement.'], true], [['text *'], true],
    [['heading Billing'], true], [['text 3 or 4 digits', 'heading Billing', 'text *'], true],
    [['text No spaces', 'text *', 'text Required'], false],
    [['button Continue', 'text *'], false], [['text field Earlier', 'text No spaces'], false],
  ]) {
    const index = intervening.length + 2;
    const text = 'Window: "Fixture form", App: Firefox.\n0 standard window Fixture form\n' +
      [rows[1], ...intervening, target].map((row, i) => `\t${i + 1} ${row}`).join('\n');
    assert.deepEqual(writeTargets(text, index), [risk, risk], intervening.join(' / '));
    const projected = actionResultPrivacy(text, [], new Map())?.projected ?? text;
    assert.equal(projected.includes(index + ' text field [value hidden]'), risk, intervening.join(' / '));
  }
});

test('short identifier codes in a field ID count in any case, split at camelCase and separators', () => {
  for (const id of ['tax_ein', 'taxEin', 'ssn', 'customer-SIN', 'tinNumber']) {
    assert.equal(highRiskFieldName(`text field (settable) Comments, ID: ${id}`), true, id);
  }
  for (const id of ['protein', 'einladung', 'comment', 'sinkRate']) {
    assert.equal(highRiskFieldName(`text field (settable) Comments, ID: ${id}`), false, id);
  }
});

test('GPAY4 payment and identity IDs protect writes and results within their source', () => {
  for (const id of ['bday', 'userBday', 'ccnum', 'ccNum', 'cardnum', 'cardNum', 'creditcard', 'creditCard', 'nin',
    'card_pan', 'pan-credit-card', 'ccPAN', 'PANCard']) {
    const text = tree(field(`Comments, ID: ${id}`));
    assert.deepEqual(writeTargets(text), [true, true], id);
    const projected = actionResultPrivacy(text, [], new Map())?.projected;
    assert.match(projected ?? '', /1 text field \[value hidden\]/, id);
    assert.ok(!projected.includes(value), id);
  }
  for (const body of ['Comments, ID: pan', 'Card color, ID: pan', 'Comments, ID: pan, Help: Use this card',
    'Comments, ID: panel', 'Comments, ID: pan_count', 'Comments, ID: dining']) {
    const text = tree(field(body));
    assert.deepEqual(writeTargets(text), [false, false], body);
    assert.equal(actionResultPrivacy(text, [], new Map()), undefined, body);
  }
});
