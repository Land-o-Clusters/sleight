import { enginePayment } from './payment-gate.mjs';
import { paymentWords } from './direct-browser/rules.mjs';

// Glide's side of the checkout link. Whether a click follows one is enginePayment's decision alone (payment-gate.mjs, GPG1,
// owner 2026-11-21: one gate for both runtimes). This module maps the gate's link facts to the driver's AXURL proof and the
// outcome fence, and holds the notices. Neither can admit what the gate refuses.

export const GLIDE_URL_FORMAT = 'driver-escaped-url-v2';

// DriverTree escapes URL markers in every page field. Only the formatter's
// URL can have this marker, followed by Selected text and Secondary Actions.
export function glideURLField(body) {
  if ((body.match(/URL: /g)?.length ?? 0) !== 1) return;
  const field = /(?:, |^(?:link|web area|HTML content)(?: \([^)]*\))* )URL: /.exec(body);
  if (!field) return;
  const suffix = body.slice(field.index + field[0].length);
  const match = /^(\S+?)(, Selected text: `(?:\\`|\\(?!`)|[^\\`])*`)?(?:, Secondary Actions: [^\r\n]+)?$/.exec(suffix);
  if (match) return { url: match[1], words: body.slice(0, field.index) + (match[2] ?? '') };
}

const unreserved = /^[a-z0-9._~-]$/i;

function webDocument(raw) {
  // DriverTree caps field strings at 16,384 UTF-16 code units and cannot split
  // a surrogate pair. A prefix within one unit of the cap is ambiguous.
  if (typeof raw !== 'string' || raw.length >= 16_383 || /[^!-~]|\\|\.\.\.$/.test(raw) ||
      !/^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?#]|$)/i.test(raw)) return;
  let url;
  try { url = new URL(raw); } catch { return; }
  if (!/[a-z0-9]/i.test(url.hostname)) return;
  const document = (url.origin + url.pathname + url.search).replace(/%[0-9a-f]{2}/gi, escape => {
    const byte = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    return unreserved.test(byte) ? byte : escape.toUpperCase();
  });
  return { url, document };
}

// The gate's { url, page } as the driver and the fence use them: the exact address the native click must find on the AXLink,
// the page's document for the fence, and the site for the user's site permissions. A second parse with URL that disagrees
// with the gate's (same document, or no parse) returns nothing, and the relay refuses the click.
export function glideCheckoutTarget({ url, page } = {}) {
  const target = webDocument(url), current = webDocument(page);
  if (!target || !current || target.document === current.document) return;
  return { url, page: current.document, site: { host: target.url.host, scheme: target.url.protocol.slice(0, -1) } };
}

export function glideCheckoutRows(text) {
  const rows = [], parents = [];
  for (const line of text.split('\n')) {
    const match = /^(\t*)(\d+) (.*)$/.exec(line);
    if (!match) continue;
    const [, tabs, id, body] = match;
    const depth = tabs.length;
    if (Number(id) !== rows.length) return [];
    while (parents.length && parents.at(-1).depth >= depth) parents.pop();
    const row = { depth, body, parents: parents.slice().reverse() };
    rows.push(row); parents.push(row);
  }
  return rows;
}

const areaRole = /^(?:web area|HTML content)(?: |,|$)/i;
const linkRole = /^link(?: \([^)]*\))*(?: |,|$)/;
const tailored = value => value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');

export const GLIDE_CHECKOUT_NUMBER_NOTICE = 'For the checkout link, click numbered element <number>.';
// A read has no positions, so this can't say which element is at the point.
export const GLIDE_PAYMENT_POINT_NOTICE = 'This click by position was not sent: the page can take a payment. Click by number, after a new read if needed. If it has no number, ask the user to click it.';

// The one link in this read that the gate would follow as a checkout link. Rows that don't say "checkout" are skipped
// before the gate parses the tree again for each candidate; a page with more than three such links gets no notice, so a
// page can't make the relay parse it thousands of times.
function uniqueCheckoutLink(text, payment) {
  const rows = glideCheckoutRows(text);
  const candidates = [...rows.entries()].filter(([, row]) => linkRole.test(row.body) && /\bcheckout\b/i.test(tailored(row.body)));
  if (candidates.length > 3) return;
  let match;
  for (const [number, row] of candidates) {
    if (!enginePayment('click', [number], text, payment, 'link')) continue;
    if (match) return;
    match = { number, body: row.body };
  }
  return match;
}

// Payment policy runs before the native hit test. Offer a numbered choice
// only when the admission read and the delivered read agree on one link.
export function glideCheckoutNumberNotice({ text, before, complete, resolved }, payment) {
  if (!complete || typeof before !== 'string' || !payment) return;
  const current = uniqueCheckoutLink(text, payment);
  if (!current) return;
  const delivered = before === text ? current : uniqueCheckoutLink(before, payment);
  if (delivered?.number !== current.number || delivered.body !== current.body) return;
  const number = resolved ? resolved.wireLabel(current.number) : current.number;
  if (number !== undefined) return GLIDE_CHECKOUT_NUMBER_NOTICE.replace('<number>', String(number));
}

const orderPlaced = /\b(?:order (?:has been |was |is )?(?:placed|confirmed|complete(?:d)?)|order (?:confirmation|number|received|is on its way)|thank you for (?:your|the) order|thanks for your purchase|your purchase is complete|purchase (?:complete|confirmed)|payment (?:successful|complete(?:d)?|received)|you have paid|receipt)\b|\border\s*#/i;
const payControl = /^(?:button|link|container|group)(?: |,|$)/i;

export const GLIDE_CHECKOUT_NOTICES = Object.freeze({
  followed: 'Followed a checkout link, not a payment.',
  unchanged: 'The page address stayed the same after the checkout click.',
  placed: 'The page shows an order confirmation after the checkout click.',
  unknown: 'The checkout click outcome could not be verified.',
});

// The outcome fence beside the gate. It never decides the click; after it, an unchanged address or an order confirmation
// ends the batch and holds each later payment in this message for the card.
export function glideCheckoutOutcome(result, priorDocument) {
  if (result?.truncated !== false || typeof result.text !== 'string') return 'unknown';
  const rows = glideCheckoutRows(result.text);
  const root = rows.find(row => areaRole.test(row.body));
  const document = root && webDocument(glideURLField(root.body)?.url)?.document;
  if (!document) return 'unknown';
  if (document === priorDocument) return 'unchanged';
  const page = rows.filter(row => row === root || row.parents.includes(root))
    .map(row => tailored(glideURLField(row.body)?.words ?? row.body));
  if (page.some(words => orderPlaced.test(words)) &&
      !page.some(words => payControl.test(words) && paymentWords(words.replace(/\bcheckout\b/gi, ' ')))) return 'placed';
  return 'followed';
}
