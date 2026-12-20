// node --test pi/test_task_title.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { placeOf, summarize, titleFor } from "./extensions/task-title.ts";

test("첫 줄만 쓰고 공백을 하나로 줄인다", () => {
  assert.equal(summarize("\n  탭 제목   고쳐줘\n둘째 줄"), "탭 제목 고쳐줘");
});

test("이미지 경로는 빼고 글만 남긴다", () => {
  const text = "/var/folders/cd/T/rex-clipboard-EFA06205.png 지금 뭘 하고 있는지 모르겠음";
  assert.equal(summarize(text), "지금 뭘 하고 있는지 모르겠음");
  assert.equal(summarize("[Image #1] 이거 봐줘"), "이거 봐줘");
});

test("이미지만 보내면 '이미지'", () => {
  assert.equal(summarize("/tmp/a.png"), "이미지");
  assert.equal(summarize("/tmp/a.png"), "이미지");
  assert.equal(summarize("   "), "");
});

test("길면 자르고 … 를 붙인다", () => {
  const out = summarize("가".repeat(100), 10);
  assert.equal([...out].length, 10);
  assert.ok(out.endsWith("…"));
});

test("제목은 표시·자리·요약 순서다", () => {
  assert.equal(titleFor("▶", "탭 제목 고쳐줘", "myrepo/main"), "▶ myrepo/main · 탭 제목 고쳐줘");
});

function git(cwd, ...args) {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

test("자리는 리포/브랜치다. 워크트리도 원래 리포 이름을 쓴다", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-title-")));
  const repo = path.join(root, "my-repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  fs.mkdirSync(path.join(repo, "sub"));
  assert.equal(placeOf(path.join(repo, "sub")), "my-repo/main");

  const wt = path.join(root, "wt", "feat-x");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", wt);
  assert.equal(placeOf(wt), "my-repo/feat/x");

  fs.rmSync(root, { recursive: true, force: true });
});

test("git 이 아니면 폴더 이름만 쓴다", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plain-")));
  assert.equal(placeOf(dir), path.basename(dir));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("차례가 끝나도 백그라운드 작업이 돌면 ▶ 를 둔다", async () => {
  const { markFor } = await import("./extensions/task-title.ts");
  assert.equal(markFor(true, 0), "▶");
  assert.equal(markFor(false, 2), "▶");
  assert.equal(markFor(false, 0), "✓");
});
