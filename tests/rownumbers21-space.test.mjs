import assert from 'node:assert/strict';
import test from 'node:test';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { PublicRow, NativeIndex, NativeTree } from '../plugins/sleight/lib/mac-driver/row-space.mjs';
import { fixture } from './fixtures/runtime-helper-inspection.mjs';
import { addresses } from './fixtures/row-addresses.mjs';

test('drag, scroll, secondary and selector targets share one checked read without modifying input', () => {
  const reads = createMacReadState(), window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
    app: 'Editor', title: 'Draft', identityVerified: true };
  for (const readId of [1,2]) {
    const ids = readId === 1 ? [0,1,2] : [0,2,1];
    const text = 'Window: "Draft", App: Editor.\n0 standard window Draft\n' +
      ids.slice(1).map((id,i) => '\t' + (i+1) + ' button ' + (id === 1 ? 'Alpha' : 'Beta')).join('\n');
    const snapshot = reads.read({ window, readId, text, truncated: false, ...addresses(text, ids) });
    reads.endCell([{ type: 'text', text: snapshot.text }], [snapshot]);
  }
  for (const [method, args, wire] of [['drag',[1,2],[2,1]], ['scroll',[1,'down'],[2,'down']],
    ['performSecondaryAction',[1,'Show'],[2,'Show']], ['click',[{ label: 'Alpha' }],[2]]]) {
    const params = Object.freeze({ ...window, args: Object.freeze(args) });
    const result = reads.resolveAction(method, params);
    const { nativeTree, targets, publicLabel } = result;
    assert.ok(nativeTree instanceof NativeTree);
    assert.equal(result.readId, 2);
    assert.deepEqual(result.nativeArgs, wire);
    const { publicRow, nativeIndex } = targets[0];
    for (const obj of [result, nativeTree, targets, targets[0], publicRow, nativeIndex, result.nativeArgs])
      assert.ok(Object.isFrozen(obj));
    assert.equal(PublicRow.number(publicRow), 1);
    assert.equal(NativeIndex.number(nativeIndex), 2);
    assert.equal(nativeTree.get(nativeIndex).body, 'button Alpha');
    assert.ok(publicLabel(nativeIndex).equals(publicRow));
    for (const wrong of [() => publicRow.equals(nativeIndex), () => nativeIndex.equals(publicRow),
      () => +publicRow, () => wire[nativeIndex], () => nativeTree.get(publicRow),
      () => publicLabel(publicRow), () => publicLabel(2), () => NativeIndex.number(publicRow), () => PublicRow.number(nativeIndex)])
      assert.throws(wrong, TypeError);
  }
});

test('payment policy rejects crossed row kinds before looking up a control', async t => {
  const h = await fixture(t);
  const window = h.snapshots[0].window, reads = createMacReadState();
  const page = rows => 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n' +
    rows.map((label,i) => '\t' + (i+1) + ' button ' + label).join('\n');
  const first = page(['Cancel','Pay']), text = page(['Pay','Cancel']);
  const shown = reads.read({ window, readId: 1, text: first, truncated: false, ...addresses(first) });
  reads.endCell([{ type: 'text', text: first }], [shown]);
  reads.read({ window, readId: 2, text, truncated: false, ...addresses(text, [0,2,1]) });
  const resolved = reads.resolveAction('click', { ...window, args: [1] });
  const [row] = resolved.targets;
  assert.deepEqual(resolved.nativeArgs, [2]);
  const action = { window, readId: 2, text, before: text, method: 'click', cell: h.context().cell,
    args: resolved.nativeArgs, resolved, complete: true, inspectOnly: true };
  const policy = changes => h.runtimePolicy.beforeAction({ ...action, ...changes });
  await policy({});
  await assert.rejects(policy({ resolved: { ...resolved,
    targets: [{ ...row, publicRow: row.nativeIndex, nativeIndex: row.publicRow }] } }), TypeError);
  await assert.rejects(policy({ args: [1], numbered: 2 }), TypeError);
});
