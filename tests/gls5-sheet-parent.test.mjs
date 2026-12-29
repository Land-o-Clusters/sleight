import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// GLS5 F5 parent cases (section 2) through the real runtime, relay and worker
// against an inert driver that reports the helper's own-sheet record. D157 deleted
// the own-sheet gate (strip1a, strip1b), so its refusal cases, broken variants and
// property run are gone. The Open-panel continuation and the key-class table stay.
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { ownSheetKeyClass, parseKeyChord } = await import('../plugins/sleight/lib/mac-driver/keys.mjs');
const { keyClasses, textClasses } = await import('./fixtures/gls5-keys.mjs');

const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor', app: 'Editor', title: 'Untitled',
  identityVerified: true, identityCorroboration: 'window-number', onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 800, height: 600 } };
const base = ['0 standard window Untitled', '\t1 text entry area (settable) Body, ID: doc', '\t2 toolbar', '\t\t3 button Save, ID: toolbarSave'];
const panelRows = ['\t4 sheet Description: save, ID: save-panel', '\t\t5 text field (settable) Value: Untitled.txt, ID: saveAsNameTextField',
  '\t\t6 outline Description: files', '\t\t7 button New Folder', '\t\t8 button Cancel, ID: CancelButton', '\t\t9 button Save, ID: OKButton'];
// `panel` and `safe` are the helper's AX facts (chain[0]'s AXIdentifier, and
// the default being that panel's own OKButton), not the row text.
const localized = ['Ersetzen', 'Remplacer', 'Nicht sichern', 'Overwrite', 'Discard', 'Revert'];
const sheets = {
  panel: { rows: panelRows, chain: [4], defaultButton: 9, panel: 'save', safe: true },
  open: { rows: ['\t4 sheet Description: open, ID: open-panel', '\t\t5 search field (settable) Placeholder: Search, ID: search',
    '\t\t6 button Cancel, ID: CancelButton', '\t\t7 button Open, ID: OKButton'], chain: [4], defaultButton: 7, panel: 'open', safe: true },
  forged: { rows: ['\t4 sheet Rename, ID: save-panel', '\t\t5 text field (settable) Value: a.txt, ID: name', '\t\t6 button Overwrite, ID: OKButton'],
    chain: [4], defaultButton: 6 },
  ...Object.fromEntries(localized.map(label => [label, { rows: [...panelRows.slice(0, -1), `\t\t9 button ${label}, ID: AltButton`],
    chain: [4], defaultButton: 9, panel: 'save', safe: false }])),
  alert: { rows: ['\t4 sheet Save changes?', '\t\t5 text Do you want to save the changes you made?', '\t\t6 button Delete',
    '\t\t7 button Cancel, ID: cancel', '\t\t8 button Save'], chain: [4], defaultButton: 8 },
  dontSave: { rows: ['\t4 sheet', '\t\t5 text Do you want to keep this new document?', '\t\t6 button Don’t Save', '\t\t7 button Cancel',
    '\t\t8 button Save'], chain: [4], defaultButton: 8 },
  secure: { rows: [...panelRows, '\t\t10 secure text field <redacted>'], chain: [4], defaultButton: 9, panel: 'save', safe: true },
  pay: { rows: [...panelRows, '\t\t10 button Pay $5'], chain: [4], defaultButton: 9, panel: 'save', safe: true },
  web: { rows: [...panelRows, '\t\t10 web area Preview'], chain: [4], defaultButton: 9, panel: 'save', safe: true },
  nested: { rows: [...panelRows, '\t\t10 sheet', '\t\t\t11 text “n.txt” already exists. Do you want to replace it?', '\t\t\t12 button Cancel',
    '\t\t\t13 button Replace'], chain: [4, 10], defaultButton: 13, panel: 'save', safe: false },
};
const header = 'Window: "Untitled", App: Editor.';
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');

async function fixture(t, { opens = 'panel', afterReturn, setValueResult = {}, restartAfterOpen = false,
  completionProof = false, openerResult = {}, cutAfterRecording = false } = {}) {
  let readId = 0, id = 0, buffer = '', sheet, record, recordNext = false;
  let cutNextSheetRead = cutAfterRecording;
  const calls = [], pending = new Map();
  const tree = () => [header, ...base, ...sheet ? sheets[sheet].rows : []].join('\n');
  const own = () => record && sheet ? { rows: sheets[sheet].chain, created: record, keyboardReadId: record.at(-1),
    defaultButton: sheets[sheet].defaultButton, defaultSafe: sheets[sheet].safe === true,
    ...sheets[sheet].panel ? { panel: sheets[sheet].panel } : {} } : undefined;
  // A click opener has no post read: the next read is the recording one.
  const read = () => {
    readId++;
    const cut = cutNextSheetRead && record !== undefined;
    if (cut) cutNextSheetRead = false;
    if (recordNext && sheet) { record = [readId]; recordNext = false; }
    return { window: structuredClone(window), text: tree(), readId, truncated: cut, ...!cut && own() ? { ownSheet: own() } : {} };
  };
  const driver = { helperGeneration: 1, async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart },
        windows: [structuredClone(window)] };
      if (method === 'verifyWindowIdentity') return { window: structuredClone(window) };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'getAXState') {
        // The admission read after the opener comes from a new helper generation.
        if (restartAfterOpen && record) { driver.helperGeneration++; restartAfterOpen = false; }
        return read();
      }
      assert.equal(params.readId, readId, 'native action uses the latest admission read');
      const sent = { window: structuredClone(window), delivery: 'sent-unverified', retry: 'read-first' };
      if (method === 'pressKey' && /^super\+[sw]$/.test(params.args[0]) && !sheet) {
        // The helper's forced post read records the sheet the key opened.
        sheet = opens; record = [readId + 1];
        return { ...sent, requiresRead: true, surfaceChangedAfterKey: 2, reason: 'surface changed after key 2', ...read() };
      }
      if (method === 'click' && params.args[0]?.id === 'toolbarSave' && !sheet) { sheet = opens; recordNext = true; return { ...sent, ...openerResult }; }
      if (method === 'typeText' && sheet && completionProof)
        return { ...sent, delivery: 'sent-verified', keyboardCompletion: 'b'.repeat(36) };
      if (method === 'pressKey' && params.args[0] === 'Return' && sheet === 'panel') {
        if (afterReturn === 'nested') { sheet = 'nested'; record = [...record, readId + 1];
          return { ...sent, requiresRead: true, surfaceChangedAfterKey: 1, ...read() }; }
        sheet = undefined; record = undefined;
        return { ...sent, requiresRead: true, surfaceChangedAfterKey: 1, reason: 'surface changed after key 1' };
      }
      return method === 'setValue' ? { ...sent, delivery: 'sent-verified', valueVerified: true, ...setValueResult } : sent;
    } };
  const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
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
  return { js, calls, sent: method => calls.filter(row => row.method === method),
    record: () => record, restartHelper: () => { driver.helperGeneration++; } };
}
const attempt = code => `try { await ${code}; } catch (error) { nodeRepl.write("refused " + (error.code ?? "ERROR")); }`;
const baseCell = 'await app.pressKey("super+s"); await app.setValue({ id: "saveAsNameTextField" }, "n.txt"); await app.pressKey("Return"); void 0;';

const cases = {
  async '18: an Open panel continues by its search field and Return'(t) {
    const f = await fixture(t, { opens: 'open' });
    const result = await f.js('await app.pressKey("super+s"); await app.setValue({ id: "search" }, "notes"); await app.pressKey("Return"); void 0;');
    assert.equal(result.isError, false, text(result));
    assert.deepEqual(f.sent('pressKey').map(row => row.params.args[0]), ['super+s', 'Return']);
  },
};
for (const [name, body] of Object.entries(cases)) test(name, { skip: replWorkerSkip }, body);

test('the parent key classes match the written table', () => {
  const kind = (method, value) => { try { return ownSheetKeyClass(method, [value]); } catch { return 'refuse'; } };
  for (const [chord, expected] of Object.entries(keyClasses)) assert.equal(kind('pressKey', chord), expected, chord);
  for (const [value, expected] of Object.entries(textClasses)) assert.equal(kind('typeText', value), expected, JSON.stringify(value));
});

