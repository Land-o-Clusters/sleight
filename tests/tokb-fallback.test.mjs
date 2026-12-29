import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { keyedFixture as fixture } from './fixtures/gls2-runtime.mjs';
import { assertMenuTree } from './fixtures/menu-tree.mjs';
import { fallbackTree } from '../plugins/sleight/lib/repl/cell-contract.mjs';
import { keyedFixture as runtimeFixture, worker } from './fixtures/operation-runtime.mjs';

const header = 'Window: "Shop", App: Safari.\n0 standard window Shop\n';
const tree = header + Array.from({ length: 200 }, (_, i) => '\t' + (i + 1) + ' text ' + '猫'.repeat(32)).join('\n') +
  '\n\t201 button Next\n\t202 text field (focused, settable) Name, Value: Ann\nThe focused UI element is 202 text field';

test('a menu-heavy observation keeps every row and yields a current value diff after a timeout', worker, async t => {
  const seven = readFileSync(new URL('./fixtures/glc2-calculator-after-seven.txt', import.meta.url), 'utf8');
  const stale = seven.replace('Edit field, Value: 7', 'Edit field, Value: STALE');
  const zero = seven.replace('StandardInputView;value:7', 'StandardInputView;value:0')
    .replace('Edit field, Value: 7', 'Edit field, Value: 0');
  const f = await fixture(t, { initial: seven, afterClick: () => seven });
  assert.equal((await f.js('let app = await cua.getApp("Calculator");')).isError, false);
  f.change(stale);
  const start = f.calls.length;
  const timeout = await f.js('await app.getAXState(); await new Promise(()=>{});', 150);
  assert.ok(f.calls.slice(start).some(call => call.method === 'getAXState'), 'the timed-out cell read STALE');
  const text = result => result.content.map(item => item.text).join('\n');
  assert.match(text(timeout), /REPL_TIMEOUT/);
  assert.doesNotMatch(text(timeout), /Window:|STALE/);
  f.change(zero);
  const next = await f.js('let app = await cua.getApp("Calculator"); await app.getAXState(); void 0;');
  assert.equal(next.isError, false, text(next));
  assert.doesNotMatch(text(next), /STALE/);
  const bytes = assertMenuTree(next, zero);
  const action = await f.js('await app.click(12);');
  assert.equal(action.isError, false, text(action));
  assert.doesNotMatch(text(action), /STALE|\\n0 standard window/);
  assert.match(text(action), /^- .*Edit field, Value: 0$/m);
  assert.match(text(action), /^\+ .*Edit field, Value: 7$/m);
  assert.equal((text(action).match(/Window: /g) ?? []).length, 1);
  const diff = Buffer.byteLength(JSON.stringify(action.content));
  assert.ok(diff < 2000);
  assert.equal((await f.js('await app.click(18); void 0;')).isError, false);
  assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args[0]), [12, 18]);
  t.diagnostic('menu tree bytes=' + bytes + ', diff bytes=' + diff);
});

test('a lossy fallback keeps short displayed values even when controls overflow', () => {
  const crowded = header + Array.from({ length: 900 }, (_, i) => '\t' + (i + 1) + ' button Press').join('\n') +
    '\n\t901 text Description: Total, Value: 42';
  const cut = fallbackTree(crowded);
  assert.ok(!cut.complete && cut.extra.length);
  assert.ok(cut.numbers.has(901));
  assert.match([cut.text, ...cut.extra].join('\n'), /^901 text Description: Total, Value: 42$/m);
});

test('literal item labels cannot be mistaken for a menu shorthand', () => {
  const menus = header + Array.from({ length: 300 }, (_, i) =>
    '\t' + (i + 1) + ' menu item (selectable, collapsed) Next').join('\n');
  assert.equal(fallbackTree(menus).complete, true);
  for (const label of ['item', 'disabled item']) {
    const cut = fallbackTree(menus + '\n\t301 ' + label);
    assert.ok(!cut.complete);
    assert.match(cut.text, /Shortened tree/);
    assert.ok([cut.text, ...cut.extra].join('\n').split('\n').includes('301 ' + label));
  }
});

test('a genuinely shortened tree never seeds a full diff', worker, async t => {
  const f = await runtimeFixture(t, { tree, decisions: '0' });
  const repeat = await f.js('await app.getAXState()');
  assert.equal(repeat.isError, false);
  const text = repeat.content.map(item => item.text).join('\n');
  assert.match(text, /Shortened tree/);
  assert.match(text, /201 button Next/);
  assert.doesNotMatch(text, /no change since|lines changed since/);
});

test('fallback caps on UTF-8 bytes, keeps whole rows and preserves adjacent notices', () => {
  const exact = header.padEnd(12000, 'a');
  assert.equal(fallbackTree(exact), undefined);
  assert.equal(fallbackTree('prose\n' + tree), undefined);
  const notice = 'sleight: guard requires a new read.';
  const cut = fallbackTree(tree + '\n' + notice);
  assert.ok(Buffer.byteLength(cut.text) <= 12000);
  assert.ok(cut.text.includes('\n' + notice + '\n'));
  assert.ok(cut.text.includes('The focused UI element is 202 text field'));
  assert.ok(!cut.text.includes('�'));
  assert.ok(!cut.numbers.has(200) && cut.numbers.has(201) && cut.numbers.has(202));
  assert.deepEqual(cut.extra, []);
  const document = fallbackTree(header + '\t1 text entry area (settable) Body, Value: ' + '猫'.repeat(6000));
  assert.match(document.text, /1 text entry area \(settable\) Body, Value: \[shortened\]/);
  assert.deepEqual(document.extra, []);
});

test('a fallback shows the final control and the advertised read returns more', worker, async t => {
  const f = await runtimeFixture(t, { tree, decisions: '0' });
  const shown = f.acquired.content.find(item => item.text?.startsWith('Window: ')).text;
  assert.ok(Buffer.byteLength(shown) <= 12000);
  assert.match(shown, /201 button Next/);
  assert.match(shown, /app\.getAXState\(\{disableDiffing:true\}\)/);
  await f.js('await app.click(201)');
  assert.deepEqual(f.posts, [['click', 201]]);
  const full = await f.js('await app.getAXState({disableDiffing:true})');
  assert.ok(full.content.some(item => item.text === tree));
});

test('waitFor caps a default fallback after a decision', worker, async t => {
  const f = await runtimeFixture(t, { tree });
  const result = await f.js('await app.waitFor({text:"Next"})');
  assert.equal(result.isError, false);
  const shown = result.content.find(item => item.text?.startsWith('Window: '))?.text;
  assert.ok(shown, JSON.stringify(result.content).slice(0, 500));
  assert.ok(Buffer.byteLength(shown) <= 12000);
  assert.match(shown, /201 button Next/);
  assert.match(shown, /Shortened tree/);
});
