#!/usr/bin/env node
// q: 리포마다 스펙 큐를 둔다. 큐는 ~/.queue/<리포>/ 의 폴더 셋이다.
//   todo/   할 일. 번호 순서로 꺼낸다. 이어 할 일(세션이 있는 일)이 먼저다.
//   inbox/  나에게. 맨 위 블록이 「## 결과」나 「## 질문」이다.
//   done/   끝.
// 큐가 봇이다. 상주하는 봇은 없다. tick 이 새로 나에게 온 카드마다 검토(`pi -p`, reviewer.md)를 한 번 띄운다.
// 검토는 q note 로 의견과 추천만 단다. 답하기, 끝내기, PR 올리기는 주인만 한다. 검토와 봇이 부르면 거절한다.
// 새 일 받기는 큐 창의 「＋ 새 일」이 그 기기에 여는 pi 탭이 한다(queue 스킬의 「스펙 넣기」).
// 상태는 파일이 어느 폴더에 있는지뿐이다. 러너(q tick)는 큐마다 일꾼을 WORKERS(10)개까지 함께 띄운다.
// 카드끼리 기대면 스펙에 `선행: <번호>` 줄을 쓴다. 선행 카드가 「끝」에 가야 시작한다.
// 여러 카드가 한 일이면 스펙에 `줄기: <토픽>` 줄을 쓴다. q watch 가 같은 토픽 카드를 한 묶음으로 보이고, q add 가 그 카드에 `기준 브랜치: stem/<토픽>` 줄을 써 넣는다.
// inbox 가 CAP(10)장이면 그 큐의 새 일을 시작하지 않는다. 일꾼은 tools/term 이 띄우는 Rex 블록(이름 q-…)에서 도는 `pi -p` 다.
import fs from "node:fs";
import tty from "node:tty";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as qstats from "./stats.mjs";
import { runTui, cellWidth, fit, groupsOf, queuesOf, queueLines, ciStale, judgeNow } from "./tui.mjs";
// 일꾼·검토·요약의 모델은 역할 파일(pi/model-roles.json)에서 고른다. 한도에 걸리면 pi 의 model-fallback 확장이 다음 모델로 잇는다.
import * as models from "../../pi/extensions/model-fallback/core.mjs";

const SELF_PATH = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF_PATH);
const HOME = () => guardHome(process.env.Q_HOME || path.join(os.homedir(), ".queue"));
// 시험의 지키는 장치(dotagents/370). Q_FORBID_HOME 에 실제 큐 폴더를 주면 그 폴더나 그 아래를 큐로 쓰려 할 때 바로 멈춘다.
// test_q.mjs 가 실제 ~/.queue 를 주고, 임시 HOME·Q_HOME 으로 돈다. 시험의 글이 실제 큐에 카드로 들어가지 않게 한다.
// 없는 경로는 있는 윗폴더까지 실제 경로로 풀고 나머지를 붙인다(macOS 의 /var → /private/var).
const realPathOr = (p) => { const a = path.resolve(p); try { return fs.realpathSync(a); } catch { const up = path.dirname(a); return up === a ? a : path.join(realPathOr(up), path.basename(a)); } };
function guardHome(h) {
  const forbid = process.env.Q_FORBID_HOME;
  if (!forbid) return h;
  const f = realPathOr(forbid), r = realPathOr(h);
  if (r === f || r.startsWith(f + path.sep)) {
    process.stderr.write(`q: 실제 큐 폴더 ${r} 를 쓰려 한다. 시험은 임시 Q_HOME 만 쓴다 (Q_FORBID_HOME=${forbid})\n`);
    process.exit(70);
  }
  return h;
}
// 시작하자마자 본다. 표준 입력을 읽거나 검사하기 전에 멈춰야 실제 큐 폴더를 가리킨 실행이 무엇도 하지 않는다.
if (process.env.Q_FORBID_HOME) HOME();
// 터미널은 tools/term(Rex 블록)으로만 다룬다. Q_TERM 을 주면 그 명령(시험의 가짜 term)을 부른다.
const TERM_MJS = path.resolve(HERE, "../term/term.mjs");
const TERM = () => (process.env.Q_TERM ? [process.env.Q_TERM] : [process.execPath, TERM_MJS]);
// 이 명령이 도는 Rex 블록. term 주소(블록 id)와 같은 꼴이다.
const myBlock = () => (process.env.REX_BLOCK ? process.env.REX_BLOCK.replace(/^block:/, "") : null);
const REVIEW = () => process.env.Q_REVIEW !== "0";
const SUMMARY = () => process.env.Q_SUMMARY !== "0";
// 러너가 규칙대로 하는 후속(잇기·돌려보내기·끝내기·pull). Q_AUTO=0 이면 하나도 하지 않는다.
const AUTO = () => process.env.Q_AUTO !== "0";
// 크루즈: 검토 봇이 주의 줄에 붙인 꼬리표대로 러너가 정해진 처리를 한다. Q_CRUISE=0 이면 하지 않는다.
// 자동 후속을 끄면(Q_AUTO=0) 크루즈도 하지 않는다. 크루즈만 끄려면 Q_CRUISE=0 을 준다.
const CRUISE = () => process.env.Q_CRUISE !== "0" && AUTO();
// 러너가 확인함을 쓰지 못한 결과를 chief 봇에 판정 맡긴다. Q_CHIEF=0 이면 하지 않는다.
const CHIEF = () => process.env.Q_CHIEF !== "0" && CRUISE();
const CAP = Number(process.env.Q_CAP || 10);
const WORKERS = Number(process.env.Q_WORKERS || 10);
const MAX_RUN_MS = Number(process.env.Q_MAX_RUN_MS || 4 * 3600 * 1000);
// 요약 일꾼은 보통 1~2분에 끝난다. 이만큼 지나도 블록이 살아 있으면 다음 tick 에 닫는다.
const SUMMARY_MAX_MS = Number(process.env.Q_SUMMARY_MAX_MS || 10 * 60e3);
const STOPS = 2;
const STATES = ["todo", "inbox", "done"];
const LABEL = { todo: "할 일", inbox: "나에게", done: "끝" };
const KIND = { "결과": "result", "질문": "question" };

const fail = (msg, code = 1) => { process.stderr.write(`q: ${msg}\n`); process.exit(code); };
const now = () => Date.now();
const stamp = (t = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
};
// context SCHEMA 시각 꼴: 이 기기 시간대의 초 단위 시각. 2026-12-01T13:42:05+09:00
const isoStamp = (t = new Date()) => {
  const p = (n) => String(Math.abs(n)).padStart(2, "0"), off = -t.getTimezoneOffset();
  return `${stamp(t).replace(" ", "T")}:${p(t.getSeconds())}${off < 0 ? "-" : "+"}${p(Math.trunc(off / 60))}:${p(off % 60)}`;
};

// ---------- 파일 ----------
const qdir = (q) => path.join(HOME(), q);
const sdir = (q, s) => path.join(qdir(q), s);
const rdir = (q) => path.join(qdir(q), ".run");
function ensure(q) { for (const s of [...STATES, ".run"]) fs.mkdirSync(path.join(qdir(q), s), { recursive: true }); }
function queues() {
  try { return fs.readdirSync(HOME(), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort(); }
  catch { return []; }
}
const idOf = (file) => (file.match(/^(\d+)-/) ?? [])[1] ?? null;
function files(q, s) {
  try { return fs.readdirSync(sdir(q, s)).filter((f) => f.endsWith(".md") && idOf(f)).sort((a, b) => Number(idOf(a)) - Number(idOf(b))); }
  catch { return []; }
}
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n"); };
const recPath = (q, id) => path.join(rdir(q), `${id}.json`);
const summaryPath = (q, id) => path.join(qdir(q), "summary", `${id}.html`);
// 요약 일꾼이 요약과 함께 짓는 짧은 이름 한 줄. 관제판 목록 한 줄에 쓴다.
const shortPath = (q, id) => path.join(qdir(q), "summary", `${id}.short`);
// 일꾼 기록은 카드마다 .run/<번호>.worker.json 이다. 2026-11-27 이전의 큐당 current.json 하나는 workers() 가 새 꼴로 옮긴다.
const wkPath = (q, id) => path.join(rdir(q), `${id}.worker.json`);
const legacyPath = (q) => path.join(rdir(q), "current.json");
// 읽기만 하는 명령(q watch)은 옛 꼴 기록을 옮기지 않고 그대로 읽는다.
let READONLY = false;
function workers(q) {
  const old = readJson(legacyPath(q));
  let legacy = null;
  if (old && old.id != null) {
    const f = STATES.flatMap((s) => files(q, s)).find((x) => Number(idOf(x)) === Number(old.id));
    const id = f ? idOf(f) : String(old.id);
    if (READONLY) legacy = { ...old, id };
    else if (!fs.existsSync(wkPath(q, id))) writeJson(wkPath(q, id), { ...old, id });
  }
  if (old && !READONLY) fs.rmSync(legacyPath(q), { force: true });
  let names = [];
  try { names = fs.readdirSync(rdir(q)); } catch {}
  const ids = names.map((n) => (n.match(/^(\d+)\.worker\.json$/) ?? [])[1]).filter(Boolean);
  const list = ids.map((id) => ({ ...readJson(wkPath(q, id), {}), id }));
  if (legacy && !ids.includes(legacy.id)) list.push(legacy);
  return list.sort((a, b) => Number(a.id) - Number(b.id)).filter((w) => w.terminal);
}
const workerOf = (q, id) => workers(q).find((w) => Number(w.id) === Number(id)) ?? null;
const notePath = (q, id) => path.join(rdir(q), `${id}.note.json`);
// 일꾼이 실행 중일 때 주인이 보낸 말. 실행이 끝나면 tick 이 답 블록으로 넣는다.
const sayPath = (q, id) => path.join(rdir(q), `${id}.say.json`);
const PR_URL = /https:\/\/github\.com\/[^\s)]+\/pull\/\d+/;
// 큐 창의 PR 단추(q pr --run)가 남기는 답 블록. 주인의 말이 아니라 일어난 일이다.
const EVENT_ANSWER = /^(PR 올림|머지함|머지 확인)/;
// 답을 보낸 이. 「## 답 · 시각 · 보낸 이」로 남는다. 주인의 큐 창(my-queue mod)과 관제판(q watch)은 Q_FROM=owner, chief 세션은 Q_FROM=chief 로 부른다.
// 없거나 모르는 값은 unknown 이다. 대화에는 주인·chief·러너로, unknown 과 옛 답은 지금처럼 「나」로 보인다.
const FROMS = ["owner", "chief", "runner"];
const senderOf = (v) => (FROMS.includes(v) ? v : "unknown");
const FROM = () => senderOf(process.env.Q_FROM);
const WHO_NAME = { owner: "주인", chief: "chief", runner: "러너" };
const whoName = (from) => WHO_NAME[from] ?? "나";

// 제목 아래 「## 결과·질문·답·자동 · 시각」 블록들. 파일 순서라 새 것이 위다. 다른 「## 」 머리가 나오면 스펙이다.
// 「## 자동」은 러너가 묻지 않고 한 일의 기록이다. 대화의 차례가 아니라 맨 위 블록을 정할 때는 빼고 본다(talkBlocks).
const talkBlocks = (text) => blocks(text).filter((b) => b.head !== "자동");
function blocks(text) {
  const lines = text.split("\n");
  const ti = lines.findIndex((l) => /^# /.test(l));
  const out = [];
  for (let i = ti + 1; i < lines.length; i++) {
    if (!/^## /.test(lines[i])) { if (out.length) out.at(-1).lines.push(lines[i]); continue; }
    const m = lines[i].match(/^## (결과|질문|답|자동)(?=\s|$)(.*)$/);
    if (!m) break;
    const t = m[2].match(/(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/);
    const from = m[1] === "답" ? (m[2].match(/·\s*(owner|chief|runner|unknown)\s*$/) ?? [])[1] ?? null : null;
    out.push({ head: m[1], at: t ? new Date(+t[1], +t[2] - 1, +t[3], +t[4], +t[5]).getTime() : null, from, lines: [] });
  }
  return out.map((b) => ({ head: b.head, at: b.at, from: b.from, body: b.lines.join("\n").trim() }));
}

// 파일 하나를 읽는다. 제목은 첫 「# 」 줄이다. 제목 아래 첫 「## 결과·질문·답」 블록이 맨 위 블록이다.
// PR 은 맨 위 블록부터 차례로 찾는다. 답이 맨 위에 와도 앞 결과의 PR 이 남는다.
function parse(text) {
  const lines = text.split("\n");
  const ti = lines.findIndex((l) => /^# /.test(l));
  const title = ti >= 0 ? lines[ti].slice(2).trim() : "";
  const all = blocks(text), bs = all.filter((b) => b.head !== "자동");
  const at = bs[0]?.head ?? null, body = bs[0]?.body ?? "";
  const summary = body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("|") && !l.startsWith("```")).slice(0, 3).join(" ");
  const pr = bs.map((b) => (b.body.match(PR_URL) ?? [])[0]).find(Boolean) ?? null;
  const repo = (text.match(/^리포:\s*(\S+)/m) ?? [])[1] ?? null;
  return { title, kind: KIND[at] ?? null, top: at, at: bs[0]?.at ?? null, summary, pr, repo, due: dueOf(text), questions: at === "질문" ? questions(body) : [], auto_top: all[0]?.head === "자동" };
}

// 「## 마감」 칸 아래 첫 줄의 시각. 「2026-11-28 18:00 KST」 꼴이다. 시간대가 없으면 KST, 시각이 없으면 그날 23:59 다.
function dueOf(text) {
  const m = text.match(/^## 마감[ \t]*\n(?:[ \t]*\n)*[ \t]*(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?[ \t]*(KST|UTC|Z|[+-]\d\d:?\d\d)?/m);
  if (!m) return null;
  const tz = !m[6] || m[6] === "KST" ? "+09:00" : m[6] === "UTC" || m[6] === "Z" ? "Z" : m[6].replace(/^([+-]\d\d)(\d\d)$/, "$1:$2");
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4] ?? "23"}:${m[5] ?? "59"}:00${tz}`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// 가장 새 「## 결과」 블록의 본문. 답이 맨 위에 와도 앞 결과를 본다. 없으면 null.
const resultOf = (text) => blocks(text).find((b) => b.head === "결과")?.body ?? null;
// 일꾼이 줄기 카드에서 묻지 않고 추천안으로 정한 줄. 결과에 「가정: <물었을 질문> → <고른 것> · 다른 선택지: <버린 것>」으로 쓴다.
// 가장 새 「## 결과」에서만 읽고 코드 블록 안 줄은 읽지 않는다(「결정:」·「머지:」 줄과 같은 규칙). 줄기 PR 본문과 그 카드의 결과가 이 목록을 모아 보인다.
const ASSUME_LINE = /^\s*(?:[-*]\s+)?가정\s*:\s*(\S.*?)\s*$/;
function assumptionsOf(text) {
  const res = resultOf(text);
  if (res == null) return [];
  const out = [];
  let fence = null;
  for (const l of res.split("\n")) {
    const f = (l.match(/^\s*(`{3,}|~{3,})/) ?? [])[1];
    if (f && (!fence || f[0] === fence)) { fence = fence ? null : f[0]; continue; }
    const m = !fence && l.match(ASSUME_LINE);
    if (m) out.push(m[1].replace(/\s+/g, " "));
  }
  return out;
}
// ---------- 결정 기록 ----------
// 일꾼이 결과에 쓴 「결정: <한 줄>」 줄. 주인이 카드를 끝으로 보내면(q ok, q pr --run 머지) ~/context/decisions/ 에 하나씩 남긴다.
// 답 블록 밑의 가장 새 일꾼 블록이 결과일 때만 읽는다. 질문이 더 새면 그 앞 결과의 결정은 확인한 것이 아니다. 코드 블록 안 줄은 읽지 않는다.
const CONTEXT = () => process.env.Q_CONTEXT || path.join(os.homedir(), "context");
const OWNER = () => process.env.Q_OWNER || (() => { try { return execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim() || "owner"; } catch { return "owner"; } })();
const DECISION_LINE = /^\s*(?:[-*]\s+)?결정\s*:\s*(\S.*?)\s*$/;
function decisionsOf(text) {
  const b = talkBlocks(text).find((x) => x.head !== "답");
  if (b?.head !== "결과") return [];
  const out = [];
  let fence = false;
  for (const l of b.body.split("\n")) {
    if (/^\s*```/.test(l)) { fence = !fence; continue; }
    const m = !fence && l.match(DECISION_LINE);
    if (m) out.push(m[1].replace(/\s+/g, " "));
  }
  return out;
}
// 큐 이름의 프로젝트: ~/<큐> 폴더를 context 의 mappings.yaml 로 판정한다(ctx project). 못 정하면 까닭을 돌려준다.
function queueProject(q) {
  const bin = path.join(CONTEXT(), "bin", "ctx");
  if (!fs.existsSync(bin)) return { why: `${CONTEXT()} 에 bin/ctx 가 없다` };
  const r = spawnSync(process.execPath, [bin, "project", path.join(os.homedir(), q)], { encoding: "utf8", timeout: 10000 });
  const p = r.status === 0 ? r.stdout.trim() : "";
  if (/^[A-Za-z0-9._-]+$/.test(p)) return { project: p };
  const err = String(r.stderr || r.error?.message || "").trim().split("\n")[0];
  return { why: err === "unmapped" ? `~/${q} 가 mappings.yaml 에 없다` : `ctx project 실패: ${err || `종료 코드 ${r.status}`}` };
}
// 결정 줄마다 파일 하나: <확인한 날>-<큐>-<번호>.md, 둘째부터 -2, -3. confirmed_at 에 확인한 시각을 남긴다. 같은 카드의 같은 문장이 이미 있으면 다시 쓰지 않는다.
// 카드를 끝으로 보내는 일은 막지 않는다. 결정 줄이 없으면 null, 있으면 { made, kept, warning }.
function recordDecisions(it, text) {
  const lines = decisionsOf(text);
  if (!lines.length) return null;
  const src = `${it.queue}/${it.id}`;
  const { project, why: unknown } = queueProject(it.queue);
  // 남기지 못한 사실을 앞에 둔다. q watch 는 이 줄을 입력 자리 구분선에 쓰고, 좁으면 끝이 잘린다.
  if (!project) return { made: [], kept: 0, warning: `경고: 결정 ${lines.length}개를 남기지 않았다. 큐 ${it.queue} 의 프로젝트를 정하지 못했다: ${unknown}` };
  try {
    const dir = path.join(CONTEXT(), "decisions");
    fs.mkdirSync(dir, { recursive: true });
    const seen = new Set();
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".md"))) {
      const t = fs.readFileSync(path.join(dir, f), "utf8");
      const s = (t.match(/^source:\s*"?([^"\n]+?)"?\s*$/m) ?? [])[1], h = (t.match(/^# (.+)$/m) ?? [])[1];
      if (s && h) seen.add(`${s}\n${h.trim()}`);
    }
    // 날짜와 확인 시각은 같은 순간에서 떼어 낸다. 한 카드의 결정은 같은 시각이고 ctx 가 -2, -3 순서로 세운다.
    const t = new Date(), date = stamp(t).slice(0, 10), at = isoStamp(t), base = `${date}-${it.queue}-${it.id}`, made = [];
    let kept = 0, n = 1;
    for (const line of lines) {
      if (seen.has(`${src}\n${line}`)) { kept++; continue; }
      seen.add(`${src}\n${line}`);
      let id;
      do { id = n === 1 ? base : `${base}-${n}`; n++; } while (fs.existsSync(path.join(dir, `${id}.md`)));
      const fm = ["---", "type: decision", `id: ${id}`, `project: ${project}`, `date: ${date}`, "status: accepted", `confirmed_by: ${OWNER()}`, `confirmed_at: ${at}`, `source: ${src}`, "---"];
      fs.writeFileSync(path.join(dir, `${id}.md`), [...fm, `# ${line}`, "", `카드: ${src} ${it.title}`, ""].join("\n"));
      made.push(id);
    }
    return { made, kept, warning: null };
  } catch (e) { return { made: [], kept: 0, warning: `경고: 결정을 남기지 못했다. ${why(e)}` }; }
}
function decisionNote(d) {
  if (!d) return null;
  if (d.warning) return d.warning;
  const dir = path.join(CONTEXT(), "decisions").replace(new RegExp(`^${os.homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=/)`), "~");
  return `결정 ${d.made.length}개를 ${dir}/ 에 남겼다${d.made.length ? `: ${d.made.join(", ")}` : ""}${d.kept ? ` (같은 결정 ${d.kept}개는 이미 있다)` : ""}`;
}

// 스펙 원문: 제목과 맨 위 결과·질문·답 블록을 뺀 나머지. 이것이 바뀌면 요약이 옛 것이다.
function specBody(text) {
  const lines = text.split("\n");
  const ti = lines.findIndex((l) => /^# /.test(l));
  let i = ti + 1;
  while (i < lines.length && !(/^## /.test(lines[i]) && !/^## (결과|질문|답|자동)(?=\s|$)/.test(lines[i]))) i++;
  return [lines[ti] ?? "", ...lines.slice(i)].join("\n").trim();
}
const hashOf = (body) => crypto.createHash("sha256").update(body).digest("hex").slice(0, 16);

// 결과 블록의 「완료 조건:」 목록에 증거가 있는가. [x] 줄이 하나도 없거나, [x] 줄의 「 · 」 뒤가 비었으면 "none" 이다.
function evidenceOf(body) {
  const lines = body.split("\n");
  const i = lines.findIndex((l) => /^\s*완료 조건\s*:?\s*$/.test(l));
  if (i < 0) return "none";
  const done = [];
  for (const l of lines.slice(i + 1)) {
    if (!/^\s*-\s*\[/.test(l)) break;
    const m = l.match(/^\s*-\s*\[[xX]\](.*)$/);
    if (m) done.push(m[1]);
  }
  if (!done.length) return "none";
  return done.every((r) => r.includes("·") && r.slice(r.indexOf("·") + 1).trim()) ? "ok" : "none";
}
// 결과 블록의 「완료 조건:」 목록 수. total 조건 수, ok 는 [x] 이고 「 · 」 뒤 증거가 있는 수다. 관제판 점검 칸의 「증거 n/n」이다.
function evidenceCount(body) {
  const lines = body.split("\n");
  const i = lines.findIndex((l) => /^\s*완료 조건\s*:?\s*$/.test(l));
  let total = 0, ok = 0;
  if (i >= 0) for (const l of lines.slice(i + 1)) {
    if (!/^\s*-\s*\[/.test(l)) break;
    total++;
    const m = l.match(/^\s*-\s*\[[xX]\](.*)$/);
    if (m && m[1].includes("·") && m[1].slice(m[1].indexOf("·") + 1).trim()) ok++;
  }
  return { ok, total };
}

// 「## 질문」 블록을 객관식 질문으로 읽는다. 「### 이름」 하나가 질문 하나다. 없으면 블록 전체가 질문 하나다.
// 선택지 줄: 「- A: 선택지 · 까닭 (추천)」. 「(끝)」이 붙은 선택지를 고르면 답 대신 끝으로 보낸다.
// 코드 펜스(```·~~~) 안의 그림·예시는 질문이나 선택지로 읽지 않는다.
function questions(body) {
  if (!body) return [];
  const rawLines = body.split("\n");
  const fenceOf = (l) => (l.match(/^\s*(`{3,}|~{3,})/) ?? [])[1]?.[0] ?? null;
  let hasHead = false, f0 = null;
  for (const l of rawLines) {
    const fc = fenceOf(l);
    if (fc && (!f0 || fc === f0)) { f0 = f0 ? null : fc; continue; }
    if (!f0 && /^### /.test(l)) { hasHead = true; break; }
  }
  const parts = [];
  if (hasHead) {
    let cur = null, fence = null;
    for (const l of rawLines) {
      const fc = fenceOf(l);
      if (fc && (!fence || fc === fence)) { fence = fence ? null : fc; cur?.lines.push(l); continue; }
      const hm = !fence && l.match(/^### (.*)$/);
      if (hm) { cur = { label: hm[1].trim(), lines: [] }; parts.push(cur); }
      else cur?.lines.push(l);
    }
  } else parts.push({ label: "", lines: rawLines });
  return parts.map(({ label, lines }) => {
    const options = [], prompt = [];
    let rec = null, fence = null;
    for (const l of lines) {
      const fc = fenceOf(l);
      if (fc && (!fence || fc === fence)) { fence = fence ? null : fc; continue; }
      if (fence) continue;
      const r = l.match(/^\s*추천\s*([A-Z])\b/);
      if (r) { rec = r[1]; continue; }
      const m = l.match(/^\s*(?:[-*]\s*)?([A-Z])[:.)]\s+(.+)$/);
      if (m) {
        let text = m[2].trim();
        const flag = (w) => new RegExp(`\\(${w}\\)`).test(text);
        const o = { key: m[1], rec: flag("추천"), end: flag("끝") };
        text = text.replace(/\s*\((추천|끝)\)/g, "").trim();
        const [lab, ...d] = text.split(" · ");
        options.push({ key: o.key, label: lab.trim(), desc: d.join(" · ").trim(), rec: o.rec, end: o.end });
      } else if (l.trim() && !options.length) prompt.push(l.trim());
    }
    if (rec) for (const o of options) o.rec = o.key === rec;
    return { label, prompt: prompt.join(" "), options };
  }).filter((q) => q.prompt || q.options.length);
}

function itemWithText(q, s, file) {
  const p = path.join(sdir(q, s), file);
  const text = fs.readFileSync(p, "utf8");
  const st = fs.statSync(p);
  return { it: { queue: q, id: idOf(file), state: s, file: p, mtime: st.mtimeMs, ...parse(text) }, text };
}
function item(q, s, file) {
  return itemWithText(q, s, file).it;
}

// 「큐/번호」나 「번호」로 찾는다. 번호만 주면 이 기기에서 하나여야 한다.
function find(ref, states = STATES) {
  if (!ref) fail("번호를 준다. 예: q ok myrepo/010");
  const [q, id] = ref.includes("/") ? ref.split("/") : [null, ref];
  const n = Number(id);
  const hits = [];
  for (const qq of q ? [q] : queues()) for (const s of states) for (const f of files(qq, s)) if (Number(idOf(f)) === n) hits.push(item(qq, s, f));
  if (!hits.length) fail(`${ref} 를 찾지 못했다${states.length < 3 ? ` (${states.map((s) => LABEL[s]).join("·")})` : ""}.`);
  if (hits.length > 1) fail(`${ref} 가 여러 큐에 있다: ${hits.map((h) => `${h.queue}/${h.id}`).join(", ")}. 큐/번호로 준다.`);
  return hits[0];
}
// 큐와 번호로 찾는다. 없으면 null 이다. 관제판처럼 끝나면 안 되는 곳이 쓴다.
function findItem(q, id) {
  for (const s of STATES) for (const f of files(q, s)) if (Number(idOf(f)) === Number(id)) return item(q, s, f);
  return null;
}

// 카드가 나에게를 떠나거나 새로 오면 봇 의견과 알림 표시를 지운다. 다음에 오면 새로 알리고 새로 본다.
function move(it, to) {
  const dst = path.join(sdir(it.queue, to), path.basename(it.file));
  fs.renameSync(it.file, dst);
  if (to !== it.state) logEvent({ q: it.queue, id: it.id, kind: "move", from: it.state, to });
  // 끝으로 옮긴 때를 파일 시각에 남긴다. 관제판은 끝난 지 1시간 안인 카드만 목록에 둔다. 옮기기만 하면 시각이 그대로다.
  if (to === "done" && to !== it.state) { const t = new Date(); fs.utimesSync(dst, t, t); }
  if (to !== it.state) {
    fs.rmSync(notePath(it.queue, it.id), { force: true });
    const rp = recPath(it.queue, it.id), rec = readJson(rp);
    // 끝에 간 때를 남긴다. 말을 걸어 나에게로 돌아와도 뒤 카드의 선행은 끝난 것으로 본다(doneIds).
    // 검토를 띄운 표시는 지운다. 다시 오면 또 본다. 판정 기록은 그 결과에 붙어 남는다(판정 게이트).
    // 이 기록 전에 끝에 간 카드는 done_at 이 없다. 끝을 떠날 때 남긴다.
    if (rec?.review || to === "done" || it.state === "done") {
      const next = { ...(rec ?? {}) }, v = verdictOnly(next.review);
      if (v) next.review = v; else delete next.review;
      if (to === "done") next.done_at = now();
      else if (it.state === "done") next.done_at ??= it.mtime ?? now();
      writeJson(rp, next);
    }
  }
  return { ...it, state: to, file: dst };
}

// 선행이 끝난 카드 번호: 끝에 있거나 한 번 끝에 간 적이 있다(rec.done_at). 머지한 일은 말을 걸어 나에게로 돌아와도 머지한 그대로다.
// 예: 카드가 선행 카드의 쌓인 말로 나에게로 돌아간 뒤, 일하는 중에 받은 답을 넣고 할 일에서 다시 뜨지 않았다.
function doneIds(q) {
  const ids = new Set(files(q, "done").map((f) => Number(idOf(f))));
  for (const s of ["todo", "inbox"]) for (const f of files(q, s)) if (readJson(recPath(q, idOf(f)))?.done_at) ids.add(Number(idOf(f)));
  return ids;
}

// ---------- 판정 게이트 ----------
// 검토가 q note 로 단 의견의 첫 줄 「판정: …」을 .run/<번호>.json 의 review.verdict 에도 남긴다. 의견 파일은 답을 보내면 지워지지만 판정은 남는다.
// 최신 결과에 단 판정(review.hash 가 그 결과의 해시)이 주의 N·다시 맡길 것·검토 못 함이면 q check 확인함과 q pr --run 머지를 거절한다.
// 지나가는 길은 q check <카드> 확인함 --ack "<주의마다 어떻게 했는지>" 하나다. 끌 수 없다. 「주의」를 읽지 않고 머지하는 일을 막는다.
const HOLD_VERDICT = /^(주의|다시 맡길 것|검토 못 함)/;
const VERDICT_KEYS = ["verdict", "cautions", "verdict_at", "hash"];
const verdictOnly = (review) => {
  const v = Object.fromEntries(VERDICT_KEYS.filter((k) => review?.[k] !== undefined).map((k) => [k, review[k]]));
  return Object.keys(v).length ? v : null;
};
// 의견 글의 판정. 첫 줄이 「판정: …」이 아니면 null. cautions 는 「주의:」 줄이고, 없으면 추천을 밴 나머지 줄이다.
function verdictOf(text, res) {
  const lines = text.trim().split("\n");
  const m = lines[0].match(/^\s*판정\s*:\s*(.+?)\s*$/);
  if (!m) return null;
  const rest = lines.slice(1).map((l) => l.trimEnd()).filter((l) => l.trim());
  const marked = rest.filter((l) => /^\s*(?:[-*]\s*)?주의(?:\s*\d+)?\s*:/.test(l));
  return { verdict: m[1], cautions: marked.length ? marked : rest.filter((l) => !/^\s*추천\s*:/.test(l)).slice(0, 5), verdict_at: now(), hash: res == null ? null : hashOf(res) };
}
// 의견을 달고 판정을 기록에 남긴다. 새 의견이 앞 의견과 판정을 바꾼다.
function setNote(it, text, picks = {}) {
  writeJson(notePath(it.queue, it.id), { at: now(), text, picks });
  const v = verdictOf(text, resultOf(fs.readFileSync(it.file, "utf8")));
  const rp = recPath(it.queue, it.id), rec = readJson(rp, {}), review = { ...(rec.review ?? {}) };
  for (const k of VERDICT_KEYS) delete review[k];
  writeJson(rp, { ...rec, review: { ...review, ...(v ?? {}) } });
  logEvent({ q: it.queue, id: it.id, kind: "note", to: v?.verdict ?? null, ref: v?.hash ?? null });
}
// 최신 결과에 남은 주의. 없거나 --ack 로 넘겼으면 null.
function cautionOf(text, rec) {
  const v = rec?.review;
  if (!v?.verdict || !HOLD_VERDICT.test(v.verdict) || v.hash == null) return null;
  const res = resultOf(text);
  if (res == null || hashOf(res) !== v.hash) return null;
  // 넘긴 판정과 같은 판정이어야 한다. 같은 결과에 새 검토가 주의를 다시 달면 다시 넘긴다.
  const ck = rec.check;
  if (ck?.verdict === "확인함" && ck.ack && ck.hash === v.hash && ck.acked === v.verdict && ck.ack_for === v.verdict_at) return null;
  return { verdict: v.verdict, lines: v.cautions ?? [], at: v.verdict_at };
}

// 주의가 모두 [통합](배포 뒤에만 확인)인가. 그런 주의는 주인이 관제판 m 한 번으로 넘기고 머지할 수 있다.
const deployOnly = (c) => Boolean(c?.lines?.length) && c.lines.every((l) => tagOf(l) === "deploy");
// 주의를 넘기고 확인함을 남긴다. q check --ack 와 q pr --run --ack 가 같이 쓴다.
function ackCheck(it, c, ack, head, memo) {
  const rp = recPath(it.queue, it.id);
  writeJson(rp, { ...readJson(rp, {}), check: { verdict: "확인함", memo, at: new Date().toISOString(), head, hash: hashOf(resultOf(fs.readFileSync(it.file, "utf8"))),
    ack, acked: c.verdict, ack_for: c.at ?? null } });
  logEvent({ q: it.queue, id: it.id, kind: "check", to: "확인함", head, ref: hashOf(resultOf(fs.readFileSync(it.file, "utf8"))), text: memo });
  prepend(it.file, "답", `주의 확인 (${c.verdict}): ${ack}`);
}

// 검토(Q_ROLE=review)와 봇(BOT_ID)이 부르면 거절한다. 일부러 지우면 지나가므로 실수를 막는 턱이다.
function ownerOnly(what) {
  // chief 봇은 주인 세션이다. 머지 같은 일은 chief 스킬대로 주인 승인을 받은 뒤에 한다.
  const who = process.env.Q_ROLE === "review" ? "검토는" : process.env.BOT_ID && process.env.BOT_ID !== "chief" ? "봇은" : null;
  if (who) fail(`${who} ${what}. 의견은 \`q note <큐/번호> [--pick 질문=글자] < 의견.md\` 로 단다.`);
}
// 일꾼(Q_WORKER)은 q done·q ask 까지만 한다. 끝내기·머지·확인 기록·예약을 부르면 거절한다.
function noWorker(what) {
  if (process.env.Q_WORKER) fail(`일꾼은 ${what}. 결과는 q done, 질문은 q ask 로 낸다.`);
}
function noReviewer(what) {
  if (process.env.Q_ROLE === "review") fail(`검토는 ${what}. 의견은 q note 로 단다.`);
}

// ---------- 전이 로그 ----------
// 카드 상태가 바뀔 때마다 <Q_HOME>/.events.jsonl 에 한 줄을 덧붙인다. 기기마다 한 파일이다. q 만 쓰고 q2d 는 읽기만 한다.
// seq 는 줄 번호(1부터)다. 적는 쪽은 번호를 매기지 않는다. 그래서 이 파일은 자르거나 다시 쓰지 않는다.
// 줄: { at, who, q, id, kind, from?, to?, head?, ref?, text? }. 본문·대화 원문은 적지 않는다. 상세는 카드 파일을 본다.
//   n: add·propose 가 만든 카드에 처음부터 든 블록 수. 대조 스크립트가 이 블록들을 그 줄로 센다.
//   kind: add·propose(카드 생김) · move(폴더 이동) · block(제목 아래 블록, head 는 결과·질문·답·자동) · edit(결과 본문 고침) · check(확인 기록)
//         ci(CI 상태 바뀜) · conflict(PR 충돌로 바뀜) · note(검토 판정) · reserve·unreserve(머지 예약) · worker_start·worker_stop
const eventsPath = () => path.join(HOME(), ".events.jsonl");
// 러너(q tick)가 하는 일은 runner 다. 나머지는 실행 환경으로 정한다.
let ACTOR = null;
function actor() {
  if (ACTOR) return ACTOR;
  if (process.env.Q_ROLE) return process.env.Q_ROLE;
  if (process.env.Q_WORKER) return "worker";
  if (FROM() !== "unknown") return FROM();
  if (process.env.BOT_ID === "chief") return "chief";
  return process.env.Q_ITEM ? "talk" : "unknown";
}
const oneLine = (s, n = 80) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// 한 줄을 write 한 번으로 덧붙인다(O_APPEND). 여러 프로세스가 같이 적어도 줄이 섞이지 않는다. 못 적어도 명령은 계속한다.
function logEvent(e) {
  const row = { at: new Date().toISOString(), who: actor(), q: e.q ?? null, id: e.id == null ? null : String(e.id), kind: e.kind };
  for (const k of ["from", "to", "head", "ref", "n"]) if (e[k] != null) row[k] = e[k];
  if (e.text) row.text = oneLine(e.text);
  try { fs.mkdirSync(HOME(), { recursive: true }); fs.appendFileSync(eventsPath(), JSON.stringify(row) + "\n"); }
  catch (err) { process.stderr.write(`q: 전이 로그를 적지 못했다: ${err.message}\n`); }
}
// 블록 한 줄 요약. 주인·일꾼의 말은 적지 않는다. 러너·chief 가 쓴 것과 질문 제목(### …)만 적는다.
function blockText(head, body, who) {
  const lines = String(body).split("\n").map((l) => l.trim()).filter(Boolean);
  if (head === "질문") return (lines.find((l) => /^###\s/.test(l)) ?? "").replace(/^###\s*/, "");
  return head === "자동" || who === "runner" || who === "chief" ? lines[0] ?? "" : "";
}
const cardOfFile = (file) => ({ q: path.basename(path.dirname(path.dirname(file))), id: idOf(path.basename(file)) });

// 제목 줄 바로 아래에 블록을 넣는다. 가장 새 블록이 맨 위다. 답 블록은 제목 끝에 보낸 이를 단다.
function prepend(file, head, body, from = FROM()) {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const ti = lines.findIndex((l) => /^# /.test(l));
  const block = [`## ${head} · ${stamp()}${head === "답" ? ` · ${senderOf(from)}` : ""}`, "", body.trim(), ""];
  lines.splice(ti + 1, 0, "", ...block);
  const out = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  fs.writeFileSync(file, out);
  // 결과 블록은 q ls 의 result_hash 와 같은 해시를 근거로 단다.
  logEvent({ ...cardOfFile(file), kind: "block", head, ...(head === "결과" ? { ref: hashOf(resultOf(out)) } : {}), text: blockText(head, body, actor()) });
}

function slug(t) {
  return t.normalize("NFC").replace(/[\/\\:*?"<>|#`]/g, " ").trim().replace(/\s+/g, "-").slice(0, 40).replace(/-+$/, "") || "item";
}
function nextId(q) {
  let max = 0;
  for (const s of STATES) for (const f of files(q, s)) max = Math.max(max, Number(idOf(f)));
  return String(max + 10).padStart(3, "0");
}

// process.stdin 을 건드리지 않는다. 건드리면 Node 가 파이프인 fd 0 을 non-blocking 으로 바꿔
// 부모가 아직 쓰지 않았을 때 readFileSync(0) 가 EAGAIN 을 내고, 예전에는 그것을 빈 글로 삼켰다.
// 조각씩 EOF 까지 읽고, 물려받은 fd 가 non-blocking 이라 EAGAIN 이 나면 잠깐 기다려 다시 읽는다.
const stdinIsTTY = () => tty.isatty(0);
function stdinText() {
  if (stdinIsTTY()) return "";
  const parts = [], buf = Buffer.alloc(65536), wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    let n;
    try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) {
      if (e.code === "EAGAIN") { Atomics.wait(wait, 0, 0, 10); continue; }
      break; // 닫혔거나 읽을 수 없는 입력은 예전처럼 거기까지다
    }
    if (n === 0) break;
    parts.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(parts).toString("utf8");
}

// 지금 폴더의 리포 이름. 워크트리면 원래 리포 이름이다.
function repoQueue(cwd = process.cwd()) {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return path.basename(path.dirname(common));
  } catch { return null; }
}

function flags(args, spec) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (spec[k] === Boolean) out[k] = true;
      else if (spec[k] === String) out[k] = args[++i];
      else if (spec[k] === Array) out[k] = [...(out[k] ?? []), args[++i]];
      else fail(`모르는 옵션: ${a}`);
    } else out._.push(a);
  }
  return out;
}

// ---------- 러너 ----------
// term 에 넘기는 환경. 띄운 블록이 이 블록을 자기 것으로 알지 않게 REX_BLOCK 은 뺀다.
const termEnv = () => { const env = { ...process.env }; delete env.REX_BLOCK; return env; };
function term(args, { timeout = 20000 } = {}) {
  const [bin, ...pre] = TERM();
  return execFileSync(bin, [...pre, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout, env: termEnv() });
}
// 터미널이 살아 있는가. 없는 블록(term exit 3)이면 죽었다. 그 밖에 읽지 못하면(없는 명령, 시간 초과, rex 없음 127, 다른 오류) unknown 을 돌려준다.
// 예: 러너가 첫 일꾼 터미널을 읽지 못한 오류를 죽음으로 보고 같은 세션에 「계속」을 띄웠다. 「계속」을 띄우는 쪽은 unknown=true 로 부른다.
function alive(terminal, unknown = false) {
  if (!terminal) return false;
  try { return JSON.parse(term(["get", terminal, "--json"])).state === "live"; }
  catch (e) { return e.status === 3 ? false : unknown; }
}
const sessionId = (q, id) => `q-${q}-${id}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-");

// 같은 세션의 pi 프로세스가 살아 있는가. 살아 있으면 그 pid 를, 아니면 null 을 준다. 터미널 백엔드(Rex·Herdr·손으로 띄운 창)와 상관없이 본다.
// pi 는 프로세스 이름을 「pi」로 바꿔 ps 로는 --session-id 를 못 읽는다. 그래서 두 기록을 본다.
//   ① q 가 띄울 때 셸이 exec 직전에 남긴 .run/<세션>.pid (그 셸 pid 가 곧 pi pid). MAX_RUN_MS 보다 오래된 것은 pid 재사용으로 보고 안 본다.
//   ② pi-sessions 확장이 남기는 <pi 집>/pi-sessions/<pid>.json 의 id. q 밖에서 띄운 pi 도 잡는다.
const pidPath = (q, session) => path.join(rdir(q), `${session}.pid`);
const piDir = () => process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
function sessionPid(q, session) {
  const pf = pidPath(q, session);
  try {
    if (now() - fs.statSync(pf).mtimeMs < MAX_RUN_MS) {
      const pid = Number(fs.readFileSync(pf, "utf8").trim());
      if (pidAlive(pid)) return pid;
    }
    if (!READONLY) fs.rmSync(pf, { force: true });
  } catch {}
  const dir = path.join(piDir(), "pi-sessions");
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch {}
  for (const n of names) {
    const r = readJson(path.join(dir, n));
    if (r?.id === session && pidAlive(Number(r.pid))) return Number(r.pid);
  }
  return null;
}
const cardPid = (q, id) => sessionPid(q, readJson(recPath(q, id))?.session ?? sessionId(q, id));

// ---------- 환경 메모 ----------
// 큐마다 ~/.queue/<큐>/ENV.md 에 카드 사이에 남길 환경 사실을 둔다. 접속법, 막힌 자원, 계정 파일 경로 같은 것이다.
// 일꾼과 답하는 실행을 띄울 때 그 내용을 첫 말 끝에 붙인다. 같은 큐의 카드들이 같은 것을 저마다 다시 찾지 않게 한다.
// 비밀처럼 보이는 줄은 받지 않는다. 비밀은 그 값이 든 파일 경로만 적는다.
const envPath = (q) => path.join(qdir(q), "ENV.md");
const envText = (q) => { try { return fs.readFileSync(envPath(q), "utf8").trim(); } catch { return ""; } };
const withEnv = (q, text) => { const e = envText(q); return e ? `${text}\n\n큐 환경 메모 ${envPath(q)}:\n${e}` : text; };
const SECRETS = [[/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{6,}/, "sk- 키"], [/password\s*=/i, "password="], [/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/i, "Bearer 토큰"]];
// 40자 넘게 이어진 글자 덩이 중 글자와 숫자가 섞이고 대·소문자·숫자가 자주 바뀌면 무작위 문자열로 본다. 파일 이름(낱말-낱말-숫자)은 잘 바뀌지 않는다.
function secretIn(line) {
  for (const [re, what] of SECRETS) if (re.test(line)) return what;
  const kind = (c) => (/[a-z]/.test(c) ? 1 : /[A-Z]/.test(c) ? 2 : /\d/.test(c) ? 3 : 0);
  for (const [run] of line.matchAll(/[A-Za-z0-9+=_-]{41,}/g)) {
    const cs = [...run].filter(kind);
    let turns = 0;
    for (let i = 1; i < cs.length; i++) if (kind(cs[i]) !== kind(cs[i - 1])) turns++;
    if (/[A-Za-z]/.test(run) && /\d/.test(run) && turns / cs.length >= 0.3) return "40자 넘는 무작위 문자열";
  }
  return null;
}

// last 는 직전 실행의 마지막 화면 줄이다. 주면 그 줄을 넣어 잇는다(자동 후속 ①).
const resumeText = (last) => `직전 실행이 결과 없이 끝났다: ${last}. 하던 데서 잇는다.`;
// 체크포인트 실험(2026-12-12): 일꾼이 plan_graph 노드를 넘길 때마다 .ckpt/<번호>.json 에
// { node, done_when, evidence, at } 을 덮어쓴다(worker.md 4단계). 러너는 「계속」 말에 그 내용을 붙여
// 재시작한 일꾼이 어디까지 했는지 다시 추론하지 않고 같은 노드부터 잇게 한다.
// 파일이 없거나 깨졌거나 node 가 비면 빈 문자열이라 지금처럼 화면 줄만으로 잇는다. 제어 문자는 지운다.
const ckptPath = (q, id) => path.join(qdir(q), ".ckpt", `${id}.json`);
function ckptText(q, id) {
  const c = readJson(ckptPath(q, id));
  const one = (v) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) : "");
  if (!c || !one(c.node)) return "";
  const parts = [`일꾼이 남긴 체크포인트: 노드 「${one(c.node)}」`];
  if (one(c.done_when)) parts.push(`done_when: ${one(c.done_when)}`);
  if (one(c.evidence)) parts.push(`evidence: ${one(c.evidence)}`);
  if (one(c.at)) parts.push(`at: ${one(c.at)}`);
  const text = `${parts.join(" · ")}. 이 노드부터 잇는다. 끝난 노드는 다시 하지 않는다. `;
  // 말은 프로세스 인자로 나가 ps 에 보인다. 비밀처럼 보이는 값이 있으면 붙이지 않는다.
  return secretIn(text) ? "" : text;
}
function message(it, rec, cont, last = null) {
  const where = `큐 ${it.queue} · 번호 ${it.id} · 파일 ${it.file}`;
  if (cont) return `계속한다. ${ckptText(it.queue, it.id)}${last != null ? `${resumeText(last)} ` : ""}${where}. 파일을 다시 읽고 남은 일을 끝낸다. 끝나면 \`q done\` 이나 \`q ask\` 를 부른다.`;
  if (rec?.launches) return `이어서 한다. ${where}. 파일 맨 위 블록부터 읽는다. 「## 답」은 주인의 답이다.`;
  return `큐 파일 하나를 맡는다. ${where}. 파일 전체가 스펙이다.`;
}

// 역할의 모델을 고른다. { model } · { wait } (해제가 30분 안) · { none } (쓸 모델 없음) 이다.
// 처음부터 건너뛴 한도 모델은 로그에 「<모델> 한도 → <새 모델>」로 남긴다. 역할 파일을 읽지 못하면 모델을 주지 않는다(pi 기본 모델).
function modelFor(role) {
  let r;
  try { r = models.pick(role); } catch (e) { return { role, model: null, note: why(e) }; }
  for (const l of models.skipLines(r)) models.log(l);
  return r;
}
const blockedLine = (m) => (m.wait ? models.waitLine(m) : m.none ? models.noneLine(m) : null);

// 일꾼 블록을 두는 Rex 세션. 주인이 보는 세션에 탭이 생기지 않게 따로 둔다. 없으면 term 이 만든다.
const WORKER_SESSION = "q-workers";

// pi -p 하나를 term 으로 Rex 블록(보이는 창을 가로채지 않는다)에 띄운다. 일꾼과 검토가 같이 쓴다. 띄운 터미널 주소를 돌려준다.
// role 이 있으면 AGENT_MODEL_ROLE 로 넘긴다. 고른 모델이 있으면 --model 로 준다.
// report 를 주면 돌다가 쓸 모델이 없어 멈출 때 확장이 그 파일에 까닭 한 줄을 적는다.
function start(it, { env, session, prompt, text, name, labels, role, model, report }) {
  const shell = process.env.SHELL || "/bin/sh";
  // 셸 pid 를 .run/<세션>.pid 에 남기고 exec 한다. env 와 pi 도 exec 라 그 pid 가 pi 의 pid 다. sessionPid 가 읽는다.
  const pf = pidPath(it.queue, session);
  fs.mkdirSync(path.dirname(pf), { recursive: true });
  const argv = [shell, "-lic", 'printf "%s\\n" "$$" > "$1"; shift; exec "$@"', "sh", pf, "env", "-u", "BOT_ID", ...env, ...(role ? [`AGENT_MODEL_ROLE=${role}`] : []), ...(report ? [`AGENT_MODEL_REPORT=${report}`] : []), `Q_HOME=${HOME()}`,
    "pi", "-p", "--session-id", session, "--append-system-prompt", path.join(HERE, prompt), ...(model ? ["--model", model] : []), text];
  const tag = name.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
  const started = JSON.parse(term(["run", "--name", tag, "--cwd", os.homedir(), "--session", WORKER_SESSION, ...labels.flatMap((l) => ["--label", l]), "--json", "--", ...argv]));
  return started.address ?? started.terminal ?? null;
}

// ---------- 줄기 가지 ----------
// 스펙의 「기준 브랜치: <가지>」 줄. 줄기 카드는 통합 가지에 PR 을 모았다가 q land 로 기본 브랜치에 한 번에 넣는다.
// 머지할 때마다 배포되는 리포에서 줄기를 한 번에 배포하려고 쓴다. 선행의 「끝」은 그 가지에 머지한 것이다.
const baseOf = (text) => (text.match(/^기준 브랜치:[ \t]*(\S+)/m) ?? [])[1] ?? null;
// 스펙의 「줄기: <토픽>」 줄. 카드를 넣는 사람이 정한다. q watch 가 같은 토픽 카드를 한 묶음으로 보이고 머리줄에 이 토픽을 쓴다.
const topicOf = (text) => (text.match(/^줄기:[ \t]*(\S.*?)[ \t]*$/m) ?? [])[1] ?? null;
// 「줄기: <토픽>」 줄의 가지 이름. 같은 토픽은 늘 같은 이름이어야 하므로 해시 없이 글자만 옮긴다.
// 한글·영숫자만 남기고 나머지는 '-' 로 바꾼다. 그래서 git 이 싫어하는 '..'·공백·끝 '.'·'.lock' 이 생기지 않는다.
// 40자를 넘으면 앞 40자에 토픽 해시 7자를 붙여 긴 이름끼리 겹치지 않게 하고, 남는 글자가 없으면 해시만 쓴다.
function stemBranchOf(topic) {
  const hash = crypto.createHash("sha1").update(topic.normalize("NFC")).digest("hex").slice(0, 7);
  const base = topic.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
  const keep = base.length > 40 ? `${base.slice(0, 40).replace(/-+$/, "")}-${hash}` : base;
  return `stem/${keep || `topic-${hash}`}`;
}
// q add 가 카드 파일에 써 넣는다. 「줄기:」 줄 바로 뒤에 「기준 브랜치: stem/<토픽>」 줄을 둔다.
// 이미 「기준 브랜치:」 줄이 있으면 그 줄이 이긴다(사람이 정한 가지를 바꾸지 않는다).
function withStemBase(text) {
  const topic = topicOf(text);
  if (!topic || baseOf(text)) return text;
  return text.replace(/^줄기:[ \t]*\S.*$/m, (line) => `${line}\n기준 브랜치: ${stemBranchOf(topic)}`);
}
// 일꾼을 띄우기 전에 그 가지가 원격에 있게 한다. 없으면 기본 브랜치 머리에서 만들고 카드에 「## 자동」을 남긴다.
// 카드마다 한 번 확인한다(rec.base). 확인하지 못하면 까닭을 돌려주고 띄우지 않는다. 다음 tick 에 다시 본다.
function ensureBase(it) {
  const branch = baseOf(fs.readFileSync(it.file, "utf8"));
  const rp = recPath(it.queue, it.id);
  if (!branch || !it.repo || readJson(rp)?.base?.branch === branch) return null;
  try {
    let found = true;
    try { gh(["api", `repos/${it.repo}/git/ref/heads/${branch}`]); }
    catch (e) { if (!/HTTP 404|Not Found/.test(String(e.stderr ?? e.message))) throw e; found = false; }
    if (!found) {
      const def = JSON.parse(gh(["api", `repos/${it.repo}`])).default_branch;
      const sha = JSON.parse(gh(["api", `repos/${it.repo}/git/ref/heads/${def}`])).object.sha;
      gh(["api", "-X", "POST", `repos/${it.repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${sha}`]);
      autoNote(it, `기준 브랜치 ${branch} 만듦`, `${it.repo} 원격에 없어 ${def}(${sha.slice(0, 7)})에서 만들었다`);
    }
    writeJson(rp, { ...readJson(rp, {}), base: { branch, at: now() } });
    return null;
  } catch (e) { return `기준 브랜치 ${branch} 를 확인하지 못했다: ${why(e)}`; }
}

// 쓸 모델이 없으면 띄우지 않는다. 해제가 30분 안이면 { waiting } 으로 할 일에 두고 다음 tick 에 다시 본다.
// 해제가 멀면 { none } 이다. 부른 쪽이 noModel 로 나에게에 올린다.
function launch(it, cont, last = null) {
  const m = modelFor("q-worker");
  if (m.wait) return { queue: it.queue, id: it.id, waiting: blockedLine(m) };
  if (m.none) return { queue: it.queue, id: it.id, none: blockedLine(m) };
  const baseError = ensureBase(it);
  if (baseError) return { queue: it.queue, id: it.id, error: baseError };
  const rp = recPath(it.queue, it.id);
  const rec = readJson(rp, {});
  const session = rec.session ?? sessionId(it.queue, it.id);
  let terminal;
  try { terminal = start(it, { env: [`Q_QUEUE=${it.queue}`, `Q_ITEM=${it.id}`, "Q_WORKER=1"], session, prompt: "worker.md", text: withEnv(it.queue, message(it, rec, cont, last)), name: `q-${it.queue}-${it.id}`, labels: [`q.queue=${it.queue}`, `q.item=${it.id}`], role: "q-worker", model: m.model }); }
  catch (e) { return { queue: it.queue, id: it.id, error: String(e.stderr ?? e.message).trim().split("\n")[0] }; }
  delete rec.unread;
  // 답을 받아 다시 띄우는 일꾼(계속이 아님)도 충돌 되돌림 횟수를 새로 센다.
  if (!cont) delete rec.conflicts;
  writeJson(rp, { ...rec, session, terminal, launches: (rec.launches ?? 0) + 1, last: now(), stops: rec.stops ?? 0 });
  writeJson(wkPath(it.queue, it.id), { id: it.id, terminal, started: now(), cont: Boolean(cont) });
  logEvent({ q: it.queue, id: it.id, kind: "worker_start", text: cont ? "이어 띄움" : "띄움" });
  return { queue: it.queue, id: it.id, started: terminal, cont: Boolean(cont) };
}

// 쓸 모델이 없고 해제가 멀다. 일꾼을 띄우지 않고 모델과 한도 문구를 질문으로 올린다.
function noModel(it, line) {
  prepend(it.file, "질문", `### 모델 한도\n일꾼을 띄우지 못했다. 못 한 것: ${line}. 해제 뒤 다시 맡길까?\n- A: 다시 맡긴다 · 해제 시각이 지난 뒤 고른다 (추천)\n- B: 그만둔다 · 끝으로 보낸다 (끝)`);
  return move(it, "inbox");
}

// 주인이 말을 걸면 같은 세션을 바로 띄운다. 큐의 일꾼 자리(worker 기록)는 쓰지 않는다. 카드는 나에게에 남는다.
// 러너가 잇거나 돌려보낼 때도 같은 길로 띄운다. 그때는 said 가 첫 말이다.
function talk(it, m = modelFor("q-worker"), said = null) {
  const rp = recPath(it.queue, it.id), rec = readJson(rp, {});
  const session = rec.session ?? sessionId(it.queue, it.id);
  const text = said ?? `주인이 말을 걸었다. 큐 ${it.queue} · 번호 ${it.id} · 파일 ${it.file}. 파일 맨 위 「## 답」이 주인의 말이다. 「주인이 말을 걸 때」대로 한다.`;
  let terminal;
  // 러너가 띄운 실행(said 있음)은 일꾼이다. 주인 말에 답하는 실행은 일꾼 표시 없이 띄워 주인이 시킨 머지를 막지 않는다.
  const env = [`Q_QUEUE=${it.queue}`, `Q_ITEM=${it.id}`, ...(said == null ? [] : ["Q_WORKER=1"])];
  try { terminal = start(it, { env, session, prompt: "worker.md", text: withEnv(it.queue, text), name: `q-${it.queue}-${it.id}`, labels: [`q.queue=${it.queue}`, `q.item=${it.id}`, "q.role=talk"], role: "q-worker", model: m.model }); }
  catch (e) { return { queue: it.queue, id: it.id, error: why(e) }; }
  delete rec.unread;
  // 주인이 말을 걸어 다시 띄우면 충돌 되돌림 횟수를 새로 센다.
  if (said == null) delete rec.conflicts;
  writeJson(rp, { ...rec, session, terminal, talk: { terminal, at: now() }, launches: (rec.launches ?? 0) + 1, last: now() });
  logEvent({ q: it.queue, id: it.id, kind: "worker_start", text: said == null ? "말에 답함" : "러너가 띄움" });
  return { queue: it.queue, id: it.id, talking: terminal };
}

// 말을 답 블록으로 붙이고 바로 잇는다. 봇 의견이 있으면 함께 적는다. 일꾼이 「추천안」이 무엇인지 알게 한다.
// 끝난 카드는 나에게로 돌아온다. 쓸 모델이 없으면 말을 쌓아 두고 { held } 를 돌려준다. tick 이 쓸 모델이 생기면 넣는다.
// 선행 줄(답에 적은 줄 포함)의 카드가 끝에 없으면 띄우지 않는다. 답을 붙여 할 일로 옮기고 { waiting_on } 을 돌려준다.
// 선행이 끝에 가면 step 이 같은 세션으로 띄운다. say 와 tick 의 쌓인 말이 모두 이곳을 지난다.
// entries 는 말 [{ at, text, from }] 이다. 보낸 이가 다르면 답 블록을 따로 붙인다.
function deliver(it, entries) {
  const note = it.state === "inbox" ? readJson(notePath(it.queue, it.id)) : null;
  const extra = note?.text ? `\n\n### 함께 보낸 봇 의견 · ${stamp(new Date(note.at))}\n${note.text.trim()}` : "";
  const body = entries.map((e) => e.text).join("\n\n") + extra;
  const attach = () => { attachAnswers(it, entries, extra); fs.rmSync(notePath(it.queue, it.id), { force: true }); };
  // 답 블록은 제목 바로 아래에 붙는다. 붙인 뒤 파일을 읽는 것과 같게 답을 앞에 두고 선행을 읽는다.
  const wait = waitingOn(it.queue, it.id, `${body}\n${fs.readFileSync(it.file, "utf8")}`);
  if (wait.length) {
    attach();
    move(it, "todo");
    return { queue: it.queue, id: it.id, waiting_on: wait };
  }
  const m = modelFor("q-worker");
  if (m.wait || m.none) {
    const sp = sayPath(it.queue, it.id);
    writeJson(sp, [...readJson(sp, []), ...entries.map((e) => ({ at: e.at ?? now(), text: e.text, from: senderOf(e.from) }))]);
    return { queue: it.queue, id: it.id, held: blockedLine(m) };
  }
  attach();
  return talk(it.state === "inbox" ? it : move(it, "inbox"), m);
}

// 말을 답 블록으로 붙인다. 보낸 이가 같은 말은 한 블록이다. 오래된 말이 먼저 붙어 가장 새 말이 맨 위다. extra(봇 의견)는 가장 새 블록에 둔다.
// 붙인 말은 일꾼이 아직 읽지 않은 답(rec.unread)이다. 일꾼이나 답하는 실행이 뜨면 지운다(launch·talk).
function attachAnswers(it, entries, extra = "") {
  const groups = [];
  for (const e of entries) {
    const from = senderOf(e.from);
    if (groups.at(-1)?.from === from) groups.at(-1).texts.push(e.text); else groups.push({ from, texts: [e.text] });
  }
  groups.forEach((g, i) => prepend(it.file, "답", g.texts.join("\n\n") + (i === groups.length - 1 ? extra : ""), g.from));
  const rp = recPath(it.queue, it.id), rec = readJson(rp, {});
  writeJson(rp, { ...rec, unread: [...(rec.unread ?? []), ...entries.map((e) => ({ at: e.at ?? now(), from: senderOf(e.from), text: e.text }))] });
}
// 일꾼이 아직 읽지 않은 주인 답: 붙였지만 그 뒤 일꾼이 뜨지 않은 답과, 일하는 중이라 쌓인 말.
const unreadOwner = (it) => [...(readJson(recPath(it.queue, it.id), {}).unread ?? []), ...readJson(sayPath(it.queue, it.id), [])].filter((x) => x.from === "owner");

// 카드 글의 선행 줄에서 아직 끝에 없는 번호. 없는 번호와 자기 번호도 들어간다. 할 일로 가면 step 이 「선행 없음」 질문으로 돌려보낸다.
function waitingOn(q, id, text) {
  const done = doneIds(q);
  return prereqOf(text).map(Number).filter((n) => n === Number(id) || !done.has(n)).map((n) => String(n).padStart(3, "0"));
}
const waitLine = (ids) => `선행 ${ids.join(", ")}`;

// 일꾼이 그 카드에서 도는가: 큐의 일꾼(worker 기록) 이거나 답하는 실행(talk)이 살아 있다.
// worker 기록은 일꾼이 q done 뒤 끝말을 쓰는 동안에도 남아 있다. 같은 세션을 둘이 쓰지 않게 한다.
function busy(q, id) {
  const cur = workerOf(q, id);
  // 살았는지 모르면 도는 것으로 본다. 도는 일꾼의 파일을 건드리는 것보다 말을 쌓아 두는 편이 안전하다.
  if (cur && alive(cur.terminal, true)) return "work";
  const talkT = readJson(recPath(q, id))?.talk?.terminal;
  if (talkT && alive(talkT, true)) return "talk";
  // 터미널은 끝났어도 같은 세션의 pi 가 돌면 그 세션을 또 띄우지 않는다.
  return cardPid(q, id) ? (cur ? "work" : "talk") : null;
}

// 답하는 실행이 끝난 카드를 정리하고, 쌓인 말이 있으면 답으로 넣어 다시 띄운다.
// 할 일 카드의 쌓인 말은 step 이 다시 띄울 때 넣는다.
function talks(q) {
  const delivered = [], held = [], waiting = [], resumed = [], stopped = [];
  const cur = workers(q);
  for (const s of ["inbox", "done"]) for (const f of files(q, s)) {
    const id = idOf(f), rp = recPath(q, id), rec = readJson(rp, {});
    let ended = null;
    if (rec.talk) { if (alive(rec.talk.terminal, true) || cardPid(q, id)) continue; ended = rec.talk; delete rec.talk; writeJson(rp, rec); }
    if (cur.some((w) => Number(w.id) === Number(id))) continue;
    const queued = readJson(sayPath(q, id), []);
    if (!queued.length) {
      // 쌓인 말이 없고 그 실행이 결과 없이 끝났으면 같은 대화로 한 번 잇는다(resumeTalk).
      const r = ended && s === "inbox" && AUTO() ? resumeTalk(item(q, s, f), ended) : null;
      if (r?.resumed) resumed.push(r.error ? `${id}: ${r.error}` : id);
      if (r?.stopped) stopped.push(id);
      if (r?.held) held.push(`${id}: ${r.held}`);
      continue;
    }
    fs.rmSync(sayPath(q, id), { force: true });
    const r = deliver(item(q, s, f), queued);
    if (r.held) { held.push(`${id}: ${r.held}`); continue; }
    if (r.waiting_on) { waiting.push(`${id}: ${waitLine(r.waiting_on)}`); continue; }
    delivered.push(r.error ? `${id}: ${r.error}` : id);
  }
  return { ...(delivered.length ? { delivered } : {}), ...(held.length ? { talk_held: held } : {}), ...(waiting.length ? { talk_waiting: waiting } : {}),
    ...(resumed.length ? { talk_resumed: resumed } : {}), ...(stopped.length ? { talk_stopped: stopped } : {}) };
}

// ① 답하던 실행(ended)이 끝났다. 그 뒤 q done·q ask 가 없고 대화로만 답하고 끝난 것도 아니면 결과 없이 끝난 것이다.
// 대화로만 답하기는 worker.md 「주인이 말을 걸 때」가 허락한다. 세션의 마지막 실행이 글로 끝났고, 오류가 아니고, 종료 코드가 0이거나 모를 때다.
// 처음이면 같은 세션을 「직전 실행이 결과 없이 끝났다」로 다시 띄운다. 두 번째면 reap 처럼 「멈춤」 질문을 올린다. 세는 수는 rec.stops 다.
// 끝난 답하던 실행(ended)이 결과 없이 끝났는가. 결과·질문을 냈으면 "result", 대화로만 답했으면 "answered", 결과 없이 끝났으면 "none" 이다.
// resumeTalk 과 q ls --json 의 runner_next 가 같이 쓴다.
function talkEnd(rec, text, ended, termCache = null) {
  if ((rec.returned ?? 0) >= ended.at || blocks(text).some((b) => (b.head === "결과" || b.head === "질문") && b.at != null && b.at >= ended.at)) return "result";
  const sf = rec.session ? sessionFile(rec.session) : null;
  const last = sf ? runsOf(sf).at(-1) : null;
  const code = termOf(ended.terminal, termCache)?.exit_code ?? null;
  if (last && last.start >= ended.at - 60000 && last.text && !last.err && (code == null || code === 0)) return "answered";
  return "none";
}
function resumeTalk(it, ended) {
  const rp = recPath(it.queue, it.id), rec = readJson(rp, {});
  const text = fs.readFileSync(it.file, "utf8");
  const end = talkEnd(rec, text, ended);
  if (end === "result") return null;
  if (end === "answered") {
    if (rec.stops) writeJson(rp, { ...rec, stops: 0 });
    return null;
  }
  const stops = (rec.stops ?? 0) + 1;
  logEvent({ q: it.queue, id: it.id, kind: "worker_stop", to: stops >= STOPS ? "final" : "retry", text: `결과 없이 끝남 ${stops}/${STOPS}` });
  if (stops >= STOPS) {
    prepend(it.file, "질문", stopQuestion(it, stops));
    writeJson(rp, { ...rec, stops: 0 });
    return { stopped: true };
  }
  const m = modelFor("q-worker");
  // 쓸 모델이 없으면 끝난 실행 기록을 돌려 둔다. 다음 tick 이 다시 본다.
  if (m.wait || m.none) { writeJson(rp, { ...rec, talk: ended }); return { held: blockedLine(m) }; }
  const screen = screenTail(ended.terminal) ?? "(화면 없음)";
  writeJson(rp, { ...rec, stops });
  autoNote(it, "같은 대화로 이어 띄움", `직전 실행이 결과 없이 끝났다: ${screen}`);
  const r = talk(it, m, `계속한다. ${ckptText(it.queue, it.id)}${resumeText(screen)} 큐 ${it.queue} · 번호 ${it.id} · 파일 ${it.file}. 파일을 다시 읽고 남은 일을 끝낸다. 끝나면 q done 이나 q ask 를 부른다.`);
  return { resumed: true, ...(r.error ? { error: r.error } : {}) };
}
const stopQuestion = (it, n) => ["### 멈춤", `일꾼이 결과 없이 ${n}번 멈췄다. 어떻게 할까? 로그: \`q log ${it.queue}/${it.id}\``,
  "- A: 다시 맡긴다 · 같은 대화가 이어서 한다", "- B: 그만둔다 · 끝으로 보낸다 (끝)"].join("\n");

// 새로 나에게 온 카드마다 검토를 한 번 띄운다. 띄운 때를 .run/<번호>.json 의 review 에 적는다.
// 카드가 나에게를 떠나면 move 가 지운다. 다시 오면 또 띄운다. 검토는 일꾼 자리를 쓰지 않는다.
function review(q) {
  if (!REVIEW()) return {};
  const reviewing = [], waiting = [];
  for (const f of files(q, "inbox")) {
    const it = item(q, "inbox", f), rp = recPath(q, it.id), rec = readJson(rp, {});
    if (landBranchOf(fs.readFileSync(it.file, "utf8"))) continue;
    const report = path.join(rdir(q), `${it.id}.review-model.json`);
    if (rec.review?.at) {
      // 검토가 돌다가 쓸 모델이 없어 멈췄으면 의견 대신 그 까닭을 단다.
      const r = readJson(report);
      if (r?.line && !readJson(notePath(q, it.id))) {
        setNote(it, `판정: 검토 못 함\n- 못 한 것: ${r.line}`);
        const cur = readJson(rp, {});
        writeJson(rp, { ...cur, review: { ...cur.review, error: "모델 한도" } });
      }
      if (r) fs.rmSync(report, { force: true });
      continue;
    }
    // 쓸 모델이 없으면 띄우지 않는다. 해제가 30분 안이면 다음 tick 에 다시 보고, 멀면 까닭을 의견으로 단다.
    const m = modelFor("q-checker");
    if (m.wait) { waiting.push(`${it.id}: ${blockedLine(m)}`); continue; }
    if (m.none) {
      setNote(it, `판정: 검토 못 함\n- 못 한 것: ${blockedLine(m)}`);
      const cur = readJson(rp, {});
      writeJson(rp, { ...cur, review: { ...cur.review, at: now(), error: "모델 한도" } });
      continue;
    }
    const text = `카드 하나에 의견을 단다. ${q}/${it.id} 「${it.title}」 ${it.kind === "question" ? "질문" : "결과"}. 파일: ${it.file}. 다 보면 \`q note ${q}/${it.id}\` 로 단다.`;
    let terminal;
    fs.rmSync(report, { force: true });
    try { terminal = start(it, { env: ["Q_ROLE=review"], session: `${sessionId(q, it.id)}-review`, prompt: "reviewer.md", text, name: `q-${q}-${it.id}-r`, labels: [`q.queue=${q}`, `q.item=${it.id}`, "q.role=review"], role: "q-checker", model: m.model, report }); }
    catch (e) { return { ...(reviewing.length ? { reviewing } : {}), review_error: why(e) }; }
    writeJson(rp, { ...rec, review: { ...verdictOnly(rec.review), at: now(), terminal } });
    reviewing.push(it.id);
  }
  return { ...(reviewing.length ? { reviewing } : {}), ...(waiting.length ? { review_waiting: waiting } : {}) };
}

// 요약 일꾼 pi -p 를 term 없이 뒤에서 띄운다. 할 일 카드마다 터미널 탭이 뜨지 않게 한다. 일꾼과 검토는 그대로 term 으로 띄운다.
// detached 라 자기 프로세스 그룹을 갖는다. 출력은 .run/<번호>.summary.log 에 쓴다. 띄운 셸이 exec 하므로 돌려주는 pid 가 곧 pi 의 pid 다.
// tick 이 끝나도 살아야 한다. launchd plist 의 AbandonProcessGroup 과 systemd 서비스의 KillMode=process 가 그것을 지킨다.
// Q_PI 로 pi 실행 파일을 바꿀 수 있다(시험용).
function startBg(q, id, { env, session, prompt, text, role, model }) {
  const shell = process.env.SHELL || "/bin/sh";
  const argv = ["-lic", 'exec "$@"', "sh", "env", "-u", "BOT_ID", ...env, ...(role ? [`AGENT_MODEL_ROLE=${role}`] : []), `Q_HOME=${HOME()}`,
    process.env.Q_PI || "pi", "-p", "--session-id", session, "--append-system-prompt", path.join(HERE, prompt), ...(model ? ["--model", model] : []), text];
  fs.mkdirSync(rdir(q), { recursive: true });
  const log = fs.openSync(path.join(rdir(q), `${id}.summary.log`), "w");
  try {
    const child = spawn(shell, argv, { cwd: os.homedir(), env: termEnv(), detached: true, stdio: ["ignore", log, log] });
    child.on("error", () => {});
    if (!Number.isInteger(child.pid)) throw new Error(`${shell} 를 띄우지 못했다`);
    child.unref();
    return child.pid;
  } finally { fs.closeSync(log); }
}
// 요약이 아직 도는가. 새 기록은 pid 를, 옛 기록은 term 터미널을 본다. pid 는 ended 가 없을 때만 본다(그 뒤 pid 가 다시 쓰여도 막히지 않는다).
const summaryAlive = (sm, unknown = false) => (sm?.pid ? sm.ended == null && pidAlive(sm.pid) : alive(sm?.terminal, unknown));
// 요약 프로세스 그룹을 닫는다. 이미 없으면 닫힌 것으로 본다.
function killSummary(sm) {
  if (!sm.pid) return term(["kill", sm.terminal]);
  try { process.kill(-sm.pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") throw e; }
}

// 할 일 카드(하는 중 포함)의 스펙마다 HTML 요약을 한 번 만든다. 요약 일꾼은 일꾼 자리를 쓰지 않고 tick 마다 큐당 하나만 띄운다.
// .run/<번호>.json 의 summary = { hash: 마지막에 띄운 스펙의 해시, at, pid, built: 요약 파일이 만들어진 스펙의 해시, ended, killed }.
// 옛 기록은 pid 대신 terminal(term 주소)을 갖는다. 돌던 중에 q 를 올려도 그 터미널을 예전처럼 본다.
// 파일이 launch 뒤에 쓰였고 그 요약이 끝났으면 built 를 hash 로 적는다. 스펙이 바뀌어 built != 지금 해시면 옛 요약이고 다시 만든다.
// 같은 해시로 띄운 일꾼이 실패해도 다시 띄우지 않는다(카드당 한 번).
// 띄운 지 SUMMARY_MAX_MS 가 지나면 한 번 본다. 살아 있으면 프로세스 그룹을 닫는다(옛 기록은 term kill). 어느 쪽이든 summary.ended 를 적어 다시 보지 않는다.
function summarize(q) {
  if (!SUMMARY()) return {};
  let launched = null, error = null;
  const killed = [], killErrors = [];
  for (const f of files(q, "todo")) {
    const id = idOf(f), rp = recPath(q, id), rec = readJson(rp, {}), sm = rec.summary ?? null;
    const file = path.join(sdir(q, "todo"), f);
    const hash = hashOf(specBody(fs.readFileSync(file, "utf8")));
    const out = summaryPath(q, id);
    const mt = fs.statSync(out, { throwIfNoEntry: false })?.mtimeMs ?? null;
    if ((sm?.pid || sm?.terminal) && sm.ended == null && now() - sm.at >= SUMMARY_MAX_MS) {
      let closed = true;
      if (summaryAlive(sm, true)) {
        try { killSummary(sm); sm.killed = true; killed.push(id); }
        catch (e) { closed = false; killErrors.push(`${id}: ${why(e)}`); }
      }
      if (closed) { sm.ended = now(); writeJson(rp, { ...rec, summary: sm }); }
    }
    if (sm && mt != null && mt >= sm.at && sm.built !== sm.hash && !summaryAlive(sm)) { sm.built = sm.hash; writeJson(rp, { ...rec, summary: sm }); }
    if (sm?.hash === hash || launched || error) continue;
    if (sm && summaryAlive(sm)) continue; // 앞 요약이 아직 돈다
    const text = `스펙 하나의 요약 HTML 과 짧은 이름을 만든다. 큐 ${q} · 번호 ${id} · 스펙 파일 ${file} · 쓸 곳 ${out} · 짧은 이름 쓸 곳 ${shortPath(q, id)}`;
    // 쓸 모델이 없으면 이번 tick 은 넘긴다. 모델이 생기면 띄운다.
    const m = modelFor("q-summary");
    if (m.wait || m.none) { error = blockedLine(m); continue; }
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const pid = startBg(q, id, { env: ["Q_ROLE=summary"], session: `${sessionId(q, id)}-summary-${hash.slice(0, 6)}`, prompt: "summarizer.md", text, role: "q-summary", model: m.model });
      writeJson(rp, { ...readJson(rp, {}), summary: { hash, at: now(), pid, built: sm?.built ?? null } });
      launched = id;
    } catch (e) { error = why(e); }
  }
  return { ...(launched ? { summarizing: [launched] } : {}), ...(error ? { summary_error: error } : {}), ...(killed.length ? { summary_killed: killed } : {}), ...(killErrors.length ? { summary_kill_error: killErrors } : {}) };
}

// ---------- 자동 후속 ----------
// 규칙이 정해진 후속은 러너가 묻지 않고 한다. 주인에게는 머지·질문·스펙 승인·사고만 간다. Q_AUTO=0 이면 하나도 하지 않는다.
//   ① 결과 없이 끝난 실행을 같은 대화로 한 번 잇는다(reap, resumeTalk). 두 번째는 「멈춤」 질문이다.
//   ② 결과의 PR 이 기준 브랜치와 충돌하면 돌려보낸다. ③ PR head 의 시험 출력 파일이 없거나 exit 0 이 아니면 돌려보낸다.
//      ②③ 이 두 번 연달아 걸리면 돌려보내지 않는다. 주인 차례이고 q brief 까닭이 「검사 2번 실패: <항목>」이다.
//      충돌 되돌림은 통과를 끼어도 누적해 센다(rec.conflicts). 3번째 충돌은 돌려보내지 않고 까닭 「충돌 되돌림 3번: PR #N」이다(dotagents/490).
//      ②③ 은 결과마다 한 번 본다. 다만 검사를 통과했거나 확인함이 붙은 뒤 생긴 충돌은 tick 마다 다시 본다(dotagents/080).
//      충돌 여부는 ciPoll 이 PR 검사와 함께 읽어 둔 기록(rec.ci.mergeable)을 쓰므로 gh 를 더 부르지 않는다. 결과마다 한 번만 돌려보낸다.
//      배치 PR 카드는 돌려보낼 일꾼이 없다. 그 충돌은 q brief 까닭 「충돌」로 보인다.
//   ④ q 체크아웃이 origin/main 보다 뒤면 pull --ff-only 한다(pull). main 이 아니거나 추적 파일이 바뀌었으면 경고만 남긴다.
//   ⑤ 결과의 PR 이 모두 MERGED 이고 q check 확인함의 head 가 머지된 head 면 q ok 와 같이 끝으로 보낸다.
// 한 일마다 카드에 「## 자동 · 시각」 블록을 붙이고 기기의 자동 기록(~/.queue/.auto.jsonl)에 한 줄 남긴다. q brief 의 auto 가 읽는다.
const AUTO_DAY = 24 * 3600 * 1000;
// 충돌 재검사는 ciPoll 이 읽어 둔 PR 상태를 쓴다. 기록이 이만큼 묵으면 모르는 것으로 본다(gh 실패·러너 멈춤·Q_CI 끔).
const CI_FRESH_MS = 10 * 60e3;
const autoPath = () => path.join(HOME(), ".auto.jsonl");
function autoLog(since = now() - AUTO_DAY) {
  let text = "";
  try { text = fs.readFileSync(autoPath(), "utf8"); } catch { return []; }
  return text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && x.at >= since);
}
function autoNote(it, did, because, said = null) {
  if (it) prepend(it.file, "자동", [`한 일: ${did}`, `까닭: ${because}`, ...(said ? [`보낸 말: ${said}`] : [])].join("\n"));
  autoAppend({ at: now(), queue: it?.queue ?? null, id: it?.id ?? null, title: it?.title ?? null, did, because });
}
// 기록은 이틀 치만 둔다. 보고판은 24시간 안만 본다.
function autoAppend(entry) {
  const keep = autoLog(now() - 2 * AUTO_DAY);
  keep.push(entry);
  fs.mkdirSync(HOME(), { recursive: true });
  fs.writeFileSync(autoPath(), keep.map((x) => JSON.stringify(x)).join("\n") + "\n");
}

// ---------- 멈춤 ----------
// 띄울 수 있는 할 일 카드(일꾼이 없고, 선행이 끝났고, 나에게와 일꾼 자리가 남았다)가 STALL 틱 넘게 안 뜨면 까닭을 남긴다.
// step 의 판단과 따로 센다. step 이 놓친 카드도 잡는다. 까닭은 step 이 남긴 것(모델 기다림·띄우기 실패)이고, 없으면 「까닭 모름」이다.
// 기록은 .run/<번호>.json 의 stall 이다. 넘는 틱에 자동 기록(.auto.jsonl)에 stall 줄을 한 번 남기고, q brief 가 「멈춤」 줄로 보인다.
const STALL = 3;
function stalls(q, out, why) {
  const up = new Set(workers(q).map((w) => Number(w.id)));
  const active = (out.running?.length ?? 0) + (out.started?.length ?? 0);
  const room = files(q, "inbox").length < CAP && active < WORKERS;
  const done = doneIds(q), noted = [];
  for (const f of files(q, "todo")) {
    const id = idOf(f), rp = recPath(q, id), rec = readJson(rp, {});
    const need = prereqOf(fs.readFileSync(path.join(sdir(q, "todo"), f), "utf8")).map(Number);
    if (up.has(Number(id)) || !room || !need.every((n) => n !== Number(id) && done.has(n))) {
      if (rec.stall) { delete rec.stall; writeJson(rp, rec); }
      continue;
    }
    const stall = { since: rec.stall?.since ?? now(), ticks: (rec.stall?.ticks ?? 0) + 1, why: why.get(id) ?? "까닭 모름" };
    writeJson(rp, { ...rec, stall });
    if (stall.ticks !== STALL + 1) continue;
    autoAppend({ at: now(), queue: q, id, title: item(q, "todo", f).title, did: "멈춤", because: `띄울 수 있는데 ${stall.ticks}틱째 안 뜬다: ${stall.why}`, stall: true });
    noted.push(id);
  }
  return noted.length ? { stalled: noted } : {};
}

// 결과의 PR 주소. 「PR:」 줄의 주소다. loose 면 「PR:」 줄이 없을 때 본문의 주소를 쓴다.
function resultPrs(res, loose = false) {
  const lines = res.split("\n").filter((l) => /^\s*(?:[-*]\s+)?PR\s*:/.test(l));
  const src = lines.length ? lines.join("\n") : loose ? res : "";
  return [...new Set([...src.matchAll(new RegExp(PR_URL.source, "g"))].map((m) => m[0]))];
}
// 결과에 적힌 captures 파일 경로. ~ 는 집으로 푼다.
const CAPTURE_PATH = /(?:~|\/)[^\s"'`()<>,\[\]]*\/captures\/[^\s"'`()<>,\[\]]+/g;
const capturesIn = (res) => [...new Set([...res.matchAll(CAPTURE_PATH)].map((m) => m[0].replace(/[.。]+$/, "").replace(/^~(?=\/)/, os.homedir())))];
const EXIT0 = /^exit(?:\s+|=|:\s*)0$/;
const lastLineOf = (file) => { try { return fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? null; } catch { return null; } };
const prNum = (url) => `#${(url.match(/\/pull\/(\d+)/) ?? [])[1] ?? "?"}`;

// ② 충돌 문구. 결과 검사(gateOf)와 tick 마다 하는 재검사(conflictOf)가 같은 말을 쓴다.
const conflictProblem = (url) => `PR ${prNum(url)} 충돌`;
const conflictAsk = (url) => `PR ${prNum(url)} 이 기준 브랜치와 충돌한다. 기준 브랜치를 merge 해서 풀어라. rebase·force push 금지. 새 head 시험 출력을 붙여라.`;

// ②③ 결과 검사. 「PR:」 줄이 없으면 null. gh 를 못 읽으면 { error }. 아니면 걸린 항목(problems)과 일꾼에게 보낼 말(asks),
// 충돌로 걸린 PR(conflicts). conflicts 는 이 결과로 충돌을 돌려보냈다고 남길 때(auto) 쓴다.
function gateOf(it, res) {
  const prs = resultPrs(res);
  if (!prs.length) return null;
  const caps = capturesIn(res), problems = [], asks = [], conflicts = [];
  for (const url of prs) {
    let v;
    try { v = JSON.parse(gh(["pr", "view", url, "--json", "state,mergeable,headRefOid"])); } catch (e) { return { error: `${prNum(url)}: ${why(e)}` }; }
    if (v.state !== "OPEN") continue;
    // GitHub 이 아직 충돌을 계산 중이면 다음 tick 에 다시 본다.
    if (v.mergeable === "UNKNOWN") return { error: `${prNum(url)}: 충돌 여부를 GitHub 이 아직 계산 중이다` };
    if (v.mergeable === "CONFLICTING") {
      problems.push(conflictProblem(url));
      asks.push(conflictAsk(url));
      conflicts.push(url);
      continue;
    }
    const h7 = String(v.headRefOid ?? "").slice(0, 7);
    if (!h7) continue;
    if (caps.some((f) => path.basename(f).includes(h7) && EXIT0.test(lastLineOf(f) ?? ""))) continue;
    problems.push(`PR ${prNum(url)} head ${h7} 시험 출력 없음`);
    asks.push(`head ${h7} 에서 시험 전체 출력을 captures/${it.id}-test-${h7}.txt 로 남겨 붙여라. 마지막 줄은 exit <코드> 다.`);
  }
  return { problems, asks, conflicts };
}

// ② 를 tick 마다 다시 본다. 검사를 통과했거나 확인함이 붙은 결과의 PR 이 그 뒤에 충돌할 수 있다(dotagents/220·080).
// 충돌 여부는 ciPoll 이 같은 PR 읽기에서 함께 가져와 rec.ci.mergeable 에 둔다. 여기서 gh 를 다시 부르지 않는다.
// 기록이 묵었거나(CI_FRESH_MS) 이 결과로 이미 돌려보냈거나(rec.conflict) 모르면 null 이다.
function conflictOf(rec, hash, pr) {
  const ci = rec.ci;
  if (!pr || !ci || ci.pr !== pr || rec.conflict?.hash === hash) return null;
  if (ci.mergeable !== "CONFLICTING" || !(now() - (ci.at ?? 0) < CI_FRESH_MS)) return null;
  return { problems: [conflictProblem(pr)], asks: [conflictAsk(pr)] };
}

// 같은 카드의 충돌 되돌림 한도. 이 번째 충돌은 일꾼에게 돌려보내지 않는다(dotagents/490). 연달아 실패 한도(2)보다 하나 많다.
const CONFLICT_MAX = 3;
// 충돌한 PR 과 같은 파일을 고쳐 기준 브랜치에 머지된 PR 번호(#N). 알 수 없으면 빈 배열이다. 한도에 걸린 때만 부른다.
function overlapPrs(url) {
  try {
    const v = JSON.parse(gh(["pr", "view", url, "--json", "files,baseRefName"]));
    const mine = new Set((v.files ?? []).map((f) => f.path));
    const repo = (url.match(/github\.com\/([^/]+\/[^/]+)\/pull\//) ?? [])[1];
    if (!mine.size || !v.baseRefName || !repo) return [];
    const list = JSON.parse(gh(["pr", "list", "--repo", repo, "--base", v.baseRefName, "--state", "merged", "--limit", "30", "--json", "number,url,files"]));
    return list.filter((p) => p.url !== url && (p.files ?? []).some((f) => mine.has(f.path))).map((p) => `#${p.number}`);
  } catch { return []; }
}

// ⑤ 끝으로 보낼 수 있는가. 결과의 PR 이 모두 MERGED 이고, q check 가 이 결과에 확인함이며, 확인한 head 가 머지된 head 다.
function finishable(it, res, rec) {
  const ck = rec.check;
  if (ck?.verdict !== "확인함" || !ck.head || ck.hash !== hashOf(res)) return null;
  const prs = resultPrs(res, true);
  if (!prs.length) return null;
  const heads = {};
  for (const url of prs) {
    let v;
    try { v = JSON.parse(gh(["pr", "view", url, "--json", "state,headRefOid"])); } catch (e) { return { error: `${prNum(url)}: ${why(e)}` }; }
    if (v.state !== "MERGED") return null;
    heads[url] = v.headRefOid ?? null;
  }
  const checked = it.pr && it.pr in heads ? it.pr : prs[0];
  return heads[checked] === ck.head ? { ok: true, prs, head: ck.head } : null;
}

// 나에게의 결과 카드마다 ⑤ 와 ②③ 을 본다. 검토(review)보다 먼저 돈다. 돌려보낸 카드는 검토를 띄우지 않는다.
function auto(q) {
  if (!AUTO()) return {};
  const bounced = [], finished = [], failed = [], errors = [], notes = [];
  for (const f of files(q, "inbox")) {
    const it = item(q, "inbox", f);
    if (it.kind !== "result" || busy(q, it.id)) continue;
    const text = fs.readFileSync(it.file, "utf8"), res = resultOf(text), hash = hashOf(res);
    const rp = recPath(q, it.id), rec = readJson(rp, {});
    const fin = finishable(it, res, rec);
    if (fin?.error) errors.push(`${it.id}: ${fin.error}`);
    if (fin?.ok) {
      autoNote(it, "끝으로 보냄", `PR ${fin.prs.map(prNum).join(", ")} 이 머지됐고 확인함 head ${fin.head.slice(0, 7)} 와 같다`);
      // 줄기 PR 카드면 그 가지의 land.json 기록도 지운다. 러너가 끝으로 보내는 길도 하나다.
      landClose(it, { merged: true });
      const m = move(item(q, "inbox", f), "done");
      const note = decisionNote(recordDecisions(m, fs.readFileSync(m.file, "utf8")));
      if (note) notes.push(`${it.id}: ${note}`);
      finished.push(it.id);
      continue;
    }
    if (landBranchOf(text)) continue;
    // 머지 예약한 카드는 돌려보내지 않는다. 충돌·head 바뀜은 예약(reserved)이 예약을 풀고 주인에게 알린다. 푼 뒤에는 다음 tick 부터 여기서 본다.
    if (rec.reserve) continue;
    // 돌려보내는 꼴은 ②③ 과 충돌 재검사가 같다. 연달아 센다. 주인 차례로 간 뒤(2번)에는 새로 센다.
    // extra 는 이 결과에 남길 표시다(충돌로 돌려보냈다는 rec.conflict).
    // 충돌로 돌려보낸 횟수는 rec.conflicts.n 에 쌓는다. 검사를 통과해도 줄지 않는다. CONFLICT_MAX 번째 충돌은 돌려보내지 않고 주인 차례다.
    // 그때 gate.why 가 q brief 까닭이다. fails 를 2로 두어 다음 연달아 실패는 새로 센다. 주인이 답해 다시 띄우면(talk·launch) 0 이다.
    const bounce = (g, because, extra = {}) => {
      if (extra.conflict) {
        const n = (rec.conflicts?.n ?? 0) + 1;
        if (n >= CONFLICT_MAX) {
          const prs = g.conflicts?.length ? g.conflicts : it.pr ? [it.pr] : [], over = [...new Set(prs.flatMap(overlapPrs))];
          const why = `충돌 되돌림 ${n}번: ${prs.map((u) => `PR ${prNum(u)}`).join(", ")}${over.length ? ` · 같은 파일을 고친 머지 PR ${over.join(", ")}` : ""}`;
          writeJson(rp, { ...readJson(rp, {}), gate: { hash, fails: 2, failed: g.problems, why }, ...extra, conflicts: { n, at: now() } });
          failed.push(it.id);
          return;
        }
        extra = { ...extra, conflicts: { n, at: now() } };
      }
      const prev = rec.gate?.fails ?? 0, fails = (prev >= 2 ? 0 : prev) + 1;
      if (fails >= 2) { writeJson(rp, { ...readJson(rp, {}), gate: { hash, fails, failed: g.problems }, ...extra }); failed.push(it.id); return; }
      const m = modelFor("q-worker");
      if (m.wait || m.none) { errors.push(`${it.id}: ${blockedLine(m)}`); return; }
      const said = g.asks.join(" ");
      autoNote(it, `돌려보냄: ${g.problems.join(", ")}`, because, said);
      const r = talk(item(q, "inbox", f), m, `러너가 결과를 돌려보냈다. 큐 ${q} · 번호 ${it.id} · 파일 ${it.file}. 파일 맨 위 「## 자동」 블록이 까닭이다: ${said} 고친 뒤 \`q done\` 으로 결과를 다시 낸다.`);
      const cur = readJson(rp, {});
      writeJson(rp, { ...cur, gate: { hash, fails }, ...extra, review: { ...verdictOnly(cur.review), at: now(), auto: "돌려보냄" } });
      bounced.push(r.error ? `${it.id}: ${r.error}` : it.id);
    };
    // 검사를 통과했거나 확인함이 붙은 결과다. 시험 출력은 결과마다 한 번만 보고, 충돌만 tick 마다 다시 본다.
    if (rec.gate?.hash === hash || rec.check?.hash === hash) {
      const c = conflictOf(rec, hash, it.pr);
      if (c) bounce(c, "검사를 통과한 뒤 PR 이 기준 브랜치와 충돌했다", { conflict: { hash, at: now() } });
      continue;
    }
    const g = gateOf(it, res);
    if (g?.error) { errors.push(`${it.id}: ${g.error}`); continue; }
    if (!g?.problems.length) { writeJson(rp, { ...rec, gate: { hash, fails: 0 } }); continue; }
    // ② 가 충돌로 걸었으면 이 결과로 보냈다고 남긴다. ②′ 가 같은 결과를 다시 세지 않는다.
    bounce(g, "결과 검사에 걸렸다", g.conflicts?.length ? { conflict: { hash, at: now() } } : {});
  }
  return { ...(bounced.length ? { auto_bounced: bounced } : {}), ...(finished.length ? { auto_done: finished } : {}), ...(failed.length ? { gate_failed: failed } : {}),
    ...(errors.length ? { auto_error: errors } : {}), ...(notes.length ? { auto_notes: notes } : {}) };
}

// ---------- CI ----------
// 결과 카드 PR 의 검사(statusCheckRollup)를 tick 마다 읽어 카드 기록(.run/<번호>.json)의 ci 에 둔다. q ls --json 이 it.ci 로 내고,
// q brief 와 관제판이 읽는다. 검사가 하나라도 도는 중·대기면 「CI 기다림」이라 내 차례가 아니다(dotagents/220).
// Q_CI=0 이면 읽지 않는다. Q_CI 가 없으면 자동 후속(Q_AUTO)을 따른다.
// ci: { pr, head, state(pending·failure·success·none), total, done, pending(이름), failed(이름), since(도는 검사가 시작한 때), files(바뀐 파일 수), mergeable(충돌 여부), at }
// mergeable 은 자동 후속이 tick 마다 충돌을 다시 보는 데 쓴다(auto). PR 읽기 한 번에 함께 오므로 gh 를 더 부르지 않는다.
const CI = () => (process.env.Q_CI ? process.env.Q_CI !== "0" : AUTO());
const CI_BAD = /^(FAILURE|TIMED_OUT|CANCELLED|ACTION_REQUIRED|STARTUP_FAILURE|ERROR)$/;
function ciSummary(rollup, prev = null, t = now()) {
  const checks = (Array.isArray(rollup) ? rollup : []).map((c) => (c.__typename === "StatusContext"
    ? { name: c.context ?? "?", pending: c.state === "PENDING" || c.state === "EXPECTED", bad: CI_BAD.test(c.state ?? ""), at: c.startedAt ?? c.createdAt ?? null }
    : { name: c.name ?? "?", pending: c.status !== "COMPLETED", bad: c.status === "COMPLETED" && CI_BAD.test(c.conclusion ?? ""), at: c.startedAt ?? null }));
  const pending = checks.filter((c) => c.pending), failed = checks.filter((c) => c.bad);
  const state = pending.length ? "pending" : failed.length ? "failure" : checks.length ? "success" : "none";
  // 도는 검사 중 가장 먼저 시작한 때. 시각이 없으면 앞 기록이 도는 중이던 때부터, 그것도 없으면 지금부터 센다.
  const starts = pending.map((c) => Date.parse(c.at ?? "")).filter((x) => !Number.isNaN(x));
  const since = state !== "pending" ? null : starts.length ? Math.min(...starts) : prev?.state === "pending" && prev.since ? prev.since : t;
  return { state, total: checks.length, done: checks.length - pending.length, pending: pending.map((c) => c.name), failed: failed.map((c) => c.name), since };
}
// 나에게의 결과 카드마다 PR 검사를 읽는다. 못 읽으면 앞 기록을 그대로 두고 ci_error 에 적는다.
function ciPoll(q) {
  if (!CI()) return {};
  const errors = [];
  for (const f of files(q, "inbox")) {
    const { it, text } = itemWithText(q, "inbox", f);
    if (it.kind === "question" || !it.pr || resultOf(text) == null) continue;
    const rp = recPath(q, it.id), rec = readJson(rp, {});
    let v;
    try { v = JSON.parse(gh(["pr", "view", it.pr, "--json", "headRefOid,statusCheckRollup,changedFiles,mergeable"])); }
    catch (e) { errors.push(`${it.id}: ${prNum(it.pr)} ${why(e)}`); continue; }
    const prev = rec.ci?.pr === it.pr && rec.ci?.head === (v.headRefOid ?? null) ? rec.ci : null;
    const ci = { pr: it.pr, head: v.headRefOid ?? null, ...ciSummary(v.statusCheckRollup, prev), files: v.changedFiles ?? null, mergeable: v.mergeable ?? null, at: now() };
    writeJson(rp, { ...readJson(rp, {}), ci });
    // 앞 기록과 같은 PR·head 에서 상태가 바뀌었거나 head 가 바뀌면 한 줄. 충돌은 CONFLICTING 으로 바뀐 때만이다.
    const was = rec.ci?.pr === it.pr ? rec.ci : null;
    if (ci.state !== was?.state || ci.head !== was?.head) logEvent({ q, id: it.id, kind: "ci", from: was?.state ?? null, to: ci.state, head: ci.head, text: ci.failed.length ? `실패: ${ci.failed.join(", ")}` : "" });
    if (ci.mergeable === "CONFLICTING" && was?.mergeable !== "CONFLICTING") logEvent({ q, id: it.id, kind: "conflict", head: ci.head, text: `PR ${prNum(it.pr)} 충돌` });
  }
  return errors.length ? { ci_error: errors } : {};
}
// 카드의 CI 기록. 결과의 PR 이 기록한 PR 과 같을 때만이고, Q_CI 가 꺼졌으면 없다.
// 도는 중 기록이 오래되면 stale 에 까닭을 단다. 그 카드는 CI 기다림이 아니라 원래 자리로 돌아온다(「CI 오래 걸림」).
// 오래됨 기준(10분 묵은 기록·60분 넘게 도는 검사)은 관제판과 같이 쓰게 tui.mjs ciStale 에 있다.
function ciOfItem(it, rec) {
  if (!CI() || it.state !== "inbox" || !it.pr || rec?.ci?.pr !== it.pr) return null;
  const stale = ciStale(rec.ci);
  return stale ? { ...rec.ci, stale } : rec.ci;
}

// ---------- 크루즈 ----------
// 검토 봇이 주의 줄마다 붙인 꼬리표를 읽어 러너가 정해진 처리를 한다. 꼬리표가 없는 줄은 [결정]이다.
//   주의 없음 + 완료 조건 증거 + CI 초록(CI 가 없으면 PR head 7자가 든 시험 출력 exit 0) → 확인함을 기록한다.
//   [고침]만 → 정해진 문구와 주의 줄 원문을 일꾼에게 보낸다. 같은 카드에 2번까지, 3번째는 주인에게 질문으로 올린다.
//   [결정]이 하나라도 → 돌려보내지 않는다. 질문으로 올려 q brief 자리 1에 둔다.
//   [통합] → 배포 뒤에만 확인할 수 있는 주의다. 줄기 가지 카드면 ack 로 넘기고 확인함으로 기록하며 그 줄기 PR 본문 「통합 시험에서 볼 것」에 더한다. 줄기 가지가 아니면 주인에게 올린다.
//   [나중] → 되돌리기 쉬운 결정이다. [통합]과 같은 길을 쓴다. 줄기 가지 카드면 ack 로 넘기고 줄기 PR 본문과 줄기 PR 카드의 「정할 것」에 더한다. 줄기 가지가 아니면 주인에게 올린다.
//   확인함인 줄기 가지 카드는 q pr --run(draft 면 두 번)으로 그 가지에 머지한다. 줄기 PR 은 러너가 열지 않는다(dotagents/100).
// 통합 가지는 둘이다: batch/(2026-12-10 이전, 사람이 적은 이름)과 stem/(q add 가 「줄기:」 줄에서 만든 이름). 둘은 같은 길을 쓴다.
// main 머지·q ok·줄기 가지가 아닌 카드와 줄기 PR 머지는 하지 않는다.
const STEM = /^(?:batch|stem)\//;
// autoNote 에 쓰는 가지 이름. batch/ 는 배치, stem/ 은 줄기다.
const stemKind = (branch) => (String(branch ?? "").startsWith("stem/") ? "줄기" : "배치");
const CRUISE_TAGS = { "고침": "fix", "결정": "decide", "통합": "deploy", "나중": "later" };
// 주의 줄의 꼬리표. 없으면 [결정]으로 본다.
const tagOf = (line) => CRUISE_TAGS[(line.match(/\[(고침|결정|통합|나중)\]/) ?? [])[1]] ?? "decide";
const untag = (line) => line.replace(/^\s*(?:[-*]\s*)?주의(?:\s*\d+)?\s*:\s*/, "").replace(/\[(?:고침|결정|통합|나중)\]\s*/g, "").trim();

// PR 검사. green 이면 초록, red 면 실패, pending 이면 아직 도는 중, none 이면 검사가 하나도 없다.
function ciOf(url) {
  let v;
  try { v = JSON.parse(gh(["pr", "view", url, "--json", "statusCheckRollup,headRefOid"])); }
  catch (e) { return { error: `${prNum(url)}: ${why(e)}` }; }
  return ciOfView(v);
}
// gh pr view 로 읽은 PR 의 검사. ciOf 와 머지 예약이 같이 쓴다.
function ciOfView(v) {
  const head = v.headRefOid ?? null, roll = v.statusCheckRollup ?? [], mark = (c) => String(c.conclusion ?? c.state ?? "").toUpperCase();
  const bad = roll.filter((c) => /FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE/.test(mark(c)));
  if (bad.length) return { state: "red", head, why: bad.map((c) => c.name ?? c.context ?? "검사").join(", ") };
  const wait = roll.filter((c) => !c.conclusion || /PENDING|QUEUED|IN_PROGRESS|WAITING|EXPECTED|REQUESTED/.test(mark(c)));
  if (wait.length) return { state: "pending", head };
  return { state: roll.length ? "green" : "none", head };
}

// 확인함으로 기록할 수 있는가. 완료 조건 증거가 있고 PR 마다 CI 가 초록이다.
// CI 가 없는 PR 은 결과에 적은 시험 출력 가운데 head 7자가 든 파일의 마지막 줄이 exit 0 이어야 한다.
function confirmOf(it, res) {
  if (evidenceOf(res) !== "ok") return { ok: false };
  const prs = resultPrs(res);
  if (!prs.length) return { ok: false };
  const caps = capturesIn(res), memo = [], heads = new Map();
  for (const url of prs) {
    const ci = ciOf(url);
    if (ci.error) return { why: ci.error };
    if (ci.state === "red" || ci.state === "pending") return { ok: false, hold: true };
    heads.set(url, ci.head ?? null);
    if (ci.state === "green") { memo.push(`${prNum(url)} CI 초록`); continue; }
    const h7 = String(ci.head ?? "").slice(0, 7);
    if (!h7 || !caps.some((f) => path.basename(f).includes(h7) && EXIT0.test(lastLineOf(f) ?? ""))) return { ok: false };
    memo.push(`${prNum(url)} CI 없음 · head ${h7} 시험 출력 exit 0`);
  }
  const head = heads.get(it.pr ?? prs[0]) ?? null;
  if (!head) return { ok: false };
  return { ok: true, head, memo: ["러너: 주의 없음 · 증거 있음", ...memo].join(" · ") };
}

// 러너가 정할 수 없는 주의를 주인에게 질문으로 올린다. q brief 자리 1이다.
function ownerQuestion(q, it, kind, cautions, verdict = null) {
  const list = cautions.length ? cautions.map((l) => `- ${untag(l)}`).join("\n") : `- 판정: ${verdict ?? "검토 못 함"}`;
  const [head, why, a, b] = kind === "fix"
    ? ["### 고침 주의", "검토가 [고침] 주의를 달았는데 러너가 두 번 보내도 결과가 그대로다", "- A: 한 번 더 맡긴다 · 이 대화로 답을 보내면 일꾼이 이어서 고친다 (추천)", "- B: 그만둔다 · 끝으로 보낸다 (끝)"]
    : kind === "deploy"
    ? ["### 통합 주의", "검토가 배포 뒤에만 확인할 수 있는 주의를 달았다. 줄기 가지 카드가 아니라 러너가 넘길 수 없다", "- A: 배포 뒤에 직접 본다 · 관제판에서 m 을 누르면 주의를 넘기고 머지한다 (추천)", "- B: 그만둔다 · 끝으로 보낸다 (끝)"]
    : kind === "later"
    ? ["### 정할 주의", "검토가 미뤄도 되는 주의를 달았지만 줄기 가지 카드가 아니라 러너가 넘길 수 없다", "- A: 지금 정한다 · 이 대화로 답을 보내면 일꾼이 이어서 한다 (추천)", "- B: 그만둔다 · 끝으로 보낸다 (끝)"]
    : ["### 결정할 주의", "검토가 결정이 필요한 주의를 달았다. 러너는 정하지 않고 주인에게 올린다", "- A: 일꾼에게 맡긴다 · 이 대화로 답을 보내면 일꾼이 이어서 한다 (추천)", "- B: 그만둔다 · 끝으로 보낸다 (끝)"];
  return [head, why, list, a, b].join("\n");
}

// chief 봇에게 귓속말한다. 봇이 없으면 chief-soul.md 로 만들고 다시 보낸다. 관제판 c(q chief-dm)와 러너가 같이 쓴다.
// 관제판 c 는 주인 이름(--from me)이라 chief 창에 보인다. 러너(from "runner")는 chief 의 조용한 쓰레드로 보내 chief 창에 뜨지 않는다.
function chiefDm(text, from = "me") {
  const bot = process.env.Q_BOT || findBin("bot");
  const call = (args) => {
    const r = spawnSync(bot, args, { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
    return { code: r.status, out: r.stdout ?? "", err: r.error ? (r.error.code === "ENOENT" ? `${bot} 를 찾지 못했다` : r.error.message) : r.stderr ?? "" };
  };
  const dm = () => call(["dm", "chief", "--from", from, "--json", text]);
  const r = dm();
  if (r.code === 0 || !/받을 봇이 없다/.test(r.err + r.out)) return r;
  const made = call(["new", "chief", "--name", "chief", "--purpose", "주인 세션. 큐를 관리한다"]);
  if (made.code !== 0) return made;
  fs.copyFileSync(path.join(HERE, "chief-soul.md"), path.join(made.out.trim().split("\n").at(-1), "SOUL.md"));
  const set = call(["set", "chief", "workdir=~"]);
  return set.code === 0 ? dm() : set;
}
// 미뤄 둔 귓속말을 전한다. 일하던 chief 봇이 한가해지면 tick 마다 여기서 받는다. bot 이 없으면 조용히 넘어간다.
function chiefFlush() {
  if (!CHIEF()) return;
  spawnSync(process.env.Q_BOT || findBin("bot"), ["dm", "flush"], { timeout: 60000, stdio: "ignore" });
}

// 줄기 카드의 꼬리표 처리를 한다. 줄기 가지가 아닌 카드의 머지는 주인 몫이다.
function cruise(q) {
  if (!CRUISE()) return {};
  const out = { check: [], bounce: [], ask: [], merge: [], chief: [], error: [] };
  let workerModel = null;
  // 결과 카드. 「## 질문」인 카드는 주인이 답할 차례이고, 「## 답」·「## 자동」이 위에 와도 결과는 남는다.
  const cards = () => files(q, "inbox").map((f) => item(q, "inbox", f)).filter((it) => { const text = fs.readFileSync(it.file, "utf8"); return it.kind !== "question" && resultOf(text) != null && !landBranchOf(text); });
  for (const it of cards()) {
    if (busy(q, it.id)) continue;
    const rp = recPath(q, it.id), text = fs.readFileSync(it.file, "utf8"), res = resultOf(text), hash = hashOf(res);
    const rec = readJson(rp, {}), v = verdictOnly(rec.review);
    // 이 결과의 검토가 아직 없다. 검토가 돌고 있으면 다음 tick 에 다시 본다.
    if (!v?.verdict || v.hash !== hash) continue;
    // ②③ 결과 검사가 먼저 손댄 결과다. 두 번 연달아 걸렸으면 자리 4로 주인 차례다.
    if (rec.gate?.hash === hash && (rec.gate.fails ?? 0) > 0) continue;
    // 이 카드의 꼬리표 처리 기록. n 은 [고침]을 보낸 횟수라 결과가 바뀌어도 이어지고, done 은 결과마다 새로 센다.
    const prev = rec.cruise ?? {};
    const st = { hash, n: prev.n ?? 0, done: prev.hash === hash ? prev.done ?? [] : [], integration: prev.integration ?? [], deferred: prev.deferred ?? [] };
    const save = (next = {}) => { Object.assign(st, next); writeJson(rp, { ...readJson(rp, {}), cruise: st }); };
    const cautions = HOLD_VERDICT.test(v.verdict) ? v.cautions ?? [] : [];
    const kinds = cautions.map(tagOf);
    // 주의 줄이 없는데 판정만 「다시 맡길 것」·「검토 못 함」이면 고칠 것을 알 수 없다. 빈 말로 일꾼을 돌려보내지 않고 주인에게 올린다.
    const bare = !cautions.length && HOLD_VERDICT.test(v.verdict);
    if (bare) kinds.push("decide");
    // 한 결과에 한 번만 올린다. 주인이 답해 일꾼이 새 결과를 내면 그때 다시 본다.
    if (st.done.includes("ask")) continue;
    if (kinds.includes("decide")) {
      prepend(it.file, "질문", ownerQuestion(q, it, "decide", cautions, v.verdict));
      save({ done: [...st.done, "ask"] });
      autoNote(it, "주인에게 올림: 결정할 주의", bare ? `판정만 있고 주의 줄이 없다(판정: ${v.verdict})` : "러너가 정할 수 없는 주의다", cautions.join(" / "));
      out.ask.push(it.id);
      continue;
    }
    if (kinds.includes("fix")) {
      if (st.done.includes("bounce")) continue;
      if (st.n >= 2) {
        prepend(it.file, "질문", ownerQuestion(q, it, "fix", cautions, v.verdict));
        save({ done: [...st.done, "ask"] });
        autoNote(it, "주인에게 올림: 고침 주의 3번째", `[고침] 주의를 ${st.n}번 보내도 결과가 그대로다`);
        out.ask.push(it.id);
        continue;
      }
      workerModel ??= modelFor("q-worker");
      if (workerModel.wait || workerModel.none) { out.error.push(`${it.id}: ${blockedLine(workerModel)}`); continue; }
      const said = `러너가 결과를 돌려보냈다. 큐 ${q} · 번호 ${it.id} · 파일 ${it.file}. 검토가 단 주의를 고친다. 주의 줄: ${cautions.map(untag).join(" / ")} 고친 뒤 \`q done\` 으로 결과를 다시 낸다.`;
      const r = talk(it, workerModel, said);
      if (r.error) { out.error.push(`${it.id}: ${r.error}`); continue; }
      save({ n: st.n + 1, done: [...st.done, "bounce"] });
      autoNote(it, "검토 주의를 돌려보냄", "검토가 [고침] 주의를 달았다", cautions.join(" / "));
      out.bounce.push(it.id);
      continue;
    }
    // 여기부터는 [통합]·[나중]만 있거나 주의가 없다.
    const tagged = (t) => cautions.filter((l) => tagOf(l) === t).map(untag);
    const deploy = tagged("deploy"), later = tagged("later"), carried = [...deploy, ...later], stem = STEM.test(baseOf(text) ?? "");
    if (carried.length && !stem) {
      const kind = deploy.length ? "deploy" : "later";
      prepend(it.file, "질문", ownerQuestion(q, it, kind, cautions, v.verdict));
      save({ done: [...st.done, "ask"] });
      autoNote(it, kind === "deploy" ? "주인에게 올림: 통합 주의" : "주인에게 올림: 정할 주의",
        kind === "deploy" ? "배포 뒤에만 확인할 수 있는 주의이고 줄기 가지 카드가 아니다" : "미뤄도 되는 주의지만 줄기 가지 카드가 아니라 러너가 넘길 수 없다", cautions.join(" / "));
      out.ask.push(it.id);
      continue;
    }
    // 확인함 기록. 주인이나 러너가 이 결과를 이미 확인했으면 다시 하지 않는다.
    if (rec.check?.hash === hash || st.done.includes("check")) continue;
    const ok = confirmOf(it, res);
    if (ok.why) { out.error.push(`${it.id}: ${ok.why}`); continue; }
    if (!ok.ok) {
      // CI 가 돌거나 실패했으면 기다린다. 그 밖에는 카드·결과·PR head 마다 한 번 chief 봇에 판정을 맡긴다.
      // 보낸 것은 rec.chief_dm 에 적는다. cruise 칸이 덮여도 다시 보내지 않는다. chief_dm 이 없던 옛 기록은 cruise 의 chief 로 본다.
      if (ok.hold || !CHIEF()) continue;
      const head = ok.head ?? rec.ci?.head ?? null, asked = readJson(rp, {}).chief_dm ?? [];
      if (asked.some((a) => a.hash === hash && a.head === head) || (st.done.includes("chief") && !asked.some((a) => a.hash === hash))) continue;
      // confirmOf 가 gh 를 부르는 사이 판정이 남았거나 카드가 나에게를 떠났을 수 있다. 그러면 맡기지 않는다.
      const ck = readJson(rp, {}).check;
      if (ck && (ck.hash === hash || (head && ck.head === head)) || !fs.existsSync(it.file)) continue;
      const r = chiefDm(`${q}/${it.id} 결과를 판정한다. 러너가 확인함을 자동으로 쓰지 못했다. chief 스킬대로 q check 로 판정을 남긴다.`, "runner");
      if (r.code !== 0) { out.error.push(`${it.id}: chief 봇에 못 맡겼다 · ${(r.err || r.out).trim().split("\n")[0] || `종료 코드 ${r.code}`}`); continue; }
      writeJson(rp, { ...readJson(rp, {}), chief_dm: [...asked, { hash, head, at: now() }] });
      save({ done: [...st.done, "chief"], chief_at: now() });
      autoNote(it, "chief 봇에 판정 맡김", "러너가 확인함을 자동으로 쓰지 못했다");
      out.chief.push(it.id);
      continue;
    }
    writeJson(rp, { ...readJson(rp, {}), check: { verdict: "확인함", memo: ok.memo, at: new Date().toISOString(), head: ok.head, hash, by: "runner",
      ...(carried.length ? { ack: carried.join(" / "), acked: v.verdict, ack_for: v.verdict_at } : {}) } });
    logEvent({ q, id: it.id, kind: "check", to: "확인함", head: ok.head, ref: hash, text: ok.memo });
    if (carried.length) prepend(it.file, "답", `주의 확인 (${v.verdict}): ${carried.join(" / ")}`, "runner");
    save({ done: [...st.done, "check"], integration: [...new Set([...st.integration, ...deploy])], deferred: [...new Set([...st.deferred, ...later])] });
    autoNote(it, "확인함 기록", ok.memo);
    out.check.push(it.id);
  }
  // 확인함인 줄기 가지 카드는 그 가지에 머지한다. draft 면 올리기와 머지로 두 번 부른다.
  for (const it of cards()) {
    const text = fs.readFileSync(it.file, "utf8"), base = baseOf(text);
    if (!base || !STEM.test(base) || busy(q, it.id)) continue;
    const crec = readJson(recPath(q, it.id), {}), ck = crec.check;
    // 머지 예약한 카드는 예약(reserved)이 CI 초록을 보고 머지한다.
    if (crec.reserve) continue;
    if (ck?.verdict !== "확인함" || ck.hash !== hashOf(resultOf(text))) continue;
    let r;
    const mhash = hashOf(resultOf(text)), mp = recPath(q, it.id);
    try {
      r = prRun(it);
      if (r.action === "ready") r = prRun(it);
    } catch (e) {
      const line = e.full ? e.message.split("\n")[0] : why(e);
      // 이 결과의 머지가 막혔다. q ls 의 runner_next 가 merge 를 거두어 주인 차례로 돌아간다. 다음 tick 에 다시 해 보고 되면 지운다.
      writeJson(mp, { ...readJson(mp, {}), merge_error: { hash: mhash, at: now(), why: line } });
      out.error.push(`${it.id}: ${line}`);
      continue;
    }
    if (fs.existsSync(mp)) { const cur = readJson(mp, {}); if (cur.merge_error) { delete cur.merge_error; writeJson(mp, cur); } }
    const after = findItem(q, it.id) ?? it;
    if (r.action === "ready") { autoNote(after, `PR 올림 (${stemKind(base)})`, `draft 였던 ${stemKind(base)} 카드 PR 을 리뷰 받을 수 있게 올렸다`); out.merge.push(`${it.id}: 올림`); continue; }
    autoNote(after, `${stemKind(base)} 가지에 머지함 ${base}`, `확인함 head ${String(ck.head ?? "").slice(0, 7)} 와 PR head 가 같다`);
    out.merge.push(it.id);
  }
  // 줄기 PR 은 러너가 열지 않는다. 카드가 모두 끝나면 관제판 줄기 머리줄에 「내보낼 수 있음」이 보이고,
  // 주인이 그 줄에서 내보내기 키(x → q land)를 눌렀을 때만 연다(dotagents/100). 여기서는 아무것도 하지 않는다.
  return { ...(out.check.length ? { cruise_check: out.check } : {}), ...(out.bounce.length ? { cruise_bounce: out.bounce } : {}),
    ...(out.ask.length ? { cruise_ask: out.ask } : {}), ...(out.merge.length ? { cruise_merge: out.merge } : {}),
    ...(out.chief.length ? { cruise_chief: out.chief } : {}), ...(out.error.length ? { cruise_error: out.error } : {}) };
}

// ---------- 머지 예약 ----------
// 주인이 q reserve(관제판 r)로 예약한 「나에게」 결과 카드를 예약한 차례대로 본다. Q_AUTO=0 이면 하지 않는다.
// 예약은 주인이 그때 본 PR head 의 승인이다. 러너가 main 에 머지하는 것은 이 카드뿐이다. 예약 없는 카드의 규칙은 그대로다.
//   head 가 승인한 head 이고 CI 초록(CI 가 없으면 head 7자가 든 시험 출력 exit 0) → q pr --run 과 같이 그 head 로 머지 → 끝.
//   CI 도는 중·GitHub 계산 중 → 기다린다. 뒤 카드는 따로 본다.
//   PR 이 base 보다 뒤(BEHIND) → gh pr update-branch 로 base 만 반영한다.
//     새 head 는 GitHub 이 만든 merge 커밋(web-flow 서명)이고, 첫 부모가 승인한 head, 다른 부모가 base 가지에 있을 때만 승인을 잇는다.
//   CI 실패·충돌·그 밖에 head 가 바뀜(일꾼 커밋)·PR 닫힘·결과가 바뀜 → 머지하지 않고 예약을 푼다. 카드는 나에게에 남고 q brief 경고 줄과 「## 자동」 블록에 까닭을 남긴다.
// 큐마다 한 tick 에 하나만 머지한다. 다음 PR 이 새 base 를 보게 한다.
// 예약 기록: .run/<번호>.json 의 reserve { pr, head, hash, at, from, seq }. 푼 까닭은 reserve_stop { at, why, pr, head } 다.
function reservedCards(q) {
  return files(q, "inbox").map((f) => item(q, "inbox", f)).map((it) => ({ it, rec: readJson(recPath(q, it.id), {}) }))
    .filter((x) => x.rec.reserve).sort((a, b) => (a.rec.reserve.seq ?? 0) - (b.rec.reserve.seq ?? 0) || a.rec.reserve.at - b.rec.reserve.at);
}
// 새 head 가 승인한 head 에 base 만 반영한 merge 커밋인가. 아니면 까닭을 돌려준다.
function baseUpdateOf(url, from, to, base) {
  const repo = (url.match(/github\.com\/([^/]+\/[^/]+)\/pull\//) ?? [])[1];
  let c;
  try { c = JSON.parse(gh(["api", `repos/${repo}/commits/${to}`])); } catch (e) { return { error: `커밋 ${to.slice(0, 7)} 을 읽지 못했다: ${why(e)}` }; }
  const parents = (c.parents ?? []).map((p) => p.sha);
  if (parents.length !== 2 || parents[0] !== from) return { why: `head 가 ${from.slice(0, 7)} → ${to.slice(0, 7)} 로 바뀌었다. 승인한 head 에 base 만 반영한 merge 커밋이 아니다` };
  if (c.committer?.login !== "web-flow" || !c.commit?.verification?.verified) return { why: `head ${to.slice(0, 7)} 는 GitHub 이 만든 갱신 커밋이 아니다` };
  let cmp;
  try { cmp = JSON.parse(gh(["api", `repos/${repo}/compare/${base}...${parents[1]}`])); } catch (e) { return { error: `base ${base} 와 비교하지 못했다: ${why(e)}` }; }
  if (!["behind", "identical"].includes(cmp.status)) return { why: `head ${to.slice(0, 7)} 가 반영한 커밋 ${parents[1].slice(0, 7)} 이 ${base} 에 없다` };
  return { ok: true };
}
function reserved(q) {
  if (!AUTO()) return {};
  const out = { merge: [], update: [], stop: [], error: [] };
  const stop = (it, rec, why, pr = null) => {
    const rp = recPath(q, it.id), cur = readJson(rp, {});
    delete cur.reserve;
    // 예약이 남긴 확인함도 지운다. 크루즈가 그 확인함으로 배치 가지에 머지하지 않게 한다.
    if (cur.check?.by === "reserve") delete cur.check;
    writeJson(rp, { ...cur, reserve_stop: { at: now(), why, pr: rec.reserve.pr, head: pr?.headRefOid ?? rec.reserve.head } });
    logEvent({ q, id: it.id, kind: "unreserve", head: rec.reserve.head, text: why });
    autoNote(it, `머지 예약 풀림: ${why}`, `예약한 head ${rec.reserve.head.slice(0, 7)} 를 머지하지 않았다. 주인 차례다`);
    out.stop.push(`${it.id}: ${why}`);
  };
  for (const { it, rec } of reservedCards(q)) {
    const r = rec.reserve, text = fs.readFileSync(it.file, "utf8"), res = resultOf(text);
    if (busy(q, it.id)) continue;
    if (res == null || hashOf(res) !== r.hash) { stop(it, rec, "예약한 뒤 결과가 바뀌었다"); continue; }
    if (it.pr !== r.pr) { stop(it, rec, `결과의 PR 이 예약한 ${prNum(r.pr)} 와 다르다`); continue; }
    if (rec.check?.verdict !== "확인함" || rec.check.head !== r.head) { stop(it, rec, "예약한 뒤 확인 기록이 바뀌었다"); continue; }
    let v;
    try { v = JSON.parse(gh(["pr", "view", r.pr, "--json", "state,isDraft,mergeable,mergeStateStatus,headRefOid,baseRefName,statusCheckRollup"])); }
    catch (e) { out.error.push(`${it.id}: ${prNum(r.pr)} ${why(e)}`); continue; }
    if (v.state === "MERGED") {
      // 누가 이미 머지했다. 승인한 head 면 자동 ⑤ 가 끝으로 보낸다.
      const rp = recPath(q, it.id), cur = readJson(rp, {}); delete cur.reserve; writeJson(rp, cur);
      logEvent({ q, id: it.id, kind: "unreserve", head: r.head, text: "PR 이 이미 머지됐다" });
      continue;
    }
    if (v.state !== "OPEN") { stop(it, rec, `PR 이 열려 있지 않다(${v.state})`, v); continue; }
    if (v.isDraft) { stop(it, rec, "PR 이 draft 다", v); continue; }
    let head = r.head;
    if (v.headRefOid !== r.head) {
      const u = baseUpdateOf(r.pr, r.head, v.headRefOid ?? "", v.baseRefName ?? "");
      if (u.error) { out.error.push(`${it.id}: ${u.error}`); continue; }
      if (!u.ok) { stop(it, rec, u.why, v); continue; }
      // base 만 반영한 갱신이다. 새 head 를 승인한 head 로 잇고 확인함 head 도 옮긴다. 머지는 새 CI 초록 뒤다.
      head = v.headRefOid;
      const rp = recPath(q, it.id), cur = readJson(rp, {});
      writeJson(rp, { ...cur, reserve: { ...cur.reserve, head, updated_from: r.head }, check: { ...cur.check, head } });
      logEvent({ q, id: it.id, kind: "check", to: cur.check?.verdict ?? null, head, ref: cur.check?.hash ?? null, text: `예약 head ${r.head.slice(0, 7)} → ${head.slice(0, 7)}` });
      autoNote(it, `머지 예약 이어 감: head ${r.head.slice(0, 7)} → ${head.slice(0, 7)}`, `${v.baseRefName} 만 반영한 갱신이다. 새 CI 초록 뒤 머지한다`);
    }
    if (v.mergeable === "CONFLICTING" || v.mergeStateStatus === "DIRTY") { stop(it, rec, `PR ${prNum(r.pr)} 이 ${v.baseRefName} 와 충돌한다`, v); continue; }
    const ci = ciOfView(v);
    if (ci.state === "red") { stop(it, rec, `CI 실패: ${ci.why}`, v); continue; }
    if (v.mergeStateStatus === "BEHIND") {
      try { gh(["pr", "update-branch", r.pr]); }
      catch (e) { stop(it, rec, `${v.baseRefName} 반영 갱신 실패: ${why(e)}`, v); continue; }
      autoNote(it, `머지 예약: ${v.baseRefName} 반영 갱신`, `PR ${prNum(r.pr)} 이 ${v.baseRefName} 보다 뒤다. base 만 merge 했다`);
      out.update.push(it.id);
      continue;
    }
    if (ci.state === "pending" || v.mergeable === "UNKNOWN" || v.mergeStateStatus === "UNKNOWN") continue;
    if (v.mergeStateStatus === "BLOCKED") { stop(it, rec, `PR ${prNum(r.pr)} 이 막혀 있다(리뷰나 필수 검사)`, v); continue; }
    let memo = "CI 초록";
    if (ci.state === "none") {
      const h7 = head.slice(0, 7);
      if (!capturesIn(res).some((f) => path.basename(f).includes(h7) && EXIT0.test(lastLineOf(f) ?? ""))) { stop(it, rec, `CI 가 없고 head ${h7} 시험 출력 exit 0 이 없다`, v); continue; }
      memo = `CI 없음 · head ${h7} 시험 출력 exit 0`;
    }
    // 머지는 q pr --run 과 같다. 확인함 head 와 미리 본 head 가 모두 승인한 head 여야 한다.
    try { prRun(item(q, "inbox", path.basename(it.file)), null, head); }
    catch (e) { stop(it, rec, `머지하지 못했다: ${e.full ? e.message.split("\n")[0] : why(e)}`, v); continue; }
    const after = findItem(q, it.id) ?? it;
    const rp = recPath(q, it.id), cur = readJson(rp, {}); delete cur.reserve; writeJson(rp, cur);
    autoNote(after, `예약 머지함 ${prNum(r.pr)} → ${v.baseRefName}`, `예약한 head ${head.slice(0, 7)} · ${memo}`);
    out.merge.push(it.id);
    // 큐마다 한 tick 에 하나다. 나머지는 다음 tick 에 새 base 로 본다.
    break;
  }
  return { ...(out.merge.length ? { reserve_merge: out.merge } : {}), ...(out.update.length ? { reserve_update: out.update } : {}),
    ...(out.stop.length ? { reserve_stop: out.stop } : {}), ...(out.error.length ? { reserve_error: out.error } : {}) };
}

// ④ q 를 돌리는 체크아웃을 origin/main 에 맞춘다. tick 마다 한 번. 결과는 ~/.queue/.pull.json 에 두고 q brief 가 경고를 읽는다.
const PULL_ROOT = () => process.env.Q_PULL_ROOT || path.resolve(HERE, "../..");
const pullPath = () => path.join(HOME(), ".pull.json");
function pull() {
  if (!AUTO()) return null;
  const root = PULL_ROOT();
  const save = (v) => { writeJson(pullPath(), { at: now(), root, ...v }); return v; };
  if (!fs.existsSync(path.join(root, ".git"))) return save({ warning: `경고: q 체크아웃을 pull 하지 않았다. ${root} 가 git 체크아웃이 아니다` });
  try {
    execFileSync(findBin("git"), ["fetch", "--quiet", "origin", "main"], { cwd: root, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
    const behind = Number(git(["rev-list", "--count", "HEAD..origin/main"], root).trim());
    if (!behind) return save({ behind: 0 });
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], root).trim();
    const dirty = git(["status", "--porcelain", "--untracked-files=no"], root).trim();
    if (branch !== "main" || dirty) return save({ behind, warning: `경고: q 체크아웃 ${root} 가 origin/main 보다 ${behind}커밋 뒤인데 pull 하지 않았다. ${branch !== "main" ? `브랜치가 main 이 아니라 ${branch} 다` : "추적 파일에 고친 것이 있다"}` });
    const from = git(["rev-parse", "--short=7", "HEAD"], root).trim();
    git(["pull", "--ff-only", "--quiet"], root);
    const to = git(["rev-parse", "--short=7", "HEAD"], root).trim();
    autoNote(null, `q 체크아웃 pull ${from}→${to}`, `origin/main 이 ${behind}커밋 앞섰다`);
    return save({ behind: 0, pulled: { from, to } });
  } catch (e) { return save({ warning: `경고: q 체크아웃을 pull 하지 못했다. ${why(e)}` }); }
}

// 큐 하나를 한 번 돌린다. 한 큐에 tick 이 겹치지 않게 잠근다.
function tickQueue(q) {
  ensure(q);
  const lock = path.join(rdir(q), "lock");
  try { fs.mkdirSync(lock); }
  catch {
    const age = now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    if (age < 5 * 60 * 1000) return { queue: q, skip: "다른 tick 이 돈다" };
    fs.rmSync(lock, { recursive: true, force: true }); fs.mkdirSync(lock);
  }
  try {
    const why = new Map();
    // PR 읽기(ciPoll)를 auto 보다 먼저 한다. auto 가 이 tick 에 읽은 충돌 여부로 바로 돌려보낸다(dotagents/080).
    const ci = ciPoll(q); const a = auto(q); const rv = reserved(q); const r = review(q); const c = cruise(q); const ls = landSweep(q); const sl = stemLanded(q); const m = summarize(q); const s = step(q, why); const t = talks(q);
    return { ...s, ...r, ...m, ...t, ...a, ...ci, ...rv, ...c, ...ls, ...sl, ...stalls(q, s, why) };
  }
  finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

// 카드의 「선행: 010, 020」 줄. 번호만 읽는다. 줄이 여럿이면(본문과 답) 모두 합친다. 답에 적은 선행이 본문 선행을 덮지 않는다.
const prereqOf = (text) => {
  const all = [...text.matchAll(/^선행:[ \t]*(.*)$/gm)].flatMap((m) => m[1].match(/\d+/g) ?? []);
  return all.filter((n, i) => all.findIndex((x) => Number(x) === Number(n)) === i);
};
const id3 = (n) => String(Number(n)).padStart(3, "0");
// 카드의 「찾은 곳: 큐/번호」 줄(q propose 가 쓴다)에서 같은 큐 q 의 번호. 줄이 여럿이거나 한 줄에 여럿이면 모두 합친다.
// 다른 큐 번호와 줄 뒤 덧말(「(PR https://…/pull/83)」)의 숫자는 읽지 않는다. q watch 가 줄기를 묶을 때 읽는다.
const fromOf = (text, q) => {
  const all = [...text.matchAll(/^찾은 곳:[ \t]*(.*)$/gm)]
    .flatMap((m) => [...m[1].matchAll(/(?:^|[\s,·(])([^\s/,·()]+)\/(\d+)(?![\w/])/g)].filter((x) => x[1] === q).map((x) => id3(x[2])));
  return [...new Set(all)];
};

// 일꾼 기록 한 건을 본다. 돌면 running, 멈췄으면 다시 띄우거나 질문으로 보낸다. 다른 일꾼은 건드리지 않는다.
function reap(q, w, out) {
  // 터미널을 읽지 못하면 도는 것으로 본다. 터미널이 끝났어도 같은 세션의 pi 가 돌면 도는 것이다.
  let live = alive(w.terminal, true);
  if (now() - w.started < MAX_RUN_MS && (live || cardPid(q, w.id))) { out.running.push(w.id); return true; }
  if (live) { try { term(["kill", w.terminal]); } catch {} live = false; }
  fs.rmSync(wkPath(q, w.id), { force: true });
  const still = files(q, "todo").find((f) => Number(idOf(f)) === Number(w.id));
  const rp = recPath(q, w.id);
  const rec = readJson(rp, {});
  if (!still) { writeJson(rp, { ...rec, stops: 0 }); return false; }
  rec.stops = (rec.stops ?? 0) + 1;
  writeJson(rp, rec);
  const it = item(q, "todo", still);
  logEvent({ q, id: it.id, kind: "worker_stop", to: rec.stops >= STOPS ? "final" : "retry", text: `결과 없이 끝남 ${rec.stops}/${STOPS}` });
  // 실행 중에 쌓인 말은 다시 띄우기 전에 답 블록으로 넣는다. 일꾼이 파일 맨 위부터 읽는다.
  const queued = readJson(sayPath(q, it.id), []);
  if (queued.length) { attachAnswers(it, queued); fs.rmSync(sayPath(q, it.id), { force: true }); }
  if (rec.stops >= STOPS) {
    prepend(it.file, "질문", stopQuestion(it, rec.stops));
    move(it, "inbox");
    // 위에서 붙인 답(unread)과 move 가 바꾼 기록을 지우지 않게 다시 읽는다.
    writeJson(rp, { ...readJson(rp, {}), stops: 0 });
    out.stopped.push(it.id);
    return false;
  }
  // ① 자동 후속이 켜져 있으면 「계속」 말에 직전 실행의 마지막 화면 줄을 넣고 카드에 자동 블록을 남긴다.
  const screen = AUTO() ? screenTail(w.terminal) ?? "(화면 없음)" : null;
  const r = launch(it, true, screen);
  if (blocked(it, r, out)) return false;
  if (screen != null && !r.error) autoNote(it, "같은 대화로 이어 띄움", `직전 실행이 결과 없이 끝났다: ${screen}`);
  (r.error ? out.errors : out.started).push(r.error ? `${it.id}: ${r.error}` : { id: it.id, terminal: r.started, cont: true });
  return !r.error;
}

// 쓸 모델이 없어 띄우지 못한 일. 같은 역할이라 그 큐의 다른 일도 못 띄운다.
//   해제가 30분 안이거나 아직 한 번도 띄우지 않은 일 → "hold". 할 일에 두고 model_held 에 까닭을 적는다. 다음 tick 에 다시 본다.
//   하던 일이고 해제가 멀다 → "asked". 모델과 한도 문구를 질문으로 나에게에 올린다.
function blocked(it, r, out) {
  const rp = recPath(it.queue, it.id);
  if (r.waiting || (r.none && !readJson(rp)?.launches)) { out.model_held = r.waiting ?? r.none; return "hold"; }
  if (!r.none) return null;
  noModel(it, r.none);
  writeJson(rp, { ...readJson(rp, {}), stops: 0 });
  out.no_model.push(it.id);
  return "asked";
}

// why: 띄울 수 있는데 띄우지 못한 카드의 까닭. stalls 가 읽는다.
function step(q, why = new Map()) {
  const out = { queue: q, running: [], started: [], stopped: [], asked: [], errors: [], no_model: [] };
  let active = 0;
  for (const w of workers(q)) if (reap(q, w, out)) active++;
  const finish = () => {
    for (const k of ["started", "stopped", "asked", "errors", "no_model"]) if (!out[k].length) delete out[k];
    return out;
  };
  // 선행 줄: 없는 번호를 적었으면 질문으로 돌려보낸다. 끝에 가지 않았으면 기다린다.
  const all = new Set(STATES.flatMap((s) => files(q, s)).map((f) => Number(idOf(f))));
  const done = doneIds(q);
  const ready = [];
  for (const f of files(q, "todo")) {
    const it = item(q, "todo", f);
    if (out.running.includes(it.id) || out.started.some((x) => x.id === it.id) || out.no_model.includes(it.id)) continue;
    const need = prereqOf(fs.readFileSync(it.file, "utf8")).map(Number);
    const missing = need.filter((n) => n === Number(it.id) || !all.has(n));
    if (missing.length) {
      prepend(it.file, "질문", `### 선행 없음\n선행 카드 ${missing.map((n) => String(n).padStart(3, "0")).join(", ")} 가 이 큐에 없다. 어떻게 할까?\n- A: 선행 줄을 고쳐 다시 넣는다 · 번호를 바로잡는다 (추천)\n- B: 그만둔다 · 끝으로 보낸다 (끝)`);
      move(it, "inbox");
      out.asked.push(it.id);
      continue;
    }
    if (need.every((n) => done.has(n))) ready.push(f);
  }
  const inbox = files(q, "inbox").length;
  if (inbox >= CAP) { out.held = `나에게 ${inbox}/${CAP}`; return finish(); }
  const todo = files(q, "todo");
  if (!todo.length && !active) { out.idle = true; return finish(); }
  const resumed = ready.filter((f) => readJson(recPath(q, idOf(f)))?.launches);
  const order = [...resumed, ...ready.filter((f) => !resumed.includes(f))];
  for (const f of order) {
    if (active >= WORKERS) break;
    const it = item(q, "todo", f);
    const r = launch(it, false);
    const b = blocked(it, r, out);
    if (b === "hold") { for (const g of order.slice(order.indexOf(f))) why.set(idOf(g), `모델 기다림: ${out.model_held}`); break; }
    if (b) continue;
    if (r.error) { why.set(it.id, `띄우기 실패: ${r.error}`); out.errors.push(`${r.id}: ${r.error}`); continue; }
    out.started.push({ id: r.id, terminal: r.started, cont: false });
    active++;
  }
  return finish();
}

// ---------- PR ----------
// T3 Code 의 빠른 git 버튼처럼, 결과 카드의 상태에 맞는 PR 동작 하나를 고른다. 카드는 머지될 때까지 나에게 남는다.
//   PR 없이 워크트리만 있다 → 「(커밋·)푸시·PR 올리기」 · draft → 「PR 올리기」 · 올라가 머지할 수 있다 → 「머지」
//   리뷰·검사 기다림, 충돌, 뒤처짐 → 「PR 보기」와 까닭 · 머지됐다 → 「끝으로」 · 닫혔다 → 「PR 보기」
function findBin(name) {
  for (const d of [...(process.env.PATH || "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", path.join(os.homedir(), ".local/bin")]) {
    const p = path.join(d, name);
    if (d && fs.existsSync(p)) return p;
  }
  return name;
}
const run = (bin, args, cwd) => execFileSync(bin, args, { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "pipe"], timeout: 120000 });
// gh 는 리포 밖에서 부른다. 리포 안에서 머지하면 --delete-branch 가 로컬 브랜치를 바꾸고 지운다.
const gh = (args, cwd = os.tmpdir()) => run(process.env.Q_GH || findBin("gh"), args, cwd);

// 줄기 PR 머지. 가지 → 행선지 PR 이고, 열려 있고, head 가 주인이 승인한 커밋일 때만 스쿼시 머지한다.
// 리포가 여럿인 줄기는 PR 도 여럿이다(pairs 는 [PR 주소, 승인한 head]). 모든 PR 을 먼저 읽어 하나라도 어긋나면 어느 것도 머지하지 않는다.
// 다 맞으면 차례로 머지한다. 머지 도중 gh 가 실패하면 그때까지 머지한 PR 을 알린다(GitHub 에 여러 PR 을 한 번에 머지하는 길은 없다).
function landMergeAll(branch, pairs) {
  const many = pairs.length > 1, at = (url) => (many ? `${url}: ` : "");
  for (const [url, head] of pairs) if (!head || !/^[0-9a-f]{7,40}$/.test(head)) throw new Error(`${at(url)}--head 에 주인이 승인한 커밋(7자 이상)을 준다. 머지하지 않았다.`);
  const prs = [], bad = [];
  for (const [url, head] of pairs) {
    let pr;
    try { pr = JSON.parse(gh(["pr", "view", url, "--json", "url,state,isDraft,headRefName,baseRefName,headRefOid"])); }
    catch (e) { bad.push(`${at(url)}PR 을 읽지 못했다: ${why(e)}.`); continue; }
    if (pr.headRefName !== branch) bad.push(`${at(url)}PR 의 가지가 ${pr.headRefName} 이다. ${branch} 줄기 PR 이 아니다.`);
    else if (pr.state !== "OPEN") bad.push(`${at(url)}PR 이 열려 있지 않다(${pr.state}).`);
    else if (!String(pr.headRefOid ?? "").startsWith(head)) bad.push(`${at(url)}승인한 head ${head.slice(0, 7)} 뒤에 PR 이 바뀌었다(지금 ${String(pr.headRefOid ?? "모름").slice(0, 7)}).`);
    prs.push({ ...pr, url: pr.url ?? url });
  }
  if (bad.length) throw new Error([...bad, many ? `PR ${pairs.length}개 중 어느 것도 머지하지 않았다.` : "머지하지 않았다."].join(" "));
  const done = [];
  for (const pr of prs) {
    try {
      if (pr.isDraft) gh(["pr", "ready", pr.url]);
      gh(["pr", "merge", pr.url, "--squash", "--delete-branch", "--match-head-commit", pr.headRefOid]);
    } catch (e) { throw new Error(`머지하지 못했다: ${many ? `${pr.url}: ` : ""}${why(e)}${done.length ? `. 이미 머지한 PR: ${done.map((d) => d.url).join(", ")}` : ""}`); }
    done.push(pr);
  }
  return done.map((pr) => `${branch} → ${pr.baseRefName} 스쿼시 머지함: ${pr.url}`);
}
const git = (args, cwd) => run(findBin("git"), args, cwd);
const why = (e) => String(e.stderr || e.message || e).trim().split("\n")[0];
// 줄기 가지 → 기본 브랜치 PR 을 연다. 머지는 하지 않는다. 연 가지는 그 기록(~/.queue/<큐>/.run/land.json)을 돌려준다.
// 본문에는 카드 목록과 배포 뒤에만 확인할 수 있는 [통합] 주의 줄을 「통합 시험에서 볼 것」, 미룬 [나중] 주의 줄을 「정할 것」으로 적는다.
// 러너는 이 함수를 부르지 않는다. 주인이 관제판 줄기 머리줄에서 내보내기 키(x)를 눌렀을 때만 연다(dotagents/100).
const landPath = (q) => path.join(rdir(q), "land.json");
// 머지한 가지에 남기는 기록. land.json 에서 지운 뒤에도 「이 카드들은 이미 그 PR 에 들어갔다」를 안다.
// 같은 토픽 카드를 하나도 새로 끝내지 않았으면 다시 내보내지 않는다(빈 PR 을 열지 않는다).
const landMergedPath = (q) => path.join(rdir(q), "land-merged.json");
// 주인이 내보내지 않기로 한 줄기(q land --drop). 원격 가지·카드는 그대로 두고 뺀 카드 번호·까닭·보낸 이만 남긴다.
// 뺀 뒤에 끝난 카드(번호가 기록에 없는 끝 카드)가 생기면 다시 보인다.
const landDroppedPath = (q) => path.join(rdir(q), "land-dropped.json");
// 줄기 가지마다 카드 목록·남은 카드·연 PR·머지한 카드 번호. q brief·관제판·q land 가 같이 쓴다.
// 큐 파일을 다 읽는다. 끝 카드를 열 장만 보이는 ls 항목으로 세면 오래된 끝 카드를 놓치기 때문이다.
// 제안 카드인데 결과에 PR 이 없다: 하지 않고 끝냈거나 고칠 것이 없었다. 줄기 가지에 넣은 것이 없으니 내보낼 것으로 세지 않는다.
const idleProposal = (text) => /^## 제안[ \t]*$/m.test(text) && !blocks(text).some((b) => b.head === "결과" && PR_URL.test(b.body));
// 줄기 PR 에 넣는 카드: 하지 않고 끝낸 제안은 뺀다.
const stemCards = (q, stem) => stem.ids.filter((id) => !stem.idle.includes(id)).map((id) => findItem(q, id)).filter(Boolean);
// 줄기 기록(agent-env/520). 가지마다 { blocked:{why,at}, failed:{error,at,to} } 다. 버림은 land-dropped.json 이다.
//   blocked: 리포가 보관(archived)됐거나 원격에 그 가지가 없다. tick·q land 가 gh 로 보고 쓰고, 풀리면 지운다.
//   failed: 마지막 내보내기(q land) 실패 문구. 다음 q brief·관제판 줄기 줄에 보인다. 내보내면 지운다.
const stemLogPath = (q) => path.join(rdir(q), "stem-log.json");
function stemLogSet(q, branch, patch) {
  const all = readJson(stemLogPath(q), {}), rec = { ...(all[branch] ?? {}) };
  for (const [k, v] of Object.entries(patch)) { if (v == null) delete rec[k]; else rec[k] = v; }
  fs.mkdirSync(rdir(q), { recursive: true });
  writeJson(stemLogPath(q), Object.keys(rec).length ? { ...all, [branch]: rec } : Object.fromEntries(Object.entries(all).filter(([b]) => b !== branch)));
}
const ARCHIVED = "리포 보관됨", NO_BRANCH = "원격 가지 없음";
// 리포마다 보관됐는가·원격에 그 가지가 있는가. 까닭 하나(막힘)나 null(열 수 있음), 못 읽으면 undefined 다.
// 리포 정보(repos/<리포>)는 info 로 받아 다시 묻지 않는다.
function stemBlockOf(repos, branch, info = {}) {
  for (const repo of repos) {
    let r = info[repo];
    if (!r) { try { r = JSON.parse(gh(["api", `repos/${repo}`])); } catch { return undefined; } }
    if (r.archived) return `${ARCHIVED}${repos.length > 1 ? ` (${repo})` : ""}`;
  }
  for (const repo of repos) {
    try { gh(["api", `repos/${repo}/branches/${branch}`]); }
    catch (e) { if (/HTTP 404|Not Found/.test(String(e.stderr ?? e.message))) return `${NO_BRANCH}${repos.length > 1 ? ` (${repo})` : ""}`; return undefined; }
  }
  return null;
}
function stemsOf(q) {
  const seen = readJson(landPath(q), {}), merged = readJson(landMergedPath(q), {}), dropped = readJson(landDroppedPath(q), {}), log = readJson(stemLogPath(q), {});
  const rows = STATES.flatMap((s) => files(q, s).map((f) => { const { it } = itemWithText(q, s, f); const text = fs.readFileSync(it.file, "utf8"); return { id: it.id, state: s, title: it.title, repos: reposOf(text), base: baseOf(text), topic: topicOf(text), idle: idleProposal(text), mtime: fs.statSync(it.file).mtimeMs }; }));
  const by = new Map();
  for (const it of rows.sort((a, b) => Number(a.id) - Number(b.id))) {
    if (!it.base) continue;
    if (!by.has(it.base)) by.set(it.base, []);
    by.get(it.base).push(it);
  }
  return [...by.entries()].map(([branch, cards]) => {
    const left = cards.filter((c) => c.state !== "done");
    const was = merged[branch] ?? null, fresh = cards.filter((c) => c.state === "done" && !c.idle && !(was?.ids ?? []).includes(c.id));
    const rec = log[branch] ?? {}, ready = !left.length && !seen[branch]?.url && fresh.length > 0 && STEM.test(branch);
    // 막힌 까닭·지난 내보내기 실패. 내보낼 때가 된 줄기에만 붙인다(agent-env/520).
    const notes = { ...(ready && rec.blocked ? { blocked: rec.blocked.why } : {}), ...(ready && rec.failed ? { failed: { error: rec.failed.error, at: rec.failed.at } } : {}) };
    return { ...notes, branch, kind: stemKind(branch), topic: cards.map((c) => c.topic).find(Boolean) ?? cards[0]?.title ?? branch,
      count: cards.length, ids: cards.map((c) => c.id), idle: cards.filter((c) => c.idle).map((c) => c.id), left: left.map((c) => ({ id: c.id, state: c.state })),
      repos: [...new Set(cards.flatMap((c) => c.repos))], url: seen[branch]?.url ?? null, urls: landUrls(seen[branch]), fresh: fresh.map((c) => c.id),
      // 끝난 시각: 카드가 모두 끝났으면 마지막 카드 파일 시각. q2 「끝난 줄기」가 날짜로 묶는다. 안 끝났으면 null.
      ended: left.length ? null : Math.max(...cards.map((c) => c.mtime)),
      // 내보낼 수 있음: 카드가 모두 끝났고, 아직 열어 둔 PR 이 없고, 지난 머지 뒤에 새로 끝난 카드가 있다.
      // 막힌(리포 보관됨·원격 가지 없음) 줄기는 내보낼 수 없다. blocked 까닭과 함께 보인다(agent-env/520).
      exportable: ready && !rec.blocked,
      // 뺌: q land --drop 으로 뺐고, 그 뒤에 새로 끝난 카드가 없다. q brief·ls·관제판에 보이지 않는다.
      dropped: Boolean(dropped[branch]) && cards.every((c) => c.state !== "done" || (dropped[branch].ids ?? []).includes(c.id)) };
  });
}
function stemLinesOf(q, id, body) {
  if (baseOf(body) || process.env.Q_QUEUE && process.env.Q_QUEUE !== q) return "";
  const src = findItem(q, id);
  if (!src) return "";
  const text = fs.readFileSync(src.file, "utf8"), base = baseOf(text), land = landBranchOf(text);
  if (!reposOf(body).every((r) => reposOf(text).includes(r))) return "";
  const line = (branch, topic) => `\n기준 브랜치: ${branch}${topic && !topicOf(body) ? `\n줄기: ${topic}` : ""}`;
  // 끝난 줄기(줄기 PR 카드, 또는 main 에 머지된 줄기 카드)에서 나온 제안은 「<토픽> 후속」 새 줄기다. 이미 후속이면 그 이름 그대로다.
  const closed = land ?? (base && (readJson(landMergedPath(q), {})[base]?.ids ?? []).includes(src.id) ? base : null);
  if (closed && STEM.test(closed)) {
    const was = topicOf(text) ?? stemsOf(q).find((x) => x.branch === closed)?.topic ?? closed.replace(STEM, "");
    const topic = /\s후속$/.test(was) ? was : `${was} 후속`;
    return line(stemBranchOf(topic), topic);
  }
  if (!base || !STEM.test(base)) return "";
  return line(base, topicOf(text));
}
// 카드의 「리포:」 줄 모두. 한 카드가 여러 리포를 고치면 줄이 여럿이다(한 줄에 리포 하나).
const reposOf = (text) => [...new Set([...text.matchAll(/^리포:[ \t]*(.+)$/gm)].flatMap((m) => m[1].split(/[\s,]+/)).filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r)))];
// land.json 기록의 PR 주소들. 리포가 여럿인 줄기는 prs 에 리포마다 하나다. 옛 기록은 url 하나다.
const landUrls = (rec) => (rec?.prs?.length ? rec.prs.map((p) => p.url) : rec?.url ? [rec.url] : []);
// 행선지(to)는 줄기 PR 의 base 다. 없으면 리포 기본 브랜치다(지금까지처럼). 기본 브랜치 머지는 곧 배포다.
// 행선지는 원격에 있는 가지여야 한다. 없는 이름은 create(--new)일 때만 기본 브랜치 머리에서 만든다. 아니면 PR 을 열지 않는다.
// 줄기 카드가 리포 여럿을 고치면 리포마다 PR 하나를 연다. 줄기 PR 카드는 한 장이고 PR 줄이 리포 수만큼이다(dotagents/360).
// 행선지가 어느 리포에서 어긋나면(못 읽음·없음) 어느 리포에도 PR 을 열지 않는다.
// 내보내기가 막히거나 실패하면 그 까닭을 줄기 기록(stem-log.json)에 남긴다. 다음 q brief·관제판 줄기 줄에 보인다(agent-env/520).
// 열면 실패·막힘 기록을 지운다. 남은 카드·없는 가지처럼 줄기가 아직 내보낼 때가 아니면 남기지 않는다.
function landOpen(q, branch, opts = {}) {
  const r = landOpenRaw(q, branch, opts);
  if (r.blocked) stemLogSet(q, branch, { blocked: { why: r.blocked, at: now() }, failed: null });
  else if (r.error && r.stem) stemLogSet(q, branch, { failed: { error: r.error, at: now(), to: opts.to ?? null } });
  else if (r.url && !r.already) stemLogSet(q, branch, { failed: null, blocked: null });
  return r;
}
function landOpenRaw(q, branch, { to = null, create = false } = {}) {
  const seen = readJson(landPath(q), {});
  if (seen[branch]?.url) {
    const rf = refreshLand(q, branch);
    return { url: seen[branch].url, urls: landUrls(seen[branch]), def: seen[branch].def ?? null, to: seen[branch].to ?? seen[branch].def ?? null, already: true, refreshed: rf?.names?.join("·") ?? (rf?.card ? "줄기 PR 카드의" : null) };
  }
  const stem = stemsOf(q).find((x) => x.branch === branch);
  if (!stem) return { error: `${q} 에 기준 브랜치가 ${branch} 인 카드가 없다.` };
  const left = stem.left;
  if (left.length) return { left: left.map((it) => `${it.id}(${LABEL[it.state]})`) };
  if (!stem.fresh.length) return { error: `${branch} 는 이미 머지한 카드뿐이라 새로 내보낼 것이 없다. PR 을 열지 않았다.` };
  if (stem.dropped) return { error: `${branch} 는 뺀 줄기다(q land --drop). PR 을 열지 않았다.` };
  const fail = (error) => ({ error, stem: true });
  const cards = stemCards(q, stem);
  const repos = stem.repos;
  if (!repos.length) return fail("카드에 「리포:」 줄이 없다. PR 을 열지 않았다.");
  if (to === branch) return { error: `행선지가 줄기 가지 ${branch} 와 같다. PR 을 열지 않았다.` };
  const many = repos.length > 1, at = (repo) => (many ? ` (${repo})` : "");
  // ① 리포마다 기본 브랜치와 행선지를 확인한다. 아직 아무것도 만들지 않는다.
  // 리포가 보관됐거나 원격에 줄기 가지가 없으면 PR 을 열려 하지 않고 그 까닭을 남긴다(agent-env/520).
  const plan = [], info = {};
  for (const repo of repos) {
    try { info[repo] = JSON.parse(gh(["api", `repos/${repo}`])); }
    catch (e) { return fail(`기본 브랜치를 읽지 못했다${at(repo)}: ${why(e)}. PR 을 열지 않았다.`); }
  }
  const block = stemBlockOf(repos, branch, info);
  if (block) return { blocked: block, error: `${branch} 는 ${block}. PR 을 열지 않았다. 빼려면 q land ${q} ${branch} --drop "${block}"` };
  for (const repo of repos) {
    const def = info[repo].default_branch;
    const dest = to ?? def;
    let found = true;
    if (dest !== def) {
      try { gh(["api", `repos/${repo}/git/ref/heads/${dest}`]); }
      catch (e) { if (!/HTTP 404|Not Found/.test(String(e.stderr ?? e.message))) return fail(`행선지 ${dest} 를 확인하지 못했다${at(repo)}: ${why(e)}. PR 을 열지 않았다.`); found = false; }
      if (!found && !create) return { error: `행선지 ${dest} 가 ${repo} 원격에 없다. 새로 만들려면 --to ${dest} --new 를 준다. PR 을 열지 않았다.` };
    }
    plan.push({ repo, def, to: dest, found });
  }
  // ② 없는 행선지를 만든다(--new).
  const made = [];
  for (const p of plan.filter((x) => !x.found)) {
    try {
      const sha = JSON.parse(gh(["api", `repos/${p.repo}/git/ref/heads/${p.def}`])).object.sha;
      gh(["api", "-X", "POST", `repos/${p.repo}/git/refs`, "-f", `ref=refs/heads/${p.to}`, "-f", `sha=${sha}`]);
      made.push(p.repo);
    } catch (e) { return fail(`행선지 ${p.to} 를 만들지 못했다${at(p.repo)}: ${why(e)}. PR 을 열지 않았다.`); }
  }
  // ③ 리포마다 PR 을 연다. 같은 가지 → 행선지 PR 이 이미 열려 있으면(앞서 한 리포만 열고 멈춘 때) 그것을 쓴다.
  const prs = [];
  for (const p of plan) {
    const isDef = p.to === p.def;
    const body = [`${q} 큐에서 \`${branch}\` 를 기준 브랜치로 한 카드 ${cards.length}장이 모두 끝났다. 이 PR 로 ${p.to} 에 한 번에 넣는다${isDef ? "(기본 브랜치 · 배포)" : ""}. 머지는 주인이 한다.`,
      ...(many ? ["", `이 줄기는 리포 ${repos.length}개(${repos.join(", ")})를 고친다. 리포마다 PR 하나이고, 주인은 모든 PR 의 head 를 확인한 뒤 함께 머지한다.`] : []), "",
      ...cards.map((it) => `- ${q}/${it.id} ${it.title}${it.pr ? ` · ${it.pr}` : ""}`),
      ...assumptionsBlock(q, branch, cards), ...integrationOf(q, branch), ...deferralOf(q, branch)].join("\n");
    let url = null;
    if (many) {
      try { url = JSON.parse(gh(["pr", "list", "--repo", p.repo, "--head", branch, "--base", p.to, "--state", "open", "--json", "url"]))[0]?.url ?? null; } catch {}
    }
    try { url ??= gh(["pr", "create", "--repo", p.repo, "--base", p.to, "--head", branch, "--title", `${branch} 줄기를 ${p.to} 에 넣는다`, "--body", body]).trim().split("\n").pop(); }
    catch (e) { return fail(`PR 을 열지 못했다${at(p.repo)}: ${why(e)}${prs.length ? `. 앞서 연 PR: ${prs.map((x) => x.url).join(", ")}. 다시 내보내면 그 PR 을 이어 쓴다` : ""}`); }
    prs.push({ repo: p.repo, url, def: p.def, to: p.to });
  }
  const one = (k) => { const v = [...new Set(prs.map((x) => x[k]))]; return v.length === 1 ? v[0] : v.join("·"); };
  const def = one("def"), dest = one("to"), deploy = prs.every((x) => x.to === x.def);
  fs.mkdirSync(rdir(q), { recursive: true });
  writeJson(landPath(q), { ...seen, [branch]: { url: prs[0].url, ...(many ? { prs } : {}), def, to: dest, at: now() } });
  landCard(q, branch, { dest, deploy, prs }, cards);
  return { url: prs[0].url, urls: prs.map((x) => x.url), prs, def, to: dest, made: made.length > 0, cards };
}
// 끝난 줄기를 내보내지 않고 뺀다. 원격 가지·카드 파일·land.json 은 건드리지 않는다.
function landDrop(q, branch, reason) {
  const stem = stemsOf(q).find((x) => x.branch === branch);
  if (!stem) return { error: `${q} 에 기준 브랜치가 ${branch} 인 카드가 없다.` };
  if (stem.left.length) return { left: stem.left.map((it) => `${it.id}(${LABEL[it.state]})`) };
  fs.mkdirSync(rdir(q), { recursive: true });
  writeJson(landDroppedPath(q), { ...readJson(landDroppedPath(q), {}), [branch]: { ids: stem.ids, why: reason, from: FROM(), at: now() } });
  return { ids: stem.ids };
}
// 관제판 행선지 고르기(x)에 보일 가지. 기본 브랜치와 release/*·staging*·develop* 원격 가지 몇 개다.
// 가지 목록은 날짜가 없어 이름 내림차순으로 고른다(release 번호가 큰 것이 먼저다).
// 리포가 여럿이면 모든 리포에 함께 있는 가지만 보인다. 기본 브랜치 이름이 리포마다 다르면 default 는 null 이고(「기본 브랜치」로 보인다),
// --to 없이 내보내 리포마다 제 기본 브랜치로 간다.
const DEST_RE = /^(release\/|staging|develop)/, DEST_MAX = 6;
function landDests(q, branch) {
  const stem = stemsOf(q).find((x) => x.branch === branch);
  if (!stem) return { error: `${q} 에 기준 브랜치가 ${branch} 인 카드가 없다.` };
  if (!stem.repos.length) return { error: "카드에 「리포:」 줄이 없다." };
  const defs = {}, sets = [];
  for (const repo of stem.repos) {
    try {
      defs[repo] = JSON.parse(gh(["api", `repos/${repo}`])).default_branch;
      sets.push(new Set(JSON.parse(gh(["api", `repos/${repo}/branches?per_page=100`])).map((b) => b.name)));
    } catch (e) { return { error: `가지 목록을 읽지 못했다${stem.repos.length > 1 ? ` (${repo})` : ""}: ${why(e)}` }; }
  }
  const defNames = new Set(Object.values(defs)), def = defNames.size === 1 ? [...defNames][0] : null;
  const others = [...sets[0]].filter((n) => sets.every((s) => s.has(n)) && !defNames.has(n) && n !== branch && DEST_RE.test(n)).sort().reverse().slice(0, DEST_MAX);
  return stem.repos.length === 1 ? { repo: stem.repos[0], default: def, branches: others } : { repos: stem.repos, default: def, defaults: defs, branches: others };
}

  // 줄기 PR 카드의 PR 이 머지됐는가. gh 를 못 읽으면 모른다(null).
// 리포가 여럿인 줄기는 PR 이 모두 머지됐을 때만 true 다.
function prMerged(urls) {
  try { return [].concat(urls).every((url) => JSON.parse(gh(["pr", "view", url, "--json", "state"])).state === "MERGED"); } catch { return null; }
}
// 줄기 PR 카드를 끝으로 보냈을 때 그 가지 기록을 지운다. land.json 의 그 가지 줄이 사라지고,
// 머지한 카드 번호는 land-merged.json 에 남겨, 같은 카드만으로 다시 빈 PR 을 열지 않는다.
// merged 를 안 주면 기록에 남은 PR 주소로 gh 에 물어 정한다. 주인이 o 로 끝낸 카드도 러너가 끝으로 보낸 카드도 같은 길이다.
function landClose(it, { merged = null } = {}) {
  const branch = landBranchOf(fs.readFileSync(it.file, "utf8"));
  if (!branch) return null;
  const seen = readJson(landPath(it.queue), {});
  if (!seen[branch]) return branch;
  const rec = seen[branch];
  landForget(it.queue, branch, merged ?? (rec.url ? prMerged(landUrls(rec)) : null));
  return branch;
}
// land.json 에서 그 가지 줄을 지운다. 머지했으면 그 가지 카드 번호를 land-merged.json 에 남긴다.
function landForget(q, branch, merged) {
  const { [branch]: rec, ...rest } = readJson(landPath(q), {});
  if (!rec) return;
  writeJson(landPath(q), rest);
  if (!merged) return;
  const ids = stemsOf(q).find((s) => s.branch === branch)?.ids ?? [];
  writeJson(landMergedPath(q), { ...readJson(landMergedPath(q), {}), [branch]: { ids, url: rec.url ?? null, at: now() } });
}
// ⑥ 줄기 PR 을 줄기 PR 카드 밖(GitHub·다른 카드)에서 머지하거나 닫으면 land.json 기록이 남아 그 가지를 다시 내보내지 못한다.
// 그 가지 카드가 모두 끝났으면 tick 이 PR 상태를 묻고, MERGED·CLOSED 면 landClose 와 같이 지운다. Q_AUTO=0 이면 하지 않는다.
// gh 는 기록마다 LAND_CHECK_MS 에 한 번만 부른다. 물은 시각은 그 기록의 checked 다.
const LAND_CHECK_MS = 10 * 60e3;
// ⑦ 줄기 가지를 q land 없이(에이전트·GitHub 에서 바로) 행선지에 머지하면 q 는 몰라서 그 줄기가 계속 「내보낼 수 있음」이다.
// 내보낼 수 있는 줄기마다(가지당 LAND_CHECK_MS 에 한 번) 그 가지를 head 로 한 머지된 PR 을 리포마다 찾는다.
// 줄기가 아닌 가지로 갔고 줄기 카드가 끝난 뒤(ended) 머지된 PR 이 모든 리포에 있으면 내보낸 것으로 보고 land-merged 에 남긴다.
// 예: q2 에이전트가 운영 PR 을 직접 머지해 관제판에 「운영 반영만 남음」으로 남았다.
const stemCheckPath = (q) => path.join(rdir(q), "stem-check.json");
function stemLanded(q) {
  if (!AUTO()) return {};
  // 막힌 줄기(리포 보관됨·원격 가지 없음)도 다시 본다. 풀렸으면 다시 내보낼 수 있다. 뺀 줄기는 보지 않는다(agent-env/520).
  const stems = stemsOf(q).filter((st) => (st.exportable || st.blocked) && !st.dropped);
  if (!stems.length) return {};
  const checked = readJson(stemCheckPath(q), {}), landed = [], blocked = [];
  for (const st of stems) {
    if (now() - (checked[st.branch] ?? 0) < LAND_CHECK_MS) continue;
    checked[st.branch] = now();
    const urls = [];
    for (const repo of st.repos) {
      let prs = [];
      try { prs = JSON.parse(gh(["pr", "list", "--repo", repo, "--head", st.branch, "--state", "merged", "--json", "url,baseRefName,mergedAt"])); } catch { prs = []; }
      const hit = prs.find((p) => !STEM.test(p.baseRefName ?? "") && Date.parse(p.mergedAt ?? "") >= (st.ended ?? Infinity));
      if (!hit) break;
      urls.push(hit.url);
    }
    if (!st.repos.length) continue;
    if (urls.length < st.repos.length) {
      // q 밖에서 머지되지 않았다. 리포가 보관됐거나 원격 가지가 없으면 내보낼 수 없다고 적는다. 못 읽으면(undefined) 그대로 둔다.
      const cause = stemBlockOf(st.repos, st.branch);
      if (cause === undefined || (cause ?? null) === (st.blocked ?? null)) continue;
      stemLogSet(q, st.branch, { blocked: cause ? { why: cause, at: now() } : null });
      if (cause) {
        blocked.push(st.branch);
        autoAppend({ at: now(), queue: null, id: null, title: null, did: `${q} 줄기를 내보낼 수 없음으로 기록 · ${st.branch}`, because: cause });
      }
      continue;
    }
    writeJson(landMergedPath(q), { ...readJson(landMergedPath(q), {}), [st.branch]: { ids: st.ids, url: urls[0], urls, at: now(), outside: true } });
    autoAppend({ at: now(), queue: null, id: null, title: null, did: `${q} 줄기를 내보낸 것으로 기록 · ${st.branch}`, because: `q 밖에서 머지됐다: ${urls.map(prNum).join(", ")}` });
    landed.push(st.branch);
  }
  writeJson(stemCheckPath(q), checked);
  return { ...(landed.length ? { stem_landed: landed } : {}), ...(blocked.length ? { stem_blocked: blocked } : {}) };
}
function landSweep(q) {
  if (!AUTO()) return {};
  const open = Object.entries(readJson(landPath(q), {})).filter(([, r]) => r?.url && now() - (r.checked ?? 0) >= LAND_CHECK_MS);
  if (!open.length) return {};
  const stems = stemsOf(q), cleared = [];
  for (const [branch, rec] of open) {
    if (stems.find((s) => s.branch === branch)?.left.length) continue;
    // 리포가 여럿이면 PR 이 모두 MERGED·CLOSED 일 때만 지운다. 모두 머지됐을 때만 머지한 것으로 본다.
    let state = null;
    try {
      const states = landUrls(rec).map((url) => JSON.parse(gh(["pr", "view", url, "--json", "state"])).state);
      state = states.every((x) => x === "MERGED") ? "MERGED" : states.every((x) => x === "MERGED" || x === "CLOSED") ? "CLOSED" : "OPEN";
    } catch {}
    if (state === "MERGED" || state === "CLOSED") {
      landForget(q, branch, state === "MERGED");
      autoAppend({ at: now(), queue: null, id: null, title: null, did: `${q} 줄기 PR 기록을 지움 · ${branch}`, because: `PR ${prNum(rec.url)} 이 ${state === "MERGED" ? "머지됐다" : "닫혔다"}` });
      cleared.push(branch);
      continue;
    }
    const cur = readJson(landPath(q), {});
    if (cur[branch]) writeJson(landPath(q), { ...cur, [branch]: { ...cur[branch], checked: now() } });
  }
  return cleared.length ? { land_cleared: cleared } : {};
}

// 줄기 PR 카드: 줄기 PR 을 연 뒤 「나에게」에 두는 결과 카드다. 주인은 다른 카드처럼 관제판 m 으로 스쿼시 머지한다.
// 「기준 브랜치:」 줄이 없어 줄기 카드로 세지 않는다. 「줄기 PR:」 줄(stem/ 은 「줄기」, batch/ 는 「배치」)이 있으면 검토·결과 검사·크루즈가 건너뛴다.
const landBranchOf = (text) => (text.match(/^(?:배치|줄기) PR:[ \t]*(\S+)/m) ?? [])[1] ?? null;
// 그 줄기 가지 카드들이 결과에 쓴 「가정:」 줄. 줄기 PR 본문과 줄기 PR 카드가 같은 목록을 쓴다. 하나도 없으면 절을 넣지 않는다.
function assumptionLines(q, branch, cards) {
  const out = [];
  for (const it of cards) {
    const text = fs.readFileSync(it.file, "utf8");
    if (baseOf(text) !== branch) continue;
    for (const l of assumptionsOf(text)) out.push(`- ${q}/${it.id} ${l}`);
  }
  return out;
}
const ASSUME_HEAD = "카드의 일꾼이 묻지 않고 추천안으로 정한 것이다. 뒤집으려면 그 카드에 답한다.";
// PR 본문에 서는 절. 줄이 하나도 없으면 절을 넣지 않는다.
const blockOf = (name, head, lines) => (lines.length ? ["", `## ${name}`, head, ...lines] : []);
const assumptionsBlock = (q, branch, cards) => blockOf("가정한 것", ASSUME_HEAD, assumptionLines(q, branch, cards));
// PR 본문에서 그 절을 새 줄로 바꿔 끼운다. 다른 절은 그대로 두고, 새 줄이 없으면 절을 지운다.
// last 면 본문 끝에 서고, 아니면 첫 절(카드 목록 뒤)에 선다.
function withSection(body, name, head, lines, { last = false } = {}) {
  const kept = [];
  let skip = false;
  for (const l of body.replace(/\s+$/, "").split("\n")) {
    if (/^## /.test(l)) skip = l.trim() === `## ${name}`;
    if (!skip) kept.push(l);
  }
  if (lines.length) {
    const sec = ["", `## ${name}`, head, ...lines];
    if (last) kept.push(...sec);
    else { const at = kept.findIndex((l) => /^## /.test(l)); if (at < 0) kept.push(...sec); else kept.splice(at, 0, ...sec); }
  }
  return `${kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
const withAssumptions = (body, lines) => withSection(body, "가정한 것", ASSUME_HEAD, lines);
// 줄기 PR 본문의 가정·정한 것을 한 번에 새로 쓴다. 돌려주는 이름은 이번에 바뀔 절이다.
function withLists(body, { assumed, deferred }) {
  const a = withAssumptions(body, assumed), d = withSection(a, "정할 것", DEFER_HEAD, deferred, { last: true });
  const names = [a !== body && "「가정한 것」", d !== a && "「정할 것」"].filter(Boolean);
  return { body: d, names };
}
// 줄기 PR 카드의 결과 본문에서 「가정한 것:」·「정할 것:」 절반 새 줄로 바꿔 끼운다. 그 절들은 결과 끝에 차례로 선다.
function withCardLists(res, sections) {
  const heads = sections.map(([name]) => `${name}:`);
  const kept = [];
  let skip = false;
  for (const l of res.replace(/\s+$/, "").split("\n")) {
    if (!skip && heads.includes(l.trim())) { skip = true; continue; }
    if (skip) { if (/^-\s/.test(l.trim())) continue; skip = false; }
    kept.push(l);
  }
  return [...kept, ...sections.filter(([, lines]) => lines.length).flatMap(([name, lines]) => ["", `${name}:`, ...lines])].join("\n");
}
// 그 가지의 줄기 PR 카드(「배치 PR:」·「줄기 PR:」 줄이 그 가지인 나에게 카드).
function landCardOf(q, branch) {
  for (const f of files(q, "inbox")) {
    const it = item(q, "inbox", f), text = fs.readFileSync(it.file, "utf8");
    if (landBranchOf(text) === branch) return { it, text };
  }
  return null;
}
// 주인이 가정을 뒤집거나 미룬 주의를 정하고 그 카드를 다시 끝내면 줄기 PR 본문과 카드의 목록이 옛 줄로 남는다.
// 열어 둔 줄기 PR 이 있으면 지금 결과로 다시 쓴다. gh 를 읽지 못하면 카드만 새로 쓰고 까닭을 돌려준다.
// refreshed 는 이번에 바뀐 절 이름이다. q land 가 그 이름으로 알린다.
function refreshLand(q, branch) {
  if (!readJson(landPath(q), {})[branch]?.url) return null;
  const stem = stemsOf(q).find((s) => s.branch === branch);
  const cards = stem ? stemCards(q, stem) : [];
  const assumed = assumptionLines(q, branch, cards), deferred = deferLines(q, branch), out = { branch, changed: false, body: false, card: false };
  const rec = readJson(landPath(q), {})[branch];
  // 리포가 여럿이면 PR 마다 본문을 다시 쓴다.
  for (const url of landUrls(rec)) {
    try {
      const v = JSON.parse(gh(["pr", "view", url, "--json", "body"]));
      if (typeof v.body !== "string") out.body_skip = "PR 본문을 읽지 못했다";
      else {
        const next = withLists(v.body, { assumed, deferred });
        if (next.body !== v.body) { gh(["pr", "edit", url, "--body", next.body]); out.body = true; out.changed = true; out.names = next.names; }
      }
    } catch (e) { out.body_skip = why(e); }
  }
  const card = landCardOf(q, branch);
  if (card) {
    const m = card.text.match(/^([\s\S]*?^## 결과[^\n]*\n\n)([\s\S]*)$/m);
    if (m) {
      const next = `${m[1]}${withCardLists(m[2], [["가정한 것", assumed], ["정할 것", deferred]])}\n`;
      if (next !== card.text) {
        fs.writeFileSync(card.it.file, next); out.card = true; out.changed = true;
        logEvent({ q, id: card.it.id, kind: "edit", head: "결과", ref: hashOf(resultOf(next)), text: "줄기 PR 카드 목록 갱신" });
      }
    }
  }
  return out;
}
// 「행선지:」 줄은 줄기 PR 의 base 다. 기본 브랜치면 「(기본 · 배포)」를 붙인다. 관제판 할 일 줄이 읽는다.
const LAND_TO = /^행선지:[ \t]*(\S+)(.*)$/m;
// 리포가 여럿이면 「리포:」 줄과 「PR:」 줄이 리포마다 하나다. 카드는 한 장이고 m 한 번이 모든 PR 을 함께 머지한다.
function landCard(q, branch, { dest, deploy, prs }, cards) {
  const id = nextId(q), kind = stemKind(branch), title = `${kind} ${branch} 를 ${dest} 에 넣는다`, many = prs.length > 1;
  const assumed = assumptionLines(q, branch, cards), deferred = deferLines(q, branch);
  const res = [`${branch} 줄기 카드 ${cards.length}장이 모두 끝나 ${dest} 로 가는 PR ${many ? `${prs.length}개(리포마다 하나)를` : "을"} 열었다`,
    `통합 시험 뒤 관제판에서 m 으로 ${many ? "모든 PR 을 함께" : "한 번에"} 스쿼시 머지한다`, "못 한 것 없음",
    ...prs.map((p) => `PR: ${p.url}`), "머지: squash · 줄기를 커밋 하나로 넣는다", "완료 조건:", ...cards.map((it) => `- [x] ${q}/${it.id} ${it.title} · 끝`),
    ...(assumed.length ? ["", "가정한 것:", ...assumed] : []), ...(deferred.length ? ["", "정할 것:", ...deferred] : [])].join("\n");
  fs.writeFileSync(path.join(sdir(q, "inbox"), `${id}-${slug(title)}.md`), `# ${title}\n${prs.map((p) => `리포: ${p.repo}\n`).join("")}${kind} PR: ${branch}\n행선지: ${dest}${deploy ? " (기본 · 배포)" : ""}\n\n## 결과 · ${stamp()}\n\n${res}\n`);
  logEvent({ q, id, kind: "add", to: "inbox", n: 1, text: title });
}

// 그 가지 카드마다 러너가 넘긴 꼬리표 줄(rec.cruise[field])과 아직 넘기지 않은 꼬리표 줄이다. 줄은 카드 번호와 함께 쓴다.
function carriedLines(q, branch, field, tag) {
const out = [];
  for (const s of STATES) for (const f of files(q, s)) {
    const it = item(q, s, f), text = fs.readFileSync(it.file, "utf8");
    if (baseOf(text) !== branch) continue;
    const rec = readJson(recPath(q, it.id), {}), done = rec.cruise?.[field] ?? [];
    for (const l of done) out.push(`- ${q}/${it.id} ${l}`);
    const v = verdictOnly(rec.review);
    if (v?.hash == null || v.hash !== hashOf(resultOf(text) ?? "")) continue;
    for (const l of v.cautions ?? []) {
      if (tagOf(l) !== tag) continue;
      const line = untag(l);
      if (!done.includes(line)) out.push(`- ${q}/${it.id} ${line}`);
    }
  }
  return out;
  }
// 줄기 PR 본문과 줄기 PR 카드에 서는 절. 줄이 하나도 없으면 절을 넣지 않는다.
const DEPLOY_HEAD = "배포 뒤에만 확인할 수 있는 주의다. 통합 시험에서 이 줄을 본다.";
const DEFER_HEAD = "되돌리기 쉬운 결정이라 카드 일꾼이 미룬 주의다. 머지를 막지 않는다. 지금 정하려면 그 카드에 답한다.";
const deferLines = (q, branch) => carriedLines(q, branch, "deferred", "later");

const integrationOf = (q, branch) => blockOf("통합 시험에서 볼 것", DEPLOY_HEAD, carriedLines(q, branch, "integration", "deploy"));
// 줄기 PR 본문 「정할 것」. 배포와 상관없이 주인이 한 번에 보는 목록이다.
const deferralOf = (q, branch) => blockOf("정할 것", DEFER_HEAD, deferLines(q, branch));

const BLOCKED = { BLOCKED: "리뷰나 검사를 기다린다", DIRTY: "기본 브랜치와 충돌한다", BEHIND: "기본 브랜치보다 뒤처졌다. GitHub 에서 브랜치를 갱신한다", UNKNOWN: "머지할 수 있는지 GitHub 이 아직 계산 중이다" };

// 열린 PR 이면 머지할 때 쓸 방식과 출처(method·method_from, 못 정하면 method_error)도 낸다. flag 는 --method 값이다.
function prState(it, flag = null) {
  const text = fs.readFileSync(it.file, "utf8");
  const wt = ((text.match(/^워크트리:\s*(\S+)/m) ?? [])[1] ?? "").replace(/^~(?=\/)/, os.homedir()) || null;
  const lurls = landBranchOf(text) ? landPrUrlsOf(text) : [];
  if (lurls.length > 1) return landPrState(it, text, lurls, flag);
  if (it.pr) {
    let v;
    try { v = JSON.parse(gh(["pr", "view", it.pr, "--json", "number,url,isDraft,state,title,mergeable,mergeStateStatus,headRefOid,headRefName,baseRefName,additions,deletions,commits,files"])); }
    catch (e) { return { action: "view", label: "PR 보기", hint: `PR 을 읽지 못했다: ${why(e)}`, pr: { url: it.pr } }; }
    const pr = { url: v.url, number: v.number, draft: Boolean(v.isDraft), state: v.state, merge: v.mergeStateStatus ?? null, head: v.headRefOid ?? null,
      head_branch: v.headRefName ?? null, base: v.baseRefName ?? null, commits: v.commits?.length ?? null, additions: v.additions ?? null, deletions: v.deletions ?? null,
      files: (v.files ?? []).map((f) => ({ path: f.path, add: f.additions ?? 0, del: f.deletions ?? 0 })) };
    if (v.state === "MERGED") return it.state === "inbox" ? { action: "finish", label: "끝으로", hint: "머지됐다. 카드를 끝으로 보낸다", pr } : { action: "view", label: "PR 보기", hint: "머지됐다", pr };
    if (v.state === "CLOSED") return { action: "view", label: "PR 보기", hint: "닫혔다", pr };
    const m = methodOf(it, v.url ?? it.pr, flag);
    // 스펙이 기준 브랜치를 정했으면 PR base 가 그 가지여야 머지한다.
    const expected = baseOf(text), base = expected ? { base_expected: expected } : {};
    if (v.isDraft) return { action: "ready", label: "PR 올리기", hint: "draft 를 리뷰 받을 수 있게 올린다. 카드는 머지될 때까지 나에게 남는다", pr, ...m, ...base };
    if (expected && pr.base && pr.base !== expected) {
      const why = `PR base ${pr.base} 가 스펙의 기준 브랜치 ${expected} 와 다르다`;
      return { action: "view", label: "PR 보기", hint: `${why}. 머지하지 않는다. PR base 를 ${expected} 로 바꾼다`, pr, ...m, ...base, base_error: why };
    }
    if (BLOCKED[v.mergeStateStatus]) return { action: "view", label: "PR 보기", hint: BLOCKED[v.mergeStateStatus], pr, ...m, ...base };
    const c = cautionOf(text, readJson(recPath(it.queue, it.id), {}));
    const caution = c ? { caution: { verdict: c.verdict, lines: c.lines, deploy: deployOnly(c) } } : {};
    // 줄기 PR 이 리포 기본 브랜치로 가면 머지가 곧 배포다. 관제판 m 이 한 번 더 묻는다(deploy). 기본 브랜치를 못 읽으면 묻는 쪽으로 둔다.
    const deploy = landBranchOf(text) && pr.base ? { deploy: landDeploy(v.url ?? it.pr, pr.base) ? pr.base : null } : {};
    return { action: "merge", label: "머지", hint: `머지하고 원격 브랜치와 일꾼 워크트리를 지운다${it.state === "inbox" ? ". 카드를 끝으로 보낸다" : ""}`, pr, ...m, ...base, ...caution, ...deploy };
  }
  if (wt && fs.existsSync(wt)) {
    const dirty = git(["status", "--porcelain"], wt).trim().length > 0;
    return dirty ? { action: "commit_push_pr", label: "커밋·푸시·PR 올리기", hint: "고친 파일을 커밋하고 브랜치를 올려 PR 을 연다", worktree: wt }
      : { action: "push_pr", label: "푸시·PR 올리기", hint: "브랜치를 올려 PR 을 연다", worktree: wt };
  }
  return { action: "none", label: "PR 없음", hint: "결과에 PR 주소나 워크트리가 없다" };
}

// 줄기 PR 카드 결과의 「PR:」 줄 주소들. 리포가 여럿인 줄기는 리포마다 한 줄이다.
const landPrUrlsOf = (text) => [...new Set([...(resultOf(text) ?? "").matchAll(/^\s*PR:\s*(https:\/\/github\.com\/[^\s)]+\/pull\/\d+)/gm)].map((m) => m[1]))];
// 리포가 여럿인 줄기 PR 카드의 PR 상태. PR 마다 읽어 하나로 모은다(dotagents/360).
//   모두 머지됐다 → 「끝으로」 · 하나라도 닫혔거나 못 읽거나 막혔다 → 「PR 보기」와 까닭 · 나머지는 「머지」.
//   머지의 head 는 열린 PR 의 head 를 「,」로 이은 글이다. 관제판 m 은 이 글을 --head 로 그대로 돌려주고, prRun 이 PR 마다 나눠 확인한다.
function landPrState(it, text, urls, flag) {
  const vs = [];
  for (const url of urls) {
    try { vs.push(JSON.parse(gh(["pr", "view", url, "--json", "number,url,isDraft,state,title,mergeable,mergeStateStatus,headRefOid,headRefName,baseRefName,additions,deletions,commits,files"]))); }
    catch (e) { return { action: "view", label: "PR 보기", hint: `PR 을 읽지 못했다(${url}): ${why(e)}`, pr: { url: urls[0], urls }, multi: true }; }
  }
  const open = vs.filter((v) => v.state === "OPEN");
  const sum = (k) => vs.reduce((n, v) => n + (v[k] ?? 0), 0);
  const pr = { url: (open[0] ?? vs[0]).url ?? urls[0], urls, number: (open[0] ?? vs[0]).number ?? null, draft: open.some((v) => v.isDraft), state: open.length ? "OPEN" : vs.every((v) => v.state === "MERGED") ? "MERGED" : "CLOSED",
    head: open.map((v) => v.headRefOid ?? "").join(","), heads: open.map((v) => ({ url: v.url, head: v.headRefOid ?? null })), head_branch: vs[0].headRefName ?? null,
    base: [...new Set(vs.map((v) => v.baseRefName))].join("·"), additions: sum("additions"), deletions: sum("deletions"), commits: sum("commits") || null,
    files: vs.flatMap((v) => (v.files ?? []).map((f) => ({ path: f.path, add: f.additions ?? 0, del: f.deletions ?? 0 }))) };
  if (!open.length && pr.state === "MERGED") return it.state === "inbox" ? { action: "finish", label: "끝으로", hint: `PR ${vs.length}개가 모두 머지됐다. 카드를 끝으로 보낸다`, pr, multi: true } : { action: "view", label: "PR 보기", hint: "머지됐다", pr, multi: true };
  const closed = vs.filter((v) => v.state === "CLOSED");
  if (closed.length) return { action: "view", label: "PR 보기", hint: `닫힌 PR 이 있다: ${closed.map((v) => v.url).join(", ")}`, pr, multi: true };
  const blocked = open.find((v) => BLOCKED[v.mergeStateStatus]);
  if (blocked) return { action: "view", label: "PR 보기", hint: `${blocked.url}: ${BLOCKED[blocked.mergeStateStatus]}`, pr, multi: true };
  const m = methodOf(it, pr.url, flag);
  const deploy = open.find((v) => landDeploy(v.url, v.baseRefName));
  return { action: "merge", label: "머지", hint: `열린 PR ${open.length}개를 모두 확인한 head 로만 함께 머지한다${it.state === "inbox" ? ". 카드를 끝으로 보낸다" : ""}`, pr, multi: true, ...m, deploy: deploy ? deploy.baseRefName : null };
}
function landDeploy(url, base) {
  const repo = (String(url).match(/github\.com\/([^/]+\/[^/]+)\/pull\//) ?? [])[1];
  if (!repo) return true;
  try { return JSON.parse(gh(["api", `repos/${repo}`])).default_branch === base; } catch { return true; }
}
// 리포가 허용하는 머지 방식. 스쿼시가 먼저다. 결과의 「머지:」 줄도 --method 도 없을 때의 기본이다.
function mergeMethod(url) {
  const repo = (url.match(/github\.com\/([^/]+\/[^/]+)\/pull\//) ?? [])[1];
  const r = JSON.parse(gh(["repo", "view", repo, "--json", "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"]));
  if (r.squashMergeAllowed) return "squash";
  if (r.mergeCommitAllowed) return "merge";
  if (r.rebaseMergeAllowed) return "rebase";
  throw new Error(`${repo} 가 허용하는 머지 방식이 없다.`);
}

// 카드가 고를 수 있는 머지 방식. rebase 는 고를 수 없다(리포 기본으로만 온다).
const METHODS = ["merge", "squash"];
const METHOD_FROM = { result: "결과의 「머지:」 줄", flag: "--method 플래그", default: "기본(리포가 허용하는 방식, 스쿼시 먼저)" };
// 가장 새 「## 결과」의 「머지: <merge|squash>[ · 까닭]」 줄. 코드 블록 안 줄은 읽지 않는다. 없으면 null.
const MERGE_LINE = /^\s*(?:[-*]\s+)?머지\s*:\s*(.*?)\s*$/;
function mergeLineOf(text) {
  const res = resultOf(text);
  if (res == null) return null;
  const vals = [];
  let fence = null;
  for (const l of res.split("\n")) {
    // 코드 블록은 ``` 나 ~~~ 로 열고 같은 표시로 닫는다.
    const f = (l.match(/^\s*(`{3,}|~{3,})/) ?? [])[1];
    if (f && (!fence || f[0] === fence)) { fence = fence ? null : f[0]; continue; }
    const m = !fence && l.match(MERGE_LINE);
    if (m) vals.push(m[1].split(/\s+·\s+/)[0].trim());
  }
  if (!vals.length) return null;
  if (new Set(vals).size > 1) return { error: `결과에 「머지:」 줄이 둘 이상이고 값이 다르다(${vals.join(", ")}). 하나만 쓴다` };
  return METHODS.includes(vals[0]) ? { method: vals[0] } : { error: `결과의 「머지: ${vals[0]}」 값이 merge·squash 가 아니다` };
}
// --method 값. 틀리면 보기에서도 멈춘다.
function methodFlag(v) {
  if (!METHODS.includes(v)) throw new Error(`--method ${v ?? "(값 없음)"} 는 쓸 수 없다. merge·squash 중 하나다`);
  return v;
}
// 쓸 머지 방식과 출처. 플래그 > 결과 줄 > 리포 기본. 못 정하면 method 가 null 이고 method_error 에 까닭이 있다.
function methodOf(it, url, flag) {
  if (flag) return { method: flag, method_from: "flag" };
  const line = mergeLineOf(fs.readFileSync(it.file, "utf8"));
  if (line) return line.error ? { method: null, method_from: "result", method_error: `${line.error}. 머지하지 않는다. 결과를 고치거나 --method merge|squash 를 준다` } : { method: line.method, method_from: "result" };
  try { return { method: mergeMethod(url), method_from: "default" }; }
  catch (e) { return { method: null, method_from: "default", method_error: why(e) }; }
}
const methodText = (m) => `머지 방식: ${m.method ?? "못 정함"} · ${m.method ? METHOD_FROM[m.method_from] : m.method_error}`;

// 머지한 카드의 일꾼 워크트리와 로컬 브랜치를 지운다. 「지움」이나 「남김: 까닭」, 워크트리가 없으면 null.
// 약속된 자리 안의 연결 워크트리이고, 고친 파일이 없고, HEAD 가 PR 머리 커밋일 때만 지운다.
// 자리는 ~/worktrees 와 옛 자리 둘이다. Q_WORKTREES 를 주면 그 한 곳만 본다.
const WORKTREES = () => process.env.Q_WORKTREES ? [process.env.Q_WORKTREES] : [path.join(os.homedir(), "worktrees"), path.join(os.homedir(), ".herdr/worktrees")];
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
function cleanWorktree(it, pr) {
  const wt = ((fs.readFileSync(it.file, "utf8").match(/^워크트리:\s*(\S+)/m) ?? [])[1] ?? "").replace(/^~(?=\/)/, os.homedir());
  if (!wt || !fs.existsSync(wt)) return null;
  if (!WORKTREES().some((root) => realOr(wt).startsWith(`${realOr(root)}/`))) return "남김: 워크트리 자리 밖이다";
  try {
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], wt).trim();
    if (common === git(["rev-parse", "--path-format=absolute", "--git-dir"], wt).trim()) return "남김: 원래 체크아웃이다";
    if (git(["status", "--porcelain"], wt).trim()) return "남김: 고친 파일이 있다";
    if (!pr?.head) return "남김: PR 머리 커밋을 읽지 못했다";
    if (git(["rev-parse", "HEAD"], wt).trim() !== pr.head) return "남김: PR 에 없는 커밋이 있다";
    const branch = git(["branch", "--show-current"], wt).trim();
    const main = path.dirname(common);
    git(["worktree", "remove", wt], main);
    if (branch) git(["branch", "-D", branch], main);
    return "지움";
  } catch (e) { return `남김: ${why(e)}`; }
}

function prRun(it, flag = null, expectedHead = null, ack = null) {
  const st = prState(it, flag);
  // 결과의 「머지:」 줄이 틀렸으면 PR 올리기부터 멈춘다. 머지 전에 고치게 한다. 이미 머지된 카드는 끝으로 보낸다.
  if (!flag && st.action !== "finish") { const line = mergeLineOf(fs.readFileSync(it.file, "utf8")); if (line?.error) throw new Error(`${line.error}. 아무것도 하지 않았다. 결과를 고치거나 --method merge|squash 를 준다`); }
  let url = st.pr?.url ?? null, method = null, worktree = null, decisions = null;
  if (st.base_error) throw new Error(`${st.base_error}. 머지하지 않았다. PR base 를 ${st.base_expected} 로 바꾼 뒤 머지한다.`);
  // 리포가 여럿인 줄기 PR 카드: 열린 PR 마다 미리 본 head(「,」로 이은 글)가 맞을 때만 모두 머지한다. 하나라도 어긋나면 어느 것도 머지하지 않는다.
  if (st.multi && st.action === "merge") {
    const heads = String(expectedHead ?? "").split(",").map((h) => h.trim()).filter(Boolean);
    if (heads.length !== st.pr.heads.length) throw new Error(`줄기 PR ${st.pr.heads.length}개의 head 를 모두 --head 로 준다(「,」로 잇는다). 머지하지 않았다.`);
    const done = landMergeAll(landBranchOf(fs.readFileSync(it.file, "utf8")), st.pr.heads.map((h, k) => [h.url, heads[k]]));
    prepend(it.file, "답", done.join("\n"));
    landClose(it, { merged: true });
    let decisions = null;
    if (it.state === "inbox") { const m = move(it, "done"); decisions = recordDecisions(m, fs.readFileSync(m.file, "utf8")); }
    return { ok: true, url: st.pr.url, urls: st.pr.urls, action: "merge", method: "squash", method_from: st.method_from, ...(decisions ? { decisions } : {}) };
  }
  if (st.action === "ready") { gh(["pr", "ready", url]); prepend(it.file, "답", `PR 올림: ${url}`); }
  else if (st.action === "commit_push_pr" || st.action === "push_pr") {
    if (st.action === "commit_push_pr") { git(["add", "-A"], st.worktree); git(["commit", "-m", it.title], st.worktree); }
    git(["push", "-u", "origin", "HEAD"], st.worktree);
    // 스펙이 기준 브랜치를 정했으면 PR 도 그 가지로 연다.
    const base = baseOf(fs.readFileSync(it.file, "utf8"));
    url = gh(["pr", "create", "--fill", ...(base ? ["--base", base] : [])], st.worktree).trim().split("\n").pop();
    prepend(it.file, "답", `PR 올림: ${url}`);
  } else if (st.action === "merge") {
    // 최신 결과에 주의가 남았으면 머지하지 않는다(판정 게이트). 거절 문구에 주의 줄을 그대로 보인다.
    let rec = readJson(recPath(it.queue, it.id), {});
    const c = cautionOf(fs.readFileSync(it.file, "utf8"), rec);
    // 배포 뒤에만 확인할 수 있는 주의뿐이면 --ack 로 넘기고 그 head 에 확인함을 남긴 뒤 머지한다. 관제판 m 이 이 길이다.
    if (c && ack && deployOnly(c)) {
      if (expectedHead && st.pr.head !== expectedHead) throw new Error(`미리 본 head ${expectedHead.slice(0, 7)} 뒤에 PR 이 바뀌었다(지금 ${String(st.pr.head ?? "모름").slice(0, 7)}). 머지하지 않았다.`);
      ackCheck(it, c, ack, st.pr.head, "관제판에서 배포 뒤 확인 주의를 넘기고 머지");
      rec = readJson(recPath(it.queue, it.id), {});
    } else if (c) throw Object.assign(new Error([`${it.queue}/${it.id} 검토 판정이 「${c.verdict}」다. 머지하지 않았다.`, ...c.lines,
      `주의마다 어떻게 했는지 q check ${it.queue}/${it.id} 확인함 "<메모>" --ack "<주의마다 한 일>" 로 남긴 뒤 머지한다.`].join("\n")), { full: true });
    // 주인 세션이 확인(q check)한 카드는 확인한 head 만 머지한다. --head 를 주면 미리 본 head 도 함께 지킨다.
    const check = rec.check ?? null, checked = check?.head ?? null;
    if (check && !checked) throw new Error("확인할 때 PR 이 없었다. 머지하지 않았다. PR 을 보고 q check 한 뒤 머지한다.");
    if (checked && st.pr.head !== checked) throw new Error(`확인한 head ${checked.slice(0, 7)} 뒤에 PR 이 바뀌었다(지금 ${String(st.pr.head ?? "모름").slice(0, 7)}). 머지하지 않았다. 다시 보고 q check 한 뒤 머지한다.`);
    if (expectedHead && st.pr.head !== expectedHead) throw new Error(`미리 본 head ${expectedHead.slice(0, 7)} 뒤에 PR 이 바뀌었다(지금 ${String(st.pr.head ?? "모름").slice(0, 7)}). 머지하지 않았다.`);
    if (!st.method) throw new Error(st.method_error);
    method = st.method;
    const matchHead = checked ?? expectedHead;
    gh(["pr", "merge", url, `--${method}`, "--delete-branch", ...(matchHead ? ["--match-head-commit", matchHead] : [])]);
    worktree = cleanWorktree(it, st.pr);
    prepend(it.file, "답", `머지함 (${method}): ${url}${worktree ? `\n워크트리 ${worktree}` : ""}`);
    landClose(it, { merged: true });
    if (it.state === "inbox") { const m = move(it, "done"); decisions = recordDecisions(m, fs.readFileSync(m.file, "utf8")); }
  } else if (st.action === "finish") {
    worktree = cleanWorktree(it, st.pr);
    prepend(it.file, "답", `머지 확인: ${url}${worktree ? `\n워크트리 ${worktree}` : ""}`);
    landClose(it, { merged: true });
    const m = move(it, "done");
    decisions = recordDecisions(m, fs.readFileSync(m.file, "utf8"));
  } else throw new Error(`할 일이 없다: ${st.hint}`);
  return { ok: true, url, action: st.action, ...(method ? { method, method_from: st.method_from } : {}), ...(worktree ? { worktree } : {}), ...(decisions ? { decisions } : {}) };
}

// 일꾼 세션의 마지막 plan_graph 결과에 담긴 계획(pi/extensions/plan-graph.ts). 세션이나 결과가 없거나 지웠으면 null.
const planCache = new Map();
function planOfSession(session) {
  const file = session ? sessionFile(session) : null;
  if (!file) return null;
  let stamp;
  try { stamp = statStamp(fs.statSync(file)); } catch { return null; }
  const cached = planCache.get(file);
  if (cached && cached.stamp === stamp) return cached.plan;
  let plan = null;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"plan_graph"')) continue;
    let m;
    try { m = JSON.parse(line).message; } catch { continue; }
    if (m?.role === "toolResult" && m.toolName === "plan_graph" && m.details && "plan" in m.details) plan = m.details.plan ?? null;
  }
  if (planCache.size >= 200) planCache.delete(planCache.keys().next().value);
  planCache.set(file, { stamp, plan });
  return plan;
}
const planOf = (q, id, { rec = null } = {}) => planOfSession((rec ?? readJson(recPath(q, id)))?.session);

// ---------- 대화 ----------
// 카드의 대화는 두 곳에서 엮는다. 카드 파일의 결과·질문·답 블록과 일꾼 pi 세션의 실행들이다.
// 실행 하나는 띄울 때 준 말(user) 하나에서 시작한다. 실행마다 도구 묶음 하나와, 블록을 안 썼으면 마지막 말 하나를 낸다.
const SESSIONS = () => process.env.Q_PI_SESSIONS || path.join(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"), "sessions");
const sessionFileCache = new Map();
function sessionFile(session) {
  const root = SESSIONS();
  const key = `${root}\0${session}`;
  const cached = sessionFileCache.get(key);
  if (cached && fs.existsSync(cached)) return cached;
  let best = null;
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name)); } catch { return null; }
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (n !== `${session}.jsonl` && !n.endsWith(`_${session}.jsonl`)) continue;
      const p = path.join(d, n), m = fs.statSync(p).mtimeMs;
      if (!best || m > best.m) best = { p, m };
    }
  }
  if (best?.p) sessionFileCache.set(key, best.p);
  return best?.p ?? null;
}

function toolBrief(c) {
  const a = c.arguments ?? {};
  const cut = (s) => (s.length > 70 ? `${s.slice(0, 69)}…` : s);
  if (c.name === "bash") return cut(String(a.command ?? "").split("\n")[0].replace(/^cd\s+\S+\s*(&&|;)\s*/, "").trim());
  if (c.name === "plan_graph") return "계획 갱신";
  if (a.path) return `${c.name} ${path.basename(String(a.path))}`;
  return c.name;
}

// 실행의 마지막 말은 도구를 부르지 않은 어시스턴트 말이다. 도구를 부르며 한 혼잣말은 마지막 말이 아니다.
const runsCache = new Map();
const statStamp = (st) => `${st.ino}:${st.mtimeMs}:${st.size}`;
function runsOf(file) {
  let stamp = null;
  try { stamp = statStamp(fs.statSync(file)); } catch { return []; }
  const cached = runsCache.get(file);
  if (cached && cached.stamp === stamp) return cached.runs;
  const runs = [];
  let r = null;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const m = e.message;
    if (e.type !== "message" || !m) continue;
    const at = Date.parse(e.timestamp) || 0;
    const text = (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content ?? "" }]).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n").trim();
    if (m.role === "user") {
      // 큐가 띄운 실행의 첫 말은 정해진 문구로 시작한다. 그 밖의 말은 주인이 세션 탭에서 직접 친 말이다.
      const why = /^주인이 말을 걸었다/.test(text) ? "talk" : /^계속한다/.test(text) ? "continue" : /^러너가 결과를 돌려보냈다/.test(text) ? "auto" : /^이어서 한다/.test(text) ? "resume" : /^큐 파일 하나를 맡는다/.test(text) ? "start" : "owner";
      r = { start: at, end: at, why, said: why === "owner" ? text : null, tools: 0, last: null, text: null, textAt: null, err: false };
      runs.push(r);
      continue;
    }
    if (m.role !== "assistant" || !r) continue;
    r.end = at;
    // 마지막 어시스턴트 말이 오류(Request timed out. 같은)로 끝났는가.
    r.err = m.stopReason === "error";
    const calls = (m.content ?? []).filter((c) => c.type === "toolCall");
    for (const c of calls) { r.tools++; r.last = { at, text: toolBrief(c) }; }
    if (calls.length) r.text = null;
    else if (text) { r.text = text; r.textAt = at; }
  }
  if (runsCache.size >= 200) runsCache.delete(runsCache.keys().next().value);
  runsCache.set(file, { stamp, runs });
  return runs;
}

// 일꾼의 마지막 움직임: 마지막 실행의 마지막 도구. `q chat` 의 「지금:」 줄과 `q watch` 의 일꾼 줄이 같이 쓴다.
const lastMove = (runs) => { const r = runs.at(-1); return r ? { at: r.last?.at ?? r.end, text: r.last?.text ?? null } : null; };
const TAIL_BYTES = 65536;
function nowOf(rec) {
  const file = rec.session ? sessionFile(rec.session) : null;
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const cached = runsCache.get(file);
  if (cached && cached.stamp === statStamp(st)) return lastMove(cached.runs);
  if (st.size <= TAIL_BYTES) return lastMove(runsOf(file));
  // 64KB 를 넘는 세션 파일은 끝 64KB 만 읽어 마지막 실행의 마지막 도구를 찾는다.
  try {
    const start = Math.max(0, st.size - TAIL_BYTES);
    const buf = Buffer.allocUnsafe(st.size - start);
    const fd = fs.openSync(file, "r");
    try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
    let text = buf.toString("utf8");
    if (start > 0) { const nl = text.indexOf("\n"); if (nl >= 0) text = text.slice(nl + 1); }
    let r = { end: 0, last: null }, seen = false;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const m = e.message;
      if (e.type !== "message" || !m) continue;
      const at = Date.parse(e.timestamp) || 0;
      if (m.role === "user") { r = { end: at, last: null }; seen = true; continue; }
      if (m.role !== "assistant") continue;
      seen = true;
      r.end = at;
      for (const c of (m.content ?? []).filter((c) => c.type === "toolCall")) r.last = { at, text: toolBrief(c) };
    }
    if (seen) return { at: r.last?.at ?? r.end, text: r.last?.text ?? null };
  } catch {}
  return lastMove(runsOf(file));
}

// 질문 다음 답 블록에서 고른 것을 읽는다. 답 줄 꼴: 「- <이름>: B · <선택지>」, 「- <이름>: 직접 · <글>」, 「덧붙임: <글>」.
// 고른 것만 있는 답은 말풍선 없이 칩의 ✓ 로 보인다. 직접 쓴 글과 덧붙임은 말풍선이다.
function readAnswer(qs, body) {
  const picks = {}, said = [];
  const used = new Set();
  qs.forEach((qq, j) => {
    const names = [qq.label, `질문 ${j + 1}`, "답"].filter(Boolean);
    body.split("\n").forEach((l, k) => {
      const m = l.match(/^\s*-\s*(.+?):\s*([A-Z]|직접)(?:\s*·\s*(.*))?$/);
      if (!m || used.has(k) || !names.includes(m[1].trim()) || qq.label in picks) return;
      used.add(k);
      picks[qq.label] = m[2];
      if (m[2] === "직접" && m[3]) said.push(m[3].trim());
    });
  });
  body.split("\n").forEach((l, k) => {
    if (used.has(k) || !l.trim()) return;
    said.push(l.replace(/^덧붙임:\s*/, "").trim());
  });
  return { picks, said: said.join("\n") };
}

// 일꾼이 글에 적은 그림 경로. 대화창이 그림으로 보여 준다. 꼴은 bot.mjs 의 사진과 같다.
const PHOTO_IN_TEXT = /(?:^|[\s"'`(\[])((?:~|\/)[^\s"'`()<>,\[\]]+\.(?:png|jpe?g|gif|webp))/gi;
const PHOTOS_MAX = 4, PHOTO_BYTES = 24 * 1024 * 1024;
function pixelSize(buf) {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.subarray(0, 3).toString("latin1") === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
      const kind = buf.subarray(12, 16).toString("latin1");
      if (kind === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (kind === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      for (let i = 2; i + 9 < buf.length; i++) {
        if (buf[i] !== 0xff) continue;
        const mark = buf[i + 1], size = buf.readUInt16BE(i + 2);
        if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        i += 1 + Math.max(0, size);
      }
    }
  } catch { /* 머리가 모자란다 */ }
  return { w: 0, h: 0 };
}
// 글에 적힌 그림 중 지금 있는 파일. 이름은 내용 해시라 큐 창은 같은 그림을 한 번만 복사한다. seen 에 있는 이름은 뺀다.
function photosIn(text, seen) {
  const out = [];
  for (const m of String(text ?? "").matchAll(PHOTO_IN_TEXT)) {
    if (out.length >= PHOTOS_MAX) break;
    const file = m[1].replace(/^~(?=\/)/, os.homedir());
    let buf;
    try { const st = fs.statSync(file); if (!st.isFile() || st.size > PHOTO_BYTES) continue; buf = fs.readFileSync(file); } catch { continue; }
    const ext = path.extname(file).toLowerCase().replace(".jpeg", ".jpg");
    const name = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16) + ext;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ path: file, name, ...pixelSize(buf) });
  }
  return out;
}

// 스펙 「## 목적」 칸의 첫 문단을 한 줄로. 관제판은 대화가 아직 없는 카드에서 이것을 첫 「나」 말로 보인다. 없으면 null.
function purposeOf(text) {
  const m = text.match(/^## 목적[ \t]*\n([\s\S]*?)(?=\n## |\n# |$(?![\s\S]))/m);
  const para = (m?.[1] ?? "").trim().split(/\n[ \t]*\n/)[0].trim();
  return para ? para.split("\n").map((l) => l.trim()).join(" ") : null;
}

// 스펙 본문(AS-IS · TO-BE 우선) 안의 글자 그림 펜스 블록(최대 2개, 각 24줄 안)과 이미지 경로를 뽑는다.
function specVisualOf(text) {
  const body = specBody(text);
  const sec = (name) => (body.match(new RegExp(`^## ${name}[ \\t]*\\n([\\s\\S]*?)(?=\\n## |\\n# |$(?![\\s\\S]))`, "m")) ?? [])[1] ?? "";
  const visualSrc = [sec("TO-BE"), sec("AS-IS")].filter(Boolean).join("\n");
  const blocks = [];
  if (visualSrc) {
    let fence = null, buf = [];
    for (const l of visualSrc.split("\n")) {
      const f = (l.match(/^\s*(`{3,}|~{3,})/) ?? [])[1]?.[0] ?? null;
      if (f && (!fence || f === fence)) {
        if (fence) {
          if (buf.length && buf.length <= 24) blocks.push(`\`\`\`\n${buf.join("\n")}\n\`\`\``);
          fence = null; buf = [];
        } else { fence = f; buf = []; }
        continue;
      }
      if (fence) buf.push(l);
    }
  }
  const imgs = [];
  for (const m of body.matchAll(PHOTO_IN_TEXT)) {
    const p = m[1];
    if (!imgs.includes(p)) imgs.push(p);
    if (imgs.length >= PHOTOS_MAX) break;
  }
  return { spec_diagram: blocks.length ? blocks.slice(0, 2).join("\n\n") : null, spec_images: imgs };
}

function chatOf(it, limit = 200, { images = true } = {}) {
  const rp = recPath(it.queue, it.id), rec = readJson(rp, {});
  const file = rec.session ? sessionFile(rec.session) : null;
  const runs = file ? runsOf(file) : [];
  const state = busy(it.queue, it.id);
  const items = [];
  const push = (at, x) => items.push({ at, ...x, n_: items.length });
  // 결과·질문 블록을 쓴 실행: 블록 시각(분 단위)이 그 실행의 시작 뒤에 있는 마지막 실행이다.
  const runAt = (t) => { let k = -1; runs.forEach((r, i) => { if (r.start <= t + 59999) k = i; }); return k; };
  // 블록 시각은 분 단위다. 같은 분에 여럿이면 파일 순서를 지킨다(key 는 앞 블록보다 크다).
  const wrote = new Set();
  const fileText = fs.readFileSync(it.file, "utf8");
  const bs = blocks(fileText).reverse();
  let lastKey = -Infinity;
  const keyed = (t) => (lastKey = Math.max(t, lastKey + 1));
  // 맨 처음 블록은 스펙 머리글(「리포:」 줄부터 첫 「## 」 앞까지)을 품고 있다. 그 앞까지만 대화다.
  if (bs.length) bs[0].body = bs[0].body.split(/^리포:/m)[0].trim();
  bs.forEach((b, i) => {
    const at = b.at ?? it.mtime;
    // 러너가 묻지 않고 한 일은 일어난 일이다.
    if (b.head === "자동") {
      // 관제판이 자동 목록에서 연 카드는 블록을 한 일·까닭·보낸 말로 펼친다(auto).
      const field = (lab) => (b.body.match(new RegExp(`^${lab}:[ \\t]*(.*)$`, "m")) ?? [])[1]?.trim() ?? null;
      const did = field("한 일") ?? b.body.split("\n")[0];
      push(keyed(at), { kind: "event", text: `자동 · ${did}`, auto: { did, because: field("까닭"), said: field("보낸 말") } });
      return;
    }
    if (b.head === "답") {
      const [own, note] = b.body.split(/^### 함께 보낸 봇 의견/m);
      if (note != null) {
        const t = note.match(/(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/);
        const noteAt = t ? new Date(+t[1], +t[2] - 1, +t[3], +t[4], +t[5]).getTime() : at - 1;
        push(keyed(Math.min(noteAt, at - 1)), { kind: "bot", text: note.split("\n").slice(1).join("\n").trim() });
      }
      // 큐 창의 PR 단추가 남긴 답은 주인의 말이 아니라 일어난 일이다.
      if (EVENT_ANSWER.test(own.trim())) { push(keyed(at), { kind: "event", text: own.trim().split("\n")[0] }); return; }
      const prev = bs[i - 1];
      const qs = prev?.head === "질문" ? questions(prev.body) : [];
      const { picks, said } = qs.length ? readAnswer(qs, own.trim()) : { picks: {}, said: own.trim() };
      if (qs.length) items.findLast((x) => x.kind === "question").picks = picks;
      push(keyed(at), { kind: "answer", text: said, withNote: note != null, ...(b.from ? { from: b.from } : {}) });
      return;
    }
    const k = runAt(at);
    if (k >= 0) wrote.add(k);
    const key = keyed(k >= 0 ? Math.max(at, runs[k].start + 2) : at);
    if (b.head === "결과") push(key, { kind: "result", text: b.body });
    else push(key, { kind: "question", text: b.body, questions: questions(b.body), picks: null });
  });
  runs.forEach((r, i) => {
    push(r.start, r.why === "owner" ? { kind: "answer", text: r.said, direct: true } : { kind: "run", why: r.why });
    if (r.tools) push(r.start + 1, { kind: "tools", n: r.tools, last: r.last?.text ?? null, end: r.end });
    if (r.text && !wrote.has(i)) push(r.textAt, { kind: "say", text: r.text });
  });
  const note = it.state === "inbox" ? readJson(notePath(it.queue, it.id)) : null;
  if (note?.text) push(note.at, { kind: "bot", text: note.text.trim(), current: true });
  if (it.state === "done") push(Math.max(it.mtime, ...bs.map((b) => b.at ?? 0)), { kind: "done" });
  items.sort((a, b) => a.at - b.at || a.n_ - b.n_);
  if (images) {
    const seen = new Set();
    for (const x of items) {
      delete x.n_;
      if (["say", "result", "question", "bot"].includes(x.kind)) { const imgs = photosIn(x.text, seen); if (imgs.length) x.images = imgs; }
    }
  } else {
    for (const x of items) delete x.n_;
  }
  const vis = specVisualOf(fileText);
  return {
    queue: it.queue, id: it.id, state: it.state, session: rec.session ?? null, busy: state,
    last: state ? lastMove(runs) : null,
    queued: readJson(sayPath(it.queue, it.id), []),
    items: items.slice(-limit),
    purpose: purposeOf(fileText),
    spec_diagram: vis.spec_diagram,
    spec_images: vis.spec_images,
  };
}

// ---------- 보기 ----------
// 만들어진 요약 {path, mtime, stale}. 없거나 만들다 실패했으면 null. stale 은 스펙이 바뀐 뒤라 옛 요약이라는 뜻이다.
function summaryOf(q, id, { rec = null, text = null } = {}) {
  const sm = (rec ?? readJson(recPath(q, id)))?.summary;
  const st = fs.statSync(summaryPath(q, id), { throwIfNoEntry: false });
  if (!sm || !st || sm.built == null) return null;
  if (text != null) {
    const cur = hashOf(specBody(text));
    return { path: summaryPath(q, id), mtime: Math.round(st.mtimeMs), stale: sm.built !== cur };
  }
  const f = files(q, "todo").find((x) => idOf(x) === id);
  const cur = f ? hashOf(specBody(fs.readFileSync(path.join(sdir(q, "todo"), f), "utf8"))) : sm.built;
  return { path: summaryPath(q, id), mtime: Math.round(st.mtimeMs), stale: sm.built !== cur };
}

// 요약 일꾼이 지은 짧은 이름. 첫 줄만 쓴다. 없거나 비었으면 null 이고, 관제판은 계획 제목이나 제목 앞 20칸을 쓴다.
function shortOf(q, id) {
  try { return fs.readFileSync(shortPath(q, id), "utf8").split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 80) ?? null; } catch { return null; }
}

// term 이 아는 터미널 하나. 모르거나 term 을 부를 수 없으면 null. 끝난 터미널은 상태가 바뀌지 않아 기억한다.
const finishedTermCache = new Map();
function termOf(t, cache = null) {
  if (!t) return null;
  if (cache?.has(t)) return cache.get(t);
  const fkey = `${TERM().join(" ")}\0${process.env.Q_FAKE_STATE || ""}\0${t}`;
  if (finishedTermCache.has(fkey)) {
    const v = finishedTermCache.get(fkey);
    cache?.set(t, v);
    return v;
  }
  let v = null;
  try { v = JSON.parse(term(["get", t, "--json"])); } catch { v = null; }
  if (v?.state === "finished") {
    if (finishedTermCache.size >= 500) finishedTermCache.delete(finishedTermCache.keys().next().value);
    finishedTermCache.set(fkey, v);
  }
  cache?.set(t, v);
  return v;
}
// 터미널 화면의 마지막 글자 줄. 색 코드는 버린다.
function screenTail(t) {
  try { return term(["read", t]).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? null; } catch { return null; }
}

// q watch 가 읽는 일꾼 상태. 카드의 마지막 일꾼 터미널(큐 일꾼이나 답하는 실행) 하나를 term 으로 본다.
//   live: 떠 있다. now 는 q chat 「지금:」 줄과 같은 마지막 움직임이다.
//   exited: 끝났는데 그 터미널이 뜬 분부터 새 「결과」·「질문」 블록이 없다. 종료 코드가 0 이어도 같다.
//            새 일꾼이 뜨면 카드 기록의 터미널이 바뀌고, 끝 카드는 보지 않는다.
//   waiting_on: 아직 끝에 가지 않은 선행 번호.
function watchOf(q, it, doneIds, cur, { text = null, rec = null, termCache = null } = {}) {
  text ??= fs.readFileSync(it.file, "utf8");
  rec ??= readJson(recPath(q, it.id), {});
  const out = { waiting_on: it.state === "todo" ? prereqOf(text).filter((n) => !doneIds.has(Number(n))) : [], live: false, role: null, now: null, exited: null, plan: null };
  const t = rec.terminal ?? cur?.terminal;
  const term = t ? termOf(t, termCache) : null;
  if (!term) return out;
  out.role = rec.talk?.terminal === t && cur?.terminal !== t ? "talk" : "work";
  out.plan = planOfSession(rec.session);
  if (term.state === "live") return { ...out, live: true, now: nowOf(rec), since: cur?.terminal === t ? cur.started : rec.talk?.at ?? term.created_ms ?? null };
  const from = Math.floor((term.created_ms ?? rec.last ?? 0) / 60000) * 60000;
  if (blocks(text).some((b) => (b.head === "결과" || b.head === "질문") && b.at != null && b.at >= from)) return out;
  return { ...out, exited: { terminal: t, at: term.finished_ms ?? null, code: term.exit_code ?? null, signal: term.signal ?? null, last: screenTail(t) } };
}

// 이 기기의 자동 판정이 최신 결과를 아직 판정하는 중인가. 그렇다면 { stage, since } 이고, 아니면 null 이다.
//   자동 판정은 검토(Q_REVIEW) → 러너 cruise → chief 봇(Q_CHIEF, Q_CRUISE·Q_AUTO 도 켜져야 한다)이다. 하나라도 꺼졌으면 null 이라 관제판은 옛 동작(c 로 맡기기)이다.
//   review: 검토가 아직 안 떴거나(since 는 결과 시각) 도는 중(live)이다. 검토 터미널이 판정 없이 끝났으면 dead 다.
//   cruise: 검토 판정이 났고 러너가 다음 tick 에 정한다. chief: 러너가 chief 봇에 맡겼다(since 는 맡긴 때).
//   확인 기록이 이 결과에 있거나, 러너가 이미 질문·돌려보내기를 했거나, 결과 검사에 걸렸거나, CI 가 실패면 null 이다.
//   10분 넘게 판정이 안 나면 늦음(late)이다. 그것은 보는 쪽(tui.mjs judgeNow)이 정한다.
function judgeRec(it, text, rec, res, termCache) {
  if (!REVIEW() || !CHIEF() || it.kind === "question" || res == null || landBranchOf(text)) return null;
  const hash = hashOf(res);
  if (rec.check?.hash === hash || (rec.gate?.hash === hash && (rec.gate.fails ?? 0) > 0) || it.ci?.state === "failure") return null;
  const at = blocks(text).find((b) => b.head === "결과")?.at ?? null;
  const v = verdictOnly(rec.review);
  if (!v?.verdict || v.hash !== hash) {
    if (!rec.review?.at) return { stage: "review", since: at };
    const live = !rec.review.error && termOf(rec.review.terminal, termCache)?.state === "live";
    return live ? { stage: "review", since: rec.review.at, live: true } : { stage: "review", since: rec.review.at, dead: true };
  }
  const st = rec.cruise?.hash === hash ? rec.cruise : null, done = st?.done ?? [];
  if (done.includes("chief")) return { stage: "chief", since: st.chief_at ?? blocks(text).find((b) => b.head === "자동" && /chief 봇에 판정 맡김/.test(b.body))?.at ?? v.verdict_at ?? at };
  if (done.length) return null;
  return { stage: "cruise", since: v.verdict_at ?? at };
}

// 러너가 다음 tick 에 묻지 않고 이어 갈 「나에게」 카드인가. "resume" · "merge" · null 이다. q2 sidebar dotOf 가 이 카드를 주인 차례(me)로 보지 않는다.
// 예: 답하던 실행이 결과 없이 끝난 뒤 다음 tick 까지 q2 「정할 것 · 합쳐도 될까요?」에 떠 주인이 하는 중인 일을 합칠 뻔했다.
//   resume: 답하던 실행이 결과 없이 끝났고 talks() 가 resumeTalk 로 같은 대화를 다시 띄울 카드. STOPS 에 닿아 「멈춤」 질문을 올릴 카드는 null 이다.
//   merge: 최신 결과에 확인함이 붙은 줄기·배치 가지 카드. cruise 가 같은 tick(또는 다음 tick)에 그 가지로 머지한다. 그 결과의 머지가 실패했으면(merge_error) null 이다.
//   Q_AUTO=0(merge 는 Q_CRUISE=0 도)이거나 q-worker 모델이 없으면 null 이다. 러너가 잇지 못하는 카드는 주인 차례다.
function runnerNext(q, it, text, rec, worker, termCache) {
  if (it.state !== "inbox" || !AUTO() || worker) return null;
  const ended = rec.talk;
  if (ended?.terminal) {
    // 터미널을 읽지 못하거나 살아 있으면 talks() 도 건너뛴다. 쌓인 말이 있으면 deliver 로 가고 queued 로 이미 일꾼 차례다.
    // 없는 터미널(term exit 3)은 talks() 의 alive 처럼 끝난 것으로 본다.
    const st = termOf(ended.terminal, termCache)?.state;
    if (st === "live" || (!st && alive(ended.terminal, true)) || cardPid(q, it.id) || readJson(sayPath(q, it.id), []).length) return null;
    // 결과·질문을 냈거나 대화로만 답한 실행이면 잇지 않는다. 그때는 아래 머지 판정으로 간다.
    if (talkEnd(rec, text, ended, termCache) === "none") {
      if ((rec.stops ?? 0) + 1 >= STOPS) return null;
      let m = {};
      try { m = models.pick("q-worker"); } catch {}
      return m.wait || m.none ? null : "resume";
    }
  }
  const base = baseOf(text), res = it.kind === "question" ? null : resultOf(text);
  if (!CRUISE() || !base || !STEM.test(base) || res == null || landBranchOf(text) || rec.reserve) return null;
  const hash = hashOf(res);
  if (rec.check?.verdict !== "확인함" || rec.check.hash !== hash || rec.merge_error?.hash === hash) return null;
  return "merge";
}

function snapshot(all, { watch = false } = {}) {
  const host = os.hostname().replace(/\.local$/, "");
  const termCache = new Map();
  return {
    machine: host, cap: CAP, home: os.homedir(), skill: path.resolve(HERE, "../../skills/queue/SKILL.md"),
    // 러너가 24시간 안에 묻지 않고 한 일과 q 체크아웃 pull 상태(④).
    // 멈춤 줄(stall)은 자동으로 한 일이 아니다. 카드의 stall 로 따로 보인다.
    auto: autoLog().filter((a) => !a.stall), pull: readJson(pullPath()),
    queues: queues().map((q) => {
      const cur = workers(q);
      const curOf = (id) => cur.find((w) => Number(w.id) === Number(id));
      const done = doneIds(q);
      const items = [];
      for (const s of STATES) {
        let fs_ = files(q, s);
        if (s === "done" && !all) fs_ = fs_.map((f) => ({ f, mtime: fs.statSync(path.join(sdir(q, s), f)).mtimeMs })).sort((a, b) => b.mtime - a.mtime).slice(0, 10).map((x) => x.f);
        for (const f of fs_) {
          const { it, text } = itemWithText(q, s, f);
          const rec = readJson(recPath(q, it.id), {});
          // 카드 사이 줄: 선행 번호와 같은 큐 찾은 곳 번호. 모든 상태에서 낸다. q watch 가 이 둘로 같은 줄기 카드를 묶는다.
          it.prereq = prereqOf(text).map(id3);
          it.from = fromOf(text, q);
          it.topic = topicOf(text);
          // 「기준 브랜치:」 줄. 줄기 묶음(내보낼 수 있음)을 세는 데 쓴다.
          it.base = baseOf(text);
          if (s !== "inbox") { it.kind = null; }
          if (s !== "inbox") { it.summary = ""; it.pr = it.pr ?? null; }
          it.running = Boolean(curOf(it.id) && s === "todo");
          it.note = s === "inbox" ? readJson(notePath(q, it.id)) : null;
          it.review = s === "inbox" ? rec.review?.at ?? null : null;
          it.summary_html = s === "todo" ? summaryOf(q, it.id, { rec, text }) : null;
          it.short = shortOf(q, it.id);
          it.plan = !watch && (s === "inbox" || it.running) ? planOf(q, it.id, { rec }) : null;
          it.session = rec.session ?? null;
          const talkT = s !== "todo" ? rec.talk?.terminal : null;
          it.talking = Boolean(talkT && termOf(talkT, termCache)?.state === "live");
          it.queued = readJson(sayPath(q, it.id), []).length;
          if (it.running) it.since = curOf(it.id).started;
          // 결과 카드의 증거 검사와 확인 기록. 보고판(q brief)이 읽는다.
          const res = s === "inbox" && it.kind !== "question" ? resultOf(text) : null;
          it.evidence = res == null ? null : evidenceOf(res);
          it.result_hash = res == null ? null : hashOf(res);
          it.check = s === "inbox" ? rec.check ?? null : null;
          // 머지 예약과 러너가 푼 예약의 까닭. 관제판이 「예약」을, q brief 가 경고 줄을 보인다.
          it.reserve = s === "inbox" ? rec.reserve ?? null : null;
          it.reserve_stop = s === "inbox" ? rec.reserve_stop ?? null : null;
          // 러너가 이 결과를 chief 봇에 판정 맡겼다. 관제판이 「chief 판정 중」으로 보인다.
          it.chief_asked = s === "inbox" && rec.cruise?.hash === it.result_hash && (rec.cruise.done ?? []).includes("chief");
          // 최신 결과에 남은 검토 주의(「주의 2」). q brief 와 q watch 가 보인다.
          const caution = s === "inbox" ? cautionOf(text, rec) : null;
          it.caution = caution?.verdict ?? null;
          it.caution_deploy = deployOnly(caution);
          // 관제판 점검 칸: 주의 수, 완료 조건 증거 수, PR 검사(CI). CI 는 러너가 tick 마다 읽어 둔 것이다(ciPoll).
          it.caution_n = caution ? Math.max(1, caution.lines.length) : 0;
          it.evidence_n = res == null ? null : evidenceCount(res);
          it.ci = ciOfItem(it, rec);
          // 결과 검사(②③) 기록. 두 번 연달아 걸렸으면 failed 에 항목이 있다.
          it.gate = s === "inbox" ? rec.gate ?? null : null;
          // 판정 중: 검토·러너·chief 봇이 이 결과를 아직 판정하는 중이다. q brief 가 judging 에 세고 관제판은 회색 기다림이다.
          it.judge = s === "inbox" ? judgeRec(it, text, rec, res, termCache) : null;
          // 러너가 묻지 않고 이어 갈 카드(resume·merge). q2 가 주인 차례로 보지 않는다.
          it.runner_next = s === "inbox" ? runnerNext(q, it, text, rec, curOf(it.id), termCache) : null;
          // 줄기·배치 PR 카드(q land 가 연 PR). 판정하지 않고 주인이 통합 시험 뒤 m 으로 머지한다. 관제판 할 일 줄이 읽는다.
          it.land = s === "inbox" ? landBranchOf(text) : null;
          // 줄기 PR 의 행선지. 옛 카드는 줄이 없어 null 이다. land_deploy 는 행선지가 기본 브랜치(배포)다.
          const lt = it.land ? text.match(LAND_TO) : null;
          it.land_to = lt?.[1] ?? null;
          it.land_deploy = Boolean(lt && /배포/.test(lt[2]));
          // 띄울 수 있는데 STALL 틱 넘게 안 뜬 할 일. q brief 가 「멈춤」 줄로 보인다.
          it.stall = s === "todo" && (rec.stall?.ticks ?? 0) > STALL ? rec.stall : null;
          if (watch && s !== "done") Object.assign(it, watchOf(q, it, done, curOf(it.id), { text, rec, termCache }));
          items.push(it);
        }
      }
      // 줄기 가지: 「기준 브랜치:」가 batch/·stem/ 인 카드를 가지마다 묶는다. exportable 이면 주인이 내보낼 수 있다(dotagents/100).
      const stems = stemsOf(q).filter((st) => !st.dropped);
      return { name: q, running: cur[0] ? { id: cur[0].id, since: cur[0].started } : null, workers: cur.map((w) => ({ id: w.id, since: w.started })), inbox: files(q, "inbox").length, stems, items };
    }),
  };
}

function printList(snap) {
  if (!snap.queues.length) return console.log(`큐가 없다 (${HOME()}). \`q add\` 로 넣는다.`);
  for (const q of snap.queues) {
    console.log(`■ ${q.name}  나에게 ${q.inbox}/${snap.cap}${q.inbox >= snap.cap ? " [나에게 꽉 참]" : ""}${(q.workers ?? []).map((w) => `  · 하는 중 ${w.id} (${Math.round((now() - w.since) / 60000)}분)`).join("")}`);
    for (const s of ["inbox", "todo", "done"]) {
      const its = q.items.filter((i) => i.state === s);
      if (!its.length) continue;
      console.log(`  ${LABEL[s]}`);
      for (const i of its) {
        const mark = s === "inbox" ? (inboxMark(i) ? `[${inboxMark(i)}]` : "") : i.running ? "[하는 중]" : s === "done" ? "[끝]" : "";
        console.log(`    ${i.id} ${mark} ${i.title}${i.pr ? `  ${i.pr}` : ""}`);
      }
    }
  }
}

// ---------- 보고판 ----------
// 주인 세션(chief)이 읽는 「지금 볼 것」. 이 기기와 connected 기기의 `q ls --json` 을 모아 카드마다 자리를 정한다.
// 위에서 처음 맞는 자리가 그 카드의 자리다. 같은 자리 안에서는 --focus 리포, 그다음 오래된 카드가 먼저다.
//   1 질문 · 2 에이전트 오류·질문(큐 밖 터미널. blocked 는 주인 답을 기다리는 에이전트다) · 3 마감 지남·임박(48시간) · 4 증거 없음·확인 뒤 바뀜 · 5 PR · 6 나에게 꽉 찬 큐(큐당 한 줄) · 7 그 밖의 나에게
// 할 일과 하는 중은 마감이 지났을 때만 자리 3이다. 48시간 안이어도 주인이 할 일이 없어 나머지 수에만 센다.
// 「나에게」 카드는 마감이 지났거나 48시간 안이면 자리 3이다.
// 머지만 남은 카드: 자리 5(PR, 확인할 문제 없음) 가운데 CI 가 초록(검사 없음 포함)이고 검토 주의가 없고 판정이 어긋남·미검증이 아닌 카드다.
//   CI 를 아직 못 읽었거나 오래 걸리는 카드와 머지 예약이 풀린 카드는 주인이 볼 것이라 자리 5에 남는다.
//   지금 볼 것·나머지 수에 들지 않고 merge_ready 에만 센다. 관제판은 「머지」 무리다. 머지 예약한 카드는 reserved 에 센다(관제판 회색 기다림).
//   옛 q 기기 카드는 검토 주의(caution)를 내지 않아 가를 수 없다. 지금처럼 자리 5다.
// 판정 중: 검토·러너·chief 봇이 최신 결과를 아직 판정하는 결과 카드(judgeRec)다. 마감 자리가 아니면 judging 에만 센다. 관제판은 회색 기다림이다.
//   10분 넘게 판정이 안 나면 자리 4 「chief 판정 없음 10분」 등으로 돌아온다(tui.mjs judgeNow). 자동 판정이 꺼진 기기 카드는 세지 않는다.
// 일꾼 차례: 주인이 답해 일꾼이 이어 하는 「나에게」 카드는 마감이 있어도 어느 자리에도 들지 않고 worker_turn 에 센다.
//   일꾼이 결과·질문을 내면 맨 위 블록이 바뀌고, 결과 없이 끝나면 일꾼이 없다. 어느 쪽이든 원래 자리로 돌아온다.
// 에이전트는 `term ls --all-machines --json` 에서 status 가 있는 터미널이다. 큐 일꾼·검토(이름 q-…)와 이 명령을 부른 터미널은 뺀다.
// error·blocked 만 카드가 되고 working·idle·pending·done 은 개수(agents)로만 센다. 아니면 나머지 수에만 센다.
const SOON = 48 * 3600 * 1000;
const self = () => os.hostname().replace(/\.local$/, "");
// term machines 의 이 기기. term 은 기기 이름을 소문자로 쓴다.
const isSelf = (m) => Boolean(m.this) || String(m.name).toLowerCase() === self().toLowerCase();
// term ls 의 status 는 {status, at, message} 다. 보고판은 status 글자만 본다.
const agentsOf = (ts) => (ts ?? []).map((t) => ({ ...t, status: t.status && typeof t.status === "object" ? t.status.status ?? null : t.status ?? null }));

// watch 면 기기마다 `q ls --json --watch` 로 일꾼 상태까지 읽는다. 그 기기 q 가 옛 판이면 --watch 없이 다시 읽는다.
function gather({ watch = false } = {}) {
  const read = [{ machine: self(), snap: snapshot(false, { watch }) }], failed = [];
  let machines = [];
  try { machines = JSON.parse(term(["machines", "--json"], { timeout: 30000 })).machines ?? []; }
  catch (e) { failed.push({ machine: "term machines", why: why(e) }); }
  const [bin, ...pre] = TERM();
  for (const m of machines) {
    if (m.state !== "connected" || isSelf(m)) continue;
    const ls = (more) => spawnSync(bin, [...pre, "exec", "--on", m.name, "--", "sh", "-lc", `q ls --json${more}`], { encoding: "utf8", env: termEnv(), timeout: Number(process.env.Q_BRIEF_TIMEOUT || 20000) });
    let r = ls(watch ? " --watch" : "");
    if (watch && !r.error && r.status !== 0 && /모르는 옵션/.test(String(r.stderr ?? ""))) r = ls("");
    const err = r.error ? (r.error.code === "ETIMEDOUT" ? "응답 없음(시간 초과)" : r.error.message)
      : r.status !== 0 ? (String(r.stderr ?? "").trim().split("\n")[0] || `종료 코드 ${r.status}`) : null;
    if (err) { failed.push({ machine: m.name, why: err }); continue; }
    try { read.push({ machine: m.name, snap: JSON.parse(r.stdout) }); }
    catch { failed.push({ machine: m.name, why: "ls --json 을 읽지 못했다" }); }
  }
  // term ls 의 machines 는 term 이 본 기기 상태다. q watch 가 connected 가 아닌 기기를 「못 읽음」에 더한다.
  let agents = [], termMachines = [];
  try { const ls = JSON.parse(term(["ls", "--all-machines", "--json"], { timeout: 60000 })); agents = agentsOf(ls.terminals); termMachines = ls.machines ?? []; }
  catch (e) { failed.push({ machine: "term ls", why: why(e) }); }
  return { read, failed, agents, termMachines };
}

const AGENT_COUNTS = ["working", "idle", "pending", "done"];
// 큐 밖 에이전트를 가른다. 카드가 될 것(막힌 것)과 상태별 개수를 돌려준다.
function sortAgents(terminals) {
  const mine = myBlock();
  const counts = Object.fromEntries(AGENT_COUNTS.map((k) => [k, 0])), cards = [];
  for (const t of terminals) {
    if (!t.status || t.address === mine || /^q-/.test(t.name ?? "")) continue;
    if (t.status === "error" || t.status === "blocked") {
      cards.push({ slot: 2, reason: t.status === "error" ? "에이전트 오류" : "에이전트 질문", machine: t.address.includes("/") ? t.address.split("/")[0] : self(),
        queue: null, id: null, address: t.address, name: t.name ?? null, cwd: t.cwd ?? null, status: t.status, parent: t.parent ?? null, title: t.name ?? t.address,
        at: null, focus: false });
    } else if (t.status in counts) counts[t.status]++;
  }
  return { cards, counts };
}

// 카드에 일꾼이 떠 있는가. --watch 로 읽은 카드는 live 를 본다. q brief 와 옛 q 기기는 live 를 모른다.
// 그때는 일꾼 기록(running)과 답하는 중 표시(talking)로 갈음한다. 보고판과 관제판의 일꾼 칸이 같이 쓴다.
const workerUp = (it) => ("live" in it ? Boolean(it.live) : Boolean(it.running || it.talking));
// 일꾼 차례: 「나에게」 카드의 맨 위 블록이 주인의 답이고 그 카드에 일꾼이 떠 있다.
// PR 단추가 남긴 「PR 올림」 답은 주인의 답이 아니다. 맨 위 블록 첫 줄은 summary 로 본다. 옛 q 기기도 summary 를 낸다.
// 러너가 돌려보내거나 이어 띄운 카드(맨 위가 「## 자동」)도 일꾼이 떠 있으면 일꾼 차례다.
const workerTurn = (it) => it.state === "inbox" && ((it.top === "답" && !EVENT_ANSWER.test(it.summary ?? "")) || Boolean(it.auto_top)) && workerUp(it);
// 「나에게」 카드의 표시. q ls 와 관제판 대화 칸 제목이 같이 쓴다. 맨 위가 답이면 결과가 아니다:
// 일꾼이 떠 있으면 「일꾼 차례」, 아니면 그 아래에 결과 블록이 있을 때만 「결과」(q brief 의 resultOf 와 같다), 없으면 null.
const inboxMark = (it) => (it.kind === "question" ? "질문" : workerTurn(it) ? "일꾼 차례" : it.top === "답" && it.result_hash == null ? null : "결과");

const brief = (opts) => briefOf(gather(), opts);
const byAt = (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.machine.localeCompare(b.machine) || a.queue.localeCompare(b.queue) || a.id.localeCompare(b.id);
// heads 는 PR head 를 읽어 둔 곳이다. 관제판은 다시 그릴 때마다 gh 를 부르지 않게 같은 것을 넘긴다.
function briefOf({ read, failed, agents }, { focus = [], heads = new Map(), skipGh = false } = {}) {
  const t = now(), cards = [], turns = [], autos = [], warnings = [], stalled = [], ciWait = [], ready = [], reserved = [], judging = [];
  let waiting = 0;
  const headOf = (url) => {
    if (!heads.has(url)) {
      if (skipGh) return null;
      try { heads.set(url, JSON.parse(gh(["pr", "view", url, "--json", "headRefOid"])).headRefOid ?? null); } catch { heads.set(url, null); }
    }
    return heads.get(url);
  };
  const focused = (q, repo) => focus.includes(q) || (repo && focus.includes(repo.split("/").pop()));
  for (const { machine, snap } of read) {
    for (const a of snap.auto ?? []) if (a.at >= t - AUTO_DAY) autos.push({ machine, ...a });
    if (snap.pull?.warning) warnings.push({ machine, text: snap.pull.warning });
  }
  for (const { machine, snap } of read) for (const q of snap.queues ?? []) {
    const full = (q.inbox ?? 0) >= (snap.cap ?? CAP), rest = [];
    for (const it of q.items ?? []) {
      if (it.state === "done") continue;
      if (it.stall) stalled.push({ machine, queue: q.name, id: it.id, title: it.title, ticks: it.stall.ticks, since: it.stall.since, why: it.stall.why });
      if (it.reserve_stop) warnings.push({ machine, text: `경고: 머지 예약 풀림 ${q.name}/${it.id} ${it.title} · ${it.reserve_stop.why} · 주인 차례다` });
      const inbox = it.state === "inbox";
      const due = it.due ? Date.parse(it.due) : null;
      // runner_next=resume: 러너가 다음 tick 에 같은 대화를 다시 띄울 카드다. q2 dotOf 와 같이 주인 차례가 아니다(dotagents/460).
      const turn = workerTurn(it) || it.runner_next === "resume", soon = due != null && due - t <= SOON;
      // 마감 자리: 나에게는 지났거나 48시간 안, 할 일·하는 중은 지났을 때만이다.
      const dueSlot = inbox ? soon : due != null && due < t;
      if (turn) {
        turns.push({ machine, queue: q.name, id: it.id, title: it.title, repo: it.repo ?? null, due: it.due ?? null, at: it.at ?? it.mtime ?? null, file: it.file });
        continue;
      }
      const result = inbox && it.kind !== "question" && (it.result_hash != null || it.kind === "result");
      // 확인 뒤 결과 블록이 바뀌었거나, PR head 가 바뀌었거나, 확인할 때 없던 PR 이 생겼다.
      const changed = result && it.check && (it.check.hash !== it.result_hash
        || Boolean(it.pr && (!it.check.head || (headOf(it.pr) && headOf(it.pr) !== it.check.head))));
      // 결과 검사(②③)가 두 번 연달아 걸려 러너가 돌려보내지 않은 결과다.
      const gated = result && it.gate?.failed?.length && it.gate.hash === it.result_hash;
      // CI: 결과 PR 의 검사가 도는 중이면 내 차례가 아니다. 마감 자리가 아니면 ci_wait 에만 센다. 빨갛게 끝났으면 자리 4 「CI 실패」다.
      // 오래된 기록(ciStale)은 기다림으로 치지 않는다. 그 기기에서 매긴 stale 이 없으면 여기서 다시 본다(관제판이 들고 있는 다른 기기 기록).
      const ci0 = result && it.ci ? it.ci : null, ci = ci0 && !ci0.stale && ciStale(ci0, t) ? { ...ci0, stale: ciStale(ci0, t) } : ci0;
      const ciRun = ci?.state === "pending" && !ci.stale, ciLong = ci?.state === "pending" && Boolean(ci.stale);
      // 러너가 마지막으로 읽은 PR 상태가 충돌이다. 러너가 돌려보낼 일꾼이 없는 배치 PR 카드는 여기서 주인이 본다(dotagents/080).
      const confl = ci?.mergeable === "CONFLICTING";
      if (ciRun && !dueSlot) {
        ciWait.push({ machine, queue: q.name, id: it.id, title: it.title, repo: it.repo ?? null, pr: it.pr ?? null, since: ci.since ?? null, done: ci.done, total: ci.total,
          pending: ci.pending ?? [], at: it.at ?? it.mtime ?? null, file: it.file });
        continue;
      }
      // 판정 중: 검토·러너·chief 봇이 최신 결과를 판정하는 중이다(judgeRec). 내 차례가 아니라 judging 에만 센다.
      //   10분 넘게 판정이 안 나면(late) 자리 4 「chief 판정 없음 10분」 등으로 돌아온다. 마감 자리·결과 검사·CI 실패·충돌은 원래 자리다.
      const jd = result && !dueSlot && !gated && ci?.state !== "failure" && !confl ? judgeNow(it, t) : null;
      if (jd && !jd.late) {
        judging.push({ machine, queue: q.name, id: it.id, title: it.title, repo: it.repo ?? null, pr: it.pr ?? null, stage: jd.stage, since: jd.since ?? null, tail: jd.tail,
          at: it.at ?? it.mtime ?? null, file: it.file });
        continue;
      }
      const [slot, why0] = inbox && it.kind === "question" ? [1, "질문"]
        : dueSlot ? [3, `${due < t ? "마감 지남" : "마감 임박"}${ciRun ? " · CI 도는 중" : ""}`]
        : gated ? [4, it.gate.why ?? `검사 2번 실패: ${it.gate.failed.join(", ")}`]
        : jd?.late ? [4, jd.late]
        : changed ? [4, "확인 뒤 바뀜"]
        : ci?.state === "failure" ? [4, "CI 실패"]
        : confl ? [4, "충돌"]
        : result && it.evidence === "none" ? [4, "증거 없음"]
        : result && it.pr ? [5, "PR"]
        : inbox && full ? [6, null]
        : inbox ? [7, "나에게"] : [null, null];
      if (slot == null) { waiting++; continue; }
      if (slot === 5 && "caution" in it && !it.caution && !it.reserve_stop && !["어긋남", "미검증"].includes(it.check?.verdict) && (ci?.state === "success" || ci?.state === "none") && !ci.stale) {
        (it.reserve ? reserved : ready).push({ machine, queue: q.name, id: it.id, title: it.title, repo: it.repo ?? null, pr: it.pr ?? null,
          ...(it.reserve ? { head: it.reserve.head ?? null } : {}), at: it.at ?? it.mtime ?? null, file: it.file });
        continue;
      }
      const reason = ciLong && why0 ? `${why0} · CI 오래 걸림` : why0;
      const c = { slot, reason, machine, queue: q.name, id: it.id, title: it.title, repo: it.repo ?? null, state: it.state, kind: it.kind ?? null,
        pr: it.pr ?? null, due: it.due ?? null, at: it.at ?? it.mtime ?? null, file: it.file, focus: Boolean(focused(q.name, it.repo)), changed: Boolean(changed) };
      if (it.check) c.check = it.check;
      if (it.caution) c.caution = it.caution;
      if (ci) c.ci = ci;
      (slot === 6 ? rest : cards).push(c);
    }
    if (full && rest.length) cards.push({ slot: 6, reason: "나에게 꽉 참", machine, queue: q.name, id: null, title: `나에게 ${q.inbox}/${snap.cap ?? CAP}`, ids: rest.map((c) => c.id),
      at: rest.length ? Math.min(...rest.map((c) => c.at ?? Infinity)) : null, focus: rest.some((c) => c.focus) });
  }
  // 내보낼 수 있는 줄기: 카드가 모두 끝났는데 줄기 PR 을 아직 열지 않은 가지다. 주인이 관제판 x 로 내보낸다(dotagents/100).
  const stems = [];
  for (const { machine, snap } of read) for (const q of snap.queues ?? []) for (const st of q.stems ?? []) if ((st.exportable || st.blocked) && !st.dropped) stems.push({ machine, queue: q.name, ...st });
  const ag = sortAgents(agents);
  cards.push(...ag.cards);
  const over = (c) => (c.slot === 3 && c.due && Date.parse(c.due) < t ? 0 : 1);
  cards.sort((a, b) => a.slot - b.slot || over(a) - over(b) || Number(b.focus) - Number(a.focus) || (a.at ?? Infinity) - (b.at ?? Infinity)
    || a.machine.localeCompare(b.machine) || String(a.queue).localeCompare(String(b.queue)) || String(a.id).localeCompare(String(b.id)) || String(a.address).localeCompare(String(b.address)));
  const top = cards.slice(0, 3);
  turns.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.machine.localeCompare(b.machine) || a.queue.localeCompare(b.queue) || a.id.localeCompare(b.id));
  return { at: new Date(t).toISOString(), focus, machines: { read: read.map((r) => r.machine), failed }, top, rest: cards.length - top.length + waiting, waiting,
    worker_turn: turns.length, worker_turn_cards: turns, agents: ag.counts, cards, auto: autos.sort((a, b) => b.at - a.at), auto_rows: autoRows(autos, read), warnings,
    // 내보낼 수 있는 줄기. 없으면 --json 필드가 붙지 않는다.
    ...(stems.length ? { stems: stems.sort((a, b) => a.machine.localeCompare(b.machine) || a.queue.localeCompare(b.queue) || String(a.branch).localeCompare(String(b.branch))) } : {}),
    // 멈춤이 있을 때만 붙인다. 없으면 --json 필드는 그대로다.
    ...(stalled.length ? { stalls: stalled.sort((a, b) => a.since - b.since) } : {}),
    // CI 기다림: 검사가 도는 결과 카드. 지금 볼 것·나머지 수에 들지 않고 여기에만 센다. 있을 때만 붙인다.
    ...(ciWait.length ? { ci_wait: ciWait.length, ci_wait_cards: ciWait.sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity) || a.machine.localeCompare(b.machine) || a.queue.localeCompare(b.queue) || a.id.localeCompare(b.id)) } : {}),
    // 머지만 남은 카드와 머지 예약한 카드. 지금 볼 것·나머지 수에 들지 않는다. 있을 때만 붙인다.
    ...(ready.length ? { merge_ready: ready.length, merge_ready_cards: ready.sort(byAt) } : {}),
    ...(reserved.length ? { reserved: reserved.length, reserved_cards: reserved.sort(byAt) } : {}),
    // 판정 중: 검토·러너·chief 봇이 판정하는 결과 카드. 지금 볼 것·나머지 수에 들지 않는다. 있을 때만 붙인다.
    ...(judging.length ? { judging: judging.length, judging_cards: judging.sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity) || byAt(a, b)) } : {}) };
}

// 자동으로 한 일을 보이는 줄. 최신이 위다. 관제판 자동 목록, q brief 글 출력, chief 보고판이 같은 줄을 쓴다.
// 같은 기기에서 연달아 나온 q 체크아웃 pull 은 한 줄로 묶는다(「q 체크아웃 pull 처음→끝 · N번」, 시각과 까닭은 마지막 것). 사이에 다른 기록이 끼면 묶지 않는다.
// 카드가 있는 줄은 그 카드의 지금 상태(state: todo·inbox·done, state_at: 끝으로 간 때)를 단다. 읽은 카드에 없으면 null 이다.
const PULL = /^q 체크아웃 pull (\S+)→(\S+)$/;
function autoRows(autos, read = []) {
  const items = new Map();
  for (const { machine, snap } of read) for (const q of snap.queues ?? []) for (const it of q.items ?? []) items.set(`${machine}|${q.name}|${it.id}`, it);
  const rows = [];
  for (const a of [...autos].sort((x, y) => y.at - x.at)) {
    const pull = !a.queue && a.did?.match(PULL), last = rows.at(-1);
    if (pull && last?.pull && last.machine === a.machine) { last.pull.from = pull[1]; last.n++; continue; }
    const it = a.queue ? items.get(`${a.machine}|${a.queue}|${a.id}`) : null;
    rows.push({ machine: a.machine, at: a.at, queue: a.queue ?? null, id: a.id ?? null, title: a.title ?? null, did: a.did, because: a.because, n: 1,
      state: it?.state ?? null, state_at: it?.state === "done" ? it.mtime ?? null : null, pull: pull ? { from: pull[1], to: pull[2] } : null });
  }
  return rows.map(({ pull, ...r }) => (pull ? { ...r, did: `q 체크아웃 pull ${pull.from}→${pull.to}${r.n > 1 ? ` · ${r.n}번` : ""}` } : r));
}
const AUTO_STATE = { todo: "할 일", inbox: "나에게", done: "끝" };
// q brief 글 출력과 chief 보고판의 자동 칸. 다섯 줄까지 붙이고 나머지는 「외 N개」다.
function autoBrief(b) {
  const n = (b.auto ?? []).length, rows = b.auto_rows ?? [], t = Date.parse(b.at);
  if (!n) return ["자동으로 한 일 0개"];
  const out = [`자동으로 한 일 ${n}개 · 24시간 안 · 최신이 위 · 막지 않았다`];
  for (const r of rows.slice(0, 5)) {
    const card = r.queue ? `${r.queue}/${r.id} ${fit(r.title ?? "", 12)} · ` : "";
    out.push(`- ${when(r.at, t)} ${r.machine} · ${card}${r.did} · ${r.because}${r.state ? ` · 지금 ${AUTO_STATE[r.state] ?? r.state}` : ""}`);
  }
  if (rows.length > 5) out.push(`  외 ${rows.length - 5}개 · 모두 보려면 관제판 맨 아래 「⟳ 자동으로 한 일」 줄`);
  return out;
}

// 「CI 3분」: 도는 검사가 시작한 지 몇 분인가. 시각을 모르면 「CI」다.
const ciMins = (since, t) => (since ? `CI ${Math.max(0, Math.floor((t - since) / 60000))}분` : "CI");
function printBrief(b) {
  const why = (c) => (c.changed && c.reason !== "확인 뒤 바뀜" ? `${c.reason} · 확인 뒤 바뀜` : c.reason);
  const mark = (c) => (c.address ? `[${c.reason}] ${c.name ?? c.address} (${c.status})` : c.slot === 6 ? `[${c.reason}] ${c.queue} ${c.title} (${c.ids.join(", ") || "카드 없음"})` : `[${why(c)}] ${c.queue}/${c.id} ${c.title}`);
  const out = [`${b.top.length ? "지금 볼 것" : "지금 볼 것 없음"}${b.merge_ready ? ` · 머지 ${b.merge_ready}` : ""}`];
  b.top.forEach((c, i) => {
    out.push(`${i + 1}. ${mark(c)}${c.caution ? ` · ${c.caution}` : ""} · ${c.machine}${c.due ? ` · 마감 ${stamp(new Date(c.due))}` : ""}`);
    if (c.pr) out.push(`   ${c.pr}`);
    if (c.address) out.push(`   term read ${c.address} · ${c.cwd ?? "-"}${c.parent ? ` · 부모 ${c.parent}` : ""}`);
  });
  const by = {};
  for (const c of b.cards.slice(b.top.length)) by[c.slot] = (by[c.slot] ?? 0) + 1;
  const parts = Object.entries(by).map(([s, n]) => `자리 ${s} ${n}`);
  if (b.waiting) parts.push(`할 일·하는 중 ${b.waiting}`);
  out.push(`나머지 ${b.rest}개${parts.length ? ` (${parts.join(", ")})` : ""}`);
  const turns = b.worker_turn_cards.map((c) => `${c.queue}/${c.id}${c.machine !== self() ? ` · ${c.machine}` : ""}`);
  out.push(`일꾼 차례 ${b.worker_turn}개${turns.length ? ` (${turns.join(", ")})` : ""}`);
  // 막힌 줄기(리포 보관됨·원격 가지 없음)는 따로 센다. 내보내기에 실패한 줄기는 그 문구를 붙인다(agent-env/520).
  const stemRef = (s) => `${s.queue}/${s.topic}${s.machine !== self() ? ` · ${s.machine}` : ""}`;
  const okStems = (b.stems ?? []).filter((s) => s.exportable), stuckStems = (b.stems ?? []).filter((s) => !s.exportable && s.blocked);
  if (okStems.length) out.push(`내보낼 줄기 ${okStems.length}개 (${okStems.map((s) => `${stemRef(s)}${s.failed ? ` · 지난 내보내기 실패: ${s.failed.error}` : ""}`).join(", ")}) · 관제판 줄기 머리줄에서 x 로 내보낸다`);
  if (stuckStems.length) out.push(`내보낼 수 없는 줄기 ${stuckStems.length}개 (${stuckStems.map((s) => `${stemRef(s)} · ${s.blocked}`).join(", ")}) · 관제판 줄기 머리줄에서 X 로 뺀다`);
  const refs = (cs) => cs.map((c) => `${c.queue}/${c.id}${c.machine !== self() ? ` · ${c.machine}` : ""}`).join(", ");
  if (b.merge_ready) out.push(`머지 ${b.merge_ready}개 (${refs(b.merge_ready_cards)}) · 머지만 남았다 · 관제판 「머지」 무리에서 m 이나 v·r 로 예약한다`);
  if (b.reserved) out.push(`머지 예약 ${b.reserved}개 (${refs(b.reserved_cards)}) · 러너가 CI 초록 뒤 머지한다`);
  if (b.judging) out.push(`판정 중 ${b.judging}개 (${b.judging_cards.map((c) => `${c.queue}/${c.id} ${c.tail}`).join(", ")}) · 판정이 나면 머지나 원래 자리로 간다 · 10분 넘게 안 나면 내 차례다`);
  if (b.ci_wait) out.push(`CI 기다림 ${b.ci_wait}개 (${b.ci_wait_cards.map((c) => `${c.queue}/${c.id} ${ciMins(c.since, Date.parse(b.at))}`).join(", ")}) · 검사가 끝나면 원래 자리로 돌아온다`);
  if (b.stalls?.length) {
    out.push(`멈춤 ${b.stalls.length}개 · 띄울 수 있는데 ${STALL}틱 넘게 안 뜬 할 일`);
    for (const s of b.stalls) out.push(`- ${s.queue}/${s.id} ${s.title} · ${s.ticks}틱째 · ${s.why}${s.machine !== self() ? ` · ${s.machine}` : ""}`);
  }
  out.push(...autoBrief(b));
  for (const w of b.warnings ?? []) out.push(`${w.text}${w.machine !== self() ? ` · ${w.machine}` : ""}`);
  out.push(`큐 밖 에이전트: ${AGENT_COUNTS.map((k) => `${k} ${b.agents[k]}`).join(" · ")}`);
  out.push(`읽은 기기: ${b.machines.read.join(", ")}${b.machines.failed.length ? ` · 못 읽은 기기: ${b.machines.failed.map((f) => `${f.machine} (${f.why})`).join(", ")}` : ""}`);
  console.log(out.join("\n"));
}

// ---------- 관제판 ----------
// q watch: chief 옆 터미널 칸에 띄워 두는 관제판. 읽기만 한다. every 초마다 모든 기기를 다시 읽어 그린다.
// 칸 순서: 머리 줄 → (꺼진 일꾼) → 지금 볼 것 → 일꾼 → (꺼진 일꾼 0) → 곧 할 것.
// 지금 볼 것은 같은 때 읽은 것으로 q brief 와 같은 함수(briefOf)가 고른다.
const when = (ms, t) => {
  const d = new Date(ms);
  return d.toDateString() === new Date(t).toDateString() ? stamp(d).slice(11) : stamp(d).slice(5);
};
const span = (ms) => {
  const m = Math.floor(Math.abs(ms) / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? `${d}일${h ? ` ${h}시간` : ""}` : h ? `${h}시간${mm ? ` ${mm}분` : ""}` : `${mm}분`;
};
const dueText = (due, t) => (due >= t ? `${when(due, t)}까지 ${span(due - t)}` : `${when(due, t)} · ${span(t - due)} 지남`);
const PLAN_MARK = { PASS: "█", WORKING: "▓", UNVERIFIED: "▒", FAIL: "x", TODO: "░" };
const PLAN_COLOR = { PASS: 32, WORKING: 33, UNVERIFIED: 34, FAIL: 31, TODO: 90 };
const planDone = (p) => `${p.nodes.filter((n) => n.st === "PASS").length}/${p.nodes.length}`;
function planLine(p, paint) {
  const bar = p.nodes.map((n) => paint(PLAN_COLOR[n.st] ?? 90, PLAN_MARK[n.st] ?? "░")).join("");
  const ids = (st) => p.nodes.filter((n) => n.st === st).map((n) => n.id);
  const working = ids("WORKING"), failed = ids("FAIL");
  return `${bar} ${planDone(p)} · ${working.length ? `${working.join(",")} 진행` : "진행 없음"}${failed.length ? ` · ${failed.join(",")} 실패` : ""}`;
}

// 지금 볼 것 카드의 한 줄 사정. it 는 그 카드의 ls 항목이다. 에이전트 카드와 꽉 찬 큐 줄에는 없다.
function cardLine(c, it, t) {
  if (c.address) return `term read ${c.address} · ${c.cwd ?? "-"}${c.parent ? ` · 부모 ${c.parent}` : ""}`;
  if (c.slot === 6) return `${(c.ids ?? []).join(", ") || "카드 없음"} · 새 일을 시작하지 않는다`;
  const parts = [];
  if (c.due) parts.push(dueText(Date.parse(c.due), t));
  if (it?.state === "todo") parts.push(it.live || it.running ? "하는 중" : "할 일");
  else if (it?.kind === "question") parts.push(it.questions?.[0]?.prompt || it.summary || "질문");
  else if (it) parts.push(it.summary || "결과");
  if (it?.plan?.nodes?.length) parts.push(`계획 ${planDone(it.plan)}`);
  if (c.pr) parts.push(`PR #${(c.pr.match(/\/pull\/(\d+)/) ?? [])[1] ?? "?"}`);
  if (c.check) parts.push(c.check.verdict);
  if (c.caution) parts.push(c.caution);
  return parts.join(" · ");
}

// all 이면 지금 볼 것 밖의 카드도 한 줄 사정을 붙여 cards 로 낸다. 목록·대화 관제판의 목록이 쓴다.
function watchModel(g, b, { all = false } = {}) {
  const t = Date.parse(b.at);
  const failed = [...b.machines.failed];
  for (const m of g.termMachines ?? []) if (m.state !== "connected" && !failed.some((f) => f.machine === m.name)) failed.push({ machine: m.name, why: m.why ?? m.state ?? "?" });
  const exited = [], workers = [], soon = [], items = new Map();
  const turns = new Set(b.worker_turn_cards.map((c) => `${c.machine}|${c.queue}|${c.id}`));
  let todo = 0, waiting = 0;
  for (const { machine, snap } of g.read) for (const q of snap.queues ?? []) for (const it of q.items ?? []) {
    if (it.state === "done") continue;
    items.set(`${machine}|${q.name}|${it.id}`, it);
    const base = { machine, queue: q.name, id: it.id, title: it.title, state: it.state };
    if (it.state === "todo") { todo++; if (it.waiting_on?.length) waiting++; }
    if (it.due) soon.push({ ...base, due: it.due });
    // 옛 q 기기는 live 를 모른다. 일꾼 기록과 답하는 중 표시로 갈음한다(workerUp).
    // turn: 일꾼 차례라 지금 볼 것에서 빠진 카드다. 일꾼 줄에 [나에게]를 붙인다.
    const known = "live" in it;
    if (workerUp(it)) workers.push({ ...base, role: it.role ?? (it.running ? "work" : "talk"), since: it.since ?? null, now: it.now ?? null, plan: it.plan ?? null, known,
      turn: turns.has(`${machine}|${q.name}|${it.id}`) });
    if (it.exited) exited.push({ ...base, ...it.exited, due: it.due ?? null });
  }
  soon.sort((x, y) => Date.parse(x.due) - Date.parse(y.due));
  exited.sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
  const lined = (c) => ({ ...c, line: cardLine(c, items.get(`${c.machine}|${c.queue}|${c.id}`), t) });
  const top = b.top.map(lined);
  const stuck = b.cards.filter((c) => c.address).length;
  const agents = { total: stuck + AGENT_COUNTS.reduce((n, k) => n + (b.agents[k] ?? 0), 0), stuck, ...b.agents };
  const cards = b.cards.map(lined);
  // stems: 줄기 가지마다(내보낼 수 있는 것만이 아니다). 관제판은 exportable 이면 줄기 머리줄에 「내보낼 수 있음」을 붙이고,
  // 남은 카드가 있는 줄기에서도 x 를 받아 q land 의 「남은 카드 번호」를 알림 줄에 보인다(dotagents/100).
  const stems = [];
  for (const { machine, snap } of g.read) for (const q of snap.queues ?? []) for (const st of q.stems ?? []) stems.push({ machine, queue: q.name, ...st });
  const m = { at: b.at, self: self(), machines: { read: b.machines.read, failed }, exited, top, rest: b.rest, turn: b.worker_turn, workers, agents, soon, todo, waiting,
    auto: (b.auto ?? []).length, auto_rows: b.auto_rows ?? [], stems, ...(all ? { cards } : {}), ...(b.ci_wait ? { ci_wait: b.ci_wait } : {}),
    ...(b.judging ? { judging: b.judging, judging_cards: b.judging_cards } : {}),
    // 머지만 남은 카드. 관제판 「머지」 무리다. 없으면 필드가 없고 그 카드는 내 차례에 남는다(옛 판 모델).
    ...(b.merge_ready ? { merge_ready: b.merge_ready, merge_ready_cards: b.merge_ready_cards.map(lined) } : {}),
    ...(b.reserved ? { reserved: b.reserved } : {}) };
  // 묶음: 같은 「줄기:」 토픽이나 선행·찾은 곳 줄로 이어진 카드 2장 이상. 목록·대화 관제판의 처음 목록과 같다(tui.mjs groupsOf).
  const all_ = new Map(), full = new Set();
  for (const { machine, snap } of g.read) for (const q of snap.queues ?? []) {
    if ((q.inbox ?? 0) >= (snap.cap ?? 3)) full.add(`${machine}|${q.name}`);
    for (const it of q.items ?? []) all_.set(`${machine}|${q.name}|${it.id}`, { ...it, machine, queue: q.name });
  }
  const fmt = { hm: hmOf, when, span, planLine };
  m.groups = groupsOf({ ...m, cards }, all_, { full, fmt });
  // 큐 묶음: 목록·대화 관제판의 처음 목록(끝 카드 숨김)과 같은 큐·줄기 묶음과 번호순(tui.mjs queuesOf).
  m.queues = queuesOf({ ...m, cards }, all_, { full, fmt });
  return m;
}

function renderWatch(m, { color = false, every = 60, width = 0 } = {}) {
  const paint = (code, s) => (color && code ? `\x1b[${code}m${s}\x1b[0m` : s);
  const t = Date.parse(m.at);
  const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);
  const on = (machine) => (machine && machine !== m.self ? ` · ${machine}` : "");
  const ref = (x) => `${x.queue}/${x.id}`;
  const out = [
    paint(1, `관제판 · ${new Date(t).toTimeString().slice(0, 8)} · ${every}초마다 다시 그림 · Ctrl+C 끝`),
    `읽음: ${m.machines.read.join(", ") || "없음"}`,
    m.machines.failed.length ? paint(33, `못 읽음: ${m.machines.failed.map((f) => `${f.machine} (${f.why})`).join(", ")}`) : "못 읽음: 없음",
  ];
  if (m.exited.length) {
    const red = (s) => paint(31, s);
    out.push("", paint("1;31", `꺼진 일꾼 ${m.exited.length}`));
    for (const x of m.exited) {
      const code = x.code != null ? `exit ${x.code}` : x.signal != null ? `signal ${x.signal}` : "종료 코드 모름";
      const due = x.due ? (Date.parse(x.due) >= t ? `마감까지 ${span(Date.parse(x.due) - t)}` : `마감 ${span(t - Date.parse(x.due))} 지남`) : "마감 없음";
      out.push(red(`● ${ref(x)} · ${x.at ? when(x.at, t) : "?"} 꺼짐 · ${code} · ${due}${on(x.machine)}`), red(`  ${x.title}`),
        red(`  > ${x.last ?? "(화면 없음)"}`), red(`  볼 명령: q log ${ref(x)}`));
    }
  }
  // 머리 줄: 지금 볼 것 N · 일꾼 차례 M. 나머지는 있을 때만 붙인다. 지금 볼 것이 없으면 주인이 할 일이 없다고 한 줄 적는다.
  out.push("", paint(1, `지금 볼 것 ${m.top.length}${m.merge_ready ? ` · 머지 ${m.merge_ready}` : ""} · 일꾼 차례 ${m.turn}${m.ci_wait ? ` · CI 기다림 ${m.ci_wait}` : ""}${m.judging ? ` · 판정 중 ${m.judging}` : ""}${m.rest ? ` · 나머지 ${m.rest}` : ""}`));
  if (!m.top.length) out.push(`  주인이 할 일 없음${m.merge_ready ? ` · ${m.merge_ready}장은 머지만 남음` : ""}${m.turn ? ` · 「나에게」 ${m.turn}장은 일꾼이 답하는 중` : ""}${m.ci_wait ? ` · ${m.ci_wait}장은 CI 기다림` : ""}${m.judging ? ` · ${m.judging}장은 판정 중` : ""}`);
  m.top.forEach((c, i) => {
    const why = c.changed && c.reason !== "확인 뒤 바뀜" ? `${c.reason} · 확인 뒤 바뀜` : c.reason;
    const head = c.address ? `${c.name ?? c.address} (${c.status})` : c.slot === 6 ? `${c.queue} ${c.title}` : `${ref(c)} ${c.title}`;
    out.push(`${i + 1} ${paint(c.slot <= 3 ? 33 : 36, `[${why}]`)} ${head}${on(c.machine)}`);
    if (c.line) out.push(`  ${c.line}`);
  });
  out.push("", paint(1, `일꾼 ${m.workers.length}`));
  for (const w of m.workers) {
    const mins = w.since ? `${Math.max(0, Math.floor((t - w.since) / 60000))}분` : "?분";
    out.push(`${paint(32, "●")} ${ref(w)} · ${mins}${w.role === "talk" ? " · 답하는 중" : ""}${w.turn ? ` ${paint(34, "[나에게]")}` : ""} · ${w.title}${on(w.machine)}`);
    out.push(`  ${w.now ? `지금: ${hm(w.now.at)} ${w.now.text ?? ""}` : w.known ? "지금: -" : "지금: 모름 (그 기기 q 가 옛 판)"}`);
    if (w.plan?.nodes?.length) out.push(`  ${planLine(w.plan, paint)}`);
  }
  // 큐 묶음: 큐마다 머리줄 「▾ <큐> · M장 · 내 차례 N · 하는 중 K」 아래 카드가 번호순이다. 줄기 묶음은 그 안의 「│ ▾ <토픽>」 작은 묶음이다.
  // 카드 줄 번호 뒤에 「하는 중 N분」·「NNN 기다림」이다. 끝 카드는 없다.
  if (m.queues?.length) {
    out.push("", paint(1, `큐 ${m.queues.length}`));
    out.push(...queueLines(m.queues, { width, color, self: m.self }));
  }
  const a = m.agents;
  if (m.auto) out.push(paint(90, `자동으로 한 일 ${m.auto} · 24시간 안 · q brief 에 목록`));
  out.push(paint(90, `큐 밖 에이전트 ${a.total}${AGENT_COUNTS.filter((k) => a[k]).map((k) => ` · ${k} ${a[k]}`).join("")}${a.stuck ? ` · 질문·오류 ${a.stuck}` : ""}`));
  if (!m.exited.length) out.push(paint(90, "꺼진 일꾼 0"));
  out.push("", paint(1, "곧 할 것"));
  const SHOW = 6;
  for (const c of m.soon.slice(0, SHOW)) {
    const d = Date.parse(c.due);
    out.push(`${paint(d < t ? 31 : d - t <= SOON ? 33 : 0, when(d, t))} · ${d >= t ? `${span(d - t)} 남음` : `${span(t - d)} 지남`} · ${ref(c)} ${c.title}${on(c.machine)}`);
  }
  if (m.soon.length > SHOW) out.push(`외 ${m.soon.length - SHOW}장`);
  if (!m.soon.length) out.push("마감 있는 카드 없음");
  out.push(`할 일 ${m.todo}장 · 선행 기다림 ${m.waiting}장`);
  return out;
}

// 칸 너비(cellWidth·fit)는 tui.mjs 에 있다. 글 관제판과 목록·대화 관제판이 같이 쓴다.

// ---------- 목록·대화 관제판의 읽기 ----------
// 목록·대화 관제판(tui.mjs)은 키를 받는 동안 멈추면 안 된다. 다른 기기와 term 은 기다리지 않게 비동기로 부른다.
function spawnP(bin, args, { env = process.env, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    let out = "", err = "", done = false, child;
    const finish = (code, why) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err: why ?? err }); };
    const timer = setTimeout(() => { try { child?.kill("SIGKILL"); } catch {} finish(null, "응답 없음(시간 초과)"); }, timeout);
    try { child = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (e) { return finish(null, e.message); }
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => finish(null, e.code === "ENOENT" ? `${bin} 를 찾지 못했다` : e.message));
    child.on("close", (code) => finish(code));
  });
}
const termP = (args, { timeout = 20000 } = {}) => spawnP(TERM()[0], [...TERM().slice(1), ...args], { env: termEnv(), timeout });
const jsonOf = (r, what) => {
  if (r.code !== 0) return { error: r.code == null ? r.err : (r.err.trim().split("\n")[0] || `종료 코드 ${r.code}`) };
  try { return JSON.parse(r.out); } catch { return { error: `${what} 을 읽지 못했다` }; }
};
// 다른 기기 하나를 gather 처럼 읽는다. 그 기기 q 가 옛 판이면 --watch 없이 다시 읽는다.
async function readMachineP(name) {
  const ls = (more) => spawnP(TERM()[0], [...TERM().slice(1), "exec", "--on", name, "--", "sh", "-lc", `q ls --json${more}`], { env: termEnv(), timeout: Number(process.env.Q_BRIEF_TIMEOUT || 20000) });
  let r = await ls(" --watch");
  if (r.code !== 0 && /모르는 옵션/.test(r.err)) r = await ls("");
  const v = jsonOf(r, "ls --json");
  return v.error ? { error: v.error } : { snap: v };
}
// 이 기기 큐 폴더의 파일 이름·시각·크기. 바뀌면 관제판이 다시 읽는다.
function homeSig() {
  const parts = [];
  for (const q of queues()) for (const s of [...STATES, ".run"]) {
    let names = [];
    try { names = fs.readdirSync(sdir(q, s)); } catch { continue; }
    for (const n of names.sort()) { try { const st = fs.statSync(path.join(sdir(q, s), n)); parts.push(`${q}/${s}/${n}:${st.mtimeMs}:${st.size}`); } catch {} }
  }
  return parts.join("\n");
}
// q chat 의 한 줄. 목록·대화 관제판의 카드 판(모달)은 같은 항목을 머리줄·본문으로 따로 그린다(tui.mjs chatLines).
const hmOf = (t) => new Date(t).toTimeString().slice(0, 5);
function chatLine(x) {
  const line = { run: `── ${x.why}`, tools: `▸ 도구 ${x.n}번 · ${x.last ?? ""}`, say: `일꾼: ${x.text}`, result: `[결과] ${x.text}`, question: `[질문] ${x.text}`, answer: `${whoName(x.from)}: ${x.text}`, bot: `봇: ${x.text}`, event: `── ${x.text}`, done: "── 끝" }[x.kind] ?? x.kind;
  return `${hmOf(x.at)} ${line.split("\n")[0]}`;
}
function tuiContext(focus) {
  // 관제판에서 키로 보낸 답은 주인의 답이다. Q_FROM 이 없으면 owner 로 부른다(dotagents/210).
  const env = { ...process.env, Q_FROM: process.env.Q_FROM || "owner" };
  const q = (args, machine) => spawnP(process.execPath, [SELF_PATH, ...(machine ? ["--on", machine] : []), ...args], { env, timeout: args[0] === "pr" ? 180000 : 120000 });
  const GH = () => process.env.Q_GH || findBin("gh");
  return {
    self: self(),
    from: env.Q_FROM,
    home: HOME(),
    terminal: myBlock(),
    localSnap: () => snapshot(false, { watch: true }),
    machines: async () => { const v = jsonOf(await termP(["machines", "--json"], { timeout: 30000 }), "term machines"); return v.error ? v : { machines: (v.machines ?? []).filter((m) => !isSelf(m)) }; },
    agents: async () => { const v = jsonOf(await termP(["ls", "--all-machines", "--json"], { timeout: 60000 }), "term ls"); return v.error ? v : { terminals: agentsOf(v.terminals), machines: v.machines ?? [] }; },
    readMachine: readMachineP,
    prHead: async (url) => {
      const r = await spawnP(GH(), ["pr", "view", url, "--json", "headRefOid"], { timeout: 15000 });
      if (r.code !== 0) return { error: r.err || `종료 코드 ${r.code}` };
      try { return { head: JSON.parse(r.out).headRefOid ?? null }; } catch { return { error: "headRefOid 를 읽지 못했다" }; }
    },
    brief: (g, opts) => briefOf(g, { ...opts, skipGh: true }),
    model: (g, b) => watchModel(g, b, { all: true }),
    chatLocal: (queue, id) => { const it = findItem(queue, id); return it ? chatOf(it, 200, { images: false }) : null; },
    chatRemote: async (machine, ref) => {
      let r = await q(["chat", ref, "--json", "--no-images"], machine);
      if (r.code !== 0 && /모르는 옵션/.test(r.err)) r = await q(["chat", ref, "--json"], machine);
      const v = jsonOf(r, "q chat --json");
      return v.error ? { error: v.error } : { chat: v };
    },
    chatLine,
    cardLine,
    inboxMark,
    q,
    // chief 봇 귓속말은 q chief-dm 이 한다. 봇을 켜는 동안 관제판이 멈추지 않게 따로 띄운다.
    chiefDm: (text) => q(["chief-dm", text]),
    chiefChat: () => spawnP(process.env.Q_BOT || findBin("bot"), ["chat", "chief", "--json", "--limit", "80"], { timeout: 30000 }),
    openFile: (paths) => spawnP(process.platform === "darwin" ? "open" : "xdg-open", paths, { timeout: 10000 }),
    sig: homeSig,
    fmt: { hm: hmOf, when, span, planLine },
    focus,
  };
}

// ---------- 명령 ----------
const commands = {
  ls(args) {
    // --watch 는 q watch 가 다른 기기에서 부른다. 일꾼 상태(live·now·exited·waiting_on)를 더하고 읽기만 한다.
    const f = flags(args, { json: Boolean, all: Boolean, watch: Boolean });
    if (f.watch) READONLY = true;
    // 읽는 사이 다른 q 가 카드를 옮기면 읽으려던 파일이 사라진다(ENOENT). 읽기만 하므로 처음부터 다시 읽는다.
    let snap;
    for (let i = 1; ; i++) {
      try { snap = snapshot(f.all, { watch: Boolean(f.watch) }); break; }
      catch (e) { if (e?.code !== "ENOENT" || i >= 10) throw e; }
    }
    f.json ? console.log(JSON.stringify(snap)) : printList(snap);
  },
  add(args) {
    noReviewer("일을 넣지 않는다");
    const f = flags(args, { queue: String, title: String });
    let text = stdinText();
    if (!text.trim()) fail("스펙을 표준 입력으로 준다. 예: q add < spec.md");
    // 「줄기:」 줄만 있으면 여기서 그 줄기에 맞는 가지를 정해 카드에 써 넣는다. 그 뒤 길은 「기준 브랜치:」 길 그대로다.
    text = withStemBase(text);
    const q = f.queue ?? repoQueue() ?? fail("리포 안에서 부르거나 --queue 를 준다.");
    let title = f.title ?? parse(text).title;
    if (!title) fail("제목이 없다. 첫 줄을 「# 제목」으로 쓰거나 --title 을 준다.");
    if (!/^# /m.test(text)) text = `# ${title}\n\n${text}`;
    ensure(q);
    const id = nextId(q);
    const file = path.join(sdir(q, "todo"), `${id}-${slug(title)}.md`);
    fs.writeFileSync(file, text.endsWith("\n") ? text : text + "\n");
    logEvent({ q, id, kind: "add", to: "todo", n: blocks(text).length, text: title });
    const warn = [!/^리포:/m.test(text) && "「리포:」 줄", !/^## 완료 조건/m.test(text) && "「## 완료 조건」"].filter(Boolean);
    console.log(`${q}/${id} 를 할 일에 넣었다: ${file}${warn.length ? `\n주의: ${warn.join(", ")}이 없다. 일꾼이 질문으로 돌려보낸다.` : ""}`);
  },
  ok(args) {
    ownerOnly("카드를 끝으로 보내지 않는다");
    noWorker("카드를 끝으로 보내지 않는다");
    const it = find(args[0], ["inbox"]);
    if (busy(it.queue, it.id)) fail(`${it.queue}/${it.id} 일꾼이 답하는 중이다. 답이 끝난 뒤 확인한다.`);
    const memo = args.slice(1).join(" ").trim();
    if (memo) prepend(it.file, "답", memo);
    // 줄기 PR 카드를 끝으로 보냈다. 그 가지 기록을 지운다. 머지된 PR 이면 머지한 카드 번호도 남긴다(gh 로 확인한다).
    landClose(it);
    const m = move(it, "done");
    const note = decisionNote(recordDecisions(m, fs.readFileSync(m.file, "utf8")));
    console.log(`${it.queue}/${it.id} 끝: ${it.title}${note ? `\n${note}` : ""}`);
  },
  // q say <큐/번호> "말"   카드의 일꾼에게 말한다. 줄을 서지 않는다.
  //   나에게·끝: 답 블록을 붙이고 같은 세션을 바로 띄운다. 카드는 나에게에 있다.
  //     선행 줄(답에 적은 줄 포함)의 카드가 끝에 없으면 띄우지 않고 할 일로 옮긴다. 선행이 끝에 가면 러너가 같은 세션으로 잇는다.
  //   하는 중·답하는 중: 쌓아 둔다. 실행이 끝나면 tick 이 답으로 넣고 같은 세션을 다시 띄운다.
  //   아직 시작 전인 할 일: 답 블록만 붙인다. 차례가 오면 일꾼이 읽는다.
  //   chief(Q_FROM=chief)는 일꾼이 아직 읽지 않은 주인 답이 있으면 보내지 못한다. 그 답을 보인다. --force 면 보낸다.
  say(args) {
    ownerOnly("말하지 않는다");
    const force = args.includes("--force"), rest = args.filter((a) => a !== "--force");
    const it = find(rest[0]);
    const text = rest.slice(1).join(" ").trim() || stdinText().trim();
    if (!text) fail("말을 준다. 예: q say myrepo/012 \"B로 한다\"");
    const ref = `${it.queue}/${it.id}`, from = FROM();
    if (from === "chief" && !force) {
      const owner = unreadOwner(it);
      if (owner.length) fail([`${ref} 에 일꾼이 아직 읽지 않은 주인 답이 있다. 보내지 않았다.`,
        ...owner.map((x) => `- ${hmOf(x.at)} 주인: ${String(x.text).trim().replace(/\n/g, "\n  ")}`),
        "주인 답을 일꾼이 먼저 읽게 둔다. 그래도 보내야 하면 --force 를 준다."].join("\n"));
    }
    const entry = { at: now(), text, from };
    const b = busy(it.queue, it.id);
    if (b) {
      const sp = sayPath(it.queue, it.id);
      writeJson(sp, [...readJson(sp, []), entry]);
      return console.log(`${ref} 일꾼이 ${b === "work" ? "일하는" : "답하는"} 중이다. 지금 실행이 끝나면 같은 대화가 이 말을 읽는다.`);
    }
    // 실행이 끝났지만 tick 이 아직 넘기지 않은 대기 말이 있으면 그 말이 먼저다.
    const sp = sayPath(it.queue, it.id), entries = [...readJson(sp, []), entry];
    fs.rmSync(sp, { force: true });
    if (it.state === "todo") { attachAnswers(it, entries); return console.log(`${ref} 할 일에 답을 붙였다. 차례가 오면 일꾼이 읽는다.`); }
    const r = deliver(it, entries);
    if (r.waiting_on) return console.log(`${ref} ${waitLine(r.waiting_on)} 을 기다린다. 답을 붙여 할 일로 옮겼다. 선행이 끝에 가면 같은 대화가 잇는다.`);
    if (r.held) return console.log(`${ref} 모델 한도로 지금은 띄우지 못했다: ${r.held}. 말은 쌓아 두었다. 쓸 모델이 생기면 tick 이 넣고 띄운다.`);
    if (r.error) fail(`답은 붙였지만 일꾼을 띄우지 못했다: ${r.error}`);
    console.log(`${ref} 에 말을 보냈다. 같은 대화가 바로 읽는다.`);
  },
  // 답하기도 말하기다. 할 일 줄 뒤로 보내지 않는다.
  answer(args) { ownerOnly("답하지 않는다"); commands.say(args); },
  // q chat <큐/번호> [--json] [--limit N] [--no-images]   카드의 대화. 오래된 말이 먼저다.
  chat(args) {
    const f = flags(args, { json: Boolean, limit: String, "no-images": Boolean });
    const c = chatOf(find(f._[0]), Number(f.limit ?? 200), { images: !f["no-images"] });
    if (f.json) return console.log(JSON.stringify(c));
    for (const x of c.items) console.log(chatLine(x));
    for (const s of c.queued) console.log(`${hmOf(s.at)} ${whoName(s.from)}(대기): ${s.text}`);
    if (c.last) console.log(`지금: ${hmOf(c.last.at)} ${c.last.text ?? ""}`);
  },
  // q brief [--json] [--focus 리포,리포]   모든 기기의 카드에서 지금 볼 것 3개, 일꾼 차례 수, 나머지 수.
  brief(args) {
    const f = flags(args, { json: Boolean, focus: String });
    const b = brief({ focus: (f.focus ?? "").split(",").map((s) => s.trim()).filter(Boolean) });
    f.json ? console.log(JSON.stringify(b)) : printBrief(b);
  },
  // q watch [--every 초] [--width 칸] [--color|--no-color] [--json] [--once|--frames N] [--focus 리포,리포] [--v1]   관제판.
  // 터미널에서 열고(표준 입출력이 모두 TTY) --once·--json·--frames 가 없으면 목록·대화 관제판(tui.mjs)이다. 키는 ? 로 본다.
  // 그 밖은 글 관제판이다. 키를 받지 않고 읽기만 한다. 터미널이면 화면을 지우고 다시 그리고, 칸 폭에 맞춰 줄을 자른다. Ctrl+C 로 끝난다.
  // 색은 터미널이면 켠다. 꺼진 일꾼의 빨간 칸이 스펙이다. 에이전트 환경의 NO_COLOR 는 따르지 않고 --no-color 로만 끈다.
  // 목록·대화 관제판은 색이 없으면 점 자리에 무리 이름(오류·내 차례·머지·일꾼·기다림·끝)을 쓰고 고른 줄 앞에 「›」를 둔다.
  watch(args) {
    const f = flags(args, { json: Boolean, once: Boolean, frames: String, every: String, width: String, color: Boolean, "no-color": Boolean, "no-mouse": Boolean, focus: String, v1: Boolean });
    // 터미널에서 띄우는 관제판은 q2 앱이다. 1판 화면은 --v1 로 연다.
    if (process.stdout.isTTY && process.stdin.isTTY && !f.json && !f.once && f.frames == null && !f.v1) process.exit(spawnSync(path.join(path.dirname(SELF_PATH), "..", "q2", "q2"), [], { stdio: "inherit" }).status ?? 1);
    READONLY = true;
    const every = Math.max(1, Number(f.every ?? 60) || 60), frames = f.once ? 1 : Number(f.frames ?? Infinity) || Infinity;
    const focus = (f.focus ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const tty = Boolean(process.stdout.isTTY);
    const color = !f["no-color"] && Boolean(f.color || tty);
    if (tty && process.stdin.isTTY && !f.json && !f.once && f.frames == null) return runTui(tuiContext(focus), { every, color, focus, mouse: !f["no-mouse"] });
    let model = null, error = null, n = 0;
    const draw = () => {
      if (f.json) return process.stdout.write(`${JSON.stringify(model ?? { error })}\n`);
      const width = Number(f.width) || (tty ? process.stdout.columns : 0);
      let lines = model ? renderWatch(model, { color, every, width }) : [`관제판 · ${new Date().toTimeString().slice(0, 8)} · 읽지 못했다: ${error}`];
      lines = lines.map((l) => fit(l, width));
      const rows = tty ? process.stdout.rows : 0;
      if (rows > 2 && lines.length > rows - 1) lines = [...lines.slice(0, rows - 2), fit(`… 아래 ${lines.length - (rows - 2)}줄은 칸이 작아 못 그렸다`, width)];
      process.stdout.write(`${tty ? "\x1b[H\x1b[2J\x1b[3J" : n > 1 ? "\n" : ""}${lines.join("\n")}\n`);
    };
    // 그리기 시작에서 다음 시작까지 every 초다. 읽는 데 든 시간을 빼고 기다린다.
    const frame = () => {
      const start = now();
      try { const g = gather({ watch: true }); model = watchModel(g, briefOf(g, { focus })); error = null; }
      catch (e) { model = null; error = why(e); }
      n++; draw();
      if (n < frames) setTimeout(frame, Math.max(0, start + every * 1000 - now()));
    };
    if (tty) process.stdout.on("resize", () => draw());
    frame();
  },
  // q check <큐/번호> <확인함|미검증|어긋남> "메모" [--ack "주의마다 한 일"]   주인 세션이 결과를 확인한 기록. 카드 기록(.run/<번호>.json)에 둔다.
  // 그때의 PR head 와 결과 블록 해시를 함께 남긴다. 뒤에 바뀌면 보고판이 「확인 뒤 바뀜」을 내고, 머지는 그 head 만 한다.
  // 최신 결과에 검토 주의가 남았으면 확인함을 거절한다. --ack 를 주면 남기고, ack 를 기록과 카드 「## 답」에 둔다.
  check(args) {
    ownerOnly("확인 기록을 남기지 않는다");
    noWorker("확인 기록을 남기지 않는다");
    const f = flags(args, { ack: String });
    const [ref, verdict, ...memo] = f._;
    const it = find(ref, ["inbox"]);
    if (!["확인함", "미검증", "어긋남"].includes(verdict)) fail("판정은 확인함·미검증·어긋남 중 하나다. 예: q check myrepo/100 확인함 \"CI 없음, 시험 로그 확인\"");
    const ack = "ack" in f ? String(f.ack ?? "").trim() : null;
    if (ack != null && (!ack || verdict !== "확인함")) fail("--ack 는 확인함과 함께 주의마다 어떻게 했는지 적는다. 예: --ack \"실호출은 배포 전에 돌린다\"");
    const text = fs.readFileSync(it.file, "utf8"), res = resultOf(text);
    if (res == null) fail(`${it.queue}/${it.id} 에 결과 블록이 없다.`);
    // raw: 넘기기 전의 주의. 앞 확인함에서 --ack 로 넘긴 주의면 다시 확인할 때 그 ack 를 이어 둔다.
    const prev = readJson(recPath(it.queue, it.id), {});
    const raw = verdict === "확인함" ? cautionOf(text, { ...prev, check: null }) : null;
    const kept = raw && !ack && !cautionOf(text, prev) ? { ack: prev.check.ack, acked: prev.check.acked, ack_for: prev.check.ack_for } : null;
    const c = kept ? null : raw;
    if (c && !ack) fail([`${it.queue}/${it.id} 검토 판정이 「${c.verdict}」다. 확인함으로 남기지 않았다.`, ...c.lines,
      `주의마다 어떻게 했는지 적어 넘긴다: q check ${it.queue}/${it.id} 확인함 "<메모>" --ack "<주의마다 한 일>"`].join("\n"));
    let head = null;
    if (it.pr) {
      try { head = JSON.parse(gh(["pr", "view", it.pr, "--json", "headRefOid"])).headRefOid ?? null; } catch (e) { fail(`PR head 를 읽지 못했다: ${why(e)}`); }
      if (!head) fail("PR head 를 읽지 못했다.");
    }
    const rp = recPath(it.queue, it.id);
    // 판정한 이. Q_FROM 이고, chief 봇(BOT_ID=chief)이 Q_FROM 없이 부르면 chief 다. 모르면 남기지 않는다. 관제판이 「chief 확인함」처럼 보인다.
    const by = process.env.BOT_ID === "chief" && FROM() === "unknown" ? "chief" : FROM();
    writeJson(rp, { ...readJson(rp, {}), check: { verdict, memo: memo.join(" ").trim(), at: new Date().toISOString(), head, hash: hashOf(res), ...(by !== "unknown" ? { by } : {}),
      ...(ack ? { ack, acked: c?.verdict ?? null, ack_for: c?.at ?? null } : kept ?? {}) } });
    logEvent({ q: it.queue, id: it.id, kind: "check", to: verdict, head, ref: hashOf(res), text: memo.join(" ") });
    if (c) prepend(it.file, "답", `주의 확인 (${c.verdict}): ${ack}`);
    console.log(`${it.queue}/${it.id} ${verdict}${head ? ` · head ${head.slice(0, 7)}` : ""}${c ? ` · ${c.verdict} 넘김` : ""}`);
  },
  // q reserve <큐/번호>[@head]... [--ack "주의마다 한 일"]   PR 이 있는 「나에게」 결과 카드의 머지를 예약한다. 러너가 예약한 차례대로 머지한다.
  //   예약은 주인이 지금 본 PR head 의 승인이다. q check 확인함과 같은 관문을 지나고, 그 head 로 확인함(by reserve)을 남긴다. CI 는 도는 중이어도 된다.
  //   @head 를 주면 PR head 가 그 커밋일 때만 예약한다(관제판 r 이 본 head 를 넘긴다). 한 장이라도 안 되면 아무것도 예약하지 않는다.
  // q reserve --cancel <큐/번호>...   예약을 푼다. 예약이 남긴 확인함도 지운다.
  // q reserve                          예약한 카드를 보인다.
  reserve(args) {
    ownerOnly("머지를 예약하지 않는다");
    noWorker("머지를 예약하지 않는다");
    const f = flags(args, { ack: String, cancel: Boolean });
    if (!f._.length) {
      const rows = queues().flatMap((q) => reservedCards(q).map(({ it, rec }) => `${q}/${it.id} ${prNum(rec.reserve.pr)} head ${rec.reserve.head.slice(0, 7)} · ${it.title}`));
      return console.log(rows.length ? rows.join("\n") : "예약한 카드가 없다.");
    }
    if (f.cancel) {
      for (const ref of f._) {
        const it = find(ref, ["inbox"]), rp = recPath(it.queue, it.id), rec = readJson(rp, {});
        if (!rec.reserve) { console.log(`${it.queue}/${it.id} 는 예약하지 않았다.`); continue; }
        delete rec.reserve; delete rec.reserve_stop;
        if (rec.check?.by === "reserve") delete rec.check;
        writeJson(rp, rec);
        logEvent({ q: it.queue, id: it.id, kind: "unreserve", text: "예약을 풀었다" });
        console.log(`${it.queue}/${it.id} 머지 예약을 풀었다.`);
      }
      return;
    }
    const ack = "ack" in f ? String(f.ack ?? "").trim() : null;
    if (ack != null && !ack) fail("--ack 에 주의마다 어떻게 했는지 적는다. 예: --ack \"실호출은 배포 전에 돌린다\"");
    // 모두 먼저 본다. 한 장이라도 안 되면 아무것도 쓰지 않는다.
    const plan = [], bad = [];
    for (const arg of f._) {
      const [ref, want] = arg.split("@");
      const it = find(ref, ["inbox"]), name = `${it.queue}/${it.id}`;
      const text = fs.readFileSync(it.file, "utf8"), res = resultOf(text);
      if (res == null) { bad.push(`${name} 결과 카드가 아니다`); continue; }
      if (landBranchOf(text)) { bad.push(`${name} 배치 PR 카드는 예약하지 않는다. m 으로 머지한다`); continue; }
      if (!it.pr) { bad.push(`${name} 결과에 PR 이 없다`); continue; }
      if (busy(it.queue, it.id)) { bad.push(`${name} 일꾼이 도는 중이다. 끝난 뒤 예약한다`); continue; }
      const prev = readJson(recPath(it.queue, it.id), {});
      const raw = cautionOf(text, { ...prev, check: null });
      const kept = raw && !ack && !cautionOf(text, prev) ? { ack: prev.check.ack, acked: prev.check.acked, ack_for: prev.check.ack_for } : null;
      const c = kept ? null : raw;
      if (c && !ack) { bad.push([`${name} 검토 판정이 「${c.verdict}」다. 주의에 답한 뒤 예약한다.`, ...c.lines.map((l) => `  ${l}`),
        `  주의마다 어떻게 했는지 적어 넘긴다: q reserve ${name} --ack "<주의마다 한 일>"`].join("\n")); continue; }
      let v;
      try { v = JSON.parse(gh(["pr", "view", it.pr, "--json", "state,isDraft,headRefOid"])); } catch (e) { bad.push(`${name} PR 을 읽지 못했다: ${why(e)}`); continue; }
      if (v.state !== "OPEN") { bad.push(`${name} PR 이 열려 있지 않다(${v.state})`); continue; }
      if (v.isDraft) { bad.push(`${name} PR 이 draft 다. m 으로 먼저 올린다`); continue; }
      const head = v.headRefOid ?? null;
      if (!head) { bad.push(`${name} PR head 를 읽지 못했다`); continue; }
      if (want && !head.startsWith(want)) { bad.push(`${name} 본 head ${want.slice(0, 7)} 뒤에 PR 이 바뀌었다(지금 ${head.slice(0, 7)}). 다시 보고 예약한다`); continue; }
      plan.push({ it, name, res, head, c, kept });
    }
    if (bad.length) fail([`예약하지 않았다.`, ...bad].join("\n"));
    let seq = Math.max(0, ...queues().flatMap((q) => reservedCards(q).map((x) => x.rec.reserve.seq ?? 0)));
    for (const { it, name, res, head, c, kept } of plan) {
      const rp = recPath(it.queue, it.id), rec = readJson(rp, {});
      delete rec.reserve_stop;
      const at = now();
      writeJson(rp, { ...rec,
        check: { verdict: "확인함", memo: "머지 예약", at: new Date(at).toISOString(), head, hash: hashOf(res), by: "reserve",
          ...(c ? { ack, acked: c.verdict, ack_for: c.at ?? null } : kept ?? {}) },
        reserve: { pr: it.pr, head, hash: hashOf(res), at, from: FROM(), seq: ++seq } });
      logEvent({ q: it.queue, id: it.id, kind: "reserve", to: "확인함", head, ref: hashOf(res), text: "머지 예약" });
      if (c) prepend(it.file, "답", `주의 확인 (${c.verdict}): ${ack}`);
      console.log(`${name} 머지 예약 · ${prNum(it.pr)} head ${head.slice(0, 7)}${c ? ` · ${c.verdict} 넘김` : ""}`);
    }
  },
  done(args) { ownerOnly("결과를 돌려보내지 않는다"); workerReturn(args, "결과"); },
  ask(args) { ownerOnly("질문을 돌려보내지 않는다"); workerReturn(args, "질문"); },
  // q note <큐/번호> [--pick 질문=글자]... < 의견.md   봇의 의견. 나에게 카드에만 단다. 새 의견이 앞 의견을 바꾼다.
  // 추천(--pick)은 그 카드 질문의 선택지만 받고, 끝내는 선택지는 받지 않는다. 이름 없는 질문 하나면 --pick A 다.
  note(args) {
    const f = flags(args, { pick: Array });
    const it = find(f._[0], ["inbox"]);
    const text = stdinText().trim();
    if (!text) fail("의견을 표준 입력으로 준다.");
    const picks = {};
    for (const p of f.pick ?? []) {
      const [name, key] = p.includes("=") ? [p.slice(0, p.lastIndexOf("=")), p.slice(p.lastIndexOf("=") + 1)] : ["", p];
      const qn = it.questions.find((x) => x.label === name.trim()) ?? fail(`그런 질문이 없다: ${name || "(이름 없음)"}. 있는 것: ${it.questions.map((x) => x.label || "(이름 없음)").join(", ") || "없음"}`);
      const o = qn.options.find((x) => x.key === key.trim()) ?? fail(`그런 선택지가 없다: ${name}=${key}`);
      if (o.end) fail(`끝내는 선택지는 추천으로 고르지 않는다: ${name}=${key}. 까닭은 의견에 쓴다.`);
      picks[qn.label] = o.key;
    }
    setNote(it, text, picks);
    console.log(`${it.queue}/${it.id} 에 의견을 달았다${Object.keys(picks).length ? `: 추천 ${Object.entries(picks).map(([k, v]) => `${k || "답"}=${v}`).join(", ")}` : ""}.`);
  },

  // q env <큐> [add "<한 줄>"]   큐 환경 메모(ENV.md). add 는 날짜와 카드 번호(Q_QUEUE/Q_ITEM)를 붙여 덧붙인다.
  //   비밀처럼 보이는 줄(sk-…, password=, Bearer …, 40자 넘는 무작위 문자열)은 거절한다. 일꾼이 다음 카드에서 시작 글로 받는다.
  env(args) {
    const [q, sub, ...rest] = args;
    if (!q) fail("큐를 준다. 예: q env myrepo add \"test DB 터널: zdb up test → 127.0.0.1:13307\"");
    if (!fs.existsSync(qdir(q))) fail(`${q} 큐가 없다 (${qdir(q)}).`);
    if (sub == null) return console.log(envText(q) || `${q} 환경 메모가 없다 (${envPath(q)}).`);
    if (sub !== "add") fail(`모르는 하위 명령: ${sub}. q env <큐> add "<한 줄>"`);
    noReviewer("환경 메모를 남기지 않는다");
    const text = rest.join(" ").trim() || stdinText().trim();
    if (!text) fail("남길 한 줄을 준다.");
    if (text.includes("\n")) fail("한 줄만 준다. 사실 하나가 한 줄이다.");
    const bad = secretIn(text);
    if (bad) fail(`비밀처럼 보이는 값(${bad})이 있어 남기지 않았다. 값 대신 그 값이 든 파일 경로를 적는다.`);
    const card = process.env.Q_ITEM ? `${process.env.Q_QUEUE || q}/${process.env.Q_ITEM} · ` : "";
    const head = fs.existsSync(envPath(q)) ? "" : `# ${q} 환경 메모\n\n카드 사이에 남기는 환경 사실이다. 값(비밀번호·토큰)은 쓰지 않고 파일 경로만 쓴다. \`q env ${q} add "<한 줄>"\` 로 덧붙인다.\n\n`;
    fs.appendFileSync(envPath(q), `${head}- ${stamp().slice(0, 10)} · ${card}${text}\n`);
    console.log(`${q} 환경 메모에 남겼다: ${envPath(q)}`);
  },
  // 줄기 카드(기준 브랜치 batch/·stem/)에서 올린 제안은 그 가지와 줄기를 물려받아 줄기 식구가 된다.
  //   본문에 기준 브랜치가 있거나, 본문 리포가 그 카드 리포 밖이면(그 리포에는 가지가 없다) 물려받지 않는다.
  propose(args) {
    noReviewer("제안을 올리지 않는다");
    const f = flags(args, { queue: String, title: String });
    const body = stdinText().trim();
    const q = f.queue ?? process.env.Q_QUEUE ?? repoQueue() ?? fail("--queue 를 준다.");
    if (!f.title) fail("--title 을 준다.");
    if (!body) fail("제안 내용을 표준 입력으로 준다: 문제, 근거, 필요한 결정, 리포.");
    // 주인이 「진행」을 고르면 이 본문이 그대로 스펙이 된다. 완료 조건이 없으면 일꾼이 「완료 조건이 없다」고 다시 묻는다.
    const missing = !/^## 완료 조건[ \t]*$/m.test(body) ? "「## 완료 조건」 절" : !/^\s*- \[ \]/m.test(body) ? "「- [ ]」 줄" : null;
    if (missing) fail(`제안 본문에 ${missing}이 없다. 완료 조건을 넣어 다시 올린다. 없으면 주인이 「진행」을 골라도 일꾼이 「완료 조건이 없다」고 다시 묻는다. 카드를 만들지 않았다.`);
    ensure(q);
    const id = nextId(q);
    const file = path.join(sdir(q, "inbox"), `${id}-${slug(f.title)}.md`);
    const from = process.env.Q_ITEM ? `\n\n찾은 곳: ${q}/${process.env.Q_ITEM}${stemLinesOf(q, process.env.Q_ITEM, body)}` : "";
    const ask = `### 진행\n이 제안을 진행할까? 진행하면 이 파일을 스펙으로 삼아 일한다.\n- A: 진행한다 · 선행이 있으면 끝날 때까지 할 일에서 기다린다\n- B: 하지 않는다 · 끝으로 보낸다 (끝)`;
    fs.writeFileSync(file, `# ${f.title}\n\n## 질문 · ${stamp()}\n\n${ask}\n\n## 제안${from}\n\n${body}\n`);
    logEvent({ q, id, kind: "propose", to: "inbox", n: 1, text: f.title });
    console.log(`${q}/${id} 제안을 나에게 올렸다: ${file}`);
  },
  pr(args) {
    const f = flags(args, { json: Boolean, run: Boolean, method: String, head: String, ack: String });
    if (f.run) { ownerOnly("PR 을 올리지 않는다"); noWorker("PR 을 올리거나 머지하지 않는다"); }
    const it = find(f._[0], ["inbox", "done"]);
    let out;
    try {
      // 틀린 --method 는 PR 을 읽기 전에 멈춘다. 보기에서도 같다.
      const method = "method" in f ? methodFlag(f.method) : null;
      out = f.run ? prRun(it, method, f.head ?? null, f.ack?.trim() || null) : prState(it, method);
    }
    catch (e) {
      // 판정 게이트 거절은 주의 줄까지 보인다(full). 나머지는 첫 줄이다.
      const msg = e.full ? e.message : why(e);
      if (f.json) { console.log(JSON.stringify({ ok: false, error: msg })); process.exit(1); }
      fail(msg);
    }
    if (f.json) return console.log(JSON.stringify(out));
    const did = { ready: "PR 올림", commit_push_pr: "PR 올림", push_pr: "PR 올림", merge: "머지함", finish: "끝으로 보냄" }[out.action];
    const note = decisionNote(out.decisions);
    if (f.run) return console.log(`${it.queue}/${it.id} ${did}${out.method ? ` (${out.method})` : ""}: ${out.url}${note ? `\n${note}` : ""}`);
    const base = out.pr?.base ? `\nPR base: ${out.pr.base}${out.base_error ? ` · 스펙의 기준 브랜치 ${out.base_expected} 와 다르다` : ""}` : "";
    console.log(`${out.label}${out.hint ? ` · ${out.hint}` : ""}${"method_from" in out ? `\n${methodText(out)}` : ""}${out.pr?.url ? `\n${out.pr.url}` : ""}${base}`);
  },
// q land <큐> <가지> [--to <행선지> [--new]]   그 가지를 기준 브랜치로 한 카드가 모두 끝이면 가지 → 행선지 PR 을 연다. 머지는 하지 않는다.
  //   행선지가 없으면 리포 기본 브랜치다. 원격에 없는 행선지는 --new 일 때만 기본 브랜치에서 만든다.
  //   남은 카드가 있으면 번호를 보이고 멈춘다. 머지와 배포는 주인이 한다.
  // q land <큐> <가지> --dests --json   관제판 행선지 고르기에 보일 가지(기본 브랜치와 release·staging·develop 가지).
  // q land <큐> <가지> --merge <PR URL> --head <커밋>   주인이 통합 시험 뒤 승인한 줄기 PR 을 그 head 로만 스쿼시 머지한다.
  land(args) {
    ownerOnly("PR 을 열지 않는다");
    noWorker("줄기 PR 을 열거나 머지하지 않는다");
    const f = flags(args, { merge: Array, head: Array, to: String, new: Boolean, dests: Boolean, json: Boolean, drop: String });
    const [q, branch] = f._;
    if (!q || !branch) fail("큐와 가지를 준다. 예: q land myrepo release/agent-backend");
    if ("drop" in f) {
      const reason = String(f.drop ?? "").trim();
      if (!reason) fail("--drop 뒤에 까닭을 준다. 예: q land skills stem/handover-guide --drop \"리포를 보관했다\"");
      const r = landDrop(q, branch, reason);
      if (r.error) fail(r.error);
      if (r.left) fail(`${branch} 를 기준으로 한 카드 ${r.left.length}장이 아직 끝이 아니다: ${r.left.join(", ")}. 빼지 않았다.`);
      return console.log(`${q} ${branch} 줄기를 뺐다 (카드 ${r.ids.join(", ")}) · 까닭: ${reason}\n원격 가지와 카드는 그대로다. 같은 줄기 카드가 새로 끝나면 다시 보인다.`);
    }
    if (f.merge) {
      // 리포가 여럿인 줄기는 --merge <PR> --head <커밋> 쌍을 PR 마다 준다. 열어 둔 줄기 PR 이 여럿이면 모두 주어야 머지한다.
      const urls = f.merge, heads = f.head ?? [];
      if (urls.length > 1 && heads.length !== urls.length) fail(`--merge ${urls.length}개마다 --head 를 하나씩 준다. 머지하지 않았다.`);
      const rec = readJson(landPath(q), {})[branch], want = landUrls(rec);
      const missing = want.length > 1 ? want.filter((u) => !urls.includes(u)) : [];
      if (missing.length) fail(`${branch} 줄기 PR 은 ${want.length}개다. 빠진 PR: ${missing.join(", ")}. 모두 --merge <PR> --head <커밋> 으로 준다. 머지하지 않았다.`);
      let lines;
      try { lines = landMergeAll(branch, urls.map((u, k) => [u, heads[k]])); } catch (e) { fail(e.message); }
      return console.log(lines.join("\n"));
    }
    if (f.dests) {
      const d = landDests(q, branch);
      if (f.json) { console.log(JSON.stringify(d.error ? { ok: false, error: d.error } : d)); if (d.error) process.exit(1); return; }
      if (d.error) fail(d.error);
      return console.log([`${d.default} (기본 · 배포)`, ...d.branches].join("\n"));
    }
    if ("to" in f && !String(f.to ?? "").trim()) fail("--to 에 행선지 가지 이름을 준다.");
    if (f.new && !f.to) fail("--new 는 --to <새 가지> 와 같이 준다.");
    const r = landOpen(q, branch, { to: f.to?.trim() || null, create: Boolean(f.new) });
    if (r.error) fail(r.error);
    if (r.left) fail(`${branch} 를 기준으로 한 카드 ${r.left.length}장이 아직 끝이 아니다: ${r.left.join(", ")}. PR 을 열지 않았다.`);
    if (r.already) return console.log(`${q} ${branch} → ${r.to ?? "기본 브랜치"} PR 은 이미 열었다: ${r.urls.join(" ")}${r.refreshed ? `\n새 결과로 ${r.refreshed} 목록을 다시 썼다` : ""}`);
    if (r.urls.length > 1) return console.log(`${r.made ? `행선지 ${r.to} 를 만들었다\n` : ""}${q} ${branch} → ${r.to} PR ${r.urls.length}개를 열었다: ${r.urls.join(" ")}\n${r.prs.map((p) => `- ${p.repo}: ${p.url}`).join("\n")}\n머지는 하지 않았다. 주인이 통합 시험을 한 뒤 q land ${q} ${branch} ${r.urls.map((u) => `--merge ${u} --head <커밋>`).join(" ")} 으로 모두 함께 스쿼시 머지한다.`);
    console.log(`${r.made ? `행선지 ${r.to} 를 ${r.def} 에서 만들었다\n` : ""}${q} ${branch} → ${r.to} PR 을 열었다: ${r.url}\n머지는 하지 않았다. 주인이 통합 시험을 한 뒤 q land ${q} ${branch} --merge ${r.url} --head <커밋> 으로 스쿼시 머지한다.`);
  },
  "chief-dm"(args) {
    const r = chiefDm(args.join(" ").trim() || fail("할 말이 없다."));
    process.stdout.write(r.out); process.stderr.write(r.err);
    process.exit(r.code ?? 1);
  },
  tick(args) {
    const f = flags(args, { json: Boolean });
    ACTOR = "runner";
    const p = pull();
    chiefFlush();
    const out = queues().map(tickQueue);
    if (f.json) return console.log(JSON.stringify(out));
    // 타이머가 이 줄들을 .tick.log 에 남긴다. 언제 돈 틱인지 알게 줄마다 시각을 앞에 둔다.
    const at = isoStamp();
    if (p) console.log(`${at} ${JSON.stringify({ pull: p })}`);
    for (const r of out) console.log(`${at} ${JSON.stringify(r)}`);
  },
  log(args) {
    const it = find(args[0]);
    const cur = workerOf(it.queue, it.id);
    const rec = readJson(recPath(it.queue, it.id), {});
    console.log(`파일: ${it.file}\n세션: ${rec.session ?? "(아직 없음)"}  · 대화 열기: cd ~ && pi --session-id ${rec.session ?? sessionId(it.queue, it.id)}`);
    // 도는 일꾼이 없으면 카드의 마지막 일꾼 터미널(답하는 실행 포함)을 보인다. 꺼진 일꾼의 마지막 화면이다.
    const t = rec.terminal ?? cur?.terminal;
    if (t) { try { process.stdout.write(term(["read", t])); } catch {} }
  },
  path(args) { console.log(find(args[0]).file); },
  // q events --path   전이 로그 파일 자리. q2d 가 이 자리를 따라 읽는다.
  events(args) {
    if (!args.includes("--path")) fail("q events --path 로 전이 로그 자리를 묻는다.");
    console.log(eventsPath());
  },
  // q stats [--since YYYY-MM-DD] [--queue <큐>] [--json]   하네스 지표. 기록을 읽기만 한다(stats.mjs).
  stats(args) {
    try { console.log(qstats.main(args, { home: HOME(), sessions: SESSIONS() })); }
    catch (e) { fail(e.message); }
  },
  help() {
    console.log([
      "q — 리포마다 스펙 큐 (~/.queue/<리포>/{todo,inbox,done})",
      "  q [ls] [--json] [--all]        큐와 항목을 보인다",
      "  q brief [--json] [--focus 리포,리포]  이 기기와 connected 기기의 카드에서 지금 볼 것 3개, 머지만 남은 PR 카드 수(merge_ready, 첫 줄 「· 머지 N」), 일꾼 차례 수, 판정 중 수(judging: 검토·러너·chief 봇이 판정하는 결과, 「판정 중 N개」 줄. 10분 넘게 판정이 없으면 자리 4 「chief 판정 없음 10분」), 나머지 수, 자동으로 한 일(다섯 줄까지, 나머지는 「외 N개」)",
      "  q watch [--every 초] [--width 칸]  관제판. 터미널이면 q2 앱을 띄운다. --v1 이면 1판 화면: 창 전체 한 줄 목록(점 색: 빨강 오류·노랑 내 차례·청록 머지(머지만 남은 PR 카드)·초록 일꾼·회색 기다림(머지 예약 카드와 판정 중 카드도, 판정 중 줄 꼬리는 「검토 중 N분」·「chief 판정 중 N분」, 첫 화면 「▶ 판정 중 · chief」)·끝, 고른 줄은 반전이고 Q_WATCH_SELECT=254 처럼 바꾼다, 끝 줄은 d 를 누를 때만, 맨 아래 「⟳ 자동으로 한 일 N」 줄은 Enter 면 자동 목록·그 안 Enter 로 그 카드)과 Enter 로 여는 모달(고른 카드·대화·입력줄 ❯): j/k·gg·G 고르기, Space 큐·줄기 묶음 접기·펴기(카드는 큐마다 「▾ <큐> · M장 · 내 차례 N · 머지 N · 하는 중 K」 아래 번호순, 줄기 묶음은 같은 「줄기: <토픽>」 줄이나 선행·찾은 곳으로 이어진 카드, 머리줄 「▾ <토픽> · N장 · 정할 것 n · 하는 중 k」, 카드 줄 번호 뒤 「하는 중 N분」·「NNN 기다림」·「CI N분」(PR 검사가 도는 결과 카드는 회색 기다림이고 큐 머리줄에 「CI N」), 결과 카드를 e 로 펼치면 머리 아래 점검·판정 칸(판 폭을 따르고 54칸까지)), d 끝 카드 보이기·숨기기, Enter·z 모달 열기(Esc 닫기, 카드는 첫 화면: 제목·결과 세 줄 요약·할 일 하나·CI·검토 한 줄), e 본문·대화 펼치기·접기(처음은 접힘), a 답(줄기 머리줄이면 받는 카드 하나에, 말 앞 「150:」으로 바꾼다), A/B 질문 선택지를 입력줄에 채우고 Enter 로 보내기, o 끝으로(y/N), v PR 카드 고르기·풀기(줄에 「✓」), r 고른 카드(없으면 지금 카드) 머지 예약(「머지 예약? y/N · N장 · 번호」, 예약한 카드 줄에 「예약」), c chief 와 대화(bot dm, 판정은 c 없이 러너·chief 봇이 한다), Ctrl+R 다시 보내기, Ctrl+K 명령판, : 명령줄(:ok·:say·:chief·:open), ? 키 목록, Ctrl+C 끝",
      "  q watch --once|--json|--frames N  글 관제판: 머리 줄·지금 볼 것(일꾼 차례 수)·일꾼·큐 묶음(--json 은 queues·groups·topic)·꺼진 일꾼·곧 할 것. 키를 받지 않고 읽기만. 이 기기 카드는 바뀌면 바로, 다른 기기는 60초마다",
      "  q chief-dm \"<말>\"               이 기기의 chief 봇에 주인 이름으로 귓속말한다. 봇이 없으면 만든다. 관제판 c 와 러너가 쓴다",
      "  q check <큐/번호> <확인함|미검증|어긋남> \"메모\" [--ack \"주의마다 한 일\"]  결과 확인 기록. 판정한 이(Q_FROM, chief 봇이면 chief)를 by 에 남긴다. 머지는 확인한 PR head 만 한다",
      "      최신 결과의 검토 판정이 주의 N·다시 맡길 것·검토 못 함이면 확인함과 pr --run 머지를 거절하고 주의 줄을 보인다. --ack 를 적어야 지나간다",
      "  q reserve <큐/번호>[@head]... [--ack \"주의마다 한 일\"]  PR 이 있는 나에게 결과 카드의 머지를 예약한다. 지금 PR head 의 승인이고 q check 확인함과 같은 관문이다. CI 는 도는 중이어도 된다",
      "      q reserve --cancel <큐/번호>... 는 예약을 푼다. q reserve 만 주면 예약한 카드를 보인다. 러너가 예약한 차례대로 머지한다(q tick 머지 예약)",
      "  q add [--queue Q] [--title T] < spec.md   할 일에 넣는다. 큐는 지금 리포 이름이 기본이다. 「줄기: <토픽>」 줄이 있으면 「기준 브랜치: stem/<토픽>」 줄을 카드에 써 넣고, 같은 토픽 카드는 관제판에서 한 묶음이다",
      "  q ok <큐/번호> [\"메모\"]         나에게 → 끝. 메모를 주면 「## 답」으로 남긴다. 결과의 「결정:」 줄은 ~/context/decisions/ 에 남긴다",
      "  q say <큐/번호> \"말\" [--force]   일꾼에게 말한다. 같은 대화가 바로 잇는다. 일하는 중이면 끝난 뒤 읽는다. 선행이 끝에 없으면 할 일로 가서 기다린다",
      "      답 블록에 보낸 이(Q_FROM=owner|chief|runner, 없으면 unknown)를 단다. chief 는 일꾼이 아직 읽지 않은 주인 답이 있으면 --force 없이 못 보낸다",
      "  q answer <큐/번호> \"답\"          say 와 같다",
      "  q chat <큐/번호> [--json]       카드의 대화: 결과·질문·답과 일꾼 세션을 시간 순서로",
      "  q log <큐/번호>                 파일·세션·일꾼 화면",
      "  q pr <큐/번호> [--run] [--method merge|squash] [--json]  결과의 PR 상태·할 일·머지 방식. --run 이면 한다: PR 올리기 → 머지(끝으로)",
      "      --ack \"<글>\": 검토 주의가 모두 [통합](배포 뒤 확인)이면 넘기고 그 head 에 확인함을 남긴 뒤 머지한다. 관제판 m 이 쓴다",
      "      머지 방식: --method > 결과의 「머지: merge|squash」 줄 > 리포 기본(스쿼시 먼저). 값이 틀리면 머지하지 않는다",
      "  q stats [--since YYYY-MM-DD] [--queue 큐] [--json]  하네스 지표(읽기만): 큐별 첫 결과 그대로·재작업 원인·주인 개입·질문→답 대기·완료 조건 증거·첫 결과까지·일꾼 토큰·첫 검토 판정. 셈은 analysis/2026-12-16-jcode-benchmark/measure.py 와 같다. 이 기기 Q_HOME 만 본다",
      "  q path <큐/번호>                파일 경로",
      "  q events --path                 전이 로그 파일 경로",
      "  q env <큐> [add \"한 줄\"]         큐 환경 메모(~/.queue/<큐>/ENV.md). 일꾼 시작 글에 붙는다. add 는 날짜·카드 번호를 붙이고 비밀처럼 보이는 줄은 거절한다",
      "  q land <큐> <가지> [--to <행선지> [--new]]  그 가지를 「기준 브랜치:」로 한 카드가 모두 끝이면 가지 → 행선지 PR 을 연다. 머지는 하지 않는다. 행선지가 없으면 기본 브랜치(배포)다. 원격에 없는 행선지는 --new 일 때만 기본 브랜치에서 만든다",
      "  q land <큐> <가지> --drop \"<까닭>\"  카드가 모두 끝난 줄기를 내보내지 않고 brief·ls·관제판에서 뺀다. 원격 가지·카드는 그대로 두고 .run/land-dropped.json 에 까닭·Q_FROM 을 남긴다. 남은 카드가 있으면 거절한다. 같은 줄기 카드가 새로 끝나면 다시 보인다. 관제판은 줄기 머리줄(q watch)·「운영 반영만 남음」 줄(q2)의 X 가 y/N 뒤 이 명령을 부른다. 리포가 보관됐거나 원격에 가지가 없는 줄기는 exportable:false 와 blocked 까닭으로 보이고, 지난 내보내기 실패는 stems[].failed 로 보인다(.run/stem-log.json)",
      "  q land <큐> <가지> --dests --json  관제판 x 행선지 고르기에 보일 가지: 기본 브랜치와 release/*·staging*·develop* 가지",
      "  q land <큐> <가지> --merge <PR> --head <커밋> [--merge <PR> --head <커밋>]...  주인이 통합 시험 뒤 승인한 줄기 PR 을 그 head 로만 스쿼시 머지한다. 리포가 여럿인 줄기는 리포마다 PR 이 하나이고, 모든 PR 의 head 가 맞을 때만 모두 머지한다. 관제판은 내보낼 수 있는 줄기 머리줄에서 x 로 행선지를 고르고 q land --to 를 부른다",
      "  q tick [--json]                러너 한 번. 타이머가 1분마다 부른다. 「나에게」 결과 카드 PR 의 검사도 읽어 둔다(Q_CI=0 이면 안 읽는다)",
      "      자동 후속(묻지 않음): 결과 없이 끝난 실행을 한 번 잇기, 충돌·시험 출력 누락 결과 돌려보내기,",
      "      q 체크아웃 pull --ff-only, 머지됐고 확인함인 카드 끝으로. 카드에 「## 자동」 블록을 남긴다. Q_AUTO=0 이면 하지 않는다",
      "      크루즈(검토 주의 꼬리표대로): 주의 없음·증거·CI 초록이면 확인함, [고침]만이면 일꾼에게 돌려보냄(2번까지), [결정]은 자리 1 질문,",
      "      [통합]은 줄기 가지 카드면 ack, 확인함인 줄기 가지 카드는 q pr --run 뒤 q land. [나중](되돌리기 쉬운 결정)도 같은 길로 넘기고 줄기 PR 본문·카드 「정할 것」에 모은다. main 머지·q ok·줄기 가지가 아닌 카드 머지는 하지 않는다. Q_CRUISE=0 이면 하지 않는다",
      "      머지 예약: 예약한 카드를 차례대로 본다. 승인한 head 이고 CI 초록이면 q pr --run 과 같이 머지하고 끝으로 보낸다. 큐마다 한 tick 에 하나다.",
      "      base 보다 뒤면 base 만 반영해 갱신하고(GitHub 이 만든 merge 커밋만 승인을 잇는다) 새 CI 초록 뒤 머지한다. CI 실패·충돌·일꾼 커밋은 예약을 풀고 q brief 경고 줄에 남긴다.",
      "      러너가 main 에 머지하는 것은 예약한 카드뿐이다",
      "      띄울 수 있는 할 일 카드가 3틱 넘게 안 뜨면 .auto.jsonl 과 q brief 「멈춤」 줄에 까닭을 남긴다. 「기준 브랜치:」 가지가 원격에 없으면 만들고 띄운다",
      "검토용:",
      "  q note <큐/번호> [--pick 질문=글자] < 의견.md   나에게 카드에 의견과 추천을 단다",
      "일꾼용:",
      "  q done [<큐/번호>] < 결과.md      맨 위에 「## 결과」를 붙여 나에게로 보낸다",
      "  q ask [<큐/번호>] < 질문.md       맨 위에 「## 질문」을 붙여 나에게로 보낸다",
      "  q propose --title T < 제안.md     범위 밖 문제를 질문 카드로 올린다. 본문에 「## 완료 조건」과 「- [ ]」 줄이 없으면 받지 않는다",
      `다른 기기: q --on <기기> …  (term exec 로 그 기기의 q 를 부른다)`,
    ].join("\n"));
  },
};

function workerReturn(args, head) {
  const ref = args[0] ?? (process.env.Q_QUEUE && process.env.Q_ITEM ? `${process.env.Q_QUEUE}/${process.env.Q_ITEM}` : null);
  // 답하는 실행은 나에게 카드에서 돈다. 그때는 새 블록을 맨 위에 붙이고 나에게에 둔다. 새 결과라 검토를 다시 띄운다.
  const it = find(ref, ["todo", "inbox"]);
  const body = stdinText().trim();
  if (!body) fail(`${head} 내용을 표준 입력으로 준다.`);
  prepend(it.file, head, body);
  const moved = it.state === "inbox" ? it : move(it, "inbox");
  if (it.state === "inbox") fs.rmSync(notePath(it.queue, it.id), { force: true });
  // 결과나 질문을 올리면 다음은 주인 차례다. 답으로 계획이 바뀔 수 있어, 남은 체크포인트가 다음 「계속」 말에 지난 노드를 붙이지 않게 지운다.
  fs.rmSync(ckptPath(it.queue, it.id), { force: true, recursive: true });
  // 새 결과라 검토를 다시 띄운다. 앞 결과의 판정 기록은 그 결과의 해시에 묶여 남는다.
  const rp = recPath(it.queue, it.id), rec = readJson(rp, {}), v = verdictOnly(rec.review);
  if (v) rec.review = v; else delete rec.review;
  writeJson(rp, { ...rec, stops: 0, returned: now() });
  // 쓰기를 둔 줄기 카드의 결과가 새로 오면(가정을 뒤집었다) 줄기 PR 본문과 그 PR 카드의 「가정한 것」을 다시 쓴다.
  // gh 를 읽지 못해도 결과는 그대로 둔다.
  if (head === "결과") {
    const base = baseOf(fs.readFileSync(moved.file, "utf8"));
    if (base) { try { refreshLand(it.queue, base); } catch { /* 목록만 옛 것으로 남는다 */ } }
  }
  console.log(`${it.queue}/${it.id} 를 나에게 보냈다 (${head}).`);
}

// ---------- 시작 ----------
// Q_LIB=1 로 불러오면 명령을 돌리지 않는다. 시험과 장면 그리기가 보고판과 관제판 함수를 그대로 쓴다.
export { briefOf, watchModel, tuiContext, ciSummary, blocks };
function main() {
  let argv = process.argv.slice(2);
  const on = argv.indexOf("--on");
  if (on >= 0) {
    const machine = argv[on + 1] ?? fail("--on 뒤에 기기 이름을 준다.");
    const rest = [...argv.slice(0, on), ...argv.slice(on + 2)];
    const piped = !stdinIsTTY();
    // 검토나 봇이 다른 기기의 q 를 부르면 그쪽에서도 검토나 봇이다.
    const pass = ["BOT_ID", "Q_ROLE", "Q_FROM", "Q_WORKER"].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
    const quoted = [...(pass.length ? ["env", ...pass] : []), "q", ...rest].map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`).join(" ");
    const r = spawnSync(TERM()[0], [...TERM().slice(1), "exec", "--on", machine, ...(piped ? ["-i"] : []), "--", "sh", "-lc", quoted], { stdio: [piped ? "pipe" : "ignore", "inherit", "inherit"], input: piped ? fs.readFileSync(0) : undefined });
    process.exit(r.status ?? 1);
  }
  const [name = "ls", ...rest] = argv;
  (commands[name] ?? (() => fail(`모르는 명령: ${name}. q help`)))(rest);
}
if (process.env.Q_LIB !== "1") main();
