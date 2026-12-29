#!/bin/sh
# Match bin/sleight-mcp's Node selection, with the benchmark's private entry point.
set -eu
APP_NODE="${SLEIGHT_CHATGPT_APP:-/Applications/ChatGPT.app}/Contents/Resources/cua_node/bin/node"
if [ -x "$APP_NODE" ]; then
  NODE="$APP_NODE"
elif command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
else
  echo 'sleight benchmark: ChatGPT.app or Node.js is required' >&2
  exit 1
fi
exec "$NODE" "$(dirname "$0")/approval-server.mjs" "$@"
