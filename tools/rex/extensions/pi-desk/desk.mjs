// 메인 대화 줄에 그 대화가 맡긴 작업 수를 상태별로 붙인다. 상태 판정은 데스크의 cards.mjs 가 한다. 파일은 읽기만 한다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { alive, list, stateOf } from "../../../side/cards.mjs";

const STATUS = path.join(os.homedir(), ".local/state/dotagents/agent-status");
const GROUPS = [["물음", ["ask"]], ["오류", ["error"]], ["하는 중", ["working"]], ["확인", ["idle", "off"]]];

// 파일 하나가 깨졌으면 그 작업이나 그 줄만 빈다.
const attempt = (f) => { try { return f(); } catch { return null; } };
const tasks = list().filter((c) => c.chief && typeof c.chief === "string").map((c) => ({ chief: c.chief, state: attempt(() => stateOf(c)) }));

function deskOf(row) {
  if (row.host !== "local") return null;
  const block = row.key.replace(/^local\//, "").replaceAll("/", "_");
  const { session, pid } = JSON.parse(fs.readFileSync(path.join(STATUS, `${block}.json`), "utf8"));
  // 강제로 끝난 pi 는 상태 파일을 남긴다. 그 칸에는 이제 메인 대화가 없다.
  if (!alive(pid)) return null;
  const mine = tasks.filter((t) => session.endsWith(`_${t.chief}.jsonl`));
  return GROUPS.map(([word, states]) => [word, mine.filter((t) => states.includes(t.state)).length]).filter(([, n]) => n).map(([word, n]) => `${word} ${n}`).join(" · ") || null;
}

const { rows } = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify({ contract: 1, rows: Object.fromEntries(rows.map((r) => [r.key, { fields: { desk: attempt(() => deskOf(r)) } }])) }));
