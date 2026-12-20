/**
 * model-fallback: 역할로 띄운 pi 가 모델 한도에 걸리면 같은 역할의 다음 모델로 같은 일을 잇는다.
 *
 * AGENT_MODEL_ROLE 이 있을 때만 켠다. 역할과 모델 순서는 pi/model-roles.json 에 있다.
 * AGENT_MODEL_AUTHOR(provider/id)가 있으면 리뷰 역할은 그 모델과 같은 회사 모델을 건너뛴다.
 *
 * - 시작: 지금 모델이 한도에 걸려 있거나 작성 모델과 같은 회사면 역할의 다음 모델로 바꾼다.
 * - 한도 오류로 멈춤: 그 모델(계정 한도면 provider)을 해제 시각까지 적고, 다음 모델로 바꿔 대화를 잇는다.
 *   로그(~/.local/state/pi/model-fallback.log)와 화면에 「<모델> 한도 → <새 모델>」 한 줄을 남긴다.
 * - 쓸 모델이 없고 해제가 30분 안: 해제 뒤 잇는다. -p 는 그 자리에서 기다리고, 대화 화면은 그 시각에 이어 보낸다.
 * - 쓸 모델이 없고 해제가 멀다: 「쓸 모델 없음 …」 한 줄을 남기고 멈춘다. 부른 쪽이 「못 한 것」에 옮긴다.
 *   AGENT_MODEL_REPORT 파일이 주어졌으면 그 줄을 거기에도 적는다(q 러너의 검토).
 * - 한도가 아닌 오류: 아무것도 하지 않는다.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import * as core from "./core.mjs";

const GUARD = Symbol.for("pi/model-fallback");
const STASH = Symbol.for("pi/model-fallback:role");
const MARGIN_MS = 5_000;

export default function (pi: ExtensionAPI) {
  // 역할은 이 pi 에만 쓴다. 환경 변수에서 거둔다. 일꾼의 쉘에서 띄운 다른 pi 가 같은 역할을 물려받지 않는다.
  const g = globalThis as any;
  const env = process.env;
  const stash = (g[STASH] ??= { role: env.AGENT_MODEL_ROLE || undefined, author: env.AGENT_MODEL_AUTHOR || undefined, report: env.AGENT_MODEL_REPORT || undefined });
  delete env.AGENT_MODEL_ROLE;
  delete env.AGENT_MODEL_AUTHOR;
  delete env.AGENT_MODEL_REPORT;
  const role: string | undefined = stash.role;
  if (!role) return;
  // 자동으로 찾은 것과 -e 로 준 것이 함께 불려도 한 번만 건다. /reload 때는 다시 건다.
  if (g[GUARD]) return;
  g[GUARD] = true;
  const author: string | undefined = stash.author;
  let switches = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const say = (ctx: any, line: string) => {
    core.log(line);
    if (ctx.hasUI) ctx.ui.notify(line, "warning");
    else process.stderr.write(`${line}\n`);
  };
  // 쓸 모델이 없어 멈출 때. AGENT_MODEL_REPORT 가 있으면 그 파일에도 적는다. q 러너가 검토 카드에 옮긴다.
  const giveUp = (ctx: any, line: string) => {
    say(ctx, line);
    if (stash.report) { try { fs.writeFileSync(stash.report, JSON.stringify({ at: Date.now(), role, line }) + "\n"); } catch {} }
  };
  const config = (ctx: any) => {
    try { return core.loadRoles(); } catch (e: any) { say(ctx, `모델 이어 가기 꺼짐: ${e.message}`); return null; }
  };
  const available = (ctx: any) => (p: any) => {
    const m = ctx.modelRegistry.find(p.provider, p.id);
    return Boolean(m && ctx.modelRegistry.hasConfiguredAuth(m));
  };
  const choose = (ctx: any, cfg: any) => core.pick(role, { author, cfg, available: available(ctx) });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  async function use(ctx: any, spec: string) {
    const p = core.parseSpec(spec);
    const m = p && ctx.modelRegistry.find(p.provider, p.id);
    if (!m) return false;
    try { if ((await pi.setModel(m)) === false) return false; } catch { return false; }
    if (p.thinking) pi.setThinkingLevel(p.thinking as any);
    return true;
  }

  pi.on("session_start", async (_e, ctx: any) => {
    const cfg = config(ctx);
    if (!cfg || !ctx.model) return;
    const cur = core.parseSpec(`${ctx.model.provider}/${ctx.model.id}`);
    const lim = core.limitFor(cur, core.readLimits());
    const same = cfg.otherCompany.includes(role) && author && core.companyOf(cur) === core.companyOf(author);
    if (!lim && !same) return;
    let r = choose(ctx, cfg);
    if (r.wait && !ctx.hasUI) {
      say(ctx, core.waitLine(r));
      await sleep(r.wait.until - Date.now() + MARGIN_MS);
      r = choose(ctx, cfg);
    }
    if (r.model && (await use(ctx, r.model))) {
      say(ctx, lim ? core.fallbackLine(cur.ref, r.model, { role, limit: lim }) : `${cur.ref} 작성 모델과 같은 회사 → ${r.model} · ${role}`);
      return;
    }
    if (r.wait) say(ctx, core.waitLine(r));
    else giveUp(ctx, core.noneLine(r));
    // -p 로 돌면 한도 모델로 보내 봐야 같은 오류다. 「못 한 것」에 옮길 줄을 남기고 끝낸다.
    if (ctx.mode === "print" && !r.wait) process.exit(3);
  });

  pi.on("agent_before_settle", async (event: any, ctx: any) => {
    const last = event.context?.contextEntries?.at(-1);
    const msg = last?.sourceEntry?.message;
    if (msg?.role !== "assistant" || msg.stopReason !== "error") return;
    const cfg = config(ctx);
    if (!cfg) return;
    const limit = core.limitOf(msg.errorMessage, { holdMinutes: cfg.holdMinutes });
    if (!limit) return; // 한도가 아닌 오류는 모델을 바꾸지 않는다.
    const from = `${msg.provider}/${msg.model}`;
    core.markLimit(from, limit);
    if (switches > (cfg.roles[role]?.length ?? 0) + 2) return;
    let r = choose(ctx, cfg);
    if (r.wait) {
      say(ctx, core.waitLine(r));
      if (ctx.hasUI) {
        // 대화 화면은 기다리는 동안 멈춤 키를 받아야 한다. 그 시각에 모델을 바꾸고 이어 보낸다. 사이에 사람이 말하면 그만둔다.
        clearTimeout(timer);
        timer = setTimeout(async () => {
          timer = undefined;
          try {
            if (!ctx.isIdle()) return;
            const r2 = choose(ctx, cfg);
            if (!r2.model || !(await use(ctx, r2.model))) return giveUp(ctx, r2.model ? `${r2.model} 로 바꾸지 못했다` : core.noneLine(r2));
            switches++;
            say(ctx, core.fallbackLine(from, r2.model, { role, limit }));
            pi.sendUserMessage("모델 한도가 풀렸다. 멈춘 데서 이어서 한다.");
          } catch {}
        }, r.wait.until - Date.now() + MARGIN_MS);
        return;
      }
      await sleep(r.wait.until - Date.now() + MARGIN_MS);
      r = choose(ctx, cfg);
    }
    if (!r.model) return giveUp(ctx, core.noneLine(r));
    if (!(await use(ctx, r.model))) return giveUp(ctx, `${r.model} 로 바꾸지 못했다 · ${core.noneLine(r)}`);
    switches++;
    say(ctx, core.fallbackLine(from, r.model, { role, limit }));
    // 한도 오류 응답을 맥락에서 빼고, 같은 대화를 새 모델로 잇는다.
    return { entries: [...event.entries, { type: "context_edit", targetId: last.sourceEntry.id, replacement: null }], continue: true };
  });

  pi.on("input", async () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
  });
  pi.on("session_shutdown", async () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    g[GUARD] = false;
  });
}
