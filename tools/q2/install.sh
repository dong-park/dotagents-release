#!/bin/sh
# q2d 를 사용자 서비스로 등록한다. Linux: systemd user 서비스. macOS: launchd 에이전트.
# 다시 돌려도 된다. 실행 전에 node 가 PATH 에 있어야 한다.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
launchctl="${LAUNCHCTL:-launchctl}"
node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || { echo "q2 install: node 를 찾을 수 없다" >&2; exit 1; }
# pi 는 npm 전역 설치라 node 와 같은 폴더에 있다. 서비스 PATH 에 넣어야 q2d 가 pi 를 띄운다.
node_dir="$(dirname "$node_bin")"
mkdir -p "$HOME/.q2"
case "$(uname)" in
  Linux)
    unit_dir="$HOME/.config/systemd/user"
    mkdir -p "$unit_dir"
    sed -e "s|__NODE__|$node_bin|g" -e "s|__NODEDIR__|$node_dir|g" "$here/systemd/q2d.service" > "$unit_dir/q2d.service"
    systemctl --user daemon-reload
    systemctl --user enable --now q2d.service
    systemctl --user --no-pager status q2d.service | head -3 ;;
  Darwin)
    plist="$HOME/Library/LaunchAgents/com.dotagents.q2d.plist"
    mkdir -p "$HOME/Library/LaunchAgents"
    sed -e "s|__NODE__|$node_bin|g" -e "s|__NODEDIR__|$node_dir|g" -e "s|__HOME__|$HOME|g" \
      "$here/launchd/com.dotagents.q2d.plist" > "$plist"
    # 넘겨받기: q2d.mjs 를 띄우는 다른 에이전트(예전 com.agent-env.q2d 등)를 끄고 <파일>.off 로 옮긴다. 데몬은 하나만 남는다.
    for old in "$HOME/Library/LaunchAgents"/*.plist; do
      [ -f "$old" ] && [ "$old" != "$plist" ] && grep -q 'q2d\.mjs' "$old" || continue
      label="$(plutil -extract Label raw -o - "$old" 2>/dev/null || basename "$old" .plist)"
      "$launchctl" bootout "gui/$(id -u)/$label" 2>/dev/null || true
      mv "$old" "$old.off"
      echo "q2 install: 예전 데몬 $label 을 끄고 $old.off 로 옮겼다"
    done
    "$launchctl" bootout "gui/$(id -u)/com.dotagents.q2d" 2>/dev/null || true
    # bootout 은 데몬이 내려가기 전에 돌아온다. 그새 bootstrap 하면 「5: Input/output error」로 실패하고 데몬이 사라진다.
    i=0
    while "$launchctl" print "gui/$(id -u)/com.dotagents.q2d" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
    "$launchctl" bootstrap "gui/$(id -u)" "$plist"
    "$launchctl" print "gui/$(id -u)/com.dotagents.q2d" | grep -E "state|pid" | head -3 ;;
  *) echo "q2 install: 지원하지 않는 OS: $(uname)" >&2; exit 1 ;;
esac
echo "q2d: $node_bin $here/q2d.mjs"
