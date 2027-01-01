// 작업 하나에 pi 하나가 붙는다. 작업 파일, pi 를 띄우고 닫는 일, 상태 읽기를 맡는다. 데스크와 pi 확장이 함께 쓴다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";

const HOME = os.homedir();
export const DIR = process.env.SIDE_HOME ?? path.join(HOME, ".local/state/side");
const CARDS = path.join(DIR, "cards"), STATUS = path.join(HOME, ".local/state/dotagents/agent-status"), SESSIONS = path.join(HOME, ".pi/agent/sessions");
const REX = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : "rex";
export const oneLine = (s) => String(s ?? "").replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/\s+/g, " ").trim();
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
export function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v), { mode: 0o600 }); fs.renameSync(t, f); }

// ---------- Rex ----------
export function rex(...args) {
  const r = spawnSync(REX, args, { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64e6 });
  if (r.error || r.status) throw new Error(oneLine(r.stderr || r.error?.message) || `rex ${args[0]} 실패`);
  try { return JSON.parse(r.stdout); } catch { return {}; }
}
export const call = (session, method, params = {}) => rex("api", "call", "-s", session, method, JSON.stringify(params));
export const placesOf = (view) => new Map((view.windows ?? []).flatMap((w) => (w.layers ?? []).flatMap((l) => (l.blocks ?? []).map((b) => [b.block_id, w.window_id]))));
// 이 칸이 놓인 Rex 세션. 창에 놓이지 않은 칸은 찾지 못한다.
export function rexSessionOf(block) {
  for (const s of rex("ls", "--json").sessions ?? []) if (placesOf(call(s.session_id, "session.view")).has(block)) return s.session_id;
  throw new Error("이 칸이 든 Rex 세션을 찾지 못했다");
}

// ---------- 프로젝트 ----------
// 워크트리와 하위 폴더는 같은 프로젝트다. 리포 밖이면 폴더가 곧 프로젝트다.
export function projectOf(dir) {
  const git = (...a) => { try { return execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!common) { const d = fs.realpathSync(dir); return { key: d, name: d === HOME ? "홈" : path.basename(d) }; }
  return { key: common, name: path.basename(path.basename(common) === ".git" ? path.dirname(common) : common, ".git") };
}

// ---------- 작업 파일 ----------
const fileOf = (id) => path.join(CARDS, `${id}.json`);
export const load = (id) => (/^[\w-]+$/.test(id) ? readJson(fileOf(id)) : null);
export function save(card) { writeJson(fileOf(card.id), card); return card; }
export function list(project = null) {
  let names = [];
  try { names = fs.readdirSync(CARDS).filter((f) => f.endsWith(".json")); } catch {}
  return names.map((f) => readJson(path.join(CARDS, f))).filter((c) => c?.id && (!project || c.project === project)).sort((a, b) => a.created - b.created);
}

// ---------- pi ----------
const RULE = "너는 다른 대화에서 맡긴 작업 하나를 하는 pi 다. 사용자는 이 대화를 오른쪽 데스크에서 열어 직접 말한다. "
  + "리포 파일을 고치면 worktree 스킬로 네 워크트리를 만들어 거기서 한다. 커밋과 draft PR 까지 하고 머지와 배포는 하지 않는다. "
  + "마지막 답은 첫 줄에 결과를 한 문장으로 쓴다. 그 줄이 데스크에 보인다. PR 이 있으면 주소를 적는다. 정해 줄 것이 있으면 ask_user 로 묻는다.";
// 처음 띄울 때만 모델을 준다. 대화가 있으면 pi 가 거기 적힌 모델과 강도를 잇는다. 그때 또 주면 사용자가 /model 로 바꾼 것을 덮는다.
const modelArgs = (card) => (card.model && !sessionFile(card.session) ? ["--model", card.model, ...(card.thinking ? ["--thinking", card.thinking] : [])] : []);
// 뒤에서 pi 를 띄운다. 창에서 바로 떼어 내 탭이 늘지 않게 한다.
export function launch(card, rexSession, text = null) {
  const block = rex("run", "-s", rexSession, "--focus=false", "--interactive", "--label", card.title.slice(0, 60), "--env", `SIDE_CARD=${card.id}`, "-c", card.cwd, "--json", "--",
    "pi", "--session-id", card.session, "--name", card.title, "--append-system-prompt", RULE, ...modelArgs(card), ...(text ? [text] : [])).block_ids[0];
  try { call(rexSession, "session.detach_block", { block_id: block }); } catch {}
  return save({ ...card, block, rex: rexSession, launched: Date.now(), prompted: Boolean(text), done: null, heard: text ?? card.heard });
}
// chief 는 이 작업을 맡긴 메인 대화의 pi 세션 id 다. 데스크에서 직접 맡긴 작업에는 없다. 저장된 파일이 쓰는 이름이라 그대로 둔다.
// work 는 일의 성격, model 과 thinking 은 그에 맞춰 고른 값이다. 없으면 pi 기본 모델로 뜬다.
export function start({ title, prompt, cwd, chief = null, work, model, thinking }, rexSession) {
  const dir = fs.realpathSync(cwd), name = oneLine(title).slice(0, 80);
  if (!name || !String(prompt).trim()) throw new Error("제목과 맡길 말이 있어야 한다");
  // 맡길 말이 - 나 @ 로 시작하면 pi 가 옵션이나 파일로 읽는다. 제목을 앞에 둔다.
  return launch({ id: crypto.randomUUID().slice(0, 8), session: crypto.randomUUID(), title: name, prompt: String(prompt), cwd: dir, project: projectOf(dir).key, chief, work, model, thinking, created: Date.now() }, rexSession, `[${name}]\n\n${prompt}`);
}
export const statusOf = (card) => { const s = card.block ? readJson(path.join(STATUS, `${card.block.replaceAll("/", "_")}.json`)) : null; return s && alive(s.pid) ? s : null; };
const BOOT_MS = 30000;
// 턴은 끝났지만 백그라운드 명령이 남았다. 명령이 끝나면 pi 가 이어서 답한다. 옛 pi 의 상태 파일에는 jobs 가 없다.
const waiting = (s) => s?.status === "idle" && s.jobs?.length > 0;
// working 하는 중(백그라운드 명령을 기다리는 중도), ask 묻는 중, error, idle 답을 마침, off 꺼짐, done 정리함
export function stateOf(card, s = statusOf(card), now = Date.now()) {
  if (card.done) return "done";
  const booting = now - card.launched < BOOT_MS;
  if (!s) return booting ? "working" : "off";
  if (s.status === "blocked") return "ask";
  if (waiting(s)) return "working";
  if (s.status === "idle" && !s.turn && card.prompted && booting) return "working";
  return s.status;
}
export function finish(card) { if (!["off", "done"].includes(stateOf(card))) try { rex("block", "close", "-s", card.rex, card.block); } catch {} return save({ ...card, done: Date.now() }); }
// 보여 줄 수 있는 작업으로 만든다. 꺼진 작업은 같은 대화를 이어서 띄운다. 켜지는 중이면 그대로 둔다. 한 대화에 pi 가 둘 붙으면 대화가 갈라진다.
export function ready(card, session, { status = statusOf(card), go = launch, end = finish } = {}) {
  const state = stateOf(card, status), away = status && card.rex !== session;
  // Rex 는 다른 세션의 칸을 옮겨 오지 못한다. 쉬는 pi 면 닫고 여기서 같은 대화를 잇는다.
  if (away && state !== "idle") throw new Error("Running in another Rex session. Close it with x, then reopen it from DONE");
  if (away) return go(end(card), session);
  return ["off", "done"].includes(state) ? go(card, session) : card;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 켜져 있으면 그 pi 의 입력칸에 넣고, 꺼져 있으면 이 말로 이어서 띄운다.
// 질문 창이 떠 있으면 Enter 가 커서가 놓인 선택지를 확정한다. 답은 사용자가 고른다.
export function refuse(status) { if (status?.status === "blocked") throw new Error("이 작업은 사용자에게 묻는 중이다. 답은 사용자가 데스크에서 작업을 열어 고른다. 말을 전하지 않았다"); }
export async function say(card, text, rexSession) {
  refuse(statusOf(card));
  if (stateOf(card) === "working" && !statusOf(card)) throw new Error("이 작업의 pi 가 켜지는 중이다. 30초 뒤에 다시 말한다");
  if (!statusOf(card)) return launch(card, rexSession, `${text.startsWith("-") || text.startsWith("@") ? "\n" : ""}${text}`);
  rex("send", "-s", card.rex, "-b", card.block, `\x1b[200~${text.replaceAll("\x1b", "")}\x1b[201~`);
  await sleep(400);
  refuse(statusOf(card));
  rex("send-key", "-s", card.rex, "-b", card.block, "enter");
  return save({ ...card, done: null, heard: text });
}

// ---------- 대화 기록 ----------
const files = new Map();
export function sessionFile(id, root = SESSIONS) {
  const hit = files.get(id);
  if (hit && fs.existsSync(hit)) return hit;
  try { for (const d of fs.readdirSync(root)) { let f; try { f = fs.readdirSync(path.join(root, d)).find((x) => x.endsWith(`_${id}.jsonl`)); } catch { continue; } if (f) { files.set(id, path.join(root, d, f)); return files.get(id); } } } catch {}
  return null;
}
const short = (p) => String(p ?? "").replace(HOME, "~").split("/").slice(-2).join("/");
export function stepOf(name, a = {}) {
  if (name === "read") return `reading ${short(a.path)}`;
  if (name === "edit" || name === "write") return `editing ${short(a.path)}`;
  if (name === "bash" || name === "bg_run") {
    const line = String(a.command ?? "").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
    return `$ ${oneLine(line.replace(/^cd\s+("[^"]*"|\S+)\s*(&&|;)\s*/, ""))}`;
  }
  return oneLine(`${name} ${a.title ?? a.query ?? a.url ?? a.description ?? ""}`);
}
// 마지막으로 시킨 말 뒤에 한 일에서 뽑는다. now 지금 하는 일, said 마지막 답 전문, pr 마지막 PR 주소, asked 마지막으로 시킨 말, last 마지막 답의 id.
const textOf = (m) => (typeof m.content === "string" ? m.content : m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"));
export function digest(entries) {
  const from = entries.findLastIndex((e) => e.type === "message" && e.message.role === "user"), open = new Map();
  let said = "", step = "", pr = null, last = null;
  entries.forEach((e, i) => {
    const m = e.type === "message" ? e.message : null;
    if (m?.role === "toolResult") open.delete(m.toolCallId);
    if (m?.role !== "assistant") return;
    last = e.id ?? null;
    for (const c of m.content) {
      if (c.type === "text" && c.text.trim()) { pr = c.text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)?.at(-1) ?? pr; if (i > from) said = c.text.trim(); }
      if (c.type === "toolCall" && i > from) { step = stepOf(c.name, c.arguments); open.set(c.id, step); }
    }
  });
  return { now: [...open.values()].at(-1) ?? (step || "thinking"), said, pr, asked: from < 0 ? "" : textOf(entries[from].message), last };
}
const seen = new Map();
export function talkOf(card, root) {
  const f = sessionFile(card.session, root);
  if (!f) return { now: "opening", said: "", pr: null, asked: "", last: null };
  const size = fs.statSync(f).size, hit = seen.get(f);
  if (hit?.size === size) return hit.data;
  const data = digest(fs.readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }));
  seen.set(f, { size, data });
  return data;
}
// 데스크와 메인 대화에 보이는 작업. 큰 기록을 매번 읽지 않게 정리한 작업은 기록을 읽지 않는다.
export function viewOf(card) {
  const status = card.done ? null : statusOf(card), state = stateOf(card, status), talk = card.done ? { now: "", said: "", pr: card.pr ?? null } : talkOf(card);
  return { ...card, state, at: card.done ?? (Date.parse(status?.at) || card.launched), message: status?.message ?? "", aborted: status?.aborted ?? false, ...talk, ...(waiting(status) && { now: `waiting on ${status.jobs.length} job${status.jobs.length > 1 ? "s" : ""} · ${oneLine(status.jobs[0])}` }) };
}

// ---------- 메인 대화에 알리기 ----------
// 메인 대화에서 맡긴 작업이 답을 마치거나 멈추면 한 번 알린다. 묻는 작업은 사용자가 답하고, 사용자가 이어 말했거나 Esc 로 멈춘 작업은 사용자가 보고 있으므로 뺀다.
// 알린 답은 파일에 적는다. 메인 대화를 껐다 켜도 두 번 알리지 않고, 꺼진 사이에 답을 마친 작업은 켤 때 알린다.
const squash = (s) => String(s ?? "").replace(/\s+/g, "");
export class Watch {
  constructor(chief, { view = viewOf, all = list, dir = path.join(DIR, "told") } = {}) { Object.assign(this, { chief, view, all, dir, seen: new Map(), sent: new Map() }); }
  poll() {
    const out = [];
    for (const card of this.all()) {
      if (card.chief !== this.chief || card.done) continue;
      const v = this.view(card), key = ["idle", "error", "off"].includes(v.state) ? `${v.state}:${v.last}` : null, before = this.seen.get(card.id), file = path.join(this.dir, `${card.id}.json`);
      this.seen.set(card.id, key);
      // 두 번 이어서 같을 때만 믿는다. 다시 시도하는 오류나 닫히는 중인 pi 를 끝난 것으로 읽지 않는다.
      if (!key || key !== before || this.sent.get(card.id) === String(v.last) || readJson(file)?.last === String(v.last)) continue;
      this.sent.set(card.id, String(v.last));
      if (!v.aborted && (!v.asked || squash(v.asked) === squash(v.heard))) out.push(v);
      else this.told([v]);
    }
    return out;
  }
  told(views) { for (const v of views) writeJson(path.join(this.dir, `${v.id}.json`), { last: String(v.last) }); }
}
// 보낸 소식이 메인 대화에 들어갔는지 끝까지 본다. 메인 대화가 일하는 중에 보낸 소식은 대기열에 있다가 Esc 나 대기열 비우기로 사라질 수 있다.
export class News {
  constructor(watch, { send, has }) { Object.assign(this, { watch, send, has, flying: [] }); }
  settle() { const [got, left] = [true, false].map((x) => this.flying.filter((v) => this.has(v) === x)); this.watch.told(got); this.flying = left; }
  tick({ idle, aborted }) {
    this.settle();
    // 사용자가 Esc 로 멈춘 메인 대화는 다시 깨우지 않는다. 대화에만 남긴다.
    if (idle && this.flying.length) this.send(this.flying, !aborted);
    const news = this.watch.poll();
    if (news.length) { this.flying.push(...news); this.send(news, true); }
  }
}
// 메인 대화에서 맡긴 작업이 묻는 말. 묻는 작업이 없으면 null 이다. 먼저 맡긴 작업이 앞에 온다.
const cut = (s, n) => { const t = [...oneLine(s)]; return t.length > n ? `${t.slice(0, n - 1).join("")}…` : t.join(""); };
export function askingOf(chief, { all = list, status = statusOf } = {}) {
  const asks = all().filter((c) => c.chief === chief && !c.done).flatMap((c) => { const s = status(c); return stateOf(c, s) === "ask" ? [`${cut(c.title, 80)} · ${cut(s.message, 120)}`] : []; });
  return asks.length ? asks[0] + (asks.length > 1 ? ` 외 ${asks.length - 1}개` : "") : null;
}
// 메인 대화에서 맡긴 작업 가운데 하는 중인 것의 제목. 먼저 맡긴 작업이 앞에 온다.
export const workingOf = (chief, { all = list, status = statusOf } = {}) => all().filter((c) => c.chief === chief && !c.done && stateOf(c, status(c)) === "working").map((c) => cut(c.title, 80));
// 맡긴 작업이 일하거나 묻거나, 메인 대화에 아직 전하지 않은 소식이 있다. doze 확장이 메인 대화를 재워도 되는지 볼 때 쓴다.
export const unsettled = (chief, { all = list, view = viewOf, dir = path.join(DIR, "told") } = {}) => all().some((c) => {
  if (c.chief !== chief || c.done) return false;
  const v = view(c);
  return ["working", "ask"].includes(v.state) || readJson(path.join(dir, `${c.id}.json`))?.last !== String(v.last);
});
// 묻는 작업이 있으면 메인 대화의 상태를 question 으로 둔다. 바뀔 때만 띄우고 걷는다. 메인 대화를 깨우지 않는다.
// open(글, 뜬 뒤 부를 것) 은 걷는 함수를 준다. 글이 바뀌면 새것이 뜬 뒤에 옛것을 걷는다. 먼저 걷으면 그 틈에 done 이 나가 본 질문이 새 질문으로 다시 뜬다.
export class AskStatus {
  constructor({ read, open, changed }) { Object.assign(this, { read, open, changed, text: null, close: null }); }
  // dialog 는 메인 대화 자신의 창이 떠 있다는 뜻이다. 나중에 띄운 것이 이기므로 그 창이 닫힐 때까지 띄우지 않는다.
  sync({ idle, dialog = false }) {
    const text = idle ? this.read() : null;
    if (text === this.text || (text && dialog)) return;
    const old = this.close, first = this.text === null;
    this.text = text;
    if (!text) { this.close = null; old(); this.changed(false); return; }
    if (first) this.changed(true);
    const close = this.open(text, () => old?.());
    this.close = () => { old?.(); close(); };
  }
  stop() { this.sync({ idle: false }); }
}
const LONG = 6000, WORD = { idle: "답을 마쳤다", error: "오류로 멈췄다", off: "pi 가 꺼졌다" };
export const headline = (v) => `${v.title} · ${WORD[v.state]}`;
export const notice = (views) => `맡긴 작업의 소식이다.\n\n${views.map((v) => `## ${v.id} · ${headline(v)}\n${[v.state === "error" ? v.message : "", v.said.length > LONG ? `${v.said.slice(0, LONG)}\n(뒤는 task 의 read 로 본다)` : v.said].filter(Boolean).join("\n\n") || "(답 없음)"}`).join("\n\n")}`;

// ---------- 오른쪽 자리 ----------
// 데스크 칸 하나와 작업의 pi 칸이 메인 대화 오른쪽 자리를 번갈아 쓴다. 안 보이는 쪽은 창에서 떼어 두고 계속 돌린다.
export class Stage {
  constructor({ owner, self, session, api = call }) { Object.assign(this, { owner, self, session, api, showing: null }); }
  places() { return placesOf(this.api(this.session, "session.view")); }
  ratio(right, chief) { try { this.api(this.session, "session.resize_pane", { direction: "horizontal", before_block_id: this.owner, after_block_id: right, ratio: chief }); } catch {} }
  put(block, anchor) { this.api(this.session, "session.move_block", { block_id: block, anchor_block_id: anchor, direction: "horizontal", side: "after", ratio: 0.5 }); }
  hide(block) { try { this.api(this.session, "session.detach_block", { block_id: block }); } catch {} }
  focus(block) { this.api(this.session, "session.focus_block", { block_id: block }); }
  show(block, share) {
    const at = this.places();
    if (!at.has(this.self)) return;
    this.put(block, this.self); this.hide(this.self); this.ratio(block, 1 - share); this.focus(block);
    this.showing = block;
  }
  // 목록으로 돌아온다. pi 가 스스로 꺼졌으면 빈 자리에 놓는다.
  back(share, focus = true) {
    const block = this.showing, at = this.places(), here = at.get(block) === at.get(this.owner);
    this.showing = null;
    if (!at.has(this.self)) this.put(this.self, block && here ? block : this.owner);
    // 다른 창의 데스크가 가져간 작업은 그 창에 둔다.
    if (block && here) this.hide(block);
    this.ratio(this.self, 1 - share);
    if (focus) this.focus(this.self);
  }
  drop() { if (this.showing && !this.lost()) this.hide(this.showing); }
  lost() { if (!this.showing) return false; const at = this.places(); return at.get(this.showing) !== at.get(this.owner); }
}
