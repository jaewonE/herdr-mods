# usages

상단 바에서 Claude·Codex·agy의 사용 한도를 확인하는 드롭다운(`usages`)과, 탭에 에이전트 작업 시간을 표시하는 탭 바(`tabs-with-timer`). 탭 바는 Herdr 기본 `tabs` mod의 수정본이다.

![Usages 드롭다운](../../docs/images/usages.png)

![탭의 작업 시간](../../docs/images/tab-timer.png)

## 설치와 제거

레이아웃의 탭 블록이 `tabs-with-timer`를 써야 한다. 처음이면 기본 `tabs`를 복제하고, 레이아웃에서 `"mod": "tabs"`를 `"mod": "tabs-with-timer"`로 바꾼 뒤 설치한다.

```sh
herdr-app do mod.clone '{"name":"tabs","as":"tabs-with-timer"}'
./install.sh
./uninstall.sh    # tabs-with-timer를 설치 전 상태로 되돌리고 usages를 지운다
```

## 사용량 조회

Claude 사용량 조회에서 `인증 만료(401)`가 발생하면 Claude Code CLI를 찾아 Haiku 5.5(`low`)로 OAuth 갱신을 시도한다. CLI가 정상 응답하면 macOS 키체인의 `Claude Code-credentials`를 다시 읽어 사용량을 한 번 더 조회한다. 갱신 시도 간격은 최소 5분이다.

## Ping

Usages 하단의 **새로고침** 오른쪽에 있는 **Ping**을 누르면 Claude, Codex, agy에 `hi`를 한 번씩 병렬로 보낸다. 공급자가 다음 사용량 창을 첫 요청부터 계산할 때 이 요청으로 창을 시작할 수 있다. 실행 중 버튼에 `Ping 중…`이 표시된다. 완료 후 각 CLI 이름 옆에 `Ping 성공`, `Ping 미설치` 또는 실패 사유(`Ping 모델 없음`, `Ping 인증 오류`, `Ping 한도 초과`, `Ping 네트워크 오류`, `Ping 시간 초과`, `Ping 실패`)를 표시하고 사용량을 다시 조회한다. 성공 표시에 마우스를 올리면 사용한 모델이 보인다.

### 모델 선택

Ping에 쓰는 모델이 없어서 실패하면(`Ping 모델 없음`) 팝업 아래쪽이 늘어나고, 그 공급자의 후보 모델이 버튼으로 나온다. 버튼을 누르면 그 모델을 저장하고 해당 공급자만 다시 Ping한다. 저장부터 이 단건 Ping이 끝날 때까지 하단 **Ping** 버튼은 비활성화된다(전체 Ping이 단건 결과를 이전 모델 결과로 덮지 않도록). 성공하면 블록이 접히고 사용량을 새로 조회한다. 저장한 모델은 이후 모든 Ping(UI와 터미널)에 사용한다. 인증·한도·네트워크·시간 초과 같은 다른 실패에서는 패널을 열지 않는다. `×`로 닫은 블록은 다음 Ping에서 다시 열린다(단건 Ping 도중 닫았으면 그 결과가 와도 닫힌 채로 둔다). 전체 Ping의 실행·응답 해석이 실패한 공급자는 헤더에 `Ping 실패`만 표시하고, 이전 Ping의 모델 오류 블록은 다시 열지 않는다.

- 후보와 추론 수준: Claude는 별칭 `haiku`, `sonnet`, `opus`(effort `low`). Codex는 `$CODEX_HOME/models_cache.json`(`CODEX_HOME`이 없으면 `~/.codex/models_cache.json`)에서 `visibility: "list"`이고 `supported_in_api`가 `false`가 아닌 모델을 priority 순으로 보여 주고, 각 모델의 `supported_reasoning_levels` 중 가장 낮은 effort를 쓴다(알 수 없는 값·형식은 무시하고 없으면 `low`). `display_name`이 문자열이 아니면 slug를 표시한다. 캐시 항목이 망가져 있으면 Codex 후보 조회만 실패로 처리하고 다른 공급자의 Ping 결과에는 영향이 없다. agy는 `agy models`에서 Claude·GPT·Orchestrator·3P를 뺀 패밀리별로 가장 낮은 접미사 ID(예: `gemini-4-carbon-low`)를 쓴다. agy는 ID가 effort를 정하므로 `--effort`를 넘기지 않는다.
- 하단 **모델** 버튼: 실패가 없어도 세 공급자의 현재 모델(기본값/사용자 지정)과 후보를 열어 바꿀 수 있다. 사용자 지정 상태이면 **기본값** 버튼으로 되돌린다. 후보 조회가 실패해도 현재 모델과 **기본값** 버튼은 표시된다. 모델 오류 블록이 열린 공급자도 **모델**로 열면 편집 화면이 우선한다. 팝업을 다시 열 때 편집 상태가 남아 있으면 후보를 자동으로 다시 불러온다. 다시 누르면 닫힌다.
- 기본값: Claude `claude-haiku-5-5`(low), Codex `gpt-6-luna`(low), agy `gemini-4-neon-low`.
- 설정 파일: `~/.config/herdr-app/data/usages-ping.json`(`HERDR_APP_HOME`이 있으면 그 아래 `data/`, 권한 0600). 공급자별 모델 ID, effort(agy는 `null`), 저장 시각만 담는다. 모델 ID는 영문·숫자로 시작하는 `[A-Za-z0-9._:-]` 80자 이하, effort는 `none|minimal|low|medium|high|xhigh|max|ultra` 중 하나만 허용한다(끝 개행 포함 값은 거부). JSON 문법 오류·UTF-8이 아닌 내용·잘못된 구조면 손상으로 보고, 쓰기와 같은 잠금(`usages-ping.json.lock`)을 잡은 뒤 다시 읽어 여전히 손상된 경우에만 `usages-ping.json.corrupt-<시각>-<pid>-<순번>`으로 옮기고 기본값으로 동작한다. 권한 등 일반 읽기 오류는 파일을 옮기지 않고 기본값으로 동작하며, 이때 저장은 `저장 실패`로 거부한다.

### 터미널

프로젝트 디렉터리에서 `/usr/bin/python3 src/usages/usage.py <명령>`(설치본은 `~/.config/herdr-app/mods/usages/usage.py`)으로 실행한다. 출력은 모두 한 줄 JSON이다.

```sh
usage.py ping [claude|codex|agy]                    # 전체 또는 한 공급자 Ping
usage.py ping-config                                 # 현재 모델·effort·출처(default/user)와 설정 파일 경로
usage.py ping-models <provider> [--exclude <model>]  # 후보 목록과 현재 설정(목록 실패 시에도 current 포함, ok:false)
usage.py set-ping-model <provider> <model> [--effort <e>]   # 저장 (형식만 검증, 목록 소속은 검증하지 않음)
usage.py reset-ping-model <provider|all>             # 기본값으로
```

각 CLI는 별도의 빈 임시 작업 디렉터리에서 실행되며 제한 시간은 30초다. 실패하면 stdout과 stderr 각각의 앞·뒤 4,096자를 공급자별 문구로 분류만 하고 원문은 출력하거나 저장하지 않는다. 우선순위는 공급자의 모델 오류 문구 → 429·한도 → 401/403·인증 실패 구절 → 네트워크 → 약한 인증·네트워크 문구 순이다(`authentication configuration already loaded` 같은 정보성 문구만으로는 인증 오류로 보지 않는다). Claude는 OAuth를 유지하는 `--safe-mode`를 사용한다. Codex는 로그인 파일만 임시 `CODEX_HOME`에 복사하고, agy는 macOS 키체인에 접근할 수 있는 임시 `HOME`을 사용한다(`agy models` 조회도 같다). 아래 명령은 백엔드가 전달하는 인자다. `<model>`과 `<effort>`는 위 설정에서 정해진다.

```sh
claude --safe-mode --model <model> --effort <effort> --no-session-persistence --setting-sources '' --strict-mcp-config --mcp-config '{"mcpServers":{}}' --disable-slash-commands --tools '' --settings '{"autoMemoryEnabled":false,"disableAllHooks":true}' --system-prompt 'Reply briefly.' -p hi
codex --no-daemon exec --ignore-user-config --ignore-rules --ephemeral --skip-git-repo-check --sandbox read-only -m <model> -c model_reasoning_effort=<effort> -c 'mcp_servers={}' -c project_doc_max_bytes=0 -c 'web_search="disabled"' --enable skip_host_skill_discovery --disable plugins --disable hooks --disable memories --disable apps --disable shell_tool --disable unified_exec --color never hi
agy --model <model> --disable-slash-commands --sandbox --print-timeout 25s -p hi
```

테스트: `/usr/bin/python3 -m unittest discover -s tests -v` (main.js 시나리오는 `tests/js/`에서 Herdr API를 대신하는 스텁으로 `node`가 실행한다. `node`가 없으면 그 테스트만 건너뛴다.)
