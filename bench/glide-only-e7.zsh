#!/bin/zsh
# GVP1 E7: Glide runs without a ChatGPT engine. Live: it drives Calculator, so it runs from sleight-arch's own shell, never
# a lane. Usage: zsh bench/glide-only-e7.zsh [extra bench/run.mjs flags]   (run from the repo root)
# Pass: the doctor exits 0 and names Glide for every group, the cold compile time is recorded, calculator-click passes.
set -u
root=${0:A:h:h}
cd $root || exit 70
# macOS TMPDIR ends in a slash; a doubled slash makes the private cache path fail its normalize check (HOST_CACHE_UNSAFE).
tmp=${TMPDIR:-/private/tmp}
e7=$(mktemp -d "${tmp%/}/sleight-e7-XXXXXX") || exit 70
mkdir -p $e7/codex
export SLEIGHT_CHATGPT_APP=$e7/absent/ChatGPT.app CODEX_HOME=$e7/codex
unset SLEIGHT_RUNTIME
print -r -- "E7 home $e7 (ChatGPT at an absent path, empty CODEX_HOME)"

plugins/sleight/bin/sleight-mcp --doctor > $e7/doctor.txt 2>&1
doctor=$?
print -r -- "E7 doctor rc=$doctor"
grep -E '^(Glide engine: selected|group     )' $e7/doctor.txt

# Cold compile into a private cache, so the timing is a fresh user's and the shared helper cache is untouched.
# This compiles only; it never launches the helper.
node --input-type=module -e "
const { prepareGlide } = await import('./bench/glide-preflight.mjs');
const { prepareMacDriver } = await import('./plugins/sleight/lib/mac-driver/build.mjs');
const result = await prepareGlide({ prepare: options => prepareMacDriver({ ...options, cacheRoot: process.argv[1] }) });
console.log('E7 cold compile', JSON.stringify(result));
process.exitCode = result.status === 'ready' ? 0 : 1;
" $e7/mac-driver > $e7/compile.txt 2>&1
compile=$?
cat $e7/compile.txt
print -r -- "E7 compile rc=$compile"

node bench/run.mjs --arm sleight --tasks calculator-click --runs 1 "$@" > $e7/task.txt 2>&1
task=$?
tail -n 20 $e7/task.txt
print -r -- "E7 calculator-click rc=$task"
print -r -- "E7 logs in $e7"
(( doctor == 0 && compile == 0 && task == 0 ))
