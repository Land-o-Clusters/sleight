import { paymentSeal } from './payment-seal.mjs';

// One synchronous walk in the pinned element's utility world. Use native
// getters even on forms, whose named controls can shadow DOM properties.
export function readPaymentFacts(el, values, read, inspectNames = true) {
  const doc = read(el, 'ownerDocument'), body = read(doc, 'body'), view = read(doc, 'defaultView');
  const lines = [], controls = [], fields = [], unknown = new Set();
  const getter = (type, key) => Object.getOwnPropertyDescriptor(type.prototype, key).get;
  const children = getter(Node, 'childNodes'), tagOf = getter(Element, 'localName'), shadowOf = getter(Element, 'shadowRoot');
  const nodeType = getter(Node, 'nodeType'), attr = (n, key) => Element.prototype.getAttribute.call(n, key) ?? '';
  const clean = s => (s ?? '').replace(/\s+/g, ' ').trim(), style = read(view, 'getComputedStyle');
  const owner = read(el, 'form'), options = [];
  let control, defaultButton = null, group, pageGroup, position, heading, section, previous, typedAmount = false;
  let count = 0, size = 0, buttons = 0, targetDepth, blockDepth, canvases = 0;
  const rect = Element.prototype.getBoundingClientRect, inner = getter(HTMLElement, 'innerText');
  const push = (text, block) => {
    if (!text?.trim()) { if (text && block === previous && lines.length) lines[lines.length - 1] += ' '; return; }
    if ((size += text.length) > 250000) { unknown.add('cut'); return; }
    if (block !== previous) { previous = block; lines.push(''); }
    lines[lines.length - 1] = (lines.at(-1) + text).replace(/\s+/g, ' ').replace(/(\p{Sc}) (?=\d)/gu, '$1');
  };
  const { fieldAmount } = paymentSeal();
  function visit(n, parent, depth) {
    if (++count > 40000 || depth > 160 || size > 250000) { unknown.add('cut'); return; }
    const node = nodeType.call(n);
    if (node === 3) {
      const text = n.textContent;
      // A clipped label cannot prove the item. Keep figures even when
      // the page places them out of sight, so they can still raise risk.
      if (inspectNames && /\p{L}/u.test(text)) {
        const container = n.parentElement;
        if (container && style(container).display !== 'contents') {
          const box = rect.call(container);
          if (box.width <= 1 || box.height <= 1 || box.right + view.scrollX <= 0 || box.bottom + view.scrollY <= 0 ||
              parseFloat(style(container).fontSize) <= 1) {
            if (/[\d\p{Sc}]/u.test(text)) unknown.add('clipped figure');
            return;
          }
        }
      }
      return push(text, parent);
    }
    if (node !== 1) return;
    const tag = tagOf.call(n);
    if (/^(?:script|style|noscript|template|option)$/.test(tag)) return;
    const type = /^(?:input|button)$/.test(tag) ? read(n, 'type') : '';
    const submit = owner && !defaultButton && /^(?:submit|image)$/.test(type) && read(n, 'form') === owner;
    const css = style(n);
    if (css.display === 'none' || !Element.prototype.checkVisibility.call(n, { checkOpacity: true, checkVisibilityCSS: true }) && css.display !== 'contents') {
      if (submit) unknown.add('hidden default');
      return;
    }
    if (tag === 'iframe' || tag === 'frame') { fields.push(attr(n, 'title')); unknown.add('frame'); return; }
    const field = tag === 'textarea' || tag === 'input' && !/^(?:submit|image|button|reset)$/.test(type);
    const role = attr(n, 'role') || (tag === 'a' ? 'link' : tag === 'button' || tag === 'input' && !field ? 'button' :
      field ? type || 'text area' : tag === 'select' ? 'pop up button' : '');
    const start = lines.length, before = buttons, inside = !control, priorCanvas = canvases;
    if (tag === 'canvas') canvases++;
    if (/^h[1-6]$/.test(tag)) heading = start;
    if (role === 'button') buttons++;
    if (n === el || field || tag === 'select' || /^(?:button|link|menuitem|checkbox|radio|switch|combobox|tab|slider)$/.test(role) || submit) {
      const refs = attr(n, 'aria-labelledby').trim();
      const labelled = refs && refs.split(/\s+/).map(id => read(read(read(n, 'getRootNode')(), 'getElementById')(id), 'textContent')).join(' ');
      // HTML labels can only point here by ID or by wrapping the control.
      // Asking every button for labels otherwise rescans the whole catalog.
      const labels = (attr(n, 'id') || Element.prototype.closest.call(n, 'label')) && read(n, 'labels');
      const value = (tag === 'input' || tag === 'textarea') && type !== 'password' ? read(n, 'value') : '';
      const shown = clean(field ? '' : tag === 'input' ? value : tag === 'select' ?
        read(read(n, 'selectedOptions')?.[0], 'textContent') : n instanceof HTMLElement ? inner.call(n) : read(n, 'textContent'));
      const extra = role === 'button' && read(n, 'children')?.length ? Array.from(read(n, 'querySelectorAll')('img[alt],[aria-label]'),
        child => attr(child, 'aria-label') || attr(child, 'alt')).join(' ') : '';
      const name = clean(labelled || attr(n, 'aria-label') || (labels?.length && Array.from(labels, l => read(l, 'innerText')).join(' ')) ||
        (shown + ' ' + extra).trim() || attr(n, 'alt') || attr(n, 'title') || attr(n, 'placeholder'));
      const current = { name, shown, at: start, role: role || tag, disabled: Element.prototype.matches.call(n, ':disabled') ||
        attr(n, 'aria-disabled') === 'true', href: attr(n, 'href') || attr(n, 'xlink:href') || undefined, descriptionOnly: !!name && !shown };
      if (n === el) {
        control = current; targetDepth = depth; position = start; section = heading;
        if (tag === 'select' && values) for (const o of read(n, 'options')) {
          const label = read(o, 'label') ?? read(o, 'textContent');
          if (values.includes(read(o, 'value')) || values.includes(label)) options.push(label);
        }
      }
      if (submit) defaultButton = current;
      controls.push(current);
      if (field) {
        if (n === el) current.fieldIndex = fields.length;
        fields.push([attr(n, 'autocomplete'), name, attr(n, 'name'), attr(n, 'id')].join(' '));
        if (tag === 'input' && /\p{Sc}/u.test(value) && Element.prototype.hasAttribute.call(n, 'readonly')) push(value, n);
        else if (fieldAmount(n, value, name)) typedAmount = true;
      } else push(shown, n);
      return;
    }
    const shadow = shadowOf.call(n);
    if (!shadow && tag.includes('-')) unknown.add('component');
    const block = /^(?:inline|contents)/.test(css.display) ? parent : n;
    if (tag === 'br') { previous = null; return; }
    const slotted = tag === 'slot' && HTMLSlotElement.prototype.assignedNodes.call(n, { flatten: true });
    for (const child of slotted?.length ? slotted : children.call(shadow ?? n)) {
      visit(child, block, depth + 1);
      if (unknown.has('cut')) break;
    }
    if (inside && control && buttons === before + 1) {
      blockDepth = depth;
      if (canvases > priorCanvas) unknown.add('canvas');
      pageGroup = n === body && !group && section === undefined;
      group = lines.slice(Math.max(start, section ?? 0), control.role === 'button' ? position + 1 : undefined).map(clean);
    }
  }
  visit(body, body, 0);
  if (!control) unknown.add('target');
  if (read(view, 'parent') && read(view, 'parent') !== view) unknown.add('outer page');
  const structured = !!read(doc, 'querySelectorAll')('[data-payment-amount],[itemprop="amount"],[name="amount"],[aria-label="amount" i]').length || lines.some(line => /^amount\s*:/i.test(line));
  return { blockDepth, targetDepth, lines: lines.map(clean), controls, fields, control, position, later: controls.slice(controls.indexOf(control) + 1),
    defaultButton, group, pageGroup, typedAmount, structured, options, unknown: [...unknown],
    suggestion: attr(el, 'aria-expanded') === 'true' && !!attr(el, 'aria-activedescendant') };
}
readPaymentFacts.helpers = [paymentSeal];
