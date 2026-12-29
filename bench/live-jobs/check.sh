#!/bin/zsh
set -eu
# The runner validates the one tree argument and requires owner-away for this job too.
cd "$1"
exec npm run check
