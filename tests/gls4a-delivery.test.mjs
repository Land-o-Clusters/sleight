import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const w = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.calculator',
  app: 'Calculator', title: 'Calculator', identityVerified: true };
const tree = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n' +
  Array.from({ length: 100 }, (_, n) => `\t${n + 1} button Row ${n}, ID: row-${n}`).join('\n') +
  '\nThe focused UI element is 5 container ID: CalculatorKeypadView';
const text = value => ({ type: 'text', text: value });
const observe = (state, readId, value = tree, window = w, extra = {}) => state.read({ window, readId, text: value, truncated: false, ...extra });
const display = (state, content, snapshots, options = {}) => {
  const batch = state.prepareDisplay(content.map(text), snapshots, { compact: true, ...options }); batch.commit(); return batch.content;
};
const click = (state, n = 97, readId = 1, window = w) => assertCurrent(state, 'click', { ...window, readId, args: [n] }, 'cell');
// D157 (strip1b): numbers resolve against the newest map, so a forged, partial or truncated display copy no longer
// blocks input. A copy still adds no belief beside the full parent tree.
for (const copy of [tree.split('\n').filter(line => /View|Basic|Mode|menu \(/.test(line)).join('\n'), JSON.stringify(tree).slice(0, 6000)]) {
  for (const reverse of [false, true]) test('GLS4-2 recorded filter or JSON-slice copy adds no belief beside full parent tree, reverse=' + reverse + ', JSON=' + copy.startsWith('"'), () => {
    const state = createMacReadState(), snapshot = observe(state, 1);
    display(state, reverse ? [copy, tree] : [tree, copy], [snapshot]);
    assert.doesNotThrow(() => click(state));
    assert.equal(state.displayContext(w).believed.size, 101);
  });
}

