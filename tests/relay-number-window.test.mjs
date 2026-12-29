import { objectKeys } from './fixtures/row-addresses.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { glideTreePeer } from './helpers/native-identity-relay.mjs';
import { InputLease, leaseKey } from '../plugins/sleight/lib/input-lease.mjs';
import { elementLines, GUARD_MARK } from '../plugins/sleight/lib/document-scope.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const tree = (app, line) => `Window: "${app}", App: ${app}.\n0 standard window\n\t2 ${line}`;
const a = tree('First', 'splitter -1'), b = tree('Second', 'button Target, ID: target');
function fixture(t, slow = false) {
  if (slow) t.mock.timers.enable({ apis: ['Date'] });
  const directory = mkdtempSync(join(tmpdir(), 'sleight-number-window-'));
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const sent = [], received = [];
  for (const [stream, messages] of [[serverIn, sent], [clientOut, received]]) {
    stream.on('data', bytes => messages.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  }
  const inputLease = new InputLease({ directory, holder: 'number-window' });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, inputLease, changeReview: false });
  t.after(() => { relay.dispose(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); removeTemp(directory); });
  const call = (id, code) => clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  const reply = (id, text, appId) => serverOut.write(JSON.stringify({ id, result: { content: [{ type: 'text', text }],
    _meta: { 'codex/toolSurface': { app: { appId } } } } }) + '\n');
  call('b', 'let second = await cua.getApp("fixture.second")'); reply('b', b, 'fixture.second');
  call('a', 'let first = await cua.getApp("fixture.first")');
  if (slow) t.mock.timers.tick(3000);
  reply('a', a, 'fixture.first');
  const act = code => {
    call('act', code);
    const forwarded = sent.find(m => m.id === 'act');
    const update = forwarded && JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(forwarded.params.arguments.code)[1]);
    return { forwarded, update, stopped: received.find(m => m.id === 'act') };
  };
  return { act, call, reply, inputLease };
}

// CC13 review: a list number passed to pickFromList is a literal too, so the guard checks it against the line Claude saw.
for (const method of ['click', 'setValue', 'selectText', 'performSecondaryAction', 'scroll', 'pickFromList']) {
  test(`${method} uses the numbered handle's seen window and keeps the lease target`, t => {
    const f = fixture(t);
    // PK1 checks native click options. The string value belongs only to the other methods in this fixture.
    const { update, stopped } = f.act(`await second.${method}(${method === 'click' ? '2' : '2, "value"'})`);
    assert.ok(update, stopped?.result?.content?.[0]?.text);
    assert.deepEqual(update.seenLines, { 2: 'button Target, ID: target' });
    // The parent from the same tree, so a batch remap can't follow a line to another parent (review of X5).
    assert.deepEqual(update.seenParents, { 2: 'standard window' });
    assert.deepEqual(update.uniqueSeen, [2]);
    assert.equal(update.window.app, 'First');
    assert.deepEqual([...f.inputLease.owned.keys()], [leaseKey(update.window)]);
  });
}

async function runNumberCheck(update, current) {
  const { guardedCode } = await import('../plugins/sleight/lib/document-scope.mjs');
  const { lease: _lease, ...checks } = update;
  const context = { cua: { getApp: async () => ({ getAXState: async () => current, click: async () => {} }) }, nodeRepl: { write() {} } };
  await runInNewContext(`(async () => { ${guardedCode('globalThis.second = await cua.getApp("fixture.second");', undefined)} })()`, context);
  return runInNewContext(`(async () => { ${guardedCode('await second.click(2);', update.window, update.reason, undefined, checks)} })()`, context);
}

test('unchanged second-window number passes the number check while the window lease still stops it', async t => {
  const { update } = fixture(t).act('await second.click(2)');
  await assert.rejects(runNumberCheck(update, b), /Input lease stopped this action: app changed\. 0 earlier actions in this call ran/);
});

test('a changed second-window element stops against its own seen line', async t => {
  const { update } = fixture(t).act('await second.click(2)');
  // LW2: the guard reports the window change (the lease holds First) ahead of the element check; both stop before input.
  await assert.rejects(runNumberCheck(update, a.replaceAll('First', 'Second')), /Input lease stopped this action: app changed\. 0 earlier actions/);
});

test('an unknown numbered handle keeps the existing seen-line check', t => {
  const { update } = fixture(t).act('await app.click(2)');
  assert.deepEqual(update.seenLines, { 2: 'splitter -1' });
  assert.equal(update.window.app, 'First');
});

test('a known handle whose read showed no element lines keeps the existing check', t => {
  const f = fixture(t);
  f.call('empty', 'let empty = await cua.getApp("fixture.empty")');
  f.reply('empty', 'Window: "Empty", App: Empty.', 'fixture.empty');
  f.call('again', 'await first.getAXState()'); f.reply('again', a, 'fixture.first');
  const { update } = f.act('await empty.click(2)');
  assert.deepEqual(update.seenLines, { 2: 'splitter -1' });
});

test('a slow prior read from another handle cannot supply the numbered action tree', t => {
  const { update } = fixture(t, true).act('await second.click(2)');
  assert.equal(update.prior, undefined);
  assert.deepEqual(update.seenLines, { 2: 'button Target, ID: target' });
});

function renumberFirst(f) {
  const rows = (app, count) => Array.from({ length: count }, (_, i) => `\t${i + 2} link ${app} ${i}`).join('\n');
  const header = app => `Window: "${app}", App: ${app}.\n0 standard window\n`;
  f.call('long-b', 'await second.getAXState()'); f.reply('long-b', header('Second') + rows('Second', 120), 'fixture.second');
  f.call('long-a', 'await first.getAXState()'); f.reply('long-a', header('First') + rows('First', 60), 'fixture.first');
  f.call('grow', 'await first.click(2)');
  f.reply('grow', GUARD_MARK + header('First') + '\t2 link First 0\n\t3 link Inserted\n' +
    Array.from({ length: 59 }, (_, i) => `\t${i + 4} link First ${i + 1}`).join('\n'), 'fixture.first');
}

test('renumbering the lease window cannot remap another handle to the lease window line', t => {
  const f = fixture(t); renumberFirst(f);
  const { forwarded, update } = f.act('await second.click(10)');
  assert.ok(forwarded);
  assert.match(forwarded.params.arguments.code, /await second\.click\(10\)/);
  assert.deepEqual(update.seenLines, { 10: 'link Second 8' });
});

test('renumbering the lease window cannot reject a number seen only on the other handle', t => {
  const f = fixture(t); renumberFirst(f);
  const { forwarded, update } = f.act('await second.click(99)');
  assert.ok(forwarded);
  assert.deepEqual(update.seenLines, { 99: 'link Second 97' });
});

for (const code of ['await second.click(2); await first.click(2)', 'await first.click(2); await second.setValue(2, "value")']) {
  test(`numbered actions on two handles stop before forwarding: ${code}`, t => {
    const { forwarded, stopped } = fixture(t).act(code);
    assert.equal(!!forwarded, false);
    assert.equal(stopped.result.isError, true);
    assert.match(stopped.result.content[0].text, /numbered actions.*one handle/);
  });
}

test('after an action retitles the same app\'s window, the number check uses the current window, not the handle\'s old read', t => {
  const f = fixture(t);
  f.call('open', 'await first.click(2)');
  f.reply('open', GUARD_MARK + 'Window: "First sheet", App: First.\n0 standard window\n\t2 button Sheet OK', 'fixture.first');
  const { update } = f.act('await first.click(2)');
  assert.deepEqual(update.seenLines, { 2: 'button Sheet OK' });
});

test('final result budgeting refuses native numbers it removed before forwarding input', t => {
  const f = fixture(t);
  f.call('large', 'await first.getAXState()');
  f.reply('large', 'Window: "First", App: First.\n0 standard window\n' +
    Array.from({ length: 2000 }, (_, i) => `\t${i + 1} button ${'label '.repeat(10)}${i}`).join('\n'), 'fixture.first');
  const { forwarded, stopped } = f.act('await first.click(2000)');
  assert.equal(forwarded, undefined);
  assert.equal(stopped.result.isError, true);
  assert.deepEqual(stopped.result.content, [{ type: 'text', text: "Input lease: element 2000 may be stale. Numbers in this window changed since your last full read, and 2000 isn't one you've seen since. Use a number from a + line in the latest result, or read the whole window with getAXState({ disableDiffing: true }) first." }]);
});

test('ordinary relay options stop the recorded Safari number after a menu choice renumbers the page', { skip: replWorkerSkip }, async t => {
  const recording = JSON.parse(readFileSync(new URL('fixtures/dropdown-stale-number.json', import.meta.url)));
  const f = fixture(t);
  f.call('safari', 'let safari = await cua.getApp("fixture.safari")');
  f.reply('safari', recording.before, 'fixture.safari');
  const { update, stopped } = f.act('await safari.click(17); await safari.click(13);');
  assert.ok(update, stopped?.result?.content?.[0]?.text);
  assert.equal(update.bind, true);
  assert.equal(update.seenLines[13], 'pop up button (disabled, collapsed) Workshop, Value: Choose a region first, Secondary Actions: Expand');
  const calls = [];
  let selected = false;
  const raw = { getAXState: async () => { calls.push('read'); return selected ? recording.after : recording.before; },
    click: async number => { calls.push(number); selected = true; } };
  const { guardedCode } = await import('../plugins/sleight/lib/document-scope.mjs');
  const { lease: _lease, ...checks } = update;
  const context = { app: raw, cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  await assert.rejects(runInNewContext(`(async () => { ${guardedCode('await app.click(17); await app.click(13);', update.window, update.reason, undefined, checks)} })()`, context),
    /sleight stopped before click\(13\)/);
  assert.deepEqual(calls, ['read', 17, 'read']);
  // Run this same recorded native case through the shared Glide peer. App
  // identity and sparse fixture IDs are adapted there, never the requested clicks.
  const clicked = [], output = [];
  const peer = glideTreePeer(t, {before:recording.before, snapshots:[recording.before, recording.after],
    code:'await app.click(17); await app.click(13);', clicked, output});
  await peer.run();
  assert.deepEqual(clicked, [17, 13]);
});

// The engine tests above inspect in-realm guard setup. This peer checks their
// numbered-window invariant across the own-runtime adapter instead.
test('Glide adapter: numbered handles retain their own delivered window', { skip: replWorkerSkip }, async t => {
  const { glideIdentityRelay } = await import('./helpers/native-identity-relay.mjs');
  const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n';
  const first = header + '\t1 button First, ID: first\n\t2 button Other';
  const second = header + '\t1 button Other\n\t2 button Second, ID: second';
  const f = await glideIdentityRelay(t, { initial: first, twoWindows: true, plainAction: true,
    onRequest(method, params, state) {
      if (method === 'click') return { window: state.window, readId: params.readId, delivery: 'sent-verified' };
    } });
  await f.js('let first=await cua.getApp("Calculator");');
  f.change(second); await f.js('let second=await cua.getApp("Other");');
  f.change(first);
  let result = await f.js('await first.click(1);');
  assert.equal(result.isError, false, JSON.stringify(result));
  f.change(second); result = await f.js('await second.click(2);');
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => [row.params.windowId, row.params.args]), [['101', [1]], ['102', [2]]]);
});

// Native peers of the engine cases above. scroll keeps target 2 with native
// direction and distance arguments. In-realm setup is checked by its effect.
const nativeTree = rows => 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n' + rows;
const nativeFirst = nativeTree('\t1 text Gap\n\t2 button First, ID: first');
const nativeSecond = nativeTree('\t1 text Gap\n\t2 button Target, ID: target');
async function numberPeer(t, { first = nativeFirst, second = nativeSecond, separateApps = false, onRead, onAction } = {}) {
  const { glideIdentityRelay } = await import('./helpers/native-identity-relay.mjs');
  const trees = new Map([['101', first], ['102', second]]);
  const retained = new Map(), sent = [];
  let readId = 0;
  const f = await glideIdentityRelay(t, { initial: first, twoWindows: true, realPolicy: true,
    onRequest: async (method, params, state) => {
      const id = state.window.windowId;
      const currentWindow = () => ({ ...state.window,
        ...id === '102' && separateApps ? {pid:121,processStart:'100.26',bundleId:'test.fixture.second',app:'Other'} : {},
        title: /^Window: "([^"]*)"/.exec(trees.get(id))?.[1] });
      if (method === 'resolveApp') {
        const window=currentWindow();
        return {app:{id:window.bundleId,name:window.app,pid:window.pid,processStart:window.processStart},windows:[window]};
      }
      if (method === 'verifyWindowIdentity' && !params.args) return { window: currentWindow() };
      if (method === 'getAXState') {
        await onRead?.(params, trees);
        const tree = trees.get(id), latest = ++readId;
        retained.set(id, { readId: latest, rows: elementLines(tree) });
        return { rowKeys:[objectKeys(tree)], window:currentWindow(), text:id === '102' && separateApps ? tree.replace('App: Calculator.','App: Other.') : tree, readId:latest, truncated:false };
      }
      if (['click','setValue','selectText','performSecondaryAction','scroll'].includes(method)) {
        if (params.keptRead) {
          const read = retained.get(id), target = params.args[0];
          assert.equal(params.readId, read?.readId, 'the request binds the retained map for this window');
          // Model the gate's live recheck for the peer's numbered button rows.
          if (read.rows.get(target) !== elementLines(trees.get(id)).get(target))
            throw Object.assign(Error('TARGET_CHANGED'), { code: 'TARGET_CHANGED', delivery: 'not-sent', retry: 'safe' });
        }
        await onAction?.(method, params, trees);
        sent.push({ method, params });
        return { window:currentWindow(), delivery:'sent-verified' };
      }
    } });
  for (const code of ['let second=await cua.getApp("Other");', 'let first=await cua.getApp("Calculator");']) {
    const result = await f.js(code); assert.equal(result.isError, false, JSON.stringify(result));
  }
  return { ...f, trees, actions: () => sent };
}

for (const [method, args] of [['click','2'], ['setValue','2,"value"'], ['selectText','2,"value"'],
  ['performSecondaryAction','2,"value"'], ['scroll','2,"down",1']])
test(`Glide peer: ${method} binds the numbered handle's own window`, { skip: replWorkerSkip }, async t => {
  const f = await numberPeer(t);
  const result = await f.js(`await second.${method}(${args});`);
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.deepEqual(f.actions().map(row => [row.method,row.params.windowId,row.params.args[0]]),[[method,'102',2]]);
});

test('Glide peer: an unchanged second-app number keeps its own acquired app lease', { skip: replWorkerSkip }, async t => {
  const f = await numberPeer(t,{separateApps:true});
  const result = await f.js('await second.click(2);');
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.deepEqual(f.actions().map(row => [row.params.windowId, row.params.args[0]]), [['102', 2]]);
});

test('Glide peer: pickFromList checks target 2 in the numbered handle window',{ skip: replWorkerSkip }, async t=>{
  const f=await numberPeer(t), before=f.calls.length;
  const result=await f.js('await second.pickFromList(2,"value");');
  assert.equal(result.isError,true,JSON.stringify(result));
  assert.match(JSON.stringify(result),/Element 2 is not a list or one of its rows/);
  assert.deepEqual(f.calls.slice(before).filter(row=>row.method === 'getAXState').map(row=>row.params.windowId),['102']);
  assert.equal(f.actions().length,0);
});

test('Glide peer: a changed second-window element still dispatches to its own app', { skip: replWorkerSkip }, async t => {
  const f = await numberPeer(t,{separateApps:true});
  f.trees.set('102',nativeSecond.replace('Target, ID: target','Replacement, ID: replacement'));
  const result=await f.js('await second.click(2);');
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.deepEqual(f.actions().map(row => [row.params.windowId, row.params.args]), [['102', [2]]]);
});

test('Glide peer: an untracked alias keeps its own native number authority', { skip: replWorkerSkip }, async t => {
  const f = await numberPeer(t);
  assert.equal((await f.js('var untracked=second;')).isError, false);
  f.trees.set('102', nativeSecond.replace('Target, ID: target', 'Replacement, ID: replacement'));
  const result = await f.js('await untracked.click(2);');
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result), /ReferenceError|not defined/);
  assert.deepEqual(f.actions().map(row => [row.params.windowId, row.params.args]), [['102', [2]]]);
});

test('Glide peer: a handle with no target element lines has no borrowed number authority', { skip: replWorkerSkip }, async t => {
  const f=await numberPeer(t,{second:nativeTree('')});
  const result=await f.js('await second.click(2);');
  assert.equal(result.isError,true,JSON.stringify(result));
  assert.match(JSON.stringify(result),/ELEMENT_NOT_FOUND/);
  assert.equal(f.actions().length,0);
});

test('Glide peer: a delayed other-handle tree cannot replace delivered target identity', { skip: replWorkerSkip }, async t => {
  let release, entered, slow = false;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const f = await numberPeer(t, { async onRead(params) {
    if (slow && params.windowId === '101') { slow = false; entered(); await held; }
  } });
  f.trees.set('101', nativeFirst.replace('First, ID: first', 'Wrong window, ID: poison'));
  slow = true;
  const delayed = f.js('await first.getAXState();'); await started;
  assert.equal(f.actions().length, 0); release();
  const read = await delayed;
  assert.match(JSON.stringify(read), /Wrong window/);
  const before = f.calls.length;
  const result = await f.js('await second.click(2);');
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.deepEqual(f.actions().map(row => [row.params.windowId, row.params.args]), [['102', [2]]]);
  assert.doesNotMatch(JSON.stringify(result), /poison|Wrong window/);
});

for (const number of [10,99]) test('Glide peer: renumbering one window preserves other-handle number '+number,{ skip: replWorkerSkip }, async t=>{
  const rows=(app,count)=>Array.from({length:count},(_,i)=>`\t${i+2} link ${app} ${i}`).join('\n');
  const first=nativeTree('\t1 text Gap\n'+rows('First',60)),second=nativeTree('\t1 text Gap\n'+rows('Second',120));
  const f=await numberPeer(t,{first,second,onAction(_method,params,trees) {
    if (params.windowId === '101') trees.set('101',nativeTree('\t1 text Gap\n\t2 link First 0\n\t3 link Inserted\n'+
      Array.from({length:59},(_,i)=>`\t${i+4} link First ${i+1}`).join('\n')));
  }});
  assert.equal((await f.js('await first.click(2);')).isError,false);
  const result=await f.js(`await second.click(${number});`);
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.deepEqual(f.actions().map(row=>[row.params.windowId,row.params.args]),[['101',[2]],['102',[number]]]);
});

for (const code of ['await second.click(2); await first.click(2);','await first.click(2); await second.setValue(2,"value");'])
test('Glide peer: two numbered app handles keep their own checked app leases: '+code,{ skip: replWorkerSkip }, async t=>{
  const f=await numberPeer(t,{separateApps:true}), result=await f.js(code);
  // The ChatGPT engine keeps its single-window guard above. Glide checks each
  // action against that handle's acquired process, lease and delivered read.
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.deepEqual(f.actions().map(row=>[row.params.windowId,row.params.args[0]]),
    code.startsWith('await second') ? [['102',2],['101',2]] : [['101',2],['102',2]]);
});

test('Glide peer: retitling the same window binds the newly delivered sheet row',{ skip: replWorkerSkip }, async t=>{
  let opened=false;
  const f=await numberPeer(t,{onAction(_method,params,trees) {
    if (!opened && params.windowId === '101') { opened=true; trees.set('101',nativeTree('\t1 text Gap\n\t2 button Sheet OK').replace('Window: "Calculator"','Window: "First sheet"')); }
  }});
  assert.equal((await f.js('await first.click(2);')).isError,false);
  const result=await f.js('await first.click(2);');
  assert.equal(result.isError,false,JSON.stringify(result));
  assert.deepEqual(f.actions().map(row=>[row.params.windowId,row.params.args]),[['101',[2]],['101',[2]]]);
});

test('Glide peer: result budgeting removes unseen rows from output',{ skip: replWorkerSkip }, async t=>{
  const f=await numberPeer(t);
  f.trees.set('101',nativeTree(Array.from({length:2000},(_,i)=>`\t${i+1} button ${'label '.repeat(10)}${i}`).join('\n')));
  const read=await f.js('await first.getAXState();');
  assert.equal(read.isError,false,JSON.stringify(read));
  assert.match(JSON.stringify(read), /tree lines omitted/);
  // The first button replaces Gap. The last button at 2000 prints as 2001
  // and keeps that number when the labels shorten.
  assert.doesNotMatch(JSON.stringify(read), /2001 button/);
  f.trees.set('101', nativeTree(Array.from({length:2000},(_,i)=>`\t${i+1} button B${i}`).join('\n')));
  const visible = await f.js('await first.getAXState();');
  assert.equal(visible.isError, false, JSON.stringify(visible));
  assert.match(JSON.stringify(visible), /2001 button B1999/);
  const allowed = await f.js('await first.click(2001);');
  assert.equal(allowed.isError, false, JSON.stringify(allowed));
  assert.deepEqual(f.actions().map(row => [row.params.windowId, row.params.args]), [['101', [2000]]]);
});
