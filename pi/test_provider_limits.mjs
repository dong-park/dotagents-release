// node --test pi/test_provider_limits.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatWindows,
  parseAnthropicHeaders,
  parseXaiBilling,
  parseXaiHeaders,
  parseAnthropicUsage,
  parseCodexUsage,
  parseOpencodeGoUsage,
  pickWindows,
  segment,
  untilText,
  windowLabel,
} from "./extensions/provider-limits.ts";

const NOW = Date.parse("2026-11-19T00:00:00Z");

test("anthropic 응답 헤더에서 5h·7d 창을 읽는다", () => {
  // 실제 응답 헤더 모양. 5h 헤더가 없는 응답도 있다.
  const ws = parseAnthropicHeaders({
    "anthropic-ratelimit-unified-7d-utilization": "0.6",
    "anthropic-ratelimit-unified-7d-reset": "1795478400",
    "anthropic-ratelimit-unified-status": "allowed",
  });
  assert.deepEqual(ws, [{ label: "7d", used: 60, resetAt: 1795478400000 }]);
  assert.deepEqual(parseAnthropicHeaders({ "content-type": "text/event-stream" }), []);
});

test("xai 주간 풀을 읽는다", () => {
  const ws = parseXaiBilling({
    config: {
      creditUsagePercent: 14,
      currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-11-25T00:00:00Z" },
      productUsage: [{ product: "Api", usagePercent: 4 }],
    },
  });
  assert.equal(ws[0].label, "wk");
  assert.equal(ws[0].used, 14);
  assert.equal(formatWindows(ws, NOW), "\u2591\u2591\u2591  wk 14% \u21bb6d");
  assert.deepEqual(parseXaiBilling({}), []);
});

test("xai 응답 헤더에서 분당 토큰·요청 쓴 량을 읽는다", () => {
  const ws = parseXaiHeaders({
    "x-ratelimit-limit-tokens": "53000000",
    "x-ratelimit-remaining-tokens": "51938614",
    "x-ratelimit-limit-requests": "8300",
    "x-ratelimit-remaining-requests": "8291",
  }, NOW);
  assert.equal(ws[0].label, "tpm");
  assert.equal(Math.round(ws[0].used), 2);
  assert.equal(ws[0].resetAt, undefined);
  assert.equal(formatWindows(ws, NOW), "\u2591\u2591\u2591  tpm 2%");
  const limited = parseXaiHeaders({
    "x-ratelimit-limit-tokens": "100",
    "x-ratelimit-remaining-tokens": "4",
    "x-ratelimit-reset-tokens": "90",
    "x-ratelimit-limit-requests": "100",
    "x-ratelimit-remaining-requests": "10",
  }, NOW);
  assert.equal(formatWindows(limited, NOW), "\u2588\u2588\u2588|\u2588\u2588\u2588  tpm 96% \u21bb2m \u00b7 rpm 90%");
  assert.deepEqual(parseXaiHeaders({ "content-type": "text/event-stream" }, NOW), []);
});

test("anthropic 사용량 주소 응답을 읽는다", () => {
  const ws = parseAnthropicUsage({
    five_hour: null,
    seven_day: { utilization: 61.0, resets_at: "2026-11-24T00:00:00.323886+00:00" },
  });
  assert.equal(ws.length, 1);
  assert.equal(ws[0].label, "7d");
  assert.equal(ws[0].used, 61);
  assert.equal(formatWindows(ws, NOW), "██░  7d 61% ↻5d");
});

test("codex 사용량 응답은 창 길이로 이름을 붙인다", () => {
  const ws = parseCodexUsage({
    rate_limit: {
      primary_window: { used_percent: 22, limit_window_seconds: 18000, reset_at: NOW / 1000 + 7200 },
      secondary_window: { used_percent: 53, limit_window_seconds: 604800, reset_at: NOW / 1000 + 86400 * 3 },
    },
  });
  // 7d 53% 는 50% 를 넘어 급한 창으로 펼쳐진다.
  assert.equal(formatWindows(ws, NOW), "██░  7d 53% ↻3d");
  // 주간 창만 primary 로 오는 계정도 있다.
  const pro = parseCodexUsage({ rate_limit: { primary_window: { used_percent: 22, limit_window_seconds: 604800 }, secondary_window: null } });
  assert.deepEqual(pro, [{ label: "7d", used: 22, resetAt: undefined }]);
});

test("50% 를 넘은 창만 펼치고 초기화까지 남은 시간을 붙인다", () => {
  const ws = [
    { label: "5h", used: 96, resetAt: NOW + 30 * 60000 },
    { label: "7d", used: 79, resetAt: NOW + 3 * 86400000 },
  ];
  // 7d 79% 도 50% 를 넘어 함께 보인다.
  assert.equal(formatWindows(ws, NOW), "███|██░  5h 96% ↻30m · 7d 79% ↻3d");
});

test("급한 창이 없으면 기본 창 하나만 보여 준다", () => {
  const ws = [
    { label: "5h", used: 22 },
    { label: "7d", used: 38 },
    { label: "mo", used: 12 },
  ];
  assert.equal(formatWindows(ws, NOW), "█░░  5h 22%");
  assert.deepEqual(pickWindows(ws), [ws[0]]);
});

test("급한 창이 둘이면 둘 다 보여 준다", () => {
  const ws = [
    { label: "5h", used: 96, resetAt: NOW + 30 * 60000 },
    { label: "7d", used: 88 },
    { label: "mo", used: 12 },
  ];
  assert.equal(formatWindows(ws, NOW), "███|███  5h 96% ↻30m · 7d 88%");
});

test("창마다 세 칸짜리 구간을 주고 | 로 잇는다", () => {
  assert.equal(segment(0), "░░░");
  assert.equal(segment(62), "██░");
  assert.equal(segment(100), "███");
  assert.equal(segment(140), "███");
  assert.equal(formatWindows([{ label: "mo", used: 12 }], NOW), "░░░  mo 12%");
});

test("opencode go 사용량 응답의 세 창을 읽는다", () => {
  const ws = parseOpencodeGoUsage({
    usage: {
      rolling: { status: "ok", percent: 0, resetsAt: "2026-11-19T02:00:00Z" },
      weekly: { status: "ok", percent: 4, resetsAt: "2026-11-19T01:00:00Z" },
      monthly: { status: "rate-limited", percent: 100, resetsAt: "2026-11-28T00:00:00Z" },
    },
  });
  assert.equal(formatWindows(ws, NOW), "███  mo 100% ↻9d");
});

test("모르는 응답 모양이면 빈 목록이다", () => {
  for (const f of [parseAnthropicUsage, parseCodexUsage, parseOpencodeGoUsage]) {
    assert.deepEqual(f(null), []);
    assert.deepEqual(f({ error: { message: "x" } }), []);
  }
});

test("창 이름과 남은 시간", () => {
  assert.equal(windowLabel(18000), "5h");
  assert.equal(windowLabel(604800), "7d");
  assert.equal(untilText(NOW + 30 * 60000, NOW), "30m");
  assert.equal(untilText(NOW - 1000, NOW), "0m");
});

// ── 세션 수명: -p 와 /new·/reload 뒤에 낡은 ctx 를 쓰지 않는다 ──

const STALE = "This extension ctx is stale after session replacement or reload.";
const USAGE = { five_hour: { utilization: 22 } };

/** pi 가 확장에 주는 것과 같은 꼴. invalidate 뒤에는 pi.events 와 ctx 가 던진다. */
function fakePi() {
  const handlers = {};
  const emitted = [];
  const statuses = [];
  const api = { stale: false };
  const pi = {
    on: (name, fn) => (handlers[name] ??= []).push(fn),
    events: {
      emit: (channel, data) => {
        if (api.stale) throw new Error(STALE);
        emitted.push([channel, data]);
      },
    },
  };
  const ctx = (hasUI, life = api) => {
    const check = () => {
      if (life.stale) throw new Error(STALE);
    };
    return {
      get hasUI() { check(); return hasUI; },
      get ui() { check(); return { setStatus: (_k, text) => statuses.push(text) }; },
      get model() { check(); return { provider: "anthropic" }; },
      get modelRegistry() { check(); return { getApiKeyForProvider: async () => "key" }; },
    };
  };
  const fire = (name, c, e = {}) => (handlers[name] ?? []).forEach((fn) => fn(e, c));
  return { pi, ctx, fire, emitted, statuses, api };
}

/** fetch 를 손으로 끝내는 가짜. abort 되면 AbortError 로 거절한다. */
function fakeFetch() {
  const calls = [];
  const fetch = (url, init = {}) =>
    new Promise((resolve, reject) => {
      const call = {
        url,
        signal: init.signal,
        resolve: (body) => resolve({ ok: true, json: async () => body }),
      };
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      calls.push(call);
    });
  return { fetch, calls };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

async function withExtension(fn) {
  const { default: ext } = await import("./extensions/provider-limits.ts");
  const realFetch = globalThis.fetch;
  const rejections = [];
  const onRejection = (err) => rejections.push(err);
  process.on("unhandledRejection", onRejection);
  const f = fakeFetch();
  globalThis.fetch = f.fetch;
  try {
    const p = fakePi();
    ext(p.pi);
    await fn({ ...p, calls: f.calls });
    await settle();
  } finally {
    globalThis.fetch = realFetch;
    process.off("unhandledRejection", onRejection);
  }
  assert.deepEqual(rejections.map(String), []);
}

test("대화형: 세션을 열면 사용량을 불러 상태줄에 쓴다", async () => {
  await withExtension(async ({ ctx, fire, calls, statuses }) => {
    fire("session_start", ctx(true));
    await settle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.anthropic.com/api/oauth/usage");
    calls[0].resolve(USAGE);
    await settle();
    assert.deepEqual(statuses, [formatWindows(parseAnthropicUsage(USAGE))]);
  });
});

test("-p(UI 없음): 사용량 주소를 부르지 않고 아무것도 쓰지 않는다", async () => {
  await withExtension(async ({ ctx, fire, calls, statuses, emitted }) => {
    const c = ctx(false);
    fire("session_start", c);
    fire("model_select", c);
    fire("agent_end", c);
    fire("after_provider_response", c, {
      headers: { "anthropic-ratelimit-unified-5h-utilization": "0.3" },
    });
    await settle();
    assert.equal(calls.length, 0);
    assert.deepEqual(statuses, []);
    assert.deepEqual(emitted, []);
  });
});

test("세션이 닫힌 뒤 fetch 가 끝나도 emit 도 예외도 없고 fetch 는 끊긴다", async () => {
  await withExtension(async ({ ctx, fire, calls, statuses, emitted, api }) => {
    fire("session_start", ctx(true));
    await settle();
    assert.equal(calls.length, 1);
    fire("session_shutdown", ctx(true));
    const before = emitted.length;
    api.stale = true; // pi 는 session_shutdown 뒤 확장 ctx 를 무효로 만든다.
    assert.equal(calls[0].signal?.aborted, true);
    calls[0].resolve(USAGE);
    await settle();
    assert.equal(emitted.length, before);
    assert.deepEqual(statuses, []);
  });
});

test("/new 뒤 같은 확장이 다시 열려도 앞 세션의 fetch 는 쓰지 않고 새 세션 상태줄은 돈다", async () => {
  await withExtension(async ({ ctx, fire, calls, statuses }) => {
    const old = { stale: false };
    fire("session_start", ctx(true, old));
    await settle();
    fire("session_shutdown", ctx(true, old));
    old.stale = true;
    fire("session_start", ctx(true));
    await settle();
    assert.equal(calls.length, 2);
    calls[0].resolve({ five_hour: { utilization: 99 } });
    calls[1].resolve(USAGE);
    await settle();
    assert.deepEqual(statuses, [formatWindows(parseAnthropicUsage(USAGE))]);
  });
});
