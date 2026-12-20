// 실행: node tools/term/test_term.mjs  (node --test 로도 돈다)
// 가짜 rex(testdata/fake-rex.mjs)와 가짜 ssh(testdata/fake-ssh.sh)로 명령마다 정상·없는 블록·rex 없음(ENOENT)을 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TERM = path.join(HERE, "term.mjs");
const FAKE_REX = path.join(HERE, "testdata", "fake-rex.mjs");
const FAKE_SSH = path.join(HERE, "testdata", "fake-ssh.sh");
const OUTSIDE = ["REX_BLOCK", "REX_SERVER", "REX_BIN_DIR", "TERM_REX", "TERM_SSH", "TERM_MACHINE", "TERM_MACHINES_FILE", "TERM_REMOTE_CMD"];

const LIVE = "block:11111111-1111-1111-1111-111111111111";
const LIVE_ID = "11111111-1111-1111-1111-111111111111";
const REMOTE = "block:22222222-2222-2222-2222-222222222222";
const REMOTE_ID = "22222222-2222-2222-2222-222222222222";

function world({ hosts = [], check = {}, remote = true } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "term-test-")));
  const worldFile = path.join(home, "world.json");
  const machines = {
    local: {
      sessions: [{ session_id: "session:s1", label: "main" }],
      blocks: [{ block_id: LIVE, label: "pi-agent", window_id: "window:w0", session_id: "session:s1", screen: "line1\nline2\nline3\n\n" }],
    },
  };
  if (remote) machines.homebox = { sessions: [{ session_id: "session:r1", label: "far" }], blocks: [{ block_id: REMOTE, label: "far-pi", window_id: "window:rw", session_id: "session:r1", screen: "remote screen\n" }] };
  fs.writeFileSync(worldFile, JSON.stringify({ machines, hosts, check }));
  const sshRoot = path.join(home, "ssh");
  fs.mkdirSync(path.join(sshRoot, "homebox"), { recursive: true });
  const machinesFile = path.join(home, "machines.txt");
  fs.writeFileSync(machinesFile, "# 기기\nhomebox\n");
  const env = { ...process.env };
  for (const k of OUTSIDE) delete env[k];
  Object.assign(env, {
    HOME: home, TERM_REX: FAKE_REX, TERM_SSH: FAKE_SSH, TERM_MACHINE: "mac", TERM_MACHINES_FILE: machinesFile, TERM_POLL_MS: "50",
    FAKE_REX_WORLD: worldFile, FAKE_REX_LOG: path.join(home, "rex.log"), FAKE_SSH_ROOT: sshRoot, FAKE_SSH_LOG: path.join(home, "ssh.log"),
  });
  const term = (args, more = {}) => {
    const r = spawnSync("node", [TERM, ...args], { env: { ...env, ...more }, cwd: home, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
  };
  const calls = () => { try { return fs.readFileSync(env.FAKE_REX_LOG, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse); } catch { return []; } };
  const state = (h = home) => path.join(h, ".local", "state", "dotagents");
  const putStatus = (id, v, h = home) => { fs.mkdirSync(path.join(state(h), "agent-status"), { recursive: true }); fs.writeFileSync(path.join(state(h), "agent-status", `${id}.json`), JSON.stringify(v, null, 2)); };
  const putRecord = (id, v, h = home) => { fs.mkdirSync(path.join(state(h), "term"), { recursive: true }); fs.writeFileSync(path.join(state(h), "term", `${id}.json`), JSON.stringify(v)); };
  return { home, env, term, calls, state, putStatus, putRecord, remoteHome: path.join(sshRoot, "homebox") };
}
const NO_REX = { TERM_REX: "/nonexistent/rex" };

// ── run ──
test("run: 감싸기로 블록을 --focus=false 로 띄우고 끝난 뒤 종료 코드·이름·라벨·cwd 를 남긴다", () => {
  const w = world();
  const r = w.term(["run", "--name", "t1", "--label", "q.card=240", "--label", "role=worker", "--env", "FOO=bar", "--json", "--", "sh", "-c", "echo hi $FOO; exit 3"]);
  assert.equal(r.code, 0, r.err);
  const started = r.json();
  assert.equal(started.name, "t1");
  assert.match(started.address, /^0{8}-0{4}-0{4}-0{4}-0{11}1$/);
  const run = w.calls().find((c) => c.args[0] === "run");
  assert.ok(run.args.includes("--focus=false"));
  assert.deepEqual(run.args.slice(run.args.indexOf("--label"), run.args.indexOf("--label") + 2), ["--label", "t1"]);
  assert.ok(run.args.includes("__wrap"), "감싸기로 띄운다");
  const rec = JSON.parse(fs.readFileSync(path.join(w.state(), "term", `${started.address}.json`), "utf8"));
  assert.equal(rec.exit_code, 3);
  assert.equal(rec.name, "t1");
  assert.deepEqual(rec.labels, { "q.card": "240", role: "worker" });
  assert.equal(rec.cwd, w.home);
  assert.ok(rec.created_ms <= rec.finished_ms);
  const g = w.term(["get", started.address, "--json"]).json();
  assert.equal(g.state, "finished");
  assert.equal(g.exit_code, 3);
  assert.equal(g.name, "t1");
  // 블록은 닫혔지만 감싸기가 남긴 마지막 화면을 읽는다.
  assert.match(w.term(["read", started.address]).out, /hi bar/);
});

test("run --on: 그 기기의 rex 서버(-S)에 그 기기의 term 으로 감싸 띄운다", () => {
  const w = world({ hosts: [{ label: "homebox" }] });
  const r = w.term(["run", "--on", "homebox", "--name", "far", "--json", "--", "uname"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.json().address, /^homebox\//);
  const run = w.calls().find((c) => c.args[0] === "run");
  assert.equal(run.host, "homebox");
  const sep = run.args.indexOf("--");
  const wrap = run.args.indexOf("__wrap");
  assert.ok(wrap > sep + 1, "감싸기 앞에 그 기기의 term 을 부르는 명령이 있다");
  assert.ok(!run.args.includes("--cwd"), "다른 기기에는 이 기기의 cwd 를 넘기지 않는다");
  // 그 기기의 PATH 에 ~/.local/bin 이 없어도(ssh 비대화형 셸·systemd) install.sh 가 건 ~/.local/bin/term 을 찾는다.
  const farHome = fs.mkdtempSync(path.join(os.tmpdir(), "term-far-"));
  fs.mkdirSync(path.join(farHome, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(farHome, ".local", "bin", "term"), '#!/bin/sh\necho "far term $*"\n', { mode: 0o755 });
  const cmd = [...run.args.slice(sep + 1, wrap), "__wrap", "META"];
  const r2 = spawnSync(cmd[0], cmd.slice(1), { env: { HOME: farHome, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.equal(r2.stdout, "far term __wrap META\n", r2.stderr);
});

test("run --on: TERM_REMOTE_CMD 를 주면 그 명령으로 감싼다", () => {
  const w = world({ hosts: [{ label: "homebox" }] });
  const r = w.term(["run", "--on", "homebox", "--json", "--", "uname"], { TERM_REMOTE_CMD: "/opt/term" });
  assert.equal(r.code, 0, r.err);
  const run = w.calls().find((c) => c.args[0] === "run");
  const sep = run.args.indexOf("--");
  assert.deepEqual(run.args.slice(sep + 1, sep + 3), ["/opt/term", "__wrap"]);
});

test("run --session: 없는 세션은 만들고 빈 셸 블록을 닫은 뒤 그 세션 id 를 -s 로 준다. 있으면 그대로 쓴다", () => {
  const w = world();
  const world0 = () => JSON.parse(fs.readFileSync(w.env.FAKE_REX_WORLD, "utf8")).machines.local;
  const a = w.term(["run", "--session", "q-workers", "--name", "w1", "--json", "--", "sh", "-c", "exit 0"], { FAKE_REX_NO_START: "1" });
  assert.equal(a.code, 0, a.err);
  const made = world0().sessions.filter((s) => s.label === "q-workers");
  assert.equal(made.length, 1, "세션을 하나 만든다");
  const sid = made[0].session_id;
  assert.deepEqual(world0().blocks.filter((b) => b.session_id === sid).map((b) => b.label), ["w1"], "만들 때 생긴 빈 셸은 닫고 일꾼 블록만 남는다");
  const run1 = w.calls().find((c) => c.args[0] === "run");
  assert.deepEqual(run1.args.slice(run1.args.indexOf("-s"), run1.args.indexOf("-s") + 2), ["-s", sid]);
  assert.ok(run1.args.includes("--focus=false"));
  // 두 번째는 있는 세션을 쓴다. 주인 세션(main)에는 블록이 생기지 않는다.
  const b = w.term(["run", "--session", "q-workers", "--name", "w2", "--json", "--", "true"], { FAKE_REX_NO_START: "1" });
  assert.equal(b.code, 0, b.err);
  assert.equal(world0().sessions.filter((s) => s.label === "q-workers").length, 1);
  assert.equal(w.calls().filter((c) => c.args[0] === "session").length, 1, "session new 는 한 번만");
  assert.deepEqual(world0().blocks.filter((x) => x.session_id === "session:s1").map((x) => x.label), ["pi-agent"]);
  // get·read·keys·kill 은 블록 id 로만 다루므로 다른 세션의 블록도 같다.
  const addr = b.json().address;
  const g = w.term(["get", addr, "--json"]);
  assert.equal(g.code, 0, g.err);
  assert.equal(g.json().state, "live");
  assert.equal(g.json().name, "w2");
  assert.equal(w.term(["read", addr]).code, 0);
  assert.equal(w.term(["keys", addr, "enter"]).code, 0);
  assert.equal(w.term(["kill", addr]).code, 0);
  assert.ok(!world0().blocks.some((x) => x.block_id.endsWith(addr)), "kill 이 그 세션의 블록을 닫는다");
  // ls 는 모든 세션을 돈다.
  const ls = w.term(["ls", "--json"]).json().terminals;
  assert.ok(ls.some((t) => t.name === "w1" && t.session === "q-workers"));
});

test("run --session: 앱이 블록을 연 세션이 그 라벨이면 그 세션은 주인 것(main)으로 이름을 바꾸고 새 세션에 띄운다", () => {
  const w = world();
  const file = w.env.FAKE_REX_WORLD;
  const all = JSON.parse(fs.readFileSync(file, "utf8"));
  // 주인 세션(main)이 닫혀 앱이 남은 q-workers 로 옮겨 간 꼴. 그 안에 주인 셸도 있다.
  all.machines.local.sessions.push({ session_id: "session:qw", label: "q-workers" });
  all.machines.local.blocks.push({ block_id: "block:33333333-3333-3333-3333-333333333333", label: "shell", window_id: "window:qw", session_id: "session:qw", owner: "client:app", screen: "" });
  // 앱의 session_ids 는 아는 세션 전부다. 화면에 띄운 세션은 앱이 연 블록(owner)으로 안다.
  all.machines.local.clients = [
    { client_id: "client:app", info: { kind: "app" }, session_ids: ["session:s1", "session:qw"] },
    { client_id: "client:cli", info: { kind: "cli" } },
  ];
  fs.writeFileSync(file, JSON.stringify(all));
  const world0 = () => JSON.parse(fs.readFileSync(file, "utf8")).machines.local;
  const a = w.term(["run", "--session", "q-workers", "--name", "w1", "--json", "--", "true"], { FAKE_REX_NO_START: "1" });
  assert.equal(a.code, 0, a.err);
  const old = world0().sessions.find((s) => s.session_id === "session:qw");
  assert.match(old.label, /^main-\d+$/, "앱이 보는 세션은 주인 것으로 이름을 바꾼다(main 은 이미 있다)");
  const qw = world0().sessions.filter((s) => s.label === "q-workers");
  assert.equal(qw.length, 1);
  assert.notEqual(qw[0].session_id, "session:qw", "새 일꾼 세션을 만든다");
  assert.deepEqual(world0().blocks.filter((b) => b.session_id === "session:qw").map((b) => b.label), ["shell"], "앱이 보는 세션에는 블록을 더하지 않는다");
  assert.deepEqual(world0().blocks.filter((b) => b.session_id === qw[0].session_id).map((b) => b.label), ["w1"]);
  // 두 번째부터는 앱이 보지 않는 새 세션을 그대로 쓴다.
  const b = w.term(["run", "--session", "q-workers", "--name", "w2", "--json", "--", "true"], { FAKE_REX_NO_START: "1" });
  assert.equal(b.code, 0, b.err);
  assert.equal(w.calls().filter((c) => c.args[0] === "session").length, 2, "rename 과 new 한 번씩");
  assert.deepEqual(world0().blocks.filter((x) => x.session_id === qw[0].session_id).map((x) => x.label), ["w1", "w2"]);
  assert.ok(w.term(["ls", "--json"]).json().terminals.some((t) => t.name === "w2" && t.session === "q-workers"));
});

test("run --session: 앱이 그 세션을 알기만 하고 블록을 열지 않았으면 이름을 바꾸지 않는다. client ls 가 안 돼도 띄운다", () => {
  const w = world();
  const file = w.env.FAKE_REX_WORLD;
  const all = JSON.parse(fs.readFileSync(file, "utf8"));
  all.machines.local.sessions.push({ session_id: "session:qw", label: "q-workers" });
  all.machines.local.blocks.push({ block_id: "block:44444444-4444-4444-4444-444444444444", label: "q-a-010", window_id: "window:qw", session_id: "session:qw", screen: "" });
  all.machines.local.clients = [{ client_id: "client:app", info: { kind: "app" }, session_ids: ["session:s1", "session:qw"] }];
  fs.writeFileSync(file, JSON.stringify(all));
  assert.equal(w.term(["run", "--session", "q-workers", "--json", "--", "true"], { FAKE_REX_NO_START: "1" }).code, 0);
  assert.equal(w.calls().filter((c) => c.args[0] === "session").length, 0);
  const run = w.calls().find((c) => c.args[0] === "run");
  assert.equal(run.args[run.args.indexOf("-s") + 1], "session:qw");
  // client ls 가 실패해도(옛 rex) 일꾼은 뜬다.
  all.machines.local.clients = "fail";
  fs.writeFileSync(file, JSON.stringify(all));
  assert.equal(w.term(["run", "--session", "q-workers", "--json", "--", "true"], { FAKE_REX_NO_START: "1" }).code, 0);
});

test("run --session: 부른 쪽에 REX_BLOCK 이 있어도 다른 세션 블록을 get·read·send·keys·kill 한다", () => {
  const w = world();
  const inMain = { REX_BLOCK: LIVE, FAKE_REX_NO_START: "1" };
  const world0 = () => JSON.parse(fs.readFileSync(w.env.FAKE_REX_WORLD, "utf8")).machines.local;
  const r = w.term(["run", "--session", "q-workers", "--name", "w1", "--json", "--", "true"], inMain);
  assert.equal(r.code, 0, r.err);
  const sid = world0().sessions.find((s) => s.label === "q-workers").session_id;
  assert.deepEqual(world0().blocks.filter((b) => b.session_id === sid).map((b) => b.label), ["w1"], "빈 셸도 닫는다");
  const addr = r.json().address;
  // 기록을 지워 rex 로 블록을 찾게 한다.
  fs.rmSync(path.join(w.state(), "term", `${addr}.json`));
  const g = w.term(["get", addr, "--json"], inMain);
  assert.equal(g.code, 0, g.err);
  assert.equal(g.json().state, "live");
  assert.equal(w.term(["get", "w1", "--json"], inMain).json().label, "w1", "라벨로도 찾는다");
  assert.equal(w.term(["read", addr], inMain).code, 0);
  assert.equal(w.term(["send", addr, "hi", "--enter"], inMain).code, 0);
  assert.equal(w.term(["keys", addr, "esc"], inMain).code, 0);
  assert.equal(w.term(["kill", addr], inMain).code, 0);
  assert.ok(!world0().blocks.some((b) => b.session_id === sid));
  assert.equal(w.term(["get", "nope", "--json"], inMain).code, 3, "어느 세션에도 없으면 3");
});

test("run --session --on: 그 기기의 rex 서버(-S)에서 세션을 찾고 만든다", () => {
  const w = world({ hosts: [{ label: "homebox" }] });
  const r = w.term(["run", "--on", "homebox", "--session", "q-workers", "--json", "--", "uname"]);
  assert.equal(r.code, 0, r.err);
  const calls = w.calls();
  assert.ok(calls.some((c) => c.host === "homebox" && c.args[0] === "session" && c.args[1] === "new" && c.args[2] === "q-workers"));
  const run = calls.find((c) => c.args[0] === "run");
  assert.equal(run.host, "homebox");
  assert.ok(run.args.includes("-s"));
  assert.ok(!calls.some((c) => c.host === "local" && c.args[0] === "session"), "이 기기에는 세션을 만들지 않는다");
});

test("run: --session 이 없으면 -s 를 주지 않는다(위임 스킬 등 다른 쓰임은 그대로)", () => {
  const w = world();
  assert.equal(w.term(["run", "--json", "--", "true"]).code, 0);
  const run = w.calls().find((c) => c.args[0] === "run");
  assert.ok(!run.args.slice(0, run.args.indexOf("--")).includes("-s"));
  assert.ok(!w.calls().some((c) => c.args[0] === "ls" || c.args[0] === "session"));
});

test("run: rex 가 없으면 127 과 까닭", () => {
  const w = world();
  const r = w.term(["run", "--json", "--", "true"], NO_REX);
  assert.equal(r.code, 127);
  assert.match(r.err, /rex 를 찾지 못했다/);
});

// ── get ──
test("get: 살아 있는 블록은 live 이고 status 파일을 읽는다", () => {
  const w = world();
  w.putStatus(LIVE_ID, { status: "working", at: 1, message: "구현 중" });
  const r = w.term(["get", LIVE_ID, "--json"]);
  assert.equal(r.code, 0, r.err);
  const v = r.json();
  assert.equal(v.state, "live");
  assert.equal(v.exit_code, null);
  assert.equal(v.name, "pi-agent");
  assert.deepEqual(v.status, { status: "working", at: 1, message: "구현 중" });
  assert.equal(v.window, "w0");
  // 라벨로도 찾는다.
  assert.equal(w.term(["get", "pi-agent", "--json"]).json().address, LIVE_ID);
  // 이 기기 이름을 붙인 주소도 이 기기다.
  assert.equal(w.term(["get", `mac/${LIVE_ID}`, "--json"]).json().state, "live");
});

test("get: status 파일이 없으면 status 는 null", () => {
  const w = world();
  assert.equal(w.term(["get", LIVE_ID, "--json"]).json().status, null);
});

test("get: 끝난 기록은 rex 없이도 finished·exit_code 를 낸다", () => {
  const w = world();
  w.putRecord("done-1", { id: "done-1", name: "old", labels: { a: "1" }, cwd: "/tmp", created_ms: 10, finished_ms: 20, exit_code: 0 });
  const v = w.term(["get", "done-1", "--json"], NO_REX).json();
  assert.deepEqual([v.state, v.exit_code, v.created_ms, v.finished_ms, v.name, v.cwd], ["finished", 0, 10, 20, "old", "/tmp"]);
  assert.deepEqual(v.labels, { a: "1" });
});

test("get: 끝을 못 적고 닫힌 블록은 finished·exit_code null", () => {
  const w = world();
  w.putRecord("gone-1", { id: "gone-1", name: "x", created_ms: 10, finished_ms: null, exit_code: null });
  const v = w.term(["get", "gone-1", "--json"]).json();
  assert.equal(v.state, "finished");
  assert.equal(v.exit_code, null);
});

test("get: 다른 기기 블록은 rex -S 로 보고 상태 파일은 term exec 로 그 기기에서 읽는다", () => {
  const w = world({ hosts: [{ label: "homebox" }] });
  w.putStatus(REMOTE_ID, { status: "idle", at: 2 }, w.remoteHome);
  const r = w.term(["get", `homebox/${REMOTE_ID}`, "--json"]);
  assert.equal(r.code, 0, r.err);
  const v = r.json();
  assert.equal(v.address, `homebox/${REMOTE_ID}`);
  assert.equal(v.state, "live");
  assert.equal(v.status.status, "idle");
  assert.ok(w.calls().some((c) => c.host === "homebox" && c.args[0] === "block"));
});

test("get: 없는 블록은 3", () => {
  const w = world();
  const r = w.term(["get", "nope", "--json"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /없는 블록: nope/);
});

test("get: rex 가 없으면 127", () => {
  const w = world();
  assert.equal(w.term(["get", LIVE_ID, "--json"], NO_REX).code, 127);
});

// ── read ──
test("read: 화면 글자를 주고 --lines 로 끝 줄만 준다", () => {
  const w = world();
  const all = w.term(["read", LIVE_ID]);
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /line1\nline2\nline3/);
  assert.equal(w.term(["read", LIVE_ID, "--lines", "1"]).out, "line3\n");
  const cap = w.calls().find((c) => c.args[0] === "capture");
  assert.ok(cap.args.includes("--trim"));
});

test("read: 다른 기기 블록", () => {
  const w = world({ hosts: [{ label: "homebox" }] });
  assert.equal(w.term(["read", `homebox/${REMOTE_ID}`]).out, "remote screen\n");
});

test("read: 없는 블록은 3, rex 가 없으면 127", () => {
  const w = world();
  assert.equal(w.term(["read", "nope"]).code, 3);
  assert.equal(w.term(["read", LIVE_ID], NO_REX).code, 127);
});

// ── send / keys ──
test("send: 글을 보내고 --enter 면 enter 키를 누른다", () => {
  const w = world();
  const r = w.term(["send", LIVE_ID, "/reload", "--enter"]);
  assert.equal(r.code, 0, r.err);
  const c = w.calls();
  assert.deepEqual(c.find((x) => x.args[0] === "send").args, ["send", "-b", LIVE_ID, "/reload"]);
  assert.deepEqual(c.find((x) => x.args[0] === "send-key").args, ["send-key", "-b", LIVE_ID, "enter"]);
});

test("send: --enter 가 없으면 키를 누르지 않는다", () => {
  const w = world();
  w.term(["send", LIVE_ID, "hello"]);
  assert.equal(w.calls().filter((x) => x.args[0] === "send-key").length, 0);
});

test("send: 없는 블록은 3, rex 가 없으면 127", () => {
  const w = world();
  assert.equal(w.term(["send", "nope", "x"]).code, 3);
  assert.equal(w.term(["send", LIVE_ID, "x"], NO_REX).code, 127);
});

test("keys: 키 이름을 rex send-key 로 넘긴다", () => {
  const w = world();
  const r = w.term(["keys", LIVE_ID, "a", "/", "1", "space", "ctrl+c"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(w.calls().find((x) => x.args[0] === "send-key").args, ["send-key", "-b", LIVE_ID, "a", "/", "1", "space", "ctrl+c"]);
});

test("keys: 없는 블록은 3, rex 가 없으면 127", () => {
  const w = world();
  assert.equal(w.term(["keys", "nope", "enter"]).code, 3);
  assert.equal(w.term(["keys", LIVE_ID, "enter"], NO_REX).code, 127);
});

// ── kill ──
test("kill: 블록을 rex block close 로 닫는다. 다른 기기는 -S", () => {
  const w = world();
  assert.equal(w.term(["kill", LIVE_ID]).code, 0);
  assert.deepEqual(w.calls().find((x) => x.args[1] === "close").args, ["block", "close", LIVE_ID]);
  assert.equal(w.term(["get", LIVE_ID, "--json"]).code, 3, "닫힌 블록은 기록이 없으면 없는 블록이다");
  assert.equal(w.term(["kill", `homebox/${REMOTE_ID}`]).code, 0);
  assert.equal(w.calls().filter((x) => x.args[1] === "close").at(-1).host, "homebox");
});

// ── ls ──
test("ls: 이 기기 블록과 기록·상태를 address·state 꼴로 낸다. rex hosts 에 없는 기기는 unreachable", () => {
  const w = world();
  w.putStatus(LIVE_ID, { status: "blocked", at: 3 });
  w.putRecord(LIVE_ID, { id: LIVE_ID, name: "q-dotagents-240", labels: { "q.card": "240" }, cwd: "/w", created_ms: 1, finished_ms: null, exit_code: null });
  const r = w.term(["ls", "--json"]);
  assert.equal(r.code, 0, r.err);
  const v = r.json();
  assert.deepEqual(v.terminals.map((t) => [t.address, t.name, t.cwd, t.state, t.status.status, t.window]), [[LIVE_ID, "q-dotagents-240", "/w", "live", "blocked", "w0"]]);
  assert.deepEqual(v.terminals[0].labels, { "q.card": "240" });
  assert.deepEqual(v.machines, [{ name: "mac", state: "connected", this: true }, { name: "homebox", state: "unreachable", why: "rex hosts 에 없다" }]);
  assert.equal(w.term(["ls", "--label", "q.card=240", "--json"]).json().terminals.length, 1);
  assert.equal(w.term(["ls", "--label", "q.card=999", "--json"]).json().terminals.length, 0);
});

test("ls --all-machines: 닿는 기기의 블록과 그 기기의 상태 파일을 더한다", () => {
  const w = world({ hosts: [{ label: "homebox" }] });
  w.putStatus(REMOTE_ID, { status: "working", at: 4 }, w.remoteHome);
  w.putRecord(REMOTE_ID, { id: REMOTE_ID, name: "far-worker", labels: { bot: "b1" }, cwd: "/home/homebox", created_ms: 1, finished_ms: null }, w.remoteHome);
  const v = w.term(["ls", "--all-machines", "--json"]).json();
  const far = v.terminals.find((t) => t.machine === "homebox");
  assert.deepEqual([far.address, far.name, far.cwd, far.status.status, far.labels.bot], [`homebox/${REMOTE_ID}`, "far-worker", "/home/homebox", "working", "b1"]);
  assert.equal(v.machines.find((m) => m.name === "homebox").state, "connected");
  // --all-machines 가 없으면 이 기기만
  assert.equal(w.term(["ls", "--json"]).json().terminals.length, 1);
});

test("ls --all-machines: 닿지 않는 기기는 블록 없이 unreachable", () => {
  const w = world({ hosts: [{ label: "homebox" }], check: { homebox: "not reachable from here" } });
  const v = w.term(["ls", "--all-machines", "--json"]).json();
  assert.equal(v.terminals.length, 1);
  assert.equal(v.machines.find((m) => m.name === "homebox").state, "unreachable");
  assert.ok(!w.calls().some((c) => c.host === "homebox"), "닿지 않는 기기에 rex -S 를 부르지 않는다");
});

test("ls: 블록이 없어도 빈 목록이고 rex 가 없으면 127", () => {
  const w = world();
  fs.writeFileSync(w.env.FAKE_REX_WORLD, JSON.stringify({ machines: { local: { sessions: [], blocks: [] } } }));
  assert.deepEqual(w.term(["ls", "--json"]).json().terminals, []);
  assert.equal(w.term(["ls", "--json"], NO_REX).code, 127);
});

test("ls --finished: 닫힌 블록의 기록을 띄운 순서로 finished 로 더한다", () => {
  const w = world();
  w.putRecord("old-2", { id: "old-2", name: "b", labels: { "board.card": "X" }, created_ms: 20, finished_ms: 30, exit_code: 0 });
  w.putRecord("old-1", { id: "old-1", name: "a", labels: { "board.card": "X" }, created_ms: 10, finished_ms: null, exit_code: null });
  const v = w.term(["ls", "--finished", "--label", "board.card=X", "--json"]).json();
  assert.deepEqual(v.terminals.map((t) => [t.address, t.state]), [["old-1", "finished"], ["old-2", "finished"]]);
  // --finished 가 없으면 살아 있는 블록만
  assert.equal(w.term(["ls", "--label", "board.card=X", "--json"]).json().terminals.length, 0);
});

test("status 파일 이름이 REX_BLOCK 그대로(block:<id>)여도 읽는다", () => {
  const w = world();
  w.putStatus(LIVE, { status: "idle", at: 5, pid: 77 });
  assert.equal(w.term(["get", LIVE_ID, "--json"]).json().status.status, "idle");
  const t = w.term(["ls", "--json"]).json().terminals[0];
  assert.deepEqual([t.status.status, t.pid], ["idle", 77]);
});

test("run: 부른 블록(REX_BLOCK)을 parent 로, 감싼 명령의 pid 를 남긴다. --no-parent 면 parent 가 없다", () => {
  const w = world();
  const a = w.term(["run", "--json", "--", "sh", "-c", "exit 0"], { REX_BLOCK: LIVE }).json();
  const rec = JSON.parse(fs.readFileSync(path.join(w.state(), "term", `${a.address}.json`), "utf8"));
  assert.equal(rec.parent, LIVE_ID);
  assert.ok(rec.child_pid > 0, "감싼 명령의 pid");
  assert.equal(w.term(["get", a.address, "--json"]).json().parent, LIVE_ID);
  const b = w.term(["run", "--no-parent", "--json", "--", "sh", "-c", "exit 0"], { REX_BLOCK: LIVE }).json();
  assert.equal(w.term(["get", b.address, "--json"]).json().parent, null);
});

test("get: 살아 있는 블록의 pid 는 status 의 pid, 없으면 감싼 명령의 pid", () => {
  const w = world();
  w.putRecord(LIVE_ID, { id: LIVE_ID, name: "x", created_ms: 1, finished_ms: null, child_pid: 55 });
  assert.equal(w.term(["get", LIVE_ID, "--json"]).json().pid, 55);
  w.putStatus(LIVE_ID, { status: "working", pid: 66 });
  assert.equal(w.term(["get", LIVE_ID, "--json"]).json().pid, 66);
});

test("kill: rex block close 로 닫는다. 없는 블록은 3, rex 가 없으면 127", () => {
  const w = world();
  assert.equal(w.term(["kill", LIVE_ID]).code, 0);
  assert.deepEqual(w.calls().find((c) => c.args[1] === "close").args, ["block", "close", LIVE_ID]);
  assert.equal(w.term(["get", LIVE_ID, "--json"]).code, 3);
  assert.equal(w.term(["kill", "nope"]).code, 3);
  assert.equal(w.term(["kill", LIVE_ID], NO_REX).code, 127);
});

test("rm: 끝난 블록의 기록·화면·상태를 지운다. 살아 있는 블록은 지우지 않는다", () => {
  const w = world();
  w.putRecord("done-9", { id: "done-9", created_ms: 1, finished_ms: 2, exit_code: 0 });
  w.putStatus("block:done-9", { status: "idle" });
  assert.equal(w.term(["rm", "done-9"]).code, 0);
  assert.ok(!fs.existsSync(path.join(w.state(), "term", "done-9.json")));
  assert.ok(!fs.existsSync(path.join(w.state(), "agent-status", "block:done-9.json")));
  w.putRecord(LIVE_ID, { id: LIVE_ID, created_ms: 1, finished_ms: null });
  assert.equal(w.term(["rm", LIVE_ID]).code, 1);
  assert.ok(fs.existsSync(path.join(w.state(), "term", `${LIVE_ID}.json`)));
});

// ── machines ──
test("machines: 이 기기와 rex hosts. hosts check 로 connected|unreachable", () => {
  const w = world({ hosts: [{ label: "homebox" }, { label: "air" }], check: { homebox: "reachable", air: "not reachable from here" } });
  const r = w.term(["machines", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json().machines.map((m) => [m.name, m.state]), [["mac", "connected"], ["homebox", "connected"], ["air", "unreachable"]]);
});

test("machines: 모르는 이름이 섞여도 이 기기는 한 번, rex 가 없으면 127", () => {
  const w = world();
  fs.writeFileSync(w.env.TERM_MACHINES_FILE, "mac\nhomebox\n");
  assert.deepEqual(w.term(["machines", "--json"]).json().machines.map((m) => m.name), ["mac", "homebox"]);
  assert.equal(w.term(["machines", "--json"], NO_REX).code, 127);
});

// ── exec ──
test("exec --on: 그 기기에서 돌리고 출력과 종료 코드를 잇는다", () => {
  const w = world();
  const r = w.term(["exec", "--on", "homebox", "--", "sh", "-c", "echo far $HOME; exit 5"]);
  assert.equal(r.code, 5);
  assert.equal(r.out, `far ${w.remoteHome}\n`);
  assert.match(fs.readFileSync(w.env.FAKE_SSH_LOG, "utf8"), /BatchMode=yes .* -n homebox sh -c 'echo far \$HOME; exit 5'/);
});

test("exec -i: 표준 입력을 넘긴다", () => {
  const w = world();
  const r = spawnSync("node", [TERM, "exec", "--on", "homebox", "-i", "--", "cat"], { env: w.env, input: "from stdin\n", encoding: "utf8" });
  assert.equal(r.stdout, "from stdin\n");
  assert.equal(r.status, 0);
});

test("exec: 이 기기면 바로 돈다(rex·ssh 없이)", () => {
  const w = world();
  const r = w.term(["exec", "--on", "mac", "--", "sh", "-c", "echo here; exit 2"], { ...NO_REX, TERM_SSH: "/nonexistent/ssh" });
  assert.equal(r.code, 2);
  assert.equal(r.out, "here\n");
});

test("exec: 없는 기기는 ssh 의 255, ssh 가 없으면 127", () => {
  const w = world();
  const r = w.term(["exec", "--on", "nowhere", "--", "uname"]);
  assert.equal(r.code, 255);
  assert.match(r.err, /Could not resolve hostname nowhere/);
  assert.equal(w.term(["exec", "--on", "homebox", "--", "uname"], { TERM_SSH: "/nonexistent/ssh" }).code, 127);
});

// ── wait ──
test("wait: 끝난 블록과 idle 블록을 기다려 0", () => {
  const w = world();
  w.putRecord("done-1", { id: "done-1", created_ms: 1, finished_ms: 2, exit_code: 4 });
  w.putStatus(LIVE_ID, { status: "idle", at: 5 });
  const r = w.term(["wait", "done-1", LIVE_ID, "--timeout", "5", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json().map((t) => [t.state, t.exit_code, t.status?.status ?? null]), [["finished", 4, null], ["live", null, "idle"]]);
  // 같은 주소를 두 번 줘도 끝난다.
  assert.equal(w.term(["wait", "done-1", "done-1", "--timeout", "1"]).code, 0);
});

test("wait: 일하는 중이면 --timeout 뒤 124", () => {
  const w = world();
  w.putStatus(LIVE_ID, { status: "working", at: 5 });
  const t0 = Date.now();
  const r = w.term(["wait", LIVE_ID, "--timeout", "0.3"]);
  assert.equal(r.code, 124);
  assert.ok(Date.now() - t0 >= 300);
});

test("wait: send 뒤에는 보내기 전의 idle 을 끝으로 보지 않는다", () => {
  const w = world();
  w.putStatus(LIVE_ID, { status: "idle", at: new Date(Date.now() - 60000).toISOString() });
  assert.equal(w.term(["send", LIVE_ID, "일", "--enter"]).code, 0);
  assert.equal(w.term(["wait", LIVE_ID, "--timeout", "0.3"]).code, 124, "보내기 전 idle 은 끝이 아니다");
  w.putStatus(LIVE_ID, { status: "idle", at: new Date(Date.now() + 1000).toISOString() });
  const r = w.term(["wait", LIVE_ID, "--timeout", "2", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json()[0].status.status, "idle");
});

test("wait: 라벨로 send 해도 실제 블록 id 기록에 보낸 시각을 남긴다", () => {
  const w = world();
  w.putStatus(LIVE_ID, { status: "idle", at: new Date(Date.now() - 60000).toISOString() });
  assert.equal(w.term(["send", "pi-agent", "일", "--enter"]).code, 0);
  assert.ok(!fs.existsSync(path.join(w.state(), "term", "pi-agent.json")), "라벨 이름으로 기록을 만들지 않는다");
  assert.equal(w.term(["wait", "pi-agent", "--timeout", "0.3"]).code, 124);
  w.putStatus(LIVE_ID, { status: "idle", at: new Date(Date.now() + 1000).toISOString() });
  assert.equal(w.term(["wait", "pi-agent", "--timeout", "2"]).code, 0);
});

test("get: agent-status 가 REX_BLOCK 그대로(block:<id>.json) 남긴 상태 파일도 읽는다", () => {
  const w = world();
  w.putStatus(LIVE, { status: "working", at: "2026-12-09T00:00:00.000Z" });
  assert.equal(w.term(["get", LIVE_ID, "--json"]).json().status.status, "working");
  const ls = w.term(["ls", "--json"]).json();
  assert.equal(ls.terminals.find((t) => t.address === LIVE_ID).status.status, "working");
});

test("wait: 없는 블록은 3, rex 가 없으면 127", () => {
  const w = world();
  assert.equal(w.term(["wait", "nope", "--timeout", "1"]).code, 3);
  assert.equal(w.term(["wait", LIVE_ID, "--timeout", "1"], NO_REX).code, 127);
});

test("모르는 명령과 빠진 인자는 2", () => {
  const w = world();
  assert.equal(w.term(["bogus"]).code, 2);
  assert.equal(w.term(["get"]).code, 2);
  assert.equal(w.term(["exec", "--", "uname"]).code, 2);
  assert.equal(w.term(["run", "--json"]).code, 2);
});

test("sh 시작 스크립트 term 이 term.mjs 를 부른다", () => {
  const w = world();
  const r = spawnSync(path.join(HERE, "term"), ["get", LIVE_ID, "--json"], { env: w.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).state, "live");
});
