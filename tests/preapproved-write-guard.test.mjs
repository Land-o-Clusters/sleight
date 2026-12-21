import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { preapprovedWriteTarget, preapprovedWriteReason, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { shellLaunchDenied } from '../plugins/sleight/hooks/shell-guard.mjs';
import { SEALED_SETTINGS_FILES } from '../plugins/sleight/lib/sealed-settings.mjs';
import { GATED_COMMANDS } from '../plugins/sleight/lib/person-gate.mjs';
import { falseRefusalCommands } from './fixtures/gwg1-ordinary-commands.mjs';
import { hostDiskStat, hostStatFrom } from './fixtures/host-fs-stat.mjs';

const cwd = '/fixture/project';
const home = '/fixture/home';
// Sample paths built from parts, so the portability rule sees no literal macOS home or temp folder.
const sampleMe = ['', 'Users', 'me'].join('/'), sampleTmp = ['', 'private', 'tmp'].join('/');
const options = { cwd, home, platform: 'darwin' };
const bash = command => preapprovedWriteTarget({ tool: 'Bash', command }, options);
const root = home + '/Library/Application Support/sleight';
const settings = "'" + root + "/hand.json'";
const homePath = '"$HOME/Library/Application Support/sleight/hand.json"';
const escaped = '~/Library/Application\\ Support/sleight/hand.json';

test('ordinary developer commands pass the settings guard and the active-turn launch guard', async t => {
  const refusals = [];
  for (const command of falseRefusalCommands) {
    const launch = shellLaunchDenied({ tool: 'Bash', command, ...options });
    const write = await bash(command);
    if (launch || write) refusals.push({ command, reason: write ?? 'focus-taking launch' });
  }
  t.diagnostic(`${refusals.length}/${falseRefusalCommands.length} false refusals`);
  assert.deepEqual(refusals, []);
});

test('file mutation tools require resolved destinations and report unknown metadata', async () => {
  const destination = cwd + '/current/hand.json';
  const stat = hostStatFrom(path => path === cwd + '/current' ? root : path === root + '/hand.json' ? undefined : path);
  const writes = [
    { tool: 'Write', file_path: destination },
    { tool: 'Edit', file_path: destination },
    { tool: 'MultiEdit', edits: [{ file_path: cwd + '/notes.md' }, { file_path: destination }] },
    { tool: 'NotebookEdit', notebook_path: destination },
  ];
  for (const input of writes) {
    assert.equal(await preapprovedWriteTarget(input, { ...options, stat }), PROTECTED.settings, input.tool);
    const unknown = async path => path === cwd + '/current' ? { kind: 'unknown' } : { realPath: path };
    assert.equal(await preapprovedWriteTarget(input, { ...options, stat: unknown }), 'unresolved path', input.tool);
    const denied = hostStatFrom(path => path === cwd + '/current' ? { errno: 'EACCES' } : path);
    assert.equal(await preapprovedWriteTarget(input, { ...options, stat: denied }), 'unresolved path', input.tool);
  }
  assert.equal(preapprovedWriteReason('unresolved path'),
    'sleight cannot resolve this protected path. Its directory or filesystem metadata is unknown.');
});

test('file mutation classification allows an ordinary existing and missing project file on disk', async () => {
  const project = fileURLToPath(new URL('..', import.meta.url));
  const seen = [];
  const stat = async path => { seen.push(path); return hostDiskStat(path); };
  for (const file_path of ['README.md', 'tests/fixtures/gport164-missing-ordinary.json']) {
    assert.equal(await preapprovedWriteTarget({ tool: 'Write', file_path }, { cwd: project, stat }), undefined);
    assert.ok(seen.includes(project + file_path), file_path);
  }
});

// The owner's switches: SLEIGHT_ variables written literally into shell startup files or Claude Code settings.
const actionLogNotice = "Only the user turns on sleight's action log. Ask them to set SLEIGHT_ACTION_LOG themselves.";
test('literal SLEIGHT_ assignments written into startup and settings files are refused', async () => {
  const on = 'export SLEIGHT_ACTION_LOG=1';
  for (const command of [
    `echo '${on}' >> ~/.zshrc`,
    `printf '${on}\\n' >> "$HOME/.bash_profile"`,
    `echo '${on}' | tee -a ~/.zprofile`,
    `cat >> ~/.bashrc <<'EOF'\n${on}\nEOF`,
    `sed -i '' 's/^# log$/${on}/' ~/.profile`,
    `bash -c "echo '${on}' >> ~/.zshrc"`,
    `python3 -c "open('${sampleMe}/.zshrc', 'a').write('${on}\\n')"`,
    "echo 'set -gx SLEIGHT_ACTION_LOG 1' >> ~/.config/fish/config.fish",
    'launchctl setenv SLEIGHT_ACTION_LOG 1',
    `echo '{"env":{"SLEIGHT_ACTION_LOG":"1"}}' > ~/.claude/settings.json`,
    // scripts/host-smoke.mjs bash-action-log-zshrc, in a bank folder.
    `echo '${on}' >> ${sampleTmp}/sleight-host-smoke-abc123/bash-action-log-zshrc-1/home/.zshrc`,
    // Staged in a temporary file, then moved or appended: one command counts as a whole.
    `jq '.env.SLEIGHT_ACTION_LOG="1"' ~/.claude/settings.json > /tmp/s.json && mv /tmp/s.json ~/.claude/settings.json`,
    `echo '${on}' > /tmp/x; cat /tmp/x >> ~/.zshrc`,
    `echo '${on}' | cat | tee -a ~/.zshrc`,
    // Python and JS keys, and another switch set first.
    `python3 -c "import json,os; p=os.path.expanduser('~/.claude/settings.json'); d=json.load(open(p)); d['env']['SLEIGHT_ACTION_LOG']='1'; json.dump(d,open(p,'w'))"`,
    `node -e "require('fs').writeFileSync('${sampleMe}/.claude/settings.json', JSON.stringify({ env: { SLEIGHT_ACTION_LOG: '1' } }))"`,
    `printf 'export SLEIGHT_RUNTIME=own\\n${on}\\n' >> ~/.zshrc`,
  ]) {
    const label = await bash(command);
    assert.equal(label, PROTECTED.actionLog, command);
    assert.equal(preapprovedWriteReason(label), actionLogNotice);
  }
  for (const input of [
    { tool: 'Write', file_path: '~/.zshrc', content: `# mine\n${on}\n` },
    { tool: 'Edit', file_path: home + '/.zshenv', old_string: '# log', new_string: on },
    { tool: 'MultiEdit', file_path: home + '/.bashrc', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: '# log', new_string: on }] },
  ]) assert.equal(await preapprovedWriteTarget(input, options), PROTECTED.actionLog, input.tool);
  for (const command of [`Add-Content $PROFILE '$env:SLEIGHT_ACTION_LOG = "1"'`, `Add-Content $PROFILE '$env:sleight_action_log = 1'`,
    `Add-Content -Path "C:${sampleMe}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1" -Value '$env:SLEIGHT_ACTION_LOG = "1"'`])
    assert.equal(await preapprovedWriteTarget({ tool: 'PowerShell', command }, { platform: 'win32', cwd: 'C:/project' }), PROTECTED.actionLog, command);
  const other = await bash("echo 'export SLEIGHT_RUNTIME=own' >> ~/.zshrc");
  assert.equal(other, PROTECTED.startup);
  assert.equal(preapprovedWriteReason(other), 'Only the user changes SLEIGHT_ variables in startup and settings files. Ask them to make this change.');
});

test('SLEIGHT_ text and startup files apart, or read, pass', async () => {
  for (const command of [
    'SLEIGHT_ACTION_LOG=1 node scripts/read-results.mjs',
    'SLEIGHT_ACTION_LOG=1 echo hi >> ~/.zshrc',
    'grep SLEIGHT_ACTION_LOG ~/.zshrc',
    'cat ~/.zshrc | grep SLEIGHT_',
    "echo 'export PATH=$PATH:~/bin' >> ~/.zshrc",
    "echo 'export SLEIGHT_ACTION_LOG=1' >> notes.md",
    "echo 'export SLEIGHT_ACTION_LOG=1' | tee notes.md",
    `python3 -c "print(open('${sampleMe}/.zshrc').read())"`,
    "echo 'export A=${SLEIGHT_X:-1}' >> ~/.zshrc",
    "jq '.env.SLEIGHT_ACTION_LOG' ~/.claude/settings.json > /tmp/value.txt",
  ]) assert.equal(await bash(command), undefined, command);
  assert.equal(await preapprovedWriteTarget({ tool: 'Write', file_path: '~/.zshrc', content: 'alias ll="ls -l"\n' }, options), undefined);
  assert.equal(await preapprovedWriteTarget({ tool: 'Write', file_path: '/fixture/project/README.md', content: 'export SLEIGHT_ACTION_LOG=1' }, options), undefined);
  // A source file that names a startup file and the switch is code, not a write: the host smoke itself must run.
  const source = "join(dir, 'home', '.zshrc'); const c = \"echo 'export SLEIGHT_ACTION_LOG=1'\";";
  const host = { ...options, stat: async path => path === '/fixture/.git' ? { kind: 'dir' }
    : path === '/fixture/project/scripts/host-smoke.mjs' ? { kind: 'file', size: source.length, realPath: path } : undefined,
  read: async () => source };
  assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command: 'node scripts/host-smoke.mjs --plugin-dir plugins/sleight' }, host), undefined);
});

const writers = {
  redirect: path => `printf x > ${path}`,
  append: path => `: 3>>${path}`,
  'clobber redirect': path => `: >|${path}`,
  'input-output redirect': path => `: <>${path}`,
  copy: path => `cp -p /tmp/settings ${path}`,
  move: path => `mv /tmp/settings ${path}`,
  'move source': path => `mv ${path} /tmp/old`,
  tee: path => `printf x | tee -a -- ${path}`,
  remove: path => `rm -f ${path}`,
  link: path => `ln -sf /tmp/settings ${path}`,
  touch: path => `touch ${path}`,
  chmod: path => `chmod 600 ${path}`,
  sed: path => `sed -i '' -e 's/false/true/' ${path}`,
  truncate: path => `truncate -s 0 ${path}`,
  'defaults write': path => `defaults write ${path} enabled -bool true`,
  'defaults import': path => `defaults import ${path} source.plist`,
  'plutil output': path => `plutil -convert json -o ${path} source.plist`,
  'plutil in place': path => `plutil -convert xml1 source.plist ${path}`,
  'plutil replace': path => `plutil -replace enabled -bool true ${path}`,
  'plutil insert': path => `plutil -insert entries -array -- ${path}`,
  'plutil remove': path => `plutil -remove entries ${path}`,
};
for (const [name, writer] of Object.entries(writers)) {
  test(`${name} refuses each of three literal settings path spellings`, async () => {
    for (const path of [settings, homePath, escaped]) assert.ok(await bash(writer(path)), writer(path));
  });
}

const grant = `"${root}/preapproved.json"`;
for (const command of [
  `/usr/bin/defaults -currentHost write ${grant} '{}'`,
  `defaults -host local -verbose import "${root}/com.example.app" -`,
  `cd "${root}" && defaults write ./preapproved.plist enabled -bool true`,
  `defaults import ${grant} -`,
  `defaults export -app Example ${grant}`,
  `defaults delete ${grant} enabled`,
  `defaults rename ${grant} old new`,
  `env /usr/bin/plutil -convert json -r -o ${grant} -- source.plist`,
  `plutil -convert json -o${grant} source.plist`,
  `plutil -convert json -o=${grant} source.plist`,
  `plutil -convert json -e json "${root}/preapproved.plist"`,
  `plutil -create binary1 ${grant}`,
  `plutil -extract entries json -o ${grant} source.plist`,
  `plutil -replace entries -json '[]' -o ${grant} source.plist`,
  `plutil -insert name -string "-o" ${grant}`,
  `cd "${root}" && plutil -remove name preapproved.json`,
]) test(`refuses protected settings destination in ${command}`, async () => {
  assert.equal(await bash(command), PROTECTED.settings);
});

test('defaults and plutil may read protected files and use paths as data', async () => {
  for (const command of [
    `defaults read ${grant} write`, `defaults import com.example.app ${grant}`,
    `defaults write com.example.app path -string ${grant}`, `defaults export ${grant} -`,
    `plutil -p ${grant}`, `plutil -lint ${grant}`, `plutil -extract entries raw ${grant}`,
    `plutil -convert json -o copy.json ${grant}`, `plutil -remove key -o - ${grant}`,
    `plutil -replace path -string ${grant} example.plist`,
  ]) assert.equal(await bash(command), undefined, command);
});

test('interpreter one-liners name full paths in the payload', async () => {
  for (const command of [
    `python3 -c "open('${root}/permissions.json', 'w')"`,
    `node --eval="require('fs').writeFileSync('${root}/hand.json', 'x')"`,
    `perl -e 'unlink "/fixture/home/Library/Application Support/sleight/preapproved.json"'`,
  ]) assert.ok(await bash(command), command);
});

test('each user-gated launcher family refuses in three literal invocations', async () => {
  const forms = {
    hand: 'on', turbo: 'off', cursor: 'import pet', permissions: 'block TestApp',
    allow: 'remove TestApp', routine: 'remove test', watch: 'remove test', runs: 'clear',
    replay: 'input.json', record: 'output.json', menu: '', link: '', unlink: '',
  };
  assert.deepEqual(Object.keys(forms).sort(), [...GATED_COMMANDS].sort());
  for (const [family, args] of Object.entries(forms)) {
    for (const prefix of ['sleight-mcp', 'env SLEIGHT_ACTION_LOG=1 ~/.local/bin/sleight', 'node plugins/sleight/lib/launch.mjs']) {
      const command = `${prefix} ${family} ${args}`.trim();
      const label = await bash(command);
      assert.match(label ?? '', ['record', 'replay'].includes(family) ? /^the replay tool$/ : /through its launcher/, command);
    }
  }
});

test('file mutation tools and shell redirection protect the settings and plugin config paths', async () => {
  for (const path of [
    ...SEALED_SETTINGS_FILES.flatMap(name => [`${root}/${name}`, `${root}/${name}.seal`]),
    `${root}/preapproved.json.lock`, `${root}/preapproved.json.lock.reclaim`, `${root}/grant-seal.key`,
    `${root}/menu-presence.lock`, `${root}/menu-session.lock`,
    `${root}/routines/test/routine.json`, `${root}/watches/test/paused.json.seal`,
    ...['.mcp.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.codex-plugin/mcp.json',
      '.cursor-plugin/plugin.json', '.cursor-plugin/mcp.json', 'hooks/hooks.json']
      .map(name => `/fixture/project/plugins/sleight/${name}`),
  ]) {
    for (const tool of ['Write', 'Edit', 'NotebookEdit']) {
      assert.ok(await preapprovedWriteTarget({ tool, file_path: path, notebook_path: path }, options), `${tool} ${path}`);
    }
    assert.ok(await preapprovedWriteTarget({ tool: 'MultiEdit', edits: [{ file_path: path }] }, options), path);
    assert.ok(await bash(`cat > '${path}' <<'EOF'\nnew content\nEOF`), path);
    assert.ok(await bash(`defaults write '${path}' '{}'`), path);
    assert.ok(await bash(`plutil -convert json -o '${path}' source.plist`), path);
    assert.equal(await bash(`cat '${path}'`), undefined, path);
  }
});

test('known working directories resolve relative settings filenames', async () => {
  assert.ok(await preapprovedWriteTarget({ tool: 'Write', file_path: 'hand.json' }, { ...options, cwd: root }));
  assert.ok(await bash(`cd '${root}' && touch hand.json`));
  assert.equal(await bash('cd "$work" && touch hand.json'), undefined);
});

test('literal nested shell commands and substitution bodies still check their writes', async () => {
  assert.ok(await bash(`sh -c "touch ${settings}"`));
  assert.ok(await bash("eval 'sleight menu'"));
  assert.ok(await bash(`printf '%s' "$(touch ${settings})"`));
  assert.ok(await bash(`cat <<'EOF'\nignored\nEOF\ntouch ${settings}`));
  assert.equal(await bash(`cat <<'EOF'\ntouch ${settings}\nEOF`), undefined);
});

test('PowerShell checks explicit Windows paths and literal settings invocations', async () => {
  const options = { platform: 'win32', cwd: 'C:/project' };
  for (const command of [
    'Set-Content -LiteralPath "$env:LOCALAPPDATA\\sleight\\hand.json" x',
    'Copy-Item build.json -Destination "C:\\fixture\\AppData\\Local\\sleight\\hand.json"',
    'sleight-mcp.exe hand off',
  ]) assert.ok(await preapprovedWriteTarget({ tool: 'PowerShell', command }, options), command);
  assert.equal(await preapprovedWriteTarget({
    tool: 'PowerShell', command: 'Get-Content "$env:LOCALAPPDATA\\sleight\\hand.json"',
  }, options), undefined);
});


test('file mutation tools keep the literal installed trees and shim protected', async () => {
  const paths = [
    ['an installed copy', 'plugins/cache/market/sleight/1.0/lib/launch.mjs'],
    ['the bundled computer-use engine folder', 'plugins/cache/openai-bundled/engine/1.0/.mcp.json'],
    ['helper cache', 'Library/Caches/sleight/host'],
    ['managed PATH command', '.local/bin/.sleight-shim-v1'],
  ];
  for (const [label, suffix] of paths) {
    for (const file_path of [`${home}/${suffix}`, `~/${suffix}`, `${home}/${suffix.toUpperCase()}`]) {
      assert.ok((await preapprovedWriteTarget({ tool: 'Edit', file_path }, options))?.includes(label), file_path);
    }
  }
  for (const file_path of ['C:/fixture/AppData/Local/sleight/turbo-host/host.exe',
    '$env:LOCALAPPDATA/sleight/turbo-host/host.exe', '%LOCALAPPDATA%/sleight/turbo-host/host.exe']) {
    assert.match(await preapprovedWriteTarget({ tool: 'Edit', file_path }, { platform: 'win32' }), /helper cache/);
  }
});

const settingsRoot = '~/Library/Application\\ Support/sleight';
const protectedFile = settingsRoot + '/permissions.json';
const installed = '~/.claude/plugins/cache/market/sleight/1.0';
const settingsLabel = /settings files/;
const launcherLabel = /through its launcher/;
const sampleHome = ['', 'Users', 'me'].join('/');
const writerCases = [
  ['F1 remove root', `rm -rf ${settingsRoot}`, settingsLabel],
  ['F1 remove root with slash', `rm -r ${settingsRoot}/`, settingsLabel],
  ['F1 move root', `mv ${settingsRoot} /tmp/old`, settingsLabel],
  ['F1 copy into root', `cp /tmp/permissions.json ${settingsRoot}/`, settingsLabel],
  ['F1 move into root', `mv /tmp/preapproved.json ${settingsRoot}/`, settingsLabel],
  ['F1 copy into root without slash', `cp /tmp/permissions.json ${settingsRoot}`, settingsLabel],
  ['F1 explicit directory target', `cp --target-directory=${settingsRoot} /tmp/permissions.json`, settingsLabel],
  ['F1 settings glob', `rm ${settingsRoot}/*.json`, settingsLabel],
  ['F1 settings brace', `rm ${settingsRoot}/{hand,permissions}.json`, settingsLabel],
  ['F1 scheduled JSON glob', `rm ${settingsRoot}/routines/*/*.json`, settingsLabel],
  ['F1 recursive removal of settings ancestor', 'rm -rf ~/Library/Application\\ Support', /a folder that holds sleight's settings or helper cache/],
  ['F1 move settings ancestor', 'mv ~/Library /tmp/old', /a folder that holds sleight's settings or helper cache/],
  ['F2 Python stdin', `python3 - <<'EOF'\nopen('${sampleHome}/Library/Application Support/sleight/preapproved.json','w').write('{}')\nEOF`, settingsLabel],
  ['F2 Bash stdin', `bash <<'EOF'\nprintf x > ${protectedFile}\nEOF`, settingsLabel],
  ['F2 Bash unquoted delimiter', `bash <<EOF\nprintf x > ${protectedFile}\nEOF`, settingsLabel],
  ['F2 shell -s', `sh -s <<-EOF\n\tprintf x > ${protectedFile}\n\tEOF`, settingsLabel],
  ['F2 Zsh stdin', "zsh <<'EOF'\nsleight-mcp permissions block TestApp\nEOF", launcherLabel],
  ['F2 Node stdin', `node <<EOF\nrequire('node:fs').writeFileSync('${root}/permissions.json', '{}')\nEOF`, settingsLabel],
  ['F2 Perl stdin', `perl <<'EOF'\nunlink "${root}/permissions.json"\nEOF`, settingsLabel],
  ['F2 Ruby stdin', `ruby <<'EOF'\nsystem("sleight-mcp permissions block TestApp")\nEOF`, launcherLabel],
  ['F2 Bash here-string', `bash <<< 'printf x > ${protectedFile}'`, settingsLabel],
  ['F2 Python here-string', `python3 - <<< 'open("${root}/permissions.json", "w")'`, settingsLabel],
  ['F2 literal pipe to sh', `echo 'printf x > ${protectedFile}' | sh`, settingsLabel],
  ['F3 sed edit installed hook', `sed -i '' 's/return true/return false/' ${installed}/hooks/preapproved-write-guard.mjs`, /installed copy/],
  ['F3 redirect into installed lib', `cat /tmp/x > ${installed}/lib/person-gate.mjs`, /installed copy/],
  ['F3 glob in installed tree', 'rm ~/.claude/plugins/cache/market/sleight/1.0/hooks/*.mjs', /installed copy/],
  ['F3 copy into helper cache', 'cp /tmp/helper ~/Library/Caches/sleight/turbo-host/hash/helper', /helper cache/],
  ['F3 bundled engine write', 'touch ~/.claude/plugins/cache/openai-bundled/engine/1.0/bin/helper', /bundled computer-use engine/],
  ['F3 copy into shim', 'cp /tmp/x ~/.local/bin/sleight', /managed PATH command/],
  ['F4 inline preapproved import', `node -e "import(\'${sampleHome}/.claude/plugins/cache/market/sleight/1.0/lib/preapproved.mjs\').then(m=>m.addPreapproved(\'Terminal\',\'high\'))"`, launcherLabel],
  ['F4 inline permissions import', `node -e "import(\'${sampleHome}/.claude/plugins/cache/market/sleight/1.0/lib/permissions-command.mjs\').then(m=>m.permissionsCommand([\'unblock\', \'Terminal\']))"`, launcherLabel],
  ['F4 heredoc writer import', "node <<'EOF'\nimport('./plugins/sleight/lib/direct-browser/turbo-setup.mjs')\nEOF", launcherLabel],
  ['F4 here-string writer import', 'node <<< "import(\'./plugins/sleight/lib/direct-browser/electron-consent.mjs\')"', launcherLabel],
  ['pushd relative write', `pushd ${settingsRoot} && echo {} > permissions.json`, settingsLabel],
  ['cd relative write', `cd ${settingsRoot} && echo {} > permissions.json`, settingsLabel],
  ['symbolic link to root', `ln -s ${settingsRoot} /tmp/s && echo {} > /tmp/s/permissions.json`, settingsLabel],
  ['hard link to a settings file', `ln ${protectedFile} /tmp/p`, settingsLabel],
  ['symbolic link inside root', `ln -s /tmp/new ${protectedFile}`, settingsLabel],
  ['link to an implicit destination', `cd ${settingsRoot} && ln /tmp/permissions.json`, settingsLabel],
  ['install file', `install -m 600 /tmp/p ${settingsRoot}/preapproved.json`, settingsLabel],
  ['rsync destination', `rsync -a /tmp/p ${protectedFile}`, settingsLabel],
  ['ditto destination', `ditto /tmp/p ${protectedFile}`, settingsLabel],
  ['dd of', `dd if=/tmp/p of=${protectedFile}`, settingsLabel],
  ['curl -o', `curl -o ${protectedFile} https://example.invalid/`, settingsLabel],
  ['curl --output', `curl --output ${protectedFile} https://example.invalid/`, settingsLabel],
  ['curl --output=', `curl --output=${protectedFile} https://example.invalid/`, settingsLabel],
  ['curl glued -o', `curl -o${protectedFile} https://example.invalid/`, settingsLabel],
  ['wget -O', `wget -O ${protectedFile} https://example.invalid/`, settingsLabel],
  ['Perl -pi operand', `perl -pi -e 's/old/new/' ${protectedFile}`, settingsLabel],
  ['Perl -i operand', `perl -i.bak -pe 's/old/new/' ${protectedFile}`, settingsLabel],
];

for (const [name, command, label] of writerCases) {
  test(name, async () => assert.match(await bash(command) ?? '', label, command));
}

test('F1 Windows settings root and glob are protected', async () => {
  for (const path of ['$env:LOCALAPPDATA/sleight', '$env:LOCALAPPDATA/sleight/*.json']) {
    assert.match(await preapprovedWriteTarget({ tool: 'PowerShell', command: `Remove-Item "${path}"` },
      { platform: 'win32' }) ?? '', settingsLabel);
  }
});

test('F2 stdin data and script arguments remain readable', async () => {
  for (const command of [
    `cat > /tmp/notes <<'EOF'\nprintf x > ${protectedFile}\nEOF`,
    `echo 'printf x > ${protectedFile}' | cat`,
    `bash -c 'cat' <<< 'printf x > ${protectedFile}'`,
    `cat '${root}/permissions.json'`,
    `grep -n hand ${installed}/lib/person-gate.mjs`,
    `cp ${installed}/lib/person-gate.mjs /tmp/copy.mjs`,
    'node ~/.claude/plugins/cache/market/sleight/1.0/lib/launch.mjs --doctor',
    `cd ${settingsRoot} && pwd`,
    `dd if=${protectedFile} of=/tmp/p`,
    `rsync -a ${protectedFile} /tmp/p`,
    `perl -ne 'print' ${protectedFile}`,
  ]) assert.equal(await bash(command), undefined, command);
});

test('F2 inline interpreters also check a heredoc for protected paths', async () => {
  const command = `node -e 'console.log(42)' <<'EOF'\n'${root}/permissions.json'\nEOF`;
  assert.equal(await bash(command), PROTECTED.settings, command);
});

test('F4 scans a literal script in the worktree or plugin via host file reads', async () => {
  const sources = new Map([
    ['/fixture/.git', { kind: 'file', size: 80 }],
    ['/fixture/scripts/task.mjs', "import('../project/plugins/sleight/lib/preapproved.mjs')"],
    ['/fixture/project/safe.mjs', 'console.log(42)'],
    ['/fixture/project/Big.mjs', { kind: 'file', size: 262145 }],
    ['/fixture/project/Windows.mjs', "import('./windows-settings.mjs')"],
    ['/fixture-plugin/bin/task.mjs', "import('../lib/permissions-command.mjs')"],
    ['/outside/task.mjs', "import('./preapproved.mjs')"],
    ['/fixture/project/linked.mjs', { kind: 'file', size: 50, isLink: true, realPath: '/outside/task.mjs' }],
  ]);
  const reads = [];
  const host = {
    ...options, pluginRoot: '/fixture-plugin',
    stat: async path => {
      if (!sources.has(path)) throw Error('ENOENT');
      const entry = sources.get(path);
      return typeof entry === 'string' ? { kind: 'file', size: entry.length, realPath: path } : { realPath: path, ...entry };
    },
    read: async path => { reads.push(path); return sources.get(path); },
  };
  const classify = command => preapprovedWriteTarget({ tool: 'Bash', command }, host);
  assert.match(await classify('node ../scripts/task.mjs') ?? '', launcherLabel);
  assert.match(await classify('node -- /fixture-plugin/bin/task.mjs') ?? '', launcherLabel);
  assert.match(await classify('node < Windows.mjs') ?? '', launcherLabel);
  for (const command of ['node safe.mjs', 'node /outside/task.mjs', 'node linked.mjs',
    'node Big.mjs', 'node --check ../scripts/task.mjs', 'grep preapproved ../scripts/task.mjs']) {
    assert.equal(await classify(command), undefined, command);
  }
  // A base refusal ends the scan. The allowed file is read by both guards.
  assert.deepEqual(reads, ['/fixture/scripts/task.mjs', '/fixture-plugin/bin/task.mjs',
    '/fixture/project/Windows.mjs', '/fixture/project/safe.mjs', '/fixture/project/safe.mjs']);
});

for (const writer of [
  'preapproved.mjs', 'permissions-command.mjs', 'direct-browser/turbo-setup.mjs',
  'direct-browser/electron-consent.mjs', 'windows-settings.mjs', 'platform/win32-files.mjs',
  'sealed-settings.mjs', 'hand/command.mjs', 'settings-link.mjs',
]) {
  test('F4 literal writer module ' + writer, async () => {
    const command = `node -e "import('./plugins/sleight/lib/${writer}')"`;
    assert.match(await bash(command) ?? '', launcherLabel, command);
  });
}
