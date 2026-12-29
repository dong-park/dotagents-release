/**
 * rich-answer: 답을 ChatGPT 처럼 읽히게 그린다. 화면에 보이는 글만 바꾸고 원문과 모델 문맥은 그대로다.
 * 제목 막대와 빈 줄, ```compare 비교 카드를 그린다. 그리는 규칙은 render.ts 에 있다.
 * 모델이 비교 카드를 쓰도록 시스템 프롬프트에 compare 쓰는 법을 한 절 넣는다.
 * 답에만 건다. 사용자 메시지에 걸면 compact-paste 의 바꾸기와 부딪힌다.
 * 마지막 답 아래에 「⧉ 복사」「↻ 다시」 버튼 줄을 단다. 클릭은 전체화면 모드에서만 들어온다. settings.json "richAnswer": { "actions": false } 로 끈다.
 * 생각 접기는 pi-fold 가 이미 그린다. 여기서는 건드리지 않는다.
 * 한 줄에 따로 쓴 그림(![](경로))과 유튜브 주소를 그 자리에 그림·카드로 그린다. 그리는 규칙은 media.ts 에 있다.
 * 영상 정보는 주소가 보이는 순간(보낸 글, 도구 결과, 답) 미리 받아 ~/.cache/pi-rich-answer 에 둔다.
 */
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { deleteKittyImage, getCellDimensions, Image, MouseRegion, Text, TuiAltScreen } from "@earendil-works/pi-tui";
import { fitSide, IMAGE_BOX, media, type Video, youtubeIds } from "./media.ts";
import { patchEviction } from "./evict.ts";
import { ACTIONS, actionsOn, type Button, type Entry, GAP, hit, isLatest, promptBefore, replyBefore } from "./actions.ts";
import { cells, type Paint, plain, richAnswer } from "./render.ts";

type Ctx = { isIdle(): boolean; sessionManager: { getBranch(): Entry[] } };

// 맥이면 pbcopy 로 넣는다. 그 밖에는 터미널에 OSC 52 로 맡긴다. Rex·SSH 너머에서도 된다.
function copy(text: string) {
  if (process.platform === "darwin" && !process.env.SSH_TTY) {
    try {
      execFileSync("pbcopy", { input: text });
      return;
    } catch {}
  }
  process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
}

const COPIED_MS = 2000;

const CACHE = join(homedir(), ".cache", "pi-rich-answer");
const run = promisify(execFile);
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

// kitty 는 PNG 만 받는다. 그림 칸(IMAGE_BOX)에 드는 PNG 사본을 만들어 쓴다. 칸에 드는 PNG 면 원본을 쓴다.
function pngCopy(path: string): string | null {
  if (!IMAGE_EXT.test(path)) return null;
  try {
    const st = statSync(path);
    const key = createHash("sha1").update(`${path}\0${st.size}\0${st.mtimeMs}\0${IMAGE_BOX.w}x${IMAGE_BOX.h}`).digest("hex").slice(0, 16);
    const out = join(CACHE, `${key}.png`);
    const asIs = join(CACHE, `${key}.orig`);
    if (existsSync(out)) return out;
    if (existsSync(asIs)) return path;
    const info = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path], { encoding: "utf8" });
    const w = Number(/pixelWidth: (\d+)/.exec(info)?.[1]);
    const h = Number(/pixelHeight: (\d+)/.exec(info)?.[1]);
    if (!w || !h) return null;
    const side = fitSide(w, h, IMAGE_BOX);
    mkdirSync(CACHE, { recursive: true });
    if (side >= Math.max(w, h) && /\.png$/i.test(path)) {
      writeFileSync(asIs, "");
      return path;
    }
    execFileSync("sips", ["-s", "format", "png", "-Z", String(side), path, "--out", out], { stdio: "ignore" });
    // 단색 그림처럼 원본 PNG 가 더 가벼우면 원본을 쓴다.
    if (/\.png$/i.test(path) && statSync(out).size >= st.size) {
      unlinkSync(out);
      writeFileSync(asIs, "");
      return path;
    }
    return out;
  } catch {
    return null;
  }
}

const imageIds = new Map<string, number>();
const imageData = new Map<string, string>();
// 그림을 새로 그리면 pi-tui 가 원본을 터미널로 다시 보낸다. 칸 수가 같으면 그린 줄을 다시 써서 창 폭이 바뀌어도 자리만 옮긴다.
const imageLines = new Map<string, string[]>();

function drawImage(path: string, cols: number, rows: number): string[] | null {
  const png = pngCopy(path);
  if (!png) return null;
  let data = imageData.get(png);
  if (!data) {
    data = readFileSync(png).toString("base64");
    imageData.set(png, data);
  }
  const cell = getCellDimensions();
  const key = `${png}\0${cols}\0${rows}\0${cell.widthPx}x${cell.heightPx}`;
  const drawn = imageLines.get(key);
  if (drawn) return [...drawn];
  const img = new Image(data, "image/png", { fallbackColor: (s) => s }, { maxWidthCells: cols, maxHeightCells: rows, imageId: imageIds.get(key) });
  const lines = [...img.render(cols + 2)];
  const id = img.getImageId();
  if (id !== undefined) imageIds.set(key, id);
  // 그림을 못 그리는 터미널이면 pi-tui 가 글 한 줄을 준다. 그때는 마크다운을 그대로 둔다.
  if (lines.length <= 1 && !lines[0]?.includes("\x1b")) return null;
  imageLines.set(key, lines);
  return [...lines];
}

const videoFile = (id: string) => join(CACHE, `yt-${id}.json`);

function readVideo(id: string): Video | null {
  try {
    return JSON.parse(readFileSync(videoFile(id), "utf8")) as Video;
  } catch {
    return null;
  }
}

const fetching = new Set<string>();

/** 영상 제목·채널은 oEmbed 로, 썸네일은 i.ytimg.com 에서 받는다. 하나라도 받으면 true. */
async function fetchVideo(id: string): Promise<boolean> {
  if (fetching.has(id) || existsSync(videoFile(id))) return false;
  fetching.add(id);
  try {
    mkdirSync(CACHE, { recursive: true });
    const v: Video = {};
    const watch = `https://www.youtube.com/watch?v=${id}`;
    const meta = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (meta?.ok) {
      const j = (await meta.json()) as { title?: string; author_name?: string };
      v.title = j.title;
      v.author = j.author_name;
    }
    const thumb = await fetch(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (thumb?.ok) {
      const jpg = join(CACHE, `yt-${id}.jpg`);
      writeFileSync(jpg, Buffer.from(await thumb.arrayBuffer()));
      const png = join(CACHE, `yt-${id}.png`);
      await run("sips", ["-s", "format", "png", jpg, "--out", png]).then(() => (v.png = png)).catch(() => {});
    }
    if (!v.title && !v.png) return false;
    const tmp = `${videoFile(id)}.tmp`;
    writeFileSync(tmp, JSON.stringify(v));
    renameSync(tmp, videoFile(id));
    return true;
  } finally {
    fetching.delete(id);
  }
}

const deps = { image: drawImage, video: readVideo, exists: (p: string) => existsSync(p) };
const drawMedia = (md: string, width: number) => media(md, width, deps);

type Theme = { getFgAnsi(color: string): string; getBgAnsi(color: string): string };

const GUIDE = [
  "그림 파일을 보여 줄 때 그림을 설명한 문단 바로 아래 한 줄에 ![짧은 설명](/절대/경로.png) 를 따로 쓴다. 화면이 그 자리에 그림을 그린다.",
  "유튜브 영상을 소개할 때는 주소만 한 줄에 따로 쓴다. 화면이 썸네일 카드로 그린다.",
  "두 가지 이상을 단계별로 비교할 때는 화살표 글 대신 compare 코드 블록을 쓴다. 화면이 두세 칸 카드로 그린다.",
  "첫 줄은 칸 제목, 다음 줄부터 단계다. 칸은 | 로 나눈다. 칸은 2~3개, 칸 글은 20자 이내다.",
  "나쁜 결말 칸은 앞에 !, 좋은 결말 칸은 앞에 + 를 붙인다.",
  "```compare",
  "결핍 중심 | 가능성 중심",
  "현재에 대한 불만 | 현재를 인정",
  "!다시 불만족 | +다음 도전",
  "```",
].join("\n");

function rgbOf(ansi: string): [number, number, number] | null {
  const m = /[34]8;2;(\d+);(\d+);(\d+)/.exec(ansi);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// 칸 바탕은 사용자 메시지 바탕색이다. 나쁜·좋은 칸은 그 바탕에 오류·성공 색을 18% 섞는다. 테마가 바뀌어도 따라간다.
function paintOf(theme: Theme | undefined): Paint {
  if (!theme) return plain;
  const fg = (c: string) => theme.getFgAnsi(c);
  const base = rgbOf(theme.getBgAnsi("userMessageBg"));
  const tint = (c: string) => {
    const t = rgbOf(fg(c));
    if (!base || !t) return theme.getBgAnsi("userMessageBg");
    const [r, g, b] = base.map((v, i) => Math.round(v * 0.82 + t[i] * 0.18));
    return `\x1b[48;2;${r};${g};${b}m`;
  };
  const end = "\x1b[39;49m";
  const bg = theme.getBgAnsi("userMessageBg");
  const bad = tint("error");
  const good = tint("success");
  return {
    bar: (s) => `${fg("accent")}${s}${fg("mdHeading")}`,
    border: (s) => `${fg("borderMuted")}${s}${end}`,
    head: (s) => `\x1b[1m${fg("text")}${s}\x1b[22m${end}`,
    cell: (s) => `${bg}${fg("text")}${s}${end}`,
    bad: (s) => `${bad}${fg("error")}${s}${end}`,
    good: (s) => `${good}${fg("success")}${s}${end}`,
    arrow: (s) => `${fg("muted")}${s}${end}`,
  };
}

export default function (pi: ExtensionAPI) {
  patchEviction(TuiAltScreen.prototype, deleteKittyImage);

  // 테마를 바꾸면 ui.theme 이 새 객체가 될 수 있어 그릴 때마다 읽는다.
  let ui: { theme?: Theme } | undefined;

  let last: Ctx | undefined;
  const copiedAt = new Map<string, number>();

  pi.on("session_start", async (_event, ctx) => {
    last = ctx as unknown as Ctx;
    if (ctx.mode === "tui") ui = ctx.ui as unknown as { theme?: Theme };
  });

  // 도구 없이 끝난, 글 있는 답 뒤에만 버튼 줄을 단다. 버튼 줄은 화면에만 쓰고 모델에는 가지 않는다.
  pi.on("turn_end", async (event, ctx) => {
    last = ctx as unknown as Ctx;
    if (!actionsOn(pi.getSettings())) return;
    if (ctx.mode !== "tui" || event.outcome !== "completed" || event.toolResults.length > 0) return;
    const content = (event.message as { content?: unknown })?.content;
    const hasText = Array.isArray(content) && content.some((c: { type?: string; text?: string }) => c?.type === "text" && c.text?.trim());
    if (!hasText) return;
    return { entries: [...event.entries, { type: "custom", customType: ACTIONS, data: {} }] };
  });

  pi.registerEntryRenderer(ACTIONS, (entry, _options, theme) => {
    const id = (entry as { id?: string }).id;
    const branch = () => last?.sessionManager.getBranch() ?? [];
    const pad = 1;
    const buttons = (): Button[] => [
      { key: "copy", label: Date.now() - (copiedAt.get(id ?? "") ?? 0) < COPIED_MS ? "✓ 복사됨" : "⧉ 복사" },
      { key: "retry", label: "↻ 다시" },
    ];
    const text = new Text("", pad, 0);
    const line = {
      render(width: number) {
        if (!actionsOn(pi.getSettings()) || !isLatest(branch(), id)) return [];
        text.setText(theme.fg("muted", buttons().map((b) => b.label).join(GAP)));
        return ["", ...text.render(width)];
      },
      invalidate() {
        text.invalidate();
      },
    };
    return new MouseRegion(line, (event) => {
      if (event.type !== "click" || event.button !== "left") return undefined;
      const key = hit(buttons(), pad, event.x, cells) ?? hit(buttons(), pad, event.x - 1, cells);
      if (key === "copy") {
        const reply = replyBefore(branch(), id);
        if (!reply) return undefined;
        copy(reply);
        copiedAt.set(id ?? "", Date.now());
        return { handled: true };
      }
      if (key === "retry") {
        const prompt = promptBefore(branch(), id);
        if (!prompt || !last?.isIdle()) return { handled: true, render: false };
        pi.sendUserMessage(prompt as Parameters<typeof pi.sendUserMessage>[0]);
        return { handled: true };
      }
      return undefined;
    });
  });

  // 받기를 마치면 답을 다시 그린다. 공개 API 가 없어 생각 줄 글자를 다시 정하는 호출로 답 전체를 다시 그리게 한다. pi-fold 도 같은 방법을 쓴다.
  const prefetch = (text: string) => {
    const ids = youtubeIds(text);
    if (!ids.length) return;
    void Promise.all(ids.map(fetchVideo)).then((got) => {
      if (got.some(Boolean)) (ui as { setHiddenThinkingLabel?: (l?: string) => void } | undefined)?.setHiddenThinkingLabel?.();
    });
  };
  pi.on("input", async (event) => {
    prefetch(event.text ?? "");
  });
  pi.on("tool_result", async (event) => {
    prefetch(JSON.stringify((event as { content?: unknown }).content ?? ""));
  });
  pi.on("message_end", async (event) => {
    const m = event.message as { role?: string; content?: unknown };
    if (m?.role === "assistant") prefetch(JSON.stringify(m.content ?? ""));
  });

  pi.registerMarkdownTransformer((markdown, { isStreaming, availableWidth }) => richAnswer(markdown, availableWidth, isStreaming, paintOf(ui?.theme), drawMedia), {
    messageTypes: ["assistant"],
  });

  pi.on("before_agent_start", async (event) => {
    event.systemPromptOptions.sections ??= {};
    event.systemPromptOptions.sections["rich-answer-compare"] = GUIDE;
  });
}
