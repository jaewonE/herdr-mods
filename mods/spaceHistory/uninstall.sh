#!/bin/bash
# Restore the layout(s) install.sh changed (.installed-layout), then remove the files it installed.
# If another layout still refers to spaces-history, the mods are kept and a warning is printed.
set -euo pipefail
cd "$(dirname "$0")"
H="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
[ -f .installed-layout ] || { echo "no .installed-layout: nothing recorded by install.sh" >&2; exit 1; }
while read -r LAYOUT; do
  [ -n "$LAYOUT" ] || continue
  python3 - "$H/layouts/$LAYOUT.json" <<'PY'
import sys,re
p=sys.argv[1]; s=open(p).read()
open(p,'w').write(re.sub(r'("mod"\s*:\s*)"spaces-history"', r'\1"spaces"', s))
PY
  echo "restored layout $LAYOUT"
done < .installed-layout
rm -f .installed-layout
LEFT=$(grep -l '"spaces-history"' "$H"/layouts/*.json 2>/dev/null || true)
if [ -n "$LEFT" ]; then
  echo "WARNING: still referenced, mods NOT removed:" >&2; echo "$LEFT" >&2; exit 2
fi
# Remove only the files install.sh put there (Herdr's own gpui-kit.d.ts / jsconfig.json stay:
# install.sh excludes them, so a whole-folder rm would lose them for good).
for f in $(cd src/spaces-history && find . -type f ! -name gpui-kit.d.ts ! -name jsconfig.json); do
  rm -f "$H/mods/spaces-history/$f"
done
rmdir "$H/mods/spaces-history" 2>/dev/null || true  # only if nothing else is left in it
rm -rf "$H/mods/space-history"
echo "spaces-history files removed (Herdr-owned files kept; backups remain in backup/)"
