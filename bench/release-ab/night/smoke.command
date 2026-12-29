#!/bin/zsh
trap '' HUP
# Resume one pinned queue bank. Dry plans have no host side effects.
set -u
N=${0:A:h}
if (( $# > 1 )) || [[ ${1:-} != '' && ${1:-} != --dry-run ]]; then
  echo 'Usage: smoke.command [--dry-run]' >&2
  exit 2
fi
if [[ ${1:-} = --dry-run ]]; then
  exec zsh $N/../v150/queue.sh --dry-run --smoke
fi
/usr/bin/caffeinate -dims -w $$ &
zsh $N/../v150/queue.sh --smoke >> $N/smoke.out 2>&1
rc=$?
tail -n 40 $N/smoke.out
echo "$(date -u +%FT%TZ) smoke rc=$rc" >> $N/smoke.log
exit $rc
