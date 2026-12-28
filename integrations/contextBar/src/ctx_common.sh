#!/bin/bash
# Shared by claude_statusline.sh, codex_hook.sh and agy_statusline.sh (source this file).
# ctx_init       : sets ID/D/HC; returns 1 unless HC_TERMINAL_ID is set, this terminal is a main pane (parent == null)
#                  and its foreground process is our ancestor (guards against a stale HC_TERMINAL_ID)
# ctx_write VAL  : hc label ctx=VAL only when it differs from the cached previous value
# ctx_clear      : remove the ctx label and the cache
ctx_init() {
  [ -n "$HC_TERMINAL_ID" ] || return 1
  HC=${CTXBAR_HC:-hc}
  D="${TMPDIR:-/tmp}/contextBar"; mkdir -p "$D" || return 1
  ID="$HC_TERMINAL_ID"
  ROLE_F="$D/$ID.role"; LAST_F="$D/$ID.last"
  local ROLE= FG=
  [ -f "$ROLE_F" ] && read -r ROLE FG < "$ROLE_F"
  [ "$ROLE" = sub ] && return 1
  # HC_TERMINAL_ID can be stale: a shared Codex app-server daemon keeps the env of the terminal it was started in.
  # Trust it only when that terminal's foreground process is one of our ancestors (cache "ROLE FGPID").
  if [ -z "$FG" ] || ! ctx_is_ancestor "$FG"; then
    read -r ROLE FG < <("$HC" get "$ID" --json | jq -r '[(if .parent == null then "main" else "sub" end), ((.foreground.pid // 0) | tostring)] | join(" ")')
    [ -n "$ROLE" ] || return 1
    [ "$ROLE" = sub ] && { echo "sub 0" > "$ROLE_F"; return 1; }
    ctx_is_ancestor "$FG" || return 1
    echo "$ROLE $FG" > "$ROLE_F"
  fi
  [ "$ROLE" = main ]
}
ctx_is_ancestor() { # $1 = pid; true if it is this shell or one of its ancestors
  [ -n "$1" ] && [ "$1" -gt 1 ] 2>/dev/null || return 1
  ps -A -o pid= -o ppid= | awk -v s=$$ -v t="$1" '{pp[$1]=$2} END{p=s; n=0; while (p>1 && n<64) {if (p==t) exit 0; p=pp[p]; n++} exit 1}'
}
ctx_write() {
  [ "$(cat "$LAST_F" 2>/dev/null)" = "$1" ] && return 0
  "$HC" label "$ID" "ctx=$1" >/dev/null && echo "$1" > "$LAST_F"
}
ctx_clear() {
  "$HC" label "$ID" "ctx=" >/dev/null
  rm -f "$LAST_F"
}
