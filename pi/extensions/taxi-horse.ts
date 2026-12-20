/**
 * taxi-horse: pi 가 일하거나 백그라운드 작업이 도는 동안 입력창 오른쪽 위에 택시 미터기 말이 달린다.
 * 토큰이 많이 나올수록 빨리 달린다.
 * pi 의 Working 줄은 숨긴다. 말은 overlay 라 줄을 차지하지 않는다.
 * 말 그림은 https://github.com/felix980131/taxi-horse 에서 가져왔다. Muybridge 1887 사진에서 딴 braille 15장이다.
 * 그림 저작권: Copyright (c) 2026 felix980131, MIT License.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const FRAMES: readonly (readonly string[])[] = [
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣤⣶⣦⡀⠀", "⠀⠰⠶⠲⣾⣿⣿⣿⣿⣿⣿⡿⠋⠉⠛⠀", "⠀⠀⠀⠀⠸⣿⣏⠉⢛⡿⢟⠁⠀⠀⠀⠀", "⠀⠀⠀⠀⠀⠀⠙⠓⠚⠓⠈⠀⠀⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⣀⣀⠀⠀⠀⣠⣤⣶⣦⡀⠀", "⠀⠲⠖⠲⣾⣿⣿⣿⣿⣿⣿⡿⠋⠉⠛⠀", "⠀⠀⠀⠀⠀⢿⣿⡉⠛⡿⠿⣅⠀⠀⠀⠀", "⠀⠀⠀⠀⠀⠀⠈⠙⠓⠃⠒⠁⠀⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣤⣶⣦⡀⠀", "⠀⢲⠶⠶⣾⣿⣿⣿⣿⣿⣿⣿⠋⠉⠛⠀", "⠀⠀⠀⠀⠈⢹⣿⣉⡛⢿⠿⠧⡄⠀⠀⠀", "⠀⠀⠀⠀⠀⠀⠈⠛⠏⠙⠁⠘⠀⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣤⣤⣦⡀⠀", "⠀⠰⠶⠶⣶⣿⣿⣿⣿⣿⣿⣿⠋⠙⠳⠀", "⠀⠀⠀⠀⠈⠻⣿⡛⠛⢻⣿⠧⢄⠀⠀⠀", "⠀⠀⠀⠀⠀⠀⠫⡉⠉⠉⠉⠀⠘⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣤⡀⠀", "⠀⠰⠶⠶⣶⣿⣿⣿⣿⣿⣿⣿⠟⠛⠿⠀", "⠀⠀⠀⠀⠘⣿⢿⡛⠛⠻⠿⢿⣤⡀⠀⠀", "⠀⠀⠀⠀⠘⡇⠈⠙⠲⠀⠀⠁⠀⠙⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣀⣤⣤⣄⠀", "⠀⠰⠶⠶⣶⣾⣿⣿⣿⣿⣿⣿⠟⠛⠻⠆", "⠀⠀⠀⢀⣿⠿⣿⠙⠛⠛⠻⠿⣦⡀⠀⠀", "⠀⠀⠀⢸⠁⠀⠙⢤⡀⠀⠀⠐⠁⠙⠢⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣀⣤⣤⣄⠀", "⠀⠰⠶⠶⣶⣾⣶⣶⣿⣻⣿⣿⠟⠛⢿⡆", "⠀⠀⠀⣸⡿⣿⠏⠛⠛⠛⠻⠿⣶⠀⠀⠀", "⠀⠀⡞⠁⠘⢏⠀⠀⠀⠀⠀⠀⠘⠢⡀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣀⣤⣤⣄⠀", "⠀⠰⠶⢶⣶⣶⣶⣶⣾⣻⣿⣿⠟⠙⢿⡄", "⠀⠀⢀⣼⣿⠿⠉⠛⠛⠛⠛⢿⠲⠄⠀⠀", "⠀⠐⠋⢸⠁⠀⠀⠀⠀⠀⠀⠈⢂⠘⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣤⣄⠀", "⠀⠰⠖⢲⣶⣶⣶⣶⣶⣻⣿⣿⡟⠛⢿⠄", "⠀⠀⣠⣼⠿⠛⠉⠛⠛⠛⢿⠻⠦⣄⠀⠀", "⠈⠉⡟⠀⠀⠀⠀⠀⠀⠀⢘⠀⠀⠀⠁⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣤⣄⠀", "⠀⠺⠖⢻⣾⣿⣶⣶⣶⣻⣿⣿⠟⠛⢿⡄", "⠀⣀⣤⡾⠟⠉⠉⠛⠛⣻⠟⠿⣄⠀⠀⠀", "⠉⠘⠁⠀⠀⠀⠀⠀⢀⡇⠀⠀⠀⠑⠦⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣤⣄⠀", "⠀⠺⠖⢿⣿⣿⣿⣿⣷⣻⣿⣿⠟⠛⠿⠄", "⠀⢀⣴⠾⠟⠋⠉⠙⢻⡿⠛⢿⡀⠀⠀⠀", "⠈⠉⠀⠀⠀⠀⠀⡠⠃⠀⠀⠀⠑⠄⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣤⡄⠀", "⠀⠰⠶⠶⣾⣿⣿⣿⣿⣻⣿⣿⠟⠙⠻⠄", "⠀⢀⡴⡶⠿⠛⠉⠙⢛⡿⢿⡏⠀⠀⠀⠀", "⠀⠁⠐⠁⠀⠀⠤⠔⠋⠀⠈⣇⠀⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣤⣤⣤⡀⠀", "⠀⠰⠶⠶⣿⣿⣿⣿⣷⣻⣿⣿⠟⠙⠷⠀", "⠀⠀⡰⢲⠛⠛⠉⠙⢛⣿⠟⠁⠀⠀⠀⠀", "⠀⠈⠀⠀⠁⠀⠈⠒⠊⢸⠀⠀⠀⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣦⡀⠀", "⠀⢴⠴⠶⣾⣿⣿⣿⣿⣻⣿⣿⠏⠙⠛⠀", "⠀⠀⠀⡶⣿⠟⠉⠙⢛⡿⠟⠁⠀⠀⠀⠀", "⠀⠀⠐⠃⠘⠃⠀⠙⡞⠁⠀⠀⠀⠀⠀⠀"],
  ["⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⣤⣦⡀⠀", "⠀⣤⡤⠶⣾⣿⣿⣿⣿⣻⣿⡿⠋⠙⠛⠀", "⠀⠀⠀⠰⣿⡟⠋⠙⢛⣿⠟⠁⠀⠀⠀⠀", "⠀⠀⠀⠀⠘⠈⢃⠜⠛⠚⠀⠀⠀⠀⠀⠀"],
];
const WIDTH = 16;
const HEIGHT = 4;
// 미터기 초록. 테마와 상관없이 밝은 바탕·어두운 바탕 모두 이 색으로 그린다
const METER_GREEN = "\x1b[1;38;2;0;176;80m";
const RESET = "\x1b[0m";
const TICK_MS = 50;
const WINDOW_TICKS = 30;
const MIN_FPS = 8;
const MAX_FPS = 30;
const TOKENS_PER_FPS = 4;

// background 확장이 돌고 있는 작업 수를 알려 준다
const backgroundJobs = (): number => (globalThis as any)[Symbol.for("pi-background.running")]?.() ?? 0;

export default function (pi: ExtensionAPI) {
  let chars = 0;
  let close: (() => void) | undefined;

  pi.on("message_update", async (event: any) => {
    const delta = event.assistantMessageEvent?.delta;
    if (typeof delta === "string") chars += delta.length;
  });

  const show = (ctx: ExtensionContext) => {
    let frame = 0;
    let phase = 0;
    let seen = chars;
    let history: number[] = [];
    let handle: any;
    let shown = false;
    const options: any = { anchor: "top-right", width: WIDTH, margin: { right: 1 }, row: 0, nonCapturing: true };
    void ctx.ui.custom<void>((tui: any, _theme, _kb, done) => {
      const timer = setInterval(() => {
        const active = !ctx.isIdle() || backgroundJobs() > 0;
        if (active !== shown) {
          shown = active;
          handle?.setHidden(!active);
          tui.requestRender();
        }
        if (!active) {
          seen = chars;
          history = [];
          return;
        }
        history = [...history, Math.max(0, chars - seen) / 4].slice(-WINDOW_TICKS);
        seen = chars;
        const perSecond = history.reduce((a, b) => a + b, 0) / ((history.length * TICK_MS) / 1000);
        phase += (Math.min(MAX_FPS, MIN_FPS + perSecond / TOKENS_PER_FPS) * TICK_MS) / 1000;
        const steps = Math.floor(phase);
        if (steps === 0) return;
        phase -= steps;
        frame = (frame + steps) % FRAMES.length;
        tui.requestRender();
      }, TICK_MS);
      close = () => {
        clearInterval(timer);
        close = undefined;
        done();
      };
      return {
        invalidate() {},
        render(width: number) {
          // 말 바닥을 입력창 위 테두리 바로 위에 둔다. 입력창이 여러 줄로 늘어도 따라 올라간다.
          const kids: any[] = tui.children ?? [];
          const editorAt = kids.findIndex((c) => c.children?.some((x: any) => typeof x?.getText === "function"));
          if (editorAt >= 0) {
            const lines = kids.map((c) => c.render(tui.terminal.columns).length);
            const total = lines.reduce((a, b) => a + b, 0);
            const below = lines.slice(editorAt).reduce((a, b) => a + b, 0);
            // 전체 화면 모드는 입력창을 화면 맨 아래에 붙인다. 내용이 짧아도 화면 높이에서 센다.
            const fullscreen = tui[Symbol.for("@earendil-works/pi-tui/viewport")] === true && tui.layoutRoot;
            const bottom = fullscreen ? tui.terminal.rows : Math.min(total, tui.terminal.rows);
            options.row = Math.max(0, bottom - below - HEIGHT);
          }
          return (FRAMES[frame] ?? []).map((line) => METER_GREEN + line.slice(0, width) + RESET);
        },
        dispose() {
          clearInterval(timer);
        },
      };
    }, {
      overlay: true,
      overlayOptions: options,
      onHandle: (h) => {
        handle = h;
        h.setHidden(true);
      },
    });
  };

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setWorkingVisible(false);
    close?.();
    show(ctx);
  });
  pi.on("agent_start", async (_event, ctx) => {
    ctx.ui.setWorkingVisible(false);
  });
  pi.on("session_shutdown", async () => {
    close?.();
  });
}
