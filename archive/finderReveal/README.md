# finderReveal

Herdr 터미널에서 Cmd+클릭한 링크를 macOS 쪽에서 여는 링크 핸들러 mod `finder-reveal`.

| 클릭 대상 | 동작 |
|---|---|
| 로컬 파일 경로 | `open -R <path>` — Finder에서 파일 선택 |
| 로컬 폴더 경로 | `open <path>` — 그 폴더를 Finder 창으로 열기 |
| `http://`, `https://` 링크 | `open <url>` — Mac 기본 브라우저 |
| 그 밖의 스킴, 원격 터미널 경로, 해석 불가·없는 경로, `open` 실패 | `"pass"` — Herdr 기본 동작 |

## 구성
- `mod/finder-reveal/mod.json`, `mod/finder-reveal/link.js` — mod 소스
- `scripts/install.sh` — `~/.config/herdr-app/mods/finder-reveal/`로 복사(심볼릭 링크 지원이 문서에 없어 복사 방식) 후 `herdr-app check`
- `tests/link.test.mjs` — `exec`를 목으로 바꿔 `handleLink` 분기 확인 (`node tests/link.test.mjs`, 의존성 없음)
- 공용 Python 환경은 쓰지 않는다.

## 설치·갱신
```sh
scripts/install.sh
```
소스를 고친 뒤 다시 실행하면 된다. 처음 설치하면 Herdr가 개인 레이아웃(`won-way.json`) 루트에 `"link_handlers": ["finder-reveal"]`를 자동으로 추가한다.

## 수동 테스트 (Herdr 안에서)
1. 터미널에 `echo ~/Documents/memo.md`(전체 경로로 나옴)을 치고 경로를 Cmd+클릭 → Finder에서 파일이 선택돼 열림
2. `echo ~/Documents` 경로를 Cmd+클릭 → 그 폴더 Finder 창
3. `echo https://example.com` 을 Cmd+클릭 → 기본 브라우저에서 열림
4. `echo /no/such/file.txt` 를 Cmd+클릭 → Finder가 열리지 않고 Herdr 기본 동작
5. 원격 머신 터미널의 경로 → Herdr 기본 동작
6. `herdr-app status`의 `errors`에 finder-reveal 관련 항목이 없는지 확인

## 제거
1. `rm -r ~/.config/herdr-app/mods/finder-reveal`
2. `~/.config/herdr-app/layouts/won-way.json`의 `link_handlers` 배열에서 `"finder-reveal"`를 지운다(배열이 비면 키째 지워도 된다).

## 상태: 폐기 (2026-11-29)
- 설치본 `~/.config/herdr-app/mods/finder-reveal/`와 `won-way.json`의 `link_handlers` 키를 제거했다. 소스는 기록용으로 남긴다.
- 폐기 이유: Herdr 기본 Cmd+클릭이 이미 파일·폴더·URL을 연다. 처음에 안 된다고 느낀 원인은 Herdr의 경로 감지 규칙이었다. 확장자가 없고 `/`·`./`·`~/`로 시작하지 않는 상대경로(예: `projects/x`, `projects/x/`)는 링크로 감지되지 않고, 감지되지 않은 텍스트는 링크 핸들러 mod에 전달되지 않아 mod로 해결할 수 없다.
