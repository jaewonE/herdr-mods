# resume

사용 한도가 초기화되면 멈춰 있던 에이전트의 작업을 자동으로 이어 가게 하는 mod.

![우클릭 메뉴의 resume 항목](../../docs/images/resume.png)

에이전트를 우클릭해 켜 두면, 사용 한도가 초기화되고 1분 뒤에 그 에이전트로 `작업 재개`를 보낸다.

- Claude Code, Codex, agy에서 쓴다.
- 켜면 메뉴에 체크 표시와 재개 예정 시각이 나온다. 한 번 보내면 저절로 꺼진다.
- 예정 시각에 에이전트가 이미 작업 중이거나 입력을 기다리면 보내지 않는다.
- 주간 한도가 찼고 초기화까지 5시간이 넘게 남았으면 켜지 않고 알려 준다.
- 한도 조회에 [usages](../usages/)의 `usage.py`를 쓰므로 먼저 설치해야 한다.
- 로그: `~/.local/state/herdr-resume/log`

## 설치와 제거

[menu](../menu/)와 [usages](../usages/)를 먼저 설치한다. 우클릭은 [forkAgent](../forkAgent/)의 Agents 목록에서 받는다.

```sh
./install.sh
./uninstall.sh    # 켜 둔 항목을 모두 끄고 지운다
```

## 테스트

```sh
python3 -B tests/test_resume.py
```
