# bot 타이머

## bot-flush (켠다)

`bot room flush` 를 5분마다 돌리는 systemd user 유닛이다. 미뤄 둔 귓속말, 다시 켜기, 방의 말을 전한다.

설치: `mkdir -p ~/.config/systemd/user && ln -sf "$PWD"/tools/bot/systemd/bot-flush.{service,timer} ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now bot-flush.timer`

확인: `systemctl --user list-timers bot-flush.timer` · 로그: `journalctl --user -u bot-flush.service -n 20`

## bot-board (끈다)

보드 배차는 2026-11-25 에 리포별 스펙 큐 `q` 로 옮겼다. 큐는 `tools/q` 에 있고, 기기마다 `tools/q/install.sh` 로 켠다.
`bot-board.timer` 는 끈다: `systemctl --user disable --now bot-board.timer`.
보드 코드(`bot board …`)는 아직 남아 있다. 지우는 일은 큐의 스펙으로 따로 한다.
