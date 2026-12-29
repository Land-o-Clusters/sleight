import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeReadSubtrees, NATIVE_READ_RECEIPT_PARTS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

test('GBR3 owner decision 3 condition is unmet: subtree receipt may exclude the focused row', () => {
  const receipt = { axCalls: 0, axMs: 0, otherCalls: 0, truncationReason: 'unreadable-node', truncationCounts: { 'unreadable-node': 1 } };
  for (const part of NATIVE_READ_RECEIPT_PARTS) { receipt[part + 'Calls'] = 0; receipt[part + 'Ms'] = 0; }
  const read = { truncated: true, receipt, incompleteSubtrees: [{ reason: 'unreadable-node', count: 1, rows: [7] }],
    text: 'Window: "", App: Fixture.\n0 standard window\n\t7 text field\nThe focused UI element is 7 text field' };
  // This is exactly what mac-safety currently calls subtreeComplete. It is a
  // numbering receipt, with no focus-chain or focus-container proof.
  assert.deepEqual(nativeReadSubtrees(read), [7]);
  assert.equal(Object.hasOwn(receipt, 'focusChainComplete'), false);
  assert.equal(Object.hasOwn(receipt, 'focusContainerComplete'), false);
});
