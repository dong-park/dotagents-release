// 시험: node --test tools/rex/test_pi_desk.mjs. 임시 HOME·SIDE_HOME 으로 어댑터를 그대로 돌린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ADAPTER = fileURLToPath(new URL("./extensions/pi-desk/adapter", import.meta.url));
const DEAD = 2 ** 30;

function world(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-desk-test-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, "user"), side = path.join(tmp, "side");
  const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof text === "string" ? text : JSON.stringify(text)); };
  const status = (block, s) => put(path.join(home, ".local/state/dotagents/agent-status", `${block}.json`), typeof s === "string" ? s : { pid: process.pid, status: "idle", turn: 1, jobs: [], ...s });
  let n = 0;
  return {
    home, status,
    chat: (block, id, s = {}) => status(block, { session: `/s/--dir--/2026-01-01T00-00-00-000Z_${id}.jsonl`, ...s }),
    cardFile: (name, text) => put(path.join(side, "cards", name), text),
    // s 가 null 이면 꺼진 작업이다.
    card(chief, s, more = {}) {
      const id = `t${++n}`, block = `block:${id}`;
      if (s) status(block, s);
      put(path.join(side, "cards", `${id}.json`), { id, block, chief, created: n, launched: 1000, prompted: true, done: null, ...more });
    },
    run(rows, env = {}) {
      const input = JSON.stringify({ contract: 1, extension: "pi-desk", settings: {}, rows: rows.map((key) => ({ key, host: key.split("/")[0], harness: "pi" })) });
      const r = spawnSync(ADAPTER, { input, encoding: "utf8", env: { ...process.env, HOME: home, SIDE_HOME: side, ...env } });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.contract, 1);
      assert.deepEqual(Object.keys(out.rows), rows);
      return rows.map((k) => out.rows[k].fields.desk);
    },
  };
}

test("상태마다 세고, 물음·오류·하는 중·확인 순서로 적는다", (t) => {
  const w = world(t);
  w.chat("block:main", "me");
  w.card("me", null);
  w.card("me", { status: "idle" });
  w.card("me", { status: "working" });
  w.card("me", { status: "idle", jobs: ["npm test"] });
  w.card("me", { status: "error" });
  w.card("me", { status: "blocked" });
  w.card("me", { status: "idle" }, { done: 5 });
  assert.deepEqual(w.run(["local/block:main"]), ["물음 1 · 오류 1 · 하는 중 2 · 확인 2"]);
});

test("0 인 상태는 빼고, 작업은 맡긴 대화에만 붙는다", (t) => {
  const w = world(t);
  w.chat("block:a", "aaa"); w.chat("block:b", "bbb"); w.chat("block:c", "ccc");
  w.card("aaa", { status: "blocked" }); w.card("bbb", null); w.card("ccc", null, { done: 5 });
  assert.deepEqual(w.run(["local/block:a", "local/block:b", "local/block:c"]), ["물음 1", "확인 1", null]);
});

test("작업 폴더가 없으면 null 이다", (t) => {
  const w = world(t);
  w.chat("block:main", "me");
  assert.deepEqual(w.run(["local/block:main"]), [null]);
});

test("chief 가 없는 작업은 붙이지 않는다", (t) => {
  const w = world(t);
  w.chat("block:main", "me"); w.chat("block:odd", "null"); w.chat("block:empty", "");
  w.card(null, { status: "idle" }); w.card(undefined, { status: "idle" }); w.card("", { status: "idle" });
  assert.deepEqual(w.run(["local/block:main", "local/block:odd", "local/block:empty"]), [null, null, null]);
});

test("다른 기기의 줄은 블록 id 가 같아도 null 이다", (t) => {
  const w = world(t);
  w.chat("block:main", "me"); w.card("me", { status: "idle" });
  assert.deepEqual(w.run(["studio/block:main", "local/block:main"]), [null, "확인 1"]);
});

test("파일이 없거나 깨졌으면 그 줄이나 그 작업만 빠진다", (t) => {
  const w = world(t);
  w.chat("block:main", "me"); w.chat("block:killed", "me", { pid: DEAD });
  w.status("block:broken", "{"); w.status("block:null", "null"); w.status("block:nosession", { session: null });
  w.card("me", { status: "working" });
  w.cardFile("broken.json", "{"); w.cardFile("null.json", "null"); w.cardFile("odd.json", { id: "odd", chief: "me", block: 7, launched: 1000 }); w.cardFile("chief.json", { id: "chief", chief: 7 });
  assert.deepEqual(w.run(["local/block:main", "local/block:none", "local/block:broken", "local/block:null", "local/block:nosession", "local/block:killed"]), ["하는 중 1", null, null, null, null, null]);
});

test("PATH 에 node 가 없어도 돈다", (t) => {
  const w = world(t), bin = path.join(w.home, ".local/share/fnm/node-versions/v1/installation/bin");
  fs.mkdirSync(bin, { recursive: true }); fs.symlinkSync(process.execPath, path.join(bin, "node"));
  w.chat("block:main", "me"); w.card("me", { status: "idle" });
  assert.deepEqual(w.run(["local/block:main"], { PATH: "/usr/bin:/bin" }), ["확인 1"]);
});
