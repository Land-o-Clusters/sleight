import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeFixture, worker } from './fixtures/operation-runtime.mjs';

test('only an inert leaf repeating its own link folds in the displayed decision', worker, async t => {
  const rows = ['Window: "Shop", App: Safari.', '0 standard window Shop', '\t1 web area Description: Shop, URL: https://example.test/'];
  const pairs = [
    ['(collapsed) Lake', '(collapsed) Lake'], ['Sea', 'Sea'],
    ['Beach', '(selected) Beach'], ['Road', 'Road, Value: 17'], ['Route', 'Route 4'],
    ['Hill', 'Hill, ID: a'], ['Park', 'Park, Description: West'], ['Port', 'Port', 'sibling'],
    ['Field', 'Field', 'branch'], ['River', '(collapsed) River'], ['Night', '(focused) Night'],
  ];
  for (const [link, text, kind] of pairs) {
    rows.push('\t\t' + (rows.length - 1) + ' link ' + link + ', URL: https://example.test/' + rows.length);
    rows.push((kind === 'sibling' ? '\t\t' : '\t\t\t') + (rows.length - 1) + ' text ' + text);
    if (kind === 'branch') rows.push('\t\t\t\t' + (rows.length - 1) + ' text Child');
  }
  const tree = rows.join('\n');
  const f = await runtimeFixture(t, { tree });
  const wire = f.acquired.content.find(item => item.text?.startsWith('{"v":1,')).text;
  const facts = JSON.parse(wire).state.text;
  assert.ok(facts.some(line => line.startsWith('2 click link: Lake\t(collapsed) https://example.test/')));
  assert.ok(facts.some(line => line.startsWith('4 click link: Sea\t')));
  assert.ok(!facts.includes('text (collapsed) Lake') && !facts.includes('text Sea'));
  for (const [, text] of pairs.slice(2)) assert.ok(facts.includes('text ' + text), text);
  assert.ok(facts.includes('text Child'));
  assert.match(wire, /repeated link text/i);
  const full = await f.js('await app.getAXState({disableDiffing:true})');
  assert.ok(full.content.some(item => item.text === tree));
  await f.js('await app.click(4)');
  assert.deepEqual(f.posts, [['click', 4]]);
});

test('a bare link borrowing a label keeps the text under the right account heading', worker, async t => {
  const label = 'Download the monthly activity report';
  const tree = ['Window: "Shop", App: Safari.', '0 standard window Shop', '\t1 web area Description: Shop, URL: https://example.test/',
    '\t\t2 heading Account A', '\t\t3 link', '\t\t\t4 text ' + label, '\t\t5 heading Account B'].join('\n');
  const f = await runtimeFixture(t, { tree });
  const decision = JSON.parse(f.acquired.content.find(item => item.text?.startsWith('{"v":1,')).text);
  assert.ok(decision.choices.includes('3 click link: ' + label));
  const facts = decision.state.text, at = facts.indexOf('heading Account A');
  assert.ok(at >= 0);
  assert.deepEqual(facts.slice(at, at + 3), ['heading Account A', 'text ' + label, 'heading Account B']);
  assert.doesNotMatch(facts.join('\n'), /repeated link text/i);
});
