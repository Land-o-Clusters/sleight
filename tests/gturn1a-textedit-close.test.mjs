import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const { fixture } = await import('./fixtures/gls2-runtime.mjs');

// gint33b-glide-r1/r2: T17 and trace 52656/65183:31.
// gint33b-glide-r3: T17/T24 and trace 77023:29/36. Full AX replies are T15 from each round and R3 T19.
const rows = readFileSync(new URL('./fixtures/gturn1a-textedit-close.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n').map(JSON.parse);
const [g1, g2, g3Save, g3] = rows.slice(0, 8).reduce((calls, row, index) => {
    if (index % 2 === 0) calls.push({ code: row.message.content.find(item => item.type === 'tool_use').input.code });
    else calls.at(-1).result = row.msg.result;
    return calls;
  }, []);
const [r1Edit, r2Edit, r3Edit, r3Saved] = rows.slice(8).map(row => row.message.content[0].content
  .find(item => item.text.startsWith('Window:')).text);
const body = result => result.content.map(item => item.text ?? '').join('\n');
const fault = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'safe' });
const saveReceipt = /saved: observed .*file on disk changed|pressKey super\+s -> saved/;

async function textEdit(t, { recorded = g3, closure = 'missing', person = false, personFault, privateTrace, intercept,
  keysDelivered = 1, targetActive, helperGeneration, beforeClosePoll, closeFault = 'IDENTITY_UNVERIFIED', patch = {} } = {}) {
  const window = { ...recorded.result._meta['codex/toolSurface'].window, ...patch };
  const path = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gturn1a-'))), window.title);
  const url = pathToFileURL(path).href;
  const localTree = text => text.replace(/file:\/\/[^\s,]+/, url);
  const before = localTree(recorded === g1 ? r1Edit : recorded === g2 ? r2Edit : r3Edit);
  const after = recorded === g3 ? localTree(r3Saved) : before;
  writeFileSync(path, 'alpha beta gamma\n');
  utimesSync(path, 1000, 1000);
  let saved = false;
  let closePosted = false;
  let readId = 0;
  const f = await fixture(t, { initial: before, wireClient: !helperGeneration, windowPatch: window, privateTrace, helperGeneration,
    twoWindows: true,
    onRequest(method, params) {
      const reply = intercept?.(method, params, window, readId);
      if (reply !== undefined) return reply;
      const other = params.windowId === '102' || params.selector?.windowId === '102';
      const selected = other ? { ...window, windowId: '102' } : window;
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [selected] };
      if (method === 'personState') {
        if (!other && closePosted) {
          beforeClosePoll?.();
          if (personFault) throw fault(personFault);
        }
        return { token: 'fixture', touchEpoch: 7, personTookOver: person && closePosted,
          ...targetActive === undefined ? {} : { targetActive } };
      }
      if (method === 'pressKey') {
        if (other) return { window: selected, readId, delivery: 'sent-verified', keysDelivered: 1 };
        if (params.args[0] === 'super+s') {
          saved = true;
          writeFileSync(path, 'alpha delta gamma\n');
          utimesSync(path, 2000, 2000);
        } else {
          assert.equal(params.args[0], 'super+w');
          closePosted = true;
        }
        return { window, readId, delivery: 'sent-unverified', keysDelivered: params.args[0] === 'super+w' ? keysDelivered : 1 };
      }
      if (method === 'getAXState') {
        if (other) return { window: selected, text: before, readId: ++readId, truncated: false };
        if (closePosted && closure === 'sheet')
          return { window, text: after.split('\n').slice(0, 2).join('\n') + '\n\t1 sheet Save changes?\n\t\t2 button Cancel', readId: ++readId, truncated: false };
        if (closePosted) throw fault(closeFault);
        return { window, text: saved ? after : before, readId: ++readId, truncated: false };
      }
      if (method === 'verifyWindowIdentity' && params.args) {
        if (closure === 'missing') throw fault('AX_UNAVAILABLE');
        if (closure === 'fast') return { ...window, match: 'native-window-absent+quiet', ownClose: true, closedWindow: true };
        const closed = ['exact', 'other-pid', 'no-attestation'].includes(closure);
        return { ...window, pid: closure === 'other-pid' ? window.pid + 1 : window.pid,
          ...params.ownClose && closure !== 'no-attestation' ? { ownClose: true } : {},
          match: 'native-ax+leased-pid', windowCount: closed ? 0 : 1, closedLastWindow: closed, closedWindow: closed };
      }
    } });
  const acquisition = await f.js('let __sleightOpenedApp0 = await cua.getApp("TextEdit"); let app = __sleightOpenedApp0;');
  assert.equal(acquisition.isError, false, body(acquisition));
  return f;
}

const sentKeys = f => f.calls.filter(row => row.method === 'pressKey').map(row => row.params.args[0]);
const proofs = f => f.calls.filter(row => row.method === 'verifyWindowIdentity' && row.params.args);

// D157 (strip1a, strip1b) deleted the own-close proof (the ownClose identity probe, its person witness, the D32
// receipt rules and the close-read verdicts). A post-action read that finds no window after Cmd+W still reports the
// close (runtime-select.mjs, WINDOW_NOT_FOUND or NO_WINDOWS_AVAILABLE). A sheet that Cmd+W raises stays visible.
test('gturn1a close shows a sheet the close raised', { skip: replWorkerSkip }, async t => {
  const f = await textEdit(t, { closure: 'sheet' });
  const result = await f.js('await app.pressKey("super+w");');
  assert.deepEqual(sentKeys(f), ['super+w']);
  assert.match(body(result), /sheet Save changes/);
  assert.equal(proofs(f).length, 0);
  assert.doesNotMatch(body(result), /window closed|Close unconfirmed after one bound-window check/);
});

// int15pair round 13, TextEdit T60–62 and X138–149. The screenshot loses the
// window and the automatic AX refresh then refuses the bound window number.
const screenshot = 'nodeRepl.emitImage(await app.getScreenshot());';
const caught = 'try { await app.getScreenshot(); } catch {}';
const close = 'await app.pressKey("super+w");';
// Word memo G-r1 C30, trace 73152:611. The screenshot failed separately before the AX refresh.
test('Insert Table OK loses its window ID after the click, leaving the document', { skip: replWorkerSkip }, async t => {
  let sent = false;
  const f = await fixture(t, { wireClient: true, windowPatch: { windowId: '303736', title: 'Insert Table' },
    initial: ['Window: "Insert Table", App: Calculator.', '0 standard window Insert Table',
      ...Array.from({ length: 20 }, (_, i) => '\t' + (i + 1) + ' text Value: Size'), '\t21 button OK'].join('\n'),
    onRequest(method, params, { window }) {
      if (method === 'click') sent = true;
      if (sent && method === 'getAXState') throw Object.assign(fault('IDENTITY_CHANGED'), {
          message: 'IDENTITY_CHANGED step=window-id', delivery: 'sent-unverified', retry: 'read-first' });
      if (method === 'getScreenshot') throw fault('AX_UNAVAILABLE');
      if (method === 'getState') return { errors: [], apps: [{ id: window.bundleId, pid: window.pid,
        processStart: window.processStart, running: true }], windows: [{ ...window, windowId: '102', title: 'Document' }] };
    } });
  const result = await f.js('let dlg = await cua.getApp({windowId:"303736"}); await dlg.click(21); nodeRepl.emitImage(await dlg.getScreenshot());');
  const out = body(result);
  assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args[0]), [21], out);
  assert.match(out, /window closed/, out);
  assert.match(out, /Remaining window IDs: 102/, out);
  assert.doesNotMatch(out, /IDENTITY_CHANGED/);
  assert.match(out, /AX_UNAVAILABLE/);
  assert.equal(result.isError, true);
});

for (const [scenario, { code = close + screenshot, key = 'super+w', step = 'window-id',
  inventory = 'empty', closed = false, separateFailure = false }] of [
  ['another document remains', { inventory: 'other', closed: true }],
  ['no windows remain', { closed: true }],
  ['Close alone', { code: close, closed: true }],
  ['still listed', { inventory: 'present' }],
  ['inventory unavailable', { inventory: 'throws' }],
  ['inventory error', { inventory: 'error' }],
  ['missing inventory', { inventory: 'missing' }],
  ['malformed row', { inventory: 'malformed' }],
  ['restarted app', { inventory: 'restarted' }],
  ['different identity step', { step: 'process-start' }],
  ['non-Close', { key: 'super+a', code: 'await app.pressKey("super+a");' + screenshot, separateFailure: true }],
  ['another window', { code: close + 'await other.getScreenshot();', separateFailure: true }],
  ['error before Close', { code: caught + close, separateFailure: true }],
  ['two errors', { code: close + caught + screenshot, separateFailure: true }],
  ['two actions', { code: 'await app.pressKey("super+a");' + close + screenshot, separateFailure: true }],
  ['JavaScript error', { code: close + caught + 'throw Error("separate failure");', separateFailure: true }],
  ['Stop', { inventory: 'stop', separateFailure: true }],
]) test('gclose2 TextEdit post-read — ' + scenario, { skip: replWorkerSkip }, async t => {
  const previous = process.env.SLEIGHT_GLIDE_DECISIONS;
  process.env.SLEIGHT_GLIDE_DECISIONS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
    else process.env.SLEIGHT_GLIDE_DECISIONS = previous;
  });
  let posted = false;
  const refusals = [];
  const f = await textEdit(t, {
    privateTrace(event, data) { if (event === 'parent-identity-refusal') refusals.push(data); },
    intercept(method, params, window, readId) {
      if (method === 'pressKey') {
        posted = true;
        return { window, readId, delivery: 'sent-unverified', keysDelivered: 1 };
      }
      if (method === 'getScreenshot') throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
      if (!posted) return;
      if (method === 'getAXState') throw Object.assign(fault('IDENTITY_CHANGED'), {
        message: 'IDENTITY_CHANGED step=' + step, delivery: 'sent-unverified', retry: 'read-first',
      });
      if (method === 'getState') {
        if (inventory === 'throws') throw fault('AX_UNAVAILABLE');
        if (inventory === 'missing') return { apps: [], errors: [] };
        if (inventory === 'stop') f.runtime.safety.stop();
        const app = { id: window.bundleId, pid: window.pid, processStart: window.processStart, running: true };
        if (inventory === 'restarted') app.processStart = '1234.56';
        const windows = inventory === 'present' ? [window] : inventory === 'malformed' ? [{}] :
          inventory === 'other' ? [{ ...window, windowId: '102' }] : [];
        return { apps: [app], windows, errors: inventory === 'error' ? [{ source: 'windows', code: 'AX_UNAVAILABLE' }] : [] };
      }
    },
  });
  if (scenario === 'another window') {
    const acquisition = await f.js('let other = await cua.getApp({windowId:"102"});');
    assert.equal(acquisition.isError, false, body(acquisition));
  }
  const result = await f.js(code);
  const out = body(result);
  assert.deepEqual(sentKeys(f), scenario === 'two actions' ? ['super+a', key] : [key], out);
  assert.deepEqual(refusals, [{ method: 'getAXState', step }], out);
  if (closed) {
    assert.equal(result.isError, false, out);
    assert.match(out, /"status":"done"/);
    assert.match(out, /window closed/);
    if (code !== close) assert.match(out, /screenshot unavailable/i);
    assert.doesNotMatch(out, /IDENTITY_CHANGED|WINDOW_NOT_FOUND|call failed|partial|retry=/);
  } else {
    assert.equal(result.isError, true, out);
    if (separateFailure) {
      assert.match(out, inventory === 'stop' ? /USER_STOPPED|stopped/i : /WINDOW_NOT_FOUND/, out);
      if (inventory === 'stop') assert.doesNotMatch(out, /window closed/);
      if (scenario === 'non-Close') assert.match(out, /window closed/, out);
      assert.doesNotMatch(out, /screenshot unavailable/i);
    } else {
      assert.match(out, /IDENTITY_CHANGED/);
      assert.match(out, /sent-unverified/);
      assert.doesNotMatch(out, /window closed/);
    }
  }
  assert.equal(f.calls.filter(row => row.method === 'getState').length, step === 'window-id' ? 1 : 0);
});

test('gclose2 a refused Close cannot turn into a window check', { skip: replWorkerSkip }, async t => {
  const f = await textEdit(t, { intercept(method) {
    if (method === 'pressKey') throw Object.assign(fault('IDENTITY_CHANGED'), { message: 'IDENTITY_CHANGED step=window-id' });
  } });
  const result = await f.js(close);
  assert.equal(result.isError, true);
  assert.match(body(result), /IDENTITY_CHANGED/);
  assert.doesNotMatch(body(result), /window closed/);
  assert.equal(f.calls.some(row => row.method === 'getState'), false);
});

// 2026-12-22 and int17pair round 15: a closing window can answer AX_UNAVAILABLE, and Claude then checked by hand whether
// it had closed. The app's own bound windows decide.
const fading = { identityVerified: false }, open = { identityVerified: true }, bound = { windowId: '102', identityVerified: true };
for (const [scenario, { code = close, looks = [], app = {}, closed = false, polls = looks.length }] of [
  ['another document remains', { looks: [[bound]], closed: true }],
  ['still fading out, then gone', { looks: [[fading, bound], [bound]], closed: true }],
  ['a sheet slides in and the document answers again', { looks: [[fading, bound], [open, bound]] }],
  ['the document answers again at once', { looks: [[open, bound]] }],
  ['never leaves the list', { looks: [[fading, bound], [fading, bound], [fading, bound]] }],
  ['no window is listed', { looks: [[]] }],
  ['nothing else answers', { looks: [[{ ...bound, identityVerified: false }]] }],
  ['only another process answers', { looks: [[{ ...bound, pid: 4242 }]] }],
  ['the list is unavailable', { looks: [null] }],
  ['the app restarted', { looks: [[bound]], app: { processStart: '1234.56' } }],
  ['another key', { code: 'await app.pressKey("super+a");' }],
]) test('close1 AX_UNAVAILABLE after a key — ' + scenario, { skip: replWorkerSkip }, async t => {
  let seen = 0, selected = false, posted = false;
  const f = await textEdit(t, { closeFault: 'AX_UNAVAILABLE', intercept(method, params, window, readId) {
    if (method === 'pressKey') posted = true;
    if (method === 'pressKey' && params.args[0] === 'super+a') { selected = true; return { window, readId, delivery: 'sent-unverified', keysDelivered: 1 }; }
    if (method === 'getAXState' && selected) throw fault('AX_UNAVAILABLE');
    if (method !== 'resolveApp' || !posted) return;
    const windows = looks[seen++];
    if (!windows) throw fault('AX_UNAVAILABLE');
    return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart, running: true, ...app },
      windows: windows.map(row => ({ ...window, ...row })) };
  } });
  const result = await f.js(code), out = body(result);
  assert.equal(seen, polls, out);
  if (closed) {
    assert.equal(result.isError, false, out);
    assert.match(out, /window closed/);
    assert.doesNotMatch(out, /AX_UNAVAILABLE|partial/);
  } else {
    assert.match(out, /AX_UNAVAILABLE/);
    assert.doesNotMatch(out, /window closed/);
  }
});

for (const [scenario, { key = 'super+w', refusal = {}, application = {}, list = [open], polls = 1, recover = false, interrupt }] of [
  ['the document rebinds with a sheet', { recover: true }],
  ['the only window is fading, then presents a sheet', { recover: true, polls: 2 }],
  ['a failed second bind cannot prove a close', { interrupt: 'binding' }],
  ['quit never starts a close poll', { key: 'super+q', polls: 0 }],
  ['helper unhealthy', { refusal: { unhealthy: true }, polls: 0 }],
  ['person took over', { refusal: { personTookOver: true }, polls: 0 }],
  ['different app', { application: { id: 'org.other.app' }, list: [bound] }],
  ['different PID', { application: { pid: 4242 }, list: [bound] }],
  ['different window owner', { list: [{ ...open, pid: 4242 }] }],
  ['Stop generation changed during inventory', { interrupt: 'inventory', list: [bound] }],
  ['Stop generation changed during the new read', { interrupt: 'read' }],
  ['the helper breaks during the look', { interrupt: 'helper' }],
]) test('sheet1 Cmd+W recovery — ' + scenario, { skip: replWorkerSkip }, async t => {
  let posted = false, looks = 0, reads = 0;
  function interruptAt(point) {
    if (interrupt !== point) return;
    const stop = f.runtime.safety.stopState;
    assert.ok(stop.interrupt());
    assert.ok(stop.settle());
  }
  const f = await textEdit(t, { helperGeneration: () => 1, intercept(method, params, window, readId) {
    if (method === 'pressKey') {
      posted = true;
      return { window, readId, delivery: 'sent-unverified', keysDelivered: 1 };
    }
    if (!posted) return;
    if (method === 'getAXState') {
      if (++reads === 1) throw Object.assign(fault('AX_UNAVAILABLE'), refusal);
      if (interrupt === 'binding') throw fault('IDENTITY_UNVERIFIED');
      interruptAt('read');
      return { window, text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window\n\t1 sheet Keep changes?\n\t\t2 button Discard',
        readId: readId + 1, truncated: false };
    }
    if (method === 'resolveApp') {
      interruptAt('inventory');
      looks++;
      if (interrupt === 'helper') throw Object.assign(fault('DRIVER_UNHEALTHY'), { unhealthy: true });
      return { app: { id: window.bundleId, name: window.app, running: true, pid: window.pid, processStart: window.processStart, ...application },
        windows: (looks < polls ? [fading] : list).map(row => ({ ...window, ...row })) };
    }
  } });
  const result = await f.js('await app.pressKey("' + key + '");'), out = body(result);
  if (interrupt === 'helper') assert.match(out, /DRIVER_UNHEALTHY/);
  assert.deepEqual(sentKeys(f), [key], out);
  assert.equal(looks, polls, out);
  assert.equal(reads, recover || interrupt === 'read' || interrupt === 'binding' ? 2 : 1, out);
  assert.doesNotMatch(out, /window closed/);
  if (recover) {
    assert.equal(result.isError, false, out);
    assert.match(out, /sheet Keep changes\?[\s\S]*button Discard/);
  } else {
    assert.doesNotMatch(out, /Keep changes/);
    assert.equal(result.isError, true, out);
  }
});

for (const [scenario, { escape, dismissed, outside, pointer, closed, code = 'AX_UNAVAILABLE' }] of [
  ['Escape shows the still-open sheet and its buttons', { escape: true }],
  ['Escape dismissed the sheet', { escape: true, dismissed: true }],
  ['a sheet button closed the document', { closed: true }],
  ['a button outside the sheet gets no close inference', { outside: true }],
  ['a pointer click gets no close inference', { pointer: true }],
  ['a sheet button that leaves the window unbound starts no look', { code: 'IDENTITY_UNVERIFIED' }],
]) test('sheet1 on an existing sheet — ' + scenario, { skip: replWorkerSkip }, async t => {
  let sent = false, read = 0, looks = 0;
  const f = await textEdit(t, { helperGeneration: () => 1, intercept(method, params, window) {
    if (method === 'pressKey' || method === 'click') {
      assert.equal(sent, false);
      sent = true;
      return { window, readId: read, delivery: 'sent-unverified', retry: 'read-first',
        ...escape ? { keysDelivered: 1 } : { semanticPress: !pointer } };
    }
    if (method === 'getAXState') {
      if (sent && !escape) throw fault(code);
      const sheet = '\n\t2 sheet Changes\n\t\t3 split group\n\t\t\t4 button Discard\n\t\t\t5 button Cancel';
      return { window, readId: ++read, truncated: false,
        text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window\n\t1 button Format' +
          (sent && dismissed ? '' : sheet) };
    }
    if (sent && method === 'resolveApp') {
      looks++;
      return { app: { id: window.bundleId, name: window.app, running: true, pid: window.pid, processStart: window.processStart },
        windows: [{ ...window, ...bound }] };
    }
  } });
  const out = body(await f.js(escape ? 'await app.pressKey("Escape");' : 'await app.click(' + (outside ? 1 : 4) + ');'));
  assert.equal(sent, true, out);
  assert.equal(looks, closed ? 1 : 0, out);
  assert.equal(out.includes('window closed'), !!closed, out);
  assert.equal(out.includes('sheet is still open after Escape'), !!escape && !dismissed, out);
  if (escape) {
    assert.deepEqual(sentKeys(f), ['Escape']);
    assert.equal(f.calls.some(row => row.method === 'click'), false);
    if (!dismissed) assert.match(out, /sheet Changes[\s\S]*4 button Discard[\s\S]*5 button Cancel/);
  } else assert.equal(out.includes(code), !closed, out);
});

// close5: after Command-W, a window that left the screen while another window of the app answers fails as before.
// Only the error's words change. It proves no close: close2 to close4's reviews each found an open document there.
const words = "Command-W was sent and the window was off screen when checked, but sleight couldn't confirm it closed. Read the app before going on.";
const general = 'The app did not provide a usable accessibility response.';
const away = { ...fading, onScreen: false };
function listed(window, rows, app = {}) {
  return { app: { id: window.bundleId, name: window.app, running: true, pid: window.pid, processStart: window.processStart, ...app },
    windows: rows.map(row => ({ ...window, ...row })) };
}
// Cmd+W is sent, the first read of the window fails, and `look(n)` answers each inventory look. `back` lets the next
// read after that succeed with a sheet, which is what a plan's cleanup read finds.
async function afterClose(t, look, { error = 'AX_UNAVAILABLE', code = close, patch, screenshotFails, back } = {}) {
  const state = { looks: 0, reads: 0, readId: 10 };
  const f = await textEdit(t, { patch, intercept(method, params, window, readId) {
    if (params.windowId === '102' || params.selector?.windowId === '102') return;
    if (method === 'pressKey') {
      if (params.args[0] === 'super+w') state.posted = true;
      if (params.args[0] === 'super+s') return;
      return { window, readId: params.readId ?? readId, delivery: 'sent-unverified', keysDelivered: 1 };
    }
    if (!state.posted) return;
    if (method === 'getScreenshot' && screenshotFails)
      throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
    if (method === 'resolveApp') {
      const { rows, app } = look(++state.looks);
      state.bound = rows.some(row => !row.windowId && row.identityVerified === true);
      return listed(window, rows, app);
    }
    if (method === 'getAXState') {
      if (state.bound || back && ++state.reads > 1) return { window, readId: ++state.readId, truncated: false,
        text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window\n\t1 sheet Keep changes?\n\t\t2 button Cancel' };
      throw fault(error);
    }
  } });
  const result = await f.js(code);
  return { f, state, result, out: body(result) };
}

for (const error of ['AX_UNAVAILABLE', 'IDENTITY_UNVERIFIED'])
  test('close5 ' + error + ' after the window left the screen changes only its words', { skip: replWorkerSkip }, async t => {
    const gone = await afterClose(t, () => ({ rows: [away, bound] }), { error });
    const there = await afterClose(t, () => ({ rows: [fading, bound] }), { error });
    assert.equal(gone.result.isError, true, gone.out);
    assert.equal(gone.state.looks, 3, gone.out);
    assert.ok(gone.out.includes(words), gone.out);
    assert.equal(there.out.includes(words), false, there.out);
    const usual = error === 'AX_UNAVAILABLE' ? general : "The target's window identity could not be verified.";
    assert.equal(gone.out.replace(words, usual), there.out);
    assert.ok(gone.out.includes('sleight: ' + error + ': ' + words), gone.out);
  });

for (const [scenario, { rows = [away, bound], app, patch }] of [
  ['still on the screen', { rows: [fading, bound] }],
  ['another row is off the screen, this one is on it', { rows: [fading, { ...bound, onScreen: false }] }],
  ['the app is hidden', { app: { hidden: true } }],
  ['the window is hidden', { rows: [{ ...away, hidden: true }, bound] }],
  ['it was off the screen when read', { patch: { onScreen: false } }],
  ['no other window answers', { rows: [away] }],
  ['only another process answers', { rows: [away, { ...bound, pid: 4242 }] }],
  ['the record is another process', { rows: [{ ...away, pid: 4242 }, bound] }],
  ['the record has another start time', { rows: [{ ...away, processStart: '9.9' }, bound] }],
  ['the record is another app', { rows: [{ ...away, bundleId: 'org.other.app' }, bound] }],
  ['the record has no identity flag', { rows: [{ onScreen: false, identityVerified: undefined }, bound] }],
]) test('close5 keeps the general words — ' + scenario, { skip: replWorkerSkip }, async t => {
  const { result, out } = await afterClose(t, () => ({ rows, app }), { patch });
  assert.equal(result.isError, true, out);
  assert.match(out, /AX_UNAVAILABLE/);
  assert.equal(out.includes(words), false, out);
});

// close3-REVIEW-astra.md's fourteen false successes, as scripted samples: the window bound on look two, or never.
const astra = [
  ['1 a sheet sliding in, AX_UNAVAILABLE', {}],
  ['2 a sheet sliding in, IDENTITY_UNVERIFIED', { error: 'IDENTITY_UNVERIFIED' }],
  ['3 the only window', { alone: true }],
  ['4 Cancel', { button: 2 }],
  ['5 Keep', { button: 3 }],
  // With another writer (6) and without (7) the app answers the same.
  ['6 and 7 a save', { code: 'await app.pressKey("super+s");' + close }],
  ['8 a failed screenshot', { code: close + screenshot, screenshotFails: true }],
  ['9 the same sample three times', {}],
  ['10 a new sheet window beside it', { sibling: { windowId: '103', title: 'Keep changes?', identityVerified: true } }],
  ['11 the other window on another desktop', { sibling: { ...bound, onScreen: false } }],
  ['12 the app hidden', { mine: { hidden: true }, app: { hidden: true } }],
  ['13 off the screen', { mine: { onScreen: false } }],
  ['14 faded before the key', { patch: { faded: true } }],
];
for (const [scenario, { alone, button, sibling = bound, mine = {}, app, ...options }] of astra)
  for (const rebinds of [true, false])
    test('close5 Astra ' + scenario + (rebinds ? ', bound on look two' : ', never bound'), { skip: replWorkerSkip }, async t => {
      const row = { identityVerified: false, faded: true, ...mine }, rows = [row, ...alone ? [] : [sibling]];
      const look = n => ({ app, rows: rebinds && n > 1 ? [open, ...rows.slice(1)] : rows });
      let out, result;
      if (button) {
        let sent = false, read = 0, looks = 0;
        const f = await textEdit(t, { helperGeneration: () => 1, intercept(method, params, window) {
          if (method === 'click') { sent = true; return { window, readId: read, delivery: 'sent-unverified', retry: 'read-first', semanticPress: true }; }
          if (method === 'getAXState') {
            if (sent && !(rebinds && looks > 1)) throw fault('AX_UNAVAILABLE');
            return { window, readId: ++read, truncated: false, text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window' +
              '\n\t1 sheet Changes\n\t\t2 button Cancel\n\t\t3 button Keep' };
          }
          if (sent && method === 'resolveApp') return listed(window, look(++looks).rows.map(r => ({ ...r, onScreen: false })), app);
        } });
        result = await f.js('await app.click(' + button + ');');
        out = body(result);
      } else ({ out, result } = await afterClose(t, look, options));
      assert.doesNotMatch(out, /window closed/i);
      if (rebinds) assert.match(out, button ? /sheet Changes/ : /sheet Keep changes\?/);
      else {
        assert.equal(result.isError, true, out);
        assert.match(out, options.screenshotFails ? /WINDOW_NOT_FOUND/ : new RegExp(options.error ?? 'AX_UNAVAILABLE'));
        assert.equal(out.includes(words), !button && !alone && !app && row.onScreen === false, out);
      }
    });

// speedmap2-close4-REVIEW-astra.md: close4's success let a plan report done and code read an empty page.
for (const [scenario, code] of [
  ['Command-W', 'await app.run([{ pressKey: "super+w" }]);'],
  ['a save and Command-W', 'await app.run([{ pressKey: "super+s" }, { pressKey: "super+w" }]);'],
]) test('close5 a plan ending in ' + scenario + ' still stops and shows the sheet', { skip: replWorkerSkip }, async t => {
  const { result, out } = await afterClose(t, () => ({ rows: [away, bound] }), { code, back: true });
  assert.equal(result.isError, true, out);
  assert.match(out, /"status":"stopped"/);
  assert.doesNotMatch(out, /"status":"done"|window closed/);
  assert.ok(out.includes(words), out);
  assert.match(out, /sheet Keep changes\?/);
});

test('close5 a read that fails stops the code before Command-A goes to another window', { skip: replWorkerSkip }, async t => {
  const { f, result, out } = await afterClose(t, () => ({ rows: [away, bound] }), { back: true,
    code: 'let other = await cua.getApp({windowId:"102"});' + close +
      'const seen = await app.getAXState(); if (!seen.includes("sheet")) await other.pressKey("super+a");' });
  assert.equal(result.isError, true, out);
  assert.deepEqual(sentKeys(f), ['super+w'], out);
  assert.ok(out.includes(words), out);
});
