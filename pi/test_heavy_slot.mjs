import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const bin = new URL("./extensions/heavy-slot/bin", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "heavy-"));
const tools = join(dir, "node_modules/.bin");
mkdirSync(tools, { recursive: true });
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HEAVY_SLOT_DIR: join(dir, "slots"), HEAVY_SLOTS: "2" };
delete env.HEAVY_SLOT_HELD;
const log = join(dir, "log");
const script = `#!/usr/bin/env node
const fs=require("fs");const a=process.argv.slice(2);
if(a.includes("args")){console.log(JSON.stringify(a));process.exit(7)}
if(a.includes("stdin")){process.stdin.pipe(process.stdout);return}
if(a.includes("nested")){const r=require("child_process").spawnSync(__dirname+"/tsc",["args"]);process.exit(r.status)}
fs.appendFileSync(${JSON.stringify(log)},"+");setTimeout(()=>fs.appendFileSync(${JSON.stringify(log)},"-"),+a.at(-1)||500);`;
for (const t of ["jest", "tsc", "react-native"]) writeFileSync(join(tools, t), script, { mode: 0o755 });
const run = (t, args, o = {}) => spawnSync(join(tools, t), args, { env, encoding: "utf8", ...o });
const start = (t, args, o = {}) => spawn(join(tools, t), args, { env, stdio: "ignore", ...o });
const ended = (p) => new Promise((r) => p.on("exit", r));
const waitFor = async (f) => { for (let i = 0; i < 300; i++) { if (f()) return; await sleep(100); } throw new Error("시간 초과"); };
const text = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

try {
  let r = run("tsc", ["args", "a b", "c;d", "$x"]);
  assert.equal(r.status, 7);
  assert.deepEqual(JSON.parse(r.stdout), ["args", "a b", "c;d", "$x"]);
  assert.equal(run("tsc", ["stdin"], { input: "안녕" }).stdout, "안녕");
  assert.deepEqual(JSON.parse(run("jest", ["args"]).stdout), ["--maxWorkers=2", "args"]);
  assert.deepEqual(JSON.parse(run("jest", ["args", "-i"]).stdout), ["args", "-i"]);

  await Promise.all([1, 2, 3, 4, 5].map(() => ended(start("tsc", ["700"]))));
  let now = 0, max = 0;
  for (const c of text()) { now += c === "+" ? 1 : -1; max = Math.max(max, now); }
  assert.equal(text().length, 10);
  assert.equal(max, 2);

  rmSync(log);
  const held = [start("tsc", ["600000"], { detached: true }), start("tsc", ["600000"], { detached: true })];
  try {
    await waitFor(() => text() === "++");
    assert.equal(run("react-native", ["start", "args"]).status, 7, "서버는 기다리지 않는다");
    const waiting = start("tsc", ["100"]);
    await sleep(1500);
    assert.equal(text(), "++", "자리가 없으면 기다린다");
    process.kill(-held[0].pid, "SIGKILL");
    await ended(waiting);
    assert.equal(text(), "+++-", "강제로 끝낸 자리는 바로 풀린다");
  } finally {
    for (const p of held) try { process.kill(-p.pid, "SIGKILL"); } catch {}
  }
  assert.equal(run("jest", ["nested"], { env: { ...env, HEAVY_SLOTS: "1" } }).status, 7, "안에서 부른 명령은 다시 기다리지 않는다");
  console.log("heavy-slot: 통과");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
