# forkAgent

Agents 목록에서 Claude 에이전트를 우클릭해 지금까지의 대화를 이어받은 하위 에이전트로 분기하는 mod(`agents-fork`). Herdr 기본 `agents` mod의 수정본이다.

![우클릭 메뉴의 fork 항목](../../docs/images/fork-agent.png)

- fork는 원래 에이전트의 모델, 추론 수준, 권한을 그대로 쓰고 하위 에이전트로 표시된다.
- 원래 에이전트가 작업 중이거나 입력을 기다리면 fork 항목이 비활성으로 바뀐다. fork를 다시 fork할 수는 없다.
- fork를 우클릭하면 **메인에 보고**와 **종료**가 나온다. 원래 에이전트가 끝나면 fork도 함께 끝난다.
- fork에 처음 보내는 안내문은 설치본의 `first-message.md`에서 고칠 수 있다.

## 설치와 제거

먼저 [menu](../menu/)를 설치한다. `herdr-menu`가 없으면 우클릭 메뉴가 열리지 않는다.

```sh
./install.sh      # won-way 레이아웃의 agents 블록을 agents-fork로 바꾸고 Claude Code 훅(SessionStart, Stop)을 등록한다
./uninstall.sh    # 레이아웃과 ~/.claude/settings.json을 되돌린다
```

이미 설치돼 있으면 `install.sh`는 mod 파일만 갱신한다. 설치 전에 실행 중이던 Claude Code는 다시 시작해야 fork할 수 있다.
