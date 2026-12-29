#!/bin/bash
# One unattended Apple Silicon cloud Mac. Run from the checkout root.
set +x
set -euo pipefail
umask 077
# Round execution belongs to the live orchestrator. This entry only plans it.
case "$#:$*" in
  '1:--dry-run'|'6:--round --mode glide --tasks nine --dry-run') dry=1 ;;
  '1:--live') dry=0 ;;
  *) echo 'usage: bash bench/cloudlive.sh --dry-run|--live|--round --mode glide --tasks nine --dry-run' >&2; exit 64 ;;
esac
if (( ! dry )) && ! [[ ${ANTHROPIC_API_KEY-} =~ ^sk-ant-[A-Za-z0-9_-]+$ ]]; then
  echo 'A valid ANTHROPIC_API_KEY environment variable is required' >&2
  exit 64
fi

# Unexport the key and host session before even the first child. In particular
# Node applies NODE_OPTIONS and NODE_DEBUG before any JS can narrow its env.
for name in $(compgen -e); do
  case "$name" in
    HOME|PATH|TMPDIR|USER|LOGNAME|LANG|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|http_proxy|https_proxy|no_proxy) ;;
    *) export -n "$name" ;;
  esac
done
if (( ! dry )); then
  [[ $OSTYPE == darwin* && $(/usr/bin/uname -m) == arm64 ]] || exit 64
  export ANTHROPIC_API_KEY
fi
if [[ "$1" == --round ]]; then
  exec node bench/release-ab/glide-smoke.mjs --cloud --auth api-env --dry-run \
    --owner-away-file /private/tmp/sleight-cloud.XXXXXX/owner-away --out /private/tmp/sleight-cloud.XXXXXX/round
fi
# Replace this shell so a signal sent only to its PID reaches the supervisor.
exec /usr/bin/perl bench/cloudlive.pl "$1"
