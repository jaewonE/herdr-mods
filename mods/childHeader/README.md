# childHeader

메인 에이전트가 띄운 하위 에이전트를 오른쪽 열에 차례로 배치하고, 각각에 아이콘·이름·주소·상태를 담은 헤더를 붙이는 mod(`child-stack`).

![하위 에이전트 헤더](../../docs/images/child-header.png)

- 한 번에 3개까지 보여 준다.
- 작업 중이면 회전 표시, 입력이 필요하면 "Needs you", 끝나면 점이 나온다.
- 헤더를 누르면 그 터미널로 포커스가 옮겨 간다.

## 설치

이름이 `won-way`이고 `child-col` 열과 `child-stack` 블록이 있는 레이아웃에서만 동작한다. [wonWay](../../layouts/wonWay/) 레이아웃에 들어 있다.

```sh
mkdir -p ~/.config/herdr-app/mods/child-stack
cp src/child-stack/* ~/.config/herdr-app/mods/child-stack/
herdr-app check ~/.config/herdr-app/mods/child-stack
```
