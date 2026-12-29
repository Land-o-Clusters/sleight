import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackTree } from '../plugins/sleight/lib/repl/cell-contract.mjs';
import { recordSteps } from '../plugins/sleight/lib/replay.mjs';
import { runtimeFixture, worker } from './fixtures/operation-runtime.mjs';

const header = 'Window: "Guide", App: Test.\n0 standard window Guide\n';
const links = Array.from({ length: 450 }, (_, i) => '\t' + (i + 1) + ' link (collapsed) Related article ' + i).join('\n');
const end = '\n\t461 button Next\nsleight: 300 tree lines omitted.';
for (const [label, rows, want] of [
  ['label in a linked cell', ['row (selectable, collapsed)', '\tcell (selectable, collapsed)',
    '\t\tlink (collapsed) Height, Help: Summit, URL: https://example.test/',
    '\t\t\ttext (collapsed) Height', '\tcell (selectable, collapsed)', '\t\ttext (collapsed) 5,895 m'], [453, 456]],
  ['heading and short text', ['heading (collapsed) Region', 'text (collapsed) 北海道'], [451, 452]],
  ['two named cells', ['row', '\tcell County', '\tcell North'], [452, 453]],
  ['two text cells', ['row', '\tcell', '\t\ttext Season', '\tcell', '\t\ttext Spring'], [453, 455]],
]) test('a shortened page keeps the ' + label + ' together ahead of a long list of links', () => {
  const data = rows.map((body, i) => '\t' + body.replace(/^(\t*)/, '$1' + (451 + i) + ' ')).join('\n');
  const cut = fallbackTree(header + links + '\n' + data + end);
  assert.ok(Buffer.byteLength(cut.text) <= 12000);
  assert.match(cut.text, /300 tree lines omitted\.\nsleight: Shortened tree/);
  for (const n of [...want, 461]) assert.ok(cut.text.includes('\n' + n + ' '), 'missing ' + n);
  const shown = [cut.text, ...cut.extra].join('\n');
  assert.deepEqual(cut.numbers, new Set([...shown.matchAll(/^(\d+) /gm)].map(m => +m[1])));
  assert.ok(shown.indexOf('\n' + want[0] + ' ') < shown.indexOf('\n' + want[1] + ' '));
});

const days = Array.from({ length: 500 }, (_, i) =>
  '\t' + (3 + 2 * i) + ' heading Day ' + i + '\n\t' + (4 + 2 * i) + ' text Fri').join('\n');
test('a text row displaced by short pairs still makes a button label ambiguous', worker, async t => {
  const label = 'View shipping details for this address';
  const tree = 'Window: "Shop", App: Safari.\n0 standard window Shop\n\t1 text ' + label + '\n\t2 button ' + label + '\n' + days;
  const f = await runtimeFixture(t, { tree, decisions: '0' });
  const clicked = await f.js('await app.click(2)');
  assert.deepEqual(f.posts, [['click', 2]]);
  const call = (id, code, result) => ({ message: { content: [
    { type: 'tool_use', name: 'mcp__plugin_sleight_computer__js', id, input: { code } },
    { type: 'tool_result', tool_use_id: id, content: result.content },
  ] } });
  const { steps } = recordSteps([call('read', 'await app.getAXState()', f.acquired), call('click', 'await app.click(2)', clicked)]);
  assert.equal(steps[0].args.code, 'await app.click({"line":"button ' + label + '"})');
  const cut = fallbackTree(tree);
  assert.ok(!cut.text.includes('\n1 text '));
  assert.ok(cut.extra.includes('1 text ' + label));
  assert.ok(cut.numbers.has(1));
  assert.match(cut.text, /sleight: Shortened tree/);
  assert.ok(Buffer.byteLength(cut.text) <= 12000);
});

test('overflow matches descriptions across roles but ignores values and unrelated prose', () => {
  const label = 'Delivery options for this address';
  const cut = fallbackTree(header + '\t1 pop up button (disabled) Description: ' + label + ', ID: menu\n' +
    '\t2 button Value: Other options for this address\n' + days + '\n\t1003 text (collapsed) ' + label +
    '\n\t1004 text Other options for this address\n\t1005 text Details about your order');
  assert.deepEqual(cut.extra, ['1003 text (collapsed) ' + label]);
  assert.ok(cut.numbers.has(1003));
  assert.ok(!cut.numbers.has(1004) && !cut.numbers.has(1005));
});

test('an overflow link keeps replay from treating a same-named button as a unique label', worker, async t => {
  const tree = 'Window: "Shop", App: Safari.\n0 standard window Shop\n\t1 heading Delivery\n\t2 text Tomorrow\n\t3 button View shipping details\n' +
    Array.from({ length: 900 }, (_, i) => '\t' + (i + 4) + ' link More').join('\n') + '\n\t904 link View shipping details';
  const f = await runtimeFixture(t, { tree, decisions: '0' });
  const clicked = await f.js('await app.click(3)');
  assert.deepEqual(f.posts, [['click', 3]]);
  const call = (id, code, result) => ({ message: { content: [
    { type: 'tool_use', name: 'mcp__plugin_sleight_computer__js', id, input: { code } },
    { type: 'tool_result', tool_use_id: id, content: result.content },
  ] } });
  const { steps } = recordSteps([call('read', 'await app.getAXState()', f.acquired), call('click', 'await app.click(3)', clicked)]);
  assert.equal(steps[0].args.code, 'await app.click({"line":"button View shipping details"})');
  const cut = fallbackTree(tree);
  assert.ok(cut.extra.includes('904 link View shipping details'));
  assert.equal(cut.numbers.size, 905);
  assert.ok(Buffer.byteLength(cut.text) <= 12000);
});

test('a pair that does not fit still lists its link and number in overflow', () => {
  const tree = header + '\t1 row\n\t\t2 cell\n\t\t\t3 link Height\n\t\t4 cell\n\t\t\t5 text (collapsed) Value: 50 m\n' +
    '\t6 row\n\t\t7 cell\n\t\t\t8 link Length\n\t\t9 cell\n\t\t\t10 text 90 m\n' +
    // Exhaust the budget with rows shorter than either link, so neither fits the remaining space.
    Array.from({ length: 1000 }, (_, i) => '\t' + (i + 11) + ' button A').join('\n');
  const cut = fallbackTree(tree);
  assert.match(cut.text, /5 text \(collapsed\) Value: 50 m/);
  for (const line of ['3 link Height', '8 link Length']) {
    assert.ok(!cut.text.includes('\n' + line + '\n'));
    assert.ok(cut.extra.includes(line), line);
    assert.ok(cut.numbers.has(parseInt(line, 10)));
  }
  assert.ok(!cut.numbers.has(10));
});
