// @ts-nocheck
// 비밀값(비밀번호·토큰)을 가려진 입력창으로 받아 macOS 키체인에 넣는다. 모델에는 값 대신 키체인 이름만 돌려준다.
// 저장: 키체인 서비스 "pi", 계정 = 이름. 꺼내기: security find-generic-password -s pi -a <이름> -w
// 이름 목록(값 없음)은 ~/.pi/agent/secret-index.json 에 둔다.
// 도구 결과에 저장한 값이 그대로 찍히면 [secret:<이름>] 으로 가린다.
import { Type } from "typebox";
import { Input, truncateToWidth } from "@earendil-works/pi-tui";
import { execFile, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

const SERVICE = "pi";
const INDEX = join(homedir(), ".pi", "agent", "secret-index.json");
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

function readIndex(): Record<string, { purpose: string; savedAt: string }> {
  try {
    return JSON.parse(readFileSync(INDEX, "utf8"));
  } catch {
    return {};
  }
}
function writeIndex(index) {
  mkdirSync(dirname(INDEX), { recursive: true });
  writeFileSync(INDEX, JSON.stringify(index, null, 2) + "\n", { mode: 0o600 });
}

// 값을 명령 인자로 넘기지 않는다(프로세스 목록에 보인다). security -i 의 표준 입력으로 넘긴다.
function keychainSet(name: string, purpose: string, value: string) {
  const q = (s: string) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const cmd = `add-generic-password -U -s ${q(SERVICE)} -a ${q(name)} -l ${q("pi: " + purpose.slice(0, 80))} -w ${q(value)}\n`;
  const r = spawnSync("security", ["-i"], { input: cmd, encoding: "utf8" });
  if (r.status !== 0 || keychainGet(name) !== value) throw new Error("키체인에 저장하지 못했어요");
}
function keychainGet(name: string): string | undefined {
  const r = spawnSync("security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.replace(/\n$/, "") : undefined;
}
function keychainDelete(name: string): boolean {
  return spawnSync("security", ["delete-generic-password", "-s", SERVICE, "-a", name]).status === 0;
}

const known = new Map<string, string>(); // 값 → 이름. 이 세션에서 가릴 값
function remember(name: string, value?: string) {
  if (value && value.length >= 4) known.set(value, name);
}
// 값마다 security 를 한 번씩 부른다. 차례로 기다리면 pi 가 그만큼 늦게 켜져서 뒤에서 한꺼번에 읽는다.
function loadKnown() {
  return Promise.all(
    Object.keys(readIndex()).map(
      (name) =>
        new Promise<void>((done) => {
          execFile("security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"], { encoding: "utf8" }, (error, stdout) => {
            if (!error) remember(name, stdout.replace(/\n$/, ""));
            done();
          });
        }),
    ),
  );
}

function readCommand(name: string) {
  return `security find-generic-password -s ${SERVICE} -a ${name} -w`;
}

async function promptSecret(ctx, title: string, hint: string): Promise<string | undefined> {
  if (ctx.mode !== "tui") return undefined;
  return ctx.ui.custom<string | undefined>(
    (tui, theme, _kb, done) => {
      const input = new Input();
      let error = "";
      input.onEscape = () => done(undefined);
      input.onSubmit = (value) => {
        if (!value) return;
        if (!PRINTABLE_ASCII.test(value)) {
          error = "영문·숫자·기호만 받아요. 한글과 줄바꿈은 키체인에서 깨져서 막았어요";
          input.setValue("");
          tui.requestRender();
          return;
        }
        done(value);
      };
      const comp = {
        focused: false,
        render(width: number) {
          input.focused = comp.focused;
          const n = input.getValue().length;
          const lines = [
            theme.fg("accent", "🔒 " + title),
            theme.fg("dim", hint),
            "  " + (n ? "•".repeat(Math.min(n, Math.max(1, width - 12))) + theme.fg("dim", `  (${n}자)`) : theme.fg("dim", "입력하면 점으로 보여요")),
            error ? theme.fg("error", error) : "",
            theme.fg("dim", "Enter 저장 · Esc 취소 · 값은 대화에 남지 않고 키체인에만 저장돼요"),
          ];
          return lines.map((l) => truncateToWidth(l, width));
        },
        handleInput(data: string) {
          error = "";
          input.handleInput(data);
          tui.requestRender();
        },
        invalidate() {
          input.invalidate();
        },
      };
      return comp;
    },
    { blocked: { kind: "auth", message: title } },
  );
}

export default function (pi) {
  if (process.platform !== "darwin") return; // 키체인은 맥에만 있다.
  let loaded: Promise<unknown> = Promise.resolve();
  pi.on("session_start", () => {
    loaded = loadKnown().catch(() => {});
  });

  // 저장한 값이 도구 결과에 찍히면 가린다.
  pi.on("tool_result", async (event) => {
    // 다 읽기 전에 나온 결과를 가리지 못한 채 내보내지 않는다.
    await loaded;
    if (!known.size || !Array.isArray(event.content)) return;
    let changed = false;
    const content = event.content.map((part) => {
      if (part?.type !== "text" || typeof part.text !== "string") return part;
      let text = part.text;
      for (const [value, name] of known) {
        if (text.includes(value)) {
          text = text.split(value).join(`[secret:${name}]`);
          changed = true;
        }
      }
      return text === part.text ? part : { ...part, text };
    });
    if (changed) return { content };
  });

  pi.registerTool({
    name: "request_secret",
    label: "Request Secret",
    description:
      "Ask the user for a password or token through a masked prompt and store it in the macOS keychain. Returns only the keychain name and the shell command that reads it; the value never enters the conversation. If the name already exists it returns the existing reference without asking, unless replace is true.",
    promptSnippet: "Ask the user for a password or token without it entering the conversation",
    promptGuidelines: [
      "Use request_secret instead of asking the user to type a password, token or API key in chat.",
      "After request_secret, read the value only inside a command, e.g. PW=$(security find-generic-password -s pi -a <name> -w). Never echo, print or log the value.",
    ],
    parameters: Type.Object({
      name: Type.String({ description: "Keychain name: lowercase letters, digits, . _ - (e.g. my-app-admin)" }),
      purpose: Type.String({ description: "What the secret is for, shown to the user (e.g. 관리자 비밀번호)" }),
      replace: Type.Optional(Type.Boolean({ description: "Ask again even if the name is already stored" })),
    }),
    executionMode: "sequential",
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const name = String(params.name).trim();
      if (!NAME_RE.test(name)) throw new Error("name must match " + NAME_RE);
      const index = readIndex();
      if (index[name] && !params.replace && keychainGet(name) !== undefined) {
        return {
          content: [{ type: "text", text: `Already stored as keychain:${SERVICE}/${name} (${index[name].purpose}). Read it with: ${readCommand(name)}` }],
          details: { name, reused: true },
        };
      }
      const value = await promptSecret(ctx, params.purpose, `키체인 이름: ${SERVICE}/${name}`);
      if (value === undefined) {
        return { content: [{ type: "text", text: "The user cancelled, or this session has no interactive terminal. Nothing was stored." }], details: { name, cancelled: true }, isError: true };
      }
      keychainSet(name, params.purpose, value);
      remember(name, value);
      index[name] = { purpose: params.purpose, savedAt: new Date().toISOString() };
      writeIndex(index);
      return {
        content: [{ type: "text", text: `Stored as keychain:${SERVICE}/${name}. Read it only inside a command: ${readCommand(name)}` }],
        details: { name, stored: true },
      };
    },
  });

  pi.registerCommand("secret", {
    description: "비밀값 관리: /secret set <이름> [용도] · /secret list · /secret delete <이름>",
    getArgumentCompletions: (prefix: string) => {
      const items = ["set ", "list", "delete "].filter((s) => s.startsWith(prefix)).map((s) => ({ value: s, label: s.trim() }));
      return items.length ? items : null;
    },
    handler: async (args: string, ctx) => {
      const [sub, name, ...rest] = (args || "").trim().split(/\s+/);
      const index = readIndex();
      if (!sub || sub === "list") {
        const names = Object.entries(index);
        ctx.ui.notify(names.length ? names.map(([n, v]) => `${SERVICE}/${n} — ${v.purpose}`).join("\n") : "저장한 비밀값이 없어요", "info");
        return;
      }
      if (!name || !NAME_RE.test(name)) {
        ctx.ui.notify("이름은 영문 소문자·숫자·. _ - 로 써 주세요. 예: /secret set my-app-admin", "error");
        return;
      }
      if (sub === "set") {
        const purpose = rest.join(" ") || index[name]?.purpose || name;
        const value = await promptSecret(ctx, purpose, `키체인 이름: ${SERVICE}/${name}`);
        if (value === undefined) return ctx.ui.notify("취소했어요", "info");
        keychainSet(name, purpose, value);
        remember(name, value);
        index[name] = { purpose, savedAt: new Date().toISOString() };
        writeIndex(index);
        ctx.ui.notify(`저장했어요: ${SERVICE}/${name}`, "info");
        return;
      }
      if (sub === "delete") {
        const ok = keychainDelete(name);
        for (const [v, n] of known) if (n === name) known.delete(v);
        delete index[name];
        writeIndex(index);
        ctx.ui.notify(ok ? `지웠어요: ${SERVICE}/${name}` : `키체인에 없었어요. 목록에서만 지웠어요: ${name}`, "info");
        return;
      }
      ctx.ui.notify("쓸 수 있는 명령: set · list · delete", "error");
    },
  });
}
