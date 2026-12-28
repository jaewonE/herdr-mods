#!/bin/bash
# agent-history를 설치한다: mods/agent-history에 파일을 넣고, 레이아웃(기본 won-way)의 sidebar-lists에서
# spaces와 agents 사이에 History 블록 하나를 넣는다. 두 번 실행해도 블록은 하나다.
# 쓰기 전에 backup/에 레이아웃과 기존 설치본을 복사한다. HERDR_APP_HOME을 따른다.
# 사용법: install.sh [레이아웃 이름]
set -euo pipefail
exec env PYTHONDONTWRITEBYTECODE=1 python3 "$(cd "$(dirname "$0")" && pwd)/installer.py" install "${1:-won-way}"
