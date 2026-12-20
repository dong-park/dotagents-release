# android-login 스크립트가 같이 쓰는 함수. source 로 읽는다.

adb_bin() {
  local c
  for c in "${ANDROID_HOME:-}/platform-tools/adb" "${ANDROID_SDK_ROOT:-}/platform-tools/adb" \
           "$HOME/Library/Android/sdk/platform-tools/adb" "$HOME/Android/Sdk/platform-tools/adb"; do
    [ -x "$c" ] && { echo "$c"; return 0; }
  done
  command -v adb || { echo "adb not found" >&2; return 1; }
}

# 에뮬레이터를 하나로 정한다. 여러 대가 켜져 있으면 ANDROID_SERIAL 없이는 고르지 않는다.
# 다른 작업의 에뮬레이터를 건드리지 않기 위해서다.
pick_serial() {
  if [ -n "${ANDROID_SERIAL:-}" ]; then echo "$ANDROID_SERIAL"; return 0; fi
  local list n
  list=$("$ADB" devices | awk 'NR>1 && $2=="device" {print $1}')
  n=$(printf '%s\n' "$list" | grep -c . || true)
  if [ "$n" = 1 ]; then echo "$list"; return 0; fi
  echo "켜진 기기가 ${n}대다. ANDROID_SERIAL 로 고른다: $(echo $list)" >&2
  return 1
}

mask() { sed -E 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/<email>/g'; }

ADB=$(adb_bin) || exit 1
