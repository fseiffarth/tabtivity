#!/usr/bin/env bash
# The path-access prompt: a shell call that reads outside the work folder, with
# every tool allowed but not every path (1.0.123 shows the whole command and
# what it means to do above the question).
#
#   scripts/verify-cli/copilot/pathaccess.sh <label> <bin> [port]
#   → tmp/verify-cli/copilot/<label>/pathaccess/{trust,idle,pathaccess,after}@110x40.esc
#
# Offline: BYOK against stub_openai.py, auto-update off, a fresh home per run.
# Replay two labels with parsers/frames.probe.ts (VERIFY_CLI=copilot).
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,10p' "$0"; exit 2; }
label=$1 bin=$2 port=${3:-47420}
case $bin in */*) bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")" ;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
home="${VERIFY_OUT:-$root/tmp/verify-cli}/copilot/$label/h-pathaccess-$(date +%s)"
mkdir -p "$home/work"
git init -q "$home/work"
exec python3 "$here/../tui.py" copilot "$label" pathaccess --size 110x40 --home "$home" \
  --stub openai --port "$port" \
  --env "COPILOT_HOME=$home/.copilot" --env COPILOT_AUTO_UPDATE=false \
  --env "COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:$port/v1" \
  --env COPILOT_PROVIDER_API_KEY=test --env COPILOT_MODEL=stub \
  --step "wait:Do you trust:60" --step sleep:1 --step cap:trust --step key:Enter \
  --step "wait:Interactive:60" --step sleep:2 --step cap:idle \
  --step 'enter:STUB:CALL bash {"command": "cat /etc/hostname", "description": "read a file outside the folder"}' \
  --step "wait:Do you want:60" --step sleep:1 --step cap:pathaccess \
  --step key:Escape --step sleep:3 --step cap:after \
  -- "$bin" --disable-client-telemetry --allow-all-tools
