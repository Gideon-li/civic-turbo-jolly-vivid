#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -d /proc/self ] && [ "$(uname -s)" = "Linux" ]; then
  node scripts/preview.mjs stop || true
fi
if curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8080/; then
  exit 0
fi
mkdir -p .local
npm run dev >>.local/dev.log 2>&1 </dev/null &
