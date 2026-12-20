#!/bin/sh
# q 명령을 ~/.local/bin 에 걸고, 1분마다 q tick 을 돌리는 타이머를 켠다.
# Linux: systemd user 타이머. macOS: q2d 가 대신 띄운다(tools/q2/install.sh). 다시 돌려도 된다.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME/.local/bin" "$HOME/.queue"
ln -sf "$here/q" "$HOME/.local/bin/q"
case "$(uname)" in
  Linux)
    mkdir -p "$HOME/.config/systemd/user"
    ln -sf "$here/systemd/q-tick.service" "$here/systemd/q-tick.timer" "$HOME/.config/systemd/user/"
    systemctl --user daemon-reload
    systemctl --user enable --now q-tick.timer
    systemctl --user list-timers q-tick.timer --no-pager | head -2 ;;
  Darwin)
    # q tick 은 q2d 가 1분마다 띄운다(tools/q2/launchd 의 Q2D_TICK=1). 예전 타이머는 끄고 지운다.
    launchctl bootout "gui/$(id -u)/com.dotagents.q-tick" 2>/dev/null || true
    rm -f "$HOME/Library/LaunchAgents/com.dotagents.q-tick.plist" ;;
esac
echo "q: $(command -v q || echo "$HOME/.local/bin/q")"
