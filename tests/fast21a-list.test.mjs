import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { keyedRead } from './fixtures/row-addresses.mjs';
import { fixture, text, RUNTIME } from './fixtures/grf1-runtime.mjs';
import { createReadCompactor } from '../plugins/sleight/lib/compact-reads.mjs';
import { nativeListPicker } from '../plugins/sleight/lib/repl/helper-runtime.mjs';

// AB20 cc-list-safari G r1 #1 and full #2. Same rows and numbers, without chrome.
const collection = `Window: "Held-out list df88480f", App: Safari.
0 standard window Held-out list df88480f
${Array.from({ length: 13 }, (_, i) => '\t' + (i + 1) + ' container').join('\n')}
	14 container (collapsed)
		15 text (collapsed) 640 collections sorted by name.
	16 list (collapsed) Collection, Description: Collection
		17 text (collapsed) Alder Archive COL-0001, Description: Alder Archive COL-0001
		18 text (collapsed) Alder Atrium COL-0002, Description: Alder Atrium COL-0002
		19 text (collapsed) Alder Bay COL-0003, Description: Alder Bay COL-0003
		20 text (collapsed) Alder Court COL-0004, Description: Alder Court COL-0004
		21 text (collapsed) Alder Depot COL-0005, Description: Alder Depot COL-0005
		22 text (collapsed) Alder Field COL-0006, Description: Alder Field COL-0006
		23 text (collapsed) Alder Garden COL-0007, Description: Alder Garden COL-0007
		24 text (collapsed) Alder Grove COL-0008, Description: Alder Grove COL-0008
		25 text (collapsed) Alder Hall COL-0009, Description: Alder Hall COL-0009
	26 container (collapsed)
		27 text (collapsed) No collection selected
	28 button (disabled, collapsed) Save collection`;
test('first sight gives the exact-row call once, without a scroll', { skip: replWorkerSkip }, async t => {
  RUNTIME.decisions = '1';
  t.after(() => { delete RUNTIME.decisions; });
  const f = await fixture(t, { app: 'Safari', title: 'Held-out list df88480f', bundleId: 'com.apple.Safari',
    treeText: collection.replace('16 list', '16 group'), act() { assert.fail('no input'); },
    onRead: r => keyedRead(r.readId === 1 ? r : { ...r, text: collection }) });
  const first = text(await f.js('const state = await app.getAXState(); state;'));
  t.diagnostic(first.split('\n').filter(l => l.includes('pickFromList')).join('\n') || 'no hint');
  assert.match(first, /app\.pickFromList\(16, "<whole row text>"\)/);
  assert.match(first, /offscreen/i);
  assert.match(first, /"state":/);
  assert.doesNotMatch(text(await f.js('await app.getAXState()')), /pickFromList/);
});
test('the acquisition alone names its handle, only on a plain sorted band', () => {
  const note = (tree, code = 'let catalog = await cua.getApp("Safari");') =>
    createReadCompactor().process([{ type: 'text', text: tree }], { code, acquisition: true })
      .some(item => item.text.includes('catalog.pickFromList(16,'));
  assert.ok(note(collection));
  for (const other of [collection.replace('Alder Archive', 'Zebra'), collection.replace('19 text', '19 button'),
    collection.replace('19 text', '19 text field'), collection.replace('19 text', '\t19 text')])
    assert.equal(note(other), false);
  assert.equal(note(collection, 'await catalog.pickFromList(16, "Alder Field COL-0006"); await catalog.getAXState()'), false);
});
const hints = (tree, code, c = createReadCompactor()) => c.process([{ type: 'text', text: tree }], { code })
  .filter(item => item.text.includes('pickFromList'));
test('two handles cannot lend the first handle to the last read', () => {
  for (const code of ['await a.getAXState(); await b.getAXState();',
    'let a = await cua.getApp("Browser"); await b.getAXState();', 'await a.click(1); await b.getAXState();'])
    assert.deepEqual(hints(collection, code), []);
});
for (const code of [
  'const show = app => app.getAXState(); await show(b)',
  'async function show() { await app.getAXState() } await show()',
  '{ const app = b; await app.getAXState(); }',
  'await app.getAXState(); app = b;',
  'app = b; await app.getAXState();',
  'await app.getAXState(); [app] = [b];',
  'let app = await cua.getApp("Browser"); app = b;',
]) test('skip an indirect or rebound receiver: ' + code, () => {
  assert.deepEqual(hints(collection, code), []);
  assert.equal(hints(collection, 'let app = await cua.getApp("Browser"); await app.run([{open:"https://example.test"}]); const s = await app.getAXState(); s;').length, 1);
});
test('only hint when more sorted rows are advertised than shown', () => {
  for (const status of ['9 collections sorted by name.', '640 collections', 'Directory'])
    assert.deepEqual(hints(collection.replace('640 collections sorted by name.', status), 'await a.getAXState()'), []);
  const short = 'Window: "Short", App: Browser.\n0 standard window Short\n\t1 list L\n\t\t2 text A\n\t\t3 text B\n\t\t4 text C';
  assert.deepEqual(hints(short, 'await a.getAXState()'), []);
});
test('stable window and list IDs keep a renamed list from repeating the hint', () => {
  const tree = collection.replace('df88480f\n', 'df88480f, ID: win\n').replace('Description: Collection', 'Description: Collection, ID: items');
  const c = createReadCompactor();
  assert.equal(hints(tree, 'await app.getAXState()', c).length, 1);
  assert.deepEqual(hints(tree.replaceAll('df88480f', 'updated').replace('Collection,', 'Collections,'), 'await app.getAXState()', c), []);
});
test('AB20 r3 #5 reports the final selection without assuming the first click only focused', async t => {
  const recorded = {"found":true,"clicked":true,"label":"Juniper Library COL-0433","reads":11,"keys":25,"focusClick":"text (collapsed) Dawn House COL-0230, Description: Dawn House COL-0230"};
  const pick = nativeListPicker({ app: {}, run: (_, fn) => fn(), current() {}, lock: () => () => {},
    text: () => '', clicked() {}, kit: { elements: () => new Map(), parse() {}, listPicker: () => async () => recorded } });
  const result = await pick(16, recorded.label);
  const shown = JSON.stringify(result);
  t.diagnostic(shown);
  assert.match(shown, /"selected":"Juniper Library COL-0433"/);
  assert.doesNotMatch(shown, /focus only|firstClick/);
  assert.equal(JSON.parse(shown).focusClick, recorded.focusClick);
  assert.equal(result.clicked, true);
  assert.match(result.focusClick, /Dawn House/);
});
