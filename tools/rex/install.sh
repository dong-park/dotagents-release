#!/usr/bin/env bash
# Rex 설정 — 선택 설치. 기본 install.sh 에는 안 들어간다.
#   bash tools/rex/install.sh            # rexboard 설치 + ~/.config/rex/{init.lua,rexboard.lua} 링크
#   bash tools/rex/install.sh --dry-run
#   bash install.sh --components rex     # 같은 동작
# Cmd+. 은 rexboard 목록 창을 열고 닫는다. 창 이동은 Rex 설정 > General > Remote Control 을 켜야 된다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
run() { if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

# 1. rexboard — 없으면 brew 로
if ! command -v rexboard >/dev/null; then
  if command -v brew >/dev/null; then
    run brew install vanducng/tap/rexboard
  else
    echo "brew 없음 — rexboard 를 직접 설치: curl -fsSL https://raw.githubusercontent.com/vanducng/rexboard/main/install.sh | sh" >&2
  fi
fi

# 2. 설정 파일 — 레포 파일을 심링크. 기존 파일은 .bak 으로.
cfg_dir="${XDG_CONFIG_HOME:-$HOME/.config}/rex"
run mkdir -p "$cfg_dir"
for f in init.lua rexboard.lua; do
  if [ -e "$cfg_dir/$f" ] && [ "$(readlink "$cfg_dir/$f" || true)" != "$HERE/$f" ]; then
    run mv "$cfg_dir/$f" "$cfg_dir/$f.bak"
  fi
  [ "$(readlink "$cfg_dir/$f" || true)" = "$HERE/$f" ] || run ln -s "$HERE/$f" "$cfg_dir/$f"
done

# 2b. rexboard 설정 — pi 제목을 BRANCH·TASK 칸으로 나누는 확장(extensions/pi-title)을 켠다
rb_dir="${XDG_CONFIG_HOME:-$HOME/.config}/rexboard"
run mkdir -p "$rb_dir"
if [ -e "$rb_dir/config.toml" ] && [ "$(readlink "$rb_dir/config.toml" || true)" != "$HERE/rexboard.toml" ]; then
  run mv "$rb_dir/config.toml" "$rb_dir/config.toml.bak"
fi
[ "$(readlink "$rb_dir/config.toml" || true)" = "$HERE/rexboard.toml" ] || run ln -s "$HERE/rexboard.toml" "$rb_dir/config.toml"

# 3. 서버가 설정을 다시 읽게 한다. rex 가 PATH 에 없으면 맥 앱 안의 것을 쓴다.
rex_bin="$(command -v rex || true)"
mac_rex="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
[ -z "$rex_bin" ] && [ -x "$mac_rex" ] && rex_bin="$mac_rex"
if [ -n "$rex_bin" ]; then
  run "$rex_bin" config reload >/dev/null || echo "rex config reload 실패 — Rex 서버가 꺼져 있으면 다음 시작 때 읽는다" >&2
fi

echo "✓ rex: $cfg_dir/{init.lua,rexboard.lua} → $HERE"
echo "  Cmd+. 로 rexboard 목록을 연다. 창 이동은 Rex 설정 > General > Remote Control 을 켠다."
