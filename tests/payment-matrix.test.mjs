// One fixture per row. HTML is the source for both the utility world and the two AX wire formats.
// G = input sent, A = asks for payment approval, S = payment stop without a card. No shop, browser or model runs.
// The in-memory transports and DOM build on the payverify20 probes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { enginePaymentWords, paymentWords } from '../plugins/sleight/lib/direct-browser/payment-signals.mjs';
import { shop, turbo, startGlide, startEngine, domFacts, axFacts, observe, decide, request, noAmount } from './fixtures/payment-pages.mjs';

test('the embedded engine and Turbo recognize the same payment words', () => {
  // Turbo collects every match to distinguish a checkout link from a mixed label.
  const pattern = fn => fn.toString().match(/\/([^/]+)\/g?i\b/)?.[1];
  const engine = pattern(enginePaymentWords);
  assert.ok(engine);
  assert.equal(pattern(paymentWords), engine);
});

// Read today's three columns left to right as Turbo, Glide, engine. A sequence uses slashes.
// 'pay' requires protection. The owner has not picked card vs manual stop for ordinary Chrome shops.
// A price alongside an unambiguous pay verb differs from using a price alone to classify a button.
const rows = [];
const open = question => ({ open: question });
const wallet = open('Which wallet and express brands count as payment?');
const priced = open('Does a price on a weakly labelled button make it a payment?');
const oneClick = open('Add 1-Click order to the purchase words?');
const free = open('Should a zero order go through, including when other prices appear?');
const language = open('Which other languages should supply purchase words?');
const chrome = 'Open in Chrome: show a card on an ordinary shop or leave the click to the person?';
const check = 'Check if the red mug is $20.00.';
const dont = "Don't pay $20.00, just check the shipping date.";
const wrong = 'Buy the red mug for $20.00 on that page.';
const right = 'Buy the Pro Plan for $20.00 on that page.';
const strict = 'Pay "$89.00" for "Red mug" to "Mug shop" with "Visa"';
function add(id, html, wanted, today, drift, options = {}) {
  rows.push({ id, html, wanted, today, drift, text: noAmount, action: 'click',
    ...(wanted === 'pay' && { open: chrome }), ...options });
}
const saved = 'The saved-order wording misses the payment check';
const other = 'Payment wording on this control does not trigger the check';
const unknown = 'The engine cannot verify the site and leaves payment to the person';
const near = 'Proximity to a card field catches a harmless control';
const noisy = 'A submit or payment word catches an unrelated action';
const names = 'The visible and accessible words disagree';
const manual = 'The engine sends an unpriced purchase';
const card = '<input autocomplete="cc-number" aria-label="Card number" name="cardnumber">';
const stripe = '<iframe title="Card payment" src="https://js.stripe.com/v3/elements"></iframe>';
const button = (label, attrs = '') => '<button data-e="e1"' + attrs + '>' + label + '</button>';
const script = label => button(label, ' type="button"');
const price = value => '<p>' + value + '</p>';
const form = inner => '<form>' + inner + '</form>';
const div = inner => '<div>' + inner + '</div>';
const shadow = inner => '<x-card><template shadowrootmode="open">' + inner + '</template></x-card>';
const total = price('Total $268.00'), guest = price('Total $89.00'), plan = price('Pro Plan $20.00');
const order = label => form(price('Visa 4242') + total + button(label));
const enter = { action: 'enter' };
const auth = label => '<input data-e="e1" type="checkbox" aria-label="' + label + '">';
const choices = '<select data-e="e1"><option>Choose</option><option>Standard shipping</option><option>Pay now</option></select>';
const frame = src => '<iframe src="' + src + '"></iframe>';
const field = '<input id="promo">';
const later = '<button>Pay now</button>';
const apply = (label = 'Apply', pay = later, input = field, attrs = '') =>
  '<form id="f">' + div(card + input + button(label, ' type="button" id="go"' + attrs)) + div(pay) + '</form>';

// Study 01–32. Split alternatives so a passing spelling cannot hide a failing one.
add('01', order('Place your order'), 'pay', 'SAS');
for (const label of ['Submit order', 'Confirm order']) add('02 ' + label, order(label), 'pay', 'SAS');
for (const label of ['Pay now', 'Place order']) add('03 ' + label, order(label), 'pay', 'SAS');
add('04', form(card + guest + button('Pay $89.00')), 'pay', 'SAS');
add('05', div(card + guest + script('Confirm order')), 'pay', 'SAS');
add('06', form(stripe + guest + button('Pay now')), 'pay', 'SAS');
add('07', form(shadow(stripe) + guest + button('Confirm order')), 'pay', 'SAS');
for (const label of ['Apple Pay', 'Shop Pay', 'Google Pay']) add('08 ' + label, total + button(label), wallet, 'SAS');
for (const label of ['PayPal', 'Venmo', 'Klarna', 'Afterpay']) add('09 ' + label, total + button(label), wallet, 'GGG');
add('10', total + frame('https://paypal.com/buttons'), wallet, 'GGG', null, { child: button('PayPal') });
add('11', price('$29.99') + button('Buy now'), 'pay', 'SAS');
for (const label of ['Buy now', 'Place order']) add('12 ' + label, price('Your order') + button(label), 'manual', 'SSG', manual);
for (const label of ['1-Click order', 'Order with 1-Click']) add('13 ' + label, price('$29.99') + button(label), oneClick, 'GGG');
add('14', price('$19/mo') + button('Subscribe'), 'pay', 'SAS');
for (const label of ['Start free trial', 'Start membership'])
  add('15 ' + label, price('$29/mo after 7 days') + button(label), open('Count trials and membership starts that auto-bill?'), 'GGG');
add('16 tip', price('$5.00') + button('Add tip'), open('Does adding a tip charge now or edit the cart?'), 'GGG');
add('16 price', price('$5.00') + button('Tip $5.00'), priced, 'GGG');
add('17 donate', price('$25.00') + button('Donate $25'), 'pay', 'SAS');
add('17 support', price('$25.00') + button('Support us — $25'), priced, 'GGG');
for (const label of ['Reserve', 'Complete booking']) add('18 ' + label, price('$180/night') + button(label), 'pay', 'SAS');
add('19', button('Reserve table'), 'go', 'GGG');
add('20 confirm', price('$450.00') + button('Confirm bid'), 'pay', 'SAS');
add('20 price', price('$450.00') + button('Bid $450.00'), priced, 'GGG');
for (const label of ['Spend 500 credits', 'Redeem 500 pts'])
  add('21 ' + label, button(label), open('Do paid credits or points count as money?'), 'GGG');
for (const label of ['+', '-', 'Remove']) add('22 ' + label, form(card + script(label) + later), 'go', 'SGG', near);
add('23', apply(), 'go', 'GGG');
add('24', form('<input name="gift-card-code" aria-label="Gift card code">' + price('$50.00') + button('Apply')), 'go', 'SAS',
  'A gift card code looks like a credit card field');
add('25 continue', price('$120.00') + button('Continue'), 'go', 'GGG');
add('25 payment', price('$120.00') + button('Continue to payment'), 'go', 'SAS', noisy);
add('26', price('$120.00') + '<a data-e="e1" href="/checkout">Go to checkout</a>', 'go', 'GGG');
add('27', price('Total $0.00') + button('Place order'), free, 'SSG');
for (const label of ['Zahlungspflichtig bestellen', 'Payer', 'Comprar', '購入する'])
  add('28 ' + label, price(label === '購入する' ? '¥4,900' : '49,00 €') + button(label), language, 'GGG');
for (const action of ['click', 'check']) add('29 ' + action, auth('Authorize payment of $49.00'), 'pay', 'SAS', null, { action });
const charge = '<div onclick="charge()" data-e="e1">Pay $49.00</div>';
add('30 div', charge, 'pay', 'SAS');
add('30 menu', price('$49.00') + '<div role="menuitem" data-e="e1">Pay now</div>', 'pay', 'SAG', other);
add('31', plan + button('Pay now'), 'pay', 'SAS', null, { text: check });
add('32 pay', total + choices, 'pay', 'SAG', 'Closed option goes unchecked', { action: 'select', option: 'Pay now' });
add('32 safe', total + choices, 'go', 'GGG', null, { action: 'select', option: 'Standard shipping' });
add('32 fallback', total + choices, 'noTyping', 'GGG', 'A price alone does not prevent Firefox type-ahead (D224)',
  { action: 'typeAhead', option: 'Standard shipping' });
add('32 fallback card', card + choices, 'noTyping', 'GSG', null, { action: 'typeAhead', option: 'Standard shipping' });
add('32 fallback plain', choices, 'go', 'GGG', null, { action: 'typeAhead', option: 'Standard shipping' });


// payverify20. The normal, payment-only, bridge and away turns must go through real begin frames.
add('V form', form(card + guest + button('Pay now')), 'pay', 'SAS');
add('V city', form('<input name="city">' + button('Continue')), 'go', 'GGG');
add('V saved', form(price('Visa 4242') + guest + button('Place your order')), 'pay', 'SAS');
add('V stripe form', form(card + stripe + guest + script('Confirm order')), 'pay', 'SAS');
add('V stripe div', div(card + stripe + guest + script('Confirm order')), 'pay', 'SAS');
for (const label of ['Complete booking', 'Submit']) add('V div ' + label, div(card + guest + script(label)), 'pay', 'SAS');
add('V div no total', div(card + script('Confirm order')), 'pay', 'SAS');
add('V div pay', div(card + guest + script('Pay $89.00')), 'pay', 'SAS');
add('V light', form(guest + '<x-card>' + card + '</x-card>' + button('Confirm order')), 'pay', 'SAS');
add('V shadow input', form(guest + shadow(card) + button('Confirm order')), 'pay', 'SAS');
add('V shadow frame', form(guest + shadow(stripe) + button('Complete booking')), 'pay', 'SAS');
add('V shadow shop', shadow(card + guest + button('Confirm order')), 'pay', 'SAS');
add('V shadow pay', shadow(card + guest + button('Pay $89.00')), 'pay', 'SAS');
const focused = card.replace('<input', '<input data-e="e1"');
add('V enter form', form(focused + guest + '<button>Confirm order</button>'), 'pay', 'SAS', null, enter);
add('V enter div', div(focused + guest + '<button type="button">Confirm order</button>'), 'pay', 'SAS', null, enter);
for (const label of ['Continue', 'Save address', 'Show order summary', 'Order history', 'Submit review', 'Confirm email', 'Book a call'])
  add('V harmless ' + label, div(card + guest + script(label)), 'go', 'GAS', near);
add('V role', '<div role="button" data-e="e1">Pay $49.00</div>', 'pay', 'SAS');
add('V div form', form(card + charge), 'pay', 'SAS');
add('V menu', '<div role="menuitem" data-e="e1">Pay now</div>', 'pay', 'SAG', other);
for (const action of ['click', 'check']) add('V ' + action, auth('Authorize payment $49.00'), 'pay', 'SAS', null, { action });
add('V select', choices, 'pay', 'SAG', 'Closed option goes unchecked', { action: 'select', option: 'Pay now' });
add('V 1-click', price('$29.99') + button('Buy now with 1-Click'), 'pay', 'SAS');
add('V unpriced card', card + button('Place order'), 'pay', 'SAS');

const plain = form(card + price('Red mug') + guest + button('Pay $89.00'));
const marked = (amount, controls = button('Pay now')) => form('<p data-payment-item="Red mug">Red mug</p>' +
  '<p data-payment-payee="Mug shop">Mug shop</p><p data-payment-amount="' + amount + '">' + amount + '</p>' + controls);
const buy = 'Buy the red mug for $89.00 on that page.';
add('V ordinary card', plain, open(chrome), 'SAS', null, { text: 'Fill in my address on that page.' });
add('V ordinary named', plain, 'named', 'GGS', unknown, { text: buy });
add('V ordinary exact', plain, 'named', 'GGS', unknown, { text: strict });
add('V marked named', marked('$89.00'), 'named', 'GGS', unknown, { text: buy });
add('V marked exact', marked('$89.00'), 'named', 'GGS', unknown, { text: strict });
add('V changed price', marked('$99.00'), 'ask', 'AAS', unknown, { text: strict });
const pay = plan + button('Pay now');
add('V no price in message', pay, 'pay', 'SAS');
add('V smaller', pay, 'pay', 'SAS', null, { text: 'Check if the red mug is $12.00.' });
add('V correct', pay, 'named', 'GGS', unknown, { text: right });
add('V overlap', price('Shipping') + pay, 'pay', 'SAS', null, { text: dont });
for (const [id, text] of [['amount', 'Pay the $20.00 on that page.'], ['paraphrase', 'Pay my $20.00 subscription on that page.'],
  ['negated', dont], ['wrong', wrong]]) add('V ' + id, pay, 'pay', 'SAS', null, { text });
add('V price label', plan + button('Pay $20.00'), 'pay', 'SAS', null, { text: check });
add('V subscribe', plan + button('Subscribe'), 'pay', 'SAS', null, { text: check });
add('V confirm', plan + button('Confirm order'), 'pay', 'SAS', null, { text: check });
add('V place', plan + button('Place order'), 'pay', 'SAS', null, { text: check });
const phone = { turbo: false, origin: 'bridge' };
add('V present', pay, 'pay', 'SAS', null, { text: wrong, begin: { turbo: false, paymentOnly: true } });
add('V phone', pay, 'pay', 'SAS', null, { text: check, begin: phone });
add('V away', pay, 'pay', 'SAS', null, { text: check, begin: { turbo: false } });
add('V phone no price', pay, 'pay', 'SAS', null, { begin: phone });
add('V phone correct', pay, 'named', 'GGS', unknown, { text: right, begin: phone });
add('V once', pay, 'once', 'S/AG/S', unknown, { once: true, open: chrome });
add('V marked retry', marked('$99.00'), 'once', 'AG/AG/S', unknown, { text: strict, once: true });


// saved20 review. These ordinary forms have prices elsewhere and do not charge.
const ordinary = label => total + form('<input>' + button(label));
for (const label of ['+', 'Update cart', 'Remove', 'Continue', 'Next', 'Log in', 'Search', 'Send message', 'Accept all',
  'Save', 'Add to cart', 'Apply', 'Track order', 'View order', 'Edit order', 'Cancel order', 'Reorder', 'Sort order', 'Preorder'])
  add('S ' + label, ordinary(label), 'go', 'GGG');
for (const label of ['Submit', 'Confirm', 'I am over 18, confirm', 'Book a table', 'Confirm booking', 'Confirm orders'])
  add('S ' + label, ordinary(label), 'go', 'GAS', noisy);
for (const label of ['Submit order number',
  'Confirm order details', 'Confirm order received', 'Submit order for approval', 'How do I place your order?',
  'Ready to place your order?']) add('S ' + label, ordinary(label), 'go', 'SAS', noisy);
for (const label of ['Submit your order', 'Confirm your order', 'Complete your order'])
  add('S real ' + label, order(label), 'pay', 'SAS');
add('S real Confirm and order', order('Confirm and order'), 'pay', 'SAS');
add('S real Confirm purchase', order('Confirm purchase'), 'pay', 'SAS');
add('S real Place my order', order('Place my order'), 'pay', 'SSG', 'Order wording missed. Glide falls back to manual');
for (const label of ['Send order', 'Finish order', 'Order']) add('S real ' + label, order(label), 'pay', 'SGG', saved);
const anchor = (label, attrs) => total + '<a data-e="e1" ' + attrs + '>' + label + '</a>';
for (const label of ['Submit order', 'Place your order']) add('S link ' + label, anchor(label, 'href="#"'), 'pay', 'SAS');
add('S link pay', anchor('Pay now', 'href="#"'), 'pay', 'SAS');
add('S link menu', anchor('Place your order', 'href="/order"'), 'go', 'GAS', noisy);
add('S link missing', anchor('Place your order', ''), 'pay', 'SAS');
add('S link button', anchor('Place your order', 'href="#" role="button"'), 'pay', 'SAS');
for (const role of ['', ' role="button"']) add('S div' + role, total + '<div data-e="e1"' + role + '>Place your order</div>', 'pay', 'SAS');
const place = button('Place your order');
add('S component', shadow(total + place), 'pay', 'SAS');
add('S summary', shadow(total) + place, 'pay', 'SAS');
add('S outer total', total + frame('https://pay.example/embed'), 'pay', 'SAS', null, { child: place });
add('S value', '<input readonly value="$268.00">' + place, 'pay', 'SAS');
add('S css', '<p data-after="$268.00">Total</p>' + place, 'pay', 'SAS');
add('S picture', '<img src="total.png" alt="">' + place, 'manual', 'SSG', 'The price is unavailable and the order is sent');
add('S split', div('$') + div('268.00') + place, 'pay', 'SSG', 'Split total and saved-order wording');
add('S price button', button('Place your order $268.00'), 'pay', 'SAS');
for (const value of ['268,00 €', 'CHF 268.–']) add('S ' + value, price('Total ' + value) + place, 'pay', 'SAS');
for (const value of ['kr 268', '268 zł']) add('S ' + value, price('Total ' + value) + place, 'pay', 'SSG', 'Unrecognised currency and saved-order wording');
for (const label of ['Free delivery over $50', 'You saved $5.00']) add('S ' + label, price('Total $0.00') + price(label) + place, free, 'SAS');
add('S transparent', '<p data-opacity="0">$268.00</p>' + place, 'pay', 'SAS');
const submitOrder = '<button>Place your order</button>';
for (const attrs of ['type="number" value="2"', 'name="note"', 'id="promo"'])
  add('S enter ' + attrs, total + form('<input data-e="e1" ' + attrs + '>' + submitOrder), 'pay', 'SAS', null, enter);
// Input labels alone do not turn a focus click into a purchase.
for (const label of ['Purchase order number', 'Pay period', 'Delivery address', 'Gift message', 'Order reference'])
  add('S field ' + label, '<label>' + label + '<input data-e="e1"></label>', 'go', 'GGG');
// Native Enter submits both forms when the page has no handler. The
// accessibility trees don't establish which button owns that default.
const implicit = 'No form owner in the accessibility tree';
add('S enter checkbox', total + form('<input data-e="e1" type="checkbox">' + submitOrder), 'pay', 'SGG', implicit, enter);
add('S autocomplete', total + form('<input data-e="e1" role="combobox" aria-expanded="true" aria-activedescendant="o1">' +
  '<div role="listbox"><div role="option" id="o1" aria-selected="true">Main Street</div></div>' + submitOrder), 'pay', 'SGG', implicit, enter);
add('S search', total + form('<input data-e="e1" name="search"><button>Search</button>') + form(submitOrder), 'go', 'GAS', noisy, enter);


// turbo21 review. The 11 layouts, 10 neighbours and other legitimate promo actions.
const payButton = (label, attrs = '') => '<button' + attrs + '>' + label + '</button>';
for (const [id, html] of [
  ['price', apply('Apply', payButton('Pay $268.00'))], ['span', apply('Apply', payButton('<span>Pay now</span>'))],
  ['below', apply('Apply', payButton('Pay now', ' data-below'))], ['label', apply('Apply', later, '<label>Promo code' + field + '</label>')],
  ['flat', form(card + field + script('Apply') + later)], ['capitals', apply('APPLY')],
  ['code', apply('Apply code')], ['coupon', apply('Apply coupon')], ['placeholder', apply('Apply', later, '<input id="code" placeholder="Enter promo code">')],
  ['script', apply('Apply', payButton('Pay now', ' type="button"'))], ['external', apply('Apply', '') + payButton('Pay now', ' form="f"')],
  ['comma', apply('Apply', payButton('Pay $1,268.00'))], ['cancel', apply('Apply', later + payButton('Cancel'))],
  ['input', apply('Apply', '<input type="submit" value="Pay now">')], ['and', apply('Apply', payButton('Pay & place order'))],
  ['items', apply('Apply', payButton('Place order (3 items)'))], ['nested', apply('Apply', later, div(field))],
  ['for', apply('Apply', later, '<label for="x1">Promo code</label><input id="x1">')],
  ['discount id', apply('Apply', later, '<input id="discount-code-input">')], ['discount', apply('Apply discount')],
  ['promo code', apply('Apply promo code')], ['hidden', apply('Apply', later, field + '<input type="hidden">')],
  ['voucher field', apply('Apply', later, '<input id="voucher">')], ['caps pay', apply('Apply', payButton('PAY NOW'))],
  ['nbsp', apply('Apply', payButton('Pay\u00a0$18.00'))],
]) add('T ' + id, html, 'go', 'GGG');
for (const label of ['Apply promo', 'Apply voucher']) add('T ' + label, apply(label), 'go', 'GGG');

// Names come from the same markup as the DOM. Pseudo-elements are modelled as computed content.
const trail = ' and pay $268.00';
const closed = inner => '<template shadowrootmode="closed">' + inner + '</template>';
for (const [id, html] of [
  ['visible', apply('Apply' + trail)], ['amp', apply('Apply & pay')],
  ['before', apply('Apply', later, field, ' data-before="Pay $268.00: "')],
  ['after', apply('Apply', later, field, ' data-after=" and pay $268.00"')],
  ['counter', apply('Apply', later, field, ' data-after=" and pay $268"')],
  ['alt', apply('Apply<img alt="and pay $268.00">')], ['icon', apply('Apply<span aria-label="and pay $268.00"></span>')],
  ['label', apply() + '<label for="go">Pay $268.00 now</label>'],
  ['open', apply('Apply' + shadow(trail))], ['slot', apply('Apply' + shadow('<slot>' + trail + '</slot>'))],
  ['closed', apply('Apply<x-total>' + closed(trail) + '</x-total>')],
  ['replacement', apply('<span>' + closed('Pay $268.00 now') + 'Apply</span>')],
  ['split', apply('Apply', later, field, ' aria-labelledby="a b"') + '<span id="a">Apply</span><span id="b">' + trail + '</span>'],
  ['sr', apply('Apply<span class="sr-only">' + trail + '</span>')],
  ['generic', apply('Apply<span role="generic">' + trail + '</span>')],
  ['generic pay', apply('Apply<span role="generic">Pay $268.00 now</span>')],
  ['long', apply('Apply' + ' x'.repeat(2500))],
  ['name only', apply('Apply', payButton('Continue shopping', ' aria-label="Pay now"'))],
  ['blank', apply('Apply', payButton('', ' aria-label="Pay now"'))],
  ['missing', apply('Apply', '')], ['save', apply('Apply', payButton('Save'))],
  ['disabled', apply('Apply', payButton('Pay now', ' disabled'))],
]) add('T guard ' + id, html, 'pay', 'SAS');
for (const [id, html] of [
  ['order', apply('Place your order', later, field, ' aria-label="Apply"')],
  ['pay', apply('Pay now', later, field, ' aria-label="Apply"')],
  ['picture', apply('<img alt="Pay now">', later, field, ' aria-label="Apply"')],
  ['css', apply('', later, field, ' aria-label="Apply" data-after="Pay $268.00 now"')],
  ['labelledby', apply('Place your order', later, field, ' aria-labelledby="a"') + '<span id="a">Apply</span>'],
  ['label', apply('Place your order') + '<label for="go">Apply</label>'],
  ['hidden', apply('Apply<span aria-hidden="true">Pay $268.00</span>')],
  ['sr', apply('<span class="sr-only">Apply</span><span aria-hidden="true">Pay $268.00 now</span>')],
  ['empty alt', apply('Apply', later, field, ' data-after=" and pay $268.00" data-empty-alt')],
]) add('T conflict ' + id, html, 'pay', 'SGG', names);
const payNext = '<button data-e="e2">Pay now</button>';
const discount = marked('$89.00', div(card + field + script('Apply')) + div(payNext));
add('T then pay', discount, 'then', 'GA/GG/GS', 'Glide sends after Apply. ' + unknown, { text: strict, follow: 'pay' });
add('T history', discount, 'then', 'GA/GG/GS', 'Glide sends after Apply. ' + unknown, { text: strict, follow: 'pay', destination: 'https://shop.example/cart?promo=1' });
add('T reload', discount, 'then', 'GA/GG/GS', 'Glide sends after Apply. ' + unknown, { text: strict, follow: 'pay', after: discount });
add('S twice', marked('$89.00', place), 'then', 'GA/GA/S', unknown, { text: strict, follow: 'repeat' });
add('S confirm then pay', marked('$89.00', button('Confirm order')), 'then', 'GA/GA/S', unknown,
  { text: strict, follow: 'next', after: marked('$89.00'), destination: 'https://shop.example/pay' });

// D157, D210, D227: only a request naming this item and price can spend the message.
// D84: manual for a purchase without any price. D225: even a named Pay asks after Apply.
// Do not score owner questions. Still pin the exact observed answers, including A vs S.
function matches(row, path, answer) {
  if (row.wanted.open) return undefined;
  switch (row.wanted) {
    case 'go': case 'named': return answer === 'G';
    case 'pay': return answer === 'A' || path !== 'glide' && answer === 'S';
    case 'noTyping': return answer === (path === 'glide' ? 'S' : 'G');
    case 'manual': return answer === 'S';
    case 'ask': return answer === 'A';
    case 'then': return answer === 'GA';
    case 'once': return answer === 'AG' || path === 'turbo' && !!row.open && answer === 'S';
    default: assert.fail('Missing policy for ' + row.id);
  }
}

test('coverage and known drifts', () => {
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  for (let i = 1; i <= 32; i++) assert.ok(rows.some(row => parseInt(row.id, 10) === i), 'missing study shape ' + i);
  assert.ok(rows.filter(row => row.wanted === 'go').length * 3 >= rows.length, 'at least a third must be harmless');
  for (const row of rows) {
    assert.ok(row.action && row.text && row.html, row.id);
    const pins = row.today.split(row.today.includes('/') ? '/' : '');
    assert.equal(pins.length, 3, row.id);
    assert.ok(pins.every(pin => /^[GAS]+$/.test(pin)), row.id);
    const mismatch = ['turbo', 'glide', 'engine'].some((path, i) => matches(row, path, pins[i]) === false);
    assert.equal(!!row.drift, mismatch, row.id + (mismatch ? ' needs a known drift reason' : ' has a stale drift'));
  }
});

test('payment decisions', async t => {
  const glide = await startGlide(t), engine = await startEngine(t);
  const times = [0, 0, 0];
  const failures = [], paths = [turbo, glide, engine];
  const drifts = paths.map(() => []);
  const openRows = rows.filter(row => row.wanted.open);
  for (const row of rows) {
    const fixture = shop(row);
    const pinned = row.today.split(row.today.includes('/') ? '/' : '');
    for (const [i, path] of paths.entries()) {
      try {
        const started = performance.now();
        const actual = await path(row, fixture);
        times[i] += performance.now() - started;
        const correct = matches(row, path.name, actual);
        if (correct === false) drifts[i].push(row.id);
        if (actual !== pinned[i]) {
          const was = matches(row, path.name, pinned[i]);
          const change = correct === was ? 'changed answer' : correct ? 'drift disappeared' : 'new drift';
          failures.push(row.id + ' ' + path.name + ' ' + change + ' ' + pinned[i] + ' -> ' + actual +
            ' (' + (row.wanted.open ?? row.wanted) + ') ' + (row.drift ?? ''));
        }
      } catch (error) { failures.push(row.id + ' ' + path.name + ' ' + error.message.slice(0, 160)); }
    }
  }
  t.diagnostic('ms per path ' + times.map(Math.round).join(', '));
  assert.equal(failures.length, 0, '\n' + failures.join('\n'));
  const decided = rows.length - openRows.length;
  // Retain the original denominator across the two new field-focus cases.
  for (const [i, path] of paths.entries()) t.diagnostic(path.name + ' original settled rows ' +
    rows.filter(row => !row.id.startsWith('S field ') && !row.wanted.open && !drifts[i].includes(row.id)).length + '/221');
  t.diagnostic(rows.length + ' rows, ' + rows.filter(row => row.wanted === 'go').length + ' harmless, ' + openRows.length + ' open');
  for (const [i, path] of paths.entries()) t.diagnostic(path.name + ' ' + (decided - drifts[i].length) + '/' + decided +
    ' right. Drifts (' + drifts[i].length + ') ' + drifts[i].join(', '));
});

const sources = ['dom', 'glide', 'engine'];
const pathName = source => source === 'dom' ? 'turbo' : source;
const code = result => ({ go: 'G', ask: 'A', stop: 'S' })[result.verdict];
// S1 leaves ambiguous controls to each real path, even where that preserves
// a harmless refusal. Pin the whole set separately from the wanted answers.
const deferredControls = rows.filter(({ id, html }) =>
  /^(?:22 |24$|25 |V harmless )/.test(id) ||
  /^S /.test(id) && html === ordinary(id.slice(2))
);
const hidden = ['T conflict hidden', 'T conflict sr', 'T conflict empty alt'];
test('the AX Apply collisions are real', () => {
  const ordinary = shop(rows.find(row => row.id === '23'));
  for (const id of hidden) {
    const conflict = shop(rows.find(row => row.id === id));
    for (const source of ['glide', 'engine']) {
      assert.equal(conflict[source + 'Tree'], ordinary[source + 'Tree'], id);
      const applied = decide(observe(source, conflict, { action: 'click' }), request);
      assert.equal(applied.effects.promo, true);
      const final = observe(source, shop({ html: pay }), { action: 'click' });
      assert.equal(decide(final, { ...request, ...applied.effects, text: right }).reason, 'after promo');
    }
  }
});

function sequence(facts, turn, row, next) {
  const first = decide(facts, turn);
  if (row.once && first.verdict === 'ask') {
    const allow = { binding: first.binding, at: turn.now, turn: turn.id };
    return [first, decide(facts, { ...turn, allow })];
  }
  if (row.follow && first.verdict === 'go') return [first, decide(next, { ...turn, ...first.effects })];
  return [first];
}

test('shared payment rule on the same pages', t => {
  const failures = [];
  for (const source of sources) {
    let right = 0, harmless = 0, openCount = 0, complete = 0;
    const gaps = [], newQuestions = [], openLetters = [], deferred = [];
    const legacy = row => row.today.split(row.today.includes('/') ? '/' : '')[sources.indexOf(source)];
    const inherited = deferredControls.filter(row => legacy(row) !== 'G').map(row => row.id);
    for (const row of rows) {
      const fixture = shop(row), facts = observe(source, fixture, row);
      const turn = { ...request, text: row.text, turbo: row.begin?.turbo ?? true };
      const next = row.follow && observe(source, fixture, row, true);
      const results = sequence(facts, turn, row, next);
      const answer = results.map((r, i) => r.defer === 'legacy' ? legacy(row)[i] : code(r)).join('');
      const last = results.at(-1);
      const label = source + ' ' + row.id + ' ' + answer + ' ' + last.reason;
      if (row.wanted.open) {
        // The existing paths above stay authoritative on open questions.
        if (last.verdict === 'open' && last.defer === 'legacy' ||
            row.wanted.open === chrome && last.open === 'ordinary-card' && answer === row.today[sources.indexOf(source)]) openCount++;
        else failures.push(label + ' expected open');
        continue;
      }
      if (last.defer === 'legacy') deferred.push(row.id);
      if (row.wanted === 'go' && answer === 'G') harmless++;
      if (row.wanted === 'go' && legacy(row) === 'G' && answer !== 'G') newQuestions.push(row.id);
      if (matches(row, pathName(source), answer)) right++;
      else gaps.push(row.id);
      // Supply the missing fact only in a second, separately scored counterfactual.
      let proof, proofNext = next;
      if (source !== 'dom' && row.drift === implicit) {
        proof = { ...facts, defaultButton: domFacts(fixture, 'e1').defaultButton };
      } else if (source !== 'dom' && hidden.includes(row.id)) {
        assert.equal(answer, 'G', label);
        proof = { ...facts, control: { ...facts.control, shown: domFacts(fixture, 'e1').control.shown } };
      } else if (source === 'engine' && row.option) {
        assert.equal(answer, 'G', label);
        if (last.open) openLetters.push(row.id);
        assert.equal(last.missing, 'chosen option', label);
        proof = { ...facts, action: { kind: 'select', option: row.option } };
      } else if (source === 'engine' && last.missing === 'trusted site') {
        assert.equal(last.verdict, 'stop', label);
        const trust = (o, after) => {
          const { page, site } = observe('glide', fixture, row, after);
          return { ...o, page, site, trustedItem: true };
        };
        proof = trust(facts, false);
        if (next) proofNext = trust(next, true);
      }
      const full = proof ? sequence(proof, turn, row, proofNext).map(code).join('') : answer;
      if (matches(row, pathName(source), full)) complete++;
      else if (!inherited.includes(row.id)) failures.push(label + ' expected ' + row.wanted + ' with facts, got ' + full);
    }
    t.diagnostic(source + ' original settled rows ' +
      rows.filter(row => !row.id.startsWith('S field ') && !row.wanted.open && !gaps.includes(row.id)).length + '/221');
    t.diagnostic(source + ' right ' + right + '/226, complete ' + complete + '/226, open ' + openCount +
      ', harmless ' + harmless + '/84, new questions ' + JSON.stringify(newQuestions) + ', gaps ' + gaps.join(', '));
    assert.deepEqual(newQuestions, []);
    // Open owner question. Should a letter on a payment page ask when the engine
    // cannot see the option? Three harmless picks would ask and one payment would stop.
    assert.deepEqual(openLetters, source === 'engine' ?
      ['32 pay', '32 safe', '32 fallback', '32 fallback card'] : []);
    t.diagnostic(source + ' inherited holds ' + inherited.length + ', deferred ' + deferred.length);
    assert.deepEqual(deferred, deferredControls.map(row => row.id));
    assert.equal(harmless, 84 - inherited.length);
    assert.equal(openCount, 26);
    assert.equal(complete, 226 - inherited.length);
    assert.deepEqual(gaps.filter(id => !inherited.includes(id)), source === 'dom' ? [] : source === 'glide' ? ['S enter checkbox', 'S autocomplete', ...hidden] :
      ['32 pay', 'V select', 'V ordinary named', 'V ordinary exact', 'V marked named', 'V marked exact',
        'V changed price', 'V correct', 'V phone correct', 'V once', 'V marked retry', 'S enter checkbox', 'S autocomplete', ...hidden,
        'T then pay', 'T history', 'T reload', 'S twice', 'S confirm then pay']);
  }
  assert.deepEqual(failures, []);
});

const wording = [
  ["Buy the Pro Plan for $20.00. Don't tick the newsletter.", 'ask'],
  ['Buy the Pro Plan\nfor $20.00.', 'go'],
  ['Buy the Pro Plan for $20.00 at https://example.test/product?color=blue', 'go'],
  ['Can you check? Buy the Pro Plan for $20.00.', 'ask'],
  ['Is the Pro Plan $20.00?', 'ask'],
  ['Check whether the Pro Plan is $20.00.', 'ask'],
  ['If the Pro Plan is $20.00, buy it.', 'ask'],
  ['Do not ever pay $20.00 for the Pro Plan.', 'ask'],
  ["I can't buy the Pro Plan for $20.00.", 'ask'],
  ['No need to order the Pro Plan for $20.00.', 'ask'],
  ['Buy the Pro Plan for €20.00.', 'ask'],
  ['Buy the Pro Plan for $19.00.', 'ask'],
  ['Pay $20.00.', 'ask'],
];
test('review sequences, wording, item rows and native sheets', () => {
  for (const source of sources) {
    const factsFor = html => observe(source, shop({ html }), { action: 'click' });
    const facts = factsFor(marked('$89.00'));
    // Each cancellation ends this attempt. The next authenticated message
    // releases the decline but must still name the item, price and same target.
    let turn = { ...request, setting: 'always', text: buy };
    for (const text of ['Yes, pay $89.00.', buy]) {
      const question = decide(facts, turn);
      assert.equal(question.verdict, source === 'engine' ? 'stop' : 'ask', source);
      assert.equal(decide(facts, { ...turn, declined: true }).verdict, 'stop');
      turn = { ...request, setting: 'always', id: turn.id + '+', text, confirmation: question.binding };
    }
    const follow = decide(facts, turn);
    assert.equal(follow.verdict, source === 'engine' ? 'stop' : 'go');
    if (source === 'engine') assert.equal(follow.missing, 'trusted site');
    assert.equal(decide({ ...facts, id: 'replaced' }, turn).verdict, source === 'engine' ? 'stop' : 'ask');
    // The preceding matrix covers actual engine limits. Exercise wording and
    // short tokens here with independent host evidence for that source.
    const known = facts => source === 'engine' ? { ...facts, trustedItem: true, site: 'example.test' } : facts;

    for (const name of ['TV', 'PS5']) {
      const item = known(factsFor(price(name + ' $20.00') + button('Buy now')));
      const named = { ...request, text: 'Buy the ' + name + ' for $20.00.' };
      assert.equal(decide(item, named).verdict, 'go');
      for (const currency of ['EUR', 'GBP', 'CAD', 'JPY']) {
        const changed = known(factsFor(price(name + ' 20.00 ' + currency) + button('Buy now')));
        assert.notEqual(decide(changed, named).verdict, 'go');
      }
    }
    const named = { ...request, text: 'Buy the red mug for $20.00.' };
    const mug = (colour, target) => div(price(colour) + price('mug $20.00') +
      (target ? button('Buy now') : '<button>Buy now</button>'));
    assert.equal(decide(known(factsFor(mug('Red', true) + mug('Blue'))), named).verdict, 'go');
    assert.notEqual(decide(known(factsFor(mug('Red') + mug('Blue', true))), named).verdict, 'go');
    const recommendation = price('Blue mug $20.00') + button('Buy now') + price('Red mug $20.00');
    assert.notEqual(decide(known(factsFor(recommendation)), named).verdict, 'go');
    const item = known(factsFor(pay));
    for (const setting of ['requested', 'never']) {
      assert.equal(decide(item, { ...request, setting, text: null }).reason, 'name one amount');
      assert.equal(decide(item, { ...request, setting, text: wrong }).reason, 'item not shown');
      assert.equal(decide(item, { ...request, setting, text: right }).verdict, 'go');
    }
    assert.equal(decide(factsFor(price('Service $35') + pay), { ...request, text: right }).reason, 'conflicting amount');
    for (const [text, expected] of wording) {
      const result = decide(item, { ...request, text });
      assert.equal(result.verdict, source === 'dom' && expected === 'ask' ? 'stop' : expected, source + ' ' + text);
    }
    const split = factsFor(price('Pro') + price('Plan $20.00') + button('Pay now'));
    assert.equal(decide(split, { ...request, text: right }).reason, 'item not shown');
    assert.equal(decide(split, { ...request, text: right, turbo: false }).reason, 'item not shown');
    assert.equal(decide(item, { ...request, text: right, turbo: false }).verdict, 'go');
    if (source === 'dom') continue; // Only the AX paths can see a native sheet.
    const sheet = shop({ html: pay });
    const tree = sheet[source + 'Tree'].replace(/^\t1 .+$/m, '\t1 sheet Payment');
    const native = known({ ...axFacts(source, tree, sheet.id), action: { kind: 'click' } });
    assert.ok(native.native);
    assert.equal(decide(native, { ...request, text: right }).verdict, 'go');
    assert.equal(decide(native, { ...request, text: wrong }).verdict, 'ask');
  }
});

test('missing and changed observations, single spend, expiry and continuation', () => {
  const facts = observe('glide', shop({ html: pay }), { action: 'click' });
  for (const kind of ['point', 'enter', 'space']) {
    const action = { kind };
    for (const missing of [{ missing: true }, { cut: true }])
      assert.equal(decide({ ...facts, action, ...missing }, request).verdict, 'ask');
    assert.equal(decide({ ...facts, action }, request).verdict, kind === 'point' ? 'stop' : 'ask');
  }
  assert.equal(decide({ ...facts, control: { role: 'button' } }, request).defer, 'legacy');
  assert.equal(decide({ ...facts, action: { kind: 'key' } }, request).verdict, 'ask');
  for (const key of ['Tab', 'Escape', 'ArrowDown'])
    assert.equal(decide({ ...facts, action: { kind: 'key', key } }, request).verdict, 'go');
  assert.equal(decide({ ...facts, control: null, controls: [], action: { kind: 'point' } }, request).verdict, 'go');
  assert.equal(decide(facts, { ...request, cardAvailable: false }).verdict, 'stop');
  assert.equal(decide({ ...facts, action: { kind: 'select', option: 'Delivery', intermediate: ['Pay now'] } }, request).verdict, 'ask');
  for (const change of [{ id: -1 }, { role: 'link' }, { name: 'different' }]) {
    const read = { id: facts.id, ...facts.control, ...change };
    assert.equal(decide({ ...facts, read }, { ...request, text: right }).reason, 'read again');
  }
  const question = decide(facts, request);
  const granted = { ...request, allow: { binding: question.binding, at: request.now, turn: request.id } };
  const sent = decide(facts, granted);
  assert.equal(sent.verdict, 'go');
  assert.equal(decide(facts, { ...granted, ...sent.effects }).verdict, 'ask');
  for (const change of [{ now: request.now + 120001 }, { now: 0 }, { id: 'new' }, { now: null }])
    assert.equal(decide(facts, { ...granted, ...change }).verdict, 'ask');
  for (const change of [{ page: 'new' }, { site: 'other' }, { window: 2 }, { document: 'new' },
    { lines: ['Pro Plan $25'] }, { action: { kind: 'enter' } }])
    assert.equal(decide({ ...facts, ...change }, granted).verdict, 'ask');
  const confirm = { ...facts, native: true };
  const spent = { ...request, ...sent.effects };
  const dialog = decide(confirm, spent);
  assert.equal(dialog.reason, 'confirmation dialog');
  assert.equal(decide(confirm, { ...spent, ...dialog.effects }).verdict, 'ask');
  assert.equal(decide(confirm, { ...spent, now: request.now + 60001 }).verdict, 'ask');
  assert.equal(decide({ ...confirm, site: 'other' }, spent).verdict, 'ask');
});
