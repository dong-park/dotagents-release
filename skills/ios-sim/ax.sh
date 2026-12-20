# 사용: . ~/.agents/skills/ios-sim/ax.sh  (U 를 미리 정하지 않으면 켜진 시뮬레이터를 쓴다)
: "${U:=$(xcrun simctl list devices booted | grep -m1 -oE '[0-9A-F-]{36}')}"
export U
AX_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ui(){ python3 "$AX_DIR/ui.py"; }
tap(){ axe tap -x "$1" -y "$2" --udid "$U" >/dev/null; }
pos(){ ui | grep -m1 -E "$1" | awk '{print $2}' | tr ',' ' '; }
tapt(){ local p; p=$(pos "$1"); [ -z "$p" ] && { echo "NOTFOUND $1" >&2; return 1; }; tap $p; }
up(){ axe swipe --start-x 200 --start-y 700 --end-x 200 --end-y "${1:-250}" --duration 1.4 --udid "$U" >/dev/null; sleep 1.2; }
down(){ axe swipe --start-x 200 --start-y 250 --end-x 200 --end-y "${1:-700}" --duration 1.0 --udid "$U" >/dev/null; sleep 1.2; }
shot(){ xcrun simctl io "$U" screenshot "$1" >/dev/null 2>&1 || xcrun simctl io booted screenshot "$1" >/dev/null 2>&1; }
# 끝까지 내리며 찍는다. 화면 글자가 그대로면 끝으로 본다. 사용: scrollcap <폴더> <이름>
scrollcap(){ local prev="" cur i; mkdir -p "$1"; for i in $(seq -w 1 15); do cur=$(ui | md5); [ "$cur" = "$prev" ] && break; shot "$1/$2-$i.png"; prev=$cur; up 200; done; }
# 시트나 상세 화면을 닫는다. 「뒤로」가 없으면 「닫기」를 누른다.
close(){ tapt '^Button .*(뒤로|Back)' 2>/dev/null || tapt '^Button .*(닫기|Close)'; }
