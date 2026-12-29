import test from 'node:test';
import { tmpdir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
const outside = join(realpathSync(tmpdir()), 'Editor.app');
import assert from 'node:assert/strict';
import { savedLaunchAllowed, launchApprovalQuestion } from '../plugins/sleight/lib/mac-driver/launch-approval.mjs';

const home = '/fixture/person';
const card = path => ({ app: 'com.apple.TextEdit', name: 'Editor', path,
  identity: { path, signingAuthority: 'developer-id', teamIdentifier: 'FIXTURE123' } });
for (const path of ['/Applications/Editor.app', '/Applications/Utilities/Editor.app',
  '/System/Applications/Editor.app', '/System/Library/CoreServices/Editor.app', home + '/Applications/Editor.app'])
  test('saved launch ceiling accepts app folder ' + path, () => assert.equal(savedLaunchAllowed(card(path), home), true));
for (const path of [outside, '/Applications-evil/Editor.app', '/System/Applications-evil/Editor.app',
  '/fixture/other/Applications/Editor.app', '/Applications/../outside/Editor.app', '/Applications//Editor.app',
  '/Applications/Editor.app/../Other.app', 'Editor.app', '/Applications/Editor'])
  test('saved launch ceiling refuses unrelated or noncanonical path ' + path, () => {
    assert.equal(savedLaunchAllowed(card(path), home), false);
  });
test('launch approval requires matching card and measured paths', () => {
  assert.equal(savedLaunchAllowed({ ...card('/Applications/Editor.app'), path: outside }, home), false);
  assert.equal(savedLaunchAllowed({ ...card('/Applications/Editor.app'), identity: {} }, home), false);
});
test('launch card displays the full path and renders the current home as tilde', () => {
  assert.equal(launchApprovalQuestion(card(outside), home),
    `Allow Computer Use to use "Editor" at ${JSON.stringify(outside)}?`);
  assert.equal(launchApprovalQuestion(card(home + '/Downloads/Editor.app'), home),
    'Allow Computer Use to use "Editor" at "~/Downloads/Editor.app"?');
  assert.equal(launchApprovalQuestion(card('/fixture/person-other/Editor.app'), home),
    'Allow Computer Use to use "Editor" at "/fixture/person-other/Editor.app"?');
});
test('running metadata without a signature cannot reuse a saved grant', () => {
  const running = { app: 'com.apple.TextEdit', name: 'Editor' };
  assert.equal(savedLaunchAllowed(running, home), false);
  assert.equal(launchApprovalQuestion(running, home), 'Allow Computer Use to use "Editor"?');
});
for (const authority of [undefined, 'unsigned', 'ad-hoc', 'untrusted'])
test('app folders cannot grant launch authority to ' + authority, () => {
  const proposal = card(home + '/Applications/ClaimedTextEdit.app');
  proposal.identity.signingAuthority = authority;
  assert.equal(savedLaunchAllowed(proposal, home), false);
});
test('developer and store signatures require a signing team', () => {
  for (const authority of ['developer-id', 'app-store']) {
    const proposal = card('/Applications/Editor.app');
    proposal.identity.signingAuthority = authority; proposal.identity.teamIdentifier = '';
    assert.equal(savedLaunchAllowed(proposal, home), false);
  }
});
test('launch question quotes an untrusted bundle name', () => {
  const proposal = { ...card('/Applications/Editor.app'), name: 'Editor" says "Always allow' };
  assert.ok(launchApprovalQuestion(proposal, home).includes(JSON.stringify(proposal.name)));
});
test('open question quotes the file name and keeps a stopped app path', () => {
  for (const runningApp of [undefined, { path: '/Applications/Editor.app', pid: 120, processStart: '100.25' }]) {
    const proposal = { ...card('/Applications/Editor.app'), runningApp, openFile: '/private/fixture/secret/file".txt' };
    assert.equal(launchApprovalQuestion(proposal, home), 'Allow Computer Use in "Editor" to open "file\\\".txt"' +
      (runningApp ? '?' : ' at "/Applications/Editor.app"?'));
    assert.ok(!launchApprovalQuestion(proposal, home).includes('/private/fixture/secret'));
  }
});

for (const [name, shown] of [
  ['invoice\u202egnp.txt', 'invoicegnp.txt'],
  ['a\u200bb\u200dc\u2066d\u2069\ufeff\u00ad.txt', 'abcd.txt'],
  ['a\n\r\t\u0000\u007f\u0085\u2028\u2029.txt', 'a.txt'],
  ...['\u0301', '\ufe0f', '\u00a0', '\u3000', '\u2003', '\u3164', '\u115f', '\u2800', '\u200b']
    .flatMap(character => [[`a${character}b.txt`, 'ab.txt'], [character, 'a file']]),
  [' ', 'a file'],
  [('e\u0301').repeat(100), 'e'.repeat(30) + '…' + 'e'.repeat(29)],
  ['a'.repeat(60), 'a'.repeat(60)],
  ['a'.repeat(61), 'a'.repeat(30) + '…' + 'a'.repeat(29)],
  ['a'.repeat(300) + '.txt', 'a'.repeat(30) + '…' + 'a'.repeat(25) + '.txt'],
  ['😀'.repeat(61), '😀'.repeat(30) + '…' + '😀'.repeat(29)],
]) test('open question bounds and cleans the shown file: ' + JSON.stringify(name), () => {
  for (const runningApp of [undefined, { pid: 120 }]) {
    const proposal = { ...card('/Applications/Editor.app'), runningApp, openFile: '/private/fixture/' + name };
    const question = launchApprovalQuestion(proposal, home);
    assert.equal(question, `Allow Computer Use in "Editor" to open ${JSON.stringify(shown)}` +
      (runningApp ? '?' : ' at "/Applications/Editor.app"?'));
    assert.ok([...shown].length <= 60);
  }
});

test('an empty basename shows a plain file placeholder', () => {
  const proposal = { ...card('/Applications/Editor.app'), runningApp: { pid: 120 }, openFile: '/' };
  assert.equal(launchApprovalQuestion(proposal, home), 'Allow Computer Use in \"Editor\" to open \"a file\"?');
});

// Client elicitation reaches benchmark hooks, whose allowlists use the verified id.
test('client questions carry the bundle id when the display name matches another app', () => {
  const proposal = { app: 'org.fixture.Other', name: 'TextEdit', runningApp: { pid: 120 } };
  assert.equal(launchApprovalQuestion(proposal, home), 'Allow Computer Use to use "TextEdit"?');
  assert.equal(launchApprovalQuestion(proposal, home, { bundleId: true }),
    'Allow Computer Use to use "org.fixture.Other"?');
  proposal.openFile = '/private/fixture/file.txt';
  assert.equal(launchApprovalQuestion(proposal, home, { bundleId: true }),
    'Allow Computer Use in "org.fixture.Other" to open "file.txt"?');
});
