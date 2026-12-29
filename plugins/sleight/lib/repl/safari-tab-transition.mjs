import { blocking, parseTree, valueOf, webArea } from './intent-verbs.mjs';

const stripId = /^TabBar\?isSeparate=(?:true|false)$/;
const name = row => row?.label || row?.attrs.Description;
const namesTab = (title, label) => Boolean(label) && (title === label || title?.endsWith(' ' + label));
const within = (row, root) => {
  for (let parent = row?.parent; parent; parent = parent.parent) if (parent === root) return true;
  return false;
};
export const completeTabRead = reply => reply?.truncated === false && !reply.incompleteSubtrees?.length && typeof reply.text === 'string';
const boundRoot = (tree, id) => {
  const root = tree.rows[0];
  return root?.role === 'standard window' && root.attrs.ID === id && !blocking(tree) ? root : undefined;
};

export function safariTabDeparture(text, id) {
  if (!id?.startsWith('SafariWindow?')) return;
  const tree = parseTree(text), root = boundRoot(tree, id), page = webArea(tree);
  if (!root || !page?.attrs.URL || !namesTab(tree.title, name(page))) return;
  const groups = tree.rows.filter(row => row.role === 'tab group' && !within(row, page));
  if (groups.length !== 1 || !within(groups[0], root) || groups[0].children.length !== 1) return;
  const view = groups[0].children[0];
  if (!view.attrs.ID?.startsWith('BrowserView?') || !within(page, view)) return;
  if (tree.rows.some(row => !within(row, page) && (row.role === 'tab' || stripId.test(row.attrs.ID ?? '')))) return;
  return name(page);
}

export function safariTabAppeared(reply, id, departure) {
  if (!departure || !completeTabRead(reply) || reply.window?.windowIdentifier !== id) return false;
  return tabAppeared(parseTree(reply.text), id, departure);
}

function tabAppeared(tree, id, departure) {
  const root = boundRoot(tree, id);
  const strips = root?.children.filter(row => row.role === 'container' && stripId.test(row.attrs.ID ?? ''));
  if (strips?.length !== 1) return false;
  const page = webArea(tree);
  const tabs = tree.rows.filter(row => row.role === 'tab' && !within(row, page));
  if (tabs.length !== 2 || tabs.some(row => row.parent !== strips[0])) return false;
  const active = tabs.find(row => row.flags.includes('checked'));
  const prior = tabs.find(row => !row.flags.includes('checked'));
  const state = (row, value, selected) => row?.attrs.ID?.startsWith('TabBarTab?') && valueOf(row) === value &&
    new URLSearchParams(row.attrs.ID.slice('TabBarTab?'.length)).getAll('isActive').join() === selected;
  return Boolean(state(prior, '0', 'false') && state(active, '1', 'true') && name(prior) === departure &&
    name(active) !== departure && namesTab(tree.title, name(active)) && safariAddressFocused(tree));
}

export function safariAddressFocused(tree) {
  const focus = tree.focused, root = tree.rows[0];
  if (focus?.role !== 'text field' || focus.attrs.ID !== 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD' ||
      !focus.flags.includes('focused') || focus.flags.includes('disabled') || blocking(tree)) return false;
  for (let parent = focus.parent; parent; parent = parent.parent) {
    if (parent.role === 'toolbar') return parent.parent === root && root?.role === 'standard window';
  }
  return false;
}

export function safariStartPage(reply) {
  const window = reply?.window;
  if (window?.bundleId !== 'com.apple.Safari' || !/^(?:[^\r\n]+ — )?Start Page$/.test(window.title) ||
      !completeTabRead(reply) || reply.reused === true || !window.windowIdentifier?.startsWith('SafariWindow?')) return false;
  return startPage(parseTree(reply.text), window);
}

function startPage(tree, window) {
  const root = boundRoot(tree, window.windowIdentifier);
  const startPage = tree.rows.find(row => row.role === 'list' && row.attrs.ID === 'StartPageCollectionView');
  return Boolean(root && tree.title === window.title && within(startPage, root) && !webArea(tree) && safariAddressFocused(tree));
}

// Literal inputs have separate tickets. A receipt can veto the next write,
// never grant it. Prove the same transition again on the write's own walk.
export function literalTabReceiver(read, prior, departure, typed) {
  const window = read?.window;
  if (!departure || !completeTabRead(read) || read.reused === true || read.newWindows?.length || window?.bundleId !== 'com.apple.Safari' ||
      !['windowIdentifier', 'windowId', 'windowSubrole', 'processStart', 'pid', 'bundleId']
        .every(key => prior?.[key] != null && prior[key] === window[key]) ||
      window.windowSubrole !== 'AXStandardWindow' || window.title === prior.title ||
      !/^(?:[^\r\n]+ — )?Start Page$/.test(window.title) || window.focusedSecureField || window.secureInput ||
      !['x', 'y', 'width', 'height'].every(key => Number.isFinite(prior.bounds?.[key]) && prior.bounds[key] === window.bounds?.[key]))
    return false;
  const tree = parseTree(read.text);
  return startPage(tree, window) && tabAppeared(tree, window.windowIdentifier, departure) &&
    (typed === undefined || valueOf(tree.focused) === typed) &&
    tree.rows.filter(row => row.flags.includes('focused')).length === 1 &&
    tree.rows.filter(row => row.attrs.ID === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD').length === 1;
}

export function literalTabCurrent(tab, read, state) {
  const age = state.at - tab.at;
  return age >= 0 && age < 1000 && tab.epoch === state.epoch && tab.helperEpoch === state.helperEpoch &&
    tab.helper === state.helper && read.readId === state.readId;
}

export function literalTabDelivered(result, read, departure) {
  return result?.keysDelivered === 1 && ['sent-verified', 'sent-unverified'].includes(result.delivery) &&
    result.personTookOver === false && !result.personPaused && !(result.waitedForPersonMs > 0) &&
    !result.focusChanged && !['window-changed', 'dialog-opened'].includes(result.reason) &&
    Number.isSafeInteger(result.readId) && result.readId > read.readId &&
    literalTabReceiver(result, read.window, departure);
}
