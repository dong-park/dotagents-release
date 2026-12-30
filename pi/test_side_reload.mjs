// node --test pi/test_side_reload.mjs
// 켜 둔 pi 에서 cards.mjs 가 바뀐 뒤 /reload 하면 work-side 가 새 cards.mjs 를 쓰는지 본다. /reload 는 확장 함수를 다시 부른다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const stubs = { "@earendil-works/pi-tui": "export const matchesKey = () => false, isKeyRelease = () => false; export class Text {} export class MouseRegion {}" };
registerHooks({ resolve: (name, ctx, next) => (stubs[name] ? { url: `data:text/javascript,${encodeURIComponent(stubs[name])}`, shortCircuit: true } : next(name, ctx)) });

test("/reload 하면 바뀐 cards.mjs 를 읽는다", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "side-reload-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ext = path.join(root, "pi/extensions/work-side.ts"), cards = path.join(root, "tools/side/cards.mjs");
  for (const f of [ext, cards]) fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.copyFileSync(fileURLToPath(new URL("./extensions/work-side.ts", import.meta.url)), ext);
  const write = (word, at) => { fs.writeFileSync(cards, `export const DIR = "/none", projectOf = () => ({ key: "p" }), list = () => [{}], viewOf = () => ({ id: "${word}", state: "idle", title: "t", said: "" });`); fs.utimesSync(cards, at, at); };
  process.env.REX_BLOCK = "block:test";
  delete process.env.SIDE_CARD;
  const { default: workSide } = await import(pathToFileURL(ext).href);
  const load = async () => {
    let tool;
    await workSide({ on() {}, registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {}, registerTool: (d) => (tool = d) });
    return (await tool.execute("t", { action: "list" }, null, null, { cwd: root })).content[0].text;
  };
  write("old", 1000);
  assert.match(await load(), /^old/);
  write("new", 2000);
  assert.match(await load(), /^new/);
});
