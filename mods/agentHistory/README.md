# agentHistory

Herdr 사이드바의 Spaces 아래에 **History** 영역을 만들고, 과거 claude·codex·agy 대화를 검색하고 읽고 이어 가는 mod.

![History 검색 탭](../../docs/images/agent-history.png)

- 사이드바: 지금 선택된 Space의 대화 중 Agents에서 실행 중인 세션을 제외한 최근 5개 + 더보기, 머리글 오른쪽에 검색 아이콘(툴팁 "대화 검색").
- 검색 탭(`tab.new {mod:"agent-history", props:{role:"search"}}`, 이름 History): 전체 키워드 검색, 앱(Claude/ChatGPT/Gemini)·Space 필터, "자동 실행 포함" 토글, 왼쪽 목록 + 오른쪽 대화 보기, 이어하기·복사본으로 이어하기·세션 ID 복사.
- 이미 열려 있는 검색 탭이 있으면 새로 만들지 않고 그 탭으로 가서 `shared("history.request")`로 새 필터·선택을 받는다.

## 구성

| 경로 | 내용 |
|---|---|
| `src/agent-history/main.js` | 역할 분배(기본 사이드바, `role: "search"`, `role: "spaceMenu"`) |
| `src/agent-history/sidebar.js`, `search.js`, `spacemenu.js` | 세 화면 |
| `src/agent-history/lib.js`, `pure.js` | herdr 호출·이어하기 / herdr에 기대지 않는 순수 함수(node 시험 대상) |
| `src/agent-history/bin/agent-history`, `agent_history.py` | 색인·검색 보조 프로그램(Python 3.9 표준 라이브러리, `/usr/bin/python3`) |
| `src/agent-history/config.example.json` | 앱별 추가 인자 예시. 설치되면 `config.json`으로 복사된다 |
| `install.sh`, `uninstall.sh`, `installer.py` | 레이아웃 `won-way`의 `sidebar-lists`에서 `spaces`와 `agents` 사이에 블록 하나를 넣고 뺀다 |
| `tests/` | `test_agent_history.py`·`test_installer.py`(Python), `test_pure.mjs`(node) |

## 명령으로 열기
`agent-history.search`는 사이드바 복사본이 `nextCommand()`로 받는다. 명령 팔레트("대화 검색", mod.json `palette`)와 `herdr-app do agent-history.search`로 쓴다. **인자는 `nextCommand()`로 오지 않는다**(이름 문자열만 온다). 필터를 정해 열려면 `herdr-app do tab.new --mod agent-history --props '{"role":"search","query":"메뉴","apps":["claude"],"spaceId":"sp…"}' --name History`(props의 `query`/`apps`/`spaceId`/`select`를 시작값으로 받는다). 이미 열린 검색 탭이 있으면 이 명령은 그 탭으로 가기만 한다.

## 보조 프로그램

모든 하위 명령은 JSON 한 덩어리를 낸다. 검색어는 `--` 뒤에 둔다(`-`로 시작하는 검색어 때문).

```
agent-history index [--rebuild]
agent-history list --folder F [--exclude-session app:id] [--folder F2] [--exclude-folder G] --limit 5
agent-history search [--app claude,codex,agy] [--space-folder F] [--exclude-folder G] [--path P] [--span lo,hi] [--offset N] [--limit 50] [--include-auto] -- <검색어>
agent-history show <app> <id> [--query q] [--offset N] [--limit 40]
agent-history resume-info <app> <id>
agent-history status
```

- 색인 DB: `~/.local/state/herdr-agent-history/index.sqlite`(폴더 700, 파일 600). 대화 본문이 들어 있어 저장소에 두지 않는다. 지우려면 폴더를 지우면 된다(다음 `index`가 다시 만든다).
- 원본(`~/.claude`, `~/.codex`, `~/.gemini`)은 읽기만 한다. 외부 SQLite는 `mode=ro`, 안 되면 `immutable=1`로 연다.
- 검색: FTS5 trigram. 두 글자 이하 검색어는 LIKE. 여러 단어는 한 세션 안에서 모두 나오면 일치. `"` `*` `%` `_` `-`는 문법이 아니라 글자로 다룬다. 제목·폴더도 검색 대상이다.
- 시험용 환경변수: `AGENT_HISTORY_HOME`, `AGENT_HISTORY_CLAUDE`, `AGENT_HISTORY_CODEX`, `AGENT_HISTORY_CODEX_DB`, `AGENT_HISTORY_AGY`, `AGENT_HISTORY_ZSTD`.

## 설치와 제거

```
./install.sh        # 설치(두 번 실행해도 블록은 하나). 먼저 backup/에 레이아웃과 기존 설치본을 복사한다
./uninstall.sh      # 자기 블록과 mods/agent-history만 지운다
```

### 크기(높이)
사이드바의 Spaces·History·Agents는 모두 `size: {weight}`다(새 설치 기본 History 0.8, 나머지 1, 최소 90px). 막대를 끌 때 맞닿은 두 영역만 변하고 나머지는 그대로다. 하나만 px면 weight는 "px 형제가 남긴 공간의 몫"이라 px가 바뀔 때마다 남는 공간이 바뀌어 맞닿지 않은 영역까지 움직인다(예전 증상).
- 설치 시 History가 px면 weight로 옮긴다(`px × 형제 weight 합 ÷ (725 − px)`, 207px → 0.8). 이미 weight면 사용자 값을 둔다. 사용자가 끌어 저장된 px(`layouts/.state/`)가 있으면 파일 px 대신 그 값을 옮긴다(앱은 파일의 이 항목이 바뀌면 저장된 클릭을 버린다).
- 725는 가정한 목록 높이라 창 높이가 다르면 겉보기 높이가 조금 달라진다. 정확히 맞추려면 `herdr-app do layout.resize --id history --weight <값>`.
- 파일은 이미 weight인데 저장된 px만 남았으면 실행 중인 앱에 `layout.resize`를 보낸다. 앱이 꺼져 있거나 다른 레이아웃을 쓰는 중이거나 `HERDR_APP_HOME`이 기본 앱이 아니면 명령을 보내지 않고 할 일을 안내한다(설치는 성공).

`HERDR_APP_HOME`을 따른다. Herdr 소유 `gpui-kit.d.ts`·`jsconfig.json`은 복사도 삭제도 하지 않는다.
설정(`mods/agent-history/config.json`)은 설치가 덮어쓰지 않는다.

```json
{ "extraArgs": { "claude": [], "codex": [], "agy": [] } }
```

권한 확인을 건너뛰는 플래그는 기본으로 넣지 않는다. 쓰고 싶으면 위 배열에 직접 적는다(명령 이름 바로 뒤에 붙는다).

## 시험

```
/usr/bin/python3 -m unittest discover -s tests      # 보조 프로그램(지어낸 픽스처)
node --test tests/test_pure.mjs                      # 순수 함수
herdr-app check src/agent-history                    # mod 로드·렌더
```

## 검색 탭 배치(3차)
- 검색창·`앱 ▾`·`Space ▾`·개수·"자동 실행 포함"은 목록 위쪽에만 있고, 대화는 탭 맨 위부터 전체 높이를 쓴다. 글씨는 전반적으로 1px 줄였다.
- 목록 기본 폭 267px(최소 200, 대화 최소 320). 구분선(보이는 선 1px, 잡는 영역 7px)을 끌어 바꾸고, 폭은 `localStorage`(`listWidth`)에 저장한다. 더블 클릭하면 267px로 돌아간다. 창이 좁아지면 표시 폭만 줄고 저장값은 그대로다. 620px보다 좁으면 목록/대화를 번갈아 보여 준다.
- 앱 필터는 드롭다운 다중 선택(처음에는 모두 체크). 누르면 바로 반영되고 메뉴는 열려 있다. 모두 끄면 "앱을 하나 이상 선택하세요."를 보인다. `props.apps`가 없으면 모두 체크. 시험용 `props.listWidth`(저장 안 함)도 받는다.
- 사이드바에서 대화를 열 때(`select`) 그 앱이 꺼져 있으면 앱 필터를 모두 체크로 되돌린다. 필터 메뉴에서 온 요청은 입력창 포커스와 보이는 쪽을 바꾸지 않는다.

## 태그 검색(4차)
검색창 한 줄에 태그와 키워드를 섞어 쓴다(순서 무관). 입력창 오른쪽 `?`에 도움말이 있다. 예: `메뉴 space:CareTrace after:2026-12-01`

| 태그 | 뜻 |
|---|---|
| `space:이름` | 이름에 그 글자가 든, 지금 열려 있는 이 Mac의 Space(대소문자 무시). 닫힌 Space는 찾지 않는다. 여러 개 맞으면 모두 |
| `path:경로` | `~`·`/`로 시작하면 그 폴더와 하위(`path:~`는 홈 아래 전체), 아니면 폴더 경로에 그 글자가 든 것 |
| `after:날짜` / `before:날짜` | 그 날 이후 / 이전. **그 날은 제외**(구글 방식). `after:2026`처럼 연도만도 됨 |
| `date:날짜` | 정확히 그 날 하루. `after`와 `before`가 같은 날이어도 같다 |
| `app:이름` | claude, chatgpt(=codex), gemini(=agy), 쉼표로 여러 개 |

- 날짜는 `YYYY-MM-DD`·`YYYY/MM/DD`·`YYYYMMDD`(월·일 한 자리 가능), 이 Mac의 시간대, 시간은 지원하지 않는다. 기준은 마지막 활동 시각. 날 경계는 달력으로 계산한다.
- 같은 태그를 여러 번 쓰면 `space`·`path`·`app`·`date`는 OR, `after`는 가장 늦은 것, `before`는 가장 이른 것. 다른 태그·키워드는 AND. 빈칸이 있는 값은 `space:"My Space"`. 목록에 없는 `단어:값`(`http://…`)과 `"space:abc"`는 평범한 키워드.
- `space:`·`app:` 태그가 있으면 드롭다운(버튼에 "태그"로 표시)보다 우선하고, 태그를 지우면 원래 선택으로 돌아간다. 태그만 있으면 대화의 끝을 보여 준다.
- 유효하지 않은 태그(읽지 못한 날짜·시간이 붙은 날짜·`date:2026`, 열려 있는 Space 없음(닫힌 Space 이름 포함), 모르는 앱, 뒤집히거나 사이에 든 날이 없는 `after`/`before`, `date`와 어긋나는 기간)는 **그 태그만** 검색에서 빼고 검색창 아래 경고 상자에 이유를 보인다(입력 중에는 1초 멈추거나 빈칸을 친 뒤에). Enter를 누르면 입력창에서도 지우고, 경고는 다음 입력까지 남는다.
- 사이드바 "더보기"는 검색어를 비우고 그 Space 전체를 보여 준다.
- Claude의 압축 요약문(`isCompactSummary`)은 색인하지 않는다(스키마 4). 스키마가 오르면 원본이 있는 Claude 세션만 다시 읽고 `missing` 세션은 그대로 둔다.

## 사이드바에서 실행 중인 대화 숨기기(5차)

Agents에 표시되는 대화는 상태와 Space에 관계없이 사이드바에서 숨긴다. 부모 아래 표시되는 하위 에이전트도 포함한다. 검색 탭과 더보기에서는 실행 중인 대화도 찾을 수 있다. 보조 프로그램의 list는 반복 가능한 `--exclude-session app:id`를 전체 건수와 5개 제한보다 먼저 적용한다. 전부 숨기면 “실행 중인 대화만 있습니다.”를 표시한다.

Claude는 활성 에이전트의 세션 라벨을 읽는다. Codex와 agy는 터미널의 전경 프로세스가 연 파일에서 세션 하나를 확인할 수 있을 때만 숨긴다. 에이전트 목록과 라벨·PID 변경은 1초마다, 같은 PID에서 열린 파일 변경은 창이 보일 때만 5초마다 확인한다. 창이 다시 보이면 다음 1초 점검에서 확인한다. 행 클릭도 같은 기준으로 열린 세션을 찾는다.

agy는 전경 PID가 연 `conversations/<id>.db`와 `.db-wal`, `.db-shm`, 기존 `.pb`, `brain/<id>` 폴더나 그 안의 대화 기록을 확인한다. 응답 후 DB를 닫아도 세션 폴더가 열려 있으면 찾을 수 있다. 공유 서버에만 파일이 열려 있거나 여러 ID가 잡혀 터미널과 세션을 확실히 연결할 수 없으면 숨기지 않는다.
