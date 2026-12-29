// A click that lands on another page of the chosen window is no "outcome unconfirmed" (58 of 214 replies in rounds 10 to
// int17 said so after clicks that worked). The line stays for a click whose reply shows another window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const faults = {
  'title-again': ['const selectedOutcome = bound && selectedWindow &&', 'const selectedOutcome = bound && selectionVerified && selectedWindow &&'],
  'any-window': ['bound.windowId === String(selectedWindow.windowNumber);', 'true;'],
};
const fault = faults[process.env.LANDING_FAULT];
if (process.env.LANDING_FAULT) assert.ok(fault, 'known fault');
if (fault) registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('/lib/relay.mjs')) return loaded;
  assert.equal(String(loaded.source).split(fault[0]).length, 2, 'fault anchor');
  return { ...loaded, source: String(loaded.source).replace(...fault) };
} });
const { keyedRuntime: parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
const shop = 'http://127.0.0.1:5420/shop/', cart = shop + 'cart';

async function browser(t, options = {}) {
  let url = 'about:blank', reads = 0, chosen = 101, picked = 'Marker', address;
  const title = () => ({ 'about:blank': 'Marker', [shop]: 'Shop', [cart]: 'Cart' })[url];
  const f = await parityRuntime(t, { ...options, liveEnd: () => {}, nativeRequest(method, params, window, request) {
    const now = { ...window, title: title() };
    if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64), liveObservation: true, personStart: true,
      methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool', 'appModals', 'operation'] };
    if (method === 'localTool') return { ok: true, target: { app: 'Firefox', appId: window.bundleId, title: picked, ...address && { url: address } },
      identity: { pid: window.pid, processStart: window.processStart, windowNumber: chosen } };
    const other = { ...now, windowId: '202', title: picked }, all = chosen === 202 ? [now, other] : [now];
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: 'Firefox', pid: window.pid, running: true, processStart: window.processStart, path: '/Applications/Firefox.app' },
      windows: params.selector?.windowId ? all.filter(w => w.windowId === params.selector.windowId) : all };
    if (method === 'appModals') return { modal: null, windows: 1 };
    if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false, touchEpoch: 1 };
    if (method === 'verifyWindowIdentity') return { window: all.find(w => w.windowId === params.windowId) ?? now };
    if (method === 'getAXState') return { window: now, readId: ++reads, truncated: false, settled: true, text: `Window: "${title()}", App: Firefox.\n0 standard window ${title()}\n\t1 toolbar\n\t\t2 combo box (settable) Description: Search with Google or enter address, Value: ${url}\n` +
      `\t3 web area Description: ${title()}, URL: ${url}\n\t\t4 link Cart, URL: ${cart}` };
    if (method === 'typeText') f.typed = params.args[0];
    if (method === 'pressKey' && params.args[0] === 'Return') url = f.typed;
    if (method === 'click') url = cart;
    if (DRIVER_ACTION_METHODS.includes(method)) return { window: { ...now, title: title() }, delivery: 'sent-unverified', ...method === 'typeText' ? { charactersDelivered: params.args[0].length } : {} };
  } });
  f.patch({ app: 'Firefox', bundleId: 'org.mozilla.firefox', title: 'Marker' });
  const js = async code => { const { result } = await f.call('js', { code }); assert.equal(result.isError, false, plain(result)); return plain(result); };
  return { js, call: f.call, calls: f.calls, choose: (number, name, at) => { chosen = number; picked = name; address = at; } };
}
async function twoWindows(t) {
  let chosen = 'Source.txt', reads = 0;
  const names = ['Source.txt', 'Target.txt'], url = name => 'file:///fixture/' + name;
  const f = await parityRuntime(t, { nativeRequest(method, params, base) {
    const all = names.map((title, i) => ({ ...base, title, windowId: String(201 + i) }));
    const at = params.windowId ? all.find(w => w.windowId === params.windowId) : all[names.indexOf(chosen)];
    if (method === 'localTool') return { ok: true, target: { app: 'TextEdit', appId: base.bundleId, title: chosen, url: url(chosen) },
      identity: { pid: base.pid, processStart: base.processStart, windowNumber: 201 + names.indexOf(chosen) } };
    if (method === 'resolveApp') return { app: { id: base.bundleId, name: 'TextEdit', pid: base.pid, running: true, processStart: base.processStart, path: '/System/Applications/TextEdit.app' },
      windows: params.selector?.windowId ? all.filter(w => w.windowId === params.selector.windowId) : all };
    if (method === 'appModals') return { modal: null, windows: 2 };
    if (method === 'verifyWindowIdentity') return { window: at };
    if (method === 'getAXState') { const { title } = at;
      return { window: at, readId: ++reads, truncated: false, settled: true,
        text: `Window: "${title}", App: TextEdit.\n0 standard window ${title}, URL: ${url(title)}, Secondary Actions: raise\n\t1 text entry area (settable) Value: text` }; }
  } });
  f.patch({ title: 'Source.txt' });
  const js = async code => { const { result } = await f.call('js', { code }); assert.notEqual(result.isError, true, plain(result)); return plain(result); };
  return { js, call: f.call, choose: name => { chosen = name; } };
}
for (const [name, click] of [['click', 'await app.click(4);'], ['click, then read', 'await app.click(4); await app.getAXState();'], ['plan', 'await app.run([{click:{label:"Cart"}}]);']])
  test('a ' + name + ' that opens the next page in the chosen window says nothing is unconfirmed', { skip: replWorkerSkip }, async t => {
    const f = await browser(t);
    await f.js(`let app = await cua.getApp("Firefox", { window: "Marker" }); await app.open("${shop}");`);
    const reply = await f.js(click);
    assert.match(reply, /cart/);
    assert.doesNotMatch(reply, /outcome unconfirmed/);
  });
test('a click in another window than the one chosen last still says so', { skip: replWorkerSkip }, async t => {
  const f = await browser(t);
  await f.js(`let app = await cua.getApp("Firefox", { window: "Marker" }); await app.open("${shop}");`);
  // Window 202 is chosen next, while the handle from the first call still acts in 101.
  f.choose(202, 'Other window');
  const picked = await f.call('select_window', { app: 'Firefox', title: 'Other window' });
  assert.notEqual(picked.result.isError, true, plain(picked.result));
  const { result } = await f.call('js', { code: 'await app.click(4);' });
  assert.match(plain(result), /outcome unconfirmed\. Intended "Other window"/, plain(result));
});
// Window 202 is chosen next, while the handle from the first call still acts in 101.
async function oldHandleClick(f, title, address) {
  await f.js(`let app = await cua.getApp("Firefox", { window: "Marker" }); await app.open("${shop}");`);
  f.choose(202, title, address);
  const picked = await f.call('select_window', { app: 'Firefox', title });
  assert.notEqual(picked.result.isError, true, plain(picked.result));
  const { result } = await f.call('js', { code: 'await app.click(4);' });
  assert.deepEqual(f.calls.filter(({ method }) => method === 'click').map(({ params }) => params.windowId), ['101']);
  return { picked: plain(picked.result), reply: plain(result) };
}
test('a click in another window than the chosen one says so when both show the same title by then', { skip: replWorkerSkip }, async t => {
  const { reply } = await oldHandleClick(await browser(t), 'Cart');
  assert.match(reply, /outcome unconfirmed\. Intended "Cart" in Firefox\. Observed "Cart" in Firefox\. Sent to id 101\./);
});
test('the note never prints the web address of the chosen window, and no trace line does', { skip: replWorkerSkip }, async t => {
  const traced = [];
  const f = await browser(t, { logging: () => ({ trace: (...entry) => { traced.push(JSON.stringify(entry)); } }) });
  const { picked, reply } = await oldHandleClick(f, 'Settings', 'https://mail.example/inbox?token=private-text');
  assert.match(reply, /outcome unconfirmed\. Intended "Settings" in Firefox\. Observed "Cart" in Firefox\./);
  assert.ok(traced.length, 'the trace is on');
  for (const text of [picked, reply, ...traced]) assert.doesNotMatch(text, /mail\.example|private-text/);
});
// TextEdit window-drag, 2026-12-24: 5 of 5 switches between two windows by getApp's window option said it.
test('switching windows with getApp says nothing is unconfirmed', { skip: replWorkerSkip }, async t => {
  const f = await twoWindows(t);
  await f.js('let app = await cua.getApp("TextEdit", { window: "Source.txt" }); await app.getAXState();');
  for (const name of ['Target.txt', 'Source.txt']) {
    f.choose(name);
    const reply = await f.js(`let next = await cua.getApp("TextEdit", { window: "${name}" }); await next.getAXState(); 1`);
    assert.match(reply, new RegExp('Window: "' + name));
    assert.doesNotMatch(reply, /outcome unconfirmed/);
  }
});
