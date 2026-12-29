import test from 'node:test';
import assert from 'node:assert/strict';
import { valueHarness } from './fixtures/gint12b-value-harness.mjs';

test('GINT12B a field marked secure after the read is never read or written',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const attempt = await valueHarness(t, { gated: true });
    // strip2 F5 (D157): a Password title alone is an ordinary field (gint12b-value-guards); secure role and subrole refuse.
    for (const patch of [{ AXRole: 'AXSecureTextField' }, { AXSubrole: 'AXSecureTextField' }]) {
      const { error, stats } = await attempt({ control: { changeOnRoleRead: 1, patch, noValueRead: true } });
      assert.equal(error?.code, 'SECURE_FIELD', JSON.stringify(patch));
      assert.equal(error.clipboard, 'untouched');
      assert.equal(error.delivery, 'not-sent');
      assert.equal(stats.writes, 0);
      assert.equal(stats.valueReads, 0);
    }
  });
