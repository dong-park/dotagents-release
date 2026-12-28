// node --test pi/test_auto_compact.mjs
// 압축 기준을 앞당기는 계산과, 하던 일을 중단하는 ctx.compact() 를 쓰지 않는지 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve: (spec, ctx, next) => (spec === "@earendil-works/pi-coding-agent" ? { url: "data:text/javascript,export const getAgentDir=()=>'/nonexistent';export class SettingsManager{getCompactionReserveTokens(){return 16384}}", shortCircuit: true } : next(spec, ctx)),
});
const { default: register, applyThreshold, reserveFor } = await import("./extensions/auto-compact.ts");
const { SettingsManager } = await import("@earendil-works/pi-coding-agent");

test("80% 기준이면 창의 20%를 남기고 압축을 시작한다", () => {
  assert.equal(reserveFor(16384, 1_000_000, 80), 200_000);
  assert.equal(reserveFor(16384, 200_000, 80), 40_000);
});

test("끄거나 창 크기를 모르면 pi 기본값이고, 기본값보다 늦추지 않는다", () => {
  assert.equal(reserveFor(16384, 1_000_000, null), 16384);
  assert.equal(reserveFor(16384, undefined, 80), 16384);
  assert.equal(reserveFor(16384, 100_000, 99), 16384);
});

test("두 번 걸어도 원래 값에서 계산하고, 바뀐 기준을 바로 쓴다", () => {
  class S { getCompactionReserveTokens() { return 100; } }
  let t = 80;
  assert.ok(applyThreshold(S.prototype, () => t));
  assert.ok(applyThreshold(S.prototype, () => t));
  assert.equal(new S().getCompactionReserveTokens({ contextWindow: 1000 }), 200);
  t = null;
  assert.equal(new S().getCompactionReserveTokens({ contextWindow: 1000 }), 100);
  assert.equal(applyThreshold({}), false);
});

test("확장은 pi 의 기준만 바꾸고 일을 중단하는 훅을 걸지 않는다", () => {
  const events = [];
  register({ on: (name) => events.push(name), registerCommand() {} });
  assert.deepEqual(events, []);
  assert.equal(new SettingsManager().getCompactionReserveTokens({ contextWindow: 1_000_000 }), 200_000);
  assert.doesNotMatch(readFileSync(new URL("./extensions/auto-compact.ts", import.meta.url), "utf8"), /ctx\.compact\(\{/);
});
