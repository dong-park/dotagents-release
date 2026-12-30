// side: pi 오른쪽 칸의 데스크. pi 확장 work-side.ts 가 띄운다. 구조와 키는 README.md 에 있다.
import fs from "node:fs";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { KeyReader } from "../q/tui.mjs";
import { S } from "./text.mjs";
import { Panel } from "./panel.mjs";
import { Stage, alive, finish, list, load, projectOf, ready, rexSessionOf, start, viewOf, writeJson, oneLine } from "./cards.mjs";

const { values: o } = parseArgs({ options: { dir: { type: "string" }, owner: { type: "string" }, block: { type: "string" }, lock: { type: "string" } } });
const self = process.env.REX_BLOCK;
if (!process.stdin.isTTY || !process.stdout.isTTY || !o.dir || !o.owner || !o.block || !o.lock || !self) { console.error("side: pi 에서 /side 로 연다."); process.exit(2); }

const out = process.stdout, project = projectOf(o.dir), stage = new Stage({ owner: o.block, self, session: rexSessionOf(o.block) });
const mark = () => writeJson(o.lock, { pid: process.pid, block: self, showing: stage.showing, session: stage.session });
let prev = [], timer = null, closed = false, esc = null, share = 0.36;
const draw = () => { timer ??= setTimeout(() => {
  timer = null;
  if (closed) return;
  const { rows, cursor } = panel.frame();
  let s = "\x1b[?2026h\x1b[?25l";
  rows.forEach((r, i) => { if (r !== prev[i]) s += `\x1b[${i + 1};1H${r}\x1b[0m`; });
  prev = rows;
  out.write(`${s}${cursor ? `\x1b[${cursor.row + 1};${cursor.col + 1}H\x1b[?25h` : ""}\x1b[?2026l`);
}, 25); };
const attempt = (f) => { try { return f(); } catch (e) { panel.say(oneLine(e.message), S.red, 8000); return null; } };
const refresh = () => { panel.set(list(project.key).map(viewOf)); draw(); };
const back = (focus = true) => { attempt(() => stage.back(share, focus)); attempt(mark); refresh(); };
const quit = () => {
  if (closed) return;
  closed = true;
  // 보이던 작업의 pi 는 끄지 않고 창에서만 뗀다.
  try { stage.drop(); } catch {}
  out.write("\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l");
  try { process.stdin.setRawMode(false); } catch {}
  fs.rmSync(o.lock, { force: true });
  process.exit(0);
};
const panel = new Panel({ width: out.columns, height: out.rows, name: project.name, draw, io: {
  open: (v) => attempt(() => {
    // 더블클릭이나 잇단 Enter 의 둘째 입력이다.
    if (stage.showing) return;
    // 목록을 그린 뒤 바뀌었을 수 있어 파일을 다시 읽는다.
    stage.show(ready(load(v.id), stage.session).block, 0.5); mark();
  }),
  finish: (v) => { const ok = attempt(() => finish({ ...load(v.id), pr: v.pr })); refresh(); if (ok) panel.say(`Done. You can reopen it from DONE`, S.green, 3000); },
  create: (text) => { const c = attempt(() => start({ title: oneLine(text.split("\n")[0]).slice(0, 60), prompt: text, cwd: o.dir }, stage.session)); refresh(); return c?.id; },
  leave: () => attempt(() => stage.focus(o.block)),
  url: (u) => spawn("open", [u], { stdio: "ignore", detached: true }).unref(), quit,
} });
attempt(mark);
for (const s of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(s, quit);
// 작업의 pi 에서 단축키를 누르면 이 신호가 온다.
process.on("SIGUSR2", () => back());

out.write("\x1b[?1049h\x1b[2J\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b]2;Desk\x07");
process.stdin.setRawMode(true).setEncoding("utf8");
const keys = new KeyReader();
process.stdin.on("data", (d) => {
  clearTimeout(esc);
  for (const k of keys.feed(d)) panel.key(k);
  if (keys.pending) esc = setTimeout(() => keys.flush().forEach((k) => panel.key(k)), 40);
});
out.on("resize", () => { panel.width = out.columns; panel.height = out.rows; prev = []; out.write("\x1b[2J"); draw(); });
// 배경색은 처음 한 번만 묻는다. 답이 없으면 배경 없이 띠와 글자색으로 고른 작업을 보인다.
out.write("\x1b]11;?\x07");
refresh();
setInterval(() => { if (panel.animating()) draw(); }, 100);
setInterval(() => {
  if (!alive(Number(o.owner))) return quit();
  // 보이던 pi 가 꺼졌거나 다른 창으로 갔으면 목록이 제자리로 온다.
  if (stage.showing && attempt(() => stage.lost())) back(false);
  refresh();
}, 1000);
