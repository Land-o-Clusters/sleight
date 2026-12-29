// Data adapter for recorded relay reads, not a second tree parser in production.
// Numbered rows and field/flag tokens come from the existing relay fixtures.
import { readFileSync } from 'node:fs';
import { windowFromText } from '../../plugins/sleight/lib/document-scope.mjs';

export const ROLE_CASES = [
  ['AXWindow', 'standard window'], ['AXButton', 'button'], ['AXStaticText', 'text'],
  ['AXTextField', 'text field'], ['AXSecureTextField', 'secure text field'], ['AXTextArea', 'text entry area'],
  ['AXComboBox', 'combo box'], ['AXCheckBox', 'checkbox'], ['AXRadioButton', 'radio button'],
  ['AXGroup', 'container'], ['AXScrollArea', 'scroll area'], ['AXMenu', 'menu'], ['AXMenuBar', 'menu bar'],
  ['AXMenuBarItem', 'menu bar item'], ['AXMenuItem', 'menu item'], ['AXSheet', 'sheet'], ['AXDialog', 'dialog'],
  ['AXPopover', 'popover'], ['AXAlert', 'alert'], ['AXSplitGroup', 'split group'], ['AXToolbar', 'toolbar'],
  ['AXTabGroup', 'tab group'], ['AXTable', 'table'], ['AXRow', 'row'], ['AXColumn', 'column'], ['AXCell', 'cell'],
  ['AXOutline', 'outline'], ['AXImage', 'image'], ['AXLink', 'link'], ['AXWebArea', 'web area'], ['AXSlider', 'slider'],
  ['AXList', 'list'], ['AXLayoutArea', 'layout area'], ['AXLayoutItem', 'layout item'], ['AXHeading', 'heading'],
  ['AXPopUpButton', 'pop up button'], ['AXDisclosureTriangle', 'disclosure triangle'], ['AXValueIndicator', 'value indicator'],
  ['AXLevelIndicator', 'value indicator'], ['AXMenuButton', 'menu button'], ['AXTab', 'tab'], ['AXProgressIndicator', 'progress indicator'], ['AXSwitch', 'switch'],
  ['AXStepper', 'stepper'], ['AXSearchField', 'search field'], ['AXSplitter', 'splitter'], ['AXScrollBar', 'scroll bar'],
  ['AXHTMLContent', 'HTML content'], ['AXToggleButton', 'toggle button'], ['AXBrowser', 'browser'], ['AXRuler', 'ruler'],
  ['AXRulerMarker', 'ruler marker'], ['AXColorWell', 'color well'], ['AXHandle', 'handle'], ['AXGrid', 'grid'],
  ['AXSeparator', 'separator'], ['AXIncrementArrow', 'increment arrow button'], ['AXDecrementArrow', 'decrement arrow button'],
  ['AXIncrementPage', 'increment page button'], ['AXDecrementPage', 'decrement page button'],
];
export const SUBROLE_CASES = [
  ['AXCloseButton', 'close button'], ['AXZoomButton', 'zoom button'], ['AXMinimizeButton', 'minimize button'],
  ['AXFullScreenButton', 'full screen button'], ['AXSearchField', 'search field'], ['AXSecureTextField', 'secure text field'],
  ['AXToggleButton', 'toggle button'], ['AXSwitch', 'switch'], ['AXTabButton', 'tab'], ['AXDialog', 'dialog'],
  ['AXSystemDialog', 'dialog'], ['AXFloatingWindow', 'floating window'], ['AXSystemFloatingWindow', 'floating window'],
];
export const excelTree = JSON.parse(readFileSync(new URL('./excel-reacquire.json', import.meta.url), 'utf8')).inventory;
export const calculatorTree = readFileSync(new URL('./calculator-tree.txt', import.meta.url), 'utf8');
export const frame = { x: 0, y: 0, width: 100, height: 100 };

export function recordedFixture(text, { onNode, window = windowFromText(text) } = {}) {
  const roots = [], stack = [], unvalidated = new Set();
  const roles = [...ROLE_CASES, ...SUBROLE_CASES.map(([subrole, role]) => ['AXButton', role, subrole])]
    .sort((a, b) => b[1].length - a[1].length);
  const focus = /^The focused UI element is (\d+) /m.exec(text)?.[1];
  const rows = [...text.matchAll(/^(\t*)(\d+) (.*)$/gm)];
  for (const [, tabs, number, body] of rows) {
    const mapping = roles.find(([, label]) => body === label || body.startsWith(label + ' ') || body.startsWith(label + ','));
    // Engine menu-bar items can be bare titles, without a role token.
    const [ax, role, subrole] = mapping ?? ['AXMenuBarItem', '', undefined];
    let rest = body.slice(role.length).trimStart(), flags = [];
    if (rest.startsWith('(')) { const at = rest.indexOf(')'); flags = rest.slice(1, at).split(', '); rest = rest.slice(at + 1).trimStart(); }
    const node = { AXRole: ax, frame, pid: 42, children: [], actions: [] };
    onNode?.(node, Number(number));
    if (subrole) node.AXSubrole = subrole;
    // gmb1b-live-textedit-notes-table-r1 T:97 (also r2 T:82, r3 T:135):
    // AppKit leaves AXEnabled false until opening validates the menu item.
    if (flags.includes('disabled') || flags.includes('state unknown until opened')) node.AXEnabled = false;
    if (flags.includes('state unknown until opened')) unvalidated.add(node);
    if (flags.includes('focused') || number === focus) node.AXFocused = true;
    if (flags.includes('selectable') || flags.includes('selected')) { node.AXSelected = flags.includes('selected'); node.selectable = true; }
    if (flags.includes('settable')) node.settable = true;
    if (flags.includes('expanded') || flags.includes('collapsed')) node.AXExpanded = flags.includes('expanded');
    const fields = [...rest.matchAll(/(?:^|, )(Description|Value|ID|Help|URL|Details|Placeholder|Selected text|Secondary Actions): /g)];
    const title = fields.length ? rest.slice(0, fields[0].index).trimEnd() : rest;
    if (title) node.AXTitle = title;
    for (let i = 0; i < fields.length; i++) {
      const value = rest.slice(fields[i].index + fields[i][0].length, fields[i + 1]?.index ?? rest.length);
      const name = fields[i][1];
      if (name === 'Secondary Actions') {
        for (const [j, label] of value.split(', ').entries()) { const action = 'AXRecorded' + j; node.actions.push(action); (node.actionDescriptions ??= {})[action] = label; }
      } else {
        const attr = { Description: 'AXDescription', Value: 'AXValue', ID: 'AXIdentifier', Help: 'AXHelp', URL: 'AXURL',
          Details: 'AXDetails', Placeholder: 'AXPlaceholderValue', 'Selected text': 'AXSelectedText' }[name];
        node[attr] = name === 'Value' && flags.includes('float') ? Number(value) : value;
      }
    }
    if (flags.includes('float') && node.AXValue === undefined && /^\d/.test(title)) node.AXValue = Number(title);
    if (flags.includes('checked')) node.AXValue = true;
    while (stack.length && stack.at(-1).depth >= tabs.length) stack.pop();
    if (stack.length) stack.at(-1).node.children.push(node); else roots.push(node);
    stack.push({ depth: tabs.length, node });
  }
  const root = roots[0];
  root.AXMinimized = false; root.AXFullScreen = false;
  // Inert opening outcome, separate from AX fields. Tests may remove entries
  // to model an item that remains disabled. This is not a live enabled read.
  const validateOnOpen = [];
  function validation(node, path) {
    if (unvalidated.has(node)) validateOnOpen.push(path);
    node.children.forEach((child, index) => validation(child, path + '/' + index));
  }
  const menu = roots.find(node => node.AXRole === 'AXMenuBar');
  if (menu) validation(menu, '7/menu');
  return { apps: [{ id: 'test.recorded', name: window.app, pid: 42, processStart: '1.2', useCount: 0 }],
    windows: [{ windowId: '7', pid: 42, processStart: '1.2', app: window.app, title: '', bounds: frame,
      onScreen: true, layer: 0, hidden: false }],
    trees: { '7': root }, menu, validateOnOpen };
}

// Optional AX metadata pairs with the exact rendered read. Fields outside the
// recorder's schema cannot acquire AX meaning through the fixture.
export function recordedAXFixture(lines, { text, onNode } = {}) {
  const records = typeof lines === 'string' ? lines.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : lines;
  const read = records.at(-1);
  if (read?.version !== 1 || read.truncated !== false || !Array.isArray(read.nodes) || !read.nodes.length ||
      typeof read.windowId !== 'string' || !/^[1-9]\d*$/.test(read.windowId) ||
      !Number.isSafeInteger(read.pid) || read.pid <= 0 || !validFrame(read.bounds))
    throw Error('Invalid AX recording envelope');
  const window = windowFromText(text);
  if (!window) throw Error('The exact printed window read is required');
  const textNodes = new Map();
  const baseline = recordedFixture(text, { onNode: (node, index) => textNodes.set(index, node) });
  const known = new Set(['index', 'parent', 'role', 'subrole', 'secure', 'identifier', 'frame', 'pid',
    'enabled', 'focused', 'selected', 'expanded', 'settable', 'actions']);
  const nodes = new Map();
  let root, menu;
  for (const row of read.nodes) {
    if (Object.keys(row).some(key => !known.has(key)) || !Number.isSafeInteger(row.index) || row.index < 0 ||
        nodes.has(row.index) || !/^AX\w+$/.test(row.role) || typeof row.secure !== 'boolean' ||
        row.subrole !== undefined && !/^AX\w+$/.test(row.subrole) ||
        row.frame !== undefined && !validFrame(row.frame) ||
        row.pid !== undefined && (!Number.isSafeInteger(row.pid) || row.pid <= 0) ||
        ['enabled', 'focused', 'selected', 'expanded'].some(key => row[key] !== undefined && typeof row[key] !== 'boolean') ||
        ['actions', 'settable'].some(key => row[key] !== undefined &&
          (!Array.isArray(row[key]) || row[key].some(name => typeof name !== 'string'))) ||
        row.identifier !== undefined && typeof row.identifier !== 'string' ||
        row.secure && ['identifier', 'actions', 'settable'].some(key => Object.hasOwn(row, key)))
      throw Error('Invalid AX recording node');
    const { frame: _frame, pid: _pid, children: _children, actions: _actions,
      settable: _settable, selectable: _selectable, actionDescriptions: oldDescriptions,
      AXIdentifier: _id, AXSubrole: _subrole, AXEnabled: _enabled, AXFocused: _focused,
      AXSelected: _selected, AXExpanded: _expanded, ...fields } = textNodes.get(row.index) ?? {};
    const node = { ...row.secure ? {} : fields, AXRole: row.role, children: [] };
    for (const [key, attr] of [['subrole', 'AXSubrole'], ['identifier', 'AXIdentifier'], ['enabled', 'AXEnabled'],
      ['focused', 'AXFocused'], ['selected', 'AXSelected'], ['expanded', 'AXExpanded'], ['frame', 'frame'], ['pid', 'pid']])
      if (row[key] !== undefined) node[attr] = row[key];
    if (row.actions) {
      node.actions = row.actions;
      const labels = Object.values(oldDescriptions ?? {});
      // The text advertises secondary actions only, in the provider's order.
      const secondary = row.actions.filter(name => name !== 'AXPress');
      if (labels.length === secondary.length)
        node.actionDescriptions = Object.fromEntries(secondary.map((name, index) => [name, labels[index]]));
    }
    if (row.settable?.includes('AXValue')) node.settable = true;
    if (row.settable?.includes('AXSelected')) node.selectable = true;
    if (row.parent === null && row.index === 0 && row.role === 'AXWindow') root = node;
    else if (row.parent === null && row.role === 'AXMenuBar' && !menu) menu = node;
    else if (Number.isSafeInteger(row.parent) && nodes.has(row.parent)) nodes.get(row.parent).children.push(node);
    else throw Error('AX recording has an unresolved parent');
    nodes.set(row.index, node);
    onNode?.(node, row.index);
  }
  if (!root) throw Error('AX recording has no window root');
  const [app] = baseline.apps;
  const [held] = baseline.windows;
  return { apps: [{ ...app, pid: read.pid }],
    windows: [{ ...held, windowId: read.windowId, pid: read.pid, bounds: read.bounds, bundleId: app.id }],
    trees: { [read.windowId]: root }, menu };
}

function validFrame(frame) {
  return frame && Object.keys(frame).length === 4 && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(frame[key])) &&
    frame.width >= 0 && frame.height >= 0;
}
