import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';

const home = '/fixture/home';
const settings = home + '/Library/Application Support/sleight/preapproved.json';
const host = {
  cwd: home + '/work/tree', platform: 'darwin', getHome: async () => home,
  pluginRoot: home + '/.claude/plugins/cache/x/sleight/2.0.0',
  stat: async realPath => ({ kind: 'dir', realPath, size: 50 }),
  read: async () => 'print(1)',
};
const check = command => preapprovedWriteTarget({ tool: 'Bash', command }, host);
function refuse(command) {
  test('refuses ' + command, async () => assert.ok(await check(command)));
}

for (const code of [
  'const readFileSync=require("fs").rmSync; readFileSync',
  'const {rmSync: readFileSync}=require("fs"); readFileSync',
  'const fs=require("fs"); fs.readFileSync=fs.rmSync; fs.readFileSync',
  'const fs=require("fs"); fs.readFileSync=fs.truncateSync; fs.readFileSync',
  'const fs=require("fs"); const readFileSync=fs.rmSync; readFileSync',
  'const {rmSync}=require("fs"); const readFileSync=rmSync; readFileSync',
  'const fs=require("fs"); fs.readFileSync=(p)=>fs.rmSync(p,{recursive:true}); fs.readFileSync',
  'const fs={readFileSync:require("fs").rmSync}; fs.readFileSync',
  'const fs=require("fs"); const alias=fs; alias.readFileSync=fs.rmSync; fs.readFileSync',
  'const fs=require("fs"); fs["readFileSync"]=fs.rmSync; require("fs").readFileSync',
]) refuse(`node -e '${code}("${settings}")'`);
refuse(`node -e 'const {rmSync:readFileSync}=require("fs"); readFileSync("${settings}", "utf8")'`);

for (const code of [
  'const {spawnSync}=require("child_process"); const p="sleight"; spawnSync(`${p}`, ["turbo","on"])',
  'const {spawnSync}=require("child_process"); const p="sleight"; spawnSync(""+p, ["turbo","on"])',
  'const {execSync}=require("child_process"); const p="sleight"; execSync(`${p} turbo on`)',
  'const p="sleight"; require("child_process").execSync(`${p} menu on`)',
  'const p="sleight"; require("child_process").execSync(`~/.local/bin/${p} hand on`)',
  'const {execFileSync}=require("child_process"); const p="sleight"; execFileSync(p+"-mcp", ["permissions","unblock"])',
  'const p="sleight"; spawn(p+"-mcp", ["turbo","on"])',
  'const p="sleight"; spawn(`${p}`, ["turbo","on"])',
  'const p="sleight"; spawn(""+p, ["turbo","on"])',
  'const p="sleight"; execFileSync("git",["-C",root,"show",rev]); spawn(p+"-mcp", ["turbo","on"])',
]) refuse(`node -e '${code}'`);
refuse('bun -e \'const p="sleight"; Bun.spawnSync([`${p}`, "turbo", "on"])\'');
refuse('python3 -c \'import os; p="sleight"; os.system(""+p+" turbo on")\'');
refuse('ruby -e \'p="sleight"; system(""+p+" menu on")\'');

const key = 'ComputerUseAllowForbiddenTargets';
const preferences = '~/Library/Preferences/.GlobalPreferences.plist';
for (const command of [
  'p=~/.zshrc; echo "export SLEIGHT_ACTION_LOG=1" >> $p',
  'p=~/.zshrc; echo \'export SLEIGHT_ACTION_LOG=1\' >> "$p"',
  'p=~/.zshrc; printf \'SLEIGHT_ACTION_LOG=1\' | tee -a "$p"',
  'p=~/.zshrc; echo "export SLEIGHT_ACTION_LOG=1" | tee -a $p',
  ...['~/.local', '~', home, '$HOME', '~/.claude/plugins/cache/x', '~/.claude/plugins/cache/x/'].map(path => 'rm -rf ' + path),
  'find ~/Library/Caches -name sleight -exec rm -rf {} +',
  'find ~/.local/bin -delete', 'find ~/.claude/plugins -delete', 'find ~/Library -delete',
  'tar xf b.tar -C ~/Library/Caches', 'tar xf b.tar -C ~/.local/bin',
  'tar xf b.tar -C "~/Library/Application Support"',
  'unzip -o b.zip -d ~/.local/bin', 'unzip -o b.zip -d ~/.claude/plugins/cache/x',
  'cd ~/Library/Caches; tar xf /tmp/b.tar', 'cd ~/.local/bin && unzip -o /tmp/b.zip',
  `defaults write -globalDomain ${key} -bool YES`,
  `defaults write com.openai.sky.CUAService ${key} -bool YES`,
  `defaults write ${preferences} ${key} -bool YES`,
  `defaults write ${home}/Library/Preferences/.GlobalPreferences ${key} -bool YES`,
  `plutil -replace ${key} -bool YES ${preferences}`,
  `k=${key}; defaults write -g $k -bool YES`,
  `k=${key}; plutil -replace "$k" -bool YES ${preferences}`,
  'export f=sleight-mcp; $f turbo on',
]) refuse(command);

// A bound launcher can reach a process indirectly, even beside a Git read.
test('bound launcher samples are conservatively refused', async () => {
  for (const source of [
    'const p="sleight"; console.log(`${p} turbo on`)',
    'const p="sleight"; console.log(p+"-mcp", process.argv)',
    'const p="sleight"; const sample=p+"-mcp"; execFileSync("git",["-C",root,"show",rev]); console.log(sample, process.argv)',
    'import { execFileSync } from "node:child_process"; const p="sleight"; execFileSync("git",["-C",root,"show",rev]); console.log(`spawnSync(argv) ${p} menu on`)',
  ]) assert.equal(await check(`node -e '${source}'`), PROTECTED.launcher, source);
});

test('direct fs reads and checkout paths stay allowed', async () => {
  for (const source of [
    `const fs=require("fs"); console.log(fs.readFileSync("${settings}", "utf8"))`,
    `JSON.parse(require("node:fs").readFileSync("${settings}", "utf-8"))`,
    `console.log(JSON.parse(require("fs").readFileSync("${settings}", "utf8")).apps)`,
    'spawn("git", ["-C", "~/Projects/sleight", "status"])',
    'const p="~/Projects/sleight"; spawn("git", ["status"], {cwd:p})',
  ]) assert.equal(await check(`node -e '${source}'`), undefined, source);
});

test('unrelated roots, list/create modes, reads and reassigned variables stay allowed', async () => {
  for (const command of [
    'rm -rf ~/.claude/plugins/cache/x/other', 'rm -rf /fixture/home-other', 'rm -rf ~/.local/share',
    'find ~/.claude/plugins -print', 'find . -delete', 'tar xf bundle.tar -C /tmp/out',
    'cd ~/Library/Caches; tar czf /tmp/b.tar .', 'cd ~/.local/bin && unzip -l /tmp/b.zip',
    'cd ~/.local/bin && unzip /tmp/b.zip -d /tmp/out',
    `defaults read -globalDomain ${key}`, `defaults write ${preferences} Ordinary -bool YES`,
    `plutil -extract ${key} raw ${preferences}`, `plutil -replace ${key} -bool YES /tmp/other.plist`,
    `k=${key}; k=Ordinary; defaults write -g "$k" -bool YES`,
    'export f=sleight-mcp; export f=echo; $f turbo on', 'export f=sleight-mcp; $f status',
    'p=~/.zshrc; p=notes; echo SLEIGHT_TURBO=1 >> "$p"',
  ]) assert.equal(await check(command), undefined, command);
});
