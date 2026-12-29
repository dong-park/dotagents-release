// 시험: node --test tools/side/test_side.mjs. 진짜 rex·pi 는 부르지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "side-test-")));
process.env.SIDE_HOME = path.join(tmp, "home");
process.env.HOME = path.join(tmp, "user");
// pi 의 agent-status 확장이 쓰는 상태 파일을 흉내 낸다.
const report = (block, s) => { const d = path.join(tmp, "user/.local/state/dotagents/agent-status"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${block}.json`), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...s })); };
const { Panel, columnOf } = await import("./panel.mjs");
const { cols } = await import("./text.mjs");
const { Stage, digest, list, load, projectOf, save, sessionFile, stateOf, stepOf, viewOf, Watch, News, notice, refuse, ready } = await import("./cards.mjs");

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
function make(cards, size = {}) {
  const did = [], io = Object.fromEntries(["open", "finish", "create", "leave", "url", "quit"].map((n) => [n, (v) => did.push([n, v?.id ?? v])]));
  const p = new Panel({ width: 54, height: 44, name: "시험", io, ...size });
  p.cards = cards.map((c) => ({ state: "idle", at: 1, created: Number(c.id), said: "", now: "", message: "", pr: null, prompt: "", ...c }));
  p.move(0);
  return Object.assign(p, { did });
}
const screen = (p) => p.frame().rows.map(strip).join("\n");
const press = (p, ...names) => names.forEach((n) => p.key(n.length === 1 ? { name: n, text: n } : { name: n }));
const type = (p, s) => [...s].forEach((ch) => p.key({ name: ch, text: ch }));

test("상태: 묻는 중, 막 뜬 pi, 답을 마친 pi, 꺼진 pi, 끝낸 카드", () => {
  const c = { launched: 1000, prompted: true, done: null }, late = 1000 + 60000;
  assert.equal(stateOf(c, { status: "blocked" }, late), "ask");
  assert.equal(stateOf(c, null, 2000), "working");
  assert.equal(stateOf(c, { status: "idle", turn: 0 }, 2000), "working");
  assert.equal(stateOf(c, { status: "idle", turn: 1 }, 2000), "idle");
  assert.equal(stateOf({ ...c, prompted: false }, { status: "idle", turn: 0 }, 2000), "idle");
  assert.equal(stateOf({ ...c, prompted: false }, null, 2000), "working");
  assert.equal(stateOf(c, null, late), "off");
  assert.equal(stateOf({ ...c, done: 5 }, { status: "working" }, late), "done");
});

test("카드 파일은 프로젝트로 걸러지고, 워크트리와 하위 폴더는 같은 프로젝트다", () => {
  const dir = path.join(tmp, "mono"), git = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  git("init", "-q"); git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"); git("worktree", "add", "-q", path.join(tmp, "feat-x"));
  const at = projectOf(path.join(dir, "src"));
  assert.equal(at.name, "mono");
  assert.deepEqual(projectOf(path.join(tmp, "feat-x")), at);
  assert.equal(projectOf(tmp).key, tmp);
  save({ id: "b", project: at.key, created: 2 }); save({ id: "a", project: at.key, created: 1 }); save({ id: "c", project: "/other", created: 3 });
  assert.deepEqual(list(at.key).map((c) => c.id), ["a", "b"]);
  assert.equal(load("../a"), null);
});

test("카드는 확인할 것, 하는 중, 끝남으로 나뉘고 상태마다 볼 줄이 다르다", () => {
  const p = make([{ id: "1", title: "묻는 일", state: "ask", message: "색은?" }, { id: "2", title: "마친 일", said: "## **고쳤다**\n자세히" }, { id: "3", title: "하는 일", state: "working", now: "$ npm test", at: Date.now() - 18e4 }, { id: "4", title: "꺼진 일", state: "off" }, { id: "5", title: "옛일", state: "done" }]);
  const s = screen(p);
  assert.match(s, /확인할 것 3[\s\S]*하는 중 1[\s\S]*끝남 1 ▸/);
  assert.match(s, /\? 색은\?/); assert.match(s, /│ 고쳤다/); assert.match(s, /▶ 3분째 · \$ npm test/); assert.match(s, /꺼짐 · Enter/);
  assert.doesNotMatch(s, /옛일/);
});

test("Enter 는 열고, x 는 마친 일이면 바로, 일하는 중이면 두 번 눌러야 끝낸다", () => {
  const p = make([{ id: "1", title: "마친 일" }, { id: "2", title: "하는 일", state: "working" }]);
  press(p, "right", "left"); assert.deepEqual(p.did.splice(0), [["open", "1"], ["leave", undefined]]);
  press(p, "enter", "x"); assert.deepEqual(p.did, [["open", "1"], ["finish", "1"]]);
  p.pick = "2"; press(p, "x"); assert.equal(p.did.length, 2); assert.match(screen(p), /한 번 더 누르면/);
  press(p, "k", "j", "x"); assert.equal(p.did.length, 2);
  press(p, "ㅌ"); assert.deepEqual(p.did.at(-1), ["finish", "2"]);
});

test("n 으로 맡기고 / 로 찾는다. 적는 동안 글자는 명령이 아니다", () => {
  const p = make([{ id: "1", title: "사과" }, { id: "2", title: "배", state: "done" }]);
  press(p, "n"); type(p, "q x"); press(p, "shift+enter"); type(p, "둘째"); assert.match(screen(p), /q x\s*\n 둘째/); press(p, "enter");
  assert.deepEqual(p.did, [["create", "q x\n둘째"]]);
  press(p, "n", "enter", "esc"); assert.equal(p.did.length, 1);
  press(p, "/"); type(p, "배"); assert.match(screen(p), /끝남 1 *\n/); assert.doesNotMatch(screen(p), /사과/);
  press(p, "enter"); assert.equal(p.pick, "2"); press(p, "esc"); assert.match(screen(p), /사과/);
});

test("마우스: 카드를 열고, PR 만 누르면 PR 을 열고, 끝남을 펼친다", () => {
  const url = "https://github.com/o/r/pull/5", p = make([{ id: "1", title: "결과", pr: url }, { id: "2", title: "옛일", state: "done" }]);
  const at = (s) => { const l = screen(p).split("\n"), row = l.findIndex((x) => x.includes(s)); return { name: "mouse", btn: 0, press: true, row: row + 1, col: cols(l[row].slice(0, l[row].indexOf(s))) + 2 }; };
  p.key(at("[PR #5]")); p.key(at("결과")); p.key(at("끝남"));
  assert.deepEqual(p.did, [["url", url], ["open", "1"]]);
  assert.match(screen(p), /옛일/);
});

test("모든 줄이 어느 크기에서도 칸을 넘지 않고, 고른 카드는 화면 안에 있다", () => {
  const long = "아주 긴 한글 제목이 두 줄을 넘어가면 잘려야 한다 ".repeat(5);
  for (const [width, height] of [[24, 14], [46, 30], [80, 50]]) {
    const p = make(["ask", "idle", "working", "error", "off", "done"].map((state, i) => ({ id: `${i}`, title: long, state, message: long, said: long, now: long, pr: "https://github.com/o/r/pull/5" })), { width, height });
    const ok = () => { const { rows } = p.frame(); assert.equal(rows.length, height); for (const r of rows) assert.equal(cols(strip(r)), width, strip(r)); };
    ok(); for (let i = 0; i < 8; i++) { press(p, "j"); ok(); assert.ok(p.hits.some((h) => h?.key === p.pick)); }
    press(p, "n"); ok(); type(p, long); ok(); press(p, "esc", "/"); type(p, long); ok();
    p.cards = []; ok();
  }
});

test("대화 요약: 마지막에 시킨 말 뒤의 일만, PR 은 대화 전체에서 찾는다", () => {
  const u = { type: "message", message: { role: "user", content: "x" } }, r = (id) => ({ type: "message", message: { role: "toolResult", toolCallId: id } });
  const a = (...content) => ({ type: "message", message: { role: "assistant", content } }), t = (text) => ({ type: "text", text }), c = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
  const old = a(t("올렸다 https://github.com/o/r/pull/7"));
  assert.deepEqual(digest([u, old, u]), { now: "생각하는 중", said: "", pr: "https://github.com/o/r/pull/7", asked: "x", last: null });
  assert.equal(digest([u, a(c("1", "bash", { command: "# 시험\ncd /x && npm test" }), c("2", "read", { path: "/a/b.ts" })), r("2")]).now, "$ npm test");
  assert.equal(digest([u, a(t("끝")), a(t("진짜 끝"))]).said, "진짜 끝");
  assert.equal(stepOf("bash", {}), "$ ");
  fs.mkdirSync(path.join(tmp, "s/--a--"), { recursive: true }); fs.writeFileSync(path.join(tmp, "s/--a--/1_abc.jsonl"), "");
  assert.equal(sessionFile("abc", path.join(tmp, "s")), path.join(tmp, "s/--a--/1_abc.jsonl")); assert.equal(sessionFile("bc", path.join(tmp, "s")), null);
});

test("오른쪽 자리: 카드를 열면 목록이 빠지고, 돌아오면 카드가 빠진다. pi 가 꺼져도 목록이 돌아온다", () => {
  let win = ["chief", "side"], focus = null;
  const api = (_s, m, q) => {
    if (m === "session.view") return { windows: [{ window_id: "w", layers: [{ blocks: win.map((block_id) => ({ block_id })) }] }] };
    if (m === "session.detach_block") win = win.filter((b) => b !== q.block_id);
    if (m === "session.move_block") { win = win.filter((b) => b !== q.block_id); win.splice(win.indexOf(q.anchor_block_id) + 1, 0, q.block_id); }
    if (m === "session.focus_block") focus = q.block_id;
  };
  const s = new Stage({ owner: "chief", self: "side", session: "x", api });
  s.show("one", 0.5); assert.deepEqual([win, focus, s.lost()], [["chief", "one"], "one", false]);
  s.back(0.36); assert.deepEqual([win, focus, s.showing], [["chief", "side"], "side", null]);
  s.show("one", 0.5); win = ["chief"]; focus = null; assert.equal(s.lost(), true);
  s.back(0.36, false); assert.deepEqual([win, focus], [["chief", "side"], null]);
});

test("치프 알림: 두 번 이어 보인 끝만 한 번, 묶어서. 묻는 카드·주인이 이어 말한 카드·남의 카드는 뺀다", () => {
  const v = (id, o = {}) => ({ id, chief: "me", title: id, state: "idle", last: "m1", asked: "[일]\n\n해", heard: "[일] 해", said: "됐다", message: "", ...o });
  let now = [v("a"), v("b"), v("ask", { state: "ask" }), v("mine", { asked: "주인 말" }), v("other", { chief: "you" }), v("hand", { chief: null })];
  const make = () => new Watch("me", { view: (c) => c, all: () => now, dir: path.join(tmp, "told") }), w = make(), ids = () => w.poll().map((x) => x.id);
  assert.deepEqual(ids(), []); assert.deepEqual(ids(), ["a", "b"]); assert.deepEqual(ids(), []);
  now = [v("a", { state: "off" }), v("b", { state: "working" })]; ids(); assert.deepEqual(ids(), []);
  now = [v("b", { state: "error", last: "m2", message: "끊김" })]; ids(); now = [v("b", { state: "working", last: "m2" })]; assert.deepEqual(ids(), []);
  now = [v("a"), v("b", { state: "error", last: "m2", message: "끊김" })];
  w.told([{ id: "a", last: "m1" }, { id: "b", last: "m1" }]);
  const again = make(); again.poll(); const news = again.poll();
  assert.deepEqual(news.map((x) => x.id), ["b"]); assert.match(notice(news), /## b · b · 오류로 멈췄다\n끊김\n\n됐다/);
});

test("치프 소식: 대화에 들어간 것만 알린 것으로 적는다. Esc 로 사라지면 깨우지 않고 다시 남기고, 그냥 사라지면 다시 깨운다", () => {
  const dir = path.join(tmp, "news"), card = (id) => ({ id, chief: "me", title: id, state: "idle", last: "m1", asked: "", heard: "", said: "됐다", message: "" });
  const told = (id) => fs.existsSync(path.join(dir, `${id}.json`));
  let now = [card("a")], talk = [], sent = [];
  const make = () => new News(new Watch("me", { view: (c) => c, all: () => now, dir }), { send: (views, wake) => sent.push([views.map((v) => v.id).join(), wake]), has: (c) => talk.includes(`${c.id}:${c.last}`) });
  const n = make(), busy = { idle: false, aborted: false };
  n.tick(busy); n.tick(busy); assert.deepEqual(sent, [["a", true]]);
  n.tick(busy); assert.equal(sent.length, 1); assert.ok(!told("a"));
  n.tick({ idle: true, aborted: true }); assert.deepEqual(sent.at(-1), ["a", false]); assert.ok(!told("a"));
  talk.push("a:m1"); n.tick({ idle: true, aborted: true }); assert.equal(sent.length, 2); assert.ok(told("a"));
  now = [card("b")]; n.tick(busy); n.tick(busy); now = [card("b"), card("c")]; n.tick(busy); n.tick(busy); sent = [];
  n.tick({ idle: true, aborted: false }); assert.deepEqual(sent, [["b,c", true]]);
  const again = make(); again.tick(busy); again.tick(busy); assert.deepEqual(sent.at(-1), ["b,c", true]);
});

test("say: 묻는 카드는 거절한다. 주인 대신 선택지를 고르지 않는다", () => {
  assert.throws(() => refuse({ status: "blocked" }), /데스크에서/);
  refuse({ status: "working" }); refuse({ status: "idle" }); refuse(null);
});

test("카드 열기: 꺼진 카드만 다시 띄운다. 켜지는 중이면 띄우지 않고, 다른 세션의 pi 는 쉴 때만 옮긴다", () => {
  const did = [], io = { go: (c, rex) => (did.push("launch"), { ...c, rex, block: "new" }), end: (c) => (did.push("finish"), c) }, now = Date.now();
  const run = (o, status) => { did.length = 0; const c = ready({ id: "1", rex: "here", block: "old", launched: 1, prompted: true, done: null, ...o }, "here", { status, ...io }); return [c.block, ...did]; };
  assert.deepEqual(run({}, null), ["new", "launch"]);
  assert.deepEqual(run({ launched: now, prompted: false }, null), ["old"]);
  assert.deepEqual(run({ done: 5 }, null), ["new", "launch"]);
  assert.deepEqual(run({ launched: now, done: now }, null), ["new", "launch"]);
  assert.deepEqual(run({}, { status: "working" }), ["old"]);
  assert.deepEqual(run({ rex: "there" }, { status: "idle", turn: 1 }), ["new", "finish", "launch"]);
  assert.throws(() => run({ rex: "there" }, { status: "working" }), /다른 Rex 세션/);
});

test("휠로 내린 자리는 다시 읽어도 그대로다. 고른 카드가 없어졌을 때만 첫 카드를 고른다", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `${i + 1}`, title: `일 ${i + 1}`, state: "idle", at: 100 - i, created: i, said: "", now: "", message: "", pr: null, prompt: "" }));
  const p = make([], { height: 20 });
  p.set(many); p.frame(); assert.equal(p.pick, "1");
  for (let i = 0; i < 5; i++) p.key({ name: "mouse", btn: 65 });
  p.frame(); const top = p.top; assert.equal(top, 15);
  p.set(many.map((c) => ({ ...c }))); p.frame(); assert.deepEqual([p.top, p.pick], [top, null]);
  press(p, "x"); assert.deepEqual(p.did, []);
  p.pick = "3"; p.set(many.filter((c) => c.id !== "3")); assert.equal(p.pick, "1");
  p.pick = "#done"; p.set(many); assert.equal(p.pick, "#done");
});

test("다른 창으로 옮겨 간 카드는 떼지 않는다", () => {
  let win = { a: ["chief", "one"], b: ["chief2", "side2"] };
  const api = (_s, m, q) => {
    if (m === "session.view") return { windows: Object.entries(win).map(([window_id, l]) => ({ window_id, layers: [{ blocks: l.map((block_id) => ({ block_id })) }] })) };
    if (m === "session.detach_block" || m === "session.move_block") for (const k of Object.keys(win)) win[k] = win[k].filter((b) => b !== q.block_id);
    if (m === "session.move_block") for (const l of Object.values(win)) if (l.includes(q.anchor_block_id)) l.splice(l.indexOf(q.anchor_block_id) + 1, 0, q.block_id);
  };
  const s = new Stage({ owner: "chief", self: "side", session: "x", api }); s.showing = "one";
  win = { a: ["chief"], b: ["chief2", "one"] };
  assert.equal(s.lost(), true); s.back(0.36, false); assert.deepEqual(win, { a: ["chief", "side"], b: ["chief2", "one"] });
  s.showing = "one"; s.drop(); assert.deepEqual(win.b, ["chief2", "one"]);
  win.a = ["chief", "one"]; win.b = ["chief2"]; s.drop(); assert.deepEqual(win.a, ["chief"]);
});

test("치프 알림: 주인이 Esc 로 멈춘 카드는 알리지 않는다", () => {
  const v = { id: "esc", chief: "me", title: "일", state: "idle", last: "m1", asked: "", heard: "", aborted: true }, w = new Watch("me", { view: (c) => c, all: () => [v], dir: path.join(tmp, "esc") });
  w.poll(); assert.deepEqual(w.poll(), []); assert.deepEqual(w.poll(), []);
});

test("뒤에서 도는 작업: 끝날 작업이 남은 idle 만 하는 중이다. 묻는 중·오류·꺼짐과 옛 상태 파일은 그대로다", () => {
  const c = { launched: 1000, prompted: true, done: null }, at = (s) => columnOf(stateOf(c, s, 61000)), jobs = ["npm test"];
  assert.equal(at({ status: "idle", turn: 1, jobs }), "progress");
  assert.equal(at({ status: "idle", turn: 1, jobs: [] }), "review");
  assert.equal(at({ status: "idle", turn: 1 }), "review");
  assert.equal(stateOf(c, { status: "blocked", jobs }, 61000), "ask"); assert.equal(at({ status: "blocked", jobs }), "review");
  assert.equal(stateOf(c, { status: "error", jobs }, 61000), "error"); assert.equal(at({ status: "error", jobs }), "review");
  assert.equal(at(null), "review");
  const card = { id: "1", title: "재는 일", created: 1, session: "none", block: "b1", launched: 1, done: null };
  report("b1", { status: "idle", turn: 1, at: new Date(Date.now() - 18e4).toISOString(), jobs: ["npm test", "npm run bench"] });
  assert.match(screen(make([viewOf(card)])), /하는 중 1[\s\S]*▶ 3분째 · 작업 2개를 기다리는 중 · npm test/);
  report("b1", { status: "working", jobs }); assert.doesNotMatch(viewOf(card).now, /기다리는/);
});

test("치프 소식: 뒤에서 도는 작업을 기다리는 동안은 없고, 작업이 끝나 마지막 답을 한 뒤 한 번이다", () => {
  const card = { id: "wait", chief: "me", title: "재는 일", session: "none", block: "b2", launched: 1, prompted: true, done: null };
  let last;
  const w = new Watch("me", { all: () => [card], view: (c) => ({ ...viewOf(c), last }), dir: path.join(tmp, "wait") }), polls = (n) => Array.from({ length: n }, () => w.poll().length).reduce((a, b) => a + b);
  report("b2", { status: "idle", turn: 1, jobs: ["npm test"] }); last = "m1"; assert.equal(polls(4), 0);
  report("b2", { status: "working", turn: 1, jobs: [] }); assert.equal(polls(2), 0);
  report("b2", { status: "idle", turn: 2, jobs: [] }); last = "m2"; assert.equal(polls(4), 1);
});
