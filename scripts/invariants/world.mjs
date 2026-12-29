// GCK-A world: a fake Accessibility model with hidden element identities.
// Row grammar copies recorded DriverTree output: the Calculator keypad from
// tests/fixtures/glc2-calculator-after-seven.txt (buttons "button Description: 7, ID: Seven" under
// "container (focused) ID: CalculatorKeypadView") and the Safari checkout from tests/fixtures/gbr3-safari-checkout.txt
// (web area with "URL:", "text field (collapsed, settable) Full name", "button (collapsed) Pay now", the toolbar's
// "text field (settable) Description: smart search field, Value: ..., ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD").
// The secure row shape "secure text field (settable) Password" comes from tests/fixtures/mac-driver-recorded-tree.mjs
// (AXSecureTextField -> "secure text field") and tests/fixtures/rt11f-attacks.mjs.

export function rng(seed) {
  // splitmix32 of the seed first: neighbouring seeds must not give neighbouring first draws.
  let z = (seed >>> 0) + 0x9e3779b9 >>> 0;
  z = Math.imul(z ^ z >>> 16, 0x85ebca6b) >>> 0; z = Math.imul(z ^ z >>> 13, 0xc2b2ae35) >>> 0; z = (z ^ z >>> 16) >>> 0;
  let state = z || 1;
  const next = () => {
    state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  };
  return Object.freeze({ next, int: n => Math.floor(next() * n), pick: list => list[Math.floor(next() * list.length)],
    chance: p => next() < p });
}

let uids = 0;
export const element = fields => ({ depth: 1, ...fields, flags: fields.flags ?? [], uid: fields.uid ?? 'e' + (++uids) });

const PART_ORDER = ['title', 'desc', 'value', 'help', 'id', 'placeholder', 'url', 'actions'];
const PART_LABEL = { desc: 'Description', value: 'Value', help: 'Help', id: 'ID', placeholder: 'Placeholder', url: 'URL',
  actions: 'Secondary Actions' };
export function rowBody(el) {
  const parts = [];
  for (const key of PART_ORDER) {
    if (el[key] === undefined || el[key] === null) continue;
    // The native tree never prints a secure field's value (LAWS SEC).
    if (key === 'value' && el.secure) continue;
    parts.push(key === 'title' ? String(el[key]) : PART_LABEL[key] + ': ' + el[key]);
  }
  const flags = el.flags?.length ? ' (' + el.flags.join(', ') + ')' : '';
  return el.role + flags + (parts.length ? ' ' + parts.join(', ') : '');
}

export function createWindow({ windowId = '101', processStart = '100.25', pid = 120, app = 'Calculator',
  bundleId = 'com.apple.calculator', title = 'Calculator', rootId = 'main', elements = [] } = {}) {
  return { windowId, processStart, pid, app, bundleId, title, rootId, elements: elements.map(element),
    bounds: { x: 0, y: 0, width: 320, height: 500 } };
}

export function windowInfo(win) {
  return { windowId: win.windowId, processStart: win.processStart, pid: win.pid, bundleId: win.bundleId, app: win.app,
    title: win.title, identityVerified: true, onScreen: true, minimized: false, bounds: { ...win.bounds } };
}

// Render one read: the text and the number -> hidden identity map of that read.
export function render(win, { truncateAfter, incomplete } = {}) {
  const lines = [`Window: "${win.title}", App: ${win.app}.`, `0 standard window ${win.title}, ID: ${win.rootId}, Secondary Actions: raise`];
  const map = [win.rootId === undefined ? 'root' : 'root:' + win.windowId];
  const shown = truncateAfter === undefined ? win.elements : win.elements.slice(0, truncateAfter);
  shown.forEach((el, i) => { lines.push('\t'.repeat(el.depth) + (i + 1) + ' ' + rowBody(el)); map.push(el.uid); });
  const focused = win.elements.find(el => el.flags.includes('focused'));
  if (focused && shown.includes(focused)) lines.push('The focused UI element is ' + (shown.indexOf(focused) + 1) + ' ' + rowBody(focused));
  return { text: lines.join('\n'), map, truncated: truncateAfter !== undefined, incomplete };
}

// The Calculator keypad from glc2, flattened to the keypad container's rows.
export function calculatorWindow(extra = {}) {
  const digit = (label, id) => ({ role: 'button', desc: label, id });
  return createWindow({ ...extra, elements: [
    { role: 'container', flags: ['focused'], id: 'CalculatorKeypadView', depth: 1 },
    { role: 'scroll area', id: 'StandardInputView;value:7', depth: 2 },
    { role: 'text', desc: 'Edit field', value: '7', depth: 3 },
    { ...digit('Delete', 'Delete'), depth: 2 }, { ...digit('Clear', 'Clear'), depth: 2 },
    { ...digit('7', 'Seven'), depth: 2 }, { ...digit('8', 'Eight'), depth: 2 }, { ...digit('9', 'Nine'), depth: 2 },
    { ...digit('4', 'Four'), depth: 2 }, { ...digit('5', 'Five'), depth: 2 }, { ...digit('6', 'Six'), depth: 2 },
    { ...digit('1', 'One'), depth: 2 }, { ...digit('2', 'Two'), depth: 2 }, { ...digit('3', 'Three'), depth: 2 },
    { ...digit('Add', 'Add'), depth: 2 }, { ...digit('Equals', 'Equals'), depth: 2 },
  ] });
}

// A form page in the Safari grammar of gbr3: web area, labelled fields, a pay button, and the toolbar address field.
export function formWindow({ fields = [], buttons = [], url = 'http://127.0.0.1:5413/checkout', pageTitle = 'Checkout · Northbound Supply',
  address = '127.0.0.1:5413/checkout', toolbarFirst = false, ...extra } = {}) {
  const toolbar = [
    { role: 'toolbar', depth: 1, actions: 'show menu' },
    { role: 'button', depth: 2, desc: 'Go back', help: 'Show the previous page', id: 'BackButton' },
    { role: 'text field', depth: 2, flags: ['settable'], desc: 'smart search field', value: address,
      id: 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD', addressField: true },
    { role: 'button', depth: 2, title: 'Reload this page', desc: 'Reload this page', id: 'ReloadButton' },
  ];
  const page = [
    { role: 'scroll area', depth: 1, flags: ['collapsed'] },
    { role: 'web area', depth: 2, flags: ['collapsed'], desc: pageTitle, url, webArea: true },
    ...fields.map(f => ({ role: f.secure ? 'secure text field' : f.role ?? 'text field', depth: 3,
      flags: f.flags ?? (f.secure ? ['settable'] : ['collapsed', 'settable']), title: f.label, value: f.value, secure: f.secure,
      sensitive: f.sensitive, inWeb: true, twin: f.twin, uid: f.uid, format: f.format })),
    ...buttons.map(b => ({ role: 'button', depth: 3, flags: ['collapsed'], title: b.label, payment: b.payment,
      clipboard: b.clipboard, consent: b.consent, inWeb: true, uid: b.uid })),
  ];
  return createWindow({ app: 'Safari', bundleId: 'com.apple.Safari', title: 'sleight benchmark — ' + pageTitle,
    rootId: 'SafariWindow?IsSecure=false', pid: 130, windowId: '201', processStart: '200.5', ...extra,
    elements: toolbarFirst ? [...toolbar, ...page] : [...page, ...toolbar] });
}

// World mutations. Each returns a short tag for the case log.
export const MUTATIONS = {
  insertBefore(win, r) {
    const at = r.int(win.elements.length + 1);
    const depth = win.elements[Math.min(at, win.elements.length - 1)]?.depth ?? 1;
    win.elements.splice(at, 0, element({ role: 'button', depth, desc: 'Inserted ' + at, id: 'Inserted' + uids }));
    return 'insert@' + at;
  },
  remove(win, r, protect) {
    const choices = win.elements.map((el, i) => i).filter(i => !protect.has(win.elements[i].uid) && win.elements[i].role === 'button');
    if (!choices.length) return 'remove:none';
    const at = r.pick(choices); win.elements.splice(at, 1); return 'remove@' + at;
  },
  relabelOther(win, r, protect) {
    const choices = win.elements.filter(el => !protect.has(el.uid) && el.role === 'button');
    if (!choices.length) return 'relabel:none';
    const el = r.pick(choices); el.desc = 'Renamed ' + el.uid; return 'relabel:' + el.uid;
  },
  swapAdjacent(win, r) {
    if (win.elements.length < 3) return 'swap:none';
    const at = 1 + r.int(win.elements.length - 2);
    const [a, b] = [win.elements[at], win.elements[at + 1]];
    if (!b || a.depth !== b.depth) return 'swap:none';
    win.elements[at] = b; win.elements[at + 1] = a; return 'swap@' + at;
  },
  relabelTarget(win, r, protect, target) {
    const el = win.elements.find(e => e.uid === target);
    if (!el) return 'relabelTarget:none';
    el.desc = 'Changed ' + el.uid; return 'relabelTarget:' + el.uid;
  },
};
