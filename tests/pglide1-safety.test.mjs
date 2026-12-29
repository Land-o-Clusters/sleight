import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';
import { pageSite, pageSiteRefusal, pageRefusal } from '../plugins/sleight/lib/permissions.mjs';
import { siteConsentKey } from '../plugins/sleight/lib/engine-site-consent.mjs';
import { consentSurface } from '../plugins/sleight/lib/consent-wall.mjs';
import { readCode, guardedCode, windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import { formatCases } from './helpers/pglide1-fixtures.mjs';

// Formatter outputs from the recorded race-1017 Firefox checkout, reconstructed
// with recordedFixture, plus named adversarial attribute mutations. See the
// helper for every field's provenance. These are not live Glide browser trees.
const trees = JSON.parse(readFileSync(new URL('./pglide1/trees.json', import.meta.url)));
const payment = { setting: 'requested', message: null, spent: null, allow: null, treeFormat: 'driver-escaped-url-v1' };
const gate = (tree, name = 'click', args = [number(tree, 'button Pay now')], probe = false) => enginePayment(name, args, tree, payment, probe);
function number(tree, body) {
  const row = tree.split('\n').find(line => line.trimStart().replace(/^\d+ /, '').startsWith(body));
  assert.ok(row, body); return Number(/^\s*(\d+) /.exec(row)[1]);
}
const focusCard = tree => tree.replace(/^The focused UI element is .*$/m, '') +
  '\nThe focused UI element is ' + tree.split('\n').find(line => /\d+ text field.*Card number/.test(line))?.trim();

test('PCARD2 formatter fixtures reproduce through DriverTree and the real driver client',
  { skip: process.platform !== 'darwin', timeout: 660000 }, async () => {
    assert.deepEqual(await formatCases(), trees);
  });

test('PCARD2 1: web-area host wins over a different address value', () => {
  assert.equal(gate(trees['other-address'])?.site, '127.0.0.1:5413');
});
for (const kind of ['plain', 'focused', 'selected', 'placeholder', 'combo', 'inside']) {
  test(`PCARD2 2-4: missing web URL stays unknown with ${kind} address field`, () => {
    const result = gate(trees[`missing-${kind}`]);
    assert.equal(result?.why, 'nocopy'); assert.equal(result.site, '');
    assert.doesNotMatch(JSON.stringify({ site: result.site, shown: result.shown, control: result.control }), /shop\.example/);
  });
}
test('PCARD2 5: address never proves a site, and changing it expires consent', () => {
  assert.deepEqual(pageSite(trees['missing-plain'], windowFromText(trees['missing-plain'])), { unproven: true });
  const window = windowFromText(trees.base);
  assert.notEqual(siteConsentKey(window, trees.base), siteConsentKey(window, trees['other-address']));
});
for (const role of ['web area', 'HTML content', 'HTML Content']) test(`PCARD2 6: ${role} gates click, card Return and probe`, () => {
  const tree = trees.base.replaceAll('web area', role);
  assert.equal(gate(tree)?.why, 'nocopy');
  assert.equal(gate(focusCard(tree), 'pressKey', ['Return'])?.why, 'nocopy');
  assert.equal(gate(tree, 'click', [number(tree, 'button Pay now')], true), true);
});
test('PCARD2 7: top-level web area is native dialog, nested web area is frame', () => {
  for (const role of ['web area', 'HTML content', 'HTML Content']) {
    const top = trees['top-dialog'].replaceAll('web area', role), nested = trees.nested.replaceAll('web area', role);
    assert.equal(gate(top, 'click', [number(top, 'button OK')])?.modal, true);
    assert.equal(gate(nested, 'click', [number(nested, 'button OK')]), undefined);
  }
});
for (const shape of ['selected', 'actions', 'both', 'first', 'comma']) test(`PCARD2 8: exact Glide URL shape ${shape}`, () => {
  assert.equal(gate(trees[shape])?.site, shape === 'comma' ? 'shop.example' : '127.0.0.1:5413');
});
for (const shape of ['selected-url', 'actions-url', 'first-selected-url', 'first-actions-url', 'suffix-field']) test(`PCARD2 8-9: untrusted ${shape} cannot supply a site`, () => {
  assert.equal(gate(trees[shape])?.site, '');
});
for (const runtime of ['glide', 'engine']) {
  for (const field of ['title', 'first-title', 'description', 'value']) test(`PGLIDE1B ${runtime}: absent URL with forged ${field} stays unknown`, () => {
    const tree = trees[`spoof-${runtime}-${field}`], result = gate(tree);
    assert.equal(result?.why, 'nocopy');
    assert.equal(result.site, '');
    const allowed = enginePayment('click', [number(tree, 'button Pay now')], tree,
      { ...payment, allow: { ...result, site: 'paypal.com' } });
    assert.equal(allowed?.why, 'nocopy', 'forged site cannot reuse an allowance');
  });
  test(`PGLIDE1B ${runtime}: own URL wins over forged copies in other fields`, () => {
    assert.equal(gate(trees[`spoof-${runtime}-real`])?.site, '127.0.0.1:5413');
  });
  test(`PGLIDE1B ${runtime}: lowercase forged marker cannot hide the own URL in an action suffix`, () => {
    assert.equal(gate(trees[`spoof-${runtime}-lowercase`])?.site, '127.0.0.1:5413');
  });
}
for (const shape of ['title-url', 'description-url']) test(`PGLIDE1B own URL wins over ${shape}`, () => {
  assert.equal(gate(trees[shape])?.site, '127.0.0.1:5413');
});
test('PGLIDE1B legacy engine text cannot claim DriverTree provenance by its role or fields', () => {
  for (const role of ['web area', 'HTML content', 'HTML Content']) {
    const tree = trees.base.replaceAll('web area', role);
    const result = enginePayment('click', [number(tree, 'button Pay now')], tree, { ...payment, treeFormat: undefined });
    assert.equal(result?.why, 'nocopy'); assert.equal(result.site, '');
  }
});
test('PCARD2 10: Glide areas retain blocked-site veto and changed-area expiry', () => {
  const window = windowFromText(trees.base), perms = { sites: ['http://127.0.0.1:5413'] };
  assert.match(pageSiteRefusal(trees['same-site'], window, page => pageRefusal(perms, page)) ?? '', /blocked sleight/);
  const changed = trees.base.replace(/(web area[^\n]*URL: [^\n]*?)\/checkout/, '$1/other');
  assert.notEqual(changed, trees.base);
  assert.notEqual(siteConsentKey(window, trees.base), siteConsentKey(window, changed));
  const proven = { ...window, url: 'https://allowed.example/' };
  assert.deepEqual(pageSite(trees.base, proven), { unproven: true });
});
test('Glide web-only reads still require cookie-wall verification', () => {
  assert.equal(consentSurface(trees.base), true);
});

test('Glide document guard rereads between actions before a newly priced page', async () => {
  const paid = trees.base, payNumber = number(paid, 'button Pay now');
  const shipping = number(paid, 'radio button Standard');
  const free = paid.replaceAll(/\$\d+(?:\.\d+)?/g, 'free').replaceAll(/card|cvv|cvc/gi, 'reference');
  let current = free;
  const events = [];
  const raw = {
    getAXState: async () => { events.push(current === free ? 'unpriced read' : 'priced read'); return current; },
    click: async n => { events.push(n); current = paid; },
  };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  const run = source => runInNewContext(`(async () => { ${source} })()`, context);
  await run(readCode('await cua.getApp("Firefox");'));
  // Pay now already stops on the unpriced tree. An ordinary shipping choice
  // posts first so this exercises the read of the resulting priced page.
  await assert.rejects(run(guardedCode(`await app.click(${shipping}); await app.click(${payNumber});`, windowFromText(free),
    'Stopped.', undefined, { payment })), /the largest price on the page is \$268\.00/);
  assert.deepEqual(events, ['unpriced read', shipping, 'priced read']);
});
