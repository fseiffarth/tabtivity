#!/usr/bin/env bash
# Assisted Permissions' approval and the `/model` command, offline.
# 1.0.128: "Assisted shell approval prompts summarize what long or compound
# commands do before you decide", and no second prompt after approving a shell
# command that touches paths outside the workspace.
#
#   scripts/verify-cli/copilot/assisted.sh <label> <bin> [port]
#   → tmp/verify-cli/copilot/<label>/assisted/{idle,model,perms,enabled,approval,after}@110x40.esc
#
# `/model` under BYOK opens the settings pane, not the picker (the picker needs
# a signed-in account: not covered). `/permissions` option 2 switches the
# session to Assisted Permissions; the stub's reply is no safety verdict, so the
# compound `bash` call it forces is expected to fall back to the usual prompt.
# Offline: BYOK against stub_openai.py, auto-update off, a fresh home per run.
# Replay two labels with parsers/frames.probe.ts (VERIFY_CLI=copilot).
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,15p' "$0"; exit 2; }
label=$1 bin=$2 port=${3:-47440}
case $bin in */*) bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")" ;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
home="${VERIFY_OUT:-$root/tmp/verify-cli}/copilot/$label/h-assisted-$(date +%s)"
mkdir -p "$home/work"
git init -q "$home/work"
exec python3 "$here/../tui.py" copilot "$label" assisted --size 110x40 --home "$home" \
  --stub openai --port "$port" \
  --env "COPILOT_HOME=$home/.copilot" --env COPILOT_AUTO_UPDATE=false \
  --env "COPILOT_PROVIDER_BASE_URL=http://127.0.0.1:$port/v1" \
  --env COPILOT_PROVIDER_API_KEY=test --env COPILOT_MODEL=stub \
  --step "wait:Do you trust:60" --step key:Enter \
  --step "wait:Manual Approval:60" --step sleep:2 --step cap:idle \
  --step "enter:/model" --step sleep:4 --step cap:model --step key:Escape --step sleep:1 \
  --step "enter:/permissions" --step "wait:Select Permission Mode:30" --step sleep:1 --step cap:perms \
  --step key:Down --step key:Enter --step "wait:Assisted Permissions are enabled:30" --step sleep:2 --step cap:enabled \
  --step 'enter:STUB:CALL bash {"command": "cd /etc && cat hostname | tr a-z A-Z && ls /usr/share | head -3 && echo done > /tmp/assisted-probe-out", "description": "compound command touching paths outside the folder"}' \
  --step "wait:Do you want:60" --step sleep:2 --step cap:approval \
  --step key:Escape --step sleep:3 --step cap:after \
  -- "$bin" --disable-client-telemetry
