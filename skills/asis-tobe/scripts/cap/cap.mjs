#!/usr/bin/env node
// 화면 캡처 데몬: 브라우저를 한 번 띄워 로그인 상태로 붙잡고, 단계 목록을 HTTP로 받아 같은 페이지에서 실행한다.
//
//   node cap.mjs serve --base http://localhost:3330 --out <screens> [--token-file t.txt] [--state s.json] [--start /meal-care/index.html?standalone] [--port 9471]
//   node cap.mjs serve --base https://<운영> --state prod.json --headed   # 처음 한 번: 사람이 로그인 → state 저장 후 종료
//   localhost 가 아닌 base 는 자동 읽기 전용 (GET·HEAD·OPTIONS 만 통과, 막힌 요청은 응답의 blocked 에)
//   node cap.mjs stop [--port 9471]      # 끄고 포트가 닫혔는지 확인. serve 는 --idle 분(기본 30) 동안 요청이 없어도 꺼진다
//   node cap.mjs run steps.json          # 또는: echo '[{"shot":"a"}]' | node cap.mjs run -
//
// 단계: {goto:"/path"} {tap:"보이는 글자"} {sel:"css"} {fill:["css","값"]} {press:"Enter"}
//       {ref:"e3"} {save:"화면"} {wait:ms} {scroll:["css"|null, y]} {shot:"이름"} {peek:"이름"} {aria:"css"|""} {text:"css"} {eval:"js 식"} {list:true}
// 실패한 단계에서 멈추고, 마지막에 지금 화면의 누를 수 있는 것 목록을 돌려준다.
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";

const require = createRequire(import.meta.url);
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const PORT = Number(arg("port", 9471));

function chromiumPath() {
  const root = path.join(os.homedir(), "Library/Caches/ms-playwright");
  const dirs = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split("-")[1] - a.split("-")[1]);
  for (const d of dirs) for (const sub of ["chrome-mac-arm64", "chrome-mac"]) {
    const p = path.join(root, d, sub, "Chromium.app/Contents/MacOS/Chromium");
    if (fs.existsSync(p)) return p;
  }
  throw new Error("ms-playwright 캐시에 Chromium 이 없다");
}

// 화면 위에서 누를 수 있는 것만 짧게. 에이전트가 DOM 덤프 스크립트를 따로 짜지 않게 한다.
// 줄마다 ref(e1, e2…)를 붙이고 {ref:"e3"} 으로 누른다. playwright-mcp 의 스냅샷 ref 방식. list 를 다시 부르면 번호가 새로 매겨진다
// cursor:pointer 요소도 넣는다. SVG g[data-tray-section] 처럼 태그로 안 잡히는 클릭 요소가 있다(10/26 셀렉터 추측 5번)
const LIST = () => {
  document.querySelectorAll("[data-cap-ref]").forEach((e) => e.removeAttribute("data-cap-ref"));
  const hit = "button,a,[role=button],[data-action],[data-ps-act],input,select,textarea,[onclick]";
  const ptr = (e) => e instanceof Element && getComputedStyle(e).cursor === "pointer";
  return [...document.querySelectorAll("*")]
    .filter((e) => e.matches(hit) || (ptr(e) && !ptr(e.parentElement)))
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; })
    // 가운데를 다른 요소가 덮고 있으면 뺀다.
    .filter((e) => { const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 1)); return !h || e.contains(h) || h.contains(e); })
    .slice(0, 60)
    .map((e, i) => {
      e.setAttribute("data-cap-ref", `e${i + 1}`);
      const r = e.getBoundingClientRect();
      const a = [...e.attributes].filter((x) => (x.name.startsWith("data-") && x.name !== "data-cap-ref") || x.name === "id").map((x) => `${x.name}=${x.value}`).join(" ");
      return `e${i + 1} ${Math.round((r.left / innerWidth) * 100)},${Math.round((r.top / innerHeight) * 100)}% ${e.tagName.toLowerCase()} ${a} "${(e.innerText || e.textContent || e.value || e.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 30)}"`;
    });
};

// ref 로 누른 요소를 다음 세션에서도 쓸 셀렉터로 바꾼다. save 가 ref 대신 이것을 남긴다. stagehand 의 행동 캐시와 같은 생각
const STABLE = (e) => {
  const q = (s) => document.querySelectorAll(s).length === 1;
  if (e.id && q(`#${CSS.escape(e.id)}`)) return { sel: `#${CSS.escape(e.id)}` };
  for (const x of e.attributes) {
    if (!x.name.startsWith("data-") || x.name === "data-cap-ref") continue;
    const s = `${e.tagName.toLowerCase()}[${x.name}="${CSS.escape(x.value)}"]`;
    if (q(s)) return { sel: s };
  }
  const t = (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim();
  return t ? { tap: t.slice(0, 40) } : null;
};

async function serve() {
  const { chromium } = require("playwright-core");
  const base = arg("base", "http://localhost:3330");
  const out = path.resolve(arg("out", "screens"));
  fs.mkdirSync(out, { recursive: true });
  // --state: 로그인 쿠키를 파일로 남겨 다음 serve 에서 로그인을 건너뛴다. 파일이 없고 --headed 면 사람이 로그인할 때까지 기다린다.
  const stateFile = arg("state");
  const hasState = stateFile && fs.existsSync(stateFile);
  const headed = process.argv.includes("--headed");
  const browser = await chromium.launch({ headless: !headed, executablePath: chromiumPath() });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: base, ...(hasState ? { storageState: stateFile } : {}) });
  // localhost 가 아니면 읽기 전용: GET·HEAD 말고는 브라우저 밖으로 못 나간다. 운영 화면을 찍다가 저장을 눌러도 회원 데이터가 안 바뀐다.
  const readonly = process.argv.includes("--readonly") || !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(base);
  const blocked = [];
  // 토큰 로그인 중에는 세션 발급 POST 만 통과시킨다. 안 그러면 --readonly 와 --token-file 을 같이 못 쓴다(10/26)
  let loggingIn = false;
  if (readonly) {
    await ctx.route("**/*", (r) => {
      const q = r.request();
      if (["GET", "HEAD", "OPTIONS"].includes(q.method()) || (!hasState && headed)) return r.continue();
      if (loggingIn && new URL(q.url()).pathname === "/api/auth/session") return r.continue();
      blocked.push(`${q.method()} ${new URL(q.url()).pathname}`);
      return r.abort("blockedbyclient");
    });
    console.log("readonly: GET 외 요청 차단");
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  const tokenFile = arg("token-file");
  if (stateFile && !hasState && headed) {
    // ponytail: 로그인 화면을 벗어나면 로그인한 것으로 본다. 앱마다 다르면 --login-path 를 늘릴 것
    await page.goto(arg("login-path", "/login"));
    console.log("열린 창에서 로그인하세요 (5분)");
    await page.waitForURL((u) => !u.pathname.startsWith(arg("login-path", "/login")), { timeout: 300000 });
    await ctx.storageState({ path: stateFile });
    console.log("state 저장", stateFile, "— 이제 --headed 없이 다시 serve 하세요");
    return browser.close();
  } else if (tokenFile && !hasState) {
    // test 웹 로그인: 서명한 JWT 를 BFF 세션으로 바꾼다 (memory: reference_test_web_login_jwt_recipe)
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    loggingIn = true;
    const st = await page.evaluate(async (t) => (await fetch("/api/auth/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessToken: t }) })).status, fs.readFileSync(tokenFile, "utf8").trim());
    loggingIn = false;
    console.log("login", st);
    if (stateFile && st < 300) await ctx.storageState({ path: stateFile });
  }
  await page.goto(arg("start", "/meal-care/index.html?standalone"), { waitUntil: "networkidle", timeout: 60000 }).catch((e) => console.log("start", e.message));

  // 성공한 단계를 쌓았다가 {save:"이름"} 에서 steps 폴더에 쓴다. 확인용 단계는 빼고, ref 는 STABLE 셀렉터로 바꾼다
  const stepsDir = path.resolve(arg("steps", path.join(out, "..", "steps")));
  const done = [];
  const run = async (steps) => {
    const res = [];
    errors.length = 0;
    blocked.length = 0;
    for (const s of steps) {
      const [k, v] = Object.entries(s)[0];
      let keep = ["peek", "aria", "text", "eval", "list", "save"].includes(k) ? null : s;
      try {
        if (k === "ref") {
          const l = page.locator(`[data-cap-ref="${v}"]`);
          if (!(await l.count())) throw new Error(`ref ${v} 없음. list 를 다시 불러 번호를 새로 받는다`);
          keep = await l.first().evaluate(STABLE).catch(() => null);
          await l.first().click({ timeout: 5000 });
        }
        else if (k === "save") {
          fs.mkdirSync(stepsDir, { recursive: true });
          const f = path.join(stepsDir, `${v}.json`);
          fs.writeFileSync(f, JSON.stringify(done.splice(0)));
          res.push({ saved: f });
          continue;
        }
        // goto 는 새 장면의 시작이다. save 없이 지나간 단계가 다음 save 에 섞이지 않게 비운다(10/26 재생 6번이 report 저장에 섞임)
        else if (k === "goto") { done.length = 0; await page.goto(v, { waitUntil: "networkidle", timeout: 30000 }); }
        else if (k === "tap") await page.getByText(v, { exact: false }).filter({ visible: true }).first().click({ timeout: s.opt ? 1500 : 5000 });
        else if (k === "sel") await page.locator(v).filter({ visible: true }).first().click({ timeout: s.opt ? 1500 : 5000 });
        else if (k === "fill") { const l = page.locator(v[0]).first(); await l.fill(String(v[1])); await l.dispatchEvent("change"); await l.blur(); } // 앱이 change·blur 에서 값을 모델에 넣는다(10/23 g 칸)
        else if (k === "press") await page.keyboard.press(v);
        else if (k === "wait") await page.waitForTimeout(v);
        else if (k === "scroll") await page.evaluate(([c, y]) => (c ? document.querySelector(c) : document.scrollingElement).scrollTo(0, y), v);
        else if (k === "shot") await page.screenshot({ path: path.join(out, `${v}.png`) });
        // 확인용: 1배율 jpeg. 2배율 png 를 Read 하면 이미지가 컨텍스트에 쌓인다(10/26 47장, 컨텍스트 437k)
        else if (k === "peek") { const f = path.join(out, "_peek", `${v}.jpg`); fs.mkdirSync(path.dirname(f), { recursive: true }); await page.screenshot({ path: f, scale: "css", type: "jpeg", quality: 50 }); res.push({ peek: f }); continue; }
        // 화면 글자·구조를 이미지 없이 확인한다. 접근성 트리를 "역할 이름" 줄로 편다. ariaSnapshot 은 1.49 부터라 1.48 API 를 쓴다
        else if (k === "aria") {
          const root = v ? await page.locator(v).first().elementHandle({ timeout: 5000 }) : undefined;
          const lines = [], walk = (n, d) => { if (n.name || n.value) lines.push(`${"  ".repeat(d)}${n.role} "${String(n.name || n.value).replace(/\s+/g, " ").slice(0, 60)}"`); (n.children || []).forEach((c) => walk(c, d + 1)); };
          const t = await page.accessibility.snapshot({ root, interestingOnly: true });
          if (t) walk(t, 0);
          // 이름 없는 요소 하나만 고르면 트리가 비므로 글자로 대신한다
          if (!lines.length && root) lines.push((await root.innerText()).replace(/\s+/g, " ").slice(0, 2000));
          res.push({ aria: lines.slice(0, 120).join("\n") });
          continue;
        }
        else if (k === "text") { res.push({ text: await page.locator(v).first().innerText({ timeout: 3000 }) }); continue; }
        else if (k === "eval") { res.push({ eval: await page.evaluate(v) }); continue; }
        else if (k === "list") { res.push({ list: await page.evaluate(LIST) }); continue; }
        else throw new Error(`모르는 단계 ${k}`);
        if (["tap", "sel", "ref", "press", "goto"].includes(k)) await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
        if (keep) done.push(keep);
        res.push({ ok: `${k} ${JSON.stringify(v).slice(0, 40)}` });
      } catch (e) {
        // 첫 줄은 "Timeout 5000ms" 뿐이다. 왜 못 눌렀는지는 call log 뒷줄에 있어 그 줄을 같이 준다(agent-browser 의 covered by 오류)
        // {…, opt:true} 는 있으면 하고 없으면 넘어간다. 가끔 뜨는 알림창 닫기용
        if (s.opt) { done.push(s); res.push({ skip: `${k} ${JSON.stringify(v).slice(0, 40)}` }); continue; }
        const why = e.message.replace(/\u001b\[\d+m/g, "").split("\n").filter((x) => /intercepts pointer|not visible|outside of the viewport|not stable|detached|resolved to \d+ elements/.test(x)).pop();
        res.push({ fail: `${k} ${JSON.stringify(v).slice(0, 40)}`, error: e.message.split("\n")[0], ...(why ? { why: why.trim().slice(0, 200) } : {}) });
        break;
      }
    }
    // 누를 수 있는 것 목록이 직전과 같으면 다시 보내지 않는다. agent-browser --delta 와 같은 생각
    const vis = await page.evaluate(LIST).catch(() => []);
    const same = vis.join("\n") === lastVis;
    lastVis = vis.join("\n");
    return { url: page.url(), steps: res, pageErrors: [...errors], ...(blocked.length ? { blocked: [...blocked] } : {}), visible: same ? "unchanged" : vis };
  };
  let lastVis = "";

  // 끄는 길은 둘이다. stop 요청, 또는 --idle 분 동안 요청이 없을 때. 에이전트가 pkill 로 껐다고 잘못 보고한 일이 있다(10/26)
  const quit = async () => { await browser.close().catch(() => {}); process.exit(0); };
  const idleMs = Number(arg("idle", 30)) * 60000;
  let idle = setTimeout(quit, idleMs);
  http.createServer((req, rsp) => {
    clearTimeout(idle);
    idle = setTimeout(quit, idleMs);
    if (req.url === "/stop") { rsp.end("stopping"); return setTimeout(quit, 100); }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try { rsp.end(JSON.stringify(await run(JSON.parse(body || "[]")), null, 1)); }
      catch (e) { rsp.statusCode = 500; rsp.end(String(e.message)); }
    });
  }).on("error", async (e) => { console.error(`포트 ${PORT}: ${e.code}. 다른 --port 를 준다`); await quit(); })
    .listen(PORT, "127.0.0.1", () => console.log(`cap ready :${PORT} base=${base} out=${out} idle=${idleMs / 60000}m`));
}

// 끈 뒤 포트가 실제로 닫혔는지 확인해서 결과를 JSON 으로 낸다
async function stop() {
  const url = `http://127.0.0.1:${PORT}`;
  await fetch(`${url}/stop`, { method: "POST" }).catch(() => {});
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (!(await fetch(url, { method: "POST", body: "[]" }).then(() => true, () => false))) return console.log(JSON.stringify({ stopped: true, port: PORT }));
  }
  console.log(JSON.stringify({ stopped: false, port: PORT }));
  process.exit(1);
}

async function client() {
  const f = process.argv[3];
  let body = f === "-" ? fs.readFileSync(0, "utf8") : /^\s*[[{]/.test(f) ? f : fs.readFileSync(f, "utf8");
  if (body.trim().startsWith("{")) body = `[${body}]`; // 단계 하나만 주면 목록으로 감싼다
  const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: "POST", body });
  console.log(await r.text());
}

function usage() {
  console.log(`cap.mjs — 화면 캡처 데몬

  node cap.mjs serve --base http://localhost:3330 --out <screens> [--token-file t.txt] [--start /meal-care/index.html?standalone] [--port 9471]
  node cap.mjs run steps.json          # 또는: echo '[{"shot":"a"}]' | node cap.mjs run -
  node cap.mjs stop [--port 9471]

단계 키: goto tap sel ref save fill press wait scroll shot peek aria text eval list`);
}

const cmd = process.argv[2];
if (!cmd || cmd === "--help" || cmd === "-h") { usage(); process.exit(0); }
({ serve, stop }[cmd] || client)().catch((e) => { console.error(e.message); process.exit(1); });
