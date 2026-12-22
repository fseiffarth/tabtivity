#!/bin/sh
# @DISPLAY@: Claude's status-line command in a tab on the saved long-lived
# token, passed with --settings at the launch. Claude runs it with a JSON
# payload on stdin. It notes the account's 5-hour and weekly figures
# (rate_limits, there once the session has had an answer), then runs the
# user's own status-line command, handed over as the first argument, on the
# same payload; without one it prints nothing and no line is drawn. Managed by
# @DISPLAY@; do not edit.
#
# <uid>.limits is what this session last said, claude.limits what the scope's
# sessions last said: "<5h used> <5h reset> <week used> <week reset>", "-" for
# a figure not given. Written only when this session's figures changed, so an
# idle session drawn again never puts its old ones over a newer session's.
dir=@LIVE_DIR@
@LIVE_SLICE@
input=$(cat)
note() {
  uid=${@ENV@TAB_UID-}
  h='[0-9a-fA-F]'
  uuid="$h$h$h$h$h$h$h$h-$h$h$h$h-$h$h$h$h-$h$h$h$h-$h$h$h$h$h$h$h$h$h$h$h$h"
  case $uid in $uuid) ;; *) return ;; esac
  # A key matches only where it is one: inside a JSON string every quote is
  # escaped.
  new=$(printf '%s\n' "$input" | LC_ALL=C awk '
    function num(o, k) {
      if (!match(o, "\"" k "\"[ \t]*:[ \t]*[0-9][0-9.]*")) return "-"
      o = substr(o, RSTART, RLENGTH)
      sub(/^.*:[ \t]*/, "", o)
      return o
    }
    function win(k, o) {
      if (!match(s, "\"" k "\"[ \t]*:[ \t]*[{][^{}]*[}]")) return "- -"
      o = substr(s, RSTART, RLENGTH)
      return num(o, "used_percentage") " " num(o, "resets_at")
    }
    { s = s $0 " " }
    END {
      if (!match(s, /"rate_limits"[ \t]*:[ \t]*[{]/)) exit
      s = substr(s, RSTART + RLENGTH)
      print win("five_hour") " " win("seven_day")
    }')
  case $new in ''|'- - - -') return ;; esac
  old=
  [ ! -f "$dir/$uid.limits" ] || read -r old < "$dir/$uid.limits"
  [ "$new" != "$old" ] || return
  for name in "$uid.limits" claude.limits; do
    tmp="$dir/.$uid.limits.$$"
    if printf '%s\n' "$new" > "$tmp"; then
      mv -f "$tmp" "$dir/$name" || rm -f "$tmp"
    else
      rm -f "$tmp"
    fi
  done
}
note 2>/dev/null
[ -n "${1-}" ] || exit 0
printf '%s' "$input" | sh -c "$1"
