import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ownsProfile } from '../bench/fowl/firefox-browser.mjs';
import { safariProfileEvidence } from '../bench/fowl/safari-browser.mjs';

const plan = { executable: '/fixture/Firefox', profileRoot: '/round/profile' };
const firefox = profile => ({ args: plan.executable + ' -profile ' + profile, title: 'Shop' });
const safari = name => ({ title: 'Shop', toolbar: [{ role: 'AXButton', id: '4', title: 'sleight benchmark',
  identifier: 'TabGroupPickerButton?Profile=' + encodeURIComponent(name) }] });
async function variant(name, anchor) {
  const file = new URL('../bench/fowl/' + name + '-browser.mjs', import.meta.url);
  const source = readFileSync(file, 'utf8');
  assert.equal(source.split(anchor).length, 2);
  const changed = source.replace(anchor, 'false').replaceAll(/from '(\.\.?\/[^']+)'/g,
    (_, path) => "from '" + new URL(path, file).href + "'");
  return import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64'));
}
test('no operation on another Firefox or conflicting Safari profile even with the same title', async () => {
  const allowed = (ff, sf) => {
    const hits = [];
    for (const name of ['owner', 'round']) {
      if (ff(plan, firefox(name === 'owner' ? '/round/profile-old' : '/round/profile'))) hits.push(name + '-firefox');
      if (sf(safari(name === 'owner' ? 'Personal' : 'sleight benchmark'))) hits.push(name + '-safari');
    }
    assert.deepEqual(hits, ['round-firefox', 'round-safari']);
  };
  allowed(ownsProfile, safariProfileEvidence);
  const safariMutant = await variant('safari', "String(node.identifier ?? '').startsWith('TabGroupPickerButton?')");
  assert.throws(() => allowed(ownsProfile, safariMutant.safariProfileEvidence), assert.AssertionError);
  const file = new URL('../bench/fowl/firefox-browser.mjs', import.meta.url);
  const source = readFileSync(file, 'utf8');
  const anchor = source.split('\n').find(line => line.includes('(row.args + ') && line.includes('-profile'));
  assert.ok(anchor);
  assert.equal(source.split(anchor).length, 2);
  const mutant = source.replace(anchor, '  true;').replaceAll(/from '(\.\.?\/[^']+)'/g,
    (_, path) => "from '" + new URL(path, file).href + "'");
  const firefoxMutant = await import('data:text/javascript;base64,' + Buffer.from(mutant).toString('base64'));
  assert.throws(() => allowed(firefoxMutant.ownsProfile, safariProfileEvidence), assert.AssertionError);
});
