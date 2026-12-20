# tools/obsidian

Obsidian vault 하나를 미니멀 세팅으로 맞춘다. 2026-09-02 기준 `~/docs` vault 에 적용된 상태를 그대로 담았다.

## 구성

- Minimal 테마 9.0.2. 본문 폭은 스니펫에서 58em.
- 플러그인 4개. Git 은 10분마다 자동 커밋·푸시, Hider 는 리본·상태바·툴팁 숨김, Homepage 는 `0-Home/1-홈` 을 시작 화면으로, Iconize 는 폴더·파일 아이콘 자동 규칙.
- `config/snippets/minimal-sidebar.css` 가 화면의 대부분을 결정한다. 왼쪽 세로 아이콘 줄, 탐색기 IDE식 계층, 본문 탭 줄, Bases 표.
- `config/Home.md` 는 Bases 로 최근 수정·전체 목록을 그리는 대시보드. `config/작성-규칙.md` 는 노트 작성 규칙 8묶음.

## 설치

```bash
bash tools/obsidian/install.sh            # ~/docs
bash tools/obsidian/install.sh ~/다른vault
```

Obsidian 을 끄고 실행한다. workspace.json 은 건드리지 않으므로 열린 탭과 사이드바 배치는 유지된다.

## 다시 저장하기

vault 쪽에서 설정을 바꿨으면 같은 파일을 `config/` 로 복사한다. 복사 대상은 install.sh 2·3번 항목과 같다.
