// node --test pi/test_task_model.mjs
// task 로 맡긴 작업이 일의 성격에 맞는 모델로 뜨는지 본다. rex 는 받은 인자를 적는 가짜다. pi 는 부르지 않는다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-model-"))), log = path.join(tmp, "runs");
Object.assign(process.env, { HOME: path.join(tmp, "user"), SIDE_HOME: path.join(tmp, "side"), REX_BLOCK: "block:me", REX_BIN_DIR: tmp });
delete process.env.SIDE_CARD; delete process.env.AGENT_MODEL_ROLES;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
fs.writeFileSync(path.join(tmp, "rex"), `#!/bin/sh
case "$1 $5" in
  "ls "*) echo '{"sessions":[{"session_id":"s"}]}' ;;
  "api session.view") echo '{"windows":[{"window_id":"w","layers":[{"blocks":[{"block_id":"block:me"}]}]}]}' ;;
  "run "*) for a in "$@"; do printf '%s\\0' "$a"; done >> '${log}'; printf '\\n\\0' >> '${log}'; echo '{"block_ids":["block:new"]}' ;;
  *) echo '{}' ;;
esac
`, { mode: 0o755 });
const stub = "export const matchesKey = () => false, isKeyRelease = () => false; export class Text {} export class MouseRegion {}";
registerHooks({ resolve: (name, ctx, next) => (name === "@earendil-works/pi-tui" ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : next(name, ctx)) });
const { default: workSide } = await import("./extensions/work-side.ts");
const cards = await import("../tools/side/cards.mjs");
let tool;
await workSide({ on() {}, registerShortcut() {}, registerMessageRenderer() {}, registerCommand() {}, registerTool: (d) => (tool = d) });

// 띄운 pi 마다 [모델, 추론 강도]. 옵션이 없으면 undefined 다.
const runs = () => { const all = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n\0").filter(Boolean).map((l) => l.split("\0")) : []; fs.rmSync(log, { force: true }); return all.map((a) => ["--model", "--thinking"].map((o) => (a.includes(o) ? a[a.indexOf(o) + 1] : undefined))); };
const ALL = ["anthropic/claude-haiku-5-5", "anthropic/claude-sonnet-5-6", "anthropic/claude-opus-5-6", "openai-codex/gpt-6-luna", "openai-codex/gpt-6.1-terra", "openai-codex/gpt-6.2-sol"];
async function start(main, tasks, has = ALL) {
  const [provider, ...id] = (main ?? "").split("/"), model = main ? { provider, id: id.join("/") } : undefined;
  const modelRegistry = { find: (p, i) => (has.includes(`${p}/${i}`) ? { provider: p, id: i } : undefined), hasConfiguredAuth: () => true };
  const { content } = await tool.execute("t", { action: "start", tasks: tasks.map((t) => ({ title: "가", prompt: "나", ...t })) }, null, null, { cwd: tmp, model, modelRegistry });
  return content[0].text;
}
const each = ["find", "build", "risky-build", "judge"].map((work) => ({ work }));
const NONE = [undefined, undefined];

test("클로드 대화가 맡기면 일의 성격마다 정한 클로드 모델과 강도로 뜨고, 결과 글과 작업 파일에 남는다", async () => {
  const text = await start("anthropic/claude-opus-5-6", each);
  assert.deepEqual(runs(), [["anthropic/claude-haiku-5-5", "medium"], ["anthropic/claude-sonnet-5-6", "medium"], ["anthropic/claude-opus-5-6", "medium"], ["anthropic/claude-opus-5-6", "high"]]);
  assert.match(text, /find → anthropic\/claude-haiku-5-5:medium · 가\n.*build → anthropic\/claude-sonnet-5-6:medium · 가\n.*risky-build → anthropic\/claude-opus-5-6:medium · 가\n.*judge → anthropic\/claude-opus-5-6:high · 가$/);
  assert.deepEqual(cards.list().map((c) => `${c.work} ${c.model} ${c.thinking}`).sort(), ["build anthropic/claude-sonnet-5-6 medium", "find anthropic/claude-haiku-5-5 medium", "judge anthropic/claude-opus-5-6 high", "risky-build anthropic/claude-opus-5-6 medium"]);
});

test("GPT 대화가 맡기면 GPT 모델로 뜬다", async () => {
  await start("openai-codex/gpt-6.2-sol", each);
  assert.deepEqual(runs(), [["openai-codex/gpt-6-luna", "medium"], ["openai-codex/gpt-6.1-terra", "medium"], ["openai-codex/gpt-6.2-sol", "medium"], ["openai-codex/gpt-6.2-sol", "high"]]);
});

test("칸을 비우면 모델과 강도를 주지 않는다", async () => {
  assert.match(await start("anthropic/claude-opus-5-6", [{}, { work: "" }]), /pi 기본 모델 · 가\n.*pi 기본 모델 · 가$/);
  assert.deepEqual(runs(), [NONE, NONE]);
});

test("맡긴 대화의 provider 를 먼저 쓴다. 없으면 같은 회사의 표 provider, 그것도 없으면 맡긴 대화의 모델이다", async () => {
  await start("devin/claude-opus-5-5", [{ work: "find" }, { work: "build" }], [...ALL, "devin/claude-haiku-5-5"]);
  assert.deepEqual(runs(), [["devin/claude-haiku-5-5", "medium"], ["anthropic/claude-sonnet-5-6", "medium"]]);
  await start("devin/gpt-6-1-sol", [{ work: "judge" }], [...ALL, "devin/gpt-6-2-sol"]);
  assert.deepEqual(runs(), [["devin/gpt-6-2-sol", "high"]]);
  assert.match(await start("devin/claude-opus-5-5", [{ work: "judge" }], []), /devin\/claude-opus-5-5:high \(표의 모델을 쓸 수 없어 이 대화의 모델\)/);
  assert.deepEqual(runs(), [["devin/claude-opus-5-5", "high"]]);
});

test("맡긴 대화가 클로드도 GPT 도 아니면 비운 것과 같이 뜨고 그 사실을 적는다", async () => {
  for (const main of ["xai/grok-4-7", null]) {
    assert.match(await start(main, [{ work: "judge" }]), /pi 기본 모델 \(이 대화의 모델이 클로드도 GPT 도 아니다\) · 가$/);
    assert.deepEqual(runs(), [NONE]);
  }
});

test("잘못된 값이 하나라도 있으면 아무 작업도 만들지 않는다", async () => {
  const before = cards.list().length;
  for (const work of ["opus", "constructor", 3]) await assert.rejects(start("anthropic/claude-opus-5-6", [{ work: "find" }, { work }]), /work/);
  assert.equal(cards.list().length, before); assert.deepEqual(runs(), []);
});

test("다시 띄울 때 대화가 아직 없으면 저장한 모델을 주고, 대화가 있으면 주지 않는다. pi 가 대화에 적힌 모델을 잇고 사용자가 바꾼 모델도 그대로다", async () => {
  await start("anthropic/claude-opus-5-6", [{ title: "다시", work: "find" }]); runs();
  const c = cards.list().find((x) => x.title === "다시");
  cards.launch(cards.finish(c), "s"); await cards.say({ ...cards.load(c.id), launched: 1 }, "이어서", "s");
  assert.deepEqual(runs(), [["anthropic/claude-haiku-5-5", "medium"], ["anthropic/claude-haiku-5-5", "medium"]]);
  const dir = path.join(tmp, "user/.pi/agent/sessions/--x--"); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `1_${c.session}.jsonl`), "");
  cards.launch(cards.load(c.id), "s"); assert.deepEqual(runs(), [NONE]);
  assert.equal(cards.load(c.id).model, "anthropic/claude-haiku-5-5");
});

test("모델이 적히지 않은 옛 작업 파일과 데스크에서 바로 맡긴 작업은 두 옵션 없이 뜬다", () => {
  cards.launch(cards.save({ id: "old", session: "old", title: "옛일", prompt: "x", cwd: tmp, project: tmp, chief: null, created: 1 }), "s");
  cards.start({ title: "n", prompt: "n", cwd: tmp }, "s");
  assert.deepEqual(runs(), [NONE, NONE]);
});

test("도구가 받는 값과 표의 값이 같고, 표의 모든 칸에 두 회사의 모델과 강도가 있다", () => {
  const table = JSON.parse(fs.readFileSync(new URL("./model-roles.json", import.meta.url), "utf8")).tasks;
  assert.deepEqual(tool.parameters.properties.tasks.items.properties.work.enum, Object.keys(table));
  for (const row of Object.values(table)) { assert.match(row.anthropic, /^anthropic\/claude-.+:(medium|high)$/); assert.match(row.openai, /^openai-codex\/gpt-.+:(medium|high)$/); }
});
