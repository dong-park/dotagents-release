/**
 * work-hint: pi 가 일하는 동안 입력창 위아래 테두리에 밝은 띠 하나가 돌아간다.
 * 위 테두리는 왼쪽에서 오른쪽으로, 아래 테두리는 오른쪽에서 왼쪽으로 흐른다.
 * 쉬는 동안 백그라운드 작업이 돌면 같은 띠가 느리고 흐리게 돌고, 빈 입력창에 회색 한 줄로 개수를 보인다.
 * 켜 둔 서버는 띠 없이 개수만 보인다.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const WIDTH = 80;
const FRAME_MS = 50;
const CELLS_PER_SEC = 70;
const BAND = 24;
const QUIET_CELLS_PER_SEC = 18;
const PATCHED = Symbol.for("work-hint.border");
const ANSI = /\x1b\[[0-9;]*m/g;
const backgroundJobs = (): number => (globalThis as any)[Symbol.for("pi-background.running")]?.() ?? 0;
const services = (): number => (globalThis as any)[Symbol.for("pi-background.services")]?.() ?? 0;

export default function (pi: ExtensionAPI) {
  let working = false;
  let startedAt = 0;
  let theme: any;
  let tuiRef: any;
  let frameTimer: ReturnType<typeof setInterval> | undefined;
  let close: (() => void) | undefined;

  const findEditor = (): any => {
    const kids: any[] = tuiRef?.children ?? [];
    for (const c of kids) {
      const e = c.children?.find((x: any) => typeof x?.getText === "function");
      if (e) return e;
    }
  };

  const quiet = () => !working && backgroundJobs() > 0;

  // 테두리 한 줄을 다시 칠한다. offset 은 둘레 위 이 줄의 시작 위치, reverse 는 흐르는 방향이다.
  const paint = (editor: any, line: string, offset: number, reverse: boolean): string => {
    const plain = line.replace(ANSI, "");
    const soft = quiet();
    if ((!working && !soft) || !theme) return line;
    const chars = [...plain];
    const width = chars.length;
    const perimeter = width * 2;
    const speed = soft ? QUIET_CELLS_PER_SEC : CELLS_PER_SEC;
    const head = Math.floor(((Date.now() - (soft ? 0 : startedAt)) / 1000) * speed) % perimeter;
    return chars
      .map((ch, i) => {
        if (ch !== "─") return editor.borderColor(ch);
        const pos = offset + (reverse ? width - 1 - i : i);
        const d = (head - pos + perimeter) % perimeter;
        if (soft) return d < BAND / 2 ? theme.fg("muted", ch) : editor.borderColor(ch);
        if (d < 3) return theme.bold(theme.fg("accent", ch));
        if (d < BAND) return theme.fg("borderAccent", ch);
        return editor.borderColor(ch);
      })
      .join("");
  };

  const patch = (editor: any) => {
    if (!editor || editor[PATCHED]) return;
    editor[PATCHED] = true;
    const top = editor.renderTopBorder.bind(editor);
    const bottom = editor.renderBottomBorder.bind(editor);
    editor.renderTopBorder = (width: number, hidden: number) => paint(editor, top(width, hidden), 0, false);
    editor.renderBottomBorder = (width: number, hidden: number) => paint(editor, bottom(width, hidden), width, true);
  };

  const stopFrames = () => {
    if (frameTimer) clearInterval(frameTimer);
    frameTimer = undefined;
  };

  // 일하는 동안이나 백그라운드 작업이 도는 동안만 프레임을 그린다.
  const startFrames = () => {
    if (frameTimer) return;
    frameTimer = setInterval(() => {
      if (!working && !quiet()) {
        stopFrames();
        tuiRef?.requestRender();
        return;
      }
      patch(findEditor());
      tuiRef?.requestRender();
    }, FRAME_MS);
  };

  pi.on("agent_start", async () => {
    working = true;
    startedAt = Date.now();
    patch(findEditor());
    startFrames();
  });
  pi.on("agent_end", async () => {
    working = false;
    tuiRef?.requestRender();
  });

  const show = (ctx: ExtensionContext) => {
    const hint = () => {
      const jobs = backgroundJobs();
      const servers = services();
      if (!ctx.isIdle() || ctx.ui.getEditorText() !== "") return "";
      return [jobs > 0 ? `백그라운드 작업 ${jobs}개 도는 중` : "", servers > 0 ? `서버 ${servers}개 켜 둠` : ""].filter(Boolean).join(" · ");
    };
    // pi-fold 는 겹침 창이 보이는 동안 화면의 kitty 그림을 모두 지운다. 보일 글이 없으면 겹침 창을 숨긴다.
    const options: any = { width: WIDTH, row: 0, col: 0, nonCapturing: true, visible: () => hint() !== "" };
    void ctx.ui.custom<void>((tui: any, th, _kb, done) => {
      tuiRef = tui;
      theme = th;
      const timer = setInterval(() => {
        if (quiet()) startFrames();
        tui.requestRender();
      }, 1000);
      close = () => {
        clearInterval(timer);
        stopFrames();
        close = undefined;
        tuiRef = undefined;
        done();
      };
      return {
        invalidate() {},
        render(width: number) {
          const text = hint();
          if (!text) return [];
          // 입력창 첫 글자 줄에 겹친다. 전체 화면 모드는 입력창을 화면 맨 아래에 붙인다.
          const kids: any[] = tui.children ?? [];
          const editorAt = kids.findIndex((c) => c.children?.some((x: any) => typeof x?.getText === "function"));
          if (editorAt < 0) return [];
          const editor = kids[editorAt].children.find((x: any) => typeof x?.getText === "function");
          const lines = kids.map((c) => c.render(tui.terminal.columns).length);
          const total = lines.reduce((a, b) => a + b, 0);
          const below = lines.slice(editorAt).reduce((a, b) => a + b, 0);
          const fullscreen = tui[Symbol.for("@earendil-works/pi-tui/viewport")] === true && tui.layoutRoot;
          const bottom = fullscreen ? tui.terminal.rows : Math.min(total, tui.terminal.rows);
          options.row = Math.max(0, bottom - below + 1);
          options.col = (editor.getPaddingX?.() ?? 0) + 2;
          return [th.fg("dim", text.slice(0, width))];
        },
        dispose() {
          clearInterval(timer);
        },
      };
    }, { overlay: true, overlayOptions: options });
  };

  pi.on("session_start", async (_e, ctx) => {
    if (!ctx.hasUI) return;
    close?.();
    show(ctx);
  });
  pi.on("session_shutdown", async () => {
    close?.();
  });
}
