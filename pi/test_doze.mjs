// node --test pi/test_doze.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import doze, { minutesOf, openedByHand, SCRIPT, wakeArgs } from "./extensions/doze.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doze-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("깨울 때 대화를 고르는 옵션은 대화 파일로 바꾸고 확장 옵션은 둔다", () => {
  assert.deepEqual(wakeArgs([], "/s.jsonl"), ["--session", "/s.jsonl"]);
  for (const argv of [["-c"], ["--resume"], ["--session", "old"], ["--session-id", "x"]]) assert.deepEqual(wakeArgs(argv, "/s.jsonl"), ["--session", "/s.jsonl"]);
  assert.deepEqual(wakeArgs(["--session", "/s.jsonl", "-ne", "-e", "a.ts"], "/t.jsonl"), ["--session", "/t.jsonl", "-ne", "-e", "a.ts"]);
});

test("되살릴 수 없는 인자가 있으면 재우지 않는다", () => {
  for (const argv of [["--model", "x/y"], ["--no-session"], ["--tools", "read"], ["-p"], ["--append-system-prompt", "x"], ["할 일"], ["--session"]]) assert.equal(wakeArgs(argv, "/s.jsonl"), null, argv.join(" "));
});

test("다른 도구가 띄운 pi 와 Rex 밖은 사람이 연 것이 아니다", () => {
  const env = { REX_BLOCK: "block:b1" }, dir = path.join(tmp, ".local/state/dotagents/term"), record = path.join(dir, "b1.json");
  assert.equal(openedByHand(env, tmp), true);
  assert.equal(openedByHand({}, tmp), false);
  for (const k of ["SIDE_CARD", "BOT_ID", "AGENT_MODEL_ROLE", "PI_SESSION_ID"]) assert.equal(openedByHand({ ...env, [k]: "x" }, tmp), false, k);
  const role = Symbol.for("pi/model-fallback:role");
  globalThis[role] = { role: "recon" };
  assert.equal(openedByHand(env, tmp), false);
  globalThis[role] = { role: undefined };
  assert.equal(openedByHand(env, tmp), true);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(record, '{"id":"b1","sent_ms":1}');
  assert.equal(openedByHand(env, tmp), true, "term send 만 받은 칸");
  for (const body of ['{"started_ms":1}', "깨진 글"]) { fs.writeFileSync(record, body); assert.equal(openedByHand(env, tmp), false); }
});

test("시간은 기본 2시간이고 0 은 그대로 둔다", () => {
  assert.equal(minutesOf({}), 120);
  assert.equal(minutesOf({ doze: { minutes: "빠름" } }), 120);
  assert.equal(minutesOf({ doze: { minutes: 0 } }), 0);
  assert.equal(minutesOf({ doze: { minutes: 30 } }), 30);
});

test("대기 스크립트는 셸 문법이 맞고, 터미널이 없으면 바로 끝난다", () => {
  assert.equal(spawnSync("/bin/sh", ["-n", "-c", SCRIPT]).status, 0);
  const r = spawnSync("/bin/sh", ["-c", SCRIPT, "sh", "이름", "node", "pi"], { input: "", encoding: "utf8", timeout: 5000 });
  assert.deepEqual([r.status, r.stdout.includes("쉬는 중")], [0, false]);
});

// 시계와 신호를 바꿔 끼워, 쉬는 조건 하나씩이 재우기를 막는지 본다.
function mount(t, { minutes = 120, mode = "tui", file = path.join(tmp, "s.jsonl") } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1e12 });
  fs.writeFileSync(path.join(tmp, "s.jsonl"), "");
  const sym = (k) => Symbol.for(k), w = { idle: true, pending: false, text: "", running: 0, services: 0, unsettled: false, entries: [], kills: 0, h: {}, minutes };
  const before = { argv: process.argv, block: process.env.REX_BLOCK, home: process.env.HOME, raw: process.stdin.isRaw };
  const exits = new Set(process.listeners("exit"));
  process.argv = [before.argv[0], before.argv[1]];
  process.env.REX_BLOCK = "block:doze-test";
  process.env.HOME = tmp;
  for (const k of ["SIDE_CARD", "BOT_ID", "AGENT_MODEL_ROLE", "PI_SESSION_ID"]) { const v = process.env[k]; delete process.env[k]; if (v !== undefined) t.after(() => { process.env[k] = v; }); }
  process.stdin.isRaw = true;
  globalThis[sym("pi-background.running")] = () => w.running;
  globalThis[sym("pi-background.services")] = () => w.services;
  globalThis[sym("work-side.unsettled")] = () => w.unsettled;
  t.mock.method(process, "kill", (pid, signal) => { assert.deepEqual([pid, signal], [process.pid, "SIGTERM"]); w.kills++; return true; });
  t.after(() => {
    w.h.session_shutdown?.();
    process.stdin.pause();
    for (const l of process.listeners("exit")) if (!exits.has(l)) process.off("exit", l); // 시험이 끝날 때 셸로 바뀌지 않게 한다
    process.argv = before.argv;
    process.env.HOME = before.home;
    process.stdin.isRaw = before.raw;
    if (before.block === undefined) delete process.env.REX_BLOCK; else process.env.REX_BLOCK = before.block;
  });
  const editor = { getText: () => w.text };
  w.focus = editor;
  w.ctx = {
    mode, cwd: "/x/proj", isIdle: () => w.idle, hasPendingMessages: () => w.pending,
    sessionManager: { getSessionFile: () => file, getEntries: () => w.entries },
    ui: { setWidget: (_k, make) => make({ getFocusedComponent: () => w.focus }) },
  };
  doze({ on: (n, f) => (w.h[n] = f), getSettings: () => ({ doze: { minutes: w.minutes } }), getSessionName: () => undefined });
  w.h.session_start({}, w.ctx);
  w.pass = (m) => t.mock.timers.tick(m * 60_000);
  return w;
}

test("모두 쉰 채 2시간이 지나면 재운다", (t) => {
  const w = mount(t);
  w.pass(119);
  assert.equal(w.kills, 0);
  w.pass(2);
  assert.equal(w.kills, 1);
  w.pass(300);
  assert.equal(w.kills, 1);
});

const BLOCKS = {
  "턴이나 압축이 도는 중": { idle: false },
  "보낼 말이 줄에 있음": { pending: true },
  "쓰다 만 글": { text: "글" },
  "다른 창이 떠 있음": { focus: {} },
  "뒤에서 도는 명령": { running: 1 },
  "켜 둔 서버": { services: 1 },
  "명령 수를 세지 못함": { running: undefined },
  "맡긴 작업이나 전하지 않은 소식": { unsettled: true },
};
for (const [name, state] of Object.entries(BLOCKS)) test(`재우지 않는다: ${name}`, (t) => {
  const w = mount(t), rest = Object.fromEntries(Object.keys(state).map((k) => [k, w[k]]));
  w.pass(100);
  Object.assign(w, state);
  w.pass(200);
  assert.equal(w.kills, 0);
  // 풀린 때부터 다시 2시간을 센다.
  Object.assign(w, rest);
  w.pass(119);
  assert.equal(w.kills, 0);
  w.pass(2);
  assert.equal(w.kills, 1);
});

test("입력이 오면 다시 센다", (t) => {
  const w = mount(t);
  w.pass(119);
  process.stdin.emit("data", "\x1b[<64;1;1M");
  w.pass(119);
  assert.equal(w.kills, 0);
});

test("! 명령이 대화에 적힐 때까지 기다린다", (t) => {
  const w = mount(t);
  w.h.user_bash({}, w.ctx);
  w.pass(300);
  assert.equal(w.kills, 0);
  w.entries.push({ type: "message", message: { role: "bashExecution" } });
  w.pass(121);
  assert.equal(w.kills, 1);
});

test("0 이면 끄고, 켜 둔 채 설정이 바뀌어도 따른다", (t) => {
  const w = mount(t, { minutes: 0 });
  w.pass(600);
  assert.equal(w.kills, 0);
  w.minutes = 120;
  w.pass(121);
  assert.equal(w.kills, 1);
});

test("TUI 가 아니거나, 대화 파일이 없거나, execve 가 없으면 그대로 둔다", async (t) => {
  for (const [name, options] of [["rpc", { mode: "rpc" }], ["파일 이름 없음", { file: undefined }], ["파일이 아직 없음", { file: path.join(tmp, "none.jsonl") }], ["execve 없음", {}]]) await t.test(name, (t) => {
    const w = mount(t, options);
    if ("file" in options && !options.file) w.ctx.sessionManager.getSessionFile = () => undefined;
    if (name === "execve 없음") { const execve = process.execve; process.execve = undefined; t.after(() => { process.execve = execve; }); }
    w.pass(300);
    assert.equal(w.kills, 0);
  });
});
