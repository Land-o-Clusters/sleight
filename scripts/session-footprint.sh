#!/bin/sh
# Give the PID of one already running sleight relay after tools/list has
# finished and the session has rested. Repeat after the first js call to
# include the REPL. footprint reports each process and a deduplicated total.
set -eu
usage() {
  echo "Usage: sh scripts/session-footprint.sh RELAY_PID" >&2
  exit 64
}
[ "$#" -eq 1 ] || usage
case "$1" in
  ''|0*|*[!0-9]*) usage ;;
esac
exec /usr/bin/footprint -f bytes -t -p "$1"
