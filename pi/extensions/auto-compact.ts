/**
 * auto-compact: 컨텍스트가 정한 퍼센트를 넘으면 압축하고, 하던 일을 이어서 한다.
 * /autocompact 80 으로 바꾸고, /autocompact off 로 끄면 pi 기본 기준으로 돌아간다.
 * 기준값은 ~/.pi/agent/auto-compact.json 에 둔다.
 * ctx.compact() 는 하던 일을 중단하고 다시 시작하지 않는다. 그래서 pi 기본 자동 압축의 시작 기준(reserveTokens)만 앞당긴다.
 * 기본 압축은 도구 실행과 다음 응답 사이에 돌고 같은 일을 이어 간다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const FILE = join(getAgentDir(), "auto-compact.json");
const DEFAULT = 80;

function readThreshold(): number | null {
  try {
    const t = JSON.parse(readFileSync(FILE, "utf8")).threshold;
    return t === null || t === "off" ? null : Number.isFinite(t) ? t : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function reserveFor(base: number, contextWindow: number | undefined, threshold: number | null): number {
  if (threshold === null || !contextWindow) return base;
  return Math.max(base, Math.ceil(contextWindow * (1 - threshold / 100)));
}

// /reload 로 확장을 다시 읽어도 원래 함수를 한 번만 감싼다.
const ORIGINAL = Symbol.for("dotagents.auto-compact.reserveTokens");

export function applyThreshold(proto: any, read: () => number | null = readThreshold): boolean {
  const original = proto?.[ORIGINAL] ?? proto?.getCompactionReserveTokens;
  if (typeof original !== "function") return false;
  proto[ORIGINAL] = original;
  proto.getCompactionReserveTokens = function (model?: { contextWindow?: number }) {
    return reserveFor(original.call(this, model), model?.contextWindow, read());
  };
  return true;
}

export default function (pi: ExtensionAPI) {
  if (!applyThreshold(SettingsManager.prototype)) {
    pi.on("session_start", (_event, ctx) => {
      if (ctx.hasUI) ctx.ui.notify("auto-compact: 이 pi 버전에서는 압축 기준을 바꾸지 못합니다. pi 기본 기준으로 압축합니다.", "warning");
    });
  }

  pi.registerCommand("autocompact", {
    description: "자동 압축 기준 퍼센트: /autocompact 80, /autocompact off",
    handler: async (args, ctx) => {
      const arg = args.trim().replace(/%$/, "");
      const percent = ctx.getContextUsage()?.percent;
      const now = percent == null ? "" : ` 지금 ${percent.toFixed(1)}%.`;
      if (!arg) {
        const t = readThreshold();
        ctx.ui.notify(t === null ? `자동 압축 기준: 꺼짐. pi 기본 압축만 동작합니다.${now}` : `자동 압축 기준: ${t}%.${now}`, "info");
        return;
      }
      let threshold: number | null;
      if (arg === "off") threshold = null;
      else {
        threshold = Number(arg);
        if (!Number.isInteger(threshold) || threshold < 20 || threshold > 99) {
          ctx.ui.notify("20~99 사이 숫자나 off 를 적어 주세요. 예: /autocompact 80", "warning");
          return;
        }
      }
      writeFileSync(FILE, `${JSON.stringify({ threshold }, null, 2)}\n`);
      ctx.ui.notify(threshold === null ? "자동 압축 기준을 껐습니다. pi 기본 압축만 동작합니다." : `자동 압축 기준을 ${threshold}%로 정했습니다.${now}`, "info");
    },
  });
}
