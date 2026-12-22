#!/usr/bin/env node
// npx @dongpark/dotagents [명령]: 저장소를 ~/dotagents 에 받아 이 패키지가 검증한 커밋으로 맞추고, 그 안의 dotagents 를 돌린다.
// 검증한 커밋·트리는 패키지의 release.json 에 있다(빌드가 넣는다). 돌리기 전에 디스크의 파일로 트리 해시를 셈해 같을 때만 돌린다.
// 태그가 옮겨졌거나, 파일이 바뀌었거나, 더한 파일이 있으면 멈춘다. DOTAGENTS_REF 로 다른 ref 를 고를 수 없다.
// DOTAGENTS_DIR 로 자리를, DOTAGENTS_REPO 로 받을 곳을 바꾼다. 어느 쪽이든 같은 커밋·트리여야 돈다. 명령이 없으면 install 이다.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRelease, treeHash } from "../lib/verify.mjs";

const PKG = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const REL = readRelease(new URL("../release.json", import.meta.url));
const REPO = process.env.DOTAGENTS_REPO || "https://github.com/dong-park/dotagents-release.git";
const DIR = path.resolve(process.env.DOTAGENTS_DIR || path.join(os.homedir(), "dotagents"));
const say = (s) => console.log(`  \x1b[36m▸\x1b[0m ${s}`);
const die = (s) => { console.error(`  \x1b[31m✗\x1b[0m ${s}`); process.exit(1); };
// GIT_DIR·GIT_WORK_TREE 같은 값이 git 을 다른 저장소로 돌리지 못하게 뺀다. NODE_OPTIONS 로 다른 코드를 끼우지 못하게 뺀다.
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_") && k !== "NODE_OPTIONS"));
const git = (...a) => spawnSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...CLEAN, GIT_TERMINAL_PROMPT: "0" } });
const out = (...a) => (git(...a).stdout || "").trim();
const semver = (t) => (/^v(\d+)\.(\d+)\.(\d+)$/.exec(t || "") || []).slice(1).map(Number);
const newer = (a, b) => { const x = semver(a), y = semver(b); if (x.length < 3 || y.length < 3) return false; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
// 같은 저장소를 https·ssh 어느 꼴로 적어도 같게 본다. git@host:o/r, ssh://git@host/o/r, https://host/o/r(.git)
const repoKey = (u) => (u || "").trim().replace(/^git@([^:]+):/, "https://$1/").replace(/^ssh:\/\/git@/, "https://").replace(/\/$/, "").replace(/\.git$/, "").toLowerCase();
const sameRepo = (a, b) => !!a && repoKey(a) === repoKey(b);

const argv = process.argv.slice(2);
// 명령 없이 옵션만 주면 install 이다(npx @dongpark/dotagents --force).
const [cmd, ...rest] = !argv.length || (argv[0].startsWith("--") && argv[0] !== "--help" && argv[0] !== "--version") ? ["install", ...argv] : argv;
if (cmd === "--version" || cmd === "-v") { console.log(PKG.version); process.exit(0); }
if (!REL || REL.tag !== `v${PKG.version}`) die("이 패키지에 검증한 릴리스 기록(release.json)이 없거나 버전과 다르다. 빌드한 패키지만 쓴다");
if (process.env.DOTAGENTS_REF) die(`DOTAGENTS_REF 는 쓸 수 없다. 이 패키지는 검증한 ${REL.tag} (${REL.commit.slice(0, 12)}) 만 돌린다. 다른 버전은 npx @dongpark/dotagents@<버전> 이다`);
if ((cmd === "help" || cmd === "-h" || cmd === "--help") && !fs.existsSync(path.join(DIR, ".git"))) {
  console.log(`npx @dongpark/dotagents [install|check|doctor|help]

  저장소를 ${DIR} 에 받아 ${REL.tag} (${REL.commit.slice(0, 12)}) 로 맞추고, 파일이 그 커밋과 같을 때만 dotagents 를 돌린다.
  DOTAGENTS_DIR 로 자리를, DOTAGENTS_REPO 로 받을 곳을 바꾼다. 새 버전은 npx @dongpark/dotagents@latest 다.`);
  process.exit(0);
}
// update 는 받은 저장소를 다른 커밋으로 옮긴 뒤 그 파일을 돌린다. 검증한 커밋 밖이라 런처로는 하지 않는다.
if (cmd === "update") die(`npx 로는 update 하지 않는다. 이 패키지는 ${REL.tag} 만 돌린다. 새 버전은 npx @dongpark/dotagents@latest, 받은 저장소에서 직접 올리려면 ${DIR}/tools/dotagents/dotagents.mjs update`);
if (spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0) die("git 이 없다. 먼저 git 을 깐다");

if (fs.existsSync(path.join(DIR, ".git"))) {
  // 남의 저장소나 손댄 저장소는 건드리지 않는다.
  // remote get-url 은 url.<x>.insteadOf 로 바꾼 주소를 낸다. 적힌 값 그대로 읽는다.
  const origin = out("-C", DIR, "config", "--get", "remote.origin.url");
  if (!sameRepo(origin, REPO)) die(`${DIR} 의 origin 이 ${REPO} 가 아니다. 건드리지 않는다. DOTAGENTS_DIR 로 다른 자리를 고른다`);
  if (out("-C", DIR, "rev-parse", "HEAD") !== REL.commit) {
    if (out("-C", DIR, "status", "--porcelain", "--untracked-files=all")) die(`${DIR} 에 커밋하지 않은 바뀜이 있다. 건드리지 않는다`);
    const here = out("-C", DIR, "describe", "--tags", "--exact-match", "HEAD");
    if (newer(here, REL.tag)) die(`${DIR} 는 이미 ${here} 다. ${REL.tag} 로 낮추지 않는다. npx @dongpark/dotagents@latest 를 쓴다`);
    if (git("-C", DIR, "fetch", "--quiet", "--tags", "origin").status) die("git fetch 실패");
    say(`${REL.tag} (${REL.commit.slice(0, 12)}) 로 맞춘다: ${DIR}`);
    if (git("-C", DIR, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", REL.commit).status) die(`검증한 커밋 ${REL.commit} 이 저장소에 없다`);
  }
} else {
  if (fs.existsSync(DIR)) die(`${DIR} 이 이미 있는데 git 저장소가 아니다. DOTAGENTS_DIR 로 다른 자리를 고른다`);
  say(`받는 중: ${REPO} (${REL.tag}) → ${DIR}`);
  const c = git("clone", "--quiet", "--no-checkout", REPO, DIR);
  if (c.status) die(`git clone 실패: ${(c.stderr || "").trim().split("\n").pop()}`);
  if (git("-C", DIR, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", REL.commit).status) die(`검증한 커밋 ${REL.commit} 이 ${REPO} 에 없다`);
}

// 돌리기 전 확인: HEAD·태그가 검증한 커밋이고, 디스크의 파일 트리가 검증한 트리와 같다.
const head = out("-C", DIR, "rev-parse", "HEAD");
if (head !== REL.commit) die(`받은 저장소 HEAD ${head || "없음"} 가 검증한 ${REL.commit} 가 아니다. 멈춘다`);
const tagged = out("-C", DIR, "rev-parse", "--verify", "-q", `refs/tags/${REL.tag}^{commit}`);
if (tagged && tagged !== REL.commit) die(`원격의 ${REL.tag} 태그가 검증한 커밋이 아닌 ${tagged} 를 가리킨다. 멈춘다`);
let disk;
try { disk = treeHash(DIR); } catch (e) { die(`파일을 읽지 못했다: ${e.message}`); }
if (disk !== REL.tree) die(`${DIR} 의 파일이 검증한 트리 ${REL.tree.slice(0, 12)} 와 다르다(지금 ${disk.slice(0, 12)}). 바뀌거나 더한 파일이 있다. 멈춘다`);

const cli = path.join(DIR, "tools", "dotagents", "dotagents.mjs");
const args = cmd === "install" && !(process.stdin.isTTY && process.stdout.isTTY) && !rest.includes("--yes") ? [cmd, "--yes", ...rest] : [cmd, ...rest];
process.exit(spawnSync(process.execPath, [cli, ...args], { stdio: "inherit", env: CLEAN }).status ?? 1);
