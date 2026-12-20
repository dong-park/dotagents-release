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
    emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }); snap();
    emit("agent_start"); snap();
    emit("agent_end", { messages: [{ role: "assistant", stopReason: "error", errorMessage: "429 rate limit\\n자세히" }] }); snap();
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
  child.remove();
  const cur = JSON.parse(fs.readFileSync(parent.file, "utf8"));
  assert.deepEqual([cur.status, cur.pid], ["working", process.pid]);
  // 주인이 죽고 남은 파일은 새 pi 가 가져간다.
  fs.writeFileSync(parent.file, JSON.stringify({ status: "working", pid: 99999999 }));
  child.agent_end({ messages: [] });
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
