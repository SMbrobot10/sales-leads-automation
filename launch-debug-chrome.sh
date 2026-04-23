#!/bin/bash
set -euo pipefail

PROFILE_DIR="${1:-$PWD/.chrome-cdp-profile}"
PORT="${CDP_PORT:-9222}"
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

mkdir -p "$PROFILE_DIR"

exec "$CHROME_BIN" \
  --remote-debugging-port="$PORT" \
  --user-data-dir="$PROFILE_DIR" \
  --no-first-run \
  --no-default-browser-check
