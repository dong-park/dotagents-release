// node --test pi/test_desk_ask.mjs
// 진짜 work-side 와 background 확장을 가짜 pi 에 함께 올려, 맡긴 작업이 물을 때 터미널에 나가는 루트 상태(OSC 7501)를 본다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-ask-")));
Object.assign(process.env, { HOME: path.join(tmp, "user"), SIDE_HOME: path.join(tmp, "side"), REX_BLOCK: "block:test" });
delete process.env.SIDE_CARD;

const stubs = {
  "@earendil-works/pi-tui": `export const Key = { ctrl: (k) => "ctrl+" + k }; export const matchesKey = () => false, isKeyRelease = () => false, stripTerminalSequences = (s) => s, truncateToWidth = (s) => s, visibleWidth = (s) => s.length, wrapTextWithAnsi = (s) => [s]; export class Text {} export class MouseRegion {}`,
  "@earendil-works/pi-coding-agent": `export const createBashToolDefinition = () => ({}); export const createLocalBashOperations = () => ({ exec: (_c, _d, { signal }) => new Promise((resolve, reject) => { globalThis.jobs.push(() => resolve({ exitCode: 0 })); signal.addEventListener("abort", () => reject(new Error("killed"))); }) });`,
  typebox: `export const Type = new Proxy({}, { get: () => () => ({}) });`,
};
registerHooks({
  resolve: (name, ctx, next) => (stubs[name] ? { url: `data:text/javascript,${encodeURIComponent(stubs[name])}`, shortCircuit: true } : next(name, ctx)),
  // node 는 생성자 인자에 붙은 readonly 를 지우기만 해서는 읽지 못한다.
  load: (url, ctx, next) => (url.endsWith("/background/index.ts") ? { format: "module", source: stripTypeScriptTypes(fs.readFileSync(new URL(url), "utf8"), { mode: "transform" }), shortCircuit: true } : next(url, ctx)),
});
const { default: workSide } = await import("./extensions/work-side.ts");
const { default: background } = await import("./extensions/background/index.ts");
const { save } = await import("../tools/side/cards.mjs");

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5)); };
const STATUS = path.join(tmp, "user/.local/state/dotagents/agent-status");
// 작업의 pi 가 agent-status 확장으로 남기는 파일
const status = (id, s, message = null) => { fs.mkdirSync(STATUS, { recursive: true }); fs.writeFileSync(path.join(STATUS, `b-${id}.json`), JSON.stringify({ pid: process.pid, status: s, message, turn: 1, at: new Date().toISOString() })); };
const card = (id, title, chief = "me") => { save({ id, title, chief, session: `none-${id}`, block: `b-${id}`, project: tmp, created: Number(id), launched: 1, prompted: true, done: null }); status(id, "working"); };

// pi 본체의 ProgramStatusReporter 와 같은 규칙이다. 창 > 턴 > 쉬는 상태, 나중에 뜬 창이 이기고 같은 상태는 다시 보내지 않는다.
async function chief(t) {
  fs.rmSync(path.join(tmp, "side"), { recursive: true, force: true });
  mock.timers.enable({ apis: ["setInterval"] });
  globalThis.jobs = [];
  const out = [], handlers = {}, bus = {}, tools = {}, woke = [], blocked = new Map(), write = process.stdout.write;
  let running = false, resting = "idle", last = "", next = 0, focus = { getText: () => "" };
  const terminal = (seq) => { for (const [, body] of String(seq).matchAll(/\x1b\]7501;([^\x1b]*)\x1b\\/g)) { const r = Object.fromEntries(body.split(":").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)])); if (!r.id) out.push([r.state, r.kind, r.msg && Buffer.from(r.msg, "base64").toString()].filter(Boolean).join(" | ")); } };
  process.stdout.write = (s, ...a) => (String(s).includes("\x1b]7501;") ? (terminal(s), true) : write.call(process.stdout, s, ...a));
  const body = () => { const b = [...blocked.values()].at(-1), s = b ? `blocked | ${b.kind} | ${b.message}` : running ? "working" : resting; if (s !== last) out.push((last = s)); };
  const block = (id, b) => { blocked.delete(id); if (b) blocked.set(id, b); body(); };
  const ctx = {
    mode: "tui", cwd: tmp, hasUI: true, isIdle: () => !running, sessionManager: { getSessionId: () => "me", getEntries: () => [], getBranch: () => [] },
    ui: {
      setWidget: (_n, make) => make({ getFocusedComponent: () => focus }), onTerminalInput: () => () => {}, notify() {},
      custom: (factory, o) => new Promise((resolve) => {
        const id = o?.blocked && next++;
        let closed = false;
        const c = factory({ requestRender() {} }, {}, {}, (v) => { if (closed) return; closed = true; if (o?.blocked) block(id); c?.dispose?.(); resolve(v); });
        Promise.resolve(c).then(() => { if (closed) return; if (o?.blocked) block(id, o.blocked); o?.onHandle?.({}); });
      }),
    },
  };
  const pi = {
    on: (n, f) => (handlers[n] ??= []).push(f), events: { on: (n, f) => (bus[n] ??= []).push(f), emit: (n, v) => bus[n]?.forEach((f) => f(v)) },
    registerTool: (d) => (tools[d.name] = d), registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {}, getSettings: () => ({}), getAllTools: () => [{ name: "bash", sourceInfo: { path: "builtin:bash" } }], sendMessage: (m, o) => woke.push([m.customType, o]),
  };
  const emit = async (n, e = {}) => { for (const f of handlers[n] ?? []) await f(e, ctx); };
  await workSide(pi); background(pi);
  body(); await emit("session_start"); await settle();
  const me = {
    out, woke, emit, take: () => out.splice(0),
    tick: async () => { mock.timers.tick(1500); await settle(); },
    start: async () => { await emit("agent_start"); running = true; body(); await emit("turn_start"); await settle(); },
    end: async (state = "done", aborted = false) => { running = false; await emit("agent_settled", { aborted }); resting = state; body(); await settle(); },
    dialog: async (b) => { focus = b ? {} : { getText: () => "" }; block("mine", b); await settle(); },
    job: async (command) => { await tools.bg_run.execute("t", { command }, undefined, undefined, ctx); await settle(); },
  };
  t.after(async () => { await emit("session_shutdown"); process.stdout.write = write; mock.timers.reset(); });
  await me.start(); await me.end(); me.take();
  return me;
}
const Q = (text) => `blocked | question | ${text}`;
const W = (text) => `working | 맡긴 작업 · ${text}`;

test("작업이 물으면 question 을 한 번 보내고, 풀리면 하는 중으로 돌린다. 메인 대화를 깨우지 않는다", async (t) => {
  const me = await chief(t);
  card("1", "로그인 고치기"); card("2", "남의 일", "other"); card("3", "데스크에서 맡긴 일", null);
  status("2", "blocked", "남의 물음"); status("3", "blocked", "맡긴 이 없는 물음");
  await me.tick(); assert.deepEqual(me.take(), [W("로그인 고치기")]);
  status("1", "blocked", "색은?");
  for (let i = 0; i < 5; i++) await me.tick();
  assert.deepEqual(me.take(), [Q("로그인 고치기 · 색은?")]);
  status("1", "working"); await me.tick(); await me.tick();
  assert.equal(me.take().at(-1), W("로그인 고치기"));
  assert.deepEqual(me.woke, []);
});

test("여럿이 물으면 외 N개를 붙인다. 수가 바뀌는 동안 done 이 끼지 않는다", async (t) => {
  const me = await chief(t);
  card("1", "가"); card("2", "나"); card("3", "다");
  status("2", "blocked", "둘?"); await me.tick();
  status("3", "blocked", "셋?"); await me.tick();
  status("1", "blocked", "하나?"); await me.tick();
  assert.deepEqual(me.take(), [Q("나 · 둘?"), Q("나 · 둘? 외 1개"), Q("가 · 하나? 외 2개")]);
  status("1", "working"); status("2", "working"); await me.tick(); assert.deepEqual(me.take(), [Q("다 · 셋?")]);
  status("3", "working"); await me.tick(); assert.equal(me.take().at(-1), W("가 외 2개"));
});

test("메인 대화가 일하는 중이면 working 이 이기고, 턴이 끝나면 다시 묻는다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.start(); status("1", "blocked", "색은?"); await me.tick();
  assert.deepEqual(me.take(), ["working"]);
  await me.end(); await me.tick(); assert.deepEqual(me.take(), [Q("가 · 색은?")]);
  await me.start(); await me.tick(); assert.deepEqual(me.take(), ["working"]);
  status("1", "working"); await me.end(); await me.tick(); assert.equal(me.take().at(-1), W("가"));
});

test("오류로 멈춘 메인 대화는 물음이 풀리면 오류로 돌아간다. 하는 중인 작업이 오류를 덮지 않는다", async (t) => {
  const me = await chief(t);
  card("1", "가"); status("1", "blocked", "색은?");
  for (const [state, stopReason] of [["idle", "aborted"], ["error", "error"]]) {
    await me.start(); await me.emit("agent_end", { messages: [{ role: "assistant", stopReason }] }); await me.end(state, state === "idle"); me.take();
    status("1", "working"); await me.tick(); assert.deepEqual(me.take(), state === "error" ? ["error"] : ["idle", W("가")]);
    status("1", "blocked", "색은?"); await me.tick();
  }
});

test("백그라운드 명령이 도는 중에 물으면 question 이 이기고, 풀리면 working 으로 돌린다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.start(); await me.job("npm test"); await me.end();
  const working = "working | 백그라운드 · bg1 · npm test"; assert.equal(me.take().at(-1), working);
  status("1", "blocked", "색은?"); await me.tick(); assert.deepEqual(me.take(), [Q("가 · 색은?")]);
  await me.job("npm run build"); await me.tick(); assert.deepEqual(me.take(), []);
  status("1", "working"); await me.tick(); assert.equal(me.take().at(-1), `${working} 외 1개`);
});

test("묻는 사이에 백그라운드 명령이 끝나도 question 이 남고, 풀리면 맡긴 작업이 보인다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.start(); await me.job("make"); await me.end(); status("1", "blocked", "색은?"); await me.tick(); me.take();
  jobs[0](); await settle(); await me.tick(); assert.deepEqual(me.take(), []);
  status("1", "working"); await me.tick(); assert.equal(me.take().at(-1), W("가"));
});

test("메인 대화 자신의 질문 창을 덮지 않는다. 창이 닫히면 작업의 물음이 뜬다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.dialog({ kind: "auth", message: "암호" }); status("1", "blocked", "색은?"); await me.tick();
  assert.deepEqual(me.take(), ["blocked | auth | 암호"]);
  await me.dialog(null); await me.tick(); assert.equal(me.take().at(-1), Q("가 · 색은?"));
});

test("메인 대화를 끄거나 확장을 다시 불러오면 question 을 걷고 더 보내지 않는다", async (t) => {
  const me = await chief(t);
  card("1", "가"); status("1", "blocked", "색은?"); await me.tick(); me.take();
  await me.emit("session_shutdown"); await me.tick(); assert.deepEqual(me.take(), ["done"]);
});

test("맡긴 작업이 도는 동안 working 이고, 바뀔 때만 보낸다. 남의 작업은 세지 않는다", async (t) => {
  const me = await chief(t);
  card("9", "남의 일", "other"); await me.tick(); assert.deepEqual(me.take(), []);
  await me.start(); card("1", "가"); await me.tick(); await me.end(); assert.deepEqual(me.take(), ["working", "done", W("가")]);
  for (let i = 0; i < 4; i++) await me.tick(); assert.deepEqual(me.take(), []);
  card("2", "나"); await me.tick(); assert.deepEqual(me.take(), [W("가 외 1개")]);
});

test("작업이 끝나면 답이 메인 대화를 깨운 뒤에 걷는다. 그 사이에 done 이 뜨지 않는다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.tick(); me.take();
  status("1", "idle"); await me.tick(); await me.tick();
  assert.equal(me.woke.length, 1); assert.deepEqual(me.take(), []);
  await me.start(); await me.tick(); await me.end(); assert.deepEqual(me.take(), ["working", "done"]);
});

test("백그라운드 명령이 맡긴 작업보다 먼저 보이고, 명령이 끝나면 맡긴 작업이 보인다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.start(); await me.job("make"); await me.end(); await me.tick(); assert.equal(me.take().at(-1), "working | 백그라운드 · bg1 · make");
  jobs[0](); await settle(); assert.equal(me.take().at(-1), W("가"));
});

test("확장을 다시 불러오면 하는 중 표시를 걷는다", async (t) => {
  const me = await chief(t);
  card("1", "가"); await me.tick(); me.take();
  await me.emit("session_shutdown"); await me.tick(); assert.deepEqual(me.take(), ["done"]);
});

test("작업의 pi 는 알리지 않는다", async () => {
  process.env.SIDE_CARD = "1";
  const on = [];
  await workSide({ on: (n) => on.push(n), events: { emit: () => assert.fail() } });
  delete process.env.SIDE_CARD;
  assert.deepEqual(on, ["session_start"]);
});
