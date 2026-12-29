import test from 'node:test';
import assert from 'node:assert/strict';
import { valueHarness } from './fixtures/gint12b-value-harness.mjs';

test('GINT12B value guards walk the 30-node chain once before the write without reading values',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const attempt = await valueHarness(t, { gated: true });
    const { result, error, stats } = await attempt();
    t.diagnostic(JSON.stringify({ depth: 30, ...stats }));
    assert.equal(error, undefined);
    assert.equal(result.delivery, 'sent-unverified');
    assert.equal(stats.writes, 1);
    assert.equal(stats.focusReads, 0);
    assert.equal(stats.chainWalks, 1);
    assert.equal(stats.valueReads, 0);

    await t.test('an old read number does not veto a retained element in the approved process', async () => {
      const same = await attempt({ staleRead: true });
      assert.equal(same.error, undefined);
      assert.equal(same.stats.writes, 1);
      assert.equal(same.stats.valueReads, 0);
    });
    await t.test('a different process start cannot receive that write', async () => {
      const replaced = await attempt({ wrongProcess: true });
      assert.ok(replaced.error);
      assert.equal(replaced.stats.writes, 0);
    });
    await t.test('the field can be exactly 64 edges from the root', async () => {
      const bound = await attempt({ depth: 65 });
      assert.equal(bound.error, undefined);
      assert.equal(bound.result.delivery, 'sent-unverified');
      assert.equal(bound.stats.writes, 1);
    });
    // strip2 F5: a PIN label on an ancestor is a name, not a secure field.
    await t.test('a PIN on a deep ancestor no longer refuses the write', async () => {
      const named = await attempt({ ancestorNames: [[1, 'Details'], [20, 'PIN']] });
      assert.equal(named.error, undefined, JSON.stringify(named.error));
      assert.equal(named.result.delivery, 'sent-unverified');
      assert.equal(named.stats.writes, 1);
    });
  });
