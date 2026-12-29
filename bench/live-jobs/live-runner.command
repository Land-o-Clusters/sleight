#!/bin/zsh
# sleight-arch opens this once per boot in Terminal. Submitters only write jobs.
set -eu
cd "${0:A:h}/../.."
/usr/bin/swift bench/live-jobs/host.swift --hide-terminal
exec node bench/live-jobs/spool.mjs run
