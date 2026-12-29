import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { linkCommand, resolveShimLauncher } from '../plugins/sleight/lib/settings-link.mjs';
import { settingsRefusal } from '../plugins/sleight/lib/person-gate.mjs';
import { createReplNodeSelector } from '../plugins/sleight/lib/repl/node.mjs';

const homeFor = t => registerTemp(t, trackTemp(fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'sleight-node-home-')))));
const managers = ['.nvm/versions/node/v26.1.0', '.local/share/mise/installs/node/26.1.0',
  '.volta/tools/image/node/26.1.0', 'Library/Application Support/fnm/node-versions/v26.1.0/installation'];
const wrapper = home => {
  const source = fs.readFileSync(new URL('../plugins/sleight/bin/sleight-mcp', import.meta.url), 'utf8')
    .replace('/opt/homebrew/bin/node /usr/local/bin/node', '"/absent/node"')
    .replace('OS_HOME="$(sleight_os_home)"', 'OS_HOME="' + home + '"');
  return spawnSync('/bin/sh', ['-c', source], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    env: { PATH: '/usr/bin:/bin', SLEIGHT_CHATGPT_APP: path.join(home, 'absent') } });
};
test('a missing Node names a usable version and source', { skip: process.platform === 'win32' }, t => {
  const result = wrapper(homeFor(t));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Node 25 or later.*nodejs.org or Homebrew/);
});
for (const manager of managers) {
  test('GUI launcher finds a safe Node in ' + manager, { skip: process.platform !== 'darwin' }, t => {
    const home = homeFor(t), file = path.join(home, manager, 'bin/node');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '#!/bin/sh\nprintf "%s" "$0"\n', { mode: 0o755 });
    const result = wrapper(home);
    assert.equal(result.stdout, file, result.stderr);
    fs.chmodSync(file, 0o777);
    assert.equal(wrapper(home).status, 1);
  });
  test('an old relay can find a worker in ' + manager, t => {
    const home = homeFor(t), file = path.join(home, manager, 'bin/node');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '', { mode: 0o755 });
    const select = createReplNodeSelector({ platform: 'darwin', env: {}, home: () => home,
      node: { execPath: '/old', version: 'v22.0.0', allowedNodeEnvironmentFlags: new Set() },
      realpath(candidate) { if (candidate === file) return file; throw Error('missing'); },
      magic: () => Buffer.from('cffaedfe', 'hex'),
      exec: () => JSON.stringify({ version: 'v26.1.0', permission: true, net: true }) });
    assert.equal(select()?.execPath, file);
  });
}
for (const [host, old, next] of [['codex', '2.0.9', '2.0.10'], ['cursor', 'ff001122', 'aa998877']]) {
  test('link follows updates in the recorded ' + host + ' cache only', async t => {
    const home = homeFor(t), cache = path.join(home, '.' + host, 'plugins/cache/sleight/sleight');
    const recorded = path.join(cache, old);
    const make = name => {
      const root = path.join(cache, name);
      fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(root, '.claude-plugin'));
      fs.writeFileSync(path.join(root, '.claude-plugin/plugin.json'), '{"name":"sleight"}');
      const bin = path.join(root, 'bin/sleight-mcp');
      fs.writeFileSync(bin, '#!/bin/sh\nprintf "%s" "$0"\n', { mode: 0o700 });
      return bin;
    };
    const before = make(old);
    assert.equal(await linkCommand('link', [], { home, recorded, automatic: true, env: {}, ask: () => true, out() {} }), 0);
    fs.utimesSync(recorded, 1, 1);
    const after = make(next);
    const resolve = () => resolveShimLauncher({ fs, path, home, recorded });
    assert.equal(resolve(), after);
    fs.chmodSync(after, 0o777);
    assert.equal(resolve(), before);
    fs.chmodSync(after, 0o700);
    fs.rmSync(recorded, { recursive: true });
    assert.equal(resolve(), after);
    const result = spawnSync(path.join(home, '.local/bin/sleight'), ['menu'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
      env: { PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', SLEIGHT_CHATGPT_APP: path.join(home, 'absent') } });
    assert.equal(result.stdout, after, result.stderr);
  });
}
test('a refused editor terminal names Terminal.app and keeps the refusal', () => {
  const tty = { isTTY: true };
  assert.match(settingsRefusal(['menu'], { platform: 'darwin', stdin: tty, stdout: tty, env: {},
    ancestors: () => ({ ok: false, reason: 'unknown ancestor' }) }), /Terminal\.app/);
});
