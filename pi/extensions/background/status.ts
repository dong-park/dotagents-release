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

// rexboard 는 루트 기록만 보고 STATE 를 정한다. 턴이 끝나도 작업이 돌면 루트를 working 으로 덮고, 다 끝나면 done 으로 돌린다.
export function rootStatusSequence(jobs: { id: string; command: string }[]): string {
	if (jobs.length === 0) return "\x1b]7501;state=done:app=pi\x1b\\";
	return `\x1b]7501;state=working:app=pi:msg=${b64(`백그라운드 · ${summary(jobs)}`)}\x1b\\`;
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
