// node --test pi/test_lean_start.mjs
import assert from "node:assert/strict";
import test from "node:test";
import leanStart, { HIDDEN_SKILLS } from "./extensions/lean-start.ts";

const PKG = "/x/node_modules/@nredd/pi-computer-use/src/index.ts";
const COMPUTER = ["find_roots", "act_ui"];

// branch 는 대화 기록, active 는 pi 가 기록에서 되살린 도구다. allow 는 --tools 로 고른 이름이다.
function mount({ pkg = true, branch = [], active, allow } = {}) {
  const h = {};
  const tools = new Map();
  const add = (name, path) => (!allow || allow.includes(name)) && tools.set(name, { name, sourceInfo: { path } });
  for (const name of ["read", "web_enable", "web_search"]) add(name, "/x/other.ts");
  if (pkg) for (const name of COMPUTER) add(name, PKG);
  const state = { active: active ?? [...tools.keys()].filter((n) => n !== "web_search"), defs: {} };
  const ctx = { sessionManager: { getBranch: () => branch } };
  leanStart({
    on: (n, f) => (h[n] = f),
    getAllTools: () => [...tools.values()],
    getActiveTools: () => [...state.active],
    setActiveTools: (names) => (state.active = names.filter((n) => tools.has(n))),
    registerTool: (def) => {
      state.defs[def.name] = def;
      assert.equal(def.defaultActive, false);
      add(def.name, "/x/lean-start.ts");
    },
  });
  return { h, state, branch, start: () => h.session_start({}, ctx), tree: () => h.session_tree({}, ctx) };
}
const sys = (added, removed = []) => ({
  type: "message",
  message: { role: "system", toolsAdded: added.map((name) => ({ name })), toolsRemoved: removed.map((name) => ({ name })) },
});

test("새 대화에는 켜는 도구만 있고, 부르면 켜지며 남의 도구는 그대로다", async () => {
  const { state, start } = mount();
  start();
  assert.deepEqual(state.active, ["read", "web_enable", "computer_enable"]);
  state.active.push("web_search");
  await state.defs.computer_enable.execute();
  assert.deepEqual(state.active, ["read", "web_enable", "computer_enable", "web_search", ...COMPUTER]);
});

test("켠 대화를 이어 열면 순서까지 그대로다", () => {
  const active = ["read", "computer_enable", "web_enable", ...COMPUTER, "web_search"];
  const { state, start } = mount({ active, branch: [sys(["read", "computer_enable", "web_enable"]), sys([...COMPUTER, "web_search"])] });
  start();
  assert.deepEqual(state.active, active);
});

test("켜지 않은 대화를 이어 열면 꺼져 있다", () => {
  const { state, start } = mount({ branch: [sys(["read", "web_enable", "computer_enable"])] });
  start();
  assert.deepEqual(state.active, ["read", "web_enable", "computer_enable"]);
});

test("켜기 전 갈래로 돌아가면 꺼진다", () => {
  const { state, start, tree, branch } = mount({ branch: [sys(["read", "computer_enable"]), sys(COMPUTER)] });
  start();
  assert.ok(state.active.includes("act_ui"));
  branch.pop();
  tree();
  assert.ok(!state.active.includes("act_ui"));
});

test("확장이 없던 때의 대화는 도구를 둔 채 켜는 도구를 더하지 않는다", () => {
  const { state, start } = mount({ branch: [sys(["read", "web_enable", ...COMPUTER])] });
  start();
  assert.deepEqual(state.active, ["read", "web_enable", ...COMPUTER]);
});

test("패키지가 없으면 켜는 도구도 보이지 않는다", () => {
  for (const active of [undefined, ["read", "web_enable", "computer_enable"]]) {
    const { state, start } = mount({ pkg: false, active, branch: active && [sys(active)] });
    start();
    assert.deepEqual(state.active, ["read", "web_enable"]);
  }
});

test("--tools 로 고른 도구는 끄지 않는다", () => {
  const { state, start } = mount({ allow: ["read", "find_roots"] });
  start();
  assert.deepEqual(state.active, ["read", "find_roots"]);
});

test("숨긴 스킬만 목록에서 빠지고 원래 목록은 그대로다", () => {
  const { h } = mount();
  const skills = [{ name: "shorts" }, { name: HIDDEN_SKILLS[0] }];
  const options = { skills };
  h.before_agent_start({ systemPromptOptions: options });
  assert.deepEqual(options.skills, [{ name: "shorts" }]);
  assert.equal(skills.length, 2);
  h.before_agent_start({ systemPromptOptions: {} });
});
