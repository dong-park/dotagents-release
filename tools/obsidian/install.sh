#!/usr/bin/env bash
# Obsidian vault 세팅 — 선택 설치. 기본 install.sh 에는 안 들어간다.
#   bash tools/obsidian/install.sh [vault경로]   # 기본 ~/docs
#   bash tools/obsidian/install.sh --dry-run [vault경로]
# 하는 일: Minimal 테마 + 플러그인 3개(Hider, Homepage, Iconize)를 GitHub 릴리스에서 받고,
#          config/ 의 설정·스니펫·플러그인 데이터를 vault/.obsidian 에 복사한다.
# 안 하는 일: workspace.json 은 건드리지 않는다. Obsidian 실행 중이면 먼저 끈다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0; [ "${1:-}" = "--dry-run" ] && { DRY=1; shift; }
VAULT="${1:-$HOME/docs}"; OB="$VAULT/.obsidian"
run() { if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

MINIMAL_VER=9.0.2
HIDER_VER=1.7.1
HOMEPAGE_VER=4.4.4
ICONIZE_VER=2.14.7
GIT_VER=2.39.0

fetch() { # repo tag dest files...
  local repo=$1 tag=$2 dest=$3; shift 3
  run mkdir -p "$dest"
  for f in "$@"; do run curl -fsSL "https://github.com/$repo/releases/download/$tag/$f" -o "$dest/$f"; done
}

command -v obsidian >/dev/null || [ -d /Applications/Obsidian.app ] || run brew install --cask obsidian
[ "$DRY" = 1 ] || ! pgrep -x Obsidian >/dev/null || { echo "Obsidian 실행 중 — 끄고 다시 실행" >&2; exit 1; }
[ -d "$VAULT" ] || { echo "vault 없음: $VAULT" >&2; exit 1; }

# 1. 테마·플러그인 본체
fetch kepano/obsidian-minimal        "$MINIMAL_VER"  "$OB/themes/Minimal"                 manifest.json theme.css
fetch kepano/obsidian-hider          "$HIDER_VER"    "$OB/plugins/obsidian-hider"         main.js manifest.json styles.css
fetch mirnovov/obsidian-homepage     "$HOMEPAGE_VER" "$OB/plugins/homepage"               main.js manifest.json styles.css
fetch FlorianWoelki/obsidian-iconize "$ICONIZE_VER"  "$OB/plugins/obsidian-icon-folder"   main.js manifest.json styles.css
fetch Vinzent03/obsidian-git         "$GIT_VER"      "$OB/plugins/obsidian-git"           main.js manifest.json styles.css

# 2. 설정·스니펫·플러그인 데이터 — 복사. Obsidian 이 파일을 다시 쓰므로 심링크는 안 한다.
run mkdir -p "$OB/snippets"
for f in app.json appearance.json community-plugins.json core-plugins.json; do run cp "$HERE/config/$f" "$OB/$f"; done
run cp "$HERE/config/snippets/minimal-sidebar.css" "$OB/snippets/"
for p in obsidian-hider homepage obsidian-icon-folder obsidian-git; do run cp "$HERE/config/plugins/$p/data.json" "$OB/plugins/$p/"; done

# 3. Home 대시보드와 작성 규칙 — 없을 때만 넣는다
run mkdir -p "$VAULT/0-Home"
[ -e "$VAULT/0-Home/1-홈.md" ]      || run cp "$HERE/config/Home.md"      "$VAULT/0-Home/1-홈.md"
[ -e "$VAULT/0-Home/2-작성-규칙.md" ] || run cp "$HERE/config/작성-규칙.md" "$VAULT/0-Home/2-작성-규칙.md"

echo "done → $OB  (Obsidian 을 켜면 적용)"
