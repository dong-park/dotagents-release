#!/bin/sh
# 태그 vX.Y.Z 의 트리를 공개 저장소(dotagents-release)에 커밋 하나로 올리고, 그 커밋을 release.json 에 적어 npm 패키지를 낸다.
# 런처(npm/bin/dotagents.mjs)는 release.json 의 커밋·트리와 받은 파일이 같을 때만 돈다.
#   scripts/release.sh v0.1.1
# RELEASE_PUSH_URL: 밀 곳(토큰을 담아도 된다). 없으면 RELEASE_URL.
# RELEASE_URL: release.json 에 적는 공개 주소.
# DRY_RUN=1: 밀지도 내지도 않고, 만든 커밋과 패키지 폴더만 알린다.
# OUT: 패키지를 만들 폴더. 없으면 임시 폴더.
set -eu
tag="${1:?태그를 준다. 예: v0.1.1}"
ver="${tag#v}"
url="${RELEASE_URL:-https://github.com/dong-park/dotagents-release.git}"
push="${RELEASE_PUSH_URL:-$url}"
root="$(git rev-parse --show-toplevel)"
cd "$root"

echo "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "release: 태그 $tag 가 vX.Y.Z 꼴이 아니다" >&2; exit 1; }
pkgver="$(git show "$tag:npm/package.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).version))')"
[ "$ver" = "$pkgver" ] || { echo "release: 태그 $tag 와 npm/package.json 의 $pkgver 가 다르다" >&2; exit 1; }
tree="$(git rev-parse "$tag^{tree}")"

git fetch -q "$push" "+refs/heads/main:refs/release/main" "+refs/tags/*:refs/release/tags/*"
if git rev-parse -q --verify "refs/release/tags/$tag" >/dev/null; then
  # 다시 돌릴 때: 이미 올린 태그는 트리가 같을 때만 다시 쓴다(npm 만 실패한 경우).
  commit="$(git rev-parse "refs/release/tags/$tag^{commit}")"
  [ "$(git rev-parse "$commit^{tree}")" = "$tree" ] || { echo "release: 공개 저장소의 $tag 가 다른 트리다. 멈춘다" >&2; exit 1; }
  echo "release: 공개 저장소에 $tag 가 이미 있다 ($commit). 그 커밋을 쓴다"
else
  parent="$(git rev-parse refs/release/main)"
  commit="$(GIT_AUTHOR_NAME=dong-park GIT_AUTHOR_EMAIL=39932335+dong-park@users.noreply.github.com \
    GIT_COMMITTER_NAME=dong-park GIT_COMMITTER_EMAIL=39932335+dong-park@users.noreply.github.com \
    git commit-tree "$tree" -p "$parent" -m "dotagents $tag")"
fi

out="${OUT:-$(mktemp -d)}"
mkdir -p "$out"
for f in bin lib package.json README.md LICENSE; do git archive "$tag" "npm/$f" | tar -x -C "$out" --strip-components=1; done
node -e 'const [o,v,t,c,tr,u]=process.argv.slice(1);require("fs").writeFileSync(o+"/release.json",JSON.stringify({name:"@dongpark/dotagents",version:v,tag:t,commit:c,tree:tr,repo:u},null,2)+"\n")' \
  "$out" "$ver" "$tag" "$commit" "$tree" "$url"
echo "release: $tag 커밋 $commit 트리 $tree"
echo "release: 패키지 $out"

if [ "${DRY_RUN:-}" = 1 ]; then echo "release: DRY_RUN 이라 밀지도 내지도 않는다"; exit 0; fi
git push -q "$push" "$commit:refs/heads/main" "$commit:refs/tags/$tag"
if npm view "@dongpark/dotagents@$ver" version >/dev/null 2>&1; then
  echo "release: npm 에 $ver 가 이미 있다. 내지 않는다"
else
  (cd "$out" && npm publish --access public)
fi
echo "release: 끝 $tag"
