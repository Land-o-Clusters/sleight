import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';

// Public vendor build metadata, Apple lookup records and Homebrew casks.
// Keep literals independent of the production table.
const apps = [
  ['Terminal', 'com.apple.Terminal', 'terminals'],
  ['iTerm2', 'com.googlecode.iterm2', 'terminals'],
  ['Ghostty', 'com.mitchellh.ghostty', 'terminals'],
  ['Warp', 'dev.warp.Warp-Stable', 'terminals'],
  ['WezTerm', 'com.github.wez.wezterm', 'terminals'],
  ['kitty', 'net.kovidgoyal.kitty', 'terminals'],
  ['Alacritty', 'org.alacritty', 'terminals'],
  ['Hyper', 'co.zeit.hyper', 'terminals'],
  ['Tabby', 'org.tabby', 'terminals'],
];
const facts = { executableName: 'Editor', processAncestry: [{ kind: 'non-app' }], windowTitle: 'Draft', operation: 'read',
  secureInput: false, focusedSecureField: false, focusedTextInput: true };
const policy = (bundleId, extra = {}, settings = {}) =>
  evaluateAppPolicy({ ...facts, bundleId, ...extra }, settings);
const override = { allowForbiddenTargets: true };

for (const [app, bundleId, category] of apps) {
  test(`${app} public bundle ID refuses independently of its executable name`, () => {
    for (const id of [bundleId, ` ${bundleId.toUpperCase()} `]) {
      const refused = policy(id);
      for (const other of [id.trim() + '.unlisted', 'test.' + id.trim(), id.trim() + 'x'])
        assert.equal(policy(other).allow, true, other);
      assert.equal(refused.allow, false);
      assert.equal(refused.category, category);
      assert.equal(refused.code, 'FORBIDDEN_TARGET');
      assert.equal(refused.overridden, false);
      const lifted = policy(id, {}, override);
      assert.equal(lifted.allow, category === 'terminals');
      assert.equal(lifted.category, category);
      assert.equal(lifted.overridden, category === 'terminals');
    }
    assert.equal(policy(bundleId, { windowTitle: 'Settings' }, override).allow, true);
    assert.equal(policy(bundleId, { operation: 'typeText', secureInput: true }, override).category, 'secure-input');
    assert.equal(policy(bundleId, { operation: 'setValue', focusedSecureField: true }, override).category, 'secure-field');
  });

  test(`${app} keeps its executable-name fallback with an unrelated bundle ID`, () => {
    const result = policy('test.repackaged', { executableName: app });
    assert.equal(result.allow, false);
    assert.equal(result.category, category);
  });
}

for (const bundleId of ['com.1password.1password', 'com.bitwarden.desktop', 'com.dashlane.dashlanephonefinal',
  'com.lastpass.lastpassforsafari', 'org.keepassxc.keepassxc', 'in.sinew.Enpass-Desktop', 'me.proton.pass.electron']) {
  test(`${bundleId} is refused as a password manager, and the terminal switch doesn't lift it`, () => {
    for (const id of [bundleId, ` ${bundleId.toUpperCase()} `]) {
      for (const settings of [{}, override]) {
        const refused = policy(id, {}, settings);
        assert.equal(refused.allow, false);
        assert.equal(refused.category, 'password-managers');
        assert.equal(refused.code, 'FORBIDDEN_TARGET');
      }
      for (const other of [id.trim() + '.unlisted', 'test.' + id.trim(), id.trim() + 'x'])
        assert.equal(policy(other).allow, true, other);
    }
  });
}
