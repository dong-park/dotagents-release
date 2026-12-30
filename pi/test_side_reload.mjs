// node --test pi/test_side_reload.mjs
// 켜 둔 pi 에서 cards.mjs 가 바뀐 뒤 /reload 하면 work-side 가 새 cards.mjs 를 쓰는지 본다.
// 깔린 pi 의 jiti 로 pi 와 같은 설정으로 읽는다. Node 의 import 로 읽으면 jiti 가 주소를 바꾸는 문제를 놓친다. pi 가 없으면 건너뛴다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const jitiFile = (() => { try { return path.join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent/node_modules/jiti/lib/jiti.mjs"); } catch { return ""; } })();

test("/reload 하면 바뀐 cards.mjs 를 읽는다", { skip: !fs.existsSync(jitiFile) && "pi 가 없다" }, async (t) => {
  const { createJiti } = await import(pathToFileURL(jitiFile).href);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "side-reload-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ext = path.join(root, "pi/extensions/work-side.ts"), cards = path.join(root, "tools/side/cards.mjs");
  for (const f of [ext, cards]) fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.copyFileSync(fileURLToPath(new URL("./extensions/work-side.ts", import.meta.url)), ext);
  const write = (word, at) => { fs.writeFileSync(cards, `export const DIR = "/none", projectOf = () => ({ key: "p" }), list = () => [{}], viewOf = () => ({ id: "${word}", state: "idle", title: "t", said: "" });`); fs.utimesSync(cards, at, at); };
  process.env.REX_BLOCK = "block:test";
  delete process.env.SIDE_CARD;
  const virtualModules = { "@earendil-works/pi-tui": { matchesKey: () => false, isKeyRelease: () => false, Text: class {}, MouseRegion: class {} } };
  const load = async () => {
    const workSide = await createJiti(import.meta.url, { moduleCache: false, tryNative: false, fsCache: false, virtualModules }).import(ext, { default: true });
    let tool;
    await workSide({ on() {}, registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {}, registerTool: (d) => (tool = d) });
    return (await tool.execute("t", { action: "list" }, null, null, { cwd: root })).content[0].text;
  };
  write("old", 1000);
  assert.match(await load(), /^old/);
  write("new", 2000);
  assert.match(await load(), /^new/);
});
