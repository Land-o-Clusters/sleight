import test from 'node:test';
import assert from 'node:assert/strict';
import { valueHarness } from './fixtures/gint12b-value-harness.mjs';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';

test('Safari secure subroles prevent value reads and writes at dispatch', { skip: process.platform !== 'darwin' }, async t => {
  const attempt = await valueHarness(t, { gated: true });
  const { error, stats } = await attempt({ control: { immediate: { AXSubrole: 'AXSecureTextField' }, noValueRead: true } });
  assert.equal(error?.code, 'SECURE_FIELD');
  assert.equal(stats.valueReads, 0);
  assert.equal(stats.writes, 0);
});

test('terminal opt-in never authorizes the system password prompt', () => {
  const policy = (bundleId, allowForbiddenTargets = false) => evaluateAppPolicy({ bundleId, teamIdentifier: '2DC432GLL2',
    signingAuthority: 'developer-id', executableName: 'Editor', processAncestry: [{ kind: 'non-app' }], windowTitle: 'Draft',
    operation: 'read', secureInput: false, focusedSecureField: false, focusedTextInput: true }, { allowForbiddenTargets });
  assert.equal(policy('com.apple.Terminal').allow, false);
  assert.equal(policy('com.apple.Terminal', true).allow, true);
  assert.equal(policy('com.apple.SecurityAgent', true).allow, false);
});
