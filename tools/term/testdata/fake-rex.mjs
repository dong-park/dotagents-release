#!/usr/bin/env node
// 시험용 가짜 rex. 세계는 FAKE_REX_WORLD(JSON 파일)에 있고 부른 줄은 FAKE_REX_LOG 에 한 줄씩 남긴다.
// 세계: { machines: { local: { sessions: [{session_id,label}], blocks: [{block_id,label,window_id,session_id,screen}] }, <host>: {...} },
//        hosts: [{label}], check: { <label>: "reachable" | "not reachable from here" } }
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const WORLD = process.env.FAKE_REX_WORLD;
const load = () => JSON.parse(fs.readFileSync(WORLD, "utf8"));
const save = (w) => fs.writeFileSync(WORLD, JSON.stringify(w, null, 2));
let a = process.argv.slice(2);
let host = "local";
if (a[0] === "-S") { host = a[1]; a = a.slice(2); }
if (process.env.FAKE_REX_LOG) fs.appendFileSync(process.env.FAKE_REX_LOG, JSON.stringify({ host, args: a }) + "\n");
const out = (v) => process.stdout.write(JSON.stringify(v, null, 2) + "\n");
const die = (msg, code = 1) => { process.stderr.write(`Error: ${msg}\n`); process.exit(code); };
const opt = (name) => { const i = a.indexOf(name); return i >= 0 ? a[i + 1] : undefined; };

let w = load();
const m = () => w.machines[host] ?? die(`cannot reach server "${host}"`);
// 진짜 rex 처럼 REX_BLOCK 이 살아 있는 블록을 가리키면 그 블록의 세션에서만 찾는다.
const scope = () => {
  const me = process.env.REX_BLOCK && m().blocks.find((b) => b.block_id === process.env.REX_BLOCK);
  return me ? m().blocks.filter((b) => b.session_id === me.session_id) : m().blocks;
};
const find = (t) => {
  const b = scope().find((b) => b.block_id === t || b.block_id.endsWith(t) || b.label === t);
  return b ?? die(`block target "${t}" not found`, 3);
};

const cmd = a[0] === "block" || a[0] === "session" || a[0] === "client" ? `${a[0]} ${a[1]}` : a[0] === "hosts" ? `hosts ${a[1] ?? "list"}` : a[0];
switch (cmd) {
  case "ls": out({ sessions: m().sessions }); break;
  case "session new": {
    const n = (w.seq = (w.seq ?? 0) + 1);
    const sid = `session:new${n}`, bid = `block:00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
    m().sessions.push({ session_id: sid, label: a[2] });
    m().blocks.push({ block_id: bid, label: "shell", window_id: `window:w${n}`, session_id: sid, screen: "" });
    save(w);
    out({ session_id: sid, initial_windows: [{ window_id: `window:w${n}`, block_ids: [bid], revision: 1 }] });
    break;
  }
  // 앱 클라이언트는 세계의 clients: [{ client_id, info: { kind }, session_ids }] 로 준다.
  case "client ls": if (m().clients === "fail") die("unknown command client ls", 2); out({ clients: m().clients ?? [] }); break;
  case "session rename": {
    const s = m().sessions.find((x) => x.session_id === a[2] || x.label === a[2]) ?? die(`session target "${a[2]}" not found`, 3);
    s.label = a[3];
    save(w);
    break;
  }
  case "block ls": {
    const s = opt("-s") ?? die("rex block ls --json requires one session. Pass -s SESSION", 2);
    out({ blocks: m().blocks.filter((b) => b.session_id === s).map(({ screen, session_id, ...b }) => ({ creator_name: "com.superlogical.terminal", ...b })) });
    break;
  }
  case "block inspect": { const b = find(a[2]); out({ session_id: b.session_id, block: { block_id: b.block_id, label: b.label, window_id: b.window_id }, api: {} }); break; }
  case "block close": { const b = find(a[2]); m().blocks = m().blocks.filter((x) => x !== b); save(w); break; }
  case "capture": { const b = find(opt("-b")); const text = b.screen_file ? fs.readFileSync(b.screen_file, "utf8") : (b.screen ?? ""); process.stdout.write(text.replace(/\n*$/, "\n")); break; }
  case "send": { find(opt("-b")); break; }
  case "send-key": { find(opt("-b")); break; }
  case "hosts list": out({ home: { this_machine: true }, hosts: (w.hosts ?? []).map((h) => ({ host: { id: `host:${h.label}`, label: h.label, endpoints: [`ssh://${h.label}`] }, from: "home", held: false })), warnings: [] }); break;
  case "hosts check": out({ hosts: (w.hosts ?? []).map((h) => { const status = w.check?.[h.label] ?? "reachable"; return { label: h.label, id: `host:${h.label}`, status, endpoint: `ssh://${h.label}`, ...(status === "reachable" ? {} : { detail: "timed out" }) }; }) }); break;
  case "run": {
    const sep = a.indexOf("--");
    const argv = a.slice(sep + 1);
    const n = (w.seq = (w.seq ?? 0) + 1);
    const id = `block:00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
    const screen_file = path.join(path.dirname(WORLD), `screen-${n}.txt`);
    fs.writeFileSync(screen_file, "");
    const st = a.slice(0, sep).includes("-s") ? a[a.indexOf("-s") + 1] : undefined;
    const ss = st ? m().sessions.filter((s) => s.session_id === st || s.label === st) : [m().sessions[0]];
    if (!ss.length) die(`session target "${st}" not found`, 3);
    if (ss.length > 1) die(`session target "${st}" is ambiguous`, 3);
    const b = { block_id: id, label: opt("--label") ?? "shell", window_id: `window:w${n}`, session_id: ss[0].session_id, screen_file };
    m().blocks.push(b);
    save(w);
    if (host === "local" && !process.env.FAKE_REX_NO_START) {
      // 블록 안에서처럼 REX_BLOCK 을 주고 명령을 끝까지 돌린다. --keep-open 이 없으면 끝난 블록을 닫는다.
      const env = { ...process.env, REX_BLOCK: id };
      for (let i = 0; i < a.length; i++) if (a[i] === "--env") { const [k, ...v] = a[i + 1].split("="); env[k] = v.join("="); }
      const fd = fs.openSync(screen_file, "a");
      spawnSync(argv[0], argv.slice(1), { env, cwd: opt("--cwd"), stdio: ["ignore", fd, fd] });
      fs.closeSync(fd);
      w = load();
      if (!a.includes("--keep-open")) { m().blocks = m().blocks.filter((x) => x.block_id !== id); save(w); }
    }
    out({ window_id: b.window_id, block_ids: [id], revision: 1 });
    break;
  }
  default: die(`unknown command ${a.join(" ")}`, 2);
}
