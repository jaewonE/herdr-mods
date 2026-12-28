#!/bin/bash
# Codex command hook -> hc label ctx=<used>/<window>/<compact> (main panes only).
# Events: SessionStart (clear label+cache), PostModelRequest (read rollout tail, write label).
# Always exits 0 and prints nothing (Codex may treat hook stdout as output/context).
exec >/dev/null 2>&1
. "$(dirname "${BASH_SOURCE[0]}")/ctx_common.sh"
ctx_init || exit 0
IN=$(cat)
[ -n "$CTXBAR_DEBUG" ] && { printf "%s %s\n" "$(date +%s.%N)" "$IN" >> "$CTXBAR_DEBUG"; } 2>/dev/null
read -r EV TP < <(printf '%s' "$IN" | jq -r '[(.hook_event_name // "-"), (.transcript_path // "-")] | join(" ")')
case "$EV" in
  SessionStart) ctx_clear; exit 0 ;;
  PostModelRequest) ;;
  *) exit 0 ;;
esac
# Stdin token_usage.total_tokens of PostModelRequest == the rollout's last_token_usage.total_tokens (verified),
# but the sync hook finishes BEFORE Codex appends that token_count record, so the rollout tail is one request
# late. => used = stdin value (no lag); window = model_context_window from the rollout tail.
USED=$(printf '%s' "$IN" | jq -r '.token_usage.total_tokens // empty')
tailrec(){ # sets TU/WIN from the newest valid token_count in the last 64KiB, 256KiB, 1MiB
  local N REC; TU=; WIN=
  for N in 65536 262144 1048576; do
    REC=$(tail -c "$N" "$TP" | jq -Rr 'fromjson? | select(.type=="event_msg" and .payload.type=="token_count" and .payload.info != null) | "\(.payload.info.last_token_usage.total_tokens) \(.payload.info.model_context_window)"' | tail -n 1)
    [ -n "$REC" ] && { read -r TU WIN <<<"$REC"; return 0; }
  done
  return 1
}
[ -f "$TP" ] || exit 0
if ! tailrec; then
  # First request of a session: the sync hook runs before Codex appends the first token_count, and waiting here would
  # only block Codex itself (measured: no growth during a wait). Derive the window like Codex does:
  # models_cache context_window * effective_context_window_percent / 100 (272000*95% = 258400 = rollout value).
  MC=${CODEX_MODELS_CACHE:-${CODEX_HOME:-$HOME/.codex}/models_cache.json}
  WIN=$(printf '%s' "$IN" | jq -r '.model // empty' | xargs -I{} jq -r --arg m {} '[.models[]? | select(.slug==$m)][0] | if . then ((.context_window * (.effective_context_window_percent // 100) / 100) | floor) else empty end' "$MC")
fi
[ -n "$USED" ] || USED=$TU
case "$USED" in ''|*[!0-9]*) exit 0 ;; esac
case "$WIN" in ''|*[!0-9]*) exit 0 ;; esac
CFG=${CODEX_CONFIG:-${CODEX_HOME:-$HOME/.codex}/config.toml}
COMPACT=$(grep -E '^[[:space:]]*model_auto_compact_token_limit[[:space:]]*=' "$CFG" 2>/dev/null | head -n 1 | sed -E 's/^[^=]*=[[:space:]]*([0-9]+).*/\1/')
case "$COMPACT" in ''|*[!0-9]*) COMPACT=0 ;; esac
ctx_write "$USED/$WIN/$COMPACT"
exit 0
