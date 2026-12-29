// Input verbs use the approved app's retained map. A provider response
// describes what was sent. Discovery and explicit waits can still read AX.

import { TREE_FIELD_KEYS, unescapeFieldValue } from './tree-value.mjs';

// run (plan-runner.mjs) composes the others: the parent sees each of its steps as that step's own verb or primitive.
export const VERB_NAMES = Object.freeze(['open', 'fill', 'choose', 'find', 'findAll', 'waitFor', 'fillBatch', 'run']);
export const FILL_BATCH_LIMIT = 16;
export const BATCH_CHOICE_ROLES = Object.freeze(['checkbox', 'radio button', 'switch', 'toggle button']);
// Refusals that sent nothing and only say this rung can't run here. Any other code (person input, payment,
// clipboard, identity, forbidden app, secure input, stop) and any parent refusal ends the verb with the original error.
export const VERB_FALLBACK_CODES = new Set(['KEY_FOCUS_UNAVAILABLE', 'STALE_READ', 'STALE_ELEMENT', 'ACTION_UNSUPPORTED',
  'TARGET_CHANGED', 'VALUE_NOT_SETTABLE', 'AMBIGUOUS_ELEMENT', 'AX_UNAVAILABLE']);
export const fallbackRefusal = error => VERB_FALLBACK_CODES.has(error?.code) && error.delivery === 'not-sent' &&
  !(error.charactersDelivered > 0) && error.personTookOver !== true && error.parentSafety !== true;

// A parent query sends nothing. Its STALE_READ means the reference has no element in the newest read.
const queryRefused = error => error?.code === 'STALE_READ' && error.delivery === 'not-sent';

// The driver's printed roles (DriverTree.swift driverRoles and driverSubroles) plus option, longest first.
const ROLES = ['standard window', 'button', 'text', 'text field', 'secure text field', 'text entry area', 'combo box',
  'checkbox', 'radio button', 'container', 'scroll area', 'menu', 'menu bar', 'menu bar item', 'menu item', 'option', 'sheet',
  'dialog', 'popover', 'alert', 'split group', 'toolbar', 'tab group', 'table', 'row', 'column', 'cell', 'outline',
  'image', 'link', 'web area', 'slider', 'list', 'layout area', 'layout item', 'heading', 'pop up button',
  'disclosure triangle', 'value indicator', 'menu button', 'tab', 'progress indicator', 'switch', 'stepper',
  'search field', 'splitter', 'scroll bar', 'HTML content', 'toggle button', 'browser', 'ruler', 'ruler marker',
  'color well', 'handle', 'grid', 'separator', 'increment arrow button', 'decrement arrow button',
  'increment page button', 'decrement page button', 'close button', 'zoom button', 'minimize button',
  'full screen button', 'floating window'].sort((a, b) => b.length - a.length);
// Printed field order (DriverTree.swift field(...) calls).
const KEYS = TREE_FIELD_KEYS;
const KEY_PATTERN = new RegExp(`(?:^|, )(${KEYS.join('|')}): `, 'g');
export const TEXT_ROLES = new Set(['text field', 'combo box', 'search field', 'text entry area']);

const POPUP_ROLES = new Set(['menu', 'list', 'table', 'outline', 'grid', 'popover']);
// giv1f (Neon 2a): a menu button opens a command menu, never a value list, so it never counts as an opener here.
export const OPENER_ROLES = new Set(['pop up button', 'combo box']);
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const quote = value => JSON.stringify(String(value).length > 60 ? String(value).slice(0, 57) + '...' : String(value));

export function parseBody(body) {
  const role = ROLES.find(name => body === name || body.startsWith(name + ' ')) ?? '';
  let rest = body.slice(role.length), flags = [];
  const group = role && /^ \(([^()]*)\)/.exec(rest);
  if (group) { flags = group[1] ? group[1].split(', ') : []; rest = rest.slice(group[0].length); }
  rest = rest.replace(/^ /, '');
  const attrs = {}, marks = [];
  let last = -1;
  for (const match of rest.matchAll(KEY_PATTERN)) {
    const at = KEYS.indexOf(match[1]);
    if (at > last) { marks.push({ key: match[1], start: match.index, from: match.index + match[0].length }); last = at; }
  }
  marks.forEach((mark, i) => { attrs[mark.key] = rest.slice(mark.from, marks[i + 1]?.start ?? rest.length); });
  const label = marks.length ? rest.slice(0, marks[0].start) : rest;
  return { role, flags, label, attrs };
}

// A full tree from getAXState: header, numbered rows and the focus footer. Diff lines and notices are skipped.
export function parseTree(text) {
  const rows = [], byNumber = new Map(), stack = [];
  let title, app, focused;
  for (const line of String(text ?? '').split('\n')) {
    const header = /^Window: "(.*)", App: (.*)\.$/.exec(line);
    if (header) { [, title, app] = header; continue; }
    const focus = /^The focused UI element is (\d+) /.exec(line);
    if (focus) { focused = Number(focus[1]); continue; }
    const m = /^(\t*)(\d+) (.*?)\r?$/.exec(line);
    if (!m) continue;
    const depth = m[1].length;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    const row = { number: Number(m[2]), depth, body: m[3], ...parseBody(m[3]), parent: stack.at(-1), children: [] };
    if (row.parent?.hidden || row.flags.includes('hidden')) row.hidden = true;
    stack.at(-1)?.children.push(row);
    stack.push(row); rows.push(row); byNumber.set(row.number, row);
  }
  return { title, app, rows, byNumber, focused: focused === undefined ? undefined : byNumber.get(focused) };
}

const nameOf = row => clean(row.label) || clean(row.attrs.Description);
// The status belongs to this scale only when it immediately follows the whole
// ordered group. A matching sentence elsewhere on the page is not a receipt.
export function batchRating(row) {
  if (row?.role !== 'image' || row.children.length || row.parent?.role !== 'container') return;
  const group = row.parent, scale = group.children, siblings = group.parent?.children;
  if (!siblings || scale.length < 2 || scale.length > 16 ||
      !scale.every((item, i) => item.role === 'image' && !item.children.length &&
        nameOf(item) === `${i + 1} star${i ? 's' : ''}`)) return;
  const next = siblings[siblings.indexOf(group) + 1];
  if (next?.role !== 'container' || next.children.length !== 1) return;
  const status = next.children[0];
  if (status.role !== 'text' || status.children.length) return;
  const expected = `You rated ${scale.indexOf(row) + 1} out of ${scale.length}.`;
  return { number: status.number, text: nameOf(status), expected };
}
// The driver escapes backslash, line feed, return and tab in a Value, then marks "URL: " in web text as "URL\: " and a
// field key after ", " as "ID\: " (Neon 8c), so parseBody never splits a Value at page text. One pass decodes all.
export const valueOf = row => row?.attrs.Value === undefined ? '' : unescapeFieldValue(row.attrs.Value);
const ancestors = row => { const list = []; for (let at = row.parent; at; at = at.parent) list.push(at); return list; };
const inside = (row, role) => ancestors(row).some(at => at.role === role);
// Comparison only, between two of the verb's reads (is this menu new, did a list open). It never picks a row to act
// on: rows the verb acts on are followed by the parent's rebind.
const keyOf = row => [row, ...ancestors(row)].map(at => [at.role, clean(at.label), clean(at.attrs.Description), at.attrs.ID ?? ''].join('\u0001')).join('\u0002');
export function sameRow(fromTree, row, toTree) {
  const key = keyOf(row), index = fromTree.rows.filter(at => keyOf(at) === key).indexOf(row);
  const matches = toTree.rows.filter(at => keyOf(at) === key);
  return index >= 0 && matches.length === fromTree.rows.filter(at => keyOf(at) === key).length ? matches[index] : undefined;
}

// find({ role, label, text, id }): every field given must match. label compares the printed label or description
// exactly, ignoring case and spacing; text is a substring of the whole line.
export function findRows(tree, query) {
  const q = typeof query === 'string' ? { text: query } : query ?? {};
  return tree.rows.filter(row => !row.hidden &&
    (q.role === undefined || row.role === q.role) &&
    (q.id === undefined || row.attrs.ID === q.id) &&
    (q.label === undefined || [row.label, row.attrs.Description].some(value => clean(value).toLowerCase() === clean(q.label).toLowerCase())) &&
    (q.text === undefined || row.body.toLowerCase().includes(String(q.text).toLowerCase())));
}

// Browser structure: the shallowest web area, its URL, and the one editable field in a toolbar showing that URL.
export const webArea = tree => tree.rows.filter(row => !row.hidden && ['web area', 'HTML content'].includes(row.role))
  .sort((a, b) => a.depth - b.depth)[0];
export const boundWebArea = tree => {
  const page = webArea(tree), root = tree.rows[0];
  return page && root && ancestors(page).includes(root) ? page : undefined;
};
export const bareUrl = url => String(url ?? '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
// URL waits may name just a path. Resolve bare and scheme-relative hosts
// against the page protocol, or HTTPS for a card shown before the page exists.
export function urlMatchTarget(wanted, protocol = 'https:') {
  const target = wanted.trim();
  if (BARE_HOST.test(target)) return { address: protocol + '//' + target };
  if (target.startsWith('//')) return { address: protocol + target };
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return { address: target };
  return { path: target };
}
export function urlMatches(actual, wanted) {
  if (typeof actual !== 'string' || typeof wanted !== 'string') return false;
  const path = value => value.replace(/\/+$/, '');
  try {
    const page = new URL(actual);
    const { address, path: target } = urlMatchTarget(wanted, page.protocol);
    if (address) {
      const expected = new URL(address);
      return page.protocol === expected.protocol && page.host === expected.host &&
        path(page.pathname) === path(expected.pathname) && page.search === expected.search && page.hash === expected.hash;
    }
    // A leading slash anchors the path. Otherwise match whole final segments, never query or fragment text.
    if (!/^https?:$/.test(page.protocol)) return false;
    const [, pathname, tail] = /^([^?#]+)(.*)$/.exec(target) ?? [];
    if (!pathname || tail !== page.search + page.hash) return false;
    return pathname.startsWith('/') ? path(page.pathname) === path(pathname) : path(page.pathname).endsWith('/' + path(pathname));
  } catch { return false; }
}
export function loading(tree) {
  let page;
  return tree.rows.some(row => !row.hidden && (
    row.role === 'button' && /^stop(?: loading)?\b/i.test(nameOf(row)) && browserChrome(row) ||
    row.flags.includes('busy') && row === (page ??= webArea(tree)) ||
    /IsPageLoaded=false/.test(row.attrs.ID ?? '')));
}
// The browser's own address field: an editable field in a toolbar, outside every web area (a page's own toolbar
// search box never counts, and a search field never does: Neon 5c). The first pick is the one field showing the page
// URL, else the only such field (Safari's field can still show the last page's URL, recorded gint26 smoke-red). Focus
// picks nothing. Later reads keep the field with the first pick's role, label, description and ID along its parent
// chain (Safari moves it when it takes focus).
const browserChrome = row => !inside(row, 'web area') && !inside(row, 'HTML content');
export const toolbarTextField = row => !!row && TEXT_ROLES.has(row.role) && inside(row, 'toolbar') && browserChrome(row);
export function addressField(tree, first) {
  const web = webArea(tree);
  const fields = tree.rows.filter(row => toolbarTextField(row) && row.role !== 'search field');
  if (first) { const same = fields.filter(row => keyOf(row) === keyOf(first)); return same.length === 1 ? same[0] : undefined; }
  const showing = web ? fields.filter(row => bareUrl(valueOf(row)) && bareUrl(valueOf(row)) === bareUrl(web.attrs.URL)) : [];
  return showing.length === 1 ? showing[0] : fields.length === 1 ? fields[0] : undefined;
}
// Without a web area the same toolbar must show both an address-like field and a navigation button.
const ADDRESS_NAME = /(?:^|[^a-z])(?:address|url|location|search)(?![a-z])/i;
const NAV_BUTTON = /^(?:(?:go )?(?:back|forward)$|reload\b)/i;
export function browserField(tree) {
  const toolbar = row => ancestors(row).find(at => at.role === 'toolbar');
  const fields = tree.rows.filter(row => TEXT_ROLES.has(row.role) && row.role !== 'search field' && toolbar(row) &&
    browserChrome(row) && ADDRESS_NAME.test([row.label, row.attrs.Description, row.attrs.ID, row.attrs.Placeholder].join(' ')) &&
    descendants(toolbar(row)).some(at => at.role === 'button' && browserChrome(at) && toolbar(at) === toolbar(row) && NAV_BUTTON.test(nameOf(at))));
  return fields.length === 1 ? fields[0] : undefined;
}
export const openField = tree => webArea(tree) ? addressField(tree) : browserField(tree);
// A menu-bar title prints bare (no role) until a read shows its menu (DriverTree.swift bareMenuItem).
// Only the app's own menu bar counts: a root row of the read, never a page's ARIA menu bar inside a web area.
const one = rows => rows.length === 1 ? rows[0] : undefined;
const appMenuBar = tree => one(tree.rows.filter(row => row.role === 'menu bar' && !row.parent));
export const menuTitle = (tree, title) => one(appMenuBar(tree)?.children
  .filter(row => ['', 'menu bar item'].includes(row.role) && nameOf(row).toLowerCase() === title) ?? []);
const FILE_ITEMS = { 'new-tab': /^new tab$/i, 'open-location': /^open location(?:…|\.\.\.)?$/i };
export const menuItems = (tree, pattern) => {
  const file = menuTitle(tree, 'file');
  const menu = one(file?.children.filter(row => row.role === 'menu' && row.flags.includes('expanded')) ?? []);
  return menu?.children.filter(row => row.role === 'menu item' && !row.flags.includes('disabled') && pattern.test(nameOf(row))) ?? [];
};
// Tabs the window's own tab bar shows (outside every web area).
const tabs = tree => tree.rows.filter(row => row.role === 'tab' && inside(row, 'tab group') && browserChrome(row));
export const tabCount = tree => tabs(tree).length;
// giv2 (GTF1-3): the one row of a read with this row's role, label and ID, or undefined when there are none or several.
// The runtime uses it to find a pressed menu's field again in a later read. It names a row for the display, not for input.
export const onlyLike = (tree, like) => {
  if (!nameOf(like) && !clean(like.attrs.ID)) return undefined;
  const match = one(tree.rows.filter(row => row.role === like.role && nameOf(row) === nameOf(like) && row.attrs.ID === like.attrs.ID));
  return match && keyOf(match) === keyOf(like) ? match : undefined;
};
// A dialog, sheet or alert in the window: open sends nothing while one shows.
const MODAL_ROLES = new Set(['sheet', 'dialog', 'alert']);
export const blocking = tree => tree.rows.some(row => MODAL_ROLES.has(row.role));
// D15 lets the parent check the verb's own picks against the text it retained. New Tab toolbar buttons use the
// ordinary shown-tree rule. An open File menu item must be a direct child of File's disclosed menu.
export function openOwnRow(tree, purpose, allowChromeOnly = false, allowClosedFile = false) {
  if (blocking(tree)) return undefined;
  if (purpose === 'focused-address' || purpose === 'return-address' || purpose === 'firefox-address') {
    const field = tree.bundleId === 'com.apple.Safari' ? openField(tree) : browserField(tree), root = tree.rows[0];
    return field && tree.title !== undefined && !tree.truncated && !field.flags.includes('disabled') &&
      (purpose === 'firefox-address' || tree.focused === field) && root?.role === 'standard window' &&
      ancestors(field).includes(root) && !activeAddressPopup(tree) ? field : undefined;
  }
  const field = openField(tree);
  if (purpose === 'address') return field;
  const locationMenu = purpose === 'open-location-file' || purpose === 'open-location';
  if (!webArea(tree) && !field && !(allowChromeOnly && locationMenu && tree.rows[0]?.role === 'standard window')) return undefined;
  if (purpose === 'file-menu' || purpose === 'open-location-file') return menuTitle(tree, 'file');
  if (purpose === 'open-location' && allowClosedFile) {
    const file = closedFileTitle(tree);
    if (file?.children.some(row => row.role === 'menu' && row.flags.includes('collapsed'))) {
      if (activeAddressPopup(tree)) return undefined;
      const menu = closedFileDisclosure(tree);
      const item = one(menu?.children.filter(row => row.role === 'menu item' &&
        FILE_ITEMS[purpose].test(row.label || row.attrs.Description || '')) ?? []);
      return item && !item.flags.some(flag => flag === 'disabled' || flag === 'state unknown until opened') ? item : undefined;
    }
  }
  return Object.hasOwn(FILE_ITEMS, purpose) ? one(menuItems(tree, FILE_ITEMS[purpose])) : undefined;
}

const inactiveMenuRow = row => !row.flags.some(flag => ['expanded', 'focused', 'selected'].includes(flag));
const activeAddressPopup = tree => tree.rows.some(row => row.role === 'popover' ||
  row.role === 'menu bar item' && row.flags.includes('selected') ||
  (row.role === 'menu bar' || POPUP_ROLES.has(row.role)) && row.flags.includes('expanded'));
export function openFocusEvidence(tree) {
  const field = browserField(tree);
  return { receiver: field?.number ?? null, focused: tree.focused?.number ?? null,
    role: field?.role ?? null, popup: activeAddressPopup(tree), modal: blocking(tree) };
}
export function closedFileTitle(tree) {
  const file = menuTitle(tree, 'file');
  return file?.body === 'File' && file.depth === 1 && file.parent.flags.includes('collapsed') &&
    inactiveMenuRow(file.parent) ? file : undefined;
}

// Firefox prints a collapsed app menu when it discloses the unopened File path.
// This shape excludes popups, expanded parents and selected or focused items.
export function closedFileDisclosure(tree) {
  const file = closedFileTitle(tree);
  const menu = file && one(file.children);
  if (menu?.role !== 'menu' || menu.depth !== 2 || !menu.flags.includes('collapsed') || !inactiveMenuRow(menu) ||
      !menu.children.length || !menu.children.every(row => row.depth === 3 && ['menu item', 'separator'].includes(row.role) &&
        inactiveMenuRow(row) && !row.children.length) ||
      [file, menu, ...menu.children].includes(tree.focused)) return undefined;
  return menu;
}
// D7 (sleight-arch, 2026-12-02): a target outside a sheet, dialog or alert that the window shows sits under it. The
// verb refuses before any input. A target inside every such surface (a field of the sheet itself) is not covered.
export const covered = (tree, row) => Boolean(row) &&
  tree.rows.some(modal => MODAL_ROLES.has(modal.role) && modal !== row && !ancestors(row).includes(modal));
// D6 (GCK1 2.5): http:, https: and about:blank only.
export const openableUrl = url => {
  if (url === 'about:blank') return true;
  try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
};
// D6a: a bare host or host/path ("example.com/b", "127.0.0.1:5413/cart", "localhost:3000") becomes https:// before
// the scheme check. Anything else without an allowed scheme refuses.
// A control character in a URL is never typed: a tab moves focus and a line break presses Return mid-string, and the
// URL parser drops both, so the scheme check would pass on text the field never receives (C0, DEL, C1, U+2028/9).
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// gi1d: how long choose looks for an option that loads into an open list after the press.
export const OPTION_WAIT_MS = 1500;
const BARE_HOST = /^(?:localhost|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::\d{1,5})?(?:[/?#][^\s]*)?$/i;
export const openTarget = url => typeof url !== 'string' || CONTROL.test(url) ? undefined : openableUrl(url) ? url
  : BARE_HOST.test(url) && openableUrl('https://' + url) ? 'https://' + url : undefined;

const popupCandidates = (tree, opener, before) => tree.rows.filter(row => POPUP_ROLES.has(row.role) &&
  (row.flags.includes('expanded') || row.role !== 'menu' && !row.flags.includes('collapsed') &&
    (ancestors(row).includes(opener) || before && !sameRow(tree, row, before) && optionsOf(row).length > 0)));

const optionLabel = row => row.label || row.attrs.Description || '';
const windowRoot = row => [row, ...ancestors(row)].find(at => ['standard window', 'floating window'].includes(at.role));
const inWebArea = row => inside(row, 'web area') || inside(row, 'HTML content');
const sameDocument = (before, after) => {
  const oldPage = webArea(before), newPage = webArea(after);
  return Boolean(oldPage?.attrs.URL && newPage?.attrs.URL === oldPage.attrs.URL &&
    keyOf(newPage) === keyOf(oldPage) && !loading(after));
};
export function radioNotice(text, previous, click) {
  if (!text.includes('radio button') || text === previous && !click) return;
  const tree = parseTree(text);
  const chosen = row => !row.hidden && row.role === 'radio button' && (valueOf(row) === '1' || row.flags.includes('checked'));
  const conflicts = page => page.rows.filter(group => group.role === 'container' && group.children.filter(chosen).length > 1 && inWebArea(group))
    .map(group => JSON.stringify([webArea(page)?.attrs.URL, group.children.filter(chosen).map(keyOf)]));
  const current = conflicts(tree), prior = current.length ? conflicts(parseTree(previous)) : [];
  if (current.some(group => !prior.includes(group))) return 'Two options of this group report chosen, look at the picture before you go on.';
  if (!click) return;
  const before = parseTree(click.before.text), pair = [before, tree].map(page => page.byNumber.get(click.number));
  if (!sameDocument(before, tree) || !pair.every(row => row?.role === 'radio button' && !row.hidden && inWebArea(row))) return;
  if (pair.every(row => valueOf(row) === '1')) return `Radio button ${click.number} was already chosen.`;
  if (pair.every(row => valueOf(row) === '0')) return `Radio button ${click.number} did not change its reported value (0).`;
}
const emptySafariMenu = row => row.role === 'menu' && row.children.length === 0 && !row.label &&
  Object.keys(row.attrs).length === 1 && row.attrs['Secondary Actions'] === 'cancel';
// Safari prints a child menu that was already present, closed and empty. It can
// mirror the opener's expanded bit while the real list appears under BrowserView.
function safariMenuPlaceholder(before, opener, after) {
  if (before.app !== 'Safari' || after.app !== before.app || before.truncated || after.truncated ||
      opener?.role !== 'pop up button' || !inWebArea(opener) || !opener.flags.includes('expanded')) return;
  const original = sameRow(after, opener, before);
  if (!original?.flags.includes('collapsed')) return;
  const current = one(opener.children.filter(row => row.role === 'menu'));
  const old = one(original.children.filter(row => row.role === 'menu'));
  if (current && old && current.flags.includes('expanded') && old.flags.includes('collapsed') &&
      emptySafariMenu(current) && emptySafariMenu(old) && sameRow(after, current, before) === old) return current;
}

function detachedSelectionMatches({ items, shownOptions, value }) {
  if (shownOptions.length && (shownOptions.length !== items.length || shownOptions.some((row, i) => optionLabel(row) !== optionLabel(items[i])))) return false;
  const selected = items.filter(row => row.flags.includes('selected'));
  return selected.length === 1 && optionLabel(selected[0]) === value;
}
// Display only. A command menu can coexist with an expanded field. A detached
// option menu must show the field's current value and native option rows.
export function expandedOptionField(tree, number) {
  const list = tree.byNumber.get(number)?.parent;
  if (list?.role !== 'menu' || !list.flags.includes('expanded') || inside(list, 'menu bar')) return;
  const field = one(tree.rows.filter(row => OPENER_ROLES.has(row.role) && row.flags.includes('expanded')));
  if (field?.role !== 'pop up button') return;
  if (list.parent === field) return field;
  const id = list.children[0]?.attrs.ID;
  if (windowRoot(list) && windowRoot(list) === windowRoot(field) && ['_popUpItemAction:', 'menuItemHit:'].includes(id) &&
      list.children.every(item => item.role === 'menu item' && item.attrs.ID === id) &&
      detachedSelectionMatches({ items: list.children, shownOptions: optionsOf(field), value: valueOf(field) })) return field;
}
// D17a: an AX child edge is sufficient. D17b: a detached list needs a stable host in the opener's window
// and a sole expanded opener. Firefox exposes the expansion on a new copy beside the menu, with the page
// control still focused. Its recording omits the copy's children; native option rows supply the list shape.
function popupTie(before, opener, after, list, { forCancel = false } = {}) {
  if (!opener || !OPENER_ROLES.has(opener.role) || inside(list, 'menu bar')) return false;
  const original = sameRow(after, opener, before);
  if (!original || !before.app || before.app !== after.app || before.title !== after.title) return;
  const root = windowRoot(opener);
  if (!root || windowRoot(list) !== root || windowRoot(original) !== sameRow(after, root, before)) return;
  if (list.parent === opener && !popupCandidates(before, original).some(row => keyOf(row) === keyOf(list))) return { child: true };
  if (before.truncated || after.truncated || !inWebArea(opener) || before.rows.some(row => keyOf(row) === keyOf(list))) return;
  const host = list.parent;
  if (!host || host.role !== 'container' || inWebArea(host) || !ancestors(opener).includes(host) || !sameRow(after, host, before)) return;
  const expanded = after.rows.filter(row => OPENER_ROLES.has(row.role) && row.flags.includes('expanded'));
  const value = valueOf(opener);
  if (!value || valueOf(original) !== value) return;
  // With competing openers, only cleanup can proceed. The selected value must identify a single expanded row.
  const competing = expanded.length > 1;
  const eligible = forCancel && competing ? expanded.filter(row => valueOf(row) === value) : expanded;
  if (eligible.length !== 1) return;
  const [active] = eligible;
  const copied = active !== opener;
  if (copied && (active.parent !== host || active.role !== opener.role || optionLabel(active) !== optionLabel(opener) ||
      !opener.flags.includes('collapsed') || after.focused !== opener || valueOf(active) !== value ||
      before.rows.some(row => keyOf(row) === keyOf(active)))) return;
  const items = optionsOf(list), shownOptions = optionsOf(active);
  // Use the recorded native item markers when the tree exposes no independent option list on the opener.
  // The Safari marker also requires its BrowserView. An arbitrary context menu with a matching selection is insufficient.
  const nativeItemId = copied ? 'menuItemHit:' : /^BrowserView\?/.test(host.attrs.ID ?? '') ? '_popUpItemAction:' : undefined;
  if (!items.length || !shownOptions.length && (!nativeItemId || list.role !== 'menu' ||
      items.length !== list.children.length || !items.every(row => row.parent === list && row.role === 'menu item' && row.attrs.ID === nativeItemId))) return;
  const tie = { items, shownOptions, value };
  if (!competing || detachedSelectionMatches(tie)) return tie;
}

// The first candidate read must contain exactly one new list before an option can be pressed.
export function popupFor(before, opener, after, lastPress = true, safariPress = false) {
  if (!opener) return;
  const placeholder = safariPress ? safariMenuPlaceholder(before, opener, after) : undefined;
  const candidates = popupCandidates(after, opener, before).filter(row => row !== placeholder);
  if (candidates.length !== 1 || popupCandidates(before, sameRow(after, opener, before)).length) return;
  const [list] = candidates, tie = popupTie(before, opener, after, list);
  if (!tie) return;
  if (tie.child) return list;
  if (lastPress && detachedSelectionMatches(tie)) return list;
}
const descendants = row => row.children.flatMap(child => [child, ...descendants(child)]);
export const optionsOf = popup => descendants(popup).filter(row => nameOf(row) && !POPUP_ROLES.has(row.role) &&
  (row.role === 'menu item' || !row.children.some(child => nameOf(child) === nameOf(row))));

// What find and waitFor return: one parent-issued handle per match. Pass it to click, setValue and the verbs.
const handleValue = described => Object.freeze({ handle: described.handle });

// Only the filename column belongs to the rename operation. Other cells and
// ordinary editable fields in the same row keep their own targets.
function finderFileRow(node) {
  const isName = item => item?.role === 'text field' && item.flags.some(flag => flag.startsWith('file name'));
  const nameCell = item => item?.role === 'cell' && item.children.some(isName);
  if (isName(node) || nameCell(node)) return ancestors(node).find(item => item.role === 'row');
  if (node?.role === 'row' && node.children.some(item => isName(item) || nameCell(item))) return node;
}

export function verbTarget(tree, number) {
  const node = tree.byNumber.get(number), file = finderFileRow(node);
  return { role: node?.role, web: node?.role === 'pop up button' && inWebArea(node),
    ...file && { file: file.number, select: !file.flags.includes('selected') || file.parent?.children.some(other =>
      other !== file && other.role === 'row' && other.flags.includes('selected')) } };
}

// Input uses the current native map. Only discovery, waiting and reporting
// read AX. Every primitive still reaches the same parent policy and ticket.
export function createIntentVerbs({ read, readAfterChange, probe, act, resolve, handles, openFor, selectPayment, current = () => ({}),
  write, writeEffect = write, rearm, scope, sleep, now = () => Date.now() }) {
  const outcome = (verb, line, fields) => {
    writeEffect(line);
    return Object.freeze({ verb, ...fields, effect: line });
  };
  async function fresh(until, ms = 1200, onChange, navigation = false, reader = read, minDelay) {
    const deadline = now() + ms;
    let remaining, interval = 40;
    for (;;) {
      const reply = onChange && remaining !== undefined ? await onChange(remaining) : await reader();
      const tree = parseTree(reply?.text ?? reply);
      tree.bundleId = reply?.bundleId;
      tree.truncated = reply?.truncated === true || Boolean(reply?.incompleteSubtrees?.length);
      if (reply?.closedLastWindow === true) { tree.closedLastWindow = true; return tree; }
      if (!until || await until(tree)) return tree;
      // Navigation backs off from 40 to 240 ms: a local page often needs just one more read.
      // wt1: a probe costs a chrome-only read, so it backs off to 80 ms.
      remaining = Math.min(navigation ? Math.max(interval, minDelay?.() ?? 0) : 150, deadline - now());
      if (remaining <= 0) return tree;
      if (navigation) interval = Math.min(reader === read ? 240 : 80, interval * 2);
      if (!onChange) await sleep(remaining);
    }
  }
  const sent = result => result?.delivery !== 'not-sent';
  async function open(requested, options = {}) {
    // The URL the field gets is the normalized one, so a bare host arrives as https://... or not at all (B6).
    const url = openTarget(requested);
    if (url === undefined)
      throw Object.assign(Error('sleight: Use app.open("https://..."); open takes http and https URLs, a bare host and about:blank. Operation not sent.'), { code: 'SLEIGHT_API_MISUSE' });
    if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options) ||
        options.newTab !== undefined && typeof options.newTab !== 'boolean'))
      throw Object.assign(Error('sleight: Use app.open(url) or app.open(url, { newTab: true }). Operation not sent.'), { code: 'SLEIGHT_API_MISUSE' });
    const ms = Number.isInteger(options?.timeoutMs) && options.timeoutMs >= 0 && options.timeoutMs <= 30000 ? options.timeoutMs : 4000;
    const newTab = options?.newTab === true;
    return scope('open', [url, newTab ? { newTab } : null, requested, ms], async () => {
      const rungs = [];
      const notSent = () => outcome('open', 'open -> not sent', { done: false, returnSent: false, rungs });
      // Cmd+L focuses the address bar. Only Safari's own writable text field can take a whole URL
      // on the retained map. Cmd+T changes that map, and Firefox exposes a combo box.
      const before = current();
      const prior = parseTree(before.text), oldPage = boundWebArea(prior);
      // Firefox omits the data: URL on the marker web area but shows it in the toolbar.
      const beforeUrl = oldPage?.attrs.URL || valueOf(addressField(prior));
      const field = !newTab && before.bundleId === 'com.apple.Safari' && openField(prior);
      // An unfocused Safari field can still display the previous AX write on
      // an unrelated page. Use keys up front when that map is unreliable.
      const original = field && valueOf(field);
      // Safari can omit the scheme. Preserve any explicit scheme and the
      // complete host, including www, just as we do for the destination.
      const stale = oldPage?.attrs.URL && original && !field.flags.includes('focused') &&
        !urlMatches(oldPage.attrs.URL, original);
      const writeUrl = field?.role === 'text field' && field.attrs.ID === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD' &&
        field.flags.includes('settable') && !field.flags.includes('disabled') && !stale
        ? ['setValue', field.number, url] : ['typeText', url];
      const steps = [['pressKey', newTab ? 'super+t' : 'super+l'], writeUrl];
      for (const [method, ...args] of steps) {
        const reply = await act(method, ...args);
        if (!sent(reply)) return notSent();
        rungs.push(method);
        // The shortcut went to a window that the last input opened. This row is in the old one.
        if (reply?.keysFollowed) steps[1] = ['typeText', url];
        // A successful AX post alone does not prove Safari took the value.
        // Only replace an unchanged, different address in the same toolbar.
        // Never retry an ambiguous post or a navigation.
        if (method === 'setValue' && reply?.delivery === 'sent-unverified' &&
            original && !urlMatches(url, original)) {
          const observed = await (probe ?? read)();
          if (observed?.closedLastWindow) return notSent();
          const tree = parseTree(observed?.text ?? observed);
          const after = addressField(tree, field);
          if (observed?.fresh !== false && oldPage?.attrs.URL && boundWebArea(tree)?.attrs.URL === oldPage.attrs.URL &&
              after && !after.flags.includes('disabled') && valueOf(after) === original)
            steps.push(['pressKey', 'super+l'], ['typeText', url]);
        }
      }
      if (!sent(await act('pressKey', 'Return'))) return notSent();
      rungs.push('pressKey');
      rearm();
      // A redirect has no exact target to match. Require a changed page and the same loaded
      // address on two observations at least 100 ms apart. A new hop or Stop resets the wait.
      let candidate;
      const arrived = tree => {
        const page = boundWebArea(tree), actual = page?.attrs.URL;
        const previous = candidate;
        candidate = undefined;
        if (!actual || loading(tree)) return false;
        if (urlMatches(actual, url)) return true;
        if (!oldPage || !beforeUrl || url === 'about:blank' || urlMatches(actual, beforeUrl) ||
            !/^https?:\/\//i.test(actual) || openTarget(actual) !== actual ||
            !(nameOf(page) && nameOf(page) !== nameOf(oldPage) || tree.title && tree.title !== prior.title)) return false;
        candidate = previous?.url === actual ? previous : { url: actual, since: now() };
        return now() - candidate.since >= 100;
      };
      const delay = () => candidate ? 100 : 0;
      // wt1: poll with the probe (the window down to its web area, without the page), then take one full read,
      // which decides. A full poll of a large page cost 0.3 to 1.0 s (MDN, 6 to 9 polls a round). A probe that
      // can't see the web area stops at once, and full reads carry on as before.
      const end = now() + ms;
      const probed = probe && await fresh(tree => arrived(tree) || !boundWebArea(tree), ms, undefined, true, probe, delay);
      let done = false;
      if (!probed?.closedLastWindow)
        await fresh(tree => (done = arrived(tree)), Math.max(0, end - now()), undefined, true, read, delay);
      return outcome('open', done ? 'open -> arrived' : 'open -> sent, destination unconfirmed', { done, returnSent: true, rungs });
    });
  }

  async function fill(target, text, renameFileName = false) {
    if (typeof text === 'number' && Number.isFinite(text)) text = String(text);
    if (typeof text !== 'string') throw Object.assign(Error('sleight: Use app.fill(target, "text"). Operation not sent.'), { code: 'SLEIGHT_API_MISUSE' });
    return scope('fill', [target], async () => {
      const field = await resolve('setValue', target, text);
      let row = field.row;
      const snapshot = current(), rungs = [];
      if (snapshot.bundleId === 'com.apple.finder') {
        const node = field.target ?? verbTarget(parseTree(snapshot.text), row);
        if (renameFileName && (!node.file || node.role !== 'text field')) return;
        if (node.file) {
          row = node.file;
          // Return opens the editor on Finder's selection. The native row fill
          // sends that Return, so only supply the missing selection.
          if (node.select) {
            rungs.push('click');
            if (!sent(await act('click', row)))
              return outcome('fill', 'fill ' + row + ' -> not sent', { done: false, rungs });
          }
        }
      }
      rungs.push('setValue');
      const result = await act('setValue', row, text);
      let done = sent(result);
      let effect = done ? 'sent' : 'not sent';
      if (done && result?.rowFill === true) {
        rungs.push('pressKey');
        done = sent(await act('pressKey', 'Return'));
        effect = done ? 'typed and sent Return' : 'typed, Return not sent';
      }
      rearm();
      return outcome('fill', 'fill ' + row + ' -> ' + effect, { done, rungs });
    });
  }

  async function choose(target, option) {
    // Neon 4: the label can be typed into the list, where a tab or line break is a key press.
    if (typeof option !== 'string' || !option.trim() || CONTROL.test(option))
      throw Object.assign(Error('sleight: Use app.choose(target, "option label"); the label has no tabs, line breaks or other control characters. Operation not sent.'), { code: 'SLEIGHT_API_MISUSE' });
    return scope('choose', [target, option], async () => {
      const described = await resolve('click', target);
      const { row } = described;
      const tree = parseTree(described.view ?? current().text ?? ''), opener = tree.byNumber.get(row);
      const openMenu = tree => tree.rows.findLast(item => item.role === 'menu' && item.flags.includes('expanded') && item.attrs['Secondary Actions'] === 'cancel');
      // D157 judges a web option before its menu opens. Don't toggle an open list.
      const web = openFor && (described.target ?? verbTarget(tree, row)).web;
      const combo = opener?.role === 'combo box';
      const visible = row => POPUP_ROLES.has(row.role) && !row.flags.includes('collapsed');
      const already = web && opener.flags.includes('expanded') && openMenu(tree);
      const list = POPUP_ROLES.has(opener?.role) ? opener : combo && opener.flags.includes('expanded') && one(descendants(opener).filter(visible));
      const opened = already || list ? undefined
        : web ? await openFor(handleValue(described), option) : await act('click', row);
      if (!sent(opened)) return outcome('choose', 'choose -> not sent', { done: false, rungs: ['click'] });
      const alike = (rows, row) => rows.filter(at => keyOf(at) === keyOf(row));
      const inside = row => descendants(row).map(at => at.role + nameOf(at)).join('\u0001');
      // Web selects can add an unnamed list beside an older one.
      const added = (now, row) => {
        const was = alike(tree.rows, row), is = alike(now.rows, row), others = is.filter(at => !was.some(old => inside(old) === inside(at)));
        return others.includes(row) && others.length <= is.length - was.length;
      };
      const lists = now => list ? [sameRow(tree, list, now)].filter(Boolean) : already ? [openMenu(now)].filter(Boolean) : now.rows.filter(row => POPUP_ROLES.has(row.role) &&
        (row.flags.includes('expanded') ? !alike(tree.rows, row).some(at => at.flags.includes('expanded')) : row.role !== 'menu' && added(now, row)));
      // A combo can fill an empty list or expose its options directly in the window.
      const seen = combo && new Set(tree.rows.map(keyOf));
      let popup;
      const rows = now => {
        if (!combo || list) return web || list ? [...new Set(lists(now).flatMap(descendants))] : now.rows;
        const field = sameRow(tree, opener, now);
        const newRow = at => !seen.has(keyOf(at)) && windowRoot(at) === windowRoot(field) &&
          ![at, ...ancestors(at)].some(p => p.role === 'menu bar' || OPENER_ROLES.has(p.role) && p !== field);
        const popups = field ? now.rows.filter(at => visible(at) && descendants(at).some(newRow)) : [];
        popup = one(popups);
        if (popup) return descendants(popup).filter(newRow);
        if (!field || popups.length) return [];
        // A page button can appear before the option list.
        return now.rows.filter(at => (at.role === 'menu item' || at.role === 'option') &&
          newRow(at) && !ancestors(at).some(parent => POPUP_ROLES.has(parent.role)));
      };
      const options = now => rows(now).filter(item => ['menu item', 'option', 'row', 'list item', 'radio button', 'button', ...list || combo ? ['text'] : []].includes(item.role) &&
        nameOf(item) === option && !item.flags.includes('disabled') && !(combo && ancestors(item).some(at => at.flags.includes('disabled'))))
        .filter((item, _, all) => !(list || popup) || !ancestors(item).some(at => all.includes(at)));
      let result = { delivery: 'not-sent' }, closedReads = 0;
      try {
        const expanded = await fresh(tree => options(tree).length > 0 || closedAgain(tree), OPTION_WAIT_MS), matches = options(expanded);
        if (closedReads === 2) {
          const select = focused(expanded), original = valueOf(opener), label = JSON.stringify(option);
          const menuRows = optionsOf(select).filter(at => ['menu item', 'option'].includes(at.role));
          const names = menuRows.map(nameOf).filter(Boolean).slice(0, 40).join(', ');
          const count = menuRows.filter(at => nameOf(at) === option && !at.flags.includes('disabled')).length;
          const hint = names ? 'The menu shows: ' + names + '.' : 'Could not read the menu.';
          const missing = message => Object.assign(Error(message), { code: 'ELEMENT_NOT_FOUND' });
          const canType = !described.sensitive && !described.secure && !described.highRisk && !CONTROL.test(original) && original !== '[value hidden]';
          if (canType && original && (!names || count === 1)) {
            let target = select, reads = 0;
            const selection = value => value ? JSON.stringify(value) + ' is selected.' : 'The list may have changed.';
            const type = async text => {
              result = opened; // The menu is closed. No cleanup input after a stop.
              try {
                if (await selectPayment(target.number)) return text === original ? valueOf(target) : undefined;
                await act('typeText', text);
                target = undefined;
                await fresh(now => {
                  target = focused(now);
                  const exact = valueOf(target) === text;
                  if (++reads === 1 && !exact) write('Other options may have been selected for a moment on the way.');
                  if (webArea(now)?.attrs.URL !== webArea(tree)?.attrs.URL) throw missing('The document changed. Read the page again.');
                  return exact;
                }, OPTION_WAIT_MS);
                return valueOf(target);
              } catch (error) {
                write(selection(sent(error) ? '' : valueOf(target)));
                throw error;
              }
            };
            const picked = option === original ? original : await type(option);
            if (picked === undefined) throw missing(hint + ' Click the exact row if the menu opens.');
            if (picked === option) {
              rearm();
              return outcome('choose', 'choose ' + row + ' -> selected ' + label, { done: true, rungs: ['choose'] });
            }
            if (!picked) throw missing('Could not confirm which option was selected. ' + hint);
            if (picked === original) throw missing(hint + ' The value is unchanged. Check the full label.');
            const after = await type(original);
            throw missing('The list picked ' + JSON.stringify(picked) + ' for ' + label + '. ' +
              (after === original ? 'Restored ' + JSON.stringify(original) + '.' : selection(after) + ' Could not restore the previous value.') +
              ' An earlier option may start with the same letters. Open the list and click the exact row.');
          }
          throw missing((count > 1 ? 'Several rows (' + count + ' matches) are named ' : 'No enabled option is named ') + label + '. ' + hint + ' Nothing was picked.');
        }
        if (matches.length !== 1) throw Object.assign(Error((matches.length ? 'Several rows are named ' : 'No enabled option is named ') + JSON.stringify(option) + '. The menu shows: ' +
          ((web || list || combo ? rows(expanded) : openMenu(expanded)?.children ?? []).map(nameOf).filter(Boolean).slice(0, 40).join(', ') || 'nothing') + '. Nothing was picked.'), { code: 'ELEMENT_NOT_FOUND' });
        result = undefined;
        result = await act('click', matches[0].number);
      } catch (error) {
        result ??= error;
        throw error;
      } finally {
        // Cancel only the observed popup, with the same contents.
        if (!list && !sent(result)) try {
          const after = await fresh(), menu = combo ? popup && one(alike(after.rows, popup)) : openMenu(after);
          if (combo && (!menu?.attrs['Secondary Actions']?.split(', ').includes('cancel') || inside(menu) !== inside(popup))) throw Error('no cancel');
          if (menu && !sent(await act('performSecondaryAction', menu.number, 'cancel'))) throw Error('not sent');
        } catch { write('sleight: the menu may still be open on the screen.'); }
      }
      rearm();
      const done = sent(result);
      return outcome('choose', 'choose ' + row + (done ? ' -> sent' : ' -> not sent'), { done, rungs: ['choose'] });

      // Only the first two reads can establish that the press left a closed select. Never type after seeing a menu.
      function closedAgain(now) {
        if (!web || already || closedReads === null) return false;
        const at = focused(now);
        if (!at || valueOf(at) !== valueOf(opener) || lists(now).length) { closedReads = null; return false; }
        return ++closedReads === 2;
      }
      function focused(now) {
        if (openMenu(now) || !sameDocument(tree, now)) return;
        const at = sameRow(tree, opener, now);
        if (at?.flags.includes('collapsed') && (at.flags.includes('focused') || at === now.focused)) return at;
      }
    });
  }

  // Matches as parent-issued handles on the read just taken. A row the parent can't name is left out and counted.
  // D5: a match prints its name only when the parent named it and classed it neither sensitive nor secure; any other
  // match prints its role alone.
  const named = async hits => {
    if (!hits.length) return { kept: [], dropped: 0, open: [] };
    let rows;
    try { rows = await handles(hits.map(row => row.number)); } catch (error) { if (queryRefused(error)) return { kept: [], dropped: hits.length, open: hits.map(() => false) }; throw error; }
    const kept = rows.filter(Boolean).map(handleValue);
    return { kept, dropped: hits.length - kept.length, open: hits.map((row, i) => Boolean(rows[i]) && rows[i].sensitive !== true && rows[i].secure !== true) };
  };
  const describeRows = (rows, open) => rows.slice(0, 4).map((row, i) => quote(open[i] ? `${row.role} ${nameOf(row)}`.trim() : `${row.role} [name hidden]`)).join(', ') +
    (rows.length > 4 ? `, ${rows.length - 4} more` : '');

  // giv2 (GTF-D1): find returns the one match as a handle, which stands where a number goes; no match, several or one
  // the parent can't name is null. findAll returns every handle.
  async function find(query) {
    return scope('find', [], async () => {
      const tree = await fresh(), hits = findRows(tree, query), { kept, dropped, open } = await named(hits);
      if (hits.length > 1) {
        // D5 as in findAll: a row the parent marks sensitive prints no name.
        write(`find -> not one: ${hits.length} matches (${describeRows(hits, open)}); findAll returns them all`);
        return null;
      }
      if (hits.length) write(`find -> 1 match (${describeRows(hits, open)})` + (dropped ? '; it has no handle, read again' : ''));
      return kept[0] ?? null;
    });
  }

  async function findAll(query) {
    return scope('findAll', [], async () => {
      const tree = await fresh(), hits = findRows(tree, query), { kept, dropped, open } = await named(hits);
      if (hits.length) write(`findAll -> ${hits.length} ${hits.length === 1 ? 'match' : 'matches'} (${describeRows(hits, open)})` +
        (dropped ? `; ${dropped} without a handle, read again` : ''));
      // No match, or no match the parent could name, is null: `if (await app.findAll(q))` reads as the outcome.
      return kept.length ? kept : null;
    });
  }

  // gi1d: a destination wait ({ url }) is read-only and asks one thing: has the bound window's own web area arrived at
  // that address and finished loading. It never searches page text, so the page's wording can't stall it, and an old
  // page or a redirect never counts as arrival.
  async function waitForPage(url, ms) {
    return scope('waitFor', [], async () => {
      // gi1d V7 (Astra 3): the read that proves the address must also show no sheet, dialog or alert in the window.
      const arrived = tree => { const page = boundWebArea(tree); return page && urlMatches(page.attrs.URL, url) && !loading(tree) && !blocking(tree) ? page : undefined; };
      const started = now(), tree = await fresh(next => Boolean(arrived(next)), ms, readAfterChange), waited = now() - started, page = arrived(tree);
      if (tree.closedLastWindow) return null;
      if (!page) {
        const at = boundWebArea(tree);
        writeEffect(`waitFor -> not arrived after ${waited} ms (${!at ? 'no page in the window' : blocking(tree) ? 'a sheet or dialog is open' :
          urlMatches(at.attrs.URL, url) ? 'still loading' : loading(tree) ? 'another address, still loading' : 'the page shows another address'})`);
        return null;
      }
      // The arrived page's content comes in the read that ends the cell; that read numbers it.
      rearm();
      const { kept } = await named([page]);
      // gi1d V7 (Astra 3): a page the parent gives no handle is unconfirmed, and null, so the caller reads first.
      if (!kept.length) {
        writeEffect(`waitFor -> unconfirmed after ${waited} ms: the address shows, but the page has no handle; read the window`);
        return null;
      }
      writeEffect(`waitFor -> arrived after ${waited} ms (${quote(tree.title ?? '')})`);
      Object.defineProperty(kept, 'waitedMs', { value: waited });
      return kept;
    });
  }

  async function waitFor(query, ms = 3000) {
    if (!Number.isInteger(ms) || ms < 0 || ms > 30000)
      throw Object.assign(Error('sleight: Use app.waitFor(query, ms) with 0 to 30000 ms. Operation not sent.'), { code: 'SLEIGHT_API_MISUSE' });
    if (query && typeof query === 'object' && Object.hasOwn(query, 'url')) {
      const { url, ...rest } = query;
      if (typeof url !== 'string' || !url.trim() || CONTROL.test(url) || Object.keys(rest).length)
        throw Object.assign(Error('sleight: Use app.waitFor({ url: "<address>" }, ms) alone; a text wait is { text }. Operation not sent.'), { code: 'SLEIGHT_API_MISUSE' });
      return waitForPage(url, ms);
    }
    return scope('waitFor', [], async () => {
      const match = tree => query === undefined || query === null
        ? (webArea(tree) && !loading(tree) ? [webArea(tree)] : []) : findRows(tree, query);
      // It returns on the first read that matches and says how long it waited, so a fixed sleep is never needed.
      const started = now(), tree = await fresh(next => match(next).length > 0, ms, readAfterChange), hits = match(tree), waited = now() - started;
      if (tree.closedLastWindow) return null;
      // A match can need a displayed tree for its numbers. A timeout has no
      // matching rows to display and does not start a post-input settle.
      if (hits.length) rearm();
      const { kept, dropped, open } = await named(hits);
      const textQuery = typeof query === 'string' || query?.text !== undefined;
      const knownBrowser = ['com.apple.Safari', 'org.mozilla.firefox'].includes(tree.bundleId);
      const chromeHits = textQuery && hits.length && (knownBrowser || browserField(tree))
        ? hits.filter(row => browserChrome(row) && row.role !== 'web area' && row.role !== 'HTML content').length : 0;
      writeEffect(!hits.length ? `waitFor -> no match after ${waited} ms` : `waitFor -> ${hits.length} ${hits.length === 1 ? 'match' : 'matches'} after ${waited} ms (${describeRows(hits, open)})` +
        (chromeHits ? `; ${chromeHits} in browser chrome` : '') +
        (chromeHits && chromeHits === hits.length ? '; page load unverified' : '') +
        // giv2 (GTF-D1): waitFor rearms, so the cell ends with a read that numbers these rows; no second read needed.
        (dropped ? `; ${dropped} without a handle, numbered in the tree below` : ''));
      if (!kept.length) return null;
      Object.defineProperty(kept, 'waitedMs', { value: waited });
      return kept;
    });
  }

  async function fillBatch(entries) {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > FILL_BATCH_LIMIT ||
        [...entries].some(entry => !Array.isArray(entry) || entry.length < 1 || entry.length > 2 ||
          !Number.isSafeInteger(entry[0]) || entry[0] < 0 ||
          entry.length === 2 && (typeof entry[1] !== 'string' || CONTROL.test(entry[1]))) ||
        new Set(entries.map(([row]) => row)).size !== entries.length)
      throw Object.assign(Error(`INVALID_PARAMS: Use app.fillBatch([[field, "text"], [choice]]) with 1 to ${FILL_BATCH_LIMIT} distinct rows.`),
        { code: 'INVALID_PARAMS' });
    // The parent needs the planned ordinals even when a later row never runs.
    // Only send row numbers in the verb metadata, never field values.
    return scope('fillBatch', [entries.map(([row]) => [row])], async () => {
      const rows = [];
      for (const [row, text] of entries) {
        const receipt = text === undefined ? await act('click', row) : await act('setValue', row, text);
        rows.push({ row, status: receipt?.delivery === 'sent-verified' ? 'verified' : sent(receipt) ? 'sent' : 'not-sent' });
        rearm();
        if (!sent(receipt)) break;
      }
      const verified = rows.filter(item => item.status === 'verified').length;
      const done = rows.length === entries.length && rows.every(item => item.status !== 'not-sent');
      return outcome('fillBatch', 'fillBatch -> ' + rows.map(item => item.row + '=' + item.status).join(', '),
        { done, verified, rows });
    });
  }

  return { open, fill: (target, text) => fill(target, text), choose, find, findAll, waitFor, fillBatch,
    renameFileName: (target, text) => fill(target, text, true) };
}
