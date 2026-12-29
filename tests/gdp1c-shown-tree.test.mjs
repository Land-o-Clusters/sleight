import { assertCurrent } from './fixtures/legacy-read.mjs';
import { addresses, printedRow } from './fixtures/row-addresses.mjs';
// GDP1C: where element numbers and label targets bind after silent reads (ones the model was not shown), newer reads
// and turn ends.
// The trees use mac-driver-diff-labels' window shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';

const header = 'Window: "Draft", App: Editor.\n';
const tree = lines => header + lines.map((line, n) => line.replace(/^(\t*)/, `$1${n} `)).join('\n');
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.example.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true };
const snapshot = (readId, text) => ({ window, readId, text, ...addresses(text), truncated: false });
const deliver = (state, read) => state.endCell([{ type: 'text', text: read.text }], [read]);

const A = ['standard window Draft', '\ttext Ready', '\tbutton Buy', '\tbutton Archive', '\ttext Later'];
const shifted = ['standard window Draft', '\ttext Banner', '\ttext Ready', '\tbutton Buy', '\tbutton Archive', '\ttext Later'];
const swapped = ['standard window Draft', '\ttext Ready', '\tbutton Delete', '\tbutton Buy', '\ttext Later'];
const placeOrder = ['standard window Draft', '\ttext Ready', '\tbutton Place order', '\ttext Later'];
const placeOrderShifted = ['standard window Draft', '\ttext Total changed', '\ttext Ready', '\tbutton Place order', '\ttext Later'];
const onlyB = ['standard window Draft', '\ttext Ready', '\tbutton Buy', '\tbutton Archive', '\tbutton Share', '\ttext Later'];

// steps: 'show' delivers a read to the model; 'silent' reads without delivering; 'turn' ends the turn.
const sequences = [
  ['displayed A, silent B with a shifted row', [['show', A], ['silent', shifted]], [2, { label: 'Buy' }, 3]],
  ['displayed A, silent B with a different control at the number', [['show', A], ['silent', swapped]], [2, { label: 'Buy' }]],
  ['displayed A, turn end, silent B with a shifted row', [['show', A], ['turn'], ['silent', shifted]], [2, { label: 'Buy' }, 3]],
  ['displayed A, turn end, silent B unchanged', [['show', A], ['turn'], ['silent', A]], [2, { label: 'Buy' }]],
  ['displayed A, silent B adds a control the model never saw', [['show', A], ['silent', onlyB]], [4, { label: 'Share' }]],
  ['no displayed tree, silent B', [['silent', A]], [2, { label: 'Buy' }]],
  ['displayed Place order, silent B where its tree changed', [['show', placeOrder], ['silent', placeOrderShifted]], [2, { label: 'Place order' }]],
  ['displayed A, displayed B with a shifted row', [['show', A], ['show', shifted]], [3, { label: 'Buy' }]],
];

function verdict(steps, target) {
  const state = createMacReadState();
  let readId = 0, last;
  for (const [kind, lines] of steps) {
    if (kind === 'turn') { state.endTurn(); continue; }
    last = state.read(snapshot(++readId, tree(lines)));
    if (kind === 'show') deliver(state, last);
  }
  const params = { windowId: '101', processStart: '100.25', readId: last.readId, args: [typeof target === 'number' ? printedRow(last.text, target) : structuredClone(target)] };
  try {
    const complete = assertCurrent(state, 'click', params, 'cell');
    // C1 forwards a checked selector unchanged and reports the row it bound in `targets`.
    const to = complete?.targets?.[0];
    return typeof to === 'number' ? 'bound: ' + tree(steps.findLast(([kind]) => kind !== 'turn')[1]).split('\n')[to + 1] : 'unbound';
  } catch (error) {
    if (error.code !== 'ELEMENT_NOT_FOUND') throw error;
    return 'refused';
  }
}

// D157: a number names the row at that number in the newest tree, and a label the one row that carries it there.
function expected(steps, target) {
  const latest = steps.findLast(([kind]) => kind !== 'turn')[1];
  const row = typeof target === 'number' ? target : latest.findIndex(line => line.endsWith('button ' + target.label));
  return 'bound: ' + tree(latest).split('\n')[row + 1];
}
test('GDP1C targets bind on the newest tree, shown or not', () => {
  for (const [name, steps, targets] of sequences) for (const target of targets)
    assert.equal(verdict(steps, target), expected(steps, target), `${name}, target ${JSON.stringify(target)}`);
});
