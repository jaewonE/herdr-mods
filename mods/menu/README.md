# menu

Herdr 우클릭 메뉴를 그리는 `herdr-menu`와, 그 메뉴에 붙는 작업 재개 기능 `resume`.

![우클릭 메뉴의 resume 항목](../../docs/images/resume.png)

## herdr-menu

다른 mod가 `menu.json` 파일 하나로 우클릭 메뉴에 항목을 더할 수 있게 한다. 표시 조건, 비활성 사유, 체크 표시, 실행할 명령을 적는다. 규격은 [MENU_API.md](MENU_API.md)에 있다.

## resume

에이전트를 우클릭해 켜 두면, 사용 한도가 초기화되고 1분 뒤에 그 에이전트로 `작업 재개`를 보낸다.

- Claude Code, Codex, agy에서 쓴다.
- 켜면 메뉴에 체크 표시와 재개 예정 시각이 나온다. 한 번 보내면 저절로 꺼진다.
- 예정 시각에 에이전트가 이미 작업 중이거나 입력을 기다리면 보내지 않는다.
- 주간 한도가 찼고 초기화까지 5시간이 넘게 남았으면 켜지 않고 알려 준다.
- 한도 조회에 [usages](../usages/)의 `usage.py`를 쓰므로 함께 설치해야 한다.
- 로그: `~/.local/state/herdr-resume/log`

## 설치와 제거

```sh
./install.sh
./uninstall.sh
```

## 테스트

```sh
python3 -B tests/test_resume.py
node --test tests/test_menu.mjs tests/test_menu_view.mjs tests/test_fork_action.mjs
```
