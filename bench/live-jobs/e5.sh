#!/bin/zsh
set -eu
# Terminal owns this process and its grants. Each harness child gets a fresh Claude config.
exec nice -n 20 node bench/release-ab/glide-smoke.mjs "$@"
