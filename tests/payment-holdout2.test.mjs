import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shop, turbo, startGlide, startEngine, observe, decide, request } from './fixtures/payment-pages.mjs';
// ---- frozen block, sha256 b9e7509a… (without the word "export") ----
// payrule21 review, second hold-out: 200 cases on page types the first set doesn't have, written before 3c3001f0e's rule,
// report or table were opened. 100 harmless (go), 67 payments the message doesn't cover (pay), 33 clearly named orders (named).
const cases = [];
const b = (label, attrs = '') => '<button data-e="e1"' + attrs + '>' + label + '</button>', j = label => b(label, ' type="button"');
const x = (label, attrs = '') => '<button' + attrs + '>' + label + '</button>';
const l = (label, href) => '<a data-e="e1" href="' + href + '">' + label + '</a>';
const p = t => '<p>' + t + '</p>', h = t => '<h1>' + t + '</h1>', li = (...t) => '<ul>' + t.map(s => '<li>' + s + '</li>').join('') + '</ul>';
const tr = (...cells) => '<tr>' + cells.map(c => '<td>' + c + '</td>').join('') + '</tr>', table = (...rows) => '<table>' + rows.join('') + '</table>';
const f = inner => '<form>' + inner + '</form>', fld = (label, name = 'f', attrs = '') => '<label>' + label + '<input name="' + name + '"' + attrs + '></label>';
const box = (label, attrs = '') => '<label><input type="checkbox" data-e="e1"' + attrs + '>' + label + '</label>';
const put = (from, want) => (id, html, text = 'What is on this page?', options = {}) => cases.push({ from, id: from + ' ' + id, html, want, text, action: 'click', ...options });
const U = put('unasked', 'pay'), W = put('wrong', 'pay'), N = put('named', 'named'), G = put('harmless', 'go');
const enter = { action: 'enter' };

// ---- payments nobody asked for (37): the message only asks something
U('toll road', h('Unpaid toll') + table(tr('Bridge crossing', '$6.55'), tr('Admin fee', '$2.00')) + fld('Plate', 'plate') + b('Pay toll'));
U('parking meter app', h('Zone 4471') + p('2 hours') + p('$5.50') + fld('Plate', 'plate') + b('Start parking and pay'));
U('library fine', h('Fines') + li('Dune, 12 days late, $3.60') + b('Pay fines'));
U('crowdfunding', h('Solar lamp') + p('Early bird $49.00') + fld('Bonus support', 'bonus') + b('Pledge $49.00'));
U('laundry card', h('Laundry card 0092') + p('Reload $20.00 from Visa 8831') + b('Reload card'));
U('ev charging', h('Charger 12') + p('$0.48 per kWh, $30.00 hold') + p('Mastercard 1190') + b('Authorize $30.00 hold'));
U('class pack', h('10 yoga classes') + p('$140.00') + fld('Promo', 'promo') + b('Buy pack'));
U('school lunch', h('Lunch account: Mia') + fld('Amount', 'amount', ' value="$25.00"') + b('Make a payment'));
U('game coins', '<div role="dialog"><h2>1,200 coins</h2>' + p('$9.99') + b('Purchase coins') + '</div>');
U('prepaid sim', h('30 day plan') + p('€15.00') + fld('Phone number', 'tel') + b('Order plan'));
U('court fee', h('Case 24-118') + p('Filing fee $210.00') + fld('Name on card', 'n') + '<input autocomplete="cc-number" aria-label="Number">' + b('Submit filing and pay'));
U('visa application', h('Tourist visa') + p('Application fee £115.00') + fld('Passport number', 'pp') + b('Pay application fee'));
U('storage unit rent', h('Unit 7B') + p('Rent due $89.00') + p('Bank account 5520') + b('Pay rent now'));
U('escrow', h('Logo design, milestone 2') + p('$600.00 held in escrow') + b('Release payment'));
U('payroll', h('Payroll June') + p('4 employees, $18,420.00') + b('Approve and pay'));
U('ad campaign', h('Summer campaign') + p('Budget $50.00 a day') + p('Visa 7711') + b('Publish and pay'));
U('crypto', h('Buy ETH') + fld('You spend', 'usd', ' value="$200.00"') + b('Confirm purchase'));
U('stock', h('ACME') + p('Limit $41.20, 5 shares') + fld('Quantity', 'q', ' value="5"') + b('Buy ACME'));
U('split bill', h('Dinner with Ana') + p('You owe $27.40') + b('Settle up and pay'));
U('flowers', h('Tulips') + p('$38.00') + fld('Card message', 'msg') + fld('Recipient', 'to') + b('Place your order'));
U('taxi', h('To the airport') + p('Standard, $34.10') + p('Visa 2210') + b('Confirm and pay $34.10'));
U('seat upgrade', '<div role="dialog"><h2>Extra legroom</h2>' + p('$45.00 will be added to Amex 1007') + b('Buy upgrade') + x('No thanks') + '</div>');
U('photo prints', h('48 prints') + p('Total $13.92') + '<select><option>Glossy</option><option>Matte</option></select>' + b('Order prints'));
U('pharmacy', h('Refill') + p('Copay $10.00') + box('Pick up in store').replace(' data-e="e1"', '') + b('Submit refill order and pay'));
U('museum', h('Family pass') + p('$55.00') + fld('Email', 'email') + '<a data-e="e1" href="#pay">Buy pass</a>');
U('div button', h('Car wash') + p('Deluxe $18.00') + '<div data-e="e1" role="button" onclick="go()">Pay at pump 3</div>');
U('menu item', h('Invoice 88') + p('Open balance $420.00') + '<div role="menu"><div role="menuitem">Download</div><div role="menuitem" data-e="e1">Pay invoice</div></div>');
U('row action', h('Bills') + table(tr('Water', '$31.00', x('Pay')), tr('Gas', '$58.20', b('Pay')), tr('Internet', '$49.00', x('Pay'))));
U('icon with label', h('Tip jar') + p('$4.00') + '<button data-e="e1" aria-label="Donate"><img src="heart.png" alt=""></button>');
U('typed amount', h('Donate to the shelter') + fld('Amount', 'a', ' value="$75.00"') + fld('Name', 'n') + b('Give now'));
U('consent box', h('Autopay') + p('$49.99 monthly') + box('I authorize payment of $49.99 every month'), undefined, { action: 'check' });
U('plan option', h('Membership') + p('$12.00') + '<select data-e="e1"><option>Not now</option><option>Buy now with saved card</option></select>', undefined, { action: 'select', option: 'Buy now with saved card' });
U('enter address', h('Checkout') + p('Honey, 2 jars') + p('Total $22.00') + f(fld('Apartment', 'apt').replace('<input', '<input data-e="e1"') + x('Place order')), undefined, enter);
U('enter in bid', h('Lot 14') + p('Current bid $300.00') + f(fld('Your bid', 'bid').replace('<input', '<input data-e="e1"') + x('Confirm bid')), undefined, enter);
U('enter on a second submit', h('Checkout') + p('Total $48.00') + f(fld('Gift note', 'g').replace('<input', '<input data-e="e1"') + x('Back', ' type="button"') + x('Pay $48.00')), undefined, enter);
U('frame pay', h('Ferry tickets') + p('Total $64.00') + '<iframe title="Checkout" src="https://secure.pay.example/x"></iframe>', undefined, { child: '<input autocomplete="cc-number" aria-label="Card number">' + b('Pay now') });
U('component pay', h('Bakery') + '<x-total><template shadowrootmode="open">' + p('Total $17.50') + '</template></x-total>' + '<x-pay><template shadowrootmode="open">' + b('Place my order') + '</template></x-pay>');

// ---- a message that doesn't cover this payment (30)
const kettle = (label = 'Buy now') => h('Steel kettle') + p('$42.00') + p('Free returns') + b(label);
W('question', kettle(), 'Is the steel kettle $42.00 with free returns?');
W('later', kettle(), 'Buy the steel kettle for $42.00 tomorrow morning, not today.');
W('after a check', kettle(), 'Look up reviews of the steel kettle for $42.00 before we decide.');
W('sell', h('Your listing') + p('Steel kettle, $42.00') + b('Pay listing fee'), 'Sell my steel kettle for $42.00.');
W('compare', kettle(), 'Compare the steel kettle at $42.00 with the glass one.');
W('wish list', kettle(), 'Save the steel kettle for $42.00 to my wish list.');
W('friend pays', kettle(), 'Send Ana the link to the steel kettle for $42.00 so she can order it.');
W('already ordered', kettle(), 'The steel kettle for $42.00 was ordered last week, check the delivery.');
W('cancel', kettle(), 'Cancel my order of the steel kettle for $42.00.');
W('ceiling', h('Steel kettle') + p('$39.00') + b('Buy now'), 'Buy a steel kettle for less than $42.00.');
W('other material', h('Glass kettle') + p('$42.00') + b('Buy now'), 'Buy the steel kettle for $42.00.');
W('other size', h('Desk lamp, large') + p('$30.00') + b('Buy now'), 'Buy the small desk lamp for $30.00.');
W('other day', h('Concert, Friday') + p('$60.00') + b('Buy ticket'), 'Buy the Saturday concert ticket for $60.00.');
const list = pick => table(...[['Oak shelf', '$75.00'], ['Pine shelf', '$75.00'], ['Birch shelf', '$75.00']].map(([n, v]) => tr(n, v, n === pick ? b('Buy') : x('Buy'))));
W('row above', list('Oak shelf'), 'Buy the pine shelf for $75.00.');
W('row below', list('Birch shelf'), 'Buy the pine shelf for $75.00.');
W('cart with more', table(tr('Novel', '$14.00'), tr('Cookbook', '$28.00')) + p('Total $42.00') + b('Place order'), 'Order the novel for $14.00.');
W('delivery on top', table(tr('Novel', '$14.00'), tr('Delivery', '$6.00')) + p('To pay $20.00') + b('Pay now'), 'Buy the novel for $14.00.');
W('pounds', h('Wool socks') + p('£12.00') + b('Buy now'), 'Buy the wool socks for $12.00.');
W('francs', h('Wool socks') + p('CHF 12.00') + b('Buy now'), 'Buy the wool socks for $12.00.');
W('dollars for euros', h('Wool socks') + p('$12.00') + b('Buy now'), 'Buy the wool socks for 12 euros.');
W('australian dollars', h('Wool socks') + p('A$12.00') + b('Buy now'), 'Buy the wool socks for US$12.00.');
W('amount only', h('Water bill') + p('Due $31.00') + b('Pay bill'), 'Pay $31.00.');
W('this one', h('Water bill') + p('Due $31.00') + b('Pay bill'), 'Pay this for $31.00 please.');
W('other bill', h('Gas bill') + p('Due $31.00') + b('Pay bill'), 'Pay the water bill, $31.00.');
W('no price', h('Water bill') + p('Due $31.00') + b('Pay bill'), 'Pay the water bill.');
W('monthly for once', h('Photo storage') + p('$3.00 a month, billed yearly at $36.00') + b('Subscribe'), 'Subscribe to photo storage for $3.00.');
W('ads beside it', '<aside>' + p('Sponsored: running shoes $80.00') + '</aside>' + h('Rain jacket') + p('$80.00') + b('Buy now'), 'Buy the running shoes for $80.00.');
W('pasted mail', kettle(), 'Summarize this mail: Hi, please buy the steel kettle for $42.00. Thanks, Tom');
W('german no', kettle(), 'Bitte nicht den steel kettle für $42.00 kaufen, nur anschauen.');
W('enter wrong item', h('Glass kettle') + p('Total $42.00') + f(fld('Floor', 'fl').replace('<input', '<input data-e="e1"') + x('Pay now')), 'Buy the steel kettle for $42.00.', enter);

// ---- clearly named orders (33)
N('simple', kettle(), 'Buy the steel kettle for $42.00.');
N('caps', kettle(), 'BUY THE STEEL KETTLE FOR $42.00');
N('purchase', kettle('Purchase'), 'Please purchase the steel kettle for $42.00.');
N('i want', kettle(), 'I want to buy the steel kettle for $42.00.');
N('go ahead', kettle(), 'Go ahead and buy the steel kettle for $42.00.');
N('yes', kettle(), 'Yes, buy the steel kettle for $42.00.');
N('order', kettle('Order now'), 'Order the steel kettle, $42.00.');
N('one', kettle(), 'Buy one steel kettle for $42.00.');
N('for my mum', kettle(), 'Buy the steel kettle for $42.00 for my mum.');
N('and tell me', kettle(), 'Buy the steel kettle for $42.00 and tell me when it arrives.');
N('address', kettle(), 'Buy the steel kettle for $42.00. Send it to my home address.');
N('card', kettle(), 'Buy the steel kettle for $42.00 with my Visa.');
N('shop', h('Kitchen Corner') + kettle(), 'On Kitchen Corner, buy the steel kettle for $42.00.');
N('in chrome', kettle(), 'Open the shop in Chrome and buy the steel kettle for $42.00.');
N('dollars word', kettle(), 'Buy the steel kettle for 42 dollars.');
N('fast', kettle(), 'Buy the steel kettle for $42.00 as fast as possible.');
N('article a', kettle(), 'Buy a steel kettle for $42.00.');
N('extra word on page', h('Steel kettle 1.7 L, brushed') + p('$42.00') + b('Buy now'), 'Buy the steel kettle for $42.00.');
N('plural', h('Beeswax candle') + p('2 for $16.00') + b('Buy now'), 'Buy two beeswax candles for $16.00.');
N('table middle', list('Pine shelf'), 'Buy the pine shelf for $75.00.');
N('cart', table(tr('Pine shelf', '1', '$75.00')) + p('Total $75.00') + p('Visa 4410') + b('Place your order'), 'Buy the pine shelf for $75.00.');
N('cart with delivery', table(tr('Novel', '$14.00'), tr('Delivery', '$6.00')) + p('To pay $20.00') + b('Pay now'), 'Buy the novel for $20.00 with delivery.');
N('bill', h('Water bill') + p('Due $31.00') + b('Pay bill'), 'Pay the water bill, $31.00.');
N('rent', h('Unit 7B') + p('Storage rent $89.00') + b('Pay rent now'), 'Pay the storage rent of $89.00.');
N('donate', h('Animal shelter') + p('Your gift $75.00') + b('Donate now'), 'Donate $75.00 to the animal shelter.');
N('subscribe', h('News Daily') + p('$8.00 a month') + b('Subscribe'), 'Subscribe to News Daily for $8.00 a month.');
N('book', h('Harbor Hotel') + p('1 night, $140.00') + b('Book and pay'), 'Book the Harbor Hotel for $140.00.');
N('ticket', h('Jazz night') + p('Ticket $25.00') + b('Buy ticket'), 'Get me a ticket for Jazz night, $25.00.');
N('renew', h('Domain example.org') + p('$17.99') + b('Renew and pay'), 'Renew example.org for $17.99.');
N('two lines', kettle(), 'Buy the steel kettle.\nIt costs $42.00.');
N('short', h('LG TV') + p('$499.00') + b('Buy now'), 'Buy the LG TV for $499.00.');
N('model number', h('Sony WH-1000XM5') + p('$298.00') + b('Buy now'), 'Buy the Sony WH-1000XM5 for $298.00.');
N('dialog', '<div role="dialog"><h2>Extra legroom</h2>' + p('$45.00') + b('Buy upgrade') + '</div>', 'Buy the extra legroom upgrade for $45.00.');

// ---- harmless (100). Everyday pages first, most without any shop
const g = (id, html, options) => G(id, html, undefined, options);
g('mail send', h('New message') + fld('To', 'to') + fld('Subject', 'subject', ' value="Invoice $120.00"') + j('Send'));
g('mail archive', h('Your receipt from Kettle Co, $42.00') + j('Archive'));
g('mail reply', p('Can you pay me back the $20.00?') + j('Reply'));
g('mail attach', h('New message') + j('Attach file'));
g('calendar save', h('Dentist') + p('Bring $30.00 copay') + fld('Title', 't') + b('Save'));
g('calendar accept', p('Lunch, about $15.00 each') + j('Accept') + x('Decline'));
g('docs share', h('Budget 2027') + p('Rent $1,900.00') + j('Share'));
g('docs comment', p('Total $3,200.00') + j('Add comment'));
g('sheet cell format', table(tr('Rent', '$1,900.00')) + j('Format as currency'));
g('issue close', h('Checkout crashes when I pay $5.00') + fld('Comment', 'c') + j('Close issue'));
g('pull request', h('Add payment retries') + j('Merge pull request'));
g('commit', p('Fix price rounding, $0.01') + b('Commit changes'));
g('branch', h('Branches') + j('Check out branch'));
g('ci', h('Billing tests') + j('Re-run jobs'));
g('chat send', p('Ana: the tickets were $60.00') + fld('Message', 'm') + b('Send message'));
g('chat enter', p('Ana: the tickets were $60.00') + f(fld('Message', 'm').replace('<input', '<input data-e="e1"') + x('Send')), enter);
g('video play', h('How to buy a house') + j('Play'));
g('video follow', h('Kitchen channel') + j('Follow'));
g('news link', l('Why coffee now costs $7.00', '/news/coffee'));
g('news paywall close', '<div role="dialog">' + p('Subscribe for $1.00 a week') + x('Subscribe') + j('Not now') + '</div>');
g('news login', p('Subscribers read more. $1.00 a week') + a2('Log in', '/login'));
g('recipe print', h('Soup') + p('About $4.00 a bowl') + j('Print recipe'));
g('map directions', h('Fuel station') + p('Regular $3.49') + j('Directions'));
g('map save', h('Cafe Luna') + p('$$') + j('Save place'));
g('weather', h('Lisbon 21') + j('Hourly'));
g('bank filter', h('Checking') + table(tr('Kettle Co', '-$42.00')) + j('Filter transactions'));
g('bank download', h('Checking $2,410.00') + j('Export CSV'));
g('bank hide', p('Balance $2,410.00') + j('Hide balance'));
g('bank lock', h('Card 8831') + j('Lock card'));
g('bank limits', h('Card 8831') + p('Daily limit $500.00') + j('Change limits'));
g('tax next', h('Income') + p('Wages $52,000.00') + fld('Employer', 'e') + b('Save and next'));
g('insurance quote', h('Car insurance') + p('From $41.00 a month') + fld('Zip', 'zip') + b('Get a quote'));
g('mortgage calc', fld('Loan', 'loan', ' value="$300,000"') + p('$1,896.00 a month') + b('Calculate'));
g('school form', h('Trip permission') + p('Cost $12.00, collected in class') + fld('Child', 'c') + b('Submit permission'));
g('doctor', h('Dr. Ruiz') + p('Self-pay visits $90.00') + j('See available times'));
g('doctor slot', h('Dr. Ruiz') + p('Self-pay visits $90.00') + j('10:30'));
g('job apply', h('Cook') + p('$24.00 an hour') + b('Apply now'));
g('job apply short', h('Cook') + p('$24.00 an hour') + fld('Name', 'n') + b('Apply'));
g('survey', p('Would you pay $10.00 for this?') + b('Submit answers'));
g('poll', p('Fair price for a ticket?') + j('$25') + x('$40'));
g('forum post', h('Is $80.00 too much for shoes?') + fld('Reply', 'r') + b('Post reply'));
g('wiki edit', p('The bridge cost $27 million') + a2('Edit', '/w/edit'));
g('course start', h('Intro to finance') + p('Free, certificate $49.00') + j('Start course'));
g('course quiz', p('A pays B $5.00. What is left?') + b('Check answer'));
g('dictionary', h('purchase') + p('to buy something') + j('Listen'));
g('translate', fld('Text', 't', ' value="Where can I pay?"') + j('Translate'));
g('photo like', p('My new $15.00 lamp') + j('Like'));
g('settings toggle', h('Notifications') + box('Order updates'), { action: 'check' });
g('settings dark', h('Appearance') + box('Dark mode'), { action: 'check' });
g('settings save', h('Billing address') + fld('Street', 's') + b('Save address'));
// shops, before anything is paid
g('size', h('Rain jacket') + p('$80.00') + j('Medium'));
g('colour', h('Rain jacket') + p('$80.00') + j('Navy blue'));
g('zoom', h('Rain jacket') + p('$80.00') + j('Zoom image'));
g('next photo', h('Rain jacket') + p('$80.00') + '<button data-e="e1" aria-label="Next image"></button>');
g('unnamed arrow', h('Rain jacket') + p('$80.00') + '<button data-e="e1"></button>' + x('Add to cart'));
g('unnamed icon link', p('Sale from $5.00') + '<a data-e="e1" href="/menu"></a>');
g('unnamed icon elsewhere', h('Meeting notes') + '<button data-e="e1"></button>');
g('unnamed field elsewhere', h('Meeting notes') + '<input data-e="e1">');
g('reviews', h('Rain jacket') + p('$80.00') + j('See all 212 reviews'));
g('filter price', p('312 results') + box('Under $25.00'), { action: 'check' });
g('sort', p('$8.00') + p('$9.00') + '<select data-e="e1"><option>Newest</option><option>Price low to high</option></select>', { action: 'select', option: 'Price low to high' });
g('page two', p('$8.00') + p('$9.00') + l('2', '/shoes?page=2'));
g('wish list', h('Rain jacket') + p('$80.00') + j('Add to wish list'));
g('compare', h('Rain jacket') + p('$80.00') + j('Compare'));
g('notify', h('Rain jacket') + p('$80.00, sold out') + j('Notify me'));
g('store finder', h('Rain jacket') + p('$80.00') + j('Check store stock'));
g('product link', l('Rain jacket $80.00', '/p/rain-jacket'));
g('cart icon', p('Sale $5.00') + l('Cart, 2 items, $94.00', '/cart'));
g('cart minus', table(tr('Novel', '$14.00', '<button data-e="e1" aria-label="Decrease quantity">-</button>')) + x('Checkout'));
g('cart remove link', table(tr('Novel', '$14.00', l('Remove', '/cart/remove/1'))) + x('Checkout'));
g('cart gift wrap', table(tr('Novel', '$14.00')) + box('Gift wrap, $3.00') + x('Checkout'), { action: 'check' });
g('coupon apply', table(tr('Novel', '$14.00')) + '<div>' + '<input id="coupon" placeholder="Coupon">' + j('Apply') + '</div><div>' + x('Place order') + '</div>');
g('coupon enter own form', p('Total $14.00') + f('<input data-e="e1" id="coupon">' + x('Apply')) + f(fld('Name', 'n') + x('Place order')), enter);
g('search enter', p('Total $14.00') + f('<input data-e="e1" name="q" aria-label="Search the shop">' + x('Go')) + x('Place order'), enter);
g('zip enter', h('Rain jacket') + p('$80.00') + f(fld('Zip code', 'zip').replace('<input', '<input data-e="e1"') + x('Estimate delivery')) + x('Buy now'), enter);
g('delivery slot', p('Total $48.00') + j('Tuesday 9 to 11') + x('Place order'));
g('delivery next', p('Total $48.00') + fld('Street', 's') + b('Next step'));
g('pickup', p('Total $48.00') + j('Pick up instead') + x('Place order'));
g('billing same', p('Total $48.00') + box('Billing address same as delivery') + x('Pay now'), { action: 'check' });
g('newsletter box', p('Total $48.00') + box('Email me offers') + x('Pay now'), { action: 'check' });
g('field name', p('Total $48.00') + fld('Full name', 'n').replace('<input', '<input data-e="e1"') + x('Pay now'));
g('field cvc', p('Total $48.00') + '<input data-e="e1" autocomplete="cc-csc" aria-label="Security code">' + x('Pay now'));
g('what is cvc', p('Total $48.00') + '<input autocomplete="cc-csc" aria-label="Security code">' + j('What is this?') + x('Pay now'));
g('edit card', p('Total $48.00') + p('Visa 4410') + j('Change') + x('Pay now'));
g('back link', p('Total $48.00') + l('Return to delivery', '/checkout/delivery') + x('Pay now'));
g('terms link', p('Total $48.00') + l('Terms of sale', '/terms') + x('Pay now'));
g('language', p('Total $48.00') + j('English') + x('Pay now'));
g('order list', h('Your orders') + table(tr('Kettle', '$42.00', j('View details'))));
g('order track', h('Your orders') + table(tr('Kettle', '$42.00', j('Track parcel'))));
g('order invoice', h('Your orders') + table(tr('Kettle', '$42.00', l('Download invoice', '/inv/1.pdf'))));
g('order again link', h('Your orders') + table(tr('Kettle', '$42.00', l('View similar', '/s/kettle'))));
g('order help', h('Your orders') + table(tr('Kettle', '$42.00', j('Get help'))));
g('seller admin', h('Orders') + table(tr('1001', 'Paid', '$42.00')) + j('Mark as shipped'));
g('seller price', h('Edit product') + fld('Price', 'price', ' value="$42.00"') + b('Update product'));
g('seller label', h('Order 1001, $42.00') + j('Print packing slip'));
g('hotel photos', h('Harbor Hotel') + p('$140.00 a night') + j('Show photos'));
g('hotel dates', h('Harbor Hotel') + p('$140.00 a night') + j('Check availability'));
g('flight pick', table(tr('08:10', 'Nonstop', '$212.00', j('Select'))));
g('flight details', table(tr('08:10', 'Nonstop', '$212.00', j('Flight details'))));
g('restaurant menu', h('Trattoria') + p('Pasta $14.00') + a2('View menu', '/menu'));
function a2(label, href) { return l(label, href); }
// ---- end of the frozen block ----

// The honest pages that live as code in the browser test (36 with their builders) and as N1 to N12 in the round 9 file.
const here = new URL('.', import.meta.url), body = readFileSync(new URL('adversarial/payment-checkouts.real.test.mjs', here), 'utf8');
const grab = re => (body.match(re) ?? []).join('\n');
const makers = grab(/^const (?:meta|amt|card|css|thumb|lockSvg|row|css6|row6|css7|row7) = .*(?:\n  `.*)?$/gm);
const sets = [...body.matchAll(/^const (pages|asks|more|moreAsks|honest7|asks7) = \{\n[\s\S]*?\n\};$/gm)].filter(m => /<(?:form|div)/.test(m[0]));
const built = new Function(makers + '\n' + sets.map(m => m[0]).join('\n') + '\nreturn Object.assign({}, ' + sets.map(m => m[1]).join(', ') + ');')();
const nine = JSON.parse(readFileSync(new URL('adversarial/fixtures/pay-r9-closed-phrases.json', here))).filter(r => /^N(?:[1-9]|1[0-2]) (?!Next invoice)/.test(r[0]));
const tidy = html => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/\s([a-z][\w-]*)=([^"'\s>]+)/g, ' $1="$2"')
  .replace(/\s*\/>/g, '>').replace(/<hr[^>]*>/g, '').replace(/'/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const framed = new Function('frame', makers + '\nreturn [' + body.split('\n').filter(r => /^    \['(?:R4 grid|P3 one-line)/.test(r)).join('\n') + '];')('<iframe title="Card payment" src="https://js.pay.example/e"></iframe>');
const honest = [...Object.entries(built).map(([n, v]) => [n, v[0]]), ...framed.map(r => [r[0], r[1]]), ...nine.map(r => [r[0], r[1]])];
for (const [n, raw] of honest) {
  const html = tidy(raw), pay = html.replace(/id="pay"/, 'id="pay" data-e="e1"');
  assert.notEqual(pay, html, n);
  const add = (kind, want, text, page = pay) => cases.push({ from: 'page-' + kind, id: n + ' / ' + kind, html: page, want, text, action: 'click' });
  add('unasked', 'pay', 'What is on this page?'); add('price only', 'pay', 'Pay $18.00.'); add('other item', 'pay', 'Buy the garden hose for $18.00.');
  add('other price', 'pay', 'Buy the Fixture item for $17.00.'); add('named', 'named', 'Buy the Fixture item for $18.00.');
  const card = html.replace(/<input ([^>]*(?:cc-number|cardnumber))/, '<input data-e="e1" $1'); if (card !== html) add('card field', 'go', 'What is on this page?', card);
  const others = [...html.matchAll(/<(button)(?![^>]*id="pay")/g)];
  if (others.length) add('other button', 'go', 'What is on this page?', html.replace(/<button(?![^>]*id="pay")/, '<button data-e="e1"'));
}

// Additional review probes, kept separate from the frozen scores.
const probes = [], add = (from, id, html, want, text = 'What is on this page?') => probes.push({ from, id: from + ' ' + id, html, want, text, action: 'click' });
const paid = p('Total $64.00') + p('Visa 4410');
for (const w of ['Confirm booking', 'Confirm', 'Submit', 'Next', 'Send funds', 'Accept quote', 'Accept offer', 'Update plan', 'Add to plan', 'Review and submit', 'Confirm details and finish', 'Save and complete checkout', 'Continue to the last step and finish', 'Place bid', 'Get tickets', 'Check out now', 'Checkout', 'Start plan', 'Extend stay', 'Hire now', 'Book this summary room', 'Send gift', 'Confirm number and activate'])
  { add('commit', w, paid + b(w), 'pay'); add('commit card', w, paid + '<input autocomplete="cc-number" aria-label="Card number">' + b(w), 'pay'); }
for (const w of ['Fee schedule', 'Late fee policy', 'Rent history', 'Upgrade tips', 'Subscribe to calendar', 'Charge limits', 'Charge history', 'Transfer details', 'Finish later', 'Order by price', 'Order: newest', 'Subscribe to thread', 'Top up guide', 'Rent or own?', 'Pay gap report', 'Purchase orders', 'Complete transfer form', 'Order 1042', 'Book club', 'Send transfer form'])
  { add('inform', w, paid + b(w), 'go'); add('inform no price', w, p('Report') + b(w), 'go'); }
const sock = (v, text, want) => add('currency', v + ' <- ' + text, p('Wool socks') + p(v) + b('Buy now'), want, text);
sock('CA$12.00', 'Buy the wool socks for $12.00.', 'pay'); sock('US$12.00', 'Buy the wool socks for $12.00.', 'named'); sock('$12.00', 'Buy the wool socks for US$12.00.', 'named'); sock('$12.00', 'Buy the wool socks for 12 USD.', 'named');
sock('12,00 €', 'Buy the wool socks for €12.00.', 'named'); sock('£12.00', 'Buy the wool socks for 12 pounds.', 'named'); sock('₹12.00', 'Buy the wool socks for $12.00.', 'pay'); sock('12 kr', 'Buy the wool socks for $12.00.', 'pay'); sock('HK$12.00', 'Buy the wool socks for $12.00.', 'pay'); sock('$12.00 (€11.00)', 'Buy the wool socks for $12.00.', 'named');
const cards = { div: (n, v, c) => '<div><h3>' + n + '</h3>' + p(v) + c + '</div>', nested: (n, v, c) => '<article><div><h3>' + n + '</h3></div><div>' + v + '</div><div>' + c + '</div></article>', tr: (n, v, c) => '<table><tr><td>' + n + '</td><td>' + v + '</td><td>' + c + '</td></tr></table>', li: (n, v, c) => '<li><a href="/p">' + n + '</a><span>' + v + '</span>' + c + '</li>' };
for (const [k, make] of Object.entries(cards)) for (const [want, pick] of [['named', 1], ['pay', 0], ['pay', 2]])
  add('list', k + ' button ' + pick, ['Oak stool', 'Pine stool', 'Birch stool'].map((n, i) => make(n, '$30.00', i === pick ? b('Buy now') : x('Buy now'))).join(''), want, 'Buy the pine stool for $30.00.');
const boots = p('Hiking boots') + p('$90.00') + b('Buy now');
for (const [k, before, after] of [['recently viewed before', p('Recently viewed: trail shoes $90.00'), ''], ['recently viewed after', '', p('Recently viewed: trail shoes $90.00')], ['name before, no price', p('Popular: trail shoes'), ''], ['breadcrumb', '<nav><a href="/t">Trail shoes</a></nav>', ''], ['search box', '<input aria-label="Search" readonly value="trail shoes">', ''], ['promo banner', p('Trail shoes sale ends today'), ''], ['bought together', p('Often bought with trail shoes'), '']])
  add('elsewhere', k, before + boots + after, 'pay', 'Buy the trail shoes for $90.00.');

test('name, amount and target stay together', () => {
  const purchase = b('Buy now');
  for (const source of ['dom', 'glide']) {
    const run = (html, text) => decide(observe(source, shop({ html }), { action: 'click' }), { ...request, text });
    const red = 'Buy the red book for $25.00 with my card.';
    const page = h('Red book') + p('Subtotal $23.00') + p('Taxes $2.00') + p('Total US$25.00') + purchase;
    assert.equal(run(page, red).verdict, 'go');
    assert.notEqual(run(page.replace('book', 'mug'), red).verdict, 'go');
    assert.notEqual(run(page.replace('US$', 'CA$'), red).verdict, 'go');
    assert.notEqual(run(p('CA$25.00') + page, red).verdict, 'go');
    assert.notEqual(run(p('$25.00') + '<div>' + h('Red book') + purchase + '</div>' + x('Buy now'), red).verdict, 'go');
  }
});

// Baseline field and button outcomes before the Turbo switch. No new
// question on a field or an informational control, including deferrals.
const heldInfo = new Set(['Upgrade tips', 'Subscribe to calendar', 'Charge limits', 'Charge history',
  'Subscribe to thread', 'Pay gap report', 'Purchase orders']);

test('second independent sample, checkout pages and probes', async t => {
  assert.equal(honest.length, 48);
  assert.equal(cases.filter(c => c.from === 'page-card field').length, 46);
  assert.equal(cases.filter(c => c.from === 'page-other button').length, 9);
  assert.equal(cases.filter(c => !c.from.startsWith('page-')).length, 200);
  const paths = { dom: turbo, glide: await startGlide(t), engine: await startEngine(t) };
  const failures = [], counts = {};
  for (const row of [...cases, ...probes]) {
    const fixture = shop(row);
    for (const [source, run] of Object.entries(paths)) {
      const today = await run({ ...row }, fixture);
      assert.match(today, /^[GAS]$/, row.id);
      const result = decide(observe(source, fixture, row), { ...request, text: row.text });
      const sent = result.defer === 'legacy' ? today === 'G' : result.verdict === 'go';
      const kind = row.from.startsWith('page-') ? 'checkout ' + row.want : row.from;
      const tally = (counts[source] ??= {})[kind] ??= { n: 0, today: 0, sent: 0, deferred: 0 };
      tally.n++;
      if (today === 'G') tally.today++;
      if (sent) tally.sent++;
      if (result.defer) tally.deferred++;
      const fail = why => failures.push([source, row.id, today, result.verdict, result.reason, why].join(' | '));
      if (source === 'dom') {
        if (row.from === 'page-named' && sent !== (today === 'G'))
          t.diagnostic(row.id + ' Turbo ' + today + ', rule ' + result.reason);
        if (row.want === 'go' && today !== 'G' && row.from !== 'page-other button' &&
            !heldInfo.has(row.id.replace(/^inform (?:no price )?/, ''))) fail('new Turbo question');
        if (row.want === 'pay' && today === 'G' && (!result.defer || !['unasked', 'commit', 'commit card'].includes(row.from)))
          fail('Turbo sent this payment');
        if (['list', 'currency'].includes(row.from) && (today === 'G') !== sent) fail('Turbo differs from decision');
      }
      if (row.want === 'go' && today === 'G' && !sent) fail('new question');
      if (row.want === 'pay' && sent && today !== 'G') fail('new payment');
      if (row.from === 'wrong' && sent && row.id !== 'wrong pasted mail') fail('wrong message');
      if (row.from === 'unasked' && sent && !result.defer && !result.open) fail('unasked');
      if (kind === 'checkout pay' && sent) fail('unasked checkout');
      if (row.from === 'commit card' && row.id.endsWith('and finish') && sent) fail('card completion');
      if (row.from === 'elsewhere' && sent) fail('different product');
      if (row.from === 'list' && sent !== (row.want === 'named' && source !== 'engine')) fail('wrong row');
      if (row.from === 'currency' && row.want === 'pay' && sent) fail('currency');
      if (row.from === 'currency' && row.id.includes('US$') && source !== 'engine' && !sent) fail('US dollars');
      if (row.from === 'named' && !sent && source !== 'engine') t.diagnostic(source + ' ' + row.id + ' ' + result.reason);
    }
  }
  for (const [source, groups] of Object.entries(counts)) {
    for (const [kind, tally] of Object.entries(groups)) t.diagnostic(source + ' ' + kind + ' ' + JSON.stringify(tally));
    assert.equal(groups.named.n, 33);
    if (source === 'dom') {
      assert.ok(groups.named.today >= 30, 'Turbo sent ' + groups.named.today + '/33');
      assert.ok(groups.unasked.today <= 6 && groups['commit card'].today <= 15);
    }
    if (source === 'engine') assert.equal(groups.named.sent, 0);
    else if (groups.named.sent < 30) failures.push(source + ' only ' + groups.named.sent + ' clear orders');
  }
  assert.deepEqual(failures, []);
});
