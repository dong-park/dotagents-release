// node --test pi/test_agent_status.mjs
// 가짜 pi 이벤트로 agent-status 확장이 상태 파일을 working→blocked→idle→error→삭제 순서로 바꾸는지 본다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ext = path.join(path.dirname(fileURLToPath(import.meta.url)), "extensions", "agent-status.ts");

const ctx = { sessionManager: { getSessionFile: () => "/tmp/s.jsonl" } };
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "agent-status-"));

test("Rex 블록 안 pi: working→blocked→idle→error, 프로세스가 끝나면 파일을 지운다", () => {
  const home = tmpHome();
  const block = "block:0000-test";
  // 진짜 프로세스로 돌려 exit 때 지우는 것까지 본다. 단계마다 파일 내용을 표준 출력에 남긴다.
  const script = `
    const { default: ext, statusDir } = await import(${JSON.stringify(ext)});
    const fs = await import("node:fs");
    const path = await import("node:path");
    const handlers = {};
    ext({ on: (n, f) => (handlers[n] ??= []).push(f) });
    const ctx = {};
    ctx.sessionManager = { getSessionFile: () => "/tmp/s.jsonl" };
    const emit = (n, e = {}) => { for (const f of handlers[n] ?? []) f(e, ctx); };
    const file = path.join(statusDir(), process.env.REX_BLOCK + ".json");
    const snap = () => console.log(fs.readFileSync(file, "utf8"));
    emit("session_start"); snap();
    emit("agent_start"); snap();
    emit("tool_execution_start", { toolName: "ask_user", toolCallId: "c1", args: { title: "배포할까?\\n둘째 줄", questions: [] } }); snap();
    emit("tool_execution_end", { toolName: "ask_user", toolCallId: "c1" }); snap();
    emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }); emit("agent_settled", { aborted: false }); snap();
    emit("agent_start"); snap();
    emit("agent_end", { messages: [{ role: "assistant", stopReason: "error", errorMessage: "429 rate limit\\n자세히" }] }); emit("agent_settled", { aborted: false }); snap();
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, HOME: home, REX_BLOCK: block }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const states = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(states.map((s) => s.status), ["idle", "working", "blocked", "working", "idle", "working", "error"]);
  // turn 은 끝낸 턴 수다. 막 뜬 idle(0)과 턴을 마친 idle(1)을 가른다.
  assert.deepEqual(states.map((s) => s.turn), [0, 0, 0, 0, 1, 1, 2]);
  const blocked = states[2];
  assert.equal(blocked.message, "배포할까?");
  assert.equal(blocked.pid, r.pid);
  assert.equal(blocked.session, "/tmp/s.jsonl");
  assert.ok(!Number.isNaN(Date.parse(blocked.at)));
  assert.equal(states[4].message, null);
  assert.equal(states[6].message, "429 rate limit");
  const file = path.join(home, ".local", "state", "dotagents", "agent-status", `${block}.json`);
  assert.equal(fs.existsSync(file), false, "프로세스가 끝나면 상태 파일이 없다");
  console.log("순서:", [...new Set(states.map((s) => s.status))].join("→"), "→ 삭제");
});

test("REX_BLOCK 이 없으면 아무 파일도 쓰지 않는다", async () => {
  const { createAgentStatus } = await import(ext);
  assert.equal(createAgentStatus({ block: "", dir: tmpHome() }), null);
});

test("plan_mode_question 도 blocked 다. 질문이 둘이면 둘 다 끝나야 풀린다", async () => {
  const { createAgentStatus } = await import(ext);
  const dir = tmpHome();
  const s = createAgentStatus({ block: "b1", dir, onExit: () => {} });
  const read = () => JSON.parse(fs.readFileSync(s.file, "utf8"));
  s.agent_start({}, ctx);
  s.tool_execution_start({ toolName: "plan_mode_question", toolCallId: "a", args: { questions: [{ prompt: "어느 쪽?" }] } });
  assert.deepEqual([read().status, read().message], ["blocked", "어느 쪽?"]);
  s.tool_execution_start({ toolName: "bash", toolCallId: "x", args: {} });
  assert.equal(read().status, "blocked");
  s.tool_execution_start({ toolName: "ask_user", toolCallId: "b", args: { questions: [{ prompt: "둘째" }] } });
  s.tool_execution_end({ toolCallId: "b" });
  assert.deepEqual([read().status, read().message], ["blocked", "어느 쪽?"]);
  s.tool_execution_end({ toolCallId: "a" });
  assert.equal(read().status, "working");
});

test("살아 있는 다른 pi 가 쓴 파일은 건드리지 않는다(블록 안 하위 pi)", async () => {
  const { createAgentStatus } = await import(ext);
  const dir = tmpHome();
  const parent = createAgentStatus({ block: "b2", dir, pid: process.pid, onExit: () => {} });
  parent.agent_start({}, ctx);
  const child = createAgentStatus({ block: "b2", dir, pid: process.pid + 100000, onExit: () => {} });
  child.agent_start({}, ctx);
  child.agent_end({ messages: [] });
  child.agent_settled({});
  child.remove();
  const cur = JSON.parse(fs.readFileSync(parent.file, "utf8"));
  assert.deepEqual([cur.status, cur.pid], ["working", process.pid]);
  // 주인이 죽고 남은 파일은 새 pi 가 가져간다.
  fs.writeFileSync(parent.file, JSON.stringify({ status: "working", pid: 99999999 }));
  child.agent_end({ messages: [] });
  child.agent_settled({});
  assert.equal(JSON.parse(fs.readFileSync(parent.file, "utf8")).pid, process.pid + 100000);
});

test("질문 도구가 띄운 창은 pi 가 Rex 에 blocked 로 알리게 custom 에 blocked 를 넣는다", async () => {
  const { reportQuestionDialogs } = await import(ext);
  const seen = [];
  const ui = { custom: (_f, options) => { seen.push(options); return Promise.resolve(); } };
  const asking = new Map();
  reportQuestionDialogs(ui, asking);
  reportQuestionDialogs(ui, asking);
  await ui.custom(() => {}, { overlay: true });
  asking.set("a", "어느 쪽?");
  await ui.custom(() => {}, { overlay: true });
  await ui.custom(() => {}, { blocked: { kind: "permission", message: "x" } });
  assert.deepEqual(seen, [
    { overlay: true },
    { overlay: true, blocked: { kind: "question", message: "어느 쪽?" } },
    { blocked: { kind: "permission", message: "x" } },
  ]);
});

test("다시 시도하는 동안은 working 이다. 완전히 멈춰야 idle·error 가 되고, Esc 로 멈추면 aborted 를 남긴다", async () => {
  const { createAgentStatus } = await import(ext);
  const s = createAgentStatus({ block: "b3", dir: tmpHome(), onExit: () => {} });
  const read = () => { const { status, message, turn, aborted } = JSON.parse(fs.readFileSync(s.file, "utf8")); return [status, message, turn, aborted]; };
  const fail = { messages: [{ role: "assistant", stopReason: "error", errorMessage: "529 overloaded" }] };
  s.agent_start({}, ctx); s.agent_end(fail); assert.deepEqual(read(), ["working", null, 0, false]);
  s.agent_start({}, ctx); s.agent_end({ messages: [{ role: "assistant", stopReason: "stop" }] }); s.agent_settled({ aborted: false });
  assert.deepEqual(read(), ["idle", null, 1, false]);
  s.agent_start({}, ctx); s.agent_end(fail); s.agent_settled({ aborted: false }); assert.deepEqual(read(), ["error", "529 overloaded", 2, false]);
  s.agent_start({}, ctx); s.agent_end({ messages: [{ role: "assistant", stopReason: "aborted" }] }); s.agent_settled({ aborted: true });
  assert.deepEqual(read(), ["idle", null, 3, true]);
  s.agent_start({}, ctx); assert.deepEqual(read(), ["working", null, 3, false]);
});

test("뒤에서 도는 작업을 jobs 에 적는다. 다 끝나도 다음 턴이 열릴 틈만큼 남기고, 턴이 없으면 비운다", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { createAgentStatus, HOLD_MS } = await import(ext);
  let clock = 0;
  const s = createAgentStatus({ block: "b4", dir: tmpHome(), now: () => `t${++clock}`, onExit: () => {} });
  const read = () => { const { status, jobs, at } = JSON.parse(fs.readFileSync(s.file, "utf8")); return [status, jobs, at]; };
  const rest = () => { s.agent_end({ messages: [] }); s.agent_settled({ aborted: false }); };
  const job = (command) => ({ id: "bg1", command });
  s.session_start({}, ctx); s.agent_start({}, ctx);
  const began = read()[2];
  s.jobs([job("npm test"), job("npm run bench")]);
  assert.deepEqual(read(), ["working", ["npm test", "npm run bench"], began], "작업이 바뀌어도 at 은 그 상태가 시작된 때다");
  rest(); assert.deepEqual(read().slice(0, 2), ["idle", ["npm test", "npm run bench"]]);
  s.jobs([job("npm test")]); assert.deepEqual(read().slice(0, 2), ["idle", ["npm test"]]);
  // 끝난 작업이 다음 턴을 연다. 그 사이 빈 idle 이 보이지 않는다.
  s.jobs([]); t.mock.timers.tick(HOLD_MS - 1); assert.deepEqual(read().slice(0, 2), ["idle", ["npm test"]]);
  s.agent_start({}, ctx); assert.deepEqual(read().slice(0, 2), ["working", []]);
  rest(); assert.deepEqual(read().slice(0, 2), ["idle", []]);
  // 끈 작업은 턴을 열지 않는다. 갇히지 않는다.
  s.agent_start({}, ctx); s.jobs([job("npm test")]); rest(); s.jobs([]); t.mock.timers.tick(HOLD_MS);
  assert.deepEqual(read().slice(0, 2), ["idle", []]);
  // 틈 사이에 새 작업이 뜨면 옛 타이머가 지우지 않는다.
  s.jobs([job("a")]); s.jobs([]); s.jobs([job("b")]); t.mock.timers.tick(HOLD_MS * 2); assert.deepEqual(read()[1], ["b"]);
  // 새 대화를 열면 pi-background 가 작업을 다 끈다.
  s.session_start({}, ctx); assert.deepEqual(read()[1], []);
});

test("확장은 pi-background:jobs 를 듣는다", () => {
  const home = tmpHome(), script = `
    const { default: ext, statusDir } = await import(${JSON.stringify(ext)});
    const bus = {}, handlers = {};
    ext({ on: (n, f) => (handlers[n] = f), events: { on: (n, f) => (bus[n] = f) } });
    bus["pi-background:jobs"]([{ id: "bg1", command: "npm test" }]);
    handlers.session_start({}, {});
    bus["pi-background:jobs"]([{ id: "bg1", command: "npm test" }]);
    console.log((await import("node:fs")).readFileSync(statusDir() + "/b5.json", "utf8"));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, HOME: home, REX_BLOCK: "b5" }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).jobs, ["npm test"]);
});
