// 모델 한도 이어 가기의 공통 부분. pi 확장(index.ts), pi-role, q 러너(tools/q/q.mjs)가 같이 쓴다.
// 역할마다 모델 순서는 pi/model-roles.json 하나에 있다. 한도에 걸린 모델은 상태 파일에 해제 시각과 함께 적는다.
// 고르기: 역할의 순서대로 보며 한도에 걸린 모델, 인증 없는 모델, (리뷰 역할이면) 작성 모델과 같은 회사 모델을 건너뛴다.
// 남은 모델이 없으면 해제가 waitMinutes(30분) 안인 모델을 기다리고, 그보다 멀면 「못 한 것」에 쓸 한 줄을 준다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
export const EXTENSION_DIR = HERE;
const LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const MIN = 60_000;

// ---------- 파일 ----------
export const rolesPath = () => process.env.Q_MODEL_ROLES || path.join(os.homedir(), ".pi", "agent", "model-roles.json");
const stateDir = () => process.env.AGENT_MODEL_STATE_DIR || path.join(os.homedir(), ".local", "state", "q");
// 한도는 열쇠(모델이나 provider)마다 파일 하나다. 여러 pi 가 함께 적어도 서로 지우지 않는다.
export const limitsDir = () => path.join(stateDir(), "model-limits");
export const logPath = () => path.join(stateDir(), "model-fallback.log");
const agentDir = () => process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };

export function loadRoles(file = rolesPath()) {
  const j = readJson(file);
  if (!j?.roles) throw new Error(`역할 파일을 읽지 못했다: ${file}`);
  return { waitMinutes: j.waitMinutes ?? 30, holdMinutes: j.holdMinutes ?? 60, otherCompany: j.otherCompany ?? [], providerPackages: j.providerPackages ?? {}, roles: j.roles };
}

// ---------- 모델 이름 ----------
// "provider/id:thinking". thinking 은 아는 단계일 때만 떼어 낸다. "default" 는 이 기기 pi 설정의 기본 모델이다.
export function parseSpec(spec) {
  if (!spec) return null;
  let s = String(spec).trim(), thinking;
  const c = s.lastIndexOf(":");
  if (c > 0 && LEVELS.has(s.slice(c + 1))) { thinking = s.slice(c + 1); s = s.slice(0, c); }
  const i = s.indexOf("/");
  if (i <= 0) return null;
  return { provider: s.slice(0, i), id: s.slice(i + 1), thinking, ref: s, spec: thinking ? `${s}:${thinking}` : s };
}
export function defaultSpec(dir = agentDir()) {
  const s = readJson(path.join(dir, "settings.json"), {});
  if (!s.defaultProvider || !s.defaultModel) return null;
  return `${s.defaultProvider}/${s.defaultModel}${s.defaultThinkingLevel ? `:${s.defaultThinkingLevel}` : ""}`;
}
export function resolveList(list, dir = agentDir()) {
  const out = [];
  for (const x of list ?? []) {
    const p = parseSpec(x === "default" ? defaultSpec(dir) : x);
    if (p && !out.some((o) => o.ref === p.ref)) out.push(p);
  }
  return out;
}

// 역할의 모델 가운데 확장으로 들어오는 provider 의 패키지 폴더. pi 가 설치해 둔 것만 준다.
// --no-extensions 로 부르면 그 provider 가 없어 다음 모델로 갈 수 없다. pi-role 이 -e 로 다시 건다.
export function providerExtensionDirs(role, cfg = loadRoles(), dir = agentDir()) {
  const out = [];
  for (const p of resolveList(cfg.roles[role], dir)) {
    const pkg = cfg.providerPackages[p.provider];
    const d = pkg && path.join(dir, "npm", "node_modules", pkg);
    if (d && fs.existsSync(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

// 회사는 모델을 만든 곳이다. devin 처럼 여러 회사 모델을 파는 provider 가 있어 모델 이름으로 본다.
const MAKERS = [
  [/^(claude|anthropic)/, "anthropic"], [/^(gpt|o\d|codex|openai|chatgpt)/, "openai"], [/^(gemini|gemma|google)/, "google"],
  [/^(grok|xai)/, "xai"], [/^(glm|zhipu|z-ai)/, "zhipu"], [/^deepseek/, "deepseek"], [/^(kimi|moonshot)/, "moonshot"],
  [/^qwen/, "alibaba"], [/^(mistral|codestral|devstral|magistral)/, "mistral"], [/^(llama|meta)/, "meta"], [/^minimax/, "minimax"],
  [/^(swe-|fusion)/, "cognition"],
];
const PROVIDER_MAKER = { anthropic: "anthropic", "openai-codex": "openai", openai: "openai", "azure-openai": "openai", google: "google", "google-vertex": "google", "google-gemini-cli": "google", xai: "xai", deepseek: "deepseek", mistral: "mistral" };
export function companyOf(spec) {
  const p = typeof spec === "string" ? parseSpec(spec) : spec;
  if (!p) return null;
  for (const part of p.id.toLowerCase().split("/").reverse()) for (const [re, who] of MAKERS) if (re.test(part)) return who;
  return PROVIDER_MAKER[p.provider] ?? p.provider;
}

// ---------- 한도 오류 ----------
// 사용 한도·속도 한도·할당량만 한도로 본다. 맥락 넘침, 연결 끊김, 서버 오류는 한도가 아니다.
const LIMIT_RE = /usage.?limit|rate.?limit|quota|resource.?exhausted|too many requests|(?<![a-z0-9])429(?![a-z0-9])|out of credits|insufficient.?(?:credits|balance)/i;
const NOT_LIMIT_RE = /context.?(?:length|window|overflow)|prompt is too long|maximum context|too many tokens/i;
// 계정 전체에 걸리는 한도. 같은 provider 의 다른 모델도 같이 막힌다.
const ACCOUNT_RE = /usage.?limit|quota|billing|credit|balance|subscription/i;

// 해제까지 남은 시간이나 해제 시각을 글에서 읽는다. 못 읽으면 null.
export function resetOf(text, now = Date.now()) {
  const rel = text.match(/(?:resets?|try again|retry)\s+(?:in|after)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,]*(?:and\s+)?)+)/i);
  if (rel) {
    let ms = 0;
    for (const [, n, u] of rel[1].matchAll(/(\d+)\s*([a-z]+)/gi)) {
      const k = u.toLowerCase();
      ms += Number(n) * (k.startsWith("d") ? 1440 * MIN : k.startsWith("h") ? 60 * MIN : k.startsWith("m") ? MIN : 1000);
    }
    if (ms > 0) return now + ms;
  }
  const abs = text.match(/\bat\s+(?:([A-Z][a-z]{2})\s+(\d{1,2})\s+)?(\d{1,2}):(\d{2})\s*UTC/);
  if (abs) {
    const d = new Date(now);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const mo = abs[1] ? months.indexOf(abs[1]) : d.getUTCMonth();
    let t = Date.UTC(d.getUTCFullYear(), mo < 0 ? d.getUTCMonth() : mo, abs[2] ? Number(abs[2]) : d.getUTCDate(), Number(abs[3]), Number(abs[4]));
    if (!abs[1] && t < now - MIN) t += 1440 * MIN;
    return t;
  }
  const epoch = text.match(/resets?_at"?\s*[:=]\s*(\d{10})\b/);
  if (epoch) return Number(epoch[1]) * 1000;
  return null;
}

// 오류 글이 한도면 { until, known, scope, text } 를 준다. 한도가 아니면 null.
export function limitOf(errorMessage, { now = Date.now(), holdMinutes = 60 } = {}) {
  const text = String(errorMessage ?? "").replace(/\s+/g, " ").trim();
  if (!text || NOT_LIMIT_RE.test(text) || !LIMIT_RE.test(text)) return null;
  const reset = resetOf(text, now);
  return { until: reset ?? now + holdMinutes * MIN, known: reset != null, scope: ACCOUNT_RE.test(text) ? "provider" : "model", text };
}

// ---------- 상태 ----------
const keyOf = (p, scope) => (scope === "provider" ? `provider:${p.provider}` : `model:${p.ref}`);
export function readLimits(now = Date.now()) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(limitsDir()); } catch {}
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const v = readJson(path.join(limitsDir(), n));
    if (v?.key && v.until > now && !(out[v.key]?.until >= v.until)) out[v.key] = v;
  }
  return out;
}
export function markLimit(spec, limit, now = Date.now()) {
  const p = typeof spec === "string" ? parseSpec(spec) : spec;
  if (!p || !limit) return null;
  const key = keyOf(p, limit.scope);
  const v = { key, model: p.ref, until: limit.until, known: limit.known, text: limit.text.slice(0, 300), at: now };
  const file = path.join(limitsDir(), `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
  fs.mkdirSync(limitsDir(), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return v;
}
export function limitFor(p, limits) {
  const a = limits[`model:${p.ref}`], b = limits[`provider:${p.provider}`];
  if (a && b) return a.until >= b.until ? a : b;
  return a ?? b ?? null;
}

// 이 기기 pi 가 그 모델을 쓸 수 있는가. pi 밖(q 러너, pi-role)에서 어림한다.
// 로그인으로 쓰는 provider 는 auth.json 이나 환경 변수에 열쇠가 있어야 한다. 모르는 provider(직접 등록한 것)는 있다고 본다.
// pi 안(확장)은 모델 목록과 인증으로 정확히 본다.
const LOGIN = { anthropic: "ANTHROPIC_API_KEY", "openai-codex": null, openai: "OPENAI_API_KEY", google: "GEMINI_API_KEY", "google-gemini-cli": null,
  "google-antigravity": null, "github-copilot": null, xai: "XAI_API_KEY", devin: null, "opencode-go": null, opencode: null,
  openrouter: "OPENROUTER_API_KEY", groq: "GROQ_API_KEY", cerebras: "CEREBRAS_API_KEY", mistral: "MISTRAL_API_KEY", zai: "ZAI_API_KEY", deepseek: "DEEPSEEK_API_KEY" };
export function authAvailable(dir = agentDir()) {
  const keys = new Set(Object.keys(readJson(path.join(dir, "auth.json"), {}) ?? {}));
  return (p) => !(p.provider in LOGIN) || keys.has(p.provider) || Boolean(LOGIN[p.provider] && process.env[LOGIN[p.provider]]);
}

// ---------- 고르기 ----------
// 돌려주는 것: { model, skipped } · { wait: { model, until }, skipped } · { none: true, skipped }
// skipped: [{ model, why: "한도"|"같은 회사"|"쓸 수 없음", until?, known?, text? }]
export function pick(role, { author, now = Date.now(), cfg = loadRoles(), limits = readLimits(now), available = authAvailable(), dir = agentDir() } = {}) {
  const list = cfg.roles[role];
  if (!list) throw new Error(`역할 파일에 없는 역할: ${role}`);
  const other = cfg.otherCompany.includes(role) && author ? companyOf(author) : null;
  const skipped = [];
  for (const p of resolveList(list, dir)) {
    if (other && companyOf(p) === other) { skipped.push({ model: p.spec, why: "같은 회사" }); continue; }
    if (!available(p)) { skipped.push({ model: p.spec, why: "쓸 수 없음" }); continue; }
    const l = limitFor(p, limits);
    if (l) { skipped.push({ model: p.spec, why: "한도", until: l.until, known: l.known, text: l.text }); continue; }
    return { role, model: p.spec, skipped };
  }
  const soon = skipped.filter((s) => s.why === "한도" && s.known).sort((a, b) => a.until - b.until)[0];
  if (soon && soon.until - now <= cfg.waitMinutes * MIN) return { role, wait: { model: soon.model, until: soon.until }, skipped };
  return { role, none: true, skipped };
}

// ---------- 글 ----------
const hm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
export const untilText = (s) => (s.known === false ? "해제 모름" : `해제 ${hm(s.until)}`);
export const holdText = (s) => (s.known === false ? `해제 모름 · ${hm(s.until)}까지 건너뜀` : untilText(s));
// 로그의 한 줄: <모델> 한도 → <새 모델>
export const fallbackLine = (from, to, { role, limit } = {}) => `${from} 한도 → ${to}${role ? ` · ${role}` : ""}${limit ? ` · ${untilText(limit)}` : ""}`;
export const waitLine = (r, now = Date.now()) => `모든 모델 한도 · ${r.role} · ${r.wait.model} ${untilText({ until: r.wait.until })}까지 ${Math.max(1, Math.ceil((r.wait.until - now) / MIN))}분 기다린다`;
// 「못 한 것」에 쓸 한 줄. 모델과 한도 문구를 남긴다.
export function noneLine(r) {
  const limited = r.skipped.filter((s) => s.why === "한도").map((s) => `${s.model} 「${s.text.slice(0, 120)}」 ${untilText(s)}`);
  const other = r.skipped.filter((s) => s.why !== "한도").map((s) => `${s.model} ${s.why}`);
  return `쓸 모델 없음 · ${r.role} · ${[...limited, ...other].join(" · ") || "역할에 모델이 없다"}`;
}
// 고르기에서 건너뛴 한도 모델마다 「<모델> 한도 → <고른 모델>」 줄. 처음부터 건너뛴 것을 로그에 남긴다.
export const skipLines = (r) => (r.model ? r.skipped.filter((s) => s.why === "한도").map((s) => fallbackLine(s.model, r.model, { role: r.role, limit: s })) : []);

export function log(line, now = new Date()) {
  try {
    fs.mkdirSync(path.dirname(logPath()), { recursive: true });
    const p = (n) => String(n).padStart(2, "0");
    const t = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
    fs.appendFileSync(logPath(), `${t} ${line}\n`);
  } catch {}
}
