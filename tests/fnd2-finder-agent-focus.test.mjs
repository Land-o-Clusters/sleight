import test from 'node:test';
import assert from 'node:assert/strict';

import { fixture } from './fixtures/finder-ax.mjs';

// nat2check-20261216T041034Z/t2/native-haiku-finder-rename-G-r1: Glide's fill opened Finder's name editor and typed
// the name, and the model's Return committed it (file renamed, window 777094 kept). t1 sent the same three inputs
// and passed. In t2 the helper's dialog scan, which polls while the agent works, read AXFocusedWindow twice across
// that editor's open or close. Setup had retained a Go to Folder panel, so the scan required the two reads to agree
// and threw "Finder folder focus changed during validation". The helper died: no grade (WORLD_WINDOW_UNOBSERVED),
// no cleanup (window left, live lock kept).
function afterSetup() {
  const f = fixture({ measuredSheet: true });
  assert.equal(f.open(), f.window);
  assert.equal(f.present(), false, 'the Go to Folder panel closed during setup');
  f.state.setup = false;
  f.state.observation = {};
  f.clock.cleanupRequested = () => false;
  delete f.window.AXDocument; // macOS 27 Finder windows are documentless; the run's read had url null
  const editor = { AXRole: 'AXTextField', AXParent: f.app };
  let reads = 0;
  f.setHook((element, name) => {
    if (element === f.app && name === 'AXFocusedWindow') f.app.AXFocusedWindow = reads++ % 2 ? editor : f.window;
  });
  return { f, request: { ...f.request, app: 'Finder', stopOnAppDialog: true } };
}

test('the dialog scan while the agent works takes one focus read after a Go to Folder setup', () => {
  const { f, request } = afterSetup();
  assert.deepEqual(Array.from(f.api.dialog(f.app, null, request)), []);
  assert.deepEqual(Array.from(f.api.dialog(f.app, null, request)), []);
});

test('cleanup keeps the two-read focus check for the same flip', () => {
  const { f, request } = afterSetup();
  f.state.observation = null;
  f.state.cleanup = true;
  assert.throws(() => f.api.dialog(f.app, null, request), /focus changed during validation/);
});

test('setup keeps the two-read focus check for the same flip', () => {
  const { f, request } = afterSetup();
  f.state.observation = null;
  f.state.setup = true;
  assert.throws(() => f.api.dialog(f.app, null, request), /focus changed during validation/);
});

test('the one-read scan still reports a dialog that holds focus while the agent works', () => {
  const { f, request } = afterSetup();
  const alert = { AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXTitle: 'Finder', AXChildren: [
    { AXRole: 'AXStaticText', AXValue: 'The operation can’t be completed.' }, { AXRole: 'AXButton', AXTitle: 'OK' }] };
  f.setHook((element, name) => { if (element === f.app && name === 'AXFocusedWindow') f.app.AXFocusedWindow = alert; });
  const found = Array.from(f.api.dialog(f.app, null, request));
  assert.equal(found.length, 1);
  assert.equal(found[0].app, 'Finder');
});

test('the Finder receipt keeps the observation failure as closed fields only', async () => {
  const { finderDiagnostic } = await import('../bench/real-fixture.mjs');
  const failure = { failureReason: 'window-focus-changed', errorName: 'Error', errorCode: 'unavailable' };
  assert.deepEqual(finderDiagnostic({ stage: 'observation-failure', observationFailure: { ...failure, message: '/private/path' } }),
    { stage: 'observation-failure', observationFailure: failure });
});
