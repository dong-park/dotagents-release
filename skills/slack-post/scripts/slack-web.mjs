// slack-post 웹 경로. 데스크톱 앱 대신 Slack 웹을 ego-browser 로 조작한다. 한국어 Slack 화면 기준이다.
// 앱 경로(slack-cua.mjs)는 창이 다른 데스크톱에 있으면 화면 읽기가 불완전해서 막힌다. 웹은 그런 제약이 없다.
//
// 쓰는 법 (ego-browser nodejs 스크립트 안에서. 스크립트는 환경변수를 못 받으니 값은 직접 적는다):
//   const { slackWeb } = await import(`file://${process.env.HOME}/.agents/skills/slack-post/scripts/slack-web.mjs`);
//   const task = await taskSpace("slack post");            // 로그인한 Slack 웹 탭이 있는 작업 공간
//   const page = task.page("p1");
//   const kit = await slackWeb(page, { channel: "<채널 이름>" });   // 채널을 열고 입력창 이름을 확인한다
//   const list = await kit.items("/절대/경로/폴더");
//   await kit.stage(list[0]);     // 이미지 첨부 + 글 넣기. 보내지 않는다. 입력창 스크린샷을 사용자에게 보여 준다
//   await kit.send(list[0]);      // 사용자가 승인한 뒤에만. 올라간 것을 확인한다
//   await kit.discard();          // 보내지 않고 입력창을 비운다
//   await kit.members();          // 채널 멤버 수. 1이면 사용자 혼자
//   await kit.checkAll(list);     // 항목마다 첫 줄·이미지가 채널에 있는지 읽기만 한다
// 로그인은 사람이 한다. 워크스페이스 로그인 화면이 나오면 task.handOff() 하고 끝낸다.
// 미리보기(Slack 안 건드림): node slack-web.mjs <폴더>

const BOX = (channel) => `div[role="textbox"][aria-label*="${channel}"]`;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const norm = (s) => s.replace(/[︎️]/g, "").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

// 첫 줄만 굵게, 줄바꿈은 <br>. slack-cua.mjs 의 toHtml 과 같다.
export const toHtml = (text) => text.replace(/\n+$/, "").split("\n")
  .map((line, i) => (i === 0 ? `<b>${esc(line)}</b>` : esc(line))).join("<br>");

// root/<N-이름>/slack.txt 와 이미지 0~1개 → [{ dir, text, image }], 폴더 번호순. 이미지가 없으면 image 는 null(글만 올림).
// 이미지는 png·jpg·gif·webp 중 폴더에 하나만 둔다. 둘 이상이면 어느 것을 붙일지 몰라 오류를 낸다.
export async function items(root, imageRe = /\.(png|jpe?g|gif|webp)$/i) {
  const fs = await import("node:fs/promises");
  const dirs = (await fs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory());
  const out = [];
  for (const d of dirs.sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }))) {
    const dir = `${root}/${d.name}`;
    const files = await fs.readdir(dir);
    if (!files.includes("slack.txt")) continue;
    const pngs = files.filter((f) => imageRe.test(f));
    if (pngs.length > 1) throw new Error(`${d.name}: 붙일 이미지가 ${pngs.length}개`);
    out.push({ dir, text: (await fs.readFile(`${dir}/slack.txt`, "utf8")).replace(/\n+$/, ""), image: pngs[0] ? `${dir}/${pngs[0]}` : null });
  }
  return out;
}

export async function slackWeb(page, { channel }) {
  const box = BOX(channel);
  const head = (item) => norm(item.text.split("\n")[0].trim());
  const fileName = (item) => (item.image ? item.image.split("/").pop() : null);
  const boxText = () => page.evaluate((sel) => (document.querySelector(sel) || {}).innerText || "", box);
  const hasUpload = async () => /업로드 중|Uploading/.test(await page.snapshot());

  // 사이드바에서 채널을 연다. 입력창 이름에 채널 이름이 있어야 맞게 열린 것이다.
  const url = await page.url();
  if (/workspace-signin|get-started/.test(url)) throw new Error("Slack 웹 로그인이 안 돼 있음. task.handOff() 하고 사람이 로그인");
  const opened = await page.evaluate((sel) => !!document.querySelector(sel), box);
  if (!opened) {
    await page.click(`text="${channel}"`, { label: "open channel" });
    await page.waitForSelector(`loc=css:${box}`, { state: "visible", timeout: 10000 });
  }

  // 입력창이 비어 있지 않으면 다른 글을 같이 보낼 수 있다. 빈 입력창에서만 시작한다.
  async function assertEmpty() {
    if ((await boxText()).trim() || /파일 제거|Remove file/.test(await page.snapshot())) {
      throw new Error("입력창이 비어 있지 않음. kit.discard() 뒤 다시");
    }
  }

  async function attach(item) {
    await page.click('loc=css:button[aria-label="첨부"]', { label: "open attach menu" });
    await page.waitForTimeout(800);
    const chooserP = page.waitForFileChooser({ timeout: 10000 });
    await page.click('text="컴퓨터에서 업로드"', { label: "choose upload from computer" });
    const chooser = await chooserP;
    await chooser.setFiles(item.image);
    await page.waitForTimeout(2500);
  }

  async function fill(item) {
    await page.click(`loc=css:${box}`, { label: "focus message box" });
    await page.keyboard.paste({ text: item.text, html: toHtml(item.text) });
    for (let k = 0; k < 25 && (await hasUpload()); k++) await page.waitForTimeout(1000);
  }

  // 입력창에 이미지와 글을 넣기만 한다. 보내지 않는다.
  async function stage(item) {
    await assertEmpty();
    if (item.image) await attach(item);
    await fill(item);
    const t = norm(await boxText());
    if (!t.startsWith(head(item))) throw new Error(`입력창 글이 예상과 다름: ${t.slice(0, 60)}`);
    return `staged: ${head(item)}`;
  }

  // 보내지 않은 입력창의 첨부와 글을 지운다.
  async function discard() {
    for (let k = 0; k < 5; k++) {
      const s = await page.snapshot();
      const m = s.match(/button "(?:파일 제거|Remove file)"[^\n]*ref=(\d+)/);
      if (!m) break;
      await page.click(`@${m[1]}`, { label: "remove attachment" });
      await page.waitForTimeout(500);
    }
    await page.click(`loc=css:${box}`, { label: "focus message box" });
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(500);
    await assertEmpty();
    return "discarded";
  }

  // 지금 입력창에 있는 글을 보낸다. 업로드가 끝나길 기다리고, 채널에 올라간 것을 확인한다.
  // 같은 첫 줄의 글이 화면에 이미 있으면 보내지 않는다. 정말 다시 올릴 때만 { force: true }.
  async function send(item, { force = false } = {}) {
    const t = norm(await boxText());
    if (!t.startsWith(head(item))) throw new Error("입력창 글이 이 항목이 아님. 보내지 않음");
    for (let k = 0; k < 25 && (await hasUpload()); k++) await page.waitForTimeout(1000);
    if (await hasUpload()) throw new Error(`업로드가 끝나지 않음: ${fileName(item)}`);
    const before = await count(item);
    if (before.text > 0 && !force) throw new Error(`이미 올라간 글: ${head(item)} (보내지 않음. 다시 올리려면 { force: true })`);
    await page.click('loc=css:button[aria-label="지금 보내기"]', { label: "send post" });
    await page.waitForTimeout(4000);
    const after = await count(item);
    const body = norm(await page.evaluate(() => document.body.innerText));
    if (after.text !== before.text + 1 || (fileName(item) && !body.includes(fileName(item))) || (await boxText()).trim()) {
      throw new Error(`올라간 글을 확인 못 함: ${head(item)} (글 ${before.text}→${after.text})`);
    }
    return `sent: ${head(item)}`;
  }

  // 화면에 보이는 글 중 첫 줄이 같은 것의 개수. 중복 전송을 막는 데 쓴다.
  // 입력창에 넣어 둔 글은 세지 않는다. 안 빼면 보내기 전에 늘 1이 되어 중복 방지가 새 글까지 막는다.
  async function count(item) {
    const body = norm(await page.evaluate(() => document.body.innerText));
    const inBox = norm(await boxText()).includes(head(item)) ? 1 : 0;
    return { text: body.split(head(item)).length - 1 - inBox };
  }

  // 채널 머리의 멤버 수. 1이면 사용자 혼자라 올리기 전에 알린다. 못 읽으면 null.
  async function members() {
    return page.evaluate(() => {
      const b = [...document.querySelectorAll("button[aria-label]")].find((x) => /멤버|member/i.test(x.getAttribute("aria-label")));
      const m = b && (b.getAttribute("aria-label") + " " + b.innerText).match(/(\d+)/);
      return m ? Number(m[1]) : null;
    });
  }

  // 항목마다 첫 줄과 이미지 이름이 채널 화면에 있는지 본다. 읽기만 한다. 위로 밀며 모았다가 맨 아래로 돌아온다.
  async function checkAll(list, pages = 12) {
    await page.mouse.move(700, 400);
    let seen = norm(await page.evaluate(() => document.body.innerText));
    const result = () => list.map((it) => ({ head: head(it), text: seen.includes(head(it)), image: fileName(it) ? seen.includes(fileName(it)) : true }));
    for (let k = 0; k < pages && !result().every((r) => r.text && r.image); k++) {
      await page.mouse.wheel(0, -700, { label: "scroll channel up" });
      await page.waitForTimeout(600);
      seen += "\n" + norm(await page.evaluate(() => document.body.innerText));
    }
    await page.mouse.wheel(0, 20000, { label: "scroll channel down" });
    return result();
  }

  return { toHtml, items, attach, fill, stage, discard, send, count, members, checkAll };
}

// 터미널에서 직접 돌릴 때만 미리보기를 찍는다.
const argv = globalThis.process?.argv ?? [];
if (argv[2] && argv[1] && import.meta.url === new URL(`file://${argv[1]}`).href) {
  for (const it of await items(argv[2])) console.log(`${it.image}\n${toHtml(it.text)}\n`);
}
