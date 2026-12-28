#!/bin/bash
# Claude Code statusLine -> hc label ctx=<used>/<window>/<compact> (main panes only). Always exits 0, prints nothing.
exec 2>/dev/null
. "$(dirname "${BASH_SOURCE[0]}")/ctx_common.sh"
ctx_init || exit 0
IN=$(cat)
read -r USED WIN MODEL < <(printf '%s' "$IN" | jq -r '[(.context_window.total_input_tokens // ""), (.context_window.context_window_size // ""), (.model.id // "")] | map(tostring) | join(" ")' )
PCT=$(printf '%s' "$IN" | jq -r '.context_window.used_percentage // empty')
if [ -z "$PCT" ] || [ -z "$USED" ] || [ -z "$WIN" ]; then exit 0; fi
S=${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}
COMPACT=0
[ -f "$S" ] && COMPACT=$(jq -r --arg m "$MODEL" '.modelSettings[$m].autoCompactWindow // 0' "$S")
ctx_write "$USED/$WIN/$COMPACT"
exit 0
