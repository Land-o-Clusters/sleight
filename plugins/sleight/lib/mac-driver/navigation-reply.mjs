import { classifyConsequentialLabel } from '../action-labels.mjs';
import { isPaymentTarget } from '../payment-gate.mjs';
import { GLIDE_ACCOUNTING_NOTICES, GLIDE_USE_RECOVERY_READ } from '../repl/action-ledger.mjs';
import { settleStatus } from '../repl/cell-change.mjs';
import { blocking, browserField, loading, parseTree } from '../repl/intent-verbs.mjs';
import { MAC_DRIVER_READ_NOTICES } from './protocol.mjs';

const pageRole = row => row.role === 'web area' || row.role === 'HTML content';
const ancestors = row => {
  const parents = [];
  for (let parent = row.parent; parent; parent = parent.parent) parents.push(parent);
  return parents;
};
const primaryPage = tree => {
  const pages = tree.rows.filter(row => pageRole(row) && !ancestors(row).some(pageRole));
  return pages.length === 1 ? pages[0] : undefined;
};
function pageLocation(row) {
  try { const url = new URL(row?.attrs.URL); url.hash = ''; return url.href; }
  catch { return undefined; }
}

// A quiet digest can describe the page that sent the request. Compare the
// document at admission with the final walk, never the address field, title
// or a URL printed in a suggestion. A native link has no document to watch.
export function navigationSource(text, method, key, target) {
  const submit = method === 'pressKey' && /^(?:return|enter|kp_enter)$/i.test(key);
  if (!submit && method !== 'click') return;
  const tree = parseTree(text);
  if (submit) {
    if (!tree.rows.some(pageRole) && !browserField(tree)) return;
  } else {
    let row = tree.byNumber.get(target);
    while (row && row.role !== 'link') row = row.parent;
    if (!row || !ancestors(row).some(pageRole)) return;
  }
  return { url: pageLocation(primaryPage(tree)), submit, loading: loading(tree) || !!settleStatus(undefined, text) };
}

// An expanded autocomplete with a selected destination can survive Return
// until the next document replaces it. Neither the field nor a list alone
// implies a navigation. Require both in the same page.
function selectedDestination(tree, page) {
  return page && tree.rows.some(row => row.role === 'combo box' && row.flags.includes('expanded') &&
    ancestors(row).includes(page)) && tree.rows.some(row => {
    if (row.role !== 'link' || !row.attrs.URL) return false;
    const parents = ancestors(row);
    return parents.includes(page) && parents.some(parent => parent.role === 'list') &&
      (row.flags.includes('selected') || parents.some(parent => parent.flags.includes('selected')));
  });
}

// A negative settle or a missing URL withholds the current claim. Ask for a
// read only with evidence of a load or a still-visible submission target.
export function landingStatus({ navigationFrom: source, recovery }, recoveryReceipts) {
  if (!source && !recoveryReceipts.has(recovery?.snapshot)) return;
  const receipt = recovery?.receipt;
  const native = receipt?.timing?.nativeSettle ?? receipt?.nativeSettle;
  const unsettled = [receipt, native].some(read => read && (read.settled === false || read.stillChanging || read.pageLoading));
  if (!source) return unsettled ? 'unconfirmed' : undefined;
  if (!receipt) return 'unconfirmed';
  const tree = parseTree(receipt.text), page = primaryPage(tree), url = pageLocation(page);
  const changed = source.url && url && url !== source.url;
  // A standing progress indicator on the same document is not new evidence.
  const startedLoading = (!source.loading || changed) && (loading(tree) || settleStatus(undefined, receipt.text));
  if (receipt.pageLoading || native?.pageLoading || startedLoading ||
      source.submit && !changed && selectedDestination(tree, page)) return 'pending';
  if (!changed || unsettled || receipt.requiresRead || receipt.truncated || receipt.incompleteSubtrees?.length ||
      recovery.cellEndRead && receipt.settled !== true && native?.settled !== true) return 'unconfirmed';
}

// Text only, from the parent's publishable landing. Choices still carry the
// original link numbers. Keep each table row together, and each named link
// beside its detail when Safari mirrors that detail as the container value.
// Leave forms, richer controls and ambiguous pages to the ordinary renderer.
export function safariLandingText(tree) {
  if (tree.app !== 'Safari' || blocking(tree) || loading(tree)) return;
  // A prompt can sit beside the web area. Never fold it into page text.
  if (tree.rows.some(row => ['popover', 'floating window', 'menu', 'secure text field'].includes(row.role))) return;
  const page = primaryPage(tree);
  if (!page || !pageLocation(page) || page.attrs['Secondary Actions']) return;
  const facts = [];
  function collect(row) {
    const { role, label, attrs, children } = row;
    const start = facts.length;
    if (row.flags.some(flag => flag !== 'collapsed' && flag !== 'selectable') ||
        attrs['Selected text'] || attrs['Secondary Actions'] || attrs.Details || attrs['Field Label'] || attrs.Help) return false;
    if (label && attrs.Description && label !== attrs.Description) return false;
    if (role === 'text' && !children.length) {
      const value = label || attrs.Value || attrs.Description;
      if (attrs.Value && attrs.Value !== value || attrs.Description && attrs.Description !== value) return false;
      if (value) facts.push(value);
      return true;
    }
    if (!['container', 'heading', 'link', 'table', 'column', 'row', 'cell'].includes(role)) return false;
    if (!children.every(collect)) return false;
    // A link or heading often repeats its only text child. Equal siblings
    // remain separate. A cell with more than one fact needs the full layout.
    const name = label || attrs.Description;
    if (name && facts[start] !== name) facts.splice(start, 0, name);
    const count = facts.length - start;
    if (attrs.Value && role !== 'container' && !(role === 'heading' && /^[1-6]$/.test(attrs.Value))) return false;
    if (role === 'cell') return count === 1;
    if (role === 'row') {
      if (!count || count !== children.length || !children.every(child => child.role === 'cell')) return false;
      facts.push(facts.splice(start).join(' | '));
    } else if (role === 'container' && attrs.Value) {
      if (!count || facts.at(-1) !== attrs.Value) return false;
      if (count === 2) facts.push(facts.splice(start).join(' | '));
    }
    return true;
  }
  if (!page.children.every(collect)) return;
  if (facts.length) return facts;
}

const windowButton = /^(?:close|zoom|minimize|full screen) button$/;
const toolbarButton = /^(?:button|menu button|pop up button|toggle button)$/;
const incompleteNotice = /^(?:sleight: (?:this read is truncated\b|\d+ tree lines omitted\b|Screenshot without a numbered tree\b)|after .+: .*(?:still loading|page may be incomplete, still changing))[^\n]*$/m;

function chromeRows(tree) {
  const rows = new Map();
  for (const row of tree.rows) {
    if (row.children.length || row === tree.focused || row.flags.includes('focused')) continue;
    const parents = ancestors(row);
    if (parents.at(-1)?.number !== 0 || parents.some(pageRole)) continue;
    const chrome = parents.length === 1 && windowButton.test(row.role) ||
      parents.some(parent => parent.role === 'toolbar') && toolbarButton.test(row.role) &&
      !parents.some(parent => /^(?:menu|menu bar|popover|floating window|sheet|dialog|alert)$/.test(parent.role));
    if (!chrome || isPaymentTarget(row.body, parents.toReversed().map(parent => parent.body)) ||
        classifyConsequentialLabel([row.label, row.attrs.Description, row.attrs.Help].filter(Boolean).join(' ')) === 'boundary') continue;
    // The window and any top-level container mirroring its title stay printed
    // in full. Compare the other ancestor fields and the entire leaf verbatim.
    const path = parents.slice(0, -1).map(parent => parent.parent?.number === 0 && parent.role === 'container' &&
      parent.attrs.Description === tree.title
      ? [parent.role, parent.flags, parent.label, Object.entries(parent.attrs).filter(([name]) => name !== 'Description')]
      : parent.body);
    const key = JSON.stringify([row.body, path]);
    rows.set(key, rows.has(key) ? undefined : row);
  }
  return rows;
}

// Undefined means leave the entire reply in its ordinary form. An equal string
// means a complete landing whose previously shown chrome cannot be compressed.
export function projectNavigationTree(text, before, previous, content) {
  if (typeof before !== 'string' || typeof previous !== 'string' || content.some(item =>
    item.type !== 'text' || incompleteNotice.test(item.text) || item.text.split('\n').some(line =>
      line === MAC_DRIVER_READ_NOTICES.pageLoading || line === MAC_DRIVER_READ_NOTICES.pageChanging))) return;
  const from = parseTree(before), to = parseTree(text), prior = parseTree(previous);
  const fromPage = primaryPage(from), destination = pageLocation(primaryPage(to));
  if (!from.app || from.app !== to.app || from.rows[0]?.role !== 'standard window' ||
      to.rows[0]?.role !== 'standard window' || !destination || destination === pageLocation(fromPage) ||
      destination === pageLocation(primaryPage(prior)) ||
      (!fromPage && from.rows.some(pageRole)) || blocking(to) || loading(to) || settleStatus(undefined, text)) return;

  const previousChrome = chromeRows(prior);
  const omitted = new Set(), same = [], shifted = [];
  for (const [key, current] of chromeRows(to)) {
    const earlier = previousChrome.get(key);
    if (!current || !earlier) continue;
    omitted.add(`\t`.repeat(current.depth) + `${current.number} ${current.body}`);
    if (current.number === earlier.number) same.push(current.number);
    else shifted.push(`${current.number} <- ${earlier.number}`);
  }
  if (!omitted.size) return text;
  const rows = text.split('\n').filter(line => !omitted.has(line));
  // Print each current number, referencing the old number only as its row's
  // definition. Page rows and surviving chrome keep their original order.
  if (same.length) rows.push(`sleight: unchanged chrome rows: ${same.join(', ')}.`);
  if (shifted.length) rows.push(`sleight: unchanged chrome rows (current <- previous): ${shifted.join(', ')}.`);
  const rendered = rows.join('\n');
  return Buffer.byteLength(rendered) < Buffer.byteLength(text) ? rendered : text;
}

const ordinaryVerified = /^\d+ (?:pressKey\("(?:[^"\\]|\\.)*"\)|click\(\d+\)|setValue\(\d+\)) sent-verified$/;
const completeVerifiedText = /^\d+ typeText\(\) sent-verified, (\d+) of \1 characters$/;

export function leanNavigationLedger(ledger, recoveryReadDelivered = false) {
  if (typeof ledger !== 'string') return ledger;
  const [header, ...lines] = ledger.split('\n');
  const next = lines.pop(), count = lines.pop();
  if (header !== GLIDE_ACCOUNTING_NOTICES[0] || !/^\d+ requests? arrived; no later action request reached sleight\.$/.test(count) ||
      ![GLIDE_ACCOUNTING_NOTICES[3], GLIDE_USE_RECOVERY_READ].includes(next)) return ledger;
  const needed = lines.filter(line => !ordinaryVerified.test(line) && !completeVerifiedText.test(line));
  if (needed.length === lines.length) return ledger;
  if (!needed.length && (!recoveryReadDelivered || !count.startsWith(`${lines.length} `))) return ledger;
  // With any uncertainty, keep its original row, request count and next step.
  return needed.length ? [header, ...needed, count, next].join('\n') : '';
}
