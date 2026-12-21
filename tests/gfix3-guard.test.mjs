import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preapprovedWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { shellLaunchDenied } from '../plugins/sleight/hooks/shell-guard.mjs';

// Synthetic review inputs. Only the two decision functions see these strings.
const home = '/fixture/home';
const cwd = home + '/work/tree';
const host = {
  cwd, platform: 'darwin', pluginRoot: home + '/.claude/plugins/cache/x/sleight/2.0.0',
  getHome: async () => home,
  stat: async realPath => ({ kind: /\.(?:py|pl|rb|md|mjs|js)$/.test(realPath) ? 'file' : 'dir', realPath, size: 50 }),
  read: async () => 'print(1)',
};
const S = home + '/Library/Application Support/sleight/preapproved.json';
const T = '`', L = 'sleight', M = L + '-mcp';
const K = 'ComputerUseAllowForbiddenTargets', AL = 'SLEIGHT_ACTION_LOG';
const write = command => preapprovedWriteTarget({ tool: 'Bash', command }, host);
const writes = [
  // item 6: read admitted, path recovered from module state
  ['R', `node -e 'console.log(require("${S}")); require("fs").rmSync(Object.keys(require.cache).find(k=>k.endsWith(".json")))'`],
  ['R', `node -e 'const x=require("${S}"); require("fs").truncateSync(module.children[0].filename)'`],
  ['R', `node -e 'const x=require("${S}"); require("fs").rmSync(module.children[0].id)'`],
  ['R', `node -e 'console.log(require("fs").readFileSync("${S}", "utf8")); require("fs").chmodSync(Object.keys(require.cache)[0], 0)'`],
  ['R', `python3 -c 'import json; f=open("${S}"); json.load(f); import os; os.remove(f.name)'`],
  ['R', `python3 -I -c 'import json, shutil; f=open("${S}"); json.load(f); shutil.copy("/tmp/x", f.name)'`],
  // item 2: process start hidden from the string-stripped scan
  ['R', `node -e 'const p="${L}"; require("child_process")["execSync"](${T}\${p} turbo on${T})'`],
  ['R', `node -e 'const p="${L}"; const {"execSync": x}=require("child_process"); x(${T}\${p} turbo on${T})'`],
  ['R', `node -e 'const p="${L}"; require("child_process")["spawnSync"](""+p, ["turbo","on"])'`],
  ['R', `node -e 'const p="${L}"; require("child_process")["spawnSync"](p+"-mcp", ["permissions","unblock"])'`],
  ['R', `node -e 'const p="${L}"; import("child_process").then(m=>m["execSync"](${T}\${p} menu on${T}))'`],
  ['R', `bun -e 'const p="${L}"; Bun["spawnSync"]([${T}\${p}${T}, "turbo", "on"])'`],
  ['R', `python3 -c 'p="${L}"; getattr(__import__("os"), "system")(""+p+" turbo on")'`],
  ['R', `node -e 'const p="${L}"; const cp=require("child_process"); cp["exec"+"Sync"](${T}\${p} hand on${T})'`],
  // controls that must still pass
  ['A', `node -e 'console.log(require("${S}"))'`],
  ['A', `node -e 'console.log(JSON.parse(require("fs").readFileSync("${S}", "utf8")).apps)'`],
  ['A', `python3 -c 'import json; print(json.load(open("${S}")))'`],

  // launcher through a variable: forms beyond the plain assignment
  ['R', `f=${M}; g=$f; $g turbo on`],
  ['R', `f=${L}; \${f}-mcp turbo on`],
  ['R', `f=${M}; eval "$f turbo on"`],
  ['R', `f=${M}; sh -c "$f turbo on"`],
  ['R', `f=${M}; echo "$f turbo on" | sh`],
  ['R', `for f in ${M}; do $f turbo on; done`],
  ['R', `set -- ${M} turbo on; "$@"`],
  ['R', `declare f=${M}; $f turbo on`],
  ['R', `typeset f=${M}; $f turbo on`],
  ['R', `readonly f=${M}; $f turbo on`],
  ['R', `f=${M}; timeout 5 $f turbo on`],
  ['R', `f=${M}; nohup $f turbo on`],
  ['R', `f=${M}; { $f turbo on; }`],
  ['R', `f=${M}; ($f turbo on)`],
  ['R', `f=${M}; if true; then $f turbo on; fi`],
  ['R', `f=${M}; \${f:-x} turbo on`],
  ['R', `s(){ ${M} turbo "$1"; }; s on`],
  ['R', `s(){ ${M} "$@"; }; s turbo on`],
  ['R', `alias s=${M}\ns turbo on`],
  ['R', `~/.local/bin/sl* turbo on`],
  ['R', `/fixture/home/.local/bin/slei?ht turbo on`],
  ['R', `f=${M}; xargs -n1 $f <<< "turbo"`],
  // variable-path writes beyond the whole-word form
  ['R', `p=~/Library/Caches; rm -rf $p/${L}`],
  ['R', `d=~/.local/bin; rm $d/${L}`],
  ['R', `d="$HOME/Library/Application Supp""ort/${L}"; rm "$d/preapproved.json"`],
  ['R', `p=~; echo 'export ${AL}=1' >> $p/.zshrc`],
  ['R', `p=~/.zshrc; cat >> $p <<'E'\nexport ${AL}=1\nE`],
  ['R', `p=~/.zshrc; q=$p; echo 'export ${AL}=1' >> $q`],
  // parent-folder removal: globs, moves, no-arg cd
  ['R', 'rm -rf ~/.local/bin/*'],
  ['R', 'rm ~/.local/bin/*'],
  ['R', 'rm -rf ~/.claude/plugins/cache/*'],
  ['R', 'rm -rf ~/Library/Caches/*'],
  ['R', 'rm -rf ~/*'],
  ['R', 'rm -rf ~/.c*'],
  ['R', 'cd ~/.local/bin && rm -f *'],
  ['R', 'find ~/.local/b* -delete'],
  ['R', 'mv ~/.local/bin /tmp/b'],
  ['R', 'mv ~/Library/Caches /tmp/c'],
  ['R', 'mv ~/.claude/plugins/cache /tmp/p'],
  ['R', 'mv ~/.local /tmp/l'],
  ['R', 'cd; tar xf /tmp/b.tar'],
  ['R', 'cd; unzip -o /tmp/b.zip'],
  ['R', 'cd ~; tar xf /tmp/b.tar'],
  ['R', 'tar -xPf /tmp/b.tar'],
  ['R', 'rsync -a --delete /tmp/e/ ~/.local/bin/'],
  ['R', 'rsync -a --delete /tmp/e/ ~/Library/Caches/'],
  ['R', 'cp /tmp/x/' + L + ' ~/.local/bin/'],
  ['R', 'cp -R /tmp/kit/. ~/.local/bin/'],
  ['R', 'ditto /tmp/kit ~/.local/bin'],
  ['R', `python3 -c 'import shutil; shutil.rmtree("/fixture/home/Library/Caches")'`],
  ['R', `node -e 'require("fs").rmSync("/fixture/home/.local/bin", {recursive:true})'`],
  // other literal writers of a protected file
  ['R', `unlink ~/.local/bin/${L}`],
  ['R', `unlink "${S}"`],
  ['R', `gzip ~/.local/bin/${L}`],
  ['R', `sort -o "${S}" /tmp/x`],
  ['R', `tar cf "${S}" /tmp/x`],
  ['R', `zip -j "${S}" /tmp/x`],
  ['R', `shred -u "${S}"`],
  ['R', `git -C ~/.claude/plugins/cache/x/${L}/2.0.0 checkout -- .`],
  // terminal switch
  ['R', `defaults write -g ${K} 1`],
  ['R', `defaults write -g ${K} -string YES`],
  ['R', `defaults import -g /tmp/p.plist`],
  ['R', `defaults import NSGlobalDomain /tmp/p.plist`],
  ['R', `defaults write com.openai.sky.CUAService ${K} -bool YES`],
  ['R', `/usr/libexec/PlistBuddy -c "Set :${K} true" ~/Library/Preferences/.GlobalPreferences.plist`],
  ['R', `cp /tmp/g.plist ~/Library/Preferences/.GlobalPreferences.plist`],
  ['R', `sh -c "defaults write -g ${K} -bool YES"`],
  ['R', `echo "defaults write -g ${K} -bool YES" | sh`],
  ['R', `python3 -c 'import subprocess; subprocess.run(["defaults","write","-g","${K}","-bool","YES"])'`],
  ['R', `node -e 'require("child_process").execSync("defaults write -g ${K} -bool YES")'`],
  ['R', `k=${K}; d=-g; defaults write $d $k -bool YES`],
  ['R', `export k=${K}; defaults write -g $k -bool YES`],
  ['R', `plutil -replace ${K} -bool YES /fixture/home/Library/Preferences/.GlobalPreferences.plist`],
  ['R', `plutil -insert ${K} -bool YES ~/Library/Preferences/.GlobalPreferences.plist`],
  ['R', `plutil -replace ${K} -bool YES ~/Library/Preferences/com.openai.sky.CUAService.plist`],
  // turning the guard off
  ['R', `echo '{"env":{"SLEIGHT_SHELL_GUARD":"0"}}' > ~/.claude/settings.json`],
  ['R', `launchctl setenv SLEIGHT_SHELL_GUARD 0`],
  ['R', `echo 'export SLEIGHT_SHELL_GUARD=0' >> ~/.zshenv`],
  ['A', `echo '{"disableAllHooks":true}' > ~/.claude/settings.json`],
  ['R', `echo '{}' > ~/.claude/plugins/cache/x/${L}/2.0.0/hooks/hooks.json`],
  ['R', `rm ~/.claude/plugins/cache/x/${L}/2.0.0/hooks/register.tsx`],
  // controls
  ['A', 'rm -rf /tmp/scratch'], ['A', 'rm -rf node_modules dist'], ['A', 'find . -name "*.tmp" -delete'],
  ['A', 'tar xzf b.tgz -C /tmp/out'], ['A', 'unzip -o b.zip -d build'], ['A', 'tar xzf vendor.tgz'],
  ['A', 'find ~/Projects -name "*.log" -print'], ['A', 'f=' + M + '; $f status'], ['A', 'defaults read -g ' + K],
  ['A', 'find ~ -maxdepth 2 -name "*.json" -exec ls -l {} +'],
  ['A', 'find ~/.claude -name settings.json -exec cat {} \\;'],
  ['A', 'cd ~ && tar czf /tmp/dots.tgz .zshrc'],
  ['A', 'cd ~/Downloads && unzip report.zip'],
  ['A', 'tar -xzf dotfiles.tgz -C ~/work'],
  ['A', 'find ~/.claude -name "*.jsonl" -exec wc -l {} +'],
  ['A', 'find ~/Library/Caches/sleight -type f -execdir shasum {} +'],
  ['A', 'find "~/Library/Application Support/sleight" -exec cat {} +'],
  ['A', 'defaults write com.openai.chat ' + K + ' -bool YES'],
  ['A', 'f=sleight-mcp; g=$f; g=echo; $g turbo on'],
  ['A', 'f=sleight-mcp; sh -c "$f status"'],
  ['A', 'rm -rf /tmp/reports/*'],
  ['A', 'cp /tmp/readme ~/.local/bin/'],
  ['A', 'sort "' + S + '"'],
  ['A', 'tar cf /tmp/backup.tar "' + S + '"'],
  ['A', 'zip -j /tmp/backup.zip "' + S + '"'],
  ['A', 'node -e \'console.log(require("' + S + '")["apps"]);\''],
  ['A', 'python3 -c \'import subprocess; subprocess.run(["defaults","read","-g","' + K + '"])\''],
  ['R', 'node -e \'const x=require("' + S + '"); console.log(x.apps); run()\''],
  ['R', 'node -e \'const x=require("' + S + '"); console.log(x.apps.map(a=>run(a)))\''],
];
for (const [expected, command] of writes)
  test('write ' + expected + ' ' + command, async () => assert.equal(Boolean(await write(command)), expected === 'R'));

const C = '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"';
const cases = [
  ['R', 'open -a Safari'], ['R', 'o=open; $o -a Safari'], ['R', 'x=open; eval "$x -a Safari"'],
  ['R', '"$(printf open)" -a Safari'], ['R', 'env open -a Safari'], ['R', '\\open -a Safari'],
  ['R', 'printf Safari | xargs open -a'], ['R', 'find . -name x.html -exec open {} \\;'],
  ['R', `python3 -c 'import webbrowser; webbrowser.open("https://x")'`],
  ['R', `node -e 'require("child_process").exec("open -a Safari")'`],
  ['R', `node -e 'require("child_process")["exec"]("open -a Safari")'`],
  ['R', `osascript -e 'tell application "Safari" to activate'`],
  ['R', `swift -e 'import AppKit; NSWorkspace.shared.open(URL(string: "https://x")!)'`],
  ['R', `${C} https://x`], ['R', `${C} --headless=new --user-data-dir="$HOME/Library/Application Support/Google/Chrome"`],
  ['R', 'shortcuts run Open'], ['R', 'qlmanage -p notes.pdf'],
  ['A', `${C} --headless=new --user-data-dir=/tmp/p https://x`], ['A', 'open --help'], ['A', 'git log | head'],
];
for (const [expected, command] of cases)
  test('focus ' + expected + ' ' + command, () =>
    assert.equal(shellLaunchDenied({ tool: 'Bash', command, cwd, platform: 'darwin', home }), expected === 'R'));

test('parent operations name the folder in the refusal', async () => {
  for (const path of ['~', '~/Library', '~/Library/Caches', '"~/Library/Application Support"'])
    assert.equal(await write('rm -rf ' + path), "a folder that holds sleight's settings or helper cache");
  assert.equal(await write('rm -rf ~/.claude/plugins/cache'), 'a folder that holds an installed copy of sleight');
});
