// GIV1C: which element an intent verb acts on (GCK1 2.1, giv1b row; sleight-arch's binding rule, 2026-11-22). The
// caller's number, selector or handle goes through C1's resolve and becomes a handle on the parent's newest read, or a
// refusal. Every verb input names a parent handle, and the parent rebinds it read to read with the identity match an
// input runs. find and waitFor return handles. No worker tag (verb, postRead, emitsText) enters the decision. The first
// half runs the parent's read state; the second runs the real runtime, relay and worker over an in-memory driver.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compareMacElement, createMacReadState, fillReadbackEligible } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { fieldClass, actionOutcome } from '../plugins/sleight/lib/action-outcomes.mjs';
import { literalNumbers } from '../plugins/sleight/lib/relay.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';

const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
  app: 'Editor', title: 'Form', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 800, height: 600 } };
const tree = rows => 'Window: "Form", App: Editor.\n0 standard window Form\n' + rows.map((row, i) => `\t${i + 1} ${row}`).join('\n');
// The tree the model was shown, then the verb's read after its write inserted a message above Email.
const shown = tree(['text field (settable) Name', 'text field (settable) Email', 'checkbox Remember me']);
const verbTree = tree(['text field (settable) Name', 'text Name is too short', 'text field (settable) Email', 'checkbox Remember me']);
const finderTree = readFileSync(new URL('./fixtures/gtf15-finder-tree.txt', import.meta.url), 'utf8');
const [prefilled, falseDone, selectedPrefilled] = readFileSync(new URL('./fixtures/gtf15d-finder-tree.txt', import.meta.url), 'utf8')
  .trimEnd().split(/^--- result \d+ ---\n/m).slice(1);
const replayTree = text => finderTree
  .replace(/^\t\t93 split group[\s\S]*?(?=^\t117 toolbar)/m, text.match(/^\t\t93 split group[\s\S]*?(?=^The focused UI element)/m)[0])
  .replace(/^The focused UI element is .*$/m, text.match(/^The focused UI element is .*$/m)[0])
  .replace(/^Window: .*App: Finder\./, 'Window: "Form", App: Editor.')
  .replace(/^0 standard window [^,]+/m, '0 standard window Form');
// Selection changes from the 09:07Z Finder trace, replayed on the existing Finder fixture.
const selectedFinderTree = text => text
  .replace('96 row (selectable)', '96 row (selected)')
  .replace(/^(\t+(?:97|100|102|104) cell) \(focused\)/gm, '$1 (focused, selected)')
  .replace('99 text field (settable)', '99 text field (selected, settable)')
  .replace('116 text Value: 1 item,', '116 text Value: 1 of 1 selected,')
  .replace('The focused UI element is 104 cell (focused)', 'The focused UI element is 104 cell (focused, selected)');
const [beforeSelection, afterSelection] = readFileSync(new URL('./fixtures/gtf15i-finder-selection.txt', import.meta.url), 'utf8')
  .trimEnd().split(/^--- transcript line .* ---\n/m).slice(1);
function applySelectionExcerpt(text, excerpt) {
  const key = line => /^\t*(\d+) /.exec(line)?.[1] ?? (line.startsWith('The focused UI element is ') ? 'focus' : undefined);
  const replacements = new Map(excerpt.trimEnd().split('\n').map(line => [key(line), line]));
  return text.split('\n').map(line => replacements.get(key(line)) ?? line).join('\n');
}
const recordedBeforeSelection = applySelectionExcerpt(finderTree, beforeSelection)
  .replace(/^Window: .*App: Finder\./, 'Window: "Form", App: Editor.')
  .replace(/^0 standard window [^,]+/m, '0 standard window Form');
const recordedAfterSelection = applySelectionExcerpt(recordedBeforeSelection, afterSelection);
const params = (readId, target) => ({ ...window, readId, args: [target] });
const at = readId => ({ windowId: window.windowId, processStart: window.processStart, readId });
const addressed = (text, ids) => ({ text, [Symbol.for('sleight.rowKeys')]: () => [
  ids ?? [...text.matchAll(/^\t*\d+ /gm)].map((_,i) => i+1)
] });
const observe = (state, readId, value, ids) => state.read({ window, readId, ...addressed(value, ids), truncated: false });
const deliver = (state, snapshot) => {
  state.prepareDisplay([{ type: 'text', text: snapshot.text }], [snapshot], { projections: new Map([[snapshot, snapshot.text]]) }).commit();
};
const isHandle = value => typeof value?.handle === 'string' && /^h[0-9a-f]{32}$/.test(value.handle);
function shownState(text = shown) {
  const state = createMacReadState();
  deliver(state, observe(state, 1, text));
  return state;
}

test('GIV1C a secure target refuses SECURE_FIELD before any input, by role, name or bullets', () => {
  const state = shownState(tree(['text field (settable) Name', 'secure text field <redacted>', 'text field (settable) Password',
    'text field (settable) Email, Value: ••••••']));
  for (const target of [2, 3, 4]) assert.throws(() => state.resolveRef('setValue', params(1, target), 'cell'), { code: 'SECURE_FIELD', delivery: 'not-sent', parentSafety: true });
  assert.equal(state.resolveRef('setValue', params(1, 1), 'cell').secure, false);
  assert.equal(state.handlesFor(at(1), [1])[0].secure, false);
  assert.equal(state.handlesFor(at(1), [2])[0], null, 'no secure handle');
});

test('GIV1C handlesFor names rows of the newest read only, and its handles bind exactly there (B4)', () => {
  const state = shownState();
  observe(state, 2, verbTree, [1,2,5,3,4]);
  const [message, email, missing] = state.handlesFor(at(2), [4, 2, 99]);
  assert.equal(missing, null);
  assert.deepEqual([message.row, email.row], [4, 2]);
  // The model was never shown the message row, yet its handle names exactly that element.
  assert.deepEqual(assertCurrent(state, 'click', params(2, { handle: message.handle }), 'cell').targets, [2]);
  assert.throws(() => state.handlesFor(at(2), Array.from({ length: 257 }, () => 1)), { code: 'INVALID_PARAMS' });
});

test('GIV1C handlesFor omits a secure field in the latest read', () => {
  const state = shownState(tree(['text field (settable) Name', 'button Delete account']));
  // Unchanged since it was shown: the shown record names the same element.
  assert.ok(isHandle(state.handlesFor(at(1), [2])[0]));
  // A new read where a consequential button and a secure field appear that the model was never shown.
  observe(state, 2, tree(['text field (settable) Name', 'button Delete account', 'button Pay $50', 'secure text field <redacted>']));
  const [name, del, pay, secret] = state.handlesFor(at(2), [1, 2, 3, 4]);
  assert.ok(isHandle(name));
  assert.ok(isHandle(del)); assert.ok(isHandle(pay)); assert.equal(secret, null);
});

test('GIV1C the parent classes rows with the one detector module (action-outcomes.mjs)', () => {
  for (const [body, secure, sensitive] of [['secure text field <redacted>', true, false], ['text field (settable) Password', true, false],
    ['text field (settable) Email, Value: ••••••', true, false], ['text field (protected) Name', true, false],
    ['text field (settable) Reference code', false, true], ['text field (settable) Verification code', true, true],
    ['text field (settable) Card number', false, true], ['text field (settable) Date of birth', false, true],
    ['combo box (collapsed, settable) Description: Search with Google or enter address', false, false]]) {
    const field = fieldClass(body);
    assert.equal(field.secure, secure, body); assert.equal(field.sensitive, sensitive, body);
  }
  assert.equal(typeof actionOutcome([], undefined, undefined), 'object', 'actionOutcome keeps its ordinary result without a probe');
});

test('GIV1C the relay counts verb targets as literal element numbers', () => {
  assert.deepEqual(literalNumbers('await app.fill(44, "x"); await app.choose(61, "Japan"); await app.click(3);'), [44, 61, 3]);
});

const safariFills = JSON.parse(readFileSync(new URL('./fixtures/gfl1-safari-fills.json', import.meta.url), 'utf8'));
const [{ field: recordedField, call: recordedCall }] = safariFills;
const reference = recordedField.trimStart().replace(/^\d+ /, '');
const fillReference = recordedCall.replace(/app\.fill\(\d+,/, 'app.fill(2,');
const recoveredWrite = { delivery: 'sent-verified', valueVerified: true, valueReadback: 'matched-after-unchanged' };

test('GFL1B readback eligibility withholds the marker for each ineligible row or read', async t => {
  const base = { body: reference, role: 'text field', parents: ['standard window Form'], index: 1, parentIndex: 0 };
  const eligible = (patch, truncated = false) => {
    const row = { ...base, ...patch };
    return fillReadbackEligible(row, [{ role: 'standard window' }, row], truncated);
  };
  for (const role of ['text field', 'search field', 'text entry area']) {
    assert.equal(eligible({ role, body: reference.replace(/^text field/, role) }), true, role);
  }
  // strip4 (D157): the consequential word list no longer withholds the readback retry.
  assert.equal(eligible({ parents: ['standard window Form', 'group Delete account'] }), true, 'consequential ancestor');
  for (const [name, patch, truncated] of [
    ['secure masked value', { body: reference + ', Value: ••••••' }],
    ['truncated read', {}, true],
    ['incomplete row', { incomplete: true }],
    ['role outside the readback list', { body: reference.replace(/^text field/, 'combo box'), role: 'combo box' }],
  ]) await t.test(name, () => assert.equal(eligible(patch, truncated), false));
});

// An intercepted worker frame can vary one release field at a time even when
// today's runtime dispatch would reject that frame before returning a reply.
async function parentFixture(t) {
  const child = new EventEmitter();
  const sent = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.connected = true;
  child.send = message => sent.emit(message.type, message);
  child.kill = () => { child.connected = false; child.emit('close'); };
  const dispatched = [];
  const handle = 'h' + 'a'.repeat(32);
  const repl = createMacReplClient({ platform: 'darwin', selectNode: () => ({ flags: new Set(['--permission', '--allow-net']) }),
    spawn: () => child, environment: () => ({}), fullDocumentation: false,
    driver: { async restart() {}, async close() {} },
    async dispatch(method, params, context) {
      dispatched.push({ method, params, fillWrite: context.fillWrite });
      if (method === 'verbQuery') return params.kind === 'resolve' ? { handle, row: 2 } : { modal: null };
      return params.args[0]?.handle === handle ? recoveredWrite : { delivery: 'sent-verified' };
    },
  });
  t.after(() => repl.close());
  const started = once(sent, 'evaluate');
  const result = repl.execute({ code: 'void 0;', timeout_ms: 5000 });
  const [{ id: cell }] = await Promise.race([started, result.then(value => assert.fail(plain(value)))]);
  let id = 0;
  const send = async (method, params, verb = 'fill', verbId = 1) => {
    const answer = once(sent, 'driver-result');
    child.emit('message', { type: 'driver', cell, id: ++id, method, params, verb, verbId });
    return (await Promise.race([answer, result.then(value => assert.fail(plain(value)))]))[0];
  };
  const invoke = async verb => {
    await send('verbQuery', { ...at(1), kind: 'resolve' }, verb);
    return send('setValue', { ...at(2), args: [{ handle }, 'first'] }, verb);
  };
  const finish = () => {
    child.emit('message', { type: 'result', id: cell, result: { content: [] } });
    return result;
  };
  return { send, invoke, finish, dispatched };
}

test('GFL1B a parent-issued open handle does not make its setValue a fill write', async t => {
  const p = await parentFixture(t);
  assert.ok((await p.invoke('open')).result);
  assert.equal(p.dispatched.find(({ method }) => method === 'setValue').fillWrite, false);
  await p.finish();
});

// The real runtime: the in-memory driver records which native row each input reached.
// appModals answers as DriverTree.swift appModals does ({ modal, windows }); a function answers per call, and
// supports: false is a helper that doesn't advertise the method. resolveApp with a { windowId } selector answers that
// one window only (DriverInventory.swift resolve, the `Set(object.keys) == ["windowId"]` branch).
async function fixture(t, { insertAfterWrite = false, person = false, start = shown, appModals = { modal: null, windows: 1 },
  supports, ignoreSetValue = false, rowFill = false, rowFillRefusal = false, rowDialogDelivery, rowDialogClause,
  focusedWindow, rowWindowFacts, afterRowClick, valueReceipt, applyValue = true, targetWindow = window,
  mutant = process.env.GTF15F_LEDGER_MUTANT } = {}) {
  const window = targetWindow;
  const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
  const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
  const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
  let readId = 0, current = start, id = 0, buffer = '', personActive = false;
  const calls = [], pending = new Map();
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    ...supports === undefined ? {} : { supports: method => method !== 'appModals' || supports },
    async request(method, params) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [{ ...window, windowSubrole: 'AXStandardWindow' }] };
      if (method === 'appModals') {
        assert.deepEqual(Object.keys(params).sort(), ['processStart', 'windowId']);
        const answer = typeof appModals === 'function' ? appModals() : appModals;
        if (answer instanceof Error) throw answer;
        return answer;
      }
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') {
        const targetActive = personActive;
        personActive = false;
        return { token: 'fixture', personTookOver: false, targetActive };
      }
      if (method === 'getAXState') {
        const text = typeof current === 'function' ? current() : current;
        // Explicit object lifetimes for the insertion, move and rebuild scenarios.
        const ids = text === verbTree ? [1,2,5,3,4] : text.includes('ID: public') ?
          (text.endsWith('ID: internal') && text.split('ID: internal').length === 2 ? [1,2,4,3] : [1,2,4,5,6]) :
          text.includes('text Ready') && text.includes('ID: editor-1') ? [1,2,6,7,8] : undefined;
        return { window, ...addressed(text, ids), readId: ++readId, truncated: false };
      }
      if (method === 'ping') return { build: 'a'.repeat(64) };
      if (rowFill && method === 'pressKey') {
        assert.deepEqual(params.args, ['Return']);
        return { window, delivery: 'sent-unverified', keysDelivered: 1 };
      }
      assert.ok(['setValue', 'click', 'typeText', 'selectText'].includes(method), method);
      if (rowFill && method === 'click') {
        assert.equal(params.args[0], 96);
        current = afterRowClick ?? (rowFillRefusal ? replayTree(selectedPrefilled) : selectedFinderTree(current));
        return { window, delivery: 'sent-verified' };
      }
      if (rowFill && method === 'setValue') {
        if (params.rowFill !== true) return { window, delivery: 'not-sent' };
        if (rowDialogDelivery) throw Object.assign(Error('KEY_FOCUS_UNAVAILABLE step=row-app-dialog'), {
          code: 'KEY_FOCUS_UNAVAILABLE', dialogWindow: 'AXWindow/none/modal-missing/untitled', d21: rowDialogClause,
          focusedWindow, rowWindowFacts, delivery: rowDialogDelivery,
          retry: rowDialogDelivery === 'not-sent' ? 'safe' : 'read-first',
        });
        if (rowFillRefusal) throw Object.assign(Error('KEY_FOCUS_UNAVAILABLE step=row-backing-unconfirmed'), {
          code: 'KEY_FOCUS_UNAVAILABLE', focusStep: 'row-backing-unconfirmed', delivery: 'not-sent', retry: 'safe',
        });
        current = current.replaceAll('alpha.txt', 'renamed.txt');
        return { window, delivery: 'sent-verified', valueVerified: true, valueReadback: 'matched' };
      }
      // A page that ignores AX writes: a click focuses the field and typed text lands in it.
      const focused = /^The focused UI element is (\d+) /m.exec(current)?.[1];
      if (ignoreSetValue && method === 'click') {
        const lines = current.split('\n').filter(line => !line.startsWith('The focused UI element is '));
        const row = lines.findIndex(line => line.startsWith(`\t${params.args[0]} text field (settable)`));
        if (row >= 0) {
          lines[row] = lines[row].replace('text field (settable)', 'text field (focused, settable)');
          lines.push('The focused UI element is ' + lines[row].trim());
        }
        current = lines.join('\n');
        return { window, delivery: 'sent-verified' };
      }
      if (ignoreSetValue && method === 'typeText' && focused) {
        current = current.split('\n').map(line => line.trim().startsWith(focused + ' text field (focused, settable)') || line.startsWith('The focused UI element is ' + focused + ' ')
          ? line + ', Value: ' + params.args[0] : line).join('\n');
        return { window, delivery: 'sent-verified' };
      }
      if (method === 'setValue') {
        const receipt = valueReceipt?.(params);
        if (ignoreSetValue) return { window, delivery: 'sent-verified' };
        if (insertAfterWrite && params.args[0] === 1) current = current === shown ? verbTree : current;
        const lines = current.split('\n'), row = lines.findIndex(line => line.startsWith(`\t${params.args[0]} `));
        if (applyValue && row >= 0 && !/Value: /.test(lines[row])) lines[row] += ', Value: ' + params.args[1];
        current = lines.join('\n');
        if (receipt) return { window, ...receipt };
      }
      return { window, delivery: 'sent-verified' };
    } };
  const workerOptions = { environment: () => ({}) };
  if (['row-fill-catch', 'skip-file-name-rename'].includes(mutant)) {
    const preload = new URL('./fixtures/gtf15f-ledger-mutants.mjs', import.meta.url);
    workerOptions.environment = () => ({ GTF15F_LEDGER_MUTANT: mutant });
    workerOptions.spawn = (file, args, options) => fork(file, args, { ...options, execArgv: [
      ...options.execArgv, `--allow-fs-read=${fileURLToPath(preload)}`, `--import=${preload.href}`,
    ] });
  }
  const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: workerOptions,
  });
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
  const js = (code, timeout_ms) => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code, ...timeout_ms ? { timeout_ms } : {} } } }) + '\n');
  });
  const acquired = await js(`let app = await cua.getApp("${window.app}");`);
  assert.equal(acquired.isError, false, plain(acquired));
  if (person) personActive = true;
  return { js, calls, runtime, setCurrent: value => { current = value; } };
}
const plain = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const inputs = calls => calls.filter(row => ['setValue', 'click', 'typeText', 'selectText'].includes(row.method))
  .map(row => [row.method, row.params.args[0]]);
test('Finder selection gains on the acted row preserve identity and still check the filename and backing URL', () => {
  const selected = selectedFinderTree(finderTree);
  const acted = { acted: [96] };
  assert.equal(compareMacElement(finderTree, selected, 96, acted).to, 96);
  assert.equal(compareMacElement(finderTree, selected, 96).to, undefined);
  const replaced = selected.replace('/alpha.txt, Secondary Actions:', '/other.txt, Secondary Actions:');
  assert.notEqual(replaced, selected);
  assert.equal(compareMacElement(finderTree, replaced, 96, acted).to, undefined);
  const changed = selected.replace('Value: alpha.txt, URL:', 'Value: other.txt, URL:');
  assert.notEqual(changed, selected);
  assert.equal(compareMacElement(finderTree, changed, 96, acted).to, undefined);
});

test('GTF15j recorded selection preserves row identity with the file name marker', () => {
  const match = compareMacElement(recordedBeforeSelection, recordedAfterSelection, 96, { acted: [96] });
  assert.equal(match.to, 96, JSON.stringify(match));
  const withDifferentFocus = recordedAfterSelection.replace('97 cell (focused, selected)', '97 cell (selected)')
    .replace('99 text field (selected, settable, file name)', '99 text field (focused, selected, settable, file name)')
    .replace(/^The focused UI element is .*$/m, 'The focused UI element is 99 text field (focused, selected, settable, file name)');
  assert.equal(compareMacElement(recordedBeforeSelection, withDifferentFocus, 96, { acted: [96] }).to, 96);
});


test('GTF15j fill reaches the native row rename after the recorded selection', { skip: replWorkerSkip }, async t => {
  const hint = text => text.replace('settable, file name)', 'file name, use app.fill on row 96 with the new name)');
  const f = await fixture(t, { start: hint(recordedBeforeSelection), rowFill: true,
    afterRowClick: hint(recordedAfterSelection) });
  const filled = await f.js('await app.fill(96, "renamed.txt");');
  assert.equal(filled.isError, false, plain(filled));
  assert.match(plain(filled), /fill 96 -> typed and sent Return/);
  assert.deepEqual(inputs(f.calls), [['setValue', 96]]);
  assert.equal(f.calls.find(call => call.method === 'setValue').params.rowFill, true);
});

test('GTF15j setValue sends to an ordinary field in the same outline row', { skip: replWorkerSkip }, async t => {
  const start = recordedBeforeSelection.replace(/^(\t+99 text field) .*$/m, '$1 (settable) Notes');
  const f = await fixture(t, { start });
  const result = await f.js('await app.setValue(99, "replacement");');
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(inputs(f.calls), [['setValue', 99]]);
});

test('GTF15 the parent admits fill on the acted outline row through the native row path', { skip: replWorkerSkip }, async t => {
  const recorded = finderTree
    .replace(/^Window: .*App: Finder\./, 'Window: "Form", App: Editor.')
    .replace(/^0 standard window [^,]+/m, '0 standard window Form');
  const f = await fixture(t, { start: recorded, rowFill: true });
  const plainWrite = await f.js('await app.setValue(96, "renamed.txt");');
  assert.doesNotMatch(plain(plainWrite), /sent, verified/);
  const filled = await f.js('await app.fill(96, "renamed.txt");');
  assert.equal(filled.isError, false, plain(filled));
  assert.match(plain(filled), /fill 96 -> typed and sent Return/);
  assert.equal(f.calls.filter(call => call.method === 'pressKey').length, 1);
  assert.deepEqual(inputs(f.calls), [['setValue', 96], ['setValue', 96]]);
  assert.deepEqual(f.calls.filter(call => call.method === 'setValue').map(call => call.params.rowFill), [undefined, true]);
});

for (const laterError of [false, true]) {
  test(`GTF15d a refused rename never reports done after selection (later cell error: ${laterError})`, { skip: replWorkerSkip }, async t => {
    const [before, during, after] = [prefilled, falseDone, selectedPrefilled].map(text =>
      text.split('\n').find(line => /^\s+99 text field/.test(line)));
    assert.equal(during, before);
    assert.match(before, /Value: renamed\.txt, URL: file:\/\/\/.*\/alpha\.txt,/);
    assert.ok(falseDone.split('\n').includes('+ ' + after));
    const f = await fixture(t, { start: replayTree(prefilled), rowFill: true, rowFillRefusal: true });
    const filled = await f.js('const result = await app.fill(96, "renamed.txt"); nodeRepl.write(result.done);' +
      (laterError ? ' throw Error("later cell error");' : ''));
    const output = plain(filled);
    assert.doesNotMatch(output, /fill 96 -> done\b/, output);
    assert.match(output, /KEY_FOCUS_UNAVAILABLE/);
    assert.equal(filled.isError, true, output);
    assert.deepEqual(inputs(f.calls), [['setValue', 96]]);
    assert.equal(f.calls.find(call => call.method === 'setValue').params.rowFill, true);
  });
}

for (const delivery of ['not-sent', 'unknown']) {
  test(`GTF15e fill never reports done when a dialog holds row input that is ${delivery}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { start: replayTree(prefilled), rowFill: true, rowDialogDelivery: delivery });
    const filled = await f.js('await app.fill(96, "renamed.txt");');
    const output = plain(filled);
    assert.match(output, /KEY_FOCUS_UNAVAILABLE/, output);
    assert.doesNotMatch(output, /fill 96 -> done\b/);
    assert.equal(filled.isError, true, output);
    assert.deepEqual(inputs(f.calls), [['setValue', 96]]);
  });
}

test('GIV1C real runtime: successive fills send each requested number', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { insertAfterWrite: true });
  const result = await f.js('await app.fill(1, "a"); await app.fill(2, "b");');
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(inputs(f.calls), [['setValue', 1], ['setValue', 2]]);
});


test('GIV1C real runtime: waitFor returns a handle for a row only its read has, and a click on it reaches that row', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { insertAfterWrite: true });
  const result = await f.js('await app.fill(1, "a"); const [note] = await app.waitFor("too short", 1000);' +
    ' nodeRepl.write("keys=" + Object.keys(note).join()); await app.click(note);');
  assert.match(plain(result), /keys=handle/);
  assert.match(plain(result), /waitFor -> 1 match after \d+ ms \("text Name is too short"\)/);
  assert.deepEqual(inputs(f.calls), [['setValue', 1], ['click', 2]]);
});

const internal = 'text field (settable) Internal note, ID: internal';
const comment = 'text field (settable) Public comment, ID: public';
for (const [change, fields] of [['moved', [comment, internal]], ['gone', [comment]], ['duplicated', [comment, internal, internal]]]) {
  test('find by ID then fill after the field has ' + change, { skip: replWorkerSkip }, async t => {
    const first = 'text field (settable) Category';
    const f = await fixture(t, { start: tree([first, internal]), valueReceipt(params) {
      if (params.args[0] === 1) f.setCurrent(tree([first, ...fields]));
    } });
    const result = await f.js('const note = await app.find({id:"internal"}); await app.fill(1,"other"); ' +
      'await app.waitFor({id:"public"},0); await app.fill(note,"draft");');
    const moved = change === 'moved';
    assert.deepEqual(inputs(f.calls), [['setValue', 1], ...moved ? [['setValue', 3]] : []], plain(result));
    assert.match(plain(result), moved ? /fill 2 -> sent/ : /find .*again/i);
  });
}

test('a handle follows its address through rebind and click, numbers keep their meaning', () => {
  const state = shownState(tree([internal]));
  const [ref] = state.handlesFor(at(1), [1]);
  observe(state, 2, tree([comment, internal]), [1,3,2]);
  assert.equal(state.rebind(ref.handle, at(2)).row, 1);
  assert.deepEqual(assertCurrent(state, 'click', params(2, { handle: ref.handle })).targets, [2]);
  assert.deepEqual(assertCurrent(state, 'setValue', params(2, 1)).targets, [2]);
  observe(state, 3, tree([comment]), [1,3]);
  assert.equal(state.rebind(ref.handle, at(3)), null);
});

test('a rebuilt field cannot acquire a handle when IDs swap', { skip: replWorkerSkip }, async t => {
  const before = tree(['text Form', 'text Contact', 'text field (settable) Internal note, ID: editor-0',
    'text field (settable) Public comment, ID: editor-1']);
  const after = tree(['text Form', 'text Ready', 'text field (settable) Internal note, ID: editor-1',
    'text field (settable) Public comment, ID: editor-0']);
  const f = await fixture(t, { start: before });
  f.setCurrent(() => { f.setCurrent(after); return before; });
  const reply = await f.js('const n = await app.find({label:"Internal note"}); await app.waitFor({label:"Ready"}); await app.fill(n,"draft");');
  assert.deepEqual(inputs(f.calls), [], plain(reply));
  assert.match(plain(reply), /find .*again/i);
});

test('a unique ID cannot take a handle across a change of page', () => {
  const page = (title, role, name) => 'Window: "' + title + '", App: Editor.\n0 standard window ' + title +
    '\n\t1 web area URL: https://example.org/' + title + '\n\t\t2 ' + role + ' Description: ' + name + ', ID: editor-0';
  const state = shownState(page('Form', 'text field', 'Note'));
  const reload = (readId, role, label) => state.read({ window: { ...window, title: 'Next' }, readId,
    text: page('Next', role, label), truncated: false });
  const [ref] = state.handlesFor(at(1), [2]);
  reload(2, 'text field', 'Note');
  assert.equal(state.rebind(ref.handle, at(2)), null);
  reload(3, 'text field', 'Comment');
  assert.equal(state.rebind(ref.handle, at(3)), null);
  reload(4, 'combo box', 'Note');
  assert.throws(() => assertCurrent(state, 'click', params(4, { handle: ref.handle })), /find .*again/i);
});

test('a handle issued to one of two identical fields cannot name a unique replacement', () => {
  const state = shownState(tree([internal, internal]));
  const [ref] = state.handlesFor(at(1), [1]);
  observe(state, 2, tree([comment, internal]), [1,4,5]);
  assert.equal(state.rebind(ref.handle, at(2)), null);
  assert.throws(() => assertCurrent(state, 'click', params(2, { handle: ref.handle })), { code: 'STALE_ELEMENT' });
});

test('GIV1C real runtime: fill sends once without a focus-type fallback', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { ignoreSetValue: true });
  const result = await f.js('await app.fill(2, "b@example.com");');
  assert.match(plain(result), /fill 2 -> sent/);
  assert.deepEqual(inputs(f.calls), [['setValue', 2]]);
});


test('GFL1 real runtime: a second field still receives its write', { skip: replWorkerSkip }, async t => {
  const start = tree(['text field (settable) Next field', reference]);
  const f = await fixture(t, { start, valueReceipt: params => ({
    delivery: 'sent-verified', valueVerified: true, valueReadback: params.fillReadback ? 'matched-after-unchanged' : 'matched',
  }) });
  const result = await f.js('const next = await app.find({ label: "Next field" }); ' +
    fillReference + ' await app.fill(next, "next"); nodeRepl.write("batch-end");');
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /batch-end/);
  assert.deepEqual(inputs(f.calls), [['setValue', 2], ['setValue', 1]]);
  await f.js('await app.getAXState();');
  const raw = await f.js('await app.setValue(1, "other");');
  assert.equal(raw.isError, false, plain(raw));
  assert.equal(f.calls.filter(({ method }) => method === 'setValue').at(-1).params.fillReadback, undefined);
});

test('GIV1C real runtime: fill on a secure field refuses SECURE_FIELD with no input', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { start: tree(['text field (settable) Name', 'secure text field <redacted>']) });
  const result = await f.js('await app.fill(2, "hunter22");');
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /SECURE_FIELD/);
  assert.deepEqual(inputs(f.calls), []);
});

test('GIV1E Neon 10: a paused session answers no verb query and asks the helper nothing', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  const pause = Object.assign(Error('sleight: paused for the person'), { code: 'PERSON_PAUSED', parentSafety: true, delivery: 'not-sent', retry: 'read-first' });
  f.runtime.safety.setPolicy({ checkPause() { throw pause; }, beforeAction: ({ args }) => ({ args }) });
  const before = f.calls.length;
  const result = await f.js('await app.fill(1, "a");');
  assert.equal(result.isError, true, plain(result));
  // On 3dc126985 the queries ran and the envelope query asked the helper (resolveApp) while paused.
  assert.deepEqual(f.calls.slice(before).map(call => call.method).filter(method => !['ping', 'inputGateState', 'personState'].includes(method)), []);
});

test('GIV1C real runtime: a sheet on another document window does not stop fill (D7b)', { skip: replWorkerSkip }, async t => {
  // The helper skips AXSheet rows and floating panels; its answer for this layout is no modal.
  const f = await fixture(t, { appModals: { modal: null, windows: 2 } });
  const result = await f.js('await app.fill(1, "a");');
  assert.match(plain(result), /fill 1 -> sent/);
  assert.deepEqual(inputs(f.calls), [['setValue', 1]]);
});

test('GIV1C real runtime: person input pauses the next fill until quiet', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { person: true });
  const start = f.calls.length;
  const result = await f.js('await app.fill(1, "a");');
  assert.equal(result.isError, false, plain(result));
  const calls = f.calls.slice(start);
  assert.ok(calls.slice(0, calls.findIndex(c => c.method === 'setValue')).filter(c => c.method === 'personState').length >= 2);
  assert.deepEqual(inputs(f.calls), [['setValue', 1]]);
});

test('GIV1C real runtime: a cancelled waitFor releases the handle', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  const cancelled = await f.js('await app.waitFor("never shown", 30000);', 600);
  assert.match(plain(cancelled), /REPL_TIMEOUT/);
  const next = await f.js('await app.getAXState();');
  assert.doesNotMatch(plain(next), /REPL_BUSY/);
  assert.equal(next.isError, false, plain(next));
});
