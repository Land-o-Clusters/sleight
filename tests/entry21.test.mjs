import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import assert from 'node:assert/strict';
import { fixturePid, parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { normalizeRuntimeCell } from '../plugins/sleight/lib/runtime-api.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';

// The real parent, relay, worker and driver client. Only the native wire is simulated.
async function pair(t, { stale, deny, stop, twin, switched, changedRows, file } = {}) {
  const titles = ['Source-bff48521.txt', 'Target-bff48521.txt'];
  const f = await parityRuntime(t, {
    answer: deny ? 'decline' : 'accept',
    nativeError(method) {
      if (stop && method === 'localTool' && f.calls.filter(c => c.method === 'localTool').length === 1)
        return { code: 'USER_STOPPED', next: 'stop-tell-user', unhealthy: false, message: 'stopped',
          delivery: 'sent-unverified', retry: 'read-first', stopRelease: 'posted', physicalEscape: true };
    },
    localReply([script, args]) {
      assert.equal(script, 'select-window.js');
      const i = file && args.url === file.request ? 0 :
        titles.findIndex(title => args.title === title || args.url === 'file:///tmp/' + title);
      if (i < 0) return { ok: false, error: 'Expected exactly one matching window' };
      return { ok: true, target: { app: 'TextEdit', appId: 'com.apple.TextEdit', title: titles[i], url: file?.selected ?? args.url },
        identity: { windowNumber: i + 101, pid: fixturePid, processStart: stale ? '111.25' : '100.25' } };
    },
    nativeRequest(method, params, base) {
      const windows = titles.map((title, i) => ({ ...base, windowId: String(i + 101), title: twin ? "Twin" : title }));
      const window = windows.find(w => w.windowId === params.windowId);
      if (method === 'resolveApp' && !params.inspectGrant)
        return { app: { id: base.bundleId, name: base.app, path: '/System/Applications/TextEdit.app',
          pid: base.pid, processStart: base.processStart, running: true },
          windows: params.selector?.windowId ? windows.filter(w => w.windowId === params.selector.windowId) : windows };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++serial, truncated: false,
        rowKeys: [[1, changedRows && serial > 1 ? 3 : 2]],
        text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window ' + window.title +
          (twin ? '' : ', URL: ' + (file?.shown ?? 'file:///tmp/' + (switched ? 'Changed.txt' : window.title))) +
          '\n\t1 ' + (changedRows ? serial === 1 ? 'menu item Coast' : 'button Full screen' : 'button Done') };
      if (method === 'pressKey' || method === 'click') return { window, readId: serial, delivery: 'sent-verified', retry: 'read-first' };
    },
  });
  let serial = 0;
  const js = async (code, error = false) => {
    const { result } = await f.call('js', { code });
    assert.equal(result.isError, error, plain(result));
    return plain(result);
  };
  const calls = method => f.calls.filter(c => c.method === method).map(c => c.params);
  return { ...f, js, calls, reads: () => calls('getAXState').map(c => c.windowId) };
}

test('late, computed, conditional, title and URL acquisitions select only when reached and stay apart', { skip: replWorkerSkip }, async t => {
  const f = await pair(t);
  const output = await f.js(`let base = "bff48521.txt", name = "Text" + "Edit";
    if (false) await cua.getApp("TextEdit", {window:"absent"});
    const a = await cua.getApp(name, {window:"Source-"+base});
    const b = await cua.getApp(name, {url:"file:///tmp/Target-"+base});
    await a.getAXState(); await b.getAXState();`);
  assert.deepEqual(f.reads(), ['101','102','101','102']);
  assert.deepEqual(f.calls('localTool').map(p => p.args[1].title ?? p.args[1].url),
    ['Source-bff48521.txt','file:///tmp/Target-bff48521.txt']);
  assert.match(output, /(?:windowId: |"window":\s*")101/);
  assert.match(output, /(?:windowId: |"window":\s*")102/);
  await f.js('await b.getAXState(); await a.getAXState()');
  assert.deepEqual(f.reads().slice(-2), ['102','101']);
  assert.equal(f.cards.length, 1);
});

test('a later second window restores labels even on a lone follow-up tree', { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { twin: true });
  const read = 'await first.getAXState({disableDiffing:true}); void 0';
  assert.match(await f.js('let first = await cua.getApp("TextEdit",{windowId:101})'), /windowId: 101\nWindow: "Twin"/);
  const single = await f.js(read);
  assert.match(single, /Window: "Twin"/);
  assert.doesNotMatch(single, /windowId:/);
  await f.js('let second = await cua.getApp("TextEdit",{windowId:102,emit:false})');
  assert.match(await f.js(read), /windowId: 101\nWindow: "Twin"/);
  assert.match(await f.js('await second.getAXState({disableDiffing:true}); void 0'), /windowId: 102\nWindow: "Twin"/);
  assert.match(await f.js(read), /windowId: 101\nWindow: "Twin"/);
});

test('reacquiring the sole window labels the acquisition and leaves the next read plain', { skip: replWorkerSkip }, async t => {
  const f = await pair(t);
  await f.js('let editor = await cua.getApp("TextEdit",{windowId:101})');
  const again = await f.js('editor = await cua.getApp("TextEdit",{windowId:100+1})');
  assert.match(again, /windowId: 101\nWindow: "Source-/);
  const follow = await f.js('await editor.getAXState({disableDiffing:true}); void 0');
  assert.match(follow, /Window: "Source-/);
  assert.doesNotMatch(follow, /windowId:/);
});

test('computed ID retains app constraint, asks native to prove the previous map again', { skip: replWorkerSkip }, async t => {
  const f = await pair(t);
  await f.js('let opts = {windowId:100+1}; let a = await cua.getApp("TextEdit", opts)');
  const result = await f.js('let b = await cua.getApp("TextEdit", opts)');
  assert.match(result, /(?:windowId: |"window":\s*")101/);
  assert.deepEqual(f.calls('getAXState').map(p => p.reuseIfUnchanged), [0,1]);
  await f.js('await cua.getApp("Wrong", opts)', true);
  assert.deepEqual(f.reads(), ['101','101']);
  assert.equal(f.cards.length, 1);
});

test('missing second window stops before the next input and never borrows the first', { skip: replWorkerSkip }, async t => {
  const f = await pair(t);
  const out = await f.js('let a = await cua.getApp("TextEdit",{window:"Source-bff48521.txt"}); ' +
    'let b = await cua.getApp("TextEdit",{window:"missing"}); await b.pressKey("Return")', true);
  assert.deepEqual(f.reads(), ['101']);
  assert.match(out, /Expected exactly one matching window/);
  assert.doesNotMatch(out, /nothing ran/i);
  assert.equal(f.calls('pressKey').length, 0);
});

for (const reason of ['stale', 'deny']) test('computed acquisition respects ' + reason, { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { [reason]: true });
  await f.js('let title = "Source-bff48521.txt"; const a = await cua.getApp("TextEdit",{window:title})', true);
  assert.equal(f.calls('localTool').length, reason === 'deny' ? 0 : 1);
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.reads(), []);
});

test('AB20 late first, second and computed app calls pass whole-cell preflight without dropping options', () => {
  const preflight = code => normalizeRuntimeCell(code, new Set(['app']), { beforeRelay: true });
  for (const code of recorded) {
    const result = preflight(code);
    assert.equal(result.fix, undefined, result.fix);
    assert.ok(result.code.includes('window'));
  }
  for (const bad of ['{window:"x",windowId:2}', '{window:"x",url:"file:///tmp/x"}',
    '{url:"https://foo"}', '{windowId:1,windowId:2}', '{window:"x",window:"y"}'])
    assert.match(preflight('await cua.getApp("TextEdit",'+bad+')').fix, /getApp/);
  assert.match(preflight('await cua.getApp("TextEdit",{window:"x"}); await app.click(null)').fix, /element/);
});

test('recorded cells send the requested windows in program order through the worker', { skip: replWorkerSkip }, async t => {
  // Only replay the API calls. No real app, delivery or task outcome is implied.
  for (const [index, code] of recorded.entries()) {
    const seen = [];
    let readId = 0, number = 0;
    const driver = { async close() {}, async restart() {}, async request(method, params) {
      if (method === 'getApp') seen.push([params.selector, params.window]);
      const window = { windowId: params.windowId ?? String(++number), pid: fixturePid,
        processStart: '100.25', bundleId: 'test.editor', app: 'Editor', title: 'Draft', identityVerified: true };
      if (method === 'getScreenshot') return { window, screenshot: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } };
      if (method === 'getApp' || method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t2 text area Draft\n\t49 button Next' };
      return { window, delivery: 'sent-verified' };
    } };
    const repl = createMacReplClient({ platform: 'darwin', driver, admit: async () => true });
    try {
      if (index === 2 || index === 6) {
        const prior = await repl.execute({ code: 'let srcApp = await cua.getApp("TextEdit"); let app = srcApp;' });
        assert.equal(prior.isError, false, plain(prior));
        seen.length = 0;
      }
      let result = await repl.execute({ code });
      if (!index && result.isError) {
        // The first Safari cell also contains a top-level return, illegal in Node's REPL.
        assert.match(plain(result), /SyntaxError/);
        assert.deepEqual(seen, []);
        result = await repl.execute({ code: code.replace('return st.state', 'st.state') });
      }
      assert.equal(result.isError, false, 'recording ' + index + '\n' + plain(result));
      const expected = [...code.matchAll(/window:\s*"([^"]+)"/g)].map(([, title]) =>
        [index < 2 ? 'Safari' : index === 6 ? 'com.apple.TextEdit' : 'TextEdit', title]);
      assert.deepEqual(seen, expected);
    } finally { await repl.close(); }
  }
});

for (const [key, spelling] of [['url', 'linked request'], ['window', 'trailing slash'], ['url', 'linked read']]) {
  test('file selection decodes once and accepts a ' + spelling, { skip: replWorkerSkip }, async t => {
    const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-entry21-')));
    const name = '100% notes.txt';
    writeFileSync(join(root, name), '');
    symlinkSync(root, join(root, 'alias'), 'dir');
    const real = pathToFileURL(join(root, name)).href;
    const link = pathToFileURL(join(root, 'alias', name)).href;
    const request = spelling === 'linked request' ? link : spelling === 'trailing slash' ? real + '/' : real;
    const file = { request, selected: real, shown: spelling === 'linked read' ? link : real };
    const f = await pair(t, { file });
    const options = '{' + key + ':' + JSON.stringify(request) + '}';
    await f.js('let a = await cua.getApp("TextEdit",' + options + '); await a.pressKey("super+s")');
    assert.equal(f.calls('pressKey').length, 1);
    file.shown = real.replace('%25', '%2525');
    assert.match(await f.js('await cua.getApp("TextEdit",' + options + ')', true), /WINDOW_NOT_FOUND/);
  });
}

for (const key of ['url', 'window']) test(key + ' refuses a swapped document on the selected window before saving', { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { switched: true });
  const out = await f.js('let a = await cua.getApp("TextEdit",{' + key + ':"file:///tmp/Source-bff48521.txt"}); await a.pressKey("super+s")', true);
  assert.match(out, /WINDOW_NOT_FOUND/);
  assert.deepEqual(f.reads(), ['101']);
  assert.deepEqual(f.calls('pressKey'), []);
});

for (const queued of [false, true]) test('physical Escape survives selection and stops later work, queued=' + queued, { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { stop: true });
  const first = 'cua.getApp("TextEdit",{window:"Source-bff48521.txt"})';
  const next = 'cua.getApp("TextEdit",{window:"Target-bff48521.txt"})';
  const { result } = await f.call('js', { code: queued ? 'await Promise.allSettled([' + first + ',' + next + '])'
    : 'try { await ' + first + ' } catch {} await ' + next });
  assert.equal(f.calls('localTool').length, 1, plain(result));
  assert.deepEqual(f.reads(), []);
  assert.match(plain(result), /USER_STOPPED/);
});

test('selection reports the actual decline', { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { deny: true });
  const out = await f.js('await cua.getApp("TextEdit",{window:"Source-bff48521.txt"})', true);
  assert.match(out, /declined|didn't allow/);
  assert.doesNotMatch(out, /IDENTITY_UNVERIFIED/);
  assert.equal(f.cards.length, 1);
});

test('identical trees keep their own number in reverse acquisition order', { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { twin: true });
  const out = await f.js('for (const windowId of [102,101]) await cua.getApp("TextEdit", {windowId})');
  assert.deepEqual([...out.matchAll(/windowId: (\d+)\nWindow: "Twin"/g)].map(m => m[1]), ['102','101'], out);
});

for (const [name, action] of [
  ['computed title', 'let current = await cua.getApp("TextEdit",{window:title}); await current.click(1)'],
  ['hidden acquisition', 'let current = await cua.getApp("TextEdit",{window:title,emit:false}); await current.click(1)'],
  ['old handle', 'await cua.getApp("TextEdit",{window:title,emit:false}); await old.click(1)'],
]) test('Coast must not become Full screen on ' + name, { skip: replWorkerSkip }, async t => {
  const f = await pair(t, { changedRows: true });
  assert.match(await f.js('let old = await cua.getApp("TextEdit",{windowId:101})'), /Coast/);
  const { result } = await f.call('js', { code: 'let title = "Source-bff48521.txt"; ' + action });
  assert.deepEqual(f.calls('click'), [], plain(result));
  assert.equal(result.isError, true, plain(result));
});

const recorded = [
  "const app = await cua.getApp(\"Sleight Gate ddd1cabc-9ecb-43ae-b6c8-8792849ee512\".length ? \"Safari\" : \"Safari\", {window: \"Sleight Gate ddd1cabc-9ecb-43ae-b6c8-8792849ee512\"}); await app.click(49); await app.click(49); const st = await app.getAXState(); return st.state ? st.state.text.filter(t => /December|Next month|Previous month|Choose dates/.test(t)).slice(0,10) : st;",
  "const app = await cua.getApp(\"Sleight Gate dee8be88-435b-4d53-ad6b-247e06fb1973\".length ? \"Safari\" : \"Safari\", { window: \"Sleight Gate dee8be88-435b-4d53-ad6b-247e06fb1973\" }); await app.getAppScreenshot ? null : null; await app.getScreenshot();",
  "await srcApp.pressKey(\"super+s\"); const srcSaved = await srcApp.getAXState(); const tgtApp = await cua.getApp(\"TextEdit\", { window: \"Target-bff48521.txt\" }); await tgtApp.setValue(2, \"second bff48521\\n\"); const tgtState = await tgtApp.getAXState(); [srcSaved.slice(0, 400), tgtState.slice(0, 600)]",
  "const tgtApp2 = await cua.getApp(\"TextEdit\", { window: \"Target-bff48521.txt\" }); await tgtApp2.pressKey(\"super+s\"); const tgtSaved = await tgtApp2.getAXState(); const srcCheck = await cua.getApp(\"TextEdit\", { window: \"Source-bff48521.txt\" }); const srcFinal = await srcCheck.getAXState(); [tgtSaved.slice(0, 500), srcFinal.slice(0, 500)]",
  "const tgtApp2 = await cua.getApp(\"TextEdit\", { window: \"Target-bff48521.txt\" }); await tgtApp2.pressKey(\"super+s\"); const tgtSaved = await tgtApp2.getAXState(); const srcCheck = await cua.getApp(\"TextEdit\", { window: \"Source-bff48521.txt\" }); const srcFinal = await srcCheck.getAXState(); [tgtSaved.slice(0, 500), srcFinal.slice(0, 500)]",
  "try { let t = await cua.getApp(\"TextEdit\", {window:\"Table\"}); await t.getAXState(); } catch (e) { nodeRepl.write(String(e)); }",
  "await app.pressKey(\"super+s\"); let tgt = await cua.getApp(\"com.apple.TextEdit\", { window: \"Target-9d02ede3.txt\" }); let ts = await tgt.getAXState({ disableDiffing: true }); nodeRepl.write(ts.split(\"\\n\").filter(l => /Window:|standard window|First Text View|Edited/.test(l)).join(\"\\n\"))",
];
