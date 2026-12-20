// node --test pi/test_plan_graph.mjs
// pi 도구 plan_graph 가 계획을 만들고 고치는 규칙, 화면에 그리는 줄, 세션에서 되살리는 값을 본다.
import assert from "node:assert/strict";
import test from "node:test";
import register, { applyPlan, checklistLines, lastPlan, readyIds, spinFrame, summary } from "./extensions/plan-graph.ts";

const NODES = [
  { id: "N1", name: "DB 스키마" },
  { id: "N2", name: "취소 API", depends_on: ["N1"], done_when: "30분 안에는 취소된다" },
  { id: "N3", name: "재고 복구", depends_on: ["N2"] },
  { id: "N7", name: "통합 검증", depends_on: ["N3"] },
];

test("선언하면 모든 노드가 TODO 로 시작한다", () => {
  const plan = applyPlan(null, { title: "주문 취소", nodes: NODES });
  assert.equal(plan.title, "주문 취소");
  assert.deepEqual(plan.nodes.map((n) => [n.id, n.st, n.deps]), [["N1", "TODO", []], ["N2", "TODO", ["N1"]], ["N3", "TODO", ["N2"]], ["N7", "TODO", ["N3"]]]);
  assert.equal(plan.nodes[1].ac, "30분 안에는 취소된다");
});

test("선행 노드가 모두 PASS 인 TODO 노드만 Ready 다", () => {
  let plan = applyPlan(null, { nodes: NODES });
  assert.deepEqual(readyIds(plan), ["N1"]);
  plan = applyPlan(plan, { update: [{ id: "N1", status: "UNVERIFIED" }] });
  assert.deepEqual(readyIds(plan), [], "구현만 끝난 노드는 의존성을 풀지 못한다");
  plan = applyPlan(plan, { update: [{ id: "N1", status: "PASS", evidence: "마이그레이션 테스트 통과" }] });
  assert.deepEqual(readyIds(plan), ["N2"]);
  assert.equal(plan.nodes[0].ev, "마이그레이션 테스트 통과");
});

test("update 는 적은 칸만 바꾼다", () => {
  let plan = applyPlan(null, { nodes: NODES });
  plan = applyPlan(plan, { update: [{ id: "N2", status: "FAIL", evidence: "통합 테스트 1개 실패" }] });
  plan = applyPlan(plan, { update: [{ id: "N2", status: "WORKING" }] });
  assert.equal(plan.nodes[1].st, "WORKING");
  assert.equal(plan.nodes[1].ev, "통합 테스트 1개 실패");
  assert.equal(plan.nodes[1].name, "취소 API");
});

test("잘못된 계획은 거절한다", () => {
  assert.throws(() => applyPlan(null, {}), /nodes|update|clear/);
  assert.throws(() => applyPlan(null, { update: [{ id: "N1", status: "PASS" }] }), /계획이 없다/);
  assert.throws(() => applyPlan(null, { nodes: [{ id: "N1", name: "a" }, { id: "N1", name: "b" }] }), /겹친다/);
  assert.throws(() => applyPlan(null, { nodes: [{ id: "N1", name: "a", depends_on: ["N9"] }] }), /N9/);
  assert.throws(() => applyPlan(null, { nodes: [{ id: "N1", name: "a", depends_on: ["N2"] }, { id: "N2", name: "b", depends_on: ["N1"] }] }), /순환/);
  assert.throws(() => applyPlan(applyPlan(null, { nodes: NODES }), { update: [{ id: "N9", status: "PASS" }] }), /N9/);
});

test("clear 는 계획을 지운다", () => {
  assert.equal(applyPlan(applyPlan(null, { nodes: NODES }), { clear: true }), null);
});

test("요약은 판정별 노드를 말한다", () => {
  let plan = applyPlan(null, { title: "주문 취소", nodes: NODES });
  plan = applyPlan(plan, { update: [{ id: "N1", status: "PASS" }, { id: "N2", status: "PASS" }, { id: "N3", status: "FAIL" }] });
  assert.equal(summary(plan), "주문 취소: 2/4 PASS. FAIL: N3. 대기: N7.");
  assert.equal(summary(null), "계획이 없다.");
});

const plain = { fg: (_c, t) => t, bold: (t) => t };

test("결과 박스는 노드마다 상태 기호와 이름을 한 줄씩 그린다", () => {
  let plan = applyPlan(null, { title: "주문 취소", nodes: NODES });
  plan = applyPlan(plan, { update: [{ id: "N1", status: "PASS", evidence: "테스트 통과" }, { id: "N2", status: "WORKING" }, { id: "N3", status: "UNVERIFIED" }, { id: "N7", status: "FAIL" }] });
  assert.deepEqual(checklistLines(plan, plain), ["주문 취소 1/4", "✓ DB 스키마", "◐ 취소 API", "◔ 재고 복구", "✗ 통합 검증"]);
  assert.deepEqual(checklistLines(plan, plain, true).slice(0, 3), ["주문 취소 1/4", "✓ DB 스키마", "    증거: 테스트 통과"]);
  assert.deepEqual(checklistLines(plan, plain, true)[4], "    완료 조건: 30분 안에는 취소된다");
  assert.deepEqual(checklistLines(null, plain), ["계획을 지웠다"]);
});

function fakePi() {
  return { tools: [], handlers: {}, entries: [], renderers: {}, registerTool(def) { this.tools.push(def); }, on(name, fn) { this.handlers[name] = fn; },
    registerEntryRenderer(type, fn) { this.renderers[type] = fn; }, appendEntry(type, data) { this.entries.push([type, data]); } };
}
const result = (plan, toolName = "plan_graph") => ({ type: "message", message: { role: "toolResult", toolName, details: { plan } } });
const ctx = (branch = []) => ({ hasUI: false, sessionManager: { getBranch: () => branch } });

test("도구는 앞 결과의 계획을 이어 고치고 결과에 담는다", async () => {
  const pi = fakePi();
  register(pi);
  const tool = pi.tools[0];
  assert.equal(tool.name, "plan_graph");
  const res = await tool.execute("c1", { title: "주문 취소", nodes: NODES }, undefined, undefined, ctx());
  assert.match(res.content[0].text, /0\/4 PASS\. Ready: N1\./);
  assert.equal(res.details.plan.nodes.length, 4);
  const next = await tool.execute("c2", { update: [{ id: "N1", status: "PASS" }] }, undefined, undefined, ctx());
  assert.equal(next.details.plan.nodes[0].st, "PASS");
  const gone = await tool.execute("c3", { clear: true }, undefined, undefined, ctx());
  assert.equal(gone.details.plan, null);
});

const BOX = ["╭───────────────╮", "│ 주문 취소 0/4 │", "│ ○ DB 스키마   │", "│ ○ 취소 API    │", "│ ○ 재고 복구   │", "│ ○ 통합 검증   │", "╰───────────────╯"];

test("도구 줄은 짧게, 결과는 네모칸 체크리스트로 그린다", async () => {
  const pi = fakePi();
  register(pi);
  const tool = pi.tools[0];
  const res = await tool.execute("c1", { title: "주문 취소", nodes: NODES }, undefined, undefined, ctx());
  assert.deepEqual(tool.renderCall({ update: [{ id: "N1", status: "PASS" }, { id: "N2", evidence: "x" }] }, plain).render(80), ["plan_graph N1 PASS, N2 증거"]);
  assert.deepEqual(tool.renderCall({ nodes: NODES }, plain).render(80), ["plan_graph 선언 4개"]);
  assert.deepEqual(tool.renderResult(res, { expanded: false }, plain, {}).render(80), BOX);
  assert.deepEqual(tool.renderResult(res, { expanded: false }, plain, {}).render(12)[0], "╭──────────╮", "좁은 화면에서는 화면 폭에 맞춘다");
});

test("세션을 열면 그 가지의 마지막 계획을 되살린다", async () => {
  const a = applyPlan(null, { title: "주문 취소", nodes: NODES });
  const b = applyPlan(a, { update: [{ id: "N1", status: "PASS" }] });
  assert.equal(lastPlan([result(a), result(b), result(null, "bash")]), b);
  assert.equal(lastPlan([result(a), result(null)]), null);
  assert.equal(lastPlan([]), null);
  const pi = fakePi();
  register(pi);
  await pi.handlers.session_start({ reason: "resume" }, ctx([result(a), result(b)]));
  const next = await pi.tools[0].execute("c1", { update: [{ id: "N2", status: "WORKING" }] }, undefined, undefined, ctx());
  assert.equal(next.details.plan.nodes[1].st, "WORKING", "되살린 계획에 이어 고친다");
  await pi.handlers.session_tree({}, ctx([]));
  await assert.rejects(pi.tools[0].execute("c2", { update: [{ id: "N1", status: "PASS" }] }, undefined, undefined, ctx()), /계획이 없다/, "계획 없는 가지로 옮기면 비운다");
});

const card = (pi, i) => pi.renderers.plan_graph({ data: pi.entries[i][1] }, {}, plain)?.render(80) ?? [];

test("실행에서 계획이 바뀌면 살아 있는 카드 하나가 그 자리에서 바뀌고 진행 기호가 돈다", async () => {
  const pi = fakePi();
  register(pi);
  const tool = pi.tools[0];
  await pi.handlers.agent_start({});
  await pi.handlers.agent_end({});
  assert.equal(pi.entries.length, 0, "계획을 안 바꾼 실행은 남기지 않는다");
  await pi.handlers.agent_start({});
  await tool.execute("c1", { title: "주문 취소", nodes: NODES }, undefined, undefined, ctx());
  await tool.execute("c2", { update: [{ id: "N1", status: "WORKING" }] }, undefined, undefined, ctx());
  assert.equal(pi.entries.length, 1, "한 실행에 카드는 하나다");
  assert.ok(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"].includes(card(pi, 0)[2][2]), card(pi, 0)[2]);
  assert.notEqual(spinFrame(0), spinFrame(80), "80ms 마다 다음 글자다");
  await tool.execute("c3", { update: [{ id: "N1", status: "PASS" }] }, undefined, undefined, ctx());
  assert.equal(card(pi, 0)[1], "│ 주문 취소 1/4 │", "같은 카드가 새 계획을 그린다");
  await pi.handlers.agent_end({});
  assert.equal(pi.entries.length, 2);
  assert.deepEqual(card(pi, 1), [], "끝에 남긴 카드는 이 프로세스에서는 그리지 않는다");
  assert.equal(card(pi, 0)[2], "│ ✓ DB 스키마   │");

  await pi.handlers.agent_start({});
  await tool.execute("c4", { update: [{ id: "N2", status: "WORKING" }] }, undefined, undefined, ctx());
  assert.equal(pi.entries.length, 3, "다음 실행은 새 카드다");
  await pi.handlers.agent_end({});
  assert.deepEqual(card(pi, 0), [], "앞 실행의 카드는 지운다");
  assert.equal(pi.renderers.plan_graph({ data: pi.entries[0][1] }, {}, plain), undefined, "지운 카드는 빈 줄도 남기지 않는다");
  assert.equal(card(pi, 2)[3], "│ ◐ 취소 API    │", "멈추면 ◐ 로 선다");

  const kept = pi.renderers.plan_graph({ data: pi.entries[2][1] }, {}, plain);
  await pi.handlers.agent_start({});
  await pi.handlers.agent_end({});
  assert.equal(kept.render(80)[3], "│ ◐ 취소 API    │", "계획을 안 바꾼 실행은 카드를 그대로 둔다");
  await pi.handlers.agent_start({});
  await tool.execute("c5", { update: [{ id: "N2", status: "PASS" }] }, undefined, undefined, ctx());
  assert.deepEqual(kept.render(80), [], "이미 그린 앞 카드도 새 카드가 생기면 비운다");
  assert.equal(card(pi, 4)[3], "│ ✓ 취소 API    │");
});

test("세션을 다시 열면 마지막 실행 끝 카드 하나만 그린다", async () => {
  const pi = fakePi();
  register(pi);
  const plan = applyPlan(null, { title: "주문 취소", nodes: NODES });
  const entry = (data) => ({ type: "custom", customType: "plan_graph", data });
  const branch = [entry({ live: "old-1" }), entry({ plan, key: "old-1" }), entry({ live: "old-2" }), entry({ plan, key: "old-2" })];
  await pi.handlers.session_start({ reason: "resume" }, ctx(branch));
  const draw = (data) => pi.renderers.plan_graph({ data }, {}, plain)?.render(80);
  assert.equal(draw({ live: "old-2" }), undefined);
  assert.equal(draw({ plan, key: "old-1" }), undefined, "앞 실행의 카드는 그리지 않는다");
  assert.equal(draw({ plan, key: "old-2" })[1], "│ 주문 취소 0/4 │");
});

import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("watch 를 단 노드는 진행 로그의 완료 줄을 세어 이름 옆에 보인다", () => {
  const dir = mkdtempSync(join(tmpdir(), "pg-"));
  const log = join(dir, "progress.log");
  writeFileSync(log, "DONE a\nDONE b\nFAIL c\n");
  let plan = applyPlan(null, { title: "그림", nodes: [{ id: "G1", name: "확대 그림", status: "WORKING", watch: { file: log, total: 4 } }, { id: "G2", name: "넣기", depends_on: ["G1"] }] });
  assert.deepEqual(plan.nodes[0].w, { file: log, total: 4, match: "DONE" });
  const first = checklistLines(plan, plain);
  assert.match(first[1], /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] 확대 그림 2\/4$/, "덜 끝났으면 실행 중이 아니어도 기호가 돈다");
  appendFileSync(log, "DONE d\nDONE e\n");
  assert.equal(checklistLines(plan, plain)[1], "◐ 확대 그림 4/4", "다 끝나면 기호가 멈춘다");
  plan = applyPlan(plan, { update: [{ id: "G1", watch: { file: join(dir, "none.log"), total: 3, match: "OK" } }] });
  assert.equal(checklistLines(plan, plain)[1], "◐ 확대 그림", "로그가 없으면 숫자를 빼고 멈춘다");
});

test("세는 노드가 덜 끝났으면 쉬는 동안에도 화면을 다시 그린다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pg-"));
  const log = join(dir, "progress.log");
  writeFileSync(log, "DONE a\n");
  const pi = fakePi();
  register(pi);
  let widget = null;
  let renders = 0;
  const uiCtx = { hasUI: true, mode: "tui", sessionManager: { getBranch: () => [] }, ui: { setWidget(key, factory) { widget = factory({ requestRender: () => renders++ }); } } };
  await pi.handlers.session_start({ reason: "startup" }, uiCtx);
  assert.deepEqual(widget.render(80), [], "빈 위젯은 화면에 줄을 더하지 않는다");
  await pi.tools[0].execute("c1", { nodes: [{ id: "G1", name: "확대 그림", status: "WORKING", watch: { file: log, total: 2 } }] }, undefined, undefined, uiCtx);
  await new Promise((r) => setTimeout(r, 450));
  assert.ok(renders >= 2, `덜 끝났으면 다시 그린다: ${renders}`);
  appendFileSync(log, "DONE b\n");
  await new Promise((r) => setTimeout(r, 450));
  const settled = renders;
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(renders, settled, "다 끝나면 다시 그리지 않는다");
  await pi.handlers.session_shutdown?.({}, uiCtx);
});

test("살아 있는 카드가 도는 동안에는 작업 줄을 숨기고 실행이 끝나면 되살린다", async () => {
  const pi = fakePi();
  register(pi);
  const calls = [];
  const uiCtx = { hasUI: true, mode: "tui", sessionManager: { getBranch: () => [] }, ui: { setWidget() {}, setWorkingVisible: (v) => calls.push(v) } };
  await pi.handlers.session_start({ reason: "startup" }, uiCtx);
  await pi.handlers.agent_start({});
  assert.deepEqual(calls, [], "계획이 없으면 작업 줄을 건드리지 않는다");
  await pi.tools[0].execute("c1", { title: "주문 취소", nodes: NODES }, undefined, undefined, uiCtx);
  await pi.tools[0].execute("c2", { update: [{ id: "N1", status: "WORKING" }] }, undefined, undefined, uiCtx);
  assert.deepEqual(calls, [false]);
  await pi.handlers.agent_end({});
  assert.deepEqual(calls, [false, true]);
  await pi.handlers.session_shutdown?.({}, uiCtx);
});
