// node --test pi/test_mermaid_view.mjs   (먼저: npm ci --prefix pi/extensions/mermaid-view)
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { render } from "./extensions/mermaid-view/node_modules/lovely-mermaid/dist/index.js";
import { codeSpan, fitsText, flatten, mermaidBlocks, renderFile, renderPng, tall, tallMarkdown } from "./extensions/mermaid-view/render.ts";

const GRAPH = "graph TD\n  N1[N1 DB 스키마]:::ready\n  N4[N4 취소 API]\n  N1 --> N4\n  classDef ready fill:#d4f7d4";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
// 가로로 그리면 159칸, 세로로 그리면 59칸인 흐름도다.
const WIDE_LR = [
  "flowchart LR",
  "  A[주인: 스펙 승인<br/>담당=봇] --> B[tick: 게이트 통과<br/>동시 2개까지 일꾼 띄움]",
  "  B --> C[일꾼: 구현·검증·리뷰·수정]",
  "  C -->|증거 통과| D[bot board done → 완료]",
  "  C -->|막힘| E[할 일 + 담당=주인]",
  "  C -->|표시 없이 끝남| F[tick: 1번 다시 띄움]",
  "  F -->|또 그러면| E",
].join("\n");
// pi 가 쓰는 것과 같은 lovely-mermaid 로 그린다. 색은 빼고 글자만 본다.
const draw = (code) => {
  const art = render(code);
  return art && !art.warnings.length ? { width: art.width, lines: art.plain } : null;
};
// 터미널 칸 수다. 한글은 두 칸이다.
const cells = (s) => [...s].reduce((n, ch) => n + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFF00-\uFF60]/.test(ch) ? 2 : 1), 0);

// 목록 안에 들여 쓴 블록은 그 들여쓰기만큼 걷어낸다.
test("답에서 mermaid 블록만 고른다", () => {
  const text = "계획이다.\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n```ts\nconst a = 1;\n```\n\n  ```mermaid\n  graph LR\n    C --> D\n  ```\n";
  assert.deepEqual(mermaidBlocks(text), ["graph TD\n  A --> B", "graph LR\n  C --> D"]);
});

test("블록이 없으면 빈 배열이다", () => {
  assert.deepEqual(mermaidBlocks("그래프 없이 답한다. ```mermaid 라는 말만 있다."), []);
});

test("한 답에서 네 개까지만 고른다", () => {
  const text = Array.from({ length: 6 }, (_, i) => `\`\`\`mermaid\ngraph TD\n  A${i} --> B\n\`\`\``).join("\n\n");
  assert.equal(mermaidBlocks(text).length, 4);
});

test("가로 흐름도만 세로로 바꾼다", () => {
  assert.equal(tall("flowchart LR\n  A --> B"), "flowchart TD\n  A --> B");
  assert.equal(tall("graph RL\n  A --> B"), "graph TD\n  A --> B");
  assert.equal(tall("%%{init: {}}%%\nflowchart LR\n  A --> B"), "%%{init: {}}%%\nflowchart TD\n  A --> B");
  assert.equal(tall("flowchart TD\n  A --> B"), null);
  assert.equal(tall("sequenceDiagram\n  A->>B: hi"), null);
});

// pi 내장 그림은 100칸 화면에서 이 블록을 코드로 둔다. 확장이 그 자리에 세로 그림을 넣는다.
test("넓은 가로 흐름도를 그 자리에서 세로 글자 그림으로 바꾼다", () => {
  assert.ok(draw(WIDE_LR).width > 100);
  const md = `앞 문장이다.\n\n\`\`\`mermaid\n${WIDE_LR}\n\`\`\`\n\n뒤 문장이다.`;
  const out = tallMarkdown(md, 100, draw);
  assert.ok(!out.includes("```mermaid"));
  const at = out.indexOf("또 그러면");
  assert.ok(out.indexOf("앞 문장이다.") < at && at < out.indexOf("뒤 문장이다."));
  const rows = out.split("\n").filter((line) => line.startsWith("`"));
  assert.ok(rows.length > 10);
  for (const row of rows) assert.ok(cells(row.replace(/`|\u00a0| {2}$/g, "")) <= 100, row);
});

test("세로로도 넘치거나 가로 흐름도가 아니면 코드를 그대로 둔다", () => {
  const wide = `\`\`\`mermaid\n${WIDE_LR}\n\`\`\``;
  assert.equal(tallMarkdown(wide, 40, draw), wide);
  const down = "```mermaid\nflowchart TD\n  A --> B\n```";
  assert.equal(tallMarkdown(down, 100, draw), down);
  const plain = "```ts\nconst a = 1;\n```";
  assert.equal(tallMarkdown(plain, 100, draw), plain);
});

test("목록 안 블록은 들여쓰기를 지킨다", () => {
  const out = tallMarkdown("- 계획\n\n  ```mermaid\n  flowchart LR\n    A[가] --> B[나]\n  ```\n", 100, draw);
  const rows = out.split("\n").filter((line) => line.includes("`"));
  assert.ok(rows.length > 2);
  for (const row of rows) assert.ok(row.startsWith("  `"), row);
});

test("글자 그림으로 못 그릴 때만 PNG 를 만든다", () => {
  assert.equal(fitsText(WIDE_LR, 100, draw), true);
  assert.equal(fitsText(WIDE_LR, 40, draw), false);
  assert.equal(fitsText("이것은 그래프가 아니다", 100, draw), false);
});

test("백틱이 든 줄도 인라인 코드로 감싼다", () => {
  assert.equal(codeSpan(""), "`\u00a0`");
  assert.equal(codeSpan("a`b"), "``a`b``");
  assert.equal(codeSpan("`x"), "`` `x ``");
});

test("CSS 변수와 color-mix 를 색 값으로 바꾼다", () => {
  const svg = `<svg style="--bg:#000000;--fg:#ffffff;background:var(--bg)"><style>svg { --_line: var(--line, color-mix(in srgb, var(--fg) 50%, var(--bg))); --_text: var(--fg); }</style>` +
    `<polyline stroke="var(--_line)" /><text fill="var(--_text)">a</text></svg>`;
  const out = flatten(svg);
  assert.equal(out.bg, "#000000");
  assert.match(out.svg, /<polyline stroke="#808080" \/>/);
  assert.match(out.svg, /<text fill="#ffffff">a<\/text>/);
});

test("밝은 색을 칠한 노드는 글자를 어둡게 한다", () => {
  const svg = `<svg style="--bg:#15161a;--fg:#d5d8dd"><style>svg { --_text: var(--fg); --_node-fill: var(--surface, color-mix(in srgb, var(--fg) 3%, var(--bg))); }</style>` +
    `<g class="node" data-id="A"><rect fill="#d4f7d4" /><text fill="var(--_text)">A</text></g>` +
    `<g class="node" data-id="B"><rect fill="var(--_node-fill)" /><text fill="var(--_text)">B</text></g></svg>`;
  const out = flatten(svg).svg;
  assert.match(out, /<text fill="#16301c">A<\/text>/);
  assert.match(out, /<text fill="#d5d8dd">B<\/text>/);
});

test("그래프를 PNG 로 만든다", async () => {
  const png = await renderPng(GRAPH);
  assert.ok(png && png.subarray(0, 4).equals(PNG));
});

test("그릴 수 없는 글은 null 이다", async () => {
  assert.equal(await renderPng("이것은 그래프가 아니다"), null);
});

test("같은 그래프는 같은 파일을 다시 쓴다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mermaid-view-"));
  const a = await renderFile(GRAPH, dir);
  assert.ok(a && readFileSync(a).subarray(0, 4).equals(PNG));
  const made = statSync(a).mtimeMs;
  assert.equal(await renderFile(GRAPH, dir), a);
  assert.equal(statSync(a).mtimeMs, made);
  assert.equal(await renderFile("이것은 그래프가 아니다", dir), null);
});
