#!/bin/bash
# 시안 HTML 을 폰 화면 PNG(375×740 @2x)로 찍는다. 사용: shot.sh <시안.html> <출력.png> [폭 높이]
# 시안은 url("SUIT-Variable.woff2") 로 폰트를 읽는다. 옆에 없으면 복사해 둔다.
set -e
IN="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"; OUT="$2"; W=${3:-375}; H=${4:-740}
K="$(cd "$(dirname "$0")" && pwd)"
[ -f "$(dirname "$IN")/SUIT-Variable.woff2" ] || cp "$K/SUIT-Variable.woff2" "$(dirname "$IN")/"
"$(python3 -c "import sys; sys.path.insert(0, '$K/..'); from render import CHROME; print(CHROME)")" $([ "$(uname)" = Linux ] && echo --no-sandbox) --headless=new --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=2 --window-size=$W,$H --default-background-color=00000000 \
  --screenshot="$OUT" "file://$IN" >/dev/null 2>&1
echo "$OUT"
