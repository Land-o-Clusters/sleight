import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { shellRelayOptions } from '../plugins/sleight/lib/launch.mjs';
import { bindMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

// Dec 20 sitting, in order. Project only calls that reach an approval boundary.
// S/T = Safari/TextEdit getApp, w = with window, o = open_file, x = select_window.
// An unconfirmed URL is a relay result after the native open. Also exercise
// failures inside the open itself separately in gpr2-open-approval.
const sessions = [
  ['payment', 'oS Sw pay Sw', 1],
  ['button', 'oT Tw', 1],
  ['escape', 'oT xT T T', 1],
  ['touch', 'oT Tw Tw Tw', 1],
  ['medium', 'S S S Sw Sw Sw Sw oT Tw Tw Sw Sw Sw Sw Sw Sw Sw Sw Sw Sw xS Sw Sw Sw Tw Tw', 2],
  ['stage', 'S S S S S S oT S S S', 2],
];
const select = (app = 'TextEdit') => ({ app, title: 'Draft' });
const get = 'var editor = await cua.getApp("TextEdit");';

for (const [reason, interrupt] of [
  ['cell end', safety => safety.cancelPending()],
  ['session close', safety => safety.close()],
  ['approval revoked', safety => safety.revoke(['com.apple.TextEdit'])],
  ['helper invalidation', safety => safety.helperRestarted()],
  ['helper restart', async (_, driver) => { await driver.restart(); await driver.ping(); }],
  ['Stop', safety => safety.stop()],
]) test('selection cannot dispatch after ' + reason + ' during the card', async t => {
  let driver, interrupted = false;
  const f = await parityRuntime(t, { nativeRequest, runtimeFactory(options) {
    driver = options.driver;
    return runOwnRuntime(options);
  }, async ask() {
    interrupted = true;
    await interrupt(f.owner.runtime.safety, driver);
    return 'accept';
  } });
  const { result } = await f.call('select_window', select());
  assert.equal(interrupted, true);
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), reason === 'Stop' ? /^Glide input stopped\.$/ : /REPL_CELL_ENDED/);
  assert.ok(!f.calls.some(row => row.method === 'localTool'));
});

test('cold selection after reset and subsequent acquisition share the process grant', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest });
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  await f.call('js_reset');
  const stale = await f.call('js', { code: 'await editor.click(1);' });
  assert.equal(stale.result.isError, true);
  assert.ok(!f.calls.some(row => row.method === 'click'));
  const { result } = await f.call('select_window', select());
  assert.notEqual(result.isError, true, plain(result));
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  assert.equal(f.cards.length, 1);
});
function selection(window) {
  return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title },
    identity: { pid: window.pid, processStart: window.processStart, windowNumber: Number(window.windowId) } };
}
function nativeRequest(method, params, window) {
  if (method === 'localTool' && params.args[0] === 'select-window.js') return selection(window);
}
function cardLines(t) {
  const write = process.stderr.write;
  const lines = [];
  t.mock.method(process.stderr, 'write', function (chunk, ...args) {
    if (String(chunk).startsWith('sleight: card kind=')) lines.push(String(chunk));
    return write.call(this, chunk, ...args);
  });
  return lines;
}

test('one shell app diagnostic per card, with no app data', { skip: replWorkerSkip }, async t => {
  const lines = cardLines(t);
  const f = await parityRuntime(t, { turboUnavailable: shellRelayOptions(undefined, null).turboUnavailable,
    paymentCardFactory: () => ({ async ask() { return 'once'; }, close() {} }) });
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  assert.deepEqual(lines, ["sleight: card kind=glide-app route=shell buttons=Don't allow|Allow this session\n"]);
});

test('unresolved selection logs the single-use question once', async t => {
  const lines = cardLines(t);
  const f = await parityRuntime(t, { answer: 'decline', nativeRequest(method, params) {
    if (method === 'resolveApp' && params.inspectGrant) return { windows: [] };
  } });
  await f.call('select_window', select());
  assert.equal(f.cards.length, 1);
  assert.deepEqual(lines, ["sleight: card kind=single-use route=dialog buttons=Don't allow|Allow once\n"]);
});
for (const failOpen of [false, true])
test('six sitting sessions replay through Glide and the payment gate, failed opens=' + failOpen, { skip: replWorkerSkip, timeout: 60000 }, async t => {
  const counts = [];
  const lines = cardLines(t);
  for (const [name, calls] of sessions) {
    let payments = 0, reads = 0;
    const failed = failOpen && ['escape', 'medium'].includes(name);
    const f = await parityRuntime(t, {
      paymentCardFactory: () => ({ async ask() { payments++; return 'cancel'; }, close() {} }),
      nativeRequest(method, params, window) {
        if (failed && method === 'localTool' && params.args[0] === 'open-file-window.js' && params.args[1].op === 'open')
          return { ok: false, error: 'fixture document open failed' };
        if (method === 'resolveApp') {
          const { app, bundleId, pid, processStart } = window;
          const path = '/Applications/' + app + '.app';
          return { app: { id: bundleId, name: app, path, pid, processStart, running: true,
            ...params.inspectGrant ? { identity: { bundleId, path, codeIdentifier: bundleId, signingAuthority: 'apple',
              teamIdentifier: '', executablePath: path + '/Contents/MacOS/' + app, cdHash: 'a'.repeat(40) } } : {} }, windows: [window] };
        }
        if (method === 'getAXState') return { window, readId: ++reads, truncated: false,
          text: 'Window: "Draft", App: ' + window.app + '.\n0 standard window Draft\n\t1 web area (collapsed) Description: Shop, URL: file:///tmp/shop.html\n\t\t2 text Red mug, $12.00\n\t\t3 button Place order' };
        return nativeRequest(method, params, window);
      },
    });
    const path = join(f.directory, 'fixture.txt');
    writeFileSync(path, 'fixture');
    for (const op of calls.split(' ')) {
      if (op === 'pay') {
        await f.call('js', { code: 'await selected.getAXState({disableDiffing:true});' });
        const response = await f.call('js', { code: 'await selected.click(3);' });
        assert.match(plain(response.result), /PAYMENT_REQUIRED/);
        continue;
      }
      const safari = op.includes('S'), app = safari ? 'Safari' : 'TextEdit';
      f.patch({ app, bundleId: 'com.apple.' + app, pid: safari ? 121 : 120, windowId: safari ? '102' : '101' });
      const response = op.startsWith('o') ? await f.call('open_file', { app, path })
        : op.startsWith('x') ? await f.call('select_window', select(app))
        : await f.call('js', { code: 'var selected = await cua.getApp("' + app + '"' +
          (op.endsWith('w') ? ', {window:"Draft"}' : '') + ');' });
      assert.equal(response.result.isError === true, failed && op === 'oT', name + ' ' + op + ' ' + plain(response.result));
    }
    counts.push([name, f.cards.length, payments]);
    t.diagnostic(JSON.stringify(counts.at(-1)));
    await f.owner.close();
  }
  assert.deepEqual(counts, sessions.map(([name, , apps]) => [name, apps, Number(name === 'payment')]));
  assert.deepEqual(lines.filter(line => line.includes('kind=payment')),
    ["sleight: card kind=payment route=engine buttons=Don't allow|Allow once\n"]);
});

test('a first selection asks, a refusal survives tool changes, another app asks independently', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest, ask: () => f.cards.length === 1 ? 'decline' : 'accept' });
  assert.equal((await f.call('select_window', select())).result.isError, true);
  assert.equal((await f.call('js', { code: get })).result.isError, true);
  assert.equal((await f.call('select_window', select())).result.isError, true);
  assert.equal(f.cards.length, 1);
  assert.equal(f.calls.some(row => ['localTool', 'getAXState'].includes(row.method)), false);
  f.patch({ app: 'Safari', bundleId: 'com.apple.Safari', pid: 121 });
  assert.notEqual((await f.call('select_window', select('Safari'))).result.isError, true);
  assert.equal(f.cards.length, 2);
});

test('a process replacement during the first window card cannot receive the action', async t => {
  const f = await parityRuntime(t, { nativeRequest, ask() {
    if (f.cards.length > 1) return 'decline';
    f.patch({ processStart: '101.75' });
    return 'accept';
  } });
  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal((await f.call('select_window', select())).result.isError, true);
  assert.equal(f.cards.length, 2);
  assert.equal(f.calls.some(row => row.method === 'localTool'), false);
});

test('getApp covers menu, selection and drag but cannot approve Notification Center', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest });
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  assert.notEqual((await f.call('menu_bar', { app: 'TextEdit', op: 'open' })).result.isError, true);
  assert.notEqual((await f.call('select_window', select())).result.isError, true);
  await f.call('drag', { app: 'TextEdit', from: 'the current text selection', to: 'end of line 2' });
  assert.equal(f.cards.length, 1);
  const selected = f.calls.find(row => row.method === 'localTool' && row.params.args[0] === 'select-window.js');
  assert.equal(selected.params.args[1].expectedAppId, 'com.apple.TextEdit');
  f.patch({ app: 'NotificationCenter', bundleId: 'com.apple.notificationcenterui', pid: 123 });
  for (let i = 0; i < 2; i++) assert.notEqual((await f.call('notifications', { op: 'list' })).result.isError, true);
  assert.equal(f.cards.length, 2);
  assert.match(f.cards[1][0], /read and use your notifications/);
  assert.equal(f.cards[1][1], true);
  assert.ok(!f.cards[1][2]?.always);
  assert.deepEqual(f.writes, []);
});

test('missing signer binds one session card to the process only', { skip: replWorkerSkip }, async t => {
  let unsigned = true;
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (unsigned && method === 'resolveApp' && params.inspectGrant)
      return { app: { id: window.bundleId, name: window.app, running: true, path: '/System/Applications/TextEdit.app',
        pid: window.pid, processStart: window.processStart }, windows: [window] };
    return nativeRequest(method, params, window);
  } });
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  const pick = async () => assert.notEqual((await f.call('select_window', select())).result.isError, true);
  for (let i = 0; i < 3; i++) await pick();
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0][2].always, false);
  unsigned = false;
  await pick();
  assert.equal(f.cards.length, 2);
  unsigned = true;
  await pick();
  await pick();
  assert.equal(f.cards.length, 3);
  assert.equal(f.cards[2][2].always, false);
  assert.deepEqual(f.writes, []);
});

test('selection after getApp asks again on process replacement', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest, ask: () => f.cards.length === 1 ? 'accept' : 'decline' });
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  f.patch({ pid: 777, processStart: '101.75' });
  assert.equal((await f.call('select_window', select())).result.isError, true);
  assert.equal(f.cards.length, 2);
  assert.ok(!f.calls.some(row => row.method === 'localTool'));
});

test('steady selection pays one grant inspection per call on the offline wire', { skip: replWorkerSkip }, async t => {
  const samples = [];
  const f = await parityRuntime(t, { nativeRequest, runtimeFactory(options) {
    const driver = Object.create(options.driver, { request: { value(method, params, ...rest) {
      const start = performance.now();
      const result = options.driver.request(method, params, ...rest);
      if (method !== 'resolveApp' || !params.inspectGrant) return result;
      return result.then(value => { samples.push(performance.now() - start); return value; });
    } } });
    const inputRegistrar = bindMacInputRegistrar(options.inputRegistrar, options.driver, driver);
    return runOwnRuntime({ ...options, driver, inputRegistrar });
  } });
  const pick = async () => {
    const response = await f.call('select_window', select());
    assert.ok(response.result && !response.result.isError, JSON.stringify(response));
  };
  assert.equal((await f.call('js', { code: get })).result.isError, false);
  for (let i = 0; i < 10; i++) await pick();
  samples.length = 0;
  for (let i = 0; i < 100; i++) await pick();
  assert.equal(samples.length, 100);
  assert.equal(f.cards.length, 1);
  samples.sort((a, b) => a - b);
  t.diagnostic('offline resolveApp ms per selection ' + JSON.stringify({
    mean: samples.reduce((a, b) => a + b) / samples.length,
    median: (samples[49] + samples[50]) / 2, p95: samples[94],
  }));
});
