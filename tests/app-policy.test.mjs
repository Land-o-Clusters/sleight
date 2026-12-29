import { tableTest } from './helpers/table-test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';

// Supply trusted facts explicitly; malformed-input tests call the export directly.
const facts = { teamIdentifier: '2DC432GLL2', signingAuthority: 'developer-id', executableName: 'Editor', processAncestry: [{ kind: 'non-app' }], windowTitle: 'Draft', operation: 'read',
  secureInput: false, focusedSecureField: false, focusedTextInput: true };
const policy = (target, settings) => evaluateAppPolicy({ ...facts, ...target }, settings);
const invalid = result => {
  assert.equal(result.allow, false);
  assert.equal(result.code, 'APP_POLICY_INVALID_METADATA');
  assert.equal(typeof result.cause, 'string');
  assert.ok(result.cause.length > 0);
  assert.equal(result.overridden, false);
};

const cases = [
  ['password-managers', 'com.apple.Passwords', /passwords and other secrets/],
  ['terminals', 'com.apple.Terminal', /type and run commands/],
  ['authentication-agents', 'com.apple.SecurityAgent', /approve authentication/],
  ['secure-input', 'test.editor', /secure input/],
  ['secure-field', 'test.editor', /secure field/],
];
const request = (category, bundleId) => ({ bundleId,
  operation: category === 'secure-field' ? 'setValue' : 'typeText',
  secureInput: category === 'secure-input', focusedSecureField: category === 'secure-field' });

for (const [category, bundleId, risk] of cases) {
  test(`${category} refuses with its sentence and category`, () => {
    const result = policy(request(category, bundleId));
    assert.equal(result.allow, false);
    assert.equal(result.category, category);
    assert.equal(typeof result.sentence, 'string');
    assert.match(result.sentence, /sleight refuses/);
    assert.ok(result.sentence.endsWith('.'));
    assert.equal(result.code, category === 'secure-field' ? 'SECURE_FIELD' : category === 'secure-input' ? 'SECURE_INPUT_ACTIVE' : 'FORBIDDEN_TARGET');
  });
  test(`${category} supplies the card's concrete risk wording`, () => {
    assert.match(policy(request(category, bundleId)).cardRisk, risk);
  });
}

test('OpenAI apps use ordinary Glide admission without the engine setting', () => {
  for (const bundleId of ['com.openai.chat', 'com.openai.codex', 'com.openai.atlas', 'com.openai.chat.beta', 'com.openai.atlas.beta']) {
    for (const allowForbiddenTargets of [false, true, 'true', 1, null]) {
      const result = policy({ bundleId }, { allowForbiddenTargets });
      assert.equal(result.allow, true, bundleId);
      assert.equal(result.category, null);
      assert.equal(result.overridden, false);
    }
  }
});

test('the setting lifts terminals with a risk card but preserves other restrictions', () => {
  assert.equal(policy({ bundleId: 'com.mitchellh.ghostty' }).category, 'terminals');
  assert.match(policy({ bundleId: 'com.googlecode.iterm2' }, { allowForbiddenTargets: true }).cardRisk, /run commands/);
  assert.equal(policy({ bundleId: 'com.apple.Terminal' }, { allowForbiddenTargets: true }).allow, true);
  for (const bundleId of ['com.apple.Passwords', 'com.apple.SecurityAgent']) {
    assert.equal(policy({ bundleId }, { allowForbiddenTargets: true }).allow, false, bundleId);
  }
});

test('secure input refuses key methods only while held and survives an app override', () => {
  for (const operation of ['typeText', 'pressKey', 'paste', 'modifiers']) {
    const target = { bundleId: 'test.editor', operation };
    assert.equal(policy({ ...target, secureInput: true }).category, 'secure-input', operation);
    assert.equal(policy({ ...target, secureInput: false }).allow, true, operation);
  }
  for (const operation of ['read', 'getAXState', 'getScreenshot', 'click', 'scroll']) {
    assert.equal(policy({ bundleId: 'test.editor', operation, secureInput: true }).allow, true, operation);
  }
  assert.equal(policy({ bundleId: 'com.apple.Terminal', operation: 'pressKey', secureInput: true }, { allowForbiddenTargets: true }).category, 'secure-input');
});

test('a focused secure field refuses semantic writes, including actions targeting other elements', () => {
  for (const operation of ['setValue', 'selectText', 'performSecondaryAction']) {
    const result = policy({ bundleId: 'test.editor', operation, focusedSecureField: true });
    assert.equal(result.code, 'SECURE_FIELD', operation);
    assert.equal(result.allow, false);
  }
  for (const operation of ['getAXState', 'getScreenshot', 'click', 'scroll']) {
    assert.equal(policy({ bundleId: 'test.editor', operation, focusedSecureField: true }).allow, true, operation);
  }
  assert.equal(policy({ bundleId: 'test.editor', operation: 'setValue', focusedSecureField: false, focusedTextInput: true }).allow, true);
});

test('bundle matching normalizes case without treating utilities as forbidden', () => {
  assert.equal(policy({ bundleId: ' COM.APPLE.TERMINAL ' }).category, 'terminals');
  for (const bundleId of ['com.openaiish.chat', 'test.utilities']) {
    assert.equal(policy({ bundleId, launchServicesCategory: 'public.app-category.utilities' }).allow, true, bundleId);
  }
});

test('incomplete identity metadata cannot produce an allow decision', () => {
  for (const bundleId of [undefined, '', ' ', null, 7]) invalid(policy({ bundleId }));
  invalid(policy({ bundleId: 'test.editor', processAncestry: 'test.editor' }));
});

tableTest("app-policy protected bundles", test => {
  // Each case reaches the exported policy; expectations are independent fixtures.
  for (const [bundleId, category] of [
    ['com.apple.Passwords', 'password-managers'],
    ['com.apple.keychainaccess', 'password-managers'],
    ['com.apple.systempreferences', 'authentication-agents'],
    ['com.apple.SecurityAgent', 'authentication-agents'],
    ['com.apple.LocalAuthentication.UIAgent', 'authentication-agents'],
    ['com.apple.UserNotificationCenter', 'authentication-agents'],
    ['com.apple.loginwindow', 'authentication-agents'],
    ['com.apple.coreservices.uiagent', 'authentication-agents'],
    ['com.apple.UniversalAccessControl', 'authentication-agents'],
  ]) for (const allowForbiddenTargets of [false, true, 'true']) {
    test(`verified identity ${bundleId} refuses with setting ${JSON.stringify(allowForbiddenTargets)}`, () => {
      const result = policy({ bundleId, windowTitle: 'Untitled' }, { allowForbiddenTargets });
      assert.equal(result.allow, false);
      assert.equal(result.category, category);
      assert.equal(result.overridden, false);
      assert.doesNotMatch(result.sentence, /ComputerUseAllowForbiddenTargets/);
    });
  }
}, 27);

test('missing or malformed secureInput cannot permit keys or semantic writes', () => {
  for (const secureInput of [undefined, null, 1, 0, 'true', 'false', {}, []]) {
    for (const operation of ['typeText', 'pressKey', 'paste', 'modifiers', 'setValue', 'selectText',
      'performSecondaryAction', 'press_key', 'futureInput']) {
      assert.equal(evaluateAppPolicy({ ...facts, bundleId: 'test.editor', operation, secureInput }).allow, false,
        `${operation} with ${String(secureInput)}`);
    }
  }
  assert.equal(evaluateAppPolicy({ bundleId: 'test.editor', executableName: 'Editor', processAncestry: [{ kind: 'non-app' }], windowTitle: 'Draft',
    operation: 'typeText', focusedSecureField: false, focusedTextInput: true }).allow, false);
});

test('missing or empty executable identity cannot skip the repackaged-app check', () => {
  for (const executableName of [undefined, null, '', ' ', '/', '/Fixtures/', 7, {}, []]) {
    invalid(policy({ bundleId: 'test.repackaged', executableName }));
  }
  const { executableName, ...withoutExecutable } = facts;
  invalid(evaluateAppPolicy({ ...withoutExecutable, bundleId: 'test.repackaged' }));
  assert.equal(policy({ bundleId: 'test.repackaged', executableName: 'kitty' }).category, 'terminals');
  assert.equal(policy({ bundleId: 'test.repackaged', executableName: 'Editor' }).allow, true);
});

test('missing ancestry and malformed ancestry cannot establish a safe target', () => {
  for (const processAncestry of [undefined, null, 'test.editor', {}, [7], ['test.editor'], [{}],
    [null], [undefined], [{ bundleId: null }], [{ bundleId: 7 }], [{ bundleId: '' }],
    [{ kind: 'non-app', bundleId: 'test.editor' }], [{ kind: 'lookup-error' }]]) {
    invalid(evaluateAppPolicy({ ...facts, bundleId: 'test.editor', processAncestry }));
  }
  invalid(evaluateAppPolicy({ bundleId: 'test.editor', executableName: 'Editor', windowTitle: 'Draft', secureInput: false }));
});

test('non-string or missing titles refuse even ordinary apps and overridden targets', () => {
  for (const bundleId of ['test.editor', 'com.openai.codex', 'com.apple.Terminal']) {
    for (const windowTitle of [undefined, null, 1, {}, []]) {
      invalid(policy({ bundleId, windowTitle }, { allowForbiddenTargets: true }));
    }
  }
});

test('unknown operations receive secure-input and secure-field enforcement', () => {
  for (const operation of ['press_key', 'futureKey', '', undefined]) {
    assert.equal(policy({ bundleId: 'test.editor', operation, secureInput: true }).allow, false);
    assert.equal(policy({ bundleId: 'test.editor', operation, focusedSecureField: true }).allow, false);
  }
  for (const operation of [null, 1, {}, []]) {
    invalid(policy({ bundleId: 'test.editor', operation }));
  }
});

test('a focused secure field also refuses keys and malformed focus metadata', () => {
  for (const focusedSecureField of [true, undefined, null, 1, 'false']) {
    for (const operation of ['typeText', 'pressKey', 'paste', 'modifiers', 'setValue']) {
      const result = policy({ bundleId: 'test.editor', focusedSecureField, operation });
      if (focusedSecureField === undefined) { assert.equal(result.allow, true); continue; }
      assert.equal(result.allow, false);
      assert.equal(result.category, focusedSecureField === true ? 'secure-field' : null);
      assert.equal(result.code, focusedSecureField === true ? 'SECURE_FIELD' : 'KEY_FOCUS_UNAVAILABLE');
    }
  }
});

test('only enumerated reads and pointer operations remain eligible during secure input', () => {
  for (const operation of ['read', 'ping', 'health', 'getState', 'listApps', 'listWindows', 'resolveApp',
    'getApp', 'getAXState', 'verifyWindowIdentity', 'resolveElement', 'getScreenshot', 'getAXStateAndScreenshot',
    'click', 'doubleClick', 'rightClick', 'scroll', 'drag']) {
    assert.equal(policy({ bundleId: 'test.editor', operation, secureInput: true, focusedSecureField: true }).allow, true, operation);
  }
});

test('refusal recovery names the setting only when that exact refusal can be lifted', () => {
  for (const bundleId of ['com.apple.Terminal']) {
    assert.match(policy({ bundleId }).sentence, /Only the user may lift this restriction with ComputerUseAllowForbiddenTargets/);
    assert.equal(policy({ bundleId }, { allowForbiddenTargets: true }).overridden, true);
  }
  const result = policy({ bundleId: 'com.apple.systempreferences' });
  assert.match(result.sentence, /ask the user/i);
  assert.doesNotMatch(result.sentence, /close/i);
  assert.equal(policy({ bundleId: 'test.editor' }).overridden, false);
});

for (const target of [
  { bundleId: 'com.atlassian.confluence', executableName: 'Confluence' },
  { bundleId: 'test.mongodb.atlas', executableName: 'MongoDB Atlas' },
  { bundleId: 'test.atlasti', executableName: 'Atlas.ti' },
  { bundleId: 'test.cursor-tool', executableName: 'Cursor Tools' },
  { bundleId: 'test.claude-monet', executableName: 'Claude Monet' },
  { bundleId: 'test.claude-monet-viewer', executableName: 'Claude Monet Viewer' },
  { bundleId: 'test.codex-book', executableName: 'Codex Book' },
  { bundleId: 'test.hyperdock', executableName: 'HyperDock' },
  { bundleId: 'test.hellokitty', executableName: 'Hello Kitty' },
]) {
  test(`unrelated identity ${target.executableName} remains eligible`, () => {
    assert.equal(policy(target).allow, true);
    assert.equal(policy(target, { allowForbiddenTargets: true }).allow, true);
  });
}

for (const [bundleId, executableName] of [['co.zeit.hyper', 'Hyper'], ['net.kovidgoyal.kitty', 'kitty']]) {
  test(`exact terminal identity ${bundleId} refuses by id and executable`, () => {
    for (const target of [{ bundleId }, { bundleId: 'test.repackaged', executableName },
      { bundleId: 'test.repackaged', executableName: `/Fixtures/${executableName.toUpperCase()}` }]) {
      assert.equal(policy(target).category, 'terminals');
      assert.equal(policy(target).allow, false);
      assert.equal(policy(target, { allowForbiddenTargets: true }).overridden, true);
    }
    assert.equal(policy({ bundleId: `${bundleId}.other`, executableName: 'Editor' }).allow, true);
  });
}

test('malformed top-level metadata and settings return refusals with causes', () => {
  for (const metadata of [null, false, 1, '', 'test.editor', [], undefined]) invalid(evaluateAppPolicy(metadata));
  for (const settings of [null, false, 1, '', [], 'true']) invalid(policy({ bundleId: 'test.editor' }, settings));
  const result = policy({ bundleId: 'test.editor' }, null);
  assert.equal(result.cause, 'settings');
});

test('only the explicit non-app sentinel establishes a known non-app ancestor', () => {
  assert.equal(policy({ bundleId: 'test.editor', processAncestry: [{ kind: 'non-app' }] }).allow, true);
  const ancestry = Object.defineProperty({}, 'bundleId', { get() { throw Error('lookup failed'); } });
  const result = policy({ bundleId: 'test.editor', processAncestry: [ancestry] });
  invalid(result);
  assert.equal(result.cause, 'metadata-read');
});

for (const [bundleId, executableName] of [
  ['co.zeit.hyper.helper', 'Hyper Helper (Renderer)'],
  ['net.kovidgoyal.kitty.helper', 'kitty Helper'],
]) test(`terminal helper ${bundleId} keeps the terminal refusal and override rules`, () => {
  for (const target of [{ bundleId, executableName: 'Editor' }, { bundleId: `${bundleId}.renderer` },
    { bundleId: 'test.repackaged', executableName }]) {
    assert.equal(policy(target).allow, false);
    assert.equal(policy(target).category, 'terminals');
    assert.equal(policy(target, { allowForbiddenTargets: true }).overridden, true);
    assert.equal(policy({ ...target, windowTitle: 'Settings' }, { allowForbiddenTargets: true }).allow, true);
  }
});

test('agent and helper prefixes require whole tokens and exact path components', () => {
  for (const executableName of ['CodexBook', 'Codex Helperish', 'Cursor Helperish', 'Claude Helperish',
    'Atlas Helperish', 'HyperDock', 'Hello Kitty', '/Fixtures/notclaude/versions/2.1.5',
    '/Fixtures/claude/other/2.1.5', '/Fixtures/claude/versions-old/2.1.5']) {
    assert.equal(policy({ bundleId: 'test.editor', executableName }).allow, true, executableName);
  }
  for (const bundleId of ['co.zeit.hyper.beta', 'net.kovidgoyal.kitty.beta',
    'co.zeit.hyper.helperish', 'net.kovidgoyal.kitty.helperish', 'com.todesktop.230313mzl4w4u92ish']) {
    assert.equal(policy({ bundleId }).allow, true, bundleId);
  }
});

test('fresh process and field facts decide each request', () => {
  const target = { ...request('ordinary', 'test.editor'), pid: 42, processStart: '1.2' };
  assert.equal(policy(target).allow, true);
  assert.equal(policy({ ...target, focusedSecureField: true }).category, 'secure-field');
  assert.equal(policy({ ...target, executableName: 'kitty' }).category, 'terminals');
  assert.equal(policy({ ...target, processStart: '1.3', bundleId: 'com.apple.Passwords' }).category, 'password-managers');
});

test('Glide admits hosts, desktop components and ordinary settings windows', () => {
  for (const bundleId of ['com.apple.dock', 'com.apple.controlcenter', 'com.apple.notificationcenterui',
    'com.apple.WindowManager', 'com.apple.AccessibilityUIServer', 'com.apple.LockScreen', 'com.apple.systemuiserver',
    'com.anthropic.claudefordesktop', 'com.todesktop.230313mzl4w4u92', 'com.google.antigravity', 'ai.opencode.desktop',
    'com.t3tools.t3code', 'dev.zcode.app', 'test.password.keychain.terminal.warp']) {
    assert.equal(policy({ bundleId, processAncestry: [{ bundleId }], windowSubrole: 'AXSettingsWindow',
      windowIdentifier: 'prefs', windowTitle: 'Preferences', executableName: 'Warped Terminal' }).allow, true, bundleId);
  }
});
