#!/bin/bash
# 쇼츠 프로젝트를 만든다. 사용: new.sh <새 폴더>
# 견본(template)을 복사하고 SUIT 글꼴을 넣고 npm i 를 돌린다. 폴더가 이미 있으면 멈춘다.
set -euo pipefail
DIR="${1:?사용: new.sh <새 폴더>}"
K="$(cd "$(dirname "$0")/.." && pwd)"
[ -e "$DIR" ] && { echo "이미 있다: $DIR" >&2; exit 1; }
mkdir -p "$(dirname "$DIR")"
cp -R "$K/template" "$DIR"
mkdir -p "$DIR/public/audio"
cp "$K/../asis-tobe/scripts/mock/SUIT-Variable.woff2" "$DIR/public/"
python3 -c "import edge_tts" 2>/dev/null || pip3 install --user -q edge-tts
(cd "$DIR" && npm i --no-fund --no-audit --loglevel=error)
echo "준비됨: $DIR"
