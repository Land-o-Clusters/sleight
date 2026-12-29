#!/bin/sh
# FowlBrowser's own round runner (github.com/argofowl/FowlBrowser, pinned below) with one added surface, sleight
# (bench/fowl/sleight-surface.patch). Claude arms run on the owner's account login with no CLAUDE* variables from the host session.
# Real gate: --real-browser chrome|helium|firefox|safari --surface sleight-turbo|sleight|lcu|cua|peekaboo|codex|codex-sol|codex-sleight|codex-sleight-sol|fowlbrowser|claude-in-chrome
#   [--real-profile fresh|benchmark] [--dry-run]. benchmark (Chrome only) copies the "sleight benchmark" profile per round.
#   codex-sleight / codex-sleight-sol run sleight itself inside Codex (gpt-6-luna / gpt-6.1-sol, effort high) from ~/.codex-bench-sleight
#   (login copied from ~/.codex-bench by the round's arm prep or `node bench/codex-sleight.mjs setup`): turbo in Chrome and Helium,
#   the engine path in Firefox and Safari. A proxy (bench/codex-sleight-proxy.mjs) answers sleight's approval forms from the race's
#   allowlist, so the engine's Always allow list and sleight's preapproved.json are not touched.
#   Peekaboo's grants are on Terminal.app, so its rounds run from a Terminal window (`open -a Terminal x.command`); the gate
#   refuses otherwise. A Codex round sets the engine's Always allow list to the round's apps and restores it; a Cua round
#   starts Cua's daemon when it isn't running and stops it afterwards (bench/fowl/real-gate.mjs, arm-prep.json).
# Usage: bench/fowl/rounds.sh --surface sleight|fowlbrowser|fowl+sleight|browser-use [rounds.mjs options]
set -eu
# The cloud queue supplies a clean environment and a pinned, prepared site
# checkout. Exec directly: env -i NAME=value would put the key in argv.
for option in "$@"; do
  if [ "$option" = --cloud ]; then
    exec node --import ./bench/release-ab/v200/instrument.mjs bench/fowl/real-gate.mjs "$@"
  fi
done
PIN=6a12d60
DIR="$HOME/Library/Caches/sleight-bench/fowlbrowser"
REPO=$(cd "$(dirname "$0")/../.." && pwd)
# --no-hub (or SLEIGHT_NO_HUB=1) keeps a round from refreshing the benchmark hub when it ends. Tests and A/B runs that must not
# publish pass it. The flag is removed here, so no runner below sees it.
NOHUB="${SLEIGHT_NO_HUB:-}"
n=$#
while [ "$n" -gt 0 ]; do
  a="$1"; shift; n=$((n - 1))
  if [ "$a" = --no-hub ]; then NOHUB=1; else set -- "$@" "$a"; fi
done
# Once, after a round that saved results to --out (bench/hub-refresh.mjs decides: exit status, live lock, --no-hub). It logs one
# line, never waits and never changes this script's exit status.
hub_refresh() {
  [ -z "$OUT" ] || node "$REPO/bench/hub-refresh.mjs" --exit "${RC:-1}" --saved "$OUT" ${NOHUB:+--no-hub} || true
}
for a in "$@"; do
  [ "$a" != --plan ] || exec node "$REPO/bench/fowl/accounting.mjs" "$@"
done
# Runs a round's runner with `env -i`: the arguments are its environment and command, and each product switch listed in
# bench/fowl/forwarded-flags.txt that is set here goes too (nonempty, or any value on a `set` row). real-gate-setup.mjs
# reads the same file, so a switch cannot reach one and miss the other (gfw1: the 2026-11-22 speed3 canaries' browser
# slots lost SLEIGHT_GLIDE_DIRECT and SLEIGHT_GLIDE_VERIFY_AFTER here). It ends in exec, so call it in the background
# (the runner keeps that subshell's pid for signals) or in ( ).
clean_run() {
  while read -r name values _; do
    case "$name" in ''|'#'*) continue ;; *[!A-Z0-9_]*) echo "rounds.sh: bad name in forwarded-flags.txt: $name" >&2; exit 1 ;; esac
    eval "flag_set=\${$name+1} flag_value=\${$name-}"
    if [ -n "$flag_value" ] || { [ -n "$flag_set" ] && [ "$values" = set ]; }; then set -- "$name=$flag_value" "$@"; fi
  done < "$REPO/bench/fowl/forwarded-flags.txt"
  exec env -i "$@"
}
REAL=""; DRY=""
MODEL=opus; SURFACE=""; TASKS=""; OUT=""; ONLY=""; GUI=""; REMOTE=""; prev=""; for a in "$@"; do
  [ "$prev" = --real-browser ] && REAL="$a"
  [ "$a" = --dry-run ] && DRY=1
  [ "$prev" = --model ] && MODEL="$a"
  [ "$prev" = --surface ] && SURFACE="$a"
  [ "$prev" = --tasks ] && TASKS="$a"
  [ "$prev" = --out ] && OUT="$a"
  [ "$prev" = --only ] && ONLY="$a"
  [ "$prev" = --remote ] && REMOTE="$a"
  [ "$a" = --gui ] && GUI=1
  prev="$a"
done
if [ "$SURFACE" = cursor-cu ]; then
  # Node resolves the module URL physically, but leaves a symlink in argv[1].
  REPO=$(cd "$REPO" && pwd -P)
  exec node "$REPO/bench/world/arms/cursor-cu/suite.mjs" --chrome "$@"
fi
MODEL=$(node "$REPO/bench/fowl/accounting.mjs" --model-id "$MODEL")
[ -z "$REAL" ] || [ -z "$DRY" ] || exec node "$REPO/bench/fowl/real-gate.mjs" "$@"
[ -n "$REAL" ] || node "$REPO/bench/fowl/preflight.mjs" "$@"
[ -d "$DIR/.git" ] || /usr/bin/git clone -q https://github.com/argofowl/FowlBrowser "$DIR"
cd "$DIR"
# The clone is this benchmark's own cache: when its tracked files differ from the current patch (an older
# patch, or nothing applied), put them back to the pin and apply the patch.
PATCH=$(cat "$REPO/bench/fowl/viewport-fixture.patch" "$REPO/bench/fowl/sleight-surface.patch")
if [ "$(/usr/bin/git diff)" != "$PATCH" ]; then
  /usr/bin/git checkout -q -- . && /usr/bin/git checkout -q "$PIN" && /usr/bin/git apply "$REPO/bench/fowl/viewport-fixture.patch" "$REPO/bench/fowl/sleight-surface.patch"
fi
[ "$(/usr/bin/git rev-parse --short HEAD)" = "$PIN" ] || { echo "rounds.sh: $DIR is not at $PIN" >&2; exit 1; }
if [ -n "$REAL" ]; then
  # RC is 1 until the runner is seen to succeed, so a round that is killed never reads as a pass in hub_refresh.
  RC=1
  # The runner is a background child, so a TERM, INT or HUP to this shell is passed on to it, and this shell waits for its cleanup.
  stop_child() { if [ -n "${CHILD:-}" ]; then kill -"$1" "$CHILD" 2>/dev/null || true; wait "$CHILD" 2>/dev/null || true; fi; exit 130; }
  trap 'stop_child INT' INT; trap 'stop_child TERM' TERM; trap 'stop_child HUP' HUP
  clean_run ${H2H_SUPERVISED:+H2H_SUPERVISED="$H2H_SUPERVISED"} HOME="$HOME" USER="$USER" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-en_US.UTF-8}" \
    ${FOWLBROWSER_ROUNDS_CONFIG:+FOWLBROWSER_ROUNDS_CONFIG="$FOWLBROWSER_ROUNDS_CONFIG"} SLEIGHT_REPO="$REPO" \
    ${SLEIGHT_HOLD_WAIT_MAX_MS:+SLEIGHT_HOLD_WAIT_MAX_MS="$SLEIGHT_HOLD_WAIT_MAX_MS"} ${SLEIGHT_HOLD_RETRIES:+SLEIGHT_HOLD_RETRIES="$SLEIGHT_HOLD_RETRIES"} \
    ${SLEIGHT_BENCH_HAND:+SLEIGHT_BENCH_HAND="$SLEIGHT_BENCH_HAND"} ${AS3_WINDOW_PROMPT:+AS3_WINDOW_PROMPT="$AS3_WINDOW_PROMPT"} \
    ${SLEIGHT_MT:+SLEIGHT_MT="$SLEIGHT_MT"} \
    ${SLEIGHT_REMOTE_APPROVALS:+SLEIGHT_REMOTE_APPROVALS="$SLEIGHT_REMOTE_APPROVALS"} node tools/rounds.mjs "$@" --model "$MODEL" &
  CHILD=$!
  wait "$CHILD" && RC=0 || RC=$?
  hub_refresh
  exit "$RC"
fi
# Every Claude arm runs on the owner's account login, never the API credit (owner, 2026-10-15, LAWS). Browser Use
# needs an API key by design, so it runs only in a round of its own (computer use keeps its login beside it), and the
# spend ledger still refuses it from $190.
SPEND="$HOME/Library/Logs/sleight/bench-api-spend.json"
# Task overrides determine which arms run. Computer use always uses its login.
SURFACES="$(node "$REPO/bench/fowl/preflight.mjs" --funding-surfaces "$@")"
# roundAuth refuses Browser Use beside any Claude arm other than computer use, and answers api only for Browser Use.
AUTH=$(node "$REPO/bench/fowl/accounting.mjs" --auth-mode "$MODEL" "$SURFACES") || exit 1
if [ "$AUTH" = account ]; then
  KEY=""
else
  KEY="$(node --input-type=module -e "import { pathToFileURL } from 'node:url'; const { readKey } = await import(pathToFileURL(process.argv[1]).href); const k = readKey(); if (!k) process.exit(1); process.stdout.write(k);" "$REPO/bench/api-auth.mjs")"
fi
[ "$AUTH" = account ] || [ -n "$OUT" ] || { echo "rounds.sh: API rounds require --out so token spend can be recorded" >&2; exit 1; }
[ "$AUTH" = account ] || node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const m=new Date().toISOString().slice(0,7);process.exit((j.unpriced||j.month===m&&j.usd>=190)?1:0)' "$SPEND" || { echo "rounds.sh: API spend is at or over 190 USD, or a round's token cost needs reconciliation" >&2; exit 1; }
mkdir /tmp/sleight-live.lock || { echo "rounds.sh: the live lock is held" >&2; exit 1; }
trap 'rmdir /tmp/sleight-live.lock' EXIT; trap 'exit 130' INT TERM HUP
trap 'rmdir /tmp/sleight-live.lock; [ "$AUTH" = api ] && [ -n "$OUT" ] && [ -d "$OUT" ] && node "$REPO/bench/fowl/add-spend.mjs" "$OUT" "$SPEND"; hub_refresh' EXIT
# The ChatGPT engine version and UTC time at the start and end go into the --out folder as engine.json (bench/engine-version.mjs),
# the start before the round so an interrupted round keeps it. Real-browser rounds record it in real-gate.mjs. A round without
# --out writes to FowlBrowser's own temporary folder and records no version.
[ -z "$OUT" ] || node "$REPO/bench/engine-version.mjs" record "$OUT" || echo "rounds.sh: engine version at the start not recorded in $OUT" >&2
RC=1
(clean_run HOME="$HOME" USER="$USER" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-en_US.UTF-8}" \
  CLAUDE_CONFIG_DIR="$HOME/Library/Caches/sleight-bench/fowl-claude-config" \
  ${FOWLBROWSER_ROUNDS_CONFIG:+FOWLBROWSER_ROUNDS_CONFIG="$FOWLBROWSER_ROUNDS_CONFIG"} \
  SLEIGHT_REPO="$REPO" SLEIGHT_TRACE="${SLEIGHT_TRACE:-}" SLEIGHT_PROMPT="${SLEIGHT_PROMPT:-}" SLEIGHT_ENGINE_DOCS="${SLEIGHT_ENGINE_DOCS:-}" ${KEY:+ANTHROPIC_API_KEY="$KEY"} \
  node tools/rounds.mjs --effort medium "$@" --model "$MODEL") && RC=0 || RC=$?
[ -z "$OUT" ] || [ ! -d "$OUT" ] || node "$REPO/bench/engine-version.mjs" record "$OUT" --end || echo "rounds.sh: engine version at the end not recorded in $OUT" >&2
exit "$RC"
