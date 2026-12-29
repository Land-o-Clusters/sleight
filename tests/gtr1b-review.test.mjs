import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';

// Rows and hierarchy: gfx2-live/as3-firefox-survey-p09-G-r1/transcript.jsonl:39.
// Truncation markers and the Pay label below are explicit fault injections.
const tree = readFileSync(new URL('./fixtures/gtr1-firefox-survey-p09.txt', import.meta.url), 'utf8');
const window = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'org.mozilla.firefox',
  app: 'Firefox', title: 'Customer survey · Tidewell', identityVerified: true };
const parts = ['bind', 'window', 'menu', 'digest', 'keyboard'];
const receipt = reason => ({ axCalls: 0, axMs: 0, otherCalls: 0,
  ...Object.fromEntries(parts.flatMap(p => [[p + 'Calls', 0], [p + 'Ms', 0]])),
  truncationReason: reason, truncationCounts: { [reason]: 1 } });
const cut = (reason, rows = []) => ({ truncated: true, receipt: receipt(reason),
  incompleteSubtrees: [{ reason, count: 1, rows }] });
const observe = (state, id, text = tree, shape = {}) => state.read({ window, readId: id, text, ...shape });
const params = (id, number = 44) => ({ ...window, readId: id, args: [number] });
const deliver = (state, snapshot, mode) => {
  const content = [{ type: 'text', text: snapshot.text }];
  if (mode === 'cell') state.returnToCell(snapshot, 'cell');
  else if (mode === 'endCell') state.endCell(content, [snapshot]);
  else state.prepareDisplay(content, [snapshot], { compact: true }).commit();
};

function payScenario(factory) {
  for (const mode of ['cell', 'endCell', 'display']) {
    const state = factory(), payment = tree.replace('button Send feedback', 'button Pay $50');
    const row = Number(/^\t*(\d+) button Pay \$50/m.exec(payment)[1]);
    const first = observe(state, 1, payment, cut('unreadable-node'));
    deliver(state, first, mode);
    observe(state, 2, payment);
    assertCurrent(state, 'click', params(2, row), mode === 'cell' ? 'cell' : undefined);
    const guard = enginePayment('click', [row], payment, { setting: 'requested' });
    assert.ok(guard && !guard.allowed, 'Pay still requires confirmation');
    assert.equal(state.displayContext(window).F, undefined, 'subtree read cannot establish full delivery');
  }
}
test('GTR1B a truncated display does not authorize Pay $50', () => payScenario(createMacReadState));
