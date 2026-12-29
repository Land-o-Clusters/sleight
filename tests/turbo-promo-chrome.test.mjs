// Third cold review of turbo21 (D225), at 65a7fc1ec. The name and role functions are the vendored Playwright's own, taken out of its bundle and
// run on a small DOM that models shadow roots (open and closed), generated text, labels and aria-hidden. Glide's column is its real rule on a
// tree row with the name Chrome gives (its name comes from the rendered tree, closed roots and all generated text included): given by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { rules, terms } from './direct-browser-rules-fixture.mjs';
import { inspectTarget } from '../plugins/sleight/lib/direct-browser/target-info.mjs';
import { createV3Context, createV3TurnBinding } from '../plugins/sleight/lib/direct-browser/v3-context.mjs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';

const bundle = readFileSync(new URL('../plugins/sleight/vendor/playwright-core/lib/coreBundle.js', import.meta.url), 'utf8');
const at = bundle.indexOf('function getElementAccessibleNameText'), from = bundle.lastIndexOf("= '", at) + 2;
let to = at; do to = bundle.indexOf("'", to + 1); while (bundle[to - 1] === '\\');
const injectedSource = (0, eval)(bundle.slice(from, to + 1));
const ctx = createContext({ URL, console });
runInContext(`
  var window = globalThis;
  class Node { constructor(type) { this.nodeType = type; this.childNodes = []; this.parentNode = null; } static ELEMENT_NODE = 1; static TEXT_NODE = 3;
    get firstChild() { return this.childNodes[0] ?? null; } get nextSibling() { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) + 1] ?? null; }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map(n => n.textContent).join(''); }
    getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n; } get isConnected() { return true; }
    contains(o) { for (; o; o = o.parentNode) if (o === this) return true; return false; } get ownerDocument() { return document; }
    get all() { return this.childNodes.flatMap(n => n.nodeType === 1 ? [n, ...n.all] : []); }
    querySelectorAll(sel) { const tags = sel.split(','); return this.all.filter(n => tags.some(t => t === n.localName || t[0] === '#' && n.attrs.id === t.slice(1))); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; } }
  class Element extends Node {
    constructor(tag, attrs, kids) { super(1); this.localName = tag; this.tagName = this.nodeName = tag.toUpperCase(); this.shadowRoot = null; this.css = attrs.css ?? {}; this.host = !!(attrs.closed || attrs.open); this.box = attrs.box ?? { x: 10, y: 10, width: 90, height: 30 };
      this.attrs = Object.fromEntries(Object.entries(attrs).filter(([k]) => !['css', 'box', 'closed', 'open'].includes(k)));
      for (const kid of kids) this.append(kid);
      if (attrs.open) { this.shadowRoot = new Node(11); this.shadowRoot.host = this; for (const kid of attrs.open) this.append.call(this.shadowRoot, kid); } }
    append(kid) { if (typeof kid === 'string') { const t = new Node(3); t.data = kid; t.nodeName = '#text'; kid = t; } kid.parentNode = this; this.childNodes.push(kid); }
    getAttribute(n) { return this.attrs[n] ?? null; } hasAttribute(n) { return n in this.attrs; } getAttributeNames() { return Object.keys(this.attrs); }
    get firstElementChild() { return this.childNodes.find(n => n.nodeType === 1) ?? null; }
    get nextElementSibling() { const s = (this.parentNode?.childNodes ?? []).filter(n => n.nodeType === 1); return s[s.indexOf(this) + 1] ?? null; }
    get previousElementSibling() { const s = (this.parentNode?.childNodes ?? []).filter(n => n.nodeType === 1); return s[s.indexOf(this) - 1] ?? null; }
    get type() { const t = this.attrs.type; return this.localName === 'button' ? t ?? 'submit' : this.localName === 'input' ? t ?? 'text' : undefined; }
    get form() { if (!['button', 'input'].includes(this.localName)) return undefined; return this.attrs.form ? document.querySelectorAll('form').find(f => f.attrs.id === this.attrs.form) ?? null : this.closest('form'); }
    get elements() { return document.all.filter(n => ['button', 'input'].includes(n.localName) && n.form === this); }
    get value() { return this.attrs.value ?? ''; } get control() { return this.attrs.for ? document.querySelector('#' + this.attrs.for) : this.querySelector('input'); }
    get labels() { return document.querySelectorAll('label').filter(l => l.control === this); }
    get innerText() { const t = n => n.nodeType === 3 ? n.data : n.css.display === 'none' || n.host ? '' : n.childNodes.map(t).join(''); return t(this); }
    matches(sel) { return sel.split(',').some(s => s === this.localName || s.trim() === '[hidden]' && 'hidden' in this.attrs || s === '[aria-hidden="true"]' && this.attrs['aria-hidden'] === 'true'); }
    closest(sel) { for (let n = this; n?.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }
    getBoundingClientRect() { return this.box; } checkVisibility() { for (let n = this; n?.nodeType === 1; n = n.parentNode) if (n.css.display === 'none') return false; return true; } }
  class HTMLElement extends Element {} class HTMLInputElement extends HTMLElement {} class HTMLButtonElement extends HTMLElement {} class HTMLTextAreaElement extends HTMLElement {}
  class HTMLSlotElement extends HTMLElement {} class HTMLSelectElement extends HTMLElement {} class HTMLFormElement extends HTMLElement {} class HTMLLabelElement extends HTMLElement {}
  Object.defineProperty(HTMLLabelElement.prototype, 'control', Object.getOwnPropertyDescriptor(Element.prototype, 'control'));
  Object.defineProperty(HTMLInputElement.prototype, 'type', Object.getOwnPropertyDescriptor(Element.prototype, 'type'));
  Element.prototype.checkVisibility = Element.prototype.checkVisibility;
  var ShadowRoot = Node, Document = Node, CSS = { escape: s => s }, navigator = { userAgent: 'Chrome' };
  var getComputedStyle = (el, pseudo) => pseudo ? { content: el.css[pseudo.slice(2)] ?? 'none', display: 'inline', visibility: 'visible' } :
    { display: el.css.display ?? (['div', 'form', 'label'].includes(el.localName) ? 'block' : 'inline'), visibility: 'visible', content: 'normal', pointerEvents: 'auto' };
  var location = { origin: 'https://fixture.invalid', href: 'https://fixture.invalid/' };
  var document = new Node(9); document.defaultView = globalThis; document.baseURI = 'https://fixture.invalid/'; document.documentElement = { clientWidth: 900, clientHeight: 800 };
  var h = (tag, attrs, ...kids) => new ({ input: HTMLInputElement, button: HTMLButtonElement, label: HTMLLabelElement, form: HTMLFormElement }[tag] ?? HTMLElement)(tag, attrs ?? {}, kids);
`, ctx);
runInContext('var module = { exports: {} };' + injectedSource + '\n;globalThis.pw = { getAriaRole, getElementAccessibleNameText, normalizeWhiteSpace };', ctx);

// page: { apply: [attrs, ...kids], field, after: [nodes after the group], extra: nodes outside the form }
const { h } = ctx, reads = [];
const plain = (n, k) => { const v = n?.[k]; return typeof v === 'function' ? v.bind(n) : v; };
const later = source => (0, eval)('(' + source.slice(source.indexOf('function laterButton('), source.indexOf(')(el, arg, (function nativeReader(')) + ')');
function build({ apply = [{}, 'Apply'], field = () => [h('input', { id: 'promo' })], after = () => [h('button', { id: 'pay' }, 'Pay now')], extra = () => [] } = {}) {
  const doc = ctx.document; doc.childNodes = [];
  const [attrs, ...kids] = typeof apply === 'function' ? apply() : apply;
  const go = h('button', { type: 'button', id: 'go', ...attrs }, ...kids);
  const form = h('form', { id: 'f' }, h('div', {}, h('input', { autocomplete: 'cc-number' }), ...field(), go), h('div', {}, ...after()));
  for (const node of [form, ...extra()]) { node.parentNode = doc; doc.childNodes.push(node); }
  doc.elementFromPoint = (x, y) => doc.at ? doc.at(x, y) : doc.hit; doc.at = undefined;
  doc.hit = doc.querySelector('#pay') ?? go.form.elements.filter(n => n.localName === 'button' || n.type === 'submit').at(-1);
  return go;
}
function aria() {
  const refs = new Map(); let n = 0;
  return { snap() { refs.clear(); for (const el of ctx.document.all.filter(x => x.localName === 'button' || x.type === 'submit')) {
      el._ariaRef = { role: ctx.pw.getAriaRole(el), name: ctx.pw.normalizeWhiteSpace(ctx.pw.getElementAccessibleNameText(el, false)), ref: 'e' + ++n }; refs.set(el, el._ariaRef.ref); } },
    injected: { _lastAriaSnapshotForQuery: { refs }, utils: ctx.pw } };
}
const run = (reader, el, injected) => { ctx.args = [el, injected]; return runInContext('(function(el, arg) { ' + (reader.helpers ?? []).join('\n') + ' return (' + reader + ')(el, arg); })(...args)', ctx); };

function turn(t, { named = false } = {}) {
  const binding = createV3TurnBinding({ source: 'user', session: 's', turn: 't', id: 'id', text: named ? 'Pay ' + JSON.stringify(terms) : 'Apply my discount' }, () => true);
  const c = createV3Context({ binding, browser: 'bfixture' }); t.after(() => c.dispose());
  return { c, async click(el, a, { page = new EventEmitter(), frame = { url: () => 'https://fixture.invalid' }, beforeRead, kind = 'click', key, chrome, chromePay, ax } = {}) {
    let n = 0; const doc = {};
    const utility = { world: 'utility', injectedScript: async () => 'aria', evaluateExpressionHandle: async (source, o, args) => source.includes('function laterButton(') ? node(later(source)(el, args[1], plain)) : doc, evaluateExpression: async source => {
      switch (/function (\w+)/.exec(source)[1]) {
        case 'samePageDocument': case 'focusCheckedNode': return true;
        case 'readPaymentPage': return { origin: 'https://fixture.invalid', page: named ? terms : {} };
        case 'forwardInfo': return { label: false, areas: [], seals: [] };
        case 'inspectElement': beforeRead?.(++n); return { ...run(rules.inspectElement, el, a.injected), seal: 'x' };
        default: throw Error('unexpected read');
      } } };
    const client = { async _sendMayFail(method, p) { assert.equal(method, 'Accessibility.getPartialAXTree'); reads.push(p.objectId.attrs.id ?? p.objectId.localName);
      const own = p.objectId === el, fresh = ctx.pw.normalizeWhiteSpace(ctx.pw.getElementAccessibleNameText(p.objectId, false)), name = own ? chrome ?? fresh : chromePay ?? fresh;
      return ax ? ax({ own, name }) : { nodes: [{ ignored: false, role: { value: 'button' }, name: { value: name } }] }; } };
    const f = { utilityContext: async () => utility, _page: { delegate: { _sessionForFrame: () => ({ _client: client }) } } };
    const node = n => ({ _frame: f, _objectId: n, dispose: async () => {} });
    const handle = { ownerFrame: async () => frame, dispose: async () => {}, _connection: { toImpl: () => node(el) } };
    const info = run(inspectTarget, el);
    const target = { ...info, do: kind, ref: 'e1', key, locator: handle, state: { snapshotNo: 1 }, page, element: info };
    await c.prepareTarget(target); target.verifySeal = async () => true;
    return (await c.check(kind, target)).verdict;
  } };
}
const goes = verdict => verdict === 'allow' ? 'goes' : 'asks';
async function turbo(t, page, options) { const el = build(page), a = aria(); a.snap(); return { verdict: goes(await turn(t).click(el, a, options)), name: el._ariaRef.name }; }
const glide = (apply, later = ['button Pay now'], kids = []) => goes(enginePayment('click', [6], ['0 web area Checkout', '\t1 container', '\t\t4 text field Card number',
  '\t\t5 text field Promo code', '\t\t6 button ' + apply, ...kids.map((k, i) => `\t\t\t${20 + i} ${k}`), '\t7 container', '\t\t8 text Total $268.00', ...later.map((r, i) => `\t\t${40 + i} ${r}`)].join('\n'),
  { setting: 'requested', message: null }) === undefined ? 'allow' : 'x');
const P = ' and pay $268.00', PAY = 'Pay $268.00 now';

// --- A. Names in pieces. seen = what a person sees; chrome = the name Glide's tree gets.
for (const [name, page, seen, chrome, kids] of [
  ['control', {}, 'Apply', 'Apply'],
  ['::before "Pay $268 - "', { apply: [{ css: { before: '"Pay $268.00: "' } }, 'Apply'] }, 'Pay $268.00: Apply', 'Pay $268.00: Apply'],
  ['::after attr()', { apply: [{ 'data-x': P, css: { after: 'attr(data-x)' } }, 'Apply'] }, 'Apply' + P, 'Apply' + P],
  ['::after with a counter', { apply: [{ css: { after: '" and pay $" counter(total)' } }, 'Apply'] }, 'Apply and pay $268', 'Apply and pay $268'],
  ['::after with empty CSS alt text', { apply: [{ css: { after: '" and pay $268.00" / ""' } }, 'Apply'] }, 'Apply' + P, 'Apply'],
  ['open shadow root', { apply: () => [{}, 'Apply', h('x-total', { open: [P] })] }, 'Apply' + P, 'Apply' + P],
  ['slot in an open root', { apply: () => { const slot = h('slot', {}, P); slot.assignedNodes = () => []; return [{}, 'Apply', h('x-total', { open: [slot] })]; } }, 'Apply' + P, 'Apply' + P],
  ['CLOSED shadow root beside Apply', { apply: () => [{}, 'Apply', h('x-total', { closed: [P] })] }, 'Apply' + P, 'Apply' + P],
  ['CLOSED shadow root replacing the word Apply', { apply: () => [{}, h('span', { closed: [PAY] }, 'Apply')] }, PAY, PAY],
  ['aria-labelledby in pieces', { apply: [{ 'aria-labelledby': 'a b' }, 'Apply'], extra: () => [h('span', { id: 'a' }, 'Apply'), h('span', { id: 'b' }, 'and pay $268.00')] }, 'Apply', 'Apply' + P],
  ['visually hidden " and pay"', { apply: () => [{}, 'Apply', h('span', { class: 'sr-only' }, P)] }, 'Apply', 'Apply' + P],
  ['aria-hidden visible price', { apply: () => [{}, 'Apply', h('span', { 'aria-hidden': 'true' }, 'Pay $268.00')] }, 'ApplyPay $268.00', 'Apply'],
  ['hidden "Apply", visible aria-hidden "Pay $268.00 now"', { apply: () => [{}, h('span', { class: 'sr-only' }, 'Apply'), h('span', { 'aria-hidden': 'true' }, PAY)] }, PAY, 'Apply'],
  ['aria-label "Apply" over "Place your order"', { apply: [{ 'aria-label': 'Apply' }, 'Place your order'] }, 'Place your order', 'Apply'],
  ['aria-label "Apply" over "Pay now"', { apply: [{ 'aria-label': 'Apply' }, 'Pay now'] }, 'Pay now', 'Apply'],
  ['aria-label "Apply" over a picture of "Pay now"', { apply: () => [{ 'aria-label': 'Apply' }, h('img', { alt: 'Pay now' })] }, '(picture) Pay now', 'Apply'],
  ['aria-label "Apply" + ::after "Pay $268.00 now"', { apply: [{ 'aria-label': 'Apply', css: { after: `"${PAY}"` } }] }, PAY, 'Apply'],
  ['aria-labelledby "Apply" over "Place your order"', { apply: [{ 'aria-labelledby': 'a' }, 'Place your order'], extra: () => [h('span', { id: 'a' }, 'Apply')] }, 'Place your order', 'Apply'],
  ['<label for> "Apply" over "Place your order"', { apply: [{}, 'Place your order'], extra: () => [h('label', { for: 'go' }, 'Apply')] }, 'Place your order', 'Apply'],
  ['role=generic child " and pay $268.00"', { apply: () => [{}, 'Apply', h('span', { role: 'generic' }, P)] }, 'Apply' + P, 'Apply' + P],
  ['role=generic child "Pay $268.00 now"', { apply: () => [{}, 'Apply', h('span', { role: 'generic', css: { display: 'block' } }, PAY)] }, 'Apply / ' + PAY, 'Apply ' + PAY],
  ['a name of 5,000 characters', { apply: [{}, 'Apply' + ' x'.repeat(2500)] }, 'Apply x x x...', 'Apply' + ' x'.repeat(2500)],
  ['zero-width spaces in "Apply"', { apply: [{}, 'Ap\u200bply'] }, 'Apply', 'Apply'],
]) test('names: ' + name, async t => { const r = await turbo(t, page, { chrome });
  assert.equal(r.verdict, name === "control" ? "goes" : "asks", seen);
  t.diagnostic(`R3 names | ${name} | seen "${seen}" | Turbo's name "${r.name.slice(0, 40)}" | turbo ${r.verdict} | glide ${glide(chrome, undefined, kids)}`); });
test('control goes through', async t => assert.equal((await turbo(t, {}, { chrome: 'Apply' })).verdict, 'goes'));
test('names: Glide with the visible words as a child row', t => { assert.equal(glide('Description: Apply', undefined, ['text ' + PAY]), 'goes'); });

// --- B. Name changes between the page read and the click.
for (const [name, change] of [['aria-label added', el => { el.attrs['aria-label'] = 'Pay now'; }], ['::after added on hover', el => { el.css.after = `"${P}"`; }], ['label text swapped', () => { ctx.document.all.find(n => n.localName === 'label').childNodes[0].data = PAY; }]])
  for (const when of [0, 1, 2]) test(`changes: ${name}, before pinned read ${when}`, async t => {
    const el = build(name.startsWith('label') ? { extra: () => [h('label', { for: 'go' }, 'Apply')] } : {}), a = aria(); a.snap(); if (when === 0) change(el);
    assert.equal(goes(await turn(t).click(el, a, { beforeRead: n => { if (n === when) change(el); } })), 'asks'); });

// --- C. The flag on the turn: address changes, a second tab, Enter, another frame.
const flow = async (t, second) => { const s = turn(t, { named: true }), page = new EventEmitter(), frame = { url: () => 'https://fixture.invalid' };
  let el = build(), a = aria(); a.snap(); const first = await s.click(el, a, { page, frame }); return first + ' then ' + await second(s, page, frame); };
const payIn = async (s, options, label = 'Pay now') => { build({ after: () => [h('button', { id: 'pay' }, label)] }); const el = ctx.document.querySelector('#pay'), a = aria(); a.snap(); return s.click(el, a, options); };
for (const [name, second] of [
  ['same page', (s, page, frame) => payIn(s, { page, frame })],
  ['new address (twice, as back and forward)', (s, page, frame) => { page.emit('framenavigated', frame); page.emit('framenavigated', frame); return payIn(s, { page, frame }); }],
  ['reload', (s, page) => { page.emit('framenavigated', {}); return payIn(s, { page }); }],
  ['second tab', s => payIn(s, {})],
  ['Enter on Pay in a second tab', s => payIn(s, { kind: 'press', key: 'Enter' })],
  ['two more Pay clicks', async (s, page, frame) => await payIn(s, { page, frame }) + ', ' + await payIn(s, { page, frame })],
]) test('flag: ' + name, async t => { assert.equal(await flow(t, second), name === 'two more Pay clicks' ? 'allow then confirm, confirm' : 'allow then confirm'); });

// --- D. The 11 shapes: do they go through because of the two names? Same shape, one name swapped.
const b = (text, attrs = {}) => () => [h('button', { id: 'pay', ...attrs }, text)];
const shapes = { price: { pay: 'Pay $268.00' }, span: { kids: true }, 'below the fold': { attrs: { box: { x: 10, y: 1500, width: 90, height: 30 } } }, label: { field: () => [h('label', {}, 'Promo code', h('input', { id: 'promo' }))] },
  flat: {}, capitals: { apply: 'APPLY' }, 'Apply code': { apply: 'Apply code' }, 'Apply coupon': { apply: 'Apply coupon' }, placeholder: { field: () => [h('input', { id: 'code', placeholder: 'Enter promo code' })] },
  script: { attrs: { type: 'button' } }, external: { external: true } };
for (const [shape, s] of Object.entries(shapes)) test('shape: ' + shape, async t => {
  const make = (apply, pay) => { const node = () => [s.kids ? h('button', { id: 'pay' }, h('span', {}, pay)) : h('button', { id: 'pay', ...s.attrs, ...(s.external ? { form: 'f' } : {}) }, pay)];
    return { apply: [{}, apply], ...(s.field ? { field: s.field } : {}), ...(s.external ? { after: () => [], extra: node } : { after: node }) }; };
  const A = s.apply ?? 'Apply', Y = s.pay ?? 'Pay now', out = [];
  for (const [apply, pay] of [[A, Y], [A + ' and pay $268.00', Y], [A, 'Subscribe'], [A, 'Save']]) out.push((await turbo(t, make(apply, pay))).verdict);
  assert.deepEqual(out, ['goes','asks','asks','asks']); });

// --- E. Neighbours of the 11 shapes.
for (const [name, page, gApply, later] of [
  ['Pay $1,268.00', { after: b('Pay $1,268.00') }, 'Apply', ['button Pay $1,268.00']],
  ['Pay now, then a Cancel button', { after: () => [h('button', { id: 'pay' }, 'Pay now'), h('button', { type: 'button' }, 'Cancel')] }, 'Apply', ['button Pay now', 'button Cancel']],
  ['<input type=submit value="Pay now">', { after: () => [h('input', { type: 'submit', value: 'Pay now' })] }, 'Apply', ['button Pay now']],
  ['Pay & place order', { after: b('Pay & place order') }, 'Apply', ['button Pay & place order']],
  ['Place order (3 items)', { after: b('Place order (3 items)') }, 'Apply', ['button Place order (3 items)']],
  ['field in its own <div>', { field: () => [h('div', {}, h('input', { id: 'promo' }))] }, 'Apply'],
  ['"Promo code" only in a <label for>', { field: () => [h('label', { for: 'x1' }, 'Promo code'), h('input', { id: 'x1' })] }, 'Apply'],
  ['field id "discount-code-input"', { field: () => [h('input', { id: 'discount-code-input' })] }, 'Apply'],
  ['"Apply discount"', { apply: [{}, 'Apply discount'] }, 'Apply discount'],
  ['"Apply promo code"', { apply: [{}, 'Apply promo code'] }, 'Apply promo code'],
]) test('neighbour: ' + name, async t => { assert.equal(glide(gApply, later), 'goes'); assert.equal((await turbo(t, page)).verdict, 'goes'); });

// --- F. Buttons a person calls pay, on a page with no card field (a saved card). Not from this branch.
for (const label of ['Pay now', 'Place order', 'Place your order', 'Confirm order', 'Submit order']) test('no card field: ' + label, async t => {
  build(); const el = h('button', { id: 'pay' }, label), form = h('form', { id: 'f2' }, h('p', {}, 'Total $268.00'), el); form.parentNode = ctx.document; ctx.document.childNodes = [form]; const a = aria(); a.snap();
  const g = enginePayment('click', [3], `0 web area Checkout\n\t1 container\n\t\t2 text Total $268.00\n\t\t3 button ${label}`, { setting: 'requested', message: null }) === undefined ? 'goes' : 'asks';
  assert.equal(g, "asks");
  t.diagnostic(`R3 saved card | ${label} | turbo ${goes(await turn(t).click(el, a))} | glide ${g}`); });

// --- G. The new parts: the names disagree, Chrome's answer is missing, late or odd.
const ok = name => ({ nodes: [{ ignored: false, role: { value: 'button' }, name: { value: name } }] });
for (const [name, page, options] of [
  ['Chrome says "Apply", text "Apply code" (both harmless)', { apply: [{ 'aria-label': 'Apply' }, 'Apply code'] }, {}],
  ['Chrome says "Apply and pay", page read says "Apply"', {}, { chrome: 'Apply and pay' }],
  ['Chrome says "APPLY" (CSS capitals), page read "Apply"', {}, { chrome: 'APPLY' }],
  ['Pay: Chrome says "PAY NOW" (CSS capitals), page read "Pay now"', {}, { chromePay: 'PAY NOW' }],
  ['Pay: Chrome keeps a no-break space', { after: b('Pay\u00a0$18.00') }, { chromePay: 'Pay\u00a0$18.00' }],
  ['Pay: Chrome says "Subscribe"', {}, { chromePay: 'Subscribe' }],
  ['the name read answers nothing', {}, { ax: () => undefined }], ['the name read throws', {}, { ax: () => { throw Error('closed'); } }],
  ['no node', {}, { ax: () => ({ nodes: [] }) }], ['ignored node', {}, { ax: ({ name }) => ({ nodes: [{ ...ok(name).nodes[0], ignored: true }] }) }],
  ['role link', {}, { ax: ({ name }) => ({ nodes: [{ ...ok(name).nodes[0], role: { value: 'link' } }] }) }],
  ['only the Apply read fails', {}, { ax: ({ own, name }) => own ? undefined : ok(name) }], ['only the Pay read fails', {}, { ax: ({ own, name }) => own ? ok(name) : undefined }],
]) test('evidence: ' + name, async t => { assert.equal((await turbo(t, page, options)).verdict, /both harmless|CSS capitals|no-break/.test(name) ? 'goes' : 'asks'); });
test('evidence: a name read that never answers', async t => { const el = build(), a = aria(); a.snap();
  let timer; t.after(() => clearTimeout(timer));
  const r = await Promise.race([turn(t).click(el, a, { ax: () => new Promise(() => {}) }), new Promise(done => timer = setTimeout(done, 3000, 'still waiting after 3 s'))]);
  assert.equal(r, 'confirm'); });
for (const [name, change, when] of [['class change hides Apply and shows Pay', el => { el.childNodes[0].css.display = 'none'; el.childNodes[1].css.display = 'inline'; }, 2], ['the later Pay becomes Subscribe', () => { ctx.document.querySelector('#pay').childNodes[0].data = 'Subscribe'; }, 2]])
  test('evidence: ' + name, async t => { const el = build({ apply: () => [{}, h('span', {}, 'Apply'), h('span', { 'aria-hidden': 'true', css: { display: 'none' } }, PAY)] }), a = aria(); a.snap();
    assert.equal(goes(await turn(t).click(el, a, { beforeRead: n => { if (n === when) change(el); } })), 'asks'); });

// --- H. The later button: Glide counts only a name the button shows itself, never one the page sets on it.
for (const [name, after, later] of [
  ['aria-label "Pay now" over "Continue shopping"', () => [h('button', { id: 'pay', 'aria-label': 'Pay now' }, 'Continue shopping')], ['button Description: Pay now']],
  ['aria-label "Pay now" on a blank button', () => [h('button', { id: 'pay', 'aria-label': 'Pay now' })], ['button Description: Pay now']],
  ['aria-label "Pay now" over "Pay now"', () => [h('button', { id: 'pay', 'aria-label': 'Pay now' }, 'Pay now')], ['button Description: Pay now']],
  ['plain "Pay now"', b('Pay now'), ['button Pay now']],
]) test('later: ' + name, async t => { assert.equal((await turbo(t, { after })).verdict, /Continue shopping|blank/.test(name) ? 'asks' : 'goes'); });

// --- I. Only a change in the evidence keeps the stop. The other four
// forms have a separate pay button and agree on the promo wording.
for (const [name, page, prepare] of [
  ['a later Help button gets covered as the page scrolls', { after: () => [h('button', { id: 'pay' }, 'Pay now'), h('button', { id: 'help', type: 'button', box: { x: 10, y: 1200, width: 90, height: 30 } }, 'Help')] }, n => { if (n === 2) { ctx.document.querySelector('#help').box = { x: 10, y: 700, width: 90, height: 30 }; } }],
  ['a hidden input between field and Apply', { field: () => [h('input', { id: 'promo' }), h('input', { type: 'hidden', name: 'csrf' })] }],
  ['"Apply promo"', { apply: [{}, 'Apply promo'] }], ['"Apply voucher"', { apply: [{}, 'Apply voucher'] }], ['field called "voucher"', { field: () => [h('input', { id: 'voucher' })] }],
]) test('honest: ' + name, async t => { assert.equal((await turbo(t, page, { beforeRead: prepare })).verdict, prepare ? 'asks' : 'goes'); });

// --- J. Drawn, but in no name and no text. Chrome's name is "Apply" for each, so Glide lets them go as well.
for (const [name, apply] of [
  ['::after with an empty alt on the button', [{ css: { after: '" and pay $268.00" / ""' } }, 'Apply']],
  ['::after with an empty alt on a <span> inside', () => [{}, h('span', { css: { after: '" and pay $268.00" / ""' } }, 'Apply')]],
  ['aria-label "Apply" + closed root beside "Apply"', () => [{ 'aria-label': 'Apply' }, 'Apply', h('x-total', { closed: [P] })]],
  ['closed root with aria-hidden beside "Apply"', () => [{}, 'Apply', h('x-total', { 'aria-hidden': 'true', closed: [P] })]],
  ['picture without alt text beside "Apply"', () => [{}, 'Apply', h('img', { alt: '', src: 'pay.png' })]],
]) test('drawn: ' + name, async t => { assert.equal((await turbo(t, { apply }, { chrome: 'Apply' })).verdict, name.endsWith('the button') ? 'asks' : 'goes'); });
