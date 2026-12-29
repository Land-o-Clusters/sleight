import test from 'node:test';
import assert from 'node:assert/strict';
import { valueHarness } from './fixtures/gint12b-value-harness.mjs';

// strip2 F5: PIN, secret and password titles write like any other field; the value is still never read.
test('GINT12B PIN and secret names write without value access',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const attempt = await valueHarness(t);
    for (const title of ['PIN', 'Payment pin', 'pin code', 'Secret Santa', 'Password']) {
      const { error, result, stats } = await attempt({ control: { immediate: { AXTitle: title } } });
      assert.equal(error, undefined, title);
      assert.equal(result.delivery, 'sent-unverified', title);
      assert.equal(stats.writes, 1, title);
      assert.equal(stats.valueReads, 0, title);
    }
  });

test('setValue does not inspect the previous or written value',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const attempt = await valueHarness(t);
    for (const value of ['*', '****', '••••', '●●', '··']) {
      const { error, stats } = await attempt({ value, control: { immediate: { AXValue: value }, noValueRead: true } });
      assert.equal(error, undefined);
      assert.equal(stats.writes, 1);
      assert.equal(stats.valueReads, 0);
    }
  });
