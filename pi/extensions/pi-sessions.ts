// 봇(tools/bot)이 이 pi 프로세스의 대화 기록 파일을 찾게 한다. Rex 블록 안팎 어디서나 돈다.
// dotagents pi/extensions/ 에서 ~/.pi/agent/extensions/ 로 링크된다 (install.sh 구성 요소 pi-config).
//
// ~/.pi/agent/pi-sessions/<pid>.json 에 지금 쓰는 기록 파일 경로를 적는다. Claude Code의
// ~/.claude/sessions/<pid>.json 과 같은 역할이다. /new, /resume, --continue 로 파일이 바뀌어도 따라간다.
// 프로세스가 끝나면 지운다. 읽는 쪽은 tools/bot/bot.mjs 의 live() 다.
// @ts-nocheck

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = path.join(os.homedir(), ".pi", "agent", "pi-sessions");
const file = path.join(dir, `${process.pid}.json`);
let written = "";
// 이 프로세스의 세션 관리자. 같은 프로세스 안의 하위 작업이 가진 다른 관리자는 무시한다.
let owner = null;

function record(ctx, start) {
  try {
    const manager = ctx?.sessionManager;
    if (!manager) return;
    if (start && !owner) owner = manager;
    if (owner && manager !== owner) return;
    const sessionFile = typeof manager.getSessionFile === "function" ? manager.getSessionFile() : undefined;
    if (!sessionFile || sessionFile === written) return;
    fs.mkdirSync(dir, { recursive: true });
    const id = typeof manager.getSessionId === "function" ? manager.getSessionId() : undefined;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, file: sessionFile, id, cwd: process.cwd(), at: Date.now() }));
    fs.renameSync(tmp, file);
    written = sessionFile;
  } catch {}
}

// 이 프로세스의 대화가 끝날 때만 지운다. /new·/resume 뒤의 session_start 가 새 관리자를 주인으로 다시 적는다.
// 모듈이 캐시되면 owner 가 남아 새 대화를 남의 것으로 보고 기록하지 않았다.
function forget(ctx) {
  const manager = ctx?.sessionManager;
  if (owner && manager && manager !== owner) return;
  owner = null;
  written = "";
  try { fs.unlinkSync(file); } catch {}
}

export default function (pi) {
  pi.on("session_start", (_event, ctx) => record(ctx, true));
  pi.on("session_tree", (_event, ctx) => record(ctx, false));
  pi.on("agent_start", (_event, ctx) => record(ctx, false));
  // reload·resume 뒤에는 session_start 가 다시 적는다.
  pi.on("session_shutdown", (_event, ctx) => forget(ctx));
  // 확장을 다시 불러와도 종료 처리는 한 번만 건다.
  const key = Symbol.for("dotagents.pi-sessions.exit");
  if (!globalThis[key]) {
    globalThis[key] = true;
    process.once("exit", () => { try { fs.unlinkSync(file); } catch {} });
  }
}
