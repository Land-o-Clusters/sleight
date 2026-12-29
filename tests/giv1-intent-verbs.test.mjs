// GIV1: Glide intent verbs (open, fill, choose, find, waitFor) against recorded Safari and Firefox trees.
// Every tree in fixtures/giv1-recorded-trees.json is copied whole from a Glide bank transcript (its `source` names the
// bank, slot and tool call). Derived states below change only a value, a state flag or a focus footer on a recorded
// line. Dispatch checks use an inert input sink and the production row-class checks.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import * as verbs from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { createMacReadState, compareMacElement } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import * as api from '../plugins/sleight/lib/repl/client.mjs';
import { normalizeRuntimeCell } from '../plugins/sleight/lib/runtime-api.mjs';
import { createActionLedger } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { fieldClass } from '../plugins/sleight/lib/action-outcomes.mjs';
import { refuseMacInputRowClasses } from '../plugins/sleight/lib/mac-safety.mjs';

const verbsUrl = new URL('../plugins/sleight/lib/repl/intent-verbs.mjs', import.meta.url);
const source = readFileSync(verbsUrl, 'utf8');
// A patched module loads from a data: URL, so its relative imports are made absolute.
const absoluteImports = (text, base) => text.replace(/(from\s+)'(\.\.?\/[^']+)'/g, (all, lead, path) => `${lead}'${new URL(path, base).href}'`);
const recorded = JSON.parse(readFileSync(new URL('./fixtures/giv1-recorded-trees.json', import.meta.url), 'utf8'));
const tree = name => recorded[name].tree;
const edit = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `one recorded site for ${JSON.stringify(from.slice(0, 50))}`);
  return text.replace(from, to);
};
const SHOP = 'http://127.0.0.1:5420/t/smoke-red/shop/';
// A derived tree that drops or adds a row is renumbered from 0, as the driver numbers every read (the parent refuses a
// gap as DRIVER_PROTOCOL). The focus footer follows its row.
const renumber = text => {
  const map = new Map();
  let next = 0;
  return text.split('\n').map(line => {
    const row = /^(\t*)(\d+) (.*)$/.exec(line);
    if (row) { map.set(row[2], String(next)); return `${row[1]}${next++} ${row[3]}`; }
    return line.replace(/^(The focused UI element is )(\d+) /, (all, lead, n) => lead + (map.get(n) ?? n) + ' ');
  }).join('\n');
};

// Safari address bar (as3-safari smoke-red G, calls 4, 8, 9).
const S = {};
S.unfocused = tree('safari-address-unfocused');
S.focused = tree('safari-address-focused');
const focusedLine = S.focused.split('\n').find(line => /^\t+18 text field \(focused, settable\)/.test(line));
const focusedValue = /Value: (.*?), Placeholder:/.exec(focusedLine)[1];
const withField = (value, base = S.focused) => base.split('\n').map(line => /^(?:\t+18 |The focused UI element is 18 )text field \(focused/.test(line)
  ? line.replace('Value: ' + focusedValue, 'Value: ' + value).replace(/, Selected text: `[^`]*`/, '') : line).join('\n');
S.written = withField(SHOP);
S.completed = withField(SHOP + 'cart');
// The completion Safari typed into this field in safari-haiku form-travel G (gint26-run1, call 9).
S.diverged = withField('howsweeteats.com/2012/05/fresh-st…');
S.loading = tree('safari-shop-loaded');
// Loaded: the recorded Stop line becomes the Reload line recorded at call 4 (row 21).
S.loaded = edit(S.loading, '94 button Stop loading this page, Description: Stop loading this page, Help: Stop loading this page, ID: ReloadButton',
  '94 button Reload this page, Description: Reload this page, Help: Reload this page, ID: ReloadButton');
S.redirected = edit(S.loaded, 'Description: Tidewell Demo Shop, URL: http://127.0.0.1:5420/t/smoke-red/shop/\n',
  'Description: Tidewell Demo Shop, URL: http://127.0.0.1:5420/t/smoke-red/shop/cart\n');

// Firefox address bar (as3-firefox survey-p10 G call 7, smoke-red G calls 3 and 11).
const F = {};
F.survey = tree('firefox-survey');
const comboLine = '18 combo box (collapsed, settable) Description: Search with Google or enter address, Value: http://127.0.0.1:5413/survey';
F.focused = edit(edit(F.survey, comboLine, comboLine.replace('(collapsed, settable)', '(focused, collapsed, settable)')),
  'The focused UI element is 29 web area (focused) Description: Customer survey · Tidewell, URL: http://127.0.0.1:5413/survey',
  'The focused UI element is 18 combo box (focused, collapsed, settable) Description: Search with Google or enter address, Value: http://127.0.0.1:5413/survey');
F.written = edit(F.focused, '(focused, collapsed, settable) Description: Search with Google or enter address, Value: http://127.0.0.1:5413/survey\n',
  '(focused, collapsed, settable) Description: Search with Google or enter address, Value: ' + SHOP + '\n');
F.loaded = tree('firefox-shop-loaded');
F.empty = tree('firefox-empty');

// Safari Region select (cc-dropdown-safari G, calls 2 and 3).
const R = { closed: tree('safari-region-closed'), open: tree('safari-region-open') };
R.chosen = edit(R.closed, '13 pop up button (collapsed) Region, Value: Choose a region', '13 pop up button (collapsed) Region, Value: Coast');

const safariSelects = JSON.parse(readFileSync(new URL('./fixtures/gsel1-safari-selects.json', import.meta.url), 'utf8'));
const safariVerbs = verbs;

test('GSEL1 recorded Safari Country selects from the native list beside its empty AX child', async () => {
  const { closed, open } = safariSelects.travel;
  const chosen = edit(closed, '32 pop up button (collapsed) Country, Value: Choose a country',
    '32 pop up button (collapsed) Country, Value: Japan');
  const { ops, calls } = machine({ closed, open, chosen }, 'closed', [
    { method: 'click', args: [32], to: 'open', result: { delivery: 'sent-unverified', safariPopupPressed: true } },
    { method: 'click', args: [65], to: 'chosen' },
  ]);
  assert.equal((await safariVerbs.createIntentVerbs(ops).choose(32, 'Japan')).done, true);
  assert.deepEqual(calls, [['click', 32], ['click', 65]]);
});

// Firefox Country select (gint23-e5 firefox form-travel G, calls 14, 24 and 25). Call 16's displayed tree is cut by
// the error display, so the open state is call 24's tree with the selection back on the first row.
const C = { closed: tree('firefox-country-closed'), typed: tree('firefox-country-typed'), chosen: tree('firefox-country-chosen') };
C.open = edit(edit(C.typed, '159 menu item (selected, collapsed) Japan', '159 menu item (selectable, collapsed) Japan'),
  '156 menu item (selectable, collapsed) Choose a country', '156 menu item (selected, collapsed) Choose a country');
C.otherTyped = edit(C.open, '156 menu item (selected, collapsed) Choose a country', '156 menu item (selectable, collapsed) Choose a country')
  .replace('158 menu item (selectable, collapsed) Chile', '158 menu item (selected, collapsed) Chile');

// Firefox survey fields (call 7; the Value suffix copies row 176's recorded "text entry area ..., Value: ..." shape).
const V = { blank: F.survey };
V.written = edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (settable) Reference code, Value: p10\n');
V.phone = edit(V.blank, '48 text field (settable) Email\n', '48 text field (settable) Email, Value: (555) 123-4567\n');
V.other = edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (settable) Reference code, Value: P-10 (taken)\n');
V.focused = edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (focused, settable) Reference code\n')
  .replace(/The focused UI element is 29 .*$/m, 'The focused UI element is 44 text field (focused, settable) Reference code');
V.secure = edit(V.blank, '48 text field (settable) Email\n', '48 secure text field <redacted>\n');
const focusOn = (text, from, to, footer) => edit(text, from, to).replace(/The focused UI element is 29 .*$/m, 'The focused UI element is ' + footer);
V.secureFocused = focusOn(V.secure, '48 secure text field <redacted>\n', '48 secure text field (focused) <redacted>\n', '48 secure text field (focused) <redacted>');
V.otherFocused = focusOn(V.other, '44 text field (settable) Reference code, Value: P-10 (taken)\n',
  '44 text field (focused, settable) Reference code, Value: P-10 (taken)\n', '44 text field (focused, settable) Reference code, Value: P-10 (taken)');

// A scripted app over the real parent read state (C1, mac-driver/diff.mjs). Reads return the current state and are
// returned to the cell, as the runtime does. The start tree is the one the caller was shown. The verb's queries go to
// the parent's resolveRef, rebind and handlesFor. Each input takes an admission read of the current state and binds
// its handle there with the parent's assertCurrent; the bound row number is what the rules match. Inputs follow the
// first unused matching rule, and anything unscripted fails the test. A rule may switch the state again after some
// reads (a page that finishes loading).
const CELL = 'cell-1';
const bundles = { Safari: 'com.apple.Safari', Firefox: 'org.mozilla.firefox' };
const windowOf = text => {
  const [, title, app] = /^Window: "(.*)", App: (.*)\.$/.exec(text.split('\n', 1)[0]);
  return { windowId: '29969', pid: 86201, processStart: '1795318755.572101', bundleId: bundles[app] ?? 'org.test.app', app, title, identityVerified: true };
};
function machine(trees, start, rules, { readState = createMacReadState } = {}) {
  let state = start, clock = 0, pending, readId = 0, latest, modalElsewhere = null;
  let lastInput;
  const calls = [], lines = [];
  let reads = 0, rearmed = 0;
  const parent = readState();
  const binding = () => ({ windowId: '29969', processStart: '1795318755.572101', readId: latest });
  const addresses = new Map();
  const observe = () => {
    const text = trees[state];
    // A repeated native observation keeps its objects, including unnamed
    // twins. The security fixtures change only flags on those same objects.
    const key = state === 'now' && start === 'before' ? trees.before : text;
    if (!addresses.has(key)) addresses.set(key, [...text.matchAll(/^\t*\d+ /gm)].map((_, i) => 1 + addresses.size * 10000 + i));
    return parent.read({ window: windowOf(text), readId: ++readId, text, truncated: false,
      [Symbol.for('sleight.rowKeys')]: () => [addresses.get(key)] });
  };
  // The caller was shown the start tree in an earlier cell.
  const shown = observe();
  parent.prepareDisplay([{ type: 'text', text: shown.text }], [shown], { projections: new Map([[shown, shown.text]]) }).commit();
  latest = shown.readId;
  const targeted = method => !['typeText', 'pressKey'].includes(method);
  const ops = {
    read: async () => {
      reads++;
      if (pending && --pending.reads <= 0) { state = pending.to; pending = undefined; }
      const snapshot = observe();
      parent.returnToCell(snapshot, CELL);
      latest = snapshot.readId;
      return snapshot.text;
    },
    act: async (method, ...args) => {
      let complete;
      if (targeted(method)) {
        // The parent resolves against the most recent returned tree.
        complete = assertCurrent(parent, method, { ...binding(), args: structuredClone(args) }, CELL);
        args = [complete.targets[0], ...args.slice(1)];
      }
      refuseMacInputRowClasses(method, args, {}, trees[state], windowOf(trees[state]));
      calls.push([method, ...args]);
      const rule = rules.find(r => !r.used && r.method === method && (r.args === undefined || isDeepStrictEqual(r.args, args)));
      if (!rule) throw Object.assign(Error(`unscripted ${method}(${JSON.stringify(args)}) in ${state}`), { code: 'TEST_UNSCRIPTED' });
      rule.used = true;
      if (rule.error) throw Object.assign(Error(rule.error.code), { delivery: 'not-sent', retry: 'safe', ...rule.error });
      complete?.();
      if (rule.to) state = rule.to;
      if (rule.then) pending = { ...rule.then };
      const result = rule.result ?? { delivery: 'sent-verified' };
      if (result.delivery !== 'not-sent') lastInput = result;
      return result;
    },
    isLastInput: result => lastInput !== undefined && result === lastInput,
    inputEpoch: async () => 0,
    resolve: async (method, target) => parent.resolveRef(method, { ...binding(), args: [structuredClone(target)] }, CELL),
    // The runtime passes the cell to both queries (runtime-select.mjs verbQuery), so handles end with it.
    rebind: async handle => parent.rebind(handle, binding(), CELL),
    handles: async rows => parent.handlesFor(binding(), rows, CELL),
    // The app's other windows: none shows a modal unless a test sets one (D7a).
    envelope: async () => modalElsewhere,
    write: line => lines.push(line), rearm: () => { rearmed++; },
    scope: (name, args, operation) => operation(), sleep: async ms => { clock += ms; }, now: () => clock,
  };
  return { ops, calls, lines, final: () => trees[state], reads: () => reads, rearmed: () => rearmed, parent, latest: () => latest,
    jump: name => { state = name; }, modalElsewhere: subrole => { modalElsewhere = subrole; },
    // The real client's driver: a read that the worker sees, then its id is the parent's.
    readReply: async () => { const text = await ops.read(); return { window: windowOf(trees[state]), text, readId: latest, truncated: false }; } };
}
const fillCases = [
  ['AX write holds', V, 'blank', 44, 'p10', [{ method: 'setValue', args: [44, 'p10'], to: 'written' }], true],
  ['already holding the value takes the AX write', V, 'written', 44, 'p10', [{ method: 'setValue', args: [44, 'p10'] }], true],
  ['secure field: SECURE_FIELD, nothing sent', V, 'secure', 48, 'hunter22', [], false, 'secure'],
  ['a field named Password is secure: SECURE_FIELD, nothing sent', V, 'passwordNamed', 48, 'hunter22', [], false, 'secure'],
  ['a field holding bullets is secure: SECURE_FIELD, nothing sent', V, 'bullets', 48, 'hunter22', [], false, 'secure'],
  ['numeric text', V, 'blank', 44, 10, [{ method: 'setValue', args: [44, '10'], to: 'ten' }], true],
  // The recorded focused field carries `Selected text`, which the write clears. D8: selected text is state, like Value,
  // so C1 follows the field into the next read.
  ['Safari address field takes the AX write across the Selected text change (D8)', S, 'focused', 18, SHOP,
    [{ method: 'setValue', args: [18, SHOP], to: 'written' }], true],
  ['Firefox combo address takes the AX write', F, 'focused', 18, SHOP, [{ method: 'setValue', args: [18, SHOP], to: 'written' }], true],
  // Recorded at call 4: Safari's tree already shows the URL that setValue wrote, while the page never moved.
  ['the recorded field already showing the written URL counts for fill (not for open)', S, 'unfocused', 20, SHOP,
    [{ method: 'setValue', args: [20, SHOP] }], true],
  ['empty text clears through the AX write', V, 'written', 44, '', [{ method: 'setValue', args: [44, ''], to: 'blank' }], true],
];
V.ten = edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (settable) Reference code, Value: 10\n');
V.passwordNamed = edit(V.blank, '48 text field (settable) Email\n', '48 text field (settable) Password\n');
V.bullets = edit(V.blank, '48 text field (settable) Email\n', '48 text field (settable) Email, Value: ••••••\n');
for (const [name, trees, start, target, text, rules, expected, kind] of fillCases) test(`GIV1 fill: ${name}`, async () => {
  const run = machine(trees, start, rules);
  if (kind === 'secure') {
    await assert.rejects(verbs.createIntentVerbs(run.ops).fill(target, text), { code: 'SECURE_FIELD', delivery: 'not-sent' });
    assert.deepEqual(run.calls, [], 'nothing sent to a secure field');
    return;
  }
  const result = await verbs.createIntentVerbs(run.ops).fill(target, text);
  assert.equal(result.done, expected, run.lines.join('\n'));
  assert.ok(rules.every(rule => rule.used), 'every scripted step ran: ' + JSON.stringify(run.calls));
  assert.equal(run.lines.length, 1);
  const final = run.final(), row = typeof target === 'number' ? target : 44;
  // The Safari field is row 20 unfocused and row 18 once focused (recorded calls 4 and 8).
  const lineFor = n => final.split('\n').find(l => new RegExp(`^\\t*${n} `).test(l)) ?? '';
  const line = row === 20 && !/ text field /.test(lineFor(20)) ? lineFor(18) : lineFor(row);
  const value = /Value: (.*?)(?:, (?:Details|Placeholder|ID|URL|Selected text|Secondary Actions): |$)/.exec(line)?.[1] ?? '';
  const holds = value === String(text);
  // 0 false done: done needs the next recorded read to hold the value. A not-done or not-verified verdict never
  // claims it; only "not done" (a read the verb could check) must agree with the read.
  if (result.done) assert.ok(holds, 'a done verdict matches the next recorded read: ' + line);
  else if (!/not verified/.test(run.lines[0])) assert.ok(!holds || /nothing sent/.test(run.lines[0]), 'a not-done verdict matches the next recorded read: ' + line);
});
C.noneTyped = edit(C.open, '156 menu item (selected, collapsed) Choose a country', '156 menu item (selectable, collapsed) Choose a country');
// D9 control: the recorded Japan option as a button (only the role on line 159 changed). A button under the
// "Book a trip · Skyway" container keeps D1, so it gets no handle and nothing is pressed.
C.buttonOpen = edit(C.open, '159 menu item (selectable, collapsed) Japan, ID: menuItemHit:', '159 button Japan, ID: menuItemHit:');

// D17a requires an AX edge the Firefox recording does not carry. For the positive-path variants,
// move the recorded menu under the actual opener and preserve its rows, options, and focus.
const tiedCountry = { ...C };
const countryNumbers = new Map();
for (const name of ['open', 'typed', 'otherTyped', 'noneTyped', 'buttonOpen']) {
  const lines = C[name].split('\n');
  const start = lines.findIndex(line => /^\t+155 menu /.test(line));
  const end = lines.findIndex((line, i) => i > start && /^\t{0,2}\S/.test(line));
  const branch = lines.splice(start, end - start);
  const parent = lines.findIndex(line => /^\t+62 pop up button /.test(line));
  const depth = /^\t*/.exec(lines[parent])[0].length;
  lines[parent] = lines[parent].replace(/\bcollapsed\b/, 'expanded');
  lines.splice(parent + 1, 0, ...branch.map(line => '\t'.repeat(depth - 1) + line));
  lines.splice(lines.findIndex(line => /^\t+2 pop up button /.test(line)), 1);
  if (name === 'open') {
    let n = 0;
    for (const line of lines) {
      const id = /^\t*(\d+) /.exec(line);
      if (id) countryNumbers.set(Number(id[1]), n++);
    }
  }
  tiedCountry[name] = renumber(lines.join('\n'));
}
test('GIV1C find and waitFor return parent handles from one read, and waitFor polls until the row shows', async () => {
  const run = machine(R, 'closed', []);
  const api = verbs.createIntentVerbs(run.ops);
  const isHandle = value => Object.keys(value).length === 1 && /^h[0-9a-f]{32}$/.test(value.handle);
  const openers = await api.findAll({ role: 'pop up button' });
  assert.equal(openers.length, 2); assert.ok(openers.every(isHandle));
  // giv2 (GTF-D1): find returns the one match as a handle, and null with a findAll hint for several.
  assert.ok(isHandle(await api.find({ role: 'pop up button', label: 'region' })));
  assert.equal((await api.findAll('Workshop assignment')).length, 2);
  assert.equal(await api.find('Workshop assignment'), null);
  assert.equal(run.reads(), 4, 'one read per find');
  assert.match(run.lines[0], /^findAll -> 2 matches \("pop up button Region", "pop up button Workshop"\)$/);
  assert.match(run.lines[1], /^find -> 1 match \("pop up button Region"\)$/);
  assert.match(run.lines[3], /^find -> not one: 2 matches \(.*\); findAll returns them all$/);
  // The handle names the row of the read find took: input on it binds there (B4).
  const region = await api.find({ role: 'pop up button', label: 'Region' });
  assert.deepEqual(assertCurrent(run.parent, 'click', { windowId: '29969', processStart: '1795318755.572101', readId: run.latest(), args: [region] }, CELL).targets, [13]);
  const later = machine(R, 'closed', [{ method: 'click', args: [13], to: 'closed', then: { reads: 3, to: 'open' } }]);
  const opener = await verbs.createIntentVerbs(later.ops).find({ role: 'pop up button', label: 'Region' });
  later.lines.length = 0;
  await later.ops.act('click', opener);
  const hits = await verbs.createIntentVerbs(later.ops).waitFor({ role: 'menu item', label: 'Coast' }, 3000);
  // A row that exists only in the verb's own read still comes back, as a handle on that read.
  assert.equal(hits.length, 1); assert.ok(isHandle(hits[0]));
  assert.equal(hits.waitedMs, 300, 'returned on the third read, 150 ms apart');
  assert.deepEqual(later.lines, ['waitFor -> 1 match after 300 ms ("menu item Coast")']);
  assert.equal(later.rearmed(), 1, 'the cell still ends with a displayed read');
  const none = machine(R, 'closed', []);
  // Sonnet 6: no match is null, so `if (await app.waitFor(...))` reads as the docs say (an empty array is truthy).
  assert.equal(await verbs.createIntentVerbs(none.ops).waitFor({ label: 'Coast' }, 600), null);
  assert.deepEqual(none.lines, ['waitFor -> no match after 600 ms']);
  const absent = machine(R, 'closed', []);
  assert.equal(await verbs.createIntentVerbs(absent.ops).find({ label: 'Coast' }), null);
  const load = machine(S, 'loading', [{ method: 'pressKey', args: ['Return'], to: 'loading', then: { reads: 2, to: 'loaded' } }]);
  await load.ops.act('pressKey', 'Return');
  assert.equal((await verbs.createIntentVerbs(load.ops).waitFor(null, 3000)).length, 1);
  assert.match(load.lines[0], /^waitFor -> 1 match after 150 ms \("web area Tidewell Demo Shop"\)$/);
  // A condition that already holds returns on the first read, with no wait.
  const now = machine(R, 'open', []);
  const immediate = await verbs.createIntentVerbs(now.ops).waitFor({ label: 'Coast' }, 3000);
  assert.equal(immediate.waitedMs, 0);
  assert.equal(now.reads(), 1);
  assert.doesNotMatch(JSON.stringify(immediate), /waited/, 'the waited time never prints with the handles');
});

test('GIV1C a handle from find binds exactly', async () => {
  const trees = { blank: V.blank };
  const same = machine(trees, 'blank', [{ method: 'click', args: [48] }]);
  const here = await verbs.createIntentVerbs(same.ops).find({ role: 'text field', label: 'Email' });
  await same.ops.act('click', here);
  assert.deepEqual(same.calls, [['click', 48]]);
});

test('GIV1 skill points away from fixed sleeps', () => {
  const skill = readFileSync(new URL('../plugins/sleight/skills/drive-mac-apps/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /never `setTimeout`/);
});

test('GIV1C open takes http, https and about:blank, makes a bare host https://, and sends nothing for anything else (D6, D6a)', async () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,x', 'chrome://settings', 'about:config', 'mailto:a@example.com',
    'example', 'two words.com', 'ftp://example.com/']) {
    const run = machine(S, 'unfocused', []);
    await assert.rejects(verbs.createIntentVerbs(run.ops).open(url), { code: 'SLEIGHT_API_MISUSE' }, url);
    assert.equal(run.reads(), 0, url); assert.deepEqual(run.calls, [], url);
  }
  assert.equal(verbs.openTarget('example.com/b'), 'https://example.com/b');
  assert.equal(verbs.openTarget('127.0.0.1:5420/t/smoke-red/shop/'), 'https://127.0.0.1:5420/t/smoke-red/shop/');
  assert.equal(verbs.openTarget('localhost:3000'), 'https://localhost:3000');
  assert.equal(verbs.openTarget('about:blank'), 'about:blank');
  assert.equal(verbs.openTarget('http://example.com/'), 'http://example.com/');
  // The field gets the normalized URL: a bare host arrives as https://... (B6).
  const https = SHOP.replace('http:', 'https:');
  const run = machine({ focused: S.focused, written: withField(https) }, 'focused',
    [{ method: 'pressKey', args: ['super+l'] }, { method: 'typeText', args: [https], to: 'written' }, { method: 'pressKey', args: ['Return'], to: 'written' }]);
  const result = await verbs.createIntentVerbs(run.ops).open(SHOP.replace('http://', ''));
  assert.equal(result.done, false, 'the page never loads in this script');
  assert.deepEqual(run.calls, [['pressKey', 'super+l'], ['typeText', https], ['pressKey', 'Return']]);
});

test('focused secure CVV stops fill and fillBatch before input', async () => {
  const blank = readFileSync(new URL('./fixtures/glr1e2-safari-form-travel.txt', import.meta.url), 'utf8');
  const [row, indent] = /^(\t+)35 text field .*$/m.exec(blank);
  const existing = 'fixture-existing-value', replacement = 'fixture-replacement-value';
  for (const label of ['CVV']) {
    const focused = `35 secure text field (focused, collapsed, settable) ${label}, Value: ${existing}`;
    const text = edit(edit(blank, row, indent + focused),
      'sleight: no element in this read reports focus.', 'The focused UI element is ' + focused);
    const run = machine({ text }, 'text', []);
    const app = verbs.createIntentVerbs(run.ops);
    const batch = verbs.createIntentVerbs({
      ...run.ops, read: async () => ({ text: await run.ops.read(), fresh: true, truncated: false }),
    });
    const refusal = { code: 'SECURE_FIELD', delivery: 'not-sent' };
    await assert.rejects(app.fill(35, replacement), refusal);
    await assert.rejects(batch.fillBatch([[35, replacement]]), refusal);
    assert.deepEqual(run.calls, [], label);
    for (const value of [existing, replacement]) assert.ok(!run.lines.join('\n').includes(value), label);
  }
});

test('GIV1C fill works in an ordinary sheet', async () => {
  const inside = { blank: renumber(V.blank + '\n\t1000 sheet Rename\n\t\t1001 text field (settable) New name') };
  inside.written = inside.blank.replace('text field (settable) New name', 'text field (settable) New name, Value: p10');
  const parsed = verbs.parseTree(inside.blank), field = parsed.rows.find(row => row.label === 'New name');
  const own = machine(inside, 'blank', [{ method: 'setValue', args: [field.number, 'p10'], to: 'written' }]);
  assert.equal((await verbs.createIntentVerbs(own.ops).fill(field.number, 'p10')).done, true, own.lines.join('\n'));
});

test('GIV1 safety stops end a verb with the original error and no later input', async () => {
  for (const code of ['PERSON_TOOK_OVER', 'PAYMENT_REQUIRED', 'CLIPBOARD_CHANGED', 'IDENTITY_CHANGED', 'APP_BLOCKED', 'USER_STOPPED', 'SECURE_INPUT_ACTIVE']) {
    const run = machine(R, 'closed', [{ method: 'click', args: [13], error: { code, parentSafety: code !== 'PERSON_TOOK_OVER' } }]);
    await assert.rejects(verbs.createIntentVerbs(run.ops).choose(13, 'Coast'), { code });
    assert.equal(run.calls.length, 1, code);
    assert.equal(run.lines.length, 0, code);
  }
  // A fallback code that may have sent input is not a rung refusal either.
  const partial = machine(S, 'focused', [{ method: 'pressKey', args: ['super+l'] },
    { method: 'typeText', args: [SHOP], error: { code: 'TARGET_CHANGED', delivery: 'unknown', charactersDelivered: 1 } }]);
  await assert.rejects(verbs.createIntentVerbs(partial.ops).open(SHOP), { code: 'TARGET_CHANGED' });
  assert.equal(partial.calls.filter(call => call[1] === 'Return').length, 0);
});

test('GIV1D D8: selected text is state; only a row the cell acted on may change it', () => {
  // The recorded focused Safari field (row 18) with its selection cleared, nothing else changed.
  const cleared = S.focused.split('\n').map(line => /^\t+18 text field/.test(line) ? line.replace(/, Selected text: `[^`]*`/, '') : line).join('\n');
  assert.notEqual(cleared, S.focused);
  assert.deepEqual(compareMacElement(S.focused, cleared, 18, { acted: [18] }), { to: 18, invariant: true });
  // Not acted on: the change is drift, as a Value change is (row 18 as target, and as context above Reload at row 20).
  assert.equal(compareMacElement(S.focused, cleared, 18).to, undefined);
  const reload = compareMacElement(S.focused, cleared, 20);
  assert.equal(reload.to, undefined);
  assert.equal(reload.why, 'above:selection-drift');
  // A selection that isn't the driver's closed backtick shape stays identity.
  const open = S.focused.replace(/(\t+18 text field[^\n]*Selected text: `[^`]*)`/, '$1');
  assert.equal(compareMacElement(open, cleared, 18, { acted: [18] }).to, undefined);
});

const diffUrl = new URL('../plugins/sleight/lib/mac-driver/diff.mjs', import.meta.url);
const diffSource = readFileSync(diffUrl, 'utf8');
test('GIV1 runtime preflight admits the verbs on a handle and still refuses unknown methods', () => {
  for (const code of ['await app.open("http://127.0.0.1/");', 'await app.fill(4, "x");', 'await app.choose(4, "Japan");',
    'await app.find({ role: "button" });', 'await app.waitFor("Saved", 2000);']) assert.equal(normalizeRuntimeCell(code).fix, undefined, code);
  assert.match(normalizeRuntimeCell('await app.navigate("http://x/");').fix, /documented app methods/);
});

test('GIV1 ledger folds a verb into one row and counts rung refusals without a stop', () => {
  const ledger = createActionLedger([]);
  const message = (method, args, extra = {}) => ({ method, params: { args }, verb: 'choose', verbId: 3, verbArgs: [61, 'Japan'], ...extra });
  const rowRead = ledger.arrive(message('getAXState', []));
  ledger.settle(rowRead, 'getAXState', { result: { text: 'x' } });
  const open = ledger.arrive(message('click', [61])); ledger.settle(open, 'click', { result: { delivery: 'sent-verified' } });
  const option = ledger.arrive(message('click', [159]));
  // giv1f (Neon 10): the parent's own verdict (rungOwner in repl/client.mjs) says this refusal was the verb's rung.
  ledger.settle(option, 'click', { error: { code: 'STALE_ELEMENT', delivery: 'not-sent', retry: 'safe' } }, undefined, { parentSafety: undefined }, true);
  const typed = ledger.arrive(message('typeText', ['Japan'])); ledger.settle(typed, 'typeText', { result: { delivery: 'sent-unverified' } });
  assert.equal(ledger.rows.length, 1);
  assert.equal(open.reads, 1);
  assert.equal(open.refused, 1);
  assert.equal(open.stopped, undefined);
  assert.match(ledger.format(),
    /^sleight: action ledger\n1 choose\(61,"Japan"\) input sent \[1 reads, 0 keys, 1 rungs refused\]/);
  const stop = createActionLedger([]);
  const paid = stop.arrive(message('click', [61]));
  stop.settle(paid, 'click', { error: { code: 'PAYMENT_REQUIRED', delivery: 'not-sent', retry: 'safe' } }, undefined, { parentSafety: true });
  assert.match(stop.format(true), /1 choose\(61,"Japan"\) stopped PAYMENT_REQUIRED/);
  // fill never prints its text.
  const fill = createActionLedger([]);
  const typedRow = fill.arrive({ method: 'typeText', params: { args: ['secret words'] }, verb: 'fill', verbId: 1, verbArgs: [44] });
  fill.settle(typedRow, 'typeText', { result: { delivery: 'sent-unverified' } });
  assert.ok(!fill.format(true).includes('secret'));
});

// Through the real client and worker: the verb's reads are explicit cell reads, its inputs carry its name, the
// ledger shows one row, a rung refusal leaves the cell successful, and the cell ends with the displayed read.
const window = { windowId: '29969', pid: 86201, processStart: '1795318755.572101', bundleId: 'com.apple.Safari',
  app: 'Safari', title: 'sleight benchmark — Sleight Gate', identityVerified: true,
  bounds: { x: 180, y: 53, width: 1280, height: 900 }, onScreen: true, minimized: false };
function client(t, trees, start, rules, { envelope = { modal: null }, beforeDispatch = async () => {} } = {}) {
  const run = machine(trees, start, rules), contexts = [];
  let facts;
  const repl = api.createReplClient({ platform: 'darwin', fullDocumentation: false, environment: () => ({ LANE_FIXTURE: '1' }),
    finalize: (result, observed) => { facts = observed; return result; },
    dispatch: async (method, params, context) => {
      contexts.push({ method, postRead: context.postRead, cellEndRead: context.cellEndRead, emitsText: context.emitsText, fillWrite: context.fillWrite });
      const reply = await beforeDispatch(method, params, context, run);
      if (reply) return reply;
      if (['getApp', 'getAXState'].includes(method)) return run.readReply();
      // The parent's C1 queries, answered by the machine's real read state with the read id the worker sent.
      if (method === 'verbQuery') {
        const binding = { windowId: params.windowId, processStart: params.processStart, readId: params.readId };
        if (params.kind === 'resolve') return run.parent.resolveRef(params.method, { ...binding, args: params.args }, CELL);
        if (params.kind === 'rebind') return { row: run.parent.rebind(params.handle, binding) };
        if (params.kind === 'handles') return { rows: run.parent.handlesFor(binding, params.rows) };
        if (params.kind === 'openHandle') return { row: run.parent.openHandle(binding, params.number, params.purpose, CELL) };
        if (params.kind === 'envelope') return envelope;
        if (params.kind === 'inputEpoch') return { epoch: 0 };
        // gfast1: this parent model holds no kept read, so fill plans on its own read as before.
        if (params.kind === 'kept') return null;
      }
      const result = await run.ops.act(method, ...params.args);
      return { window: windowOf(run.final()), ...result };
    } });
  t.after(() => repl.close());
  return { run, contexts, errors: () => facts?.errors, js: code => repl.execute({ code }) };
}
const shown = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');

test('open suppresses only internal probe truncation, keeping the displayed read warning', { skip: replWorkerSkip }, async t => {
  let probes = 0;
  const { js } = client(t, S, 'focused', [
    { method: 'pressKey' }, { method: 'setValue' }, { method: 'pressKey', to: 'loaded' },
  ], { beforeDispatch: async (method, params, context, run) => {
    if (method !== 'getAXState') return;
    const probe = params.depth !== undefined;
    if (probe) probes++;
    return { ...await run.readReply(), truncated: probe || context.emitsText === true };
  } });
  await js('let app = await cua.getApp("Safari");');
  const output = shown(await js(`await app.open(${JSON.stringify(SHOP)});`));
  assert.match(output, /open -> arrived/);
  assert.equal(probes, 1);
  assert.equal(output.match(/sleight: this read is truncated\./g)?.length, 1);
});

test('opens21 only transient landing reads retry, inside the open timeout', { skip: replWorkerSkip }, async t => {
  for (const [timeoutMs, fields, retry] of [[0, {}, false], [500, { parentSafety: true }, false],
    [500, { unhealthy: true }, false], [500, { personTookOver: true }, false], [150, {}, true]]) {
    let attempts = 0;
    const { js, run } = client(t, S, 'focused', [
      { method: 'pressKey' }, { method: 'setValue' }, { method: 'pressKey', to: 'loaded' },
    ], { beforeDispatch: async (method, params) => {
      if (method === 'getAXState' && params.depth !== undefined) {
        attempts++;
        throw Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE', ...fields });
      }
    } });
    await js('let app = await cua.getApp("Safari");');
    const reply = await js('await app.open(' + JSON.stringify(SHOP) + ', {timeoutMs:' + timeoutMs + '});');
    assert.equal(reply.isError, true);
    assert.ok(retry ? attempts > 1 && attempts <= 4 : attempts === 1, String(attempts));
    assert.equal(run.calls.length, 3);
  }
});

for (const code of ['AX_UNAVAILABLE', 'IDENTITY_CHANGED']) for (const probe of [true, false])
test('opens21 reads through ' + code + ' on the ' + (probe ? 'probe' : 'full read'), { skip: replWorkerSkip }, async t => {
  let reads = 0;
  const { js, run } = client(t, S, 'focused', [
    { method: 'pressKey' }, { method: 'setValue' }, { method: 'pressKey', to: 'loaded' },
  ], { beforeDispatch: async (method, params) => {
    if (method === 'getAXState' && (params.depth !== undefined) === probe && ++reads === 1)
      throw Object.assign(Error(code), { code, unhealthy: false });
  } });
  await js('let app = await cua.getApp("Safari");');
  const reply = await js('await app.open(' + JSON.stringify(SHOP) + ');');
  assert.equal(reply.isError, false, shown(reply).slice(0, 300));
  assert.match(shown(reply), /open -> arrived/);
  assert.ok(reads >= 2);
  assert.deepEqual(run.calls, [['pressKey', 'super+l'], ['setValue', 18, SHOP], ['pressKey', 'Return']]);
});

test('GSEL1 a refused option of the open menu closes it, with no other try', { skip: replWorkerSkip }, async t => {
  const { closed, open } = safariSelects.travel;
  const { js, run } = client(t, { closed, open }, 'closed', [{ method: 'click', args: [32], to: 'open' },
    { method: 'click', args: [65], error: { code: 'AX_UNAVAILABLE', delivery: 'not-sent', retry: 'safe' } },
    { method: 'performSecondaryAction', args: [61, 'cancel'], to: 'closed' }]);
  await js('let app = await cua.getApp("Safari");');
  const result = await js('await app.choose(32, "Japan");');
  assert.equal(result.isError, true);
  assert.match(shown(result), /AX_UNAVAILABLE/);
  assert.deepEqual(run.calls, [['click', 32], ['click', 65], ['performSecondaryAction', 61, 'cancel']]);
});

// The original Firefox tree keeps its expanded copy and its detached menu under row 1. No AX child edge is added.
test('GIV1I D17b: recorded Firefox Country chooses the detached Japan item', { skip: replWorkerSkip }, async t => {
  const { js, run } = client(t, C, 'closed', [
    { method: 'click', args: [61], to: 'open' }, { method: 'click', args: [159], to: 'chosen' },
  ]);
  await js('let app = await cua.getApp("Firefox");');
  const result = await js('nodeRepl.write((await app.choose(61, "Japan")).done);');
  assert.equal(result.isError, false, shown(result));
  assert.match(shown(result).split('\nWindow:')[0], /^true$/m);
  assert.deepEqual(run.calls, [['click', 61], ['click', 159]]);
  assert.equal(run.final(), C.chosen);
});

for (const identity of [{ bundleId: 'org.test.other' }]) {
  test(`GIV1I D17b: a popup read from another ${Object.keys(identity)[0]} refuses`, { skip: replWorkerSkip }, async t => {
    const { js, run } = client(t, C, 'closed', [{ method: 'click', args: [61], to: 'open' }], {
      beforeDispatch: async (method, params, context, run) => {
        if (method !== 'getAXState' || context.verb !== 'choose' || !run.calls.length) return;
        const reply = await run.readReply();
        return { ...reply, window: { ...reply.window, ...identity } };
      },
    });
    await js('let app = await cua.getApp("Firefox");');
    const result = await js('await app.choose(61, "Japan");');
    assert.equal(result.isError, true);
    assert.match(shown(result), /IDENTITY_CHANGED/);
    assert.deepEqual(run.calls, [['click', 61]]);
  });
}
test('GIV1 real client: a safety stop inside fill fails the cell and sends nothing more', { skip: replWorkerSkip }, async t => {
  const { js, run } = client(t, V, 'blank', [{ method: 'setValue', args: [44, 'p10'], error: { code: 'PAYMENT_REQUIRED', parentSafety: true } }]);
  await js('let app = await cua.getApp("Firefox");');
  const result = await js('await app.fill(44, "p10"); await app.click(48);');
  assert.equal(result.isError, true);
  assert.match(shown(result), /PAYMENT_REQUIRED/);
  assert.deepEqual(run.calls.map(call => call[0]), ['setValue']);
});

test('find prints no sensitive name', async () => {
  const born = edit(V.blank, '48 text field (settable) Email\n', '48 text field (settable) Date of birth\n');
  const found = machine({ born }, 'born', []);
  const hits = await verbs.createIntentVerbs(found.ops).findAll({ role: 'text field' });
  assert.ok(hits.length >= 2);
  assert.doesNotMatch(found.lines[0], /Date of birth/);
  assert.match(found.lines[0], /text field \[name hidden\]/);
});

test('GIV1E Sonnet 4, Neon 4 and 5a: open and choose refuse control characters before anything is sent', async () => {
  for (const url of ['https://example.com/\tfoo', 'https://example.com/\n', 'https://example.com/\u0000', 'https://example.com/ x', '\thttps://example.com/']) {
    const run = machine(S, 'focused', []);
    await assert.rejects(verbs.createIntentVerbs(run.ops).open(url), { code: 'SLEIGHT_API_MISUSE' }, JSON.stringify(url));
    assert.deepEqual(run.calls, []);
  }
  for (const option of ['Japan\n', 'Ja\tpan', 'Japan\r']) {
    const run = machine(C, 'closed', []);
    await assert.rejects(verbs.createIntentVerbs(run.ops).choose(61, option), { code: 'SLEIGHT_API_MISUSE' }, JSON.stringify(option));
    assert.deepEqual(run.calls, []);
  }
});

test('GIV1E Neon 6b: Placeholder, Help, a title under a Description, middle dots and MM/YY class a field', () => {
  for (const body of ['text field (settable) Placeholder: Password', 'text field (settable) Help: Enter your password',
    'text field (settable) Password, Description: Sign-in', 'text field (settable) Name, Value: ····'])
    assert.equal(fieldClass(body).secure, true, body);
  assert.equal(fieldClass('text field (settable) Placeholder: MM / YY').sensitive, true);
  assert.equal(fieldClass('text field (settable) Placeholder: Your name').secure, false);
  assert.equal(fieldClass('button Help: Reset your password').secure, false, 'Help classes text fields only');
});

test('GIV1E Neon 6c: a field that reads secure after an input gets nothing more, and nothing about it prints', async () => {
  const run = machine(V, 'blank', [{ method: 'setValue', args: [48, 'x'], to: 'bullets' }]);
  const result = await verbs.createIntentVerbs(run.ops).fill(48, 'x');
  assert.deepEqual(run.calls.map(call => call[0]), ['setValue']);
  assert.doesNotMatch(run.lines[0], /•/);
});

test('GIV1E Neon 9b: only text entry roles carry selection as state', () => {
  // Row 19 (an image) with a page-made ", Selected text: ..." tail: identity for every role outside text entry.
  const from = S.focused, to = edit(S.focused, '19 image Description: Website icon, ID: UnifiedFieldIcon?IsSymbolImage=true',
    '19 image Description: Website icon, ID: UnifiedFieldIcon?IsSymbolImage=true, Selected text: `x`');
  assert.equal(compareMacElement(from, to, 19, { acted: [19] }).to, undefined);
});

test('GIV1F D12(a): Placeholder leaves identity only for a field the cell acted on', () => {
  const hinted = edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (settable) Reference code, Placeholder: P-00\n');
  assert.equal(compareMacElement(V.blank, hinted, 44, { acted: [44] }).to, 44);
  assert.equal(compareMacElement(V.blank, hinted, 44, { acted: [] }).to, undefined);
});

test('GIV1F D12(e): a finished verb with its effect line accounts for its row', () => {
  const ledger = createActionLedger([]);
  const row = ledger.arrive({ method: 'setValue', params: { args: [44, 'p10'] }, verb: 'fill', verbId: 4, verbArgs: [44] });
  ledger.settle(row, 'setValue', { result: { delivery: 'sent-verified' } });
  const text = 'fill 44 -> value set (set-value)', content = [{ type: 'text', text }];
  const receipt = /^1 fill\(44\) input sent/m;
  ledger.recordOutcomes([], [[4, 0]]);
  assert.match(ledger.format(), receipt, 'no effect line');
  ledger.recordOutcomes(content, [[5, 0]]);
  assert.match(ledger.format(), receipt, 'another verb returned');
  ledger.recordOutcomes(content, [[4, 0]]);
  assert.equal(ledger.format(), '');
  assert.match(ledger.format(true), receipt, 'the cell failed');
});

{
  const g163Mutants = {
    // The rebind hands back a handle to a row that turned secure (6c88f117a).
    'rebind-handle': ['diff', '    if (issued.observation !== current && cellSecure(current.lines[index])) return { secure: true, sensitive: true };\n', ''],
    // A handle's ancestors by the role prefix only.
    'handle-ancestor': ['diff', 'row.parents.some(parent => secureField(parent) || secureRow(parent, { maskedValue: false }));', 'row.parents.some(secureField);'],
  };
  const g163 = g163Mutants[process.env.GIV1_G163_MUTANT];
  if (process.env.GIV1_G163_MUTANT) assert.ok(g163, 'known broken variant');
  const load = async kind => {
    const [url, text] = kind === 'diff' ? [diffUrl, diffSource] : [verbsUrl, source];
    if (!g163 || g163[0] !== kind) return kind === 'diff' ? { createMacReadState } : verbs;
    assert.equal(text.split(g163[1]).length, 2, 'mutation anchor');
    return import('data:text/javascript;base64,' + Buffer.from(absoluteImports(text.replace(g163[1], g163[2]), url)).toString('base64'));
  };
  const { createMacReadState: readState } = await load('diff'), g163Verbs = await load('verbs');
  const fields = {
    masked: edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (settable) Reference code, Value: ••••••\n'),
    protected: edit(V.blank, '44 text field (settable) Reference code\n', '44 text field (settable, protected) Reference code\n'),
    parent: edit(V.blank, '\t41 container\n', '\t41 container (protected)\n'),
  };
  const lists = {
    masked: edit(F.survey, comboLine, comboLine.replace('Value: http://127.0.0.1:5413/survey', 'Value: ••••••')),
    protected: edit(F.survey, comboLine, comboLine.replace('(collapsed, settable)', '(collapsed, protected, settable)')),
    parent: edit(F.survey, '\t16 container\n', '\t16 container (protected)\n'),
  };
  for (const [name, label] of [['masked', 'a masked value'], ['protected', 'a protected flag'], ['parent', 'a protected parent']]) {
    test(`gsafe16 G16.3: secure changes yield no usable handle for ${label}`, async () => {
      for (const [before, now, number, method] of [[V.blank, fields[name], 44, 'setValue'], [F.survey, lists[name], 18, 'click']]) {
        const run = machine({ before, now }, 'before', [], { readState });
        const target = await run.ops.resolve(method, number);
        run.jump('now');
        await run.ops.read();
        const row = await run.ops.rebind(target.handle);
        assert.equal(row.secure, true);
        assert.deepEqual([row.handle, row.row], [undefined, undefined]);
        const app = g163Verbs.createIntentVerbs(run.ops);
        await assert.rejects(method === 'click' ? app.choose(number, 'Japan') : app.fill(number, 'p10'), { code: 'SECURE_FIELD' });
        assert.deepEqual(run.calls, []);
        assert.deepEqual(run.lines, []);
      }
    });
  }
  test('gsafe16 G16.3: fill and choose send nothing to a target under a parent protected from the start', async () => {
    const field = machine({ ...V, start: fields.parent }, 'start', [], { readState });
    await assert.rejects(g163Verbs.createIntentVerbs(field.ops).fill(44, 'p10'), { code: 'SECURE_FIELD' });
    assert.deepEqual(field.calls, []);
    const list = machine({ ...F, start: lists.parent }, 'start', [], { readState });
    await assert.rejects(g163Verbs.createIntentVerbs(list.ops).choose(18, 'Japan'), { code: 'SECURE_FIELD' });
    assert.deepEqual(list.calls, []);
  });
}

// Paired Safari new-tab runs supplied the destination path both with and without a leading slash.
const pageAt = url => machine({ page: edit(S.loaded, 'Description: Tidewell Demo Shop, URL: ' + SHOP + '\n',
  'Description: Tidewell Demo Shop, URL: ' + url + '\n') }, 'page', []);
test('waitFor returns on the first loaded read of a requested path', async () => {
  const path = 'held-out/new-tab/ab91596d/arrival';
  const host = '127.0.0.1:54078';
  for (const url of [path, '/' + path, path + '/', 'ab91596d/arrival', host + '/' + path, 'http://' + host + '/' + path]) {
    const page = pageAt('http://' + host + '/' + path + '/');
    const hit = await verbs.createIntentVerbs(page.ops).waitFor({ url }, 3000);
    assert.equal(hit?.waitedMs, 0, url + ' ' + page.lines);
    assert.equal(hit.length, 1);
    assert.equal(page.rearmed(), 1);
    assert.deepEqual(page.calls, []);
  }
});

test('waitFor respects origins, path boundaries, case and URL components', async () => {
  const actual = 'https://shop.test/orders/Item';
  assert.ok(verbs.urlMatches('http://127.0.0.1:54078/held-out/new-tab/ab91596d/arrival', 'held-out/new-tab/ab91596d/arrival'));
  assert.ok(verbs.urlMatches(actual, 'SHOP.test/orders/Item/'));
  assert.ok(verbs.urlMatches(actual + '/?id=X#detail', '/orders/Item?id=X#detail'));
  assert.equal(verbs.urlMatches(actual + '?id=X#detail', 'orders/Item?id=x#detail'), false);
  assert.equal(verbs.urlMatches(actual + '?id=X#detail', actual + '?id=X#detail/'), false);
  assert.equal(verbs.urlMatches('https://other.test/localhost/orders/Item', 'localhost/orders/Item'), false);
  assert.equal(verbs.urlMatches('https://other.test/orders/Item', 'https://shop.test/orders/Item'), false);
  for (const url of ['https://other.test/orders/Item', 'other.test/orders/Item', '//other.test/orders/Item',
    'http://shop.test/orders/Item', 'shop.test:8443/orders/Item', 'shop.test/orders/item', 'orders/item',
    'ders/Item', '/Item', 'orders/It', 'orders/Item/more', 'orders/Item?x', 'orders/Item#x']) {
    assert.equal(verbs.urlMatches(actual, url), false, url);
  }
  for (const at of ['https://other.test/shop.test/orders/Item', 'https://shop.test.evil/orders/Item',
    'https://other.test/?next=/orders/Item', 'https://other.test/#/orders/Item', 'data:text/plain,/orders/Item']) {
    const page = pageAt(at);
    const url = at.includes('shop.test') ? 'shop.test/orders/Item' : 'orders/Item';
    assert.equal(await verbs.createIntentVerbs(page.ops).waitFor({ url }, 300), null, at);
    assert.equal(page.rearmed(), 0);
  }
});

// gi1d: a destination wait is a read-only arrival check on the bound web area, separate from a text search. Recorded
// Safari smoke-red (gint26-run1 calls 4, 8, 9): the Sleight Gate marker page, the shop loading and loaded.
test('GI1D waitFor({ url }) returns the arrived shop page, never the old marker page, and a text wait still times out', async () => {
  const isHandle = value => Object.keys(value).length === 1 && /^h[0-9a-f]{32}$/.test(value.handle);
  // The page finishes loading on the third read. The shop shows "Ember mug" and no "Red mug": arrival needs no words.
  const page = machine(S, 'loading', []);
  let reads = 0;
  const origRead = page.ops.read;
  page.ops.read = async () => { if (++reads === 3) page.jump('loaded'); return origRead(); };
  const hit = await verbs.createIntentVerbs(page.ops).waitFor({ url: SHOP }, 3000);
  assert.equal(hit.length, 1); assert.ok(isHandle(hit[0]));
  assert.equal(hit.waitedMs, 300);
  assert.deepEqual(page.lines, ['waitFor -> arrived after 300 ms ("sleight benchmark — Tidewell Demo Shop")']);
  assert.equal(page.rearmed(), 1, 'the cell ends with a displayed read of the arrived page');
  assert.equal(reads, 3, 'returns on the first loaded read');
  // The same page with a text wait for words it doesn't have times out as before.
  const words = machine(S, 'loaded', []);
  assert.equal(await verbs.createIntentVerbs(words.ops).waitFor({ text: 'Red mug' }, 600), null);
  assert.deepEqual(words.lines, ['waitFor -> no match after 600 ms']);
  assert.equal(words.rearmed(), 0);
  // The old marker page (data: URL) and a redirect never count as arrival; a page still loading says so.
  for (const [state, why] of [['focused', 'the page shows another address'], ['redirected', 'the page shows another address'],
    ['loading', 'still loading']]) {
    const run = machine(S, state, []);
    assert.equal(await verbs.createIntentVerbs(run.ops).waitFor({ url: SHOP }, 600), null, state);
    assert.deepEqual(run.lines, [`waitFor -> not arrived after 600 ms (${why})`]);
    assert.equal(run.rearmed(), 0, 'a timeout starts no settle');
    assert.deepEqual(run.calls, [], 'read-only');
  }
  // V7 (Astra 3): the shop loads beneath a new sheet. The read that shows the address also shows the sheet: no arrival.
  const sheeted = { ...S, loadedSheet: renumber(S.loaded + '\n\t1000 sheet Leave page?\n\t\t1001 button Leave\n\t\t1002 button Stay') };
  const covered = machine(sheeted, 'loading', []);
  let polls = 0;
  const coveredRead = covered.ops.read;
  covered.ops.read = async () => { if (++polls === 2) covered.jump('loadedSheet'); return coveredRead(); };
  assert.equal(await verbs.createIntentVerbs(covered.ops).waitFor({ url: SHOP }, 600), null);
  assert.deepEqual(covered.lines, ['waitFor -> not arrived after 600 ms (a sheet or dialog is open)']);
  assert.equal(covered.rearmed(), 0);
  assert.ok(polls > 2, 'kept waiting past the covered read');
  // The generic page-load wait matches the marker page at once: the distinction this wait adds.
  const generic = machine(S, 'focused', []);
  assert.equal((await verbs.createIntentVerbs(generic.ops).waitFor(null, 600)).length, 1);
  // A url wait takes the address alone.
  const misuse = machine(S, 'loaded', []), api = verbs.createIntentVerbs(misuse.ops);
  for (const query of [{ url: SHOP, text: 'mug' }, { url: '' }, { url: 5 }, { url: SHOP + '\n' }]) {
    await assert.rejects(api.waitFor(query, 600), { code: 'SLEIGHT_API_MISUSE' });
  }
  assert.equal(misuse.reads(), 0, 'a refused wait reads nothing');
});

// gi1d (GTF1 dependent option): an option that loads into the same open, enabled Country list after the press gets a
// bounded look, then exactly one press. Derived from the tied recorded Firefox Country list (gint23-e5 form-travel
// calls 14, 24, 25): Japan's line removed (loading), doubled (ambiguous), the list relabeled (replaced) or the page's
// URL changed (redirect).
test('GI1D choose selects a delayed unique option once and reports missing or ambiguous options', async () => {
  const T = tiedCountry, japan = countryNumbers.get(159), list = countryNumbers.get(155);
  const japanLine = /^\t+\d+ menu item \(selectable, collapsed\) Japan, ID: menuItemHit:$/m.exec(T.open)[0];
  const trees = { ...T };
  trees.loading = renumber(T.open.replace(japanLine + '\n', ''));
  trees.twin = renumber(T.open.replace(japanLine, japanLine + '\n' + japanLine));
  const press = then => ({ method: 'click', args: [61], to: 'loading', ...(then ? { then: { reads: 2, to: then } } : {}) });
  const run = machine(trees, 'closed', [press('open'), { method: 'click', args: [japan], to: 'chosen' }]);
  assert.equal((await verbs.createIntentVerbs(run.ops).choose(61, 'Japan')).done, true);
  assert.deepEqual(run.calls, [['click', 61], ['click', japan]]);
  for (const state of ['twin', 'closed']) {
    const missing = machine(trees, 'closed', [press(state)]);
    await assert.rejects(verbs.createIntentVerbs(missing.ops).choose(61, 'Japan'), { code: 'ELEMENT_NOT_FOUND' });
    // An open menu is closed again. The closed tree has none.
    assert.deepEqual(missing.calls, [['click', 61], ...state === 'twin' ? [['performSecondaryAction', list, 'cancel']] : []]);
  }
});
