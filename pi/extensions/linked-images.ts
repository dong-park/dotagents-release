/**
 * linked-images: 마지막 답에 링크로 적은 로컬 이미지를 답 아래에 띄운다.
 *
 * 도구를 부르지 않고 끝난 턴의 답만 본다. 작업 중 접힌 이미지는 건드리지 않는다.
 * 백그라운드 알림 같은 것이 턴을 이어 같은 사용자 메시지 아래에 글 있는 답이 또 오면 앞 이미지는 그리지 않는다. pi-fold 가 접어도 확장 줄은 숨기지 않기 때문이다.
 * 경로만 세션에 남기고 모델에는 보내지 않는다. 그릴 때 파일을 읽는다.
 * 60칸보다 좁은 화면에서는 그림 대신 「파일 이름 · 크게 보기」 한 줄만 그린다. 누르면 같은 뷰어가 열린다.
 * 답 아래에는 보이는 칸(80칸×30줄)에 드는 크기로 줄인 사본을 그린다. 칸 하나를 16×32픽셀로 본다. 사본은 ~/.cache/pi-linked-images 에 둔다.
 * 이미지를 클릭하면 전용 뷰어(../viewer/image-viewer.swift) 한 창에 세션의 링크 이미지를 모두 열고 누른 이미지를 먼저 보인다.
 * ←/→로 넘기고 양 끝에서 멈춘다. 뷰어를 아직 컴파일하지 못했으면 Quick Look으로 연다.
 * 창에는 화면 해상도 이하로 줄인 사본을 연다. 원본 경로도 함께 넘겨 뷰어의 「이미지 복사」(⌘C)가 원본을 클립보드에 넣는다. 사본은 답이 끝날 때 미리 만든다. 다시 클릭하면 이전 창을 닫고 새로 연다. 전체화면 모드에서만 클릭이 들어온다.
 * 답 속 이미지 파일 링크(rich-answer 의 「크게 보기」 포함)를 눌러도 같은 뷰어로 연다. pi 가 링크를 `open` 으로 열어 미리보기가 뜨던 것을 tui.openUrl 을 감싸 가로챈다.
 * Rex 블록 안(REX_BLOCK)이어도 Rex 앱이 모두 이 기기에 붙어 있으면 이 기기의 뷰어로 연다.
 * 다른 기기의 Rex 앱이 붙어 있으면 `rex open <경로>`로 연다. Rex 가 파일을 주인이 보는 기기로 옮겨 그 기기의 기본 앱으로 연다. rex open 이 실패하면 이 기기의 뷰어로 연다.
 */
import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, getCapabilities, getCellDimensions, getImageDimensions, Image, MouseRegion, Spacer, Text } from "@earendil-works/pi-tui";

const TYPE = "linked-images";
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const MAX_IMAGES = 8;
const MAX_COLS = 80;
const MAX_ROWS = 30;
// 터미널로 보내는 그림 자료가 스크롤과 원격 화면을 느리게 한다. 칸에 보이는 것보다 큰 그림은 보내지 않는다.
export const INLINE_BOX = { w: MAX_COLS * 16, h: MAX_ROWS * 32 };
// png 이면 사본을 PNG 로만 만든다. kitty 는 PNG 만 받아서, JPEG 사본을 주면 pi 가 PNG 로 다시 바꾸며 네 배로 커진다.
// 폰처럼 좁은 화면에는 그림을 보내지 않는다. pi 는 창 크기가 바뀔 때마다 화면의 그림을 전부 다시 보낸다.
// 폰은 중계 서버를 거쳐 붙어서 그 자료가 다 갈 때까지 화면이 멈춘다. rich-answer 도 같은 값을 쓴다.
export const NARROW_COLS = 60;
type Part = { render(width: number): readonly string[]; invalidate?(): void };
/** show 가 참인 폭에서만 그리는 부품. 아닌 폭에서는 줄을 차지하지 않는다. */
export function gate(child: Part, show: (width: number) => boolean) {
  return { render: (width: number) => (show(width) ? child.render(width) : []), invalidate: () => child.invalidate?.() };
}

/** 그림에 넘기는 폭을 max 로 묶는다. Image 는 폭이 바뀌면 원본을 터미널로 다시 보낸다. max 보다 넓은 창끼리는 그림 크기가 같다. */
export function capped(child: Part, max: number): Part {
  return { render: (width: number) => child.render(Math.min(width, max)), invalidate: () => child.invalidate?.() };
}
type Limit = number | { w: number; h: number; png?: boolean };
const inlineLimit = (): Limit => ({ ...INLINE_BOX, png: getCapabilities().images === "kitty" });
const CACHE = join(homedir(), ".cache", "pi-linked-images");
const run = promisify(execFile);

/** 마크다운 링크 `[..](주소)`와 `<file://..>` 의 주소 중 로컬 이미지 파일 경로만 고른다. 그림 문법 `![..](주소)` 는 rich-answer 가 그 자리에 그리므로 뺀다. figures 가 true 면 그림 문법도 넣는다. */
export function imageLinks(text: string, cwd: string, figures = false): string[] {
  const targets: string[] = [];
  for (const m of text.matchAll(/(!?)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g)) if (figures || !m[1]) targets.push(m[2] ?? m[3]);
  for (const m of text.matchAll(/<(file:\/\/[^>\s]+)>/g)) targets.push(m[1]);
  const paths: string[] = [];
  for (const target of targets) {
    let path: string;
    try {
      if (target.startsWith("file://")) path = fileURLToPath(target);
      else if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      else if (target.startsWith("~/")) path = resolve(homedir(), target.slice(2));
      else path = isAbsolute(target) ? target : resolve(cwd, decodeURI(target));
    } catch {
      continue;
    }
    if (!MIME[extname(path).toLowerCase()] || paths.includes(path)) continue;
    paths.push(path);
  }
  return paths.slice(0, MAX_IMAGES);
}

function replyText(message: unknown): string {
  const content = (message as { role?: string; content?: unknown })?.content;
  if ((message as { role?: string })?.role !== "assistant" || !Array.isArray(content)) return "";
  return content.filter((c) => c?.type === "text").map((c) => c.text as string).join("\n");
}

/** 그림을 한도 안에 넣는 긴 변. 숫자 한도는 긴 변만 보고, 칸 한도는 가로와 세로가 모두 칸에 들게 한다. 키우지는 않는다. */
export function longSide(info: { w: number; h: number }, limit: Limit): number {
  const long = Math.max(info.w, info.h);
  return typeof limit === "number" ? Math.min(long, limit) : Math.round(long * Math.min(limit.w / info.w, limit.h / info.h, 1));
}

/** 한도 안에 드는 사본 경로를 돌려준다. 이미 작거나 줄이지 못하면 원본을 돌려준다. */
function shrinkPlan(path: string, limit: Limit) {
  const st = statSync(path);
  const key = createHash("sha1").update(`${path}\0${st.size}\0${st.mtimeMs}\0${typeof limit === "number" ? limit : `${limit.w}x${limit.h}${limit.png ? "png" : ""}`}`).digest("hex").slice(0, 16);
  const gif = extname(path).toLowerCase() === ".gif";
  return { gif, out: join(CACHE, `${key}.png`), jpg: join(CACHE, `${key}.jpg`), small: join(CACHE, `${key}.orig`) };
}

function parseInfo(out: string) {
  const n = (k: string) => Number(out.match(new RegExp(`${k}: (\\S+)`))?.[1]);
  return { w: n("pixelWidth"), h: n("pixelHeight"), alpha: /hasAlpha: yes/.test(out) };
}

function sipsArgs(path: string, limit: number, info: { alpha: boolean }, out: string) {
  return [...(info.alpha ? ["-s", "format", "png"] : ["-s", "format", "jpeg", "-s", "formatOptions", "80"]), "-Z", String(limit), path, "--out", out];
}

function shrinkSync(path: string, limit: Limit): string {
  try {
    const plan = shrinkPlan(path, limit);
    if (plan.gif || existsSync(plan.small)) return path;
    if (existsSync(plan.out)) return plan.out;
    if (existsSync(plan.jpg)) return plan.jpg;
    const info = parseInfo(execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", "-g", "hasAlpha", path], { encoding: "utf8" }));
    const side = longSide(info, limit);
    if (!(Math.max(info.w, info.h) > side)) {
      mkdirSync(CACHE, { recursive: true });
      execFileSync("touch", [plan.small]);
      return path;
    }
    const png = info.alpha || (typeof limit !== "number" && !!limit.png);
    const out = png ? plan.out : plan.jpg;
    mkdirSync(CACHE, { recursive: true });
    execFileSync("sips", sipsArgs(path, side, { alpha: png }, out), { stdio: "ignore" });
    return out;
  } catch {
    return path;
  }
}

async function shrink(path: string, limit: Limit): Promise<string> {
  try {
    const plan = shrinkPlan(path, limit);
    if (plan.gif || existsSync(plan.small)) return path;
    if (existsSync(plan.out)) return plan.out;
    if (existsSync(plan.jpg)) return plan.jpg;
    const info = parseInfo((await run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", "-g", "hasAlpha", path])).stdout);
    mkdirSync(CACHE, { recursive: true });
    const side = longSide(info, limit);
    if (!(Math.max(info.w, info.h) > side)) {
      await run("touch", [plan.small]);
      return path;
    }
    const png = info.alpha || (typeof limit !== "number" && !!limit.png);
    const out = png ? plan.out : plan.jpg;
    await run("sips", sipsArgs(path, side, { alpha: png }, out));
    return out;
  } catch {
    return path;
  }
}

let screenPx = 0;
/** 가장 큰 모니터의 긴 변 픽셀 수. 레티나 배율을 곱한다. */
async function screenLimit(): Promise<number> {
  if (screenPx) return screenPx;
  try {
    const js = 'ObjC.import("AppKit");let m=0;const s=$.NSScreen.screens;for(let i=0;i<s.count;i++){const c=s.objectAtIndex(i),f=c.frame;m=Math.max(m,f.size.width*c.backingScaleFactor,f.size.height*c.backingScaleFactor)};m';
    screenPx = Math.round(Number((await run("osascript", ["-l", "JavaScript", "-e", js])).stdout)) || 2560;
  } catch {
    screenPx = 2560;
  }
  return screenPx;
}

const viewerCopy = new Map<string, string>();
const preparing = new Set<string>();
/** 뷰어용 사본을 미리 만든다. 클릭할 때 기다리지 않게 하려는 것이다. */
function prepareViewer(paths: string[]) {
  if (process.platform !== "darwin") return;
  const todo = paths.filter((p) => !viewerCopy.has(p) && !preparing.has(p) && existsSync(p));
  for (const p of todo) preparing.add(p);
  void (async () => {
    const limit = await screenLimit();
    for (const p of todo) {
      viewerCopy.set(p, await shrink(p, limit));
      preparing.delete(p);
    }
  })();
}

/** 뷰어 소스를 한 번 컴파일해 캐시에 둔다. 소스가 바뀌면 새로 만든다. */
const VIEWER_SRC = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "viewer", "image-viewer.swift");
let viewerBin: string | undefined;
let building: Promise<void> | undefined;
function buildViewer() {
  if (process.platform !== "darwin" || building) return;
  building = (async () => {
    const key = createHash("sha1").update(readFileSync(VIEWER_SRC)).digest("hex").slice(0, 12);
    const bin = join(CACHE, `image-viewer-${key}`);
    if (!existsSync(bin)) {
      mkdirSync(CACHE, { recursive: true });
      await run("swiftc", ["-O", VIEWER_SRC, "-o", `${bin}.tmp`]);
      renameSync(`${bin}.tmp`, bin);
    }
    viewerBin = bin;
  })().catch(() => {});
}

/** 뷰어 인자. `<시작 번호> <보일 파일...> -- <원본...>` 꼴이고 원본은 보일 파일과 같은 순서다. */
export function viewerArgs(at: number, files: string[], originals: string[]): string[] {
  return [String(at), ...files, "--", ...originals];
}

let viewer: ChildProcess | undefined;
/** 세션 이미지를 한 창에 열고 누른 이미지를 먼저 보인다. 사본이 아직 없으면 원본을 연다. */
function openViewer(path: string, all: string[]) {
  if (process.platform !== "darwin") return;
  const list = (all.includes(path) ? all : [path]).filter((p) => existsSync(p));
  const at = Math.max(0, list.indexOf(path));
  const files = list.map((p) => viewerCopy.get(p) ?? p);
  if (viewer && viewer.exitCode === null) viewer.kill();
  const child = viewerBin
    ? spawn(viewerBin, viewerArgs(at, files, list), { detached: true, stdio: "ignore" })
    : spawn("qlmanage", ["-p", ...files.slice(at)], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  viewer = child;
  if (!viewerBin && child.pid) bringToFront(child.pid);
  prepareViewer(list);
  buildViewer();
}

/** 터미널 밖에서 띄운 qlmanage는 뒤에 깔린다. 앱으로 등록되기를 3초까지 기다려 앞으로 올린다. */
function bringToFront(pid: number) {
  const js = `ObjC.import("AppKit");for(let i=0;i<30;i++){const a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});if(a&&!a.isNil()&&a.finishedLaunching){a.activateWithOptions($.NSApplicationActivateAllWindows);delay(0.15);if(a.active)break}else delay(0.1)}`;
  execFile("osascript", ["-l", "JavaScript", "-e", js], () => {});
}

/** Rex 블록 안이면 주인 화면에 여는 명령. 블록 밖이면 null 이고 이 기기에서 연다. Rex 블록은 rex 자리를 REX_BIN_DIR 로 준다. */
export function remoteOpen(path: string, env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } | null {
  if (!env.REX_BLOCK) return null;
  return { cmd: env.REX_BIN_DIR ? join(env.REX_BIN_DIR, "rex") : "rex", args: ["open", path] };
}

type RexClient = { info?: { kind?: string }; principal?: { transport?: string }; connection_state?: string };

/** `rex client ls --json` 결과에서 붙어 있는 Rex 앱이 모두 이 기기(unix 소켓)에 있으면 true. 앱이 없거나 하나라도 다른 기기면 false. */
export function allAppsLocal(json: string): boolean {
  try {
    const apps = ((JSON.parse(json) as { clients?: RexClient[] }).clients ?? []).filter((c) => c.info?.kind === "app" && c.connection_state === "connected");
    return apps.length > 0 && apps.every((c) => c.principal?.transport === "unix");
  } catch {
    return false;
  }
}

/** 주인이 이 기기에서 보고 있으면 뷰어로, 다른 기기에서 볼 수 있으면 Rex 에 맡긴다. rex open 이 실패하면 이 기기에서 연다. */
function openImage(path: string, all: string[]) {
  const remote = remoteOpen(path);
  if (!remote) return openViewer(path, all);
  execFile(remote.cmd, ["client", "ls", "--json"], { timeout: 2000 }, (err, out) => {
    if (!err && allAppsLocal(out)) return openViewer(path, all);
    const child = spawn(remote.cmd, remote.args, { stdio: "ignore" });
    child.on("error", () => openViewer(path, all));
    child.on("exit", (code) => code !== 0 && openViewer(path, all));
  });
}

type BranchEntry = { type: string; id?: string; customType?: string; data?: unknown; message?: { role?: string; content?: unknown } };
type Session = { getBranch(): BranchEntry[] };

/** id 이미지 줄 뒤, 다음 사용자 메시지 전에 글 있는 답이 있으면 true. */
export function superseded(branch: BranchEntry[], id: string | undefined): boolean {
  const at = branch.findIndex((e) => e.id === id);
  if (at < 0) return false;
  for (const e of branch.slice(at + 1)) {
    if (e.type !== "message") continue;
    if (e.message?.role === "user") return false;
    if (replyText(e.message).trim()) return true;
  }
  return false;
}
let session: Session | undefined;

/** 지금 갈래의 답에 나온 이미지 전부를 나온 순서대로. 답 아래 띄운 것과 본문 속 그림을 함께 센다. */
function sessionImages(cwd: string): string[] {
  const paths: string[] = [];
  for (const entry of session?.getBranch() ?? []) {
    if (entry.type !== "message") continue;
    for (const p of imageLinks(replyText(entry.message), cwd, true)) if (!paths.includes(p) && existsSync(p)) paths.push(p);
  }
  return paths;
}

/** 답 속 링크 주소가 이 기기의 이미지 파일이면 그 경로. 아니면 null. */
export function imageUrlPath(url: string): string | null {
  if (!url.startsWith("file://")) return null;
  try {
    const path = fileURLToPath(url);
    return MIME[extname(path).toLowerCase()] ? path : null;
  } catch {
    return null;
  }
}

const HOOKED = "__linkedImagesOpenUrl";
type Tui = { openUrl?: (url: string) => void; [HOOKED]?: boolean };

/** 전체화면 pi 는 링크 클릭을 tui.openUrl 로 연다. 이미지 파일 링크만 뷰어로 돌린다. 화면 방식을 바꾸면 tui 가 새로 생기므로 그릴 때마다 확인한다. */
function hookOpenUrl(tui: Tui, cwd: () => string) {
  if (tui[HOOKED] || typeof tui.openUrl !== "function") return;
  const prev = tui.openUrl;
  tui.openUrl = (url: string) => {
    const path = imageUrlPath(url);
    if (path && existsSync(path)) openImage(path, sessionImages(cwd()));
    else prev(url);
  };
  tui[HOOKED] = true;
}

const inline = new Map<string, { data: string; mime: string }>();
function inlineData(path: string) {
  let hit = inline.get(path);
  if (!hit) {
    const shown = shrinkSync(path, inlineLimit());
    hit = { data: readFileSync(shown).toString("base64"), mime: MIME[extname(shown).toLowerCase()] };
    inline.set(path, hit);
  }
  return hit;
}

/** 줄 폭 width 에서 이미지가 실제로 차지하는 칸 수. pi-tui Image 와 같은 계산이다. 이미지를 못 그리는 터미널이면 줄 전체다. */
export function drawnColumns(dims: { widthPx: number; heightPx: number } | null, width: number, cell = getCellDimensions()): number {
  if (!dims || !getCapabilities().images) return width;
  const maxW = Math.max(1, Math.min(width - 2, MAX_COLS));
  const scale = Math.min((maxW * cell.widthPx) / Math.max(1, dims.widthPx), (MAX_ROWS * cell.heightPx) / Math.max(1, dims.heightPx));
  return Math.max(1, Math.min(maxW, Math.ceil((dims.widthPx * scale) / cell.widthPx)));
}

const KEPT = "__linkedImagesKeepImages";
type OverlayTui = { hasOverlay?: () => boolean; compositeOverlays?: (...args: unknown[]) => unknown; [KEPT]?: boolean };

/** pi-fold 3.1.4 는 겹침 창이 하나라도 보이면 화면의 그림을 모두 지운다. 「백그라운드 작업 N개 도는 중」 한 줄에도 그림이 사라진다.
 * pi 본체가 겹친 그림만 숨기므로, 겹침 창을 합치는 동안만 pi-fold 에 창이 없다고 답한다. pi-fold 가 prototype 을 언제 감싸도 되게 인스턴스에 건다. */
export function keepImages(tui: OverlayTui) {
  if (tui[KEPT] || typeof tui.hasOverlay !== "function" || typeof tui.compositeOverlays !== "function") return;
  tui.compositeOverlays = function (this: OverlayTui, ...args: unknown[]) {
    this.hasOverlay = () => false;
    try {
      return Object.getPrototypeOf(this).compositeOverlays.apply(this, args);
    } finally {
      delete this.hasOverlay;
    }
  };
  tui[KEPT] = true;
}

export default function (pi: ExtensionAPI) {
  let cwd = process.cwd();
  pi.on("session_start", async (_event, ctx) => {
    session = ctx.sessionManager;
    cwd = ctx.cwd;
    if (ctx.mode === "tui") {
      ctx.ui.setWidget("linked-images-open", (tui) => {
        const t = tui as unknown as Tui;
        hookOpenUrl(t, () => cwd);
        keepImages(tui as unknown as OverlayTui);
        return { render: () => (hookOpenUrl(t, () => cwd), []), invalidate() {} };
      });
    }
    buildViewer();
    prepareViewer(sessionImages(cwd));
  });

  pi.on("turn_end", async (event, ctx) => {
    session = ctx.sessionManager;
    cwd = ctx.cwd;
    if (event.outcome !== "completed" || event.toolResults.length > 0) return;
    const text = replyText(event.message);
    prepareViewer(imageLinks(text, ctx.cwd, true));
    const paths = imageLinks(text, ctx.cwd).filter((p) => existsSync(p) && statSync(p).isFile());
    if (!paths.length) return;
    await Promise.all(paths.map((p) => shrink(p, inlineLimit())));
    return { entries: [...event.entries, { type: "custom", customType: TYPE, data: { paths } }] };
  });

  pi.registerEntryRenderer<{ paths: string[] }>(TYPE, (entry, _options, theme) => {
    const box = new Container();
    const native = box.render.bind(box);
    box.render = (width: number) => (superseded(session?.getBranch() ?? [], entry.id) ? [] : native(width));
    for (const path of entry.data?.paths ?? []) {
      box.addChild(new Spacer(1));
      let shown: { data: string; mime: string };
      try {
        shown = inlineData(path);
      } catch {
        box.addChild(new Text(theme.fg("dim", `이미지를 찾을 수 없음: ${path}`), 1, 0));
        continue;
      }
      const image = new Image(shown.data, shown.mime, { fallbackColor: (s) => theme.fg("dim", s) }, { filename: path, maxWidthCells: MAX_COLS, maxHeightCells: MAX_ROWS });
      const dims = getImageDimensions(shown.data, shown.mime);
      box.addChild(new MouseRegion(gate(capped(image, MAX_COLS + 2), (width) => width >= NARROW_COLS), (event) => {
        if (event.type !== "click" || event.button !== "left") return undefined;
        if (event.x >= drawnColumns(dims, event.width) + 1) return undefined;
        openImage(path, sessionImages(cwd));
        return { handled: true, render: false };
      }));
      const line = new Text(theme.fg("muted", `▸ ${basename(path)} · 크게 보기`), 1, 0);
      box.addChild(new MouseRegion(gate(line, (width) => width < NARROW_COLS), (event) => {
        if (event.type !== "click" || event.button !== "left") return undefined;
        openImage(path, sessionImages(cwd));
        return { handled: true, render: false };
      }));
    }
    return box;
  });
}
