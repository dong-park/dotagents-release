#!/bin/sh
# 시험용 가짜 ssh. 옵션을 건너뛰고 기기 이름 다음 글을 sh -c 로 돌린다.
# 그 기기의 HOME 은 $FAKE_SSH_ROOT/<기기> 다. 폴더가 없으면 닿지 않는 기기다.
[ -n "$FAKE_SSH_LOG" ] && printf '%s\n' "$*" >> "$FAKE_SSH_LOG"
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
machine="$1"; shift
if [ ! -d "$FAKE_SSH_ROOT/$machine" ]; then
  echo "ssh: Could not resolve hostname $machine" >&2
  exit 255
fi
HOME="$FAKE_SSH_ROOT/$machine" exec sh -c "$*"
