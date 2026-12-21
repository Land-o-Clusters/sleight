import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preapprovedWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { shellLaunchDenied } from '../plugins/sleight/hooks/shell-guard.mjs';

const options = { cwd: '/fixture/project', home: '/fixture/home', platform: 'darwin',
  stat: async path => ({ kind: 'file', size: 0, realPath: path }) };
for (const [name, command, denied] of [
  ['ordinary cursor directory', 'mkdir -p "$work/.cursor/rules"', false],
  ['ordinary Python record', "python3 - <<'PY'\nprint(data['record'])\nPY", false],
  ['global terminal permission', 'defaults write -g ComputerUseAllowForbiddenTargets -bool YES', true],
  ['direct settings write', 'echo x > ~/Library/Application\\ Support/sleight/hand.json', true],
  ['launcher toggle', 'sleight-mcp turbo on', true],
]) test(name, async () => {
  assert.equal(Boolean(await preapprovedWriteTarget({ tool: 'Bash', command }, options)), denied);
});

test('active turn still blocks opening apps and windows', () => {
  for (const command of ['open -a Safari', 'open https://example.org', 'osascript -e "tell application \\"Finder\\" to activate"'])
    assert.equal(shellLaunchDenied({ ...options, tool: 'Bash', command }), true, command);
});
