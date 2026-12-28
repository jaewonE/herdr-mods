# herdr-mods

[Herdr](https://herdr.dev) 앱에서 쓰는 mod와 연동 모음. Claude Code, Codex, Antigravity CLI(agy)를 함께 쓰는 환경에 맞췄다.

![won-way 레이아웃](docs/images/overview.png)

## 구성

### mods

| 폴더 | 기능 |
|---|---|
| [agentHistory](mods/agentHistory/) | 과거 대화를 검색하고, 읽고, 이어서 진행 |
| [spaceHistory](mods/spaceHistory/) | 닫은 Space를 작업 이력에서 다시 열기 |
| [forkAgent](mods/forkAgent/) | Claude 대화를 이어받은 하위 에이전트로 분기 |
| [menu](mods/menu/) | 우클릭 메뉴 API(`herdr-menu`)와 한도 초기화 후 작업 재개(`resume`) |
| [childHeader](mods/childHeader/) | 하위 에이전트를 오른쪽 열에 배치하고 아이콘·이름·상태 표시 |
| [usages](mods/usages/) | Claude·Codex·agy 사용 한도 드롭다운과 탭 작업 시간 |

### integrations

| 폴더 | 기능 |
|---|---|
| [contextBar](integrations/contextBar/) | 컨텍스트 사용량을 pane 헤더 막대로 표시 |

### layouts

| 폴더 | 기능 |
|---|---|
| [wonWay](layouts/wonWay/) | 위 mod를 모두 배치한 레이아웃과 설정 화면용 미리보기 |

### archive

| 폴더 | 기능 |
|---|---|
| [finderReveal](archive/finderReveal/) | 링크를 Finder·브라우저로 여는 mod. Herdr 기본 기능으로 충분해 쓰지 않는다 |

## 설치

macOS, Herdr 앱 0.1.16 이상, Python 3, `jq`(contextBar), `rsync`가 필요하다. 필요한 mod의 폴더에서 `./install.sh`를 실행한다. `agentHistory`, `forkAgent`는 이름이 `won-way`인 레이아웃을 기준으로 동작한다. 각 폴더의 README에 설치 전 조건과 제거 방법이 있다.

`forkAgent`의 우클릭 메뉴는 `menu`가 있어야 열리고, `resume`은 `usages`가 있어야 켜진다.

## 라이선스

[GPL-3.0](LICENSE). 일부 mod는 Apache License 2.0인 Herdr 기본 mod의 수정본이다. 자세한 출처는 [NOTICE.md](NOTICE.md)에 있다.
