#!/usr/bin/env bash
# finder-reveal mod를 Herdr mods 폴더로 복사하고 herdr-app check를 실행한다.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$HERE/mod/finder-reveal"
DEST="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/finder-reveal"

mkdir -p "$DEST"
cp "$SRC/mod.json" "$SRC/link.js" "$DEST/"
echo "installed: $DEST"
herdr-app check "$DEST"
