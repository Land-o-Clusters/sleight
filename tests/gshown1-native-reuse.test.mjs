// gshown1 (gsafe26 W1-W4): select_window's native reuse proof. The compiled helper's own select-window.js answers every
// case through its unchanged selection contract (exact titles first, ambiguity over the full AX window list, AXDocument
// for file URLs only, raw AX titles). It skips the raise only when the window it picked is one the parent lists as acquired,
// with the same number, pid and process start, is the AX root the core first bound there, and already is the app's main
// window. Window fields follow the recorded gint29s-b Safari window (trace toolSurface rows).
// GSHOWN1_NATIVE_MUTANT=root|main|listed breaks one condition in the Swift source before compiling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestFile, select, pid, processStart, number, arrival, window, run, opts } from './fixtures/gshown1-native.mjs';

useTestFile(import.meta.url);

test('rf7 a missing title falls back only to its selected window in the bound process', opts, () => {
  const title = 'Original page', listed = { windowId: String(number), processStart, pid, selectedTitleAppId: 'com.apple.Safari' };
  const replay = options => run({ title, reuseAcquired: [listed], ...options });
  const { result, raised } = replay();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.target.title, arrival);
  assert.equal(result.identity.windowNumber, number);
  assert.equal(result.reused, true);
  assert.deepEqual(raised, []);
  for (const control of [{ windows: [] }, { acquiredRoots: [] }, { bound: false },
    { windows: [window('other', arrival)] },
    ...[{ pid: pid + 1 }, { processStart: 'changed' }, { windowId: '123' }, { selectedTitleAppId: 'org.example.Other' }]
      .map(change => ({ reuseAcquired: [{ ...listed, ...change }] }))]) {
    const miss = replay(control);
    assert.match(miss.result.error, /found 0/, JSON.stringify(control));
    assert.deepEqual(miss.raised, []);
  }
  const current = window('current', title, { AXWindowNumber: number + 1 });
  assert.equal(replay({ windows: [window('w', arrival), current] }).result.identity.windowNumber, number + 1);
  assert.match(replay({ windows: [window('w', title), current] }).result.error, /found 2/);
});

test('the acquired, already-main window picked by its title ending is reused: no raise, no AXMain write, posted false', opts, () => {
  const { result, raised, mained } = run();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reused, true);
  assert.equal(result.posted, false);
  assert.deepEqual(raised, []);
  assert.deepEqual(mained, []);
  assert.equal(result.target.title, arrival);
  assert.equal(result.identity.windowNumber, number);
});

test('the exact title too is reused', opts, () => {
  const { result, raised } = run({ title: arrival });
  assert.equal(result.reused, true); assert.deepEqual(raised, []);
});

for (const [name, options, why] of [
  ['the acquired window is not the main window (another window is in front)', { windows: [window('w', arrival, { AXMain: false })] }, 'main'],
  ['a window replaced the acquired one at the same number', { acquiredRoots: [{ windowId: String(number), processStart, key: 'old' }] }, 'root'],
  ['the core recorded no first root for it', { acquiredRoots: [] }, 'root'],
  ['the listed process start differs', { reuseAcquired: [{ windowId: String(number), processStart: '1796631999.000001', pid }] }, 'listed'],
  ['the window is not listed as acquired', { reuseAcquired: [{ windowId: '375519', processStart, pid }] }, 'listed'],
  ['the parent asked for no reuse', { reuseAcquired: null }, 'none'],
  ['no bound process (review round 1, Sonnet 5)', { bound: false }, 'bound'],
  ['the listed pid differs from the app\'s (review round 1, Sonnet 5)', { reuseAcquired: [{ windowId: String(number), processStart, pid: pid + 1 }] }, 'listed'],
]) test(`control (${why}): ${name}: the window is raised as before`, opts, () => {
  const { result, raised } = run(options);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reused, undefined);
  assert.deepEqual(raised, ['w']);
});

test('reuseOnly (review round 1, Astra 1): a reusable window is reused; one that is not main ends with nothing raised', opts, () => {
  const ok = run({ reuseOnly: true });
  assert.equal(ok.result.reused, true); assert.deepEqual(ok.raised, []);
  const { result, raised, mained } = run({ reuseOnly: true, windows: [window('w', arrival, { AXMain: false })] });
  assert.equal(result.ok, false);
  assert.match(result.error, /Window reuse unavailable; nothing was raised/);
  assert.deepEqual(raised, []); assert.deepEqual(mained, []);
});

// Round 4 (Astra round 4 finding 4): the unreadable-title refusal is critical, so open_file's raise of an already-open
// document refuses instead of falling back to its background open.
test('round 4: open_file with another window whose title can not be read refuses and opens nothing', opts, t => {
  const dir = mkdtempSync(join(tmpdir(), 'gshown1-open-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'arrival.txt'); writeFileSync(path, 'x');
  const doc = window('w', 'arrival.txt', { AXDocument: 'file://' + path });
  const other = window('x', 'Other', { AXWindowNumber: number + 1, AXPosition: [40, 73], AXTitle: { axError: -25200 } });
  const fixture = { frontPID: pid, apps: [{ appId: 'com.apple.TextEdit', name: 'TextEdit', path: '/Applications/TextEdit.app', pid, active: true,
    tree: { AXWindows: [doc, other] } }], cg: [doc, other].map(w => ({ kCGWindowOwnerPID: pid, kCGWindowNumber: w.AXWindowNumber, kCGWindowLayer: 0,
    kCGWindowBounds: { X: w.AXPosition[0], Y: w.AXPosition[1], Width: w.AXSize[0], Height: w.AXSize[1] } })),
    driverIdentities: [{ pid, processStart }] };
  const { result, events } = select({ op: 'open', appId: 'com.apple.TextEdit', path, boundProcess: { pid, processStart } }, fixture, 'open-file-window.js');
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.deepEqual(events.filter(e => e[0] === 'open'), []);
});

test('W1: an exact-title window beside the acquired ending match is selected and raised; the acquired one is not reused', opts, () => {
  const exact = window('x', 'Held-out new-tab 9b8ae8ec', { AXWindowNumber: number + 1, AXPosition: [40, 73] });
  const { result, raised } = run({ windows: [window('w', arrival), exact] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reused, undefined);
  assert.equal(result.target.title, 'Held-out new-tab 9b8ae8ec');
  assert.deepEqual(raised, ['x']);
});

// Every Chromium window has a web address as its AXDocument, so a title may pick it (sweep of 2026-12-24, item 8).
test('W2: an acquired window with a web address is selected by its title and reused', opts, () => {
  const { result, raised } = run({ windows: [window('w', arrival, { AXDocument: 'https://example.com/' })] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.reused, true);
  assert.deepEqual(raised, []);
});

test('W2: a raw AX title with a line break does not match a request with a space', opts, () => {
  const { result, raised } = run({ windows: [window('w', 'sleight benchmark —\nHeld-out new-tab 9b8ae8ec')], title: arrival });
  assert.equal(result.ok, false);
  assert.equal(result.reused, undefined);
  assert.deepEqual(raised, []);
});
