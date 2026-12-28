// 슬랙 글은 사용자가 직접 보낸다. 에이전트는 초안까지만 쓴다.
// 명령줄은 bin/ 의 curl·ego-browser 를 PATH 맨 앞에 놓아 막는다. 화면 조작 도구와 MCP 는 tool_call 에서 막는다.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REASON = "슬랙 전송 차단: 글은 사용자가 직접 보낸다. 초안만 답에 적는다. 다른 길로 우회하지 않는다.";
const BIN = join(dirname(fileURLToPath(import.meta.url)), "bin");
const DRAFT_SAFE = new Set(["scroll", "moveMouse", "setText", "typeText", "paste", "selectText"]);
const hasNewline = (text) => /[\r\n]/.test(text ?? "");
const isSlack = (t) => !!t && (/^slack$/i.test(t.app ?? "") || t.bundleId === "com.tinyspeck.slackmacgap" || /[-–—] Slack$/.test(t.windowTitle ?? ""));

function frontIsSlack() {
  if (process.platform !== "darwin") return false;
  const asn = execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim();
  return execFileSync("lsappinfo", ["info", "-only", "bundleid", asn], { encoding: "utf8" }).includes("com.tinyspeck.slackmacgap");
}

export default function (pi, deps = { frontIsSlack }) {
  process.env.PATH = [BIN, ...(process.env.PATH ?? "").split(":").filter((p) => p && p !== BIN)].join(":");

  const slackStates = new Set();
  pi.on("tool_result", (event) => {
    const d = event.details;
    const id = d?.capture?.stateId ?? d?.stateId;
    if (id && isSlack(d.target)) slackStates.add(id);
  });
  pi.on("tool_call", ({ toolName, input = {} }) => {
    const block = { block: true, reason: REASON };
    if (/slack/i.test(toolName) && /send|post|schedule|reply/i.test(toolName) && !/draft/i.test(toolName)) return block;
    if (toolName === "act_ui" && slackStates.has(input.stateId)) {
      if ((input.actions ?? []).some((a) => !DRAFT_SAFE.has(a.action) || (a.action === "typeText" && hasNewline(a.text)))) return block;
    }
    if (toolName === "desktop_input" && ["click", "drag", "keypress", "typeText"].includes(input.action)) {
      if ((input.action !== "typeText" || hasNewline(input.text)) && deps.frontIsSlack()) return block;
    }
  });
}
