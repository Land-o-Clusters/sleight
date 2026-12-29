import { moneyFigures } from '../payment-figures.mjs';

// The engine embeds this exact one-argument predicate in its reviewed guard and REPL setup.
export const enginePaymentWords = text => /\b(?:pay|payment|purchase|buy|checkout|donate|subscribe|place order|complete order|order now|book now|upgrade|send money|charge)\b/i.test(text ?? '');

// Turbo's isolated readers need a hoisted declaration and can ask if checkout is the only payment word.
export function paymentWords(text, checkoutOnly = false) {
  const words = String(text ?? '').match(/\b(?:pay|payment|purchase|buy|checkout|donate|subscribe|place order|complete order|order now|book now|upgrade|send money|charge)\b/gi);
  return !!words && (!checkoutOnly || words.every(word => word.toLowerCase() === 'checkout'));
}

// Both utility reads use the gate's positive-price test in the control's own frame.
// This evidence can only raise risk. It never supplies a term or marks the whole form.
export function pricedOrder(node, read, button = true) {
  const attr = key => read(node, 'getAttribute')(key);
  // A link without a destination can act as an order button.
  if (!button && !/^\s*(?:#|javascript:|$)/i.test(attr('href') ?? '')) return false;
  const root = read(node, 'getRootNode')?.(), ns = read(node, 'namespaceURI');
  const refs = (attr('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
  const labelled = refs.map(id => read(read(root, 'getElementById')?.(id), 'textContent')).join(' ');
  const visible = read(node, 'localName') === 'input' ? read(node, 'value') || attr('alt')
    : ns && ns !== 'http://www.w3.org/1999/xhtml' ? read(node, 'textContent') : read(node, 'innerText') ?? read(node, 'textContent');
  const labels = [visible, labelled.trim() || attr('aria-label') || visible || attr('title')];
  if (!labels.some(label => /\b(?:place your|(?:submit|confirm|complete)(?: your)?) order\b/i.test(label?.replace(/\s+/g, ' ')))) return false;
  const lines = (read(read(read(node, 'ownerDocument'), 'body'), 'innerText') ?? '').split('\n');
  if (visible) lines.push(visible);
  // The document omits shadow text. Include only roots enclosing this control.
  for (let at = root; read(at, 'nodeType') === 11; at = read(read(at, 'host'), 'getRootNode')?.())
    for (const child of read(at, 'childNodes')) {
      if (read(child, 'nodeType') === 3) lines.push(read(child, 'textContent'));
      else if (read(child, 'nodeType') === 1 && getComputedStyle(child).display !== 'none')
        for (const line of (read(child, 'innerText') ?? '').split('\n')) lines.push(line);
    }
  for (let i = 0; i < lines.length; i += 200)
    if (moneyFigures(lines.slice(i, i + 200)).figures.some(f => (f.cur || f.value === Infinity) && f.value > 0.005)) return true;
  return false;
}
