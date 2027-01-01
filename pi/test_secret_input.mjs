// node --test pi/test_secret_input.mjs
// 비밀값을 읽느라 pi 가 늦게 켜지지 않고, 다 읽기 전에 나온 결과도 가리는지 본다. security 는 가짜다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "secret-input-"));
fs.mkdirSync(path.join(tmp, ".pi/agent"), { recursive: true });
fs.writeFileSync(path.join(tmp, ".pi/agent/secret-index.json"), JSON.stringify({ one: {}, two: {}, gone: {} }));
// find-generic-password -s pi -a <이름> -w
fs.writeFileSync(path.join(tmp, "security"), '#!/bin/sh\nsleep 0.5\n[ "$5" = gone ] && exit 44\necho "value-of-$5"\n', { mode: 0o755 });
Object.assign(process.env, { HOME: tmp, PATH: `${tmp}:${process.env.PATH}` });
const stubs = {
  "@earendil-works/pi-tui": "export class Input {} export const truncateToWidth = (s) => s;",
  typebox: "export const Type = new Proxy({}, { get: () => () => ({}) });",
};
registerHooks({ resolve: (name, ctx, next) => (stubs[name] ? { url: `data:text/javascript,${encodeURIComponent(stubs[name])}`, shortCircuit: true } : next(name, ctx)) });
const { default: secretInput } = await import("./extensions/secret-input.ts");

function mount() {
  const on = {}, tools = [];
  secretInput({ on: (name, f) => (on[name] = f), registerTool: (t) => tools.push(t.name), registerCommand() {} });
  return { on, tools };
}
const text = (s) => ({ content: [{ type: "text", text: s }] });

test("켤 때 기다리지 않고, 다 읽기 전에 나온 결과도 가린다", { skip: process.platform !== "darwin" }, async (t) => {
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const { on, tools } = mount();
  assert.deepEqual(tools, ["request_secret"]);
  const began = Date.now();
  assert.equal(on.session_start(), undefined);
  assert.ok(Date.now() - began < 300, "키체인을 기다렸다");
  const out = await on.tool_result(text("a value-of-one b value-of-two c value-of-gone"));
  assert.deepEqual(out, text("a [secret:one] b [secret:two] c value-of-gone"));
  assert.equal(await on.tool_result(text("비밀값 없음")), undefined);
});

test("맥이 아니면 아무것도 등록하지 않는다", () => {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...real, value: "linux" });
  try { assert.deepEqual(mount(), { on: {}, tools: [] }); } finally { Object.defineProperty(process, "platform", real); }
});
