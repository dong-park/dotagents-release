#!/usr/bin/env node
// pi-role: 역할의 모델로 pi 를 띄운다. 모델은 pi/model-roles.json 의 순서에서 한도에 걸리지 않은 첫 모델이다.
//   pi-role <역할> [--author provider/id] [--timeout 초] -- [pi 인자…]
//   pi-role --pick <역할> [--author provider/id]   고를 모델만 보인다. 끝 코드 0 고름 · 2 기다릴 것 · 3 없음
//   pi-role --limits                                걸린 한도
// 쓸 모델이 없으면 해제가 30분 안일 때 기다렸다 띄우고, 멀면 「쓸 모델 없음 …」을 stderr 에 쓰고 3 으로 끝난다.
// --timeout 은 모델이 도는 시간만 잰다. 넘으면 끊고 124 로 끝난다. 띄운 pi 는 model-fallback 확장이 한도에서 다음 모델로 잇는다.
// 리뷰 역할의 작성 모델은 --author 가 없으면 PI_PROVIDER/PI_MODEL(부른 pi 의 모델)이다.
import { spawn } from "node:child_process";
import * as core from "./core.mjs";

const fail = (msg, code = 1) => { process.stderr.write(`pi-role: ${msg}\n`); process.exit(code); };
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

function parseArgs(argv) {
  const out = { pi: [] };
  const dash = argv.indexOf("--");
  const own = dash >= 0 ? argv.slice(0, dash) : argv;
  out.pi = dash >= 0 ? argv.slice(dash + 1) : [];
  for (let i = 0; i < own.length; i++) {
    const a = own[i];
    if (a === "--author") out.author = own[++i];
    else if (a === "--timeout") out.timeout = Number(own[++i]);
    else if (a === "--pick") { out.pick = true; out.role = own[++i]; }
    else if (a === "--limits") out.limits = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else if (!out.role && !a.startsWith("-")) out.role = a;
    else fail(`모르는 인자: ${a}`);
  }
  return out;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || (!o.role && !o.limits)) {
    process.stdout.write("pi-role <역할> [--author provider/id] [--timeout 초] -- [pi 인자…]\npi-role --pick <역할> · pi-role --limits\n");
    return 0;
  }
  if (o.limits) {
    for (const [k, v] of Object.entries(core.readLimits())) process.stdout.write(`${k} ${core.holdText(v)} 「${v.text.slice(0, 120)}」\n`);
    return 0;
  }
  const cfg = core.loadRoles();
  if (!cfg.roles[o.role]) fail(`역할 파일(${core.rolesPath()})에 없는 역할: ${o.role}. 있는 역할: ${Object.keys(cfg.roles).join(", ")}`);
  const author = o.author || (process.env.PI_PROVIDER && process.env.PI_MODEL ? `${process.env.PI_PROVIDER}/${process.env.PI_MODEL}` : undefined);
  let r = core.pick(o.role, { author, cfg });
  if (o.pick) {
    for (const l of core.skipLines(r)) process.stderr.write(`${l}\n`);
    if (r.model) { process.stdout.write(`${r.model}\n`); return 0; }
    process.stderr.write(`${r.wait ? core.waitLine(r) : core.noneLine(r)}\n`);
    return r.wait ? 2 : 3;
  }
  if (o.pi.includes("--model") || o.pi.includes("-m")) fail("--model 은 주지 않는다. 역할 파일이 고른다.");
  for (let n = 0; r.wait && n < 3; n++) {
    const line = core.waitLine(r);
    core.log(line); process.stderr.write(`${line}\n`);
    await sleep(r.wait.until - Date.now() + 5000);
    r = core.pick(o.role, { author, cfg });
  }
  if (!r.model) {
    const line = core.noneLine(r);
    core.log(line); process.stderr.write(`${line}\n`);
    return 3;
  }
  for (const l of core.skipLines(r)) { core.log(l); process.stderr.write(`${l}\n`); }
  const args = [...o.pi];
  // 확장을 끄고 부르면 이 확장과 역할 모델의 provider 패키지(devin 등)만 다시 건다. 한도에서 다음 모델로 잇는 일은 확장이 한다.
  if (args.includes("--no-extensions") || args.includes("-ne")) {
    for (const d of core.providerExtensionDirs(o.role, cfg)) args.push("-e", d);
    args.push("-e", core.EXTENSION_DIR);
  }
  args.push("--model", r.model);
  const env = { ...process.env, AGENT_MODEL_ROLE: o.role, ...(author ? { AGENT_MODEL_AUTHOR: author } : {}) };
  const child = spawn(process.env.PI_ROLE_PI || "pi", args, { stdio: "inherit", env });
  for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
  process.on("SIGINT", () => {}); // Ctrl+C 는 같은 프로세스 묶음의 pi 가 받는다.
  let timedOut = false;
  const t = o.timeout > 0 ? setTimeout(() => {
    timedOut = true;
    const line = `${r.model} ${o.timeout}초 초과로 끊었다 · ${o.role}`;
    core.log(line); process.stderr.write(`${line}\n`);
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  }, o.timeout * 1000) : null;
  return await new Promise((resolve) => {
    child.on("error", (e) => { process.stderr.write(`pi-role: pi 를 띄우지 못했다: ${e.message}\n`); resolve(127); });
    child.on("exit", (code, sig) => {
      if (t) clearTimeout(t);
      resolve(timedOut ? 124 : code ?? (sig ? 128 + ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 }[sig] ?? 0) : 1));
    });
  });
}

main().then((code) => process.exit(code), (e) => fail(e.message));
