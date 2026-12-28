#!/bin/bash
# Antigravity CLI (agy) statusLine -> hc label ctx=<used>/<window>/<compact> (main panes only). Always exits 0, prints nothing.
# total_input_tokens = current context size. used_percentage is relative to agy's auto-compact limit, not to
# context_window_size (measured on 1.6.1: 28391 tokens = 5.5451171875% of 512000, window 1048576), so compact = used * 100 / pct.
exec 2>/dev/null
. "$(dirname "${BASH_SOURCE[0]}")/ctx_common.sh"
ctx_init || exit 0
read -r USED WIN COMPACT < <(jq -r '.context_window | (.total_input_tokens // 0) as $u | (.used_percentage // 0) as $p
  | [$u, (.context_window_size // 0), (if $p > 0 then ($u * 100 / $p | round) else 0 end)] | join(" ")')
case "$USED$WIN$COMPACT" in ''|*[!0-9]*) exit 0 ;; esac
# 0 tokens = new conversation, no response yet: drop the value left by the previous conversation or agent.
if [ "$USED" -eq 0 ]; then [ -f "$LAST_F" ] && ctx_clear; exit 0; fi
[ "$WIN" -gt 0 ] || exit 0
ctx_write "$USED/$WIN/$COMPACT"
exit 0
