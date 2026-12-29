import { moneyFigures } from './payment-figures.mjs';
import { parseTree } from './repl/intent-verbs.mjs';

const purchase = /\b(?:place\s+(?:(?:an?|your|my|the|this)\s+)?(?:[\p{L}\p{N}]+\s+){0,2}orders?|buy\s+(?:(?:it|this)\s+)?now|complete\s+(?:(?:your|my|the|this)\s+)?(?:[\p{L}\p{N}]+\s+){0,2}purchases?|submit\s+(?:(?:your|my|the|this|a)\s+)?(?:[\p{L}\p{N}]+\s+){0,2}payments?)\b/iu;
const choice = /^(?:checkbox|radio button|switch|toggle button)$/;
const control = /^(?:button|link|menu item|menu button|pop up button|checkbox|radio button|switch|toggle button)$/;
const later = new RegExp('\\b(?:by|when|after|once|before|if|until)\\s+(?:(?:i|you|we)\\s+)?(?:(?:click(?:s|ing)?|tap(?:s|ping)?|' +
  'select(?:s|ing)?|press(?:es|ing)?|choos(?:e|es|ing)|hit(?:s|ting)?)\\s+(?:on\\s+)?)?[\\s"\'\u201c\u201d\u2018\u2019\u00ab\u00bb]*(?:' +
  purchase.source + ')', 'giu');
const plan = /\bbuy\s+now\W*pay\s+(?:later|over\s+time|in\s+\d+)/giu;

// D84 reads only the resolved control. A checkout link does not inherit wording
// from a nearby purchase button. A price elsewhere on the page is not the label's price.
export function unpricedPurchase(method, args, text) {
  const click = method === 'click' || method === 'doubleClick';
  if (!click || !Number.isSafeInteger(args[0])) return;
  return unpricedPurchaseRow(parseTree(text).byNumber.get(args[0]));
}

export function unpricedPurchaseRow(row) {
  while (row && /^(?:text|image)$/.test(row.role)) row = row.parent;
  if (!row || !control.test(row.role)) return;
  return unpricedControl(row.role, [row.label, row.attrs.Description ?? ''],
    row.children.filter(child => child.role === 'text').map(child => child.label));
}

// A status menu has no page or dialog. Its exact leaf title is the whole control.
export function unpricedControl(role, printed, children = []) {
  const names = [...printed, ...children];
  const words = names.filter(Boolean).join(' ').normalize('NFKD').replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '')
    .normalize('NFKC').replace(/\p{Pd}/gu, ' ').replace(/\s+/gu, ' ');
  if (!purchase.test(choice.test(role) ? words.replace(later, ' ').replace(plan, ' ') : words)) return;
  return !moneyFigures(printed, false).figures.some(figure => figure.cur && Number.isFinite(figure.value));
}
