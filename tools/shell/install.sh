#!/usr/bin/env bash
# zsh 공통 설정 + starship 프롬프트 — 선택 설치. 기본 install.sh 에는 안 들어간다.
#   bash tools/shell/install.sh            # ~/.zshrc 첫 줄에 source 줄 + ~/.config/starship.toml 링크
#   bash tools/shell/install.sh --dry-run
#   bash install.sh --components shell     # 같은 동작
# ~/.zshrc 를 링크하지 않는 이유: 다른 설치기와 dotagents 의 update-check 가 ~/.zshrc 에 줄을 덧붙여 레포가 더러워진다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
run() { if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
backup() {
  local to="$1.pre-dotagents"
  exists "$to" && to="$to.$(date +%Y%m%d-%H%M%S)"
  run mv "$1" "$to"
}

# 1. 프롬프트 — 없으면 brew 로. 나머지 도구는 zshrc 가 있을 때만 켠다.
if ! command -v starship >/dev/null; then
  if command -v brew >/dev/null; then run brew install starship; else echo "brew 없음 — starship 을 직접 설치한다" >&2; fi
fi
[ -d "$HOME/.oh-my-zsh" ] || echo "! ~/.oh-my-zsh 가 없다. 플러그인 없이 돈다. 설치: https://ohmyz.sh" >&2

# 2. starship 설정 링크
star="${XDG_CONFIG_HOME:-$HOME/.config}/starship.toml"
if [ "$(readlink "$star" || true)" != "$HERE/starship.toml" ]; then
  run mkdir -p "$(dirname "$star")"
  if exists "$star"; then backup "$star"; fi
  run ln -s "$HERE/starship.toml" "$star"
fi

# 3. ~/.zshrc 첫 줄에 source 줄. 있던 내용은 그 아래에 남아 공통 설정을 덮어쓴다.
rc="$HOME/.zshrc"
line="[ -f \"$HERE/zshrc\" ] && source \"$HERE/zshrc\"  # dotagents shell"
if [ -L "$rc" ]; then backup "$rc"; fi
if [ "$DRY" = 1 ]; then
  echo "  [dry-run] $rc 첫 줄: $line"
elif [ ! -L "$rc" ] && ! { [ -f "$rc" ] && grep -qxF "$line" "$rc"; }; then
  tmp="$(mktemp)"
  { echo "$line"; [ ! -f "$rc" ] || grep -v '# dotagents shell$' "$rc" || true; } > "$tmp"
  cat "$tmp" > "$rc"
  rm "$tmp"
fi

echo "✓ zsh:      $rc → $HERE/zshrc"
echo "✓ starship: $star → $HERE/starship.toml"
