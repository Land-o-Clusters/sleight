// Installed before page scripts in the click shield and by value in the
// utility reader. Only a digest of page evidence crosses between worlds.
export function paymentSeal() {
  const bind = fn => Function.prototype.call.bind(fn);
  const getter = (type, key) => bind(Object.getOwnPropertyDescriptor(type.prototype, key).get);
  const first = getter(Node, 'firstChild'), next = getter(Node, 'nextSibling'), type = getter(Node, 'nodeType');
  const tag = getter(Element, 'localName'), text = getter(Node, 'textContent'), shadow = getter(Element, 'shadowRoot');
  const body = getter(Document, 'body'), owner = getter(Node, 'ownerDocument'), value = getter(HTMLInputElement, 'value');
  const area = getter(HTMLTextAreaElement, 'value'), prev = getter(Node, 'previousSibling');
  const inputType = getter(HTMLInputElement, 'type'), selected = getter(HTMLSelectElement, 'value');
  const attr = bind(Element.prototype.getAttribute), slots = bind(HTMLSlotElement.prototype.assignedNodes);
  const exec = bind(RegExp.prototype.exec), visible = bind(Element.prototype.checkVisibility);
  const visibility = { __proto__: null, checkOpacity: true, checkVisibilityCSS: true };
  const Observer = globalThis.MutationObserver;
  const observe = Observer && bind(Observer.prototype.observe), pending = Observer && bind(Observer.prototype.takeRecords);
  const disconnect = Observer && bind(Observer.prototype.disconnect);
  const imul = Math.imul, code = bind(String.prototype.charCodeAt);
  // Include money throughout the page, even after the button. In the
  // selected block also bind the words between the last heading and the
  // button. Changes in other blocks (chat, timers) need not cancel a click.
  const money = /\p{Sc}|円|\b(?:tip|fee|donation|price|pay|due|cost|charge|amount|total|Rs|USD|EUR|GBP|CAD|AUD|NZD|JPY|CNY|INR|CHF|SEK|NOK|DKK|MXN|BRL|HKD|SGD|KRW|RUB|PLN|CZK|TRY|ZAR|AED|SAR|THB|ILS|PHP|IDR|VND|NGN|TWD|dollars?|euros?|pounds?|yen|bucks)\b/iu;
  const number = /\p{Nd}/u, symbol = /\p{Sc}|円/u;
  // A cell may contain only a figure. Ignore gaps between the decimal and cents.
  const bare = /^\s*\p{Nd}[\p{Nd}.,\s]*[.,]\s*\p{Nd}\s*\p{Nd}\s*$/u;
  // "Due date", "Total guests" and "Cost center" name something else.
  const other = /^(?:due date|total (?:guests|items)|cost cent(?:er|re)|(?:delivery )?cost code|weight(?: \(pounds\))?|max(?:imum)? price)$/iu;
  // Inspect only an adjacent unit or caption. A neighbouring price
  // already has a number, and a separate control owns its own label.
  const beside = (node, step) => {
    for (let n = step(node); n; n = step(n)) {
      if (type(n) === 8) continue;
      if (type(n) === 1 && !exec(/^(span|b|strong|em|small|i|div|p)$/, tag(n))) return false;
      const s = text(n);
      if (exec(/\S/, s)) return !exec(number, s) && !!exec(money, s);
    }
    return false;
  };
  const fieldAmount = (node, s, label) => {
    if (exec(symbol, s)) return true;
    if (!exec(number, s) || !exec(/[^0.,\s]/, s)) return false;
    const caption = label || attr(node, 'aria-label') || '';
    if (exec(money, s)) return true;
    if (exec(other, caption)) return false;
    return !exec(number, caption) && !!exec(money, caption) ||
      beside(node, prev) || beside(node, next);
  };
  const ignore = /^(script|style|noscript|template)$/, inline = /^(span|i|b|strong|em|small|sup|sub|slot)$/;
  const heading = /^h[1-6]$/;
  const hash = s => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = imul(h ^ code(s, i), 16777619);
    return h + ':' + s.length;
  };
  const shown = node => visible(node, visibility);
  function stamp(el, blockDepth, watch) {
    let live, dirty = false;
    const remember = (node, get, before) => { live = { node, get, before, next: live }; };
    let product = '', prices = '', pieces = '', last, found = false, count = 0;
    const flush = () => {
      // The product is bound separately. Elsewhere a rating or a help
      // link mentioning payment is not a figure.
      if (pieces && (exec(symbol, pieces) || exec(bare, pieces) || exec(number, pieces) && exec(money, pieces))) {
        const on = shown(last);
        if (watch) remember(last, shown, on);
        prices += (on ? '\n+' : '\n-') + pieces;
      }
      pieces = '';
    };
    function walk(n, depth, parent) {
      if (++count > 40000 || depth > 160) throw 'incomplete order';
      const kind = type(n);
      if (kind === 3) {
        const s = text(n);
        last = parent;
        pieces += ' ' + s;
        if (!found) product += s;
        return;
      }
      if (kind !== 1) return;
      const name = tag(n);
      if (exec(ignore, name)) return;
      const line = !exec(inline, name);
      if (line && pieces) flush();
      // Shops often raise the cents instead of printing a decimal point.
      if (name === 'sup' && exec(/\p{Nd}\s*$/u, pieces) && exec(/^\s*\p{Nd}{2}\s*$/u, text(n))) pieces += '.';
      if (!found && (depth === blockDepth || exec(heading, name))) product = '';
      if (n === el) found = true;
      if (name === 'input' && inputType(n) !== 'password' || name === 'select' || name === 'textarea') {
        const get = name === 'select' ? selected : name === 'textarea' ? area : value;
        last = n;
        const s = get(n);
        pieces += s;
        if (name !== 'select' && fieldAmount(n, s)) prices += '\nfield ' + s;
        if (watch) remember(n, node => hash(get(node)), hash(s));
      }
      const marked = attr(n, 'data-payment-amount');
      if (marked !== null) prices += '\n' + marked;
      const assigned = name === 'slot' && slots(n, { flatten: true });
      if (assigned && assigned.length) {
        for (let i = 0; i < assigned.length; i++) walk(assigned[i], depth + 1, n);
      } else {
        const root = shadow(n);
        if (root) dirty = true; // Manual slot assignment need not mutate the document.
        else if (watch) remember(n, shadow, null);
        for (let c = first(root ?? n); c; c = next(c)) walk(c, depth + 1, n);
      }
      if (line && pieces) flush();
    }
    walk(body(owner(el)), 0);
    if (!found) return;
    const digest = hash(product + '\u0000' + prices);
    if (watch) {
      // Reuse the walk only between unchanged events of this very press.
      // takeRecords sees writes in the same task. Values, CSS visibility
      // and attaching a shadow root can change without observer records.
      const observer = Observer && !dirty && new Observer(() => { dirty = true; });
      if (observer) observe(observer, owner(el), { __proto__: null, subtree: true, attributes: true, characterData: true, childList: true });
      watch.close = () => { if (observer) disconnect(observer); };
      watch.same = () => {
        if (!observer || pending(observer).length) dirty = true;
        for (let p = live; !dirty && p; p = p.next) if (p.get(p.node) !== p.before) dirty = true;
        return !dirty || stamp(el, blockDepth) === digest;
      };
    }
    return digest;
  }
  return { stamp, fieldAmount };
}
