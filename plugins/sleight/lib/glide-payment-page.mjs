import { moneyFigures } from './payment-figures.mjs';
import { flags, numberedTree, withoutFlags } from './tree-fields.mjs';

// The outermost web area around the control (card forms often sit in a frame of their own), with the sheet or dialog that
// holds it, or else the whole window.
function page(text, args) {
  const number = Number.isSafeInteger(args[0]) ? args[0] : Number(/^The focused UI element is (\d+) /m.exec(text)?.[1] ?? -1);
  const { lines, numbers } = numberedTree(text, undefined, true), control = lines[numbers.get(number)];
  let root;
  for (let row = control; row; row = lines[row.parentIndex]) if ((root ? /^(?:web area|HTML content|sheet|dialog|alert)\b/ : /^(?:web area|HTML content)\b/).test(row.body)) root = row;
  // Chrome's own question beside a web page counts with the page, without the tabs, whose memory figures tick. For any other
  // dialog or sheet the whole window counts.
  const web = row => [row.body, ...row.parents].some(body => /^(?:web area|HTML content)\b/.test(body)), paged = lines.some(web);
  let beside;
  for (let row = root ? undefined : control; row; row = lines[row.parentIndex]) if (row.body.startsWith('dialog (page question)')) beside = row;
  const rows = root ? lines.slice(root.index, root.end) : beside && paged ? lines.filter(row => row.index >= beside.index && row.index < beside.end || web(row)) : lines;
  // A key on a web page has no number of its own: the row's place says whether the focus moved.
  return [Number.isSafeInteger(args[0]) || !paged ? number : 'key', rows.indexOf(control), rows.length, ...rows.map(({ depth, body }) =>
    [depth, flags(body).filter(flag => flag !== 'focused').join(), withoutFlags(body).replace(/^(progress indicator\b.*\bValue: )[\d.]+/, '$1')].join('\t'))];
}
// One countdown in a row may tick while the card is open, downwards and by no more than three minutes: a clock, a time in words,
// or single letters in pairs ("9m 32s"), since "5 m" can be a cable. No other digits may differ, since "49" can be a price
// whose sign sits in the row before it.
const COUNTDOWN = /\b\d{1,2}(?::\d{2}){1,2}\b|\b\d+ ?(?:hours?|min(?:utes?)?|sec(?:onds?)?)\b(?:(?:,| and)? \d+ ?(?:min(?:utes?)?|sec(?:onds?)?)\b)*|\b(?:\d+ ?h ?\d+ ?m(?: ?\d+ ?s)?|\d+ ?m ?\d+ ?s)\b/gi;
const secondsIn = time => time.includes(':') ? time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
  : [...time.matchAll(/(\d+) ?([hms])/gi)].reduce((sum, [, number, unit]) => sum + number * { h: 3600, m: 60, s: 1 }[unit.toLowerCase()], 0);
function ticks(was, is) {
  if (typeof was !== 'string' || typeof is !== 'string' || [was, is].some(row => moneyFigures([row]).figures.length || /[\t ](?:URL|Value): /.test(row))) return false;
  const [from, to] = [was, is].map(row => row.match(COUNTDOWN) ?? []), words = row => row.replace(COUNTDOWN, time => time.replace(/\d+/g, '#'));
  if (from.length !== 1 || to.length !== 1 || words(was) !== words(is)) return false;
  const passed = secondsIn(from[0]) - secondsIn(to[0]);
  return passed >= 0 && passed <= 180;
}

// Whether a newer read shows the page a payment was approved on, with the control or the focused row at the same number.
export function samePaymentPage(before, after, args) {
  try {
    const was = page(before, args), is = page(after, args);
    return was.every((row, i) => row === is[i] || ticks(row, is[i]));
  } catch { return false; }
}

// Whether a step is more than the one press a payment takes: a second click, or typed text around the press, which could change
// the price it submits. The helper presses Return for CR, LF and \x03, and a space presses a focused button.
export const morePresses = (method, args) => method === 'typeText' ? !/^[\r\n\x03 ]$/.test(args[0]) && 'typed'
  : (method === 'doubleClick' || args[1]?.clickCount > 1) && 'twice';
