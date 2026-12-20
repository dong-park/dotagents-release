// node --test pi/test_model_fallback.mjs
// 한도에 걸리면 다음 모델로 잇는 일(pi/extensions/model-fallback)을 본다.
// 앞쪽은 고르기·한도 읽기 함수, 뒤쪽은 가짜 모델 서버에 진짜 pi 를 붙여 돌린다. 가짜 모델은 실제로 받은 두 한도 문구를 낸다.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as core from "./extensions/model-fallback/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.join(HERE, "extensions", "model-fallback");
const PI_ROLE = path.join(HERE, "bin", "pi-role");
const MIN = 60_000;
// 실제 세션에 남은 두 한도 문구.
const CODEX = "Codex error: The usage limit has been reached";
const DEVIN = (min) => `Rate limit (resource_exhausted: Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different model. Your limit will reset in ${min} minutes (at 03:01 UTC).)`;

function sandbox(roles, auth = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mf-test-"));
  const rolesFile = path.join(dir, "roles.json");
  fs.writeFileSync(rolesFile, JSON.stringify({ waitMinutes: 30, holdMinutes: 60, otherCompany: ["review"], roles }));
  const agent = path.join(dir, "agent");
  fs.mkdirSync(agent, { recursive: true });
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ retry: { enabled: true, maxRetries: 1, baseDelayMs: 10 } }));
  if (auth) fs.writeFileSync(path.join(agent, "auth.json"), JSON.stringify(Object.fromEntries(auth.map((p) => [p, { type: "oauth" }]))));
  const env = { AGENT_MODEL_ROLES: rolesFile, AGENT_MODEL_STATE_DIR: path.join(dir, "state"), PI_CODING_AGENT_DIR: agent };
  return { dir, env, rolesFile, agent };
}
// 함수 시험은 환경 변수로 파일 자리를 돌린다.
function withEnv(env, fn) {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
}

// ---------- 한도 읽기 ----------
test("두 한도 문구를 한도로 읽는다. codex 는 계정 한도, devin 은 해제 시각이 있다", () => {
  const now = Date.parse("2026-12-01T02:43:00Z");
  const a = core.limitOf(CODEX, { now });
  assert.equal(a.scope, "provider");
  assert.equal(a.known, false);
  assert.equal(a.until, now + 60 * MIN, "해제 시각을 모르면 holdMinutes 동안 건너뛴다");
  const b = core.limitOf(DEVIN(18), { now });
  assert.equal(b.scope, "model");
  assert.equal(b.known, true);
  assert.equal(b.until, now + 18 * MIN);
  assert.equal(core.limitOf(DEVIN(18).replace("18 minutes", "2 hours 34 minutes"), { now }).until, now + 154 * MIN);
  assert.equal(core.limitOf(`429: {"message":"${CODEX}","type":"x"}`, { now }).scope, "provider");
});

test("한도가 아닌 오류는 한도로 보지 않는다", () => {
  for (const e of ["Connection error.", "500 Internal server error", "terminated", "400 invalid_request_error: bad tool schema",
    "prompt is too long: 250000 tokens > 200000 maximum", "context_length_exceeded", "Response was truncated", ""]) {
    assert.equal(core.limitOf(e), null, e);
  }
});

test("해제 시각을 여러 꼴에서 읽는다", () => {
  const now = Date.parse("2026-12-01T02:00:00Z");
  assert.equal(core.resetOf("try again in 5m30s", now), null, "붙여 쓴 단위는 읽지 않는다");
  assert.equal(core.resetOf("Please retry after 30 seconds", now), now + 30_000);
  assert.equal(core.resetOf("limit resets in 1 hour", now), now + 60 * MIN);
  assert.equal(core.resetOf("(at 03:01 UTC)", now), Date.parse("2026-12-01T03:01:00Z"));
  assert.equal(core.resetOf("(at Dec 1 02:01 UTC)", now), Date.parse("2026-12-01T02:01:00Z"));
  assert.equal(core.resetOf("(at 01:30 UTC)", now), Date.parse("2026-12-02T01:30:00Z"), "지난 시각이면 다음 날이다");
});

test("여러 pi 가 한꺼번에 한도를 적어도 하나도 잃지 않는다", async () => {
  const s = sandbox({ w: ["a/m1"] });
  const n = 20;
  const script = `import * as core from ${JSON.stringify(path.join(EXT, "core.mjs"))};
const i = Number(process.argv[2]);
core.markLimit(\`p\${i}/m\${i}\`, core.limitOf("Rate limit. Your limit will reset in 40 minutes"));`;
  const file = path.join(s.dir, "mark.mjs");
  fs.writeFileSync(file, script);
  await Promise.all(Array.from({ length: n }, (_, i) => run(process.execPath, [file, String(i)], s.env)));
  const all = withEnv(s.env, () => core.readLimits());
  assert.equal(Object.keys(all).length, n);
});

test("회사는 provider 가 아니라 모델 이름으로 본다", () => {
  assert.equal(core.companyOf("devin/claude-opus-5-5:high"), "anthropic");
  assert.equal(core.companyOf("anthropic/claude-opus-5-5"), "anthropic");
  assert.equal(core.companyOf("openai-codex/gpt-6.1-sol:high"), "openai");
  assert.equal(core.companyOf("devin/gpt-6-1-sol"), "openai");
  assert.equal(core.companyOf("devin/gemini-4-argon"), "google");
  assert.equal(core.companyOf("devin/grok-4-7"), "xai");
  assert.equal(core.companyOf("openrouter/anthropic/claude-x"), "anthropic");
});

// ---------- 고르기 ----------
test("역할 파일이 리포에 하나 있고 각 역할의 첫 모델은 지금 쓰는 모델이다", () => {
  const cfg = core.loadRoles(path.join(HERE, "model-roles.json"));
  assert.deepEqual(Object.keys(cfg.roles).sort(), ["architecture", "bot-worker", "coding", "q-checker", "q-summary", "q-worker", "recon", "review", "review-fast"]);
  assert.equal(cfg.roles["q-worker"][0], "default", "q 러너는 지금 pi 기본 모델로 띄웠다");
  assert.equal(cfg.roles["bot-worker"][0], "default", "bot 일꾼 쓰레드는 지금 pi 기본 모델로 띄웠다");
  assert.equal(cfg.roles.review[0], "openai-codex/gpt-6.1-sol:high", "delegate 표의 review 모델");
  assert.equal(cfg.roles.recon[0], "anthropic/claude-haiku-5-5:low");
  assert.equal(cfg.roles.coding[0], "anthropic/claude-opus-5-5:medium");
  assert.equal(cfg.roles.architecture[0], "anthropic/claude-opus-5-5:high");
  assert.equal(cfg.waitMinutes, 30);
  for (const r of ["review", "review-fast"]) {
    const companies = new Set(cfg.roles[r].map(core.companyOf));
    assert.ok(companies.size >= 3, `${r} 는 세 회사 이상을 둔다: 작성 모델 회사를 빼도 남는다`);
  }
  assert.equal(core.parseSpec("default"), null);
});

test("한도에 걸린 모델은 해제 시각 전까지 처음부터 건너뛴다", () => {
  const s = sandbox({ w: ["a/m1:high", "b/m2", "c/m3"] });
  withEnv(s.env, () => {
    const now = Date.parse("2026-12-01T02:43:00Z");
    assert.equal(core.pick("w", { now }).model, "a/m1:high");
    core.markLimit("a/m1", core.limitOf(DEVIN(18), { now }), now);
    const r = core.pick("w", { now: now + MIN });
    assert.equal(r.model, "b/m2");
    assert.deepEqual(core.skipLines(r), [`a/m1:high 한도 → b/m2 · w · ${core.untilText({ until: now + 18 * MIN })}`]);
    assert.equal(core.pick("w", { now: now + 17 * MIN }).model, "b/m2", "해제 전");
    assert.equal(core.pick("w", { now: now + 18 * MIN + 1 }).model, "a/m1:high", "해제 뒤에는 첫 모델로 돌아간다");
    // codex 는 계정 한도라 같은 provider 의 다른 모델도 건너뛴다.
    core.markLimit("b/other", core.limitOf(CODEX, { now }), now);
    assert.equal(core.pick("w", { now: now + MIN }).model, "c/m3");
  });
});

test("리뷰 역할은 작성 모델과 같은 회사 모델로 바꾸지 않는다", () => {
  const s = sandbox({ review: ["codex/gpt-x:high", "devin/claude-x", "devin/gemini-x"] }, ["devin"]);
  withEnv(s.env, () => {
    const now = Date.now();
    core.markLimit("codex/gpt-x", core.limitOf(CODEX, { now }), now);
    const r = core.pick("review", { author: "anthropic/claude-opus-5-5", now });
    assert.equal(r.model, "devin/gemini-x");
    assert.deepEqual(r.skipped.map((x) => `${x.model} ${x.why}`), ["codex/gpt-x:high 한도", "devin/claude-x 같은 회사"]);
    core.markLimit("devin/gemini-x", core.limitOf(DEVIN(200), { now }), now);
    const n = core.pick("review", { author: "anthropic/claude-opus-5-5", now });
    assert.equal(n.model, undefined, "같은 회사 모델만 남으면 고르지 않는다");
    assert.ok(n.none);
    assert.equal(core.pick("review", { author: "openai-codex/gpt-6.2-sol", now }).model, "devin/claude-x", "작성 모델이 다르면 그 회사가 빠진다");
  });
});

test("쓸 모델이 없으면 해제가 30분 안일 때만 기다린다", () => {
  const s = sandbox({ w: ["a/m1", "b/m2"] });
  withEnv(s.env, () => {
    const now = Date.parse("2026-12-01T02:43:00Z");
    core.markLimit("a/m1", core.limitOf(DEVIN(25), { now }), now);
    core.markLimit("b/m2", core.limitOf(DEVIN(40), { now }), now);
    const w = core.pick("w", { now });
    assert.deepEqual(w.wait, { model: "a/m1", until: now + 25 * MIN });
    assert.match(core.waitLine(w, now), /^모든 모델 한도 · w · a\/m1 해제 \d\d:\d\d까지 25분 기다린다$/);
    core.markLimit("a/m1", core.limitOf(DEVIN(31), { now }), now);
    const n = core.pick("w", { now });
    assert.ok(n.none);
    assert.match(core.noneLine(n), /^쓸 모델 없음 · w · a\/m1 「Rate limit \(resource_exhausted: Reached free model rate limit\..*」 해제 \d\d:\d\d · b\/m2 「.*」 해제 \d\d:\d\d$/);
    // 해제 시각을 모르는 한도는 기다리지 않는다.
    core.markLimit("a/m1", core.limitOf(CODEX, { now }), now);
    core.markLimit("b/m2", core.limitOf(CODEX, { now: now - 50 * MIN }), now - 50 * MIN);
    assert.ok(core.pick("w", { now }).none);
  });
});

test("default 는 그 기기 pi 설정의 기본 모델이다", () => {
  const s = sandbox({ w: ["default", "anthropic/claude-opus-5-5:xhigh", "b/m2"] }, ["anthropic"]);
  fs.writeFileSync(path.join(s.agent, "settings.json"), JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-opus-5-5", defaultThinkingLevel: "xhigh" }));
  withEnv(s.env, () => {
    assert.deepEqual(core.resolveList(["default", "anthropic/claude-opus-5-5:xhigh", "b/m2"]).map((p) => p.spec), ["anthropic/claude-opus-5-5:xhigh", "b/m2"], "겹치면 한 번만");
    assert.equal(core.pick("w").model, "anthropic/claude-opus-5-5:xhigh");
  });
});

test("이 기기에 로그인이 없는 provider 의 모델은 건너뛴다", () => {
  const s = sandbox({ w: ["openai-codex/gpt-x", "devin/claude-x", "mine/m1"] }, ["devin"]);
  withEnv(s.env, () => {
    const r = core.pick("w");
    assert.equal(r.model, "devin/claude-x");
    assert.deepEqual(r.skipped, [{ model: "openai-codex/gpt-x", why: "쓸 수 없음" }]);
    process.env.PI_CODING_AGENT_DIR = path.join(s.dir, "nowhere");
    assert.equal(core.pick("w").model, "mine/m1", "직접 등록한 provider 는 있다고 본다");
  });
});

test("--no-extensions 로 부를 때 다시 걸 provider 패키지는 역할 모델의 것 가운데 깔린 것만이다", () => {
  const s = sandbox({ review: ["openai-codex/gpt-x", "devin/gpt-y", "devin/gemini-z"], w: ["a/m1"] });
  const cfgFile = JSON.parse(fs.readFileSync(s.rolesFile, "utf8"));
  fs.writeFileSync(s.rolesFile, JSON.stringify({ ...cfgFile, providerPackages: { devin: "@buyong/pi-devin", other: "pi-other" } }));
  withEnv(s.env, () => {
    assert.deepEqual(core.providerExtensionDirs("review"), [], "깔리지 않았으면 걸지 않는다");
    const d = path.join(s.agent, "npm", "node_modules", "@buyong", "pi-devin");
    fs.mkdirSync(d, { recursive: true });
    assert.deepEqual(core.providerExtensionDirs("review"), [d]);
    assert.deepEqual(core.providerExtensionDirs("w"), []);
  });
});

// ---------- 가짜 모델로 돌리기 ----------
// 가짜 서버: OpenAI Chat Completions 꼴. fail[모델] 이 있으면 그 상태와 문구로 실패한다. untilMs 가 지나면 성공한다.
function fakeServer(fail) {
  const started = Date.now();
  const requests = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const j = JSON.parse(body || "{}");
      requests.push(j.model);
      const f = fail[j.model];
      if (f && !(f.untilMs && Date.now() - started > f.untilMs)) {
        res.writeHead(f.status ?? 429, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: f.text, type: "error" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`);
      chunk({ id: "1", object: "chat.completion.chunk", model: j.model, choices: [{ index: 0, delta: { role: "assistant", content: `${j.model} 가 답했다` }, finish_reason: null }] });
      chunk({ id: "1", object: "chat.completion.chunk", model: j.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve({ port: srv.address().port, requests, close: () => srv.close() })));
}
// 가짜 provider: 회사가 보이게 모델 이름을 짓는다. fa=anthropic(claude), fb=openai(gpt), fc=google(gemini).
const FAKE_EXT = `export default function (pi: any) {
  const m = (id: string) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 });
  const base = \`http://127.0.0.1:\${process.env.FAKE_PORT}/v1\`;
  pi.registerProvider("fa", { baseUrl: base, apiKey: "x", api: "openai-completions", models: [m("claude-a"), m("claude-b")] });
  pi.registerProvider("fb", { baseUrl: base, apiKey: "x", api: "openai-completions", models: [m("gpt-a")] });
  pi.registerProvider("fc", { baseUrl: base, apiKey: "x", api: "openai-completions", models: [m("gemini-a")] });
}
`;
function run(cmd, args, env, input = "") {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, PI_OFFLINE: "1", ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.end(input);
    child.on("exit", (code) => resolve({ code, out, err }));
  });
}
async function piSetup(roles, fail) {
  const s = sandbox(roles);
  const fake = path.join(s.dir, "fake.ts");
  fs.writeFileSync(fake, FAKE_EXT);
  const srv = await fakeServer(fail);
  const env = { ...s.env, FAKE_PORT: String(srv.port) };
  for (const k of ["AGENT_MODEL_ROLE", "AGENT_MODEL_AUTHOR", "PI_PROVIDER", "PI_MODEL"]) env[k] = "";
  // pi 를 바로 부른다(q 러너와 같은 꼴). 확장은 이 리포의 것만 건다.
  const pi = (role, model, extra = {}) => run("pi", ["-p", "--no-session", "-ne", "-e", fake, "-e", EXT, "--model", model, "일을 한다"], { ...env, AGENT_MODEL_ROLE: role, ...extra });
  // pi-role 로 부른다(일꾼 리뷰·delegate 와 같은 꼴).
  const piRole = (role, extra = [], more = {}) => run(PI_ROLE, [role, ...extra, "--", "-p", "--no-session", "-ne", "-e", fake, "일을 한다"], { ...env, ...more });
  const logText = () => { try { return fs.readFileSync(path.join(env.AGENT_MODEL_STATE_DIR, "model-fallback.log"), "utf8"); } catch { return ""; } };
  return { ...s, env, srv, pi, piRole, logText };
}
const show = (name, r) => process.stdout.write(`\n── ${name} (끝 코드 ${r.code})\n${r.err.trim() ? `stderr: ${r.err.trim().split("\n").join("\nstderr: ")}\n` : ""}stdout: ${r.out.trim()}\n`);

test("가짜 모델: 첫 모델이 codex 한도 문구를 내면 다음 모델로 같은 일을 잇고 로그에 한 줄을 남긴다", async () => {
  const t = await piSetup({ "q-worker": ["fa/claude-a", "fb/gpt-a"] }, { "claude-a": { status: 400, text: CODEX } });
  try {
    const r = await t.pi("q-worker", "fa/claude-a");
    show("codex 한도", r);
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), "gpt-a 가 답했다");
    assert.match(r.err, /fa\/claude-a 한도 → fb\/gpt-a · q-worker · 해제 모름/);
    assert.match(t.logText(), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d fa\/claude-a 한도 → fb\/gpt-a · q-worker · 해제 모름$/m);
    assert.deepEqual(t.srv.requests, ["claude-a", "gpt-a"]);
  } finally { t.srv.close(); }
});

test("가짜 모델: devin 속도 한도 문구는 pi 가 한 번 다시 해 본 뒤 다음 모델로 잇는다", async () => {
  const t = await piSetup({ "q-worker": ["fc/gemini-a", "fa/claude-a"] }, { "gemini-a": { status: 429, text: DEVIN(18) } });
  try {
    const r = await t.pi("q-worker", "fc/gemini-a");
    show("devin 한도", r);
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), "claude-a 가 답했다");
    assert.match(r.err, /fc\/gemini-a 한도 → fa\/claude-a · q-worker · 해제 \d\d:\d\d/);
    assert.deepEqual(t.srv.requests, ["gemini-a", "gemini-a", "claude-a"], "pi 의 다시 하기 한 번 뒤 바꾼다");
    const lim = withEnv(t.env, () => core.readLimits());
    assert.ok(Math.abs(lim["model:fc/gemini-a"].until - (Date.now() + 18 * MIN)) < MIN, "해제 시각은 문구의 18분 뒤");
  } finally { t.srv.close(); }
});

test("가짜 모델: 한도에 걸린 모델은 다음 실행에서 처음부터 건너뛴다", async () => {
  const t = await piSetup({ "q-worker": ["fa/claude-a", "fb/gpt-a"] }, { "claude-a": { status: 400, text: CODEX } });
  try {
    await t.pi("q-worker", "fa/claude-a");
    t.srv.requests.length = 0;
    const r = await t.pi("q-worker", "fa/claude-a");
    show("다음 실행 (--model fa/claude-a 로 불러도)", r);
    assert.equal(r.out.trim(), "gpt-a 가 답했다");
    assert.deepEqual(t.srv.requests, ["gpt-a"], "한도 모델에는 보내지 않는다");
    assert.match(r.err, /fa\/claude-a 한도 → fb\/gpt-a/);
    const p = await t.piRole("q-worker");
    show("다음 실행 (pi-role)", p);
    assert.match(p.err, /fa\/claude-a 한도 → fb\/gpt-a · q-worker · 해제 모름/);
    assert.equal(p.out.trim(), "gpt-a 가 답했다");
    assert.deepEqual(t.srv.requests, ["gpt-a", "gpt-a"]);
    const pick = await run(PI_ROLE, ["--pick", "q-worker"], t.env);
    assert.equal(pick.out.trim(), "fb/gpt-a");
  } finally { t.srv.close(); }
});

test("가짜 모델: 리뷰 역할은 작성 모델과 같은 회사 모델로 바꾸지 않는다", async () => {
  const roles = { review: ["fb/gpt-a", "fa/claude-b", "fc/gemini-a"] };
  const t = await piSetup(roles, { "gpt-a": { status: 400, text: CODEX } });
  try {
    const r = await t.piRole("review", ["--author", "anthropic/claude-opus-5-5"]);
    show("리뷰 · 작성 모델 claude", r);
    assert.equal(r.out.trim(), "gemini-a 가 답했다");
    assert.match(r.err, /fb\/gpt-a 한도 → fc\/gemini-a · review/);
    assert.ok(!t.srv.requests.includes("claude-b"), "claude 모델로 가지 않는다");
    // 리뷰를 부른 pi 의 모델(PI_PROVIDER/PI_MODEL)이 작성 모델이다.
    const e = await t.piRole("review", [], { PI_PROVIDER: "anthropic", PI_MODEL: "claude-opus-5-5" });
    show("리뷰 · 부른 pi 의 모델이 claude", e);
    assert.equal(e.out.trim(), "gemini-a 가 답했다");
  } finally { t.srv.close(); }
  const t2 = await piSetup({ review: ["fb/gpt-a", "fa/claude-b"] }, { "gpt-a": { status: 400, text: CODEX } });
  try {
    const r = await t2.pi("review", "fb/gpt-a", { AGENT_MODEL_AUTHOR: "anthropic/claude-opus-5-5" });
    show("리뷰 · 같은 회사만 남음", r);
    assert.notEqual(r.code, 0);
    assert.deepEqual(t2.srv.requests, ["gpt-a"], "claude-b 로 바꾸지 않는다");
    assert.match(r.err, /쓸 모델 없음 · review · fb\/gpt-a 「400.*Codex error: The usage limit has been reached.*」 해제 모름 · fa\/claude-b 같은 회사/);
  } finally { t2.srv.close(); }
});

test("가짜 모델: 쓸 모델이 없고 해제가 30분 안이면 기다렸다 같은 일을 잇는다", async () => {
  // 두 모델 모두 「3초 뒤 다시」를 말한다. 해제 뒤(5초 여유)에 첫 모델로 잇는다.
  const t = await piSetup({ "q-worker": ["fa/claude-a", "fb/gpt-a"] }, {
    "claude-a": { status: 400, text: "usage limit reached. Please retry after 3 seconds", untilMs: 3000 },
    "gpt-a": { status: 400, text: "usage limit reached. Please retry after 60 seconds" },
  });
  try {
    const t0 = Date.now();
    const r = await t.pi("q-worker", "fa/claude-a");
    show("30분 안 기다림", r);
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), "claude-a 가 답했다");
    assert.match(r.err, /fa\/claude-a 한도 → fb\/gpt-a/);
    assert.match(r.err, /모든 모델 한도 · q-worker · fa\/claude-a 해제 \d\d:\d\d까지 1분 기다린다/);
    assert.ok(Date.now() - t0 >= 3000, "해제 시각까지 기다렸다");
    assert.deepEqual(t.srv.requests, ["claude-a", "gpt-a", "claude-a"]);
  } finally { t.srv.close(); }
});

test("가짜 모델: 쓸 모델이 없고 해제가 30분 넘게 남으면 「못 한 것」에 쓸 줄을 남기고 멈춘다", async () => {
  const t = await piSetup({ review: ["fb/gpt-a", "fc/gemini-a"] }, { "gpt-a": { status: 400, text: CODEX }, "gemini-a": { status: 429, text: DEVIN(45) } });
  try {
    const r = await t.piRole("review", ["--author", "anthropic/claude-opus-5-5"]);
    show("30분 넘음 · 첫 실행", r);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /fb\/gpt-a 한도 → fc\/gemini-a/);
    assert.match(r.err, /쓸 모델 없음 · review · fb\/gpt-a 「.*Codex error: The usage limit has been reached.*」 해제 모름 · fc\/gemini-a 「.*Reached free model rate limit.*」 해제 \d\d:\d\d/);
    t.srv.requests.length = 0;
    const again = await t.piRole("review", ["--author", "anthropic/claude-opus-5-5"]);
    show("30분 넘음 · 다음 실행", again);
    assert.equal(again.code, 3, "pi 를 띄우지 않고 3 으로 끝난다");
    assert.deepEqual(t.srv.requests, []);
    assert.match(again.err, /^쓸 모델 없음 · review · /m);
    // pi 를 바로 불러도 시작에서 멈춘다. AGENT_MODEL_REPORT 를 주면 같은 줄을 그 파일에도 적는다(q 러너의 검토).
    const report = path.join(t.dir, "report.json");
    const direct = await t.pi("review", "fb/gpt-a", { AGENT_MODEL_AUTHOR: "anthropic/claude-opus-5-5", AGENT_MODEL_REPORT: report });
    assert.equal(direct.code, 3);
    assert.deepEqual(t.srv.requests, []);
    const rep = JSON.parse(fs.readFileSync(report, "utf8"));
    assert.equal(rep.role, "review");
    assert.match(rep.line, /^쓸 모델 없음 · review · fb\/gpt-a 「.*Codex error.*」 해제 모름/);
  } finally { t.srv.close(); }
});

test("가짜 모델: 한도가 아닌 오류에는 모델을 바꾸지 않는다", async () => {
  const t = await piSetup({ "q-worker": ["fa/claude-a", "fb/gpt-a"] }, { "claude-a": { status: 400, text: "invalid_request_error: tools.0.name is invalid" } });
  try {
    const report = path.join(t.dir, "report.json");
    const r = await t.pi("q-worker", "fa/claude-a", { AGENT_MODEL_REPORT: report });
    show("한도 아닌 오류", r);
    assert.equal(fs.existsSync(report), false, "한도가 아니면 까닭 파일을 쓰지 않는다");
    assert.equal(r.code, 1);
    assert.deepEqual(t.srv.requests, ["claude-a"]);
    assert.doesNotMatch(r.err, /한도 →/);
    assert.match(r.err, /invalid_request_error/);
    assert.equal(t.logText(), "");
    assert.deepEqual(withEnv(t.env, () => core.readLimits()), {}, "한도로 적지 않는다");
  } finally { t.srv.close(); }
});

test("pi-role --timeout 은 모델이 도는 시간만 재서 끊는다", async () => {
  const s = sandbox({ w: ["a/m1"] });
  const fakePi = path.join(s.dir, "fake-pi");
  fs.writeFileSync(fakePi, "#!/bin/sh\necho \"args: $*\" >&2\necho \"role=$AGENT_MODEL_ROLE\" >&2\nsleep 5\n");
  fs.chmodSync(fakePi, 0o755);
  const r = await run(PI_ROLE, ["w", "--timeout", "1", "--", "-p", "-ne", "hi"], { ...s.env, PI_ROLE_PI: fakePi });
  assert.equal(r.code, 124);
  assert.match(r.err, /args: -p -ne hi -e .*model-fallback --model a\/m1/);
  assert.match(r.err, /role=w/);
  assert.match(r.err, /a\/m1 1초 초과로 끊었다 · w/);
});
