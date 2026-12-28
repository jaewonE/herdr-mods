# contextBar

![컨텍스트 막대](../../docs/images/context-bar.png)

Herdr 메인 패널(parent 없는 터미널)의 Claude Code·Codex·agy 컨텍스트 사용량을 pane 헤더 막대로 표시한다. 상주 프로세스 없음.
- 라벨 계약: `hc label <터미널> ctx=<used>/<window>/<compact>` (정수 토큰, compact 모르면 0). 서브에이전트 터미널엔 쓰지 않는다.
- 공통: `src/ctx_common.sh`(메인 판정 + 역할 캐시 `$TMPDIR/contextBar/<id>.role` + 값 변경 시에만 쓰기).
- Claude Code: `src/claude_statusline.sh`가 `~/.claude/settings.json`의 `statusLine`으로 등록.
- Codex: `src/codex_hook.sh`가 `~/.codex/config.toml`의 훅 2개(`SessionStart`=라벨 지움, `PostModelRequest`=라벨 갱신)로 등록. used는 훅 stdin의 `token_usage.total_tokens`, window는 rollout 끝 `token_count.model_context_window`(첫 요청은 models_cache로 계산).
- agy: `src/agy_statusline.sh`가 `~/.gemini/antigravity-cli/settings.json`의 `statusLine`으로 등록(`stack_with_default: true`라 agy 기본 상태 줄은 유지). 압축 눈금은 `used_percentage`에서 역산한다.
- Herdr: `src/herdr/pane-ctx`는 기본 `pane` mod의 수정본이다. `~/.config/herdr-app/mods/pane-ctx/`로 복사하고, 레이아웃에서 pane header의 `"mod": "pane"`을 `"mod": "pane-ctx"`로 바꾼다. 전경 프로그램이 claude/codex/agy가 아니거나 에이전트가 재시작되어 값이 옛 프로세스 것이면 막대를 숨긴다.
- 설치 `./install.sh`(Codex 훅 + Claude·agy statusLine, 멱등), 제거 `./uninstall.sh`(이 프로젝트 훅 블록·statusLine만 제거, 라벨 정리). 원본: `backup/`.
- **훅 신뢰 승인(사용자 1회)**: 훅은 승인 전엔 실행되지 않는다. Codex를 (재)시작하면 "Hooks need review" 창이 뜬다 → **Trust all and continue**. 나중에 `/hooks`에서도 가능. 영구 bypass 옵션은 쓰지 않는다. 스크립트 경로를 바꾸면 다시 승인해야 한다.
- **Codex는 `--no-daemon`으로 실행해야 막대가 뜬다**. 공유 app-server 데몬으로 실행하면 훅이 데몬 환경의 오래된 `HC_TERMINAL_ID`를 받으므로, `ctx_common.sh`가 foreground PID가 조상이 아닐 때 라벨을 쓰지 않는다(다른 패널 오기록 방지).
- 훅 이름은 `statusMessage`로 지정(`/hooks` 목록의 제목). Codex 막대의 자동 압축 눈금은 `config.toml`에 `model_auto_compact_token_limit`이 있을 때만 표시.
- 테스트: `bash tests/test_all.sh`. 디버그: `CTXBAR_DEBUG=<파일>`이면 훅 stdin을 기록.
