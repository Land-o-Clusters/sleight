#!/bin/zsh
# Repoint B at one named local commit, preserving the previous detached worktree.
set -eu
setopt extendedglob
R=${SLEIGHT_RELEASE_REPO_ROOT:-${0:A:h:h:h}}
W=${SLEIGHT_RELEASE_WORKTREE_ROOT:?Set SLEIGHT_RELEASE_WORKTREE_ROOT}
[[ $W = /* && $R = /* ]] || { echo 'Release paths must be absolute' >&2; exit 2; }
[[ $# = 1 && $1 = [0-9a-f]## && ${#1} = 40 ]] || { echo 'Usage: mk-b160.sh FULL_COMMIT_SHA' >&2; exit 2; }
commit=$(/usr/bin/git -C $R rev-parse --verify "$1^{commit}")
for owner in $W/race-1017/*/.queue-owner(N); do
  echo "queue ownership remains at $owner; refusing rebuild" >&2
  exit 2
done
if [[ -e $W/b160 ]]; then
  [[ $(/usr/bin/git -C $W/b160 rev-parse --show-toplevel) = $W/b160 ]]
  [[ $(/usr/bin/git -C $W/b160 rev-parse --path-format=absolute --git-common-dir) = $R/.git ]]
  [[ -z $(/usr/bin/git -C $W/b160 branch --show-current) ]]
  [[ -z $(/usr/bin/git -C $W/b160 status --porcelain --untracked-files=normal) ]]
  old=$(/usr/bin/git -C $W/b160 rev-parse HEAD)
  if [[ $old = $commit ]]; then echo "b160 already at $commit"; exit 0; fi
  archive=$W/b160-$old
  [[ ! -e $archive ]] || { echo "archive already exists: $archive" >&2; exit 2; }
  /usr/bin/git -C $R worktree move $W/b160 $archive
  echo "preserved first B at $archive"
fi
/usr/bin/git -C $R worktree add --detach $W/b160 $commit
[[ -e $W/b160/node_modules ]] || ln -s $R/node_modules $W/b160/node_modules
echo "b160 pinned at $commit"
