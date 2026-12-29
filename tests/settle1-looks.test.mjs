// settle1: after a navigation the wait ends with one complete look at the window. In Chrome each look got only 40 ms, so a page
// that takes longer to walk was waited for until the 5 s cap (2026-12-25: Back button and tab changes, 2 to 5 s).
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const only = { skip: process.platform !== 'darwin' };
let binary;
before(() => {
  if (process.platform !== 'darwin') return;
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-settle1-'))), path = join(root, 'settle1.swift');
  let source = macDriverSource().replace(/\ndriverMain\(\)\s*$/, '\n');
  const methods = 'var methods: [String]';
  assert.equal(source.split(methods).length, 2);
  source = source.replace(methods, 'func invoke1(_ request: DriverRequest) throws -> DriverObject { try handlers[request.method]!(request, core) }\n    ' + methods);
  // Two rows can name one element, as in mac-driver-settle-person.
  const child = 'path: path + "/\\($0.offset)"';
  assert.equal(source.split(child).length, 2);
  source = source.replace(child, () => 'path: $0.element["fixturePath"] as? String ?? (path + "/\\($0.offset)")');
  // The handler's own drain, for the test with a full queue.
  const drain = /\}, drain: (\{[^\n]*\})\)\)\n/.exec(source)?.[1];
  assert.ok(drain, 'drain anchor');
  writeFileSync(path, source + `\nlet productDrain1: () -> Void = ${drain}\n` + readFileSync(new URL('./fixtures/settle1-looks.swift', import.meta.url), 'utf8'));
  binary = join(root, 'settle1');
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { timeout: 480000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 20 });
  assert.equal(built.status, 0, built.stderr);
});
const chrome = { app: 'com.google.Chrome', chromium: true }, safari = { app: 'com.apple.Safari', chromium: false };
function settle(t, options) {
  const result = spawnSync(binary, { input: JSON.stringify({ navigate: true, cap: 4000, ...options }), timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const row = JSON.parse(result.stdout); t.diagnostic(JSON.stringify(row));
  return row;
}
const done = row => assert.deepEqual([row.reason, row.settled, row.digestComplete], ['quiet', true, true], JSON.stringify(row));

// A look at 24 rows takes 50 to 80 ms here, one at 60 rows 130 to 200 ms. The waits that must not run on end long before their 4 s cap;
// the limits between leave room for a cloud Mac that is four times slower.
test('a page Chrome has loaded settles, although a look at it takes longer than 40 ms', only, t => {
  const row = settle(t, { ...chrome, rows: 24 });
  done(row); assert.ok(row.elapsedMs < 2500, JSON.stringify(row));
});

for (const [name, app] of [['Chrome', chrome], ['Safari', safari]])
  test(`a look that used up its time gets twice as long the next time, in ${name}`, only, t => {
    const row = settle(t, { ...app, rows: 60 });
    done(row); assert.ok(row.elapsedMs < 2500, JSON.stringify(row));
  });

test('a page that stays busy is waited for until the cap', only, t => {
  for (const app of [chrome, safari]) {
    const row = settle(t, { ...app, rows: 24, busyMs: 0, cap: 1500 });
    assert.deepEqual([row.reason, row.settled], ['busy-cap', false]); assert.ok(row.elapsedMs >= 1500);
  }
});

test('the wait never ends before a slow page has its content', only, t => {
  for (const app of [chrome, safari]) {
    const row = settle(t, { ...app, rows: 24, busyMs: 900 });
    done(row); assert.ok(row.loadedMs >= 900 && row.elapsedMs > row.loadedMs, JSON.stringify(row));
  }
});

test('no look goes past the cap of its wait', only, t => {
  const row = settle(t, { ...chrome, rows: 900, cap: 1200 });
  assert.equal(row.reason, 'busy-cap'); assert.ok(row.elapsedMs < 1400, JSON.stringify(row));
});

test('without a navigation, and in an app without Chromium, a look keeps its 40 ms', only, t => {
  const same = settle(t, { ...chrome, rows: 24, navigate: false });
  assert.equal(same.digestComplete, false); assert.ok(same.elapsedMs < 300, JSON.stringify(same));
  assert.equal(settle(t, { app: 'com.apple.mail', chromium: false, rows: 24, cap: 1000 }).digestComplete, false);
});

// settle2: a web area says itself whether its page is loaded (AXLoaded). In Chrome that came with the page's load event or after it,
// in 28 of 28 page changes (2026-12-25). Before that, Chromium's AXLoadingProgress tells a document still on its way (0.20 in every
// look) from one that only waits for a picture (0.80). A look at 300 rows takes longer here than any look may.
const quiet = row => { assert.deepEqual([row.reason, row.settled], ['quiet', true], JSON.stringify(row)); return row; };
const held = row => assert.deepEqual([row.reason, row.settled], ['busy-cap', false], JSON.stringify(row));
const changing = row => { assert.deepEqual([row.reason, row.settled, row.stillChanging], ['navigation-ready', true, true], JSON.stringify(row)); return row; };
const soon = row => { assert.ok(row.elapsedMs < 2500, JSON.stringify(row)); return row; };

test('a loaded page ends the wait although no look gets through it', only, t => {
  // This window has no observer, so there is a third look: 120, 240 and 480 ms with pauses of 120 and 60 ms. The cap is 4 s.
  const row = quiet(settle(t, { ...chrome, rows: 300, loaded: true }));
  assert.equal(soon(row).digestComplete, false);
});

test('outside Chromium the mark ends nothing', only, t => {
  held(settle(t, { ...safari, rows: 300, loaded: true, cap: 1500 }));
});

test('a document still on its way is waited for, although it is still and not busy', only, t => {
  const row = quiet(settle(t, { ...chrome, rows: 24, loadMs: 900, progress: 0.2 }));
  assert.ok(row.loadedMs >= 900 && row.elapsedMs > row.loadedMs && row.elapsedMs < row.loadedMs + 700, JSON.stringify(row));
});

test('a document that never arrives is waited for until the cap', only, t => {
  // Half of the bytes are in (0.45), or all of them while a script holds the parser and nothing has painted (0.7).
  for (const progress of [0.2, 0.45, 0.7]) held(settle(t, { ...chrome, rows: 24, loaded: false, progress, cap: 1200 }));
});

test('a page that only waits for a picture or a tracker ends the wait', only, t => {
  for (const rows of [24, 300]) soon(quiet(settle(t, { ...chrome, rows, loaded: false, progress: Math.fround(0.8) })));
});

test('outside Chromium, and without a progress, a page that is not loaded holds nothing open', only, t => {
  for (const row of [{ ...safari, progress: 0.2 }, chrome]) soon(quiet(settle(t, { ...row, rows: 24, loadMs: 3500 })));
});

test('a page that never goes quiet ends the wait after two looks, and the reply says it still changes', only, t => {
  soon(changing(settle(t, { ...chrome, rows: 5, loaded: true, tickMs: 40 }))); // few rows, so that every look gets through
  const cut = { ...chrome, rows: 0, cutOff: true, tickMs: 40, cap: 5000 };
  soon(changing(settle(t, { ...cut, loaded: true }))); soon(changing(settle(t, { ...cut, loaded: false, progress: 0.8 })));
  held(settle(t, { ...cut, loaded: false, progress: 0.2 }));
  soon(quiet(settle(t, { ...cut, loaded: true, tickMs: undefined })));
});

test('notifications still in the queue when the page is finished do not make it a changing page', only, t => {
  const row = quiet(settle(t, { ...chrome, rows: 0, queued: true, loaded: true }));
  assert.ok(row.sent >= 15, JSON.stringify(row)); assert.equal(soon(row).stillChanging, undefined);
});

test('an app that changes its own address keeps the pace of its wait', only, t => {
  // Twenty queued notifications, one per drain and two drains per look of 30 ms, as before settle2.
  const row = quiet(settle(t, { ...chrome, rows: 0, queued: true, loaded: true, sameArea: true }));
  assert.ok(row.sent >= 15 && row.elapsedMs > row.sent * 15, JSON.stringify(row));
});

test('a change that came and went between two looks does not make it a changing page', only, t => {
  // The loaded page's looks begin at 90 and 180 ms. It changes at 179 ms and is still from then on, as when a tab closes.
  const row = quiet(settle(t, { ...chrome, rows: 0, cutOff: true, onceMs: 179, cap: 5000, loaded: true }));
  assert.equal(row.stillChanging, undefined); assert.ok(row.elapsedMs > 239 && row.elapsedMs < 400, JSON.stringify(row));
});

test('without an observer a loaded page that no look gets through gets one more look', only, t => {
  const cut = { ...chrome, rows: 0, cutOff: true, cap: 5000, loaded: true };
  assert.equal(soon(quiet(settle(t, { ...cut, silent: true }))).looks, 3);
  assert.equal(soon(quiet(settle(t, cut))).looks, 2);
});

test('an app that changes its address and swaps its rows later is waited for as before', only, t => {
  // The web area and its mark are from the app's first load. The table still shows the old rows.
  held(settle(t, { ...chrome, rows: 24, loaded: true, sameArea: true, twin: true, cap: 1500 }));
  held(settle(t, { ...chrome, rows: 300, loaded: true, sameArea: true, cap: 1500 }));
  soon(quiet(settle(t, { ...chrome, rows: 24, loaded: false, progress: 0, sameArea: true })));
});

test('a loaded page ends the wait although a table lists its cells twice', only, t => {
  assert.equal(soon(quiet(settle(t, { ...chrome, rows: 24, loaded: true, twin: true }))).digestComplete, false);
});

test('without the mark the wait is as before', only, t => {
  held(settle(t, { ...chrome, rows: 24, twin: true, cap: 1500 }));
  held(settle(t, { ...chrome, rows: 300, cap: 1500 }));
  soon(quiet(settle(t, { ...chrome, rows: 24, noMarkMs: 3500 })));
});

test('the page decides, not a frame in it', only, t => {
  quiet(settle(t, { ...chrome, rows: 300, loaded: true, frame: false }));
  held(settle(t, { ...chrome, rows: 24, loaded: false, progress: 0.2, frame: true, cap: 1500 }));
});

test('a loaded page that no look gets through is still held by a sheet, and by a busy row seen before', only, t => {
  held(settle(t, { ...chrome, rows: 300, loaded: true, sheet: true, cap: 1500 }));
  held(settle(t, { ...chrome, rows: 300, spinnerMs: 300, cap: 1500 }));
});

test('without a page change the mark changes nothing', only, t => {
  const row = settle(t, { ...chrome, rows: 3, navigate: false, loaded: false, progress: 0.2 });
  assert.ok(row.elapsedMs < 300, JSON.stringify(row));
});
