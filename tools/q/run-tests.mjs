#!/usr/bin/env node
// q 시험을 묶음으로 나눠 동시에 돌린다. test_q.mjs 는 SHARD=K/N 묶음 N개로, test_stats.mjs·test_ci.mjs 는 하나씩 띄운다.
// 실패한 시험과 합계만 낸다. 실패가 있거나 돈 시험 수의 합이 전체와 다르면 종료 코드 1 이다.
// 사용: node tools/q/run-tests.mjs [--shards N] [--test-name-pattern <무늬>]
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const at = argv.indexOf("--shards");
const shards = at >= 0 ? Number(argv.splice(at, 2)[1]) : Math.min(8, os.availableParallelism());
if (!Number.isInteger(shards) || shards < 1) { console.error("--shards 뒤에 1 이상의 수를 준다."); process.exit(2); }
const filtered = argv.some((a) => a.startsWith("--test-name-pattern"));

const run = (label, file, env = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, ["--test-reporter=tap", ...argv, path.join(here, file)], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  p.on("close", (code, signal) => resolve({ label, out, code: code ?? 1, signal }));
});
const num = (out, key) => Number((out.match(new RegExp(`^# ${key} (\\d+)`, "m")) ?? [])[1] ?? NaN);
// 실패한 시험 하나: 「not ok」 줄과 그 아래 들여 쓴 까닭 줄.
function failures(out) {
  const lines = out.split("\n"), found = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^not ok /.test(lines[i])) continue;
    const block = [lines[i]];
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]) && block.length < 40; j++) block.push(lines[j]);
    found.push(block.join("\n"));
  }
  return found;
}

const started = Date.now();
const results = await Promise.all([
  ...Array.from({ length: shards }, (_, k) => run(`test_q ${k}/${shards}`, "test_q.mjs", { SHARD: `${k}/${shards}` })),
  run("test_stats", "test_stats.mjs"),
  run("test_ci", "test_ci.mjs"),
]);
let tests = 0, pass = 0, fail = 0, bad = false, ran = 0;
const totals = new Set();
for (const r of results) {
  const t = num(r.out, "tests"), p = num(r.out, "pass"), f = num(r.out, "fail");
  const fs = failures(r.out);
  for (const f1 of fs) console.log(`[${r.label}] ${f1}\n`);
  // 합계 줄이 없거나 실패 줄 없이 죽은 묶음은 출력 끝을 보인다.
  if (Number.isNaN(t) || (r.code !== 0 && !fs.length)) {
    bad = true;
    console.log(`[${r.label}] 종료 코드 ${r.code}${r.signal ? ` · ${r.signal}` : ""} · 합계를 읽지 못했거나 실패 줄이 없다. 출력 끝:\n${r.out.trim().split("\n").slice(-20).join("\n")}\n`);
  }
  if (r.code !== 0) bad = true;
  tests += t || 0; pass += p || 0; fail += f || 0;
  const m = r.out.match(/^# shard \d+\/\d+ ran (\d+) of (\d+)/m);
  if (r.label.startsWith("test_q")) { if (m) { ran += Number(m[1]); totals.add(Number(m[2])); } else bad = true; }
}
// 묶음이 돈 시험 수의 합이 test_q.mjs 의 시험 수와 같아야 한다. 이름 무늬로 거르면 수가 달라 보지 않는다.
const total = totals.size === 1 ? [...totals][0] : NaN;
if (ran !== total) { bad = true; console.log(`묶음이 돈 test_q 시험 ${ran}개가 전체 ${total}개와 다르다.\n`); }
const others = results.filter((r) => !r.label.startsWith("test_q")).reduce((a, r) => a + (num(r.out, "tests") || 0), 0);
if (!filtered && tests - others !== total) { bad = true; console.log(`test_q 합계 ${tests - others}개가 전체 ${total}개와 다르다.\n`); }
console.log(`# shards ${shards}\n# tests ${tests}\n# pass ${pass}\n# fail ${fail}\n# seconds ${Math.round((Date.now() - started) / 1000)}`);
process.exit(bad || fail ? 1 : 0);
