#!/usr/bin/env node
// dotagents: 설치·업데이트를 한 명령으로 다룬다. 실제 링크는 install.sh 가 걸고, 여기서는 고르기·진행 화면·업데이트 확인을 맡는다.
// 사용: dotagents [install|update|check|doctor|help]
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HOME = () => os.homedir();
const CONFIG = () => path.join(process.env.XDG_CONFIG_HOME || path.join(HOME(), ".config"), "dotagents", "install.json");
const CACHE = () => path.join(process.env.XDG_CACHE_HOME || path.join(HOME(), ".cache"), "dotagents");
const DAY = 24 * 60 * 60 * 1000;
export const HOOK_MARK = "# dotagents update-check";
export const HOOK_LINE = `command -v dotagents >/dev/null 2>&1 && dotagents check  ${HOOK_MARK}`;

export const AGENTS = [
  { id: "claude", label: "Claude Code", dir: ".claude" },
  { id: "pi", label: "pi", dir: ".pi" },
  { id: "codex", label: "Codex", dir: ".codex" },
  { id: "capy", label: "Capy", dir: ".capy" },
  { id: "cursor", label: "Cursor", dir: ".cursor" },
  { id: "grok", label: "Grok", dir: ".grok" },
  { id: "agents", label: "공용 ~/.agents (Gemini 등)", always: true },
];
export const COMPONENTS = [
  { id: "skills", label: "스킬", on: true },
  { id: "instructions", label: "전역 지침", on: true },
  { id: "pi-config", label: "pi 확장·테마", on: true },
  { id: "hooks", label: "훅", on: true },
  { id: "subagents", label: "서브에이전트", on: true },
  { id: "commands", label: "슬래시 명령", on: true },
  { id: "bin", label: "명령 (dotagents·term·q2)", on: true },
  { id: "q2", label: "q2d 데몬 (상주 서비스 등록)", on: false },
  { id: "lazygit", label: "lazygit + delta", on: false },
  { id: "rex", label: "Rex 설정", on: false },
  { id: "shell", label: "zsh 설정 + starship", on: false },
];
export const OPTIONS = [{ id: "updateCheck", label: "셸을 열 때 새 버전 알림 (하루 한 번)", on: true }];

// ── 고르기 상태 ──────────────────────────────────────────────

export function defaults(home = HOME()) {
  const agents = AGENTS.filter((a) => a.always || fs.existsSync(path.join(home, a.dir))).map((a) => a.id);
  return { agents, components: COMPONENTS.filter((c) => c.on).map((c) => c.id), updateCheck: true };
}

export function loadChoice() {
  try { return { ...defaults(), ...JSON.parse(fs.readFileSync(CONFIG(), "utf8")) }; } catch { return defaults(); }
}

// 홈에 새로 만드는 폴더를 레포의 .install-state/created-dirs 에 적는다. uninstall.sh --restore 가 비어 있으면 지운다.
export function ensureDir(dir) {
  const missing = [];
  for (let d = path.resolve(dir); !fs.existsSync(d) && d !== path.dirname(d); d = path.dirname(d)) missing.push(d);
  if (missing.length) {
    fs.mkdirSync(path.join(ROOT, ".install-state"), { recursive: true });
    fs.appendFileSync(path.join(ROOT, ".install-state", "created-dirs"), missing.reverse().map((d) => d + "\n").join(""));
  }
  fs.mkdirSync(dir, { recursive: true });
}

function saveChoice(choice) {
  ensureDir(path.dirname(CONFIG()));
  fs.writeFileSync(CONFIG(), JSON.stringify(choice, null, 2) + "\n");
}

// 화면 한 줄씩: 머리 줄, 항목 줄. 커서는 항목 줄만 밟는다.
export function rows(choice) {
  const out = [];
  out.push({ head: "에이전트" });
  for (const a of AGENTS) out.push({ kind: "agents", id: a.id, label: a.label, on: choice.agents.includes(a.id) });
  out.push({ head: "구성 요소" });
  for (const c of COMPONENTS) out.push({ kind: "components", id: c.id, label: c.label, on: choice.components.includes(c.id) });
  out.push({ head: "옵션" });
  for (const o of OPTIONS) out.push({ kind: "option", id: o.id, label: o.label, on: !!choice[o.id] });
  return out;
}

export function toggle(choice, row) {
  if (row.kind === "option") return { ...choice, [row.id]: !choice[row.id] };
  const list = choice[row.kind];
  const order = (row.kind === "agents" ? AGENTS : COMPONENTS).map((x) => x.id);
  const next = list.includes(row.id) ? list.filter((x) => x !== row.id) : [...list, row.id];
  return { ...choice, [row.kind]: order.filter((x) => next.includes(x)) };
}

// ── 그리기 ───────────────────────────────────────────────────

const ESC = "\x1b[";
const c = { dim: (s) => `${ESC}2m${s}${ESC}0m`, bold: (s) => `${ESC}1m${s}${ESC}0m`, cyan: (s) => `${ESC}36m${s}${ESC}0m`,
  green: (s) => `${ESC}32m${s}${ESC}0m`, yellow: (s) => `${ESC}33m${s}${ESC}0m`, red: (s) => `${ESC}31m${s}${ESC}0m`, inv: (s) => `${ESC}7m${s}${ESC}0m` };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
export const width = (s) => [...strip(s)].reduce((n, ch) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1), 0);
const pad = (s, n) => s + " ".repeat(Math.max(0, n - width(s)));

const LOGO = [
  "     _       _                         _       ",
  "  __| | ___ | |_ __ _  __ _  ___ _ __ | |_ ___ ",
  " / _` |/ _ \\| __/ _` |/ _` |/ _ \\ '_ \\| __/ __|",
  "| (_| | (_) | || (_| | (_| |  __/ | | | |_\\__ \\",
  " \\__,_|\\___/ \\__\\__,_|\\__, |\\___|_| |_|\\__|___/",
  "                      |___/                    ",
];

export function frame(choice, cursor, version = "") {
  const r = rows(choice);
  const W = 52;
  const line = (s = "") => `  ${c.dim("│")} ${pad(s, W - 4)} ${c.dim("│")}`;
  const out = ["", ...LOGO.map((l) => "  " + c.cyan(l)), "", `  ${c.dim("╭" + "─".repeat(W - 2) + "╮")}`];
  out.push(line(`${c.bold("설치할 것을 고른다")}  ${c.dim(version)}`));
  let item = 0;
  for (const row of r) {
    if (row.head) { out.push(line()); out.push(line(c.dim(row.head))); continue; }
    const box = row.on ? c.green("◉") : c.dim("○");
    const text = `${box} ${row.label}`;
    out.push(line(item === cursor ? c.inv(` ${strip(text)} `) : ` ${text} `));
    item++;
  }
  out.push(line());
  out.push(`  ${c.dim("╰" + "─".repeat(W - 2) + "╯")}`);
  out.push(`  ${c.dim("↑↓ 이동 · Space 선택 · a 전부 · Enter 설치 · q 그만")}`);
  return out;
}

export function keys(s) {
  return (s.match(/\x1b\[[A-D]|\x1bO[A-D]|\x1b|[\s\S]/g) ?? []).map((k) =>
    /^\x1b(\[|O)A$/.test(k) ? "up" : /^\x1b(\[|O)B$/.test(k) ? "down" : k === "\x1b" ? "esc" : k);
}

async function pick(choice, version) {
  let cursor = 0;
  const { stdin, stdout } = process;
  const draw = () => stdout.write(`${ESC}H${ESC}2J` + frame(choice, cursor, version).join("\n") + "\n");
  stdout.write(`${ESC}?1049h${ESC}?25l`);
  stdin.setRawMode(true);
  stdin.resume();
  draw();
  try {
    return await new Promise((resolve) => {
      stdin.on("data", (buf) => {
        // 키 여러 개가 한 덩어리로 올 수 있다(붙여 넣기, 빠른 입력). 낱개로 나눠 차례로 처리한다.
        for (const k of keys(buf.toString())) {
          const all = rows(choice).filter((r) => !r.head);
          if (k === "up" || k === "k") cursor = (cursor + all.length - 1) % all.length;
          else if (k === "down" || k === "j") cursor = (cursor + 1) % all.length;
          else if (k === " ") choice = toggle(choice, all[cursor]);
          else if (k === "a") {
            const full = !all.every((r) => r.on);
            choice = { agents: full ? AGENTS.map((a) => a.id) : AGENTS.filter((a) => a.always).map((a) => a.id),
              components: full ? COMPONENTS.map((x) => x.id) : [], updateCheck: full };
          } else if (k === "\r" || k === "\n") return resolve(choice);
          else if (k === "q" || k === "esc" || k === "\x03") return resolve(null);
        }
        draw();
      });
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stdin.removeAllListeners("data");
    stdout.write(`${ESC}?25h${ESC}?1049l`);
  }
}

// ── 설치 진행 ────────────────────────────────────────────────

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// install.sh 출력 한 줄을 단계 목록에 반영한다. 「▸ 제목」 이 새 단계, ✓ ! ✗ 줄이 그 단계의 셈이다.
export function feed(steps, raw) {
  const l = strip(raw).trimEnd();
  const m = l.match(/^▸ (?:[0-9a-z]+\/\d+\s+|opt\s+)?(.+)$/);
  if (m) { steps.push({ title: m[1].replace(/\s*\([^)]*\)$/, "").trim(), ok: 0, warn: 0, fail: 0, notes: [] }); return steps; }
  const cur = steps[steps.length - 1];
  if (!cur) return steps;
  if (/^\s+✓/.test(l)) cur.ok++;
  else if (/^\s+!/.test(l)) { cur.warn++; cur.notes.push(l.replace(/^\s*!\s*/, "")); }
  else if (/^\s+✗/.test(l)) { cur.fail++; cur.notes.push(l.replace(/^\s*✗\s*/, "")); }
  else if (/^\s+→ skipped/.test(l)) cur.skipped = true;
  return steps;
}

export function progressLines(steps, done, tick = 0) {
  return steps.map((s, i) => {
    const last = i === steps.length - 1;
    const idle = s.skipped && !s.ok && !s.warn && !s.fail;
    const mark = s.fail ? c.red("✗") : !done && last ? c.cyan(SPIN[tick % SPIN.length]) : s.warn ? c.yellow("!") : idle ? c.dim("–") : c.green("✓");
    const counts = [s.ok ? c.dim(`✓${s.ok}`) : "", s.warn ? c.yellow(`!${s.warn}`) : "", idle ? c.dim("건너뜀") : ""].filter(Boolean).join(" ");
    return `  ${mark} ${pad(idle ? c.dim(s.title) : s.title, 34)} ${counts}`;
  });
}

function runInstall(choice, { dryRun = false, force = false } = {}) {
  const args = [path.join(ROOT, "install.sh"), "--agents", choice.agents.join(","), "--components", choice.components.join(",")];
  if (dryRun) args.push("--dry-run");
  if (force) args.push("--force");
  // 미리 보기는 홈에 아무것도 남기지 않는다. 기록도 임시 폴더에 쓴다.
  const logDir = dryRun ? fs.mkdtempSync(path.join(os.tmpdir(), "dotagents-dry-")) : CACHE();
  if (!dryRun) ensureDir(logDir);
  const logFile = path.join(logDir, "install.log");
  const log = fs.createWriteStream(logFile);
  const tty = process.stdout.isTTY;
  const steps = [];
  let tick = 0, shown = 0;
  const draw = (done) => {
    const lines = progressLines(steps, done, tick);
    if (tty) process.stdout.write((shown ? `${ESC}${shown}A` : "") + lines.map((l) => `${ESC}2K${l}`).join("\n") + "\n");
    shown = lines.length;
  };
  return new Promise((resolve) => {
    const p = spawn("bash", args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CC_DIR: ROOT } });
    let buf = "";
    const onData = (d) => {
      log.write(d);
      buf += d;
      const parts = buf.split("\n");
      buf = parts.pop();
      for (const l of parts) {
        const before = steps.length;
        feed(steps, l);
        if (!tty && steps.length > before && before) console.log(progressLines(steps.slice(before - 1, before), true)[0]);
      }
      if (tty) draw(false);
    };
    p.stdout.on("data", onData);
    p.stderr.on("data", onData);
    const timer = tty ? setInterval(() => { tick++; draw(false); }, 90) : null;
    p.on("close", (code) => {
      if (timer) clearInterval(timer);
      if (buf) feed(steps, buf);
      if (tty) draw(true); else if (steps.length) console.log(progressLines(steps.slice(-1), true)[0]);
      log.end();
      const notes = steps.flatMap((s) => s.notes.map((n) => `${s.title}: ${n}`));
      resolve({ code: code ?? 1, steps, notes, logFile });
    });
  });
}

// ── 셸 알림 줄 ───────────────────────────────────────────────

export function setHook(on, home = HOME()) {
  const changed = [];
  for (const rc of [".zshrc", ".bashrc"]) {
    const f = path.join(home, rc);
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, "utf8");
    const has = text.split("\n").some((l) => l.includes(HOOK_MARK));
    if (on && !has) { fs.appendFileSync(f, (text.endsWith("\n") || !text ? "" : "\n") + HOOK_LINE + "\n"); changed.push(rc); }
    if (!on && has) { fs.writeFileSync(f, text.split("\n").filter((l) => !l.includes(HOOK_MARK)).join("\n")); changed.push(rc); }
  }
  return changed;
}

// ── git ─────────────────────────────────────────────────────

const git = (...args) => spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8", timeout: 20_000 });
const version = () => (git("describe", "--tags", "--always", "--dirty").stdout || "").trim();

// 받아 둔 저장소가 태그에 고정돼 있으면(npx 런처가 v<버전> 으로 받는다) 더 새 vX.Y.Z 태그로 올린다.
// 브랜치에 있으면(git clone 으로 직접 받은 경우) 그 브랜치의 원격을 따라간다.
const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
export function onTag() { return git("symbolic-ref", "-q", "HEAD").status !== 0; }
export function latestTag() {
  return (git("tag", "-l", "v*", "--sort=-v:refname").stdout || "").split("\n").find((t) => SEMVER.test(t)) || "";
}

export function behind() {
  if (onTag()) {
    const latest = latestTag();
    const here = (git("describe", "--tags", "--exact-match", "HEAD").stdout || "").trim();
    if (!latest || latest === here) return { count: 0, lines: [], tag: latest };
    const log = git("log", "--format=%h %s", `HEAD..${latest}`);
    const lines = log.stdout.trim() ? log.stdout.trim().split("\n") : [];
    return lines.length ? { count: lines.length, lines, tag: latest } : { count: 0, lines: [], tag: here };
  }
  const up = git("rev-parse", "--abbrev-ref", "@{u}");
  if (up.status) return { error: "추적하는 원격 가지가 없다" };
  const log = git("log", "--format=%h %s", "HEAD..@{u}");
  const lines = log.stdout.trim() ? log.stdout.trim().split("\n") : [];
  return { count: lines.length, lines };
}

const fetchAll = () => git("fetch", "--quiet", "--tags", "origin");

// ── 명령 ────────────────────────────────────────────────────

function finish(res, choice) {
  const fails = res.steps.reduce((n, s) => n + s.fail, 0);
  console.log("");
  if (res.code === 0 && !fails) console.log(`  ${c.green("✓")} ${c.bold("설치 끝")}  ${c.dim(`에이전트 ${choice.agents.length} · 구성 요소 ${choice.components.length}`)}`);
  else console.log(`  ${c.red("✗")} ${c.bold(`설치가 멈췄다 (종료 코드 ${res.code})`)}`);
  for (const n of res.notes.slice(0, 6)) console.log(`    ${c.yellow("!")} ${n}`);
  if (res.notes.length > 6) console.log(c.dim(`    … 외 ${res.notes.length - 6}개`));
  console.log(c.dim(`    전체 기록: ${res.logFile}`));
  return res.code === 0 && !fails ? 0 : 1;
}

async function cmdInstall(argv) {
  const flag = (n) => argv.includes(n);
  const val = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  let choice = loadChoice();
  if (val("--agents")) choice.agents = val("--agents").split(",").filter(Boolean);
  if (val("--components")) choice.components = val("--components").split(",").filter(Boolean);
  const interactive = !flag("--yes") && process.stdin.isTTY && process.stdout.isTTY;
  if (interactive) {
    choice = await pick(choice, version());
    if (!choice) { console.log(c.dim("  그만뒀다. 바뀐 것은 없다.")); return 0; }
  }
  console.log(`\n  ${c.bold("dotagents")} ${c.dim(version())}  ${c.dim(ROOT)}\n`);
  const res = await runInstall(choice, { dryRun: flag("--dry-run"), force: flag("--force") });
  if (!flag("--dry-run")) {
    saveChoice(choice);
    const rc = setHook(choice.updateCheck);
    if (rc.length) console.log(`  ${c.green("✓")} 새 버전 알림 ${choice.updateCheck ? "켬" : "끔"}: ${rc.map((f) => "~/" + f).join(", ")}`);
  }
  return finish(res, choice);
}

async function cmdUpdate(argv) {
  console.log(`\n  ${c.bold("dotagents update")}  ${c.dim(ROOT)}\n`);
  process.stdout.write(`  ${c.cyan("⠿")} 원격 확인…`);
  const f = fetchAll();
  process.stdout.write(`\r${ESC}2K`);
  if (f.status) { console.log(`  ${c.red("✗")} fetch 실패: ${(f.stderr || "").trim().split("\n")[0]}`); return 1; }
  const b = behind();
  if (b.error) { console.log(`  ${c.red("✗")} ${b.error}`); return 1; }
  if (!b.count) console.log(`  ${c.green("✓")} 이미 최신이다 ${c.dim(version())}`);
  else {
    console.log(`  ${c.cyan("↓")} 새 커밋 ${b.count}개${b.tag ? ` · ${b.tag}` : ""}`);
    for (const l of b.lines.slice(0, 10)) console.log(`    ${c.dim(l.slice(0, 7))} ${l.slice(8)}`);
    if (b.count > 10) console.log(c.dim(`    … 외 ${b.count - 10}개`));
    if (b.tag && (git("status", "--porcelain").stdout || "").trim()) { console.log(`  ${c.red("✗")} 커밋하지 않은 바뀜이 있어 올리지 않는다`); return 1; }
    const p = b.tag ? git("-c", "advice.detachedHead=false", "checkout", "--quiet", b.tag) : git("pull", "--ff-only", "--quiet");
    if (p.status) { console.log(`  ${c.red("✗")} 받지 못했다: ${(p.stderr || "").trim().split("\n")[0]}`); return 1; }
    console.log(`  ${c.green("✓")} ${version()} 로 올렸다`);
  }
  writeCheck({ at: Date.now(), count: 0 });
  if (argv.includes("--no-sync")) return 0;
  console.log("");
  const choice = loadChoice();
  return finish(await runInstall(choice), choice);
}

function readCheck() { try { return JSON.parse(fs.readFileSync(path.join(CACHE(), "check.json"), "utf8")); } catch { return null; } }
function writeCheck(v) { ensureDir(CACHE()); fs.writeFileSync(path.join(CACHE(), "check.json"), JSON.stringify(v)); }

// 셸을 열 때 부른다. 기다리게 하지 않는다: 기억한 결과만 보이고, 하루가 지났으면 뒤에서 새로 확인한다.
function cmdCheck(argv) {
  if (argv.includes("--refresh")) {
    const f = fetchAll();
    const b = f.status ? { error: "fetch" } : behind();
    if (!b.error) writeCheck({ at: Date.now(), count: b.count, tag: b.tag || null });
    return 0;
  }
  const last = readCheck();
  if (last?.count > 0) console.log(`${c.cyan("dotagents")}: ${last.tag ? `새 버전 ${last.tag}` : `새 커밋 ${last.count}개`}가 있다 · ${c.bold("dotagents update")}`);
  if (!last || Date.now() - last.at > DAY) {
    spawn(process.execPath, [fileURLToPath(import.meta.url), "check", "--refresh"], { detached: true, stdio: "ignore" }).unref();
  }
  return 0;
}

// 고른 에이전트·구성 요소만 점검한다. 고르지 않은 것은 「없음」이 맞다.
function cmdDoctor() {
  const ch = loadChoice();
  const args = [path.join(ROOT, "install.sh"), "--doctor", "--agents", ch.agents.join(","), "--components", ch.components.join(",")];
  return spawnSync("bash", args, { stdio: "inherit", env: { ...process.env, CC_DIR: ROOT } }).status ?? 1;
}

const HELP = `dotagents — 에이전트 환경 설치·업데이트

  dotagents install [--yes] [--agents a,b] [--components x,y] [--dry-run] [--force]
      고르는 화면을 띄우고 설치한다. --yes 면 지난번 고른 대로 바로 설치한다
      --force 면 기기에 있던 파일을 백업하고 바꾼다
  dotagents update [--no-sync]
      새 커밋을 보여 주고 받은 뒤 다시 동기화한다
  dotagents check
      새 버전이 있으면 한 줄 알린다. 셸 시작 때 쓴다. 늘 0 으로 끝난다
  dotagents doctor
      설치 상태를 점검한다`;

export async function main(argv) {
  // 명령 없이 옵션만 주면 install 이다(dotagents --force).
  const [cmd, ...rest] = !argv.length || (argv[0].startsWith("--") && argv[0] !== "--help") ? ["install", ...argv] : argv;
  if (cmd === "install") return cmdInstall(rest);
  if (cmd === "update") return cmdUpdate(rest);
  if (cmd === "check") return cmdCheck(rest);
  if (cmd === "doctor") return cmdDoctor();
  if (cmd === "help" || cmd === "-h" || cmd === "--help") { console.log(HELP); return 0; }
  console.error(`dotagents: 모르는 명령 ${cmd}\n\n${HELP}`);
  return 2;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
