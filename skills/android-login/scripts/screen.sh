#!/bin/bash
# 에뮬레이터 화면을 찍고 보이는 글자와 탭 좌표를 출력한다. 이메일은 가린다.
# 사용: screen.sh <이름> [저장 폴더]   → <폴더>/<이름>.png (기본 폴더 /tmp/android-login)
# 글자 줄 형식: <C=누를 수 있음><E=입력칸><P=비밀번호칸> X Y 글자
set -uo pipefail
. "$(dirname "$0")/lib.sh"
name=${1:?name}; dir=${2:-/tmp/android-login}
serial=$(pick_serial) || exit 1
mkdir -p "$dir"
"$ADB" -s "$serial" exec-out screencap -p > "$dir/$name.png"
command -v sips >/dev/null && sips -Z 1000 "$dir/$name.png" >/dev/null
"$ADB" -s "$serial" shell 'rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml' 2>/dev/null | python3 -c '
import sys,re
x=sys.stdin.read()
if "<hierarchy" not in x: print("(화면 글자를 못 읽음: 움직이는 화면이면 png 만 본다)")
for m in re.finditer(r"<node ([^>]*)>",x):
    a=dict(re.findall(r"(\w[\w-]*)=\"([^\"]*)\"",m[1]))
    t=a.get("text") or a.get("content-desc")
    if not t and a.get("class")!="android.widget.EditText": continue
    b=list(map(int,re.findall(r"\d+",a.get("bounds",""))))
    if len(b)<4: continue
    f=("C" if a.get("clickable")=="true" else "-")+("E" if a.get("class")=="android.widget.EditText" else "-")+("P" if a.get("password")=="true" else "-")
    print(f,(b[0]+b[2])//2,(b[1]+b[3])//2,t[:70])
' | mask
echo "png: $dir/$name.png"
