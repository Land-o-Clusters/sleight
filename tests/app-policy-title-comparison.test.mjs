import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';

// Compare the complete decision, including the terminal warning and override.
for (const [bundleId, allowed, lifted] of [
  ['com.openai.chat', true, true], ['com.apple.TextEdit', true, true],
  ['com.apple.Terminal', false, true], ['dev.warp.Warp-Stable', false, true],
  ['com.apple.Passwords', false, false], ['com.apple.systempreferences', false, false],
]) test(`window metadata leaves ${bundleId} policy unchanged`, () => {
  const app = { bundleId, executableName: 'Editor', processAncestry: [{ kind: 'non-app' }],
    operation: 'getAXState', windowTitle: 'Draft' };
  for (const allowForbiddenTargets of [false, true]) {
    const settings = { allowForbiddenTargets };
    const expected = evaluateAppPolicy(app, settings);
    assert.equal(expected.allow, allowForbiddenTargets ? lifted : allowed);
    for (const windowTitle of ['Settings', 'Profiles', 'Réglages', '偏好设置', 'Preferences']) {
      for (const windowSubrole of ['AXSettingsWindow', 'AXPreferencesWindow']) {
        const result = evaluateAppPolicy({ ...app, windowTitle, windowSubrole, windowIdentifier: 'app.prefs' }, settings);
        assert.deepEqual(result, expected);
      }
    }
  }
});
