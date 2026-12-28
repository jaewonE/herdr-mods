# spaceHistory

에이전트가 일한 Space를 기록해 두고, 닫은 Space를 Spaces 머리글의 시계 버튼에서 다시 여는 mod(`spaces-history`). Herdr 기본 `spaces` mod의 수정본이다.

![Space 이력 대화상자](../../docs/images/space-history.png)

- 열린 Space를 고르면 그 Space로 이동하고, 닫힌 Space를 고르면 같은 폴더와 이름으로 목록 맨 아래에 다시 연다.
- 키: ↑/↓ 이동, Enter 또는 Tab 열기, Esc 닫기.
- 이력은 Herdr 공유 상태에 최대 100개까지 남는다.

## 설치와 제거

```sh
./install.sh [레이아웃 이름]   # 기본은 지금 보이는 레이아웃. "spaces" 블록을 "spaces-history"로 바꾼다
./uninstall.sh                 # 레이아웃을 되돌리고 설치한 파일만 지운다
```

설치 전 레이아웃은 `backup/`에 복사된다.
