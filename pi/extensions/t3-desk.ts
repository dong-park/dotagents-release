// T3 Code 나 GOAT 2 안에서 도는 pi 에만 붙는다. 터미널 pi 는 건드리지 않는다.
// 하나, ask_user 의 질문을 앱 화면의 선택창으로 띄운다. pi-ask 는 터미널에서만 물을 수 있어 그냥 두면 묻지 못하고 끝난다.
// 둘, 맡긴 작업은 뒤에서 도는 명령이 끝날 때까지 턴을 끝내지 않는다. 턴이 끝나면 앱은 작업이 끝난 줄 알고 메인 대화를 깨운다.
// 셋, 맡기는 작업의 모델을 일의 성격으로 고르게 pi/model-roles.json 의 tasks 표를 알려 준다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const here = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const FINISH = "선택 끝";
const WHEN: Record<string, string> = {
	find: "파일을 고치지 않는 찾기·목록 뽑기·자료 조사",
	build: "고칠 곳이 정해졌고 시험으로 확인되는 구현",
	"risky-build": "결제·개인정보·DB 를 건드리거나 build 와 애매한 구현",
	judge: "원인 모르는 버그·설계·리뷰",
};

type Option = { value: string; label: string; description?: string; recommended?: boolean };
type Question = { id: string; prompt: string; type?: string; options: Option[] };
type Select = (title: string, options: string[]) => Promise<string | undefined>;

const lineOf = (o: Option) => `${o.label}${o.recommended ? " (추천)" : ""}${o.description ? ` — ${o.description}` : ""}`;

// 고른 것을 글로 돌려준다. 창을 닫으면 undefined 다. 목록에 없는 답은 사용자가 직접 적은 글이다.
async function askOne(q: Question, select: Select): Promise<string | undefined> {
	const name = (line: string) => { const o = q.options.find((x) => lineOf(x) === line); return o ? `${o.label} [${o.value}]` : `직접 적음: ${line}`; };
	if (q.type !== "multi") { const a = await select(q.prompt, q.options.map(lineOf)); return a === undefined ? undefined : name(a); }
	const picked: string[] = [];
	for (;;) {
		const left = q.options.map(lineOf).filter((l) => !picked.includes(l));
		if (!left.length) break;
		const title = picked.length ? `${q.prompt}\n\n고른 것: ${picked.join(", ")}` : `${q.prompt}\n\n여러 개를 고를 수 있습니다.`;
		const a = await select(title, [...left, FINISH]);
		if (a === undefined) return undefined;
		if (a === FINISH) break;
		picked.push(a);
	}
	return picked.length ? picked.map(name).join(", ") : "고르지 않음";
}

export async function askAll(questions: Question[], select: Select): Promise<string> {
	const lines: string[] = [];
	for (const [i, q] of questions.entries()) {
		const a = await askOne(q, select);
		if (a === undefined) return [...lines, `${i + 1}. ${q.prompt}: 사용자가 답하지 않고 닫았다. 추측해서 진행하지 않는다.`].join("\n");
		lines.push(`${i + 1}. ${q.prompt}: ${a}`);
	}
	return lines.join("\n");
}

type App = "T3 Code" | "GOAT 2";
const HOW: Record<App, string> = {
	"T3 Code": "T3 의 `delegate_task` 를 mode async 로 쓴다",
	"GOAT 2": "`goat_call` 로 path `task.create` 를 mode async 로 부른다",
};
const ASKED: Record<App, string> = { "T3 Code": "Desk 의 NEEDS YOU ", "GOAT 2": "대기함이나 작업 목록" };
const appOf = (env = process.env): App | null => (env.T3_PI_RUNTIME_MODE || env.T3_MCP_URL ? "T3 Code" : env.GOAT_PI_RUNTIME_MODE || env.GOAT_MCP_URL ? "GOAT 2" : null);

// GOAT 는 맡긴 작업인지 환경 변수로 알려 주지 않는다. 작업의 첫 메시지에 붙이는 문구로 안다. 봇이 맡기면 그 앞에 봇 소개가 더 붙는다. 다시 열린 작업도 첫 메시지는 같다.
export function isGoatTask(branch: any[], prompt: string): boolean {
	const content = branch.find((e) => e.type === "message" && e.message.role === "user")?.message.content ?? prompt;
	const first = typeof content === "string" ? content : (content.find((c: any) => c.type === "text")?.text ?? "");
	return /(^|\n)\[GOAT: the agent in GOAT thread "/.test(first);
}

export function guide(tasks: Record<string, Record<string, string>>, company: string, app: App = "T3 Code"): string | null {
	const rows = Object.entries(tasks).flatMap(([work, row]) => {
		const [, model, thinking] = row[company]?.match(/^(.+):([a-z]+)$/) ?? [];
		return model && WHEN[work] ? [`- ${work}: ${WHEN[work]} → model \`${model}\`, 추론 강도 ${thinking}`] : [];
	});
	if (!rows.length) return null;
	return `## ${app} 에서 작업 맡기기

여기에는 \`task\` 도구와 Rex 가 없다. \`desk\` 와 \`delegate\` 스킬 대신 ${HOW[app]}. 오래 걸리는 일과 서로 기대지 않는 여러 일은 맡긴다. 파일을 고치는 작업은 isolation 을 worktree 로 준다.

- title 은 끝나면 달라지는 것을 25자 안으로 쓴다. 사용자가 작업 목록에서 이 제목을 본다. 여러 저장소의 일을 맡기면 저장소 이름을 앞에 쓴다.
- 모델은 일의 성격으로 고른다. target 의 providerInstanceId 는 지금 대화와 같은 것을 쓴다. 추론 강도를 target.options 로 줄 수 있으면 준다.
${rows.join("\n")}
- 작업이 사용자에게 물으면 대신 답하지 않는다. 사용자가 ${ASKED[app]}에서 답한다.`;
}

export default function (pi: ExtensionAPI) {
	const app = appOf();
	if (!app) return;
	// background 확장이 읽는다. 메인 대화는 사용자가 이어 말할 수 있어야 하므로 기다리지 않는다.
	if (process.env.T3CODE_THREAD_ID?.startsWith("thread:delegated-task:")) process.env.PI_BACKGROUND_SETTLE_WAIT = "1";
	pi.on("tool_result", async (event: any, ctx: any) => {
		if (event.toolName !== "ask_user" || ctx.mode !== "rpc" || !event.details?.cancelled || !Array.isArray(event.input?.questions)) return;
		const text = await askAll(event.input.questions, (title, options) => ctx.ui.select(title, options, { signal: ctx.signal }));
		return { content: [{ type: "text", text }], isError: false };
	});
	pi.on("before_agent_start", async (event: any, ctx: any) => {
		if (app === "GOAT 2" && isGoatTask(ctx.sessionManager.getBranch(), event.prompt)) process.env.PI_BACKGROUND_SETTLE_WAIT = "1";
		if (!ctx.model) return;
		const core: any = await import(pathToFileURL(path.join(here, "model-fallback/core.mjs")).href);
		const { tasks } = JSON.parse(fs.readFileSync(core.rolesPath(), "utf8"));
		const text = tasks && guide(tasks, core.companyOf(`${ctx.model.provider}/${ctx.model.id}`), app);
		if (text) return { systemPrompt: `${event.systemPrompt}\n\n${text}` };
	});
}
