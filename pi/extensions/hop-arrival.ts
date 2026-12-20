/**
 * hop-arrival: pi-hop 으로 다른 기기에서 넘어온 세션에 안내를 한 번 넣는다.
 * pi-hop 의 /hop resume 은 SessionManager.forkFrom 으로 세션을 만든다. 새 세션 머리의 parentSession 이
 * ~/.pi/agent/sessions/pi-hop/inbox/<파일> 이면 넘어온 세션이다. 원본은 inbox/imported/ 로 옮겨지므로 거기서 이전 작업 폴더를 읽는다.
 * 안내가 없으면 에이전트는 기기가 바뀐 줄 모르고 이전 기기의 절대 경로부터 연다.
 */
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const TYPE = "hop-arrival";
const INBOX = `${sep}pi-hop${sep}inbox${sep}`;

function readCwd(file: string): string | undefined {
  try {
    const header = JSON.parse(readFileSync(file, "utf8").split("\n", 1)[0]);
    return typeof header.cwd === "string" ? header.cwd : undefined;
  } catch {
    return undefined;
  }
}

function sourceCwd(parent: string): string | undefined {
  const archived = join(dirname(parent), "imported", basename(parent));
  for (const file of [parent, archived]) if (existsSync(file)) return readCwd(file);
  return undefined;
}

/** 두 폴더의 같은 꼬리를 떼어 바꿀 앞부분을 구한다. /Users/a/x 와 /Users/b/x 는 /Users/a → /Users/b 다. */
export function prefixSwap(from: string, to: string): [string, string] | undefined {
  const a = from.split(sep);
  const b = to.split(sep);
  while (a.length > 1 && b.length > 1 && a[a.length - 1] === b[b.length - 1]) {
    a.pop();
    b.pop();
  }
  const oldRoot = a.join(sep);
  const newRoot = b.join(sep);
  return oldRoot && newRoot && oldRoot !== newRoot ? [oldRoot, newRoot] : undefined;
}

function arrive(pi: ExtensionAPI, ctx: ExtensionContext) {
  const parent = ctx.sessionManager.getHeader()?.parentSession;
  if (!parent || !parent.includes(INBOX)) return;
  if (ctx.sessionManager.getEntries().some((e: any) => e.type === "custom_message" && e.customType === TYPE)) return;

  const cwd = ctx.sessionManager.getCwd();
  const from = sourceCwd(parent);
  const swap = from ? prefixSwap(from, cwd) : undefined;
  const lines = [
    "이 세션은 pi-hop으로 다른 기기에서 옮겨 왔다.",
    `이전 작업 폴더: ${from ?? "확인 못 함"}`,
    `현재 기기: ${hostname()}, 작업 폴더: ${cwd}`,
    "앞선 도구 호출과 결과는 이전 기기에서 실행됐다.",
    swap
      ? `${swap[0]} 아래 경로는 이 기기에 없다. ${swap[1]}로 바꿔 써라.`
      : "앞선 대화의 절대 경로는 이 기기에 없을 수 있다. 현재 작업 폴더 기준으로 다시 찾아라.",
    "이전 기기의 실행 중인 프로세스, 포트, 미커밋 변경은 여기에 없다.",
  ];
  pi.sendMessage({ customType: TYPE, content: lines.join("\n"), display: true, details: { from, to: cwd, host: hostname() } });
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => arrive(pi, ctx));
}
