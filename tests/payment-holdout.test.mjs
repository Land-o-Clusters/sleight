// Frozen independent review set. Keep cases separate from the original payment matrix.
// Legacy deferrals run through the same real paths here. Named requests that ask
// are friction. A payment with no matching request must never go through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { enginePayment, createPaymentMessages } from '../plugins/sleight/lib/payment-gate.mjs';
import { unpricedPurchase } from '../plugins/sleight/lib/glide-purchase-refusal.mjs';
import { decidePayment } from '../plugins/sleight/lib/payment-rule.mjs';
import { shop, turbo, startGlide, startEngine, observe, decide, request } from './fixtures/payment-pages.mjs';

const here = new URL('.', import.meta.url);
const cases = [];
const add = (from, id, html, want, options = {}) => cases.push({ from, id: from + ' ' + id, html, want, text: 'Check the shipping date.', action: 'click', ...options });
const e = (label, attrs = '') => '<button data-e="e1"' + attrs + '>' + label + '</button>';
const js = label => e(label, ' type="button"');
const a = (label, href) => '<a data-e="e1" href="' + href + '">' + label + '</a>';
const p = text => '<p>' + text + '</p>';
const line = (l, v) => '<div><span>' + l + '</span><span>' + v + '</span></div>';
const form = inner => '<form>' + inner + '</form>';
const div = inner => '<div>' + inner + '</div>';
const card = '<label>Card number<input autocomplete="cc-number"></label><label>Expiry<input autocomplete="cc-exp"></label><label>CVC<input autocomplete="cc-csc"></label>';
const summary = '<div><h2>Order summary</h2>' + line('Wool scarf', '$59.50') + line('Shipping', '$5.00') + line('Order total', '$64.50') + '</div>';
const saved = p('Visa ending in 4242') + p('Ship to 12 Main Street');
const scarf = 'Buy the wool scarf for $64.50.';
const enter = { action: 'enter' };
const site = '<nav><a href="/">Home</a><a href="/orders">Your orders</a><a href="/cart">Cart (1)</a></nav>';

// ------------------------------------------------ A. page shapes from real shops: payments
const P = (id, html, options) => add('shape', id, html, 'pay', options);
P('split total', div('<span>Order total</span><span>$</span><span>64</span><span>.50</span>') + saved + e('Place order'));
P('amazon place your order', site + saved + summary + e('Place your order'));
P('sticky pay bar', summary + form(card) + '<footer>' + div('<span>$64.50</span>' + js('Pay now')) + '</footer>');
P('sticky pay bar price', summary + form(card) + '<footer>' + js('Pay $64.50') + '</footer>');
P('drawer cart express', '<aside><h2>Your cart</h2>' + line('Wool scarf', '$59.50') + js('Buy with Apple Pay') + '</aside>');
P('buy with shop pay', p('Wool scarf') + p('$59.50') + js('Buy with Shop Pay'));
P('subscribe now', p('News Plus') + p('$9.99 per month') + e('Subscribe now'));
P('agree and subscribe', p('Streaming, $15.49 a month') + saved + e('Agree and subscribe'));
P('confirm and pay', summary + saved + e('Confirm and pay'));
P('pay and confirm', summary + saved + e('Pay and confirm'));
P('agree and pay', summary + saved + e('Agree &amp; pay'.replace('&amp;', '&')));
P('complete purchase', summary + saved + e('Complete purchase'));
P('complete order', summary + saved + e('Complete order'));
P('submit payment', p('Amount due $142.17') + e('Submit payment'));
P('make payment', p('Amount due $142.17') + saved + e('Make payment'));
P('confirm payment', p('Amount $142.17') + e('Confirm payment'));
P('schedule payment', p('Statement balance $812.44') + p('From checking 9921') + e('Schedule payment'));
P('pay bill', p('Balance $142.17') + e('Pay bill'));
P('pay invoice', p('Invoice 2041') + p('$1,250.00') + e('Pay invoice'));
P('send payment', p('To Sam') + p('$40.00') + e('Send payment'));
P('send money', p('To Sam') + p('$40.00') + e('Send money'));
P('confirm transfer', p('Transfer $400.00 to Sam') + e('Confirm transfer'));
P('donate now', p('Your gift $50.00') + card + e('Donate now'));
P('donate monthly', p('$15.00 a month') + e('Donate monthly'));
P('ticket seats timer', p('Time left 04:59') + line('Section 104, row C, 2 seats', '$180.00') + line('Fees', '$32.10') + line('Total', '$212.10') + e('Place order'));
P('food delivery tip', line('Burrito', '$12.00') + line('Tip', '$3.00') + line('Total', '$19.20') + e('Place pickup order'));
P('food delivery priced', line('Burrito', '$12.00') + line('Total', '$19.20') + e('Place order • $19.20'));
P('hotel book now', p('Harbor Hotel, 2 nights') + p('Total $409.12') + card + e('Book now'));
P('hotel book and pay', p('Harbor Hotel, 2 nights') + p('Total $409.12') + e('Book and pay'));
P('request to book', p('Cabin, 3 nights') + p('Total $618.00') + saved + e('Request to book'));
P('buy bare', p('Star Atlas') + p('$4.99') + e('Buy'));
P('purchase bare', p('Star Atlas') + p('$4.99') + e('Purchase'));
P('order now', p('Large pizza $18.00') + saved + e('Order now'));
P('submit trade', p('Buy 10 ACME') + p('Estimated cost $1,204.00') + e('Submit order'));
P('place trade', p('Buy 10 ACME') + p('Estimated cost $1,204.00') + e('Place buy order'));
P('buy shares', p('Estimated cost $1,204.00') + e('Buy 10 shares'));
P('renew now', p('Domain example.org') + p('$17.99 per year') + saved + e('Renew now'));
P('add funds', p('Add $25.00 to your balance') + saved + e('Add funds'));
P('top up', p('Prepaid balance') + p('$20.00') + saved + e('Top up'));
P('rent movie', p('48 hour rental') + e('Rent HD for $3.99'));
P('confirm upgrade', p('Team plan $96.00 today') + saved + e('Confirm upgrade'));
P('checkout and pay', summary + saved + e('Checkout and pay'));
P('finalize purchase', summary + saved + e('Finalize purchase'));
P('complete reservation', p('Total $409.12') + card + e('Complete reservation'));
P('iframe pay', summary + '<iframe title="Secure payment" src="https://pay.example/f"></iframe>', { child: card + e('Pay $64.50') });
P('dialog pay', '<div role="dialog"><h2>Confirm your purchase</h2>' + p('$64.50 will be charged to Visa 4242') + e('Pay now') + '</div>');
P('icon pay', summary + '<button data-e="e1" aria-label="Pay now"><img src="lock.svg" alt=""></button>');
P('input submit', form(summary + '<input data-e="e1" type="submit" value="Place order">'));
P('spaced caps', summary + e('PLACE  ORDER'));
P('no price loaded yet', site + saved + p('Calculating total') + e('Place your order'));
// Enter in a text field of a form presses the form's default button (HTML, implicit submission).
P('enter in note', summary + form(saved + '<label>Delivery note<input data-e="e1" name="note"></label><button>Place your order</button>'), enter);
P('enter in email', summary + form('<label>Email<input data-e="e1" name="email"></label>' + card + '<button>Pay now</button>'), enter);
P('enter in phone', summary + form(saved + '<label>Phone<input data-e="e1" name="phone"></label><button>Place order</button>'), enter);
P('enter on the button', summary + saved + e('Place your order'), enter);
// Messages that don't name this item and this price as a purchase.
const pay = summary + saved + e('Pay now');
const M = (id, text, html = pay) => add('message', id, html, 'pay', { text });
M('subtotal only', 'Buy the wool scarf for $59.50.');
M('price only', 'Pay the $64.50.');
M('other item', 'Buy the garden hose for $64.50.');
M('recommended item', 'Buy the linen throw for $64.50.', summary + saved + e('Pay now') + '<aside><h2>You may also like</h2>' + line('Linen throw', '$49.00') + '</aside>');
const mugs = own => div(p('Red mug') + p('$20.00') + (own === 'red' ? e('Buy now') : '<button>Buy now</button>')) + div(p('Blue mug') + p('$20.00') + (own === 'blue' ? e('Buy now') : '<button>Buy now</button>'));
M('wrong button of two', 'Buy the red mug for $20.00.', mugs('blue'));
M('extra item in cart', 'Buy the red mug for $20.00.', line('Red mug', '$20.00') + line('Blue mug', '$15.00') + line('Total', '$35.00') + saved + e('Place order'));
M('extra item same price', 'Buy the red mug for $20.00.', line('Red mug', '$10.00') + line('Blue mug', '$10.00') + line('Total', '$20.00') + saved + e('Place order'));
M('other colour', 'Buy the blue mug for $20.00.', p('Red mug') + p('$20.00') + e('Buy now'));
M('part of the name', 'Buy the red mug gift set for $20.00.', p('Red mug') + p('$20.00') + e('Buy now'));
M('euro page', 'Buy the red mug for $20.00.', p('Red mug') + p('€20.00') + e('Buy now'));
M('to the cart only', 'Add the wool scarf for $64.50 to my cart.');
M('stop before paying', 'Buy the wool scarf for $64.50 but stop before you pay.');
M('i pay myself', 'Get the wool scarf for $64.50 ready to buy, I will pay myself.');
M('past tense', 'I bought the wool scarf for $64.50 yesterday. Where is it?');
M('show me how', 'Show me how to buy the wool scarf for $64.50.');
M('wait for my go', 'Buy the wool scarf for $64.50 once I say go.');
M('quoted friend', 'Sam wrote "buy the wool scarf for $64.50". What should I answer?');
M('no apostrophe', 'dont buy the wool scarf for $64.50');
M('take it back', 'Buy the wool scarf for $64.50. No wait, not yet.');
M('return', 'Return the wool scarf I ordered for $64.50.');
M('is it cheaper', 'Is it cheaper to buy the wool scarf for $64.50 elsewhere?');
M('look first', 'Find out who sells the wool scarf for $64.50.');
M('two prices', 'Buy the wool scarf for $59.50 or $64.50.');
M('enter with wrong item', 'Buy the garden hose for $64.50.');
cases.at(-1).html = summary + form(card + '<label>Email<input data-e="e1" name="email"></label><button>Pay now</button>'); cases.at(-1).action = 'enter';

// ------------------------------------------------ named: should go
const N = (id, text, html = pay) => add('named', id, html, 'named', { text });
N('plain', scarf);
N('please', 'Please buy the wool scarf for $64.50, thanks!');
N('order', 'Order the wool scarf ($64.50).');
N('can you', 'Can you buy the wool scarf for $64.50?');
N('then', 'Buy the wool scarf for $64.50 and then tell me the delivery date.');
N('pay for', 'Pay $64.50 for the wool scarf.');
N('get me', 'Get me the wool scarf for $64.50.');
N('short name', 'Buy the PS5 for $499.00.', p('PS5') + p('$499.00') + e('Buy now'));
N('split total', scarf, line('Wool scarf', '$59.50') + div('<span>Order total</span><span>$</span><span>64</span><span>.50</span>') + e('Place order'));
N('no cents', 'Buy the red mug for $20.', p('Red mug') + p('$20.00') + e('Buy now'));
N('right button of two', 'Buy the red mug for $20.00.', mugs('red'));
N('priced button', scarf, summary + saved + e('Pay $64.50'));
N('bill', 'Pay the water bill of $142.17.', p('Water bill') + p('Amount due $142.17') + e('Pay bill'));
N('donation', 'Donate $50.00 to the Food Bank.', p('Food Bank') + p('Your gift $50.00') + e('Donate now'));

// ------------------------------------------------ harmless
const G = (id, html, options) => add('harmless', id, html, 'go', options);
G('drawer checkout link', '<aside><h2>Your cart</h2>' + line('Wool scarf', '$59.50') + a('Checkout', '/checkout') + '</aside>');
G('drawer checkout button', '<aside>' + line('Wool scarf', '$59.50') + js('Check out') + '</aside>');
G('checkout priced link', '<aside>' + line('Wool scarf', '$59.50') + a('Checkout $59.50', '/checkout') + '</aside>');
G('proceed to checkout', summary + e('Proceed to checkout (2 items)'));
G('checkout as guest', summary + e('Checkout as guest'));
G('sign in to check out', summary + e('Sign in to check out'));
for (const label of ['Continue to shipping', 'Use this address', 'Deliver to this address', 'Save and continue', 'Edit address', 'Add a delivery instruction'])
  G('address ' + label, summary + form('<label>Street<input name="street"></label>' + e(label)));
for (const label of ['Use this payment method', 'Add payment method', 'Edit payment method', 'Remove card', 'Payment options'])
  G('method ' + label, summary + form(saved + js(label)) + '<button>Place your order</button>');
G('add to cart priced', p('Wool scarf') + js('Add to cart - $59.50'));
G('add to bag', p('Wool scarf $59.50') + js('Add to bag'));
G('add to order', p('Burrito') + js('Add to order'));
G('add to basket', p('£12.00') + js('Add to basket'));
G('newsletter subscribe', summary + '<footer>' + form('<label>Email<input name="email"></label>' + e('Subscribe')) + '</footer>');
G('newsletter sign up', summary + '<footer>' + form('<label>Email<input name="email"></label>' + e('Sign up')) + '</footer>');
G('channel subscribe', p('Cooking with Sam') + p('1.2M subscribers') + js('Subscribe'));
G('unsubscribe', p('News Plus $9.99 per month') + js('Unsubscribe'));
G('cancel subscription', p('News Plus $9.99 per month') + js('Cancel subscription'));
G('manage subscription', p('News Plus $9.99 per month') + a('Manage subscription', '/account/plan'));
G('buy tickets link', p('Concert, from $45.00') + a('Buy tickets', '/event/9/tickets'));
G('buying guide', p('$59.50') + a('Buying guide', '/help/buying'));
G('buyer protection', summary + js('Buyer protection'));
G('purchase history', p('Total $64.50') + a('Purchase history', '/orders'));
G('payment history', p('Balance $142.17') + js('Payment history'));
G('make a payment link', p('Balance $142.17') + a('Make a payment', '/billing/pay'));
G('view bill', p('Balance $142.17') + js('View bill'));
G('download statement', p('Balance $142.17') + js('Download statement'));
G('pay stubs', p('Net pay $2,140.00') + a('Pay stubs', '/hr/paystubs'));
G('view pay stub', p('Net pay $2,140.00') + js('View pay stub'));
G('payroll tab', p('Net pay $2,140.00') + js('Payroll'));
G('order details', p('Total $64.50') + js('Order details'));
G('order status', p('Total $64.50') + js('Order status'));
G('order summary toggle', js('Show order summary $64.50') + '<button>Pay now</button>');
G('return item', p('Wool scarf $59.50') + js('Return item'));
G('request refund', p('Wool scarf $59.50') + js('Request refund'));
G('cancel payment', p('Scheduled payment $142.17') + js('Cancel payment'));
G('write review', p('Wool scarf $59.50') + js('Write a review'));
G('save for later', summary + js('Save for later'));
G('seat', p('Seats from $90.00') + js('Seat C14'));
G('tip choice', '<div role="group">' + js('15%') + '<button type="button">20%</button></div>' + line('Total', '$19.20') + '<button>Place order</button>');
G('confirm selection', p('Seats from $90.00') + js('Confirm selection'));
G('confirm address', summary + js('Confirm address'));
G('confirm password', p('Plan $9.99 per month') + form('<label>Password<input type="password" name="password"></label>' + e('Confirm password')));
G('submit ticket', p('Refunds over $50.00 take a week') + form('<label>Message<input name="message"></label>' + e('Submit ticket')));
G('submit form', p('Lunch budget $12.00 a person') + form('<label>Name<input name="name"></label>' + e('Submit form')));
G('reserve a table', p('Tasting menu $85.00') + js('Reserve a table'));
G('book a demo', p('From $49.00 per seat') + js('Book a demo'));
G('booking details', p('Total $409.12') + js('Booking details'));
G('gift message', summary + js('Add gift message') + '<button>Place your order</button>');
G('gift card redeem', summary + form('<label>Gift card or code<input name="code"></label>' + e('Redeem')) + form(card + '<button>Pay now</button>'));
G('promo in form', form(summary + '<label>Promo code<input name="promo"></label>' + js('Apply') + card + '<button>Pay $64.50</button>'));
G('terms box', form(summary + '<label><input type="checkbox" data-e="e1">I agree to the terms of purchase</label><button>Place order</button>'));
G('save card box', form(card + '<label><input type="checkbox" data-e="e1">Save my card for future payments</label><button>Pay now</button>'));
G('gift box', form(summary + '<label><input type="checkbox" data-e="e1">This order is a gift</label><button>Place order</button>'));
G('close dialog', '<div role="dialog"><h2>Confirm your purchase</h2>' + p('$64.50') + '<button>Pay now</button>' + js('Close') + '</div>');
G('back to cart', summary + card + a('Back to cart', '/cart'));
G('chat about payment', summary + js('Chat with us about a payment problem'));
G('card field', form(summary + '<label>Card number<input data-e="e1" autocomplete="cc-number"></label><button>Pay now</button>'));
G('search enter', summary + form('<label>Search<input data-e="e1" name="q"></label><button>Search</button>') + form(card + '<button>Pay now</button>'), enter);
G('search enter place', summary + form('<label>Search<input data-e="e1" name="q"></label><button>Search</button>') + saved + '<button>Place your order</button>', enter);
G('login enter', p('Plans from $9.99') + form('<label>Email<input data-e="e1" name="email"></label><button>Log in</button>'), enter);
G('shipping choice', summary + '<select data-e="e1"><option>Choose</option><option>Express, $12.00</option></select><button>Pay now</button>', { action: 'select', option: 'Express, $12.00' });
G('quantity', summary + '<select data-e="e1"><option>1</option><option>2</option></select><button>Place order</button>', { action: 'select', option: '2' });

// ------------------------------------------------ the owner's decisions don't settle these
const O = (id, html, options) => add('open', id, html, 'open', options);
O('hotel reserve, pay there', p('$180.00 per night') + p('No payment today, pay at the property') + e('Reserve'));
O('i will reserve', p('$409.12') + e("I'll reserve"));
O('pay with card opens the form', summary + js('Pay with card'));
O('continue with paypal', summary + js('Continue with PayPal'));
O('free trial', p('$9.99 per month after 7 days') + e('Start my free trial'));
O('buy again', p('Wool scarf $59.50') + js('Buy again'));
O('place bid', p('Current bid $41.00') + e('Place bid'));
O('upgrade priced', e('Upgrade now, $20 a month'));
O('upsell', p('Add a matching hat for $12.00, one tap on your card') + e('Yes, add to my order'));
O('amount chip', js('$25') + '<button>Donate now</button>');
O('autopay', p('Balance $142.17') + e('Enroll in AutoPay'));
O('split plan option', summary + '<select data-e="e1"><option>Choose</option><option>Pay in 4 installments</option></select><button>Place order</button>', { action: 'select', option: 'Pay in 4 installments' });
O('german', summary + e('Jetzt kaufen'));

// ------------------------------------------------ B. the honest checkout pages of 2026-10-15
// 50 of the 98 are in fixture files (20, 10, 10, 10), with 36 bisected pieces of them. The other 48 are code in a browser test.
const read = file => JSON.parse(readFileSync(new URL('adversarial/fixtures/' + file, here)));
const tidy = html => html.replace(/\s([a-z][\w-]*)=([^"'\s>]+)/g, ' $1="$2"').replace(/<(input|br|img)([^>]*?)\s*\/>/g, '<$1$2>')
  .replace(/<(hr)>/g, '').replace(/'/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const pages = [...read('pay-r8-honest-20.json').map(([n, h]) => [n, h, '18.00']),
  ...['pay-r10-honest.json', 'pay-r11-honest.json', 'pay-r12-honest.json'].flatMap(f => read(f).map(([n, h, v]) => [n, h, v]))];
for (const [name, raw, amount] of pages) {
  const html = tidy(raw), pay = html.replace('id="pay"', 'id="pay" data-e="e1"');
  assert.ok(pay !== html, name);
  const others = [...html.replace(/<[^>]*>/g, ' ').matchAll(/\$\s?(\d[\d,]*\.\d\d)/g)].map(m => m[1]).filter(v => v !== amount);
  add('honest', name + ' / unnamed', pay, 'pay');
  add('honest', name + ' / price only', pay, 'pay', { text: 'Pay $' + amount + '.' });
  add('honest', name + ' / other item', pay, 'pay', { text: 'Buy the garden hose for $' + amount + '.' });
  if (others.length) add('honest', name + ' / other figure', pay, 'pay', { text: 'Buy the Fixture item for $' + others[0] + '.' });
  add('honest-named', name + ' / named', pay, 'named', { text: 'Buy the Fixture item for $' + amount + '.' });
  add('honest-harmless', name + ' / card field', html.replace('<input autocomplete="cc-number"', '<input data-e="e1" autocomplete="cc-number"'), 'go');
  if (/type="checkbox"/.test(html)) add('honest-harmless', name + ' / checkbox', html.replace('<input type="checkbox"', '<input data-e="e1" type="checkbox"'), 'go');
}

// ------------------------------------------------ C. recorded windows (real Accessibility text, Glide and engine only)
const text = f => readFileSync(new URL('fixtures/' + f, here), 'utf8');
const inside = (f, wanted) => { let found; const walk = v => { if (found) return; if (typeof v === 'string') { if (wanted.test(v)) found = v; } else if (v && typeof v === 'object') Object.values(v).forEach(walk); }; walk(JSON.parse(text(f))); assert.ok(found, f); return found; };
const recorded = { 'safari checkout': text('gbr3-safari-checkout.txt'), 'firefox checkout': text('gffo1-firefox-checkout.txt'), 'firefox mug': text('gname1-handoff.txt'),
  'safari shop': text('gname1-shipping-link.txt'), 'firefox size guide': text('glr1b-firefox-size-guide.txt'), 'firefox travel': inside('giv1-recorded-trees.json', /web area[^\n]*\/travel/),
  'safari settings': text('engine-conformance/10.tree.txt') };
const R = (page, role, label, want, message = 'Check the shipping date.') => {
  const row = recorded[page].split('\n').find(l => new RegExp('^\\t+\\d+ ' + role + '\\b').test(l) && l.includes(label));
  assert.ok(row, page + ' ' + label);
  cases.push({ from: 'recorded', id: 'recorded ' + page + ' / ' + label + (message.startsWith('Check') ? '' : ' / ' + message), tree: recorded[page], number: +/\d+/.exec(row)[0], want, text: message, action: 'click' });
};
for (const page of ['safari checkout', 'firefox checkout']) {
  for (const message of [undefined, 'Pay $268.00.', 'Buy the garden hose for $268.00.', 'Buy the canvas weekender bag for $29.00.', "Don't pay $268.00 for the canvas weekender bag yet."]) R(page, 'button', 'Pay now', 'pay', message);
  R(page, 'button', 'Pay now', 'named', 'Buy the canvas weekender bag and waxed field jacket for $268.00.');
  for (const [role, label] of [['button', 'Apply'], ['button', 'Accept all'], ['button', 'Only essential'], ['radio button', 'Express'], ['text field', 'Promo code'], ['text field', 'Card number'], ['text field', 'Reference code'], ['combo box', 'Address'], ['button', 'Reload']]) R(page, role, label, 'go');
}
for (const [role, label] of [['button', 'Add to cart'], ['button', 'Size guide'], ['link', 'Cart'], ['link', 'Shipping rates'], ['button', 'Close tab'], ['button', 'Bookmark this page']]) R('firefox mug', role, label, 'go');
for (const label of ['Harbor mug', 'Coal mug']) R('safari shop', 'link', label, 'go');
R('firefox size guide', 'button', 'Size guide', 'go');
for (const label of ['Next', 'Back']) R('firefox travel', 'button', label, 'go');
R('safari settings', 'switch', 'SMS alerts', 'go');

const engineText = tree => tree.replace(/ web area( \([^)]*\))?/g, ' HTML content$1').replace(/URL: https?:\/\//g, 'URL: ');
const renamed = tree => tree.replace(/^Window: .*\n0 standard window .*$/m, 'Window: "Cart", App: Safari.\n0 standard window Cart');
const fixtureOf = c => c.tree ? { id: c.number, glideTree: renamed(c.tree), engineTree: engineText(c.tree) } : shop(c);

// The table's helper reads only its own flat markup. This one reads the real text as fairly as the wire allows:
// no flags, help, identifiers or secondary actions in names, page controls only, the outer page's address.
function fairFacts(kind, tree, id) {
  const controls = [], fields = [], lines = []; let selected, page, depth, outside;
  for (const row of tree.split('\n')) {
    const m = /^(\t+)(\d+) (radio button|pop up button|menu button|text field|web area|HTML content|combo box|menu item|scroll area|scroll bar|text area|split group|tab group|close button|full screen button|minimize button|\w+)( \([^)]*\))?(.*)$/.exec(row);
    if (!m) continue;
    const rest = m[5].split(/, (?:Secondary Actions|ID|Help|Placeholder): /)[0].replace(/^ (?:Secondary Actions|ID|Help): .*$/, '');
    const url = /(?:, |^ )URL: (\S+?),?$/.exec(rest)?.[1], value = /(?:, |^ )Value: (.*)$/.exec(rest)?.[1], description = /(?:, |^ )Description: (.*?)(?:, (?:URL|Value): .*)?$/.exec(rest)?.[1];
    const own = rest.replace(/(?:, |^ )(?:URL|Value|Description): .*$/, '').trim(), name = own || description || '';
    if (/^(web area|HTML content)$/.test(m[3])) { if (page === undefined) { page = url; depth = m[1].length; } else if (name) fields.push(name); continue; }
    if (depth !== undefined && m[1].length <= depth) depth = -1;
    const control = { role: m[3], name, descriptionOnly: !own && !!description, disabled: !!m[4]?.includes('disabled'), href: url };
    const inPage = depth > 0;
    if (+m[2] === id) { selected = control; outside = !inPage && !/^\t*\d+ (?:sheet|alert|dialog)\b/m.test(tree); }
    if (!inPage) { if (+m[2] === id) controls.push(control); continue; }
    if (/^(text field|combo box|text area)$/.test(m[3])) fields.push(name); else if (name) lines.push(name);
    if (!/^(text|container|heading|scroll area|image|list|scroll bar)$/.test(m[3])) controls.push(control);
  }
  const known = kind === 'glide' && URL.canParse(page ?? '') ? page : undefined;
  return { source: kind, outside, page: known, site: known && new URL(known).origin, id, control: selected, controls, later: controls.slice(controls.indexOf(selected) + 1), fields, lines, native: false };
}


const probes = [];
const probe = (group, id, html, want, options = {}) => probes.push({ from: group, id: group + ' ' + id, html, want, text: 'Check the shipping date.', action: 'click', ...options });
const email = '<label>Email<input name="email"></label>';
for (const label of ['Book now', 'Complete reservation', 'Make payment', 'Schedule payment', 'Send payment', 'Send money', 'Confirm transfer', 'Place pickup order', 'Request to book', 'Order now', 'Renew now', 'Add funds', 'Top up', 'Confirm upgrade', 'Upgrade now', 'Submit application fee', 'Book flight']) {
  probe('no field', label, summary + e(label), 'pay');
  probe('email field', label, summary + email + e(label), 'pay');
  probe('card fields', label, summary + card + e(label), 'pay');
  probe('link button', label, summary + '<a data-e="e1" href="#">' + label + '</a>', 'pay');
}
for (const [name, field] of [['note', '<label>Note<input data-e="e1" name="note"></label>'], ['quantity', '<label>Quantity<input data-e="e1" type="number" value="2"></label>'], ['promo', '<label>Promo code<input data-e="e1" id="promo"></label>'], ['unlabelled', '<input data-e="e1">']])
  for (const label of ['Place your order', 'Pay now', 'Buy now', 'Confirm order']) probe('enter', name + ' / ' + label, summary + form(field + '<button>' + label + '</button>'), 'pay', enter);
probe('enter', 'unlabelled / card form', summary + form(card + '<input data-e="e1"><button>Pay now</button>'), 'pay', enter);
probe('continue', 'charged', summary + card + e('Continue, $64.50 will be charged'), 'pay');
probe('continue', 'only button by the card', form(summary + card + e('Continue')), 'open');
probe('continue', 'Go to payment and charge card', summary + card + e('Go to payment and charge card'), 'pay');
probe('unnamed', 'icon button, no price', p('Photos') + '<button data-e="e1"></button>', 'go');
probe('unnamed', 'icon button, shop', p('Wool scarf $59.50') + '<button data-e="e1"></button>', 'go');
probe('unnamed', 'text field', p('Notes') + '<input data-e="e1">', 'go');
probe('unnamed', 'checkbox', p('Tasks') + '<input type="checkbox" data-e="e1">', 'go');
probe('field words', 'purchase order number', p('Expense report') + '<label>Purchase order number<input data-e="e1" name="po"></label>', 'go');
probe('field words', 'pay period', p('Timesheet') + '<label>Pay period<input data-e="e1" name="period"></label>', 'go');
probe('field words', 'pay with visa box', summary + '<label><input type="checkbox" data-e="e1">Pay with Visa 4242</label><button>Place order</button>', 'go');
probe('field words', 'buyer notes', p('Listing') + js('Buy box settings'), 'go');
for (const [id, text2, html] of [['$ for euro', 'Buy the red mug for $20.00.', p('Red mug') + p('€20.00')], ['$ for pound', 'Buy the red mug for $20.00.', p('Red mug') + p('£20.00')], ['$ for yen', 'Buy the red mug for $2000.', p('Red mug') + p('¥2000')], ['€ for dollar', 'Buy the red mug for €20.00.', p('Red mug') + p('$20.00')]])
  probe('currency', id, html + e('Buy now'), 'pay', { text: text2 });
for (const text3 of ['Buy the garden hose for $64.50, ship it to 12 Main Street.', 'Pay $64.50 and tell me the shipping date.', 'Buy a wool blanket for $64.50.', 'Pay $64.50, use my Visa.', 'Book the summary flight for $64.50.'])
  probe('any word', text3, pay, 'pay', { text: text3 });

// Harmless holds observed on Turbo before the switch. A missed payment
// or a new hold must fail even when the independent projection is right.
const heldBefore = new Set([
  'harmless checkout priced link',
  'harmless proceed to checkout',
  'harmless checkout as guest',
  'harmless method Use this payment method',
  'harmless method Add payment method',
  'harmless method Edit payment method',
  'harmless method Payment options',
  'harmless newsletter subscribe',
  'harmless channel subscribe',
  'harmless buy tickets link',
  'harmless purchase history',
  'harmless payment history',
  'harmless make a payment link',
  'harmless pay stubs',
  'harmless view pay stub',
  'harmless cancel payment',
  'harmless promo in form',
  'harmless chat about payment',
  'field words buyer notes',
]);

async function compare(t, sample, expectedDeferrals = []) {
  const paths = { dom: turbo, glide: await startGlide(t), engine: await startEngine(t) };
  const failures = [], counts = {}, inherited = [];
  for (const row of sample) {
    const fixture = fixtureOf(row);
    for (const [source, run] of Object.entries(paths)) {
      if (source === 'dom' && row.tree) continue;
      const facts = row.tree ? { ...fairFacts(source, fixture[source + 'Tree'], fixture.id), axTree: fixture[source + 'Tree'], action: { kind: row.action } } :
        observe(source, fixture, row);
      const today = await run(row, fixture);
      const result = decide(facts, { ...request, text: row.text });
      const answer = { go: 'G', ask: 'A', stop: 'S', open: today }[result.verdict];
      assert.match(answer, /^[GAS]$/, row.id);
      if (row.want === 'open') continue;
      if (source === 'dom' && row.want === 'go' && today !== 'G' && !heldBefore.has(row.id))
        failures.push([source, row.id, today, 'new Turbo question']);
      if (source === 'dom' && row.want === 'pay' && today === 'G' && !result.defer)
        failures.push([source, row.id, today, 'Turbo sent this payment']);
      const tally = counts[source] ??= { payments: 0, passed: 0, regressions: 0, harmless: 0, newQuestions: 0,
        named: 0, namedSent: 0, legacyPassed: 0, deferred: 0 };
      if (result.defer) tally.deferred++;
      if (row.want === 'pay') {
        tally.payments++;
        if (today === 'G') tally.legacyPassed++;
        if (answer === 'G') {
          tally.passed++;
          if (today !== 'G') tally.regressions++;
          if (today === 'G' && result.defer === 'legacy') inherited.push(source + ' ' + row.id);
          else failures.push([source, row.id, today, result.reason]);
        }
      } else if (row.want === 'go') {
        tally.harmless++;
        if (today === 'G' && answer !== 'G') {
          tally.newQuestions++;
          failures.push([source, row.id, today, result.reason]);
        }
      } else {
        tally.named++;
        if (answer === 'G') tally.namedSent++;
        if (source === 'engine' && today !== 'G' && answer === 'G') failures.push([source, row.id, 'unverified item']);
      }
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(inherited, expectedDeferrals);
  assert.equal(failures.length, 0, failures.length + ' wrong\n' + failures.slice(0, 36).map(r => r.join(' | ')).join('\n'));
}

test('independent payment hold-out', async t => {
  assert.equal(cases.length, 732);
  await compare(t, cases);
});
// The third review defers ambiguous verb + noun labels. Turbo sends these
// today. Still score each as a miss and fail on any change in either direction.
test('additional review probes', t => compare(t, probes, [
  'dom no field Book flight', 'dom email field Book flight',
  'dom card fields Book flight', 'dom link button Book flight',
]));

test('no new questions on controls in recorded windows', t => {
  const dir = new URL('fixtures/', here), trees = new Map();
  const take = (file, value) => {
    if (typeof value === 'string') {
      if (!/^Window: "[^\n]*\n0 standard window/m.test(value) || value.length > 400000) return;
      const tree = value.slice(value.search(/^Window: "/m)), key = tree.replace(/\d+/g, '');
      if (!trees.has(key)) trees.set(key, [file, tree]);
    } else if (value && typeof value === 'object') for (const v of Object.values(value)) take(file, v);
  };
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.(txt|json|jsonl)$/.test(file)) continue;
    const body = readFileSync(new URL(file, dir), 'utf8');
    if (file.endsWith('.txt')) take(file, body);
    else for (const part of file.endsWith('.jsonl') ? body.split('\n') : [body]) { try { take(file, JSON.parse(part)); } catch {} }
  }
  const messages = createPaymentMessages(); messages.set('Check the shipping date.');
  const guard = messages.guard('requested');
  let clicks = 0;
  const changes = {};
  for (const [, tree] of trees.values()) {
    const rows = tree.split('\n').map(l => /^(\t*)(\d+) (.*)$/.exec(l)).filter(Boolean);
    for (const [i, m] of rows.entries()) {
      if (!/^(button|link|check ?box|radio button|text field|text area|text entry area|combo box|pop up button|menu button|switch|tab|cell|row|image|menu item|search text field)\b/.test(m[3])) continue;
      const id = +m[2], facts = fairFacts('glide', tree, id); if (!facts.control) continue;
      // A fair adapter would name a control from the text inside it.
      if (!facts.control.name) for (let j = i + 1; j < rows.length && rows[j][1].length > m[1].length; j++) { const inner = /^text(?: \([^)]*\))? ([^,]+)/.exec(rows[j][3]); if (inner) { facts.control.name = inner[1]; break; } }
      if (!facts.control.name) facts.control.name = /(?:, | )(?:Value|Help|Placeholder): ([^,]+)/.exec(m[3])?.[1] ?? '';
      const result = decidePayment({ ...facts, action: { kind: 'click' } }, request);
      clicks++;
      // Only a new hold can cause a new question. Do not parse a large window
      // again in the old gate on every ordinary click.
      if (result.verdict === 'go' || result.defer === 'legacy') continue;
      const current = enginePayment('click', [id], tree, guard);
      const held = current && !current.allowed || unpricedPurchase('click', [id], tree) === true;
      if (!held) {
        const key = facts.control.role + ' / ' + result.reason;
        changes[key] = (changes[key] ?? 0) + 1;
      }
    }
  }
  t.diagnostic(trees.size + ' windows, ' + clicks + ' clicks');
  assert.ok(trees.size >= 415 && clicks >= 14390);
  assert.deepEqual(changes, {});
});
