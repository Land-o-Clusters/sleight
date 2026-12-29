// gshown1: getApp's window option naming, by its new title, the Safari window this session already acquired.
//
// Recordings: canary banks gint29s-glide-default-b and gturn1b-20261206-b, cc-haiku-cc-new-tab-safari-G-r1
// (transcript.jsonl lines 32 to 48 and 33 to 54; observations/tasks/cc-new-tab-safari/trace-*.jsonl). The model
// selected the window as "sleight benchmark — Start Page", typed the arrival URL and pressed Return in it, was shown the
// arrival page (window retitled "sleight benchmark — Held-out new-tab <id>"), then began the click cell with
// getApp("Safari", { window: <new title or its ending> }). The relay ran select_window again, the raise kept a read-first
// mark, and the click refused READ_FIRST_REQUIRED with nothing sent; the next read (transcript lines 58 and 64) matched
// the shown tree apart from Safari's Back button losing its disabled flag (D31). Window fields come from the trace
// toolSurface rows; the tree keeps the recorded page rows.
//
// gsafe26 (W1-W5): the relay's own selection asks select_window's native reuse proof (tests/gshown1-native-reuse
// covers the native decision). Here a fake helper answers as that proof does: it reports reused, posting nothing, only
// for a window the parent listed as acquired that is still the app's main window and its first root.
import test from 'node:test';
import { addresses, slots } from './fixtures/row-addresses.mjs';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { registerHooks } from 'node:module';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// GSHOWN1_MUTANT names one broken variant; each must fail this file.
const MUTANTS = {
  relay: ['relay.mjs', "callArgs = acquisition ? { ...rest, reuseAcquired: true } : rest;", "callArgs = rest;"],
  prefix: ['relay.mjs', "callArgs = acquisition ?",
    "callArgs = acquisition || typeof msg.id === 'string' && msg.id.startsWith('sleight-window-select-') ?"],
  unresolved: ['runtime-select.mjs', "const unresolvedPath = script === 'select-window.js' &&", 'const unresolvedPath = false &&'],
  generation: ['mac-safety.mjs', '.filter(entry => entry.helper === driver.helperGeneration)', '.filter(() => true)'],
  source: ['runtime-select.mjs', 'if (reuseAcquired) payload.reuseAcquired = safety.acquiredIdentities(payload.title);',
    'if (reuseAcquired) payload.reuseAcquired = [];'],
};
let hook, applied = false;
const mutant = process.env.GSHOWN1_MUTANT;
if (mutant) {
  assert.ok(Object.hasOwn(MUTANTS, mutant), 'known mutant');
  const [file, ...pairs] = MUTANTS[mutant];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== target) return loaded;
    let source = String(loaded.source);
    for (let i = 0; i < pairs.length; i += 2) {
      assert.equal(source.split(pairs[i]).length, 2, 'mutation anchor matches exactly once');
      source = source.replace(pairs[i], pairs[i + 1]);
    }
    applied = true;
    return { ...loaded, source };
  } });
}
const { createOwnRuntime, normalizeRuntimeLine } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
hook?.deregister();

const safari = { app: 'Safari', bundleId: 'com.apple.Safari', pid: 50545, processStart: '1796631223.212756', windowId: '375518',
  title: 'sleight benchmark — Start Page', bounds: { x: 0, y: 33, width: 1280, height: 900 },
  identityVerified: true, identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow', layer: 0,
  windowIdentifier: 'SafariWindow?IsSecure=false&UUID=6C97E9FC-0035-4561-8650-FBBC6F9C1A21',
  hidden: false, minimized: false, onScreen: true, fullScreen: false };
const arrival = 'sleight benchmark — Held-out new-tab 9b8ae8ec';
const page = (window, { back = true, label = 'Confirm arrival' } = {}) => [
  `Window: "${window.title}", App: Safari.`,
  `0 standard window ${window.title}, ID: ${window.windowIdentifier}, Secondary Actions: raise`,
  '\t1 split group',
  '\t\t2 tab group',
  '\t\t\t3 web area (collapsed) Description: Held-out new-tab 9b8ae8ec, URL: http://127.0.0.1:59059/held-out/new-tab/9b8ae8ec/arrival',
  '\t\t\t\t4 heading (collapsed) Archive arrival, Value: 1',
  '\t\t\t\t5 text (collapsed) Arrival 607744d8f3d4',
  `\t\t\t\t6 button (collapsed) ${label}`,
  '\t7 toolbar',
  `\t\t8 button ${back ? '(disabled) ' : ''}Description: Go back, Help: Show the previous page, ID: BackButton`,
  'sleight: no element in this read reports focus.',
].join('\n');
const start = window => [`Window: "${window.title}", App: Safari.`,
  `0 standard window ${window.title}, ID: ${window.windowIdentifier}, Secondary Actions: raise`, '\t1 split group',
  'sleight: no element in this read reports focus.'].join('\n');
const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');

async function fixture(t, initial = [safari]) {
  let windows = structuredClone(initial), readId = 0;
  const fromGo = new Set();
  const trees = new Map(windows.map(window => [window.windowId, start]));
  const calls = [], selectPayloads = [];
  let truncateNext = false, badTarget = false;
  const find = id => windows.find(w => w.windowId === id);
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'personState') return { token: 'fixture', personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (method === 'resolveApp') {
      const found = typeof params.selector === 'object' ? windows.filter(w => w.windowId === params.selector.windowId)
        : windows.filter(w => [w.app, w.bundleId, `/Applications/${w.app}.app`].includes(params.selector));
      if (!found.length) throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      const w = found[0];
      return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, running: true },
        windows: found.map(window => ({ ...window, identityVerified: false })) };
    }
    if (method === 'verifyWindowIdentity') {
      const window = find(params.windowId);
      if (!window) throw Object.assign(Error('IDENTITY_UNVERIFIED'), { code: 'IDENTITY_UNVERIFIED', delivery: 'not-sent', retry: 'safe' });
      return { window };
    }
    if (method === 'getAXState') {
      const window = find(params.windowId);
      const truncated = truncateNext; truncateNext = false;
      // Start page keeps the split group. The Go page and arrival page
      // have different web content, with the same toolbar and Back button.
      const text = trees.get(window.windowId)(window), order = slots(text);
      if (fromGo.has(window.windowId)) order.splice(3, 4, 9, 10, 11, 12);
      return { window, text, ...addresses(text, order), readId: ++readId, truncated,
        appWindows: { count: windows.length, windows: windows.map(() => 'AXWindow/AXStandardWindow/modeless') }, attributeFaults: 0,
        walkStrict: true, helperIncarnation: window.incarnation ?? 'h1', rootGeneration: window.generation ?? 0 };
    }
    // The selection answers as select-window.js does for one exact or ending match (its raise is not modeled), and as
    // its reuse proof does: reused only for a listed window that is the app's main window and still its first root.
    if (method === 'localTool' && params.args[0] === 'select-window.js') {
      const args = params.args[1], { title } = args;
      selectPayloads.push(structuredClone(args));
      // A file URL matches the window's document (doc); docNow is the document it shows by the time the reply is made.
      const exact = args.url ? windows.filter(w => w.doc === args.url) : windows.filter(w => w.title === title);
      let matches = exact.length || args.url ? exact : windows.filter(w => w.title.endsWith(' ' + title));
      if (!matches.length && title) matches = windows.filter(w => !w.replaced && args.reuseAcquired?.some(row =>
        row.selectedTitleAppId === w.bundleId && row.windowId === w.windowId && row.pid === w.pid && row.processStart === w.processStart));
      if (matches.length !== 1) return { ok: false, error: `Expected exactly one matching window, found ${matches.length}.` };
      const [w] = matches;
      const listed = Array.isArray(args.reuseAcquired) && args.reuseAcquired.some(row => row.windowId === w.windowId &&
        row.processStart === w.processStart && row.pid === w.pid);
      const reused = listed && w.main !== false && w.replaced !== true;
      // reuseOnly (under a read fence): the helper never raises; anything short of a reuse ends here.
      if (args.reuseOnly === true && !reused) return { ok: false, error: 'Window reuse unavailable; nothing was raised' };
      for (const other of windows) other.main = other === w;
      // badTarget: the raise succeeded but the reply names another app, so the relay refuses before installing.
      const appId = badTarget ? 'com.example.other' : w.bundleId; badTarget = false;
      return { ok: true, target: { appId, app: w.app, title: w.title, url: w.docNow ?? w.doc ?? null },
        identity: { pid: w.pid, processStart: w.processStart, windowNumber: reused && w.reuseNoNumber ? null : Number(w.windowId) },
        ...reused ? { reused: true, posted: false } : w.postedOnly ? { posted: false } : {} };
    }
    if (DRIVER_ACTION_METHODS.includes(method)) {
      const window = find(params.windowId);
      return { window, readId, delivery: 'sent-verified', retry: 'read-first' };
    }
    assert.fail(method);
  };
  const build = 'b'.repeat(64);
  const wire = { request, ping: async () => ({ build }), close() {}, restart() {}, helperGeneration: 1 };
  const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} };
  const runtime = createOwnRuntime({ driver: wire, inputRegistrar: await prepareMacInputRegistrar(wire, build), lease,
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    stopControl: { async begin() { return () => {}; } },
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    localTools: runtime.localServices.localTools, ask: async () => 'accept', inspectInput: async () => ({ ok: true }),
    inputLease: { acquire: () => 'fixture', renew() {}, release() {}, releaseChecked() {}, close() {} },
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, openAutoShot: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  let id = 0, buffer = ''; const pending = new Map();
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const m = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
      pending.get(m.id)?.(m.result); pending.delete(m.id);
    }
  });
  const call = async (name, args, requestId = ++id) => {
    const checked = normalizeRuntimeLine(JSON.stringify({ id: requestId, method: 'tools/call',
      params: { name, arguments: args } }), runtime.normalizeCode);
    if (checked.reject) return runtime.rejectMisuse(checked.code, checked.id);
    return new Promise(resolve => { pending.set(requestId, resolve); input.write(checked.line + '\n'); });
  };
  const js = code => call('js', { code });
  return { js, call, calls, selectPayloads, safety: runtime.safety, restartHelper: () => { wire.helperGeneration++; }, endTurn: () => runtime.safety.endTurn(),
    truncateNextRead: () => { truncateNext = true; }, badTargetNext: () => { badTarget = true; },
    reads: () => calls.filter(([m]) => m === 'getAXState').map(([, p]) => p.windowId),
    set: (windowId, fields) => { windows = windows.map(w => w.windowId === windowId ? Object.assign(w, fields) : w); },
    selections: () => calls.filter(([m, p]) => m === 'localTool' && p.args[0] === 'select-window.js').length,
    sent: () => calls.filter(([m]) => DRIVER_ACTION_METHODS.includes(m)).map(([m, p]) => [m, p.windowId, p.args?.[0]]),
    // Navigation in the window: its title and tree change together, as Safari's did after Return.
    navigate: (windowId, title, tree) => {
      if (trees.get(windowId) !== start) fromGo.add(windowId);
      windows = windows.map(w => w.windowId === windowId ? { ...w, title } : w); trees.set(windowId, tree); },
    tree: (windowId, tree) => trees.set(windowId, tree),
    add: window => { windows.push(window); trees.set(window.windowId, start); },
    relaunch: processStart => { windows = windows.map(w => ({ ...w, processStart })); } };
}

const skip = replWorkerSkip;
// The recorded run up to the click cell: selected by its first title, navigated, shown the arrival page.
async function shownArrival(f, window = safari) {
  const first = await f.js(`let app3 = await cua.getApp("Safari", { window: ${JSON.stringify(window.title)} });\nawait app3.getAXState();`);
  assert.equal(first.isError, false, plain(first));
  assert.equal(f.selections(), 1);
  f.navigate(window.windowId, arrival, page);
  const shown = await f.js('await app3.getAXState();');
  assert.equal(shown.isError, false, plain(shown));
  assert.match(plain(shown), /6 button \(collapsed\) Confirm arrival/);
}
const clickCell = title => `let app4 = await cua.getApp("Safari", { window: ${JSON.stringify(title)} });\nawait app4.click({ label: "Confirm arrival" });`;

const identity = { windowId: safari.windowId, processStart: safari.processStart, pid: safari.pid };
for (const web of [true, false]) test('SPD-2 a selected Safari window retitles after a click, web page=' + web, { skip }, async t => {
  const f = await fixture(t);
  f.tree(safari.windowId, w => page(w, { label: 'Go' }).replace('/arrival', '/start'));
  const first = await f.js('let app = await cua.getApp("Safari", { window: "sleight benchmark — Start Page" });');
  assert.equal(first.isError, false, plain(first));
  f.navigate(safari.windowId, arrival, web ? page : w => page(w).replace('web area', 'group'));
  const result = await f.js('await app.click(6);');
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /Confirm arrival/);
  if (web) assert.doesNotMatch(plain(result), /outcome unconfirmed|this call acted on|UI unverified \(no read after input\)/);
  else assert.match(plain(result), /outcome unconfirmed/);
  assert.deepEqual(f.sent().map(([, id]) => id), [safari.windowId]);
});

test('rf7 the original selected title follows the window through navigation', { skip }, async t => {
  const f = await fixture(t);
  await shownArrival(f);
  const result = await f.js(clickCell(safari.title));
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /Selected "sleight benchmark — Held-out new-tab/);
  assert.deepEqual(f.sent().map(([method, id]) => [method, id]), [['click', safari.windowId]]);
  assert.deepEqual(f.selectPayloads.at(-1).reuseAcquired, [{ ...identity, selectedTitleAppId: safari.bundleId }]);
});
for (const mode of ['never selected', 'helper restart', 'replacement root', 'end turn']) test('rf7 old title misses after ' + mode, { skip }, async t => {
  const f = await fixture(t);
  await shownArrival(f);
  if (mode === 'helper restart') f.restartHelper();
  if (mode === 'end turn') await f.endTurn();
  if (mode === 'replacement root') f.set(safari.windowId, { replaced: true });
  const result = await f.js(clickCell(mode === 'never selected' ? 'No such title' : safari.title));
  assert.match(plain(result), /found 0/);
  assert.deepEqual(f.sent(), []);
});
for (const [name, asked] of [['gint29s-b title ending', 'Held-out new-tab 9b8ae8ec'], ['gturn1b-b exact title', arrival]])
  test(`${name}: re-acquiring the shown window by its new title reuses it and sends the click`, { skip }, async t => {
    const f = await fixture(t);
    await shownArrival(f);
    // Recorded next read: Safari enabled Back after the load, the flip D31 ignores.
    f.tree(safari.windowId, window => page(window, { back: false }));
    const result = await f.js(clickCell(asked));
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /Selected "sleight benchmark — Held-out new-tab 9b8ae8ec" by title/);
    // select_window ran with the session's acquired identities, from safety, and reported the reuse.
    assert.equal(f.selections(), 2);
    assert.deepEqual(f.selectPayloads.at(-1).reuseAcquired, [identity]);
    assert.equal(f.selectPayloads[0].reuseAcquired?.length, 0);
    // strip1b: the parent binds the label to its row in the newest read and sends that number.
    assert.deepEqual(f.sent(), [['click', safari.windowId, 6]]);
  });

test('W4: after the reuse, an app-only getApp keeps the named window (the selection is installed)', { skip }, async t => {
  const other = { ...safari, windowId: '375519', title: 'sleight benchmark — Other window 1234', bounds: { ...safari.bounds, x: 40 } };
  const f = await fixture(t, [other, safari]);
  await shownArrival(f);
  // Two windows: the toolbar exceptions are off (review round 3), so the page stays as shown and the click needs none.
  const result = await f.js(clickCell(arrival));
  assert.equal(result.isError, false, plain(result));
  const reads = f.reads().length;
  const later = await f.js('let app5 = await cua.getApp("Safari");\nawait app5.getAXState();');
  assert.equal(later.isError, false, plain(later));
  assert.ok(f.reads().length > reads);
  assert.ok(f.reads().slice(reads).every(id => id === safari.windowId), JSON.stringify(f.reads().slice(reads)));
});

test("control: a caller's own reuseAcquired never reaches the helper", { skip }, async t => {
  const f = await fixture(t);
  await shownArrival(f);
  // The public schema has no such field: the call is refused before any selection.
  const selected = await f.call('select_window', { app: 'Safari', title: arrival, reuseAcquired: [identity] });
  assert.equal(selected.isError, true);
  assert.match(plain(selected), /Invalid local tool arguments/);
  assert.equal(f.selectPayloads.length, 1);
});

test("control (review round 1, Astra 7): a client's call carrying the relay's internal id prefix gets no reuse", { skip }, async t => {
  const f = await fixture(t);
  await shownArrival(f);
  await f.call('select_window', { app: 'Safari', title: arrival }, 'sleight-window-select-99');
  assert.equal(f.selectPayloads.length, 2);
  assert.equal(Object.hasOwn(f.selectPayloads.at(-1), 'reuseAcquired'), false);
});

test('a second selection leaves the acquired identity available for a read', { skip }, async t => {
  const f = await fixture(t);
  await shownArrival(f);
  await f.call('select_window', { app: 'Safari', title: arrival });
  const result = await f.js(`let app6 = await cua.getApp("Safari", { window: ${JSON.stringify(arrival)} });\nawait app6.getAXState();`);
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.selectPayloads.length, 3);
  assert.equal(f.selectPayloads.at(-1).reuseOnly, undefined);
  assert.deepEqual(f.selectPayloads.at(-1).reuseAcquired, [identity]);
  assert.deepEqual(f.sent(), []);
});

test('control (review round 1, Astra 2): a window acquired under an earlier helper is not offered for reuse', { skip }, async t => {
  const f = await fixture(t);
  await shownArrival(f);
  f.restartHelper();
  await f.js(`let app4 = await cua.getApp("Safari", { window: ${JSON.stringify(arrival)} });\nawait app4.getAXState();`);
  assert.deepEqual(f.selectPayloads.at(-1).reuseAcquired, []);
  assert.deepEqual(f.sent(), []);
});

test('a first acquisition can send a key in the same cell', { skip }, async t => {
  const f = await fixture(t);
  const result = await f.js(`let app4 = await cua.getApp("Safari", { window: ${JSON.stringify(safari.title)} });\nawait app4.pressKey("return");`);
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.sent().length, 1);
});

// D157 deleted D1's comparison with the shown read, so the control that a page change refuses the click is gone.

// A Chromium window's document is its page's address. A title may pick it on Glide; no reply about the selection prints it.
test('a window with a web address is bound by its title, and the selection never prints the address', { skip }, async t => {
  const address = n => `http://127.0.0.1:5413/mail/${n}?token=private-${n}`;
  const [one, two] = ['(3) Inbox - Browser', 'Settings - Browser'].map((title, i) => ({ ...safari, title, doc: address(i + 1),
    windowId: String(501 + i), bounds: { ...safari.bounds, x: 40 * i } }));
  const f = await fixture(t, [one, two]);
  for (const w of [one, two]) f.tree(w.windowId, window => `Window: "${window.title}", App: Safari.\n0 standard window ${window.title}, URL: ${w.doc}, Secondary Actions: raise\n\t1 button Go`);
  const chosen = await f.call('select_window', { app: 'Safari', title: one.title });
  assert.equal(JSON.parse(chosen.content[0].text).target.title, one.title);
  assert.doesNotMatch(plain(chosen), /127\.0\.0\.1|private/);
  for (const w of [one, two, one]) {
    const sent = f.sent().length;
    const reply = await f.js(`var app = await cua.getApp("Safari", { window: ${JSON.stringify(w.title)} }); await app.click(1);`);
    assert.notEqual(reply.isError, true, plain(reply));
    assert.deepEqual(f.sent().slice(sent).map(([method, id]) => [method, id]), [['click', w.windowId]]);
    const head = plain(reply).split('\n').filter(line => /Selected |Bound to|select_window/.test(line)).join('\n');
    assert.match(head, /Selected "/); assert.doesNotMatch(head, /127\.0\.0\.1|private/);
  }
});

test('mutant applied', { skip: !mutant }, () => { assert.equal(applied, true); });
