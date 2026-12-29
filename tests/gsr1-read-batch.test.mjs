import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Exact numbered trees, including flags, IDs, values and secondary actions,
// from the gfx2 Firefox travel and gfx3 TextEdit notes recordings in the JSON.
// The window envelope uses the established offline driver protocol fixture.
const recordings = JSON.parse(readFileSync(new URL('./fixtures/gsr1-recorded-trees.json', import.meta.url)));
const travel = recordings['firefox-haiku-form-travel'];
const notes = recordings['native-haiku-textedit-notes-table'];
const tableDialog = JSON.parse(readFileSync(new URL('./fixtures/rt11d-word-table-size.json', import.meta.url)));

async function fixture(t, recording = travel, options = {}) {
  let tree = recording.before, readId = 0, truncated = false, changed = {};
  const refusals = [];
  const [, title, app] = /^Window: "(.*)", App: (.*)\./.exec(tree);
  const bundleId = app === 'Firefox' ? 'org.mozilla.firefox' : app === 'Microsoft Word' ? 'com.microsoft.Word' : 'com.apple.TextEdit';
  const f = await parityRuntime(t, {
    nativeError(method, params) {
      if (options.failFinalRead && method === 'getAXState' && params.read === 'full')
        return { code: 'AX_UNAVAILABLE', message: 'Fixture final read unavailable.', unhealthy: false,
          next: DRIVER_CODES.AX_UNAVAILABLE.next };
      if (!refusals.length || !['click', 'pressKey'].includes(method) || options.refuseKeyOnly && method !== 'pressKey') return;
      const error = refusals.shift();
      return { code: 'KEY_FOCUS_UNAVAILABLE', message: 'No focused responder.', unhealthy: false,
        next: DRIVER_CODES.KEY_FOCUS_UNAVAILABLE.next, delivery: 'not-sent', retry: 'safe', ...error };
    },
    nativeRequest(method, params, window) {
      window = { ...window, app, title, bundleId, ...changed };
      if (method === 'resolveApp') {
        const path = app === 'TextEdit' ? '/System/Applications/TextEdit.app' : `/Applications/${app}.app`;
        return { app: { id: bundleId, name: app, pid: window.pid, running: true, processStart: window.processStart, path,
          ...params.inspectGrant ? { identity: { bundleId, path, executablePath: path + '/Contents/MacOS/' + app,
            codeIdentifier: bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } : {} }, windows: [window] };
      }
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated, text: tree };
      if (method === 'setValue') {
        tree = recording.after;
        return { window, delivery: 'sent-verified', retry: 'read-first', ...options.writeReply };
      }
      if (['click', 'pressKey'].includes(method)) return { window, delivery: 'sent-verified', retry: 'read-first' };
    },
  });
  const acquired = await f.call('js', { code: `var app = await cua.getApp(${JSON.stringify(app)});` });
  assert.equal(acquired.result.isError, false, plain(acquired.result));
  return { ...f, refuse: (error = {}) => { refusals.push(error); }, truncate: () => { truncated = true; },
    change: value => { changed = value; }, tree: value => { tree = value; },
    inputs: () => f.calls.filter(row => ['setValue', 'click', 'pressKey'].includes(row.method)) };
}

// grt1 (33498df0a, ec9f0dea6) widened GSR1's all-not-sent rule: a complete read taken after the cell's last input
// and delivered with the error grants its numbers (next=use-read). A truncated one still grants nothing.
for (const delivery of ['sent-verified', 'sent-unverified', 'unknown']) {
  test(`GS R a cell containing ${delivery} grants only from its delivered post-input read`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, travel, { writeReply: { delivery } }); f.refuse();
    const refused = await f.call('js', { code: 'await app.setValue(61,"p01"); await app.pressKey("Return");' });
    assert.equal(refused.result.isError, true, plain(refused.result));
    // gturns1: the line says the read below is current, so the next call can act without a read.
    assert.match(plain(refused.result), /\nnext=use-read: the read below is current, so no new read is needed\.\n/);
    const methods = f.calls.map(row => row.method);
    assert.ok(methods.lastIndexOf('getAXState') > methods.lastIndexOf('setValue'), JSON.stringify(methods));
    const before = f.inputs().length;
    const next = await f.call('js', { code: 'await app.click(65);' });
    assert.equal(f.inputs().length, before + 1);
    assert.equal(f.inputs().at(-1).method, 'click');
    assert.equal(next.result.isError, false, plain(next.result));
  });
}
for (const delivery of ['sent-verified', 'sent-unverified', 'unknown']) {
  // D157 (strip1a, strip1b): a failed final read no longer fences the next numbered click.
  for (const failFinalRead of [false]) {
    test(`GS R ${delivery} with a ${failFinalRead ? 'failed' : 'delivered'} final read after refusal`, { skip: replWorkerSkip }, async t => {
      const f = await fixture(t, travel, { writeReply: { delivery }, refuseKeyOnly: true, failFinalRead });
      f.refuse();
      const refused = await f.call('js', { code: 'await app.setValue(61,"p01"); await app.pressKey("Return");' });
      assert.equal(refused.result.isError, true, plain(refused.result));
      assert.equal(f.calls.filter(row => row.method === 'getAXState' && row.params.read === 'full').length, 1);
      const before = f.inputs().length;
      const next = await f.call('js', { code: 'await app.click(65);' });
      {
        assert.match(plain(refused.result), /next=use-read/);
        assert.match(plain(refused.result), /Window: "Book a trip/);
        assert.equal(next.result.isError, false, plain(next.result));
        assert.deepEqual(f.inputs().slice(before).map(row => row.method), ['click']);
      }
    });
  }
}

// D157 (strip1a, strip1b) deleted the stale-read, truncated-tree, window identity, written-row drift and consequential
// refusals, and the refusal-tree recovery instructions. Delivery accounting and independent writes stay.
test('GS R partial characters never turn a not-sent refusal into a delivered read', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); f.refuse({ charactersDelivered: 1 });
  await f.call('js', { code: 'await app.pressKey("Return");' });
  const before = f.inputs().length;
  const next = await f.call('js', { code: 'await app.click(65);' });
  assert.equal(next.result.isError, true, plain(next.result));
  assert.equal(f.inputs().length, before);
});

for (const [name, recording, code] of [
  ['Firefox travel', travel, 'await app.setValue(61,"p01"); await app.setValue(65,"Mira Okonkwo-Hale");'],
  ['TextEdit notes', notes, 'await app.setValue(10,"amber"); await app.setValue(18,"violet");'],
]) test(`GS B ${name} independent writes both reach the real driver`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, recording);
  const result = await f.call('js', { code });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.inputs().filter(row => row.method === 'setValue').length, 2);
});

