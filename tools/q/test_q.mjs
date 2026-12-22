// node --test tools/q/test_q.mjs
import { test as nodeTest } from "node:test";
// SHARD=K/N 이면 시험을 번호 순서대로 N묶음에 나눠 K번째 묶음만 돈다. run-tests.mjs 가 묶음을 동시에 띄운다. 없으면 전부 돈다.
// 끝날 때 「# shard K/N ran R of T」를 낸다. run-tests.mjs 가 R 의 합이 T 인지 본다(빠진 시험이 없는지).
const SHARD = (() => {
  if (!process.env.SHARD) return null;
  const m = /^(\d+)\/(\d+)$/.exec(process.env.SHARD), k = Number(m?.[1]), n = Number(m?.[2]);
  if (!m || n < 1 || k >= n) throw new Error(`SHARD 는 K/N 꼴이다(0 <= K < N): ${process.env.SHARD}`);
  return { k, n, seen: 0, ran: 0 };
})();
const test = (...args) => {
  if (!SHARD) return nodeTest(...args);
  if (SHARD.seen++ % SHARD.n !== SHARD.k) return undefined;
  SHARD.ran++;
  return nodeTest(...args);
};
if (SHARD) process.on("exit", () => console.log(`# shard ${SHARD.k}/${SHARD.n} ran ${SHARD.ran} of ${SHARD.seen}`));
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const Q = path.join(HERE, "q.mjs");

// 실제 큐를 지킨다(dotagents/370). 시험은 임시 HOME 에서 돈다. Q_HOME 을 빠뜨린 q 도, HOME 아래 소켓·설정을 찾는 다른 도구(q2 앱 등)도
// 실제 ~/.queue 와 주인의 데몬에 닿지 않는다. Q_FORBID_HOME 은 자식 q 가 실제 큐를 쓰려 하면 바로 멈추게 한다.
const REAL_HOME = os.homedir();
const REAL_QUEUE = path.join(REAL_HOME, ".queue");
const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "q-test-home-"));
process.env.HOME = TEST_HOME;
process.env.Q_FORBID_HOME = REAL_QUEUE;
delete process.env.Q_HOME; delete process.env.Q2_SOCK;
assert.equal(os.homedir(), TEST_HOME, "시험 프로세스의 HOME 은 임시 폴더다");

// 가짜 term: run 은 터미널을 live 로 만들고, get 은 상태를 돌려준다. 상태는 JSON 파일 하나다.
const FAKE_TERM = `#!/usr/bin/env node
const fs = require("fs"); const p = process.env.Q_FAKE_STATE;
const s = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : { n: 0, terms: {}, runs: [] };
const [cmd, ...a] = process.argv.slice(2);
const save = () => fs.writeFileSync(p, JSON.stringify(s));
if (cmd === "run") { const t = "t" + (++s.n); s.terms[t] = "live"; const i = a.indexOf("--"); s.runs.push({ t, labels: a.filter((x, j) => a[j - 1] === "--label"), argv: a.slice(i + 1), opts: a.slice(0, i), rexBlock: process.env.REX_BLOCK ?? null }); save(); console.log(JSON.stringify({ address: t })); }
else if (cmd === "get") { if (!(a[0] in s.terms)) process.exit(3); if (s.terms[a[0]] === "broken") process.exit(5); console.log(JSON.stringify({ state: s.terms[a[0]], labels: (s.labels ?? {})[a[0]] ?? {} })); }
else if (cmd === "kill") { s.terms[a[0]] = "finished"; save(); }
else if (cmd === "read") { console.log("화면"); }
`;

// 가짜 pi: 요약 일꾼이 뒤에서 띄운다. 띄운 것을 runs.jsonl 에 적고, hold 파일이 있으면 기다린다(30초까지).
// 그다음 fail 파일이 없으면 첫 말의 「쓸 곳」에 요약을 쓰고 끝난다.
const FAKE_PI = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const d = process.env.Q_FAKE_PI_DIR, text = process.argv.at(-1);
fs.appendFileSync(path.join(d, "runs.jsonl"), JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), role: process.env.Q_ROLE ?? null, modelRole: process.env.AGENT_MODEL_ROLE ?? null, qHome: process.env.Q_HOME ?? null }) + "\\n");
const out = (text.match(/쓸 곳 (\\S+) ·/) ?? [])[1];
const end = Date.now() + 30000;
const tick = () => {
  if (fs.existsSync(path.join(d, "hold")) && Date.now() < end) return setTimeout(tick, 50);
  if (!fs.existsSync(path.join(d, "fail"))) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, "<html>요약</html>"); }
  console.log("요약 끝");
};
tick();
`;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "q-test-"));
  const fakeTerm = path.join(dir, "term");
  fs.writeFileSync(fakeTerm, FAKE_TERM); fs.chmodSync(fakeTerm, 0o755);
  const fakePi = path.join(dir, "pi"), piDir = path.join(dir, "pi-runs");
  fs.writeFileSync(fakePi, FAKE_PI); fs.chmodSync(fakePi, 0o755); fs.mkdirSync(piDir);
  // 결정 파일은 임시 context 에만 쓴다. 실제 ~/context 를 건드리지 않는다.
  const env = { ...process.env, Q_HOME: path.join(dir, "queue"), Q_TERM: fakeTerm, Q_FAKE_STATE: path.join(dir, "term.json"), Q_CONTEXT: path.join(dir, "context") };
  assert.ok(!path.resolve(env.Q_HOME).startsWith(REAL_QUEUE) && env.HOME !== REAL_HOME && env.Q_FORBID_HOME === REAL_QUEUE, "시험 큐는 임시 폴더다");
  delete env.Q_QUEUE; delete env.Q_ITEM; delete env.BOT_ID; delete env.Q_ROLE; delete env.Q_FROM; delete env.Q_WORKER;
  env.Q_REVIEW = "0"; // 검토 실행은 검토 테스트에서만 켠다
  env.Q_SUMMARY = "0"; // 요약 실행도 요약 테스트에서만 켠다
  env.Q_PI = fakePi; env.Q_FAKE_PI_DIR = piDir; env.SHELL = "/bin/sh"; // 요약은 term 없이 가짜 pi 를 뒤에서 띄운다. 내 zshrc 를 읽지 않는다
  env.Q_AUTO = "0"; // 자동 후속도 자동 후속 테스트에서만 켠다. 켜면 가짜 gh 와 임시 리포를 준다
  env.Q_CHIEF = "0"; env.Q_BOT = "/nonexistent/bot"; // chief 봇에 맡기기도 그 테스트에서만 켠다. 실제 bot 을 부르지 않는다
  env.Q_PULL_ROOT = path.join(dir, "no-checkout"); // 실제 체크아웃을 pull 하지 않는다
  // 모델은 리포의 역할 파일(pi/model-roles.json)로 고른다. pi 설정·로그인·한도 상태는 이 시험의 것만 쓴다.
  const agent = path.join(dir, "pi-agent");
  fs.mkdirSync(agent);
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-opus-5-5", defaultThinkingLevel: "xhigh" }));
  fs.writeFileSync(path.join(agent, "auth.json"), JSON.stringify({ anthropic: {}, devin: {}, "openai-codex": {} }));
  env.PI_CODING_AGENT_DIR = agent;
  env.AGENT_MODEL_STATE_DIR = path.join(dir, "model-state");
  delete env.AGENT_MODEL_ROLES; delete env.AGENT_MODEL_ROLE; delete env.AGENT_MODEL_AUTHOR;
  const q = (args, input, extra = {}) => execFileSync("node", [Q, ...args], { env: { ...env, ...extra }, input: input ?? "", encoding: "utf8" });
  const fake = () => JSON.parse(fs.readFileSync(env.Q_FAKE_STATE, "utf8"));
  const finish = (t) => { const s = fake(); s.terms[t] = "finished"; fs.writeFileSync(env.Q_FAKE_STATE, JSON.stringify(s)); };
  const label = (t, k, v) => { const s = fake(); s.labels = s.labels ?? {}; s.labels[t] = { ...(s.labels[t] ?? {}), [k]: v }; fs.writeFileSync(env.Q_FAKE_STATE, JSON.stringify(s)); };
  const snap = () => JSON.parse(q(["ls", "--json"]));
  const items = (queue) => snap().queues.find((x) => x.name === queue)?.items ?? [];
  return { dir, env, q, fake, finish, label, snap, items };
}
const spec = (t) => `# ${t}\n리포: example/sample-project\n\n## 완료 조건\n- [ ] 된다\n`;
const specAfter = (t, ...ids) => `# ${t}\n리포: example/sample-project\n선행: ${ids.join(", ")}\n\n## 완료 조건\n- [ ] 된다\n`;
// 제안 본문에는 완료 조건이 있어야 q propose 가 받는다(dotagents/110).
const PROPOSAL = "문제: 검색 단추가 가린다\n리포: z/web\n\n## 완료 조건\n- [ ] 검색 단추가 결과를 가리지 않는다";
const role = (r) => r.labels.find((l) => l.startsWith("q.role="))?.split("=")[1] ?? null;
// 010, 020, … 처럼 q add 가 주는 번호 n개.
const nums = (n, from = 1) => Array.from({ length: n }, (_, i) => String((from + i) * 10).padStart(3, "0"));
// 나에게에 결과 카드 n장을 바로 쓴다. 번호는 900부터라 q add 번호를 밀어낸다. 할 일을 다 넣은 뒤 부른다.
function fillInbox(env, queue, n) {
  for (const s of ["todo", "inbox", "done"]) fs.mkdirSync(path.join(env.Q_HOME, queue, s), { recursive: true });
  for (let i = 0; i < n; i++) {
    fs.writeFileSync(path.join(env.Q_HOME, queue, "inbox", `${900 + i}-c.md`), `# 채움 ${i}\n\n## 결과 · 2026-11-26 10:00\n\n됐다\n\n리포: z/${queue}\n\n## 완료 조건\n- [ ] 된다\n`);
  }
}

test("시험은 실제 큐를 못 쓴다: Q_FORBID_HOME 폴더나 그 아래를 큐로 쓰려 하면 q 가 바로 멈추고, Q_HOME 이 없으면 임시 HOME 의 .queue 다 (dotagents/370)", () => {
  const { dir, env } = setup();
  const run = (extra, args = ["add", "--queue", "myrepo"], input = "가지에 보낸 말") =>
    spawnSync(process.execPath, [Q, ...args], { env: { ...env, ...extra }, input, encoding: "utf8" });
  // 가짜 실제 큐: 지키는 장치가 멈추는지 임시 폴더로 먼저 본다. 여기서 어기면 실제 큐 확인까지 가지 않는다.
  const fakeReal = path.join(dir, "real-queue");
  fs.mkdirSync(fakeReal);
  for (const qh of [fakeReal, path.join(fakeReal, "sub")]) {
    const r = run({ Q_HOME: qh, Q_FORBID_HOME: fakeReal });
    assert.equal(r.status, 70, r.stdout + r.stderr);
    assert.match(r.stderr, /실제 큐 폴더 .* 를 쓰려 한다/);
  }
  assert.deepEqual(fs.readdirSync(fakeReal), [], "멈춘 q 는 아무것도 쓰지 않는다");
  // Q_HOME 없이 부르면 임시 HOME 의 .queue 에 들어간다(580·590 의 길은 HOME 아래 기본 자리였다).
  const noQ = { ...env }; delete noQ.Q_HOME;
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const r = spawnSync(process.execPath, [Q, "add", "--queue", "myrepo"], { env: { ...noQ, HOME: home }, input: spec("임시"), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(home, ".queue", "myrepo", "todo")), "기본 자리는 임시 HOME 아래다");
  // 이 시험 파일 전체가 임시 HOME 에서 돈다. 실제 큐를 가리키는 q 는 읽기 명령도 멈춘다.
  assert.notEqual(env.HOME, REAL_HOME);
  assert.equal(env.Q_FORBID_HOME, REAL_QUEUE);
  const real = run({ Q_HOME: REAL_QUEUE }, ["ls", "--json"], "");
  assert.equal(real.status, 70, "실제 ~/.queue 를 Q_HOME 으로 주면 멈춘다");
});

test("add 는 지금 큐의 다음 번호로 할 일에 넣는다", () => {
  const { q, items } = setup();
  q(["add", "--queue", "a"], spec("하나"));
  q(["add", "--queue", "a"], spec("둘"));
  const it = items("a");
  assert.deepEqual(it.map((i) => [i.id, i.state, i.title]), [["010", "todo", "하나"], ["020", "todo", "둘"]]);
});

test("tick 은 큐마다 일꾼을 열까지 함께 띄우고, 열한째는 기다린다. 다른 큐도 따로 띄운다", () => {
  const { q, fake, finish } = setup();
  for (let i = 1; i <= 11; i++) q(["add", "--queue", "a"], spec(`a${i}`));
  q(["add", "--queue", "b"], spec("b1"));
  const out = JSON.parse(q(["tick", "--json"]));
  assert.deepEqual(out.find((r) => r.queue === "a").started.map((x) => x.id), nums(10));
  q(["tick"]);
  const runs = fake().runs;
  assert.equal(runs.length, 11, "a 열 + b 하나. 열한째 a11 은 기다린다");
  assert.deepEqual(runs.map((r) => r.labels.join(",")).sort(), [...nums(10).map((id) => `q.queue=a,q.item=${id}`), "q.queue=b,q.item=010"]);
  assert.ok(!runs.some((r) => r.labels.includes("q.queue=a") && r.labels.includes("q.item=110")), "110 은 기다린다");
  const argv = runs[0].argv;
  assert.ok(argv.includes("-p") && argv.includes("--session-id"), "pi -p --session-id 로 띄운다");
  q(["done"], "결과\nhttps://github.com/example/sample-project/pull/1", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(runs.find((r) => r.labels.includes("q.item=010") && r.labels.includes("q.queue=a")).t);
  q(["tick"]);
  assert.equal(fake().runs.length, 12, "하나가 끝나자 열한째가 뜬다");
  assert.ok(fake().runs.at(-1).labels.includes("q.item=110"));
});

test("tick 은 일꾼을 term run 으로 이름 q-<큐>-<번호> 블록에 띄운다. 주인 세션이 아닌 q-workers 세션에 띄우고 부른 블록(REX_BLOCK)은 넘기지 않는다", () => {
  const { q, fake } = setup();
  q(["add", "--queue", "a"], spec("하나"));
  q(["tick"], "", { REX_BLOCK: "block:me" });
  const [r] = fake().runs;
  assert.deepEqual(r.opts, ["--name", "q-a-010", "--cwd", os.homedir(), "--session", "q-workers", "--label", "q.queue=a", "--label", "q.item=010", "--json"]);
  assert.equal(r.rexBlock, null);
});

test("선행: 카드는 선행이 끝에 가기 전에는 뜨지 않고, 그동안 다른 카드는 뜬다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("먼저"));
  q(["add", "--queue", "a"], specAfter("나중", "010"));
  q(["add", "--queue", "a"], spec("따로"));
  q(["tick"]);
  const ids = () => fake().runs.map((r) => r.labels.find((l) => l.startsWith("q.item=")).slice(7));
  assert.deepEqual(ids(), ["010", "030"]);
  q(["done"], "결과\nhttps://github.com/example/sample-project/pull/1", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["tick"]);
  assert.deepEqual(ids(), ["010", "030"], "선행이 나에게에 있는 동안은 기다린다");
  q(["ok", "a/010"]);
  q(["tick"]);
  assert.deepEqual(ids(), ["010", "030", "020"], "선행이 끝에 가면 뜬다");
  assert.equal(items("a").find((i) => i.id === "020").running, true);
});

test("없는 번호를 선행으로 적은 카드는 질문으로 간다", () => {
  const { q, fake, items } = setup();
  q(["add", "--queue", "a"], specAfter("외로운", "090"));
  q(["add", "--queue", "a"], spec("멀쩡"));
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.asked, ["010"]);
  const it = items("a").find((i) => i.id === "010");
  assert.deepEqual([it.state, it.kind], ["inbox", "question"]);
  assert.match(it.summary, /선행 카드 090/);
  assert.equal(fake().runs.length, 1, "다른 카드는 돈다");
});

test("나에게 10장이면 새 일꾼을 띄우지 않고 도는 일꾼은 그대로다. 멈춘 일꾼 하나는 그 카드만 다시 띄운다", () => {
  const { q, env, fake, finish, items } = setup();
  for (const t of ["x1", "x2", "x3", "x4", "x5"]) q(["add", "--queue", "a"], spec(t));
  fillInbox(env, "a", 7);
  q(["tick"]);
  assert.equal(fake().runs.length, 5, "나에게 7장이라 다섯 모두 뜬다");
  const [r1, r2, r3] = fake().runs;
  // 010, 020 은 결과를 내 나에게 아홉. 030 은 멈춘다.
  for (const [r, id] of [[r1, "010"], [r2, "020"]]) { q(["done"], `결과 ${id}\nhttps://github.com/example/sample-project/pull/${id}`, { Q_QUEUE: "a", Q_ITEM: id }); finish(r.t); }
  finish(r3.t);
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.started.map((x) => [x.id, x.cont]), [["030", true]], "멈춘 030 만 계속으로 다시 뜬다");
  assert.equal(out.held, undefined, "나에게 9장은 막지 않는다");
  assert.equal(fake().runs.length, 6);
  assert.equal(items("a").filter((i) => i.state === "inbox").length, 9);
  // 나에게를 10으로 채운다: 040 도 결과를 낸다
  const r4 = fake().runs.find((r) => r.labels.includes("q.item=040"));
  q(["done"], "결과 040\nhttps://github.com/example/sample-project/pull/40", { Q_QUEUE: "a", Q_ITEM: "040" });
  finish(r4.t);
  const held = JSON.parse(q(["tick", "--json"]))[0];
  assert.equal(held.held, "나에게 10/10");
  assert.deepEqual(held.running.sort(), ["030", "050"], "도는 일꾼은 계속 돈다");
  assert.equal(fake().runs.length, 6);
  // 030 이 두 번째로 멈추면 그 카드만 질문으로 간다. 050 은 영향 없다.
  finish(fake().runs.find((r) => r.labels.includes("q.item=030") && r.argv.at(-1).startsWith("계속")).t);
  const stop = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(stop.stopped, ["030"]);
  assert.deepEqual(stop.running, ["050"]);
  assert.equal(items("a").find((i) => i.id === "030").kind, "question");
});

test("옛 꼴 현재 일꾼 기록(current.json)은 새 꼴로 옮겨 도는 일꾼을 잃지 않고 센다", () => {
  const { q, fake, dir, items } = setup();
  for (let i = 1; i <= 11; i++) q(["add", "--queue", "a"], spec(`o${i}`));
  // 010 이 옛 꼴로 돌고 있다.
  fs.mkdirSync(path.join(dir, "queue", "a", ".run"), { recursive: true });
  fs.writeFileSync(path.join(dir, "term.json"), JSON.stringify({ n: 1, terms: { t1: "live" }, runs: [] }));
  fs.writeFileSync(path.join(dir, "queue", "a", ".run", "current.json"), JSON.stringify({ id: "010", terminal: "t1", started: Date.now(), cont: false }));
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.running, ["010"]);
  assert.deepEqual(out.started.map((x) => x.id), nums(9, 2), "옛 일꾼이 한 자리를 쓴다: 아홉만 더 뜬다");
  assert.equal(fs.existsSync(path.join(dir, "queue", "a", ".run", "current.json")), false);
  assert.equal(items("a").find((i) => i.id === "010").running, true);
  assert.equal(JSON.parse(q(["tick", "--json"]))[0].running.length, 10);
  assert.equal(fake().runs.length, 9);
});

test("나에게 9장이면 새 일을 시작하고, 10장이면 시작하지 않는다", () => {
  const { q, env, fake } = setup();
  q(["add", "--queue", "a"], spec("아홉"));
  fillInbox(env, "a", 9);
  q(["add", "--queue", "b"], spec("열"));
  fillInbox(env, "b", 10);
  const out = JSON.parse(q(["tick", "--json"]));
  const a = out.find((r) => r.queue === "a"), b = out.find((r) => r.queue === "b");
  assert.deepEqual(a.started.map((x) => x.id), ["010"], "나에게 9장인 큐는 새 일을 시작한다");
  assert.equal(a.held, undefined);
  assert.equal(b.held, "나에게 10/10", "나에게 10장인 큐는 새 일을 시작하지 않는다");
  assert.equal(b.started, undefined);
  assert.deepEqual(fake().runs.map((r) => r.labels.join(",")), ["q.queue=a,q.item=010"]);
});

test("나에게 10장이면 멈추고, 하나를 확인하면 다음 일을 시작한다", () => {
  const { q, fake, finish, items } = setup();
  for (let i = 1; i <= 11; i++) q(["add", "--queue", "a"], spec(`x${i}`));
  q(["tick"]);
  assert.equal(fake().runs.length, 10);
  for (const run of fake().runs) {
    const id = run.labels.find((l) => l.startsWith("q.item=")).split("=")[1];
    q(["done"], `결과 ${id}\nhttps://github.com/example/sample-project/pull/${id}`, { Q_QUEUE: "a", Q_ITEM: id });
    finish(run.t);
  }
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.equal(out.held, "나에게 10/10");
  assert.equal(fake().runs.length, 10, "110 은 기다린다");
  q(["ok", "a/010"]);
  q(["tick"]);
  assert.equal(fake().runs.length, 11);
  assert.ok(fake().runs.at(-1).labels.includes("q.item=110"));
  const inbox = items("a").filter((i) => i.state === "inbox");
  assert.equal(inbox[0].kind, "result");
  assert.match(inbox[0].pr, /pull\/020$/);
});

test("결과 없이 두 번 멈추면 질문으로 나에게 간다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("멈추는 일"));
  q(["tick"]); finish(fake().runs.at(-1).t);
  q(["tick"]); // 한 번 멈춤 → 「계속」으로 다시 띄운다
  assert.equal(fake().runs.length, 2);
  assert.match(fake().runs[1].argv.at(-1), /^계속한다/);
  assert.equal(fake().runs[0].argv[fake().runs[0].argv.indexOf("--session-id") + 1], fake().runs[1].argv[fake().runs[1].argv.indexOf("--session-id") + 1]);
  finish(fake().runs.at(-1).t);
  q(["tick"]); // 두 번 멈춤 → 질문
  const it = items("a")[0];
  assert.equal(it.state, "inbox");
  assert.equal(it.kind, "question");
  assert.match(it.summary, /결과 없이 2번 멈췄다/);
});

const sid = (r) => r.argv[r.argv.indexOf("--session-id") + 1];

test("answer 는 say 와 같다: 답을 붙이고 나에게에 둔 채 같은 세션을 바로 띄운다. 큐의 일꾼 자리는 그대로다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("물어볼 일"));
  q(["add", "--queue", "a"], spec("다음 일"));
  q(["tick"]);
  const first = fake().runs[0];
  q(["ask"], "A 와 B 중 무엇?\n- A: 하나\n- B: 둘 (추천)", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(first.t);
  q(["tick"]); // 010 은 나에게로 간다. 020 은 처음부터 돌고 있다
  assert.equal(fake().runs.length, 2);
  q(["answer", "a/010", "- 답: B · 둘"]);
  const it = items("a").find((i) => i.id === "010");
  assert.deepEqual([it.state, it.talking], ["inbox", true]);
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 물어볼 일\n\n## 답 · .*\n\n- 답: B · 둘/);
  assert.equal(fake().runs.length, 3, "다음 tick 을 기다리지 않는다");
  const talk = fake().runs.at(-1);
  assert.deepEqual(talk.labels, ["q.queue=a", "q.item=010", "q.role=talk"]);
  assert.deepEqual(talk.opts.slice(talk.opts.indexOf("--session"), talk.opts.indexOf("--session") + 2), ["--session", "q-workers"], "대화 잇기도 q-workers 세션에 뜬다");
  assert.equal(sid(talk), sid(first));
  assert.match(talk.argv.at(-1), /^주인이 말을 걸었다/);
  assert.ok(talk.argv.includes("Q_ITEM=010"));
  assert.deepEqual(JSON.parse(q(["tick", "--json"]))[0].running, ["020"], "큐의 일꾼은 그대로다");
});

test("say 는 봇 의견을 답 블록에 함께 적고 의견을 지운다. 대화에는 봇 말과 「함께 보냄」이 남는다", () => {
  const { q, items } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  q(["note", "a/010"], "판정: 주의 2\n추천: A");
  q(["say", "a/010", "추천안대로 진행 ㄱ"]);
  const it = items("a")[0];
  assert.match(fs.readFileSync(it.file, "utf8"), /## 답 · .*\n\n추천안대로 진행 ㄱ\n\n### 함께 보낸 봇 의견 · \d{4}-\d\d-\d\d \d\d:\d\d\n판정: 주의 2\n추천: A/);
  assert.equal(it.note, null);
  const c = JSON.parse(q(["chat", "a/010", "--json"]));
  const tail = c.items.slice(-2);
  assert.deepEqual(tail.map((x) => x.kind), ["bot", "answer"]);
  assert.equal(tail[0].text, "판정: 주의 2\n추천: A");
  assert.deepEqual([tail[1].text, tail[1].withNote], ["추천안대로 진행 ㄱ", true]);
});

test("say: 일하는 중이면 대기로 쌓는다. 일꾼이 결과를 내고 끝나면 tick 이 답으로 넣어 같은 세션을 잇는다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("하는 일"));
  q(["tick"]);
  const w = fake().runs[0];
  q(["say", "a/010", "숫자 먼저 알려줘"]);
  let it = items("a")[0];
  assert.equal(it.queued, 1);
  assert.doesNotMatch(fs.readFileSync(it.file, "utf8"), /## 답/, "실행 중에는 파일을 건드리지 않는다");
  assert.deepEqual(JSON.parse(q(["chat", "a/010", "--json"])).queued.map((x) => x.text), ["숫자 먼저 알려줘"]);
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  q(["say", "a/010", "하나 더"]);
  q(["tick"]);
  assert.equal(fake().runs.length, 1, "일꾼이 끝말을 쓰는 동안에는 같은 세션을 띄우지 않는다");
  finish(w.t);
  q(["tick"]);
  it = items("a")[0];
  assert.deepEqual([it.state, it.queued, it.talking], ["inbox", 0, true]);
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 하는 일\n\n## 답 · .*\n\n숫자 먼저 알려줘\n\n하나 더\n\n## 결과/);
  const talk = fake().runs.at(-1);
  assert.deepEqual([role(talk), sid(talk)], ["talk", sid(w)]);
  // 답하는 중에 보낸 말도 쌓였다가 그 실행이 끝나면 이어 띄운다.
  q(["say", "a/010", "그리고 이것도"]);
  assert.equal(fake().runs.length, 2);
  finish(talk.t);
  q(["tick"]);
  assert.equal(fake().runs.length, 3);
  assert.match(fs.readFileSync(items("a")[0].file, "utf8"), /^# 하는 일\n\n## 답 · .*\n\n그리고 이것도/);
});

test("say: term 을 부를 수 없으면 일하는 중으로 보고 대기로 쌓는다", () => {
  const { q, items } = setup();
  q(["add", "--queue", "a"], spec("하는 일"));
  q(["tick"]);
  q(["say", "a/010", "끝나면 알려줘"], "", { Q_TERM: "/nonexistent/term" });
  const it = items("a")[0];
  assert.equal(it.queued, 1);
  assert.doesNotMatch(fs.readFileSync(it.file, "utf8"), /## 답/);
});

test("chat: 맨 처음 블록에 붙은 스펙 머리글은 대화에 넣지 않는다", () => {
  const { q } = setup();
  q(["add", "--queue", "a"], "# 머리글 있는 일\n\n리포: z/r\n\n시험 카드다. 코드를 바꾸지 않는다.\n\n## 완료 조건\n- [ ] 된다\n");
  q(["say", "a/010", "먼저 이것부터"]);
  const c = JSON.parse(q(["chat", "a/010", "--json"]));
  assert.deepEqual(c.items.map((x) => [x.kind, x.text]), [["answer", "먼저 이것부터"]]);
});

test("say: 실행이 끝났는데 아직 전달 안 된 대기 말이 있으면 새 말과 함께 순서대로 보낸다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("이어 말할 일"));
  q(["tick"]);
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["tick"]);
  q(["say", "a/010", "첫 말"]);
  const talk = fake().runs.at(-1);
  q(["say", "a/010", "둘째 말"]);
  finish(talk.t); // 실행은 끝났지만 tick 이 아직 돌지 않았다
  q(["say", "a/010", "셋째 말"]);
  const it = items("a")[0];
  assert.equal(it.queued, 0);
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 이어 말할 일\n\n## 답 · .*\n\n둘째 말\n\n셋째 말\n\n## 답 · .*\n\n첫 말/);
  assert.equal(fake().runs.filter((r) => role(r) === "talk").length, 2);
});

test("say: 일하는 중에 결과 없이 멈추면 쌓인 말을 답으로 넣고 「계속」으로 다시 띄운다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("멈추는 일"));
  q(["tick"]);
  q(["say", "a/010", "이 방법으로 해"]);
  finish(fake().runs[0].t);
  q(["tick"]);
  const it = items("a")[0];
  assert.deepEqual([it.state, it.queued], ["todo", 0]);
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 멈추는 일\n\n## 답 · .*\n\n이 방법으로 해/);
  assert.match(fake().runs[1].argv.at(-1), /^계속한다/);
});

test("say: 끝난 카드는 나에게로 돌아오고 같은 세션이 잇는다. 아직 시작 전인 할 일은 답만 붙인다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("끝낼 일"));
  q(["add", "--queue", "a"], specAfter("기다리는 일", "010"));
  q(["tick"]);
  const w = fake().runs[0];
  q(["say", "a/020", "이것도 봐줘"]);
  const waiting = items("a").find((i) => i.id === "020");
  assert.equal(waiting.state, "todo");
  assert.match(fs.readFileSync(waiting.file, "utf8"), /^# 기다리는 일\n\n## 답 · .*\n\n이것도 봐줘/);
  assert.equal(fake().runs.length, 1, "차례를 기다린다");
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(w.t);
  q(["ok", "a/010"]);
  q(["say", "a/010", "다시 봐줘"]);
  const back = items("a").find((i) => i.id === "010");
  assert.deepEqual([back.state, back.talking], ["inbox", true]);
  const talk = fake().runs.filter((r) => role(r) === "talk");
  assert.equal(talk.length, 1);
  assert.equal(sid(talk[0]), sid(w));
});

test("say: 선행이 끝에 없는 제안 카드에 답하면 띄우지 않고 답을 붙여 할 일로 옮긴다. 선행이 끝에 가면 러너가 띄우고, 그 뒤 말은 바로 잇는다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("먼저"));
  q(["tick"]);
  const w = fake().runs[0];
  q(["propose", "--queue", "a", "--title", "제안"], `${PROPOSAL}\n선행: 010`);
  const out = q(["say", "a/020", "- 진행: A · 진행한다"]);
  assert.match(out, /a\/020 선행 010 을 기다린다/);
  let it = items("a").find((i) => i.id === "020");
  assert.deepEqual([it.state, it.talking], ["todo", false]);
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 제안\n\n## 답 · .*\n\n- 진행: A · 진행한다\n\n## 질문/);
  assert.equal(fake().runs.length, 1, "세션을 띄우지 않는다");
  q(["tick"]);
  assert.equal(fake().runs.length, 1, "선행이 끝에 가기 전에는 뜨지 않는다");
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(w.t);
  q(["ok", "a/010"]);
  q(["tick"]);
  const run = fake().runs.at(-1);
  assert.deepEqual([fake().runs.length, run.labels], [2, ["q.queue=a", "q.item=020"]], "큐의 일꾼으로 뜬다");
  // 선행이 끝난 카드에 다시 말하면 지금처럼 바로 잇는다.
  q(["ask"], "어느 쪽?\n- A: 하나\n- B: 둘", { Q_QUEUE: "a", Q_ITEM: "020" });
  finish(run.t);
  q(["tick"]);
  assert.match(q(["say", "a/020", "- 답: A · 하나"]), /a\/020 에 말을 보냈다/);
  it = items("a").find((i) => i.id === "020");
  assert.deepEqual([it.state, it.talking], ["inbox", true]);
  assert.equal(sid(fake().runs.at(-1)), sid(run));
});

test("say: 답에 따로 적은 「선행:」 줄도 읽는다. 선행이 끝에 가면 같은 세션이 「이어서 한다」로 잇는다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("먼저"));
  q(["add", "--queue", "a"], spec("물어볼 일"));
  q(["tick"]);
  const [w1, w2] = fake().runs;
  q(["ask"], "앞 PR 머지 뒤 시작할까?\n- A: 기다린다\n- B: 지금 한다", { Q_QUEUE: "a", Q_ITEM: "020" });
  finish(w2.t);
  q(["tick"]);
  assert.match(q(["answer", "a/020", "- 답: A · 기다린다\n선행: 010"]), /선행 010 을 기다린다/);
  assert.equal(items("a").find((i) => i.id === "020").state, "todo");
  assert.equal(fake().runs.length, 2);
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(w1.t);
  q(["tick"]);
  assert.equal(fake().runs.length, 2, "선행이 나에게에 있는 동안은 기다린다");
  q(["ok", "a/010"]);
  q(["tick"]);
  const run = fake().runs.at(-1);
  assert.equal(fake().runs.length, 3);
  assert.equal(role(run), null);
  assert.equal(sid(run), sid(w2), "같은 세션이다");
  assert.match(run.argv.at(-1), /^이어서 한다/);
});

test("선행 줄이 여럿이면 모두 합쳐 읽는다. 답에 적은 선행이 본문 선행을 덮지 않는다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("첫 선행"));
  q(["add", "--queue", "a"], spec("둘째 선행"));
  q(["tick"]);
  const [w1, w2] = fake().runs;
  q(["propose", "--queue", "a", "--title", "제안"], `${PROPOSAL}\n선행: 010`);
  assert.match(q(["say", "a/030", "- 진행: A · 진행한다\n선행: 020"]), /선행 020, 010 을 기다린다/);
  for (const [id, w] of [["020", w2], ["010", w1]]) {
    q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: id });
    finish(w.t);
    q(["ok", `a/${id}`]);
    q(["tick"]);
    if (id === "020") assert.equal(fake().runs.length, 2, "본문의 선행 010 이 아직이다");
  }
  assert.equal(fake().runs.length, 3, "둘 다 끝에 가면 뜬다");
  assert.equal(items("a").find((i) => i.id === "030").running, true);
});

test("say: 답하는 중에 쌓인 말도 선행을 본다. tick 이 답으로 넣고 할 일로 옮기며 띄우지 않는다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("먼저"));
  q(["add", "--queue", "a"], spec("물어볼 일"));
  q(["tick"]);
  q(["ask"], "어느 쪽?\n- A: 하나\n- B: 둘", { Q_QUEUE: "a", Q_ITEM: "020" });
  finish(fake().runs[1].t);
  q(["tick"]);
  q(["say", "a/020", "왜 묻는지 먼저 말해"]);
  const talk = fake().runs.at(-1);
  assert.equal(role(talk), "talk");
  q(["say", "a/020", "A 로 하고\n선행: 010"]);
  assert.equal(items("a").find((i) => i.id === "020").queued, 1);
  finish(talk.t);
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.talk_waiting, ["020: 선행 010"]);
  assert.equal(out.delivered, undefined);
  const it = items("a").find((i) => i.id === "020");
  assert.deepEqual([it.state, it.queued, it.talking], ["todo", 0, false]);
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 물어볼 일\n\n## 답 · .*\n\nA 로 하고\n선행: 010/);
  assert.equal(fake().runs.length, 3, "다시 띄우지 않는다");
});

test("답하는 중에 일꾼이 q done 하면 나에게에 남고 새 결과가 맨 위다. 답하는 동안 ok 는 막는다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("고칠 일"));
  q(["tick"]);
  q(["done"], "첫 결과\nhttps://github.com/z/r/pull/7", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["tick"]);
  q(["say", "a/010", "이것 고쳐줘"]);
  assert.equal(items("a")[0].pr, "https://github.com/z/r/pull/7", "답이 맨 위여도 앞 결과의 PR 이 남는다");
  assert.throws(() => q(["ok", "a/010"]), /답하는 중/);
  q(["done"], "고친 결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  const it = items("a")[0];
  assert.deepEqual([it.state, it.kind, it.summary], ["inbox", "result", "고친 결과"]);
  finish(fake().runs.at(-1).t);
  q(["tick"]);
  q(["ok", "a/010"]);
  assert.equal(items("a")[0].state, "done");
});

// 가짜 pi 세션 파일. 줄마다 [분 단위 시각 "HH:MM:SS", 역할, 내용]. 내용이 배열이면 도구 호출이다.
const T = (hms) => { const [h, m, s] = hms.split(":").map(Number); return new Date(2026, 10, 26, h, m, s); };
function fakeSession(dir, session, lines) {
  const d = path.join(dir, "sessions", "--home--");
  fs.mkdirSync(d, { recursive: true });
  const rows = [{ type: "session", id: session }, ...lines.map(([hms, role, c]) => ({
    type: "message", timestamp: T(hms).toISOString(),
    message: { role, content: Array.isArray(c) ? c.map((cmd) => ({ type: "toolCall", name: "bash", arguments: { command: cmd } })) : [{ type: "text", text: c }] },
  }))];
  fs.writeFileSync(path.join(d, `2026-11-26T01-58-01Z_${session}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return path.join(dir, "sessions");
}

// 일꾼 세션에 plan_graph 결과를 차례로 남긴다. 깨진 줄을 하나 섞는다.
function planSession(root, session, plans) {
  const d = path.join(root, "--home--");
  fs.mkdirSync(d, { recursive: true });
  const rows = [JSON.stringify({ type: "session", id: session }), '{"type":"message","message":{"toolName":"plan_graph"', ...plans.map((plan) => JSON.stringify({ type: "message", message: { role: "toolResult", toolName: "plan_graph", details: { plan } } }))];
  fs.writeFileSync(path.join(d, `2026-11-26T01-58-01Z_${session}.jsonl`), rows.join("\n") + "\n");
}

test("chat 은 카드 블록과 일꾼 세션을 오래된 것부터 한 대화로 엮는다", () => {
  const { dir, env, q, items } = setup();
  const qd = path.join(env.Q_HOME, "a");
  for (const s of ["todo", "inbox", "done", ".run"]) fs.mkdirSync(path.join(qd, s), { recursive: true });
  const file = path.join(qd, "done", "010-열린다.md");
  fs.writeFileSync(file, [
    "# 열린다", "", "## 답 · 2026-11-26 13:38", "", "- 로그인: B · 직접", "",
    "## 질문 · 2026-11-26 13:37", "", "### 로그인", "계정은?", "- A: 파일 · x (추천)", "- B: 직접 · y", "- C: 주인이 측정 · z (끝)", "",
    "## 답 · 2026-11-26 13:36", "", "측정을 너가 할순 없니?", "",
    "## 답 · 2026-11-26 12:30", "", "PR 올림: https://github.com/z/web/pull/139", "",
    "## 답 · 2026-11-26 12:21", "", "추천안대로 진행 ㄱ", "", "### 함께 보낸 봇 의견 · 2026-11-26 12:20", "판정: 주의 2", "",
    "## 결과 · 2026-11-26 12:19", "", "제품 코드는 안 바꿨다", "PR: https://github.com/z/web/pull/139", "",
    "리포: z/web", "", "## 목적", "빨리 연다", "",
  ].join("\n"));
  fs.utimesSync(file, T("13:46:00"), T("13:46:00"));
  fs.writeFileSync(path.join(qd, ".run", "010.json"), JSON.stringify({ session: "q-a-010", terminal: "t9", launches: 3 }));
  const sessions = fakeSession(dir, "q-a-010", [
    ["10:58:00", "user", "큐 파일 하나를 맡는다. 큐 a"],
    ["10:58:10", "assistant", ["git fetch", "cd /w && npm test"]],
    ["12:19:30", "assistant", "Done; results sent."],
    ["12:21:20", "user", "주인이 말을 걸었다. 큐 a"],
    ["12:21:30", "assistant", ["cd /x && node perf.mjs run"]],
    ["12:22:00", "assistant", "그 측정은 주인 몫이다."],
    ["13:36:30", "user", "주인이 말을 걸었다. 큐 a"],
    ["13:36:40", "assistant", ["q ask"]],
    ["13:37:10", "assistant", "물었다."],
    ["13:47:00", "user", "draft된 pr은 머지해야할듯"],
    ["13:48:00", "assistant", "머지했다."],
  ]);
  const c = JSON.parse(q(["chat", "a/010", "--json"], "", { Q_PI_SESSIONS: sessions }));
  assert.deepEqual(c.items.map((x) => x.kind), ["run", "tools", "result", "bot", "answer", "run", "tools", "say", "event", "answer", "run", "tools", "question", "answer", "done", "answer", "say"]);
  const k = (kind, n = 0) => c.items.filter((x) => x.kind === kind)[n];
  assert.deepEqual([k("run").why, k("run", 1).why], ["start", "talk"]);
  assert.deepEqual([k("tools").n, k("tools").last], [2, "npm test"]);
  assert.equal(k("tools", 1).last, "node perf.mjs run");
  assert.equal(k("say").text, "그 측정은 주인 몫이다.", "결과를 쓴 실행의 마지막 말은 내지 않는다");
  assert.deepEqual([k("answer").text, k("answer").withNote, k("bot").text], ["추천안대로 진행 ㄱ", true, "판정: 주의 2"]);
  assert.deepEqual(k("question").picks, { "로그인": "B" });
  assert.equal(k("question").questions[0].options.length, 3);
  assert.equal(k("answer", 2).text, "", "고르기만 한 답은 말풍선이 없다");
  assert.equal(k("event").text, "PR 올림: https://github.com/z/web/pull/139", "PR 단추가 남긴 답은 일어난 일이다");
  assert.deepEqual([k("answer", 3).text, k("answer", 3).direct, k("say", 1).text], ["draft된 pr은 머지해야할듯", true, "머지했다."], "세션 탭에서 친 말은 주인 말이다");
  assert.equal(c.busy, null);
  assert.equal(items("a")[0].pr, "https://github.com/z/web/pull/139");
});

// 1x1 짜리 PNG 머리. 크기는 IHDR 의 가로·세로만 읽는다.
const png = (w, h) => { const b = Buffer.alloc(33); b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };

test("chat 은 일꾼 말과 결과에 적힌 그림 경로 중 있는 파일을 images 로 낸다. 같은 그림은 처음 한 번만", () => {
  const { dir, env, q } = setup();
  const qd = path.join(env.Q_HOME, "a"), shots = path.join(qd, "captures");
  for (const s of ["todo", "inbox", "done", ".run", "captures"]) fs.mkdirSync(path.join(qd, s), { recursive: true });
  fs.writeFileSync(path.join(shots, "accounts.png"), png(1050, 700));
  fs.writeFileSync(path.join(qd, "inbox", "010-찍는-일.md"), [
    "# 찍는 일", "", "## 답 · 2026-11-26 13:50", "", "캡처해서 보여줘", "",
    "## 결과 · 2026-11-26 13:49", "", `머리를 바꿨다. 캐처: ${shots}/accounts.png`, "", "리포: z/web", "",
  ].join("\n"));
  fs.writeFileSync(path.join(qd, ".run", "010.json"), JSON.stringify({ session: "q-a-010" }));
  const sessions = fakeSession(dir, "q-a-010", [
    ["13:46:00", "user", "큐 파일 하나를 맡는다. 큐 a"],
    ["13:49:00", "assistant", "결과 보냈다"],
    ["13:50:00", "user", "주인이 말을 걸었다. 큐 a"],
    ["13:51:00", "assistant", `찍었다. ${shots}/accounts.png 와 ${shots}/missing.png, 그리고 새 것 ${shots}/hours.png`],
  ]);
  fs.writeFileSync(path.join(shots, "hours.png"), png(800, 600));
  const c = JSON.parse(q(["chat", "a/010", "--json"], "", { Q_PI_SESSIONS: sessions }));
  const result = c.items.find((x) => x.kind === "result"), say = c.items.find((x) => x.kind === "say");
  assert.deepEqual(result.images.map((i) => [i.path, i.w, i.h]), [[path.join(shots, "accounts.png"), 1050, 700]]);
  assert.match(result.images[0].name, /^[0-9a-f]{16}\.png$/);
  assert.deepEqual(say.images.map((i) => path.basename(i.path)), ["hours.png"], "없는 파일과 이미 보인 그림은 빼다");
});

test("하는 중 카드의 chat 은 마지막 움직임을 낸다", () => {
  const { dir, q } = setup();
  q(["add", "--queue", "a"], spec("재는 일"));
  q(["tick"]);
  const sessions = fakeSession(dir, "q-a-010", [
    ["13:46:00", "user", "이어서 한다. 큐 a"],
    ["13:49:00", "assistant", ["cd /tmp/perf && node perf.mjs run --only statistics"]],
  ]);
  const c = JSON.parse(q(["chat", "a/010", "--json"], "", { Q_PI_SESSIONS: sessions }));
  assert.equal(c.busy, "work");
  assert.deepEqual(c.last, { at: T("13:49:00").getTime(), text: "node perf.mjs run --only statistics" });
  assert.deepEqual(c.items.map((x) => x.kind), ["run", "tools"]);
  assert.equal(c.items[0].why, "resume");
});

test("ok 는 나에게만 받는다", () => {
  const { q } = setup();
  q(["add", "--queue", "a"], spec("할 일"));
  assert.throws(() => q(["ok", "a/010"]), /찾지 못했다/);
});

test("propose 는 질문 카드를 나에게 바로 올린다", () => {
  const { q, items } = setup();
  q(["propose", "--queue", "a", "--title", "검색 단추가 가린다"], "문제: …\n리포: z/web\n\n## 완료 조건\n- [ ] 단추가 안 가린다");
  const it = items("a")[0];
  assert.equal(it.state, "inbox");
  assert.equal(it.kind, "question");
  assert.equal(it.repo, "z/web");
});

test("줄기 카드에서 올린 제안은 그 카드의 기준 브랜치·줄기를 물려받는다. 리포가 다르거나 본문에 기준 브랜치가 있으면 물려받지 않는다", () => {
  const { q, items } = setup();
  q(["add", "--queue", "a"], "# 정기 지출 화면\n리포: z/web\n리포: z/app\n기준 브랜치: stem/정기지출\n줄기: 정기 지출 개편\n\n## 완료 조건\n- [ ] 된다\n");
  const from = { Q_QUEUE: "a", Q_ITEM: "010" };
  q(["propose", "--queue", "a", "--title", "같은 리포"], "문제: …\n리포: z/app\n\n## 완료 조건\n- [ ] 된다", from);
  q(["propose", "--queue", "a", "--title", "다른 리포"], "문제: …\n리포: z/other\n\n## 완료 조건\n- [ ] 된다", from);
  q(["propose", "--queue", "a", "--title", "제 가지"], "문제: …\n리포: z/web\n기준 브랜치: main\n\n## 완료 조건\n- [ ] 된다", from);
  q(["propose", "--queue", "a", "--title", "카드 밖"], "문제: …\n리포: z/web\n\n## 완료 조건\n- [ ] 된다");
  const by = Object.fromEntries(items("a").map((it) => [it.title, it]));
  assert.equal(by["같은 리포"].base, "stem/정기지출");
  assert.equal(by["같은 리포"].topic, "정기 지출 개편");
  assert.deepEqual(by["같은 리포"].from, ["010"]);
  assert.equal(by["다른 리포"].base, null);
  assert.equal(by["제 가지"].base, "main");
  assert.equal(by["카드 밖"].base, null);
  const stem = JSON.parse(q(["ls", "--json"])).queues[0].stems.find((s) => s.branch === "stem/정기지출");
  assert.deepEqual(stem.ids, ["010", "020"]);
});

test("끝난 줄기(줄기 PR 카드·main 에 머지된 줄기 카드)에서 올린 제안은 「<토픽> 후속」 새 줄기 가지를 받는다. 후속 줄기에서 또 나오면 같은 후속 줄기다", () => {
  const { q, env, items } = setup();
  const dir = (s) => path.join(env.Q_HOME, "a", s);
  q(["add", "--queue", "a"], "# 줄기 카드\n리포: z/web\n줄기: 출시 준비\n\n## 완료 조건\n- [ ] 된다\n");
  for (const f of fs.readdirSync(dir("todo"))) fs.renameSync(path.join(dir("todo"), f), path.join(dir("done"), f));
  fs.writeFileSync(path.join(dir("done"), "020-줄기-넣기.md"), "# 줄기 stem/출시-준비 를 main 에 넣는다\n\n## 결과 · 2026-12-11 21:54\n\n열었다\n\n리포: z/web\n줄기 PR: stem/출시-준비\n");
  fs.mkdirSync(path.join(env.Q_HOME, "a", ".run"), { recursive: true });
  fs.writeFileSync(path.join(env.Q_HOME, "a", ".run", "land-merged.json"), JSON.stringify({ "stem/출시-준비": { ids: ["010"], url: null, at: 1 } }));
  const body = "문제: …\n리포: z/web\n\n## 완료 조건\n- [ ] 된다";
  q(["propose", "--queue", "a", "--title", "줄기 PR 카드에서"], body, { Q_QUEUE: "a", Q_ITEM: "020" });
  q(["propose", "--queue", "a", "--title", "머지된 줄기 카드에서"], body, { Q_QUEUE: "a", Q_ITEM: "010" });
  q(["propose", "--queue", "a", "--title", "후속에서"], body, { Q_QUEUE: "a", Q_ITEM: "030" });
  const by = Object.fromEntries(items("a").map((it) => [it.title, it]));
  for (const t of ["줄기 PR 카드에서", "머지된 줄기 카드에서", "후속에서"]) {
    assert.equal(by[t].base, "stem/출시-준비-후속", t);
    assert.equal(by[t].topic, "출시 준비 후속", t);
  }
});

test("줄기를 물려받은 제안을 하지 않고 끝내면 줄기가 내보낼 것으로 세지 않는다. 결과에 PR 이 있는 제안은 세어 내보낼 수 있다", () => {
  const { q, env, snap } = setup();
  q(["add", "--queue", "a"], "# 줄기 카드\n리포: z/web\n기준 브랜치: stem/개편\n줄기: 개편\n\n## 완료 조건\n- [ ] 된다\n");
  const from = { Q_QUEUE: "a", Q_ITEM: "010" };
  q(["propose", "--queue", "a", "--title", "안 할 제안"], "문제: …\n리포: z/web\n\n## 완료 조건\n- [ ] 된다", from);
  const dir = (s) => path.join(env.Q_HOME, "a", s);
  const mv = (id, s) => { for (const st of ["todo", "inbox", "done"]) for (const f of fs.readdirSync(dir(st))) if (f.startsWith(`${id}-`)) fs.renameSync(path.join(dir(st), f), path.join(dir(s), f)); };
  mv("010", "done");
  fs.mkdirSync(path.join(env.Q_HOME, "a", ".run"), { recursive: true });
  fs.writeFileSync(path.join(env.Q_HOME, "a", ".run", "land-merged.json"), JSON.stringify({ "stem/개편": { ids: ["010"], url: null, at: 1 } }));
  q(["ok", "a/020", "B · 하지 않는다"]);
  const stem = () => snap().queues[0].stems.find((s) => s.branch === "stem/개편");
  assert.deepEqual(stem().ids, ["010", "020"]);
  assert.deepEqual(stem().fresh, []);
  assert.equal(stem().exportable, false);
  // 머지한 뒤에 같은 줄기로 다시 하는 제안. 끝난 줄기 제안은 「후속」 줄기를 받으므로 가지를 본문에 적어 같은 줄기에 둔다.
  q(["propose", "--queue", "a", "--title", "한 제안"], "문제: …\n리포: z/web\n기준 브랜치: stem/개편\n\n## 완료 조건\n- [ ] 된다", from);
  const f = fs.readdirSync(dir("inbox")).find((x) => x.startsWith("030-"));
  const text = fs.readFileSync(path.join(dir("inbox"), f), "utf8").replace(/\n## 질문/, "\n## 결과 · 2026-12-11 19:00\n\n고쳤다\nhttps://github.com/z/web/pull/3\n\n## 질문");
  fs.writeFileSync(path.join(dir("done"), f), text); fs.rmSync(path.join(dir("inbox"), f));
  assert.deepEqual(stem().fresh, ["030"]);
  assert.equal(stem().exportable, true);
});

test("질문 블록의 ### 마다 객관식 질문 하나로 읽는다", () => {
  const { q, items } = setup();
  q(["add", "--queue", "a"], spec("물어볼 일"));
  q(["tick"]);
  q(["ask"], [
    "### 저장 형식",
    "마감일을 어떤 꼴로 저장할까?",
    "- A: \"YYYY-MM-DD\" 글자 · JSON 비교가 쉽다 (추천)",
    "- B: Date 객체",
    "",
    "### 그만둘까",
    "이 일을 계속할까?",
    "- A: 계속한다",
    "- B: 그만둔다 · 끝으로 보낸다 (끝)",
  ].join("\n"), { Q_QUEUE: "a", Q_ITEM: "010" });
  const it = items("a")[0];
  assert.equal(it.questions.length, 2);
  assert.deepEqual(it.questions[0], { label: "저장 형식", prompt: "마감일을 어떤 꼴로 저장할까?", options: [
    { key: "A", label: "\"YYYY-MM-DD\" 글자", desc: "JSON 비교가 쉽다", rec: true, end: false },
    { key: "B", label: "Date 객체", desc: "", rec: false, end: false },
  ] });
  assert.equal(it.questions[1].options[1].end, true);
});

test("### 없이 선택지만 있으면 질문 하나다. 옛 꼴의 「추천 A」도 읽는다", () => {
  const { q, items } = setup();
  q(["add", "--queue", "a"], spec("옛 꼴"));
  q(["tick"]);
  q(["ask"], "마감일을 어떤 꼴로 저장할까?\nA: \"YYYY-MM-DD\" 글자\nB: Date 객체\n추천 A: 시간대 문제가 없다.", { Q_QUEUE: "a", Q_ITEM: "010" });
  const [qq] = items("a")[0].questions;
  assert.equal(qq.prompt, "마감일을 어떤 꼴로 저장할까?");
  assert.deepEqual(qq.options.map((o) => [o.key, o.rec]), [["A", true], ["B", false]]);
});

test("ok 에 메모를 주면 답 블록을 남기고 끝으로 보낸다", () => {
  const { q, items } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], "문제: …\n\n## 완료 조건\n- [ ] 된다");
  q(["ok", "a/010", "하지 않는다"]);
  const it = items("a")[0];
  assert.equal(it.state, "done");
  assert.match(fs.readFileSync(it.file, "utf8"), /## 답 · .*\n\n하지 않는다/);
});

test("propose 와 두 번 멈춤은 선택지가 있는 질문이다. 끝내는 선택지가 있다", () => {
  const { q, fake, finish, items } = setup();
  q(["propose", "--queue", "p", "--title", "제안"], "문제: …\n리포: z/web\n\n## 완료 조건\n- [ ] 된다");
  const [pq] = items("p")[0].questions;
  assert.deepEqual(pq.options.map((o) => [o.label, o.end]), [["진행한다", false], ["하지 않는다", true]]);
  assert.equal(pq.options[0].desc, "선행이 있으면 끝날 때까지 할 일에서 기다린다");
  q(["add", "--queue", "a"], spec("멈추는 일"));
  q(["tick"]); finish(fake().runs.at(-1).t);
  q(["tick"]); finish(fake().runs.at(-1).t);
  q(["tick"]);
  const [sq] = items("a").find((i) => i.state === "inbox").questions;
  assert.match(sq.prompt, /결과 없이 2번 멈췄다/);
  assert.ok(sq.options.some((o) => o.end));
});

// 가짜 gh: pr view 는 상태 파일의 PR 을, pr ready 는 draft 를 푼다.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("fs"); const p = process.env.Q_FAKE_GH;
const s = JSON.parse(fs.readFileSync(p, "utf8"));
const [a, b, url] = process.argv.slice(2);
if (a === "pr" && b === "view") { const pr = s.prs[url]; if (!pr) process.exit(1); s.views = s.views ?? []; s.views.push(process.argv.slice(2).join(" ")); fs.writeFileSync(p, JSON.stringify(s)); console.log(JSON.stringify({ mergeable: "MERGEABLE", mergeStateStatus: pr.isDraft ? "DRAFT" : "CLEAN", statusCheckRollup: pr.checks ?? [], ...pr })); }
else if (a === "pr" && b === "ready") { s.prs[url].isDraft = false; s.calls.push("ready " + url); fs.writeFileSync(p, JSON.stringify(s)); console.log("ready"); }
else if (a === "pr" && b === "edit") { const at = process.argv.indexOf("--body"); s.prs[url].body = process.argv[at + 1]; s.calls.push(["edit", url, "--body", s.prs[url].body].join(" ")); fs.writeFileSync(p, JSON.stringify(s)); console.log("edited"); }
else if (a === "pr" && b === "merge") { s.prs[url].state = "MERGED"; s.calls.push(["merge", url, ...process.argv.slice(5)].join(" ") + " @" + process.cwd()); fs.writeFileSync(p, JSON.stringify(s)); }
else if (a === "repo" && b === "view") { console.log(JSON.stringify(s.repo ?? { squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true })); }
else if (a === "api") {
  // 기준 브랜치(N5): repos/<리포> 는 기본 브랜치, git/ref/heads/<가지> 는 그 가지(없으면 404), -X POST git/refs 는 가지를 만든다.
  const args = process.argv.slice(3), at = args.find((x) => x.startsWith("repos/")), save = () => fs.writeFileSync(p, JSON.stringify(s));
  s.calls.push(["api", ...args].join(" ")); s.refs = s.refs ?? { main: "aaa1111" };
  if (s.api_fail) { save(); process.stderr.write(s.api_fail + "\\n"); process.exit(1); }
  // 머지 예약: commits/<sha> 는 s.commits 의 커밋(부모·committer·서명), compare/<base>...<sha> 는 s.compare 의 status(없으면 diverged)다.
  const cm = at.match(/\\/commits\\/([^/]+)$/), cp = at.match(/\\/compare\\/(.+)$/);
  if (cm) { save(); if (!(s.commits ?? {})[cm[1]]) { process.stderr.write("gh: Not Found (HTTP 404)\\n"); process.exit(1); } console.log(JSON.stringify(s.commits[cm[1]])); process.exit(0); }
  if (cp) { save(); console.log(JSON.stringify({ status: (s.compare ?? {})[cp[1]] ?? "diverged" })); process.exit(0); }
  // 줄기 행선지: branches 는 s.branches(없으면 refs 의 이름)다.
  // 여러 리포 줄기(dotagents/360): branches_by[리포]·defaults[리포] 가 있으면 그 리포의 가지·기본 브랜치다.
  const rp = (at.match(/^repos\\/([^/]+\\/[^/?]+)/) ?? [])[1];
  if (/\\/branches\\?/.test(at)) { save(); console.log(JSON.stringify(((s.branches_by ?? {})[rp] ?? s.branches ?? Object.keys(s.refs)).map((name) => ({ name })))); process.exit(0); }
  // 줄기 가지 확인(agent-env/520): branches/<가지> 는 s.gone 에 든 가지면 404, 아니면 있다.
  const bh = at.match(/^repos\\/[^/]+\\/[^/]+\\/branches\\/(.+)$/);
  if (bh) { save(); if ((s.gone ?? []).includes(bh[1])) { process.stderr.write("gh: Branch not found (HTTP 404)\\n"); process.exit(1); } console.log(JSON.stringify({ name: bh[1] })); process.exit(0); }
  const m = at.match(/^repos\\/[^/]+\\/[^/]+(?:\\/git\\/ref\\/heads\\/(.+))?$/);
  if (args.includes("POST")) { s.refs[args.find((x) => x.startsWith("ref=")).slice("ref=refs/heads/".length)] = args.find((x) => x.startsWith("sha=")).slice(4); save(); console.log("{}"); }
  else if (m && m[1] == null) { save(); console.log(JSON.stringify({ default_branch: (s.defaults ?? {})[rp] ?? s.default_branch ?? "main", archived: (s.archived ?? []).includes(rp) })); }
  else if (m && m[1] in s.refs) { save(); console.log(JSON.stringify({ object: { sha: s.refs[m[1]] } })); }
  else { save(); process.stderr.write("gh: Not Found (HTTP 404)\\n"); process.exit(1); }
}
else if (a === "pr" && b === "create") { const ra = process.argv.slice(4), repo = ra[ra.indexOf("--repo") + 1]; s.calls.push(["create", ...ra].join(" ")); if ((s.create_fail ?? []).includes(repo)) { fs.writeFileSync(p, JSON.stringify(s)); process.stderr.write("create failed\\n"); process.exit(1); } s.created = (s.created ?? 98) + 1; fs.writeFileSync(p, JSON.stringify(s)); console.log((s.repo_urls ? "https://github.com/" + repo + "/pull/" : "https://github.com/z/r/pull/") + s.created); }
// 여러 리포 줄기: pr list 는 열린 PR 중 --repo·--head·--base 가 맞는 것(s.prs 의 repo 필드)이다.
// --state merged 면 그 --head 로 머지된 PR(base 무관)의 url·baseRefName·mergedAt 이다(줄기를 q 밖에서 내보냈는지 볼 때).
// --state merged 에 --head 가 없으면 그 --base 로 머지된 PR 의 번호·url·바뀐 파일이다(충돌 되돌림 한도에서 같은 파일을 고친 PR 을 찾을 때).
else if (a === "pr" && b === "list" && process.argv.includes("merged") && !process.argv.includes("--head")) { const ra = process.argv.slice(4), v = (k) => ra[ra.indexOf(k) + 1]; s.calls.push(["list", ...ra].join(" ")); fs.writeFileSync(p, JSON.stringify(s)); console.log(JSON.stringify(Object.values(s.prs).filter((x) => x.state === "MERGED" && x.baseRefName === v("--base") && (!x.repo || x.repo === v("--repo"))).map((x) => ({ number: x.number, url: x.url, files: x.files ?? [] })))); }
else if (a === "pr" && b === "list" && process.argv.includes("merged")) { const ra = process.argv.slice(4), v = (k) => ra[ra.indexOf(k) + 1]; s.calls.push(["list", ...ra].join(" ")); fs.writeFileSync(p, JSON.stringify(s)); console.log(JSON.stringify(Object.values(s.prs).filter((x) => x.repo === v("--repo") && x.headRefName === v("--head") && x.state === "MERGED").map((x) => ({ url: x.url, baseRefName: x.baseRefName, mergedAt: x.mergedAt })))); }
else if (a === "pr" && b === "list") { const ra = process.argv.slice(4), v = (k) => ra[ra.indexOf(k) + 1]; s.calls.push(["list", ...ra].join(" ")); fs.writeFileSync(p, JSON.stringify(s)); console.log(JSON.stringify(Object.values(s.prs).filter((x) => x.repo === v("--repo") && x.headRefName === v("--head") && x.baseRefName === v("--base") && x.state === "OPEN").map((x) => ({ url: x.url })))); }
// 머지 예약: update-branch 는 s.on_update[url] 대로 PR 을 바꾼다(새 head·검사). fail 이 있으면 그 글로 실패한다.
else if (a === "pr" && b === "update-branch") { s.calls.push("update-branch " + url); const u = (s.on_update ?? {})[url] ?? {}; fs.writeFileSync(p, JSON.stringify(s)); if (u.fail) { process.stderr.write(u.fail + "\\n"); process.exit(1); } Object.assign(s.prs[url], u); fs.writeFileSync(p, JSON.stringify(s)); }
else process.exit(2);
`;
function withGh(env, prs) {
  const gh = path.join(path.dirname(env.Q_HOME), "gh");
  fs.writeFileSync(gh, FAKE_GH); fs.chmodSync(gh, 0o755);
  const state = path.join(path.dirname(env.Q_HOME), "gh.json");
  fs.writeFileSync(state, JSON.stringify({ prs, calls: [] }));
  return { Q_GH: gh, Q_FAKE_GH: state, read: () => JSON.parse(fs.readFileSync(state, "utf8")) };
}
const URL35 = "https://github.com/example/sample-project/pull/35";

// 결과 카드를 만들고 PR 상태를 바꾸는 도우미.
function prCard(prs = { [URL35]: { number: 35, url: URL35, isDraft: true, state: "OPEN", title: "t" } }, body = "됐다") {
  const w = setup();
  const g = withGh(w.env, prs);
  w.q(["add", "--queue", "a"], spec("마감일")); w.q(["tick"]);
  w.q(["done"], `${body}\nPR: ${URL35}`, { Q_QUEUE: "a", Q_ITEM: "010" });
  const set = (change) => { const s = g.read(); Object.assign(s.prs[URL35], change); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  const st = (more = []) => JSON.parse(w.q(["pr", "a/010", "--json", ...more], "", g));
  const go = (more = []) => JSON.parse(w.q(["pr", "a/010", "--run", "--json", ...more], "", g));
  return { ...w, g, set, st, go };
}
const OPEN35 = () => ({ [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t" } });

test("pr 은 draft 면 「PR 올리기」, 머지할 수 있으면 「머지」, 막혔으면 까닭, 머지됐으면 「끝으로」다", () => {
  const { set, st } = prCard();
  assert.deepEqual([st().action, st().label], ["ready", "PR 올리기"]);
  set({ isDraft: false });
  assert.deepEqual([st().action, st().label], ["merge", "머지"]);
  set({ mergeStateStatus: "UNSTABLE" });
  assert.equal(st().action, "merge", "필수가 아닌 검사가 실패해도 머지할 수 있다");
  for (const [status, why] of [["BLOCKED", /리뷰나 검사/], ["DIRTY", /충돌/], ["BEHIND", /뒤처졌다/], ["UNKNOWN", /계산 중/]]) {
    set({ mergeStateStatus: status });
    assert.deepEqual([st().action, st().label], ["view", "PR 보기"], status);
    assert.match(st().hint, why, status);
  }
  set({ state: "CLOSED" });
  assert.match(st().hint, /닫혔다/);
  set({ state: "MERGED" });
  assert.deepEqual([st().action, st().label], ["finish", "끝으로"]);
});

test("pr --run: 올리면 나에게 남고, 머지하면 브랜치를 지우고 끝으로 간다", () => {
  const { go, g, items } = prCard();
  assert.equal(go().action, "ready");
  let it = items("a")[0];
  assert.equal(it.state, "inbox", "올려도 머지될 때까지 나에게 남는다");
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 마감일\n\n## 답 · .*\n\nPR 올림: https:\/\/github.com\/example\/sample-project\/pull\/35/);
  assert.equal(it.pr, URL35);
  const out = go();
  assert.deepEqual([out.action, out.method], ["merge", "squash"]);
  const call = g.read().calls.at(-1);
  assert.match(call, new RegExp(`^merge ${URL35} --squash --delete-branch @`));
  assert.ok(!call.includes(process.cwd()), "gh 는 리포 밖에서 부른다. 로컬 브랜치를 건드리지 않는다");
  it = items("a")[0];
  assert.equal(it.state, "done");
  assert.match(fs.readFileSync(it.file, "utf8"), /## 답 · .*\n\n머지함 \(squash\): https:\/\/github.com\/example\/sample-project\/pull\/35/);
});

test("pr --run 머지는 리포가 허용하는 방식을 쓴다. 이미 머지됐으면 끝으로만 보낸다", () => {
  const { go, g } = prCard({ [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t" } });
  const s = g.read(); s.repo = { squashMergeAllowed: false, mergeCommitAllowed: true, rebaseMergeAllowed: true }; fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s));
  assert.equal(go().method, "merge");
  assert.match(g.read().calls.at(-1), / --merge --delete-branch/);
  const w2 = prCard({ [URL35]: { number: 35, url: URL35, isDraft: false, state: "MERGED", title: "t" } });
  assert.equal(w2.go().action, "finish");
  assert.deepEqual(w2.g.read().calls, [], "머지된 PR 에는 gh 로 아무것도 하지 않는다");
  assert.equal(w2.items("a")[0].state, "done");
});

// ---------- 머지 방식: 결과의 「머지:」 줄과 --method ----------
test("pr --run: 결과에 「머지: merge」 줄이 있으면 merge commit 으로 머지한다", () => {
  const { go, g, items } = prCard(OPEN35(), "test 에만 있던 커밋을 main 에 넣는다\n머지: merge");
  const out = go();
  assert.deepEqual([out.action, out.method, out.method_from], ["merge", "merge", "result"]);
  const merges = g.read().calls.filter((c) => c.startsWith("merge "));
  assert.equal(merges.length, 1);
  assert.match(merges[0], new RegExp(`^merge ${URL35} --merge --delete-branch @`));
  const it = items("a")[0];
  assert.equal(it.state, "done");
  assert.match(fs.readFileSync(it.file, "utf8"), /## 답 · .*\n\n머지함 \(merge\): https:\/\/github.com\/example\/sample-project\/pull\/35/);
});

test("pr --run: 「머지:」 줄은 「· 까닭」을 붙여도 되고, 목록 꼴·squash 도 읽는다", () => {
  for (const [line, method] of [["머지: merge · main→test 동기화가 멈추지 않게", "merge"], ["- 머지: squash", "squash"], ["머지:  merge  ", "merge"]]) {
    const { go, g } = prCard(OPEN35(), `됐다\n${line}`);
    const s = g.read(); s.repo = { squashMergeAllowed: false, mergeCommitAllowed: true, rebaseMergeAllowed: true }; fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s));
    assert.deepEqual([go().method, g.read().calls.at(-1).split(" ")[2]], [method, `--${method}`], line);
  }
});

test("pr --run: 「머지:」 줄이 없으면 지금처럼 리포가 허용하는 방식(스쿼시 먼저)이다", () => {
  const { go, g, st } = prCard(OPEN35(), "됐다\n완료 조건:\n- [x] 결과에 `머지: merge` 가 있으면 · 시험\n```\n머지: merge\n~~~\n머지: merge\n```\n~~~md\n머지: merge\n```\n머지: merge\n~~~");
  assert.deepEqual([st().method, st().method_from], ["squash", "default"], "완료 조건 줄과 코드 블록 안의 「머지:」 는 읽지 않는다");
  const out = go();
  assert.deepEqual([out.method, out.method_from], ["squash", "default"]);
  assert.match(g.read().calls.at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch @`));
});

test("pr --run --method 가 결과의 「머지:」 줄을 이긴다", () => {
  const a = prCard(OPEN35(), "됐다\n머지: merge");
  const out = a.go(["--method", "squash"]);
  assert.deepEqual([out.method, out.method_from], ["squash", "flag"]);
  assert.match(a.g.read().calls.at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch @`));
  const b = prCard(OPEN35());
  assert.deepEqual([b.go(["--method", "merge"]).method_from, b.g.read().calls.at(-1).split(" ")[2]], ["flag", "--merge"]);
});

test("pr --run: 「머지:」 줄이나 --method 값이 merge·squash 가 아니면 머지하지 않고 0 이 아닌 코드로 끝난다", () => {
  const runFails = (w, more, why) => {
    for (const json of [false, true]) {
      let err;
      try { w.q(["pr", "a/010", "--run", ...(json ? ["--json"] : []), ...more], "", w.g); } catch (e) { err = e; }
      assert.ok(err, `머지 명령이 실패해야 한다: ${more.join(" ")}`);
      assert.notEqual(err.status, 0);
      assert.match(json ? JSON.parse(err.stdout).error : err.stderr, why);
    }
    assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("merge ")), [], "머지하지 않는다");
    assert.equal(w.items("a")[0].state, "inbox", "카드는 나에게에 남는다");
  };
  runFails(prCard(OPEN35(), "됐다\n머지: rebase"), [], /머지: .*rebase.*merge·squash/);
  runFails(prCard(OPEN35(), "됐다\n머지: merge commit"), [], /merge commit.*merge·squash/);
  runFails(prCard(OPEN35(), "됐다\n머지: merge\n머지: squash"), [], /「머지:」 줄이 둘/);
  runFails(prCard(OPEN35()), ["--method", "rebase"], /--method.*rebase.*merge·squash/);
  runFails(prCard(OPEN35(), "됐다\n머지: merge"), ["--method"], /--method.*merge·squash/);
  // 플래그가 이기면 틀린 결과 줄은 쓰지 않는다.
  const w = prCard(OPEN35(), "됐다\n머지: rebase");
  assert.equal(w.go(["--method", "merge"]).method, "merge");
  // draft 여도 PR 올리기부터 멈춘다. 머지 전에 고치게 한다.
  const d = prCard(undefined, "됐다\n머지: rebase");
  runFails(d, [], /머지: rebase.*아무것도 하지 않았다/);
  assert.deepEqual(d.g.read().calls, [], "draft 를 올리지 않는다");
});

test("pr(run 없이)과 --json 은 쓸 머지 방식과 출처를 보인다", () => {
  const { st, q, g, set } = prCard(OPEN35(), "됐다\n머지: merge");
  assert.deepEqual([st().action, st().method, st().method_from], ["merge", "merge", "result"]);
  assert.deepEqual([st(["--method", "squash"]).method, st(["--method", "squash"]).method_from], ["squash", "flag"]);
  assert.match(q(["pr", "a/010"], "", g), /^머지 · .*\n머지 방식: merge · 결과의 「머지:」 줄\n/);
  assert.match(q(["pr", "a/010", "--method", "squash"], "", g), /\n머지 방식: squash · --method 플래그\n/);
  set({ isDraft: true });
  assert.deepEqual([st().action, st().method, st().method_from], ["ready", "merge", "result"], "draft 여도 머지할 때 쓸 방식을 보인다");
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("merge ")), [], "보기만 한다");
  const d = prCard(OPEN35());
  assert.deepEqual([d.st().method, d.st().method_from], ["squash", "default"]);
  assert.match(d.q(["pr", "a/010"], "", d.g), /\n머지 방식: squash · 기본\(리포가 허용하는 방식, 스쿼시 먼저\)\n/);
  // 틀린 줄은 보기에서 까닭을 보이고, 0 으로 끝난다. 머지(--run)만 막는다.
  const bad = prCard(OPEN35(), "됐다\n머지: rebase");
  const s = bad.st();
  assert.deepEqual([s.method, s.method_from], [null, "result"]);
  assert.match(s.method_error, /rebase.*merge·squash/);
  assert.match(bad.q(["pr", "a/010"], "", bad.g), /\n머지 방식: 못 정함 · .*rebase/);
  assert.throws(() => bad.q(["pr", "a/010", "--method", "rebase"], "", bad.g), /--method.*merge·squash/, "틀린 플래그는 보기에서도 실패한다");
});

test("PR 도 워크트리도 없으면 pr 은 할 일이 없다고 한다", () => {
  const { q, env } = setup();
  const g = withGh(env, {});
  q(["add", "--queue", "a"], spec("PR 없음")); q(["tick"]);
  q(["done"], "됐다. PR 없음", { Q_QUEUE: "a", Q_ITEM: "010" });
  const st = JSON.parse(q(["pr", "a/010", "--json"], "", g));
  assert.equal(st.action, "none");
});

// ---------- 결정 기록 ----------
// 임시 context: ctx 실행 파일과 yaml 모듈만 실제 context 에서 읽어 온다. 쓰는 곳은 임시 폴더뿐이다.
const CTX_SRC = process.env.Q_TEST_CONTEXT_SRC || path.join(REAL_HOME, "context");
const NO_CTX = fs.existsSync(path.join(CTX_SRC, "bin", "ctx")) && fs.existsSync(path.join(CTX_SRC, "node_modules", "yaml")) ? false : `${CTX_SRC} 에 ctx 가 없다`;
function withContext(env) {
  const root = env.Q_CONTEXT;
  assert.ok(root.startsWith(os.tmpdir()) || root.startsWith(fs.realpathSync(os.tmpdir())), "시험 context 는 임시 폴더다");
  for (const d of ["bin", "projects", "decisions", "sessions", "machines"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.copyFileSync(path.join(CTX_SRC, "bin", "ctx"), path.join(root, "bin", "ctx"));
  fs.symlinkSync(path.join(CTX_SRC, "node_modules"), path.join(root, "node_modules"));
  // 시험은 임시 HOME 에서 돈다. ctx 의 「~」는 /Users·/home 아래만 맞으니 임시 HOME 을 그대로 적는다.
  fs.writeFileSync(path.join(root, "mappings.yaml"), `- match: ${os.homedir()}/myrepo*\n  project: myrepo\n- match: ${os.homedir()}/dotagents\n  project: dotagents\n`);
  for (const p of ["myrepo", "dotagents"]) fs.writeFileSync(path.join(root, "projects", `${p}.md`), `---\ntype: project\nid: ${p}\nstatus: active\nupdated: 2026-11-19T12:08:00+09:00\n---\n# ${p}\n`);
  const dec = () => fs.readdirSync(path.join(root, "decisions")).filter((f) => f.endsWith(".md")).sort();
  const read = (f) => fs.readFileSync(path.join(root, "decisions", f), "utf8");
  const check = () => execFileSync("node", [path.join(root, "bin", "ctx"), "check"], { encoding: "utf8" });
  return { root, dec, read, check };
}
const today = () => { const t = new Date(), p = (n) => String(n).padStart(2, "0"); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`; };
const decisionResult = (...lines) => ["됐다", "볼 것 없음", "못 한 것 없음", ...lines.map((l) => `결정: ${l}`), "완료 조건:", "- [x] 된다 · 시험 통과"].join("\n");

test("결과에 결정 줄이 둘인 카드를 q ok 하면 결정 파일 둘이 생기고 ctx check 가 통과한다", { skip: NO_CTX }, () => {
  const { q, env, items } = setup();
  env.Q_OWNER = "demo-user";
  const c = withContext(env);
  q(["add", "--queue", "myrepo"], spec("시험 계정"));
  q(["done"], decisionResult("옛 문장"), { Q_QUEUE: "myrepo", Q_ITEM: "010" });
  // 주인이 답하기로 고치게 하면 일꾼이 결과를 다시 낸다. 마지막 결과의 결정만 남는다.
  q(["done"], decisionResult("시험 계정은 팀 공용 하나를 쓴다", "비밀번호는 1Password 에만 둔다"), { Q_QUEUE: "myrepo", Q_ITEM: "010" });
  const before = Math.floor(Date.now() / 1000) * 1000;
  const out = q(["ok", "myrepo/010"]);
  const after = Date.now();
  assert.match(out, /결정 2개/);
  assert.equal(items("myrepo")[0].state, "done");
  const base = `${today()}-myrepo-010`;
  assert.deepEqual(c.dec(), [`${base}-2.md`, `${base}.md`]);
  // 확인 시각은 SCHEMA 시각 꼴(초, 시간대)이다. 같은 분에 확인한 카드끼리도 순서가 갈린다.
  const at = (c.read(`${base}.md`).match(/^confirmed_at: (.+)$/m) ?? [])[1];
  assert.match(at ?? "", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  assert.ok(at.startsWith(`${today()}T`), "날짜와 같은 날이다");
  assert.ok(Date.parse(at) >= before && Date.parse(at) <= after, `${at} 는 q ok 를 부른 시각이다`);
  assert.equal(c.read(`${base}.md`), [
    "---", "type: decision", `id: ${base}`, "project: myrepo", `date: ${today()}`, "status: accepted", "confirmed_by: demo-user", `confirmed_at: ${at}`, "source: myrepo/010", "---",
    "# 시험 계정은 팀 공용 하나를 쓴다", "", "카드: myrepo/010 시험 계정", "",
  ].join("\n"));
  assert.match(c.read(`${base}-2.md`), new RegExp(`^confirmed_at: ${at.replace(/[+]/g, "\\+")}$`, "m"), "한 카드의 결정은 같은 시각이다");
  assert.match(c.read(`${base}-2.md`), new RegExp(`^id: ${base}-2$[\\s\\S]*^# 비밀번호는 1Password 에만 둔다$`, "m"));
  assert.doesNotMatch(c.read(`${base}.md`) + c.read(`${base}-2.md`), /옛 문장/);
  assert.match(c.check(), /^ok: 엔티티 4개/);
});

test("결정 줄이 없는 카드를 q ok 하면 결정 파일을 만들지 않는다", { skip: NO_CTX }, () => {
  const { q, env, items } = setup();
  const c = withContext(env);
  q(["add", "--queue", "myrepo"], spec("결정 없음"));
  q(["done"], decisionResult(), { Q_QUEUE: "myrepo", Q_ITEM: "010" });
  const out = q(["ok", "myrepo/010"]);
  assert.equal(out, "myrepo/010 끝: 결정 없음\n", "결정도 경고도 출력하지 않는다");
  assert.equal(items("myrepo")[0].state, "done");
  assert.deepEqual(c.dec(), []);
});

test("질문을 끝으로 보낸 카드는 그 앞 결과의 결정을 남기지 않는다. 코드 블록 안의 결정 줄도 아니다", { skip: NO_CTX }, () => {
  const { q, env } = setup();
  const c = withContext(env);
  q(["add", "--queue", "myrepo"], spec("그만둠"));
  q(["add", "--queue", "myrepo"], spec("보기"));
  q(["done"], decisionResult("앞 결과의 결정"), { Q_QUEUE: "myrepo", Q_ITEM: "010" });
  q(["ask"], "### 진행\n계속할까?\n- A: 한다 · 간다\n- B: 그만둔다 · 끝 (끝)", { Q_QUEUE: "myrepo", Q_ITEM: "010" });
  q(["ok", "myrepo/010", "- 진행: B · 그만둔다"]);
  q(["done"], "됐다\n```\n결정: <한 줄>\n```\n결정: 진짜 결정", { Q_QUEUE: "myrepo", Q_ITEM: "020" });
  q(["ok", "myrepo/020"]);
  assert.deepEqual(c.dec(), [`${today()}-myrepo-020.md`]);
  assert.match(c.read(c.dec()[0]), /^# 진짜 결정$/m);
});

test("q pr --run 으로 끝난 카드도 결정 파일을 만든다. 머지해도, 이미 머지돼 끝으로만 보내도 같다", { skip: NO_CTX }, () => {
  for (const state of ["OPEN", "MERGED"]) {
    const w = setup();
    const c = withContext(w.env);
    const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state, title: "t" } });
    w.q(["add", "--queue", "dotagents"], spec("머지로 끝"));
    w.q(["done"], `${decisionResult("q ok 가 결정을 남긴다")}\nPR: ${URL35}`, { Q_QUEUE: "dotagents", Q_ITEM: "010" });
    const out = JSON.parse(w.q(["pr", "dotagents/010", "--run", "--json"], "", g));
    assert.equal(out.action, state === "OPEN" ? "merge" : "finish");
    assert.deepEqual(out.decisions.made, [`${today()}-dotagents-010`], state);
    assert.equal(w.items("dotagents")[0].state, "done");
    assert.deepEqual(c.dec(), [`${today()}-dotagents-010.md`], state);
    assert.match(c.read(c.dec()[0]), /^project: dotagents$[\s\S]*^confirmed_at: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$[\s\S]*^# q ok 가 결정을 남긴다$/m);
    assert.match(c.check(), /^ok:/);
  }
  // 글 출력에도 만든 파일 수가 보인다.
  const w = setup();
  withContext(w.env);
  const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t" } });
  w.q(["add", "--queue", "dotagents"], spec("글 출력"));
  w.q(["done"], `${decisionResult("하나", "둘")}\nPR: ${URL35}`, { Q_QUEUE: "dotagents", Q_ITEM: "010" });
  assert.match(w.q(["pr", "dotagents/010", "--run"], "", g), /머지함[\s\S]*결정 2개/);
});

test("큐 이름으로 프로젝트를 못 정하면 결정 파일 없이 경고만 내고 카드는 끝으로 간다", { skip: NO_CTX }, () => {
  const { q, env, items } = setup();
  const c = withContext(env);
  q(["add", "--queue", "nowhere-q"], spec("어디에도"));
  q(["done"], decisionResult("남지 않는다", "이것도"), { Q_QUEUE: "nowhere-q", Q_ITEM: "010" });
  const out = q(["ok", "nowhere-q/010"]);
  const warn = out.split("\n").filter((l) => /경고/.test(l));
  assert.equal(warn.length, 1, out);
  assert.equal(warn[0], "경고: 결정 2개를 남기지 않았다. 큐 nowhere-q 의 프로젝트를 정하지 못했다: ~/nowhere-q 가 mappings.yaml 에 없다", "남기지 못한 사실이 앞이다");
  assert.equal(items("nowhere-q")[0].state, "done");
  assert.deepEqual(c.dec(), []);
  // context 가 없는 기기도 같다.
  const w = setup();
  w.q(["add", "--queue", "myrepo"], spec("context 없음"));
  w.q(["done"], decisionResult("남지 않는다"), { Q_QUEUE: "myrepo", Q_ITEM: "010" });
  assert.match(w.q(["ok", "myrepo/010"]), /경고: .*결정 1개를 남기지 않았다/);
  assert.equal(w.items("myrepo")[0].state, "done");
  assert.equal(fs.existsSync(w.env.Q_CONTEXT), false);
});


test("note 는 나에게 카드에 의견과 추천을 단다. 추천은 끝내지 않는 선택지만 받는다", () => {
  const { q, items } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  q(["note", "a/010", "--pick", "진행=A"], "완료 조건이 분명하다. 진행을 추천한다.");
  const note = items("a")[0].note;
  assert.equal(note.text, "완료 조건이 분명하다. 진행을 추천한다.");
  assert.deepEqual(note.picks, { "진행": "A" });
  assert.equal(typeof note.at, "number");
  assert.throws(() => q(["note", "a/010", "--pick", "진행=B"], "끝내자"), /끝내는 선택지/);
  assert.throws(() => q(["note", "a/010", "--pick", "없음=A"], "x"), /그런 질문이 없다/);
  assert.throws(() => q(["note", "a/010", "--pick", "진행=Z"], "x"), /그런 선택지가 없다/);
  assert.throws(() => q(["note", "a/010"], ""), /의견/);
  q(["note", "a/010"], "다시 본다");
  assert.deepEqual(items("a")[0].note.picks, {}, "새 의견이 앞 의견을 바꾼다");
  q(["add", "--queue", "a"], spec("할 일"));
  assert.throws(() => q(["note", "a/020"], "x"), /찾지 못했다/);
});

test("카드가 나에게를 떠나면 의견을 지운다", () => {
  const { q, items } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  q(["note", "a/010", "--pick", "진행=A"], "진행");
  q(["ok", "a/010"]);
  const it = items("a")[0];
  assert.deepEqual([it.state, it.note], ["done", null]);
});

test("검토 실행과 봇은 답하거나 끝내거나 PR 을 올리거나 카드를 만들지 못한다. 의견은 된다", () => {
  const { q, items } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  for (const who of [{ Q_ROLE: "review" }, { BOT_ID: "qb" }]) {
    for (const args of [["answer", "a/010", "A"], ["ok", "a/010"], ["pr", "a/010", "--run"], ["done", "a/010"], ["ask", "a/010"]]) {
      assert.throws(() => q(args, "x", who), /않는다/, `${JSON.stringify(who)} ${args.join(" ")}`);
    }
    q(["note", "a/010"], "의견", who);
  }
  for (const args of [["add", "--queue", "a"], ["propose", "--queue", "a", "--title", "또"]]) {
    assert.throws(() => q(args, spec("검토가 넣은 일"), { Q_ROLE: "review" }), /검토는/, args.join(" "));
  }
  assert.deepEqual(items("a").map((i) => [i.id, i.state]), [["010", "inbox"]]);
});

test("tick 은 새로 나에게 온 카드마다 검토를 한 번 띄우고, 다시 오면 또 띄운다", () => {
  const w = setup();
  const { q, fake, finish, items } = w;
  w.env.Q_REVIEW = "1";
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  const out = JSON.parse(q(["tick", "--json"]));
  assert.deepEqual(out[0].reviewing, ["010"]);
  assert.equal(out[0].idle, true, "검토는 일꾼 자리를 쓰지 않는다");
  q(["tick"]);
  const reviews = () => fake().runs.filter((r) => role(r) === "review");
  assert.equal(reviews().length, 1, "한 번만 띄운다");
  const r = reviews()[0];
  assert.deepEqual(r.labels, ["q.queue=a", "q.item=010", "q.role=review"]);
  assert.deepEqual(r.opts.slice(r.opts.indexOf("--session"), r.opts.indexOf("--session") + 2), ["--session", "q-workers"], "검토 봇도 q-workers 세션에 뜬다");
  const a = r.argv.join(" ");
  assert.match(a, /env -u BOT_ID Q_ROLE=review /);
  assert.ok(!a.includes("Q_ITEM="), "검토는 일꾼 번호를 갖지 않는다");
  assert.match(a, / pi -p --session-id q-a-010-review --append-system-prompt \S+\/reviewer\.md /);
  assert.match(r.argv.at(-1), /a\/010 .*010-제안\.md.*q note a\/010/);
  assert.equal(typeof items("a")[0].review, "number");
  // 답해도 나에게에 남고 검토는 다시 띄우지 않는다. 답하는 실행이 새 결과를 내면 또 띄운다.
  q(["answer", "a/010", "진행"]);
  assert.equal(typeof items("a")[0].review, "number");
  const worker = fake().runs.at(-1);
  assert.equal(role(worker), "talk");
  q(["done"], "결과\nhttps://github.com/z/web/pull/1", { Q_QUEUE: "a", Q_ITEM: "010" });
  assert.equal(items("a")[0].review, null);
  finish(worker.t);
  q(["tick"]);
  assert.equal(reviews().length, 2);
  assert.match(reviews()[1].argv.at(-1), /결과/);
});

test("Q_REVIEW=0 이면 검토를 띄우지 않는다. ls 는 기기 집과 queue 스킬 경로를 낸다", () => {
  const { q, env, snap } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  q(["tick"]);
  assert.equal(fs.existsSync(env.Q_FAKE_STATE), false, "term 을 부르지 않는다");
  const s = snap();
  assert.equal(s.home, os.homedir());
  assert.ok(s.skill.endsWith("skills/queue/SKILL.md") && fs.existsSync(s.skill));
  assert.equal("bot" in s, false);
});

test("ls 는 일꾼 세션의 마지막 plan_graph 계획을 하는 중과 나에게 카드에 싣는다", () => {
  const { env, q, fake, finish, items } = setup();
  const root = path.join(env.PI_CODING_AGENT_DIR, "sessions");
  q(["add", "--queue", "a"], spec("계획 있는 일"));
  q(["add", "--queue", "a"], spec("계획 없는 일"));
  q(["tick"]);
  const t = fake().runs[0].t;
  const first = { v: 1, title: "마감일", nodes: [{ id: "N1", name: "테스트", deps: [], st: "WORKING" }] };
  const plan = { v: 1, title: "마감일", nodes: [{ id: "N1", name: "테스트", deps: [], st: "PASS", ev: "3/3" }, { id: "N2", name: "PR", deps: ["N1"], st: "WORKING" }] };
  planSession(root, "q-a-010", [first, plan]);
  let it = items("a").find((i) => i.id === "010");
  assert.equal(it.running, true);
  assert.deepEqual(it.plan, plan);
  assert.equal(items("a").find((i) => i.id === "020").plan, null, "아직 일꾼이 없다");
  q(["done"], "됐다", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(t);
  it = items("a").find((i) => i.id === "010");
  assert.equal(it.state, "inbox");
  assert.deepEqual(it.plan, plan, "일꾼이 끝나도 남는다");
  planSession(root, "q-a-010", [plan, null]);
  assert.equal(items("a").find((i) => i.id === "010").plan, null, "지운 계획은 없다");
});

// 일꾼 워크트리가 있는 결과 카드. 원래 리포 main 과 Q_WORKTREES 아래 워크트리 하나, 브랜치 하나.
// place: Q_WORKTREES 를 안 주고 HOME 아래 새 자리(~/worktrees)·옛 자리·자리 밖에 둔다.
function wtCard({ dirty = false, unpushed = false, outside = false, place = null } = {}) {
  const w = setup();
  const g0 = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const repo = path.join(w.dir, "repo");
  fs.mkdirSync(repo);
  g0(["init", "-q", "-b", "main"], repo);
  g0(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "init"], repo);
  const home = path.join(w.dir, "home");
  const root = place ? { new: path.join(home, "worktrees"), old: path.join(home, ".herdr", "worktrees"), outside: path.join(home, "elsewhere") }[place] : path.join(w.dir, "worktrees");
  const wt = outside ? path.join(w.dir, "elsewhere", "fix") : path.join(root, "repo", "fix");
  g0(["worktree", "add", "-q", "-b", "fix", wt], repo);
  g0(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "fix"], wt);
  const head = g0(["rev-parse", "HEAD"], wt);
  if (unpushed) g0(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "more"], wt);
  if (dirty) fs.writeFileSync(path.join(wt, "x.txt"), "x");
  const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: head } });
  if (place) { fs.mkdirSync(home, { recursive: true }); Object.assign(w.env, { HOME: home }); delete w.env.Q_WORKTREES; }
  else Object.assign(w.env, { Q_WORKTREES: root });
  w.q(["add", "--queue", "a"], spec("마감일")); w.q(["tick"]);
  w.q(["done"], `됐다\nPR: ${URL35}\n워크트리: ${wt}`, { Q_QUEUE: "a", Q_ITEM: "010" });
  const go = () => JSON.parse(w.q(["pr", "a/010", "--run", "--json"], "", g));
  const branches = () => g0(["branch", "--list", "fix"], repo);
  return { ...w, g, wt, go, branches };
}

test("머지하면 일꾼 워크트리와 로컬 브랜치를 지운다", () => {
  const { go, wt, branches, items } = wtCard();
  const out = go();
  assert.equal(out.worktree, "지움");
  assert.equal(fs.existsSync(wt), false);
  assert.equal(branches(), "");
  assert.match(fs.readFileSync(items("a")[0].file, "utf8"), /머지함 \(squash\): \S+\n워크트리 지움/);
});

test("고친 파일, 안 올린 커밋, 약속된 자리 밖이면 워크트리를 남기고 까닭을 적는다", () => {
  for (const [opt, why] of [[{ dirty: true }, /고친 파일/], [{ unpushed: true }, /PR 에 없는 커밋/], [{ outside: true }, /워크트리 자리 밖/]]) {
    const { go, wt, branches, items } = wtCard(opt);
    const out = go();
    assert.equal(out.action, "merge");
    assert.match(out.worktree, why, JSON.stringify(opt));
    assert.equal(fs.existsSync(wt), true);
    assert.equal(branches().replace(/^[*+ ]+/, ""), "fix");
    assert.match(fs.readFileSync(items("a")[0].file, "utf8"), /워크트리 남김: /);
  }
});

test("Q_WORKTREES 가 없으면 새 자리 ~/worktrees 와 옛 자리의 워크트리를 지우고, 자리 밖은 남긴다", () => {
  for (const [place, want] of [["new", "지움"], ["old", "지움"], ["outside", /워크트리 자리 밖/]]) {
    const { go, wt, branches } = wtCard({ place });
    const out = go();
    assert.equal(out.action, "merge");
    if (want === "지움") {
      assert.equal(out.worktree, "지움", place);
      assert.equal(fs.existsSync(wt), false, place);
      assert.equal(branches(), "", place);
    } else {
      assert.match(out.worktree, want, place);
      assert.equal(fs.existsSync(wt), true, place);
    }
  }
});

test("pr 은 브랜치, 커밋 수, 늘고 준 줄, 바뀐 파일을 함께 낸다", () => {
  const { st } = prCard({ [URL35]: { number: 35, url: URL35, isDraft: true, state: "OPEN", title: "t", headRefName: "due-date", baseRefName: "main", additions: 28, deletions: 1, commits: [{}],
    files: [{ path: "src/todo.js", additions: 8, deletions: 0 }, { path: "test/todo.test.js", additions: 20, deletions: 1 }] } });
  const pr = st().pr;
  assert.deepEqual([pr.head_branch, pr.base, pr.commits, pr.additions, pr.deletions], ["due-date", "main", 1, 28, 1]);
  assert.deepEqual(pr.files, [{ path: "src/todo.js", add: 8, del: 0 }, { path: "test/todo.test.js", add: 20, del: 1 }]);
});

test("ls 는 일꾼이 돈 카드에 세션 id 를 싣는다. 아직 안 돈 카드는 null", () => {
  const { q, items } = setup();
  q(["add", "--queue", "a"], spec("돈 일")); q(["add", "--queue", "a"], specAfter("안 돈 일", "010"));
  q(["tick"]);
  assert.equal(items("a").find((i) => i.id === "010").session, "q-a-010");
  assert.equal(items("a").find((i) => i.id === "020").session, null);
});

// ---------- brief · check ----------
// 가짜 term 기기들: machines 는 Q_FAKE_MACHINES 의 기기를, exec --on <기기> 는 그 기기의 큐 집으로 q 를 부른다.
// 집이 null 인 기기는 응답하지 않는다.
const FAKE_TERM_MACHINES = `#!/usr/bin/env node
const { execFileSync } = require("child_process");
const ms = JSON.parse(process.env.Q_FAKE_MACHINES || "[]");
const [cmd, sub, ...a] = process.argv.slice(2);
if (cmd === "machines") { console.log(JSON.stringify({ machines: ms.map((m) => ({ name: m.name, state: m.state ?? "connected" })) })); process.exit(0); }
if (cmd === "exec" && sub === "--on") {
  const m = ms.find((x) => x.name === a[0]);
  if (!m || !m.home) { process.stderr.write("connection refused\\n"); process.exit(255); }
  const out = execFileSync("node", [process.env.Q_FAKE_Q, "ls", "--json"], { env: { ...process.env, Q_HOME: m.home, Q_TERM: "/nonexistent/term" }, encoding: "utf8" });
  process.stdout.write(out); process.exit(0);
}
if (cmd === "ls") {
  if (process.env.Q_FAKE_LS_FAIL) { process.stderr.write(process.env.Q_FAKE_LS_FAIL + "\\n"); process.exit(1); }
  console.log(JSON.stringify({ machines: [], terminals: JSON.parse(process.env.Q_FAKE_TERMINALS || "[]") })); process.exit(0);
}
process.exit(1);
`;
const KST = (ms) => { const d = new Date(Date.now() + ms + 9 * 3600e3); return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} KST`; };
const H = 3600e3;
const OK_BODY = "됐다\n완료 조건:\n- [x] 된다 · 시험 3개 통과";
// 카드 파일을 바로 쓴다. top 이 null 이면 블록 없는 할 일이다.
function card(home, q, state, id, { title = `카드 ${id}`, top = "결과", body = OK_BODY, at = "2026-11-26 10:00", due = null, repo = `z/${q}` } = {}) {
  for (const s of ["todo", "inbox", "done", ".run"]) fs.mkdirSync(path.join(home, q, s), { recursive: true });
  const head = top ? `## ${top} · ${at}\n\n${body}\n\n` : "";
  const file = path.join(home, q, state, `${id}-c.md`);
  fs.writeFileSync(file, `# ${title}\n\n${head}리포: ${repo}\n\n## 완료 조건\n- [ ] 된다\n${due ? `\n## 마감\n${due}\n` : ""}`);
  return file;
}
function briefSetup(machines = []) {
  const w = setup();
  const fakeTerm = path.join(w.dir, "term-machines");
  fs.writeFileSync(fakeTerm, FAKE_TERM_MACHINES); fs.chmodSync(fakeTerm, 0o755);
  const ms = machines.map((m) => ({ ...m, home: m.home === null ? null : path.join(w.dir, `home-${m.name}`) }));
  Object.assign(w.env, { Q_TERM: fakeTerm, Q_FAKE_Q: Q, Q_FAKE_MACHINES: JSON.stringify(ms) });
  const home = (name) => (name ? ms.find((m) => m.name === name).home : w.env.Q_HOME);
  const brief = (args = [], extra = {}) => JSON.parse(w.q(["brief", "--json", ...args], "", extra));
  const slotOf = (b, ref) => b.cards.find((c) => `${c.queue}/${c.id}` === ref || (c.ids ?? []).includes(ref));
  return { ...w, home, brief, slotOf };
}

test("brief 는 이 기기와 connected 기기의 카드를 모아 지금 볼 것 3개와 나머지 수를 보인다", () => {
  const { q, home, brief } = briefSetup([{ name: "far" }, { name: "off", state: "disconnected" }]);
  card(home(), "a", "inbox", "010", { top: "질문", body: "### 고르기\n어느 쪽?\n- A: 하나\n- B: 둘" });
  card(home(), "a", "inbox", "020", { body: `${OK_BODY}\nPR: https://github.com/z/a/pull/1` });
  card(home("far"), "b", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나\n- B: 둘", at: "2026-11-26 11:00" });
  card(home("far"), "b", "inbox", "020", { body: OK_BODY });
  card(home("far"), "b", "todo", "030", { top: null });
  const b = brief();
  assert.deepEqual(b.machines.read.sort(), [os.hostname().replace(/\.local$/, ""), "far"].sort());
  assert.deepEqual(b.machines.failed, [], "connected 가 아닌 기기는 부르지 않는다");
  assert.deepEqual(b.top.map((c) => [c.slot, `${c.queue}/${c.id}`]), [[1, "a/010"], [1, "b/010"], [5, "a/020"]]);
  assert.equal(b.top[1].machine, "far");
  assert.equal(b.rest, 2, "자리 7 하나와 자리 없는 할 일 하나");
  const text = q(["brief"]);
  assert.match(text, /지금 볼 것/);
  assert.match(text, /a\/010/);
  assert.match(text, /나머지 2개/);
});

test("brief: 한 기기가 응답하지 않아도 나머지로 만들고 끝에 못 읽은 기기와 까닭을 적는다. 종료 코드 0", () => {
  const { q, env, home, brief } = briefSetup([{ name: "far" }, { name: "dead", home: null }]);
  card(home("far"), "b", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  const b = brief();
  assert.deepEqual(b.machines.failed.map((f) => f.machine), ["dead"]);
  assert.match(b.machines.failed[0].why, /connection refused/);
  assert.equal(b.top[0].queue, "b");
  const r = spawnSync("node", [Q, "brief"], { env, encoding: "utf8" });
  assert.equal(r.status, 0);
  const lines = r.stdout.trim().split("\n");
  assert.match(lines.at(-1), /못 읽은 기기: dead \(connection refused\)/);
});

test("brief --json 은 카드마다 자리 번호와 까닭 낱말을 낸다", () => {
  const { home, brief } = briefSetup();
  card(home(), "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  card(home(), "a", "inbox", "020");
  const b = brief();
  for (const c of b.cards) { assert.equal(typeof c.slot, "number"); assert.equal(typeof c.reason, "string"); }
  assert.deepEqual(b.cards.map((c) => [c.slot, c.reason]), [[1, "질문"], [7, "나에게"]]);
});

test("brief --focus 는 같은 자리 안에서 그 리포들을 먼저 놓는다", () => {
  const { home, brief } = briefSetup();
  card(home(), "old", "inbox", "010", { at: "2026-11-20 10:00" });
  card(home(), "dotagents", "inbox", "010", { at: "2026-11-25 10:00", repo: "example-org/samples" });
  card(home(), "cs", "inbox", "010", { at: "2026-11-26 10:00", repo: "z/myrepo" });
  assert.deepEqual(brief().cards.map((c) => c.queue), ["old", "dotagents", "cs"]);
  assert.deepEqual(brief(["--focus", "dotagents,myrepo"]).cards.map((c) => c.queue), ["dotagents", "cs", "old"]);
});

test("brief 자리 1: 질문 카드는 마감이 지나도 자리 1이다", () => {
  const { home, brief, slotOf } = briefSetup();
  card(home(), "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나", due: KST(-5 * H) });
  assert.deepEqual([slotOf(brief(), "a/010").slot, slotOf(brief(), "a/010").reason], [1, "질문"]);
});

test("brief 자리 3: 나에게 카드는 마감이 지났거나 48시간 안, 할 일 카드는 마감이 지났을 때만이다. 지난 것이 먼저다", () => {
  const { home, brief } = briefSetup();
  card(home(), "a", "inbox", "010", { due: KST(10 * H) });
  card(home(), "a", "inbox", "020", { due: KST(-2 * H), body: `${OK_BODY}\nPR: https://github.com/z/a/pull/2` });
  card(home(), "a", "todo", "030", { top: null, due: KST(-1 * H) });
  card(home(), "a", "todo", "040", { top: null, due: KST(10 * H) });
  const b = brief();
  assert.deepEqual(b.cards.map((c) => [c.id, c.slot, c.reason]), [["020", 3, "마감 지남"], ["030", 3, "마감 지남"], ["010", 3, "마감 임박"]]);
  assert.equal(b.waiting, 1, "마감 임박 할 일은 나머지 수에만 센다");
});

test("brief 48시간 경계: 나에게는 47시간 남으면 자리 3, 49시간이면 제 자리다. 할 일은 47시간 남아도 나머지 수에만 센다", () => {
  const { home, brief } = briefSetup();
  card(home(), "a", "todo", "010", { top: null, due: KST(47 * H) });
  card(home(), "a", "todo", "020", { top: null, due: KST(49 * H) });
  card(home(), "a", "todo", "030", { top: null });
  card(home(), "b", "inbox", "040", { due: KST(47 * H) });
  card(home(), "b", "inbox", "050", { due: KST(49 * H) });
  const b = brief();
  assert.deepEqual(b.cards.map((c) => [c.id, c.slot]), [["040", 3], ["050", 7]]);
  assert.equal(b.rest, 3);
});

test("brief 자리 4: 완료 조건 [x] 줄이 없거나 증거가 비면 「증거 없음」이다", () => {
  const { home, brief, slotOf } = briefSetup();
  card(home(), "a", "inbox", "010", { body: "됐다\n완료 조건:\n- [ ] 못 함 · 까닭" });
  card(home(), "a", "inbox", "020", { body: "됐다\n완료 조건:\n- [x] 된다 · \n- [x] 또 된다 · 확인" });
  card(home(), "a", "inbox", "030", { body: "됐다. 완료 조건 줄이 없다" });
  card(home(), "b", "inbox", "010", { body: `${OK_BODY}\n- [x] 둘째 · 로그 확인` });
  const b = brief();
  for (const ref of ["a/010", "a/020", "a/030"]) assert.deepEqual([slotOf(b, ref).slot, slotOf(b, ref).reason], [4, "증거 없음"], ref);
  assert.equal(slotOf(b, "b/010").slot, 7);
});

test("brief 자리 5: PR 주소가 있는 결과 카드", () => {
  const { home, brief, slotOf } = briefSetup();
  card(home(), "a", "inbox", "010", { body: `${OK_BODY}\nPR: https://github.com/z/a/pull/9` });
  assert.deepEqual([slotOf(brief(), "a/010").slot, slotOf(brief(), "a/010").reason], [5, "PR"]);
});

test("brief 자리 6: 나에게가 꽉 찬(10장) 큐는 큐 하나당 한 줄이다. 9장인 큐는 꽉 차지 않았다", () => {
  const { home, brief } = briefSetup();
  for (const id of nums(10)) card(home(), "full", "inbox", id);
  card(home(), "full", "todo", "110", { top: null });
  for (const id of nums(9)) card(home(), "nine", "inbox", id);
  card(home(), "other", "inbox", "010");
  const b = brief();
  const line = b.cards.find((c) => c.slot === 6);
  assert.deepEqual([line.queue, line.reason, line.title, line.ids], ["full", "나에게 꽉 참", "나에게 10/10", nums(10)]);
  assert.equal(b.cards.filter((c) => c.slot === 6).length, 1);
  assert.deepEqual(b.cards.map((c) => [c.slot, c.queue]), [[6, "full"], ...nums(9).map(() => [7, "nine"]), [7, "other"]]);
});

test("brief 자리 7: 그 밖의 나에게 카드", () => {
  const { home, brief, slotOf } = briefSetup();
  card(home(), "a", "inbox", "010", { top: "답", body: "고마워" });
  assert.deepEqual([slotOf(brief(), "a/010").slot, slotOf(brief(), "a/010").reason], [7, "나에게"]);
});

test("brief: 같은 자리 안에서는 오래된 카드가 먼저다", () => {
  const { home, brief } = briefSetup();
  card(home(), "a", "inbox", "010", { top: "질문", body: "새 질문\n- A: 하나", at: "2026-11-26 12:00" });
  card(home(), "b", "inbox", "010", { top: "질문", body: "옛 질문\n- A: 하나", at: "2026-11-24 09:00" });
  card(home(), "c", "inbox", "010", { top: "질문", body: "가운데\n- A: 하나", at: "2026-11-25 09:00" });
  assert.deepEqual(brief().cards.map((c) => c.queue), ["b", "c", "a"]);
});

test("ls --json 은 카드의 「## 마감」을 due ISO 시각으로 낸다", () => {
  const { home, items } = briefSetup();
  card(home(), "a", "todo", "010", { top: null, due: "2026-11-28 18:00 KST" });
  card(home(), "a", "todo", "020", { top: null });
  const [a, b] = items("a");
  assert.equal(a.due, "2026-11-28T09:00:00.000Z");
  assert.equal(b.due, null);
});

test("ls --json 은 카드마다 prereq(선행 번호)와 from(같은 큐 찾은 곳 번호)을 할 일·나에게·끝 모두에서 낸다. 다른 큐 찾은 곳·PR 주소 번호는 넣지 않는다", () => {
  const { home, snap, q } = briefSetup();
  const h = home();
  card(h, "a", "done", "010", { title: "뿌리" });
  card(h, "a", "inbox", "020", { title: "제안", top: "질문", body: `### 진행\n이 제안을 진행할까?\n- A: 진행한다\n- B: 하지 않는다 (끝)\n\n## 제안\n\n찾은 곳: a/010\n\n문제: 가린다` });
  card(h, "a", "inbox", "030", { title: "두 곳에서 나온 제안", body: `${OK_BODY}\n\n찾은 곳: a/010, a/020\n찾은 곳: a/020 (PR https://github.com/z/a/pull/83)\n찾은 곳: b/070` });
  card(h, "a", "todo", "040", { top: null, title: "선행 둘" });
  const f40 = path.join(h, "a", "todo", "040-c.md");
  fs.writeFileSync(f40, fs.readFileSync(f40, "utf8").replace("리포: z/a", "리포: z/a\n선행: 20, 030\n찾은 곳: a/030"));
  card(h, "a", "done", "050", { title: "끝난 줄기 카드", body: `${OK_BODY}\n선행: 040` });
  card(h, "a", "inbox", "060", { title: "이어지지 않은 카드" });
  const want = { "010": [[], []], "020": [[], ["010"]], "030": [[], ["010", "020"]], "040": [["020", "030"], ["030"]], "050": [["040"], []], "060": [[], []] };
  for (const s of [snap(), JSON.parse(q(["ls", "--json", "--watch"]))]) {
    const its = s.queues.find((x) => x.name === "a").items;
    assert.deepEqual(Object.fromEntries(its.map((x) => [x.id, [x.prereq, x.from]])), want);
    assert.deepEqual([...new Set(its.map((x) => x.state))].sort(), ["done", "inbox", "todo"]);
  }
});

// 확인 기록이 있는 결과 카드. PR head 는 가짜 gh 가 준다.
function checkCard(change = {}, body = OK_BODY) {
  const w = briefSetup();
  const file = card(w.home(), "a", "inbox", "010", { body: `${body}\nPR: ${URL35}` });
  const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: "aaa111", ...change } });
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const set = (c) => { const s = g.read(); Object.assign(s.prs[URL35], c); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  const rp = path.join(w.env.Q_HOME, "a", ".run", "010.json");
  const rec = () => (fs.existsSync(rp) ? JSON.parse(fs.readFileSync(rp, "utf8")) : {});
  return { ...w, g, set, file, rec };
}

test("check 는 카드 기록에 판정, 메모, 시각, PR head, 결과 블록 해시를 남긴다", () => {
  const { q, rec, file } = checkCard();
  const before = fs.readFileSync(file, "utf8");
  q(["check", "a/010", "확인함", "CI 없음, 시험 로그 확인"]);
  const c = rec().check;
  assert.deepEqual([c.verdict, c.memo, c.head], ["확인함", "CI 없음, 시험 로그 확인", "aaa111"]);
  assert.ok(!Number.isNaN(Date.parse(c.at)));
  assert.match(c.hash, /^[0-9a-f]{16}$/);
  assert.equal(fs.readFileSync(file, "utf8"), before, "카드 파일은 건드리지 않는다");
  assert.throws(() => q(["check", "a/010", "좋음"]), /확인함·미검증·어긋남/);
});

test("brief: 확인 뒤 PR 에 새 커밋이 오거나 결과 블록이 바뀌면 「확인 뒤 바뀜」이다", () => {
  const { q, set, brief, slotOf, file } = checkCard();
  q(["check", "a/010", "확인함", "봤다"]);
  assert.equal(slotOf(brief(), "a/010").slot, 5, "바뀐 것이 없으면 그대로다");
  set({ headRefOid: "bbb222" });
  assert.deepEqual([slotOf(brief(), "a/010").slot, slotOf(brief(), "a/010").reason], [4, "확인 뒤 바뀜"]);
  set({ headRefOid: "aaa111" });
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("시험 3개 통과", "시험 4개 통과"));
  assert.deepEqual([slotOf(brief(), "a/010").slot, slotOf(brief(), "a/010").reason], [4, "확인 뒤 바뀜"]);
});

test("brief: 마감 자리 카드도 확인 뒤 바뀌면 changed 표시가 붙는다", () => {
  const { q, brief, slotOf, file } = checkCard();
  const soon = new Date(Date.now() + 3600 * 1000).toISOString();
  fs.writeFileSync(file, `${fs.readFileSync(file, "utf8")}\n## 마감\n${soon.slice(0, 10)} ${soon.slice(11, 16)} UTC\n`);
  q(["check", "a/010", "미검증", "봤다"]);
  assert.deepEqual([slotOf(brief(), "a/010").slot, slotOf(brief(), "a/010").changed], [3, false]);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("시험 3개 통과", "시험 4개 통과"));
  const c = slotOf(brief(), "a/010");
  assert.deepEqual([c.slot, c.reason, c.changed], [3, "마감 임박", true]);
});

test("pr --run: 확인 기록이 있으면 --match-head-commit 으로 머지하고, head 가 다르면 머지하지 않는다", () => {
  const w = checkCard();
  w.q(["check", "a/010", "확인함", "봤다"]);
  w.set({ headRefOid: "bbb222" });
  assert.throws(() => w.q(["pr", "a/010", "--run"]), /확인한 head aaa111.*bbb222/s);
  assert.deepEqual(w.g.read().calls, [], "머지하지 않는다");
  w.set({ headRefOid: "aaa111" });
  w.q(["pr", "a/010", "--run"]);
  assert.match(w.g.read().calls.at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch --match-head-commit aaa111 @`));
});

test("pr --run: 「머지: merge」 카드도 확인한 head 가 다르면 머지하지 않고, 같으면 --merge 로 그 head 만 머지한다", () => {
  const w = checkCard({}, `머지: merge\n${OK_BODY}`);
  w.q(["check", "a/010", "확인함", "봤다"]);
  w.set({ headRefOid: "bbb222" });
  for (const more of [[], ["--method", "squash"]]) assert.throws(() => w.q(["pr", "a/010", "--run", ...more]), /확인한 head aaa111.*bbb222/s);
  assert.deepEqual(w.g.read().calls, [], "머지하지 않는다");
  w.set({ headRefOid: "aaa111" });
  w.q(["pr", "a/010", "--run"]);
  assert.match(w.g.read().calls.at(-1), new RegExp(`^merge ${URL35} --merge --delete-branch --match-head-commit aaa111 @`));
});

test("pr --run: 확인 기록이 없으면 지금처럼 머지한다", () => {
  const { q, g } = checkCard();
  q(["pr", "a/010", "--run"]);
  assert.match(g.read().calls.at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch @`));
  assert.ok(!g.read().calls.at(-1).includes("match-head-commit"));
});

test("검토 실행과 봇은 check 를 부르지 못한다. chief 봇(BOT_ID=chief)은 주인 세션이라 부른다", () => {
  const { q, rec } = checkCard();
  for (const who of [{ Q_ROLE: "review" }, { BOT_ID: "qb" }]) assert.throws(() => q(["check", "a/010", "확인함", "x"], "", who), /않는다/);
  assert.equal(rec().check, undefined);
  q(["check", "a/010", "확인함", "chief 가 봤다"], "", { BOT_ID: "chief", Q_FROM: "chief" });
  assert.equal(rec().check.verdict, "확인함");
});

test("brief 자리 6: 꽉 찬 큐의 카드가 모두 위 자리로 갔으면 큐 줄을 내지 않는다. 큐 줄의 focus 는 그 카드들의 리포로 본다", () => {
  const { home, brief } = briefSetup();
  for (const id of nums(10)) card(home(), "asked", "inbox", id, { top: "질문", body: "어느 쪽?\n- A: 하나" });
  for (const id of nums(10)) card(home(), "full", "inbox", id, { repo: "z/focus-me", at: "2026-11-26 12:00" });
  card(home(), "other", "inbox", "010", { at: "2026-11-20 12:00" });
  for (const id of nums(10)) card(home(), "full2", "inbox", id, { at: "2026-11-20 12:00" });
  const b = brief(["--focus", "focus-me"]);
  assert.deepEqual(b.cards.filter((c) => c.slot === 6).map((c) => c.queue), ["full", "full2"]);
  assert.equal(b.cards.some((c) => c.slot === 6 && c.queue === "asked"), false);
});

test("확인할 때 PR 이 없던 카드에 PR 이 생기면 「확인 뒤 바뀜」이고 머지하지 않는다", () => {
  const w = briefSetup();
  const file = card(w.home(), "a", "inbox", "010");
  const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: "aaa111" } });
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  w.q(["check", "a/010", "미검증", "PR 없음"]);
  assert.equal(w.slotOf(w.brief(), "a/010").slot, 7);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("# 카드 010\n\n", `# 카드 010\n\n## 답 · 2026-11-26 11:00\n\nPR 올림: ${URL35}\n\n`));
  assert.deepEqual([w.slotOf(w.brief(), "a/010").slot, w.slotOf(w.brief(), "a/010").reason], [4, "확인 뒤 바뀜"]);
  assert.throws(() => w.q(["pr", "a/010", "--run"]), /확인할 때 PR 이 없었다/);
  assert.deepEqual(g.read().calls, []);
});

// ---------- HTML 요약 ----------
// 요약은 term 이 아니라 가짜 pi 로 뜬다. sums 는 띄운 요약들이다. 가짜 term 에는 요약이 하나도 없어야 한다.
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitFor = (ok, what, ms = 15000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error(`기다림 끝: ${what}`); sleep(25); } };
const alivePid = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const sums = (w) => { try { return fs.readFileSync(path.join(w.env.Q_FAKE_PI_DIR, "runs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const noTermSummary = (w) => assert.equal(fs.existsSync(w.env.Q_FAKE_STATE) ? w.fake().runs.filter((r) => role(r) === "summary").length : 0, 0, "요약은 term 으로 띄우지 않는다");
// tick 을 돌리고, 띄운 요약이 가짜 pi 기록에 남을 때까지 기다린다.
const sumTick = (w, extra = {}) => {
  const before = sums(w).length;
  const out = JSON.parse(w.q(["tick", "--json"], "", extra));
  const n = out.reduce((k, o) => k + (o.summarizing?.length ?? 0), 0);
  waitFor(() => sums(w).length >= before + n, "가짜 pi 기록");
  noTermSummary(w);
  return out;
};
const hold = (w) => fs.writeFileSync(path.join(w.env.Q_FAKE_PI_DIR, "hold"), "");
// hold 를 풀고 띄운 요약이 모두 끝날 때까지 기다린다.
const release = (w) => { fs.rmSync(path.join(w.env.Q_FAKE_PI_DIR, "hold"), { force: true }); waitFor(() => sums(w).every((r) => !alivePid(r.pid)), "요약 끝남"); };
const writeSummary = (w, id = "010", q = "a") => {
  const p = path.join(w.env.Q_HOME, q, "summary", `${id}.html`);
  fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "<html>요약</html>");
  fs.utimesSync(p, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
};

// ---------- 모델 한도 ----------
// 한도 상태 파일에 모델(또는 provider)을 적는다. min 분 뒤 해제, known=false 면 해제 시각을 모른다.
const limit = (env, key, min, known = true, text = "Codex error: The usage limit has been reached") => {
  const d = path.join(env.AGENT_MODEL_STATE_DIR, "model-limits");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`), JSON.stringify({ key, model: key.split(":")[1], until: Date.now() + min * 60000, known, text, at: Date.now() }));
};
const ALL_LIMITED = (env, min, known) => { for (const k of ["provider:anthropic", "provider:devin", "provider:openai-codex"]) limit(env, k, min, known); };
const modelArg = (r) => r.argv[r.argv.indexOf("--model") + 1];

test("모델: 일꾼·검토·요약은 역할 파일의 첫 모델로 띄우고 역할을 넘긴다", () => {
  const w = setup(); w.env.Q_REVIEW = "1"; w.env.Q_SUMMARY = "1";
  const { q, fake } = w;
  q(["add", "--queue", "a"], spec("하나"));
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  sumTick(w);
  const runs = fake().runs;
  const by = (r) => runs.find((x) => role(x) === r);
  for (const [r, mr] of [[null, "q-worker"], ["review", "q-checker"]]) {
    assert.equal(modelArg(by(r)), "anthropic/claude-opus-5-5:xhigh", `${mr}: 처음은 지금 쓰는 기본 모델`);
    assert.ok(by(r).argv.includes(`AGENT_MODEL_ROLE=${mr}`), mr);
    assert.ok(by(r).argv.indexOf("--model") < by(r).argv.length - 1, "말은 맨 끝에 둔다");
  }
  const [s] = sums(w);
  assert.equal(modelArg(s), "anthropic/claude-opus-5-5:xhigh", "q-summary: 처음은 지금 쓰는 기본 모델");
  assert.equal(s.modelRole, "q-summary");
  assert.ok(s.argv.indexOf("--model") < s.argv.length - 1, "말은 맨 끝에 둔다");
  release(w);
});

test("모델: 한도에 걸린 첫 모델은 해제 전까지 건너뛰고 로그에 한 줄을 남긴다", () => {
  const { q, fake, env } = setup();
  limit(env, "provider:anthropic", 20);
  q(["add", "--queue", "a"], spec("하나"));
  q(["tick"]);
  assert.equal(modelArg(fake().runs[0]), "devin/claude-opus-5-5:xhigh");
  const log = fs.readFileSync(path.join(env.AGENT_MODEL_STATE_DIR, "model-fallback.log"), "utf8");
  assert.match(log, /anthropic\/claude-opus-5-5:xhigh 한도 → devin\/claude-opus-5-5:xhigh · q-worker · 해제 \d\d:\d\d/);
  limit(env, "provider:anthropic", -1);
  q(["add", "--queue", "a"], spec("둘"));
  q(["tick"]);
  assert.equal(modelArg(fake().runs[1]), "anthropic/claude-opus-5-5:xhigh", "해제 뒤에는 첫 모델로 돌아간다");
});

test("모델: 쓸 모델이 없고 해제가 30분 안이면 띄우지 않고 기다렸다가 해제 뒤 띄운다", () => {
  const { q, fake, env, items } = setup();
  ALL_LIMITED(env, 90, false);
  limit(env, "provider:devin", 12, true, "Rate limit (resource_exhausted: Reached free model rate limit. Your limit will reset in 12 minutes (at 03:01 UTC).)");
  q(["add", "--queue", "a"], spec("하나"));
  q(["add", "--queue", "a"], spec("둘"));
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.match(out.model_held, /^모든 모델 한도 · q-worker · devin\/claude-opus-5-5:xhigh 해제 \d\d:\d\d까지 12분 기다린다$/);
  assert.equal(out.started, undefined);
  assert.equal(fs.existsSync(env.Q_FAKE_STATE) ? fake().runs.length : 0, 0, "띄우지 않는다");
  assert.deepEqual(items("a").map((i) => i.state), ["todo", "todo"], "할 일에 둔다");
  limit(env, "provider:devin", -1);
  q(["tick"]);
  assert.deepEqual(fake().runs.map(modelArg), ["devin/claude-opus-5-5:xhigh", "devin/claude-opus-5-5:xhigh"], "해제 뒤 띄운다");
});

test("모델: 쓸 모델이 없고 해제가 멀면 하던 일은 모델과 한도 문구를 질문으로 올리고, 새 일은 할 일에 둔다", () => {
  const { q, fake, finish, env, items } = setup();
  q(["add", "--queue", "a"], spec("하던 일"));
  q(["tick"]);
  q(["add", "--queue", "a"], spec("새 일"));
  ALL_LIMITED(env, 45, true);
  finish(fake().runs[0].t); // 일꾼이 한도로 멈췄다
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.no_model, ["010"]);
  assert.match(out.model_held, /^쓸 모델 없음 · q-worker · /);
  assert.equal(fake().runs.length, 1, "다시 띄우지 않는다");
  const a = items("a").find((i) => i.id === "010"), b = items("a").find((i) => i.id === "020");
  assert.deepEqual([a.state, a.kind, b.state], ["inbox", "question", "todo"]);
  const text = fs.readFileSync(a.file, "utf8");
  assert.match(text, /### 모델 한도\n일꾼을 띄우지 못했다\. 못 한 것: 쓸 모델 없음 · q-worker · anthropic\/claude-opus-5-5:xhigh 「Codex error: The usage limit has been reached」 해제 \d\d:\d\d/);
  assert.deepEqual(a.questions[0].options.map((o) => [o.key, o.rec, o.end]), [["A", true, false], ["B", false, true]]);
});

test("모델: 검토는 쓸 모델이 없으면 「검토 못 함」 의견에 한도 문구를 달고, 말은 쌓아 두었다가 모델이 생기면 보낸다", () => {
  const w = setup(); w.env.Q_REVIEW = "1";
  const { q, fake, env, items } = w;
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  ALL_LIMITED(env, 45, false);
  q(["tick"]);
  assert.equal(fs.existsSync(env.Q_FAKE_STATE) ? fake().runs.length : 0, 0);
  const it = items("a")[0];
  assert.match(it.note.text, /^판정: 검토 못 함\n- 못 한 것: 쓸 모델 없음 · q-checker · anthropic\/claude-opus-5-5:xhigh 「Codex error: The usage limit has been reached」 해제 모름/);
  const said = q(["say", "a/010", "진행"]);
  assert.match(said, /모델 한도로 지금은 띄우지 못했다: 쓸 모델 없음/);
  assert.doesNotMatch(fs.readFileSync(it.file, "utf8"), /## 답/, "답 블록은 띄울 때 붙인다");
  for (const k of ["provider:anthropic"]) limit(env, k, -1);
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.delivered, ["010"]);
  const talk = fake().runs.find((r) => role(r) === "talk");
  assert.equal(modelArg(talk), "anthropic/claude-opus-5-5:xhigh");
  assert.match(fs.readFileSync(items("a")[0].file, "utf8"), /## 답 · .*\n\n진행/);
});

test("모델: 돌던 검토가 쓸 모델이 없어 멈추면 그 까닭을 「검토 못 함」 의견으로 단다", () => {
  const w = setup(); w.env.Q_REVIEW = "1";
  const { q, fake, env, items } = w;
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  q(["tick"]);
  const r = fake().runs.find((x) => role(x) === "review");
  const rep = r.argv.find((a) => a.startsWith("AGENT_MODEL_REPORT="))?.split("=")[1];
  assert.ok(rep && rep.endsWith("010.review-model.json"), "검토에 까닭 파일 자리를 넘긴다");
  q(["tick"]);
  assert.equal(items("a")[0].note, null, "까닭 파일이 없으면 기다린다");
  // 확장이 쓸 모델이 없다고 적고 끝났다.
  fs.writeFileSync(rep, JSON.stringify({ at: Date.now(), role: "q-checker", line: "쓸 모델 없음 · q-checker · anthropic/claude-opus-5-5:xhigh 「Codex error: The usage limit has been reached」 해제 모름" }));
  q(["tick"]);
  assert.match(items("a")[0].note.text, /^판정: 검토 못 함\n- 못 한 것: 쓸 모델 없음 · q-checker · anthropic\/claude-opus-5-5:xhigh 「Codex error/);
  assert.equal(fs.existsSync(rep), false);
  q(["tick"]);
  assert.equal(fake().runs.filter((x) => role(x) === "review").length, 1, "다시 띄우지 않는다");
});

test("요약: tick 은 카드당 한 번 요약 일꾼을 term 없이 뒤에서 띄우고 pid 를 적는다. 실제 일꾼의 시작을 막지 않는다", () => {
  const w = setup(); w.env.Q_SUMMARY = "1";
  const { q, fake } = w;
  q(["add", "--queue", "a"], spec("하나")); q(["add", "--queue", "a"], spec("둘"));
  const out = sumTick(w);
  assert.deepEqual(out[0].summarizing, ["010"]);
  assert.deepEqual(out[0].started.map((w) => w.id), ["010", "020"], "요약 일꾼 옆에서 실제 일꾼이 뜬다");
  assert.equal(fake().runs.length, 2, "term 으로는 일꾼 둘만 뜬다");
  const [s] = sums(w);
  const sm = JSON.parse(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "010.json"), "utf8")).summary;
  assert.equal(sm.pid, s.pid, "띄운 pi 의 pid 를 적는다");
  assert.equal(sm.terminal, undefined);
  assert.deepEqual([s.role, s.qHome], ["summary", w.env.Q_HOME]);
  assert.ok(s.argv.includes("-p"));
  assert.match(s.argv.join(" "), /--session-id q-a-010-summary-[0-9a-f]{6} .*summarizer\.md/);
  assert.match(s.argv.at(-1), /010-하나\.md.*summary\/010\.html/);
  release(w);
  assert.match(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "010.summary.log"), "utf8"), /요약 끝/, "출력은 .run/<번호>.summary.log 에 남는다");
  sumTick(w);
  assert.deepEqual(sums(w).map((r) => r.argv.at(-1).match(/번호 (\d+)/)[1]), ["010", "020"], "다음 tick 에 둘째 카드");
  release(w); sumTick(w); sumTick(w);
  assert.equal(sums(w).length, 2, "카드당 한 번");
});

test("요약: 만들어지면 ls --json 에 경로가 나오고, 원문이 바뀌면 옛 요약이 되어 다시 만든다. 앞 요약이 돌면 기다린다", () => {
  const w = setup(); w.env.Q_SUMMARY = "1";
  const { q, items } = w;
  q(["add", "--queue", "a"], spec("하나"));
  hold(w); sumTick(w);
  assert.equal(items("a")[0].summary_html, null, "만드는 중에는 없다");
  release(w); sumTick(w);
  const h = items("a")[0].summary_html;
  assert.equal(h.path, path.join(w.env.Q_HOME, "a", "summary", "010.html"));
  assert.equal(h.stale, false);
  // 답 블록은 원문이 아니다
  q(["answer", "a/010", "그래"]);
  sumTick(w);
  assert.equal(sums(w).length, 1);
  // 원문이 바뀌면 옛 요약
  const f = items("a")[0].file;
  const edit = (t) => fs.writeFileSync(f, fs.readFileSync(f, "utf8") + t);
  edit("\n## 마감\n2026-12-01\n");
  assert.equal(items("a")[0].summary_html.stale, true);
  hold(w); sumTick(w);
  assert.equal(sums(w).length, 2, "다시 만든다");
  assert.equal(items("a")[0].summary_html.stale, true, "다시 만들기 전까지 옛 요약");
  // 도는 중에 원문이 또 바뀌어도 앞 요약이 끝날 때까지 띄우지 않는다
  edit("\n더 고침\n");
  sumTick(w); sumTick(w);
  assert.equal(sums(w).length, 2, "도는 요약은 다시 띄우지 않는다");
  release(w);
  const out = sumTick(w);
  assert.deepEqual(out[0].summarizing, ["010"], "끝나면 새 원문으로 띄운다");
  release(w); sumTick(w);
  assert.equal(items("a")[0].summary_html.stale, false);
  assert.equal(sums(w).length, 3);
});

test("요약: 만들다 실패하면 단추 자리가 비고 다시 띄우지 않는다", () => {
  const w = setup(); w.env.Q_SUMMARY = "1";
  const { items } = w;
  fs.writeFileSync(path.join(w.env.Q_FAKE_PI_DIR, "fail"), "");
  w.q(["add", "--queue", "a"], spec("하나"));
  sumTick(w); release(w);
  sumTick(w); sumTick(w);
  assert.equal(items("a")[0].summary_html, null);
  assert.equal(sums(w).length, 1);
});

test("요약: 10분 넘게 도는 요약은 다음 tick 에 그 프로세스 그룹을 닫고 끝으로 적는다. 같은 해시로 다시 띄우지 않는다", () => {
  const w = setup(); w.env.Q_SUMMARY = "1";
  const { items } = w;
  w.q(["add", "--queue", "a"], spec("하나"));
  hold(w); sumTick(w);
  const { pid } = sums(w)[0];
  const rp = path.join(w.env.Q_HOME, "a", ".run", "010.json");
  const age = (min) => { const r = JSON.parse(fs.readFileSync(rp, "utf8")); r.summary.at = Date.now() - min * 60e3; fs.writeFileSync(rp, JSON.stringify(r)); };
  age(9);
  assert.equal(sumTick(w)[0].summary_killed, undefined, "10분 전에는 닫지 않는다");
  assert.ok(alivePid(pid));
  age(11);
  assert.deepEqual(sumTick(w)[0].summary_killed, ["010"]);
  waitFor(() => !alivePid(pid), "닫힌 요약");
  const sm = JSON.parse(fs.readFileSync(rp, "utf8")).summary;
  assert.equal(sm.killed, true);
  assert.ok(sm.ended >= sm.at, "그 시도를 끝으로 적는다");
  fs.rmSync(path.join(w.env.Q_FAKE_PI_DIR, "hold"));
  sumTick(w); sumTick(w);
  assert.equal(sums(w).length, 1, "같은 해시로 다시 띄우지 않는다");
  assert.equal(sumTick(w)[0].summary_killed, undefined, "한 번만 닫는다");
  // 스펙이 바뀌면 새 해시로 다시 띄운다
  const f = items("a")[0].file;
  fs.writeFileSync(f, fs.readFileSync(f, "utf8") + "\n## 마감\n2026-12-01\n");
  sumTick(w);
  assert.equal(sums(w).length, 2);
  release(w);
});

test("요약: 옛 기록(terminal)은 예전처럼 term 으로 본다. 도는 동안 기다리고, 10분이 지나면 term kill 로 닫은 뒤 뒤에서 다시 띄운다", () => {
  const w = setup(); w.env.Q_SUMMARY = "1";
  const { fake } = w;
  w.q(["add", "--queue", "a"], spec("하나"));
  fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify({ n: 0, terms: { t9: "live" }, runs: [] }));
  const rp = path.join(w.env.Q_HOME, "a", ".run", "010.json");
  const old = (min) => fs.writeFileSync(rp, JSON.stringify({ ...JSON.parse(fs.readFileSync(rp, "utf8") || "{}"), summary: { hash: "옛해시", at: Date.now() - min * 60e3, terminal: "t9", built: null } }));
  fs.mkdirSync(path.dirname(rp), { recursive: true }); fs.writeFileSync(rp, "{}");
  old(1);
  assert.equal(sumTick(w)[0].summarizing, undefined, "옛 요약 터미널이 살아 있으면 기다린다");
  assert.equal(sums(w).length, 0);
  old(11);
  const out = sumTick(w)[0];
  assert.deepEqual(out.summary_killed, ["010"]);
  assert.equal(fake().terms.t9, "finished", "term kill 로 닫았다");
  assert.deepEqual(out.summarizing, ["010"], "닫은 뒤 새 해시로 뒤에서 띄운다");
  const sm = JSON.parse(fs.readFileSync(rp, "utf8")).summary;
  assert.deepEqual([sm.pid, sm.terminal], [sums(w)[0].pid, undefined]);
  release(w);
});

test("요약: Q_SUMMARY=0 이면 띄우지 않고, 끝 카드는 요약하지 않는다", () => {
  const w = setup();
  const { q } = w;
  q(["add", "--queue", "a"], spec("하나"));
  sumTick(w);
  assert.equal(sums(w).length, 0);
  w.env.Q_SUMMARY = "1";
  sumTick(w); // 하는 중인 카드도 요약 대상이다
  assert.equal(sums(w).length, 1);
  release(w);
  const w2 = setup(); w2.env.Q_SUMMARY = "1";
  w2.q(["add", "--queue", "b"], spec("둘"));
  sumTick(w2);
  w2.q(["done"], "결과\nhttps://github.com/z/web/pull/2", { Q_QUEUE: "b", Q_ITEM: "010" });
  w2.finish("t1");
  release(w2);
  w2.q(["ok", "b/010"]);
  assert.equal(w2.items("b")[0].state, "done");
  sumTick(w2);
  assert.equal(sums(w2).length, 1, "끝나기 전에 한 번");
  fs.rmSync(path.join(w2.env.Q_HOME, "b", ".run", "010.json"));
  sumTick(w2);
  assert.equal(sums(w2).length, 1, "끝 카드는 기록이 없어도 다시 만들지 않는다");
});

// ---------- brief: 큐 밖 에이전트 ----------
const term = (address, status, extra = {}) => ({ address, agent: "pi", cwd: "/w", state: "live", ...(status ? { status: { status, at: 0, message: null } } : {}), ...extra });
const withTerms = (terms, extra = {}) => ({ Q_FAKE_TERMINALS: JSON.stringify(terms), ...extra });

test("brief: error·blocked 인 큐 밖 에이전트는 질문 다음, 마감 앞 카드다. 주소·이름·cwd·상태·부모를 담는다", () => {
  const { home, brief } = briefSetup();
  card(home(), "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  card(home(), "a", "todo", "020", { top: null, due: KST(-5 * H) });
  const b = brief([], withTerms([term("pro/t197", "error", { name: "n5-p42", parent: "pro/t124" }), term("t9", "blocked", { name: "w" })]));
  assert.deepEqual(b.cards.map((c) => [c.slot, c.reason]), [[1, "질문"], [2, "에이전트 질문"], [2, "에이전트 오류"], [3, "마감 지남"]]);
  const c = b.cards[2];
  assert.deepEqual([c.machine, c.address, c.name, c.cwd, c.status, c.parent], ["pro", "pro/t197", "n5-p42", "/w", "error", "pro/t124"]);
  assert.equal(b.cards[1].machine, os.hostname().replace(/\.local$/, ""));
});

test("brief: 큐 일꾼·검토(q-…)와 자기 터미널, 셸은 카드와 개수에서 빠진다. 나머지는 상태별로 센다", () => {
  const { q, brief } = briefSetup();
  const terms = [term("t1", "error", { name: "q-a-010" }), term("t2", "blocked", { name: "q-a-010-review" }), term("t3", "error", { name: "me" }),
    term("t4", null, { agent: "zsh" }), term("t5", "working"), term("t6", "working"), term("t7", "idle"), term("t8", "pending"), term("t9", "done")];
  const x = withTerms(terms, { REX_BLOCK: "block:t3" });
  const b = brief([], x);
  assert.deepEqual(b.cards, []);
  assert.deepEqual(b.agents, { working: 2, idle: 1, pending: 1, done: 1 });
  assert.match(q(["brief"], "", x), /큐 밖 에이전트: working 2 · idle 1 · pending 1 · done 1/);
});

test("brief: 에이전트 카드는 글 출력에 term read 주소와 함께 나온다", () => {
  const { q } = briefSetup();
  const text = q(["brief"], "", withTerms([term("pro/t197", "error", { name: "n5-p42", parent: "pro/t124" })]));
  assert.match(text, /1\. \[에이전트 오류\] n5-p42 \(error\) · pro/);
  assert.match(text, /term read pro\/t197 · \/w · 부모 pro\/t124/);
});

test("brief: term ls 가 실패하면 machines.failed 에 남고 큐 카드는 그대로 나온다", () => {
  const { home, brief } = briefSetup();
  card(home(), "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  const b = brief([], { Q_FAKE_LS_FAIL: "daemon down" });
  assert.deepEqual(b.machines.failed, [{ machine: "term ls", why: "daemon down" }]);
  assert.equal(b.top[0].queue, "a");
  assert.deepEqual(b.agents, { working: 0, idle: 0, pending: 0, done: 0 });
});

// ---------- watch ----------
// 가짜 term: 상태 파일 하나로 기기와 터미널을 흉내 낸다. exec --on 은 그 기기 집으로 q 를 부른다.
// 집이 null 인 기기는 응답하지 않는다. old 기기의 q 는 --watch 를 모른다.
// term 이 참인 기기의 q 는 이 가짜 term 을 쓴다. 그 기기 카드의 일꾼 터미널도 같은 상태 파일에서 읽는다.
const FAKE_TERM_WATCH = `#!/usr/bin/env node
const fs = require("fs"); const { spawnSync } = require("child_process");
const s = JSON.parse(fs.readFileSync(process.env.Q_FAKE_STATE, "utf8"));
const [cmd, ...a] = process.argv.slice(2);
const out = (v) => { process.stdout.write(JSON.stringify(v) + "\\n"); process.exit(0); };
if (cmd === "machines") out({ machines: (s.machines ?? []).map((m) => ({ name: m.name, state: m.state ?? "connected" })) });
if (cmd === "exec" && a[0] === "--on") {
  const m = (s.machines ?? []).find((x) => x.name === a[1]);
  if (!m || !m.home) { process.stderr.write("connection refused\\n"); process.exit(255); }
  const args = a.at(-1).split(" ").slice(1);
  if (m.old && args.includes("--watch")) { process.stderr.write("q: 모르는 옵션: --watch\\n"); process.exit(1); }
  const r = spawnSync("node", [process.env.Q_FAKE_Q, ...args], { env: { ...process.env, Q_HOME: m.home, Q_TERM: m.term ? __filename : "/nonexistent/term" }, encoding: "utf8" });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status ?? 1);
}
if (cmd === "ls") out({ machines: s.ls_machines ?? [], terminals: s.ls_terms ?? [] });
const t = (s.terms ?? {})[a[0]];
if (cmd === "get") { if (!t) process.exit(3); const { screen, ...rest } = t; out({ address: a[0], labels: {}, exit_code: null, ...rest }); }
if (cmd === "read") { if (!t) process.exit(1); process.stdout.write(t.screen ?? ""); process.exit(0); }
process.exit(1);
`;
const SELF = os.hostname().replace(/\.local$/, "");
function watchSetup({ machines = [], ls_machines = [], ls_terms = [] } = {}) {
  const w = setup();
  const fakeTerm = path.join(w.dir, "term-watch");
  fs.writeFileSync(fakeTerm, FAKE_TERM_WATCH); fs.chmodSync(fakeTerm, 0o755);
  const ms = machines.map((m) => ({ ...m, home: m.home === null ? null : path.join(w.dir, `home-${m.name}`) }));
  const state = { machines: ms, ls_machines, ls_terms, terms: {} };
  const save = () => fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify(state));
  save();
  Object.assign(w.env, { Q_TERM: fakeTerm, Q_FAKE_Q: Q, Q_PI_SESSIONS: path.join(w.dir, "sessions") });
  delete w.env.REX_BLOCK; delete w.env.NO_COLOR;
  const home = (name) => (name ? ms.find((m) => m.name === name).home : w.env.Q_HOME);
  const hcTerm = (t, v) => { state.terms[t] = v; save(); };
  // 카드 기록(.run/<번호>.json)과, 주면 큐의 일꾼 기록(.run/<번호>.worker.json).
  const run = (h, q, id, rec, worker) => {
    fs.mkdirSync(path.join(h, q, ".run"), { recursive: true });
    fs.writeFileSync(path.join(h, q, ".run", `${id}.json`), JSON.stringify(rec));
    if (worker) fs.writeFileSync(path.join(h, q, ".run", `${id}.worker.json`), JSON.stringify({ id, cont: false, ...worker }));
  };
  const watch = (args = [], extra = {}) => JSON.parse(w.q(["watch", "--once", "--json", ...args], "", extra));
  const text = (args = [], extra = {}) => w.q(["watch", "--once", "--width", "300", ...args], "", extra);
  return { ...w, home, hcTerm, run, watch, text, state, save };
}
// 터미널 칸 수: 한글·한자·전각은 두 칸이다. 색 코드는 칸을 쓰지 않는다.
const cols = (s) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].reduce((n, ch) => {
  const c = ch.codePointAt(0);
  return n + ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) ? 2 : 1);
}, 0);
const todoAfter = (h, q, id, title, after) => {
  for (const s of ["todo", "inbox", "done", ".run"]) fs.mkdirSync(path.join(h, q, s), { recursive: true });
  fs.writeFileSync(path.join(h, q, "todo", `${id}-c.md`), `# ${title}\n리포: z/${q}\n선행: ${after}\n\n## 완료 조건\n- [ ] 된다\n`);
};

test("watch 는 머리 줄, 지금 볼 것, 일꾼, 꺼진 일꾼 0, 곧 할 것을 이 순서로 그린다", () => {
  const w = watchSetup();
  card(w.home(), "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  card(w.home(), "a", "todo", "020", { top: null, due: KST(3 * H) });
  const out = w.text();
  const at = ["관제판 ·", "읽음:", "못 읽음:", "지금 볼 것", "일꾼 0", "꺼진 일꾼 0", "곧 할 것"].map((s) => out.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `${at} 모두 있다\n${out}`);
  assert.deepEqual([...at].sort((x, y) => x - y), at, out);
  assert.match(out.split("\n")[0], /^관제판 · \d\d:\d\d:\d\d · 60초마다 다시 그림 · Ctrl\+C 끝$/);
  assert.match(out, /못 읽음: 없음/);
});

test("watch 는 --every 초마다 다시 그린다. 시각 줄이 다르다", () => {
  const w = watchSetup();
  const out = w.q(["watch", "--frames", "2", "--every", "3"]);
  const heads = out.split("\n").filter((l) => l.startsWith("관제판 ·"));
  assert.equal(heads.length, 2, out);
  assert.notEqual(heads[0], heads[1]);
  assert.match(heads[0], /3초마다/);
});

test("watch 지금 볼 것: 같은 때 brief --json 의 top 과 카드·순서가 같고, 카드마다 까닭·큐/번호·제목·한 줄 사정이 있다", () => {
  const w = watchSetup({ machines: [{ name: "far" }], ls_terms: [term("pro/t197", "error", { name: "n5" })] });
  card(w.home(), "a", "inbox", "010", { top: "질문", body: "### 고르기\n어느 쪽으로 갈까?\n- A: 하나\n- B: 둘" });
  card(w.home(), "a", "inbox", "020", { body: `${OK_BODY}\nPR: https://github.com/z/a/pull/1` });
  card(w.home("far"), "b", "todo", "030", { top: null, due: KST(-5 * H) });
  card(w.home(), "a", "inbox", "040", { body: "됐다" });
  const b = JSON.parse(w.q(["brief", "--json"]));
  const m = w.watch();
  const key = (c) => [c.slot, c.reason, c.machine, c.queue, c.id, c.address ?? null];
  assert.equal(b.top.length, 3);
  assert.deepEqual(m.top.map(key), b.top.map(key));
  assert.equal(m.rest, b.rest);
  const out = w.text();
  // 머리 줄에 일꾼 차례 수가 든다(040). 일꾼이 답하는 카드가 없으면 0이다.
  assert.match(out, /지금 볼 것 3 · 일꾼 차례 0 · 나머지 2/);
  assert.match(out, /1 \[질문\] a\/010 카드 010\n +어느 쪽으로 갈까\?/);
  assert.match(out, /2 \[에이전트 오류\] n5 \(error\) · pro\n +term read pro\/t197 · \/w/);
  assert.match(out, /3 \[마감 지남\] b\/030 카드 030 · far\n +.+ · 5시간( 1분)? 지남 · 할 일/);
});

test("watch 일꾼: 떠 있는 큐 일꾼마다 한 줄. 지금 명령은 q chat 「지금:」 줄과 같고 plan 막대는 세션 계획의 노드 상태와 맞는다", () => {
  const w = watchSetup({ ls_terms: [term("t50", "working"), term("t51", "done"), term("t52", "working", { name: "q-a-010" })] });
  card(w.home(), "a", "todo", "010", { top: null, title: "일하는 카드" });
  card(w.home(), "a", "inbox", "020", { title: "답하는 카드", top: "답", body: "더 해 줘", at: "2026-11-26 13:40" });
  card(w.home(), "a", "todo", "030", { top: null, title: "기다리는 카드" });
  const started = Date.now() - 7 * 60000 - 5000, talked = Date.now() - 3 * 60000 - 5000;
  w.run(w.home(), "a", "010", { session: "q-a-010", terminal: "t1", launches: 1 }, { terminal: "t1", started });
  w.run(w.home(), "a", "020", { session: "q-a-020", terminal: "t2", launches: 2, talk: { terminal: "t2", at: talked } });
  const plan = { v: 1, title: "x", nodes: [{ id: "N1", st: "PASS" }, { id: "N2", st: "WORKING" }, { id: "N3", st: "WORKING" }, { id: "N4", st: "TODO" }, { id: "N5", st: "FAIL" }, { id: "N6", st: "UNVERIFIED" }] };
  w.hcTerm("t1", { state: "live", created_ms: started });
  w.hcTerm("t2", { state: "live", created_ms: talked });
  fakeSession(w.dir, "q-a-010", [["13:46:00", "user", "큐 파일 하나를 맡는다. 큐 a"], ["13:49:00", "assistant", ["cd /w && npm test -- --watch=false"]]]);
  fakeSession(w.dir, "q-a-020", [["13:40:30", "user", "주인이 말을 걸었다. 큐 a"], ["13:41:00", "assistant", ["git status"]]]);
  const f = path.join(w.dir, "sessions", "--home--", "2026-11-26T01-58-01Z_q-a-010.jsonl");
  fs.appendFileSync(f, JSON.stringify({ type: "message", message: { role: "toolResult", toolName: "plan_graph", details: { plan } } }) + "\n");
  const m = w.watch();
  assert.deepEqual(m.workers.map((x) => [`${x.queue}/${x.id}`, x.role]), [["a/010", "work"], ["a/020", "talk"]]);
  assert.deepEqual(m.agents, { total: 2, stuck: 0, working: 1, idle: 0, pending: 0, done: 1 });
  const out = w.text();
  for (const ref of ["a/010", "a/020"]) {
    const now = w.q(["chat", ref]).trim().split("\n").at(-1);
    assert.match(now, /^지금: \d\d:\d\d \S/);
    assert.ok(out.includes(`  ${now}\n`), `${ref} 의 「${now}」 줄이 있다\n${out}`);
  }
  // a/020 은 주인이 답해 일꾼이 이어 하는 「나에게」 카드라 일꾼 차례다. 일꾼 줄에 [나에게]가 붙는다(040).
  assert.match(out, /일꾼 2\n● a\/010 · 7분 · 일하는 카드\n  지금: .*npm test -- --watch=false\n  █▓▓░x▒ 1\/6 · N2,N3 진행 · N5 실패\n● a\/020 · 3분 · 답하는 중 \[나에게\] · 답하는 카드\n  지금: .*git status\n\n큐 1\n[\s\S]*?\n큐 밖 에이전트 2 · working 1 · done 1/);
  assert.doesNotMatch(out, /a\/030/, "일꾼이 없는 카드는 일꾼 칸에 없다");
});

test("watch 꺼진 일꾼: 결과·질문 없이 끝난 일꾼은 맨 위 빨간 칸에 뜨고, 결과나 질문을 내고 끝난 일꾼은 뜨지 않는다", () => {
  const w = watchSetup();
  const at = (h, mi, s = 0) => new Date(2026, 10, 30, h, mi, s).getTime();
  const h = w.home();
  // a/250: 12:14 답 뒤 뜬 일꾼이 4초 만에 1로 끝났다. 그 뒤 결과·질문이 없다.
  card(h, "a", "inbox", "250", { title: "가족 초대", top: "답", body: "하고 있니?", at: "2026-11-30 12:14", due: KST(2 * H) });
  w.run(h, "a", "250", { session: "q-a-250", terminal: "t1hf", talk: { terminal: "t1hf", at: at(12, 14, 10) } });
  w.hcTerm("t1hf", { state: "finished", created_ms: at(12, 14, 10), finished_ms: at(12, 14, 14), exit_code: 1, screen: "시작\nCodex error: The usage limit has been reached\n\n\n" });
  // a/270: 할 일 일꾼이 결과 없이 0 으로 끝났다. 종료 코드 0 이어도 뜬다.
  card(h, "a", "todo", "270", { top: null, title: "멈춘 일" });
  w.run(h, "a", "270", { session: "q-a-270", terminal: "t4", launches: 1 }, { terminal: "t4", started: at(12, 0) });
  w.hcTerm("t4", { state: "finished", created_ms: at(12, 0), finished_ms: at(12, 30), exit_code: 0, screen: "끝" });
  // a/240: 결과를 내고 끝났다. a/260: 질문을 내고 1로 끝났다. 같은 분에 쓴 블록도 새 블록이다.
  card(h, "a", "inbox", "240", { top: "결과", at: "2026-11-30 12:10" });
  w.run(h, "a", "240", { session: "q-a-240", terminal: "t2" });
  w.hcTerm("t2", { state: "finished", created_ms: at(12, 10, 40), finished_ms: at(12, 17), exit_code: 0 });
  card(h, "a", "inbox", "260", { top: "질문", body: "어느 쪽?\n- A: 하나", at: "2026-11-30 11:50" });
  w.run(h, "a", "260", { session: "q-a-260", terminal: "t3" });
  w.hcTerm("t3", { state: "finished", created_ms: at(11, 40), finished_ms: at(11, 51), exit_code: 1 });
  // a/280: 끝 카드는 지운다. a/290: term 이 모르는 터미널은 뺀다.
  card(h, "a", "done", "280", { top: "답", body: "고마워", at: "2026-11-30 10:00" });
  w.run(h, "a", "280", { session: "q-a-280", terminal: "t5" });
  w.hcTerm("t5", { state: "finished", created_ms: at(10, 1), finished_ms: at(10, 2), exit_code: 1 });
  card(h, "a", "inbox", "290", { top: "답", body: "음", at: "2026-11-30 09:00" });
  w.run(h, "a", "290", { session: "q-a-290", terminal: "t-gone" });
  const m = w.watch();
  assert.deepEqual(m.exited.map((x) => [`${x.queue}/${x.id}`, x.code, x.terminal]), [["a/250", 1, "t1hf"], ["a/270", 0, "t4"]]);
  assert.equal(m.exited[0].last, "Codex error: The usage limit has been reached");
  assert.equal(m.exited[0].at, at(12, 14, 14));
  const out = w.text(["--color"]);
  const plain = out.replace(/\x1b\[[0-9;]*m/g, "");
  assert.ok(plain.indexOf("꺼진 일꾼 2") < plain.indexOf("지금 볼 것"), "꺼진 일꾼 칸이 맨 위로 올라온다");
  assert.ok(plain.indexOf("꺼진 일꾼 2") > plain.indexOf("못 읽음:"), "머리 줄 아래다");
  assert.doesNotMatch(plain, /꺼진 일꾼 0/);
  assert.match(out, /\x1b\[[0-9;]*31m[^\n]*꺼진 일꾼 2/, "빨갛다");
  // 꺼진 때는 2026-11-30 이다. 그날이 지나면 날짜(11-30)가 붙는다.
  // 마감은 시험을 시작할 때 now+2시간을 분 단위로 자른 값이라, 그리는 사이에 1분이 지나면 58분이 된다.
  assert.match(plain, /● a\/250 · (11-30 )?12:14 꺼짐 · exit 1 · 마감까지 (1시간 5\d분|2시간)\n  가족 초대\n  > Codex error: The usage limit has been reached\n  볼 명령: q log a\/250/);
  assert.match(plain, /● a\/270 · (11-30 )?12:30 꺼짐 · exit 0 · 마감 없음\n  멈춘 일\n  > 끝\n  볼 명령: q log a\/270/);
  for (const id of ["240", "260", "280", "290"]) assert.doesNotMatch(plain, new RegExp(`a/${id} · .*꺼짐`), id);
});

test("watch 곧 할 것: 할 일·나에게의 마감을 가까운 순서로, 할 일 수와 선행 기다림 수. 머리 줄은 못 읽은 기기를 모두 적는다", () => {
  const w = watchSetup({
    machines: [{ name: "far" }, { name: "dead", home: null }, { name: "old", old: true }, { name: "air", state: "unreachable" }],
    ls_machines: [{ name: "far", state: "connected" }, { name: "air", state: "unreachable", why: "cannot reach air" }],
  });
  card(w.home(), "a", "todo", "010", { top: null, due: KST(30 * H), title: "셋째" });
  card(w.home(), "a", "inbox", "020", { due: KST(2 * H), title: "둘째" });
  card(w.home("far"), "b", "todo", "030", { top: null, due: KST(-1 * H), title: "첫째" });
  card(w.home(), "a", "done", "040", { due: KST(1 * H), title: "끝난 것" });
  card(w.home("old"), "c", "todo", "050", { top: null, due: KST(100 * H), title: "넷째" });
  todoAfter(w.home(), "a", "060", "기다림", "010");
  todoAfter(w.home(), "a", "070", "안 기다림", "040");
  const m = w.watch();
  assert.deepEqual(m.soon.map((c) => `${c.queue}/${c.id}`), ["b/030", "a/020", "a/010", "c/050"]);
  assert.deepEqual([m.todo, m.waiting], [5, 1]);
  assert.deepEqual([...m.machines.read].sort(), [SELF, "far", "old"].sort(), "옛 q 기기는 --watch 없이 다시 읽는다");
  assert.deepEqual(m.machines.failed.map((f) => f.machine).sort(), ["air", "dead"]);
  const out = w.text();
  assert.match(out, /못 읽음: (dead \(connection refused\), air \(cannot reach air\))/);
  assert.match(out, /곧 할 것\n.*지남 · b\/030 첫째 · far\n.*남음 · a\/020 둘째\n.*남음 · a\/010 셋째\n.*남음 · c\/050 넷째 · old\n할 일 5장 · 선행 기다림 1장/);
});

test("watch 는 읽기만 한다: 돌린 앞뒤로 큐 폴더 전체의 해시가 같다", () => {
  const w = watchSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  card(h, "a", "inbox", "020", { top: "답", body: "해 줘", at: "2026-11-30 12:00" });
  card(h, "a", "todo", "030", { top: null, due: KST(H) });
  todoAfter(h, "a", "040", "기다림", "030");
  card(h, "a", "done", "050");
  w.run(h, "a", "020", { session: "q-a-020", terminal: "t1", talk: { terminal: "t1", at: Date.now() } });
  w.hcTerm("t1", { state: "finished", created_ms: Date.now() - 60000, finished_ms: Date.now(), exit_code: 1, screen: "오류" });
  // 옛 꼴 일꾼 기록. 다른 명령은 새 꼴로 옮기지만 watch 는 옮기지 않는다.
  fs.writeFileSync(path.join(h, "a", ".run", "current.json"), JSON.stringify({ id: "030", terminal: "t2", started: Date.now(), cont: false }));
  w.hcTerm("t2", { state: "live", created_ms: Date.now() });
  fs.writeFileSync(path.join(h, "a", ".run", "010.note.json"), JSON.stringify({ at: Date.now(), text: "의견" }));
  const hash = () => {
    const sum = crypto.createHash("sha256");
    const walk = (d) => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); sum.update(p); if (fs.statSync(p).isDirectory()) walk(p); else sum.update(fs.readFileSync(p)); } };
    walk(h);
    return sum.digest("hex");
  };
  const before = hash();
  const m = w.watch();
  assert.deepEqual(m.exited.map((x) => x.id), ["020"]);
  assert.deepEqual(m.workers.map((x) => x.id), ["030"], "옛 꼴 일꾼도 읽는다");
  w.text(["--color"]);
  w.q(["watch", "--frames", "2", "--every", "1"]);
  assert.equal(hash(), before);
});

test("watch 좁은 칸: --width 60 이면 어느 줄도 60칸을 넘지 않고 넘치는 줄은 …로 잘린다", () => {
  const w = watchSetup({ ls_machines: [{ name: "air", state: "unreachable", why: "cannot reach air: ssh: connect to host 100.111.222.33 port 22: Operation timed out" }] });
  const h = w.home();
  const long = "가족 계정이 초대로 들어오고 지출 알림을 나눠 받는다 그리고 아주 긴 제목이 이어진다";
  card(h, "myrepo", "inbox", "250", { title: long, top: "답", body: "하고 있니?", at: "2026-11-30 12:14", due: KST(2 * H) });
  w.run(h, "myrepo", "250", { session: "q-z-250", terminal: "t1" });
  w.hcTerm("t1", { state: "finished", created_ms: Date.now() - 60000, finished_ms: Date.now(), exit_code: 1, screen: "Codex error: The usage limit has been reached. Please try again later after the limit resets" });
  card(h, "myrepo", "todo", "260", { top: null, title: long, due: KST(5 * H) });
  w.run(h, "myrepo", "260", { session: "q-z-260", terminal: "t2" }, { terminal: "t2", started: Date.now() });
  w.hcTerm("t2", { state: "live", created_ms: Date.now() });
  planSession(path.join(w.dir, "sessions"), "q-z-260", [{ v: 1, nodes: Array.from({ length: 12 }, (_, i) => ({ id: `N${i + 1}`, st: i < 3 ? "PASS" : i < 6 ? "WORKING" : "TODO" })) }]);
  card(h, "myrepo", "inbox", "270", { top: "질문", body: `${long} 이 질문도 길다. 어느 쪽으로 갈까?\n- A: 하나` });
  const out = w.q(["watch", "--once", "--width", "60", "--color"]);
  const lines = out.replace(/\n$/, "").split("\n");
  for (const l of lines) assert.ok(cols(l) <= 60, `${cols(l)}칸: ${l}`);
  assert.ok(lines.filter((l) => l.replace(/\x1b\[[0-9;]*m/g, "").endsWith("…")).length >= 3, out);
  assert.ok(lines.some((l) => cols(l) >= 59), "남는 칸까지 채운다");
});

test("help 와 queue 스킬 표에 q watch 한 줄이 있다", () => {
  const { q } = setup();
  assert.match(q(["help"]), /\n  q watch .*관제판/);
  const skill = fs.readFileSync(path.resolve(HERE, "../../skills/queue/SKILL.md"), "utf8");
  assert.match(skill, /^\| 관제판 \| `q watch/m);
});

test("help 는 줄기 가지를 배치로 부르지 않는다: 크루즈 [통합]·머지와 q land 가 줄기 가지라고 적는다", () => {
  const { q } = setup();
  const help = q(["help"]);
  assert.match(help, /\[통합\]은 줄기 가지 카드면 ack/);
  assert.match(help, /확인함인 줄기 가지 카드는 q pr --run 뒤 q land/);
  assert.doesNotMatch(help, /배치/);
});

test("log 는 도는 일꾼이 없으면 카드의 마지막 일꾼 터미널 화면을 보인다", () => {
  const w = watchSetup();
  card(w.home(), "a", "inbox", "010", { top: "답", body: "하고 있니?" });
  w.run(w.home(), "a", "010", { session: "q-a-010", terminal: "t9" });
  w.hcTerm("t9", { state: "finished", exit_code: 1, screen: "Codex error: The usage limit has been reached\n" });
  assert.match(w.q(["log", "a/010"]), /Codex error: The usage limit has been reached/);
});

// ---------- 일꾼 차례 ----------
// 주인이 답해 일꾼이 이어 하는 「나에게」 카드: 맨 위가 답이고 그 아래 앞 결과가 있다. 답하는 실행(talk)의 터미널을 term 에 둔다.
// result 가 null 이면 앞 결과가 없다. state 가 live 가 아니면 일꾼이 끝났다.
function answered(w, h, q, id, { title = `카드 ${id}`, result = OK_BODY, due = null, terminal = `${q}-${id}`, state = "live", min = 5 } = {}) {
  for (const s of ["todo", "inbox", "done", ".run"]) fs.mkdirSync(path.join(h, q, s), { recursive: true });
  const prev = result ? `## 결과 · 2026-11-26 09:00\n\n${result}\n\n` : "";
  const file = path.join(h, q, "inbox", `${id}-c.md`);
  fs.writeFileSync(file, `# ${title}\n\n## 답 · 2026-11-26 10:00\n\n더 해 줘\n\n${prev}리포: z/${q}\n\n## 완료 조건\n- [ ] 된다\n${due ? `\n## 마감\n${due}\n` : ""}`);
  const at = Date.now() - min * 60000 - 5000;
  w.run(h, q, id, { session: `q-${q}-${id}`, terminal, launches: 2, talk: { terminal, at } });
  w.hcTerm(terminal, { state, created_ms: at, ...(state === "live" ? {} : { finished_ms: Date.now(), exit_code: 0 }) });
  return file;
}
const PR_BODY = `${OK_BODY}\nPR: https://github.com/z/a/pull/1`;
const refs = (cs) => cs.map((c) => `${c.queue}/${c.id}`);
// 카드마다 [자리, 까닭] 이나 「일꾼 차례」.
const places = (b) => Object.fromEntries([...b.cards.filter((c) => c.id).map((c) => [`${c.queue}/${c.id}`, [c.slot, c.reason]]), ...b.worker_turn_cards.map((c) => [`${c.queue}/${c.id}`, "일꾼 차례"])]);

test("brief 일꾼 차례: 주인이 답해 일꾼이 이어 하는 「나에게」 카드는 top 에 없고 worker_turn 에 센다. 증거 없음·PR 카드도 같다", () => {
  const w = watchSetup();
  const h = w.home();
  answered(w, h, "a", "010", { result: "됐다" });      // 앞 결과는 증거 없음(자리 4)
  answered(w, h, "a", "020", { result: PR_BODY });     // 앞 결과는 PR(자리 5)
  answered(w, h, "a", "030");                          // 앞 결과는 나에게(자리 7)
  answered(w, h, "a", "040", { state: "finished" });   // 일꾼이 끝났다
  card(h, "a", "inbox", "050", { at: "2026-11-26 09:00" });
  // Q_CAP 5 로 나에게 5장을 꽉 찬 큐로 본다. 꽉 찬 큐 줄에도 일꾼 차례 카드는 없다.
  const full = JSON.parse(w.q(["brief", "--json"], "", { Q_CAP: "5" }));
  assert.deepEqual(full.top.map((c) => [c.slot, c.title, c.ids]), [[6, "나에게 5/5", ["040", "050"]]]);
  assert.equal(full.worker_turn, 3);
  // 기본 기준(10장)이면 꽉 차지 않았다.
  const b = JSON.parse(w.q(["brief", "--json"]));
  assert.equal(b.worker_turn, 3);
  assert.deepEqual(refs(b.worker_turn_cards), ["a/010", "a/020", "a/030"]);
  assert.deepEqual(b.worker_turn_cards.map((c) => [c.machine, c.title]), [[SELF, "카드 010"], [SELF, "카드 020"], [SELF, "카드 030"]]);
  assert.deepEqual(refs(b.top), ["a/050", "a/040"], "일꾼이 없거나 끝난 카드만 남는다");
  assert.deepEqual(refs(b.cards), refs(b.top));
  assert.equal(b.rest, 0, "일꾼 차례는 나머지 수에 들지 않는다");
  const text = w.q(["brief"]);
  assert.match(text, /\n나머지 0개\n일꾼 차례 3개 \(a\/010, a\/020, a\/030\)\n/);
});

test("나에게 10장인 큐: ls 는 「나에게 10/10 [나에게 꽉 참]」, brief·관제판은 「[나에게 꽉 참] 큐 나에게 10/10」이다. 9장인 큐는 「나에게 9/10」만 보인다", () => {
  const w = watchSetup();
  const h = w.home();
  for (const id of nums(10)) card(h, "full", "inbox", id);
  for (const id of nums(9)) card(h, "nine", "inbox", id);
  assert.equal(w.snap().cap, 10);
  const ls = w.q(["ls"]);
  assert.match(ls, /^■ full  나에게 10\/10 \[나에게 꽉 참\]$/m, ls);
  assert.match(ls, /^■ nine  나에게 9\/10$/m, ls);
  const brief = w.q(["brief"]);
  assert.match(brief, /^1\. \[나에게 꽉 참\] full 나에게 10\/10 \(010, 020, 030, 040, 050, 060, 070, 080, 090, 100\) · /m, brief);
  assert.doesNotMatch(brief, /\[나에게 꽉 참\] nine/, brief);
  const out = w.text();
  assert.match(out, /^1 \[나에게 꽉 참\] full 나에게 10\/10$/m, out);
  assert.match(out, /^ +010, 020, 030, 040, 050, 060, 070, 080, 090, 100 · 새 일을 시작하지 않는다$/m, out);
  assert.doesNotMatch(out, /\[나에게 꽉 참\] nine/, out);
});

test("brief 일꾼 차례: 일꾼이 결과·질문을 내거나 결과 없이 끝나면 그 카드가 원래 자리로 돌아온다", () => {
  const w = watchSetup();
  const h = w.home();
  answered(w, h, "a", "010", { result: "됐다" });
  answered(w, h, "a", "020", { result: PR_BODY });
  answered(w, h, "a", "030");
  const brief = () => JSON.parse(w.q(["brief", "--json"]));
  assert.deepEqual(places(brief()), { "a/010": "일꾼 차례", "a/020": "일꾼 차례", "a/030": "일꾼 차례" });
  // 010: 결과 없이 끝났다. 020: 결과를 냈다. 터미널은 아직 끝말을 쓰는 중이다. 030: 질문을 냈다.
  w.hcTerm("a-010", { state: "finished", created_ms: Date.now() - 60000, finished_ms: Date.now(), exit_code: 0 });
  w.q(["done", "a/020"], PR_BODY);
  w.q(["ask", "a/030"], "### 고르기\n어느 쪽?\n- A: 하나\n- B: 둘");
  const b = brief();
  assert.deepEqual(places(b), { "a/010": [4, "증거 없음"], "a/020": [5, "PR"], "a/030": [1, "질문"] });
  assert.equal(b.worker_turn, 0);
  assert.deepEqual(refs(b.top), ["a/030", "a/010", "a/020"]);
});

test("brief 일꾼 차례: 마감이 지났거나 48시간 안인 카드도 일꾼이 돌면 top 에 없고 worker_turn 에 센다", () => {
  const w = watchSetup();
  const h = w.home();
  answered(w, h, "a", "010", { due: KST(5 * H), result: "됐다" });
  answered(w, h, "a", "020", { due: KST(-2 * H) });
  answered(w, h, "a", "030", { due: KST(60 * H) });
  const b = JSON.parse(w.q(["brief", "--json"]));
  assert.deepEqual(refs(b.top), []);
  assert.deepEqual([b.worker_turn, refs(b.worker_turn_cards)], [3, ["a/010", "a/020", "a/030"]]);
  assert.match(w.q(["brief"]), /\n일꾼 차례 3개 \(a\/010, a\/020, a\/030\)\n/);
});

test("brief 일꾼 차례: 다른 기기와 옛 q 기기(--watch 모름) 카드에도 같다. 일꾼이 끝나면 그 기기 카드가 돌아온다", () => {
  const w = watchSetup({ machines: [{ name: "far", term: true }, { name: "old", old: true, term: true }] });
  answered(w, w.home("far"), "b", "150", { terminal: "far-t1" });
  answered(w, w.home("old"), "c", "120", { terminal: "old-t1" });
  answered(w, w.home("old"), "c", "130", { terminal: "old-t2", result: "됐다" });
  card(w.home("far"), "b", "inbox", "160");
  const b = JSON.parse(w.q(["brief", "--json"]));
  assert.deepEqual(b.machines.failed, []);
  assert.deepEqual(b.worker_turn_cards.map((c) => [c.machine, `${c.queue}/${c.id}`]).sort(), [["far", "b/150"], ["old", "c/120"], ["old", "c/130"]]);
  assert.deepEqual(b.top.map((c) => [c.machine, `${c.queue}/${c.id}`]), [["far", "b/160"]]);
  // 관제판은 기기마다 --watch 로 읽고, 옛 q 기기는 --watch 없이 다시 읽는다. 같은 규칙이다.
  const m = w.watch();
  assert.equal(m.turn, 3);
  assert.deepEqual(m.workers.filter((x) => x.turn).map((x) => [x.machine, `${x.queue}/${x.id}`, x.known]).sort(), [["far", "b/150", true], ["old", "c/120", false], ["old", "c/130", false]]);
  w.hcTerm("old-t2", { state: "finished", created_ms: Date.now() - 60000, finished_ms: Date.now(), exit_code: 0 });
  const after = JSON.parse(w.q(["brief", "--json"]));
  assert.deepEqual(after.top.map((c) => [c.machine, `${c.queue}/${c.id}`, c.slot, c.reason]), [["old", "c/130", 4, "증거 없음"], ["far", "b/160", 7, "나에게"]]);
  assert.equal(after.worker_turn, 2);
});

test("watch 일꾼 차례: 머리 줄은 「지금 볼 것 N · 일꾼 차례 M」이고, 일꾼 차례 카드의 일꾼 줄에 [나에게]가 붙는다", () => {
  // 시안 장면: 「나에게」 넷이 모두 일꾼이 답하는 중이다. 둘은 옛 q 기기 카드다.
  const w = watchSetup({ machines: [{ name: "old", old: true, term: true }] });
  const h = w.home();
  answered(w, h, "myrepo", "150", { title: "시험 서버가 매일 밤 레시피 사진을 받아 온다", result: "됐다", min: 18 });
  answered(w, h, "myrepo", "270", { title: "알림 메일이 실제로 간다", min: 3 });
  answered(w, w.home("old"), "myrepo", "120", { title: "사진 받기 시험 실패", terminal: "old-120" });
  answered(w, w.home("old"), "myrepo", "130", { title: "사진 받기 실패 둘", terminal: "old-130" });
  const m = w.watch();
  assert.deepEqual([m.top.length, m.turn, m.rest], [0, 4, 0]);
  const out = w.text();
  assert.match(out, /\n지금 볼 것 0 · 일꾼 차례 4\n  주인이 할 일 없음 · 「나에게」 4장은 일꾼이 답하는 중\n\n일꾼 4\n/);
  assert.match(out, /\n● myrepo\/150 · 18분 · 답하는 중 \[나에게\] · 시험 서버가 매일 밤 레시피 사진을 받아 온다\n/);
  assert.match(out, /\n● myrepo\/120 · \?분 · 답하는 중 \[나에게\] · 사진 받기 시험 실패 · old\n  지금: 모름 \(그 기기 q 가 옛 판\)\n/);
  assert.equal(out.match(/\[나에게\]/g).length, 4);
  assert.match(w.text(["--color"]), /답하는 중 \x1b\[34m\[나에게\]\x1b\[0m · /);

  // 섞인 장면: 질문 카드, 마감 자리에 남는 일꾼 차례 카드, 일꾼 차례 카드, 하는 중인 할 일.
  const v = watchSetup();
  const g = v.home();
  card(g, "a", "inbox", "010", { top: "질문", body: "어느 쪽?\n- A: 하나" });
  answered(v, g, "a", "020", { due: KST(5 * H) });
  answered(v, g, "a", "030");
  card(g, "a", "todo", "040", { top: null });
  v.run(g, "a", "040", { session: "q-a-040", terminal: "t40", launches: 1 }, { terminal: "t40", started: Date.now() - 60000 });
  v.hcTerm("t40", { state: "live", created_ms: Date.now() - 60000 });
  const out2 = v.text();
  assert.match(out2, /\n지금 볼 것 1 · 일꾼 차례 2 · 나머지 1\n1 \[질문\] a\/010 카드 010\n.*\n\n일꾼 3\n/);
  assert.doesNotMatch(out2, /주인이 할 일 없음/);
  assert.match(out2, /\n● a\/020 · 5분 · 답하는 중 \[나에게\] · 카드 020\n/, "마감이 있어도 일꾼 차례면 [나에게]가 붙는다");
  assert.match(out2, /\n● a\/030 · 5분 · 답하는 중 \[나에게\] · 카드 030\n/);
  assert.match(out2, /\n● a\/040 · 1분 · 카드 040\n/);
  assert.equal(out2.match(/\[나에게\]/g).length, 2);
});

test("brief 일꾼 차례: 큐 창 PR 단추의 「PR 올림」 답은 주인의 답이 아니다. 일꾼이 끝말을 쓰는 중에 올려도 카드는 자리에 남는다", () => {
  const w = watchSetup();
  const h = w.home();
  // 010: 답하는 일꾼이 결과를 냈고 아직 떠 있다. 020: 큐 일꾼이 할 일에서 결과를 냈고 아직 떠 있다.
  const f1 = answered(w, h, "a", "010");
  w.q(["done", "a/010"], PR_BODY);
  const f2 = card(h, "a", "inbox", "020", { body: PR_BODY });
  w.run(h, "a", "020", { session: "q-a-020", terminal: "t20", launches: 1 }, { terminal: "t20", started: Date.now() - 60000 });
  w.hcTerm("t20", { state: "live", created_ms: Date.now() - 60000 });
  // 주인이 큐 창에서 「PR 올리기」를 눌렀다. q pr --run 은 맨 위에 「PR 올림」 답을 남긴다.
  for (const f of [f1, f2]) fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^(# .*\n)/, "$1\n## 답 · 2026-11-30 15:00\n\nPR 올림: https://github.com/z/a/pull/1\n"));
  const b = JSON.parse(w.q(["brief", "--json"]));
  assert.deepEqual([b.worker_turn, places(b)], [0, { "a/010": [5, "PR"], "a/020": [5, "PR"] }]);
  const m = w.watch();
  assert.deepEqual([m.turn, refs(m.top).sort()], [0, ["a/010", "a/020"]], "관제판(live)도 같다");
});

// q ls 글 출력의 카드 표시. 번호 → 「[…]」, 표시가 없으면 빈 글.
const marks = (text) => Object.fromEntries(text.split("\n").map((l) => l.match(/^ {4}(\d{3}) (\[[^\]]+\])?/)).filter(Boolean).map((m) => [m[1], m[2] ?? ""]));

test("ls 일꾼 차례: 맨 위가 답인 카드에 [결과]를 붙이지 않는다. 일꾼이 돌면 [일꾼 차례], 아니면 아래 결과가 있을 때만 [결과]다", () => {
  const w = watchSetup();
  const h = w.home();
  answered(w, h, "a", "010");                                   // 앞 결과가 있고 일꾼이 돈다
  answered(w, h, "a", "020", { result: null });                 // 앞 결과 없이 일꾼이 돈다(질문에 답함)
  answered(w, h, "a", "030", { state: "finished" });            // 일꾼이 말로만 답하고 끝났다. 앞 결과가 남는다
  answered(w, h, "a", "040", { result: null, state: "finished" }); // 일꾼이 끝났고 앞 결과가 없다
  card(h, "a", "inbox", "050");                                 // 맨 위가 결과
  card(h, "a", "inbox", "060", { top: "질문", body: QBODY });   // 맨 위가 질문
  const f = answered(w, h, "a", "070");                        // 일꾼이 떠 있지만 맨 위는 PR 단추가 남긴 「PR 올림」
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("더 해 줘", "PR 올림: https://github.com/z/a/pull/1"));
  const text = w.q(["ls"]);
  assert.deepEqual(marks(text), { "010": "[일꾼 차례]", "020": "[일꾼 차례]", "030": "[결과]", "040": "", "050": "[결과]", "060": "[질문]", "070": "[결과]" }, text);
});

// ---------- 칸·키 관제판 ----------
// 시험용 터미널: python3 pty 로 q watch 를 띄우고 키를 보낸다. 화면은 커서 이동(CSI H)과 줄 쓰기만 흉내 내어 줄마다 모은다.
// 걸음: wait(글이 보일 때까지) · gone(사라질 때까지) · keys(보내고 조용해질 때까지) · sleep · snap(지금 화면) · rm(파일 지우기) · write(파일을 쓰고 expect 가 보이기까지 잰다).
const PTY = String.raw`
import os, sys, json, time, pty, select, fcntl, termios, struct, re, codecs, subprocess
cfg = json.loads(sys.stdin.read())
R, C = cfg["rows"], cfg["cols"]
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", R, C, 0, 0))
    os.execve(cfg["argv"][0], cfg["argv"], cfg["env"])
dec = codecs.getincrementaldecoder("utf-8")("replace")
screen, cur, pend, raw = {}, [1, 1], [""], []
CSI = re.compile(r"\x1b\[([0-9;?]*)([@-~])")
SGR = re.compile(r"\x1b\[[0-9;]*m")
OSC = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
def feed(text):
    s = pend[0] + text; pend[0] = ""; i = 0
    while i < len(s):
        ch = s[i]
        if ch == "\x1b":
            if s[i:i+2] == "\x1b]":
                om = OSC.match(s, i)
                if not om: pend[0] = s[i:]; return
                i = om.end(); continue
            m = CSI.match(s, i)
            if not m:
                if re.fullmatch(r"\x1b(\[[0-9;?]*)?", s[i:]): pend[0] = s[i:]; return
                i += 1; continue
            p, f = m.group(1), m.group(2)
            if f == "H":
                a = (p or "").split(";")
                cur[0] = int(a[0]) if a[0] else 1
                cur[1] = int(a[1]) if len(a) > 1 and a[1] else 1
                if cur[1] == 1: screen[cur[0]] = ""
            elif f == "J" and p == "2": screen.clear()
            elif f == "m": screen[cur[0]] = screen.get(cur[0], "") + m.group(0)
            i = m.end(); continue
        if ch == "\n": cur[0] += 1; screen[cur[0]] = ""; i += 1; continue
        if ch == "\r": i += 1; continue
        screen[cur[0]] = screen.get(cur[0], "") + ch; i += 1
def rawlines(): return [screen.get(r, "") for r in range(1, max([R] + list(screen.keys())) + 1)]
def plain(): return [SGR.sub("", l) for l in rawlines()]
last, done = [time.time()], [False]
def pump(t):
    if done[0]: time.sleep(t); return False
    r, _, _ = select.select([fd], [], [], t)
    if not r: return False
    try: data = os.read(fd, 65536)
    except OSError: data = b""
    if not data: done[0] = True; return False
    s = dec.decode(data); raw.append(s); feed(s); last[0] = time.time(); return True
def settle(quiet, limit):
    end = time.time() + limit
    while time.time() < end and not done[0]:
        if not pump(quiet) and time.time() - last[0] >= quiet: return
def seen(text): return text in "\n".join(plain())
def wait(text, limit, want=True):
    end = time.time() + limit
    while time.time() < end:
        if seen(text) == want: return True
        pump(0.03)
    return seen(text) == want
out = {"snaps": {}, "errors": [], "times": {}}
for st in cfg["steps"]:
    if "wait" in st:
        if not wait(st["wait"], st.get("timeout", 10)): out["errors"].append("wait " + st["wait"] + ":\n" + "\n".join(plain()))
        settle(0.3, 3)
    elif "gone" in st:
        if not wait(st["gone"], st.get("timeout", 10), False): out["errors"].append("gone " + st["gone"] + ":\n" + "\n".join(plain()))
        settle(0.3, 3)
    elif "keys" in st:
        try: os.write(fd, st["keys"].encode())
        except OSError: done[0] = True
        settle(st.get("quiet", 0.35), st.get("limit", 5))
    elif "sleep" in st:
        end = time.time() + st["sleep"]
        while time.time() < end: pump(0.03)
    elif "snap" in st:
        out["snaps"][st["snap"]] = {"plain": plain(), "raw": rawlines()}
    elif "rm" in st:
        os.remove(st["rm"])
    elif "sh" in st:
        r = subprocess.run(st["sh"], shell=True, env=cfg["env"], capture_output=True, text=True)
        if r.returncode != 0: out["errors"].append("sh " + st["sh"] + ":\n" + r.stdout + r.stderr)
        settle(0.3, 3)
    elif "write" in st:
        settle(0.3, 3)
        with open(st["write"], "w") as f: f.write(st["text"])
        t0 = time.time(); ok = wait(st["expect"], st.get("timeout", 10))
        out["times"][st.get("name", st["write"])] = (time.time() - t0) if ok else None
if not done[0]:
    try: os.write(fd, b"\x03"); settle(0.2, 3)
    except OSError: pass
code = None
for _ in range(100):
    p, status = os.waitpid(pid, os.WNOHANG)
    if p: code = os.waitstatus_to_exitcode(status); break
    pump(0.03)
else:
    os.kill(pid, 9); os.waitpid(pid, 0); code = "killed"
out["exit"] = code
out["final"] = {"plain": plain(), "raw": rawlines()}
out["output"] = "".join(raw) if cfg.get("output") else None
print(json.dumps(out))
`;
// 가짜 term: 기기·터미널·exec·keys·run. exec --on 은 그 기기 집으로 sh -c 를 돌리고 PATH 의 q 가 이 q.mjs 다.
// 기기의 down 파일이 있으면 그 기기는 닿지 않고, slow 파일이 있으면 1.5초 늦게 답한다. 부른 것은 Q_FAKE_LOG 에 줄마다 남는다.
const FAKE_TERM_TUI = `#!/usr/bin/env node
const fs = require("fs"); const path = require("path"); const { spawnSync } = require("child_process");
const s = JSON.parse(fs.readFileSync(process.env.Q_FAKE_STATE, "utf8"));
const [cmd, ...a] = process.argv.slice(2);
const log = (x) => fs.appendFileSync(process.env.Q_FAKE_LOG, JSON.stringify({ from: process.env.Q_FAKE_ON ?? null, ...x }) + "\\n");
const out = (v) => { process.stdout.write(JSON.stringify(v) + "\\n"); process.exit(0); };
if (cmd === "machines") out({ machines: (s.machines ?? []).map((m) => ({ name: m.name, state: m.state ?? "connected" })) });
if (cmd === "exec" && a[0] === "--on") {
  const m = (s.machines ?? []).find((x) => x.name === a[1]);
  const line = a.at(-1);
  log({ cmd: "exec", on: a[1], line });
  if (!m || !m.home || fs.existsSync(m.home + ".down")) { process.stderr.write("connection refused\\n"); process.exit(255); }
  if (fs.existsSync(m.home + ".slow") && !/ls --json/.test(line)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  const r = spawnSync("sh", ["-c", line], { env: { ...process.env, PATH: process.env.Q_FAKE_BIN + ":" + process.env.PATH, Q_HOME: m.home, Q_FAKE_ON: m.name }, input: a.includes("-i") ? fs.readFileSync(0) : "", encoding: "utf8" });
  process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? ""); process.exit(r.status ?? 1);
}
// ls(이 기기만)와 send 는 진짜 term.mjs 가 가짜 rex(TERM_REX)로 한다.
if ((cmd === "ls" && !a.includes("--all-machines")) || cmd === "send") {
  const r = spawnSync(process.execPath, [process.env.Q_FAKE_TERM_MJS, cmd, ...a], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
if (cmd === "ls") out({ machines: s.ls_machines ?? [], terminals: s.ls_terms ?? [] });
if (cmd === "run") { log({ cmd: "run", labels: a.filter((x, j) => a[j - 1] === "--label") }); out({ address: "tr" + Date.now() }); }
if (cmd === "keys") { log({ cmd: "keys", t: a[0], keys: a.slice(1) }); out({ status: null, turn: 0 }); }
const t = (s.terms ?? {})[a[0]];
if (cmd === "get") { if (!t) process.exit(3); out({ address: a[0], labels: {}, exit_code: null, ...t }); }
if (cmd === "read") { if (!t) process.exit(1); process.stdout.write(t.screen ?? ""); process.exit(0); }
process.exit(1);
`;
// 가짜 Rex: 관제판의 c 키는 진짜 term.mjs 가 이 가짜 rex 를 부른다. 내 블록은 REX_BLOCK 의 bW 이고 창은 window:w1 이다.
const FAKE_REX = path.join(path.dirname(Q), "..", "term", "testdata", "fake-rex.mjs");
const ME_BLOCK = "block:0000-bW";
function tuiSetup({ machines = [] } = {}) {
  const w = setup();
  const bin = path.join(w.dir, "bin");
  fs.mkdirSync(bin);
  const put = (p, text) => { fs.writeFileSync(p, text); fs.chmodSync(p, 0o755); };
  put(path.join(w.dir, "term-tui"), FAKE_TERM_TUI);
  put(path.join(bin, "q"), `#!/bin/sh\nexec "${process.execPath}" "${Q}" "$@"\n`);
  const ms = machines.map((m) => ({ ...m, home: m.home === null ? null : path.join(w.dir, `home-${m.name}`) }));
  const state = { machines: ms, ls_machines: [], ls_terms: [], terms: {} };
  const save = () => fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify(state));
  save();
  Object.assign(w.env, { Q_TERM: path.join(w.dir, "term-tui"), Q_FAKE_TERM_MJS: path.join(path.dirname(Q), "..", "term", "term.mjs"), Q_FAKE_BIN: bin, Q_FAKE_LOG: path.join(w.dir, "calls.jsonl"),
    TERM_REX: FAKE_REX, FAKE_REX_WORLD: path.join(w.dir, "rex.json"), FAKE_REX_LOG: path.join(w.dir, "rex.jsonl"), TERM_MACHINE: "mac",
    TERM_MACHINES_FILE: path.join(w.dir, "machines.txt"), REX_BLOCK: ME_BLOCK, Q_PI_SESSIONS: path.join(w.dir, "sessions"), Q_GH: "/nonexistent/gh", TERM: "xterm-256color" });
  delete w.env.NO_COLOR;
  const home = (name) => (name ? ms.find((m) => m.name === name).home : w.env.Q_HOME);
  const calls = () => (fs.existsSync(w.env.Q_FAKE_LOG) ? fs.readFileSync(w.env.Q_FAKE_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const pty = (steps, { cols: c = 140, rows = 40, args = [], env = {}, output = false } = {}) => {
    const py = path.join(w.dir, "drive_tui.py");
    fs.writeFileSync(py, PTY);
    const e = Object.fromEntries(Object.entries({ ...w.env, ...env }).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    const r = JSON.parse(execFileSync("python3", [py], { input: JSON.stringify({ rows, cols: c, argv: [process.execPath, Q, "watch", "--v1", "--every", "60", ...args], env: e, steps, output }), encoding: "utf8", timeout: 90000, maxBuffer: 64 * 1024 * 1024 }));
    // Q_TUI_DUMP=<파일> 이면 찍은 화면을 그 파일에 더한다. 시험을 고칠 때 본다.
    if (process.env.Q_TUI_DUMP) for (const [k, v] of Object.entries({ ...r.snaps, final: r.final })) fs.appendFileSync(process.env.Q_TUI_DUMP, `=== ${k}\n${v.plain.join("\n")}\n`);
    assert.deepEqual(r.errors, [], r.errors.join("\n\n"));
    return r;
  };
  return { ...w, home, state, save, calls, pty };
}
// 가짜 bot(Q_BOT): 받은 인자를 남긴다. <dir>/agents/chief 가 없으면 dm 은 「받을 봇이 없다」로 실패하고 new 가 그 폴더를 만든다.
// dm --json 은 <botLog>.sent 대로 sent 를 낸다. <botLog>.fail 이 있으면 그 글로 실패한다.
function fakeBot(w) {
  const botLog = path.join(w.dir, "bot.jsonl"), home = path.join(w.dir, "agents", "chief"), bin = path.join(w.dir, "fake-bot");
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(botLog)}, JSON.stringify(a) + "\\n");
if (fs.existsSync(${JSON.stringify(botLog + ".fail")})) { console.error(fs.readFileSync(${JSON.stringify(botLog + ".fail")}, "utf8")); process.exit(1); }
if (a[0] === "new") { fs.mkdirSync(${JSON.stringify(home)}, { recursive: true }); console.log(${JSON.stringify(home)}); process.exit(0); }
if (a[0] === "set") process.exit(0);
if (a[0] === "chat") {
  if (!fs.existsSync(${JSON.stringify(home)})) { console.error("bot: 봇이 없다: chief"); process.exit(1); }
  const f = ${JSON.stringify(botLog + ".chat")};
  console.log(JSON.stringify({ items: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [] })); process.exit(0);
}
if (!fs.existsSync(${JSON.stringify(home)})) { console.error("bot: 받을 봇이 없다: chief. \`bot list\` 로 본다."); process.exit(1); }
const sent = fs.existsSync(${JSON.stringify(botLog + ".sent")}) ? fs.readFileSync(${JSON.stringify(botLog + ".sent")}, "utf8").trim() === "true" : true;
console.log(JSON.stringify({ n: 1, sent }));
`);
  fs.chmodSync(bin, 0o755);
  w.env.Q_BOT = bin;
  return { botLog, home, calls: () => fs.readFileSync(botLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) };
}
const screen = (s) => s.plain.join("\n");
// 판 줄의 왼쪽(목록)과 오른쪽(고른 카드·대화·입력줄). 가르는 줄은 판 사이 첫 「│」다. 크게 보거나 좁은 창은 한쪽뿐이다.
// 목록의 큐·줄기 묶음 줄은 앞에 「│ 」가 있다(dotagents/040). 그 앞자리를 건너뛰고 찾는다.
const LIST_LEAD = /^(?:\x1b\[[0-9;]*m)*[ ›](?:\x1b\[[0-9;]*m|│ )*/;
const paneAt = (l) => l.indexOf("│", (l.match(LIST_LEAD) ?? [""])[0].length);
const leftOf = (l) => { const i = paneAt(l); return i < 0 ? l : l.slice(0, i); };
// 모달 상자 줄은 상자 안 글이다. 왼쪽 테두리는 줄의 첫 「┃」, 오른쪽 테두리는 마지막 「┃」다(안쪽 점검 상자도 「┃」를 쓴다).
const inModal = (l) => l.slice(l.indexOf("┃") + 2, l.lastIndexOf("┃") - 1);
const rightOf = (l) => { if (l.includes("┃")) return inModal(l); const i = paneAt(l); return i < 0 ? l : l.slice(i + 2); };
// Enter 로 연 모달 상자 안 줄(색을 뗀 글). 상자 머리는 「┏━ ▶ <무엇> · Esc 닫기 ━」다. 상자가 없으면 null 이다.
const modalTop = (s) => s.plain.findIndex((l) => /^[^┃]*┏━ ▶ .* · Esc 닫기 ━/.test(l));
const modalOf = (s) => {
  const top = modalTop(s);
  if (top < 0) return null;
  const out = [];
  for (let i = top + 1; i < s.plain.length && s.plain[i].includes("┃"); i++) out.push(inModal(s.plain[i]));
  return out;
};
// modalOf 의 k 번째 줄의 색 코드가 든 화면 줄. pty 찍기는 raw, boardOf 는 screen 이다.
const modalRaw = (s, k) => (s.raw ?? s.screen)[modalTop(s) + 1 + k];
// 목록 줄: 「 ● 이름   번호 」. 색이 없으면 점 자리가 무리 이름이고 고른 줄 앞은 「›」다.
// 번호 뒤 꼬리(「하는 중 N분」·「NNN 기다림」)가 있으면 tail 이다.
// 큐 묶음 안 카드 줄은 앞에 「│ 」가 하나(줄기 묶음 안이면 둘) 있다. level 이 그 수다.
const LIST_ROW = /^([ ›])((?:│ )*)(●|오류|내 차례|일꾼|기다림|끝) +(.+?) {2,}(\S+(?: · \S+)?)(?: {2}(하는 중(?: \d+분)?|\S+ 기다림))? *$/;
const listOf = (s) => s.plain.slice(1).map((l, i) => [leftOf(l).match(LIST_ROW), i + 1]).filter(([m]) => m)
  .map(([m, row]) => ({ sel: m[1] === "›", level: m[2].length / 2, mark: m[3], name: m[4], num: m[5], tail: m[6] ?? null, row }));
// 오른쪽 판 첫 줄(고른 카드의 「큐/번호 제목」)과 맨 아래 입력줄.
const headOf = (s) => (modalOf(s)?.[0] ?? rightOf(s.plain[1])).trimEnd();
const inputOf = (s) => (modalOf(s)?.at(-1) ?? rightOf(s.plain.at(-1))).trimEnd();
const fileHash = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const dirHash = (d) => {
  const sum = crypto.createHash("sha256");
  const walk = (x) => { for (const n of fs.readdirSync(x).sort()) { const p = path.join(x, n); sum.update(p); if (fs.statSync(p).isDirectory()) walk(p); else sum.update(fs.readFileSync(p)); } };
  walk(d);
  return sum.digest("hex");
};
const QBODY = "### 진행\n이 제안을 진행할까?\n- A: 진행한다 · 할 일로 보낸다\n- B: 하지 않는다 · 끝으로 보낸다 (끝)";

test("관제판 목록: 카드 한 장이 한 줄(점·짧은 이름·흐린 번호)이고 칸 제목이 없다. j/k·gg·G·z 가 움직이고 고른 줄만 반전(Q_WATCH_SELECT=254 면 옅은 회색 바탕)이다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "질문 카드", top: "질문", body: QBODY });
  card(h, "a", "inbox", "020", { title: "결과 카드", body: `${OK_BODY}\nPR: https://github.com/z/a/pull/7` });
  card(h, "a", "inbox", "030", { title: "증거 없는 카드", body: "됐다" });
  card(h, "a", "todo", "040", { top: null, title: "마감 카드", due: KST(-5 * H) });
  const r = w.pty([
    { wait: "질문 카드" }, { snap: "start" },
    { keys: "j" }, { snap: "j" }, { keys: "\r" }, { snap: "jo" }, { keys: "\x1b" },
    { keys: "G" }, { snap: "G" },
    { keys: "gg" }, { snap: "gg" },
    { keys: "z" }, { snap: "z" },
    { keys: "z" }, { snap: "z2" },
  ]);
  const s = r.snaps;
  for (const t of ["지금 볼 것", "멈춘 일꾼", "곧 할 것"]) assert.doesNotMatch(screen(s.start), new RegExp(t), "칸 제목이 없다");
  assert.ok(!s.start.plain.some((l) => /[┏┌┗└]/.test(l)), "칸 테두리가 없다");
  assert.match(s.start.plain[1], /^ ● 내 차례 4  ● 일꾼 0 *$/, "맨 윗줄은 범례뿐이다. 오른쪽 판이 없다");
  // 카드는 큐 묶음 「▾ a · 4장 · 내 차례 4」 아래 번호순이다(dotagents/040). 급한 정도는 점 색과 머리줄 수로 보인다.
  assert.deepEqual(listOf(s.start).map((x) => [x.name, x.num, x.level]), [["질문 카드", "010", 1], ["결과 카드", "020", 1], ["증거 없는 카드", "030", 1], ["마감 카드", "040", 1]],
    "큐 묶음 안은 번호순이다");
  assert.ok(s.start.plain.some((l) => leftOf(l).trimEnd() === " ▾ a · 4장 · 내 차례 4"), screen(s.start));
  // 고른 줄만 바탕이 있다. 다른 줄은 점 색만 있다.
  const hl = (snap) => listOf(snap).filter((x) => snap.raw[x.row].includes("\x1b[7m")).map((x) => x.name);
  assert.deepEqual(hl(s.start), ["질문 카드"]);
  assert.deepEqual(hl(s.j), ["결과 카드"], "j 는 다음 줄이다");
  assert.equal(modalOf(s.j), null, "고르기만 하면 모달이 없다");
  assert.match(headOf(s.jo), /^a\/020 결과 카드$/, "Enter 면 고른 카드가 모달로 뜬다");
  assert.deepEqual(hl(s.G), ["마감 카드"]);
  assert.deepEqual(hl(s.gg), [], "gg 는 맨 윗줄(큐 머리줄)이다");
  for (const x of listOf(s.start)) assert.match(s.start.raw[x.row], /\x1b\[33m●\x1b\[0m/, `${x.name} 점은 노랑이다`);
  assert.match(s.start.raw[listOf(s.start)[3].row], new RegExp(`\x1b\\[90m${"040"}\x1b\\[0m`), "번호는 흐리다");
  assert.match(headOf(s.z), /^a · 4장 · 내 차례 4$/, "z 도 고른 줄을 모달로 연다");
  assert.equal(listOf(s.z2).length, 4, "다시 z 면 돌아온다");
  assert.ok(!s.start.raw.some((l) => l.includes("48;5;254")), "기본은 256색 터미널이어도 반전이다");
  // Q_WATCH_SELECT=254 면 고른 줄은 옅은 회색 바탕이다.
  const grey = w.pty([{ wait: "질문 카드" }, { snap: "s" }], { env: { Q_WATCH_SELECT: "254" } }).snaps.s;
  const sel = listOf(grey).find((x) => x.name === "질문 카드");
  assert.match(grey.raw[sel.row], /\x1b\[48;5;254m/);
  assert.ok(!grey.raw.some((l) => l.includes("\x1b[7m")));
});

// 크게(z) 본 오른쪽 판의 글 줄들. 오른쪽 빈칸을 지운다.
const zoomed = (s) => (modalOf(s) ?? s.plain.slice(1)).map((l) => l.trimEnd());
const answerOf = (file) => (fs.readFileSync(file, "utf8").match(/^## 답 · [^\n]+\n\n([\s\S]*?)\n(?=\n## |\n리포:|$)/m) ?? [])[1];

test("관제판 대화: 고른 카드의 대화가 q chat 과 같은 항목 「이름 · 시각」으로 뜨고 실행 줄은 숨는다. 질문 머리줄은 노랑, 결과는 초록이다", () => {
  const w = tuiSetup();
  const h = w.home();
  const file = path.join(h, "a", "inbox", "010-c.md");
  card(h, "a", "inbox", "010", { title: "대화 카드", top: "질문", body: QBODY, at: "2026-11-26 13:37" });
  const text = fs.readFileSync(file, "utf8").replace("## 질문 · 2026-11-26 13:37", "## 질문 · 2026-11-26 13:37").replace(/\n\n리포:/, "\n\n## 답 · 2026-11-26 12:21\n\n추천안대로 진행 ㄱ\n여러 줄 답\n\n## 결과 · 2026-11-26 12:19\n\n제품 코드는 안 바꿨다\n둘째 줄\n\n리포:");
  fs.writeFileSync(file, text);
  fs.writeFileSync(path.join(h, "a", ".run", "010.json"), JSON.stringify({ session: "q-a-010", terminal: "t9" }));
  fakeSession(w.dir, "q-a-010", [
    ["10:58:00", "user", "큐 파일 하나를 맡는다. 큐 a"],
    ["10:58:10", "assistant", ["git fetch", "cd /w && npm test"]],
    ["12:21:20", "user", "주인이 말을 걸었다. 큐 a"],
    ["12:22:00", "assistant", "그 측정은 주인 몫이다.\n둘째 말"],
  ]);
  // q chat 항목마다 대화에는 머리줄 「이름 · 시각」이 하나 있다. 실행·도구 줄은 숨는다. 카드는 처음에 첫 화면이라 대화는 e 로 펼쳐 본다.
  const chat = JSON.parse(w.q(["chat", "a/010", "--json"], "", w.env));
  const hm = (t) => new Date(t).toTimeString().slice(0, 5);
  const want = chat.items.filter((x) => !["tools", "run"].includes(x.kind)).map((x) => `${{ result: "결과", answer: "나", say: "일꾼", question: "질문" }[x.kind]} · ${hm(x.at)}`);
  assert.ok(want.length >= 3, want.join("\n"));
  assert.ok(chat.items.some((x) => x.kind === "run") && chat.items.some((x) => x.kind === "tools"), "q chat 에는 실행 줄이 있다");
  const r = w.pty([{ wait: "대화 카드" }, { keys: "\r" }, { keys: "e" }, { snap: "z" }], { cols: 200, rows: 50 });
  const pane = zoomed(r.snaps.z);
  let at = -1;
  for (const l of want) {
    const i = pane.findIndex((x, k) => k > at && x.startsWith(l));
    assert.ok(i > at, `「${l}」 머리줄이 대화에 차례로 있다\n${pane.join("\n")}`);
    at = i;
  }
  assert.ok(!pane.some((l) => /┄ (일꾼 시작|답을 받아 일함)|도구 \d+번|cd \/w && npm test/.test(l)), `실행 줄은 숨는다\n${pane.join("\n")}`);
  assert.ok(pane.includes("둘째 줄") && pane.includes("여러 줄 답"), "블록의 나머지 줄도 보인다");
  assert.ok(pane.includes("- A: 진행한다 · 할 일로 보낸다") && pane.includes("- B: 하지 않는다 · 끝으로 보낸다 (끝)"), pane.join("\n"));
  // 질문 머리줄은 노랑, 결과는 초록, 나와 일꾼은 흐리다. 시각은 흐리다.
  const rawHead = (who) => modalRaw(r.snaps.z, pane.findIndex((l) => l.startsWith(`${who} · `)));
  assert.match(rawHead("질문"), /\x1b\[33m질문\x1b\[0m \x1b\[90m· \d\d:\d\d\x1b\[0m/);
  assert.match(rawHead("결과"), /\x1b\[32m결과\x1b\[0m \x1b\[90m· \d\d:\d\d\x1b\[0m/);
  assert.match(rawHead("나"), /\x1b\[90m나\x1b\[0m/, "나는 흐리다");
});

test("관제판 Ctrl+K: 카드 번호와 할 일로 거르고, 줄마다 키와 :명령이 있다. 머지는 m :pr 로 열고, 판정 기록 줄은 실행하지 않고 까닭을 보인다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "질문 카드", top: "질문", body: QBODY });
  card(h, "a", "inbox", "130", { title: "PR 카드", body: `${OK_BODY}\nPR: https://github.com/z/a/pull/169` });
  const before = dirHash(h);
  const r = w.pty([
    { wait: "PR 카드" },
    { keys: "\x0b" }, { snap: "open" },
    { keys: "130" }, { snap: "130" },
    { keys: " 판정" }, { snap: "check" },
    { keys: "\r" }, { snap: "run" },
    { keys: "\x1b" }, { snap: "closed" },
  ], { cols: 160, rows: 40 });
  const s = r.snaps;
  assert.match(screen(s.open), /Ctrl\+K › /);
  const rows130 = s["130"].plain.filter((l) => /130 /.test(l) && /[┃│]/.test(l) && !/Ctrl\+K/.test(l) && !/a\/130/.test(l)).map((l) => l.replace(/\s+/g, " "));
  const has = (re) => assert.ok(rows130.some((l) => re.test(l)), `${re}\n${rows130.join("\n")}`);
  has(/130 끝으로 보내기 o :ok 130 판정 없음/);
  has(/130 일꾼에게 답하기 a :say 130/);
  has(/130 chief에게 넘기기 c :chief 130/);
  has(/130 펼치기 Enter :open 130/);
  has(/130 머지 m :pr 130 PR #169/);
  has(/130 판정 기록 · — 관제판에서 하지 않음 · chief가 q check/);
  assert.ok(!rows130.some((l) => /010/.test(l)), "130 으로 거르면 010 줄은 없다");
  assert.match(s["130"].raw.find((l) => l.includes("130 판정 기록")), /\x1b\[90m/, "못 하는 줄은 흐리다");
  assert.match(screen(s.run), /130 판정 기록은 하지 않는다 · 관제판에서 하지 않음 · chief가 q check/);
  assert.match(screen(s.run), /Ctrl\+K › 130 판정/, "실행하지 않고 명령판에 남는다");
  assert.doesNotMatch(screen(s.closed), /Ctrl\+K › /);
  assert.equal(dirHash(h), before, "큐 파일은 그대로다");
  assert.deepEqual(w.calls().filter((c) => c.cmd !== "exec"), [], "q 명령도 term keys 도 부르지 않았다");
});

test("관제판 :명령: :ok·:say·:chief·:open 이 키와 같은 일을 한다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "130", { title: "끝낼 카드" });
  card(h, "a", "inbox", "140", { title: "답할 카드" });
  card(h, "a", "inbox", "150", { title: "넘길 카드" });
  const bot = fakeBot(w);
  fs.mkdirSync(bot.home, { recursive: true });
  const r = w.pty([
    { wait: "끝낼 카드" },
    { keys: ":ok 130" }, { snap: "typing" }, { keys: "\r" }, { wait: "a/130를 끝으로 보낼까?" }, { keys: "y" }, { wait: "a/130 끝으로 보냄" },
    { keys: ":say 140 한글로 쓴 말" }, { keys: "\r" }, { wait: "a/140 받음" }, { snap: "say" },
    { keys: ":chief 150\r" }, { wait: "chief 봇에 a/150 를 맡겼다" },
    { keys: ":open 140\r" }, { keys: "e" }, { snap: "open" },
    { keys: "\x1b:nope 1\r" }, { snap: "unknown" },
  ], { cols: 160, rows: 40 });
  const s = r.snaps;
  assert.match(inputOf(s.typing), /^❯ :ok 130$/, "명령줄은 맨 아래 입력줄이다");
  assert.ok(fs.existsSync(path.join(h, "a", "done", "130-c.md")), ":ok 는 o 처럼 확인 뒤 끝으로 보낸다");
  assert.equal(answerOf(path.join(h, "a", "inbox", "140-c.md")), "한글로 쓴 말", ":say 는 q say 로 보낸다");
  assert.match(screen(s.say), /─ a\/140 받음 · /);
  assert.match(screen(s.open), /a\/140 답할 카드[\s\S]*주인 · \d\d:\d\d ✓ \S+ 받음/);
  assert.match(bot.calls()[0].at(-1), /^a\/150 카드를 맡는다/, ":chief 는 c 처럼 chief 봇에 맡긴다");
  assert.match(headOf(s.open), /^a\/140 답할 카드/, ":open 은 Enter 처럼 모달로 연다");
  assert.match(screen(s.unknown), /모르는 명령: nope/);
});

test("관제판 a: 한글 답이 원문 그대로 「## 답」에 남고, 선택지 A/B 가 답 꼴을 채우고, (끝)은 q ok 다. Esc 는 큐 파일을 바꾸지 않는다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "질문 카드", top: "질문", body: QBODY, at: "2026-11-26 09:00" });
  card(h, "a", "inbox", "020", { title: "결과 카드", at: "2026-11-26 09:01" });
  card(h, "a", "inbox", "030", { title: "끝낼 질문", top: "질문", body: QBODY, at: "2026-11-26 09:02" });
  const before = dirHash(h);
  const esc = w.pty([{ wait: " ▾ a · " }, { keys: "a" }, { keys: "보내지 않을 글" }, { snap: "writing" }, { keys: "\x1b" }, { snap: "esc" }], { cols: 160, rows: 40 });
  assert.match(screen(esc.snaps.writing), /─ 쓰기 · Enter 보내기 · Ctrl\+J 줄 바꿈 · Esc 그만/);
  assert.match(inputOf(esc.snaps.writing), /^❯ 보내지 않을 글$/);
  assert.doesNotMatch(screen(esc.snaps.esc), /쓰기 ·/);
  assert.match(inputOf(esc.snaps.esc), /^❯ Enter 열기 · A·B 로 바로 고른다/, "Esc 면 보기 모드 키 안내로 돌아간다");
  assert.equal(dirHash(h), before, "Esc 는 큐 파일을 바꾸지 않는다");
  const said = "한글 답장입니다 — 원문 그대로 ✓ 「따옴표」 'q' $HOME";
  // 답한 카드는 자리가 바뀐다. 카드는 :open 으로 고르고 Esc 로 칸에 돌아온다.
  const r = w.pty([
    { wait: " ▾ a · " },
    { keys: ":open 010\r" }, { keys: "\x1b" }, { keys: "a" }, { keys: "A" }, { snap: "picked" }, { keys: "\r" }, { wait: "a/010 받음" },
    { keys: ":open 020\r" }, { keys: "\x1b" }, { keys: "a" }, { keys: said }, { snap: "typed" }, { keys: "\r" }, { wait: "a/020 받음" },
    { keys: ":open 030\r" }, { keys: "\x1b" }, { keys: "a" }, { keys: "B" }, { keys: "\r" }, { wait: "a/030 끝으로 보냄" },
  ], { cols: 160, rows: 40 });
  const s = r.snaps;
  assert.match(inputOf(s.picked), /^❯ - 진행: A · 진행한다$/);
  assert.equal(answerOf(path.join(h, "a", "inbox", "010-c.md")), "- 진행: A · 진행한다");
  assert.match(screen(s.typed), /❯ 한글 답장입니다/);
  assert.equal(answerOf(path.join(h, "a", "inbox", "020-c.md")), said);
  assert.ok(fs.existsSync(path.join(h, "a", "done", "030-c.md")), "(끝) 선택지는 q ok 로 끝에 간다");
  assert.equal(answerOf(path.join(h, "a", "done", "030-c.md")), "- 진행: B · 하지 않는다");
  assert.deepEqual(w.calls().filter((c) => c.cmd === "run").length, 2, "say 둘은 같은 세션을 띄우고 ok 는 띄우지 않는다");
});

test("관제판 입력줄: 보기·쓰기·확인·명령줄·명령판·키 목록·크게 볼 때 모두 맨 아래가 「❯」 입력줄이다. 질문 카드는 보기 모드 A·B 가 그 선택지를 입력줄에 채우고 Enter 로 보낸다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "질문 카드", top: "질문", body: QBODY, at: "2026-11-26 09:00" });
  card(h, "a", "inbox", "020", { title: "끝낼 질문", top: "질문", body: QBODY, at: "2026-11-26 09:01" });
  card(h, "a", "inbox", "030", { title: "결과 카드", at: "2026-11-26 09:02" });
  const before = dirHash(h);
  const look = w.pty([
    { wait: "질문 카드" }, { snap: "view" },
    { keys: "A" }, { sleep: 1 }, { snap: "filled" }, { keys: "\x1b" }, { snap: "back" },
    { keys: "o" }, { snap: "confirm" }, { keys: "n" },
    { keys: ":" }, { snap: "command" }, { keys: "\x1b" },
    { keys: "z" }, { snap: "zoom" }, { keys: "\x1b" },
    { keys: "?" }, { snap: "help" }, { keys: "\x1b" },
    { keys: "\x0b" }, { snap: "palette" }, { keys: "\x1b" },
    { keys: "G" }, { snap: "result" }, { keys: "A" }, { snap: "resultA" },
  ], { cols: 160, rows: 40 });
  const s = look.snaps;
  for (const [name, snap] of Object.entries(s)) assert.match(inputOf(snap), /^❯/, `${name}: 맨 아래가 입력줄이다(모달이면 모달 맨 아래)\n${screen(snap)}`);
  assert.equal(inputOf(s.view), "❯ Enter 열기 · A·B 로 바로 고른다 · a 로 답을 쓴다 · c chief · ? 키");
  assert.match(s.view.raw.at(-1), /\x1b\[1m❯\x1b\[0m \x1b\[90mEnter 열기 · A·B 로 바로 고른다/, "보기 모드 안내는 흐리다");
  assert.equal(inputOf(s.filled), "❯ - 진행: A · 진행한다", "A 는 선택지를 입력줄에 채운다");
  assert.match(screen(s.filled), /─ 쓰기 · Enter 보내기/);
  assert.equal(dirHash(h), before, "A 를 눌러 채우기만 하고 Esc 면 아무것도 보내지 않는다");
  assert.equal(inputOf(s.back), "❯ Enter 열기 · A·B 로 바로 고른다 · a 로 답을 쓴다 · c chief · ? 키");
  assert.equal(inputOf(s.confirm), "❯ a/010를 끝으로 보낼까? 머지 아님 · 판정 없음 · y/N");
  assert.equal(inputOf(s.command), "❯ :");
  assert.equal(inputOf(s.help), "❯ j/k 넘기기 · ?/Esc 닫기", "키 목록에서도 맨 아래는 입력줄이다");
  assert.equal(inputOf(s.palette), "❯ ↑/↓ 고르기 · Enter 실행 · Esc 닫기");
  assert.match(inputOf(s.zoom), /^❯ A·B 로 바로 고른다 · a 로 답을 쓴다 · c chief · e 펼치기 · Esc 돌아가기 · \? 키/);
  assert.equal(inputOf(s.result), "❯ Enter 열기 · a 답 · o 끝으로 · c chief · ? 키", "목록에서는 e 를 안내하지 않는다");
  assert.deepEqual(s.resultA.plain.slice(1), s.result.plain.slice(1), "질문 카드가 아니면 A 는 아무 일도 하지 않는다");
  // A 뒤 Enter 면 보낸다. (끝) 선택지(B)는 Enter 로 q ok 다.
  const r = w.pty([
    { wait: "질문 카드" }, { keys: "A" }, { keys: "\r" }, { wait: "a/010 받음" },
    { keys: ":open 020\r" }, { keys: "\x1b" }, { keys: "B" }, { snap: "end" }, { keys: "\r" }, { wait: "a/020 끝으로 보냄" },
  ], { cols: 160, rows: 40 });
  assert.equal(answerOf(path.join(h, "a", "inbox", "010-c.md")), "- 진행: A · 진행한다");
  assert.equal(inputOf(r.snaps.end), "❯ - 진행: B · 하지 않는다");
  assert.ok(fs.existsSync(path.join(h, "a", "done", "020-c.md")), "(끝) 선택지는 Enter 로 q ok 다");
  assert.equal(answerOf(path.join(h, "a", "done", "020-c.md")), "- 진행: B · 하지 않는다");
});

test("관제판 보낸 답: 보내는 중 → 받음, 못 닿는 기기는 안 보냄과 까닭, Ctrl+R 로 다시. 다른 기기 카드의 a·o 는 q --on <기기> 다", () => {
  const w = tuiSetup({ machines: [{ name: "far" }] });
  const far = w.home("far");
  card(far, "b", "inbox", "030", { title: "먼 카드 하나", at: "2026-11-26 09:00" });
  card(far, "b", "inbox", "040", { title: "먼 카드 둘", at: "2026-11-26 09:01" });
  card(far, "b", "inbox", "050", { title: "먼 카드 셋", at: "2026-11-26 09:02" });
  fs.writeFileSync(`${far}.slow`, "");
  // 답한 카드는 자리가 바뀐다. 카드는 :open 으로 고르고 Esc 로 칸에 돌아온다.
  const r = w.pty([
    { wait: "먼 카드 하나" }, { wait: "far " },
    { keys: ":open 030\r" }, { keys: "e" }, { keys: "\x1b" },
    { keys: "a" }, { keys: "먼 곳에 보낸 답" }, { keys: "\r", quiet: 0.1 }, { wait: "◌ 보내는 중", timeout: 3 }, { snap: "sending" }, { wait: "✓ far 받음" }, { snap: "got" },
    { keys: ":open 040\r" }, { keys: "e" }, { keys: "\x1b" }, { write: `${far}.down`, text: "", expect: "b/040", name: "down" },
    { keys: "a" }, { keys: "닿지 않을 답" }, { keys: "\r" }, { wait: "안 보냄 · connection refused" }, { snap: "failed" },
    { rm: `${far}.down` }, { rm: `${far}.slow` },
    { keys: "\x12" }, { wait: "✓ far 받음" }, { snap: "resent" },
    { keys: ":open 050\r" }, { keys: "\x1b" }, { keys: "o" }, { wait: "b/050를 끝으로 보낼까? 머지 아님 · 판정 없음 · y/N" }, { keys: "y" }, { wait: "b/050 끝으로 보냄" },
  ], { cols: 160, rows: 40 });
  assert.match(screen(r.snaps.sending), /주인 · \d\d:\d\d ◌ 보내는 중/);
  assert.match(screen(r.snaps.got), /주인 · \d\d:\d\d ✓ far 받음/);
  assert.match(screen(r.snaps.failed), /주인 · \d\d:\d\d × 안 보냄 · connection refused · Ctrl\+R 다시/);
  assert.match(screen(r.snaps.failed), /○ far 못 닿음/);
  assert.match(screen(r.snaps.resent), /주인 · \d\d:\d\d ✓ far 받음/);
  assert.equal(answerOf(path.join(far, "b", "inbox", "030-c.md")), "먼 곳에 보낸 답");
  assert.equal(answerOf(path.join(far, "b", "inbox", "040-c.md")), "닿지 않을 답", "Ctrl+R 은 같은 글을 다시 보낸다");
  assert.ok(fs.existsSync(path.join(far, "b", "done", "050-c.md")));
  const lines = w.calls().filter((c) => c.cmd === "exec" && !/ls --json|'chat'/.test(c.line)).map((c) => [c.on, c.line]);
  assert.deepEqual(lines, [
    // 관제판에서 보낸 답은 주인의 답이다(dotagents/210). 다른 기기 q 에도 Q_FROM 을 넘긴다.
    ["far", "'env' 'Q_FROM=owner' 'q' 'say' 'b/030' '먼 곳에 보낸 답'"],
    ["far", "'env' 'Q_FROM=owner' 'q' 'say' 'b/040' '닿지 않을 답'"],
    ["far", "'env' 'Q_FROM=owner' 'q' 'say' 'b/040' '닿지 않을 답'"],
    ["far", "'env' 'Q_FROM=owner' 'q' 'ok' 'b/050'"],
  ]);
});

// 일꾼 세션에 user 말 하나를 지금 시각으로 더한다. 관제판이 도는 동안 sh 단계로 부른다.
const ADD_RUN = `const fs = require("fs"), path = require("path");
const [dir, session, text, ago] = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });
const at = new Date(Date.now() - Number(ago ?? 0) * 1000).toISOString();
fs.appendFileSync(path.join(dir, session + ".jsonl"), JSON.stringify({ type: "message", timestamp: at, message: { role: "user", content: [{ type: "text", text }] } }) + "\\n");
`;
function runAdder(w) {
  const js = path.join(w.dir, "add_run.cjs");
  fs.writeFileSync(js, ADD_RUN);
  const dir = path.join(w.env.Q_PI_SESSIONS, "--home--");
  const add = (session, text, ago = 0) => `"${process.execPath}" "${js}" "${dir}" ${session} '${text}' ${ago}`;
  const addNow = (session, text, ago = 0) => execFileSync(process.execPath, [js, dir, session, text, String(ago)]);
  // 세션 마지막 말의 시각(HH:MM). 관제판의 「읽음」 시각과 맞춰 본다.
  const lastAt = (session) => new Date(JSON.parse(fs.readFileSync(path.join(dir, `${session}.jsonl`), "utf8").trim().split("\n").at(-1)).timestamp).toTimeString().slice(0, 5);
  const finish = (t) => `"${process.execPath}" -e 'const fs = require("fs"), p = process.env.Q_FAKE_STATE, s = JSON.parse(fs.readFileSync(p, "utf8")); s.terms.${t}.state = "finished"; fs.writeFileSync(p, JSON.stringify(s))'`;
  const tick = `"${process.execPath}" "${Q}" tick`;
  return { add, addNow, lastAt, finish, tick };
}

test("관제판 보낸 답: 보낸 뒤 세션에 큐가 띄운 첫 talk·continue 실행이 시작되면 「✓✓ 일꾼 읽음 HH:MM」이다. start·resume·앞 실행·세션 탭에 친 말은 읽음이 아니다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "말을 건 카드", at: "2026-11-26 09:00" });
  card(h, "a", "inbox", "020", { title: "계속하는 카드", at: "2026-11-26 09:01" });
  const s = runAdder(w);
  s.addNow("q-a-010", "주인이 말을 걸었다. 큐 a · 번호 010", 600);
  const r = w.pty([
    { wait: " ▾ a · " },
    { keys: ":open 010\r" }, { keys: "e" }, { keys: "\x1b" }, { keys: "a" }, { keys: "말로 읽힐 답" }, { keys: "\r" }, { wait: "a/010 받음" },
    { sh: s.add("q-a-010", "세션 탭에서 친 말") }, { sh: s.add("q-a-010", "이어서 한다. 큐 a · 번호 010") }, { sh: s.add("q-a-010", "큐 파일 하나를 맡는다. 큐 a · 번호 010") },
    { sleep: 3 }, { snap: "got" },
    { sh: s.add("q-a-010", "주인이 말을 걸었다. 큐 a · 번호 010") }, { wait: "✓✓ 일꾼 읽음", timeout: 6 }, { snap: "talk" },
    { keys: ":open 020\r" }, { keys: "e" }, { keys: "\x1b" }, { keys: "a" }, { keys: "계속에 읽힐 답" }, { keys: "\r" }, { wait: "a/020 받음" }, { sleep: 2.5 }, { snap: "got2" },
    { sh: s.add("q-a-020", "계속한다. 큐 a · 번호 020") }, { wait: "✓✓ 일꾼 읽음", timeout: 6 }, { snap: "continue" },
  ], { cols: 160, rows: 40 });
  assert.match(screen(r.snaps.got), /주인 · \d\d:\d\d ✓ \S+ 받음/);
  assert.doesNotMatch(screen(r.snaps.got), /✓✓/, "보낸 뒤 start·resume 실행과 세션 탭에 친 말은 읽음이 아니다");
  assert.match(screen(r.snaps.talk), new RegExp(`주인 · \\d\\d:\\d\\d ✓✓ 일꾼 읽음 ${s.lastAt("q-a-010")}[^\\n]*\\n[^\\n]*말로 읽힐 답`));
  assert.doesNotMatch(screen(r.snaps.talk), /✓ \S+ 받음/, "읽으면 받음 줄이 읽음 줄로 바뀐다");
  assert.match(screen(r.snaps.got2), /주인 · \d\d:\d\d ✓ \S+ 받음[^\n]*\n[^\n]*계속에 읽힐 답/);
  assert.doesNotMatch(screen(r.snaps.got2), /✓✓/);
  assert.match(screen(r.snaps.continue), new RegExp(`주인 · \\d\\d:\\d\\d ✓✓ 일꾼 읽음 ${s.lastAt("q-a-020")}[^\\n]*\\n[^\\n]*계속에 읽힐 답`));
});

test("관제판 보낸 답: 일꾼이 도는 중에 보내 쌓인 말은 tick 이 넘겨 새 실행이 뜰 때까지 받음이다. 쌓여 있는 동안 세션에 찍힌 실행은 그 말을 읽은 실행이 아니다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "020", { title: "답하는 중인 카드", at: "2026-11-26 09:01" });
  fs.writeFileSync(path.join(h, "a", ".run", "020.json"), JSON.stringify({ session: "q-a-020", talk: { terminal: "tw1", at: Date.now() - 5000 } }));
  w.state.terms.tw1 = { state: "live" };
  w.save();
  const s = runAdder(w);
  s.addNow("q-a-020", "큐 파일 하나를 맡는다. 큐 a · 번호 020", 600);
  // 앞 답의 talk 실행은 떴지만 pi 가 아직 세션에 시작 줄을 쓰지 않았다. 그 사이에 보낸 답은 쌓이고, 시작 줄은 보낸 뒤에 찍힌다.
  // 넘긴 뒤 새 talk 는 2분 뒤로 찍어 두 실행의 HH:MM 을 가른다.
  const r = w.pty([
    { wait: " ▾ a · " },
    { keys: ":open 020\r" }, { keys: "e" }, { keys: "a" }, { keys: "쌓일 답" }, { keys: "\r" }, { wait: "a/020 받음" },
    { sh: s.add("q-a-020", "주인이 말을 걸었다. 큐 a · 번호 020") }, { sleep: 3 }, { snap: "queued" },
    { sh: s.finish("tw1") }, { sh: s.tick }, { sh: s.add("q-a-020", "주인이 말을 걸었다. 큐 a · 번호 020", -120) }, { wait: "✓✓ 일꾼 읽음", timeout: 6 }, { snap: "read" },
  ], { cols: 160, rows: 40 });
  assert.match(screen(r.snaps.queued), /┄ 보낼 말 1 · 일꾼이 지금 실행을 마치면 넘긴다[^\n]*\n[^\n]*┃ 주인 · \d\d:\d\d · 대기[^\n]*\n[^\n]*┃ 쌓일 답/, "관제판에서 보낸 쌓인 말은 주인 말이다");
  assert.match(screen(r.snaps.queued), /주인 · \d\d:\d\d ✓ \S+ 받음/);
  assert.doesNotMatch(screen(r.snaps.queued), /✓✓/, "쌓인 말은 떠 있던 실행이 읽지 않는다");
  assert.match(screen(r.snaps.read), new RegExp(`주인 · \\d\\d:\\d\\d ✓✓ 일꾼 읽음 ${s.lastAt("q-a-020")}`), "넘긴 뒤 뜬 talk 가 읽은 때다");
  assert.doesNotMatch(screen(r.snaps.read), /보낼 말|· 대기/, "넘긴 말은 묶음에서 빠진다");
  assert.equal(answerOf(path.join(h, "a", "inbox", "020-c.md")), "쌓일 답", "tick 이 쌓인 말을 답으로 넘겼다");
});

test("관제판 보낸 답: 대화에 나온 답은 그 머리줄에 「✓✓ 일꾼 읽음 HH:MM」이 붙고 입력줄 위 보낸 답 줄에서 빠져 본문이 한 번만 보인다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "myrepo", "inbox", "080", { title: "CI 확인 카드", at: "2026-11-26 09:00" });
  const s = runAdder(w);
  s.addNow("q-myrepo-080", "큐 파일 하나를 맡는다. 큐 myrepo · 번호 080", 600);
  const r = w.pty([
    { wait: " ▾ myrepo · " },
    { keys: ":open 080\r" }, { keys: "e" }, { keys: "\x1b" }, { keys: "a" }, { keys: "ci 확인좀" }, { keys: "\r" }, { wait: "myrepo/080 받음" },
    { sh: s.add("q-myrepo-080", "주인이 말을 걸었다. 큐 myrepo · 번호 080") }, { wait: "✓✓ 일꾼 읽음", timeout: 6 },
    { keys: "a" }, { keys: "머지해줘" }, { keys: "\r" }, { sleep: 2.5 },
    { sh: s.add("q-myrepo-080", "주인이 말을 걸었다. 큐 myrepo · 번호 080", -120) }, { sleep: 4 }, { snap: "read" },
  ], { cols: 160, rows: 40 });
  const right = r.snaps.read.plain.map(rightOf).join("\n");
  const read = s.lastAt("q-myrepo-080");
  assert.match(right, /주인 · \d\d:\d\d ✓✓ 일꾼 읽음 \d\d:\d\d *\nci 확인좀/, right);
  assert.match(right, new RegExp(`주인 · \\d\\d:\\d\\d ✓✓ 일꾼 읽음 ${read} *\\n머지해줘`), right);
  assert.equal(right.split("ci 확인좀").length - 1, 1, "같은 말 본문은 한 번만 보인다");
  assert.equal(right.split("머지해줘").length - 1, 1, "같은 말 본문은 한 번만 보인다");
  assert.doesNotMatch(right, /보낼 말|✓ \S+ 받음/, "읽은 말은 입력줄 위 묶음에 남지 않는다");
});

test("관제판 보낸 답: 일꾼이 아직 안 읽은 답은 대화 머리줄에 「✓ <기기> 받음」이 붙고 본문은 한 번만 보인다", () => {
  const w = tuiSetup();
  card(w.home(), "myrepo", "inbox", "080", { title: "CI 확인 카드", at: "2026-11-26 09:00" });
  const r = w.pty([
    { wait: " ▾ myrepo · " },
    { keys: ":open 080\r" }, { keys: "e" }, { keys: "\x1b" }, { keys: "a" }, { keys: "ci 확인좀" }, { keys: "\r" }, { wait: "myrepo/080 받음" }, { sleep: 3 }, { snap: "got" },
  ], { cols: 160, rows: 40 });
  const right = r.snaps.got.plain.map(rightOf).join("\n");
  assert.match(right, /주인 · \d\d:\d\d ✓ \S+ 받음 *\nci 확인좀/, right);
  assert.doesNotMatch(right, /✓✓/);
  assert.equal(right.split("ci 확인좀").length - 1, 1, right);
});

test("관제판 보낸 답: 다른 기기 카드도 그 기기 q chat 으로 읽어 「✓✓ 일꾼 읽음 HH:MM」이다", () => {
  const w = tuiSetup({ machines: [{ name: "far" }] });
  const far = w.home("far");
  card(far, "b", "inbox", "030", { title: "먼 카드 하나", at: "2026-11-26 09:00" });
  const s = runAdder(w);
  const r = w.pty([
    { wait: "먼 카드 하나" }, { wait: "far " },
    { keys: ":open 030\r" }, { keys: "e" }, { keys: "\x1b" }, { keys: "a" }, { keys: "먼 곳에 보낸 답" }, { keys: "\r" }, { wait: "✓ far 받음" }, { snap: "got" },
    { sh: s.add("q-b-030", "주인이 말을 걸었다. 큐 b · 번호 030") }, { wait: "✓✓ 일꾼 읽음", timeout: 12 }, { snap: "read" },
  ], { cols: 160, rows: 40 });
  assert.doesNotMatch(screen(r.snaps.got), /✓✓/);
  assert.match(screen(r.snaps.read), new RegExp(`주인 · \\d\\d:\\d\\d ✓✓ 일꾼 읽음 ${s.lastAt("q-b-030")}[^\\n]*\\n[^\\n]*먼 곳에 보낸 답`));
  assert.ok(w.calls().some((c) => c.cmd === "exec" && c.on === "far" && /'chat' 'b\/030'/.test(c.line)), "그 기기의 q chat 을 읽는다");
});

test("관제판 o: y 일 때만 q ok 를 부르고 확인 줄에 판정이 보인다. N·Esc·다른 키는 큐 파일을 바꾸지 않는다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "030", { title: "확인한 카드", at: "2026-11-26 09:00" });
  card(h, "a", "inbox", "040", { title: "판정 없는 카드", at: "2026-11-26 09:01" });
  fs.writeFileSync(path.join(h, "a", ".run", "030.json"), JSON.stringify({ check: { verdict: "확인함", memo: "", at: new Date().toISOString(), head: null, hash: "x" } }));
  const before = dirHash(h);
  const no = w.pty([
    { wait: " ▾ a · " },
    { keys: "o" }, { wait: "a/030를 끝으로 보낼까? 머지 아님 · 판정 확인함 · y/N" }, { snap: "ask" }, { keys: "n" }, { wait: "그만뒀다" },
    { keys: "o" }, { keys: "\x1b" }, { wait: "그만뒀다" },
    { keys: "o" }, { keys: "x" }, { wait: "그만뒀다" },
    { keys: "o" }, { keys: "N" }, { wait: "그만뒀다" },
    { keys: "o" }, { keys: "\r" }, { wait: "그만뒀다" },
    { keys: "j" }, { keys: "o" }, { wait: "a/040를 끝으로 보낼까? 머지 아님 · 판정 없음 · y/N" }, { keys: "q" },
  ]);
  assert.match(inputOf(no.snaps.ask), /^❯ a\/030를 끝으로 보낼까\? 머지 아님 · 판정 확인함 · y\/N$/, "묻는 말은 입력줄에 있다");
  assert.equal(dirHash(h), before, "y 가 아니면 큐 파일이 그대로다");
  w.pty([{ wait: " ▾ a · " }, { keys: "o" }, { keys: "y" }, { wait: "a/030 끝으로 보냄" }]);
  assert.ok(fs.existsSync(path.join(h, "a", "done", "030-c.md")));
  assert.ok(fs.existsSync(path.join(h, "a", "inbox", "040-c.md")));
});

test("관제판 o·:ok: 큐 이름으로 프로젝트를 못 정해 결정을 남기지 못하면 알림 줄에 경고가 노랗게 보인다. 결정 줄이 없으면 원래 줄이다", { skip: NO_CTX }, () => {
  const w = tuiSetup();
  const c = withContext(w.env);
  const h = w.home();
  card(h, "a", "inbox", "030", { title: "결정 카드", body: decisionResult("남지 않는다", "이것도") });
  card(h, "a", "inbox", "040", { title: "명령줄 카드", body: decisionResult("이것도 남지 않는다") });
  card(h, "a", "inbox", "050", { title: "결정 없는 카드" });
  const r = w.pty([
    { wait: " ▾ a · " }, { keys: ":ok 030\r" }, { keys: "y" }, { wait: "결정 2개를 남기지 않았다" }, { snap: "o" },
    { keys: ":ok 040\r" }, { keys: "y" }, { wait: "결정 1개를 남기지 않았다" }, { snap: "cmd" },
    { keys: ":ok 050\r" }, { keys: "y" }, { wait: "a/050 끝으로 보냄" }, { snap: "plain" },
  ], { cols: 120, rows: 30 });
  const s = r.snaps;
  const noteRow = (snap, re) => snap.plain.findIndex((l) => re.test(l));
  // 알림은 오른쪽 칸 구분선에 들어가 120칸이면 끝이 잘린다. 남기지 못한 사실은 잘리지 않는다.
  const i = noteRow(s.o, /a\/030 끝으로 보냄 · 경고: 결정 2개를 남기지 않았다\./);
  assert.ok(i >= 0, screen(s.o));
  assert.match(s.o.raw[i], /\x1b\[33m a\/030 끝으로 보냄 · 경고/, "경고는 노랑다");
  assert.ok(noteRow(s.cmd, /a\/040 끝으로 보냄 · 경고: .*결정 1개를 남기지 않았다/) >= 0, screen(s.cmd));
  const j = noteRow(s.plain, /a\/050 끝으로 보냄/);
  assert.doesNotMatch(s.plain.plain[j], /경고/);
  assert.doesNotMatch(s.plain.raw[j], /\x1b\[33m a\/050/);
  for (const id of ["030", "040", "050"]) assert.ok(fs.existsSync(path.join(h, "a", "done", `${id}-c.md`)), `${id} 는 끝으로 갔다`);
  assert.deepEqual(c.dec(), []);
});

test("관제판 c: 이 기기의 chief 봇에게 주인 이름의 귓속말(bot dm)로 카드를 맡긴다. 봇이 없으면 만들고, 바쁘면 끝나면 전한다고 보이고, 실패하면 까닭을 보인다", () => {
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "넘길 카드" });
  const { botLog, home, calls } = fakeBot(w);
  const press = (name, until) => w.pty([{ wait: " ▾ a · " }, { keys: "c" }, { wait: until }, { snap: name }]).snaps[name];
  // 1. 봇이 없다: dm 이 실패하면 chief 봇을 만들고 SOUL.md 를 chief-soul.md 로 채운 뒤 다시 보낸다.
  let s = press("made", "chief 봇에 a/010 를 맡겼다");
  assert.doesNotMatch(screen(s), /끝나면 전한다/);
  const c1 = calls();
  assert.deepEqual(c1.map((x) => x[0]), ["dm", "new", "set", "dm"]);
  assert.deepEqual(c1[0].slice(0, 5), ["dm", "chief", "--from", "me", "--json"], "주인 이름으로 chief 봇에 귓속말한다");
  assert.match(c1[0][5], /^a\/010 카드를 맡는다\./);
  assert.deepEqual(c1[2], ["set", "chief", "workdir=~"]);
  assert.equal(fs.readFileSync(path.join(home, "SOUL.md"), "utf8"), fs.readFileSync(path.join(path.dirname(Q), "chief-soul.md"), "utf8"));
  // 2. 봇이 있으면 dm 한 번이다. 일하는 중이면 bot 이 미뤄 두고 sent:false 를 낸다.
  fs.writeFileSync(`${botLog}.sent`, "false");
  s = press("busy", "끝나면 전한다");
  assert.match(screen(s), /chief 봇에 a\/010 를 맡겼다 · 봇이 일하는 중이라 끝나면 전한다/);
  assert.deepEqual(calls().slice(4).map((x) => x[0]), ["dm"]);
  // 3. bot 이 다른 까닭으로 실패하면 만들지 않고 까닭을 보인다.
  fs.writeFileSync(`${botLog}.fail`, "bot: 봇은 주인 이름으로 귓속말하지 못한다.");
  s = press("fail", "chief 봇에 못 맡겼다");
  assert.match(screen(s), /chief 봇에 못 맡겼다 · bot: 봇은 주인 이름으로 귓속말하지 못한다\./);
  assert.deepEqual(calls().slice(5).map((x) => x[0]), ["dm"]);
});

test("관제판 b: chief 창이 chief 봇 대화를 보이고, 입력줄에 쓴 말을 Enter 로 chief 에게 보낸다. 봇이 없으면 까닭을 보이고 보내면 만든다", () => {
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "아무 카드" });
  const { botLog, home, calls } = fakeBot(w);
  // 봇이 없다: 까닭을 보이고, 보내면 chief-dm 이 만들고 보낸다.
  let r = w.pty([{ wait: " ▾ a · " }, { keys: "b" }, { wait: "chief 봇이 아직 없다" }, { snap: "none" },
    { keys: "안녕" }, { keys: "\r" }, { wait: "chief 에게 보냈다" }, { snap: "sent" }, { keys: "\x1b" }, { wait: "c chief" }]);
  assert.match(screen(r.snaps.none), /chief · 이 기기의 chief 봇/);
  assert.deepEqual(calls().filter((a) => a[0] !== "chat").map((a) => a[0]), ["dm", "new", "set", "dm"]);
  assert.equal(calls().filter((a) => a[0] === "dm").at(-1).at(-1), "안녕");
  assert.ok(fs.existsSync(home));
  // 대화가 있으면 주인 말과 chief 답을 보인다.
  fs.writeFileSync(`${botLog}.chat`, JSON.stringify([{ kind: "user", text: "[귓속말 #1] 주인: demo/050 봐 줘" }, { kind: "tools", list: ["bash q brief"] }, { kind: "text", text: "demo/050 은 머지해도 됩니다.\n승인하시면 제가 머지합니다." }]));
  r = w.pty([{ wait: " ▾ a · " }, { keys: "b" }, { wait: "승인하시면 제가 머지합니다" }, { snap: "chat" }]);
  const t = screen(r.snaps.chat);
  assert.match(t, /주인 ▸ \[귓속말 #1\] 주인: demo\/050 봐 줘/);
  assert.match(t, /· bash q brief/);
  assert.match(t, /demo\/050 은 머지해도 됩니다\./);
  assert.match(t, /┃ ❯ +┃$/m, "맨 아래는 빈 입력줄이다");
});

test("관제판 키 목록: 입력줄 키 안내와 ? 목록이 같은 키 목록(KEYS)에서 나온다. 목록에 없는 키는 둘 다에 없고 눌러도 아무 일이 없다", async () => {
  const { KEYS, MODES, HINTS } = await import("./tui.mjs");
  for (const h of HINTS) assert.ok(KEYS.some((k) => k.mode === "view" && k.key === h.key), `안내 ${h.key} 는 KEYS 보기 모드 키다`);
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "질문 카드", top: "질문", body: QBODY });
  const r = w.pty([
    { wait: " ▾ a · " }, { snap: "view" }, { keys: "y" }, { snap: "x" },
    { keys: "?" }, { snap: "help" }, { keys: "\x1b" },
    { keys: "a" }, { snap: "write" }, { keys: "\x1b" },
  ], { cols: 230, rows: 100 }); // 키 목록이 한 칸에 다 들게(agent-env/520 에서 줄기 빼기 키를 더함)
  const s = r.snaps;
  // 보기 모드 입력줄: 「❯ 안내 · 안내」. 안내마다 맨 앞이 KEYS 의 키다(A·B 는 A/B).
  const hints = inputOf(s.view).replace(/^❯ /, "").split(" · ");
  assert.deepEqual(hints, ["Enter 열기", "A·B 로 바로 고른다", "a 로 답을 쓴다", "c chief", "? 키"]);
  const viewKeys = KEYS.filter((k) => k.mode === "view").map((k) => k.key);
  for (const h of hints) assert.ok(viewKeys.includes(h.split(" ")[0].replace("A·B", "A/B")), `${h} 의 키가 KEYS 에 있다`);
  assert.ok(!hints.some((h) => /Ctrl\+R/.test(h)), "보낸 답이 실패하지 않았으면 Ctrl+R 은 안 보인다");
  // 쓰기 모드: 구분선에 쓰기 키, 질문 카드면 선택지 줄. 키는 KEYS 쓰기 모드에 있다.
  const rule = s.write.plain.map(rightOf).find((l) => /^─ 쓰기 · /.test(l));
  assert.ok(rule, screen(s.write));
  const writeKeys = KEYS.filter((k) => k.mode === "write").map((k) => k.key);
  for (const k of ["Enter", "Ctrl+J", "Esc"]) { assert.ok(rule.includes(`${k} `)); assert.ok(writeKeys.includes(k)); }
  assert.ok(screen(s.write).includes("진행: [A] 진행한다  [B] 하지 않는다 (끝)") && writeKeys.includes("A/B"));
  assert.equal(inputOf(s.write), "❯");
  // ? 목록: [모드] 머리 아래 「키  설명」 줄. [:명령] 앞까지가 키다.
  const got = [];
  let mode = null;
  for (const l of s.help.plain.slice(2, -1).map((x) => x.slice(2, -2).trim())) {
    if (l === "[:명령]") break;
    const m = l.match(/^\[(.+)\]$/);
    if (m) { mode = Object.keys(MODES).find((k) => MODES[k] === m[1]); continue; }
    if (mode && l) { const [key, label] = l.split(/\s{2,}/); got.push(`${mode} ${key} ${label}`); }
  }
  assert.deepEqual(got.sort(), KEYS.map((k) => `${k.mode} ${k.key} ${k.label}`).sort(), "? 목록은 KEYS 와 같다");
  assert.match(screen(s.help), /\[점 색\][\s\S]*● 오류[\s\S]*● 내 차례[\s\S]*● 머지[\s\S]*● 일꾼[\s\S]*● 기다림[\s\S]*● 끝/);
  const body = (snap) => snap.plain.slice(1);
  assert.deepEqual(body(s.x), body(s.view), "y 는 목록에 없어서 아무 일도 하지 않는다");
});

test("관제판 다시 그리기: 이 기기 카드 파일을 바꾸면 2초 안에 다시 그리고, 다른 기기는 --every 간격대로만 읽는다", () => {
  const w = tuiSetup({ machines: [{ name: "far" }, { name: "dead", home: null }] });
  const file = card(w.home(), "a", "inbox", "010", { title: "처음 제목" });
  card(w.home("far"), "b", "inbox", "020", { title: "먼 카드" });
  const r = w.pty([
    { wait: "처음 제목" }, { wait: "020 · far" }, { wait: "dead 못 닿음" }, { snap: "start" },
    { write: file, text: fs.readFileSync(file, "utf8").replace("# 처음 제목", "# 바뀐 제목"), expect: "바뀐 제목", name: "local" },
  ]);
  assert.ok(r.times.local != null && r.times.local < 2, `${r.times.local}초 만에 다시 그렸다`);
  const head = r.snaps.start.plain[0];
  assert.match(head, new RegExp(`● ${SELF} 실시간`));
  assert.match(head, /● far \d+초 전/);
  assert.match(head, /○ dead 못 닿음/);
  const reads = w.calls().filter((c) => c.cmd === "exec" && c.on === "far" && /ls --json/.test(c.line));
  assert.equal(reads.length, 1, "이 기기 파일이 바뀌어도 다른 기기는 다시 읽지 않는다");
});

test("관제판 좁은 칸: 60칸이면 목록과 입력줄만 보이고 키 안내 맨 앞이 「Enter 열기」이며 모든 줄이 60칸 이하다. z 면 카드 판이 상자 없이 칸 가득 뜬다", () => {
  const w = tuiSetup();
  const h = w.home();
  const long = "가족 계정이 초대로 들어오고 지출 알림을 나눠 받는다 그리고 아주 긴 제목이 이어진다";
  card(h, "myrepo", "inbox", "140", { title: long, top: "질문", body: QBODY });
  card(h, "myrepo", "todo", "260", { top: null, title: long, due: KST(5 * H) });
  const r = w.pty([{ wait: "Enter 열기" }, { snap: "narrow" }, { keys: "z" }, { snap: "z" }], { cols: 60, rows: 30 });
  const s = r.snaps.narrow;
  for (const l of s.raw) assert.ok(cols(l) <= 60, `${cols(l)}칸: ${strip(l)}`);
  assert.deepEqual(listOf(s).map((x) => [x.name, x.num]), [["가족 계정이 초대로…", "140"], ["가족 계정이 초대로…", "260"]], "짧은 이름이 없으면 제목 앞 20칸이다");
  assert.doesNotMatch(screen(s), /myrepo\/140 /, "오른쪽 판은 숨는다");
  assert.match(s.plain.at(-1), /^❯ Enter 열기 · A·B 로 바로 고른다/, "입력줄은 늘 보인다");
  assert.equal(modalOf(r.snaps.z), null, "80칸보다 좁으면 상자가 없다");
  assert.match(r.snaps.z.plain[1], /^myrepo\/140 가족 계정이 초대로/, "z 면 카드 판이 칸 가득 뜬다");
  assert.ok(r.snaps.z.plain.some((l) => l.includes("그리고 아주 긴 제목이 이어진다")), "제목 전체가 접혀 보인다");
  for (const l of r.snaps.z.raw) assert.ok(cols(l) <= 60, `${cols(l)}칸: ${strip(l)}`);
});
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("관제판 NO_COLOR: 색이 없어도 점 자리에 무리 이름(오류·내 차례·일꾼·기다림·끝)을 쓰고 고른 줄은 「›」다. 범례는 글자와 수다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "결과 카드", body: `${OK_BODY}\nPR: https://github.com/z/a/pull/7` });
  card(h, "a", "todo", "020", { top: null, title: "기다리는 일", due: KST(5 * H) });
  const done = card(h, "a", "done", "030", { title: "방금 끝난 일" });
  fs.utimesSync(done, new Date(), new Date());
  // 끝 카드 줄은 처음에 숨는다. d 를 눌러 보인 판을 본다.
  const r = w.pty([{ wait: "기다리는 일" }, { keys: "d" }, { wait: "방금 끝난 일" }, { snap: "s" }, { keys: "\r" }, { snap: "o" }], { args: ["--no-color"], env: { NO_COLOR: "1" } });
  for (const l of r.snaps.s.raw) assert.doesNotMatch(l, /\x1b\[[0-9;]*m/, "색 코드가 없다");
  assert.match(r.snaps.s.plain[1], /^ 내 차례 1 · 일꾼 0 · 끝 1 *$/);
  assert.deepEqual(listOf(r.snaps.s).map((x) => [x.sel, x.mark, x.name]), [[true, "내 차례", "결과 카드"], [false, "기다림", "기다리는 일"], [false, "끝", "방금 끝난 일"]]);
  assert.match(screen(r.snaps.o), /할 일: c로 chief에 판정 맡기기/);
  for (const l of r.snaps.o.raw) assert.doesNotMatch(l, /\x1b\[[0-9;]*m/, "모달도 색 코드가 없다");
  // 색은 PR #80 대로 --no-color 로만 끈다(이 기기 에이전트 환경은 NO_COLOR=1 이 늘 켜져 있다). NO_COLOR 만 있으면 점 색이 그대로다.
  const env = w.pty([{ wait: "기다리는 일" }, { keys: "d" }, { wait: "방금 끝난 일" }, { snap: "s" }], { env: { NO_COLOR: "1" } });
  assert.deepEqual(listOf(env.snaps.s).map((x) => x.mark), ["●", "●", "●"]);
});

test("관제판 d (터미널): 끝 카드는 처음에 숨고 d 로 보인다. 고른 끝 카드를 숨기면 바로 위 줄을 고른다. --no-color 60칸도 같다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "결과 카드", body: OK_BODY });
  card(h, "a", "todo", "020", { top: null, title: "기다리는 일", due: KST(5 * H) });
  const done = card(h, "a", "done", "030", { title: "방금 끝난 일" });
  fs.utimesSync(done, new Date(), new Date());
  for (const opt of [{}, { cols: 60, rows: 30, args: ["--no-color"] }]) {
    const r = w.pty([
      { wait: "기다리는 일" }, { snap: "start" },
      { keys: "d" }, { wait: "방금 끝난 일" }, { snap: "shown" },
      { keys: "G" }, { snap: "last" },
      { keys: "d" }, { gone: "방금 끝난 일" }, { snap: "hidden" },
    ], opt);
    const s = r.snaps, tag = JSON.stringify(opt);
    const names = (snap) => listOf(snap).map((x) => x.name);
    assert.deepEqual(names(s.start), ["결과 카드", "기다리는 일"], tag);
    assert.match(s.start.plain[1], /끝 1/, `${tag} 숨겨도 범례에 끝 1`);
    assert.deepEqual(names(s.shown), ["결과 카드", "기다리는 일", "방금 끝난 일"], tag);
    assert.match(s.hidden.plain[1], /끝 1/);
    assert.deepEqual(names(s.hidden), ["결과 카드", "기다리는 일"], tag);
    if (opt.args) {
      assert.deepEqual(listOf(s.last).map((x) => x.sel), [false, false, true], "G 로 끝 카드를 골랐다");
      assert.deepEqual(listOf(s.hidden).map((x) => x.sel), [false, true], "숨기면 바로 위 줄을 고른다");
      for (const l of [...s.start.raw, ...s.hidden.raw]) { assert.ok(cols(l) <= 60, strip(l)); assert.doesNotMatch(l, /\x1b\[[0-9;]*m/); }
    } else {
      const hl = (snap) => listOf(snap).filter((x) => snap.raw[x.row].includes("\x1b[7m")).map((x) => x.name);
      assert.deepEqual(hl(s.last), ["방금 끝난 일"], "G 로 끝 카드를 골랐다");
      assert.deepEqual(hl(s.hidden), ["기다리는 일"], "숨기면 바로 위 줄을 고른다");
      assert.match(inputOf(s.start), /d 끝 보이기/);
      assert.match(inputOf(s.shown), /d 끝 숨기기/);
    }
  }
});

test("관제판 --once·--json·--frames 는 터미널에서도 키를 받지 않고 글 관제판으로 읽기만 한다", () => {
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "카드" });
  const before = dirHash(w.home());
  const once = w.pty([{ wait: "곧 할 것" }, { keys: "a" }], { args: ["--once"], output: true });
  const json = w.pty([{ wait: "\"top\"" }, { keys: "o" }], { args: ["--json", "--once"], output: true });
  const frames = w.pty([{ wait: "관제판 ·" }, { keys: "o" }, { keys: "y" }, { sleep: 1.3 }], { args: ["--frames", "2", "--every", "1"], output: true });
  for (const r of [once, json, frames]) {
    assert.doesNotMatch(r.output, /\x1b\[\?1049h/, "칸·키 화면을 열지 않는다");
    assert.equal(r.exit, 0);
  }
  const text = (o) => o.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
  assert.match(text(once.output), /^관제판 · \d\d:\d\d:\d\d · 60초마다 다시 그림 · Ctrl\+C 끝/m);
  assert.match(text(json.output), /^\{"at":/m);
  assert.equal(text(frames.output).match(/관제판 · \d\d:\d\d:\d\d · 1초마다/g).length, 2, "키를 눌러도 두 번 그리고 끝난다");
  assert.equal(dirHash(w.home()), before);
});

test("help 와 queue 스킬 watch.md 에 관제판 키가 있고, watch.md 는 한 줄 목록·범례·입력줄 모양을 말한다", () => {
  const { q } = setup();
  const help = q(["help"]).split("\n").filter((l) => /^  q watch/.test(l)).join("\n");
  const skill = fs.readFileSync(path.resolve(HERE, "../../skills/queue/watch.md"), "utf8");
  for (const gone of ["1~4", "Tab", "1 지금 볼 것", "곧 할 것("]) {
    assert.ok(!help.includes(gone), `help 에 없는 칸 · ${gone}`);
    assert.ok(!skill.replace(/`/g, "").includes(gone), `스킬 관제판 줄에 없는 칸 · ${gone}`);
  }
  for (const w of ["카드 한 장", "● 오류 N ● 내 차례 N ● 머지 N ● 일꾼 N ● 끝 N", "빨강 오류", "노랑 내 차례", "청록 머지", "`merge_ready`", "`Q_WATCH_SELECT`", "「머지 예약? y/N · N장 · 번호 …」", "초록 일꾼", "회색 기다림", "회색 끝(끝난 지 1시간 안)",
    "짧은 이름", "요약 일꾼", "계획 제목", "제목 앞 20칸", "번호 · 기기", "오류·질문", "에이전트 질문", "옅은 회색 바탕", "실행 줄은 숨김", "입력줄 「❯」이 늘 보인다", "입력줄에 채워지고",
    "끝 무리 줄은 처음에 숨는다", "`d`로 보이고", "숨겨도 맨 윗줄 끝 N 은 그대로",
    "줄기 묶음", "「▾ <토픽> · M장 · 정할 것 N · 하는 중 K」", "큐 묶음", "「▾ <큐> · M장 · 내 차례 N · 머지 N · 하는 중 K」", "번호 오름차순", "`줄기: <토픽>`", "「하는 중 N분」", "「NNN 기다림」", "줄기 그림", "정할 것 표", "줄기 대화", "받는 카드 하나에 `q say` 한 번", "「150:」", "「받는 카드 NNN」", "줄기 밖 번호면 보내지 않고"]) {
    assert.ok(skill.includes(w), `스킬 관제판 줄에 「${w}」`);
  }
  assert.ok(help.includes("d 끝 카드 보이기·숨기기") && skill.includes("`d` 끝 카드 보이기·숨기기"), "help 와 스킬 키 목록에 d");
  // 머지 무리(D8): help·SKILL.md 도 같은 말을 쓴다.
  for (const w of ["청록 머지", "Q_WATCH_SELECT", "머지 예약? y/N"]) assert.ok(help.includes(w), `help 에 ${w}`);
  assert.match(q(["help"]), /merge_ready/);
  const main = fs.readFileSync(path.resolve(HERE, "../../skills/queue/SKILL.md"), "utf8");
  for (const w of ["`merge_ready`", "「머지」 무리"]) assert.ok(main.includes(w), `SKILL.md 에 ${w}`);
  for (const k of ["j/k", "gg", "G", "z", "Enter", "e", "a", "A/B", "o", "c", "Ctrl+R", "Ctrl+K", ":ok", ":say", ":chief", ":open", "?", "Ctrl+C", "Space"]) {
    assert.ok(help.includes(k), `help 에 ${k}`);
    assert.ok(skill.replace(/`/g, "").includes(k), `스킬 관제판 줄에 ${k}`);
  }
});

test("관제판 키 읽기: 덩이 사이에 걸친 붙여 넣기와 ESC 시퀀스를 이어 읽는다. 붙여 넣은 줄바꿈은 Enter 가 아니다", async () => {
  const { KeyReader, parseKeys } = await import("./tui.mjs");
  const r = new KeyReader();
  assert.deepEqual(r.feed("\x1b[200~첫 줄\r\n둘"), []);
  assert.deepEqual(r.feed("째 줄\x1b[2"), []);
  assert.deepEqual(r.feed("01~\r"), [{ name: "paste", text: "첫 줄\r\n둘째 줄" }, { name: "enter" }]);
  assert.deepEqual(r.feed("\x1b"), []);
  assert.ok(r.pending);
  assert.deepEqual(r.feed("[A"), [{ name: "up" }], "나뉜 화살표는 Esc 가 아니다");
  assert.deepEqual(r.feed("\x1b"), []);
  assert.deepEqual(r.flush(), [{ name: "esc" }], "뒤가 오지 않는 ESC 는 Esc 다");
  assert.deepEqual(parseKeys("j한\x0b"), [{ name: "j", text: "j" }, { name: "한", text: "한" }, { name: "ctrl+k" }]);
});

test("관제판 일꾼 차례: 주인이 답해 일꾼이 읽는 「나에게」 카드는 노란 줄이 아니라 초록 일꾼 줄이고, 오른쪽 머리가 「할 일 없음 · 내 답을 일꾼이 읽는 중 N분」이다", () => {
  const w = tuiSetup();
  const h = w.home();
  card(h, "a", "inbox", "010", { title: "답한 카드", top: "답", body: "더 해 줘" });
  card(h, "a", "inbox", "020", { title: "질문 카드", top: "질문", body: QBODY });
  const at = Date.now() - 3 * 60000;
  fs.writeFileSync(path.join(h, "a", ".run", "010.json"), JSON.stringify({ session: "q-a-010", terminal: "tT", launches: 2, talk: { terminal: "tT", at } }));
  w.state.terms.tT = { state: "live", created_ms: at };
  w.save();
  const r = w.pty([{ wait: "내 차례 1  ● 일꾼 1" }, { snap: "s" }, { keys: "\r" }, { keys: "e" }, { snap: "o" }]);
  const s = r.snaps.s;
  assert.deepEqual(listOf(s).map((x) => [x.name, x.num]), [["답한 카드", "010"], ["질문 카드", "020"]], "큐 묶음 안은 번호순이다");
  const [turn, q] = listOf(s);
  assert.match(s.raw[q.row], /\x1b\[33m●/, "질문 카드는 노란 점이다");
  assert.match(s.raw[turn.row], /\x1b\[32m●/, "일꾼 차례 카드는 초록 점이다");
  const right = modalOf(r.snaps.o).slice(0, 3).map((l) => l.trimEnd());
  assert.equal(right[0], "a/010 답한 카드");
  assert.match(right[1], /^할 일 없음 · 내 답을 일꾼이 읽는 중 3분$/);
  assert.match(right[2], /^지금 /);
});

test("관제판 오른쪽 머리: 맨 위가 답인 카드는 결과가 아니다. 일꾼이 돌면 초록 「일꾼이 읽는 중」, 아니면 아래 결과가 있을 때만 「결과」 꼬리표다", () => {
  const w = tuiSetup();
  const h = w.home();
  const put = (id, { result = OK_BODY, live = false } = {}) => {
    const file = card(h, "a", "inbox", id, { title: `카드 ${id}`, top: "답", body: "더 해 줘" });
    if (result) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\n\n리포:/, `\n\n## 결과 · 2026-11-26 09:00\n\n${result}\n\n리포:`));
    if (!live) return;
    const at = Date.now() - 3 * 60000;
    fs.writeFileSync(path.join(h, "a", ".run", `${id}.json`), JSON.stringify({ session: `q-a-${id}`, terminal: `t${id}`, launches: 2, talk: { terminal: `t${id}`, at } }));
    w.state.terms[`t${id}`] = { state: "live", created_ms: at };
  };
  put("010", { result: null, live: true });
  put("020");
  put("030", { result: null });
  w.save();
  const r = w.pty([{ wait: "● 일꾼 1" }, { keys: "\r" }, { keys: "e" }, { snap: "p0" }, { keys: "\x1b" }, { keys: "j" }, { keys: "\r" }, { keys: "e" }, { snap: "p1" }, { keys: "\x1b" }, { keys: "j" }, { keys: "\r" }, { keys: "e" }, { snap: "p2" }], { cols: 160 });
  const heads = Object.values(r.snaps).map((s) => modalOf(s).slice(0, 3).map((l) => l.trimEnd()));
  assert.deepEqual(heads.map((x) => x[0]), ["a/010 카드 010", "a/020 카드 020", "a/030 카드 030"]);
  assert.match(heads[1][2], /^결과$/, "아래 결과가 있으면 결과다");
  assert.match(heads[2][2], /^나에게$/, "결과 블록이 없으면 결과가 아니다");
  assert.match(heads[0][1], /^할 일 없음 · 내 답을 일꾼이 읽는 중/, "일꾼이 돌면 일꾼 줄이다");
});

// ---------- 관제판 오른쪽 판 모양 ----------
// 가상 시나리오: 레시피 노트 앱 카드 myrepo/470 「재료 줄에 계량 단위 배지가 붙는다」의 대화(testdata/470-chat.json)다.
// 판은 61칸이다. 머리 3줄(번호·상태·빈 줄)과 입력 자리 2줄을 더해 65줄이다.
// 시각은 KST 로 찍는다.
const CHAT470 = JSON.parse(fs.readFileSync(path.join(HERE, "testdata", "470-chat.json"), "utf8"));
async function pane470({ write = false, keys = [], color = true, chat = CHAT470, w = 61, h = 65 } = {}) {
  const { Board } = await import("./tui.mjs");
  const hm = (t) => new Date(t + 9 * 3600e3).toISOString().slice(11, 16);
  const self = "m1", c = { machine: self, queue: "myrepo", id: "470" }, key = `${self}|myrepo|470`;
  const b = new Board({ self, fmt: { hm }, chatLine: () => "", inboxMark: () => "결과" }, { color });
  b.cur = () => ({ key, card: c, info: {} });
  b.item = () => ({ state: "inbox", kind: "result" });
  b.chats.set(key, { chat, at: Date.now() });
  b.s.zoom = true;
  // 카드는 처음에 첫 화면이다. 이 판 시험은 e 로 펼친 대화를 본다. keys 의 e 는 다시 접는다.
  b.toggleFold();
  for (const k of keys) b.key({ name: k, text: k.length === 1 ? k : undefined });
  if (write) b.answer(c);
  const r = b.rightPane(w, h);
  const rows = r.lines.map((l) => strip(l).trimEnd());
  const rule = rows.findLastIndex((l) => /^─/.test(l));
  // chat 은 머리 뒤 빈 줄부터 구분선 앞까지다. rule 은 구분선, input 은 그 아래 입력 줄이다.
  return { b, raw: r.lines, rows, chat: rows.slice(rows.indexOf("") + 1, rule), rule: rows[rule], ruleAt: rule, input: rows.slice(rule + 1), hint: strip(b.hints(200)) };
}
const RESULT_LAST = 1802669220000;

test("관제판 오른쪽 판 줄바꿈: 띄어쓰기와 「/」 뒤에서만 접고, 칸보다 긴 낱말만 글자 단위로 끊는다", async () => {
  const { wrapText, cols: width } = await import("./tui.mjs");
  assert.deepEqual(wrapText("aaa bbb ccc", 7), ["aaa bbb", "ccc"]);
  assert.deepEqual(wrapText("전체 출력을 /Users/someuser/.queue/myrepo/captures/470-check-4f1c2e9.txt로 남긴다", 56),
    ["전체 출력을", "/Users/someuser/.queue/myrepo/captures/", "470-check-4f1c2e9.txt로 남긴다"], "한 줄보다 긴 경로는 새 줄에서 「/」 뒤로 접는다");
  assert.deepEqual(wrapText("내가 다시 돌린 unit 812/812·lint·tsc 통과", 22), ["내가 다시 돌린 unit", "812/812·lint·tsc 통과"], "한 줄에 들어가는 낱말은 「/」에서 끊지 않는다");
  assert.deepEqual(wrapText("하나 둘 · 셋", 8), ["하나", "둘 · 셋"], "「·」로 줄을 시작하지 않는다");
  assert.deepEqual(wrapText("aa bbbbbb ·", 10, 7), ["aa bbbbbb", "·"], "데려갈 낱말이 이어진 줄 칸을 넘으면 데려가지 않는다");
  assert.deepEqual(wrapText("x".repeat(25), 10), ["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"], "칸보다 긴 낱말은 글자로 끊는다");
  assert.deepEqual(wrapText("가나다라마 바사", 10), ["가나다라마", "바사"], "한글은 두 칸이다");
  assert.deepEqual(wrapText("하나 둘 셋 넷", 9, 4), ["하나 둘", "셋", "넷"], "이어진 줄은 따로 준 칸이다");
  // 470 대화의 모든 블록 줄을 여러 폭으로 접어, 줄이 끊긴 자리마다 띄어쓰기·「/」·긴 낱말 셋 중 하나인지 본다.
  const texts = [...CHAT470.items.filter((x) => x.text).flatMap((x) => x.text.split("\n")), ...CHAT470.queued.map((x) => x.text)];
  let breaks = 0;
  for (const t of texts) for (const wd of [43, 47, 57, 59]) {
    const ls = wrapText(t, wd);
    let at = 0;
    ls.forEach((l, i) => {
      assert.ok(width(l) <= wd, `${width(l)}칸 > ${wd}: ${l}`);
      const s = t.indexOf(l, at);
      assert.ok(s >= at, `접은 줄이 글의 차례대로 있다: ${l}`);
      if (i) {
        const gap = t.slice(at, s), prev = ls[i - 1];
        const word = (t.slice(0, at).match(/[^\s/]*$/)[0] + t.slice(at).match(/^[^\s/]*/)[0]);
        assert.ok(/^\s+$/.test(gap) || (gap === "" && (prev.endsWith("/") || width(word) > wd)), `「${prev}」|「${l}」 는 띄어쓰기·「/」·긴 낱말에서 끊기지 않았다`);
        breaks++;
      }
      at = s + l.length;
    });
  }
  assert.ok(breaks > 100, `끊긴 자리 ${breaks}곳을 보았다`);
});

test("관제판 오른쪽 판 줄바꿈: 470 대화를 61칸 판으로 그리면 「ingredient-ro」「470-」로 끝나는 줄이 없고, 이어진 줄은 라벨 열·목록 머리만큼 들여 쓴다", async () => {
  const shots = { write: await pane470({ write: true }), view: await pane470() };
  for (const [name, s] of Object.entries(shots)) {
    for (const l of s.rows) {
      assert.doesNotMatch(l, /ingredient-ro$|470-$/, `${name}: ${l}`);
      assert.ok(cols(l) <= 61, `${name}: ${cols(l)}칸 ${l}`);
    }
    assert.ok(s.chat.some((l) => l.includes("ingredient-row.css")), `${name}: ingredient-row.css 가 한 줄에 있다\n${s.rows.join("\n")}`);
  }
  // 본문은 머리줄 「이름 · 시각」 아래 들이지 않는다. 라벨 열·목록 머리 들여쓰기는 그대로다.
  const rows = shots.view.chat;
  const at = rows.findIndex((l) => /^전체 출력 +\/Users\/someuser\/\.queue\/myrepo\/captures\/$/.test(l));
  assert.ok(at >= 0, rows.join("\n"));
  const col = cols(rows[at].slice(0, rows[at].indexOf("/Users")));
  assert.equal(col, 12, "값 열은 가장 긴 라벨(눌러 볼 것) 뒤 두 칸이다");
  assert.match(rows[at + 1], /^ {12}470-check-4f1c2e9\.txt \(작업 트리 변경 0개,$/, "경로는 「/」 뒤에서 접고 이어진 줄은 값 열에서 시작한다");
  const miss = rows.findIndex((l) => /^못 한 것 +head를/.test(l));
  for (let i = miss + 1; !/^\S/.test(rows[i]); i++) assert.match(rows[i], /^ {12}\S/, `못 한 것의 이어진 줄: ${rows[i]}`);
  const tryAt = rows.findIndex((l) => /^눌러 볼 것 +1\) /.test(l));
  assert.match(rows[tryAt + 1], /^ {15}\S/, "번호 항목의 이어진 줄은 번호 머리만큼 더 들여 쓴다");
  assert.match(rows[tryAt + 2], /^ {12}2\) /);
  const ticks = rows.map((l, i) => [l, i]).filter(([l]) => /^ {2}✓ /.test(l));
  assert.equal(ticks.length, 9, "완료 조건 9개가 ✓ 목록이다");
  for (const [, i] of ticks) if (!/^ {2}✓ |^\S|^$/.test(rows[i + 1])) assert.match(rows[i + 1], /^ {4}\S/, `✓ 항목의 이어진 줄: ${rows[i + 1]}`);
});

test("관제판 오른쪽 판 머리줄: 항목마다 「이름 · 시각」(이름은 색, 시각은 흐림)이 있고 항목 사이는 빈 줄이다. 실행·도구 줄은 숨는다", async () => {
  const { rows, raw } = await pane470({ h: 200 });
  const heads = rows.map((l, i) => [l, i]).filter(([l]) => /^(나|봇|결과|질문|일꾼) · \d\d:\d\d( · .*)?( {2,}.*)?$/.test(l));
  assert.deepEqual(heads.map(([l]) => l.replace(/ {2,}.*$/, "")).slice(-6), ["결과 · 14:21 · 지난 결과", "봇 · 14:24", "나 · 14:25", "결과 · 14:27", "나 · 14:25 · 대기", "나 · 14:27 · 대기"], rows.join("\n"));
  const names = { 나: "90", 봇: "35", 결과: "32", 질문: "33", 일꾼: "90" };
  for (const [l, i] of heads) {
    const [, who, hm] = l.match(/^(\S+) · (\d\d:\d\d)/);
    assert.ok(raw[i].includes(`\x1b[90m· ${hm}\x1b[0m`), `시각은 흐리다: ${l}`);
    assert.ok(raw[i].startsWith(`\x1b[${names[who]}m${who}\x1b[0m`), `이름은 색이다: ${l}`);
  }
  // 대화 항목 사이는 빈 줄이다. 보낼 말 묶음 안은 빈 줄 없이 잇는다.
  for (const [l, i] of heads.slice(-5, -2)) assert.equal(rows[i - 1], "", `「${l}」 위는 빈 줄이다`);
  assert.ok(CHAT470.items.some((x) => x.kind === "run") && CHAT470.items.some((x) => x.kind === "tools"), "470 대화에는 실행·도구 줄이 있다");
  assert.ok(!rows.some((l) => /┄ (답을 받아 일함|일꾼 시작|이어서 일함)|도구 \d+번|계획 갱신/.test(l)), `실행 줄은 숨는다\n${rows.join("\n")}`);
  assert.ok(!rows.some((l) => /── talk|▸ 도구|\[결과\]|나\(대기\)|^\d\d:\d\d (나|봇|결과)/.test(l)), "옛 줄 모양은 없다");
});

test("관제판 오른쪽 판 보낼 말: 쌓인 말은 입력줄 위 「보낼 말 N」 묶음에 「대기」로 있고, 일꾼이 읽으면 묶음에서 빠져 시각 자리로 간다", async () => {
  const pin = "┄ 보낼 말 2 · 일꾼이 지금 실행을 마치면 넘긴다 ";
  const write = await pane470({ write: true });
  const top = write.rows.findIndex((l) => l.startsWith(pin));
  assert.ok(top > 0, write.rows.join("\n"));
  assert.match(write.rows[top], /┄{3,}$/, "묶음 머리는 판 끝까지 선을 긋는다");
  assert.equal(cols(write.rows[top]), 61);
  assert.match(write.rule, /^─ 쓰기 · Enter 보내기/);
  assert.deepEqual(write.input, ["❯"], "입력줄은 묶음 아래 구분선 다음이다");
  const inPin = write.rows.slice(top + 1, write.ruleAt);
  assert.deepEqual(inPin.filter((l) => / · 대기$/.test(l)), ["나 · 14:25 · 대기", "나 · 14:27 · 대기"]);
  assert.ok(inPin.join(" ").replace(/\s+/g, " ").includes("주인 답 「추천대로 해」: 단위가 없는 재료에 '약간'을 흐리게 적는 것(PR 「스스로 정한 것」 2번)을 승인한다. 그대로 둔다."));
  assert.ok(inPin.every((l) => l === "" ? false : /^나 · \d\d:\d\d · 대기$|^\S/.test(l)), inPin.join("\n"));
  assert.ok(write.raw[top].includes(`\x1b[33m${pin}`), "묶음 머리는 노랗다");
  assert.ok(write.raw[top + 1].includes("\x1b[33m대기\x1b[0m"), "「대기」는 노랗다");
  const view = await pane470();
  const vtop = view.rows.findIndex((l) => l.startsWith(pin));
  assert.ok(vtop > view.rows.findIndex((l) => l.startsWith("결과 · 14:27")), "보기 모드에서도 대화 끝 아래 묶음이다");
  assert.deepEqual(view.rows.slice(vtop + 1).filter((l) => / · 대기$/.test(l)), ["나 · 14:25 · 대기", "나 · 14:27 · 대기"]);
  // 일꾼이 읽었다: tick 이 쌓인 말을 답으로 넘기고 talk 가 떴다.
  const read = { ...CHAT470, queued: [], items: [...CHAT470.items, { at: 1802669340000, kind: "answer", text: CHAT470.queued.map((x) => x.text).join("\n\n") }, { at: 1802669341000, kind: "run", why: "talk" }] };
  // 쌓인 말이 길면 말마다 머리줄과 첫 줄만 둔다. 그래도 넘치면 최근 말부터 둔다. 묶음 머리의 수는 그대로다.
  const long = (k) => ({ at: 1802669130000 + k * 60000, text: `${k}번째 긴 말 `.repeat(30) });
  const many = { ...CHAT470, queued: [long(1), long(2), long(3)] };
  const mid = await pane470({ chat: many, h: 33 });
  assert.ok(mid.rows.some((l) => l.startsWith("┄ 보낼 말 3 · ")), mid.rows.join("\n"));
  assert.deepEqual(mid.rows.filter((l) => / · 대기$/.test(l)), ["나 · 14:26 · 대기", "나 · 14:27 · 대기", "나 · 14:28 · 대기"]);
  assert.match(mid.rows[mid.ruleAt - 1], /^3번째 긴 말 .*…$/);
  const small = await pane470({ chat: many, h: 15 });
  assert.ok(small.rows.some((l) => l.startsWith("┄ 보낼 말 3 · ")), small.rows.join("\n"));
  assert.deepEqual(small.rows.filter((l) => / · 대기$/.test(l)), ["나 · 14:27 · 대기", "나 · 14:28 · 대기"]);
  const after = await pane470({ chat: read });
  assert.ok(!after.rows.some((l) => /보낼 말|대기/.test(l)), after.rows.join("\n"));
  const me = after.rows.findIndex((l) => l === "나 · 14:29");
  assert.ok(me > after.rows.findIndex((l) => l.startsWith("결과 · 14:27")), "읽힌 말은 시각 자리의 나 항목이다");
  assert.equal(after.rows[me + 1], "320px 폭에서 환산 글자가 배지 아래로 겹칩니다. 환산을 다음");
  assert.ok(!after.rows.some((l) => /답을 받아 일함/.test(l)), "읽은 talk 실행 줄은 숨는다");
});

test("관제판 오른쪽 판 결과: 펼친 대화는 결과를 모든 라벨과 ✓ 목록까지 다 보이고 지난 결과는 머리줄에 「지난 결과」가 붙는다. e 로 접으면 첫 화면이고 다시 e 면 펼친다", async () => {
  const open = await pane470();
  const oat = open.rows.findIndex((l) => l.startsWith("결과 · 14:27"));
  assert.equal(open.rows[oat], "결과 · 14:27");
  const oblock = open.rows.slice(oat + 1, open.rows.indexOf("", oat));
  assert.deepEqual(oblock.slice(0, 2), ["head 4f1c2e9에서 app의 npm test·lint·build를 다시 돌려 세", "개 모두 exit 0 (test 96 파일 812/812)"]);
  assert.ok(open.raw[oat + 1].includes("\x1b[1mhead 4f1c2e9에서"), "요약 줄은 굵다");
  assert.deepEqual(oblock.filter((l) => /^\S/.test(l)).map((l) => l.trim().split(/ {2,}/)[0]).slice(2), ["전체 출력", "못 한 것", "PR", "브랜치", "워크트리", "눌러 볼 것", "완료 조건"]);
  assert.equal(oblock.filter((l) => /^ {2}✓ /.test(l)).length, 9);
  assert.ok(!open.chat.some((l) => /┄ 접음|e 펼치기|e 접기/.test(l)), "대화 안에는 접음 표시가 없다. e 안내는 입력줄 키 안내에 있다");
  assert.match(open.rule, /위 \d+줄/, "넘친 대화 줄 수는 구분선 오른쪽이다");
  // 지난 결과도 다 보인다. 머리줄에 「지난 결과」가 붙는다. 봇 판정도 같은 대화에 있다.
  const tall = (await pane470({ h: 200 })).rows;
  const past = tall.indexOf("결과 · 14:21 · 지난 결과");
  assert.ok(past > 0 && tall.slice(past + 1, tall.indexOf("", past)).some((l) => /^완료 조건 +✓ \d+\/\d+$/.test(l)), tall.join("\n"));
  assert.ok(tall.includes("봇 · 14:24") && tall.some((l) => /^판정 +주의 2$/.test(l)));
  // e 로 접으면 첫 화면이다: 결과의 첫 세 줄과 펼치기 안내뿐이고 대화·보낼 말은 없다. 다시 e 면 펼친다.
  const fold = await pane470({ keys: ["e"] });
  assert.ok(fold.rows.includes("e 본문·대화 펼치기") && fold.rows.includes("head 4f1c2e9에서 app의 npm test·lint·build를 다시 돌려 세 개"), fold.rows.join("\n"));
  assert.ok(!fold.rows.some((l) => /^(결과|봇|나) · \d\d:\d\d|완료 조건|보낼 말|github\.com/.test(l)), fold.rows.join("\n"));
  assert.ok(fold.hint.includes("e 펼치기"), fold.hint);
  const again = await pane470({ keys: ["e", "e"] });
  assert.deepEqual(again.rows, open.rows, "다시 e 면 펼친다");
  // 라벨 없는 줄·안 된 완료 조건·다른 목록도 그대로 보인다. 다른 목록의 체크는 완료 조건 수에 넣지 않는다.
  const plain = { ...CHAT470, queued: [], items: [{ at: RESULT_LAST, kind: "result", text: "바뀐 것 한 줄\n캡처 /tmp/a.png\n못 한 것 없음\nPR: https://x/pull/1\n완료 조건:\n- [x] 하나 · 됨\n- [ ] 둘 · 못 함\n  - 까닭 줄" }] };
  assert.deepEqual((await pane470({ chat: plain })).chat.filter(Boolean), ["결과 · 14:27", "바뀐 것 한 줄", "캡처 /tmp/a.png", "못 한 것 없음", `PR${" ".repeat(9)}https://x/pull/1`, "완료 조건  ✓ 1/2", "  ✓ 하나 · 됨", "  □ 둘 · 못 함", "    - 까닭 줄"]);
  const lab = (l, v = "") => `${l}${" ".repeat(10 - cols(l) + 2)}${v}`.trimEnd();
  const sect = { ...CHAT470, queued: [], items: [{ at: RESULT_LAST, kind: "result", text: "바뀐 것\n못 한 것: 없음\n눌러 볼 것:\n1) 첫째\n2) 둘째\nPR: https://x/pull/1\n- PR 메모\n남은 일:\n- [ ] 다른 목록\n완료 조건:\n- [x] 하나" }] };
  assert.deepEqual((await pane470({ chat: sect })).chat.filter(Boolean), ["결과 · 14:27", "바뀐 것", lab("못 한 것", "없음"), lab("눌러 볼 것"), "1) 첫째", "2) 둘째", lab("PR", "https://x/pull/1"), "- PR 메모", lab("남은 일"), "□ 다른 목록", lab("완료 조건", "✓ 1/1"), "  ✓ 하나"]);
});

test("관제판 e: 키 목록(KEYS)에 있어 결과 카드의 입력줄 키 안내와 ? 목록에 나오고, 쓰기 모드에서는 글자로 들어간다", async () => {
  const { KEYS } = await import("./tui.mjs");
  const e = KEYS.find((k) => k.mode === "view" && k.key === "e");
  assert.ok(e, "보기 모드 e 가 KEYS 에 있다");
  const view = await pane470();
  assert.ok(view.hint.includes("e 접기"), view.hint);
  assert.match(view.input[0], /^❯ a 답 · o 끝으로 · c chief · e 접기 · Esc 돌아가기 · \? 키$/);
  const write = await pane470({ write: true });
  write.b.key({ name: "e", text: "e" });
  assert.equal(write.b.s.input, "e", "쓰기 모드에서 e 는 글자다");
  assert.ok(!write.b.folded(), "쓰기 모드 e 는 카드를 접지 않는다");
  const after = write.b.rightPane(61, 65).lines.map((l) => strip(l).trimEnd());
  assert.ok(after.includes("❯ e"));
  assert.ok(after.includes("결과 · 14:27"), "쓰기 모드 e 뒤에도 대화가 그대로다");
  // 실제 관제판에서: 처음은 첫 화면이다. 입력줄 안내·? 목록·펼치기·쓰기.
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "결과 카드", body: "바뀐 것\n못 한 것 없음\nPR: https://github.com/z/a/pull/7\n완료 조건:\n- [x] 된다 · 시험" });
  const r = w.pty([
    { wait: " ▾ a · " }, { keys: "\r" }, { snap: "first" }, { keys: "e" }, { snap: "open" },
    { keys: "a" }, { keys: "e" }, { snap: "write" }, { keys: "\x1b" }, { keys: "?" }, { snap: "help" },
  ], { cols: 160, rows: 40 });
  const s = r.snaps;
  assert.match(inputOf(s.first), /e 펼치기/);
  assert.ok(modalOf(s.first).some((l) => l.trimEnd() === "e 본문·대화 펼치기"), `Enter 로 열면 첫 화면이다\n${screen(s.first)}`);
  assert.doesNotMatch(screen(s.first), /결과 · \d\d:\d\d|PR {2,}https:|완료 조건/);
  assert.match(inputOf(s.open), /e 접기/);
  assert.match(screen(s.open), /결과 · \d\d:\d\d/);
  assert.match(screen(s.open), /PR +https:\/\/github\.com\/z\/a\/pull\/7/);
  assert.match(inputOf(s.write), /^❯ e$/);
  assert.match(screen(s.write), /PR +https:\/\/github\.com\/z\/a\/pull\/7/, "쓰기 모드 e 는 접지 않는다");
  assert.match(screen(s.help), new RegExp(`e +${e.label}`));
});

test("관제판 오른쪽 판 NO_COLOR: 색이 없어도 「대기」·「지난 결과」·머리줄 이름이 글자로 남는다", async () => {
  const s = await pane470({ color: false, h: 200 });
  for (const l of s.raw) assert.doesNotMatch(l, /\x1b\[/, "색 코드가 없다");
  const text = s.rows.join("\n");
  for (const re of [/^나 · 14:25 · 대기$/m, /^┄ 보낼 말 2 · /m, /^봇 · 14:24$/m, /^나 · 14:25$/m, /^결과 · 14:27$/m, /^결과 · 14:21 · 지난 결과$/m, /^완료 조건 +✓ 9\/9$/m]) assert.match(text, re);
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "결과 카드", body: "바뀐 것\n못 한 것 없음\nPR: https://github.com/z/a/pull/7\n완료 조건:\n- [x] 된다 · 시험" });
  fs.writeFileSync(path.join(w.home(), "a", ".run", "010.say.json"), JSON.stringify([{ at: Date.now(), text: "쌓인 말" }]));
  const r = w.pty([{ wait: " ▾ a · " }, { keys: "\r" }, { keys: "e" }, { wait: "대기" }, { snap: "s" }], { args: ["--no-color"], env: { NO_COLOR: "1" }, cols: 160, rows: 40 });
  for (const l of r.snaps.s.raw) assert.doesNotMatch(l, /\x1b\[[0-9;]*m/);
  assert.match(screen(r.snaps.s), /나 · \d\d:\d\d · 대기/);
  assert.match(screen(r.snaps.s), /┄ 보낼 말 1 · 일꾼이 지금 실행을 마치면 넘긴다/);
  assert.match(screen(r.snaps.s), /결과 · \d\d:\d\d/);
  assert.match(screen(r.snaps.s), /PR +https:\/\/github\.com\/z\/a\/pull\/7/);
});

test("관제판 칸 너비: ✓·┄ 는 한 칸이다", async () => {
  const { cellWidth, cols: width } = await import("./tui.mjs");
  assert.equal(cellWidth("✓".codePointAt(0)), 1);
  assert.equal(cellWidth("┄".codePointAt(0)), 1);
  assert.equal(width("✓ 9/9"), 5);
  assert.equal(width("┄ 접음"), 6);
  assert.equal(width("□"), 1);
});

// ---------- 관제판 목록: 점 색과 주인이 할 일 ----------
// q.mjs 를 Q_LIB=1 로 불러 briefOf·watchModel 을 그대로 쓰고(명령은 돌지 않는다), tui.mjs Board 로 목록과 오른쪽 머리를 그린다.
// left-scenes 장면 1~3 은 가상 시나리오 값이다(testdata/left-scenes.mjs).
async function qlib() {
  process.env.Q_LIB = "1";
  try { return await import("./q.mjs"); } finally { delete process.env.Q_LIB; }
}
const { SCENES } = await import("./testdata/left-scenes.mjs");
// 관제판 한 목록 장면 1·2(가상 시나리오). 기대 값은 testdata/one-list-expect.json 에 손으로 적었다.
const { SCENES: ONE, SPEC: ONE_SPEC } = await import("./testdata/one-list-scenes.mjs");
const ONE_CHATS = JSON.parse(fs.readFileSync(path.join(HERE, "testdata", "one-list-chats.json"), "utf8"));
const ONE_EXPECT = JSON.parse(fs.readFileSync(path.join(HERE, "testdata", "one-list-expect.json"), "utf8"));
const hmOf = (ms) => new Date(ms).toTimeString().slice(0, 5);
// 장면 값으로 판을 그린다. 장면 시각으로 Date.now 를 맞추고 그 안에서 다 그린다.
//   rows: 목록 줄(listRows), group(key): 무리 이름, heads[key]: 그 줄을 골랐을 때 오른쪽 머리 줄(색 코드 포함), text(key): 색을 뗀 머리,
//   screen: chats·sel·keys 를 넣고 그린 창 줄(색 코드 포함). select 가 null 이면 관제판 기본(Q_WATCH_SELECT)이다. ctx 는 tuiContext 를 덮는다.
//   done: 처음에 d 를 눌러 끝 무리 줄을 보인 채 그린다. 관제판은 끝 무리 줄을 처음에 숨긴다.
async function boardOf(sc, { color = true, W = sc.window ?? 140, H = sc.H ?? 46, keys = [], chats = {}, sel = null, pick = null, done = false, select = "48;5;254", ctx = {} } = {}) {
  const Q = await qlib();
  const { Board, GROUPS } = await import("./tui.mjs");
  const T = Date.parse(sc.at), real = Date.now, mine = process.env.REX_BLOCK;
  Date.now = () => T;
  delete process.env.REX_BLOCK;
  try {
    // 대화는 읽지 않는다. 진짜 큐 집이나 다른 기기에 닿지 않게 한다.
    const b = new Board({ ...Q.tuiContext([]), self: sc.self, chatLocal: () => null, chatRemote: async () => ({ error: "시험" }), ...ctx }, { color, select });
    b.d.local = sc.read.find((r) => r.machine === sc.self).snap;
    b.d.machines = sc.read.filter((r) => r.machine !== sc.self).map((r) => ({ name: r.machine, state: "connected" }));
    for (const r of sc.read) if (r.machine !== sc.self) b.d.remote.set(r.machine, { snap: r.snap, at: T - (sc.ago ?? 5000) });
    b.d.agents = sc.agents ?? [];
    b.d.heads = new Map(Object.entries(sc.heads ?? {}));
    b.rebuild();
    b.width = W;
    if (done) b.key({ name: "d", text: "d" });
    const { rows, counts } = b.list();
    const heads = {};
    rows.forEach((x, i) => { b.select(i); heads[x.key] = b.headLines(b.cur(), W); });
    b.select(0);
    for (const [k, chat] of Object.entries(chats)) b.chats.set(k, { chat, at: T });
    if (sel) b.openCard(sel);
    // pick: 이 key 의 목록 줄(줄기 머리줄도 된다)을 고른다.
    if (pick) b.select(b.list().rows.findIndex((x) => x.key === pick));
    for (const k of keys) b.key({ name: k, text: k.length === 1 ? k : undefined });
    const screen = b.render(W, H).rows;
    const group = (key) => GROUPS[rows.find((x) => x.key === key)?.group]?.name ?? null;
    // rows 는 큐 머리줄을 뺀 줄이다(카드·에이전트·줄기 머리줄). 큐 머리줄까지는 b.list().rows 로 본다.
    return { b, rows: rows.filter((x) => !x.qhead), counts, heads, group, text: (key) => (heads[key] ?? []).map(strip).join("\n"), screen, plain: screen.map(strip) };
  } finally { Date.now = real; if (mine != null) process.env.REX_BLOCK = mine; }
}
const sceneKey = (sc, ref, machine = sc.self) => `${machine}|${ref.replace("/", "|")}`;

// README 「상태별 「주인이 할 일」」 표의 행마다 카드 하나. 큐 이름이 행 번호다. 시각은 2026-12-01 10:00 KST 다.
const T0 = Date.parse("2026-12-01T10:00:00+09:00"), M1 = "m1";
const PRU = (n) => `https://github.com/z/a/pull/${n}`;
const it0 = (o) => ({ kind: null, top: null, at: T0 - 7200e3, mtime: T0 - 7200e3, summary: "", pr: null, repo: null, due: null, questions: [], result_hash: null, evidence: null, check: null,
  live: false, running: false, talking: false, role: null, now: null, since: null, plan: null, exited: null, waiting_on: [], file: `/x/${o.id}.md`, title: `카드 ${o.id}`, ...o });
const res = (o) => it0({ state: "inbox", kind: "result", top: "결과", result_hash: "h0", evidence: "ok", ...o });
const ISO = (ms) => new Date(ms).toISOString();
const ex0 = (o) => ({ terminal: "tx", at: T0 - 600e3, code: 0, signal: null, last: "끝 화면", ...o });
const ROWS = {
  r01: [it0({ state: "inbox", id: "010", kind: "question", top: "질문", summary: "이 제안을 진행할까?",
    questions: [{ label: "진행", prompt: "이 제안을 진행할까?", options: [{ key: "A", label: "진행한다", desc: "할 일로 보낸다" }, { key: "B", label: "하지 않는다", desc: "끝으로 보낸다", end: true }] }] })],
  r04: [it0({ state: "todo", id: "010", due: ISO(T0 - 2 * 3600e3), live: true, running: true, since: T0 - 600e3 })],
  r05: [it0({ state: "todo", id: "010", due: ISO(T0 + 5 * 3600e3), live: true, running: true, since: T0 - 600e3 })],
  r06: [res({ id: "010", pr: PRU(6), due: ISO(T0 + 5 * 3600e3) })],
  r07: [res({ id: "010", pr: PRU(7), check: { verdict: "확인함", hash: "old", head: "h7" } })],
  r08: [res({ id: "010", evidence: "none" })],
  r09: [res({ id: "010", pr: PRU(9) })],
  r10: [res({ id: "010", pr: PRU(10), check: { verdict: "확인함", hash: "h0", head: "h10" } })],
  r11: [res({ id: "010", check: { verdict: "확인함", hash: "h0", head: null } })],
  r12: [res({ id: "010", check: { verdict: "미검증", hash: "h0", head: null } })],
  r13: [res({ id: "010", check: { verdict: "어긋남", hash: "h0", head: null } })],
  r14: [res({ id: "010" })],
  r15: [it0({ state: "inbox", id: "010", top: "답", summary: "고마워" })],
  r16: [res({ id: "010" }), res({ id: "020" }), res({ id: "030" })],
  r17: [res({ id: "010", top: "답", kind: null, summary: "더 해 줘", live: true, talking: true, role: "talk", since: T0 - 180e3 })],
  r18: [it0({ state: "todo", id: "010", due: ISO(T0 + 72 * 3600e3), live: true, running: true, since: T0 - 600e3 })],
  r19: [it0({ state: "todo", id: "020", due: ISO(T0 + 24 * 3600e3), waiting_on: ["010"] })],
  r20: [it0({ state: "todo", id: "010", due: ISO(T0 + 24 * 3600e3) })],
  r21: [res({ id: "010", top: "답", kind: null, summary: "더 고칠 것 있니?", exited: ex0({ code: 0 }) })],
  r22: [it0({ state: "todo", id: "010", exited: ex0({ code: 0 }) })],
  r23: [it0({ state: "todo", id: "010", exited: ex0({ code: 1 }) }), it0({ state: "todo", id: "020", exited: ex0({ code: null, signal: "SIGTERM" }) }),
    it0({ state: "todo", id: "030", exited: ex0({ code: null }) })],
  r24: [res({ id: "010", top: "답", kind: null, summary: "다시 찍어 줘", exited: ex0({ code: 1, last: "pi: 529 overloaded_error" }) })],
  r25: [res({ id: "010", chief_asked: true })],
};
const TABLE_SCENE = {
  at: ISO(T0), self: M1, window: 200, H: 80,
  read: [{ machine: M1, snap: { cap: 3, queues: Object.entries(ROWS).map(([name, items]) => ({ name, inbox: items.filter((x) => x.state === "inbox").length, items })) } }],
  agents: [{ address: `${M1}/t9`, name: "막힌 에이전트", status: "blocked", cwd: "/w" }, { address: `${M1}/t8`, name: "오류 에이전트", status: "error", cwd: "/w" }],
  heads: { [PRU(10)]: "h10", [PRU(7)]: "h7" },
};
// [표의 「카드 상태」, 카드 key, 점 색 무리, 그 카드를 골랐을 때 오른쪽 머리에 있어야 하는 글]
const TABLE = [
  ["질문 · 자리 1", "m1|r01|010", "내 차례", "할 일: a로 답 · A 진행한다 / B 하지 않는다(끝)"],
  ["큐 밖 에이전트 질문(blocked) · 자리 2", "agent|m1/t9", "내 차례", "할 일: 그 칸에 가서 답하기"],
  ["큐 밖 에이전트 오류 · 자리 2", "agent|m1/t8", "오류", "할 일: 그 칸 열어 오류 보기"],
  ["할 일·하는 중 · 마감 지남 · 자리 3", "m1|r04|010", "내 차례", "할 일: c로 chief와 마감 다시 정하기"],
  ["할 일·하는 중 · 마감 48시간 안 · 자리 3", "m1|r05|010", "일꾼", "할 일 없음 · 일꾼이 하는 중"],
  ["나에게 · 마감 48시간 안 · 자리 3", "m1|r06|010", "내 차례", "할 일: c로 chief에 판정 맡기기"],
  ["결과 · 확인 뒤 바뀜 · 자리 4", "m1|r07|010", "내 차례", "할 일: c로 chief에 다시 판정 맡기기"],
  ["결과 · 증거 없음 · 자리 4", "m1|r08|010", "내 차례", "할 일: a로 증거 달라고 답"],
  ["결과 · PR · 판정 없음 · 자리 5", "m1|r09|010", "내 차례", "할 일: c로 chief에 판정 맡기기"],
  ["결과 · 판정 확인함 · PR 있음", "m1|r10|010", "내 차례", "할 일: m으로 머지"],
  ["결과 · 판정 확인함 · PR 없음", "m1|r11|010", "내 차례", "할 일: o로 끝내기"],
  ["결과 · 판정 미검증", "m1|r12|010", "내 차례", "할 일: Enter로 펼쳐 직접 확인"],
  ["결과 · 판정 어긋남", "m1|r13|010", "내 차례", "할 일: a로 고칠 것 답"],
  ["결과 · PR 없음 · 판정 없음 · 자리 7", "m1|r14|010", "내 차례", "할 일: c로 chief에 판정 맡기기"],
  ["결과 · 러너가 chief 봇에 판정 맡김", "m1|r25|010", "내 차례", "할 일: chief 판정 기다림 · c로 다시 맡기기"],
  ["나에게 · 맨 위가 내 답 · 일꾼 없음 · 결과 블록 없음 · 자리 7", "m1|r15|010", "내 차례", "할 일: Enter로 일꾼 말 읽기"],
  ["나에게 꽉 참 · 자리 6", "m1|r16|010", "내 차례", "나에게 꽉 참 · 새 일 멈춤"],
  ["일꾼 차례 · 맨 위가 내 답 · 일꾼 떠 있음", "m1|r17|010", "일꾼", "할 일 없음 · 내 답을 일꾼이 읽는 중"],
  ["할 일 · 일꾼 떠 있음 · 마감 48시간 밖", "m1|r18|010", "일꾼", "할 일 없음 · 일꾼이 하는 중"],
  ["할 일 · 선행 기다림", "m1|r19|020", "기다림", "할 일 없음 · 선행 010 기다림"],
  ["할 일 · 일꾼 자리 기다림", "m1|r20|010", "기다림", "할 일 없음 · 빈 일꾼 자리 기다림"],
  ["꺼진 일꾼 · exit 0 · 나에게 카드에서 답하던 실행", "m1|r21|010", "내 차례", `일꾼 ${hmOf(T0 - 600e3)} 대화로만 답하고 끝남 · exit 0`],
  ["꺼진 일꾼 · exit 0 · 할 일 카드", "m1|r22|010", "기다림", "할 일 없음 · 러너가 다시 띄운다 · 두 번 멈추면 질문으로 온다"],
  ["꺼진 일꾼 · exit 0 아님·signal·코드 모름 · 할 일 카드", "m1|r23|010", "오류", "할 일 없음 · 러너가 다시 띄운다 · 두 번 멈추면 질문으로 온다"],
  ["꺼진 일꾼 · exit 0 아님 · 나에게 카드에서 답하던 실행", "m1|r24|010", "내 차례", "할 일: a로 다시 시키기"],
];

test("관제판 목록 할 일 표: README 「상태별 「주인이 할 일」」 표의 행마다 그 점 색 무리와 오른쪽 머리의 「할 일」 문구가 나온다", async () => {
  const L = await boardOf(TABLE_SCENE);
  for (const [row, key, group, want] of TABLE) {
    assert.equal(L.group(key), group, `${row}: ${key} 는 ${group} 줄이다`);
    assert.ok(L.text(key).includes(want), `${row}: 「${want}」\n${L.text(key)}`);
  }
  // 같은 카드는 한 줄이다.
  const keys = L.rows.map((x) => x.key);
  assert.deepEqual(keys.length, new Set(keys).size, keys.join("\n"));
  // 내 차례 줄과 큐 밖 에이전트는 머리 둘째 줄이 「할 일: <키>로 <동사>」(에이전트는 「할 일: 그 칸 …」)이고, 다른 줄은 「할 일 없음 · …」이다.
  for (const x of L.rows) {
    const second = strip(L.heads[x.key][1] ?? "");
    if (x.x.act) assert.match(second, x.card ? /^할 일: ((a|c|o|Enter)로|m으로|chief 판정 기다림 ·) \S/ : /^할 일: 그 칸/, x.key);
    else assert.match(second, /^할 일 없음 · /, x.key);
  }
  // 마감 48시간 안 「나에게」 카드는 마감을 꼬리표 줄에 적는다. 꽉 찬 큐의 카드는 카드마다 제 할 일이 있다.
  assert.match(L.text("m1|r06|010"), /\nPR · \S+까지 5시간 · PR #6$/);
  for (const id of ["010", "020", "030"]) assert.match(L.text(`m1|r16|${id}`), /할 일: c로 chief에 판정 맡기기\n결과 · 나에게 꽉 참 · 새 일 멈춤$/);
  // 멈춘 일꾼: 오류·signal·코드 모름은 빨간 줄(오류), exit 0 은 회색 줄(기다림)이다.
  for (const id of ["010", "020", "030"]) assert.equal(L.group(`m1|r23|${id}`), "오류");
  assert.match(L.text("m1|r23|020"), /멈춤 · signal SIGTERM/);
  assert.match(L.text("m1|r23|030"), /멈춤 · 종료 코드 모름/);
  const red = (key) => L.heads[key].some((l) => l.includes("\x1b[31m"));
  assert.deepEqual(["m1|r22|010", "m1|r23|010", "m1|r23|020", "m1|r23|030"].map(red), [false, true, true, true]);
  assert.match(L.text("m1|r22|010"), /끝남 · exit 0/);
  // 답하던 일꾼의 오류 멈춤은 빨간 「일꾼 오류」와 화면 끝 줄이다. exit 0 은 흐린 한 줄이고 빨강이 아니다.
  assert.match(L.heads["m1|r24|010"][2], /\x1b\[31m일꾼 오류\x1b\[0m/);
  assert.match(L.text("m1|r24|010"), /\n> pi: 529 overloaded_error$/);
  assert.match(L.heads["m1|r21|010"].at(-1), /^\x1b\[90m일꾼 \d\d:\d\d 대화로만 답하고 끝남 · exit 0\x1b\[0m$/);
  assert.ok(!red("m1|r21|010"));
  // 회색 기다림 줄은 멈춘 일꾼(exit 0) 다음 선행·빈 자리 기다림이다. 범례 수는 무리마다 줄 수다(기다림은 범례에 없다).
  assert.deepEqual(L.rows.filter((x) => x.group === 4).map((x) => x.key), ["m1|r22|010", "m1|r19|020", "m1|r20|010"]);
  assert.deepEqual(L.counts, [4, 19, 0, 3, 3, 0]);
  assert.equal(strip(leftOf(L.screen[1])).trimEnd(), " ● 오류 4  ● 내 차례 19  ● 일꾼 3");
});

test("관제판 목록 장면 1(12:24): 470 결과(확인 뒤 바뀜·exit 0 대화 끝남)는 노란 줄, 030 하는 중(마감 임박)은 초록 줄이다. 할 일·마감·판정·PR·지금은 고른 카드 오른쪽 머리에 있다", async () => {
  const sc = SCENES[0];
  const L = await boardOf(sc, { H: 40 });
  const k470 = sceneKey(sc, "myrepo/470"), k030 = sceneKey(sc, "dotagents/030");
  assert.deepEqual(L.rows.map((x) => [x.key, L.group(x.key)]), [[k470, "내 차례"], [k030, "일꾼"]]);
  assert.equal(strip(leftOf(L.screen[1])).trimEnd(), " ● 내 차례 1  ● 일꾼 1");
  // 470: 첫 줄 번호·제목 전체, 둘째 줄 할 일, 셋째 줄 꼬리표·마감·판정·PR, 넷째 줄 흐린 「대화로만 답하고 끝남」이다.
  const [head, act, facts, note] = L.heads[k470];
  assert.equal(strip(head), "myrepo/470 재료 줄에 계량 단위 배지가 붙는다");
  assert.equal(strip(act), "할 일: c로 chief에 다시 판정 맡기기");
  assert.match(act, /\x1b\[1;33m할 일:\x1b\[0m \x1b\[1mc로 chief에 다시 판정 맡기기/);
  assert.match(strip(facts), /^확인 뒤 바뀜 · \S+까지 7시간 45분 · 판정 미검증 · PR #61$/);
  assert.match(facts, /\x1b\[90m판정 미검증\x1b\[0m/);
  assert.equal(strip(note), `일꾼 ${hmOf(Date.parse("2027-02-16T12:08:20+09:00"))} 대화로만 답하고 끝남 · exit 0`);
  assert.doesNotMatch(L.heads[k470].join(""), /\x1b\[31m/, "exit 0 은 빨강이 아니다");
  // 030: 「할 일 없음 · 일꾼이 하는 중」과 마감이 한 줄, 그 아래 「지금」 줄이다. 요약 「그렇게 해 줘」(주인의 답)는 어디에도 없다.
  assert.match(L.text(k030), /^dotagents\/030 도움말 창이 키 목록을 묶어 보인다\n할 일 없음 · 일꾼이 하는 중 2분 · \S+까지 7시간 45분\n지금 \d\d:\d\d grep -n 'KEYS'/);
  assert.match(L.heads[k030][1], /^\x1b\[32m할 일 없음 · 일꾼이 하는 중 2분\x1b\[0m/);
  assert.doesNotMatch(L.plain.join("\n") + L.text(k470) + L.text(k030), /그렇게 해 줘/);
  // 목록은 짧은 이름(없으면 제목 앞 20칸)과 번호 한 줄씩이다.
  assert.deepEqual(listOf(L).map((x) => [x.name, x.num]), [["재료 줄에 계량 단위…", "470"], ["도움말 창이 키 목록…", "030"]]);
});

test("관제판 목록 멈춤: 할 일 카드의 오류 멈춤은 빨간 줄(멈춘 때·종료 코드·화면 끝 줄), exit 0 멈춤은 회색 줄이다. 답하던 일꾼의 오류 멈춤은 노란 줄 「a로 다시 시키기」다", async () => {
  const sc = SCENES[2];
  const L = await boardOf(sc, { H: 40 });
  const k030 = sceneKey(sc, "dotagents/030"), k060 = sceneKey(sc, "dotagents/060"), k490 = sceneKey(sc, "myrepo/490");
  // 큐 묶음 안은 번호순이다(dotagents 030·060, 그다음 myrepo 490). 오류 카드가 있는 dotagents 가 위다.
  assert.deepEqual(L.rows.map((x) => [x.key, L.group(x.key)]), [[k030, "내 차례"], [k060, "오류"], [k490, "내 차례"]]);
  assert.equal(strip(L.heads[k030][1]), "할 일: c로 chief와 마감 다시 정하기");
  assert.match(L.text(k030), /\n마감 지남 · \S+ · 1시간 10분 지남 · 일꾼이 하는 중$/);
  assert.equal(L.text(k490), `myrepo/490 레시피 목록에서 태그 칩을 누르면 거른다\n할 일: a로 다시 시키기\n일꾼 오류 · ${hmOf(Date.parse("2027-02-17T21:05:00+09:00"))} 멈춤 · exit 1\n> pi: 529 overloaded_error · 다시 시도하세요`);
  assert.match(L.heads[k490][2], /\x1b\[31m일꾼 오류\x1b\[0m/);
  assert.equal(L.text(k060), `dotagents/060 꺼진 일꾼의 마지막 화면 줄을 남긴다\n할 일 없음 · 러너가 다시 띄운다 · 두 번 멈추면 질문으로 온다\n${hmOf(Date.parse("2027-02-17T21:12:00+09:00"))} 멈춤 · exit 1 · > Error: ENOENT: no such file or directory, open 'tools/q/x.mjs'`);
  const row060 = listOf(L).find((x) => x.num === "060");
  assert.match(L.screen[row060.row], /\x1b\[31m●\x1b\[0m/, "오류 멈춤은 빨간 점이다");
  assert.match(strip(leftOf(L.screen[1])), /^ ● 오류 1  ● 내 차례 2  ● 일꾼 0/);
  // 같은 카드의 일꾼이 exit 0 으로 끝났으면 회색 「끝남」이고 빨강이 없다.
  const zero = structuredClone(sc);
  zero.read[0].snap.queues[0].items[1].exited.code = 0;
  const Z = await boardOf(zero, { H: 40 });
  assert.equal(Z.group(k060), "기다림");
  assert.doesNotMatch(Z.heads[k060].join(""), /\x1b\[31m/);
  assert.match(Z.heads[k060][2], /\x1b\[90m\d\d:\d\d 끝남 · exit 0\x1b\[0m/);
  assert.ok(!Z.screen.some((l) => /\x1b\[31m/.test(leftOf(l))), "exit 0 만 있으면 목록에 빨강이 없다");
});

// 줄 순서 장면: 무리마다 한두 줄, 다른 기기(m2) 카드, 1시간 안·밖 끝 카드, 큐 밖 에이전트(오류·질문(blocked)·working·idle·done).
const ORDER_SCENE = {
  at: ISO(T0), self: M1, window: 140, H: 46,
  read: [
    { machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 1, items: [
      it0({ state: "inbox", id: "010", kind: "question", top: "질문", title: "질문 카드",
        questions: [{ label: "진행", prompt: "할까?", options: [{ key: "A", label: "한다", desc: "" }, { key: "B", label: "안 한다", desc: "", end: true }] }] }),
      it0({ state: "todo", id: "020", title: "하는 일", live: true, running: true, since: T0 - 600e3, short: "하는 일 짧게", now: { at: T0 - 60e3, text: "npm test" } }),
      it0({ state: "todo", id: "030", title: "멈춘 일", exited: ex0({ code: 1 }) }),
      it0({ state: "todo", id: "040", title: "기다리는 일", waiting_on: ["020"], plan: { v: 1, title: "계획 제목", nodes: [] } }),
      it0({ state: "done", id: "050", title: "방금 끝난 일", mtime: T0 - 1800e3 }),
      it0({ state: "done", id: "060", title: "오래전 끝난 일", mtime: T0 - 2 * 3600e3 }),
    ] }] } },
    { machine: "m2", snap: { cap: 10, queues: [{ name: "b", inbox: 0, items: [
      it0({ state: "todo", id: "070", title: "먼 기기에서 하는 일", short: "먼 기기", live: true, running: true, since: T0 - 60e3, now: { at: T0 - 30e3, text: "ls" } }),
      it0({ state: "done", id: "080", title: "먼 기기에서 끝난 일", mtime: T0 - 600e3 }),
    ] }] } },
  ],
  agents: [{ address: "m1/t1", name: "오류 에이전트", status: "error", cwd: "/w" }, { address: "m2/t2", name: "막힌 에이전트", status: "blocked", cwd: "/w" },
    ...["working", "working", "idle", "done"].map((status, i) => ({ address: `m1/t${10 + i}`, name: `pi ${status} ${i}`, status, cwd: "/w" }))],
};
// 줄 순서(dotagents/040): 큐 밖 에이전트가 맨 위, 그다음 큐 묶음이다. 큐 묶음끼리는 급한 카드(오류 030)가 있는 a 가 위이고,
// 묶음 안은 번호순, 선행 020 을 기다리는 040 은 020 바로 아래 └ 다. 끝 카드(d 로 보일 때)도 번호 자리다.
const ORDER_ROWS = [["오류", "오류 에이전트", "m1/t1"], ["내 차례", "막힌 에이전트", "m2/t2"], ["내 차례", "질문 카드", "010"], ["일꾼", "하는 일 짧게", "020"],
  ["기다림", "└ 계획 제목", "040"], ["오류", "멈춘 일", "030"], ["끝", "방금 끝난 일", "050"], ["일꾼", "먼 기기", "070 · m2"], ["끝", "먼 기기에서 끝난 일", "080 · m2"]];

test("관제판 목록 줄 순서·점 색·범례: 큐 밖 에이전트 → 큐 묶음(급한 카드가 있는 큐가 위, 안은 번호순)이고 점 색이 무리다. 범례 수는 그 점 줄 수다", async () => {
  const L = await boardOf(ORDER_SCENE, { done: true });
  assert.deepEqual(listOf(L).map((x, i) => [L.group(L.rows[i].key), x.name, x.num]), ORDER_ROWS);
  assert.deepEqual(L.b.list().rows.filter((r) => r.qhead).map((r) => r.key), [`queue|${M1}|a`, "queue|m2|b"]);
  const color = { 오류: 31, "내 차례": 33, 일꾼: 32, 기다림: 90, 끝: 90 };
  listOf(L).forEach((x, i) => assert.match(L.screen[x.row], new RegExp(`\\x1b\\[${color[ORDER_ROWS[i][0]]}m●\\x1b\\[0m`), `${x.name} 점 색`));
  // 범례: 점 색과 수. 오류·끝은 있을 때만, 기다림은 세지 않는다.
  assert.equal(strip(leftOf(L.screen[1])).trimEnd(), " ● 오류 2  ● 내 차례 2  ● 일꾼 2  ● 끝 2");
  assert.match(L.screen[1], /^ \x1b\[31m●\x1b\[0m \x1b\[90m오류\x1b\[0m 2  \x1b\[33m●\x1b\[0m \x1b\[90m내 차례\x1b\[0m 2  \x1b\[32m●\x1b\[0m \x1b\[90m일꾼\x1b\[0m 2  \x1b\[90m●\x1b\[0m \x1b\[90m끝\x1b\[0m 2 /);
  // 고른 줄(맨 위)만 옅은 회색 바탕이고 이름이 굵다. 끝 카드 이름은 흐리다.
  const [first] = listOf(L);
  assert.match(L.screen[first.row], /^\x1b\[48;5;254m \x1b\[31m●\x1b\[0m\x1b\[48;5;254m \x1b\[1m오류 에이전트\x1b\[0m/);
  assert.equal(L.screen.filter((l) => l.includes("48;5;254")).length, 1);
  const done = listOf(L).find((x) => x.name === "방금 끝난 일");
  assert.match(L.screen[done.row], /\x1b\[90m방금 끝난 일\x1b\[0m/);
  // 고른 에이전트 줄을 Enter 로 연 모달 머리: 주소·이름, 할 일, 꼬리표.
  const O = await boardOf(ORDER_SCENE, { done: true, keys: ["enter"] });
  assert.deepEqual(modalOf(O).slice(0, 3).map((l) => l.trimEnd()), ["m1/t1 오류 에이전트", "할 일: 그 칸 열어 오류 보기", "에이전트 오류 · m1"]);
});

test("관제판 목록 다른 기기·끝 카드: 다른 기기 카드는 같은 목록에서 번호 옆에 기기 이름이 흐리고, 끝 카드는 끝난 지 1시간 안인 것만 맨 아래 회색 줄이다", async () => {
  const L = await boardOf(ORDER_SCENE, { done: true });
  const far = listOf(L).filter((x) => / · m2$/.test(x.num));
  assert.deepEqual(far.map((x) => x.name), ["먼 기기", "먼 기기에서 끝난 일"]);
  for (const x of far) assert.ok(L.screen[x.row].includes(`\x1b[90m${x.num}\x1b[0m`), `${x.num} 은 흐리다`);
  const names = listOf(L).map((x) => x.name);
  assert.ok(!names.includes("오래전 끝난 일"), "끝난 지 2시간인 카드는 없다");
  assert.ok(names.indexOf("방금 끝난 일") < names.indexOf("먼 기기"), "끝 카드는 제 큐 묶음 안 번호 자리다");
  // 다른 기기 카드의 오른쪽 머리는 번호 옆에 기기 이름이다. 끝 카드는 「끝 · 시각」이다.
  assert.equal(strip(L.heads["m2|b|070"][0]), "b/070 · m2 먼 기기에서 하는 일");
  assert.equal(L.text("m1|a|050"), `a/050 방금 끝난 일\n끝 · ${hmOf(T0 - 1800e3)}`);
  // 경계: 끝난 지 정확히 1시간이면 있고, 1시간 1초면 없다.
  const edge = structuredClone(ORDER_SCENE);
  const its = edge.read[0].snap.queues[0].items;
  its.find((x) => x.id === "050").mtime = T0 - 3600e3;
  its.find((x) => x.id === "060").mtime = T0 - 3601e3;
  const E = await boardOf(edge, { done: true });
  assert.ok(listOf(E).some((x) => x.name === "방금 끝난 일") && !listOf(E).some((x) => x.name === "오래전 끝난 일"));
});

test("관제판 목록 큐 밖 에이전트: 오류는 빨간 줄, 주인 답을 기다리는 blocked 는 노란 내 차례 줄 「에이전트 질문」이고 working·idle·done 에이전트는 줄이 없다. 수는 ? 키 목록에 있다", async () => {
  const L = await boardOf(ORDER_SCENE);
  const agents = listOf(L).filter((x) => /^m\d\/t\d+$/.test(x.num));
  assert.deepEqual(agents.map((x) => [x.name, x.num]), [["오류 에이전트", "m1/t1"], ["막힌 에이전트", "m2/t2"]]);
  assert.match(L.screen[agents[0].row], /\x1b\[31m●/);
  assert.match(L.screen[agents[1].row], /\x1b\[33m●/);
  assert.deepEqual([L.group("agent|m1/t1"), L.group("agent|m2/t2")], ["오류", "내 차례"]);
  // 오른쪽 판: 할 일은 그대로 「그 칸에 가서 답하기」, 꼬리표는 노란 「에이전트 질문」이다. 오류는 빨간 「에이전트 오류」다.
  assert.equal(L.text("agent|m2/t2"), "m2/t2 막힌 에이전트\n할 일: 그 칸에 가서 답하기\n에이전트 질문 · m2");
  assert.match(L.heads["agent|m2/t2"][2], /\x1b\[33m에이전트 질문\x1b\[0m/);
  assert.match(L.heads["agent|m1/t1"][2], /\x1b\[31m에이전트 오류\x1b\[0m/);
  assert.doesNotMatch(L.plain.join("\n"), /막힘/);
  assert.doesNotMatch(L.plain.join("\n"), /pi (working|idle|done) \d|m1\/t1[0-3]/, "working·idle·done 에이전트는 목록에 없다");
  const H = await boardOf(ORDER_SCENE, { keys: ["?"] });
  assert.match(H.plain.join("\n"), /큐 밖 에이전트 6 · 질문·오류 2/);
});

test("관제판 큐 밖 에이전트 질문: blocked 에이전트 하나만 있으면 맨 윗줄은 「● 내 차례 1」이고 오류는 없다. --no-color 면 점 자리가 「내 차례」다. q brief 글 출력은 [에이전트 질문]이다", async () => {
  const sc = { at: ISO(T0), self: M1, window: 140, H: 30, read: [{ machine: M1, snap: { cap: 3, queues: [] } }],
    agents: [{ address: "m1/t5", name: "묻는 에이전트", status: "blocked", cwd: "/w" }] };
  const L = await boardOf(sc);
  assert.deepEqual(L.rows.map((x) => [x.key, L.group(x.key)]), [["agent|m1/t5", "내 차례"]]);
  assert.deepEqual(L.counts, [0, 1, 0, 0, 0, 0]);
  assert.equal(strip(leftOf(L.screen[1])).trimEnd(), " ● 내 차례 1  ● 일꾼 0");
  assert.deepEqual(L.heads["agent|m1/t5"].map((l) => strip(l).trimEnd()), ["m1/t5 묻는 에이전트", "할 일: 그 칸에 가서 답하기", "에이전트 질문 · m1"]);
  const N = await boardOf(sc, { color: false });
  assert.deepEqual(listOf(N).map((x) => [x.mark, x.name]), [["내 차례", "묻는 에이전트"]]);
  assert.equal(leftOf(N.plain[1]).trimEnd(), " 내 차례 1 · 일꾼 0");
  const { q } = briefSetup();
  const text = q(["brief"], "", withTerms([term("pro/t273", "blocked", { name: "묻는 에이전트" })]));
  assert.match(text, /1\. \[에이전트 질문\] 묻는 에이전트 \(blocked\) · pro/);
  assert.doesNotMatch(text, /막힘/);
});

// 다른 기기 연결이 오가는 판. machines·readMachine 을 바꿔 가며 readRemote 를 부른다. 이 기기는 ORDER_SCENE 의 m1, 다른 기기는 m2 다.
async function driftBoard() {
  const Q = await qlib();
  const { Board } = await import("./tui.mjs");
  const local = ORDER_SCENE.read[0].snap;
  const far = structuredClone(ORDER_SCENE.read[1].snap);
  far.queues[0].items.push(res({ id: "090", title: "먼 기기 결과" }));
  far.queues[0].inbox = 1;
  const st = { machines: [], reads: [], sent: [], pending: null };
  const ctx = { ...Q.tuiContext([]), self: M1, chatLocal: () => null, chatRemote: async () => ({ error: "시험" }),
    machines: async () => ({ machines: st.machines }), agents: async () => ({ terminals: [], machines: [] }),
    readMachine: (name) => { st.reads.push(name); return st.pending ? st.pending.promise : Promise.resolve({ snap: far }); },
    q: async (args, machine) => { st.sent.push([machine, ...args]); return { code: 0, out: "", err: "" }; } };
  const b = new Board(ctx, { color: false });
  b.d.local = local;
  b.width = 140;
  b.rebuild();
  const look = () => ({ counts: b.list().counts, keys: b.list().rows.map((x) => x.key), head: strip(b.header(200)), legend: leftOf(strip(b.render(140, 30).rows[1])).trimEnd() });
  return { b, st, look, far };
}
const withNow = async (fn) => { const real = Date.now; Date.now = () => T0; try { return await fn(); } finally { Date.now = real; } };

test("관제판 연결이 끊긴 기기: connected → unreachable → connected 동안 마지막 스냅샷 카드가 목록·맨 윗줄 수에 그대로다. 못 닿는 동안 맨 윗줄은 「못 닿음」이고 다시 읽는 중에도 마지막 스냅샷을 쓴다", () => withNow(async () => {
  const { b, st, look } = await driftBoard();
  st.machines = [{ name: "m2", state: "connected" }];
  await b.readRemote();
  const first = look();
  assert.ok(first.keys.includes("m2|b|070") && first.keys.includes("m2|b|090"), first.keys.join("\n"));
  assert.match(first.legend, /끝 2/);
  assert.match(first.head, /● m2 \d+초 전/);
  // 끊긴다: 다시 읽지 않고 카드와 수를 그대로 둔다.
  st.machines = [{ name: "m2", state: "unreachable" }];
  await b.readRemote();
  const off = look();
  assert.deepEqual(st.reads, ["m2"], "못 닿는 기기는 읽으러 가지 않는다");
  assert.deepEqual([off.counts, off.keys, off.legend], [first.counts, first.keys, first.legend]);
  assert.match(off.head, /○ m2 못 닿음/);
  // 다시 이어진다: 읽는 동안에도 마지막 스냅샷이다.
  st.machines = [{ name: "m2", state: "connected" }];
  let done;
  st.pending = { promise: new Promise((r) => { done = r; }) };
  const reading = b.readRemote();
  while (st.reads.length < 2) await new Promise((r) => setImmediate(r));
  const mid = look();
  assert.deepEqual([mid.counts, mid.keys, mid.legend], [first.counts, first.keys, first.legend]);
  assert.doesNotMatch(mid.head, /읽는 중/, "스냅샷이 있으면 「읽는 중」으로 비우지 않는다");
  done({ snap: b.d.remote.get("m2").snap });
  await reading;
  const back = look();
  assert.deepEqual([back.counts, back.keys, back.legend], [first.counts, first.keys, first.legend]);
  assert.match(back.head, /● m2 \d+초 전/);
}));

test("관제판 연결이 끊긴 기기: 한 번도 읽지 못한 기기는 카드가 없고 맨 윗줄만 「못 닿음」이다. hc machine ls 에서 사라진 기기는 카드를 뺀다", () => withNow(async () => {
  const { b, st, look } = await driftBoard();
  st.machines = [{ name: "m2", state: "unreachable" }];
  await b.readRemote();
  const v = look();
  assert.deepEqual(st.reads, []);
  assert.ok(!v.keys.some((k) => k.startsWith("m2|")), v.keys.join("\n"));
  assert.match(v.head, /○ m2 못 닿음/);
  st.machines = [{ name: "m2", state: "connected" }];
  await b.readRemote();
  assert.ok(look().keys.includes("m2|b|090"));
  st.machines = [];
  await b.readRemote();
  assert.ok(!look().keys.some((k) => k.startsWith("m2|")), "목록에서 사라진 기기는 빼낸다");
}));

test("관제판 연결이 끊긴 기기: 남은 카드를 골라 a 로 답하거나 o 로 끝내면 보내지 않고 알림 줄에 「m2 못 닿음」을 쓴다. 다시 이어지면 Ctrl+R 이 같은 글을 보낸다", () => withNow(async () => {
  const { b, st } = await driftBoard();
  st.machines = [{ name: "m2", state: "connected" }];
  await b.readRemote();
  st.machines = [{ name: "m2", state: "unreachable" }];
  await b.readRemote();
  b.select(b.list().rows.findIndex((x) => x.key === "m2|b|090"));
  const keys = (...ks) => ks.forEach((k) => b.key({ name: k, text: k.length === 1 ? k : undefined }));
  keys("a", "답", "enter");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(st.sent, []);
  assert.equal(b.s.notice?.text, "b/090 안 보냄 · m2 못 닿음 · Ctrl+R 다시");
  assert.equal(b.sends.at(-1).status, "failed");
  keys("o");
  assert.deepEqual([b.s.mode, b.s.notice?.text], ["view", "b/090 끝으로 못 보냄 · m2 못 닿음"]);
  assert.deepEqual(st.sent, []);
  // 못 닿는 사이 확인 창을 띄웠다가 끊겨도 y 는 보내지 않는다.
  st.machines = [{ name: "m2", state: "connected" }];
  await b.readRemote();
  keys("o");
  assert.equal(b.s.mode, "confirm");
  st.machines = [{ name: "m2", state: "unreachable" }];
  await b.readRemote();
  keys("y");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([b.s.mode, b.s.notice?.text, st.sent], ["view", "b/090 끝으로 못 보냄 · m2 못 닿음", []]);
  // 다시 이어지면 안 보낸 답을 Ctrl+R 로 보낸다.
  st.machines = [{ name: "m2", state: "connected" }];
  await b.readRemote();
  keys("ctrl+r");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(st.sent, [["m2", "say", "b/090", "답"]]);
}));

test("관제판 목록 NO_COLOR: 색이 없으면 점 자리에 무리 이름(오류·내 차례·일꾼·기다림·끝)을 쓰고 고른 줄 앞은 「›」, 범례는 글자와 수다", async () => {
  const L = await boardOf(ORDER_SCENE, { color: false, done: true });
  for (const l of L.screen) assert.doesNotMatch(l, /\x1b\[/, "색 코드가 없다");
  assert.deepEqual(listOf(L).map((x) => [x.mark, x.name]), ORDER_ROWS.map(([g, n]) => [g, n]));
  assert.deepEqual(listOf(L).map((x) => x.sel), ORDER_ROWS.map((_, i) => i === 0));
  assert.equal(leftOf(L.plain[1]).trimEnd(), " 오류 2 · 내 차례 2 · 일꾼 2 · 끝 2");
  // 한 목록 장면 1·2 도 같다. 줄마다 무리 이름이 점 자리에 있다.
  for (const n of [1, 2]) {
    const S = await sceneBoard(n, { color: false, done: true });
    assert.deepEqual(listOf(S).map((x) => x.mark), ONE_EXPECT[n].marks, `장면 ${n}`);
    assert.ok(S.screen.every((l) => !/\x1b\[/.test(l)));
  }
});

test("관제판 끝 카드 숨김: 처음에는 끝 무리 줄이 목록에 없고 맨 윗줄 「● 끝 N」은 그대로다. --no-color·80칸보다 좁은 창도 같다. 키 안내와 ? 목록에 d 가 있다", async () => {
  const open = ORDER_ROWS.filter(([g]) => g !== "끝");
  const L = await boardOf(ORDER_SCENE);
  assert.deepEqual(listOf(L).map((x, i) => [L.group(L.rows[i].key), x.name, x.num]), open);
  assert.ok(!L.rows.some((r) => r.group === 5), "끝 무리 줄이 없다");
  assert.deepEqual(L.counts, [2, 2, 0, 2, 1, 2], "숨겨도 끝 수는 센다");
  assert.equal(strip(leftOf(L.screen[1])).trimEnd(), " ● 오류 2  ● 내 차례 2  ● 일꾼 2  ● 끝 2");
  assert.match(rightOf(L.plain.at(-1)), / · d 끝 보이기 · \? 키\s*$/);
  // --no-color
  const N = await boardOf(ORDER_SCENE, { color: false });
  assert.deepEqual(listOf(N).map((x) => [x.mark, x.name]), open.map(([g, n]) => [g, n]));
  assert.equal(leftOf(N.plain[1]).trimEnd(), " 오류 2 · 내 차례 2 · 일꾼 2 · 끝 2");
  // 60칸: 목록만 보인다. 끝 줄은 없고 범례 수는 그대로다. d 로 보인다.
  for (const color of [true, false]) {
    const S = await boardOf(ORDER_SCENE, { W: 60, color });
    assert.ok(!S.plain.some((l) => /방금 끝난 일|먼 기기에서 끝난 일/.test(l)), S.plain.join("\n"));
    assert.match(S.plain[1], color ? /^ ● 오류 2 +● 내 차례 2 +● 일꾼 2 +● 끝 2/ : /^ 오류 2 · 내 차례 2 · 일꾼 2 · 끝 2/);
    const D = await boardOf(ORDER_SCENE, { W: 60, color, keys: ["d"] });
    assert.ok(D.plain.some((l) => /방금 끝난 일/.test(l)) && D.plain.some((l) => /먼 기기에서 끝난 일/.test(l)), D.plain.join("\n"));
    for (const l of [...S.screen, ...D.screen]) assert.ok(cols(l) <= 60, `${cols(l)}칸: ${strip(l)}`);
  }
  // 끝 카드가 없으면 키 안내에 d 가 없다. ? 목록 [보기]에는 늘 있다.
  const none = structuredClone(ORDER_SCENE);
  for (const r of none.read) for (const q of r.snap.queues) q.items = q.items.filter((x) => x.state !== "done");
  assert.doesNotMatch(rightOf((await boardOf(none)).plain.at(-1)), /d 끝/);
  const H = await boardOf(ORDER_SCENE, { keys: ["?"] });
  assert.match(H.plain.join("\n"), /\bd {2,}끝 카드 보이기·숨기기/);
});

test("관제판 d: 끝 무리 줄을 지금과 같은 자리·모양으로 보이고 다시 누르면 숨긴다. 고른 끝 카드가 숨으면 가장 가까운 보이는 줄로 옮기고, 빈 목록이면 빈 목록 동작이다", async () => {
  const shown = await boardOf(ORDER_SCENE, { done: true });
  const D = await boardOf(ORDER_SCENE, { keys: ["d"] });
  assert.deepEqual(D.screen, shown.screen, "d 를 누른 판은 끝 줄을 보이던 판과 글자·색까지 같다");
  const { GROUPS } = await import("./tui.mjs");
  assert.deepEqual(listOf(D).map((x, i) => [GROUPS[D.b.list().rows.filter((r) => !r.qhead)[i].group].name, x.name, x.num]), ORDER_ROWS);
  assert.match(rightOf(D.plain.at(-1)), / · d 끝 숨기기 · \? 키\s*$/);
  const DD = await boardOf(ORDER_SCENE, { keys: ["d", "d"] });
  assert.deepEqual(DD.screen, (await boardOf(ORDER_SCENE)).screen, "다시 누르면 처음 판이다");
  // 고른 줄이 숨지 않으면 그 줄에 머문다.
  const K = await boardOf(ORDER_SCENE, { pick: "m1|a|040", keys: ["d"] });
  assert.equal(K.b.cur().key, "m1|a|040");
  const bg = (X) => listOf(X).filter((x) => X.screen[x.row].includes("48;5;254")).map((x) => x.name);
  assert.deepEqual(bg(K), ["└ 계획 제목"]);
  // 끝 카드를 고르고 숨기면 가장 가까운 보이는 줄이다. 거리가 같으면 위 줄이다: 050 → 바로 위 030, 080 → 바로 위 070.
  for (const [pick, to, name, ref] of [["m1|a|050", "m1|a|030", "멈춘 일", "a/030 멈춘 일"], ["m2|b|080", "m2|b|070", "먼 기기", "b/070 · m2 먼 기기에서 하는 일"]]) {
    const S = await boardOf(ORDER_SCENE, { done: true, pick, keys: ["d"] });
    assert.equal(S.b.cur().key, to, pick);
    assert.deepEqual(bg(S), [name], `고른 줄 바탕이 ${to} 줄에 있다`);
    const SO = await boardOf(ORDER_SCENE, { done: true, pick, keys: ["d", "enter"] });
    assert.ok(modalOf(SO)[0].startsWith(ref), "Enter 면 옮긴 줄의 카드가 열린다");
  }
  // 줄기 안 끝 카드 240 을 고르고 숨기면 같은 묶음의 바로 위 줄 250 이다(줄기 안은 번호순: 220 · └250 · 240 · 260 …).
  const T = await lineageBoard({ pick: lkey("240"), keys: ["d"] });
  assert.equal(T.b.cur().key, lkey("250"));
  // 끝 카드만 있는 큐: 숨기면 빈 목록이다. 고른 줄이 없고 목록 자리는 「카드 없음」이다. 처음부터 숨긴 판과 같다.
  const only = structuredClone(ORDER_SCENE);
  only.agents = [];
  for (const r of only.read) for (const q of r.snap.queues) q.items = q.items.filter((x) => x.state === "done");
  const E = await boardOf(only, { done: true, keys: ["d"] });
  assert.equal(E.b.list().rows.length, 0);
  assert.equal(E.b.cur(), null);
  assert.equal(E.b.s.sel, 0);
  assert.equal(E.b.s.selKey, null);
  assert.match(leftOf(E.plain[3]), /^ 카드 없음/);
  assert.equal(strip(leftOf(E.screen[1])).trimEnd(), " ● 내 차례 0  ● 일꾼 0  ● 끝 2");
  assert.deepEqual(E.screen, (await boardOf(only)).screen);
});

test("관제판 끝 카드 숨김·줄기: 숨기면 끝 카드는 묶음 줄에서 빠지고, 열린 카드의 위 끝 카드면 그림에 흐린 「NNN 끝」으로 남는다", async () => {
  const L = await lineageBoard({ done: false, pick: null });
  assert.ok(!L.rows.some((r) => r.key === lkey("240") || r.key === lkey("230")), "끝 카드 240·230 줄이 없다");
  assert.deepEqual(L.rows.filter((r) => r.inner && r.line).map((r) => r.card.id), ["220", "250", "260", "270", "280"]);
  const left = panes(L).map((x) => x.left);
  assert.equal(left[0], lineageLeft[0], "범례의 끝 2 는 그대로다");
  assert.ok(left.includes(" │ ▾ 지운 카드의 첨부 파… · 5장 · 정할 것 3"), left.join("\n"));
  assert.ok(left.includes(" ▾ dotagents · 5장 · 내 차례 3"), "큐 머리줄 수도 끝 카드를 빼고 센다");
  assert.deepEqual(L.b.list().lines.map((x) => [x.name, x.ends]), [["200·240", ["200", "240"]]]);
  // 머리줄을 열면 그림의 240 은 목록 밖 끝 카드처럼 통째로 흐리다(지금 규칙 그대로).
  const P = await lineageBoard({ done: false, keys: ["enter"] });
  const at = (s) => P.screen.find((l) => strip(l).includes(s));
  assert.match(at("● 240 끝"), /\x1b\[90m● 240 끝\x1b\[0m/);
  assert.match(at("● 200 끝"), /\x1b\[90m● 200 끝\x1b\[0m/);
});

test("관제판 짧은 이름: 요약 일꾼이 지은 이름 → 계획 제목 → 제목 앞 20칸 순서로 고른다", async () => {
  const { shortName } = await import("./tui.mjs");
  const title = "단축키 안내가 한 화면에 모인다 도움말 창";
  const plan = { v: 1, title: "단축키 안내 한 화면", nodes: [] };
  assert.equal(shortName({ title, short: "단축키 안내 고침", plan }), "단축키 안내 고침");
  assert.equal(shortName({ title, short: "  ", plan }), "단축키 안내 한 화면", "빈 요약 이름은 없는 것이다");
  assert.equal(shortName({ title, short: null, plan: null }), "단축키 안내가 한 화…");
  assert.equal(shortName({ title: "재료 줄에 계량 단위 배지가 붙는다" }), "재료 줄에 계량 단위…", "자른 자리 끝 빈칸은 뺀다");
  assert.equal(shortName({ title: "짧은 제목" }), "짧은 제목");
  for (const t of [title, "재료 줄에 계량 단위 배지가 붙는다", "a".repeat(40)]) assert.ok(cols(shortName({ title: t })) <= 20);
  // 목록 줄도 이 순서다(ORDER_SCENE: 020 요약 이름, 040 계획 제목, 010 제목).
  const L = await boardOf(ORDER_SCENE);
  const by = Object.fromEntries(listOf(L).map((x) => [x.num, x.name]));
  assert.deepEqual([by["020"], by["040"], by["010"]], ["하는 일 짧게", "└ 계획 제목", "질문 카드"], "040 은 선행 020 아래 └ 다");
});

test("요약 일꾼은 짧은 이름도 짓는다: 띄울 때 summary/<번호>.short 자리를 주고, ls --json 은 그 첫 줄을 short 로 싣는다. 없으면 null", () => {
  const w = setup(); w.env.Q_SUMMARY = "1";
  const { q, fake, items } = w;
  q(["add", "--queue", "a"], spec("하나")); q(["add", "--queue", "a"], spec("둘"));
  sumTick(w); release(w);
  const s = sums(w)[0];
  assert.match(s.argv.at(-1), /쓸 곳 \S+summary\/010\.html · 짧은 이름 쓸 곳 \S+summary\/010\.short$/);
  const doc = fs.readFileSync(path.join(HERE, "summarizer.md"), "utf8");
  assert.match(doc, /## 짧은 이름/);
  assert.match(doc, /한글 12자\(24칸\) 안/);
  fs.writeFileSync(path.join(w.env.Q_HOME, "a", "summary", "010.short"), "\n  하나 짧게  \n둘째 줄\n");
  const its = items("a");
  assert.equal(its.find((x) => x.id === "010").short, "하나 짧게");
  assert.equal(its.find((x) => x.id === "020").short, null);
  // 끝 카드도 short 를 싣는다. 끝난 카드도 목록 맨 아래 한 시간 보인다.
  q(["done"], "됐다\n완료 조건:\n- [x] 된다 · 시험", { Q_QUEUE: "a", Q_ITEM: "010" });
  for (const t of Object.keys(fake().terms)) w.finish(t);
  q(["ok", "a/010"]);
  assert.equal(JSON.parse(q(["ls", "--json", "--all"])).queues[0].items.find((x) => x.id === "010").short, "하나 짧게");
});

test("q ok 는 카드를 끝으로 옮길 때 파일 시각을 새로 찍는다. 관제판은 그 시각으로 끝난 지 1시간을 센다", () => {
  const w = setup();
  const h = w.env.Q_HOME;
  const file = card(h, "a", "inbox", "010", { title: "오래 둔 결과" });
  const old = new Date(Date.now() - 3 * 3600e3);
  fs.utimesSync(file, old, old);
  const before = Date.now();
  w.q(["ok", "a/010"]);
  const st = fs.statSync(path.join(h, "a", "done", "010-c.md"));
  assert.ok(st.mtimeMs >= before - 2000, `끝으로 옮긴 때가 파일 시각이다: ${new Date(st.mtimeMs).toISOString()}`);
  const it = w.items("a").find((x) => x.id === "010");
  assert.equal(it.state, "done");
  assert.ok(Date.now() - it.mtime < 60e3);
});

// 장면 n 을 그 장면 창(120칸 × 40줄)에 그린다. 끝 카드 줄이 보이게 d 를 누른 상태(done)다. 고른 카드의 대화는 one-list-chats.json 이고, 대화가 없는 카드의 purpose 는 스펙 「목적」이다.
async function sceneBoard(n, opts = {}) {
  const sc = ONE[n - 1], [ck, cid] = sc.chat, ref = ck.replace("|", "/"), [queue, id] = ref.split("/");
  return boardOf({ ...sc, window: sc.W, ago: sc.remoteAgo },
    { chats: { [`${sc.self}|${ck}`]: { ...ONE_CHATS[cid], purpose: ONE_SPEC[ref] ?? null } }, sel: { machine: sc.self, queue, id }, done: true, ...opts });
}

test("관제판 한 목록 장면 1·2: 머리 줄·범례·큐 묶음 머리·목록 줄(단계·이름·번호·꼬리·점 색)이 기대 값과 같고, Enter 로 연 모달 머리 두 줄도 같다", async () => {
  const dot = (raw) => (raw.match(/\x1b\[(\d+)m●/) ?? [])[1] ?? null;
  for (const n of [1, 2]) {
    const sc = ONE[n - 1], want = ONE_EXPECT[n];
    const L = await sceneBoard(n);
    assert.equal(L.screen.length, sc.H);
    const [hl, hr] = want.header;
    assert.equal(L.screen[0], hl + " ".repeat(sc.W - cols(hl) - cols(hr)) + hr, `장면 ${n} 머리 줄`);
    assert.equal(L.plain[1].trimEnd(), want.legend, `장면 ${n} 범례 줄`);
    const heads = L.plain.map((l) => (l.match(/^ (▾ .*?)\s*$/) ?? [])[1]).filter(Boolean).map((h) => h.replace(/\s*·\s*/g, " · "));
    assert.deepEqual(heads, want.queues, `장면 ${n} 큐 머리줄`);
    const got = listOf(L).map((x) => [x.level, x.name, x.num, x.tail, dot(L.screen[x.row])]);
    assert.deepEqual(got, want.rows, `장면 ${n} 목록 줄\n${L.plain.join("\n")}`);
    const O = await sceneBoard(n, { keys: ["enter", "e"] });
    assert.deepEqual(modalOf(O).slice(0, 2).map((l) => l.trimEnd()), want.modal, `장면 ${n} 모달 머리`);
  }
  // 장면 1: 고른 일꾼 카드의 머리에 할 일 없음·마감·진행 막대, 「지금」 줄. 대화가 없어 스펙 「목적」이 첫 「나」 말이다. 실행 줄은 없다.
  const one = modalOf(await sceneBoard(1, { keys: ["enter", "e"] })).map((l) => l.trimEnd());
  assert.match(one[2], /^지금 09:19 npx vitest run calendar/);
  assert.equal(one[4], "나 · 스펙 「목적」");
  assert.ok(one[5].startsWith("물을 언제 줬는지 기억나지 않아"), one.join("\n"));
  assert.ok(!one.some((l) => /일꾼 시작|도구 \d+번/.test(l)));
  // 장면 2: 고른 질문 카드의 대화 머리줄 「질문 · 09:25」는 노랗다. 입력줄 안내는 A·B 로 바로 고른다.
  const two = await sceneBoard(2, { keys: ["enter", "e"] });
  const m2 = modalOf(two).map((l) => l.trimEnd());
  assert.match(modalRaw(two, m2.indexOf("질문 · 09:25")), /\x1b\[33m질문\x1b\[0m \x1b\[90m· 09:25\x1b\[0m/);
  assert.equal(m2.at(-1), "❯ A·B 로 바로 고른다 · a 로 답을 쓴다 · c chief · e 접기 · Esc 돌아가기 · d 끝 숨기기 · ? 키");
});

test("chat --json 은 스펙 「## 목적」 첫 문단을 purpose 로 낸다. 관제판은 대화가 없는 카드에서 그것을 첫 「나」 말로 보인다", async () => {
  const w = setup();
  w.q(["add", "--queue", "a"], `# 목적 있는 카드\n리포: z/a\n\n## 목적\n결정을 기록하지 않아\n같은 질문을 다시 조사한다.\n\n둘째 문단\n\n## 완료 조건\n- [ ] 된다\n`);
  w.q(["add", "--queue", "a"], spec("목적 없는 카드"));
  assert.equal(JSON.parse(w.q(["chat", "a/010", "--json"])).purpose, "결정을 기록하지 않아 같은 질문을 다시 조사한다.");
  assert.equal(JSON.parse(w.q(["chat", "a/020", "--json"])).purpose, null);
  const { Board } = await import("./tui.mjs");
  const b = new Board({ self: "m1", fmt: { hm: hmOf } }, { color: false });
  const cur = { key: "m1|a|010", card: { machine: "m1", queue: "a", id: "010" }, info: {} };
  b.item = () => ({ state: "todo" });
  b.chats.set(cur.key, { chat: { items: [{ at: T0, kind: "run", why: "start" }, { at: T0 + 1, kind: "tools", n: 3, last: "ls" }], queued: [], purpose: "결정을 기록하지 않아 같은 질문을 다시 조사한다." }, at: Date.now() });
  assert.deepEqual(b.chatLines(cur, 60).body, ["나 · 스펙 「목적」", "결정을 기록하지 않아 같은 질문을 다시 조사한다."]);
  b.chats.get(cur.key).chat.items.push({ at: T0 + 2, kind: "say", text: "일꾼 말" });
  assert.deepEqual(b.chatLines(cur, 60).body, ["일꾼 · " + hmOf(T0 + 2), "일꾼 말"], "대화가 생기면 목적은 빠진다");
});

test("brief·watch --once 자리 3: 할 일·하는 중 카드는 마감이 지났을 때만 자리 3이고 임박이면 top 에 없다. 나에게 카드는 그대로다. --json 필드 이름은 그대로다", () => {
  const w = watchSetup();
  const h = w.home();
  card(h, "a", "todo", "010", { top: null, title: "임박한 할 일", due: KST(5 * H) });
  card(h, "a", "todo", "020", { top: null, title: "하는 중 임박", due: KST(5 * H) });
  w.run(h, "a", "020", { session: "q-a-020", terminal: "t20", launches: 1 }, { terminal: "t20", started: Date.now() - 60000 });
  w.hcTerm("t20", { state: "live", created_ms: Date.now() - 60000 });
  card(h, "a", "todo", "030", { top: null, title: "지난 할 일", due: KST(-2 * H) });
  card(h, "b", "inbox", "040", { title: "임박한 결과", due: KST(5 * H) });
  card(h, "b", "inbox", "050", { title: "지난 결과", due: KST(-1 * H) });
  const b = JSON.parse(w.q(["brief", "--json"]));
  assert.deepEqual(b.cards.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["b/050", 3, "마감 지남"], ["a/030", 3, "마감 지남"], ["b/040", 3, "마감 임박"]]);
  assert.deepEqual(refs(b.top), ["b/050", "a/030", "b/040"]);
  assert.equal(b.waiting, 2, "임박한 할 일·하는 중은 나머지 수에만 센다");
  assert.equal(b.rest, 2);
  assert.deepEqual(Object.keys(b), ["at", "focus", "machines", "top", "rest", "waiting", "worker_turn", "worker_turn_cards", "agents", "cards", "auto", "auto_rows", "warnings"]);
  for (const c of b.cards) assert.deepEqual(Object.keys(c), ["slot", "reason", "machine", "queue", "id", "title", "repo", "state", "kind", "pr", "due", "at", "file", "focus", "changed"]);
  const text = w.q(["brief"]);
  assert.doesNotMatch(text, /a\/010|a\/020/);
  assert.match(text, /1\. \[마감 지남\] b\/050 지난 결과/);
  assert.match(text, /2\. \[마감 지남\] a\/030 지난 할 일/);
  assert.match(text, /3\. \[마감 임박\] b\/040 임박한 결과/);
  assert.match(text, /나머지 2개 \(할 일·하는 중 2\)/);
  // 글 관제판은 같은 때 같은 규칙이다.
  const m = w.watch();
  assert.deepEqual(m.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]));
  const out = w.text();
  const now = out.slice(out.indexOf("지금 볼 것"), out.indexOf("\n일꾼 "));
  assert.match(now, /^지금 볼 것 3 · 일꾼 차례 0 · 나머지 2\n1 \[마감 지남\] b\/050 지난 결과\n.*\n2 \[마감 지남\] a\/030 지난 할 일\n.*\n3 \[마감 임박\] b\/040 임박한 결과\n/);
  assert.doesNotMatch(now, /임박한 할 일|하는 중 임박/);
});

// ---------- 자동 후속 ----------
// 러너(q tick)가 규칙대로 하는 후속을 묻지 않고 한다. 가짜 term·가짜 gh·임시 리포만 쓴다. 실제 GitHub 과 ~/.queue 를 건드리지 않는다.
const HEAD = "abc1234def5678";
function autoSetup(prs = {}) {
  const w = setup();
  const g = withGh(w.env, prs);
  Object.assign(w.env, { Q_AUTO: "1", Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH, Q_PI_SESSIONS: path.join(w.dir, "sessions") });
  const set = (url, c) => { const s = g.read(); Object.assign(s.prs[url], c); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  const caps = path.join(w.dir, "captures");
  fs.mkdirSync(caps, { recursive: true });
  // 시험 출력 파일. last 가 마지막 줄이다.
  const capture = (name, last = "exit 0") => { const f = path.join(caps, name); fs.writeFileSync(f, `# tests 3\n# pass 3\n${last}\n`); return f; };
  const rp = (id = "010", q = "a") => path.join(w.env.Q_HOME, q, ".run", `${id}.json`);
  const rec = (id, q) => (fs.existsSync(rp(id, q)) ? JSON.parse(fs.readFileSync(rp(id, q), "utf8")) : {});
  const fileOf = (id = "010", q = "a") => w.items(q).find((i) => i.id === id).file;
  const tick = () => JSON.parse(w.q(["tick", "--json"]))[0];
  const brief = () => JSON.parse(w.q(["brief", "--json"]));
  // 할 일 카드를 띄우고 일꾼이 결과를 낸 뒤 끝난다.
  const result = (body, id = "010") => {
    w.q(["add", "--queue", "a"], spec(`일 ${id}`)); w.q(["tick"]);
    const run = w.fake().runs.find((r) => r.labels.includes(`q.item=${id}`) && !role(r));
    w.q(["done"], body, { Q_QUEUE: "a", Q_ITEM: id });
    w.finish(run.t);
    return run;
  };
  return { ...w, g, set, capture, rec, fileOf, tick, brief, result };
}
const OPEN = (c = {}) => ({ [URL35]: { number: 35, url: URL35, isDraft: true, state: "OPEN", title: "t", headRefOid: HEAD, mergeable: "MERGEABLE", ...c } });
const resultBody = (...more) => ["됐다", "못 한 것 없음", `PR: ${URL35}`, ...more, "완료 조건:", "- [x] 된다 · 시험 통과"].join("\n");
const topBlock = (file) => (fs.readFileSync(file, "utf8").match(/^## (\S+) · /m) ?? [])[1];
// 세션 파일을 지금 시각으로 쓴다. 마지막 어시스턴트 말이 text 면 대화로만 답하고 끝난 실행이다. error 면 오류로 끝난 실행이다.
function nowSession(dir, session, first, last) {
  const d = path.join(dir, "sessions", "--home--");
  fs.mkdirSync(d, { recursive: true });
  const t = Date.now();
  const rows = [{ type: "session", id: session },
    { type: "message", timestamp: new Date(t).toISOString(), message: { role: "user", content: [{ type: "text", text: first }] } },
    { type: "message", timestamp: new Date(t + 1000).toISOString(), message: last.error
      ? { role: "assistant", content: [], stopReason: "error", errorMessage: last.error }
      : { role: "assistant", content: [{ type: "text", text: last.text }], stopReason: "stop" } }];
  fs.writeFileSync(path.join(d, `2026-12-01T00-00-00Z_${session}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
// 질문 카드에 주인이 답해 답하는 실행(talk)을 띄운다.
function talking(w) {
  w.q(["add", "--queue", "a"], spec("물어볼 일")); w.q(["tick"]);
  const first = w.fake().runs[0];
  w.q(["ask"], "어느 쪽?\n- A: 하나\n- B: 둘", { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(first.t);
  w.q(["say", "a/010", "B 로 해 줘"]);
  const talk = w.fake().runs.at(-1);
  assert.equal(role(talk), "talk");
  return { first, talk };
}

test("자동 ① 할 일 일꾼이 결과 없이 처음 끝나면 다음 tick 에 같은 세션으로 「직전 실행이 결과 없이 끝났다: <q log 마지막 줄>. 하던 데서 잇는다」를 보낸다", () => {
  const w = autoSetup();
  w.q(["add", "--queue", "a"], spec("멈추는 일"));
  w.tick();
  const first = w.fake().runs[0];
  w.finish(first.t);
  const out = w.tick();
  assert.deepEqual(out.started.map((x) => [x.id, x.cont]), [["010", true]]);
  const again = w.fake().runs[1];
  assert.equal(sid(again), sid(first), "같은 세션");
  assert.match(again.argv.at(-1), /^계속한다\. 직전 실행이 결과 없이 끝났다: 화면\. 하던 데서 잇는다\. 큐 a · 번호 010/);
  const text = fs.readFileSync(w.fileOf(), "utf8");
  assert.match(text, /^# 멈추는 일\n\n## 자동 · \d{4}-\d\d-\d\d \d\d:\d\d\n\n한 일: 같은 대화로 이어 띄움\n까닭: 직전 실행이 결과 없이 끝났다: 화면\n/);
  const b = w.brief();
  assert.deepEqual(b.top, [], "주인 차례로 세지 않는다");
  assert.deepEqual(b.auto.map((a) => [a.queue, a.id, a.did]), [["a", "010", "같은 대화로 이어 띄움"]]);
  // 자동 블록은 스펙 칸이 아니다. 요약 해시와 맨 위 블록 판정에 들지 않는다.
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.top, it.kind, it.running], ["todo", null, null, true]);
});

test("체크포인트 실험: .ckpt/<번호>.json 이 있으면 「계속」 말에 노드·done_when·evidence 를 붙여 같은 노드부터 잇게 한다", () => {
  const w = autoSetup();
  w.q(["add", "--queue", "a"], spec("멈추는 일"));
  w.tick();
  const first = w.fake().runs[0];
  const ck = path.join(w.env.Q_HOME, "a", ".ckpt", "010.json");
  fs.mkdirSync(path.dirname(ck), { recursive: true });
  fs.writeFileSync(ck, JSON.stringify({ node: "구현", done_when: "시험 통과", evidence: "실패 시험 먼저 씀", at: "2026-12-12T11:00:00+09:00" }));
  w.finish(first.t);
  w.tick();
  const again = w.fake().runs[1];
  assert.match(again.argv.at(-1), /^계속한다\. 일꾼이 남긴 체크포인트: 노드 「구현」 · done_when: 시험 통과 · evidence: 실패 시험 먼저 씀 · at: 2026-12-12T11:00:00\+09:00\. 이 노드부터 잇는다\. 끝난 노드는 다시 하지 않는다\. 직전 실행이 결과 없이 끝났다: 화면\. 하던 데서 잇는다\. 큐 a · 번호 010/);
});

test("체크포인트 실험: 답하던 실행을 이을 때도 체크포인트를 붙이고, 파일이 깨졌으면 지금처럼 화면 줄만으로 잇는다", () => {
  const w = autoSetup();
  const { first, talk } = talking(w);
  const ck = path.join(w.env.Q_HOME, "a", ".ckpt", "010.json");
  fs.mkdirSync(path.dirname(ck), { recursive: true });
  fs.writeFileSync(ck, JSON.stringify({ node: "고치기", done_when: "B 로 바꿈", evidence: "", at: "2026-12-12T11:00:00+09:00" }));
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.finish(talk.t);
  assert.deepEqual(w.tick().talk_resumed, ["010"]);
  assert.match(w.fake().runs.at(-1).argv.at(-1), /^계속한다\. 일꾼이 남긴 체크포인트: 노드 「고치기」 · done_when: B 로 바꿈 · at: 2026-12-12T11:00:00\+09:00\. 이 노드부터 잇는다\. 끝난 노드는 다시 하지 않는다\. 직전 실행이 결과 없이 끝났다: 화면\./);
  // 깨진 체크포인트: 없는 것과 같다.
  const w2 = autoSetup();
  w2.q(["add", "--queue", "a"], spec("멈추는 일"));
  w2.tick();
  const ck2 = path.join(w2.env.Q_HOME, "a", ".ckpt", "010.json");
  fs.mkdirSync(path.dirname(ck2), { recursive: true });
  fs.writeFileSync(ck2, "{깨진 json");
  w2.finish(w2.fake().runs[0].t);
  w2.tick();
  assert.match(w2.fake().runs[1].argv.at(-1), /^계속한다\. 직전 실행이 결과 없이 끝났다: 화면\. 하던 데서 잇는다\. 큐 a · 번호 010/);
  assert.doesNotMatch(w2.fake().runs[1].argv.at(-1), /체크포인트/);
});

test("체크포인트 실험: 결과나 질문을 올리면 체크포인트를 지운다(주인 답으로 계획이 바뀐 뒤 지난 노드를 붙이지 않는다)", () => {
  const w = autoSetup();
  w.q(["add", "--queue", "a"], spec("끝나는 일"));
  w.tick();
  const ck = path.join(w.env.Q_HOME, "a", ".ckpt", "010.json");
  fs.mkdirSync(path.dirname(ck), { recursive: true });
  fs.writeFileSync(ck, JSON.stringify({ node: "구현", done_when: "시험 통과", evidence: "", at: "2026-12-12T11:00:00+09:00" }));
  w.q(["ask"], "### 정할 것\nA 로 할까?", { Q_QUEUE: "a", Q_ITEM: "010" });
  assert.equal(fs.existsSync(ck), false);
  fs.writeFileSync(ck, JSON.stringify({ node: "구현", done_when: "시험 통과", evidence: "", at: "2026-12-12T11:00:00+09:00" }));
  w.q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  assert.equal(fs.existsSync(ck), false);
});

test("체크포인트 실험: 비밀처럼 보이는 값이 있으면 붙이지 않고, 제어 문자는 지운다", () => {
  const cont = (c) => {
    const w = autoSetup();
    w.q(["add", "--queue", "a"], spec("멈추는 일"));
    w.tick();
    const ck = path.join(w.env.Q_HOME, "a", ".ckpt", "010.json");
    fs.mkdirSync(path.dirname(ck), { recursive: true });
    fs.writeFileSync(ck, JSON.stringify(c));
    w.finish(w.fake().runs[0].t);
    w.tick();
    return w.fake().runs[1].argv.at(-1);
  };
  for (const evidence of ["토큰 sk-abcDEF123456789xyz 로 확인", "password=hunter2", "Authorization: Bearer abcdefgh12345678"]) {
    const m = cont({ node: "배포", evidence });
    assert.doesNotMatch(m, /체크포인트|sk-abc|hunter2|abcdefgh/);
    assert.match(m, /^계속한다\. 직전 실행이 결과 없이 끝났다/);
  }
  const m = cont({ node: "구현\x1b[2J\x1b]0;t\x07\n\n끝", done_when: "", evidence: "" });
  assert.doesNotMatch(m, /[\x00-\x09\x0b-\x1f\x7f]/);
  assert.match(m, /^계속한다\. 일꾼이 남긴 체크포인트: 노드 「구현 \[2J \]0;t 끝」\. 이 노드부터/);
});

test("체크포인트 실험: 체크포인트 자리에 폴더가 있어도 q done 은 끝까지 돈다(결과 시각을 남기고 폴더를 지운다)", () => {
  const w = autoSetup();
  w.q(["add", "--queue", "a"], spec("끝나는 일"));
  w.tick();
  const ck = path.join(w.env.Q_HOME, "a", ".ckpt", "010.json");
  fs.mkdirSync(ck, { recursive: true });
  w.q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  assert.equal(fs.existsSync(ck), false);
  assert.notEqual(w.rec().returned, undefined);
});

test("자동 ① 답하던 실행이 q done·q ask 없이 오류로 끝나면 다음 tick 에 같은 session-id 로 한 번 잇고 일꾼 차례로 센다", () => {
  const w = autoSetup();
  const { first, talk } = talking(w);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.finish(talk.t);
  const out = w.tick();
  assert.deepEqual(out.talk_resumed, ["010"]);
  const again = w.fake().runs.at(-1);
  assert.deepEqual([role(again), sid(again)], ["talk", sid(first)]);
  assert.match(again.argv.at(-1), /^계속한다\. 직전 실행이 결과 없이 끝났다: 화면\. 하던 데서 잇는다\. 큐 a · 번호 010/);
  assert.equal(topBlock(w.fileOf()), "자동");
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.top, it.talking], ["inbox", "답", true], "맨 위 대화 블록은 여전히 주인의 답이다");
  const b = w.brief();
  assert.deepEqual([refs(b.top), b.worker_turn], [[], 1], "주인 차례가 아니라 일꾼 차례다");
  assert.deepEqual(b.auto.map((a) => a.did), ["같은 대화로 이어 띄움"]);
  // 대화에는 자동 블록이 일어난 일로 남는다.
  const chat = JSON.parse(w.q(["chat", "a/010", "--json"]));
  assert.ok(chat.items.some((x) => x.kind === "event" && x.text === "자동 · 같은 대화로 이어 띄움"));
});

test("자동 ① 답하던 실행이 대화로만 답하고 끝나면(worker.md 「주인이 말을 걸 때」) 잇지 않는다. q done 을 낸 실행도 잇지 않는다", () => {
  const w = autoSetup();
  const { first, talk } = talking(w);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { text: "B 는 둘이다. 그대로 두겠다." });
  w.finish(talk.t);
  assert.equal(w.tick().talk_resumed, undefined);
  assert.equal(w.fake().runs.length, 2);
  // 결과를 낸 실행
  w.q(["say", "a/010", "그럼 B 로 고쳐"]);
  const talk2 = w.fake().runs.at(-1);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.q(["done"], "고쳤다", { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(talk2.t);
  assert.equal(w.tick().talk_resumed, undefined);
  assert.equal(w.fake().runs.length, 3);
});

test("자동 ①′ 같은 카드에서 두 번째로 결과 없이 끝나면 잇지 않고 「멈춤」 질문으로 주인 차례가 된다. 할 일 일꾼도 같다", () => {
  const w = autoSetup();
  const { first, talk } = talking(w);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.finish(talk.t);
  w.tick();
  const again = w.fake().runs.at(-1);
  w.finish(again.t);
  const out = w.tick();
  assert.deepEqual(out.talk_stopped, ["010"]);
  assert.equal(w.fake().runs.length, 3, "두 번째는 잇지 않는다");
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.kind], ["inbox", "question"]);
  assert.match(it.summary, /결과 없이 2번 멈췄다/);
  assert.deepEqual(w.brief().top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 1, "질문"]]);
  // 할 일 일꾼: 처음은 잇고 두 번째는 질문이다.
  const v = autoSetup();
  v.q(["add", "--queue", "a"], spec("멈추는 일"));
  v.tick(); v.finish(v.fake().runs[0].t);
  v.tick(); v.finish(v.fake().runs[1].t);
  const stop = v.tick();
  assert.deepEqual(stop.stopped, ["010"]);
  assert.equal(v.fake().runs.length, 2);
  assert.deepEqual([v.items("a")[0].state, v.items("a")[0].kind], ["inbox", "question"]);
});

// dotagents/460: 러너가 이어 갈 카드는 그 틈에 q2 「정할 것」(dotOf 'me')에 안 뜬다. 판정은 q ls --json 의 runner_next 다.
// 결과 카드에 주인이 말을 걸어 답하는 실행이 뜨고, 그 실행이 오류로(결과 없이) 끝난다.
function talkEndedOnResult(w) {
  w.result(resultBody());
  w.tick();
  w.q(["say", "a/010", "그림을 다시 그려 줘"]);
  const talk = w.fake().runs.at(-1);
  assert.equal(role(talk), "talk");
  nowSession(w.dir, sid(talk), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.finish(talk.t);
  return talk;
}
const sidebar = () => import("../q2/sidebar.mjs");

test("자동 ①″ 대화 실행이 결과 없이 처음 끝난 「나에게」 결과 카드는 다음 tick 까지 runner_next=resume 이라 dotOf 가 me 가 아니다 (dotagents/460)", async () => {
  const { dotOf } = await sidebar();
  const w = autoSetup();
  talkEndedOnResult(w);
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.top, it.talking, it.runner_next], ["inbox", "답", false, "resume"]);
  assert.equal(dotOf(it), "wait", "러너가 이을 카드는 기다림이다");
  // 러너가 이어 띄우면 일꾼 차례다.
  assert.deepEqual(w.tick().talk_resumed, ["010"]);
  const after = w.items("a")[0];
  assert.deepEqual([after.talking, after.runner_next, dotOf(after)], [true, null, "work"]);
});

test("brief: 러너가 이어 갈(runner_next=resume) 카드는 지금 볼 것에 없고 일꾼 차례에 센다. 두 번째로 멈추면 주인 차례로 돌아온다", () => {
  const w = autoSetup();
  talkEndedOnResult(w);
  const b = w.brief();
  assert.equal(b.cards.some((c) => `${c.queue}/${c.id}` === "a/010"), false, "q2 처럼 주인 차례가 아니다");
  assert.deepEqual(b.worker_turn_cards.map((c) => `${c.queue}/${c.id}`), ["a/010"]);
  w.tick();
  w.finish(w.fake().runs.at(-1).t);
  const gap = w.brief();
  assert.equal(gap.worker_turn, 0, "다음 tick 이 「멈춤」 질문을 올릴 카드는 주인 차례다");
  assert.equal(gap.cards.some((c) => `${c.queue}/${c.id}` === "a/010"), true);
});

test("자동 ①″ 답하던 터미널이 없어져도(term exit 3) runner_next=resume 이다. 「broken」처럼 못 읽으면 러너도 건너뛰어 null 이다 (dotagents/460)", async () => {
  const { dotOf } = await sidebar();
  const w = autoSetup();
  const talk = talkEndedOnResult(w);
  const s = w.fake(); delete s.terms[talk.t]; fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify(s));
  const gone = w.items("a")[0];
  assert.deepEqual([gone.runner_next, dotOf(gone)], ["resume", "wait"]);
  assert.deepEqual(w.tick().talk_resumed, ["010"], "러너도 잇는다");
  const v = autoSetup();
  const t2 = talkEndedOnResult(v);
  const s2 = v.fake(); s2.terms[t2.t] = "broken"; fs.writeFileSync(v.env.Q_FAKE_STATE, JSON.stringify(s2));
  assert.equal(v.items("a")[0].runner_next, null);
  assert.equal(v.tick().talk_resumed, undefined);
});

test("자동 ①″ 같은 카드가 두 번째로 결과 없이 끝나면 runner_next 가 없어 dotOf 가 me 다. 「멈춤」 질문이 붙어도 me 다 (dotagents/460)", async () => {
  const { dotOf } = await sidebar();
  const w = autoSetup();
  talkEndedOnResult(w);
  w.tick();
  const again = w.fake().runs.at(-1);
  w.finish(again.t);
  const gap = w.items("a")[0];
  assert.deepEqual([gap.runner_next, dotOf(gap)], [null, "me"], "다음 tick 은 「멈춤」 질문을 올린다. 그 틈도 주인 차례다");
  assert.deepEqual(w.tick().talk_stopped, ["010"]);
  const it = w.items("a")[0];
  assert.deepEqual([it.kind, it.runner_next, dotOf(it)], ["question", null, "me"]);
  assert.match(it.summary, /결과 없이 2번 멈췄다/);
});

test("자동 ①″ Q_AUTO=0 이거나 쓸 모델이 없으면 처음 결과 없이 끝난 카드도 dotOf 가 me 다. 대화로만 답한 카드도 me 다 (dotagents/460)", async () => {
  const { dotOf } = await sidebar();
  const w = autoSetup();
  talkEndedOnResult(w);
  w.env.Q_AUTO = "0";
  const off = w.items("a")[0];
  assert.deepEqual([off.runner_next, dotOf(off)], [null, "me"]);
  assert.equal(w.tick().talk_resumed, undefined, "러너도 잇지 않는다");
  // 모델 없음: 러너가 띄우지 못하고 기록을 돌려 둔다. 그동안 주인 차례다.
  const v = autoSetup();
  talkEndedOnResult(v);
  ALL_LIMITED(v.env, 120, false);
  const held = v.items("a")[0];
  assert.deepEqual([held.runner_next, dotOf(held)], [null, "me"]);
  assert.equal(v.tick().talk_resumed, undefined);
  // 대화로만 답하고 끝난 실행은 잇지 않는다.
  const u = autoSetup();
  u.result(resultBody());
  u.tick();
  u.q(["say", "a/010", "이거 왜 그래?"]);
  const talk = u.fake().runs.at(-1);
  nowSession(u.dir, sid(talk), "주인이 말을 걸었다.", { text: "그렇게 정했다." });
  u.finish(talk.t);
  const answered = u.items("a")[0];
  assert.deepEqual([answered.runner_next, dotOf(answered)], [null, "me"]);
});

test("자동 ② 결과의 PR 이 CONFLICTING 이면 merge 로 풀라고 돌려보낸다. 카드는 일꾼 차례이고 봇 검토·주인 차례가 아니다", () => {
  const w = autoSetup(OPEN({ mergeable: "CONFLICTING" }));
  w.env.Q_REVIEW = "1";
  const cap = w.capture(`010-test-q-${HEAD.slice(0, 7)}.txt`);
  const run = w.result(resultBody(`시험: ${cap}`));
  const out = w.tick();
  assert.deepEqual(out.auto_bounced, ["010"]);
  assert.equal(out.reviewing, undefined, "봇 검토를 띄우지 않는다");
  const back = w.fake().runs.at(-1);
  assert.deepEqual([role(back), sid(back)], ["talk", sid(run)]);
  assert.match(back.argv.at(-1), /^러너가 결과를 돌려보냈다\. 큐 a · 번호 010 .*PR #35 이 기준 브랜치와 충돌한다\. 기준 브랜치를 merge 해서 풀어라\. rebase·force push 금지\. 새 head 시험 출력을 붙여라\./);
  const text = fs.readFileSync(w.fileOf(), "utf8");
  assert.match(text, /^# 일 010\n\n## 자동 · .*\n\n한 일: 돌려보냄: PR #35 충돌\n까닭: 결과 검사에 걸렸다\n보낸 말: PR #35 이 기준 브랜치와 충돌한다/);
  const b = w.brief();
  assert.deepEqual([refs(b.top), b.worker_turn], [[], 1]);
  assert.equal(w.tick().reviewing, undefined, "일꾼이 도는 동안에도 검토하지 않는다");
  assert.equal(w.fake().runs.filter((r) => role(r) === "review").length, 0);
  assert.equal(w.fake().runs.length, 2, "같은 결과는 다시 돌려보내지 않는다");
  // 일꾼이 풀고 새 결과를 내면 다시 검사한다. 통과하면 검토가 뜬다.
  w.set(URL35, { mergeable: "MERGEABLE", headRefOid: "fed9876aaaa" });
  const cap2 = w.capture("010-test-q-fed9876.txt");
  w.q(["done"], resultBody(`시험: ${cap2}`), { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(back.t);
  const next = w.tick();
  assert.equal(next.auto_bounced, undefined);
  assert.deepEqual(next.reviewing, ["010"]);
});

test("자동 ③ PR head 7자가 든 시험 출력 파일이 없거나 마지막 줄이 exit 0 이 아니면 돌려보낸다. 있으면 지금처럼 주인 차례다", () => {
  const h7 = HEAD.slice(0, 7);
  const ask = new RegExp(`head ${h7} 에서 시험 전체 출력을 captures/010-test-${h7}\\.txt 로 남겨 붙여라`);
  // 파일이 결과에 없다
  let w = autoSetup(OPEN());
  w.result(resultBody(`시험: ${w.capture("010-test-q-0000000.txt")}`));
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
  assert.match(w.fake().runs.at(-1).argv.at(-1), ask);
  // 파일은 있지만 exit 1
  w = autoSetup(OPEN());
  w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`, "exit 1")}`));
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
  // 결과에 적은 파일이 디스크에 없다
  w = autoSetup(OPEN());
  w.result(resultBody(`시험: ${path.join(w.dir, "captures", `010-test-q-${h7}-gone.txt`)}`));
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
  // exit 0·exit=0·exit: 0 은 통과한다. 주인 차례로 온다. CI 초록·주의 없음이라 머지만 남은 카드(merge_ready)다.
  for (const last of ["exit 0", "exit=0", "exit: 0"]) {
    w = autoSetup(OPEN());
    w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`, last)}`));
    const out = w.tick();
    assert.equal(out.auto_bounced, undefined, last);
    assert.equal(w.fake().runs.length, 1, `${last}: 돌려보내지 않는다`);
    assert.equal(w.rec().gate.fails, 0);
    const b = w.brief();
    assert.deepEqual([b.top.length, (b.merge_ready_cards ?? []).map((c) => `${c.queue}/${c.id}`)], [0, ["a/010"]], last);
    assert.equal(fs.existsSync(path.join(w.env.Q_HOME, ".auto.jsonl")), false, "한 일이 없으면 자동 기록도 없다");
  }
  // PR: 줄이 없는 결과는 검사하지 않는다.
  w = autoSetup(OPEN());
  w.result("됐다\nPR 없음\n완료 조건:\n- [x] 된다 · 시험 통과");
  assert.equal(w.tick().auto_bounced, undefined);
});

test("자동 ②③ 같은 카드에서 두 번 연달아 걸리면 돌려보내지 않고 주인 차례다. q brief 까닭은 「검사 2번 실패: <항목>」이다", () => {
  const h7 = HEAD.slice(0, 7);
  const w = autoSetup(OPEN());
  w.result(resultBody("시험: 없음"));
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
  const back = w.fake().runs.at(-1);
  w.q(["done"], resultBody("시험: 또 없음"), { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(back.t);
  const out = w.tick();
  assert.equal(out.auto_bounced, undefined);
  assert.deepEqual(out.gate_failed, ["010"]);
  assert.equal(w.fake().runs.length, 2, "두 번째는 돌려보내지 않는다");
  const b = w.brief();
  assert.deepEqual(b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 4, `검사 2번 실패: PR #35 head ${h7} 시험 출력 없음`]]);
  assert.match(w.q(["brief"]), new RegExp(`\\[검사 2번 실패: PR #35 head ${h7} 시험 출력 없음\\] a/010`));
  assert.equal(w.tick().gate_failed, undefined, "같은 결과는 다시 세지 않는다");
});

// 080: 시험 출력 검사는 결과마다 한 번이다. 검사를 통과했거나 확인함이 붙은 뒤 생긴 충돌만 tick 마다 다시 본다.
test("자동 ②′ 검사를 통과한 뒤 PR 이 충돌하면 다음 tick 에 지금의 충돌 문구로 돌려보낸다. 같은 결과로는 다시 띄우지 않는다", () => {
  const h7 = HEAD.slice(0, 7);
  const w = autoSetup(OPEN());
  w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`)}`));
  w.tick();
  assert.equal(w.rec().gate.fails, 0, "검사를 통과했다");
  const n = w.fake().runs.length;
  // 그 뒤 다른 카드가 머지돼 이 PR 이 충돌한다. 지금까지는 러너가 보지 못했다.
  w.set(URL35, { mergeable: "CONFLICTING" });
  const out = w.tick();
  assert.deepEqual(out.auto_bounced, ["010"]);
  const back = w.fake().runs.at(-1);
  assert.equal(role(back), "talk");
  assert.match(back.argv.at(-1), /PR #35 이 기준 브랜치와 충돌한다\. 기준 브랜치를 merge 해서 풀어라\. rebase·force push 금지\. 새 head 시험 출력을 붙여라\./);
  assert.match(fs.readFileSync(w.fileOf(), "utf8"), /^# 일 010\n\n## 자동 · \d{4}-\d\d-\d\d \d\d:\d\d\n\n한 일: 돌려보냄: PR #35 충돌\n까닭: 검사를 통과한 뒤 PR 이 기준 브랜치와 충돌했다\n/);
  assert.equal(w.fake().runs.length, n + 1);
  // 일꾼이 대화로만 답하고 끝났다. 같은 결과로는 다시 돌려보내지 않는다.
  nowSession(w.dir, sid(back), "러너가 결과를 돌려보냈다.", { text: "충돌을 풀었다." });
  w.finish(back.t);
  const again = w.tick();
  assert.deepEqual([again.auto_bounced, again.talk_resumed], [undefined, undefined]);
  assert.equal(w.fake().runs.length, n + 1, "같은 결과는 다시 띄우지 않는다");
  assert.equal(w.rec().conflict.hash, w.rec().gate.hash, "이 결과로 충돌을 돌려보냈다고 남긴다");
});

test("자동 ②′ ②가 충돌로 돌려보낸 결과도 이 결과로 보냈다고 남긴다: 다음 tick 에 다시 세지 않고 주인 차례도 되지 않는다", () => {
  const h7 = HEAD.slice(0, 7);
  const w = autoSetup(OPEN({ mergeable: "CONFLICTING" }));
  w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`)}`));
  assert.deepEqual(w.tick().auto_bounced, ["010"], "② 가 충돌로 돌려보낸다");
  const back = w.fake().runs.at(-1);
  assert.equal(w.rec().gate.fails, 1);
  assert.equal(w.rec().conflict.hash, w.rec().gate.hash, "이 결과로 보냈다고 남긴다");
  // 일꾼이 대화로만 답하고 끝났다. 같은 결과는 다시 세지 않는다.
  nowSession(w.dir, sid(back), "러너가 결과를 돌려보냈다.", { text: "충돌을 풀었다." });
  w.finish(back.t);
  const n = w.fake().runs.length;
  const again = w.tick();
  assert.deepEqual([again.auto_bounced, again.gate_failed, again.talk_resumed], [undefined, undefined, undefined]);
  assert.equal(w.fake().runs.length, n, "새 일꾼을 띄우지 않는다");
  assert.equal(w.rec().gate.fails, 1, "한 번 보냈는데 주인 차례(fails 2)로 넘어가지 않는다");
  // 일꾼이 고쳐 낸 새 결과의 PR 도 충돌하면 그때가 두 번째다. 주인 차례가 되고 그대로 남는다.
  w.set(URL35, { mergeable: "CONFLICTING", headRefOid: "fed9876aaaa" });
  w.q(["done"], resultBody(`시험: ${w.capture("010-test-q-fed9876.txt")}`), { Q_QUEUE: "a", Q_ITEM: "010" });
  assert.deepEqual([w.tick().gate_failed, w.rec().gate.fails], [["010"], 2]);
  assert.equal(w.tick().gate_failed, undefined);
  assert.equal(w.rec().gate.fails, 2, "1로 되돌아가지 않는다");
  assert.deepEqual(w.brief().top.map((c) => [c.slot, c.reason]), [[4, "검사 2번 실패: PR #35 충돌"]]);
});

// 490: 충돌 되돌림은 통과를 끼어도 누적해 센다. 3번째 충돌은 돌려보내지 않고 주인 차례다. 주인이 답해 다시 띄우면 0 이다.
// 일꾼이 충돌을 풀고 새 head 로 결과를 다시 내 검사를 통과하는 한 바퀴.
function conflictCycle(w, head) {
  const back = w.fake().runs.at(-1);
  w.set(URL35, { mergeable: "MERGEABLE", headRefOid: head });
  w.q(["done"], resultBody(`시험: ${w.capture(`010-test-q-${head.slice(0, 7)}.txt`)}`), { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(back.t);
  const out = w.tick();
  assert.equal(out.auto_bounced, undefined, `${head}: 통과`);
  assert.equal(w.rec().gate.fails, 0, "검사를 통과하면 연달아 실패 횟수는 0 이다");
}
function conflictLimitSetup() {
  const URL40 = "https://github.com/example/sample-project/pull/40", URL41 = "https://github.com/example/sample-project/pull/41";
  const w = autoSetup({ ...OPEN({ baseRefName: "stem/x", files: [{ path: "a.json" }, { path: "b.mjs" }] }),
    [URL40]: { number: 40, url: URL40, state: "MERGED", baseRefName: "stem/x", files: [{ path: "a.json" }] },
    [URL41]: { number: 41, url: URL41, state: "MERGED", baseRefName: "stem/x", files: [{ path: "z.md" }] } });
  w.result(resultBody(`시험: ${w.capture(`010-test-q-${HEAD.slice(0, 7)}.txt`)}`));
  w.tick();
  assert.equal(w.rec().gate.fails, 0);
  return w;
}
test("자동 ②′ 통과와 충돌을 번갈아도 충돌 되돌림을 누적해 센다: 1·2번째는 돌려보내고 3번째는 돌려보내지 않는다 (dotagents/490)", () => {
  const w = conflictLimitSetup();
  for (const [i, head] of [[1, "fed1111aaaa"], [2, "fed2222aaaa"]]) {
    w.set(URL35, { mergeable: "CONFLICTING" });
    assert.deepEqual(w.tick().auto_bounced, ["010"], `${i}번째 충돌은 돌려보낸다`);
    assert.equal(w.rec().conflicts.n, i);
    conflictCycle(w, head);
    assert.equal(w.rec().conflicts.n, i, "검사를 통과해도 줄지 않는다");
  }
  const runs = w.fake().runs.length;
  w.set(URL35, { mergeable: "CONFLICTING" });
  const out = w.tick();
  assert.deepEqual([out.auto_bounced, out.gate_failed], [undefined, ["010"]], "3번째는 돌려보내지 않는다");
  assert.equal(w.fake().runs.length, runs, "일꾼을 띄우지 않는다");
  assert.equal(w.rec().conflicts.n, 3);
  const again = w.tick();
  assert.deepEqual([again.auto_bounced, again.gate_failed, w.fake().runs.length], [undefined, undefined, runs], "같은 결과는 다시 세지 않는다");
});

test("자동 ②′ 3번째 충돌 뒤 q brief --json 에서 주인 차례 자리 4, 까닭 「충돌 되돌림 3번」과 PR 번호·같은 파일을 고친 머지 PR 이다 (dotagents/490)", () => {
  const w = conflictLimitSetup();
  for (const head of ["fed1111aaaa", "fed2222aaaa"]) { w.set(URL35, { mergeable: "CONFLICTING" }); w.tick(); conflictCycle(w, head); }
  w.set(URL35, { mergeable: "CONFLICTING" });
  w.tick();
  const b = w.brief();
  assert.deepEqual(b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 4, "충돌 되돌림 3번: PR #35 · 같은 파일을 고친 머지 PR #40"]]);
  assert.equal(b.worker_turn, 0, "일꾼 차례가 아니다");
  assert.match(w.q(["brief"]), /\[충돌 되돌림 3번: PR #35 · 같은 파일을 고친 머지 PR #40\] a\/010/);
});

test("자동 ②′ 주인이 답해 다시 띄우면 충돌 되돌림 횟수가 0 이라 그 뒤 첫 충돌은 다시 돌려보낸다 (dotagents/490)", () => {
  const w = conflictLimitSetup();
  for (const head of ["fed1111aaaa", "fed2222aaaa"]) { w.set(URL35, { mergeable: "CONFLICTING" }); w.tick(); conflictCycle(w, head); }
  w.set(URL35, { mergeable: "CONFLICTING" });
  assert.deepEqual(w.tick().gate_failed, ["010"]);
  w.q(["answer", "a/010", "#40 쪽을 살려 merge 로 풀어라"]);
  assert.equal(w.rec().conflicts, undefined, "주인이 답해 다시 띄우면 0 이다");
  conflictCycle(w, "fed3333aaaa");
  w.set(URL35, { mergeable: "CONFLICTING" });
  assert.deepEqual(w.tick().auto_bounced, ["010"], "다시 띄운 뒤 첫 충돌은 돌려보낸다");
  assert.equal(w.rec().conflicts.n, 1);
});

test("자동 ②′ 확인함이 붙은 뒤 PR 이 충돌해도 돌려보낸다. 충돌이 없는 카드는 기록과 띄운 횟수가 그대로다", () => {
  const h7 = HEAD.slice(0, 7);
  const w = autoSetup(OPEN());
  w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`)}`));
  w.tick();
  // q check 가 확인함을 남긴 카드(검사는 이미 통과했다).
  const p = w.rec();
  fs.writeFileSync(path.join(w.env.Q_HOME, "a", ".run", "010.json"), JSON.stringify({ ...p, check: { verdict: "확인함", head: HEAD, hash: p.gate.hash, memo: "CI 초록" } }));
  const before = w.rec(), runs = w.fake().runs.length, logPath = path.join(w.env.Q_HOME, ".auto.jsonl"), log = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  // 충돌이 없으면 아무것도 하지 않는다.
  w.tick(); w.tick();
  assert.deepEqual([w.rec().gate, w.rec().conflict], [before.gate, undefined]);
  assert.equal(w.fake().runs.length, runs, "띄우지 않는다");
  assert.equal((fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : ""), log, "기록도 그대로다");
  const b = w.brief();
  assert.deepEqual([b.top.length, (b.merge_ready_cards ?? []).map((c) => `${c.queue}/${c.id}`)], [0, ["a/010"]], "충돌이 없으면 머지만 남은 카드 그대로다");
  // 확인함 뒤에 충돌하면 돌려보낸다.
  w.set(URL35, { mergeable: "CONFLICTING" });
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
  assert.equal(w.rec().check.verdict, "확인함", "확인함 기록은 지우지 않는다. 새 결과가 오면 다시 판정한다");
});

test("자동 ②′ 충돌한 배치 PR 카드는 돌려보낼 일꾼이 없다. q brief --json 까닭이 「충돌」이다", () => {
  const w = autoSetup(OPEN({ isDraft: false, mergeable: "CONFLICTING" }));
  fs.mkdirSync(path.join(w.env.Q_HOME, "a", "inbox"), { recursive: true });
  fs.writeFileSync(path.join(w.env.Q_HOME, "a", "inbox", "120-batch.md"), `# 배치 batch/x 를 main 에 넣는다\n리포: z/a\n배치 PR: batch/x\n\n## 결과 · 2026-12-09 11:00\n\n줄기 카드 한 장이 끝나 main 으로 가는 PR 을 열었다\n\nPR: ${URL35}\n\n완료 조건:\n- [x] a/010 하나 · 끝\n`);
  const out = w.tick();
  const launched = fs.existsSync(w.env.Q_FAKE_STATE) ? w.fake().runs.length : 0;
  assert.deepEqual([out.auto_bounced, launched], [undefined, 0], "돌려보낼 일꾼이 없어 띄우지 않는다");
  const b = w.brief();
  assert.deepEqual(b.top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/120", 4, "충돌"]]);
  assert.match(w.q(["brief"]), /1\. \[충돌\] a\/120/);
  assert.equal(w.items("a").find((i) => i.id === "120").ci.mergeable, "CONFLICTING", "관제판도 같은 기록을 본다");
});

test("자동 ②′ 충돌 확인은 gh 를 더 부르지 않는다: 카드마다 한 tick 의 PR 읽기는 한 번이다", () => {
  const h7 = HEAD.slice(0, 7);
  const w = autoSetup(OPEN());
  w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`)}`));
  w.tick();
  const views = () => w.g.read().views ?? [];
  let n = views().length;
  w.set(URL35, { mergeable: "CONFLICTING" });
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
  assert.equal(views().length - n, 1, "ciPoll 의 PR 읽기 한 번에 충돌 여부가 함께 온다");
  assert.match(views().at(-1), new RegExp(`^pr view ${URL35} --json .*mergeable`));
  // 러너가 PR 을 못 읽어도(Q_CI=0) 이미 읽어 둔 기록으로 충돌을 본다. gh 를 부르지 않는다.
  const w2 = autoSetup(OPEN());
  w2.result(resultBody(`시험: ${w2.capture(`010-test-q-${h7}.txt`)}`));
  w2.tick();
  const p = w2.rec();
  fs.writeFileSync(path.join(w2.env.Q_HOME, "a", ".run", "010.json"), JSON.stringify({ ...p, ci: { ...p.ci, mergeable: "CONFLICTING" } }));
  const v2 = () => (w2.g.read().views ?? []).length;
  n = v2();
  assert.deepEqual(JSON.parse(w2.q(["tick", "--json"], "", { Q_CI: "0" }))[0].auto_bounced, ["010"]);
  assert.equal(v2(), n, "기록으로 보므로 gh 를 부르지 않는다");
});

test("자동 ④ q 체크아웃이 main 이고 추적 파일 변경이 없으면 pull --ff-only 한다. 아니면 pull 하지 않고 q brief 에 경고 한 줄이다", () => {
  const w = autoSetup();
  const g = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const origin = path.join(w.dir, "origin.git"), mine = path.join(w.dir, "mine"), other = path.join(w.dir, "other");
  g(w.dir, "init", "-q", "--bare", origin);
  g(w.dir, "clone", "-q", origin, other);
  fs.writeFileSync(path.join(other, "a.txt"), "1\n");
  g(other, "add", "a.txt"); g(other, "commit", "-q", "-m", "one"); g(other, "push", "-q", "origin", "HEAD:main");
  g(w.dir, "clone", "-q", origin, mine);
  w.env.Q_PULL_ROOT = mine;
  const push = (n) => { fs.writeFileSync(path.join(other, "a.txt"), `${n}\n`); g(other, "commit", "-q", "-am", `c${n}`); g(other, "push", "-q", "origin", "HEAD:main"); };
  const head = (d, ref = "HEAD") => g(d, "rev-parse", ref);
  // 깨끗한 main: pull 한다
  push(2);
  w.q(["tick"]);
  assert.equal(head(mine), head(other), "체크아웃이 origin/main 과 같다");
  assert.deepEqual(w.brief().warnings, []);
  assert.match(w.brief().auto.map((a) => a.did).join("\n"), /^q 체크아웃 pull [0-9a-f]{7}→[0-9a-f]{7}$/);
  // 추적 파일이 바뀌었다: pull 하지 않고 경고
  push(3);
  fs.writeFileSync(path.join(mine, "a.txt"), "고침\n");
  const before = head(mine);
  w.q(["tick"]);
  assert.equal(head(mine), before);
  assert.equal(fs.readFileSync(path.join(mine, "a.txt"), "utf8"), "고침\n", "고친 파일은 그대로다");
  const warn = w.brief().warnings;
  assert.equal(warn.length, 1);
  assert.match(warn[0].text, /^경고: q 체크아웃 .* 가 origin\/main 보다 1커밋 뒤인데 pull 하지 않았다\. 추적 파일에 고친 것이 있다$/);
  assert.equal(w.q(["brief"]).split("\n").filter((l) => l.startsWith("경고:")).length, 1, "q brief 에 경고 한 줄");
  // main 이 아닌 브랜치: pull 하지 않고 경고
  g(mine, "checkout", "-q", "--", "a.txt");
  g(mine, "checkout", "-q", "-b", "work");
  w.q(["tick"]);
  assert.equal(head(mine), before);
  assert.match(w.brief().warnings[0].text, /브랜치가 main 이 아니라 work 다$/);
  // main 으로 돌아오면 다음 tick 에 pull 하고 경고가 사라진다
  g(mine, "checkout", "-q", "main");
  w.q(["tick"]);
  assert.equal(head(mine), head(other));
  assert.deepEqual(w.brief().warnings, []);
  // 새 커밋이 없으면 아무것도 하지 않는다
  const n = w.brief().auto.length;
  w.q(["tick"]);
  assert.equal(w.brief().auto.length, n);
});

test("자동 ⑤ PR 이 모두 MERGED 이고 q check 확인함의 head 가 머지된 head 면 끝으로 보내고 결정을 남긴다. 하나라도 아니면 그대로다", () => {
  const h7 = HEAD.slice(0, 7);
  const URL36 = "https://github.com/example/sample-project/pull/36";
  const setupCard = (extra = "", prs = OPEN()) => {
    const w = autoSetup(prs);
    w.result(resultBody(`시험: ${w.capture(`010-test-q-${h7}.txt`)}`, extra, "결정: 자동 후속은 러너가 한다"));
    w.tick();
    w.q(["check", "a/010", "확인함", "시험 출력 확인"]);
    return w;
  };
  // 머지 전: 그대로
  let w = setupCard();
  w.tick();
  assert.equal(w.items("a")[0].state, "inbox");
  // 머지됐고 같은 head: 끝으로
  w.set(URL35, { state: "MERGED" });
  const out = w.tick();
  assert.deepEqual(out.auto_done, ["010"]);
  const it = w.items("a")[0];
  assert.equal(it.state, "done");
  assert.match(fs.readFileSync(it.file, "utf8"), new RegExp(`^# 일 010\\n\\n## 자동 · .*\\n\\n한 일: 끝으로 보냄\\n까닭: PR #35 이 머지됐고 확인함 head ${h7} 와 같다`));
  assert.ok(out.auto_notes?.[0]?.includes("결정"), "q ok 처럼 결정을 남기거나 못 남긴 경고를 낸다");
  assert.deepEqual(w.brief().auto.map((a) => [a.id, a.did]), [["010", "끝으로 보냄"]]);
  // 확인함이 아니다
  w = setupCard();
  w.q(["check", "a/010", "미검증", "CI 없음"]);
  w.set(URL35, { state: "MERGED" });
  w.tick();
  assert.equal(w.items("a")[0].state, "inbox");
  // 머지된 head 가 확인한 head 와 다르다
  w = setupCard();
  w.set(URL35, { state: "MERGED", headRefOid: "9999999aaaa" });
  w.tick();
  assert.equal(w.items("a")[0].state, "inbox");
  // PR 둘 중 하나만 머지됐다
  w = setupCard(`PR: ${URL36}`, { ...OPEN(), [URL36]: { number: 36, url: URL36, state: "OPEN", headRefOid: HEAD, mergeable: "MERGEABLE" } });
  w.set(URL35, { state: "MERGED" });
  w.tick();
  assert.equal(w.items("a")[0].state, "inbox");
  w.set(URL36, { state: "MERGED" });
  assert.deepEqual(w.tick().auto_done, ["010"], "모두 머지되면 끝으로");
  // PR 이 없는 결과 카드는 끝내지 않는다
  w = autoSetup();
  w.result("됐다\n완료 조건:\n- [x] 된다 · 시험 통과");
  w.tick();
  w.q(["check", "a/010", "확인함", "PR 없음"]);
  w.tick();
  assert.equal(w.items("a")[0].state, "inbox");
});

test("자동 일마다 카드에 「## 자동」 블록이 남고 q brief --json auto 에 24시간 안 목록, q brief·q watch 에 「자동으로 한 일 N」이 나온다", () => {
  const w = autoSetup(OPEN({ mergeable: "CONFLICTING" }));
  w.result(resultBody());
  w.tick();
  assert.equal(topBlock(w.fileOf()), "자동");
  const b = w.brief();
  assert.deepEqual(b.auto.map((a) => [a.machine, a.queue, a.id, a.title, a.did, a.because]),
    [[SELF, "a", "010", "일 010", "돌려보냄: PR #35 충돌", "결과 검사에 걸렸다"]]);
  assert.ok(Date.now() - b.auto[0].at < 60000);
  assert.match(w.q(["brief"]), new RegExp(`^자동으로 한 일 1개 · 24시간 안 · 최신이 위 · 막지 않았다\n- \\d\\d:\\d\\d ${SELF} · a/010 일 010 · 돌려보냄: PR #35 충돌 · 결과 검사에 걸렸다 · 지금 나에게$`, "m"));
  assert.match(w.q(["watch", "--once", "--no-color"]), /^자동으로 한 일 1 · 24시간 안/m);
  // 24시간이 지난 기록은 목록에서 빠진다.
  const log = path.join(w.env.Q_HOME, ".auto.jsonl");
  const old = JSON.parse(fs.readFileSync(log, "utf8").trim());
  fs.writeFileSync(log, JSON.stringify({ ...old, at: Date.now() - 25 * H }) + "\n");
  assert.deepEqual(w.brief().auto, []);
  assert.match(w.q(["brief"]), /^자동으로 한 일 0개$/m);
});

test("Q_AUTO=0 이면 자동 일이 하나도 없다: 잇기·돌려보내기·끝내기·pull·자동 블록·자동 기록 모두 없다", () => {
  const off = (w) => { w.env.Q_AUTO = "0"; return w; };
  // ① 할 일 일꾼: 지금처럼 「계속한다」만 보낸다
  let w = off(autoSetup());
  w.q(["add", "--queue", "a"], spec("멈추는 일"));
  w.tick(); w.finish(w.fake().runs[0].t); w.tick();
  assert.match(w.fake().runs[1].argv.at(-1), /^계속한다\. 큐 a · 번호 010/);
  assert.doesNotMatch(fs.readFileSync(w.fileOf(), "utf8"), /## 자동/);
  // ① 답하던 실행: 잇지 않는다
  w = off(autoSetup());
  const { first, talk } = talking(w);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.finish(talk.t);
  w.tick();
  assert.equal(w.fake().runs.length, 2);
  // ② 충돌 PR: 돌려보내지 않고 검토가 뜬다
  w = off(autoSetup(OPEN({ mergeable: "CONFLICTING" })));
  w.env.Q_REVIEW = "1";
  w.result(resultBody());
  const out = w.tick();
  assert.equal(out.auto_bounced, undefined);
  assert.deepEqual(out.reviewing, ["010"]);
  assert.equal(w.rec().gate, undefined);
  // ⑤ 머지됐고 확인함: 끝으로 보내지 않는다
  w = off(autoSetup(OPEN({ state: "MERGED" })));
  w.result(resultBody());
  w.q(["check", "a/010", "확인함", "확인"]);
  w.tick();
  assert.equal(w.items("a")[0].state, "inbox");
  // ④ pull: 체크아웃을 보지 않는다
  w.env.Q_PULL_ROOT = path.join(w.dir, "no-checkout");
  w.tick();
  assert.equal(fs.existsSync(path.join(w.env.Q_HOME, ".pull.json")), false);
  assert.equal(fs.existsSync(path.join(w.env.Q_HOME, ".auto.jsonl")), false);
  assert.deepEqual([w.brief().auto, w.brief().warnings], [[], []]);
});

// ---------- 관제판 자동 줄 ----------
// 러너가 24시간 안에 묻지 않고 한 일은 목록 맨 아래 「⟳ 자동으로 한 일 N」 줄이다. 범례에는 없다.
// 장면: ORDER_SCENE 에 두 기기의 자동 기록을 더한다. 시각은 T0 에서 몇 분 전인지다.
//   m1: 050 끝으로 보냄(1) · pull bbb→ccc(5) · pull aaa→bbb(10) · 030 이어 띄움(20) · pull 999→aaa(30) · pull 888→999(40) · 25시간 전 기록
//   m2: 070 이어 띄움(15) · pull m2a→m2b(35)
// 묶음: m1 의 5·10분 pull 은 연달아라 한 줄이다. 30·40분 pull 은 사이에 m2 pull(35)이 끼어 묶지 않는다.
const AUTO_AGO = (min) => T0 - min * 60e3;
const autoPull = (min, from, to) => ({ at: AUTO_AGO(min), queue: null, id: null, title: null, did: `q 체크아웃 pull ${from}→${to}`, because: "origin/main 이 1커밋 앞섰다" });
function autoScene() {
  const sc = structuredClone(ORDER_SCENE);
  const [m1, m2] = sc.read.map((r) => r.snap);
  m1.auto = [
    { at: AUTO_AGO(1), queue: "a", id: "050", title: "방금 끝난 일", did: "끝으로 보냄", because: "PR #9 이 머지됐고 확인함 head abc1234 와 같다" },
    autoPull(5, "bbb", "ccc"), autoPull(10, "aaa", "bbb"),
    { at: AUTO_AGO(20), queue: "a", id: "030", title: "멈춘 일", did: "같은 대화로 이어 띄움", because: "직전 실행이 결과 없이 끝났다: 화면" },
    autoPull(30, "999", "aaa"), autoPull(40, "888", "999"),
    { at: T0 - 25 * 3600e3, queue: "a", id: "020", title: "하는 일", did: "끝으로 보냄", because: "-" },
  ];
  m2.auto = [{ at: AUTO_AGO(15), queue: "b", id: "070", title: "먼 기기에서 하는 일", did: "같은 대화로 이어 띄움", because: "직전 실행이 결과 없이 끝났다: ls" }, autoPull(35, "m2a", "m2b")];
  return sc;
}
const AUTO_ROWS = [["m1", "a/050", "끝으로 보냄"], ["m1", null, "q 체크아웃 pull aaa→ccc · 2번"], ["m2", "b/070", "같은 대화로 이어 띄움"], ["m1", "a/030", "같은 대화로 이어 띄움"],
  ["m1", null, "q 체크아웃 pull 999→aaa"], ["m2", null, "q 체크아웃 pull m2a→m2b"], ["m1", null, "q 체크아웃 pull 888→999"]];
// 목록 칸의 맨 아래 줄과 오른쪽 판.
// 목록의 자동 줄(입력 자리 위 목록 맨 아래 줄)과 그 색 코드 줄.
const autoAt = (S) => S.plain.findIndex((l) => /⟳ 자동으로 한 일/.test(l));
const lastLeft = (S) => S.plain[autoAt(S)];
const autoRaw = (S) => S.screen[autoAt(S)];
// 모달 안 줄. 모달이 없으면 빈 목록이다.
const rightLines = (S) => (modalOf(S) ?? []).map((l) => l.trimEnd());

test("관제판 자동 줄: 자동 기록이 있으면 목록 맨 아래가 「⟳ 자동으로 한 일 N · 24시간」이고 맨 윗줄 범례에 「자동 N」이 없다. 0개면 줄이 없다. j/k·G 로 고르고 d 와 상관없이 맨 아래다", async () => {
  const sc = autoScene();
  const L = await boardOf(sc);
  assert.equal(L.b.d.model.auto, 8, "N 은 24시간 안 기록 수다. 묶은 pull 도 하나씩 센다");
  assert.equal(strip(leftOf(L.screen[1])).trimEnd(), " ● 오류 2  ● 내 차례 2  ● 일꾼 2  ● 끝 2", "범례에 자동 수가 없다");
  assert.ok(!L.plain.slice(0, 2).some((l) => /자동/.test(l)));
  assert.match(lastLeft(L), /^ ⟳ 자동으로 한 일 8 +24시간 $/);
  assert.equal(cols(lastLeft(L)), listWidthOf(L));
  assert.match(L.plain[autoAt(L) + 1], /^─/, "자동 줄 바로 아래가 입력 자리 구분선이다");
  assert.match(autoRaw(L), /\x1b\[36m⟳\x1b\[0m 자동으로 한 일 8 +\x1b\[90m24시간\x1b\[0m/);
  // 고르기 전에는 모달이 없다. 카드 줄 수와 범례 수는 그대로다.
  assert.notEqual(L.b.cur().key, "auto");
  assert.ok(!rightLines(L).some((l) => /자동으로 한 일/.test(l)));
  assert.deepEqual(L.counts, [2, 2, 0, 2, 1, 2]);
  assert.deepEqual(listOf(L).map((x) => x.name), ORDER_ROWS.filter(([g]) => g !== "끝").map(([, n]) => n));
  // G·j 로 고른다. 고른 줄은 바탕과 굵은 글이다. k 는 위 카드 줄로 간다.
  const G = await boardOf(sc, { keys: ["G"] });
  assert.equal(G.b.cur().key, "auto");
  assert.match(autoRaw(G), /^\x1b\[48;5;254m /);
  assert.match(autoRaw(G), /\x1b\[1m자동으로 한 일 8\x1b\[0m/);
  const J = await boardOf(sc, { pick: "m2|b|070", keys: ["j"] });
  assert.equal(J.b.cur().key, "auto");
  assert.equal((await boardOf(sc, { keys: ["G", "k"] })).b.cur().key, "m2|b|070");
  // d: 끝 카드 줄이 보여도 자동 줄은 맨 아래다. 고른 채로 d 를 눌러도 자동 줄에 머문다.
  for (const S of [await boardOf(sc, { keys: ["d"] }), await boardOf(sc, { done: true, keys: ["G"] }), await boardOf(sc, { keys: ["G", "d"] })]) {
    assert.match(lastLeft(S), /^ ⟳ 자동으로 한 일 8 +24시간 $/);
    assert.ok(listOf(S).some((x) => x.name === "방금 끝난 일"));
  }
  assert.equal((await boardOf(sc, { keys: ["G", "d"] })).b.cur().key, "auto");
  assert.equal((await boardOf(sc, { keys: ["G", "d", "d"] })).b.cur().key, "auto");
  // --no-color: 고른 자동 줄 앞은 「›」다. 색 코드가 없다.
  const N = await boardOf(sc, { color: false, keys: ["G"] });
  assert.match(lastLeft(N), /^›⟳ 자동으로 한 일 8 +24시간 $/);
  assert.ok(N.screen.every((l) => !/\x1b\[/.test(l)));
  assert.equal(leftOf(N.plain[1]).trimEnd(), " 오류 2 · 내 차례 2 · 일꾼 2 · 끝 2");
  // 60칸: 목록 맨 아래가 자동 줄이고 모든 줄이 60칸 안이다. Enter 면 자동 목록이 칸 가득 뜬다.
  for (const color of [true, false]) {
    const S = await boardOf(sc, { W: 60, color, keys: ["G"] });
    const at = S.plain.findIndex((l) => /⟳ 자동으로 한 일 8/.test(l));
    assert.ok(at > 0 && /^[─ ]/.test(S.plain[at + 1]) && /^❯/.test(S.plain[at + 2]), S.plain.join("\n"));
    assert.match(S.plain.at(-1), /Enter 열기/);
    const Z = await boardOf(sc, { W: 60, color, keys: ["G", "enter"] });
    assert.match(Z.plain[1], /^자동으로 한 일 8/);
    for (const l of [...S.screen, ...Z.screen]) assert.ok(cols(l) <= 60, `${cols(l)}칸: ${strip(l)}`);
  }
  // 자동 기록이 없거나 모두 24시간 밖이면 줄이 없다. 처음 판은 자동 기록 없는 판과 같다.
  const none = autoScene();
  for (const r of none.read) r.snap.auto = r.snap.auto.filter((a) => a.at < T0 - 24 * 3600e3);
  const O = await boardOf(none);
  assert.ok(!O.plain.some((l) => /자동/.test(l)));
  assert.ok(!O.b.list().rows.some((r) => r.auto));
  assert.deepEqual(O.screen, (await boardOf(ORDER_SCENE)).screen);
  // 카드가 하나도 없어도 자동 줄이 있다. 다시 읽을 때(rebuild) 주인이 고른 적이 없으면 고른 줄이 없다(오른쪽 「고른 카드 없음」). j 면 자동 줄이다.
  // boardOf 는 줄마다 select 로 머리를 모은 뒤 첫 줄을 고르므로, 고른 기억을 지우고 다시 읽어 관제판이 처음 뜬 때를 만든다.
  const only = autoScene();
  only.agents = [];
  for (const r of only.read) for (const q of r.snap.queues) q.items = [];
  const E0 = await boardOf(only);
  E0.b.s.selKey = null;
  const realNow = Date.now;
  Date.now = () => T0;
  try { E0.b.rebuild(); E0.screen = E0.b.render(140, 46).rows; E0.plain = E0.screen.map(strip); } finally { Date.now = realNow; }
  const E = E0;
  assert.equal(E.b.cur(), null);
  assert.match(leftOf(E.plain[3]), /^ 카드 없음/);
  assert.match(lastLeft(E), /^ ⟳ 자동으로 한 일 8/);
  assert.equal(modalOf(E), null);
  assert.equal((await boardOf(only, { keys: ["j"] })).b.cur().key, "auto");
});
const listWidthOf = (S) => cols(leftOf(S.plain[2]));

test("관제판 자동 목록: 자동 줄에서 Enter 면 모달이 시각·기기·카드·한 일·까닭 목록이다. 최신이 위이고 j/k 로 고른 일에 「▸」가 붙는다. 같은 기기에서 연달아 나온 pull 만 한 줄로 묶는다", async () => {
  const sc = autoScene();
  // 아랫줄이 다 보이게 넓은 창(200칸)에 그린다.
  const G = await boardOf(sc, { W: 200, keys: ["G", "enter"] });
  // 두 기기 기록이 시각 순서로 섞인다. 묶은 pull 은 처음→끝과 횟수다. 사이에 다른 기록이 끼면 묶지 않는다.
  assert.deepEqual(G.b.d.model.auto_rows.map((a) => [a.machine, a.queue ? `${a.queue}/${a.id}` : null, a.did]), AUTO_ROWS);
  const pulled = G.b.d.model.auto_rows[1];
  assert.equal(pulled.at, AUTO_AGO(5), "묶은 줄의 시각은 마지막 pull 이다");
  assert.equal(pulled.n, 2);
  const R = rightLines(G);
  assert.equal(R[0], "자동으로 한 일 8 · 24시간 안 · 최신이 위 · 러너가 묻지 않고 했다");
  assert.equal(R[1], "막지 않는다. 훑어보고 이상하면 Enter 로 그 카드를 연다.");
  assert.match(R[3], /^ {2}시각 {3}기기 {2}카드 {16}한 일$/);
  const tops = R.filter((l) => /^[▸ ] \d\d:\d\d  /.test(l));
  assert.deepEqual(tops.map((l) => l.trim().replace(/ {2,}/g, " | ")), [
    `▸ ${hmOf(AUTO_AGO(1))} | m1 | 050 방금 끝난 일 | 끝으로 보냄`,
    `${hmOf(AUTO_AGO(5))} | m1 | q 체크아웃 | pull aaa→ccc · 2번`,
    `${hmOf(AUTO_AGO(15))} | m2 | 070 먼 기기에서… | 같은 대화로 이어 띄움`,
    `${hmOf(AUTO_AGO(20))} | m1 | 030 멈춘 일 | 같은 대화로 이어 띄움`,
    `${hmOf(AUTO_AGO(30))} | m1 | q 체크아웃 | pull 999→aaa`,
    `${hmOf(AUTO_AGO(35))} | m2 | q 체크아웃 | pull m2a→m2b`,
    `${hmOf(AUTO_AGO(40))} | m1 | q 체크아웃 | pull 888→999`,
  ]);
  // 아랫줄: 큐/번호 · 까닭 · 카드의 지금 상태. 고른 일은 「Enter 로 카드 열기」가 붙는다. 카드 없는 줄은 까닭뿐이다.
  const why = (i) => R[R.indexOf(tops[i]) + 1].trim();
  assert.equal(why(0), `a/050 · 까닭 PR #9 이 머지됐고 확인함 head abc1234 와 같다 · 지금 끝 · ${hmOf(T0 - 1800e3)} · Enter 로 카드 열기`);
  assert.equal(why(1), "까닭 origin/main 이 1커밋 앞섰다");
  assert.equal(why(2), "b/070 · 까닭 직전 실행이 결과 없이 끝났다: ls · 지금 할 일");
  assert.match(G.screen.find((l) => strip(l).includes("▸")), /\x1b\[1;36m▸\x1b\[0m/);
  // 구분선과 입력줄.
  assert.match(R.at(-2), /^─ 자동 · 고른 일 a\/050 ─+$/);
  assert.equal(R.at(-1), "❯ j/k 고르기 · Enter 050 열기 · Esc 돌아가기 · d 끝 보이기 · ? 키");
  // j: 다음 일. 카드 없는 일은 Enter 안내가 없다. 끝 일에서 j 도, 첫 일에서 k 도 그대로다.
  const J = rightLines(await boardOf(sc, { keys: ["G", "enter", "j"] }));
  assert.match(J.find((l) => l.startsWith("▸")), /q 체크아웃 +pull aaa→ccc · 2번$/);
  assert.match(J.at(-2), /^─ 자동 · 고른 일 q 체크아웃 · m1 ─+$/);
  assert.equal(J.at(-1), "❯ j/k 고르기 · Esc 돌아가기 · d 끝 보이기 · ? 키");
  const end = await boardOf(sc, { keys: ["G", "enter", ..."jjjjjjjjj"] });
  assert.equal(end.b.cur().key, "auto");
  assert.match(rightLines(end).find((l) => l.startsWith("▸")), /pull 888→999$/);
  const top = await boardOf(sc, { keys: ["G", "enter", "j", "k", "k"] });
  assert.equal(top.b.cur().key, "auto");
  assert.match(rightLines(top).find((l) => l.startsWith("▸")), /050 방금 끝난 일/);
  assert.equal((await boardOf(sc, { keys: ["G", "k"] })).b.cur().key, "m2|b|070", "목록에서 k 는 위 카드 줄이다");
  // 판이 작으면 고른 일이 보이게 자르고 구분선 오른쪽에 가려진 수를 쓴다.
  const S = await boardOf(sc, { H: 16, keys: ["G", "enter", ..."jjjjjj"] });
  const sr = rightLines(S);
  assert.match(sr.find((l) => l.startsWith("▸")) ?? "", /pull 888→999$/, sr.join("\n"));
  assert.match(sr.at(-2), / 위 \d개 ─$/);
  // --no-color 도 같은 글이다.
  const N = await boardOf(sc, { W: 200, color: false, keys: ["G", "enter"] });
  assert.deepEqual(rightLines(N), R);
});

test("관제판 자동 목록 Enter: 카드가 있는 일이면 그 카드를 크게 열고 e 로 펼치면 「## 자동」 블록이 한 일·까닭·보낸 말로 보인다. Esc 는 자동 목록의 같은 일로 돌아온다. 카드 없는 일은 열지 않는다", async () => {
  const sc = autoScene();
  const k050 = "m1|a|050";
  const chat = { items: [
    { at: T0 - 3 * 3600e3, kind: "result", text: "됐다" },
    { at: AUTO_AGO(1), kind: "event", text: "자동 · 끝으로 보냄", auto: { did: "끝으로 보냄", because: "PR #9 이 머지됐고 확인함 head abc1234 와 같다", said: null } },
  ], queued: [] };
  const O = await boardOf(sc, { keys: ["G", "enter", "enter", "e"], chats: { [k050]: chat } });
  assert.equal(O.b.cur().key, k050);
  assert.ok(O.b.s.zoom);
  const z = zoomed(O);
  assert.match(z[0], /^a\/050 방금 끝난 일/);
  const at = z.findIndex((l) => l.startsWith("⟳ 자동"));
  assert.equal(z[at], `⟳ 자동 · ${hmOf(AUTO_AGO(1))} · 러너가 묻지 않고 했다 · 관제판 자동 목록에서 왔다`);
  assert.deepEqual(z.slice(at + 1, at + 3), ["한 일   끝으로 보냄", "까닭    PR #9 이 머지됐고 확인함 head abc1234 와 같다"]);
  assert.ok(!z.some((l) => /^┄ 자동/.test(l)), "한 줄 사건으로 그리지 않는다");
  assert.match(z.at(-2), /^─ 자동 목록에서 열었다 · Esc 로 자동 목록에 돌아간다 ─+$/);
  assert.match(z.at(-1), /Esc 자동 목록 · d 끝 보이기 · \? 키$/);
  // Esc: 자동 목록 모달로 돌아온다. 고른 일은 그대로다.
  const B = await boardOf(sc, { keys: ["G", "enter", "enter", "esc"], chats: { [k050]: chat } });
  assert.equal(B.b.cur().key, "auto");
  assert.ok(B.b.s.zoom);
  assert.deepEqual(B.screen, (await boardOf(sc, { keys: ["G", "enter"] })).screen);
  // 목록에서 고른 같은 카드는 블록을 펼치지 않는다(지금처럼 흐린 한 줄).
  const P = await boardOf(sc, { done: true, pick: k050, keys: ["enter", "e"], chats: { [k050]: chat } });
  assert.ok(zoomed(P).some((l) => /^┄ 자동 · 끝으로 보냄/.test(l)));
  assert.ok(!zoomed(P).some((l) => l.startsWith("⟳ 자동")));
  // 카드 없는 일(pull): 열지 않고 알림 줄에 까닭을 쓴다.
  const U = await boardOf(sc, { keys: ["G", "enter", "j", "enter"] });
  assert.equal(U.b.cur().key, "auto");
  assert.equal(U.b.s.open, null);
  assert.ok(U.b.s.zoom, "자동 목록 모달에 머문다");
  assert.match(rightLines(U).at(-2), /^─ 카드 없는 일이다 · q 체크아웃 pull 은 카드가 없다 ─+$/);
  // 다른 기기 카드도 그 기기 카드로 연다.
  const M = await boardOf(sc, { keys: ["G", "enter", "j", "j", "enter"] });
  assert.deepEqual(M.b.cur().card, { machine: "m2", queue: "b", id: "070" });
});

test("관제판 자동 목록 (터미널): G 로 자동 줄을 고르고 Enter 로 카드를 열어 e 로 펼치면 「## 자동」 블록이 보이고 Esc 면 같은 일로 돌아온다. pull 줄의 Enter 는 카드를 열지 않는다", () => {
  const w = tuiSetup();
  const h = w.home();
  const at = new Date(Date.now() - 10 * 60e3), stampOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${d.toTimeString().slice(0, 5)}`;
  card(h, "a", "inbox", "020", { title: "다른 결과 카드" });
  const file = card(h, "a", "inbox", "010", { title: "돌려보낸 카드", top: "자동", at: stampOf(at),
    body: "한 일: 돌려보냄: PR #35 충돌\n까닭: 결과 검사에 걸렸다\n보낸 말: PR #35 이 기준 브랜치와 충돌한다. merge 로 푼다" });
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("\n\n리포:", `\n\n## 결과 · 2026-11-26 10:00\n\n${OK_BODY}\n\n리포:`));
  const rec = (min, o) => JSON.stringify({ at: Date.now() - min * 60e3, queue: null, id: null, title: null, because: "origin/main 이 1커밋 앞섰다", ...o });
  fs.writeFileSync(path.join(h, ".auto.jsonl"), [
    rec(10, { queue: "a", id: "010", title: "돌려보낸 카드", did: "돌려보냄: PR #35 충돌", because: "결과 검사에 걸렸다" }),
    rec(2, { did: "q 체크아웃 pull aaa1111→bbb2222" }),
  ].join("\n") + "\n");
  const before = fileHash(file);
  const r = w.pty([
    { wait: "자동으로 한 일 2" }, { snap: "start" },
    { keys: "G" }, { keys: "\r" }, { wait: "고른 일 q 체크아웃" }, { snap: "list" },
    { keys: "\r" }, { wait: "카드 없는 일이다" }, { snap: "pull" },
    { keys: "j" }, { wait: "고른 일 a/010" }, { snap: "pick" },
    { keys: "\r" }, { wait: "자동 목록에서 열었다" }, { keys: "e" }, { snap: "open" },
    { keys: "\x1b" }, { gone: "자동 목록에서 열었다" }, { snap: "back" },
  ], { cols: 150, rows: 30 });
  const s = r.snaps;
  assert.match(lastLeft(s.start), /^ ⟳ 자동으로 한 일 2 +24시간 $/);
  assert.doesNotMatch(leftOf(s.start.plain[1]), /자동/);
  const R = (x) => modalOf(x).map((l) => l.trimEnd());
  assert.match(R(s.list).find((l) => l.startsWith("▸")), /q 체크아웃 +pull aaa1111→bbb2222$/);
  // pull 줄 Enter: 카드를 열지 않는다. 자동 목록 그대로다.
  assert.ok(R(s.pull).some((l) => l.startsWith("자동으로 한 일 2")));
  assert.ok(!s.pull.plain.some((l) => /^a\/0[12]0 /.test(rightOf(l)) || /^a\/0[12]0 /.test(l)));
  // 카드 줄 Enter: 그 카드를 크게 연다. e 로 펼치면 블록이 한 일·까닭·보낸 말이다.
  const z = R(s.open);
  assert.match(z[0], /^a\/010 돌려보낸 카드/);
  const b = z.findIndex((l) => l.startsWith("⟳ 자동 · "));
  assert.ok(b > 0, z.join("\n"));
  assert.deepEqual(z.slice(b + 1, b + 4), ["한 일   돌려보냄: PR #35 충돌", "까닭    결과 검사에 걸렸다", "보낸 말 PR #35 이 기준 브랜치와 충돌한다. merge 로 푼다"]);
  assert.match(z.at(-2), /^─ 자동 목록에서 열었다 · Esc 로 자동 목록에 돌아간다 ─+$/);
  // Esc: 자동 목록, 고른 일은 010 그대로다.
  assert.match(R(s.back).find((l) => l.startsWith("▸")), /010 돌려보낸 카드 +돌려보냄: PR #35 충돌$/);
  assert.match(R(s.back).at(-2), /자동 · 고른 일 a\/010/);
  assert.match(R(s.back)[0], /^자동으로 한 일 2 /, "자동 목록 모달로 돌아온다");
  assert.equal(fileHash(file), before, "보기만 한다. 카드 파일을 바꾸지 않는다");
});

test("q brief 글 출력: 「자동으로 한 일 N개」 아래 한 일마다 한 줄(시각 · 기기 · 카드 · 한 일 · 까닭 · 지금 상태)이고 다섯 줄이 넘으면 「외 N개」다. 다른 기기 기록과 섞여 최신이 위다", () => {
  const { q, home, brief } = briefSetup([{ name: "far" }]);
  card(home(), "a", "done", "010", { title: "끝난 카드" });
  card(home("far"), "b", "todo", "020", { top: null, title: "먼 할 일" });
  const T = Date.now(), at = (min) => T - min * 60e3;
  const put = (h, rs) => fs.writeFileSync(path.join(h, ".auto.jsonl"), rs.map((x) => JSON.stringify({ queue: null, id: null, title: null, because: "origin/main 이 1커밋 앞섰다", ...x })).join("\n") + "\n");
  put(home(), [
    { at: at(50), did: "q 체크아웃 pull 111→222" },
    { at: at(40), did: "q 체크아웃 pull 222→333" },
    { at: at(30), queue: "a", id: "010", title: "끝난 카드", did: "끝으로 보냄", because: "PR #1 이 머지됐고 확인함 head abc 와 같다" },
    { at: at(10), did: "q 체크아웃 pull 333→444" },
    { at: at(5), did: "q 체크아웃 pull 444→555" },
  ]);
  put(home("far"), [
    { at: at(45), queue: "b", id: "020", title: "먼 할 일", did: "같은 대화로 이어 띄움", because: "직전 실행이 결과 없이 끝났다: 화면" },
    { at: at(20), did: "q 체크아웃 pull aaa→bbb" },
    { at: at(1), did: "q 체크아웃 pull bbb→ccc" },
    { at: T - 25 * 3600e3, did: "q 체크아웃 pull 000→111" },
  ]);
  const b = brief();
  assert.equal(b.auto.length, 8);
  assert.deepEqual(b.auto_rows.map((a) => [a.machine === SELF ? "self" : a.machine, a.did]), [
    ["far", "q 체크아웃 pull bbb→ccc"], ["self", "q 체크아웃 pull 333→555 · 2번"], ["far", "q 체크아웃 pull aaa→bbb"], ["self", "끝으로 보냄"],
    ["self", "q 체크아웃 pull 222→333"], ["far", "같은 대화로 이어 띄움"], ["self", "q 체크아웃 pull 111→222"]], "50·40분 pull 은 사이에 far 기록(45분)이 끼어 묶지 않는다");
  const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);
  // 자정을 넘긴 지 얼마 안 됐으면 50분 전 기록은 어제다. q brief 는 다른 날 기록에 「MM-DD 」를 붙인다.
  const day = (ms) => { const d = new Date(ms); return d.toDateString() === new Date(T).toDateString() ? "" : `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} `; };
  const hmOf = (ms) => `${day(ms)}${hm(ms)}`;
  const text = q(["brief"]);
  const from = text.split("\n").findIndex((l) => l.startsWith("자동으로 한 일"));
  assert.deepEqual(text.split("\n").slice(from, from + 7), [
    "자동으로 한 일 8개 · 24시간 안 · 최신이 위 · 막지 않았다",
    `- ${hmOf(at(1))} far · q 체크아웃 pull bbb→ccc · origin/main 이 1커밋 앞섰다`,
    `- ${hmOf(at(5))} ${SELF} · q 체크아웃 pull 333→555 · 2번 · origin/main 이 1커밋 앞섰다`,
    `- ${hmOf(at(20))} far · q 체크아웃 pull aaa→bbb · origin/main 이 1커밋 앞섰다`,
    `- ${hmOf(at(30))} ${SELF} · a/010 끝난 카드 · 끝으로 보냄 · PR #1 이 머지됐고 확인함 head abc 와 같다 · 지금 끝`,
    `- ${hmOf(at(40))} ${SELF} · q 체크아웃 pull 222→333 · origin/main 이 1커밋 앞섰다`,
    "  외 2개 · 모두 보려면 관제판 맨 아래 「⟳ 자동으로 한 일」 줄",
  ]);
  // 카드가 있는 줄의 지금 상태: 다른 기기 카드도 그 기기 카드로 본다.
  assert.equal(b.auto_rows[5].state, "todo");
  // 다섯 줄 이하면 「외」 줄이 없다.
  fs.rmSync(path.join(home("far"), ".auto.jsonl"));
  const few = q(["brief"]).split("\n");
  const k = few.findIndex((l) => l.startsWith("자동으로 한 일"));
  assert.equal(few[k], "자동으로 한 일 5개 · 24시간 안 · 최신이 위 · 막지 않았다");
  assert.deepEqual(few.slice(k + 1).filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(!few.some((l) => /^ {2}외 /.test(l)));
});

test("자동 ② GitHub 이 충돌 여부를 아직 계산 중(UNKNOWN)이면 검사를 미루고 다음 tick 에 다시 본다", () => {
  const w = autoSetup(OPEN({ mergeable: "UNKNOWN" }));
  w.result(resultBody());
  const out = w.tick();
  assert.equal(out.auto_bounced, undefined);
  assert.match(out.auto_error[0], /010: #35: 충돌 여부를 GitHub 이 아직 계산 중이다/);
  assert.equal(w.rec().gate, undefined, "검사 기록을 남기지 않는다");
  w.set(URL35, { mergeable: "CONFLICTING" });
  assert.deepEqual(w.tick().auto_bounced, ["010"]);
});

// ---------- 관제판 줄기 묶음 ----------
// 가상 시나리오 장면(testdata/lineage-scene.mjs)의 카드 값(630·640·220·250·260·270·280·240·230)이다. 창은 127칸 × 64줄이다.
// 대화는 그 6장의 q chat --json 꼴을 16:02:49 까지 지은 것이다(testdata/lineage-chats.json). 200 은 목록 밖 끝 카드라 대화가 없다.
const { LINEAGE_SCENE, MAC: LMAC } = await import("./testdata/lineage-scene.mjs");
const LINEAGE_CHATS = JSON.parse(fs.readFileSync(path.join(HERE, "testdata", "lineage-chats.json"), "utf8"));
const lkey = (id, q = "dotagents") => `${LMAC}|${q}|${id}`;
const LHEAD = `line|${LMAC}|dotagents|200·240`;
// 장면은 끝 카드 240·230 이 목록에 보이는 판이라 d 를 누른 상태(done)가 기본이다.
async function lineageBoard({ W = 127, H = 64, keys = [], color = true, scene = LINEAGE_SCENE, pick = LHEAD, done = true } = {}) {
  const chats = Object.fromEntries(Object.entries(LINEAGE_CHATS).map(([id, c]) => [lkey(id), c]));
  return boardOf(scene, { W, H, color, chats, keys, pick, done });
}
// 줄을 n 칸에서 가른다. 시안(왼쪽 목록 │ 오른쪽 판) 줄을 가를 때 쓴다.
const splitCols = (l, n) => { const ch = [...l]; let used = 0, i = 0; for (; i < ch.length && used < n; i++) used += cols(ch[i]); return [ch.slice(0, i).join(""), ch.slice(i).join("")]; };
// 목록 줄은 창 전체 폭이라 이름과 번호 사이 빈칸이 창 폭마다 다르다. 두 칸 넘는 빈칸은 두 칸으로 줄여 비교한다.
const squeeze = (l) => l.trimEnd().replace(/ {3,}/g, "  ");
// 판 줄: 모달이 떠 있으면 모달 안 줄(right), 아니면 목록 줄(left)이다.
const panes = (L) => { const m = modalOf(L); return m ? m.map((l) => ({ left: "", right: l.trimEnd() })) : L.plain.slice(1).map((l) => ({ left: squeeze(l), right: "" })); };
const lineageLeft = [
  " ● 오류 2  ● 내 차례 5  ● 일꾼 1  ● 끝 2", "",
  " ● backup-job-064  t21n", "",
  " ● backup-job-066  t21w", "",
  " ▾ myrepo · 2장 · 내 차례 2",
  " │ ● 레시피 상세에 조리…  630",
  " │ ● 재료 대체 표가 영어…  640", "",
  " ▾ dotagents · 7장 · 내 차례 3",
  " │ ▾ 지운 카드의 첨부 파… · 6장 · 정할 것 3",
  " │ │ ● 지운 카드의 첨부 파…  220",
  " │ │ ●  └ 휴지통 목록이 지운…  250  220 기다림",
  " │ │ ● 카드를 지우면 휴지…  240",
  " │ │ ● 휴지통 비우기도 확…  260",
  " │ │ ● 휴지통에서 되살린…  270",
  " │ │ ● 되살린 카드 대화도 복구  280",
  " │ ● 관제판 목록이 큐마…  230",
];

test("관제판 줄기 목록: 선행·찾은 곳으로 이어진 카드가 큐 묶음 안의 「│ ▾ <맨 위 카드 짧은 이름> · 6장 · 정할 것 3」 작은 묶음이다. 가장 작은 번호 자리이고 안쪽도 번호순이다. Space 로 접고 편다", async () => {
  const { listRows, lineagesOf } = await import("./tui.mjs");
  const L = await lineageBoard({ pick: null });
  const P = panes(L);
  // 맨 윗줄 범례 다음 「위·아래」 자리 빈 줄, 그다음이 목록이다. 큐 묶음 안은 띄우지 않고 큐 묶음 끝 뒤는 띄운다.
  assert.deepEqual(P.slice(0, lineageLeft.length).map((x) => x.left), lineageLeft, P.map((x) => x.left).join("\n"));
  // 줄 key 와 무리(큐 머리줄은 뺀 줄): 에이전트, myrepo 630·640, dotagents 의 줄기 묶음(220 · └250 · 240 · 260 · 270 · 280), 230.
  // 250 은 선행 220 을 기다려 220 바로 아래 「└」다(번호순보다 앞선다).
  const want = [["agent|t21n", 0], ["agent|t21w", 0], [lkey("630", "myrepo"), 1], [lkey("640", "myrepo"), 1], [LHEAD, "head"],
    [lkey("220"), 1], [lkey("250"), 4], [lkey("240"), 5], [lkey("260"), 1], [lkey("270"), 1], [lkey("280"), 3], [lkey("230"), 5]];
  assert.deepEqual(L.rows.map((r) => [r.key, r.head ? "head" : r.group]), want);
  assert.deepEqual(L.rows.filter((r) => r.inner && r.line).map((r) => [r.card.id, r.depth]), [["220", 0], ["250", 1], ["240", 0], ["260", 0], ["270", 0], ["280", 0]]);
  assert.deepEqual(L.b.list().rows.filter((r) => r.qhead).map((r) => r.key), [`queue|${LMAC}|myrepo`, `queue|${LMAC}|dotagents`]);
  const base = listRows(L.b.d.model, L.b.d.items, { full: L.b.d.full, fmt: L.b.ctx.fmt }).map((r) => r.key);
  // 줄기 밖 카드는 제 큐 묶음의 번호 자리다: myrepo 일꾼 650 은 630·640 뒤다.
  const mid = structuredClone(LINEAGE_SCENE);
  mid.read[0].snap.queues[1].items.push({ ...mid.read[0].snap.queues[1].items[0], state: "todo", id: "650", title: "줄기 밖 하는 일", kind: null, top: null, pr: null, check: null,
    result_hash: null, evidence: null, live: true, running: true, since: Date.parse(mid.at) - 600e3, now: { at: Date.parse(mid.at) - 60e3, text: "ls" }, from: [], prereq: [] });
  const M = await lineageBoard({ scene: mid, pick: null });
  assert.deepEqual(M.rows.map((r) => r.key).slice(2, 6), [lkey("630", "myrepo"), lkey("640", "myrepo"), lkey("650", "myrepo"), LHEAD]);
  // 줄기: 이름은 더 위가 없는 카드(목록 밖 끝 카드 200, 끝 카드 240), 묶음은 목록 카드 6장, 640 ← 610 은 목록 카드가 1장이라 묶지 않는다.
  const lines = lineagesOf(listRows(L.b.d.model, L.b.d.items, { full: L.b.d.full, fmt: L.b.ctx.fmt }));
  assert.deepEqual(lines.map((x) => [x.name, x.members.map((m) => m.card.id), x.ends]), [["200·240", ["220", "260", "270", "280", "250", "240"], ["200"]]]);
  // 점 색: 묶음 안 줄도 목록과 같다. 머리줄은 굵은 토픽(토픽 줄이 없어 맨 위 카드 220 의 짧은 이름), 흐린 「· 6장」, 노란 「정할 것 3」이다.
  const raw = (id) => L.screen.find((l) => strip(l).includes(` ${id} `) && strip(l).includes("│ │ ●"));
  for (const [id, c] of [["220", 33], ["260", 33], ["270", 33], ["280", 32], ["250", 90], ["240", 90]]) assert.match(raw(id), new RegExp(`\\x1b\\[90m│ │ \\x1b\\[0m\\x1b\\[${c}m●`), `${id} 점 색`);
  const head = L.screen.find((l) => strip(l).includes("│ ▾ "));
  assert.match(head, /\x1b\[90m│ \x1b\[0m\x1b\[1m▾ 지운 카드의 첨부 파…\x1b\[0m\x1b\[90m · 6장\x1b\[0m\x1b\[90m · \x1b\[0m\x1b\[33m정할 것 3\x1b\[0m/);
  // 줄 폭은 목록 칸과 같다.
  for (const l of L.screen) assert.ok(cols(l) <= 127, `${cols(l)}칸: ${strip(l)}`);
  // 머리줄에서 Space: 머리줄만 남고 「▸」다. 다시 누르면 편다. 범례 수는 접어도 그대로다.
  const F = await lineageBoard({ keys: [" "] });
  const FP = panes(F).map((x) => x.left);
  assert.deepEqual(FP.slice(10, 14), [" ▾ dotagents · 7장 · 내 차례 3", " │ ▸ 지운 카드의 첨부 파… · 6장 · 정할 것 3", " │ ● 관제판 목록이 큐마…  230", ""], FP.join("\n"));
  assert.equal(FP[0], lineageLeft[0]);
  assert.deepEqual(F.b.list().rows.filter((r) => !r.qhead).map((r) => r.key), want.map(([k]) => k).filter((k) => ![220, 260, 270, 280, 250, 240].some((n) => k === lkey(String(n)))));
  assert.equal(F.b.cur().key, LHEAD, "접어도 머리줄을 고른 채다");
  assert.match(rightOf(F.plain.at(-1)), /Space 펴기/);
  const U = await lineageBoard({ keys: [" ", " "] });
  assert.deepEqual(panes(U).map((x) => x.left).slice(10, 18), lineageLeft.slice(10, 18));
  // 선행·찾은 곳 값이 없는(옛 q) 기기면 줄기로 묶지 않는다. 큐 묶음은 그대로다.
  const old = structuredClone(LINEAGE_SCENE);
  for (const q of old.read[0].snap.queues) for (const it of q.items) { delete it.prereq; delete it.from; }
  const O = await lineageBoard({ scene: old, pick: null });
  assert.ok(!O.rows.some((r) => r.head || r.line));
  assert.deepEqual([...O.rows.map((r) => r.key)].sort(), [...base].sort());
  assert.doesNotMatch(O.plain.join("\n"), /줄기|정할 것/);
});

// 줄기 머리줄을 고른 오른쪽 판 줄(색을 뗀 글). 위에서부터 머리 3줄, 그림, 정할 것, 기다리는 것, 줄기 대화 구분선, 대화, 입력 구분선, 입력줄이다.
const LINEAGE_TOP = [
  "지운 카드의 첨부 파… · dotagents 카드 6장 · 줄기 200·240 · 선행·찾은 곳 줄로 이었다",
  "할 일: 정할 것 3",
  "내 차례 3 · 일꾼 1 · 기다림 1 · 끝 1 · PR #31",
  "",
  "● 200 끝",
  "└── ● 220 PR",
  "    ┕━━ ● 250 기다림",
  "        └── ● 280 일꾼  ← 260",
  "● 240 끝",
  "┕━━ ● 260 나에게",
  "    └── ● 270 결과",
  "━ 선행 · 끝나야 시작한다   ─ 찾은 곳 · 이 카드에서 나온 제안",
  "",
  "정할 것 3",
  "▸1  200 → 220  c로 chief에 판정 맡기기",
  "    PR · PR #31",
  " 2  240 → 260  Enter로 일꾼 말 읽기",
  "    나에게",
  " 3  260 → 270  c로 chief에 판정 맡기기",
  "    결과",
  "",
  "기다리는 것  ● 280 내 답을 일꾼이 읽는 중  ● 250 선행 220 기다림",
  "",
];
const CHAT_HEAD = /^(\d\d:\d\d) (\d{3}) (나|일꾼|질문|결과|봇|기록) +\S/;

test("관제판 줄기 판: 머리줄을 Enter 로 열면 모달이 머리 3줄·줄기 그림·정할 것·기다리는 것·줄기 대화·입력줄이다. 127×64 와 100×40 에서 같은 차례다", async () => {
  const { fit } = await import("./tui.mjs");
  for (const [W, H] of [[127, 64], [100, 40]]) {
    const L = await lineageBoard({ W, H, keys: ["enter"] });
    const R = panes(L).map((x) => x.right);
    for (const l of L.screen) assert.ok(cols(l) <= W, `${W}×${H} ${cols(l)}칸: ${strip(l)}`);
    assert.equal(L.screen.length, H);
    // 줄기 대화 구분선까지는 창 크기와 상관없이 같다. 줄은 모달 안 폭에서 잘린다.
    const rw = cols(modalOf(L)[0]);
    assert.deepEqual(R.slice(0, LINEAGE_TOP.length), LINEAGE_TOP.map((l) => strip(fit(l, rw)).trimEnd()), `${W}×${H}\n${R.join("\n")}`);
    const ruleAt = LINEAGE_TOP.length;
    assert.match(R[ruleAt], /^── 줄기 대화 · 7장의 말을 시각 순서로 · 200·220 펼침 ─+$/);
    // 맨 아래: 받는 카드가 보이는 구분선과 입력줄.
    assert.match(R.at(-2), /^─ 받는 카드 220 ─+( 위 \d+줄 ─)?$/);
    assert.equal(R.at(-1), "❯ j/k 고르기 · a 220 에 말하기 · Space 접기 · Esc 돌아가기 · d 끝 숨기기 · ? 키");
    // 줄기 대화: 「HH:MM 번호 누구」 머리 줄과 펼친 말의 이어진 줄뿐이다. 시각 순서이고 실행 줄(일꾼 시작·도구)은 없다.
    const chat = R.slice(ruleAt + 1, -2);
    assert.ok(chat.length >= (H === 64 ? 30 : 8), chat.join("\n"));
    let last = "00:00";
    const hw = cols("16:00 220 결과 ");
    for (const l of chat) {
      const m = l.match(CHAT_HEAD);
      if (!m) { assert.match(l, new RegExp(`^ {${hw}}\\S|^\\(200 대화를 읽지 못했다`), `머리 줄이나 펼친 말의 이어진 줄이다: ${l}`); continue; }
      assert.ok(m[1] >= last, `시각 순서: ${l}`);
      last = m[1];
      assert.ok(["200", "220", "240", "250", "260", "270", "280"].includes(m[2]), l);
    }
    assert.ok(!chat.some((l) => /일꾼 시작|도구 \d+번|답을 받아 일함/.test(l)), "실행 줄은 숨는다");
    // 펼침: 고른 정할 것(220)과 그 위(200)의 말은 3줄까지, 나머지는 흐린 한 줄이다.
    const i220 = chat.findIndex((l) => /^16:00 220 결과 /.test(l));
    assert.ok(i220 >= 0, chat.join("\n"));
    assert.match(chat[i220 + 1], new RegExp(`^ {${hw}}\\S`), "220 결과는 이어진 줄이 있다");
    const row220 = L.screen.find((l) => strip(l).includes("16:00 220 결과"));
    assert.match(row220, /\x1b\[90m16:00\x1b\[0m \x1b\[1m220\x1b\[0m \x1b\[32m결과/, "펼친 말 머리는 시각 흐림·번호 굵게·누구 색이다");
    const row240 = L.screen.find((l) => strip(l).includes("16:00 240 기록 머지함"));
    assert.ok(row240, "240 머지함 기록이 같은 대화에 있다");
    assert.match(row240, /\x1b\[90m16:00 240 기록 머지함/, "펼치지 않은 말은 흐린 한 줄이다");
  }
  // 그림 색: 점 색은 목록과 같고(220 노랑·280 초록·250 회색), 목록 밖 끝 카드는 통째로 흐리다. 선행은 굵은 선, 찾은 곳은 흐린 가는 선이다.
  const L = await lineageBoard({ keys: ["enter"] });
  const at = (s) => L.screen.find((l) => strip(l).includes(s));
  assert.match(at("● 200 끝"), /\x1b\[90m● 200 끝\x1b\[0m/);
  assert.match(at("└── ● 220 PR"), /\x1b\[90m└── \x1b\[0m\x1b\[33m●\x1b\[0m \x1b\[1m220\x1b\[0m \x1b\[36mPR\x1b\[0m/);
  assert.match(at("┕━━ ● 250 기다림"), /┕━━ \x1b\[90m●\x1b\[0m \x1b\[1m250\x1b\[0m \x1b\[90m기다림/);
  assert.doesNotMatch(at("┕━━ ● 250 기다림"), /\x1b\[90m┕/, "선행 선은 흐리지 않다");
  assert.match(at("● 280 일꾼"), /\x1b\[32m●\x1b\[0m \x1b\[1m280\x1b\[0m \x1b\[32m일꾼\x1b\[0m\x1b\[90m  ← 260\x1b\[0m/);
  assert.match(at("▸1  200 → 220"), /\x1b\[1;33m▸\x1b\[0m\x1b\[1m1\x1b\[0m  200 → 220  \x1b\[1mc로 chief에 판정 맡기기/);
  // 모달 안 j/k 는 정할 것을 고른다. 받는 카드·펼침이 따라간다. 끝 정할 것에서 더 내려가도 끝 정할 것이다.
  const J = await lineageBoard({ keys: ["enter", "j"] });
  const JR = panes(J).map((x) => x.right);
  assert.equal(JR[14], " 1  200 → 220  c로 chief에 판정 맡기기");
  assert.equal(JR[16], "▸2  240 → 260  Enter로 일꾼 말 읽기");
  assert.match(JR[LINEAGE_TOP.length], /· 240·260 펼침 /);
  assert.match(JR.at(-2), /^─ 받는 카드 260 ─/);
  assert.equal(JR.at(-1), "❯ j/k 고르기 · a 260 에 말하기 · Space 접기 · Esc 돌아가기 · d 끝 숨기기 · ? 키");
  const i260 = JR.findIndex((l) => /^15:55 260 일꾼 /.test(l));
  assert.match(JR[i260 + 1], /^ {15}\S/, "260 일꾼 말이 펼쳐진다");
  // 목록에서 j 는 정할 것이 아니라 목록 다음 줄(220)이다. 열면 지금과 같은 한 카드 머리다.
  const D = await lineageBoard({ keys: ["j", "enter"] });
  assert.equal(D.b.cur().key, lkey("220"), "목록 j 는 목록의 다음 줄이다");
  assert.ok(modalOf(D)[0].startsWith("dotagents/220 "), "묶음 안 카드 줄은 지금과 같은 한 카드 머리다");
  const K = await lineageBoard({ keys: ["enter", "j", "j", "j", "j"] });
  assert.equal(K.b.cur().key, LHEAD, "모달 안 j 는 목록 줄을 바꾸지 않는다");
  assert.match(panes(K).map((x) => x.right)[18], /^▸3  260 → 270/, "끝 정할 것에서 더 내려가도 끝 정할 것이다");
  // 받는 카드: 접두가 없으면 고른 정할 것, 「250:」이면 그 줄기 카드(그림의 끝 카드 200 도 줄기 카드다), 줄기 밖 번호는 bad. 「16:00 에」는 접두가 아니다.
  const to = (s) => { const r = L.b.lineTo(L.b.curLine(), s); return [r.card?.id ?? null, r.bad ?? null, r.text]; };
  assert.deepEqual(to("머지해 줘"), ["220", null, "머지해 줘"]);
  assert.deepEqual(to("250: 시작"), ["250", null, "시작"]);
  assert.deepEqual(to(" 260：시작"), ["260", null, "시작"]);
  assert.deepEqual(to("200: 다시 본다"), ["200", null, "다시 본다"]);
  assert.deepEqual(to("640: 다른 큐"), [null, "640", "640: 다른 큐"]);
  assert.deepEqual(to("16:00 에 머지됐다"), ["220", null, "16:00 에 머지됐다"]);
  // 색 없이(--no-color)도 같은 글이다.
  const N = await lineageBoard({ color: false, keys: ["enter"] });
  for (const l of N.screen) assert.doesNotMatch(l, /\x1b\[/);
  assert.deepEqual(panes(N).map((x) => x.right).slice(0, LINEAGE_TOP.length), LINEAGE_TOP);
});

test("관제판 줄기 a: 받는 카드 하나에만 q say 한 번이다. 말 앞 「030:」은 그 줄기 카드로 바꾸고 접두를 뗀다. 줄기 밖 번호는 보내지 않고 까닭을 쓴다", () => {
  const w = tuiSetup();
  const h = w.home();
  const f = {
    "010": card(h, "a", "inbox", "010", { title: "뿌리 결과", at: "2026-11-26 09:00" }),
    "020": card(h, "a", "inbox", "020", { title: "가지 결과", at: "2026-11-26 09:01", body: `${OK_BODY}\n\n찾은 곳: a/010` }),
    "030": card(h, "a", "inbox", "030", { title: "끝 가지 결과", at: "2026-11-26 09:02", body: `${OK_BODY}\n\n찾은 곳: a/020` }),
    "040": card(h, "a", "inbox", "040", { title: "줄기 밖 결과", at: "2026-11-26 09:03" }),
  };
  const hashes = () => Object.fromEntries(Object.entries(f).map(([id, p]) => [id, fileHash(p)]));
  const runs = () => w.calls().filter((c) => c.cmd === "run").length;
  const rule = (snap) => snap.plain.map((l) => l.trimEnd()).find((l) => /─ 받는 카드 /.test(l))?.replace(/^.*?─ 받는 카드/, "받는 카드").replace(/ ─+.*$/, "");
  // 1) 머리줄을 Enter 로 열고 j 로 정할 것 2(020)를 고르고 a → 쓰기 → Enter. 020 파일에만 답이 붙는다.
  let before = hashes();
  const one = w.pty([
    { wait: "▾ 뿌리 결과 · 3장 · 정할 것 3" }, { snap: "head" },
    { keys: "\r" }, { keys: "j" }, { snap: "j" },
    { keys: "a" }, { keys: "가지에 보낸 말" }, { snap: "writing" },
    { keys: "\r" }, { wait: "a/020 받음" }, { snap: "sent" },
  ], { cols: 160, rows: 50 });
  assert.equal(rule(one.snaps.head), "받는 카드 010");
  assert.equal(rule(one.snaps.j), "받는 카드 020");
  assert.equal(rule(one.snaps.writing), "받는 카드 020 · 앞에 「번호:」를 쓰면 그 카드로 · Enter 보내기 · Esc 그만");
  assert.match(inputOf(one.snaps.writing), /^❯ 가지에 보낸 말$/);
  assert.match(screen(one.snaps.sent), /주인 → 020 · \d\d:\d\d ✓ \S+ 받음/, "보낸 답은 받는 카드 번호와 함께 줄기 판에 보인다");
  assert.equal(answerOf(f["020"]), "가지에 보낸 말");
  let after = hashes();
  assert.notEqual(after["020"], before["020"]);
  for (const id of ["010", "030", "040"]) assert.equal(after[id], before[id], `${id} 파일은 그대로다`);
  assert.equal(runs(), 1, "q say 한 번이 같은 세션을 한 번 띄운다");
  // 2) 말 앞 「030:」: 고른 정할 것(010)이 아니라 030 에 보내고 접두는 뗀다. 쓰는 동안 구분선의 받는 카드가 030 이다.
  before = after;
  const two = w.pty([
    { wait: "▾ 뿌리 결과" }, { keys: "a" }, { keys: "030: 끝 가지에 보낸 말" }, { snap: "writing" },
    { keys: "\r" }, { wait: "a/030 받음" },
  ], { cols: 160, rows: 50 });
  assert.match(rule(two.snaps.writing), /^받는 카드 030 · /);
  assert.equal(answerOf(f["030"]), "끝 가지에 보낸 말");
  after = hashes();
  assert.notEqual(after["030"], before["030"]);
  for (const id of ["010", "020", "040"]) assert.equal(after[id], before[id], `${id} 파일은 그대로다`);
  assert.equal(runs(), 2);
  // 3) 줄기 밖 번호 「040:」: 보내지 않고 알림 줄에 까닭을 쓴다. 쓴 글은 입력줄에 남는다. 큐 파일은 하나도 바뀌지 않는다.
  const dir = dirHash(h);
  const three = w.pty([
    { wait: "▾ 뿌리 결과" }, { keys: "a" }, { keys: "040: 밖에 보낼 말" }, { snap: "writing" },
    { keys: "\r" }, { wait: "040 은 줄기 010 카드가 아니다 · 보내지 않았다" }, { snap: "refused" }, { keys: "\x1b" }, { snap: "esc" },
  ], { cols: 160, rows: 50 });
  assert.equal(rule(three.snaps.writing), "받는 카드 없음 · 040 은 줄기 밖 번호라 보내지 않는다");
  assert.match(inputOf(three.snaps.refused), /^❯ 040: 밖에 보낼 말$/);
  assert.match(rule(three.snaps.esc), /^받는 카드 010( · |$)/, "Esc 면 쓰기를 그만두고 받는 카드는 고른 정할 것으로 돌아온다");
  assert.equal(dirHash(h), dir, "줄기 밖 번호는 어느 카드 파일도 바꾸지 않는다");
  assert.equal(runs(), 2, "q say 를 부르지 않았다");
});

test("관제판 한글 자판: 한글 상태로 누른 키도 같은 자리의 영어 단축키로 먹고, 입력창에서는 한글 그대로 쓴다", async () => {
  const { Board, qwertyOf } = await import("./tui.mjs");
  assert.equal(qwertyOf("ㅇ"), "d");
  assert.equal(qwertyOf("ㅐ"), "o");
  assert.equal(qwertyOf("ㅒ"), "O");
  assert.equal(qwertyOf("ㅘ"), "hk");
  assert.equal(qwertyOf("각"), "rkr");
  assert.equal(qwertyOf("x"), null);
  const self = "m1", c = { machine: self, queue: "a", id: "010" };
  const b = new Board({ self, fmt: { hm: () => "10:00", when: () => "10:00", span: () => "1분", planLine: () => "" },
    localSnap: () => ({ queues: [{ name: "a", cap: 3, inbox: 1, items: [{ id: "010", state: "inbox", title: "편집 카드" }] }] }),
    brief: () => ({ at: new Date().toISOString(), cards: [], top: [] }),
    model: (_g, br) => br,
    chatLocal: () => ({ items: [], queued: [], purpose: null }),
  }, { color: false });
  b.readLocal();
  const before = Boolean(b.s.showDone);
  b.key({ name: "ㅇ", text: "ㅇ" });
  assert.equal(Boolean(b.s.showDone), !before, "ㅇ 은 d 다");
  b.key({ name: "?", text: "?" });
  assert.equal(b.s.mode, "help");
  b.key({ name: "ㅂ", text: "ㅂ" });
  assert.equal(b.s.mode, "view", "도움말에서 ㅂ 은 q 다");
  b.answer(c);
  b.key({ name: "ㅇ", text: "ㅇ" });
  b.key({ name: "각", text: "각" });
  assert.equal(b.s.input, "ㅇ각");
});

test("관제판 키 읽기·커서 편집·입력창 높이: Ctrl+방향키·Home/End·Ctrl+W/K·Shift+Enter·마우스를 읽고, 중간 편집과 긴 붙여넣기 높이 제한이 동작한다", async () => {
  const { parseKeys, Board, cols } = await import("./tui.mjs");
  assert.deepEqual(parseKeys("\x1b[1;5D\x1b[1;5C\x1b[H\x1b[F\x1b[5~\x1b[6~\x1b[13;2u\x1b\r").map((k) => k.name),
    ["ctrl+left", "ctrl+right", "home", "end", "pageup", "pagedown", "shift+enter", "alt+enter"]);
  assert.deepEqual(parseKeys("\x1b[<0;12;5M\x1b[<64;60;9M"), [
    { name: "mouse", btn: 0, col: 12, row: 5, press: true },
    { name: "mouse", btn: 64, col: 60, row: 9, press: true },
  ]);
  const self = "m1", c = { machine: self, queue: "a", id: "010" };
  const b = new Board({ self, fmt: { hm: () => "10:00", when: () => "10:00", span: () => "1분", planLine: () => "" },
    localSnap: () => ({ queues: [{ name: "a", cap: 3, inbox: 1, items: [{ id: "010", state: "inbox", title: "편집 카드" }] }] }),
    brief: () => ({ at: new Date().toISOString(), cards: [], top: [] }),
    model: (_g, br) => br,
    chatLocal: () => ({ items: [{ at: 1, kind: "say", text: "hi" }], queued: [], purpose: null }),
  }, { color: false });
  b.readLocal();
  b.answer(c);
  b.key({ name: "paste", text: "가나다 라마바" });
  b.key({ name: "home" });
  b.key({ name: "right" }); b.key({ name: "right" });
  b.key({ name: " ", text: " " });
  assert.equal(b.s.input, "가나 다 라마바");
  b.key({ name: "ctrl+e" });
  b.key({ name: "ctrl+w" });
  assert.equal(b.s.input, "가나 다 ");
  b.key({ name: "ctrl+a" }); b.key({ name: "right" }); b.key({ name: "right" });
  b.key({ name: "ctrl+k" });
  assert.equal(b.s.input, "가나");
  b.key({ name: "shift+enter" });
  b.key({ name: "x", text: "x" });
  assert.equal(b.s.input, "가나\nx");
  // 긴 붙여넣기 (20줄) 시 입력창이 화면의 35% 안으로 제한되어 대화 칸이 남는다.
  b.clearInput();
  b.key({ name: "paste", text: Array.from({ length: 20 }, (_, i) => `줄${i}`).join("\n") });
  const r = b.rightPane(60, 24);
  const ruleIdx = r.lines.findLastIndex((l) => l.startsWith("─"));
  assert.ok(ruleIdx >= 10, `입력창이 화면을 다 덮지 않는다: rule=${ruleIdx}\n${r.lines.join("\n")}`);
  assert.equal(r.lines.length, 24);
  for (const l of r.lines) assert.ok(cols(l) <= 60);
});

test("관제판 답하기 UX: 봇 추천 프리필, 다중 질문 Tab 이동, (끝) 선택 시 줄바꿈 없이 노랑 구분선과 q ok 실행", async () => {
  const { Board, strip } = await import("./tui.mjs");
  const self = "m1", c = { machine: self, queue: "a", id: "010" }, calls = [];
  const item = {
    id: "010", state: "inbox", kind: "question", title: "둘 질문",
    note: { picks: { "진행": "A" } },
    questions: [
      { label: "진행", prompt: "진행?", options: [{ key: "A", label: "한다", desc: "", rec: true, end: false }, { key: "B", label: "안 한다", desc: "", rec: false, end: true }] },
      { label: "범위", prompt: "범위?", options: [{ key: "A", label: "전부", desc: "", rec: false, end: false }, { key: "B", label: "일부", desc: "", rec: false, end: false }] },
    ],
  };
  const b = new Board({ self, fmt: { hm: () => "10:00", when: () => "10:00", span: () => "1분", planLine: () => "" },
    localSnap: () => ({ queues: [{ name: "a", cap: 3, inbox: 1, items: [item] }] }),
    brief: () => ({ at: new Date().toISOString(), cards: [{ slot: 1, machine: self, queue: "a", id: "010", state: "inbox" }], top: [] }),
    model: (_g, br) => br,
    chatLocal: () => ({ items: [{ at: 1, kind: "question", text: "q", questions: item.questions }], queued: [] }),
    q: async (args) => { calls.push(args); return { code: 0, out: "ok", err: "" }; },
  }, { color: true });
  b.readLocal();
  // 1) a: 봇 추천(진행=A)이 자동으로 채워지고, 다중 질문 진행이 구분선에 나온다.
  b.key({ name: "a" });
  assert.equal(b.s.input, "- 진행: A · 한다\n");
  assert.match(strip(b.inputArea(90, b.cur()).rule()), /1 진행✓ · 2 범위/);
  // Tab/Shift+Tab 으로 질문 줄 이동
  b.key({ name: "shift+tab" });
  assert.ok(b.s.cursor < b.s.input.length, "Shift+Tab 이 첫 질문 줄 끝으로 커서를 옮긴다");
  b.key({ name: "tab" });
  assert.equal(b.s.cursor, [...b.s.input].length, "Tab 이 다음 질문 줄로 옮긴다");
  // Esc 뒤 view 에서 B 를 바로 고르면 봇 추천 대신 B(끝) 가 채워지고 \n 이 붙지 않으며 노랑 구분선 + q ok 다.
  b.key({ name: "esc" });
  b.key({ name: "B" });
  assert.equal(b.s.input, "- 진행: B · 안 한다");
  const rule = b.inputArea(90, b.cur()).rule();
  assert.match(strip(rule), /끝으로 보냄 \(q ok\) · Enter 확정/);
  assert.match(rule, /\x1b\[33m/, "(끝) 선택 시 구분선이 노랑이다");
  b.key({ name: "enter" });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls, [["ok", "a/010", "- 진행: B · 안 한다"]]);
});

test("pr --run --head: 미리 본 head 와 다르면 머지하지 않고, 같으면 --match-head-commit 으로 머지한다", () => {
  const w = prCard({ [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: "head111" } });
  let err;
  try { w.q(["pr", "a/010", "--run", "--json", "--head", "old999"], "", w.g); } catch (e) { err = e; }
  assert.ok(err && err.status !== 0);
  assert.match(JSON.parse(err.stdout).error, /미리 본 head old999 뒤에 PR 이 바뀌었다/);
  assert.equal(w.g.read().calls.filter((c) => c.startsWith("merge ")).length, 0);
  const out = w.go(["--head", "head111"]);
  assert.equal(out.action, "merge");
  assert.match(w.g.read().calls.at(-1), /--match-head-commit head111/);
  assert.equal(w.items("a")[0].state, "done");
});

test("관제판 PR 머지(m / :pr), 완료(o→o / O / :ok 메모 / stickyWarn), J/K·마우스·OSC8", async () => {
  const { Board, strip: tuiStrip, cols, fit } = await import("./tui.mjs");
  // 1) OSC 8 cols & fit 링크 닫힘
  const linkStr = "\x1b]8;;https://example.com/pull/1\x07PR #1 긴 제목\x1b]8;;\x07";
  assert.equal(cols(linkStr), cols("PR #1 긴 제목"));
  const clipped = fit(linkStr, 8);
  assert.equal(tuiStrip(clipped), "PR #1 …");
  assert.ok(cols(clipped) <= 8);
  assert.match(clipped, /\x1b\]8;;(?:\x07|\x1b\\)$/, "잘린 OSC 8 링크를 닫는다");

  // 2) Board m 안전 머지 + t 전환 + y 실행 + check head 불일치 + o→o / O / stickyWarn / J·K / 마우스
  const self = "m1", calls = [];
  let prJson = {
    action: "merge", label: "머지", method: "squash", method_from: "default",
    pr: { url: URL35, number: 35, head: "h111", head_branch: "feat", base: "main", additions: 10, deletions: 2, files: [{ path: "a.js" }] },
  };
  let prRunOut = { ok: true, url: URL35, action: "merge", method: "merge", worktree: "남김: 고친 파일이 있다" };
  let itemsData = [
    { id: "010", state: "inbox", kind: "result", title: "PR 카드", pr: URL35, check: { verdict: "확인함", head: "h111" } },
    { id: "020", state: "inbox", kind: "result", title: "확인 완료 카드", pr: null, check: { verdict: "확인함" } },
    { id: "030", state: "inbox", kind: "result", title: "답하는 중 카드", pr: null, talking: true },
    { id: "040", state: "inbox", kind: "result", title: "넷째 카드", pr: null },
  ];
  const chatLinesLong = Array.from({ length: 40 }, (_, i) => ({ at: 1000 + i, kind: "say", text: `말 ${i}` }));
  const b = new Board({
    self,
    fmt: { hm: () => "10:00", when: () => "10:00", span: () => "1분", planLine: () => "" },
    localSnap: () => ({ queues: [{ name: "a", cap: 5, inbox: itemsData.filter((x) => x.state === "inbox").length, items: itemsData }] }),
    brief: () => ({ at: new Date().toISOString(), cards: itemsData.map((x, idx) => ({ slot: idx + 4, machine: self, queue: "a", id: x.id, state: "inbox" })), top: [] }),
    model: (_g, br) => br,
    chatLocal: () => ({ items: chatLinesLong, queued: [] }),
    q: async (args) => {
      calls.push(args);
      if (args[0] === "pr" && !args.includes("--run")) return { code: 0, out: JSON.stringify(prJson), err: "" };
      if (args[0] === "pr" && args.includes("--run")) { itemsData[0].state = "done"; return { code: 0, out: JSON.stringify(prRunOut), err: "" }; }
      if (args[0] === "ok") {
        const id = args[1].split("/")[1];
        const it = itemsData.find((x) => x.id === id);
        if (it) it.state = "done";
        return { code: 0, out: `${args[1]} 끝으로 보냄\n경고: 결정 1개를 남기지 않았다.`, err: "" };
      }
      return { code: 0, out: "", err: "" };
    },
  }, { color: true, links: true });
  b.readLocal();
  b.loadChat();
  // headLines 에 OSC 8 PR 링크 포함 확인
  assert.match(b.headLines(b.cur(), 80).join("\n"), /\x1b\]8;;https:\/\/github\.com\/example\/sample-project\/pull\/35\x1b\\PR #35\x1b\]8;;\x1b\\/);

  // J/K 스크롤
  b.key({ name: "K" });
  assert.equal(b.s.chatScroll, 3);
  b.key({ name: "J" });
  assert.equal(b.s.chatScroll, 0);

  // check.head !== pr.head 이면 y 차단
  prJson.pr.head = "changed999";
  b.key({ name: "m" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(b.prCanRun(), false, "확인 뒤 PR 이 바뀌면 y 차단");
  b.key({ name: "esc" });

  // pr.head 일치 -> t 로 merge 전환 -> y 실행 -> stickyWarn 유지 + Esc 지우기
  prJson.pr.head = "h111";
  b.key({ name: "m" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(b.prCanRun(), true);
  b.key({ name: "t" });
  assert.equal(b.s.pr.method, "merge");
  b.key({ name: "y" });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.find((x) => x.includes("--run")), ["pr", "a/010", "--run", "--json", "--method", "merge", "--head", "h111"]);
  assert.match(b.s.stickyWarn ?? "", /워크트리 남김/);

  // O: PR 없음 + 확인함(020)만 즉시 완료, talking(030) 은 o 차단
  b.openCard({ machine: self, queue: "a", id: "030" });
  b.key({ name: "o" });
  assert.equal(b.s.mode, "view", "talking 카드는 o 진입 차단");
  assert.match(b.s.notice.text, /일꾼이 답하는 중/);

  b.openCard({ machine: self, queue: "a", id: "020" });
  b.key({ name: "O" });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some((x) => x[0] === "ok" && x[1] === "a/020"));
  // stickyWarn 은 j/k 뒤에도 남고 Esc 로 사라진다.
  b.key({ name: "j" });
  assert.ok(b.s.stickyWarn, "j 뒤에도 stickyWarn 유지");
  b.key({ name: "esc" });
  assert.equal(b.s.stickyWarn, null, "Esc 로 stickyWarn 지움");

  // o→o 완료 & :ok 메모 & 마우스 선택/휠
  itemsData[1].state = "inbox";
  b.readLocal();
  b.key({ name: ":" });
  b.setInput("ok 020 메모 테스트");
  b.key({ name: "enter" });
  assert.equal(b.s.mode, "confirm");
  b.key({ name: "o" });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.at(-1), ["ok", "a/020", "메모 테스트"]);

  // render 후 마우스 클릭 & 휠
  b.render(140, 30);
  const lay = b.layout;
  const rowsEntries = [...lay.rowMap.entries()];
  assert.ok(rowsEntries.length >= 2);
  const [, idx1] = rowsEntries[1];
  b.key({ name: "mouse", btn: 0, col: 5, row: rowsEntries[1][0], press: true });
  assert.equal(b.s.sel, idx1);
  // 목록에서 휠은 줄을 고른다. Enter 로 연 모달에서 휠은 대화를 넘긴다.
  b.key({ name: "mouse", btn: 65, col: 5, row: 10, press: true });
  assert.equal(b.s.sel, Math.min(idx1 + 1, b.list().rows.length - 1), "목록 휠 다운은 다음 줄이다");
  assert.equal(b.s.chatScroll, 0);
  b.key({ name: "enter" });
  b.render(140, 30);
  b.key({ name: "mouse", btn: 64, col: 70, row: 10, press: true });
  assert.ok(b.s.chatScroll > 0, "모달 마우스 휠 업 시 대화 스크롤");
});

test("runsOf 캐시와 nowOf 64KB tail 파싱: 큰 세션 파일에서도 마지막 움직임을 읽고, 파일이 바뀌면 갱신한다", () => {
  const w = watchSetup();
  const h = w.home();
  card(h, "a", "todo", "010", { top: null, title: "큰 세션 일" });
  w.run(h, "a", "010", { session: "q-a-010", terminal: "t10", launches: 1 }, { terminal: "t10", started: Date.now() - 60000 });
  w.hcTerm("t10", { state: "live", created_ms: Date.now() - 60000 });
  const dir = path.join(w.env.Q_PI_SESSIONS, "--home--");
  fs.mkdirSync(dir, { recursive: true });
  const sfile = path.join(dir, "q-a-010.jsonl");
  const t1 = new Date(Date.now() - 120000).toISOString();
  const t2 = new Date(Date.now() - 5000).toISOString();
  const padText = "x".repeat(2000);
  const lines = [JSON.stringify({ type: "message", timestamp: t1, message: { role: "user", content: [{ type: "text", text: "큐 파일 하나를 맡는다. 큐 a · 번호 010" }] } })];
  for (let i = 0; i < 40; i++) {
    lines.push(JSON.stringify({ type: "message", timestamp: t1, message: { role: "assistant", content: [{ type: "text", text: padText }, { type: "toolCall", name: "bash", arguments: { command: `echo step-${i}` } }] } }));
  }
  lines.push(JSON.stringify({ type: "message", timestamp: t2, message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "echo tail-last" } }] } }));
  fs.writeFileSync(sfile, lines.join("\n") + "\n");
  assert.ok(fs.statSync(sfile).size > 65536, "세션 파일이 64KB 를 넘는다");
  const snap1 = JSON.parse(w.q(["ls", "--json", "--watch"]));
  const it1 = snap1.queues[0].items.find((x) => x.id === "010");
  assert.equal(it1.now?.text, "echo tail-last");
  // 파일에 새 도구 호출을 덧붙이면 다음 호출에서 새 움직임을 읽는다.
  const t3 = new Date().toISOString();
  fs.appendFileSync(sfile, JSON.stringify({ type: "message", timestamp: t3, message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "echo updated-tail" } }] } }) + "\n");
  const snap2 = JSON.parse(w.q(["ls", "--json", "--watch"]));
  const it2 = snap2.queues[0].items.find((x) => x.id === "010");
  assert.equal(it2.now?.text, "echo updated-tail");
});

test("questions 펜스 보호 & chatOf 스펙 TO-BE 그림·이미지 추출", () => {
  const w = setup();
  const imgA = path.join(w.dir, "spec-tobe.png");
  const imgB = path.join(w.dir, "bot-shot.png");
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  fs.writeFileSync(imgA, pngBytes);
  fs.writeFileSync(imgB, pngBytes);
  w.q(["add", "--queue", "a"], [
    "# 그림 있는 스펙",
    "리포: z/a",
    "",
    "## 목적",
    "전후 그림을 관제판에 바로 보인다.",
    "",
    "## TO-BE",
    "```",
    "AS-IS        │ TO-BE",
    "[기본] ──▶ [실제 모델명]",
    "```",
    `참고: ${imgA}`,
    "",
    "## 완료 조건",
    "- [ ] 된다 · 시험",
  ].join("\n"));
  w.q(["tick"]);
  w.q(["ask"], [
    "### 진행",
    "고칠까?",
    "```",
    "### 가짜 질문",
    "추천 B",
    "- Z: 가짜 선택지",
    "```",
    "- A: 고친다 (추천)",
    "- B: 둔다 (끝)",
  ].join("\n"), { Q_QUEUE: "a", Q_ITEM: "010" });
  w.q(["note", "a/010", "--pick", "진행=A"], `판정: 확인해도 됨\n추천: A\n비교: ${imgB}`);
  const ls = JSON.parse(w.q(["ls", "--json"]));
  const it = ls.queues[0].items[0];
  assert.equal(it.questions.length, 1, "펜스 안의 ### 는 질문으로 읽지 않는다");
  assert.deepEqual(it.questions[0].options.map((o) => o.key), ["A", "B"], "펜스 안의 - Z: 는 선택지로 읽지 않는다");
  assert.equal(it.questions[0].options[0].rec, true, "펜스 안의 추천 B 가 추천을 덮어쓰지 않는다");
  const ch = JSON.parse(w.q(["chat", "a/010", "--json"]));
  assert.match(ch.spec_diagram ?? "", /AS-IS\s+│ TO-BE/);
  assert.deepEqual(ch.spec_images, [imgA]);
  const bot = ch.items.find((x) => x.kind === "bot");
  assert.equal(bot?.images?.[0]?.path, imgB);
});

test("관제판 글자 그림 보존, 이미지 줄·i·:img 열기", async () => {
  const { Board, strip: tuiStrip } = await import("./tui.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "q-tui-img-"));
  try {
    const img1 = path.join(tmp, "res-tobe.png");
    const img2 = path.join(tmp, "bot-tobe.jpg");
    fs.writeFileSync(img1, "x");
    fs.writeFileSync(img2, "x");
    const opened = [];
    const self = "m1", c = { machine: self, queue: "a", id: "010" };
    const resultText = [
      "요약: 모델 이름 표시를 바꿨다",
      "못 한 것 없음",
      "```",
      "AS-IS      │ TO-BE",
      "기본값      │ 기본값 (sonnet-5)",
      "```",
      "전체 출력:",
      "```",
      "hidden log line",
      "```",
      `캡처: ${img1}`,
      "없는 경로: /tmp/does-not-exist-99999.png",
    ].join("\n");
    const item = { id: "010", state: "inbox", kind: "result", title: "전후 비교 카드" };
    const b = new Board({
      self,
      fmt: { hm: () => "10:12", when: () => "10:12", span: () => "1분", planLine: () => "" },
      localSnap: () => ({ queues: [{ name: "a", cap: 3, inbox: 1, items: [item] }] }),
      brief: () => ({ at: new Date().toISOString(), cards: [{ slot: 5, machine: self, queue: "a", id: "010", state: "inbox" }], top: [] }),
      model: (_g, br) => br,
      chatLocal: () => ({
        purpose: "목적",
        spec_diagram: "```\n┌───┐\n│ A │\n└───┘\n```",
        spec_images: [],
        items: [
          { at: 1000, kind: "bot", text: `주의 1\n시안: ${img2}` },
          { at: 2000, kind: "result", text: resultText },
        ],
      }),
      openFile: async (paths) => { opened.push(paths); return { code: 0, out: "", err: "" }; },
    }, { color: true, links: true });
    b.readLocal();
    b.loadChat();
    // 1) 펼친 대화에서 그림 블록의 공백/선 정렬이 유지되고, 전체 출력 펜스도 그대로 보인다.
    const out = b.chatLines(b.cur(), 52);
    const plain = out.body.map((l) => tuiStrip(l));
    assert.ok(plain.includes("┌───┐") && plain.includes("│ A │"), "스펙 TO-BE 펜스 그림이 정렬 그대로 보인다");
    assert.ok(plain.includes("AS-IS      │ TO-BE"), "결과 안 전후 그림은 공백·정렬을 잃지 않는다");
    assert.ok(plain.includes("기본값      │ 기본값 (sonnet-5)"));
    assert.ok(plain.includes("hidden log line"), "전체 출력 아래 펜스도 보인다");
    // 2) 실제 존재하는 파일만 그림 줄 + OSC 8 file:// 링크로 나오고 없는 파일은 무시된다.
    const imgRawLines = out.body.filter((l) => tuiStrip(l).startsWith("그림"));
    assert.equal(imgRawLines.length, 2);
    assert.match(imgRawLines[0], /\x1b\]8;;file:\/\/.*bot-tobe\.jpg\x1b\\bot-tobe\.jpg\x1b\]8;;\x1b\\/);
    assert.match(imgRawLines[1], /\x1b\]8;;file:\/\/.*res-tobe\.png\x1b\\res-tobe\.png\x1b\]8;;\x1b\\/);
    assert.ok(!imgRawLines.some((l) => l.includes("does-not-exist-99999.png")), "없는 이미지 파일은 그림 줄로 잡히지 않는다");
    // 3) 좁은 폭에서도 단어 줄바꿈 대신 자르기(fit)만 하여 열이 망가지지 않는다.
    const narrowBlock = b.blockLines("```\n1234567890ABCDEFGHIJ\n```", 12).lines.map((l) => tuiStrip(l));
    assert.equal(narrowBlock.length, 1);
    assert.match(narrowBlock[0], /^  123456789…$/);
    // 4) i 키와 :img 명령이 실제 존재하는 이미지 목록으로 openFile 호출, HINTS 에 i 그림 N 표시
    assert.match(tuiStrip(b.hints(120)), /i 그림 2/);
    b.key({ name: "i" });
    await new Promise((r) => setTimeout(r, 20));
    b.key({ name: ":" });
    b.setInput("img 010");
    b.key({ name: "enter" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(opened.length, 2);
    assert.deepEqual(opened[0], [img2, img1]);
    assert.deepEqual(opened[1], [img2, img1]);
    // 5) 대화가 아직 없는 카드에서도 스펙 목적 아래 spec_diagram 이 보인다.
    b.chats.set("m1|a|010", { chat: { purpose: "목적 한 줄", spec_diagram: "```\n[전] ─▶ [후]\n```", spec_images: [], items: [], queued: [] }, at: Date.now() });
    const emptyPlain = b.chatLines(b.cur(), 60).body.map((l) => tuiStrip(l));
    assert.ok(emptyPlain.includes("목적 한 줄") && emptyPlain.includes("[전] ─▶ [후]"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


// ---------- 큐 약점 다섯 개 ----------
// N2 멈춤 감지
test("N2 tick 글 출력은 줄마다 ISO 시각으로 시작한다. --json 은 그대로 배열이다", () => {
  const { q } = setup();
  q(["add", "--queue", "a"], spec("하나"));
  const lines = q(["tick"]).trim().split("\n");
  assert.ok(lines.length >= 1);
  for (const l of lines) assert.match(l, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d \{/, l);
  assert.ok(Array.isArray(JSON.parse(q(["tick", "--json"]))));
});

test("N2 050 흐름: 선행이 끝에 간 뒤 쌓인 말로 나에게에 돌아와도, 일하는 중에 답을 받은 뒤 카드는 다음 틱에 다시 뜬다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "z"], spec("040 로그인"));
  q(["add", "--queue", "z"], specAfter("050 구독 백엔드", "010"));
  q(["tick"]);
  const w1 = fake().runs[0];
  q(["done"], "결과\nPR: https://github.com/z/r/pull/1", { Q_QUEUE: "z", Q_ITEM: "010" });
  finish(w1.t);
  q(["tick"]);
  q(["say", "z/010", "추천대로"]);
  const talk = fake().runs.at(-1);
  q(["say", "z/010", "어떻게됨"]);
  finish(talk.t);
  q(["ok", "z/010"]);
  // 같은 틱에 020 이 뜨고, 쌓인 「어떻게됨」이 010 을 나에게로 돌린다(2026-12-03 14:26 myrepo 040·050).
  const t1 = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(t1.started.map((x) => x.id), ["020"]);
  assert.deepEqual(t1.delivered, ["010"]);
  assert.equal(items("z").find((i) => i.id === "010").state, "inbox");
  const w2 = fake().runs.find((r) => r.labels.includes("q.item=020"));
  q(["say", "z/020", "범위 하나 더"]);
  q(["done"], "결과", { Q_QUEUE: "z", Q_ITEM: "020" });
  finish(w2.t);
  q(["tick"]);
  q(["tick"]);
  const it = items("z").find((i) => i.id === "020");
  assert.match(fs.readFileSync(it.file, "utf8"), /^# 050 구독 백엔드\n\n## 답 · .*\n\n범위 하나 더/);
  assert.equal(fake().runs.filter((r) => r.labels.includes("q.item=020")).length, 2, "답을 받은 020 이 다시 뜬다");
  assert.equal(it.state, "inbox");
});

test("N2 띄울 수 있는 할 일 카드가 3틱 넘게 안 뜨면 .auto.jsonl 과 q brief 「멈춤」 줄에 까닭이 남고, 뜨면 지운다", () => {
  const { q, env, fake } = setup();
  q(["add", "--queue", "a"], spec("모델 기다리는 일"));
  ALL_LIMITED(env, 10, true);
  const log = path.join(env.Q_HOME, ".auto.jsonl");
  for (let i = 0; i < 3; i++) q(["tick"]);
  assert.equal(fs.existsSync(log), false, "3틱까지는 기록하지 않는다");
  assert.equal(JSON.parse(q(["brief", "--json"])).stalls, undefined, "멈춤이 없으면 필드도 없다");
  q(["tick"]);
  const rows = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].queue, rows[0].id, rows[0].stall], ["a", "010", true]);
  assert.match(rows[0].because, /4틱째 안 뜬다: 모델 기다림: 모든 모델 한도/);
  const b = JSON.parse(q(["brief", "--json"]));
  assert.deepEqual(b.stalls.map((s) => [s.queue, s.id, s.ticks]), [["a", "010", 4]]);
  assert.match(b.stalls[0].why, /^모델 기다림: /);
  assert.deepEqual(b.auto, [], "멈춤은 자동으로 한 일이 아니다");
  assert.match(q(["brief"]), /^멈춤 1개 · 띄울 수 있는데 3틱 넘게 안 뜬 할 일\n- a\/010 모델 기다리는 일 · 4틱째 · 모델 기다림: /m);
  q(["tick"]);
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 1, "한 번만 기록한다");
  assert.equal(JSON.parse(q(["brief", "--json"])).stalls[0].ticks, 5);
  for (const k of ["provider:anthropic", "provider:devin", "provider:openai-codex"]) limit(env, k, -1);
  q(["tick"]);
  assert.equal(fake().runs.length, 1, "해제 뒤 뜬다");
  assert.equal(JSON.parse(q(["brief", "--json"])).stalls, undefined);
  assert.doesNotMatch(q(["brief"]), /^멈춤/m);
});

test("N2 선행을 기다리거나 자리가 없는 할 일은 멈춤이 아니다", () => {
  const { q, env } = setup();
  q(["add", "--queue", "a"], spec("먼저"));
  q(["add", "--queue", "a"], specAfter("나중", "010"));
  for (let i = 0; i < 5; i++) q(["tick"]);
  q(["add", "--queue", "b"], spec("꽉 찬 큐"));
  fillInbox(env, "b", 10);
  for (let i = 0; i < 5; i++) q(["tick"]);
  assert.equal(JSON.parse(q(["brief", "--json"])).stalls, undefined);
  assert.equal(fs.existsSync(path.join(env.Q_HOME, ".auto.jsonl")), false);
});

// N1 판정 게이트
const CAUTION2 = "판정: 주의 2\n- 완료 조건 3개 중 3개 근거 있음 · PR 본문 표\n- 주의: cs-draft·문진 대화 모델이 실호출 없이 바뀐다\n- 주의: 실호출 2건이 402 로 UNVERIFIED 다\n추천: 배포 전 실호출";
const failText = (fn) => { try { fn(); } catch (e) { return `${e.stdout ?? ""}${e.stderr ?? ""}`; } assert.fail("실패해야 한다"); };

test("N1 「주의 2」 카드는 q check 확인함과 q pr --run 머지를 거절하고 주의 줄을 보인다. --ack 뒤에는 통과하고 ack 가 기록과 답에 남는다", () => {
  const w = checkCard();
  const { q, rec, g, file } = w;
  q(["note", "a/010"], CAUTION2);
  assert.equal(rec().review.verdict, "주의 2", "판정 첫 줄을 기록에도 남긴다");
  const lines = ["- 주의: cs-draft·문진 대화 모델이 실호출 없이 바뀐다", "- 주의: 실호출 2건이 402 로 UNVERIFIED 다"];
  let err = failText(() => q(["check", "a/010", "확인함", "봤다"]));
  for (const l of lines) assert.ok(err.includes(l), `check 거절 문구에 주의 줄: ${l}`);
  assert.match(err, /--ack/);
  assert.equal(rec().check, undefined, "확인함을 남기지 않는다");
  err = failText(() => q(["pr", "a/010", "--run"]));
  for (const l of lines) assert.ok(err.includes(l), `pr --run 거절 문구에 주의 줄: ${l}`);
  const j = JSON.parse(failText(() => q(["pr", "a/010", "--run", "--json"])).split("\n")[0]);
  assert.equal(j.ok, false);
  for (const l of lines) assert.ok(j.error.includes(l));
  assert.deepEqual(g.read().calls, [], "머지하지 않는다");
  // 미검증·어긋남은 막지 않는다.
  q(["check", "a/010", "미검증", "실호출 없음"]);
  assert.equal(rec().check.verdict, "미검증");
  // 답을 보내면 의견은 카드로 옮겨지고 지워지지만 판정은 남는다.
  q(["say", "a/010", "주의 두 개 봤다"], "", { Q_TERM: path.join(w.dir, "term") });
  assert.equal(fs.existsSync(path.join(w.env.Q_HOME, "a", ".run", "010.note.json")), false);
  assert.equal(rec().review.verdict, "주의 2");
  assert.ok(failText(() => q(["check", "a/010", "확인함", "봤다"])).includes(lines[0]), "답 뒤에도 막는다");
  // 주의 N 은 brief·watch 에 보인다.
  const c = w.slotOf(w.brief(), "a/010");
  assert.equal(c.caution, "주의 2");
  assert.match(q(["brief"]), /a\/010 카드 010 · 주의 2/);
  assert.match(q(["watch", "--once", "--no-color", "--width", "300"]), /주의 2/);
  const ack = "실호출은 배포 전 통합 가지에서 돌린다 · 402 는 충전 뒤 다시 돌린다";
  assert.match(q(["check", "a/010", "확인함", "봤다", "--ack", ack]), /a\/010 확인함 · head aaa111 · 주의 2 넘김/);
  assert.deepEqual([rec().check.verdict, rec().check.ack, rec().check.acked], ["확인함", ack, "주의 2"]);
  assert.match(fs.readFileSync(file, "utf8"), new RegExp(`^# 카드 010\\n\\n## 답 · \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d.*\\n\\n주의 확인 \\(주의 2\\): ${ack}\\n`));
  assert.equal(w.slotOf(w.brief(), "a/010").caution, undefined, "넘긴 뒤에는 주의가 남지 않는다");
  q(["pr", "a/010", "--run"]);
  assert.match(g.read().calls.at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch --match-head-commit aaa111 @`));
});

test("N1 「확인해도 됨」 카드는 지금처럼 통과한다. 「다시 맡길 것」·「검토 못 함」은 막고, 앞 결과에 단 판정은 새 결과를 막지 않는다", () => {
  const ok = checkCard();
  ok.q(["note", "a/010"], "판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 3개");
  assert.equal(ok.rec().review.verdict, "확인해도 됨");
  ok.q(["check", "a/010", "확인함", "봤다"]);
  assert.equal(ok.slotOf(ok.brief(), "a/010").caution, undefined);
  ok.q(["pr", "a/010", "--run"]);
  assert.equal(ok.g.read().calls.filter((c) => c.startsWith("merge ")).length, 1);
  for (const v of ["다시 맡길 것", "검토 못 함"]) {
    const w = checkCard();
    w.q(["note", "a/010"], `판정: ${v}\n- 못 한 것: 근거 없음`);
    assert.ok(failText(() => w.q(["check", "a/010", "확인함", "봤다"])).includes("- 못 한 것: 근거 없음"), v);
    assert.ok(failText(() => w.q(["pr", "a/010", "--run"])).includes(v), v);
  }
  // 일꾼이 새 결과를 내면 앞 결과의 판정은 최신 결과 뒤의 판정이 아니다.
  const w = setup();
  w.q(["add", "--queue", "a"], spec("고칠 일"));
  w.q(["tick"]);
  w.q(["done"], OK_BODY, { Q_QUEUE: "a", Q_ITEM: "010" });
  w.q(["note", "a/010"], CAUTION2);
  assert.throws(() => w.q(["check", "a/010", "확인함", "봤다"]), /주의 2/);
  w.q(["done"], `${OK_BODY}\n- [x] 고쳤다 · 실호출 로그`, { Q_QUEUE: "a", Q_ITEM: "010" });
  w.q(["check", "a/010", "확인함", "새 결과 확인"]);
  const r = JSON.parse(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "010.json"), "utf8"));
  assert.deepEqual([r.check.verdict, r.review.verdict, r.review.at], ["확인함", "주의 2", undefined], "새 결과가 오면 검토를 다시 띄우되 판정 기록은 남는다");
});

test("N1 주의가 모두 [통합](배포 뒤 확인)이면 q pr --run --ack 한 번으로 넘기고 그 head 에 확인함을 남긴 뒤 머지한다. [고침]·[결정]이 섞이면 --ack 로도 머지하지 않는다", () => {
  const DEPLOY = "판정: 주의 1\n- 완료 조건 3개 중 3개 근거 있음 · 시험\n- 주의: [통합] 실제 rex 에서 exit 3 인지는 배포 뒤에만 확인된다";
  const w = checkCard();
  w.q(["note", "a/010"], DEPLOY);
  // 앞 판정이 미검증이어도 막지 않는다. 머지 전 보기(--json)는 넘길 주의를 낸다.
  w.q(["check", "a/010", "미검증", "리뷰 시간 초과"]);
  const st = JSON.parse(w.q(["pr", "a/010", "--json"]));
  assert.deepEqual([st.action, st.caution.verdict, st.caution.deploy, st.caution.lines.length], ["merge", "주의 1", true, 1]);
  assert.match(failText(() => w.q(["pr", "a/010", "--run"])), /주의 1/, "--ack 없이는 지금처럼 막는다");
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("merge ")), []);
  const ack = "배포 뒤 주인이 직접 확인한다";
  w.q(["pr", "a/010", "--run", "--head", "aaa111", "--ack", ack]);
  assert.match(w.g.read().calls.filter((c) => c.startsWith("merge ")).at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch --match-head-commit aaa111 @`));
  const done = path.join(w.env.Q_HOME, "a", "done", path.basename(w.file));
  assert.match(fs.readFileSync(done, "utf8"), new RegExp(`주의 확인 \\(주의 1\\): ${ack}`));
  const ck = JSON.parse(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "010.json"), "utf8")).check;
  assert.deepEqual([ck.verdict, ck.head, ck.ack, ck.acked], ["확인함", "aaa111", ack, "주의 1"]);
  // [고침]·[결정]이 섞이면 --ack 를 줘도 머지하지 않는다. 관제판은 m 을 막고 일꾼에게 답하라고 보인다.
  const v = checkCard();
  v.q(["note", "a/010"], "판정: 주의 2\n- 주의: [통합] 배포 뒤 확인\n- 주의: [고침] 이름이 스펙과 다르다");
  assert.equal(JSON.parse(v.q(["pr", "a/010", "--json"])).caution.deploy, false);
  assert.match(failText(() => v.q(["pr", "a/010", "--run", "--ack", ack])), /주의 2/);
  assert.deepEqual(v.g.read().calls.filter((c) => c.startsWith("merge ")), []);
  // 미리 본 head 뒤에 PR 이 바뀌었으면 넘기지도 머지하지도 않는다.
  const x = checkCard();
  x.q(["note", "a/010"], DEPLOY);
  assert.match(failText(() => x.q(["pr", "a/010", "--run", "--head", "bbb222", "--ack", ack])), /미리 본 head bbb222/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(x.env.Q_HOME, "a", ".run", "010.json"), "utf8")).check, undefined);
});

test("N1 관제판: 배포 뒤 확인 주의뿐인 PR 카드는 「m으로 주의 넘기고 머지」다", async () => {
  const sc = { at: ISO(T0), self: M1, window: 160, H: 40,
    read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 2, items: [res({ id: "010", pr: PRU(9), caution: "주의 1", caution_deploy: true, check: { verdict: "미검증", hash: "h0", head: "x" } }),
      res({ id: "020", pr: PRU(8), caution: "주의 1", caution_deploy: false })] }] } }] };
  const L = await boardOf(sc);
  assert.match(L.text("m1|a|010"), /할 일: m으로 주의 넘기고 머지/);
  assert.doesNotMatch(L.text("m1|a|020"), /m으로/);
});

test("N1 관제판 m: 배포 뒤 확인 주의뿐인 카드는 「주의 N개를 넘기고 … 머지할까?」를 묻고 y 한 번에 넘기고 머지한다", () => {
  const w = tuiSetup();
  const file = card(w.home(), "a", "inbox", "010", { title: "넘길 카드", body: `${OK_BODY}\nPR: ${URL35}` });
  const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: "aaa111" } });
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  execFileSync(process.execPath, [Q, "note", "a/010"], { env: w.env, input: "판정: 주의 1\n- 주의: [통합] 배포 뒤에만 확인된다" });
  const r = w.pty([{ wait: " ▾ a · " }, { keys: "m" }, { wait: "넘기고 squash 머지할까?" }, { snap: "ask" }, { keys: "y" }, { wait: "a/010 머지함" }, { snap: "done" }], { cols: 160 });
  assert.match(screen(r.snaps.ask), /a\/010 배포 뒤 확인 주의 1개를 넘기고 squash 머지할까\?/);
  assert.match(g.read().calls.filter((c) => c.startsWith("merge ")).at(-1), new RegExp(`^merge ${URL35} --squash --delete-branch --match-head-commit aaa111 @`));
  assert.ok(fs.existsSync(path.join(w.home(), "a", "done", path.basename(file))), "카드는 끝으로 간다");
});

test("N1 관제판: 최신 결과에 검토 주의가 남은 카드는 오른쪽 머리에 「주의 N」이 보인다", async () => {
  const sc = { at: ISO(T0), self: M1, window: 160, H: 40,
    read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 2, items: [res({ id: "010", pr: PRU(9), caution: "주의 2" }), res({ id: "020", pr: PRU(8) })] }] } }] };
  const L = await boardOf(sc);
  assert.ok(L.text("m1|a|010").includes("주의 2"), L.text("m1|a|010"));
  assert.ok(!L.text("m1|a|020").includes("주의"), L.text("m1|a|020"));
});

// N4 보낸 이
test("N4 답 블록 제목에 보낸 이(Q_FROM)가 붙고, q chat 이 주인·chief 를 나눠 보인다. 없거나 모르는 값은 unknown 이다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("물어볼 일"));
  q(["tick"]);
  q(["say", "a/010", "숫자 먼저"], "", { Q_FROM: "owner" });
  assert.deepEqual(JSON.parse(q(["chat", "a/010", "--json"])).queued.map((x) => [x.text, x.from]), [["숫자 먼저", "owner"]]);
  assert.match(q(["chat", "a/010"]), /^\d\d:\d\d 주인\(대기\): 숫자 먼저$/m);
  q(["ask"], "어느 쪽?\n- A: 하나\n- B: 둘", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["tick"]);
  const file = () => fs.readFileSync(items("a")[0].file, "utf8");
  assert.match(file(), /^# 물어볼 일\n\n## 답 · \d{4}-\d\d-\d\d \d\d:\d\d · owner\n\n숫자 먼저\n/);
  finish(fake().runs.at(-1).t);
  q(["say", "a/010", "- 답: B · 둘"], "", { Q_FROM: "chief" });
  assert.match(file(), /^# 물어볼 일\n\n## 답 · \d{4}-\d\d-\d\d \d\d:\d\d · chief\n\n- 답: B · 둘\n/);
  finish(fake().runs.at(-1).t);
  q(["say", "a/010", "그냥 말"], "", { Q_FROM: "누군가" });
  assert.match(file(), /^# 물어볼 일\n\n## 답 · \d{4}-\d\d-\d\d \d\d:\d\d · unknown\n\n그냥 말\n/);
  const c = JSON.parse(q(["chat", "a/010", "--json"]));
  assert.deepEqual(c.items.filter((x) => x.kind === "answer").map((x) => x.from), ["owner", "chief", "unknown"]);
  const text = q(["chat", "a/010"]);
  assert.match(text, /^\d\d:\d\d 주인: 숫자 먼저$/m);
  assert.match(text, /^\d\d:\d\d chief: - 답: B · 둘$/m);
  assert.match(text, /^\d\d:\d\d 나: 그냥 말$/m, "보낸 이를 모르면 지금처럼 「나」다");
});

test("N4 일꾼이 아직 읽지 않은 주인 답이 있으면 chief 의 q say 를 거절하고 그 답을 보인다. --force 면 보낸다", () => {
  const { q, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("하는 일"));
  q(["add", "--queue", "a"], specAfter("기다리는 일", "010"));
  q(["tick"]);
  const chief = (ref, text, more = []) => q(["say", ref, text, ...more], "", { Q_FROM: "chief" });
  // 일하는 중: 주인 말은 쌓인다. chief 는 막힌다.
  q(["say", "a/010", "너가 해봐"], "", { Q_FROM: "owner" });
  const err = failText(() => chief("a/010", "chief 지시: 멈춰"));
  assert.match(err, /일꾼이 아직 읽지 않은 주인 답/);
  assert.match(err, /주인: 너가 해봐/);
  assert.match(err, /--force/);
  assert.equal(items("a")[0].queued, 1, "chief 말은 쌓지 않는다");
  // 주인과 모르는 보낸 이는 막지 않는다.
  q(["say", "a/010", "하나 더"], "", { Q_FROM: "owner" });
  q(["say", "a/010", "누군가"]);
  assert.equal(items("a")[0].queued, 3);
  // --force 면 보낸다. 말에서 --force 는 뗀다.
  chief("a/010", "chief 지시: 멈춰", ["--force"]);
  assert.deepEqual(JSON.parse(q(["chat", "a/010", "--json"])).queued.map((x) => [x.from, x.text]),
    [["owner", "너가 해봐"], ["owner", "하나 더"], ["unknown", "누군가"], ["chief", "chief 지시: 멈춰"]]);
  // 일꾼이 끝나고 tick 이 넘기면 읽은 것이다. 보낸 이마다 답 블록이 따로다.
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["tick"]);
  const text = fs.readFileSync(items("a").find((i) => i.id === "010").file, "utf8");
  assert.match(text, /^# 하는 일\n\n## 답 · .* · chief\n\nchief 지시: 멈춰\n\n## 답 · .* · unknown\n\n누군가\n\n## 답 · .* · owner\n\n너가 해봐\n\n하나 더\n\n## 결과/);
  finish(fake().runs.at(-1).t);
  chief("a/010", "읽었으니 된다");
  // 아직 시작 전인 할 일에 붙인 주인 답도 읽지 않은 답이다. 일꾼이 뜨면 읽은 것이다.
  q(["say", "a/020", "이것부터 봐"], "", { Q_FROM: "owner" });
  assert.match(failText(() => chief("a/020", "다른 것부터")), /주인: 이것부터 봐/);
  finish(fake().runs.at(-1).t);
  q(["ok", "a/010"]);
  q(["tick"]);
  assert.equal(items("a").find((i) => i.id === "020").running, true);
  chief("a/020", "다른 것부터");
  assert.equal(items("a").find((i) => i.id === "020").queued, 1);
});

test("N4 관제판 대화: 답 머리줄 이름이 보낸 이(주인·chief)다. 대기 말도 같다. 모르면 지금처럼 「나」다", async () => {
  const at = 1802669340000;
  const chat = { ...CHAT470, items: [...CHAT470.items, { at, kind: "answer", text: "주인이 쓴 답", from: "owner" }, { at: at + 60000, kind: "answer", text: "chief 가 쓴 답", from: "chief" }],
    queued: [{ at: at + 120000, text: "쌓인 주인 말", from: "owner" }] };
  const { rows } = await pane470({ chat, h: 120 });
  assert.ok(rows.includes("주인 · 14:29"), rows.join("\n"));
  assert.ok(rows.includes("chief · 14:30"));
  assert.ok(rows.includes("주인 · 14:31 · 대기"));
  assert.ok(rows.some((l) => /^나 · \d\d:\d\d$/.test(l)), "from 이 없는 옛 답은 「나」다");
});

test("N4 q --on 은 다른 기기 q 에 Q_FROM 도 넘긴다", () => {
  const { q, dir } = setup();
  const fakeTerm = path.join(dir, "term-argv");
  fs.writeFileSync(fakeTerm, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(path.join(dir, "argv.txt"))}\n`); fs.chmodSync(fakeTerm, 0o755);
  q(["--on", "far", "say", "a/010", "말"], "", { Q_TERM: fakeTerm, Q_FROM: "chief" });
  assert.match(fs.readFileSync(path.join(dir, "argv.txt"), "utf8"), /'env' 'Q_FROM=chief' 'q' 'say' 'a\/010' '말'/);
});

// N3 환경 메모
test("N3 q env add 는 날짜·카드 번호를 붙여 ENV.md 에 덧붙이고, 그 내용이 일꾼 시작 글과 답하는 실행의 첫 말에 들어간다", () => {
  const { q, env, fake, finish } = setup();
  q(["add", "--queue", "a"], spec("일"));
  q(["env", "a", "add", "test DB 터널은 `zdb up test` → 127.0.0.1:13307"], "", { Q_QUEUE: "a", Q_ITEM: "020" });
  q(["env", "a", "add"], "계정 파일: ~/.myrepo-secrets/test-db-users.env 의 TEST_DEV_PASSWORD\n");
  const file = path.join(env.Q_HOME, "a", "ENV.md");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^# a 환경 메모\n/);
  assert.match(text, new RegExp(`^- ${today()} · a/020 · test DB 터널은 \`zdb up test\` → 127\\.0\\.0\\.1:13307$`, "m"));
  assert.match(text, new RegExp(`^- ${today()} · 계정 파일: ~/\\.myrepo-secrets/test-db-users\\.env 의 TEST_DEV_PASSWORD$`, "m"));
  assert.equal(q(["env", "a"]).trim(), text.trim(), "q env <큐> 는 메모를 보인다");
  q(["tick"]);
  const first = fake().runs[0].argv.at(-1);
  assert.match(first, /^큐 파일 하나를 맡는다\. /, "첫 말의 머리는 그대로다");
  assert.ok(first.includes(`큐 환경 메모 ${file}`) && first.includes("127.0.0.1:13307") && first.includes("test-db-users.env"), first);
  q(["ask"], "어느 쪽?\n- A: 하나", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["say", "a/010", "A"]);
  assert.ok(fake().runs.at(-1).argv.at(-1).includes("127.0.0.1:13307"), "답하는 실행도 메모를 받는다");
  // 메모가 없는 큐는 첫 말이 지금과 같다.
  q(["add", "--queue", "b"], spec("메모 없는 일"));
  q(["tick"]);
  assert.doesNotMatch(fake().runs.find((r) => r.labels.includes("q.queue=b")).argv.at(-1), /환경 메모/);
});

test("N3 비밀처럼 보이는 줄(sk-…·password=·Bearer …·40자 넘는 무작위 문자열)은 거절하고 파일을 바꾸지 않는다. 경로·커밋·파일 이름은 받는다", () => {
  const { q, env } = setup();
  q(["add", "--queue", "a"], spec("일"));
  const file = path.join(env.Q_HOME, "a", "ENV.md");
  for (const bad of ["OpenRouter 키는 sk-or-v1-0a1b2c3d4e5f6a7b8c9d", "DATABASE_URL=mysql://u:x@h 의 PASSWORD=hunter2", "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc",
    "토큰 tok_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d", "c2VjcmV0LXZhbHVlLXRoYXQtaXMtbG9uZy1lbm91Z2gtdG8tYmUtcmFuZG9t 값"]) {
    assert.match(failText(() => q(["env", "a", "add", bad])), /비밀처럼 보이는 값/, bad);
  }
  assert.equal(fs.existsSync(file), false, "거절한 줄은 남지 않는다");
  for (const ok of ["Bearer 토큰만 실린다", "실호출 로그 ~/.queue/myrepo/captures/050-live-cs-draft-chatgpt-run1-malldb-denied-13209a8.md", "머지 커밋 14852820385825fdd8af2abffe1d354fcc03629a",
    "TEST_DEV_PASSWORD 는 ~/.myrepo-secrets/test-db-users-2026-10-06.env 에 있다", "risk-free 한 길은 없다"]) q(["env", "a", "add", ok]);
  assert.equal(fs.readFileSync(file, "utf8").split("\n").filter((l) => l.startsWith("- ")).length, 5);
  assert.throws(() => q(["env", "a", "add"], "두 줄\n이다"), /한 줄/);
  assert.throws(() => q(["env", "a", "add", "의견"], "", { Q_ROLE: "review" }), /검토는/);
  assert.throws(() => q(["env", "없는큐", "add", "x"]), /큐가 없다/);
});

// N5 줄기 가지
const specBase = (t, branch, more = "") => `# ${t}\n리포: z/r\n기준 브랜치: ${branch}\n${more}\n## 완료 조건\n- [ ] 된다\n`;
test("N5 기준 브랜치 카드를 처음 띄울 때 원격에 그 가지가 없으면 기본 브랜치 머리에서 만들고 「## 자동」을 남긴다. 있으면 그대로 띄우고, 확인하지 못하면 띄우지 않는다", () => {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  w.q(["add", "--queue", "a"], specBase("첫 줄기 카드", "release/x"));
  w.q(["tick"]);
  assert.equal(g.read().refs["release/x"], "aaa1111", "기본 브랜치 main 머리에서 만든다");
  assert.equal(w.fake().runs.length, 1, "만든 뒤 띄운다");
  const text = fs.readFileSync(w.items("a")[0].file, "utf8");
  assert.match(text, /## 자동 · .*\n\n한 일: 기준 브랜치 release\/x 만듦\n까닭: z\/r 원격에 없어 main\(aaa1111\)에서 만들었다/);
  // 둘째 카드: 가지가 있으니 만들지 않는다.
  w.q(["add", "--queue", "a"], specBase("둘째 줄기 카드", "release/x"));
  w.q(["tick"]);
  assert.equal(g.read().calls.filter((c) => c.includes("POST")).length, 1);
  assert.equal(w.fake().runs.length, 2);
  // 기준 브랜치가 없는 카드는 gh 를 부르지 않는다.
  const before = g.read().calls.length;
  w.q(["add", "--queue", "b"], spec("보통 카드"));
  w.q(["tick"]);
  assert.equal(w.fake().runs.length, 3);
  assert.equal(g.read().calls.length, before);
  // gh 가 실패하면 띄우지 않고 까닭을 남긴다.
  const s = g.read(); s.api_fail = "gh: HTTP 502"; fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s));
  w.q(["add", "--queue", "a"], specBase("막힌 카드", "release/y"));
  const out = JSON.parse(w.q(["tick", "--json"])).find((r) => r.queue === "a");
  assert.match(out.errors.join(" "), /030: 기준 브랜치 release\/y 를 확인하지 못했다: gh: HTTP 502/);
  assert.equal(w.fake().runs.length, 3);
});

test("N5 q pr 은 PR base 를 보이고, base 가 스펙의 기준 브랜치와 다르면 머지를 거절한다. 같으면 머지한다", () => {
  const w = setup();
  const g = withGh(w.env, { [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", baseRefName: "main" } });
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  w.q(["add", "--queue", "a"], specBase("줄기 카드", "release/x"));
  w.q(["tick"]);
  w.q(["done"], `됐다\nPR: ${URL35}`, { Q_QUEUE: "a", Q_ITEM: "010" });
  const st = JSON.parse(w.q(["pr", "a/010", "--json"]));
  assert.deepEqual([st.pr.base, st.base_expected, st.action], ["main", "release/x", "view"]);
  assert.match(st.hint, /PR base main 가 스펙의 기준 브랜치 release\/x 와 다르다/);
  assert.match(w.q(["pr", "a/010"]), /^PR base: main · 스펙의 기준 브랜치 release\/x 와 다르다$/m);
  assert.match(failText(() => w.q(["pr", "a/010", "--run"])), /기준 브랜치 release\/x.*머지하지 않았다/);
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("merge ")), [], "머지하지 않는다");
  const s = g.read(); s.prs[URL35].baseRefName = "release/x"; fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s));
  assert.match(w.q(["pr", "a/010"]), /^PR base: release\/x$/m);
  w.q(["pr", "a/010", "--run"]);
  assert.equal(g.read().calls.filter((c) => c.startsWith("merge ")).length, 1);
  assert.equal(w.items("a")[0].state, "done");
});

test("N5 q land 는 그 가지를 기준으로 한 카드가 남았으면 번호를 보이고 멈추고, 모두 끝이면 가지 → 기본 브랜치 PR 을 연다. 머지는 하지 않는다", () => {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  w.q(["add", "--queue", "a"], specBase("로그인", "release/x"));
  w.q(["add", "--queue", "a"], specBase("구독 백엔드", "release/x", "선행: 010"));
  w.q(["add", "--queue", "a"], spec("줄기 밖 카드"));
  w.q(["tick"]);
  w.q(["done"], "됐다\nPR: https://github.com/z/r/pull/1", { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(w.fake().runs[0].t);
  w.q(["ok", "a/010"]);
  const err = failText(() => w.q(["land", "a", "release/x"]));
  assert.match(err, /release\/x 를 기준으로 한 카드 1장이 아직 끝이 아니다: 020\(할 일\)\. PR 을 열지 않았다/);
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("create")), []);
  assert.match(failText(() => w.q(["land", "a", "release/none"])), /기준 브랜치가 release\/none 인 카드가 없다/);
  w.q(["tick"]);
  w.q(["done"], "됐다\nPR: https://github.com/z/r/pull/2", { Q_QUEUE: "a", Q_ITEM: "020" });
  w.finish(w.fake().runs.at(-1).t);
  w.q(["ok", "a/020"]);
  assert.match(w.q(["land", "a", "release/x"]), /a release\/x → main PR 을 열었다: https:\/\/github\.com\/z\/r\/pull\/99\n머지는 하지 않았다/);
  const create = g.read().calls.filter((c) => c.startsWith("create"));
  assert.equal(create.length, 1);
  assert.match(create[0], /--repo z\/r --base main --head release\/x --title release\/x 줄기를 main 에 넣는다 --body /);
  assert.ok(create[0].includes("- a/010 로그인 · https://github.com/z/r/pull/1") && create[0].includes("- a/020 구독 백엔드 · https://github.com/z/r/pull/2"));
  assert.ok(!create[0].includes("줄기 밖 카드"));
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("merge ")), [], "머지하지 않는다");
  assert.throws(() => w.q(["land", "a", "release/x"], "", { Q_ROLE: "review" }), /검토는/);
});

// ---------- 막힌 줄기·내보내기 실패 (agent-env/520) ----------
// 줄기 카드 하나를 끝까지 보낸다. 끝나면 그 줄기는 내보낼 수 있다.
function stemDone(w, branch, title = "로그인") {
  const no = w.q(["add", "--queue", "a"], specBase(title, branch)).match(/a\/(\d+)/)[1];
  w.q(["tick"]);
  w.q(["done"], `됐다\nPR: https://github.com/z/r/pull/${Number(no)}`, { Q_QUEUE: "a", Q_ITEM: no });
  w.finish(w.fake().runs.find((r) => r.labels.includes(`q.item=${no}`)).t);
  w.q(["ok", `a/${no}`]);
  return no;
}
const lsStem = (w, branch) => JSON.parse(w.q(["ls", "--json"])).queues.find((x) => x.name === "a").stems.find((x) => x.branch === branch);
const stemLog = (w) => { try { return JSON.parse(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "stem-log.json"), "utf8")); } catch { return {}; } };

test("520 리포가 보관됐거나 원격에 가지가 없는 줄기는 exportable:false 와 까닭을 내고, q land 는 PR 을 열려 하지 않는다", () => {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const set = (c) => { const s = g.read(); Object.assign(s, c); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  stemDone(w, "stem/x");
  assert.equal(lsStem(w, "stem/x").exportable, true);
  // tick 이 줄기를 보고(Q_AUTO=1) 리포 보관됨을 적는다.
  set({ archived: ["z/r"] });
  const out = JSON.parse(w.q(["tick", "--json"], "", { Q_AUTO: "1" }))[0];
  assert.deepEqual(out.stem_blocked, ["stem/x"]);
  let st = lsStem(w, "stem/x");
  assert.deepEqual([st.exportable, st.blocked], [false, "리포 보관됨"]);
  assert.deepEqual(JSON.parse(w.q(["brief", "--json"])).stems.map((s) => [s.branch, s.exportable, s.blocked]), [["stem/x", false, "리포 보관됨"]]);
  const text = w.q(["brief"]);
  assert.match(text, /내보낼 수 없는 줄기 1개 \(a\/로그인 · 리포 보관됨\) · 관제판 줄기 머리줄에서 X 로 뺀다/);
  assert.doesNotMatch(text, /내보낼 줄기 /);
  // q land 는 PR 을 열려 하지 않는다.
  assert.match(failText(() => w.q(["land", "a", "stem/x"])), /stem\/x 는 리포 보관됨\. PR 을 열지 않았다\. 빼려면 q land a stem\/x --drop "리포 보관됨"/);
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("create")), []);
  // 원격 가지 없음: q land 가 보고 까닭을 남긴다.
  set({ archived: [], gone: ["stem/x"] });
  assert.match(failText(() => w.q(["land", "a", "stem/x"])), /stem\/x 는 원격 가지 없음\. PR 을 열지 않았다/);
  st = lsStem(w, "stem/x");
  assert.deepEqual([st.exportable, st.blocked], [false, "원격 가지 없음"]);
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("create")), []);
  // 빼면 막힌 줄기도 q brief 에서 빠진다.
  w.q(["land", "a", "stem/x", "--drop", "원격 가지 없음"]);
  assert.equal(JSON.parse(w.q(["brief", "--json"])).stems, undefined);
  assert.match(failText(() => w.q(["land", "a", "stem/x"])), /stem\/x 는 뺀 줄기다/);
  // 풀리고(가지가 다시 있다) 새 카드가 끝나면 q land 가 PR 을 열고 막힘 기록을 지운다.
  set({ gone: [] });
  stemDone(w, "stem/x", "로그아웃");
  assert.match(w.q(["land", "a", "stem/x"]), /PR 을 열었다/);
  assert.equal(stemLog(w)["stem/x"], undefined);
});

test("520 tick 은 막힌 줄기가 풀리면 막힘 기록을 지운다", () => {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const set = (c) => { const s = g.read(); Object.assign(s, c); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  stemDone(w, "stem/x");
  set({ gone: ["stem/x"] });
  w.q(["tick", "--json"], "", { Q_AUTO: "1" });
  assert.equal(lsStem(w, "stem/x").blocked, "원격 가지 없음");
  set({ gone: [] });
  fs.rmSync(path.join(w.env.Q_HOME, "a", ".run", "stem-check.json"));   // 10분 간격을 건너뛴다
  w.q(["tick", "--json"], "", { Q_AUTO: "1" });
  const st = lsStem(w, "stem/x");
  assert.deepEqual([st.exportable, st.blocked], [true, undefined]);
});

test("520 gh pr create 가 실패하면 그 문구가 줄기 기록에 남고 q brief 에 보인다. 열면 지운다", () => {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const set = (c) => { const s = g.read(); Object.assign(s, c); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  stemDone(w, "stem/x");
  set({ create_fail: ["z/r"] });
  assert.match(failText(() => w.q(["land", "a", "stem/x", "--to", "main"])), /PR 을 열지 못했다: create failed/);
  const st = lsStem(w, "stem/x");
  assert.equal(st.exportable, true, "실패한 줄기는 다시 내보낼 수 있다");
  assert.match(st.failed.error, /PR 을 열지 못했다: create failed/);
  assert.equal(stemLog(w)["stem/x"].failed.to, "main");
  assert.match(JSON.parse(w.q(["brief", "--json"])).stems[0].failed.error, /create failed/);
  assert.match(w.q(["brief"]), /내보낼 줄기 1개 \(a\/로그인 · 지난 내보내기 실패: PR 을 열지 못했다: create failed\)/);
  set({ create_fail: [] });
  assert.match(w.q(["land", "a", "stem/x"]), /PR 을 열었다/);
  assert.equal(stemLog(w)["stem/x"], undefined);
});

test("N5 q land --merge 는 줄기 PR 을 승인한 head 로만 스쿼시 머지한다", () => {
  const LAND = "https://github.com/z/r/pull/99";
  const w = setup();
  const g = withGh(w.env, { [LAND]: { url: LAND, state: "OPEN", isDraft: false, headRefName: "batch/x", baseRefName: "main", headRefOid: "abc1234def" } });
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const merges = () => g.read().calls.filter((c) => c.startsWith("merge "));
  assert.match(failText(() => w.q(["land", "a", "batch/x", "--merge", LAND])), /--head 에 주인이 승인한 커밋/);
  assert.match(failText(() => w.q(["land", "a", "batch/y", "--merge", LAND, "--head", "abc1234"])), /PR 의 가지가 batch\/x 이다/);
  assert.match(failText(() => w.q(["land", "a", "batch/x", "--merge", LAND, "--head", "0000000"])), /승인한 head 0000000 뒤에 PR 이 바뀌었다\(지금 abc1234\)/);
  assert.deepEqual(merges(), []);
  assert.match(w.q(["land", "a", "batch/x", "--merge", LAND, "--head", "abc1234"]), /batch\/x → main 스쿼시 머지함/);
  assert.match(merges()[0], new RegExp(`^merge ${LAND} --squash --delete-branch --match-head-commit abc1234def @`));
  assert.match(failText(() => w.q(["land", "a", "batch/x", "--merge", LAND, "--head", "abc1234"])), /열려 있지 않다\(MERGED\)/);
  assert.throws(() => w.q(["land", "a", "batch/x", "--merge", LAND, "--head", "abc1234"], "", { Q_ROLE: "review" }), /검토는/);
});

// ---------- 줄기: 「줄기:」 줄만으로 stem/ 가지가 생긴다 ----------
const stemSpec = (t, topic, more = "") => `# ${t}\n리포: z/r\n줄기: ${topic}\n${more}\n## 완료 조건\n- [ ] 된다\n`;
const baseLineOf = (text) => (text.match(/^기준 브랜치:[ \t]*(\S+)/m) ?? [])[1] ?? null;
test("줄기: 줄만 있는 카드를 q add 하면 파일에 「기준 브랜치: stem/…」 줄이 생긴다. 같은 토픽은 같은 가지, 다른 토픽은 다른 가지다", () => {
  const w = setup();
  w.q(["add", "--queue", "a"], stemSpec("결제 하나", "결제 개편"));
  const text = fs.readFileSync(w.items("a")[0].file, "utf8"), branch = baseLineOf(text);
  assert.match(branch, /^stem\/\S+$/);
  assert.equal(text, `# 결제 하나\n리포: z/r\n줄기: 결제 개편\n기준 브랜치: ${branch}\n\n## 완료 조건\n- [ ] 된다\n`, "줄기 줄 바로 뒤에 서고 본문은 그대로다");
  // 같은 토픽을 나중에, 다른 큐에 또 넣어도 같은 가지다. 카드가 한 장이어도 같다.
  w.q(["add", "--queue", "b"], stemSpec("결제 둘", "결제 개편"));
  assert.equal(baseLineOf(fs.readFileSync(w.items("b")[0].file, "utf8")), branch);
  // 다른 토픽은 다른 가지다.
  w.q(["add", "--queue", "a"], stemSpec("검색 개편", "검색 개편"));
  const other = baseLineOf(fs.readFileSync(w.items("a")[1].file, "utf8"));
  assert.match(other, /^stem\/\S+$/);
  assert.notEqual(other, branch);
  // git 이 싫어하는 글자(공백·..·끝 .lock·!)는 가지 이름에 넣지 않는다.
  w.q(["add", "--queue", "a"], stemSpec("점 두 개", "결제..개편 !!"));
  const odd = baseLineOf(fs.readFileSync(w.items("a")[2].file, "utf8"));
  assert.match(odd, /^stem\/\S+$/);
  assert.doesNotMatch(odd, /\.\.|!|\s/);
});

test("줄기: 「기준 브랜치:」 줄이 이미 있는 카드와 「줄기:」 줄이 없는 카드는 q add 가 파일을 바꾸지 않는다", () => {
  const w = setup();
  const withBase = `# 이미 정한 카드\n리포: z/r\n기준 브랜치: release/x\n줄기: 결제 개편\n\n## 완료 조건\n- [ ] 된다\n`;
  w.q(["add", "--queue", "a"], withBase);
  assert.equal(fs.readFileSync(w.items("a")[0].file, "utf8"), withBase);
  const plain = spec("줄기 없는 카드");
  w.q(["add", "--queue", "a"], plain);
  assert.equal(fs.readFileSync(w.items("a")[1].file, "utf8"), plain);
});

// 리뷰(openai-codex/gpt-6.1-sol)가 짚은 다섯 군데
test("N1 리뷰: 넘긴 뒤 같은 결과에 새 검토가 주의를 다시 달면 다시 넘겨야 한다. ack 뒤 다시 확인함을 남겨도 ack 는 이어진다", () => {
  const w = checkCard();
  const { q, rec, g } = w;
  q(["note", "a/010"], CAUTION2);
  q(["check", "a/010", "확인함", "봤다", "--ack", "실호출은 배포 전에 돌린다"]);
  q(["check", "a/010", "확인함", "한 번 더 봤다"]);
  assert.deepEqual([rec().check.memo, rec().check.ack], ["한 번 더 봤다", "실호출은 배포 전에 돌린다"], "다시 확인해도 ack 가 남는다");
  q(["pr", "a/010", "--run", "--method", "squash"], "", { Q_FROM: "chief" });
  assert.equal(g.read().calls.filter((c) => c.startsWith("merge ")).length, 1, "이어진 ack 로 머지한다");
  const w2 = checkCard();
  w2.q(["note", "a/010"], CAUTION2);
  w2.q(["check", "a/010", "확인함", "봤다", "--ack", "넘김"]);
  w2.q(["note", "a/010"], CAUTION2.replace("402 로", "다시 402 로"));
  assert.match(failText(() => w2.q(["check", "a/010", "확인함", "봤다"])), /주의 2/, "새 판정은 새로 넘긴다");
  assert.match(failText(() => w2.q(["pr", "a/010", "--run"])), /다시 402/);
});

test("N2 리뷰: done_at 이 없는 옛 끝 카드도 말을 걸어 나에게로 돌아올 때 끝난 때를 남겨 뒤 카드를 막지 않는다", () => {
  const { q, env, fake, finish, items } = setup();
  q(["add", "--queue", "a"], spec("옛 선행"));
  q(["add", "--queue", "a"], specAfter("뒤 카드", "010"));
  q(["tick"]);
  q(["done"], "결과", { Q_QUEUE: "a", Q_ITEM: "010" });
  finish(fake().runs[0].t);
  q(["ok", "a/010"]);
  const rp = path.join(env.Q_HOME, "a", ".run", "010.json");
  const r = JSON.parse(fs.readFileSync(rp, "utf8")); delete r.done_at; fs.writeFileSync(rp, JSON.stringify(r));
  q(["say", "a/010", "어떻게됨"]);
  assert.equal(items("a").find((i) => i.id === "010").state, "inbox");
  assert.equal(typeof JSON.parse(fs.readFileSync(rp, "utf8")).done_at, "number");
  q(["tick"]);
  assert.equal(items("a").find((i) => i.id === "020").running, true, "선행이 끝난 것으로 보고 뜬다");
});

test("N4 리뷰: 두 번째로 결과 없이 멈춰 질문으로 가도 그때 붙인 주인 답은 읽지 않은 답으로 남는다", () => {
  const { q, fake, finish } = setup();
  q(["add", "--queue", "a"], spec("멈추는 일"));
  q(["tick"]);
  finish(fake().runs[0].t);
  q(["tick"]);
  q(["say", "a/010", "이 방법으로 해"], "", { Q_FROM: "owner" });
  finish(fake().runs[1].t);
  const out = JSON.parse(q(["tick", "--json"]))[0];
  assert.deepEqual(out.stopped, ["010"]);
  assert.match(failText(() => q(["say", "a/010", "다른 방법"], "", { Q_FROM: "chief" })), /주인: 이 방법으로 해/);
});

test("N5 리뷰: 워크트리만 있는 결과의 「푸시·PR 올리기」도 기준 브랜치로 PR 을 연다", () => {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const g0 = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const origin = path.join(w.dir, "origin.git"), wt = path.join(w.dir, "wt");
  g0(["init", "-q", "--bare", "-b", "main", origin], w.dir);
  g0(["clone", "-q", origin, wt], w.dir);
  g0(["checkout", "-q", "-b", "feat"], wt);
  g0(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "feat"], wt);
  for (const s of ["todo", "inbox", "done", ".run"]) fs.mkdirSync(path.join(w.env.Q_HOME, "a", s), { recursive: true });
  fs.writeFileSync(path.join(w.env.Q_HOME, "a", "inbox", "010-c.md"), `# 줄기 카드\n\n## 결과 · 2026-12-03 10:00\n\n됐다\n워크트리: ${wt}\n\n리포: z/r\n기준 브랜치: release/x\n\n## 완료 조건\n- [ ] 된다\n`);
  assert.equal(JSON.parse(w.q(["pr", "a/010", "--json"])).action, "push_pr");
  w.q(["pr", "a/010", "--run"]);
  assert.match(g.read().calls.find((c) => c.startsWith("create")), /^create --fill --base release\/x$/);
});

// ---------- 관제판 묶음 토픽(dotagents/040) ----------
// 스펙 「줄기: <토픽>」 줄로 카드를 묶고, 묶음 머리줄에 토픽·장수·정할 것·하는 중을 쓴다. 카드 줄 번호 뒤에는 「하는 중 N분」·「NNN 기다림」이다.
// 카드 파일의 「리포:」 줄 뒤에 줄을 더한다(줄기·선행).
function withLines(file, lines) { fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^(리포: .*)$/m, `$1\n${lines}`)); return file; }
const plainOf = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const groupText = (out) => { const ls = plainOf(out).split("\n"), i = ls.findIndex((l) => /^큐 \d+$/.test(l)); if (i < 0) return []; const j = ls.findIndex((l, k) => k > i && !/^[▾│]/.test(l)); return ls.slice(i, j < 0 ? undefined : j); };
// 하는 중 카드: 일꾼 기록과 떠 있는 터미널.
function working(w, h, q, id, mins = 3) {
  const t = `tw${id}`;
  w.run(h, q, id, { session: `q-${q}-${id}`, terminal: t }, { terminal: t, started: Date.now() - mins * 60e3 - 5e3 });
  w.hcTerm(t, { state: "live", created_ms: Date.now() - mins * 60e3 });
}

const T40 = Date.parse("2026-12-06T18:00:00+09:00");
const it40 = (o) => it0({ mtime: T40 - 600e3, at: T40 - 600e3, prereq: [], from: [], ...o });
test("040 묶음 토픽: 같은 「줄기:」 카드 3장은 선행 없이 큐 묶음 안의 한 작은 묶음이고 머리줄이 「▾ <토픽> · 3장 · 하는 중 1」이다. 정할 것이 0이면 쓰지 않는다", () => {
  const w = watchSetup();
  const h = w.home();
  withLines(card(h, "a", "todo", "010", { top: null, title: "메모 이미지 붙이기" }), "줄기: mock 피드백 보드");
  withLines(card(h, "a", "todo", "030", { top: null, title: "트랙패드 판 이동" }), "줄기: mock 피드백 보드");
  withLines(card(h, "a", "todo", "070", { top: null, title: "도크 인덱스 메모" }), "줄기: mock 피드백 보드\n선행: 030");
  card(h, "a", "todo", "090", { top: null, title: "토픽 없는 카드" });
  working(w, h, "a", "030");
  const g = groupText(w.text(["--no-color"]));
  assert.deepEqual(g, [
    "큐 1",
    "▾ a · 4장 · 하는 중 1",
    "│ ▾ mock 피드백 보드 · 3장 · 하는 중 1",
    "│ │ ● 메모 이미지 붙이기   010",
    "│ │ ● 트랙패드 판 이동     030  하는 중 3분",
    "│ │ ●  └ 도크 인덱스 메모  070  030 기다림",
    "│ ● 토픽 없는 카드         090",
  ], g.join("\n"));
  const m = w.watch();
  assert.equal(m.groups.length, 1);
  assert.deepEqual({ ...m.groups[0], cards: m.groups[0].cards.map((c) => [c.id, c.depth, c.tail]) }, {
    machine: SELF, queue: "a", topic: "mock 피드백 보드", by: "topic", name: "010·030", count: 3, decide: 0, working: 1,
    cards: [["010", 0, null], ["030", 0, "하는 중 3분"], ["070", 1, "030 기다림"]] });
  assert.deepEqual(m.queues[0].rows.map((r) => (r.type === "group" ? `▾${r.topic}` : `${r.level}${r.depth}${r.id}`)), ["▾mock 피드백 보드", "20010", "20030", "21070", "10090"]);
});

test("040 묶음 토픽: 토픽 없는 선행 묶음의 머리줄은 맨 위 카드의 짧은 이름이고, 정할 것이 1 이상이면 「정할 것 N」이 있다", () => {
  const w = watchSetup();
  const h = w.home();
  card(h, "a", "inbox", "030", { top: "질문", title: "트랙패드 판 이동", body: "### 고르기\n어느 쪽?\n- A: 하나\n- B: 둘" });
  withLines(card(h, "a", "todo", "070", { top: null, title: "도크 인덱스 메모" }), "선행: 030");
  const out = groupText(w.text(["--no-color"]));
  assert.equal(out[1], "▾ a · 2장 · 내 차례 1", out.join("\n"));
  assert.equal(out[2], "│ ▾ 트랙패드 판 이동 · 2장 · 정할 것 1");
  assert.match(out[4], /^│ │ ●  └ 도크 인덱스 메모 +070  030 기다림$/);
  const m = w.watch();
  assert.deepEqual([m.groups[0].topic, m.groups[0].by, m.groups[0].decide], ["트랙패드 판 이동", "lineage", 1]);
});

test("040 큐 묶음: 두 큐 카드가 섞여 있어도 큐별 묶음으로 나뉘고 묶음 안은 번호순이다. 급한 카드가 있는 큐가 위다", () => {
  const w = watchSetup();
  const h = w.home();
  // 무리 순서로는 b/020(질문) → a/050(하는 중) → b/010 → a/030 → a/040 순이다. 큐 묶음은 b 가 위이고 안은 번호순이다.
  card(h, "a", "todo", "050", { top: null, title: "에이 오십" });
  card(h, "a", "todo", "030", { top: null, title: "에이 삼십" });
  withLines(card(h, "a", "todo", "040", { top: null, title: "에이 사십" }), "선행: 050");
  card(h, "b", "inbox", "020", { top: "질문", title: "비 이십", body: "### 고르기\n어느 쪽?\n- A: 하나\n- B: 둘" });
  card(h, "b", "todo", "010", { top: null, title: "비 십" });
  working(w, h, "a", "050");
  const g = groupText(w.text(["--no-color"]));
  assert.deepEqual(g, [
    "큐 2",
    "▾ b · 2장 · 내 차례 1",
    "│ ● 비 십           010",
    "│ ● 비 이십         020",
    "▾ a · 3장 · 하는 중 1",
    "│ ● 에이 삼십       030",
    "│ ▾ 에이 오십 · 2장 · 하는 중 1",
    "│ │ ● 에이 오십     050  하는 중 3분",
    "│ │ ●  └ 에이 사십  040  050 기다림",
  ], g.join("\n"));
  const m = w.watch();
  assert.deepEqual(m.queues.map((q) => [q.queue, q.count, q.mine, q.working, q.rows.map((r) => r.id)]),
    [["b", 2, 1, 0, ["010", "020"]], ["a", 3, 0, 1, ["030", undefined, "050", "040"]]]);
});

test("040 큐 묶음: 다른 큐의 같은 번호(mock/040·dotagents/040)는 각자 큐 묶음 안에만 나온다. 큐 머리줄의 장수·내 차례·하는 중 수가 맞다", async () => {
  const w = watchSetup();
  const h = w.home();
  card(h, "mock", "inbox", "040", { title: "모크 사십", body: `${OK_BODY}\nPR: https://github.com/z/mock/pull/4` });
  card(h, "mock", "todo", "010", { top: null, title: "모크 십" });
  card(h, "dotagents", "todo", "040", { top: null, title: "에이전트 사십" });
  card(h, "dotagents", "inbox", "020", { top: "질문", title: "에이전트 이십", body: "### 고르기\n어느 쪽?\n- A: 하나\n- B: 둘" });
  card(h, "dotagents", "todo", "060", { top: null, title: "에이전트 육십" });
  working(w, h, "dotagents", "040");
  working(w, h, "mock", "010", 7);
  const g = groupText(w.text(["--no-color"]));
  const at = (q) => g.findIndex((l) => l.startsWith(`▾ ${q} `));
  const block = (q) => g.slice(at(q) + 1).filter((_, i, a) => a.slice(0, i + 1).every((l) => l.startsWith("│")));
  assert.equal(g[at("mock")], "▾ mock · 2장 · 내 차례 1 · 하는 중 1", g.join("\n"));
  assert.equal(g[at("dotagents")], "▾ dotagents · 3장 · 내 차례 1 · 하는 중 1");
  assert.deepEqual(block("mock").map((l) => l.match(/ (\d{3})(?:  |$)/)[1]), ["010", "040"]);
  assert.deepEqual(block("dotagents").map((l) => l.match(/ (\d{3})(?:  |$)/)[1]), ["020", "040", "060"]);
  assert.match(block("mock")[1], /모크 사십/);
  assert.match(block("dotagents")[1], /에이전트 사십 +040  하는 중 3분/);
  const m = w.watch();
  assert.deepEqual(m.queues.map((q) => [q.queue, q.count, q.mine, q.working]).sort(), [["dotagents", 3, 1, 1], ["mock", 2, 1, 1]]);
  // 목록·대화 관제판도 같다: 같은 번호 카드는 각자 큐 묶음 안이고, 큐 머리줄에서 Space 로 접고 편다.
  const sc = { at: new Date(T40).toISOString(), self: M1, window: 127, H: 40, read: [{ machine: M1, snap: { cap: 10, queues: [
    { name: "mock", inbox: 1, items: [it40({ state: "inbox", id: "040", title: "모크 사십", kind: "result", top: "결과", result_hash: "h", evidence: "ok" }), it40({ state: "todo", id: "010", title: "모크 십" })] },
    { name: "dotagents", inbox: 0, items: [it40({ state: "todo", id: "040", title: "에이전트 사십", live: true, running: true, since: T40 - 60e3 })] }] } },
    { machine: "m2", snap: { cap: 10, queues: [{ name: "mock", inbox: 0, items: [it40({ state: "todo", id: "040", title: "먼 모크 사십" })] }] } }] };
  const B = await boardOf(sc);
  const left = panes(B).map((x) => x.left).filter(Boolean);
  assert.deepEqual(left.slice(1, 8), [
    " ▾ mock · 2장 · 내 차례 1",
    " │ ● 모크 십  010",
    " │ ● 모크 사십  040",
    " ▾ dotagents · 1장 · 하는 중 1",
    " │ ● 에이전트 사십  040  하는 중 1분",
    " ▾ mock · m2 · 1장",
    " │ ● 먼 모크 사십  040 · m2",
  ], left.join("\n"));
  const qk = `queue|${M1}|mock`;
  const F = await boardOf(sc, { pick: qk, keys: [" "] });
  assert.deepEqual(F.b.list().rows.map((r) => r.key).slice(0, 2), [qk, `queue|${M1}|dotagents`], "접으면 머리줄만 남는다");
  assert.ok(panes(F).some((x) => x.left === " ▸ mock · 2장 · 내 차례 1"));
  assert.match(F.plain.at(-1), /Space 펴기/);
  const U = await boardOf(sc, { pick: qk, keys: [" ", " "] });
  assert.equal(U.b.list().rows.length, B.b.list().rows.length);
  // 큐 머리줄을 열면 모달 첫 줄이 큐 머리줄 글이다.
  const FO = await boardOf(sc, { pick: qk, keys: [" ", "enter"] });
  assert.equal(modalOf(FO)[0].trimEnd(), "mock · 2장 · 내 차례 1");
});

test("040 묶음 토픽: 토픽 카드가 1장뿐이면 묶지 않고, 다른 토픽 카드와는 선행이 있어도 묶지 않는다", () => {
  const w = watchSetup();
  const h = w.home();
  withLines(card(h, "a", "todo", "010", { top: null }), "줄기: 하나뿐");
  withLines(card(h, "a", "todo", "020", { top: null }), "줄기: 둘\n선행: 010");
  withLines(card(h, "a", "todo", "030", { top: null }), "줄기: 둘");
  const m = w.watch();
  assert.deepEqual(m.groups.map((g) => [g.topic, g.cards.map((c) => c.id)]), [["둘", ["020", "030"]]]);
  assert.equal(m.groups[0].cards.find((c) => c.id === "020").tail, "010 기다림", "다른 묶음의 선행도 줄에는 보인다");
});

test("040 묶음 토픽: --width 80 에서 묶음 줄이 80칸을 넘지 않고 짧은 이름과 토픽을 먼저 줄인다", () => {
  const w = watchSetup();
  const h = w.home();
  const long = "가족 계정이 초대로 들어오고 지출 알림을 나눠 받는다 그리고 아주 긴 제목이 이어진다";
  for (const id of ["010", "020", "030"]) withLines(card(h, "a", "todo", id, { top: null, title: `${long} ${id}` }), `줄기: ${long} 토픽도 길다\n${id === "030" ? "선행: 020" : ""}`);
  working(w, h, "a", "020", 125);
  const out = w.q(["watch", "--once", "--width", "80", "--color"]);
  for (const l of out.replace(/\n$/, "").split("\n")) assert.ok(cols(l) <= 80, `${cols(l)}칸: ${l}`);
  const g = groupText(out);
  assert.equal(g[1], "▾ a · 3장 · 하는 중 1", g.join("\n"));
  assert.match(g[2], /^│ ▾ 가족 계정이.*… · 3장 · 하는 중 1$/);
  assert.match(g[4], /^│ │ ● 가족 계정이.*… +020  하는 중 125분$/);
  assert.match(g[5], /^│ │ ●  └ 가족 계정이.*… +030  020 기다림$/);
});

// 목록·대화 관제판(tui.mjs). 같은 카드를 장면 값으로 그린다.
const SCENE40 = { at: new Date(T40).toISOString(), self: M1, window: 127, H: 40, read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "dotagents", inbox: 1, items: [
  it40({ state: "todo", id: "010", title: "메모 이미지 붙이기", topic: "mock 피드백 보드", live: true, running: true, since: T40 - 3 * 60e3 }),
  it40({ state: "todo", id: "030", title: "트랙패드 판 이동", topic: "mock 피드백 보드", live: true, running: true, since: T40 - 3 * 60e3 }),
  it40({ state: "todo", id: "070", title: "도크 인덱스 메모", topic: "mock 피드백 보드", prereq: ["030"], waiting_on: ["030"] }),
  it40({ state: "inbox", id: "080", title: "다른 결과", kind: "result", top: "결과", result_hash: "h", evidence: "ok" }),
] }] } }] };

test("040 관제판 목록: 토픽 묶음 머리줄 「▾ mock 피드백 보드 · 3장 · 하는 중 2」, 줄 번호 뒤 「하는 중 3분」·「030 기다림」, 머리줄을 열면 모달 첫 줄이 토픽이다", async () => {
  const pick = `line|${M1}|dotagents|topic:mock 피드백 보드`;
  const L = await boardOf(SCENE40, { pick });
  const left = panes(L).map((x) => x.left);
  const at = left.findIndex((l) => l.includes("▾"));
  assert.deepEqual(left.slice(at, at + 6), [
    " ▾ dotagents · 4장 · 내 차례 1 · 하는 중 2",
    " │ ▾ mock 피드백 보드 · 3장 · 하는 중 2",
    " │ │ ● 메모 이미지 붙이기  010  하는 중 3분",
    " │ │ ● 트랙패드 판 이동  030  하는 중 3분",
    " │ │ ●  └ 도크 인덱스 메모  070  030 기다림",
    " │ ● 다른 결과  080",
  ], left.join("\n"));
  assert.match(modalOf(await boardOf(SCENE40, { pick, keys: ["enter"] }))[0], /^mock 피드백 보드 · dotagents 카드 3장 · 같은 「줄기:」 줄로 묶었다/);
  // 31칸 창(목록 30칸): 어느 줄도 넘치지 않고 이름을 먼저 줄인다.
  const N = await boardOf(SCENE40, { W: 31, H: 30 });
  for (const l of N.screen) assert.ok(cols(l) <= 31, `${cols(l)}칸: ${plainOf(l)}`);
  // 목록이 30칸이면 꼬리보다 이름을 먼저 지킨다: 이름이 8칸(한글 네 글자) 아래로 줄면 꼬리를 「3분」으로 줄이거나 뺀다(dotagents/040 주인 답 23:43).
  const left80 = N.plain.map((l) => l.trimEnd());
  const r80 = (id) => left80.find((l) => new RegExp(` ${id}(  |$)`).test(l));
  assert.match(r80("070"), /^ │ │ ● {2}└ 도크 인덱스… +070$/, left80.join("\n"));
  assert.match(r80("010"), /^ │ │ ● 메모 이미\S*… +010 {2}3분$/, left80.join("\n"));
  assert.match(r80("030"), /^ │ │ ● 트랙패드 \S*… +030 {2}3분$/);
  for (const id of ["010", "030", "070"]) assert.ok(cols(r80(id).replace(/^ (│ )+● +(└ )?/, "").replace(/ +\d{3}.*$/, "")) >= 8, `${id} 이름 8칸 이상`);
  const { shortTail } = await import("./tui.mjs");
  assert.deepEqual(["하는 중 12분", "하는 중", "030·040 기다림"].map(shortTail), ["12분", "…", "↑030·040"]);
});

// ---------- 크루즈 ----------
// 검토가 주의 줄에 붙인 꼬리표([고침]·[결정]·[통합])대로 러너가 정해진 처리를 한다. Q_CRUISE=0 이면 지금과 같다.
const CRUISE_HEAD = "abc1234def5678", CH7 = CRUISE_HEAD.slice(0, 7);
const CI_OK = [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }, { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }];
function cruiseSetup(prs, { base = "batch/x" } = {}) {
  const w = setup();
  const g = withGh(w.env, prs);
  Object.assign(w.env, { Q_AUTO: "1", Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH, Q_PI_SESSIONS: path.join(w.dir, "sessions") });
  const set = (url, c) => { const s = g.read(); Object.assign((s.prs[url] ??= {}), c); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  const caps = path.join(w.dir, "captures");
  fs.mkdirSync(caps, { recursive: true });
  const capture = (name, last = "exit 0") => { const f = path.join(caps, name); fs.writeFileSync(f, `# tests 1\n${last}\n`); return f; };
  const card = (t, b = base) => `# ${t}\n리포: example/sample-project\n${b ? `기준 브랜치: ${b}\n` : ""}\n## 완료 조건\n- [ ] 된다\n`;
  // 할 일 카드를 띄우고 일꾼이 결과를 낸 뒤 끝난다.
  const result = (body, id = "010", b = base) => {
    w.q(["add", "--queue", "a"], card(`일 ${id}`, b));
    w.q(["tick"]);
    const run = w.fake().runs.find((r) => r.labels.includes(`q.item=${id}`) && !role(r));
    w.q(["done"], body, { Q_QUEUE: "a", Q_ITEM: id });
    w.finish(run.t);
    return run;
  };
  return { ...w, g, set, capture, result,
    tick: () => JSON.parse(w.q(["tick", "--json"]))[0],
    brief: () => JSON.parse(w.q(["brief", "--json"])),
    rec: (id = "010") => JSON.parse(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", `${id}.json`), "utf8")),
    note: (text, id = "010") => w.q(["note", `a/${id}`], text) };
}
const BATCH35 = () => ({ [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: CRUISE_HEAD, baseRefName: "batch/x", checks: CI_OK } });
const cbody = (cap) => ["됐다", "못 한 것 없음", `PR: ${URL35}`, ...(cap ? [`시험: ${cap}`] : []), "완료 조건:", "- [x] 된다 · 시험 통과"].join("\n");

test("크루즈 ① 주의 없음·증거·CI 초록인 배치 카드는 러너가 확인함을 기록하고 배치 가지에 머지한 뒤 배치 PR 을 연다", () => {
  const w = cruiseSetup(BATCH35());
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  const out = w.tick();
  assert.deepEqual(out.cruise_check, ["010"]);
  const ck = w.rec().check;
  assert.deepEqual([ck.verdict, ck.head], ["확인함", CRUISE_HEAD]);
  assert.match(ck.memo, /주의 없음/);
  assert.match(ck.memo, /CI 초록/);
  const merges = w.g.read().calls.filter((c) => c.startsWith("merge "));
  assert.equal(merges.length, 1);
  assert.match(merges[0], new RegExp(`^merge ${URL35} --squash --delete-branch --match-head-commit ${CRUISE_HEAD} @`));
  assert.deepEqual(out.cruise_merge, ["010"]);
  assert.equal(w.items("a").find((x) => x.id === "010").state, "done", "배치 가지에 머지한 카드는 끝으로 간다");
  // 러너는 줄기 PR 을 열지 않는다. 카드가 모두 끝나면 q brief·관제판에 「내보낼 수 있음」으로 보이고,
  // 주인이 관제판 줄기 머리줄에서 내보내기 키(x → q land)를 눌렀을 때만 PR 이 열린다(dotagents/100).
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("create")), [], "러너는 PR 을 열지 않는다");
  assert.equal(out.cruise_land, undefined, JSON.stringify(out));
  assert.deepEqual(w.brief().stems.map((s) => [s.queue, s.branch, s.topic, s.count]), [["a", "batch/x", "일 010", 1]]);
  assert.match(w.q(["brief"]), /내보낼 줄기 1개 \(a\/일 010\) · 관제판 줄기 머리줄에서 x 로 내보낸다/);
  assert.match(w.q(["land", "a", "batch/x"]), /PR 을 열었다: https:\/\/github\.com\/z\/r\/pull\/99/);
  const create = w.g.read().calls.filter((c) => c.startsWith("create"));
  assert.equal(create.length, 1);
  assert.match(create[0], /--repo example\/sample-project --base main --head batch\/x/);
  const did = w.brief().auto_rows.map((r) => r.did).join(" | ");
  assert.match(did, /확인함 기록/);
  assert.match(did, /배치 가지에 머지함 batch\/x/);
  assert.doesNotMatch(did, /PR 올림/, "러너는 줄기 PR 을 열지 않는다");
  // 같은 일을 다시 하지 않는다.
  w.tick();
  assert.equal(w.g.read().calls.filter((c) => c.startsWith("merge ")).length, 1);
  assert.equal(w.g.read().calls.filter((c) => c.startsWith("create")).length, 1);
  // 배치 PR 은 「나에게」 결과 카드로 온다. 검토·크루즈가 건너뛰고, 주인이 m(q pr --run)으로 그 head 에 스쿼시 머지한다.
  const LAND = "https://github.com/z/r/pull/99";
  const land = w.items("a").find((x) => x.id !== "010");
  assert.deepEqual([land.state, land.kind, land.pr], ["inbox", "result", LAND]);
  assert.match(fs.readFileSync(land.file, "utf8"), /^배치 PR: batch\/x$/m);
  assert.equal(w.tick().cruise_chief, undefined);
  w.set(LAND, { number: 99, url: LAND, isDraft: false, state: "OPEN", title: "batch → main", headRefOid: "beef123456", headRefName: "batch/x", baseRefName: "main", checks: CI_OK });
  assert.equal(JSON.parse(w.q(["pr", `a/${land.id}`, "--json"])).action, "merge");
  w.q(["pr", `a/${land.id}`, "--run", "--head", "beef123456"]);
  assert.match(w.g.read().calls.filter((c) => c.startsWith("merge ")).at(-1), new RegExp(`^merge ${LAND} --squash --delete-branch --match-head-commit beef123456 @`));
  assert.equal(w.items("a").find((x) => x.id === land.id).state, "done");
});

test("크루즈 ①-2 확인함인 배치 카드의 PR 이 충돌이면 머지하지 않고 틱은 끝까지 돈다", () => {
  const w = cruiseSetup({ [URL35]: { ...BATCH35()[URL35], mergeStateStatus: "DIRTY" } });
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  const out = w.tick();
  assert.deepEqual(out.cruise_check, ["010"]);
  assert.match(out.cruise_error?.[0] ?? "", /^010: .*충돌/, JSON.stringify(out));
  assert.equal(w.g.read().calls.filter((c) => c.startsWith("merge ")).length, 0);
  assert.equal(w.items("a").find((x) => x.id === "010").state, "inbox");
  assert.equal(fs.existsSync(path.join(w.env.Q_HOME, "a", ".run", "lock")), false, "큐 잠금이 남지 않는다");
  // 충돌이 풀리면 다음 틱에 머지한다.
  w.set(URL35, { mergeStateStatus: "CLEAN" });
  assert.deepEqual(w.tick().cruise_merge, ["010"]);
});

test("크루즈 ①-2′ 확인함이 붙어 러너가 머지할 줄기 카드는 runner_next=merge 라 dotOf 가 me 가 아니다. 머지가 막히면 me 다 (dotagents/460)", async () => {
  const { dotOf } = await import("../q2/sidebar.mjs");
  const w = cruiseSetup({ [URL35]: { ...BATCH35()[URL35], mergeStateStatus: "DIRTY" } });
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.tick(); // 일꾼 기록을 거둔다. 검토 판정이 없어 크루즈는 아무것도 안 한다
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  w.q(["check", "a/010", "확인함", "봤다"]);
  const gap = w.items("a")[0];
  assert.deepEqual([gap.runner_next, dotOf(gap)], ["merge", "wait"], "다음 tick 에 러너가 줄기 가지로 머지한다");
  w.env.Q_AUTO = "0";
  assert.deepEqual([w.items("a")[0].runner_next, dotOf(w.items("a")[0])], [null, "me"], "Q_AUTO=0 이면 주인 차례");
  w.env.Q_AUTO = "1";
  const out = w.tick();
  assert.match(out.cruise_error?.[0] ?? "", /^010: .*충돌/, JSON.stringify(out));
  const stuck = w.items("a")[0];
  assert.match(w.rec().merge_error.why, /충돌/);
  assert.deepEqual([stuck.state, stuck.runner_next, dotOf(stuck)], ["inbox", null, "me"], "머지가 막히면 주인 차례");
  w.set(URL35, { mergeStateStatus: "CLEAN" });
  assert.deepEqual(w.tick().cruise_merge, ["010"]);
  assert.equal(w.rec().merge_error, undefined, "머지하면 지운다");
});

test("크루즈 ①-2″ 대화로만 답하고 끝난 실행이 남은 확인함 줄기 카드도 runner_next=merge 다 (dotagents/460)", async () => {
  const { dotOf } = await import("../q2/sidebar.mjs");
  const w = cruiseSetup(BATCH35());
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.tick();
  w.q(["say", "a/010", "이거 왜 그래?"]);
  const talk = w.fake().runs.at(-1);
  assert.equal(role(talk), "talk");
  nowSession(w.dir, sid(talk), "주인이 말을 걸었다.", { text: "그렇게 정했다." });
  w.finish(talk.t);
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  w.q(["check", "a/010", "확인함", "봤다"]);
  const it = w.items("a")[0];
  assert.deepEqual([it.runner_next, dotOf(it)], ["merge", "wait"]);
  assert.deepEqual(w.tick().cruise_merge, ["010"]);
});

test("크루즈 ①-3 확인함인 stem/ 줄기 카드는 그 줄기 가지로 머지를 한 번 부르고 끝으로 간다", () => {
  const branch = "stem/결제-개편";
  const w = cruiseSetup({ [URL35]: { ...BATCH35()[URL35], baseRefName: branch } }, { base: branch });
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  const out = w.tick();
  const merges = w.g.read().calls.filter((c) => c.startsWith("merge "));
  assert.equal(merges.length, 1, JSON.stringify(out));
  assert.match(merges[0], new RegExp(`^merge ${URL35} --squash --delete-branch --match-head-commit ${CRUISE_HEAD} @`));
  assert.deepEqual(out.cruise_merge, ["010"]);
  assert.equal(w.items("a").find((x) => x.id === "010").state, "done", "줄기 가지에 머지한 카드는 끝으로 간다");
  assert.match(w.brief().auto_rows.map((r) => r.did).join(" | "), /줄기 가지에 머지함 stem\/결제-개편/);
  assert.deepEqual(out.cruise_ask, undefined, "[통합] 주의가 없어 묻지 않는다");
  // 줄기 PR 카드는 주인이 내보낼 때(q land) 「나에게」에 오고, 제목과 표시 줄이 「배치」가 아니라 「줄기」다.
  w.q(["land", "a", branch]);
  const land = w.items("a").find((x) => x.id !== "010");
  assert.equal(land.state, "inbox");
  assert.match(land.title, /^줄기 stem\/결제-개편 를 main 에 넣는다$/);
  const landText = fs.readFileSync(land.file, "utf8");
  assert.match(landText, /^줄기 PR: stem\/결제-개편$/m);
  assert.doesNotMatch(landText, /배치/);
  // 그 카드는 줄기 PR 카드로 세어 검토·크루즈를 건너뛴다.
  assert.equal(w.tick().cruise_check, undefined);
});

test("크루즈 ② [고침]만 있는 카드는 q say 로 돌려보내고, 같은 카드에 3번째는 주인에게 질문으로 올린다", () => {
  const w = cruiseSetup(BATCH35());
  const cap = () => w.capture(`010-test-q-${CH7}.txt`);
  const caution = "판정: 주의 1\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n- 주의: [고침] 로그 파일 이름이 스펙과 다르다";
  const first = w.result(cbody(cap()));
  w.note(caution);
  assert.deepEqual(w.tick().cruise_bounce, ["010"]);
  const one = w.fake().runs.at(-1);
  assert.deepEqual([role(one), sid(one)], ["talk", sid(first)], "같은 대화로 돌려보낸다");
  assert.match(one.argv.at(-1), /^러너가 결과를 돌려보냈다\. 큐 a · 번호 010 .*로그 파일 이름이 스펙과 다르다/);
  assert.deepEqual([w.items("a")[0].state, w.items("a")[0].kind], ["inbox", "result"]);
  // 일꾼이 고쳐 새 결과를 내면 또 한 번 보낸다.
  w.q(["done"], `${cbody(cap())}\n- [x] 고쳤다 · 로그`, { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(one.t);
  w.note(caution);
  assert.deepEqual(w.tick().cruise_bounce, ["010"]);
  assert.equal(w.rec().cruise.n, 2);
  const two = w.fake().runs.at(-1);
  // 3번째는 보내지 않고 주인에게 질문으로 올린다.
  w.q(["done"], `${cbody(cap())}\n- [x] 고쳤다 · 로그\n- [x] 또 고쳤다 · 로그`, { Q_QUEUE: "a", Q_ITEM: "010" });
  w.finish(two.t);
  w.note(caution);
  const out = w.tick();
  assert.deepEqual(out.cruise_ask, ["010"]);
  assert.equal(out.cruise_bounce, undefined);
  assert.equal(w.fake().runs.length, 3, "세 번째는 띄우지 않는다");
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.kind], ["inbox", "question"]);
  assert.deepEqual(w.brief().top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 1, "질문"]]);
  assert.match(w.q(["brief"]), /a\/010 일 010 · 주인에게 올림: 고침 주의 3번째/);
});

test("크루즈 ③ [결정]이 섞였거나 꼬리표가 없는 주의 카드는 돌려보내지 않고 자리 1 질문으로 올린다", () => {
  for (const text of ["판정: 주의 2\n- 주의: [고침] 이름이 다르다\n- 주의: [결정] 알림 시간대를 정해야 한다", "판정: 주의 1\n- 주의: 로그가 안 나온다"]) {
    const w = cruiseSetup(BATCH35());
    w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
    w.note(text);
    const out = w.tick();
    assert.deepEqual(out.cruise_bounce, undefined, text);
    assert.deepEqual(out.cruise_ask, ["010"], text);
    assert.equal(w.fake().runs.length, 1, "일꾼을 띄우지 않는다");
    const it = w.items("a")[0];
    assert.deepEqual([it.state, it.kind], ["inbox", "question"], text);
    assert.deepEqual(w.brief().top.map((c) => [`${c.queue}/${c.id}`, c.slot, c.reason]), [["a/010", 1, "질문"]], text);
    assert.equal(w.rec().check, undefined, "확인함을 남기지 않는다");
    assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("merge ")), []);
    // 같은 결과에 두 번 올리지 않는다.
    w.tick();
    assert.equal((fs.readFileSync(it.file, "utf8").match(/^## 질문 · /gm) ?? []).length, 1, text);
  }
});

test("크루즈 ④ 배치가 아닌 카드와 배치 PR 은 자동으로 머지되지 않는다 (gh merge 호출 0회)", () => {
  const LAND = "https://github.com/example/sample-project/pull/77";
  const w = cruiseSetup({ ...BATCH35(), [LAND]: { number: 77, url: LAND, isDraft: false, state: "OPEN", title: "batch → main", headRefOid: "beef123456", headRefName: "batch/x", baseRefName: "main", checks: CI_OK } }, { base: null });
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  const out = w.tick();
  assert.deepEqual(out.cruise_check, ["010"], "확인함까지는 러너가 기록한다");
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("merge ")), [], "머지는 주인 몫이다");
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("create")), []);
  assert.equal(w.items("a")[0].state, "inbox");
});

test("크루즈 ⑧ 러너가 확인함을 쓰지 못한 결과는 결과마다 한 번 chief 봇에 판정을 맡긴다. CI 가 도는 카드와 Q_CHIEF=0 은 맡기지 않는다", () => {
  // PR 이 없는 결과: 확인함을 자동으로 쓸 수 없다.
  const w = cruiseSetup({}, { base: null });
  w.env.Q_CHIEF = "1";
  const { home, calls } = fakeBot(w);
  fs.mkdirSync(home, { recursive: true });
  w.result(["됐다", "못 한 것 없음", "완료 조건:", "- [x] 된다 · 화면 확인"].join("\n"));
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 화면 확인");
  const out = w.tick();
  assert.deepEqual(out.cruise_chief, ["010"]);
  const dms = calls().filter((a) => a[0] === "dm" && a[1] === "chief");
  assert.equal(dms.length, 1);
  assert.deepEqual(dms[0].slice(0, 5), ["dm", "chief", "--from", "runner", "--json"], "러너 이름으로 보낸다. bot 이 chief 창이 아닌 조용한 쓰레드로 전한다");
  assert.match(dms[0][5], /^a\/010 결과를 판정한다\./);
  assert.ok(calls().some((a) => a.join(" ") === "dm flush"), "tick 마다 미뤄 둔 귓속말을 전한다");
  assert.match(w.q(["brief"]), /a\/010 일 010 · chief 봇에 판정 맡김/);
  // 같은 결과는 다시 맡기지 않는다.
  assert.equal(w.tick().cruise_chief, undefined);
  assert.equal(calls().filter((a) => a[0] === "dm" && a[1] === "chief").length, 1);
  // CI 가 도는 PR 카드는 기다린다.
  const v = cruiseSetup({ [URL35]: { ...BATCH35()[URL35], checks: [{ name: "test", status: "IN_PROGRESS" }] } }, { base: null });
  v.env.Q_CHIEF = "1";
  const vb = fakeBot(v);
  fs.mkdirSync(vb.home, { recursive: true });
  v.result(cbody());
  v.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  assert.equal(v.tick().cruise_chief, undefined);
  assert.ok(!fs.existsSync(vb.botLog) || !vb.calls().some((a) => a[1] === "chief"));
  // Q_CHIEF=0 이면 맡기지 않는다.
  const x = cruiseSetup({}, { base: null });
  const xb = fakeBot(x);
  fs.mkdirSync(xb.home, { recursive: true });
  x.result(["됐다", "못 한 것 없음", "완료 조건:", "- [x] 된다 · 화면 확인"].join("\n"));
  x.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 화면 확인");
  assert.equal(x.tick().cruise_chief, undefined);
  assert.ok(!fs.existsSync(xb.botLog));
});

// 완료 조건 줄에 「 · 증거」가 없는 결과. 결과 검사는 지나지만 러너가 확인함을 쓰지 못한다.
const NOPROOF = (cap) => ["됐다", "못 한 것 없음", `PR: ${URL35}`, `시험: ${cap}`, "완료 조건:", "- [x] 된다"].join("\n");

test("크루즈 ⑧-2 chief 판정 맡김은 카드·결과·PR head 마다 한 번이다. tick 3번에 1번, 러너 기록을 잃어도 다시 보내지 않는다", () => {
  // 결과 검사는 지나지만 완료 조건에 증거가 없어 확인함을 자동으로 쓰지 못하는 PR 카드. 시험 출력 이름에 head 두 개가 다 든다.
  const w = cruiseSetup(BATCH35(), { base: null });
  w.env.Q_CHIEF = "1";
  const { home, calls } = fakeBot(w);
  fs.mkdirSync(home, { recursive: true });
  const sent = () => calls().filter((a) => a[0] === "dm" && a[1] === "chief").length;
  w.result(NOPROOF(w.capture(`010-test-q-${CH7}-fed9876.txt`)));
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  for (let i = 0; i < 3; i++) w.tick();
  assert.equal(sent(), 1, "tick 3번에 한 번만 보낸다");
  assert.deepEqual(w.rec().chief_dm.map((a) => a.head), [CRUISE_HEAD], "보낸 결과·head 를 적는다");
  // 다른 기록이 cruise 칸을 덮어도 같은 결과·head 로는 다시 보내지 않는다.
  const rp = path.join(w.env.Q_HOME, "a", ".run", "010.json");
  const { cruise: _drop, ...rest } = w.rec();
  fs.writeFileSync(rp, JSON.stringify(rest));
  w.tick();
  assert.equal(sent(), 1, "cruise 기록을 잃어도 다시 보내지 않는다");
  // 같은 결과라도 PR head 가 바뀌면 그 head 로 한 번 더 맡긴다.
  w.set(URL35, { headRefOid: "fed9876543210" });
  w.tick(); w.tick();
  assert.equal(sent(), 2);
});

test("크루즈 ⑧-3 나에게에 없는 카드와 그 결과·head 에 q check 기록이 있는 카드는 chief 봇에 맡기지 않는다", () => {
  const make = () => {
    const w = cruiseSetup(BATCH35(), { base: null });
    w.env.Q_CHIEF = "1";
    const b = fakeBot(w);
    fs.mkdirSync(b.home, { recursive: true });
    w.result(NOPROOF(w.capture(`010-test-q-${CH7}.txt`)));
    w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
    return { w, sent: () => (fs.existsSync(b.botLog) ? b.calls() : []).filter((a) => a[0] === "dm" && a[1] === "chief").length };
  };
  // 끝으로 간 카드.
  const d = make();
  d.w.q(["ok", "a/010"]);
  for (let i = 0; i < 3; i++) d.w.tick();
  assert.equal(d.sent(), 0, "끝 카드");
  // 이 결과에 판정이 이미 있다.
  const c = make();
  c.w.q(["check", "a/010", "미검증", "head 시험 출력이 없다"]);
  for (let i = 0; i < 3; i++) c.w.tick();
  assert.equal(c.sent(), 0, "같은 결과에 check 기록");
  // 결과는 새로 냈지만 같은 PR head 에 판정이 이미 있다.
  c.w.q(["done"], `${NOPROOF(path.join(c.w.dir, "captures", `010-test-q-${CH7}.txt`))}\n- [x] 또 됐다`, { Q_QUEUE: "a", Q_ITEM: "010" });
  c.w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  for (let i = 0; i < 3; i++) c.w.tick();
  assert.equal(c.sent(), 0, "같은 head 에 check 기록");
});

test("크루즈 ⑤ Q_CRUISE=0 이면 지금과 같다: 확인함·머지·질문을 러너가 하지 않는다", () => {
  const w = cruiseSetup(BATCH35());
  w.env.Q_CRUISE = "0";
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note("판정: 주의 1\n- 주의: [고침] 로그 파일 이름이 스펙과 다르다");
  const out = w.tick();
  for (const k of ["cruise_check", "cruise_bounce", "cruise_ask", "cruise_merge", "cruise_land"]) assert.equal(out[k], undefined, k);
  assert.equal(w.fake().runs.length, 1, "일꾼을 띄우지 않는다");
  assert.deepEqual([w.items("a")[0].kind, w.rec().check], ["result", undefined]);
  const log = fs.existsSync(path.join(w.env.Q_HOME, ".auto.jsonl")) ? fs.readFileSync(path.join(w.env.Q_HOME, ".auto.jsonl"), "utf8") : "";
  assert.doesNotMatch(log, /확인함 기록|주인에게 올림|돌려보냄|머지함|배치/, "크루즈가 한 일이 없다");
  // 확인해도 됨 카드도 그대로 나에게에 남는다.
  const v = cruiseSetup(BATCH35());
  v.env.Q_CRUISE = "0";
  v.result(cbody(v.capture(`010-test-q-${CH7}.txt`)));
  v.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과");
  assert.equal(v.tick().cruise_check, undefined);
  assert.deepEqual([v.items("a")[0].state, v.rec().check], ["inbox", undefined]);
  assert.deepEqual(v.g.read().calls.filter((c) => c.startsWith("merge ")), []);
});

test("크루즈 ⑥ [통합] 주의는 배치 카드면 ack 로 넘겨 확인함으로 기록하고 배치 PR 본문 「통합 시험에서 볼 것」에 더한다", () => {
  const w = cruiseSetup(BATCH35());
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note("판정: 주의 1\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n- 주의: [통합] 실호출은 배포 뒤에 확인한다");
  const out = w.tick();
  assert.equal(out.cruise_ask, undefined, "배치 카드는 주인에게 올리지 않는다");
  assert.deepEqual(out.cruise_check, ["010"]);
  const ck = w.rec().check;
  assert.deepEqual([ck.verdict, ck.ack, ck.acked], ["확인함", "실호출은 배포 뒤에 확인한다", "주의 1"]);
  assert.match(fs.readFileSync(w.items("a").find((x) => x.id === "010").file, "utf8"), /^## 답 · \d{4}-\d\d-\d\d \d\d:\d\d · runner\n\n주의 확인 \(주의 1\): 실호출은 배포 뒤에 확인한다$/m);
  // 줄기 PR 은 러너가 열지 않는다. 주인이 내보내기 키(q land)를 눌러야 열린다.
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("create")), []);
  w.q(["land", "a", "batch/x"]);
  const create = w.g.read().calls.filter((c) => c.startsWith("create"));
  assert.equal(create.length, 1);
  assert.match(create[0], /## 통합 시험에서 볼 것/);
  assert.ok(create[0].includes("- a/010 실호출은 배포 뒤에 확인한다"), create[0]);
  // 배치가 아닌 카드의 [통합] 주의는 주인에게 올린다.
  const v = cruiseSetup(BATCH35(), { base: null });
  v.result(cbody(v.capture(`010-test-q-${CH7}.txt`)));
  v.note("판정: 주의 1\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n- 주의: [통합] 실호출은 배포 뒤에 확인한다");
  const two = v.tick();
  assert.deepEqual(two.cruise_ask, ["010"]);
  assert.equal(v.rec().check, undefined);
  assert.match(v.q(["brief"]), /a\/010 일 010 · 주인에게 올림: 통합 주의/);
});

test("크루즈 ⑦ 주의 줄 없이 판정만 「다시 맡길 것」·「검토 못 함」이면 빈 말로 돌려보내지 않고 바로 자리 1 질문으로 올린다", () => {
  for (const verdict of ["다시 맡길 것", "검토 못 함"]) {
    const w = cruiseSetup(BATCH35());
    w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
    w.note(`판정: ${verdict}`);
    const out = w.tick();
    assert.equal(out.cruise_bounce, undefined, `${verdict}: 돌려보내지 않는다`);
    assert.deepEqual(out.cruise_ask, ["010"], verdict);
    assert.equal(w.fake().runs.length, 1, `${verdict}: 일꾼을 띄우지 않는다`);
    const it = w.items("a")[0];
    assert.deepEqual([it.state, it.kind], ["inbox", "question"], verdict);
    assert.match(it.summary, new RegExp(verdict), "질문에 판정이 보인다");
    assert.equal(w.rec().cruise.n, 0, "돌려보낸 횟수가 늘지 않는다");
    assert.doesNotMatch(w.q(["chat", "a/010"]), /주의 줄: /, "빈 주의 줄을 말하지 않는다");
    assert.deepEqual(w.brief().top.map((c) => [`${c.queue}/${c.id}`, c.slot]), [["a/010", 1]], verdict);
  }
});

// ---------- 같은 카드에 일꾼 둘 막기 ----------
// 예: 러너가 첫 일꾼의 터미널을 읽지 못해(옛 Herdr 창) 죽은 것으로 보고 같은 세션에 「계속」을 띄웠다. 두 일꾼이 같은 워크트리를 덮어썼다.
const termState = (w, t, state) => { const s = w.fake(); if (state == null) delete s.terms[t]; else s.terms[t] = state; fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify(s)); };
const deadPid = () => Number(execFileSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).trim());
const pidFile = (w, session, pid) => { const f = path.join(w.env.Q_HOME, "a", ".run", `${session}.pid`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${pid}\n`); return f; };
const piSession = (w, session, pid) => { const d = path.join(w.env.PI_CODING_AGENT_DIR, "pi-sessions"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${pid}.json`), JSON.stringify({ pid, id: session, file: "/x.jsonl" })); };

test("050 ① term get 이 없는 블록(3)이 아닌 오류를 내면 일꾼이 도는 것으로 보고 「계속」을 띄우지 않는다. 없는 블록이면 잇는다", () => {
  const w = autoSetup();
  w.q(["add", "--queue", "a"], spec("도는 일"));
  w.tick();
  const first = w.fake().runs[0];
  termState(w, first.t, "broken");
  const out = w.tick();
  assert.deepEqual([w.fake().runs.length, out.running], [1, ["010"]], "모르는 오류는 살아 있는 것");
  termState(w, first.t, null);
  w.tick();
  assert.equal(w.fake().runs.length, 2, "없는 블록은 죽은 것이라 잇는다");
  assert.match(w.fake().runs[1].argv.at(-1), /^계속한다/);
});

test("050 ① 답하던 실행의 term get 이 모르는 오류면 잇지 않고, 없는 블록이면 잇는다", () => {
  const w = autoSetup();
  const { first, talk } = talking(w);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  termState(w, talk.t, "broken");
  assert.equal(w.tick().talk_resumed, undefined);
  assert.equal(w.fake().runs.length, 2);
  termState(w, talk.t, null);
  assert.deepEqual(w.tick().talk_resumed, ["010"]);
});

test("050 ② 터미널은 끝났어도 같은 세션의 pi 프로세스(q 가 남긴 pid 파일)가 살아 있으면 「계속」을 띄우지 않는다. 죽으면 잇는다", () => {
  const w = autoSetup();
  w.q(["add", "--queue", "a"], spec("도는 일"));
  w.tick();
  const first = w.fake().runs[0];
  w.finish(first.t);
  pidFile(w, sid(first), process.pid);
  const out = w.tick();
  assert.deepEqual([w.fake().runs.length, out.running], [1, ["010"]]);
  pidFile(w, sid(first), deadPid());
  w.tick();
  assert.equal(w.fake().runs.length, 2);
  assert.match(w.fake().runs[1].argv.at(-1), /^계속한다/);
});

test("050 ② 백엔드 밖에서 띄운 같은 세션의 pi(pi-sessions 기록)가 살아 있으면 답하던 실행을 잇지 않고, 말도 쌓아 둔다", () => {
  const w = autoSetup();
  const { first, talk } = talking(w);
  nowSession(w.dir, sid(first), "주인이 말을 걸었다.", { error: "Request timed out." });
  w.finish(talk.t);
  piSession(w, sid(first), process.pid);
  assert.equal(w.tick().talk_resumed, undefined);
  assert.equal(w.fake().runs.length, 2);
  w.q(["say", "a/010", "하나 더"]);
  assert.equal(w.fake().runs.length, 2, "도는 세션이 있으면 say 도 띄우지 않는다");
  fs.rmSync(path.join(w.env.PI_CODING_AGENT_DIR, "pi-sessions"), { recursive: true });
  w.tick();
  assert.equal(w.fake().runs.length, 3, "세션이 끝나면 쌓인 말로 잇는다");
});

test("050 ② 일꾼은 띄울 때 셸 pid(곧 pi pid)를 .run/<세션>.pid 에 남긴다", () => {
  const { q, fake, env } = setup();
  q(["add", "--queue", "a"], spec("하나"));
  q(["tick"]);
  const r = fake().runs[0];
  const i = r.argv.indexOf("-lic");
  assert.match(r.argv[i + 1], /\$\$/);
  assert.equal(r.argv[i + 3], path.join(env.Q_HOME, "a", ".run", `${sid(r)}.pid`));
});

// ---------- 머지 예약 ----------
// 주인이 q reserve(관제판 v·r)로 예약한 카드를 러너가 CI 초록 뒤 차례대로 머지한다. 가짜 gh 로 PR·검사·커밋을 바꾼다.
const RVU = (n) => `https://github.com/example/sample-project/pull/${n}`;
const sha = (c) => c.repeat(40);
const RV_PENDING = [{ name: "test", status: "IN_PROGRESS", conclusion: null }];
const RV_RED = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const rvPr = (n, head, more = {}) => ({ number: n, url: RVU(n), isDraft: false, state: "OPEN", title: "t", headRefOid: head, baseRefName: "main", checks: CI_OK, ...more });
// GitHub 이 base 를 merge 해 만든 갱신 커밋. by 를 바꾸면 일꾼이 민 merge 커밋이다.
const rvMergeCommit = (from, other, by = "web-flow") => ({ parents: [{ sha: from }, { sha: other }], committer: { login: by }, commit: { verification: { verified: by === "web-flow" } } });
function reserveSetup(prs, { auto = "1" } = {}) {
  const w = setup();
  const g = withGh(w.env, prs);
  Object.assign(w.env, { Q_AUTO: auto, Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH, Q_PI_SESSIONS: path.join(w.dir, "sessions"), Q_FROM: "owner" });
  const caps = path.join(w.dir, "captures");
  fs.mkdirSync(caps, { recursive: true });
  const gh = (fn) => { const s = g.read(); fn(s); fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s)); };
  // 나에게 결과 카드. 결과에 PR 과 그 head 의 시험 출력을 적는다.
  const add = (id, n) => {
    const cap = path.join(caps, `${id}-test-${String(prs[RVU(n)].headRefOid).slice(0, 7)}.txt`);
    fs.writeFileSync(cap, "# tests 1\nexit 0\n");
    return card(w.env.Q_HOME, "a", "inbox", id, { title: `예약 ${id}`, repo: "example/sample-project", body: ["됐다", "못 한 것 없음", `PR: ${RVU(n)}`, `시험: ${cap}`, "완료 조건:", "- [x] 된다 · 시험 통과"].join("\n") });
  };
  return { ...w, g, gh, add,
    set: (n, c) => gh((s) => Object.assign(s.prs[RVU(n)], c)),
    tick: () => JSON.parse(w.q(["tick", "--json"]))[0],
    rec: (id) => JSON.parse(fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", `${id}.json`), "utf8")),
    state: (id) => w.items("a").find((x) => x.id === id)?.state,
    merges: () => g.read().calls.filter((c) => c.startsWith("merge ")),
    brief: () => JSON.parse(w.q(["brief", "--json"])) };
}

test("머지 예약 ① 예약 3장 가운데 CI 가 도는 카드가 있어도 초록인 카드부터 예약 차례대로 tick 마다 하나씩 머지해 모두 끝으로 간다", () => {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a")), [RVU(2)]: rvPr(2, sha("b"), { checks: RV_PENDING }), [RVU(3)]: rvPr(3, sha("c")) });
  for (const [id, n] of [["010", 1], ["020", 2], ["030", 3]]) w.add(id, n);
  assert.match(w.q(["reserve", "a/010", "a/020", "a/030"]), /a\/020 머지 예약 · #2 head bbbbbbb/);
  for (const [id, h, n] of [["010", "a", 1], ["020", "b", 2], ["030", "c", 3]]) {
    const r = w.rec(id);
    assert.deepEqual([r.reserve.pr, r.reserve.head, r.reserve.from, r.reserve.seq], [RVU(n), sha(h), "owner", n]);
    assert.deepEqual([r.check.verdict, r.check.head, r.check.by], ["확인함", sha(h), "reserve"], "예약은 그 head 의 확인함이다");
  }
  assert.match(w.q(["reserve"]), /a\/010 #1 head aaaaaaa[\s\S]*a\/030 #3 head ccccccc/);
  assert.deepEqual(w.tick().reserve_merge, ["010"], "큐마다 한 tick 에 하나다");
  assert.equal(w.merges().length, 1);
  assert.match(w.merges()[0], new RegExp(`^merge ${RVU(1)} --squash --delete-branch --match-head-commit ${sha("a")} @`));
  assert.deepEqual([w.state("010"), w.state("020"), w.state("030")], ["done", "inbox", "inbox"]);
  assert.deepEqual(w.tick().reserve_merge, ["030"], "CI 가 도는 020 은 기다리고 뒤 카드는 따로 본다");
  assert.deepEqual(w.tick().reserve_merge, undefined, "020 은 CI 가 도는 동안 머지하지 않는다");
  assert.equal(w.rec("020").reserve.head, sha("b"), "기다리는 동안 예약은 그대로다");
  w.set(2, { checks: CI_OK });
  assert.deepEqual(w.tick().reserve_merge, ["020"]);
  assert.deepEqual(w.merges().map((c) => c.split(" ")[1]), [RVU(1), RVU(3), RVU(2)]);
  assert.deepEqual([w.state("010"), w.state("020"), w.state("030")], ["done", "done", "done"]);
  const text = fs.readFileSync(w.items("a").find((x) => x.id === "020").file, "utf8");
  assert.match(text, /## 자동 · .*\n\n한 일: 예약 머지함 #2 → main\n까닭: 예약한 head bbbbbbb · CI 초록/);
  assert.equal(w.brief().auto_rows.filter((r) => /^예약 머지함/.test(r.did)).length, 3, ".auto.jsonl 에 한 줄씩 남는다");
});

test("머지 예약 ② 앞 머지 뒤 base 보다 뒤인 PR 은 base 만 반영해 갱신하고, GitHub 이 만든 merge 커밋(첫 부모가 승인한 head)이면 새 CI 초록 뒤 머지한다", () => {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a")), [RVU(2)]: rvPr(2, sha("b")) });
  w.add("010", 1); w.add("020", 2);
  w.q(["reserve", "a/010", "a/020"]);
  assert.deepEqual(w.tick().reserve_merge, ["010"]);
  // 010 이 main 에 들어가 020 이 main 보다 뒤다. 갱신하면 GitHub 이 merge 커밋 m 을 만든다.
  w.set(2, { mergeStateStatus: "BEHIND" });
  w.gh((s) => {
    s.on_update = { [RVU(2)]: { headRefOid: sha("m"), mergeStateStatus: "CLEAN", checks: RV_PENDING } };
    s.commits = { [sha("m")]: rvMergeCommit(sha("b"), sha("9")) };
    s.compare = { [`main...${sha("9")}`]: "behind" };
  });
  const out = w.tick();
  assert.deepEqual([out.reserve_update, out.reserve_merge], [["020"], undefined]);
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("update-branch")), [`update-branch ${RVU(2)}`]);
  assert.equal(w.tick().reserve_merge, undefined, "새 head 의 CI 가 도는 동안은 기다린다");
  const r = w.rec("020");
  assert.deepEqual([r.reserve.head, r.reserve.updated_from, r.check.head], [sha("m"), sha("b"), sha("m")], "새 head 가 승인을 잇는다");
  assert.match(fs.readFileSync(w.items("a").find((x) => x.id === "020").file, "utf8"), /한 일: 머지 예약 이어 감: head bbbbbbb → mmmmmmm/);
  w.set(2, { checks: CI_OK });
  assert.deepEqual(w.tick().reserve_merge, ["020"]);
  assert.match(w.merges().at(-1), new RegExp(`^merge ${RVU(2)} --squash --delete-branch --match-head-commit ${sha("m")} @`));
  assert.equal(w.state("020"), "done");
});

test("머지 예약 ③ 충돌이나 CI 실패 카드는 머지하지 않고 예약을 풀어 나에게에 둔다. q brief 경고 줄과 「## 자동」 블록에 까닭이 남는다", () => {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a"), { checks: RV_PENDING }), [RVU(2)]: rvPr(2, sha("b"), { checks: RV_PENDING }) });
  w.add("010", 1); w.add("020", 2);
  w.q(["reserve", "a/010", "a/020"]);
  w.tick();
  w.set(1, { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY", checks: CI_OK });
  w.set(2, { checks: RV_RED });
  const out = w.tick();
  assert.deepEqual(out.reserve_stop, ["010: PR #1 이 main 와 충돌한다", "020: CI 실패: test"]);
  assert.deepEqual(w.merges(), [], "머지하지 않는다");
  for (const id of ["010", "020"]) {
    const r = w.rec(id);
    assert.equal(r.reserve, undefined, "예약이 풀린다");
    assert.equal(r.check, undefined, "예약이 남긴 확인함도 지운다");
    assert.equal(w.state(id), "inbox");
  }
  assert.match(fs.readFileSync(w.items("a").find((x) => x.id === "010").file, "utf8"), /한 일: 머지 예약 풀림: PR #1 이 main 와 충돌한다/);
  const b = w.brief();
  const resv = (x) => x.warnings.map((v) => v.text).filter((t) => /머지 예약/.test(t));
  assert.deepEqual(resv(b), ["경고: 머지 예약 풀림 a/010 예약 010 · PR #1 이 main 와 충돌한다 · 주인 차례다", "경고: 머지 예약 풀림 a/020 예약 020 · CI 실패: test · 주인 차례다"]);
  assert.match(w.q(["brief"]), /경고: 머지 예약 풀림 a\/020 예약 020 · CI 실패: test/);
  // 다시 tick 해도 머지하지 않는다. 다시 예약하면 경고가 사라진다.
  w.tick();
  assert.deepEqual(w.merges(), []);
  w.set(2, { checks: CI_OK });
  w.q(["reserve", "a/020"]);
  assert.equal(resv(w.brief()).length, 1);
});

test("머지 예약 ④ 일꾼 커밋으로 head 가 바뀌면(일꾼이 민 merge 커밋도) 머지하지 않고 예약을 풀어 주인 차례가 된다", () => {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a"), { checks: RV_PENDING }), [RVU(2)]: rvPr(2, sha("b"), { checks: RV_PENDING }) });
  w.add("010", 1); w.add("020", 2);
  w.q(["reserve", "a/010", "a/020"]);
  w.tick();
  w.set(1, { headRefOid: sha("d"), checks: CI_OK });
  w.set(2, { headRefOid: sha("e"), checks: CI_OK });
  w.gh((s) => {
    s.commits = { [sha("d")]: { parents: [{ sha: sha("a") }], committer: { login: "worker" }, commit: { verification: { verified: false } } }, [sha("e")]: rvMergeCommit(sha("b"), sha("9"), "worker") };
    s.compare = { [`main...${sha("9")}`]: "behind" };
  });
  const out = w.tick();
  assert.match(out.reserve_stop[0], /^010: head 가 aaaaaaa → ddddddd 로 바뀌었다/);
  assert.match(out.reserve_stop[1], /^020: head eeeeeee 는 GitHub 이 만든 갱신 커밋이 아니다/);
  assert.deepEqual(w.merges(), []);
  assert.deepEqual([w.rec("010").reserve, w.rec("010").reserve_stop.head], [undefined, sha("d")]);
  const b = w.brief();
  assert.deepEqual([b.worker_turn, b.cards.filter((c) => c.queue === "a").map((c) => c.id).sort()], [0, ["010", "020"]], "두 카드 모두 주인이 볼 카드다");
  assert.ok(b.warnings.some((x) => /머지 예약 풀림 a\/010/.test(x.text)));
});

test("머지 예약 ⑤ 검토 주의가 남은 카드는 --ack 없이 예약하지 않고, --ack 를 주면 예약한다. 검토·봇·본 head 가 다르면 거절한다", () => {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a")), [RVU(2)]: rvPr(2, sha("b")) });
  w.add("010", 1); w.add("020", 2);
  w.q(["note", "a/010"], "판정: 주의 1\n- 주의: [결정] 알림 시간대를 정해야 한다");
  assert.throws(() => w.q(["reserve", "a/010", "a/020"]), /예약하지 않았다[\s\S]*a\/010 검토 판정이 「주의 1」다[\s\S]*알림 시간대[\s\S]*--ack/);
  assert.equal(fs.existsSync(path.join(w.env.Q_HOME, "a", ".run", "020.json")), false, "한 장이라도 안 되면 아무것도 예약하지 않는다");
  for (const who of [{ Q_ROLE: "review" }, { BOT_ID: "qb" }]) assert.throws(() => w.q(["reserve", "a/020"], "", who), /않는다/);
  assert.throws(() => w.q(["reserve", `a/020@${sha("f").slice(0, 7)}`]), /본 head fffffff 뒤에 PR 이 바뀌었다/);
  assert.equal(fs.existsSync(path.join(w.env.Q_HOME, "a", ".run", "020.json")), false);
  assert.match(w.q(["reserve", "a/010", `a/020@${sha("b").slice(0, 7)}`, "--ack", "시간대는 KST 로 정했다"]), /a\/010 머지 예약 · #1 head aaaaaaa · 주의 1 넘김/);
  const r = w.rec("010");
  assert.deepEqual([r.reserve.head, r.check.ack, r.check.acked], [sha("a"), "시간대는 KST 로 정했다", "주의 1"]);
  assert.match(fs.readFileSync(w.items("a").find((x) => x.id === "010").file, "utf8"), /주의 확인 \(주의 1\): 시간대는 KST 로 정했다/);
  assert.deepEqual(w.tick().reserve_merge, ["010"], "넘긴 주의는 머지를 막지 않는다");
  // 예약을 풀면 예약과 그 확인함이 없어진다.
  assert.match(w.q(["reserve", "--cancel", "a/020"]), /a\/020 머지 예약을 풀었다/);
  assert.deepEqual([w.rec("020").reserve, w.rec("020").check], [undefined, undefined]);
  w.tick();
  assert.equal(w.merges().length, 1);
});

test("머지 예약 ⑥ Q_AUTO=0 이면 러너가 예약을 보지 않는다: 머지·갱신·예약 풀기가 없다", () => {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a")), [RVU(2)]: rvPr(2, sha("b"), { checks: RV_RED }) }, { auto: "0" });
  w.add("010", 1); w.add("020", 2);
  w.q(["reserve", "a/010", "a/020"]);
  const out = w.tick();
  assert.deepEqual([out.reserve_merge, out.reserve_stop], [undefined, undefined]);
  assert.deepEqual(w.merges(), []);
  assert.deepEqual([w.rec("010").reserve.head, w.rec("020").reserve.head], [sha("a"), sha("b")]);
  assert.deepEqual([w.state("010"), w.state("020")], ["inbox", "inbox"]);
});

test("머지 예약 ⑦ 관제판: v 로 고른 줄에 「✓」, 예약한 카드 줄에 「예약」이 붙는다. 검토 주의가 남은 카드는 r 이 예약하지 않고 까닭을 보인다", async () => {
  const sc = { at: ISO(T0), self: M1, window: 160, H: 40,
    read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 3, items: [res({ id: "010", pr: PRU(9), title: "고를 카드" }),
      res({ id: "020", pr: PRU(8), title: "예약한 카드", reserve: { pr: PRU(8), head: sha("b"), at: T0, seq: 1 } }), res({ id: "030", pr: PRU(7), title: "주의 카드", caution: "주의 1" })] }] } }] };
  const L = await boardOf(sc, { pick: "m1|a|010", keys: ["v"] });
  const line = (id) => L.plain.find((l) => new RegExp(`\\b${id}\\b`).test(leftOf(l))) ?? "";
  assert.match(leftOf(line("010")), /✓ 고를 카드/);
  assert.match(leftOf(line("020")), /예약 예약한 카드/);
  assert.doesNotMatch(leftOf(line("030")), /✓|예약 /);
  assert.match(L.plain.at(-1), /v 고름 풀기 · r 1장 예약/);
  const C = await boardOf(sc, { pick: "m1|a|030", keys: ["r"] });
  assert.match(C.plain.join("\n"), /a\/030 검토 주의가 남았다 · 주의에 답한 뒤 예약한다/);
  assert.equal(C.b.s.mode, "view");
});

test("머지 예약 ⑧ 관제판 (터미널): v 로 두 장을 고르고 r 이면 「머지 예약? y/N · 2장 · 번호 head7 …」을 묻고 y 로 q reserve 한다. 예약한 카드 줄에 「예약」이 보인다", () => {
  const w = tuiSetup();
  card(w.home(), "a", "inbox", "010", { title: "머지 하나", body: `${OK_BODY}\nPR: ${RVU(1)}` });
  card(w.home(), "a", "inbox", "020", { title: "머지 둘", body: `${OK_BODY}\nPR: ${RVU(2)}` });
  const g = withGh(w.env, { [RVU(1)]: rvPr(1, sha("a")), [RVU(2)]: rvPr(2, sha("b")) });
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const r = w.pty([{ wait: " ▾ a · " }, { keys: "v" }, { keys: "j" }, { keys: "v" }, { wait: "r 2장 예약" }, { snap: "marked" },
    { keys: "r" }, { wait: "머지 예약? y/N" }, { snap: "ask" }, { keys: "y" }, { wait: "2장 머지 예약함" }, { wait: "예약 머지 둘" }, { snap: "done" }], { cols: 160 });
  assert.equal(r.snaps.marked.plain.filter((l) => /✓ 머지 (하나|둘)/.test(leftOf(l))).length, 2, screen(r.snaps.marked));
  assert.match(screen(r.snaps.ask), /❯ 머지 예약\? y\/N · 2장 · (010 aaaaaaa 020 bbbbbbb|020 bbbbbbb 010 aaaaaaa)/);
  assert.match(screen(r.snaps.done), /예약 머지 하나/);
  assert.doesNotMatch(screen(r.snaps.done), /✓ 머지/, "예약하면 고름을 지운다");
  for (const [id, h] of [["010", "a"], ["020", "b"]]) {
    const rec = JSON.parse(fs.readFileSync(path.join(w.home(), "a", ".run", `${id}.json`), "utf8"));
    assert.deepEqual([rec.reserve.head, rec.reserve.from], [sha(h), "owner"]);
  }
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("merge ")), [], "관제판은 예약만 한다. 머지는 러너가 한다");
});

// ---------- 카드 첫 화면 ----------
// 주인은 폰의 SSH 앱(40칸 안팎)으로 관제한다. Enter 로 연 카드는 제목·결과 세 줄 요약·할 일 하나·CI·검토 한 줄·펼치기 안내만 보인다.
// 나머지(결과 본문·대화·점검 칸)는 e 로 펼친다. 80칸 아래 창은 모달 상자 없이 카드 판이 창 가득이다.
const FS_CI = (n, o = {}) => ({ pr: PRU(n), head: sha("a"), state: "success", total: 3, done: 3, pending: [], failed: [], files: 4, at: T0 - 30e3, ...o });
const FS_RESULT = ["머지 예약을 관제판 v·r 키로 넣었다", "볼 것: q watch 에서 v 로 고르고 r 을 누른다", "못 한 것: 다른 기기 카드의 예약 풀기는 관제판에서 못 한다",
  `PR: ${PRU(132)}`, "브랜치: feat/q-mobile", "완료 조건:", "- [x] 된다 · 시험 통과", "- [x] 둘째 · 시험 통과"].join("\n");
const FS_QUESTION = { label: "진행", prompt: "이 제안을 진행할까?", options: [{ key: "A", label: "진행한다", desc: "할 일로 보낸다" }, { key: "B", label: "하지 않는다", desc: "끝으로 보낸다", end: true }] };
const FS_SCENE = { at: ISO(T0), self: M1, read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 4, items: [
  res({ id: "010", pr: PRU(132), title: "배치를 main 에 넣는다", review: T0 - 60e3, caution_n: 0, evidence_n: { ok: 2, total: 2 }, check: { verdict: "확인함", hash: "h0", head: sha("a") }, ci: FS_CI(132) }),
  it0({ state: "inbox", id: "020", kind: "question", top: "질문", title: "질문 카드", summary: "이 제안을 진행할까?", questions: [FS_QUESTION] }),
  res({ id: "030", pr: PRU(8), title: "예약한 카드", reserve: { pr: PRU(8), head: sha("b"), at: T0, seq: 1 }, check: { verdict: "확인함", hash: "h0", head: sha("b") },
    ci: FS_CI(8, { head: sha("b"), state: "pending", total: 2, done: 1, pending: ["test"], since: T0 - 185e3 }) }),
  res({ id: "040", pr: PRU(9), title: "실패 카드", review: T0 - 60e3, caution: "주의 2", caution_n: 2, ci: FS_CI(9, { state: "failure", total: 2, done: 2, failed: ["test"] }) }),
] }] } }] };
const FS_CHATS = {
  "m1|a|010": { items: [{ at: T0 - 3600e3, kind: "answer", from: "owner", text: "이렇게 해 줘" }, { at: T0 - 1800e3, kind: "result", text: FS_RESULT }], queued: [], purpose: "여러 카드를 한 번에 예약한다" },
  "m1|a|020": { items: [{ at: T0 - 1800e3, kind: "question", text: QBODY, picks: null }], queued: [], purpose: null },
  "m1|a|030": { items: [{ at: T0 - 1800e3, kind: "result", text: FS_RESULT }], queued: [] },
  "m1|a|040": { items: [{ at: T0 - 1800e3, kind: "result", text: FS_RESULT }], queued: [] },
};
const firstScreen = (id, { W = 40, H = 24, keys = [] } = {}) => boardOf(FS_SCENE, { W, H, color: false, chats: FS_CHATS, pick: `m1|a|${id}`, keys: ["enter", ...keys] });
// 카드 판 줄: 모달 상자 안 줄, 상자가 없는 좁은 창이면 머리 줄 아래 전부다. 구분선 앞까지가 본문이다.
const cardPane = (S) => { const ls = (modalOf(S) ?? S.plain.slice(1)).map((l) => l.trimEnd()); return ls.slice(0, ls.findLastIndex((l) => /^─/.test(l))).filter(Boolean); };
const FS_FIRST = ["a/010 배치를 main 에 넣는다", "머지 예약을 관제판 v·r 키로 넣었다", "볼 것: q watch 에서 v 로 고르고 r 을", "누른다", "못 한 것: 다른 기기 카드의 예약 풀기는",
  "관제판에서 못 한다", "▶ 할 일: m 머지 · PR #132", "CI 초록 · 검토 주의 0 · 판정 확인함", "e 본문·대화 펼치기"];

test("카드 첫 화면 ① 40칸 결과 카드: 제목·결과 세 줄 요약·할 일 하나·CI·검토 한 줄·펼치기 안내만 잘림 없이 보이고 본문은 없다", async () => {
  const S = await firstScreen("010");
  assert.deepEqual(cardPane(S), FS_FIRST, S.plain.join("\n"));
  for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  assert.ok(!cardPane(S).some((l) => l.includes("…")), "요약은 접고 자르지 않는다");
  assert.ok(!S.plain.some((l) => /완료 조건|브랜치|github\.com|결과 · \d\d:\d\d|주인 · \d\d:\d\d|이렇게 해 줘|┏━ 점검/.test(l)), `본문·대화·점검 칸은 접혀 있다\n${S.plain.join("\n")}`);
  assert.match(S.plain.at(-1), /^❯ a 답 · m 머지 · o 끝으로/, "입력줄과 키 안내는 그대로다");
  assert.equal(S.plain.length, 24, "한 화면이다");
  // CI 실패·검토 주의가 남은 카드: 할 일은 목록과 같은 다음 키다.
  assert.deepEqual(cardPane(await firstScreen("040")).slice(-3), ["▶ 할 일: a로 CI 고치라고 답", "CI 실패 · 검토 주의 2", "e 본문·대화 펼치기"]);
});

test("카드 첫 화면 ② 질문 카드: 할 일 자리에 첫 질문과 선택지 A·B 가 있고 A 를 누르면 입력줄에 채운다", async () => {
  const S = await firstScreen("020");
  assert.deepEqual(cardPane(S), ["a/020 질문 카드", "▶ 질문: 이 제안을 진행할까?", "  A 진행한다 · 할 일로 보낸다", "  B 하지 않는다 · 끝으로 보낸다 (끝)", "e 본문·대화 펼치기"], S.plain.join("\n"));
  for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  const A = await firstScreen("020", { keys: ["A"] });
  assert.deepEqual([A.b.s.mode, A.b.s.input], ["write", "- 진행: A · 진행한다"]);
  assert.equal(A.plain.at(-1).trimEnd(), "❯ - 진행: A · 진행한다");
  assert.ok(cardPane(A).includes("▶ 질문: 이 제안을 진행할까?"), "쓰는 동안에도 첫 화면이다");
});

test("카드 첫 화면 ③ 예약한 카드: 할 일 줄은 「머지 예약됨 · PR · head 일곱 글자」이고 CI 줄에 「예약」이 붙는다", async () => {
  const S = await firstScreen("030");
  assert.deepEqual(cardPane(S).slice(-3), ["▶ 머지 예약됨 · PR #8 · head bbbbbbb", "CI 도는 중 3분 · 예약", "e 본문·대화 펼치기"], S.plain.join("\n"));
  for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
});

test("카드 첫 화면 ④ e 로 본문·대화·점검 칸이 펼쳐지고 다시 e 면 첫 화면이다. 점검 칸 폭은 판 폭을 따른다", async () => {
  const O = await firstScreen("010", { keys: ["e"], H: 60 });
  const open = cardPane(O);
  for (const re of [/^할 일: m으로 머지$/, /^주인 · 09:00$/, /^이렇게 해 줘$/, /^결과 · 09:30$/, /^브랜치 +feat\/q-mobile$/, /^완료 조건 +✓ 2\/2$/, /^ {2}✓ 둘째 · 시험 통과$/])
    assert.ok(open.some((l) => re.test(l)), `${re}\n${open.join("\n")}`);
  assert.ok(!open.includes("e 본문·대화 펼치기"));
  assert.ok(strip(O.b.hints(200)).includes("e 접기") && strip((await firstScreen("010")).b.hints(200)).includes("e 펼치기"), "키 안내가 펼침을 따른다");
  // 40칸 창의 판은 39칸이다. 점검 칸이 그 폭으로 줄고 넘치는 덧말은 다음 줄로 접는다.
  const box = open.filter((l) => /^[┏┃┣┗]/.test(l));
  assert.ok(box.length >= 10, open.join("\n"));
  for (const l of box) assert.equal(cols(l), 39, l);
  assert.ok(!box.some((l) => l.includes("…")), box.join("\n"));
  for (const l of O.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  const F = await firstScreen("010", { keys: ["e", "e"] });
  assert.deepEqual(cardPane(F), FS_FIRST, "다시 e 면 접힌다");
  assert.deepEqual(F.plain, (await firstScreen("010")).plain);
  // 펼침은 카드마다 기억한다. 다른 카드는 첫 화면 그대로다.
  assert.deepEqual([...O.b.s.unfolded], ["m1|a|010"]);
});

test("카드 첫 화면 ⑤ 넓은 창(54칸 이상)도 같은 첫 화면이고 폭만 넓게 쓴다. 펼치면 점검 칸은 54칸이다", async () => {
  const { CARD_W } = await import("./tui.mjs");
  for (const W of [60, 140]) {
    const S = await firstScreen("010", { W, H: 40 });
    assert.equal(modalOf(S) != null, W >= 80, "80칸부터 모달 상자다");
    assert.deepEqual(cardPane(S), ["a/010 배치를 main 에 넣는다", "머지 예약을 관제판 v·r 키로 넣었다", "볼 것: q watch 에서 v 로 고르고 r 을 누른다", "못 한 것: 다른 기기 카드의 예약 풀기는 관제판에서 못 한다",
      "▶ 할 일: m 머지 · PR #132", "CI 초록 · 검토 주의 0 · 판정 확인함", "e 본문·대화 펼치기"], `${W}칸\n${S.plain.join("\n")}`);
    for (const l of S.plain) assert.ok(cols(l) <= W, `${W}칸 창에 ${cols(l)}칸: ${l}`);
    const O = await firstScreen("010", { W, H: 40, keys: ["e"] });
    const box = cardPane(O).filter((l) => /^[┏┃┣┗]/.test(l));
    assert.equal(box.length, 10, cardPane(O).join("\n"));
    for (const l of box) assert.equal(cols(l), CARD_W, l);
    assert.ok(cardPane(O).some((l) => /^PR +https:\/\/github\.com\/z\/a\/pull\/132$/.test(l)), "펼치면 결과 본문이 보인다");
  }
});

// ---------- 판정 중 (주인 결정 2026-12-10) ----------
// 판정은 검토·러너·chief 봇이 알아서 한다. 주인은 c 를 누르지 않는다. 판정하는 결과 카드는 회색 기다림 「판정 중」이고, 10분 넘게 판정이 안 나면 내 차례로 돌아온다.
const JD_CI = (n) => FS_CI(n);
const JD_SCENE = { at: ISO(T0), self: M1, read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 5, items: [
  res({ id: "010", pr: PRU(10), title: "검토 도는 카드", ci: JD_CI(10), judge: { stage: "review", since: T0 - 180e3, live: true } }),
  res({ id: "020", pr: PRU(20), title: "chief 맡긴 카드", review: T0 - 300e3, caution: null, ci: JD_CI(20), judge: { stage: "chief", since: T0 - 120e3 } }),
  res({ id: "030", pr: PRU(30), title: "chief 멈춘 카드", review: T0 - 900e3, caution: null, ci: JD_CI(30), judge: { stage: "chief", since: T0 - 11 * 60e3 } }),
  res({ id: "040", pr: PRU(40), title: "chief 확인한 카드", review: T0 - 900e3, caution: null, ci: JD_CI(40),
    check: { verdict: "확인함", hash: "h0", head: sha("a"), by: "chief", memo: "증거 보고 확인" } }),
  res({ id: "050", pr: PRU(50), title: "자동 판정 꺼진 카드", ci: JD_CI(50) }),
  res({ id: "060", pr: PRU(60), title: "줄기 PR 카드", ci: JD_CI(60), land: "stem/결제" }),
] }] } }], heads: { [PRU(40)]: sha("a") } };
const jdBoard = (o = {}) => boardOf(JD_SCENE, { W: 40, H: 24, color: false, ...o });

test("판정 중 ① 검토가 도는 결과와 chief 에 맡긴 결과는 지금 볼 것이 아니라 judging 에 세고 관제판 회색 기다림 줄 꼬리에 「검토 중 N분」·「chief 판정 중 N분」이다", async () => {
  const L = await jdBoard();
  const m = L.b.d.model;
  assert.equal(m.judging, 2);
  assert.deepEqual(m.judging_cards.map((c) => [c.id, c.stage, c.tail]), [["010", "review", "검토 중 3분"], ["020", "chief", "chief 판정 중 2분"]]);
  assert.ok(!m.top.some((c) => ["010", "020"].includes(c.id)), m.top.map((c) => c.id).join(","));
  assert.ok(!m.cards.some((c) => ["010", "020"].includes(c.id)), "나머지 수에도 들지 않는다");
  assert.deepEqual(["010", "020"].map((id) => L.group(`m1|a|${id}`)), ["기다림", "기다림"]);
  const rows = m.queues[0].rows.filter((r) => r.type === "card");
  assert.deepEqual(rows.filter((r) => ["010", "020"].includes(r.id)).map((r) => [r.id, r.group, r.tail]), [["010", "기다림", "검토 중 3분"], ["020", "기다림", "chief 판정 중 2분"]]);
  assert.match(L.text("m1|a|020"), /할 일 없음 · 판정 중 · chief 판정 중 2분/);
});

test("판정 중 ② chief 에 맡기고 10분 넘게 판정이 없으면 내 차례 「chief 판정 없음 10분」이고 할 일은 「c로 chief 열기」다. 자동 판정이 꺼진 카드는 지금처럼 c 로 맡긴다", async () => {
  const L = await jdBoard();
  const top = L.b.d.model.cards.find((c) => c.id === "030");
  assert.deepEqual([top.slot, top.reason], [4, "chief 판정 없음 10분"]);
  assert.equal(L.group("m1|a|030"), "내 차례");
  assert.match(L.text("m1|a|030"), /할 일: c로 chief 열기\nchief 판정 없음 10분/);
  assert.equal(L.group("m1|a|050"), "내 차례");
  assert.match(L.text("m1|a|050"), /할 일: c로 chief에 판정 맡기기/);
});

test("판정 중 ②′ 줄기 PR 카드(q land 가 연 PR)는 chief 에 맡기지 않는다. 할 일은 「통합 시험 뒤 m으로 머지」다", async () => {
  const L = await jdBoard();
  assert.match(L.text("m1|a|060"), /할 일: 통합 시험 뒤 m으로 머지/);
  assert.doesNotMatch(L.text("m1|a|060"), /chief/);
});

test("판정 중 ③ chief 가 확인함을 쓰면 머지 무리이고 카드 첫 화면 CI·검토 줄에 「chief 확인함 · 메모 앞부분」이다. 40칸에 든다", async () => {
  const L = await jdBoard();
  assert.equal(L.group("m1|a|040"), "머지");
  assert.deepEqual(L.b.d.model.merge_ready_cards.map((c) => c.id), ["040"]);
  const S = await jdBoard({ chats: FS_CHATS, pick: "m1|a|040", keys: ["enter"] });
  const pane = cardPane(S);
  assert.ok(pane.includes("▶ 할 일: m 머지 · PR #40"), pane.join("\n"));
  assert.match(pane.join(" "), /CI 초록 · 검토 주의 0 · chief 확인함 · 증거 보고 확인/);
  for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  // 러너의 확인함은 「러너 확인함」이다. 누가 했는지 모르는 옛 기록은 지금처럼 「판정 확인함」이다.
  const { verdictText } = await import("./tui.mjs");
  assert.equal(verdictText({ verdict: "확인함", by: "runner", memo: "러너: 주의 없음 · 증거 있음 · #35 CI 초록" }), "러너 확인함 · 주의 없음 · 증…");
  assert.equal(verdictText({ verdict: "확인함", memo: "러너: 주의 없음" }), "러너 확인함 · 주의 없음");
  assert.equal(verdictText({ verdict: "확인함" }), "판정 확인함");
});

test("판정 중 ④ 판정하는 카드의 첫 화면 할 일 줄은 「▶ 판정 중 · 검토 중」·「▶ 판정 중 · chief」이고 c 로 맡기라고 하지 않는다. 40칸에 든다", async () => {
  for (const [id, want] of [["010", "▶ 판정 중 · 검토 중 3분"], ["020", "▶ 판정 중 · chief 2분"]]) {
    const S = await jdBoard({ chats: FS_CHATS, pick: `m1|a|${id}`, keys: ["enter"] });
    const pane = cardPane(S);
    assert.ok(pane.includes(want), `${id}\n${pane.join("\n")}`);
    assert.ok(!pane.some((l) => /c로 chief/.test(l)), pane.join("\n"));
    for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  }
});

test("판정 중 ⑤ 러너: 검토가 뜨기 전·도는 중·판정 뒤·chief 에 맡긴 뒤 q brief 는 「판정 중」이고, 10분 넘으면 자리 4, chief 의 q check 확인함은 by chief 로 남는다. Q_CHIEF=0 이면 판정 중이 없다", () => {
  const w = cruiseSetup({}, { base: null });
  Object.assign(w.env, { Q_CHIEF: "1" });
  const { home } = fakeBot(w);
  fs.mkdirSync(home, { recursive: true });
  w.result(["됐다", "못 한 것 없음", "완료 조건:", "- [x] 된다 · 화면 확인"].join("\n"));
  // Q_REVIEW=0: 자동 판정이 꺼졌다. 지금처럼 내 차례다.
  assert.equal(w.brief().judging, undefined);
  assert.deepEqual(w.brief().top.map((c) => c.id), ["010"]);
  w.env.Q_REVIEW = "1";
  const stage = () => { const b = w.brief(); return [b.judging, b.judging_cards?.[0]?.stage, b.top.map((c) => c.id)]; };
  assert.deepEqual(stage(), [1, "review", []], "검토가 뜨기 전");
  w.tick();
  assert.ok(w.rec().review.terminal, "검토를 띄웠다");
  assert.deepEqual(stage(), [1, "review", []], "검토가 도는 중");
  assert.match(w.brief().judging_cards[0].tail, /^검토 중 \d+분$/);
  w.note("판정: 확인해도 됨\n- 완료 조건 1개 중 1개 근거 있음 · 화면 확인");
  assert.deepEqual(stage(), [1, "cruise", []], "러너가 다음 tick 에 정한다");
  assert.deepEqual(w.tick().cruise_chief, ["010"]);
  assert.deepEqual(stage(), [1, "chief", []], "chief 봇에 맡겼다");
  assert.match(w.q(["brief"]), /^판정 중 1개 \(a\/010 chief 판정 중 0분\)/m);
  // Q_CHIEF=0 이면 자동 판정이 꺼졌다. 지금처럼 내 차례이고 관제판은 c 로 맡기라고 한다.
  const off = JSON.parse(w.q(["brief", "--json"], "", { Q_CHIEF: "0" }));
  assert.deepEqual([off.judging, off.top.map((c) => c.id)], [undefined, ["010"]]);
  // 맡긴 지 10분이 넘었다.
  const rp = path.join(w.env.Q_HOME, "a", ".run", "010.json"), rec = w.rec();
  fs.writeFileSync(rp, JSON.stringify({ ...rec, cruise: { ...rec.cruise, chief_at: Date.now() - 11 * 60e3 } }));
  assert.deepEqual(w.brief().top.map((c) => [c.id, c.slot, c.reason]), [["010", 4, "chief 판정 없음 10분"]]);
  assert.equal(w.brief().judging, undefined);
  // chief 봇이 판정을 남긴다.
  w.q(["check", "a/010", "확인함", "화면 캡처로 확인"], "", { BOT_ID: "chief" });
  assert.deepEqual([w.rec().check.verdict, w.rec().check.by], ["확인함", "chief"]);
  assert.equal(w.brief().judging, undefined);
});

// ---------- 줄기는 주인이 내보낼 때 PR 이 열린다 (dotagents/100) ----------
// 러너는 줄기 PR 을 열지 않는다. 주인이 관제판 줄기 머리줄에서 x 를 눌러 q land 를 부를 때만 열린다.
const LAND99 = "https://github.com/z/r/pull/99";
function stemSetup({ base = "batch/x" } = {}) {
  const w = setup();
  const g = withGh(w.env, {});
  Object.assign(w.env, { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH });
  const add = (title, more = "") => w.q(["add", "--queue", "a"], `# ${title}\n리포: z/r\n기준 브랜치: ${base}\n${more}\n## 완료 조건\n- [ ] 된다\n`);
  // 카드를 할 일에 넣고, 일꾼을 띄워 결과를 낸 뒤 끝낸다. 번호를 돌려준다. more 는 결과에 더하는 줄이다.
  const finish = (title, pr = LAND99, more = "") => {
    add(title);
    w.q(["tick"]);
    const id = w.items("a").filter((x) => x.state === "todo").sort((a, b) => Number(a.id) - Number(b.id))[0].id;
    const run = w.fake().runs.filter((r) => r.labels.includes(`q.item=${id}`) && !role(r)).at(-1);
    w.q(["done"], `됐다\nPR: ${pr}${more}`, { Q_QUEUE: "a", Q_ITEM: id });
    w.finish(run.t);
    w.q(["ok", `a/${id}`]);
    return id;
  };
  const creates = () => g.read().calls.filter((c) => c.startsWith("create"));
  return { ...w, g, add, finish, creates, brief: () => JSON.parse(w.q(["brief", "--json"])),
    tick: () => JSON.parse(w.q(["tick", "--json"], "", { Q_AUTO: "1" }))[0], land: () => JSON.parse(fs.existsSync(path.join(w.env.Q_HOME, "a", ".run", "land.json")) ? fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "land.json"), "utf8") : "{}"),
    merged: () => JSON.parse(fs.existsSync(path.join(w.env.Q_HOME, "a", ".run", "land-merged.json")) ? fs.readFileSync(path.join(w.env.Q_HOME, "a", ".run", "land-merged.json"), "utf8") : "{}") };
}

test("100 ① 줄기 카드가 모두 끝난 tick 은 PR 을 열지 않고, q brief --json·글에 내보낼 줄기(큐·토픽)가 보인다", () => {
  const w = stemSetup();
  w.finish("로그인");
  const b = w.brief();
  assert.deepEqual(b.stems.map((s) => [s.queue, s.branch, s.topic, s.count, s.exportable]), [["a", "batch/x", "로그인", 1, true]]);
  assert.match(w.q(["brief"]), /내보낼 줄기 1개 \(a\/로그인\) · 관제판 줄기 머리줄에서 x 로 내보낸다/);
  assert.deepEqual(w.creates(), [], "주인이 누르기 전에는 PR 이 없다");
});

test("100 ② 남은 카드가 있으면 q land 는 PR 을 열지 않고 남은 카드 번호를 보인다. 그때는 brief 에 내보낼 줄기가 없다", () => {
  const w = stemSetup();
  w.finish("로그인");
  w.add("구독");
  assert.equal(w.brief().stems, undefined);
  assert.match(failText(() => w.q(["land", "a", "batch/x"])), /batch\/x 를 기준으로 한 카드 1장이 아직 끝이 아니다: 020\(할 일\)\. PR 을 열지 않았다/);
  assert.deepEqual(w.creates(), []);
});

test("100 ③ 줄기 PR 을 머지하면 그 가지의 land.json 기록이 지워지고, 같은 토픽 카드를 또 끝내면 다시 내보내 새 PR 이 열린다", () => {
  const w = stemSetup();
  const first = w.finish("로그인");
  assert.match(w.q(["land", "a", "batch/x"]), /PR 을 열었다: https:\/\/github\.com\/z\/r\/pull\/99/);
  assert.deepEqual(Object.keys(w.land()), ["batch/x"]);
  const landCard = w.items("a").find((x) => x.id !== first);
  assert.match(fs.readFileSync(landCard.file, "utf8"), /^배치 PR: batch\/x$/m);
  // 주인이 관제판 m 으로 그 줄기 PR 카드를 스쿼시 머지한다.
  const gs = w.g.read();
  gs.prs[LAND99] = { number: 99, url: LAND99, isDraft: false, state: "OPEN", title: "batch → main", headRefOid: "beef123456", headRefName: "batch/x", baseRefName: "main" };
  fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(gs));
  w.q(["pr", `a/${landCard.id}`, "--run", "--head", "beef123456"]);
  assert.deepEqual(Object.keys(w.land()), [], "머지한 가지의 land.json 기록이 지워진다");
  assert.deepEqual(w.merged()["batch/x"].ids, [first]);
  assert.equal(w.brief().stems, undefined, "새로 끝난 카드가 없으면 다시 내보내지 않는다");
  // 같은 토픽 카드를 또 넣어 끝낸다.
  const second = w.finish("구독");
  assert.deepEqual(w.brief().stems.map((s) => [s.branch, s.count]), [["batch/x", 2]]);
  assert.match(w.q(["land", "a", "batch/x"]), /PR 을 열었다: https:\/\/github\.com\/z\/r\/pull\/100/);
  assert.equal(w.creates().at(-1).includes("--head batch/x"), true);
  assert.notEqual(w.land()["batch/x"].url, LAND99, "주소가 다른 새 PR 이다");
  assert.deepEqual(w.items("a").filter((x) => x.state === "inbox").map((x) => x.pr), ["https://github.com/z/r/pull/100"], "새 배치 PR 카드가 「나에게」에 온다");
  assert.notEqual(second, first);
});

test("100 ④ 관제판: 끝난 줄기 카드는 숨겨도 줄기 머리줄에 「내보낼 수 있음」이 보이고, x 로 PR 을 열고 배치 PR 카드를 만든다", () => {
  const w = tuiSetup();
  const g = withGh(w.env, {});
  const h = w.home();
  for (const [id, title] of [["010", "로그인"], ["020", "구독"]]) withLines(card(h, "a", "done", id, { title }), "줄기: 결제 개편\n기준 브랜치: batch/결제");
  const r = w.pty([
    { wait: "내보낼 수 있음" }, { snap: "stem-export" },
    { keys: "x" }, { wait: "어디에 넣을까" }, { keys: "\r" }, { wait: "줄기 PR 을 열었다" }, { snap: "stem-landed" },
  ], { env: { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH } });
  // 끝 카드는 d 없이는 목록에 없지만, 줄기 머리줄은 「내보낼 수 있음」과 함께 남는다.
  const stem = panes(r.snaps["stem-export"]).map((x) => x.left).filter((l) => l.includes("결제 개편"));
  assert.deepEqual(stem, [" │ ▾ 결제 개편 · 2장 · 내보낼 수 있음"], screen(r.snaps["stem-export"]));
  assert.match(screen(r.snaps["stem-export"]), /x 내보내기/, "고른 줄기 머리줄의 입력줄에 x 안내가 보인다");
  assert.match(screen(r.snaps["stem-landed"]), /결제 개편 줄기 PR 을 열었다 · https:\/\/github\.com\/z\/r\/pull\/99/);
  assert.equal(g.read().calls.filter((c) => c.startsWith("create")).length, 1);
  assert.match(g.read().calls.find((c) => c.startsWith("create")), /--base main --head batch\/결제/, "x 뒤 Enter 는 맨 위 기본 브랜치다");
  const land = w.items("a").find((x) => x.state === "inbox");
  assert.match(fs.readFileSync(land.file, "utf8"), /^배치 PR: batch\/결제$/m);
});

test("100 ④-2 관제판: 카드가 모두 끝나 숨겨졌고 이미 머지한 줄기는 빈 머리줄을 남기지 않는다", () => {
  const w = tuiSetup();
  const h = w.home();
  for (const [id, title] of [["010", "로그인"], ["020", "구독"]]) withLines(card(h, "a", "done", id, { title }), "줄기: 결제 개편\n기준 브랜치: batch/결제");
  withLines(card(h, "a", "done", "030", { title: "주문" }), "줄기: 배송 개편\n기준 브랜치: batch/배송");
  card(h, "a", "todo", "040", { title: "보이는 일", top: null });
  fs.mkdirSync(path.join(w.env.Q_HOME, "a", ".run"), { recursive: true });
  fs.writeFileSync(path.join(w.env.Q_HOME, "a", ".run", "land-merged.json"), JSON.stringify({ "batch/결제": { ids: ["010", "020"], url: null, at: 1 } }));
  const r = w.pty([{ wait: "보이는 일" }, { wait: "배송 개편" }, { snap: "after" }]);
  const left = panes(r.snaps.after).map((x) => x.left);
  assert.deepEqual(left.filter((l) => l.includes("결제 개편")), [], screen(r.snaps.after));
  assert.deepEqual(left.filter((l) => l.includes("배송 개편")), [" │ ▾ 배송 개편 · 1장 · 내보낼 수 있음"], "아직 내보낼 줄기는 남는다");
});

test("100 ⑤ 관제판: 남은 카드가 있는 줄기 머리줄에서 x 를 누르면 PR 을 열지 않고 남은 카드 번호를 알림 줄에 보인다", () => {
  const w = tuiSetup();
  const g = withGh(w.env, {});
  const h = w.home();
  withLines(card(h, "a", "done", "010", { title: "로그인" }), "줄기: 결제 개편\n기준 브랜치: batch/결제");
  withLines(card(h, "a", "todo", "020", { title: "구독", top: null }), "줄기: 결제 개편\n기준 브랜치: batch/결제");
  const r = w.pty([
    { wait: "결제 개편" }, { snap: "stem-blocked" },
    { keys: "x" }, { wait: "내보내지 못했다" }, { snap: "stem-failed" },
  ], { env: { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH } });
  const stem = panes(r.snaps["stem-blocked"]).map((x) => x.left).filter((l) => l.includes("결제 개편"));
  assert.deepEqual(stem, [" │ ▾ 결제 개편 · 2장"], screen(r.snaps["stem-blocked"]), "내보낼 수 없으면 꼬리표가 없다");
  assert.match(screen(r.snaps["stem-failed"]), /내보내지 못했다 · batch\/결제 를 기준으로 한 카드 1장이 아직 끝이 아니다: 020\(할 일\)/);
  assert.deepEqual(g.read().calls.filter((c) => c.startsWith("create")), []);
  assert.equal(w.items("a").filter((x) => x.state === "inbox").length, 0);
});

test("100 ⑥ 줄기 PR 카드를 q pr 말고 다른 길로 끝내도 기록이 어긋나지 않는다: o·러너의 끝으로 보냄도 land.json 을 지우고, 머지된 PR 이면 머지한 카드 번호를 남긴다", () => {
  const setPr = (w, url, change) => { const s = w.g.read(); s.prs[url] = { number: 99, url, isDraft: false, state: "OPEN", title: "batch → main", headRefOid: "beef123456", headRefName: "batch/x", baseRefName: "main", ...change }; fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(s)); };
  // ① 주인이 o 로 끝낸다. PR 이 머지됐으면 머지한 카드 번호를 남겨 빈 PR 을 다시 열지 않는다.
  const a = stemSetup();
  const first = a.finish("로그인");
  a.q(["land", "a", "batch/x"]);
  const land = a.items("a").find((x) => x.state === "inbox");
  setPr(a, LAND99, { state: "MERGED" });
  a.q(["ok", `a/${land.id}`]);
  assert.deepEqual(Object.keys(a.land()), [], "o 로 끝내도 land.json 기록이 지워진다");
  assert.deepEqual(a.merged()["batch/x"].ids, [first], "머지된 PR 이면 머지한 카드 번호를 남긴다");
  assert.match(failText(() => a.q(["land", "a", "batch/x"])), /이미 머지한 카드뿐이라 새로 내보낼 것이 없다/);
  // ② 러너가 끝으로 보낸다(PR 머지 + 확인함). 같은 길로 기록이 지워진다.
  const b = stemSetup();
  const one = b.finish("로그인");
  b.q(["land", "a", "batch/x"]);
  const lc = b.items("a").find((x) => x.state === "inbox");
  setPr(b, LAND99, { state: "MERGED" });
  b.q(["check", `a/${lc.id}`, "확인함", "머지 확인"]);
  assert.deepEqual(b.tick().auto_done, [lc.id]);
  assert.equal(b.items("a").find((x) => x.id === lc.id).state, "done");
  assert.deepEqual(Object.keys(b.land()), [], "러너가 끝으로 보내도 land.json 기록이 지워진다");
  assert.deepEqual(b.merged()["batch/x"].ids, [one]);
  // ③ 머지하지 않고 o 로 끝냈으면(PR 이 열려 있다) 기록만 지워 다시 내보낼 수 있다.
  const c = stemSetup();
  const only = c.finish("로그인");
  c.q(["land", "a", "batch/x"]);
  const open = c.items("a").find((x) => x.state === "inbox");
  setPr(c, LAND99, { state: "OPEN" });
  c.q(["ok", `a/${open.id}`]);
  assert.deepEqual(Object.keys(c.land()), []);
  assert.deepEqual(Object.keys(c.merged()), [], "머지 안 된 PR 은 머지한 카드 번호를 남기지 않는다");
  assert.deepEqual(c.brief().stems.map((s) => [s.branch, s.count]), [["batch/x", 1]]);
  assert.match(c.q(["land", "a", "batch/x"]), /PR 을 열었다: https:\/\/github\.com\/z\/r\/pull\/100/);
  assert.equal(only, "010");
});

test("100 ⑦ 관제판: 카드가 다 끝나 숨은 줄기 중 내보낼 수 있는 줄기만 머리줄이 남는다. 머지한 줄기·줄기가 아닌 기준 브랜치는 머리줄이 없다", () => {
  const w = tuiSetup();
  const h = w.home();
  withLines(card(h, "a", "done", "010", { title: "로그인" }), "줄기: 지난 묶음\n기준 브랜치: batch/지난");
  withLines(card(h, "a", "done", "020", { title: "구독" }), "줄기: 결제 개편\n기준 브랜치: batch/결제");
  withLines(card(h, "a", "done", "030", { title: "배포" }), "줄기: 릴리스 손봄\n기준 브랜치: release/x");
  card(h, "a", "todo", "040", { title: "다른 일", top: null });
  // batch/지난 은 이미 머지한 카드뿐이라 내보낼 수 없다.
  fs.mkdirSync(path.join(h, "a", ".run"), { recursive: true });
  fs.writeFileSync(path.join(h, "a", ".run", "land-merged.json"), JSON.stringify({ "batch/지난": { ids: ["010"], url: LAND99, at: 1 } }));
  const r = w.pty([
    { wait: "내보낼 수 있음" }, { snap: "hidden" },
    { keys: "d" }, { wait: "배포" }, { snap: "shown" },
  ]);
  const left = (S) => panes(S).map((x) => x.left);
  const hidden = left(r.snaps.hidden);
  assert.deepEqual(hidden.filter((l) => /지난 묶음|결제 개편|릴리스 손봄/.test(l)), [" │ ▾ 결제 개편 · 1장 · 내보낼 수 있음"], screen(r.snaps.hidden));
  // d 로 끝 카드를 보이면 카드가 있는 줄은 그대로 보인다.
  assert.match(screen(r.snaps.shown), /로그인/);
  assert.match(screen(r.snaps.shown), /배포/);
});

test("100 ⑧ tick: 줄기 PR 을 밖에서 머지하거나 닫으면 land.json 기록을 지운다. 열려 있으면 두고, Q_AUTO=0 이면 건드리지 않고, gh 는 10분에 한 번만 묻는다", () => {
  const setPr = (w, state) => { const s = w.g.read(); s.prs[LAND99] = { number: 99, url: LAND99, state, headRefName: "batch/x", baseRefName: "main" }; fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(s)); };
  const asked = (w) => (w.g.read().views ?? []).filter((v) => v === `pr view ${LAND99} --json state`).length;
  const opened = () => { const w = stemSetup(); const id = w.finish("로그인"); w.q(["land", "a", "batch/x"]); return { w, id }; };
  // 머지됨: 기록을 지우고 머지한 카드 번호를 남긴다. 자동 기록에 한 줄 남는다.
  const m = opened();
  setPr(m.w, "MERGED");
  assert.deepEqual(m.w.tick().land_cleared, ["batch/x"]);
  assert.deepEqual(Object.keys(m.w.land()), []);
  assert.deepEqual(m.w.merged()["batch/x"].ids, [m.id]);
  assert.match(m.w.q(["brief"]), /a 줄기 PR 기록을 지움 · batch\/x · PR #99 이 머지됐다/);
  // 닫힘: 기록만 지운다. 다시 내보낼 수 있다.
  const c = opened();
  setPr(c.w, "CLOSED");
  c.w.tick();
  assert.deepEqual(Object.keys(c.w.land()), []);
  assert.deepEqual(Object.keys(c.w.merged()), []);
  assert.equal(c.w.brief().stems[0].exportable, true);
  // 열림: 둔다. 바로 다음 tick 은 gh 를 다시 부르지 않는다.
  const o = opened();
  setPr(o.w, "OPEN");
  o.w.tick(); o.w.tick();
  assert.equal(o.w.land()["batch/x"].url, LAND99);
  assert.equal(asked(o.w), 1, "두 tick 에 한 번만 묻는다");
  // Q_AUTO=0: 머지됐어도 건드리지 않는다.
  const z = opened();
  setPr(z.w, "MERGED");
  z.w.q(["tick", "--json"], "", { Q_AUTO: "0" });
  assert.equal(z.w.land()["batch/x"].url, LAND99);
  assert.equal(asked(z.w), 0);
});

// ---------- 110 줄기 카드의 「가정:」 ----------
// 일꾼이 묻지 않고 추천안으로 정한 줄. 결과에서만 읽고 코드 블록 안 줄은 읽지 않는다.
// 목록에는 「가정:」 꼬리표를 떼고 물었을 질문부터 쓴다. 절 이름이 「가정한 것」이다.
const SAID1 = "결제 수단을 카드로 먼저 붙일까 → 카드 결제 · 다른 선택지: 계좌 이체";
const SAID2 = "영수증을 새 화면으로 만들까 → 기존 화면에 붙인다 · 다른 선택지: 새 화면";
const ASSUME1 = `가정: ${SAID1}`;
const ASSUME2 = `가정: ${SAID2}`;
const ASSUME_HEAD_FOR_TEST = "카드의 일꾼이 묻지 않고 추천안으로 정한 것이다. 뒤집으려면 그 카드에 답한다.";

test("110 ① 가정 줄이 있는 줄기 카드 둘을 내보내면 PR 본문에 「가정한 것」 절과 카드 번호별 줄이 있다", () => {
  const w = stemSetup();
  const one = w.finish("로그인", LAND99, `\n${ASSUME1}`);
  const two = w.finish("구독", "https://github.com/z/r/pull/98", `\n${ASSUME2}`);
  assert.match(w.q(["land", "a", "batch/x"]), /PR 을 열었다/);
  const body = w.creates()[0];
  assert.match(body, /--body [\s\S]*## 가정한 것\n/);
  assert.ok(body.includes(`- a/${one} ${SAID1}`), body);
  assert.ok(body.includes(`- a/${two} ${SAID2}`), body);
});

test("110 ② 줄기 PR 카드의 결과에도 같은 가정 목록이 카드 번호와 함께 있다", () => {
  const w = stemSetup();
  const one = w.finish("로그인", LAND99, `\n${ASSUME1}`);
  w.q(["land", "a", "batch/x"]);
  const land = w.items("a").find((x) => x.state === "inbox");
  const text = fs.readFileSync(land.file, "utf8");
  assert.match(text, /\n가정한 것:\n/);
  assert.ok(text.includes(`- a/${one} ${SAID1}`), text);
  assert.ok(w.creates()[0].includes(`- a/${one} ${SAID1}`), "PR 본문과 같은 목록이다");
});

test("110 ③ 가정이 하나도 없으면 PR 본문에도 줄기 PR 카드에도 그 절이 없다. 코드 블록 안 가정 줄은 읽지 않는다", () => {
  const w = stemSetup();
  w.finish("로그인", LAND99, "\n```\n가정: 코드 블록 안이다 → 읽지 않는다 · 다른 선택지: 없다\n```");
  w.q(["land", "a", "batch/x"]);
  assert.doesNotMatch(w.creates()[0], /가정한 것/);
  const land = w.items("a").find((x) => x.state === "inbox");
  assert.doesNotMatch(fs.readFileSync(land.file, "utf8"), /가정/);
});

test("110 ④ q propose 는 「## 완료 조건」과 「- [ ]」 줄이 없는 제안을 받지 않고 카드를 만들지 않는다. 있는 제안은 지금처럼 나에게로 온다", () => {
  const w = setup();
  const inbox = path.join(w.env.Q_HOME, "a", "inbox");
  const cards = () => (fs.existsSync(inbox) ? fs.readdirSync(inbox) : []);
  assert.match(failText(() => w.q(["propose", "--queue", "a", "--title", "제안"], "문제: …\n리포: z/web")), /## 완료 조건/);
  assert.match(failText(() => w.q(["propose", "--queue", "a", "--title", "제안"], "문제: …\n## 완료 조건\n된다")), /- \[ \]/);
  assert.deepEqual(cards(), [], "카드를 만들지 않는다");
  assert.match(w.q(["propose", "--queue", "a", "--title", "제안"], "문제: …\n리포: z/web\n\n## 완료 조건\n- [ ] 검색 단추가 안 가린다"), /제안을 나에게 올렸다/);
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.kind], ["inbox", "question"]);
  assert.match(fs.readFileSync(it.file, "utf8"), /## 완료 조건\n- \[ \] 검색 단추가 안 가린다/);
});

test("110 ⑤ 끝난 줄기 카드에 q say 하면 카드가 나에게로 돌아오고 일꾼이 뜬다", () => {
  const w = stemSetup();
  const id = w.finish("로그인", LAND99, `\n${ASSUME1}`);
  const worker = w.fake().runs.find((r) => r.labels.includes(`q.item=${id}`) && !role(r));
  assert.equal(w.items("a").find((x) => x.id === id).state, "done");
  assert.match(w.q(["say", `a/${id}`, "가정을 뒤집는다: 계좌 이체로 한다"]), /에 말을 보냈다/);
  const it = w.items("a").find((x) => x.id === id);
  assert.deepEqual([it.state, it.talking], ["inbox", true]);
  const talk = w.fake().runs.filter((r) => role(r) === "talk");
  assert.deepEqual([talk.length, sid(talk[0])], [1, sid(worker)]);
});

test("110 ⑥ 가정을 뒤집어 카드를 다시 끝내면 줄기 PR 본문과 줄기 PR 카드의 「가정한 것」이 새 결과로 바뀌고, 모두 없어지면 절이 사라진다", () => {
  const w = stemSetup();
  const one = w.finish("로그인", LAND99, `\n${ASSUME1}`);
  const two = w.finish("구독", "https://github.com/z/r/pull/98", `\n${ASSUME2}`);
  w.q(["land", "a", "batch/x"]);
  // gh pr create 로 넣은 본문을 가짜 gh 의 PR 에도 넣는다(실제 GitHub 과 같게).
  const created = w.creates()[0];
  const body0 = created.slice(created.indexOf("--body ") + "--body ".length);
  const seed = w.g.read();
  seed.prs[LAND99] = { number: 99, url: LAND99, isDraft: true, state: "OPEN", title: "t", baseRefName: "main", headRefName: "batch/x", body: body0 };
  fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(seed));
  const landCard = () => w.items("a").find((x) => x.state === "inbox" && /^배치 PR:/m.test(fs.readFileSync(x.file, "utf8")));
  const cardText = () => fs.readFileSync(landCard().file, "utf8");
  const edits = () => w.g.read().calls.filter((c) => c.startsWith("edit "));
  assert.deepEqual(edits(), [], "가정이 그대로면 다시 쓰지 않는다");
  // 주인이 010 의 가정을 뒤집고, 일꾼이 그 카드를 다시 끝낸다.
  const FLIPPED = "결제 수단을 계좌 이체로 할까 → 계좌 이체 · 다른 선택지: 카드 결제";
  w.q(["say", `a/${one}`, "계좌 이체로 한다"]);
  w.q(["done"], `됐다\nPR: ${LAND99}\n가정: ${FLIPPED}`, { Q_QUEUE: "a", Q_ITEM: one });
  assert.equal(edits().length, 1);
  let body = w.g.read().prs[LAND99].body;
  assert.ok(body.includes(`- a/${one} ${FLIPPED}`), body);
  assert.ok(!body.includes(SAID1), "옛 가정 줄은 지운다");
  assert.ok(body.includes(`- a/${two} ${SAID2}`), "다른 카드의 가정은 그대로다");
  assert.match(body, /## 가정한 것/);
  assert.doesNotMatch(cardText(), new RegExp(SAID1.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.ok(cardText().includes(`- a/${one} ${FLIPPED}`), cardText());
  // 020 이 가정을 버리면 그 카드 줄만 빠진다.
  w.q(["say", `a/${two}`, "가정하지 말고 물어봐"]);
  w.q(["done"], `됐다\nPR: https://github.com/z/r/pull/98`, { Q_QUEUE: "a", Q_ITEM: two });
  body = w.g.read().prs[LAND99].body;
  assert.ok(!body.includes(SAID2), "가정을 버린 카드의 줄은 빠진다");
  assert.ok(body.includes(`- a/${one} ${FLIPPED}`));
  assert.doesNotMatch(cardText(), /영수증을 새 화면으로/);
  // 010 도 버리면 절이 사라진다.
  w.q(["say", `a/${one}`, "가정하지 말고 물어봐"]);
  w.q(["done"], `됐다\nPR: ${LAND99}`, { Q_QUEUE: "a", Q_ITEM: one });
  assert.doesNotMatch(w.g.read().prs[LAND99].body, /가정한 것/);
  assert.doesNotMatch(cardText(), /가정한 것|가정:/);
  // 열어 둔 줄기 PR 을 다시 내보내도(refresh) 새 결과로 다시 쓴다.
  const stale = w.g.read();
  stale.prs[LAND99].body = `${body}\n\n## 가정한 것\n${ASSUME_HEAD_FOR_TEST}\n- a/010 옛 줄\n`;
  fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(stale));
  assert.match(w.q(["land", "a", "batch/x"]), /PR 은 이미 열었다: https:\/\/github\.com\/z\/r\/pull\/99\n새 결과로 「가정한 것」 목록을 다시 썼다/);
  assert.doesNotMatch(w.g.read().prs[LAND99].body, /가정한 것|옛 줄/);
});

// ---------- 120 줄기 카드의 「미뤄도 되는 주의」 ----------
// 검토 봇이 되돌리기 쉬운 결정에 [나중] 을 붙인다. [통합] 과 같은 길로 넘기고, 줄기 PR 본문·카드의 「정할 것」에 모은다.
// 줄기 가지가 아닌 카드의 [나중] 은 [결정] 처럼 주인에게 올린다.
const LATER = "- 주의: [나중] 로그 파일 이름을 q.log 로 할지 q-log.txt 로 할지 정해야 한다";

test("120 ① [나중] 주의만 있는 줄기 카드는 질문 없이 확인함을 기록하고 그 가지에 한 번 머지한다", () => {
  const w = cruiseSetup(BATCH35());
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note(`판정: 주의 1\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n${LATER}`);
  const out = w.tick();
  assert.equal(out.cruise_ask, undefined, "주인에게 묻지 않는다");
  assert.deepEqual(out.cruise_check, ["010"]);
  const ck = w.rec().check;
  assert.deepEqual([ck.verdict, ck.ack, ck.acked], ["확인함", "로그 파일 이름을 q.log 로 할지 q-log.txt 로 할지 정해야 한다", "주의 1"]);
  assert.deepEqual(w.rec().cruise.deferred, ["로그 파일 이름을 q.log 로 할지 q-log.txt 로 할지 정해야 한다"], "넘긴 줄을 기록한다");
  const merges = w.g.read().calls.filter((c) => c.startsWith("merge "));
  assert.equal(merges.length, 1, "한 번 머지한다");
  assert.deepEqual(out.cruise_merge, ["010"]);
  assert.equal(w.items("a").find((x) => x.id === "010").state, "done");
  assert.match(w.brief().auto_rows.map((r) => r.did).join(" | "), /확인함 기록/);
});

test("120 ② [나중] 주의를 넘긴 줄기를 내보내면 줄기 PR 본문과 줄기 PR 카드의 「정할 것」에 그 줄과 카드 번호가 있다", () => {
  const w = cruiseSetup(BATCH35());
  const id = "010";
  w.result(cbody(w.capture(`${id}-test-q-${CH7}.txt`)), id);
  w.note(`판정: 주의 1\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n${LATER}`, id);
  w.tick();
  assert.match(w.q(["land", "a", "batch/x"]), /PR 을 열었다: /);
  const create = w.g.read().calls.filter((c) => c.startsWith("create"));
  assert.equal(create.length, 1);
  assert.match(create[0], /--body (?:.*\n)*## 정할 것\n/);
  assert.ok(create[0].includes(`- a/${id} 로그 파일 이름을 q.log 로 할지 q-log.txt 로 할지 정해야 한다`), create[0]);
  assert.doesNotMatch(create[0], /## 통합 시험에서 볼 것/, "배포 주의가 없으면 그 절은 없다");
  const land = w.items("a").find((x) => x.state === "inbox" && /^배치 PR:/m.test(fs.readFileSync(x.file, "utf8")));
  const text = fs.readFileSync(land.file, "utf8");
  assert.match(text, /\n정할 것:\n/);
  assert.ok(text.includes(`- a/${id} 로그 파일 이름을 q.log 로 할지 q-log.txt 로 할지 정해야 한다`), text);
});

test("120 ③ 줄기 가지가 아닌 카드의 [나중] 주의는 [결정] 처럼 주인에게 질문으로 올라가고 머지를 막는다", () => {
  const w = cruiseSetup(BATCH35(), { base: null });
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note(`판정: 주의 1\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n${LATER}`);
  const out = w.tick();
  assert.deepEqual(out.cruise_ask, ["010"]);
  assert.equal(out.cruise_check, undefined);
  assert.equal(w.rec().check, undefined);
  assert.deepEqual(w.g.read().calls.filter((c) => c.startsWith("merge ")), [], "머지하지 않는다");
  const it = w.items("a")[0];
  assert.deepEqual([it.state, it.kind], ["inbox", "question"]);
  assert.match(fs.readFileSync(it.file, "utf8"), /### 정할 주의/);
  assert.match(w.brief().top.map((c) => `${c.queue}/${c.id}`).join(" "), /a\/010/, "자리 1 질문이다");
});

test("120 ④ 한 줄기에 [나중] 과 [통합] 이 섞이면 둘 다 넘기고 「정할 것」·「통합 시험에서 볼 것」에 나뉘어 보인다", () => {
  const w = cruiseSetup(BATCH35());
  w.result(cbody(w.capture(`010-test-q-${CH7}.txt`)));
  w.note(`판정: 주의 2\n- 완료 조건 1개 중 1개 근거 있음 · 시험 통과\n${LATER}\n- 주의: [통합] 실호출은 배포 뒤에 확인한다`);
  const out = w.tick();
  assert.equal(out.cruise_ask, undefined);
  assert.deepEqual(out.cruise_check, ["010"]);
  assert.match(w.q(["land", "a", "batch/x"]), /PR 을 열었다: /);
  const body = w.g.read().calls.filter((c) => c.startsWith("create"))[0];
  const defer = body.indexOf("## 정할 것"), deploy = body.indexOf("## 통합 시험에서 볼 것");
  assert.ok(defer > 0 && deploy > 0 && defer > deploy, `「통합 시험에서 볼 것」 뒤에 「정할 것」이 선다: ${body}`);
  assert.ok(body.includes("- a/010 로그 파일 이름을 q.log 로 할지 q-log.txt 로 할지 정해야 한다"), body);
  assert.ok(body.includes("- a/010 실호출은 배포 뒤에 확인한다"), body);
});

// ---------- 머지 무리 ----------
// 판단은 끝났고 머지만 남은 카드(q brief 자리 5 · CI 초록 · 검토 주의 없음)는 노랑 내 차례가 아니라 청록 「머지」 무리다.
// q brief 는 그 카드를 top 에서 빼 merge_ready 로 센다. 머지 예약한 카드는 회색 기다림이고 brief 는 reserved 로 센다.
// 장면: 질문 1장, CI 초록 PR 2장, CI 실패 PR 1장. 가짜 gh 만 쓴다.
function mergeSetup() {
  const w = reserveSetup({ [RVU(1)]: rvPr(1, sha("a")), [RVU(2)]: rvPr(2, sha("b")), [RVU(3)]: rvPr(3, sha("c"), { checks: RV_RED }) }, { auto: "0" });
  w.env.Q_CI = "1";
  w.add("010", 1); w.add("020", 2); w.add("030", 3);
  card(w.env.Q_HOME, "a", "inbox", "040", { title: "질문 카드", top: "질문", body: "어느 쪽으로 할까?\nA: 이쪽\nB: 저쪽" });
  w.tick();
  return { ...w, watch: () => JSON.parse(w.q(["watch", "--once", "--json"])) };
}
const mgIds = (cs) => (cs ?? []).map((c) => c.id);

test("머지 무리 ① (D4) q brief: 머지만 남은 PR 카드는 top 과 나머지에서 빠지고 merge_ready 로 센다. 글 brief 첫 줄에 「머지 2」", () => {
  const w = mergeSetup();
  const b = w.brief();
  assert.deepEqual(b.top.map((c) => [c.id, c.slot, c.reason]), [["040", 1, "질문"], ["030", 4, "CI 실패"]]);
  assert.deepEqual([b.merge_ready, mgIds(b.merge_ready_cards)], [2, ["010", "020"]]);
  assert.ok(!b.cards.some((c) => ["010", "020"].includes(c.id)), "머지 카드는 지금 볼 것 자리에 없다");
  assert.equal(b.rest, 0);
  assert.equal(b.reserved, undefined, "예약이 없으면 필드가 없다");
  const text = w.q(["brief"]).split("\n");
  assert.equal(text[0], "지금 볼 것 · 머지 2");
  assert.ok(text.some((l) => /^머지 2개 \(a\/010, a\/020\) · 머지만 남았다/.test(l)), text.join("\n"));
});

test("머지 무리 ② (D1) q watch --json: CI 초록 PR 2장은 group 「머지」, 질문·CI 실패는 「내 차례」다. 큐 머리줄에 머지 수", () => {
  const w = mergeSetup();
  const m = w.watch();
  assert.equal(m.merge_ready, 2);
  const [Qa] = m.queues;
  assert.deepEqual(Qa.rows.map((r) => [r.id, r.group]), [["010", "머지"], ["020", "머지"], ["030", "내 차례"], ["040", "내 차례"]]);
  assert.deepEqual([Qa.count, Qa.mine, Qa.merge], [4, 2, 2]);
  const text = w.q(["watch", "--once", "--width", "200"]);
  assert.match(text, /지금 볼 것 2 · 머지 2 · 일꾼 차례 0/);
  assert.match(text, /▾ a · 4장 · 내 차례 2 · 머지 2\n/);
});

test("머지 무리 ③ (D2) q reserve 한 카드는 머지도 내 차례도 아닌 회색 기다림이다. brief 는 reserved 로 센다", () => {
  const w = mergeSetup();
  w.q(["reserve", "a/010"]);
  const [Qa] = w.watch().queues;
  assert.deepEqual(Qa.rows.map((r) => [r.id, r.group]), [["010", "기다림"], ["020", "머지"], ["030", "내 차례"], ["040", "내 차례"]]);
  const b = w.brief();
  assert.deepEqual([b.merge_ready, mgIds(b.merge_ready_cards), b.reserved, mgIds(b.reserved_cards)], [1, ["020"], 1, ["010"]]);
  assert.deepEqual(mgIds(b.top), ["040", "030"]);
  assert.match(w.q(["brief"]), /\n머지 예약 1개 \(a\/010\) · 러너가 CI 초록 뒤 머지한다\n/);
});

// 관제판 장면: 질문 1장, CI 초록 PR 2장, CI 실패 PR 1장, 예약한 PR 1장. caution: null 은 지금 q 가 낸 카드다(옛 q 카드는 그 필드가 없다).
const MG_SCENE = { at: ISO(T0), self: M1, read: [{ machine: M1, snap: { cap: 10, queues: [{ name: "a", inbox: 5, items: [
  it0({ state: "inbox", id: "010", kind: "question", top: "질문", title: "질문 카드", summary: "이 제안을 진행할까?", questions: [FS_QUESTION], caution: null }),
  res({ id: "020", pr: PRU(2), title: "머지 하나", caution: null, ci: FS_CI(2) }),
  res({ id: "030", pr: PRU(3), title: "머지 둘", caution: null, ci: FS_CI(3) }),
  res({ id: "040", pr: PRU(4), title: "CI 실패 카드", caution: null, ci: FS_CI(4, { state: "failure", failed: ["test"] }) }),
  res({ id: "050", pr: PRU(5), title: "예약 카드", caution: null, ci: FS_CI(5), reserve: { pr: PRU(5), head: sha("e"), at: T0, seq: 1 } }),
] }] } }] };

test("머지 무리 ④ (D3·D2) 40칸 관제판: 맨 윗줄 범례에 「● 머지 2」, 큐 머리줄에 「머지 2」. 예약 카드는 회색 기다림 줄에 「예약」. 머지 카드도 m·v·r 이 된다", async () => {
  const S = await boardOf(MG_SCENE, { W: 40, H: 24 });
  assert.deepEqual(["010", "020", "030", "040", "050"].map((id) => S.group(`m1|a|${id}`)), ["내 차례", "머지", "머지", "내 차례", "기다림"]);
  const top = S.plain.findIndex((l) => /● 내 차례/.test(l));
  assert.ok(top >= 0 && top <= 1, S.plain.join("\n"));
  assert.match(S.plain[top], /● 내 차례 2 +● 머지 2/);
  assert.match(S.screen[top], /\x1b\[36m●\x1b\[0m \x1b\[90m머지\x1b\[0m 2/, "머지 점은 청록이다");
  assert.match(S.plain.find((l) => /▾ a/.test(l)) ?? "", /내 차례 ?2 ?· ?머지 2/);
  assert.match(S.plain.find((l) => /\b050\b/.test(l)) ?? "", /예약 예약 카드/);
  for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  // 머지 카드에서도 m(머지)·v(예약 고르기)·r(예약) 이 된다.
  const V = await boardOf(MG_SCENE, { W: 40, H: 24, pick: "m1|a|020", keys: ["v"] });
  assert.deepEqual([V.b.canMerge(), V.b.canReserve(), [...V.b.s.marks]], [true, true, ["m1|a|020"]]);
  assert.match(strip(V.b.hints(200)), /m 머지/);
  // 옛 q 기기 카드(caution 필드 없음)는 가를 수 없어 지금처럼 내 차례다.
  const old = structuredClone(MG_SCENE);
  for (const it of old.read[0].snap.queues[0].items) delete it.caution;
  assert.equal((await boardOf(old, { W: 40 })).group("m1|a|020"), "내 차례");
});

test("머지 무리 ⑤ (D5) 고른 줄 바탕은 기본 반전(7)이고 Q_WATCH_SELECT 로 덮는다: 254 → 48;5;254", async () => {
  const { selectCode } = await import("./tui.mjs");
  assert.deepEqual([undefined, "", "7", "254", "238", "48;5;17"].map((v) => selectCode(v)), ["7", "7", "7", "48;5;254", "48;5;238", "48;5;17"]);
  const was = process.env.Q_WATCH_SELECT;
  try {
    delete process.env.Q_WATCH_SELECT;
    const D = await boardOf(MG_SCENE, { W: 40, select: null, pick: "m1|a|020" });
    const at = D.plain.findIndex((l) => /머지 하나/.test(l));
    assert.match(D.screen[at], /^\x1b\[7m /, "기본은 반전이다");
    assert.ok(!D.screen.some((l) => l.includes("48;5;254")));
    process.env.Q_WATCH_SELECT = "254";
    const E = await boardOf(MG_SCENE, { W: 40, select: null, pick: "m1|a|020" });
    assert.match(E.screen[E.plain.findIndex((l) => /머지 하나/.test(l))], /^\x1b\[48;5;254m /);
  } finally { if (was == null) delete process.env.Q_WATCH_SELECT; else process.env.Q_WATCH_SELECT = was; }
});

test("머지 무리 ⑥ (D6) 40칸에서 3장을 고르고 r 이면 확인 줄이 「머지 예약? y/N」으로 시작하고 잘리지 않는다. 넓으면 head 일곱 글자를 붙인다", async () => {
  const heads = { [PRU(2)]: sha("b"), [PRU(3)]: sha("c"), [PRU(4)]: sha("d") };
  const ask = async (W) => {
    const S = await boardOf(MG_SCENE, { W, H: 24, ctx: { prHead: async (u) => ({ head: heads[u] }) }, pick: "m1|a|020", keys: ["v", "j", "v", "j", "v", "r"] });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual([S.b.s.mode, S.b.s.reserve?.heads?.length], ["reserve", 3]);
    return S.b.render(W, 24).rows.map(strip).at(-1).trimEnd();
  };
  assert.equal(await ask(40), "❯ 머지 예약? y/N · 3장 · 020 030 040");
  assert.equal(await ask(140), "❯ 머지 예약? y/N · 3장 · 020 bbbbbbb 030 ccccccc 040 ddddddd");
});

test("머지 무리 ⑦ (D7) 40칸 자동 목록: 긴 기기 이름은 점 앞 8칸으로 줄고 「한 일」이 기기 앞이라 보인다", async () => {
  const sc = structuredClone(MG_SCENE);
  sc.read[0].snap.auto = [{ at: T0 - 60e3, queue: "a", id: "020", title: "머지 하나", did: "끝으로 보냄", because: "PR 이 머지됐다" }];
  sc.read[0].machine = sc.self = "someuser-macbook-pro.tail1234.ts.net";
  const Z = await boardOf(sc, { W: 40, H: 24, keys: ["G", "enter"] });
  const row = Z.plain.find((l) => /끝으로 보냄/.test(l));
  assert.ok(row, Z.plain.join("\n"));
  assert.match(row, /끝으로 보냄 +someuse… · 020/);
  for (const l of Z.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
});

// ---------- 줄기 행선지 (주인 결정 2026-12-10) ----------
// 줄기를 내보낼 때 주인이 행선지(PR base)를 고른다. 기본 브랜치로 가는 줄기 PR 은 머지가 곧 배포라 m 이 한 번 더 묻는다.
const ghSet = (w, fn) => { const s = w.g.read(); fn(s); fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(s)); };
test("행선지 ① q land --to release/x 는 base release/x 로 PR 을 열고 land.json 에 to, 줄기 PR 카드에 「행선지:」 줄을 남긴다", () => {
  const w = stemSetup();
  w.finish("로그인");
  ghSet(w, (s) => { s.refs = { main: "aaa1111", "release/x": "bbb2222" }; });
  assert.match(w.q(["land", "a", "batch/x", "--to", "release/x"]), /^a batch\/x → release\/x PR 을 열었다: https:\/\/github\.com\/z\/r\/pull\/99$/m);
  const [create] = w.creates();
  assert.match(create, /--repo z\/r --base release\/x --head batch\/x --title batch\/x 줄기를 release\/x 에 넣는다 --body /);
  assert.match(create, /이 PR 로 release\/x 에 한 번에 넣는다\. 머지는 주인이 한다/);
  assert.deepEqual([w.land()["batch/x"].to, w.land()["batch/x"].def], ["release/x", "main"]);
  const lc = w.items("a").find((x) => x.state === "inbox");
  const text = fs.readFileSync(lc.file, "utf8");
  assert.match(text, /^# 배치 batch\/x 를 release\/x 에 넣는다\n리포: z\/r\n배치 PR: batch\/x\n행선지: release\/x\n/);
  assert.deepEqual([lc.land, lc.land_to, lc.land_deploy], ["batch/x", "release/x", false]);
  assert.deepEqual(w.g.read().calls.filter((c) => c.includes("POST") && c.includes("release/")), [], "있는 가지는 만들지 않는다");
});

test("행선지 ② --to 가 없으면 지금처럼 기본 브랜치다. 카드는 「행선지: main (기본 · 배포)」다", () => {
  const w = stemSetup();
  w.finish("로그인");
  assert.match(w.q(["land", "a", "batch/x"]), /a batch\/x → main PR 을 열었다/);
  assert.match(w.creates()[0], /--base main --head batch\/x --title batch\/x 줄기를 main 에 넣는다 --body .*이 PR 로 main 에 한 번에 넣는다\(기본 브랜치 · 배포\)/s);
  assert.equal(w.land()["batch/x"].to, "main");
  const lc = w.items("a").find((x) => x.state === "inbox");
  assert.match(fs.readFileSync(lc.file, "utf8"), /^행선지: main \(기본 · 배포\)$/m);
  assert.deepEqual([lc.land_to, lc.land_deploy], ["main", true]);
});

test("행선지 ③ 원격에 없는 --to 는 --new 없이는 거절하고, --new 면 기본 브랜치 머리에서 만든 뒤 PR 을 연다", () => {
  const w = stemSetup();
  w.finish("로그인");
  assert.match(failText(() => w.q(["land", "a", "batch/x", "--to", "release/new"])), /행선지 release\/new 가 z\/r 원격에 없다\. 새로 만들려면 --to release\/new --new 를 준다\. PR 을 열지 않았다/);
  assert.match(failText(() => w.q(["land", "a", "batch/x", "--new"])), /--new 는 --to <새 가지> 와 같이 준다/);
  assert.match(failText(() => w.q(["land", "a", "batch/x", "--to", "batch/x"])), /행선지가 줄기 가지 batch\/x 와 같다/);
  assert.deepEqual(w.creates(), []);
  assert.deepEqual(w.g.read().calls.filter((c) => c.includes("POST") && c.includes("release/")), []);
  assert.equal(w.land()["batch/x"], undefined);
  const out = w.q(["land", "a", "batch/x", "--to", "release/new", "--new"]);
  assert.match(out, /^행선지 release\/new 를 main 에서 만들었다\na batch\/x → release\/new PR 을 열었다/);
  assert.deepEqual(w.g.read().calls.filter((c) => c.includes("POST") && c.includes("release/")), ["api -X POST repos/z/r/git/refs -f ref=refs/heads/release/new -f sha=aaa1111"]);
  assert.match(w.creates()[0], /--base release\/new --head batch\/x/);
  assert.equal(w.land()["batch/x"].to, "release/new");
});

test("행선지 ④ q land --dests --json 은 기본 브랜치와 release·staging·develop 가지를 이름 내림차순으로 6개까지 준다", () => {
  const w = stemSetup();
  w.finish("로그인");
  ghSet(w, (s) => { s.branches = ["main", "feature/a", "batch/x", "develop", "staging", "release/1", "release/2", "release/3", "release/4", "release/5", "release/6"]; });
  assert.deepEqual(JSON.parse(w.q(["land", "a", "batch/x", "--dests", "--json"])), { repo: "z/r", default: "main", branches: ["staging", "release/6", "release/5", "release/4", "release/3", "release/2"] });
  assert.deepEqual(w.creates(), [], "목록만 읽는다");
  assert.match(failText(() => w.q(["land", "a", "batch/none", "--dests", "--json"])), /기준 브랜치가 batch\/none 인 카드가 없다/);
});

test("행선지 ⑤ q pr 은 줄기 PR 카드의 base 가 기본 브랜치면 deploy 에 그 이름을, 아니면 null 을 준다. --merge 는 PR 의 실제 base 로 머지한다", () => {
  for (const [base, want] of [["main", "main"], ["release/x", null]]) {
    const w = stemSetup();
    w.finish("로그인");
    w.q(["land", "a", "batch/x"]);
    const lc = w.items("a").find((x) => x.state === "inbox");
    ghSet(w, (s) => { s.prs[LAND99] = { number: 99, url: LAND99, isDraft: false, state: "OPEN", title: "t", headRefOid: "beef123456", headRefName: "batch/x", baseRefName: base }; });
    const st = JSON.parse(w.q(["pr", `a/${lc.id}`, "--json"]));
    assert.deepEqual([st.action, st.deploy], ["merge", want], base);
    assert.match(w.q(["land", "a", "batch/x", "--merge", LAND99, "--head", "beef123"]), new RegExp(`batch/x → ${base} 스쿼시 머지함`));
  }
});

// 행선지 고르기 화면: 40칸 휴대폰에서 질문이 맨 앞이고, 기본 브랜치는 「기본 · 배포」다.
function destTui() {
  const w = tuiSetup();
  const g = withGh(w.env, {});
  const s = g.read();
  s.refs = { main: "aaa1111", "release/1": "r1", "release/2": "r2" };
  s.branches = ["main", "release/1", "release/2", "feature/z"];
  fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s));
  const h = w.home();
  for (const [id, title] of [["010", "로그인"], ["020", "구독"]]) withLines(card(h, "a", "done", id, { title }), "줄기: 결제 개편\n기준 브랜치: batch/결제");
  const creates = () => g.read().calls.filter((c) => c.startsWith("create"));
  return { w, g, creates, env: { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH } };
}
const destRowsOf = (snap) => { const at = snap.plain.findIndex((l) => l.includes("어디에 넣을까?")); return at < 0 ? [] : snap.plain.slice(at).map((l) => l.trimEnd()); };

test("행선지 ⑥ 관제판 x: 질문이 맨 앞인 행선지 고르기가 뜨고, 기본 브랜치는 「기본 · 배포」다. j 로 고르고 Enter 면 q land --to 로 그 가지에 PR 을 연다. 40칸에 든다", () => {
  const { w, g, creates, env } = destTui();
  const r = w.pty([
    { wait: "내보낼 수 있음" }, { keys: "x" }, { wait: "새 가지 이름" }, { snap: "pick" },
    { keys: "j" }, { snap: "moved" }, { keys: "\r" }, { wait: "줄기 PR 을 열었다" }, { snap: "done" },
  ], { cols: 40, rows: 24, env });
  const rows = destRowsOf(r.snaps.pick);
  assert.match(rows[0], /^❯ 어디에 넣을까\? j\/k Enter · Esc$/, screen(r.snaps.pick));
  assert.deepEqual(rows.slice(1, 5), ["› main · 기본 · 배포", "  release/2", "  release/1", "  새 가지 이름…"]);
  assert.deepEqual(destRowsOf(r.snaps.moved).slice(1, 3), ["  main · 기본 · 배포", "› release/2"]);
  for (const s of Object.values(r.snaps)) for (const l of s.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  assert.equal(creates().length, 1);
  assert.match(creates()[0], /--repo z\/a --base release\/2 --head batch\/결제/);
  assert.equal(g.read().calls.filter((c) => c.includes("branches?")).length, 1);
  const land = w.items("a").find((x) => x.state === "inbox");
  assert.match(fs.readFileSync(land.file, "utf8"), /^행선지: release\/2$/m);
});

test("행선지 ⑦ 관제판 x 뒤 Esc 면 PR 을 열지 않는다. 「새 가지 이름…」은 입력줄에 쓴 이름으로 --new 를 준다", () => {
  const a = destTui();
  const esc = a.w.pty([
    { wait: "내보낼 수 있음" }, { keys: "x" }, { wait: "새 가지 이름" }, { keys: "\x1b" }, { wait: "내보내기 그만" }, { snap: "esc" },
  ], { cols: 40, rows: 24, env: a.env });
  assert.match(screen(esc.snaps.esc), /내보내기 그만뒀다/);
  assert.match(inputOf(esc.snaps.esc), /^❯ Enter 열기/, "보기로 돌아온다");
  assert.deepEqual(a.creates(), []);
  assert.deepEqual(a.g.read().calls.filter((c) => c.includes("POST") && c.includes("release/")), []);
  assert.equal(a.w.items("a").filter((x) => x.state === "inbox").length, 0);
  const b = destTui();
  const fresh = b.w.pty([
    { wait: "내보낼 수 있음" }, { keys: "x" }, { wait: "새 가지 이름" }, { keys: "jjj" }, { keys: "\r" }, { wait: "새 가지 이름?" },
    { keys: "release/9" }, { snap: "typing" }, { keys: "\r" }, { wait: "줄기 PR 을 열었다" },
  ], { cols: 40, rows: 24, env: b.env });
  assert.match(fresh.snaps.typing.plain.map((l) => l.trimEnd()).join("\n"), /새 가지 이름\? Enter · Esc\n(?:.*│ )?❯ release\/9/);
  for (const l of fresh.snaps.typing.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  assert.deepEqual(b.g.read().calls.filter((c) => c.includes("POST") && c.includes("release/")), ["api -X POST repos/z/a/git/refs -f ref=refs/heads/release/9 -f sha=aaa1111"]);
  assert.match(b.creates()[0], /--base release\/9 --head batch\/결제/);
});

// 줄기 PR 카드 060 의 행선지와 m 의 PR 상태(deploy)를 바꿔 그린다.
const destScene = (to, deploy) => { const sc = structuredClone(JD_SCENE); Object.assign(sc.read[0].snap.queues[0].items.find((x) => x.id === "060"), { land_to: to, land_deploy: deploy }); return sc; };
const landPr = (base, deploy) => ({ action: "merge", label: "머지", method: "squash", method_from: "default", deploy,
  pr: { url: PRU(60), number: 60, head: sha("f"), head_branch: "stem/결제", base, additions: 1, deletions: 0, files: [] } });
async function destMerge(base, deploy, keys) {
  const calls = [];
  const q = async (args) => { calls.push(args); return args.includes("--run") ? { code: 0, out: JSON.stringify({ ok: true, action: "merge", method: "squash", url: PRU(60) }), err: "" } : { code: 0, out: JSON.stringify(landPr(base, deploy)), err: "" }; };
  const S = await boardOf(destScene(base, deploy === base), { W: 40, H: 24, color: false, pick: "m1|a|060", keys: ["m"], ctx: { q } });
  await new Promise((r) => setImmediate(r));
  const frames = [];
  for (const k of keys) { S.b.key({ name: k, text: k }); await new Promise((r) => setImmediate(r)); frames.push(S.b.render(40, 24).rows.map(strip)); }
  return { calls, frames, S };
}

test("행선지 ⑧ 줄기 PR 카드 할 일 줄은 「m 머지 → <행선지>」이고 기본 브랜치면 「(배포)」다. 옛 카드는 지금처럼이다. 40칸에 든다", async () => {
  const R = await jdBoard();
  assert.match(R.text("m1|a|060"), /할 일: 통합 시험 뒤 m으로 머지/, "행선지 줄이 없는 옛 카드");
  for (const [to, deploy, want] of [["release/x", false, /할 일: m 머지 → release\/x(?!\()/], ["main", true, /할 일: m 머지 → main\(배포\)/]]) {
    const S = await boardOf(destScene(to, deploy), { W: 40, H: 24, color: false, pick: "m1|a|060", keys: ["enter"] });
    assert.match(S.text("m1|a|060"), want);
    assert.ok(S.plain.some((l) => l.includes(`m 머지 → ${to}`)), S.plain.join("\n"));
    for (const l of S.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  }
});

test("행선지 ⑨ m: base 가 기본 브랜치인 줄기 PR 은 y 뒤에 「main 에 머지 = 배포 · y/N」을 한 번 더 묻는다. n 이면 머지하지 않고 y 면 머지한다. release/x 면 더 묻지 않는다", async () => {
  const runs = (calls) => calls.filter((a) => a.includes("--run"));
  const no = await destMerge("main", "main", ["y", "n"]);
  assert.equal(no.frames[0].at(-1).trimEnd(), "❯ main 에 머지 = 배포 · y/N");
  for (const f of no.frames) for (const l of f) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  assert.deepEqual(runs(no.calls), [], "n 이면 머지하지 않는다");
  assert.equal(no.S.b.s.mode, "view");
  const yes = await destMerge("main", "main", ["y", "y"]);
  assert.deepEqual(runs(yes.calls).map((a) => a.slice(0, 3)), [["pr", "a/060", "--run"]]);
  const rel = await destMerge("release/x", null, ["y"]);
  assert.deepEqual(runs(rel.calls).length, 1, "기본 브랜치가 아니면 지금처럼 y 한 번에 머지한다");
  assert.ok(!rel.frames.flat().some((l) => l.includes("배포 · y/N")));
});

// ---------- 여러 리포 줄기 (dotagents/360) ----------
// 줄기 카드가 리포 둘을 고치면(「리포:」 줄 2개) q land 는 리포마다 PR 하나를 열고, 줄기 PR 카드 한 장에 PR 줄을 리포 수만큼 남긴다.
const MR = { a: "https://github.com/z/app/pull/99", b: "https://github.com/z/api/pull/100" };
function multiSetup() {
  const w = stemSetup({ base: "stem/알림" });
  ghSet(w, (s) => { s.repo_urls = true; });
  // stemSetup 의 finish 는 제목을 받는 도우미다. 일꾼 터미널은 여기서 끝낸다.
  const end = (t) => { const s = w.fake(); s.terms[t] = "finished"; fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify(s)); };
  const finish = (title) => {
    w.q(["add", "--queue", "a"], `# ${title}\n리포: z/app\n리포: z/api\n기준 브랜치: stem/알림\n\n## 완료 조건\n- [ ] 된다\n`);
    w.q(["tick"]);
    const id = w.items("a").filter((x) => x.state === "todo").sort((a, b) => Number(a.id) - Number(b.id))[0].id;
    const run = w.fake().runs.filter((r) => r.labels.includes(`q.item=${id}`) && !role(r)).at(-1);
    w.q(["done"], `됐다\nPR: https://github.com/z/app/pull/${id}\nPR: https://github.com/z/api/pull/${id}`, { Q_QUEUE: "a", Q_ITEM: id });
    end(run.t);
    w.q(["ok", `a/${id}`]);
    return id;
  };
  const openPr = (url, repo, head, base = "main") => ghSet(w, (s) => { s.prs[url] = { number: Number(url.split("/").pop()), url, repo, isDraft: false, state: "OPEN", title: "t", headRefOid: head, headRefName: "stem/알림", baseRefName: base }; });
  return { ...w, finish, openPr, merges: () => w.g.read().calls.filter((c) => c.startsWith("merge ")) };
}

test("360 ① 리포 2개 줄기를 q land --to 로 내보내면 리포마다 PR 하나가 열리고, 줄기 PR 카드 한 장에 PR 줄 2개가 남는다", () => {
  const w = multiSetup();
  w.finish("영수증");
  w.finish("월별 보기");
  assert.deepEqual(w.brief().stems.map((s) => [s.branch, s.count, s.exportable, s.repos]), [["stem/알림", 2, true, ["z/app", "z/api"]]]);
  ghSet(w, (s) => { s.refs["release/1"] = "r1"; });
  const out = w.q(["land", "a", "stem/알림", "--to", "release/1"]);
  assert.match(out, /a stem\/알림 → release\/1 PR 2개를 열었다: https:\/\/github\.com\/z\/app\/pull\/99 https:\/\/github\.com\/z\/api\/pull\/100/);
  assert.match(out, /--merge https:\/\/github\.com\/z\/app\/pull\/99 --head <커밋> --merge https:\/\/github\.com\/z\/api\/pull\/100 --head <커밋>/);
  const cr = w.creates();
  assert.equal(cr.length, 2);
  assert.match(cr[0], /^create --repo z\/app --base release\/1 --head stem\/알림 --title stem\/알림 줄기를 release\/1 에 넣는다/);
  assert.match(cr[1], /^create --repo z\/api --base release\/1 --head stem\/알림/);
  assert.ok(cr[0].includes("리포 2개(z/app, z/api)"), cr[0]);
  const lands = w.items("a").filter((x) => x.state === "inbox");
  assert.equal(lands.length, 1, "줄기 PR 카드는 한 장이다");
  const text = fs.readFileSync(lands[0].file, "utf8");
  assert.deepEqual(text.match(/^PR: .*$/gm), [`PR: ${MR.a}`, `PR: ${MR.b}`]);
  assert.deepEqual(text.match(/^리포: .*$/gm), ["리포: z/app", "리포: z/api"]);
  assert.match(text, /^줄기 PR: stem\/알림$/m);
  assert.match(text, /^행선지: release\/1$/m);
  assert.deepEqual(w.land()["stem/알림"].prs.map((p) => [p.repo, p.url]), [["z/app", MR.a], ["z/api", MR.b]]);
  assert.equal(w.brief().stems, undefined, "PR 을 연 줄기는 더 내보낼 것이 없다");
  assert.match(w.q(["land", "a", "stem/알림"]), /이미 열었다: https:\/\/github\.com\/z\/app\/pull\/99 https:\/\/github\.com\/z\/api\/pull\/100/);
  assert.equal(w.creates().length, 2, "다시 불러도 새로 열지 않는다");
});

test("줄기 PR 을 열 때 하지 않고 끝낸 제안은 PR 본문 카드 목록과 줄기 PR 카드 완료 조건에 넣지 않는다", () => {
  const w = multiSetup();
  const id = w.finish("영수증");
  w.q(["propose", "--queue", "a", "--title", "안 한 제안"], "문제: …\n리포: z/app\n\n## 완료 조건\n- [ ] 된다", { Q_QUEUE: "a", Q_ITEM: id });
  const pid = w.items("a").find((x) => x.title === "안 한 제안").id;
  w.q(["ok", `a/${pid}`, "B · 하지 않는다"]);
  w.q(["land", "a", "stem/알림"]);
  const body = w.creates()[0];
  assert.ok(body.includes("카드 1장"), body);
  assert.ok(body.includes(`a/${id} 영수증`), body);
  assert.ok(!body.includes("안 한 제안"), body);
  const card = w.items("a").find((x) => x.state === "inbox");
  const text = fs.readFileSync(card.file, "utf8");
  assert.ok(!text.includes("안 한 제안"), text);
  assert.match(text, /카드 1장이 모두 끝나/);
});

test("360 ①-2 리포 2개 중 한 리포에서 PR 을 못 열면 카드를 만들지 않고 연 PR 을 알린다. 다시 내보내면 그 PR 을 이어 쓴다. 행선지가 한 리포에 없으면 어느 리포에도 열지 않는다", () => {
  const w = multiSetup();
  w.finish("영수증");
  assert.match(failText(() => w.q(["land", "a", "stem/알림", "--to", "release/9"])), /행선지 release\/9 가 z\/app 원격에 없다/);
  assert.deepEqual(w.creates(), []);
  ghSet(w, (s) => { s.create_fail = ["z/api"]; });
  assert.match(failText(() => w.q(["land", "a", "stem/알림"])), /PR 을 열지 못했다 \(z\/api\): create failed\. 앞서 연 PR: https:\/\/github\.com\/z\/app\/pull\/99/);
  assert.equal(w.items("a").filter((x) => x.state === "inbox").length, 0);
  assert.deepEqual(w.land(), {});
  w.openPr(MR.a, "z/app", "aaa1111aaa");
  ghSet(w, (s) => { s.create_fail = []; });
  assert.match(w.q(["land", "a", "stem/알림"]), /PR 2개를 열었다: https:\/\/github\.com\/z\/app\/pull\/99 https:\/\/github\.com\/z\/api\/pull\/100/);
  assert.deepEqual(w.creates().map((c) => c.split(" ")[2]), ["z/app", "z/api", "z/api"], "z/app 은 앞서 연 PR 을 쓴다");
});

test("360 ② q land --merge 는 두 리포 head 가 모두 맞을 때만 두 PR 을 머지하고, 하나라도 다르면 0개를 머지한다", () => {
  const w = multiSetup();
  w.finish("영수증");
  w.q(["land", "a", "stem/알림"]);
  w.openPr(MR.a, "z/app", "aaa1111aaa");
  w.openPr(MR.b, "z/api", "bbb2222bbb");
  const land = (...extra) => w.q(["land", "a", "stem/알림", ...extra]);
  assert.match(failText(() => land("--merge", MR.a, "--head", "aaa1111")), /stem\/알림 줄기 PR 은 2개다\. 빠진 PR: https:\/\/github\.com\/z\/api\/pull\/100/);
  assert.match(failText(() => land("--merge", MR.a, "--merge", MR.b, "--head", "aaa1111")), /--merge 2개마다 --head 를 하나씩 준다/);
  assert.match(failText(() => land("--merge", MR.a, "--head", "aaa1111", "--merge", MR.b, "--head", "0000000")),
    /https:\/\/github\.com\/z\/api\/pull\/100: 승인한 head 0000000 뒤에 PR 이 바뀌었다\(지금 bbb2222\)\. PR 2개 중 어느 것도 머지하지 않았다/);
  ghSet(w, (s) => { s.prs[MR.a].state = "CLOSED"; });
  assert.match(failText(() => land("--merge", MR.a, "--head", "aaa1111", "--merge", MR.b, "--head", "bbb2222")), /app\/pull\/99: PR 이 열려 있지 않다\(CLOSED\)\. PR 2개 중 어느 것도 머지하지 않았다/);
  assert.deepEqual(w.merges(), [], "하나라도 어긋나면 어느 PR 도 머지하지 않는다");
  ghSet(w, (s) => { s.prs[MR.a].state = "OPEN"; });
  const out = land("--merge", MR.a, "--head", "aaa1111", "--merge", MR.b, "--head", "bbb2222");
  assert.match(out, /stem\/알림 → main 스쿼시 머지함: https:\/\/github\.com\/z\/app\/pull\/99\nstem\/알림 → main 스쿼시 머지함: https:\/\/github\.com\/z\/api\/pull\/100/);
  assert.equal(w.merges().length, 2);
  assert.match(w.merges()[0], new RegExp(`^merge ${MR.a} --squash --delete-branch --match-head-commit aaa1111aaa @`));
  assert.match(w.merges()[1], new RegExp(`^merge ${MR.b} --squash --delete-branch --match-head-commit bbb2222bbb @`));
});

test("360 ②-2 관제판 m(q pr --run): 리포 2개 줄기 PR 카드는 head 를 「,」로 이어 주고, 모두 맞을 때만 두 PR 을 머지하고 카드를 끝으로 보낸다", () => {
  const w = multiSetup();
  const first = w.finish("영수증");
  w.q(["land", "a", "stem/알림"]);
  w.openPr(MR.a, "z/app", "aaa1111aaa");
  w.openPr(MR.b, "z/api", "bbb2222bbb");
  const lc = w.items("a").find((x) => x.state === "inbox");
  const st = JSON.parse(w.q(["pr", `a/${lc.id}`, "--json"]));
  assert.deepEqual([st.action, st.pr.head, st.pr.urls, st.deploy], ["merge", "aaa1111aaa,bbb2222bbb", [MR.a, MR.b], "main"]);
  assert.match(failText(() => w.q(["pr", `a/${lc.id}`, "--run", "--head", "aaa1111aaa"])), /줄기 PR 2개의 head 를 모두 --head 로 준다/);
  assert.match(failText(() => w.q(["pr", `a/${lc.id}`, "--run", "--head", "aaa1111aaa,0000000"])), /어느 것도 머지하지 않았다/);
  assert.deepEqual(w.merges(), []);
  w.q(["pr", `a/${lc.id}`, "--run", "--head", st.pr.head]);
  assert.equal(w.merges().length, 2);
  assert.equal(w.items("a").find((x) => x.id === lc.id).state, "done");
  assert.deepEqual(Object.keys(w.land()), [], "두 PR 을 머지하면 land.json 기록이 지워진다");
  assert.deepEqual(w.merged()["stem/알림"].ids, [first]);
});

test("360 ②-3 tick: 리포 2개 줄기 PR 이 모두 머지돼야 기록을 지우고, 하나만 머지됐으면 둔다", () => {
  const w = multiSetup();
  w.finish("영수증");
  w.q(["land", "a", "stem/알림"]);
  w.openPr(MR.a, "z/app", "aaa1111aaa");
  w.openPr(MR.b, "z/api", "bbb2222bbb");
  ghSet(w, (s) => { s.prs[MR.a].state = "MERGED"; });
  assert.equal(w.tick().land_cleared, undefined);
  assert.deepEqual(Object.keys(w.land()), ["stem/알림"]);
  // 10분 뒤 다시 묻는다(checked 를 지운다). 둘 다 머지됐으면 지우고 머지한 카드 번호를 남긴다.
  const lp = path.join(w.env.Q_HOME, "a", ".run", "land.json"), rec = w.land();
  delete rec["stem/알림"].checked; fs.writeFileSync(lp, JSON.stringify(rec));
  ghSet(w, (s) => { s.prs[MR.b].state = "MERGED"; });
  assert.deepEqual(w.tick().land_cleared, ["stem/알림"]);
  assert.ok(w.merged()["stem/알림"]);
});

// 관제판: 리포 2개 줄기. z/app 에는 release/1·release/2, z/api 에는 release/2·staging 이 있다. 함께 있는 가지는 release/2 뿐이다.
function multiTui() {
  const w = tuiSetup();
  const g = withGh(w.env, {});
  const s = g.read();
  Object.assign(s, { repo_urls: true, refs: { main: "aaa1111", "release/1": "r1", "release/2": "r2", staging: "s1" },
    branches_by: { "z/app": ["main", "release/1", "release/2"], "z/api": ["main", "release/2", "staging"] } });
  fs.writeFileSync(g.Q_FAKE_GH, JSON.stringify(s));
  const h = w.home();
  for (const [id, title] of [["010", "영수증"], ["020", "월별 보기"]]) withLines(card(h, "a", "done", id, { title, repo: "z/app" }), "리포: z/api\n줄기: 새알림\n기준 브랜치: stem/새알림");
  return { w, g, creates: () => g.read().calls.filter((c) => c.startsWith("create")), env: { Q_GH: g.Q_GH, Q_FAKE_GH: g.Q_FAKE_GH } };
}

test("360 ③ 관제판 x: 리포 2개 줄기도 두 리포에 함께 있는 가지와 기본 브랜치를 보이고, 고르면 리포마다 PR 을 연다", () => {
  const { w, g, creates, env } = multiTui();
  const r = w.pty([
    { wait: "내보낼 수 있음" }, { keys: "x" }, { wait: "새 가지 이름" }, { snap: "pick" },
    { keys: "j" }, { keys: "\r" }, { wait: "줄기 PR 2개를 열었다" }, { snap: "done" },
  ], { cols: 40, rows: 24, env });
  assert.doesNotMatch(screen(r.snaps.pick), /가지 목록 못 읽음|리포가 하나가 아니다/, screen(r.snaps.pick));
  assert.deepEqual(destRowsOf(r.snaps.pick).slice(1, 4), ["› main · 기본 · 배포", "  release/2", "  새 가지 이름…"]);
  for (const s of Object.values(r.snaps)) for (const l of s.plain) assert.ok(cols(l) <= 40, `${cols(l)}칸: ${l}`);
  assert.deepEqual(creates().map((c) => c.split(" ").slice(1, 7).join(" ")), ["--repo z/app --base release/2 --head stem/새알림", "--repo z/api --base release/2 --head stem/새알림"]);
  const land = w.items("a").find((x) => x.state === "inbox");
  assert.deepEqual(fs.readFileSync(land.file, "utf8").match(/^PR: .*$/gm), [`PR: ${MR.a}`, `PR: ${MR.b}`]);
  assert.equal(g.read().calls.filter((c) => c.includes("branches?")).length, 2, "리포마다 가지 목록을 읽는다");
});

test("360 ④ 관제판 줄기 패널의 카드 수는 q brief 의 stems.count 와 같다(끝 카드를 숨겨도 0장이 아니다)", () => {
  const { w, env } = multiTui();
  const count = JSON.parse(w.q(["brief", "--json"])).stems.find((s) => s.branch === "stem/새알림").count;
  assert.equal(count, 2);
  const r = w.pty([{ wait: "내보낼 수 있음" }, { keys: "\r" }, { wait: "a 카드 " }, { snap: "head" }], { env });
  assert.match(screen(r.snaps.head), new RegExp(`새알림 · a 카드 ${count}장`), screen(r.snaps.head));
  assert.doesNotMatch(screen(r.snaps.head), /a 카드 0장/);
});

// ---------- 전이 로그 ----------
// q 는 카드 상태가 바뀔 때마다 <Q_HOME>/.events.jsonl 에 한 줄을 덧붙인다. q2d 가 따라 읽어 chief 를 깨운다.
const evRows = (env) => fs.readFileSync(path.join(env.Q_HOME, ".events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const CHECK = path.join(HERE, "qlog-check.mjs");
const reconcile = (env, since = "2000-01-01T00:00:00Z") => {
  const r = spawnSync(process.execPath, [CHECK, "--home", env.Q_HOME, "--q2", path.join(env.Q_HOME, "no-q2.jsonl"), "--since", since, "--json"], { env, encoding: "utf8" });
  return { code: r.status, out: JSON.parse(r.stdout || "null"), err: r.stderr };
};

test("전이 로그: 프로세스 10개가 동시에 20줄씩 적어도 줄이 깨지지 않고 200줄이다", async () => {
  const { env } = setup();
  const title = "동시에 적는 줄이 섞이지 않는지 보려고 일부러 길게 쓴 제목 ".repeat(6);
  const one = (k, i) => new Promise((res, rej) => {
    const p = spawn(process.execPath, [Q, "add", "--queue", `c${k}`], { env, stdio: ["pipe", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => (code === 0 ? res() : rej(new Error(err))));
    p.stdin.end(`# ${title}${i}\n리포: z/z\n\n## 완료 조건\n- [ ] 된다\n`);
  });
  await Promise.all(Array.from({ length: 10 }, async (_, k) => { for (let i = 0; i < 20; i++) await one(k, i); }));
  const lines = fs.readFileSync(path.join(env.Q_HOME, ".events.jsonl"), "utf8").split("\n");
  assert.equal(lines.pop(), "", "마지막 줄도 줄바꿈으로 끝난다");
  assert.equal(lines.length, 200);
  const rows = lines.map((l) => JSON.parse(l));
  for (let k = 0; k < 10; k++) assert.equal(new Set(rows.filter((r) => r.q === `c${k}`).map((r) => r.id)).size, 20, `c${k}`);
  assert.ok(rows.every((r) => r.kind === "add" && r.to === "todo" && r.who === "unknown"));
});

test("표준 입력: 부모가 늦게 써도 q add 는 끝까지 읽는다 (EAGAIN 에서 빈 글로 끝나지 않는다)", async () => {
  const { env, items } = setup();
  const code = await new Promise((res) => {
    const p = spawn(process.execPath, [Q, "add", "--queue", "a"], { env, stdio: ["pipe", "ignore", "ignore"] });
    p.on("close", res);
    setTimeout(() => p.stdin.end(spec("늦게 준 스펙")), 300);
  });
  assert.equal(code, 0);
  assert.equal(items("a")[0].title, "늦게 준 스펙");
});

test("표준 입력: 열어 둔 채 쓰지 않는 부모에서도 인자로 준 q say 는 막히지 않는다", async () => {
  const { env, q } = setup();
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL);
  const code = await new Promise((res, rej) => {
    const p = spawn(process.execPath, [Q, "say", "a/010", "인자로 준 말"], { env, stdio: ["pipe", "ignore", "ignore"] });
    const t = setTimeout(() => { p.kill(); rej(new Error("q say 가 표준 입력을 기다렸다")); }, 5000);
    p.on("close", (c) => { clearTimeout(t); res(c); });
  });
  assert.equal(code, 0);
});

test("전이 로그: 결과·질문·답·자동·폴더 이동·제안을 모두 적고 대조 스크립트가 누락 0건을 낸다. 몰래 붙인 블록은 잡는다", () => {
  const { env, q, fake, finish } = setup();
  q(["add", "--queue", "a"], spec("결과 낼 일"));
  q(["add", "--queue", "a"], spec("물어볼 일"));
  q(["add", "--queue", "a"], spec("멈출 일"));
  q(["tick"]);
  q(["done"], "됐다", { Q_QUEUE: "a", Q_ITEM: "010" });
  q(["ask"], "A 와 B 중 무엇?\n- A: 하나\n- B: 둘 (추천)", { Q_QUEUE: "a", Q_ITEM: "020" });
  for (const r of fake().runs) if (!r.argv.includes("Q_ITEM=030")) finish(r.t);
  q(["answer", "a/020", "B"], "", { Q_FROM: "owner" });
  finish(fake().runs.find((r) => r.argv.includes("Q_ITEM=030")).t);
  q(["tick"], "", { Q_AUTO: "1" }); // 030 이 결과 없이 끝남 → 「계속」 자동 블록
  q(["propose", "--queue", "a", "--title", "제안"], PROPOSAL, { Q_QUEUE: "a", Q_ITEM: "010" });
  q(["ok", "a/010"], "", { Q_FROM: "owner" });
  const rows = evRows(env);
  const has = (pred, what) => assert.ok(rows.some(pred), `${what}: ${JSON.stringify(rows)}`);
  has((r) => r.kind === "block" && r.head === "결과" && r.id === "010" && r.who === "talk" && /^[0-9a-f]{16}$/.test(r.ref), "결과");
  has((r) => r.kind === "block" && r.head === "질문" && r.id === "020", "질문");
  has((r) => r.kind === "block" && r.head === "답" && r.id === "020" && r.who === "owner" && !r.text, "답(주인 말은 적지 않는다)");
  has((r) => r.kind === "block" && r.head === "자동" && r.id === "030" && r.who === "runner", "자동");
  has((r) => r.kind === "move" && r.id === "010" && r.from === "todo" && r.to === "inbox", "할 일 → 나에게");
  has((r) => r.kind === "move" && r.id === "010" && r.from === "inbox" && r.to === "done" && r.who === "owner", "나에게 → 끝");
  has((r) => r.kind === "propose" && r.id === "040" && r.to === "inbox", "제안");
  has((r) => r.kind === "worker_start" && r.id === "010" && r.who === "runner", "일꾼 시작");
  has((r) => r.kind === "worker_stop" && r.id === "030" && r.to === "retry", "일꾼 멈춤");
  assert.ok(rows.every((r) => !/됐다|하나|둘/.test(JSON.stringify(r))), "본문은 적지 않는다");
  // 결과 줄의 근거는 q ls 의 result_hash 와 같다
  q(["say", "a/010", "다시"], "", { Q_FROM: "owner" });
  const it = JSON.parse(q(["ls", "--json"])).queues[0].items.find((x) => x.id === "010");
  assert.equal(rows.find((r) => r.head === "결과" && r.id === "010").ref, it.result_hash);
  const ok = reconcile(env);
  assert.equal(ok.code, 0, JSON.stringify(ok.out?.log) + ok.err);
  assert.ok(ok.out.log.blocks >= 5);
  // q 를 거치지 않고 붙인 블록과 옮긴 카드는 누락으로 잡는다
  const f = path.join(env.Q_HOME, "a", "inbox", fs.readdirSync(path.join(env.Q_HOME, "a", "inbox")).find((x) => x.startsWith("020-")));
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^(# .*\n)/, `$1\n## 답 · 2099-01-01 00:00 · owner\n\n몰래\n`));
  fs.renameSync(f, path.join(env.Q_HOME, "a", "done", path.basename(f)));
  const bad = reconcile(env);
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.out.log.missing, [{ card: "a/020", head: "답", n: 1 }]);
  assert.deepEqual(bad.out.log.folder, [{ card: "a/020", log: "inbox", file: "done" }]);
});

test("전이 로그: CI 가 실패로 바뀌면 ci 줄을 적고 q2 소식이 그 카드 ID 로 chief 를 깨운다. 새 결과와 확인함은 깨우지 않는다", async () => {
  const w = prCard({ [URL35]: { number: 35, url: URL35, isDraft: false, state: "OPEN", title: "t", headRefOid: "d72c870691db27568618aa88bdbf45441975157b",
    checks: [{ name: "test", status: "IN_PROGRESS", conclusion: null }] } });
  const { createFeed } = await import("../q2/feed.mjs");
  const sent = [], logPath = path.join(w.env.Q_HOME, ".events.jsonl");
  // q2 기록(~/.q2/events.jsonl)처럼 소식과 따라 읽기 시작을 남긴다. 대조 스크립트가 전달 누락을 센다.
  const q2 = path.join(w.dir, "q2.jsonl"), rec = (event) => fs.appendFileSync(q2, JSON.stringify({ ts: new Date().toISOString(), event }) + "\n");
  const agent = { news: async (text, meta) => { sent.push({ text, ...meta }); rec({ type: "q2.news", text, ...meta }); }, note: (card, event) => rec(event) };
  const feed = createFeed({ agent, read: async () => ({ queues: [] }), logPath, statePath: path.join(w.dir, "feed.json"), tailMs: 1e9 });
  await feed.start();
  w.q(["tick"], "", { ...w.g, Q_CI: "1" });
  w.set({ checks: [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }] });
  w.q(["tick"], "", { ...w.g, Q_CI: "1" });
  w.q(["tick"], "", { ...w.g, Q_CI: "1" }); // 그대로면 다시 적지 않는다
  const ci = evRows(w.env).filter((r) => r.kind === "ci");
  assert.deepEqual(ci.map((r) => [r.from, r.to, r.head.slice(0, 7), r.who]), [[undefined, "pending", "d72c870", "runner"], ["pending", "failure", "d72c870", "runner"]]);
  await feed.tick();
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.match(sent[0].text, /a\/010 CI 실패 · head d72c870 · 실패: test/);
  w.q(["check", "a/010", "미검증", "본다"], "", { ...w.g, Q_FROM: "chief" });
  assert.equal(evRows(w.env).at(-1).kind, "check");
  assert.equal(evRows(w.env).at(-1).who, "chief");
  await feed.tick();
  assert.equal(sent.length, 1, "확인 기록은 깨우지 않는다");
  feed.stop();
  const d = JSON.parse(spawnSync(process.execPath, [CHECK, "--home", w.env.Q_HOME, "--q2", q2, "--settle", "0", "--json"], { env: w.env, encoding: "utf8" }).stdout).delivery;
  assert.deepEqual([d.started, d.wake, d.missing], [true, 1, []]);
  fs.writeFileSync(q2, fs.readFileSync(q2, "utf8").split("\n").filter((l) => !l.includes("q2.news")).join("\n"));
  const lost = JSON.parse(spawnSync(process.execPath, [CHECK, "--home", w.env.Q_HOME, "--q2", q2, "--settle", "0", "--json"], { env: w.env, encoding: "utf8" }).stdout).delivery;
  assert.deepEqual(lost.missing.map((m) => [m.card, m.kind]), [["a/010", "ci"]], "넘긴 기록이 없으면 누락으로 센다");
});

test("일꾼(Q_WORKER) 실행은 끝내기·머지·확인·예약·줄기 머지를 거절한다. 주인 말에 답하는 실행(Q_ITEM 만)은 q ok 가 된다", () => {
  const { q, fake, finish, env } = setup();
  q(["add", "--queue", "a"], spec("일"));
  q(["tick"]);
  const run = fake().runs[0];
  assert.ok(run.argv.includes("Q_WORKER=1"), "러너가 띄운 일꾼은 일꾼 표시를 받는다");
  q(["done"], "됐다", { Q_QUEUE: "a", Q_ITEM: "010", Q_WORKER: "1" });
  finish(run.t);
  const worker = { Q_QUEUE: "a", Q_ITEM: "010", Q_WORKER: "1" };
  for (const args of [["ok", "a/010"], ["check", "a/010", "확인함", "m"], ["reserve", "a/010"], ["pr", "a/010", "--run"], ["land", "a", "stem/x"]]) {
    const r = spawnSync(process.execPath, [Q, ...args], { env: { ...env, ...worker }, encoding: "utf8" });
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /일꾼은 .*결과는 q done, 질문은 q ask 로 낸다/, args.join(" "));
  }
  q(["say", "a/010", "고마워"], "", { Q_FROM: "owner" });
  const talk = fake().runs.at(-1);
  assert.ok(talk.argv.includes("Q_ITEM=010") && !talk.argv.includes("Q_WORKER=1"), "주인 말에 답하는 실행은 일꾼 표시가 없다");
  finish(talk.t);
  q(["ok", "a/010"], "", { Q_QUEUE: "a", Q_ITEM: "010" });
  assert.ok(fs.readdirSync(path.join(env.Q_HOME, "a", "done")).some((f) => f.startsWith("010-")));
});

test("q ls 는 읽는 사이 카드가 옮겨져도 죽지 않는다", async () => {
  // 다른 q 가 카드 한 장을 할 일과 나에게 사이로 쉬지 않고 옮긴다. 고치기 전 q 는 30번 중 몇 번 ENOENT 로 죽었다.
  const { env, q } = setup();
  for (let i = 0; i < 30; i++) q(["add", "--queue", "a"], spec(`카드 ${i}`));
  const todo = path.join(env.Q_HOME, "a", "todo"), inbox = path.join(env.Q_HOME, "a", "inbox");
  const mover = spawn(process.execPath, ["-e", `
    const fs = require("fs"), path = require("path"); const [a, b] = ${JSON.stringify([todo, inbox])};
    const nap = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    for (;;) { const all = fs.readdirSync(a), f = all[Math.floor(Math.random() * all.length)];
      if (f) { fs.renameSync(path.join(a, f), path.join(b, f)); fs.renameSync(path.join(b, f), path.join(a, f)); } nap(); }
  `]);
  const fails = [];
  try {
    for (let i = 0; i < 30; i++) {
      const r = await new Promise((res) => { const p = spawn(process.execPath, [Q, "ls", "--json", "--watch"], { env }); let e = ""; p.stderr.on("data", (d) => { e += d; }); p.on("close", (code) => res({ code, e })); });
      if (r.code !== 0) fails.push(r.e.split("\n").find((l) => /ENOENT|Error/.test(l)) ?? r.e);
    }
  } finally { mover.kill(); }
  assert.deepEqual(fails, []);
});

// 줄기를 q land 없이(에이전트·GitHub 에서) 행선지에 머지해도 q 가 알아챈다. 러너가 줄기 가지를 head 로 한 머지된 PR 을 찾아 land-merged 에 남긴다.
test("100 ⑧ 줄기 가지를 q 밖에서 기본 브랜치에 머지하면 tick 이 알아채 내보낼 줄기에서 빼고 land-merged 에 남긴다. 줄기→줄기 머지·카드보다 앞선 머지는 세지 않는다", () => {
  const w = stemSetup({ base: "stem/x" });
  const id = w.finish("로그인");
  assert.equal(w.brief().stems?.[0]?.exportable, true);
  const put = (url, c) => { const s = w.g.read(); s.prs[url] = { repo: "z/r", headRefName: "stem/x", state: "MERGED", url, ...c }; fs.writeFileSync(w.g.Q_FAKE_GH, JSON.stringify(s)); };
  put("https://github.com/z/r/pull/7", { baseRefName: "stem/y", mergedAt: new Date(Date.now() + 60e3).toISOString() });
  put("https://github.com/z/r/pull/8", { baseRefName: "main", mergedAt: "2020-01-01T00:00:00Z" });
  w.tick();
  assert.deepEqual(w.merged(), {}, "다른 줄기로 간 머지와 카드보다 앞선 머지는 내보낸 것이 아니다");
  put("https://github.com/z/r/pull/9", { baseRefName: "main", mergedAt: new Date(Date.now() + 60e3).toISOString() });
  // 같은 가지는 10분에 한 번만 묻는다. 시험은 물은 시각을 지워 다시 묻게 한다.
  fs.rmSync(path.join(w.env.Q_HOME, "a", ".run", "stem-check.json"), { force: true });
  const t = w.tick();
  assert.deepEqual(t.stem_landed, ["stem/x"]);
  assert.deepEqual(w.merged()["stem/x"].ids, [id]);
  assert.equal(w.merged()["stem/x"].url, "https://github.com/z/r/pull/9");
  assert.equal(w.brief().stems, undefined, "더는 내보낼 줄기가 아니다");
});

// 주인이 내보내지 않기로 한 줄기를 보고판에서 뺀다. 원격 가지·카드 파일은 그대로 두고 .run/land-dropped.json 에 「뺌」만 남긴다.
test("100 ⑨ q land --drop: 끝난 줄기를 brief·ls·watch 에서 빼고 뺌 기록(까닭·Q_FROM)만 남긴다. 남은 카드가 있으면 거절하고, 새로 끝난 카드가 있으면 다시 보인다", () => {
  const w = stemSetup({ base: "stem/x" });
  const id = w.finish("로그인");
  const dropped = () => { const p = path.join(w.env.Q_HOME, "a", ".run", "land-dropped.json"); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : {}; };
  const lsStems = () => JSON.parse(w.q(["ls", "--json", "--all"])).queues.find((x) => x.name === "a").stems.map((s) => s.branch);
  const watchText = () => w.q(["watch", "--once", "--width", "300", "--no-color"]);
  const watchStems = () => (JSON.parse(w.q(["watch", "--once", "--json"])).stems ?? []).map((s) => s.branch);
  assert.equal(w.brief().stems?.[0]?.branch, "stem/x");
  assert.deepEqual(watchStems(), ["stem/x"]);
  const cards = () => fs.readdirSync(path.join(w.env.Q_HOME, "a", "done")).sort();
  // 남은 카드가 있는 줄기는 거절한다. 남은 카드 번호를 보인다.
  w.add("결제");
  const left = w.items("a").find((x) => x.state === "todo").id;
  const r = spawnSync(process.execPath, [Q, "land", "a", "stem/x", "--drop", "안 내보낸다"], { env: w.env, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, new RegExp(`${left}\\(할 일\\)`));
  assert.deepEqual(dropped(), {});
  // 남은 카드를 끝낸다.
  w.q(["tick"]);
  const run = w.fake().runs.filter((x) => x.labels.includes(`q.item=${left}`) && !role(x)).at(-1);
  w.q(["done"], `됐다\nPR: ${LAND99}`, { Q_QUEUE: "a", Q_ITEM: left });
  const st = w.fake(); st.terms[run.t] = "finished"; fs.writeFileSync(w.env.Q_FAKE_STATE, JSON.stringify(st));
  w.q(["ok", `a/${left}`]);
  // 까닭이 없으면 거절한다.
  assert.notEqual(spawnSync(process.execPath, [Q, "land", "a", "stem/x", "--drop", ""], { env: w.env, encoding: "utf8" }).status, 0);
  const before = cards(), ghBefore = w.g.read().calls.length;
  const out = w.q(["land", "a", "stem/x", "--drop", "리포를 보관했다"], "", { Q_FROM: "owner" });
  assert.match(out, /stem\/x 줄기를 뺐다/);
  const rec = dropped()["stem/x"];
  assert.deepEqual([rec.ids, rec.why, rec.from], [[id, left], "리포를 보관했다", "owner"]);
  assert.deepEqual(w.g.read().calls.slice(ghBefore), [], "gh 를 부르지 않는다: 원격 가지를 건드리지 않는다");
  assert.deepEqual(cards(), before, "카드 파일은 그대로다");
  assert.equal(w.brief().stems, undefined, "brief 에 뺀 줄기가 없다");
  assert.deepEqual(lsStems(), [], "ls --json 에 뺀 줄기가 없다");
  assert.deepEqual(watchStems(), [], "watch --once 에 뺀 줄기가 없다");
  assert.doesNotMatch(watchText(), /내보낼 수 있음|stem\/x|운영 반영만 남음/);
  // 같은 줄기에 카드가 새로 끝나면 다시 보인다.
  const id2 = w.finish("로그인 후속");
  assert.deepEqual(w.brief().stems.map((s) => [s.branch, s.exportable]), [["stem/x", true]]);
  assert.ok(lsStems().includes("stem/x"));
  assert.deepEqual(watchStems(), ["stem/x"]);
  assert.ok(id2 !== id);
});

test("help 와 queue 스킬에 q land --drop 한 줄이 있다", () => {
  const { q } = setup();
  assert.match(q(["help"]), /\n  q land <큐> <가지> --drop "<까닭>"/);
  const skill = fs.readFileSync(path.resolve(HERE, "../../skills/queue/SKILL.md"), "utf8");
  assert.match(skill, /`q land <큐> <가지> --drop "<까닭>"`/);
});

// ---------- 관제판(q watch) 막힌 줄기·빼기 (agent-env/520) ----------
test("520 q watch: 막힌 줄기는 머리줄에 까닭이 보이고 x 는 PR 을 열려 하지 않는다. X → y 는 q land --drop 을 부른다", async () => {
  const { treeRows, lineHeadParts, Board } = await import("./tui.mjs");
  const st = { machine: "m1", queue: "skills", branch: "stem/handover-guide", topic: "검사기", count: 1, ids: ["010"], exportable: false, blocked: "리포 보관됨" };
  const heads = treeRows([], { stems: [st], lines: [] }).filter((r) => r.stem);
  assert.equal(heads.length, 1);
  assert.match(lineHeadParts(heads[0].line)[1].map((x) => x[1]).join(""), /리포 보관됨 · X 빼기/);
  assert.equal(treeRows([], { stems: [{ ...st, blocked: undefined }], lines: [] }).filter((r) => r.stem).length, 0, "내보낼 수도 막히지도 않은 줄기는 머리줄이 없다");
  assert.match(lineHeadParts({ ...heads[0].line, stem: { ...st, blocked: undefined, exportable: true, failed: { error: "x" } } })[1].map((x) => x[1]).join(""), /내보낼 수 있음 · 내보내기 실패/);
  const calls = [];
  const b = new Board({ self: "m1", fmt: { hm: () => "00:00" }, chatLine: () => "", inboxMark: () => "결과", q: async (args, remote) => { calls.push([args, remote]); return { code: 0, out: "뺐다", err: "" }; } }, { color: false });
  b.draw = () => {}; b.localChanged = () => {};
  b.curLine = () => heads[0].line;
  await b.exportStem();
  assert.deepEqual(calls, [], "x 는 막힌 줄기에 q land 를 부르지 않는다");
  assert.match(b.s.notice?.text ?? JSON.stringify(b.s.notice), /리포 보관됨 · PR 을 열지 않는다 · X 로 뺀다/);
  b.askDropStem();
  assert.equal(b.s.mode, "dropstem");
  b.dropStemNo();
  assert.deepEqual([b.s.mode, calls.length], ["view", 0]);
  b.askDropStem();
  await b.dropStemYes();
  assert.deepEqual(calls, [[["land", "skills", "stem/handover-guide", "--drop", "리포 보관됨"], null]]);
});
