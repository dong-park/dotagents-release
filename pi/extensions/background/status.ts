// dotagents: 백그라운드 작업이 도는 동안 터미널에 알리는 OSC 7501 프로그램 상태. pi 본체는 차례가 끝나면 done 을 보내므로,
// 루트 기록은 두고 자식 기록 id=bg(끝나는 작업)와 id=server(켜 두는 서버)만 쓴다. https://www.superlogical.com/rex/docs/build/program-status
const MSG_CHARS = 120;

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
// 제어 문자가 든 보고는 터미널이 통째로 버린다
const clean = (text: string) => text.replace(/[\x00-\x1f\x7f]/g, " ");

function summary(jobs: { id: string; command: string }[]): string {
	const [first] = jobs;
	const more = jobs.length > 1 ? ` 외 ${jobs.length - 1}개` : "";
	const head = [...clean(`${first.id} · ${first.command}`)];
	return (head.length > MSG_CHARS ? `${head.slice(0, MSG_CHARS - 1).join("")}…` : head.join("")) + more;
}

// rexboard 는 루트 기록만 보고 STATE 를 정한다. 턴이 끝나도 명령이나 데스크에 맡긴 작업이 돌면 루트를 working 으로 덮고, 다 끝나면 done 으로 돌린다.
export function rootStatusSequence(jobs: { id: string; command: string }[], tasks: string[] = []): string {
	if (jobs.length === 0 && tasks.length > 0) return `\x1b]7501;state=working:app=pi:msg=${b64(`맡긴 작업 · ${clean(tasks[0])}${tasks.length > 1 ? ` 외 ${tasks.length - 1}개` : ""}`)}\x1b\\`;
	if (jobs.length === 0) return "\x1b]7501;state=done:app=pi\x1b\\";
	return `\x1b]7501;state=working:app=pi:msg=${b64(`백그라운드 · ${summary(jobs)}`)}\x1b\\`;
}

// 루트 기록을 언제 덮을지 정한다. 이기는 순서는 메인 대화의 질문 창, 메인 대화의 턴, 맡긴 작업의 질문, 백그라운드 명령, 하는 중인 맡긴 작업, 쉬는 상태다.
// 앞의 셋은 pi 본체가 보낸다(작업의 질문은 work-side 가 본체에 맡긴다). 그동안 여기서는 루트를 건드리지 않는다.
export function createRootStatus(write: (seq: string) => void) {
	let active = false;
	let asking = false;
	let held = false;
	return {
		turn(on: boolean) {
			active = on;
			if (on) held = false;
		},
		// 질문이 걷히면 본체가 쉬는 상태를 다시 보낸다. 그 뒤에 sync 를 부른다.
		asking(on: boolean) {
			asking = on;
			if (on) held = false;
		},
		sync(jobs: { id: string; command: string }[], tasks: string[] = []) {
			const busy = jobs.length > 0 || tasks.length > 0;
			if (active || asking || (!busy && !held)) return;
			held = busy;
			write(rootStatusSequence(jobs, tasks));
		},
	};
}

export function bgStatusSequence(jobs: { id: string; command: string }[]): string {
	if (jobs.length === 0) return "\x1b]7501;state=clear:id=bg\x1b\\";
	return `\x1b]7501;state=working:id=bg:title=${b64("백그라운드")}:msg=${b64(summary(jobs))}\x1b\\`;
}

// 서버는 끝나기를 기다릴 일이 아니다. working 이면 일하는 중으로 보이므로 idle 로 남긴다.
export function serviceStatusSequence(jobs: { id: string; command: string }[]): string {
	if (jobs.length === 0) return "\x1b]7501;state=clear:id=server\x1b\\";
	return `\x1b]7501;state=idle:id=server:title=${b64("서버")}:msg=${b64(summary(jobs))}\x1b\\`;
}
