#!/usr/bin/env bash
# Rex 설정 — 선택 설치. 기본 install.sh 에는 안 들어간다.
#   bash tools/rex/install.sh            # rexboard 설치 + ~/.config/rex/{init.lua,rexboard.lua} 링크
#   bash tools/rex/install.sh --dry-run
#   bash tools/rex/install.sh --check-remote   # 설치 없이 Remote Control 이 켜져 있는지만 본다. 켜져 있으면 Rex 에 Action failed 알림이 뜬다
#   bash install.sh --components rex     # 같은 동작
# Cmd+. 은 rexboard 목록 창을 열고 닫는다. 창 이동은 Rex 설정 > General > Remote Control 을 켜야 된다.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
run() { if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

# rex 가 PATH 에 없으면 맥 앱 안의 것을 쓴다.
rex_bin="$(command -v rex || true)"
mac_rex="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
[ -z "$rex_bin" ] && [ -x "$mac_rex" ] && rex_bin="$mac_rex"

# Remote Control 이 꺼져 있으면 rexboard 의 enter(창 이동)가 실패한다. 없는 세션으로 session.select 를 보내 거절만 본다.
# 켜져 있으면 Rex 가 실패 알림을 띄우므로 설치·업데이트 때는 부르지 않는다.
if [ "${1:-}" = "--check-remote" ]; then
  [ -n "$rex_bin" ] || { echo "rex 를 찾지 못했다" >&2; exit 1; }
  app_ids="$("$rex_bin" client ls --json | python3 -c '
import json, sys
for c in json.load(sys.stdin).get("clients") or []:
    if (c.get("info") or {}).get("kind") == "app" and c.get("connection_state") == "connected":
        print(c["client_id"])
')"
  [ -n "$app_ids" ] || { echo "연결된 Rex 앱이 없다" >&2; exit 1; }
  for id in $app_ids; do
    probe="$("$rex_bin" do -C "$id" session.select session_id=session:00000000-0000-0000-0000-000000000000 2>&1 || true)"
    if [[ "$probe" == *"not accepting actions"* ]]; then
      echo "! Rex 앱의 Remote Control 이 꺼져 있다. rexboard 에서 enter 로 패널에 가지 못한다. Rex 설정 > General > Remote Control 을 켠다." >&2
      exit 1
    fi
  done
  echo "✓ Remote Control 이 꺼져 있다는 응답이 없다"
  exit 0
fi

# 1. rexboard — 포크를 고정한 커밋으로 빌드해 ~/.local/bin 에 둔다. 올릴 때는 RB_REV 를 바꾼다. 같은 커밋이면 cargo 가 건너뛴다.
RB_REPO="https://github.com/dong-park/rexboard"
RB_REV="1a5c3b11d466318d19427616e1069fc353b96142"
RB_ROOT="$HOME/.local"
cargo_bin="$(command -v cargo || true)"
[ -z "$cargo_bin" ] && [ -x "$HOME/.cargo/bin/cargo" ] && cargo_bin="$HOME/.cargo/bin/cargo"
if [ -n "$cargo_bin" ]; then
  # 링커보다 새 SDK 가 깔려 있으면 cc 가 그것을 골라 링크가 깨진다. Command Line Tools 의 기본 SDK 를 준다.
  clt_sdk=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
  if [ -z "${SDKROOT:-}" ] && [ -d "$clt_sdk" ]; then export SDKROOT="$clt_sdk"; fi
  # git 설정이 GitHub 주소를 SSH 로 바꾸는 기기에서는 cargo 의 내장 git 이 로그인하지 못한다. 깔린 git 으로 받는다.
  export CARGO_NET_GIT_FETCH_WITH_CLI=true
  run "$cargo_bin" install --quiet --locked --git "$RB_REPO" --rev "$RB_REV" --root "$RB_ROOT" \
    || echo "! rexboard 포크 빌드 실패 — 있던 rexboard 를 그대로 둔다" >&2
else
  echo "! cargo 없음 — rexboard 포크를 빌드하지 못한다. https://rustup.rs 로 Rust 를 깔고 다시 돌린다" >&2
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

# 2b. rexboard 설정 — pi 세션의 진행 한 줄·워크트리(extensions/pi-now)와 제목의 BRANCH·TASK 칸(extensions/pi-title), 데스크 작업 수(extensions/pi-desk)를 켠다
rb_dir="${XDG_CONFIG_HOME:-$HOME/.config}/rexboard"
run mkdir -p "$rb_dir"
if [ -e "$rb_dir/config.toml" ] && [ "$(readlink "$rb_dir/config.toml" || true)" != "$HERE/rexboard.toml" ]; then
  run mv "$rb_dir/config.toml" "$rb_dir/config.toml.bak"
fi
[ "$(readlink "$rb_dir/config.toml" || true)" = "$HERE/rexboard.toml" ] || run ln -s "$HERE/rexboard.toml" "$rb_dir/config.toml"

# 3. 서버가 설정을 다시 읽게 한다.
if [ -n "$rex_bin" ]; then
  run "$rex_bin" config reload >/dev/null || echo "rex config reload 실패 — Rex 서버가 꺼져 있으면 다음 시작 때 읽는다" >&2

  # 3b. 주소가 같은 호스트가 둘이면 rexboard 가 같은 패널을 두 줄로 센다. 호스트는 사용자 것이라 경고만 한다.
  if [ "$DRY" = 0 ] && hosts_json="$("$rex_bin" hosts list --json 2>/dev/null)"; then
    printf '%s' "$hosts_json" | python3 -c '
import json, sys
by = {}
for e in json.load(sys.stdin).get("hosts") or []:
    h = e.get("host") or e
    eps = h.get("endpoints") or ([h["endpoint"]] if h.get("endpoint") else [])
    for ep in eps:
        by.setdefault(ep, []).append(h.get("label", "?"))
for ep, labels in by.items():
    if len(labels) > 1:
        names = ", ".join(labels)
        print(f"! rex hosts: {names} 의 주소가 {ep} 로 겹친다. rexboard 에 같은 패널이 두 줄씩 뜬다. 하나만 남긴다: rex hosts remove <이름>", file=sys.stderr)
' || true
  fi
fi

# 4. rexboard serve 가 옛 설정과 호스트 목록을 들고 있지 않게 끈다. 다음 rexboard 명령이 새로 띄운다.
if command -v rexboard >/dev/null; then
  if [ "$DRY" = 1 ]; then echo "  [dry-run] rexboard serve --stop"; else rexboard serve --stop >/dev/null 2>&1 || true; fi
fi

echo "✓ rex: $cfg_dir/{init.lua,rexboard.lua} → $HERE"
echo "  Cmd+. 로 rexboard 목록을 연다. 창 이동은 Rex 설정 > General > Remote Control 을 켠다."
