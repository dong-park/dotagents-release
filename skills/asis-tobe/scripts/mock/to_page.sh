#!/bin/bash
# 카드 PNG 를 claude.ai Artifact 로 올릴 한 장짜리 HTML 로 감싼다. 사용: to_page.sh <share.png> <제목> <출력.html>
# 이미지를 data URI 로 넣는다. 외부 파일을 못 읽는 Artifact 에서도 그대로 보인다.
PNG="$1"; T="$2"; OUT="$3"
printf '<title>%s</title>\n<style>:root{--bg:#fff}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#fff}}body{background:var(--bg);margin:0}img{display:block;width:100%%;max-width:1600px;margin:0 auto}</style>\n<img alt="%s" src="data:image/png;base64,%s">\n' "$T" "$T" "$(base64 -i "$PNG")" > "$OUT"
echo "$OUT"
