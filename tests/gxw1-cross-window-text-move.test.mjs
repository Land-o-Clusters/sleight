import { createCrossWindowTextMove, crossWindowMoveReceipt } from '../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs';
import baseTest, { before } from 'node:test';
import { nativeToolsSkip } from './fixtures/mac-driver-tools.mjs';
const test = (name, run) => baseTest(name, { skip: nativeToolsSkip }, run);
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { parityRuntime, plain, settle } from './fixtures/gpm7-runtime.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { nativeMove, prepareNativeMoveFixture } from './fixtures/gxw1-native.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
before(() => { if (!nativeToolsSkip) prepareNativeMoveFixture(); });
const recordings = JSON.parse(readFileSync(new URL('./fixtures/gxw1-recordings.json', import.meta.url)));
const gxd5Recording = JSON.parse(readFileSync(new URL('./fixtures/gxd5-recording.json', import.meta.url)));

async function replay(t, scenario = 'ok', { recording = recordings[0], args: changed = {}, runtime = {}, acquireDestination = true, verifyFault, mutant, helperReply, factory = parityRuntime, beforeDrag, beforeHelper, acquisition = "read", nativeParams } = {}) {
  const a = recording.windows.Source.window, b = recording.windows.Target.window;
  let active = a, reads = 0, helper, helperFailure;
  const afterHelper = [];
  const f = await factory(t, { ...runtime, localToolOptions: {
    dragExecutor() { assert.fail('GXW1 host executor is forbidden'); },
    runLocal() { assert.fail('GXW1 same-window action needs an explicit inert runner'); },
    ...runtime.localToolOptions,
  }, nativeError(method, params, request) {
    if (scenario !== 'desktop-range' || method !== 'localTool' || params.args[0] !== 'gxw1-text-move')
      return runtime.nativeError?.(method, params, request);
    helper = nativeMove({ scenario, params: params.args[1], before: recording.texts.Source.value,
      other: recording.texts.Target.value, moved: recording.texts.Source.value.match(/move-[a-f0-9]+/)[0] });
    return helper.fault;
  }, nativeRequest: async (method, params) => {
    if (helper) afterHelper.push(method);
    if (method === 'health') return { inputWitness: { state: 'listening' } };
    if (method === 'resolveApp') {
      const inspection = params.inspectGrant && params.inspectLaunch && runtime.dragInspection?.(active);
      if (inspection) return inspection;
      const id = params.selector?.windowId;
      if (id) active = id === a.windowId ? a : b;
      return { app: { id: active.bundleId, name: active.app, pid: active.pid, processStart: active.processStart,
        path: '/System/Applications/TextEdit.app', running: true }, windows: id ? [active] : [a, b] };
    }
    if (method === 'verifyWindowIdentity') {
      const w = params.windowId === a.windowId ? a : b;
      return { window: verifyFault?.(w, reads) ?? w };
    }
    if (method === 'getAXState') {
      reads++;
      const w = params.windowId === a.windowId ? a : b;
      return { window: w, readId: reads, truncated: false, text: `Window: "${w.title}", App: TextEdit.\n0 standard window ${w.title}\n\t1 scroll area\n\t\t2 text entry area (focused, settable) ID: First Text View` };
    }
    if (['typeText', 'click'].includes(method)) return { window: params.windowId === a.windowId ? a : b, delivery: 'sent-verified' };
    if (method === 'localTool' && params.args[0] === 'select-window.js') {
      active = params.args[1].url?.includes(b.title) ? b : a;
      if (runtime.nativeSelection) {
        const value = nativeMove({ selection: selectionTrial(recording, params.args[1], runtime.selectionFault),
          mutant: runtime.selectionMutant }).result;
        return runtime.selectionIdentity ? { ...value, identity: runtime.selectionIdentity } : value;
      }
      return { ok: true, target: { app: active.app, appId: active.bundleId, title: active.title },
        identity: { pid: active.pid, processStart: active.processStart, windowNumber: Number(active.windowId) } };
    }
    if (method === 'localTool' && params.args[0] === 'gxw1-text-move') {
      if (beforeHelper) await beforeHelper(f,params.args[1]);
      try { helper = nativeMove({ scenario, params: nativeParams ? nativeParams(structuredClone(params.args[1])) : params.args[1], mutant,
        before: recording.texts.Source.value, other: recording.texts.Target.value,
        moved: recording.texts.Source.value.match(/move-[a-f0-9]+/)[0] }); } catch (error) { helperFailure = error; throw error; }
      return helperReply ? helperReply(helper.result) : helper.result;
    }
  } });
  if (acquireDestination) {
    f.patch(b);
    const acquired = acquisition === 'select'
      ? await f.call('select_window', { app: b.bundleId, url: 'file:///fixture/' + b.title })
      : await f.call('js', { code: `var target = await cua.getApp({windowId:${JSON.stringify(b.windowId)}});` });
    assert.notEqual(acquired.result.isError, true, plain(acquired.result));
  }
  f.patch(a);
  const acquired = acquisition === 'select'
    ? await f.call('select_window', { app: a.bundleId, url: 'file:///fixture/' + a.title })
    : await f.call('js', { code: `var source = await cua.getApp({windowId:${JSON.stringify(a.windowId)}});` });
  assert.notEqual(acquired.result.isError, true, plain(acquired.result));
  if (beforeDrag) await beforeDrag(f);
  const args = { app: a.bundleId, from: 'the current text selection', to: 'end of line 2', windowId: Number(a.windowId), toWindowId: Number(b.windowId), ...changed };
  const reply = await f.call('drag', args);
  if (helperFailure) throw helperFailure;
  return { ...f, afterHelper, reply, text: plain(reply.result), get helper() { return helper; }, get helperFailure() { return helperFailure; }, a, b };
}

test('GXW1 AX checks the insertion and source between two edits, without a modifier event', async t => {
  for (const recording of recordings) {
    const f = await replay(t, 'ok', { recording });
    assert.equal(f.cards.length, 1, 'both window acquisitions and drag share the process decision');
    assert.equal(f.helper.result.ok, true, JSON.stringify(f.helper.result));
    assert.equal(f.helper.result.delivery, 'sent-unverified');
    assert.equal(f.helper.result.deliveryVerified, false);
    assert.equal(f.helper.writes, 2); assert.equal(f.helper.posts, 0);
    assert.deepEqual(f.helper.gate.map(post => [post.stage, post.step, post.field]),
      [['insert','range',1], ['insert','text',1], ['cut','range',0], ['cut','text',0]]);
    assert.equal(f.helper.sourceHasMoved, false); assert.equal(f.helper.destinationHasMoved, true);
    assert.deepEqual(f.helper.events, [
      'read-0-AXValue', 'read-0-AXSelectedTextRange', 'read-1-AXValue', 'select-1', 'write-1',
      'read-1-AXValue', 'read-0-AXValue', 'read-0-AXSelectedTextRange', 'select-0', 'write-0']);
    assert.doesNotMatch(f.text, /alpha|destination\\n|move-[a-f0-9]+/);
  }
});

for (const [scenario, code, writes, mutant] of [
  ['secure-a','SECURE_FIELD',0], ['secure-b','SECURE_FIELD',0], ['secure-ancestor','SECURE_FIELD',0,'secure'],
  ['secure-after','SECURE_FIELD',1], ['stop-before','USER_STOPPED',0], ['stop-insert','USER_STOPPED',1,'stop'],
  ['clipboard-before','CLIPBOARD_CHANGED',0], ['clipboard-cut','CLIPBOARD_CHANGED',1,'clipboard'],
  ['cut-timeout','AX_TIMEOUT',1], ['source-value-unavailable','AX_UNAVAILABLE',0],
  ['zero-fields','ACTION_UNSUPPORTED',0], ['two-fields','ACTION_UNSUPPORTED',0],
]) test('GXW1 ' + scenario, async t => {
  const { helper } = await replay(t, scenario);
  assert.equal(helper.result.code, code, JSON.stringify(helper));
  assert.equal(helper.writes, writes);
  if (scenario.startsWith('secure') && writes === 0) assert.equal(helper.reads, 0);
  if (mutant) {
    const broken = await replay(t, scenario, { mutant });
    assert.ok(broken.helper.writes > writes, JSON.stringify(broken.helper));
  }
});
test('GXW1 helper refuses a second process before reading', async t => {
  const nativeParams = params => { params.destination.pid += 1; return params; };
  const { helper } = await replay(t, 'ok', { nativeParams });
  assert.equal(helper.result.code, 'IDENTITY_CHANGED');
  assert.equal(helper.reads, 0);
  assert.equal(helper.writes, 0);
});
for (const [id, change, code] of [
  [2, w => ({ ...w, pid: w.pid + 1 }), 'IDENTITY_CHANGED'],
  [4, w => ({ ...w, processStart: 'replacement-start' }), 'IDENTITY_CHANGED'],
]) test(`GXW1 ${String(id).padStart(2, '0')} parent identity refuses before helper`, async t => {
  const f = await replay(t, 'ok', { verifyFault: (w, reads) => reads >= 2 ? change(w) : w });
  assert.match(f.text, new RegExp(code)); assert.equal(f.helper, undefined);
});

test('GXW1 05 destination was never acquired', async t => {
  const f = await replay(t, 'ok', { acquireDestination: false });
  assert.match(f.text, /IDENTITY_UNVERIFIED/); assert.equal(f.helper, undefined);
});
test('GXW1 06 another app with the same title has no acquisition', async t => {
  const f = await replay(t, 'ok', { acquireDestination: false, args: { toWindowId: 999999 } });
  assert.match(f.text, /IDENTITY_UNVERIFIED/); assert.equal(f.helper, undefined);
});
test('GXW1 07 missing or equal source window', async t => {
  for (const args of [{ windowId: undefined }, { toWindowId: Number(recordings[0].windows.Source.window.windowId) }]) {
    const f = await replay(t, 'ok', { args }); assert.match(f.text, /INVALID_PARAMS/); assert.equal(f.helper, undefined);
  }
});
test('GXW1 08 unsupported cross-window endpoints and timing', async t => {
  for (const args of [{ from: [1, 2], to: [3, 4] }, { from: 2, to: 3 }, { from: { id: 'field' } },
    { from: 'alpha.txt', to: 'Archive' }, { from: 2 }, { holdMs: 0 }, { steps: 1 }]) {
    const f = await replay(t, 'ok', { args }); assert.match(f.text, /ACTION_UNSUPPORTED/); assert.equal(f.helper, undefined);
  }
});
// The two acquisitions use one-shot approvals, so the unresolved drag has no session grant.
async function unansweredOrDeclined(t, answer) {
  let questions = 0, attempts = 0, before;
  const f = await replay(t, 'ok', { beforeDrag(host) { before = host.calls.length; }, runtime: {
    async runtimeFactory(options) {
      const scope = process.env.SLEIGHT_APPROVAL_SCOPE;
      process.env.SLEIGHT_APPROVAL_SCOPE = 'once';
      try { return await runOwnRuntime(options); }
      finally {
        if (scope === undefined) delete process.env.SLEIGHT_APPROVAL_SCOPE;
        else process.env.SLEIGHT_APPROVAL_SCOPE = scope;
      }
    },
    dragInspection() { if (before !== undefined) { attempts++; return { windows: [] }; } },
    ask(message) {
      if (!/move the current/.test(message)) return 'accept';
      questions++;
      return answer;
    },
  } });
  assert.equal(attempts, 1);
  assert.equal(questions, 1);
  assert.equal(f.reply.result.isError, true, f.text);
  assert.match(f.text, /nothing changed/);
  assert.equal(f.helper, undefined);
  assert.deepEqual(f.calls.slice(before).filter(c => !['resolveApp','health','inputGateState'].includes(c.method)), []);
  return f;
}
test('GXW1 09 declined approval has no text reads or writes', async t => {
  const f = await unansweredOrDeclined(t, 'decline');
  assert.match(f.text, /APP_DECLINED/);
});
test('GXW1 22 out-of-range and malformed line numbers refuse', async t => {
  for (const line of ['0', '-1', '1.5', '9007199254740992', '999']) {
    const f = await replay(t, 'ok', { args: { to: 'end of line ' + line } });
    assert.match(f.text, /ACTION_UNSUPPORTED/);
    assert.equal(f.helper?.writes ?? 0, 0);
  }
});
test('GXW1 28 explicit text drags refuse minimized or off-desktop endpoints and another document’s selection', async t => {
  for (const [name, patch] of [['Target', { minimized: true }], ['Target', { onScreen: false }],
    ['Source', { onScreen: false }], ['Source', { minimized: true }]]) {
    const recording = structuredClone(recordings[0]);
    Object.assign(recording.windows[name].window, patch);
    const f = await replay(t, 'ok', { recording });
    assert.equal(f.helper.result.ok, false, JSON.stringify(f.helper));
    assert.deepEqual([f.helper.sets, f.helper.writes], [0, 0]);
  }
  for (const scenario of ['wrong-ancestor', 'focus-in-b']) {
    const f = await replay(t, scenario);
    assert.equal(f.helper.result.ok, false);
    assert.deepEqual([f.helper.sets, f.helper.writes, f.helper.reads], [0, 0, 0]);
  }
  const interrupted = await replay(t, 'switch-after-range');
  assert.deepEqual([interrupted.helper.sets, interrupted.helper.writes], [1, 0]);
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverCrossWindow.swift', import.meta.url), 'utf8');
  assertNoForeground(source);
  for (const forbidden of ['CGEvent(mouseEventSource: nil)', 'AXRaise', 'activate()', 'hitTest(point)', 'event.postToPid(pid)'])
    assert.throws(() => assertNoForeground(source + '\n' + forbidden), /foreground|pointer|raw input/);
});
test('D194: same-window range write stops on desktop change without a recovery read', async t => {
  const same = { acquireDestination: false, args: { toWindowId: undefined, to: 'end of line 1' } };
  const hidden = await replay(t, 'same-hidden-window', same);
  assert.equal(hidden.helper.result.ok, false);
  assert.deepEqual([hidden.helper.sets, hidden.helper.writes], [0, 0]);
  const f = await replay(t, 'desktop-range', same);
  assert.equal(f.helper?.fault?.reason, 'desktop-changed', f.text);
  assert.deepEqual([f.helper.sets, f.helper.writes], [1, 0]);
  assert.equal(f.reply.result.isError, true);
  assert.match(f.text, /desktop changed.*next=stop-tell-user/i);
  assert.match(f.text, /sent-unverified|unknown/);
  assert.doesNotMatch(f.text, /Cmd\+Z|nothing changed|Read the window/i);
  assert.deepEqual(f.afterHelper, []);
});
test('D194: desktop change after a range write is terminal in the public drag receipt', async t => {
  const f = await replay(t, 'desktop-range');
  assert.deepEqual([f.helper.sets, f.helper.writes], [1, 0]);
  assert.equal(f.helper.fault?.reason, 'desktop-changed', JSON.stringify(f.helper));
  assert.equal(f.reply.result.isError, true);
  assert.match(f.text, /desktop changed.*next=stop-tell-user/i);
  assert.match(f.text, /sent-unverified|unknown/);
  assert.doesNotMatch(f.text, /Read both windows|Cmd\+Z|nothing changed/);
  assert.deepEqual(f.afterHelper, []);
});
for (const [scenario, code] of [['desktop-clipboard', 'CLIPBOARD_CHANGED'], ['desktop-unhealthy', 'DEADLINE_EXCEEDED']])
  test('D194: GXW1 desktop change preserves ' + code, async t => {
    const f = await replay(t, scenario);
    const failure = f.helper.fault ?? f.helper.result;
    assert.equal(failure.code, code, JSON.stringify(f.helper));
    if (scenario === 'desktop-unhealthy') assert.equal(failure.unhealthy, true);
    assert.deepEqual([f.helper.sets, f.helper.writes], [0, 0]);
    assert.doesNotMatch(f.text, /desktop changed/i);
  });
test('GXW1 29 bad helper path and destination are unconfirmed protocol errors', async t => {
  for (const patch of [{ path: 'foreground' }, { toWindowId: '999999' }]) {
    const f = await replay(t, 'ok', { helperReply: result => ({ ...result, ...patch }) });
    // D109: no window-specific undo advice without both verified windows.
    assert.match(f.text, /DRIVER_PROTOCOL/); assert.match(f.text, /unknown/); assert.doesNotMatch(f.text, /Cmd\+Z/);
  }
});
test('GXW1 30 document and moved text stay out of failure results and traces', async t => {
  const recording = recordings[0], secret = recording.texts.Source.value, logs = [];
  const f = await replay(t, 'rollback-error', { runtime: { logging: () => ({ trace: (...args) => logs.push(args) }) }, helperReply: result => ({ ...result, text: secret, error: secret, reason: secret, index: 6, characterCount: 13 }) });
  assert.doesNotMatch(f.text, /alpha|destination|move-[a-f0-9]+|characterCount|index/);
  const outputs = { notices: f.notices, calls: f.calls, logs: logs, helper: f.helper };
  assertPrivate(outputs);
  for (const channel of Object.keys(outputs))
    assert.throws(() => assertPrivate({ ...outputs, [channel]: 'alpha move-secret omega' }), /document text/);
});

test('GXW1 09 unanswered approval refuses without helper input',async t=>{
  const f = await unansweredOrDeclined(t, 'cancel');
  assert.match(f.text, /APP_DECLINED|APPROVAL_UNANSWERED/);
});
test('GXW1 24 clipboard change latches the rest of the turn',async t=>{
  const f=await replay(t,'clipboard-cut');
  const reply=await f.call('js',{code:'await source.pressKey("Right");'});
  assert.match(plain(reply.result),/CLIPBOARD_CHANGED/);
  assert.equal(f.calls.some(row=>row.method==='pressKey'),false);
});
for(const action of ['reset','endTurn','cancelPending'])test(`GXW1 05 ${action} clears retained acquisitions`,async t=>{
  const f=await replay(t,'ok',{beforeDrag:f=>f.owner.runtime.safety[action]()});
  assert.match(f.text,/IDENTITY_UNVERIFIED/);assert.equal(f.helper,undefined);
});

test('GXW1 real client registers one Stop control for the bound source', async t => {
  const controls=[];
  const f=await replay(t,'ok',{runtime:{hoverStopControl:{begin:async(params)=>{controls.push(params);return()=>{};}}}});
  assert.equal(f.helper.result.delivery, 'sent-unverified');
  assert.equal(controls.length,1);
  assert.equal(controls[0].args[0],'gxw1-text-move');
  assert.equal(controls[0].args[1].source.windowId,f.a.windowId);
  assert.equal(controls[0].args[1].destination.windowId,f.b.windowId);
});

for (const action of ['reset','internal endTurn']) test(`GXW1 24 clipboard refusal survives ${action}`, async t => {
  const f=await replay(t,'clipboard-cut');
  if(action==='reset') await f.owner.runtime.safety.reset();
  else await f.owner.runtime.safety.endTurn({clipboardTurnEnded:false});
  const reply=await f.call('js',{code:`var resumed = await cua.getApp({windowId:${JSON.stringify(f.a.windowId)}}); await resumed.pressKey("Right");`});
  assert.match(plain(reply.result),/CLIPBOARD_CHANGED/);
  assert.equal(f.calls.some(row=>row.method==='pressKey'),false);
});

function assertNoForeground(source) {
  assert.doesNotMatch(source, /AXRaise|activate\s*\(|hitTest|mouseEvent|CGWarp|CGDisplayMove|switchSpace/i, 'foreground or pointer operation');
  assert.doesNotMatch(source, /postToPid|DriverInputSink|AXUIElementSetAttributeValue|semantic\.set\(/, 'raw input outside the gate');
  assert.equal((source.match(/\bDriverGate\.post\(/g) ?? []).length, 1, 'one gate entry');
  assert.doesNotMatch(source, /\.shift\b|\.settle\(/, 'AX moves send no modifier events');
}
function assertPrivate(value) {
  assert.doesNotMatch(JSON.stringify(value), /alpha|destination\\n|move-[a-f0-9]+|move-secret|characterCount/, 'document text escaped');
}
const gxd3Recording = recordings.find(row => row.recording === 'gxd3-live-textedit-window-drag-r3');
function selectionTrial(recording, args, fault) {
  const windows = Object.values(recording.windows).map(row => row.window), a = windows[0];
  // gint18 r1 trace 15/22: title, pid, start, CG frame/number and _NS:31.
  // AXWindowNumber is absent in that recording. Main/rename, panel layer 3 and absent CG rows are explicit fault schedules.
  return { args, fixture: { frontPID: 999, driverIdentities: windows,
    apps: [{ appId: a.bundleId, name: a.app, pid: a.pid, processStart: a.processStart, active: false,
      tree: { AXWindows: windows.map(w => ({ AXRole: 'AXWindow', AXTitle: w.title,
        AXIdentifier: w.windowIdentifier, AXDocument: 'file:///fixture/' + w.title,
        AXPosition: [w.bounds.x,w.bounds.y], AXSize: [w.bounds.width,w.bounds.height],
        ...fault === 'main' ? { mainStatus: -1 } : {},
        ...fault === 'floating' ? { mainStatus: -1, raiseStatus: -1 } : {}, ...fault === 'rename' ? { rename: 'replaced' } : {} })) } }],
    cg: fault === 'null-number' ? [] : windows.map(w => ({ kCGWindowOwnerPID: w.pid, kCGWindowNumber: Number(w.windowId), kCGWindowLayer: fault === 'floating' ? 3 : w.layer,
      kCGWindowBounds: { X: w.bounds.x, Y: w.bounds.y, Width: w.bounds.width, Height: w.bounds.height } })) } };
}
test('GXD5b native floating-panel and null-number successes never replace a read', () => {
  const a = gxd5Recording.windows.Source.window;
  // The frame/title/pid come from gint18 r1 trace 15. Layer 3 and failed
  // AXMain/AXRaise are the explicit schedule used by GNT4's recorded panel tests.
  // Removing all CG rows is a missing-number fault, not a claimed live window.
  for (const fault of ['floating', 'null-number']) {
    const selection = selectionTrial(gxd5Recording, { app: a.bundleId, title: a.title }, fault);
    const check = value => {
      assert.equal(value.result.ok, true, JSON.stringify(value));
      assert.equal(value.result.identity.pid, a.pid);
      assert.equal(value.result.identity.windowNumber, fault === 'null-number' ? null : Number(a.windowId));
      assert.equal(Object.hasOwn(value.result, 'delivery'), false);
      assert.notEqual(value.result.deliveryVerified, true);
      if (fault === 'floating') assert.equal(value.events.some(event => ['action', 'main'].includes(event[0])), false);
    };
    check(nativeMove({ selection }));
    assert.throws(() => check(nativeMove({ selection, mutant: 'selectReceipt' })), { code: 'ERR_ASSERTION' });
  }
});
test('GXD5 failed native selection cannot grant a verified delivery receipt', () => {
  const a = gxd5Recording.windows.Source.window;
  for (const fault of ['main','rename']) {
    const value = nativeMove({ selection: selectionTrial(gxd5Recording, { app: a.bundleId, title: a.title }, fault) });
    assert.equal(value.result.ok, false); assert.notEqual(value.result.delivery, 'sent-verified');
  }
});
const crossArgs = recording => ({ app: recording.windows.Source.window.bundleId,
  windowId: Number(recording.windows.Source.window.windowId), toWindowId: Number(recording.windows.Target.window.windowId),
  from: 'the current text selection', to: 'end of line 2' });
test('GINT16 a declined approval stays declined for the later move', async t => {
  let declining = false, declines = 0, declinesBefore = 0, beforeMove;
  const args = crossArgs(gxd3Recording);
  const f = await replay(t, 'ok', { recording: gxd3Recording,
    runtime: { ask() { if (declining) { declines++; return 'decline'; } return 'accept'; },
      dragInspection(w) {
        if (!declining) return;
        const path = '/System/Applications/TextEdit.app';
        return { app: { id: w.bundleId, name: w.app, pid: w.pid, processStart: w.processStart, path, running: true,
          identity: { bundleId: w.bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit',
            codeIdentifier: w.bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } }, windows: [w] };
      },
      localToolOptions: { dragExecutor() { assert.fail('Host executor forbidden'); },
        runLocal() { assert.fail('Declined drag reached an action runner'); } } },
    beforeDrag: async f => {
      await f.call('js', { code: `var source = await cua.getApp({windowId:"${args.windowId}"});` });
      assert.equal(f.cards.length, 1);
      declining = true; // The drag now has signer proof the original process-only grant lacked.
      const reply = await f.call('drag', { app: args.app, windowId: args.windowId, toWindowId: args.toWindowId, from: args.from, to: args.to });
      assert.equal(reply.result.isError, true); assert.ok(declines > 0, 'an actual approval was declined');
      assert.match(plain(reply.result), /APP_DECLINED|didn't allow/);
      assert.equal(f.cards.length, 2);
      for (const id of [args.windowId, args.toWindowId]) {
        const retry = await f.call('js', { code: `await cua.getApp({windowId:"${id}"});` });
        assert.equal(retry.result.isError, true);
        assert.match(plain(retry.result), /app access was declined/);
      }
      declinesBefore = declines;
      beforeMove = f.calls.length;
    } });
  // A denied reacquisition leaves no window pair to dispatch.
  assert.equal(f.reply.result.isError, true);
  assert.match(f.text, /IDENTITY_UNVERIFIED/);
  assert.equal(f.helper, undefined);
  assert.equal(declines, 1);
  assert.equal(f.cards.length, 2);
  t.diagnostic(`declines before=${declinesBefore} after=${declines}`);
  assert.equal(f.calls.slice(beforeMove).filter(row => row.method === 'localTool' && row.params.args[0] === 'gxw1-text-move').length, 0);
  t.diagnostic('declinedMoveNativeMetadataFrames=' + (f.calls.length - beforeMove));
});
test('GINT16 relay Interrupt clears acquisitions through the actual Stop path', async t => {
  const args = crossArgs(gxd3Recording);
  const f = await replay(t, 'ok', { recording: gxd3Recording, beforeDrag: async f => {
    assert.equal(f.owner.runtime.safety.numberDragInvocation(args), null);
    await f.call('turn_ended', { hook_event_name: 'Interrupt' });
    assert.throws(() => f.owner.runtime.safety.numberDragInvocation(args), /IDENTITY_UNVERIFIED/);
  } });
  assert.equal(f.reply.result.isError, true, f.text); assert.equal(f.helper, undefined);
});
