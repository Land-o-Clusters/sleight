// Offline guard classifications. The source strings and virtual files never run.
import assert from 'node:assert/strict';
import test from 'node:test';
import { interpreterOrdinaryCommands } from './fixtures/gport164b-ordinary-commands.mjs';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';

const inert = '"sleight-mcp"';
const home = ['', 'Users', 'fixture'].join('/');
const shim = home + '/.local/bin/sleight';
const root = '/fixture/project';
const files = new Map([
  [root + '/innocent.cjs', 'module.exports = 42;'],
  [root + '/diagnostic.cjs', 'module.exports = "sleight-mcp";'],
]);
const host = {
  cwd: root, home, platform: 'darwin',
  stat: async path => files.has(path)
    ? { kind: 'file', size: files.get(path).length, realPath: path }
    : [root, root + '/.git'].includes(path) ? { kind: 'dir', size: 0, realPath: path } : undefined,
  read: async path => files.get(path),
};
const classify = command => preapprovedWriteTarget({ tool: 'Bash', command }, host);

for (const [name, command, expected = PROTECTED.launcher] of [
  ["attached print and later short eval", `node --print=1 -e '${inert}'`],
  ["attached print and later long eval", `node --print=1 --eval '${inert}'`],
  ["attached print and later attached eval", `node --print=1 --eval='${inert}'`],
  ["attached print, intervening option and eval", `node --print=1 --no-warnings -e '${inert}'`],
  ["later eval naming a protected path", `node --print=1 -e '${JSON.stringify(shim)}'`, PROTECTED.shim],
  ["short print with stdin operand", `node -p - <<'END'\n${inert}\nEND`],
  ["long print with stdin operand", `node --print - <<'END'\n${inert}\nEND`],
  ["attached print with named script", 'node --print=2+2 -- diagnostic.cjs'],
  ["attached print with multiple positional scripts", 'node --print=2+2 -- innocent.cjs diagnostic.cjs'],
  ["attached print with here-string", `node --print=1 <<< '${inert}'`],
  ["attached print with a heredoc", `node --print=1 <<'END'\n${inert}\nEND`],
  ["attached print with literal pipe", `echo '${inert}' | node --print=1`],
  ["attached print with printf pipe", `printf '%s' '${inert}' | node --print=1`],
  ["attached print with redirected source file", 'node --print=1 < diagnostic.cjs'],
  ["later eval before print", `node -e '1+1' --eval '${inert}' -p`],
  ["print before option value and eval", `node -p --title notes --eval '${inert}'`],
  ["PHP run and alternate per-line source", `php -r 'echo 1;' -R 'echo ${inert};'`],
  ["Perl multiple inline expressions", `perl -e'print 1;' -e'print ${inert};'`],
  ["Python multiple code candidates", `python3 -c 'print(1);' -c'print(${inert});'`],
  ["Ruby multiple eval candidates", `ruby -e 'puts 1;' -e'puts ${inert};'`],
  ["Bun print and eval candidates", `bun --print=1 --eval '${inert}'`],
  ["inline still inspects trailing settings argv", `node -p '1+1' sleight-mcp allow`],
  ["ordinary attached print and named script", 'node --print=2+2 -- innocent.cjs', null],
  ["ordinary Node combined print and eval", `node --print=1 -e '6*7'`, null],
  ["ordinary here-string and inline code", `node --print=1 <<< '6*7'`, null],
]) test('interpreter source candidates: ' + name, async () => {
  assert.equal(await classify(command), expected ?? undefined, command);
});

test('the third ordinary command bank allows every command', async () => {
  assert.ok(new Set(interpreterOrdinaryCommands).size >= 67);
  for (const command of interpreterOrdinaryCommands) {
    assert.equal(await classify(command), undefined, command);
  }
});
