import assert from 'node:assert/strict';
import test from 'node:test';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { keyedRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const unavailable = { code: 'AX_UNAVAILABLE', message: 'AX_UNAVAILABLE', unhealthy: false,
  delivery: 'not-sent', retry: 'safe', next: DRIVER_CODES.AX_UNAVAILABLE.next };
const js = async (f, code) => (await f.call('js', { code })).result;
const inputs = f => f.calls.filter(c => DRIVER_ACTION_METHODS.includes(c.method));
const inventory = (w, windows) => ({ app: { id: w.bundleId, name: w.app, running: true,
  pid: w.pid, processStart: w.processStart, path: '/System/Applications/TextEdit.app' }, windows });

async function fixture(t) {
  let readId = 0;
  const state = { mode: 'none' };
  const f = await keyedRuntime(t, {
    nativeError(method, p) {
      if (method === 'getAXState' && p.windowId === '202' && state.closed)
        return { ...unavailable, windowBinding: { windowId: 202, bounds: [1, 2, 300, 400],
          onScreen: true, axMatch: 'none', step: null } };
    },
    nativeRequest(method, p, doc) {
      const notice = { windowId: '202', title: 'Alert' };
      const dialog = { ...doc, ...notice };
      const window = p.windowId === '202' ? dialog : doc;
      const signals = state.mode === 'popup' ? { newWindows: [{ ...notice, attributed: true, afterMs: 245 }] }
        : { openDialogs: state.mode === 'none' ? [] : [notice] };
      if (method === 'resolveApp' && p.selector?.windowId === '202') return inventory(doc, [dialog]);
      if (method === 'resolveApp' && state.closed) return inventory(doc, [doc]);
      if (method === 'getState' && state.closed) return { apps: [], windows: [], errors: ['incomplete'] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, rootGeneration: 1, truncated: false, ...signals,
        text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window\n\t1 button ' +
          (window === doc ? 'Details' : 'Accept') };
      if (method === 'click') {
        if (window === dialog) state.closed = true;
        return { window, delivery: 'sent-unverified', openDialogs: [] };
      }
    },
  });
  await js(f, 'var parent = await cua.getApp("TextEdit")');
  return { ...f, state, dialogReads: () => f.calls.filter(c => c.method === 'getAXState' && c.params.windowId === '202') };
}

for (const kind of ['dialog', 'popup']) test('a standard window announced as a ' + kind + ' closes while the parent stays readable',
  { skip: replWorkerSkip }, async t => {
    const f = await fixture(t);
    f.state.mode = kind;
    const out = plain(await js(f, 'await parent.getAXState()'));
    assert.match(out, kind === 'dialog' ? /showed a dialog \(id 202\).*Alert.*cua.getApp/ : /"Alert" \(id 202\) appeared/);
    assert.doesNotMatch(out, /button Accept/);
    assert.equal(f.dialogReads().length, 0);
    const opened = plain(await js(f, 'var d = await cua.getApp({windowId:"202"}); await d.getAXState()'));
    assert.match(opened, /1 button Accept/);
    const result = await js(f, 'await d.click(1); await parent.getAXState()');
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /window closed/);
    assert.doesNotMatch(plain(result), /AX_UNAVAILABLE/);
    assert.deepEqual(inputs(f).map(c => c.params.windowId), ['202']);
    assert.equal((await js(f, 'await parent.click(1)')).isError, false);
  });

test('measure complete calls with and without a dialog notice', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  for (const mode of ['none', 'dialog']) {
    const ms = [], sizes = [];
    for (let i = 0; i < 13; i++) {
      f.state.mode = 'none';
      await js(f, 'await parent.getAXState()');
      f.state.mode = mode;
      const start = performance.now();
      const result = await js(f, 'await parent.getAXState()');
      ms.push(performance.now() - start);
      sizes.push(Buffer.byteLength(plain(result)));
      assert.equal(result.isError, false, plain(result));
    }
    const median = a => a.slice(2).sort((a, b) => a - b)[5];
    t.diagnostic(`${mode} median of 11 calls ${median(ms).toFixed(2)} ms ${median(sizes)} text bytes`);
  }
  assert.equal(f.dialogReads().length, 0);
});

for (const action of ['click(1)', 'pressKey("Return")']) {
  test('a sent ' + action + ' can close a dialog only after it leaves the same process', { skip: replWorkerSkip }, async t => {
    let sent = false, looks = 0, scenario;
    const f = await keyedRuntime(t, {
      nativeError(method) { if (sent && method === 'getAXState') return unavailable; },
      nativeRequest(method, params, window) {
        if (DRIVER_ACTION_METHODS.includes(method)) {
          sent = true;
          return { window, delivery: 'sent-unverified', keysDelivered: 1 };
        }
        if (sent && method === 'resolveApp') {
          const parent = { ...window, windowId: '102', windowSubrole: 'AXStandardWindow' };
          looks++;
          if (scenario === 'restart') return inventory({ ...window, processStart: '101.5' }, [parent]);
          if (scenario === 'alone') return inventory(window, [{ ...parent, identityVerified: false }]);
          if (scenario === 'open') return inventory(window, [window, parent]);
          return inventory(window, looks === 1 ? [{ ...window, identityVerified: false }, parent] : [parent]);
        }
      },
    });
    f.patch({ windowSubrole: 'AXDialog' });
    for (scenario of ['open', 'restart', 'alone', 'closed']) {
      sent = false; looks = 0;
      const result = await js(f, `var d = await cua.getApp({windowId:"101"}); await d.${action}`);
      if (scenario === 'closed') {
        assert.equal(result.isError, false, plain(result));
        assert.match(plain(result), /window closed/i);
        assert.equal(looks, 2);
      } else {
        assert.match(plain(result), /AX_UNAVAILABLE/);
        assert.doesNotMatch(plain(result), /window closed/i);
      }
    }
    assert.equal(inputs(f).length, 4);
  });
}

// A sibling appears in the post-click observation, not in the action receipt.
// Fail each native boundary independently. Even entering it is a regression:
// an unhealthy reply or exit retires the helper before a catch can run.
for (const [stage, fault, title] of [
  ['verifyWindowIdentity', 'exit', 'Untitled'],
  ['verifyWindowIdentity', 'changed', ''],
  ['getAXState', 'exit', 'Login'],
  ['getAXState', 'internal', 'Login'],
  ['getAXState', 'malformed', 'Login'],
  ['getAXState', 'changed', 'Untitled'],
  ['getAXState', 'loading', 'Login'],
]) test('popup notice survives ' + stage + ' / ' + fault, { skip: replWorkerSkip }, async t => {
  let clicked = false, readId = 0, trapped = 0;
  const retired = [];
  const f = await keyedRuntime(t, {
    runtimeFactory(options) {
      options.driver.onRetire(error => retired.push(error.code));
      return runOwnRuntime(options);
    },
    control(request, child) {
      if (request.params?.windowId !== '202' || request.method !== stage) return;
      trapped++;
      if (fault === 'exit') { queueMicrotask(() => child.emit('close', 70)); return true; }
      if (fault === 'malformed') { queueMicrotask(() => child.stdout.write('invalid\n')); return true; }
    },
    nativeError(method, p) {
      // Like a fresh helper with no map, reject the parent outcome read after retirement.
      if (retired.length && p.windowId === '101' && method === 'getAXState')
        return { code: 'IDENTITY_CHANGED', message: 'IDENTITY_CHANGED step=window-id', unhealthy: false,
          next: DRIVER_CODES.IDENTITY_CHANGED.next };
      if (p.windowId !== '202' || method !== stage || fault !== 'internal') return;
      return { code: 'DRIVER_INTERNAL', message: 'DRIVER_INTERNAL', unhealthy: true, next: DRIVER_CODES.DRIVER_INTERNAL.next };
    },
    nativeRequest(method, p, doc) {
      if (method === 'click') { clicked = true; return { window: doc, delivery: 'sent-unverified' }; }
      const sibling = p.windowId === '202';
      const window = sibling ? { ...doc, title, windowId: stage === method && fault === 'changed' ? '303' : '202' } : doc;
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        ...clicked && !sibling ? { newWindows: [{ windowId: '202', title, attributed: true, afterMs: 365 }] } : {},
        text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window\n\t' +
          (sibling ? '1 text Loading' : '1 button Open') };
    },
  });
  await js(f, 'var parent = await cua.getApp("TextEdit")');
  const result = await js(f, 'await parent.click(1); await parent.getAXState()');
  const next = await js(f, 'await parent.click(1)');
  t.diagnostic('trap ' + stage + '/' + fault + ' hits=' + trapped + ' retired=' + retired +
    ' first=' + result.isError + ' next=' + next.isError + ' cellEnded=' + plain(result).includes('REPL_CELL_ENDED'));
  assert.equal(result.isError, false, plain(result));
  assert.ok(plain(result).includes('Window "' + title + '" (id 202) appeared 365 ms after the input.'), plain(result));
  assert.doesNotMatch(plain(result), /REPL_CELL_ENDED|Loading|outcome unconfirmed/);
  assert.equal(next.isError, false, plain(next));
  assert.deepEqual(inputs(f).map(c => c.params.windowId), ['101', '101']);
  assert.deepEqual(retired, []);
  assert.equal(trapped, 0);
  assert.equal(f.calls.some(c => c.params.windowId === '202'), false);
});
