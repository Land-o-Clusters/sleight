import { directPurchaseRequest, messageNamesItem } from './payment-gate.mjs';
import { moneyFigures, moneyConflicts } from './payment-figures.mjs';

// directPurchaseRequest depends on host constants. Send its verdict with the
// authenticated message so the guard needs only the decision and figure helpers.
export function paymentTurn(turn, tree) {
  const text = typeof turn.text === 'string' ? turn.text : '';
  const words = text.replace(/\bhttps?:\/\/\S+/gi, ' ');
  const exact = /^pay "[^"]+" for "([^"]+)" to "[^"]+" with "[^"]+"$/i.exec(words.trim())?.[1];
  const direct = directPurchaseRequest(text, turn.turbo === false);
  const quotes = moneyFigures(words.split('\n'), false).figures.filter(f => f.cur);
  const before = quotes.length ? words.normalize('NFKC').split(quotes[0].text)[0] : '';
  const verb = /\b(?:buy|purchase|order|pay|book|renew|donate|subscribe to|get me)\s+/i.exec(before);
  const clause = verb && before.slice(verb.index + verb[0].length).trim();
  const item = exact || clause || (verb ? words.replace(verb[0], ' ') : words);
  const named = tree === undefined ? undefined : messageNamesItem(item, tree, { all: true, native: true });
  const embedded = !exact && verb && /[:"“]/.test(before.slice(0, verb.index));
  return { ...turn, direct, named, quotes, item, exact, clause, embedded };
}

// The host owns the turn and applies effects at dispatch. Fresh observations
// carry rendered terms, control and field labels, never secrets or URLs as text.
// group is the largest block containing the target and exactly one button.
// pageGroup means only the whole page was available. Open defers to the old gate.
export function decidePayment(observation, turn) {
  const { action, control, fields = [], controls = [], later = [], lines = [],
    source, site, page, id, native, structured } = observation;
  const { kind, option } = action;
  const { now, setting, allow, spent } = turn;
  const clean = s => (s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const labels = c => [...new Set([clean(c?.name), clean(c?.shown)].filter(Boolean))];
  const go = (reason, effects = {}) => ({ verdict: 'go', reason, effects });
  const stop = (reason, missing) => ({ verdict: 'stop', reason, ...(missing && { missing }) });
  const ask = (reason, details = {}) => turn.declined ? stop('declined') :
    turn.cardAvailable === false ? stop('card unavailable') : { verdict: 'ask', reason, ...details };
  const open = reason => ({ verdict: 'open', reason, defer: 'legacy' });

  // D157. Non-activating keys and reads outside a page or sheet do not pay.
  if (kind === 'key' && /^(?:Tab|Escape|Arrow(?:Up|Down|Left|Right))$/i.test(action.key)) return go('navigation key');

  // D223. The adapter also verifies the window, menu and document seals.
  const read = observation.read;
  if (observation.changed || read && (read.id !== id || read.role !== control?.role || read.name !== control?.name))
    return stop('read again', 'stable target');
  if (observation.missing || observation.cut)
    return ask('incomplete read', { missing: 'page' });

  // D157. The amount reader can receive the symbol, integer and fraction
  // on successive text nodes. Retain the original lines for item matching.
  const joinPrices = lines => lines.join('\n').replace(/(\p{Sc})\s*\n\s*(?=\d)/gu, '$1')
    .replace(/(\d)\n([.,]\d{2}\b)/g, '$1$2').split('\n');
  const amounts = joinPrices(lines);
  if (observation.outside) return go('outside payment surface');
  if (observation.unknown?.length) return open('incomplete facts');
  const cardField = s => /\b(?:cc-(?:number|exp|csc)|cardnumber|credit card|debit card|card (?:number|payment)|cvv|cvc)\b/i.test(s);
  const card = fields.some(cardField);
  const positive = f => (f.cur || f.value === Infinity) && f.value > 0.005;
  // Without a request or an approval there is no price to match. The first
  // positive figure establishes risk. Never truncate a comparison or a spend.
  const riskOnly = source === 'dom' && (turn.direct === false || turn.quotes?.length === 0) && !allow && !spent;
  const prefix = riskOnly && amounts.length > 200 && moneyFigures(amounts.slice(0, 200)).figures;
  const figures = prefix && prefix.some(positive) ? prefix : moneyFigures(amounts).figures;
  const priced = figures.some(positive);
  const priceHint = priced || lines.some(s => /\btotal\s+(?:\p{L}+\s*)?[1-9]\d*/iu.test(s)) ||
    figures.some(f => f.value > 0 && !f.cur);
  // Completion verbs describe commitments. A question about an order or an
  // order identifier does not submit it. Evidence in either label counts.
  const informational = s => /\?|order (?:number|details|received|for approval)\b/i.test(s);
  const order = s => !informational(s) &&
    (/\b(?:place|submit|confirm|complete|finish|send|finalize)(?: [\p{L}-]+){0,3} order\b/iu.test(s) ||
      /^order(?:$| now\b|[ !(.]*\p{Sc})/iu.test(s));
  const purchase = s => order(s) ||
    /\b(?:pay|buy|purchase|donate|authorize payment|send money|charged|charge card)\b/i.test(s) ||
    /\b(?:make|schedule|send|confirm|submit|process|complete|authorize)(?: a| the| your)? (?:payment|transfer|reservation|bid|upgrade)$/i.test(s) ||
    /\b(?:add funds|top up|charge|complete booking)$/i.test(s) || card && /\bconfirm booking$/i.test(s) ||
    (priced || card) && (/\b(?:subscribe|renew|rent|upgrade|reserve|book)(?: now)?$/i.test(s) ||
      /\b(?:submit|confirm) [\p{L} -]*fee$|^rent\b.*\p{Sc}/iu.test(s));
  const navigates = c => c?.role === 'link' && c.href && !/^(?:#|javascript:)|#$/i.test(c.href) && !c.listener;
  const button = c => !c.disabled && !navigates(c) && /^(?:button|link|menu item|menuitem)$/i.test(c.role);
  const commits = c => button(c) && labels(c).some(purchase);
  const paymentPage = card || controls.some(commits);
  const context = paymentPage || figures.length > 0 || priceHint;

  // D214, D219, D224. A catalog price suffices for the typing fallback,
  // not for a point. The engine's letter does not identify a chosen option.
  if (kind === 'point') return paymentPage ? stop('use the control number', 'target') : go('point');
  if (kind === 'letter' && source === 'engine' && control?.role === 'pop up button')
    return { ...go('closed list'), missing: 'chosen option',
      ...(context && { open: 'closed-list letter on a payment page' }) };
  if (kind === 'typeAhead' && source === 'glide' && context) return stop('use the open list');
  if (kind === 'key' && context) return ask('unresolved key', { missing: 'key target' });
  if (!control || control.unreadable) return ask('unknown control', { missing: 'target' });
  const chosen = kind === 'select' || kind === 'typeAhead';
  const names = chosen ? [option, ...(action.intermediate ?? [])].map(clean) : labels(control);
  const field = /^(?:.* field|text area|text|number|search|email|tel|url|password|combo box|combobox)$/i.test(control.role);
  const choice = /^(?:check ?box|radio(?: button)?|switch|slider|tab|pop up button)$/i.test(control.role);
  if (!chosen && field && kind !== 'enter') return go('edit field');
  // Keep Enter on a card field guarded even on a scripted checkout without a form.
  // Only the DOM can rule out submission for an ordinary edit. AX may lack the owner.
  if (kind === 'enter' && field && action.implicit === false && control.fieldIndex !== undefined &&
      !cardField(fields[control.fieldIndex])) return go('field');
  // A choice or an active suggestion can still submit its owning form.
  if (kind === 'enter' && (choice || field) && observation.defaultButton && commits(observation.defaultButton))
    return ask('purchase submitter');
  if (!chosen && choice && !names.some(s => order(s) || /\b(?:authorize|agree to pay|charge|pay now|buy now)\b/i.test(s)))
    return go('choice');

  // HTML implicit submission. AX rarely knows the form owner. A single
  // possible purchase submitter is sufficient to protect Enter, never to
  // authorize an unobserved default from a message.
  let submit = false;
  if (kind === 'enter' && field) {
    if (observation.suggestion) return go('accept suggestion');
    const target = observation.defaultButton;
    if (target?.disabled) return go('disabled default');
    if (target) {
      if (/^(?:search|log in|sign in)$/i.test(clean(target.name))) return go('ordinary submitter');
      if (context) return open('unknown submitter');
    }
    if (target === undefined && controls.some(commits)) {
      const neighbours = controls.filter(c => button(c) && observation.group?.includes(c.name));
      if (neighbours.length === 1 && !commits(neighbours[0]) && /^(?:search|log in|sign in)$/i.test(clean(neighbours[0].name)))
        return go('separate form');
      return ask('possible purchase submitter', { missing: 'form owner' });
    }
    submit = card;
    if (!submit) return go('field');
  }
  if (!submit && !names.length) return context ? open('unnamed control') : go('unnamed control');
  if (!submit && names.includes('')) return ask('unnamed option', { missing: 'chosen option' });
  const pays = names.some(purchase) || !chosen && control.pricedOrder && !names.some(informational);
  if (chosen && !pays) return go('ordinary option');

  // D225. If the source has both labels, neither can contradict the other.
  // A description alone cannot establish the visible label on a promo control.
  const apply = /^apply(?: (?:promo(?: code)?|code|coupon|voucher|discount))?$/i;
  if (names.some(s => /^apply\b/i.test(s)) && (card || later.some(c => labels(c).some(purchase)))) {
    const separate = later.some(c => c.role === 'button' && !c.disabled && !c.descriptionOnly &&
      labels(c).length && labels(c).every(purchase));
    if (!control.descriptionOnly && names.every(s => apply.test(s)) && separate)
      return go('promo', { promo: true, allow: null });
    return ask('ambiguous promo');
  }
  if (navigates(control) && names.every(s => order(s) || !purchase(s))) return go('navigation');
  if (!submit && !pays && !(card && names.some(s => /\b(?:submit|confirm|complete|finish)$/i.test(s)))) {
    if (names.some(s => /\b(?:credits|pts|points)\b/i.test(s))) return open('stored value');
    if (names.some(s => /\b(?:trial|membership|tip|1-click)\b/i.test(s))) return open('purchase wording');
    if (names.some(s => moneyFigures([s]).figures.some(positive))) return open('price on control');
    if (priceHint || card || observation.typedAmount) return open('unclassified checkout action');
    return go('ordinary control');
  }
  if (names.length && names.every(s => /^(?:subscribe|buy|purchase|pay)\b/i.test(s)) && !priceHint && !card &&
      !names.some(s => /^(?:buy|pay) now$/i.test(s))) return open('unpriced action');
  if (names.length && names.every(s => /^\p{L}+ pay$/iu.test(s) && !/^and pay$/i.test(s))) return open('wallet');
  if (lines.some(s => /^\s*total\b/i.test(s) && moneyFigures([s]).figures.some(f => f.cur && f.value === 0)))
    return open('zero total');
  if (!card && !priceHint && names.some(s => order(s) || /^(?:buy now|complete purchase|submit payment)$/i.test(s)))
    return stop('manual purchase', 'price');

  // Bind the action and all displayed terms. A page string in untrusted text
  // cannot establish a site. Never let an old card authorize a different click.
  const binding = site && page && id != null && JSON.stringify([
    source, site, page, observation.window, observation.document, id, action, control, lines, fields,
  ]);
  const details = binding ? { binding } : { missing: !site ? 'trusted site' : !page ? 'page identity' : 'target' };
  const ordinary = !structured && !native;
  const question = reason => {
    if (turn.declined) return stop('declined');
    // Payment is settled. Presentation on an ordinary DOM page is still open.
    // The 2.0 relay cannot bind a card or authenticate an item from an
    // engine URL printed in a row. Leave this payment to the person.
    if (source === 'engine' && !site)
      return { ...stop(reason, 'trusted site'), ...(ordinary && { open: 'ordinary-card' }) };
    if (ordinary && source === 'dom') return { ...stop(reason), open: 'ordinary-card' };
    return ask(reason, { ...details, ...(ordinary && { open: 'ordinary-card' }) });
  };
  const fresh = (at, limit) => Number.isFinite(now) && Number.isFinite(at) && now >= at && now - at <= limit;
  const top = figures.filter(positive).sort((a, b) => b.value - a.value)[0];
  const spend = reason => go(reason, { spent: { site, at: now, shown: top?.text, native: !!native },
    allow: null, promo: false });
  if (turn.declined) return stop('declined');
  if (allow && binding && allow.binding === binding && allow.turn === turn.id && turn.id &&
      fresh(allow.at, 120000)) return spend('allow once');
  if (spent) {
    if (native && !spent.native && site && site === spent.site && Number.isFinite(top?.value) && top.text === spent.shown &&
        fresh(spent.at, 60000)) return spend('confirmation dialog');
    return question('second purchase');
  }
  if (turn.promo) return question('after promo');
  if (setting === 'always' && (!binding || binding !== turn.confirmation)) return question('always');

  // D227. Let the same 2.0 predicate decide whether the person's wording
  // is direct. A URL is neither a price nor evidence of the item.
  const prepared = turn.direct === undefined ? paymentTurn(turn) : turn;
  const { quotes } = prepared;
  if (!quotes.length || quotes.some(f => !Number.isFinite(f.value) || f.value !== quotes[0].value || f.cur !== quotes[0].cur))
    return question('name one amount');
  if (!prepared.direct) return question('not a direct request');

  if (prepared.embedded) return open('embedded request');
  const tokens = s => clean(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const ignore = new Set(('a an the my this that for of to on at in from please buy pay purchase order get me ' +
    'page site now thanks').split(' '));
  let description = prepared.item;
  for (const q of quotes) description = description.replace(q.text, ' ');
  const item = tokens(description).filter(w => prepared.exact ||
    (prepared.clause ? !/^(?:a|an|the|my|this|that|for|of|at)$/.test(w) : !ignore.has(w)));
  const matchesItem = s => {
    const shown = tokens(s);
    return item.every(w => shown.includes(w));
  };
  // A card may split the name over several descendants. A flat page has
  // no such boundary. Use the price's own line or the adjacent item above.
  const group = joinPrices(observation.group ?? []);
  const local = moneyFigures(group).figures;
  const total = /\b(?:grand total|order total|total|amount due|balance due|you pay|to pay)\b/i;
  const part = /\b(?:subtotal|delivery|shipping|tax(?:es)?|discount|savings|fees?)\b/i;
  const row = f => Number(f.at.split(':')[0]);
  const label = (f, rows = amounts) => rows[row(f)].replace(f.text, '').trim() || rows[row(f) - 1] || '';
  const product = local.findLast(f => positive(f) && !total.test(label(f, group)) && !part.test(label(f, group)));
  const end = product ? row(product) : group.length - 1;
  const nearby = group.slice(0, end).findLast(s => /\p{L}/u.test(s));
  const flat = (prepared.named !== false || !item.some(w => /^\p{L}{3,}$/u.test(w))) &&
    (matchesItem(group[end]) || matchesItem(nearby));
  if (!item.some(w => /\p{L}/u.test(w) && !/^(?:it|items?|price|total|cart)$/.test(w)) ||
      !(observation.pageGroup ? flat : matchesItem(group.join(' ')))) return question('item not shown');

  const quote = quotes[0], never = setting === 'never';
  if (moneyConflicts(amounts, quote.text, quote.cur, never)) return question('conflicting amount');
  const amount = moneyFigures([quote.text]).figures[0]?.value;
  const currency = c => c === 'USD' ? '$' : c;
  const matches = f => currency(f.cur) === currency(quote.cur) && Number.isFinite(f.value) && Math.abs(f.value - amount) < 0.005;
  if (!figures.some(matches)) return question('price not shown');
  if (figures.some(f => f.cur && currency(f.cur) !== currency(quote.cur))) return question('conflicting currency');
  if (!local.some(matches)) return question('price not on item');
  // A subtotal or a price on another product is not the checkout amount.
  // Permit a named line item plus labelled shipping, tax or discounts when
  // their total is the quoted figure. Otherwise ask about the other prices.
  const otherPrices = figures.filter(f => positive(f) && !matches(f));
  if (otherPrices.length) {
    if (!figures.some(f => matches(f) && total.test(label(f))) ||
        otherPrices.some(f => total.test(label(f)) || !(matchesItem(label(f)) ||
          part.test(label(f)))))
      return question('uncertain total');
  }
  if (source === 'engine' && !observation.trustedItem) return question('unverified item');

  return spend('named item and price');
}
