#!/usr/bin/env bash
# The Chat-facing OpenCode probes beside round.sh, for one binary, into one log.
#
#   extras.sh <label> <bin> <port>
#   → tmp/verify-cli/opencode/extra-<label>.log
#
# Runs chat_send.py, queue.py and takeback.py (full and mini), subagent_stop.py,
# scrollback.py --standalone and picture.py, each on its own port from <port> up
# (nine ports). Two chains run at once (full side, mini side); the log keeps
# each chain's output whole. Run old and new at once, ports 100 apart, and diff
# the logs with ids, pids, ports and times masked (see round.sh).
set -u
[ $# -eq 3 ] || { sed -n '2,11p' "$0"; exit 2; }
label=$1 bin=$2 port=$3
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
S="$ROOT/scripts/verify-cli/opencode"
out="${VERIFY_OUT:-$ROOT/tmp/verify-cli}/opencode"
mkdir -p "$out"
cd "$ROOT" || exit 1
chain() { # <log> then "<script> <port> [args…]" words
  local log=$1 script p
  shift
  : > "$log"
  while [ $# -gt 0 ]; do
    script=$1 p=$2
    shift 2
    local args=()
    while [ $# -gt 0 ] && [ "$1" != -- ]; do args+=("$1"); shift; done
    [ $# -gt 0 ] && shift
    echo "######## $script ${args[*]-} ($p)" >> "$log"
    case $script in
      scrollback.py) timeout 900 python3 "$S/$script" "$label" "$bin" "$p" --standalone >> "$log" 2>&1 ;;
      picture.py | subagent_stop.py) timeout 900 python3 "$S/$script" "$label" "$bin" "$p" >> "$log" 2>&1 ;;
      *) timeout 900 python3 "$S/$script" "$label" "$bin" "$p" "${args[@]}" >> "$log" 2>&1 ;;
    esac
    echo "######## exit $?" >> "$log"
  done
}
chain "$out/extra-$label-A.log" \
  chat_send.py "$port" full -- queue.py $((port + 1)) full -- takeback.py $((port + 2)) full -- \
  subagent_stop.py $((port + 3)) -- &
chain "$out/extra-$label-B.log" \
  chat_send.py $((port + 4)) mini -- queue.py $((port + 5)) mini -- takeback.py $((port + 6)) mini -- \
  scrollback.py $((port + 7)) -- picture.py $((port + 8)) -- &
wait
echo "$out/extra-$label-A.log $out/extra-$label-B.log"
