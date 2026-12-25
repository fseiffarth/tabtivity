#!/usr/bin/env bash
# One Antigravity round's probes for one binary, in order, into one log.
#
#   round.sh <label> <bin> <port>
#   → tmp/verify-cli/antigravity/round-<label>.log
#
# Runs main.py (80 and 42 columns), second.py, hooks.py (events, turns, tabs,
# format), statusline.py (approval, rate), queued.py (44, 56), steps.py, signin.py (80x24, 42x24), store.py
# and remote.py, each on its own port from <port> up (sixteen ports). Use a
# fresh label per run: a reused home skips the first-run screens. <bin> must
# be a read-only copy (agy.py says why); its sha512 is logged before and after.
set -u
[ $# -eq 3 ] || { sed -n '2,11p' "$0"; exit 2; }
label=$1 bin=$2 port=$3
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
S="$ROOT/scripts/verify-cli/antigravity"
out="${VERIFY_OUT:-$ROOT/tmp/verify-cli}/antigravity"
mkdir -p "$out"
log="$out/round-$label.log"
export AGY_CLI_DISABLE_AUTO_UPDATE=true
cd "$ROOT" || exit 1
: > "$log"
n=0
step() { # <script> [mode] -- [extra]: the label, binary and next port go between
  local script=$1 pre=()
  shift
  while [ $# -gt 0 ] && [ "$1" != -- ]; do pre+=("$1"); shift; done
  [ $# -gt 0 ] && shift
  local p=$((port + n))
  n=$((n + 1))
  echo "######## $script ${pre[*]} $label $bin $p $*" >> "$log"
  timeout 900 python3 "$S/$script" "${pre[@]}" "$label" "$bin" "$p" "$@" >> "$log" 2>&1
  echo "######## exit $?" >> "$log"
}
sha512sum "$bin" | cut -c1-32 >> "$log"
step main.py
step main.py -- 42
step second.py
for mode in events turns tabs format; do step hooks.py "$mode"; done
for mode in approval rate; do step statusline.py "$mode"; done
step queued.py -- 44
step queued.py -- 56
step steps.py
for cols in 80 42; do
  echo "######## signin.py $label $cols" >> "$log"
  timeout 300 python3 "$S/signin.py" "$label" "$bin" "$cols" 24 >> "$log" 2>&1
  echo "######## exit $?" >> "$log"
done
echo "######## store.py $label" >> "$log"
timeout 300 python3 -I "$S/store.py" "$label" >> "$log" 2>&1
step remote.py
sha512sum "$bin" | cut -c1-32 >> "$log"
echo "$log"
