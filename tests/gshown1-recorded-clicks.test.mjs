// gshown1: C1 replay of the recorded refusals of a click on the button the model's previous reply showed
// (cc-new-tab-safari, Confirm arrival). fixtures/gshown1-recorded-trees.json holds, per refused call, the tree the
// model was shown before it (`shown`) and the tree admission compared it with (`current`: the refusal reply's tree, or
// the next delivered read when the reply printed none). Both come from the kept transcripts named in `source`.
// Every recorded build refused all of them. D157 deleted the read-freshness comparison (STALE_READ), and with it the
// D31, D54 and D70 toolbar exceptions, their evidence controls and the GSHOWN1_MUTANT variants of them. Each recorded
// click now binds on the window's newest read.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import recorded from './fixtures/gshown1-recorded-trees.json' with { type: 'json' };

const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');

// Safari's window as the trace toolSurface rows record it (gabl1-A-r3 trace line 82); the pairs are one window each.
// windowSubrole: the helper reads it from the bound AX root for every read (the recorded toolSurface rows show
// AXStandardWindow for all 17 runs).
const window = { windowId: '403052', pid: 50545, processStart: '1796631223.212756', bundleId: 'com.apple.Safari', app: 'Safari',
  identityVerified: true, windowSubrole: 'AXStandardWindow', bounds: { x: 0, y: 33, width: 1280, height: 900 } };
const titleOf = text => /^Window: "(.*)", App: Safari\.$/.exec(text.split('\n')[0])[1];
const label = { label: 'Confirm arrival' };

// inCell: the click cell read the window first (getApp's acquisition read or a getAXState), so that read is the
// selector's basis and D1 compares it with the shown tree; otherwise the shown tree is the basis.
// The helper's census of Safari's AX windows with every read (one standard window in the recorded runs).
// bound: the helper found that one window to be the root it bound (review round 4, Astra round 3 finding 4).
const census = { count: 1, windows: ['AXWindow/AXStandardWindow/modeless'], bound: true };
function click({ shown, current, inCell = false, target = label, shownTruncated = false, currentTruncated = false, bounds = window.bounds,
  subroles = [window.windowSubrole, window.windowSubrole], censuses = [census, census], faults = [0, 0], generations = [0, 0],
  incarnations = ['h1', 'h1'], strict = [false, false], combined = [false, false] }) {
  const state = createMacReadState();
  const first = state.read({ window: { ...window, title: titleOf(shown), windowSubrole: subroles[0] }, readId: 1, text: shown,
    truncated: shownTruncated === 'omit' ? undefined : shownTruncated, appWindows: censuses[0], attributeFaults: faults[0], rootGeneration: generations[0],
    helperIncarnation: incarnations[0], walkStrict: strict[0], combinedCapture: combined[0] });
  state.endCell([{ type: 'text', text: shown }], [first]);
  const snapshot = state.read({ window: { ...window, title: titleOf(current), bounds, windowSubrole: subroles[1] }, readId: 2, text: current,
    truncated: currentTruncated === 'omit' ? undefined : currentTruncated, appWindows: censuses[1], attributeFaults: faults[1], rootGeneration: generations[1],
    helperIncarnation: incarnations[1], walkStrict: strict[1], combinedCapture: combined[1] });
  if (inCell) state.returnToCell(snapshot, 1);
  return assertCurrent(state, 'click', { windowId: window.windowId, processStart: window.processStart, readId: 2, args: [target] }, 1);
}
// The recorded pair as the click cell saw it.
const pair = key => {
  const row = recorded[key];
  assert.ok(row, key);
  return { shown: row.shown.join('\n'), current: row.current.join('\n'),
    inCell: /cua\.getApp\(\{windowId/.test(row.code) && !/getAXState\(\)[^]*click/.test(row.code) ||
      /getAXState\([^)]*\);?\s*\n\s*await \w+\.click/.test(row.code),
    target: /\.click\((\d+)\)/.test(row.code) ? Number(/\.click\((\d+)\)/.exec(row.code)[1]) : label };
};
const changedRows = ({ shown, current }) => {
  const a = shown.split('\n'), b = current.split('\n');
  return a.flatMap((line, i) => line === b[i] ? [] : [[line, b[i]]]);
};
const back = ['\t\t\t\t20 button (disabled) Description: Go back, Help: Show the previous page, ID: BackButton',
  '\t\t\t\t20 button Description: Go back, Help: Show the previous page, ID: BackButton'];
// Each changed row is a toolbar button whose line differs only by the disabled flag.
const onlyToolbarFlips = p => changedRows(p).every(([a, b]) => / button /.test(a) && b !== undefined &&
  a.replace('button (disabled) ', 'button ') === b.replace('button (disabled) ', 'button ')) && changedRows(p).length > 0;

for (const key of ['gabl1-A-r1#43', 'gabl1-A-r2#32', 'gabl1-A-r3#26', 'gabl1-C-r3#58', 'gint29g-glide-absorb#29',
  'gspd3a-20261205#30', 'gspd3a-20261205#37'])
  test(`${key}: only Safari's Back button flipped, and the recorded click on Confirm arrival admits (D31)`, () => {
    const p = pair(key);
    assert.match(recorded[key].refusal, /refused STALE_READ/);
    assert.deepEqual(changedRows(p), [back]);
    assert.deepEqual(click(p).targets, [13]);
  });

// D31 as written covers every browser toolbar button outside the page, not only navigation buttons.
for (const [key, buttons] of [['gint29x-glide-r3#28', 3], ['gspd8-20261206-b#27', 3], ['gint27-run1#58', 2]])
  test(`${key}: only toolbar buttons (Back, Reading List, Share) flipped, and the recorded click admits (D31)`, () => {
    const p = pair(key);
    assert.match(recorded[key].refusal, /refused STALE_READ/);
    assert.ok(onlyToolbarFlips(p));
    assert.equal(changedRows(p).length, buttons);
    assert.match(changedRows(p).flat().join('\n'), /button (?:\(disabled\) )?Add page to Reading List/);
    assert.deepEqual(click(p).targets, [13]);
  });

// The two READ_FIRST_REQUIRED refusals (gshown1-reacquire.test.mjs): once getApp's window option reuses the acquired
// window, that acquisition read is the click cell's basis. The recorded next read stands in for it.
for (const [key, flips] of [['gint29s-glide-default-b#46', [back]], ['gturn1b-20261206-b#52', []]])
  test(`${key}: after the reuse, the cell's own read binds the recorded click (C1, D31)`, () => {
    const p = pair(key);
    assert.match(recorded[key].refusal, /refused READ_FIRST_REQUIRED/);
    assert.deepEqual(changedRows(p), flips);
    assert.deepEqual(click({ ...p, inCell: true }).targets, [13]);
  });

// D54's recorded pairs: Safari added its Translation Available button to the toolbar (after the page's rows, so no page
// row or the target changes its number) and dropped ", Translate Available" from the Page Menu button's label.
const translation = /^\t\t\t\d+ button Translation Available, Description: Translation Available, ID: TranslationButton(?:, Secondary Actions: show menu)?$/;
for (const key of ['gfix29z-glide-default#89', 'gint33b-glide-r2#36', 'speed3-direct2#26', 'gint29w-glide-default#39',
  'gfix30a-glide-r1#71', 'gint29j-glide-default#44'])
  test(`${key}: Safari added a Translation button and relabelled Page Menu, and the recorded click admits (D157)`, () => {
    const p = pair(key);
    const shown = p.shown.split('\n'), current = p.current.split('\n');
    assert.equal(current.length, shown.length + 1);
    assert.equal(current.filter(line => translation.test(line)).length, 1);
    assert.equal(shown.filter(line => /TranslationButton/.test(line)).length, 0);
    assert.ok(shown.some(line => /button Page Menu, Translate Available, Description: Page Menu, Translate Available, ID: AssistantButton/.test(line)));
    assert.deepEqual(click(p).targets, [13]);
  });

// D157: a change between the shown read and the click no longer refuses. A label binds to its row in the newest read,
// and a number names the newest read's row, as the ChatGPT engine works.
const base = pair('gabl1-A-r3#26');
for (const [name, edit, options = {}] of [
  ['the page text beside it', tree => tree.replace('Arrival 607744d8f3d4', 'Arrival 000000000000')],
  ['the page URL', tree => tree.replaceAll('a9cb6de0/arrival', 'a9cb6de0/departure')],
  ['the window bounds', tree => tree, { bounds: { ...window.bounds, x: 40 } }],
  ['a truncated shown read', tree => tree, { shownTruncated: true }],
]) test(`D157: gabl1-A-r3 with a change to ${name} admits on the newest read`, () => {
  assert.deepEqual(click({ ...base, current: edit(base.current), ...options }).targets, [13]);
});

test('D157: a toolbar button added above the page binds the label to its new number', () => {
  const tree = rows => ['Window: "Shop", App: Safari.', '0 standard window Shop', ...rows, 'sleight: no element in this read reports focus.'].join('\n');
  const shown = tree(['\t1 toolbar', '\t\t2 button Description: Back, ID: BackButton',
    '\t3 web area Description: Shop, URL: http://127.0.0.1:5420/order', '\t\t4 button Confirm order']);
  const current = tree(['\t1 toolbar', '\t\t2 button Description: Back, ID: BackButton', '\t\t3 button Description: Translate, ID: TranslationButton',
    '\t4 web area Description: Shop, URL: http://127.0.0.1:5420/order', '\t\t5 button Confirm order']);
  assert.deepEqual(click({ shown, current, target: { label: 'Confirm order' } }).targets, [5]);
});

test('round 7: a replaced root retires the previous number', () => {
  const tree = rows => ['Window: "Shop", App: Safari.', '0 standard window Shop', ...rows, 'sleight: no element in this read reports focus.'].join('\n');
  const text = tree(['\t1 web area Description: Shop, URL: http://127.0.0.1:5420/order', '\t\t2 button Details', '\t\t3 button Help']);
  const state = createMacReadState();
  const base = { readId: 1, text, truncated: false, appWindows: census, attributeFaults: 0, helperIncarnation: 'h1', walkStrict: false,
    window: { ...window, title: 'Shop', windowSubrole: 'AXStandardWindow' } };
  state.endCell([{ type: 'text', text }], [state.read({ ...base, rootGeneration: 0 })]);
  const binding = { windowId: window.windowId, processStart: window.processStart };
  assert.equal(state.handlesFor({ ...binding, readId: 1 }, [2], 1).length, 1);
  state.read({ ...base, readId: 2, rootGeneration: 1 });
  assert.throws(() => state.resolveAction('click', { ...binding, args: [2] }), { code: 'STALE_ELEMENT' });
});
