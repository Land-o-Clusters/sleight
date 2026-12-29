import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTree } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { safariLandingText } from '../plugins/sleight/lib/mac-driver/navigation-reply.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { decisions, keyedFixture as runtimeFixture, target, worker } from './fixtures/operation-runtime.mjs';
import smoke from './fixtures/gsfo1-safari-smoke-red.json' with { type: 'json' };
import shipping from './fixtures/gdec-safari-shipping.json' with { type: 'json' };

const shop = smoke.landed.join('\n');
const rates = shipping.rates.join('\n');
const facts = text => safariLandingText(parseTree(text));

test('an explicit read after open shows the current link and focus', worker, async t => {
  const f = await runtimeFixture(t, { create(options) {
    const respond = options.driver.respond.bind(options.driver);
    options.driver.respond = async (...args) => {
      const reply = await respond(...args);
      if (args[0] === 'getAXState' && reply.text.includes('URL: ' + target)) {
        reply.text = reply.text.replace('6 link Next\n\t\t\t\t7 text Omitted', [
          '6 link Shipping rates', '\t\t\t\t\t7 text Shipping rates',
          '\t\t\t\t8 container Value: red · $16.00', '\t\t\t\t\t9 link Ember mug', '\t\t\t\t\t10 text red · $16.00',
        ].join('\n'));
      }
      return reply;
    };
    return createOwnRuntime(options);
  } });
  const result = await f.open('await app.getAXState();');
  const pages = decisions(result).filter(row => row.op === 'getAXState');
  assert.deepEqual(pages.map(row => [row.status, row.state?.url]), [['done', target]]);
  assert.ok(pages[0].state.text.includes('text Shipping rates'));
  assert.ok(pages[0].state.text.includes('text red · $16.00'));
  assert.ok(pages[0].state.text.includes('The focused UI element is 2 text field'));
  assert.deepEqual(pages[0].choices.filter(c => c.label === 'Shipping rates').map(c => c.n), [6]);
  const full = await f.js('await app.getAXState({ disableDiffing: true });');
  // The new child of Shipping rates replaces the unrelated Omitted row at 7.
  assert.ok(full.content.some(item => item.text?.includes('8 text Shipping rates')));
});

test('the first page pairs each product with its own detail and keeps the shipping link', () => {
  const page = facts(shop);
  assert.deepEqual(page.slice(0, 6), ['Tidewell Demo Shop', 'Shop', 'Cart', 'Sign in', 'Mugs', 'Shipping rates']);
  assert.equal(page.length, 18);
  assert.deepEqual(page.slice(8, 11), ['Lagoon mug | blue · $22.00', 'Ember mug | red · $16.00', 'Moss mug | green · $15.00']);
  assert.deepEqual(facts(shop.replaceAll('Ember mug', 'Moss mug').replaceAll('red · $16.00', 'amber · $31.50')).slice(9, 11),
    ['Moss mug | amber · $31.50', 'Moss mug | green · $15.00']);
});

test('the link landing keeps each table row intact and omits the background tab', () => {
  assert.deepEqual(facts(rates), [
    'Tidewell Demo Shop', 'Shop', 'Cart', 'Sign in', 'Shipping rates',
    'Option | Time | Price', 'Standard | 5 to 7 days | $4.95', 'Express | 1 to 2 days | $12.40',
    'Overnight | next day | $24.00',
  ]);
  assert.equal(facts(rates.replace('$12.40', '$8.00'))[7], 'Express | 1 to 2 days | $8.00');
});

test('richer pages and conflicting structure keep the ordinary display', () => {
  for (const text of [
    rates.replace('40 text (collapsed) $12.40', '40 button (collapsed) See details'),
    rates.replace('34 row (selectable, collapsed)', '34 row (selected, collapsed)'),
    rates.replace('40 text (collapsed) $12.40', '40 text (collapsed) $12.40\n\t\t\t\t\t\t\t\t\t\t\t41 text plus tax'),
    shop.replace('Value: red · $16.00', 'Value: amber · $31.50'),
    shop.replace('IsPageLoaded=true', 'IsPageLoaded=false'),
    shop.replace('App: Safari.', 'App: Firefox.'),
    shop + '\n\t111 web area Other, URL: https://example.test/',
    shop + '\n\t111 sheet Confirmation',
  ]) assert.equal(facts(text), undefined);
});

test('Safari chrome with a prompt or protected field keeps the ordinary display', () => {
  for (const role of ['popover', 'floating window', 'menu', 'secure text field', 'alert', 'dialog']) {
    assert.equal(facts(shop + '\n\t111 ' + role + ' Permission required'), undefined, role);
  }
});

test('a landing never drops a page action or a heading value that is not a level', () => {
  for (const detail of ['Value: Allow access?', 'Value: 1, Secondary Actions: Show options']) {
    assert.equal(facts(shop.replace('Mugs, Value: 1', 'Mugs, ' + detail)), undefined, detail);
  }
});
