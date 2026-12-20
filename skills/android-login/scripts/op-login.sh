#!/bin/bash
# 1Password 항목의 아이디와 비밀번호를 한 번에 읽고, 정한 순서대로 에뮬레이터에 입력한다.
# op 호출이 한 번이라 1Password 승인 창도 한 번만 뜬다. 값은 출력하지 않는다.
# 사용: op-login.sh <항목 이름> <단계...>
# 단계: user | pass | enter | tap:X,Y | wait-pass | sleep:N
# 예(구글):    op-login.sh "<항목 이름>" user enter wait-pass pass enter
# 예(한 화면): op-login.sh "<항목 이름>" tap:540,800 user tap:540,1000 pass enter
# 볼트: OP_VAULT (기본 Personal). 기기: ANDROID_SERIAL.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
item=${1:?item name}; shift
serial=$(pick_serial)
vault=${OP_VAULT:-Personal}

json=$(op item get "$item" --vault "$vault" --fields label=username,label=password --reveal --format json </dev/null)
field() { printf '%s' "$json" | python3 -c 'import sys,json; n=sys.argv[1]; print([f for f in json.load(sys.stdin) if f.get("id")==n or f.get("label")==n][0]["value"])' "$1"; }
user=$(field username)
pass=$(field password)
unset json

type_val() { printf '%s\n' "$1" | "$ADB" -s "$serial" shell 'IFS= read -r p; input text "${p// /%s}"'; }

wait_pass() {
  local xy
  for _ in $(seq 1 20); do
    xy=$("$ADB" -s "$serial" exec-out sh -c 'rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml' 2>/dev/null |
      python3 -c 'import sys,re
m=re.search(r"<node[^>]*password=\"true\"[^>]*bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"", sys.stdin.read())
print("%d %d"%((int(m[1])+int(m[3]))//2,(int(m[2])+int(m[4]))//2) if m else "")')
    if [ -n "$xy" ]; then "$ADB" -s "$serial" shell input tap $xy; return 0; fi
    sleep 1
  done
  echo "password field not found" >&2; return 1
}

for step in "$@"; do
  case $step in
    user) type_val "$user" ;;
    pass) type_val "$pass" ;;
    enter) "$ADB" -s "$serial" shell input keyevent 66 ;;
    tap:*) xy=${step#tap:}; "$ADB" -s "$serial" shell input tap "${xy%,*}" "${xy#*,}" ;;
    wait-pass) wait_pass ;;
    sleep:*) sleep "${step#sleep:}" ;;
    *) echo "unknown step: $step" >&2; exit 2 ;;
  esac
  echo "done: $step"
done
unset user pass
