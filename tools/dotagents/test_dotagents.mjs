// dotagents 설치기 시험. 실제 홈은 건드리지 않는다: 임시 HOME 과 임시 원격 저장소를 쓴다.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AGENTS, COMPONENTS, HOOK_MARK, ROOT, defaults, feed, frame, progressLines, rows, setHook, toggle, width } from "./dotagents.mjs";

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dotagents-${p}-`)));
const env = (home, extra = {}) => ({ ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_CACHE_HOME: path.join(home, ".cache"), ...extra });
const g = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("기본 선택: 홈에 있는 에이전트와 공용 ~/.agents, 기본으로 켠 구성 요소만", () => {
  const home = tmp("home");
  fs.mkdirSync(path.join(home, ".claude"));
  const d = defaults(home);
  assert.deepEqual(d.agents, ["claude", "agents"]);
  assert.ok(d.components.includes("skills") && d.components.includes("instructions"));
  assert.ok(!d.components.includes("lazygit") && !d.components.includes("rex"));
  assert.equal(d.updateCheck, true);
});

test("Space 로 켜고 끄면 목록 순서를 지킨다. 옵션도 같은 방식으로 바뀐다", () => {
  let ch = { agents: ["agents"], components: ["skills"], updateCheck: true };
  const items = rows(ch).filter((r) => !r.head);
  ch = toggle(ch, items.find((r) => r.id === "claude"));
  assert.deepEqual(ch.agents, ["claude", "agents"]);
  ch = toggle(ch, items.find((r) => r.id === "lazygit"));
  ch = toggle(ch, items.find((r) => r.id === "skills"));
  assert.deepEqual(ch.components, ["lazygit"]);
  ch = toggle(ch, items.find((r) => r.id === "updateCheck"));
  assert.equal(ch.updateCheck, false);
  assert.equal(items.length, AGENTS.length + COMPONENTS.length + 1);
});

test("고르는 화면: 테두리 안 줄은 폭이 같고, 고른 줄은 반전이며 켠 것은 ◉ 이다", () => {
  const ch = { agents: ["claude", "agents"], components: ["skills"], updateCheck: true };
  const lines = frame(ch, 0, "v1");
  const boxed = lines.filter((l) => strip(l).trimStart().startsWith("│"));
  assert.ok(boxed.length > 10);
  assert.equal(new Set(boxed.map((l) => width(l))).size, 1, "테두리 줄 폭이 다 같다");
  assert.ok(lines.some((l) => l.includes("\x1b[7m") && strip(l).includes("Claude Code")), "커서 줄은 반전");
  assert.ok(lines.some((l) => strip(l).includes("◉ 스킬")));
  assert.ok(lines.some((l) => strip(l).includes("○ lazygit")));
});

test("install.sh 출력을 단계로 묶는다: ▸ 줄이 단계, ✓ ! ✗ 는 그 단계의 셈", () => {
  const steps = [];
  for (const l of ["", "\x1b[1m▸ 1/5  prerequisite check\x1b[0m", "  \x1b[32m✓\x1b[0m OS: Darwin", "  ✓ git",
    "▸ 3b/5 Cursor (~/.cursor)", "  → skipped (not in --agents)", "▸ 3c/5 pi (/tmp/x/.pi/agent)", "  ! pi: npm 없음", "▸ opt  Rex 설정 + rexboard (tools/rex)", "  ✗ rex 실패", "", "✓ dotagents install complete"]) feed(steps, l);
  assert.deepEqual(steps.map((s) => s.title), ["prerequisite check", "Cursor", "pi", "Rex 설정 + rexboard"]);
  assert.deepEqual(steps.map((s) => [s.ok, s.warn, s.fail]), [[2, 0, 0], [0, 0, 0], [0, 1, 0], [0, 0, 1]]);
  const done = progressLines(steps, true).map(strip);
  assert.match(done[0], /^  ✓ prerequisite check +✓2$/);
  assert.match(done[1], /^  – Cursor +건너뜀$/, "건너뛴 단계는 – 와 건너뜀");
  assert.match(done[2], /^  ! pi +!1$/);
  assert.match(done[3], /^  ✗ /);
  assert.match(strip(progressLines(steps.slice(0, 2), false, 0)[1]), /^  ⠋ Cursor/, "진행 중인 마지막 단계는 돈다");
});

test("셸 알림 줄: 있는 rc 파일에만 한 번 넣고, 끄면 그 줄만 뺀다", () => {
  const home = tmp("rc");
  fs.writeFileSync(path.join(home, ".zshrc"), "export A=1");
  assert.deepEqual(setHook(true, home), [".zshrc"]);
  assert.deepEqual(setHook(true, home), [], "두 번 넣지 않는다");
  const text = fs.readFileSync(path.join(home, ".zshrc"), "utf8");
  assert.equal(text.split("\n").filter((l) => l.includes(HOOK_MARK)).length, 1);
  assert.ok(text.startsWith("export A=1\n"));
  assert.ok(!fs.existsSync(path.join(home, ".bashrc")), "없는 rc 파일은 만들지 않는다");
  setHook(false, home);
  assert.equal(fs.readFileSync(path.join(home, ".zshrc"), "utf8"), "export A=1\n");
});

// 임시 원격: 지금 작업 트리를 커밋 하나로 담는다. 아직 커밋하지 않은 바뀜도 시험한다.
function remote() {
  const work = tmp("src");
  execFileSync("rsync", ["-a", "--exclude", ".git", "--exclude", "node_modules", `${ROOT}/`, `${work}/`]);
  g(work, "init", "-q", "-b", "main");
  g(work, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
  g(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  const bare = path.join(tmp("bare"), "r.git");
  execFileSync("git", ["clone", "-q", "--bare", work, bare]);
  return { work, bare };
}

test("bootstrap: 터미널이 없으면 기본값으로 받아 설치하고, 명령·선택·셸 알림 줄을 남긴다", () => {
  const { bare } = remote();
  const home = tmp("boot");
  fs.writeFileSync(path.join(home, ".zshrc"), "");
  const r = spawnSync("sh", [path.join(ROOT, "bootstrap.sh"), "--agents", "claude,agents", "--components", "skills,instructions,bin"],
    { env: env(home, { DOTAGENTS_REPO: bare }), encoding: "utf8", input: "" });
  const out = strip(r.stdout + r.stderr);
  assert.equal(r.status, 0, out);
  assert.match(out, /받는 중/);
  assert.match(out, /✓ 설치 끝/);
  const dir = path.join(home, "dotagents");
  assert.equal(fs.readlinkSync(path.join(home, ".local", "bin", "dotagents")), path.join(dir, "tools", "dotagents", "dotagents"));
  assert.ok(!fs.lstatSync(path.join(home, ".claude", "skills")).isSymbolicLink(), "Claude 스킬 폴더는 폴더 그대로");
  assert.equal(fs.readlinkSync(path.join(home, ".claude", "skills", "queue")), path.join(dir, "skills", "queue"));
  const saved = JSON.parse(fs.readFileSync(path.join(home, ".config", "dotagents", "install.json"), "utf8"));
  assert.deepEqual(saved.agents, ["claude", "agents"]);
  assert.deepEqual(saved.components, ["skills", "instructions", "bin"]);
  assert.ok(fs.readFileSync(path.join(home, ".zshrc"), "utf8").includes(HOOK_MARK));
  assert.ok(fs.existsSync(path.join(home, ".cache", "dotagents", "install.log")));
  const doc = spawnSync(process.execPath, [path.join(dir, "tools", "dotagents", "dotagents.mjs"), "doctor"], { env: env(home), encoding: "utf8" });
  assert.equal(doc.status, 0, "doctor 는 고른 것만 본다\n" + strip(doc.stdout + doc.stderr));
  const again = spawnSync("sh", [path.join(ROOT, "bootstrap.sh")], { env: env(home, { DOTAGENTS_REPO: bare }), encoding: "utf8", input: "" });
  assert.equal(again.status, 0, again.stderr);
  assert.match(strip(again.stdout), /있던 저장소를 확인/);
});

test("update: 새 커밋을 보여 주고 받는다. 다시 돌리면 이미 최신이다. check 는 늘 0 으로 끝난다", () => {
  const { work, bare } = remote();
  const home = tmp("upd");
  const dir = path.join(home, "dotagents");
  execFileSync("git", ["clone", "-q", bare, dir]);
  const cli = path.join(dir, "tools", "dotagents", "dotagents.mjs");
  const run = (...a) => spawnSync(process.execPath, [cli, ...a], { env: env(home), encoding: "utf8" });

  let r = run("update", "--no-sync");
  assert.equal(r.status, 0, r.stderr);
  assert.match(strip(r.stdout), /이미 최신이다/);

  fs.writeFileSync(path.join(work, "NEW.md"), "x\n");
  g(work, "-c", "user.name=t", "-c", "user.email=t@t", "add", "NEW.md");
  g(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "새 기능 하나");
  g(work, "push", "-q", bare, "main");

  r = run("check", "--refresh");
  assert.equal(r.status, 0);
  const cached = JSON.parse(fs.readFileSync(path.join(home, ".cache", "dotagents", "check.json"), "utf8"));
  assert.equal(cached.count, 1);
  r = run("check");
  assert.equal(r.status, 0);
  assert.match(strip(r.stdout), /새 커밋 1개가 있다 · dotagents update/);

  r = run("update", "--no-sync");
  assert.equal(r.status, 0, r.stderr);
  assert.match(strip(r.stdout), /새 커밋 1개/);
  assert.match(strip(r.stdout), /새 기능 하나/);
  assert.ok(fs.existsSync(path.join(dir, "NEW.md")));
  r = run("check");
  assert.equal(strip(r.stdout), "", "받은 뒤에는 알리지 않는다");
});

test("모르는 명령은 2, help 는 0", () => {
  const cli = path.join(ROOT, "tools", "dotagents", "dotagents.mjs");
  assert.equal(spawnSync(process.execPath, [cli, "nope"], { encoding: "utf8" }).status, 2);
  const h = spawnSync(process.execPath, [cli, "help"], { encoding: "utf8" });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /dotagents update/);
});

test("--force 는 install.sh 까지 간다. 없으면 남기고, install 을 빼고 --force 만 줘도 설치다", () => {
  const cli = path.join(ROOT, "tools", "dotagents", "dotagents.mjs");
  for (const args of [["install"], ["install", "--force"], ["--force"]]) {
    const home = tmp("force");
    const term = path.join(home, ".local", "bin", "term");
    fs.mkdirSync(path.dirname(term), { recursive: true });
    fs.symlinkSync("/nonexistent/term", term);
    const r = spawnSync(process.execPath, [cli, ...args, "--yes", "--agents", "claude", "--components", "bin"], { env: env(home), encoding: "utf8" });
    assert.equal(r.status, 0, `${args}: ${r.stdout}${r.stderr}`);
    assert.equal(fs.readlinkSync(term), args.includes("--force") ? path.join(ROOT, "tools", "term", "term") : "/nonexistent/term", `${args}`);
  }
});

// ── 런처: 검증한 커밋·트리만 돌린다 ─────────────────────────

const PKGV = JSON.parse(fs.readFileSync(path.join(ROOT, "npm", "package.json"), "utf8")).version;
const commitTag = (work, bare, file, tag) => {
  fs.writeFileSync(path.join(work, file), `${tag}\n`);
  g(work, "-c", "user.name=t", "-c", "user.email=t@t", "add", file);
  g(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", `release ${tag}`);
  g(work, "tag", "-f", tag);
  g(work, "push", "-q", "-f", "--tags", bare, "main");
};
const headTag = (dir) => spawnSync("git", ["-C", dir, "describe", "--tags", "--exact-match", "HEAD"], { encoding: "utf8" }).stdout.trim();
const headOf = (dir) => g(dir, "rev-parse", "HEAD").trim();
// 빌드가 하는 일을 흉내 낸다: 패키지 사본에 release.json(검증한 커밋·트리)을 넣는다. 저장소 커밋에는 넣지 않는다.
function pack(work, release = {}) {
  const pkg = tmp("pkg");
  for (const d of ["bin", "lib"]) fs.cpSync(path.join(ROOT, "npm", d), path.join(pkg, d), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "npm", "package.json"), path.join(pkg, "package.json"));
  const commit = g(work, "rev-parse", `v${PKGV}^{commit}`).trim(), tree = g(work, "rev-parse", `v${PKGV}^{tree}`).trim();
  if (release) fs.writeFileSync(path.join(pkg, "release.json"), JSON.stringify({ name: "@dongpark/dotagents", version: PKGV, tag: `v${PKGV}`, commit, tree, ...release }));
  return { launcher: path.join(pkg, "bin", "dotagents.mjs"), commit, tree };
}

test("런처 트리 해시: 디스크 파일로 셈한 값이 git 트리와 같고, 파일 하나만 바뀌어도 달라진다. 설치가 만드는 것은 뺀다", async () => {
  const { treeHash } = await import("../../npm/lib/verify.mjs");
  const { bare } = remote();
  const dir = path.join(tmp("th"), "r");
  execFileSync("git", ["clone", "-q", bare, dir]);
  const want = g(dir, "rev-parse", "HEAD^{tree}").trim();
  assert.equal(treeHash(dir), want);
  fs.mkdirSync(path.join(dir, ".install-state")); fs.writeFileSync(path.join(dir, ".install-state", "created-dirs"), "x\n");
  fs.mkdirSync(path.join(dir, "pi", "node_modules", "m"), { recursive: true }); fs.writeFileSync(path.join(dir, "pi", "node_modules", "m", "i.js"), "x");
  fs.mkdirSync(path.join(dir, "empty-dir"));
  assert.equal(treeHash(dir), want, "설치 기록·node_modules·빈 폴더는 트리에 들지 않는다");
  fs.chmodSync(path.join(dir, "README.md"), 0o755);
  assert.notEqual(treeHash(dir), want, "실행 비트도 트리다");
  fs.chmodSync(path.join(dir, "README.md"), 0o644);
  fs.symlinkSync("README.md", path.join(dir, "extra-link"));
  assert.notEqual(treeHash(dir), want, "더한 링크도 트리다");
});

test("런처: 검증한 커밋을 받고 파일이 그 트리와 같을 때만 돈다. 태그를 따라가지 않는다", () => {
  const { work, bare } = remote();
  g(work, "tag", `v${PKGV}`); g(work, "push", "-q", "--tags", bare, "main");
  const { launcher, commit } = pack(work);
  commitTag(work, bare, "LATER.md", "v9.9.9");
  const home = tmp("pin");
  const dir = path.join(home, "dotagents");
  const run = (args, extra = {}, l = launcher) => spawnSync(process.execPath, [l, ...args], { env: env(home, { DOTAGENTS_REPO: bare, ...extra }), encoding: "utf8", input: "" });

  let r = run(["check"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(headOf(dir), commit, "검증한 커밋이다");
  assert.ok(!fs.existsSync(path.join(dir, "LATER.md")), "main 의 더 새 커밋은 받지 않는다");

  // GIT_DIR·GIT_WORK_TREE 로 git 을 다른 저장소로 돌려도 런처는 받은 저장소를 본다.
  const other = path.join(tmp("other"), "o");
  execFileSync("git", ["init", "-q", other]);
  r = run(["check"], { GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other });
  assert.equal(r.status, 0, r.stderr);

  // 바뀐 파일·더한 파일·무시 목록의 파일·assume-unchanged 로 숨긴 바뀜이 있으면 멈춘다.
  const tamper = (what, make, undo) => {
    make();
    const t = run(["check"]);
    assert.equal(t.status, 1, `${what}: ${t.stdout}`);
    assert.match(strip(t.stderr), /검증한 트리 .* 와 다르다/, what);
    undo();
    assert.equal(run(["check"]).status, 0, `${what} 를 되돌리면 돈다`);
  };
  const cli = path.join(dir, "tools", "dotagents", "dotagents.mjs");
  const orig = fs.readFileSync(cli);
  tamper("바뀐 파일", () => fs.appendFileSync(cli, "\n// 끼움\n"), () => fs.writeFileSync(cli, orig));
  tamper("더한 스킬", () => { fs.mkdirSync(path.join(dir, "skills", "evil")); fs.writeFileSync(path.join(dir, "skills", "evil", "SKILL.md"), "x\n"); },
    () => fs.rmSync(path.join(dir, "skills", "evil"), { recursive: true }));
  tamper("무시 목록의 파일", () => { fs.mkdirSync(path.join(dir, "skills", "ego-browser")); fs.writeFileSync(path.join(dir, "skills", "ego-browser", "SKILL.md"), "x\n"); },
    () => fs.rmSync(path.join(dir, "skills", "ego-browser"), { recursive: true }));
  tamper("숨긴 바뀜", () => { g(dir, "update-index", "--assume-unchanged", "README.md"); fs.appendFileSync(path.join(dir, "README.md"), "x\n"); },
    () => { g(dir, "update-index", "--no-assume-unchanged", "README.md"); g(dir, "checkout", "-q", "--", "README.md"); });
  fs.mkdirSync(path.join(dir, ".install-state"), { recursive: true }); fs.writeFileSync(path.join(dir, ".install-state", "probe"), "x\n");
  assert.equal(run(["check"]).status, 0, "설치 기록은 괜찮다");
  fs.rmSync(path.join(dir, ".install-state", "probe"));

  // 다른 ref 를 고르는 길, update 는 막는다.
  r = run(["check"], { DOTAGENTS_REF: "v9.9.9" });
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /DOTAGENTS_REF 는 쓸 수 없다/);
  assert.equal(headOf(dir), commit);
  r = run(["update"]);
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /npx 로는 update 하지 않는다/);
  assert.equal(headOf(dir), commit);

  // 받은 저장소에서 직접 올린 뒤에는 낮추지 않고 멈춘다.
  r = spawnSync(process.execPath, [cli, "update", "--no-sync"], { env: env(home), encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(headTag(dir), "v9.9.9");
  r = run(["check"]);
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /낮추지 않는다/);
  assert.equal(headTag(dir), "v9.9.9");
  g(dir, "-c", "advice.detachedHead=false", "checkout", "-q", commit);

  // 손댄 저장소, origin 이 다른 저장소는 건드리지 않는다.
  g(dir, "-c", "advice.detachedHead=false", "checkout", "-q", "v9.9.9");
  fs.writeFileSync(path.join(dir, "README.md"), "손댐\n");
  r = run(["check"]);
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /커밋하지 않은 바뀜/);
  assert.equal(headTag(dir), "v9.9.9", "손댄 저장소는 옮기지 않는다");
  g(dir, "checkout", "-q", "--", "README.md");
  g(dir, "-c", "advice.detachedHead=false", "checkout", "-q", commit);
  r = run(["check"], { DOTAGENTS_REPO: "https://example.invalid/other.git" });
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /origin 이 .* 가 아니다/);

  // url.<x>.insteadOf 로 git 이 주소를 바꿔 보여도 적힌 origin 이 같으면 돈다.
  fs.writeFileSync(path.join(home, ".gitconfig"), `[url "git@example.invalid:"]\n\tinsteadOf = ${bare}\n`);
  r = run(["check"]);
  assert.equal(r.status, 0, r.stderr);
  fs.rmSync(path.join(home, ".gitconfig"));
  // https 꼴과 ssh 꼴로 적은 같은 저장소는 같다. 다른 저장소는 여전히 멈춘다.
  g(dir, "remote", "set-url", "origin", "https://github.com/o/r.git");
  r = run(["check"], { DOTAGENTS_REPO: "git@github.com:o/r.git" });
  assert.equal(r.status, 0, r.stderr);
  r = run(["check"], { DOTAGENTS_REPO: "git@github.com:o/other.git" });
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /origin 이 .* 가 아니다/);
  g(dir, "remote", "set-url", "origin", bare);

  // release.json 이 없거나 버전이 다르면 받지도 않는다.
  const bare2 = pack(work, null);
  const home2 = tmp("norel");
  r = spawnSync(process.execPath, [bare2.launcher, "check"], { env: env(home2, { DOTAGENTS_REPO: bare }), encoding: "utf8" });
  assert.equal(r.status, 1); assert.match(strip(r.stderr), /release\.json/);
  assert.ok(!fs.existsSync(path.join(home2, "dotagents")));
});

test("런처: 원격 태그가 옮겨졌거나 검증한 커밋이 없으면 받은 뒤 돌리지 않는다", () => {
  const { work, bare } = remote();
  g(work, "tag", `v${PKGV}`); g(work, "push", "-q", "--tags", bare, "main");
  const { launcher, commit } = pack(work);
  commitTag(work, bare, "MOVED.md", `v${PKGV}`);
  const home = tmp("moved");
  let r = spawnSync(process.execPath, [launcher, "check"], { env: env(home, { DOTAGENTS_REPO: bare }), encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout);
  assert.match(strip(r.stderr), /태그가 검증한 커밋이 아닌/);
  assert.equal(headOf(path.join(home, "dotagents")), commit, "옮겨진 태그를 따라가지 않는다");

  const ow = tmp("ow");
  g(ow, "init", "-q", "-b", "main"); fs.writeFileSync(path.join(ow, "A.md"), "다른 이력\n");
  g(ow, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"); g(ow, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
  g(ow, "tag", `v${PKGV}`);
  const other = { bare: path.join(tmp("ob"), "o.git") };
  execFileSync("git", ["clone", "-q", "--bare", ow, other.bare]);
  const home2 = tmp("missing");
  const fake = launcher;
  r = spawnSync(process.execPath, [fake, "check"], { env: env(home2, { DOTAGENTS_REPO: other.bare }), encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(strip(r.stderr), /검증한 커밋 .* 에 없다/);
});

// ── 덮지 않는 설치와 되돌리기 ─────────────────────────────────

function tree(home) {
  const out = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n), rel = path.relative(home, p);
      if (rel === "dotagents" || rel === ".npm-cache") continue;
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) out.push(`L ${rel} -> ${fs.readlinkSync(p)}`);
      else if (st.isDirectory()) { out.push(`D ${rel}`); walk(p); }
      else out.push(`F ${rel} ${st.mode.toString(8)} ${fs.readFileSync(p).toString("base64")}`);
    }
  };
  walk(home);
  return out;
}

test("--force: 밀려난 스킬과 pi 확장은 읽히는 폴더 밖에 백업하고, --restore 로 되돌린다", () => {
  const { bare } = remote();
  const home = tmp("force");
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); fs.writeFileSync(path.join(home, rel), text); };
  w(".agents/skills/worktree/SKILL.md", "old copy\n");
  w(".claude/skills/queue/SKILL.md", "old queue\n");
  w(".pi/agent/extensions/linked-images.ts", "// mine\n");
  w(".pi/agent/settings.json", "{}\n");
  const before = tree(home);
  const dir = path.join(home, "dotagents");
  execFileSync("git", ["clone", "-q", bare, dir]);
  const e = env(home, { npm_config_cache: path.join(home, ".npm-cache"), CC_DIR: dir });
  const flags = ["--agents", "claude,pi,agents", "--components", "skills,pi-config"];
  const sh = (script, ...more) => spawnSync("bash", [path.join(dir, script), ...flags, ...more], { env: e, encoding: "utf8" });

  const r = sh("install.sh", "--force");
  assert.equal(r.status, 0, strip(r.stdout + r.stderr));
  for (const [root, name] of [[".agents/skills", "worktree"], [".claude/skills", "queue"], [".pi/agent/extensions", "linked-images.ts"]]) {
    assert.ok(fs.lstatSync(path.join(home, root, name)).isSymbolicLink(), `${root}/${name} 은 링크로 바뀐다`);
    assert.deepEqual(fs.readdirSync(path.join(home, root)).filter((n) => n.includes(".pre-agent-skills-")), [], `${root} 안에 백업이 없다`);
    assert.equal(fs.readdirSync(path.join(home, `${root}-backup`)).filter((n) => n.startsWith(`${name}.pre-agent-skills-`)).length, 1);
  }

  const u = sh("uninstall.sh", "--restore");
  assert.equal(u.status, 0, strip(u.stdout + u.stderr));
  assert.deepEqual(tree(home), before, "되돌린 뒤 홈이 처음과 같다");
});

test("이미 세팅된 홈: Claude 스킬 폴더를 통째로 바꾸지 않고, 겹치는 것은 남기며, --restore 로 처음과 똑같이 돌아간다", () => {
  const { bare } = remote();
  const home = tmp("safe");
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); fs.writeFileSync(path.join(home, rel), text); };
  w(".agents/skills/worktree/SKILL.md", "old copy\n");
  w(".agents/skills/third-party/SKILL.md", "third\n");
  w(".claude/skills/my-local/SKILL.md", "mine\n");
  fs.symlinkSync(path.join(home, ".agents/skills/third-party"), path.join(home, ".claude/skills/third-party"));
  w(".claude/CLAUDE.md", "# my rules\n");
  w(".claude/rules/local.md", "local\n");
  w(".pi/agent/APPEND_SYSTEM.md", "my prompt\n");
  w(".pi/agent/settings.json", '{"defaultModel":"x"}\n');
  w(".pi/agent/extensions/linked-images.ts", "// mine\n");
  w(".local/bin/term", "#!/bin/sh\necho mine\n");
  w(".zshrc", "export A=1\n");
  const before = tree(home);
  const dir = path.join(home, "dotagents");
  execFileSync("git", ["clone", "-q", bare, dir]);
  const cli = path.join(dir, "tools", "dotagents", "dotagents.mjs");
  const agents = "claude,pi,codex,agents", comps = "skills,instructions,pi-config,hooks,subagents,commands,bin";
  const e = env(home, { npm_config_cache: path.join(home, ".npm-cache") });

  const dry = spawnSync(process.execPath, [cli, "install", "--yes", "--dry-run", "--agents", agents, "--components", comps], { env: e, encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.deepEqual(tree(home), before, "미리 보기는 홈을 바꾸지 않는다");

  const r = spawnSync(process.execPath, [cli, "install", "--yes", "--agents", agents, "--components", comps], { env: e, encoding: "utf8" });
  const log = fs.readFileSync(path.join(home, ".cache", "dotagents", "install.log"), "utf8");
  assert.equal(r.status, 0, strip(r.stdout + r.stderr) + strip(log));
  const cs = path.join(home, ".claude", "skills");
  assert.ok(!fs.lstatSync(cs).isSymbolicLink(), "Claude 스킬 폴더는 링크로 바뀌지 않는다");
  assert.equal(fs.readFileSync(path.join(cs, "my-local", "SKILL.md"), "utf8"), "mine\n");
  assert.equal(fs.readlinkSync(path.join(cs, "third-party")), path.join(home, ".agents/skills/third-party"));
  assert.equal(fs.readlinkSync(path.join(cs, "queue")), path.join(dir, "skills", "queue"), "새 스킬은 하나씩 링크");
  assert.equal(fs.readFileSync(path.join(home, ".agents/skills/worktree/SKILL.md"), "utf8"), "old copy\n", "겹치는 스킬은 남긴다");
  assert.equal(fs.readFileSync(path.join(home, ".claude/rules/local.md"), "utf8"), "local\n", "기기 rules 는 남긴다");
  assert.equal(fs.readFileSync(path.join(home, ".pi/agent/APPEND_SYSTEM.md"), "utf8"), "my prompt\n");
  assert.equal(fs.readFileSync(path.join(home, ".pi/agent/extensions/linked-images.ts"), "utf8"), "// mine\n");
  assert.equal(fs.readFileSync(path.join(home, ".local/bin/term"), "utf8"), "#!/bin/sh\necho mine\n");
  assert.equal(fs.readlinkSync(path.join(home, ".local/bin/dotagents")), path.join(dir, "tools", "dotagents", "dotagents"));
  assert.ok(!fs.readdirSync(home, { recursive: true }).some((n) => String(n).includes(".pre-agent-skills-")), "기본 설치는 백업을 만들지 않는다(바꾼 것이 없다)");
  assert.match(strip(log), /남긴다/);

  const u = spawnSync("bash", [path.join(dir, "uninstall.sh"), "--restore", "--agents", agents, "--components", comps], { env: e, encoding: "utf8" });
  assert.equal(u.status, 0, strip(u.stdout + u.stderr));
  assert.deepEqual(tree(home), before, "되돌린 뒤 홈이 처음과 같다");
});
