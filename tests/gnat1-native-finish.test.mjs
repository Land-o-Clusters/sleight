import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { decisions } from './fixtures/operation-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

// gint34-glide-r3, trace-363 and trace-777. Keep the caller's reads and logging.
// The wire models native replies. Only the fixture's own files are edited.
const data = name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const te = JSON.parse(data('gtx2-textedit.json'))[2];
const fi = { ...te.window, windowId: '401312', pid: 735, processStart: '1795814162.30710',
  app: 'Finder', bundleId: 'com.apple.finder', title: 'Files-fixture', windowIdentifier: 'FinderWindow',
  focusedTextInput: false, bounds: { x: 259, y: 221, width: 915, height: 436 } };
const edit = 'let app = __sleightOpenedApp0;\nawait app.setValue(2, "alpha delta gamma\\n");\nawait app.getAXState();';
const finish = edit.replace('await app.getAXState();',
  'await app.pressKey("super+s");\nawait app.pressKey("super+w");\nawait app.getAXState();');
const finder = 'let app = await cua.getApp("Finder");\nlet state = await app.getAXState();\nconsole.log(JSON.stringify(state).slice(0, 4000));';
const rename = 'await app.setValue(99, "renamed.txt");\nlet after = await app.getAXState();\nconsole.log(JSON.stringify(after).slice(0, 1500));';
const original = 'alpha beta gamma\n', updated = 'alpha delta gamma\n';
const interruptions = ['PERSON_TOOK_OVER', 'USER_STOPPED', 'SCREEN_LOCKED'];

async function replay(t, window, mode = 'ok', runtimeFactory) {
  const document = window === te.window;
  let readId = 0, closed = false, sheet = false, value = original, selected = false, renamed = false, saved = false;
  const actions = [], cells = [];
  let leaseLost = false;
  const f = await parityRuntime(t, {
    runtimeFactory,
    ...mode === 'decline' ? { answer: 'decline' } : {},
    lease: mode.startsWith('lease-') ? {
      acquire: () => { if (mode === 'lease-held') throw Error('Input lease: TextEdit is held by another session.'); return 'fixture'; },
      grant: () => ({ token: 'original' }), renew() {}, release() {}, close() {},
      renewGrant(key, token) {
        if (leaseLost || token !== 'original') throw Error('Lease expired');
      },
    } : undefined,
    nativeError(method, params) {
      if (method === 'verifyWindowIdentity' && params.ownClose && interruptions.includes(mode))
        return { code: mode, message: 'Interrupted', next: DRIVER_CODES[mode].next,
          unhealthy: false, delivery: 'not-sent', retry: 'safe' };
      if (closed && method === 'getAXState') {
        const code = mode === 'gone' ? 'WINDOW_NOT_FOUND' : 'IDENTITY_UNVERIFIED';
        return { code, message: 'Gone', next: DRIVER_CODES[code].next, unhealthy: false, delivery: 'not-sent', retry: 'safe' };
      }
      // An app that isn't running, whose launch outcome is unknown.
      if (mode === 'not-running' && method === 'resolveApp' && params.launch === true) return { code: 'LAUNCH_FAILED',
        message: 'Launch outcome unknown', next: DRIVER_CODES.LAUNCH_FAILED.next, unhealthy: false, delivery: 'unknown', retry: 'read-first' };
    },
    nativeRequest(method, params, live, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool', 'appModals',
          ...mode === 'finder-decision' ? ['operation'] : []] };
      if (method === 'resolveApp') {
        const path = '/System/Applications/' + window.app + '.app';
        const stopped = mode === 'not-running';
        return { app: { id: window.bundleId, name: window.app, pid: stopped ? null : window.pid, running: !stopped,
          processStart: stopped ? null : window.processStart, path, ...params.inspectGrant || params.inspectLaunch ? { identity: {
            bundleId: window.bundleId, path, executablePath: path + '/Contents/MacOS/' + window.app,
            codeIdentifier: window.bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40),
          } } : {} }, windows: stopped ? [] : [window] };
      }
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'personState') return { token: 'fixture', touchEpoch: 7, personTookOver: false, targetActive: false };
      if (method === 'verifyWindowIdentity' && params.ownClose && mode === 'lease-during') leaseLost = true;
      if (method === 'verifyWindowIdentity' && params.args) return { ...window, match: 'native-window-absent+quiet',
        ...mode === 'wrong-window' ? { windowId: '401297' } : {},
        ownClose: closed && !!params.ownClose && mode !== 'unattested', closedWindow: closed };
      if (method === 'getAXState') {
        let text = document ? te.fullTree.replace('file:///fixture/' + window.title, pathToFileURL(path).href)
          .replaceAll('alpha delta gamma', value.trimEnd()) : data('gname1-finder-rename.txt')
          .replace('file:///tmp/Files-fixture/alpha.txt', pathToFileURL(path).href);
        if (selected) text = text.replace('96 row (selectable)', '96 row (selected)')
          .replace(/(97|100|102|104) cell \(focused\)/g, '$1 cell (focused, selected)')
          .replace('99 text field (settable, file name)', '99 text field (selected, settable, file name)');
        if (mode === 'finder-decision') text = text.replace('settable, file name)', 'file name, use app.fill on row 96 with the new name)');
        if (renamed) text = text.replaceAll('alpha.txt', 'renamed.txt');
        // A different URL for the same physical file isolates the URL check.
        if (saved && mode === 'changed-url') text = text.replace('file:///', 'file://localhost/');
        // The window shows another document: the open can't confirm the requested file.
        if (mode === 'other-url') text = text.replace(pathToFileURL(path).href, pathToFileURL(join(parent, 'other.txt')).href);
        if (saved && ['flash', 'open-menu', 'no-write'].includes(mode)) {
          // R11's collapsed File title exposed an expanded child while focus stayed in the editor.
          text = text.replace(/\t14 File,.*\n[\s\S]*?(?=The focused UI element)/, [
            '\t14 menu bar item (selected, collapsed) File, ID: _NS:861',
            '\t\t15 menu (expanded) ID: _NS:865, Secondary Actions: cancel',
            '\t\t\t16 menu item (disabled, selectable, collapsed) Save, ID: _NS:359',
            '\t17 Edit, ID: _NS:887', '',
          ].join('\n'));
          if (mode === 'open-menu') text = text.replaceAll('collapsed)', 'expanded)');
        }
        if (sheet) text += '\n\t20 sheet Save changes?\n\t\t21 button Cancel';
        return { window, readId: ++readId, text, truncated: false };
      }
      if (!DRIVER_ACTION_METHODS.includes(method)) return;
      actions.push([method, ...params.args]);
      assert.equal(params.windowId, window.windowId);
      if (method === 'pressKey') {
        if (!document) {
          assert.equal(params.args[0], 'Return');
          renameSync(path, destination);
          renamed = true;
        } else if (params.args[0] === 'Escape') {
          return { window, readId, delivery: 'sent-verified', keysDelivered: 1 };
        } else if (params.args[0] === 'super+s') {
          saved = true;
          if (mode === 'rebound') {
            const other = join(f.directory, 'other');
            mkdirSync(other);
            renameSync(parent, join(f.directory, 'prior'));
            symlinkSync(other, parent);
          }
          // A save writes after the key arrives, so the fake's file time is the clock's, not a fixed one.
          if (mode !== 'no-write') { writeFileSync(path, value); utimesSync(path, new Date(Date.now() + 5000), new Date(Date.now() + 5000)); }
          sheet = mode === 'save-sheet';
        } else {
          assert.equal(params.args[0], 'super+w');
          if (mode === 'lease-before') leaseLost = true;
          if (mode !== 'no-write') assert.equal(readFileSync(path, 'utf8'), value);
          sheet = mode === 'sheet';
          closed = !sheet;
        }
        return { window, readId, delivery: 'sent-unverified', keysDelivered: mode === 'multi-save' && !closed ? 2 : 1, requiresRead: true,
          surfaceChangedAfterKey: 1, reason: 'surface changed after key 1' };
      }
      if (method === 'click') {
        if (document) {
          assert.equal(params.args[0], 5);
          closed = true;
          return { window, readId, delivery: 'sent-unverified' };
        }
        assert.equal(params.args[0], 96);
        selected = true;
        return { window, readId, delivery: 'sent-verified' };
      }
      assert.equal(method, 'setValue');
      if (document) value = params.args[1];
      else {
        assert.ok(selected && params.rowFill && params.args[0] === 96);
        assert.equal(params.args[1], 'renamed.txt');
      }
      return { window, readId, delivery: 'sent-verified', valueVerified: true, valueReadback: 'matched' };
    },
  });
  f.patch(window);
  const parent = join(f.directory, 'files');
  mkdirSync(parent);
  const path = join(parent, document ? window.title : 'alpha.txt'), destination = join(parent, 'renamed.txt');
  writeFileSync(path, original);
  utimesSync(path, 1000, 1000);
  const inode = statSync(path).ino;
  async function cell(code) {
    const offset = f.calls.length, start = performance.now();
    const { result } = code ? await f.call('js', { code }) : await f.call('open_file', { app: window.app, path });
    const calls = f.calls.slice(offset);
    const probe = calls.findIndex(c => c.method === 'verifyWindowIdentity' && c.params.ownClose);
    cells.push({ ms: +(performance.now() - start).toFixed(2), reads: calls.filter(c => c.method === 'getAXState').length,
      readAfterProof: probe >= 0 && calls.slice(probe + 1).some(c => c.method === 'getAXState'),
      settle: calls.filter(c => c.method === 'getAXState' && c.params.settleCapMs).length,
      proofs: calls.filter(c => c.method === 'verifyWindowIdentity' && c.params.ownClose).length,
      native: calls.map(c => c.method === 'localTool' ? 'localTool:' + c.params.args?.[0] : c.method + (c.params?.launch === true ? ':launch' : '')) });
    return result;
  }
  t.after(() => t.diagnostic(JSON.stringify({ load: loadavg()[0], cells })));
  return { cell, actions, path, destination, inode, cells, cards: f.cards };
}

test('G3 TextEdit, split edit, save and first close on the open_file handle', { skip: replWorkerSkip }, async t => {
  const f = await replay(t, te.window);
  const opened = await f.cell();
  assert.match(plain(opened), /Window handle: .__sleightOpenedApp0/, plain(opened));
  const edited = await f.cell(edit);
  assert.equal(edited.isError, false, plain(edited));
  const saved = await f.cell(te.saveCode);
  assert.match(plain(saved), /saved: observed .*file on disk changed|saved \(18 bytes on disk\)/, plain(saved));
  // D157 (strip1a, strip1b) deleted the own-close proof. The recorded helper answers the closed window's read with
  // IDENTITY_UNVERIFIED, which now stays an error (res1 kept that path negative). Close is still sent once.
  const close = await f.cell(te.closeCode);
  assert.match(plain(close), /pressKey\("super\+w"\) sent(?:-|, )unverified/, plain(close));
  assert.deepEqual(f.actions, [['setValue', 2, updated], ['pressKey', 'super+s'], ['pressKey', 'super+w']]);
  assert.equal(readFileSync(f.path, 'utf8'), updated);
});

const contradictory = /outcome unconfirmed|UI unverified \(no read after input\)/;
for (const [name, code] of [
  ['R11 close button', 'let app = __sleightOpenedApp0; await app.pressKey("Escape"); await app.click(5); const st = await app.getAXState(); st;'],
  ['R12 close key', 'let app = __sleightOpenedApp0; await app.pressKey("super+w"); const s2 = await app.getAXState(); s2'],
  ['edit, save and close', finish.replace('await app.getAXState();', '')],
]) test('SPD-2 ' + name, { skip: replWorkerSkip }, async t => {
  const f = await replay(t, te.window, 'gone');
  assert.match(plain(await f.cell()), /__sleightOpenedApp0/);
  const result = await f.cell(code), out = plain(result);
  assert.equal(result.isError, false, out);
  assert.match(out, /sleight: window closed\./, out);
  assert.doesNotMatch(out, contradictory);
  if (code.includes('setValue')) {
    assert.deepEqual(f.actions, [['setValue', 2, updated], ['pressKey', 'super+s'], ['pressKey', 'super+w']]);
    assert.equal(readFileSync(f.path, 'utf8'), updated);
    assert.equal(f.cells.length, 2);
  }
  const missing = await f.cell('await app.getAXState();');
  assert.equal(missing.isError, true, plain(missing));
  assert.match(plain(missing), /WINDOW_NOT_FOUND/);
});

test('SPD-2 a printed close cannot convert an identity failure on click into a close', { skip: replWorkerSkip }, async t => {
  const f = await replay(t, te.window);
  await f.cell();
  const result = await f.cell('console.log("sleight: window closed."); await __sleightOpenedApp0.click(5);');
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /IDENTITY_UNVERIFIED/);
});

for (const mode of ['flash', 'open-menu', 'no-write']) test('SPD-2 shortcut save ' + mode, { skip: replWorkerSkip }, async t => {
  const f = await replay(t, te.window, mode);
  await f.cell();
  await f.cell(edit);
  const result = await f.cell('let app = __sleightOpenedApp0; await app.pressKey("super+s"); const st = await app.getAXState(); st;'), out = plain(result);
  assert.equal(result.isError, false, out);
  assert.match(out, mode === 'no-write' ? /saved: not confirmed/ : /saved: observed|saved \(18 bytes/);
  if (mode === 'flash') {
    assert.doesNotMatch(out, /menu bar item \(selected|menu \(expanded\)|menu item .*Save/);
    assert.match(out, /5 close button/);
    assert.match(out, /17 Edit/);
    assert.match(plain(await f.cell('await app.getAXState({ disableDiffing: true });')), /menu item .*Save/);
  } else assert.match(out, /menu item .*Save/);
});

test('G3 Finder, the name at 99 renames row 96 and leaves its window open', { skip: replWorkerSkip }, async t => {
  const f = await replay(t, fi);
  const acquired = await f.cell(finder);
  assert.match(plain(acquired), /99 text field/, plain(acquired));
  const result = await f.cell(rename);
  assert.match(plain(result), /fill 96 -> typed and sent Return/, plain(result));
  assert.match(plain(result), /renamed\.txt/);
  assert.equal(result._meta['codex/toolSurface'].window.windowId, fi.windowId);
  assert.deepEqual(f.actions, [['click', 96], ['setValue', 96, 'renamed.txt'], ['pressKey', 'Return']]);
  assert.equal(existsSync(f.path), false);
  assert.equal(statSync(f.destination).ino, f.inode);
  assert.equal(readFileSync(f.destination, 'utf8'), original);
});

test('trace-85809 Finder exposes the owner and accepts fill(96) in the next cell', { skip: replWorkerSkip }, async t => {
  const f = await replay(t, fi, 'finder-decision');
  const read = await f.cell('let app = await cua.getApp("Finder");\nlet st = await app.getAXState();\nst');
  assert.deepEqual(decisions(read).find(row => row.op === 'getAXState').choices.filter(choice => choice.n === 96),
    [{ n: 96, role: 'row', label: 'alpha.txt', op: 'fill', batch: false }]);
  const result = await f.cell('await app.fill(96, "renamed.txt");');
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(f.actions, [['click', 96], ['setValue', 96, 'renamed.txt'], ['pressKey', 'Return']]);
  assert.equal(result._meta['codex/toolSurface'].window.windowId, fi.windowId);
  assert.equal(existsSync(f.path), false);
  assert.equal(statSync(f.destination).ino, f.inode);
  assert.equal(readFileSync(f.destination, 'utf8'), original);
});

// D157 deleted the save and close finish check (saved stamp, URL, sheet, lease, interruption and close proofs) that
// the two-call TextEdit replays and their mutants covered.

// I6 (gi1f): cua.openFile opens through open_file's own route (checks, approval, lease, native open and its confirming
// read), then runs the rest of the cell on the confirmed handle. Same runtime and wire as the two-call tests above.
const openCell = (path, rest, app = 'TextEdit') => `let app = await cua.openFile(${JSON.stringify(path)}, ${JSON.stringify(app)});\n${rest}`;
const labelled = 'await app.getAXState();\nawait app.setValue({ id: "First Text View" }, "alpha delta gamma\\n");';
const textView = { id: 'First Text View' };
const saveOnApp = 'await app.pressKey("super+s");\nawait app.getAXState();';
const closeOnApp = 'await app.pressKey("super+w");\nawait app.getAXState();';
const openTools = cells => cells.flatMap(cell => cell.native).filter(method => method === 'localTool:open-file-window.js').length;

test('I6 TextEdit opens and edits in one call, then saves and closes on the same handle', { skip: replWorkerSkip }, async t => {
  const f = await replay(t, te.window);
  const edited = await f.cell(openCell(f.path, labelled));
  assert.equal(edited.isError, false, plain(edited));
  assert.match(plain(edited), /Opened \/.*01c5f6aa-edit\.txt/, plain(edited));
  assert.doesNotMatch(plain(edited), /Window handle:/);
  assert.match(plain(edited), /## Computer Use/, 'the open read carried the first-call docs; the cell reply delivers them');
  // D157 (strip1b): the parent resolves the selector against the open read and sends its number.
  assert.deepEqual(f.actions, [['setValue', 2, updated]]);
  assert.equal(f.cards.length, 1, 'one open approval');
  assert.equal(openTools(f.cells), 1);
  const saved = await f.cell(saveOnApp);
  assert.match(plain(saved), /saved: observed .*file on disk changed|saved \(18 bytes on disk\)/, plain(saved));
  const close = await f.cell(closeOnApp);
  assert.match(plain(close), /pressKey\("super\+w"\) sent(?:-|, )unverified/, plain(close));
  assert.deepEqual(f.actions, [['setValue', 2, updated], ['pressKey', 'super+s'], ['pressKey', 'super+w']]);
  assert.equal(readFileSync(f.path, 'utf8'), updated);
});

test('only getApp talks about the variable getApp returned', { skip: replWorkerSkip }, async t => {
  const line = /keep the app variable returned by cua\.getApp/;
  const f = await replay(t, te.window), opened = plain(await f.cell());
  assert.match(opened, /Window handle: .__sleightOpenedApp0/, opened);
  assert.doesNotMatch(opened, line);
  const one = await replay(t, te.window);
  assert.doesNotMatch(plain(await one.cell(openCell(one.path, labelled))), line);
  const finderWindow = await replay(t, fi);
  assert.match(plain(await finderWindow.cell(finder)), line);
});

test('I6 one call does the native work of open_file plus its edit call, with one call fewer', { skip: replWorkerSkip }, async t => {
  const two = await replay(t, te.window);
  assert.match(plain(await two.cell()), /__sleightOpenedApp0/);
  const second = await two.cell('let app = __sleightOpenedApp0;\n' + labelled);
  assert.equal(second.isError, false, plain(second));
  const one = await replay(t, te.window);
  const edited = await one.cell(openCell(one.path, labelled));
  assert.equal(edited.isError, false, plain(edited));
  assert.deepEqual(one.actions, two.actions);
  const native = cells => cells.flatMap(cell => cell.native);
  t.diagnostic(JSON.stringify({ twoCalls: native(two.cells).length, oneCall: native(one.cells).length,
    acquisitions: [two, one].map(f => native(f.cells).filter(m => m === 'resolveApp').length),
    reads: [two, one].map(f => native(f.cells).filter(m => m === 'getAXState').length) }));
  assert.deepEqual(native(one.cells), native(two.cells));
  assert.equal(one.cells.length, 1);
  assert.equal(two.cells.length, 2);
});

test('I6 edit and save in the same call as the open', { skip: replWorkerSkip }, async t => {
  const f = await replay(t, te.window);
  const result = await f.cell(openCell(f.path, labelled + '\n' + saveOnApp));
  const out = plain(result);
  assert.equal(result.isError, false, out);
  assert.match(out, /saved: observed .*file on disk changed|saved \(18 bytes on disk\)/, out);
  assert.deepEqual(f.actions, [['setValue', 2, updated], ['pressKey', 'super+s']]);
  assert.equal(readFileSync(f.path, 'utf8'), updated);
});

// D157 (strip1b): a number resolves against the newest map, so the unshown-open-read refusal (C1) is gone.

for (const [name, code] of [
  ['an expression statement', path => `await cua.openFile(${JSON.stringify(path)}, "TextEdit");`],
  ['a later statement', path => 'let x = 1;\n' + openCell(path, labelled)],
  ['a computed path', path => `let app = await cua.openFile(String(${JSON.stringify(path)}), "TextEdit");\n${labelled}`],
  ['an alias', path => `let open = cua.openFile;\nlet app = await open(${JSON.stringify(path)}, "TextEdit");`],
  ['a second open', path => openCell(path, `let other = await cua.openFile(${JSON.stringify(path)}, "TextEdit");`)],
])
  test('I6 refuses cua.openFile in ' + name + ' before anything runs', { skip: replWorkerSkip }, async t => {
    const f = await replay(t, te.window);
    const result = await f.cell(code(f.path));
    assert.equal(result.isError, true, plain(result));
    assert.match(plain(result), /cua\.openFile: use `let app = await cua\.openFile\("\/path", "App"\)`.*Nothing ran\./, plain(result));
    assert.deepEqual(f.cells[0].native.filter(method => !['ping', 'inputGateState'].includes(method)), []);
    assert.equal(f.cards.length, 0);
    assert.deepEqual(f.actions, []);
  });

for (const [mode, path, pattern] of [
  ['ok', () => 'notes.txt', /absolute path/],
  ['ok', f => f.path.replace('edit.txt', 'missing.txt'), /./],
  ['decline', f => f.path, /didn't allow opening files in TextEdit/],
  ['other-url', f => f.path, /open unconfirmed/],
  ['lease-held', f => f.path, /held by another session|LEASE|lease/i],
  ['not-running', f => f.path, /./],
])
  test(`I6 ${mode} open of ${String(path).includes('notes') ? 'a relative path' : String(path).includes('missing') ? 'a missing file' : 'the file'} runs nothing else and never retries`, { skip: replWorkerSkip }, async t => {
    const f = await replay(t, te.window, mode);
    const result = await f.cell(openCell(path(f), labelled + '\n' + saveOnApp));
    const out = plain(result);
    assert.equal(result.isError, true, out);
    assert.match(out, pattern, out);
    assert.match(out, /nothing else in this call ran/, out);
    assert.deepEqual(f.actions, [], out);
    assert.ok(openTools(f.cells) <= 1, 'no retried open');
    assert.ok(f.cells[0].native.filter(method => method === 'resolveApp:launch').length <= 1, JSON.stringify(f.cells[0].native));
    assert.equal(readFileSync(f.path, 'utf8'), original);
  });
