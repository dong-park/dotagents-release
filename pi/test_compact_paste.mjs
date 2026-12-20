// node --test pi/test_compact_paste.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

// 확장이 가져오는 pi 패키지를 전역 설치본에서 찾게 한다.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      import { execSync } from "node:child_process";
      import { pathToFileURL } from "node:url";
      const root = execSync("npm root -g").toString().trim();
      export async function resolve(spec, ctx, next) {
        if (spec === "@earendil-works/pi-coding-agent")
          return next(pathToFileURL(root + "/@earendil-works/pi-coding-agent/dist/index.js").href, ctx);
        return next(spec, ctx);
      }`),
);
const { compactForDisplay } = await import("./extensions/compact-paste.ts");

test("이미지 경로를 메시지 안 순서대로 [Image #n] 으로 바꾼다", () => {
  const text =
    "/var/folders/cd/w9sfdtrd3zddc_8pdhz52g2w0000gn/T/rex-clipboard-59A1D2FB.png 이거랑 ~/Desktop/a\\ b.JPG 비교해줘";
  assert.equal(compactForDisplay(text, new Map()), "[Image #1] 이거랑 [Image #2] 비교해줘");
});

test("따옴표 경로와 file URL 도 바꾼다", () => {
  assert.equal(compactForDisplay("'/tmp/a b.png' file:///tmp/c.webp", new Map()), "[Image #1] [Image #2]");
});

test("이미지가 아닌 경로와 확장자만 비슷한 글은 그대로 둔다", () => {
  const text = "/tmp/a.pngx 와 /tmp/b.ts, image.png 는 그대로";
  assert.equal(compactForDisplay(text, new Map()), text);
});

test("접어 붙였던 글은 입력창의 표시로 되돌린다", () => {
  const content = "첫 줄\n둘째 줄\n셋째 줄\n넷째 줄";
  const labels = new Map([[content, "[paste #1 +4 lines]"]]);
  assert.equal(compactForDisplay(`앞\n${content}\n뒤`, labels), "앞\n[paste #1 +4 lines]\n뒤");
});
