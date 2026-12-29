#!/usr/bin/env bash
# dotagents 지침을 합쳐 pi의 APPEND_SYSTEM.md 를 만든다.
# pi는 ~/.claude/CLAUDE.md, ~/.claude/rules/, 출력 스타일을 읽지 않는다.
# 원본을 고친 뒤 이 스크립트를 다시 돌린다. install.sh sync 가 대신 돌린다. 출력 파일은 직접 고치지 않는다.
#
# Usage:
#   bash scripts/build-pi-system.sh            # 만든다. 내용이 같으면 그대로 둔다
#   bash scripts/build-pi-system.sh --check    # 원본과 같은지만 본다. 다르거나 없으면 exit 1
#   bash scripts/build-pi-system.sh --dry-run  # 바뀔지만 알린다
#   bash scripts/build-pi-system.sh --force    # 직접 만든 APPEND_SYSTEM.md 가 있어도 덮는다 (백업을 남긴다)
#
# Env:
#   CC_DIR               dotagents 클론 (default: 이 스크립트의 레포)
#   PI_CODING_AGENT_DIR  pi 설정 폴더   (default: ~/.pi/agent)
set -euo pipefail

SRC="${CC_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
PI_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
OUT="$PI_DIR/APPEND_SYSTEM.md"
# 첫 줄. 이 줄로 시작하는 파일만 생성 파일로 보고 덮거나 지운다. uninstall.sh 도 같은 줄을 본다.
MARKER="<!-- dotagents 생성 파일: scripts/build-pi-system.sh 가 만든다. 직접 고치지 않는다. -->"

MODE=write
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --check)   MODE=check ;;
    --dry-run) MODE=dry ;;
    --force)   FORCE=1 ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done

ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }

strip_frontmatter() {
  awk 'NR==1 && $0=="---" {f=1; next} f && $0=="---" {f=0; next} !f' "$1"
}

# 꺼 둔 지침(<!-- 큐 꺼 둠 … -->)은 pi 에 넣지 않는다.
strip_off() {
  perl -0pe 's/^<!-- 큐 꺼 둠\n.*?^-->\n//gms' "$1"
}

build() {
  echo "$MARKER"
  echo
  strip_off "$SRC/global/AGENTS.md"
  echo
  echo "아래에 planning.md 와 verification.md 원문을 붙였다. ~/.claude/rules/ 를 따로 읽지 않아도 된다."
  for f in rules/planning.md rules/verification.md; do
    echo
    strip_off "$SRC/$f"
  done
  echo
  strip_frontmatter "$SRC/output-styles/easy.md"
  echo
  cat "$SRC/pi/pi-notes.md"
}

[ -d "$PI_DIR" ] || { warn "pi 설정 폴더 없음: $PI_DIR"; exit 1; }

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
build > "$TMP"

ours=1
if [ -e "$OUT" ] && [ "$(head -n 1 "$OUT")" != "$MARKER" ]; then
  ours=0
fi

if [ -e "$OUT" ] && cmp -s "$TMP" "$OUT"; then
  ok "$OUT (already up to date)"
  exit 0
fi

case "$MODE" in
  check)
    if [ ! -e "$OUT" ]; then
      warn "$OUT 없음 — bash install.sh sync"
    elif [ "$ours" = 0 ]; then
      warn "$OUT 는 직접 만든 파일이다 — 지침이 빠져 있다. 옮기고 bash install.sh sync"
    else
      warn "$OUT 가 원본보다 오래됐다 — bash install.sh sync"
    fi
    exit 1
    ;;
  dry)
    echo "  [dry-run] $OUT 를 다시 만든다"
    exit 0
    ;;
esac

if [ "$ours" = 0 ]; then
  if [ "$FORCE" = 1 ]; then
    backup="$OUT.pre-agent-skills-$(date +%Y%m%d-%H%M%S)"
    mv "$OUT" "$backup"
    ok "직접 만든 파일을 옮겼다: $backup"
  else
    warn "$OUT 는 직접 만든 파일이다 — 남긴다 (--force 면 백업 후 덮는다)"
    exit 1
  fi
fi

cp "$TMP" "$OUT"
ok "wrote $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
