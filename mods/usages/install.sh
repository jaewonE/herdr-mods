#!/bin/bash
# Install the Usages dropdown: back up the shown tabs-with-timer mod, then rsync src/ into the mods folder.
set -euo pipefail
cd "$(dirname "$0")"
H="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
M="$H/mods/tabs-with-timer"
mkdir -p backup
if [ ! -d backup/tabs-with-timer.orig ]; then cp -R "$M" backup/tabs-with-timer.orig; fi
cp -R "$M" "backup/tabs-with-timer.$(date +%Y%m%d-%H%M%S)"
# usages first so the button's icon and overlay exist before tabs-with-timer reloads.
rsync -a --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' src/usages/ "$H/mods/usages/"
rsync -a --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' src/tabs-with-timer/ "$M/"
chmod +x "$H/mods/usages/usage.py"
echo "installed (backups in backup/)"
