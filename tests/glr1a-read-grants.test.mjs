import { assertCurrent } from './fixtures/legacy-read.mjs';
import { addresses } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';

// Row text: gint11c-fresh-e5/safari-haiku-wikipedia-G-r1/transcript.jsonl,
// longest delivered Safari tree. Identity envelope uses the existing driver protocol.
const tree = readFileSync(new URL('./fixtures/glr1a-safari-tree.txt', import.meta.url), 'utf8');
const title = /^Window: "(.*)", App:/.exec(tree)[1];
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.Safari',
  app: 'Safari', title, identityVerified: true };
const text = value => ({ type: 'text', text: value });
const params = (readId, target) => ({ ...window, readId, args: [target] });
const observe = (state, readId, value = tree, truncated = false) => state.read({ window, readId, text: value, truncated });
const prefix = tree.split('\n').slice(0, 16).join('\n') + '\nsleight: 18 tree lines omitted.';
const deliver = (state, snapshot, projected = snapshot.text) => {
  const projections = new Map([[snapshot, projected]]);
  const batch = state.prepareDisplay([text(projected)], [snapshot], { projections });
  batch.commit(); return batch;
};

test('GLR1A capped output does not constrain input to the visible prefix', () => {
  const state = createMacReadState();
  const snapshot = observe(state, 1);
  deliver(state, snapshot, prefix);
  for (const [target, row] of [[5, 5], [32, 32], [{ id: 'SafariHelpMenu' }, 31]]) {
    assert.deepEqual(assertCurrent(state, 'click', params(1, target)).targets, [row]);
  }
});

test('GLR1A recorded travel write keeps its label when Value first appears, then permits field 65', () => {
  // gint11c-fresh-e5/firefox-haiku-form-travel-G-r1/transcript.jsonl.
  // Use its full post-write tree, replacing only row 61 with the earlier
  // recorded row. This isolates the first write from unrelated menu changes.
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/glr1a-travel-write.json', import.meta.url)));
  const before = recorded.tree.replace(recorded.afterRow, recorded.beforeRow);
  const targetWindow = { ...window, app: 'Firefox', bundleId: 'org.mozilla.firefox', title: 'Book a trip · Skyway' };
  const state = createMacReadState();
  const first = state.read({ window: targetWindow, readId: 1, text: before, truncated: false });
  state.endCell([text(before)], [first]);
  assertCurrent(state, 'setValue', { ...targetWindow, readId: 1, args: [61, 'p01'] }, 'form')();
  state.read({ window: targetWindow, readId: 2, text: recorded.tree, truncated: false });
  const next = { ...targetWindow, readId: 2, args: [65, 'Pat Example'] };
  assertCurrent(state, 'setValue', next, 'form');
  assert.equal(next.args[0], 65);
});

test('GLR1A ordinary batch rows use the latest map', () => {
  const header = 'Window: "Draft", App: Editor.\n0 standard window Draft';
  const before = header + '\n\t1 text field (settable) Name\n\t2 text Status: empty\n\t3 text field (settable) Email';
  const after = before.replace('Name', 'Name, Value: Ann').replace('Status: empty', 'Status: 1 field filled');
  const targetWindow = { ...window, title: 'Draft', app: 'Editor' };
  const state = createMacReadState(), first = state.read({ window: targetWindow, text: before, ...addresses(before), readId: 1 });
  state.endCell([text(before)], [first]);
  assertCurrent(state, 'setValue', { ...targetWindow, readId: 1, args: [1, 'Ann'] }, 'batch')();
  state.read({ window: targetWindow, text: after, ...addresses(after), readId: 2 });
  assertCurrent(state, 'setValue', { ...targetWindow, readId: 2, args: [3, 'a@example.test'] }, 'batch');
  state.read({ window: targetWindow, ...addresses(after), text: after.replace('standard window Draft', 'standard window Replacement'), readId: 3 });
  assertCurrent(state, 'setValue', { ...targetWindow, readId: 3, args: [3, 'a@example.test'] }, 'batch');
});

const moduleURL = new URL('../plugins/sleight/lib/mac-driver/diff.mjs', import.meta.url);
const fieldsURL = new URL('../tree-fields.mjs', moduleURL);
const sourceFor = url => readFileSync(url, 'utf8').replace(/(from\s+)(['"])(\.[^'"]+)\2/g,
  (_, from, quote, path) => from + quote + new URL(path, url).href + quote);
const dataURL = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
test('GLR1A2 stateFlag mutation cannot resolve the closed-menu label', async t => {
  const value = tree.replace('button Description: Toggle sidebar, ID: SidebarButton', 'menu item (state unknown until opened, selectable, collapsed) Table…, ID: SidebarButton');
  const scenario = factory => {
    const state = factory(), snapshot = observe(state, 1, value); deliver(state, snapshot);
    assertCurrent(state, 'click', params(1, { label: 'Table…' }));
  };
  scenario(createMacReadState);
  const fields = sourceFor(fieldsURL), source = sourceFor(moduleURL);
  const from = '|state unknown until opened'; assert.equal(fields.split(from).length, 2);
  assert.equal(source.split(fieldsURL.href).length, 2);
  const broken = await import(dataURL(source.replace(fieldsURL.href, dataURL(fields.replace(from, '')))));
  assert.throws(() => scenario(broken.createMacReadState), { code: 'ELEMENT_NOT_FOUND' });
  t.diagnostic('stateFlag: production PASS; broken variant FAIL (detected)');
});
