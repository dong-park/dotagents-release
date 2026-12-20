#!/usr/bin/env bash
# lazygit + delta + difftastic — 선택 설치. 기본 install.sh 에는 안 들어간다.
#   bash tools/lazygit/install.sh            # 설치 + 설정 링크
#   bash tools/lazygit/install.sh --dry-run
#   bash install.sh --components lazygit     # 같은 동작
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
run() { if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

# 1. 바이너리 — 없는 것만 brew 로
missing=()
command -v lazygit >/dev/null || missing+=(lazygit)
command -v delta   >/dev/null || missing+=(git-delta)
command -v difft   >/dev/null || missing+=(difftastic)
if [ ${#missing[@]} -gt 0 ]; then
  command -v brew >/dev/null || { echo "brew 없음 — 직접 설치: ${missing[*]}" >&2; exit 1; }
  run brew install "${missing[@]}"
fi

# 2. lazygit config — 레포 파일을 심링크. 기존 파일은 .bak 으로.
cfg_dir="$(lazygit --print-config-dir 2>/dev/null || echo "$HOME/.config/lazygit")"
run mkdir -p "$cfg_dir"
if [ -e "$cfg_dir/config.yml" ] && [ "$(readlink "$cfg_dir/config.yml" || true)" != "$HERE/config.yml" ]; then
  run mv "$cfg_dir/config.yml" "$cfg_dir/config.yml.bak"
fi
[ "$(readlink "$cfg_dir/config.yml" || true)" = "$HERE/config.yml" ] || run ln -sf "$HERE/config.yml" "$cfg_dir/config.yml"

# 3. delta 공개 테마 — 없으면 내려받는다
themes="$HOME/.config/delta/themes.gitconfig"
if [ ! -f "$themes" ]; then
  run mkdir -p "$(dirname "$themes")"
  run curl -fsSL https://raw.githubusercontent.com/dandavison/delta/main/themes.gitconfig -o "$themes"
fi

# 4. ~/.gitconfig 에 include — 한 번만. 이전에 손으로 넣은 delta.* 는 레포 파일과 겹치므로 지운다.
if ! git config --global --get-all include.path 2>/dev/null | grep -qx "$HERE/delta.gitconfig"; then
  run git config --global --add include.path "$HERE/delta.gitconfig"
fi
for k in $(git config --global --name-only --get-regexp '^delta\.' 2>/dev/null || true); do
  run git config --global --unset-all "$k"
done
# themes include 는 delta.gitconfig 안에 있으니 전역 중복을 지운다
if git config --global --get-all include.path 2>/dev/null | grep -qx "$HOME/.config/delta/themes.gitconfig\|~/.config/delta/themes.gitconfig"; then
  run git config --global --unset include.path '.*delta/themes\.gitconfig$'
fi

echo "✓ lazygit: $cfg_dir/config.yml → $HERE/config.yml"
echo "✓ delta:   ~/.gitconfig include → $HERE/delta.gitconfig"
echo "  lazygit 안에서 | 키로 delta ↔ difftastic 전환, D 키로 현재 폴더의 베이스 브랜치 대비 diff"
