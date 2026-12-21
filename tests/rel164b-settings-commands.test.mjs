// 1.6.4 refuses the launcher's allow, routine, watch and runs settings commands itself, before the launcher's person
// check, in the spellings the 2.0 guard (gwg3) catches. Their read forms, as person-gate.mjs lists them, still pass.
// Command text is validation data: these tests never run it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';

const stat = async path => ({ realPath: path });
const check = command => preapprovedWriteTarget({ tool: 'Bash', command }, { stat, platform: 'darwin', cwd: '/work/project', home: '/home/me' });
const py = body => `python3 - <<'EOF'\n${body}\nEOF`;
const L = 'sleight-mcp';
const writes = { allow: 'remove TestApp', routine: 'remove test', watch: 'remove test' };
const refuses = (name, command) => test(`rel164b refuses ${name}`, async () => {
  assert.equal(await check(command), PROTECTED.launcher, command);
});
const allows = (name, command) => test(`rel164b allows ${name}`, async () => {
  assert.equal(await check(command), undefined, command);
});

// Each spelling c492d89ab allowed for allow, routine and watch (it refused them for runs).
const spellings = {
  direct: (f, a) => `${L} ${f} ${a}`,
  'through env': (f, a) => `env SLEIGHT_ACTION_LOG=1 ${L} ${f} ${a}`,
  'through /usr/bin/env': (f, a) => `/usr/bin/env ${L} ${f} ${a}`,
  'through timeout': (f, a) => `timeout 10 ${L} ${f} ${a}`,
  'through nice': (f, a) => `nice -n 5 ${L} ${f} ${a}`,
  'through nohup': (f, a) => `nohup ${L} ${f} ${a} &`,
  'after cd': (f, a) => `cd /tmp && ${L} ${f} ${a}`,
  'the installed command path': (f, a) => `~/.local/bin/sleight ${f} ${a}`,
  'a directory path to the launcher': (f, a) => `/opt/x/bin/${L} ${f} ${a}`,
  'node and launch.mjs': (f, a) => `node plugins/sleight/lib/launch.mjs ${f} ${a}`,
  'node options and launch.mjs': (f, a) => `node --no-warnings plugins/sleight/lib/launch.mjs ${f} ${a}`,
  'the short name': (f, a) => `sleight ${f} ${a}`,
  'a single-quoted program': (f, a) => `'${L}' ${f} ${a}`,
  'a double-quoted short name': (f, a) => `"sleight" ${f} ${a}`,
  'a quoted subcommand': (f, a) => `${L} "${f}" ${a}`,
  'a subcommand joined from pieces': (f, a) => `${L} ${f.slice(0, 2)}''${f.slice(2)} ${a}`,
  'arguments in one quoted word': (f, a) => `${L} ${f} "${a}"`,
  'sh -c': (f, a) => `sh -c '${L} ${f} ${a}'`,
  'zsh -lc after cd': (f, a) => `zsh -lc 'cd /tmp && ${L} ${f} ${a}'`,
  'a shell heredoc with the short name': (f, a) => `bash <<'EOF'\nsleight ${f} ${a}\nEOF`,
  'os.system in a Python heredoc': (f, a) => py(`import os\nos.system('sleight ${f} ${a}')`),
  'execSync in node -e': (f, a) => `node -e 'require("child_process").execSync("sleight ${f} ${a}")'`,
};
// Spellings c492d89ab already refused for all four (a launcher name beside an expansion or a heredoc); kept.
const keptSpellings = {
  'a quoted installed command path': (f, a) => `"$HOME/.local/bin/sleight" ${f} ${a}`,
  'arguments from a substitution': (f, a) => `${L} ${f} $(echo ${a})`,
  'arguments through xargs': (f, a) => `echo ${a} | xargs ${L} ${f}`,
  'a name kept in a variable': (f, a) => `S=${L}; $S ${f} ${a}`,
  'a substitution': (f, a) => `x=$(${L} ${f} ${a})`,
  'a shell heredoc': (f, a) => `bash <<'EOF'\ncd /tmp && ${L} ${f} ${a}\nEOF`,
};
for (const [spelling, make] of Object.entries(spellings)) {
  for (const [family, args] of Object.entries(writes)) refuses(`${family}: ${spelling}`, make(family, args));
}

refuses('runs in an inline program', `node -e 'require("child_process").execSync("sleight runs clear")'`);

for (const [name, command] of [
  ['node', `node -e 'console.log("sleight watch list")'`],
  ['Python', `python3 -c 'print("sleight routine list")'`],
  ['AppleScript', `osascript -e 'return "sleight watch list"'`],
  ['Perl', `perl -e 'print "sleight allow list"'`],
]) refuses(`a settings read phrase in inline ${name}`, command);

for (const [index, command] of [
  `cd ~/project && plugins/sleight/bin/${L} routine add .dev/routine-test/calc.json --every 5m < /dev/null 2>&1 | head -5`,
  `~/project/plugins/sleight/bin/${L} allow list; echo "exit $?"; ~/project/plugins/sleight/bin/${L} allow; echo "exit $?"`,
  `${L} watch https://example.com --find Sold --every 1h`,
  `${L} allow list; ${L} allow remove x`,
  `${L} allow list extra`,
  `${L} watch notes x`,
  `${L} allow list <<< "remove x"`,
  `${L} allow list < cmds.txt`,
  `${L} allow list >(sh)`,
].entries()) refuses(`corpus form ${index + 1}`, command);

// Refused on c492d89ab already; kept.
for (const family of Object.keys(writes)) {
  const programs = [
    `sl''eight ${family} remove x`,
    `python3 -c "import subprocess; subprocess.run(['${L}', '${family}', 'remove'])"`,
    py(`import subprocess\nsubprocess.run(['sleight', '${family}', 'remove', 'x'])`),
    py(`import os\nos.system('sl' + 'eight ${family} remove x')`),
  ];
  for (const [index, command] of programs.entries()) refuses(`${family}: program form ${index + 1}`, command);
}

for (const [family, args] of Object.entries(writes)) {
  for (const [spelling, make] of Object.entries(keptSpellings)) {
    refuses(`${family}: ${spelling}`, make(family, args));
  }
}

for (const [spelling, make] of [...Object.entries(spellings), ...Object.entries(keptSpellings)]) {
  if (spelling === 'execSync in node -e') continue; // Covered above.
  refuses(`runs: ${spelling}`, make('runs', 'clear'));
}

// person-gate.mjs read forms, and the read-only launcher commands 1.6.3 allows.
const reads = ['allow list', 'routine list', 'routine run-now morning', 'watch list', 'watch notes', 'watch run-now prices',
  'runs list', 'runs open 2026-12-01-0123456789abcdef0123456789abcdef', '--doctor', 'hand status', 'turbo status',
  'permissions', 'permissions list', 'cursor list', 'cursor status', 'cursor check pet', '--version', '--help', 'status',
  'doctor', 'help', 'version'];
for (const args of reads) {
  allows(`read form ${args}: launcher`, `${L} ${args}`);
  allows(`read form ${args}: installed command`, `~/.local/bin/sleight ${args}`);
  allows(`read form ${args}: node`, `node plugins/sleight/lib/launch.mjs ${args}`);
}

// Beside a settings command every word is plain, redirections included, as 1.6.x pins for runs (tests/runs.test.mjs)
// and turbo status 2>&1 (tests/preapproved-write-guard.test.mjs). A pipe is not a redirection.
for (const [index, command] of [
  `${L} allow list > a.txt`, `${L} allow list 2>&1 | tail -3`, `${L} routine list > /tmp/r.txt`,
  `${L} watch notes 2>&1 | tail -5`, `${L} watch list 2>/dev/null`, `${L} allow > a.txt list`,
].entries()) refuses(`redirected read ${index + 1}`, command);
for (const [index, command] of [`${L} allow list | head`, `${L} routine list | grep morning`, `${L} watch notes | tail -5`].entries()) {
  allows(`piped read ${index + 1}`, command);
}

for (const [index, command] of [
  'grep -n "routine" docs/notes.md',
  'echo "the watch runs every hour; allow list shows grants"',
  'git log --oneline -5 -- plugins/sleight/lib/watches.mjs',
  `cat > notes.md <<'EOF'\nsleight watch notes: a routine to allow\nEOF`,
  'git commit -m "guard: refuse sleight allow remove from the shell"',
  `python3 -c "import json; d=json.load(open('r.json')); print([r for r in d if r['arm']=='sleight'])"`,
  'watch -n 5 ls',
].entries()) allows(`prose or data form ${index + 1}`, command);
