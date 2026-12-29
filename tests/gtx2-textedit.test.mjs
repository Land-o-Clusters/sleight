import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const mutations = {
  'compact-save': ['if (saveRead && !result.isError', 'if (false && saveRead && !result.isError'],
  'credit-admission': ['savedRead?.text === row.text', 'false'],
};
const mutation = mutations[process.env.GTX2_MUTANT];
const hook = mutation && registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('/runtime-select.mjs') && !url.endsWith('/mac-safety.mjs')) return loaded;
  const source = String(loaded.source);
  if (!source.includes(mutation[0])) return loaded;
  mutation.applied = true;
  return { ...loaded, source: source.replace(...mutation) };
} });
const { fixture } = await import('./fixtures/gls2-runtime.mjs');
hook?.deregister();
if (mutation) assert.equal(mutation.applied, true, 'mutation anchor');

const recorded = JSON.parse(readFileSync(new URL('./fixtures/gtx2-textedit.json', import.meta.url), 'utf8'));
const body = reply => reply.content.map(row => row.text ?? '').join('\n');
const sentKeys = f => f.calls.filter(row => row.method === 'pressKey').map(row => row.params.args[0]);
const probes = f => f.calls.filter(row => row.method === 'verifyWindowIdentity' && row.params.args);
const fault = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'safe' });

async function textEdit(t, row, { save = 'confirmed', closure = 'proved', witness = true, leaves = true } = {}) {
  const window = row.window;
  const path = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gtx2-'))), window.title);
  const url = pathToFileURL(path).href;
  const localTree = value => value.replace('file:///fixture/' + window.title, url);
  const basis = (row.round === 1 ? row.saveDisplay : row.fullTree)
    .replace('(disabled) Edited, Description: document actions', '(disabled) Description: document actions');
  const tree = localTree(row.round === 1 ? row.fullTree : basis);
  const withSheet = basis.split('\n').slice(0, 2).join('\n') + '\n\t1 sheet Save changes?\n\t\t2 button Cancel';
  writeFileSync(path, 'alpha beta gamma\n');
  utimesSync(path, 1000, 1000);
  let saved = false, closed = false, readId = 0;
  const f = await fixture(t, { initial: tree, windowPatch: window, onRequest(method, params) {
    // After a close, a window that left the list leaves the app's other document behind.
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
      processStart: window.processStart, running: true }, windows: [closed && leaves ? { ...window, windowId: '102' } : window] };
    if (method === 'personState') return { token: 'fixture', touchEpoch: 7, personTookOver: false, targetActive: false };
    if (method === 'pressKey') {
      if (params.args[0] === 'super+s') {
        saved = true;
        if (save === 'confirmed' || save === 'truncated') {
          writeFileSync(path, 'alpha delta gamma\n');
          // A save writes after the key arrives, so the fake's file time is the clock's, not a fixed one.
          utimesSync(path, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
        }
      } else {
        assert.equal(params.args[0], 'super+w');
        closed = true;
      }
      const change = saved && !closed || closed && closure !== 'sheet';
      return { window, readId, delivery: 'sent-unverified', keysDelivered: !closed || witness ? 1 : 2,
        ...(change ? { requiresRead: true, surfaceChangedAfterKey: 1, reason: 'surface changed after key 1' } : {}) };
    }
    if (method === 'getAXState') {
      if (closed && closure !== 'sheet')
        throw fault(closure === 'another-space' ? 'NO_WINDOWS_AVAILABLE' : row.closeCodeRecorded);
      return { window, text: closed || saved && save === 'sheet' ? localTree(withSheet) : saved ? localTree(basis) : tree,
        readId: ++readId, truncated: saved && save === 'truncated' };
    }
    if (method === 'verifyWindowIdentity' && params.args) {
      if (closure === 'person' && params.ownClose) throw fault('PERSON_TOOK_OVER');
      const absent = ['proved', 'person', 'unattested', 'wrong-window'].includes(closure);
      return { ...window, ...(closure === 'wrong-window' ? { windowId: '102' } : {}),
        ...(params.ownClose && closure !== 'unattested' && absent ? { ownClose: true } : {}),
        match: 'native-ax+leased-pid', closedLastWindow: absent, closedWindow: absent, windowCount: absent ? 0 : 1 };
    }
  } });
  const acquired = await f.js('let __sleightOpenedApp0 = await cua.getApp("TextEdit");');
  assert.equal(acquired.isError, false, body(acquired));
  return f;
}

for (const row of recorded) {
  test(`gint34 round ${row.round}: the confirmed save leaves a delivered tree and admits the next close`, { skip: replWorkerSkip }, async t => {
    assert.match(row.receipt, /saved: observed .*file on disk changed/);
    if (row.round > 1) assert.match(row.saveDisplay, /no change since the last full tree/);
    const f = await textEdit(t, row, { closure: 'sheet' });
    const saved = await f.js(row.saveCode);
    assert.equal(saved.isError, false, body(saved));
    assert.match(body(saved), /saved: observed .*file on disk changed|pressKey super\+s -> saved/);
    const close = await f.js(row.closeCode);
    assert.deepEqual(sentKeys(f), ['super+s', 'super+w'], body(close));
    assert.doesNotMatch(body(close), /relay-outcome-read|window closed/);
    assert.match(body(close), /sheet Save changes/);
  });

  // strip1b deleted the D32 own-close proof (probeOwnClose). The recorded post-read after Cmd+W answered
  // IDENTITY_UNVERIFIED in every round. savemsg1: that answer reads as closed only once the window has left the
  // app's list, with no proof request. The recording doesn't show what the app listed then.
  test(`gint34 round ${row.round}: the recorded post-read after Close reports the window closed`, { skip: replWorkerSkip }, async t => {
    assert.equal(row.closeDecision, 'kept-read');
    assert.equal(row.closeCodeRecorded, 'IDENTITY_UNVERIFIED');
    const f = await textEdit(t, row);
    const close = await f.js(row.closeCode);
    assert.equal(probes(f).length, 0, body(close));
    assert.equal(close.isError, false, body(close));
    assert.match(body(close), /window closed/);
    assert.deepEqual(sentKeys(f), ['super+w']);
  });
}

for (const row of recorded) {
  test(`gint34 round ${row.round}: the same answer for a window still listed is not a close`, { skip: replWorkerSkip }, async t => {
    const f = await textEdit(t, row, { leaves: false });
    const close = await f.js(row.closeCode);
    assert.match(body(close), /IDENTITY_UNVERIFIED/);
    assert.doesNotMatch(body(close), /window closed/);
    assert.deepEqual(sentKeys(f), ['super+w']);
  });
}

// The other D32 cases (an unattested, person, wrong-window or other-document proof) went with the proof. A
// window on another Space answers NO_WINDOWS_AVAILABLE, which was already a closed window.

// With the D32 proof gone, an ambiguous key receipt (two keys delivered for one Cmd+W) authorizes nothing either: the
// window's absence alone reports the close, and no proof is requested.
test('an ambiguous key receipt requests no close proof', { skip: replWorkerSkip }, async t => {
  const row = recorded[1], f = await textEdit(t, row, { witness: false });
  const close = await f.js(row.closeCode);
  assert.match(body(close), /window closed/);
  assert.equal(probes(f).length, 0);
  assert.deepEqual(sentKeys(f), ['super+w']);
});
