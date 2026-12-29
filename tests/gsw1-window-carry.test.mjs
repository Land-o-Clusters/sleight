import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { InputLease, LEASE_MS } from '../plugins/sleight/lib/input-lease.mjs';
import { parseModule } from '../plugins/sleight/vendor/meriyah/dist/meriyah.min.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const mutations = {
  gint18SelectionReply: ['relay.mjs', 'openedWindow = target;', 'openedWindow = target;\n              state.content.push({ type: "text", text: JSON.stringify(target.nativeSelection) });'],
  gdg1Read: ['relay.mjs', 'if (nativeMac && isLeaseRead(code))', 'if (false)'],
  gdg1bLease: ['relay.mjs', "const key = acquireRelayLease(target, 'app');", 'const key = undefined;'],
  gdg1bReadLease: ['mac-safety.mjs', "leased('acquire', macLeaseTarget(entry.window), 'window');", '/* omit opened read reservation */'],
  gdg1bBlock: ['relay.mjs', "const blockedRead = callBlock('js', msg.params.arguments) ?? appLine(target.appId, target.app);", 'const blockedRead = undefined;'],
  gdg1Recovery: ['mac-safety.mjs', 'JSON.stringify(window.windowId)}}).', 'JSON.stringify("wrong-window")}}).'],
  carry: ['mac-safety.mjs', 'const selection = selectedAppWindow;', 'const selection = undefined;'],
  identity: ['mac-safety.mjs', "verifyWindowIdentity(selection.window, { ...candidate, identityVerified: true }, 'darwin');", '/* lost selection identity */'],
  clearOpen: ['relay.mjs', "name === 'select_window' || nativeMac && name === 'open_file'", "name === 'select_window'"],
  release: ['mac-safety.mjs', "if (method === 'getApp') selectedAppWindow = undefined;", '/* retain refused carry */'],
  error: ['mac-safety.mjs', "if (!['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'WINDOW_NOT_FOUND'].includes(error.code)) throw error;", '/* convert all errors */'],
  other: ['relay.mjs', 'if (known && known !== selectedWindow.appId)', 'if (!nativeMac && known && known !== selectedWindow.appId)'],
  otherCarry: ['mac-safety.mjs', 'if (selection && resolved?.app?.id !== selection.window.bundleId && selectedAppWindow === selection) selectedAppWindow = undefined;', '/* retain other app carry */'],
  notice: ['relay.mjs', 'if (nativeMac && selectionVerified) windowNote =', 'if (false) windowNote ='],
  droppedNotice: ['mac-safety.mjs', 'result.notices = [...result.notices ?? [], MAC_SELECTION_DROPPED_NOTICE];', '/* omit the dropped selection notice */'],
  openURL: ['relay.mjs', "const confirmed = typeof shownPath === 'string' && [openedFile.path, openedFile.real].includes(shownPath);", 'const confirmed = shownPath === undefined || [openedFile.path, openedFile.real].includes(shownPath);'],
  openHandle: ['relay.mjs', "...(!state.isError && confirmed ? [{ type: 'text', text: promptNotice((pictured ?", "...(!state.isError ? [{ type: 'text', text: promptNotice((pictured ?"],
  number: ['relay.mjs', 'if (selected.windowNumber === undefined)', 'if (false)'],
  observation: ['relay.mjs', 'if (!confirmedBrowser && selectedWindow && selectionVerified', 'if (!nativeMac && !confirmedBrowser && selectedWindow && selectionVerified'],
  epoch: ['mac-safety.mjs', 'const nextEpoch = () => {\n    selectedAppWindow = undefined;', 'const nextEpoch = () => { /* retain selection */'],
  meta: ['relay.mjs', "if (name === 'open_file' && openedApp)", "if (name === 'open_file' && openedApp && !result.isError)"],
  handoff: ['relay.mjs', 'await nativeSession.selectWindow(openedFile.selection, () => current({ handoff: false }), selectionRecovery());', 'await nativeSession.selectWindow(openedFile.selection, current, selectionRecovery());'],
  open: ['relay.mjs', 'await nativeSession.selectWindow(openedFile.selection, () => current({ handoff: false }), selectionRecovery());', '/* lost opened window binding */'],
};
const nativeMutations = {
  process: ['if let bound = args["boundProcess"] as? DriverObject { identity["processStart"] = bound["processStart"] }', '/* lost bound process start */'],
  duplicates: ['let matches = root.nodes("AXWindows").prefix(64).filter { localFile($0.text("AXDocument")) == localFile(url) }\n                if matches.count == 1 {', 'let matches = root.nodes("AXWindows").prefix(64).filter { localFile($0.text("AXDocument")) == localFile(url) }\n                if matches.count > 1 { throw LocalToolError("Expected exactly one matching window") }\n                if matches.count == 1 {'],
  fallback: ['} catch let error as LocalToolError where !error.selectionCritical {', '} catch let error as LocalToolError where false && !error.selectionCritical {'],
  critical: ['where !error.selectionCritical {', 'where true {'],
  cap: ['root.nodes("AXWindows").prefix(64).filter', 'root.nodes("AXWindows").filter'],
  number: ['if driverInteger((result["identity"] as? DriverObject)?["windowNumber"]) != nil { return result }', 'return result'],
};
let hook, relaySource, mutationApplied = false;
if (process.env.GSW1_MUTANT || process.env.GSW1_NATIVE_MUTANT) {
  const native = nativeMutations[process.env.GSW1_NATIVE_MUTANT];
  const [file, before, after] = native ? ['mac-driver/build.mjs', "  const codes = Object.entries(DRIVER_CODES)", "  if (!body.includes(" + JSON.stringify(native[0]) + ")) throw Error('native mutation anchor');\n  body = body.replace(" + JSON.stringify(native[0]) + ", " + JSON.stringify(native[1]) + ");\n  const codes = Object.entries(DRIVER_CODES)"] : mutations[process.env.GSW1_MUTANT];
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/' + file, import.meta.url).href) return loaded;
    assert.ok(String(loaded.source).includes(before), 'mutation anchor'); mutationApplied = true;
    let source = String(loaded.source).replace('  const body = [...names', native ? '  let body = [...names' : '  const body = [...names').replace(before, after);
    if (process.env.GSW1_MUTANT === 'release') source = source.replace('if (selectedAppWindow === selection) selectedAppWindow = undefined;', '/* retain refused carry */');
    if (process.env.GSW1_MUTANT === 'other') source = source
      .replace('if (!confirmedBrowser && selectedWindow && selectionVerified', 'if (!nativeMac && !confirmedBrowser && selectedWindow && selectionVerified')
      .replace('if (guardStop && window && selectedWindow && window.app !== selectedWindow.app)', 'if (!nativeMac && guardStop && window && selectedWindow && window.app !== selectedWindow.app)')
      .replace('if (!nativeMac) windowNote = `Sleight: selected window not observed.', 'windowNote = `Sleight: selected window not observed.');
    if (file === 'relay.mjs') relaySource = source;
    return { ...loaded, source };
  } });
}
const { createMacDriverClient } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
const { macLeaseTarget } = await import('../plugins/sleight/lib/mac-safety.mjs');
const { nativeLocal, nativeToolsSkip } = await import('./fixtures/mac-driver-tools.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
hook?.deregister();
if (hook) assert.equal(mutationApplied, true, 'requested mutation reached production source');
const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');

// Projection of gkb1d-live/native-haiku-textedit-two-windows-G-r1/observations/tasks/
// textedit-two-windows/trace-81024.jsonl and transcript.jsonl T91, T96, T122.
// CG inventory fields, including processStart, come from trace row 12's toolSurface.
// select_window T91 records pid and windowNumber only; the boundProcess echo is new plumbing.
// Document paths are replaced by private fixtures. Window-drag's trace has the same shape.
const sourceWindow = { app: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 81002,
  processStart: '1794649960.466384', windowId: '1136553', title: 'Source-8417f504.txt',
  // The trace returned only Target's bounds. Reuse that recorded geometry for
  // this projection; no claim is made about Source's live position.
  bounds: { x: 752, y: 49, width: 720, height: 560 }, identityVerified: true,
  identityCorroboration: 'pid-bounds-ax-title', windowSubrole: 'AXStandardWindow',
  hidden: false, minimized: false, onScreen: true };
// Read the relay's private state after each real transport reply, without exporting it in the plugin.
test('window21 native standalone window acquisition carries the same state as the split pair', { skip: replWorkerSkip, timeout: 20000 }, async t => {
  const url = new URL('../plugins/sleight/lib/relay.mjs?window21', import.meta.url);
  const hook = registerHooks({ load(id, context, next) {
    const result = next(id, context);
    if (id !== url.href) return result;
    return { ...result, source: String(result.source).replace('return { access, glideAppRoute,', `return {
      state: handle => ({ shown: [...lastShown], lease: leaseWindow, handle: handleBundles.get(handle),
        selector: handleSelectors.get(handle), origin: handleOrigins.get(handle), recoveryTarget,
        cached: selectorWindows.get(handleSelectors.get(handle)), selectedWindow, selectionVerified }),
      access, glideAppRoute,`) };
  } });
  const instrumented = await import(url.href).finally(() => hook.deregister());
  const title = JSON.stringify(sourceWindow.title);
  async function run(code, { split, child, ambiguous, fail, setup, handle = 'editor' } = {}) {
    const protectedWindows = [], checked = [];
    const probe = { createRelay: instrumented.createRelay, child, ambiguous, options: {
      hand: { protect(w) { if (w?.title) protectedWindows.push(w.title); }, result() {}, hide() {}, admit() {}, answered() {}, approval() {}, close() {} },
      windowIdentity: w => {
        checked.push([w.title, w.windowNumber]);
        return { status: 'ok', appId: w.appId, title: w.title, url: w.url, epoch: 1, window: 1,
          matches: 1, pid: sourceWindow.pid, processStart: 123, windowNumber: Number(sourceWindow.windowId) };
      },
    } };
    const f = await baseFixture(t, false, { probe });
    if (setup) await f.js(setup);
    if (split) await f.select();
    if (fail) f.faults('getAXState', Object.assign(Error('fixture'), { code: 'WINDOW_NOT_FOUND' }));
    const result = await f.js(code);
    assert.equal(!!result.isError, !!(fail || ambiguous), plain(result).slice(-400));
    const state = f.relay.state(handle);
    const summary = { ...state, checked, protectedWindows, raised: f.raised, reads: f.nativeReads.map(r => r.window.windowId) };
    return JSON.parse(JSON.stringify(summary, (k,v) => typeof v === 'string' ? v.replaceAll(f.root, '<root>') : v));
  }
  const bare = 'let editor = await cua.getApp("TextEdit");';
  const named = 'let editor = await cua.getApp("TextEdit", {window: ' + title + '});';
  const pair = await run(bare, { split: true });
  const one = await run(named);
  assert.ok(pair.selectionVerified && pair.lease && pair.handle && pair.shown.length && pair.protectedWindows.length);
  for (const field of Object.keys(pair)) await t.test(field, () => assert.deepEqual(one[field], pair[field]));
  await t.test('selected child', async () => {
    const child = await run(bare, { split: true, child: true });
    assert.ok(child.lease.selectedParent);
    assert.deepEqual(await run(named, { child: true }), child);
  });
  await t.test('const, alternate handle and computed title', async () => {
    const state = await run('const doc = await cua.getApp("TextEdit", {window: wanted});',
      { setup: 'const wanted = ' + title, handle: 'doc' });
    assert.deepEqual(state, pair);
  });
  await t.test('windowId', async () => {
    const number = sourceWindow.windowId;
    const direct = await run('let editor = await cua.getApp({windowId:' + number + '});');
    const option = await run('let editor = await cua.getApp("TextEdit", {windowId:' + number + '});');
    assert.ok(direct.handle);
    assert.deepEqual(option, direct);
  });
  for (const reason of ['ambiguous','fail']) await t.test(reason, async () => {
    const state = await run(named, { [reason]: true });
    assert.equal(state.selectedWindow, undefined);
    assert.equal(state.selectionVerified, false);
    assert.equal(state.handle, undefined);
  });
  await t.test('action in same cell', async () => {
    const state = await run(named + ' await editor.pressKey("Escape");');
    assert.deepEqual(state.raised, [sourceWindow.windowId]);
    assert.equal(state.lease.title, sourceWindow.title);
    assert.equal(state.selectionVerified, false, 'the mixed call is not a standalone acquisition');
  });
});

const targetWindow = { ...sourceWindow, windowId: '1136555', title: 'Target-8417f504.txt',
  bounds: { x: 752, y: 49, width: 720, height: 560 } };

const recordings = [
  { name: 'two-windows', source: sourceWindow, target: targetWindow },
  // window-drag trace toolSurface: pid/start/Target bounds. T17/T26: Source id/title.
  { name: 'window-drag', source: { ...sourceWindow, pid: 85454, processStart: '1794650598.608240',
    windowId: '1136782', title: 'Source-38ccf151.txt' },
    target: { ...targetWindow, pid: 85454, processStart: '1794650598.608240', windowId: '1136783', title: 'Target-38ccf151.txt' } },
];
async function baseFixture(t, realClient, { probe, closeOnOpen = false, noNumber = false, stopControl = false, errorMeta = false, fallbackOpen = false, realLease = false, nativeChecks = true, selectionCanary, recording = recordings[0] } = {}) {
  const sourceWindow = recording.source, targetWindow = recording.target;
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gsw1-')));
  const path = join(root, sourceWindow.title); writeFileSync(path, 'source');
  let leaseNow = 1000, blockedApp;
  const appAcquires = [], relayAppChecks = [];
  const lease = realLease ? new InputLease({ directory: join(root, 'leases'), ownerProcess: null, now: () => leaseNow }) : undefined;
  if (lease) {
    const acquire = lease.acquire.bind(lease);
    lease.acquire = (...args) => { if (args[1] === 'app') appAcquires.push(args[0]); return acquire(...args); };
  }
  let windows = [structuredClone(targetWindow), structuredClone(sourceWindow)], readId = 0;
  const calls = [], nativeReads = [], raised = []; let fault, observation;
  const faults = (method, error, remaining = 1) => { fault = { method, error, remaining }; };
  const documentURL = window => window.title === 'Untitled' ? null : pathToFileURL(join(root, window.title)).href;
  const selection = window => ({ ok: true, target: { app: window.app, appId: window.bundleId,
    title: window.title, url: documentURL(window) },
    identity: { pid: window.pid, windowNumber: noNumber ? null : Number(window.windowId), processStart: window.processStart } });
  const request = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') {
      let found = typeof params.selector === 'object' ? windows.filter(w => w.windowId === params.selector.windowId)
        : windows.filter(w => [w.app, w.bundleId].includes(params.selector));
      if (!found.length) throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      const w = found[0];
      // resolveApp's CG inventory has no AX corroboration (DriverInventory.state).
      return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, running: true },
        windows: found.map(window => ({ ...window, identityVerified: false })) };
    }
    if (method === 'verifyWindowIdentity') {
      const window = windows.find(w => w.windowId === params.windowId);
      if (!window) throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      return { window };
    }
    if (method === 'getAXState') {
      const window = observation ?? windows.find(w => w.windowId === params.windowId);
      const result = { window, text: `Window: "${window.title}", App: ${window.app}.\n` +
        (probe?.child ? '0 sheet Confirm' : `0 standard window ${window.title}` + (documentURL(window) ? `, URL: ${documentURL(window)}` : '')),
      readId: ++readId, truncated: false };
      nativeReads.push(structuredClone(result));
      return result;
    }
    if (method === 'localTool') {
      const [script, args] = params.args;
      if (script === 'open-file-window.js' && fallbackOpen) return { ok: true };
      if (script === 'select-window.js' || script === 'open-file-window.js') {
        if (probe?.ambiguous) return { ok: false, error: 'Expected exactly one matching window, found 2.' };
        const window = windows.find(w => w.bundleId === sourceWindow.bundleId &&
          (args.title ? w.title === args.title : w.title === args.path?.split('/').at(-1)));
        // The native helper refuses a title it cannot find before its gated AXRaise and AXMain (DriverTools.swift).
        if (!window && script === 'select-window.js') return { ok: false, error: 'Expected exactly one matching window, found 0.' };
        if (!window) {
          const opened = { ...sourceWindow, windowId: '1136557', title: args.path.split('/').at(-1) };
          windows.unshift(opened); return { ok: true };
        }
        const result = selection(window);
        if (script === 'select-window.js') raised.push(window.windowId);
        if (stopControl) assert.equal(args.boundProcess.processStart, window.processStart);
        if (script === 'open-file-window.js' && closeOnOpen) windows = windows.filter(w => w.windowId !== window.windowId);
        return result;
      }
    }
    if (probe && method === 'pressKey') return { window: windows.find(w => w.windowId === params.windowId), delivery: 'sent-verified' };
    if (method === 'personState') return { token: 'fixture', personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    assert.fail(method);
  };
  const build = 'b'.repeat(64);
  const wireDriver = realClient ? createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build,
    spawn() {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const r = JSON.parse(bytes); done();
        Promise.resolve(r.method === 'ping' ? { protocol: r.protocol, apiVersion: 2, build,
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'localTool', 'rendererRestore'] }
          : request(r.method, r.params)).then(result => child.stdout.write(JSON.stringify({ protocol: r.protocol,
            platform: 'darwin', nonce: r.nonce, id: r.id, ok: true, result }) + '\n'), error => child.stdout.write(JSON.stringify({
            protocol: r.protocol, platform: 'darwin', nonce: r.nonce, id: r.id, ok: false,
            error: { ...DRIVER_CODES[error.code], code: error.code, message: error.message } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
    },
  }) }) : { request, ping: async () => ({ build }), close() {}, restart() {} };
  const driver = new Proxy({}, { get(_target, key) {
    if (key === 'request') return (method, ...args) => {
      if (fault?.method === method && --fault.remaining === 0) { const error = fault.error; fault = undefined; return Promise.reject(error); }
      return wireDriver.request(method, ...args);
    };
    return Reflect.get(wireDriver, key);
  } });
  const runtime = createOwnRuntime({ driver,
    ...stopControl ? { stopControl: { beginGlideStop: async () => () => {}, close() {} } } : {}, inputRegistrar: await prepareMacInputRegistrar(driver, build),
    // The permissive fixture isolates the relay's observable refusal. Production
    // still has both layers, exercised by the existing shared-lease cases.
    lease: (nativeChecks ? lease : undefined) ?? { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app: () => nativeChecks ? blockedApp : undefined, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const readSelections = [], replies = [];
  const nativeSession = new Proxy(bridge.nativeSession, { get(target, key) {
    if (key === 'reacquireReadLease') return selection => {
      readSelections.push(structuredClone(selection));
      return target.reacquireReadLease(selection);
    };
    return Reflect.get(target, key);
  } });
  const services = runtime.localServices.localTools;
  const localTools = selectionCanary ? { ...services, async call(...args) {
    const result = await services.call(...args);
    // Seed only the relay-private metadata after the native tool has rendered
    // its ordinary public result. This is not an invented AX attribute.
    const opened = result._meta?.['sleight/openedFile'];
    if (args[0] === 'open_file' && opened?.selection) opened.selection = {
      ...opened.selection, gint18SelectionCanary: selectionCanary,
    };
    return result;
  } } : services;
  const relay = (probe?.createRelay ?? createRelay)({ ...probe?.options, clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession, documentationTrust: runtime.documentationTrust,
    localTools: errorMeta ? { ...runtime.localServices.localTools, call: async () => ({ isError: true,
      content: [{ type: 'text', text: 'failed open' }], _meta: { 'sleight/openedApp': sourceWindow.bundleId,
        'sleight/openedFile': { selection: selection(sourceWindow) }, retained: true } }) } : localTools, ask: async () => 'accept',
    inputLease: lease ?? { acquire: () => 'fixture', renew() {}, release() {}, close() {} },
    permissions: { app(target) { relayAppChecks.push(target); return blockedApp; }, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, openAutoShot: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  let id = 0, buffer = ''; const pending = new Map();
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const m = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
      replies.push(structuredClone(m));
      pending.get(m.id)?.(m.result); pending.delete(m.id);
    }
  });
  const call = (name, args) => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { relay, call, path, root, calls, nativeReads, raised, readSelections, replies, runtime, bridge, faults, lease, appAcquires, relayAppChecks,
    expireLeases: () => { leaseNow += LEASE_MS + 1; }, blockApp: () => { blockedApp = 'Fixture app is blocked.'; },
    observe: w => { observation = w; }, select: async title => {
    const result = await call('select_window', { app: 'TextEdit', title: title ?? sourceWindow.title });
    assert.notEqual(result.isError, true, plain(result));
  }, js: code => call('js', { code }), windows: () => windows, replace: value => { windows = value; } };
}

for (const realClient of [false, true]) {
  test(`GINT18 g private opened selection never reaches a model reply, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const canary = 'GINT18_PRIVATE_SELECTION_71cd86f3';
    const f = await baseFixture(t, realClient, { realLease: true, selectionCanary: canary });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    assert.ok(plain(opened).includes('windowId: ' + sourceWindow.windowId + '\nWindow handle:'), plain(opened));
    assert.equal((await f.js(`var retained = ${handle};`)).isError, false);
    await f.select(targetWindow.title);
    f.expireLeases();
    const read = await f.js('await retained.getAXState({disableDiffing: true});');
    assert.equal(read.isError, false, plain(read));
    assert.ok(plain(read).includes(sourceWindow.title));
    assert.ok(plain(read).includes('windowId: ' + sourceWindow.windowId), plain(read));
    assert.equal((await f.js('nodeRepl.write(Object.keys(retained));')).isError, false);
    assert.ok(f.readSelections.some(value => value.gint18SelectionCanary === canary), 'the canary actually rides the retained private selection');
    f.blockApp();
    assert.equal((await f.js('await retained.getAXState({disableDiffing: true});')).isError, true);
    assert.ok(f.replies.length >= 6);
    assert.doesNotMatch(JSON.stringify(f.replies), /nativeSelection|gint18SelectionCanary|GINT18_PRIVATE_SELECTION_71cd86f3/,
      'all model-visible reply fields, metadata and errors exclude the private selection');
  });
  test(`GINT18 f isolated relay lease refuses a competing app lease, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await baseFixture(t, realClient, { realLease: true, nativeChecks: false });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    assert.equal((await f.js(`var relayLeaseAlias = ${handle};`)).isError, false);
    f.expireLeases();
    const other = new InputLease({ directory: f.lease.directory, ownerProcess: null, holder: 'relay-only holder', now: f.lease.now });
    t.after(() => other.close());
    other.acquire(macLeaseTarget(sourceWindow), 'app');
    const before = f.calls.length;
    const result = await f.js('await relayLeaseAlias.getAXState({disableDiffing: true});');
    assert.equal(result.isError, true, plain(result));
    assert.match(plain(result), /held by relay-only holder/);
    assert.equal(f.calls.length, before, 'relay refusal precedes the permissive native fixture');
  });
  test(`GINT18 f isolated relay app policy refuses a blocked alias read, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await baseFixture(t, realClient, { realLease: true, nativeChecks: false });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    assert.equal((await f.js(`var relayPolicyAlias = ${handle};`)).isError, false);
    const before = f.nativeReads.length;
    f.blockApp();
    const result = await f.js('await relayPolicyAlias.getAXState({disableDiffing: true});');
    assert.equal(result.isError, true, plain(result));
    assert.match(plain(result), /Fixture app is blocked/);
    assert.deepEqual(f.nativeReads.slice(before), [], 'blocked app content must never be returned by the native transport');
  });
  for (const reclaimed of [false, true]) test(`gdg1b an opened handle reacquires expired leases, reclaimed=${reclaimed}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await baseFixture(t, realClient, { realLease: true });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    await f.select(targetWindow.title);
    f.expireLeases();
    if (reclaimed) {
      const other = new InputLease({ directory: f.lease.directory, ownerProcess: null, holder: 'other session', now: f.lease.now });
      t.after(() => other.close());
      other.acquire(macLeaseTarget(sourceWindow));
      const before = f.calls.length;
      const denied = await f.js(`await ${handle}.getAXState({disableDiffing: true});`);
      assert.equal(denied.isError, true, plain(denied));
      assert.match(plain(denied), /held by other session/);
      assert.equal(f.calls.length, before, 'a successor blocks the read before driver dispatch');
      other.release();
    }
    const before = f.calls.filter(([m]) => m === 'localTool').length, acquired = f.appAcquires.length;
    const result = await f.js(`await ${handle}.getAXState({disableDiffing: true});`);
    assert.equal(result.isError, false, plain(result));
    assert.ok(plain(result).includes(sourceWindow.title), plain(result));
    assert.ok(f.appAcquires.length > acquired, 'the relay reacquires its app lease');
    assert.equal(f.calls.filter(([m]) => m === 'localTool').length, before, 'recovery posts no selection input');
  });
  test(`gdg1b an opened handle checks the blocked app before any driver call, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await baseFixture(t, realClient, { realLease: true });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    const alias = await f.js(`var openedAlias = ${handle};`);
    assert.equal(alias.isError, false, plain(alias));
    const before = f.calls.length, checks = f.relayAppChecks.length, leases = f.appAcquires.length;
    f.blockApp();
    const result = await f.js('await openedAlias.getAXState({disableDiffing: true});');
    assert.equal(result.isError, true, plain(result));
    assert.match(plain(result), /Fixture app is blocked/);
    assert.ok(f.relayAppChecks.length > checks, 'the relay checks the handle app, independently of the native guard');
    assert.equal(f.calls.length, before);
    assert.equal(f.appAcquires.length, leases, 'a blocked app gets no lease');
  });
  test(`gdg1b lease recovery keeps the opened process identity, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await baseFixture(t, realClient, { realLease: true });
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    f.expireLeases();
    f.replace(f.windows().map(w => w.windowId === sourceWindow.windowId ? { ...w, processStart: 'replacement process' } : w));
    const reads = f.calls.filter(([m]) => m === 'getAXState').length;
    const result = await f.js(`await ${handle}.getAXState({disableDiffing: true});`);
    assert.equal(result.isError, true, plain(result));
    // D157 deleted the parent's identity request before the read. The read itself stays bound to the opened process,
    // which the helper checks (strip1a: process start and PID remain).
    const sent = f.calls.filter(([m]) => m === 'getAXState').slice(reads);
    assert.ok(sent.every(([, params]) => params.processStart === sourceWindow.processStart), JSON.stringify(sent));
  });
  // D120: the latch that refused select_window after input with unknown delivery is retired (D112). Selection
  // continues by the requested title; a window that input closed or renamed is refused with nothing raised.
  test(`gdg1 local selection after unknown delivery selects the unchanged window and refuses a closed or renamed one, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    let f = await baseFixture(t, realClient);
    for (const w of [sourceWindow, targetWindow]) await f.js(`var w${w.windowId} = await cua.getApp({windowId: "${w.windowId}"});`);
    await f.runtime.safety.inputForWindows([sourceWindow, targetWindow], async () => ({ delivery: 'unknown' }));
    await f.select(); assert.deepEqual(f.raised, [sourceWindow.windowId]);
    for (const change of ['closed', 'retitled']) {
      f = await baseFixture(t, realClient);
      for (const w of [sourceWindow, targetWindow]) await f.js(`var w${w.windowId} = await cua.getApp({windowId: "${w.windowId}"});`);
      await f.runtime.safety.inputForWindows([sourceWindow, targetWindow], async () => {
        f.replace(change === 'closed' ? f.windows().filter(w => w.windowId !== sourceWindow.windowId)
          : f.windows().map(w => w.windowId === sourceWindow.windowId ? { ...w, title: 'Other document.txt' } : w));
        return { delivery: 'unknown' };
      });
      const result = await f.call('select_window', { app: 'TextEdit', title: sourceWindow.title });
      assert.equal(result.isError, true, change + ': ' + plain(result));
      assert.match(plain(result), /Expected exactly one matching window, found 0/, change);
      assert.deepEqual(f.raised, [], change);
    }
  });
  test(`gdg1 an opened Glide handle reads its non-main window without selection, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await baseFixture(t, realClient);
    const opened = await f.call('open_file', { app: 'TextEdit', path: f.path });
    const handle = /Window handle: `([^`]+)`/.exec(plain(opened))?.[1];
    assert.ok(handle, plain(opened));
    await f.select(targetWindow.title);
    const before = f.calls.filter(([m]) => m === 'localTool').length;
    const result = await f.js(`await ${handle}.getAXState({disableDiffing: true});`);
    assert.equal(result.isError, false, plain(result));
    assert.ok(plain(result).includes(sourceWindow.title), plain(result));
    assert.equal(f.calls.filter(([m]) => m === 'localTool').length, before);
  });
}

test('GINT18 g every target or selection alias spread has an explicit privacy trace', t => {
  const source = readFileSync(new URL('../plugins/sleight/lib/relay.mjs', import.meta.url), 'utf8');
  const roots = new Set(['target', 'expected', 'leaseWindow', 'selectedWindow']);
  const inventory = (text, names = roots) => {
    const ast = parseModule(text, { next: true, ranges: true }), observed = [];
    const rooted = node => node?.type === 'Identifier' ? names.has(node.name)
      : node?.type === 'MemberExpression' && rooted(node.object);
    const visit = (node, parent) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'SpreadElement' && rooted(node.argument)) {
        assert.equal(parent?.type, 'ObjectExpression');
        const [start, end] = parent.range ?? [parent.start, parent.end];
        assert.ok(Number.isInteger(start) && Number.isInteger(end));
        observed.push(text.slice(start, end).replace(/\s+/g, ' '));
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
          for (const child of value) if (child?.type) visit(child, node);
        } else if (value?.type) visit(value, node);
      }
    };
    visit(ast);
    return observed.sort();
  };
  // Five opened-call objects remain in parent identity checks/selection state.
  // Two drag-read objects and three admission objects feed private identity
  // providers. The next two are inside !nativeRuntime's guard serialization.
  // The final Windows target is freshly parsed from the public window header.
  const audited = [
    '{ ...target, windowNumber: leaseWindow.selectedParent.windowNumber, nativeIdentity: leaseWindow.nativeIdentity }',
    '{ ...target, nativeIdentity: identity, windowNumber: value.identity.windowNumber }',
    '{ ...target, windowNumber: value.identity.windowNumber }',
    '{ ...target, nativeIdentity: identity }',
    '{ ...target, windowNumber: identity.windowNumber, nativeIdentity: identity }',
    '{ ...target, windowNumber: number }', '{ ...target, windowNumber: number }',
    '{ ...target, tabCertificate: true }',
    '{ ...target.selectedParent, nativeIdentity: target.nativeIdentity, identityRequired: true }',
    '{ ...target, windowNumber: selectedWindow.windowNumber }',
    '{ ...target, nativeIdentity: admitted }',
    '{ ...target, windowNumber: tabAdmission.baseline.windowNumber, nativeIdentity: tabAdmission.baseline }',
    '{ ...target, appId: action.window.image }',
    // The note's intended window. The note prints its title, app and address, nothing else.
    '{ ...selectedWindow, url: selectedWindow.url ?? null }',
    // expected feeds private identity verification and guarded continuation.
    // leaseWindow feeds certified drag-read bookkeeping.
    '{ ...expected, allowUnfocused: true }',
    '{ ...expected, windowNumber: observed.windowNumber }',
    '{ ...expected, nativeIdentity: undefined }',
    '{ ...expected, nativeIdentity: undefined, windowNumber: expected.nativeIdentity.windowNumber }',
    '{ ...leaseWindow, windowNumber: number }',
  ];
  const audit = (text, names = roots) => assert.deepEqual(inventory(text, names), audited.slice().sort(),
    'a new or changed spread requires its privacy trace to be revisited');
  audit(source);
  for (const alias of ['expected', 'leaseWindow', 'selectedWindow']) {
    const oracle = names => {
      audit(source, names);
      assert.throws(() => audit(source + '\nconst gint19AliasProbe = { ...' + alias + ' };', names), assert.AssertionError);
    };
    oracle(roots);
    assert.throws(() => oracle(new Set([...roots].filter(name => name !== alias))), assert.AssertionError);
    t.diagnostic('mutant=omit-' + alias + '-inventory control=PASS mutantOracle=FAIL');
  }
  // Every selectedWindow spread has to reach the inventory, as the injected probe and omission mutant verify.
  // The offer is copied into the private handle after the acquire read and
  // the window lease agree. The canary test above covers the routed copy.
  assert.match(source, /if \(confirmed\) \{\s*try \{\s*nativeSelection = own \? structuredClone\(own\)/);
  assert.match(source, /nativeMac && confirmed \? \{ nativeSelection \}/);
  const guardStart = source.indexOf("if (!nativeRuntime && typeof originalCode === 'string')");
  const guardEnd = source.indexOf('if (nativeRuntime)', guardStart);
  assert.ok(guardStart > 0 && guardEnd > guardStart);
  for (const fragment of ['const closeWindow = admitted ?', 'tabAdmission?.nativeTab'])
    assert.ok(source.slice(guardStart, guardEnd).includes(fragment), fragment);
  assert.ok(source.includes('const target = windowFromText(action.text);'));
});

for (const recording of recordings) for (const realClient of [false, true]) {
  const sourceWindow = recording.source, targetWindow = recording.target;
  const fixture = (t, realClient, options = {}) => baseFixture(t, realClient, { ...options, recording });
  test(`select_window carries through repeated getApp until another app, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient); await f.select();
    for (const selector of ['TextEdit', 'com.apple.TextEdit']) {
      const r = await f.js(`var app = await cua.getApp(${JSON.stringify(selector)});`);
      assert.equal(r.isError, false, plain(r)); assert.ok(plain(r).includes(`Window: "${sourceWindow.title}"`), plain(r));
      assert.ok(plain(r).includes(`Bound to selected window: ${sourceWindow.title}`), plain(r));
      assert.match(plain(r), /select_window or getApp\(\{windowId\}\)/);
    }
    f.replace([...f.windows(), { ...targetWindow, app: 'Other', bundleId: 'org.example.Other', pid: 9000, windowId: '9000' }]);
    const other = await f.js('var other = await cua.getApp("Other");');
    assert.equal(other.isError, false, plain(other)); assert.match(plain(other), /App: Other/);
    const back = await f.js('var back = await cua.getApp("TextEdit");');
    assert.ok(plain(back).includes(`Window: "${targetWindow.title}"`), plain(back));
    assert.doesNotMatch(plain(other), /selected window|select_window|Bound to/);
    await f.select(targetWindow.title);
    assert.ok(plain(await f.js('var last = await cua.getApp("TextEdit");')).includes(`Window: "${targetWindow.title}"`));
  });
  // D157: a closed, relaunched or replaced selected window no longer refuses; getApp acquires what the app has now.
  for (const change of ['pid', 'processStart', 'bundleId']) test(`selected window ${change} refuses, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient); await f.select();
    f.replace(f.windows().map(w => w.windowId === sourceWindow.windowId ? { ...w, [change]: change === 'pid' ? 999 : 'replacement' } : w));
    const before = f.calls.filter(([m]) => m === 'getAXState').length;
    const result = await f.js('var app = await cua.getApp("TextEdit");');
    assert.equal(result.isError, true, plain(result)); assert.match(plain(result), /IDENTITY_CHANGED/);
    assert.match(plain(result), /select_window/);
    assert.equal(f.calls.filter(([m]) => m === 'getAXState').length, before);
  });
  for (const untitled of [false, true]) test(`new open drops carry, untitled=${untitled}, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient);
    if (untitled) f.replace(f.windows().map(w => w.windowId === targetWindow.windowId ? { ...w, title: 'Untitled' } : w));
    await f.select(untitled ? 'Untitled' : targetWindow.title);
    const path = join(f.root, 'New.txt'); writeFileSync(path, 'new');
    const result = await f.call('open_file', { app: 'TextEdit', path });
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /Opened/); assert.match(plain(result), /Window: "New.txt"/);
    assert.doesNotMatch(plain(result), /Untitled|Target-/);
  });
  test(`error metadata is stripped before isError, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
    const f = await fixture(t, realClient, { errorMeta: true });
    const r = await f.call('open_file', { app: 'TextEdit', path: f.path });
    assert.equal(r.isError, true, plain(r)); assert.deepEqual(r._meta, { retained: true });
    assert.equal(f.calls.filter(([m]) => m === 'getAXState').length, 0);
  });
  // D157: the parent no longer refuses a closed selection, and no longer drops the carry when another app is acquired
  // (the relay still does, above). A closed selected window falls back to the app's remaining window.
  test(`parent getApp falls back when the selected window closed, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
    const f = await fixture(t, realClient); await f.select(); f.replace([targetWindow]);
    assert.equal((await f.runtime.safety.request('getApp', { selector: 'TextEdit' })).window.windowId, targetWindow.windowId);
  });
  // D157 deleted the second resolveApp for the selected window, so no selected-window stage is left to fault.
  for (const [method, remaining, stage] of [['resolveApp', 1, 'name'],
    ['verifyWindowIdentity', 1, 'AX-proof'], ['getAXState', 1, 'read']]) {
    for (const code of ['DEADLINE_EXCEEDED', 'AX_TIMEOUT', 'APP_POLICY', 'IDENTITY_UNVERIFIED'])
      test(`getApp error reports dropped selection once, ${stage}/${code}, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
        const f = await fixture(t, realClient); await f.select();
        f.faults(method, Object.assign(Error(code + ' original'), { code }), remaining);
        assert.equal((await f.js('var failed = await cua.getApp("TextEdit");')).isError, true);
        const recovered = await f.js('var recovered = await cua.getApp("TextEdit");');
        assert.equal(recovered.isError, false, plain(recovered));
        assert.match(plain(recovered), /Window: "Target-/);
        assert.equal(plain(recovered).split('Earlier window selection was dropped after getApp failed; use select_window again.').length - 1, 1);
        assert.doesNotMatch(plain(await f.js('var again = await cua.getApp("TextEdit");')), /Earlier window selection was dropped/);
      });
  }
  test(`another app cannot consume a dropped selection notice, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient); await f.select();
    f.faults('getAXState', Object.assign(Error('AX_TIMEOUT'), { code: 'AX_TIMEOUT' }));
    assert.equal((await f.js('var failed = await cua.getApp("TextEdit");')).isError, true);
    f.replace([...f.windows(), { ...targetWindow, app: 'Other', bundleId: 'org.example.Other', pid: 9000, windowId: '9000' }]);
    assert.doesNotMatch(plain(await f.js('var other = await cua.getApp("Other");')), /Earlier window selection was dropped/);
    assert.match(plain(await f.js('var recovered = await cua.getApp("TextEdit");')), /Earlier window selection was dropped/);
  });
  test(`new selection and lifecycle clear a dropped selection notice, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
    for (const kind of ['selection', 'endTurn', 'reset', 'revoke', 'stop']) {
      const f = await fixture(t, realClient);
      await f.select();
      if (kind === 'selection') await f.js('var selected = await cua.getApp("TextEdit");');
      f.faults('getAXState', Object.assign(Error('AX_TIMEOUT'), { code: 'AX_TIMEOUT' }));
      assert.equal((await f.js('var failed = await cua.getApp("TextEdit");')).isError, true);
      if (kind === 'selection') {
        // A new selection is still input, so first deliver the recovery read
        // required by the existing outcome guard. A plain read keeps the note.
        assert.doesNotMatch(plain(await f.js('await selected.getAXState({ disableDiffing: true });')), /Earlier window selection was dropped/);
        await f.select();
      } else if (kind === 'stop') await f.runtime.stopEngine();
      else if (kind === 'revoke') await f.runtime.safety.revoke(['com.apple.TextEdit']);
      else await f.runtime.safety[kind]();
      assert.doesNotMatch(plain(await f.js('var after = await cua.getApp("TextEdit");')), /Earlier window selection was dropped/);
    }
  });
  for (const code of ['USER_STOPPED', 'REPL_CELL_ENDED', 'DEADLINE_EXCEEDED', 'AX_TIMEOUT', 'APP_POLICY']) {
    for (const stage of ['resolveApp', 'verifyWindowIdentity']) test(`carry rethrows ${code} at ${stage}, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
      const f = await fixture(t, realClient); await f.select();
      f.faults(stage, Object.assign(Error(code + ' original'), { code }));
      const error = await f.runtime.safety.request('getApp', { selector: 'TextEdit' }).then(() => assert.fail('expected refusal'), error => error);
      assert.equal(error.code, code); assert.equal(error.message, code + ' original');
    });
  }
  test(`numberless selection succeeds without carry, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient, { noNumber: true });
    await f.select(targetWindow.title); await f.select();
    assert.match(plain(await f.call('select_window', { app: 'TextEdit', title: sourceWindow.title })), /without a window number/);
    const result = await f.js('var app = await cua.getApp("TextEdit");');
    assert.equal(result.isError, false, plain(result)); assert.match(plain(result), /Window: "Target-/);
    assert.doesNotMatch(plain(result), /Bound to|selected window not observed/);
  });
  test(`differing observation releases carry, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient); await f.select();
    await f.js('var selected = await cua.getApp("TextEdit");');
    await f.js(`var otherWindow = await cua.getApp({windowId: "${targetWindow.windowId}"});`);
    assert.match(plain(await f.js('var after = await cua.getApp("TextEdit");')), /Window: "Target-/);
  });
  test(`a differing handle read releases carry, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient);
    await f.js('var otherWindow = await cua.getApp("TextEdit");');
    await f.select(); await f.js('var selected = await cua.getApp("TextEdit");');
    const different = await f.js('await otherWindow.getAXState();');
    assert.equal(different.isError, false, plain(different));
    assert.match(plain(await f.js('var after = await cua.getApp("TextEdit");')), /Window: "Target-/);
  });
  test(`Stop turn end reset and revoke release carry, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
    const f = await fixture(t, realClient);
    for (const end of [() => f.runtime.safety.endTurn(), () => f.runtime.safety.reset(), () => f.runtime.safety.revoke(['com.apple.TextEdit']), () => f.runtime.stopEngine()]) {
      await f.select(); await end();
      const result = await f.runtime.safety.request('getApp', { selector: 'TextEdit' });
      assert.equal(result.window.windowId, targetWindow.windowId);
    }
  });
  test(`local Stop plumbing sends boundProcess, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
    const f = await fixture(t, realClient, { stopControl: true }); await f.select();
    const payload = f.calls.find(([m, p]) => m === 'localTool' && p.args[0] === 'select-window.js')[1].args[1];
    assert.equal(payload.boundProcess.processStart, sourceWindow.processStart);
  });
  for (const previousSelection of [false, true]) test(`open_file acquires the present non-main document, previousSelection=${previousSelection}, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient);
    if (previousSelection) await f.select(targetWindow.title);
    const result = await f.call('open_file', { app: 'TextEdit', path: f.path });
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /Opened/); assert.ok(plain(result).includes(`Window: "${sourceWindow.title}"`), plain(result));
    assert.doesNotMatch(plain(result), /can't confirm|Target-/);
  });
  for (const mode of ['no-URL', 'mismatch', 'match']) test(`fallback open confirmation ${mode}, recording=${recording.name}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await fixture(t, realClient, { fallbackOpen: true });
    if (mode === 'no-URL') f.replace([{ ...targetWindow, title: 'Untitled' }, sourceWindow]);
    if (mode === 'match') f.replace([sourceWindow, targetWindow]);
    const result = await f.call('open_file', { app: 'TextEdit', path: f.path });
    assert.equal(result.isError, false, plain(result));
    if (mode === 'match') {
      assert.match(plain(result), /Opened/);
      assert.match(plain(result), /Window handle:.*already acquired/);
      assert.doesNotMatch(plain(result), /can't confirm/);
    } else {
      assert.match(plain(result), /open unconfirmed/);
      assert.match(plain(result), /Find its window before acting/);
      assert.doesNotMatch(plain(result), /Opened|Window handle:|__sleightOpenedApp/);
      if (mode === 'no-URL') assert.match(plain(result), /no document URL/);
    }
  });
  test(`open_file refuses a document closed during selection, recording=${recording.name}, realClient=${realClient}`, { timeout: 15000 }, async t => {
    const f = await fixture(t, realClient, { closeOnOpen: true });
    const result = await f.call('open_file', { app: 'TextEdit', path: f.path });
    assert.equal(result.isError, true, plain(result));
    assert.equal(f.calls.filter(([m]) => m === 'getAXState').length, 0);
    assert.doesNotMatch(plain(result), /Opened/);
  });
}

function nativeFixture(t, { duplicate = false, noNumber = false, mainStatus, raiseStatus, rename, activates = false, beyondCap = false, recording = recordings[0] } = {}) {
  const sourceWindow = recording.source, targetWindow = recording.target;
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gsw1b-native-')));
  const path = join(root, sourceWindow.title); writeFileSync(path, 'source');
  const window = { key: 1, AXTitle: sourceWindow.title, AXDocument: pathToFileURL(path).href,
    AXPosition: [752, 49], AXSize: [720, 560], AXMain: false,
    ...mainStatus === undefined ? {} : { mainStatus }, ...raiseStatus === undefined ? {} : { raiseStatus },
    ...rename === undefined ? {} : { rename } };
  // Window/CG fields project the two-windows trace row 12 and T91.
  // Duplicate, unavailable-main, absent-CG and renamed variants perturb that recording.
  const windows = beyondCap ? [...Array.from({ length: 64 }, (_, key) => ({ key, AXTitle: targetWindow.title })), window]
    : duplicate ? [window, { ...window, key: 2 }] : [window];
  return { path, args: { op: 'open', appId: sourceWindow.bundleId, path,
    boundProcess: { pid: sourceWindow.pid, processStart: sourceWindow.processStart } },
    data: { frontPID: 9000, activates, driverIdentities: [sourceWindow],
      apps: [{ appId: sourceWindow.bundleId, name: 'TextEdit', pid: sourceWindow.pid, active: false, tree: { AXWindows: windows } }],
      cg: noNumber ? [] : [{ kCGWindowOwnerPID: sourceWindow.pid, kCGWindowLayer: 0,
        kCGWindowNumber: Number(sourceWindow.windowId), kCGWindowBounds: { X: 752, Y: 49, Width: 720, Height: 560 } }] } };
}
for (const recording of recordings) {
test(`native recorded ${recording.name} open echoes bound processStart`, { skip: nativeToolsSkip }, t => {
  const f = nativeFixture(t, { recording });
  const r = nativeLocal('open-file-window.js', f.args, f.data);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.identity.processStart, recording.source.processStart);
  assert.equal(r.result.identity.windowNumber, Number(recording.source.windowId));
  assert.deepEqual(r.events.filter(e => ['action', 'main', 'open'].includes(e[0])), [['action', 1, 'AXRaise'], ['main', 1]]);
});
for (const scenario of ['duplicate', 'noNumber', 'mainStatus', 'raiseStatus', 'minimized', 'ambiguousCG', 'beyondCap']) {
  test(`native ${recording.name} open falls back for ${scenario}`, { skip: nativeToolsSkip }, t => {
    const f = nativeFixture(t, { recording, [scenario]: ['mainStatus', 'raiseStatus'].includes(scenario) ? -1 : true });
    if (scenario === 'minimized') Object.assign(f.data.apps[0].tree.AXWindows[0], { AXMinimized: true, raiseStatus: -1 });
    if (scenario === 'ambiguousCG') f.data.cg.push({ ...f.data.cg[0], kCGWindowNumber: Number(recording.source.windowId) + 1 });
    const r = nativeLocal('open-file-window.js', f.args, f.data);
    assert.equal(r.result.ok, true, JSON.stringify(r));
    assert.equal(r.result.identity, undefined, JSON.stringify(r));
    assert.equal(r.events.filter(e => e[0] === 'open').length, 1, JSON.stringify(r));
    if (scenario === 'beyondCap') assert.equal(r.events.filter(e => e[0] === 'action').length, 0);
  });
}
for (const scenario of ['rename', 'activates', 'activates-main-false', 'process-change']) {
  test(`native ${recording.name} open refuses ${scenario}`, { skip: nativeToolsSkip }, t => {
    const f = nativeFixture(t, scenario === 'activates-main-false' ? { recording, activates: true, mainStatus: -1 }
      : { recording, [scenario]: scenario === 'rename' ? 'Replacement' : true });
    if (scenario === 'process-change') f.data.driverIdentities = [recording.source, { ...recording.source, processStart: 'replacement' }];
    const r = nativeLocal('open-file-window.js', f.args, f.data);
    assert.equal(r.result.ok, false, JSON.stringify(r));
    assert.match(r.result.error, /identity changed|foreground|process changed/);
    assert.equal(r.events.filter(e => e[0] === 'open').length, 0);
  });
}

}

test('open selection uses the completed-action handoff fence', async () => {
  const source = relaySource ?? readFileSync(new URL('../plugins/sleight/lib/relay.mjs', import.meta.url), 'utf8');
  const statement = source.match(/await nativeSession\.selectWindow\(openedFile\.selection,[^\n]+/)[0];
  const states = [];
  const current = ({ handoff = true } = {}) => { states.push(handoff); if (handoff) throw Error('handoff pending'); };
  const run = new Function('nativeSession', 'openedFile', 'current', 'selectionRecovery', `return (async () => { ${statement} })()`);
  await run({ selectWindow: async (_selection, check) => check() }, { selection: {} }, current, () => '');
  assert.deepEqual(states, [false]);
});
