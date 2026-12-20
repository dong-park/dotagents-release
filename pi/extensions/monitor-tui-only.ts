// pi-cc-monitor 의 감시 도구는 대화창(tui)에서만 켠다. `pi -p` 일꾼은 턴이 끝나면 프로세스가 끝나서,
// 걸어 둔 감시가 결과 없이 죽고 러너가 멈춤으로 센다(2026-11-27 dotagents/040).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MONITOR_TOOLS = new Set(["Monitor", "monitor_stop", "monitor_list"]);

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode === "tui") return;
		const active = pi.getActiveTools();
		if (active.some((t) => MONITOR_TOOLS.has(t))) pi.setActiveTools(active.filter((t) => !MONITOR_TOOLS.has(t)));
	});
}
