// node --test pi/test_rich_answer.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { evict, KEEP_BYTES, patchEviction } from "./extensions/rich-answer/evict.ts";
import { cells, compareCards, drawCompare, headings, parseCompare, richAnswer } from "./extensions/rich-answer/render.ts";

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const LONG =
  "이번 한도는 보조 한도로 보입니다. 시간당 한도는 4516번이 남아 있었습니다. 그런데도 Actions 쪽 호출만 막혔습니다. 짧은 시간에 같은 계정으로 호출이 몰리면 GitHub이 잠깐 막습니다.";

test("굵은 글 한 줄 제목에 막대를 붙이고 앞뒤에 빈 줄을 둔다", () => {
  const out = headings("앞 문단입니다.\n**막혔을 때 쓰는 방법**\n1. 결과를 본다");
  assert.equal(out, "앞 문단입니다.\n\n## ▍막혔을 때 쓰는 방법\n\n1. 결과를 본다");
});

test("콜론으로 끝나는 굵은 줄도 제목이다", () => {
  assert.match(headings("**막혔을 때:**\n- 하나"), /^## ▍막혔을 때\n/);
});

test("긴 줄은 끊지 않는다. 줄바꿈은 터미널 폭에 맡긴다", () => {
  assert.equal(richAnswer(LONG, 200, false), LONG);
});

test("굵게 쓴 문장은 제목으로 바꾸지 않는다", () => {
  const md = "**이 영상의 핵심은 야망을 줄이지 않고도 마음의 여유를 가질 수 있다는 것이야.**";
  assert.equal(headings(md), md);
});

test("마크다운 제목은 단계와 상관없이 ## ▍ 제목이 된다", () => {
  assert.equal(headings("### 4. 아직 원하는 결과"), "## ▍4. 아직 원하는 결과");
  assert.equal(headings("# 큰 제목"), "## ▍큰 제목");
});

test("코드 블록 안의 # 줄과 굵은 줄은 그대로 둔다", () => {
  const md = "```sh\n# 주석\n**x**\n```";
  assert.equal(headings(md), md);
});

const COMPARE = ["```compare", "결핍 중심의 성장 | 가능성 중심의 성장", "현재의 나에 대한 불만 | 현재의 나를 인정", "목표 달성 | 새로운 가능성 발견", "!다시 불만족 | +성취를 인정하고 다음 도전", "```"].join("\n");

test("compare 블록을 읽는다: 첫 줄은 칸 제목, ! 는 나쁜 칸, + 는 좋은 칸", () => {
  const c = parseCompare(COMPARE.split("\n").slice(1, -1).join("\n"));
  assert.deepEqual(c.heads, ["결핍 중심의 성장", "가능성 중심의 성장"]);
  assert.deepEqual(c.rows[2], [
    { text: "다시 불만족", tone: "bad" },
    { text: "성취를 인정하고 다음 도전", tone: "good" },
  ]);
});

test("칸이 하나뿐이거나 넷 이상이면 읽지 않는다", () => {
  assert.equal(parseCompare("하나\n둘"), null);
  assert.equal(parseCompare("a|b|c|d\n1|2|3|4"), null);
});

test("넓은 창에서는 두 칸을 나란히 그리고 줄마다 폭이 같다", () => {
  const lines = drawCompare(parseCompare(COMPARE.split("\n").slice(1, -1).join("\n")), 120);
  const widths = new Set(lines.map(cells));
  assert.equal(widths.size, 1);
  assert.ok([...widths][0] <= 76);
  assert.ok(lines[0].startsWith("╭") && lines.at(-1).startsWith("╰"));
  assert.ok(lines.some((l) => l.includes("다시 불만족") && l.includes("성취를 인정하고 다음 도전")));
  assert.ok(lines.some((l) => l.includes("↓")));
});

test("좁은 창에서는 칸마다 상자를 위아래로 쌓는다", () => {
  const lines = drawCompare(parseCompare(COMPARE.split("\n").slice(1, -1).join("\n")), 36);
  assert.equal(lines.filter((l) => l.startsWith("╭")).length, 2);
  for (const l of lines) assert.ok(cells(l) <= 36, l);
});

test("답이 오는 중에는 compare 블록을 그대로 두고, 다 오면 카드로 바꾼다", () => {
  assert.ok(richAnswer(COMPARE, 100, true).includes("```compare"));
  const done = richAnswer(COMPARE, 100, false);
  assert.ok(!done.includes("```compare"));
  assert.ok(done.includes("`╭"));
});

test("읽지 못한 compare 블록은 그대로 둔다", () => {
  const md = "```compare\n한 줄뿐\n```";
  assert.equal(compareCards(md, 100), md);
});

// pi 가 깔려 있으면 실제 마크다운 렌더러로 그려 본다.
const root = (() => {
  try {
    return join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/components/markdown.js");
  } catch {
    return "";
  }
})();

test("pi 마크다운 렌더러로 그리면 제목과 카드가 그대로 나온다", { skip: !existsSync(root) && "pi-tui 없음" }, async () => {
  const { Markdown } = await import(root);
  const theme = new Proxy({}, { get: () => (s) => s });
  const md = richAnswer(`앞 문단.\n**막혔을 때 쓰는 방법**\n1. ${LONG}\n\n${COMPARE}`, 150, false);
  const lines = new Markdown(md, 0, 0, theme).render(150).map((l) => strip(l).trimEnd());
  const head = lines.findIndex((l) => l.includes("▍막혔을 때 쓰는 방법"));
  assert.ok(head > 0 && lines[head - 1] === "" && lines[head + 1] === "", lines.slice(0, 6).join("\n"));
  assert.ok(lines[head + 2].startsWith("1. "), lines[head + 2]);
  const card = lines.filter((l) => /^[╭│╰]/.test(l));
  assert.ok(card.length >= 7, lines.join("\n"));
  assert.equal(new Set(card.map(cells)).size, 1, card.join("\n"));
});

import { ACTIONS, hit, isLatest, promptBefore, replyBefore } from "./extensions/rich-answer/actions.ts";

const msg = (id, role, content) => ({ type: "message", id, message: { role, content } });
const act = (id) => ({ type: "custom", id, customType: ACTIONS });
const BRANCH = [
  msg("u1", "user", [{ type: "text", text: "첫 질문" }]),
  msg("a1", "assistant", [{ type: "thinking", thinking: "..." }, { type: "text", text: "첫 답" }]),
  act("b1"),
  msg("u2", "user", [{ type: "text", text: "둘째 질문" }, { type: "image", data: "AAA", mimeType: "image/png" }]),
  msg("a2", "assistant", [{ type: "text", text: "찾아볼게요." }, { type: "toolCall", name: "read" }]),
  { type: "message", id: "t1", message: { role: "toolResult", content: [{ type: "text", text: "파일 내용" }] } },
  msg("a3", "assistant", [{ type: "text", text: "둘째 답" }]),
  act("b2"),
];

test("버튼 줄은 마지막 답에만 보인다", () => {
  assert.equal(isLatest(BRANCH, "b1"), false);
  assert.equal(isLatest(BRANCH, "b2"), true);
  assert.equal(isLatest(BRANCH, "없음"), false);
});

test("복사는 그 사용자 메시지 뒤 답 글을 모두 잇고, 도구 결과와 생각은 뺀다", () => {
  assert.equal(replyBefore(BRANCH, "b2"), "찾아볼게요.\n\n둘째 답");
  assert.equal(replyBefore(BRANCH, "b1"), "첫 답");
});

test("다시는 바로 앞 사용자 메시지를 글과 그림 그대로 보낸다", () => {
  assert.deepEqual(promptBefore(BRANCH, "b2"), [{ type: "text", text: "둘째 질문" }, { type: "image", data: "AAA", mimeType: "image/png" }]);
});

test("누른 칸으로 버튼을 가른다", () => {
  const buttons = [{ key: "copy", label: "⧉ 복사" }, { key: "retry", label: "↻ 다시" }];
  // " ⧉ 복사   ↻ 다시" — 복사는 1~6칸, 다시는 10~15칸이다.
  assert.equal(hit(buttons, 1, 0, cells), null);
  assert.equal(hit(buttons, 1, 1, cells), "copy");
  assert.equal(hit(buttons, 1, 6, cells), "copy");
  assert.equal(hit(buttons, 1, 8, cells), null);
  assert.equal(hit(buttons, 1, 10, cells), "retry");
  assert.equal(hit(buttons, 1, 15, cells), "retry");
  assert.equal(hit(buttons, 1, 16, cells), null);
});

import { media, youtubeId, youtubeIds } from "./extensions/rich-answer/media.ts";

const IMG = ["\x1b_Ga=T,f=100;AAAA\x1b\\", "", "", ""];
const fakeDeps = (videos = {}) => ({
  image: (path, cols) => (path.endsWith(".png") ? IMG.slice(0, cols > 30 ? 4 : 3) : null),
  video: (id) => videos[id] ?? null,
  exists: (p) => !p.includes("없는"),
});

test("유튜브 주소에서 영상 id 를 꺼낸다", () => {
  assert.equal(youtubeId("https://www.youtube.com/watch?v=9W88uwMGuwo"), "9W88uwMGuwo");
  assert.equal(youtubeId("https://youtu.be/9W88uwMGuwo?t=3"), "9W88uwMGuwo");
  assert.equal(youtubeId("https://www.youtube.com/shorts/9W88uwMGuwo"), "9W88uwMGuwo");
  assert.equal(youtubeId("https://example.com/watch?v=9W88uwMGuwo"), null);
  assert.deepEqual(youtubeIds("a https://youtu.be/9W88uwMGuwo b https://www.youtube.com/watch?v=9W88uwMGuwo"), ["9W88uwMGuwo"]);
});

test("한 줄에 따로 쓴 그림을 그 자리에 그리고, 아래에 설명과 크게 보기 링크를 둔다", () => {
  const out = media("앞 문단.\n\n![역량과 기회의 격차](/tmp/gap.png)\n\n뒤 문단.", 100, fakeDeps());
  const lines = out.split("\n");
  const at = lines.findIndex((l) => l.startsWith("\u00a0`\x1b_G"));
  assert.ok(at > 0);
  assert.equal(lines[at + 1], "\u00a0  ");
  assert.ok(out.includes("역량과 기회의 격차 · [크게 보기](<file:///tmp/gap.png>)"));
  assert.ok(out.indexOf("앞 문단") < at && out.includes("뒤 문단."));
});

test("공백이 든 경로는 <> 로 감싼 그림도 그리고, 크게 보기 링크도 공백을 그대로 둔 <> 주소로 쓴다", () => {
  for (const md of ["![격차](</tmp/rex 시험/gap.png>)", "![격차](<file:///tmp/rex 시험/gap.png>)"]) {
    const out = media(md, 100, fakeDeps());
    assert.ok(out.includes("\x1b_G"), md);
    assert.ok(out.includes("[크게 보기](<file:///tmp/rex 시험/gap.png>)"), md);
  }
});

test("그림과 설명 사이에 빈 줄 하나를 더 둔다. 비율대로 그리는 터미널에서 그림 끝이 설명을 덮지 않는다", () => {
  const lines = media("![격차](/tmp/gap.png)", 100, fakeDeps()).split("\n");
  const at = lines.findIndex((l) => l.startsWith("\u00a0`\x1b_G"));
  const cap = lines.findIndex((l) => l.includes("크게 보기"));
  assert.equal(cap - at, 5);
  assert.equal(lines[cap - 1], "\u00a0  ");
});

test("문장 속 그림, 없는 파일, 그리지 못하는 그림은 그대로 둔다", () => {
  for (const md of ["설명 ![a](/tmp/gap.png) 끝", "![a](/tmp/없는.png)", "![a](/tmp/gap.svg)", "![a](https://x.com/a.png)"]) {
    assert.equal(media(md, 100, fakeDeps()), md);
  }
});

test("받아 둔 영상은 썸네일 오른쪽에 제목·채널·링크를 둔다", () => {
  const url = "https://www.youtube.com/watch?v=9W88uwMGuwo";
  const out = media(`영상:\n${url}\n끝`, 100, fakeDeps({ "9W88uwMGuwo": { title: "If You're Stressed", author: "TEDx Talks", png: "/tmp/t.png" } }));
  const rows = out.split("\n");
  const at = rows.findIndex((l) => l.startsWith("\u00a0`\x1b_G"));
  assert.ok(rows[at + 1].includes("**If You're Stressed**"));
  assert.ok(rows[at + 1].startsWith("\u00a0".repeat(26)));
  assert.ok(rows[at + 2].includes("TEDx Talks"));
  assert.ok(rows[at + 3].includes(`[원본 영상 ↗](${url})`));
});

test("아직 못 받은 영상은 제목 없는 글 카드다. 문장 속 주소는 그대로 둔다", () => {
  const url = "https://youtu.be/9W88uwMGuwo";
  assert.ok(media(url, 100, fakeDeps()).includes(`▶ **YouTube 영상**`));
  assert.ok(media(`- [영상](${url})`, 100, fakeDeps()).includes("원본 영상 ↗"));
  const inline = `이 영상 ${url} 을 봐`;
  assert.equal(media(inline, 100, fakeDeps()), inline);
});

test("코드 블록 안의 그림 줄과 주소는 그대로 둔다", () => {
  const md = "```\n![a](/tmp/gap.png)\nhttps://youtu.be/9W88uwMGuwo\n```";
  assert.equal(media(md, 100, fakeDeps()), md);
});

test("pi 렌더러에서 그림 줄은 제자리에 남고 그림 높이만큼 줄을 비운다", { skip: !existsSync(root) && "pi-tui 없음" }, async () => {
  const { Markdown } = await import(root);
  const theme = new Proxy({}, { get: () => (s) => s });
  const md = richAnswer("앞 문단.\n\n![격차](/tmp/gap.png)\n\n뒤 문단.", 120, false, undefined, (m, w) => media(m, w, fakeDeps()));
  const lines = new Markdown(md, 0, 0, theme).render(120);
  const at = lines.findIndex((l) => l.includes("\x1b_G"));
  const after = lines.findIndex((l) => l.includes("뒤 문단"));
  assert.ok(at > 0 && after - at >= 4, lines.map((l) => JSON.stringify(l.slice(0, 30))).join("\n"));
  assert.ok(lines.some((l) => l.includes("크게 보기")));
});

// pi-tui 의 encodeKitty 와 같은 꼴이다. 4096자마다 조각을 나누고 조각마다 \x1b_G 로 시작한다.
function kittyLine(bytes) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let data = "";
  for (let i = 0, x = 7; i < bytes; i++) data += abc[(x = (x * 1103515245 + 12345) >>> 0) >>> 26];
  const chunks = [];
  for (let at = 0; at < data.length; at += 4096) {
    const last = at + 4096 >= data.length;
    chunks.push(`\x1b_G${at === 0 ? "a=T,f=100,q=2,C=1,c=60,r=20,i=7," : ""}m=${last ? 0 : 1};${data.slice(at, at + 4096)}\x1b\\`);
  }
  return chunks.join("");
}

test("kitty 그림 줄은 코드 조각으로 감싼다. 마크다운이 그림 자료 속 _ 를 강조 기호로 읽지 않는다", () => {
  const out = media("![a](/tmp/gap.png)", 100, fakeDeps());
  assert.ok(out.split("\n").includes(`\u00a0\`${IMG[0]}\`  `), JSON.stringify(out));
});

test("pi 렌더러가 4MB 그림 줄이 든 답을 1초 안에 그리고 그림 줄을 그대로 낸다", { skip: !existsSync(root) && "pi-tui 없음" }, async () => {
  const { Markdown } = await import(root);
  const theme = new Proxy({}, { get: () => (s) => s });
  const line = kittyLine(4 * 1024 * 1024);
  const deps = { ...fakeDeps(), image: () => [line, "", "", ""] };
  const md = richAnswer("앞 문단.\n\n![격차](/tmp/gap.png)\n\n뒤 문단.", 120, false, undefined, (m, w) => media(m, w, deps));
  const t0 = performance.now();
  const lines = new Markdown(md, 0, 0, theme).render(120);
  const ms = performance.now() - t0;
  assert.ok(lines.includes(`\u00a0${line}`), "그림 줄이 바뀌었다");
  assert.ok(ms < 1000, `${Math.round(ms)}ms 걸렸다`);
});

test("긴 영상 제목은 두 줄까지 나눈다", () => {
  const title = "If You're Stressed About Your Future, Watch This Before You Decide Anything";
  const out = media("https://youtu.be/9W88uwMGuwo", 100, fakeDeps({ "9W88uwMGuwo": { title, author: "Bennett Luke", png: "/tmp/t.png" } })).split("\n");
  const at = out.findIndex((l) => l.startsWith("\u00a0`\x1b_G"));
  assert.ok(out[at + 1].includes("**If You're Stressed About Your Future, Watch**"), out[at + 1]);
  assert.ok(out[at + 2].includes("**This Before You Decide Anything**"), out[at + 2]);
  assert.ok(out[at + 3].includes("Bennett Luke"));
  assert.ok(out[at + 4]?.includes("원본 영상 ↗"), "썸네일 줄보다 글이 많으면 줄을 더한다");
});

test("답 속 그림 사본은 보이는 칸(60칸×20줄, 칸 하나 16×32픽셀)에 드는 크기까지만 줄인다", async () => {
  const { fitSide, IMAGE_BOX } = await import("./extensions/rich-answer/media.ts");
  assert.deepEqual(IMAGE_BOX, { w: 960, h: 640 });
  assert.equal(fitSide(852, 3320, IMAGE_BOX), 640, "세로로 긴 그림은 세로가 칸에 든다");
  assert.equal(fitSide(2400, 1200, IMAGE_BOX), 960, "가로로 긴 그림은 가로가 칸에 든다");
  assert.equal(fitSide(320, 180, IMAGE_BOX), 320, "칸보다 작으면 키우지 않는다");
});

test("60칸보다 좁은 화면에서는 그림을 보내지 않고 설명과 크게 보기 링크만 둔다", () => {
  let drawn = 0;
  const deps = { ...fakeDeps({ "9W88uwMGuwo": { title: "영상 제목", png: "/tmp/t.png" } }), image: () => (drawn++, IMG) };
  const out = media("앞 문단.\n\n![격차](/tmp/gap.png)\n\n뒤 문단.", 47, deps);
  assert.equal(drawn, 0, "좁은 화면에서는 그림을 만들지도 않는다");
  assert.ok(!out.includes("\x1b_G"));
  assert.ok(out.includes("격차 · [크게 보기](<file:///tmp/gap.png>)"), out);
  assert.equal(media("![a](/tmp/gap.svg)", 47, deps), "![a](/tmp/gap.svg)", "그림 파일이 아니면 그대로 둔다");
  assert.equal(media("![a](/tmp/없는.png)", 47, deps), "![a](/tmp/없는.png)");
  const card = media("https://youtu.be/9W88uwMGuwo", 47, deps);
  assert.ok(!card.includes("\x1b_G") && card.includes("영상 제목"), card);
  assert.equal(drawn, 0);
  assert.ok(media("![격차](/tmp/gap.png)", 60, deps).includes("\x1b_G"), "60칸부터는 그린다");
});

test("settings 의 richAnswer.actions 가 false 면 버튼 줄을 끈다", async () => {
  const { actionsOn } = await import("./extensions/rich-answer/actions.ts");
  assert.equal(actionsOn({}), true);
  assert.equal(actionsOn({ richAnswer: { actions: true } }), true);
  assert.equal(actionsOn({ richAnswer: { actions: false } }), false);
});

const shown = (id) => `\x1b_Ga=T,f=100,q=2,C=1,c=60,r=20,i=${id};AAAA\x1b\\`;
const uploads = (...ids) => new Map(ids.map((id) => [id, { transmissionBytes: 400_000 }]));

test("화면 밖 그림은 오래된 것부터 지우고 보이는 그림은 남긴다", () => {
  const map = uploads(1, 2, 3, 4, 5);
  assert.deepEqual(evict(map, ["글", shown(1)], KEEP_BYTES), [2, 3]);
  assert.deepEqual([...map.keys()], [1, 4, 5]);
});

test("좁은 창에서는 화면 밖 그림을 모두 지운다. 두 번 걸어도 한 번만 지운다", () => {
  class Tui {
    prepareKittyScreen(lines) {
      return { lines, evictedImageDeletion: "" };
    }
  }
  patchEviction(Tui.prototype, (id) => `x${id};`);
  patchEviction(Tui.prototype, (id) => `d${id};`);
  const tui = Object.assign(new Tui(), { terminal: { columns: 49 }, uploadedKittyImages: uploads(1, 2) });
  assert.equal(tui.prepareKittyScreen(["글"]).evictedImageDeletion, "d1;d2;");
  assert.equal(tui.uploadedKittyImages.size, 0);
});
