# herdr-menu 규격 v1

`herdr-menu`는 Herdr 우클릭 메뉴를 그리는 mod다. 다른 mod는 JS를 import할 수 없으므로, 호출은 overlay로, 항목 기여는 JSON 파일과 실행 파일로 한다.

## 1. 메뉴 열기 (호출 측)

```js
row.on_mouse_down("right", (event, cx) => {
  cx.stop_propagation();
  openOverlay({
    mod: "herdr-menu", kind: "popup", frame: "none",
    at: { x: event.position.x - 8, y: event.position.y - 8 }, width: 200,
    props: { context: "agent", target: { address } },
  });
});
```

- `height`는 주지 않는다. popup이 메뉴 내용 높이를 따른다.
- 메뉴 상자 밖 사방 8px은 그림자 자리라서, `at`은 포인터에서 8px 당긴다.
- `context`: 메뉴 종류. v1은 `"agent"`이고 `target.address`는 터미널 주소(`t7`, `vps/t7`)다.
  새 context(`"tab"`, `"space"` 등)를 추가할 때 `target`의 형태를 여기에 적는다. 조건 평가는 지금 `target.address`의 터미널을 대상으로 한다.

## 2. 항목 기여: `mods/<mod>/menu.json`

herdr-menu는 열릴 때마다 `~/.config/herdr-app/mods/*/menu.json`을 읽는다(`.`으로 시작하는 폴더 제외). 캐시가 없어 다음에 메뉴를 열면 바뀐 내용이 보인다.

```json
{
  "version": 1,
  "items": [
    {
      "id": "resume.toggle",
      "context": "agent",
      "label": "resume",
      "order": 200,
      "when":   [ { "agent": ["claude-code", "codex", "antigravity", "agy"] }, { "state": "live" }, { "local": true } ],
      "enable": [ { "status": ["idle", "done", "working", "blocked", "error"], "reason": "상태 확인 중" } ],
      "checked": { "label": "resume.on", "present": true },
      "detail":  { "label": "resume.at" },
      "action":  { "exec": ["{mod}/bin/resumectl", "toggle", "{address}"], "close": true }
    }
  ]
}
```

| 필드 | 필수 | 뜻 |
|---|---|---|
| `id` | 예 | mod 안에서 겹치지 않는 이름 |
| `context` | 예 | 어느 메뉴에 넣을지 |
| `label` | 예 | 항목 글자 |
| `order` | 아니오(0) | 오름차순. 같으면 mod 이름, id 순 |
| `when` | 아니오 | 모두 참일 때만 항목을 보인다 |
| `enable` | 아니오 | 위에서부터 검사해 처음 실패한 규칙의 `reason`(선택)을 항목 아래 회색으로 보이고 비활성화한다 |
| `checked` | 아니오 | `{label, present?/in?/match?}`. 참이면 오른쪽 끝에 체크 아이콘. 조건을 생략하면 `present: true` |
| `detail` | 아니오 | `{label}`. 그 라벨 값이 있으면 항목 아래 작은 글씨로 보인다 |
| `action.exec` | 예 | 실행할 argv. 셸을 거치지 않는다 |
| `action.close` | 아니오(false) | 성공하면 메뉴를 닫는다 |

### 조건 어휘

| 조건 | 참인 때 |
|---|---|
| `{"agent": [..]}` | 터미널의 에이전트가 목록에 있다. 에이전트 보고(`report.app`)가 우선이고, 없으면 `agent`(실행 중인 프로그램 이름) |
| `{"state": "live"}` | 터미널 state |
| `{"status": [..]}` | `idle`·`working`·`done`·`blocked`·`error` 중 하나. 상태가 없는 터미널은 거짓 |
| `{"local": true}` | 주소에 `/`가 없다 |
| `{"label": "<k>", "present": bool}` | 라벨 값이 있다/없다(빈 값은 없음) |
| `{"label": "<k>", "in": [..]}` | 라벨 값이 목록에 있다 |
| `{"label": "<k>", "match": "<regex>"}` | 라벨 값이 있고 정규식에 맞는다(JavaScript 정규식) |
| `{"not": {조건}}` | 안쪽 조건이 거짓 |

한 객체에 키가 여러 개면 모두 참이어야 한다. 모르는 키가 있는 항목은 버린다.

조건은 `terminals()`의 실시간 값으로 평가하므로, 메뉴가 열린 동안 상태가 바뀌면 다시 그린다.

### 실행 (`action.exec`)

- 치환자: `{address}`, `{agent}`, `{mod}`(`~/.config/herdr-app/mods/<기여 mod>`), `{machine}`(원격이면 machine 이름, 아니면 빈 문자열).
- 이 컴퓨터에서 `exec()`로 실행한다. 제한 시간 120초. 실행 파일에는 실행 권한이 있어야 한다.
- 실행 중에는 모든 항목이 비활성화된다. 오래 걸리는 일은 별도 프로세스로 넘기고 바로 끝낸다(메뉴를 닫으면 결과를 받지 못한다).
- 종료 코드 0: 성공. stdout이 `{"message": "..."}`면 정보 토스트.
- 0이 아님: `{"error": "..."}`(stdout 또는 stderr), 없으면 stderr 글을 경고 토스트로 보이고 메뉴를 유지한다.
- mod 폴더 안에는 파일을 쓰지 않는다(Herdr가 mod를 다시 불러온다). Python이면 `__pycache__`도 끈다.

## 3. 잘못된 manifest

JSON 오류나 `version`/`items` 오류는 그 파일 전체를, 항목 오류는 그 항목만 건너뛰고 `console.log`에 `herdr-menu: <mod>/menu.json: ...`를 남긴다. 다른 항목은 그대로 보인다.

## 4. 모양

바깥 여백 8px, 모서리 12px, `shadow_lg`, 항목 높이 26px, 글자 13px, 안내·detail 11px. 색은 `theme()`를 따른다. 서로 다른 mod의 항목 사이에 구분선은 없다. 보일 항목이 없으면 `사용할 수 있는 항목 없음`을 보인다.
