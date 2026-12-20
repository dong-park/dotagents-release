/**
 * auto-compact: 컨텍스트가 정한 퍼센트를 넘으면 턴이 끝날 때 압축한다.
 * /autocompact 80 으로 바꾸고, /autocompact off 로 끈다. pi 기본 자동 압축은 그대로 둔다.
 * 기준값은 ~/.pi/agent/auto-compact.json 에 둔다.
 * 공개 확장 기능(getContextUsage, compact, turn_end)만 쓴다. pi examples/extensions/trigger-compact.ts 와 같은 방식이다.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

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

export default function (pi: ExtensionAPI) {
  let compacting = false;

  const compact = (ctx: ExtensionContext, percent: number) => {
    compacting = true;
    if (ctx.hasUI) ctx.ui.notify(`컨텍스트 ${percent.toFixed(0)}% — 압축을 시작합니다`, "info");
    ctx.compact({
      onComplete: () => {
        compacting = false;
        if (ctx.hasUI) ctx.ui.notify("압축이 끝났습니다", "info");
      },
      onError: (error) => {
        compacting = false;
        if (ctx.hasUI) ctx.ui.notify(`압축 실패: ${error.message}`, "error");
      },
    });
  };

  pi.on("turn_end", (_event, ctx) => {
    const threshold = readThreshold();
    const percent = ctx.getContextUsage()?.percent;
    if (compacting || threshold === null || percent == null || percent < threshold) return;
    compact(ctx, percent);
  });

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
