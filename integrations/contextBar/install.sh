#!/bin/bash
# Registers (1) the Codex hooks in ~/.codex/config.toml (2) the Claude statusLine and (3) the agy statusLine. No daemon, no resident process.
# Herdr mod/layout: already installed under ~/.config/herdr-app (copies in src/herdr/); see README.
# Hooks must be trusted once in Codex ("Trust all and continue" at startup, or /hooks) - this script cannot do that.
set -e
D=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$D/backup"
CFG=$HOME/.codex/config.toml
if grep -q '>>> contextBar hooks' "$CFG"; then echo "codex hooks: already present"; else
  [ -f "$D/backup/codex-config.toml" ] || cp "$CFG" "$D/backup/codex-config.toml"
  { echo; sed "s|@SCRIPT@|$D/src/codex_hook.sh|g" "$D/src/codex-hooks.toml"; } >> "$CFG"
  echo "codex hooks: added to $CFG (restart Codex and trust them)"
fi
S=$HOME/.claude/settings.json
if [ "$(jq -r '.statusLine.command // empty' "$S")" = "$D/src/claude_statusline.sh" ]; then echo "statusLine: already present"; else
  [ -f "$D/backup/claude-settings.json" ] || cp "$S" "$D/backup/claude-settings.json"
  jq --arg c "$D/src/claude_statusline.sh" '.statusLine = {type:"command", command:$c}' "$S" > "$S.tmp" && mv "$S.tmp" "$S"
  echo "statusLine: set in $S"
fi
A=$HOME/.gemini/antigravity-cli/settings.json
if [ ! -f "$A" ]; then echo "agy statusLine: skipped (no $A)"
elif [ "$(jq -r '.statusLine.command // empty' "$A")" = "$D/src/agy_statusline.sh" ]; then echo "agy statusLine: already present"; else
  [ -f "$D/backup/agy-settings.json" ] || cp -p "$A" "$D/backup/agy-settings.json"
  # stack_with_default keeps agy's own status line (our command prints nothing). cat > keeps the file mode.
  jq --arg c "$D/src/agy_statusline.sh" '.statusLine = {type:"command", command:$c, enabled:true, stack_with_default:true}' "$A" > "$A.ctxbar.tmp" && cat "$A.ctxbar.tmp" > "$A"
  rm -f "$A.ctxbar.tmp"
  echo "agy statusLine: set in $A (restart agy)"
fi
