import { treeRowFields } from '../tree-fields.mjs';

// B and C classify the name of the data. D5's broader fieldClass still owns its existing callers.
const namedData = [
  // Payment card number, security code and expiry.
  /(?:credit |debit |payment )?card (?:numbers?|no|security (?:code|number)|verification(?: code| value)?|code|exp (?:date|month|year))|security code|verification value/,
  /(?:visa|master ?card|amex|discover) (?:card )?(?:numbers?|no)|cardnumber/,
  /cc (?:number|csc|cvv|cvc|cid|exp(?: month| year)?)/,
  /(?:(?:numero|n o|no|n) (?:de (?:la )?|d |do |del |della |di )(?:carte|tarjeta|cartao|carta)|(?:kredit|debit)?karten ?nummer|(?:credit)?kaart ?nummer|kort ?nummer|numer karty)/,
  /(?:(?:kredit|debit)?karten(?:prufnummer|sicherheitscode)|code (?:de )?(?:securite|verification) (?:de la |de )?carte|cryptogramme visuel|codigo de seguridad (?:de la )?tarjeta|codigo de seguranca (?:do )?cartao|codice di sicurezza (?:della )?carta)/,
  /(?:valid thru|valid through|ablaufdatum|gultig bis|date d expiration|fecha de (?:caducidad|vencimiento|expiracion)|data de (?:validade|vencimento)|(?:data di )?scadenza della carta|vervaldatum|utgangsdatum|data waznosci|mm (?:yy|aa|jj|yyyy))/,
  // National, social insurance and tax identifiers.
  /(?:social (?:security|insurance)(?: (?:number|no))?|national (?:id(?:entity|entification)?(?: card)?|insurance)(?: (?:number|no|code))?|(?:tax(?:payer)? (?:id(?:entification)?|reference)|employer identification)(?: (?:number|no))?)/,
  /(?:securite sociale|seguridad social|seguranca social|previdencia social|sozialversicherungsnummer|personnummer|codice fiscale|partita iva|steuernummer|steuer(?:liche)? (?:id|identifikationsnummer)|steueridentifikationsnummer|tax file number|(?:numero|identificador) (?:de )?identificacion fiscal|numero (?:de |d )?identificacao fiscal|numero d identification fiscale)/,
  // Bank identifiers and routing numbers.
  /(?:(?:bank )?account (?:numbers?|no)|acct (?:numbers?|no)|(?:checking|savings|bank) account|routing(?: numbers?| no| code| transit number)?|transit number|sort code|swift(?: bic)?|bic(?: swift)?|bankleitzahl|(?:bank)?(?:kontonummer|rekeningnummer)|(?:(?:numero|n o|no|n) (?:de |du |da |di |del )(?:compte|cuenta|conta|conto)|numer (?:konta|rachunku)))/,
  /cuenta bancaria|conta bancaria|conto corrente/,
  // Passport identifiers and date of birth.
  /(?:passport(?: number| no| details| expir(?:y|ation)(?: date)?)?|(?:numero (?:de |du |do |di |del )?(?:passeport|pasaporte|passaporte|passaporto)|(?:reisepass|paspoort)nummer|numer paszportu)|(?:birthday|date of birth)(?: (?:dd mm|mm dd)(?: yy(?:yy)?)?)?|year of birth|birth ?date|geburtsdatum|date de naissance|fecha de nacimiento|data (?:de nascimento|di nascita|urodzenia)|geboortedatum|fodelsedatum)/,
  /(?:ssn|bsn|nir|nif|dni|cpf|pesel|itin|tfn|nss|iban|blz|(?:cvv|cvc|ccv|cid)\d?|csc|dob|d o b|birth year|geburtstag|cryptogramme|exp date)/,
  /(?:aba|bic|swift|vat|nip) (?:number|no|code|id|nummer|numero|numer)/,
  // Followed by an identifier noun, a short code names the data in any case ("Tin number", "sin no").
  /(?:sin|tin|ein|nino|nie) (?:number|no|id|nummer|numero|numer)/,
];
const knownNames = namedData.map(pattern => pattern.source).join('|');
const exactName = new RegExp('^(?:' + knownNames + ')$', 'u');
const namedBoundary = new RegExp(`(?:^| )(?:${knownNames})(?= |$)`, 'u');
// Preserve established bare form labels and identifier abbreviations.
const standalone = /^(?:aba|vat|nip|cvn|(?:credit|debit|payment) card|(?:expir(?:y|ation)|exp)(?: (?:date|month|year))?|ablauf|vencimiento|scadenza|passeport|pasaporte|passaporte|passaporto|reisepass|paspoort)$/;
const capsCodeSource = '(?:SSN|NINO|NIE|SIN|TIN|EIN)(?:[ -]?(?:[Nn]umber|[Nn]o|[Cc]ode|ID|[Nn]ummer|[Nn]umero|[Nn]umer))?';
const capsCode = new RegExp(`(?<![\\p{L}\\p{N}])${capsCodeSource}(?![\\p{L}\\p{N}])`, 'u');
const capsCodeExact = new RegExp(`^${capsCodeSource}$`, 'u');
const eastAsian = /カード番号|カード有効期限|セキュリティコード|有効期限|口座番号|マイナンバー|パスポート番号|旅券番号|生年月日|誕生日|生日|(?:信用卡|银行卡|銀行卡|卡片|借记卡|借記卡)号(?:码)?|卡號|卡号|有效期|身份证号|身份證號|税号|稅號|银行账号|銀行帳號|银行账户|护照号码|護照號碼|出生日期|社保号|纳税人识别号|安全码|CVV码/u;
const exactEastAsian = new RegExp('^(?:' + eastAsian.source + ')$', 'u');
const nameAttributes = new Set(['Field Label', 'ID', 'Description', 'Help', 'Placeholder']);

export function namesHighRiskData(label, matchName = namedBoundary, matchEastAsian = eastAsian) {
  const folded = label.normalize('NFKD').replace(/\p{M}/gu, '');
  const normalized = folded
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase()
    .replace(/\b(card|account|acct|transit)\s*#/g, '$1 number ')
    .replace(/\bss\s*#/g, 'ssn ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    // Remove each ordinary compound within this source. Its words cannot
    // exempt a second sensitive noun here or a name on another source.
    .replace(/\b(?:(?:loyalty|library|membership|store|gift|rewards) (?:(?:credit|debit|payment) )?card (?:numbers?|no|code)|student card code)\b/g, ' ')
    .replace(/\b(?:(?:coupon offer|coupon|offer|promo) expir(?:y|ation)(?: date)?|(?:card )?expir(?:y|ation)(?: date)? reminder|birthday reminder)\b/g, ' ')
    .trim();
  const cardExpiry = matchName === exactName
    ? /^(?:(?:credit|debit|payment) )?card expir(?:y|ation)(?: (?:date|month|year))?$/.test(normalized)
    : /\bcard\b/.test(normalized) && /\bexpir(?:y|ation)\b/.test(normalized);
  const rib = matchName === exactName ? /^\s*RIB\s*$/.test(folded) : /\bRIB\b/.test(folded);
  // Short identifier codes that are ordinary words elsewhere (German "ein", "nie"; Spanish "sin") count only in capitals.
  const code = matchName === exactName ? capsCodeExact.test(folded.trim()) : capsCode.test(folded);
  return standalone.test(normalized) || cardExpiry || rib || code ||
    matchName.test(normalized) || matchEastAsian.test(label.normalize('NFKC').trim());
}

// Identifiers also use lowercase short codes and developer shorthands.
const idCode = (key, name) => {
  if (key !== 'ID') return false;
  const words = name.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').toUpperCase();
  return capsCode.test(words) || /\b(?:BDAY|(?:CC|CARD) ?NUM|CREDIT ?CARD|NIN)\b/.test(words) ||
    /\bPAN\b/.test(words) && /\b(?:CARD|CC|CREDITCARD|DEBITCARD|PAYMENTCARD)\b/.test(words);
};

export function highRiskFieldName(body) {
  const { label, fields } = treeRowFields(body);
  return namesHighRiskData(label) || fields.some(([key, name]) => nameAttributes.has(key) && (namesHighRiskData(name) || idCode(key, name)));
}

export function highRiskLabelRow(body, ancestor = false) {
  const { label, fields } = treeRowFields(body);
  if (ancestor) {
    const name = label || fields.find(([key]) => key === 'Description' || key === 'Value')?.[1];
    return Boolean(name && namesHighRiskData(name, exactName, exactEastAsian));
  }
  return namesHighRiskData(label) ||
    fields.some(([key, name]) => (nameAttributes.has(key) || key === 'Value') && (namesHighRiskData(name) || idCode(key, name)));
}

// The high-risk names behind highRiskFieldName and highRiskLabelRow, for the D55 kind check below.
export function highRiskFieldNames(body) {
  const { label, fields } = treeRowFields(body);
  return [...namesHighRiskData(label) ? [label] : [],
    ...fields.filter(([key, name]) => nameAttributes.has(key) && (namesHighRiskData(name) || idCode(key, name))).map(([, name]) => name)];
}
export function highRiskLabelNames(body, ancestor = false) {
  const { label, fields } = treeRowFields(body);
  // D55 reads every name an ancestor carries (Astra review 1, finding 13), so a description that names another kind
  // conflicts with an eligible title instead of being dropped.
  if (ancestor) return [label, ...fields.filter(([key]) => nameAttributes.has(key) || key === 'Value').map(([, name]) => name)]
    .filter(name => name && namesHighRiskData(name, exactName, exactEastAsian));
  return [...namesHighRiskData(label) ? [label] : [], ...fields.filter(([key, name]) =>
    (nameAttributes.has(key) || key === 'Value') && (namesHighRiskData(name) || idCode(key, name))).map(([, name]) => name)];
}

// D55 (owner, 2026-12-09): "Glide may type a card, SSN, bank or passport number or birth date into a web field only
// when that exact value appears word for word in the user's own message and that same message gives the site or app.
// Every other sensitive write still refuses." A name names an eligible kind only when its whole normalized text is one
// of these English phrases, optionally after "please", "enter", "your" or "the" and before "required" or "optional".
// Every other high-risk name (card expiry, security code, tax and national identifiers, other languages) names none.
const d55Phrases = [
  ['card-number', '(?:(?:credit|debit|payment) )?card (?:numbers?|no|num)|(?:credit|debit|payment) card|' +
    '(?:visa|master ?card|amex|discover) (?:card )?(?:numbers?|no)|cardnumber|cc ?(?:number|num|no)'],
  ['ssn', 'social security(?: (?:number|no))?|ssn'],
  ['bank-account', '(?:(?:bank|checking|savings) )?account (?:numbers?|no)|acct (?:numbers?|no)|(?:checking|savings|bank) account|' +
    'routing(?: (?:numbers?|no|transit number))?|transit number|aba (?:routing )?(?:numbers?|no)|iban'],
  ['passport-number', 'passport(?: (?:numbers?|no))?'],
  ['birth-date', 'date of birth(?: (?:dd mm|mm dd)(?: yy(?:yy)?)?)?|birth ?date|birthday|dob|d o b'],
  // D60 and D63 (owner, 2026-12-09): the same card's security code and expiry date, in a card form (diff.mjs).
  ['card-security-code', '(?:card )?(?:cvc|cvv|cid)2?|(?:card )?security code|cvc cvv|cvv cvc'],
  ['card-expiry', '(?:card )?(?:expiry|expiration|exp)(?: date)?(?: mm (?:yy|yyyy))?|expires|valid (?:thru|through)|mm (?:yy|yyyy)'],
].map(([kind, phrase]) => [kind, new RegExp(`^(?:please )?(?:enter )?(?:your |the )?(?:${phrase})(?: (?:required|optional))?$`, 'u')]);
// D55 reads an ancestor's or a receiver label's every name that mentions high-risk data anywhere in it (Astra review 2,
// finding 16), so a description asking for a passport expiry conflicts with a "Passport number" title.
export function d55ContextNames(body) {
  const { label, fields } = treeRowFields(body);
  return [label, ...fields.filter(([key]) => nameAttributes.has(key) || key === 'Value').map(([, name]) => name)]
    .filter(name => name && namesHighRiskData(name));
}
// D60: "Password, passcode, PIN, one-time-code and recovery-code fields stay refused." A name that says so in any
// spelling (one time, one-time, OneTimeCode, recovery-code) keeps a field out of D55 (Astra review 4, finding 3).
// "Card verification code" is a CVV name; any other verification code is not (Sonnet review 5, finding 3: totp, hotp,
// sms, login, access and auth codes, tokens).
const credential = /\b(?:pass ?(?:word|code|phrase|key)|pin|one ?time|[th]?otp|recovery|backup code|(?<!card )verification code|(?:sms|text|login|sign in|access|auth|email) code|security key|token|2fa|mfa|two (?:factor|step)|authenticat\w*|security (?:question|answer)|passwort|kennwort|mot de passe|contrasena|senha|wachtwoord)\b/u;
export function namesCredential(text) {
  if (typeof text !== 'string') return false;
  const words = text.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  // Spelled-out initials ("P.I.N.", "o t p") count as the word (Astra review 5, finding 3).
  return credential.test(words) || credential.test(words.replace(/\b(\p{L}) (?=\p{L}\b)/gu, '$1'));
}
export function d55Kind(name) {
  if (typeof name !== 'string') return undefined;
  const normalized = name.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase()
    .replace(/\b(card|account|acct|transit)\s*#/g, '$1 number ').replace(/\bss\s*#/g, 'ssn ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const kinds = d55Phrases.filter(([, pattern]) => pattern.test(normalized));
  return kinds.length === 1 ? kinds[0][0] : undefined;
}
