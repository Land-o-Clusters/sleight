import { assertCurrent } from './fixtures/legacy-read.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { spawnSync } from 'node:child_process';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';

// Numbers bind through C1 (mac-driver/diff.mjs), end to end through the relay, runtime and worker. D157 resolves
// targets on the latest map even if the display differs. Tree rows copy recorded shapes: the field row and the "The
// focused UI element is" line are from canary gint26-run1 safari-haiku-form-travel-G-r1.

// Each broken variant runs this file in its own process with GCC1_MUTANT=<name>, and must fail. They cover numeric
// targets, turn boundaries, displayed records and ambiguous labels.
const mutations = {
  evidence: ['mac-driver/diff.mjs', 'to = offsetOf(current, ref);', 'to = offsetOf(current, ref + 1);'],
  noShown: ['mac-driver/diff.mjs', 'if (!record || thisTurn && record.turn !== turn) return undefined;', 'if (!record) return undefined;'],
  promote: ['mac-driver/diff.mjs', '    finishCell(cell) {',
    '    finishCell(cell) { for (const entry of windows.values()) { const last = observations.get(entry.snapshot); if (last.pickerCell === cell) entry.delivered = last; }'],
  conflict: ['mac-driver/diff.mjs', "if (candidates.length !== 1) fail('ELEMENT_NOT_FOUND');", "if (!candidates.length) fail('ELEMENT_NOT_FOUND');"],
};
let hook;
if (process.env.GCC1_MUTANT) {
  assert.ok(Object.hasOwn(mutations, process.env.GCC1_MUTANT), 'known broken variant');
  const [file, before, after] = mutations[process.env.GCC1_MUTANT];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== target) return result;
    assert.ok(String(result.source).includes(before), 'mutation anchor');
    return { ...result, source: String(result.source).replace(before, after) };
  } });
}
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { darwinEnvironment } = await import('../plugins/sleight/lib/platform/paths.mjs');
hook?.deregister();

const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 800, height: 600 } };
const field = (value, focused, name = 'smart search field') =>
  `\t1 text field (${focused ? 'focused, ' : ''}settable) Description: ${name}, Value: ${value}, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD`;
const focusLine = (value, focused, name) => focused
  ? `The focused UI element is ${field(value, true, name).trim()}` : 'The focused UI element is 0 standard window (focused) Draft';
const tree = ({ value = 'start', focused = false, saved = false, shifted = false, name, extra = [] } = {}) => [
  'Window: "Draft", App: Editor.', '0 standard window (focused) Draft', field(value, focused, name),
  ...shifted ? ['\t2 button Help'] : [], `\t${shifted ? 3 : 2} button Save`, `\t${shifted ? 4 : 3} button Cancel`,
  ...saved ? [`\t${shifted ? 5 : 4} text Saved`] : [], ...extra, focusLine(value, focused, name)].join('\n');
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const view = text => ({text, [Symbol.for('sleight.rowKeys')]: () => [
  [...text.matchAll(/^\t*(\d+) (.*)$/gm)].map(([,n,body]) =>
    body === 'button Help' ? 100 : body === 'button Save' ? 3 : body === 'button Cancel' ? 4 : +n+1)
]});
const SETTLE = { busyElements: 0, capMs: 5000, currentBusyElements: 0, digestComplete: true, elapsedMs: 120, observer: true,
  quietBasis: 'digest', reason: 'quiet', settled: true };

async function fixture(t, { refuse = {}, shift = false, shiftAt = 2, settle = SETTLE, lagTyping = false, busy = 0,
  extra = [], receipt = {} } = {}) {
  let readId = 0;
  const state = { value: 'start', focused: false, saved: false, busy: 0 };
  const current = () => tree({ ...state, shifted: shift && readId >= shiftAt,
    extra: [...extra, ...state.busy-- > 0 ? ['\t5 busy indicator'] : []] });
  const calls = [];
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      // gcell1: the person fields and window census the native driver always reports (DriverPerson.swift, appModals).
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false, touchEpoch: 7, strictMode: false };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState' && refuse.getAXState) throw Object.assign(Error('fixture refusal'), refuse.getAXState);
      if (method === 'getAXState') { readId++; return { window, ...view(current()), readId, truncated: false,
        ...Number.isFinite(params.settleCapMs) ? { settleMs: 120, nativeSettle: { ...settle, capMs: params.settleCapMs } } : {} }; }
      assert.ok(['typeText', 'pressKey', 'click'].includes(method), method);
      if (refuse[method]) throw Object.assign(Error('fixture refusal'), refuse[method]);
      if (method === 'click' && params.args[0] === 1) state.focused = true;
      if (method === 'click') state.busy = busy;
      if (method === 'typeText' && !lagTyping) state.value = params.args[0];
      if (method === 'pressKey' && params.args[0] === 'Return') state.saved = true;
      return { window, delivery: 'sent-unverified', retry: 'read-first', ...receipt };
    } };
  const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)), ...RUNTIME });
  return { ...await connect(t, runtime), calls, inputs: () => calls.filter(row => ['click', 'typeText', 'pressKey'].includes(row.method)) };
}
const RUNTIME = {
  lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
  approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
  ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
  permissions: { app() {}, page() {}, sitesLimited: () => false },
  replOptions: { environment: () => darwinEnvironment() },
};
async function connect(t, runtime) {
  let id = 0, buffer = '';
  const pending = new Map();
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const js = code => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  const acquired = await js('let app = await cua.getApp("Editor");');
  assert.equal(acquired.isError, false, text(acquired));
  return { js, acquired, runtime };
}

test('after click, typeText and Return the typed text shows only in its field, and the next cell acts without a read',
  { skip: replWorkerSkip }, async t => {
    const f = await fixture(t);
    const result = await f.js('await app.click(1); await app.typeText("47 Juniper Court"); await app.pressKey("Return");');
    assert.equal(result.isError, false, text(result));
    const out = text(result);
    assert.equal(out.match(/^Window: /gm)?.length, 1, out);
    assert.match(out, /Value: 47 Juniper Court/);
    assert.doesNotMatch(out.replaceAll('Value: 47 Juniper Court', ''), /47 Juniper Court/);
    const next = await f.js('await app.click(2);');
    assert.equal(next.isError, false, text(next));
    assert.doesNotMatch(text(next), /READ_FIRST_REQUIRED|TARGET_CHANGED|STALE_READ/);
    assert.deepEqual(f.inputs().map(row => row.method), ['click', 'typeText', 'pressKey', 'click']);
  });

// C1 (gcc1c's three BLOCKs). The model was shown Save 2, Cancel 3; the window then shifts
// to Help 2, Save 3, Cancel 4.
test('a same-cell read follows Cancel on the current map (getAXState and getApp)', { skip: replWorkerSkip }, async t => {
  for (const code of ['let s = await app.getAXState({ emit: false }); await app.click(3);',
    'let b = await cua.getApp({ windowId: "101" }, { emit: false }); await b.click(3);']) {
    const f = await fixture(t, { shift: true });
    const result = await f.js(code);
    assert.equal(result.isError, false, text(result));
    assert.deepEqual(f.inputs().map(row => row.params.args[0]), [4], code);
  }
});

test('an earlier display keeps Cancel 3 at native offset 4', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { shift: true });
  assert.equal((await f.js('let s = await app.getAXState({ emit: false }); void 0;')).isError, false);
  const result = await f.js('await app.click(3);');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.inputs().map(row => row.params.args[0]), [4]);
});

test('a turn end then an unseen read: the number refuses end to end', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { shift: true });
  await f.runtime.safety.endTurn();
  await f.js('let s = await app.getAXState({ emit: false }); void 0;');
  const result = await f.js('await app.click(3);');
  assert.equal(result.isError, true, text(result));
  assert.deepEqual(f.inputs(), []);
});

const binding = { windowId: window.windowId, processStart: window.processStart };
test('the latest map resolves numbers and unique labels independently of the displayed record', () => {
  const shown = () => {
    const reads = createMacReadState();
    const first = reads.read({ window, ...view(tree()), readId: 1 });
    reads.endCell([{ type: 'text', text: tree() }], [first]);
    return reads;
  };
  let reads = shown();
  reads.returnToCell(reads.read({ window, ...view(tree({ shifted: true })), readId: 2 }), 'cell-2', { read: true });
  reads.finishCell('cell-2');
  reads.read({ window, ...view(tree({ shifted: true })), readId: 3 });
  assert.equal(reads.deliveredTree(binding), tree());
  assert.deepEqual(assertCurrent(reads, 'click', { ...binding, readId: 3, args: [3] }, 'cell-3').targets, [4]);
  reads = shown();
  reads.endTurn();
  reads.read({ window, ...view(tree({ shifted: true })), readId: 2 });
  assert.deepEqual(assertCurrent(reads, 'click', { ...binding, readId: 2, args: [3] }, 'cell-2').targets, [4]);
  assert.throws(() => assertCurrent(reads, 'click', { ...binding, readId: 2, args: [5] }, 'cell-2'), { code: 'ELEMENT_NOT_FOUND' });
  reads = shown();
  const unseen = tree({ extra: ['\t4 button Delete'] });
  reads.returnToCell(reads.read({ window, text: unseen, readId: 2 }), 'cell-2', { read: true });
  reads.read({ window, text: unseen, readId: 3 });
  const remove = () => assertCurrent(reads, 'click', { ...binding, readId: 3, args: [{ label: 'Delete' }] }, 'cell-2');
  assert.deepEqual(remove().targets, [4]);
  reads.read({ window, text: tree({ extra: ['\t4 button Delete', '\t5 button Delete'] }), readId: 4 });
  assert.throws(remove, { code: 'ELEMENT_NOT_FOUND' });
});

test('a secure-field refusal never echoes the text', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { refuse: { typeText: { code: 'SECURE_FIELD', delivery: 'not-sent', retry: 'safe' } } });
  const result = await f.js('try { await app.typeText("hunter2"); } catch {}');
  const out = text(result);
  assert.match(out, /SECURE_FIELD/, out);
  assert.doesNotMatch(out, /hunter2/);
});

const lib = new URL('../plugins/sleight/lib/', import.meta.url);
function closure(entry) {
  const seen = new Set(), queue = [fileURLToPath(new URL(entry, lib))];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm))
      queue.push(resolvePath(dirname(file), match[1] ?? match[2]));
  }
  return [...seen];
}
// The worker runs under --permission and reads only lib/repl/ plus three files (repl/client.mjs
// replWorkerArguments). Its module graph must stay inside them, or the worker exits on its first cell.
test('the worker module graph stays inside the worker\'s read allowlist', () => {
  const allowed = ['/lib/repl/', '/lib/mac-driver/preserve.mjs', '/lib/mac-driver/engine-surface.mjs', '/vendor/meriyah/'];
  const outside = closure('repl/worker.mjs').filter(file => !allowed.some(part => file.includes(part)));
  assert.deepEqual(outside, []);
});

test('the result modules never reach launch.mjs and load as main modules', () => {
  for (const entry of ['repl/cell-contract.mjs', 'repl/cua.mjs', 'form-target-rules.mjs'])
    assert.ok(!closure(entry).some(file => file.endsWith('/lib/launch.mjs')), entry);
  for (const entry of ['repl/cell-contract.mjs', 'repl/cell-change.mjs', 'repl/action-ledger.mjs', 'repl/cua.mjs', 'repl/docs.mjs', 'runtime-api.mjs',
    'form-target-rules.mjs', 'platform/paths.mjs'].map(entry => new URL(entry, lib).href)) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(entry)});`],
      { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.doesNotMatch(result.stderr, /unsettled top-level await/, entry);
    assert.equal(result.status, 0, entry + '\n' + result.stderr);
  }
});

test('every broken variant has an exact source anchor', () => {
  for (const [file, anchor] of Object.values(mutations))
    assert.ok(readFileSync(new URL(file, lib), 'utf8').includes(anchor), file);
});
