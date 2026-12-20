/**
 * 답 아래 버튼 줄의 순수 함수. 마지막 답에만 「⧉ 복사」「↻ 다시」를 보인다. 테스트: pi/test_rich_answer.mjs
 */

export const ACTIONS = "rich-answer-actions";

/** settings.json 의 "richAnswer": { "actions": false } 로 버튼 줄을 끈다. 기본은 켠다. */
export function actionsOn(settings: unknown): boolean {
  return (settings as { richAnswer?: { actions?: unknown } } | undefined)?.richAnswer?.actions !== false;
}

export type Entry = { type: string; id?: string; customType?: string; message?: { role?: string; content?: unknown } };
export type Part = { type: string; text?: string; data?: string; mimeType?: string };

function parts(message: Entry["message"]): Part[] {
  const c = message?.content;
  if (typeof c === "string") return [{ type: "text", text: c }];
  return Array.isArray(c) ? (c as Part[]) : [];
}

export function textOf(message: Entry["message"]): string {
  return parts(message)
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text)
    .join("\n");
}

/** 버튼 줄 id 뒤에 다른 버튼 줄이 있으면 마지막 답이 아니다. 없는 id 도 숨긴다. */
export function isLatest(branch: Entry[], id: string | undefined): boolean {
  const at = branch.findIndex((e) => e.id === id);
  if (at < 0) return false;
  return !branch.slice(at + 1).some((e) => e.type === "custom" && e.customType === ACTIONS);
}

/** 버튼 줄 바로 앞 답의 글. 도구를 부르며 여러 번 나눠 쓴 답은 마지막 사용자 메시지 뒤 글을 모두 잇는다. */
export function replyBefore(branch: Entry[], id: string | undefined): string {
  const at = branch.findIndex((e) => e.id === id);
  const out: string[] = [];
  for (let i = at - 1; i >= 0; i--) {
    const m = branch[i].type === "message" ? branch[i].message : undefined;
    if (!m) continue;
    if (m.role === "user") break;
    if (m.role === "assistant") {
      const t = textOf(m).trim();
      if (t) out.unshift(t);
    }
  }
  return out.join("\n\n");
}

/** 버튼 줄 앞의 마지막 사용자 메시지 내용. 글과 그림을 그대로 다시 보낸다. 없으면 null. */
export function promptBefore(branch: Entry[], id: string | undefined): Part[] | null {
  const at = branch.findIndex((e) => e.id === id);
  for (let i = at - 1; i >= 0; i--) {
    const m = branch[i].type === "message" ? branch[i].message : undefined;
    if (m?.role !== "user") continue;
    const ps = parts(m).filter((p) => (p.type === "text" && p.text) || (p.type === "image" && p.data));
    return ps.length ? ps : null;
  }
  return null;
}

export type Button = { key: "copy" | "retry"; label: string };
export const GAP = "   ";

/** 줄 앞 pad 칸 뒤에 버튼을 GAP 으로 이어 놓는다. 칸 x(0부터)가 어느 버튼 위인지 준다. */
export function hit(buttons: Button[], pad: number, x: number, cells: (s: string) => number): Button["key"] | null {
  let at = pad;
  for (const b of buttons) {
    const w = cells(b.label);
    if (x >= at && x < at + w) return b.key;
    at += w + cells(GAP);
  }
  return null;
}
