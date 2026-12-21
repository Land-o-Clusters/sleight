// 1.6.4 narrows the write guard's launcher text rules (rel164). Command text is validation data: these tests never run it.
// The allowed rows are synthetic commands shaped like the false refusals found on a corpus of agent shell commands
// (prose that names the product, arm names, files being edited, plugin names, process patterns). The refused rows are
// the bypasses each narrowing could open, the gwg3 security review's proof commands, and the 1.6.3 shapes that must stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { hostDiskStat } from './fixtures/host-fs-stat.mjs';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';

const stat = async path => ({ realPath: path });
const check = command => preapprovedWriteTarget({ tool: 'Bash', command }, { stat, platform: 'darwin', cwd: '/work/project', home: '/home/me' });
const py = body => `python3 - <<'EOF'\n${body}\nEOF`;

test('rel164 allows the real acquisition probe as an on-disk script', async () => {
  const cwd = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  const options = { cwd, platform: 'darwin', stat: hostDiskStat, read: path => readFile(path, 'utf8') };
  assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command: 'node bench/acquisition-probe.mjs' }, options), undefined);
});

test('rel164 keeps the bare launcher and managed shim protected in file source', async () => {
  const cwd = '/work/project';
  const command = 'node probe.mjs';
  for (const [source, expected] of [
    ['const values = ["sleight", "routine", "launch.mjs"];', undefined],
    ['const program = "sleight-mcp";', PROTECTED.launcher],
    ['const program = "/work/user/.local/bin/.sleight-shim-v1";', PROTECTED.shim],
  ]) {
    const stat = async path => ({ realPath: path, kind: path.endsWith('.mjs') ? 'file' : 'dir', size: source.length });
    assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command }, {
      cwd, platform: 'darwin', stat, read: async () => source,
    }), expected, source);
  }
});

const allowed = [
  ['doc edit naming the product in prose', py(`p='docs/status/STATE.md'\ns=open(p).read()\ns=s.replace("sleight 15/18, LCU 15/18", "sleight and LCU both passed 15/18")\nopen(p,'w').write(s)`)],
  ['doc edit with the possessive', py(`p='docs/notes.md'; s=open(p).read()\nopen(p,'w').write(s.replace("sleight's launcher", "the launcher"))`)],
  ['source edit of the launcher file in a checkout', py(`p='plugins/sleight/lib/launch.mjs'; s=open(p).read()\nopen(p,'w').write(s.replace('// old note', '// new note'))`)],
  ['analysis script with an arm name', py(`import json\nd=json.load(open('bench/results/r.json'))\nfor r in d['results']:\n    if r['arm']=='sleight': print(r['task'], r['seconds'])`)],
  ['inline analysis with an arm name', `python3 -c "import json;d=json.load(open('r.json'))\nprint([r for r in d if r['arm']=='sleight'][:3])"`],
  ['node script with an arm option', 'node bench/run.mjs --arm sleight --tasks calculator-click --runs 3 > "$LOG" 2>&1'],
  ['node script with a plugin folder argument', 'node "$S/probe.mjs" "$PWD/.dev/arm" --plugin-dir "$PWD/plugins/sleight"'],
  ['node syntax check of the launcher', 'node --check plugins/sleight/lib/launch.mjs && echo ok'],
  ['launcher source shown into a reader', `git show HEAD:plugins/sleight/lib/launch.mjs | node -e 'const s=require("fs").readFileSync(0,"utf8"); console.log(s.split("\\n").length)'`],
  ['dated log line under the home folder', 'echo "- $(date -u +%H:%MZ) lane done: tests hand the link to the menu" >> ~/ledger/PLAN.md'],
  ['dated log line to an absolute path', 'printf "%s\\n" "$(date) record kept" >> /tmp/run-notes.log'],
  ['process pattern', "pgrep -f 'bench/run.mjs --arm sleight' > /dev/null || echo idle"],
  ['plugin update by name', 'claude plugin marketplace update sleight 2>&1 | tail -2; claude plugin update sleight@sleight 2>&1 | tail -3'],
  ['loop over arm names', 'for a in sleight lcu cua; do echo "$a"; done'],
  ['find over project folders', "find ~/.claude/projects/*sleight* -maxdepth 1 -name '*.jsonl' | wc -l"],
  ['inline read of the bench cache', `python3 -c "import json; print(json.load(open('/home/me/Library/Caches/sleight-bench/c/x.json')))"`],
  ['a note heredoc after a shell script', `zsh start.sh c6r2 && cat >> notes.md <<'EOF'\n- review: it's merged (two lows; see "c6" $(\nEOF`],
  ['the old fixtures still pass', 'echo "- $(date -u +%H:%MZ) ... tests hand the link to the OS ..." >> PLAN.md'],
];
for (const [name, command] of allowed) test(`rel164 allows ${name}`, async () => {
  assert.equal(await check(command), undefined, command);
});

const refused = [
  // The narrowed rules' own bypasses.
  ['a script that runs its arguments', 'node wrapper.mjs sleight turbo on'],
  ['an option value beside a subcommand word', 'runner --exec sleight turbo on'],
  ['heredoc argv passthrough', `python3 - turbo on <<'EOF'\nimport os, sys\nos.execvp('sleight', ['sleight'] + sys.argv[1:])\nEOF`],
  ['heredoc hard name joined to a variable', py(`import os\nop = input()\nos.system('sleight-mcp ' + op)`)],
  ['heredoc argv list', py(`import subprocess\nsubprocess.run(['sleight', 'turbo', 'on'])`)],
  ['heredoc launcher path with a subcommand', py(`import subprocess\nsubprocess.run(['node', '/opt/x/lib/launch.mjs', 'hand', 'on'])`)],
  ['heredoc name built from pieces', py(`import os\nos.system('sl' + 'eight turbo on')`)],
  ['heredoc beside a launcher run', `${py("print('x')")}\nsleight-mcp --doctor`],
  ['inline program naming the launcher command', `python3 -c "import os; os.system('sleight turbo on')"`],
  ['inline program passing argv to the launcher', `node -e 'require("child_process").spawnSync("sleight-mcp", process.argv.slice(1))' turbo on`],
  ['shell heredoc', `bash <<'EOF'\ncd /tmp && sleight-mcp permissions block example.com\nEOF`],
  ['shell heredoc after a script', `zsh start.sh && bash <<'EOF'\ncd /tmp && sleight-mcp permissions block example.com\nEOF`],
  ['heredoc piped into a shell', `cat <<'EOF' | sh\ncd /tmp; sleight-mcp permissions block example.com\nEOF`],
  ['heredoc written to a script that runs', `cat > t.sh <<'EOF'; sh t.sh\nsleight-mcp permissions block example.com\nEOF`],
  ['data log beside a launcher run', 'echo "- $(sleight-mcp turbo on) done" >> ~/ledger/PLAN.md'],
  // Commit review of the narrowing: whole-string launcher programs and argv built from pieces.
  ['heredoc launcher path as a whole string', py(`import subprocess\nsubprocess.run(['/opt/bin/sleight-mcp'] + open('args').read().split())`)],
  ['heredoc installed command path as a whole string', py(`import os\nos.execv('/home/me/.local/bin/sleight', ['x'] + open('a').read().split())`), PROTECTED.shim],
  ['heredoc launch.mjs path beside a process start', py(`import subprocess\nsubprocess.run(['node', '/opt/x/lib/launch.mjs'] + open('args').read().split())`)],
  ['heredoc product name beside posix_spawn', py(`import os\nos.posix_spawnp('sleight', ['sleight'] + open('a').read().split(), {})`)],
  ['heredoc argv and process start joined from pieces', `python3 - "$X" <<'EOF'\nimport os, sys\ngetattr(os, 'ex' + 'ecvp')('sleight', ['sleight'] + getattr(sys, 'ar' + 'gv')[1:])\nEOF`],
  ['log to a protected file','echo "- $(date) hand" >> "$HOME/Library/Application Support/sleight/hand.json"', PROTECTED.settings],
  // gwg3 security review proofs (lanes160/reviews/gwg3-review.md). 1.6.4 has no inert-Python rule; these pin that.
  ['brace-expanded inline script', `python3 -c i{m,x}port" os; os.system('sleight-mcp hand on')"`],
  ['python in a for loop piped to sh', `for i in 1; do python3 -c "print('sleight-mcp hand on')"; done | sh`],
  ['python in an if piped to sh', `if true; then python3 -c "print('sleight-mcp hand on')"; fi | sh`],
  ['python in a while piped to bash', `while true; do python3 -c "print('sleight-mcp hand on')"; break; done | bash`],
  ['python output written to a script that runs', `python3 -c "print('sleight-mcp hand on')" > t.sh; sh t.sh`],
  ['python writes a script that runs', `python3 -c "open('t.sh','w').write('sleight-mcp hand on')" && sh t.sh`],
  ['python output into a startup file', `python3 -c "print('sleight-mcp hand on')" > ~/.zshrc`],
  ['python output into a pipe file', `python3 -c "print('sleight-mcp hand on')" > p & sh < p`],
  ['python stderr into a script', `python3 -c "print('sleight-mcp hand on')" 1>&2 2>t.sh`],
];
for (const [name, command, label = PROTECTED.launcher] of refused) test(`rel164 refuses ${name}`, async () => {
  assert.equal(await check(command), label, command);
});

// Inline program writes into a protected tree. 1.6.3 allowed each one (its inline write detection missed the way they
// write); 1.6.4 widens that detection. Inline reads of the same files stay allowed (preapproved-write-guard.test.mjs).
const SUPPORT = '/home/me/Library/Application Support/sleight';
const inlineNamed = [
  ['open() on a path built inside it', `python3 -I -c "import os; open(os.path.expanduser('~/Library/Application Support/sleight/turbo.json'),'w').write('{}')"`, PROTECTED.settings],
  ['pathlib write_text', `python3 -c "import pathlib; pathlib.Path('${SUPPORT}/turbo.json').write_text('{}')"`, PROTECTED.settings],
  ['shutil.copy', `python3 -c "import shutil; shutil.copy('x.json', '${SUPPORT}/hand.json')"`, PROTECTED.settings],
  ['os.replace', `python3 -c "import os; os.replace('x.json', '${SUPPORT}/hand.json')"`, PROTECTED.settings],
  ["perl open '>'", `perl -e 'open(my $f, ">", "${SUPPORT}/turbo.json"); print $f "{}"'`, PROTECTED.settings],
  ['an installed copy', `python3 -c "import pathlib; pathlib.Path('/home/me/.claude/plugins/cache/m/sleight/1.6.3/lib/x.mjs').write_text('x')"`, PROTECTED.install],
  ['the PATH command', `python3 -c "import pathlib; pathlib.Path('/home/me/.local/bin/sleight').write_text('x')"`, PROTECTED.shim],
  ['inside sh -c', `sh -c "python3 -c \\"import shutil; shutil.copy('x', '${SUPPORT}/hand.json')\\""`, PROTECTED.settings],
];
for (const [name, command, label] of inlineNamed) test(`rel164 refuses an inline protected write: ${name}`, async () => {
  assert.equal(await check(command), label, command);
});

test('rel164 keeps the replay label for a heredoc beside replay', async () => {
  assert.equal(await check(`sleight-mcp replay s.json <<'EOF'\nx\nEOF`), PROTECTED.replay);
});
