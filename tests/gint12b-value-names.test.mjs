import test from 'node:test';
import assert from 'node:assert/strict';
import { valueHarness } from './fixtures/gint12b-value-harness.mjs';

test('GINT12B field and nearest label names do not inherit the window title',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const attempt = await valueHarness(t);
    // Titles and secure markers are adversarial mutations of recorded nodes.
    // The window, split-group and field shapes remain the Safari recording.
    const cases = [
      ['reset window', { rootTitle: 'Reset password' }, false],
      ['secret window', { rootTitle: 'Secret Santa signup' }, false],
      ['near benign label', { rootTitle: 'Reset password', ancestorNames: [[1, 'Profile']] }, false],
      ['nearest password label', { ancestorNames: [[1, 'Password']] }, false],
      ['nearest PIN label', { ancestorNames: [[1, 'PIN']] }, false],
      ['far name beyond the nearest label', { ancestorNames: [[1, 'Profile'], [2, 'Password options']] }, false],
      // strip2 F5: names never make a field secure; only the secure role or subrole does.
      ['field password name', { control: { immediate: { AXTitle: 'Password' } } }, false],
      ['secure window subrole', { ancestorNames: [[1, 'Profile']], control: { path: '7', immediate: { AXSubrole: 'AXSecureTextField' } } }, true],
      ['secure far ancestor', { ancestorNames: [[1, 'Profile']], control: { path: '7/0/0', immediate: { AXSubrole: 'AXSecureTextField' } } }, true],
      ['secure far role', { ancestorNames: [[1, 'Profile']], control: { path: '7/0/0', immediate: { AXRole: 'AXSecureTextField' } } }, true],
    ];
    for (const [name, options, secure] of cases) {
      const { error, result, stats } = await attempt({ depth: 5, ...options,
        control: { ...options.control, ...secure ? { noValueRead: true } : {} } });
      if (secure) {
        assert.equal(error?.code, 'SECURE_FIELD', name);
        assert.equal(error.delivery, 'not-sent', name);
        assert.equal(stats.writes, 0, name);
        assert.equal(stats.valueReads, 0, name);
      } else {
        assert.equal(error, undefined, name);
        assert.equal(result.delivery, 'sent-unverified', name);
        assert.equal(stats.valueReads, 0, name);
        assert.equal(stats.writes, 1, name);
      }
      assert.equal(stats.focusReads, 0, name);
    }
  });
