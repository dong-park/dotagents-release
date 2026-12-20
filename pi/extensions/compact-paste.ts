/**
 * compact-paste: 입력창에 붙인 이미지 경로를 [Image #1] 로, 긴 텍스트를 [paste #1 +5 lines] 로 줄여 보인다.
 * 보낼 때는 원래 경로와 텍스트로 되돌린다. 본문창의 내 메시지에도 같은 표시를 쓴다. 모델에는 원문이 간다.
 *
 * 다른 확장이 바꾼 입력창을 감싼다. 상속하지 않고 인스턴스 메서드를 덮어서 pi-polish 와 함께 쓴다.
 * pi Editor 의 내부 필드(pastes, pasteCounter, normalizeText)를 쓴다. pi 를 올린 뒤 깨지면 여기를 본다.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const IMAGE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i;
const IMAGE_MARKER = /\[Image #(\d+)\]/g;
// pi 기본값은 10줄 또는 1,000자를 넘을 때 접는다.
const FOLD_LINES = 3;
const FOLD_CHARS = 300;
const IMAGE_IN_TEXT =
  /(?:'(?:file:\/\/|~\/|\/)[^'\n]+?\.(?:png|jpe?g|gif|webp|heic|tiff?|bmp)'|"(?:file:\/\/|~\/|\/)[^"\n]+?\.(?:png|jpe?g|gif|webp|heic|tiff?|bmp)"|(?:file:\/\/|~\/|\/)(?:\\.|[^\s'"])+?\.(?:png|jpe?g|gif|webp|heic|tiff?|bmp))(?![\w.])/gi;

// 접어 붙인 글의 원문 → 입력창에 보이던 표시. 본문창에서 되돌려 보인다. pi 를 다시 켜면 비워진다.
const pasteLabels = new Map<string, string>();

/** 본문창의 내 메시지에서 이미지 경로를 [Image #n] 로, 접어 붙인 글을 [paste #n ...] 로 바꾼다. */
export function compactForDisplay(text: string, labels: Map<string, string> = pasteLabels): string {
  let out = text;
  for (const [content, label] of labels) if (content && out.includes(content)) out = out.split(content).join(label);
  let id = 0;
  return out.replace(IMAGE_IN_TEXT, () => `[Image #${++id}]`);
}

function toPath(token: string): string | null {
  let p = token.replace(/^(['"])(.*)\1$/, "$2");
  if (p.startsWith("file://")) {
    try {
      p = fileURLToPath(p);
    } catch {
      return null;
    }
  } else p = p.replace(/\\(.)/g, "$1");
  if (p.startsWith("~/")) p = resolve(homedir(), p.slice(2));
  if (!p.startsWith("/") || !IMAGE.test(p)) return null;
  try {
    return statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
}

/** 붙인 글이 이미지 파일 경로로만 이뤄졌으면 그 경로들, 아니면 null. 줄마다 하나, 또는 공백으로 나눈 여러 개. */
export function imagePaths(text: string): string[] | null {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const out: string[] = [];
  for (const line of lines) {
    const whole = toPath(line);
    if (whole) {
      out.push(whole);
      continue;
    }
    const tokens = line.match(/'[^']*'|"[^"]*"|(?:\\.|\S)+/g) ?? [];
    for (const token of tokens) {
      const p = toPath(token);
      if (!p) return null;
      out.push(p);
    }
  }
  return out;
}

export function compact<T>(editor: T): T {
  const ed = editor as any;
  if (ed.__compactPaste) return editor;
  ed.__compactPaste = true;

  const images = new Map<number, string>();
  const insert = ed.insertTextAtCursor.bind(ed);
  const paste = ed.handlePaste.bind(ed);
  const segment = ed.segment.bind(ed);
  const expand = ed.expandPasteMarkers.bind(ed);

  // 지금 입력창에 남은 번호 다음부터 매긴다. 보내고 나면 #1 부터 다시 시작한다.
  const insertImages = (paths: string[]) => {
    const used = [...ed.getText().matchAll(IMAGE_MARKER)].map((m: RegExpMatchArray) => Number(m[1]));
    let id = Math.max(0, ...used);
    const markers = paths.map((p) => {
      images.set(++id, p);
      return `[Image #${id}]`;
    });
    const { line, col } = ed.getCursor();
    const before = col > 0 ? (ed.getLines()[line] ?? "")[col - 1] : "";
    insert(`${before && !/\s/.test(before) ? " " : ""}${markers.join(" ")} `);
  };

  ed.insertTextAtCursor = (text: string) => {
    const paths = imagePaths(text);
    if (paths) insertImages(paths);
    else insert(text);
  };

  ed.handlePaste = (raw: string) => {
    const text = ed.normalizeText(raw).split("").filter((c: string) => c === "\n" || c.charCodeAt(0) >= 32).join("");
    const paths = imagePaths(text);
    if (paths) return insertImages(paths);
    const lines = text.split("\n").length;
    const small = lines <= FOLD_LINES && text.length <= FOLD_CHARS;
    const piFolds = lines > 10 || text.length > 1000;
    if (small || piFolds) return paste(raw);
    const id = ++ed.pasteCounter;
    ed.pastes.set(id, text);
    insert(lines > 1 ? `[paste #${id} +${lines} lines]` : `[paste #${id} ${text.length} chars]`);
  };

  // [Image #1] 을 글자 하나처럼 다룬다. 커서 이동과 지우기가 한 번에 된다.
  ed.segment = (text: string, mode: string) => {
    const base = [...segment(text, mode)] as { segment: string; index: number; input: string }[];
    if (!text.includes("[Image #")) return base;
    const marks = [...text.matchAll(IMAGE_MARKER)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
    const out: typeof base = [];
    for (const seg of base) {
      const mark = marks.find((m) => seg.index >= m.start && seg.index < m.end);
      if (!mark) out.push(seg);
      else if (seg.index === mark.start) out.push({ segment: text.slice(mark.start, mark.end), index: mark.start, input: text });
    }
    return out;
  };

  ed.expandPasteMarkers = (text: string) => {
    for (const m of text.matchAll(/\[paste #(\d+)(?: (?:\+\d+ lines|\d+ chars))?\]/g)) {
      const content = ed.pastes.get(Number(m[1]));
      if (content?.trim()) pasteLabels.set(content.trim(), m[0]);
    }
    return expand(text).replace(IMAGE_MARKER, (m: string, id: string) => images.get(Number(id)) ?? m);
  };

  return editor;
}

export default function (pi: ExtensionAPI) {
  pi.registerMarkdownTransformer((markdown) => compactForDisplay(markdown), { messageTypes: ["user"] });
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return;
    const previous = ctx.ui.getEditorComponent();
    ctx.ui.setEditorComponent((tui, theme, keybindings) =>
      compact(previous?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings)),
    );
  });
}
