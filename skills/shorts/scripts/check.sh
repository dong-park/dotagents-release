#!/bin/bash
# 렌더한 영상을 점검한다. 사용: check.sh <프로젝트 폴더> <영상.mp4>
# 장면마다 끝나기 0.4초 전 화면을 모아 한 장(<영상>.sheet.png)으로 만들고 음량을 찍는다.
set -euo pipefail
DIR="$1"; MP4="$2"
T="$(mktemp -d)"
python3 - "$DIR/src/timing.json" <<'PY' > "$T/ts"
import json, sys
s = 0
for i, x in enumerate(json.load(open(sys.argv[1]))):
    s += x['duration']; print(i, round(s - 0.4, 2))
PY
while read -r i ts; do
  ffmpeg -y -v error -ss "$ts" -i "$MP4" -frames:v 1 -vf scale=300:-1 "$T/$(printf %02d "$i").png"
done < "$T/ts"
ffmpeg -y -v error -pattern_type glob -i "$T/*.png" -filter_complex "tile=7x2:padding=6:color=white" -frames:v 1 "${MP4%.mp4}.sheet.png"
rm -rf "$T"
echo "장면 모음: ${MP4%.mp4}.sheet.png"
echo "길이: $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$MP4")s"
ffmpeg -hide_banner -i "$MP4" -af volumedetect -vn -f null /dev/null 2>&1 | grep -E "mean_volume|max_volume" | sed 's/.*\] //'
