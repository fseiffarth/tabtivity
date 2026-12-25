#!/usr/bin/env bash
# Muse's screens on the echo provider (no login, no model), for the frame replay.
#
#   frames.sh <label> <bin>
#   → tmp/verify-cli/muse/<label>/ui/   trust, idle (1.5.5: the first-run panel,
#                                       skipped with Esc), a reply, the `/` menu, /model,
#                                       /settings, /help, /permissions, a `!` escape,
#                                       the reply at 60 and 42 columns
#   → tmp/verify-cli/muse/<label>/busy/ a slow turn (`--echo-delay-ms 6000`): the busy
#                                       row, a queued input, Ctrl+Enter, Esc, the end
#
# Run old and new, then `parsers/frames.probe.ts` (README, "Replay two labels") and
# `diff` the frames with escapes stripped. One home per label (`h-ui`), so the trust
# question comes only on the first launch.
set -uo pipefail
[ $# -eq 2 ] || { sed -n '2,12p' "$0"; exit 2; }
v=$1 bin=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
T="python3 -I $ROOT/scripts/verify-cli/tui.py"
H="${VERIFY_OUT:-$ROOT/tmp/verify-cli}/muse/$v/h-ui"
cd "$ROOT"
$T muse "$v" ui --home "$H" --env MUSE_NO_AUTO_UPDATE=1 --size 110x34 \
  --step sleep:7 --step cap:trust --step key:Enter --step sleep:4 --step cap:idle --step key:Escape --step sleep:1 \
  --step 'enter:hello there' --step sleep:5 --step cap:reply \
  --step 'type:/' --step sleep:2 --step cap:slash --step key:Escape --step key:C-u --step sleep:1 \
  --step 'enter:/model' --step sleep:3 --step cap:model --step key:Escape --step sleep:1 \
  --step 'enter:/settings' --step sleep:3 --step cap:settings --step key:Escape --step sleep:1 \
  --step 'enter:/help' --step sleep:3 --step cap:help --step key:Escape --step sleep:1 \
  --step 'enter:/permissions' --step sleep:3 --step cap:permissions --step key:Escape --step sleep:1 \
  --step 'enter:!echo hi' --step sleep:4 --step cap:bang \
  --step size:60x30 --step sleep:2 --step cap:reply60 --step size:42x24 --step sleep:2 --step cap:reply42 \
  -- "$bin" --provider echo
$T muse "$v" busy --home "$H" --env MUSE_NO_AUTO_UPDATE=1 --size 110x34 \
  --step sleep:7 --step cap:start --step 'enter:slow turn' --step sleep:2 --step cap:busy \
  --step 'enter:queued one' --step sleep:1 --step cap:queued --step key:C-Enter --step sleep:1 --step cap:ctrlenter \
  --step key:Escape --step sleep:2 --step cap:esc --step sleep:9 --step cap:done \
  -- "$bin" --provider echo --echo-delay-ms 6000
