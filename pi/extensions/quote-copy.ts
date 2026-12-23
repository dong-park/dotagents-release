/**
 * quote-copy: 답 속 인용 블록(> 글)을 클릭하면 인용 글만 클립보드에 넣는다. 「> 」 기호는 뺀다.
 * 클릭은 전체화면 모드에서만 들어온다. 끌어서 고르기, 두 번 클릭, 링크 클릭은 pi 기본 동작 그대로다.
 * pi 에 인용 블록 클릭 API 가 없어 pi-tui Markdown 의 내부 필드(cachedTokens, renderBlock)를 쓴다. pi 를 올린 뒤 클릭이 안 되면 여기를 본다.
 */
import { AssistantMessageComponent, copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, type TuiMouseEvent } from "@earendil-works/pi-tui";

type Token = { type: string; raw: string; text?: string };
type Block = { width: number; lines: string[]; highlightedCode: Map<string, string[]> };
type Answer = { contentContainer?: { children: unknown[] } };
type Internals = {
  paddingX: number;
  paddingY: number;
  defaultTextStyle?: unknown;
  cachedWidth?: number;
  cachedLines?: string[];
  cachedTokens?: WeakRef<{ tokens: Token[] }>;
  clearRenderCache(): void;
  renderBlock(block: Block, token: Token, next: string | undefined, width: number, contentWidth: number): void;
};

/** 그린 줄 row(0부터)에 있는 인용 블록의 글. 인용 블록이 아니면 undefined. */
export function quoteAt(md: Internals, row: number): string | undefined {
  const width = md.cachedWidth;
  if (width === undefined) return undefined;
  let tokens = md.cachedTokens?.deref()?.tokens;
  if (!tokens) {
    md.clearRenderCache();
    // 답의 render 는 cc-transcript 가 폭을 줄여 감싼다. 원래 메서드를 부른다.
    Markdown.prototype.render.call(md as unknown as Markdown, width);
    tokens = md.cachedTokens?.deref()?.tokens;
  }
  if (!tokens) return undefined;
  const contentWidth = Math.max(1, width - md.paddingX * 2);
  let top = md.paddingY;
  for (let i = 0; i < tokens.length && top <= row; i++) {
    const block: Block = { width: -1, lines: [], highlightedCode: new Map() };
    const next = tokens[i + 1]?.type;
    md.renderBlock(block, tokens[i], next, width, contentWidth);
    const gap = next && next !== "space" ? 1 : 0;
    if (tokens[i].type === "blockquote" && row < top + block.lines.length - gap) return tokens[i].text?.trim() || undefined;
    top += block.lines.length;
  }
  return undefined;
}

export default function (pi: ExtensionAPI) {
  let flash = (_message: string) => {};

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget("quote-copy", (tui) => {
      flash = (message) => (tui as unknown as { flash?: (m: string) => void }).flash?.(message);
      return { render: () => [], invalidate() {} };
    });
  });

  // 클릭이 들어온 답. Markdown 은 자기가 답의 몇 번째 글인지 모른다.
  let answer: Answer | undefined;
  (AssistantMessageComponent.prototype as unknown as { handleMouse: unknown }).handleMouse = function (this: Answer, event: TuiMouseEvent) {
    answer = this;
    try {
      return Container.prototype.handleMouse.call(this as unknown as Container, event);
    } finally {
      answer = undefined;
    }
  };

  (Markdown.prototype as unknown as { handleMouse: unknown }).handleMouse = function (this: Internals, event: TuiMouseEvent) {
    if (event.type !== "click" || event.button !== "left" || (event.clickCount ?? 1) > 1) return undefined;
    // 답에만 건다. 생각 글은 기본 글 스타일이 있다.
    if (!answer || this.defaultTextStyle) return undefined;
    // pi-fold 는 마지막 답의 첫 글 위와 끝 글 아래에 빈 줄을 하나씩 더한다. 위에 더한 줄만 뺀다.
    const added = event.height - (this.cachedLines?.length ?? event.height);
    const first = answer.contentContainer?.children.find((child) => child instanceof Markdown) === (this as unknown);
    const quote = quoteAt(this, event.y - (added > 0 && first ? 1 : 0));
    if (!quote) return undefined;
    copyToClipboard(quote).then(
      () => flash("인용 복사됨"),
      () => flash("인용 복사 실패"),
    );
    return { handled: true };
  };
}
