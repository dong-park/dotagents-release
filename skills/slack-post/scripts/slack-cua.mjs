// slack-post 헬퍼. Computer Use(cua_repl) 안에서 불러 쓴다. 한국어 macOS·슬랙 데스크톱 화면 기준이다.
//   const { slackKit } = await import(`file://<스킬 폴더>/scripts/slack-cua.mjs?t=${Date.now()}`);   // file:// 없이 ?t=를 붙이면 못 찾는다
//   const kit = slackKit(app);   // app = await cua.getApp("Slack"), 올릴 채널을 연 상태
// cua_repl은 eval을 막는다. 문자열로 읽어 실행하지 말고 import로 불러온다.
// 메시지를 보내는 함수는 kit.send 하나다. 나머지는 입력창을 채우거나 비우거나 읽기만 한다.
// 미리보기: node slack-cua.mjs <폴더> → 항목마다 이미지 경로와 붙여 넣을 HTML을 찍는다. 슬랙은 건드리지 않는다.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export function slackKit(app) {
  const COMPOSER = /텍스트 엔트리 영역 \(settable\) Description: .*메시지 보내기/;
  const lines = (s) => s.split("\n");
  const find = (s, re) => lines(s).find((l) => re.test(l));
  const need = (s, re, what) => {
    const l = find(s, re);
    const i = l ? parseInt(l.trim(), 10) : NaN;
    if (Number.isNaN(i)) throw new Error(`화면에서 못 찾음: ${what}`);
    return i;
  };
  const full = () => app.getAXState({ emit: false, disableDiffing: true });
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 슬랙은 따옴표를 둥근 따옴표로, ↔ 같은 기호에 변형 선택자를 붙여 보여 준다.
  const norm = (s) => s.replace(/[\uFE0E\uFE0F]/g, "").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const head = (item) => norm(item.text.split("\n")[0].trim());
  const fileName = (item) => item.image.split("/").pop();
  const composerEmpty = (s) => /Value:\s*$/.test(find(s, COMPOSER) || "");

  // 첫 줄만 굵게, 줄바꿈은 <br>, `코드`는 <code>. 줄마다 문단이 생기지 않는다.
  const toHtml = (text) => text.replace(/\n+$/, "").split("\n").map((line, i) => {
    const h = esc(line).replace(/`([^`]+)`/g, "<code>$1</code>");
    return i === 0 ? `<b>${h}</b>` : h;
  }).join("<br>");

  // root/<N-이름>/slack.txt 와 붙일 이미지 하나 → [{ dir, text, image }], 폴더 번호순.
  const items = (root, imageRe = /^issue\d+\.png$/) => fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(`${root}/${d.name}/slack.txt`))
    .sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }))
    .map((d) => {
      const dir = `${root}/${d.name}`;
      const pngs = fs.readdirSync(dir).filter((f) => imageRe.test(f));
      if (pngs.length !== 1) throw new Error(`${d.name}: 붙일 이미지가 ${pngs.length}개`);
      const text = fs.readFileSync(`${dir}/slack.txt`, "utf8").replace(/\n+$/, "");
      return { dir, text, image: `${dir}/${pngs[0]}` };
    });

  async function attach(item) {
    const name = fileName(item);
    let s = await full();
    // 남은 글이나 첨부가 있으면 파일 창의 엔터가 그것을 보낼 수 있다. 빈 입력창에서만 시작한다.
    if (!composerEmpty(s) || find(s, /버튼 파일 제거$/)) throw new Error("입력창이 비어 있지 않음. kit.discard() 뒤 다시");
    await app.click(need(s, /팝업 버튼 첨부$/, "첨부 버튼"));
    s = await full();
    await app.click(need(s, /^\s*\d+ 컴퓨터에서 업로드/, "컴퓨터에서 업로드"));
    await full();
    await app.pressKey("super+shift+g");
    s = await full();
    await app.setValue(need(s, /ID: PathTextField/, "경로 입력칸"), item.image);
    await app.pressKey("Return");
    s = await full();
    const sel = find(s, /텍스트 필드 \(selected/) || "";
    if (!sel.includes(`Value: ${name}`)) throw new Error(`파일 선택 실패: ${sel.trim().slice(0, 120)}`);
    await app.click(need(s, /ID: OKButton/, "열기 버튼"));
    s = await full();
    if (!find(s, new RegExp(`container ${escRe(name)}$`))) throw new Error(`입력창에 첨부가 없음: ${name}`);
  }

  async function fill(item) {
    let s = await full();
    if (!composerEmpty(s)) throw new Error("입력창에 글이 남아 있음. kit.discard() 뒤 다시");
    await app.click(need(s, COMPOSER, "입력창"));
    s = await full();
    const bold = lines(s).filter((l) => /전환 버튼 (Description: )?굵게/.test(l)).pop() || "";
    if (/Value: 1/.test(bold)) await app.pressKey("super+b");
    await app.paste(toHtml(item.text), { format: "html" });
  }

  // 입력창에 이미지와 글을 넣기만 한다. 보내지 않는다.
  async function stage(item) {
    await attach(item);
    await fill(item);
    return `staged: ${head(item)}`;
  }

  // 보내지 않은 입력창의 첨부와 글을 지운다.
  async function discard() {
    let s = await full();
    for (let k = 0; k < 5 && find(s, /버튼 파일 제거$/); k++) {
      await app.click(need(s, /버튼 파일 제거$/, "파일 제거"));
      s = await full();
    }
    if (!composerEmpty(s)) {
      await app.setValue(need(s, COMPOSER, "입력창"), "");
      s = await full();
    }
    if (!composerEmpty(s) || find(s, /버튼 파일 제거$/)) throw new Error("입력창이 다 비지 않음");
    return "discarded";
  }

  // 지금 입력창에 있는 글을 보낸다. 업로드가 끝나길 기다리고, 채널에 올라간 것을 확인한다.
  async function send(item) {
    const name = fileName(item);
    let s = await full();
    for (let k = 0; k < 20 && s.includes(`${name} 업로드 중`); k++) s = await full();
    if (s.includes(`${name} 업로드 중`)) throw new Error(`업로드가 끝나지 않음: ${name}`);
    await app.click(need(s, /버튼 지금 보내기$/, "지금 보내기 버튼"));
    s = await full();
    const posted = lines(s).some((l) => !COMPOSER.test(l) && norm(l).includes(head(item)));
    const image = new RegExp(`files\\.slack\\.com/files-pri/\\S*/${escRe(name)}`).test(s);
    if (!posted || !image || !composerEmpty(s)) {
      throw new Error(`올라간 글을 확인 못 함: ${head(item)} (글 ${posted}, 이미지 ${image})`);
    }
    return `sent: ${head(item)}`;
  }

  // 스크린샷 가로세로. 맥 cua는 JPEG를 준다. PNG도 읽는다.
  const imageSize = (b) => {
    const u16 = (i) => (b[i] << 8) | b[i + 1];
    const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    if (b[0] === 0x89 && b[1] === 0x50) return [u32(16), u32(20)];
    for (let i = 2; i + 9 < b.length; i += 2 + u16(i + 2)) {
      if (b[i] !== 0xff) break;
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [u16(i + 7), u16(i + 5)];
    }
    throw new Error("스크린샷 크기를 못 읽음");
  };

  // 메시지 목록 위의 한 점. 요소 번호로 하는 스크롤은 슬랙 목록에서 안 움직여서 좌표로 민다.
  async function listPoint() {
    const shot = await app.getScreenshot({ emit: false });
    const [w, h] = imageSize(ArrayBuffer.isView(shot) ? shot : shot[0].bytes);
    return [Math.round(w * 0.55), Math.round(h * 0.45)];
  }

  // 슬랙은 화면 근처 글만 읽기 정보에 담는다. 올라갔다 맨 아래로 돌아오며 본 글을 모은다. 읽기만 한다.
  async function checkAll(list, pages = 20) {
    const at = await listPoint();
    const result = () => list.map((it) => ({ head: head(it), text: seen.includes(head(it)), image: seen.includes(`/${fileName(it)}`) }));
    const done = () => result().every((r) => r.text && r.image);
    let prev = norm(await full());
    let seen = prev;
    for (let k = 0; k < pages && !done(); k++) {
      await app.scroll(at, "up", 1);
      const s = norm(await full());
      if (s === prev) break;
      seen += `\n${s}`;
      prev = s;
    }
    for (let k = 0; k < pages; k++) {
      await app.scroll(at, "down", 1);
      const s = norm(await full());
      if (s === prev) break;
      seen += `\n${s}`;
      prev = s;
    }
    return result();
  }

  return { toHtml, items, attach, fill, stage, discard, send, checkAll, listPoint, full };
}

// cua_repl에는 process가 없다. 터미널에서 직접 돌릴 때만 미리보기를 찍는다.
const argv = globalThis.process?.argv ?? [];
if (argv[1] && argv[2] && import.meta.url === pathToFileURL(argv[1]).href) {
  const kit = slackKit(null);
  for (const it of kit.items(argv[2])) console.log(`${it.image}\n${kit.toHtml(it.text)}\n`);
}
