# cct — dotagents TUI

`~/dotagents`를 인터랙티브하게 관리하는 가벼운 TUI.

## 의존성

- `fzf` (필수, `brew install fzf`)
- `git`
- `$EDITOR` (없으면 `vim` fallback)

## 실행

```bash
~/dotagents/gui/cct
```

또는 alias 등록 (권장 — `~/.zshrc` 또는 `~/.bashrc`):

```bash
alias cct=~/dotagents/gui/cct
```

이후 어디서든 `cct` 한 글자.

## 메뉴

| # | 동작 |
|---|---|
| 1 | List skills (이름 + description 한 줄) |
| 2 | Edit — fzf로 SKILL/CLAUDE.md 선택 후 `$EDITOR` |
| 3 | Create new skill — 이름 입력 → frontmatter 템플릿 자동 생성 |
| 4 | Git status |
| 5 | Git commit — 한 줄 입력 또는 빈 입력 시 `$EDITOR`로 멀티라인 |
| 6 | Git push (현재 브랜치 → origin) |
| 7 | Run install.sh (dry-run / apply 선택) |
| 8 | Backup — `~/.claude/_archive/manual-<timestamp>.tar.gz` |
| 0 | Quit |

## 디자인 원칙

- **의존 최소** — bash + fzf만 의존한다.
- **단일 파일** — 261줄짜리 `cct` 스크립트 하나. 라이브러리 분리 없음.
- **Read-only first** — 파괴적 동작(commit/push/install) 모두 명시 확인 게이트.

## 한계 (현재 MVP에서 빠진 것)

- 의존성 시각화 (어떤 SKILL이 공용 도우미 스크립트에 의존하는지 등)
- 다른 머신과 sync drift 검출
- SKILL 삭제 (수동 `rm -rf`)
- Hook 관리

필요해지면 추가.
