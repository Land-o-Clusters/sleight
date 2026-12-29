import { keyedRead } from './fixtures/row-addresses.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PassThrough } from 'node:stream';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';

// How Glide words a save and a proven close, so a settled result needs no extra read (GTF1-4, GTF-C3), when a trailing
// read counts as degraded, and which browser tools a Claude Code session lists.

// Each broken variant runs this file with GCC1F_MUTANT=<name> and must fail.
const mutations = {
  savedLine: ['compact-reads.mjs', 'const savedLine = closedDocument && action.saveThenClose &&', 'const savedLine = false &&'],
  closedWrite: ['compact-reads.mjs', 'const closedWrite = (closedDocument ||', 'const closedWrite = false && (closedDocument ||'],
};
let hook;
if (process.env.GCC1F_MUTANT) {
  assert.ok(Object.hasOwn(mutations, process.env.GCC1F_MUTANT), 'known broken variant');
  const [file, before, after] = mutations[process.env.GCC1F_MUTANT];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== target) return result;
    assert.ok(String(result.source).includes(before), 'mutation anchor');
    return { ...result, source: String(result.source).replace(before, after) };
  } });
}
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { createCua } = await import('../plugins/sleight/lib/repl/cua.mjs');
const { GUARD_MARK, GUARD_END, createReadCompactor } = await import('../plugins/sleight/lib/compact-reads.mjs');
const { MAC_GLIDE_DOCS } = await import('../plugins/sleight/lib/repl/docs.mjs');
const { darwinEnvironment } = await import('../plugins/sleight/lib/platform/paths.mjs');
const { createV3Bridge, serveV3Worker } = await import('../plugins/sleight/lib/direct-browser/worker.mjs');
const { prepareInstalledStartup } = await import('../plugins/sleight/lib/launch.mjs');
hook?.deregister();

const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} };
const RUNTIME = { lease, approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
  ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
  permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => darwinEnvironment() } };
function connect(t, runtime, extra = {}) {
  let id = 0, buffer = '';
  const pending = new Map(), tools = [];
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0, ...extra });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const call = (name, args) => new Promise(resolve => {
    tools.push(name); pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { call, js: code => call('js', { code }), tools };
}

// 1. Rows and the settled receipt copy gcc1d's fixture: the field row from canary gint26-run1
// safari-haiku-form-travel-G-r1, the native receipt from paired-gint25. No canary slot recorded a busy-cap
// receipt, so its fields come from DriverSettle.swift result(): reason "busy-cap" with pageLoading true, settled false.
// 2. Recording: canary gint27-run1 native-haiku-textedit-edit-G-r1 (trace-70534), as gwa1's test copies it: window
// 39530, pid 70475, its title, bounds and tree rows. Window 39531 is a second document. After D157 the post-read
// reports a missing window directly. An identity error alone must never report the window closed.
const recorded = { app: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 70475, processStart: '1795383148.711286',
  windowId: '39530', title: 'd882d3f6-edit.txt', bounds: { x: 152, y: 73, width: 656, height: 422 },
  identityVerified: true, identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow',
  hidden: false, minimized: false, onScreen: true };
const second = { ...recorded, windowId: '39531', title: 'second-edit.txt' };
const treeText = (window, url, value, edited = false) => `Window: "${window.title}", App: TextEdit.\n` +
  `0 standard window ${window.title}, ID: _NS:31${url ? `, URL: ${url}` : ''}, Secondary Actions: raise\n` +
  '\t1 scroll area ID: _NS:8, Secondary Actions: scroll left by a page, scroll right by a page, scroll up by a page, scroll down by a page\n' +
  `\t\t2 text entry area (focused, settable) Value: ${value}\\n, ID: First Text View\n` +
  '\t3 close button\n' + `\t4 menu button (disabled)${edited ? ' Edited,' : ''} Description: document actions\n` +
  `\t5 text ${window.title}`;
// savemsg1 options: `saves` is what Cmd+S does ('restores' puts back a file that was moved away, with its old time;
// 'just-after' writes 2 ms after the key arrives). `switchBy` ('click', 'typeText' or 'ctrl+Tab') shows another
// document in the same window and writes the first one on the way out; `echo` puts the tree from before the input in
// that input's reply. `touchOnType` writes the file while text is typed, `keepsEdited` leaves the title bar saying
// Edited after Cmd+S, `onClose` 'ignored' does nothing on Cmd+W, and `clickSaves` writes the file on a click, dated
// after the call began and before anything sent in it.
// `file: false` is a document with no file URL, and `title` renames it. `onClose` leaves the window open after Cmd+W:
// 'sheet' shows a keep-this-document sheet, 'unbound' answers IDENTITY_UNVERIFIED from then on, and 'returns' answers
// it once before the sheet. `verified` lists windows as verified after Cmd+W.
async function textEdit(t, { closure = 'closed', saves = 'own', file = true, onClose = 'closes', title, verified = false,
  switchBy, echo = false, touchOnType = false, keepsEdited = false, clickSaves = false } = {}) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gcc1f-')));
  const path = join(root, recorded.title); writeFileSync(path, 'alpha beta gamma\n');
  const secondPath = join(root, second.title); writeFileSync(secondPath, 'second\n');
  const urls = new Map([[recorded.windowId, file ? pathToFileURL(path).href : undefined], [second.windowId, pathToFileURL(secondPath).href]]);
  const otherPath = join(root, 'other-tab.txt'); writeFileSync(otherPath, 'other\n');
  let windows = [{ ...structuredClone(recorded), ...title ? { title: title(pathToFileURL(secondPath).href) } : {} }, structuredClone(second)];
  let readId = 0, value = 'alpha beta gamma', edited = false, sheet = false, unbound = 0, closing = false;
  const stamp = (target, ms) => utimesSync(target, new Date(ms), new Date(ms));
  const later = target => stamp(target, Date.now() + 5000);
  // Both files start in the past, so a later time is never a tie.
  for (const target of [path, secondPath]) stamp(target, Date.now() - 60000);
  const calls = [], local = [];
  const find = id => windows.find(w => w.windowId === id);
  const closeCode = closure === 'closed' ? 'WINDOW_NOT_FOUND' : 'IDENTITY_UNVERIFIED';
  const gone = () => Object.assign(Error(closeCode), { code: closeCode, delivery: 'not-sent', retry: 'safe' });
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'personState') return { token: 'fixture', touchEpoch: 7, personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (method === 'resolveApp') {
      const found = typeof params.selector === 'object' ? windows.filter(w => w.windowId === params.selector.windowId)
        : windows.filter(w => [w.app, w.bundleId].includes(params.selector));
      if (!found.length) throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      const w = found[0];
      return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, running: true },
        windows: found.map(window => ({ ...window, identityVerified: verified && closing })) };
    }
    if (method === 'verifyWindowIdentity') {
      const window = find(params.windowId);
      if (!window) throw gone();
      return { window };
    }
    if (method === 'getAXState') {
      const window = find(params.windowId);
      if (!window) throw gone();
      if (window.windowId === recorded.windowId && unbound > 0) {
        unbound--;
        throw Object.assign(Error('IDENTITY_UNVERIFIED'), { code: 'IDENTITY_UNVERIFIED', delivery: 'not-sent', retry: 'safe' });
      }
      const asks = sheet && window.windowId === recorded.windowId;
      return { window, text: asks ? `Window: "${window.title}", App: TextEdit.\n0 sheet Do you want to keep this new document?\n\t1 button Delete\n\t2 button Save`
        : treeText(window, urls.get(window.windowId), window.windowId === recorded.windowId ? value : 'second', edited) +
          (clickSaves ? '\n\t6 button Save' : ''),
      readId: ++readId, truncated: false };
    }
    if (method === 'localTool') {
      const [script, args] = params.args;
      const window = windows.find(w => args.url ? urls.get(w.windowId) === args.url
        : args.title ? w.title === args.title : w.title === args.path?.split('/').at(-1));
      local.push(script);
      if (script === 'open-file-window.js' || script === 'select-window.js')
        return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title, url: urls.get(window.windowId) },
          identity: { pid: window.pid, windowNumber: Number(window.windowId), processStart: window.processStart } };
    }
    if (DRIVER_ACTION_METHODS.includes(method)) {
      const window = find(params.windowId);
      if (!window) throw gone();
      if (method === 'typeText') { value = value.replace('beta', params.args[0]); edited = true; }
      const stale = echo && method === switchBy ? treeText(window, urls.get(window.windowId), value, edited) : undefined;
      if (switchBy && (method === 'pressKey' ? params.args[0] : method) === switchBy) {
        stamp(path, Date.now()); urls.set(window.windowId, pathToFileURL(otherPath).href); value = 'other';
      }
      if (method === 'typeText' && touchOnType) stamp(path, Date.now());
      if (method === 'pressKey' && params.args[0] === 'super+s') {
        if (saves === 'restores') renameSync(path + '.away', path);
        // TextEdit writes the document: "alpha delta gamma\n", 18 bytes. The time moves past the call's start.
        if (['own', 'other', 'just-after'].includes(saves)) {
          const target = saves === 'other' ? secondPath : path; writeFileSync(target, value + '\n');
          stamp(target, Date.now() + (saves === 'just-after' ? 2 : 5000));
        }
        edited &&= keepsEdited;
      }
      if (method === 'click' && clickSaves) { writeFileSync(path, value + '\n'); stamp(path, Date.now() - 30000); edited = false; }
      if (method === 'pressKey' && params.args[0] === 'super+w') {
        closing = true;
        if (onClose === 'closes') windows = windows.filter(w => w.windowId !== params.windowId);
        else {
          sheet = onClose !== 'ignored';
          unbound = onClose === 'unbound' ? Infinity : onClose === 'returns' ? 1 : 0;
        }
      }
      return { window, readId, delivery: 'sent-verified', retry: 'read-first',
        ...(method === 'pressKey' ? { keysDelivered: 1 } : {}), ...stale ? { text: stale, readId: ++readId, truncated: false } : {} };
    }
    assert.fail(method);
  };
  const build = 'b'.repeat(64);
  const wire = { request: async (...args) => keyedRead(await request(...args)), ping: async () => ({ build }), close() {}, restart() {} };
  const runtime = createOwnRuntime({ driver: wire, inputRegistrar: await prepareMacInputRegistrar(wire, build), ...RUNTIME });
  const f = connect(t, runtime, { localTools: runtime.localServices.localTools, ask: async () => 'accept',
    inputLease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} }, openAutoShot: false });
  return { ...f, runtime, local, path, secondPath, later, sent: () => calls.filter(([m]) => DRIVER_ACTION_METHODS.includes(m)).map(([m, p]) => [m, p.args?.[0]]) };
}
const handleOf = result => /Window handle: `([^`]+)`/.exec(text(result))?.[1];
const editSaveClose = handle => `let app = ${handle};\nawait app.selectText(2, "beta", { prefix: "alpha ", suffix: " gamma", selectionType: "text" });\n` +
  'await app.typeText("delta");\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");';

test('2: textedit-edit sends save and close once and says it saved: close proven, file changed', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await textEdit(t);
  const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
  assert.equal(opened.isError, false, text(opened));
  const code = editSaveClose(handleOf(opened));
  // Keep the byte-receipt control for a caller that supplies windowClosed.
  // The stripped path no longer supplies that separate close attestation.
  const compactor = createReadCompactor();
  compactor.process([{ type: 'text', text: treeText(recorded, pathToFileURL(f.path).href, 'alpha beta gamma') }]);
  const action = compactor.beginAction(code);
  const result = await f.js(code);
  const out = text(result);
  assert.equal(result.isError, false, out);
  assert.match(out, /^sleight: window closed\.$/m, out);
  assert.match(out, SAVED_LINE, out);
  assert.match(out, /on disk: 18 bytes/, out);
  assert.doesNotMatch(out, /not confirmed/, out);
  assert.doesNotMatch(out, /IDENTITY_UNVERIFIED|WINDOW_NOT_FOUND|call failed|second-edit\.txt/, out);
  assert.equal(readFileSync(f.path, 'utf8'), 'alpha delta gamma\n');
  assert.deepEqual(f.sent(), [['selectText', 2], ['typeText', 'delta'], ['pressKey', 'super+s'], ['pressKey', 'super+w']]);
  assert.ok(f.tools.length <= 3, `${f.tools.length} tool calls`);
  const confirmed = text({ content: compactor.process([], { action, windowClosed: true }) });
  assert.match(confirmed, /^pressKey super\+s -> saved \(18 bytes on disk\)$/m, confirmed);
  assert.match(confirmed, /^sleight: requested text: unverified \(save evidence only\)\.$/m, confirmed);
});

// savemsg1 (LAWS D206): "saved" needs a proven close and the same document's file changed on disk during the call.
// Every case here keeps the text the code printed before that change.
const saveClose = handle => `let app = ${handle};\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");`;
const UNSAVED = /saved: not confirmed \(mixed save targets\)/;
const SAVED_LINE = /saved: observed "file:\/\/[^"]+" \(its file on disk changed during this call\); on disk: \d+ bytes/;
async function savemsg(t, options, { code = saveClose, before } = {}) {
  const f = await textEdit(t, options);
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  await before?.(f);
  const result = await f.js(code(handle));
  return { f, out: text(result), result };
}
const noClaim = out => assert.doesNotMatch(out, /-> saved|saved: observed/, out);

test('savemsg1: one call saves and closes, and only Cmd+S and Cmd+W are sent', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await savemsg(t);
  assert.match(out, SAVED_LINE, out);
  assert.match(out, /on disk: 17 bytes/, out);
  assert.match(out, /^sleight: window closed\.$/m, out);
  assert.doesNotMatch(out, /not confirmed/, out);
});

test('savemsg1: the window closed but the file did not change', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await savemsg(t, { saves: 'nothing' });
  assert.match(out, /window closed/, out);
  assert.match(out, UNSAVED, out);
  noClaim(out);
});

test('savemsg1: the file changed before the call, not during it', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await savemsg(t, { saves: 'nothing' }, { before: f => f.later(f.path) });
  assert.match(out, UNSAVED, out);
  noClaim(out);
});

test('savemsg1: only another document\'s file changed', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await savemsg(t, { saves: 'other' });
  assert.match(out, UNSAVED, out);
  noClaim(out);
});

test('savemsg1: the document has no file', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await textEdit(t, { file: false });
  const read = await f.js('let app = await cua.getApp("TextEdit");');
  assert.equal(read.isError, false, text(read));
  const out = text(await f.js('await app.pressKey("super+s");\nawait app.pressKey("super+w");'));
  assert.match(out, /window closed/, out);
  assert.match(out, UNSAVED, out);
  noClaim(out);
});

test('savemsg1: Cmd+W alone says nothing about saving', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { f, out } = await savemsg(t, {}, { code: handle => `let app = ${handle};\nawait app.pressKey("super+w");`,
    before: f => f.later(f.path) });
  assert.match(out, /window closed/, out);
  assert.doesNotMatch(out, /saved/, out);
  assert.deepEqual(f.sent(), [['pressKey', 'super+w']]);
});

for (const [name, after] of [['an edit', 'await app.typeText("delta");'], ['another key', 'await app.pressKey("Return");'],
  // The call's text shows no edit here; only the runtime's own record of what it sent does.
  ['an edit the code does not spell out', 'const type = app.typeText.bind(app);\nawait type("delta");']]) {
  test(`savemsg1: ${name} after Cmd+S`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const { f, out, result } = await savemsg(t, {}, { code: handle =>
      `let app = ${handle};\nawait app.pressKey("super+s");\n${after}\nawait app.pressKey("super+w");` });
    assert.equal(result.isError, false, out);
    assert.equal(f.sent().length, 3);
    assert.match(out, /window closed/, out);
    assert.match(out, UNSAVED, out);
    noClaim(out);
  });
}

test('savemsg1: a second call made during a save and close is refused and sends nothing', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await textEdit(t);
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const [, second] = await Promise.all([f.js(saveClose(handle)), f.js(`let again = ${handle};\nawait again.pressKey("super+s");`)]);
  assert.match(text(second), /another call in this session is pending|no pending call/, text(second));
  assert.deepEqual(f.sent(), [['pressKey', 'super+s'], ['pressKey', 'super+w']]);
});

test('savemsg1: the call failed after closing', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out, result } = await savemsg(t, {}, { code: handle => `${saveClose(handle)}\nthrow new Error("stop here");` });
  assert.equal(result.isError, true, out);
  noClaim(out);
});

// With the file changed all the same, only the missing close proof holds the claim back.
for (const [name, saves] of [['nothing written', 'nothing'], ['the file changed', 'own']]) {
  test(`savemsg1: a sheet asks to keep the document instead of closing, ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const { out } = await savemsg(t, { onClose: 'sheet', saves });
    assert.match(out, /Do you want to keep this new document\?/, out);
    assert.doesNotMatch(out, /window closed/, out);
    assert.match(out, UNSAVED, out);
    noClaim(out);
  });
}

// savemsg1 round 2: four ways Astra got "saved" (or "window closed") without one.
const claimless = out => assert.doesNotMatch(out, /-> saved|saved: observed/, out);

for (const [name, switchBy, switching] of [['a key', 'ctrl+Tab', 'await app.pressKey("ctrl+Tab");'], ['a click', 'click', 'await app.click(2);']]) {
  test(`savemsg1: another document took the window before Cmd+S, by ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    // The first document is written after Cmd+S leaves too, so the last read's address is what holds the claim back.
    const { f, out, result } = await savemsg(t, { switchBy }, { code: handle =>
      `let app = ${handle};\n${switching}\nawait app.getAXState();\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");` });
    assert.equal(result.isError, false, out);
    assert.equal(f.sent().length, 3);
    assert.match(out, /window closed/, out);
    claimless(out);
    assert.match(out, UNSAVED, out);
  });
}

// savemsg1 round 3: no read between the switch and Cmd+S, so the last read is still the first document's.
const switched = (name, options, lines) => test(`savemsg1: ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out, result } = await savemsg(t, options, { code: handle =>
    `let app = ${handle};\n${lines}\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");` });
  assert.equal(result.isError, false, out);
  assert.match(out, /window closed/, out);
  claimless(out);
  assert.match(out, UNSAVED, out);
});
// Astra's three: the first document's file changes at the switch, Cmd+S writes nothing, Cmd+W closes the other one.
for (const [switchBy, lines] of [['click', 'await app.click(2);'], ['typeText', 'await app.typeText("next");'],
  ['ctrl+Tab', 'await app["pressKey"]("ctrl+Tab");']]) switched(`switched by ${switchBy} and not read`, { saves: 'nothing', switchBy }, lines);
// The file also changes after Cmd+S leaves, so only what was dispatched holds these back.
switched('a click switched documents, and the first one is written after Cmd+S', { switchBy: 'click' }, 'await app.click(2);');
switched('a key the code does not spell out, and a write after Cmd+S', { switchBy: 'ctrl+Tab' }, 'await app["pressKey"]("ctrl+Tab");');
switched('a click whose reply carries the old tree is no read', { switchBy: 'click', echo: true }, 'await app.click(2);');
// Text was typed and the file changed then, before Cmd+S left.
switched('the file changed just before Cmd+S', { saves: 'nothing', touchOnType: true }, 'await app.typeText("delta");');

// Sent to the runtime's local tools directly: through the relay, a selection forces a new read before the next input.
test('savemsg1: a window selection, which is input, between the read and Cmd+S', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { f, out } = await savemsg(t, {}, { before: async f => {
    const reply = await f.runtime.localServices.localTools.call('select_window', { app: 'TextEdit', url: pathToFileURL(f.path).href }, async () => true);
    assert.ok(!reply.isError, JSON.stringify(reply));
  } });
  assert.deepEqual(f.local, ['open-file-window.js', 'select-window.js']);
  assert.match(out, /window closed/, out);
  claimless(out);
  assert.match(out, UNSAVED, out);
});

const saved = (name, options, lines) => test(`savemsg1: ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { f, out, result } = await savemsg(t, options, { code: handle =>
    `let app = ${handle};\n${lines}\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");` });
  assert.equal(result.isError, false, out);
  assert.match(out, SAVED_LINE, out);
  assert.ok(f.sent().length >= 3, JSON.stringify(f.sent()));
});
saved('the file written just after Cmd+S', { saves: 'just-after' }, 'await app.typeText("delta");');
for (const [name, line] of [['typeText', 'await app.typeText("delta");'], ['setValue', 'await app.setValue(2, "delta");'],
  ['selectText', 'await app.selectText(2, "beta");\nawait app.typeText("delta");'], ['paste', 'await app.paste("delta");'],
  ['Cmd+A', 'await app.pressKey("cmd+a");\nawait app.typeText("delta");']]) saved(`text entry by ${name} keeps the claim`, {}, line);
saved('a read after a click starts again', {}, 'await app.click(2);\nawait app.getAXState();');

// The real helper escapes ", URL:" in a title and leaves " URL:". The second case doesn't count on the escape: two
// URL fields in the row name no file.
for (const [name, file, title] of [['no file of its own', false, url => `Draft URL: ${url}`],
  ['its own file as well, unescaped', true, url => `Draft, URL: ${url}`]]) {
  test(`savemsg1: a title that names a file is not the window's file: ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const f = await textEdit(t, { file, saves: 'other', title });
    const read = await f.js('let app = await cua.getApp("TextEdit");');
    assert.equal(read.isError, false, text(read));
    const out = text(await f.js('await app.pressKey("super+s");\nawait app.pressKey("super+w");'));
    assert.match(out, /window closed/, out);
    claimless(out);
    assert.match(out, UNSAVED, out);
  });
}

for (const [name, last] of [['and closes', 'await app.pressKey("super+w");'], ['and reads', 'await app.getAXState();']]) {
  test(`savemsg1: no starting time for the file, one call saves ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    // The file is away when the call starts and comes back unwritten. Its date is after any send, so only the missing
    // starting time holds the claim back.
    const { out, result } = await savemsg(t, { saves: 'restores' }, { before: f => { f.later(f.path); renameSync(f.path, f.path + '.away'); },
      code: handle => `let app = ${handle};\nawait app.pressKey("super+s");\n${last}` });
    assert.equal(result.isError, false, out);
    claimless(out);
    assert.match(out, /saved: not confirmed/, out);
  });
}

for (const [name, verified] of [['listed as verified', true], ['listed, not verified', false]]) {
  for (const [keys, code] of [['save and close', saveClose], ['Cmd+W alone', handle => `let app = ${handle};\nawait app.pressKey("super+w");`]]) {
    test(`savemsg1: IDENTITY_UNVERIFIED behind a sheet is not a close: ${keys}, ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
      const { out, result } = await savemsg(t, { onClose: 'unbound', verified }, { code });
      assert.equal(result.isError, true, out);
      assert.match(out, /IDENTITY_UNVERIFIED/, out);
      assert.doesNotMatch(out, /window closed/, out);
      claimless(out);
    });
  }
}

test('savemsg1: after IDENTITY_UNVERIFIED the document answers again with its sheet', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out, result } = await savemsg(t, { onClose: 'returns', verified: true });
  assert.equal(result.isError, false, out);
  assert.match(out, /Do you want to keep this new document\?/, out);
  assert.doesNotMatch(out, /window closed/, out);
  claimless(out);
});

test('savemsg1: IDENTITY_UNVERIFIED for a window that left the list is a close', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await savemsg(t, { closure: 'open', verified: true });
  assert.match(out, /^sleight: window closed\.$/m, out);
  assert.match(out, SAVED_LINE, out);
  assert.match(out, /on disk: 17 bytes/, out);
});

test('savemsg1: a key switched documents and nothing read the window before Cmd+S', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out, result } = await savemsg(t, { saves: 'nothing' }, { code: handle =>
    `let app = ${handle};\nawait app.pressKey("ctrl+Tab");\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");` });
  assert.equal(result.isError, false, out);
  assert.match(out, /window closed/, out);
  claimless(out);
  assert.match(out, UNSAVED, out);
});

test('savemsg1: Cmd+A before the edit still reads as saved', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await savemsg(t, {}, { code: handle =>
    `let app = ${handle};\nawait app.pressKey("cmd+a");\nawait app.typeText("delta");\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");` });
  assert.match(out, SAVED_LINE, out);
});

test('savemsg1: a title that names a file proves nothing to a read after Cmd+S either', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await textEdit(t, { file: false, saves: 'other', title: url => `Draft URL: ${url}` });
  const read = await f.js('let app = await cua.getApp("TextEdit");');
  assert.equal(read.isError, false, text(read));
  const out = text(await f.js('await app.pressKey("super+s");\nawait app.getAXState();'));
  claimless(out);
  assert.match(out, /saved: not confirmed/, out);
});

// savemsg2: the older message, for a save that a read follows. Astra's case: typing moves the file's time (autosave),
// Cmd+S writes nothing, and the title bar still says Edited.
const thenRead = 'await app.typeText("delta");\nawait app.pressKey("super+s");\nawait app.getAXState({ disableDiffing: true });';
const ignoredClose = 'await app.typeText("delta");\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");';
async function after(t, options, lines) {
  const { f, out, result } = await savemsg(t, options, { code: handle => `let app = ${handle};\n${lines}` });
  assert.equal(result.isError, false, out);
  return { f, out };
}
const AUTOSAVED = { saves: 'nothing', touchOnType: true };
for (const [name, lines, extra] of [['then a read', thenRead, {}], ['then an ignored Cmd+W', ignoredClose, { onClose: 'ignored' }]]) {
  test(`savemsg2: autosaved while typing, Cmd+S wrote nothing, ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const { out } = await after(t, { ...AUTOSAVED, ...extra, keepsEdited: true }, lines);
    assert.doesNotMatch(out, /-> saved|saved: observed/, out);
    assert.match(out, /saved: not confirmed/, out);
  });
  // Nothing says Edited here, so only the file's time against the send holds the claim back.
  test(`savemsg2: a change before Cmd+S left proves nothing, ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const { out } = await after(t, { ...AUTOSAVED, ...extra }, lines);
    assert.doesNotMatch(out, /-> saved|saved: observed/, out);
    assert.match(out, /saved: not confirmed/, out);
  });
  // The file changes after the send here, so only the read holds the claim back.
  test(`savemsg2: a document still shown as edited is not saved, ${name}`, { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const { out } = await after(t, { ...extra, keepsEdited: true }, lines);
    assert.doesNotMatch(out, /-> saved|saved: observed/, out);
    assert.match(out, /saved: not confirmed \(the document still shows as edited\)/, out);
  });
}

test('savemsg2: type, save, read says saved, and so does a change 2 ms after the key arrives', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  for (const saves of ['own', 'just-after']) {
    const { out } = await after(t, { saves }, thenRead);
    assert.match(out, SAVED_LINE, out);
  }
});

test('savemsg2: a read before the save does not count against a proven close', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await after(t, {}, 'await app.typeText("delta");\nawait app.getAXState({ disableDiffing: true });\n' +
    'await app.pressKey("super+s");\nawait app.pressKey("super+w");');
  assert.match(out, / Edited,/, out);
  assert.match(out, SAVED_LINE, out);
});

test('savemsg2: a read between the save and the close that still says Edited does', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { out } = await after(t, { keepsEdited: true }, 'await app.typeText("delta");\nawait app.pressKey("super+s");\n' +
    'await app.getAXState({ disableDiffing: true });\nawait app.pressKey("super+w");');
  assert.match(out, /window closed/, out);
  assert.doesNotMatch(out, /-> saved|saved: observed/, out);
});

test('savemsg2: a Save click in a later call is judged as before', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  // The earlier Cmd+S wrote nothing. This call sends no Cmd+S, so no send time applies to it.
  const f = await textEdit(t, { saves: 'nothing', keepsEdited: true, clickSaves: true });
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  await f.js(`let app = ${handle};\nawait app.typeText("delta");\nawait app.pressKey("super+s");`);
  const out = text(await f.js(`let app = ${handle};\nawait app.click(6);\nawait app.getAXState({ disableDiffing: true });`));
  assert.match(out, /-> saved|saved: observed/, out);
});

test('savemsg2: each way a read says Edited, and the send time at the reader', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-savemsg2-')));
  const path = join(root, recorded.title); writeFileSync(path, 'alpha\n');
  const url = pathToFileURL(path).href;
  const plain = treeText(recorded, url, 'alpha');
  // The same tree before and after the save, so only its own marker or the send time can hold a claim back.
  const note = (tree, saveSentAt) => {
    const compactor = createReadCompactor();
    compactor.process([{ type: 'text', text: tree }]);
    utimesSync(path, new Date(1000), new Date(1000));
    const action = compactor.beginAction('await app.pressKey("super+s");\nawait app.getAXState();');
    utimesSync(path, new Date(2000), new Date(2000));
    return text({ content: compactor.process([{ type: 'text', text: tree }], { action, saveSentAt }) });
  };
  const claim = /-> saved|saved: observed/;
  // No send time, as on the ChatGPT engine: the file's change during the call is still the proof.
  assert.match(note(plain), claim);
  // The file's time is 2000. Cmd+S left at 1999 for certain, or within the millisecond the file changed in.
  assert.match(note(plain, 1999), claim);
  assert.doesNotMatch(note(plain, 2000), claim);
  const title = plain.replace(`Window: "${recorded.title}"`, `Window: "${recorded.title} — Edited"`);
  for (const edited of [title, plain.replace('ID: _NS:31,', 'ID: _NS:31, Modified: true,'),
    plain.replace('menu button (disabled)', 'menu button (disabled, focused) Edited,')]) {
    assert.doesNotMatch(note(edited), claim, edited);
    assert.doesNotMatch(note(edited, 1999), claim, edited);
  }
  // Another menu button that says Edited is not the title bar's.
  assert.match(note(plain.replace('\t3 close button', '\t3 menu button Edited, Description: sort by')), claim);
});

test('savemsg1: the reader needs the runtime\'s proof for this document, one successful call and no other', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-savemsg1-')));
  const path = join(root, recorded.title); writeFileSync(path, 'alpha\n');
  const url = pathToFileURL(path).href;
  const note = options => {
    const compactor = createReadCompactor();
    compactor.process([{ type: 'text', text: treeText(recorded, url, 'alpha') }]);
    utimesSync(path, new Date(1000), new Date(1000));
    const action = compactor.beginAction(`await app.pressKey("super+s");\n${options.between ?? ''}await app.pressKey("super+w");`);
    utimesSync(path, new Date(2000), new Date(2000));
    options = { closedSaveAt: 1500, ...options };
    return text({ content: compactor.process([], { action: { ...action, overlap: options.overlap }, ...options }) });
  };
  assert.match(note({ closedSaveURL: url }), SAVED_LINE);
  assert.match(note({ closedSaveURL: url }), /on disk: 6 bytes/);
  // The file's time is 2000. Cmd+S left at 1999 for certain, or within the millisecond the file changed in.
  assert.match(note({ closedSaveURL: url, closedSaveAt: 1999 }), SAVED_LINE);
  noClaim(note({ closedSaveURL: url, closedSaveAt: 2000 }));
  noClaim(note({ closedSaveURL: url, closedSaveAt: undefined }));
  // A file change alone, or text in the call or its output, is no proof.
  noClaim(note({}));
  noClaim(note({ closedSaveURL: url + '.other' }));
  noClaim(note({ closedSaveURL: url, between: 'await app.typeText("x");\n' }));
  assert.match(note({ closedSaveURL: url, failed: true }), /saved: not confirmed \(call failed\)/);
  assert.match(note({ closedSaveURL: url, overlap: true }), /saved: not confirmed \(overlapping calls\)/);
});

// id2: round 5's textedit-edit cell (int6pair r1) batched the save, a wait for the Edited marker to go and the close.
// The wait's read saw the save before Cmd+W closed the window, yet the cell said "saved: not confirmed (mixed save
// targets)" and Claude reopened the file to check. Round 4 sent the same keys in separate calls and read "saved: observed".
test('2: id2 a save seen by a wait before Cmd+W in the same call reads as observed', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await textEdit(t);
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const edit = await f.js(`let app = ${handle};\nawait app.selectText(2, "beta", { prefix: "alpha ", suffix: " gamma", selectionType: "text" });\n` +
    'await app.typeText("delta");\nawait app.getAXState();');
  assert.equal(edit.isError, false, text(edit));
  const result = await f.js(`let app = ${handle};\nawait app.pressKey("super+s");\nawait app.waitFor({ gone: "Edited" });\n` +
    'await app.pressKey("super+w");\n');
  const out = text(result);
  assert.equal(result.isError, false, out);
  assert.match(out, /saved: observed "file:\/\/[^"]+d882d3f6-edit\.txt" \(its file on disk changed during this call\)/m, out);
  assert.doesNotMatch(out, /mixed save targets|not confirmed|IDENTITY_UNVERIFIED|call failed/, out);
  assert.match(out, /window closed/, out);
  assert.equal(readFileSync(f.path, 'utf8'), 'alpha delta gamma\n');
  assert.deepEqual(f.sent().slice(-2), [['pressKey', 'super+s'], ['pressKey', 'super+w']]);
});

test('2: a close the driver did not prove prints neither the closed window\'s tree nor another window\'s', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const f = await textEdit(t, { closure: 'open' });
  const handle = handleOf(await f.call('open_file', { app: 'TextEdit', path: f.path }));
  const out = text(await f.js(`let app = ${handle};\nawait app.pressKey("super+w");`));
  // savemsg1: an unbindable post-read after Cmd+W (IDENTITY_UNVERIFIED) is no close while nothing listed is verified.
  assert.match(out, /IDENTITY_UNVERIFIED/, out);
  assert.doesNotMatch(out, /window closed/, out);
  assert.doesNotMatch(out, /^Window: /m, out);
  assert.doesNotMatch(out, /second-edit\.txt/, out);
});

test('2: the worker says a proven close once', async () => {
  const written = [];
  const doc = { ...recorded };
  let closed = false;
  const cua = createCua({ platform: 'darwin', write: line => written.push(line), emitImage() {},
    async request(method, params) {
      if (method === 'getApp') return { window: doc, text: treeText(doc, undefined, 'alpha'), readId: 1 };
      if (method === 'getAXState') return closed ? { closedLastWindow: true } : { window: doc, text: treeText(doc, undefined, 'alpha'), readId: 2 };
      if (method === 'pressKey' && params.args[0] === 'super+w') closed = true;
      return { window: doc, delivery: 'sent-verified' };
    } });
  const app = await cua.getApp('TextEdit');
  await app.pressKey('super+s'); await app.pressKey('super+w');
  await cua.finishCell();
  assert.deepEqual(written.filter(line => typeof line === 'string' && / -> |^sleight: window/.test(line)), ['sleight: window closed.']);
});

// 3. Recording: canary speed3-direct2 as3-firefox-survey-p10-G-r1 (fixtures/gcc1f-survey-p10.json names the
// call). The shown tree is that read with `click(149)`'s recorded diff applied; `click(167)` then checked "9",
// revealed "What do you like most?" (rows 173 to 176) and moved every later row down by 4, as recorded. The
// recorded result printed `sleight: UI unverified (degraded read).` and "32 other elements have new numbers", and
// the model read the window again with disableDiffing.
const survey = JSON.parse(readFileSync(new URL('./fixtures/gcc1f-survey-p10.json', import.meta.url), 'utf8'));
const ROW_TAIL = ', Secondary Actions: show menu, AXScrollToVisible', CONTAINER_TAIL = ' Secondary Actions: show menu, AXScrollToVisible';
const surveyShown = survey.tree.map(line => line.replace(/^(\t*29 web area) /, '$1 (focused) ')
  .replace(/^(\t*154 text) No rating yet\./, '$1 You rated 2 out of 5.')
  .replace(/^The focused UI element is .*/, `The focused UI element is 29 web area (focused) Description: Customer survey · Tidewell, URL: http://127.0.0.1:5413/survey${ROW_TAIL}`));
const surveyAfter = surveyShown.flatMap(line => {
  const row = /^(\t*)(\d+) (.*)$/.exec(line);
  if (line.startsWith('The focused UI element is ')) return [`The focused UI element is 167 checkbox (focused, checked) 9, Value: 1${ROW_TAIL}`];
  if (!row) return [line];
  const [, tabs, number, body] = row;
  if (number === '29') return [line.replace(' (focused)', '')];
  if (number === '167') return [`${tabs}167 checkbox (focused, checked) 9, Value: 1${ROW_TAIL}`];
  if (Number(number) < 173) return [line];
  const moved = `${tabs}${Number(number) + 4} ${body}`;
  return number !== '173' ? [moved] : ['\t'.repeat(8) + '173 container' + CONTAINER_TAIL, '\t'.repeat(9) + '174 container' + CONTAINER_TAIL,
    '\t'.repeat(10) + '175 text What do you like most?' + ROW_TAIL, '\t'.repeat(9) + '176 text entry area (settable) What do you like most?' + ROW_TAIL, moved];
});
const surveyClick = ({ actionNumbers = true, complete = true, loseAttributes = true } = {}) => {
  const c = createReadCompactor({ actionNumbers });
  c.process([{ type: 'text', text: surveyShown.join('\n') }]);
  // The reconstructed diff alone gains attributes and is classified as a value change. Remove Description and Help
  // from recorded Firefox toolbar buttons to exercise the degraded-read rule independently of renumbering.
  const after = loseAttributes ? surveyAfter.map(line => /^\t+\d+ button\b/.test(line) && Number(line.trimStart().split(' ')[0]) < 25
    ? line.replace(/(?:, | )(?:(?:Description|Help): [^,]+)(?=,|$)/g, '') : line) : surveyAfter;
  return c.process([{ type: 'text', text: 'click 167 sent, verified' },
    { type: 'text', text: GUARD_MARK + after.join('\n') + (complete ? GUARD_END : '') }],
  { action: c.beginAction('await app.click(167);\nawait app.getAXState()') }).map(item => item.text).join('\n');
};

test('3: the recorded survey-p10 diff warns when buttons lose attributes, or the read is incomplete', () => {
  assert.match(surveyClick(), /UI unverified \(degraded read\)/);
  assert.match(surveyClick(), /other elements have new numbers/);
  assert.match(surveyClick({ loseAttributes: false }), /UI changed \(value\)/);
  assert.match(surveyClick({ actionNumbers: false }), /UI unverified \(degraded read\)/);
  assert.match(surveyClick({ actionNumbers: false }), /other elements have new numbers/);
  assert.match(surveyClick({ complete: false }), /UI unverified \(incomplete read\)/);
});

// 4. gturns1 restores only a curated fillBatch reference, without the removed shortcut guidance.
test('4: the Glide reference is the curated one', () => {
  assert.match(MAC_GLIDE_DOCS, /fillBatch/);
  assert.doesNotMatch(MAC_GLIDE_DOCS, /End after a shortcut that opens or saves a window|read its header/);
});

// 5. The worker and bridge follow tests/codex-turbo.test.mjs.
const CLAUDE = { name: 'claude-code', title: 'Claude Code', version: '2.1.289' };
const ENGINE_TOOLS = [{ name: 'js', description: 'Run.', inputSchema: { type: 'object' } },
  { name: 'turn_ended', description: 'Internal.', inputSchema: { type: 'object' }, _meta: { ui: { visibility: [] } } }];
async function turboRelay(t) {
  const child = new EventEmitter(), endpoint = new EventEmitter();
  child.connected = endpoint.connected = true;
  child.send = value => { queueMicrotask(() => endpoint.emit('message', structuredClone(value))); };
  endpoint.send = value => { queueMicrotask(() => child.emit('message', structuredClone(value))); };
  child.disconnect = () => { child.connected = endpoint.connected = false; endpoint.emit('disconnect'); child.emit('disconnect'); };
  child.unref = () => {};
  const session = serveV3Worker({ channel: endpoint, browser: 'bfixture', async begin() {
    return { async call() { return { text: 'plain result', isError: false }; }, delivered() { return true; },
      async end() { return { revoked: true, cleanup: [] }; } };
  } });
  const bridge = await createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }),
    forkWorker() { queueMicrotask(() => session.ready()); return child; } });
  const prepared = await prepareInstalledStartup(() => bridge);
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const toClient = [], toServer = [];
  clientOut.on('data', bytes => toClient.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  serverIn.on('data', bytes => toServer.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, ...prepared, changeReview: false, modHost: () => true,
    sessionId: '00000000-0000-4000-8000-00000000000a' });
  t.after(async () => { relay.dispose(); await bridge.detach(); for (const s of [clientIn, clientOut, serverIn, serverOut]) s.destroy(); });
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
  const client = async msg => { clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); await settle(); };
  const engine = async msg => { serverOut.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); await settle(); };
  await client({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: CLAUDE } });
  await engine({ id: 'init', result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'engine' } } });
  const listed = async id => {
    await client({ id, method: 'tools/list' });
    const asked = toServer.findLast(m => m.method === 'tools/list');
    if (asked && !toClient.some(m => m.id === id)) await engine({ id: asked.id, result: { tools: ENGINE_TOOLS } });
    return toClient.find(m => m.id === id).result.tools.map(tool => tool.name);
  };
  const bootstrap = () => client({ id: 'boot', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META,
    arguments: { sleight_turbo: { event: 'bootstrap' } } } });
  return { toClient, listed, bootstrap, init: () => toClient.find(m => m.id === 'init') };
}
const browserTools = names => names.filter(name => name.startsWith('browser_'));
const listChanges = h => h.toClient.filter(m => m.method === 'notifications/tools/list_changed').length;

test('5: a Claude Code session lists the browser tools before the mod bootstraps, with no change to announce', async t => {
  const h = await turboRelay(t);
  assert.ok(browserTools(await h.listed(1)).includes('browser_read'));
  assert.notEqual(h.init().result.capabilities?.tools?.listChanged, true);
  await h.bootstrap();
  assert.equal(listChanges(h), 0);
});

test('every broken variant has an exact source anchor', () => {
  for (const [file, anchor] of Object.values(mutations))
    assert.ok(readFileSync(new URL('../plugins/sleight/lib/' + file, import.meta.url), 'utf8').includes(anchor), file);
});
