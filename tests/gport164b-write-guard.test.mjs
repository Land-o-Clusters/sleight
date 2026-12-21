// Offline guard classifications. The command strings are never executed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';

const options = { cwd: '/fixture/project', platform: 'darwin' };
const classify = command => preapprovedWriteTarget({ tool: 'Bash', command }, options);

for (const [name, command, refused = true] of [
  ["timeout duration","timeout 30 node -e 'console.log(\"sleight watch list\")'"],
  ["fractional timeout","timeout .5 node -e 'console.log(\"sleight watch list\")'"],
  ["scientific timeout","gtimeout 1e1 node -e 'console.log(\"sleight watch list\")'"],
  ["stdbuf attached stream option","stdbuf -oL node -e 'console.log(\"sleight watch list\")'"],
  ["setsid flag","setsid --wait node -e 'console.log(\"sleight watch list\")'"],
  ["nested wrappers","env -i gtimeout --signal=TERM 1e1 stdbuf --output=L setsid -- node -e 'console.log(\"sleight watch list\")'"],
  ["launcher with a wrapped read","setsid sleight allow list",false],
  ["command lookup","command -v sleight-mcp",false],
]) test('gport164b 1: ' + name, async () => {
  assert.equal(await classify(command), refused ? PROTECTED.launcher : undefined, command);
});

for (const [name, command, refused = true] of [
  ["Node print flag","node -p '\"sleight watch list\"'"],
  ["Node long print flag","node --print '\"sleight watch list\"'"],
  ["Node equals print flag","node --print='\"sleight watch list\"'"],
  ["PHP inline flag","php -r 'echo \"sleight routine list\";'"],
  ["PHP inline safe text","php -r 'echo \"welcome\";'",false],
  ["Node ordinary print","node --print '2 + 2'",false],
]) test('gport164b 2: ' + name, async () => {
  assert.equal(await classify(command), refused ? PROTECTED.launcher : undefined, command);
});

for (const [name, command, refused = true] of [
  ["hard launcher bare allow","python3 w.py sleight-mcp allow"],
  ["hard launcher bare menu","python3 w.py sleight-mcp menu"],
  ["hard launcher after a path-qualified script","python3 ./w.py sleight-mcp menu"],
  ["absolute launch module bare family","python3 w.py /fixture/bin/launch.mjs routine"],
  ["managed shim bare family","node ./w.mjs ~/.local/bin/sleight watch"],
  ["soft name in ordinary script argv","python3 scripts/inspect.py sleight menu",false],
  ["soft name and bare family","node w.mjs sleight menu",false],
]) test('gport164b 3: ' + name, async () => {
  assert.equal(await classify(command), refused ? PROTECTED.launcher : undefined, command);
});

for (const [name, command, refused = true] of [
  ["tee stages literal stdout","echo 'sleight-mcp allow' | tee scratch.sh; sh scratch.sh"],
  ["cat appends a heredoc","cat >> scratch.sh <<'END'; sh scratch.sh\nsleight-mcp allow\nEND"],
  ["echo stages a shell file","echo 'sleight-mcp allow' > scratch.sh; sh scratch.sh"],
  ["chmod preserves staged source","cat > scratch.sh <<'END'; chmod +x scratch.sh; sh scratch.sh\nsleight-mcp allow\nEND"],
  ["touch preserves staged source","cat > scratch.sh <<'END'; touch scratch.sh; sh scratch.sh\nsleight-mcp allow\nEND"],
  ["direct staged file invocation","echo 'sleight-mcp allow' > scratch.sh; ./scratch.sh"],
  ["source reads a staged file","echo 'sleight-mcp allow' > scratch.sh; source scratch.sh"],
  ["ordinary literal staging","echo 'printf hello' > scratch.sh; sh scratch.sh",false],
  ["launcher phrase stored as a note","echo 'sleight-mcp allow' > note.txt; cat note.txt",false],
]) test('gport164b 4: ' + name, async () => {
  assert.equal(await classify(command), refused ? PROTECTED.launcher : undefined, command);
});

for (const [name, command, refused = true] of [
  ["interpreter heredoc read phrase","python3 - <<'END'\nprint(\"sleight watch list\")\nEND"],
  ["shell heredoc read phrase","bash <<'END'\nsleight routine list\nEND"],
  ["heredoc passed to a shell by a pipe","cat <<'END' | sh\nsleight allow list\nEND"],
  ["launcher phrase in a data heredoc","cat <<'END'\nsleight allow list\nEND",false],
]) test('gport164b 5: ' + name, async () => {
  assert.equal(await classify(command), refused ? PROTECTED.launcher : undefined, command);
});

for (const [name, command, refused = true] of [
  ["Node print tail","node -p '1 + 2' sleight-mcp allow"],
  ["Node attached print tail","node --print='1 + 2' sleight-mcp allow"],
  ["PHP inline tail","php -r 'echo 3;' sleight-mcp allow"],
  ["Node eval tail","node -e 'void 0' sleight-mcp allow"],
  ["Node print then eval inspects the expression","node -p -e '\"sleight watch list\"'"],
  ["Node print and eval with an intervening option","node -p --no-warnings --eval '\"sleight watch list\"'"],
  ["Node print then attached eval inspects the expression","node --print --eval='\"sleight watch list\"'"],
  ["evaluation alone still inspects the expression","node -e '\"sleight watch list\"'"],
  ["combined arithmetic remains allowed","node -p -e '6 * 7'",false],
  ["ordinary trailing print data","node -e 'void 0' color blue",false],
]) test('review 1 item 1: ' + name, async () => {
  assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command }, options), refused ? PROTECTED.launcher : undefined, command);
});

for (const [name, command, refused = true] of [
  ["release flag for PHP per-line code","php -R 'echo \"sleight routine list\";'"],
  ["release flag for Perl filter text","perl -F 'sleight watch list'"],
  ["expect inline source","expect -c 'puts \"sleight watch list\"'"],
  ["tclsh inline source","tclsh -c 'puts \"sleight watch list\"'"],
  ["unknown combined timeout flags","timeout -pv 30 node -e 'console.log(\"sleight watch list\")'"],
  ["unknown preserve-env option","sudo --preserve-env printf '%s' 'sleight watch list'"],
  ["unknown env split argument","env -S 'printf \"sleight watch list\"'"],
  ["ordinary unknown prefix","env -S 'printf hello'",false],
  ["ordinary executable lookup","command -v sleight-mcp",false],
]) test('review 1 item 2: ' + name, async () => {
  assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command }, options), refused ? PROTECTED.launcher : undefined, command);
});
