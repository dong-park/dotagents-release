/**
 * lean-start: 가끔 쓰는 것을 새 대화의 첫 요청에서 뺀다.
 * - 화면 조작 도구(@nredd/pi-computer-use) 대신 computer_enable 하나만 둔다. 모델이 부르면 다음 요청부터 켜진다.
 *   대화 기록에 켠 흔적이 있으면 이어 열 때도 켠다. 패키지가 없으면 아무 일도 하지 않는다.
 * - HIDDEN_SKILLS 의 스킬을 모델이 보는 목록에서 뺀다. 파일은 그대로라 /skill:<이름> 으로 부를 수 있다.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// 한 줄을 지우면 그 스킬이 다음 대화부터 다시 보인다.
export const HIDDEN_SKILLS = [
  "find-skills",
  "harness-battle",
  "remotion-best-practices",
  "remotion-captions",
  "remotion-create",
  "remotion-docs",
  "remotion-elements",
  "remotion-interactivity",
  "remotion-license",
  "remotion-maps",
  "remotion-markup",
  "remotion-multimedia",
  "remotion-render",
  "remotion-saas",
  "remotion-studio",
  "remotion-upgrade",
  "skill-creator",
];

const LOADER = "computer_enable";

export default function (pi: ExtensionAPI) {
  // 이름을 적어 두지 않고 출처로 고른다. 패키지가 도구를 늘려도 따라간다.
  const computerTools = () =>
    pi.getAllTools().filter((t) => t.sourceInfo.path.includes("@nredd/pi-computer-use/")).map((t) => t.name);

  // 꺼 둔 채 미리 등록한다. 켰던 대화를 이어 열면 pi 가 기록을 보고 되살린다.
  pi.registerTool({
    name: LOADER,
    label: "Enable Computer Use",
    defaultActive: false,
    description:
      "Enable the tools that see and control macOS apps, windows, the screen, and a managed browser. Does not act by itself. Enabled tools are available on the next model request.",
    promptSnippet:
      "If find_roots, observe_ui, act_ui, desktop_screenshot, launch_browser and similar tools are not already available, call computer_enable first whenever you need to list, see, or operate app windows, the screen, or a browser.",
    parameters: { type: "object", properties: {}, additionalProperties: false } as any,
    async execute() {
      const names = computerTools();
      pi.setActiveTools([...new Set([...pi.getActiveTools(), ...names])]);
      return { content: [{ type: "text", text: `Enabled: ${names.join(", ")}.` }], details: { enabled: names } };
    },
  });

  // 이 갈래의 기록이 마지막으로 모델에게 알린 도구 이름
  const declaredTools = (ctx: ExtensionContext) => {
    const names = new Set<string>();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "system") continue;
      for (const t of entry.message.toolsRemoved ?? []) names.delete(t.name);
      for (const t of entry.message.toolsAdded ?? []) names.add(t.name);
    }
    return names;
  };

  // session_start 는 확장이 모두 실린 뒤에 온다. 그래서 패키지가 먼저 실리든 나중에 실리든 같다.
  const decide = (ctx: ExtensionContext) => {
    const computer = computerTools();
    // --tools 로 도구를 직접 고른 실행에서는 켜는 도구가 걸러진다. 그때는 고른 대로 둔다.
    if (!pi.getAllTools().some((t) => t.name === LOADER)) return;
    const declared = declaredTools(ctx);
    const keep = computer.filter((name) => declared.has(name));
    // 이 확장이 없던 때에 도구를 켠 채 시작한 대화에는 켜는 도구를 더하지 않는다.
    if (computer.length > 0 && (keep.length === 0 || declared.has(LOADER))) keep.push(LOADER);
    // 우리 도구만 더하고 뺀다. web_enable 이나 다른 확장의 도구는 그대로 둔다.
    const drop = new Set([...computer, LOADER].filter((name) => !keep.includes(name)));
    pi.setActiveTools([...new Set([...pi.getActiveTools().filter((name) => !drop.has(name)), ...keep])]);
  };
  pi.on("session_start", (_event, ctx) => decide(ctx));
  pi.on("session_tree", (_event, ctx) => decide(ctx));

  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    options.skills = options.skills?.filter((s) => !HIDDEN_SKILLS.includes(s.name));
  });
}
