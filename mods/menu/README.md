# menu

Herdr 우클릭 메뉴를 그리는 mod(`herdr-menu`). 다른 mod는 `menu.json` 파일 하나로 메뉴에 항목을 더할 수 있다.

- `menu.json`에 표시 조건, 비활성 사유, 체크 표시, 실행할 명령을 적는다. 규격은 [MENU_API.md](MENU_API.md)에 있다.
- 이 메뉴를 쓰는 mod: [forkAgent](../forkAgent/)(fork, 메인에 보고, 종료), [resume](../resume/)(작업 재개)

## 설치와 제거

```sh
./install.sh
./uninstall.sh
```

## 테스트

테스트는 `../forkAgent`와 `../resume`의 `menu.json`을 함께 읽는다.

```sh
node --test tests/test_menu.mjs tests/test_menu_view.mjs tests/test_fork_action.mjs
```
