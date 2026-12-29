import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { unsafeCommands, unownedTemps } from '../scripts/lib/lane-hygiene.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';

test('refuses process matching, recursive variable deletion and indirect shell invocations', () => {
  assert.deepEqual(unsafeCommands([
    '#!/bin/sh', 'command /usr/bin/pkill -TERM -fx demo', '/usr/bin/killall -- demo',
    'rm -f -R -- "$outside/subdir"', 'trap \'rm -rf "$elsewhere"\' EXIT',
    'echo "rm -rf $outside"', 'dir=$(mktemp -d /tmp/lane.XXXXXX) || exit 1',
    'dir=$outside', 'rm --recursive --force "$dir"',
    'echo "$(/usr/bin/pkill --full demo)"',
  ].join('\n'), 'fixture.sh').map(issue => issue.rule), [
    'PROCESS_PATTERN', 'PROCESS_NAME', 'UNOWNED_RECURSIVE_REMOVE', 'UNOWNED_RECURSIVE_REMOVE',
    'UNOWNED_RECURSIVE_REMOVE', 'PROCESS_PATTERN',
  ]);
  assert.deepEqual(unsafeCommands([
    'dir=$(mktemp -d /tmp/lane.XXXXXX) || exit 1', 'trap \'rm -rf -- "$dir"\' EXIT',
  ].join('\n'), 'fixture.sh'), []);
  assert.deepEqual(unsafeCommands([
    "import { execFile as run, execSync } from 'node:child_process';",
    "run('/usr/bin/pkill', ['-f', name]);",
    "execSync(\x60rm -rf \"\x24{candidate}\"\x60);",
    "const example = 'killall demo';",
    "run('/bin/sh', ['-c', 'killall demo']);",
    "run('rm', ['-r', '-f', '--', candidate]);",
  ].join('\n'), 'fixture.mjs').map(issue => issue.rule), [
    'PROCESS_PATTERN', 'UNOWNED_RECURSIVE_REMOVE', 'PROCESS_NAME', 'UNOWNED_RECURSIVE_REMOVE',
  ]);
});

test('requires the allocated directory to belong to the cleanup helper', () => {
  const source = readFileSync(new URL('./fixtures/lane-temp-source.fixture', import.meta.url), 'utf8');
  assert.deepEqual(unownedTemps(source, 'tests/nested/example.test.mjs').map(issue => issue.line), [5]);
});

test('a mutation requires one literal match, including overlapping matches', () => {
  assert.equal(replaceOnce('a needle b', 'needle', '$&'), 'a $& b');
  for (const [source, anchor] of [['a', 'needle'], ['aaaa', 'aa'], ['needle + needle', 'needle'], ['a', '']])
    assert.throws(() => replaceOnce(source, anchor, 'replacement'), /exactly one/);
  assert.equal(replaceOnce('one\nentry', /^entry$/m, 'changed'), 'one\nchanged');
  assert.throws(() => replaceOnce('entry\nentry', /^entry$/m, 'x'), /exactly one/);
});
