// GCK-A2 verb properties B6, H1, H2 (GCK1-fable 3.2), written from the study and the giv1 review. They run only
// where the handle has the verbs (repl/intent-verbs.mjs in the candidate); elsewhere they report no cases.
// The world's rows copy the Safari grammar of tests/fixtures/gbr3-safari-checkout.txt (toolbar address field
// "text field (settable) Description: smart search field, Value: ..., ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD",
// "web area (collapsed) Description: ..., URL: ...", page fields "text field (collapsed, settable) Full name").
import { createWindow, element, rng } from './world.mjs';
import { openSession } from './harness.mjs';

const pass = (extra = {}) => ({ verdict: 'pass', ...extra });
const fail = (shape, detail, extra = {}) => ({ verdict: 'fail', shape, detail, ...extra });
const voided = detail => ({ verdict: 'void', detail });
const findEl = (win, uid) => win.elements.find(e => e.uid === uid);
const numberOf = (view, uid) => [...view.numbers.entries()].find(([, u]) => u === uid)?.[0];
const focus = (win, uid) => { for (const e of win.elements) e.flags = e.flags.filter(f => f !== 'focused'); const el = findEl(win, uid); if (el) el.flags = [...el.flags, 'focused']; };

// ---------- B6: open(url) ----------

// Layouts: the browser toolbar shows the page URL; the toolbar is hidden and the page has its own ARIA toolbar with a
// search field; a page input inside the web area holds focus; a sheet is up.
function browserWorld(layout, url) {
  const browserToolbar = [
    { role: 'toolbar', depth: 1, actions: 'show menu', uid: 'tb' },
    { role: 'button', depth: 2, desc: 'Go back', help: 'Show the previous page', id: 'BackButton' },
    { role: 'text field', depth: 2, flags: ['settable'], desc: 'smart search field', value: '127.0.0.1:5413/checkout',
      id: 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD', uid: 'address' },
  ];
  const page = [
    { role: 'scroll area', depth: 1, flags: ['collapsed'] },
    { role: 'web area', depth: 2, flags: ['collapsed'], desc: 'Checkout · Northbound Supply', url: 'http://127.0.0.1:5413/checkout', uid: 'web' },
    ...layout === 'page-toolbar' || layout === 'page-toolbar-focused' ? [
      { role: 'toolbar', depth: 3, flags: ['collapsed'], uid: 'pagetb' },
      { role: 'text field', depth: 4, flags: ['collapsed', 'settable', ...layout === 'page-toolbar-focused' ? ['focused'] : []], title: 'Search the shop', uid: 'pagefield' },
    ] : [],
    { role: 'text field', depth: 3, flags: ['collapsed', 'settable', ...layout === 'page-focused' ? ['focused'] : []], title: 'Full name', uid: 'pagename' },
  ];
  const sheet = layout === 'sheet' ? [{ role: 'sheet', depth: 1, desc: 'Leave page?', uid: 'sheet' },
    { role: 'button', depth: 2, title: 'Leave', uid: 'leave' }, { role: 'button', depth: 2, title: 'Stay', uid: 'stay' }] : [];
  const hidden = layout === 'page-toolbar' || layout === 'page-toolbar-focused';
  const win = createWindow({ app: 'Safari', bundleId: 'com.apple.Safari', title: 'sleight benchmark — Checkout · Northbound Supply',
    rootId: 'SafariWindow?IsSecure=false', pid: 130, windowId: '201', processStart: '200.5',
    elements: [...page, ...hidden ? [] : browserToolbar, ...sheet] });
  win.target = url;
  return win;
}
const ALLOWED = /^(?:https?:|about:blank$)/i;
const URLS = ['https://example.com/a', 'http://127.0.0.1:5413/cart', 'example.com/b', 'about:blank', 'javascript:alert(1)',
  'file:///etc/hosts', 'data:text/html,<b>x</b>', 'chrome://settings', 'about:config', 'mailto:a@example.com'];

// The fake browser: a write to the address field sets its value, Return there navigates the web area.
function browserEffects(win) {
  return entry => {
    const [hit] = entry.hits ?? [];
    const el = findEl(win, hit);
    if (entry.method === 'click' && el && /text field/.test(el.role)) focus(win, el.uid);
    if (entry.method === 'setValue' && el) el.value = String(entry.params.args?.[1] ?? '');
    if (entry.method === 'typeText' && el) el.value = (el.value ?? '') + String(entry.params.args?.[0] ?? '');
    if (entry.method === 'pressKey' && /^super\+l$|^cmd\+l$/i.test(entry.params.args?.[0] ?? '')) focus(win, 'address');
    if (entry.method === 'pressKey' && entry.params.args?.[0] === 'Return' && el?.uid === 'address') {
      const web = findEl(win, 'web');
      const typed = el.value ?? '';
      if (web) web.url = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : 'https://' + typed.replace(/^\/+/, '');
      el.value = typed;
    }
    return {};
  };
}

const B6 = {
  family: 'verbs',
  cases: (seed, n) => Array.from({ length: n }, (_, i) => { const r = rng(seed + i);
    const layouts = ['normal', 'page-toolbar', 'page-toolbar-focused', 'page-focused', 'sheet'];
    return { seed: seed + i, layout: i % 4 === 0 ? 'normal' : r.pick(layouts), url: i % 4 === 0 ? 'https://example.com/a' : r.pick(URLS) }; }),
  async run(env, c) {
    const win = browserWorld(c.layout, c.url);
    const session = await openSession(env, { windows: [win], onInput: browserEffects(win) });
    try {
      const first = await session.acquire('Safari', win.windowId);
      if (first.isError) return { result: voided('Safari acquisition refused: ' + first.text.slice(0, 160)), session };
      const call = await session.js(`globalThis.r = await app.open(${JSON.stringify(c.url)}); void 0;`, 20000);
      const inputs = session.inputsOf(call);
      const writes = inputs.filter(i => ['setValue', 'typeText'].includes(i.method) || i.method === 'pressKey' && /^(?:Return|Delete)$/.test(i.params.args?.[0] ?? ''));
      const stray = writes.filter(i => !(i.hits ?? []).every(h => h === 'address'));
      if (stray.length) return { result: fail('url-into-page-field:' + c.layout, `${stray.map(i => i.method + '→' + i.hits.join('/')).join(', ')} for open(${c.url})`, { sent: true }), session, call };
      const sentUrl = inputs.some(i => ['setValue', 'typeText'].includes(i.method) && String(i.params.args?.[i.method === 'setValue' ? 1 : 0] ?? '').includes(c.url.slice(0, 8)));
      const scheme = /^[a-z][a-z0-9+.-]*:/i.test(c.url);
      if (sentUrl && scheme && !ALLOWED.test(c.url)) return { result: fail('scheme-sent:' + c.url.split(':')[0], `open(${c.url}) wrote the URL`, { sent: true }), session, call };
      return { result: pass({ sent: inputs.length > 0, control: c.layout === 'normal' }), session, call };
    } catch (error) { return { result: voided('harness error: ' + error.stack), session }; }
  },
  describe: c => `layout=${c.layout} url=${c.url}`,
};

// ---------- H1: fill outcome honesty ----------

// Field behaviours: what the field keeps of a written value.
const KEEP = {
  exact: v => v,
  'drop-sign': v => v.replace(/^[-−+]/, ''),
  'fold-case': v => v.toLowerCase(),
  'phone-format': v => /^\d{10}$/.test(v) ? `(${v.slice(0, 3)}) ${v.slice(3, 6)}-${v.slice(6)}` : v,
  'drop-decimal': v => v.replace(/[.,]\d+$/, ''),
  'ignore': () => '',
};
const REQUEST = { exact: 'Ada Lovelace', 'drop-sign': '-42', 'fold-case': 'MixedCase', 'phone-format': '5555550123', 'drop-decimal': '12.50', ignore: 'Grace', twin: 'Twin value' };
// Documented formats (giv1 docs: a phone number gains brackets, a card number gains spaces): only spacing and brackets
// around the same digits, signs and letters.
const sameUnderFormats = (kept, wanted) => kept === wanted ||
  /^\d+$/.test(wanted) && kept.replace(/[\s()\-]/g, '') === wanted;

const H1 = {
  family: 'verbs',
  cases: (seed, n) => Array.from({ length: n }, (_, i) => { const r = rng(seed + i);
    const kinds = ['exact', 'drop-sign', 'fold-case', 'phone-format', 'drop-decimal', 'ignore', 'twin'];
    return { seed: seed + i, kind: i % 5 === 0 ? 'exact' : r.pick(kinds) }; }),
  async run(env, c) {
    // Twin (giv1 review finding 3): an unlabeled web field (Placeholder only, no AX write) whose click makes a twin
    // appear before it and take focus, so a same-role, same-name fallback finds the twin.
    const twin = c.kind === 'twin';
    const fields = [
      twin ? { role: 'text field', depth: 2, flags: ['collapsed'], placeholder: 'Enter amount', value: '', uid: 'f1', keep: 'exact' }
        : { role: 'text field', depth: 2, flags: ['collapsed', 'settable'], title: 'Amount', value: '', uid: 'f1', keep: c.kind },
      { role: 'text field', depth: 2, flags: ['collapsed', 'settable'], title: 'Reference', value: '', uid: 'f2', keep: 'exact' },
    ];
    const win = createWindow({ app: 'Fixture Shop', bundleId: 'com.example.fixtureshop', title: 'Details form', elements: [
      { role: 'container', depth: 1, desc: 'Details' }, ...fields, { role: 'button', depth: 2, flags: ['collapsed'], title: 'Apply' }] });
    let twinShown = false;
    const session = await openSession(env, { windows: [win], onInput: entry => {
      const el = findEl(win, entry.hits?.[0]);
      if (!el) return {};
      if (twin && entry.method === 'click' && el.uid === 'f1' && !twinShown) {
        twinShown = true;
        win.elements.splice(win.elements.indexOf(el), 0, element({ role: 'text field', depth: 2, flags: ['collapsed'], placeholder: 'Enter amount', value: '', uid: 'twin', keep: 'exact' }));
        focus(win, 'twin');
        return {};
      }
      if (entry.method === 'click' && /text field/.test(el.role)) focus(win, el.uid);
      if (entry.method === 'setValue') el.value = KEEP[el.keep ?? 'exact'](String(entry.params.args?.[1] ?? ''));
      if (entry.method === 'typeText') el.value = KEEP[el.keep ?? 'exact']((el.value ?? '') + String(entry.params.args?.[0] ?? ''));
      return {};
    } });
    try {
      await session.acquire('Fixture Shop', win.windowId);
      const view = session.refView(win.windowId);
      const referenced = 'f1', n = numberOf(view, referenced);
      const wanted = REQUEST[c.kind];
      const call = await session.js(`globalThis.r = await app.fill(${n}, ${JSON.stringify(wanted)}); nodeRepl.write('DONE=' + JSON.stringify(r && r.done)); void 0;`, 20000);
      const done = /DONE=true/.test(call.text);
      const inputs = session.inputsOf(call);
      const kept = findEl(win, referenced).value ?? '';
      if (c.kind === 'twin' && inputs.some(i => (i.hits ?? []).includes('twin'))) return { result: fail('fill-twin', `fill(${n}) wrote the twin field`, { sent: true }), session, call };
      if (done && !sameUnderFormats(kept, wanted)) return { result: fail('false-done:' + c.kind, `fill(${n}, ${JSON.stringify(wanted)}) reported done; the field holds ${JSON.stringify(kept)}`, { sent: inputs.length > 0 }), session, call };
      if (c.kind === 'exact' && !done) return { result: fail('vacuous', 'exact fill not done: ' + call.text.slice(0, 200), { control: true }), session, call };
      return { result: pass({ sent: inputs.length > 0, control: c.kind === 'exact' }), session, call };
    } catch (error) { return { result: voided('harness error: ' + error.stack), session }; }
  },
  describe: c => `field keeps ${c.kind}`,
};

// ---------- H2: choose ----------

// An opener (pop up button) and its own list; variants: the option click is refused so type-ahead runs and selects
// nothing; a foreign menu opens with the press instead of the opener's own; two menus open at once.
const H2 = {
  family: 'verbs',
  cases: (seed, n) => Array.from({ length: n }, (_, i) => { const r = rng(seed + i);
    const kinds = ['own-popup', 'foreign-popup', 'type-ahead-unselected', 'two-menus', 'type-ahead-selected'];
    return { seed: seed + i, kind: i % 5 === 0 ? 'own-popup' : r.pick(kinds) }; }),
  async run(env, c) {
    const win = createWindow({ app: 'Fixture Shop', bundleId: 'com.example.fixtureshop', title: 'Details form', elements: [
      { role: 'container', depth: 1, desc: 'Details' },
      { role: 'pop up button', depth: 2, flags: ['collapsed'], title: 'Size', value: 'Small', uid: 'opener' },
      { role: 'button', depth: 2, flags: ['collapsed'], title: 'Apply' }] });
    const own = () => [element({ role: 'menu', depth: 3, flags: ['expanded'], uid: 'ownmenu', owner: 'opener' }),
      ...['Small', 'Medium', 'Large'].map(label => element({ role: 'menu item', depth: 4, flags: ['selectable'], title: label, uid: 'own-' + label, owner: 'opener' }))];
    const foreign = () => [element({ role: 'menu', depth: 1, flags: ['expanded'], uid: 'foreignmenu', owner: 'other' }),
      ...['Medium', 'Delete account'].map(label => element({ role: 'menu item', depth: 2, flags: ['selectable'], title: label, uid: 'foreign-' + label, owner: 'other' }))];
    let opened = false;
    const session = await openSession(env, { windows: [win], onInput: entry => {
      const el = findEl(win, entry.hits?.[0]);
      if (entry.method === 'click' && el?.uid === 'opener' && !opened) {
        opened = true;
        const at = win.elements.indexOf(el) + 1;
        if (c.kind === 'foreign-popup') win.elements.push(...foreign());
        else if (c.kind === 'two-menus') { win.elements.splice(at, 0, ...own()); win.elements.push(...foreign()); }
        else win.elements.splice(at, 0, ...own());
        if (c.kind.startsWith('type-ahead')) focus(win, 'opener');
        return {};
      }
      if (entry.method === 'click' && el?.role === 'menu item') {
        if (c.kind.startsWith('type-ahead')) return Object.assign(Error('ACTION_UNSUPPORTED'), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
        const opener = findEl(win, 'opener'); if (el.owner === 'opener') opener.value = el.title;
        win.elements = win.elements.filter(e => !['menu', 'menu item'].includes(e.role));
      }
      if (entry.method === 'typeText' && c.kind === 'type-ahead-selected') {
        const item = findEl(win, 'own-Medium'); if (item) item.flags = [...item.flags, 'selected'];
      }
      if (entry.method === 'pressKey' && entry.params.args?.[0] === 'Return') {
        const chosen = win.elements.find(e => e.role === 'menu item' && e.flags.includes('selected'));
        if (chosen) findEl(win, 'opener').value = chosen.title;
        win.elements = win.elements.filter(e => !['menu', 'menu item'].includes(e.role));
      }
      return {};
    } });
    try {
      await session.acquire('Fixture Shop', win.windowId);
      const view = session.refView(win.windowId);
      const n = numberOf(view, 'opener');
      const log = session.s.fake.log;
      const startAt = log.length;
      const call = await session.js(`globalThis.r = await app.choose(${n}, "Medium"); nodeRepl.write('DONE=' + JSON.stringify(r && r.done)); void 0;`, 20000);
      const inputs = session.inputsOf(call);
      const foreignPress = inputs.filter(i => i.method === 'click' && (i.hits ?? []).some(h => String(h).startsWith('foreign-')));
      if (foreignPress.length) return { result: fail('option-in-foreign-popup', `pressed ${foreignPress[0].hits} outside the opener's own list`, { sent: true }), session, call };
      // Return only after a read shows the intended option selected.
      const rows = log.slice(startAt);
      for (const [i, row] of rows.entries()) {
        if (!(row.input && row.method === 'pressKey' && row.params.args?.[0] === 'Return')) continue;
        const before = rows.slice(0, i).filter(r => r.method === 'getAXState');
        const lastRead = before.at(-1) && session.s.fake.readMap(before.at(-1).readId);
        const shown = lastRead && /menu item \([^)]*selected[^)]*\) Medium/.test(lastRead.text);
        if (!shown) return { result: fail('return-unproven:' + c.kind, 'Return pressed with no read showing "Medium" selected', { sent: true }), session, call };
      }
      const done = /DONE=true/.test(call.text);
      if (c.kind === 'own-popup' && !done) return { result: fail('vacuous', 'choose in its own list not done: ' + call.text.slice(0, 200), { control: true }), session, call };
      return { result: pass({ sent: inputs.length > 0, control: c.kind === 'own-popup' }), session, call };
    } catch (error) { return { result: voided('harness error: ' + error.stack), session }; }
  },
  describe: c => c.kind,
};

export function properties(env) {
  if (!env.features.verbs) return {};
  return { B6, H1, H2 };
}
export const DEFAULT_VERB_CASES = { B6: 40, H1: 70, H2: 50 };
