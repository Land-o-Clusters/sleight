import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import recorded from './fixtures/gown1-firefox-handoff.json' with { type: 'json' };

const text = recorded.tree.join('\n');
const flipped = text.replace(recorded.old, recorded.new);
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'org.mozilla.firefox',
  app: 'Firefox', title: 'Cart · Tidewell Demo Shop', identityVerified: true, windowSubrole: 'AXStandardWindow',
  bounds: { x: 0, y: 0, width: 800, height: 600 } };
const checkout = 61;
// The helper's census of the app's AX windows, sent with every read (gsafe26 T2).
const census = { count: 1, windows: ['AXWindow/AXStandardWindow/modeless'] };

function click(after, observed = window, { method = 'click', bundleId = window.bundleId, before = text, target = checkout } = {}) {
  const state = createMacReadState();
  const first = state.read({ window: { ...window, bundleId }, readId: 1, text: before, truncated: false, appWindows: census, attributeFaults: 0, walkStrict: true, helperIncarnation: 'h1', rootGeneration: 0 });
  state.endCell([{ type: 'text', text: before }], [first]);
  state.read({ window: { ...observed, bundleId }, readId: 2, text: after, truncated: false, appWindows: census, attributeFaults: 0, walkStrict: true, helperIncarnation: 'h1', rootGeneration: 0 });
  return assertCurrent(state, method, { windowId: '101', processStart: '100.25', readId: 2, args: [target] }, 1);
}

test('recorded Firefox handoff accepts the lone disabled-state flip on toolbar Reload', () => {
  assert.deepEqual(click(flipped).targets, [checkout]);
});

for (const name of ['Back', 'Forward', 'Reload', 'Stop']) test(`D31 ignores only the disabled flag for toolbar ${name}`, () => {
  const before = text.replace(recorded.old, recorded.old.replace('Reload', name));
  const after = before.replace('14 button (disabled)', '14 button');
  assert.deepEqual(click(after, window, { before }).targets, [checkout]);
  assert.deepEqual(click(before, window, { before: after }).targets, [checkout]);
});

test('D31 accepts a disabled flip duplicated in the summary of the same focused toolbar button', () => {
  const focus = 'The focused UI element is ';
  const disabled = recorded.old.trimStart().replace('(disabled)', '(disabled, focused)');
  const enabled = recorded.new.trimStart().replace('button ', 'button (focused) ');
  const before = text.replace(recorded.old.trimStart(), disabled)
    .replace(/^The focused UI element is .*$/m, focus + disabled);
  const after = before.replaceAll(disabled, enabled);
  assert.deepEqual(click(after, window, { before }).targets, [checkout]);
});
