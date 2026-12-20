/**
 * mermaid-view: ```mermaid 블록을 답을 읽는 자리에서 그림으로 보이게 한다.
 *
 * pi 는 블록을 그 자리에서 글자 그림으로 바꾼다. 다만 화면보다 넓으면 코드를 그대로 둔다.
 * 1. 그렇게 남은 가로 흐름도를 세로로 그려 그 자리에 넣는다. 화면에 보이는 글만 바뀌고 원문은 그대로다.
 * 2. 가로로도 세로로도 들어가지 않는 블록만 PNG 로 구워 답 아래에 띄운다.
 *
 * PNG 는 `linked-images` 확장이 그린다. 클릭해서 크게 여는 동작도 그 확장 것이다. 도구를 부르지 않고 끝난 턴의 답만 본다.
 * 글자 그림은 pi 와 같은 `lovely-mermaid` 로 그린다. 그 패키지가 없으면 PNG 만 띄운다.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Drawing, fitsText, mermaidBlocks, renderFile, tallMarkdown } from "./render.ts";

const LINKED_IMAGES = "linked-images";

type Lovely = typeof import("lovely-mermaid");
type Ui = { theme?: { getFgAnsi(color: string): string } };

function replyText(message: unknown): string {
  const content = (message as { role?: string; content?: unknown })?.content;
  if ((message as { role?: string })?.role !== "assistant" || !Array.isArray(content)) return "";
  return content.filter((c) => c?.type === "text").map((c) => c.text as string).join("\n");
}

// pi 내장 그림과 같은 색으로 그린다. 링크는 붙이지 않는다.
function drawer(lovely: Lovely, ui: () => Ui | null) {
  return (code: string): Drawing | null => {
    const art = lovely.render(code);
    if (!art || art.warnings.length) return null;
    const theme = ui()?.theme;
    if (!theme) return { width: art.width, lines: art.plain };
    const fg = (color: string) => theme.getFgAnsi(color).slice(2, -1);
    const styled = art.styled.map((row) => row.map(({ href: _href, ...span }) => span));
    const colors = { border: fg("borderMuted"), text: fg("text"), edge: fg("accent"), edgeLabel: fg("text"), title: `1;${fg("accent")}` };
    return { width: art.width, lines: lovely.toAnsi({ ...art, styled }, colors) };
  };
}

export default async function (pi: ExtensionAPI) {
  const lovely: Lovely | null = await import("lovely-mermaid").catch(() => null);
  let ui: Ui | null = null;
  const draw = lovely ? drawer(lovely, () => ui) : () => null;

  pi.on("session_start", async (_event, ctx) => {
    ui = ctx.ui as Ui;
  });

  if (lovely) {
    pi.registerMarkdownTransformer(
      (markdown, { isStreaming, availableWidth }) => (isStreaming ? markdown : tallMarkdown(markdown, availableWidth, draw)),
      { messageTypes: ["user", "assistant", "summary"] },
    );
  }

  pi.on("turn_end", async (event, ctx) => {
    if (ctx.mode !== "tui" || event.outcome !== "completed" || event.toolResults.length > 0) return;
    // 답 글은 화면 폭보다 조금 좁게 그려진다. 넉넉히 빼서, 글자 그림이 못 들어간 블록에 PNG 가 빠지지 않게 한다.
    const width = (process.stdout.columns || 80) - 4;
    const blocks = mermaidBlocks(replyText(event.message)).filter((code) => !fitsText(code, width, draw));
    if (!blocks.length) return;
    const dir = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "mermaid-view");
    const paths: string[] = [];
    for (const code of blocks) {
      const path = await renderFile(code, dir);
      if (path) paths.push(path);
    }
    if (!paths.length) return;
    return { entries: [...event.entries, { type: "custom", customType: LINKED_IMAGES, data: { paths } }] };
  });
}
