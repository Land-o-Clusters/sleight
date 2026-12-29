#!/bin/zsh
# The only cloud entry point. Refuse a different machine, checkout, branch or commit.
set -eu
branch=${1:?cloud branch}
sha=${2:?cloud commit}
mode=${3:-raster}
[[ $(uname -s) == Darwin && $USER == $(/usr/bin/id -un) &&
   $PWD == "$HOME/agent/repos/sleight-dev" && $PWD == $(pwd -P) ]] || { print 'wrong host'; exit 65; }
[[ $branch =~ '^cloud/[a-z0-9-]+$' && $(/usr/bin/git branch --show-current) == $branch ]] || { print 'wrong branch'; exit 65; }
dirt=$(/usr/bin/git status --porcelain --untracked-files=all)
[[ $(/usr/bin/git rev-parse HEAD) == $sha && -z $dirt ]] || { print 'dirty or wrong commit'; exit 65; }
remote=$(/usr/bin/git remote get-url --push origin)
[[ ${remote%.git} =~ '^https://([^/]+@)?github\.com/Land-o-Clusters/sleight-dev$' || ${remote%.git} == git@github.com:Land-o-Clusters/sleight-dev ]] || { print 'unexpected private origin'; exit 65; }
print "Recording $sha on $branch"
node bench/hand/cloud-record.mjs "$mode"
if [[ $mode == rig-* ]]; then node bench/hand/cloud-rig-check.mjs recordings "${mode#rig-}"; fi
/usr/bin/git add -f -- recordings/{medium,stage}.{json,svg,mp4}
/usr/bin/git commit -m "Record $mode at medium and stage for $sha" -- recordings
/usr/bin/git push origin "HEAD:refs/heads/$branch"
/usr/bin/git rev-parse HEAD
