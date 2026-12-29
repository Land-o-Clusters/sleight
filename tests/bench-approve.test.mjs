import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webBrowsers } from '../bench/tasks-web.mjs';
import { execFileSync } from 'node:child_process';
import { benchmarkDecision } from '../bench/approve.mjs';

test('remember forms return only the session choice and reject unsupported required fields', () => {
  const e = { mcp_server_name: 'plugin:sleight:computer', message: 'Allow Computer Use to use "Calculator"?', mode: 'form',
    requested_schema: { type: 'object', properties: { remember: { type: 'string', enum: ['This session', 'Always'] } }, required: ['remember'] } };
  assert.deepEqual(benchmarkDecision(e, {}).hookSpecificOutput.content, { remember: 'This session' });
  for (const schema of [
    { properties: { remember: { enum: ['Always'] } } },
    { properties: { remember: { enum: ['This session'] }, secret: {} } },
    { properties: { remember: { enum: ['This session'] } }, required: ['secret'] },
    { properties: { choice: { enum: ['session'] }, remember: { enum: ['This session'] } } },
  ]) assert.equal(benchmarkDecision({ ...e, requested_schema: schema }, {}), undefined);
});

const approve = (message, suite = 'default', extra = {}) => {
  const input = { mcp_server_name: 'plugin:sleight:computer', message };
  const env = { ...process.env, BENCH_SUITE: suite, ...extra };
  if (!('BENCH_OWNER_PRESENT' in extra)) delete env.BENCH_OWNER_PRESENT;
  const output = execFileSync(process.execPath, ['bench/approve.mjs'], { cwd: new URL('..', import.meta.url),
    env, input: JSON.stringify(input), encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  return output ? JSON.parse(output).hookSpecificOutput.action : null;
};
test('benchmark menu approvals cover the original apps and exclude unapproved targets', () => {
  for (const app of ['Calculator', 'TextEdit', 'Chess']) assert.equal(approve(`Allow Claude to use ${app}'s menu bar item?`), 'accept');
  for (const app of ['System Settings', 'ChatGPT', 'TextEdit copy']) assert.equal(approve(`Allow Claude to use ${app}'s menu bar item?`), null);
  assert.equal(approve('Allow Claude to read and use your notifications?'), null);
});

test('world claims approve only their fixture apps and refuse owner containers and settings', () => {
  const env = { BENCH_WORLD_TASKS: JSON.stringify(['finder-rename', 'preview-pdf', 'word-edit', 'excel-edit',
    'local-wikipedia', 'textedit-save', 'calculator-click']) };
  for (const app of ['Finder', 'Preview', 'Microsoft Word', 'Microsoft Excel', 'Helium', 'TextEdit', 'Calculator']) {
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'world', env), 'accept');
  }
  for (const app of ['Notes', 'Reminders', 'Calendar', 'System Settings', 'Mail', 'Mimestream', 'Microsoft PowerPoint']) {
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'world', env), null);
  }
});
test('benchmark drags approve the three apps by bundle ID too, exact case only', () => {
  for (const app of ['com.apple.Chess', 'com.apple.TextEdit', 'com.apple.calculator', 'Chess']) {
    assert.equal(approve(`Allow Claude to drag in ${app}? It moves the pointer.`), 'accept');
  }
  for (const app of ['com.apple.chess', 'com.apple.Safari.copy', 'com.apple.Chess.evil']) {
    assert.equal(approve(`Allow Claude to drag in ${app}? It moves the pointer.`), null);
  }
});
test('benchmark Glide text moves approve only the allowlisted apps', () => {
  const card = app => `Allow Claude to move the current text selection in ${app}? It uses Accessibility and sends Shift only to that app after the write.`;
  assert.equal(approve(card('TextEdit')), 'accept');
  assert.equal(approve(card('Terminal')), null);
  assert.equal(approve(card('com.apple.TextEdit.evil')), null);
});
test('benchmark open_file approves only the allowlisted apps', () => {
  assert.equal(approve('Allow Claude to open files in TextEdit? They open in the background.'), 'accept');
  assert.equal(approve('Allow Claude to open files in Terminal? They open in the background.'), null);
});
test('Glide file cards use only the app slot and preserve task, server and form boundaries', () => {
  const env = { BENCH_SUITE: 'world', BENCH_WORLD_TASKS: '["textedit-save"]' };
  const event = { mcp_server_name: 'plugin:sleight:computer', mode: 'form',
    message: 'Allow Computer Use in "com.apple.TextEdit" to open "bac970f3.txt"?',
    requested_schema: { type: 'object', properties: {} } };
  const decision = (patch = {}, context = env) => benchmarkDecision({ ...event, ...patch }, context)?.hookSpecificOutput;
  assert.equal(decision()?.action, 'accept');
  assert.deepEqual(decision()?.content, {});
  assert.equal(decision({ message: 'Allow Computer Use in "com.apple.TextEdit" to open "fixture.txt"?' })?.action, 'accept');
  assert.deepEqual(decision({ requested_schema: { properties: { remember: { enum: ['This session', 'Always'] } } } })?.content,
    { remember: 'This session' });
  for (const file of ['Terminal', 'a "quoted" file.txt', 'line\nbreak.txt', 'invisible\u202e.txt']) {
    assert.equal(decision({ message: `Allow Computer Use in "com.apple.TextEdit" to open ${JSON.stringify(file)}?` })?.action, 'accept');
  }
  assert.equal(decision({ message: String.raw`Allow Computer Use in "com.apple.\u0054extEdit" to open "fixture.txt"?` })?.action, 'accept');
  for (const message of [
    'Allow Computer Use in "TextEdit" to open "fixture.txt"?',
    'Allow Computer Use in "org.fixture.Other" to open "TextEdit"?',
    'Allow Computer Use in "Terminal" to open "TextEdit"?',
    'Allow Computer Use in "TextEdit copy" to open "TextEdit"?',
    'Allow Computer Use in "com.apple.textedit" to open "fixture.txt"?',
    'Allow Computer Use in "com.apple.TextEdit" to open "fixture.txt"? Warning: another app',
    'Allow Computer Use in "com.apple.TextEdit" to open "fixture.txt"?\n',
    'Allow Computer Use in "com.apple.TextEdit" to open "fixture.txt" at "/Applications/Copy.app"?',
    'Allow Computer Use in "com.apple.TextEdit" to open fixture.txt?',
    'Allow Computer Use in "com.apple.TextEdit" to open "bad\\q"?',
    'Allow Computer Use in "Terminal\\\" to open \\\"TextEdit" to open "file"?',
  ]) assert.equal(decision({ message }), undefined, message);
  assert.equal(decision({}, { ...env, BENCH_WORLD_TASKS: '["calculator-click"]' }), undefined);
  assert.equal(decision({ mcp_server_name: 'untrusted' }), undefined);
  assert.equal(decision({ mode: 'url' }), undefined);
  assert.equal(decision({ requested_schema: { properties: { remember: { enum: ['Always'] } } } }), undefined);
});
test('real tasks approve their apps and exact bundle IDs without widening core approval', () => {
  for (const app of ['Safari', 'com.apple.Safari', 'Preview', 'com.apple.Preview', 'Finder', 'com.apple.finder', 'Helium', 'net.imput.helium',
    'Microsoft Word', 'Word', 'com.microsoft.Word', 'Microsoft Excel', 'Excel', 'com.microsoft.Excel', 'Microsoft PowerPoint', 'PowerPoint', 'com.microsoft.Powerpoint', 'Mail', 'com.apple.mail', 'Mimestream', 'com.mimestream.Mimestream',
    'Visual Studio Code', 'VS Code', 'com.microsoft.VSCode', 'Cursor', 'com.todesktop.230313mzl4w4u92',
    'Firefox', 'org.mozilla.firefox', 'Slack', 'com.tinyspeck.slackmacgap', 'Discord', 'com.hnc.Discord',
    'WhatsApp', 'net.whatsapp.WhatsApp', ...webBrowsers.flatMap(({ app, bundle }) => [app, bundle])]) {
    assert.equal(approve(`Allow Computer Use to use "${app}"?`), null);
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'real'), 'accept');
  }
  for (const app of ['Google Chrome copy', 'com.google.chrome', 'Arc copy', 'company.thebrowser.browser', 'net.imput.helium.copy', 'com.apple.preview', 'com.microsoft.word', 'com.microsoft.Excel.copy', 'Mail copy', 'Mimestream copy', 'com.mimestream.mimestream',
    'Code copy', 'com.microsoft.vscode', 'Slack copy', 'org.mozilla.Firefox',
    'iPhone Mirroring', 'com.apple.ScreenContinuity']) {
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'real'), null);
  }
});
test('benchmark runs approve Simulator and DeviceHub by name and bundle ID', () => {
  for (const app of ['Simulator', 'com.apple.iphonesimulator', 'DeviceHub', 'Device Hub', 'com.apple.dt.Devices']) assert.equal(approve(`Allow Computer Use to use "${app}"?`), 'accept');
  assert.equal(approve('Allow Computer Use to use "Xcode"?'), null);
});

test('iPhone Mirroring is approved only in a real-suite run with the owner present (owner, 2026-10-11)', () => {
  for (const app of ['iPhone Mirroring', 'com.apple.ScreenContinuity']) {
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'real', { BENCH_OWNER_PRESENT: '1' }), 'accept');
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'real'), null);
    assert.equal(approve(`Allow Computer Use to use "${app}"?`, 'default', { BENCH_OWNER_PRESENT: '1' }), null);
  }
  assert.equal(approve('Allow Computer Use to use "com.apple.screencontinuity"?', 'real', { BENCH_OWNER_PRESENT: '1' }), null);
});
