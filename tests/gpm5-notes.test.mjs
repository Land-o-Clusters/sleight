import test from 'node:test';
import assert from 'node:assert/strict';
import { compoundResultNotes } from '../plugins/sleight/lib/mac-driver/compound/notes.mjs';
const header = 'Window: "Untitled", App: TextEdit.';
const tree = children => header + '\n0 standard window Untitled\n\t1 sheet Save changes?\n' + children.join('\n');
test('small alert note reuses the engine rule on a printed sheet', () => {
  const text = tree(['\t\t2 text Save changes before closing?', '\t\t3 button Cancel, ID: cancel', '\t\t4 button Save']);
  assert.deepEqual(compoundResultNotes([{ text, truncated: false }]), ['sleight: the alert says "Save changes before closing?" Its buttons: Cancel ({ id: "cancel" }), Save.']);
});
test('a field, incomplete read, or private submenu never supplies an alert', () => {
  const text = tree(['\t\t2 text Save changes?', '\t\t3 text field (settable) Name', '\t\t4 button Save']);
  assert.deepEqual(compoundResultNotes([{ text, truncated: false }]), []);
  assert.deepEqual(compoundResultNotes([{ text, truncated: true }]), []);
  assert.deepEqual(compoundResultNotes([{ text: header + '\n0 standard window Untitled\n\t1 menu item Alerts (submenu, 3 items)', truncated: false }]), []);
});
test('surface change reports the delivered key count and requires a read', () => {
  assert.deepEqual(compoundResultNotes([{ requiresRead: true, surfaceChangedAfterKey: 2 }]),
    ['sleight: surface changed after key 2; read before more input.']);
  for (const count of [0, -1, '2', NaN]) assert.deepEqual(compoundResultNotes([{ requiresRead: true, surfaceChangedAfterKey: count }]), []);
  assert.deepEqual(compoundResultNotes([{ surfaceChangedAfterKey: 2 }]), []);
});
