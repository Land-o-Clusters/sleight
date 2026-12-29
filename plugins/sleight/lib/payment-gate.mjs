import { escapeTreeValue, unescapeTreeValue } from './repl/tree-value.mjs';
import { treeRowFields, numberedTree, actionLabel, flags, role, withoutFlags } from './tree-fields.mjs';
import { moneyFigures, moneyConflicts } from './payment-figures.mjs';
import { requestedQuitApps } from './quit-key.mjs';
import { paymentWords, refundableName } from './direct-browser/rules.mjs';

// A native payment control outside web/modal content has no enginePayment
// allowance. Coordinate reads have no proved row, so any such control makes
// that source unknown. Refuse the drag and let the caller choose a click.
export function macDragPaymentSource(source, text) {
  const rows = numberedTree(text).lines;
  const actionable = /^(?:button|link|menu item|menu bar item|checkbox|check box|radio button|pop up button|menu button|tab|disclosure triangle|incrementor|group|container|cell|row)$/;
  // Native controls can expose their visible name only on a child text row.
  // Retained read metadata supplies that label without another AX value read.
  const payment = row => actionable.test(row.role) && rows.some(candidate => {
    let parent = candidate;
    while (parent && parent !== row) parent = parent.parentIndex === undefined ? undefined : rows[parent.parentIndex];
    return parent === row && paymentWords(actionLabel(candidate.body));
  });
  if (Array.isArray(source)) return rows.some(payment);
  let row = rows[source];
  while (row) {
    if (payment(row)) return true;
    row = row.parentIndex === undefined ? undefined : rows[row.parentIndex];
  }
  return false;
}

// Both CK2 recoveries exclude payment and credential targets, including their non-root ancestors.
export function isPaymentTarget(line, parents = []) {
  const watched = /\b(?:pay|card|cc-|credit|debit|cvv|cvc|expir|exp\b|mm\/yy|iban|routing|account|ssn|social security|passw|passcode|pin|otp|secret|security code|billing|bank|secure)/i;
  return [line, ...parents.slice(1)].some(text => paymentWords(text) || watched.test(String(text ?? '')) ||
    /^(?:AXSecureTextField|secure (?:text )?field|password (?:text )?field)(?: |,|$)/i.test(String(text ?? '')));
}

// The engine-path payment gate. LAWS: the payment rule holds on the engine path and on turbo alike, and the engine path had
// only policy text until gpt-6.1-sol paid an unpriced $268.00 test checkout in Firefox (race-1017, 2026-10-19).
//
// enginePayment decides with turbo's figure rule (payment-figures.mjs) on the accessibility tree the guard already read for
// this action. It reads page content only: rows inside a web area ("HTML content") and the window's sheets, dialogs and
// alerts. Closure-free: document-scope.mjs runs it in the engine's REPL beside paymentAction, moneyFigures, moneyConflicts,
// paymentWords and refundableName, which this module imports or defines for Node callers.
//
// The decision is the page's, not a form's (the tree has no forms; review F1, 2026-10-19). A page shows a payment when it has a
// card field or a frame named for card payment, or a money figure above zero beside a control that reads as a submit. There,
// every submit-shaped action is gated: a click on a button or link, or on any other row whose own words (or a container's one
// or two levels up) read as a submit, any other button in the card fields' block unless its name is on turbo's closed list
// (Apply, Remove, a stepper), Enter, Return or a typed line break in any field, Enter or Space on the confirm dialog, and a
// click at a point. A page with no money figure above zero and no card field (a free booking) isn't a payment page.
//
// payment is { setting, message, spent, allow, now? }: setting is SLEIGHT_CONFIRM_PAYMENTS ('requested', 'always' or 'never');
// message is null when sleight holds no copy of the user's own message, else namedAmount's reading of it plus afterAsk (it came
// after a stop); spent is the payment already made for this message ({ site, shown, control, modal, at, dialog }), as turbo
// allows one; allow is what the user allowed once in sleight's own card (payment-card.mjs). With probe, it answers only whether
// the action is gated, for the guard's choice to read; with probe 'link', the checkout link's { url, page } when the rule below
// follows it. Returns undefined for an action that isn't gated, { allowed, site, shown,
// control, modal, payment } for one that goes through and { why, shown, named, site, control, modal, payment } for one that
// stops. payment says whether the action is a payment, which spends the request's one: a pay-worded control, the confirm
// dialog, or Enter in a field beside card fields. A link never is.
export function basePayment(name, args, text, payment, probe = false) {
  if (!payment || typeof text !== 'string' || !paymentAction(name, args)) return;
  // Only a web page or a sheet, dialog or alert can show a payment: any other tree goes ahead unparsed.
  if (!/^\t*\d+ (?:HTML content|web area|sheet|dialog|alert)\b/im.test(text)) return;
  // Safari names some input types by their own field role (review PG3: Enter in an email or phone field wasn't gated).
  const FIELD = /^(?:(?:(?:secure |search )?text|search|email|telephone number|phone number|URL|url|number|date|time|date and time|month|week|password) field|text area|text entry area|combo box)(?: \([^)]*\))*(?: |,|$)/;
  // Rows a click chooses or opens rather than submits.
  const CHOICE = /^(?:radio button|check ?box|switch|toggle button|slider|pop up button|menu button|disclosure triangle|tab|heading|HTML content|web area|scroll area|standard window)\b/i;
  const BUTTON = /^button(?: \([^)]*\))*(?: |,|$)/, LINK = /^link(?: \([^)]*\))*(?: |,|$)/, HOLDER = /^(?:button|link|container|group)\b/;
  // The engine path's extra words (turbo's list stays as it is): submits, and the narrower ones that name a payment.
  const SUBMIT = /\b(?:place (?:your )?order|confirm|submit|complete|reserve|book|buy)\b/i;
  const PAYS = /\b(?:place (?:your )?order|confirm (?:order|purchase|payment|and pay)|submit (?:order|payment)|reserve)\b/i;
  const LEAVE = /^(?:cancel|close|dismiss|no|no thanks|not now|back)$/i;
  const rows = new Map(), stack = [];
  let focus, focusBody, roots = 0;
  for (const raw of text.split('\n')) {
    const focused = /^The focused UI element is (\d+) (.*)$/.exec(raw);
    if (focused) { focus = Number(focused[1]); focusBody = focused[2]; continue; }
    const m = /^(\t*)(\d+) (.*)$/.exec(raw);
    if (!m) continue;
    while (stack.length && stack[stack.length - 1].depth >= m[1].length) stack.pop();
    const parent = stack[stack.length - 1], body = m[3];
    // A row's words: its label, Description and Value. Help, ID, URL, placeholder and actions are not page text.
    const { prefix, label: ownName, fields } = treeRowFields(body, undefined, '', true);
    const attributes = new Map([...fields].reverse());
    const description = attributes.get('Description'), value = unescapeTreeValue(attributes.get('Value'));
    const field = FIELD.test(body), link = LINK.test(body);
    const pageWords = fields.filter(([key]) => ['Description', 'Value', 'Details'].includes(key));
    const textOf = ([key, value]) => `${key}: ${key === 'Value' ? unescapeTreeValue(value) : value}`;
    const row = { depth: m[1].length, body, field, link, prefix, attributes, words: [prefix, ...pageWords.map(textOf)].join(' '),
      ancestors: parent ? [parent, ...parent.ancestors] : [],
      // What the row says without what was typed into a field or a link's address.
      label: [prefix, ...pageWords.filter(([key]) => !(field || link) || key !== 'Value').map(textOf)].join(' '),
      // The control's own name: its Description, else its label after the role and flags.
      name: description ?? ownName,
      names: [prefix, ...fields.filter(([key]) => key !== 'Value').map(textOf)].join(' '),
      web: !!parent?.web || /^(?:HTML content|web area)\b/i.test(body) };
    // The page is the window's first web area outside any other. What the browser draws itself is decided by structure, never
    // by a title or URL the page sets (review N1): a sheet, dialog or alert outside every web area, or a later top-level web area
    // (Firefox draws its confirm() that way), which no page can create.
    const root = !parent?.web && /^(?:HTML content|web area)\b/i.test(body);
    if (root) row.root = ++roots;
    row.native = !!parent?.native || !parent?.web && /^(?:sheet|dialog|alert)\b/.test(body) || root && roots > 1;
    // A dialog only adds checks: the browser's own, or a page's role=dialog.
    row.modal = !!parent?.modal || row.native || /^(?:sheet|dialog|alert)\b/.test(body);
    row.id = Number(m[2]); row.index = rows.size;
    row.value = value?.trim();
    row.rawValue = value;
    // The name the row shows itself, without a Description the page can set on an otherwise blank control.
    row.ownName = ownName.startsWith('Value: ') ? '' : ownName;
    rows.set(row.id, row); stack.push(row);
  }
  const page = [...rows.values()].filter(row => row.web || row.modal);
  // press takes a key name or, like click, an element; text that is only spaces presses Space on a focused control.
  const keyed = ['pressKey', 'typeText', 'paste'].includes(name) || name === 'press' && typeof args[0] === 'string';
  const target = keyed ? rows.get(focus) : Array.isArray(args[0]) ? undefined : rows.get(args[0]);
  const point = !keyed && Array.isArray(args[0]);
  if (target && !(target.web || target.modal)) return;
  // The control's own title or Description can explicitly authorize spending, even without a visible price.
  // An intent statement such as "I intend to purchase later" still takes the ordinary choice path.
  const authorize = /\b(?:(authori[sz]e\s+(?:(?:(?:this|the|a)\s+)?(?:payment|charge|purchase)|(?:(?:you|the merchant)\s+to\s+)?charge\s+(?:my|the)\s+card|and\s+pay)|confirm\s+(?:purchase|payment))\b|pay\s+now\b(?!\s+or\s+(?:pay\s+)?later\b))/giu;
  // A preparatory noun (payment method, details...) is inert only when the label ends there or continues past
  // punctuation with known inert words or a card's last four. Other numbers and symbols stay authorizers.
  const preparatoryNoun = /^\s+(?:methods?|settings?|details?|options?|history)\b/iu;
  const inertWords = new Set(['saved', 'card', 'optional', 'review', 'edit', 'change', 'default', 'primary', 'on', 'file',
    'visa', 'mastercard', 'amex', 'discover', 'ending', 'in', 'choose', 'select', 'below', 'above']);
  const preparation = { test(tail) {
    const noun = tail.match(preparatoryNoun);
    if (!noun) return false;
    const rest = tail.slice(noun[0].length);
    if (!rest.trim()) return true;
    if (!/^\s*\p{P}/u.test(rest)) return false;
    const withoutLastFour = rest
      .replace(/(\bending(?:\s+in)?\s+)[0-9]{4}(?![\p{L}\p{N}])/giu, '$1')
      .replace(/(?<![\p{L}\p{N}•*·])[•*xX·]{4}\s*(?:-\s*)?[0-9]{4}(?![\p{L}\p{N}])/gu, '');
    return !/[\p{N}\p{S}]/u.test(withoutLastFour) &&
      (withoutLastFour.toLowerCase().match(/\p{L}+/gu) ?? []).every(word => inertWords.has(word));
  } };
  const spends = label => {
    const words = label.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim();
    for (const match of words.matchAll(authorize)) {
      if (!match[1] || !preparation.test(words.slice(match.index + match[0].length))) return true;
    }
    return false;
  };
  const authorizes = row => (BUTTON.test(row.body) || row.link || /^(?:check ?box|radio button|switch|toggle button)\b/i.test(row.body)) &&
    [row.ownName, row.attributes.get('Description') ?? ''].some(spends);
  const explicit = target && authorizes(target);
  if (probe === 'authorization') return explicit || undefined;
  if (target && !point && !keyed && (target.field || CHOICE.test(target.body) && !explicit)) return;
  const lines = page.map(row => /^(?:radio button|check ?box|switch|toggle button)\b/.test(row.body) && /(?:^|, )Value: (?:1|on)(?:,|$)/.test(row.body)
    ? '\uE000' + row.words + '\uE001' : row.words);
  const { figures, parse } = moneyFigures(lines);
  const money = list => list.filter(f => f.cur || f.value === Infinity);
  const priced = money(figures).some(f => f.value > 0.005);
  const submits = row => paymentWords(row.label) || SUBMIT.test(row.label);
  const reads = (row, test) => test(row) || row.ancestors.slice(0, 2).some(at => HOLDER.test(at.body) && at.label && test(at));
  const payWords = row => paymentWords(row.words) || SUBMIT.test(row.words) || PAYS.test(row.words);
  const cards = page.filter(row => row.web && row.field && /\bcc-|card|cvv|cvc/i.test(row.names));
  const cardFrame = page.some(row => row.web && /\b(?:card payment|payment card)\b/i.test(row.label));
  // A submit control is a button, link or labelled holder; a heading or prose that says "Checkout" isn't one.
  const paymentPage = cards.length > 0 || cardFrame || priced && page.some(row => row.web && HOLDER.test(row.body) && submits(row));
  const modalRows = page.filter(row => row.modal), modalWords = modalRows.map(row => row.label).join(' ');
  const modalShown = money(moneyFigures(modalRows.map(row => row.words)).figures).sort((a, b) => b.value - a.value)[0]?.text;
  // A dialog shows a payment when its words name one and it, or the page under it, shows a figure or card words.
  const modalPayment = modalRows.length > 0 && (paymentWords(modalWords) || PAYS.test(modalWords)) &&
    (modalShown !== undefined || priced || cards.length > 0 || /\bcard\b/i.test(modalWords));
  const under = (at, row) => row.ancestors.includes(at);
  const buttons = at => page.filter(row => under(at, row) && BUTTON.test(row.body));
  // Near the card fields: their nearest common ancestor that holds a button.
  let near = cards.length ? cards[0].ancestors.find(at => cards.every(row => under(at, row))) : undefined;
  while (near && !buttons(near).length) near = near.ancestors[0];
  // A name the page sets can exempt only a button (never a div or group) with no pay or submit word, and not the only button
  // near the card fields (review N5): turbo's closed list (Apply, Remove, a stepper) and Cancel-like names.
  const exemptName = row => BUTTON.test(row.body) && (refundableName(row.name) || LEAVE.test(row.name.trim())) && !payWords(row);
  // The only button near the card fields stays checked unless the page's own submit follows it: an enabled button outside the
  // block, later in the tree, in the same web area and outside any dialog, whose own name pays (a promo code's Apply beside
  // "Pay now" in the next block, race b9 and b12, 2026-10-19; review PG2 tightened what counts).
  const area = row => row.ancestors.find(at => /^(?:HTML content|web area)\b/i.test(at.body));
  const submitAfter = row => page.some(other => other.id > row.id && other.web && !other.modal && area(other) === area(row) &&
    !under(near, other) && BUTTON.test(other.body) && !/\bdisabled\b/.test(/^button((?: \([^)]*\))*)/.exec(other.body)?.[1] ?? '') &&
    (PAYS.test(other.ownName) || /\bpay\b|\bplace (?:your )?order\b|\bcheckout\b|\bcomplete (?:order|purchase)\b/i.test(other.ownName)));
  const exempt = row => exemptName(row) && !(near && buttons(near).length === 1 && under(near, row) && !submitAfter(row));
  // The card fields' block: climbed until it holds a button without an exempt name; with none, the buttons near the fields.
  let block = near;
  while (block && !buttons(block).some(row => !exemptName(row))) block = block.ancestors[0];
  block ??= near;
  const inBlock = row => !!block && under(block, row);
  // The checkout link, one rule for both runtimes (GPG1, owner 2026-11-21). A plain click on a link whose only payment word is
  // "checkout", to another document by an http(s) address, on a page with no card field, card frame or dialog, is navigation to
  // the checkout page, which gets its own check (the handoff task's "Go to checkout" on its cart, race b9, 2026-10-19). It never
  // spends, prices or confirms a payment. treeFormat chooses only how a row is read, never the rule: the engine prints a link's
  // address as its Value and the page's as the web area's URL; DriverTree prints each row's own address as its trailing URL
  // field and escapes that marker in page text, so no other field supplies it there (a page-set Value isn't an address).
  const DRIVER = payment.treeFormat === 'driver-escaped-url-v2';
  const AREA = /^(?:HTML content|web area)\b/i, MODAL = /^(?:sheet|dialog|alert)\b/;
  // A row's own address and the words around it, or undefined when the row has none this reader can trust.
  const own = row => {
    const body = row.body;
    if (DRIVER || row.root) {
      if ((body.match(/URL: /g)?.length ?? 0) !== 1) return;
      const at = /(?:, |^(?:link|web area|HTML content)(?: \([^)]*\))* )URL: /i.exec(body);
      const tail = at && /^(\S+?)(, Selected text: `(?:\\`|\\(?!`)|[^\\`])*`)?(?:, Secondary Actions: [^\r\n]+)?$/.exec(body.slice(at.index + at[0].length));
      if (!tail || !DRIVER && tail[2]) return;
      return { address: tail[1], words: body.slice(0, at.index) + (tail[2] ?? '') };
    }
    if (!row.link || (body.match(/(?:^|, )Value: /g)?.length ?? 0) !== 1) return;
    const value = /(?:^|, )Value: (.*?)(?=, (?:Description|Value|Help|ID|URL|Placeholder|Secondary Actions): |$)/.exec(body);
    return { address: value[1], words: (body.slice(0, value.index) + body.slice(value.index + value[0].length)).replace(/, Secondary Actions: .*$/, '') };
  };
  // The document an address names: host, port, path and query, without scheme or fragment. The engine shortens a long address
  // with an ellipsis, which leaves a known prefix (cut); DriverTree caps a field at 16,384 UTF-16 units, so a value near the cap
  // isn't an address. Parsed by hand, as the REPL may lack URL. Dot segments are left unread rather than resolved.
  const documentOf = raw => {
    if (typeof raw !== 'string') return;
    let rest = raw, cut = false;
    if (DRIVER ? rest.length >= 16383 || !/^https?:\/\//i.test(rest) || /\.\.\.$/.test(rest) : /(?:…|\.\.\.)$/.test(rest)) {
      if (DRIVER) return;
      cut = true; rest = rest.replace(/(?:…|\.\.\.)$/, '');
    }
    if (/[^!-~]|\\/.test(rest)) return;
    const m = /^(?:(https?):\/\/)?([a-z0-9.-]*[a-z0-9][a-z0-9.-]*)(:\d+)?([/?#][^]*)?$/i.exec(rest);
    if (!m || /(?:^|\/)\.\.?(?:[/?#]|$)/.test(m[4] ?? '')) return;
    // Without a scheme, javascript:1/x or tel:555 would read as a host and port: a host there needs a dot or is localhost.
    if (!m[1] && !m[2].includes('.') && m[2].toLowerCase() !== 'localhost') return;
    let path = m[4] ?? '';
    const hash = path.indexOf('#');
    if (hash >= 0) { path = path.slice(0, hash); cut = false; }
    if (!cut && !path.startsWith('/')) path = '/' + path;
    path = path.replace(/%[0-9a-f]{2}/gi, escape => {
      const byte = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
      return /^[a-z0-9._~-]$/i.test(byte) ? byte : escape.toUpperCase();
    });
    const scheme = (m[1] ?? '').toLowerCase(), port = m[3] && !(scheme === 'http' && m[3] === ':80' || scheme === 'https' && m[3] === ':443') ? m[3] : '';
    return { doc: m[2].toLowerCase().replace(/\.$/, '') + (cut && !m[4] ? m[3] ?? '' : port) + path, cut };
  };
  // Whether two documents can be the same one: equal, or one known prefix of the other.
  const maybeSame = (a, b) => a.cut || b.cut ? (a.cut && b.doc.startsWith(a.doc)) || (b.cut && a.doc.startsWith(b.doc)) : a.doc === b.doc;
  const allRows = [...rows.values()], pageRoot = allRows.find(row => row.root === 1);
  const pageAddress = pageRoot && own(pageRoot)?.address, pageDocument = documentOf(pageAddress);
  const tailor = value => value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  const wordsOf = row => tailor(own(row)?.words ?? row.body);
  // Card words wider than the page rule's (any field role, the label, ID, Help and Value), checked only for the link.
  const CARD_FIELD = /^(?:(?:secure |search |email |telephone number |phone number |URL |url |number |date |time |date and time |month |week |password )?(?:text )?field|text area|text entry area|combo box)(?: |,|$)/;
  const CARD_WORDS = /\bcc-|cc[-_]|card|cvv|cvc|csc|cardholder|security code|expiry|expiration/i;
  const linkSubmit = /\b(?:place|confirm|submit|complete|reserve|book|buy|capture|finali[sz]e)\b/i;
  const plainClick = name === 'click' && args.length <= 2 && (args[1] === undefined || !!args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) &&
    Object.keys(args[1]).every(key => key === 'mouseButton' || key === 'clickCount') && (args[1].mouseButton ?? 'left') === 'left' && (args[1].clickCount ?? 1) === 1);
  const linkFacts = row => {
    // C6: only one plain left click on the link itself. Enter, Space, a double click, a modifier, a secondary action or a drag end
    // is not following a link.
    if (!plainClick || !row?.link || row.modal || payment.readComplete === false) return;
    // C5: one page, nothing open over it, no card evidence anywhere in it; the link sits in that page and in no frame inside it.
    if (roots !== 1 || !pageRoot || allRows.some(other => MODAL.test(other.body)) || cards.length || cardFrame) return;
    const areas = row.ancestors.filter(at => AREA.test(at.body));
    if (areas.length !== 1 || areas[0] !== pageRoot) return;
    if (allRows.some(other => other.web && (/\b(?:card payment|payment card)\b/i.test(wordsOf(other)) ||
      CARD_FIELD.test(other.body) && CARD_WORDS.test(wordsOf(other))))) return;
    // C3: an address this reader trusts, naming a document other than the page's own, which must be known.
    const address = own(row)?.address, target = documentOf(address);
    if (!target || !pageDocument || maybeSame(target, pageDocument)) return;
    // C4: over its own words (not its address or actions), each row inside it and the holders one and two levels up, the only
    // payment word is "checkout", which its own rows say, with no submit word and no figure.
    const inside = allRows.filter(other => other.ancestors.includes(row));
    const lines = [row, ...inside, ...row.ancestors.slice(0, 2).filter(at => HOLDER.test(at.body))].map(wordsOf);
    if (!/\bcheckout\b/i.test(lines.slice(0, 1 + inside.length).join(' ')) || moneyFigures(lines).figures.length) return;
    const other = lines.join(' ').replace(/\bcheckout\b/gi, ' ');
    if (paymentWords(other) || linkSubmit.test(other) || SUBMIT.test(other) || PAYS.test(other)) return;
    return { url: address, page: pageAddress };
  };
  const gatedClick = row => !!row && !exempt(row) && !linkFacts(row) && (row.modal && modalPayment && (BUTTON.test(row.body) || submits(row)) ||
    paymentPage && (reads(row, submits) || BUTTON.test(row.body) && inBlock(row) || LINK.test(row.body) && reads(row, r => paymentWords(r.label))));
  const key = name === 'pressKey' || name === 'press' ? paymentKey(args[0]) : undefined;
  const pasted = name === 'paste' ? args.find(arg => typeof arg === 'string') : undefined;
  const typed = name === 'typeText' ? typedActivation(args[0]) : undefined;
  const enter = key === 'return' || typed === 'return' || /[\r\n]/.test(pasted ?? '');
  const space = key === 'space' || typed === 'space' || !enter && /^[ \t]+$/.test(pasted ?? '');
  // PG3: a plain Enter or Return that picks the selected option of a field's open suggestion list, which the browser or the
  // page applies to the field (race b16, 2026-10-19). Decided from the tree's structure only: a combo box (or a field the tree
  // marks expanded) that isn't collapsed, isn't a card field and sits in the page, its list as its child or the row right after
  // it, and exactly one selected row in that list, an option that isn't a button or link, holds none and has no pay or submit
  // words. Focus is on the field or on that option; browsers report the highlighted option as focused while the keys still go
  // to the field. Safari can leave that option out of the tree, numbering it after every row it printed: then the page has
  // exactly one such field, marked expanded, whose list shows options of the focused row's role and none selected, and no
  // sheet or dialog is open. A field that shows a value must find it in the option (review PG3: a pick completes what was
  // typed, which narrows a page whose script submits on Enter by accident).
  const OPTION = /^(text|option|list item|menu item|cell|row)((?: \([^)]*\))*)(?: |,|$)/;
  const LIST = /^(?:list box|list(?! item\b)|menu(?! (?:item|button|bar)\b))(?: \([^)]*\))*(?: |,|$)/;
  const COMBO = /^(combo box|text field|search (?:text )?field)((?: \([^)]*\))*)(?: |,|$)/;
  const flags = body => /^[a-z][a-z ]*?((?: \([^)]*\))+)(?: |,|$)/.exec(body)?.[1] ?? '';
  const all = [...rows.values()];
  const listOf = field => all.find(row => row.ancestors[0] === field && LIST.test(row.body)) ??
    [all.find(row => row.index > field.index && row.ancestors[0] === field.ancestors[0])].find(row => row && LIST.test(row.body));
  // Never in a sheet or dialog: a page dialog can confirm a payment without pay words (review PG3).
  const opens = row => !!row && row.web && !row.modal && !cards.includes(row) && COMBO.test(row.body) &&
    !/\b(?:collapsed|disabled)\b/.test(COMBO.exec(row.body)[2]) && (/^combo box/.test(row.body) || /\bexpanded\b/.test(COMBO.exec(row.body)[2]));
  const chosen = list => all.filter(row => under(list, row) && /\bselected\b/.test(flags(row.body)));
  const fits = (field, words) => !field.value || words.toLowerCase().includes(field.value.toLowerCase());
  const option = (row, list) => OPTION.test(row.body) && /\bselected\b/.test(OPTION.exec(row.body)[2]) && !payWords(row) &&
    !all.some(other => under(row, other) && (BUTTON.test(other.body) || LINK.test(other.body) || other.field || payWords(other))) &&
    !row.ancestors.slice(0, row.ancestors.indexOf(list)).some(at => BUTTON.test(at.body) || LINK.test(at.body) || at.field);
  const pick = () => {
    if (!enter || !['pressKey', 'press'].includes(name) || args[0].includes('+')) return false;
    if (target?.field) {
      const list = opens(target) && listOf(target), picked = list ? chosen(list) : [];
      return picked.length === 1 && option(picked[0], list) && fits(target, picked[0].words);
    }
    if (target) {
      const list = target.ancestors.find(at => LIST.test(at.body));
      const field = list && (list.ancestors[0]?.field ? list.ancestors[0] : all.filter(row => row.index < list.index && row.ancestors[0] === list.ancestors[0]).pop());
      return !!list && opens(field) && listOf(field) === list && chosen(list).length === 1 && chosen(list)[0] === target && option(target, list) && fits(field, target.words);
    }
    const role = OPTION.exec(focusBody ?? '');
    let last = -1;
    for (const id of rows.keys()) if (id > last) last = id;
    if (!role || !(focus > last) || modalRows.length || !/\bselected\b/.test(role[2]) || paymentWords(focusBody) || SUBMIT.test(focusBody) || PAYS.test(focusBody)) return false;
    const fields = all.filter(row => opens(row) && listOf(row));
    if (fields.length !== 1 || !/\bexpanded\b/.test(COMBO.exec(fields[0].body)[2])) return false;
    const list = listOf(fields[0]);
    return !chosen(list).length && all.some(row => under(list, row) && OPTION.exec(row.body)?.[1] === role[1]) && fits(fields[0], focusBody);
  };
  // The highlighted option a browser reports as focused stands for the field that holds the keys: Enter there is Enter in a field.
  const fieldLike = target && (target.field || enter && OPTION.test(target.body));
  // Such an option in a list is a pick the browser applies to its field, so a stopped one that goes ahead on the message's
  // amount doesn't spend the request's one payment; an option row outside any list still stands for its field (review PG3).
  const listed = !!target && !target.field && target.ancestors.some(at => LIST.test(at.body));
  // The relay's question on the driver path: does the one rule above follow this click as a checkout link? It also binds the
  // native click to that address and fences the outcome (glide-checkout.mjs).
  if (probe === 'link') return !keyed && !point && target ? linkFacts(target) : undefined;
  // A click whose element this tree doesn't hold (a selector neither reader resolved) is checked like a point.
  const unresolved = !keyed && !point && !target;
  let gated = false, pays = false;
  if (point || unresolved) gated = paymentPage || modalPayment || page.some(authorizes);
  else if (explicit && (!keyed || enter || space)) gated = pays = true;
  else if (enter && pick()) gated = false;
  else if (enter || space) {
    // Enter in any field submits its form. Enter or Space on a dialog answers it. Focus outside the page submits nothing on it.
    gated = !target ? enter && (paymentPage || modalPayment) : target.modal && modalPayment && !exempt(target) && !target.field ? true
      : fieldLike ? enter && paymentPage : (enter || BUTTON.test(target.body)) && gatedClick(target);
    pays = gated && (!target || target.modal || fieldLike && !listed && cards.length > 0 || !target.link && reads(target, row => paymentWords(row.label) || PAYS.test(row.label)));
  } else if (!keyed) {
    gated = gatedClick(target);
    pays = gated && !target.link && (target.modal || reads(target, row => paymentWords(row.label) || PAYS.test(row.label)));
  }
  if (!gated || probe) return gated || undefined;
  // What the card names and an allowance binds to: the page's host, the largest figure, and the control or key.
  // DriverTree fields: Description, Help, Value, Details, Placeholder, ID, URL,
  // Selected text, Secondary Actions. The engine can end at URL. Only the two
  // actual trailing fields may follow it, in that order. Commas belong to URLs
  // too. DriverTree escapes URL markers in every other web-area field. Only
  // the trusted Glide admission path identifies that format. Legacy engine
  // text cannot distinguish an own field from a title or Description suffix.
  const address = (() => {
    if (!['driver-escaped-url-v1', 'driver-escaped-url-v2'].includes(payment.treeFormat)) return '';
    const body = page.find(row => row.root === 1)?.body ?? '';
    if ((body.match(/URL: /g)?.length ?? 0) !== 1) return '';
    const field = /(?:, |^(?:HTML content|web area)(?: \([^)]*\))* )URL: /i.exec(body);
    if (!field) return '';
    return /^(\S+?)(?:, Selected text: `(?:\\`|[^`])*`)?(?:, Secondary Actions: [^\r\n]+)?$/.exec(body.slice(field.index + field[0].length))?.[1] ?? '';
  })();
  // The host alone: no scheme, path or user info (paypal.com@evil.test is evil.test). Parsed by hand, as the REPL may lack URL.
  const host = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0].split('@').pop().toLowerCase();
  const siteKnown = !!address && !/…|\.\.\.$/.test(address) && /^[a-z0-9.-]+(?::\d+)?$/.test(host) && /[a-z0-9]/.test(host);
  const site = siteKnown ? host : '';
  const windowLine = text.split('\n').find(line => /^Window:/.test(line)) ?? '';
  const control = point ? 'point ' + JSON.stringify(args[0]) : unresolved ? 'selector ' + JSON.stringify(args[0]) : keyed ? (enter ? 'Enter' : 'Space') + ' in ' + (target?.body ?? 'the page') : target.body;
  const largest = list => { const top = money(list).sort((a, b) => b.value - a.value)[0]?.text; return top === '\uFFFC' ? 'an unreadable figure' : top; };
  const shown = largest(figures), modal = !!target?.modal, now = payment.now ?? Date.now();
  const observed = figures.map(({ value, cur, text, chosen }) => ({ value, cur: cur ?? '', text, chosen }));
  const figurePrint = JSON.stringify(observed.map(f => [f.text, f.chosen]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  // Only the row's own label supplies Button says. Descriptions stay attributed.
  const ownLabel = target?.prefix ?? '';
  const ownFigures = moneyFigures([ownLabel]).figures;
  const strong = !!explicit || cards.length > 0 || cardFrame || modalPayment ||
    /\b(?:pay|buy|purchase|place (?:your )?order|donate|subscribe|checkout)\b/i.test(ownLabel) || /\b(?:confirm (?:order|purchase|payment|and pay)|submit (?:order|payment))\b/i.test(ownLabel) ||
    ownFigures.length > 0;
  const display = { strong, role: target ? target.body.slice(0, target.ownName ? target.body.indexOf(target.ownName) : target.body.length).replace(/ \([^)]*\)/g, '').trim() : keyed ? 'Key' : 'Control',
    name: target?.ownName ?? control, label: ownLabel,
    description: target?.attributes.get('Description') ?? '',
    attributes: ['Help', 'ID', 'Placeholder', 'Secondary Actions', 'Value'].flatMap(key => target?.attributes.has(key) ?
      [`${key}: ${key === 'Value' ? target.rawValue : target.attributes.get(key)}`] : []),
    selectionObserved: observed.length > 0 && page.filter(row => moneyFigures([row.words]).figures.length)
      .every(row => /^(?:radio button|check ?box|switch|toggle button)\b/.test(row.body) &&
        /^(?:0|off)$/.test(row.value ?? '') && !/\b(?:selected|checked)\b/i.test(flags(row.body))),
    buttonFigures: ownFigures.map(f => f.text), figures: observed };
  const displayPrint = JSON.stringify(display);
  const details = { site, siteKnown, windowLine, figurePrint, displayPrint, display, shown, control, modal, payment: pays };
  const stop = (why, extra = {}) => ({ why, ...details, ...extra });
  if (point || unresolved) return stop('point');
  const allow = payment.allow;
  if (allow && allow.site && site && allow.site === site && allow.siteKnown === siteKnown &&
      allow.shown === shown && allow.control === control && allow.figurePrint === figurePrint && allow.displayPrint === displayPrint)
    return { allowed: 'card', ...details };
  // One payment per request, as on turbo. The browser's own confirm right after it, showing the same figure, within 60 s, once, is that payment.
  const spent = payment.spent;
  if (spent && pays) {
    if (target?.native && !spent.modal && !spent.dialog && now - spent.at <= 60000 && spent.site && site && spent.site === site && modalShown === spent.shown)
      return { allowed: 'dialog', ...details };
    return stop('second');
  }
  const message = payment.message;
  if (!message) return stop('nocopy');
  if (message.several) return stop('several');
  if (message.amount === undefined) return stop('none');
  if (payment.setting === 'always' && !message.afterAsk) return stop('always');
  if (payment.setting === 'never' && moneyConflicts(lines, message.display ?? message.amount, message.currency, true))
    return stop('none', { named: message.display });
  const conflict = moneyConflicts(lines, message.display ?? message.amount, message.currency);
  // A matching grouped quote may locate its larger reading only after the figure check agrees.
  // Never mode has already stopped quotes with more than one reading.
  const amount = !conflict && message.display ? moneyFigures([message.display]).figures[0]?.value : parse(String(message.amount), !conflict);
  if (payment.setting !== 'never' && conflict)
    return stop('over', { shown: largest(figures.filter(f => !(f.value <= amount + 0.005))) ?? shown, named: message.display });
  // The page has to show the amount the message named, as turbo requires of its terms. A value typed into a field doesn't count.
  // Suffix yen quotes are newly recognized by the parser. Even never mode needs a page figure that states yen.
  const suffixYen = message.currency === 'JPY' && /(?:円|yen)\s*$/i.test(message.display ?? '');
  const rounded = f => {
    if (payment.setting !== 'never' || !Number.isFinite(f.value)) return false;
    // The user's quote has one reading here. A page fraction may round to those cents even when its
    // three-decimal dot also has a grouped reading. Default mode keeps the page's existing maximum.
    const decimal = /^\D*(\d+\.\d{3,})\D*$/.exec(f.text)?.[1];
    const value = decimal === undefined ? f.value : Number(decimal);
    return Math.abs(value - amount) <= 0.005 + Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(amount));
  };
  const showsAmount = moneyFigures(page.map(row => row.label)).figures.some(f => f.cur && (Math.abs(f.value - amount) < 0.005 || rounded(f)) &&
    (!suffixYen || f.cur === 'JPY'));
  if (!showsAmount) return stop('mismatch', { named: message.display });
  return { allowed: payment.setting === 'never' ? 'never' : 'message', ...details };
}

// D104. Only the base can grant. A message following a question must also match
// the observed control and terms. A missing site or target cannot prove a match.
export function enginePayment(name, args, text, payment, probe = false) {
  let result = basePayment(name, args, text, payment, probe);
  // Keep price conflicts and card or dialog approvals intact. Only a message grant needs an item and an order.
  if (!probe && payment?.messageStop && (result?.allowed === 'message' || result?.allowed === 'never')) {
    const { allowed, ...details } = result;
    result = { ...details, why: payment.messageStop };
  }
  if (probe || !result || payment.setting !== 'always' || result.allowed && result.allowed !== 'message') return result;
  const { siteKnown, site, windowLine, control, modal, shown, figurePrint, displayPrint } = result;
  const target = Number.isSafeInteger(args[0]) ? args[0] : /^The focused UI element is (\d+) /m.exec(text)?.[1];
  const page = /^\t*\d+ (?:web area|HTML content)\b.*/im.exec(text)?.[0];
  const binding = siteKnown && shown && target !== undefined ? JSON.stringify([
    site, windowLine, payment.windowKey, page, name, target, name === 'click' ? args[1] : null,
    control, modal, result.payment, shown, figurePrint, displayPrint,
  ]) : undefined;
  if (!result.allowed) return binding ? { ...result, binding } : result;
  if (binding && binding === payment.confirmation) return result;
  return { why: 'unconfirmed', payment: result.payment };
}

// What Claude reads when the card is still open after the hold (relay.mjs keeps it under the client's tool timeout).
export const PAYMENT_WAITING = /* lean notice */ "sleight: waiting for the user's answer on sleight's card. Send the same action again after they answer.";

// What Claude reads after the user chose Allow once in sleight's card: the stopped action wasn't sent, and one retry of it may go.
export const PAYMENT_ALLOWED = /* lean notice */ "sleight: the user allowed this payment once in sleight's card. Nothing was sent: send the same action again.";

// Turbo off keeps the mod's direct purchase check (hooks/register.tsx). Turbo on takes any wording and several lines, but a
// question, a no, a condition or a "wait" anywhere asks. There are no exceptions on purpose, not even "don't tick the
// newsletter": each one we tried let a refusal through. More words here only ever add a card. (?b=1 is part of an address.)
const NOT_PLAIN = new RegExp('\\?(?![\\w.~%+-]*=)|\'t\\b|\\b(?:no|not|nothing|never|without|unless|if|whether|before|until|cannot|' +
  "(?:do|ca|wo|does|did|should|would)nt|wait|stop|skip|cancel|leave\\s+it|hold\\s+off|ask\\s+me|" +
  'with\\s+me|let\\s+me(?!\\s+know)|show\\s+me|(?:after|when|once)\\s+I|my\\s+(?:ok|okay|approval|confirmation)|as\\s+(?:soon|long)\\s+as|provided|assuming|' +
  'hold\\s+on|pause|avoid|instead|rather|forget|nope|nah|neither|nobody|none|donot|(?:must|could|have|is)nt|myself|by\\s+hand|' +
  '(?:should|shall)\\s+(?:I|we)|how\\s+(?:do|much|to|can)|check(?!\\s*-?out)|compare|look\\s+at|' +
  'only\\s+(?:when|after|look\\p{L}*)|nicht|kein\\p{L}*|nie|ohne|wenn|falls|pas|jamais|sans|nunca|sin|não|niet|geen)\\b', 'iu');
export function directPurchaseRequest(text, requireVerb = true) {
  if (!requireVerb) return !NOT_PLAIN.test(text.replace(/[‘’ʼʹ`´′]/g, "'").normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, ' '));
  if (/[?\r\n]|\b(?:not|never|unless|if|don't|don’t|without|before)\b/i.test(text)) return false
  const request = text.trim().replace(/^(?:on|in) (?:that |this |the )?(?:page|site|safari|firefox|chrome)(?: in (?:safari|firefox|chrome))?,?\s+/i, '')
  return /^(?:please\s+)?(?:buy|purchase|pay|order)\b/i.test(request)
}

// Protection 3 (D157): choosing a closed select's option is judged as a click on that option, so it gets the payment
// card and the message's exemption as any other payment does (relay.mjs beforeAction). In the opener's page the opener
// row stands in for the option: as a button when the option's words explicitly authorize a payment, else as a menu
// item, which the ordinary page-context rule judges.
export function closedSelectOptionTree(number, label, text) {
  const opener = new RegExp(`^(\\t*)${number} pop up button(?= |,|$).*$`, 'm');
  if (typeof text !== 'string' || typeof label !== 'string' || !opener.test(text)) return;
  // A label cannot insert an AX row or a second field into the policy input.
  const description = escapeTreeValue(label).replaceAll(', ', ',\u00a0');
  const probeTree = role => text.replace(opener, (_line, indent) => `${indent}${number} ${role} Description: ${description}`);
  const button = probeTree('button');
  return enginePayment('click', [number], button, {}, 'authorization') === true ? button : probeTree('menu item');
}

// The page with this option chosen, without the rows of the select itself, which change as its menu opens.
export function chosenOptionPage(number, label, text) {
  const { lines, numbers } = numberedTree(text, undefined, true), opener = lines[numbers.get(number)];
  const inside = new Set(opener && lines.slice(opener.index + 1, opener.end).map(row => row.text));
  return closedSelectOptionTree(number, label, text.split('\n').filter(line => !inside.has(line)).join('\n'));
}

// Chrome's own alert(), confirm() and prompt() print as containers. The driver knows them by their subrole and gives their
// numbers beside the read (pageDialogs), and the payment rule gets each as the dialog it is, marked as no app's own dialog is
// (the driver prints () before a title that starts with a parenthesis).
export function pageDialogText({ text, pageDialogs }) {
  return pageDialogs?.length ? text.replace(/^(\t*)(\d+) container\b/gm, (row, tabs, number) => pageDialogs.includes(Number(number)) ? `${tabs}${number} dialog (page question)` : row) : text;
}
// While such a dialog is open it takes the keys, though the read still names a row of the page as focused. Return presses its
// last button. One text for each dialog beside the page, with only that one as a dialog, since the read doesn't say which of
// several has the keys.
export function dialogKeyTexts(text) {
  if (!/^\t+\d+ dialog\b/m.test(text)) return [];
  const { lines } = numberedTree(text, undefined, true);
  const dialogs = lines.filter(row => row.role === 'dialog' && !row.parents.some(parent => /^(?:web area|HTML content)\b/.test(parent)));
  const others = dialog => new Set(dialogs.filter(row => row !== dialog).map(row => row.text));
  return dialogs.flatMap(dialog => {
    const button = lines.slice(dialog.index, dialog.end).findLast(row => row.role === 'button'), hidden = others(dialog);
    return button ? [[...text.split('\n').filter(line => !line.startsWith('The focused UI element is '))
      .map(line => hidden.has(line) ? line.replace('dialog', 'container') : line), 'The focused UI element is ' + button.text.trim()].join('\n')] : [];
  });
}

// The select's own row, which can name a price. Only its state, open or closed, may change as the menu opens.
export function openerRow(number, text) {
  const { lines, numbers } = numberedTree(text, undefined, true);
  return withoutFlags(lines[numbers.get(number)].body);
}

// The same for an option of a select that is already open. macOS draws that menu beside the page, so its row takes the
// opener's place in the page. Firefox marks a copy of the opener as expanded and leaves the page's own one focused.
export function openSelectOption(number, text) {
  const body = Number.isSafeInteger(number) && new RegExp(`^\\t+${number} (.*)$`, 'm').exec(text)?.[1];
  // A title in a menu bar prints without its role.
  if (!body || !['menu item', 'menu bar item', ''].includes(role(body))) return;
  const { lines, numbers } = numberedTree(text, undefined, true), item = lines[numbers.get(number)];
  const inside = (row, kind) => row.parents.some(parent => kind.test(parent)), page = /^(?:web area|HTML content)\b/;
  const { label: shown, fields } = treeRowFields(item.body), label = shown || (new Map(fields).get('Description') ?? '');
  if (inside(item, page)) {
    // An item of a menu the page draws takes the click, so words that authorize a payment count as a button's do.
    const own = text.replace(item.text, () => item.text.slice(0, -body.length) + `button ${body.slice(item.role.length).trimStart()}`);
    return enginePayment('click', [number], own, {}, 'authorization') === true ? { own: true, label, tree: own } : undefined;
  }
  // macOS's own menu bar stands outside the page. One that a web app draws is inside it, handled above.
  const area = lines.find(row => page.test(row.body));
  if (!area || inside(item, /^menu bar\b/)) return;
  const openers = lines.filter(row => row.role === 'pop up button' && inside(row, page));
  const opener = openers.find(row => flags(row.body).includes('expanded')) ?? openers.find(row => flags(row.body).includes('focused'));
  const place = line => line === opener?.text ? line.replace(/\d+/, number)
    : line === area.text && !opener ? `${line}\n${'\t'.repeat(area.depth + 1)}${number} pop up button` : line;
  const tree = closedSelectOptionTree(number, label, text.split('\n').filter(line => line !== item.text).map(place).join('\n'));
  // Without its select in the read, a menu can be the browser's own: only words that authorize a payment count there.
  if (opener || enginePayment('click', [number], tree, {}, 'authorization') === true)
    return { label, opener: opener && Number(/\d+/.exec(opener.text)[0]), tree };
}

// Whether the payment rule gates choosing this option, before any message, card or spending state.
export function closedSelectPayment(number, label, text) {
  const tree = closedSelectOptionTree(number, label, text);
  return tree !== undefined && enginePayment('click', [number], tree, {}, true) === true;
}

// A step that could press something in a page its read doesn't have (DriverTree's page-missing), or undefined. That is Return,
// Space, typed text that ends a line or is only spaces, and a click or drag at a point. No price can be shown for it, so the
// user's message can't stand in for the card. A key goes to the row that has the focus, and a click to the row it names: one
// of the browser's own controls is no part of the page. The window or a container is, since its center can be in the page. So
// is every row of a page that was only read in part.
const AROUND_PAGE = /^(?:(?:(?:standard|floating|system|dialog) )?window|container|group|scroll area|split group|layout area|layout item|)$/;
export function unseenPagePayment(name, args, text) {
  const key = name === 'pressKey' ? paymentKey(args[0])
    : name === 'typeText' && typeof args[0] === 'string' && (/[\r\n\x03]/.test(args[0]) ? 'return' : /^ +$/.test(args[0]) && 'space');
  const { lines, numbers } = numberedTree(text, undefined, true), row = target => lines[numbers.get(target)];
  const targets = key ? [Number(/^The focused UI element is (\d+) /m.exec(text)?.[1] ?? -1)]
    : name === 'drag' ? args.slice(0, 2) : ['click', 'doubleClick'].includes(name) ? args.slice(0, 1) : [];
  const own = row => row && !AROUND_PAGE.test(row.role) && ![row.body, ...row.parents].some(body => /^(?:web area|HTML content)\b/.test(body));
  if (targets.every(target => own(row(target)))) return;
  const spot = target => Array.isArray(target) ? 'point ' + JSON.stringify(target) : row(target)?.body ?? 'element ' + JSON.stringify(target);
  const control = key ? (key === 'return' ? 'Enter' : 'Space') + ' in the page' : (name === 'drag' ? 'drag from ' : '') + targets.map(spot).join(' to ');
  return { why: 'page-missing', site: '', siteKnown: false, windowLine: text.split('\n', 1)[0], figurePrint: '[]', control, modal: false, payment: true,
    display: { strong: false, unread: true, role: key ? 'Key' : 'Control', name: control, figures: [] } };
}

// Shared with the engine guard, which may accept a literal Space or newline.
export function paymentKey(chord) {
  if (typeof chord !== 'string') return undefined;
  const parts = chord.toLowerCase().split('+');
  const last = parts.pop();
  const key = /^(?: |\r|\n)$/.test(last) ? last : last.trim();
  // Cocoa control bindings can insert a newline without a Return key name.
  if (/^(?:return|enter|kp_enter|keypadenter|numpadenter|\r|\n)$/.test(key) ||
      /^[jmo]$/.test(key) && parts.some(part => /^(?:control|ctrl)(?:_[lr])?$/.test(part.trim()))) return 'return';
  if (key === 'space' || key === ' ') return 'space';
}

// Keep in step with the keyboard's Return events and Direct's AppKit keypad Enter.
export function typedActivation(text) {
  if (typeof text !== 'string') return undefined;
  if (/[\r\n\x03]/.test(text)) return 'return';
  if (text.includes(' ')) return 'space';
}

// Whether an action can submit: a click, press, activation key, or typed line break or whitespace.
export function paymentAction(name, args) {
  return ['click', 'doubleClick', 'performSecondaryAction', 'performAction'].includes(name) || name === 'press' && typeof args[0] !== 'string' ||
    (name === 'pressKey' || name === 'press') && paymentKey(args[0]) !== undefined ||
    name === 'typeText' && typedActivation(args[0]) !== undefined ||
    name === 'paste' && args.some(arg => typeof arg === 'string' && (/[\r\n]/.test(arg) || /^[ \t]+$/.test(arg)));
}

// The amount the user's own message names: one money figure with its currency. Several different figures, or none, name no
// amount the gate can hold a page to.
export function namedAmount(text) {
  const { figures } = moneyFigures(String(text ?? '').split('\n'), false);
  const distinct = new Map(figures.filter(f => f.cur && Number.isFinite(f.value)).map(f => [f.value + ' ' + f.cur, f]));
  if (distinct.size > 1) return { several: true };
  const [one] = distinct.values();
  return one ? { amount: String(one.value), currency: one.cur, display: one.text } : {};
}

// Protection 3 (D157): "ask before payments unless the user's message named the item and price". namedAmount reads the
// price. The item is named when a word of the message (three letters or more, other than the request's own words) is a
// word the page shows, as "Buy the red mug for $12.00" names the page's "Red mug, $12.00". Read rows inside a web area
// or, for Glide's new item check, a native payment sheet, dialog or alert. Ignore URLs.
const NOT_ITEM = new Set(('buy buying bought pay paying paid purchase purchasing order orders ordering place placing checkout ' +
  'check the and for with that this these those page pages site website web from please now then its one two you your ' +
  'mine our ours use using card cards credit debit safari firefox chrome browser tab window app cart basket bag total ' +
  'price prices cost costs item items click press tap button link open get make complete submit confirm proceed ' +
  'continue there here just also into onto all any both each only same via per but not can will should would could ' +
  'them they who what which where when how dollar dollars usd eur euro euros pound pounds gbp yen jpy cent cents text ' +
  'heading container group area standard want need like let thanks thank go').split(' '));
const itemWords = text => new Set(String(text ?? '').toLowerCase().match(/\p{L}{3,}/gu) ?? []);
export function messageNamesItem(message, tree, { all = false, native = false } = {}) {
  if (typeof message !== 'string' || typeof tree !== 'string') return false;
  const words = [...itemWords(message)].filter(word => !NOT_ITEM.has(word));
  if (!words.length) return false;
  const page = [];
  let area;
  for (const line of tree.split('\n')) {
    const row = /^(\t*)\d+ (.*)$/.exec(line);
    if (!row) continue;
    if (area !== undefined && row[1].length <= area) area = undefined;
    if (area !== undefined) page.push(row[2].replace(/\bURL: \S+/g, ''));
    else if (/^(?:HTML content|web area)\b/i.test(row[2]) || native && /^(?:sheet|dialog|alert)\b/i.test(row[2])) area = row[1].length;
  }
  if (all) return page.some(line => {
    const shown = itemWords(line);
    return words.every(word => shown.has(word));
  });
  const shown = itemWords(page.join('\n'));
  return words.some(word => shown.has(word));
}

// The relay's payment state for the guard. The user's own message, which only the host-authenticated turn begin sets
// (relay.mjs), lasts until the user's turn ends; a message that follows a payment stop is marked afterAsk, which
// SLEIGHT_CONFIRM_PAYMENTS=always requires. spent is the payment the guard reported for that message (one per request, a link
// never counts), and allow is an Allow once from sleight's card. It lasts until the action it matches spends it, the next user
// message, the turn's end or two minutes.
const promptUrlDelimiter = /[\s"'“”‘’<>]/;
const promptUrlEnd = /^(?:[.,;:!?)]*(?:[\s"'“”‘’<>]|$))/;
function hasExactPromptUrl(text, url) {
  if (typeof text !== 'string' || typeof url !== 'string' || !url) return false;
  for (let at = text.indexOf(url); at !== -1; at = text.indexOf(url, at + 1)) {
    if (at > 0 && !promptUrlDelimiter.test(text[at - 1])) continue;
    const end = at + url.length;
    if (promptUrlEnd.test(text.slice(end))) return true;
  }
  return false;
}

function createPaymentLedger({ now = Date.now } = {}) {
  let prompt, message, spent, allow, asked = false, quitApps = [], menuRequests = [], checkoutEpoch = 0, checkoutHold = false;
  let checkoutURLs = new Set();
  return {
    set(text, { requests = true, authored = false } = {}) {
      checkoutURLs = new Set((authored && typeof text === 'string' ? text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [] : []).filter(url => /checkout/i.test(url)));
      prompt = text; message = { ...namedAmount(text), afterAsk: asked }; quitApps = requests ? requestedQuitApps(text) : []; menuRequests = requests ? requestedQuitApps(text, { menu: true }) : []; asked = false; spent = undefined; allow = undefined; checkoutHold = false; checkoutEpoch++; },
    end() { checkoutURLs.clear(); prompt = undefined; message = undefined; spent = undefined; allow = undefined; quitApps = []; menuRequests = []; checkoutHold = false; checkoutEpoch++; },
    promptHasExactUrl(url) { return hasExactPromptUrl(prompt, url); },
    namesItem(tree) { return messageNamesItem(prompt, tree); },
    checkoutEpoch() { return checkoutEpoch; },
    openCheckoutEpoch(url) { return !checkoutHold && checkoutURLs.has(url) ? checkoutEpoch : undefined; },
    suspiciousCheckout(epoch) {
      if (epoch !== checkoutEpoch) return;
      checkoutHold = true; allow = undefined;
    },
    quitApps() { return quitApps.slice(); },
    menuRequests() { return menuRequests.slice(); },
    asked() { asked = true; },
    paid(record) {
      const { site, siteKnown, windowLine, shown, control, modal, payment, allowed } = record ?? {};
      if (typeof control !== 'string') return;
      if (allowed === 'card') allow = undefined;
      if (payment !== true) return;
      spent = allowed === 'dialog' && spent ? { ...spent, dialog: true } : { site, siteKnown, windowLine, shown, control, modal: !!modal, at: now() };
    },
    allowed({ site, siteKnown, windowLine, shown, control, figurePrint, displayPrint }) {
      allow = Object.fromEntries(Object.entries({ site, siteKnown, windowLine, shown, control, figurePrint, displayPrint, at: now() }).filter(([, value]) => value !== undefined));
    },
    guard(setting) {
      if (allow && now() - allow.at > 120000) allow = undefined;
      const { at, ...granted } = allow ?? {};
      return { setting, message: checkoutHold ? null : message ?? null, spent: checkoutHold ? null : spent ?? null, allow: allow ? granted : null };
    },
  };
}

// D104's binding is native within one read. Only its two row references
// travel between reads. Keep every other term, including the entire page URL.
function translateBinding(binding, translate) {
  if (!binding || !translate) return;
  const [site, windowLine, key, page, name, target, ...terms] = JSON.parse(binding);
  const row = translate(Number(target)), prefix = /^(\t*)(\d+) /.exec(page);
  const area = prefix && translate(Number(prefix[2]));
  if (row === undefined || prefix && area === undefined) return;
  return JSON.stringify([site, windowLine, key, prefix ? prefix[1] + area + ' ' + page.slice(prefix[0].length) : page,
    name, typeof target === 'string' ? String(row) : row, ...terms]);
}

// Keep the original ledger as the only writer of asked, afterAsk, spent and
// allow. The parallel record can only disqualify a message or a later spend.
export function createPaymentMessages(options) {
  const ledger = createPaymentLedger(options);
  let request = {}, pending, purchase, paymentOnly, allWords;
  return {
    ...ledger,
    end() { purchase = undefined; paymentOnly = allWords = false; ledger.end(); },
    promptHasExactUrl(url) { return !paymentOnly && ledger.promptHasExactUrl(url); },
    asked(card, resolved) {
      ledger.asked();
      // Only a presented, still unpaid question can have a follow-up. Late
      // answers can touch only their own ticket, never a newer question.
      const question = pending = {};
      // Retain only the displayed numbers, never the prior read.
      const binding = resolved && card?.binding ? { rows: translateBinding(card.binding, resolved.wireLabel) } : card?.binding;
      return choice => { if (choice === 'cancel') question.binding = binding; };
    },
    set(...args) {
      ledger.set(...args);
      paymentOnly = args[1]?.paymentOnly;
      purchase = args[0];
      allWords = paymentOnly || args[1]?.requireItem;
      // Refusing a spend can skip a later 'second' question. Until a turn
      // without a question, an 'always' question could have shifted by a turn.
      const uncertain = request.refused || request.uncertain && !!pending;
      request = { uncertain, confirmation: uncertain ? undefined : pending?.binding,
        notRequested: typeof purchase === 'string' && !directPurchaseRequest(purchase, !!allWords) };
      pending = undefined;
    },
    admission() { return request; },
    guard(setting, tree, { glide = false, resolved } = {}) {
      const state = ledger.guard(setting);
      // With Turbo off, require the entire named item in one page row,
      // even when the button itself shows the price.
      if (state.message && (allWords || glide) && !messageNamesItem(purchase, tree, { all: allWords, native: glide && !paymentOnly })) {
        if (paymentOnly) state.message = null;
        else state.messageStop = 'item';
      }
      if (state.message && request.notRequested) state.messageStop = 'request';
      if (setting === 'always' && state.message?.afterAsk && request.confirmation)
        return { ...state, confirmation: typeof request.confirmation === 'string' ? request.confirmation :
          translateBinding(request.confirmation.rows, resolved?.nativeLabel) };
      return state;
    },
  };
}
