/**
 * provider-limits: 지금 쓰는 provider 의 사용 한도를 아래 줄에 띄운다.
 *   급하지 않을 때: `█░░  5h 22%`      (기본 창 하나)
 *   급할 때:        `███|██░  5h 96% ↻30m · 7d 79%`
 *
 * 막대와 숫자는 쓴 양이다. 50% 를 넘은 창만 급한 창으로 보고 그것만 보여 준다.
 * 창마다 세 칸짜리 구간을 주고 `|` 로 잇는다.
 * anthropic, openai-codex, opencode-go, xai 만 본다. 다른 provider 면 비운다.
 * 세션 시작, 모델 변경, 턴 끝에 사용량 주소를 부른다. 1분 안에는 다시 부르지 않는다.
 * anthropic 은 응답 헤더에도 값이 오므로 응답마다 바로 고친다.
 * xai 는 분당 속도가 아니라 구독 주간 풀을 본다. 세션을 열 때와 턴 끝에 결제 주소를 불러다.
 * zentui 아래 줄에 $limits 가 있으면 거기 넣고, 없으면 pi 상태줄에 넣는다.
 * 화면이 없으면(pi -p) 아무것도 하지 않는다. 쓸 곳이 없는데 부르면 끝난 뒤에 돌아온 fetch 가 낡은 ctx 를 건드린다.
 * 세션이 닫히면(-p 끝, /new, /reload) 걸린 fetch 를 끊고, 늦게 돌아온 값은 버린다.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const KEY = "pi/provider-limits:limits";
const THROTTLE_MS = 60_000;
const TIMEOUT_MS = 10_000;
const SEGMENT_WIDTH = 3;
/** 50% 이상 쓴 창만 급한 창으로 본다. 없으면 기본 창(가장 짧은 창) 하나만 보여 준다. */
const URGENT_FROM = 50;

export type Window = { label: string; used: number; resetAt?: number };

const pct = (n: number) => Math.round(Math.min(100, Math.max(0, n)));

/** 초 단위 창 길이를 5h, 7d, 30d 같은 이름으로 바꾼다. */
export function windowLabel(seconds: number): string {
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds >= 3600) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 60)}m`;
}

export function untilText(resetAt: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((resetAt - now) / 60000));
  if (min >= 1440) return `${Math.round(min / 1440)}d`;
  if (min >= 60) return `${Math.round(min / 60)}h`;
  return `${min}m`;
}

export function segment(used: number): string {
  const filled = Math.round((Math.min(100, Math.max(0, used)) / 100) * SEGMENT_WIDTH);
  return "█".repeat(filled) + "░".repeat(SEGMENT_WIDTH - filled);
}

/** 급한 창이 있으면 그것만, 없으면 기본 창(가장 짧은 창) 하나만 고른다. */
export function pickWindows(ws: Window[]): Window[] {
  const urgent = ws.filter((w) => w.used >= URGENT_FROM);
  return urgent.length ? urgent : ws.slice(0, 1);
}

export function formatWindows(ws: Window[], now = Date.now()): string {
  if (!ws.length) return "";
  const shown = pickWindows(ws);
  const bars = shown.map((w) => segment(w.used)).join("|");
  const numbers = shown
    .map((w) => {
      const reset = w.resetAt ? ` ↻${untilText(w.resetAt, now)}` : "";
      return `${w.label} ${pct(w.used)}%${reset}`;
    })
    .join(" · ");
  return `${bars}  ${numbers}`;
}

/** anthropic-ratelimit-unified-{5h,7d}-utilization(0~1)·-reset(초) 헤더. */
export function parseAnthropicHeaders(h: Record<string, string>): Window[] {
  const get = (k: string) => h[k] ?? h[k.toLowerCase()];
  const out: Window[] = [];
  for (const label of ["5h", "7d"]) {
    const u = Number(get(`anthropic-ratelimit-unified-${label}-utilization`));
    if (!Number.isFinite(u) || get(`anthropic-ratelimit-unified-${label}-utilization`) === undefined) continue;
    const r = Number(get(`anthropic-ratelimit-unified-${label}-reset`));
    out.push({ label, used: u * 100, resetAt: Number.isFinite(r) && r > 0 ? r * 1000 : undefined });
  }
  return out;
}

/**
 * xAI 추론 응답 헤더. limit · remaining 으로 쓴 량을 계산한다.
 * 리셋 헤더는 없을 수 있다. 있으면 초 단위 남은 시간으로 본다.
 * 급하지 않으면 더 찬 창이 기본 창이 되게 쓴 량 내림차순으로 둔다.
 */
/** Grok 결제 주소의 주간 풀. creditUsagePercent 가 쓴 량이다. */
export function parseXaiBilling(body: any): Window[] {
  const cfg = body?.config;
  const used = cfg?.creditUsagePercent;
  if (typeof used !== "number" || !Number.isFinite(used)) return [];
  const end = Date.parse(cfg?.currentPeriod?.end ?? cfg?.billingPeriodEnd ?? "");
  return [{ label: "wk", used, resetAt: Number.isNaN(end) ? undefined : end }];
}

export function parseXaiHeaders(h: Record<string, string>, now = Date.now()): Window[] {
  const get = (k: string) => h[k] ?? h[k.toLowerCase()];
  const out: Window[] = [];
  const push = (label: string, limitKey: string, remainKey: string, resetKey: string) => {
    const limit = Number(get(limitKey));
    const remaining = Number(get(remainKey));
    if (!Number.isFinite(limit) || limit <= 0 || get(remainKey) === undefined || !Number.isFinite(remaining)) return;
    const resetSec = Number(get(resetKey));
    out.push({
      label,
      used: ((limit - remaining) / limit) * 100,
      resetAt: get(resetKey) !== undefined && Number.isFinite(resetSec) && resetSec >= 0 ? now + resetSec * 1000 : undefined,
    });
  };
  push("tpm", "x-ratelimit-limit-tokens", "x-ratelimit-remaining-tokens", "x-ratelimit-reset-tokens");
  push("rpm", "x-ratelimit-limit-requests", "x-ratelimit-remaining-requests", "x-ratelimit-reset-requests");
  out.sort((a, b) => b.used - a.used);
  return out;
}

/** GET api.anthropic.com/api/oauth/usage 응답. utilization 은 0~100. */
export function parseAnthropicUsage(body: any): Window[] {
  const out: Window[] = [];
  for (const [field, label] of [["five_hour", "5h"], ["seven_day", "7d"]] as const) {
    const w = body?.[field];
    if (!w || typeof w.utilization !== "number") continue;
    const r = Date.parse(w.resets_at);
    out.push({ label, used: w.utilization, resetAt: Number.isNaN(r) ? undefined : r });
  }
  return out;
}

/** GET chatgpt.com/backend-api/wham/usage 응답. 창 이름은 길이로 정한다. */
export function parseCodexUsage(body: any): Window[] {
  const out: Window[] = [];
  for (const field of ["primary_window", "secondary_window"]) {
    const w = body?.rate_limit?.[field];
    if (!w || typeof w.used_percent !== "number") continue;
    out.push({
      label: typeof w.limit_window_seconds === "number" ? windowLabel(w.limit_window_seconds) : field.split("_")[0],
      used: w.used_percent,
      resetAt: typeof w.reset_at === "number" ? w.reset_at * 1000 : undefined,
    });
  }
  return out;
}

/** GET opencode.ai/zen/go/v1/usage 응답. */
export function parseOpencodeGoUsage(body: any): Window[] {
  const out: Window[] = [];
  for (const [field, label] of [["rolling", "5h"], ["weekly", "7d"], ["monthly", "mo"]] as const) {
    const w = body?.usage?.[field];
    if (!w || typeof w.percent !== "number") continue;
    const r = Date.parse(w.resetsAt);
    out.push({ label, used: w.percent, resetAt: Number.isNaN(r) ? undefined : r });
  }
  return out;
}

function codexAccountId(token: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    return claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  } catch {
    return undefined;
  }
}

type Source = { url: string; headers: (key: string) => Record<string, string>; parse: (body: any) => Window[] };

const SOURCES: Record<string, Source> = {
  anthropic: {
    url: "https://api.anthropic.com/api/oauth/usage",
    headers: (key) => ({ Authorization: `Bearer ${key}`, "anthropic-beta": "oauth-2025-04-20" }),
    parse: parseAnthropicUsage,
  },
  "openai-codex": {
    url: "https://chatgpt.com/backend-api/wham/usage",
    headers: (key) => {
      const id = codexAccountId(key);
      return { Authorization: `Bearer ${key}`, ...(id ? { "chatgpt-account-id": id } : {}) };
    },
    parse: parseCodexUsage,
  },
  "opencode-go": {
    url: "https://opencode.ai/zen/go/v1/usage",
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    parse: parseOpencodeGoUsage,
  },
};

export default function (pi: ExtensionAPI) {
  let provider: string | undefined;
  let windows: Window[] = [];
  let lastFetch = 0;
  let shown = "";
  /** 화면이 있는 열린 세션. session_shutdown 에서 abort 하고 비운다. 없으면 부르지도 쓰지도 않는다. */
  let life: AbortController | undefined;

  const publish = (ctx: any) => {
    const text = provider && windows.length ? formatWindows(windows) : "";
    if (text === shown) return;
    shown = text;
    const probe: any = { supported: false, active: false, key: KEY };
    pi.events.emit("zentui:variable-capability", probe);
    if (probe.active) {
      pi.events.emit("zentui:variable", { key: KEY, text: text || undefined });
      ctx.ui.setStatus(KEY, undefined);
    } else {
      ctx.ui.setStatus(KEY, text || undefined);
    }
  };

  const refresh = async (ctx: any, force = false) => {
    const mine = life;
    if (!mine) return;
    /** await 뒤마다 본다. 그사이 세션이 닫혔으면 ctx 가 낡아서 건드리면 안 된다. */
    const closed = () => mine.signal.aborted;
    const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const p: string | undefined = ctx.model?.provider;
    if (p !== provider) {
      provider = p;
      windows = [];
      lastFetch = 0;
    }
    if (p === "xai") {
      if (!force && Date.now() - lastFetch < THROTTLE_MS) return publish(ctx);
      lastFetch = Date.now();
      try {
        const key = await ctx.modelRegistry.getApiKeyForProvider("xai");
        if (closed()) return;
        if (!key) return publish(ctx);
        const res = await fetch("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
          headers: { Authorization: `Bearer ${key}` },
          signal,
        });
        if (res.ok && provider === "xai") {
          const ws = parseXaiBilling(await res.json());
          if (ws.length && !closed()) windows = ws;
        }
      } catch {
        // 네트워크 실패와 끊긴 fetch 는 이전 값을 그대로 둔다.
      }
      if (closed()) return;
      return publish(ctx);
    }
    const src = p ? SOURCES[p] : undefined;
    if (!src) return publish(ctx);
    if (!force && Date.now() - lastFetch < THROTTLE_MS) return publish(ctx);
    lastFetch = Date.now();
    try {
      const key = await ctx.modelRegistry.getApiKeyForProvider(p);
      if (closed()) return;
      if (!key) return publish(ctx);
      const res = await fetch(src.url, { headers: src.headers(key), signal });
      if (res.ok && provider === p) {
        const ws = src.parse(await res.json());
        if (ws.length && !closed()) windows = ws;
      }
    } catch {
      // 네트워크 실패와 끊긴 fetch 는 이전 값을 그대로 둔다.
    }
    if (closed()) return;
    publish(ctx);
  };

  pi.on("session_start", (_e, ctx) => {
    life?.abort();
    life = ctx.hasUI ? new AbortController() : undefined;
    void refresh(ctx, true);
  });
  pi.on("model_select", (_e, ctx) => void refresh(ctx, true));
  pi.on("agent_end", (_e, ctx) => void refresh(ctx));
  pi.on("after_provider_response", (e: any, ctx) => {
    if (!life) return;
    const p = ctx.model?.provider;
    if (p !== provider || p !== "anthropic") return;
    const headers = e.headers ?? {};
    const ws = parseAnthropicHeaders(headers);
    if (!ws.length) return;
    windows = ws;
    publish(ctx);
  });
  pi.on("session_shutdown", () => {
    life?.abort();
    life = undefined;
    pi.events.emit("zentui:variable", { key: KEY, text: undefined });
  });
}
