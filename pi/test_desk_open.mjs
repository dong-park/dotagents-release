// node --test pi/test_desk_open.mjs
// 작업을 맡겨도 데스크가 저절로 열리지 않고, /desk 를 부를 때만 열리는지 본다. rex 는 가짜다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-open-")));
Object.assign(process.env, { HOME: path.join(tmp, "user"), SIDE_HOME: path.join(tmp, "side"), REX_BLOCK: "block:me", REX_BIN_DIR: tmp });
delete process.env.SIDE_CARD;
fs.writeFileSync(path.join(tmp, "rex"), `#!/bin/sh
case "$1 $5" in
  "ls "*) echo '{"sessions":[{"session_id":"s"}]}' ;;
  "api session.view") echo '{"windows":[{"window_id":"w","layers":[{"blocks":[{"block_id":"block:me"}]}]}]}' ;;
  "run "*) echo '{"block_ids":["block:new"]}' ;;
  *) echo '{}' ;;
esac
`, { mode: 0o755 });
const stub = "export const matchesKey = () => false, isKeyRelease = () => false; export class Text {} export class MouseRegion {}";
registerHooks({ resolve: (name, ctx, next) => (name === "@earendil-works/pi-tui" ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : next(name, ctx)) });
const { default: workSide } = await import("./extensions/work-side.ts");

test("작업을 맡겨도 데스크는 열리지 않고, /desk 를 부르면 열린다", async (t) => {
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const ran = [], commands = {}, ctx = { mode: "tui", cwd: tmp, ui: { notify: (m) => assert.fail(m) } };
  let tool;
  await workSide({ on() {}, registerShortcut() {}, registerMessageRenderer() {}, registerTool: (d) => (tool = d), registerCommand: (n, d) => (commands[n] = d), exec: async (_c, args) => (ran.push(args[0]), { code: 0, stdout: "", stderr: "" }) });
  const { content } = await tool.execute("t", { action: "start", tasks: [{ title: "가", prompt: "나" }] }, null, null, ctx);
  assert.match(content[0].text, /^맡겼다[^]*· 가$/);
  assert.equal(fs.readdirSync(path.join(tmp, "side/cards")).length, 1);
  assert.deepEqual(ran, []);
  await commands.desk.handler("", ctx);
  assert.deepEqual(ran, ["split"]);
});
