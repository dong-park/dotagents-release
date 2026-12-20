#!/bin/sh
# 한 줄 설치: curl -fsSL https://raw.githubusercontent.com/dong-park/dotagents-release/main/bootstrap.sh | sh
# 저장소를 받아 가장 새 버전 태그(vX.Y.Z)로 맞추고 고르는 화면을 띄운다. 터미널이 없으면 기본값으로 설치한다.
# DOTAGENTS_DIR 로 자리를, DOTAGENTS_REPO 로 받을 곳을, DOTAGENTS_REF 로 태그·브랜치를 바꾼다. 나머지 인자는 dotagents install 에 넘긴다.
set -eu

REPO="${DOTAGENTS_REPO:-https://github.com/dong-park/dotagents-release.git}"
DIR="${DOTAGENTS_DIR:-$HOME/dotagents}"

say()  { printf '  \033[36m▸\033[0m %s\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

command -v git >/dev/null 2>&1 || die "git 이 없다. 먼저 git 을 깐다"
node="$(command -v node 2>/dev/null || true)"
if [ -z "$node" ]; then
  for candidate in $(ls -d "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node 2>/dev/null | sort -V -r) /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    [ -x "$candidate" ] && node="$candidate" && break
  done
fi
[ -n "$node" ] || die "node 가 없다. Node.js 22 이상을 깐 뒤 다시 돌린다"
major="$("$node" -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 18 ] || die "node $major 는 너무 낮다. 22 이상을 쓴다"

if [ -d "$DIR/.git" ]; then
  origin="$(git -C "$DIR" remote get-url origin 2>/dev/null || true)"
  [ "${origin%.git}" = "${REPO%.git}" ] || die "$DIR 의 origin 이 $REPO 가 아니다. 건드리지 않는다. DOTAGENTS_DIR 로 다른 자리를 고른다"
  [ -z "$(git -C "$DIR" status --porcelain)" ] || die "$DIR 에 커밋하지 않은 바뀜이 있다. 건드리지 않는다"
  say "있던 저장소를 확인: $DIR"
  git -C "$DIR" fetch --quiet --tags origin || die "git fetch 실패"
else
  [ -e "$DIR" ] && die "$DIR 이 이미 있는데 git 저장소가 아니다. DOTAGENTS_DIR 로 다른 자리를 고른다"
  say "받는 중: $REPO → $DIR"
  git clone --quiet "$REPO" "$DIR"
fi

# 받을 자리: DOTAGENTS_REF 가 있으면 그것, 없으면 가장 새 vX.Y.Z 태그. 태그가 없으면 기본 브랜치 그대로.
ref="${DOTAGENTS_REF:-$(git -C "$DIR" tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)}"
if [ -n "$ref" ]; then
  say "$ref 로 맞춘다"
  git -C "$DIR" -c advice.detachedHead=false checkout --quiet "$ref" || die "$ref 가 저장소에 없다"
  if git -C "$DIR" symbolic-ref -q HEAD >/dev/null; then git -C "$DIR" pull --ff-only --quiet || die "git pull 실패"; fi
elif git -C "$DIR" symbolic-ref -q HEAD >/dev/null; then
  git -C "$DIR" pull --ff-only --quiet || die "git pull 실패"
fi

# curl | sh 로 돌면 표준 입력이 파이프라 키를 못 받는다. 터미널을 직접 연다.
if [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
  exec "$node" "$DIR/tools/dotagents/dotagents.mjs" install "$@" </dev/tty
fi
exec "$node" "$DIR/tools/dotagents/dotagents.mjs" install --yes "$@"
