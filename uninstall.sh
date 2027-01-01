#!/usr/bin/env bash
# dotagents uninstaller — install.sh가 건 것을 걷어낸다.
#
# 지우는 것은 이 레포($CC_DIR)를 가리키는 심링크뿐이다. 실제 폴더와 파일은 지우지 않는다.
# 레포 자체, backup/, brew로 깐 바이너리는 남긴다.
#
# 기본으로 걷어내는 것:
#   Claude Code  ~/.claude/{skills,agents,hooks,commands} 링크
#                ~/.claude/rules·dotagents-global.md 링크와 CLAUDE.md의 @dotagents-global.md 줄
#   Cursor       ~/.cursor/agents 링크, ~/.cursor/skills/<name> 링크
#   Grok·Gemini·Codex·shared   <skills root>/<name> 링크, ~/.codex/hooks·AGENTS.md 링크
#   pi           ~/.pi/agent/{APPEND_SYSTEM.md,skills/planning/SKILL.md} — dotagents 생성 표시가 있을 때만 지운다
#                ~/.pi/agent/{themes,zentui.json,extensions/{eko24ive-pi-ask.json,linked-images.ts,quote-copy.ts,compact-paste.ts,auto-compact.ts,provider-limits.ts,cc-transcript.ts,task-title.ts,model-fallback},bin/pi-role,auto-compact.json} 링크 (pi-config)
#   명령         ~/.local/bin/{dotagents,term,q2,q2d} 링크 (bin)
#   셸           ~/.zshrc·~/.bashrc 의 「# dotagents update-check」 줄
#
# 고를 때만 걷어내는 것 (--components 에 적는다):
#   lazygit      lazygit 설정 링크와 ~/.gitconfig의 delta include 제거
#   rex          ~/.config/rex/{init.lua,rexboard.lua} 링크 제거, .bak 되돌림
#   shell        ~/.zshrc 의 「# dotagents shell」 줄과 starship.toml 링크 제거, .pre-dotagents 되돌림
#
# 되돌리지 않는 것:
#   settings.json 훅과 상태줄은 손으로 등록한 것이다. 훅 링크를 걷어내면 직접 지운다
#
# Usage:
#   bash uninstall.sh --dry-run                 # 무엇을 지울지만 본다. 먼저 돌린다
#   bash uninstall.sh                           # 링크를 걷어낸다
#   bash uninstall.sh --agents codex,grok       # 일부 에이전트만
#   bash uninstall.sh --components skills,hooks # 일부 구성 요소만
#   bash uninstall.sh --restore                 # 설치 때 밀려난 .pre-agent-skills-* 백업을 되돌린다
#
# Env overrides (install.sh와 같다):
#   CC_DIR      dotagents 클론   (default: ~/dotagents)
#   TARGET      Claude config   (default: ~/.claude)
#   CURSOR_DIR  Cursor config   (default: ~/.cursor)
#   PI_CODING_AGENT_DIR  pi config  (default: ~/.pi/agent)

set -euo pipefail

CC_DIR="${CC_DIR:-$HOME/dotagents}"
TARGET="${TARGET:-$HOME/.claude}"
CURSOR_DIR="${CURSOR_DIR:-$HOME/.cursor}"
CODEX_DIR="$HOME/.codex"
PI_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
# scripts/build-pi-system.sh 의 MARKER 와 같은 줄이다.
# install.sh 의 PI_LINKS 와 같은 목록이다.
# install.sh 의 BIN_LINKS 와 같은 목록이다.
BIN_LINKS="tools/dotagents/dotagents tools/term/term tools/q2/q2 tools/q2/q2d"
PI_LINKS="themes zentui.json extensions/eko24ive-pi-ask.json extensions/linked-images.ts extensions/mermaid-view extensions/rich-answer extensions/quote-copy.ts extensions/compact-paste.ts extensions/auto-compact.ts extensions/provider-limits.ts extensions/cc-transcript.ts extensions/task-title.ts extensions/work-hint.ts extensions/work-side.ts extensions/plan-graph.ts extensions/agent-status.ts extensions/pi-sessions.ts extensions/model-fallback extensions/background extensions/slack-guard extensions/heavy-slot extensions/lean-start.ts extensions/doze.ts extensions/secret-input.ts bin/pi-role auto-compact.json"
PI_MARKER="<!-- dotagents 생성 파일: scripts/build-pi-system.sh 가 만든다. 직접 고치지 않는다. -->"

# install.sh의 AGENT_ROWS와 같은 표다. 에이전트를 더하면 두 곳에 같이 적는다.
AGENT_ROWS="grok|$HOME/.grok/skills|
gemini|$HOME/.gemini/skills|
codex|$HOME/.codex/skills|$HOME/.codex/hooks
agents|$HOME/.agents/skills|"

DRY=0
RESTORE=0
COMPONENTS="skills,subagents,hooks,commands,instructions,pi-config,bin,q2"
AGENTS="claude,cursor,grok,gemini,codex,agents,pi,capy"

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --restore) RESTORE=1 ;;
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
      sed -n '2,34p' "$0"
      exit 0
      ;;
    *)
      echo "unknown arg: $1" >&2
      exit 2
      ;;
  esac
  shift
done

bold()   { printf '\033[1m%s\033[0m\n' "$*"; }
ok()     { printf '  \033[32m✓\033[0m %s\n' "$*"; }
info()   { printf '  \033[36m→\033[0m %s\n' "$*"; }
warn()   { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
step()   { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

run() {
  if [ "$DRY" = 1 ]; then
    echo "  [dry-run] $*"
  else
    "$@"
  fi
}

agent_enabled()     { case ",$AGENTS,"     in *",$1,"*) return 0 ;; *) return 1 ;; esac; }
component_enabled() { case ",$COMPONENTS," in *",$1,"*) return 0 ;; *) return 1 ;; esac; }

REMOVED=0
VERB="지움"; [ "$DRY" = 1 ] && VERB="지울 것"

# 이 레포를 가리키는 심링크일 때만 지운다. 그 밖의 것은 건드리지 않는다.
unlink_if_ours() {
  local dst="$1" current
  if [ ! -L "$dst" ]; then
    [ -e "$dst" ] && info "$dst 는 링크가 아니다 — 남긴다"
    return 0
  fi
  current="$(readlink "$dst")"
  case "$current" in
    "$CC_DIR"|"$CC_DIR"/*)
      run rm "$dst"
      REMOVED=$((REMOVED + 1))
      ok "$VERB: $dst (→ $current)"
      restore_backup "$dst"
      ;;
    *) info "$dst 는 다른 곳을 가리킨다 — 남긴다 (→ $current)" ;;
  esac
}

# install.sh가 밀어낸 가장 최근 백업을 알린다. --restore면 제자리로 옮긴다.
restore_backup() {
  local dst="$1" newest=""
  local b
  # skills/·extensions/ 의 백업은 옆 폴더 <폴더>-backup/ 에 있다. 예전 설치는 바로 옆에 남겼다.
  for b in "$dst".pre-agent-skills-* "$(dirname "$dst")-backup/$(basename "$dst")".pre-agent-skills-*; do
    [ -e "$b" ] || [ -L "$b" ] || continue
    newest="$b"
  done
  [ -n "$newest" ] || return 0
  if [ "$RESTORE" = 1 ]; then
    run mv "$newest" "$dst"
    ok "되돌림 $newest → $dst"
  else
    info "설치 전 백업이 있다: $newest (--restore로 되돌린다)"
  fi
}

# 스킬 루트 안에서 이 레포의 skills/를 가리키는 링크를 모두 지운다. 끊긴 링크도 지운다.
unlink_skills_in() {
  local root="$1" label="$2" n=0 entry current
  if [ -z "$root" ] || [ ! -d "$root" ]; then
    info "$label: 스킬 폴더 없음 — 건너뜀"
    return 0
  fi
  for entry in "$root"/*; do
    [ -L "$entry" ] || continue
    current="$(readlink "$entry")"
    case "$current" in
      "$CC_DIR"/skills/*)
        run rm "$entry"
        n=$((n + 1))
        restore_backup "$entry"
        ;;
    esac
  done
  REMOVED=$((REMOVED + n))
  ok "$label: $root 의 링크 ${n}개 — $VERB"
}

bold "dotagents uninstall"
info "repo:       $CC_DIR"
info "agents:     $AGENTS"
info "components: $COMPONENTS"
[ "$DRY" = 1 ] && info "dry-run — 아무것도 바꾸지 않는다"

# --- 1. Claude Code -----------------------------------------------------------

step "1/4  Claude Code ($TARGET)"

if agent_enabled claude; then
  # 예전 설치는 폴더째 링크, 지금 설치는 스킬마다 링크다. 둘 다 이 레포를 가리킬 때만 지운다.
  if component_enabled skills; then
    if [ -L "$TARGET/skills" ]; then unlink_if_ours "$TARGET/skills"
    else unlink_skills_in "$TARGET/skills" "claude"; fi
  fi
  component_enabled subagents && unlink_if_ours "$TARGET/agents"
  component_enabled commands  && unlink_if_ours "$TARGET/commands"
  if component_enabled hooks; then
    unlink_if_ours "$TARGET/hooks"
    if grep -q 'hooks/\|statusline' "$TARGET/settings.json" 2>/dev/null; then
      warn "$TARGET/settings.json 이 훅·상태줄 스크립트를 부른다 — 그 줄을 직접 지운다"
    fi
  fi
  if component_enabled instructions; then
    unlink_if_ours "$TARGET/rules"
    unlink_if_ours "$TARGET/dotagents-global.md"
    if grep -qx '@dotagents-global.md' "$TARGET/CLAUDE.md" 2>/dev/null; then
      if [ "$DRY" = 1 ]; then
        echo "  [dry-run] $TARGET/CLAUDE.md 에서 @dotagents-global.md 줄을 뺀다"
      else
        tmp="$(mktemp)"
        grep -vx '@dotagents-global.md' "$TARGET/CLAUDE.md" > "$tmp" || true
        cat "$tmp" > "$TARGET/CLAUDE.md"
        rm -f "$tmp"
      fi
      ok "$TARGET/CLAUDE.md 에서 @dotagents-global.md 줄을 뺐다"
    fi
  fi
else
  info "skipped (not in --agents)"
fi

# --- 2. Cursor ----------------------------------------------------------------

step "2/4  Cursor ($CURSOR_DIR)"

if agent_enabled cursor; then
  component_enabled subagents && unlink_if_ours "$CURSOR_DIR/agents"
  component_enabled skills    && unlink_skills_in "$CURSOR_DIR/skills" "cursor"
else
  info "skipped (not in --agents)"
fi

# --- 3. per-skill agents -------------------------------------------------------

step "3/4  per-skill agents"

while IFS='|' read -r name skills_root hooks_root; do
  [ -n "$name" ] || continue
  if ! agent_enabled "$name"; then
    info "$name: skipped (not in --agents)"
    continue
  fi
  component_enabled skills && unlink_skills_in "$skills_root" "$name"
  if [ -n "$hooks_root" ] && component_enabled hooks; then
    unlink_if_ours "$hooks_root"
  fi
done <<EOF
$AGENT_ROWS
EOF

if agent_enabled codex && component_enabled instructions; then
  unlink_if_ours "$CODEX_DIR/AGENTS.md"
fi

if agent_enabled capy; then
  capy_args=(); [ "$DRY" = 1 ] && capy_args+=(--dry-run)
  python3 "$CC_DIR/scripts/capy-sync.py" remove --components "$COMPONENTS" ${capy_args[@]+"${capy_args[@]}"}
fi

# pi 지침은 링크가 아니라 생성 파일이다. 생성 표시로 우리 파일인지 가린다.
if agent_enabled pi && component_enabled instructions; then
  pi_md="$PI_DIR/APPEND_SYSTEM.md"
  if [ ! -e "$pi_md" ]; then
    :
  elif [ "$(head -n 1 "$pi_md")" = "$PI_MARKER" ]; then
    run rm "$pi_md"
    REMOVED=$((REMOVED + 1))
    ok "$VERB: $pi_md (생성 파일)"
    restore_backup "$pi_md"
  else
    info "$pi_md 는 직접 만든 파일이다 — 남긴다"
  fi
  pi_skill="$PI_DIR/skills/planning/SKILL.md"
  if [ ! -e "$pi_skill" ]; then
    :
  elif grep -qxF -- "$PI_MARKER" "$pi_skill"; then
    run rm "$pi_skill"
    REMOVED=$((REMOVED + 1))
    ok "$VERB: $pi_skill (생성 파일)"
    restore_backup "$pi_skill"
    [ "$DRY" = 1 ] || rmdir "$(dirname "$pi_skill")" 2>/dev/null || true
  else
    info "$pi_skill 는 직접 만든 파일이다 — 남긴다"
  fi
fi

# 셸 시작 때 새 버전을 알리던 줄. dotagents install 이 표시를 붙여 넣었다.
for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
  [ -f "$rc" ] && grep -q '# dotagents update-check' "$rc" || continue
  if [ "$DRY" = 1 ]; then
    echo "  [dry-run] $rc 에서 update-check 줄 제거"
  else
    grep -v '# dotagents update-check' "$rc" > "$rc.dotagents-tmp" && mv "$rc.dotagents-tmp" "$rc"
    REMOVED=$((REMOVED + 1))
    ok "$VERB: $rc 의 update-check 줄"
  fi
done

# pi 설정 링크. 지운 뒤 pi는 기본 설정으로 돌아간다. --restore 면 설치 전 파일을 되돌린다.
if agent_enabled pi && component_enabled pi-config; then
  for p in $PI_LINKS; do
    unlink_if_ours "$PI_DIR/$p"
  done
  # settings.json 은 합친 파일이다. --restore 면 설치 전 사본으로 되돌린다.
  if [ -e "$PI_DIR/settings.json.pre-dotagents" ]; then
    if [ "$RESTORE" = 1 ]; then
      run mv "$PI_DIR/settings.json.pre-dotagents" "$PI_DIR/settings.json"
      ok "되돌림 $PI_DIR/settings.json (설치 전 사본)"
    else
      info "설치 전 settings.json 사본이 있다: $PI_DIR/settings.json.pre-dotagents (--restore로 되돌린다)"
    fi
  elif [ -e "$PI_DIR/settings.json.pre-dotagents.absent" ] && [ "$RESTORE" = 1 ]; then
    run rm -f "$PI_DIR/settings.json" "$PI_DIR/settings.json.pre-dotagents.absent"
    ok "지움 $PI_DIR/settings.json (설치 전에는 없었다)"
  fi
fi

# install.sh 가 ~/.local/bin 에 건 명령 링크.
if component_enabled bin; then
  for p in $BIN_LINKS; do
    unlink_if_ours "$HOME/.local/bin/$(basename "$p")"
  done
fi

# install.sh 가 등록한 q2d 사용자 서비스. ~/.q2 의 기기 목록·기록은 남긴다.
if component_enabled q2; then
  case "$(uname)" in
    Darwin)
      plist="$HOME/Library/LaunchAgents/com.dotagents.q2d.plist"
      if [ -f "$plist" ]; then
        run launchctl bootout "gui/$(id -u)/com.dotagents.q2d" 2>/dev/null || true
        run rm "$plist"
        ok "$VERB: $plist (q2d 서비스)"
      fi ;;
    Linux)
      unit="$HOME/.config/systemd/user/q2d.service"
      if [ -f "$unit" ]; then
        run systemctl --user disable --now q2d.service 2>/dev/null || true
        run rm "$unit"
        ok "$VERB: $unit (q2d 서비스)"
      fi ;;
  esac
fi

# --- 4. lazygit (opt-in) ----------------------------------------------------------

step "4/4  lazygit"

if ! component_enabled lazygit; then
  info "skipped (--components 에 lazygit 없음)"
else
  LG_HERE="$CC_DIR/tools/lazygit"
  cfg_dir="$(lazygit --print-config-dir 2>/dev/null || echo "$HOME/.config/lazygit")"
  if [ "$(readlink "$cfg_dir/config.yml" 2>/dev/null || true)" = "$LG_HERE/config.yml" ]; then
    run rm "$cfg_dir/config.yml"
    ok "지움 $cfg_dir/config.yml"
    if [ -e "$cfg_dir/config.yml.bak" ]; then
      run mv "$cfg_dir/config.yml.bak" "$cfg_dir/config.yml"
      ok "되돌림 $cfg_dir/config.yml.bak"
    fi
  else
    info "$cfg_dir/config.yml 은 이 레포 링크가 아니다 — 남긴다"
  fi
  if git config --global --get-all include.path 2>/dev/null | grep -qx "$LG_HERE/delta.gitconfig"; then
    run git config --global --fixed-value --unset-all include.path "$LG_HERE/delta.gitconfig"
    ok "~/.gitconfig 에서 delta include 를 뺐다"
  fi
  info "lazygit·delta·difftastic 바이너리와 ~/.config/delta/themes.gitconfig 는 남겼다"
fi

# --- 5. rex (opt-in) --------------------------------------------------------------

step "opt  rex"

if ! component_enabled rex; then
  info "skipped (--components 에 rex 없음)"
else
  REX_HERE="$CC_DIR/tools/rex"
  rex_cfg="${XDG_CONFIG_HOME:-$HOME/.config}/rex"
  for f in init.lua rexboard.lua; do
    if [ "$(readlink "$rex_cfg/$f" 2>/dev/null || true)" = "$REX_HERE/$f" ]; then
      run rm "$rex_cfg/$f"
      ok "지움 $rex_cfg/$f"
      if [ -e "$rex_cfg/$f.bak" ]; then
        run mv "$rex_cfg/$f.bak" "$rex_cfg/$f"
        ok "되돌림 $rex_cfg/$f.bak"
      fi
    else
      info "$rex_cfg/$f 은 이 레포 링크가 아니다 — 남긴다"
    fi
  done
  info "rexboard 바이너리는 남겼다. Rex 에 반영하려면 rex config reload"
fi

# --- 6. shell (opt-in) ------------------------------------------------------------

step "opt  shell"

if ! component_enabled shell; then
  info "skipped (--components 에 shell 없음)"
else
  star="${XDG_CONFIG_HOME:-$HOME/.config}/starship.toml"
  if [ "$(readlink "$star" 2>/dev/null || true)" = "$CC_DIR/tools/shell/starship.toml" ]; then
    run rm "$star"
    ok "지움 $star"
    if [ -e "$star.pre-dotagents" ] || [ -L "$star.pre-dotagents" ]; then
      run mv "$star.pre-dotagents" "$star"
      ok "되돌림 $star.pre-dotagents"
    fi
  else
    info "$star 은 이 레포 링크가 아니다 — 남긴다"
  fi
  rc="$HOME/.zshrc"
  if [ -f "$rc" ] && grep -q '# dotagents shell$' "$rc"; then
    if [ "$DRY" = 1 ]; then
      echo "  [dry-run] $rc 에서 dotagents shell 줄 제거"
    else
      grep -v '# dotagents shell$' "$rc" > "$rc.dotagents-tmp" || true
      cat "$rc.dotagents-tmp" > "$rc"
      rm "$rc.dotagents-tmp"
      ok "$rc 에서 dotagents shell 줄을 뺐다"
      if [ ! -s "$rc" ] && { [ -e "$rc.pre-dotagents" ] || [ -L "$rc.pre-dotagents" ]; }; then
        mv "$rc.pre-dotagents" "$rc"
        ok "되돌림 $rc.pre-dotagents"
      fi
    fi
  fi
fi

# --- 설치가 만든 것 ------------------------------------------------------------
# dotagents 명령이 남긴 선택·기록 파일, 그리고 설치가 새로 만든 빈 폴더. 비어 있을 때만 지운다.
if [ "$RESTORE" = 1 ]; then
  for f in "${XDG_CONFIG_HOME:-$HOME/.config}/dotagents/install.json" "${XDG_CACHE_HOME:-$HOME/.cache}/dotagents/install.log" "${XDG_CACHE_HOME:-$HOME/.cache}/dotagents/check.json"; do
    [ -e "$f" ] && { run rm -f "$f"; ok "$VERB: $f"; }
  done
  CREATED="$CC_DIR/.install-state/created-dirs"
  if [ -f "$CREATED" ]; then
    awk '{ print length($0) "\t" $0 }' "$CREATED" | sort -rn | cut -f2- | uniq | while IFS= read -r d; do
      [ -d "$d" ] && [ -z "$(ls -A "$d" 2>/dev/null)" ] && { run rmdir "$d"; ok "$VERB: 빈 폴더 $d"; }
    done
    [ "$DRY" = 1 ] || rm -f "$CREATED"
  fi
fi

# --- done ---------------------------------------------------------------------

echo ""
if [ "$DRY" = 1 ]; then
  bold "✓ dry-run 끝 — 지울 링크 ${REMOVED}개. 바뀐 것은 없다"
else
  bold "✓ dotagents uninstall 끝 — 링크 ${REMOVED}개를 걷어냈다"
fi
echo ""
if [ "$RESTORE" = 1 ]; then echo "  남긴 것:  $CC_DIR (레포)"; else echo "  남긴 것:  $CC_DIR (레포), 백업(.pre-agent-skills-*, settings.json.pre-dotagents) — --restore 로 되돌린다"; fi
echo "  다시 설치: bash $CC_DIR/install.sh"
echo "  레포까지 지우려면 직접: rm -rf $CC_DIR"
echo ""
