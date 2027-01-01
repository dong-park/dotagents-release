/**
 * doze: 오래 쉰 메인 대화의 pi 를 끄고 그 칸에 안내 두 줄만 남긴다. Enter 를 누르면 같은 대화가 그 자리에서 이어진다.
 * 기다리는 시간은 settings.json 의 "doze": { "minutes": 120 } 이다. 0 이면 재우지 않는다.
 *
 * 재우는 법: pi 에 SIGTERM 을 보내 정상 종료를 모두 시키고, 마지막 순간에 같은 프로세스를 작은 셸로 바꾼다(process.execve).
 *   pid 가 그대로라 Rex 가 직접 띄운 칸도 닫히지 않고, zsh 도 명령이 아직 도는 것으로 본다. 깨울 때도 같은 pid 가 다시 pi 가 된다.
 *   ctx.shutdown() 은 쓰지 않는다. 사용자가 끝낸 것으로 보고 Rex 가 가진 「다시 켤 때 이을 명령」을 지운다.
 * 답이나 오류를 아직 읽지 않은 칸은 재우지 않는다. 읽음은 Rex 에 없고 rexboard 에만 있다. 보드에서 그 칸으로 가거나 m 을 누르면 읽음이 된다.
 * 사람이 Rex 칸에서 연 메인 대화만 재운다. 확실하지 않으면 재우지 않는다.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { summarize } from "./task-title.ts";

const MINUTES = 120;
const SHELL = "/bin/sh";

// 인자: 안내에 쓸 이름, node, pi, pi 인자…
// node 가 터미널을 기다리지 않는 모드로 바꿔 놓아 그대로는 read 가 바로 실패한다. 그래서 기다리는 동안은 /dev/tty 를 새로 연다.
// /dev/ttys012 같은 이름으로 열지 않는다. 정리하는 사이에 칸이 닫혔으면 맥에서는 여는 데서 멈춰 프로세스가 남는다.
// 폭이 좁으면 줄을 바꾸지 않고 자른다. 잠든 동안 친 글은 깨울 때 버린다. 남겨 두면 pi 입력칸에 들어간다.
export const SCRIPT = String.raw`
saved=$(stty -g 2>/dev/null) || exit 0
bye() { stty "$saved"; printf '\033]7501;state=clear\033\\\n'; exit 0; }
trap bye INT TERM HUP
name=$1 node=$2 pi=$3
shift 3
note='Enter를 누르면 이어집니다'
while :; do
  {
    stty -echo
    printf '\033[H\033[2J\033[?7l💤 쉬는 중 · %s\r\n   %s\r\n\033[?7h\033]0;💤 %s\007\033]7501;state=idle:app=pi\033\\' "$name" "$note" "$name"
    read -r _ || bye
    stty -icanon min 0 time 1
    cat >/dev/null
    stty "$saved"
  } </dev/tty >/dev/tty 2>&1 || exit 0
  [ -x "$node" ] && [ -f "$pi" ] && exec "$node" "$pi" "$@"
  note='pi를 찾지 못했습니다. 설치를 확인한 뒤 Enter를 누르세요'
done
`;

/** 깨울 때 쓸 pi 인자. 대화를 고르는 옵션은 대화 파일로 바꾸고, 확장 옵션은 그대로 둔다. 다른 것이 하나라도 있으면 null 이다. */
export function wakeArgs(argv: string[], file: string): string[] | null {
  const kept: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (["-c", "--continue", "-r", "--resume"].includes(argv[i])) continue;
    if (["-ne", "--no-extensions"].includes(argv[i])) kept.push(argv[i]);
    else if (["--session", "--session-id"].includes(argv[i]) && argv[i + 1]) i++;
    else if (["-e", "--extension"].includes(argv[i]) && argv[i + 1]) kept.push(argv[i], argv[++i]);
    else return null;
  }
  return ["--session", file, ...kept];
}

/** 사람이 Rex 칸에서 연 pi 인가. 다른 도구가 띄운 pi 는 환경 변수, 역할, term 의 실행 기록 가운데 하나를 남긴다. */
export function openedByHand(env = process.env, home = os.homedir()): boolean {
  if (!env.REX_BLOCK || ["SIDE_CARD", "BOT_ID", "AGENT_MODEL_ROLE", "PI_SESSION_ID"].some((k) => env[k])) return false;
  // model-fallback 은 역할을 읽고 환경 변수에서 지운다.
  if ((globalThis as any)[Symbol.for("pi/model-fallback:role")]?.role) return false;
  const record = path.join(home, ".local/state/dotagents/term", `${env.REX_BLOCK.replace(/^block:/, "")}.json`);
  // term send 만 받은 칸에도 기록이 있다. started_ms 는 term run 으로 띄운 칸에만 있다.
  try { return !JSON.parse(fs.readFileSync(record, "utf8")).started_ms; } catch { return !fs.existsSync(record); }
}

export function minutesOf(settings: any): number {
  const minutes = settings?.doze?.minutes;
  return typeof minutes === "number" && Number.isFinite(minutes) ? minutes : MINUTES;
}

const executable = (file: string) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } };
const atEmptyEditor = (tui: any) => tui?.getFocusedComponent?.()?.getText?.() === "";
const count = (key: string) => (globalThis as any)[Symbol.for(key)]?.();

// 30초마다 본다. 명령을 띄우지 않고 rexboard 가 바뀔 때마다 적는 파일을 읽는다. 파일이나 칸이 없으면 읽지 않은 것으로 본다.
export function seenInFile(env = process.env, home = os.homedir()): boolean {
  const file = path.join(env.XDG_STATE_HOME || path.join(home, ".local/state"), "rexboard/state.json");
  try { return JSON.parse(fs.readFileSync(file, "utf8")).panes[`local/${env.REX_BLOCK}`].seen === true; } catch { return false; }
}
// 재우기 직전에 한 번만 묻는다. rexboard 가 꺼져 있었으면 파일이 낡았다. 이 명령은 rexboard 를 켜서 지금 상태를 답한다.
function seenOnBoard(): boolean {
  const rows = JSON.parse(execFileSync("rexboard", ["ls", "--json", "--host", "local"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }));
  const row = rows.find((r: any) => r.block_id === process.env.REX_BLOCK);
  return row?.seen === true && !row.stale;
}

export default function (pi: ExtensionAPI) {
  let timer: NodeJS.Timeout | undefined;
  let touched = Date.now();
  let bang: number | null = null;
  const touch = () => { touched = Date.now(); };
  const entries = (ctx: ExtensionContext) => ctx.sessionManager.getEntries() as any[];
  const bangs = (ctx: ExtensionContext) => entries(ctx).filter((e) => e.type === "message" && e.message.role === "bashExecution").length;

  const resting = (ctx: ExtensionContext, tui: any) =>
    ctx.isIdle() && !ctx.hasPendingMessages()
    // 창이 떠 있으면 초점이 입력칸에 없다. 바깥 편집기를 열었거나 pi 를 멈춰 두었으면 raw 모드가 아니다.
    && atEmptyEditor(tui) && process.stdin.isRaw
    // 세지 못하면 undefined 라 재우지 않는다.
    && count("pi-background.running") === 0 && count("pi-background.services") === 0
    // ! 로 직접 돌린 명령은 끝나야 대화에 적힌다.
    && (bang === null || bangs(ctx) > bang)
    && count("work-side.unsettled") === false
    // 읽은 때부터 다시 센다.
    && seenInFile();

  const sleep = (ctx: ExtensionContext) => {
    const file = ctx.sessionManager.getSessionFile();
    const args = file && fs.existsSync(file) ? wakeArgs(process.argv.slice(2), file) : null;
    // fnm 이 셸마다 만드는 링크는 사라질 수 있다. 실제 파일을 적는다.
    const node = process.execPath, cli = fs.realpathSync(process.argv[1]);
    if (!args || typeof process.execve !== "function" || !executable(SHELL) || !executable(node)) return touch();
    const asked = entries(ctx).findLast((e) => e.type === "message" && e.message.role === "user")?.message.content;
    const text = typeof asked === "string" ? asked : (asked ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
    const name = [path.basename(ctx.cwd), pi.getSessionName() || summarize(text)].filter(Boolean).join(" · ").replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
    clearInterval(timer);
    // 다른 확장의 종료 처리가 모두 끝난 뒤에 돌게 지금 건다.
    process.once("exit", () => process.execve!(SHELL, ["sh", "-c", SCRIPT, "sh", name, node, cli, ...args], process.env));
    process.kill(process.pid, "SIGTERM");
  };

  pi.on("user_bash", (_event, ctx) => { bang = bangs(ctx); });
  pi.on("session_start", (_event, ctx) => {
    clearInterval(timer);
    touch();
    bang = null;
    if (ctx.mode !== "tui" || !openedByHand()) return;
    let tui: any;
    // 줄을 그리지 않는 위젯이다. 초점이 어디 있는지 물을 tui 를 얻으려고 둔다.
    ctx.ui.setWidget("doze", (t: any) => { tui = t; return { render: () => [], invalidate() {} }; });
    // 키, 스크롤, 마우스가 모두 여기로 온다. onTerminalInput 은 앞선 확장이 삼킨 키를 받지 못한다.
    process.stdin.off("data", touch).on("data", touch);
    const tick = () => {
      const limit = minutesOf(pi.getSettings()) * 60_000;
      if (limit <= 0 || !resting(ctx, tui)) return touch();
      if (Date.now() - touched < limit) return;
      if (seenOnBoard()) sleep(ctx); else touch();
    };
    const minutes = minutesOf(pi.getSettings());
    timer = setInterval(() => { try { tick(); } catch { touch(); } }, minutes > 0 ? Math.min(30_000, minutes * 15_000) : 30_000);
    timer.unref();
  });
  pi.on("session_shutdown", () => { clearInterval(timer); process.stdin.off("data", touch); });
}
