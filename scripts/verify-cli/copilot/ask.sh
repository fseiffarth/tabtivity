#!/usr/bin/env bash
# Draw Copilot's `ask_user` form for a short and a long question, to see where
# the answer choices sit (1.0.124: "Keep answer choices visible when Copilot
# asks a long question, and use Page Up and Page Down to read the rest").
#
#   scripts/verify-cli/copilot/ask.sh <label> <bin> [port]
#   → tmp/verify-cli/copilot/<label>/ask/{short,long,longdown,long14}@<cols>x<rows>.esc
#
# Offline: BYOK against stub_openai.py (the stub forces the tool call), auto-update
# off, a fresh home per run, as screens.sh. `long` is a 40-line question at 110x40,
# `longdown` after Page Down, `long14` the same question at 110x14. Replay with
# parsers/frames.probe.ts (VERIFY_CLI=copilot) for the Reader's `question`.
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,10p' "$0"; exit 2; }
label=$1 bin=$2 port=${3:-47420}
case $bin in */*) bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")" ;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
home="${VERIFY_OUT:-$root/tmp/verify-cli}/copilot/$label/h-ask-$(date +%s)"
mkdir -p "$home/work"
mk() { python3 -c '
import json,sys
n=int(sys.argv[1])
msg=" ".join("Detail line %d of a long question about the plan." % i for i in range(1,n+1)) if n else "Pick one?"
msg=msg if not n else "\n".join("Detail line %d of a long question about the plan." % i for i in range(1,n+1))+"\nPick one?"
print("STUB:CALL ask_user "+json.dumps({"message":msg,"requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["Alpha","Beta","Gamma","Delta"]}},"required":["choice"]}}))' "$1"; }
short=$(mk 0); long=$(mk 40)
exec python3 "$here/../tui.py" copilot "$label" ask --size 110x40 --home "$home" \
  --stub openai --port "$port" \
  --env "COPILOT_HOME=$home/.copilot" --env COPILOT_AUTO_UPDATE=false \
  --env "COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:$port/v1" \
  --env COPILOT_PROVIDER_API_KEY=test --env COPILOT_MODEL=stub \
  --step "wait:Do you trust:60" --step sleep:1 --step key:Enter \
  --step "wait:Manual Approval:60" --step sleep:2 \
  --step "enter:$short" --step "wait:Alpha:60" --step sleep:2 --step cap:short \
  --step key:Escape --step sleep:3 \
  --step "enter:$long" --step "wait:Detail line 1:60" --step sleep:2 --step cap:long \
  --step key:PageDown --step sleep:1 --step cap:longdown \
  --step size:110x14 --step sleep:2 --step cap:long14 \
  --step key:Escape --step sleep:2 \
  -- "$bin" --disable-client-telemetry
