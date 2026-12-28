#!/bin/bash
# agent-history를 제거한다: 레이아웃에서 자기 History 블록만 빼고 mods/agent-history를 지운다. 먼저 backup/에 사본을 둔다.
# 색인(~/.local/state/herdr-agent-history)에는 대화 본문이 있어 사용자가 직접 지운다.
# 사용법: uninstall.sh [레이아웃 이름]
set -euo pipefail
exec env PYTHONDONTWRITEBYTECODE=1 python3 "$(cd "$(dirname "$0")" && pwd)/installer.py" uninstall "${1:-won-way}"
