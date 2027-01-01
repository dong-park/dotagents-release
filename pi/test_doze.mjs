// node --test pi/test_doze.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import doze, { minutesOf, openedByHand, SCRIPT, seenInFile, wakeArgs } from "./extensions/doze.ts";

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

// 진짜 터미널에서 띄운다. node 에는 pty 가 없어 python3 을 쓴다.
const PTY = `
import os, pty, select, signal, sys, time
def go(how):
    pid, fd = pty.fork()
    if pid == 0: os.execv("/bin/sh", ["sh", "-c", sys.argv[1], "sh", "proj", "/bin/echo", "/etc/hosts", "깼다"])
    out, sent, end = b"", False, time.time() + 5
    while time.time() < end:
        if select.select([fd], [], [], 0.05)[0]:
            try: out += os.read(fd, 9999)
            except OSError: pass
        if not sent and b"app=pi" in out:
            time.sleep(0.2); sent = True
            if isinstance(how, bytes): os.write(fd, how)
            else: os.kill(pid, how)
        if os.waitpid(pid, os.WNOHANG)[0]:
            while select.select([fd], [], [], 0.05)[0]:
                try: more = os.read(fd, 9999)
                except OSError: break
                if not more: break  # 맥은 끝난 터미널에서 빈 글을 준다
                out += more
            os.close(fd)
            return "woke" if "/etc/hosts 깼다".encode() in out else "ended"
    os.kill(pid, 9); return "stuck"
def closed():  # pi 가 정리하는 사이에 칸이 닫혔다. pi 는 HUP 을 받아도 정리를 마친 뒤 셸로 바뀐다
    pid, fd = pty.fork()
    if pid == 0:
        signal.signal(signal.SIGHUP, lambda *_: None)
        time.sleep(0.4); time.sleep(0.2)
        os.execv("/bin/sh", ["sh", "-c", sys.argv[1], "sh", "proj", "/bin/echo", "/etc/hosts"])
    time.sleep(0.2); os.close(fd)
    for _ in range(60):
        time.sleep(0.05)
        if os.waitpid(pid, os.WNOHANG)[0]: return "ended"
    os.kill(pid, 9); return "stuck"
print(closed(), *(go(h) for h in [b"\\r", b"abc\\x1b[A\\r", b"\\x03", b"\\x04", signal.SIGTERM, signal.SIGHUP]))
`;
test("Enter 로 깨고, Ctrl+C, Ctrl+D, TERM, HUP, 먼저 닫힌 칸에서는 끝난다", () => {
  const r = spawnSync("python3", ["-c", PTY, SCRIPT], { encoding: "utf8", timeout: 40_000 });
  assert.equal(r.stdout.trim(), "ended woke woke ended ended ended ended", r.stderr);
});

// rexboard 가 적는 파일과 답하는 명령을 흉내 낸다.
const BOARD = path.join(tmp, ".local/state/rexboard/state.json"), LS = path.join(tmp, "ls.json"), BIN = path.join(tmp, "bin");
const board = (seen) => { fs.mkdirSync(path.dirname(BOARD), { recursive: true }); fs.writeFileSync(BOARD, JSON.stringify({ v: 1, panes: { "local/block:doze-test": { state: "done", seen }, "local/block:other": { seen: !seen } } })); };
const ls = (...rows) => fs.writeFileSync(LS, JSON.stringify([{ block_id: "block:other", seen: true }, ...rows]));
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, "rexboard"), `#!/bin/sh\necho "$*" >> "${tmp}/asked"\ncat "${LS}"\n`, { mode: 0o755 });
const asked = () => { try { return fs.readFileSync(path.join(tmp, "asked"), "utf8").trim().split("\n").length; } catch { return 0; } };

test("읽음을 알 수 없으면 읽지 않은 것이다", () => {
  const env = { REX_BLOCK: "block:doze-test" };
  board(true);
  assert.equal(seenInFile(env, tmp), true);
  assert.equal(seenInFile({ REX_BLOCK: "block:none" }, tmp), false);
  assert.equal(seenInFile({ ...env, XDG_STATE_HOME: path.join(tmp, "none") }, tmp), false);
  board(false);
  assert.equal(seenInFile(env, tmp), false);
  fs.writeFileSync(BOARD, "깨진 글");
  assert.equal(seenInFile(env, tmp), false);
});

// 시계와 신호를 바꿔 끼워, 쉬는 조건 하나씩이 재우기를 막는지 본다.
function mount(t, { minutes = 120, mode = "tui", file = path.join(tmp, "s.jsonl") } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1e12 });
  fs.writeFileSync(path.join(tmp, "s.jsonl"), "");
  const sym = (k) => Symbol.for(k), w = { idle: true, pending: false, text: "", running: 0, services: 0, unsettled: false, entries: [], kills: 0, h: {}, minutes };
  const before = { argv: process.argv, block: process.env.REX_BLOCK, home: process.env.HOME, path: process.env.PATH, xdg: process.env.XDG_STATE_HOME, raw: process.stdin.isRaw };
  const exits = new Set(process.listeners("exit"));
  process.argv = [before.argv[0], before.argv[1]];
  process.env.REX_BLOCK = "block:doze-test";
  process.env.HOME = tmp;
  process.env.PATH = `${BIN}:${before.path}`;
  delete process.env.XDG_STATE_HOME;
  board(true);
  ls({ block_id: "block:doze-test", seen: true, stale: false });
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
    process.env.PATH = before.path;
    if (before.xdg !== undefined) process.env.XDG_STATE_HOME = before.xdg;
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

test("읽지 않은 답이나 오류가 있으면 재우지 않고, 읽은 때부터 2시간을 센다", (t) => {
  const w = mount(t), before = asked();
  board(false);
  w.pass(600);
  assert.equal(w.kills, 0);
  board(true);
  w.pass(119);
  assert.equal(w.kills, 0);
  assert.equal(asked(), before, "시간이 차기 전에는 명령을 띄우지 않는다");
  w.pass(2);
  assert.deepEqual([w.kills, asked() - before], [1, 1]);
});

test("파일은 읽음이어도 rexboard 가 아니라고 하거나 답하지 못하면 재우지 않는다", async (t) => {
  const mine = { block_id: "block:doze-test", seen: true, stale: false };
  for (const [name, answer] of [["안 읽음", () => ls({ ...mine, seen: false })], ["칸이 없음", () => ls()], ["낡은 줄", () => ls({ ...mine, stale: true })], ["깨진 답", () => fs.writeFileSync(LS, "x")], ["명령이 없음", () => { process.env.PATH = "/nonexistent"; }]]) await t.test(name, (t) => {
    const w = mount(t), before = asked();
    answer();
    w.pass(230);
    assert.equal(w.kills, 0);
    assert.ok(asked() - before <= 1, "한 번 묻고 처음부터 다시 센다");
  });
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
