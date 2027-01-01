#!/usr/bin/env bash
# dotagents 지침을 합쳐 pi의 APPEND_SYSTEM.md 와 planning 스킬을 만든다.
# 계획 규칙은 길어서 늘 싣지 않는다. rules/planning.md 에서 1·4절과 3절 앞부분만 뽑아 APPEND_SYSTEM.md 에 넣고,
# 전문은 pi 만 읽는 $PI_DIR/skills/planning/SKILL.md 로 만든다. skills/ 에 두면 전문을 이미 받는 Claude Code 와 Codex 에도 보인다.
# pi는 ~/.claude/CLAUDE.md, ~/.claude/rules/, 출력 스타일을 읽지 않는다.
# 원본을 고친 뒤 이 스크립트를 다시 돌린다. install.sh sync 가 대신 돌린다. 출력 파일은 직접 고치지 않는다.
#
# Usage:
#   bash scripts/build-pi-system.sh            # 만든다. 내용이 같으면 그대로 둔다
#   bash scripts/build-pi-system.sh --check    # 원본과 같은지만 본다. 다르거나 없으면 exit 1
#   bash scripts/build-pi-system.sh --dry-run  # 바뀔지만 알린다
#   bash scripts/build-pi-system.sh --force    # 직접 만든 파일이 있어도 덮는다 (백업을 남긴다)
#
# Env:
#   CC_DIR               dotagents 클론 (default: 이 스크립트의 레포)
#   PI_CODING_AGENT_DIR  pi 설정 폴더   (default: ~/.pi/agent)
set -euo pipefail

SRC="${CC_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
PI_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
OUT="$PI_DIR/APPEND_SYSTEM.md"
SKILL="$PI_DIR/skills/planning/SKILL.md"
# 이 줄이 있는 파일만 생성 파일로 보고 덮거나 지운다. APPEND_SYSTEM.md 는 첫 줄, 스킬은 머리말 다음 줄이다. uninstall.sh 도 같은 줄을 본다.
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

# rules/planning.md 에서 「## <번호>.」 절 하나를 뽑는다. 절이 없으면 멈춘다.
planning_section() {
  strip_off "$SRC/rules/planning.md" | awk -v n="$1" '
    /^## / { on = (index($0, "## " n ". ") == 1); if (on) found = 1 }
    on
    END { if (!found) exit 1 }' || { warn "rules/planning.md 에 $1절이 없다"; return 1; }
}

build_core() {
  cat <<'EOF'
# 계획 규칙의 핵심

`planning.md`의 1절과 4절, 3절의 앞부분만 옮겼다. 전문은 `planning` 스킬에 있다.
지침이 `planning.md`의 다른 절을 가리키면 `planning` 스킬에서 같은 번호의 절을 읽는다.

아래 일은 첫 도구 호출로 `planning` 스킬을 끝까지 읽는다. 저장소를 살피는 명령보다 먼저다.
요청이 분명하거나 저장소가 작아도 읽는다. 읽기 전에는 파일을 고치지 않는다.

- 여러 파일을 고치는 일, 새 기능, 원인 분석이 필요한 버그
- 새 프로젝트나 초기 스펙, 장기 스펙, 의존성이 얽힌 일, 주간 계획

오타처럼 작은 Level 1 일에는 `planning` 스킬을 읽지 않는다.

EOF
  planning_section 1
  # 기능이 아닌 작업의 기준표는 길어서 스킬에만 둔다.
  planning_section 3 | sed '/^기능이 아닌 작업은/,$d'
  planning_section 4
}

build_system() {
  echo "$MARKER"
  echo
  strip_off "$SRC/global/AGENTS.md"
  echo
  echo "아래에 planning.md 의 핵심과 verification.md 원문을 붙였다. planning.md 전문은 \`planning\` 스킬이다. ~/.claude/rules/ 를 따로 읽지 않아도 된다."
  echo
  build_core
  strip_off "$SRC/rules/verification.md"
  echo
  strip_frontmatter "$SRC/output-styles/easy.md"
  echo
  cat "$SRC/pi/pi-notes.md"
}

build_skill() {
  cat <<EOF
---
name: planning
description: 계획 규칙 planning.md 의 전문이다. 여러 파일을 고치는 일, 새 기능, 원인 분석이 필요한 버그, 새 프로젝트나 초기 스펙, 의존성이 얽힌 일, 장기 스펙, 주간 계획을 시작하기 전에 읽는다. 지침이 planning.md 의 절 번호를 가리킬 때도 읽는다. 오타 같은 작은 일에는 읽지 않는다.
---
$MARKER

EOF
  strip_off "$SRC/rules/planning.md"
}

is_ours() {
  case "$1" in
    "$OUT") [ "$(head -n 1 "$1")" = "$MARKER" ] ;;
    *) grep -qxF -- "$MARKER" "$1" ;;
  esac
}

[ -d "$PI_DIR" ] || { warn "pi 설정 폴더 없음: $PI_DIR"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
build_system > "$TMP/system"
build_skill > "$TMP/skill"

# 둘 중 하나만 새 것이면 전문을 잃는다. 직접 만든 파일이 있으면 아무것도 쓰기 전에 멈춘다.
if [ "$MODE" = write ] && [ "$FORCE" = 0 ]; then
  blocked=0
  for dst in "$OUT" "$SKILL"; do
    if [ -e "$dst" ] && ! is_ours "$dst"; then
      warn "$dst 는 직접 만든 파일이다 — 남긴다 (--force 면 백업 후 덮는다)"
      blocked=1
    fi
  done
  [ "$blocked" = 0 ] || exit 1
fi

stale=0
sync_file() {
  local new="$1" dst="$2" backup
  if [ -e "$dst" ] && cmp -s "$new" "$dst"; then
    ok "$dst (already up to date)"
    return 0
  fi
  case "$MODE" in
    check)
      if [ ! -e "$dst" ]; then
        warn "$dst 없음 — bash install.sh sync"
      elif ! is_ours "$dst"; then
        warn "$dst 는 직접 만든 파일이다 — 지침이 빠져 있다. 옮기고 bash install.sh sync"
      else
        warn "$dst 가 원본보다 오래됐다 — bash install.sh sync"
      fi
      stale=1
      return 0
      ;;
    dry)
      echo "  [dry-run] $dst 를 다시 만든다"
      return 0
      ;;
  esac
  if [ -e "$dst" ] && ! is_ours "$dst"; then
    backup="$dst.pre-agent-skills-$(date +%Y%m%d-%H%M%S)"
    mv "$dst" "$backup"
    ok "직접 만든 파일을 옮겼다: $backup"
  fi
  mkdir -p "$(dirname "$dst")"
  cp "$new" "$dst"
  ok "wrote $dst ($(wc -c < "$dst" | tr -d ' ') bytes)"
}

# 스킬을 먼저 쓴다. 핵심이 가리키는 전문이 늘 있어야 한다.
sync_file "$TMP/skill" "$SKILL"
sync_file "$TMP/system" "$OUT"
exit "$stale"
