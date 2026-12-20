// 받은 저장소가 이 패키지가 검증한 커밋과 같은지 본다. .git 안의 기록은 믿지 않고 디스크의 파일로 git 트리 해시를 직접 셈한다.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// 설치·실행이 저장소 안에 만드는 것. 트리 해시에서 뺀다. 이 밖의 파일이 하나라도 더 있으면 트리가 달라진다.
export const RUNTIME = { top: new Set([".git", ".install-state"]), any: new Set(["node_modules", "__pycache__", ".DS_Store"]) };

const sha1 = (...parts) => { const h = crypto.createHash("sha1"); for (const p of parts) h.update(p); return h.digest(); };
const object = (type, body) => sha1(Buffer.from(`${type} ${body.length}\0`), body);

// git 은 이름을 바이트로 견주고, 폴더 이름 뒤에는 「/」가 붙은 것처럼 견준다.
const key = (e) => Buffer.from(e.dir ? `${e.name}/` : e.name);

function tree(dir, top) {
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    if ((top && RUNTIME.top.has(name)) || RUNTIME.any.has(name)) continue;
    const p = path.join(dir, name), st = fs.lstatSync(p);
    if (st.isSymbolicLink()) entries.push({ name, mode: "120000", id: object("blob", Buffer.from(fs.readlinkSync(p))) });
    else if (st.isDirectory()) { const id = tree(p, false); if (id) entries.push({ name, mode: "40000", id, dir: true }); }
    else if (st.isFile()) entries.push({ name, mode: st.mode & 0o100 ? "100755" : "100644", id: object("blob", fs.readFileSync(p)) });
    else throw new Error(`파일이 아닌 것이 있다: ${p}`);
  }
  if (!entries.length) return null;
  entries.sort((a, b) => Buffer.compare(key(a), key(b)));
  return object("tree", Buffer.concat(entries.flatMap((e) => [Buffer.from(`${e.mode} ${e.name}\0`), e.id])));
}

// dir 의 작업 트리(위 RUNTIME 은 빼고) git 트리 해시. 빈 폴더는 git 처럼 센다(없는 것으로 본다).
export function treeHash(dir) {
  const id = tree(dir, true);
  return id ? id.toString("hex") : "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
}

// release.json: 빌드가 스냅샷 커밋을 만든 뒤 패키지에 넣는다. 커밋 안에는 없다.
export function readRelease(file) {
  let r;
  try { r = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
  const hex = (s, n) => typeof s === "string" && new RegExp(`^[0-9a-f]{${n}}$`).test(s);
  return hex(r.commit, 40) && hex(r.tree, 40) && /^v\d+\.\d+\.\d+$/.test(r.tag || "") ? r : null;
}
