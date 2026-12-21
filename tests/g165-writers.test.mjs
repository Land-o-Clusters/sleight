import assert from 'node:assert/strict';
import test from 'node:test';
import { preapprovedWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { writeCases, writeForms } from './fixtures/gd3-write-cases.mjs';
import { cases, allows } from './fixtures/gd4-write-cases.mjs';
import { writerCases, nestedCases } from './fixtures/gd6-review-bank.mjs';

const target = '"~/Library/Application Support/sleight/hand.json"';
const dir = '"~/Library/Application Support/sleight"';
const deny = (command, tool = 'Bash', platform = 'darwin') =>
  preapprovedWriteTarget({ tool, command }, { platform, cwd: '/fixture/project' });
for (const [name, commands, refused] of [
  ['GD3 writers', writeCases, true],
  ['GD4 wrapped writers and destinations', cases.map(row => row.command), true],
  ['GD6 writers', writerCases, true],
  ['GD6 nested commands', nestedCases, true],
  ['GD3 and GD4 ordinary commands', [...allows, ...writeForms.map(form => form('/tmp/ordinary'))], false],
  ['GD5, GD7 and hot162 literal writes', [
    'base64 -d <<< ZWNobwo= | sh',
    'cat <<EOF\nnotes\nEOF\necho x > ' + target,
    'echo x > ~/Library/Application\\ Support/sleight/[h]and.json',
    'echo "export SLEIGHT_ACTION_LOG=1" >> ~/.zprofile',
    'd=~/Library/Caches/sleight; rm -rf "$d"',
    'd=~/.claude/plugins/cache/sleight/sleight; rm -rf "$d"',
    'x=sleight-mcp; $x allow add Example low',
    'rm -rf ~/.claude/plugins',
    'find ' + dir + " -name '*.json' -delete",
    'unzip -oqd' + dir + ' a.zip', '7z x a -o' + dir, 'tar -cf ' + target + ' src',
    'zip ' + target + ' x', 'pax -w -f ' + target + ' x',
    'gshuf -o ' + target + ' a', 'gcsplit a 1 -f ' + target, 'grmdir ' + dir,
    'glink x ' + target, 'gpatch ' + target + ' < x', 'gawk -i inplace 1 ' + target,
    ...['--etag-save', '--hsts', '--alt-svc', '--ssl-sessions'].map(flag => 'curl ' + flag + ' ' + target + ' u'),
    ...['--hsts-file', '--warc-file', '--rejected-log'].map(flag => 'wget ' + flag + '=' + target + ' u'),
  ], true],
  ['ordinary reads of protected inputs', [
    'uniq ' + target, 'sort ' + target, 'base64 -d < a | wc -c',
    'tar czf backup.tgz -C ' + dir + ' .', 'cat ' + target,
  ], false],
]) test(name, async t => {
  const misses = [];
  for (const command of commands) if (Boolean(await deny(command)) !== refused) misses.push(command);
  t.diagnostic(misses.length + ' mismatches in ' + commands.length);
  assert.deepEqual(misses.slice(0, 10), []);
});

test('Windows helper writes stay blocked on both shell surfaces', async () => {
  const path = 'C:/fixture/AppData/Local/sleight/turbo-host/host.exe';
  for (const tool of ['PowerShell', 'Bash']) {
    assert.ok(await deny('echo x > ' + path, tool, 'win32'));
    assert.ok(await deny('rm ' + path, tool, 'win32'));
    assert.equal(await deny('cat ' + path, tool, 'win32'), undefined);
  }
});
