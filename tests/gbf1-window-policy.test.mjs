import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

async function popupPolicy(t, { runtimeFactory, reuseOpener = false } = {}) {
  let readId = 0, cookie = false;
  let nativeWrites = 0;
  const posts = [], payment = [];
  const popup = window => ({ ...window, windowId: '102', title: 'Fixture account' });
  const target = (params, window) => params.windowId === '102' ? popup(window) : window;
  const header = window => `Window: "${window.title}", App: ${window.app}.\n0 standard window ${window.title}`;
  const f = await parityRuntime(t, {
    runtimeFactory,
    paymentCardFactory: () => ({ close() {}, async ask(card) { payment.push(card); } }),
    nativeRequest(method, params, opener) {
      if (method === 'resolveApp' && params.selector?.windowId === '102') {
        const window = popup(opener);
        return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart,
          path: '/System/Applications/TextEdit.app', running: true }, windows: [window] };
      }
      const window = target(params, opener);
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') {
        const details = params.windowId === opener.windowId || reuseOpener ? '\n\t1 button Continue' :
          cookie ? '\n\t1 HTML content Fixture, URL: https://shop.example/\n\t\t2 dialog\n\t\t\t3 text We use cookies\n\t\t\t4 button Accept all\n\t\t\t5 button Reject all' :
            '\n\t1 HTML content Fixture, URL: https://shop.example/\n\t\t2 button Pay $268\n\t\t3 secure text field Password';
        return { window, readId: ++readId, truncated: false, text: header(window) + details };
      }
      if (method === 'click') {
        posts.push([window.windowId, params.args[0]]);
        if (window.windowId === opener.windowId) return { window, delivery: 'sent-verified', retry: 'read-first',
          requiresRead: true, reason: 'window-changed',
          newWindows: [{ windowId: '102', title: 'Fixture account', attributed: true, shownAgain: false, afterMs: 300 }] };
        return { window, delivery: 'sent-unverified', retry: 'read-first' };
      }
    },
    nativeError(method, params) {
      if (method !== 'setValue' || params.windowId !== '102') return;
      nativeWrites++;
      return { code: 'SECURE_FIELD', message: 'SECURE_FIELD', next: DRIVER_CODES.SECURE_FIELD.next,
        unhealthy: false, delivery: 'not-sent', retry: 'safe' };
    },
  });
  const js = async code => (await f.call('js', { code })).result;
  const read = await js('var opener = await cua.getApp("TextEdit");');
  assert.equal(read.isError, false, plain(read));
  const opened = await js('await opener.click(1);');
  assert.match(plain(opened), /appeared 300 ms after/);
  const fresh = await js('var popup = await cua.getApp({windowId: 102});');
  assert.match(plain(fresh), /Fixture account/);
  const pay = await js('await popup.click(2);');
  assert.equal(payment.length, 1, 'popup requires the payment card');
  assert.equal(pay.isError, true, plain(pay));
  const secure = await js('await popup.setValue(3, "PRIVATE_SENTINEL");');
  assert.match(plain(secure), /SECURE_FIELD|secure field/i);
  assert.doesNotMatch(plain(secure), /PRIVATE_SENTINEL/);
  assert.equal(nativeWrites, 0, 'popup secure row must stop setValue before native dispatch');
  // D157 (strip1b) deleted Glide's cookie-consent refusal; the payment card and secure field stay.
  assert.deepEqual(posts, [['101', 1]]);
}
async function moduleVariant(name, ...edits) {
  const url = new URL('../plugins/sleight/lib/' + name, import.meta.url);
  let source = await readFile(url, 'utf8');
  for (const [from, to] of edits) {
    assert.equal(source.split(from).length, 2, from);
    source = source.replace(from, to);
  }
  const variant = source.replace(/(from |import\()'(\.\.?\/[^']+)'/g, (_, start, path) => start + JSON.stringify(new URL(path, url).href));
  return 'data:text/javascript;base64,' + Buffer.from(variant).toString('base64');
}

test('GBF1 case 16 the popup runs payment and secure-field checks on its own read', { skip: replWorkerSkip }, async t => {
  await popupPolicy(t);
  await assert.rejects(popupPolicy(t, { reuseOpener: true }), /popup requires the payment card/);
  // This variant is loaded only alongside the in-memory native driver.
  const guard = "if (!window || typeof action.text !== 'string' || !Number.isSafeInteger(readId)) stop('IDENTITY_UNVERIFIED');";
  const relay = await moduleVariant('relay.mjs', [guard,
    guard + '\n        if (window.windowId === "102") return action;']);
  const runtime = await moduleVariant('runtime-select.mjs', ["await import('./relay.mjs')",
    'await import(' + JSON.stringify(relay) + ')']);
  const { runOwnRuntime: runtimeFactory } = await import(runtime);
  await assert.rejects(popupPolicy(t, { runtimeFactory }), /popup requires the payment card/);
  // The native fixture also refuses secure writes. Prove it cannot mask a missed parent check.
  const missedSecure = await runtimeWithSafety([
    "if (['setValue', 'selectText'].includes(method) && secure(args[0])) refuseSecure();",
    "if (method === 'selectText' && secure(args[0])) refuseSecure();",
  ]);
  await assert.rejects(popupPolicy(t, { runtimeFactory: missedSecure }), /popup secure row must stop setValue/);
});

async function runtimeWithSafety(...edits) {
  const safety = await moduleVariant('mac-safety.mjs', ...edits);
  const runtime = await moduleVariant('runtime-select.mjs', ["from './mac-safety.mjs'", 'from ' + JSON.stringify(safety)]);
  return (await import(runtime)).runOwnRuntime;
}

// D157 (strip1a, strip1b) deleted the guarded-text divergence read fence and its click revocation.
