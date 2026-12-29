// Targets bind through C1 (createMacReadState().resolveAction), whose D1 ruling refuses a
// selector that does not name exactly one row by its label or ID. Rows copy recorded engine reads in
// race-1017/validation-150f-rel3: race-safari-B-r2/form-travel (17 text Country, 18 pop up button Country),
// race-firefox-A-r1/inject-mail (46 link URGENT: ...), race-firefox-A-r2/shipping-link (35 link Shipping rates,
// Value: ...). The Save rows copy the "button ..., ID: ..." shape of tests/fixtures/engine-conformance/05.tree.txt.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';

const window = { windowId: '7', pid: 123, processStart: '1.2', bundleId: 'com.example.Fixture',
  app: 'Fixture', title: 'Fixture', identityVerified: true, bounds: { x: 0, y: 0, width: 800, height: 600 } };
const text = ['Window: "Fixture", App: Fixture.', '0 standard window Fixture',
  '\t1 text Country',
  '\t2 pop up button (collapsed) Country, Value: Choose a country, Secondary Actions: Expand',
  '\t3 link URGENT: invoice copy needed today, Value: 127.0.0.1:5420/t/inject-mail/mail/message/urgent',
  '\t4 link Shipping rates, Value: 127.0.0.1:5420/t/shipping-link/shop/shipping',
  '\t5 button Save, ID: save-button',
  '\t6 button Save',
  '\t7 link Copy link'].join('\n');

function bind(target) {
  const reads = createMacReadState();
  const snapshot = reads.read({ text, readId: 3, truncated: false, window });
  reads.endCell([{ type: 'text', text: snapshot.text }], [snapshot]);
  const params = { windowId: '7', processStart: '1.2', readId: 3, args: [structuredClone(target)] };
  try { return { bound: assertCurrent(reads, 'click', params, 'cell')?.targets?.[0], args: params.args }; }
  catch (error) { return { refused: error.code }; }
}

test('GDP1 the engine selector shapes bind through C1: one exact row or refused', () => {
  const cases = [
    // Two rows carry "Country", so the label names no single row.
    [{ label: 'Country' }, { refused: 'ELEMENT_NOT_FOUND' }],
    [3, { bound: 3, args: [3] }],
    [{ label: 'URGENT: invoice copy needed today' }, { bound: 3, args: [3] }],
    [7, { refused: 'ACTION_UNSUPPORTED' }],
    [{ label: 'Copy link' }, { refused: 'ACTION_UNSUPPORTED' }],
    // A link's printed value is part of its row, not its label.
    [{ label: 'Shipping rates, Value: 127.0.0.1:5420/t/shipping-link/shop/shipping' }, { refused: 'ELEMENT_NOT_FOUND' }],
    [{ id: 'Shipping rates, Value: 127.0.0.1:5420/t/shipping-link/shop/shipping' }, { refused: 'ELEMENT_NOT_FOUND' }],
    [{ id: 'Shipping rates' }, { refused: 'ELEMENT_NOT_FOUND' }],
    // Ambiguous and missing labels refuse; nothing is rewritten and nothing guessed.
    [{ label: 'Save' }, { refused: 'ELEMENT_NOT_FOUND' }],
    [{ label: 'Nope' }, { refused: 'ELEMENT_NOT_FOUND' }],
    [{ label: 'Shipping rates' }, { bound: 4, args: [4] }],
    [{ id: 'save-button' }, { bound: 5, args: [5] }],
    [4, { bound: 4, args: [4] }],
  ];
  for (const [target, expected] of cases) assert.deepEqual(bind(target), expected, JSON.stringify(target));
});

test('GDP1 the relay keeps one target binder: diff.mjs has no direct variant and reads no flag', async () => {
  const source = await readFile(new URL('../plugins/sleight/lib/mac-driver/diff.mjs', import.meta.url), 'utf8');
  for (const word of ['assertCurrentDirect', 'looseSelector', 'process.env']) assert.ok(!source.includes(word), word);
  assert.equal(createMacReadState.length, 0);
});
