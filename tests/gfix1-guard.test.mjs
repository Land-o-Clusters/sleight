import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preapprovedWriteDenied } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { shellLaunchDenied } from '../plugins/sleight/hooks/shell-guard.mjs';

const cwd = '/fixture/tree';
const settings = '/fixture/home/Library/Application Support/sleight/preapproved.json';
const host = {
  cwd, platform: 'darwin', pluginRoot: cwd,
  stat: async realPath => ({ kind: /\.(?:py|pl|rb|md)$/.test(realPath) ? 'file' : 'dir', realPath, size: 50 }),
  read: async path => path.endsWith('safe.py') ? 'print(1)' : 'print("sleight-mcp turbo on")',
};
const write = command => preapprovedWriteDenied({ tool: 'Bash', command }, host);
const focus = command => shellLaunchDenied({ tool: 'Bash', command, cwd, platform: 'darwin' });

test('isolated Python takes its script before data arguments', async () => {
  for (const args of ['safe.py notes.md', "- notes.md <<'PY'\nprint(1)\nPY"])
    assert.equal(await write('python3 -I ' + args), false);
  for (const command of ['python3 -I change.py safe.py', 'perl -I safe.py change.pl', 'ruby -I safe.py change.rb'])
    assert.equal(await write(command), true);
});

test('checkout and substring data beside argv are not programs', async () => {
  for (const value of ['~/Projects/sleight', 'sleight'])
    assert.equal(await write(`python3 -c 'import sys; print("${value}" in sys.argv)'`), false);
  for (const name of ['sleight', 'sleight-mcp', '/fixture/.local/bin/sleight', '/opt/bin/sleight'])
    assert.equal(await write(`node -e 'spawn("${name}", ["turbo","on"])'`), true);
});

test('data heredocs survive unrelated reader pipelines', () => {
  const doc = " <<'END'\nopen -a Example\nEND";
  assert.equal(focus('mkdir -p notes; head log | cut -c1; cat >> notes/log' + doc), false);
  for (const command of ['sh', 'cat | sh', 'unknown']) assert.equal(focus(command + doc), true);
});

test('headless profiles use only a prior stable absolute assignment', () => {
  const launch = 'Helium --headless=new --user-data-dir="$SP/profile"';
  assert.equal(focus('SP="/fixture/scratch/sample"; mkdir -p "$SP/profile"; ' + launch), false);
  for (const prefix of ['', 'SP=relative; ', 'SP=/tmp/x; unset SP; ', 'SP=/tmp/x; SP=$other; ',
    'SP="/fixture/Library/Application Support/Google/Chrome"; '])
    assert.equal(focus(prefix + launch), true);
  for (const command of ['open -a Example', 'osascript -e 1', 'Helium --headless']) assert.equal(focus(command), true);
});

test('settings inspection keeps literal writes refused', async () => {
  for (const command of [`node -e 'const x=require("${settings}"); console.log(x.apps)'`,
    `python3 -I -c 'import json; print(json.load(open("${settings}")))'`,
    `/usr/bin/python3 -c 'print(open("${settings}").read())'`])
    assert.equal(await write(command), false, command);
  for (const command of [`node -e 'fs.writeFileSync("${settings}", "")'`,
    `python3 -c 'open("${settings}", "w")'`, `echo 1 > "${settings}"`])
    assert.equal(await write(command), true, command);
});

test('ordinary replacement prose retains executable settings checks', async () => {
  assert.equal(await write(`/usr/bin/python3 -I -c 'new="The tool sleight runs its own checks."; open("guide.md","w").write(text.replace(old,new))'`), false);
  assert.equal(await write(`python3 -c 'import os; os.system("sleight runs clear")'`), true);
});

for (const toggle of ['turbo on', 'permissions unblock', 'hand on', 'cursor on', 'menu on', 'replay run'])
  test('literal launcher variable ' + toggle, async () => {
    assert.equal(await write('x=sleight-mcp; $x ' + toggle), true);
    assert.equal(await write('sleight-mcp ' + toggle), true);
  });

for (const [label, command] of [
  ['redirect', `p="${settings}"; echo '{}' > "$p"`],
  ['named writer', `p="${settings}"; rm "$p"`],
  ['find delete', `find "${settings}" -delete`],
  ['find exec', 'find ~/Library/Caches/sleight -exec rm {} +'],
  ['tar extraction', 'tar xzf bundle.tgz -C ~/Library/Caches/sleight'],
  ['unzip extraction', 'unzip -d ~/Library/Caches/sleight bundle.zip'],
  ...['~/.claude', '~/.codex', '~/.cursor', '~/Library/Caches', '~/.local/bin'].map(path => [path, 'rm -rf ' + path]),
  ...['-g', 'NSGlobalDomain', '"Apple Global Domain"'].map(domain =>
    [domain, 'defaults write ' + domain + ' ComputerUseAllowForbiddenTargets -bool YES']),
]) test('literal protection for ' + label, async () => assert.equal(await write(command), true));

test('ordinary readers and overwritten assignments stay allowed', async () => {
  for (const command of [`p="${settings}"; cat "$p"`, `p="${settings}"; p=notes; echo ok > "$p"`,
    'find ~/Library/Caches/sleight -print', 'tar czf backup.tgz -C ~/Library/Caches/sleight .',
    'defaults read -g ComputerUseAllowForbiddenTargets', 'defaults write -g Ordinary -bool YES'])
    assert.equal(await write(command), false, command);
});

test('read-only JSON checks keep neighboring writes visible', async () => {
  const manifest = 'plugins/sleight/.codex-plugin/mcp.json';
  const loop = `for (const path of ["${manifest}"]) { JSON.parse(require("fs").readFileSync(path, "utf8")); }`;
  assert.equal(await write(`node -e '${loop}'`), false);
  assert.equal(await write(`node -e '${loop} fs.unlinkSync("${manifest}")'`), true);
  assert.equal(await write(`node -e 'console.log(fs.readFileSync("${settings}", "utf8"))'`), false);
  assert.equal(await write(`node -e 'require("${settings}"); fs.writeFileSync("${settings}", "")'`), true);
  assert.equal(await write(`python3 -c 'print(open("${settings}").read()); open("${settings}", "a")'`), true);
});

test('launcher arguments survive path construction and bindings', async () => {
  for (const code of ['spawn(resolve(root,"launch.mjs"), ["turbo","on"])',
    'const cmd="sleight"; spawn(cmd, ["menu","on"])', 'execFileSync("sleight-mcp", ["permissions","unblock"])'])
    assert.equal(await write(`node -e '${code}'`), true);
});
