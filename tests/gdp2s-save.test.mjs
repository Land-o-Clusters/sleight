import test from 'node:test';
import assert from 'node:assert/strict';
import { packageSkip } from './requirements.mjs';

const parserSkip = packageSkip('typescript');
const { replayEngineCells } = parserSkip ? {} : await import('../scripts/engine-conformance.mjs');

// gint29g TextEdit transcript, lines 13 and 17. Keep the edited document,
// focused receiver, document-actions button and the two relevant menu titles.
const tree = `Window: "1bb54c40-edit.txt", App: TextEdit.
0 standard window 1bb54c40-edit.txt, ID: _NS:31, URL: file:///private/fixture/1bb54c40-edit.txt
\t1 scroll area ID: _NS:8
\t\t2 text entry area (focused, settable) Value: alpha delta gamma\\n, ID: First Text View
\t8 menu button (disabled) Edited, Description: document actions
12 menu bar (collapsed) ID: _NS:834
\t15 File, ID: _NS:861
\t16 Edit, ID: _NS:887
The focused UI element is 2 text entry area (focused, settable) Value: alpha delta gamma\\n, ID: First Text View`;

async function replay(chords, harness) {
  const cells = Object.entries(chords).map(([task, chord], index) => ({
    task, position: index + 1, tree, code: `await app.pressKey(${JSON.stringify(chord)});`,
    fixtureControl: true, harness,
  }));
  const result = await replayEngineCells(cells, { configureFixture(fixture, cell) {
    const { pid, windowId } = fixture.windows[0];
    const receiverPath = windowId + '/0/0';
    assert.equal(fixture.trees[windowId].children[0].children[0].AXIdentifier, 'First Text View');
    const receiverRoute = cell.task === 'receiver save';
    fixture.commandFixture = { pid, window: windowId, receiverPath, focusedBefore: true, keyPath: receiverRoute };
    // The recording shows collapsed File and Edit menus. Supply the shortcut
    // attributes through fake AX, as the GKS1 conformance tests do.
    const item = (AXTitle, AXMenuItemCmdChar) => ({ AXRole: 'AXMenuItem', AXTitle, AXMenuItemCmdChar,
      AXEnabled: true, AXMenuItemCmdModifiers: 0, pid, children: [] });
    const add = (title, children) => fixture.menu.children.find(row => row.AXTitle === title)
      .children.push({ AXRole: 'AXMenu', pid, children });
    if (!receiverRoute) add('File', [item('Save', 'S')]);
    add('Edit', [item('Copy', 'C'), item('Cut', 'X'), item('Paste', 'V')]);
  } });
  assert.equal(result.replayed, cells.length);
  return cells;
}

const native = { skip: parserSkip || process.platform !== 'darwin', timeout: 360000 };
test('TextEdit Command+S uses the guarded keyboard dispatch', native, async () => {
  const cells = await replay({ 'receiver save': 'super+s', 'menu-equivalent save': 'super+s' });
  for (const { task, verdicts: [row] } of cells) {
    assert.equal(row.keyPosted, true, task + ' ' + JSON.stringify(row));
    assert.equal(row.delivery, 'sent-unverified', task);
    // D157 (strip1a) removed the keyboard target sampler, so the receiver route no longer samples.
    if (task !== 'receiver save') assert.equal(row.receipt?.keysDelivered, 1, 'the keyboard handler dispatched one app command');
  }
});

test('TextEdit clipboard chords refuse before posting', native, async () => {
  const cells = await replay({ copy: 'super+c', cut: 'super+x', paste: 'super+v' }, { event: 'none' });
  for (const { task, verdicts: [row], harnessLog } of cells) {
    // D157 protection 7: strip1b refuses clipboard chords in the JS front (mac-safety.mjs) before the driver.
    assert.equal(row.refusal?.code, 'CLIPBOARD_CHANGED', task);
    assert.equal(row.keyPosted, false, task);
    assert.deepEqual(harnessLog.posts.filter(kind => kind !== 'call'), [], task);
  }
});
