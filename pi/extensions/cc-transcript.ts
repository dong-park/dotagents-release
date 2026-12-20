import {
	AssistantMessageComponent,
	type ExtensionAPI,
	ExtensionRunner,
	InteractiveMode,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Container, Loader } from "@earendil-works/pi-tui";

const ZONE_PREFIX = /^(?:\x1b\]133;[ABC]\x07)+/;
const PATCHED = Symbol.for("dotagents.user-message-thin");
const GREY = (s: string) => `\x1b[90m${s}\x1b[39m`;

type Render = (this: unknown, width: number) => readonly string[];
type MarkdownLike = {
	paddingX: number;
	paddingY: number;
	defaultTextStyle?: { bgColor?: (s: string) => string };
	invalidate(): void;
	render: Render;
};

function splitZone(line: string): [string, string] {
	const zone = line.match(ZONE_PREFIX)?.[0] ?? "";
	return [zone, line.slice(zone.length)];
}

// /reload loads this file again. Each load patches the first-load originals, so new code takes effect.
const ORIGINALS = Symbol.for("dotagents.cc-transcript.originals");
type Originals = Map<object, Map<string, unknown>>;

function firstMethod<T>(proto: object, key: string): T {
	const registry = (globalThis as Record<PropertyKey, unknown>)[ORIGINALS] as Originals;
	let saved = registry.get(proto);
	if (!saved) registry.set(proto, (saved = new Map()));
	if (!saved.has(key)) saved.set(key, (proto as Record<string, unknown>)[key]);
	return saved.get(key) as T;
}

function patchUserMessages() {
	const proto = UserMessageComponent.prototype as unknown as { render: Render };
	const original = firstMethod<Render>(proto, "render");
	const cache = new WeakMap<object, { source: readonly string[]; lines: string[] }>();
	proto.render = function (this: { children?: unknown[] }, width: number) {
		const md = this.children?.length === 1 ? (this.children[0] as MarkdownLike) : undefined;
		if (!md || typeof md.paddingY !== "number" || width <= 2) return original.call(this, width);
		if (md.paddingX !== 0 || md.paddingY !== 0) {
			md.paddingX = 0;
			md.paddingY = 0;
			md.invalidate();
		}
		const source = original.call(this, width - 2);
		const hit = cache.get(this);
		if (hit?.source === source) return hit.lines;
		const bg = md.defaultTextStyle?.bgColor ?? ((s: string) => s);
		const lines = source.map((line, i) => {
			const [zone, body] = splitZone(line);
			return zone + bg(i === 0 ? GREY("❯ ") : "  ") + body;
		});
		cache.set(this, { source, lines });
		return lines;
	};
}

function bulletMarkdown(md: MarkdownLike) {
	if ((md as unknown as Record<PropertyKey, unknown>)[PATCHED]) return;
	const original = md.render;
	let cached: { source: readonly string[]; lines: string[] } | undefined;
	md.render = function (this: unknown, width: number) {
		if (width <= 2) return original.call(this, width);
		const source = original.call(this, width - 1);
		if (cached?.source === source) return cached.lines;
		const first = source.findIndex((line) => line.trim() !== "");
		const lines = source.map((line, i) => (i === first ? "•" : " ") + line);
		cached = { source, lines };
		return lines;
	};
	(md as unknown as Record<PropertyKey, unknown>)[PATCHED] = true;
}

function patchAssistantMessages() {
	const proto = AssistantMessageComponent.prototype as unknown as {
		updateContent: (this: unknown, ...args: unknown[]) => unknown;
	};
	const original = firstMethod(proto, "updateContent") as typeof proto.updateContent;
	proto.updateContent = function (
		this: { markdownSlots?: { kind: string; markdown: MarkdownLike }[] },
		...args: unknown[]
	) {
		const result = original.apply(this, args);
		for (const slot of this.markdownSlots ?? []) {
			if (slot.kind === "text") bulletMarkdown(slot.markdown);
		}
		return result;
	};
}

const SGR = /\x1b\[[0-9;]*m/g;
const OSC = /\x1b\][^\x07]*\x07/g;
const WORK_HEADER = /^ [▸▾] (Worked for|Work details|Working|Waiting|Interrupted|Stopped|Thinking)\b/;

type Part = readonly string[];
type PartInfo = { lead: number; lastBlank: boolean; lines: string[] };
type Layout = {
	width: number;
	children: unknown[];
	parts: Part[];
	lines: string[];
	offsets: number[];
};

const tidyChats = new WeakSet<object>();
const foldedHeaders = new WeakSet<object>();

type FoldHeader = { open: boolean; manual: boolean; finish: (following: boolean) => void; toggle: unknown; state: unknown };

// pi-fold opens the work strip while a turn runs. Keep it folded unless the user opened it.
export function foldWorkHeader(child: unknown) {
	const header = child as Partial<FoldHeader> | null;
	if (!header || typeof header.finish !== "function" || typeof header.toggle !== "function") return;
	if (typeof header.open !== "boolean" || typeof header.manual !== "boolean" || !("state" in header)) return;
	const proto = Object.getPrototypeOf(header) as FoldHeader;
	if (!foldedHeaders.has(proto)) {
		proto.finish = function (this: FoldHeader) {
			if (!this.manual) this.open = false;
		};
		foldedHeaders.add(proto);
	}
	if (!header.manual) header.open = false;
}

type Row = { constructor?: { name?: string }; children?: { lastMessage?: { content?: unknown } }[] };

function isAnswer(row: Row): boolean {
	const content = row.children?.[0]?.lastMessage?.content;
	if (!Array.isArray(content)) return false;
	return (
		!content.some((block) => block?.type === "toolCall") &&
		content.some((block) => block?.type === "text" && /\S/.test(block.text ?? ""))
	);
}

// While a folded work strip runs, only its one header line shows. A streaming answer still shows.
export function hideFoldedWork<T>(children: T[]): T[] {
	let folded = false;
	return children.filter((child) => {
		const header = child as Partial<FoldHeader> | null;
		if (header && typeof header.toggle === "function" && "state" in header) {
			folded = !header.open && (header.state === "working" || header.state === "waiting");
			return true;
		}
		const row = child as Row;
		if (row?.constructor?.name !== "WorkChild") {
			folded = false;
			return true;
		}
		return !folded || isAnswer(row);
	});
}
const partInfo = new WeakMap<Part, PartInfo>();

function isBlank(line: string): boolean {
	if (line.includes("\x1b[48") || /\x1b[_P]/.test(line)) return false;
	return line.replace(OSC, "").replace(SGR, "").trim() === "";
}

function restyle(line: string): string {
	const plain = line.replace(OSC, "").replace(SGR, "");
	if (WORK_HEADER.test(plain)) return line.replace(/ {2}─{4,}/, "").replace(" ", "");
	if (plain.startsWith(" ✻ ")) return line.replace(" ✻", "✻");
	return line;
}

function infoFor(part: Part): PartInfo {
	let info = partInfo.get(part);
	if (!info) {
		let lead = 0;
		while (lead < part.length && isBlank(part[lead])) lead++;
		info = {
			lead,
			lastBlank: part.length > 0 && isBlank(part[part.length - 1]),
			lines: part.map(restyle),
		};
		partInfo.set(part, info);
	}
	return info;
}

// Same as pi-tui's internal dispatchMouseEvent, which the package does not export.
function dispatchMouseEvent(
	component: { handleMouse?: (event: unknown) => any; handleInput?: unknown },
	event: { screenX: number; screenY: number; x: number; y: number; width: number; height: number },
) {
	const result = component.handleMouse?.(event);
	if (!result) return undefined;
	if ("target" in result) {
		return result.focus && component.handleInput ? { ...result, focusTarget: component } : result;
	}
	if (!result.handled && !result.capture && !result.focus) return undefined;
	return {
		...result,
		handled: true,
		...(result.focus ? { focusTarget: component } : {}),
		target: {
			component,
			originX: event.screenX - event.x,
			originY: event.screenY - event.y,
			width: event.width,
			height: event.height,
		},
	};
}

// Claude Code keeps one blank line between transcript blocks. Only leading
// blank rows of a child are dropped, and offsets keep mouse rows aligned.
function patchContainer() {
	const proto = Container.prototype as unknown as {
		render: Render;
		handleMouse: (this: unknown, event: never) => unknown;
	};
	const render = firstMethod<Render>(proto, "render");
	const handleMouse = firstMethod<typeof proto.handleMouse>(proto, "handleMouse");
	proto.render = function (this: { children: { render: Render }[]; childLines?: Layout }, width: number) {
		if (!tidyChats.has(this)) return render.call(this, width);
		for (const child of this.children) foldWorkHeader(child);
		const children = hideFoldedWork(this.children);
		const parts = children.map((child) => child.render(width));
		const previous = this.childLines;
		if (
			previous?.offsets &&
			previous.width === width &&
			previous.children.length === children.length &&
			children.every((child, i) => child === previous.children[i] && parts[i] === previous.parts[i])
		) {
			return previous.lines;
		}
		const lines: string[] = [];
		const offsets: number[] = [];
		const kept: Part[] = [];
		let prevBlank = false;
		let carry = "";
		for (const part of parts) {
			const info = infoFor(part);
			const drop = prevBlank ? info.lead : Math.max(0, info.lead - 1);
			for (let i = 0; i < drop; i++) carry += (part[i].match(OSC) ?? []).join("");
			const body = info.lines.slice(drop);
			if (body.length > 0) {
				if (carry) {
					body[0] = carry + body[0];
					carry = "";
				}
				prevBlank = info.lastBlank;
			}
			for (const line of body) lines.push(line);
			offsets.push(drop);
			kept.push(body);
		}
		if (carry && lines.length) lines[lines.length - 1] += carry;
		this.childLines = { width, children, parts: kept, lines, offsets };
		return lines;
	};
	proto.handleMouse = function (
		this: { childLines?: Layout },
		event: { y: number; height: number; width: number },
	) {
		const layout = this.childLines;
		if (!tidyChats.has(this) || !layout?.offsets || layout.width !== event.width) {
			return handleMouse.call(this, event as never);
		}
		if (event.y < 0 || event.y >= event.height) return undefined;
		let childY = 0;
		for (let i = 0; i < layout.children.length; i++) {
			const height = layout.parts[i].length;
			if (event.y >= childY && event.y < childY + height) {
				const offset = layout.offsets[i];
				return dispatchMouseEvent(layout.children[i] as never, {
					...event,
					y: event.y - childY + offset,
					height: height + offset,
				} as never);
			}
			childY += height;
		}
		return undefined;
	};
}

// Claude Code ends a turn with "done 8:55 AM"; zentui's summary has no clock, so append the entry time.
function patchTurnSummaryClock() {
	type Summary = { text?: unknown; setText?: (text: string) => void };
	type EntryRenderer = (entry: { timestamp?: string }, ...rest: unknown[]) => Summary | undefined;
	const proto = ExtensionRunner.prototype as unknown as {
		getEntryRenderer: (this: unknown, customType: string) => EntryRenderer | undefined;
	};
	const original = firstMethod(proto, "getEntryRenderer") as typeof proto.getEntryRenderer;
	proto.getEntryRenderer = function (customType: string) {
		const renderer = original.call(this, customType);
		if (customType !== "zentui-turn-summary" || !renderer) return renderer;
		return (entry, ...rest) => {
			const summary = renderer(entry, ...rest);
			const at = entry.timestamp ? new Date(entry.timestamp) : undefined;
			if (!summary?.setText || typeof summary.text !== "string" || !at || Number.isNaN(at.getTime())) {
				return summary;
			}
			const clock = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
			summary.setText(summary.text.replace(/(\x1b\[0m)?$/, ` · done ${clock}$1`));
			return summary;
		};
	};
}

// The working status line starts at column 0, like the "✻ done" line it turns into.
function patchStatusLine() {
	const proto = Loader.prototype as unknown as { render: Render };
	const render = firstMethod<Render>(proto, "render");
	proto.render = function (this: { kind?: unknown }, width: number) {
		const lines = render.call(this, width);
		if (typeof this.kind !== "string") return lines;
		return lines.map((line) => (line.startsWith(" ") ? line.slice(1) + " " : line));
	};
}

function patchChat() {
	const proto = InteractiveMode.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
	for (const key of ["handleEvent", "addMessageToChat", "renderSessionItems"]) {
		const original = firstMethod(proto, key) as (...args: unknown[]) => unknown;
		if (typeof original !== "function") continue;
		proto[key] = function (this: { chatContainer?: object }, ...args: unknown[]) {
			if (this.chatContainer) tidyChats.add(this.chatContainer);
			return original.apply(this, args);
		};
	}
}

export default function (_pi: ExtensionAPI) {
	const marker = UserMessageComponent.prototype as unknown as Record<PropertyKey, unknown>;
	const global = globalThis as Record<PropertyKey, unknown>;
	// A pi started before the registry existed already holds patched methods. It needs a restart.
	if (marker[PATCHED] && !global[ORIGINALS]) return;
	global[ORIGINALS] ??= new Map();
	patchUserMessages();
	patchAssistantMessages();
	patchContainer();
	patchStatusLine();
	patchChat();
	patchTurnSummaryClock();
	marker[PATCHED] = true;
}
