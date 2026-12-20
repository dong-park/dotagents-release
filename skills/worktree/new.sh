#!/bin/bash

# 약속된 자리에 워크트리를 만든다: ~/worktrees/<리포 이름>/<브랜치 슬러그>
#
# 사용: new.sh <브랜치> [--base <ref>] [--name <영문 폴더 이름>] [--pkg app,api]
# - 서브모듈 안에서 부르면 멈춘다. 워크트리는 상위 리포(모노레포)에서 만든다.
# - --pkg: 상위 리포에 scripts/pkg-add.sh 가 있으면 `pnpm pkg:add` 로 서브모듈을 가져오고,
#          그 서브모듈도 같은 브랜치로 맞춘다.
# - 마지막 줄에 워크트리 경로를 출력한다.

set -euo pipefail

BRANCH=""
BASE=""
NAME=""
PKGS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --pkg) PKGS="$2"; shift 2 ;;
    -*) echo "❌ 모르는 옵션: $1" >&2; exit 1 ;;
    *) [ -z "$BRANCH" ] && BRANCH="$1"; shift ;;
  esac
done
[ -n "$BRANCH" ] || { echo "❌ 사용: new.sh <브랜치> [--base <ref>] [--name <폴더 이름>] [--pkg app,api]" >&2; exit 1; }

git rev-parse --git-dir >/dev/null 2>&1 || { echo "❌ git 리포 안에서 실행하세요." >&2; exit 1; }

SUPER="$(git rev-parse --show-superproject-working-tree)"
if [ -n "$SUPER" ]; then
  echo "❌ 여기는 서브모듈입니다. 워크트리는 상위 리포에서 만드세요: cd $SUPER" >&2
  exit 1
fi

COMMON="$(git rev-parse --path-format=absolute --git-common-dir)"
MAIN="${COMMON%/.git}"
REPO="$(basename "$MAIN")"

# 폴더 이름: 영문·숫자·._- 만 남긴다. 한글 경로는 Metro 를 깨뜨린다.
if [ -z "$NAME" ]; then
  if printf '%s' "$BRANCH" | LC_ALL=C grep -q '[^ -~]'; then
    echo "❌ 브랜치 이름에 한글 등 ASCII 밖 글자가 있습니다. --name <영문 폴더 이름> 을 주세요." >&2
    exit 1
  fi
  NAME="$BRANCH"
fi
SLUG="$(printf '%s' "$NAME" | LC_ALL=C sed -E 's/[^A-Za-z0-9._-]+/-/g; s/^-+//; s/-+$//')"
[ -n "$SLUG" ] || { echo "❌ 폴더 이름을 만들 수 없습니다: $NAME" >&2; exit 1; }
DIR="$HOME/worktrees/$REPO/$SLUG"

# 이미 이 브랜치가 어딘가에 체크아웃돼 있으면 그 자리를 쓴다.
EXISTING="$(git -C "$MAIN" worktree list --porcelain | awk -v b="refs/heads/$BRANCH" '/^worktree /{w=substr($0,10)} $0=="branch "b{print w; exit}')"
if [ -n "$EXISTING" ]; then
  echo "ℹ️ '$BRANCH' 는 이미 체크아웃돼 있습니다." >&2
  echo "$EXISTING"
  exit 0
fi
[ -e "$DIR" ] && { echo "❌ 폴더가 이미 있습니다: $DIR" >&2; exit 1; }

git -C "$MAIN" fetch -q origin 2>/dev/null || echo "⚠️ origin fetch 실패 — 로컬 정보로 진행" >&2
mkdir -p "$(dirname "$DIR")"

if git -C "$MAIN" show-ref -q --verify "refs/heads/$BRANCH"; then
  git -C "$MAIN" worktree add -q "$DIR" "$BRANCH"
elif git -C "$MAIN" show-ref -q --verify "refs/remotes/origin/$BRANCH"; then
  git -C "$MAIN" worktree add -q --track -b "$BRANCH" "$DIR" "origin/$BRANCH"
else
  if [ -z "$BASE" ]; then
    BASE="$(git -C "$MAIN" symbolic-ref -q --short refs/remotes/origin/HEAD || true)"
    [ -n "$BASE" ] || BASE="origin/main"
  fi
  git -C "$MAIN" worktree add -q --no-track -b "$BRANCH" "$DIR" "$BASE"
fi
echo "✅ 워크트리: $DIR ($BRANCH)" >&2

if [ -n "$PKGS" ]; then
  if [ ! -f "$DIR/scripts/pkg-add.sh" ]; then
    echo "⚠️ scripts/pkg-add.sh 가 없어 --pkg 를 건너뜁니다." >&2
  else
    IFS=',' read -r -a LIST <<<"$PKGS"
    # pkg:add 의 app 설치는 sharp 빌드 실패로 종료 코드 1 이 날 수 있다(나머지는 깔린다).
    (cd "$DIR" && pnpm pkg:add "${LIST[@]}") >&2 || echo "⚠️ pkg:add 일부 실패 — 위 로그 확인" >&2
    for P in "${LIST[@]}"; do
      SUB="$DIR/packages/$P"
      [ -f "$SUB/.git" ] || [ -d "$SUB/.git" ] || continue
      if git -C "$SUB" show-ref -q --verify "refs/heads/$BRANCH"; then
        git -C "$SUB" switch -q "$BRANCH"
      elif git -C "$SUB" fetch -q origin "$BRANCH" 2>/dev/null; then
        git -C "$SUB" switch -q --track -c "$BRANCH" "origin/$BRANCH"
      else
        git -C "$SUB" switch -q -c "$BRANCH"
      fi
      echo "   packages/$P → $BRANCH ($(git -C "$SUB" rev-parse --short HEAD))" >&2
    done
  fi
fi

echo "$DIR"
