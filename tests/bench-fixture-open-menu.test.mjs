// sweep2, 2026-12-24 21:51Z: a run ended with TextEdit's File menu open (AXMenuBarItem selected). Cleanup pressed the
// fixture's close button, nothing happened, the live lock was kept and 59 runs were stopped. AXCancel on the open menu and
// then the close button closed the window at once. The fake app below ignores its close button and its quit while a menu is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const CANCEL = "  if (request.launched === true && request.running === false && request.bundle !== 'com.apple.finder' && api.cancelOpenMenus) api.cancelOpenMenus(app, request);\n";
function source({ before = false } = {}) {
  const sandbox = { ObjC: { import() {}, unwrap: value => value, deepUnwrap: value => value, castRefToObject: value => value }, Ref: () => [] };
  let code = readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8');
  if (before) {
    assert.equal(code.split(CANCEL).length, 2, 'the cancel has one call in the shared close');
    code = code.replace(CANCEL, '');
  }
  runInNewContext(code, sandbox);
  return sandbox;
}

function fixture({ open = true, cancels = true, barError, cancelledAfter = 1, before = false, away = true, matches = true, request = {} } = {}) {
  const sandbox = source({ before }), events = [], actions = [];
  const menu = { AXRole: 'AXMenu', AXChildren: [] };
  const file = { AXRole: 'AXMenuBarItem', AXTitle: 'File', AXSelected: open, AXChildren: [menu] };
  const edit = { AXRole: 'AXMenuBarItem', AXTitle: 'Edit', AXSelected: false, AXChildren: [{ AXRole: 'AXMenu', AXChildren: [] }] };
  const bar = { AXRole: 'AXMenuBar', AXChildren: [file, edit] };
  const window = { AXRole: 'AXWindow', AXTitle: 'Memo-nonce.txt', AXChildren: [], AXCloseButton: { AXRole: 'AXButton' } };
  const app = { AXMenuBar: bar, AXWindows: [window], AXFocusedWindow: window };
  const native = value => value;
  let cancelCount = 0, barReads = 0;
  native.AXUIElementCopyAttributeValue = (element, attribute, output) => {
    if (element === app && attribute === 'AXMenuBar' && ++barReads && barError) return barError;
    const value = element[attribute] ?? null;
    output[0] = Array.isArray(value) ? { count: value.length, objectAtIndex: i => value[i] } : value;
    return 0;
  };
  native.AXUIElementPerformAction = (element, action) => {
    if (action === 'AXCancel') {
      actions.push('cancel');
      if (!cancels) return -25200;
      if (++cancelCount >= cancelledAfter) file.AXSelected = false;
    } else if (element === window.AXCloseButton) {
      actions.push('close');
      if (!file.AXSelected) { window.AXRole = ''; app.AXWindows = []; app.AXFocusedWindow = null; }
    }
    return 0;
  };
  native.CFEqual = (a, b) => a === b;
  native.CFGetTypeID = () => 1; native.CFStringGetTypeID = () => 1;
  native.AXUIElementGetPid = (_app, output) => { output[0] = 42; return 0; };
  native.NSFileManager = { defaultManager: { fileExistsAtPath: path => away && path === '/night/owner-away' } };
  native.NSThread = { sleepForTimeInterval() {} };
  sandbox.$ = native;
  let time = 0;
  const api = sandbox.nativeAX({ cleanup: true, setupCase: 'cold-launch' },
    { now: () => time, check() {}, emit: event => events.push(event), wait: ms => { time += ms; }, cleanupRequested: () => true });
  // The window's identity and dialogs have tests of their own. This file is about the menu.
  const close = () => sandbox.closeOwnedWindow(window, { mode: 'window', token: 'nonce', bundle: 'com.apple.TextEdit',
    launched: true, running: false, menuAwayFile: '/night/owner-away', ...request }, app, Object.assign(Object.create(api), {
    matches: () => matches, dialog: () => [], discard() {}, wait() {}, hiddenSheet: () => null, listed: () => app.AXWindows.includes(window),
    exists: () => window.AXRole === 'AXWindow',
    closeButton: () => native.AXUIElementPerformAction(window.AXCloseButton, 'AXPress') }));
  return { sandbox, api, app, close, events, actions, file, window, barReads: () => barReads };
}

test('an open menu of the fixture app is cancelled before its window is closed', () => {
  const f = fixture();
  f.close();
  assert.equal(f.window.AXRole, '', 'the window closed');
  assert.deepEqual(f.actions, ['cancel', 'close']);
  assert.deepEqual(f.events.filter(event => event.stage === 'menu-cancel').map(event => ({ ...event })),
    [{ stage: 'menu-cancel', menuCancelled: true, menuCancelMethod: 'AXCancel' }]);
});

test('without the cancel the same fixture ends in the recorded stop', () => {
  const f = fixture({ before: true });
  assert.throws(f.close, /Owned fixture window is still open/);
  assert.deepEqual(f.actions, ['close']);
});

test('a menu that refuses the cancel keeps the stop', () => {
  const f = fixture({ cancels: false });
  assert.throws(f.close, /Owned fixture window is still open/);
  assert.equal(f.actions.at(-1), 'close', 'the close is still tried');
  assert.ok(!f.events.some(event => event.stage === 'menu-cancel'), 'a refused cancel is not reported as done');
});

test('a menu that needs a second cancel gets one', () => {
  const f = fixture({ cancelledAfter: 2 });
  f.close();
  assert.deepEqual(f.actions, ['cancel', 'cancel', 'close']);
});

test('no open menu sends nothing before the close', () => {
  const f = fixture({ open: false });
  f.close();
  assert.deepEqual(f.actions, ['close']);
});

test('an unreadable menu bar leaves the close as it was', () => {
  const f = fixture({ open: false, barError: -25205 });
  f.close();
  assert.deepEqual(f.actions, ['close']);
});

test('a busy app is asked for its menu bar once, so the close keeps its time', () => {
  const f = fixture({ open: false, barError: -25204 });
  f.close();
  assert.deepEqual(f.actions, ['close']);
  assert.equal(f.barReads(), 1);
});

test('a stop raised while the menu is cancelled still ends the cleanup', () => {
  const { cancelOpenMenus } = source(), item = {}, menu = {};
  assert.throws(() => cancelOpenMenus({}, { read: () => ({}), selected: () => true, text: () => 'AXMenu', wait() {}, emit() {},
    children: element => element === item ? [menu] : element === menu ? [] : [item],
    cancel() { throw new Error('Live hold present'); } }), /Live hold present/);
});

for (const [name, options] of [
  ['an app that was already running', { request: { launched: false, running: true } }],
  ['an app whose launch is unknown', { request: { launched: undefined, running: undefined } }],
  ['a missing away file', { away: false }],
  ['no away file at all', { request: { menuAwayFile: undefined } }],
]) test(`${name} gets no menu cancel, only the ordinary close`, () => {
  const f = fixture(options);
  assert.throws(f.close, /Owned fixture window is still open/);
  assert.deepEqual(f.actions, ['close']);
});

test('a window that is no longer the fixture stops the cleanup before any menu is touched', () => {
  const f = fixture({ matches: false });
  assert.throws(f.close, /identity changed/);
  assert.deepEqual(f.actions, []);
});

test('Finder never gets the cancel, whatever its request says', () => {
  const f = fixture({ request: { bundle: 'com.apple.finder' } });
  assert.throws(f.close, /still open/);
  assert.deepEqual(f.actions, ['close']);
});
