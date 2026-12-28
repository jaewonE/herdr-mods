#!/bin/bash
# Restore tabs-with-timer from the original backup and remove the usages mod.
set -euo pipefail
cd "$(dirname "$0")"
H="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
[ -d backup/tabs-with-timer.orig ] || { echo "no backup/tabs-with-timer.orig: nothing to restore" >&2; exit 1; }
rsync -a --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' backup/tabs-with-timer.orig/ "$H/mods/tabs-with-timer/"
rm -rf "$H/mods/usages"
echo "restored tabs-with-timer, removed usages"
