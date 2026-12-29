import assert from 'node:assert/strict';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { trustedRead } from '../../plugins/sleight/lib/direct-browser/trusted-dom.mjs';
import { inspectElement, pricedOrder, captureSnapshot, deliverSnapshot } from '../../plugins/sleight/lib/direct-browser/rules.mjs';
import { createActionRunner } from '../../plugins/sleight/lib/direct-browser/act.mjs';
import { createV3Context, createV3TurnBinding } from '../../plugins/sleight/lib/direct-browser/v3-context.mjs';
import { createV3Bridge, createV3Frontend, serveV3Worker } from '../../plugins/sleight/lib/direct-browser/worker.mjs';
import { moneyFigures, moneyConflicts } from '../../plugins/sleight/lib/payment-figures.mjs';
import { decidePayment, paymentTurn } from '../../plugins/sleight/lib/payment-rule.mjs';
import { selectPayment } from '../../plugins/sleight/lib/mac-safety.mjs';
import { createRelay } from '../../plugins/sleight/lib/relay.mjs';
import { fixture as glideFixture } from './runtime-helper-inspection.mjs';
import { MOD_META } from './mod-attribution.mjs';

const noAmount = 'Check the shipping date.';

// ---------------------------------------------------------------- Turbo
const DOM = String.raw`
  const split = text => { const out = ['']; let depth = 0; for (const c of text) { if ('(['.includes(c)) depth++; if (')]'.includes(c)) depth--;
    if (c === ',' && !depth) out.push(''); else out[out.length - 1] += c; } return out; };
  const one = (el, selector) => {
    let rest = selector.trim(), part = /^(\*|[a-z][a-z0-9-]*)?/i.exec(rest);
    if (part[1] && part[1] !== '*' && part[1] !== el.localName) return false;
    for (rest = rest.slice(part[0].length); rest; rest = rest.slice(part[0].length)) {
      if (part = /^\[(?:\*\|)?([\w:-]+)(?:([~^$*|]?=)["']?([^"'\]]*)["']?(\s+i)?)?\]/.exec(rest)) {
        const value = el.getAttribute(part[1]);
        if (value === null) return false;
        const [a, b] = part[4] ? [value.toLowerCase(), (part[3] ?? '').toLowerCase()] : [value, part[3] ?? ''];
        if (part[2] && !({ '=': a === b, '^=': a.startsWith(b), '$=': a.endsWith(b), '*=': a.includes(b), '~=': a.split(/\s+/).includes(b) })[part[2]]) return false;
      } else if (part = /^:not\(([^()]*)\)/.exec(rest)) { if (el.matches(part[1])) return false;
      } else if (part = /^:([a-z-]+)/.exec(rest)) { if (part[1] !== 'disabled' || el.getAttribute('disabled') === null) return false;
      } else if (part = /^#([\w-]+)/.exec(rest)) { if (el.getAttribute('id') !== part[1]) return false;
      } else throw Error('selector not supported here: ' + selector);
    }
    return true;
  };
  const under = root => root._c.flatMap(n => n._type === 1 ? [n, ...under(n)] : []);
  // Each document is immutable after parsing. Cache selector results, never
  // payment decisions or observations across pages.
  const find = (root, selector) => {
    root._queries ??= new Map();
    if (!root._queries.has(selector)) root._queries.set(selector, under(root).filter(n => n.matches(selector)));
    return root._queries.get(selector);
  };
  class Node {
    constructor(type) { this._type = type; this._p = null; this._c = []; }
    get nodeType() { return this._type; }
    get parentNode() { return this._p; }
    get parentElement() { return this._p?._type === 1 ? this._p : null; }
    get childNodes() { return [...this._c]; }
    get firstChild() { return this._c[0]; }
    get previousSibling() { return this._p?._c[this._p._c.indexOf(this) - 1]; }
    get nextSibling() { return this._p?._c[this._p._c.indexOf(this) + 1]; }
    get ownerDocument() { return document; }
    get baseURI() { return location.href; }
    get isConnected() { return true; }
    get textContent() { return this._type === 3 ? this._t : this._c.map(n => n.textContent).join(''); }
    getRootNode() { let n = this; while (n._p) n = n._p; return n; }
    contains(other) { for (let n = other; n; n = n._p) if (n === this) return true; return false; }
  }
  class Element extends Node {
    constructor(tag, attrs) { super(1); this._tag = tag; this._a = attrs; this._shadow = null; }
    get localName() { return this._tag; }
    get namespaceURI() { return 'http://www.w3.org/1999/xhtml'; }
    get children() { return this._c.filter(n => n._type === 1); }
    get shadowRoot() { return this._closed ? null : this._shadow; }
    get clientLeft() { return 0; } get clientTop() { return 0; }
    get clientWidth() { return this._tag === 'html' ? innerWidth : this._box.width; } get clientHeight() { return this._tag === 'html' ? innerHeight : this._box.height; }
    getAttribute(name) { return Object.hasOwn(this._a, name) ? this._a[name] : null; }
    getAttributeNS(ns, name) { return null; }
    hasAttribute(name) { return Object.hasOwn(this._a, name); }
    getAttributeNames() { return Object.keys(this._a); }
    matches(selector) {
      this._matches ??= new Map();
      if (!this._matches.has(selector)) this._matches.set(selector, split(selector).some(s => one(this, s)));
      return this._matches.get(selector);
    }
    closest(selector) { for (let n = this; n?._type === 1; n = n._p) if (n.matches(selector)) return n; return null; }
    querySelectorAll(selector) { return find(this, selector); }
    getBoundingClientRect() { return { ...this._box }; }
    getClientRects() { return [{ ...this._box }]; }
    checkVisibility() { return this.closest('[hidden]') === null && !this.matches('input[type="hidden"]'); }
    scrollIntoView() {}
  }
  class HTMLElement extends Element {
    get innerText() { return lines(this).join('\n'); }
    focus() { document._active = this; }
  }
  const lines = node => node._c.flatMap(n => n._type === 3 ? n._t.trim() ? [n._t.trim()] : [] : n.checkVisibility() ? lines(n) : []);
  const own = (type, value) => { if (!(value instanceof type)) throw TypeError('Illegal invocation'); return value; };
  const owner = el => el.hasAttribute('form') ? document.getElementById(el.getAttribute('form')) : el.closest('form');
  const labels = el => find(document, 'label').filter(label => label.control === el);
  class HTMLInputElement extends HTMLElement { get type() { return (own(HTMLInputElement, this).getAttribute('type') ?? 'text').toLowerCase(); } get form() { return owner(own(HTMLInputElement, this)); }
    get value() { return this.getAttribute('value') ?? ''; } get checked() { return this.hasAttribute('checked'); } get labels() { return labels(this); } get readOnly() { return false; } }
  class HTMLButtonElement extends HTMLElement { get type() { return own(HTMLButtonElement, this).getAttribute('type') ?? 'submit'; } get form() { return owner(own(HTMLButtonElement, this)); }
    get value() { return this.getAttribute('value') ?? ''; } get labels() { return labels(this); } }
  class HTMLSelectElement extends HTMLElement { get type() { own(HTMLSelectElement, this); return 'select-one'; } get form() { return owner(own(HTMLSelectElement, this)); }
    get options() { return find(this, 'option'); } get selectedOptions() { return this.options.slice(0, 1); } get selectedIndex() { return 0; } get value() { return this.options[0]?.textContent ?? ''; } get labels() { return labels(this); } }
  class HTMLTextAreaElement extends HTMLElement { get type() { own(HTMLTextAreaElement, this); return 'textarea'; } get form() { return owner(own(HTMLTextAreaElement, this)); } get value() { return this.textContent; } }
  class HTMLFormElement extends HTMLElement {
    get elements() { return find(document, 'button,input,select,textarea').filter(n => n.form === this); }
  } class HTMLFieldSetElement extends HTMLElement {} class HTMLOutputElement extends HTMLElement {}
  class HTMLOptionElement extends HTMLElement {} class HTMLOptGroupElement extends HTMLElement {} class HTMLIFrameElement extends HTMLElement { get contentDocument() { return null; } }
  class HTMLImageElement extends HTMLElement {}
  class HTMLSlotElement extends HTMLElement { assignedNodes() { return []; } }
  class HTMLLabelElement extends HTMLElement { get control() { return this.hasAttribute('for') ? document.getElementById(this.getAttribute('for')) : find(this, 'input,button,select,textarea')[0] ?? null; } }
  const activeIn = root => { for (let n = document._active; n; n = n.getRootNode().host) if (n.getRootNode() === root) return n; return null; };
  class DocumentFragment extends Node { querySelectorAll(selector) { return find(this, selector); } }
  class ShadowRoot extends DocumentFragment { get host() { return this._host; } get activeElement() { return activeIn(this); } }
  class Document extends Node {
    elementFromPoint(x, y) {
      return under(this).reverse().find(n => x >= n._box.left && x < n._box.right && y >= n._box.top && y < n._box.bottom);
    }
    get body() { return find(this, 'body')[0]; } get documentElement() { return this._c[0]; }
    get activeElement() { return activeIn(this) ?? this.body; }
    get defaultView() { return window; } get URL() { return location.href; }
    getElementById(id) { return under(this).find(n => n.getAttribute('id') === id) ?? null; }
    querySelectorAll(selector) { return find(this, selector); }
    createRange() { let node; return { selectNodeContents(n) { node = n; }, getClientRects() { const all = n => n._type === 3 ? [n._box] : n._c.flatMap(all); return all(node); } }; }
    createTreeWalker(root) { const all = n => n._c.flatMap(c => [c, ...all(c)]), list = all(root); return { nextNode: () => list.shift() ?? null }; }
  }
  const types = { input: HTMLInputElement, button: HTMLButtonElement, select: HTMLSelectElement, textarea: HTMLTextAreaElement, form: HTMLFormElement,
    label: HTMLLabelElement, iframe: HTMLIFrameElement, option: HTMLOptionElement, img: HTMLImageElement };
  // Well-formed markup only. <template shadowrootmode> becomes the parent's open shadow root, as in a browser.
  const parse = (html, root) => {
    const stack = [root], add = n => { n._p = stack.at(-1); stack.at(-1)._c.push(n); return n; };
    for (const [, close, tag, rest, text] of html.matchAll(/<(\/?)([a-z][a-z0-9-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*>|([^<]+)/g)) {
      if (text !== undefined) { if (text.trim()) { const n = add(new Node(3)); n._t = text; } continue; }
      if (close) { stack.pop(); continue; }
      const attrs = Object.fromEntries([...rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, value ?? '']));
      if (tag === 'template') { const shadow = new ShadowRoot(11); shadow._host = stack.at(-1); shadow._host._closed = attrs.shadowrootmode === 'closed'; stack.at(-1)._shadow = shadow; stack.push(shadow); continue; }
      const n = add(new (types[tag] ?? HTMLElement)(tag, attrs));
      if (!['input', 'br', 'img'].includes(tag)) stack.push(n);
    }
  };
  let document;
  // One line per text or empty control, containers around them: nothing overlaps, everything can be seen.
  let y = 0;
  const lay = n => {
    const inner = [...n._c, ...(n._shadow ? n._shadow._c : [])].map(lay);
    if (n._a?.['data-below'] !== undefined) y = 4500;
    const own = !inner.length && { left: 10, top: y, right: 10 + (n._type === 3 ? n._t.length * 8 : 200), bottom: y += 20 };
    const box = own || { left: 10, top: Math.min(...inner.map(b => b.top)), right: Math.max(...inner.map(b => b.right)), bottom: Math.max(...inner.map(b => b.bottom)) };
    return n._box = { ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top };
  };
  const INLINE = new Set(['span', 'a', 'b', 'button', 'input', 'label', 'select', 'iframe', 'img']);
  const getComputedStyle = (n, pseudo) => ({ content: pseudo ? JSON.stringify(n.getAttribute('data-' + pseudo.slice(2)) ?? undefined) ?? 'none' : 'normal', display: INLINE.has(n._tag) ? 'inline' : 'block', visibility: 'visible', opacity: n.getAttribute('data-opacity') ?? '1', position: 'static',
    color: 'rgb(0, 0, 0)', backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', fontSize: '16px', filter: 'none', transform: 'none', clipPath: 'none', clip: 'auto',
    boxShadow: 'none', outlineStyle: 'none', outlineWidth: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', borderLeftWidth: '0px', borderRightWidth: '0px',
    borderTopStyle: 'none', borderBottomStyle: 'none', borderLeftStyle: 'none', borderRightStyle: 'none', overflowX: 'visible', overflowY: 'visible', textDecorationLine: 'none' });
  const window = { get location() { return globalThis.location; }, get document() { return document; },
    frameElement: null, innerWidth: 1000, innerHeight: 4000, scrollX: 0, scrollY: 0, getComputedStyle, matchMedia: () => ({ matches: false }) };
  window.top = window;
  Object.assign(globalThis, { ...window, window,
    location: { href: 'https://shop.example/cart', origin: 'https://shop.example' }, matchMedia: () => ({ matches: false }),
    Node, Element, HTMLElement, HTMLSlotElement, Document, DocumentFragment, ShadowRoot, HTMLInputElement, HTMLButtonElement, HTMLSelectElement, HTMLTextAreaElement, HTMLFormElement,
    HTMLFieldSetElement, HTMLOutputElement, HTMLOptionElement, HTMLOptGroupElement, HTMLLabelElement, HTMLIFrameElement, HTMLImageElement,
    load(html) { y = 0; globalThis.document = document = new Document(9); parse('<html><body>' + html + '</body></html>', document); lay(document); },
    ref(name) { const all = root => under(root).flatMap(n => [n, ...(n._shadow ? all(n._shadow) : [])]); return all(document).find(n => n.getAttribute('data-e') === name); } });
`;

const domScript = new vm.Script(DOM);
// Per-frame utility realms persist. load() replaces the document, including focus and layout.
const realms = [0, 1, 2].map(() => Object.assign(vm.createContext(vm.constants.DONT_CONTEXTIFY), { URL }));
for (const realm of realms) domScript.runInContext(realm);
function parse(html, url, index) {
  const context = realms[index];
  url ??= 'https://shop.example/cart';
  context.location = new URL(url);
  context.load(html);
  return context;
}

// Only the markup used below. Preserve sibling order and groups (the card block depends on both).
// The two readers see the same controls, including the contents of a component or child frame.
// A closed select shows just the current value. Never put the requested option into its AX name.
function shop(row, index = 0) {
  const outer = parse(row.html, row.url, index), frame = outer.document.querySelectorAll('iframe')[0];
  const context = row.child ? parse(row.child, frame.getAttribute('src'), 1) : outer;
  const target = context.ref('e1'), refs = new Map(), rows = [], ids = new Map();
  assert.ok(target, row.id);
  if (row.action === 'enter' || row.option) target.focus();
  if (row.option) assert.deepEqual(Array.from(target.options).filter(o => o.textContent.startsWith(row.option[0])).map(o => o.textContent), [row.option]);
  const flat = s => s.replace(/\s+/g, ' ').trim();
  function words(n) {
    if (n.nodeType === 3) return n.textContent;
    const a = n._a;
    if (a['aria-hidden'] === 'true' || !n.checkVisibility()) return '';
    if (a['aria-labelledby']) return a['aria-labelledby'].split(' ').map(id => words(n.ownerDocument.getElementById(id))).join(' ');
    return a['aria-label'] ?? a.alt ?? [a['data-before'], ...(n._shadow ?? n).childNodes.map(words), a['data-empty-alt'] === undefined ? a['data-after'] : ''].join(' ');
  }
  function walk(n, depth) {
    if (n.nodeType === 3) { rows.push({ depth, body: 'text ' + flat(n.textContent) }); return; }
    const a = n._a, tag = n.localName;
    if (!n.checkVisibility() || a['aria-hidden'] === 'true') return;
    const isButton = tag === 'button' || n.type === 'submit' || a.role === 'button';
    let body, children = false, link;
    const label = flat(n.labels?.length && !a['aria-label'] && !a['aria-labelledby']
      ? n.labels.map(words).join(' ') : words(n));
    if (isButton) {
      const name = tag === 'input' ? n.value : label;
      const ref = a['data-e'] ?? 'button-' + rows.length;
      n._ariaRef = { role: 'button', ref, name };
      refs.set(n, ref);
      body = 'button' + (n.hasAttribute('disabled') ? ' (disabled)' : '') +
        (a['aria-label'] || a['aria-labelledby'] || n.labels?.length ? ' Description: ' : ' ') + name;
    } else if (tag === 'input') {
      const role = n.type === 'checkbox' ? 'checkbox' : a.role === 'combobox' ? 'combo box (expanded)' : 'text field';
      body = role + ' ' + (label || a.placeholder || a.name || a.id || '') + (n.value ? ', Value: ' + n.value : '');
    } else if (tag === 'select') body = 'pop up button (focused, collapsed) Choice, Value: ' + n.value;
    else if (tag === 'a') {
      body = 'link ' + label;
      if (a.href) link = new URL(a.href, n.baseURI).href;
    } else if (tag === 'iframe') body = 'web area ' + (a.title ?? '');
    else if (/^h[1-6]$/.test(tag)) { body = 'heading'; children = true; }
    else if (tag === 'p' && !n.querySelectorAll('button, [role="button"]').length) body = 'text ' + label;
    else if (a.role === 'menuitem') body = 'menu item ' + label;
    else if (a.role === 'option') body = 'option (selected) ' + label;
    else if (n === target) body = 'container ' + label;
    else { body = a.role === 'listbox' ? 'list box' : 'container'; children = true; }
    ids.set(n, rows.length + 2);
    rows.push({ depth, body: body.trim(), link });
    if (n === frame && row.child) walk(context.document.body, depth + 1);
    if (children) for (const child of (n._shadow ?? n).childNodes) walk(child, depth + 1);
  }
  for (const child of outer.document.body.childNodes) walk(child, 2);
  const id = ids.get(target), next = ids.get(context.ref('e2'));
  assert.ok(id, row.id);
  function tree(engine, url = outer.location.href) {
    const lines = ['Window: "Cart", App: Safari.', '0 standard window Cart',
      '\t1 ' + (engine ? 'HTML content Description: Cart, URL: ' + url.slice(8) : 'web area Cart, URL: ' + url)];
    for (const [i, r] of rows.entries()) lines.push('\t'.repeat(r.depth) + (i + 2) + ' ' + r.body +
      (r.link ? (engine ? ', Value: ' : ', URL: ') + r.link : ''));
    if (context.document.activeElement === target) lines.push('The focused UI element is ' + id + ' ' + rows[id - 2].body);
    return lines.join('\n');
  }
  // A history change keeps the controls and their numbers. Reload replaces the document.
  const after = row.after ? shop({ html: row.after, url: row.destination, id: row.id }, 2) :
    row.destination && { id, next, glideTree: tree(false, row.destination), engineTree: tree(true, row.destination) };
  return { context, outer, refs, id, next, after, glideTree: tree(false), engineTree: tree(true) };
}

const cache = new WeakMap();
async function turbo(row, { context, outer, refs, after }) {
  const { text, action, option } = row;
  const step = option ? { do: 'select', values: [option] } : action === 'enter' ? { do: 'press', key: 'Enter' } : { do: action };
  const sent = [], cards = [], utility = { world: 'utility', injectedScript: async () => ({ _lastAriaSnapshotForQuery: { refs } }) };
  const objects = new Map();
  const client = { async _sendMayFail(method, { objectId }) {
    const element = objects.get(objectId);
    if (method === 'DOMDebugger.getEventListeners') return { listeners: element.hasAttribute('onclick') ? [{ type: 'click' }] : [] };
    if (method === 'Accessibility.getPartialAXTree') return { nodes: [{ ignored: false, role: { value: 'button' }, name: { value: element._ariaRef.name } }] };
    if (method === 'DOM.describeNode') return { node: { nodeType: element.nodeType } };
    throw Error(method);
  } };
  const main = { url: () => outer.location.href, parentFrame: () => null };
  const frame = { url: () => context.location.href, parentFrame: () => row.child ? main : null, utilityContext: async () => utility,
    _page: { delegate: { _sessionForFrame: () => ({ _client: client }) } } };
  const node = value => {
    const id = String(objects.size);
    objects.set(id, value);
    return { __node: value, _objectId: id, _frame: frame, asElement() { return this; }, async dispose() {} };
  };
  const raw = value => value?.__node ?? value;
  const evaluate = (source, [el, arg]) => {
    const reader = /^\(\[el, arg\]\) => (?:\{ return )?\((?:async )?function (\w+)/.exec(source)?.[1];
    if (reader === 'inspectConsent') return undefined; // No cookie wall on these pages.
    if (reader === 'placeClear') return 'clear';
    if (!cache.has(context)) cache.set(context, new Map());
    const readers = cache.get(context);
    if (!readers.has(source)) readers.set(source, vm.runInContext('(' + source + ')', context));
    return readers.get(source)([raw(el), raw(arg)]);
  };
  utility.evaluateExpression = async (source, _options, args) => evaluate(source, args);
  utility.evaluateExpressionHandle = async (source, _options, args) => node(evaluate(source, args));
  const handleOf = el => {
    const send = kind => async value => { sent.push(kind + (typeof value === 'string' || Array.isArray(value) ? ' ' + value : '')); };
    const handle = { elementHandle: async () => handle, ownerFrame: async () => frame, count: async () => 1, async dispose() {}, evaluate: async () => undefined,
      click: send('click'), check: send('check'), uncheck: send('uncheck'), selectOption: send('select'), fill: send('type') };
    const impl = node(el);
    handle._connection = { toImpl: given => given === handle ? impl : given === frame ? frame : undefined };
    return handle;
  };
  frame.frameElement = async () => handleOf(outer.document.querySelectorAll('iframe')[0]);
  const events = new EventEmitter(), page = { on: events.on.bind(events), off: events.off.bind(events), url: frame.url, mainFrame: () => row.child ? main : frame, isClosed: () => false,
    evaluate: async () => 0, getByRef: ref => handleOf(context.ref(ref)), locator: () => handleOf(context.document.activeElement),
    keyboard: { down: async key => { sent.push('key ' + key); }, up: async () => {}, press: async key => { sent.push('key ' + key); } } };
  const ui = { authenticate: event => event.person === true, present(id, { operation }, _choices, deliver) {
    cards.push(operation.payment); deliver({ id, choice: 'once', person: true }); } };
  const binding = createV3TurnBinding({ source: 'user', session: 'session', turn: 'turn', id: 'request', text }, () => true);
  const ctx = createV3Context({ binding, browser: 'bfixture', ui, confirmPayments: 'requested' });
  let time = 0, number = 1;
  const run = createActionRunner({ check: () => assert.fail('the trusted context checks'), now: () => time, sleep: async ms => { time += ms; },
    // Like Chrome, compare the pinned node's seal with the final read. A
    // missing callback would skip the promo proof even with both AX refs.
    backgroundClick: async (_tab, handle, click) => {
      const { seal } = await trustedRead(handle, inspectElement);
      return click({}, evidence => !!seal && evidence.element === seal);
    },
    snapshot: async () => ({ text: 'No visible changes.', number: ++number }) });
  const tab = { tab: 't1', page, state: { snapshotNo: 1, submitUnconfirmed: false } };
  async function act(ref, command) {
    const before = sent.length, asked = cards.length;
    const result = await run(tab, [{ ref, ...command }], ctx);
    const said = result.lines.join('\n');
    if (cards.length > asked) {
      assert.equal(sent.length, before, said);
      return 'A';
    }
    if (sent.length > before) {
      const wanted = option ? 'select ' + option : action === 'enter' ? 'key Enter' : action;
      assert.deepEqual(sent.slice(before), [wanted], row.id);
      return 'G';
    }
    assert.match(said, /confirmation required through the trusted consent UI/i, row.id + ': ' + said);
    return 'S';
  }
  try {
    const first = await act('e1', step);
    if (row.once && first === 'A') return first + await act('e1', step);
    if (!row.follow) return first;
    time += 1100;
    deliverSnapshot(tab.state, captureSnapshot(tab.state, time));
    if (row.after) {
      ({ context, refs } = after);
      events.emit('framenavigated', frame);
    } else if (row.destination) {
      context.location = new URL(row.destination);
      events.emit('framenavigated', frame);
    }
    return first + await act(row.follow === 'pay' ? 'e2' : 'e1', step);
  } finally { ctx.dispose(); }
}

// Authenticated begin through the production worker bridge. Only transport and worker I/O are fake.
async function bridge(t) {
  const child = new EventEmitter(), endpoint = new EventEmitter();
  child.connected = endpoint.connected = true;
  child.send = frame => queueMicrotask(() => endpoint.emit('message', structuredClone(frame)));
  endpoint.send = frame => queueMicrotask(() => child.emit('message', structuredClone(frame)));
  child.disconnect = () => { child.connected = endpoint.connected = false; endpoint.emit('disconnect'); child.emit('disconnect'); };
  child.unref = () => {};
  const server = serveV3Worker({ channel: endpoint, browser: 'bfixture', async begin() {
    return { call: async () => ({ text: 'fixture' }), delivered: () => true, end: async () => ({ revoked: true, cleanup: [] }) }; } });
  const value = await createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }),
    forkWorker() { queueMicrotask(() => server.ready()); return child; } });
  t.after(() => value.detach());
  return { directHost: value, directBrowser: createV3Frontend(value) };
}

// Wait for the matching reply, without a polling delay per call.
function client([input, output]) {
  let sequence = 0, envelope, pending = '';
  const replies = new Map();
  output.on('data', bytes => {
    pending += bytes;
    const lines = pending.split('\n'); pending = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const reply = JSON.parse(line);
      replies.get(reply.id)?.(reply.result);
      replies.delete(reply.id);
    }
  });
  const call = params => new Promise(resolve => {
    const id = 'matrix-' + ++sequence;
    replies.set(id, resolve);
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }) + '\n');
  });
  return {
    async begin({ text, begin }) {
      const frame = async value => {
        const result = await call({ name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo: value } });
        assert.equal(result?.isError, false, JSON.stringify(result));
        return result;
      };
      envelope ??= JSON.parse((await frame({ event: 'bootstrap' })).content[0].text).sleightTurbo;
      await frame({ ...envelope, event: 'begin', turn: 'turn-' + sequence, text, origin: 'composer', turbo: true, ...begin });
    },
    js: code => call({ name: 'js', arguments: { code } }),
  };
}

async function startGlide(t) {
  let answer;
  const h = await glideFixture(t, { window: { title: 'Cart', app: 'Safari', bundleId: 'com.apple.Safari' }, completeReads: true,
    get paymentChoice() { return answer; },
    relayOptions: { stderr: { write() {} }, clientHost: 'Claude Code', modHost: () => true, confirmPayments: 'requested', ...await bridge(t) } });
  const c = client(h.streams);
  return async function glide(row, { glideTree, id, next, after }) {
    h.nextCell();
    answer = row.once ? 'once' : 'cancel';
    await c.begin(row);
    h.setText(glideTree); await h.acquire();
    // D224. Probe the same focused list at the point where Firefox fell back to
    // typing because no menu opened. The normal named option goes through admission below.
    if (row.action === 'typeAhead') {
      if (selectPayment(id, glideTree)) return 'S';
      await h.safety.request('typeText', h.params([row.option]), h.context());
      assert.equal(h.actions().at(-1)?.method, 'typeText');
      return 'G';
    }
    const act = async number => {
      const sent = h.actions().length, asked = h.cards.length;
      const enter = row.action === 'enter';
      const params = h.params([enter ? 'Return' : number]);
      const extra = row.option ? { verb: 'choose', selectOption: row.option } : {};
      try {
        await h.safety.request(enter ? 'pressKey' : 'click', params, { ...h.context(), ...extra });
      } catch (error) {
        assert.equal(error.code, 'PAYMENT_REQUIRED', row.id + ': ' + error.message);
        assert.equal(h.actions().length, sent);
        if (h.cards.length > asked) return 'A';
        assert.match(error.message, /click this purchase control themselves/);
        return 'S';
      }
      assert.equal(h.actions().length, sent + 1, row.id);
      if (row.option) assert.equal(h.actions().at(-1).params.selectOption, row.option);
      return h.cards.length > asked ? 'AG' : 'G';
    };
    const first = await act(id);
    if (!row.follow) return first;
    h.nextCell();
    if (after) h.setText(after.glideTree);
    await h.acquire();
    return first + await act(row.follow === 'pay' ? after?.next ?? next : after?.id ?? id);
  };
}

// A guard receipt cannot distinguish a card from a manual stop. Always run the relay.
async function startEngine(t) {
  let tree, answer;
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [, , serverIn, serverOut] = streams, clicked = [], cards = [];
  const written = [], app = { getAXState: async () => tree, click: async target => { clicked.push(target); },
    pressKey: async key => { clicked.push(key); } };
  const context = vm.createContext({ cua: { getApp: async () => app }, nodeRepl: { write: value => { written.push(String(value)); } }, setTimeout, clearTimeout });
  const run = code => vm.runInContext(`(async () => { ${code}\n })()`, context);
  let pending = '';
  serverIn.on('data', async bytes => {
    pending += bytes; const lines = pending.split('\n'); pending = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const row = JSON.parse(line);
      if (row.id === undefined) continue;
      if (row.params?.name !== 'js') { serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result: { content: [] } }) + '\n'); continue; }
      written.length = 0; let error;
      const code = row.params.arguments.code.replace(/\blet app\b/g, 'globalThis.app');
      try { await run(code); } catch (caught) { error = caught; }
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result: { isError: !!error,
        content: [{ type: 'text', text: (error ? 'Error: ' + error.message + '\n' : '') + tree + '\n' + written.join('') }],
        _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.Safari' } } } } }) + '\n');
    }
  });
  const relay = createRelay({ clientIn: streams[0], clientOut: streams[1], serverIn, serverOut, inputLease: { acquire: () => 'fixture', renew() {}, grant() {}, release() {}, close() {} }, changeReview: false, idleTurnEndMs: 0,
    clientHost: 'Claude Code', modHost: () => true, confirmPayments: 'requested', stderr: { write() {} }, ...await bridge(t),
    paymentCard: { ask(value) { cards.push(value); return Promise.resolve(answer); }, close() {} } });
  t.after(() => { relay.dispose(); streams.forEach(stream => stream.destroy()); });
  const c = client(streams);
  return async function engine(row, fixture) {
    tree = fixture.engineTree;
    const { id, next, after } = fixture;
    answer = row.once ? 'once' : 'cancel';
    await c.begin(row);
    const read = await c.js('let app = await cua.getApp("Safari");');
    assert.ok(!read.isError, JSON.stringify(read.content));
    async function act(number) {
      const before = clicked.length, asked = cards.length;
      // The engine has no choose/check. Type the unique initial on the focused closed list,
      // or click the unchecked checkbox. Never treat opening a list as selecting its option.
      const key = row.option ? row.option[0].toLowerCase() : row.action === 'enter' ? 'Return' : undefined;
      const command = key ? 'await app.pressKey(' + JSON.stringify(key) + ');' : 'await app.click(' + number + ');';
      const result = await c.js(command);
      if (cards.length > asked) {
        assert.equal(clicked.length, before);
        return 'A';
      }
      if (result.isError && /stopped this payment before it was sent.*pay by hand/i.test(result.content[0]?.text)) {
        assert.equal(clicked.length, before);
        return 'S';
      }
      assert.deepEqual(clicked.slice(before), [key ?? number], row.id + ': ' + JSON.stringify(result.content).slice(0, 300));
      return 'G';
    }
    const first = await act(id);
    if (row.once && first === 'A') return first + await act(id);
    if (!row.follow || first !== 'G') return first;
    if (after) {
      tree = after.engineTree;
      const read = await c.js('await app.getAXState();');
      assert.ok(!read.isError, JSON.stringify(read.content));
    }
    return first + await act(row.follow === 'pay' ? after?.next ?? next : after?.id ?? id);
  };
}

// Step 1a. These adapters only collect facts. Neither the expected answer nor the
// legacy path's receipt is an input. The AX adapters can read only their own wire text.
const clean = text => (text ?? '').replace(/\s+/g, ' ').trim();
const orderReader = new vm.Script('(() => { ' + moneyFigures + '; return ' + pricedOrder + '; })()');
// Both readers count every button, including disabled ones, in tree order.
// A block ends at the next sibling. Keep only the outermost single-button
// ancestor of the target and report when it is the page itself.
function blocks(lines) {
  let count = 0, ancestors, through, heading, section;
  const stack = [];
  function close(depth) {
    while (stack.length > depth) {
      const block = stack.pop();
      block.buttons = count - block.before;
      block.end = lines.length;
    }
  }
  return {
    enter(depth) { close(depth); stack.push({ start: lines.length, before: count }); },
    heading() { heading = lines.length; },
    see(selected, role) {
      if (selected) {
        ancestors = stack.slice();
        section = heading;
        if (role === 'button') through = lines.length;
      }
      if (role === 'button') count++;
    },
    facts() {
      close(0);
      const block = ancestors?.find(b => b.buttons === 1);
      if (!block) return {};
      // A heading begins a new section, even with a single button on the page.
      const start = section >= block.start ? section : block.start;
      return { group: lines.slice(start, through ?? block.end),
        pageGroup: block === ancestors[0] && ancestors.length === 2 && section === undefined };
    },
  };
}

function domFacts({ context, outer }, ref) {
  const target = context.ref(ref);
  const priced = orderReader.runInContext(context);
  const read = (node, key) => typeof node?.[key] === 'function' ? node[key].bind(node) : node?.[key];
  // HTML default button is the first submitter in tree order with this form owner.
  const submitter = target.form && Array.from(target.form.elements).find(el => el.type === 'submit');
  const lines = [], controls = [], fields = [];
  const scope = blocks(lines);
  let selected, defaultButton, typedAmount = false;
  function visible(n) {
    if (n.nodeType === 3) return n.textContent;
    if (!n.checkVisibility()) return '';
    const css = side => n.getAttribute('data-' + side);
    return clean([css('before'), n.getAttribute('alt'),
      ...Array.from((n.shadowRoot ?? n).childNodes, visible), css('after')].join(' '));
  }
  function visit(n, depth = 0) {
    scope.enter(depth);
    if (n.nodeType === 3) { lines.push(clean(n.textContent)); return; }
    if (!n.checkVisibility()) return;
    const tag = n.localName, attr = key => n.getAttribute(key);
    if (tag === 'iframe') { if (attr('title')) fields.push(attr('title')); return; }
    if (/^h[1-6]$/.test(tag)) scope.heading();
    const input = tag === 'input' && n.type !== 'submit';
    if (input) {
      fields.push([attr('autocomplete'), attr('aria-label'), attr('name'), attr('id')].join(' '));
      if (attr('readonly') !== null) lines.push(n.value);
      else if (n.type !== 'password' && /\p{Sc}/u.test(n.value)) typedAmount = true;
    }
    if (n === target || n._ariaRef || tag === 'a') {
      const role = n._ariaRef?.role ?? attr('role') ?? (tag === 'a' ? 'link' : input ? n.type : tag);
      const name = n._ariaRef?.name ?? attr('aria-label') ?? (n.labels?.length ? clean(n.labels[0].textContent) : visible(n));
      const shown = tag === 'input' && !input ? n.value : tag === 'select' ? n.selectedOptions[0].textContent : visible(n);
      const control = { name: tag === 'select' ? shown : name, shown, role, descriptionOnly: !!name && !shown,
        disabled: n.matches(':disabled'), href: attr('href') };
      if (role === 'button' || role === 'link') control.pricedOrder = priced(n, read, role === 'button');
      if (n === target) selected = control;
      if (n === submitter) defaultButton = control;
      controls.push(control);
      if (!input) lines.push(shown);
      scope.see(n === target, role);
      return;
    }
    if (tag === 'p' && !n.querySelectorAll('button, [role="button"]').length) { lines.push(visible(n)); return; }
    for (const child of (n.shadowRoot ?? n).childNodes) visit(child, depth + 1);
  }
  visit(outer.document.body);
  if (context !== outer) visit(context.document.body);
  return { source: 'dom', site: context.location.origin, page: context.location.href, id: ref,
    control: selected, later: controls.slice(controls.indexOf(selected) + 1), controls, fields, lines,
    defaultButton: defaultButton ?? null, typedAmount, ...scope.facts(),
    suggestion: target.getAttribute('aria-expanded') === 'true' && !!target.getAttribute('aria-activedescendant'),
    structured: !!context.document.querySelectorAll('[data-payment-amount]').length };
}

function axFacts(source, tree, id) {
  const controls = [], fields = [], lines = [];
  let selected;
  const scope = blocks(lines);
  scope.enter(0);
  for (const line of tree.split('\n')) {
    const match = /^\t{2,}(\d+) (.+)$/.exec(line);
    if (!match) continue;
    const [, number, body] = match;
    const depth = line.indexOf(number);
    scope.enter(depth - 1);
    const [, role, flags, description, name = '', href] =
      /^(pop up button|text field|web area|combo box|menu item|\w+)( \([^)]+\))?( Description:)? ?(.*?)(?:, (?:URL|Value): (https?:\/\/\S+))?$/.exec(body);
    if (role === 'heading') scope.heading();
    if (role === 'text field' || role === 'web area') {
      if (role !== 'web area' || name) fields.push(name);
      if (name.includes('Value: ')) lines.push(name.split('Value: ')[1]);
    } else if (name) {
      lines.push(name);
    }
    if (role === 'text') continue;
    scope.see(+number === id, role);
    const control = { role, name, descriptionOnly: !!description, disabled: !!flags?.includes('disabled'), href };
    if (+number === id) selected = control;
    controls.push(control);
  }
  // Only the escaped driver format can attest the site's address.
  const page = source === 'glide' ? /^\t1 web area .*?, URL: (\S+)$/m.exec(tree)?.[1] : undefined;
  return { source, page, ...scope.facts(), axTree: tree, suggestion: /combo box \(expanded\)/.test(tree) && /option \(selected\)/.test(tree),
    site: page && new URL(page).origin, id, control: selected, controls,
    later: controls.slice(controls.indexOf(selected) + 1), fields, lines, native: /^\t1 sheet\b/m.test(tree) };
}

function observe(source, fixture, row, second = false) {
  const page = second && fixture.after || fixture;
  const next = second && row.follow === 'pay';
  const facts = source === 'dom' ? domFacts(page.context ? page : fixture, next ? 'e2' : 'e1') :
    axFacts(source, page[source + 'Tree'], next ? page.next : page.id);
  if (second && source === 'dom' && row.destination) facts.page = row.destination;
  let action = { kind: row.action };
  if (row.option) {
    if (source === 'engine') action = { kind: 'letter', key: row.option[0].toLowerCase() };
    else action = { kind: source === 'dom' ? 'select' : row.action, option: row.option };
  } else if (source === 'engine' && row.action === 'check') action.kind = 'click';
  return { ...facts, action };
}

// By value in a fresh global with only the two existing pure figure helpers.
const isolated = vm.runInNewContext([moneyFigures, moneyConflicts, decidePayment].join('\n') + '\ndecidePayment');
function decide({ axTree, ...facts }, input) {
  const turn = paymentTurn(input, axTree);
  const args = JSON.stringify([facts, turn]);
  const result = decidePayment(facts, turn);
  assert.equal(JSON.stringify([facts, turn]), args);
  const [page, message] = JSON.parse(args);
  assert.equal(JSON.stringify(isolated(page, message)), JSON.stringify(result));
  return result;
}

const request = { now: 1000, id: 'turn-1', turbo: true, setting: 'requested', text: noAmount };

export { shop, turbo, startGlide, startEngine, domFacts, axFacts, observe, decide, request, noAmount };
