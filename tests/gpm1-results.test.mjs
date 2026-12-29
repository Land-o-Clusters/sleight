import { slots } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import { assertMenuTree } from './fixtures/menu-tree.mjs';
if (process.env.GPM1_RESULT_MUTANT) {
  const variants = {
    'refusal-delivery': ['!result.isError || view.recovery &&', '!result.isError || false &&'],
    'coalesce-identity': ['const coalesceTrees = value => treeIdentities.get(value)?.size === 1;', 'const coalesceTrees = () => true;'],
    'quiet-typing-baseline': ['action.typingUnobserved ? reply.text : action.typingBefore', 'action.typingBefore'],
    'loading-fatal': ['if (fatalLoadingError) throw fatalLoadingError;', '/* broken: the loading helper swallowed a parent stop */'],
    'post-read-recovery': ['error.postRead !== true && error.delivery', 'error.delivery'],
    'quit-identity': ["['windowId', 'pid', 'processStart', 'bundleId'].every(key => proof[key] === expected[key])", 'true', 'mac-safety.mjs'],
    'current-typing-poll': ["action.sent && !typingShown", 'action.sent'],
  };
  const pair = variants[process.env.GPM1_RESULT_MUTANT]; assert.ok(pair);
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context); if (!url.endsWith('/' + (pair[2] ?? 'runtime-select.mjs'))) return loaded;
    assert.ok(String(loaded.source).includes(pair[0]), 'variant anchor');
    return { ...loaded, source: String(loaded.source).replace(pair[0], pair[1]) };
  } });
}
const { fixture } = await import('./fixtures/gls2-runtime.mjs');
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { MAC_JS_DESCRIPTION } from '../plugins/sleight/lib/runtime-api.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const seven = readFileSync(new URL('./fixtures/glc2-calculator-after-seven.txt', import.meta.url), 'utf8');
const zero = seven.replaceAll('value:7', 'value:0').replace('Edit field, Value: 7', 'Edit field, Value: 0');
const body = result => result.content.map(item => item.text ?? '').join('\n');
const fault = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'safe' });

for (const wireClient of [false, true]) {
  test(`GPM1 post action uses the native settled full-read route, real client=${wireClient}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { initial: zero, afterClick: () => seven, plainAction: true, wireClient,
      rowKeys: text => slots(text).map(i => i + 1) });
    await f.js('let app = await cua.getApp("Calculator");');
    const result = await f.js('await app.click({id:"Seven"});');
    assert.equal(result.isError, false, body(result));
    assert.match(body(result), /^\+ .*Edit field, Value: 7$/m);
    assert.match(body(result), /sleight: UI changed \(value\)/);
    const post = f.calls.filter(row => row.method === 'getAXState').at(-1);
    assert.equal(post.params.read, 'full');
    assert.ok(post.params.settleCapMs > 0 && post.params.settleCapMs <= 5000);
  });

  test(`the native web loading deadline appears on the delivered cell, real client=${wireClient}`, { skip: replWorkerSkip }, async t => {
    let readId = 0;
    const f = await fixture(t, { initial: zero, wireClient, plainAction: true, onRequest(method, params, state) {
      if (method === 'getAXState') return { window: state.window, text: zero, readId: ++readId, truncated: false,
        ...(params.read === 'full' ? { settled: false, nativeSettle: { reason: 'busy-cap', pageLoading: true } } : {}) };
      if (method === 'click') return { window: state.window, readId, delivery: 'sent-unverified' };
    } });
    await f.js('let app=await cua.getApp("Calculator");');
    const reply = await f.js('await app.click({id:"Seven"});');
    assert.equal(reply.isError, false, body(reply));
    assert.match(body(reply), /sleight: page loading/);
  });

  test(`GPM1 several differing reads deliver only the last window observation, real client=${wireClient}`, { skip: replWorkerSkip }, async t => {
    let n = 0;
    const f = await fixture(t, { initial: zero, wireClient, onRequest(method, _params, state) {
      if (method === 'getAXState') return { window: state.window, readId: ++n, text: n === 1 ? zero : seven.replace('Value: 7', 'Value: ' + n).replace('0 standard window Calculator', '0 standard window Calculator, Modified: ' + (n % 2 === 0)), truncated: false };
    } });
    await f.js('let app = await cua.getApp("Calculator");');
    const result = await f.js('await app.getAXState(); await app.getAXState(); await app.getAXState();');
    assert.equal(result.isError, false, body(result));
    assert.equal((body(result).match(/^Window:/gm) ?? []).length, 1, body(result));
  });
}

test('Glide delivers a requested full tree or a combined observation in one cell through the driver client', { skip: replWorkerSkip }, async t => {
  const screenshot = { data: 'iVBORw0KGgo=', mimeType: 'image/png' };
  const f = await fixture(t, { initial: zero, wireClient: true, onRequest(method, _params, state) {
    if (method === 'getAXStateAndScreenshot')
      return { window: state.window, text: state.current, readId: state.readId + 1, truncated: false, screenshot };
  } });
  const first = await f.js('let app = await cua.getApp("Calculator");');
  assert.match(body(first), /Use returned rows/);
  assert.match(MAC_JS_DESCRIPTION, /screenshot: await app\.getScreenshot\(\); both: await app\.getAXStateAndScreenshot\(\)/);
  assertMenuTree(first, zero);
  const full = await f.js('await app.getAXState({disableDiffing:true});');
  assert.equal(full.isError, false, body(full));
  assert.ok(body(full).includes(zero));
  const start = f.calls.length;
  f.change(seven);
  const combined = await f.js('await app.getAXStateAndScreenshot();');
  assert.equal(combined.isError, false, body(combined));
  assert.match(body(combined), /^Window: "Calculator"/m);
  assert.match(body(combined), /Edit field, Value: 7/);
  assert.ok(combined.content.some(item => item.type === 'image' && item.data === screenshot.data));
  assert.deepEqual(f.calls.slice(start).filter(row => /^get(?:AXState|Screenshot)/.test(row.method)).map(row => row.method),
    ['getAXStateAndScreenshot']);
});

// nat2: a post read that finds the bound window gone (WINDOW_NOT_FOUND) after any sent input means that input closed it.
test('GPM1 a post read that finds the window gone after a sent click reports the window closed', { skip: replWorkerSkip }, async t => {
  let sent = false;
  const f = await fixture(t, { initial: zero, plainAction: true, onRequest(method) {
    if (method === 'click') sent = true;
    if (sent && method === 'getAXState') throw fault('WINDOW_NOT_FOUND');
  } });
  await f.js('let app=await cua.getApp("Calculator");');
  const result = await f.js('await app.click({id:"Seven"});');
  assert.match(body(result), /window closed/, body(result));
  assert.doesNotMatch(body(result), /WINDOW_NOT_FOUND/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

for (const reason of ['USER_STOPPED', 'AX_UNAVAILABLE']) {
  test('GPM1 failed post read preserves sent ledger and never invents a delivery baseline: ' + reason, { skip: replWorkerSkip }, async t => {
    let sent = false;
    const f = await fixture(t, { initial: zero, plainAction: true, onRequest(method) {
      if (method === 'click') sent = true;
      if (sent && method === 'getAXState') throw fault(reason);
    } });
    await f.js('let app=await cua.getApp("Calculator");');
    const result = await f.js('await app.click({id:"Seven"});');
    assert.equal(result.isError, true);
    assert.match(body(result), /sent-unverified/);
    assert.match(body(result), new RegExp(reason));
    assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
    sent = false;
    const next = await f.js('await app.click({id:"One"});');
    assert.equal(f.calls.filter(row => row.method === 'click').length, 2, body(next));
  });
}

test('GPM1 error after input still runs one post read and preserves the JavaScript error', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: zero, plainAction: true, afterClick: () => seven });
  await f.js('let app=await cua.getApp("Calculator");');
  const before = f.calls.length;
  const result = await f.js('await app.click({id:"Seven"}); throw Error("cell failed");');
  assert.equal(result.isError, true);
  assert.match(body(result), /cell failed/);
  assert.match(body(result), /sent-unverified/);
  assert.equal(f.calls.slice(before).filter(row => row.method === 'getAXState').length, 1);
});

for (const [wireClient, plainAction] of [[false, true], [true, true], [true, false]]) {
  test(`Glide delivers the fresh post-action read in an error cell, real client=${wireClient}, attached=${!plainAction}`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { initial: zero, plainAction, wireClient,
      afterClick: () => seven.replace('ID: One', 'ID: ReplacedOne') });
    await f.js('let app = await cua.getApp("Calculator");');
    const errored = await f.js('await app.click({id:"Seven"}); throw Error("cell failed");');
    assert.equal(errored.isError, true);
    assert.match(body(errored), /cell failed/);
    assert.match(body(errored), /sent-unverified/);
    assert.match(body(errored), /ID: ReplacedOne$/m);
    const continued = await f.js('await app.click({id:"ReplacedOne"});');
    assert.equal(continued.isError, false, body(continued));
  });
}


test('GPM1 throwing first initializer can be rebound in the next real worker cell', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.js('let app = await cua.getApp("Calculator"); throw Error("later");')).isError, true);
  const rebound = await f.js('let app=await cua.getApp("Calculator");');
  assert.equal(rebound.isError, false, body(rebound));
});

for (const deadCode of ['await new Promise(()=>{});', 'while(true) {}'])
test('GPM1 timeout drops dead output, pings driver and retains worker handles: ' + deadCode, { skip: replWorkerSkip }, async t => {
  let pings = 0, restarts = 0, readId = 0;
  const window = { windowId: '101', pid: 120, processStart: '1', bundleId: 'test.fixture', app: 'Calculator', identityVerified: true };
  const client = createMacReplClient({ platform: 'darwin', environment: () => ({}), admit: () => true,
    driver: { async restart() { restarts++; }, async close() {}, async ping() { pings++; return {}; },
      async request() { return { window, readId: ++readId, text: zero }; } } });
  t.after(() => client.close());
  await client.execute({ code: 'let app=await cua.getApp("Calculator"); let keep=42;' });
  const timed = await client.execute({ code: 'nodeRepl.write("dead display"); ' + deadCode, timeout_ms: 80 });
  assert.equal(timed.isError, true);
  assert.match(body(timed), /REPL_TIMEOUT/);
  assert.doesNotMatch(body(timed), /dead display/);
  const next = await client.execute({ code: 'nodeRepl.write(keep); await app.getAXState();' });
  assert.equal(next.isError, false, body(next));
  assert.match(body(next), /42/);
  assert.ok(pings > 0);
  assert.equal(restarts, 0);
});

for (const wireClient of [false, true]) {
  for (const outcome of ['quit', 'sheet', 'other-app', 'relaunch'])
  // clean1a (b2626f37b): a post-read that can't bind the window after Cmd+W/Q (IDENTITY_UNVERIFIED) is a closed window,
  // so Cmd+Q is sent once and reported without an error. No second Quit is sent.
  test(`Cmd+Q after an unbindable post-read is sent once: ${outcome}, wire=${wireClient}`, { skip: replWorkerSkip }, async t => {
    let sent = false, showSheet = false, readId = 0;
    const n = Math.max(...[...zero.matchAll(/^\t*(\d+) /gm)].map(m=>Number(m[1]))) + 1;
    const sheet = zero + `\n\t${n} sheet Save changes?\n\t\t${n+1} button Cancel`;
    const f = await fixture(t, { initial: zero, wireClient, onRequest(method, params, state) {
      if (method === 'pressKey') { sent = true; return { window: state.window, delivery: 'sent-verified' }; }
      if (method === 'getAXState' && sent) {
        throw fault('IDENTITY_UNVERIFIED');
      }
      if (method === 'verifyWindowIdentity' && params.args) return { ...state.window,
        ...outcome === 'other-app' ? {bundleId:'other.fixture'} : {},
        ...outcome === 'relaunch' ? {pid:121,processStart:'200.1'} : {},
        closedLastWindow:outcome !== 'sheet',appQuit:outcome !== 'sheet',windowCount:outcome === 'sheet' ? 1 : 0,match:'native-ax+leased-pid' };
      if (method === 'getAXState') return { window:state.window,text:showSheet ? sheet : zero,readId:++readId,truncated:false };
    } });
    await f.js('let app=await cua.getApp("Calculator");');
    showSheet = outcome === 'sheet';
    const result = await f.js((showSheet ? 'await app.getAXState(); ' : '') + 'await app.pressKey("super+q");');
    assert.equal(result.isError, false, body(result));
    assert.match(body(result), /pressKey\("super\+q"\) sent/);
    if (outcome !== 'sheet') assert.match(body(result), /window closed/);
    assert.equal(f.calls.filter(row => row.method === 'pressKey').length,1);
  });

  test(`GPM1 save receipt reuses modified-state evidence, real client=${wireClient}`, { skip: replWorkerSkip }, async t => {
    const savedURL = pathToFileURL(join(realpathSync(tmpdir()), 'gpm1-fixture.txt')).href;
    const before = `Window: "Calculator", App: Calculator.\n0 standard window Calculator, Modified: true, URL: ${savedURL}\n\t1 text entry area (settable) Body, Value: draft`;
    let saved = false, readId = 0;
    const f = await fixture(t, { initial: before, wireClient, onRequest(method, _params, state) {
      if (method === 'getAXState') return { window: state.window, readId: ++readId, text: saved ? before.replace('Modified: true', 'Modified: false') : before, truncated: false };
      if (method === 'pressKey') { saved = true; return { window: state.window, delivery: 'sent-verified' }; }
    } });
    const acquired = await f.js('let app=await cua.getApp("Calculator");');
    assert.equal(acquired.isError, false, body(acquired));
    const result = await f.js('await app.pressKey("super+s");');
    assert.equal(result.isError, false, body(result));
    assert.ok(body(result).includes('saved: observed ' + JSON.stringify(savedURL)), body(result));
  });

  test(`GPM1 typed text landed in the wrong field uses the engine note, real client=${wireClient}`, { skip: replWorkerSkip }, async t => {
    const before = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 text field Description: Name, Value: old, ID: name\n\t2 text field Description: Search, Value: old, ID: search';
    let typed = false, readId = 0;
    const f = await fixture(t, { initial: before, wireClient, onRequest(method, _params, state) {
      if (method === 'getAXState') return { window: state.window, readId: ++readId,
        text: typed ? before.replace('Description: Search, Value: old', 'Description: Search, Value: Ada') : before, truncated: false };
      if (method === 'click') return { window: state.window, delivery: 'sent-verified' };
      if (method === 'typeText') { typed = true; return { window: state.window, delivery: 'sent-verified', charactersDelivered: 3 }; }
    } });
    await f.js('let app=await cua.getApp("Calculator");');
    const result = await f.js('await app.click(1); await app.typeText("Ada");');
    assert.equal(result.isError, true, body(result));
    assert.match(body(result), /The text is now in 2 \(Search text field\); clear it before continuing/);
    assert.match(body(result), /Requested write not done: 1 \(Name text field\) kept its value/);
  });
}

for (const wireClient of [false, true]) test('GPM1 unchanged typing uses the engine character receipt, real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  const tree = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 text field (focused, settable) Name, Value: old\nThe focused UI element is 1 text field (focused, settable) Name, Value: old';
  const f = await fixture(t, { initial: tree, wireClient, onRequest(method, _params, state) {
    if (method === 'typeText') return { window: state.window, delivery: 'sent-verified', charactersDelivered: 3 };
  } });
  await f.js('let app=await cua.getApp("Calculator");');
  const result = await f.js('await app.typeText("Ada");');
  assert.equal(result.isError, false, body(result));
  assert.match(body(result), /sent 3 characters to text field \(focused, settable\) Name; tree unchanged; insertion unconfirmed/);
});

test('GPM1 failed first await initializer can be rebound without resetting the VM', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { onRequest(method, params) {
    if (method === 'resolveApp' && params.selector === 'Absent') throw fault('APP_NOT_FOUND');
  } });
  const first = await f.js('let app=await cua.getApp("Absent");');
  assert.equal(first.isError, true); assert.match(body(first), /APP_NOT_FOUND/);
  const next = await f.js('let app=await cua.getApp("Calculator");');
  assert.equal(next.isError, false, body(next));
});

test('GPM1 coalescing preserves an identical tree belonging to another window', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: zero, twoWindows: true, readSequence: [zero, zero, seven] });
  const result = await f.js('let first=await cua.getApp("Calculator"); let second=await cua.getApp("Other"); await first.getAXState();');
  assert.equal(result.isError, false, body(result));
  assert.match(body(result), /Edit field, Value: 0/);
  assert.match(body(result), /Edit field, Value: 7/);
});

test('GPM1 timeout during parent work drain cannot return early success or retire the following cell', { skip: replWorkerSkip }, async t => {
  let restarts = 0, readId = 0;
  const window = { windowId: '101', pid: 120, processStart: '1', bundleId: 'test.fixture', app: 'Calculator', identityVerified: true };
  const client = createMacReplClient({ platform: 'darwin', environment: () => ({}), admit: () => true,
    driver: { async restart() { restarts++; }, async close() {}, async ping() { return {}; },
      async request(method) {
        if (method === 'click') { await new Promise(resolve => setTimeout(resolve, 200)); return { window, delivery: 'sent-verified' }; }
        return { window, readId: ++readId, text: zero };
      } } });
  t.after(() => client.close());
  await client.execute({ code: 'let app=await cua.getApp("Calculator"); let keep=42;' });
  const result = await client.execute({ timeout_ms: 80, code: `const p=nodeRepl.write.constructor('return process')();
    p.send({type:'driver',cell:2,id:700,method:'click',params:{windowId:'101',processStart:'1',readId:1,args:[1]}});
    p.send({type:'result',id:2,result:{content:[{type:'text',text:'early success'}]}});
    await new Promise(()=>{});` });
  assert.equal(result.isError, true, body(result));
  assert.match(body(result), /REPL_TIMEOUT/);
  assert.doesNotMatch(body(result), /early success/);
  const next = await client.execute({ code: 'await new Promise(r=>setTimeout(r,650)); nodeRepl.write(keep); await app.getAXState();' });
  assert.equal(next.isError, false, body(next));
  assert.match(body(next), /42/);
  assert.equal(restarts, 0);
});

for (const wireClient of [false, true]) test('GPM1 native menu settles share the cell budget, real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  let readId = 0;
  const f = await fixture(t, { initial: zero, wireClient, onRequest(method, params, state) {
    if (method === 'getAXState') return { window: state.window, readId: ++readId, text: zero, truncated: false };
    if (method === 'click') return { window: state.window, readId: ++readId, text: zero, truncated: false,
      delivery: 'sent-verified', semantics: 'menu-accessibility',
      timing: { sendMs: 0, postReadMs: 0, settleMs: Math.min(1200, params.settleCapMs ?? 1200) } };
  } });
  await f.js('let app=await cua.getApp("Calculator");');
  const result = await f.js('await app.click({id:"Seven"});'.repeat(6));
  assert.equal(result.isError, false, body(result));
  assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.settleCapMs), [5000, 3800, 2600, 1400, 200, 0]);
  assert.equal(result.timing.actions.reduce((sum, row) => sum + row.settleMs, 0), 5000);
});

for (const wireClient of [false, true]) for (const detail of [...['USER_STOPPED', 'PAUSED', 'REPL_CELL_ENDED',
  'PERSON_TOOK_OVER', 'PERSON_HOLDS_MODIFIER', 'IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'LEASE_REFUSED', 'DRIVER_UNHEALTHY'].map(code=>({code})),
  {code:'NATIVE_TIMEOUT',unhealthy:true},{code:'AX_UNAVAILABLE',delivery:'unknown'}]) {
const {code}=detail;
test('GPM1 loading poll fails the cell on ' + code + ', real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  let post = false, readId = 0;
  const n = Math.max(...[...zero.matchAll(/^\t*(\d+) /gm)].map(m => Number(m[1]))) + 1;
  const f = await fixture(t, { initial: zero, wireClient, onRequest(method, params, state) {
    if (method === 'click') return { window: state.window, delivery: 'sent-verified' };
    if (method === 'getAXState') {
      post = params.read === 'full';
      return { window: state.window, readId: ++readId, text: zero + (post ? '\n\t' + n + ' busy indicator Loading fixture' : ''), truncated: false };
    }
  } });
  const request = f.runtime.safety.request;
  f.runtime.safety.request = async (...args) => {
    if (post && args[0] === 'getAXState') throw Object.assign(Error(code), {...detail,parentSafety:true});
    return request(...args);
  };
  await f.js('let app=await cua.getApp("Calculator");');
  const result = await f.js('await app.click({id:"Seven"});');
  assert.equal(result.isError, true, body(result));
  assert.match(body(result), new RegExp(code));
});
}

for (const wireClient of [false, true]) for (const multiple of [false, true])
test('GPM1 typing settles after the batch final read, multiple=' + multiple + ', real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  const base = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 text field (focused, settable) Name, Value: old\nThe focused UI element is 1 text field (focused, settable) Name, Value: old';
  const mid = base.replaceAll('Value: old', 'Value: Ada');
  const after = multiple ? base.replaceAll('Value: old', 'Value: Ada Lovelace') : mid;
  let typed = 0, post = false, readId = 0;
  const f = await fixture(t, { initial: base, wireClient, onRequest(method, params, state) {
    if (method === 'getAXState') {
      let text = base;
      if (params.read === 'full') post = true;
      else if (post) text = after;
      return { window: state.window, readId: ++readId, text, truncated: false };
    }
    if (method === 'click') return { window: state.window, delivery: 'sent-verified' };
    if (method === 'typeText') { typed++; return { window: state.window, delivery: 'sent-verified', charactersDelivered: params.args[0].length }; }
  } });
  await f.js('let app=await cua.getApp("Calculator");');
  const result = await f.js(multiple ? 'await app.typeText("Ada"); await app.typeText(" Lovelace");' : 'await app.click(1); await app.typeText("Ada");');
  assert.equal(result.isError, false, body(result));
  assert.match(body(result), multiple ? /Value: Ada Lovelace/ : /Value: Ada/);
  const reads = f.calls.filter(row => row.method === 'getAXState');
  assert.equal(reads.length, 3, 'acquisition, post read and final poll');
  assert.equal(reads.filter(row => row.params.read === 'full').length, 1);
});

for (const wireClient of [false, true])
test('current post read avoids the quiet typing poll, real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  const base = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 text field (focused, settable) Name, Value: old\nThe focused UI element is 1 text field (focused, settable) Name, Value: old';
  const after = base.replaceAll('Value: old', 'Value: Ada Lovelace');
  let readId = 0;
  const f = await fixture(t, { initial: base, wireClient, onRequest(method, params, state) {
    if (method === 'getAXState') return { window: state.window, readId: ++readId,
      text: params.read === 'full' ? after : base, truncated: false };
    if (method === 'typeText') return { window: state.window, delivery: 'sent-verified', charactersDelivered: params.args[0].length };
  } });
  await f.js('let app=await cua.getApp("Calculator");');
  const began = performance.now();
  const result = await f.js('await app.typeText("Ada"); await app.typeText(" Lovelace");');
  assert.equal(result.isError, false, body(result));
  assert.match(body(result), /Value: Ada Lovelace/);
  const reads = f.calls.filter(row => row.method === 'getAXState');
  assert.equal(reads.length, 2, 'the current post read needs no 700 ms poll');
  assert.equal(reads.filter(row => row.params.read === 'full').length, 1);
  t.diagnostic('current post-read cell ms=' + (performance.now() - began).toFixed(3) + '; removed poll=700 ms');
});
