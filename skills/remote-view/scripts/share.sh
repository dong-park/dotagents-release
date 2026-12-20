#!/usr/bin/env bash
# 만든 파일을 Tailscale 기기에서 열 수 있는 주소로 내준다.
#   share.sh <파일>...   파일을 공유 폴더에 복사하고 주소를 출력한다
#   share.sh --list      공유 중인 파일 주소를 출력한다
#   share.sh --stop      공유를 끈다. 공유 폴더의 파일은 남긴다
set -euo pipefail

DIR="${REMOTE_VIEW_DIR:-$HOME/pi-artifacts}"
PORT="${REMOTE_VIEW_PORT:-8811}"
TS_PORT="${REMOTE_VIEW_TS_PORT:-10443}"
LOG="${TMPDIR:-/tmp}/remote-view-server.log"

ts() { tailscale "$@" 2> >(grep -v '^Warning: client version' >&2); }
die() { echo "remote-view: $*" >&2; exit 1; }

host() {
  ts status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'
}

url_for() {
  python3 -c 'import sys,urllib.parse; print(sys.argv[1] + urllib.parse.quote(sys.argv[2]))' \
    "https://$(host):$TS_PORT/" "$1"
}

our_server_pid() { pgrep -f "http.server $PORT --bind 127.0.0.1 --directory $DIR" || true; }

ensure_server() {
  [ -n "$(our_server_pid)" ] && return
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    die "포트 $PORT 를 다른 프로그램이 쓴다. REMOTE_VIEW_PORT 로 다른 포트를 지정한다: $(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | awk 'NR==2{print $1, $2}')"
  fi
  nohup python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$DIR" >"$LOG" 2>&1 &
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    curl -s -o /dev/null "http://127.0.0.1:$PORT/" && return
    sleep 0.3
  done
  die "파일 서버가 뜨지 않았다. 로그: $LOG"
}

ensure_serve() {
  local current
  current=$(ts serve status --json | python3 -c '
import json,sys
port=sys.argv[1]
for host,web in (json.load(sys.stdin).get("Web") or {}).items():
    if host.endswith(":"+port):
        print((web.get("Handlers") or {}).get("/",{}).get("Proxy",""))
' "$TS_PORT")
  [ "$current" = "http://127.0.0.1:$PORT" ] && return
  [ -n "$current" ] && die "Tailscale $TS_PORT 포트가 이미 $current 에 연결돼 있다. 덮지 않는다. REMOTE_VIEW_TS_PORT 로 다른 포트를 지정한다"
  ts serve --bg --https="$TS_PORT" "http://127.0.0.1:$PORT" >/dev/null
}

check() {
  local url="$1" code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$url" || true)
  [ "$code" = 200 ] || die "주소 확인 실패: $url → HTTP $code"
}

case "${1:-}" in
  ""|-h|--help)
    sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  --stop)
    ts serve --https="$TS_PORT" off >/dev/null 2>&1 || true
    pid=$(our_server_pid); [ -n "$pid" ] && kill $pid
    echo "공유를 껐다. 파일은 $DIR 에 남아 있다."; exit 0 ;;
  --list)
    mkdir -p "$DIR"; ensure_server; ensure_serve
    echo "목록: https://$(host):$TS_PORT/"
    find "$DIR" -maxdepth 1 -type f ! -name '.*' -print0 | sort -z | while IFS= read -r -d '' f; do url_for "$(basename "$f")"; done
    exit 0 ;;
esac

mkdir -p "$DIR"
for f in "$@"; do [ -f "$f" ] || die "파일이 없다: $f"; done
ensure_server
ensure_serve
for f in "$@"; do
  name=$(basename "$f")
  cp "$f" "$DIR/$name"
  url=$(url_for "$name")
  check "$url"
  echo "$url"
done
