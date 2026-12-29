import baseTest, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeToolsSkip } from './fixtures/mac-driver-tools.mjs';
import { nativeMove, prepareNativeMoveFixture } from './fixtures/gxw1-native.mjs';
import { crossWindowMoveReceipt } from '../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs';
const test = (name, run) => baseTest(name, { skip: nativeToolsSkip }, run);
before(() => { if (!nativeToolsSkip) prepareNativeMoveFixture(); });

const recordings = JSON.parse(readFileSync(new URL('./fixtures/gxw1-recordings.json', import.meta.url)));
const window = recordings[0].windows.Source.window;
const root = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-ggconvd-'));
after(() => removeTemp(root));
function lease(token = 'lease-token', record = {}) {
  const path = join(root, token + '.json');
  writeFileSync(path, JSON.stringify({ token: 'lease-token', expires: Date.now() + 600000,
    window: { appId: window.bundleId, title: window.title, url: null, windowNumber: Number(window.windowId) }, ...record }), { mode: 0o600 });
  return { path, token };
}

const forward = { before: 'alpha beta gamma\nsecond line\n', moved: 'beta', line: 2, expected: 'alpha gamma\nsecond line beta\n' };
const backward = { before: 'first line\nalpha beta gamma\n', moved: 'beta', line: 1, expected: 'first line beta\nalpha gamma\n' };
function move(text, { scenario = 'ok', mutant, source = window, sourceLease = lease(), gateSettle = false, cover, implicitWindow, extraShown, productionGate } = {}) {
  return nativeMove({ scenario, mutant, before: text.before, other: '', moved: text.moved, revealValue: true, gateSettle, cover, extraShown, productionGate,
    params: { mode: 'same', source, sourceLease, line: text.line, ...implicitWindow ? { implicitWindow } : {} } });
}
const steps = out => out.gate.map(row => row.step + (row.refused ? '!' : ''));

for (const direction of [forward, backward]) test('same-field move orders writes by descending offset for line ' + direction.line, () => {
  const out = move(direction);
  assert.equal(out.result.ok, true, JSON.stringify(out.result));
  assert.equal(out.result.delivery, 'sent-unverified');
  assert.equal(out.result.deliveryVerified, false);
  assert.equal(out.value, direction.expected);
  assert.deepEqual(steps(out), ['range', 'text', 'range', 'text', 'reselect']);
  assert.equal(out.posts, 0);
});
// A web page can take both writes and change nothing, show them late or stop answering. Only the expected text is
// success, and nothing short of it claims that nothing changed or says to type or delete.
const unconfirmed = "The move isn't confirmed. Read the field before you type or delete anything.";
for (const scenario of ['ignored-web', 'unreadable-web']) test('a move in a ' + scenario + ' page is not confirmed', () => {
  const out = move(forward, { scenario });
  assert.deepEqual([out.result.ok, out.result.code, out.result.retry, out.result.textChanged, out.result.error, out.result.edits],
    [false, 'ACTION_UNCONFIRMED', 'read-first', undefined, unconfirmed, 2], JSON.stringify(out.result));
});
for (const scenario of ['applied-web', 'slow-web']) test('a move in a ' + scenario + ' page succeeds once the text shows it', () => {
  const out = move(forward, { scenario });
  assert.deepEqual([out.result.ok, out.result.textChanged, out.value], [true, true, forward.expected], JSON.stringify(out.result));
});
function between(scenario, before = 'top\nABCDEFGHIJ\ncat', other = before) {
  const { Source, Target } = recordings[0].windows;
  const out = nativeMove({ scenario, before, other, moved: 'cat', revealValue: true,
    params: { source: Source.window, destination: Target.window, sourceLease: lease(), destinationLease: lease(), line: 1 } });
  return { ...out, receipt: crossWindowMoveReceipt(out.result, String(Source.window.windowId), String(Target.window.windowId)) };
}
for (const [scenario, expected] of [['mirror', 'top cat\nABCDEFGHIJ\ncat'], ['selection-after', 'top\nABCDEFGHIJ\ncat'],
  ['normalize-source', 'cafe\u0301 cat']]) test('leave A alone after insertion with ' + scenario, () => {
  const out = between(scenario, scenario === 'normalize-source' ? 'café cat' : undefined);
  assert.equal(out.value, expected);
  assert.deepEqual(out.gate.map(p => p.field), [1, 1]);
  assert.deepEqual([out.receipt.ok, out.receipt.outcome], [false, 'inserted but not cut']);
  assert.doesNotMatch(out.receipt.error, /ABCDEFGHIJ|cat/);
});
for (const scenario of ['drop-insert', 'b-edit']) test('a missing or changed insertion never cuts A with ' + scenario, () => {
  const out = between(scenario, 'alpha cat', 'top');
  assert.equal(out.value, 'alpha cat');
  assert.deepEqual(out.gate.map(p => p.field), [1, 1]);
  assert.deepEqual([out.receipt.ok, out.receipt.outcome], [false, 'unverified']);
  assert.match(out.receipt.error, /A was not cut\. The text may be in both windows\./);
  assert.equal(out.events.filter(e => e === 'read-1-AXValue').length, 11);
  assert.doesNotMatch(out.receipt.error, /Cmd\+Z in window A/);
});
for (const scenario of ['late-insert', 'late-insert-web']) test('move once when B shows the insertion on read ten with ' + scenario, () => {
  const out = between(scenario, 'alpha cat', 'top');
  assert.equal(out.receipt.ok, true, JSON.stringify(out.receipt));
  assert.equal(out.value, 'alpha');
  assert.equal(out.writes, 2);
  assert.deepEqual(out.events.slice(out.events.indexOf('write-1') + 1, out.events.indexOf('select-0')),
    [...Array(10).fill('read-1-AXValue'), 'read-0-AXValue', 'read-0-AXSelectedTextRange']);
});
test('independent fields with identical contents move once, checking both before selecting the cut', () => {
  const out = between('ok');
  assert.equal(out.receipt.ok, true);
  assert.equal(out.value, 'top\nABCDEFGHIJ\n');
  assert.deepEqual(out.events.slice(4, 9), ['write-1', 'read-1-AXValue', 'read-0-AXValue', 'read-0-AXSelectedTextRange', 'select-0']);
  assert.equal(out.writes, 2);
});
test('an unconfirmed move between windows says to read, never that nothing changed', () => {
  const { Source, Target } = recordings[0].windows;
  const out = nativeMove({ scenario: 'ignored-web', before: 'alpha beta', other: 'gamma\n', moved: 'beta',
    params: { source: Source.window, destination: Target.window, sourceLease: lease(), destinationLease: lease(), line: 1 } });
  const receipt = crossWindowMoveReceipt(out.result, String(Source.window.windowId), String(Target.window.windowId));
  assert.deepEqual([receipt.ok, receipt.code, receipt.outcome], [false, 'ACTION_UNCONFIRMED', 'unverified'], receipt.error);
  assert.match(receipt.error, /Read both windows/);
});
// The parent turns this reason into its advice (gxd5-source-focus.test.mjs).
for (const [scenario, reason] of [['focus-in-b', 'source-focus'], ['source-unfocused', 'source-focus'], ['zero-fields', undefined]])
  test('a move between windows with ' + scenario + ' reports no text change', () => {
    const { Source, Target } = recordings[0].windows;
    const out = nativeMove({ scenario, before: 'alpha beta', other: 'gamma\n', moved: 'beta',
      params: { source: Source.window, destination: Target.window, sourceLease: lease(), destinationLease: lease(), line: 1 } });
    assert.deepEqual([out.result.ok, out.result.code, out.result.textChanged, out.result.reason], [false, 'ACTION_UNSUPPORTED', false, reason]);
    assert.equal(out.writes, 0);
  });
for (const [scenario, code] of [['secure-a','SECURE_FIELD'], ['stop-before','USER_STOPPED']])
  test('same-field ' + scenario + ' blocks both edits', () => {
    const out = move(forward, { scenario });
    assert.equal(out.result.code, code);
    assert.equal(out.writes, 0);
    assert.equal(out.reads, 0);
  });
