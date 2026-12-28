# wonWay

이 저장소의 mod를 모두 배치한 Herdr 레이아웃 `won-way`.

![won-way 레이아웃](../../docs/images/overview.png)

- 왼쪽: Spaces, History, Agents를 나눈 사이드바
- 가운데: 탭 바와 터미널. pane 헤더에 컨텍스트 막대를 표시한다
- 오른쪽: 하위 에이전트 열, Files·Changes 패널(필요할 때만 열림)

| 파일 | 내용 |
|---|---|
| `won-way.json` | 레이아웃 |
| `won-way.svg` | Herdr 설정 화면에 나오는 미리보기 |

이 레이아웃은 `spaces-history`, `agent-history`, `agents-fork`, `tabs-with-timer`, `pane-ctx`, `child-stack` mod를 참조한다. 여섯 mod를 `~/.config/herdr-app/mods/`에 넣은 뒤 두 파일을 `~/.config/herdr-app/layouts/`에 복사하고 전환한다.

```sh
herdr-app do layout.switch --name won-way
```
