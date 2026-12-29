// Review tests for dialogread21. Every test states the behaviour a user needs; a failure is a finding.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createSessionPause } from '../plugins/sleight/lib/session-pause.mjs';
import { keyedRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';

const skip = { skip: replWorkerSkip };
const js = async (f, code) => (await f.call('js', { code })).result;
const inputs = f => f.calls.filter(c => DRIVER_ACTION_METHODS.includes(c.method));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const inventory = (w, windows) => ({ app: { id: w.bundleId, name: w.app, running: true,
  pid: w.pid, processStart: w.processStart, path: '/System/Applications/TextEdit.app' }, windows });

// state.dialogs: ids announced as open dialogs. state.popups: ids announced as new windows.
async function fixture(t, options = {}) {
  let readId = 0;
  const state = { dialogs: [], popups: [], gone: new Set(), body: {}, delay: {}, pages: {}, generation: 1, hook: undefined, closeOnClick: false };
  const titles = { 101: 'Draft', 202: 'Alert', 303: 'Second' };
  const f = await keyedRuntime(t, {
    ...options,
    async nativeRequest(method, p, doc) {
      const at = id => ({ ...doc, windowId: id, title: titles[id] });
      const live = ['101', '202', '303'].filter(id => !state.gone.has(id)).map(at);
      await state.hook?.(method, p);
      if (method === 'localTool' && p.args[0] === 'select-window.js')
        return { ok: true, target: { app: doc.app, appId: doc.bundleId, title: doc.title },
          identity: { pid: doc.pid, processStart: doc.processStart, windowNumber: 101 } };
      const signals = { openDialogs: state.dialogs.map(id => ({ windowId: id, title: titles[id] })),
        ...state.popups.length ? { newWindows: state.popups.map(id => ({ windowId: id, title: titles[id], attributed: true, afterMs: 200 })) } : {} };
      if (method === 'resolveApp') return inventory(doc, p.selector?.windowId ? [at(p.selector.windowId)] : live);
      if (method === 'verifyWindowIdentity') {
        if (state.delay.verify === p.windowId) await sleep(state.delay.ms);
        return { window: at(p.windowId) };
      }
      if (method === 'getAXState') {
        if (state.delay.read === p.windowId) await sleep(state.delay.ms);
        const body = state.body[p.windowId] ?? (p.windowId === '101' ? '1 button Details\n\t2 button Other\n\t3 button Third'
          : '1 button Accept\n\t2 button Refuse\n\t3 text field (settable) Count');
        return { window: at(p.windowId), readId: ++readId, rootGeneration: p.windowId === '101' ? state.parentGeneration ?? 1 : state.generation, truncated: false, ...signals,
          ...state.pages[p.windowId] ? { pages: state.pages[p.windowId] } : {},
          text: `Window: "${titles[p.windowId]}", App: TextEdit.\n0 standard window\n\t${body}` };
      }
      if (method === 'click' || method === 'pressKey') {
        if (state.closeOnClick) { state.gone.add(p.windowId); state.dialogs = []; state.popups = [];
          return { window: at(p.windowId), delivery: 'sent-unverified', keysDelivered: 1, openDialogs: [] }; }
        return { window: at(p.windowId), delivery: 'sent-unverified', keysDelivered: 1, ...signals };
      }
    },
    nativeError(method, p) {
      if (method === 'getAXState' && state.gone.has(p.windowId))
        return { code: 'WINDOW_NOT_FOUND', message: 'WINDOW_NOT_FOUND', unhealthy: false, delivery: 'not-sent', retry: 'safe',
          next: DRIVER_CODES.WINDOW_NOT_FOUND.next };
    },
  });
  const first = await js(f, 'var parent = await cua.getApp("TextEdit")');
  assert.equal(first.isError, false, plain(first));
  return { ...f, state, reads: id => f.calls.filter(c => c.method === 'getAXState' && c.params.windowId === id) };
}
const numberOf = (out, label) => Number(new RegExp('(\\d+) button ' + label).exec(out)?.[1]);

test('two dialogs at once keep both notices without exposing either tree', skip, async t => {
  const f = await fixture(t);
  f.state.dialogs = ['202', '303'];
  const out = plain(await js(f, 'await parent.getAXState()'));
  assert.match(out, /dialog \(id 202\).*Alert/);
  assert.match(out, /dialog \(id 303\).*Second/);
  assert.doesNotMatch(out, /button Accept|button Refuse/);
  assert.equal(f.reads('202').length + f.reads('303').length, 0);
  assert.equal(inputs(f).length, 0);
});

test('a reopened dialog gets another notice and the old number cannot reach its replacement', skip, async t => {
  const f = await fixture(t);
  f.state.dialogs = ['202'];
  assert.match(plain(await js(f, 'await parent.getAXState()')), /dialog \(id 202\)/);
  const old = numberOf(plain(await js(f, 'var d = await cua.getApp({windowId:"202"}); await d.getAXState()')), 'Accept');
  assert.ok(Number.isSafeInteger(old));
  f.state.dialogs = [];
  await js(f, 'await parent.getAXState()');
  f.state.body['202'] = '1 button Delete everything';
  f.state.generation = 2;
  f.state.dialogs = ['202'];
  const out = plain(await js(f, 'await parent.getAXState()'));
  assert.match(out, /dialog \(id 202\)/);
  assert.doesNotMatch(out, /Delete everything/);
  const result = await js(f, `d = await cua.getApp({windowId:"202"}); await d.click(${old})`);
  assert.equal(inputs(f).length, 0, plain(result));
});

test('a window read before it was announced does not repeat the parent numbers inline', skip, async t => {
  const f = await fixture(t);
  await js(f, 'var early = await cua.getApp({windowId:"202"})');
  f.state.dialogs = ['202'];
  const out = plain(await js(f, 'await parent.getAXState()'));
  assert.doesNotMatch(out, /button Accept/);
});

// 3 and 5. The extra read must not break the call it rides on.
for (const which of ['read', 'verify']) test('a dialog whose ' + which + ' answers after 900 ms costs only the notice', skip, async t => {
  const f = await fixture(t);
  f.state.dialogs = ['202'];
  f.state.delay = { [which]: '202', ms: 900 };
  const started = performance.now();
  const pings = () => f.calls.filter(c => c.method === 'ping').length, before = pings();
  const result = await js(f, 'await parent.click(1)');
  t.diagnostic(`${which}: ${Math.round(performance.now() - started)} ms, isError=${result.isError}: ${plain(result).slice(0, 700)}`);
  await sleep(400);
  f.state.delay = {}; f.state.dialogs = [];
  const sent = inputs(f).length;
  const next = await js(f, 'await parent.click(1)');
  t.diagnostic(`${which} next call isError=${next.isError}: ${plain(next).slice(0, 400)}`);
  t.diagnostic(`${which} helper restarts=${pings() - before} inputs by next call=${inputs(f).length - sent}`);
  const again = await js(f, 'var fresh = await cua.getApp("TextEdit"); await fresh.click(1)');
  t.diagnostic(`${which} after getApp again isError=${again.isError}: ${plain(again).slice(0, 300)}`);
  t.diagnostic(`${which} helper pings in total=${pings()} (the base code counts 2; more means a helper was replaced)`);
  assert.equal(result.isError, false, 'the sent click was reported failed: ' + plain(result));
  assert.equal(next.isError, false, 'the handle from before the slow read no longer works: ' + plain(next));
});

test('Pause during the parent read preserves the sent click and blocks the next one', skip, async t => {
  const pause = createSessionPause();
  const f = await fixture(t, { relayOptions: { pause } });
  f.state.dialogs = ['202'];
  f.state.hook = (method, p) => { if (method === 'getAXState' && p.windowId === '101') pause.set(true); };
  const result = await js(f, 'try { await parent.click(1); await parent.getAXState(); nodeRepl.write("CLICK-OK") } catch (e) { nodeRepl.write("CLICK-THREW " + e.message) }');
  t.diagnostic(plain(result).slice(0, 900));
  assert.equal(inputs(f).length, 1);
  assert.doesNotMatch(plain(result), /button Accept/);
  assert.match(plain(result), /sent-unverified|click 1 sent, unverified/);
  assert.doesNotMatch(plain(result), /no input was sent|sent no input/i, plain(result));
  const next = await js(f, 'await parent.click(2)');
  assert.match(plain(next), /paused/i);
  assert.equal(inputs(f).length, 1);
});

test('a password value inside the dialog is not printed inline', skip, async t => {
  const f = await fixture(t);
  f.state.body['202'] = '1 secure text field (settable) Password, Value: hunter2secret\n\t2 button Accept';
  f.state.dialogs = ['202'];
  const out = plain(await js(f, 'await parent.getAXState()'));
  assert.doesNotMatch(out, /hunter2secret/, out);
});

test('a site limit that refuses the popup keeps its tree out of the reply', skip, async t => {
  const f = await fixture(t, { permissions: { app() {}, sitesLimited: () => true,
    page: site => /blocked\.example/.test(JSON.stringify(site)) ? 'Site blocked.' : undefined, frame() {} } });
  f.state.body['202'] = '1 web area Shop, URL: https://blocked.example/pay\n\t2 button Accept';
  f.state.pages['202'] = ['https://blocked.example/pay'];
  f.state.pages['101'] = ['https://fine.example/'];
  f.state.popups = ['202'];
  const result = await js(f, 'await parent.click(1)');
  assert.doesNotMatch(plain(result), /blocked\.example|button Accept/, plain(result));
  assert.equal(result.isError, false, plain(result));
});

test('Stop during the parent read shows no dialog tree and holds', skip, async t => {
  const f = await fixture(t);
  f.state.dialogs = ['202'];
  f.state.hook = async (method, p) => { if (method === 'getAXState' && p.windowId === '101') {
    f.send({ jsonrpc: '2.0', id: 'stop', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META,
      arguments: { hook_event_name: 'Interrupt', sleight_stop: true } } });
    await sleep(150);
  } };
  const result = await js(f, 'await parent.click(1)');
  t.diagnostic(plain(result).slice(0, 500));
  assert.doesNotMatch(plain(result), /button Accept/);
  f.state.hook = undefined; f.state.dialogs = [];
  const sent = inputs(f).length;
  const next = await js(f, 'await parent.click(1)');
  t.diagnostic(`inputs before ${sent}, after ${inputs(f).length}; stopped read isError=${result.isError}; next: ${plain(next).slice(0, 200)}`);
  assert.equal(inputs(f).length, sent, 'input after Stop: ' + plain(next));
});

// 4. Payment card.
test('a price in an explicitly opened dialog is judged on the dialog and not on the parent click', skip, async t => {
  const asked = [];
  const f = await fixture(t, { paymentCardFactory: () => ({ ask: async details => { asked.push(details); return undefined; }, close() {} }) });
  f.state.body['202'] = '1 text Total $49.00\n\t2 button Buy now';
  f.state.dialogs = ['202'];
  const out = plain(await js(f, 'await parent.getAXState()'));
  assert.doesNotMatch(out, /Buy now/);
  const buttons = plain(await js(f, 'var d = await cua.getApp({windowId:"202"}); await d.getAXState()'));
  const buy = numberOf(buttons, 'Buy now');
  assert.ok(Number.isSafeInteger(buy), buttons);
  const harmless = await js(f, 'await parent.click(1)');
  assert.equal(harmless.isError, false, plain(harmless));
  assert.equal(asked.length, 0);
  const paid = await js(f, `await d.click(${buy})`);
  t.diagnostic(`cards=${asked.length} isError=${paid.isError} ${plain(paid).slice(-300)}`);
  assert.match(plain(paid), /PAYMENT_REQUIRED/);
  assert.equal(inputs(f).length, 1, 'the Buy click was sent without a yes: ' + plain(paid));
});

test('a click that opens a dialog in a chosen window is not reported as an unconfirmed outcome', skip, async t => {
  const f = await fixture(t);
  const picked = await f.call('select_window', { app: 'TextEdit', title: 'Draft' });
  assert.notEqual(picked.result.isError, true, plain(picked.result));
  await js(f, 'parent = await cua.getApp("TextEdit")');
  const control = await js(f, 'await parent.click(1); await parent.getAXState()');
  assert.doesNotMatch(plain(control), /outcome unconfirmed/, plain(control));
  f.state.dialogs = ['202'];
  const result = await js(f, 'await parent.click(1); await parent.getAXState()');
  t.diagnostic(plain(result).slice(0, 900));
  assert.doesNotMatch(plain(result), /outcome unconfirmed/, plain(result));
});

test('the selected window stays selected after a reply that carried a dialog', skip, async t => {
  const f = await fixture(t);
  await f.call('select_window', { app: 'TextEdit', title: 'Draft' });
  await js(f, 'parent = await cua.getApp("TextEdit")');
  f.state.dialogs = ['202'];
  await js(f, 'await parent.click(1)');
  f.state.dialogs = [];
  f.state.gone.add('202');
  const result = await js(f, 'await parent.click(1)');
  t.diagnostic(plain(result).slice(0, 900));
  assert.equal(result.isError, false, plain(result));
});

// 2. Close proof, and what the old close path used to answer.
test('a click that closes a dialog which is the only window still says it closed', skip, async t => {
  const f = await fixture(t);
  f.patch({ windowSubrole: 'AXDialog' });
  await js(f, 'parent = await cua.getApp("TextEdit")');
  f.state.gone.add('202'); f.state.gone.add('303');
  f.state.closeOnClick = true;
  const result = await js(f, 'await parent.click(1)');
  t.diagnostic(plain(result).slice(0, 600));
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /window closed/i, plain(result));
});

test('a new document window that later becomes the last window can still be closed', skip, async t => {
  const f = await fixture(t);
  f.state.popups = ['303'];
  await js(f, 'await parent.click(1)');
  f.state.popups = [];
  await js(f, 'var doc = await cua.getApp({windowId:"303"})');
  f.state.gone.add('101'); f.state.gone.add('202');
  f.state.closeOnClick = true;
  const out = await js(f, 'await doc.getAXState()');
  const n = numberOf(plain(out), 'Accept');
  const result = await js(f, `await doc.click(${n})`);
  t.diagnostic(plain(result).slice(0, 600));
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /window closed/i, plain(result));
});
