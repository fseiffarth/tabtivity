#!/usr/bin/env bash
# Walk the Copilot screens checklist §1.5 names and save their frames.
#
#   scripts/verify-cli/copilot/screens.sh <label> <bin> [port]
#   → tmp/verify-cli/copilot/<label>/tui/{trust,idle,approval,after}@<cols>x<rows>.esc
#
# Offline: BYOK against stub_openai.py (`COPILOT_PROVIDER_*`, model `stub`),
# auto-update off, a fresh home per label. The folder trust question, idle,
# the `create` approval the stub forces at 110 and 60 columns, then Esc on it,
# then a 30-line `create` approval at 110x14 (`long`: 1.0.122 says how many
# lines a short terminal hides and wants a scroll to the end before approving),
# then Enter on it without scrolling (`longenter`).
# Each screen is waited for, not slept for: a loaded machine starts Copilot
# late, and a key sent early answers the trust question instead.
# Run it for the old and the new label, then replay both with
# parsers/frames.probe.ts (VERIFY_CLI=copilot).
set -euo pipefail
body=$(python3 -c 'print("\\n".join("line %d of the new file" % i for i in range(1, 31)))')
[ $# -ge 2 ] || { sed -n '2,11p' "$0"; exit 2; }
label=$1 bin=$2 port=${3:-47410}
case $bin in */*) bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")" ;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
home="${VERIFY_OUT:-$root/tmp/verify-cli}/copilot/$label/h-tui-$(date +%s)"
mkdir -p "$home/work"
exec python3 "$here/../tui.py" copilot "$label" tui --size 110x40 --home "$home" \
  --stub openai --port "$port" \
  --env "COPILOT_HOME=$home/.copilot" --env COPILOT_AUTO_UPDATE=false \
  --env "COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:$port/v1" \
  --env COPILOT_PROVIDER_API_KEY=test --env COPILOT_MODEL=stub \
  --step "wait:Do you trust:60" --step sleep:1 --step cap:trust --step key:Enter \
  --step "wait:Manual Approval:60" --step sleep:2 --step cap:idle \
  --step 'enter:STUB:CALL create {"path": "a.txt", "file_text": "hi\n"}' \
  --step "wait:Do you want:60" --step sleep:1 --step cap:approval \
  --step size:60x30 --step sleep:2 --step cap:approval \
  --step key:Escape --step sleep:3 --step cap:after \
  --step "enter:STUB:CALL create {\"path\": \"b.txt\", \"file_text\": \"$body\"}" \
  --step "wait:Do you want:60" --step size:110x14 --step sleep:2 --step cap:long \
  --step key:Enter --step sleep:3 --step cap:longenter \
  --step key:Escape --step sleep:2 \
  -- "$bin" --disable-client-telemetry
