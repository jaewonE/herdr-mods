#!/bin/bash
# Install spaces-history (sidebar + history dialog, one mod) into ~/.config/herdr-app/mods and point the shown layout at spaces-history.
set -euo pipefail
cd "$(dirname "$0")"
H="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
LAYOUT="${1:-$(herdr-app status | python3 -c 'import sys,json;print(json.load(sys.stdin)["layout"])')}"
F="$H/layouts/$LAYOUT.json"
mkdir -p backup
if [ ! -f "backup/$LAYOUT.json.orig" ]; then cp "$F" "backup/$LAYOUT.json.orig"; fi
cp "$F" "backup/$LAYOUT.json.$(date +%Y%m%d-%H%M%S)"
# Change the layout first: fail (exit 1) when there is no Spaces block to point at us.
python3 - "$F" <<'PY'
import sys,re
p=sys.argv[1]; s=open(p).read()
n,count=re.subn(r'("mod"\s*:\s*)"spaces"', r'\1"spaces-history"', s)
if count==0 and '"spaces-history"' not in s:
    sys.exit("error: %s has no Spaces block (\"mod\": \"spaces\") and no spaces-history reference" % p)
open(p,'w').write(n)
print("replaced", count, "block(s) in", p)
PY
rsync -a --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' src/spaces-history/ "$H/mods/spaces-history/"
# Pre-merge installs had a separate space-history mod: move it to backup (not delete).
if [ -d "$H/mods/space-history" ]; then mv "$H/mods/space-history" "backup/space-history.mod.$(date +%Y%m%d-%H%M%S)"; fi
# uninstall.sh restores this layout.
grep -qx "$LAYOUT" .installed-layout 2>/dev/null || echo "$LAYOUT" >> .installed-layout
echo "layout: $LAYOUT (backup in backup/)"
