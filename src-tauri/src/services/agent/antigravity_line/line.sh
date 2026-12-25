#!/bin/sh
# @DISPLAY@: Antigravity's status-line command (1.5.29+, `statusLine` in
# .gemini/antigravity-cli/settings.json, registered with stack_with_default so
# its footer and rows stay as they are). Antigravity runs it with a JSON
# payload on stdin whenever the line redraws; it prints NOTHING and always
# exits 0. It leaves the tab's own conversation's figures in <uid>.agyline
# (context left, effort, title) and an approval wait in the turn record
# <uid>.turn, which the hook (the one script that writes working and done)
# shares:
#   tool_confirmation_pending true  + record "working"  -> "decision"
#   pending gone      + record "decision" -> "done" (agent_state idle: the turn
#                                           was cancelled) or "working"
# Nothing else is ever written to the turn record, so a late run cannot bring
# a finished turn back to working or to a question. Managed by @DISPLAY@; do
# not edit.
#
# Only the tab's own conversation counts: @ENV@TAB_AGENT names Antigravity
# (set at the spawn), ANTIGRAVITY_AGENT marks an `agy -p` the agent started,
# and the payload's conversation must be the one the hook recorded for the tab.
dir=@LIVE_DIR@
@LIVE_SLICE@
[ "${@ENV@TAB_AGENT-}" = agy ] || exit 0
[ -z "${ANTIGRAVITY_AGENT-}" ] || exit 0
uid=${@ENV@TAB_UID-}
h='[0-9a-fA-F]'
uuid="$h$h$h$h$h$h$h$h-$h$h$h$h-$h$h$h$h-$h$h$h$h-$h$h$h$h$h$h$h$h$h$h$h$h"
case $uid in $uuid) ;; *) exit 0 ;; esac
# One `"key"=value` line for each key read, in the payload's order (the
# first of a key wins). A key matches only where it is one: inside a JSON
# string every quote is escaped.
vals=$(tr '\n\r' '  ' | grep -aoE '"(conversation_id|agent_state|conversation_title|effort|context_window_size|remaining_percentage|tool_confirmation_pending)"[[:space:]]*:[[:space:]]*("([^"\\]|\\.)*"|-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?|true|false|null)' | sed -E 's/^("[a-z_]+")[[:space:]]*:[[:space:]]*/\1=/')
while IFS= read -r l; do
  v=${l#*=}
  case $v in \"*\") s=${v#\"}; s=${s%\"} ;; *) s= ;; esac
  case $l in
    '"conversation_id"='*) [ "${conv+x}" ] || conv=$s ;;
    '"agent_state"='*) [ "${state+x}" ] || state=$s ;;
    '"conversation_title"='*) [ "${title+x}" ] || title=$s ;;
    '"effort"='*) [ "${effort+x}" ] || effort=$s ;;
    '"context_window_size"='*) [ "${size+x}" ] || size=$v ;;
    '"remaining_percentage"='*) [ "${left+x}" ] || left=$v ;;
    '"tool_confirmation_pending"='*) [ "$v" = true ] && pending=1 ;;
  esac
done <<PAYLOAD
$vals
PAYLOAD
case ${conv-} in $uuid) ;; *) exit 0 ;; esac
rec=
[ ! -f "$dir/$uid" ] || read -r rec < "$dir/$uid"
[ "$rec" = "$conv" ] || exit 0
# The approval wait. Only from working, and only back from decision.
cur=
[ ! -f "$dir/$uid.turn" ] || read -r cur _ < "$dir/$uid.turn"
want=
if [ -n "${pending-}" ]; then
  [ "$cur" != working ] || want=decision
elif [ "$cur" = decision ]; then
  want=working
  [ "${state-}" != idle ] || want=done
fi
[ -z "$want" ] || printf '%s %s' "$want" "$(date +%s)" > "$dir/$uid.turn" 2>/dev/null
# The figures. A size that is not whole digits, a percentage that is not a
# number, or a figure not read, is null.
case ${size-} in ''|*[!0-9]*) size=null ;; esac
case ${left-} in ''|*[!0-9.eE+-]*) left=null ;; esac
case ${effort-} in *[!A-Za-z0-9_-]*) effort= ;; esac
[ "${#effort}" -le 24 ] || effort=
[ "${#title}" -le 600 ] || title=
old=
[ ! -f "$dir/$uid.agyline" ] || read -r old < "$dir/$uid.agyline"
# A payload without the title (it is sent only once generated) keeps the one
# this conversation's record already has.
if [ -z "$title" ]; then
  case $old in
    '{"c":"'"$conv"'"'*'"t":"'*) title=${old#*'"t":"'}; title=${title%'"}'} ;;
  esac
fi
new=$(printf '{"c":"%s","w":%s,"p":%s,"e":"%s","t":"%s"}' "$conv" "$size" "$left" "$effort" "$title")
[ "$new" != "$old" ] || exit 0
tmp="$dir/.$uid.agyline.$$"
if printf '%s\n' "$new" > "$tmp" 2>/dev/null; then
  mv -f "$tmp" "$dir/$uid.agyline" 2>/dev/null || rm -f "$tmp"
else
  rm -f "$tmp"
fi
exit 0
