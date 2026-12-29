import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gatePopupReads } from '../bench/fowl/origin-hook.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const options = { skip: replWorkerSkip, timeout: 20000 };

function recording(slot) {
  const lines = readFileSync(new URL(`./fixtures/gpe2-${slot}.jsonl`, import.meta.url), 'utf8').trimEnd().split('\n');
  const [initial, compound, failed, reacquire] = lines.map(line => JSON.parse(line).message.content[0]);
  const tree = (typeof initial.content === 'string' ? JSON.parse(initial.content) : initial.content)
    .find(row => row.text?.startsWith('Window: "')).text;
  const title = /Window: "(.*)", App: Safari\./.exec(tree)[1];
  const acquire = reacquire.input.code.split('\n')[0];
  assert.match(failed.content, /DRIVER_PROTOCOL/);
  assert.match(failed.content, /waitFor -> 1 match after \d+ ms/);
  return { title, acquire, compound: compound.input, tree };
}

async function runtime(t, slot, reply = (_, result) => result) {
  const recorded = recording(slot);
  const { title, tree } = recorded;
  const app = 'Safari', bundleId = 'com.apple.Safari', pid = 120, windowId = '101';
  const marker = title.slice(title.indexOf('Sleight Gate '));
  const env = { FOWL_GATE_WINDOW: JSON.stringify({ apps: [app, bundleId], title: marker, pid }) };
  let readId = 0;
  const f = await parityRuntime(t, {
    runtimeFactory: options => runOwnRuntime({ ...options, windowReadGate: gatePopupReads(env) }),
    nativeRequest(method, params, base) {
      const window = { ...base, app, bundleId, title, windowId, pid };
      if (method === 'ping') return { protocol: 'sleight.driver/1', apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'localTool', 'appModals', 'rendererRestore'] };
      if (method === 'resolveApp') return { app: { id: bundleId, name: app, pid,
        processStart: window.processStart, path: '/Applications/Safari.app', running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return reply(params, { window, readId: ++readId, truncated: false, text: tree });
      if (method === 'localTool') {
        assert.equal(params.args[0], 'select-window.js');
        return { ok: true, target: { app, appId: bundleId, title, windowNumber: Number(windowId) },
          identity: { pid, processStart: window.processStart, windowNumber: Number(windowId) } };
      }
      if (DRIVER_ACTION_METHODS.includes(method)) return { window, delivery: 'sent-verified' };
    },
  });
  const call = async (name, args) => (await f.call(name, args)).result;
  const js = code => call('js', { code });
  const acquired = await js(recorded.acquire);
  assert.equal(acquired.isError, false, plain(acquired));
  const reads = f.calls.length;
  return { ...recorded, js, compoundCall: () => call('js', recorded.compound),
    reads: () => f.calls.slice(reads).filter(row => row.method === 'getAXState').map(row => row.params),
    posts: () => f.calls.filter(row => DRIVER_ACTION_METHODS.includes(row.method)) };
}

function assertCurrentRead(result, { allowDiff = false } = {}) {
  const output = plain(result);
  assert.equal(result.isError, false, output);
  assert.match(output, /^waitFor -> 1 match after \d+ ms/m);
  assert.match(output, /^Window: "sleight benchmark [^\n]+App: Safari\.$/m);
  if (allowDiff)
    // gturns1: Glide adds the ending when the numbers the model holds are current.
    assert.match(output, /^sleight: no change since the last full tree you saw for this window(?:; the numbers you have for it are current)?\.$/m);
  else
    assert.match(output, /^\s*7 web area \(collapsed\) Description: Sleight Gate /m);
  assert.doesNotMatch(output, /DRIVER_PROTOCOL|restart-helper|js_reset/);
}

for (const slot of ['travel', 'p09']) {
  test(`recorded Safari ${slot} matched wait returns the explicit AX read with no input or helper reset`, options, async t => {
    const f = await runtime(t, slot);
    assertCurrentRead(await f.compoundCall());
    assert.equal(f.reads().length, 2, 'one poll and one current display read');
    assert.equal((await f.js('await app.getAXState({disableDiffing: true});')).isError, false);
    assert.deepEqual(f.posts(), []);
  });
}

test('a standalone match prints a current cell-end read without a pre-input tree', options, async t => {
  const f = await runtime(t, 'travel');
  assertCurrentRead(await f.js('await app.waitFor(null);'), { allowDiff: true });
  assert.equal(f.reads().length, 2);
  assert.deepEqual(f.posts(), []);
});

test('a match keeps the loading poll after earlier input in the same cell', options, async t => {
  const f = await runtime(t, 'travel', (params, result) => params.read === 'full'
    ? { ...result, text: result.text.replace(/^(\t+9) text[^\n]*$/m, '$1 progress indicator 50%') } : result);
  const result = await f.js('await app.pressKey("Tab"); await app.waitFor(null); await app.getAXState({disableDiffing: true});');
  assertCurrentRead(result);
  assert.deepEqual(f.posts().map(row => row.method), ['pressKey']);
  assert.doesNotMatch(plain(result), /progress indicator 50%/);
  assert.equal(f.reads().filter(params => params.read === 'full').length, 1);
  assert.equal(f.reads().at(-1).read, undefined, 'one more read sees the loading row clear');
});

test('malformed display receipt after a match reports its field, expires the handle and sends no input', options, async t => {
  let reads = 0;
  // Acquire and poll successfully; the next read has malformed private text.
  const f = await runtime(t, 'p09', (_, result) => ++reads === 3
    ? { ...result, text: { value: 'PRIVATE_VALUE', title: 'PRIVATE_TITLE', path: 'PRIVATE_PATH' } } : result);
  const result = await f.compoundCall();
  const output = plain(result);
  assert.equal(result.isError, true, output);
  assert.match(output, /^waitFor -> 1 match after \d+ ms/m);
  assert.match(output, /DRIVER_PROTOCOL[^\n]*step=read-text[^\n]*js_reset/);
  assert.doesNotMatch(output, /PRIVATE_|^Window: /m);
  assert.equal(f.reads().length, 2, 'do not try another read after a malformed receipt');
  assert.match(plain(await f.js('await app.pressKey("Tab");')), /APP_HANDLE_EXPIRED/);
  assert.deepEqual(f.posts(), []);
});
