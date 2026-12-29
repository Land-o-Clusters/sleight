import { assertCurrent } from './fixtures/legacy-read.mjs';
import assert from 'node:assert/strict';
import { parseDecision } from './fixtures/decision-wire.mjs';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { decisionResult } from '../plugins/sleight/lib/repl/cell-contract.mjs';

// trace-85809, first getAXState. DriverTree removes the old settable flag.
const recorded = readFileSync(new URL('./fixtures/gtf15-finder-tree.txt', import.meta.url), 'utf8');
const owner = 'use app.fill on row 96 with the new name';
const current = recorded.replace('99 text field (settable)', '99 text field (file name, ' + owner + ')');
const window = { windowId: '549130', pid: 735, processStart: '1795814162.30710', identityVerified: true,
  title: 'Files-6acaf2db-e6da626707f2f456', bundleId: 'com.apple.finder', app: 'Finder' };
const expected = { n: 96, role: 'row', label: 'alpha.txt', op: 'fill', batch: false };
function display(text, factory = createMacReadState, target = window) {
  const reads = factory(), snapshot = reads.read({ window: target, readId: 2, text, truncated: false });
  const reply = reads.prepareDisplay([{ type: 'text', text }], [snapshot], {
    decision: (_, __, choices) => decisionResult({ op: 'getAXState', state: { read: 2 }, proof: true, choices }),
  });
  const choices = parseDecision(reply.content[0].text).choices.filter(row => row.n === 96 || row.n === 99);
  const click = n => assertCurrent(reads, 'click', { windowId: window.windowId, processStart: window.processStart,
    readId: 2, args: [n] }, 2);
  return { reply, click, choices };
}
test('the filename resolves to the same owner before and after delivery', () => {
  const { reply, click, choices } = display(current);
  assert.deepEqual(choices, [expected]);
  assert.deepEqual(click({ label: 'alpha.txt' }).targets, [96]);
  reply.commit();
  assert.equal(typeof click(96), 'function');
  assert.deepEqual(click(99).targets, [99]);
});
test('the legacy settable Finder field still has its own setter', () => {
  const { choices } = display(recorded);
  assert.deepEqual(choices[0], expected);
  assert.equal(choices[1]?.op, 'setValue');
});
test('a failed display leaves the filename usable', () => {
  const { reply, click } = display(current);
  reply.commit(Error('failed'));
  assert.deepEqual(click({ label: 'alpha.txt' }).targets, [96]);
});
const cases = {
  uncommitted: current.replace('file name,', 'file name uncommitted,'),
  'wrong owner': current.replace('on row 96', 'on row 95'),
  'two owners': current.replace(owner, owner + ', ' + owner.replace('96', '95')),
  'missing hint': current.replace(', ' + owner, ''),
  'missing state': current.replace('file name, ', ''),
  disabled: current.replace('file name,', 'disabled, file name,'),
  'URL drift': current.replace('/alpha.txt, Secondary', '/different.txt, Secondary'),
  'two names': current.replace('101 text Today at 1:58 AM', '101 text field (file name, ' + owner + ') Value: beta.txt, URL: file:///tmp/beta.txt'),
  'secure field': current.replace('99 text field', '99 secure text field'),
  'password field': current.replace(') Value: alpha.txt', ') Password, Value: alpha.txt'),
  'private field': current.replace(') Value: alpha.txt', ') Reference code, Value: alpha.txt'),
};
for (const [name, text] of Object.entries(cases)) test(name, () => {
  assert.notEqual(text, current);
  const { reply, click, choices } = display(text);
  assert.deepEqual(choices, []);
  reply.commit();
  assert.deepEqual(click(96).targets, [96]);
});
// strip4 (D157): the consequential word list no longer withholds a Finder rename; such words were never one of the eight.
test('a name field whose words read as consequential still offers the rename', () => {
  const { choices, click } = display(current.replace(') Value: alpha.txt', ') Place Order, Value: alpha.txt'));
  assert.deepEqual(choices, [expected]);
  assert.deepEqual(click({ label: 'alpha.txt' }).targets, [96]);
});
test('other applications cannot offer a Finder rename', () => {
  assert.deepEqual(display(current, createMacReadState, { ...window, bundleId: 'org.test' }).choices, []);
});
const url = new URL('../plugins/sleight/lib/mac-driver/diff.mjs', import.meta.url);
const load = async source => {
  const text = source.replace(/(from\s+)(['"])(\.[^'"]+)\2/g,
    (_, prefix, quote, path) => prefix + quote + new URL(path, url).href + quote);
  return (await import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))).createMacReadState;
};
const mutations = [
  ['wrong owner', 'owners[0] !== `use app.fill on row ${row.index} with the new name`', 'false'],
  ['two owners', 'owners.length !== 1', 'owners.length < 1'],
  ['uncommitted', "!state.includes('file name') || state.includes('file name uncommitted')", 'false'],
  ['two names', 'if (fields.length !== 1 || !available(fields[0]))', 'if (!fields.length || !available(fields[0]))'],
  ['URL drift', 'if (name && name === shownValue(field.body))', 'if (name)'],
  ['private field', 'if (info.sensitive || info.highRisk || info.secure) return;', ''],
];
for (const [name, from, to] of mutations) test('mutant ' + name, async () => {
  const source = readFileSync(url, 'utf8');
  assert.equal(source.split(from).length, 2, from);
  const factory = await load(source.replace(from, to));
  assert.equal(display(cases[name], factory).choices[0]?.n, 96);
});
