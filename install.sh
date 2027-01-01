#!/usr/bin/env bash
# dotagents installer — multi-agent personal environment
#
# One source tree (`skills/`) linked into every agent that understands
# Agent Skills (SKILL.md directories):
#
#   Claude Code  ~/.claude/skills          (+ agents/hooks/commands/rules, 전역 지침)
#   Cursor       ~/.cursor/agents          (subagents; skills via ~/.claude/skills
#                compat, or ~/.cursor/skills/<name> when claude is not selected)
#   Grok         ~/.grok/skills/<name>     (per-skill; keeps bundled skills)
#   Gemini CLI   ~/.gemini/skills/<name>
#                ~/.agents/skills/<name>   (shared agent-skills alias)
#   Codex        ~/.codex/skills/<name>
#                ~/.agents/skills/<name>   (user-tier path per Codex docs)
#                ~/.codex/AGENTS.md        (← global/AGENTS.md, 전역 지침)
#   Capy         ~/.capy/drive/user-*/{skills,rules,AGENTS.md} (← scripts/capy-sync.py, 링크가 아닌 사본.
#                드라이브가 없는 기기는 건너뜀)
#   pi           ~/.pi/agent/APPEND_SYSTEM.md ·skills/planning (← scripts/build-pi-system.sh, 전역 지침 생성 파일.
#                pi가 없는 기기는 건너뜀. 스킬은 ~/.agents/skills 로 읽는다)
#                ~/.pi/agent/settings.json (← pi/settings.json 공통값을 합침), ~/.pi/agent/{themes,zentui.json,extensions/{eko24ive-pi-ask.json,linked-images.ts,mermaid-view,rich-answer,quote-copy.ts,compact-paste.ts,auto-compact.ts,provider-limits.ts,cc-transcript.ts,task-title.ts,work-hint.ts,plan-graph.ts,agent-status.ts,pi-sessions.ts,model-fallback,background,slack-guard,heavy-slot,lean-start.ts,doze.ts,secret-input.ts},bin/pi-role,auto-compact.json} (← pi/, pi-config)
#
# Also:
#   ~/.claude/{agents,hooks,commands,rules}, ~/.claude/dotagents-global.md (← global/AGENTS.md)
#   ~/.cursor/agents  (Cursor user subagents — Task subagent_type)
#   ~/.local/bin/term (← tools/term/term, bin) — 스킬과 다른 기기의 term run --on 이 이름만으로 부른다
#   ~/.local/bin/{q2,q2d} (← tools/q2, bin) — 다른 기기의 q2 가 ssh 로 q2d attach 를 부른다
#   q2d 데몬 (q2) — tools/q2/install.sh 가 launchd/systemd 사용자 서비스로 등록한다
#
# Usage:
#   git clone https://github.com/dong-park/dotagents-release ~/dotagents && ~/dotagents/install.sh
#
#   bash install.sh                   # 최초 설치 / 재실행 시엔 sync로 동작
#   bash install.sh sync              # 동일 플로우의 명시적 별칭
#   bash install.sh --agents claude,grok
#   bash install.sh --components skills,commands
#   bash install.sh --components lazygit   # 선택: lazygit+delta+difftastic (tools/lazygit)
#   bash install.sh --components rex       # 선택: Rex 설정과 rexboard, Cmd+. 목록 창 (tools/rex)
#   bash install.sh --components shell     # 선택: zsh 공통 설정과 starship 프롬프트 (tools/shell)
#   bash install.sh --force --dry-run   # 기본은 기기에 있던 파일·링크를 남기고 건너뛴다. --force 면 백업한 뒤 바꾼다
#   bash install.sh --doctor          # 설치 상태 점검만
#
# Env:
#   CC_DIR      checkout path   (default: script dir, or ~/dotagents)
#   CC_REPO     git URL         (default: https://github.com/dong-park/dotagents-release.git)
#   TARGET      Claude config   (default: ~/.claude)
#   CURSOR_DIR  Cursor config   (default: ~/.cursor)
#   PI_CODING_AGENT_DIR  pi config  (default: ~/.pi/agent)

set -euo pipefail

CC_DIR="${CC_DIR:-$HOME/dotagents}"
CC_REPO="${CC_REPO:-https://github.com/dong-park/dotagents-release.git}"
TARGET="${TARGET:-$HOME/.claude}"
CURSOR_DIR="${CURSOR_DIR:-$HOME/.cursor}"
CODEX_DIR="$HOME/.codex"
PI_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
# pi-config 구성 요소가 거는 링크. $CC_DIR/pi/<경로> → $PI_DIR/<경로>. uninstall.sh 에도 같은 목록이 있다.
# bin 구성 요소가 거는 명령. $CC_DIR/<경로> → ~/.local/bin/<이름>. uninstall.sh 에도 같은 목록이 있다.
# q 는 tools/q/install.sh 가 타이머와 함께 건다.
BIN_LINKS="tools/dotagents/dotagents tools/term/term tools/q2/q2 tools/q2/q2d"
# settings.json 은 링크가 아니다. pi가 기본 모델·changelog 버전을 기기마다 따로 쓴다.
# 레포 pi/settings.json 에는 모든 기기 공통값만 두고 scripts/pi-settings-sync.py 가 기기 파일에 합친다.
PI_LINKS="themes zentui.json extensions/eko24ive-pi-ask.json extensions/linked-images.ts extensions/mermaid-view extensions/rich-answer extensions/quote-copy.ts extensions/compact-paste.ts extensions/auto-compact.ts extensions/provider-limits.ts extensions/cc-transcript.ts extensions/task-title.ts extensions/work-hint.ts extensions/work-side.ts extensions/plan-graph.ts extensions/agent-status.ts extensions/pi-sessions.ts extensions/model-fallback extensions/background extensions/slack-guard extensions/heavy-slot extensions/lean-start.ts extensions/doze.ts extensions/secret-input.ts bin/pi-role auto-compact.json"

# Per-skill agents — "name|skills root|hooks root(optional)", one line per agent.
# Adding an agent = adding one row; link loops and --doctor iterate this table.
# (claude is separate: whole-dir symlinks into ~/.claude, incl. commands)
AGENT_ROWS="grok|$HOME/.grok/skills|
gemini|$HOME/.gemini/skills|
codex|$HOME/.codex/skills|$HOME/.codex/hooks
agents|$HOME/.agents/skills|"

FORCE=0
DRY=0
DOCTOR=0
# lazygit·rex·shell 은 선택 컴포넌트라 기본값에 없다 — --components lazygit,rex,shell 로 켠다
COMPONENTS="skills,subagents,hooks,commands,instructions,pi-config,bin,q2"
# 전역 지침을 불러오는 줄. ~/.claude/CLAUDE.md 에 이 한 줄만 더한다. uninstall.sh 가 같은 줄을 뺀다.
IMPORT_LINE="@dotagents-global.md"
# comma-separated; default = all known agents
AGENTS="claude,cursor,grok,codex,agents,pi,capy"

while [ $# -gt 0 ]; do
  case "$1" in
    --force)   FORCE=1 ;;
    --dry-run) DRY=1 ;;
    --doctor)  DOCTOR=1 ;;
    install|sync) ;; # 동일 플로우 — 멱등이라 설치와 동기화가 같은 동작이다

    --components=*) COMPONENTS="${1#--components=}" ;;
    --components)
      shift
      [ $# -gt 0 ] || { echo "--components requires a value" >&2; exit 2; }
      COMPONENTS="$1"
      ;;
    --agents=*) AGENTS="${1#--agents=}" ;;
    --agents)
      shift
      [ $# -gt 0 ] || { echo "--agents requires a value" >&2; exit 2; }
      AGENTS="$1"
      ;;
    -h|--help)
      sed -n '2,45p' "$0"
      exit 0
      ;;
    *)
      echo "unknown arg: $1" >&2
      exit 2
      ;;
  esac
  shift
done

# --- output helpers -----------------------------------------------------------

bold()   { printf '\033[1m%s\033[0m\n' "$*"; }
ok()     { printf '  \033[32m✓\033[0m %s\n' "$*"; }
info()   { printf '  \033[36m→\033[0m %s\n' "$*"; }
warn()   { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
fail()   { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
step()   { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

run() {
  if [ "$DRY" = 1 ]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

agent_enabled() {
  case ",$AGENTS," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

# The shared ~/.agents root is also scanned by Gemini/Codex, so it stays on
# whenever any of them is selected.
row_enabled() {
  case "$1" in
    agents) agent_enabled agents || agent_enabled gemini || agent_enabled codex ;;
    *) agent_enabled "$1" ;;
  esac
}

component_enabled() {
  case ",$COMPONENTS," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

# --- doctor -------------------------------------------------------------------
# Read-only 점검: 링크 상태를 본다.
# 발견된 문제는 재설치(bash install.sh [--force])가 곧 수리다.

PROBLEMS=0

# skills.sh(npx skills)가 깐 스킬은 진짜 폴더가 ~/.agents/skills 에 있고 레포 skills/ 엔 그쪽 링크만 있다.
# 이 스킬은 skills.sh 가 관리한다. 여기서 링크를 걸면 두 링크가 서로를 가리킨다.
# 다른 도구가 깐 스킬: 레포 skills/ 에는 그 도구 폴더로 가는 링크만 있다. skills.sh 는 ~/.agents/skills, ego 앱은 ~/.local/share/ego.
# 그 도구가 에이전트 스킬 폴더의 링크도 관리한다. install.sh 는 링크하지 않고 doctor 도 보지 않는다.
outside_skill() {
  local real repo
  real="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
  repo="$(cd "$CC_DIR/skills" 2>/dev/null && pwd -P)" || return 1
  case "$real" in "$repo"/*) return 1 ;; esac
  return 0
}

problem() {
  warn "$1"
  PROBLEMS=$((PROBLEMS + 1))
}

check_dir_link() {
  local dst="$1" src="$2" label="$3"
  if [ -L "$dst" ] && [ "$(readlink "$dst")" = "$src" ] && [ -e "$dst" ]; then
    ok "$label: $dst → $src"
  elif [ ! -e "$dst" ] && [ ! -L "$dst" ]; then
    problem "$label: $dst 없음"
  else
    problem "$label: $dst 이(가) $src 링크가 아님"
  fi
}

check_skills_root() {
  local root="$1" label="$2"
  local total=0 okc=0 skill_dir name src dst entry
  if [ -z "$root" ]; then
    problem "$label: active skills path를 찾을 수 없음 (CLI/config 확인)"
    return
  fi
  for skill_dir in "$CC_DIR/skills"/*/; do
    [ -d "$skill_dir" ] || continue
    name="$(basename "$skill_dir")"
    case "$name" in _*) continue ;; esac
    [ -f "${skill_dir}SKILL.md" ] || continue
    outside_skill "$skill_dir" && continue
    total=$((total + 1))
    src="$CC_DIR/skills/$name"
    dst="$root/$name"
    if [ -L "$dst" ] && [ "$(readlink "$dst")" = "$src" ] && [ -e "$dst" ]; then
      okc=$((okc + 1))
    elif [ ! -e "$dst" ] && [ ! -L "$dst" ]; then
      problem "$label: $dst 없음"
    else
      problem "$label: $dst 이(가) repo 스킬 링크가 아님"
    fi
  done
  for entry in "$root"/*; do
    [ -L "$entry" ] || continue
    case "$(readlink "$entry")" in
      "$CC_DIR"/skills/*)
        [ -e "$entry" ] || problem "$label: stale 링크 $entry"
        ;;
    esac
  done
  if [ "$okc" = "$total" ]; then
    ok "$label: $okc/$total linked in $root"
  fi
}

doctor() {
  step "doctor — links"

  if agent_enabled claude; then
    if component_enabled skills; then
      if [ -L "$TARGET/skills" ] && [ "$(readlink "$TARGET/skills")" = "$CC_DIR/skills" ]; then
        ok "claude: $TARGET/skills → $CC_DIR/skills (예전 방식)"
      else
        check_skills_root "$TARGET/skills" "claude"
      fi
    fi
    component_enabled subagents && check_dir_link "$TARGET/agents"   "$CC_DIR/agents"   "claude"
    component_enabled hooks    && check_dir_link "$TARGET/hooks"    "$CC_DIR/hooks"    "claude"
    component_enabled commands && check_dir_link "$TARGET/commands" "$CC_DIR/commands" "claude"
    if component_enabled instructions; then
      check_dir_link "$TARGET/rules" "$CC_DIR/rules" "claude"
      check_dir_link "$TARGET/dotagents-global.md" "$CC_DIR/global/AGENTS.md" "claude"
      if grep -qxF "$IMPORT_LINE" "$TARGET/CLAUDE.md" 2>/dev/null; then
        ok "claude: $TARGET/CLAUDE.md 가 $IMPORT_LINE 를 불러온다"
      else
        problem "claude: $TARGET/CLAUDE.md 에 $IMPORT_LINE 줄 없음"
      fi
    fi
  fi

  if agent_enabled cursor; then
    component_enabled subagents && check_dir_link "$CURSOR_DIR/agents" "$CC_DIR/agents" "cursor"
    if component_enabled skills && ! agent_enabled claude; then
      check_skills_root "$CURSOR_DIR/skills" "cursor"
    fi
  fi

  if agent_enabled codex && component_enabled instructions; then
    check_dir_link "$CODEX_DIR/AGENTS.md" "$CC_DIR/global/AGENTS.md" "codex"
  fi

  if agent_enabled pi; then
    if [ ! -d "$PI_DIR" ]; then
      ok "pi: $PI_DIR 없음 — 건너뜀"
    else
      if component_enabled instructions; then
        CC_DIR="$CC_DIR" PI_CODING_AGENT_DIR="$PI_DIR" bash "$CC_DIR/scripts/build-pi-system.sh" --check \
          || PROBLEMS=$((PROBLEMS + 1))
      fi
      if component_enabled pi-config; then
        for p in $PI_LINKS; do
          check_dir_link "$PI_DIR/$p" "$CC_DIR/pi/$p" "pi"
        done
        python3 "$CC_DIR/scripts/pi-settings-sync.py" --source "$CC_DIR/pi/settings.json" --target "$PI_DIR/settings.json" --check \
          || PROBLEMS=$((PROBLEMS + 1))
      fi
    fi
  fi

  if component_enabled bin; then
    for p in $BIN_LINKS; do
      check_dir_link "$HOME/.local/bin/$(basename "$p")" "$CC_DIR/$p" "bin"
    done
  fi

  if component_enabled q2; then
    case "$(uname)" in
      Darwin) launchctl print "gui/$(id -u)/com.dotagents.q2d" >/dev/null 2>&1 \
        || problem "q2d: launchd 에 com.dotagents.q2d 가 없다 — q2 의 로컬 점이 빨갛다" ;;
      Linux) systemctl --user is-active --quiet q2d.service 2>/dev/null \
        || problem "q2d: systemd 사용자 서비스 q2d 가 돌지 않는다 — q2 의 로컬 점이 빨갛다" ;;
    esac
  fi

  while IFS='|' read -r name skills_root hooks_root; do
    [ -n "$name" ] || continue
    row_enabled "$name" || continue
    component_enabled skills && check_skills_root "$skills_root" "$name"
    if [ -n "$hooks_root" ] && component_enabled hooks; then
      check_dir_link "$hooks_root" "$CC_DIR/hooks" "$name hooks"
    fi
  done <<EOF
$AGENT_ROWS
EOF

  echo ""
  if agent_enabled capy; then
    python3 "$CC_DIR/scripts/capy-sync.py" check --components "$COMPONENTS" || PROBLEMS=$((PROBLEMS + 1))
  fi

  if [ "$PROBLEMS" = 0 ]; then
    bold "✓ doctor: 문제 없음"
  else
    bold "✗ doctor: 문제 ${PROBLEMS}건 — 해결: bash install.sh [--force]"
    exit 1
  fi
}

if [ "$DOCTOR" = 1 ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
  if [ -d "$SCRIPT_DIR/skills" ]; then
    CC_DIR="$SCRIPT_DIR"
  fi
  [ -d "$CC_DIR/skills" ] || fail "skills/ missing under $CC_DIR"
  doctor
  exit 0
fi

# --- prerequisites ------------------------------------------------------------

step "1/5  prerequisite check"

case "$(uname -s)" in
  Darwin|Linux) ok "OS: $(uname -s)" ;;
  *) fail "unsupported OS: $(uname -s) (macOS/Linux only)" ;;
esac

command -v git >/dev/null 2>&1 || fail "git not found"
ok "git: $(git --version | head -1)"

command -v python3 >/dev/null 2>&1 || fail "python3 not found"
ok "python3: $(python3 --version)"

info "agents: $AGENTS"

# --- repo ---------------------------------------------------------------------

step "2/5  sync skills repo"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
if [ -d "$SCRIPT_DIR/skills" ] && [ -f "$SCRIPT_DIR/install.sh" ]; then
  CC_DIR="$SCRIPT_DIR"
  ok "using local checkout: $CC_DIR"
elif [ -d "$CC_DIR/.git" ]; then
  info "repo exists at $CC_DIR, pulling…"
  run git -C "$CC_DIR" pull --ff-only || warn "pull failed (continuing with local state)"
  ok "repo ready at $CC_DIR"
else
  info "cloning → $CC_DIR"
  run env GIT_TERMINAL_PROMPT=0 git clone "$CC_REPO" "$CC_DIR" || fail "clone 실패: $CC_REPO"
  ok "repo ready at $CC_DIR"
fi

[ -d "$CC_DIR/skills" ] || fail "skills/ missing under $CC_DIR"

# 설치가 새로 만든 폴더를 적어 둔다. uninstall.sh 가 비어 있으면 지운다. 레포 안이라 홈에 흔적이 남지 않는다(.gitignore).
STATE_DIR="$CC_DIR/.install-state"
CREATED="$STATE_DIR/created-dirs"
PRESERVED=0

# 이미 설치한 적이 있으면 이번 실행은 설치가 아니라 동기화다.
MODE=install
if [ -s "$CREATED" ] || [ "$(readlink "$TARGET/skills" 2>/dev/null)" = "$CC_DIR/skills" ]; then
  MODE=sync
fi

# mkdir -p 전에 부른다. 아직 없는 조상 폴더를 모두 적는다.
note_created() {
  local d="$1" missing=""
  [ "$DRY" = 1 ] && return 0
  while [ -n "$d" ] && [ "$d" != "/" ] && [ ! -e "$d" ]; do
    missing="$d
$missing"
    d="$(dirname "$d")"
  done
  [ -n "$missing" ] || return 0
  mkdir -p "$STATE_DIR"
  printf '%s' "$missing" | sed '/^$/d' >> "$CREATED"
}

# 기기에 있던 것을 남기고 건너뛴다.
preserve() {
  warn "$1 — 남긴다 (--force 면 백업한 뒤 바꾼다)"
  PRESERVED=$((PRESERVED + 1))
}

# --- link helpers -------------------------------------------------------------

# 백업이 갈 자리. 에이전트는 skills/·extensions/ 안의 폴더를 이름과 상관없이 모두 읽는다.
# 그래서 그 안의 것은 옆 폴더 <폴더>-backup/ 으로 뺀다. uninstall.sh 의 restore_backup 이 같은 자리를 본다.
backup_path() {
  local dir name
  dir="$(dirname "$1")"; name="$(basename "$1").pre-agent-skills-$(date +%Y%m%d-%H%M%S)"
  case "$(basename "$dir")" in
    skills|extensions) echo "$dir-backup/$name" ;;
    *) echo "$dir/$name" ;;
  esac
}

back_up() {
  local backup
  backup="$(backup_path "$1")"
  info "backing up $1 → $backup"
  note_created "$(dirname "$backup")"
  run mkdir -p "$(dirname "$backup")"
  run mv "$1" "$backup"
}

# Whole-directory symlink (Claude-style roots that we own entirely).
link_dir() {
  local src="$1" dst="$2"
  [ -e "$src" ] || { warn "source missing: $src"; return 1; }
  if [ -L "$dst" ] && [ "$(readlink "$dst")" = "$src" ]; then
    ok "$dst → $src (already correct)"
    return 0
  fi
  if [ -e "$dst" ] || [ -L "$dst" ]; then
    if [ "$FORCE" != 1 ]; then
      preserve "$dst 이(가) 이미 있다"
      return 0
    fi
    back_up "$dst"
  fi
  note_created "$(dirname "$dst")"
  run mkdir -p "$(dirname "$dst")"
  run ln -s "$src" "$dst"
  ok "$dst → $src"
}

# Per-skill symlinks into a shared root that may already hold other skills
# (Grok bundled, Codex .system, third-party installs, …).
# Skips `_shared` (helpers only, not a skill package).
link_skills_into() {
  local dest_root="$1"
  local label="$2"
  local linked=0 skipped=0 pruned=0

  if [ -z "$dest_root" ]; then
    warn "$label: active skills path를 찾을 수 없음 — skip"
    return 0
  fi

  note_created "$dest_root"
  run mkdir -p "$dest_root"

  # Remove stale links previously installed from this repo after a skill rename.
  local stale current
  for stale in "$dest_root"/*; do
    [ -L "$stale" ] || continue
    current="$(readlink "$stale")"
    case "$current" in
      "$CC_DIR"/skills/*)
        if [ ! -e "$stale" ]; then
          run rm "$stale"
          pruned=$((pruned + 1))
        fi
        ;;
    esac
  done

  local skill_dir name dst src
  for skill_dir in "$CC_DIR/skills"/*/; do
    [ -d "$skill_dir" ] || continue
    name="$(basename "$skill_dir")"
    case "$name" in
      _shared|_*) continue ;;
    esac
    # Only link real skill packages
    [ -f "${skill_dir}SKILL.md" ] || continue
    outside_skill "$skill_dir" && continue

    src="${CC_DIR}/skills/${name}"
    dst="${dest_root}/${name}"

    if [ -L "$dst" ]; then
      local current
      current="$(readlink "$dst")"
      if [ "$current" = "$src" ]; then
        linked=$((linked + 1))
        continue
      fi
      if [ "$FORCE" = 1 ]; then
        run rm "$dst"
      else
        preserve "$label: $dst 은(는) 다른 곳을 가리킨다"
        skipped=$((skipped + 1))
        continue
      fi
    elif [ -e "$dst" ]; then
      if [ "$FORCE" = 1 ]; then
        back_up "$dst"
      else
        preserve "$label: $dst 이(가) 이미 있다 (링크 아님)"
        skipped=$((skipped + 1))
        continue
      fi
    fi

    run ln -s "$src" "$dst"
    linked=$((linked + 1))
  done

  ok "$label: $linked skill(s) linked into $dest_root, $pruned stale link(s) removed${skipped:+, $skipped skipped}"
}

# 전역 지침. rules/ 는 폴더째 걸고 global/AGENTS.md 는 파일 하나를 건다.
# ~/.claude/CLAUDE.md 는 기기마다 다른 내용이 있을 수 있다. 파일을 바꾸지 않고 불러오는 줄만 더한다.
link_instructions() {
  link_dir "$CC_DIR/rules" "$TARGET/rules"
  link_dir "$CC_DIR/global/AGENTS.md" "$TARGET/dotagents-global.md"

  local md="$TARGET/CLAUDE.md"
  if grep -qxF "$IMPORT_LINE" "$md" 2>/dev/null; then
    ok "$md: $IMPORT_LINE (already present)"
  elif [ -L "$md" ]; then
    warn "$md 는 링크다 — $IMPORT_LINE 줄을 직접 더한다"
  elif [ "$DRY" = 1 ]; then
    echo "  [dry-run] $md 에 $IMPORT_LINE 줄을 더한다"
  else
    # 마지막 줄이 줄바꿈 없이 끝나면 먼저 줄을 바꾼다
    if [ -s "$md" ] && [ -n "$(tail -c 1 "$md")" ]; then
      echo >> "$md"
    fi
    echo "$IMPORT_LINE" >> "$md"
    ok "$md: $IMPORT_LINE 줄을 더했다"
  fi
}

# --- 3. Claude Code -----------------------------------------------------------

step "3/5  Claude Code (~/.claude)"

if agent_enabled claude; then
  run mkdir -p "$TARGET"
  # 스킬 폴더는 통째로 바꾸지 않는다. 다른 스킬이 같이 있을 수 있어 스킬마다 링크한다.
  # 예전 설치가 건 폴더째 링크(→ 이 레포 skills/)는 그대로 둔다. 다른 곳을 가리키는 링크면 남긴다.
  if component_enabled skills; then
    if [ -L "$TARGET/skills" ] && [ "$(readlink "$TARGET/skills")" = "$CC_DIR/skills" ]; then
      ok "$TARGET/skills → $CC_DIR/skills (예전 방식 링크, 그대로 둔다)"
    elif [ -L "$TARGET/skills" ]; then
      preserve "claude: $TARGET/skills 은(는) 다른 곳을 가리키는 링크다"
    else
      link_skills_into "$TARGET/skills" "claude"
    fi
  fi
  component_enabled subagents && link_dir "$CC_DIR/agents"   "$TARGET/agents"
  component_enabled hooks    && link_dir "$CC_DIR/hooks"    "$TARGET/hooks"
  component_enabled commands && link_dir "$CC_DIR/commands" "$TARGET/commands"
  if component_enabled instructions; then
    link_instructions
  fi
else
  info "skipped (not in --agents)"
fi

# --- 3b. Cursor ---------------------------------------------------------------
# Subagents: ~/.cursor/agents is Cursor's first-class user path (Task tool).
# ~/.claude/agents compat is not enough for every Cursor model.
# Skills: Cursor already loads ~/.claude/skills. Per-skill links into
# ~/.cursor/skills would duplicate every skill in the picker, so only fall
# back to that when claude is not selected.

step "3b/5 Cursor (~/.cursor)"

if agent_enabled cursor; then
  run mkdir -p "$CURSOR_DIR"
  if component_enabled subagents; then
    link_dir "$CC_DIR/agents" "$CURSOR_DIR/agents"
  else
    info "cursor subagents: skipped (not in --components)"
  fi
  if component_enabled skills && ! agent_enabled claude; then
    link_skills_into "$CURSOR_DIR/skills" "cursor"
  elif component_enabled skills; then
    info "cursor skills: via ~/.claude/skills compat (skip duplicate links)"
  else
    info "cursor skills: skipped (not in --components)"
  fi
else
  info "skipped (not in --agents)"
fi

# --- 3c. pi ---------------------------------------------------------------------
# pi는 ~/.claude/CLAUDE.md 와 rules/ 를 읽지 않는다. 전역 지침을 합쳐 APPEND_SYSTEM.md 를 만든다.
# 여러 파일을 합친 생성 파일이라 링크하지 않는다. sync 때마다 다시 만든다.
# 스킬은 pi가 ~/.agents/skills 에서 읽는다 (agents 행). 계획 규칙 전문만 $PI_DIR/skills/planning 에 만든다.

step "3c/5 pi ($PI_DIR)"

if ! agent_enabled pi; then
  info "skipped (not in --agents)"
elif [ ! -d "$PI_DIR" ]; then
  info "skipped ($PI_DIR 없음 — pi 미설치)"
else
  if component_enabled instructions; then
    pi_args=(); [ "$DRY" = 1 ] && pi_args+=(--dry-run); [ "$FORCE" = 1 ] && pi_args+=(--force)
    note_created "$PI_DIR/skills/planning"
    CC_DIR="$CC_DIR" PI_CODING_AGENT_DIR="$PI_DIR" bash "$CC_DIR/scripts/build-pi-system.sh" ${pi_args[@]+"${pi_args[@]}"} \
      || warn "pi APPEND_SYSTEM.md·planning 스킬 생성 실패 (see above)"
  else
    info "pi instructions: skipped (not in --components)"
  fi
  # 기기에 있던 파일은 <이름>.pre-agent-skills-<시각> 으로 옮긴다(자리는 backup_path). 패키지는 pi가 다음 시작 때 설치한다.
  if component_enabled pi-config; then
    for p in $PI_LINKS; do
      link_dir "$CC_DIR/pi/$p" "$PI_DIR/$p" || warn "pi: $p 링크 실패"
    done
    ps_args=(); [ "$DRY" = 1 ] && ps_args+=(--dry-run)
    # 합치기 전 기기 설정을 한 번만 남긴다. uninstall.sh --restore 가 되돌린다. 없던 파일이면 없었다는 표시를 남긴다.
    if [ "$DRY" != 1 ] && [ ! -e "$PI_DIR/settings.json.pre-dotagents" ] && [ ! -e "$PI_DIR/settings.json.pre-dotagents.absent" ]; then
      if [ -f "$PI_DIR/settings.json" ]; then cp -p "$PI_DIR/settings.json" "$PI_DIR/settings.json.pre-dotagents"
      else : > "$PI_DIR/settings.json.pre-dotagents.absent"; fi
    fi
    python3 "$CC_DIR/scripts/pi-settings-sync.py" --source "$CC_DIR/pi/settings.json" --target "$PI_DIR/settings.json" ${ps_args[@]+"${ps_args[@]}"} \
      || warn "pi: settings.json 합치기 실패 (see above)"
    # mermaid-view 는 npm 패키지를 쓴다. package-lock.json 이 바뀌었을 때만 다시 받는다. 없으면 그래프 그림만 안 뜬다.
    mv_dir="$CC_DIR/pi/extensions/mermaid-view"
    mv_lock=$(cksum < "$mv_dir/package-lock.json" | cut -d' ' -f1)
    if [ "$(cat "$mv_dir/node_modules/.dotagents-lock" 2>/dev/null)" != "$mv_lock" ]; then
      if command -v npm >/dev/null 2>&1; then
        { run npm ci --prefix "$mv_dir" --omit=dev --no-audit --no-fund --silent \
            && { [ "$DRY" = 1 ] || echo "$mv_lock" > "$mv_dir/node_modules/.dotagents-lock"; }; } \
          || warn "pi: mermaid-view 패키지 설치 실패 — 그래프 그림이 뜨지 않는다"
      else
        warn "pi: npm 없음 — mermaid-view 그래프 그림이 뜨지 않는다"
      fi
    fi
  else
    info "pi config: skipped (not in --components)"
  fi
fi

# --- 4. per-skill agents (AGENT_ROWS) ------------------------------------------

step "4/5  per-skill agents"

# Hook dirs (e.g. Codex) are linked so they stay in sync with this repo. No
# ~/.codex/hooks.json is shipped — Codex has no active hook registrations.
while IFS='|' read -r name skills_root hooks_root; do
  [ -n "$name" ] || continue
  if ! row_enabled "$name"; then
    info "$name: skipped (not in --agents)"
    continue
  fi
  if component_enabled skills; then
    link_skills_into "$skills_root" "$name"
  else
    info "$name skills: skipped (not in --components)"
  fi
  if [ -n "$hooks_root" ]; then
    if component_enabled hooks; then
      link_dir "$CC_DIR/hooks" "$hooks_root"
    else
      info "$name hooks: skipped (not in --components)"
    fi
  fi
done <<EOF
$AGENT_ROWS
EOF

# Codex 는 @불러오기가 없다. 전역 지침 파일을 통째로 건다.
# 본문이 가리키는 ~/.claude/rules/ 는 claude instructions 설치가 만든다.
if agent_enabled codex && component_enabled instructions; then
  link_dir "$CC_DIR/global/AGENTS.md" "$CODEX_DIR/AGENTS.md"
fi

# --- 4a. Capy 개인 드라이브 ------------------------------------------------------

if agent_enabled capy; then
  step "4a/5 Capy 개인 드라이브"
  capy_args=(); [ "$DRY" = 1 ] && capy_args+=(--dry-run); [ "$FORCE" = 1 ] && capy_args+=(--force)
  python3 "$CC_DIR/scripts/capy-sync.py" sync --components "$COMPONENTS" ${capy_args[@]+"${capy_args[@]}"} \
    || warn "capy: 동기화 실패 (see above)"
fi

# --- 4b. 명령 (~/.local/bin) ----------------------------------------------------
# delegate·queue 스킬과 다른 기기의 term run --on 이 term 을 이름만으로 부른다.

step "4b/5 commands (~/.local/bin)"
if component_enabled bin; then
  for p in $BIN_LINKS; do
    link_dir "$CC_DIR/$p" "$HOME/.local/bin/$(basename "$p")" || warn "bin: $p 링크 실패"
  done
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) info "bin: 이 셸의 PATH 에 $HOME/.local/bin 이 없다 — 로그인 셸 설정(~/.profile 등)에 더한다" ;;
  esac
else
  info "skipped (not in --components)"
fi

# --- 4c. q2d 데몬 ----------------------------------------------------------------
# q2 앱은 로컬 q2d 소켓에 붙는다. 데몬이 없으면 「로컬」 점이 빨갛고 목록이 빈다.

step "4c/5 q2d 데몬 (tools/q2/install.sh)"
if ! component_enabled q2; then
  info "skipped (not in --components)"
elif ! command -v node >/dev/null 2>&1; then
  warn "q2d: node 가 PATH 에 없다 — 건너뜀"
else
  # 넘겨받기: 데몬이 이 저장소 코드로 도니, q tick 을 부르는 명령도 같은 코드여야 한다. 다른 곳을 가리키던 링크는 백업하고 바꾼다.
  for p in tools/q/q tools/q2/q2 tools/q2/q2d; do
    FORCE=1 link_dir "$CC_DIR/$p" "$HOME/.local/bin/$(basename "$p")" || warn "q2d: $p 링크 실패"
  done
  run sh "$CC_DIR/tools/q2/install.sh" || warn "q2d 등록 실패 (see above)"
fi

# --- optional: lazygit ---------------------------------------------------------

if component_enabled lazygit; then
  step "opt  lazygit + delta + difftastic (tools/lazygit)"
  lg_args=(); [ "$DRY" = 1 ] && lg_args+=(--dry-run)
  bash "$CC_DIR/tools/lazygit/install.sh" ${lg_args[@]+"${lg_args[@]}"} || fail "lazygit install failed (see above)"
fi

# --- optional: rex -------------------------------------------------------------

if component_enabled rex; then
  step "opt  Rex 설정 + rexboard (tools/rex)"
  rex_args=(); [ "$DRY" = 1 ] && rex_args+=(--dry-run)
  bash "$CC_DIR/tools/rex/install.sh" ${rex_args[@]+"${rex_args[@]}"} || fail "rex install failed (see above)"
fi

# --- optional: shell -----------------------------------------------------------

if component_enabled shell; then
  step "opt  zsh 설정 + starship (tools/shell)"
  sh_args=(); [ "$DRY" = 1 ] && sh_args+=(--dry-run)
  bash "$CC_DIR/tools/shell/install.sh" ${sh_args[@]+"${sh_args[@]}"} || fail "shell install failed (see above)"
fi

# --- done ---------------------------------------------------------------------

echo ""
bold "✓ dotagents $MODE complete"
if [ "$PRESERVED" -gt 0 ]; then
  warn "기기에 있던 것 ${PRESERVED}개를 남기고 건너뛰었다. 바꾸려면 --force (백업한 뒤 바꾼다)"
fi
echo ""
echo "  source:  $CC_DIR/skills"
echo "  agents:  $AGENTS"
echo "  components: $COMPONENTS"
echo ""
echo "  targets:"
agent_enabled claude && \
  echo "    Claude   ~/.claude (selected components)"
if agent_enabled cursor; then
  component_enabled subagents && \
    echo "    Cursor   ~/.cursor/agents → $CC_DIR/agents"
  if component_enabled skills && ! agent_enabled claude; then
    echo "    Cursor   ~/.cursor/skills/<name>"
  fi
fi
if agent_enabled pi && [ -d "$PI_DIR" ]; then
  component_enabled instructions && echo "    pi       $PI_DIR/{APPEND_SYSTEM.md,skills/planning} (생성 파일)"
  component_enabled pi-config && echo "    pi       $PI_DIR/{$(echo $PI_LINKS | tr ' ' ',')} → $CC_DIR/pi, settings.json ← 공통값 합침"
fi
if component_enabled skills; then
  while IFS='|' read -r name skills_root hooks_root; do
    [ -n "$name" ] && row_enabled "$name" && \
      printf '    %-8s %s/<name>\n' "$name" "$skills_root"
  done <<EOF
$AGENT_ROWS
EOF
fi
echo ""
echo "  sync:    bash $CC_DIR/install.sh sync   (재실행 = 동기화)"
echo "  doctor:  bash $CC_DIR/install.sh --doctor"
echo "  subset:  bash install.sh --agents claude,grok"
echo ""
if [ "$DRY" = 1 ]; then
  bold "  (dry-run — nothing was actually changed)"
fi
