#!/bin/zsh
# zsh bench/hand/cloud-launch.zsh NAME OUTPUT_DIR EXISTING_TRUSTED_PRIVATE_CLONE [raster|raster-NAME|rig-ID] [AGENT_ID]
# Supply the ID only to collect an interrupted wait. Never change Grok trust.
set -euo pipefail
name=${1:?unique lowercase run name}
out=${2:A}
sender=${3:A}
mode=${4:-raster}
id=${5:-}
if [[ $mode == bc-* && $# == 4 ]]; then id=$mode; mode=raster; fi
[[ $name =~ '^[a-z0-9][a-z0-9-]{0,55}$' && -n ${2:-} && $# -le 5 ]] || exit 64
[[ $mode =~ '^(raster|(raster|rig)-[a-z0-9][a-z0-9-]{0,55})$' ]] || exit 64
branch=cloud/$name
private=https://github.com/Land-o-Clusters/sleight-dev.git
grok=$HOME/.local/bin/grok
sourceRoot=$(/usr/bin/git rev-parse --show-toplevel)
base=$(/usr/bin/git rev-parse HEAD)
[[ $(/usr/bin/git remote get-url private) == $private && -x $grok ]] || exit 65
umask 077
if [[ -z $id ]]; then
  mkdir "$out"
  print -r -- "$mode" > "$out/mode"
else
  [[ -d $out && $(<"$out/base") == $base && $(<"$out/branch") == $branch ]] || exit 65
  [[ $mode == $(cat "$out/mode" 2>/dev/null || print raster) ]] || exit 65
fi
bank=$(mktemp -d /private/tmp/sleight-cloud-send.XXXXXXXX)
cloudq=$HOME/macq/cloudq
lease=''
cleanup() {
  local code=$?
  if [[ -n $lease ]]; then
    "$cloudq" release "$lease" --exit "$code" --send-log "$out/send.log" --send-log "$out/send.json" ||
      print -u2 "cloudq release $lease returned $?"
  fi
  rm -rf -- "$bank"
}
trap cleanup EXIT
/usr/bin/git clone --single-branch --branch cloud/int3-0c60 --quiet "$private" "$bank/repo"
cd "$bank/repo"
[[ $(/usr/bin/git remote get-url --all origin) == $private &&
   $(/usr/bin/git remote get-url --push --all origin) == $private ]] || exit 65
if [[ -z $id ]]; then
  /usr/bin/git fetch --quiet --no-tags "$sourceRoot" "$base"
  /usr/bin/git switch -c "$branch" "$base"
  mkdir -p .cursor
  print -r -- '{"install": "true", "platform": "macos"}' > .cursor/environment.json
  /usr/bin/git add -f .cursor/environment.json
  /usr/bin/git commit -m 'Select macOS and skip automatic cloud installation for character playback'
  sha=$(/usr/bin/git rev-parse HEAD)
  print -r -- "$sha" > "$out/sha"
  print -r -- "$base" > "$out/base"
  print -r -- "$branch" > "$out/branch"
  /usr/bin/git remote set-branches --add origin "$branch"
  /usr/bin/git push -u origin "HEAD:refs/heads/$branch"
  [[ $(/usr/bin/git rev-parse HEAD) == $sha && $(/usr/bin/git remote get-url --push origin) == $private ]] || exit 65
  dirt=$(/usr/bin/git status --porcelain --untracked-files=all --ignored)
  [[ -z $dirt && $(/usr/bin/git rev-parse '@{upstream}') == $sha ]] || { print 'dirty clone or upstream mismatch, refusing send'; exit 65; }
  msg="On the cloud Mac in the sleight-dev repo run exactly this command and wait for completion
zsh bench/hand/cloud-run.zsh $branch $sha $mode
The script records two fixture movies and pushes only recordings to this private branch. Report its exit code, output and final SHA. No other edits, commits, pushes, PR, screenshots or app launches. Never print credentials. If it fails, report the failure and stop."
  [[ -x $cloudq ]] || exit 90
  lease=$("$cloudq" acquire --project sleight --class bulk --platform macos --label "$name" --pid $$ --max-wait 1800)
  [[ $lease =~ '^[a-f0-9]{32}$' ]] || { lease=''; exit 90; }
  (
    cd "$sender"
    [[ $(/usr/bin/git rev-parse --show-toplevel) == $sender && $(/usr/bin/git remote get-url --all origin) == $private &&
       $(/usr/bin/git remote get-url --push --all origin) == $private ]] || exit 65
    for attempt in {1..120}; do
      if mkdir "$sender.cloud-send-lock" 2>/dev/null; then break; fi
      (( attempt < 120 )) || exit 75
      sleep 2
    done
    restore=''
    trap 'if [[ -n $restore && $(/usr/bin/git branch --show-current) == $branch ]]; then /usr/bin/git switch "$restore"; fi; rmdir "$sender.cloud-send-lock"' EXIT
    original=$(/usr/bin/git symbolic-ref --short HEAD)
    dirt=$(/usr/bin/git status --porcelain --untracked-files=all --ignored)
    [[ -z $dirt ]] || { print 'dirty clone, refusing send'; exit 65; }
    /usr/bin/git fetch --quiet origin "refs/heads/${branch}:refs/remotes/origin/$branch"
    [[ $(/usr/bin/git rev-parse "origin/$branch") == $sha ]] || exit 65
    restore=$original
    /usr/bin/git switch --no-track -c "$branch" "origin/$branch"
    dirt=$(/usr/bin/git status --porcelain --untracked-files=all --ignored)
    [[ -z $dirt && $(/usr/bin/git rev-parse HEAD) == $sha && $(/usr/bin/git branch --show-current) == $branch ]] || exit 65
    if [[ -n $lease ]]; then "$cloudq" ready "$lease"; fi
    timeout 120 "$grok" cloud send --format json --model grok-4.7 -m "$msg" > "$out/send.json" 2>"$out/send.log"
  )
  id=$(sed -n 's/.*"bcId":"\(bc-[a-z0-9-]*\)".*/\1/p' "$out/send.json")
else
  sha=$(<"$out/sha")
fi
[[ $id =~ '^bc-[a-z0-9-]+$' ]] || exit 65
if [[ -n $lease ]]; then
  "$cloudq" bind "$lease" "$id" || print -u2 "cloudq failed to bind $lease to $id"
  print -r -- "$lease" > "$out/cloudq.lease"
fi
print -r -- "$id"
for i in {1..60}; do
  state=unknown
  if (cd "$sender" && timeout 60 "$grok" cloud get "$id") > "$out/get.json"; then
    state=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).status" "$out/get.json")
  fi
  print -r -- "$(date -u +%TZ) $id $state"
  case $state in RUNNING|CREATING|PENDING|unknown) sleep 30 ;; *) break ;; esac
done
(cd "$sender" && timeout 120 "$grok" cloud transcript --stdout "$id") > "$out/transcript.jsonl"
/usr/bin/git fetch --quiet origin "refs/heads/$branch"
result=$(/usr/bin/git rev-parse FETCH_HEAD)
[[ $result != $sha && $(/usr/bin/git rev-parse "$result^") == $sha ]] || { print 'No recording commit, see transcript'; exit 1; }
files=(recordings/{medium,stage}.{json,mp4,svg})
[[ $(/usr/bin/git diff --name-only "$sha" "$result") == ${(F)files} ]] || exit 65
for file in $files; do
  /usr/bin/git show "${result}:$file" > "$out/${file:t}"
done
print -r -- "$result" > "$out/result"
print -r -- "Recordings $result in $out"
