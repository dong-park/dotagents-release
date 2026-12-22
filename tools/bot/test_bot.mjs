// 실행: node --test tools/bot/test_bot.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "bot.mjs");
// 바깥 환경을 지운다. 봇 터미널이나 Rex 블록 안에서 돌려도 결과가 같다.
// 모델 역할·한도 상태와 로그인 열쇠도 지운다. 일꾼 모델 고르기가 이 기기의 것을 읽지 않는다.
const OUTSIDE = ["BOT_ID", "BOT_ROOT", "BOT_TERM", "BOT_GH", "BOT_PI", "REX_BLOCK", "PI_CODING_AGENT_DIR",
  "AGENT_MODEL_ROLES", "AGENT_MODEL_ROLE", "AGENT_MODEL_AUTHOR", "AGENT_MODEL_REPORT", "AGENT_MODEL_STATE_DIR", "ANTHROPIC_API_KEY", "PI_PROVIDER", "PI_MODEL"];
const cleanEnv = (extra) => { const env = { ...process.env, BOT_BOARD: "demo-user/9" }; for (const k of OUTSIDE) delete env[k]; return { ...env, ...extra }; };

function world() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-test-")));
  const env = cleanEnv({ HOME: home, BOT_ROOT: path.join(home, "agents"), PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent") });
  env.BOT_TERM = path.join(home, "term-stub");
  fs.writeFileSync(env.BOT_TERM, "#!/bin/sh\necho '{\"terminals\":[]}'\n", { mode: 0o755 });
  const run = (args, cwd = home) => execFileSync("node", [BOT, ...args], { env, cwd, encoding: "utf8" });
  const bad = (args, cwd = home) => spawnSync("node", [BOT, ...args], { env, cwd, encoding: "utf8" });
  const concurrent = (args) => new Promise((resolve, reject) => {
    const child = spawn("node", [BOT, ...args], { env, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr)));
  });
  return { home, root: env.BOT_ROOT, env, run, bad, concurrent };
}

test("new 는 봇 폴더와 파일을 만들고 git 에 남긴다", () => {
  const w = world();
  const home = w.run(["new", "demo-help", "--name", "데모 제보 봇", "--purpose", "데모 제보를 묶어 답한다."]).trim();
  assert.equal(home, path.join(w.root, "demo-help"));
  for (const f of ["bot.json", "SOUL.md", "MEMORY.md", "AGENTS.md", "CLAUDE.md", ".git"]) assert.ok(fs.existsSync(path.join(home, f)), f);
  assert.match(fs.readFileSync(path.join(home, "SOUL.md"), "utf8"), /데모 제보를 묶어 답한다/);
  assert.equal(fs.readFileSync(path.join(home, "CLAUDE.md"), "utf8"), "@AGENTS.md\n");
  const list = JSON.parse(w.run(["list", "--json"]));
  assert.deepEqual(list.bots.map((b) => [b.id, b.name, b.agent]), [["demo-help", "데모 제보 봇", "pi"]]);
  assert.ok(list.agents.includes("pi") && list.agents.includes("claude"));
  assert.equal(w.bad(["new", "demo-help"]).status, 1);
  assert.equal(w.bad(["new", "Bad Id"]).status, 1);
  assert.equal(w.bad(["new", "x", "--agent", "nope"]).status, 1);
});

test("argv 는 에이전트마다 다른 실행 인자를 내고 이름과 기억을 싣는다", () => {
  const w = world();
  w.run(["new", "b", "--name", "시험 봇", "--model", "anthropic/claude-haiku-5-5"]);
  w.run(["memory", "add", "b", "암호 낱말은 은행나무다"]);
  const pi = JSON.parse(w.run(["argv", "b", "--json"]));
  assert.equal(pi.folder, path.join(w.root, "b"));
  assert.deepEqual(pi.argv.slice(0, 4), ["pi", "--model", "anthropic/claude-haiku-5-5", "--append-system-prompt"]);
  const preamble = fs.readFileSync(pi.argv[4], "utf8");
  assert.match(preamble, /네 이름은 시험 봇이다/);
  assert.match(preamble, /암호 낱말은 은행나무다/);
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--session", "abc", "--json"])).argv.slice(-2), ["--session", "abc"]);

  w.run(["set", "b", "agent=claude"]);
  const claude = JSON.parse(w.run(["argv", "b", "--session", "abc", "--json"]));
  assert.equal(claude.argv[0], "claude");
  assert.equal(claude.argv[1], "--append-system-prompt", "claude 모델은 아직 안 골랐다");
  assert.match(claude.argv[2], /은행나무/);
  assert.deepEqual(claude.argv.slice(-2), ["--resume", "abc"]);
});

test("시작 지침에는 최근 기억 150개를 넣고 원본은 그대로 둔다", () => {
  const w = world();
  const home = w.run(["new", "b"]).trim(), file = path.join(home, "MEMORY.md");
  const original = "# Memory\n\n" + Array.from({ length: 151 }, (_, i) => `- 기억 ${i + 1}\n`).join("\n");
  fs.writeFileSync(file, original);
  const { argv } = JSON.parse(w.run(["argv", "b", "--json"]));
  const prompt = fs.readFileSync(argv[2], "utf8");
  assert.doesNotMatch(prompt, /^- 기억 1$/m);
  assert.match(prompt, /^- 기억 2$/m);
  assert.match(prompt, /^- 기억 151$/m);
  assert.equal((prompt.match(/^- 기억 \d+$/gm) ?? []).length, 150);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("모델과 생각 깊이는 에이전트마다 따로 남는다", () => {
  const w = world();
  const home = w.run(["new", "b", "--model", "anthropic/claude-haiku-5-5"]).trim();
  w.run(["set", "b", "thinking=low"]);
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--json"])).argv.slice(0, 5), ["pi", "--model", "anthropic/claude-haiku-5-5", "--thinking", "low"]);
  // 에이전트와 함께 준 모델은 새 에이전트의 것이다.
  const cc = JSON.parse(w.run(["set", "b", "agent=claude", "model=opus", "thinking=xhigh"]));
  assert.deepEqual([cc.agent, cc.model, cc.thinking], ["claude", "opus", "xhigh"]);
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--json"])).argv.slice(0, 5), ["claude", "--model", "opus", "--effort", "xhigh"]);
  // 돌아오면 쓰던 값이 남아 있다. 다른 에이전트로 한 번만 열어도 그 에이전트의 값을 쓴다.
  const pi = JSON.parse(w.run(["set", "b", "agent=pi"]));
  assert.deepEqual([pi.model, pi.thinking], ["anthropic/claude-haiku-5-5", "low"]);
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--agent", "claude", "--json"])).argv.slice(0, 3), ["claude", "--model", "opus"]);
  assert.equal(JSON.parse(w.run(["set", "b", "model=", "thinking="])).model, null);
  assert.equal(w.bad(["set", "b", "thinking=huge"]).status, 1);
  // 예전 bot.json 의 model 한 칸도 읽는다.
  fs.writeFileSync(path.join(home, "bot.json"), JSON.stringify({ name: "b", agent: "pi", model: "old/model" }));
  assert.equal(JSON.parse(w.run(["show", "b"])).model, "old/model");
  assert.equal(JSON.parse(w.run(["set", "b", "agent=claude"])).model, null);
  assert.equal(JSON.parse(w.run(["set", "b", "agent=pi"])).model, "old/model");
});

test("출력 스타일은 템플릿에서 고르고 지침에 실린다", () => {
  const w = world();
  const styles = JSON.parse(w.run(["styles", "--json"])).styles;
  assert.deepEqual(styles.map((s) => s.id), ["easy", "brief", "report", "ai", "me"]);
  assert.ok(styles.every((s) => s.label && s.note));
  w.run(["new", "b"]);
  const preamble = () => fs.readFileSync(JSON.parse(w.run(["argv", "b", "--json"])).argv.at(-1), "utf8");
  assert.equal(JSON.parse(w.run(["show", "b"])).style, null);
  assert.doesNotMatch(preamble(), /## 출력 스타일/);
  assert.equal(JSON.parse(w.run(["set", "b", "style=brief"])).style, "brief");
  assert.match(preamble(), /## 출력 스타일: 짧게/);
  // ai 와 me 는 voice 스킬의 말투 파일을 그대로 싣는다.
  w.run(["set", "b", "style=ai"]);
  assert.match(preamble(), /인격: AI 자신/);
  assert.equal(w.bad(["set", "b", "style=shouty"]).status, 1);
  assert.equal(JSON.parse(w.run(["set", "b", "style="])).style, null);
  assert.doesNotMatch(preamble(), /## 출력 스타일/);
});

test("봇 창이 그리는 블록의 사용법이 지침에 실린다", () => {
  const w = world();
  w.run(["new", "b"]);
  const preamble = fs.readFileSync(JSON.parse(w.run(["argv", "b", "--json"])).argv.at(-1), "utf8");
  assert.match(preamble, /## 화면에 그리기[\s\S]*```mermaid[\s\S]*```map/);
  assert.match(preamble, /"places"/);
});

test("얼굴은 set avatar 로 고르고, 모르는 값은 버리고, 비우면 자동 얼굴로 돌아간다", () => {
  const w = world();
  w.run(["new", "b"]);
  assert.equal(JSON.parse(w.run(["show", "b"])).avatar, null);
  const set = (v) => JSON.parse(w.run(["set", "b", `avatar=${v}`])).avatar;
  assert.deepEqual(set('{"shape":"pill","color":"teal","fill":"solid","eyes":"calm","eyeColor":"mint"}'), { shape: "pill", color: "teal", fill: "solid", eyes: "calm", eyeColor: "mint" });
  assert.deepEqual(set('{"shape":"star","color":"#ff8800","eyes":1,"x":"y"}'), { color: "#ff8800" }, "unknown keys and values are dropped, hex colours kept");
  assert.equal(JSON.parse(w.run(["list", "--json"])).bots[0].avatar.color, "#ff8800");
  assert.equal(w.bad(["set", "b", "avatar={"]).status, 1);
  assert.equal(set(""), null);
  assert.equal(set('{"shape":"nope"}'), null, "nothing known left means the automatic face");
  assert.equal(w.bad(["set", "b", "emoji=x"]).status, 1);
});

test("models 는 에이전트가 내놓는 목록을 같은 모양으로 낸다", () => {
  const w = world();
  const stub = path.join(w.home, "pi-stub");
  fs.writeFileSync(stub, "#!/bin/sh\nprintf 'provider   model   context  max-out\\nanthropic  claude-haiku-5-5  1M  128K\\nopencode-go  kimi-k3  256K  32K\\n'\n", { mode: 0o755 });
  const env = { ...w.env, BOT_PI: stub };
  const pi = JSON.parse(execFileSync("node", [BOT, "models", "pi", "--json"], { env, encoding: "utf8" }));
  assert.deepEqual(pi.models, [{ id: "anthropic/claude-haiku-5-5", note: "1M" }, { id: "opencode-go/kimi-k3", note: "256K" }]);
  assert.ok(pi.thinking.includes("xhigh"));
  const cc = JSON.parse(w.run(["models", "claude", "--json"]));
  assert.ok(cc.models.some((m) => m.id === "opus") && cc.thinking.includes("max") && !cc.thinking.includes("off"));
  const none = JSON.parse(execFileSync("node", [BOT, "models", "pi", "--json"], { env: { ...env, BOT_PI: "/no/such/pi" }, encoding: "utf8" }));
  assert.deepEqual([none.models, typeof none.error], [[], "string"]);
});

test("memory add 와 forget 은 한 줄씩 바꾸고 커밋을 남긴다", () => {
  const w = world();
  const home = w.run(["new", "b"]).trim();
  const line = w.run(["memory", "add", "b", "PR 제목은 한국어로 쓴다"]).trim();
  assert.match(line, /^- \d{4}-\d{2}-\d{2} PR 제목은 한국어로 쓴다$/);
  w.run(["memory", "add", "답글은 승인한 뒤에만 올린다"], home); // 봇 폴더 안에서는 id 를 뺀다
  assert.equal(JSON.parse(w.run(["show", "b"])).memory_lines, 2);
  assert.equal(w.bad(["memory", "add", "b", "PR 제목은 한국어로 쓴다"]).status, 1, "같은 줄");
  assert.equal(w.bad(["memory", "add", "b", "x".repeat(301)]).status, 1, "너무 긴 줄");
  assert.equal(w.bad(["memory", "forget", "b", "--fact", "다"]).status, 1, "두 줄이 맞는다");
  assert.ok(!fs.existsSync(path.join(home, ".bot", "lock")), "실패해도 잠금이 풀린다");
  w.run(["memory", "forget", "b", "--fact", "PR 제목"]);
  const text = fs.readFileSync(path.join(home, "MEMORY.md"), "utf8");
  assert.ok(!text.includes("PR 제목") && text.includes("승인한 뒤"));
  const history = JSON.parse(w.run(["history", "b", "--json"])).history;
  assert.deepEqual(history.map((h) => h.subject.slice(0, 9)), ["memory: -", "memory: +", "memory: +", "new: 봇을 만"]);
});

test("history 는 읽기 전용이고 save 로 남긴 뒤 revert 는 한 커밋을 되돌린다", () => {
  const w = world();
  const home = w.run(["new", "b"]).trim();
  w.run(["memory", "add", "b", "첫 줄"]);
  w.run(["memory", "add", "b", "둘째 줄"]);
  fs.appendFileSync(path.join(home, "SOUL.md"), "\n반말을 쓰지 않는다.\n");
  const extra = path.join(home, "unrelated.md");
  fs.writeFileSync(extra, "아직 커밋하지 않을 파일\n");
  execFileSync("git", ["-C", home, "add", "--", "unrelated.md"]);
  const git = (...args) => execFileSync("git", ["-C", home, ...args], { encoding: "utf8" });
  const soul = path.join(home, "SOUL.md");
  const before = [git("rev-parse", "HEAD"), git("diff", "--cached"), git("diff"), fs.readFileSync(soul, "utf8"), fs.readFileSync(extra, "utf8")];
  const history = JSON.parse(w.run(["history", "b", "--json"])).history;
  assert.deepEqual([git("rev-parse", "HEAD"), git("diff", "--cached"), git("diff"), fs.readFileSync(soul, "utf8"), fs.readFileSync(extra, "utf8")], before);
  assert.match(history[0].subject, /둘째 줄/);
  w.run(["save", "b", "말투를 고쳤다"]);
  assert.equal(JSON.parse(w.run(["history", "b", "--json"])).history[0].subject, "edit: 말투를 고쳤다");
  const second = history.find((h) => h.subject.includes("둘째 줄"));
  w.run(["revert", "b", second.sha]);
  const text = fs.readFileSync(path.join(home, "MEMORY.md"), "utf8");
  assert.ok(text.includes("첫 줄") && !text.includes("둘째 줄"));
  assert.match(JSON.parse(w.run(["history", "b", "--json"])).history[0].subject, /^Revert/);
  assert.equal(w.bad(["revert", "b", "zzzz"]).status, 1);
});

test("chats 는 두 에이전트의 기록을 새 것부터 모은다", () => {
  const w = world();
  const home = w.run(["new", "b"]).trim();
  const piDir = path.join(w.home, ".pi", "agent", "sessions", `--${home.slice(1).replaceAll("/", "-")}--`);
  fs.mkdirSync(piDir, { recursive: true });
  fs.writeFileSync(path.join(piDir, "2026-11-22T00-00-00-000Z_s1.jsonl"), [
    { type: "session", id: "s1", cwd: home },
    { type: "message", id: "m0", parentId: null, message: { role: "system", content: "" } },
    { type: "message", id: "m1", parentId: "m0", message: { role: "user", content: [{ type: "text", text: "제보를 묶어 줘" }] } },
    { type: "message", id: "mx", parentId: "m1", message: { role: "assistant", content: [{ type: "text", text: "버려진 가지" }] } },
    { type: "message", id: "m2", parentId: "m1", message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "ls reports\necho" } }] } },
    { type: "message", id: "m3", parentId: "m2", message: { role: "toolResult", content: [{ type: "text", text: "1.txt" }] } },
    { type: "message", id: "m4", parentId: "m3", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "reports/1.txt" } }] } },
    { type: "message", id: "m5", parentId: "m4", message: { role: "assistant", content: [{ type: "thinking", thinking: "…" }, { type: "text", text: "**묶음 3개**로 나눴습니다." }] } },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  fs.writeFileSync(path.join(piDir, "2026-11-22T00-00-01-000Z_empty.jsonl"), JSON.stringify({ type: "session", id: "empty" }) + "\n");
  const ccDir = path.join(w.home, ".claude", "projects", home.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(ccDir, { recursive: true });
  const cc = path.join(ccDir, "c1.jsonl");
  fs.writeFileSync(cc, [
    { type: "queue-operation" },
    { type: "user", message: { role: "user", content: "[첫 만남] 너는 방금 만들어졌다. 첫 만남 규칙대로 시작해." } },
    { type: "user", message: { role: "user", content: "알림 중복 원인을 찾아 줘" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "grep -r 알림 src" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "없음" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "재현하지 못했습니다." }] } },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  fs.utimesSync(cc, new Date(), new Date(Date.now() + 5000));
  // pi 대화 s1 은 터미널 t7(pi 4242)에서 열려 있다. 다른 폴더의 터미널 t8 은 세지 않는다.
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
case "$1" in
  ls) echo '{"terminals":[{"address":"t7","state":"live","cwd":"${home}","pid":4242},{"address":"t8","state":"live","cwd":"/tmp","pid":4343}]}' ;;
esac
`, { mode: 0o755 });
  const live = path.join(w.home, ".pi", "agent", "pi-sessions");
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(path.join(live, "4242.json"), JSON.stringify({ pid: 4242, id: "s1", cwd: home }));
  const chats = JSON.parse(w.run(["chats", "b", "--json"])).chats;
  // 대화 내용: 두 에이전트의 기록이 같은 모양으로 나온다. 터미널로도 찾는다.
  const viaTerminal = JSON.parse(w.run(["chat", "b", "--terminal", "t7", "--json"]));
  assert.deepEqual([viaTerminal.agent, viaTerminal.session, viaTerminal.title], ["pi", "s1", "제보를 묶어 줘"]);
  assert.deepEqual(viaTerminal.items.map((i) => [i.kind, i.text ?? i.list]), [
    ["user", "제보를 묶어 줘"], ["tools", ["bash ls reports", "read reports/1.txt"]], ["text", "**묶음 3개**로 나눴습니다."]]);
  assert.equal(viaTerminal.ask, null, "마지막이 질문이 아니다");
  // 기록이 사람에게 묻는 도구 호출로 끝나면 질문과 누를 키를 낸다.
  const asking = path.join(piDir, "2026-11-22T00-00-02-000Z_s2.jsonl");
  fs.writeFileSync(asking, [
    { type: "session", id: "s2", cwd: home },
    { type: "message", id: "a1", parentId: null, message: { role: "user", content: [{ type: "text", text: "고쳐 줘" }] } },
    { type: "message", id: "a2", parentId: "a1", message: { role: "assistant", content: [{ type: "toolCall", name: "ask_user", arguments: { title: "고치기", questions: [{ id: "how", type: "single", prompt: "누가 할까요?", options: [{ value: "bot", label: "봇이", recommended: true }, { value: "me", label: "직접", description: "번호만 알려 준다" }] }] } }] } },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const q = JSON.parse(w.run(["chat", "b", "--session", "s2", "--agent", "pi", "--json"])).ask;
  assert.deepEqual([q.title, q.questions[0].prompt, q.questions[0].options.map((o) => o.label)], ["고치기", "누가 할까요?", ["봇이", "직접"]]);
  assert.deepEqual([q.questions[0].type, q.how.next, q.how.submit, q.own], ["single", "down", ["enter"], { before: ["down", "down", "enter"], after: ["enter"] }]);
  fs.rmSync(asking);
  const cc1 = JSON.parse(w.run(["chat", "b", "--session", "c1", "--agent", "claude", "--json"]));
  assert.deepEqual(cc1.items.map((i) => [i.kind, i.text ?? i.list]), [
    ["user", "알림 중복 원인을 찾아 줘"], ["tools", ["Bash grep -r 알림 src"]], ["text", "재현하지 못했습니다."]]);
  assert.deepEqual(JSON.parse(w.run(["chat", "b", "--terminal", "t99", "--json"])).items, [], "아직 기록이 없는 터미널");
  assert.deepEqual(chats.map((c) => [c.agent, c.id, c.title, c.last, c.terminal]), [
    ["claude", "c1", "알림 중복 원인을 찾아 줘", "재현하지 못했습니다.", null],
    ["pi", "s1", "제보를 묶어 줘", "묶음 3개로 나눴습니다.", "t7"],
  ]);
  // 봇의 대화는 하나다. 깨어 있는 터미널이 있으면 그 대화다.
  const g = JSON.parse(w.run(["list", "--json", "--glance"])).bots[0].glance;
  assert.deepEqual([g.terminal, g.last, g.answered, g.tools, g.ask], ["t7", "묶음 3개로 나눴습니다.", true, [], null]);
  const awake = JSON.parse(w.run(["chat", "b", "--json"]));
  assert.deepEqual([awake.agent, awake.session, awake.terminal, awake.first, awake.items.length], ["pi", "s1", "t7", false, 3]);
  // 잠들어 있으면 지금 에이전트로 한 마지막 대화다. 이어 갈 때 그 기록을 쓴다.
  fs.writeFileSync(path.join(w.home, "term-stub"), "#!/bin/sh\necho '{\"terminals\":[]}'\n", { mode: 0o755 });
  const asleep = JSON.parse(w.run(["chat", "b", "--json"]));
  assert.deepEqual([asleep.agent, asleep.session, asleep.terminal], ["pi", "s1", null]);
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--continue", "--json"])).argv.slice(-2), ["--session", "s1"]);
  w.run(["set", "b", "agent=claude"]);
  assert.equal(JSON.parse(w.run(["chat", "b", "--json"])).session, "c1");
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--continue", "--json"])).argv.slice(-2), ["--resume", "c1"]);
});

test("대화의 사진: 기록에 든 그림과 글에 적힌 경로를 파일로 낸다", () => {
  const w = world();
  const home = w.run(["new", "b"]).trim();
  const piDir = path.join(w.home, ".pi", "agent", "sessions", `--${home.slice(1).replaceAll("/", "-")}--`);
  fs.mkdirSync(piDir, { recursive: true });
  // 1×1 PNG. 머리에서 크기를 읽는다.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
  const png2 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";
  const shot = path.join(w.home, "capture.png");
  fs.writeFileSync(shot, Buffer.from(png2, "base64"));
  fs.writeFileSync(path.join(piDir, "2026-11-22T00-00-00-000Z_s1.jsonl"), [
    { type: "session", id: "s1", cwd: home },
    { type: "message", id: "m1", parentId: null, message: { role: "user", content: [{ type: "text", text: "이 화면 좀 봐" }, { type: "image", data: png, mimeType: "image/png" }] } },
    { type: "message", id: "m2", parentId: "m1", message: { role: "assistant", content: [{ type: "text", text: `캡처는 ${shot} 이고 없는 것은 /tmp/없는사진.png 다` }] } },
    { type: "message", id: "m3", parentId: "m2", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: shot } }] } },
    { type: "message", id: "m4", parentId: "m3", message: { role: "toolResult", content: [{ type: "text", text: "읽었다" }, { type: "image", data: png, mimeType: "image/png" }] } },
    // 같은 경로를 다시 말해도 그림은 한 번만 그린다.
    { type: "message", id: "m5", parentId: "m4", message: { role: "assistant", content: [{ type: "text", text: `다시 ${shot} 이다` }] } },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const items = JSON.parse(w.run(["chat", "b", "--session", "s1", "--agent", "pi", "--json"])).items;
  // 도구가 본 사진은 앞에서 이미 그린 것과 같은 그림이라 따로 나오지 않는다.
  assert.deepEqual(items.map((i) => i.kind), ["user", "text", "tools", "text"]);
  // 사람이 붙인 사진은 .bot/images 로 꺼내고 크기를 잰다.
  const [mine] = items[0].images;
  assert.match(mine.name, /^[0-9a-f]{16}\.png$/);
  assert.ok(mine.path.startsWith(path.join(home, ".bot", "images", "")));
  assert.ok(fs.existsSync(mine.path));
  assert.deepEqual([mine.w, mine.h], [1, 1]);
  // 글에 적힌 경로는 있는 파일만. 없는 경로는 빠진다.
  assert.deepEqual(items[1].images.map((i) => i.path), [shot]);
  assert.deepEqual(items[1].images.map((i) => [i.w, i.h]), [[2, 2]]);
  // 같은 그림을 두 번 말해도 그림은 한 장뿐이다.
  assert.equal(items[3].images, undefined);
  assert.match(items[3].text, /다시 .*capture\.png 이다/);
  // 같은 그림을 다시 읽어도 파일은 하나다.
  assert.deepEqual(JSON.parse(w.run(["chat", "b", "--session", "s1", "--agent", "pi", "--json"])).items[0].images[0].path, mine.path);
  assert.deepEqual(fs.readdirSync(path.join(home, ".bot", "images")).length, 1);
});

test("대화가 없는 봇은 첫 만남부터 시작한다", () => {
  const w = world();
  w.run(["new", "b"]);
  const none = JSON.parse(w.run(["chat", "b", "--json"]));
  assert.deepEqual([none.session, none.terminal, none.first, none.items], [null, null, true, []]);
  const start = JSON.parse(w.run(["argv", "b", "--continue", "--json"]));
  assert.ok(!start.argv.includes("--session") && start.task.startsWith("[첫 만남]"));
});

test("첫 만남은 SOUL.md 에 일하는 방식이 생길 때까지다", () => {
  const w = world();
  const home = w.run(["new", "b", "--name", "시험 봇", "--purpose", "제보를 묶는다."]).trim();
  const first = JSON.parse(w.run(["argv", "b", "--json"]));
  assert.match(first.task, /^\[첫 만남\]/);
  assert.match(fs.readFileSync(first.argv.at(-1), "utf8"), /## 첫 만남/);
  assert.equal(JSON.parse(w.run(["argv", "b", "--session", "s", "--json"])).task, null, "이어 가는 대화에는 넣지 않는다");

  fs.writeFileSync(path.join(home, "SOUL.md"), "# 시험 봇\n\n제보를 묶는다.\n\n## 일하는 방식\n\n- 시험방을 본다.\n");
  assert.equal(w.run(["save", "b", "첫 만남에서 SOUL 을 썼다"]).trim(), "남겼다: 첫 만남에서 SOUL 을 썼다");
  assert.equal(w.run(["save", "b"]).trim(), "바뀐 것이 없다.");
  const later = JSON.parse(w.run(["argv", "b", "--json"]));
  assert.equal(later.task, null);
  assert.ok(!fs.readFileSync(later.argv.at(-1), "utf8").includes("## 첫 만남"));
  assert.equal(JSON.parse(w.run(["history", "b", "--json"])).history[0].subject, "edit: 첫 만남에서 SOUL 을 썼다");
});

test("봇을 모르면 까닭을 말하고 끝난다", () => {
  const w = world();
  const r = w.bad(["memory", "add", "혼자 있는 줄"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /어느 봇인지 모른다/);
});

test("방: 부른 봇에게만 전하고, 바쁜 봇은 미루고, 봇끼리는 4번까지다", () => {
  const w = world();
  const a = w.run(["new", "a", "--name", "가 봇"]).trim(), b = w.run(["new", "b", "--name", "나 봇"]).trim();
  for (const home of [a, b]) fs.writeFileSync(path.join(home, "SOUL.md"), "# SOUL\n\n## 역할\n시험\n");
  w.run(["room", "new", "r", "--name", "시험 방", "--members", "a,b"]);
  assert.equal(w.bad(["room", "new", "solo", "--members", "a"]).status, 1);
  // term 가짜: a 는 t1 에서 한가하고 b 는 꺼져 있다. 부른 것을 calls 에 남긴다.
  const calls = path.join(w.home, "calls");
  const stub = (state) => fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1" in
  ls) echo '{"terminals":[{"address":"t1","state":"live","cwd":"${a}","pid":1}]}' ;;
  get) echo '{"pid":1,"status":{"status":"${state}"}}' ;;
  run) echo '{"address":"t2"}' ;;
esac
`, { mode: 0o755 });
  stub("idle");
  const said = (...args) => JSON.parse(w.run(["room", "say", "r", "--json", ...args]));
  fs.writeFileSync(calls, "");
  const sends = () => fs.readFileSync(calls, "utf8").split("\n").filter((l) => /^(send|run) /.test(l));
  // 부르지 않은 말은 기록만 한다.
  assert.deepEqual([said("--from", "me", "다들 안녕").to, sends().length], [[], 0]);
  // 한가한 봇에게는 그 터미널로 보낸다. 꺼진 봇은 같은 말을 주며 켠다.
  assert.deepEqual(said("--from", "me", "@가 봇 원인을 찾아 줘").waiting, []);
  assert.match(sends().at(-1), /^send t1 \[방 시험 방 #2\] 주인: @가 봇 원인을 찾아 줘 \(답은 `bot room say r/);
  said("--from", "a", "찾았다. @나 봇 고쳐 줘");
  assert.match(sends().at(-1), /^run .*--cwd .*\/b .*\[방 시험 방 #3\] 가 봇: 찾았다/);
  // 일하는 봇에게는 끼어들지 않고 미뤘다가 한가해지면 전한다.
  stub("working");
  assert.deepEqual(said("--from", "b", "@가 봇 확인해 줘").waiting, ["a"]);
  assert.equal(JSON.parse(w.run(["room", "list", "--json"])).rooms[0].queued, 1);
  assert.deepEqual(JSON.parse(w.run(["room", "flush", "--json"])), { sent: 0, left: 1 });
  stub("idle");
  assert.deepEqual(JSON.parse(w.run(["room", "flush", "--json"])), { sent: 1, left: 0 });
  // 봇끼리 4번을 넘으면 기록만 한다. 주인이 말하면 다시 센다.
  said("--from", "a", "@나 봇 3"); said("--from", "b", "@가 봇 4");
  const fifth = said("--from", "a", "@나 봇 5");
  assert.deepEqual([fifth.hop, fifth.held, fifth.waiting], [5, true, []]);
  assert.equal(said("--from", "me", "@가 봇 계속해").hop, 0);
  const read = JSON.parse(w.run(["room", "read", "r", "--json"]));
  assert.deepEqual([read.log.length, read.log[2].name, read.members.map((m) => m.name)], [8, "가 봇", ["가 봇", "나 봇"]]);
  // 방에 든 봇은 방에서 말하는 법을 안다. 방은 봇 목록에 섞이지 않는다.
  assert.match(JSON.parse(w.run(["argv", "a", "--json"])).argv.join(" ") + fs.readFileSync(path.join(a, ".bot", "preamble.md"), "utf8"), /## 방[\s\S]*시험 방 \(id: r\)[\s\S]*bot room say/);
  assert.deepEqual(JSON.parse(w.run(["list", "--json"])).bots.map((x) => x.id), ["a", "b"]);
});

test("방 관리: 이름과 멤버를 바꾸고, 지우면 휴지통으로 간다. 주인만 한다", () => {
  const w = world();
  const a = w.run(["new", "a"]).trim();
  w.run(["new", "b"]); w.run(["new", "c"]);
  w.run(["room", "new", "r", "--name", "시험 방", "--members", "a,b"]);
  const room = () => JSON.parse(w.run(["room", "read", "r", "--json"]));
  w.run(["room", "set", "r", "name=새 이름", "members=a,b,c"]);
  assert.deepEqual([room().name, room().members.map((m) => m.id)], ["새 이름", ["a", "b", "c"]]);
  // 빠진 멤버에게 미뤄 둔 말도 버린다.
  fs.writeFileSync(path.join(w.root, ".rooms", "r", "queue.json"), JSON.stringify([{ n: 1, to: "c" }, { n: 1, to: "a" }]));
  w.run(["room", "set", "r", "members=a,b"]);
  assert.deepEqual(room().queued, [{ n: 1, to: "a" }]);
  for (const bad of [["members=a"], ["members=a,zz"], ["name="], ["color=red"]]) assert.equal(w.bad(["room", "set", "r", ...bad]).status, 1, bad.join());
  // 봇은 방을 바꾸거나 지우지 못한다.
  for (const args of [["room", "set", "r", "name=x"], ["room", "rm", "r"]]) assert.equal(w.bad(args, a).status, 1, args.join(" "));
  w.run(["room", "rm", "r"]);
  assert.deepEqual(JSON.parse(w.run(["room", "list", "--json"])).rooms, []);
  assert.equal(fs.readdirSync(path.join(w.root, ".trash")).filter((n) => n.startsWith("room-r-")).length, 1);
  assert.equal(w.bad(["room", "rm", "r"]).status, 1);
});

test("봇 삭제: 휴지통으로 옮기고 방과 보스에서 뺀다. 켜져 있으면 거절한다", () => {
  const w = world();
  const a = w.run(["new", "a"]).trim();
  w.run(["new", "b"]); w.run(["new", "c"]);
  w.run(["room", "new", "r", "--members", "a,b,c"]);
  w.run(["boss", "set", "c"]);
  assert.equal(w.bad(["rm", "c"], a).status, 1, "봇은 봇을 지우지 못한다");
  w.run(["rm", "c"]);
  assert.deepEqual(JSON.parse(w.run(["list", "--json"])).bots.map((x) => x.id), ["a", "b"]);
  assert.deepEqual(JSON.parse(w.run(["room", "read", "r", "--json"])).members.map((m) => m.id), ["a", "b"]);
  assert.equal(JSON.parse(w.run(["boss", "--json"])).boss, null);
  const trashed = fs.readdirSync(path.join(w.root, ".trash")).find((n) => n.startsWith("bot-c-"));
  assert.ok(trashed && fs.existsSync(path.join(w.root, ".trash", trashed, "SOUL.md")));
  // 켜져 있는 봇은 지우지 않는다.
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
case "$1" in
  ls) echo '{"terminals":[{"address":"t1","state":"live","cwd":"${a}","pid":1}]}' ;;
  get) echo '{"pid":1,"status":{"status":"idle"}}' ;;
esac
`, { mode: 0o755 });
  const r = w.bad(["rm", "a"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /켜져 있다/);
  assert.ok(fs.existsSync(a));
});

test("방: 겹치는 이름은 가장 긴 호출만 맞추고 따로 부르면 모두 맞춘다", () => {
  const w = world();
  w.run(["new", "short", "--name", "봇"]);
  w.run(["new", "long", "--name", "봇 2"]);
  w.run(["room", "new", "r", "--members", "short,long"]);
  const to = (text) => JSON.parse(w.run(["room", "say", "r", "--from", "me", "--json", text])).to;
  assert.deepEqual(to("@봇 2 확인해 줘"), ["long"]);
  assert.deepEqual(to("@봇 2, @봇 확인해 줘"), ["short", "long"]);
  assert.deepEqual(to("@longer 를 확인해 줘"), []);
  assert.deepEqual(to("@long, @long 다시 확인해 줘"), ["long"]);
});

test("방: 상태 변화 없이 재시도하고 동시에 재시도해도 성공한 말은 한 번만 보낸다", async () => {
  const w = world();
  const a = w.run(["new", "a"]).trim();
  w.run(["new", "b"]);
  w.run(["room", "new", "r", "--members", "a,b"]);
  const calls = path.join(w.home, "calls"), fail = path.join(w.home, "fail-send");
  fs.writeFileSync(fail, "");
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
case "$1" in
  ls) echo '{"terminals":[{"address":"t1","state":"live","cwd":"${a}","pid":1}]}' ;;
  get) echo '{"pid":1,"status":{"status":"idle"}}' ;;
  send)
    [ -f '${fail}' ] && exit 1
    sleep 0.2
    printf '%s\\n' "$3" >> '${calls}' ;;
esac
`, { mode: 0o755 });
  assert.deepEqual(JSON.parse(w.run(["room", "say", "r", "--json", "@a 확인"])).waiting, ["a"]);
  assert.deepEqual(JSON.parse(w.run(["room", "flush", "--json"])), { sent: 0, left: 1 });
  fs.unlinkSync(fail);
  const results = await Promise.all([w.concurrent(["room", "flush", "--json"]), w.concurrent(["room", "flush", "--json"])]);
  assert.equal(results.reduce((n, r) => n + r.sent, 0), 1);
  assert.equal(fs.readFileSync(calls, "utf8").trim().split("\n").length, 1);
  assert.equal(JSON.parse(w.run(["room", "list", "--json"])).rooms[0].queued, 0);
});

test("메인 보스: 제안은 대상 밖에 남고, 주인이 본 그 변경만 적용되고, 그것만 되돌린다", () => {
  const w = world();
  const a = w.run(["new", "a", "--name", "보스 봇"]).trim(), b = w.run(["new", "b", "--name", "일꾼 봇"]).trim();
  // 지금 봇이 쓰는 모양 그대로다: 제목 없는 첫 문단(역할), 일하는 방식, 하지 않는 일.
  const soul = "# 일꾼 봇\n\n제보를 묶는 봇이다.\n\n## 일하는 방식\n\n- 표로 답한다.\n\n## 하지 않는 일\n\n- 운영 DB 에 쓰지 않는다.\n";
  fs.writeFileSync(path.join(b, "SOUL.md"), soul);
  fs.writeFileSync(path.join(a, "SOUL.md"), "# 보스 봇\n\n보스다.\n\n## 일하는 방식\n\n- 짧게.\n");
  w.run(["save", "b", "soul"]); w.run(["save", "a", "soul"]);
  const env = w.env;
  const from = (cwd, args) => { try { return { status: 0, out: execFileSync("node", [BOT, ...args], { env, cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; } catch (e) { return { status: e.status, out: String(e.stderr) }; } };
  const pending = () => JSON.parse(from(w.home, ["soul", "proposals", "--json"]).out).proposals;
  const propose = (...extra) => from(a, ["soul", "propose", "b", "--section", "일하는 방식", "--reason", "답이 길다", ...extra]);

  // 보스가 없으면 아무도 제안하지 못한다. 지정과 해제는 봇 폴더에서 할 수 없다.
  assert.equal(propose("- 세 줄로 답한다.").status, 1);
  assert.match(from(b, ["boss", "set", "b"]).out, /주인만/);
  assert.equal(from(w.home, ["boss", "set", "a"]).status, 0);
  assert.equal(JSON.parse(from(w.home, ["list", "--json"]).out).boss, "a");
  // 보스 규칙은 보스의 머리말에만 붙는다. SOUL.md 에는 쓰지 않는다.
  from(w.home, ["argv", "a"]); from(w.home, ["argv", "b"]);
  assert.match(fs.readFileSync(path.join(a, ".bot", "preamble.md"), "utf8"), /## 메인 보스[\s\S]*bot soul propose[\s\S]*방의 말/);
  assert.doesNotMatch(fs.readFileSync(path.join(b, ".bot", "preamble.md"), "utf8"), /## 메인 보스/);

  // 보스가 아닌 봇, 보스 자신, 다른 절, 제목 줄이 든 본문, 사유 없는 제안은 거절한다.
  assert.equal(from(b, ["soul", "propose", "a", "--section", "일하는 방식", "--reason", "x", "y"]).status, 1);
  assert.equal(from(a, ["soul", "propose", "a", "--section", "일하는 방식", "--reason", "x", "y"]).status, 1);
  assert.equal(from(a, ["soul", "propose", "b", "--section", "하지 않는 일", "--reason", "x", "y"]).status, 1);
  assert.equal(propose("- 짧게.\n## 하지 않는 일\n없다").status, 1);
  assert.equal(from(a, ["soul", "propose", "b", "--section", "일하는 방식", "- 짧게."]).status, 1);
  assert.equal(pending().length, 0);

  // 제안해도 대상의 SOUL.md 와 저장소는 그대로다.
  assert.equal(propose("- 세 줄로 답한다.\n- 표는 꼭 필요할 때만 쓴다.").status, 0);
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul);
  assert.equal(execFileSync("git", ["-C", b, "status", "--porcelain"], { encoding: "utf8" }), "");
  const [p] = pending();
  assert.deepEqual([p.target, p.by, p.section, p.reason, p.before, p.stale], ["b", "a", "일하는 방식", "답이 길다", "- 표로 답한다.", null]);
  assert.deepEqual(p.diff.map((d) => d.op + d.text), ["-- 표로 답한다.", "+- 세 줄로 답한다.", "+- 표는 꼭 필요할 때만 쓴다."]);

  // 승인은 주인만 한다. 화면이 본 hash 와 다르면 적용하지 않는다.
  assert.match(from(a, ["soul", "apply", "1", "--hash", p.hash]).out, /주인만/);
  assert.equal(from(w.home, ["soul", "apply", "1", "--hash", "0000"]).status, 1);
  assert.equal(from(w.home, ["soul", "apply", "1"]).status, 1);
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul);
  // 대상 폴더에 저장 안 된 다른 변경이 있어도 승인한 변경만 한 커밋에 담긴다.
  fs.appendFileSync(path.join(b, "MEMORY.md"), "- 저장 안 된 기억\n");
  assert.equal(from(w.home, ["soul", "apply", "1", "--hash", p.hash]).status, 0);
  const after = fs.readFileSync(path.join(b, "SOUL.md"), "utf8");
  assert.equal(after, soul.replace("- 표로 답한다.", "- 세 줄로 답한다.\n- 표는 꼭 필요할 때만 쓴다."), "두 절 밖은 글자 하나 바뀌지 않는다");
  assert.equal(execFileSync("git", ["-C", b, "show", "--stat", "--format=%s", "HEAD"], { encoding: "utf8" }).split("\n").filter((l) => l.includes("|")).length, 1);
  assert.equal(execFileSync("git", ["-C", b, "status", "--porcelain"], { encoding: "utf8" }).trim(), "M MEMORY.md");
  const h = JSON.parse(from(w.home, ["history", "b", "--json"]).out).history.find((x) => x.by);
  assert.deepEqual([h.by, h.by_name, h.section, h.reason], ["a", "보스 봇", "일하는 방식", "답이 길다"]);
  assert.equal(from(w.home, ["soul", "apply", "1", "--hash", p.hash]).status, 1, "두 번 적용하지 않는다");
  // 그 변경만 되돌린다. 다른 변경은 남는다.
  assert.equal(from(w.home, ["revert", "b", h.sha]).status, 0);
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul);
  assert.match(fs.readFileSync(path.join(b, "MEMORY.md"), "utf8"), /저장 안 된 기억/);

  // 「역할」은 `## 역할` 이 없으면 제목 아래 첫 글이다.
  assert.equal(from(a, ["soul", "propose", "b", "--section", "역할", "--reason", "범위", "제보를 묶고 답글 초안을 쓰는 봇이다."]).status, 0);
  // 제안한 뒤에 대상의 SOUL.md 가 바뀌면 적용할 수 없다.
  const role = pending()[0];
  fs.appendFileSync(path.join(b, "SOUL.md"), "- 약속하지 않는다.\n");
  assert.match(pending()[0].stale, /SOUL\.md 가 바뀌었다/);
  assert.equal(from(w.home, ["soul", "apply", String(role.n), "--hash", role.hash]).status, 1);
  execFileSync("git", ["-C", b, "checkout", "--", "SOUL.md"]);
  // 보스를 바꾸거나 같은 봇을 다시 지정해도 예전 제안은 적용할 수 없다.
  assert.equal(pending()[0].stale, null);
  from(w.home, ["boss", "set", "a"]);
  assert.match(pending()[0].stale, /보스가 바뀌었다/);
  assert.equal(from(w.home, ["soul", "apply", String(role.n), "--hash", role.hash]).status, 1);
  assert.equal(from(w.home, ["soul", "discard", String(role.n)]).status, 0);
  // 새 보스의 제안은 적용되고, 역할만 바뀐다.
  from(a, ["soul", "propose", "b", "--section", "역할", "--reason", "범위", "제보를 묶고 답글 초안을 쓰는 봇이다."]);
  const again = pending()[0];
  assert.equal(from(w.home, ["soul", "apply", String(again.n), "--hash", again.hash]).status, 0);
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul.replace("제보를 묶는 봇이다.", "제보를 묶고 답글 초안을 쓰는 봇이다."));
  assert.equal(from(a, ["soul", "revert", String(again.n)]).status, 1, "봇은 되돌리지 못한다");
  assert.equal(from(w.home, ["soul", "revert", String(again.n)]).status, 0);
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul);
  assert.equal(JSON.parse(from(w.home, ["soul", "proposals", "--json", "--all"]).out).proposals.find((x) => x.n === again.n).status, "reverted");
  // 해제하면 보스였던 봇도 제안하지 못하고, 다음 머리말에서 보스 규칙이 사라진다.
  assert.equal(from(w.home, ["boss", "clear"]).status, 0);
  assert.equal(propose("- 한 줄로.").status, 1);
  from(w.home, ["argv", "a"]);
  assert.doesNotMatch(fs.readFileSync(path.join(a, ".bot", "preamble.md"), "utf8"), /## 메인 보스/);
  // 주인을 만난 적 없는 봇은 대상이 아니다.
  from(w.home, ["boss", "set", "a"]);
  w.run(["new", "c"]);
  assert.match(from(a, ["soul", "propose", "c", "--section", "역할", "--reason", "x", "y"]).out, /만난 적이 없다/);
});

test("soul proposals·apply: 주인은 터미널에서 전후와 hash 를 보고 apply <hash> 로 적용한다. 봇 환경(BOT_ID)과 봇 폴더에서는 거절한다", () => {
  const w = world();
  const a = w.run(["new", "a", "--name", "보스 봇"]).trim(), b = w.run(["new", "b", "--name", "일꾼 봇"]).trim();
  const soul = "# 일꾼 봇\n\n제보를 묶는 봇이다.\n\n## 일하는 방식\n\n- 표로 답한다.\n";
  fs.writeFileSync(path.join(b, "SOUL.md"), soul);
  fs.writeFileSync(path.join(a, "SOUL.md"), "# 보스 봇\n\n보스다.\n\n## 일하는 방식\n\n- 짧게.\n");
  w.run(["save", "b", "soul"]); w.run(["save", "a", "soul"]);
  w.run(["boss", "set", "a"]);
  const asBot = (args, cwd = w.home) => spawnSync("node", [BOT, ...args], { env: { ...w.env, BOT_ID: "a" }, cwd, encoding: "utf8" });
  assert.equal(w.run(["soul", "proposals"]).trim(), "대기 중인 제안이 없다.");
  const proposed = w.run(["soul", "propose", "b", "--section", "일하는 방식", "--reason", "답이 길다", "- 세 줄로 답한다."], a);
  // 봇에게 하는 말은 터미널 명령으로 승인한다고 알린다.
  assert.match(proposed, /제안 #1 을 냈다[\s\S]*`bot soul proposals`[\s\S]*`bot soul apply <hash>`/);
  const [p] = JSON.parse(w.run(["soul", "proposals", "--json"])).proposals;
  // 보기: 머리 줄에 번호와 hash, 대상·절·까닭, 줄 단위 전후, 적용 명령.
  const view = w.run(["soul", "proposals"]);
  assert.equal(view, [`#1 ${p.hash} pending`, `대상: 일꾼 봇 (b) · 절: 일하는 방식 · 제안: 보스 봇 · ${new Date(p.at).toLocaleString("sv")}`, "까닭: 답이 길다",
    "- - 표로 답한다.", "+ - 세 줄로 답한다.", `적용: bot soul apply ${p.hash}  ·  버리기: bot soul discard 1`, "", ""].join("\n"));
  assert.equal(w.run(["soul", "proposals", "--brief"]), `#1\t${p.hash}\tpending\tb\t일하는 방식\t답이 길다\n`);
  // 봇 환경(BOT_ID)에서는 어느 폴더에서 불러도 거절한다. 봇 폴더에서도 거절한다. SOUL.md 는 그대로다.
  for (const r of [asBot(["soul", "apply", p.hash]), asBot(["soul", "apply", p.hash], b), spawnSync("node", [BOT, "soul", "apply", p.hash], { env: w.env, cwd: a, encoding: "utf8" })]) {
    assert.equal(r.status, 1);
    assert.match(r.stderr, /주인만 한다\. 봇은 할 수 없다\. 주인이 터미널에서 한다/);
  }
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul);
  // 모르는 hash 와 번호만 준 것은 거절한다.
  assert.match(w.bad(["soul", "apply", "0123abcd0123abcd"]).stderr, /그 hash 의 제안이 없다/);
  assert.equal(w.bad(["soul", "apply"]).status, 1);
  // 주인이 hash 로 적용한다.
  assert.match(w.run(["soul", "apply", p.hash]), /제안 #1 을 적용했다: b [0-9a-f]+/);
  assert.equal(fs.readFileSync(path.join(b, "SOUL.md"), "utf8"), soul.replace("- 표로 답한다.", "- 세 줄로 답한다."));
  assert.equal(w.run(["soul", "proposals"]).trim(), "대기 중인 제안이 없다.");
  assert.match(w.run(["soul", "proposals", "--all"]), /^#1 [0-9a-f]{16} applied\n/);
  assert.match(w.run(["help"]), /bot soul apply <hash>/);
});

test("이어 켤 때 SOUL.md 가 그사이 바뀌었으면 그 사실을 먼저 알린다", () => {
  const w = world();
  const home = w.run(["new", "b"]).trim();
  fs.writeFileSync(path.join(home, "SOUL.md"), "# b\n\n## 일하는 방식\n\n- 길게.\n");
  const task = () => JSON.parse(w.run(["argv", "b", "--session", "s1", "--json"])).task;
  assert.equal(task(), null, "처음 켤 때는 알릴 것이 없다");
  fs.writeFileSync(path.join(home, "SOUL.md"), "# b\n\n## 일하는 방식\n\n- 짧게.\n");
  assert.match(task(), /^\[SOUL 변경\]/);
  assert.equal(task(), null, "한 번만 알린다");
});

test("귓속말: 방 없이 한 봇에게 전하고, 보낸 이를 밝히고, 바쁘면 미루고, 기록을 남긴다", () => {
  const w = world();
  const a = w.run(["new", "a", "--name", "가 봇"]).trim(), b = w.run(["new", "b", "--name", "나 봇"]).trim();
  w.run(["new", "c", "--name", "다 봇"]);
  for (const home of [a, b]) fs.writeFileSync(path.join(home, "SOUL.md"), "# SOUL\n\n## 역할\n시험\n");
  // term 가짜: a 는 t1 에서 돌고 b 는 꺼져 있다. 부른 것을 calls 에 남긴다.
  const calls = path.join(w.home, "calls");
  const stub = (state) => fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1" in
  ls) echo '{"terminals":[{"address":"t1","state":"live","cwd":"${a}","pid":1}]}' ;;
  get) echo '{"pid":1,"status":{"status":"${state}"}}' ;;
  run) echo '{"address":"t2"}' ;;
esac
`, { mode: 0o755 });
  stub("idle");
  fs.writeFileSync(calls, "");
  const sends = () => fs.readFileSync(calls, "utf8").split("\n").filter((l) => /^(send|run) /.test(l));
  const as = (id, args, cwd = w.home) => execFileSync("node", [BOT, ...args], { env: { ...w.env, BOT_ID: id }, cwd, encoding: "utf8" });
  const dm = (args, cwd) => JSON.parse(w.run(["dm", ...args, "--json"], cwd));

  // 보낸 이를 모르면 거절한다. 봇은 주인 이름을 쓰지 못한다.
  assert.match(w.bad(["dm", "a", "안녕"]).stderr, /누가 보내는지 모른다/);
  assert.match(w.bad(["dm", "a", "--from", "me", "안녕"], b).stderr, /주인 이름/);
  assert.equal(spawnSync("node", [BOT, "dm", "a", "--from", "me", "안녕"], { env: { ...w.env, BOT_ID: "b" }, cwd: w.home }).status, 1);
  for (const bad of [["a", "--from", "b", "x"], ["zz", "--from", "me", "x"], ["me", "--from", "me", "x"], ["a", "--from", "me"]]) assert.equal(w.bad(["dm", ...bad]).status, 1, bad.join(" "));
  assert.equal(w.bad(["dm", "a", "나에게"], a).status, 1, "자기에게는 보내지 않는다");
  assert.deepEqual(sends(), []);

  // 주인의 귓속말은 한가한 봇의 터미널로 바로 간다. 주인이 보냈다고 밝힌다.
  assert.deepEqual([dm(["a", "--from", "me", "원인을\n찾아 줘"]).sent], [true]);
  assert.equal(sends().at(-1), 'send t1 [귓속말 #1] 주인: 원인을 ⏎ 찾아 줘 (답은 `bot dm me "…"` 로 한다) --enter');
  // 봇 폴더에서 부르면 그 봇의 말이다. 꺼진 봇은 그 말을 주며 켠다. 라벨을 단다.
  dm(["b", "고쳐 줘"], a);
  assert.match(sends().at(-1), /^run --no-parent --name bot-b --cwd .*\/b --label bot=b --env BOT_ROOT=\S+\/agents --json -- .*env BOT_ID=b pi .*\[귓속말 #2\] 가 봇: 고쳐 줘 \(답은 `bot dm a "…"` 로 한다\)$/);
  // 봇의 대화에서는 BOT_ID 로 보낸 이를 안다. 주인에게 답하면 기록만 한다.
  const before = sends().length;
  assert.match(as("a", ["dm", "me", "찾았다"]), /#3 주인에게 남겼다/);
  assert.equal(sends().length, before);

  // 일하는 봇에게는 끼어들지 않는다. 미뤘다가 한가해지면 순서대로 전한다. 메뉴가 부르는 room flush 가 함께 전한다.
  stub("working");
  assert.deepEqual([JSON.parse(as("b", ["dm", "a", "확인해 줘", "--json"])).waiting], [true]);
  assert.equal(JSON.parse(w.run(["room", "list", "--json"])).dm_queued, 1);
  assert.deepEqual(JSON.parse(w.run(["dm", "flush", "--json"])), { sent: 0, left: 1 });
  stub("idle");
  // 앞 말이 기다리는 동안 온 말은 한가해도 앞지르지 않는다.
  assert.deepEqual([dm(["a", "--from", "me", "그리고 이것도"]).waiting], [true]);
  fs.writeFileSync(calls, "");
  assert.deepEqual(JSON.parse(w.run(["room", "flush", "--json"])), { sent: 2, left: 0 });
  assert.deepEqual(sends().map((l) => l.match(/#\d+/)[0]), ["#4", "#5"]);
  assert.match(sends()[0], /\[귓속말 #4\] 나 봇: 확인해 줘/);

  // 기록: 주인은 그 봇이 주고받은 모든 말을, 봇은 자기와 그 봇 사이의 말만 본다.
  const mine = JSON.parse(w.run(["dm", "log", "a", "--json"])).log;
  assert.deepEqual(mine.map((e) => [e.n, e.from_name, e.to_name]), [[1, "주인", "가 봇"], [2, "가 봇", "나 봇"], [3, "가 봇", "주인"], [4, "나 봇", "가 봇"], [5, "주인", "가 봇"]]);
  assert.deepEqual(JSON.parse(w.run(["dm", "log", "a", "--json"], b)).log.map((e) => e.n), [2, 4]);
  assert.deepEqual(JSON.parse(w.run(["dm", "log", "me", "--json"], b)).log, [], "b 와 주인 사이에는 말이 없다");
  assert.match(w.run(["dm", "log", "a"]), /^#1 주인 → 가 봇: 원인을\n찾아 줘/);
  assert.ok(fs.existsSync(path.join(w.root, ".dms", "log.jsonl")));

  // 봇끼리 4번을 넘으면 기록만 한다. 주인이 끼면 다시 센다.
  // 한 번 주고받을 때마다 하나씩 는다. 주인에게 받은 말에 답하면 1 부터다.
  assert.deepEqual(["a", "b", "a", "b"].map((from, i) => JSON.parse(as(from, ["dm", from === "a" ? "b" : "a", `${i + 1}`, "--json"])).hop), [1, 2, 3, 4]);
  const fifth = JSON.parse(as("a", ["dm", "b", "5", "--json"]));
  assert.deepEqual([fifth.hop, fifth.held, fifth.sent, fifth.waiting], [5, true, false, false]);
  assert.equal(dm(["b", "--from", "me", "계속해"]).hop, 0);
  assert.equal(JSON.parse(as("b", ["dm", "a", "응", "--json"])).hop, 1);

  // 모든 봇이 귓속말을 받고 답하는 법을 안다. 보스는 귓속말을 제안의 근거로 삼지 않는다.
  w.run(["boss", "set", "a"]);
  w.run(["argv", "a"]);
  const pre = fs.readFileSync(path.join(a, ".bot", "preamble.md"), "utf8");
  assert.match(pre, /## 귓속말[\s\S]*\[귓속말 #<번호>\][\s\S]*주인이 이 대화에 직접 친 말이 아니다[\s\S]*bot dm <보낸 이 id>[\s\S]*나 봇\(b\), 다 봇\(c\)/);
  assert.match(pre, /## 메인 보스[\s\S]*귓속말\(`\[귓속말 …\]`/);
  assert.match(w.run(["help"]), /bot dm <id>/);
});

test("workdir: 다른 폴더에서 켜도 봇은 자기 집과 기억을 쓰고, 창은 라벨로 찾는다", () => {
  const w = world();
  const home = w.run(["new", "b", "--name", "일꾼"]).trim();
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 일꾼\n\n## 일하는 방식\n\n- 카드대로 한다.\n");
  // 고를 수 있는 값만 받는다. claude 봇은 쓰지 못한다.
  for (const bad of ["workdir=rel/dir", "workdir=/no/such/dir"]) assert.equal(w.bad(["set", "b", bad]).status, 1, bad);
  assert.equal(w.bad(["set", "b", "agent=claude", "workdir=~"]).status, 1);
  assert.equal(JSON.parse(w.run(["set", "b", "workdir=~"])).workdir, "~");
  assert.match(w.bad(["set", "b", "agent=claude"]).stderr, /pi 봇만/);

  // 대화는 workdir 에서 열고, 기록은 봇 집의 기록 폴더에 모은다. BOT_ID 를 넘긴다.
  const sessions = path.join(w.home, ".pi", "agent", "sessions", `--${home.slice(1).replaceAll("/", "-")}--`);
  const out = JSON.parse(w.run(["argv", "b", "--json"]));
  assert.deepEqual([out.folder, out.home, out.env], [w.home, home, { BOT_ID: "b" }]);
  assert.deepEqual(out.argv.slice(0, 4), ["pi", "--session-dir", sessions, "--append-system-prompt"]);
  assert.deepEqual(out.shell_argv.slice(4, 7), ["env", "BOT_ID=b", "pi"]);
  assert.match(fs.readFileSync(out.argv[4], "utf8"), new RegExp(`네 집은 ${home} 이다\\. 일은 ${w.home} 에서 시작한다`));
  assert.ok(w.run(["argv", "b"]).startsWith(`cd ${w.home} && BOT_ID=b pi --session-dir`));
  // 봇 집 밖에서도 BOT_ID 로 그 봇의 기억에 쓴다.
  execFileSync("node", [BOT, "memory", "add", "카드는 하나씩 맡는다"], { env: { ...w.env, BOT_ID: "b" }, cwd: w.home });
  assert.match(fs.readFileSync(path.join(home, "MEMORY.md"), "utf8"), /카드는 하나씩 맡는다/);

  // 지난 기록: 봇 집에서 한 s0 과 workdir 에서 한 s1. 이어 갈 대화는 지금 일하는 폴더에서 시작한 것이다.
  fs.mkdirSync(sessions, { recursive: true });
  const session = (id, cwd, at) => {
    const file = path.join(sessions, `2026-11-22T00-00-0${at}-000Z_${id}.jsonl`);
    fs.writeFileSync(file, [{ type: "session", id, cwd }, { type: "message", id: "m1", parentId: null, message: { role: "user", content: [{ type: "text", text: `${id} 일` }] } }].map((e) => JSON.stringify(e)).join("\n") + "\n");
    fs.utimesSync(file, new Date(), new Date(Date.now() + at * 1000));
  };
  session("s1", w.home, 1); session("s0", home, 2);
  assert.deepEqual(JSON.parse(w.run(["argv", "b", "--continue", "--json"])).argv.slice(-2), ["--session", "s1"]);

  // 창: workdir 의 t5 는 라벨 bot=b 가 있다. 같은 폴더의 t6 는 주인 것이다. 라벨로만 봇 창을 안다.
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
case "$1" in
  ls) echo '{"terminals":[{"address":"t5","state":"live","cwd":"${w.home}","labels":{"bot":"b"},"pid":77},{"address":"t6","state":"live","cwd":"${w.home}","labels":{},"pid":88}]}' ;;
esac
`, { mode: 0o755 });
  const live = path.join(w.home, ".pi", "agent", "pi-sessions");
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(path.join(live, "77.json"), JSON.stringify({ pid: 77, id: "s1" }));
  fs.writeFileSync(path.join(live, "88.json"), JSON.stringify({ pid: 88, id: "mine" }));
  const awake = JSON.parse(w.run(["chat", "b", "--json"]));
  assert.deepEqual([awake.terminal, awake.session, awake.items[0].text], ["t5", "s1", "s1 일"]);
  assert.deepEqual(JSON.parse(w.run(["chats", "b", "--json"])).chats.map((c) => [c.id, c.terminal]), [["s0", null], ["s1", "t5"]]);

  // workdir 을 비우면 봇 집에서 연다. 봇 집에서 한 대화를 잇고, 라벨만 있는 창은 봇 창이 아니다.
  w.run(["set", "b", "workdir="]);
  assert.equal(JSON.parse(w.run(["chat", "b", "--json"])).terminal, null);
  const back = JSON.parse(w.run(["argv", "b", "--continue", "--json"]));
  assert.deepEqual([back.folder, back.argv.includes("--session-dir"), back.argv.slice(-2)], [home, false, ["--session", "s0"]]);
});

test("reload: 켜져 있는 봇에 바뀐 것을 넣는다. 지침만 바뀌면 /reload, 설정이 바뀌면 다시 띄운다, 일하는 중이면 미룬다", () => {
  const w = world();
  const home = w.run(["new", "b", "--name", "일꾼"]).trim();
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 일꾼\n\n## 일하는 방식\n\n- 길게.\n");
  const calls = path.join(w.home, "calls"), state = path.join(w.home, "state"), terms = path.join(w.home, "terms");
  // term 가짜: terms 에 적힌 터미널이 봇 집에서 돈다. 상태는 state 파일이다.
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1" in
  ls) cat ${terms} ;;
  get) echo "{\\"pid\\":1,\\"status\\":{\\"status\\":\\"$(cat ${state})\\"}}" ;;
  run) echo '{"address":"t2"}' ;;
esac
`, { mode: 0o755 });
  const on = (yes) => fs.writeFileSync(terms, yes ? `{"terminals":[{"address":"t1","state":"live","cwd":"${home}","pid":1}]}` : '{"terminals":[]}');
  const live = path.join(w.home, ".pi", "agent", "pi-sessions");
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(path.join(live, "1.json"), JSON.stringify({ pid: 1, id: "s1" }));
  fs.writeFileSync(state, "idle");
  const reload = (...extra) => { fs.writeFileSync(calls, ""); return JSON.parse(w.run(["reload", "b", "--json", ...extra])); };
  const did = () => fs.readFileSync(calls, "utf8").split("\n").filter((l) => /^(send|kill|rm|run) /.test(l));
  const glance = () => JSON.parse(w.run(["list", "--json", "--glance"])).bots[0].glance;
  const preamble = () => fs.readFileSync(path.join(home, ".bot", "preamble.md"), "utf8");

  // 꺼져 있으면 아무것도 하지 않는다.
  on(false);
  assert.match(w.run(["reload", "b"]), /꺼져 있다\. 다음에 켜질 때 반영된다/);
  // 켜질 때 값을 남긴다. 그대로면 다시 켤 것이 없다.
  w.run(["argv", "b", "--continue", "--json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, ".bot", "launch.json"), "utf8")), { agent: "pi", model: null, thinking: null, workdir: home, style: null });
  on(true);
  assert.deepEqual([glance().pending, glance().soul_pending, glance().config_pending], [false, false, []]);

  // SOUL 이 바뀌면 지침을 다시 쓰고 /reload 를 보낸 뒤 SOUL 이 바뀐 것을 알린다. 대화는 그대로다.
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 일꾼\n\n## 일하는 방식\n\n- 짧게.\n");
  assert.deepEqual([glance().pending, glance().soul_pending], [true, true]);
  assert.equal(reload().how, "reload");
  assert.deepEqual([did().length, did()[0]], [2, "send t1 /reload --enter"]);
  assert.match(did()[1], /^send t1 \[SOUL 변경\] 네 SOUL\.md 가 바뀌었다/);
  assert.match(preamble(), /- 짧게\./);
  assert.equal(glance().pending, false);
  // 기억과 출력 스타일은 지침 파일에만 실린다. /reload 만 보낸다.
  w.run(["memory", "add", "b", "카드는 하나씩"]);
  w.run(["set", "b", "style=brief"]);
  assert.deepEqual(glance().config_pending, ["style"]);
  const r = reload();
  assert.deepEqual([r.how, r.changed, r.soul, did()], ["reload", ["style"], false, ["send t1 /reload --enter"]]);
  assert.match(preamble(), /카드는 하나씩[\s\S]*## 출력 스타일/);
  assert.deepEqual(glance().config_pending, []);

  // 모델이 바뀌면 끄고 같은 대화로 다시 띄운다.
  w.run(["set", "b", "model=x/y"]);
  assert.deepEqual([glance().pending, glance().config_pending], [true, ["model"]]);
  const again = reload();
  assert.deepEqual([again.how, again.changed, again.terminal], ["restart", ["model"], "t2"]);
  assert.deepEqual(did().slice(0, 2), ["kill t1", "rm t1"]);
  assert.match(did()[2], /^run --no-parent --name bot-b --cwd .*\/b --label bot=b .*pi --model x\/y .*--session s1$/);

  // 일하는 중이면 끼어들지 않고 미룬다. 한가해지면 메뉴가 부르는 room flush 가 한다. --now 는 바로 한다.
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 일꾼\n\n## 일하는 방식\n\n- 표로.\n");
  fs.writeFileSync(state, "working");
  assert.deepEqual([reload().how, did()], ["queued", []]);
  assert.match(w.run(["reload", "b"]), /일하는 중이다\. 끝나면 다시 켠다/);
  assert.equal(glance().reload_queued, true);
  assert.deepEqual(JSON.parse(w.run(["room", "flush", "--json"])), { sent: 0, left: 1 });
  fs.writeFileSync(state, "idle");
  fs.writeFileSync(calls, "");
  assert.deepEqual(JSON.parse(w.run(["room", "flush", "--json"])), { sent: 1, left: 0 });
  assert.equal(did()[0], "send t1 /reload --enter");
  assert.equal(glance().reload_queued, false);
  fs.writeFileSync(state, "working");
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 일꾼\n\n## 일하는 방식\n\n- 글로.\n");
  assert.equal(reload("--now").how, "reload");

  // 켜질 때 값을 모르는 옛 대화나 claude 봇은 다시 띄운다.
  fs.rmSync(path.join(home, ".bot", "launch.json"));
  assert.deepEqual([reload("--now").how, glance().config_pending], ["restart", []]);
  w.run(["set", "b", "agent=claude"]);
  assert.equal(reload("--now").how, "restart");
  assert.match(w.run(["help"]), /bot reload/);
});

test("재현: workdir 을 바꾸고 reload 직후 dm 해도 창은 하나다. 쓰레드가 일하면 reload 는 미룬다", () => {
  const w = world();
  const home = w.run(["new", "issue", "--name", "이슈1호기"]).trim();
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 이슈1호기\n\n## 일하는 방식\n\n- 카드대로.\n");
  const calls = path.join(w.home, "calls"), terms = path.join(w.home, "terms");
  // term 가짜: 봇 터미널 t1(봇 집)과 그 쓰레드 t3. 봇은 쉬고 쓰레드가 일한다.
  // kill 하면 t1 과 자손이 사라진다. run 으로 띄운 새 터미널은 막 떠서 아직 목록에 없다.
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1 $2" in
  ls*) cat ${terms} ;;
  "get t1") echo '{"pid":1,"status":{"status":"idle","turn":1}}' ;;
  "get t3") echo '{"pid":3,"status":{"status":"idle","turn":1}}' ;;
  kill*) echo '{"terminals":[]}' > ${terms} ;;
  run*) echo '{"address":"t2"}' ;;
esac
`, { mode: 0o755 });
  const threads = (state) => fs.writeFileSync(terms, JSON.stringify({ terminals: [
    { address: "t1", state: "live", status: { status: "idle", turn: 1 }, cwd: home, labels: { bot: "issue" }, pid: 1 },
    { address: "t3", state: "live", status: { status: state, turn: 1 }, cwd: "/tmp", labels: {}, parent: "t1", pid: 3 }] }));
  const live = path.join(w.home, ".pi", "agent", "pi-sessions");
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(path.join(live, "1.json"), JSON.stringify({ pid: 1, id: "s1" }));
  const sessions = path.join(w.home, ".pi", "agent", "sessions", `--${home.slice(1).replaceAll("/", "-")}--`);
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, "2026-11-22T00-00-00-000Z_s1.jsonl"), [{ type: "session", id: "s1", cwd: home }, { type: "message", id: "m1", parentId: null, message: { role: "user", content: [{ type: "text", text: "일" }] } }].map((e) => JSON.stringify(e)).join("\n") + "\n");
  w.run(["argv", "issue", "--session", "s1", "--json"]); // 켜질 때 값을 남긴다
  threads("working");
  fs.writeFileSync(calls, "");
  const runs = () => fs.readFileSync(calls, "utf8").split("\n").filter((l) => /^(run|kill) /.test(l));

  w.run(["set", "issue", `workdir=${w.home}`]);
  // 봇은 쉬어도 쓰레드가 일하면 미룬다. 다시 띄우면 쓰레드가 같이 꺼진다.
  assert.match(w.run(["reload", "issue"]), /쓰레드가 일하는 중이다/);
  assert.deepEqual(runs(), []);
  threads("idle");
  // 폴더가 바뀌어 새 대화로 시작한다고 말한다.
  // 봇 터미널에서 띄운 쓰레드 t3 도 닫는다. Rex 는 자손 블록을 같이 닫지 않는다.
  assert.match(w.run(["reload", "issue"]), /새 대화로 시작했다/);
  assert.deepEqual(runs().map((l) => l.split(" ").slice(0, 2).join(" ")), ["kill t1", "kill t3", "run --no-parent"]);
  // 막 띄운 창이 아직 보이지 않아도 다시 띄우지 않는다. 귓속말은 미뤘다가 켜진 뒤에 넣는다.
  const sent = JSON.parse(w.run(["dm", "issue", "--from", "me", "정리 고맙다", "--json"]));
  assert.deepEqual([sent.sent, sent.waiting], [false, true]);
  assert.deepEqual(runs().map((l) => l.split(" ")[0]), ["kill", "kill", "run"], "창은 하나다");
  // 방도 같은 길로 간다.
  w.run(["new", "b"]);
  w.run(["room", "new", "r", "--members", "issue,b"]);
  assert.deepEqual(JSON.parse(w.run(["room", "say", "r", "--from", "me", "@이슈1호기 봐 줘", "--json"])).waiting, ["issue"]);
  assert.equal(runs().length, 3);
  // 띄우는 중에 reload 해도 띄우지 않는다.
  assert.match(w.run(["reload", "issue"]), /꺼져 있다|켜지는 중이다/);
  assert.equal(runs().length, 3);
});

test("상태를 알리지 않는 에이전트(claude 봇 등)는 대화 기록으로 쉬는지 어림한다. 답으로 끝나고 조용하면 보내고, 아니면 미룬다", () => {
  const w = world();
  const home = w.run(["new", "c", "--name", "씨 봇"]).trim();
  fs.writeFileSync(path.join(home, "SOUL.md"), "# 씨 봇\n\n## 일하는 방식\n\n- 짧게.\n");
  w.run(["set", "c", "agent=claude"]);
  const calls = path.join(w.home, "calls");
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1" in
  ls) echo '{"terminals":[{"address":"t1","state":"live","cwd":"${home}","pid":21}]}' ;;
  get) echo '{"pid":21,"status":null}' ;;
esac
`, { mode: 0o755 });
  const live = path.join(w.home, ".claude", "sessions");
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(path.join(live, "21.json"), JSON.stringify({ pid: 21, sessionId: "c1" }));
  const dir = path.join(w.home, ".claude", "projects", home.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "c1.jsonl");
  const write = (lines, ago) => { fs.writeFileSync(file, lines.map((e) => JSON.stringify(e)).join("\n") + "\n"); const t = new Date(Date.now() - ago); fs.utimesSync(file, t, t); };
  const asked = { type: "user", message: { role: "user", content: "원인을 찾아 줘" } };
  const answered = { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "찾았다." }] } };
  const sends = () => fs.readFileSync(calls, "utf8").split("\n").filter((l) => l.startsWith("send "));
  fs.writeFileSync(calls, "");
  // 사람 말로 끝났다: 일하는 중이다.
  write([asked], 60_000);
  assert.equal(JSON.parse(w.run(["dm", "c", "--from", "me", "하나", "--json"])).waiting, true);
  // 답으로 끝났지만 방금 썼다: 아직 쓰는 중일 수 있다.
  write([asked, answered], 0);
  assert.deepEqual(JSON.parse(w.run(["dm", "flush", "--json"])), { sent: 0, left: 1 });
  // 답으로 끝나고 조용하다: 쉰다. 보낸다.
  write([asked, answered], 60_000);
  assert.deepEqual(JSON.parse(w.run(["dm", "flush", "--json"])), { sent: 1, left: 0 });
  assert.match(sends().at(-1), /^send t1 \[귓속말 #1\] 주인: 하나 .* --enter$/);
});

test("러너 귓속말: --from runner 는 봇 창(하나뿐인 대화)에 줄을 넣지 않고 조용한 쓰레드로 간다. 주인 귓속말은 그대로 창에 보인다", () => {
  const w = world();
  const c = w.run(["new", "chief", "--name", "chief"]).trim();
  fs.writeFileSync(path.join(c, "SOUL.md"), "# SOUL\n\n## 역할\n주인 세션\n");
  w.run(["new", "cc", "--name", "클로드 봇", "--agent", "claude"]);
  // term 가짜: chief 창은 t1 에서 쉼다. quiet 파일이 있으면 조용한 쓰레드 t9 가 그 상태로 살아 있다.
  const calls = path.join(w.home, "calls"), quiet = path.join(w.home, "quiet");
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
q=$(cat ${quiet} 2>/dev/null)
case "$1" in
  ls) if [ -n "$q" ]; then echo '{"terminals":[{"address":"t1","state":"live","cwd":"${c}","pid":1},{"address":"t9","state":"live","cwd":"/x","pid":9,"labels":{"bot.thread":"chief","bot.quiet":"chief"}}]}'; else echo '{"terminals":[{"address":"t1","state":"live","cwd":"${c}","pid":1}]}'; fi ;;
  get) if [ "$2" = t9 ]; then echo "{\\"pid\\":9,\\"status\\":{\\"status\\":\\"$q\\"}}"; else echo '{"pid":1,"status":{"status":"idle"}}'; fi ;;
  run) echo '{"address":"t9"}' ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(calls, "");
  const lines = () => fs.readFileSync(calls, "utf8").split("\n").filter((l) => /^(send|run) /.test(l));
  const dm = (args) => JSON.parse(w.run(["dm", ...args, "--json"]));

  // 쓰레드가 없으면 chief 의 SOUL·지침과 BOT_ID 로 따로 띄운다. 창 t1 에는 아무것도 넣지 않는다.
  const e1 = dm(["chief", "--from", "runner", "a/010 결과를 판정한다."]);
  assert.deepEqual([e1.from, e1.quiet, e1.sent, e1.hop], ["runner", true, true, 0]);
  assert.equal(lines().length, 1);
  const run = lines()[0];
  assert.match(run, /^run --no-parent --name bot-chief-quiet --cwd \S+ --label bot\.thread=chief --label bot\.quiet=chief /);
  assert.match(run, /env BOT_ID=chief pi .*--session-dir \S+\/chief\/\.bot\/quiet\/sessions --append-system-prompt \S+\/chief\/\.bot\/quiet\/preamble\.md \[귓속말 #1\] 러너: a\/010 결과를 판정한다\. \(러너가 맡긴 일이다\. 답하지 않고 일만 한다\)$/);
  assert.doesNotMatch(run, /--session (?!-dir)/, "봇의 대화를 잇지 않는다");
  assert.match(fs.readFileSync(path.join(c, ".bot", "quiet", "preamble.md"), "utf8"), /주인 세션/);
  assert.ok(!lines().some((l) => /^send t1 /.test(l)), "chief 창에 줄이 들어가지 않는다");
  // 쓰레드가 쉼면 그 쓰레드에 넣는다. 일하는 중이면 미루고, 그동안 주인 귓속말은 앞지르지 막지 않고 창으로 간다.
  fs.writeFileSync(quiet, "working"); fs.writeFileSync(calls, "");
  assert.equal(dm(["chief", "--from", "runner", "둘"]).waiting, true);
  assert.equal(dm(["chief", "--from", "me", "a/020 카드를 맡는다"]).sent, true);
  assert.deepEqual(lines(), ['send t1 [귓속말 #3] 주인: a/020 카드를 맡는다 (답은 `bot dm me "…"` 로 한다) --enter'], "주인이 넘기는 귓속말은 그대로 창에 보인다");
  fs.writeFileSync(quiet, "idle"); fs.writeFileSync(calls, "");
  assert.deepEqual(JSON.parse(w.run(["dm", "flush", "--json"])), { sent: 1, left: 0 });
  assert.deepEqual(lines(), ["send t9 [귓속말 #2] 러너: 둘 (러너가 맡긴 일이다. 답하지 않고 일만 한다) --enter"]);
  // 기록의 보낸 이는 러너다. 봇은 러너 이름을 쓰지 못한다. pi 가 아닌 봇은 조용한 쓰레드를 못 띄운다.
  assert.deepEqual(JSON.parse(w.run(["dm", "log", "chief", "--json"])).log.map((e) => [e.n, e.from_name]), [[1, "러너"], [2, "러너"], [3, "주인"]]);
  assert.match(w.bad(["dm", "chief", "--from", "runner", "x"], c).stderr, /러너 이름/);
  assert.match(w.bad(["dm", "cc", "--from", "runner", "x"]).stderr, /pi 봇만/);
  assert.match(w.bad(["dm", "chief", "--from", "bob", "x"]).stderr, /me 나 runner/);
});

test("hop: 보낸 봇이 자기 대화에서 주인 말을 들었으면 다시 센다. 멈춘 귓속말은 주인만 푼다", () => {
  const w = world();
  const sw = w.run(["new", "swings", "--name", "스윙스"]).trim(), is = w.run(["new", "issue", "--name", "1호기"]).trim();
  for (const home of [sw, is]) fs.writeFileSync(path.join(home, "SOUL.md"), "# 봇\n\n## 역할\n시험\n");
  // term 가짜: 두 봇 다 켜져 쉰다. 스윙스는 t10(pi 10, 대화 sw1), 1호기는 t11(pi 11, 대화 is1).
  const calls = path.join(w.home, "calls");
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1 $2" in
  ls*) echo '{"terminals":[{"address":"t10","state":"live","cwd":"${sw}","pid":10},{"address":"t11","state":"live","cwd":"${is}","pid":11}]}' ;;
  "get t10") echo '{"pid":10,"status":{"status":"idle"}}' ;;
  "get t11") echo '{"pid":11,"status":{"status":"idle"}}' ;;
esac
`, { mode: 0o755 });
  const live = path.join(w.home, ".pi", "agent", "pi-sessions");
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(path.join(live, "10.json"), JSON.stringify({ pid: 10, id: "sw1" }));
  fs.writeFileSync(path.join(live, "11.json"), JSON.stringify({ pid: 11, id: "is1" }));
  // 봇의 대화 기록에 줄을 더한다. 시각은 지금이다.
  let k = 0;
  const heard = (home, id, ...messages) => {
    const dir = path.join(w.home, ".pi", "agent", "sessions", `--${home.slice(1).replaceAll("/", "-")}--`), file = path.join(dir, `2026-11-22T00-00-00-000Z_${id}.jsonl`);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ type: "session", id, cwd: home }) + "\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    for (const message of messages) fs.appendFileSync(file, JSON.stringify({ type: "message", id: `x${k++}`, timestamp: new Date().toISOString(), message }) + "\n");
  };
  const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
  const asked = (cancelled) => ({ role: "toolResult", toolName: "ask_user", content: [{ type: "text", text: "기준: A" }], details: { cancelled } });
  const as = (id, args) => JSON.parse(execFileSync("node", [BOT, ...args, "--json"], { env: { ...w.env, BOT_ID: id }, cwd: w.home, encoding: "utf8" }));
  const dm = (from, to, text) => as(from, ["dm", to, text]);
  heard(sw, "sw1", user("일 시작")); heard(is, "is1", user("일 시작"));

  // 스윙스와 1호기가 네 번 주고받는다.
  assert.deepEqual([dm("swings", "issue", "1").hop, dm("issue", "swings", "2").hop, dm("swings", "issue", "3").hop, dm("issue", "swings", "4").hop], [1, 2, 3, 4]);
  // 봇이 넣은 말(귓속말, 방, SOUL 변경)과 취소한 질문은 주인 말이 아니다. 다섯 번째는 멈춘다.
  heard(sw, "sw1", user("[귓속말 #4] 1호기: 4"), user("[방 시험 #1] 1호기: 쓰레드 끝"), user("[SOUL 변경] 네 SOUL.md 가 바뀌었다"), asked(true));
  const fifth = dm("swings", "issue", "배차 5");
  assert.deepEqual([fifth.n, fifth.hop, fifth.held], [5, 5, true]);
  // 스윙스가 ask_user 로 주인 답을 받은 뒤에 보낸 말은 1 부터 다시 센다.
  heard(sw, "sw1", asked(false));
  const sixth = dm("swings", "issue", "배차 6");
  assert.deepEqual([sixth.hop, sixth.held, sixth.sent], [1, undefined, true]);
  // 주인이 대화에 직접 친 말도 같다.
  assert.equal(dm("issue", "swings", "받았다").hop, 2);
  heard(is, "is1", user("이것부터 해"));
  assert.equal(dm("issue", "swings", "주인 말대로 한다").hop, 1);
  // 방도 같은 규칙이다.
  w.run(["room", "new", "r", "--members", "swings,issue"]);
  const say = (id, text) => as(id, ["room", "say", "r", text]).hop;
  assert.deepEqual([say("swings", "@1호기 a"), say("issue", "@스윙스 b"), say("swings", "@1호기 c")], [1, 2, 3]);
  heard(is, "is1", user("방에서 이렇게 답해"));
  assert.equal(say("issue", "@스윙스 d"), 1);

  // 멈춘 말은 주인만 푼다. 풀면 전하고 그 말부터 다시 센다.
  assert.match(spawnSync("node", [BOT, "dm", "release", "5"], { env: { ...w.env, BOT_ID: "swings" }, cwd: w.home, encoding: "utf8" }).stderr, /주인만/);
  assert.equal(w.bad(["dm", "release", "5"], sw).status, 1, "봇 폴더에서도 못 푼다");
  assert.equal(w.bad(["dm", "release", "6"]).status, 1, "멈춘 말이 아니다");
  fs.writeFileSync(calls, "");
  assert.match(w.run(["dm", "release", "5"]), /#5 을 1호기에게 전했다/);
  assert.match(fs.readFileSync(calls, "utf8"), /^send t11 \[귓속말 #5\] 스윙스: 배차 5/m);
  const five = JSON.parse(w.run(["dm", "log", "issue", "--json"])).log.find((e) => e.n === 5);
  assert.deepEqual([five.held, five.hop, typeof five.released], [false, 0, "number"]);
  assert.match(w.run(["help"]), /bot dm release/);
});

test("hop 카드 단위: (보낸 이, 받는 이, 카드)마다 따로 센다. 답 안내에 카드를 싣는다", () => {
  const w = world();
  const a = w.run(["new", "a", "--name", "가"]).trim(), b = w.run(["new", "b", "--name", "나"]).trim();
  const calls = path.join(w.home, "calls");
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/bin/sh
echo "$@" >> ${calls}
case "$1 $2" in
  ls*) echo '{"terminals":[{"address":"t1","state":"live","cwd":"${a}","pid":1},{"address":"t2","state":"live","cwd":"${b}","pid":2}]}' ;;
  "get t1") echo '{"pid":1,"status":{"status":"idle"}}' ;;
  "get t2") echo '{"pid":2,"status":{"status":"idle"}}' ;;
esac
`, { mode: 0o755 });
  const dm = (from, to, ...args) => JSON.parse(execFileSync("node", [BOT, "dm", to, ...args, "--json"], { env: { ...w.env, BOT_ID: from }, cwd: w.home, encoding: "utf8" }));
  const pingpong = (card, n) => Array.from({ length: n }, (_, i) => (i % 2 ? dm("b", "a", ...card, `${i}`) : dm("a", "b", ...card, `${i}`)).hop);
  assert.deepEqual(pingpong(["--card", "PVTI_A"], 4), [1, 2, 3, 4]);
  // 다른 카드와 카드 없는 말은 따로 센다.
  assert.deepEqual(pingpong(["--card", "PVTI_B"], 2), [1, 2]);
  assert.deepEqual(pingpong([], 2), [1, 2]);
  const fifth = dm("a", "b", "--card", "PVTI_A", "다섯");
  assert.deepEqual([fifth.hop, fifth.held, fifth.card], [5, true, "PVTI_A"]);
  // 받는 줄의 답 안내에 카드가 실린다.
  assert.match(fs.readFileSync(calls, "utf8"), /send t2 \[귓속말 #1\] 가: 0 \(답은 `bot dm a --card PVTI_A "…"` 로 한다\)/);
  assert.equal(w.bad(["dm", "a", "--from", "me", "--card", "x y", "말"]).status, 1);
  assert.equal(spawnSync("node", [BOT, "dm", "board", "답"], { env: { ...w.env, BOT_ID: "a" }, cwd: w.home }).status, 1, "보드에는 답하지 않는다");
});

// 가짜 보드. gh 가짜는 읽기면 board.json 을 내고, 쓰기(mutation)는 gh-calls.jsonl 에 남긴다.
function fakeBoard(w) {
  const file = path.join(w.home, "board.json"), calls = path.join(w.home, "gh-calls.jsonl"), prsFile = path.join(w.home, "prs.json");
  const stub = path.join(w.home, "gh-stub");
  fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require("fs"), args = process.argv.slice(2);
const q = (args.find((a) => a.startsWith("query=")) ?? "").slice(6);
if (q.trim().startsWith("mutation")) {
  const vars = Object.fromEntries(args.filter((a, i) => /^-[fF]$/.test(args[i - 1]) && !a.startsWith("query=")).map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]));
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ op: q.match(/\\{\\s*(\\w+)/)[1], vars }) + "\\n");
  console.log('{"data":{}}');
} else if (q.includes("resource(")) {
  // PR 상태: 모르는 PR 은 머지됐다고 본다.
  const prs = fs.existsSync(${JSON.stringify(prsFile)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(prsFile)}, "utf8")) : {};
  const data = {};
  for (const m of q.matchAll(/(p\\d+): resource\\(url:"([^"]+)"\\)/g)) data[m[1]] = { url: m[2], state: prs[m[2]] ?? "MERGED" };
  console.log(JSON.stringify({ data }));
} else process.stdout.write(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
`, { mode: 0o755 });
  w.env.BOT_GH = stub;
  let n = 0;
  // db: 보드 번호. 주지 않으면 부를 때마다 새로 받는다. 이슈·PR 은 그 번호가 이슈 번호다.
  // subs: 하위 카드 id 목록(순서대로), parent: 부모 카드 id. repo: 이슈·PR 의 리포. o/r 은 demo-user 밖 리포다.
  const item = (id, { title = id, status, owner, kind = "작업", body = "", type = "DRAFT_ISSUE", comments = [], updated = "2026-11-01T00:00:00Z", due, db = ++n, repo = "o/r", subs = [], parent = null } = {}) => ({
    id, databaseId: db, updatedAt: updated, type,
    fieldValues: { nodes: [status && { name: status, field: { name: "Status" } }, owner && { name: owner, field: { name: "담당" } }, kind && { name: kind, field: { name: "종류" } }, due && { date: due, field: { name: "마감일" } }].filter(Boolean) },
    content: type === "DRAFT_ISSUE" ? { id: `DI_${id}`, title, body, updatedAt: updated }
      : { id: `I_${id}`, url: `https://github.com/${repo}/issues/${db}`, title, body, updatedAt: updated, repository: { nameWithOwner: repo }, comments: { nodes: comments },
        subIssues: { nodes: subs.map((x) => ({ id: `I_${x}` })) }, parent: parent ? { id: `I_${parent}` } : null },
  });
  const set = (...items) => fs.writeFileSync(file, JSON.stringify({ data: { user: { projectV2: { id: "PVT_1", url: "https://github.com/users/demo-user/projects/9",
    fields: { nodes: [
      { id: "F_status", name: "Status", options: ["할 일", "진행 중", "완료", "보류", "머지 대기"].map((x, i) => ({ id: `S${i}`, name: x })) },
      { id: "F_owner", name: "담당", options: [{ id: "O_bot", name: "봇" }, { id: "O_me", name: "주인" }] },
      { id: "F_kind", name: "종류", options: [{ id: "K_w", name: "작업" }, { id: "K_d", name: "문서" }] }, { id: "F_due", name: "마감일" }] },
    items: { nodes: items } } } } }));
  const mutations = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  // PR 상태를 정한다. { url: "OPEN" | "MERGED" | "CLOSED" }
  const prs = (map) => fs.writeFileSync(prsFile, JSON.stringify(map));
  return { item, set, mutations, prs };
}

test("board check: 리포와 완료 조건만 막고 나머지 빈 칸은 기본값으로 알리고, 주인 몫을 가르고, --apply 면 담당을 주인으로 돌리고 한 번만 묻는다", () => {
  const w = world();
  w.run(["new", "swings", "--name", "스윙스"]); const is = w.run(["new", "issue", "--name", "이슈1호기"]).trim();
  w.run(["boss", "set", "swings"]);
  const g = fakeBoard(w);
  const full = "## 목적\n레거시를 고친다. 리포: https://github.com/acm/api\n\n## AS-IS\n레거시가 깨진다\n\n## TO-BE\n고쳐진다\n\n## 완료 조건\n- [ ] tsc 통과\n- 관련 스펙 통과\n- [ ] 운영 DB 데이터옮기기 적용과 머지는 주인이 한다\n\n범위 밖: 배포\n";
  const thin = "## 목적\n앱 지표. 리포: myrepo, myrepo-web\n\n## 대상\n- 이것저것\n";
  g.set(g.item("PVTI_OK", { title: "꽉 찬 카드", status: "할 일", body: full, due: "2026-11-26" }),
    g.item("PVTI_THIN", { title: "빈 카드", status: "할 일", body: thin }),
    g.item("PVTI_ISS", { title: "이슈 카드", status: "할 일", type: "ISSUE", body: "## 목적\n고친다\n## 마감\n금요일\n" }));
  const check = (item, ...extra) => JSON.parse(w.run(["board", "check", item, "--json", ...extra]));
  const ok = check("PVTI_OK");
  assert.deepEqual([ok.ok, ok.missing, ok.forbidden, ok.repo, ok.done.length], [true, [], [], "acm/api", 3]);
  // 「주인 몫」 절이 없으면 완료 조건에서 낱말로 찾는다.
  assert.deepEqual([ok.owner_steps, ok.owner_section], [["운영 DB 데이터옮기기 적용과 머지는 주인이 한다"], false]);
  // 막는 칸은 리포와 완료 조건뿐이다. 나머지 빈 칸은 기본값으로 알린다(주인 결정 2026-11-25).
  const thin1 = check("PVTI_THIN");
  assert.deepEqual([thin1.ok, thin1.missing], [false, ["완료 조건", "대상 리포"]]);
  assert.deepEqual(thin1.defaults.map((d) => d.split(" ")[0]), ["AS-IS", "TO-BE", "범위", "마감이"]);
  assert.deepEqual([ok.defaults, check("PVTI_OK").ok], [[], true]);
  // 이슈 카드는 이슈의 리포가 대상 리포다.
  assert.deepEqual(check("PVTI_ISS").missing, ["완료 조건"]);
  const thinText = w.run(["board", "check", "PVTI_THIN"]);
  assert.ok(thinText.startsWith("보류: 빈 카드\n빠진 칸: 완료 조건, 대상 리포\n"), thinText);
  assert.match(thinText, /\n기본값: 범위 밖 칸이 없다\. 카드에 적지 않은 변경은 하지 않는다\.\n/);
  assert.equal(g.mutations().length, 0, "--apply 없이는 쓰지 않는다");

  // 일꾼은 --apply 하지 못한다.
  assert.equal(spawnSync("node", [BOT, "board", "check", "PVTI_THIN", "--apply"], { env: { ...w.env, BOT_ID: "issue" }, cwd: w.home }).status, 1);
  // 초안: 담당을 주인으로(Status 는 할 일 그대로, 완료로 옮기지 않는다), 본문 끝에 「## 확인 필요」 절을 더한다.
  const applied = check("PVTI_THIN", "--apply");
  assert.deepEqual(applied.applied, ["담당 → 주인", "본문에 「## 확인 필요」를 더했다"]);
  const [status, body] = g.mutations();
  assert.deepEqual([status.vars.i, status.vars.f, status.vars.o], ["PVTI_THIN", "F_owner", "O_me"]);
  assert.equal(body.op, "updateProjectV2DraftIssue");
  assert.equal(body.vars.d, "DI_PVTI_THIN");
  assert.ok(body.vars.b.startsWith(thin.trimEnd() + "\n\n## 확인 필요\n\n<!-- bot board -->"));
  assert.match(body.vars.b, /- 대상 리포: owner\/repo/);
  // 이미 물은 초안은 다시 쓰지 않는다. 원장의 본문 해시를 맞춰 tick 이 「답 왔다」로 알리지 않는다.
  g.set(g.item("PVTI_OK", { status: "할 일", body: full, due: "2026-11-26" }), g.item("PVTI_THIN", { title: "빈 카드", status: "할 일", owner: "주인", body: body.vars.b }));
  assert.deepEqual(check("PVTI_THIN", "--apply").applied, []);
  assert.equal(JSON.parse(w.run(["board", "tick", "--json"])).lines.filter((l) => l.startsWith("답 왔다")).length, 0);
  // 팀 리포(demo-user 밖) 이슈에는 댓글을 달지 않는다. 까닭은 원장에 남는다.
  g.set(g.item("PVTI_TEAM", { title: "팀 이슈", status: "할 일", type: "ISSUE", body: "## 목적\n고친다\n## 마감\n금요일\n" }));
  const teamBefore = g.mutations().length;
  assert.ok(check("PVTI_TEAM", "--apply").applied.includes("팀 리포라 댓글을 달지 않았다. 까닭은 원장에 남는다"));
  assert.equal(g.mutations().slice(teamBefore).filter((m) => m.op === "addComment").length, 0);
  // demo-user 리포 이슈 카드는 댓글로 묻는다.
  g.set(g.item("PVTI_ISS", { title: "이슈 카드", status: "할 일", type: "ISSUE", repo: "demo-user/r", body: "## 목적\n고친다\n## 마감\n금요일\n" }));
  const before = g.mutations().length;
  check("PVTI_ISS", "--apply");
  const comment = g.mutations().slice(before).find((m) => m.op === "addComment");
  assert.deepEqual([comment.vars.s, /빠진 칸: 완료 조건$/.test(comment.vars.b)], ["I_PVTI_ISS", true]);
});

test("board check 템플릿: AS-IS 와 TO-BE 가 없어도 막지 않고 기본값을 알린다. 제목 뒤 설명은 괜찮다. 본문이 4,000자를 넘으면 경고만 한다", () => {
  const w = world();
  const g = fakeBoard(w);
  const tail = "## 완료 조건\n- [ ] tsc 통과\n\n## 범위 밖\n배포\n\n리포: o/r\n";
  const asis = "## AS-IS\n지금은 깨진다\n\n", tobe = "## TO-BE · 운영자 카드\n| 장면 | 결과 |\n|---|---|\n| 고친다 | 된다 |\n\n";
  const card = (id, body) => g.item(id, { title: id, status: "할 일", due: "2026-11-26", body: `## 목적\n고친다\n\n${body}${tail}` });
  g.set(card("PVTI_NO", ""), card("PVTI_HALF", asis), card("PVTI_FULL", asis + tobe), card("PVTI_LONG", asis + tobe + `## 관련 문서\n${"가".repeat(4100)}\n\n`));
  const check = (item) => JSON.parse(w.run(["board", "check", item, "--json"]));
  const absent = (item) => check(item).defaults.map((d) => d.split(" ")[0]);
  assert.deepEqual([check("PVTI_NO").ok, check("PVTI_NO").missing, absent("PVTI_NO")], [true, [], ["AS-IS", "TO-BE"]]);
  assert.deepEqual(absent("PVTI_HALF"), ["TO-BE"]);
  assert.deepEqual([check("PVTI_FULL").ok, check("PVTI_FULL").warnings, absent("PVTI_FULL")], [true, [], []]);
  const long = check("PVTI_LONG");
  assert.equal(long.ok, true, "길이는 보류하지 않는다");
  assert.match(long.warnings.join("\n"), /본문이 4,000자를 넘는다 \(\d+자\)\. 일꾼은 4,096자까지만 받는다/);
  assert.match(w.run(["board", "check", "PVTI_NO"]), /^통과: PVTI_NO\n기본값: AS-IS 칸이 없다\. [^\n]*\n기본값: TO-BE 칸이 없다\. 완료 조건을 바뀐 뒤 동작으로 본다\./);
  // 경고는 화면에도 보인다.
  assert.match(w.run(["board", "check", "PVTI_LONG"]), /^통과: PVTI_LONG\n경고: 본문이 4,000자를 넘는다/);
  // 지금과 바뀐 뒤를 한 표로 비교하면 「AS-IS · TO-BE」 한 절로 두 칸을 채운다.
  g.set(card("PVTI_BOTH", "## AS-IS · TO-BE\n| | 지금 | 바뀐 뒤 |\n|---|---|---|\n| 초안 | 서버 | 하늘 |\n\n"), card("PVTI_ASONLY", "## AS-IS 와 문제\n깨진다\n\n"));
  assert.deepEqual([check("PVTI_BOTH").ok, check("PVTI_BOTH").missing, absent("PVTI_BOTH")], [true, [], []]);
  assert.deepEqual(absent("PVTI_ASONLY"), ["TO-BE"]);
  // `##` 바로 아래에 `###` 소제목만 있어도 그 절은 비지 않았다.
  g.set(g.item("PVTI_SUB", { title: "소제목", status: "할 일", due: "2026-11-26",
    body: `## 목적\n### 문제와 목적\n고친다\n\n## AS-IS · TO-BE\n### 지금과 바뀐 뒤\n| | 지금 | 바뀐 뒤 |\n|---|---|---|\n| 초안 | 서버 | 하늘 |\n\n## 결정 사항\n### 정한 것\n- 오름차순\n\n${tail}` }));
  assert.deepEqual([check("PVTI_SUB").ok, check("PVTI_SUB").missing, check("PVTI_SUB").decisions], [true, [], ["오름차순"]]);
});

test("board check 묶음: 종합 이슈는 막는 칸이 없다. 하위는 마감을 종합 이슈에서 물려받는다", () => {
  const p = pipeline();
  const { g, w } = p;
  const [U, S1, S2, S3] = umbrella(p);
  U.content.body = "## 목적\n### 문제와 목적\n묶음이다\n\n## 하위 순서\n1. 하위 1\n";
  g.set(U, S1, S2, S3);
  const check = (item) => JSON.parse(w.run(["board", "check", item, "--json"]));
  assert.deepEqual([check("PVTI_U").ok, check("PVTI_U").missing], [true, []]);
  assert.equal(w.run(["board", "check", "PVTI_U"]), "통과: 종합 U (종합 이슈: 하위를 GitHub 하위 목록 순서대로 맡긴다)\n");
  assert.deepEqual([check("PVTI_S1").ok, check("PVTI_S1").missing], [true, []]);
  assert.match(w.run(["board", "check", "PVTI_S1"]), /^통과: 하위 1 \(마감은 종합 이슈에서 물려받는다: 2026-11-30\)\n/);
  // 하위이면서 자기 하위가 있는 카드는 tick 이 부모 묶음에서 하위로 맡긴다. 그래서 하위로 본다.
  const N = g.item("PVTI_N", { title: "손자", type: "ISSUE", status: "할 일", body: p.okBody(), parent: "PVTI_S1" });
  S1.content.subIssues = { nodes: [{ id: "I_PVTI_N" }] };
  g.set(U, S1, S2, S3, N);
  assert.match(w.run(["board", "check", "PVTI_S1"]), /^통과: 하위 1 \(마감은 종합 이슈에서 물려받는다: 2026-11-30\)\n/);
  // 목적이나 하위 순서 절이 없어도 막지 않는다. 순서는 GitHub 하위 목록이다.
  U.content.body = "";
  g.set(U, S1, S2, S3);
  assert.equal(w.run(["board", "check", "PVTI_U"]), "통과: 종합 U (종합 이슈: 하위를 GitHub 하위 목록 순서대로 맡긴다)\n");
});

test("board check: 선택 칸(결정 사항·권한 예외·주인 몫)을 싣고, 상시 금지를 푸는 권한 예외는 보류, PR 카드는 보지 않는다", () => {
  const w = world();
  const g = fakeBoard(w);
  const base = "## 목적\n고친다. 리포: https://github.com/acm/api\n\n## AS-IS\n깨진다\n\n## TO-BE\n고쳐진다\n\n## 완료 조건\n- [ ] tsc 통과\n- [ ] PR 본문에 \"머지 전 사람이 할 일\"이 있다\n\n## 범위 밖\n- 앱\n\n## 마감\n금요일\n";
  const card = (id, extra, type) => g.item(id, { title: id, status: "할 일", body: base + extra, type });
  g.set(card("PVTI_SPEC", "\n## 결정 사항\n- 캐시는 끈다\n- 실패하면 기존 경로로 돌아간다\n\n## 권한 예외\n- 라벨 bug 를 붙여도 된다\n- 머지는 하지 않는다\n\n## 주인 몫\n- 운영 DB 데이터옮기기\n"),
    card("PVTI_BAN", "\n## 권한 예외\n- 테스트가 통과하면 머지해도 된다\n- 이슈를 닫아도 된다\n"),
    card("PVTI_PR", "", "PULL_REQUEST"));
  const check = (item) => JSON.parse(w.run(["board", "check", item, "--json"]));
  const spec = check("PVTI_SPEC");
  assert.deepEqual([spec.ok, spec.decisions, spec.exceptions, spec.forbidden], [true, ["캐시는 끈다", "실패하면 기존 경로로 돌아간다"], ["라벨 bug 를 붙여도 된다", "머지는 하지 않는다"], []]);
  // 「주인 몫」 절이 있으면 그 절만 쓴다. 완료 조건의 「머지 전」 줄은 주인 몫이 아니다.
  assert.deepEqual([spec.owner_steps, spec.owner_section], [["운영 DB 데이터옮기기"], true]);
  // 상시 금지(머지·이슈 닫기)를 푸는 권한 예외는 보류다.
  const ban = check("PVTI_BAN");
  assert.deepEqual([ban.ok, ban.missing, ban.forbidden], [false, [], ["테스트가 통과하면 머지해도 된다", "이슈를 닫아도 된다"]]);
  assert.match(w.run(["board", "check", "PVTI_BAN"]), /^보류: PVTI_BAN\n풀 수 없는 권한 예외: 테스트가 통과하면 머지해도 된다\n/);
  // PR 카드는 이미 만든 결과물이다.
  const pr = check("PVTI_PR");
  assert.deepEqual([pr.ok, pr.skipped], [true, "PR 카드는 게이트를 보지 않는다"]);
  assert.equal(w.run(["board", "check", "PVTI_PR"]), "통과: PVTI_PR (PR 카드는 게이트를 보지 않는다)\n");
});

test("board evidence: 가장 새 증거 표를 읽고, 코드는 observed + 링크, 나머지는 observed 이거나 주인 몫이어야 통과한다", () => {
  const w = world();
  w.run(["new", "swings", "--name", "스윙스"]);
  w.run(["boss", "set", "swings"]);
  const g = fakeBoard(w);
  const template = w.run(["board", "evidence", "--template"]);
  assert.match(template, /^## 증거\n\| 단계 \| 등급 \| 근거 \|/);
  const table = (code, test, link, review = "observed | https://github.com/o/r/pull/12#review") => `## 증거\n| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | ${code} | ${link} |\n| 테스트 | ${test} | \`npm test\` 42 통과 |\n| 리뷰 | ${review} |\n| 실DB·화면·배포 | not_observed | 주인 몫: 배포 뒤 화면 확인 |\n`;
  const at = (d) => `2026-11-0${d}T00:00:00Z`;
  const card = (comments, body = "## 목적\n고친다\n") => g.item("PVTI_V", { title: "검증 카드", status: "진행 중", type: "ISSUE", body, comments });
  const ev = () => JSON.parse(w.run(["board", "evidence", "PVTI_V", "--json"]));

  g.set(card([]));
  assert.deepEqual([ev().pass, ev().why], [false, ["증거 표가 없다"]]);
  // 일꾼 말뿐이면 모자란다.
  g.set(card([{ author: { login: "demo-user" }, body: table("reported", "observed", "고쳤다"), createdAt: at(1), url: "c1" }]));
  assert.deepEqual(ev().why, ["코드가 observed 가 아니다 (reported)"]);
  // 가장 새 표를 쓴다.
  g.set(card([{ author: { login: "demo-user" }, body: table("reported", "observed", "고쳤다"), createdAt: at(1), url: "c1" },
    { author: { login: "demo-user" }, body: table("observed", "observed", "https://github.com/o/r/pull/12"), createdAt: at(2), url: "c2" }]));
  const good = ev();
  assert.deepEqual([good.pass, good.found, good.rows["실DB·화면·배포"].grade, good.rows["코드"].note, good.owner_count], [true, "c2", "not_observed", "https://github.com/o/r/pull/12", 1]);
  // 코드는 observed 여도 그 행에 링크가 있어야 한다.
  g.set(card([{ author: { login: "demo-user" }, body: table("observed", "observed", "고쳤다"), createdAt: at(1), url: "c1" }]));
  assert.deepEqual(ev().why, ["코드 행에 PR 주소나 커밋이 없다"]);
  // 테스트·리뷰는 not_observed 여도 근거에 「주인 몫」이 있으면 된다. 근거 없는 not_observed 와 reported 는 모자란다.
  const owner = table("observed", "not_observed", "https://github.com/o/r/pull/12", "not_observed | 주인 몫 (SQL 검토)").replace("`npm test` 42 통과", "SQL 실행이라 봇이 돌릴 테스트가 없다. 주인 몫");
  g.set(card([{ author: { login: "demo-user" }, body: owner, createdAt: at(1), url: "c1" }]));
  assert.deepEqual([ev().pass, ev().owner_count, ev().owner_stages], [true, 3, ["테스트", "리뷰", "실DB·화면·배포"]]);
  assert.match(w.run(["board", "evidence", "PVTI_V"]), /^통과: 검증 카드 · 주인 몫 3건\n/);
  g.set(card([{ author: { login: "demo-user" }, body: table("observed", "not_observed", "https://github.com/o/r/pull/12", "reported | 했다"), createdAt: at(1), url: "c1" }]));
  assert.deepEqual(ev().why, ["테스트가 observed 도 주인 몫도 아니다 (not_observed)", "리뷰가 observed 도 주인 몫도 아니다 (reported)"]);
  g.set(card([{ author: { login: "demo-user" }, body: "| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | observed | https://github.com/o/r/pull/12 |\n", createdAt: at(1), url: "c1" }]));
  assert.deepEqual(ev().why, ["테스트 행이 없다"]);
  // 초안은 본문의 「## 증거」 절이다. 커밋 sha 도 링크다.
  g.set(g.item("PVTI_V", { title: "검증 카드", status: "진행 중", body: `## 목적\n고친다\n\n${table("observed", "observed", "커밋 a1b2c3d")}` }));
  assert.deepEqual([ev().pass, ev().found], [true, "body"]);

  // tick 은 증거를 알리지 않는다. 완료는 bot board done 이 판정한다.
  assert.deepEqual(JSON.parse(w.run(["board", "tick", "--json"])).lines, []);
  assert.match(w.run(["help"]), /bot board evidence --template/);
});

// 가짜 term: 보스는 t10 에서 돈다(에이전트 상태는 state 파일). 일꾼 쓰레드는 threads.json 에 카드별로 있다. run 은 쓰레드를 하나 더한다.
// ls 는 term 처럼 살아 있는 블록만 내고, --finished 면 끝난 것도 띄운 순서로 낸다. --label k=v 로 거른다.
// 부른 인자는 term-calls.jsonl 에 배열로 남는다.
function fakeTerm(w, bossHome) {
  const threads = path.join(w.home, "threads.json"), state = path.join(w.home, "state"), calls = path.join(w.home, "term-calls.jsonl");
  fs.writeFileSync(threads, "{}");
  fs.writeFileSync(state, "idle");
  fs.writeFileSync(calls, "");
  fs.writeFileSync(path.join(w.home, "term-stub"), `#!/usr/bin/env node
const fs = require("fs"), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
const all = JSON.parse(fs.readFileSync(${JSON.stringify(threads)}, "utf8"));
const label = (k) => args.map((a, i) => args[i - 1] === "--label" && a.startsWith(k + "=") ? a.slice(k.length + 1) : null).find(Boolean);
const out = (x) => console.log(JSON.stringify(x));
if (args[0] === "ls") {
  const boss = { address: "t10", state: "live", cwd: ${JSON.stringify(bossHome)}, labels: {}, pid: 10, status: { status: fs.readFileSync(${JSON.stringify(state)}, "utf8") } };
  const cards = Object.entries(all).filter(([k, v]) => !k.startsWith("_") && Array.isArray(v)).flatMap(([item, list]) => list.map((t) => ({ ...t, labels: { ...t.labels, "board.card": item } })));
  const want = args[args.indexOf("--label") + 1];
  const list = [boss, ...cards, ...(all._children ?? [])]
    .filter((t) => args.includes("--finished") || t.state === "live")
    .filter((t) => !args.includes("--label") || t.labels?.[want.split("=")[0]] === want.split("=").slice(1).join("="));
  out({ terminals: list });
}
else if (args[0] === "get" && args[1] === "t10") out({ pid: 10, status: { status: fs.readFileSync(${JSON.stringify(state)}, "utf8") } });
else if (args[0] === "run") {
  const item = label("board.card"), name = args[args.indexOf("--name") + 1], n = (all._seq = (all._seq ?? 0) + 1) - 1;
  const labels = {};
  args.forEach((a, i) => { if (args[i - 1] === "--label") labels[a.split("=")[0]] = a.split("=").slice(1).join("="); });
  const t = { address: "t5" + n, name, state: "live", status: { status: "working", turn: 0 }, labels, created_ms: n };
  (all[item] ??= []).push(t);
  fs.writeFileSync(${JSON.stringify(threads)}, JSON.stringify(all));
  out({ address: t.address });
}
else if (args[0] === "kill" || args[0] === "rm") {
  for (const list of Object.values(all)) {
    if (!Array.isArray(list)) continue;
    const i = list.findIndex((t) => t.address === args[1]);
    if (i < 0) continue;
    if (args[0] === "kill") Object.assign(list[i], { state: "finished", status: null });
    else list.splice(i, 1);
  }
  fs.writeFileSync(${JSON.stringify(threads)}, JSON.stringify(all));
}
`, { mode: 0o755 });
  const termCalls = () => fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // 카드 item 의 i 번째 쓰레드를 바꾼다.
  const setThread = (item, i, change) => { const all = JSON.parse(fs.readFileSync(threads, "utf8")); Object.assign(all[item][i], change); fs.writeFileSync(threads, JSON.stringify(all)); };
  // 일꾼 쓰레드 아래 하위 쓰레드(리뷰·구현)를 둔다. parent 로 이어진다.
  const setChild = (child) => { const all = JSON.parse(fs.readFileSync(threads, "utf8")); const list = (all._children ??= []); const i = list.findIndex((t) => t.address === child.address); if (i < 0) list.push(child); else Object.assign(list[i], child); fs.writeFileSync(threads, JSON.stringify(all)); };
  return { termCalls, setThread, setChild, setBoss: (s) => fs.writeFileSync(state, s), threads: () => JSON.parse(fs.readFileSync(threads, "utf8")) };
}

// 보스 없이 쓰는 세계: 가짜 term 은 보스 쓰레드(t10)를 두지만 보스 지정은 하지 않는다.
function pipeline() {
  const w = world();
  const tm = fakeTerm(w, w.home), g = fakeBoard(w);
  const tick = () => JSON.parse(w.run(["board", "tick", "--json"]));
  const ledgerFile = path.join(w.root, ".board", "ledger.json");
  const ledger = () => JSON.parse(fs.readFileSync(ledgerFile, "utf8")).cards;
  const runs = () => tm.termCalls().filter((a) => a[0] === "run");
  const okBody = (extra = "") => `## 목적\n고친다\n\n## AS-IS\n깨진다\n\n## TO-BE\n고쳐진다\n\n## 완료 조건\n- [ ] tsc 통과\n\n## 범위 밖\n배포\n\n리포: o/r\n${extra}`;
  const A = (extra = {}) => g.item("PVTI_A", { title: "카드 A", status: "할 일", owner: "봇", db: 1, due: "2026-11-26", body: okBody(), ...extra });
  return { w, tm, g, tick, ledger, runs, okBody, A, ledgerFile };
}

test("board dispatch: 담당이 「봇」인 카드에 일꾼 쓰레드 하나를 띄운다. 라벨·모델·지침·첫 말을 싣고, Status 를 진행 중으로 옮기고, 살아 있으면 또 띄우지 않고, 끝났으면 --again 일 때만 다시 띄운다", () => {
  const { w, tm, g, ledger, runs } = pipeline();
  const A = (extra = {}) => g.item("PVTI_A", { title: "카드 A", status: "할 일", owner: "봇", db: 1, body: "## 목적\n고친다\ntoken: ghp_abcdefghij12345678", ...extra });
  const R = (extra = {}) => g.item("PVTI_R", { title: "카드 R", status: "할 일", owner: "봇", type: "ISSUE", db: 7, body: "## 목적\n고친다", ...extra });
  const set = (a = A(), r = R()) => g.set(a, r, g.item("PVTI_NONE", { title: "담당 없음", status: "할 일" }), g.item("PVTI_ME", { title: "주인 카드", status: "할 일", owner: "주인" }), g.item("PVTI_D", { title: "문서", status: "할 일", owner: "봇", kind: "문서" }), g.item("PVTI_DONE", { title: "끝난 카드", status: "완료", owner: "봇" }));
  set();
  const dispatch = (...args) => execFileSync("node", [BOT, "board", "dispatch", ...args], { env: w.env, cwd: w.home, encoding: "utf8" });
  const bad = (...args) => spawnSync("node", [BOT, "board", "dispatch", ...args], { env: w.env, cwd: w.home, encoding: "utf8" });

  // 담당이 「봇」이 아니면 거절한다. 담당이 없는 카드도, 「주인」 카드도 같다. 문서와 완료 카드도 거절한다.
  assert.match(bad("PVTI_NONE").stderr, /담당이 「봇」인 카드만 띄운다\. 이 카드의 담당: 「없음」/);
  assert.match(bad("PVTI_ME").stderr, /이 카드의 담당: 「주인」/);
  assert.match(bad("PVTI_D").stderr, /문서 카드는 배차하지 않는다/);
  assert.match(bad("PVTI_DONE").stderr, /끝난 카드다\(완료\)/);
  assert.deepEqual([runs().length, g.mutations().length], [0, 0]);

  // 띄우기: 이름 card-…, 홈에서, 카드 라벨, 일꾼 지침 파일. 보스가 없어 bot.thread 라벨은 없다. BOT_ID 는 넘기지 않는다.
  // 모델 역할 bot-worker 를 넘긴다. 이 시험 기기에는 pi 설정과 로그인이 없어 고를 모델이 없다. --model 없이 pi 기본 모델로 띄운다.
  const d = JSON.parse(dispatch("PVTI_A", "--json"));
  assert.deepEqual([d.already, d.attempts, d.thread, d.model, d.role], [false, 1, { address: "t50", name: "card-d1" }, null, "bot-worker"]);
  const argv = runs()[0];
  const rules = path.join(path.dirname(BOT), "templates", "worker.md");
  assert.deepEqual(argv.slice(0, argv.length - 1), ["run", "--no-parent", "--name", "card-d1", "--cwd", w.home, "--label", "board.card=PVTI_A", "--json", "--",
    w.env.SHELL || "/bin/sh", "-lic", 'exec "$@"', "sh", "env", "-u", "BOT_ID", "AGENT_MODEL_ROLE=bot-worker", "pi", "--append-system-prompt", fs.realpathSync(rules)]);
  // 첫 말: 맡는다는 말, 카드 제목·주소·item, 노트 두 곳, 본문. 비밀값은 가린다.
  const notes = path.join(w.root, ".board", "notes");
  assert.equal(argv.at(-1), ["이 카드를 맡는다. 잡으면 Status 를 진행 중으로 바꾼다.", "카드: 카드 A", "https://github.com/users/demo-user/projects/9?pane=issue&itemId=1", "item: PVTI_A",
    `리포 노트: ${notes}/<owner>-<repo>.md (대상 리포를 정하면 그 이름이다)`, `카드 노트: ${notes}/cards/PVTI_A.md`, "후속 원본: 카드 A https://github.com/users/demo-user/projects/9?pane=issue&itemId=1", "",
    // 빈 칸은 막지 않고 기본값을 첫 말에 싣는다.
    "## 빈 칸 기본값", "- AS-IS 칸이 없다. 시작하기 전에 지금 동작을 직접 확인해 카드 노트에 적는다.", "- TO-BE 칸이 없다. 완료 조건을 바뀐 뒤 동작으로 본다.",
    "- 범위 밖 칸이 없다. 카드에 적지 않은 변경은 하지 않는다.", "- 마감이 없다. 마감 없이 진행한다.", "",
    "## 목적", "고친다", "token: [가림]"].join("\n"));
  assert.ok(fs.statSync(path.join(notes, "cards")).isDirectory());
  // 담당은 이미 「봇」이라 다시 찍지 않는다. Status 만 진행 중(S1)으로 옮긴다. 귓속말은 보내지 않는다.
  assert.deepEqual(g.mutations().map((m) => [m.op, m.vars.i, m.vars.f, m.vars.o]), [["updateProjectV2ItemFieldValue", "PVTI_A", "F_status", "S1"]]);
  assert.equal(tm.termCalls().filter((a) => a[0] === "send").length, 0);
  assert.equal(fs.existsSync(path.join(w.root, ".dms", "log.jsonl")), false);
  // 원장: 쓰레드, 모델, 역할, 띄운 때, 시도 수, 배차 때 스펙 해시.
  const rec = ledger().PVTI_A;
  assert.deepEqual([rec.thread, rec.model, rec.role, rec.attempts, typeof rec.dispatched_at, typeof rec.spec_hash], [{ address: "t50", name: "card-d1" }, null, "bot-worker", 1, "number", "string"]);
  assert.equal(rec.events.at(-1).text, "배차: 일꾼 쓰레드 card-d1 (1번째, pi 기본 모델 · bot-worker · 쓸 모델 없음)");

  // 멱등: 살아 있는 쓰레드가 있으면 또 띄우지 않는다. --again 이어도 같다.
  set(A({ status: "진행 중" }));
  assert.match(dispatch("PVTI_A"), /card-d1가 아직 일한다\. 다시 띄우지 않았다/);
  assert.equal(JSON.parse(dispatch("PVTI_A", "--again", "--json")).already, true);
  // 턴을 마친 pi(idle, turn 1 이상)는 끝난 쓰레드다. --again 없이는 거절한다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 3 } });
  assert.match(bad("PVTI_A").stderr, /card-d1는 끝났다\. 다시 띄우려면 --again/);
  assert.equal(runs().length, 1);
  const again = JSON.parse(dispatch("PVTI_A", "--again", "--model", "openai/gpt-6", "--json"));
  assert.deepEqual([again.already, again.attempts, again.thread.name, again.model], [false, 2, "card-d1-2", "openai/gpt-6"]);
  assert.deepEqual(runs()[1].slice(runs()[1].indexOf("pi") - 1, runs()[1].indexOf("pi") + 3), ["AGENT_MODEL_ROLE=bot-worker", "pi", "--model", "openai/gpt-6"]);
  assert.equal(g.mutations().length, 1, "이미 진행 중이면 Status 를 다시 찍지 않는다");

  // 이슈 카드는 리포 이름과 번호로 이름을 짓고, 리포 노트 위치를 첫 말에 싣는다.
  const r = JSON.parse(dispatch("PVTI_R", "--json"));
  assert.equal(r.thread.name, "card-r-7");
  assert.match(runs()[2].at(-1), new RegExp(`리포 노트: ${notes}/o-r\\.md\\n카드 노트: ${notes}/cards/PVTI_R\\.md`));
  // 낱장 카드의 후속 원본은 그 카드 자신이다.
  assert.match(runs()[2].at(-1), /후속 원본: 카드 R https:\/\/github\.com\/o\/r\/issues\/7\n/);

  // 보스가 있으면 bot.thread 라벨을 단다. 보스 없이도 위에서 떴다.
  const st = JSON.parse(w.run(["board", "status", "--json"])).cards.find((c) => c.item_id === "PVTI_A");
  assert.deepEqual([st.owner_name, st.thread.name, st.attempts, st.model, st.role, st.last_event.text], ["봇", "card-d1-2", 2, "openai/gpt-6", "bot-worker", "배차: 일꾼 쓰레드 card-d1-2 (2번째, openai/gpt-6 · bot-worker)"]);
});

// ---------- 일꾼 모델 ----------
// 이 기기 pi 설정: 기본 모델과 로그인. q 시험과 같은 꼴이다. 한도는 이 시험의 상태 폴더에만 쓴다.
function piLogin(w) {
  fs.mkdirSync(w.env.PI_CODING_AGENT_DIR, { recursive: true });
  fs.writeFileSync(path.join(w.env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-opus-5-5", defaultThinkingLevel: "xhigh" }));
  fs.writeFileSync(path.join(w.env.PI_CODING_AGENT_DIR, "auth.json"), JSON.stringify({ anthropic: {}, devin: {}, "openai-codex": {} }));
  w.env.AGENT_MODEL_STATE_DIR = path.join(w.home, "model-state");
}
// 한도 상태 파일에 모델(또는 provider)을 적는다. min 분 뒤 해제.
const modelLimit = (w, key, min, text = "Codex error: The usage limit has been reached") => {
  const d = path.join(w.env.AGENT_MODEL_STATE_DIR, "model-limits");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`), JSON.stringify({ key, model: key.split(":")[1], until: Date.now() + min * 60000, known: true, text, at: Date.now() }));
};
// 일꾼 실행 인자에서 env 뒤 역할과 pi 의 --model 을 꺼낸다.
const launchOf = (argv) => {
  const pi = argv.indexOf("pi");
  return { role: argv.slice(argv.indexOf("env"), pi).find((a) => a.startsWith("AGENT_MODEL_ROLE="))?.split("=")[1] ?? null, model: argv[pi + 1] === "--model" ? argv[pi + 2] : null };
};

test("board dispatch 일꾼 모델: 역할 bot-worker 를 넘기고 역할 파일의 첫 모델로 띄운다. 한도에 걸린 모델은 건너뛰고, 쓸 모델이 없으면 pi 기본 모델로 띄운다. 원장과 기록에 역할이 남는다", () => {
  const { w, tm, g, ledger, runs } = pipeline();
  piLogin(w);
  const card = (id, db) => g.item(id, { title: `카드 ${id}`, status: "할 일", owner: "봇", db, body: "## 목적\n고친다" });
  g.set(card("PVTI_A", 1), card("PVTI_B", 2), card("PVTI_C", 3));
  const dispatch = (...args) => JSON.parse(execFileSync("node", [BOT, "board", "dispatch", ...args, "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }));
  const log = () => { try { return fs.readFileSync(path.join(w.env.AGENT_MODEL_STATE_DIR, "model-fallback.log"), "utf8"); } catch { return ""; } };

  // 첫 모델 default 는 이 기기 pi 의 기본 모델이다. 예전과 같은 모델을 이제 --model 로 밝혀 준다.
  const a = dispatch("PVTI_A");
  assert.deepEqual([a.model, a.role], ["anthropic/claude-opus-5-5:xhigh", "bot-worker"]);
  assert.deepEqual(launchOf(runs()[0]), { role: "bot-worker", model: "anthropic/claude-opus-5-5:xhigh" });
  assert.equal(runs()[0].at(-1).split("\n")[0], "이 카드를 맡는다. 잡으면 Status 를 진행 중으로 바꾼다.", "첫 말은 맨 끝에 둔다");
  assert.deepEqual([ledger().PVTI_A.model, ledger().PVTI_A.role, ledger().PVTI_A.events.at(-1).text], ["anthropic/claude-opus-5-5:xhigh", "bot-worker", "배차: 일꾼 쓰레드 card-d1 (1번째, anthropic/claude-opus-5-5:xhigh · bot-worker)"]);

  // anthropic 계정이 한도면 해제 전까지 처음부터 건너뛴다. 로그에 「<모델> 한도 → <새 모델>」 한 줄을 남긴다.
  modelLimit(w, "provider:anthropic", 20);
  dispatch("PVTI_B");
  assert.deepEqual(launchOf(runs()[1]), { role: "bot-worker", model: "devin/claude-opus-5-5:xhigh" });
  assert.match(log(), /anthropic\/claude-opus-5-5:xhigh 한도 → devin\/claude-opus-5-5:xhigh · bot-worker · 해제 \d\d:\d\d/);
  assert.equal(ledger().PVTI_B.events.at(-1).text, "배차: 일꾼 쓰레드 card-d2 (1번째, devin/claude-opus-5-5:xhigh · bot-worker)");

  // 모든 모델이 멀리 한도면 --model 없이 띄운다. 로그인 어림이 틀린 기기에서도 일꾼은 뜬다. 한도면 일꾼 pi 의 확장이 기다리거나 멈춘다.
  for (const k of ["provider:devin", "provider:openai-codex"]) modelLimit(w, k, 90);
  modelLimit(w, "provider:anthropic", 90);
  const c = dispatch("PVTI_C");
  assert.deepEqual([c.model, c.role], [null, "bot-worker"]);
  assert.deepEqual(launchOf(runs()[2]), { role: "bot-worker", model: null });
  assert.equal(ledger().PVTI_C.events.at(-1).text, "배차: 일꾼 쓰레드 card-d3 (1번째, pi 기본 모델 · bot-worker · 쓸 모델 없음)");
  assert.match(log(), /쓸 모델 없음 · bot-worker · .*devin\/claude-opus-5-5:xhigh 「Codex error: The usage limit has been reached」 해제 \d\d:\d\d.* · bot 일꾼은 pi 기본 모델로 띄운다/);

  // 손으로 준 --model 은 고르지 않고 그 모델로 시작한다. 역할은 그대로 넘긴다. 한도에서는 확장이 역할 순서로 넘어간다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 3 } });
  const m = dispatch("PVTI_A", "--again", "--model", "openai/gpt-6");
  assert.deepEqual([m.model, m.role], ["openai/gpt-6", "bot-worker"]);
  assert.deepEqual(launchOf(runs()[3]), { role: "bot-worker", model: "openai/gpt-6" });
});

// ---------- 일꾼 모델: 진짜 pi ----------
// bot board dispatch 가 term 에 넘긴 실행 인자를 env 부터 그대로 돌린다. pi 만 가짜 모델 서버를 쓰는 -p 실행으로 감싼다.
// 확장은 이 리포의 model-fallback 하나만 건다. 가짜 서버는 실제로 받은 codex 한도 문구를 낸다.
const FALLBACK_EXT = path.join(path.dirname(BOT), "..", "..", "pi", "extensions", "model-fallback");
const CODEX_LIMIT = "Codex error: The usage limit has been reached";
const HAS_PI = spawnSync("pi", ["--version"], { encoding: "utf8" }).status === 0;
const FAKE_PROVIDER = `export default function (pi: any) {
  const m = (id: string) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 });
  const base = \`http://127.0.0.1:\${process.env.FAKE_PORT}/v1\`;
  pi.registerProvider("fa", { baseUrl: base, apiKey: "x", api: "openai-completions", models: [m("claude-a")] });
  pi.registerProvider("fb", { baseUrl: base, apiKey: "x", api: "openai-completions", models: [m("gpt-a")] });
  pi.registerProvider("fc", { baseUrl: base, apiKey: "x", api: "openai-completions", models: [m("gemini-a")] });
}
`;
// 가짜 모델 서버: OpenAI Chat Completions 꼴. fail[모델] 이면 그 문구로 실패한다. 받은 모델 순서를 남긴다.
function fakeModels(fail) {
  const requests = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const j = JSON.parse(body || "{}");
      requests.push(j.model);
      if (fail[j.model]) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: fail[j.model], type: "error" } })); }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`);
      chunk({ id: "1", object: "chat.completion.chunk", model: j.model, choices: [{ index: 0, delta: { role: "assistant", content: `${j.model} 가 답했다` }, finish_reason: null }] });
      chunk({ id: "1", object: "chat.completion.chunk", model: j.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve({ port: srv.address().port, requests, close: () => srv.close() })));
}
async function realWorker(roles, fail) {
  const p = pipeline();
  const { w } = p;
  // 역할 파일은 이 시험의 것이다. 가짜 provider 는 로그인이 필요 없다. pi 는 한 번만 다시 해 본다.
  w.env.AGENT_MODEL_ROLES = path.join(w.home, "roles.json");
  fs.writeFileSync(w.env.AGENT_MODEL_ROLES, JSON.stringify({ waitMinutes: 30, holdMinutes: 60, otherCompany: [], roles: { "bot-worker": roles } }));
  w.env.AGENT_MODEL_STATE_DIR = path.join(w.home, "model-state");
  fs.mkdirSync(w.env.PI_CODING_AGENT_DIR, { recursive: true });
  fs.writeFileSync(path.join(w.env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ defaultProvider: "fa", defaultModel: "claude-a", retry: { enabled: true, maxRetries: 1, baseDelayMs: 10 } }));
  const srv = await fakeModels(fail);
  const fake = path.join(w.home, "fake-provider.ts");
  fs.writeFileSync(fake, FAKE_PROVIDER);
  const bin = path.join(w.home, "pi-bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "pi"), `#!/bin/sh\nexec ${JSON.stringify(execFileSync("sh", ["-c", "command -v pi"], { encoding: "utf8" }).trim())} -p --no-session -ne -e ${JSON.stringify(fake)} -e ${JSON.stringify(FALLBACK_EXT)} "$@"\n`, { mode: 0o755 });
  // 일꾼 쓰레드 하나를 띄우고, term 이 받은 실행 인자를 env 부터 돌린다. 셸은 건너뛴다. 로그인 셸이 PATH 를 바꾼다.
  const work = (...args) => {
    p.g.set(p.g.item("PVTI_W", { title: "카드 W", status: "할 일", owner: "봇", db: 1, body: "## 목적\n고친다" }));
    execFileSync("node", [BOT, "board", "dispatch", "PVTI_W", ...args], { env: w.env, cwd: w.home });
    const argv = p.runs().at(-1);
    const cmd = argv.slice(argv.indexOf("env"));
    return new Promise((resolve) => {
      const child = spawn(cmd[0], cmd.slice(1), { env: { ...w.env, PATH: `${bin}:${w.env.PATH}`, PI_OFFLINE: "1", FAKE_PORT: String(srv.port) }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("exit", (code) => resolve({ code, out, err, argv }));
    });
  };
  const log = () => { try { return fs.readFileSync(path.join(w.env.AGENT_MODEL_STATE_DIR, "model-fallback.log"), "utf8"); } catch { return ""; } };
  return { ...p, srv, work, log };
}

test("board dispatch 일꾼 모델(진짜 pi): 첫 모델이 한도에 걸리면 같은 역할의 다음 모델로 같은 일을 잇는다", { skip: !HAS_PI && "pi 가 없다" }, async () => {
  const t = await realWorker(["default", "fb/gpt-a"], { "claude-a": CODEX_LIMIT });
  try {
    const r = await t.work();
    assert.deepEqual(launchOf(r.argv), { role: "bot-worker", model: "fa/claude-a" });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "gpt-a 가 답했다");
    assert.deepEqual(t.srv.requests, ["claude-a", "gpt-a"]);
    assert.match(r.err, /fa\/claude-a 한도 → fb\/gpt-a · bot-worker · 해제 모름/);
    assert.match(t.log(), /fa\/claude-a 한도 → fb\/gpt-a · bot-worker/);
  } finally { t.srv.close(); }
});

test("board dispatch 일꾼 모델(진짜 pi): 손으로 준 --model 로 시작하고, 한도에 걸리면 역할 순서의 첫 모델로 넘어간다", { skip: !HAS_PI && "pi 가 없다" }, async () => {
  const t = await realWorker(["fa/claude-a", "fb/gpt-a"], { "gemini-a": CODEX_LIMIT });
  try {
    const r = await t.work("--model", "fc/gemini-a");
    assert.deepEqual(launchOf(r.argv), { role: "bot-worker", model: "fc/gemini-a" });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "claude-a 가 답했다");
    assert.deepEqual(t.srv.requests, ["gemini-a", "claude-a"], "손으로 준 모델이 먼저, 그다음은 역할 순서다");
    assert.match(r.err, /fc\/gemini-a 한도 → fa\/claude-a · bot-worker · 해제 모름/);
  } finally { t.srv.close(); }
});

test("board tick: 담당 「봇」 카드를 게이트를 거쳐 직접 띄운다. 담당이 봇이 아니거나 게이트가 보류인 카드는 띄우지 않는다", () => {
  const { w, tm, g, tick, runs, okBody, A, ledger } = pipeline();
  const thin = "## 목적\n앱 지표\n";
  g.set(A(), g.item("PVTI_NONE", { title: "담당 없음", status: "할 일", body: okBody() }), g.item("PVTI_ME", { title: "주인 카드", status: "할 일", owner: "주인", body: okBody() }),
    g.item("PVTI_THIN", { title: "빈 카드", status: "할 일", owner: "봇", body: thin }), g.item("PVTI_D", { title: "문서", status: "할 일", owner: "봇", kind: "문서" }),
    g.item("PVTI_WIP", { title: "진행 카드", status: "진행 중", owner: "주인", body: okBody() }));
  const t = tick();
  // 보스가 없어도 끝까지 돈다(예전에는 nameOf(null)에서 죽었다).
  assert.deepEqual([t.to, t.sent], [null, false]);
  assert.equal(t.lines.length, 3);
  assert.match(w.run(["board", "tick"]), /^알림 \d+건\. 메인 보스가 없어 보내지 않았다\./);
  // 띄운 것은 A 하나. 담당 없음·주인·문서·진행 중(주인)은 띄우지 않는다. 빈 카드는 게이트 보류다.
  assert.deepEqual(runs().map((a) => a[a.indexOf("--name") + 1]), ["card-d1"]);
  assert.deepEqual(t.lines.filter((l) => l.startsWith("띄움")), ["띄움: 카드 A (PVTI_A) 일꾼 쓰레드 card-d1 (1번째)"]);
  assert.ok(t.lines.includes("승인 대기: 담당 없음 (PVTI_NONE) 담당을 「봇」으로 찍으면 일꾼이 맡는다"));
  // 종류가 「하위」인 후속 낱장은 묶음 카드로 알리므로 따로 알리지 않는다.
  g.set(A(), g.item("PVTI_FU", { title: "묶음 후속 · 낱장이 고쳐진다", status: "할 일", kind: "하위", body: okBody() }), g.item("PVTI_FB", { title: "묶음 후속 · 남은 문제를 정한다", status: "할 일", body: okBody() }));
  const tf = tick().lines;
  assert.ok(!tf.some((l) => l.includes("PVTI_FU")), tf.join("\n"));
  assert.ok(tf.includes("승인 대기: 묶음 후속 · 남은 문제를 정한다 (PVTI_FB) 담당을 「봇」으로 찍으면 일꾼이 맡는다"));
  assert.match(t.lines.find((l) => l.startsWith("게이트 보류")), /^게이트 보류: 빈 카드 \(PVTI_THIN\) 빠진 칸: 완료 조건, 대상 리포\. 담당을 「주인」으로 돌렸다$/);
  // 빈 카드: 담당을 주인으로(O_me), 본문에 확인 필요 절. 완료(S2)로는 어떤 카드도 옮기지 않는다.
  const ms = g.mutations();
  assert.ok(ms.some((m) => m.vars.i === "PVTI_THIN" && m.vars.f === "F_owner" && m.vars.o === "O_me"));
  assert.ok(ms.some((m) => m.op === "updateProjectV2DraftIssue" && m.vars.b.includes("## 확인 필요")));
  assert.ok(ms.every((m) => !(m.vars.f === "F_status" && m.vars.o === "S2")));
  assert.equal(ledger().PVTI_A.attempts, 1);
  // 다음 tick: 같은 카드를 다시 띄우지 않는다. A 는 진행 중이고 쓰레드가 일한다.
  g.set(A({ status: "진행 중" }));
  assert.deepEqual(tick().lines, []);
  assert.equal(runs().length, 1);
});

test("board tick: 일꾼 쓰레드는 동시에 2개까지다. 자리가 나면 세 번째 카드를 띄운다", () => {
  const { tm, g, tick, runs, okBody } = pipeline();
  const C = (n, status = "할 일") => g.item(`PVTI_${n}`, { title: `카드 ${n}`, status, owner: "봇", db: n.charCodeAt(0) - 64, due: "2026-11-26", body: okBody() });
  g.set(C("A"), C("B"), C("C"));
  assert.equal(tick().lines.filter((l) => l.startsWith("띄움")).length, 2);
  assert.deepEqual(runs().map((a) => a[a.indexOf("--label") + 1]), ["board.card=PVTI_A", "board.card=PVTI_B"]);
  // 둘이 일하는 동안에는 C 를 띄우지 않는다.
  g.set(C("A", "진행 중"), C("B", "진행 중"), C("C"));
  assert.deepEqual(tick().lines, []);
  assert.equal(runs().length, 2);
  // A 가 끝나 완료되면 자리가 하나 난다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 4 } });
  g.set(C("A", "완료"), C("B", "진행 중"), C("C"));
  assert.deepEqual(tick().lines, ["띄움: 카드 C (PVTI_C) 일꾼 쓰레드 card-d3 (1번째)"]);
  assert.equal(runs().length, 3);
});

test("board tick: 턴만 마친 쓰레드에는 「계속하라」를 1번 보내고 새 쓰레드는 띄우지 않는다. 그 뒤에도 표시가 없으면 주인에게 돌린다. 막혀서 돌린 카드나 완료 카드는 건드리지 않는다", () => {
  const { tm, g, tick, runs, A, ledger, w } = pipeline();
  const sends = () => tm.termCalls().filter((a) => a[0] === "send");
  g.set(A());
  assert.equal(tick().lines.length, 1);
  // 쓰레드가 살아 있는데 턴을 마쳤고 카드는 진행 중 그대로: 같은 쓰레드에 「계속하라」를 보낸다. 새 쓰레드는 없다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 2 } });
  g.set(A({ status: "진행 중" }));
  assert.deepEqual(tick().lines, ["계속하라: 카드 A (PVTI_A) 일꾼 쓰레드 card-d1에 이어 하라고 보냈다"]);
  assert.equal(runs().length, 1);
  assert.equal(sends().length, 1);
  const [, to, text] = sends()[0];
  assert.equal(to, "t50");
  assert.ok(!text.includes("\n"), "term send 는 한 줄로 보낸다");
  assert.match(text, /계속하라/);
  assert.ok(text.includes(path.join(w.root, ".board", "notes", "cards", "PVTI_A.md")));
  assert.match(text, /bot board done PVTI_A/);
  assert.equal(ledger().PVTI_A.nudged.address, "t50");
  assert.equal(ledger().PVTI_A.attempts, 1);
  // 받은 쓰레드가 다시 일하는 동안에는 아무것도 하지 않는다.
  tm.setThread("PVTI_A", 0, { status: { status: "working", turn: 3 } });
  assert.deepEqual(tick().lines, []);
  // 그 턴도 표시 없이 끝나면 또 보내지 않고, 새로 띄우지 않고, 담당을 주인으로 Status 를 할 일로 돌린다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 3 } });
  const before = g.mutations().length;
  assert.deepEqual(tick().lines, ["주인에게 돌림: 카드 A (PVTI_A) 일꾼이 표시 없이 2번 끝났다"]);
  assert.deepEqual([runs().length, sends().length], [1, 1]);
  const ms = g.mutations().slice(before);
  assert.ok(ms.some((m) => m.vars.f === "F_owner" && m.vars.o === "O_me"));
  assert.ok(ms.some((m) => m.vars.f === "F_status" && m.vars.o === "S0"));
  assert.match(ms.find((m) => m.op === "updateProjectV2DraftIssue").vars.b, /## 확인 필요\n\n<!-- bot board --> 일꾼 쓰레드 card-d1가 완료도 막힘도 남기지 않고 2번 끝났다/);
  assert.ok(ms.every((m) => m.vars.o !== "S2"), "tick 은 완료로 옮기지 않는다");
  // 돌려받은 카드(담당 주인)는 이후 tick 이 건드리지 않는다.
  g.set(A({ owner: "주인" }));
  assert.deepEqual(tick().lines, []);
  assert.deepEqual([runs().length, sends().length], [1, 1]);
  // 일꾼이 직접 막혀서 주인에게 돌린 카드(할 일 + 주인)와 완료 카드는 그대로 둔다.
  g.set(A({ owner: "주인" }), g.item("PVTI_X", { title: "완료 카드", status: "완료", owner: "봇" }));
  assert.deepEqual(tick().lines, []);
});

test("board tick: 표시 없이 끝났는데 쓰레드가 사라졌으면 새로 띄우고, 첫 말에 노트 위치와 앞 회차 요약을 넣는다", () => {
  const { w, tm, g, tick, runs, A, ledger } = pipeline();
  const sends = () => tm.termCalls().filter((a) => a[0] === "send");
  const note = path.join(w.root, ".board", "notes", "cards", "PVTI_A.md");
  g.set(A());
  tick();
  // 일꾼이 한 줄을 끝내고 노트에 체크한 뒤 쓰레드가 사라졌다.
  fs.writeFileSync(note, "# 카드 A\n\n- [x] tsc 통과 · abc1234\n");
  tm.setThread("PVTI_A", 0, { state: "finished", status: null });
  g.set(A({ status: "진행 중" }));
  assert.deepEqual(tick().lines, ["다시 띄움: 카드 A (PVTI_A) 일꾼 쓰레드 card-d1-2 (2번째)"]);
  assert.deepEqual([runs().length, sends().length], [2, 0]);
  const first = runs()[1].at(-1);
  assert.ok(first.includes(`카드 노트: ${note}`));
  assert.match(first, /## 앞 회차\n- 앞 쓰레드 card-d1 가 완료도 막힘도 남기지 않고 사라졌다\. 같은 스펙을 이어 한다\./);
  assert.match(first, /배차: 일꾼 쓰레드 card-d1 \(1번째/);
  assert.match(first, /카드 노트 끝:\n# 카드 A\n\n- \[x\] tsc 통과 · abc1234/);
  assert.match(first, /체크한 완료 조건은 다시 만들지 않고 확인만 한다/);
  assert.ok(first.indexOf("## 앞 회차") < first.indexOf("## 목적"), "앞 회차는 본문보다 먼저 온다");
  // 두 번째 쓰레드도 사라지면 주인에게 돌린다.
  tm.setThread("PVTI_A", 1, { state: "finished", status: null });
  assert.deepEqual(tick().lines, ["주인에게 돌림: 카드 A (PVTI_A) 일꾼이 표시 없이 2번 끝났다"]);
  assert.equal(ledger().PVTI_A.attempts, 2);
});

test("board tick: 막혀서 주인에게 돌아간 카드를 주인이 다시 맡기면 새 회차다. 게이트를 다시 보고 새 쓰레드로 띄우며, 앞 대화는 잇지 않고 앞 회차 요약만 넘긴다", () => {
  const { w, tm, g, tick, runs, A, okBody, ledger } = pipeline();
  const sends = () => tm.termCalls().filter((a) => a[0] === "send");
  g.set(A());
  tick();
  const firstHash = ledger().PVTI_A.spec_hash;
  // 일꾼이 막혀서 스스로 할 일 + 담당 주인으로 돌리고 턴을 마쳤다. 회차 요약을 노트에 남겼다.
  fs.writeFileSync(path.join(w.root, ".board", "notes", "cards", "PVTI_A.md"), "## 회차 요약 2026-11-24 11:50\n결과: 막힘. 정렬 방향이 서로 모순이다\n");
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 2 } });
  g.set(A({ owner: "주인" }));
  tick();
  assert.equal(runs().length, 1);
  // 주인이 스펙을 고치고 다시 「봇」을 찍었다.
  g.set(A({ body: okBody("\n## 결정 사항\n- 오름차순으로 한다\n") }));
  assert.deepEqual(tick().lines, ["새 회차 띄움: 카드 A (PVTI_A) 일꾼 쓰레드 card-d1-r2 (2회차)"]);
  assert.deepEqual([runs().length, sends().length], [2, 0], "앞 쓰레드에 이어 하라고 보내지 않는다");
  const first = runs()[1].at(-1);
  assert.match(first, /## 앞 회차\n- 앞 쓰레드 card-d1 는 막혀서 주인에게 돌아갔다\. 주인이 카드를 고쳐 다시 맡겼다\. 새 계약이다\. 앞 대화는 잇지 않는다\./);
  assert.match(first, /결과: 막힘\. 정렬 방향이 서로 모순이다/);
  assert.match(first, /## 결정 사항\n- 오름차순으로 한다/);
  const rec = ledger().PVTI_A;
  assert.deepEqual([rec.round, rec.attempts, rec.nudged ?? null, rec.thread.name], [2, 1, null, "card-d1-r2"]);
  assert.notEqual(rec.spec_hash, firstHash, "새 회차는 고친 스펙으로 동결한다");
  // 막혀 있던 동안 tick 이 앞 쓰레드를 정리했다.
  assert.deepEqual(tm.termCalls().filter((a) => a[0] === "kill").map((a) => a[1]), ["t50"]);
  assert.deepEqual(tm.threads().PVTI_A.map((t) => t.name), ["card-d1-r2"]);
  // 새 회차에서도 재시도는 한 번이다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 2 } });
  g.set(A({ status: "진행 중", body: okBody("\n## 결정 사항\n- 오름차순으로 한다\n") }));
  assert.deepEqual(tick().lines, ["계속하라: 카드 A (PVTI_A) 일꾼 쓰레드 card-d1-r2에 이어 하라고 보냈다"]);
});

test("board tick: 카드가 완료나 차단이 되면 끝난 일꾼 쓰레드와 하위 쓰레드를 끈다. 일하는 쓰레드와 표시 없이 끝난 쓰레드는 남긴다", () => {
  const { tm, g, tick, ledger, okBody } = pipeline();
  const C = (n, extra = {}) => g.item(`PVTI_${n}`, { title: `카드 ${n}`, status: "할 일", owner: "봇", db: n.charCodeAt(0) - 64, due: "2026-11-26", body: okBody(), ...extra });
  const kills = () => tm.termCalls().filter((a) => a[0] === "kill").map((a) => a[1]);
  const rms = () => tm.termCalls().filter((a) => a[0] === "rm").map((a) => a[1]);
  g.set(C("A"), C("B"));
  tick();
  // A 의 리뷰 하위는 끝났고, B 의 구현 하위는 아직 일한다.
  tm.setChild({ address: "t70", name: "review-a", parent: "t50", state: "live", status: { status: "idle", turn: 1 } });
  tm.setChild({ address: "t71", name: "coding-b", parent: "t51", state: "live", status: { status: "working", turn: 0 } });
  // A 는 완료, B 는 일꾼이 막혀서 할 일 + 담당 주인. 두 일꾼 쓰레드 모두 턴을 마쳤다.
  tm.setThread("PVTI_A", 0, { status: { status: "idle", turn: 5 } });
  tm.setThread("PVTI_B", 0, { status: { status: "idle", turn: 3 } });
  g.set(C("A", { status: "완료" }), C("B", { owner: "주인" }));
  assert.deepEqual(tick().lines, [], "정리는 알리지 않는다");
  assert.deepEqual(kills().sort(), ["t50", "t51", "t70"]);
  assert.deepEqual(rms().sort(), ["t50", "t51", "t70"]);
  assert.equal(ledger().PVTI_A.cleaned, true);
  assert.ok(!ledger().PVTI_B.cleaned, "일하는 하위가 남아 있으면 아직 정리가 끝나지 않았다");
  assert.match(ledger().PVTI_A.events.at(-1).text, /^정리: card-d1, review-a 를 껐다$/);
  // 하위가 끝나면 다음 tick 이 마저 끈다. 정리가 끝난 카드는 다시 보지 않는다.
  tm.setChild({ address: "t71", status: { status: "idle", turn: 1 } });
  tick();
  assert.deepEqual(kills().sort(), ["t50", "t51", "t70", "t71"]);
  assert.equal(ledger().PVTI_B.cleaned, true);
  tick();
  assert.equal(kills().length, 4);
  // 진행 중 카드의 턴만 마친 쓰레드는 끄지 않는다. 「계속하라」를 보낼 대상이다.
  g.set(C("A", { status: "완료" }), C("B", { owner: "주인" }), C("C"));
  tick();
  tm.setThread("PVTI_C", 0, { status: { status: "idle", turn: 2 } });
  g.set(C("A", { status: "완료" }), C("B", { owner: "주인" }), C("C", { status: "진행 중" }));
  assert.deepEqual(tick().lines, ["계속하라: 카드 C (PVTI_C) 일꾼 쓰레드 card-d3에 이어 하라고 보냈다"]);
  assert.equal(kills().length, 4);
  // 완료 카드인데 일꾼이 아직 마지막 턴을 도는 중이면 남긴다.
  tm.setThread("PVTI_C", 0, { status: { status: "working", turn: 3 } });
  g.set(C("A", { status: "완료" }), C("B", { owner: "주인" }), C("C", { status: "완료" }));
  tick();
  assert.equal(kills().length, 4);
  tm.setThread("PVTI_C", 0, { status: { status: "idle", turn: 3 } });
  tick();
  assert.deepEqual(kills().at(-1), "t52");
});

// 묶음: 종합 이슈 U 아래 하위 S1·S2·S3. 종합 이슈는 마감만 있고 완료 조건이 없다. 하위는 마감이 없다.
function umbrella(p, { uOwner = "봇", uStatus = "할 일", s = {} } = {}) {
  const { g, okBody } = p;
  const S = (n) => g.item(`PVTI_S${n}`, { title: `하위 ${n}`, type: "ISSUE", db: 10 + n, status: "할 일", body: okBody(), parent: "PVTI_U", ...(s[n] ?? {}) });
  const U = g.item("PVTI_U", { title: "종합 U", type: "ISSUE", db: 10, status: uStatus, owner: uOwner, due: "2026-11-30", body: "## 목적\n묶음이다\n\n## 하위 순서\n1. 하위 1\n2. 하위 2\n3. 하위 3\n", subs: ["PVTI_S1", "PVTI_S2", "PVTI_S3"] });
  return [U, S(1), S(2), S(3)];
}
const labelOf = (argv) => argv[argv.indexOf("--label") + 1];

const draftLink = (n, project = 9, view = "") => `- [ ] [후속 ${n}](https://github.com/users/demo-user/projects/${project}${view}?pane=issue&itemId=${n})`;
function draftBundle(p, { lines = [draftLink(21, 9, "/views/1"), draftLink(22)], owner = "봇", status = "할 일", children = {}, purpose = "둘을 고친다.", record = "", later = [] } = {}) {
  const bundle = p.g.item("PVTI_D", { db: 20, owner, status, title: "전환 후속 · 남은 문제를 정한다",
    body: `## 목적\n${purpose}\n\n${record}## 후속 목록\n${lines.join("\n")}\n${later.length ? `\n## 나중 후보\n${later.join("\n")}\n` : ""}` });
  const child = (n) => p.g.item(`PVTI_D${n}`, { db: 20 + n, title: `후속 ${n}`, kind: "하위", due: "2026-11-26", status: "할 일", body: p.okBody(), ...children[n] });
  return [bundle, child(1), child(2)];
}

test("board check 비공개 후속 묶음: 링크를 검사하고 기준을 못 채운 하위는 건너뛴다", () => {
  const p = pipeline();
  const check = () => JSON.parse(p.w.run(["board", "check", "PVTI_D", "--json"]));
  p.g.set(...draftBundle(p));
  assert.deepEqual([check().ok, check().bundle_skipped], [true, []]);
  // 목적 절이 없어도 막지 않는다.
  const [noPurpose, ...kids] = draftBundle(p);
  noPurpose.content.body = noPurpose.content.body.replace("## 목적\n둘을 고친다.\n\n", "");
  p.g.set(noPurpose, ...kids);
  assert.equal(check().ok, true);
  for (const [lines, problem] of [
    [[], /후속 목록/], [[draftLink(21, 5)], /같은 보드/],
    [[draftLink(21), draftLink(21)], /중복 하위/], [[draftLink(999)], /유효한 하위/],
  ]) {
    p.g.set(...draftBundle(p, { lines }));
    const result = check();
    assert.equal(result.ok, false);
    assert.match(result.bundle_issues.join("\n"), problem);
  }
  // 기준을 못 채운 하위는 건너뛴다. 모두 못 채우면 실행할 하위가 없어 보류다.
  p.g.set(...draftBundle(p, { children: { 2: { body: "## 목적\n덜 씀" } } }));
  const partial = check();
  assert.deepEqual([partial.ok, partial.bundle_issues], [true, []]);
  assert.match(partial.bundle_skipped.join("\n"), /후속 2.*완료 조건.*나중 후보/);
  assert.match(p.w.run(["board", "check", "PVTI_D"]), /\n건너뜀: 하위 「후속 2」/);
  p.g.set(...draftBundle(p, { children: { 1: { body: "" }, 2: { body: "## 목적\n덜 씀" } } }));
  assert.equal(check().ok, false);
  assert.match(check().bundle_issues.join("\n"), /실행할 수 있는 하위가 없다: 하위 「후속 1」.* \/ 하위 「후속 2」/);
  p.g.set(...draftBundle(p, { children: { 1: { kind: "작업" } } }));
  assert.match(check().bundle_issues.join("\n"), /유효한 하위/);
  const [bundle, ...children] = draftBundle(p);
  const other = p.g.item("PVTI_OTHER", { db: 30, body: `## 목적\n둘도 고친다\n\n## 후속 목록\n${draftLink(21)}` });
  p.g.set(bundle, ...children, other);
  assert.match(check().bundle_issues.join("\n"), /여러 묶음에 있는 하위/);
  assert.deepEqual(p.g.mutations(), []);
});

test("board tick 비공개 후속 묶음: 목록 순서대로 배차하고 머지 대기 뒤 자동 완료한다", () => {
  const p = pipeline();
  const { g, tm, tick, runs } = p;
  const lines = [draftLink(22), `${draftLink(21, 9, "/views/1")} · #116`];
  const item = (options) => g.set(...draftBundle(p, { lines, ...options }));
  item({ owner: null });
  tick();
  assert.equal(runs().length, 0);
  item();
  tick();
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_D2"]);
  assert.match(runs()[0].at(-1), /승인된 비공개 후속 묶음 「전환 후속 · 남은 문제를 정한다」.*`## 후속 목록`은 고치지 않는다.*나중 후보`에 더한다/);
  // 후속 묶음의 하위가 낸 후속은 그 묶음으로 모인다. 「후속 후속」 묶음을 새로 만들지 않는다.
  assert.match(runs()[0].at(-1), /\n후속 원본: 전환 후속 · 남은 문제를 정한다 https:\/\/github\.com\/users\/demo-user\/projects\/9\?pane=issue&itemId=20\n/);
  item({ status: "진행 중", children: { 2: { status: "진행 중", owner: "봇" } } });
  tick();
  assert.equal(runs().length, 1);
  tm.setThread("PVTI_D2", 0, { status: { status: "idle", turn: 2 } });
  item({ status: "진행 중", children: { 2: { status: "머지 대기", owner: "봇" } } });
  tick();
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_D2", "board.card=PVTI_D1"]);
  tm.setThread("PVTI_D1", 0, { status: { status: "idle", turn: 2 } });
  item({ status: "진행 중", children: { 1: { status: "완료" }, 2: { status: "머지 대기" } } });
  let before = g.mutations().length;
  tick();
  assert.deepEqual(g.mutations().slice(before).filter((m) => m.vars.i === "PVTI_D").map((m) => m.vars.o), ["S4"]);
  item({ status: "머지 대기", children: { 1: { status: "완료" }, 2: { status: "완료" } } });
  before = g.mutations().length;
  assert.match(tick().lines.join("\n"), /묶음 완료.*하위 2개/);
  assert.deepEqual(g.mutations().slice(before).filter((m) => m.vars.i === "PVTI_D").map((m) => m.vars.o), ["S2"]);
  assert.equal(runs().length, 2, "묶음 자체에는 일꾼을 띄우지 않는다");
});

test("board tick 비공개 후속 묶음: 기준을 못 채운 하위와 승인 뒤 바뀐 하위는 건너뛰고, 「봇」을 다시 찍으면 새 명세로 맡긴다", () => {
  const p = pipeline();
  const { g, tm, tick, runs, ledger } = p;
  const item = (options) => g.set(...draftBundle(p, options));
  const ownerOf = (from) => g.mutations().slice(from).filter((m) => m.vars.i === "PVTI_D" && m.vars.f === "F_owner").map((m) => m.vars.o);
  // 후속 2 는 기준을 못 채웠다. 묶음을 멈추지 않고 후속 1 을 맡긴다.
  item({ children: { 2: { body: "## 목적\n덜 쓴 카드" } } });
  let before = g.mutations().length;
  let lines = tick().lines.join("\n");
  assert.doesNotMatch(lines, /묶음 멈춤/);
  assert.deepEqual([runs().map(labelOf), ownerOf(before)], [["board.card=PVTI_D1"], []]);
  assert.ok(ledger().PVTI_D.draft_approval.children.PVTI_D2.spec);
  // 후속 1 이 도는 동안 주인이 후속 2 명세를 채웠다. 승인 뒤 바뀐 명세라 건너뛰지만 묶음은 멈추지 않는다.
  const filled = { body: p.okBody("\n## 결정 사항\n- 새 문구\n") };
  item({ status: "진행 중", children: { 1: { status: "진행 중", owner: "봇" }, 2: filled } });
  before = g.mutations().length;
  assert.doesNotMatch(tick().lines.join("\n"), /묶음 멈춤/);
  assert.match(g.mutations().slice(before).find((m) => m.op === "updateProjectV2DraftIssue").vars.b, /후속 2」 승인 뒤 명세나 마감이 바뀌었다/);
  // 후속 1 이 끝나고 건너뛴 하위만 남으면 묶음을 주인에게 돌린다.
  tm.setThread("PVTI_D1", 0, { status: { status: "idle", turn: 2 } });
  const children = { 1: { status: "완료" }, 2: filled };
  item({ status: "진행 중", children });
  before = g.mutations().length;
  assert.match(tick().lines.join("\n"), /묶음 멈춤.*실행할 수 있는 하위가 없다: 하위 「후속 2」 승인 뒤 명세나 마감이 바뀌었다/);
  assert.deepEqual([runs().length, ownerOf(before)], [1, ["O_me"]]);
  // 주인이 「봇」을 다시 찍으면 새 명세를 승인한 것이다. 후속 2 를 맡긴다.
  item({ owner: "주인", children });
  tick();
  assert.equal(runs().length, 1);
  item({ children });
  tick();
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_D1", "board.card=PVTI_D2"]);
  assert.match(runs()[1].at(-1), /새 문구/);
  assert.equal(ledger().PVTI_D.chain_stop, undefined);
});

test("board tick 비공개 후속 묶음: 후속 목록 변경과 막힌 하위는 묶음을 멈춘다", () => {
  const p = pipeline();
  const { g, tm, tick, runs } = p;
  g.set(...draftBundle(p));
  tick();
  tm.setThread("PVTI_D1", 0, { status: { status: "idle", turn: 2 } });
  const children = { 1: { owner: "주인" } };
  g.set(...draftBundle(p, { status: "진행 중", children }));
  assert.match(tick().lines.join("\n"), /묶음 멈춤.*주인에게 돌아간 하위.*묶음 카드에 「봇」을 다시/);
  assert.equal(runs().length, 1);
  g.set(...draftBundle(p, { children }));
  tick();
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_D1", "board.card=PVTI_D1"]);
  tm.setThread("PVTI_D1", tm.threads().PVTI_D1.length - 1, { status: { status: "idle", turn: 2 } });
  g.set(...draftBundle(p, { status: "진행 중", lines: [draftLink(21, 9, "/views/1").replace("[ ]", "[x]"), draftLink(22)], children: { 1: { status: "완료" } } }));
  assert.doesNotMatch(tick().lines.join("\n"), /묶음 멈춤/, "체크 표시는 승인 변경이 아니다");
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_D1", "board.card=PVTI_D1", "board.card=PVTI_D2"]);
  g.set(...draftBundle(p, { status: "진행 중", lines: [draftLink(22), draftLink(21)], children: { 1: { status: "완료" }, 2: { status: "진행 중", owner: "봇" } } }));
  assert.match(tick().lines.join("\n"), /묶음 멈춤.*후속 목록이 승인 뒤 바뀌었다/);
  assert.equal(runs().length, 3);
});

test("board tick 비공개 후속 묶음: 일꾼이 기록 칸과 나중 후보에 더해도 멈추지 않고, 목적을 바꾸면 멈춘다. 예전 승인은 새 해시로 바꾼다", () => {
  const p = pipeline();
  const { g, tick, runs, ledger } = p;
  g.set(...draftBundle(p));
  tick();
  assert.equal(ledger().PVTI_D.draft_approval.v, 2);
  // 예전 형식 승인(v 없음, 본문 전체 해시)은 멈추지 않고 새 해시로 바꾼다.
  const file = path.join(p.w.root, ".board", "ledger.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const newHash = saved.cards.PVTI_D.draft_approval.spec;
  delete saved.cards.PVTI_D.draft_approval.v;
  saved.cards.PVTI_D.draft_approval.spec = "예전-본문-해시";
  fs.writeFileSync(file, JSON.stringify(saved));
  const running = { 1: { status: "진행 중", owner: "봇" } };
  g.set(...draftBundle(p, { status: "진행 중", children: running }));
  assert.doesNotMatch(tick().lines.join("\n"), /묶음 멈춤/);
  assert.deepEqual([ledger().PVTI_D.draft_approval.v, ledger().PVTI_D.draft_approval.spec], [2, newHash]);
  // 일꾼이 기록 칸과 나중 후보에 새 후속을 더했다. 승인 대상이 아니라 멈추지 않는다.
  const record = "## 문제와 배경\n- 새 문제를 보았다\n\n";
  g.set(...draftBundle(p, { status: "진행 중", children: running, record, later: [draftLink(23)] }));
  assert.doesNotMatch(tick().lines.join("\n"), /묶음 멈춤/);
  // 목적을 바꾸면 승인 대상이 바뀐 것이라 멈춘다.
  g.set(...draftBundle(p, { status: "진행 중", children: running, record, later: [draftLink(23)], purpose: "셋을 고친다." }));
  assert.match(tick().lines.join("\n"), /묶음 멈춤.*묶음 목적이나 후속 목록이 승인 뒤 바뀌었다/);
  assert.equal(runs().length, 1);
});

test("board tick 비공개 후속 묶음: 후속 목록을 마쳐도 나중 후보가 남으면 완료하지 않고 주인에게 돌린다", () => {
  const p = pipeline();
  const { g, tick } = p;
  const done = { 1: { status: "완료" }, 2: { status: "완료" } };
  const pending = p.g.item("PVTI_D3", { db: 23, title: "후속 3", kind: "하위", status: "할 일" });
  g.set(...draftBundle(p, { status: "머지 대기", children: done, later: [draftLink(23)] }), pending);
  let before = g.mutations().length;
  assert.match(tick().lines.join("\n"), /묶음 멈춤.*후속 목록을 모두 마쳤다\. `## 나중 후보`에 1건이 남았다/);
  const ms = g.mutations().slice(before).filter((m) => m.vars.i === "PVTI_D").map((m) => m.vars.o);
  assert.deepEqual([ms.includes("O_me"), ms.includes("S2")], [true, false]);
  // 나중 후보가 모두 끝났으면 완료한다.
  g.set(...draftBundle(p, { status: "머지 대기", children: done, later: [draftLink(23)] }), p.g.item("PVTI_D3", { db: 23, title: "후속 3", kind: "하위", status: "완료" }));
  before = g.mutations().length;
  assert.match(tick().lines.join("\n"), /묶음 완료/);
  assert.ok(g.mutations().slice(before).some((m) => m.vars.i === "PVTI_D" && m.vars.o === "S2"));
});

test("확인 필요: 봇 메모는 최신 이유 하나만 남기고 사람이 쓴 글은 지우지 않는다", () => {
  const p = pipeline();
  const { g, tick } = p;
  const notes = (b) => (b.match(/^## 확인 필요$/gm) ?? []).length;
  const legacy = "\n\n## 확인 필요\n\n<!-- bot board --> 띄우기 전에 아래 칸이 비어 있다.\n\n- 목적: 쓴다\n";
  const marked = "\n\n## 확인 필요\n\n<!-- bot board --> 옛 이유\n<!-- /bot board -->\n주인 답: 목적을 넣었다\n";
  const human = "\n\n## 확인 필요\n\n사람이 적은 메모\n";
  // 묶음이 하위를 건너뛸 때 옛 봇 메모는 지우고 새 이유 하나를 남긴다. 사람이 쓴 절과 답은 남는다.
  const [bundle, ...children] = draftBundle(p, { children: { 2: { body: "## 목적\n덜 씀" } } });
  bundle.content.body += human + legacy + marked;
  g.set(bundle, ...children);
  tick();
  const body = g.mutations().find((m) => m.op === "updateProjectV2DraftIssue").vars.b;
  assert.equal(notes(body), 3, body);
  assert.match(body, /사람이 적은 메모/);
  assert.match(body, /주인 답: 목적을 넣었다/);
  assert.doesNotMatch(body, /옛 이유|칸이 비어 있다/);
  assert.match(body, /## 확인 필요\n\n<!-- bot board --> [^\n]*후속 2[^\n]*나중 후보[^\n]*\n<!-- \/bot board -->\n$/);
  // 건너뛸 하위가 없어지면 봇 메모만 지운다.
  const [later, ...rest] = draftBundle(p, { status: "진행 중", children: { 1: { status: "진행 중", owner: "봇" }, 2: { status: "완료" } } });
  later.content.body = body;
  g.set(later, ...rest);
  const before = g.mutations().length;
  tick();
  const cleared = g.mutations().slice(before).find((m) => m.op === "updateProjectV2DraftIssue").vars.b;
  assert.equal(notes(cleared), 2, cleared);
  assert.doesNotMatch(cleared, /<!-- bot board -->/);
  assert.match(cleared, /사람이 적은 메모[\s\S]*주인 답: 목적을 넣었다/);
  // 게이트가 같은 이유로 다시 막으면 본문을 다시 쓰지 않고, 이유가 바뀌면 바꾼다.
  const check = () => JSON.parse(p.w.run(["board", "check", "PVTI_A", "--apply", "--json"])).applied;
  const thin = "## 목적\n고친다\n";
  g.set(g.item("PVTI_A", { owner: "주인", status: "할 일", body: thin }));
  assert.deepEqual(check(), ["본문에 「## 확인 필요」를 더했다"]);
  const first = g.mutations().at(-1).vars.b;
  g.set(g.item("PVTI_A", { owner: "주인", status: "할 일", body: first }));
  assert.deepEqual(check(), []);
  g.set(g.item("PVTI_A", { owner: "주인", status: "할 일", body: first.replace(thin, `리포: o/r\n\n${thin}`) }));
  assert.deepEqual(check(), ["본문의 「## 확인 필요」를 새 이유로 바꿨다"]);
  const second = g.mutations().at(-1).vars.b;
  assert.equal(notes(second), 1);
  assert.match(second, /- 완료 조건:/);
  assert.doesNotMatch(second, /- 대상 리포:/);
});

test("board dispatch 비공개 후속 묶음: 직접 배차로 하위 순서를 우회하지 못한다", () => {
  const p = pipeline();
  p.g.set(...draftBundle(p, { children: { 2: { owner: "봇" } } }));
  for (const [id, reason] of [["PVTI_D", /하위만 순서대로/], ["PVTI_D2", /목록 순서대로만/]]) {
    const r = p.w.bad(["board", "dispatch", id, "--again"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, reason);
  }
  assert.equal(p.runs().length, 0);
});

test("board tick 묶음: 종합 이슈에 「봇」을 찍으면 하위를 목록 순서대로 하나씩 맡긴다. 마감은 종합 이슈에서 물려받고, 하위가 모두 완료되면 종합 이슈에 마무리 일꾼을 띄운다", () => {
  const p = pipeline();
  const { tm, g, tick, runs } = p;
  const ms = (from = 0) => g.mutations().slice(from).map((m) => [m.vars.i, m.vars.f, m.vars.o ?? m.vars.d ?? null]);
  g.set(...umbrella(p));
  const t1 = tick();
  // 종합 이슈 자체에는 일꾼을 띄우지 않고 게이트로 막지도 않는다. 첫 하위만 뜬다.
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_S1"]);
  assert.deepEqual(t1.lines, ["묶음: 종합 U (PVTI_U) 하위 1/3 「하위 1」", "띄움: 하위 1 (PVTI_S1) 일꾼 쓰레드 card-r-11 (1번째)"]);
  // 하위 일꾼의 첫 말은 하위라서 결과 그림을 달지 않는다고 알린다.
  assert.match(runs()[0].at(-1), /후속 원본: 종합 U https:\/\/github\.com\/o\/r\/issues\/10\n/);
  assert.match(runs()[0].at(-1), /이 카드는 종합 이슈 「종합 U」 https:\/\/github\.com\/o\/r\/issues\/10 의 하위다\. 결과 그림을 달지 않는다/);
  // 하위 1: 마감을 물려받고, 담당 봇, 진행 중. 종합 이슈: 진행 중. 종합 이슈의 담당은 그대로 봇이다.
  const m1 = ms();
  assert.ok(m1.some(([i, f, v]) => i === "PVTI_S1" && f === "F_due" && v === "2026-11-30"));
  assert.ok(m1.some(([i, f, v]) => i === "PVTI_S1" && f === "F_owner" && v === "O_bot"));
  assert.ok(m1.some(([i, f, v]) => i === "PVTI_U" && f === "F_status" && v === "S1"));
  assert.ok(!m1.some(([i, f]) => i === "PVTI_U" && f === "F_owner"));
  assert.ok(!m1.some(([i]) => i === "PVTI_S2" || i === "PVTI_S3"));
  // 하위 1 이 진행 중이면 하위 2 를 띄우지 않는다.
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: { status: "진행 중", owner: "봇", due: "2026-11-30" } } }));
  assert.deepEqual(tick().lines, []);
  assert.equal(runs().length, 1);
  // 하위 1 이 완료되면 다음 tick 에 하위 2 를 맡긴다.
  tm.setThread("PVTI_S1", 0, { status: { status: "idle", turn: 4 } });
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: { status: "완료", owner: "봇", due: "2026-11-30" } } }));
  assert.deepEqual(tick().lines, ["묶음: 종합 U (PVTI_U) 하위 2/3 「하위 2」", "띄움: 하위 2 (PVTI_S2) 일꾼 쓰레드 card-r-12 (1번째)"]);
  // 하위가 모두 완료되면 종합 이슈를 완료로 옮기지 않는다. 결과 그림을 그릴 마무리 일꾼을 종합 이슈에 띄운다.
  const done = { status: "완료", owner: "봇", due: "2026-11-30" };
  tm.setThread("PVTI_S2", 0, { status: { status: "idle", turn: 4 } });
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: done, 2: done, 3: done } }));
  const before = g.mutations().length;
  assert.deepEqual(tick().lines, ["묶음 마무리: 종합 U (PVTI_U) 하위 3개가 모두 완료됐다. 결과 그림을 맡긴다", "띄움: 종합 U (PVTI_U) 일꾼 쓰레드 card-r-10 (1번째)"]);
  assert.ok(!ms(before).some(([i, f, v]) => i === "PVTI_U" && f === "F_status" && v === "S2"), "tick 은 종합 이슈를 완료로 옮기지 않는다");
  assert.equal(runs().length, 3);
  assert.equal(labelOf(runs()[2]), "board.card=PVTI_U");
  // 첫 말: 마무리 절차와 하위 목록(제목·주소)을 싣는다.
  const first = runs()[2].at(-1);
  assert.match(first, /종합 이슈 마무리/);
  assert.match(first, /1\. 하위 1 https:\/\/github\.com\/o\/r\/issues\/11\n2\. 하위 2 https:\/\/github\.com\/o\/r\/issues\/12\n3\. 하위 3 https:\/\/github\.com\/o\/r\/issues\/13/);
  // 마무리 일꾼이 일하는 동안에는 또 띄우지 않는다.
  assert.deepEqual(tick().lines, []);
  assert.equal(runs().length, 3);
});

test("board tick 묶음: 하위가 막히거나 보류거나 게이트에 걸리면 묶음을 멈추고 종합 이슈를 주인에게 돌린다. 다시 「봇」을 찍으면 멈춘 하위부터 새 회차로 이어 한다", () => {
  const p = pipeline();
  const { tm, g, tick, runs, ledger } = p;
  const owner = (from, id) => g.mutations().slice(from).filter((m) => m.vars.i === id && m.vars.f === "F_owner").map((m) => m.vars.o);
  g.set(...umbrella(p));
  tick();
  // 일꾼이 하위 1 에서 막혀 할 일 + 담당 주인으로 돌렸다.
  tm.setThread("PVTI_S1", 0, { status: { status: "idle", turn: 3 } });
  let before = g.mutations().length;
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: { owner: "주인", due: "2026-11-30" } } }));
  assert.deepEqual(tick().lines, ["묶음 멈춤: 종합 U (PVTI_U) 막혀서 주인에게 돌아간 하위 「하위 1」. 고친 뒤 종합 이슈에 「봇」을 다시 찍으면 이어 한다"]);
  assert.deepEqual(owner(before, "PVTI_U"), ["O_me"]);
  assert.equal(runs().length, 1, "다음 하위를 띄우지 않는다");
  assert.equal(ledger().PVTI_U.chain_stop.sub, "PVTI_S1");
  // 멈춘 종합 이슈(담당 주인)는 건드리지 않는다.
  g.set(...umbrella(p, { uOwner: "주인", s: { 1: { owner: "주인", due: "2026-11-30" } } }));
  assert.deepEqual(tick().lines, []);
  // 주인이 하위 1 을 고치고 종합 이슈에 다시 「봇」을 찍었다: 하위 1 을 새 회차로 이어 한다.
  before = g.mutations().length;
  g.set(...umbrella(p, { s: { 1: { owner: "주인", due: "2026-11-30", body: p.okBody("\n## 결정 사항\n- 오름차순\n") } } }));
  assert.deepEqual(tick().lines, ["묶음: 종합 U (PVTI_U) 하위 1/3 「하위 1」", "새 회차 띄움: 하위 1 (PVTI_S1) 일꾼 쓰레드 card-r-11-r2 (2회차)"]);
  assert.deepEqual(owner(before, "PVTI_S1"), ["O_bot"]);
  assert.ok(!ledger().PVTI_U.chain_stop);
  // 보류인 하위가 차례가 되면 멈춘다.
  tm.setThread("PVTI_S1", 0, { status: { status: "idle", turn: 5 } });
  const done = { status: "완료", owner: "봇", due: "2026-11-30" };
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: done, 2: { status: "보류" } } }));
  assert.deepEqual(tick().lines, ["묶음 멈춤: 종합 U (PVTI_U) 보류인 하위 「하위 2」. 고친 뒤 종합 이슈에 「봇」을 다시 찍으면 이어 한다"]);
  // 게이트에 걸리는 하위가 차례가 되면 빠진 칸을 적고 멈춘다. 하위의 담당은 바꾸지 않는다.
  before = g.mutations().length;
  g.set(...umbrella(p, { s: { 1: done, 2: { body: "## 목적\n얇다\n" } } }));
  assert.deepEqual(tick().lines, ["묶음 멈춤: 종합 U (PVTI_U) 하위 「하위 2」 빠진 칸: 완료 조건. 고친 뒤 종합 이슈에 「봇」을 다시 찍으면 이어 한다"]);
  assert.deepEqual(owner(before, "PVTI_S2"), []);
  assert.equal(runs().length, 2);
});

test("board tick 묶음: 종합 이슈에 목적이나 하위 순서 절이 없어도 멈추지 않고 첫 하위를 맡긴다", () => {
  const p = pipeline();
  const { g, tick, runs } = p;
  const [U, S1, S2, S3] = umbrella(p);
  U.content.body = "";
  g.set(U, S1, S2, S3);
  assert.deepEqual(tick().lines, ["묶음: 종합 U (PVTI_U) 하위 1/3 「하위 1」", "띄움: 하위 1 (PVTI_S1) 일꾼 쓰레드 card-r-11 (1번째)"]);
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_S1"]);
});

test("board tick 묶음: 종합 이슈의 목적이 `###` 소제목 아래에 있어도 멈추지 않는다. 긴 하위는 띄우고 경고를 남긴다", () => {
  const p = pipeline();
  const { g, tick, runs, okBody } = p;
  const [U, S1, S2, S3] = umbrella(p, { s: { 1: { body: okBody(`\n## 관련 문서\n${"가".repeat(4100)}\n`) } } });
  U.content.body = "## 목적\n### 문제와 목적\n묶음이다\n\n## 하위 순서\n1. 하위 1\n2. 하위 2\n3. 하위 3\n";
  g.set(U, S1, S2, S3);
  const lines = tick().lines;
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_S1"]);
  assert.ok(lines.some((l) => /^경고: 하위 1 \(PVTI_S1\) 본문이 4,000자를 넘는다/.test(l)), lines.join("\n"));
});

test("board tick 묶음: 하위이면서 자기 하위가 있는 카드는 하위로만 본다. 그 카드의 일꾼이 도는 동안 묶음을 멈추지 않는다", () => {
  const p = pipeline();
  const { g, tick, runs, okBody } = p;
  const nested = (s1) => {
    const [U, S1, S2, S3] = umbrella(p, s1 ? { uStatus: "진행 중", s: { 1: s1 } } : {});
    S1.content.subIssues = { nodes: [{ id: "I_PVTI_N" }] };
    return [U, S1, S2, S3, g.item("PVTI_N", { title: "손자", type: "ISSUE", status: "할 일", body: okBody(), parent: "PVTI_S1" })];
  };
  g.set(...nested());
  tick();
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_S1"]);
  // 하위 1 이 진행 중이고 담당이 「봇」이어도 하위 1 을 종합 이슈로 보지 않는다. 손자를 띄우지 않고 묶음도 멈추지 않는다.
  g.set(...nested({ status: "진행 중", owner: "봇", due: "2026-11-30" }));
  assert.deepEqual(tick().lines, []);
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_S1"]);
});

test("board tick 묶음: 종합 이슈를 승인하지 않았으면 따로 승인한 하위는 지금처럼 뜬다. 승인한 묶음의 하위는 묶음 순서로만 뜬다", () => {
  const p = pipeline();
  const { g, tick, runs } = p;
  // 종합 이슈 담당 없음, 하위 2 만 따로 「봇」.
  g.set(...umbrella(p, { uOwner: null, s: { 2: { owner: "봇", due: "2026-11-30" } } }));
  tick();
  assert.deepEqual(runs().map(labelOf), ["board.card=PVTI_S2"]);
  // 종합 이슈를 승인하면 하위 3 을 따로 찍어 두어도 순서를 건너뛰지 않는다.
  const q = pipeline();
  q.g.set(...umbrella(q, { s: { 3: { owner: "봇", due: "2026-11-30" } } }));
  q.tick();
  assert.deepEqual(q.runs().map(labelOf), ["board.card=PVTI_S1"]);
});

test("팀 리포 댓글: demo-user 밖 리포의 이슈에는 게이트와 tick 이 댓글을 달지 않고 원장에만 남긴다. demo-user 리포와 초안은 지금처럼 남긴다", () => {
  const { g, tick, okBody, ledger } = pipeline();
  const comments = (from) => g.mutations().slice(from).filter((m) => m.op === "addComment").map((m) => m.vars.s);
  const thin = "## 목적\n얇다\n";
  g.set(g.item("PVTI_T", { title: "팀 카드", type: "ISSUE", status: "할 일", owner: "봇", body: thin, repo: "myorg/myrepo" }),
    g.item("PVTI_M", { title: "내 카드", type: "ISSUE", status: "할 일", owner: "봇", body: thin, repo: "demo-user/sample-repo" }));
  const t = tick();
  assert.equal(t.lines.filter((l) => l.startsWith("게이트 보류")).length, 2);
  assert.deepEqual(comments(0), ["I_PVTI_M"]);
  assert.match(ledger().PVTI_T.events.at(-1).text, /^게이트 보류: 빠진 칸/);
  // 묶음을 멈출 때도 팀 리포 종합 이슈에는 댓글을 달지 않는다.
  const p = pipeline();
  const team = { repo: "myorg/myrepo" };
  const [U, S1] = umbrella(p, { s: { 1: { body: thin, ...team } } });
  U.content.repository.nameWithOwner = "myorg/myrepo";
  p.g.set(U, S1);
  assert.match(p.tick().lines[0], /^묶음 멈춤: 종합 U/);
  assert.equal(p.g.mutations().filter((m) => m.op === "addComment").length, 0);
});

test("board tick: 질문 대기를 알린다. 보스가 있으면 귓속말로 보내고 일하는 중이면 미룬다", () => {
  const { w, g, tick, A } = pipeline();
  const sw = w.run(["new", "swings", "--name", "스윙스"]).trim();
  const tm = fakeTerm(w, sw);
  fs.writeFileSync(path.join(sw, "SOUL.md"), "# 봇\n\n## 역할\n시험\n");
  w.run(["boss", "set", "swings"]);
  g.set(A());
  const t1 = tick();
  assert.deepEqual([t1.lines.length, t1.to, t1.sent], [1, "swings", true]);
  assert.ok(tm.termCalls().find((a) => a[0] === "run").includes("bot.thread=swings"));
  assert.match(tm.termCalls().find((a) => a[0] === "send").join(" "), /^send t10 \[귓속말 #1\] 보드: 보드 알림 1건: ⏎ - 띄움: 카드 A/);
  g.set(A({ status: "진행 중" }));
  tm.setThread("PVTI_A", 0, { status: { status: "blocked" } });
  assert.deepEqual(tick().lines, ["질문 대기: 카드 A (PVTI_A) 일꾼 쓰레드 card-d1가 묻고 기다린다(상시 규칙 위반)"]);
  assert.deepEqual(tick().lines, []);
  tm.setBoss("working");
  tm.setThread("PVTI_A", 0, { status: { status: "working" } });
  g.set(A({ status: "진행 중" }), g.item("PVTI_E", { title: "카드 E", status: "할 일" }));
  const t = tick();
  assert.deepEqual([t.lines, t.sent, t.waiting], [["승인 대기: 카드 E (PVTI_E) 담당을 「봇」으로 찍으면 일꾼이 맡는다"], false, true]);
});

test("board done: 증거 표(코드·테스트·리뷰 observed)와 스펙 동결이 맞을 때만 완료로 옮긴다", () => {
  const { w, g, ledger, okBody } = pipeline();
  const at = (d) => `2026-11-0${d}T00:00:00Z`;
  const table = (test = "observed", review = "observed", code = "observed | https://github.com/o/r/pull/12") =>
    `## 증거\n| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | ${code} |\n| 테스트 | ${test} | \`npm test\` 42 통과 |\n| 리뷰 | ${review} | https://github.com/o/r/pull/12#review |\n| 실DB·화면·배포 | not_observed | 주인 몫: 배포 |\n`;
  const card = (body, comments = [], status = "진행 중") => g.item("PVTI_V", { title: "검증 카드", status, owner: "봇", type: "ISSUE", db: 5, due: "2026-11-26", body, comments });
  const done = () => JSON.parse(spawnSync("node", [BOT, "board", "done", "PVTI_V", "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }).stdout);
  const doneMs = () => g.mutations().filter((m) => m.vars.f === "F_status" && m.vars.o === "S2");
  const dispatch = () => execFileSync("node", [BOT, "board", "dispatch", "PVTI_V"], { env: w.env, cwd: w.home });
  const body = okBody();
  const result = (img = "![결과](https://github.com/user-attachments/assets/abc)") => ({ author: { login: "bot" }, body: `## 결과 AS-IS · TO-BE\n\n${img}\n`, createdAt: at(2), url: "c2" });
  // 증거 표 댓글. 결과 그림 댓글을 함께 붙인다. 결과 그림을 따로 보는 곳에서만 뺀다.
  const ev = (t, withResult = true) => [{ author: { login: "bot" }, body: t, createdAt: at(1), url: "c1" }, ...(withResult ? [result()] : [])];

  // 배차 기록이 없으면 거절한다. 일꾼 쓰레드가 띄운 카드가 아니다.
  g.set(card(body, ev(table())));
  assert.deepEqual(done().why, ["배차 기록이 없다. 일꾼 쓰레드가 띄운 카드가 아니다"]);
  // 배차한다. 스펙이 동결된다.
  g.set(card(body, [], "할 일"));
  dispatch();
  assert.ok(ledger().PVTI_V.spec_hash);
  // 증거 표가 없다.
  g.set(card(body));
  assert.deepEqual(done().why, ["증거 표가 없다", RESULT_WHY]);
  // 테스트·리뷰는 주인 몫으로 채워도 완료는 받지 않는다. observed 만 받는다.
  g.set(card(body, ev(table("not_observed | 주인 몫", "observed"))));
  assert.deepEqual(done().why, ["테스트가 observed 가 아니다 (not_observed). 완료는 observed 만 받는다"]);
  g.set(card(body, ev(table("observed", "reported"))));
  assert.match(done().why.join("\n"), /리뷰가 observed 가 아니다 \(reported\)/);
  // 코드 행에 PR 주소가 없다.
  g.set(card(body, ev(table("observed", "observed", "observed | 고쳤다"))));
  assert.deepEqual(done().why, ["코드 행에 PR 주소나 커밋이 없다"]);
  assert.equal(doneMs().length, 0, "거절하면 완료로 옮기지 않는다");
  // 증거가 좋아도 승인 뒤 스펙이 바뀌었으면 거절한다.
  g.set(card(body.replace("tsc 통과", "tsc 통과 그리고 lint 통과"), ev(table())));
  assert.deepEqual(done().why, ["카드 스펙이 배차 때와 다르다. 주인이 승인한 스펙이 아니다"]);
  assert.equal(doneMs().length, 0);
  // 이슈 카드는 결과 그림 댓글이 있어야 한다. 제목만 있고 그림이 없어도 거절한다.
  g.set(card(body, ev(table(), false)));
  assert.deepEqual(done().why, [RESULT_WHY]);
  g.set(card(body, [...ev(table(), false), result("그림 없음")]));
  assert.deepEqual(done().why, [RESULT_WHY]);
  assert.equal(doneMs().length, 0);
  // 통과: 증거 표, 결과 그림 댓글, 같은 스펙. 초안이면 본문에 증거·확인 필요 절이 붙어도 스펙은 같다.
  g.set(card(body, ev(table())));
  assert.deepEqual(done(), { item: "PVTI_V", done: true, already: false, why: [], status: "완료", open_prs: [] });
  assert.deepEqual(doneMs().map((m) => m.vars.i), ["PVTI_V"]);
  // 팀 리포(o/r) 이슈는 닫지 않는다. 팀원에게 보이기 때문이다.
  assert.equal(g.mutations().filter((m) => m.op === "closeIssue").length, 0);
  assert.match(ledger().PVTI_V.events.map((e) => e.text).join("\n"), /완료 거절: 카드 스펙이 배차 때와 다르다/);
  // 이미 완료면 다시 옮기지 않는다.
  g.set(card(body, ev(table()), "완료"));
  assert.equal(done().already, true);
  assert.equal(doneMs().length, 1);
});

const RESULT_WHY = "결과 그림 댓글이 없다. `## 결과 AS-IS · TO-BE` 로 시작하는 댓글에 `gh issue comment --attach` 로 전후 PNG 를 단다";

test("board done 결과 그림: 하위 카드는 결과 그림 없이 완료한다. 종합 이슈는 증거 표 대신 하위 모두 완료와 결과 그림 댓글을 본다", () => {
  const p = pipeline();
  const { w, g, okBody } = p;
  const done = (item) => JSON.parse(spawnSync("node", [BOT, "board", "done", item, "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }).stdout);
  const dispatch = (item) => execFileSync("node", [BOT, "board", "dispatch", item], { env: w.env, cwd: w.home });
  const ev = { author: { login: "bot" }, body: "## 증거\n| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | observed | https://github.com/o/r/pull/12 |\n| 테스트 | observed | `npm test` 통과 |\n| 리뷰 | observed | 통과 |\n", createdAt: "2026-11-01T00:00:00Z", url: "c1" };
  const result = { author: { login: "bot" }, body: "## 결과 AS-IS · TO-BE\n\n![결과](https://github.com/user-attachments/assets/abc)\n", createdAt: "2026-11-02T00:00:00Z", url: "c2" };
  const fin = { status: "완료", owner: "봇", due: "2026-11-30" };

  // 하위 카드: 증거 표만 있으면 완료다. 그림은 종합 이슈에 한 번만 단다.
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: { owner: "봇", due: "2026-11-30" } } }));
  dispatch("PVTI_S1");
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: { status: "진행 중", owner: "봇", due: "2026-11-30", comments: [ev] } } }));
  assert.deepEqual(done("PVTI_S1").why, []);

  // 종합 이슈: 배차한 뒤 하위가 다 끝나지 않았으면 거절한다. 증거 표는 묻지 않는다.
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: fin, 2: fin, 3: fin } }));
  dispatch("PVTI_U");
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: fin, 2: { ...fin, status: "진행 중" }, 3: fin } }));
  assert.deepEqual(done("PVTI_U").why, ["완료되지 않은 하위가 있다: 하위 2", RESULT_WHY]);
  // 하위가 모두 완료여도 결과 그림이 없으면 거절한다.
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: fin, 2: fin, 3: fin } }));
  assert.deepEqual(done("PVTI_U").why, [RESULT_WHY]);
  // 결과 그림 댓글이 붙으면 완료로 옮긴다.
  const [U, ...S] = umbrella(p, { uStatus: "진행 중", s: { 1: fin, 2: fin, 3: fin } });
  U.content.comments.nodes = [result];
  g.set(U, ...S);
  assert.deepEqual(done("PVTI_U"), { item: "PVTI_U", done: true, already: false, why: [], status: "완료", open_prs: [] });
  assert.ok(g.mutations().some((m) => m.vars.i === "PVTI_U" && m.vars.f === "F_status" && m.vars.o === "S2"));
});

test("board done 닫기: 완료로 옮기면 demo-user 리포 이슈는 닫는다. 팀 리포 이슈와 거절된 카드는 닫지 않는다", () => {
  const { w, g, okBody } = pipeline();
  const done = (item) => JSON.parse(spawnSync("node", [BOT, "board", "done", item, "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }).stdout);
  const ev = { author: { login: "bot" }, body: "## 증거\n| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | observed | https://github.com/o/r/pull/12 |\n| 테스트 | observed | `npm test` 통과 |\n| 리뷰 | observed | 통과 |\n", createdAt: "2026-11-01T00:00:00Z", url: "c1" };
  const result = { author: { login: "bot" }, body: "## 결과 AS-IS · TO-BE\n\n![결과](https://github.com/user-attachments/assets/abc)\n", createdAt: "2026-11-02T00:00:00Z", url: "c2" };
  const M = (status, comments) => g.item("PVTI_M", { title: "내 카드", type: "ISSUE", status, owner: "봇", db: 3, due: "2026-11-26", body: okBody(), repo: "demo-user/sample-repo", comments });
  const closes = () => g.mutations().filter((m) => m.op === "closeIssue").map((m) => m.vars.s);
  g.set(M("할 일", []));
  execFileSync("node", [BOT, "board", "dispatch", "PVTI_M"], { env: w.env, cwd: w.home });
  // 거절되면 닫지 않는다.
  g.set(M("진행 중", [ev]));
  assert.deepEqual(done("PVTI_M").why, [RESULT_WHY]);
  assert.deepEqual(closes(), []);
  // 통과하면 완료로 옮기고 이슈를 닫는다.
  g.set(M("진행 중", [ev, result]));
  assert.equal(done("PVTI_M").done, true);
  assert.deepEqual(closes(), ["I_PVTI_M"]);
});

// 머지 대기 시험의 증거 표와 결과 그림. PR 은 o/r#12 와 o/r#13 이다.
const MERGE_EV = { author: { login: "bot" }, body: "## 증거\n| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | observed | https://github.com/o/r/pull/12 , https://github.com/o/r/pull/13 |\n| 테스트 | observed | `npm test` 통과 |\n| 리뷰 | observed | 통과 |\n", createdAt: "2026-11-01T00:00:00Z", url: "c1" };
const MERGE_RESULT = { author: { login: "bot" }, body: "## 결과 AS-IS · TO-BE\n\n![결과](https://github.com/user-attachments/assets/abc)\n", createdAt: "2026-11-02T00:00:00Z", url: "c2" };
const PR12 = "https://github.com/o/r/pull/12", PR13 = "https://github.com/o/r/pull/13";

test("board done 머지 대기: 증거 표의 PR 이 하나라도 열려 있으면 「머지 대기」로 옮기고 이슈를 닫지 않는다. 모두 머지됐으면 「완료」다", () => {
  const { w, g, okBody } = pipeline();
  const done = () => JSON.parse(spawnSync("node", [BOT, "board", "done", "PVTI_M", "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }).stdout);
  const M = (status, comments = []) => g.item("PVTI_M", { title: "내 카드", type: "ISSUE", status, owner: "봇", db: 3, due: "2026-11-26", body: okBody(), repo: "demo-user/sample-repo", comments });
  const statusMs = () => g.mutations().filter((m) => m.vars.f === "F_status").map((m) => m.vars.o);
  const closes = () => g.mutations().filter((m) => m.op === "closeIssue").length;
  g.set(M("할 일"));
  execFileSync("node", [BOT, "board", "dispatch", "PVTI_M"], { env: w.env, cwd: w.home });
  g.prs({ [PR12]: "MERGED", [PR13]: "OPEN" });
  g.set(M("진행 중", [MERGE_EV, MERGE_RESULT]));
  assert.deepEqual(done(), { item: "PVTI_M", done: true, already: false, why: [], status: "머지 대기", open_prs: [PR13] });
  assert.equal(statusMs().at(-1), "S4");
  assert.equal(closes(), 0);
  // 머지 대기 카드는 끝난 카드다. 다시 부르면 already 다.
  g.set(M("머지 대기", [MERGE_EV, MERGE_RESULT]));
  assert.equal(done().already, true);
  // PR 이 모두 머지됐으면 완료로 옮기고 이슈를 닫는다.
  g.prs({});
  g.set(M("진행 중", [MERGE_EV, MERGE_RESULT]));
  assert.deepEqual(done(), { item: "PVTI_M", done: true, already: false, why: [], status: "완료", open_prs: [] });
  assert.equal(statusMs().at(-1), "S2");
  assert.equal(closes(), 1);
});

test("board tick 머지 대기: PR 이 모두 머지되면 「완료」로 옮기고 내 리포 이슈를 닫는다. 머지 없이 닫힌 PR 이 있으면 주인에게 돌린다. 열려 있으면 그대로 둔다", () => {
  const { g, tick, okBody } = pipeline();
  const C = (id, repo, db) => g.item(id, { title: `카드 ${id}`, type: "ISSUE", status: "머지 대기", owner: "봇", db, due: "2026-11-26", body: okBody(), repo, comments: [MERGE_EV, MERGE_RESULT] });
  const ms = (from) => g.mutations().slice(from).map((m) => [m.op, m.vars.i ?? m.vars.s, m.vars.f ?? null, m.vars.o ?? null]);
  g.set(C("PVTI_MINE", "demo-user/r", 41), C("PVTI_TEAM", "o/r", 42));
  // 하나라도 열려 있으면 아무것도 하지 않는다.
  g.prs({ [PR12]: "MERGED", [PR13]: "OPEN" });
  let before = g.mutations().length;
  assert.deepEqual(tick().lines, []);
  assert.deepEqual(ms(before), []);
  // 모두 머지되면 완료. 내 리포 이슈는 닫고 팀 리포 이슈는 열어 둔다.
  g.prs({});
  before = g.mutations().length;
  assert.deepEqual(tick().lines, ["머지 확인: 카드 PVTI_MINE (PVTI_MINE) PR 2개가 모두 머지됐다. 완료로 옮겼다", "머지 확인: 카드 PVTI_TEAM (PVTI_TEAM) PR 2개가 모두 머지됐다. 완료로 옮겼다"]);
  assert.deepEqual(ms(before), [["updateProjectV2ItemFieldValue", "PVTI_MINE", "F_status", "S2"], ["closeIssue", "I_PVTI_MINE", null, null], ["updateProjectV2ItemFieldValue", "PVTI_TEAM", "F_status", "S2"]]);
  // 머지 없이 닫힌 PR 이 있으면 할 일 + 주인으로 돌린다.
  g.set(C("PVTI_MINE", "demo-user/r", 41));
  g.prs({ [PR13]: "CLOSED" });
  before = g.mutations().length;
  assert.deepEqual(tick().lines, ["머지 없이 닫힘: 카드 PVTI_MINE (PVTI_MINE) PR https://github.com/o/r/pull/13. 담당을 「주인」으로 돌렸다"]);
  const back = ms(before);
  assert.ok(back.some(([, i, f, o]) => i === "PVTI_MINE" && f === "F_owner" && o === "O_me"));
  assert.ok(back.some(([, i, f, o]) => i === "PVTI_MINE" && f === "F_status" && o === "S0"));
});

test("board tick 머지 대기 묶음: 하위가 「머지 대기」면 다음 하위를 맡긴다. 하위가 모두 끝나면 마무리하고, 종합 이슈는 하위가 모두 「완료」일 때 tick 이 「완료」로 옮긴다", () => {
  const p = pipeline();
  const { w, g, tick, runs } = p;
  const wait = { status: "머지 대기", owner: "봇", due: "2026-11-30" }, fin = { status: "완료", owner: "봇", due: "2026-11-30" };
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: wait } }));
  assert.deepEqual(tick().lines, ["묶음: 종합 U (PVTI_U) 하위 2/3 「하위 2」", "띄움: 하위 2 (PVTI_S2) 일꾼 쓰레드 card-r-12 (1번째)"]);
  // 하위가 모두 머지 대기·완료면 마무리 일꾼이 뜬다.
  g.set(...umbrella(p, { uStatus: "진행 중", s: { 1: wait, 2: fin, 3: wait } }));
  const t = tick().lines;
  assert.ok(t.includes("묶음 마무리: 종합 U (PVTI_U) 하위 3개가 모두 완료됐다. 결과 그림을 맡긴다"), t.join("\n"));
  // 마무리 일꾼의 done: 하위 중 머지 대기가 있으면 종합 이슈도 머지 대기다.
  const [U, ...S] = umbrella(p, { uStatus: "진행 중", s: { 1: wait, 2: fin, 3: wait } });
  U.content.comments.nodes = [MERGE_RESULT];
  g.set(U, ...S);
  const r = JSON.parse(spawnSync("node", [BOT, "board", "done", "PVTI_U", "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }).stdout);
  assert.deepEqual([r.done, r.status, r.why], [true, "머지 대기", []]);
  // 하위가 아직 머지 대기면 종합 이슈는 그대로다.
  const [U2, ...S2] = umbrella(p, { uStatus: "머지 대기", s: { 1: wait, 2: fin, 3: fin } });
  g.set(U2, ...S2);
  let before = g.mutations().length;
  assert.deepEqual(tick().lines, []);
  assert.ok(!g.mutations().slice(before).some((m) => m.vars.i === "PVTI_U"));
  // 하위가 모두 완료되면 tick 이 종합 이슈를 완료로 옮긴다.
  const [U3, ...S3] = umbrella(p, { uStatus: "머지 대기", s: { 1: fin, 2: fin, 3: fin } });
  g.set(U3, ...S3);
  before = g.mutations().length;
  assert.deepEqual(tick().lines, ["머지 확인: 종합 U (PVTI_U) 하위 3개가 모두 완료됐다. 완료로 옮겼다"]);
  assert.deepEqual(g.mutations().slice(before).filter((m) => m.vars.i === "PVTI_U").map((m) => [m.vars.f, m.vars.o]), [["F_status", "S2"]]);
  assert.equal(runs().length, 2);
});

test("board done: 초안 카드는 본문 끝의 증거·확인 필요 절이 붙어도 스펙이 같다고 본다", () => {
  const { w, g, okBody } = pipeline();
  const t = "## 증거\n| 단계 | 등급 | 근거 |\n|---|---|---|\n| 코드 | observed | https://github.com/o/r/pull/12 |\n| 테스트 | observed | `npm test` 3 통과 |\n| 리뷰 | observed | 다른 회사 모델 통과 |\n";
  const D = (body, status = "할 일") => g.item("PVTI_DR", { title: "초안", status, owner: "봇", db: 9, due: "2026-11-26", body });
  g.set(D(okBody()));
  execFileSync("node", [BOT, "board", "dispatch", "PVTI_DR"], { env: w.env, cwd: w.home });
  g.set(D(`${okBody().trimEnd()}\n\n## 확인 필요\n\n<!-- bot board --> 메모\n\n${t}`, "진행 중"));
  const r = JSON.parse(execFileSync("node", [BOT, "board", "done", "PVTI_DR", "--json"], { env: w.env, cwd: w.home, encoding: "utf8" }));
  assert.deepEqual([r.done, r.why], [true, []]);
});

test("일꾼 지침(templates/worker.md): 한 배차에서 구현·검증·리뷰·수정을 끝내고 완료나 차단을 꼭 남긴다. 묻지 않고, 후속 초안은 담당 없이 남긴다", () => {
  const rules = fs.readFileSync(path.join(path.dirname(BOT), "templates", "worker.md"), "utf8");
  assert.match(rules, /^# 카드 일꾼\n\n너는 주인이 승인한 카드 하나를 맡은 일꾼 쓰레드다/);
  assert.ok(!rules.includes("{{name}}"));
  assert.match(rules, /보드 문서 「\[규칙\] 배차 상시 규칙」을 따른다/);
  assert.match(rules, /Status 는 `할 일`, `진행 중`, `머지 대기`, `완료` 넷이다/);
  assert.match(rules, /수정은 2회까지다\. 그래도 실패하면 하위 모델을 `anthropic\/claude-opus-5-5:medium` 로 올려 1회 더/);
  assert.match(rules, /구현 하위: `anthropic\/claude-sonnet-5-5:medium`/);
  assert.match(rules, /`bot board done <item>` 을 부른다\. 거절하면 이유를 읽고 고쳐서 다시 부른다/);
  assert.match(rules, /테스트 행과 리뷰 행은 observed 여야 한다/);
  assert.match(rules, /묻지 않고 해도 되는 것은 셋이다\.\n  - 작업 브랜치 push 와 PR 만들기\n  - PR 댓글[^\n]*\n  - 팀 이슈 댓글: 결과·남은 일·증거 표만/);
  assert.match(rules, /판단이 갈리면 이 순서로 정한다\.\n  1\. 카드 「결정 사항」[^\n]*\n  2\. 없으면 보수적인 쪽/);
  assert.match(rules, /ask_user 를 쓰지 않는다\. `bot dm` 으로 귓속말하지 않는다\. 기다리지 않는다\./);
  // 후속 초안은 스펙이 아니라 주인이 판단할 기록이다. rules/planning.md 8절의 다섯 칸을 쓰고, 완료 조건과 마감은 지어내지 않는다.
  assert.match(rules, /## 후속 초안/);
  assert.match(rules, /후속 묶음 카드/);
  assert.match(rules, /첫 말의 「후속 원본」/);
  // 일꾼이 만드는 묶음은 봇 묶음 게이트가 요구하는 목적을 갖고, 명세 없는 낱장을 실행 목록에 넣지 않는다.
  assert.match(rules, /`## 목적`, `## 문제와 배경`, `## 근거`, `## 영향`, `## 필요한 결정`, `## 원본`, `## 나중 후보`/);
  assert.match(rules, /`## 후속 목록`은 봇이 실행하는 목록이다\. 일꾼은 쓰지 않는다/);
  assert.match(rules, /묶음 카드만 읽고도/);
  assert.match(rules, /있으면 새로 만들지 않고[^\n]*다섯 칸과 `## 나중 후보` 에 한 줄씩/);
  assert.match(rules, /낱장[^\n]*`종류`를 「하위」/);
  assert.match(rules, /opt 종류 하위/);
  assert.doesNotMatch(rules, /PVT_[k]w|PVTSSF_[l]|single-select-option-id [0-9a-f]{8}\b/, "보드 ID 를 박아 두지 않는다");
  // 후속 제목도 카드 제목 규칙을 따른다. 머리말 [후속] 은 쓰지 않는다.
  assert.match(rules, /`<묶음 이름> 후속 · <끝나면 달라지는 것>`/);
  assert.match(rules, /`<묶음 이름> 후속 · 남은 문제를 정한다`/);
  // 후속의 후속은 원래 묶음에 모으고 「후속 후속」으로 이름을 겡치지 않는다.
  assert.match(rules, /앞부분이 이미 ` 후속`으로 끝나면 다시 붙이지 않는다/);
  assert.match(rules, /「후속 원본」이 후속 묶음 카드면 새 묶음을 만들지 않는다/);
  assert.match(rules, /담당이 「봇」인 후속 묶음은 승인된 실행 목록이다\. `## 목적`과 `## 후속 목록`은 고치지 않는다/);
  assert.doesNotMatch(rules, /\[후속\]/);
  // 초안 본문은 GraphQL 로만 고친다. gh project item-edit 는 제목만 주면 본문을 지운다(2026-11-25 후속 6장 본문 유실).
  assert.match(rules, /updateProjectV2DraftIssue/);
  // 후속 근거 첫 줄에 AS-IS · TO-BE 그림. 초안은 --attach 가 없어 그림 저장소(BOT_ASSETS_REPO)에 올린다.
  assert.match(rules, /### 후속 근거 그림/);
  assert.match(rules, /근거 첫 줄에는 AS-IS · TO-BE 그림/);
  assert.match(rules, /BOT_ASSETS_REPO/);
  assert.match(rules, /`BOT_ASSETS_REPO` 가 비어 있으면 그림을 올리지 않는다/);
  assert.match(rules, /`미구현 제안 · 결정 필요`/);
  assert.doesNotMatch(rules, /item-edit --id <DI_/);
  assert.match(rules, /`## 문제와 배경`, `## 근거`, `## 영향`, `## 필요한 결정`, `## 원본`/);
  assert.match(rules, /완료 조건, 마감, 구현 방법은 쓰지 않는다/);
  assert.doesNotMatch(rules, /초안은 스펙 5칸을 채운다/);
  assert.match(rules, /같은 초안이 있는지[^\n]*있으면 만들지 않는다/);
  assert.match(rules, /원래 카드는 후속 초안 때문에 막히지 않는다/);
  assert.match(rules, /범위 밖 문제를 보았으면[^\n]*증거 표를 달기 전에 후속 초안을 만든다/);
  assert.match(rules, /gh project item-create "\$N" --owner "\$O" --title/);
  assert.match(rules, /O="\$\{BOT_BOARD%\/\*\}"; N="\$\{BOT_BOARD#\*\/\}"/);
  assert.match(rules, /일꾼이 멈추는 때는 넷뿐이다\.\n\n- 카드 스펙이 모순된다\.\n- 이 카드의 완료에 꼭 필요한 결정이 결과나 범위를 바꾼다\.\n- 중대한 위험이 있다[^\n]*\n- 재시도 한도를 넘겼다/);
  // 결정 경계: 스스로 정하는 것은 결과와 범위를 바꾸지 않는 세부뿐이다. 완료에 필요한 큰 결정은 후속으로 넘기지 않는다.
  assert.match(rules, /결과와 범위를 바꾸지 않는 세부 구현은 스스로 정한다/);
  assert.match(rules, /완료에 꼭 필요한 결정이 결과나 범위를 바꾸면 후속으로 넘기지 않는다/);
  assert.match(rules, /이 카드의 완료와 상관없는 범위 밖 문제와 결정은 후속 초안으로 남기고 계속한다/);
  // 맥락 잇기: 단계마다 노트에 체크하고, 끝낼 때 회차 요약을 쓴다. 앞 회차와 「계속하라」를 이어받는다.
  assert.match(rules, /완료 조건 한 줄을 끝낼 때마다 카드 노트에/);
  assert.match(rules, /`## 회차 요약[^`]*`[^\n]*결과, 남은 일, 막힌 까닭/);
  // 결과 그림: 이슈 카드는 끝내기 전에 asis-tobe 전후 PNG 를 댓글로 단다. 하위 카드는 달지 않고 종합 이슈 마무리 일꾼이 한 번에 단다.
  assert.match(rules, /## 결과 그림/);
  assert.match(rules, /`## 결과 AS-IS · TO-BE`/);
  assert.match(rules, /gh issue comment [^\n]*--attach/);
  assert.match(rules, /asis-tobe 스킬/);
  assert.match(rules, /하위 카드[^\n]*결과 그림을 달지 않는다/);
  assert.match(rules, /## 종합 이슈 마무리/);
  assert.match(rules, /실제 고객 정보[^\n]*올리지 않는다/);
  assert.match(rules, /첫 말에 「앞 회차」가 있으면 먼저 읽는다/);
  assert.match(rules, /tick 이 「계속하라」를 보내면 카드 노트에서 남은 완료 조건부터 이어 한다/);
  assert.doesNotMatch(rules, /범위 밖 문제와 더 필요한 결정은 후속 초안으로/);
  assert.match(rules, /카드 `담당`을 「주인」으로 바꾼다\. Status 를 `할 일`로 바꾼다/);
  assert.match(rules, /`완료`나 차단 둘 중 하나를 카드에 꼭 남긴다\. 아무 표시 없이 끝나면 tick 이 1번 「계속하라」를 보낸다/);
  assert.match(rules, /시작할 때 리포 노트와 카드 노트를 읽는다/);
  assert.match(rules, /새로 배운 것을 노트에 짧게 더한다/);
  assert.match(rules, /## 하지 않는 일[\s\S]*머지, 배포, 운영 DB 쓰기, 이슈 닫기는[\s\S]*`머지 대기`나 `완료`로 옮기는 것은 `bot board done` 뿐이다/);
  // 옛 상태와 귓속말 보고가 남지 않는다.
  assert.doesNotMatch(rules, /검증 중|확인 필요`로 옮|bot dm <보스|보스에게 귓속말|메인 보스가 배차/);
  // 일꾼은 봇이 아니다. 봇을 일꾼 템플릿으로 만들지 않는다.
  const w = world();
  assert.match(w.bad(["new", "issue3", "--name", "이슈3호기", "--template", "worker"]).stderr, /모르는 옵션: --template/);
});
