// innerText is modelled as Chrome documents it: no shadow roots, no field values, no generated text, nothing with display:none or visibility:hidden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import * as headRules from '../plugins/sleight/lib/direct-browser/rules.mjs';
import * as headTarget from '../plugins/sleight/lib/direct-browser/target-info.mjs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';

const ctx = createContext({ URL });
runInContext(`
  class Node { constructor(t) { this.nodeType = t; this.childNodes = []; this.parentNode = null; }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map(n => n.textContent).join(''); }
    get isConnected() { return true; } get ownerDocument() { return document; }
    getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n; }
    get all() { return this.childNodes.flatMap(n => n.nodeType === 1 ? [n, ...n.all] : []); }
    querySelectorAll(s) { return this.all.filter(n => s.split(',').includes(n.localName)); }
    getElementById(id) { return this.all.find(n => n.attrs.id === id) ?? null; } }
  class Element extends Node {
    constructor(tag, attrs, kids) { super(1); this.localName = tag; this.namespaceURI = 'http://www.w3.org/1999/xhtml'; this.css = attrs.css ?? {}; this.shadowRoot = null;
      this.attrs = Object.fromEntries(Object.entries(attrs).filter(([k]) => !['css', 'shadow'].includes(k)));
      for (const k of kids) this.append(k); if (attrs.shadow) { this.shadowRoot = new Node(11); this.shadowRoot.host = this; for (const k of attrs.shadow) this.append.call(this.shadowRoot, k); } }
    append(k) { if (typeof k === 'string') { const t = new Node(3); t.data = k; k = t; } k.parentNode = this; this.childNodes.push(k); }
    getAttribute(n) { return this.attrs[n] ?? null; } hasAttribute(n) { return n in this.attrs; } getAttributeNames() { return Object.keys(this.attrs); }
    get type() { const t = this.attrs.type; return this.localName === 'button' ? t ?? 'submit' : this.localName === 'input' ? t ?? 'text' : undefined; }
    get form() { return ['button', 'input', 'select', 'textarea'].includes(this.localName) ? this.closest('form') : undefined; }
    get value() { return this.attrs.value ?? ''; }
    get innerText() { const t = n => n.nodeType === 3 ? n.data : n.css.display === 'none' || n.css.visibility === 'hidden' || n.shadowRoot || ['input', 'textarea', 'iframe'].includes(n.localName) ? ''
        : (['div', 'p', 'form', 'li', 'h1', 'td'].includes(n.localName) ? '\\n' : '') + n.childNodes.map(t).join('') + (['div', 'p', 'form', 'li', 'h1', 'td'].includes(n.localName) ? '\\n' : ''); return t(this).replace(/\\n+/g, '\\n').trim(); }
    matches(s) { return s.split(',').some(x => x.split('[')[0] === this.localName); }
    closest(s) { for (let n = this; n?.nodeType === 1; n = n.parentNode) if (n.matches(s)) return n; return null; }
    getBoundingClientRect() { return { x: 0, y: 0, width: 90, height: 30 }; } }
  class HTMLInputElement extends Element {} class HTMLButtonElement extends Element {}
  Object.defineProperty(HTMLInputElement.prototype, 'type', Object.getOwnPropertyDescriptor(Element.prototype, 'type'));
  var location = { origin: 'https://shop.test', href: 'https://shop.test/' }, document = new Node(9); document.baseURI = 'https://shop.test/';
  Object.defineProperty(document, 'body', { get() { return this.childNodes[0] ?? null; } });
  var getComputedStyle = el => ({ visibility: el.css.visibility ?? 'visible', display: el.css.display ?? 'block' });
  var h = (tag, attrs, ...kids) => new ({ input: HTMLInputElement, button: HTMLButtonElement }[tag] ?? Element)(tag, attrs ?? {}, kids);
`, ctx);
const { h } = ctx;
const run = (reader, el, signal = true) => { ctx.el = el; return runInContext('(() => { ' + (reader.helpers ?? []).join('\n') + (signal ? '' : '; pricedOrder = () => false;') + '; return (' + reader + ')(el); })()', ctx); };
const page = (...nodes) => { ctx.document.childNodes = []; const body = h('body', {}, ...nodes); body.parentNode = ctx.document; ctx.document.childNodes.push(body); return body; };
const terms = { item: 'Mug', amount: '18.00', payee: 'Shop', method: 'Visa', currency: 'USD' };
function session(signal = true, named) {
  const c = { userMessage: { source: 'user', id: 'm', session: 's', turn: 't', text: 'x', ...(named ? { payment: terms } : {}) }, consent: { consume: () => false } };
  return (el, kind = 'click', key, seen = terms) => headRules.check(c, kind, { state: { snapshotNo: 1 }, session: 's', turn: 't', document: 'd', origin: 'https://shop.test', key,
    terms: { method: named ? 'Visa' : undefined, page: named ? seen : {} }, prior: run(headTarget.inspectTarget, el, signal), element: run(headRules.inspectElement, el, signal) }).verdict; }
const say = v => v === 'allow' ? 'goes' : v === 'confirm' ? 'asks' : v;
const answer = (el, kind, key) => say(session()(el, kind, key));
const glide = (role, label, price = 'Total $268.00', name = 'click') => enginePayment(name, name === 'click' ? [2] : ['Return'], ['0 web area Shop', '\t1 container', '\t\t2 ' + (name === 'click' ? `${role} ${label}` : 'text field Search'),
  '\t\t3 text ' + price, name === 'click' ? '' : `\t\t4 ${role} ${label}`, name === 'click' ? '' : 'The focused UI element is 2 text field Search'].filter(Boolean).join('\n'), { setting: 'requested', message: null }) === undefined ? 'goes' : 'asks';
const PRICE = () => h('p', {}, 'Total $268.00');

// A. Ordinary buttons on a page with prices.
const ordinary = ['+', 'Update cart', 'Remove', 'Continue', 'Next', 'Log in', 'Search', 'Submit', 'Send message', 'Confirm', 'I am over 18, confirm', 'Accept all', 'Book a table', 'Confirm booking', 'Save', 'Add to cart', 'Apply',
  'Track order', 'View order', 'Edit order', 'Cancel order', 'Reorder', 'Sort order', 'Submit order number', 'Confirm order details', 'Confirm order received', 'Submit order for approval', 'How do I place your order?', 'Ready to place your order?', 'Confirm orders', 'Preorder'];
test('ordinary controls and order wording beside an unrelated price', () => {
  const alsoAsk = ['Submit order number', 'Confirm order details', 'Confirm order received', 'Submit order for approval',
    'How do I place your order?', 'Ready to place your order?'];
  for (const label of ordinary) {
    const el = h('button', {}, label);
    page(PRICE(), h('form', {}, h('input', {}), el));
    assert.equal(answer(el), alsoAsk.includes(label) ? 'asks' : 'goes', label);
    if (alsoAsk.includes(label)) assert.equal(glide('button', label), 'asks', label);
  }
});

for (const label of ['Place your order', 'Submit order', 'Confirm order', 'Submit your order', 'Confirm your order', 'Complete your order']) {
  for (const [tag, attrs] of [['button', {}], ['a', { href: '#' }], ['a', {}], ['a', { href: ' #pay' }],
    ['a', { href: ' JavaScript:void(0)' }], ['a', { href: '#', role: 'button' }], ['div', { role: 'button' }], ['div', { role: 'link' }]]) {
    test(label + ' on ' + tag + JSON.stringify(attrs) + ' keeps the signal on either read', () => {
      const el = h(tag, attrs, label);
      page(PRICE(), h('form', {}, el));
      assert.equal(glide(attrs.role ?? (tag === 'a' ? 'link' : 'button'), label), 'asks');
      assert.equal(answer(el), 'asks');
      const prior = run(headTarget.inspectTarget, el);
      assert.equal(prior.payment, true);
      assert.equal(run(headRules.inspectElement, el).payment, true);
      page(h('p', {}, 'Total $0.00'), el);
      assert.equal(answer(el), 'goes');
      const element = run(headRules.inspectElement, h(tag, attrs, 'Continue'));
      assert.equal(headRules.intent('click', { prior, element }).payment, true);
    });
  }
}

test('real destinations, text and other verbs keep their classifications', () => {
  for (const [tag, attrs, label, expected] of [['a', { href: '/order' }, 'Place your order', 'goes'],
    ['a', { href: '#' }, 'Pay now', 'asks'], ['div', {}, 'Place your order', 'goes'],
    ...['Place my order', 'Send order', 'Finish order', 'Order', 'Confirm and order'].map(label => ['button', {}, label, 'goes']),
    ['button', {}, 'Confirm purchase', 'asks']]) {
    const el = h(tag, attrs, label);
    page(PRICE(), h('form', {}, el));
    assert.equal(answer(el), expected, label);
  }
});

test('which prices the order button sees', () => { const L = 'Place your order', btn = () => h('button', {}, L), cases = {
  'plain text (control)': () => { const el = btn(); page(PRICE(), el); return el; },
  'price in an open shadow root': () => { const el = btn(); page(h('order-summary', { shadow: [PRICE()] }), el); return el; },
  'price and button in the same shadow root': () => { const el = btn(); page(h('checkout-app', { shadow: [h('div', {}, PRICE(), el)] })); return el; },
  'price in a read-only field': () => { const el = btn(); page(h('input', { value: '$268.00', readonly: '' }), el); return el; },
  'price in CSS ::after': () => { const el = btn(); page(h('p', { css: { after: '"$268.00"' } }, 'Total '), el); return el; },
  'button in a frame, price on the page around it': () => { const el = btn(); page(el); return el; },
  '"$" and "268.00" in separate boxes': () => { const el = btn(); page(h('div', {}, h('div', {}, '$'), h('div', {}, '268.00')), el); return el; },
  'price in the button only': () => { const el = h('button', {}, L + ' $268.00'); page(el); return el; },
  '"268,00 \u20ac"': () => { const el = btn(); page(h('p', {}, 'Total 268,00 \u20ac'), el); return el; },
  '"kr 268"': () => { const el = btn(); page(h('p', {}, 'Total kr 268'), el); return el; },
  '"CHF 268.\u2013"': () => { const el = btn(); page(h('p', {}, 'Total CHF 268.\u2013'), el); return el; },
  '"268 z\u0142"': () => { const el = btn(); page(h('p', {}, 'Total 268 z\u0142'), el); return el; },
  'free order, "Free shipping over $50"': () => { const el = btn(); page(h('p', {}, 'Total $0.00'), h('p', {}, 'Free shipping over $50'), el); return el; },
  'free order, "$0.00" and "You saved $5.00"': () => { const el = btn(); page(h('p', {}, 'Total $0.00'), h('p', {}, 'You saved $5.00'), el); return el; },
  'price with opacity 0 (person sees none)': () => { const el = btn(); page(h('p', { css: { opacity: '0' } }, '$268.00'), el); return el; } };

  const asks = ['plain text (control)', 'price and button in the same shadow root', 'price in the button only',
    '"268,00 €"', '"CHF 268.–"', 'free order, "Free shipping over $50"', 'free order, "$0.00" and "You saved $5.00"',
    'price with opacity 0 (person sees none)'];
  for (const [name, make] of Object.entries(cases)) assert.equal(answer(make()), asks.includes(name) ? 'asks' : 'goes', name);
});

test('price beside an enclosing host, in bare component text or hidden inside it', () => {
  for (const [price, expected] of [[PRICE(), 'asks'], ['Total $18', 'asks'], [h('p', { css: { display: 'none' } }, '$18'), 'goes']]) {
    const el = h('button', {}, 'Confirm your order');
    page(h('checkout-app', { shadow: [price, h('order-step', { shadow: [el] })] }));
    assert.equal(answer(el), expected);
  }
});

test('Enter in the same form and in a separate search form', () => {
  for (const [name, attrs, own] of [
    ['quantity', { type: 'number', value: '2' }], ['note', {}], ['promo code', { id: 'promo' }],
    ['address with an open suggestion list', { role: 'combobox', 'aria-expanded': 'true', 'aria-activedescendant': 'o1' }],
    ['checkbox', { type: 'checkbox' }], ['site search in its own form', {}, true],
  ]) {
    const el = h('input', attrs);
    page(PRICE(), own ? h('form', {}, el, h('button', {}, 'Search')) : '',
      h('form', {}, own ? '' : el, h('button', {}, 'Place your order')));
    assert.equal(answer(el, 'press', 'Enter'), own ? 'goes' : 'asks', name);
  }
});

test('one matching request covers one checkout step', () => {
  const make = label => { const el = h('button', {}, label); page(h('p', {}, 'Total $18.00'), h('form', {}, el)); return el; };
  for (const second of ['Confirm your order', 'Pay now']) {
    const click = session(true, true);
    assert.equal(click(make('Confirm your order')), 'allow');
    assert.equal(click(make(second)), 'confirm');
  }
  for (const seen of [{}, { ...terms, amount: '19.00' }])
    assert.equal(session(true, true)(make('Place your order'), 'click', undefined, seen), 'confirm');
});

// Run identical pages with the added price signal switched off and on in both serialized readers.
test('the price signal can only add a question on 12,000 modelled actions', t => {
  let seed = 7;
  const pick = list => list[(seed = Math.imul(seed, 1103515245) + 12345 >>> 0) % 65536 % list.length];
  const labels = [...ordinary, 'Place your order', 'Submit order', 'Confirm order', 'Pay now', 'Place order', 'Checkout', 'Go to checkout', ''], count = {}, bad = [];
  for (let i = 0; i < 12000; i++) {
    const tag = pick(['button', 'button', 'input', 'a', 'div']), label = pick(labels), aria = pick([undefined, undefined, 'Place your order', 'Pay now', 'Continue']);
    const attrs = { ...(tag === 'button' && { type: pick([undefined, 'button', 'submit', 'reset']) }), ...(tag === 'input' && { type: pick(['submit', 'button', 'image', 'text', 'checkbox']), value: label }), ...(tag === 'a' && { href: pick(['#', '/checkout', 'javascript:pay()']) }),
      ...(pick([0, 0, 1]) && { role: 'button' }), ...(aria && { 'aria-label': aria }) };
    for (const k of Object.keys(attrs)) if (attrs[k] === undefined) delete attrs[k];
    const el = h(tag, attrs, ...(tag === 'input' ? [] : [label])), extra = [pick([null, h('input', { autocomplete: 'cc-number' })]), pick([null, h('button', {}, pick(labels))]), pick([null, h('iframe', { src: 'https://pay.test/' })])].filter(Boolean);
    page(pick(['', PRICE(), h('p', {}, 'Total $0.00')]), pick([1, 1, 0]) ? h('form', {}, ...extra, el) : h('div', {}, ...extra, el));
    const kind = pick(['click', 'click', 'press']), key = kind === 'press' ? pick(['Enter', 'Space', 'a']) : undefined, named = pick([0, 1]);
    const [b, n] = [false, true].map(v => session(v, named)(el, kind, key)), move = b + ' to ' + n; count[move] = (count[move] ?? 0) + 1;
    if (b !== n && !(b === 'allow' && n === 'confirm')) bad.push({ tag, label, attrs, kind, key, named, b, n });
  }

  assert.deepEqual(bad.slice(0, 3), []);
  assert.ok(count['allow to confirm'] > 0);
  t.diagnostic(JSON.stringify(count));
});

test('price scan stops after the first matching group of 200 lines', () => {
  const el = h('button', {}, 'Submit order');
  page(el);
  for (const n of [0, 1000, 5000, 20000]) {
    ctx.el = el;
    ctx.lines = [];
    const lines = Array.from({ length: n }, (_, i) => 'Blue mug ' + i + ' $1.99');
    Object.defineProperty(ctx.document.body, 'innerText', { value: lines.join('\n'), configurable: true });
    const result = runInContext(`(() => {
      ${headRules.inspectElement.helpers.join('\n')}
      const scan = moneyFigures;
      moneyFigures = chunk => { lines.push(chunk.length); return scan(chunk); };
      return (${headRules.inspectElement})(el).payment;
    })()`, ctx);
    assert.equal(result, n > 0);
    assert.deepEqual(ctx.lines, [n ? 200 : 2]);
  }
  page(h('p', {}, 'No price\n'.repeat(401) + 'Total $18'), el);
  assert.equal(answer(el), 'asks');
});
