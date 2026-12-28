#!/bin/sh
# Claude Code hooks can run outside Herdr. Leave those sessions untouched.
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
export PATH="$HOME/.local/bin:$PATH"
python3 "$(dirname "$0")/claude-label.py" 2>/dev/null
exit 0
