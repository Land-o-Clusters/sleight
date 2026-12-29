import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

function fixture(t) {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-node-')));
  for (const name of ['bin', 'lib', 'old', 'current']) mkdirSync(join(dir, name));
  const launcher = join(dir, 'bin/sleight-mcp');
  writeFileSync(launcher, readFileSync(new URL('../plugins/sleight/bin/sleight-mcp', import.meta.url)));
  // Isolate PATH from installed Nodes and the macOS fallback directories.
  writeFileSync(join(dir, 'bin/uname'), '#!/bin/sh\necho Linux\n', { mode: 0o700 });
  symlinkSync('/usr/bin/dirname', join(dir, 'bin/dirname'));
  writeFileSync(join(dir, 'old/node'), `#!/bin/sh
case "$1" in
  -e) echo v20.19.0 ;;
  --version) echo v20.19.0; exit 0 ;;
esac
echo "No such built-in module: node:sqlite" >&2
exit 1
`, { mode: 0o700 });
  symlinkSync(process.execPath, join(dir, 'current/node'));
  writeFileSync(join(dir, 'lib/launch.mjs'), "import { DatabaseSync } from 'node:sqlite'; console.log(process.argv[2]);");
  return { dir, launcher };
}

for (const fallback of [true, false]) test('the launcher skips Node without sqlite, later Node ' + fallback, { skip: process.platform === 'win32' }, t => {
  const { dir, launcher } = fixture(t);
  const result = spawnSync('/bin/sh', [launcher, '--doctor'], { timeout: 60000, killSignal: 'SIGKILL', encoding: 'utf8', env: {
    SLEIGHT_CHATGPT_APP: join(dir, 'absent'), PATH: [dir + '/bin', dir + '/old', ...fallback ? [dir + '/current'] : []].join(':') } });
  if (fallback) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '--doctor');
  } else {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Install Node 25 or later/);
    assert.match(result.stderr, /Node v20\.19\.0.*too old/);
  }
  assert.doesNotMatch(result.stderr, /No such built-in module/);
});

test('the bundled Node starts the relay without a probe', { skip: process.platform === 'win32' }, t => {
  const { dir, launcher } = fixture(t);
  const bin = join(dir, 'ChatGPT.app/Contents/Resources/cua_node/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'node'), '#!/bin/sh\necho "$1" >> "$LOG"\n', { mode: 0o700 });
  const log = join(dir, 'calls');
  const result = spawnSync('/bin/sh', [launcher, 'setup'], { timeout: 60000, killSignal: 'SIGKILL', env: {
    PATH: dir + '/bin', SLEIGHT_CHATGPT_APP: join(dir, 'ChatGPT.app'), LOG: log } });
  assert.equal(result.status, 0);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [dir + '/bin/../lib/launch.mjs']);
});

test('a version manager shim can find its manager and home without loader settings in the probe', { skip: process.platform === 'win32' }, t => {
  const { dir, launcher } = fixture(t);
  writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\nexec fixture-manager "$@"\n', { mode: 0o700 });
  writeFileSync(join(dir, 'bin/fixture-manager'), `#!/bin/sh
[ -n "$HOME" ] && [ "$MANAGER_HOME" = "$HOME" ] || exit 2
if [ "$1" = -e ]; then
  [ -z "$NODE_OPTIONS$NODE_PATH" ] || exit 3
  echo probe >> "$HOME/calls"
else
  [ "$NODE_OPTIONS" = --no-warnings ] && [ "$NODE_PATH" = "$HOME" ] || exit 4
fi
exec "$HOME/current/node" "$@"
`, { mode: 0o700 });
  const result = spawnSync('/bin/sh', [launcher, '--doctor'], { timeout: 60000, killSignal: 'SIGKILL', encoding: 'utf8', env: {
    PATH: dir + '/bin', HOME: dir, MANAGER_HOME: dir, NODE_OPTIONS: '--no-warnings', NODE_PATH: dir,
    SLEIGHT_CHATGPT_APP: join(dir, 'absent') } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), 'probe\n');
  assert.equal(result.stdout.trim(), '--doctor');
});

test('session skips a shim that needs the caller PATH and starts the next Node', { skip: process.platform === 'win32' }, t => {
  const { dir, launcher } = fixture(t);
  writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\nexec fixture-manager "$@"\n', { mode: 0o700 });
  writeFileSync(join(dir, 'bin/fixture-manager'), '#!/bin/sh\nexec "$HOME/current/node" "$@"\n', { mode: 0o700 });
  const result = spawnSync('/bin/sh', [launcher, 'session'], { timeout: 60000, killSignal: 'SIGKILL', encoding: 'utf8', env: {
    PATH: dir + '/bin:' + dir + '/current', HOME: dir, SLEIGHT_CHATGPT_APP: join(dir, 'absent') } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'session');
});
