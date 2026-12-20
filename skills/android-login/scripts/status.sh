#!/bin/bash
# 켜진 에뮬레이터와 구글 계정 로그인 여부를 보여 준다. 이메일은 가린다.
set -uo pipefail
. "$(dirname "$0")/lib.sh"
echo "adb: $ADB"
"$ADB" devices | awk 'NR>1 && NF {print $1, $2}' | while read -r s st; do
  avd=$("$ADB" -s "$s" emu avd name </dev/null 2>/dev/null | head -1 | tr -d '\r')
  n=$("$ADB" -s "$s" shell dumpsys account </dev/null 2>/dev/null | grep -c 'Account {name=.*type=com.google}' || true)
  echo "$s $st avd=${avd:-?} google_accounts=$n"
done
printf 'op: '; command -v op >/dev/null && op --version || echo "없음"
