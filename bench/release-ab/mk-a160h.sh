#!/bin/zsh
# Rebuild A from a named harness and baseline plugin tree. Local branch only.
set -eu
setopt extendedglob
baseline=df27db01
if [[ $# = 4 && $3 = --baseline && ( $4 = v1.5.1 || $4 = v1.6.0 || $4 = v1.6.8 ) ]]; then
  baseline=$4
  if [[ $4 = v1.6.0 ]]; then baseline=d51f2a52; fi
  # The 2.0 bank's A: the public 1.6.8 release commit, fixed rather than read from a movable tag.
  if [[ $4 = v1.6.8 ]]; then baseline=538dce74183107ab718a9f17bf3895a4b0785485; fi
  set -- "$1" "$2"
fi
R=${SLEIGHT_RELEASE_REPO_ROOT:-${0:A:h:h:h}}
workspace=${SLEIGHT_RELEASE_WORKTREE_ROOT:?Set SLEIGHT_RELEASE_WORKTREE_ROOT}
[[ $workspace = /* && $R = /* ]] || { echo 'Release paths must be absolute' >&2; exit 2; }
if [[ $# = 2 && $1 = --commit && $2 = [0-9a-f]## && ${#2} = 40 ]]; then
  harness=$(/usr/bin/git -C $R rev-parse --verify "$2^{commit}")
elif [[ $# = 0 ]]; then
  harness=''
else
  echo 'Usage: mk-a160h.sh [--commit FULL_COMMIT_SHA [--baseline v1.5.1|v1.6.0|v1.6.8]]' >&2
  exit 2
fi
for owner in $workspace/race-1017/*/.queue-owner(N); do
  echo "queue ownership remains at $owner; refusing rebuild" >&2
  exit 2
done
W=$workspace/a160h
if [[ -z $harness ]]; then
  /usr/bin/git -C $R fetch -q private
  localB=$(/usr/bin/git -C $workspace/p160 rev-parse HEAD)
  remoteB=$(/usr/bin/git -C $R rev-parse private/claude/p160)
  [[ $localB = $remoteB ]] || { echo "local p160 and private/claude/p160 differ; push p160 to private before rebuilding A" >&2; exit 2; }
  harness=$remoteB
fi
if [[ ! -e $W ]]; then
  /usr/bin/git -C $R worktree add --detach $W $harness
fi
[[ $(/usr/bin/git -C $W rev-parse --show-toplevel) = $W ]]
[[ $(/usr/bin/git -C $W rev-parse --path-format=absolute --git-common-dir) = $R/.git ]]
[[ -z $(/usr/bin/git -C $W status --porcelain --untracked-files=normal) ]] || { echo "a160h is dirty; refusing rebuild"; exit 1; }
branch=$(/usr/bin/git -C $W branch --show-current)
if [[ -z $branch ]]; then
  /usr/bin/git -C $W switch -c codex/a160h
else
  [[ $branch = codex/a160h ]] || { echo "a160h is on another branch; refusing rebuild"; exit 1; }
fi
/usr/bin/git -C $W reset -q --hard $harness
/usr/bin/git -C $W rm -rq plugins/
/usr/bin/git -C $W checkout "$baseline" -- plugins/
/usr/bin/git -C $W diff --cached --quiet "$baseline" -- plugins/ || { echo "plugins differ from selected baseline"; exit 1; }
/usr/bin/git -C $W commit -qm "experiment: Release harness with the selected baseline plugin tree" -m "Co-Authored-By: GPT-6.1-sol (Codex lane) <noreply@openai.com>" -- plugins/
[[ $(/usr/bin/git -C $W rev-parse HEAD~1) = $harness ]]
/usr/bin/git -C $W diff --quiet $harness HEAD -- . ':!plugins'
/usr/bin/git -C $W diff --quiet "$baseline" HEAD -- plugins/
[[ -e $W/node_modules ]] || ln -s $R/node_modules $W/node_modules
echo "a160h $(/usr/bin/git -C $W rev-parse HEAD): harness $harness, plugins = $baseline"
