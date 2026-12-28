// node --test pi/test_slack_guard.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("./extensions/slack-guard/", import.meta.url));
const guard = (await import("./extensions/slack-guard/index.ts")).default;

function mount(front = false) {
  const h = {};
  const path = process.env.PATH;
  guard({ on: (n, f) => (h[n] = f) }, { frontIsSlack: () => front });
  const patched = process.env.PATH;
  process.env.PATH = path;
  for (const [stateId, app, windowTitle] of [["app", "Slack", "x"], ["web", "Chrome", "2-프로덕트(채널) - ZP - Slack"], ["memo", "Notes", "Slack 정리"]])
    h.tool_result({ details: { target: { app, windowTitle }, capture: { stateId } } });
  return { patched, blocked: (toolName, input) => !!h.tool_call({ toolName, input })?.block };
}
const act = (stateId, action) => ({ stateId, actions: [action] });

test("슬랙 창에서는 누르기와 Enter 를 막고 초안 넣기는 둔다", () => {
  const { blocked } = mount();
  for (const s of ["app", "web"]) {
    assert.equal(blocked("act_ui", act(s, { action: "press", ref: "@e1" })), true);
    assert.equal(blocked("act_ui", act(s, { action: "keypress", keys: ["Enter"] })), true);
    assert.equal(blocked("act_ui", act(s, { action: "typeText", text: "글\n" })), true);
    assert.equal(blocked("act_ui", act(s, { action: "setText", ref: "@e1", text: "초안" })), false);
  }
  assert.equal(blocked("act_ui", act("memo", { action: "press", ref: "@e1" })), false);
});

test("맨 앞 앱이 슬랙일 때만 데스크톱 키 입력을 막는다", () => {
  assert.equal(mount(true).blocked("desktop_input", { action: "keypress", keys: ["Enter"] }), true);
  assert.equal(mount(true).blocked("desktop_input", { action: "typeText", text: "초안" }), false);
  assert.equal(mount(false).blocked("desktop_input", { action: "keypress", keys: ["Enter"] }), false);
});

test("MCP 는 전송만 막는다", () => {
  const { blocked } = mount();
  assert.equal(blocked("mcp__slack__slack_send_message", {}), true);
  assert.equal(blocked("mcp__slack__slack_send_message_draft", {}), false);
  assert.equal(blocked("mcp__slack__slack_read_channel", {}), false);
  assert.equal(blocked("bash", { command: "ls" }), false);
});

test("PATH 맨 앞의 curl·ego-browser 가 전송을 막고 나머지는 진짜로 넘긴다", () => {
  const fake = mkdtempSync(join(tmpdir(), "slack-guard-"));
  try {
    for (const n of ["curl", "ego-browser"]) {
      writeFileSync(join(fake, n), `#!/bin/bash --norc\necho "real $*"\n[ -t 0 ] || cat\nexit 3\n`);
      chmodSync(join(fake, n), 0o755);
    }
    const PATH = `${mount().patched.split(":")[0]}:${fake}:/usr/bin:/bin`;
    const run = (cmd, input = "") => spawnSync("/bin/bash", ["--norc", "-c", cmd], { env: { PATH }, input, encoding: "utf8" });
    for (const u of ["https://slack.com/api/chat.postMessage", "https://hooks.slack.com/services/T/B/x"]) {
      const r = run(`curl -s -X POST ${u}`);
      assert.equal(r.status, 77);
      assert.doesNotMatch(r.stdout, /real/);
    }
    const pass = run("curl -s https://slack.com/api/conversations.history");
    assert.equal(pass.status, 3);
    assert.match(pass.stdout, /real -s https/);
    const pre = `await import("file://${DIR}prelude.mjs"); `;
    const piped = run("ego-browser nodejs", "const a = 1;\n");
    assert.equal(piped.stderr, "");
    assert.equal(piped.stdout, `real nodejs\n${pre}const a = 1;\n`);
    assert.equal(piped.status, 3);
    assert.equal(run("ego-browser nodejs -e 'x()'").stdout, `real nodejs -e ${pre}x()\n`);
    assert.equal(run("ego-browser skill").stdout, "real skill\n");
  } finally {
    rmSync(fake, { recursive: true });
  }
});

// 가짜 ego-browser 페이지. 창 안의 이벤트까지 흉내 내서 prelude 가 전송 입력을 막는지 본다.
test("prelude 는 슬랙 화면의 전송 입력만 막고 끝나면 장치를 뗀다", async () => {
  const listeners = new Map();
  let sent = 0;
  globalThis.window = {
    addEventListener: (t, f) => listeners.set(t, f),
    removeEventListener: (t) => listeners.delete(t),
  };
  const fire = (type, e) => {
    let stopped = false;
    listeners.get(type)?.({ ...e, preventDefault() {}, stopImmediatePropagation: () => (stopped = true) });
    if (!stopped) sent++;
  };
  const node = (qa, label) => ({ dataset: { qa }, getAttribute: () => label, closest(sel) { return sel.includes("search") ? (qa === "search" ? this : null) : this; } });
  class Keyboard { async press(key) { fire("keydown", { key, target: node(url.focus) }); } async insertText() {} }
  class Mouse { async click() {} }
  const url = { now: "https://app.slack.com/client/T/C", focus: "texty_input" };
  class Page {
    mouse = new Mouse(); keyboard = new Keyboard();
    url() { return url.now; }
    async evaluate(fn) { return fn(); }
    async click(qa, label) { fire("click", { target: node(qa, label) }); }
    async waitForEvent() {}
  }
  class Task { page() { return page; } }
  const page = new Page();
  globalThis.useTaskSpace = async () => new Task();
  try {
    await import("./extensions/slack-guard/prelude.mjs");
    const p = (await globalThis.useTaskSpace()).page("p1");
    await assert.rejects(p.keyboard.press("Enter"), /슬랙 전송 차단/);
    await assert.rejects(p.click("texty_send_button", "지금 보내기"), /슬랙 전송 차단/);
    await assert.rejects(p.evaluate(() => "chat.postMessage"), /슬랙 전송 차단/);
    assert.equal(sent, 0);
    await p.keyboard.insertText("초안");
    await p.click("emoji", "이모티콘");
    url.focus = "search";
    await p.keyboard.press("Enter");
    url.focus = "texty_input"; url.now = "https://example.com/";
    await p.keyboard.press("Enter");
    assert.equal(sent, 3);
    assert.equal(listeners.size, 0);
  } finally {
    delete globalThis.window; delete globalThis.useTaskSpace;
  }
});
