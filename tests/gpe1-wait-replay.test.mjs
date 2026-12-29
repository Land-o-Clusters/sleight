import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gatePopupReads, gateWindowCheck } from '../bench/fowl/origin-hook.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

function recording(slot) {
  const lines = readFileSync(new URL(`./fixtures/gpe1-${slot}.jsonl`, import.meta.url), 'utf8').trim().split('\n');
  const items = lines.flatMap(line => JSON.parse(line).message.content);
  const uses = items.filter(row => row.type === 'tool_use');
  const select = uses[0].input;
  const acquire = uses[1].input;
  const compound = uses[2].input;
  const results = items.filter(row => row.type === 'tool_result').map(row =>
    Array.isArray(row.content) ? row.content.map(item => item.text).join('\n') : row.content);
  const tree = results.map(result => /Window: "Sleight Gate [^\n]+\n(?:[^\n]*\n)*?The focused UI element is [^\n]+/.exec(result))
    .find(Boolean)[0];
  const failure = results.find(result => typeof result === 'string' && result.includes('DRIVER_PROTOCOL'));
  assert.match(failure, /waitFor -> no match after/);
  return { select, acquire, compound, tree, stale: uses.find(row => row.input.windowNumber)?.input };
}

async function runtime(t, recorded, { reply, dialog = false } = {}) {
  const app = recorded.select.app, bundleId = 'org.mozilla.firefox', title = recorded.select.title;
  const windowId = /windowId: "?(\d+)/.exec(recorded.acquire.code)[1];
  const pid = 120;
  const env = { FOWL_GATE_WINDOW: JSON.stringify({ apps: [app, bundleId], title, pid }) };
  let readId = 0, posts = 0, foreign = false, deny = false, processStart = '100.25', answer = 'accept';
  const f = await parityRuntime(t, {
    runtimeFactory: options => runOwnRuntime({ ...options, windowReadGate: gatePopupReads(env) }),
    permissions: { app() { return deny ? 'APP_BLOCKED' : undefined; }, page() {}, sitesLimited: () => false },
    ask: (_, __, options) => options?.appApproval ? answer : 'accept',
    nativeRequest(method, params, base) {
      const window = { ...base, app, bundleId, title, windowId, processStart, pid: foreign ? pid + 1 : pid };
      if (method === 'ping') return { protocol: 'sleight.driver/1', apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'localTool', 'appModals', 'rendererRestore'] };
      if (method === 'resolveApp') return { app: { id: bundleId, name: app, pid: window.pid,
        processStart: window.processStart, path: '/Applications/Firefox.app', running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'appModals') return dialog ? { modal: 'dialog', windows: 2 } : { modal: null, windows: 1 };
      if (method === 'getAXState') {
        const result = { window, readId: ++readId, truncated: false, text: recorded.tree };
        return reply?.(params, result) ?? result;
      }
      if (method === 'localTool') {
        assert.equal(params.args[0], 'select-window.js');
        return { ok: true, target: { app, appId: bundleId, title, windowNumber: Number(windowId) },
          identity: { pid: window.pid, processStart: window.processStart, windowNumber: Number(windowId) } };
      }
      if (DRIVER_ACTION_METHODS.includes(method)) { posts++; return { window, delivery: 'sent-verified' }; }
    },
  });
  const call = async (...args) => (await f.call(...args)).result;
  const js = code => call('js', { code });
  const select = args => call('select_window', args);
  assert.notEqual((await select(recorded.select)).isError, true);
  const acquired = await call('js', recorded.acquire);
  assert.notEqual(acquired.isError, true, plain(acquired));
  return { ...f, call, js, select, env, inputCount: () => posts, foreign: value => { foreign = value; },
    deny: value => { deny = value; },
    replaceProcess() { processStart = '101.25'; },
    declineApproval() { answer = 'decline'; } };
}

for (const slot of ['p10', 'handoff']) {
  test('the full Firefox ' + slot + ' compound waits after opening a tab',
    { skip: replWorkerSkip, timeout: 20000 }, async t => {
      const recorded = recording(slot);
      const f = await runtime(t, recorded);
      const result = await f.call('js', recorded.compound);
      assert.equal(result.isError, false, plain(result));
      assert.match(plain(result), /^waitFor -> no match after \d+ ms$/m);
      assert.doesNotMatch(plain(result), /DRIVER_PROTOCOL|restart-helper|js_reset/);
      assert.equal(f.inputCount(), 3);
      const key = f.calls.find(row => row.method === 'pressKey');
      assert.deepEqual(key.params.args, ['super+l']);
    });
}

test('a malformed ordinary read reports its shape and expires the handle before any input',
  { skip: replWorkerSkip, timeout: 20000 }, async t => {
    const recorded = recording('p10');
    let malformed = false;
    const f = await runtime(t, recorded, { reply: (_, result) => malformed
      ? { ...result, text: { value: 'PRIVATE_VALUE', title: 'PRIVATE_TITLE', path: 'PRIVATE_PATH' } } : result });
    malformed = true;
    const failure = await f.js('await app.waitFor(null, 0); await app.click(1);');
    assert.equal(failure.isError, true, plain(failure));
    assert.match(plain(failure), /DRIVER_PROTOCOL[^\n]*step=read-text[^\n]*js_reset/);
    assert.doesNotMatch(plain(failure), /PRIVATE_|waitFor -> no match/);
    assert.equal(f.inputCount(), 0);
    malformed = false;
    assert.match(plain(await f.js('await app.click(1);')), /APP_HANDLE_EXPIRED/);
    assert.equal(f.inputCount(), 0);
  });

test('benchmark reset gives a terminal guide and explicit marker selection still requires policy and identity',
  { skip: replWorkerSkip, timeout: 20000 }, async t => {
    const recorded = recording('p10');
    const f = await runtime(t, recorded);
    const reset = await f.call('js_reset');
    assert.match(plain(reset), /BENCHMARK_WINDOW_LOST.*Stop this slot/);
    assert.doesNotMatch(plain(reset), /Call select_window|cua\.getApp/);
    const selectArgs = recorded.select;
    assert.equal(gateWindowCheck({ tool_name: 'select_window', tool_input: selectArgs }, f.env), null);
    const acquireMarker = { code: `var app = await cua.getApp(${JSON.stringify(selectArgs.app)});` };
    const before = f.calls.filter(row => row.method === 'getAXState').length;
    assert.equal((await f.js('await app.click(1);')).isError, true);
    assert.ok(gateWindowCheck({ tool_name: 'select_window', tool_input: recorded.stale }, f.env));
    assert.equal(f.calls.filter(row => row.method === 'getAXState').length, before);
    assert.notEqual((await f.select(selectArgs)).isError, true);
    f.deny(true);
    assert.equal((await f.call('js', acquireMarker)).isError, true, 'current app policy still decides');
    f.deny(false);
    assert.notEqual((await f.call('js', acquireMarker)).isError, true);
    await f.call('js_reset');
    f.replaceProcess();
    assert.notEqual((await f.select(selectArgs)).isError, true);
    const cards = f.cards.length, reads = f.calls.filter(row => row.method === 'getAXState').length;
    f.declineApproval();
    const declined = await f.call('js', acquireMarker);
    assert.equal(declined.isError, true, plain(declined));
    assert.equal(f.cards.length, cards + 1, 'a replacement process requires a fresh decision');
    assert.equal(f.calls.filter(row => row.method === 'getAXState').length, reads);
    assert.equal(f.inputCount(), 0);
  });
