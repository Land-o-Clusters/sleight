import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { normalizeRuntimeCell } from '../plugins/sleight/lib/runtime-api.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { MAC_API_FIXES } from '../plugins/sleight/lib/repl/arguments.mjs';
import { glideNumberDragInvocation } from '../plugins/sleight/lib/mac-driver/number-drag.mjs';
import { callLocalTool } from '../plugins/sleight/lib/launch.mjs';
import { parityRuntime, plain, settle } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const preflight = code => normalizeRuntimeCell(code, new Set(['app']), { beforeRelay: true });
const outline = ['Window: "Draft", App: Editor.', '0 standard window Draft', '\t1 scroll area',
  '\t\t2 outline Description: list view, ID: ListView',
  ...Array.from({ length: 41 }, (_, i) => '\t\t\t' + (i + 3) + ' row Created ' + i), '\t44 toolbar Outside'];
function fixture(t) {
  const requests = [];
  const driver = { async close() {}, async restart() {}, async request(method, params) {
    requests.push({ method, params });
    const window = { windowId: params.selector?.windowId ?? params.windowId ?? '1', pid: 10, processStart: '10:1',
      bundleId: 'org.test.editor', app: 'Editor', title: 'Draft', identityVerified: true };
    return { window, readId: requests.length, text: outline.join('\n'),
      ...method === 'getAXStateAndScreenshot' ? { screenshot: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } } : {} };
  } };
  const repl = createMacReplClient({ platform: 'darwin', driver, admit: async () => true });
  t.after(() => repl.close());
  return { requests, async run(code, error = false) {
    const result = await repl.execute({ code });
    assert.equal(result.isError, error, plain(result));
    return plain(result);
  } };
}

test('window drag r1 and r3 retain both the named app and each window number', { skip: replWorkerSkip }, async t => {
  const { run, requests } = fixture(t);
  await run("let A = await cua.getApp(\"TextEdit\", {windowId: 260667}); let B = await cua.getApp(\"TextEdit\", {windowId: 260673}); let sa = await A.getAXState(); console.log((sa.text ?? JSON.stringify(sa)).slice(0,400)); let sb = await B.getAXState(); console.log((sb.text ?? JSON.stringify(sb)).slice(0,400));");
  await run("const a = await cua.getApp(\"TextEdit\", { windowId: 265137 });\nconst b = await cua.getApp(\"TextEdit\", { windowId: 265143 });\nconst sa = await a.getAXState();\nconst sb = await b.getAXState();\n[sa, sb]");
  assert.deepEqual(requests.filter(row => row.method === 'getApp').map(row => row.params),
    ['260667','260673','265137','265143'].map(windowId => ({ selector: { windowId }, expectedApp: 'TextEdit' })));
  for (const options of ['{windowId:0}', '{windowId:1,pid:2}', '{windowId:1,windowNumber:2}', '{windowId:1,window:"A"}',
    '{windowId:1,windowId:2}'])
    assert.match(preflight('await cua.getApp("TextEdit", ' + options + ')').fix, /getApp/);
});

test('the relay checks the numbered window against the supplied app before approval or read', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t);
  const mismatch = await f.call('js', { code: 'await cua.getApp("Other", {windowId:101})' });
  assert.match(plain(mismatch.result), /IDENTITY_CHANGED/);
  assert.equal(f.cards.length, 0);
  assert.ok(!f.calls.some(row => row.method === 'getAXState'));
  const match = await f.call('js', { code: 'await cua.getApp("TextEdit", {windowId:101})' });
  assert.equal(match.result.isError, false, plain(match.result));
  assert.match(plain(match.result), /standard window Draft/);
});

test('native INVALID_PARAMS for a status icon reaches the relay with an app read and no retry', async t => {
  const f = await parityRuntime(t, { nativeError(method) {
    if (method === 'localTool') return { code: 'INVALID_PARAMS', message: 'INVALID_PARAMS', unhealthy: false,
      delivery: 'not-sent', retry: 'safe', next: DRIVER_CODES.INVALID_PARAMS.next };
  } });
  const { result } = await f.call('menu_bar', { op: 'open', app: 'TextEdit' });
  assert.equal(result.isError, true);
  assert.match(plain(result), /INVALID_PARAMS.*await cua\.getApp\("TextEdit"/);
  assert.equal(f.calls.filter(row => row.method === 'localTool').length, 1);
});

test('two titles keep both app constraints and the intervening action in order', () => {
  const code = "const tgtApp2 = await cua.getApp(\"TextEdit\", { window: \"Target-bff48521.txt\" });\nawait tgtApp2.pressKey(\"super+s\");\nconst tgtSaved = await tgtApp2.getAXState();\nconst srcCheck = await cua.getApp(\"TextEdit\", { window: \"Source-bff48521.txt\" });\nconst srcFinal = await srcCheck.getAXState();\n[tgtSaved.slice(0, 500), srcFinal.slice(0, 500)]";
  const checked = preflight(code);
  assert.equal(checked.fix, undefined);
  assert.equal(checked.code, code);
});

test('the Option abbreviation goes through the existing chord grammar', { skip: replWorkerSkip }, async t => {
  const { run, requests } = fixture(t);
  await run('let __sleightOpenedApp0 = await cua.getApp("TextEdit");');
  await run("let app = __sleightOpenedApp0;\nawait app.pressKey('cmd+opt+f');\nconst s = await app.getAXState();\ns.text ?? s");
  assert.deepEqual(requests.filter(row => row.method === 'pressKey').map(row => row.params.args), [['cmd+alt+f']]);
  for (const chord of ['cmd+opt+alt+f','cmd+opts+f']) assert.match(preflight('await app.pressKey("' + chord + '")').fix, /pressKey/);
});

// AB20 finder-create-folder r1 #3–5 and r3 #2,4,8–10, including reads after input.
const reads = [
  "const s2 = await app.getAXState();\nconst t = s2.state.text;\nconst i = t.findIndex(x => x.startsWith('outline Description: list view'));\nt.slice(i, i + 40);",
  "await app.typeText('Created');\nawait app.pressKey('Return');\nconst s3 = await app.getAXState();\nconst t3 = s3.state.text;\nconst j = t3.findIndex(x => x.includes('ListView'));\nt3.slice(j, j + 25).join('\\n');",
  "const s4 = await app.getAXState();\ns4.state.text.filter(x => /file name|Folder|Plain Text|statusBarText|Created|alpha/.test(x));",
  "await app.pressKey('shift+cmd+n');\nconst s1 = await app.getAXState();\ns1.state.text.filter(t => /folder|Created|untitled|alpha|item/i.test(t)).join(\"\\n\")",
  "const r = await app.getAXState();\nconst lines = r.state.text;\nlines.map((t, i) => i + \": \" + t).filter(t => /ListView|row|text field|cell|untitled|Created|alpha|statusBar|items/i.test(t)).join(\"\\n\")",
  "await app.pressKey('Return');\nconst shot3 = await app.getAXStateAndScreenshot();\nshot3.state ? shot3.state.text.filter(t => /row|text field|Folder|Created|untitled|items/i.test(t)).join(\"\\n\") : JSON.stringify(shot3).slice(0, 1500)",
  "await app.pressKey('Return');\nconst s = await app.getAXState();\ns.state.text.filter(t => /Created|alpha|untitled|items|Folder/i.test(t)).join(\"\\n\")",
  "const fin = await app.getAXStateAndScreenshot();\nfin.state.text.filter(t => /Created|alpha|untitled|statusBarText|Folder|text field/i.test(t)).join(\"\\n\")",
];
const hint = /getAXState\(\).*capture\.state.*one string.*\.split\("\\n"\).*lines.*\n.*click.*number.*row.*line position/i;
const generic = output => assert.ok(output.includes('Fix: ' + MAC_API_FIXES.javascript), output);
for (const code of reads) test('AX error after ' + code.split('\n')[0] + ' ' + code.length, { skip: replWorkerSkip }, async t => {
  const { run, requests } = fixture(t);
  await run('let app = await cua.getApp("Finder");');
  const output = await run(code, true);
  assert.match(output, /TypeError:/);
  if (/\bconst \w+ = \w+\.state\.text;|shot3\.state \?/.test(code)) generic(output);
  else assert.match(output, hint);
  assert.deepEqual(requests.slice(1).map(row => row.method),
    [...code.matchAll(/await app\.(\w+)\(/g)].map(match => match[1]));
});

test('an unused AX branch cannot replace the missing find result advice', { skip: replWorkerSkip }, async t => {
  const { run } = fixture(t);
  await run('let app = await cua.getApp("Editor");');
  const read = 'const s = await app.getAXState({emit:false});\n';
  for (const use of [
    'const rows = typeof s === "string" ? s.split("\\n") : s.text.filter(Boolean);\n' +
      'const found = rows.find(x => x.includes("missing"));\nfound.filter(Boolean)',
    'if (false) s.text.filter(Boolean); const missing = undefined; missing.filter(Boolean)',
    'const other = {}; other.state.text.filter(Boolean); s.state.text.filter(Boolean)',
    'const alias = s.text; alias.filter(Boolean)',
    'const t = s.state.text; t.findIndex(Boolean)',
    's.state.text.trim()',
  ]) generic(await run(read + use, true));
});

test('only direct array calls on the read get the two-line AX advice', { skip: replWorkerSkip }, async t => {
  const { run } = fixture(t);
  await run('let app = await cua.getApp("Editor");');
  for (const read of ['getAXState', 'getAXStateAndScreenshot']) {
    for (const receiver of ['s', 's.text', 's.state.text']) {
      const out = await run('const s = await app.' + read + '(); ' + receiver + '.filter(Boolean)', true);
      assert.match(out, hint);
      assert.equal(out.slice(out.indexOf('Fix: ')).split('\n').length, 2);
    }
  }
});

test('a combined read never translates a line position into input', { skip: replWorkerSkip }, async t => {
  const { run, requests } = fixture(t);
  await run('let app = await cua.getApp("Editor");');
  const output = await run('const snap = await app.getAXStateAndScreenshot(); ' +
    'const i = snap.state ? snap.state.text.findIndex(x => x.includes("ListView")) : -1; await app.click(i)', true);
  generic(output);
  assert.equal(requests.some(row => row.method === 'click'), false);
});

test('explicit line search returns 40 rows from the numbered outline or an empty range', { skip: replWorkerSkip }, async t => {
  const { run } = fixture(t);
  await run('let app = await cua.getApp("Finder");');
  assert.match(await run(reads[0], true), /TypeError:/);
  const query = predicate => 'const lines = (await app.getAXState({emit:false})).split("\\n");' +
    'const i = lines.findIndex(x => x.' + predicate + '); i < 0 ? [] : lines.slice(i,i+40)';
  assert.deepEqual(JSON.parse(await run(query('includes("outline Description: list view")'))), outline.slice(3, 43));
  assert.deepEqual(JSON.parse(await run(query('startsWith("outline Description: list view")'))), []);
  assert.deepEqual(JSON.parse(await run(query('includes("no such outline")'))), []);
});

test('AX line positions never become click targets or text input after a failed lookup', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { extraTree: '\n\t2 button Discard', nativeRequest(method, params, window) {
    if (['click', 'typeText'].includes(method)) return { window, delivery: 'sent-verified' };
  } });
  const js = async code => (await f.call('js', { code })).result;
  const inputs = () => f.calls.filter(row => ['click', 'typeText'].includes(row.method));
  await js('let app = await cua.getApp("TextEdit");');
  const read = 'const s = await app.getAXState({emit:false}); ';
  for (const use of ['const i = s.state.text.findIndex(x => x.includes("Done")); await app.click(i)',
    'const lines = s.text; const indices = lines.map((x,i) => i); await app.click(indices[2])',
    'const row = s.state.text.find(x => x.includes("Draft")); await app.typeText(row)',
    's.state.text.map(async (x,i) => x.includes("Done") && await app.click(i))']) {
    const result = await js(read + use);
    assert.deepEqual(inputs(), []);
    assert.equal(result.isError, true, plain(result));
    if (use.startsWith('const lines')) generic(plain(result));
    else assert.match(plain(result), hint);
  }
  const explicit = await js(read + 'const row = s.split("\\n").find(x=>x.includes("Done")); await app.click(parseInt(row))');
  assert.equal(explicit.isError, false, plain(explicit));
  assert.deepEqual(inputs().map(row => row.params.args), [[1]]);
  assert.doesNotMatch(plain(explicit), hint);
  const after = await js('await app.click(1); ' + read + 's.state.text.join("\\n")');
  assert.match(plain(after), /click.*sent.*verified/i);
  assert.match(plain(after), hint);
  assert.equal(inputs().length, 2);
  assert.match(plain(await js('typeof s')), /string/);
  assert.match(plain(await js(read + 's.text.filter(Boolean)')), hint);
  assert.doesNotMatch(plain(await js(read + 'const other = {}; other.state.text.filter(Boolean)')), hint);
  assert.doesNotMatch(plain(await js(read + 's.text ?? s')), hint);
  assert.match(preflight('const s = await app.getAXState({ref:"16"}); s.state.text.filter(Boolean)').fix, /getAXState/);
});

test('a custom drag stays refused with one executable default-timing alternative', () => {
  const args = {"app": "Safari", "windowId": 261333, "from": [348, 502], "to": [348, 716], "holdMs": 700, "steps": 40};
  const windows = [{ app: 'Safari', windowId: '261333' }];
  for (const change of [{}, { holdMs: undefined }, { steps: undefined }]) {
    assert.throws(() => glideNumberDragInvocation({ ...args, ...change }, windows), error => {
      assert.equal(error.code, 'ACTION_UNSUPPORTED');
      assert.equal(error.delivery, 'not-sent');
      const retry = JSON.parse(error.message.match(/drag (\{.*\})/)?.[1]);
      assert.deepEqual(retry, { app: 'Safari', windowId: 261333, from: [348,502], to: [348,716] });
      assert.match(glideNumberDragInvocation(retry, windows), /\.drag\(/);
      return true;
    });
  }
  assert.throws(() => glideNumberDragInvocation(args, []), e => !e.message.includes('drag {'));
});

test('numbered timing errors always ask for a fresh choice, even after a silent group swap', { skip: replWorkerSkip }, async t => {
  let readId = 0;
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method !== 'getAXState') return;
    const groups = readId ? ['Personal', 'Work'] : ['Work', 'Personal'];
    return { window, readId: ++readId, truncated: false,
      text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 row Plan' +
        '\n\t2 group ' + groups[0] + '\n\t\t3 row Inbox\n\t4 group ' + groups[1] + '\n\t\t5 row Inbox' };
  } });
  const shown = await f.call('js', { code: 'let app = await cua.getApp("TextEdit");' });
  assert.match(plain(shown.result), /2 group Work\s+3 row Inbox/);
  await settle();
  const check = async options => {
    const { result } = await f.call('drag', { app: 'TextEdit', windowId: 101, from: 1, to: 3, ...options });
    assert.equal(result.isError, true);
    assert.doesNotMatch(plain(result), /drag \{/);
    assert.match(plain(result), /read again.*choose.*numbers/i);
  };
  await check({ to: 32, steps: 40 });
  const silent = await f.call('js', { code: 'const changed = await app.getAXState({emit:false,disableDiffing:true});' });
  assert.equal(silent.result.isError, false, plain(silent.result));
  assert.equal(readId, 2);
  await check({ holdMs: 700 });
  await check({ steps: 40 });
  assert.ok(!f.calls.some(row => row.method === 'drag'));
});

test('stable numbered timing errors never include an example, even with both rows shown', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { extraTree: '\n\t2 button Discard' });
  const shown = await f.call('js', { code: 'let app = await cua.getApp("TextEdit");' });
  assert.match(plain(shown.result), /2 button Discard/);
  await settle();
  for (const options of [{ steps: 40 }, { holdMs: 700 }, { holdMs: 700, steps: 40 }, { steps: 0 }]) {
    const { result } = await f.call('drag', { app: 'TextEdit', windowId: 101, from: 1, to: 2, ...options });
    assert.equal(result.isError, true);
    assert.doesNotMatch(plain(result), /drag \{/);
    assert.match(plain(result), /read again.*choose.*numbers/i);
  }
  assert.ok(!f.calls.some(row => row.method === 'drag'));
});

test('the first quoted text correction reacquires both windows source last and reaches the move helper', { skip: replWorkerSkip }, async t => {
  const args = {"app": "TextEdit", "from": "\"the current text selection\"", "to": "\"end of line 2\"", "windowId": 260667, "toWindowId": 260673};
  let readId = 0;
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    const windows = [args.windowId, args.toWindowId].map(id => ({ ...window, windowId: String(id), title: 'Draft ' + id }));
    const w = windows.find(w => w.windowId === (params.selector?.windowId ?? params.windowId));
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
      processStart: window.processStart, path: '/System/Applications/TextEdit.app', running: true }, windows: w ? [w] : windows };
    if (method === 'verifyWindowIdentity') return { window: w };
    if (method === 'getAXState') return { window: w, readId: ++readId, truncated: false,
      text: 'Window: "' + w.title + '", App: TextEdit.\n0 standard window ' + w.title + '\n\t1 text entry area (focused, settable) ID: First Text View' };
    if (method === 'localTool' && params.args[0] === 'gxw1-text-move')
      return { ok: true, path: 'accessibility', windowId: args.windowId, toWindowId: args.toWindowId,
        textChanged: true, deliveryVerified: true };
  } });
  const acquire = async code => {
    const { result } = await f.call('js', { code });
    assert.equal(result.isError, false, plain(result));
  };
  await acquire('await cua.getApp({windowId:260673}); await cua.getApp({windowId:260667});');
  const { result } = await f.call('drag', args);
  assert.equal(result.isError, true);
  const reply = plain(result);
  assert.match(reply, /ACTION_UNSUPPORTED/);
  assert.match(reply, /select.*source.*260667.*last/i);
  const retry = JSON.parse(reply.match(/drag (\{.*\})/)?.[1]);
  assert.deepEqual(retry, { ...args, from: 'the current text selection', to: 'end of line 2' });
  const before = f.calls.length;
  await acquire(reply.match(/js: (await cua\.getApp.*)/)?.[1]);
  assert.deepEqual(f.calls.slice(before).filter(row => row.method === 'getAXState').map(row => row.params.windowId),
    ['260673', '260667']);
  const moved = await f.call('drag', retry);
  const moves = f.calls.filter(row => row.method === 'localTool' && row.params.args[0] === 'gxw1-text-move');
  assert.equal(moves.length, 1, plain(moved.result));
  const { source, destination, line } = moves[0].params.args[1];
  assert.deepEqual([source.windowId, destination.windowId, line], ['260667', '260673', 2]);
});

test('status icon errors point to an app menu read without choosing an item or retrying', async () => {
  const args = {"op": "choose", "app": "TextEdit", "path": ["Format", "Table\u2026"]};
  const run = async error => callLocalTool('menu_bar', args, async () => true, async () => ({ ok: false, error }),
    { app: args.app, appId: 'com.apple.TextEdit' });
  for (const error of ['INVALID_PARAMS', 'TextEdit has no status item in the menu bar. Its own menus (File, Edit, Format…) are in its tree: use js.']) {
    const result = await run(error);
    assert.equal(result.isError, true);
    const reply = result.content[0].text;
    assert.ok(reply.includes('await cua.getApp("TextEdit", {launch:false})'), reply);
    assert.doesNotMatch(reply, /\.click\(/);
  }
  assert.equal((await run('APP_DECLINED')).content[0].text, 'APP_DECLINED');
});
