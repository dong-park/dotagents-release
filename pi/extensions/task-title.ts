/**
 * task-title: 터미널 탭 제목에 리포/브랜치와 마지막으로 보낸 요청을 띄운다. 일하는 동안 ▶, 끝나면 ✓ 를 앞에 붙인다.
 * pi 는 세션을 열거나 이름을 바꿀 때 제목을 'π - <폴더>' 로 되돌린다. 다음 요청부터 다시 띄운다.
 */
import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const MAX = 40;
const IMAGE_PATH = /(?:file:\/\/|~\/|\/)\S+?\.(?:png|jpe?g|gif|webp|heic|tiff?|bmp)(?![\w.])/gi;

/** 요청 글을 탭에 들어갈 한 줄로 줄인다. 이미지 경로는 빼고, 글이 없으면 '이미지' 로 둔다. */
export function summarize(text: string, max = MAX): string {
  const withoutImages = text.replace(IMAGE_PATH, " ").replace(/\[Image #\d+\]/g, " ");
  const line = withoutImages.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  if (!line) return withoutImages !== text ? "이미지" : "";
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : line;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000 }).trim();
}

/** 'repo/branch'. 워크트리면 원래 리포 이름을 쓴다. git 이 아니면 폴더 이름이다. */
export function placeOf(cwd: string): string {
  try {
    const common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
    const repo = basename(common) === ".git" ? basename(dirname(common)) : basename(common);
    const branch = git(cwd, "branch", "--show-current") || git(cwd, "rev-parse", "--short", "HEAD");
    return `${repo}/${branch}`;
  } catch {
    return basename(cwd);
  }
}

/** 차례가 끝나도 백그라운드 작업이 남으면 아직 일하는 중이다. */
export function markFor(agentActive: boolean, bgRunning: number): string {
  return agentActive || bgRunning > 0 ? "▶" : "✓";
}

export function titleFor(mark: string, summary: string, place: string): string {
  return `${mark} ${place} · ${summary}`;
}

export default function (pi: ExtensionAPI) {
  let summary = "";
  let agentActive = false;
  let bgRunning = 0;
  let last: ExtensionContext | undefined;

  function paint(ctx: ExtensionContext) {
    last = ctx;
    if (!summary || !ctx.hasUI) return;
    ctx.ui.setTitle(titleFor(markFor(agentActive, bgRunning), summary, placeOf(ctx.cwd)));
  }

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return;
    const next = summarize(event.text);
    if (next) summary = next;
    agentActive = true;
    paint(ctx);
  });

  pi.on("agent_start", async (_event, ctx) => {
    agentActive = true;
    paint(ctx);
  });
  pi.on("agent_settled", async (_event, ctx) => {
    agentActive = false;
    paint(ctx);
  });
  pi.events.on("pi-background:running", (count) => {
    bgRunning = typeof count === "number" ? count : 0;
    if (!last) return;
    try {
      paint(last);
    } catch {
      // 세션이 바뀐 뒤의 옛 ctx 는 읽으면 던진다
    }
  });
  pi.on("session_start", async () => {
    summary = "";
    last = undefined;
  });
}
