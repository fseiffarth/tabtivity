#!/usr/bin/env bash
# An approval that must be scrolled to its end before it can be answered
# (1.0.126: "Yes" is drawn like an unavailable answer until the end is reached,
# and the mouse wheel scrolls the prompt; the wheel is not driven here). A
# 30-line `create` is drawn in a terminal that starts 110x14 (screens.sh draws
# it at 110x40 and shrinks it), then Enter at once (`enter`), and a second one
# with Page Down to the end first (`down`, then Enter: `downenter`).
#
#   scripts/verify-cli/copilot/scroll.sh <label> <bin> [port]
#   → tmp/verify-cli/copilot/<label>/scroll[-<tool>][-<rows>]/{trust,drawn,enter,down,downenter}@110x<rows>.esc
#
# VERIFY_ROWS=<n> sets the terminal's rows (default 14); VERIFY_TOOL=bash asks for a
# 30-line shell command instead of a `create`.
# Offline: BYOK against stub_openai.py, auto-update off, a fresh home per run.
# Replay two labels with parsers/frames.probe.ts (VERIFY_CLI=copilot).
set -euo pipefail
body=$(python3 -c 'print("\\n".join("line %d of the new file" % i for i in range(1, 31)))')
[ $# -ge 2 ] || { sed -n '2,12p' "$0"; exit 2; }
label=$1 bin=$2 port=${3:-47430}
rows=${VERIFY_ROWS:-14} tool=${VERIFY_TOOL:-create}
call() { # <file>
  if [ "$tool" = bash ]; then
    echo "STUB:CALL bash {\"command\": \"printf '%s' '$body' > $1\", \"description\": \"write a file\"}"
  else
    echo "STUB:CALL create {\"path\": \"$1\", \"file_text\": \"$body\"}"
  fi
}
case $bin in */*) bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")" ;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
home="${VERIFY_OUT:-$root/tmp/verify-cli}/copilot/$label/h-scroll-$(date +%s)"
mkdir -p "$home/work"
exec python3 "$here/../tui.py" copilot "$label" "scroll${VERIFY_TOOL:+-$VERIFY_TOOL}${VERIFY_ROWS:+-$VERIFY_ROWS}" --size 110x$rows --home "$home" \
  --stub openai --port "$port" \
  --env "COPILOT_HOME=$home/.copilot" --env COPILOT_AUTO_UPDATE=false \
  --env "COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:$port/v1" \
  --env COPILOT_PROVIDER_API_KEY=test --env COPILOT_MODEL=stub \
  --step "wait:Do you trust:60" --step sleep:1 --step cap:trust --step key:Enter \
  --step "wait:Manual Approval:60" --step sleep:2 \
  --step "enter:$(call b.txt)" \
  --step "wait:Do you want:60" --step sleep:2 --step cap:drawn \
  --step key:Enter --step sleep:3 --step cap:enter \
  --step "enter:$(call c.txt)" \
  --step "wait:Do you want:60" --step sleep:2 \
  --step key:PageDown,PageDown,PageDown,PageDown --step sleep:2 --step cap:down \
  --step key:Enter --step sleep:3 --step cap:downenter \
  -- "$bin" --disable-client-telemetry
