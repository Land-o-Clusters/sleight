import { MAC_DRIVER_ROLES } from './roles.mjs';
import { closedFileDisclosure, closedFileTitle, parseTree } from '../repl/intent-verbs.mjs';

// DriverTree delimits a label that could extend a role with an empty state
// group. Match the closed vocabulary longest first, never words from a label.
const surfaceRoles = new Set(['menu', 'sheet', 'dialog', 'alert', 'popover', 'floating window']);
const itemRoles = new Set(['menu item', 'menu bar item']);
const rowRole = body => MAC_DRIVER_ROLES.find(role => body === role || body.startsWith(role + ' ') || body.startsWith(role + ','));

// GKS1B: the rows of `text` that are AppKit's highlight of a title named in
// `titles` (gint26-run1 safari-haiku-shipping-link-G-r1 transcript line 28):
// a `menu bar item` directly under the top-level `menu bar` row, `selected` and
// `collapsed` but not `expanded`, with no rows of its own below it. Returns the
// line indexes of those rows, and of every top-level menu-bar child with such a
// title (`aligned`), so a reader that prints every title keeps item positions.
function ownHighlight(lines, titles) {
  const rows = new Set(), aligned = new Set();
  if (!titles.length) return { rows, aligned };
  let bar = false;
  const parsed = lines.map(line => /^(\t*)\d+ (.*)$/.exec(line));
  parsed.forEach((row, index) => {
    if (!row) return;
    const depth = row[1].length, body = row[2];
    if (depth === 0) { bar = rowRole(body) === 'menu bar'; return; }
    if (!bar || depth !== 1 || rowRole(body) !== 'menu bar item') return;
    const state = /^ \(([^)]*)\)(?= |$)/.exec(body.slice('menu bar item'.length));
    const states = state && state[1] ? state[1].split(', ') : [];
    const label = body.slice('menu bar item'.length + (state?.[0].length ?? 0)).trimStart().split(/, (?=[A-Z][A-Za-z ]*: )/)[0];
    if (!titles.includes(label)) return;
    aligned.add(index);
    const next = parsed.slice(index + 1).find(Boolean);
    if (states.includes('selected') && states.includes('collapsed') && !states.includes('expanded') &&
        !(next && next[1].length > depth)) rows.add(index);
  });
  return { rows, aligned };
}

function snapshot(text, skip = new Set()) {
  const surfaces = [], items = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (skip.has(index)) continue;
    const row = /^(\t*)\d+ (.*)$/.exec(line);
    if (!row) continue;
    const body = row[2];
    // Only these role prefixes can open a surface or select a menu item.
    if (!/^(?:menu|sheet|dialog|alert|popover|floating)(?: |,|$)/.test(body)) continue;
    const role = rowRole(body);
    if (!surfaceRoles.has(role) && !itemRoles.has(role)) continue;
    const state = /^ \(([^)]*)\)(?= |$)/.exec(body.slice(role.length));
    const states = state && state[1] ? state[1].split(', ') : [];
    if (itemRoles.has(role)) {
      // Labels, enabled state and disabled are not input-surface changes.
      // Keep selection gains on an existing item. DriverTree emits selected.
      items.push({ role, depth: row[1], selected: states.includes('selected') });
      continue;
    }
    const tail = body.slice(role.length + (state?.[0].length ?? 0));
    const normalized = role === 'menu' && states.includes('collapsed') && !states.includes('expanded')
      ? states.filter(state => state !== 'disabled') : states;
    surfaces.push(JSON.stringify([row[1], role, normalized, tail]));
  }
  // Preserve multiplicity and detect removals as well as additions.
  return { surfaces: surfaces.sort(), items };
}

// `ownMenuTitles` names menu-bar titles that AppKit highlighted while it
// dispatched Glide's own key equivalent in this cell (GKS1B, from the driver's
// matched menu item). Only a selected menu-bar item with exactly that title is
// exempt. Menus, sheets and every other selected item still change the surface.
export function macInputSurfaceChanged(before, after, { ownMenuTitles = [], firefoxFileInspection = false } = {}) {
  if (before === after) return false;
  // Drop the highlight rows from the new read, and that title's row from the
  // earlier read, so later items keep their positions.
  const beforeLines = before.split('\n'), afterLines = after.split('\n');
  const priorSkip = ownHighlight(beforeLines, ownMenuTitles).aligned;
  const currentSkip = ownHighlight(afterLines, ownMenuTitles).rows;
  if (firefoxFileInspection) {
    ignoreFileDisclosure(before, after, beforeLines, priorSkip);
    ignoreFileDisclosure(after, before, afterLines, currentSkip);
  }
  const prior = snapshot(before, priorSkip);
  const current = snapshot(after, currentSkip);
  if (JSON.stringify(prior.surfaces) !== JSON.stringify(current.surfaces)) return true;
  return current.items.some((item, i) => item.selected &&
    (item.role !== prior.items[i]?.role || item.depth !== prior.items[i]?.depth || !prior.items[i]?.selected));
}

// Only a disclosed, inactive File subtree paired with the same bare title
// in the other read is display metadata. Every other surface still compares.
export function firefoxClosedFileRows(disclosed, bare) {
  if (!/^\t\d+ File\n\t\t\d+ menu \(collapsed\)/m.test(disclosed)) return;
  const menu = closedFileDisclosure(parseTree(disclosed));
  const other = closedFileTitle(parseTree(bare));
  if (!menu || !other || other.children.length || other.parent.body !== menu.parent.parent.body) return;
  return new Set([menu.number, ...menu.children.map(row => row.number)]);
}
function ignoreFileDisclosure(disclosed, bare, lines, skip) {
  const numbers = firefoxClosedFileRows(disclosed, bare);
  if (!numbers) return;
  lines.forEach((line, index) => {
    const row = /^\t{2,3}(\d+) /.exec(line);
    if (row && numbers.has(Number(row[1]))) skip.add(index);
  });
}

export const firefoxFileInspectionWindow = window => window.identityVerified === true &&
  window.bundleId === 'org.mozilla.firefox' && window.windowSubrole === 'AXStandardWindow';
