#!/bin/zsh
trap '' HUP
# The queue gates its first cycle and continues on the same receipts.
set -u
N=${0:A:h}
if (( $# > 1 )) || [[ ${1:-} != '' && ${1:-} != --dry-run ]]; then
  echo 'Usage: after-live.command [--dry-run]' >&2
  exit 2
fi
if [[ ${1:-} = --dry-run ]]; then
  exec zsh $N/ab.command --dry-run
fi
/usr/bin/caffeinate -dims -w $$ &
exec zsh $N/ab.command
