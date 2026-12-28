#!/bin/bash
# Removes only this project's Codex hook block and the Claude/agy statusLine, and clears ctx labels. Herdr mod/layout: restore backup/main-children.json if wanted.
D=$(cd "$(dirname "$0")" && pwd)
CFG=$HOME/.codex/config.toml
sed -i '' '/^# >>> contextBar hooks/,/^# <<< contextBar hooks/d' "$CFG"
S=$HOME/.claude/settings.json
if [ "$(jq -r '.statusLine.command // empty' "$S")" = "$D/src/claude_statusline.sh" ]; then
  jq 'del(.statusLine)' "$S" > "$S.tmp" && mv "$S.tmp" "$S"
fi
A=$HOME/.gemini/antigravity-cli/settings.json
if [ "$(jq -r '.statusLine.command // empty' "$A" 2>/dev/null)" = "$D/src/agy_statusline.sh" ]; then
  jq '.statusLine = {type:"", command:"", enabled:true}' "$A" > "$A.ctxbar.tmp" && cat "$A.ctxbar.tmp" > "$A"; rm -f "$A.ctxbar.tmp"
fi
for t in $(hc ls --json | jq -r '.terminals[].address'); do hc label "$t" ctx= >/dev/null 2>&1; done
rm -rf "${TMPDIR:-/tmp}/contextBar"
echo removed
