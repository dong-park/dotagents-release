// node --test pi/test_quote_copy.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

// 확장이 가져오는 pi 패키지를 전역 설치본에서 찾게 한다.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      import { execSync } from "node:child_process";
      import { pathToFileURL } from "node:url";
      const parentURL = pathToFileURL(execSync("npm root -g").toString().trim() + "/@earendil-works/pi-coding-agent/dist/index.js").href;
      export async function resolve(spec, ctx, next) {
        return spec.startsWith("@earendil-works/") ? next(spec, { ...ctx, parentURL }) : next(spec, ctx);
      }`),
);
const { quoteAt } = await import("./extensions/quote-copy.ts");
const { Markdown } = await import("@earendil-works/pi-tui");

const same = (s) => s;
const theme = Object.fromEntries(
  ["heading", "link", "linkUrl", "code", "codeBlock", "codeBlockBorder", "quote", "quoteBorder", "hr", "listBullet", "bold", "italic", "strikethrough", "underline"].map((k) => [k, same]),
);

// 그린 줄마다 [보이는 글, 그 줄을 눌렀을 때 복사할 글]을 준다.
function rows(text, width = 80) {
  const md = new Markdown(text, 1, 0, theme);
  return md.render(width).map((line, i) => [line.trim(), quoteAt(md, i)]);
}

test("인용의 모든 줄은 기호를 뺀 블록 전체를 준다. 밖의 줄은 주지 않는다", () => {
  const quote = "[배포]\n1. 하나\n2. **둘**\n\n끝줄";
  const out = rows(`앞 글\n\n${quote.split("\n").map((l) => `> ${l}`.trim()).join("\n")}\n\n뒤 글`);
  for (const [line, copied] of out) assert.equal(copied, line.startsWith("│") ? quote : undefined, line);
  assert.equal(out.filter(([, copied]) => copied).length, 5);
});

test("폭이 좁아 꺾인 줄도 원래 한 줄로 준다", () => {
  const long = "입고 예정일이 없는 상품을 물으면 재입고 알림을 안내합니다";
  const out = rows(`> ${long}`, 24);
  assert.ok(out.length > 1);
  for (const [, copied] of out) assert.equal(copied, long);
});

test("표의 세로줄은 인용이 아니다", () => {
  for (const [, copied] of rows("| 표 | 값 |\n|---|---|\n| 가 | 나 |")) assert.equal(copied, undefined);
});

test("인용 둘은 따로 준다. 바로 뒤 빈 줄은 인용이 아니다", () => {
  const out = rows("> 첫째\n\n## 제목\n> 둘째\n\n---");
  assert.deepEqual(out.map(([, copied]) => copied).filter(Boolean), ["첫째", "둘째"]);
  assert.equal(out[1][1], undefined);
});

test("파싱 결과가 메모리에서 지워진 뒤에도 준다", () => {
  const md = new Markdown("앞 글\n\n> 인용", 1, 0, theme);
  md.render(80);
  md.cachedTokens = undefined;
  assert.equal(quoteAt(md, 2), "인용");
});
