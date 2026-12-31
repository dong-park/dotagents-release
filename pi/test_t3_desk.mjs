// node --test pi/test_t3_desk.mjs
// T3 Code 안의 pi 가 ask_user 질문을 선택창으로 띄우고, 맡길 모델 표를 알려 주는지 본다.
import assert from "node:assert/strict";
import test from "node:test";

const { default: t3Desk, askAll, guide, isGoatTask } = await import("./extensions/t3-desk.ts");
const options = [{ value: "a", label: "사과", recommended: true }, { value: "b", label: "배", description: "시원하다" }];
const answers = (...list) => { const seen = []; return { seen, select: async (title, lines) => { seen.push([title, lines]); return list.shift(); } }; };
const hooks = (env) => {
  delete process.env.GOAT_PI_RUNTIME_MODE; delete process.env.GOAT_MCP_URL; delete process.env.T3_PI_RUNTIME_MODE; delete process.env.T3_MCP_URL; delete process.env.T3CODE_THREAD_ID; delete process.env.PI_BACKGROUND_SETTLE_WAIT; Object.assign(process.env, env);
  const on = {}; t3Desk({ on: (name, f) => (on[name] = f) }); return on;
};

test("하나 고르기는 고른 라벨과 값을 준다", async () => {
  const a = answers("배 — 시원하다");
  assert.equal(await askAll([{ id: "q", prompt: "무엇?", options }], a.select), "1. 무엇?: 배 [b]");
  assert.deepEqual(a.seen, [["무엇?", ["사과 (추천)", "배 — 시원하다"]]]);
});
test("목록에 없는 답은 직접 적은 글이다", async () => {
  assert.equal(await askAll([{ id: "q", prompt: "무엇?", options }], answers("감").select), "1. 무엇?: 직접 적음: 감");
});
test("여러 개 고르기는 선택 끝까지 모은다", async () => {
  const a = answers("사과 (추천)", "선택 끝");
  assert.equal(await askAll([{ id: "q", prompt: "무엇?", type: "multi", options }], a.select), "1. 무엇?: 사과 [a]");
  assert.deepEqual(a.seen[1][1], ["배 — 시원하다", "선택 끝"]);
});
test("닫으면 남은 질문을 띄우지 않고 닫았다고 알린다", async () => {
  const a = answers(undefined);
  assert.match(await askAll([{ id: "q", prompt: "하나?", options }, { id: "r", prompt: "둘?", options }], a.select), /답하지 않고 닫았다/);
  assert.equal(a.seen.length, 1);
});
test("모델 표는 지금 대화의 회사 것만 준다", () => {
  const text = guide({ find: { anthropic: "anthropic/h:medium", openai: "openai-codex/l:medium" } }, "anthropic");
  assert.match(text, /find.*`anthropic\/h`, 추론 강도 medium/); assert.doesNotMatch(text, /openai-codex/);
  assert.equal(guide({ find: { anthropic: "anthropic/h:medium" } }, undefined), null);
});
test("T3 Code 밖에서는 아무것도 붙지 않는다", () => { assert.deepEqual(hooks({}), {}); });
test("T3 Code 안에서 묻지 못한 ask_user 만 다시 묻는다", async () => {
  const on = hooks({ T3_MCP_URL: "http://x" }), a = answers("사과 (추천)");
  const event = { toolName: "ask_user", details: { cancelled: true }, input: { questions: [{ id: "q", prompt: "무엇?", options }] } };
  assert.equal((await on.tool_result(event, { mode: "rpc", ui: a })).content[0].text, "1. 무엇?: 사과 [a]");
  assert.equal(await on.tool_result({ ...event, toolName: "bash" }, { mode: "rpc", ui: a }), undefined);
  assert.equal(await on.tool_result(event, { mode: "tui", ui: a }), undefined);
  assert.match((await on.before_agent_start({ systemPrompt: "앞" }, { model: { provider: "anthropic", id: "claude-opus-5-6" } })).systemPrompt, /^앞\n\n## T3 Code/);
});
test("맡긴 작업만 뒤에서 도는 명령을 기다린다", () => {
  hooks({ T3_MCP_URL: "http://x", T3CODE_THREAD_ID: "thread:delegated-task:1" }); assert.equal(process.env.PI_BACKGROUND_SETTLE_WAIT, "1");
  hooks({ T3_MCP_URL: "http://x", T3CODE_THREAD_ID: "mcp:1" }); assert.equal(process.env.PI_BACKGROUND_SETTLE_WAIT, undefined);
});
test("GOAT 2 에서는 부모 대화가 보낸 첫 메시지로 맡긴 작업을 알아본다", async () => {
  const task = '[GOAT: the agent in GOAT thread "thr_1" sent this message, not the user.] 할 일', user = (text) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
  assert.equal(isGoatTask([], task), true);
  assert.equal(isGoatTask([], `## Identity\n\nThe person named you "GOAT".\n\n${task}`), true);
  assert.equal(isGoatTask([user(task), user("이어서")], "이어서"), true);
  assert.equal(isGoatTask([user("안녕")], task), false);
  const ctx = (branch) => ({ model: { provider: "anthropic", id: "claude-opus-5-6" }, sessionManager: { getBranch: () => branch } });
  const on = hooks({ GOAT_MCP_URL: "http://x" });
  assert.match((await on.before_agent_start({ systemPrompt: "앞", prompt: "안녕" }, ctx([]))).systemPrompt, /## GOAT 2 에서[^]*task\.create/);
  assert.equal(process.env.PI_BACKGROUND_SETTLE_WAIT, undefined);
  await on.before_agent_start({ systemPrompt: "앞", prompt: task }, ctx([]));
  assert.equal(process.env.PI_BACKGROUND_SETTLE_WAIT, "1");
});
